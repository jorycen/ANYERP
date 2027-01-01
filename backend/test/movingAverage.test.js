const test=require('node:test');
const assert=require('node:assert/strict');
const A=require('../src/modules/inventory/movingAverage');
const E=require('../src/modules/sales/stockEvidence');
const L=require('../src/modules/inventory/foundationCostLayers');
const M=require('../src/models');
const entry=(key,quantity,unitCost,extra={})=>({key,owner:'D',store:'A',product:'P',quantity,
  layers:[{quantity,unitCost,invoiceType:'收据',origin:key,...extra}]});
test('跨库位按门店商品加权，调入和原价退回重新加权',()=>{
 const pool=A.calculate([entry('1',5,99),entry('2',5,120)]);
 assert.equal(pool.unitCost,109.5);
 const sent=L.takeLayers(pool.projected.get('1'),2);
 assert.equal(sent[0].unitCost,109.5);
 const target=A.calculate([{...entry('3',2,0),layers:sent},entry('4',2,90)]);
 assert.equal(target.unitCost,99.75);
 assert.equal(A.calculate([entry('back',2,109.5),entry('remaining',3,120)]).unitCost,115.8);
 assert.equal(A.calculate([entry('a',2,0),entry('b',2,20)]).unitCost,10);
});
test('不合并异店或异主体，不用估价填缺失，服务和预占独立',()=>{
 for(const p of [{owner:'B'},{store:'B'},{product:'Q'},{quantity:2}])
   assert.equal(A.calculate([entry('a',1,10),{...entry('b',1,10),...p}]),null);
 for (const e of [entry('a',1,null),entry('a',1,245,{estimated:true}),entry('a',1,1,{reservationItemId:20})])
   assert.equal(A.calculate([e]),null);
 assert.equal(A.fields.includes('pending_qty'),false);
 assert.equal(A.physical({need_sn:0,name:'联想 服务 系统重装'}),false);
 assert.equal(A.physical({need_sn:1}),false);
});
test('加权后逐分守恒，采购价模式和结算读取同一出库金额',()=>{
 const p=A.calculate([entry('a',2,10),entry('b',1,10.01)]);
 const layers=[...p.projected.values()].flat(),t={};
 const line={itemId:5,productId:'P',quantity:3,isCompanyPriced:false,costModeSnapshot:'PURCHASE_PRICE'};
 E.remember(t,{item_id:5,product_id:'P'},layers);
 const frozen=E.apply(line,t);
 assert.equal(frozen.pricingAmount,30.01);
 const item=require('../src/modules/report/productSettlement')._test.buildProductSettlementItem({
   item:{item_id:5,quantity:3},product:{need_sn:0},productPricingDetail:frozen});
 assert.equal(item.purchase_cost_amount,30.01);
 assert.equal(item.gross_profit_amount,0);
 assert.equal(layers[0].originalUnitCost,10);
 assert.equal(E.frozenValue(t,{item_id:5,product_id:'P',quantity:3}).amount,30.01);
});
test('缺票不抹掉已知的实物移动均价',()=>{
 const t={},layers=A.calculate([entry('a',1,99,{invoiceType:null})]).projected.get('a');
 E.remember(t,{item_id:1,product_id:'P'},layers);
 const line=E.apply({itemId:1,productId:'P',quantity:1,isCompanyPriced:true,unitPricing:300},t);
 assert.equal(line.purchasePrice,99);
 assert.equal(line.purchaseTaxBasis.status,'pending');
 assert.equal(line.unitPricing,300);
});
test('存量与收货跨库位生成新成本档案并保留原档案', async t=>{
 const transaction={LOCK:{UPDATE:'UPDATE'}};
 const rows=['A','B'].map(inventory_id=>({inventory_id,normal_qty:5,product_id:'P',store_id:'S'}));
 const refs=rows.map(r=>({reference_key:A.keyOf(r.inventory_id,'normal_qty'),basis_id:r.inventory_id,store_id:'S'}));
 const bases=rows.map((r,i)=>({basis_id:r.inventory_id,status:'confirmed',product_id:'P',purchase_cost:i?120:99,
   invoice_type:'收据',source_data:{}}));
 const created=[];
 t.mock.method(M.Store,'findByPk',async()=>({distributor_id:'D'}));
 t.mock.method(M.Inventory,'findAll',async()=>rows);
 t.mock.method(M.InventoryFoundationRef,'findAll',async()=>refs);
 t.mock.method(M.InventoryFoundation,'findAll',async()=>bases);
 t.mock.method(M.InventoryFoundation,'create',async b=>created.push(b));
 t.mock.method(M.InventoryFoundationRef,'update',async()=>[1]);
 await A.rebalance(rows[0],transaction);
 assert.deepEqual(created.map(b=>b.purchase_cost),[109.5,109.5]);
 assert.deepEqual(bases.map(b=>b.purchase_cost),[99,120]);
 assert.deepEqual(created.map(b=>b.source_data.previousBasisId),['A','B']);
});

