const test = require('node:test');
const assert = require('node:assert/strict');

const {
  calculateGrossProfitValues,
  calculateNationalSubsidyCustomerReceiptAmount,
  normalizeMethodName,
  isPolicySubsidyReceivable,
  calculateOrderReceivable,
  isFreightRecordApplicableToOrder,
  resolveUnitProductPricing,
  isExternalAdjustmentEligibleProduct,
  snapshotToResponse
} = require('../src/modules/sales/grossProfit');
const { isGovSubsidyEligibleCategory } = require('../src/modules/inventory/resourceRights');

test('国补商品范围只包含笔记本、台机、手机和平板', () => {
  ['笔记本', '台机', '手机', '平板'].forEach(category => {
    assert.equal(isGovSubsidyEligibleCategory(category), true);
  });
  ['电脑配件', '选件', '台式机', ''].forEach(category => {
    assert.equal(isGovSubsidyEligibleCategory(category), false);
  });
  ['笔记本/联想/拯救者/R9000P', '台机/联想/拯救者刃9000'].forEach(category => {
    assert.equal(isGovSubsidyEligibleCategory(category), true);
  });
});

test('订单毛利按应收、产品定价、应收税率费用、增值税和补录净额计算', () => {
  const result = calculateGrossProfitValues({
    receivableAmount: 1200,
    paymentDetails: [
      { method: '微信', amount: 1000, taxRate: 0.6 },
      { method: '现金定金', amount: 200, taxRate: 0.2 },
      { method: '国补POS（电脑）-政策补贴应收', amount: 300, taxRate: 9 }
    ],
    productPricingDetails: [
      { productName: '电脑', quantity: 1, unitPricing: 900, pricingAmount: 900 }
    ],
    supplementDetails: [
      { itemName: '提货运费', amount: 50, amountType: 'increase' },
      { itemName: '教育优惠', amount: 20, amountType: 'decrease' }
    ],
    invoiceAmount: 1000
  });

  assert.equal(result.receivableAmount, 1200);
  assert.equal(result.productPricingAmount, 900);
  assert.equal(result.paymentFeeAmount, 6.4);
  assert.equal(result.vatTaxableAmount, 100);
  assert.equal(result.vatAmount, 13);
  assert.equal(result.supplementAmount, 30);
  assert.equal(result.grossProfitAmount, 310.6);
  assert.equal(result.paymentDetails.length, 2);
});

test('开票金额低于产品定价时增值税计税差额核为零', () => {
  const result = calculateGrossProfitValues({
    receivableAmount: 800,
    paymentDetails: [{ method: '现金', amount: 800, taxRate: 0 }],
    productPricingDetails: [{ quantity: 1, unitPricing: 900, pricingAmount: 900 }],
    invoiceAmount: 700
  });

  assert.equal(result.vatTaxableAmount, 0);
  assert.equal(result.vatAmount, 0);
  assert.equal(result.grossProfitAmount, -100);
});

test('不开票订单即使保存了开票金额也不计增值税', () => {
  const result = calculateGrossProfitValues({
    receivableAmount: 1200,
    paymentDetails: [{ method: '现金', amount: 1200, taxRate: 0 }],
    productPricingDetails: [{ quantity: 1, unitPricing: 900, pricingAmount: 900 }],
    invoiceAmount: 1200,
    invoiceStatus: '不开票'
  });

  assert.equal(result.invoiceAmount, 0);
  assert.equal(result.vatTaxableAmount, 0);
  assert.equal(result.vatAmount, 0);
});

test('国补收款后缀用于税率匹配且政策补贴应收不属于用户应收分配', () => {
  assert.equal(normalizeMethodName('国补POS（电脑）-客户实收'), '国补POS（电脑）');
  assert.equal(isPolicySubsidyReceivable('国补POS（电脑）-政策补贴应收'), true);
  assert.equal(isPolicySubsidyReceivable('国补POS（电脑）-客户实收'), false);
});

test('收款方式费用按用户应收分配额而不是实际收款额计算', () => {
  const result = calculateGrossProfitValues({
    receivableAmount: 1200,
    paymentDetails: [{ method: '银行卡', amount: 1000, taxRate: 1 }],
    productPricingDetails: [],
    supplementDetails: [],
    invoiceAmount: 0
  });

  assert.equal(result.paymentDetails[0].receivableAmount, 1200);
  assert.equal(result.paymentFeeAmount, 12);
  assert.equal(result.grossProfitAmount, 1188);
});

