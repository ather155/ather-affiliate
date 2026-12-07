'use strict';

const http = require('node:http');
const path = require('node:path');
const { createApp } = require('./app');

const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || '0.0.0.0';
const dbPath = process.env.DB_PATH
  ? path.resolve(process.env.DB_PATH)
  : path.join(__dirname, '..', 'data', 'db.json');

if (!process.env.SESSION_SECRET) {
  console.warn('[تحذير] SESSION_SECRET غير مضبوط — شغال بسر تطوير. اضبطه قبل أي نشر حقيقي.');
}

const { handler } = createApp({ dbPath });
const server = http.createServer(handler);

server.listen(port, host, () => {
  console.log(`Affiliate MVP شغال على http://${host}:${port}`);
});
