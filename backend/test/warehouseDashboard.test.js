const test = require('node:test');
const assert = require('node:assert/strict');
const { customerSourceType, report } = require('../src/modules/report/warehouseDashboard');

test('warehouse types accept both saved customer source formats', () => {
  assert.equal(customerSourceType({ customer_source: '产品端出库 / 批发' }), '批发');
  assert.equal(customerSourceType({ customer_source: '产品端出库', customer_source_detail: '零售' }), '零售');
  assert.equal(customerSourceType({ customer_source: '产品端出库 / 艾诺互调' }), '艾诺互调');
  assert.equal(customerSourceType({ customer_source: '其他来源', customer_source_detail: '批发' }), '待确认');
});

test('staff-only accounts cannot read warehouse-wide orders or transfers', async () => {
  const result = await report({ roles: ['clerk'], staffId: 1, accessibleStoreIds: ['D028000'] },
    { storeId: 'D028000', startDate: '2026-11-01', endDate: '2026-11-30' });
  assert.deepEqual(result.rows, []);
  assert.deepEqual(result.warehouses, []);
});