test('公司定价与采购价分开，显式零定价不回退，缺价须提示', () => {
  assert.deepEqual(
    resolveUnitProductPricing(
      { standard_price: 950, cost_price: 800 },
      { original_inventory_cost: 700, sales_settlement_cost: 600 }, null, {costMode:"COMPANY_PRICE"}
    ),
    { unitPricing: 950, source: 'product_standard_price',purchasePrice:700,grossProfitUpliftAmount:0,isCompanyPriced:true }
  );
  assert.deepEqual(
    resolveUnitProductPricing(
      { standard_price: 0, cost_price: 800 },
      { original_inventory_cost: 700, sales_settlement_cost: 600 }, null, {costMode:"COMPANY_PRICE"}
    ),
    { unitPricing: 0, source: 'product_standard_price',purchasePrice:700,grossProfitUpliftAmount:0,isCompanyPriced:true }
  );
  assert.equal(resolveUnitProductPricing({cost_price:800},{},null,{costMode:'COMPANY_PRICE'}).source,'missing_company_price');
  assert.equal(resolveUnitProductPricing({cost_price:800},{},null,{costMode:'PURCHASE_PRICE'}).unitPricing,800);
});

test('特价SN商品毛利使用SN特价替代产品定价', () => {
  assert.deepEqual(
    resolveUnitProductPricing(
      { standard_price: 950, cost_price: 800 },
      { specialPrice: 799 }, null, {costMode:"COMPANY_PRICE"}
    ),
    { unitPricing: 799, source: 'sn_special_price',purchasePrice:800,grossProfitUpliftAmount:0,isCompanyPriced:true }
  );
});

test('非服务商毛利成本按本次采购价', () => {
  assert.deepEqual(
    resolveUnitProductPricing(
      { standard_price: 5000, cost_price: 4500 },
      { original_inventory_cost: 4500 },
      { supplier_id: 'SUP_1', is_service_provider: 0, gross_profit_uplift_amount: 200 }
    ),
    {
      unitPricing: 4500,
      source: 'purchase_price',
      purchasePrice: 4500,
      isCompanyPriced: false, grossProfitUpliftAmount: 200
    }
  );
});

test('用户应收保留国补和教育补贴，只扣除普通折扣', () => {
  assert.equal(calculateOrderReceivable({
    total_amount: 1500,
    discount_amount: 100,
    national_subsidy: 300,
    education_subsidy: 200
  }), 1400);
});

test('商品运费只匹配订单门店对应的调拨目的门店', () => {
  assert.equal(isFreightRecordApplicableToOrder({
    orderStoreId: 'STORE_TIANFU',
    orderCreatedAt: '2026-08-29T10:00:00+08:00',
    sourceType: 'transfer',
    storeId: 'STORE_LONGQUAN',
    toStoreId: 'STORE_LONGQUAN',
    sourceCreatedAt: '2026-08-27T10:00:00+08:00'
  }), false);
  assert.equal(isFreightRecordApplicableToOrder({
    orderStoreId: 'STORE_LONGQUAN',
    orderCreatedAt: '2026-08-29T10:00:00+08:00',
    sourceType: 'transfer',
    storeId: 'STORE_LONGQUAN',
    toStoreId: 'STORE_LONGQUAN',
    sourceCreatedAt: '2026-08-27T10:00:00+08:00'
  }), true);
});

test('商品运费不使用订单生成之后的运费记录', () => {
  assert.equal(isFreightRecordApplicableToOrder({
    orderStoreId: 'STORE_1',
    orderCreatedAt: '2026-08-29T10:00:00+08:00',
    sourceType: 'purchase',
    storeId: 'STORE_1',
    sourceCreatedAt: '2026-08-29T09:00:00+08:00',
    sourceUpdatedAt: '2026-08-29T10:00:01+08:00'
  }), false);
});

test('运费独立于补录净额并单独扣减毛利', () => {
  const result = calculateGrossProfitValues({
    receivableAmount: 1000,
    productPricingDetails: [{ pricingAmount: 800 }],
    supplementDetails: [{ itemName: '人工补录', amount: 10, amountType: 'increase' }],
    freightCostDetails: [{ itemName: '调拨运费', amount: 19.75, amountType: 'decrease' }]
  });

  assert.equal(result.supplementAmount, 10);
  assert.equal(result.freightCostAmount, 19.75);
  assert.equal(result.grossProfitAmount, 190.25);
});

