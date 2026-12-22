const test = require('node:test');
const assert = require('node:assert/strict');
const {
  actualUnitPrice,
  getSettlementItemAvailableAmount,
  getOpenPayableStatus,
  getPayableRemaining,
  getExpenseStatus
} = require('../src/modules/finance/settlementAllocation');
const {
  buildPayableSettlementResidual,
  isPayableListVisible
} = require('../src/modules/finance/payableController');

test('purchase settlement unit price deducts per-unit rebate', () => {
  assert.equal(actualUnitPrice({ quantity: 10, unit_price: 100, rebate_deduction: 50 }), 95);
});

test('purchase settlement amount allocation uses remaining line amount', () => {
  const item = { quantity: 10, unit_price: 100, rebate_deduction: 50 };
  assert.equal(getSettlementItemAvailableAmount(item), 950);
  assert.equal(getSettlementItemAvailableAmount(item, 300), 650);
  assert.equal(getSettlementItemAvailableAmount(item, 1000), 0);
});

test('payable status distinguishes partial allocation from fully allocated', () => {
  assert.equal(getOpenPayableStatus(1000, 300, 0), 'partial_settled');
  assert.equal(getOpenPayableStatus(1000, 1000, 0), 'settling');
  assert.equal(getOpenPayableStatus(1000, 1000, 1000), 'paid');
});

test('reimbursement status distinguishes partial reimbursement from pending payment', () => {
  assert.equal(getExpenseStatus(1000, 300, 0, 'approved'), 'partial_reimbursement');
  assert.equal(getExpenseStatus(1000, 1000, 0, 'approved'), 'processing');
  assert.equal(getExpenseStatus(1000, 1000, 1000, 'approved'), 'paid');
});

test('purchase return remaining amount offsets unpaid payable before supplier credit', () => {
  assert.equal(getPayableRemaining(10000, 0, 2000), 8000);
  assert.equal(getPayableRemaining(10000, 9000, 1000), 0);
  assert.equal(getPayableRemaining(-2000, 0, 500), -1500);
});

test('payable worklist hides fully allocated payments and credits but keeps partial rows', () => {
  const summary = new Map([
    ['POS_FULL', { amount: 1000 }],
    ['POS_PARTIAL', { amount: 400 }],
    ['NEG_FULL', { amount: -500 }],
    ['NEG_PARTIAL', { amount: -200 }]
  ]);

  assert.equal(isPayableListVisible({ payable_id: 'POS_FULL', total_amount: 1000, offset_amount: 0 }, summary), false);
  assert.equal(isPayableListVisible({ payable_id: 'POS_PARTIAL', total_amount: 1000, offset_amount: 0 }, summary), true);
  assert.equal(isPayableListVisible({ payable_id: 'NEG_FULL', total_amount: -500, offset_amount: 0 }, summary), false);
  assert.equal(isPayableListVisible({ payable_id: 'NEG_PARTIAL', total_amount: -500, offset_amount: 0 }, summary), true);
});

test('settlement residual keeps an accounting balance when purchase item quantity is exhausted', () => {
  const row = buildPayableSettlementResidual({
    payable_id: 'POS',
    request_id: 'REQ',
    request_no: 'PR001',
    supplier_id: 'SUP',
    distributor_id: 'DIST',
    source_type: 'purchase',
    total_amount: 888,
    create_time: '2026-09-20'
  }, 88, 800);

  assert.equal(row.payable_id, 'POS');
  assert.equal(row.product_name, '整单剩余金额');
  assert.equal(row.settled_amount, 88);
  assert.equal(row.remaining_amount, 800);
  assert.equal(row.available_amount, 800);
  assert.equal(row.available_quantity, null);
});

test('fully allocated purchases require payment or a valid offset to close', () => {
  assert.equal(getOpenPayableStatus(7730, 7730, 0), 'settling');
  assert.equal(getOpenPayableStatus(7730, 7000, 100, 730), 'settling');
  assert.equal(getOpenPayableStatus(7730, 7000, 7000, 730), 'paid');
  assert.equal(getOpenPayableStatus(7730, 0, 0), 'unpaid');
});

test('purchase projection ignores stale paid flags and aggregates all outstanding lines', async t => {
  const { Payable, Expense } = require('../src/models');
  const { getPurchasePaymentStatuses } = require('../src/modules/purchase/controller')._test;
  t.mock.method(Payable, 'findAll', async () => [
    { request_id: 'unpaid', total_amount: 7730, paid_amount: 0, status: 'paid' },
    { request_id: 'partial', total_amount: 100, paid_amount: 100 },
    { request_id: 'partial', total_amount: 200, paid_amount: 0 },
    { request_id: 'complete', total_amount: 300, paid_amount: 200, offset_amount: 100 }
  ]);
  t.mock.method(Expense, 'findAll', async () => []);
  const statuses = await getPurchasePaymentStatuses();
  assert.equal(statuses.get('unpaid') || 'pending_payment', 'pending_payment');
  assert.equal(statuses.get('partial'), 'partial_paid');
  assert.equal(statuses.get('complete'), 'paid');
});
