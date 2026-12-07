'use strict';

/**
 * تشفير مفاتيح API الخاصة بالتجار قبل حفظها (AES-256-GCM).
 * مفتاح التشفير من متغير البيئة INTEGRATION_SECRET — لازم يتحط في الإنتاج.
 */

const crypto = require('node:crypto');

function encryptionKey() {
  const secret = process.env.INTEGRATION_SECRET || 'dev-only-change-me';
  return crypto.createHash('sha256').update(secret).digest();
}

function encryptSecret(plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const data = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv, tag, data].map((b) => b.toString('base64')).join('.');
}

function decryptSecret(stored) {
  const [iv, tag, data] = String(stored).split('.').map((part) => Buffer.from(part, 'base64'));
  const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

function maskSecret(plain) {
  const value = String(plain || '');
  return value.length <= 4 ? '••••' : `••••${value.slice(-4)}`;
}

module.exports = { encryptSecret, decryptSecret, maskSecret };