test('毛利快照响应完整保留手续费、增值税、补录和运费明细', () => {
  const result = snapshotToResponse({
    gross_profit_id: 'GP-1',
    order_id: 'ORDER-1',
    order_no: 'SO-1',
    formula_version: 'v2',
    receivable_amount: 1200,
    product_pricing_amount: 900,
    payment_fee_amount: 6,
    invoice_amount: 1000,
    vat_taxable_amount: 100,
    vat_amount: 13,
    supplement_amount: 10,
    freight_cost_amount: 20,
    gross_profit_amount: 271,
    payment_fee_details: [{ method: '微信', amount: 1200, taxRate: 0.5, fee: 6 }],
    product_pricing_details: [{ itemId: 'ITEM-1', pricingAmount: 900 }],
    supplement_details: [
      { source: 'manual', itemName: '补录奖励', amount: 10, amountType: 'increase' },
      { source: 'freight_cost', sourceNo: 'FREIGHT-1', amount: 20, amountType: 'decrease' }
    ]
  });

  assert.equal(result.paymentFeeAmount, 6);
  assert.equal(result.vatAmount, 13);
  assert.equal(result.supplementAmount, 10);
  assert.equal(result.freightCostAmount, 20);
  assert.equal(result.paymentDetails.length, 1);
  assert.equal(result.supplementDetails.length, 1);
  assert.equal(result.freightCostDetails.length, 1);
  assert.match(result.formula, /支付手续费/);
  assert.match(result.formula, /运费/);
});

test('采购运费只匹配采购归属门店', () => {
  assert.equal(isFreightRecordApplicableToOrder({
    orderStoreId: 'STORE_1',
    sourceType: 'purchase',
    storeId: 'STORE_2'
  }), false);
  assert.equal(isFreightRecordApplicableToOrder({
    orderStoreId: 'STORE_1',
    sourceType: 'purchase',
    storeId: 'STORE_1'
  }), true);
});

test('历史档位公式下采购价电脑基础毛利超过500元时扣除冻结额度200元', () => {
  const result = calculateGrossProfitValues({
    receivableAmount: 1000,
    productPricingDetails: [{
      productName: '笔记本电脑',
      quantity: 1,
      unitPricing: 400,
      pricingAmount: 400,
      isServiceProvider: false, isCompanyPriced:false, grossProfitUpliftAmount:200,
      externalAdjustmentEligible: true
    }],
    externalAdjustmentEligible: true
  });
  assert.equal(result.grossProfitBeforeExternalAdjustment, 600);
  assert.equal(result.externalAdjustmentFee, 200);
  assert.equal(result.grossProfitAmount, 400);
});

test('纯配件或维修商品即使基础毛利超过500元也不扣外调费', () => {
  const accessory = calculateGrossProfitValues({
    receivableAmount: 1000,
    productPricingDetails: [{ productName: '电脑鼠标配件', quantity: 1, pricingAmount: 400 }],
    externalAdjustmentEligible: false
  });
  const repair = calculateGrossProfitValues({
    receivableAmount: 1000,
    productPricingDetails: [{ productName: '手机维修服务', quantity: 1, pricingAmount: 400 }],
    externalAdjustmentEligible: false
  });
  assert.equal(accessory.externalAdjustmentFee, 0);
  assert.equal(accessory.grossProfitAmount, 600);
  assert.equal(repair.externalAdjustmentFee, 0);
  assert.equal(repair.grossProfitAmount, 600);
});

test('外调费仅限笔记本、台机及一体机', () => {
  assert.equal(isExternalAdjustmentEligibleProduct({ productName: '笔记本电脑', isServiceProvider: false }), true);
  assert.equal(isExternalAdjustmentEligibleProduct({ productName: '手机', isServiceProvider: false }), false);
  assert.equal(isExternalAdjustmentEligibleProduct({ productName: '平板', isServiceProvider: false }), false);
  assert.equal(isExternalAdjustmentEligibleProduct({ productName: '笔记本电脑', isServiceProvider: true }), false);
  assert.equal(isExternalAdjustmentEligibleProduct({ productName: '电脑配件', isServiceProvider: false }), false);
  assert.equal(isExternalAdjustmentEligibleProduct({ productName: '电脑维修', isServiceProvider: false }), false);
});

test('国补POS客户实收到账金额扣除0.6%税', () => {
  assert.equal(calculateNationalSubsidyCustomerReceiptAmount({
    nationalAmount: 10000,
    subsidyAmount: 3000,
    nationalSubsidyAmount: 3000
  }), 6958);
});

test('国补POS客户实收到账金额按两位小数保留', () => {
  assert.equal(calculateNationalSubsidyCustomerReceiptAmount({
    nationalAmount: 5000,
    subsidyAmount: 1200,
    nationalSubsidyAmount: 1000
  }), 3776);
});

test('归档毛利按快照金额展示实际扣除的外调费', () => {
  const snapshot = {
    snapshot_status: 'final',
    formula_version: 'ORDER_GP_V11_PRODUCT_COST_MODE',
    receivable_amount: 15150,
    product_pricing_amount: 14120,
    payment_fee_amount: 87.42,
    vat_amount: 15.60,
    supplement_amount: -475,
    freight_cost_amount: 19,
    product_pricing_details: [{ isCompanyPriced: false, grossProfitUpliftAmount: 200 }],
    gross_profit_amount: 432.98
  };
  assert.equal(snapshotToResponse(snapshot).externalAdjustmentFee, 0);
  assert.equal(snapshotToResponse({ ...snapshot, gross_profit_amount: 332.98 }).externalAdjustmentFee, 100);
});

