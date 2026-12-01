const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../src/models');
const { deleteProductAndStock } = require('../src/modules/product/deleteProduct');

function fixture(t, { status = 0, snStatus = 'in_stock', pending = [], pendingQty = 0, auditFails = false } = {}) {
  const transaction = { LOCK: { UPDATE: 'UPDATE' } };
  const writes = [];
  const product = { product_id: 'P', product_code: 'CODE', name: '商品', status,
    update: async (values, options) => record('product', values, options) };
  function record(name, values, options) {
    assert.equal(options.transaction, transaction);
    writes.push({ name, values });
  }
  let rolledBack = false;
  t.mock.method(M.sequelize, 'transaction', async fn => {
    try { return await fn(transaction); }
    catch (error) { rolledBack = true; writes.length = 0; throw error; }
  });
  t.mock.method(M.Product, 'findOne', async options => {
    assert.equal(options.lock, 'UPDATE'); return product;
  });
  t.mock.method(M.Inventory, 'findAll', async () => [{ inventory_id: 'I', store_id: 'S', pending_qty: pendingQty, normal_qty: 3 }]);
  t.mock.method(M.ProductSn, 'findAll', async () => [{ sn_id: 'SN', sn_code: 'SN-1', store_id: 'S', status: snStatus }]);
  t.mock.method(M.sequelize, 'query', async (sql, options) => {
    assert.match(sql, /T_TRANSFER_ITEM/);
    assert.equal(options.replacements.productId, 'P');
    assert.equal(options.transaction, transaction);
    return pending;
  });
  for (const [name, model] of [['inventory', M.Inventory], ['sn', M.ProductSn], ['price', M.ProductPrice], ['barcode', M.ProductBarcode], ['pn', M.ProductPn]]) {
    t.mock.method(model, 'update', async (values, options) => record(name, values, options));
  }
  t.mock.method(M.BusinessActionLog, 'create', async (values, options) => {
    if (auditFails) throw new Error('audit write failed');
    record('audit', values, options);
  });
  return { writes, rolledBack: () => rolledBack };
}
const user = { staffId: 1, accessibleStoreIds: ['S'] };

test('paused product clears available quantities and SN in the same audited transaction', async t => {
  const { writes } = fixture(t);
  const result = await deleteProductAndStock('P', user);
  assert.deepEqual([result.clearedInventoryRows, result.clearedSns], [1, 1]);
  assert.equal(writes.find(row => row.name === 'inventory').values.normal_qty, 0);
  assert.equal(writes.find(row => row.name === 'sn').values.status, 'out_stock');
  assert.equal(writes.find(row => row.name === 'product').values.is_deleted, 1);
  assert.equal(writes.filter(row => row.name === 'audit').length, 2);
});

for (const [name, options, expected] of [
  ['active', { status: 1 }, /先暂停/],
  ['reserved', { snStatus: 'reserved' }, /预占/],
  ['in transit', { snStatus: 'transferring' }, /在途/],
  ['pending balance', { pendingQty: 1 }, /待处理库存/],
  ['open document', { pending: [{ documentType: '调拨' }] }, /未完成单据/],
  ['audit failure', { auditFails: true }, /audit write failed/]
]) {
  test(`product deletion is atomic when ${name}`, async t => {
    const result = fixture(t, options);
    await assert.rejects(deleteProductAndStock('P', user), expected);
    assert.equal(result.rolledBack(), true);
    assert.deepEqual(result.writes, []);
  });
}
test('product deletion cannot clear stock in an unauthorized store', async t => {
  const { writes } = fixture(t);
  await assert.rejects(deleteProductAndStock('P', { accessibleStoreIds: ['OTHER'] }), { status: 403 });
  assert.deepEqual(writes, []);
});
