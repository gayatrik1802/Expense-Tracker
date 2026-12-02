require('dotenv').config();
const { getDbConfig } = require('../db');
const { initializeDatabase } = require('../utils/sqlScriptRunner');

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
  console.error('Database initialization failed:', err.message);
  process.exit(1);
});
