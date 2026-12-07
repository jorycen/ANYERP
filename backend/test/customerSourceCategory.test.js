const { test } = require('node:test');
const assert = require('node:assert/strict');
const { RealtimeSqlDashboardDataSource } = require('../src/modules/report/dashboardDataSource');

test('渠道一级类别筛选按商品分摊销售额，并只使用对应的退货明细', async t => {
  const queries = [];
  const source = new RealtimeSqlDashboardDataSource();
  t.mock.method(source, 'query', async (sql, params) => {
    queries.push({ sql, params });
    return [];
  });
  const filters = { storeIds: ['A'], productLine: '笔记本', allocateCustomerSourceCategory: true };
  const range = { startAt: '2026-12-01 00:00:00', endAt: '2026-12-06 23:59:59' };
  await source.getEmployeeOrderRows(filters, range);
  await source.getApprovedAdjustments(filters, range);
  const [sale, returned, adjustmentEvent, reward, approved] = queries;
  assert.match(sale.sql, /ROUND\(SUM\(CASE/);
  assert.match(sale.sql, /oi\.SUBTOTAL/);
  assert.equal(sale.params.productLinePrefix, '笔记本/%');
  assert.match(returned.sql, /T_SALES_RETURN_REQUEST_ITEM/);
  assert.match(returned.sql, /matched\.amount \/ returned\.totalAmount/);
  assert.match(returned.sql, /matched\.lineCount > 0/);
  assert.match(adjustmentEvent.sql, /pa\.PRODUCT_ID IS NULL OR pa\.PRODUCT_ID = oi\.PRODUCT_ID/);
  assert.match(reward.sql, /p\.CATEGORY = :productLine/);
  assert.match(approved.sql, /pa\.PRODUCT_ID IS NULL OR pa\.PRODUCT_ID = oi\.PRODUCT_ID/);
});
