const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');

const { validateReadOnlySql } = require('../src/utils/sqlGuard');
const { splitSqlStatements } = require('../src/utils/sqlScriptRunner');
const { createApp } = require('../src/app');
const { getDbConfig } = require('../src/db');
const { REQUIRED_TABLES, getPeriodRange } = require('../src/routes/api');

test('getDbConfig supports MYSQL_URL and Railway MYSQLHOST env vars', () => {
  const prevUrl = process.env.MYSQL_URL;
  const prevHost = process.env.MYSQLHOST;
  const prevDb = process.env.MYSQLDATABASE;
  try {
    process.env.MYSQL_URL = 'mysql://u1:p%40ss@cloud.example.com:4000/mydb?ssl=true';
    const fromUrl = getDbConfig();
    assert.equal(fromUrl.host, 'cloud.example.com');
    assert.equal(fromUrl.port, 4000);
    assert.equal(fromUrl.password, 'p@ss');
    assert.equal(fromUrl.database, 'mydb');
    assert.equal(fromUrl.ssl, true);

    delete process.env.MYSQL_URL;
    process.env.MYSQLHOST = 'mysql.railway.internal';
    process.env.MYSQLDATABASE = 'railway';
    const fromRailway = getDbConfig();
    assert.equal(fromRailway.host, 'mysql.railway.internal');
    assert.equal(fromRailway.database, 'railway');
  } finally {
    if (prevUrl !== undefined) process.env.MYSQL_URL = prevUrl;
    else delete process.env.MYSQL_URL;
    if (prevHost !== undefined) process.env.MYSQLHOST = prevHost;
    else delete process.env.MYSQLHOST;
    if (prevDb !== undefined) process.env.MYSQLDATABASE = prevDb;
    else delete process.env.MYSQLDATABASE;
  }
});

test('sqlGuard allows read-only queries and blocks write/DDL/stacked statements', () => {
  assert.equal(validateReadOnlySql('SELECT * FROM transactions;').valid, true);
  assert.equal(validateReadOnlySql('WITH c AS (SELECT 1) SELECT * FROM c').valid, true);
  assert.equal(validateReadOnlySql('EXPLAIN SELECT * FROM accounts').valid, true);
  assert.equal(validateReadOnlySql("SELECT * FROM audit_logs WHERE action = 'DELETE'").valid, true);

  assert.equal(validateReadOnlySql('DELETE FROM transactions WHERE id = 1').valid, false);
  assert.equal(validateReadOnlySql('DROP TABLE accounts').valid, false);
  assert.equal(validateReadOnlySql('SELECT 1; DROP TABLE accounts').valid, false);
  assert.equal(validateReadOnlySql('').valid, false);
});

test('splitSqlStatements parses updated schema with buckets, triggers, and seed data', () => {
  const sqlDir = path.resolve(__dirname, '../sql');
  const schemaStmts = splitSqlStatements(fs.readFileSync(path.join(sqlDir, '01_schema.sql'), 'utf8'));
  const routineStmts = splitSqlStatements(fs.readFileSync(path.join(sqlDir, '02_views_and_routines.sql'), 'utf8'));
  const seedStmts = splitSqlStatements(fs.readFileSync(path.join(sqlDir, '04_seed_data.sql'), 'utf8'));

  assert.ok(schemaStmts.some((s) => s.includes("bucket ENUM('needs', 'enjoyment', 'savings', 'other', 'income')")));
  assert.ok(routineStmts.some((s) => s.includes('CREATE VIEW v_weekly_bucket_summary')));
  assert.ok(routineStmts.some((s) => s.includes('CREATE TRIGGER trg_transactions_after_insert')));
  assert.ok(seedStmts.some((s) => s.includes('Emergency Savings')));
  assert.ok(seedStmts.some((s) => s.includes("('Main Account', 'checking', 'USD', 0.00, 0.00)")));
  assert.ok(seedStmts.some((s) => s.includes("('Savings Vault', 'savings', 'USD', 0.00, 0.00)")));
  assert.ok(seedStmts.some((s) => s.includes("('Cash', 'cash', 'USD', 0.00, 0.00)")));
});

