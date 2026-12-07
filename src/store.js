'use strict';

const fs = require('node:fs');
const path = require('node:path');

/**
 * مخزن JSON بسيط للـ MVP: ملف واحد، كتابة ذرّية (tmp + rename).
 * مناسب للتجربة والبداية؛ قبل الإنتاج الحقيقي يُنقل لقاعدة بيانات
 * (PostgreSQL/MySQL) مع نفس شكل البيانات تقريبًا.
 * لو filePath = null يشتغل في الذاكرة فقط (للاختبارات).
 */
class JsonStore {
  constructor(filePath, seedFactory) {
    this.filePath = filePath || null;
    this.seedFactory = seedFactory;
    this.data = this.load();
  }

  load() {
    if (this.filePath && fs.existsSync(this.filePath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
        if (parsed && Array.isArray(parsed.users)) return parsed;
      } catch {
        // ملف تالف: نبدأ من الـ seed بدل ما السيرفر يقع
      }
    }
    const seeded = this.seedFactory();
    this.data = seeded;
    this.save();
    return seeded;
  }

  save() {
    if (!this.filePath) return;
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.filePath);
  }
}

module.exports = { JsonStore };
