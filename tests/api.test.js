'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createApp } = require('../src/app');

async function startServer(t, options = {}) {
  const { handler } = createApp({ dbPath: null, sessionSecret: 'test-secret', ...options });
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}

async function call(base, path, { method = 'GET', body, cookie, headers = {} } = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  const setCookie = res.headers.get('set-cookie');
  return { status: res.status, data, cookie: setCookie ? setCookie.split(';')[0] : cookie };
}

async function login(base, email, password) {
  const res = await call(base, '/api/auth/login', { method: 'POST', body: { email, password } });
  assert.equal(res.status, 200, `login ${email}`);
  return res.cookie;
}

test('صلاحيات: من غير دخول 401، والمسوّق لا يدير منتجات ولا مستخدمين', async (t) => {
  const base = await startServer(t);
  assert.equal((await call(base, '/api/products')).status, 401);
  assert.equal((await call(base, '/api/me')).status, 401);

  const marketer = await login(base, 'marketer@demo.local', 'Marketer123!');
  const create = await call(base, '/api/products', {
    method: 'POST', cookie: marketer,
    body: { name: 'منتج', price: 100, commissionType: 'fixed', commissionValue: 10 },
  });
  assert.equal(create.status, 403);
  assert.equal((await call(base, '/api/users', { cookie: marketer })).status, 403);

  // المسوّق يشوف النشط فقط، مش الموقوف
  const { data } = await call(base, '/api/products', { cookie: marketer });
  assert.ok(data.products.every((p) => p.status === 'active'));
  assert.ok(!data.products.some((p) => p.id === 'p_paused'));
});

test('صلاحيات: التاجر لا يعدّل منتج تاجر تاني ولا طلباته', async (t) => {
  const base = await startServer(t);
  const merchant = await login(base, 'merchant@demo.local', 'Merchant123!');
  const patch = await call(base, '/api/products/p_perfume', {
    method: 'PATCH', cookie: merchant, body: { price: 1 },
  });
  assert.equal(patch.status, 403);
  const { data } = await call(base, '/api/orders', { cookie: merchant });
  assert.ok(data.orders.every((o) => o.merchantId === 'u_merchant'));
});

test('دورة كاملة: طلب برابط تتبع ← تسليم ← عمولة مستحقة ← سحب ← اعتماد وصرف', async (t) => {
  const base = await startServer(t);

  // طلب عام بكود تتبع المسوّق التجريبي
  const placed = await call(base, '/api/public/orders', {
    method: 'POST',
    body: {
      productId: 'p_bag', trackingCode: 'DEMO-MKT-1',
      customerName: 'عميلة اختبار', customerPhone: '01012345678', quantity: 2,
    },
  });
  assert.equal(placed.status, 201);
  assert.equal(placed.data.order.total, 1700);

  const marketer = await login(base, 'marketer@demo.local', 'Marketer123!');
  let wallet = (await call(base, '/api/wallet', { cookie: marketer })).data.wallet;
  // seed: مستحق 330، محجوز 100 => متاح 230. الطلب الجديد عمولته 300 متوقعة.
  assert.equal(wallet.earned, 330);
  assert.equal(wallet.withdrawable, 230);
  assert.equal(wallet.pending, 400);

  // التاجر يسلّم الطلب => العمولة تبقى مستحقة
  const merchant = await login(base, 'merchant@demo.local', 'Merchant123!');
  const orders = (await call(base, '/api/orders', { cookie: merchant })).data.orders;
  const newOrder = orders.find((o) => o.code === placed.data.order.code);
  assert.equal(newOrder.marketerId, 'u_marketer');
  assert.equal(newOrder.commissionAmount, 300);
  const delivered = await call(base, `/api/orders/${newOrder.id}/status`, {
    method: 'PATCH', cookie: merchant, body: { status: 'delivered' },
  });
  assert.equal(delivered.status, 200);
  assert.equal(delivered.data.order.commissionStatus, 'earned');

  wallet = (await call(base, '/api/wallet', { cookie: marketer })).data.wallet;
  assert.equal(wallet.earned, 630);
  assert.equal(wallet.withdrawable, 530);

  // سحب أكبر من المتاح يترفض، وسحب صحيح يتحجز من الرصيد
  const tooMuch = await call(base, '/api/withdrawals', {
    method: 'POST', cookie: marketer,
    body: { amount: 9999, method: 'محفظة موبايل', accountDetails: '01012345678' },
  });
  assert.equal(tooMuch.status, 400);
  const withdrawal = await call(base, '/api/withdrawals', {
    method: 'POST', cookie: marketer,
    body: { amount: 200, method: 'محفظة موبايل', accountDetails: '01012345678' },
  });
  assert.equal(withdrawal.status, 201);
  assert.equal(withdrawal.data.wallet.withdrawable, 330);

  // الأدمن يعتمد ويصرف
  const admin = await login(base, 'admin@demo.local', 'Admin123!');
  const wid = withdrawal.data.withdrawal.id;
  assert.equal((await call(base, `/api/withdrawals/${wid}`, {
    method: 'PATCH', cookie: admin, body: { status: 'approved' },
  })).status, 200);
  assert.equal((await call(base, `/api/withdrawals/${wid}`, {
    method: 'PATCH', cookie: admin, body: { status: 'paid' },
  })).status, 200);
  wallet = (await call(base, '/api/wallet', { cookie: marketer })).data.wallet;
  assert.equal(wallet.paidOut, 200);
  assert.equal(wallet.withdrawable, 330);
});

