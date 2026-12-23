const test = require('node:test');
const assert = require('node:assert/strict');
const { Op } = require('sequelize');
const { DailyStatementDetail, Order, PerformanceProfitAdjustment, SalesReturnGrossProfitLedger } = require('../src/models');
const { loadOrderDailySettlement } = require('../src/modules/sales/orderDailySettlement');
const { list } = require('../src/modules/sales/controller');

test('sales orders reflect all, some, or none of their daily details being settled', async t => {
  const query = t.mock.method(DailyStatementDetail, 'findAll', async () => [
    { order_id: 'all', settled: '100.00', settled_at: null },
    { order_id: 'all', settled: '0.00', settled_at: '2026-12-23' },
    { order_id: 'some', settled: '0.00', settled_at: null },
    { order_id: 'some', settled: '50.00', settled_at: null },
    { order_id: 'none', settled: '0.00', settled_at: null }
  ]);
  const ids = ['all', 'some', 'none', 'no-details'];
  assert.deepEqual([...await loadOrderDailySettlement(ids)], [
    ['all', 'settled'], ['some', 'partial'], ['none', 'unsettled'], ['no-details', 'unsettled']
  ]);
  assert.deepEqual(await loadOrderDailySettlement([]), new Map());
  assert.equal(query.mock.callCount(), 1);
  const { where } = query.mock.calls[0].arguments[0];
  assert.deepEqual(where.order_id[Op.in], ids);
  assert.equal(where[Op.or][0].business_type[Op.ne], 'national_subsidy_receivable');
  assert.equal(where[Op.or][1].payment_method[Op.notLike], '国补%-政策补贴应收');
});

test('sales list requests daily status only for orders on the authorized page', async t => {
  t.mock.method(Order, 'count', async () => 2);
  const orders = t.mock.method(Order, 'findAll', async () => [
    { order_id: 'new', create_time: '2026-12-23' },
    { order_id: 'old', create_time: '2026-12-22' }
  ]);
  t.mock.method(PerformanceProfitAdjustment, 'findAll', async () => []);
  t.mock.method(SalesReturnGrossProfitLedger, 'findAll', async () => []);
  const details = t.mock.method(DailyStatementDetail, 'findAll', async () => [
    { order_id: 'new', settled: '50.00' }
  ]);
  const ctx = {
    state: { user: { roles: ['manager'], accessibleStoreIds: ['STORE-1'] } },
    query: { pageSize: '1', includeDailySettlement: '1' }
  };

  await list(ctx);
  assert.deepEqual(orders.mock.calls[0].arguments[0].where.store_id, ['STORE-1']);
  assert.deepEqual(details.mock.calls[0].arguments[0].where.order_id[Op.in], ['new']);
  assert.equal(ctx.body.list[0].daily_settlement_status, 'settled');

  delete ctx.query.includeDailySettlement;
  await list(ctx);
  assert.equal(details.mock.callCount(), 1);
  assert.equal(ctx.body.list[0].daily_settlement_status, undefined);
});
