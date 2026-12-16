const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../src/models');
const E = require('../src/modules/sales/stockEvidence');
const L = require('../src/modules/inventory/foundationCostLayers');
const R = require('../src/modules/inventory/foundationMovement');
const sales = require('../src/modules/sales/controller')._test;
const financial = require('../src/modules/report/financialProfitController');
const settlement = require('../src/modules/report/productSettlement')._test;
const tx = () => ({LOCK:{UPDATE:'UPDATE'}});
const layer = (quantity,unitCost,invoiceType='收据')=>({quantity,unitCost,invoiceType});
const mixed = [layer(2,10),layer(1,11.3,'专票13%')];
const item = {item_id:1,product_id:'P',quantity:3,pn_code:'A'};
const line = {itemId:1,productId:'P',quantity:3,isCompanyPriced:true,unitPricing:15,pricingAmount:45,
  costModeSnapshot:'COMPANY_PRICE',purchasePrice:99,purchasePriceKnown:true};
function plan(layers=mixed,changes={}) {
  const t=tx();
  E.remember(t,item,layers);
  return E.apply({...line,...changes},t);
}
function stock(t,layers,rows) {
  t.mock.method(M.Inventory,'findAll',async()=>rows);
  t.mock.method(M.InventoryFoundationRef,'findByPk',async key=>({basis_id:key,store_id:'S'}));
  t.mock.method(M.InventoryFoundation,'findByPk',async id=>({basis_id:id,product_id:'P',revision:1,status:'pending',
    source_data:{costLayers:layers[id.split(':')[1]]}}));
}
function row(id,n) {
  return {inventory_id:id,store_id:'S',product_id:'P',location_id:id,normal_qty:n,pending_qty:0,
    async update(vals,opts){Object.assign(this,vals);this.opts=opts;}};
}
function setup(t,items,rows,layers) {
  stock(t,layers,rows);
  t.mock.method(M.OrderItem,'findAll',async()=>items);
  t.mock.method(M.ProductPn,'findAll',async()=>[{pn_code:'A',product_id:'P'}]);
  t.mock.method(M.Product,'findAll',async()=>[{product_id:'P',need_sn:0}]);
  t.mock.method(M.Location,'findAll',async()=>rows.map(r=>({location_id:r.location_id})));
}
test('同成本同票种的两笔采购及批量入库分别保留来源',()=>{
  const receipt={unitCost:10,invoiceType:'收据',purchaseId:'a',receiptItemId:1};
  const a=L.changeLayers(null,0,1,receipt);
  const b=L.changeLayers({source:{costLayers:a}},1,2,{...receipt,receiptItemId:2});
  const c=L.changeLayers({source:{costLayers:b}},2,3,{unitCost:10,invoiceType:'收据',applicationItemId:1});
  assert.deepEqual(c.map(l=>l.origin),['purchase:a:1','purchase:a:2','batch:1']);
});
test('同商品两行跨仓位扣减，预检与扣货批次相同且不重复',async t=>{
  const rows=[row('A',2),row('B',1)],tr=tx(),order={order_id:'O',store_id:'S'};
  setup(t,[{...item,quantity:1},{...item,item_id:2,quantity:2}],rows,{A:mixed.slice(0,1),B:mixed.slice(1)});
  await sales.validateAndDeductInventoryForArchive(order,tr,{deduct:false});
  const before=E.apply({...line,itemId:2,quantity:2},tr);
  assert.equal(before.purchaseTaxBasis.purchaseAmount,21.3);
  await sales.validateAndDeductInventoryForArchive(order,tr);
  assert.deepEqual(E.apply({...line,itemId:2,quantity:2},tr),before);
  assert.deepEqual(rows.map(r=>r.normal_qty),[0,0]);
  assert.equal(E.apply({...line,quantity:1},tr).purchaseTaxBasis.invoiceType,'收据');
});
test('同款合计不足不扣库存',async t=>{
  const r=row('A',3);
  setup(t,[item,{...item,item_id:2}],[r],{A:mixed});
  await assert.rejects(sales.validateAndDeductInventoryForArchive({order_id:'O',store_id:'S'},tx()),/库存不足/);
  assert.equal(r.normal_qty,3);
});
test('混合票种只按专票部分暂估进项，财务及商品结算保留精确行金额',()=>{
  const l=plan();
  assert.equal(l.pricingAmount,45);
  assert.equal(l.purchaseTaxBasis.deductibleAmount,11.3);
  const f=financial.calculateOrder([{itemId:1,quantity:3,totalAmount:45,subtotal:45,invoiceStatus:'不开票',frozenPricingDetails:[l]}]);
  assert.equal(f.grossCost,31.3);
  assert.equal(f.deductibleInputVat,1.3);
  assert.match(f.pendingCostReason,/待核对实际采购发票/);
  assert.equal(settlement.buildProductSettlementItem({item,productPricingDetail:l}).purchase_cost_amount,31.3);
});
test('纯收据无需按商品默认税率计进项',()=>{
  const l=plan([layer(3,10)]);
  const f=financial.calculateOrder([{itemId:1,quantity:3,totalAmount:45,subtotal:45,invoiceStatus:'不开票',frozenPricingDetails:[l]}]);
  assert.equal(f.deductibleInputVat,0);
  assert.equal(f.status,'confirmed');
});
test('采购价模式按分累计，混合批次不按均价乘回',()=>{
  const l=plan(mixed,{isCompanyPriced:false,costModeSnapshot:'PURCHASE_PRICE'});
  assert.equal(l.pricingAmount,31.3);
  assert.equal(l.purchasePrice,10.43);
});
test('数量不符、缺票、估算成本、负金额和无效混合抵扣均不能生成确切成本',()=>{
  for(const layers of [[layer(1,10)],[layer(3,10,null)],[{...layer(3,10),estimated:true}],[layer(3,-1)],[layer(3,2,'混合票税')]])
    assert.equal(E.summarize(layers,3),null);
  assert.equal(plan([layer(3,10,null)]).purchaseTaxBasis.status,'pending');
});
test('历史补录票种与估算成本分别保留',()=>{
  const l=plan([{...layer(3,12),estimated:true}]);
  assert.equal(l.purchasePrice,99);
  assert.equal(l.purchaseTaxBasis.invoiceType,'收据');
  assert.equal(l.purchaseTaxBasis.costEstimated,true);
});
test('不覆盖人工核实、SN、不同商品与其他事务',()=>{
  for (const changes of [{snCode:'sn'},{productId:'other'},{inventoryFoundation:{basisId:'A',manuallyUpdated:true}}])
    assert.equal(plan(mixed,changes).purchasePrice,99);
  assert.equal(E.apply(line,tx()),line);
});
test('预占按行标识，释放时保留其他订单',async t=>{
  const r=row('A',3),tr=tx();
  const layers={A:mixed};
  setup(t,[item],[r],layers);
  await sales.reserveInventoryForOrder({store_id:'S',order_id:'O'},tr);
  assert.equal(r.pending_qty,3);
  const other={...layer(1,100),reservationItemId:5};
  layers.A=[other,...r.opts.foundationReceipt.costLayers];r.pending_qty++;
  const tr2=tx();
  await E.settleReservation(item,'S',tr2,false,true);
  assert.equal(E.apply(line,tr2).purchaseTaxBasis.purchaseAmount,31.3);
  assert.equal(r.pending_qty,4);
  await E.settleReservation(item,'S',tr2,true);
  assert.deepEqual(r.opts.remainingPendingLayers,[other]);
  assert.equal(r.pending_qty,1);
  assert.equal(r.normal_qty,3);
});
test('转仓只取实际离库层，完整退货复用原销售，混批部分退回待核实',async t=>{
  stock(t,{A:mixed},[row('A',3)]);
  const receipt=await R.inventoryReceipt('P','S','normal_qty','A',tx(),2);
  assert.equal(receipt.invoiceType,'收据');
  assert.equal(receipt.unitCost,10);
  t.mock.method(M.SalesReturnRequest,'findOne',async()=>({return_id:1,order_id:2}));
  let qty=3;
  t.mock.method(M.SalesReturnRequestItem,'findAll',async()=>[{quantity:qty,order_item_id:1}]);
  t.mock.method(M.OrderItem,'findByPk',async()=>({...item,order_id:2}));
  t.mock.method(M.OrderGrossProfit,'findOne',async()=>({product_pricing_details:[plan()]}));
  assert.deepEqual((await R.returnReceipt({},item,tx())).costLayers,mixed);
  qty=1;
  assert.equal((await R.returnReceipt({},{...item,quantity:1},tx())).invoiceType,null);
});
test('调拨按原单锁定的层接收，不读调出店最新价格',async t=>{
  t.mock.method(M.Transfer,'findOne',async()=>({transfer_id:'T'}));
  t.mock.method(M.TransferItem,'findAll',async()=>[{item_id:7,quantity:3}]);
  t.mock.method(M.InventoryFoundationRef,'findByPk',async key=>{
    assert.equal(key,'transfer_item:7');return {basis_id:'B'};
  });
  t.mock.method(M.InventoryFoundation,'findByPk',async()=>({basis_id:'B',product_id:'P',status:'confirmed',
    invoice_type:'混合票税',purchase_cost:10.43,source_data:{movement:{costLayers:mixed}}}));
  const received=await R.transferReceipt({source_no:'TR'},item,tx());
  const layers=L.changeLayers(null,0,3,received);
  assert.deepEqual(layers,mixed);
  assert.equal(plan(layers).purchaseTaxBasis.purchaseAmount,31.3);
  assert.equal((await R.transferReceipt({source_no:'TR'},{...item,quantity:1},tx())).invoiceType,null);
});
test('扣完库存的明细数量归零，历史分类临时依据不跨期传递',()=>{
  assert.deepEqual(L.movementBalance({normal_qty:3,regular_qty:2,second_qty:1},'normal_qty',0),
    {normal_qty:0,regular_qty:0,second_qty:0});
  for (const source of [{taxScope:'2026-10',costLayers:mixed},{costLayers:[layer(1,3)]}])
    assert.equal(L.remainingLayers({status:'confirmed',invoiceType:'收据',source},3)[0].invoiceType,null);
});
test('缺档案不回退当前商品成本，财务与商品结算均待核算',()=>{
  const l=plan([layer(3,null,null)]);
  const f=financial.calculateOrder([{itemId:1,quantity:3,totalAmount:45,subtotal:45,invoiceStatus:'不开票',
    purchaseUnitCost:12,originalInventoryCost:12,frozenPricingDetails:[l]}]);
  assert.equal(f.status,'cost_pending');
  assert.match(f.pendingCostReason,/档案/);
  assert.equal(settlement.buildProductSettlementItem({item,productPrice:{cost_price:12},productPricingDetail:l}).cost_status,'pending');
});
test('归档复算不读取今天的库存覆盖销售日批次',async t=>{
  t.mock.method(M.InventoryFoundationRef,'findAll',async()=>[]);
  const l=plan();
  const [synced]=await require('../src/modules/inventory/foundation').syncStoredSalesTaxBasis({},[l],tx());
  assert.deepEqual(synced.purchaseTaxBasis,l.purchaseTaxBasis);
});
test('预占确认只消耗指定订单，保留另一个订单的批次',async t=>{
  const r=row('A',0),tr=tx();r.pending_qty=4;
  const other={...layer(1,80),reservationItemId:8};
  stock(t,{A:[other,...mixed.map(l=>({...l,reservationItemId:1}))]},[r]);
  await E.settleReservation(item,'S',tr);
  assert.deepEqual(r.opts.remainingPendingLayers,[other]);
  assert.equal(r.normal_qty,0);
  assert.equal(E.apply(line,tr).purchaseTaxBasis.purchaseAmount,31.3);
});
test('销售预览读取有效销售仓批次，未到货不虚构来源',async t=>{
  const r=row('A',3),tr=tx();
  setup(t,[item],[r],{A:mixed});
  await require('../src/modules/sales/controller').salesStock.previewSaleStock({order_status:'未归档',store_id:'S'},
    [{...line,isNonSnProduct:true},{...line,itemId:2,isNonSnProduct:true}],tr);
  assert.equal(E.apply(line,tr).purchasePrice,10.43);
  assert.equal(E.hasPlan(tr,2),false);
  assert.equal(r.normal_qty,3);
});
