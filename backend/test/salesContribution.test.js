const test=require('node:test');
const assert=require('node:assert/strict');
const C=require('../src/modules/report/salesContribution');
const S=require('../src/modules/report/productCostSupplement');
const E=require('../src/modules/sales/stockEvidence');
const layer={basisId:'A',revision:1,quantity:1,invoiceType:'专票13%',unitCost:46.71,valuation:'moving_average',
  estimated:true,estimateSource:'inventory_foundation'};
const line={itemId:2,productId:'p',quantity:1,product_unit_price:90,product_price_source:'inventory_foundation',
  cost_source:'missing_sale_cost',cost_status:'pending'};
function issue(l) {
  const tx={};
  E.remember(tx,{item_id:2,product_id:'p'},[l]);
  return E.apply({itemId:2,productId:'p',quantity:1,unitPricing:90,pricingAmount:90,isCompanyPriced:true,
    purchasePrice:99,purchasePriceKnown:true},tx);
}
test('销售保留票种和估价，正式结算继续待确认',()=>{
  const detail=issue(layer);
  assert.equal(detail.purchaseTaxBasis.invoiceType,'专票13%');
  assert.equal(detail.purchaseTaxBasis.estimatedPurchaseAmount,46.71);
  assert.equal(detail.purchasePriceKnown,false);
  assert.equal(detail.purchaseTaxBasis.status,'pending');
  const item=require('../src/modules/report/productSettlement')._test.buildProductSettlementItem({
    item:{item_id:2,product_id:'p',quantity:1},product:{need_sn:0},productPricingDetail:detail});
  assert.equal(item.cost_status,'pending');
  assert.equal(C.estimateLine(line,[layer],new Map()),4329);
  assert.equal(C.estimateLine({...line,quantity:-1},[layer],new Map()),-4329);
});
test('零值保留，缺价不补零，票种独立',()=>{
  const zero=issue({...layer,unitCost:0,invoiceType:'收据'});
  assert.equal(zero.purchaseTaxBasis.estimatedPurchaseAmount,0);
  assert.equal(zero.purchaseTaxBasis.invoiceType,'收据');
  const unknown=issue({...layer,unitCost:null});
  assert.equal(unknown.purchaseTaxBasis.invoiceType,'专票13%');
  assert.equal(unknown.purchaseTaxBasis.estimatedPurchaseAmount,null);
});
test('旧快照估价只取原商品原版本，不能跨版本替代',()=>{
  const b={productId:'p',revision:1,costEstimated:true,purchaseCost:46.71};
  const estimate=base=>C.estimateLine(line,[{...layer,unitCost:null}],new Map([['A',base]]));
  assert.equal(estimate(b),4329);
  assert.equal(estimate({...b,revision:2}),null);
  assert.equal(estimate({...b,productId:'q'}),null);
  assert.equal(estimate({...b,costEstimated:false}),null);
});
test('联动要求原版本、整行、同档案，拒绝混批及快照缺失',()=>{
  const details=[issue(layer)], b={basis_id:'A',revision:1};
  assert.ok(S.matchesBasis(details,2,1,b));
  assert.ok(!S.matchesBasis(details,2,2,b));
  assert.ok(!S.matchesBasis(details,2,1,{...b,revision:2}));
  assert.ok(!S.matchesBasis([],2,1,b));
  details[0].purchaseTaxBasis.layers.push({...layer,basisId:'B'});
  assert.ok(!S.matchesBasis(details,2,2,b));
});
test('已核算、待核算、估算独立，负值和零均有效',()=>{
  const events=[{eventKey:'a',productGrossProfit:0},{eventKey:'b',productGrossProfit:null},{eventKey:'c'}];
  const estimate=new Map([['b',-123]]);
  assert.deepEqual(C.summarize(events,new Map([['a',[{amount:0}]]]),estimate),
    {pricing:0,pricingPendingCount:2,pricingEstimatedCount:1,pricingEstimated:-1.23});
  assert.equal(C.summarize(events,new Map(),estimate).pricing,null);
});
test('确认后在同一事务联动原结算与退货，锁期不重算，审计保留原销售',async t=>{
  const M=require('../src/models');
  const tx={LOCK:{UPDATE:'UPDATE'}};
  const user={roles:['finance'],accessibleDistributorIds:['D'],accessibleStoreIds:['S']};
  const before={basis_id:'A',revision:1,product_id:'p'};
  const after={...before,revision:2,purchase_cost:'45.00',invoice_type:'收据',reason:'核实入库'};
  const details=[issue(layer)];
  const snapshot=JSON.stringify(details);
  const logs=[];
  const model=data=>({...data,async update(values,opts){assert.equal(opts.transaction,tx);Object.assign(this,values);}});
  const sale=model({status:'cost_pending',store_id:'S',settlement_id:'H',source_order_id:'O'});
  const item=model({ ...line,product_id:'p',settlement_item_id:'I',source_order_item_id:2,
    purchase_unit_cost:0,product_unit_price:90 });
  const adj=model({status:'cost_pending',adjustment_id:'R'});
  const ret=model({source_order_item_id:2,quantity:-1,adjustment_id:'R',cost_status:'pending',purchase_unit_cost:0});
  const order={order_status:'archived',period_guard:'locked'};
  const stub=(obj,key,val)=>t.mock.method(obj,key,async()=>val);
  stub(M.sequelize,'query',[{sid:'H',iid:'I',itemId:2,qty:1,details}]);
  stub(M.ProductSettlementOrder,'findByPk',sale);
  stub(M.Store,'findByPk',{distributor_id:'D'});
  stub(M.Order,'findByPk',order);
  stub(M.ProductSettlementItem,'findAll',[item]);
  stub(M.OrderGrossProfit,'findOne',{product_pricing_details:details});
  stub(M.ProductSettlementAdjustment,'findAll',[adj]);
  stub(M.ProductSettlementAdjustmentItem,'findAll',[ret]);
  t.mock.method(M.BusinessActionLog,'create',async (data,opts)=>{assert.equal(opts.transaction,tx);logs.push(data);});
  assert.equal((await S.onConfirmation(before,after,user,tx)).skipped.length,1);
  assert.equal(logs.length,0);
  order.period_guard='open';
  assert.deepEqual((await S.onConfirmation(before,after,user,tx)).updated,['H']);
  assert.equal(sale.status,'posted');
  assert.equal(sale.gross_profit_amount,45);
  assert.equal(adj.gross_profit_amount,-45);
  assert.equal(ret.cost_method,'manual_sold_cost_untaxed');
  assert.equal(JSON.stringify(details),snapshot);
  assert.equal(JSON.parse(logs[0].detail_json).basisId,'A');
  assert.equal((await S.onConfirmation(before,after,user,tx)).updated.length,0);
  assert.equal(logs.length,1);
});
test('移动均价不可用时锁定原档案版本，销售保留估算和票种',async t=>{
  const M=require('../src/models');
  const avg=require('../src/modules/inventory/movingAverage');
  const tx={LOCK:{UPDATE:'UPDATE'}};
  t.mock.method(avg,'project',async()=>null);
  t.mock.method(M.InventoryFoundationRef,'findByPk',async()=>({basis_id:'A',store_id:'S'}));
  t.mock.method(M.InventoryFoundation,'findByPk',async()=>({basis_id:'A',product_id:'p',purchase_cost:'46.71',
    revision:1,status:'confirmed',invoice_type:'专票13%',source_data:{costEstimated:true}}));
  const item={item_id:2,product_id:'p',quantity:1};
  const row={inventory_id:'inv',store_id:'S',product_id:'p',normal_qty:3};
  await E.capture([{item,inventoryAllocations:[{row,quantity:1}]}],tx);
  const result=E.apply({...line,isCompanyPriced:true,unitPricing:90,pricingAmount:90},tx);
  assert.equal(result.purchaseTaxBasis.estimatedPurchaseAmount,46.71);
  assert.equal(result.purchaseTaxBasis.invoiceType,'专票13%');
  assert.equal(result.purchaseTaxBasis.layers[0].revision,1);
  assert.equal(result.purchaseTaxBasis.layers[0].basisId,'A');
  assert.equal(E.frozenValue(tx,item),null);
});
