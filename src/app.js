'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const {
  PRODUCT_STATUSES,
  ORDER_STATUSES,
  canTransitionOrder,
  calcCommission,
  PRICING_MODES,
  calcMarketerPricing,
  commissionStatusForOrder,
  walletSummary,
  mapExternalStatus,
  roundMoney,
} = require('./domain');
const { hashPassword, verifyPassword, signSession, verifySession, parseCookies } = require('./auth');
const { JsonStore } = require('./store');
const { seedData } = require('./seed');
const { createZip } = require('./zip');
const { fetchStoreProducts } = require('./easyorders');
const { encryptSecret, decryptSecret, maskSecret } = require('./secrets');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const STATIC_FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function publicUser(user) {
  if (!user) return null;
  const { passwordHash, ...rest } = user;
  return rest;
}

function requireFields(body, fields) {
  for (const field of fields) {
    if (body[field] === undefined || body[field] === null || String(body[field]).trim() === '') {
      throw new HttpError(400, `الحقل «${field}» مطلوب`);
    }
  }
}

function cleanString(value, max = 300) {
  return String(value ?? '').trim().slice(0, max);
}

function cleanNumber(value, field) {
  const n = Number(value);
  if (!Number.isFinite(n)) throw new HttpError(400, `الحقل «${field}» لازم يكون رقم`);
  return n;
}