test('مرتجع بعد التسليم يلغي استحقاق العمولة، وانتقال ممنوع يترفض', async (t) => {
  const base = await startServer(t);
  const merchant = await login(base, 'merchant@demo.local', 'Merchant123!');
  const marketer = await login(base, 'marketer@demo.local', 'Marketer123!');

  const before = (await call(base, '/api/wallet', { cookie: marketer })).data.wallet;
  assert.equal(before.earned, 330);

  // o_1001 مسلّم بعمولة 150 — إرجاعه ينقص المستحق
  const returned = await call(base, '/api/orders/o_1001/status', {
    method: 'PATCH', cookie: merchant, body: { status: 'returned' },
  });
  assert.equal(returned.status, 200);
  assert.equal(returned.data.order.commissionStatus, 'void');
  const after = (await call(base, '/api/wallet', { cookie: marketer })).data.wallet;
  assert.equal(after.earned, 180);

  // من مرتجع لأي حالة تانية ممنوع
  const illegal = await call(base, '/api/orders/o_1001/status', {
    method: 'PATCH', cookie: merchant, body: { status: 'delivered' },
  });
  assert.equal(illegal.status, 409);
});

test('تسجيل حساب جديد كمسوّق يولّد كود تتبع، والتسجيل كأدمن ممنوع', async (t) => {
  const base = await startServer(t);
  const reg = await call(base, '/api/auth/register', {
    method: 'POST',
    body: { name: 'مسوّقة جديدة', email: 'new@demo.local', password: 'Password123!', role: 'marketer' },
  });
  assert.equal(reg.status, 201);
  assert.match(reg.data.user.trackingCode, /^MKT-/);

  const adminReg = await call(base, '/api/auth/register', {
    method: 'POST',
    body: { name: 'x', email: 'x@demo.local', password: 'Password123!', role: 'admin' },
  });
  assert.equal(adminReg.status, 400);
});

test('استيراد الطلبات: إنشاء + تجاهل المكرر بنفس الرقم الخارجي', async (t) => {
  const base = await startServer(t);
  const merchant = await login(base, 'merchant@demo.local', 'Merchant123!');
  const payload = {
    orders: [{
      externalId: 'EXT-9', productId: 'p_bag', trackingCode: 'DEMO-MKT-1',
      status: 'delivered', customerName: 'عميل مستورد', customerPhone: '01000000000', quantity: 1,
    }],
  };
  const first = await call(base, '/api/import/orders', { method: 'POST', cookie: merchant, body: payload });
  assert.equal(first.status, 200);
  assert.ok(first.data.results[0].orderCode);
  const second = await call(base, '/api/import/orders', { method: 'POST', cookie: merchant, body: payload });
  assert.equal(second.data.results[0].skipped, 'duplicate');
});

test('ويب هوك EasyOrders: غير مفعّل من غير سر، ويشتغل بسر صحيح فقط', async (t) => {
  const baseOff = await startServer(t);
  const off = await call(baseOff, '/api/integrations/easyorders/webhook', {
    method: 'POST',
    body: { externalId: 'EO-1', productId: 'p_bag', customerName: 'x', customerPhone: '01' },
  });
  assert.equal(off.status, 503);

  const base = await startServer(t, { easyOrdersWebhookSecret: 'whsec-test' });
  const wrong = await call(base, '/api/integrations/easyorders/webhook', {
    method: 'POST', headers: { 'x-webhook-secret': 'wrong' },
    body: { externalId: 'EO-1', productId: 'p_bag', customerName: 'x', customerPhone: '01' },
  });
  assert.equal(wrong.status, 401);
  const ok = await call(base, '/api/integrations/easyorders/webhook', {
    method: 'POST', headers: { 'x-webhook-secret': 'whsec-test' },
    body: {
      externalId: 'EO-1', productId: 'p_bag', trackingCode: 'DEMO-MKT-1',
      status: 'completed', customerName: 'عميل ويب هوك', customerPhone: '01000000000',
    },
  });
  assert.equal(ok.status, 201);
  assert.equal(ok.data.order.status, 'collected');
  assert.equal(ok.data.order.commissionStatus, 'earned');
});