test('收货 6×99，出库 1，收货 5×120，余货均价 109.50，原销售仍按 99',async t=>{
  const transaction={LOCK:{UPDATE:'UPDATE'}};
  const intake=require('../src/modules/inventory/foundationIntake');
  intake.enable();
  const inventory=M.Inventory.build({inventory_id:'I',store_id:'S',product_id:'P',location_id:'L',normal_qty:6});
  let current,ref;
  const bases=new Map();
  t.mock.method(M.Store,'findByPk',async()=>({distributor_id:'D'}));
  t.mock.method(M.Product,'findByPk',async()=>({need_sn:0,name:'普通选件',gross_profit_cost_mode:'COMPANY_PRICE'}));
  t.mock.method(M.Location,'findByPk',async()=>({type:'normal_qty'}));
  t.mock.method(M.Location,'findAll',async()=>[{location_id:'L',type:'normal_qty'}]);
  t.mock.method(M.Inventory,'findAll',async()=>[current]);
  t.mock.method(M.InventoryFoundationRef,'findByPk',async()=>ref);
  t.mock.method(M.InventoryFoundationRef,'findAll',async()=>ref?[ref]:[]);
  t.mock.method(M.InventoryFoundationRef,'create',async r=>{ref={...r,async update(p){Object.assign(this,p)}}});
  t.mock.method(M.InventoryFoundationRef,'update',async p=>{Object.assign(ref,p);return [1]});
  t.mock.method(M.InventoryFoundation,'findByPk',async id=>bases.get(id));
  t.mock.method(M.InventoryFoundation,'findAll',async()=>[bases.get(ref.basis_id)]);
  t.mock.method(M.InventoryFoundation,'create',async r=>{bases.set(r.basis_id,r);return r});
  async function change(qty,cost) {
    const opts={transaction,foundationReceipt:cost==null?null:{productId:'P',unitCost:cost,invoiceType:'收据',purchaseId:'PR',receiptItemId:cost}};
    inventory.normal_qty=qty;
    await M.Inventory.runHooks('beforeSave',inventory,opts);
    current=inventory.toJSON();
    inventory.isNewRecord=false;
    inventory._previousDataValues={...current};
    await M.Inventory.runHooks('afterSave',inventory,opts);
    return bases.get(ref.basis_id);
  }
  assert.equal((await change(6,99)).purchase_cost,99);
  const item={item_id:1,product_id:'P',quantity:1};
  await E.capture([{item,inventoryAllocations:[{row:current,quantity:1}]}],transaction);
  assert.equal((await change(5)).purchase_cost,99);
  const updated=await change(10,120);
  assert.equal(updated.purchase_cost,109.5);
  assert.equal(E.frozenValue(transaction,item).unitCost,99);
  const line=E.apply({itemId:1,productId:'P',quantity:1,isCompanyPriced:true,unitPricing:300,pricingAmount:300},transaction);
  assert.equal(line.purchasePrice,99);
  assert.equal(line.unitPricing,300);
  const issued=require('../src/modules/report/productSettlement')._test.buildProductSettlementItem({item,product:{need_sn:0},productPricingDetail:line});
  assert.equal(issued.gross_profit_amount,201);
  const transfer=await require('../src/modules/inventory/foundationMovement').inventoryReceipt('P','S','normal_qty','L',transaction,2);
  assert.equal(transfer.unitCost,109.5);
});
