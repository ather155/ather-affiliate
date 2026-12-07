'use strict';

// Vercel serverless entry: نفس handler بتاع src/server.js بالظبط،
// بس من غير listen — Vercel بينادي الـ handler لكل طلب /api/*.
// الواجهة الثابتة في public/ بتتقدم من CDN بتاع Vercel.
//
// قاعدة البيانات: /tmp هو المكان الوحيد القابل للكتابة في بيئة
// serverless، وهو مؤقت — البيانات بتتصفر مع إعادة النشر أو
// إعادة تشغيل الـ function. ده مناسب لنسخة Demo للتجربة بس؛
// الإنتاج الحقيقي محتاج قاعدة بيانات خارجية أو هوستينج Node
// بتخزين دائم (شوف DEPLOY.md).
const { createApp } = require('../src/app');

const dbPath = process.env.DB_PATH || '/tmp/affiliate-db.json';
const { handler } = createApp({ dbPath });

module.exports = handler;
