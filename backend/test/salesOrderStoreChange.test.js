const test = require('node:test');
const assert = require('node:assert/strict');
const { Op } = require('sequelize');
const models = require('../src/models');
const { changeOrderStore } = require('../src/modules/sales/controller');

function setup(t, { reserved = false, targetAllowed = true, sn = false, roles = ['boss'], distributorIds } = {}) {
  const result = { writes: [], logs: [] };
  const transaction = { LOCK: { UPDATE: 'UPDATE' } };
  const source = { store_id: 'A', name: '原店', distributor_id: 'D' };
  const target = { store_id: 'B', name: '目标店', distributor_id: 'D2' };
  const order = { Store: source, order_id: 'ORDER', store_id: 'A', order_status: '未归档', inventory_reserved: reserved ? 1 : 0,
    async update(values, options) { assert.equal(options.transaction, transaction); result.writes.push(values); } };
  t.mock.method(models.Order, 'findOne', async options => { assert.equal(options.lock, 'UPDATE'); return order; });
  t.mock.method(models.Store, 'findOne', async ({ where }) => {
    if (where.store_id === 'A') return source;
    assert.equal(where.distributor_id[Op.ne], null);
    assert.equal(where.store_id[Op.ne], 'A');
    assert.deepEqual(where[Op.and], [{ store_id: 'B' }]);
    return targetAllowed ? target : null;
  });
  t.mock.method(models.sequelize, 'transaction', async run => run(transaction));
  t.mock.method(models.OrderItem, 'findAll', async () => sn ? [{ sn_code: 'SN001' }] : []);
  t.mock.method(models.OrderPayment, 'findAll', async () => []);
  for (const model of [models.DepositRedemption, models.InventoryResourceRight, models.OrderGrossProfit]) t.mock.method(model, 'findOne', async () => null);
  t.mock.method(models.BusinessActionLog, 'create', async (data, options) => { assert.equal(options.transaction, transaction); result.logs.push(data); });
  const ctx = { params: { orderId: 'ORDER' }, request: { body: { storeId: 'B', expectedStoreId: 'A' } },
    state: { user: { roles, staffId: 1, accessibleStoreIds: ['*'], accessibleDistributorIds: distributorIds } },
    throw(status, message) { throw Object.assign(new Error(message), { status }); } };
  return { ctx, result };
}

test('未归档订单切换门店并保存审计', async t => {
  const { ctx, result } = setup(t);
  await changeOrderStore(ctx);
  assert.equal(result.writes[0].store_id, 'B');
  assert.equal(result.logs[0].action, 'change_store');
  assert.equal(JSON.parse(result.logs[0].detail_json).fromStoreId, 'A');
  assert.equal(JSON.parse(result.logs[0].detail_json).toDistributorId, 'D2');
  assert.equal(ctx.body.data.storeId, 'B');
});

test('开单和订单详情共用授权范围，详情按经销商标明候选门店', async t => {
  const { getOrderStoreOptions } = require('../src/modules/store/controller');
  const source = { store_id: 'A', name: '原店', distributor_id: 'D' };
  const target = { store_id: 'B', name: '目标店', distributor_id: 'D2' };
  t.mock.method(models.Order, 'findOne', async ({ where }) => {
    assert.equal(where.order_id, 'ORDER');
    return { Store: source, store_id: 'A', order_status: '未归档' };
  });
  t.mock.method(models.Store, 'findOne', async () => source);
  t.mock.method(models.Store, 'findAll', async ({ where }) => {
    if (!where.distributor_id) return [{ ...target, toJSON: () => target }];
    assert.equal(where.distributor_id[Op.ne], null);
    assert.equal(where.store_id[Op.ne], 'A');
    return [target];
  });
  t.mock.method(models.Distributor, 'findAll', async () => [{ distributor_id: 'D', name: '艾诺云' }, { distributor_id: 'D2', name: '艾诺志兴' }]);
  const ctx = { query: {}, state: { user: { roles: ['boss'], staffId: 1 } } };
  await getOrderStoreOptions(ctx);
  assert.equal(ctx.body.data[0].store_id, 'B');
  ctx.query.orderId = 'ORDER';
  await getOrderStoreOptions(ctx);
  assert.equal(ctx.body.data.current.label, '艾诺云 / 原店');
  assert.equal(ctx.body.data.stores[0].label, '艾诺志兴 / 目标店');
});

test('只有一家经销商授权时拒绝切换到另一家，即使传入有效门店 ID', async t => {
  const { ctx, result } = setup(t, { roles: ['admin'], distributorIds: ['D'] });
  t.mock.method(models.Store, 'findAll', async () => [{ store_id: 'A' }]);
  await assert.rejects(changeOrderStore(ctx), { status: 403 });
  assert.equal(result.writes.length, 0);
});

for (const [description, state, status] of [['目标门店不允许', { targetAllowed: false }, 403], ['已占库存', { reserved: true }, 409], ['已绑定 SN', { sn: true }, 409]]) {
  test(`${description}时拦截换店`, async t => {
    const { ctx, result } = setup(t, state);
    await assert.rejects(changeOrderStore(ctx), { status });
    assert.equal(result.writes.length, 0);
  });
}
