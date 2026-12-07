const test = require('node:test');
const assert = require('node:assert/strict');
const { buildFinanceCategoryIndex } = require('../src/modules/report/dashboardDataSource');
const { summarize } = require('../src/modules/report/dashboardKpiCategories');

test('一级分类成交订单去重，拆分销售及毛利与看板合计核对', () => {
  const index = buildFinanceCategoryIndex([
    { categoryId: 'PC', name: '电脑', level: 1 },
    { categoryId: 'A', parentId: 'PC', name: '笔记本', level: 2 },
    { categoryId: 'B', parentId: 'PC', name: '台机', level: 2 },
    { categoryId: 'PHONE', name: '手机', level: 1 }
  ]);
  const input = {
    index, filters: {}, profitVisible: true,
    events: [{ order_id: 'O', store_id: 'S', sales_amount: 100.01, base_gross_profit: 20.01 }],
    linesById: new Map([['O', [
      { categoryId: 'A', subtotal: 30 }, { categoryId: 'B', subtotal: 30 }, { categoryId: 'PHONE', subtotal: 40 }
    ]]]),
    adjustments: [], totals: { salesAmount: 100.01, grossProfit: 17.01 },
    inventory: { inventoryAmount: 120, categories: [{ categoryId: 'PC', name: '电脑', amount: 100 }] }
  };
  const rows = summarize(input);
  assert.equal(rows.find(row => row.categoryId === 'PC').orderCount, 1);
  assert.equal(rows.find(row => row.categoryId === 'PC').salesShare, 60);
  assert.equal(rows.find(row => row.categoryId === 'PHONE').orderCount, 1);
  assert.equal(rows.find(row => row.categoryId === '__UNALLOCATED__').grossProfit, -3);
  for (const [metric, expected] of [['salesAmount', 10001], ['grossProfit', 1701], ['inventoryAmount', 12000]]) {
    assert.equal(rows.reduce((sum, row) => sum + Math.round(row[metric] * 100), 0), expected);
  }
  for (const row of summarize({ ...input, profitVisible: false })) {
    assert.equal(row.grossProfit, null);
    assert.equal(row.grossMargin, null);
    assert.equal(row.inventoryAmount, null);
  }
});
