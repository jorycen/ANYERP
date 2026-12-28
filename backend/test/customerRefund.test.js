const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../src/models');
const { list, detail, complete } = require('../src/modules/sales/customerRefund');
const sales = require('../src/modules/sales/controller');

test('退款列表优先展示原销售经手人和终审完成时间，历史定金使用已有审批记录', async t => {
  const applied = new Date('2026-12-22T02:00:00Z');
  const legacyReviewed = new Date('2026-12-22T03:00:00Z');
  const approved = new Date('2026-12-22T04:00:00Z');
  t.mock.method(M.Store, 'findAll', async () => [{ store_id: 'S1', distributor_id: 'A' }]);
  t.mock.method(M.SalesReturnSettlement, 'findAll', async () => [{ return_id: 'R1', order_id: 'O1', store_id: 'S1' }]);
  t.mock.method(M.SalesReturnRequest, 'findAll', async () => [{ return_id: 'R1', create_time: applied, store_review_time: legacyReviewed }]);
  t.mock.method(M.Order, 'findAll', async () => [{ order_id: 'O1', store_id: 'S1', operator_name: '经手人', create_user: '制单人' }]);
  t.mock.method(M.DepositRefund, 'findAll', async () => [{
    refund_id: 'R1', create_time: applied, store_review_time: legacyReviewed,
    DepositOrder: { store_id: 'S1', create_user: '收定金人' }
  }]);
  t.mock.method(M.ApprovalFlowInstance, 'findAll', async () => [
    { business_type: 'sales_return', business_id: 'R1', completed_time: approved }
  ]);
  const ctx = { state: { user: { accessibleDistributorIds: ['A'] } } };
  await list(ctx);
  assert.deepEqual(ctx.body.data.map(row => [row.type, row.salesperson, row.requestedAt, row.approvedAt]), [
    ['sales', '经手人', applied, approved],
    ['deposit', '收定金人', applied, legacyReviewed]
  ]);
});

test('退款详情按经销商授权校验，并按原销售单所在门店加载明细', async t => {
  t.mock.method(M.SalesReturnSettlement, 'findOne', async () => ({
    order_id: 'O1', order_no: 'SO1', return_no: 'SR1', store_id: 'S1', customer_refund_amount: '50.00'
  }));
  t.mock.method(M.Store, 'findByPk', async () => ({ distributor_id: 'A' }));
  const request = t.mock.method(M.SalesReturnRequest, 'findOne', async () => ({
    order_id: 'O1', refund_method: 'specified', refund_bank_info: '账号: 6222001234567890',
    items: [{ product_name: '测试商品' }]
  }));
  t.mock.method(M.Order, 'findOne', async ({ where }) => {
    assert.deepEqual(where, { order_id: 'O1', store_id: 'S1' });
    return { order_no: 'SO1', OrderItems: [{ product_name: '测试商品' }] };
  });
  t.mock.method(M.ApprovalFlowInstance, 'findAll', async () => []);
  const ctx = { params: { type: 'sales', id: 'R1' }, state: { user: { accessibleDistributorIds: ['B'] } },
    throw(status, message) { throw Object.assign(new Error(message), { status }); } };
  await assert.rejects(detail(ctx), { status: 403 });
  assert.equal(request.mock.callCount(), 0);
  ctx.state.user.accessibleDistributorIds = ['A'];
  await detail(ctx);
  const { refund, original } = ctx.body.data;
  assert.equal(refund.number, 'SR1');
  assert.equal(refund.items[0].product_name, '测试商品');
  assert.equal(refund.destination, '指定账户 · 尾号 7890');
  ctx.state.user.roles=['finance'];
  await detail(ctx);
  assert.equal(ctx.body.data.refund.destination,'指定账户 · 账号: 6222001234567890');
  assert.equal(refund.approvedAt, null);
  assert.equal(original.number, 'SO1');
});

test('定金退款确认只写一次日结，已完成单据不可重复确认', async t => {
  const transaction = { LOCK: { UPDATE: 'UPDATE' } };
  const deposit = { store_id: 'S1', async update(fields) { Object.assign(this, fields); } };
  const refund = { refund_no: 'DR1', status: 'customer_refund_pending', deposit_id: 'D1', amount: '50.00',
    async update(fields) { Object.assign(this, fields); } };
  t.mock.method(M.sequelize, 'transaction', run => run(transaction));
  t.mock.method(M.DepositRefund, 'findOne', async () => refund);
  t.mock.method(M.DepositOrder, 'findByPk', async () => deposit);
  t.mock.method(M.Store, 'findByPk', async () => ({ distributor_id: 'A' }));
  t.mock.method(M.SettlementAccount, 'findByPk', async () => ({ account_id: 'cash', status: 1, account_type: 'FUND', distributor_id: 'A' }));
  const daily = t.mock.method(sales, 'syncDepositRefundToDailyStatement', async () => {});
  t.mock.method(M.BusinessActionLog, 'create', async () => {});
  const ctx = { params: { type: 'deposit', id: 'DR1' }, request: { body: { accountId: 'cash' } },
    state: { user: { name: '财务', accessibleDistributorIds: ['B'] } },
    throw(status, message) { throw Object.assign(new Error(message), { status }); } };
  await assert.rejects(complete(ctx), { status: 403 });
  assert.equal(daily.mock.callCount(), 0);
  ctx.state.user.accessibleDistributorIds = ['A'];
  await complete(ctx);
  assert.equal(deposit.refunded_amount, '50.00');
  assert.equal(refund.status, 'approved');
  assert.equal(daily.mock.calls[0].arguments[4].account_id, 'cash');
  await assert.rejects(complete(ctx), { status: 409 });
  assert.equal(daily.mock.callCount(), 1);
});

test('定金退款详情分别返回退款申请和原定金单', async t => {
  t.mock.method(M.DepositRefund, 'findOne', async () => ({
    refund_no: 'DR1', amount: '50.00', reason: '客户取消预订', refund_method: 'original',
    DepositOrder: { store_id: 'S1', deposit_no: 'D1', status: 'refund_pending', amount: '50.00',
      payment_method: '微信', reserved_product: '测试商品', create_user: '收定金人' }
  }));
  t.mock.method(M.Store, 'findByPk', async () => ({ name: '测试门店', distributor_id: 'A' }));
  t.mock.method(M.ApprovalFlowInstance, 'findAll', async () => []);
  const ctx = { params: { type: 'deposit', id: 'DR1' }, state: { user: { accessibleDistributorIds: ['A'] } } };
  await detail(ctx);
  const { refund, original } = ctx.body.data;
  assert.equal(refund.reason, '客户取消预订');
  assert.equal(refund.destination, '原路退回');
  assert.equal(refund.salesperson, '收定金人');
  assert.equal(original.number, 'D1');
  assert.equal(original.paymentMethod, '微信');
  assert.equal(original.reservedProduct, '测试商品');
});
