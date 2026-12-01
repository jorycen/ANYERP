const test = require('node:test');
const assert = require('node:assert/strict');
const { salesCostPolicy, applySalesCostPolicy } = require('../src/modules/sales/serviceCostPolicy');
const { calculateVat, isService, confirmedZeroServiceTaxBasis } = require('../src/modules/sales/purchaseVat');

test('only the confirmed PN list and the after-sales CARE branch use zero cost', () => {
  const categories = new Map([
    ['after-sales', { category_id: 'after-sales', name: '售后' }],
    ['care', { category_id: 'care', parent_id: 'after-sales', name: 'Care服务' }],
    ['warranty', { category_id: 'warranty', parent_id: 'care', name: '延保' }],
    ['legacy', { category_id: 'legacy', name: 'Care服务' }]
  ]);
  for (const pn of ['ANY-CL','ANY-FW-XTCZ','ANY-FW-JCQJ(BMQH)','ANY-FW-SCBY(QHHGZ)','ANY-FW-JCWX']) {
    assert.equal(salesCostPolicy(pn, {}, categories), 'confirmed_zero');
  }
  assert.equal(salesCostPolicy('ANY-CARE-X', { category_id: 'warranty' }, categories), 'care_zero_purchase');
  assert.equal(salesCostPolicy('ANY-CARE-LEGACY', { category_id: 'legacy' }, categories), null);
  assert.equal(salesCostPolicy('ANY-WH-PJGH-PJ', {}, categories), null);
  const line = applySalesCostPolicy({ pnCode: 'ANY-CL', salesCostPolicy: 'confirmed_zero', quantity: 1,
    isCompanyPriced: true, purchasePrice: 12, pricingAmount: 30, grossProfitUpliftAmount: 200 });
  assert.deepEqual([line.purchasePrice,line.purchasePriceKnown,line.pricingAmount,line.externalAdjustmentEligible], [0,true,0,false]);
  assert.equal(isService(line), true);
  assert.deepEqual(calculateVat([{ ...line, purchaseTaxBasis: confirmedZeroServiceTaxBasis() }], 840, '开普票'), { taxableAmount: 840, amount: 109.2 });
});

test('technical repair uses documented purchase pricing and never substitutes zero for unknown cost', () => {
  const line = { pnCode: 'ANY-FW-JSWX', salesCostPolicy: salesCostPolicy('ANY-FW-JSWX', {}), quantity: 2,
    isCompanyPriced: true, purchasePrice: 75, purchasePriceKnown: true };
  const known = applySalesCostPolicy(line);
  assert.deepEqual([known.unitPricing, known.pricingAmount, known.costModeSnapshot], [75,150,'PURCHASE_PRICE']);
  const missing = applySalesCostPolicy({ ...line, purchasePrice: 0, purchasePriceKnown: false });
  assert.deepEqual([missing.unitPricing, missing.purchasePriceKnown, missing.source], [null,false,'missing_product_price']);
});


test('CARE keeps the sales settlement price while purchase and VAT deduction basis remain zero', () => {
  const line = { pnCode: 'ANY-CARE-NB-ZH4', salesCostPolicy: 'care_zero_purchase', quantity: 2 };
  const priced = applySalesCostPolicy({ ...line, careSalesPrice: 268 }, 10);
  assert.deepEqual([priced.purchasePrice, priced.pricingAmount, priced.costModeSnapshot], [0, 536, 'COMPANY_PRICE']);
  assert.deepEqual(calculateVat([{ ...priced, purchaseTaxBasis: confirmedZeroServiceTaxBasis() }], 840, '开普票'),
    { taxableAmount: 840, amount: 109.2 });
  const zero = applySalesCostPolicy({ ...line, careSalesPrice: null });
  assert.deepEqual([zero.purchasePrice, zero.pricingAmount], [0, 0]);
});