test('逐元五五分在300元起扣并按外调额度封顶', () => {
  const { EXTERNAL_SHARE_FORMULA_VERSION } = require('../src/modules/sales/grossProfit');
  const calculate = (profit, allowance = 200, companyPriced = false) => calculateGrossProfitValues({
    formulaVersion: EXTERNAL_SHARE_FORMULA_VERSION,
    receivableAmount: profit,
    productPricingDetails: [{ quantity: 1, unitPricing: 0, pricingAmount: 0,
      isCompanyPriced: companyPriced, grossProfitUpliftAmount: allowance, externalAdjustmentEligible: true }]
  });
  for (const [profit, fee] of [[299.99, 0], [300, 0], [300.01, 0.01], [500, 100],
    [500.01, 100.01], [544.2, 122.1], [699.99, 200], [700, 200], [900, 200]]) {
    assert.equal(calculate(profit).externalAdjustmentFee, fee);
  }
  assert.equal(calculate(500, 80).externalAdjustmentFee, 80);
  assert.equal(calculate(544.2, 200, true).externalAdjustmentFee, 0);
  assert.equal(calculate(544.2).grossProfitAmount, 422.1);
  let last = 0;
  for (let cents = 30000; cents <= 70001; cents++) {
    const current = calculate(cents / 100).grossProfitAmount;
    assert.ok(current >= last);
    last = current;
  }
});

test('选件、配件及售后的冻结免外调标记优先于采购上浮额度', () => {
  const GP = require('../src/modules/sales/grossProfit');
  const categoryById = new Map([
    ['root', { category_id: 'root', name: '选件' }],
    ['memory', { category_id: 'memory', name: '内存', parent_id: 'root' }],
    ['afterSales', { category_id: 'afterSales', name: '售后' }],
    ['repair', { category_id: 'repair', name: '维修', parent_id: 'afterSales' }]
  ]);
  assert.equal(GP.isExternalFeeExemptProduct({ category_id: 'memory' }, categoryById), true);
  assert.equal(GP.isExternalFeeExemptProduct({ category: '电脑配件' }), true);
  assert.equal(GP.isExternalFeeExemptProduct({ category_id: 'repair' }, categoryById), true);
  assert.equal(GP.isExternalFeeExemptProduct({ category: '售后/服务/维修' }), true);
  assert.equal(GP.isExternalFeeExemptProduct({ category: '笔记本' }), false);
  const base = { quantity: 1, unitPricing: 0, pricingAmount: 0,
    isCompanyPriced: false, grossProfitUpliftAmount: 200, externalAdjustmentEligible: true };
  const option = { ...base, externalAdjustmentExempt: true };
  const calculate = lines => GP.calculateGrossProfitValues({
    receivableAmount: 1500, formulaVersion: GP.EXTERNAL_SHARE_FORMULA_VERSION, productPricingDetails: lines
  }).externalAdjustmentFee;
  assert.equal(calculate([option]), 0);
  assert.equal(calculate([base, option]), 200);
  assert.equal(calculate([base, base]), 400);
});

test('外调费按当前目录冻结，混合订单不累计手机平板额度，旧快照保留',()=>{
  const G=require('../src/modules/sales/grossProfit');
  const line=category=>({category,quantity:1,pricingAmount:0,isCompanyPriced:false,grossProfitUpliftAmount:200,
    externalAdjustmentExempt:G.isExternalFeeExemptProduct({category})});
  const fee=productPricingDetails=>G.calculateGrossProfitValues({receivableAmount:2000,formulaVersion:G.EXTERNAL_SHARE_FORMULA_VERSION,productPricingDetails}).externalAdjustmentFee;
  const exempt=['手机/荣耀','平板/联想','平板电脑','选件/笔记本内存条','台机/显示器','售后/笔记本','其他',''].map(line);
  assert.equal(fee(exempt),0);
  for(const name of ['笔记本/联想','台机','台式机','商用台机','一体机']) assert.equal(fee([...exempt,line(name)]),200);
  assert.equal(fee([{...line('手机'),externalAdjustmentExempt:false}]),200);
  const tree=new Map([['1',{category_id:'1',name:'平板'}],['2',{category_id:'2',parent_id:'1',name:'小新'}]]);
  assert.equal(G.isExternalFeeExemptProduct({category_id:'2',category:'笔记本'},tree),true);
});
