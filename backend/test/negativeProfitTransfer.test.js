const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('../src/modules/sales/negativeProfitTransfer');
const M = require('../src/models');
const { allocateAdjustment } = require('../src/modules/report/performanceAllocation');
const { buildEmployeePerformance } = require('../src/modules/report/dashboardService');
const P = require('../src/modules/report/companyProfitDetails');
const { aggregateOperatingProfit } = require('../src/modules/report/operatingProfit');
const order = { order_id: 'O', order_no: 'ORD', store_id: 'S', create_staff_id: 1,
  create_user: '销售', create_time: '2026-12-23', archive_time: new Date('2026-12-24T08:01:50Z') };
const snapshot = { gross_profit_amount: '-201.30' };
const bearer = { type: 'product', reason: '购平板赠送，服务商政策' };
const tx = { LOCK: { UPDATE: 'UPDATE' } };

test('审批承担成对转移，原始负毛利和公司总额保持，未知采购成本不阻断', () => {
  const original = structuredClone(snapshot);
  for (const type of ['product','operations','store']) {
    const plan = T.plan(order, snapshot, { ...bearer, type });
    assert.equal(plan.amount, 201.3);
    const transfer = T.projection(plan.data, plan.amount);
    assert.equal(transfer.sales + transfer.product + transfer.operations, 0);
    assert.equal(transfer.personal, 201.3);
    assert.equal(transfer.sales, type === 'store' ? 0 : 201.3);
  }
  assert.deepEqual(snapshot, original);
  assert.equal(T.plan(order, snapshot, { type: 'personal' }), null);
  assert.equal(T.plan(order, { gross_profit_amount: 10 }, bearer), null);
  assert.throws(() => T.plan(order, { gross_profit_amount: null }, bearer), /未核算/);
  assert.equal(T.projection({ postingVersion: 'OTHER' }, 20), null);
});

test('即时零售只转移销售端负数，保留原运营分利和分位舍入', () => {
  const p = T.plan({ ...order, customer_source: '即时零售' }, { gross_profit_amount: -100.01 }, bearer);
  assert.equal(p.amount, 50);
  assert.equal(T.projection(p.data, p.amount).product, -50);
});

test('多人固定分利按原分配逆向归零，差额合计不丢分', () => {
  const people = [{ staffId: 1 }, { staffId: 2, profitAmount: 100 }];
  assert.deepEqual(allocateAdjustment(people, -201.3, 201.3, 'AUTO-NPB-O'), [301.3, -100]);
  const shares = allocateAdjustment([{}, {}, {}], -10.01, 10.01, 'AUTO-NPB-O');
  assert.equal(Math.round(shares.reduce((a,b) => a+b, 0) * 100), 1001);
});

test('个人排名、门店考核和三端报表复用同一调整；公司差额为零', () => {
  const sale = { order_id: 'O', order_no: 'ORD', store_id: 'S', create_staff_id: 1, create_user: '销售',
    create_time: '2026-12-24', sales_amount: 99, base_gross_profit: -201.3 };
  const adjustment = { orderId: 'return-adjustment:A', adjustmentNo: 'AUTO-NPB-O', signedAmount: 201.3 };
  const rows = [sale, { ...sale, order_id: adjustment.orderId, source_order_id: 'O',
    entry_type: 'return_adjustment', sales_amount: 0, base_gross_profit: 0, allocation_gross_profit: -201.3 }];
  assert.equal(buildEmployeePerformance(rows, [adjustment], '', true).ranking[0].grossProfit, 0);
  assert.equal(aggregateOperatingProfit(rows, [adjustment]).summary.grossProfit, 0);
  assert.equal(aggregateOperatingProfit(rows, [{ ...adjustment, storeSignedAmount: 0 }]).summary.grossProfit, -201.3);
  const summary = P.summarize(P.buildEvents({ items: [{ eventKey: 'sale:O', entryType: 'sale', storeId: 'S',
    businessDate: '2026-12-24', managementSalesGross: -201.3, managementProductGross: 201 }],
    managementAdjustments: [{ eventKey: 'A', storeId: 'S', businessDate: '2026-12-24',
      adjustmentType: T.TYPE, amount: 201.3, productAmount: -201.3 }] }));
  assert.equal(summary.salesGrossProfit, 0);
  assert.equal(summary.productGrossProfit, -0.3);
  assert.equal(summary.companyGrossProfit, -0.3);
  const pending = P.summarize(P.buildEvents({ items: [{ eventKey: 'sale:O', entryType: 'sale',
    storeId: 'S', businessDate: '2026-12-24', managementSalesGross: -201.3, managementPending: true }],
    managementAdjustments: [{ eventKey: 'A', storeId: 'S', businessDate: '2026-12-24', amount: 201.3, productAmount: -201.3 }] }));
  assert.equal(pending.companyGrossProfit, null);
  assert.equal(pending.salesGrossProfit, 0);
});