test('التاجر يحدد تسعير المسوّق من النظام ويسري على المنتجات المستوردة', async (t) => {
  const base = await startServer(t);
  const merchant = await login(base, 'merchant@demo.local', 'Merchant123!');
  const marketer = await login(base, 'marketer@demo.local', 'Marketer123!');

  // المسوّق لا يغيّر قاعدة التسعير
  assert.equal((await call(base, '/api/merchant/pricing', {
    method: 'PATCH', cookie: marketer, body: { mode: 'percent', value: 50 },
  })).status, 403);

  // استيراد منتج بصيغة EasyOrders: سعر المتجر = salePrice
  const imp = await call(base, '/api/import/products', {
    method: 'POST', cookie: merchant,
    body: { products: [{ externalId: 'EO-1', name: 'عباية فريدة', price: 1200, salePrice: 949, slug: 'farida-2027' }] },
  });
  assert.equal(imp.status, 200);
  assert.equal(imp.data.imported, 1);
  // القاعدة الافتراضية للتاجر التجريبي: 20%
  assert.equal(imp.data.results[0].product.storePrice, 949);
  assert.equal(imp.data.results[0].product.marketerPrice, 759.2);
  assert.equal(imp.data.results[0].product.commissionPerUnit, 189.8);

  // إعادة الاستيراد تحدّث ولا تكرر
  const again = await call(base, '/api/import/products', {
    method: 'POST', cookie: merchant,
    body: { products: [{ externalId: 'EO-1', name: 'عباية فريدة', price: 1200, salePrice: 949 }] },
  });
  assert.equal(again.data.updated, 1);

  // التاجر يغيّر القاعدة لمبلغ ثابت 150
  const set = await call(base, '/api/merchant/pricing', {
    method: 'PATCH', cookie: merchant, body: { mode: 'fixed_amount', value: 150 },
  });
  assert.equal(set.status, 200);
  const products = (await call(base, '/api/products', { cookie: marketer })).data.products;
  const farida = products.find((p) => p.externalId === 'EO-1');
  assert.equal(farida.marketerPrice, 799);
  assert.equal(farida.commissionPerUnit, 150);

  // طلب جديد ياخد لقطة العمولة بالقاعدة الحالية
  const order = await call(base, '/api/public/orders', {
    method: 'POST',
    body: { productId: farida.id, trackingCode: 'DEMO-MKT-1', customerName: 'عميلة', customerPhone: '01000000000', quantity: 2 },
  });
  assert.equal(order.status, 201);
  const orders = (await call(base, '/api/orders', { cookie: merchant })).data.orders;
  assert.equal(orders.find((o) => o.code === order.data.order.code).commissionAmount, 300);
});

test('الكريتيفز: التاجر يضيف صور وفيديوهات لكل لون والمسوّق يشوفها مجمعة', async (t) => {
  const base = await startServer(t);
  const merchant = await login(base, 'merchant@demo.local', 'Merchant123!');
  const marketer = await login(base, 'marketer@demo.local', 'Marketer123!');

  const img = await call(base, '/api/products/p_bag/creatives', {
    method: 'POST', cookie: merchant,
    body: { color: 'نبيتي', type: 'image', title: 'صورة النبيتي', url: 'https://example.com/burgundy.jpg' },
  });
  assert.equal(img.status, 201);
  const vid = await call(base, '/api/products/p_bag/creatives', {
    method: 'POST', cookie: merchant,
    body: { color: 'نبيتي', type: 'video', title: 'فيديو النبيتي', url: 'https://example.com/burgundy.mp4' },
  });
  assert.equal(vid.status, 201);

  // المسوّق لا يضيف كريتيف
  assert.equal((await call(base, '/api/products/p_bag/creatives', {
    method: 'POST', cookie: marketer,
    body: { color: 'أسود', type: 'image', url: 'https://example.com/black.jpg' },
  })).status, 403);

  const list = await call(base, '/api/products/p_bag/creatives', { cookie: marketer });
  assert.equal(list.status, 200);
  assert.equal(list.data.byColor['نبيتي'].length, 2);
  assert.deepEqual(list.data.byColor['نبيتي'].map((c) => c.type).sort(), ['image', 'video']);
});

