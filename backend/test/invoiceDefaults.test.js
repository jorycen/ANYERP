const test = require('node:test');
const assert = require('node:assert/strict');
const { corporateInvoiceDefaults: defaults, salesInvoiceDefaults } = require('../src/modules/sales/invoiceDefaults');

test('corporate invoice defaults include only corporate transfers, summing cents across split payments', () => {
  assert.deepEqual(defaults({ payments: [
    { method: '对公转账', amount: '100.10' }, { type: '对公转账', amount: '200.20' },
    { type: '现金', amount: 1000 }, { type: '对私转账', amount: 500 },
    { type: '定金抵扣', amount: 100 }
  ] }), { applies: true, invoiceStatus: '开专票', invoiceAmount: '300.30' });
});
test('corporate selection with empty amount still defaults to special invoice without a fabricated amount', () => {
  assert.deepEqual(defaults({ payments: [{ type: '对公转账', amount: '' }] }),
    { applies: true, invoiceStatus: '开专票', invoiceAmount: '0.00' });
  assert.deepEqual(defaults({ payments: [{ type: '现金', amount: 500 }] }), { applies: false });
});
test('existing national subsidy invoice requirements take priority', () => {
  const payments = [{ type: '对公转账', amount: 500 }];
  assert.equal(defaults({ payments, subsidyStatus: '国补' }).applies, false);
  assert.equal(defaults({ payments, nationalSubsidy: 100 }).applies, false);
  assert.equal(defaults({ payments: [...payments, { type: '国补POS', amount: 100 }] }).applies, false);
});

test('national subsidy defaults to pre-subsidy sale after other discounts', () => {
  assert.deepEqual(salesInvoiceDefaults({
    totalAmount: 5000, nationalSubsidy: 500, discountAmount: 100, educationSubsidy: 100,
    payments: [{ method: '国补OMO', amount: 3500 }, { method: '商场优惠券', amount: 200 },
      { method: '教育补贴', amount: 100 }, { method: '对公转账', amount: 600 }]
  }), { applies: true, invoiceStatus: '开普票', invoiceAmount: '4800.00' });
});

test('only Lenovo coupons reduce the default and trade-in credit stays in the sale value', () => {
  assert.deepEqual(salesInvoiceDefaults({
    totalAmount: 5000, payments: [{ method: '联想优惠券', amount: 300 },
      { method: '集团商场300抵500', couponGroup: '商场优惠券', amount: 500 },
      { method: '二手回收抵扣', amount: 800 }]
  }), { applies: true, invoiceAmount: '4700.00' });
  assert.equal(salesInvoiceDefaults({
    totalAmount: 5000, payments: [{ method: '旧机回收抵扣', amount: 800 }]
  }).invoiceAmount, '5000.00');
});

test('one or more mall coupons remain in the product invoice', () => {
  const one = { method: '商场优惠券', amount: 300 };
  const two = { method: '周末抵扣方案', couponGroup: '商场优惠券', amount: 500 };
  for (const [payments, expected] of [[[one], '4900.00'], [[one, two], '4900.00'], [[one, two, { method: '国补POS', amount: 4100 }], '4900.00']]) {
    assert.equal(salesInvoiceDefaults({ totalAmount: 5000, discountAmount: 100, payments }).invoiceAmount, expected);
  }
});

test('historical mall coupon VAT is independent of product invoices and payment fees', () => {
  const { calculateGrossProfitValues } = require('../src/modules/sales/grossProfit');
  const inputs = { receivableAmount: 4300, paymentDetails: [{ method: '商场优惠券｜满3000减300', amount: 4300, taxRate: 0.3 }] };
  const legacy = calculateGrossProfitValues({ ...inputs, invoiceStatus: '不开票' });
  const next = calculateGrossProfitValues({ ...inputs, invoiceStatus: '不开票', includeMallCouponTax: true });
  assert.deepEqual([next.invoiceAmount, next.mallCouponInvoiceAmount, next.productVatAmount, next.mallCouponVatAmount, next.paymentFeeAmount],
    [0, 4300, 0, 559, 12.9]);
  assert.equal(Math.round((legacy.grossProfitAmount - next.grossProfitAmount) * 100), 55900);
  const issued = calculateGrossProfitValues({ ...inputs, invoiceStatus: '开普票', invoiceAmount: 100, paymentDetails: next.paymentDetails });
  assert.deepEqual([issued.productVatAmount, issued.mallCouponVatAmount, issued.vatAmount], [13, 559, 572]);
});

test('购物卡与商品合并开票，新单不单扣券税',()=>{
  const { calculateGrossProfitValues } = require('../src/modules/sales/grossProfit');
  const payments = [{method:'商场优惠券｜商城购物卡',amount:5000,couponSnapshot:{kind:'mall',faceAmount:5000}},{method:'门店二维码',amount:6999}];
  const {invoiceAmount}=salesInvoiceDefaults({totalAmount:11999,payments});
  assert.equal(invoiceAmount,'11999.00');
  for(const invoiceStatus of ['开专票','不开票']){
    const result=calculateGrossProfitValues({receivableAmount:11999,invoiceStatus,invoiceAmount,paymentDetails:payments,productPricingDetails:[{pricingAmount:11030}]});
    assert.equal(result.paymentDetails[0].mallCouponVatIncluded,false);
    assert.equal(result.mallCouponVatAmount,0);
    assert.equal(result.vatAmount,invoiceStatus==='不开票'?0:125.97);
  }
});