function createApp(options = {}) {
  const secret = options.sessionSecret || process.env.SESSION_SECRET || 'dev-only-secret-change-me';
  const easyOrdersSecret = options.easyOrdersWebhookSecret ?? process.env.EASYORDERS_WEBHOOK_SECRET ?? '';
  const store = new JsonStore(
    options.dbPath === undefined ? path.join(__dirname, '..', 'data', 'db.json') : options.dbPath,
    seedData,
  );
  const db = () => { if (!Array.isArray(store.data.creatives)) store.data.creatives = []; return store.data; };

  function nextId(prefix) {
    db().seq = (db().seq || 1000) + 1;
    return `${prefix}_${db().seq}`;
  }

  function findUserByEmail(email) {
    return db().users.find((u) => u.email === String(email).trim().toLowerCase());
  }

  function currentUser(req) {
    const cookies = parseCookies(req.headers.cookie);
    const userId = verifySession(cookies.session, secret);
    if (!userId) return null;
    const user = db().users.find((u) => u.id === userId);
    if (!user || user.status !== 'active') return null;
    return user;
  }

  function requireAuth(req) {
    const user = currentUser(req);
    if (!user) throw new HttpError(401, 'لازم تسجل دخول الأول');
    return user;
  }

  function requireRole(user, roles) {
    if (!roles.includes(user.role)) throw new HttpError(403, 'صلاحيتك لا تسمح بالإجراء ده');
  }

  function sessionCookie(userId) {
    const token = signSession(userId, secret);
    return `session=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${7 * 24 * 60 * 60}`;
  }

  function decorateOrder(order) {
    const product = db().products.find((p) => p.id === order.productId);
    const marketer = order.marketerId ? db().users.find((u) => u.id === order.marketerId) : null;
    const merchant = db().users.find((u) => u.id === order.merchantId);
    return {
      ...order,
      productName: product ? product.name : '(منتج محذوف)',
      marketerName: marketer ? marketer.name : null,
      merchantName: merchant ? merchant.name : null,
      commissionStatus: commissionStatusForOrder(order.status),
    };
  }

  function merchantPricingRule(merchantId) {
    const merchant = db().users.find((u) => u.id === merchantId);
    return (merchant && merchant.pricingRule) || { mode: 'percent', value: 0 };
  }

  /**
   * سعر المسوّق وعمولة القطعة:
   * - منتجات مستوردة (pricingSource=merchant_rule): من قاعدة تسعير التاجر الحالية.
   * - منتجات يدوية: من عمولة المنتج نفسه (ثابتة/نسبة).
   */
  function decorateProduct(product) {
    let pricing;
    if (product.pricingSource === 'merchant_rule') {
      pricing = calcMarketerPricing(product.price, merchantPricingRule(product.merchantId));
    } else {
      const commission = calcCommission(product, 1);
      pricing = {
        mode: product.commissionType === 'percent' ? 'percent' : 'fixed_amount',
        value: product.commissionValue,
        storePrice: product.price,
        marketerPrice: roundMoney(product.price - commission),
        commission,
      };
    }
    return {
      ...product,
      merchantName: (db().users.find((u) => u.id === product.merchantId) || {}).name || null,
      storePrice: pricing.storePrice,
      marketerPrice: pricing.marketerPrice,
      commissionPerUnit: pricing.commission,
      pricingMode: pricing.mode,
      pricingValue: pricing.value,
    };
  }

  function commissionForOrder(product, quantity) {
    if (product.pricingSource === 'merchant_rule') {
      return roundMoney(calcMarketerPricing(product.price, merchantPricingRule(product.merchantId)).commission * quantity);
    }
    return calcCommission(product, quantity);
  }

  function visibleOrders(user) {
    if (user.role === 'admin') return db().orders;
    if (user.role === 'merchant') return db().orders.filter((o) => o.merchantId === user.id);
    return db().orders.filter((o) => o.marketerId === user.id);
  }

  function visibleProducts(user) {
    if (user.role === 'admin') return db().products;
    if (user.role === 'merchant') return db().products.filter((p) => p.merchantId === user.id);
    return db().products.filter((p) => p.status === 'active');
  }

  function resolveMarketer(trackingCode) {
    if (!trackingCode) return null;
    const code = String(trackingCode).trim().toUpperCase();
    const marketer = db().users.find(
      (u) => u.role === 'marketer' && u.status === 'active' && u.trackingCode === code,
    );
    if (!marketer) throw new HttpError(400, 'كود تتبع المسوّق غير صحيح');
    return marketer;
  }

  function createOrder({ product, marketer, body, source, externalId = null, status = 'new', actorId }) {
    const quantity = Math.max(1, Math.min(100, Math.floor(cleanNumber(body.quantity ?? 1, 'quantity'))));
    const now = new Date().toISOString();
    const order = {
      id: nextId('o'),
      code: `ORD-${db().seq}`,
      productId: product.id,
      merchantId: product.merchantId,
      marketerId: marketer ? marketer.id : null,
      customerName: cleanString(body.customerName, 120),
      customerPhone: cleanString(body.customerPhone, 40),
      governorate: cleanString(body.governorate, 80),
      address: cleanString(body.address, 300),
      quantity,
      unitPrice: product.price,
      total: roundMoney(product.price * quantity),
      // لقطة العمولة وقت إنشاء الطلب: تغيير عمولة المنتج بعد كده لا يغيّر طلبات قديمة
      commissionAmount: marketer ? commissionForOrder(product, quantity) : 0,
      status,
      source,
      externalId: externalId ? String(externalId) : null,
      createdAt: now,
      updatedAt: now,
      history: [{ status, at: now, by: actorId || source }],
    };
    db().orders.unshift(order);
    store.save();
    return order;
  }

  function setOrderStatus(order, status, actorId) {
    if (!ORDER_STATUSES.includes(status)) throw new HttpError(400, 'حالة طلب غير معروفة');
    if (!canTransitionOrder(order.status, status)) {
      throw new HttpError(409, `لا يمكن نقل الطلب من «${order.status}» إلى «${status}»`);
    }
    order.status = status;
    order.updatedAt = new Date().toISOString();
    order.history = order.history || [];
    order.history.push({ status, at: order.updatedAt, by: actorId });
    store.save();
    return order;
  }

  function validateProductInput(body, existing = {}) {
    const name = cleanString(body.name ?? existing.name, 160);
    if (!name) throw new HttpError(400, 'اسم المنتج مطلوب');
    const price = cleanNumber(body.price ?? existing.price, 'price');
    if (price <= 0) throw new HttpError(400, 'سعر البيع لازم يكون أكبر من صفر');
    const commissionType = body.commissionType ?? existing.commissionType ?? 'fixed';
    if (!['fixed', 'percent'].includes(commissionType)) {
      throw new HttpError(400, 'نوع العمولة لازم يكون fixed أو percent');
    }
    const commissionValue = cleanNumber(body.commissionValue ?? existing.commissionValue ?? 0, 'commissionValue');
    if (commissionValue < 0) throw new HttpError(400, 'العمولة لا يمكن تكون سالبة');
    if (commissionType === 'percent' && commissionValue > 100) {
      throw new HttpError(400, 'عمولة النسبة لا يمكن تتجاوز 100%');
    }
    if (commissionType === 'fixed' && commissionValue > price) {
      throw new HttpError(400, 'العمولة الثابتة لا يمكن تتجاوز سعر البيع');
    }
    const status = body.status ?? existing.status ?? 'active';
    if (!PRODUCT_STATUSES.includes(status)) throw new HttpError(400, 'حالة منتج غير معروفة');
    const comparePriceRaw = body.comparePrice ?? existing.comparePrice ?? null;
    return {
      name,
      description: cleanString(body.description ?? existing.description ?? '', 1000),
      category: cleanString(body.category ?? existing.category ?? 'عام', 80),
      price: roundMoney(price),
      comparePrice: comparePriceRaw === null || comparePriceRaw === '' ? null : roundMoney(cleanNumber(comparePriceRaw, 'comparePrice')),
      commissionType,
      commissionValue: roundMoney(commissionValue),
      status,
      stock: body.stock === undefined && existing.stock === undefined
        ? null
        : Math.max(0, Math.floor(cleanNumber(body.stock ?? existing.stock, 'stock'))),
      imageUrl: cleanString(body.imageUrl ?? existing.imageUrl ?? '', 500),
      colors: Array.isArray(body.colors)
        ? body.colors.map((c) => cleanString(c, 60)).filter(Boolean).slice(0, 50)
        : (existing.colors || []),
    };
  }

  // ---------- handlers ----------
  const routes = [];
  function route(method, pattern, handler) {
    routes.push({ method, parts: pattern.split('/').filter(Boolean), handler });
  }

  route('GET', '/api/health', async () => ({ ok: true, service: 'affiliate-mvp' }));

  route('POST', '/api/auth/register', async (req, body) => {
    requireFields(body, ['name', 'email', 'password', 'role']);
    if (!['merchant', 'marketer'].includes(body.role)) {
      throw new HttpError(400, 'التسجيل متاح للتاجر والمسوّق فقط');
    }
    const email = cleanString(body.email, 160).toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'بريد إلكتروني غير صحيح');
    if (String(body.password).length < 8) throw new HttpError(400, 'كلمة المرور لازم 8 حروف على الأقل');
    if (findUserByEmail(email)) throw new HttpError(409, 'البريد ده مسجل بالفعل');
    const user = {
      id: nextId('u'),
      name: cleanString(body.name, 120),
      email,
      passwordHash: hashPassword(body.password),
      role: body.role,
      status: 'active',
      pricingRule: body.role === 'merchant' ? { mode: 'percent', value: 20 } : null,
      trackingCode: body.role === 'marketer'
        ? `MKT-${crypto.randomBytes(3).toString('hex').toUpperCase()}`
        : null,
      createdAt: new Date().toISOString(),
    };
    db().users.push(user);
    store.save();
    return { user: publicUser(user), _cookie: sessionCookie(user.id), _status: 201 };
  });

  route('POST', '/api/auth/login', async (req, body) => {
    requireFields(body, ['email', 'password']);
    const user = findUserByEmail(body.email);
    if (!user || !verifyPassword(body.password, user.passwordHash)) {
      throw new HttpError(401, 'البريد أو كلمة المرور غير صحيحة');
    }
    if (user.status !== 'active') throw new HttpError(403, 'الحساب موقوف — تواصل مع الإدارة');
    return { user: publicUser(user), _cookie: sessionCookie(user.id) };
  });

  route('POST', '/api/auth/logout', async () => ({
    ok: true,
    _cookie: 'session=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0',
  }));

  route('GET', '/api/me', async (req) => ({ user: publicUser(requireAuth(req)) }));

  route('GET', '/api/dashboard', async (req) => {
    const user = requireAuth(req);
    const orders = visibleOrders(user);
    const byStatus = {};
    for (const s of ORDER_STATUSES) byStatus[s] = orders.filter((o) => o.status === s).length;
    const sales = roundMoney(
      orders.filter((o) => ['delivered', 'collected'].includes(o.status))
        .reduce((sum, o) => sum + o.total, 0),
    );
    const result = {
      role: user.role,
      ordersCount: orders.length,
      ordersByStatus: byStatus,
      deliveredSales: sales,
      productsCount: visibleProducts(user).length,
    };
    if (user.role === 'marketer') {
      result.wallet = walletSummary(user.id, db().orders, db().withdrawals);
    }
    if (user.role === 'admin') {
      result.usersCount = db().users.length;
      result.merchantsCount = db().users.filter((u) => u.role === 'merchant').length;
      result.marketersCount = db().users.filter((u) => u.role === 'marketer').length;
      result.pendingWithdrawals = db().withdrawals.filter((w) => w.status === 'pending').length;
    }
    if (user.role === 'merchant') {
      const earnedCommissions = roundMoney(
        orders.filter((o) => commissionStatusForOrder(o.status) === 'earned')
          .reduce((sum, o) => sum + o.commissionAmount, 0),
      );
      result.earnedCommissions = earnedCommissions;
    }
    return result;
  });

  route('GET', '/api/products', async (req, body, params, query) => {
    const user = requireAuth(req);
    let products = visibleProducts(user);
    if (query.q) {
      const q = query.q.toLowerCase();
      products = products.filter((p) => `${p.name} ${p.category}`.toLowerCase().includes(q));
    }
    if (query.status && user.role !== 'marketer') {
      products = products.filter((p) => p.status === query.status);
    }
    return { products: products.map(decorateProduct) };
  });

  route('POST', '/api/products', async (req, body) => {
    const user = requireAuth(req);
    requireRole(user, ['merchant', 'admin']);
    let merchantId = user.id;
    if (user.role === 'admin') {
      requireFields(body, ['merchantId']);
      const merchant = db().users.find((u) => u.id === body.merchantId && u.role === 'merchant');
      if (!merchant) throw new HttpError(400, 'التاجر المختار غير موجود');
      merchantId = merchant.id;
    }
    const now = new Date().toISOString();
    const product = { id: nextId('p'), merchantId, ...validateProductInput(body), createdAt: now, updatedAt: now };
    db().products.unshift(product);
    store.save();
    return { product: decorateProduct(product), _status: 201 };
  });

  route('PATCH', '/api/products/:id', async (req, body, params) => {
    const user = requireAuth(req);
    requireRole(user, ['merchant', 'admin']);
    const product = db().products.find((p) => p.id === params.id);
    if (!product) throw new HttpError(404, 'المنتج غير موجود');
    if (user.role === 'merchant' && product.merchantId !== user.id) {
      throw new HttpError(403, 'ده مش منتجك');
    }
    Object.assign(product, validateProductInput(body, product), { updatedAt: new Date().toISOString() });
    store.save();
    return { product: decorateProduct(product) };
  });

  route('DELETE', '/api/products/:id', async (req, body, params) => {
    const user = requireAuth(req);
    requireRole(user, ['merchant', 'admin']);
    const product = db().products.find((p) => p.id === params.id);
    if (!product) throw new HttpError(404, 'المنتج غير موجود');
    if (user.role === 'merchant' && product.merchantId !== user.id) {
      throw new HttpError(403, 'ده مش منتجك');
    }
    if (db().orders.some((o) => o.productId === product.id)) {
      product.status = 'paused';
      product.updatedAt = new Date().toISOString();
      store.save();
      return { ok: true, pausedInstead: true, message: 'المنتج له طلبات، فتم إيقافه بدل حذفه حفاظًا على السجلات' };
    }
    db().products = db().products.filter((p) => p.id !== product.id);
    store.save();
    return { ok: true };
  });

  route('GET', '/api/public/products/:id', async (req, body, params, query) => {
    const product = db().products.find((p) => p.id === params.id && p.status === 'active');
    if (!product) throw new HttpError(404, 'المنتج غير متاح');
    let marketer = null;
    if (query.ref) {
      try { marketer = resolveMarketer(query.ref); } catch { marketer = null; }
    }
    const { commissionType, commissionValue, merchantId, stock, pricingSource, externalId, ...safe } = product;
    return { product: safe, trackingCode: marketer ? marketer.trackingCode : null };
  });

  route('POST', '/api/public/orders', async (req, body) => {
    requireFields(body, ['productId', 'customerName', 'customerPhone']);
    const product = db().products.find((p) => p.id === body.productId && p.status === 'active');
    if (!product) throw new HttpError(404, 'المنتج غير متاح للطلب');
    const marketer = body.trackingCode ? resolveMarketer(body.trackingCode) : null;
    const order = createOrder({ product, marketer, body, source: 'tracking_link', actorId: 'public' });
    return { order: { code: order.code, total: order.total, status: order.status }, _status: 201 };
  });

  route('GET', '/api/orders', async (req, body, params, query) => {
    const user = requireAuth(req);
    let orders = visibleOrders(user);
    if (query.status) orders = orders.filter((o) => o.status === query.status);
    return { orders: orders.map(decorateOrder) };
  });

  route('POST', '/api/orders', async (req, body) => {
    const user = requireAuth(req);
    requireFields(body, ['productId', 'customerName', 'customerPhone']);
    const product = db().products.find((p) => p.id === body.productId);
    if (!product) throw new HttpError(404, 'المنتج غير موجود');
    let marketer = null;
    if (user.role === 'marketer') {
      if (product.status !== 'active') throw new HttpError(400, 'المنتج غير متاح حاليًا');
      marketer = user;
    } else if (user.role === 'merchant') {
      if (product.merchantId !== user.id) throw new HttpError(403, 'ده مش منتجك');
      marketer = body.trackingCode ? resolveMarketer(body.trackingCode) : null;
    } else {
      marketer = body.trackingCode ? resolveMarketer(body.trackingCode) : null;
    }
    const order = createOrder({ product, marketer, body, source: 'manual', actorId: user.id });
    return { order: decorateOrder(order), _status: 201 };
  });

  route('PATCH', '/api/orders/:id/status', async (req, body, params) => {
    const user = requireAuth(req);
    requireRole(user, ['merchant', 'admin']);
    requireFields(body, ['status']);
    const order = db().orders.find((o) => o.id === params.id);
    if (!order) throw new HttpError(404, 'الطلب غير موجود');
    if (user.role === 'merchant' && order.merchantId !== user.id) {
      throw new HttpError(403, 'ده مش طلب من منتجاتك');
    }
    setOrderStatus(order, body.status, user.id);
    return { order: decorateOrder(order) };
  });

  route('GET', '/api/wallet', async (req) => {
    const user = requireAuth(req);
    requireRole(user, ['marketer']);
    return {
      wallet: walletSummary(user.id, db().orders, db().withdrawals),
      commissions: db().orders.filter((o) => o.marketerId === user.id).map(decorateOrder),
      withdrawals: db().withdrawals.filter((w) => w.marketerId === user.id),
    };
  });

  route('GET', '/api/withdrawals', async (req) => {
    const user = requireAuth(req);
    requireRole(user, ['admin', 'marketer']);
    const list = user.role === 'admin'
      ? db().withdrawals
      : db().withdrawals.filter((w) => w.marketerId === user.id);
    return {
      withdrawals: list.map((w) => ({
        ...w,
        marketerName: (db().users.find((u) => u.id === w.marketerId) || {}).name || null,
      })),
    };
  });

  route('POST', '/api/withdrawals', async (req, body) => {
    const user = requireAuth(req);
    requireRole(user, ['marketer']);
    requireFields(body, ['amount', 'method', 'accountDetails']);
    const amount = roundMoney(cleanNumber(body.amount, 'amount'));
    if (amount <= 0) throw new HttpError(400, 'مبلغ السحب لازم يكون أكبر من صفر');
    const wallet = walletSummary(user.id, db().orders, db().withdrawals);
    if (amount > wallet.withdrawable) {
      throw new HttpError(400, `المتاح للسحب الآن ${wallet.withdrawable} ج فقط`);
    }
    const withdrawal = {
      id: nextId('w'),
      marketerId: user.id,
      amount,
      method: cleanString(body.method, 80),
      accountDetails: cleanString(body.accountDetails, 160),
      status: 'pending',
      note: cleanString(body.note ?? '', 300),
      createdAt: new Date().toISOString(),
      processedAt: null,
    };
    db().withdrawals.unshift(withdrawal);
    store.save();
    return { withdrawal, wallet: walletSummary(user.id, db().orders, db().withdrawals), _status: 201 };
  });

  route('PATCH', '/api/withdrawals/:id', async (req, body, params) => {
    const user = requireAuth(req);
    requireRole(user, ['admin']);
    requireFields(body, ['status']);
    if (!['approved', 'paid', 'rejected'].includes(body.status)) {
      throw new HttpError(400, 'حالة سحب غير صالحة للإجراء ده');
    }
    const withdrawal = db().withdrawals.find((w) => w.id === params.id);
    if (!withdrawal) throw new HttpError(404, 'طلب السحب غير موجود');
    if (withdrawal.status === 'paid' || withdrawal.status === 'rejected') {
      throw new HttpError(409, 'طلب السحب ده اتقفل بالفعل');
    }
    if (body.status === 'paid' && withdrawal.status !== 'approved' && withdrawal.status !== 'pending') {
      throw new HttpError(409, 'لا يمكن صرف طلب السحب في حالته الحالية');
    }
    withdrawal.status = body.status;
    withdrawal.processedAt = new Date().toISOString();
    store.save();
    return { withdrawal };
  });

  route('GET', '/api/users', async (req) => {
    const user = requireAuth(req);
    requireRole(user, ['admin']);
    return { users: db().users.map(publicUser) };
  });

  route('PATCH', '/api/users/:id', async (req, body, params) => {
    const user = requireAuth(req);
    requireRole(user, ['admin']);
    const target = db().users.find((u) => u.id === params.id);
    if (!target) throw new HttpError(404, 'المستخدم غير موجود');
    if (body.status !== undefined) {
      if (!['active', 'disabled'].includes(body.status)) throw new HttpError(400, 'حالة مستخدم غير معروفة');
      if (target.id === user.id && body.status === 'disabled') {
        throw new HttpError(400, 'لا يمكنك إيقاف حسابك بنفسك');
      }
      target.status = body.status;
    }
    if (body.role !== undefined) {
      if (!['admin', 'merchant', 'marketer'].includes(body.role)) throw new HttpError(400, 'دور غير معروف');
      if (target.id === user.id && body.role !== 'admin') {
        throw new HttpError(400, 'لا يمكنك تغيير دور حسابك بنفسك');
      }
      target.role = body.role;
      if (target.role === 'marketer' && !target.trackingCode) {
        target.trackingCode = `MKT-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
      }
    }
    store.save();
    return { user: publicUser(target) };
  });

  /**
   * مكتبة كريتيفز المنتج: التاجر يضيف صور وفيديوهات لكل لون،
   * والمسوّق ينزّلها كلها أو حسب اللون.
   */
  function visibleProductForCreatives(user, productId) {
    const product = db().products.find((prod) => prod.id === productId);
    if (!product) throw new HttpError(404, 'المنتج غير موجود');
    if (user.role === 'merchant' && product.merchantId !== user.id) throw new HttpError(403, 'ده مش منتجك');
    if (user.role === 'marketer' && product.status !== 'active') throw new HttpError(404, 'المنتج غير متاح');
    return product;
  }

  route('GET', '/api/products/:id/creatives', async (req, body, params) => {
    const user = requireAuth(req);
    const product = visibleProductForCreatives(user, params.id);
    const creatives = db().creatives.filter((c) => c.productId === product.id);
    const byColor = {};
    for (const c of creatives) {
      const key = c.color || 'عام';
      if (!byColor[key]) byColor[key] = [];
      byColor[key].push(c);
    }
    return { productId: product.id, productName: product.name, colors: product.colors || [], creatives, byColor };
  });

  route('POST', '/api/products/:id/creatives', async (req, body, params) => {
    const user = requireAuth(req);
    requireRole(user, ['merchant', 'admin']);
    const product = visibleProductForCreatives(user, params.id);
    requireFields(body, ['type', 'url']);
    if (!['image', 'video'].includes(body.type)) throw new HttpError(400, 'نوع الكريتيف لازم image أو video');
    const url = cleanString(body.url, 500);
    if (!/^https:\/\//i.test(url)) throw new HttpError(400, 'رابط الكريتيف لازم يبدأ بـ https://');
    const creative = {
      id: nextId('cr'),
      productId: product.id,
      merchantId: product.merchantId,
      color: cleanString(body.color || '', 60),
      type: body.type,
      title: cleanString(body.title || (body.type === 'video' ? 'فيديو' : 'صورة'), 160),
      url,
      createdAt: new Date().toISOString(),
    };
    db().creatives.push(creative);
    store.save();
    return { creative, _status: 201 };
  });

  route('DELETE', '/api/creatives/:id', async (req, body, params) => {
    const user = requireAuth(req);
    requireRole(user, ['merchant', 'admin']);
    const creative = db().creatives.find((c) => c.id === params.id);
    if (!creative) throw new HttpError(404, 'الكريتيف غير موجود');
    if (user.role === 'merchant' && creative.merchantId !== user.id) throw new HttpError(403, 'ده مش كريتيف منتجاتك');
    db().creatives = db().creatives.filter((c) => c.id !== creative.id);
    store.save();
    return { ok: true };
  });

  // تنزيل كل كريتيفز المنتج (كل الألوان، صور وفيديوهات) في ZIP واحد منظم بمجلدات الألوان
  route('GET', '/api/products/:id/creatives.zip', async (req, body, params, query) => {
    const user = requireAuth(req);
    const product = visibleProductForCreatives(user, params.id);
    let creatives = db().creatives.filter((c) => c.productId === product.id);
    if (query.color) creatives = creatives.filter((c) => (c.color || 'عام') === query.color);
    if (creatives.length === 0) throw new HttpError(404, 'لا توجد كريتيفز للتنزيل');
    const files = [];
    let total = 0;
    for (const [index, creative] of creatives.entries()) {
      const url = new URL(creative.url);
      if (url.protocol !== 'https:' || ['localhost', '127.0.0.1', '::1'].includes(url.hostname)) {
        continue;
      }
      const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(30000) });
      if (!res.ok) continue;
      const data = Buffer.from(await res.arrayBuffer());
      total += data.length;
      if (data.length > 50 * 1024 * 1024 || total > 200 * 1024 * 1024) {
        throw new HttpError(413, 'حجم الكريتيفز أكبر من حد التنزيل دفعة واحدة');
      }
      const extMatch = url.pathname.match(/\.(png|jpe?g|webp|gif|mp4|mov|webm)$/i);
      const ext = extMatch ? extMatch[1].toLowerCase() : (creative.type === 'video' ? 'mp4' : 'jpg');
      const safe = (value) => String(value || '').replace(/[\\/:*?"<>|]/g, '-').trim() || 'عام';
      files.push({
        name: `${safe(creative.color || 'عام')}/${safe(creative.title)}-${index + 1}.${ext}`,
        data,
      });
    }
    if (files.length === 0) throw new HttpError(502, 'تعذر جلب ملفات الكريتيفز من روابطها');
    return { _zip: createZip(files), _filename: `creatives-${product.id}.zip` };
  });

  /**
   * قاعدة تسعير المسوّق: التاجر يحددها بنفسه من داخل النظام —
   * نسبة أقل من سعر المتجر أو مبلغ ثابت أقل منه — وتسري على منتجاته
   * المستوردة (pricingSource=merchant_rule) في الطلبات الجديدة.
   */
  route('GET', '/api/merchant/pricing', async (req, body, params, query) => {
    const user = requireAuth(req);
    requireRole(user, ['merchant', 'admin']);
    const merchantId = user.role === 'admin' ? (query.merchantId || user.id) : user.id;
    const merchant = db().users.find((u) => u.id === merchantId && u.role === 'merchant');
    if (!merchant) throw new HttpError(404, 'التاجر غير موجود');
    return { merchantId: merchant.id, merchantName: merchant.name, pricingRule: merchantPricingRule(merchant.id) };
  });

  route('PATCH', '/api/merchant/pricing', async (req, body) => {
    const user = requireAuth(req);
    requireRole(user, ['merchant', 'admin']);
    requireFields(body, ['mode', 'value']);
    if (!PRICING_MODES.includes(body.mode)) {
      throw new HttpError(400, 'وضع التسعير لازم يكون percent أو fixed_amount');
    }
    const value = cleanNumber(body.value, 'value');
    if (value < 0) throw new HttpError(400, 'قيمة التسعير لا يمكن تكون سالبة');
    if (body.mode === 'percent' && value > 100) throw new HttpError(400, 'النسبة لا يمكن تتجاوز 100%');
    let merchant = user;
    if (user.role === 'admin') {
      requireFields(body, ['merchantId']);
      merchant = db().users.find((u) => u.id === body.merchantId && u.role === 'merchant');
      if (!merchant) throw new HttpError(404, 'التاجر غير موجود');
    }
    merchant.pricingRule = { mode: body.mode, value: roundMoney(value) };
    store.save();
    return { merchantId: merchant.id, pricingRule: merchant.pricingRule };
  });

  function importProductsForMerchant(merchantId, items) {
    let imported = 0;
    let updated = 0;
    const results = [];
    for (const item of items.slice(0, 500)) {
      try {
        const externalId = String(item.externalId || item.id || '').trim();
        const name = cleanString(item.name, 200);
        if (!externalId || !name) throw new HttpError(400, 'كل منتج يحتاج externalId واسم');
        const listPrice = cleanNumber(item.price ?? item.storePrice, 'price');
        const salePriceRaw = item.salePrice ?? item.sale_price ?? null;
        const storePrice = salePriceRaw ? cleanNumber(salePriceRaw, 'salePrice') : listPrice;
        if (storePrice <= 0) throw new HttpError(400, 'سعر المنتج لازم يكون أكبر من صفر');
        const now = new Date().toISOString();
        const fields = {
          merchantId,
          externalId,
          source: cleanString(item.source || 'easyorders', 40),
          name,
          description: cleanString(item.description || '', 1000),
          category: cleanString(
            item.category || (Array.isArray(item.categories) ? item.categories[0] : '') || 'عام', 80),
          price: roundMoney(storePrice),
          comparePrice: listPrice > storePrice ? roundMoney(listPrice) : null,
          commissionType: 'percent',
          commissionValue: 0,
          pricingSource: 'merchant_rule',
          status: item.hidden ? 'paused' : 'active',
          stock: item.quantity === undefined ? null : Math.max(0, Math.floor(Number(item.quantity) || 0)),
          imageUrl: cleanString(item.thumb || item.imageUrl || '', 500),
          externalSlug: cleanString(item.slug || '', 120),
          colors: Array.isArray(item.colors)
            ? item.colors.map((c) => cleanString(c, 60)).filter(Boolean).slice(0, 50)
            : [],
          updatedAt: now,
        };
        const existing = db().products.find(
          (prod) => prod.merchantId === merchantId && prod.externalId === externalId);
        if (existing) {
          Object.assign(existing, fields);
          updated += 1;
          results.push({ externalId, action: 'updated', product: decorateProduct(existing) });
        } else {
          const product = { id: nextId('p'), ...fields, createdAt: now };
          db().products.unshift(product);
          imported += 1;
          results.push({ externalId, action: 'imported', product: decorateProduct(product) });
        }
      } catch (err) {
        results.push({ externalId: item.externalId || item.id || null, error: err.message });
      }
    }
    // صور المنتج المستوردة تدخل مكتبة الكريتيفز تلقائيًا (لون عام) لو مش موجودة
    for (const item of items.slice(0, 500)) {
      const product = db().products.find(
        (prod) => prod.merchantId === merchantId && prod.externalId === String(item.externalId || item.id || ''));
      if (!product || !Array.isArray(item.images)) continue;
      for (const url of item.images.slice(0, 50)) {
        const cleanUrl = cleanString(url, 500);
        if (!/^https:\/\//i.test(cleanUrl)) continue;
        if (db().creatives.some((c) => c.productId === product.id && c.url === cleanUrl)) continue;
        db().creatives.push({
          id: nextId('cr'), productId: product.id, merchantId, color: '',
          type: 'image', title: 'صورة منتج من EasyOrders', url: cleanUrl,
          createdAt: new Date().toISOString(),
        });
      }
    }
    store.save();
    return { imported, updated, pricingRule: merchantPricingRule(merchantId), results };
  }

  /**
   * استيراد/مزامنة منتجات من مصدر خارجي (EasyOrders API) — التاجر لمنتجاته
   * والأدمن لأي تاجر. التحديث بنفس externalId بدل التكرار. سعر المتجر هو
   * sale_price إن وجد وإلا price، وسعر المسوّق يتحسب بقاعدة تسعير التاجر.
   */
  route('POST', '/api/import/products', async (req, body) => {
    const user = requireAuth(req);
    requireRole(user, ['merchant', 'admin']);
    if (!Array.isArray(body.products) || body.products.length === 0) {
      throw new HttpError(400, 'ابعت products كمصفوفة فيها منتج واحد على الأقل');
    }
    let merchantId = user.id;
    if (user.role === 'admin') {
      requireFields(body, ['merchantId']);
      const merchant = db().users.find((u) => u.id === body.merchantId && u.role === 'merchant');
      if (!merchant) throw new HttpError(404, 'التاجر غير موجود');
      merchantId = merchant.id;
    }
    return importProductsForMerchant(merchantId, body.products);
  });

  /**
   * ربط متجر التاجر بـ EasyOrders API: التاجر الجديد يدخل مفتاح API الخاص
   * بموقعه، فيتم التحقق منه واستيراد منتجاته (أسعار/ألوان/صور) تلقائيًا.
   * المفتاح يتحفظ مشفرًا ولا يرجع للواجهة إلا مقنّعًا.
   */
  function integrationStatus(user) {
    const integration = user.easyOrdersIntegration;
    if (!integration) return { connected: false };
    return {
      connected: true,
      maskedKey: integration.maskedKey,
      storeId: integration.storeId || null,
      lastSyncAt: integration.lastSyncAt || null,
      productCount: db().products.filter(
        (prod) => prod.merchantId === user.id && prod.source === 'easyorders').length,
    };
  }

  route('GET', '/api/merchant/integrations/easyorders', async (req) => {
    const user = requireAuth(req);
    requireRole(user, ['merchant']);
    return integrationStatus(user);
  });

  route('POST', '/api/merchant/integrations/easyorders/connect', async (req, body) => {
    const user = requireAuth(req);
    requireRole(user, ['merchant']);
    requireFields(body, ['apiKey']);
    const apiKey = String(body.apiKey).trim();
    if (apiKey.length < 8) throw new HttpError(400, 'مفتاح API قصير جدًا — انسخه كاملًا من EasyOrders');
    let fetched;
    try {
      fetched = await fetchStoreProducts(options.easyOrdersFetch || fetch, apiKey);
    } catch (err) {
      throw new HttpError(err.status || 502, err.message);
    }
    user.easyOrdersIntegration = {
      encryptedKey: encryptSecret(apiKey),
      maskedKey: maskSecret(apiKey),
      storeId: fetched.storeId,
      connectedAt: new Date().toISOString(),
      lastSyncAt: new Date().toISOString(),
    };
    const result = importProductsForMerchant(user.id, fetched.products);
    store.save();
    return { ...integrationStatus(user), imported: result.imported, updated: result.updated };
  });

  route('POST', '/api/merchant/integrations/easyorders/sync', async (req) => {
    const user = requireAuth(req);
    requireRole(user, ['merchant']);
    if (!user.easyOrdersIntegration) throw new HttpError(400, 'اربط متجرك بـ EasyOrders API أولًا');
    let apiKey;
    try {
      apiKey = decryptSecret(user.easyOrdersIntegration.encryptedKey);
    } catch {
      throw new HttpError(500, 'تعذر قراءة مفتاح API المحفوظ — أعد الربط');
    }
    let fetched;
    try {
      fetched = await fetchStoreProducts(options.easyOrdersFetch || fetch, apiKey);
    } catch (err) {
      throw new HttpError(err.status || 502, err.message);
    }
    const result = importProductsForMerchant(user.id, fetched.products);
    user.easyOrdersIntegration.storeId = fetched.storeId;
    user.easyOrdersIntegration.lastSyncAt = new Date().toISOString();
    store.save();
    return { ...integrationStatus(user), imported: result.imported, updated: result.updated };
  });

  route('DELETE', '/api/merchant/integrations/easyorders', async (req) => {
    const user = requireAuth(req);
    requireRole(user, ['merchant']);
    delete user.easyOrdersIntegration;
    store.save();
    return { connected: false };
  });

  /**
   * استيراد طلبات يدوي (JSON) — جسر عملي قبل أي ربط API:
   * التاجر يستورد طلبات منتجاته، والأدمن يستورد لأي منتج.
   * كل عنصر: { externalId?, productId, trackingCode?, status?, customerName, customerPhone, quantity?, governorate?, address? }
   * تكرار externalId لنفس المنتج يتم تجاهله (idempotent تقريبًا).
   */
  route('POST', '/api/import/orders', async (req, body) => {
    const user = requireAuth(req);
    requireRole(user, ['merchant', 'admin']);
    if (!Array.isArray(body.orders) || body.orders.length === 0) {
      throw new HttpError(400, 'ابعت orders كمصفوفة فيها طلب واحد على الأقل');
    }
    const results = [];
    for (const item of body.orders.slice(0, 200)) {
      try {
        const product = db().products.find((p) => p.id === item.productId);
        if (!product) throw new HttpError(404, 'المنتج غير موجود');
        if (user.role === 'merchant' && product.merchantId !== user.id) {
          throw new HttpError(403, 'ده مش منتجك');
        }
        if (item.externalId && db().orders.some(
          (o) => o.externalId === String(item.externalId) && o.productId === product.id,
        )) {
          results.push({ externalId: item.externalId, skipped: 'duplicate' });
          continue;
        }
        const status = mapExternalStatus(item.status || 'new');
        if (!status) throw new HttpError(400, `حالة غير معروفة: ${item.status}`);
        const marketer = item.trackingCode ? resolveMarketer(item.trackingCode) : null;
        const order = createOrder({
          product, marketer, body: item, source: 'import',
          externalId: item.externalId, status, actorId: user.id,
        });
        results.push({ externalId: item.externalId || null, orderCode: order.code, status: order.status });
      } catch (err) {
        results.push({ externalId: item.externalId || null, error: err.message });
      }
    }
    return { results };
  });

  /**
   * هيكل ويب هوك EasyOrders لاحقًا — غير مفعّل افتراضيًا.
   * يتفعّل فقط لو EASYORDERS_WEBHOOK_SECRET مضبوط، وبيتحقق من هيدر x-webhook-secret.
   * الصيغة المتوقعة هنا صيغة داخلية مبسطة؛ عند الربط الحقيقي تُراجع وثائق EasyOrders
   * ويتظبط تحويل الحقول (mapping) في مكان واحد.
   */
  route('POST', '/api/integrations/easyorders/webhook', async (req, body) => {
    if (!easyOrdersSecret) {
      throw new HttpError(503, 'ربط EasyOrders غير مفعّل في الـ MVP — يحتاج إعداد السر والتحقق من وثائق الربط أولًا');
    }
    const provided = req.headers['x-webhook-secret'] || '';
    const a = Buffer.from(String(provided));
    const b = Buffer.from(easyOrdersSecret);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      throw new HttpError(401, 'سر الويب هوك غير صحيح');
    }
    requireFields(body, ['externalId', 'productId', 'customerName', 'customerPhone']);
    const product = db().products.find((p) => p.id === body.productId);
    if (!product) throw new HttpError(404, 'المنتج غير موجود — اربط منتج EasyOrders بمنتج داخلي أولًا');
    const status = mapExternalStatus(body.status || 'new');
    if (!status) throw new HttpError(400, `حالة غير معروفة: ${body.status}`);
    const existing = db().orders.find(
      (o) => o.externalId === String(body.externalId) && o.source === 'easyorders',
    );
    if (existing) {
      if (existing.status !== status) setOrderStatus(existing, status, 'easyorders-webhook');
      return { ok: true, updated: true, order: decorateOrder(existing) };
    }
    const marketer = body.trackingCode ? resolveMarketer(body.trackingCode) : null;
    const order = createOrder({
      product, marketer, body, source: 'easyorders',
      externalId: body.externalId, status, actorId: 'easyorders-webhook',
    });
    return { ok: true, created: true, order: decorateOrder(order), _status: 201 };
  });

  function matchRoute(method, pathname) {
    const parts = pathname.split('/').filter(Boolean);
    for (const r of routes) {
      if (r.method !== method || r.parts.length !== parts.length) continue;
      const params = {};
      let ok = true;
      r.parts.forEach((part, i) => {
        if (part.startsWith(':')) params[part.slice(1)] = decodeURIComponent(parts[i]);
        else if (part !== parts[i]) ok = false;
      });
      if (ok) return { handler: r.handler, params };
    }
    return null;
  }

  function readBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      req.on('data', (chunk) => {
        size += chunk.length;
        if (size > 1024 * 1024) {
          reject(new HttpError(413, 'حجم الطلب أكبر من المسموح'));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        if (chunks.length === 0) return resolve({});
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch {
          reject(new HttpError(400, 'جسم الطلب لازم يكون JSON صحيح'));
        }
      });
      req.on('error', reject);
    });
  }

  function sendJson(res, status, payload, cookie) {
    const headers = {
      'Content-Type': 'application/json; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin',
    };
    if (cookie) headers['Set-Cookie'] = cookie;
    res.writeHead(status, headers);
    res.end(JSON.stringify(payload));
  }

  async function handler(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const pathname = url.pathname;
    try {
      // صفحة منتج عامة برابط تتبع: /p/<productId>?ref=<code>
      if (req.method === 'GET' && (STATIC_FILES[pathname] || pathname.startsWith('/p/'))) {
        const [file, type] = STATIC_FILES[pathname] || STATIC_FILES['/'];
        const content = fs.readFileSync(path.join(PUBLIC_DIR, file));
        res.writeHead(200, {
          'Content-Type': type,
          'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'same-origin',
        });
        res.end(content);
        return;
      }
      const matched = matchRoute(req.method, pathname);
      if (!matched) throw new HttpError(404, 'المسار غير موجود');
      const body = ['POST', 'PATCH', 'PUT'].includes(req.method) ? await readBody(req) : {};
      const query = Object.fromEntries(url.searchParams.entries());
      const result = await matched.handler(req, body, matched.params, query);
      const { _cookie, _status, _zip, _filename, ...payload } = result || {};
      if (_zip) {
        res.writeHead(200, {
          'Content-Type': 'application/zip',
          'Content-Disposition': `attachment; filename="${_filename || 'creatives.zip'}"`,
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(_zip);
        return;
      }
      sendJson(res, _status || 200, payload, _cookie);
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      if (status === 500) console.error(err);
      sendJson(res, status, { error: status === 500 ? 'حدث خطأ داخلي' : err.message });
    }
  }

  return { handler, store };
}

module.exports = { createApp, HttpError };