test('استيراد منتج بصوره يدخل صوره مكتبة الكريتيفز تلقائيًا', async (t) => {
  const base = await startServer(t);
  const merchant = await login(base, 'merchant@demo.local', 'Merchant123!');
  const imp = await call(base, '/api/import/products', {
    method: 'POST', cookie: merchant,
    body: { products: [{
      externalId: 'EO-CR-1', name: 'منتج بألوان', price: 1200, salePrice: 949,
      colors: ['نبيتي', 'أسود'], images: ['https://example.com/a.jpg', 'https://example.com/b.jpg'],
    }] },
  });
  assert.equal(imp.status, 200);
  const productId = imp.data.results[0].product.id;
  assert.deepEqual(imp.data.results[0].product.colors, ['نبيتي', 'أسود']);
  const list = await call(base, `/api/products/${productId}/creatives`, { cookie: merchant });
  assert.equal(list.data.creatives.length, 2);
});

test('إنشاء ZIP للكريتيفز بتنظيم مجلدات الألوان', () => {
  const { createZip } = require('../src/zip');
  const zip = createZip([
    { name: 'نبيتي/صورة-1.jpg', data: Buffer.from('fake-jpeg') },
    { name: 'أسود/فيديو-1.mp4', data: Buffer.from('fake-mp4') },
  ]);
  assert.equal(zip.readUInt32LE(0), 0x04034b50);
  assert.ok(zip.includes(Buffer.from('نبيتي/صورة-1.jpg')));
  assert.ok(zip.includes(Buffer.from('fake-mp4')));
});

test('التاجر الجديد يربط موقعه بـ EasyOrders API فتستورد منتجاته تلقائيًا', async (t) => {
  const fakeEasyOrders = async (url, opts) => {
    const key = opts.headers['Api-Key'];
    const json = (status, payload) => ({ status, json: async () => payload });
    if (key !== 'valid-key-1234') return json(401, { message: 'unauthorized' });
    if (url.endsWith('/products')) {
      return json(200, [{ id: 'eo-1', name: 'عباية تجريبية', price: 1200, slug: 'test-1', thumb: 'https://example.com/t.jpg', hidden: false, store_id: 'store-9' }]);
    }
    return json(200, {
      id: 'eo-1', name: 'عباية تجريبية', price: 1200, sale_price: 949, slug: 'test-1',
      thumb: 'https://example.com/t.jpg', hidden: false, store_id: 'store-9',
      images: ['https://example.com/a.jpg'],
      variations: [{ name: 'اللون', props: [{ name: 'نبيتي' }, { name: 'أسود' }] }],
    });
  };
  const base = await startServer(t, { easyOrdersFetch: fakeEasyOrders });

  // تسجيل تاجر جديد
  const reg = await call(base, '/api/auth/register', {
    method: 'POST',
    body: { name: 'تاجر جديد', email: 'new-merchant@test.local', password: 'Merchant123!', role: 'merchant' },
  });
  assert.equal(reg.status, 201);
  const merchant = reg.cookie;

  // مفتاح غلط يترفض ولا يتحفظ
  const bad = await call(base, '/api/merchant/integrations/easyorders/connect', {
    method: 'POST', cookie: merchant, body: { apiKey: 'wrong-key-9999' },
  });
  assert.equal(bad.status, 401);
  assert.equal((await call(base, '/api/merchant/integrations/easyorders', { cookie: merchant })).data.connected, false);

  // مفتاح صح: ربط + استيراد، والمفتاح لا يرجع إلا مقنّعًا
  const ok = await call(base, '/api/merchant/integrations/easyorders/connect', {
    method: 'POST', cookie: merchant, body: { apiKey: 'valid-key-1234' },
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.connected, true);
  assert.equal(ok.data.imported, 1);
  assert.equal(ok.data.maskedKey, '••••1234');
  assert.ok(!JSON.stringify(ok.data).includes('valid-key'));

  const products = (await call(base, '/api/products', { cookie: merchant })).data.products;
  const imported = products.find((p) => p.externalId === 'eo-1');
  assert.equal(imported.storePrice, 949);
  assert.deepEqual(imported.colors, ['نبيتي', 'أسود']);
  const creatives = await call(base, `/api/products/${imported.id}/creatives`, { cookie: merchant });
  assert.equal(creatives.data.creatives.length, 1);

  // مزامنة تانية تحدّث بدل ما تكرر، والمسوّق ممنوع من الربط
  const sync = await call(base, '/api/merchant/integrations/easyorders/sync', { method: 'POST', cookie: merchant, body: {} });
  assert.equal(sync.data.updated, 1);
  const marketer = await login(base, 'marketer@demo.local', 'Marketer123!');
  assert.equal((await call(base, '/api/merchant/integrations/easyorders', { cookie: marketer })).status, 403);
});
