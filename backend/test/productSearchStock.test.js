const test = require('node:test');
const assert = require('node:assert/strict');
const { _test } = require('../src/modules/product/controller');

test('开单搜索先比较关键词等级，同级本店、外店、无货依次排列后分页', async t => {
  const db = require('../src/models');
  const { searchProduct } = require('../src/modules/product/controller');
  const rows = ['A', 'B', 'C', 'D', 'E', 'F'].map(product_id => ({
    product_id, name: '手提包', get: () => product_id === 'F' ? 1 : 2
  }));
  t.mock.method(db.Product, 'findAll', async options => options.raw ? [] : rows);
  t.mock.method(db.ProductPn, 'findAll', async () => []);
  t.mock.method(db.Store, 'findAll', async () => []);
  t.mock.method(db.sequelize, 'query', async () => []);
  t.mock.method(db.Inventory, 'findAll', async () => [
    { product_id: 'B', store_id: 'other', normal_qty: 3 },
    { product_id: 'C', store_id: 'other', normal_qty: 12 },
    { product_id: 'D', store_id: 'local', normal_qty: 1 },
    { product_id: 'E', store_id: 'local', normal_qty: 9 }
  ]);
  async function pageIds(page, scene) {
    const ctx = { query: { keyword: '手提包', storeId: 'local', page, pageSize: 3, scene },
      state: { user: { accessibleStoreIds: ['local', 'other'] } } };
    await searchProduct(ctx);
    return ctx.body.list.map(row => row.product_id);
  }
  assert.deepEqual(await pageIds(1, 'order-create'), ['F', 'E', 'D']);
  assert.deepEqual(await pageIds(2, 'order-create'), ['C', 'B', 'A']);
  assert.deepEqual(await pageIds(2), ['A', 'B', 'C']);
});

test('serialized product search stock uses in-stock sales warehouse SN count', () => {
  const stockMap = {
    productA: {
      current: 0,
      other: 2,
      total: 2,
      stores: [{ store_id: 'store-old', store_name: '历史门店', normal_qty: 2 }],
      currentStore: null,
      otherStores: []
    }
  };

  _test.applySerializedSalesStock(
    stockMap,
    ['productA', 'productB'],
    [
      { product_id: 'productA', store_id: 'store-current' },
      { product_id: 'productA', store_id: 'store-other' }
    ],
    new Map([
      ['store-current', '当前门店'],
      ['store-other', '其他门店']
    ]),
    'store-current'
  );

  assert.equal(stockMap.productA.current, 1);
  assert.equal(stockMap.productA.other, 1);
  assert.equal(stockMap.productA.total, 2);
  assert.equal(stockMap.productA.currentStore.store_name, '当前门店');
  assert.equal(stockMap.productB.total, 0);
  assert.deepEqual(stockMap.productB.stores, []);
});