test('归档自动生成一次，重试幂等；改承担方、关账和事务外写入拒绝', async t => {
  let stored, logs = 0, closed = false;
  t.mock.method(M.Order, 'findByPk', async () => order);
  t.mock.method(M.sequelize, 'query', async () => closed ? [{ MONTH_KEY: '2026-12' }] : []);
  t.mock.method(M.PerformanceProfitAdjustment, 'findOne', async () => stored);
  t.mock.method(M.PerformanceProfitAdjustment, 'create', async x => (stored = x));
  t.mock.method(M.BusinessActionLog, 'create', async () => { logs++; });
  const input = { order, snapshot, bearer, user: { name: '审批人' }, transaction: tx };
  await T.post(input); await T.post(input);
  assert.equal(logs, 1); assert.equal(stored.signed_amount, 201.3);
  assert.equal(stored.admin_review_time, order.archive_time);
  await assert.rejects(T.post({ ...input, bearer: { ...bearer, type: 'operations' } }), /不能覆盖/);
  stored = null; closed = true;
  await assert.rejects(T.post(input), /关账/);
  await assert.rejects(T.post({ ...input, transaction: null }), /事务/);
});

test('部分和完整退货按累计冲回，限额并消除逐笔舍入误差', () => {
  const original = { amount: 201.3, base_gross_profit: -201.3 };
  assert.equal(T.returnAmount(original, 100, 0), 100);
  assert.equal(T.returnAmount(original, 201.3, 100), 101.3);
  assert.equal(T.returnAmount(original, 500, 201.3), 0);
  assert.equal(T.returnAmount(original, -10, 0), 0);
  const data = T.plan(order, snapshot, bearer).data;
  assert.deepEqual(T.projection(data, -201.3), { sales: -201.3, product: 201.3, operations: 0, personal: -201.3, type: 'product' });
});

test('退货完成自动反向生成一次，完整退款后原承担净额为零', async t => {
  const plan = T.plan(order,snapshot,bearer);
  const original = { adjustment_id:'A',adjustment_no:'AUTO-NPB-O',amount:201.3,signed_amount:201.3,
    base_gross_profit:-201.3,correction_data:plan.data,toJSON(){const {toJSON,...rest}=this;return rest;} };
  let reversal,log;
  t.mock.method(M.PerformanceProfitAdjustment,'findOne',async ({where})=>where.adjustment_no==='AUTO-NPB-O'?original:reversal);
  t.mock.method(M.PerformanceProfitAdjustment,'findAll',async()=>[]);
  t.mock.method(M.PerformanceProfitAdjustment,'create',async x=>(reversal=x));
  t.mock.method(M.SalesReturnGrossProfitLedger,'findAll',async()=>[{gross_profit_amount:201.3}]);
  t.mock.method(M.sequelize,'query',async()=>[]);
  t.mock.method(M.BusinessActionLog,'create',async x=>(log=x));
  const request={return_id:'R',return_no:'RET'};
  await T.reverseReturn(order,request,tx);await T.reverseReturn(order,request,tx);
  assert.equal(reversal.signed_amount,-201.3);
  assert.equal(T.projection(reversal.correction_data,reversal.signed_amount).product,201.3);
  assert.equal(log.action,'negative_bearer_return');
  assert.equal(original.signed_amount+reversal.signed_amount,0);
});