test('getPeriodRange calculates day, week, month, and year SARGable date ranges', () => {
  const day = getPeriodRange('day', '2026-12-03');
  assert.equal(day.startDate, '2026-12-03');
  assert.equal(day.endDate, '2026-12-04');

  const week = getPeriodRange('week', '2026-12-02'); // Wednesday
  assert.equal(week.startDate, '2026-11-30');
  assert.equal(week.endDate, '2026-12-07');

  const month = getPeriodRange('month', '2026-12-02');
  assert.equal(month.startDate, '2026-12-01');
  assert.equal(month.endDate, '2027-01-01');

  const year = getPeriodRange('year', '2026-12-02');
  assert.equal(year.startDate, '2026-01-01');
  assert.equal(year.endDate, '2027-01-01');
});

function createMockPool(handler) {
  return {
    async query(sql, params = []) {
      return handler(sql, params, 'pool');
    },
    async getConnection() {
      return {
        async beginTransaction() {
          return handler('BEGIN', [], 'conn');
        },
        async commit() {
          return handler('COMMIT', [], 'conn');
        },
        async rollback() {
          return handler('ROLLBACK', [], 'conn');
        },
        async query(sql, params = []) {
          return handler(sql, params, 'conn');
        },
        release() {}
      };
    }
  };
}

async function withTestServer(pool, fn) {
  const app = createApp({
    pool,
    config: { host: '127.0.0.1', port: 3306, user: 'root', database: 'expense_ledger' }
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('GET /api/health checks bucket column and returns 503 when MySQL is offline', async () => {
  const okPool = createMockPool(async (sql) => {
    if (sql.includes('VERSION()')) return [[{ mysql_version: '8.4.0', active_db: 'expense_ledger' }], []];
    if (sql.includes('INFORMATION_SCHEMA.TABLES')) return [REQUIRED_TABLES.map((t) => ({ table_name: t })), []];
    if (sql.includes('INFORMATION_SCHEMA.COLUMNS')) return [[{ col_name: 'bucket' }], []];
    return [[], []];
  });

  await withTestServer(okPool, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/health`);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.mysqlConnected, true);
    assert.equal(body.tablesInitialized, true);
  });

  const downPool = createMockPool(async () => {
    const err = new Error('connect ECONNREFUSED 127.0.0.1:3306');
    err.code = 'ECONNREFUSED';
    throw err;
  });

  await withTestServer(downPool, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/health`);
    assert.equal(res.status, 503);
  });
});

test('GET /api/overview returns week/month/year summary & Needs/Enjoyment/Savings/Other totals', async () => {
  const pool = createMockPool(async (sql) => {
    if (sql.includes('AS day_date')) {
      return [[{
        day_date: '2026-12-02',
        day_label: 'Wed, Dec 02',
        money_in: 0,
        money_spent: 120,
        saved: 50,
        needs_total: 80,
        enjoyment_total: 40,
        other_total: 0,
        entry_count: 3
      }], []];
    }
    if (sql.includes('AS money_in') && sql.includes('WHERE t.occurred_on >=')) {
      return [[{
        money_in: 5200,
        money_spent: 2100,
        saved: 950,
        needs_total: 1850,
        enjoyment_total: 200,
        savings_total: 950,
        other_total: 50,
        entry_count: 10
      }], []];
    }
    if (sql.includes('AS period_key')) {
      return [[{
        period_key: '2026-11-30',
        period_label: 'Nov 30, 2026',
        money_in: 5200,
        money_spent: 2100,
        saved: 950,
        needs_total: 1850,
        enjoyment_total: 200,
        other_total: 50
      }], []];
    }
    if (sql.includes('GROUP BY c.id, c.name, c.bucket')) {
      return [[{ id: 1, category_name: 'Groceries', bucket: 'needs', kind: 'expense', entry_count: 2, total_amount: 223.7 }], []];
    }
    if (sql.includes('INSERT INTO transactions')) return [{ insertId: 99 }, []];
    return [[], []];
  });

  await withTestServer(pool, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/overview?period=week&refDate=2026-12-02`);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.range.period, 'week');
    assert.equal(body.summary.left_over, 2150);
    assert.equal(body.summary.needs_total, 1850);
    assert.equal(body.summary.enjoyment_total, 200);
    assert.equal(body.summary.savings_total, 950);
    assert.equal(body.summary.other_total, 50);
    assert.equal(body.timeline.length, 1);
    assert.equal(body.dailyBreakdown.length, 1);
    assert.equal(body.dailyBreakdown[0].day_date, '2026-12-02');

    const postRes = await fetch(`${baseUrl}/api/transactions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        accountId: 1,
        categoryId: 9,
        txnType: 'savings',
        amount: 300,
        occurredOn: '2026-12-02',
        note: 'Weekly goal'
      })
    });
    const postBody = await postRes.json();
    assert.equal(postRes.status, 201);
    assert.equal(postBody.id, 99);
  });
});

