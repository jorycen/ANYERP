const test = require('node:test');
const assert = require('node:assert/strict');
const { configuration, recentPeriod, inventoryMetrics, rebates } = require('../src/modules/report/productOverview');

test('主销价格带按净销售单价和净销量归集，可售天数按同一30日窗口', () => {
  const config = configuration({ coverDays: 12, priceBands: '3000,5000' });
  const item = (quantity, grossRevenue) => ({ itemId: 'I', quantity, grossRevenue });
  const data = inventoryMetrics({ config, asOf: '2026-12-22T08:00:00Z',
    recentEvents: [
      { entryType: 'sale', businessDate: '2026-12-20', detailItems: [item(12, 48000)] },
      { entryType: 'return', businessDate: '2026-12-21', detailItems: [item(-2, -8000)] }
    ],
    recentItems: [{ item_id: 'I', product_id: 'P', pn_code: 'ABC' }],
    rows: [{ key: '["P","ABC"]', pn: 'ABC', available: 5,
      stock: [{ quantity: 5, warehouse: 'normal_qty', date: '2026-01-01' }] }]
  });
  assert.deepEqual(recentPeriod('2026-12-22'), { startDate: '2026-11-23', endDate: '2026-12-22' });
  assert.equal(data.bands[1].products[0].netQuantity, 10);
  assert.equal(data.bands[1].products[0].days, 15);
  assert.equal(data.bands[1].rate, 100);
  assert.equal(data.stock.agedRate, 100);
  assert.equal(data.stock.slowRate, 0);
  assert.throws(() => configuration({ priceBands: '5000,3000' }), { status: 400 });
});

test('返利按产品端已过账政策事件拆分，不纳入销售事件', () => {
  assert.deepEqual(rebates([{ entryType: 'policy', resourceType: 'EDU_SUBSIDY', productGrossProfit: 12 },
    { entryType: 'policy', productGrossProfit: 20 }, { entryType: 'sale', productGrossProfit: 60 }]),
  [{ type: 'education', amount: 12 }, { type: 'manufacturer', amount: 20 }]);
});
