const test=require('node:test'),a=require('node:assert/strict');const GP=require('../src/modules/sales/grossProfit');
test('无关联基础资料时使用商品默认模式，供应商可选范围不能改写已冻结模式',()=>{
  const p={gross_profit_cost_mode:'COMPANY_PRICE'},supplier={purchase_cost_mode_allowed:'PURCHASE_PRICE'};
  a.equal(GP.resolveInventoryCostMode(p,{}, {},new Date(),supplier),'COMPANY_PRICE');
  a.equal(GP.resolveInventoryCostMode(p,{gross_profit_use_standard_price:1},{},new Date(),supplier),'COMPANY_PRICE');
  a.equal(GP.resolveInventoryCostMode(p,{}, {},new Date(),{purchase_cost_mode_allowed:'BOTH'}),'COMPANY_PRICE');
  a.equal(GP.resolveInventoryCostMode({}, {}, {},new Date(),supplier),null);
  a.equal(GP.resolveInventoryCostMode({gross_profit_cost_mode:'PURCHASE_PRICE'}),'PURCHASE_PRICE');
});
test('历史分档与新归档外调费均按冻结额度封顶，零额度不回退',()=>{
  for(const [amount,legacy,current] of [[799.99,0,0],[800,100,0],[1000,100,100],[1000.01,200,100.01],[1200,200,200]]) {
    const input={receivableAmount:amount,productPricingDetails:[{quantity:1,unitPricing:500,pricingAmount:500,purchasePrice:500,
      isCompanyPriced:false,externalAdjustmentEligible:true,grossProfitUpliftAmount:200,externalAdjustmentRuleVersion:'SUPPLIER_UPLIFT_V3'}],
      paymentDetails:[],supplementDetails:[],freightCostDetails:[],invoiceAmount:0,invoiceStatus:'不开票'};
    a.equal(GP.calculateGrossProfitValues(input).externalAdjustmentFee,legacy);
    a.equal(GP.calculateGrossProfitValues({...input,formulaVersion:GP.EXTERNAL_SHARE_FORMULA_VERSION}).externalAdjustmentFee,current);
  }
  a.equal(GP.resolveUnitProductPricing({}, {purchasePrice:9500},{gross_profit_uplift_amount:200},{costMode:'PURCHASE_PRICE',purchaseUpliftAmount:0}).grossProfitUpliftAmount,0);
});
