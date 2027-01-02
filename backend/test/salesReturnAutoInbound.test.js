const test = require('node:test');
const assert = require('node:assert/strict');
const models = require('../src/models');
const effects = [];
// Stub accounting boundaries; exercise the real approval and inventory controllers.
for (const [path, names] of [
  ['../src/modules/sales/grossProfit', ['createSalesReturnGrossProfitLedger']],
  ['../src/modules/report/productSettlement', ['createProductSettlementReturnAdjustment']],
  ['../src/modules/sales/salesReturnSettlement', ['createSalesReturnSettlement']],
  ['../src/modules/inventory/serializedInventoryBalance', ['syncSerializedInventoryBalance']]
]) {
  const mod = require(path);
  for (const name of names) mod[name] = async args => { effects.push({ name, transaction: args.transaction }); };
}
const sales = require('../src/modules/sales/controller');
sales.releaseDepositRedemptionForOrder = async (order, transaction) => effects.push({ name: 'deposit', transaction });
require('../src/modules/inventory/controller');

async function fixture(t, { sn = true, partial = false, missingLocation = false, stage = 'pending_distributor', failSettlement = false } = {}) {
  // This fixture has no company SN rewards; the reward state machine has its own transactional tests.
  t.mock.method(require('../src/modules/sales/snBonusModels').Award, 'findAll', async () => []);
  effects.length = 0;
  const tx = { LOCK: { UPDATE: 'UPDATE' } };
  const state = { commits: 0, rollbacks: 0, transactions: 0, logs: [] };
  const records = [];
  const record = data => {
    const row = { ...data, async update(values, options) {
      assert.equal(options.transaction, tx);
      Object.assign(this, values); return this;
    } };
    records.push(row); return row;
  };
  const request = record({ return_id: 'R', return_no: 'SR1', order_id: 'O', store_id: 'S', applicant_staff_id: 1, status: 'pending', approval_stage: stage });
  const item = record({ item_id: 'RI', return_id: 'R', order_item_id: 'OI', product_id: 'P', product_name: '商品', quantity: sn ? 1 : 2, pn_code: 'PN', sn_code: sn ? 'SN' : '' });
  const orderItem = { item_id: 'OI', product_id: 'P', quantity: partial ? 4 : item.quantity, original_inventory_cost: 0 };
  const order = record({ order_id: 'O', order_status: 'return_pending', OrderItems: [orderItem] });
  const product = { product_id: 'P', product_code: 'P', name: '商品', need_sn: sn ? 1 : 0, manufacturer_code: 'PN', status: 1 };
  const serial = record({ sn_id: 'SNID', product_id: 'P', store_id: 'S', sn_code: 'SN', pn_code: 'PN', status: 'sold', original_pickup_price: 740 });
  const balance = record({ normal_qty: 0 });
  let inbound = null;
  const inboundItems = [];
  const stub = (model, name, fn) => t.mock.method(model, name, fn);
  const nodes = [1, 2, 3, 4].map(id => ({ name: `节点${id}`, signMode: 'serial', approvers: [{ type: 'fixed_user', staffId: id }] }));
  const index = stage === 'pending_store' ? 0 : 3;
  const approval = record({ instance_id: 'AI', business_type: 'sales_return', business_id: 'R', subject_staff_id: 1, store_id: 'S', distributor_id: 'D', status: 'pending', current_node_index: index, resubmit_count: 0, payload_json: '{"managedBusiness":true}', definition_snapshot_json: JSON.stringify({ nodes }) });
  const tasks = [record({ task_id: 'T', instance_id: 'AI', assignee_staff_id: index + 1, status: 'pending', node_index: index, round_no: 0, sign_mode: 'serial' })];
  const matches = (task, where) => Object.entries(where).every(([key, value]) => task[key] === value);
  stub(models.Staff, 'findByPk', async id => ({ staff_id: Number(id), name: '员工', status: 1, distributor_id: 'D' }));
  stub(models.Staff, 'findAll', async () => [1, 2, 3, 4].map(staff_id => ({ staff_id, status: 1, distributor_id: 'D' })));
  stub(models.Store, 'findByPk', async () => ({ distributor_id: 'D' }));
  stub(models.ApprovalFlowInstance, 'findOne', async () => approval);
  stub(models.ApprovalFlowInstance, 'findByPk', async () => approval);
  stub(models.ApprovalTask, 'findOne', async ({ where }) => tasks.find(task => matches(task, where)));
  stub(models.ApprovalTask, 'bulkCreate', async (values, options) => { assert.equal(options.transaction, tx); tasks.push(...values.map(record)); });
  stub(models.ApprovalTask, 'update', async (patch, options) => { assert.equal(options.transaction, tx); });
  stub(models.ApprovalActionLog, 'create', async (values, options) => { assert.equal(options.transaction, tx); });
  stub(models.sequelize, 'transaction', async callback => {
    state.transactions++;
    const snapshots = records.map(row => ({ row, data: { ...row } }));
    try { const value = await callback(tx); state.commits++; return value; }
    catch (error) {
      state.rollbacks++;
      for (const { row, data } of snapshots) { for (const key of Object.keys(row)) delete row[key]; Object.assign(row, data); }
      inbound = null; inboundItems.length = 0; state.logs.length = 0;
      throw error;
    }
  });
  stub(models.SalesReturnRequest, 'findByPk', async () => request);
  stub(models.SalesReturnRequest, 'findOne', async () => request);
  stub(models.SalesReturnRequest, 'findAll', async () => request.status === 'completed' ? [{ items: [item] }] : []);
  stub(models.SalesReturnRequestItem, 'findAll', async () => [item]);
  stub(models.OrderItem, 'findAll', async () => [orderItem]);
  stub(models.Order, 'findByPk', async () => order);
  stub(models.Order, 'update', async (values, options) => order.update(values, options));
  stub(models.Product, 'findAll', async () => [product]);
  stub(models.ProductPn, 'findAll', async () => [record({ pn_id: 'PNID', product_id: 'P', pn_code: 'PN', status: 1, is_deleted: 0 })]);
  stub(models.Product, 'findByPk', async () => product);
  stub(require('../src/modules/sales/invoiceFacts'),'loadFacts',async()=>new Map());
  stub(models.sequelize, 'query', async () => { throw new Error('Unexpected database query in unit test'); });
  stub(models.ProductPn, 'findOne', async () => ({ pn_id: 'PNID', product_id: 'P', pn_code: 'PN', status: 1, is_deleted: 0 }));
  stub(models.ProductSn, 'findOne', async () => serial);
  stub(models.Location, 'findOne', async () => missingLocation ? null : { location_id: 'L', type: 'normal_qty' });
  stub(models.Inventory, 'findOne', async () => balance);
  stub(models.Inbound, 'findOne', async () => inbound);
  stub(models.Inbound, 'findByPk', async () => inbound);
  stub(models.Inbound, 'create', async (data, options) => { assert.equal(options.transaction, tx); inbound = record(data); return inbound; });
  stub(models.InboundItem, 'create', async data => { const row = record({ ...data, item_id: 'II' }); inboundItems.push(row); return row; });
  stub(models.InboundItem, 'findAll', async () => inboundItems);
  stub(models.BusinessActionLog, 'create', async (data, options) => { assert.equal(options.transaction, tx); state.logs.push(data); });
  stub(models.SnLog, 'create', async (data, options) => { assert.equal(options.transaction, tx); state.logs.push(data); });
  if (failSettlement) {
    // Failure after stock mutation must abort the outer approval transaction.
    stub(models.Order, 'findByPk', async () => { if (request.status === 'completed') throw new Error('settlement unavailable'); return order; });
  }
  const ctx = { params: { returnId: 'R' }, request: { body: {} }, state: { user: { staffId: index + 1, roles: ['admin'], role: 'admin', name: '李燕', phone: '18010607277', accessibleStoreIds: ['*'] } },
    throw(status, message) { throw Object.assign(new Error(message), { status }); } };
  return { ctx, request, serial, balance, order, state, tx, approval, tasks, get inbound() { return inbound; }, inboundItems };
}

