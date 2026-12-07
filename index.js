'use strict';
const { createApp } = require('./src/app');
const dbPath = process.env.DB_PATH || '/tmp/affiliate-db.json';
const { handler } = createApp({ dbPath });
module.exports = handler;
