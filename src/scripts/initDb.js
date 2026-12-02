require('dotenv').config();
const { getDbConfig } = require('../db');
const { initializeDatabase } = require('../utils/sqlScriptRunner');

function formatError(err) {
  if (!err) return 'Unknown error';
  if (err.message) return err.message;
  if (Array.isArray(err.errors) && err.errors.length) {
    return err.errors.map((e) => e.message || e.code).filter(Boolean).join('; ');
  }
  return err.code || String(err);
}

async function main() {
  const cfg = getDbConfig();
  console.log(`Initializing MySQL database "${cfg.database}" at ${cfg.host}:${cfg.port} as ${cfg.user}...`);
  const result = await initializeDatabase(cfg);
  for (const item of result.summary) {
    console.log(`  [OK] ${item.file} (${item.statementsExecuted} statements)`);
  }
  console.log('Database initialized and seeded successfully.');
}

main().catch((err) => {
  console.error('Database initialization failed:', formatError(err));
  process.exit(1);
});
