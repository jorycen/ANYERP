const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveZero, total } = require('../src/modules/report/zeroSettlement');
const { estimatedRebates } = require('../src/modules/report/productOverview');
const { calculateOrder } = require('../src/modules/report/financialProfitController');
const { _test } = require('../src/modules/report/productSettlement');
const line = { cost_status:'pending', purchase_unit_cost:'0.00', purchase_cost_amount:0, quantity:2,
  product_unit_price:10, product_price_source:'product_standard_price', cost_source:'product_price_cost_price' };

test('零成本销售、退货和补录提货价不改变原始快照', () => {
  assert.equal(total([resolveZero(line)]),20);
  assert.equal(total([resolveZero({...line,quantity:-1,product_pricing_amount:-10})]),-10);
  assert.equal(total([resolveZero({...line,cost_source:'manual_sold_cost',product_unit_price:0,product_price_source:'missing_purchase_price'})]),0);
  assert.equal(line.cost_status,'pending');
});
test('缺成本来源、缺公司定价或空值不伪造毛利', () => {
  for (const patch of [{cost_source:'missing_sale_cost'},{cost_source:'missing_sn_cost'},
    {product_price_source:'missing_company_price'},{purchase_unit_cost:null},{product_unit_price:null}])
    assert.equal(total([resolveZero({...line,...patch})]),null);
});
test('订单明确零值优先于后备价，进项税率与税额为零', () => {
  const item = _test.buildProductSettlementItem({item:{quantity:1,original_inventory_cost:0,sn_id:'s'},
    sn:{inbound_price:20}, productPricingDetail:{unitPricing:0,source:'product_standard_price'}});
  assert.equal(item.cost_status,'ready');
  assert.equal(item.purchase_unit_cost,0);
  for(const [cost,rate] of [[0,0.13],[20,0]]) {
    const result=calculateOrder([{quantity:1,subtotal:100,totalAmount:100,purchaseUnitCost:cost,
      purchaseCostStatus:'ready',inputTaxRate:rate,outputTaxRate:0}]);
    assert.equal(result.detailItems[0].inputRate,0);
    assert.equal(result.deductibleInputVat,0);
    assert.equal(result.outputVat,0);
  }
});
test('按产生额含已关联和部分关联，排除取消、冲销和其他资源', () => {
  const base = {resource_type:'EDU_SUBSIDY',amount:'12.30',status:'PENDING'};
  assert.deepEqual(estimatedRebates([base,{...base,status:'PARTIALLY_SETTLED',matched_amount:4},
    {...base,status:'SETTLED',matched_amount:12.3},{...base,status:'CANCELLED'},{...base,reversed_at:'2026-12-01'},
    {...base,resource_type:'MANUFACTURER_REBATE',amount:50},{...base,resource_type:'SALES_BONUS'}]),
    [{type:'education',amount:36.9},{type:'manufacturer',amount:50}]);
  assert.equal(estimatedRebates(null)[0].amount,null);
  assert.equal(estimatedRebates([])[0].amount,0);
});

test('未税人工补录优先于历史缺失批次，保留零元结算价和销项税', () => {
  const row = require('../src/modules/report/productCostSupplement').updatedItem(
    {product_price_source:'product_standard_price_fallback',product_unit_price:0,quantity:1},
    {unitCost:650},{unitPricing:650,source:'product_standard_price'});
  assert.equal(row.product_unit_price,0);
  assert.equal(row.gross_profit_amount,-650);
  const result=calculateOrder([{itemId:12,quantity:20,subtotal:113,totalAmount:113,purchaseUnitCost:2,
    purchaseCostStatus:'ready',purchaseCostSource:'manual_sold_cost',purchaseCostMethod:'manual_sold_cost_untaxed',
    inputTaxRate:0.13,outputTaxRate:0.13,frozenPricingDetails:JSON.stringify([{itemId:12,purchasePriceKnown:false,
      purchaseTaxBasis:{source:'sale_fifo',missingCost:true,status:'pending'}}])}]);
  assert.equal(result.grossCost,40);
  assert.equal(result.bookCost,40);
  assert.equal(result.deductibleInputVat,0);
  assert.equal(result.outputVat,13);
});
test('已退原单财务日期需最终快照与结算日期一致，佣金规则独立',()=>{
  const dates=require('../src/modules/report/commissionDates');
  assert.match(dates.financialSaleSql(),/f.CREATE_TIME=h.BUSINESS_DATE/);
  assert.match(dates.financialSaleSql(),/r.STATUS='completed'/);
  assert.doesNotMatch(dates.saleSql(),/ORD202609131424550009/);
});

test('混合退货只冲回可抵扣商品的进项税，未税行不接收尾差',()=>{
  const engine=require('../src/modules/report/financialProfitEngine');
  const original={detailItems:[{itemId:1,quantity:1,grossRevenue:113,grossCost:113,unitCost:113},
    {itemId:2,quantity:1,grossRevenue:650,grossCost:650,unitCost:650,noPurchaseInput:true}],
    deductibleInputVat:13,outputVat:0};
  const result=engine.returnEvent(original.detailItems.map(x=>({returnId:'R',returnDate:'2026-09-14',
    itemId:x.itemId,returnedQuantity:-1,returnedReceivable:-x.grossRevenue})),original,calculateOrder);
  assert.deepEqual(result.detailItems.map(x=>Number(x.estimatedInputVat)||0),[-13,0]);
});
