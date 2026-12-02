const mysql = require('mysql2/promise');

function getDbConfig() {
  const urlStr = process.env.MYSQL_URL || process.env.MYSQL_PUBLIC_URL || process.env.DATABASE_URL;
  if (urlStr) {
    try {
      const parsed = new URL(urlStr);
      const sslParam = parsed.searchParams.get('ssl') || parsed.searchParams.get('ssl-mode');
      return {
        host: parsed.hostname || '127.0.0.1',
        port: Number(parsed.port || 3306),
        user: decodeURIComponent(parsed.username || 'root'),
        password: decodeURIComponent(parsed.password || ''),
        database: parsed.pathname.replace(/^\//, '') || 'expense_ledger',
        ssl: process.env.DB_SSL === 'true' || Boolean(sslParam)
      };
    } catch {
      // Fall back to discrete environment variables below
    }
  }

  return {
    host: process.env.DB_HOST || process.env.MYSQLHOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || process.env.MYSQLPORT || 3306),
    user: process.env.DB_USER || process.env.MYSQLUSER || 'root',
    password: process.env.DB_PASSWORD || process.env.MYSQLPASSWORD || '',
    database: process.env.DB_NAME || process.env.MYSQLDATABASE || 'expense_ledger',
    ssl: process.env.DB_SSL === 'true'
  };
}

function createDbPool(overrideConfig = {}) {
  const cfg = { ...getDbConfig(), ...overrideConfig };
  const poolOpts = {
    host: cfg.host,
    port: cfg.port,
    user: cfg.user,
    password: cfg.password,
    database: cfg.database,
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
    decimalNumbers: true,
    dateStrings: true,
    multipleStatements: false,
    allowPublicKeyRetrieval: true
  };
  if (cfg.ssl) {
    poolOpts.ssl = { rejectUnauthorized: false };
  }
  return mysql.createPool(poolOpts);
}

async function tracedQuery(executor, sql, params = [], label = 'Query', trace = []) {
  const start = performance.now();
  const [rows, fields] = await executor.query(sql, params);
  const durationMs = Number((performance.now() - start).toFixed(2));

  trace.push({
    label,
    sql: sql.replace(/\s+/g, ' ').trim(),
    params,
    durationMs,
    rowCount: Array.isArray(rows) ? rows.length : rows?.affectedRows ?? 0
  });

  return [rows, fields];
}

module.exports = {
  getDbConfig,
  createDbPool,
  tracedQuery
};
