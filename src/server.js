require('dotenv').config();
const { createDbPool, getDbConfig } = require('./db');
const { createApp } = require('./app');

const port = Number(process.env.PORT || 3000);
const config = getDbConfig();
const pool = createDbPool(config);
const app = createApp({ pool, config });

app.listen(port, () => {
  console.log(`Expense Ledger running at http://localhost:${port}`);
  console.log(`Configured MySQL target: ${config.user}@${config.host}:${config.port}/${config.database}`);
});
