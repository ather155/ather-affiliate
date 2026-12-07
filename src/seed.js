'use strict';

const { hashPassword } = require('./auth');
const { calcCommission } = require('./domain');

/**
 * بيانات تجريبية فقط — حسابات Demo موثقة في README.
 * مفيش أي أسرار أو بيانات حقيقية هنا.
 */
function seedData() {
  const now = new Date().toISOString();
  const users = [
    {
      id: 'u_admin', name: 'مدير النظام (Demo)', email: 'admin@demo.local',
      passwordHash: hashPassword('Admin123!'), role: 'admin', status: 'active',
      trackingCode: null, createdAt: now,
    },
    {
      id: 'u_merchant', name: 'تاجر تجريبي', email: 'merchant@demo.local',
      passwordHash: hashPassword('Merchant123!'), role: 'merchant', status: 'active',
      trackingCode: null, pricingRule: { mode: 'percent', value: 20 }, createdAt: now,
    },
    {
      id: 'u_merchant2', name: 'تاجرة تجريبية', email: 'merchant2@demo.local',
      passwordHash: hashPassword('Merchant123!'), role: 'merchant', status: 'active',
      trackingCode: null, pricingRule: { mode: 'fixed_amount', value: 100 }, createdAt: now,
    },
    {
      id: 'u_marketer', name: 'مسوّقة تجريبية', email: 'marketer@demo.local',
      passwordHash: hashPassword('Marketer123!'), role: 'marketer', status: 'active',
      trackingCode: 'DEMO-MKT-1', createdAt: now,
    },
    {
      id: 'u_marketer2', name: 'مسوّق تجريبي', email: 'marketer2@demo.local',
      passwordHash: hashPassword('Marketer123!'), role: 'marketer', status: 'active',
      trackingCode: 'DEMO-MKT-2', createdAt: now,
    },
  ];

  const products = [
    {
      id: 'p_bag', merchantId: 'u_merchant', name: 'حقيبة يد جلد (منتج تجريبي)',
      description: 'منتج تجريبي لاختبار دورة الأفليت: سعر بيع وعمولة ثابتة للمسوّق.',
      category: 'أزياء', price: 850, comparePrice: 1100,
      commissionType: 'fixed', commissionValue: 150, status: 'active', stock: 40,
      imageUrl: '', createdAt: now, updatedAt: now,
    },
    {
      id: 'p_watch', merchantId: 'u_merchant', name: 'ساعة كلاسيك (منتج تجريبي)',
      description: 'منتج تجريبي بعمولة نسبة مئوية من سعر البيع.',
      category: 'إكسسوارات', price: 1200, comparePrice: 1500,
      commissionType: 'percent', commissionValue: 15, status: 'active', stock: 25,
      imageUrl: '', createdAt: now, updatedAt: now,
    },
    {
      id: 'p_perfume', merchantId: 'u_merchant2', name: 'عطر شرقي 100مل (منتج تجريبي)',
      description: 'منتج تجريبي من تاجر تاني عشان فصل الصلاحيات يبان في التجربة.',
      category: 'جمال', price: 650, comparePrice: 800,
      commissionType: 'fixed', commissionValue: 100, status: 'active', stock: 60,
      imageUrl: '', createdAt: now, updatedAt: now,
    },
    {
      id: 'p_paused', merchantId: 'u_merchant', name: 'منتج موقوف مؤقتًا (تجريبي)',
      description: 'المنتج ده موقوف: المسوّق مش هيشوفه في الكتالوج.',
      category: 'منزل', price: 400, comparePrice: null,
      commissionType: 'fixed', commissionValue: 60, status: 'paused', stock: 10,
      imageUrl: '', createdAt: now, updatedAt: now,
    },
  ];

  function makeOrder(id, product, marketerId, status, quantity, customerName, governorate) {
    return {
      id,
      code: `ORD-${id.replace('o_', '').toUpperCase()}`,
      productId: product.id,
      merchantId: product.merchantId,
      marketerId,
      customerName,
      customerPhone: '01000000000',
      governorate,
      address: 'عنوان تجريبي',
      quantity,
      unitPrice: product.price,
      total: product.price * quantity,
      commissionAmount: marketerId ? calcCommission(product, quantity) : 0,
      status,
      source: 'seed',
      externalId: null,
      createdAt: now,
      updatedAt: now,
      history: [{ status, at: now, by: 'seed' }],
    };
  }

  const orders = [
    // عمولة مستحقة: 150 ج
    makeOrder('o_1001', products[0], 'u_marketer', 'delivered', 1, 'عميلة تجريبية أ', 'القاهرة'),
    // عمولة مستحقة: 15% من 1200 = 180 ج
    makeOrder('o_1002', products[1], 'u_marketer', 'collected', 1, 'عميل تجريبي ب', 'الجيزة'),
    // عمولة متوقعة: 100 ج (لسه مش مستحقة)
    makeOrder('o_1003', products[2], 'u_marketer', 'shipped', 1, 'عميلة تجريبية ج', 'الإسكندرية'),
    // ملغي: لا عمولة
    makeOrder('o_1004', products[0], 'u_marketer', 'cancelled', 2, 'عميل تجريبي د', 'المنصورة'),
    // طلب لمسوّق تاني
    makeOrder('o_1005', products[2], 'u_marketer2', 'confirmed', 1, 'عميلة تجريبية هـ', 'طنطا'),
  ];

  const withdrawals = [
    {
      id: 'w_1', marketerId: 'u_marketer', amount: 100, method: 'محفظة موبايل (تجريبي)',
      accountDetails: '01000000000', status: 'pending', note: 'طلب سحب تجريبي',
      createdAt: now, processedAt: null,
    },
  ];

  return { users, products, orders, withdrawals, creatives: [], seq: 1006 };
}

module.exports = { seedData };
