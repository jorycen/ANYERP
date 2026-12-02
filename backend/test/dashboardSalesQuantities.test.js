const test = require('node:test');
const assert = require('node:assert/strict');
const { summarize } = require('../src/modules/report/dashboardSalesQuantities');

test('net quantities count primary sales by store and classify independent laptop dimensions', () => {
  const order = { storeId: 'S', staffId: 1, quantity: 1 };
  const laptop = { ...order, category: '笔记本', series: 'YOGA', costModeSnapshot: 'PURCHASE_PRICE', externalAdjustmentEligible: 'true' };
  const data = summarize([
    { ...laptop, quantity: 2 }, { ...laptop, quantity: -1 },
    { ...order, category: '笔记本', series: '拯救者', costModeSnapshot: 'COMPANY_PRICE' },
    { ...order, category: '售后', categoryPath: '售后/Care服务/延保', productName: 'Lenovo Care 智惠 3年' },
    { ...order, category: 'Care服务', categoryPath: 'Care服务', productName: '历史 Care卡', pnCode: 'ANY-CARE-OLD' },
    { ...order, category: '售后', categoryPath: '售后/其他', productName: '其他 Care卡', pnCode: 'ANY-CARE-OTHER' },
    { ...order, category: '笔记本' },
    { ...order, category: '台式机', series: '拯救者' },
    { ...order, staffId: 2, category: '手机', productName: 'moto g34' },
    { ...order, staffId: 2, category: '手机', productName: '拯救者Y70' },
    { ...order, staffId: 2, category: '手机', productName: 'moto razr' },
    { ...order, category: '平板', series: '小新' },
    { ...order, productName: '清灰换硅脂', quantity: 3 },
    { ...order, productName: '清灰换硅脂', quantity: -1 },
    { ...order, productName: '维修-配件更换' },
    { ...order, productName: '联想 服务 技术维修' }
  ]);
  const c = data.byStore[0].counts;
  assert.equal(c.laptop, 3);
  assert.equal(c.cleaning, 2);
  assert.equal(data.byEmployee.find(row => row.staffId === '1').counts.cleaning, 2);
  assert.equal(data.groups.find(group => group.key === 'service').quantityOnly, true);
  assert.equal(c.laptop, c.owned + c.external + c.unknown);
  assert.equal(c.laptop, c.laptopLegion + c.laptopYoga + c.laptopOther);
  assert.deepEqual([c.owned, c.external, c.unknown, c.care, c.replacement, c.repair], [1, 1, 1, 1, 1, 1]);
  assert.deepEqual([c.phoneG, c.phoneY, c.razr, c.xiaoxin], [1, 1, 1, 1]);
  assert.equal(data.byEmployee.find(row => row.staffId === '1').counts.phone, 0);
  assert.equal(data.byEmployee.find(row => row.staffId === '2').counts.phone, 3);
});

test('category shares truncate decimals and sorting uses the raw ratio', () => {
  const owned = { category: '笔记本', costModeSnapshot: 'COMPANY_PRICE' };
  const external = { category: '笔记本', costModeSnapshot: 'PURCHASE_PRICE', externalAdjustmentEligible: true };
  const events = [
    { ...owned, storeId: 'A', staffId: 1, quantity: 17 },
    { ...external, storeId: 'A', staffId: 1, quantity: 6 },
    { ...owned, storeId: 'B', staffId: 2, quantity: 73 },
    { ...external, storeId: 'B', staffId: 2, quantity: 27 },
    { ...owned, storeId: 'C', staffId: 3, quantity: -1 }
  ];
  const result = summarize(events, 'owned', 'descending');
  assert.deepEqual(result.byStore.map(row => row.storeId), ['A', 'B', 'C']);
  assert.deepEqual(result.byEmployee.map(row => row.percentages.owned), [73, 73, null]);
  assert.deepEqual(summarize(events, 'owned', 'ascending').byStore.map(row => row.storeId), ['B', 'A', 'C']);
  assert.equal(summarize(events, 'laptop', 'descending').byStore[0].storeId, 'B');
});
