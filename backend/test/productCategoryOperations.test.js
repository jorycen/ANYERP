const test = require('node:test');
const assert = require('node:assert/strict');
const { monthRanges, quarterRange, distribution, comparison } = require('../src/modules/report/productCategoryOperations');
const { report, pickupCategory } = require('../src/modules/report/serviceProviderPickup');
const { ProductCategory, sequelize } = require('../src/models');

test('产品端卡片保留已核算毛利，毛利率只比较已配对销售额的销售与退货', () => {
  const { productMetrics, buildProductKpis } = require('../src/modules/report/productCategoryOperations');
  const events = [
    { entryType: 'sale', productGrossProfit: 120, grossRevenue: 1000 },
    { entryType: 'return', productGrossProfit: -20, grossRevenue: -200 },
    { entryType: 'sale', productGrossProfit: null, grossRevenue: 300 },
    { entryType: 'policy', productGrossProfit: 50, grossRevenue: 0 }
  ];
  const current = productMetrics({ profitDetails: events, summary: { knownProductGrossProfit: 150 } });
  assert.deepEqual(current, { grossProfit: 150, grossMargin: 12.5, pending: 1, excludedFromMargin: 1 });
  const yoy = productMetrics({ profitDetails: [events[2]], summary: { knownProductGrossProfit: 0 } });
  assert.equal(yoy.grossProfit, null);
  const kpis = buildProductKpis({ current, yoy, previous: { grossProfit: -100, grossMargin: 10 } }, 1000);
  assert.deepEqual(kpis.grossProfit.mom, { difference: 250, rate: null });
  assert.deepEqual(kpis.grossMargin.mom, { difference: 2.5, rate: null });
  assert.equal(kpis.inventoryAmount.yoy.difference, null);
});

test('本月对比同进度日，完整月对比完整自然月，负数基数只展示差额', () => {
  const current = monthRanges('2026-03', '2026-03-12');
  assert.equal(current.previous.endDate, '2026-02-12');
  assert.equal(current.yoy.endDate, '2025-03-12');
  const closed = monthRanges('2026-03', '2026-04-03');
  assert.equal(closed.current.endDate, '2026-03-31');
  assert.equal(closed.previous.endDate, '2026-02-28');
  assert.deepEqual(comparison(50, -20), { difference: 70, rate: null });
  assert.equal(quarterRange('2026-Q4', '2026-12-04').endExclusive, '2027-01-01');
});

test('分类下钻保留本级商品、负值和未归类，待核算金额不会变成零', () => {
  const rows = [{ path: '电脑/笔记本', amount: 1234 }, { path: '电脑/台机', amount: -500 },
    { path: '电脑', amount: 233 }, { path: '', amount: 500 }, { path: '手机', amount: null }];
  const root = distribution(rows, '');
  assert.equal(root.find(row => row.name === '电脑').amount, 9.67);
  assert.equal(root.find(row => row.name === '手机').amount, null);
  assert.equal(root.find(row => row.name === '未归类').amount, 5);
  assert.equal(distribution(rows, '电脑').find(row => row.name === '本级商品').amount, 2.33);
  assert.equal(pickupCategory('电脑/台式机/品牌'), '台机');
});

test('季度只读取授权公司和门店，完成退库冲减数量与金额并可回查', async t => {
  t.mock.method(ProductCategory, 'findAll', async () => [{ category_id: 'N', name: '笔记本' }]);
  t.mock.method(sequelize, 'query', async (sql, { replacements }) => {
    if (sql.includes('FROM T_SUPPLIER')) return [{ supplierId: 'vendor-1' }];
    assert.equal(replacements.distributor, 'DIST001');
    assert.equal(replacements.supplier, 'vendor-1');
    assert.deepEqual(replacements.stores, ['STORE1']);
    assert.equal(replacements.start, '2025-10-01 00:00:00');
    assert.equal(replacements.end, '2026-01-01 00:00:00');
    assert.match(sql, /r\.EXECUTE_TIME >= :start/);
    return [{ categoryId: 'N', quantity: 5, unitPrice: '100.25' }, { categoryId: 'N', quantity: -2, unitPrice: '100.25' }];
  });
  const state = { user: { accessibleDistributorIds: ['DIST001'], accessibleStoreIds: ['STORE1'] } };
  const ctx = { state, query: { quarter: '2025-Q4' }, throw(status, message) { throw Object.assign(new Error(message), { status }); } };
  await report(ctx);
  assert.equal(ctx.body.data.rows.length, 1);
  assert.deepEqual(ctx.body.data.rows[0].groups[0], { name: '笔记本', quantity: 3, amount: 300.75, knownAmount: 300.75, missingPriceCount: 0 });
  await report({ ...ctx, query: { ...ctx.query, distributorId: 'DIST001', category: '笔记本' } });
  await assert.rejects(report({ ...ctx, query: { ...ctx.query, distributorId: 'DIST002', category: '笔记本' } }), { status: 403 });
});