test('仅退款审批不产生入库、资源退回和商品冲销',async t=>{
  const f=await fixture(t);
  const costPlan={mode:'refund_only',amount:120,lines:[]};
  Object.assign(f.request,{return_type:'refund_only',refund_amount:120,resource_return_actions:
    JSON.stringify({refundPolicy:{version:'RETURN_REFUND_V2',costPlan,customerRefundAmount:120}})});
  await sales.reviewSalesReturn(f.ctx);
  assert.equal(f.request.status,'completed');
  assert.equal(f.order.order_status,'已归档');
  assert.equal(f.inbound,null);
  assert.equal(f.serial.status,'sold');
  assert.equal(f.balance.normal_qty,0);
  assert.deepEqual(effects.map(row=>row.name),['createSalesReturnGrossProfitLedger','createSalesReturnSettlement']);
  await assert.rejects(sales.reviewSalesReturn(f.ctx),/无需审批/);
});
test('折损后的成本写入新SN周期，保留原提货价格',async t=>{
  const f=await fixture(t);
  const costPlan={mode:'goods',amount:5500,lines:[{itemId:'OI',quantity:1,batches:[{quantity:1,unitCost:4500}]}]};
  f.request.resource_return_actions=JSON.stringify({refundPolicy:{version:'RETURN_REFUND_V2',costPlan}});
  t.mock.method(models.OrderItem,'findByPk',async()=>({order_id:'O',product_id:'P',original_inventory_cost:5000}));
  t.mock.method(models.InventoryFoundationRef,'findByPk',async()=>null);
  t.mock.method(models.OrderGrossProfit,'findOne',async()=>null);
  t.mock.method(models.ProductSn,'findByPk',async()=>f.serial);
  await sales.reviewSalesReturn(f.ctx);
  assert.equal(f.serial.inbound_price,4500);
  assert.equal(f.serial.original_pickup_price,740);
  assert.equal(f.inbound.total_amount,4500);
  assert.equal(f.state.logs.filter(l=>l.action==='stock_cycle_reentry').length,1);
});
test('final approval completes original SN inbound and accounting exactly once', async t => {
  const f = await fixture(t);
  await sales.reviewSalesReturn(f.ctx);
  assert.equal(f.request.status, 'completed');
  assert.equal(f.inbound.status, 'completed');
  assert.equal(f.serial.status, 'in_stock');
  assert.equal(f.serial.location_id, 'L');
  assert.equal(f.serial.original_pickup_price, 740);
  assert.equal(f.balance.normal_qty, 1);
  assert.equal(f.order.order_status, 'returned');
  assert.equal(f.ctx.body.data.status, 'completed');
  assert.match(f.ctx.body.message, /自动入库/);
  assert.equal(f.state.transactions, 1);
  assert.equal(f.state.commits, 1);
  for (const name of ['createSalesReturnGrossProfitLedger', 'createProductSettlementReturnAdjustment', 'createSalesReturnSettlement', 'deposit']) {
    assert.equal(effects.filter(e => e.name === name).length, 1);
  }
  assert.ok(effects.every(e => e.transaction === f.tx));
  await assert.rejects(sales.reviewSalesReturn(f.ctx), /无需审批/);
  assert.equal(f.balance.normal_qty, 1);
});

