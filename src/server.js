require('dotenv').config();
const { createDbPool, getDbConfig } = require('./db');
const { createApp } = require('./app');

const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || '0.0.0.0';
const config = getDbConfig();
const pool = createDbPool(config);
const app = createApp({ pool, config });

app.listen(port, host, () => {
  console.log(`myexpenses running at http://${host}:${port}`);
  console.log(`Configured MySQL target: ${config.user}@${config.host}:${config.port}/${config.database}`);
});
