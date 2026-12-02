const path = require('path');
const express = require('express');
const { createApiRouter } = require('./routes/api');

function createApp({ pool, config } = {}) {
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use(express.static(path.resolve(__dirname, '../public')));
  app.use('/api', createApiRouter(pool, config));

  app.get('*', (req, res) => {
    res.sendFile(path.resolve(__dirname, '../public/index.html'));
  });

  return app;
}

module.exports = { createApp };