test('历史经销商审批阶段由李燕完成最终审批', async t => {
  const f = await fixture(t, { stage: 'pending_distributor' });
  await sales.reviewSalesReturn(f.ctx);
  assert.equal(f.request.status, 'completed');
  assert.equal(f.request.approval_stage, 'completed');
  assert.equal(f.request.li_review_user, '李燕');
});

test('partial non-SN return restores only selected quantity and keeps deposit', async t => {
  const f = await fixture(t, { sn: false, partial: true });
  const costPlan={mode:'goods',amount:20,lines:[{itemId:'OI',quantity:2,batches:[{quantity:2,unitCost:10}]}]};
  f.request.resource_return_actions=JSON.stringify({refundPolicy:{version:'RETURN_REFUND_V2',costPlan}});
  t.mock.method(models.OrderItem,'findByPk',async()=>({order_id:'O',product_id:'P',quantity:4,original_inventory_cost:10}));
  t.mock.method(models.InventoryFoundationRef,'findByPk',async()=>null);
  t.mock.method(models.OrderGrossProfit,'findOne',async()=>null);
  await sales.reviewSalesReturn(f.ctx);
  assert.equal(f.balance.normal_qty, 2);
  assert.equal(f.inboundItems[0].received_quantity, 2);
  assert.equal(f.order.order_status, '已归档');
  assert.equal(effects.some(e => e.name === 'deposit'), false);
});

test('partial return without a cost source cannot add stock', async t => {
  const f = await fixture(t, {sn:false,partial:true});
  t.mock.method(models.OrderItem,'findByPk',async()=>null);
  await assert.rejects(sales.reviewSalesReturn(f.ctx), /采购成本缺失/);
  assert.equal(f.balance.normal_qty,0);
});

test('first approval stage does not receive stock', async t => {
  const f = await fixture(t, { stage: 'pending_store' });
  await sales.reviewSalesReturn(f.ctx);
  assert.equal(f.approval.current_node_index, 1);
  assert.equal(f.approval.status, 'pending');
  assert.equal(f.request.status, 'pending');
  assert.equal(f.balance.normal_qty, 0);
  assert.equal(f.inbound, null);
});

for (const [name, options, pattern] of [
  ['missing sales warehouse', { missingLocation: true }, /有效库位/],
  ['accounting failure after stock update', { failSettlement: true }, /settlement unavailable/]
]) test(name + ' rolls back approval and inventory together', async t => {
  const f = await fixture(t, options);
  await assert.rejects(sales.reviewSalesReturn(f.ctx), pattern);
  assert.equal(f.request.status, 'pending');
  assert.equal(f.request.approval_stage, 'pending_distributor');
  assert.equal(f.serial.status, 'sold');
  assert.equal(f.balance.normal_qty, 0);
  assert.equal(f.state.commits, 0);
  assert.equal(f.state.rollbacks, 1);
  assert.equal(f.approval.status, 'pending');
  assert.equal(f.tasks[0].status, 'pending');
});

test('rejected return does not enter inventory', async t => {
  const f = await fixture(t);
  f.ctx.request.body.action = 'rejected';
  f.ctx.request.body.comment = '不同意退货';
  await sales.reviewSalesReturn(f.ctx);
  assert.equal(f.request.status, 'rejected');
  assert.equal(f.order.order_status, '已归档');
  assert.equal(f.balance.normal_qty, 0);
});
