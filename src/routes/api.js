const express = require('express');
const { getDbConfig, tracedQuery } = require('../db');
const { validateReadOnlySql } = require('../utils/sqlGuard');
const { initializeDatabase } = require('../utils/sqlScriptRunner');

const REQUIRED_TABLES = [
  'accounts',
  'categories',
  'merchants',
  'transactions',
  'tags',
  'transaction_tags',
  'budgets',
  'audit_logs'
];

const VALID_QUOTE_MOODS = ['general', 'needs', 'enjoyment', 'savings', 'overspent'];

const STARTER_QUOTES = [
  ['Where your money flows is where your priorities live.', 'myexpenses', 'general'],
  ['Small daily awareness beats big monthly regrets.', 'myexpenses', 'general'],
  ['Protect the essentials first; everything else is optional.', 'myexpenses', 'needs'],
  ['Needs keep your life steady—track them lightly, pay them calmly.', 'myexpenses', 'needs'],
  ['Spend guilt-free on what you love, skip what you barely notice.', 'myexpenses', 'enjoyment'],
  ['Joy is part of a good budget—just keep it intentional.', 'myexpenses', 'enjoyment'],
  ['Pay your future self before you pay anyone else.', 'myexpenses', 'savings'],
  ['Every quiet deposit today buys freedom tomorrow.', 'myexpenses', 'savings'],
  ['One heavy week does not break the year—pause, reset, keep going.', 'myexpenses', 'overspent'],
  ['Notice the leak without judgment; tomorrow starts fresh.', 'myexpenses', 'overspent']
];

