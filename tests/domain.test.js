'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  calcCommission,
  commissionStatusForOrder,
  canTransitionOrder,
  walletSummary,
  mapExternalStatus,
} = require('../src/domain');

test('عمولة ثابتة: مبلغ للقطعة × الكمية', () => {
  assert.equal(calcCommission({ price: 850, commissionType: 'fixed', commissionValue: 150 }, 2), 300);
});

test('عمولة نسبة: نسبة من سعر البيع × الكمية', () => {
  assert.equal(calcCommission({ price: 1200, commissionType: 'percent', commissionValue: 15 }, 1), 180);
  assert.equal(calcCommission({ price: 333, commissionType: 'percent', commissionValue: 10 }, 3), 99.9);
});

test('العمولة مستحقة عند التسليم والتحصيل فقط', () => {
  assert.equal(commissionStatusForOrder('delivered'), 'earned');
  assert.equal(commissionStatusForOrder('collected'), 'earned');
  for (const s of ['new', 'confirmed', 'shipped']) {
    assert.equal(commissionStatusForOrder(s), 'pending');
  }
});

test('الملغي والمرتجع لا يولّد عمولة مستحقة', () => {
  assert.equal(commissionStatusForOrder('cancelled'), 'void');
  assert.equal(commissionStatusForOrder('returned'), 'void');
});

test('انتقالات حالة الطلب: المسموح والممنوع', () => {
  assert.equal(canTransitionOrder('new', 'confirmed'), true);
  assert.equal(canTransitionOrder('shipped', 'delivered'), true);
  assert.equal(canTransitionOrder('delivered', 'returned'), true);
  assert.equal(canTransitionOrder('cancelled', 'delivered'), false);
  assert.equal(canTransitionOrder('returned', 'collected'), false);
  assert.equal(canTransitionOrder('collected', 'new'), false);
});

test('المحفظة: المتاح = المستحق − المحجوز − المصروف، والمرفوض لا يخصم', () => {
  const orders = [
    { marketerId: 'm1', status: 'delivered', commissionAmount: 150 },
    { marketerId: 'm1', status: 'collected', commissionAmount: 180 },
    { marketerId: 'm1', status: 'shipped', commissionAmount: 100 },
    { marketerId: 'm1', status: 'cancelled', commissionAmount: 300 },
    { marketerId: 'm2', status: 'delivered', commissionAmount: 999 },
  ];
  const withdrawals = [
    { marketerId: 'm1', amount: 100, status: 'pending' },
    { marketerId: 'm1', amount: 50, status: 'paid' },
    { marketerId: 'm1', amount: 70, status: 'rejected' },
  ];
  const wallet = walletSummary('m1', orders, withdrawals);
  assert.equal(wallet.earned, 330);
  assert.equal(wallet.pending, 100);
  assert.equal(wallet.voided, 300);
  assert.equal(wallet.reserved, 100);
  assert.equal(wallet.paidOut, 50);
  assert.equal(wallet.available, 180);
  assert.equal(wallet.withdrawable, 180);
});

test('تحويل حالات خارجية لحالات النظام', () => {
  assert.equal(mapExternalStatus('completed'), 'collected');
  assert.equal(mapExternalStatus('canceled'), 'cancelled');
  assert.equal(mapExternalStatus('out-for-delivery'), 'shipped');
  assert.equal(mapExternalStatus('unknown-status'), null);
});

const { calcMarketerPricing } = require('../src/domain');

test('تسعير المسوّق بنسبة: أقل من سعر المتجر والفرق عمولة', () => {
  const r = calcMarketerPricing(949, { mode: 'percent', value: 20 });
  assert.equal(r.marketerPrice, 759.2);
  assert.equal(r.commission, 189.8);
});

test('تسعير المسوّق بمبلغ ثابت: أقل من سعر المتجر بالمبلغ', () => {
  const r = calcMarketerPricing(949, { mode: 'fixed_amount', value: 150 });
  assert.equal(r.marketerPrice, 799);
  assert.equal(r.commission, 150);
});