test('Quotes API returns situated quotes and supports adding/deleting user quotes', async () => {
  const pool = createMockPool(async (sql) => {
    if (sql.includes('SELECT COUNT(*) AS cnt FROM quotes')) return [[{ cnt: 2 }], []];
    if (sql.includes('DELETE FROM quotes')) return [{ affectedRows: 1 }, []];
    if (sql.includes('INSERT INTO quotes')) return [{ insertId: 12 }, []];
    if (sql.includes('FROM quotes')) {
      return [[
        { id: 2, quote_text: 'Pay your future self first.', author: 'You', mood: 'savings', is_custom: 1 },
        { id: 1, quote_text: 'Where your money flows is where your priorities live.', author: 'myexpenses', mood: 'general', is_custom: 0 }
      ], []];
    }
    return [[], []];
  });

  await withTestServer(pool, async (baseUrl) => {
    const getRes = await fetch(`${baseUrl}/api/quotes?mood=savings`);
    const getBody = await getRes.json();
    assert.equal(getRes.status, 200);
    assert.equal(getBody.mood, 'savings');
    assert.equal(getBody.situatedCandidates.length, 1);
    assert.equal(getBody.situatedCandidates[0].mood, 'savings');

    const postRes = await fetch(`${baseUrl}/api/quotes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ quoteText: 'Skip impulse buys today.', author: 'Me', mood: 'enjoyment' })
    });
    const postBody = await postRes.json();
    assert.equal(postRes.status, 201);
    assert.equal(postBody.quote.id, 12);
    assert.equal(postBody.quote.mood, 'enjoyment');

    const delRes = await fetch(`${baseUrl}/api/quotes/12`, { method: 'DELETE' });
    assert.equal(delRes.status, 200);
  });
});

test('Account setup updates initial & current balance and fresh-slate resets to 0.00', async () => {
  const executed = [];
  const pool = createMockPool(async (sql, params) => {
    executed.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
    if (sql.includes('COALESCE(SUM(signed_amount), 0)')) {
      return [[{ net_delta: -120 }], []];
    }
    if (sql.includes('UPDATE accounts')) {
      return [{ affectedRows: 1 }, []];
    }
    return [[], []];
  });

  await withTestServer(pool, async (baseUrl) => {
    const putRes = await fetch(`${baseUrl}/api/accounts/1`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'My Main Bank', initialBalance: 1500 })
    });
    const putBody = await putRes.json();
    assert.equal(putRes.status, 200);
    assert.equal(putBody.initialBalance, 1500);
    assert.equal(putBody.currentBalance, 1380);

    const resetRes = await fetch(`${baseUrl}/api/db/fresh-slate`, { method: 'POST' });
    assert.equal(resetRes.status, 200);
    assert.ok(executed.some((e) => e.sql === 'DELETE FROM transactions'));
    assert.ok(executed.some((e) => e.sql.includes('initial_balance = 0.00, current_balance = 0.00')));
  });
});