async function ensureQuotesTable(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS quotes (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      quote_text VARCHAR(240) NOT NULL,
      author VARCHAR(80) NULL,
      mood ENUM('general', 'needs', 'enjoyment', 'savings', 'overspent') NOT NULL DEFAULT 'general',
      is_custom BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      PRIMARY KEY (id),
      KEY idx_quotes_mood (mood, id DESC)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  const [countRows] = await pool.query('SELECT COUNT(*) AS cnt FROM quotes');
  if ((countRows[0]?.cnt || 0) === 0) {
    for (const [text, author, mood] of STARTER_QUOTES) {
      await pool.query(
        'INSERT INTO quotes (quote_text, author, mood, is_custom) VALUES (?, ?, ?, FALSE)',
        [text, author, mood]
      );
    }
  }
}

function getPeriodRange(period, refDateStr) {
  const base = refDateStr && /^\d{4}-\d{2}-\d{2}$/.test(refDateStr)
    ? new Date(`${refDateStr}T00:00:00Z`)
    : new Date();

  const year = base.getUTCFullYear();
  const month = base.getUTCMonth();
  const day = base.getUTCDate();

  const fmt = (d) => d.toISOString().slice(0, 10);

  if (period === 'day') {
    const start = new Date(Date.UTC(year, month, day));
    const end = new Date(Date.UTC(year, month, day + 1));
    return { period: 'day', startDate: fmt(start), endDate: fmt(end), label: fmt(start) };
  }

  if (period === 'week') {
    const weekday = (base.getUTCDay() + 6) % 7; // Monday = 0
    const start = new Date(Date.UTC(year, month, day - weekday));
    const end = new Date(Date.UTC(year, month, day - weekday + 7));
    return { period: 'week', startDate: fmt(start), endDate: fmt(end), label: `Week of ${fmt(start)}` };
  }

  if (period === 'year') {
    const start = new Date(Date.UTC(year, 0, 1));
    const end = new Date(Date.UTC(year + 1, 0, 1));
    return { period: 'year', startDate: fmt(start), endDate: fmt(end), label: `Year ${year}` };
  }

  const start = new Date(Date.UTC(year, month, 1));
  const end = new Date(Date.UTC(year, month + 1, 1));
  return { period: 'month', startDate: fmt(start), endDate: fmt(end), label: fmt(start).slice(0, 7) };
}

function createApiRouter(pool, customConfig = null) {
  const router = express.Router();
  const dbCfg = customConfig || getDbConfig();

  // Health & schema version check
  router.get('/health', async (req, res) => {
    const trace = [];
    try {
      const [verRows] = await tracedQuery(
        pool,
        'SELECT VERSION() AS mysql_version, DATABASE() AS active_db',
        [],
        'Check MySQL Connection',
        trace
      );
      const [tableRows] = await tracedQuery(
        pool,
        'SELECT TABLE_NAME AS table_name FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = DATABASE()',
        [],
        'Check Tables',
        trace
      );
      const [bucketCol] = await tracedQuery(
        pool,
        `SELECT COLUMN_NAME AS col_name
         FROM INFORMATION_SCHEMA.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'categories' AND COLUMN_NAME = 'bucket'`,
        [],
        'Verify Bucket Column',
        trace
      );

      const existing = new Set(tableRows.map((r) => r.table_name));
      const missingTables = REQUIRED_TABLES.filter((t) => !existing.has(t));
      const hasBucket = bucketCol.length > 0;

      return res.json({
        ok: true,
        mysqlConnected: true,
        version: verRows[0]?.mysql_version || 'unknown',
        database: verRows[0]?.active_db || dbCfg.database,
        tablesInitialized: missingTables.length === 0 && hasBucket,
        missingTables,
        needsSchemaUpgrade: missingTables.length === 0 && !hasBucket,
        _sqlTrace: trace
      });
    } catch (err) {
      const msg =
        err.message ||
        (Array.isArray(err.errors) && err.errors.map((e) => e.message || e.code).filter(Boolean).join('; ')) ||
        err.code ||
        'MySQL connection error';
      return res.status(503).json({
        ok: false,
        mysqlConnected: false,
        error: msg,
        code: err.code || 'CONNECTION_ERROR',
        config: {
          host: dbCfg.host,
          port: dbCfg.port,
          user: dbCfg.user,
          database: dbCfg.database
        }
      });
    }
  });

  // One-click schema & sample data setup
  router.post('/db/init', async (req, res) => {
    try {
      const result = await initializeDatabase(dbCfg);
      return res.json({ ok: true, ...result });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err.message });
    }
  });

  // Accounts & categories grouped by bucket
  router.get('/meta', async (req, res) => {
    const trace = [];
    try {
      const [accounts] = await tracedQuery(
        pool,
        `SELECT id, name, account_type, currency, initial_balance, current_balance
         FROM accounts
         WHERE is_active = TRUE
         ORDER BY id ASC`,
        [],
        'Load Accounts',
        trace
      );

      const [categories] = await tracedQuery(
        pool,
        `SELECT id, name, bucket, kind
         FROM categories
         WHERE is_active = TRUE
         ORDER BY FIELD(bucket, 'needs', 'enjoyment', 'savings', 'other', 'income'), name ASC`,
        [],
        'Load Categories by Bucket',
        trace
      );

      return res.json({ ok: true, accounts, categories, _sqlTrace: trace });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err.message, _sqlTrace: trace });
    }
  });

  // Day / Week / Month / Year Overview + Needs / Enjoyment / Savings / Other breakdown
  router.get('/overview', async (req, res) => {
    const trace = [];
    const period = ['day', 'week', 'month', 'year'].includes(req.query.period) ? req.query.period : 'month';
    const range = getPeriodRange(period, req.query.refDate);

    try {
      // 1. Selected Period Summary (SARGable date range)
      const [summaryRows] = await tracedQuery(
        pool,
        `SELECT
           COALESCE(SUM(CASE WHEN t.txn_type = 'income' THEN t.amount ELSE 0 END), 0) AS money_in,
           COALESCE(SUM(CASE WHEN t.txn_type = 'expense' THEN t.amount ELSE 0 END), 0) AS money_spent,
           COALESCE(SUM(CASE WHEN t.txn_type = 'savings' OR c.bucket = 'savings' THEN t.amount ELSE 0 END), 0) AS saved,
           COALESCE(SUM(CASE WHEN c.bucket = 'needs' THEN t.amount ELSE 0 END), 0) AS needs_total,
           COALESCE(SUM(CASE WHEN c.bucket = 'enjoyment' THEN t.amount ELSE 0 END), 0) AS enjoyment_total,
           COALESCE(SUM(CASE WHEN c.bucket = 'savings' OR t.txn_type = 'savings' THEN t.amount ELSE 0 END), 0) AS savings_total,
           COALESCE(SUM(CASE WHEN c.bucket = 'other' AND t.txn_type = 'expense' THEN t.amount ELSE 0 END), 0) AS other_total,
           COUNT(*) AS entry_count
         FROM transactions t
         INNER JOIN categories c ON c.id = t.category_id
         WHERE t.occurred_on >= ?
           AND t.occurred_on < ?`,
        [range.startDate, range.endDate],
        `Period Summary (${period})`,
        trace
      );

      // 2. Period-by-Period Breakdown (Day-wise, Week-wise, Month-wise, or Year-wise)
      let timelineSql;
      if (period === 'day') {
        timelineSql = `
          SELECT
            t.occurred_on AS period_key,
            DATE_FORMAT(t.occurred_on, '%a, %b %d, %Y') AS period_label,
            SUM(CASE WHEN t.txn_type = 'income' THEN t.amount ELSE 0 END) AS money_in,
            SUM(CASE WHEN t.txn_type = 'expense' THEN t.amount ELSE 0 END) AS money_spent,
            SUM(CASE WHEN t.txn_type = 'savings' OR c.bucket = 'savings' THEN t.amount ELSE 0 END) AS saved,
            SUM(CASE WHEN c.bucket = 'needs' THEN t.amount ELSE 0 END) AS needs_total,
            SUM(CASE WHEN c.bucket = 'enjoyment' THEN t.amount ELSE 0 END) AS enjoyment_total,
            SUM(CASE WHEN c.bucket = 'other' AND t.txn_type = 'expense' THEN t.amount ELSE 0 END) AS other_total
          FROM transactions t
          INNER JOIN categories c ON c.id = t.category_id
          GROUP BY period_key, period_label
          ORDER BY period_key DESC
          LIMIT 14`;
      } else if (period === 'week') {
        timelineSql = `
          SELECT
            DATE_SUB(t.occurred_on, INTERVAL WEEKDAY(t.occurred_on) DAY) AS period_key,
            DATE_FORMAT(DATE_SUB(t.occurred_on, INTERVAL WEEKDAY(t.occurred_on) DAY), '%b %d, %Y') AS period_label,
            SUM(CASE WHEN t.txn_type = 'income' THEN t.amount ELSE 0 END) AS money_in,
            SUM(CASE WHEN t.txn_type = 'expense' THEN t.amount ELSE 0 END) AS money_spent,
            SUM(CASE WHEN t.txn_type = 'savings' OR c.bucket = 'savings' THEN t.amount ELSE 0 END) AS saved,
            SUM(CASE WHEN c.bucket = 'needs' THEN t.amount ELSE 0 END) AS needs_total,
            SUM(CASE WHEN c.bucket = 'enjoyment' THEN t.amount ELSE 0 END) AS enjoyment_total,
            SUM(CASE WHEN c.bucket = 'other' AND t.txn_type = 'expense' THEN t.amount ELSE 0 END) AS other_total
          FROM transactions t
          INNER JOIN categories c ON c.id = t.category_id
          GROUP BY period_key, period_label
          ORDER BY period_key DESC
          LIMIT 10`;
      } else if (period === 'year') {
        timelineSql = `
          SELECT
            CAST(YEAR(t.occurred_on) AS CHAR) AS period_key,
            CAST(YEAR(t.occurred_on) AS CHAR) AS period_label,
            SUM(CASE WHEN t.txn_type = 'income' THEN t.amount ELSE 0 END) AS money_in,
            SUM(CASE WHEN t.txn_type = 'expense' THEN t.amount ELSE 0 END) AS money_spent,
            SUM(CASE WHEN t.txn_type = 'savings' OR c.bucket = 'savings' THEN t.amount ELSE 0 END) AS saved,
            SUM(CASE WHEN c.bucket = 'needs' THEN t.amount ELSE 0 END) AS needs_total,
            SUM(CASE WHEN c.bucket = 'enjoyment' THEN t.amount ELSE 0 END) AS enjoyment_total,
            SUM(CASE WHEN c.bucket = 'other' AND t.txn_type = 'expense' THEN t.amount ELSE 0 END) AS other_total
          FROM transactions t
          INNER JOIN categories c ON c.id = t.category_id
          GROUP BY period_key, period_label
          ORDER BY period_key DESC
          LIMIT 10`;
      } else {
        timelineSql = `
          SELECT
            DATE_FORMAT(t.occurred_on, '%Y-%m') AS period_key,
            DATE_FORMAT(t.occurred_on, '%b %Y') AS period_label,
            SUM(CASE WHEN t.txn_type = 'income' THEN t.amount ELSE 0 END) AS money_in,
            SUM(CASE WHEN t.txn_type = 'expense' THEN t.amount ELSE 0 END) AS money_spent,
            SUM(CASE WHEN t.txn_type = 'savings' OR c.bucket = 'savings' THEN t.amount ELSE 0 END) AS saved,
            SUM(CASE WHEN c.bucket = 'needs' THEN t.amount ELSE 0 END) AS needs_total,
            SUM(CASE WHEN c.bucket = 'enjoyment' THEN t.amount ELSE 0 END) AS enjoyment_total,
            SUM(CASE WHEN c.bucket = 'other' AND t.txn_type = 'expense' THEN t.amount ELSE 0 END) AS other_total
          FROM transactions t
          INNER JOIN categories c ON c.id = t.category_id
          GROUP BY period_key, period_label
          ORDER BY period_key DESC
          LIMIT 12`;
      }

      const [timeline] = await tracedQuery(
        pool,
        timelineSql,
        [],
        `Timeline Breakdown (${period}-wise)`,
        trace
      );

      // 3. Category Breakdown for the selected period
      const [byCategory] = await tracedQuery(
        pool,
        `SELECT
           c.id,
           c.name AS category_name,
           c.bucket,
           c.kind,
           COUNT(*) AS entry_count,
           SUM(t.amount) AS total_amount
         FROM transactions t
         INNER JOIN categories c ON c.id = t.category_id
         WHERE t.occurred_on >= ?
           AND t.occurred_on < ?
           AND t.txn_type IN ('expense', 'savings')
         GROUP BY c.id, c.name, c.bucket, c.kind
         ORDER BY total_amount DESC`,
        [range.startDate, range.endDate],
        `Category Totals (${period})`,
        trace
      );

      // 4. Day-wise breakdown within the selected period
      const [dailyBreakdown] = await tracedQuery(
        pool,
        `SELECT
           t.occurred_on AS day_date,
           DATE_FORMAT(t.occurred_on, '%a, %b %d') AS day_label,
           SUM(CASE WHEN t.txn_type = 'income' THEN t.amount ELSE 0 END) AS money_in,
           SUM(CASE WHEN t.txn_type = 'expense' THEN t.amount ELSE 0 END) AS money_spent,
           SUM(CASE WHEN t.txn_type = 'savings' OR c.bucket = 'savings' THEN t.amount ELSE 0 END) AS saved,
           SUM(CASE WHEN c.bucket = 'needs' THEN t.amount ELSE 0 END) AS needs_total,
           SUM(CASE WHEN c.bucket = 'enjoyment' THEN t.amount ELSE 0 END) AS enjoyment_total,
           SUM(CASE WHEN c.bucket = 'other' AND t.txn_type = 'expense' THEN t.amount ELSE 0 END) AS other_total,
           COUNT(*) AS entry_count
         FROM transactions t
         INNER JOIN categories c ON c.id = t.category_id
         WHERE t.occurred_on >= ?
           AND t.occurred_on < ?
         GROUP BY day_date, day_label
         ORDER BY day_date DESC
         LIMIT 31`,
        [range.startDate, range.endDate],
        `Day-by-Day Spending (${period})`,
        trace
      );

      const s = summaryRows[0] || {
        money_in: 0,
        money_spent: 0,
        saved: 0,
        needs_total: 0,
        enjoyment_total: 0,
        savings_total: 0,
        other_total: 0,
        entry_count: 0
      };
      const leftOver = Number((Number(s.money_in) - Number(s.money_spent) - Number(s.saved)).toFixed(2));

      return res.json({
        ok: true,
        range,
        summary: { ...s, left_over: leftOver },
        timeline,
        byCategory,
        dailyBreakdown,
        _sqlTrace: trace
      });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err.message, _sqlTrace: trace });
    }
  });

  // Keyset-paginated entries with simple bucket, period, and search filtering
  router.get('/transactions', async (req, res) => {
    const trace = [];
    try {
      const { type, bucket, accountId, categoryId, from, to, search, cursorDate, cursorId } = req.query;
      const limit = Math.min(Math.max(parseInt(req.query.limit || '20', 10) || 20, 1), 100);
      const conditions = [];
      const params = [];

      if (['expense', 'savings', 'income'].includes(type)) {
        conditions.push('t.txn_type = ?');
        params.push(type);
      }
      if (['needs', 'enjoyment', 'savings', 'other', 'income'].includes(bucket)) {
        conditions.push('c.bucket = ?');
        params.push(bucket);
      }
      if (accountId && /^\d+$/.test(String(accountId))) {
        conditions.push('t.account_id = ?');
        params.push(Number(accountId));
      }
      if (categoryId && /^\d+$/.test(String(categoryId))) {
        conditions.push('t.category_id = ?');
        params.push(Number(categoryId));
      }
      if (from && /^\d{4}-\d{2}-\d{2}$/.test(String(from))) {
        conditions.push('t.occurred_on >= ?');
        params.push(from);
      }
      if (to && /^\d{4}-\d{2}-\d{2}$/.test(String(to))) {
        conditions.push('t.occurred_on < ?');
        params.push(to);
      }
      if (search && String(search).trim()) {
        const q = `%${String(search).trim()}%`;
        conditions.push('(t.note LIKE ? OR c.name LIKE ?)');
        params.push(q, q);
      }

      const pageConditions = [...conditions];
      const pageParams = [...params];
      if (cursorDate && /^\d{4}-\d{2}-\d{2}$/.test(String(cursorDate)) && cursorId && /^\d+$/.test(String(cursorId))) {
        pageConditions.push('(t.occurred_on < ? OR (t.occurred_on = ? AND t.id < ?))');
        pageParams.push(cursorDate, cursorDate, Number(cursorId));
      }

      const pageWhere = pageConditions.length ? `WHERE ${pageConditions.join(' AND ')}` : '';

      const listSql = `
        WITH page_ids AS (
          SELECT t.id
          FROM transactions t
          INNER JOIN categories c ON c.id = t.category_id
          ${pageWhere}
          ORDER BY t.occurred_on DESC, t.id DESC
          LIMIT ?
        )
        SELECT
          t.id,
          t.occurred_on,
          t.txn_type,
          t.amount,
          t.signed_amount,
          t.note,
          a.id AS account_id,
          a.name AS account_name,
          c.id AS category_id,
          c.name AS category_name,
          c.bucket
        FROM page_ids p
        INNER JOIN transactions t ON t.id = p.id
        INNER JOIN accounts a ON a.id = t.account_id
        INNER JOIN categories c ON c.id = t.category_id
        ORDER BY t.occurred_on DESC, t.id DESC
      `;

      const [rows] = await tracedQuery(
        pool,
        listSql,
        [...pageParams, limit + 1],
        'Load Recent Entries (Keyset Pagination)',
        trace
      );

      const hasMore = rows.length > limit;
      const items = hasMore ? rows.slice(0, limit) : rows;
      const last = items[items.length - 1];
      const nextCursor = hasMore && last ? { cursorDate: last.occurred_on, cursorId: last.id } : null;

      return res.json({ ok: true, items, hasMore, nextCursor, _sqlTrace: trace });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err.message, _sqlTrace: trace });
    }
  });

  // Add Expense, Savings, or Income entry
  router.post('/transactions', async (req, res) => {
    const trace = [];
    const { accountId, categoryId, txnType, amount, occurredOn, note } = req.body || {};

    if (!accountId || !categoryId || !['expense', 'savings', 'income'].includes(txnType)) {
      return res.status(400).json({ ok: false, error: 'Account, category, and type are required.' });
    }
    const numericAmount = Number(amount);
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      return res.status(400).json({ ok: false, error: 'Amount must be greater than 0.' });
    }
    if (!occurredOn || !/^\d{4}-\d{2}-\d{2}$/.test(String(occurredOn))) {
      return res.status(400).json({ ok: false, error: 'Date must be YYYY-MM-DD.' });
    }

    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const [txnRes] = await tracedQuery(
        conn,
        `INSERT INTO transactions (account_id, category_id, txn_type, amount, occurred_on, note)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [
          Number(accountId),
          Number(categoryId),
          txnType,
          numericAmount.toFixed(2),
          occurredOn,
          note ? String(note).trim().slice(0, 255) : null
        ],
        'Save Entry (Trigger updates account balance)',
        trace
      );

      // Fallback for cloud MySQL hosts that disallow triggers
      const [trgRows] = await conn.query(
        `SELECT 1 FROM INFORMATION_SCHEMA.TRIGGERS
         WHERE TRIGGER_SCHEMA = DATABASE() AND TRIGGER_NAME = 'trg_transactions_after_insert' LIMIT 1`
      );
      if (!trgRows.length) {
        await conn.query(
          `UPDATE accounts a
           SET a.current_balance = a.initial_balance + COALESCE(
             (SELECT SUM(t.signed_amount) FROM transactions t WHERE t.account_id = a.id), 0
           )
           WHERE a.id = ?`,
          [Number(accountId)]
        );
      }

      await conn.commit();
      return res.status(201).json({ ok: true, id: txnRes.insertId, _sqlTrace: trace });
    } catch (err) {
      await conn.rollback();
      return res.status(500).json({ ok: false, error: err.message, _sqlTrace: trace });
    } finally {
      conn.release();
    }
  });

  // Delete entry
  router.delete('/transactions/:id', async (req, res) => {
    const trace = [];
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ ok: false, error: 'Invalid entry ID.' });
    }

    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const [existing] = await conn.query('SELECT account_id FROM transactions WHERE id = ?', [id]);
      const [delRes] = await tracedQuery(
        conn,
        `DELETE FROM transactions WHERE id = ?`,
        [id],
        'Delete Entry (Trigger restores balance)',
        trace
      );
      if (!delRes.affectedRows) {
        await conn.rollback();
        return res.status(404).json({ ok: false, error: 'Entry not found.', _sqlTrace: trace });
      }

      // Fallback for cloud MySQL hosts that disallow triggers
      if (existing.length) {
        const [trgRows] = await conn.query(
          `SELECT 1 FROM INFORMATION_SCHEMA.TRIGGERS
           WHERE TRIGGER_SCHEMA = DATABASE() AND TRIGGER_NAME = 'trg_transactions_after_delete' LIMIT 1`
        );
        if (!trgRows.length) {
          await conn.query(
            `UPDATE accounts a
             SET a.current_balance = a.initial_balance + COALESCE(
               (SELECT SUM(t.signed_amount) FROM transactions t WHERE t.account_id = a.id), 0
             )
             WHERE a.id = ?`,
            [existing[0].account_id]
          );
        }
      }

      await conn.commit();
      return res.json({ ok: true, _sqlTrace: trace });
    } catch (err) {
      await conn.rollback();
      return res.status(500).json({ ok: false, error: err.message, _sqlTrace: trace });
    } finally {
      conn.release();
    }
  });

  // Read-only SQL Practice Playground + EXPLAIN
  router.post('/sql-lab/execute', async (req, res) => {
    const { sql, includeExplain } = req.body || {};
    const check = validateReadOnlySql(sql);
    if (!check.valid) {
      return res.status(400).json({ ok: false, error: check.error });
    }

    try {
      const start = performance.now();
      const [rows, fields] = await pool.query(check.sql);
      const durationMs = Number((performance.now() - start).toFixed(2));

      let explainRows = null;
      if (includeExplain && check.canExplain) {
        try {
          const [exp] = await pool.query(`EXPLAIN ${check.sql}`);
          explainRows = exp;
        } catch {
          explainRows = null;
        }
      }

      const rowList = Array.isArray(rows) ? rows.slice(0, 200) : [];
      const columns = Array.isArray(fields)
        ? fields.map((f) => f.name)
        : rowList.length
        ? Object.keys(rowList[0])
        : [];

      return res.json({
        ok: true,
        columns,
        rows: rowList,
        totalReturned: Array.isArray(rows) ? rows.length : 0,
        truncated: Array.isArray(rows) && rows.length > 200,
        durationMs,
        explain: explainRows
      });
    } catch (err) {
      return res.status(400).json({ ok: false, error: err.message, sqlState: err.sqlState || null });
    }
  });

  // Quotes: list all + return situated quote for current expense mood
  router.get('/quotes', async (req, res) => {
    const mood = VALID_QUOTE_MOODS.includes(req.query.mood) ? req.query.mood : 'general';
    try {
      await ensureQuotesTable(pool);
      const [rows] = await pool.query(
        `SELECT id, quote_text, author, mood, is_custom, created_at
         FROM quotes
         ORDER BY is_custom DESC, id DESC`
      );
      const situatedPool = rows.filter((q) => q.mood === mood);
      const fallbackPool = rows.filter((q) => q.mood === 'general');
      const candidates = situatedPool.length ? situatedPool : fallbackPool.length ? fallbackPool : rows;
      return res.json({ ok: true, mood, quotes: rows, situatedCandidates: candidates });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err.message });
    }
  });

  // Add a custom user quote
  router.post('/quotes', async (req, res) => {
    const { quoteText, author, mood } = req.body || {};
    const cleanText = typeof quoteText === 'string' ? quoteText.trim() : '';
    if (!cleanText) {
      return res.status(400).json({ ok: false, error: 'Quote text cannot be empty.' });
    }
    const cleanMood = VALID_QUOTE_MOODS.includes(mood) ? mood : 'general';
    const cleanAuthor = typeof author === 'string' && author.trim() ? author.trim().slice(0, 80) : 'You';

    try {
      await ensureQuotesTable(pool);
      const [result] = await pool.query(
        `INSERT INTO quotes (quote_text, author, mood, is_custom) VALUES (?, ?, ?, TRUE)`,
        [cleanText.slice(0, 240), cleanAuthor, cleanMood]
      );
      return res.status(201).json({
        ok: true,
        quote: {
          id: result.insertId,
          quote_text: cleanText.slice(0, 240),
          author: cleanAuthor,
          mood: cleanMood,
          is_custom: 1
        }
      });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err.message });
    }
  });

  // Delete a quote
  router.delete('/quotes/:id', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ ok: false, error: 'Invalid quote ID.' });
    }
    try {
      await ensureQuotesTable(pool);
      const [delRes] = await pool.query('DELETE FROM quotes WHERE id = ?', [id]);
      if (!delRes.affectedRows) {
        return res.status(404).json({ ok: false, error: 'Quote not found.' });
      }
      return res.json({ ok: true });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err.message });
    }
  });

  // Update account name or starting balance (recomputes live current_balance atomically)
  router.put('/accounts/:id', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ ok: false, error: 'Invalid account ID.' });
    }
    const { name, initialBalance } = req.body || {};
    const bal = Number(initialBalance);
    if (!Number.isFinite(bal) || bal < 0) {
      return res.status(400).json({ ok: false, error: 'Starting balance must be 0 or greater.' });
    }
    const cleanName = typeof name === 'string' && name.trim() ? name.trim().slice(0, 80) : null;

    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const [txnNetRows] = await conn.query(
        'SELECT COALESCE(SUM(signed_amount), 0) AS net_delta FROM transactions WHERE account_id = ?',
        [id]
      );
      const netDelta = Number(txnNetRows[0]?.net_delta || 0);
      const newCurrent = Number((bal + netDelta).toFixed(2));

      const [upd] = await conn.query(
        `UPDATE accounts
         SET name = COALESCE(?, name),
             initial_balance = ?,
             current_balance = ?
         WHERE id = ?`,
        [cleanName, bal.toFixed(2), newCurrent.toFixed(2), id]
      );

      if (!upd.affectedRows) {
        await conn.rollback();
        return res.status(404).json({ ok: false, error: 'Account not found.' });
      }

      await conn.commit();
      return res.json({ ok: true, id, initialBalance: bal, currentBalance: newCurrent });
    } catch (err) {
      await conn.rollback();
      return res.status(500).json({ ok: false, error: err.message });
    } finally {
      conn.release();
    }
  });

  // Reset to a fresh $0.00 slate across Main Account, Savings Vault, and Cash
  router.post('/db/fresh-slate', async (req, res) => {
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      await conn.query('DELETE FROM transactions');
      await conn.query('DELETE FROM audit_logs');
      await conn.query('UPDATE accounts SET initial_balance = 0.00, current_balance = 0.00');
      await conn.commit();
      return res.json({ ok: true });
    } catch (err) {
      await conn.rollback();
      return res.status(500).json({ ok: false, error: err.message });
    } finally {
      conn.release();
    }
  });

  return router;
}

module.exports = { createApiRouter, REQUIRED_TABLES, getPeriodRange, VALID_QUOTE_MOODS };
