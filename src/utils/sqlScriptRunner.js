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

    // Skip pure single-line comments when buffer is empty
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

    // Check if the current buffer ends with the active delimiter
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

async function runSqlFile(connection, filePath) {
  const content = fs.readFileSync(filePath, 'utf8');
  const statements = splitSqlStatements(content);
  for (const stmt of statements) {
    await connection.query(stmt);
  }
  return statements.length;
}

async function initializeDatabase(config) {
  const mysql = require('mysql2/promise');
  const dbName = config.database || 'expense_ledger';

  if (!/^[a-zA-Z0-9_]+$/.test(dbName)) {
    throw new Error('Invalid database name. Use only alphanumeric characters and underscores.');
  }

  const baseOpts = {
    host: config.host,
    port: Number(config.port),
    user: config.user,
    password: config.password,
    multipleStatements: false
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
    const files = ['01_schema.sql', '02_views_and_routines.sql', '04_seed_data.sql'];
    const summary = [];

    for (const file of files) {
      const count = await runSqlFile(conn, path.join(sqlDir, file));
      summary.push({ file, statementsExecuted: count });
    }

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
