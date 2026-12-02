const fs = require('fs');
const path = require('path');

/**
 * Splits a MySQL script respecting DELIMITER directives (e.g. DELIMITER // ... DELIMITER ;)
 * so scripts containing triggers and stored procedures run cleanly over mysql2.
 */
function splitSqlStatements(scriptText) {
  const lines = scriptText.replace(/\r\n/g, '\n').split('\n');
  let delimiter = ';';
  let buffer = '';
  const statements = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();

    if (!buffer.trim() && (trimmed.startsWith('--') || trimmed.startsWith('#') || trimmed === '')) {
      continue;
    }

    const delimMatch = trimmed.match(/^DELIMITER\s+(.+)$/i);
    if (delimMatch) {
      if (buffer.trim()) {
        statements.push(buffer.trim());
        buffer = '';
      }
      delimiter = delimMatch[1].trim();
      continue;
    }

    buffer += rawLine + '\n';

    const bufTrimmed = buffer.trimEnd();
    if (bufTrimmed.endsWith(delimiter)) {
      const stmt = bufTrimmed.slice(0, bufTrimmed.length - delimiter.length).trim();
      if (stmt) {
        statements.push(stmt);
      }
      buffer = '';
    }
  }

  const leftover = buffer.trim();
  if (leftover) {
    statements.push(leftover);
  }

  return statements;
}

async function runSqlFile(connection, filePath, { ignoreRoutineErrors = false } = {}) {
  const content = fs.readFileSync(filePath, 'utf8');
  const statements = splitSqlStatements(content);
  let executed = 0;

  for (const stmt of statements) {
    const isRoutine = /^\s*CREATE\s+(TRIGGER|PROCEDURE|FUNCTION)\b/i.test(stmt);
    try {
      await connection.query(stmt);
      executed++;
    } catch (err) {
      // Some managed cloud MySQL hosts disallow triggers/procedures without SUPER privilege
      if (ignoreRoutineErrors && isRoutine) {
        continue;
      }
      throw err;
    }
  }
  return executed;
}

async function initializeDatabase(config) {
  const mysql = require('mysql2/promise');
  const dbName = config.database || 'expense_ledger';

  if (!/^[a-zA-Z0-9_-]+$/.test(dbName)) {
    throw new Error('Invalid database name. Use only letters, numbers, underscores, or hyphens.');
  }

  const baseOpts = {
    host: config.host,
    port: Number(config.port),
    user: config.user,
    password: config.password,
    multipleStatements: false,
    allowPublicKeyRetrieval: true
  };
  if (config.ssl) {
    baseOpts.ssl = { rejectUnauthorized: false };
  }

  let conn;
  try {
    conn = await mysql.createConnection({ ...baseOpts, database: dbName });
  } catch (err) {
    if (err.code !== 'ER_BAD_DB_ERROR') throw err;
    conn = await mysql.createConnection(baseOpts);
    await conn.query(
      `CREATE DATABASE IF NOT EXISTS \`${dbName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
    );
    await conn.query(`USE \`${dbName}\``);
  }

  try {
    const sqlDir = path.resolve(__dirname, '../../sql');
    const summary = [];

    summary.push({
      file: '01_schema.sql',
      statementsExecuted: await runSqlFile(conn, path.join(sqlDir, '01_schema.sql'))
    });
    summary.push({
      file: '02_views_and_routines.sql',
      statementsExecuted: await runSqlFile(conn, path.join(sqlDir, '02_views_and_routines.sql'), {
        ignoreRoutineErrors: true
      })
    });
    summary.push({
      file: '04_seed_data.sql',
      statementsExecuted: await runSqlFile(conn, path.join(sqlDir, '04_seed_data.sql'))
    });

    return { database: dbName, summary };
  } finally {
    await conn.end();
  }
}

module.exports = {
  splitSqlStatements,
  runSqlFile,
  initializeDatabase
};
