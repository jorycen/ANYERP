const test = require('node:test');
const assert = require('node:assert/strict');
const { Op } = require('sequelize');
const M = require('../src/models');
const { buildFreightCostDetails, calculateGrossProfitValues } = require('../src/modules/sales/grossProfit');
const { assertActivePurchaseProducts } = require('../src/modules/purchase/controller')._test;
const { inbound } = require('../src/modules/inventory/controller');
const { updateProduct } = require('../src/modules/product/controller');
const { purchaseFilter } = require('../src/utils/inspectionRepair');

test('检测维修不自动引用采购运费，混合单保留实物运费，手工补录照常扣减', async t => {
  const items = [{ item_id: 1, product_id: 'service', pn_code: 'any-fw-jcwx', quantity: 1 }];
  const order = { order_id: 'sale', store_id: 'store', archive_time: '2026-12-04' };
  const origin = { sourceType: 'purchase', sourceId: 'req', sourceNo: 'PR1' };
  const pricing = [1, 2].map(itemId => ({ itemId, pricingOrigin: origin }));
  t.mock.method(M.OrderItem, 'findAll', async () => items);
  const lookup = t.mock.method(M.FreightRecordItem, 'findAll', async () => [{
    toJSON: () => ({ product_id: 'goods', quantity: 1, unit_amount: 42, freightRecord: {
      freight_id: 'fee', source_type: 'purchase', source_no: 'PR1', source_id: 'req',
      store_id: 'store', create_time: '2026-11-21', update_time: '2026-11-21', status: 'active'
    } })
  }]);
  const freightCostDetails = await buildFreightCostDetails(order, null, pricing);
  assert.deepEqual(freightCostDetails, []);
  assert.equal(lookup.mock.callCount(), 0);
  const result = calculateGrossProfitValues({
    receivableAmount: 80, invoiceStatus: '不开票', freightCostDetails,
    paymentDetails: [{ amount: 80, taxRate: 0.3 }],
    supplementDetails: [{ itemName: '配送运费（配送至客户）', amount: 34.46, amountType: 'decrease' }]
  });
  assert.equal(result.grossProfitAmount, 45.30);
  items.push({ item_id: 2, product_id: 'goods', pn_code: 'OTHER', quantity: 1 });
  const mixed = await buildFreightCostDetails(order, null, pricing);
  assert.deepEqual(mixed.map(x => [x.itemId, x.amount]), [[2, 42]]);
});

test('采购候选和提交均排除检测维修，省略 PN 也不能采购或采购入库', async t => {
  const product = { product_id: 'svc', product_code: 'SP00953', purchase_allowed: 1 };
  assert.equal(purchaseFilter().product_code[Op.ne], product.product_code);
  t.mock.method(M.Product, 'findAll', async () => [product]);
  t.mock.method(M.Product, 'findOne', async ({ where }) => {
    assert.ok(where[Op.or].some(row => row.product_code === product.product_code));
    return product;
  });
  await assert.rejects(assertActivePurchaseProducts([{ productId: 'svc' }]), /检测维修/);
  await assert.rejects(assertActivePurchaseProducts([{ pn_code: ' any-fw-jcwx ' }]), /检测维修/);
  await assert.rejects(inbound({ state: { user: {} }, request: {
    body: { sourceType: 'PURCHASE', items: [{ productId: 'svc' }] }
  } }), /检测维修/);
  t.mock.method(M.Product, 'findByPk', async () => product);
  await assert.rejects(updateProduct({ params: { productId: 'svc' }, state: { user: { roles: ['admin'] } },
    request: { body: { purchaseAllowed: true } } }), /检测维修/);
});
