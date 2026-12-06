const test = require('node:test');
const assert = require('node:assert/strict');
const { splitReceipt, assemblyReceipt } = require('../src/modules/inventory/conversionTax');
const { calculateVat, VERSION } = require('../src/modules/sales/purchaseVat');

test('拆分产出按未税，原有拆分成本保留', () => {
  assert.deepEqual(splitReceipt('p', 300, 'conversion:1'), {
    productId: 'p', unitCost: 300, zeroCostConfirmed: false, invoiceType: '收据',
    source: 'conversion:1', reason: '拆分或拆机回收按未税入库'
  });
});

test('组装只以已确认含税组件成本抵减税基，不使用公司定价或服务成本', () => {
  const receipt = assemblyReceipt('p', 120, 240, [
    { invoiceType: '专票13%', quantity: 2, unitCost: 70 },
    { invoiceType: '收据', quantity: 2, unitCost: 40 }
  ], 'conversion:2');
  assert.equal(receipt.invoiceType, '混合票税');
  assert.equal(receipt.deductibleUnitCost, 70);
  const tax = calculateVat([{ quantity: 2, isCompanyPriced: true, unitPricing: 200, purchaseTaxBasis: {
    version: VERSION, status: 'confirmed', invoiceType: receipt.invoiceType,
    purchaseAmount: 240, deductibleUnitCost: receipt.deductibleUnitCost
  } }], 500, '开普票');
  assert.deepEqual(tax, { taxableAmount: 360, amount: 46.8 });
});

test('无法确认组件票税时，组装保持待核实', () => {
  assert.equal(assemblyReceipt('p', 100, 100, [{ invoiceType: null, unitCost: 100, quantity: 1 }], 'conversion:3').invoiceType, null);
});
