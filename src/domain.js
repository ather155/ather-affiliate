'use strict';

/**
 * قواعد العمل الأساسية لنظام الأفليت.
 * دوال نقية (pure) عشان تتختبر لوحدها من غير سيرفر ولا قاعدة بيانات.
 */

const ROLES = ['admin', 'merchant', 'marketer'];

const PRODUCT_STATUSES = ['active', 'paused', 'draft'];

const ORDER_STATUSES = [
  'new',        // جديد
  'confirmed',  // تم التأكيد
  'shipped',    // تم الشحن
  'delivered',  // تم التسليم
  'collected',  // تم التحصيل
  'cancelled',  // ملغي
  'returned',   // مرتجع
];

const WITHDRAWAL_STATUSES = ['pending', 'approved', 'paid', 'rejected'];

/**
 * انتقالات حالة الطلب المسموحة.
 * الملغي والمرتجع حالات نهائية. التسليم/التحصيل هما اللي بيولّدوا عمولة مستحقة.
 */
const ORDER_TRANSITIONS = {
  new: ['confirmed', 'shipped', 'delivered', 'collected', 'cancelled'],
  confirmed: ['shipped', 'delivered', 'collected', 'cancelled', 'returned'],
  shipped: ['delivered', 'collected', 'returned', 'cancelled'],
  delivered: ['collected', 'returned'],
  collected: ['returned'],
  cancelled: [],
  returned: [],
};

function canTransitionOrder(from, to) {
  if (from === to) return true;
  return (ORDER_TRANSITIONS[from] || []).includes(to);
}

/** تقريب لرقمين عشريين (قروش) من غير مشاكل الفاصلة العائمة الشائعة. */
function roundMoney(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

/**
 * حساب عمولة طلب واحد من لقطة المنتج وقت إنشاء الطلب.
 * commissionType: 'fixed' = مبلغ ثابت للقطعة، 'percent' = نسبة من سعر البيع.
 */
function calcCommission(product, quantity) {
  const qty = Math.max(1, Math.floor(Number(quantity) || 1));
  const price = Number(product.price) || 0;
  const value = Number(product.commissionValue) || 0;
  if (product.commissionType === 'percent') {
    return roundMoney((price * qty * value) / 100);
  }
  return roundMoney(value * qty);
}

/** أوضاع تسعير المسوّق التي يحددها التاجر من داخل النظام. */
const PRICING_MODES = ['percent', 'fixed_amount'];

/**
 * سعر المسوّق وعمولته من سعر المتجر حسب قاعدة التاجر:
 * - percent: سعر المسوّق أقل من سعر المتجر بنسبة مئوية، والفرق هو العمولة.
 * - fixed_amount: سعر المسوّق أقل من سعر المتجر بمبلغ ثابت، وهو العمولة.
 * سعر العميل يفضل سعر المتجر كما هو؛ الفرق عمولة المسوّق.
 */
function calcMarketerPricing(storePrice, rule) {
  const price = Math.max(0, Number(storePrice) || 0);
  const mode = rule && rule.mode === 'fixed_amount' ? 'fixed_amount' : 'percent';
  const value = Math.max(0, Number(rule && rule.value) || 0);
  const commission = mode === 'percent'
    ? roundMoney((price * Math.min(value, 100)) / 100)
    : roundMoney(Math.min(value, price));
  return {
    mode,
    value,
    storePrice: roundMoney(price),
    marketerPrice: roundMoney(price - commission),
    commission,
  };
}

/**
 * حالة العمولة مشتقة دائمًا من حالة الطلب:
 * - delivered / collected => earned (مستحقة وقابلة للسحب)
 * - cancelled / returned  => void (لا عمولة)
 * - غير كده              => pending (متوقعة، لسه مش مستحقة)
 */
function commissionStatusForOrder(orderStatus) {
  if (orderStatus === 'delivered' || orderStatus === 'collected') return 'earned';
  if (orderStatus === 'cancelled' || orderStatus === 'returned') return 'void';
  return 'pending';
}

/**
 * ملخص محفظة مسوّق:
 * - earned: عمولات مستحقة (طلبات مسلّمة/محصّلة)
 * - pending: عمولات متوقعة لطلبات لسه في الطريق
 * - reserved: طلبات سحب معلّقة أو معتمدة (محجوزة من الرصيد)
 * - paidOut: سحوبات اتدفعت فعلًا
 * - available: المتاح للسحب الآن = earned - reserved - paidOut
 *   (ممكن يبقى سالب لو طلب مستحق اترجع بعد صرف سحب؛ withdrawable بيقف عند صفر)
 */
function walletSummary(marketerId, orders, withdrawals) {
  let earned = 0;
  let pending = 0;
  let voided = 0;
  for (const order of orders) {
    if (order.marketerId !== marketerId) continue;
    const amount = Number(order.commissionAmount) || 0;
    const status = commissionStatusForOrder(order.status);
    if (status === 'earned') earned += amount;
    else if (status === 'pending') pending += amount;
    else voided += amount;
  }
  let reserved = 0;
  let paidOut = 0;
  for (const w of withdrawals) {
    if (w.marketerId !== marketerId) continue;
    const amount = Number(w.amount) || 0;
    if (w.status === 'pending' || w.status === 'approved') reserved += amount;
    else if (w.status === 'paid') paidOut += amount;
    // rejected: لا يحجز ولا يخصم
  }
  const available = roundMoney(earned - reserved - paidOut);
  return {
    earned: roundMoney(earned),
    pending: roundMoney(pending),
    voided: roundMoney(voided),
    reserved: roundMoney(reserved),
    paidOut: roundMoney(paidOut),
    available,
    withdrawable: Math.max(0, available),
  };
}

/** تحويل حالات خارجية (EasyOrders / استيراد) لحالات النظام الداخلية. */
const EXTERNAL_STATUS_MAP = {
  new: 'new',
  pending: 'new',
  confirmed: 'confirmed',
  processing: 'confirmed',
  shipped: 'shipped',
  out_for_delivery: 'shipped',
  delivered: 'delivered',
  completed: 'collected',
  collected: 'collected',
  paid: 'collected',
  cancelled: 'cancelled',
  canceled: 'cancelled',
  returned: 'returned',
  refunded: 'returned',
};

function mapExternalStatus(status) {
  if (!status) return 'new';
  const key = String(status).trim().toLowerCase().replace(/[\s-]+/g, '_');
  return EXTERNAL_STATUS_MAP[key] || null;
}

module.exports = {
  ROLES,
  PRODUCT_STATUSES,
  ORDER_STATUSES,
  WITHDRAWAL_STATUSES,
  ORDER_TRANSITIONS,
  canTransitionOrder,
  roundMoney,
  calcCommission,
  PRICING_MODES,
  calcMarketerPricing,
  commissionStatusForOrder,
  walletSummary,
  mapExternalStatus,
};
