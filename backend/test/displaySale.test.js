const test=require('node:test');
const a=require('node:assert/strict');
const M=require('../src/models');
const D=require('../src/modules/purchase/displaySale');
const tx={LOCK:{UPDATE:'UPDATE'}};
const user={name:'店长',staffId:1};
const row=values=>({...values,async update(values,options){a.equal(options.transaction,tx); Object.assign(this,values);}});
function setup(t,types=['display_qty']) {
  t.mock.method(require('../src/modules/purchase/externalStock'),'snapshot',async(id,transaction)=>{
    a.equal(transaction,tx);a.ok(id);return [];
  });
  t.mock.method(M.sequelize,'query',async()=>{throw Error('Unexpected database access');});
  t.mock.method(require('../src/modules/inventory/serializedInventoryBalance'),'syncSerializedInventoryBalance',async options=>a.equal(options.transaction,tx));
  const order=row({order_id:'O',order_no:'ORD',store_id:'S',order_status:'未归档'});
  const sns=types.map((type,i)=>row({sn_id:'ID'+i,sn_code:'SN'+i,inventory_type:type,product_id:'P',pn_code:'PN',status:'in_stock'}));
  const items=sns.map((sn,i)=>row({...sn,item_id:i+1,quantity:1,sale_price:1000}));
  const requests=[], lines=[];
  const mock=(model,key,fn)=>t.mock.method(M[model],key,fn);
  mock('Order','findByPk',async()=>order);
  mock('OrderItem','findAll',async()=>items);
  mock('OrderItem','findOne',async({where})=>items.find(x=>x.sn_id===where.sn_id));
  mock('ProductSn','findAll',async()=>sns);
  mock('ProductSn','update',async(values,{where,transaction})=>{
    a.equal(transaction,tx);
    const match=sns.filter(sn=>where.sn_id[require('sequelize').Op.in].includes(sn.sn_id) && sn.status===where.status);
    match.forEach(sn=>Object.assign(sn,values)); return [match.length];
  });
  mock('Location','findOne',async({where})=>({location_id:where.type,name:'库位'}));
  mock('Product','findByPk',async()=>({need_sn:1,name:'电脑'}));
  mock('Store','findOne',async()=>({distributor_id:'D'}));
  mock('PurchaseRequestItem','findOne',async()=>null);
  mock('PurchaseRequest','create',async(v,opts)=>{a.equal(opts.transaction,tx);requests.push(row(v));});
  mock('PurchaseRequestItem','create',async v=>lines.push(row(v)));
  mock('BusinessActionLog','create',async()=>{});
  mock('Supplier','findOne',async()=>({name:'供货方'}));
  mock('InventoryFoundationRef','findByPk',async()=>({basis_id:'B'}));
  mock('InventoryFoundation','findByPk',async()=>({basis_id:'B',product_id:'P',sn_code:'SN0',purchase_cost:500}));
  t.mock.method(require('../src/modules/inventory/foundation'),'confirmTaxEvidence',async(b,tax)=>a.equal(tax.invoiceType,'收据'));
  return {order,sns,requests,lines};
}
test('普通仓和租赁仓不触发铺货采购',async t=>{
  const {order,requests}=setup(t,['normal_qty','rental_demo_qty']);
  a.equal(await D.start(order,user,tx),null);
  a.equal(requests.length,0);
});
test('混合单锁SN，驳回释放且不生成第二单',async t=>{
  const {order,sns,requests}=setup(t,['display_qty','normal_qty']);
  await D.start(order,user,tx);
  a.equal(requests.length,1);
  a.ok(sns.every(sn=>sn.status===D.HOLD));
  await a.rejects(D.start(order,user,tx),/占用/);
  order.order_status=D.WAIT;
  await D.release(requests[0],user,tx);
  a.equal(order.order_status,'未归档');
  a.ok(sns.every(sn=>sn.status==='in_stock'));
  await a.rejects(D.release(requests[0],user,tx),/状态/);
});
test('审批金额和供应商必填且精度受限',()=>{
  for (const unitPrice of [0,-1,'',undefined,'1.333','1e6',[123]]) a.throws(()=>D.approvalFields({supplierId:'S',unitPrice}));
  a.throws(()=>D.approvalFields({unitPrice:1}));
  a.equal(D.approvalFields({supplierId:'S',unitPrice:'500.01'}).price,500.01);
});
for (const count of [1,2]) test('逐台采购并在最后一台接回销售归档 '+count,async t=>{
  const {order,sns,requests,lines}=setup(t,Array(count).fill('display_qty'));
  const resume=t.mock.method(require('../src/modules/sales/controller'),'resumeDisplaySale',async()=> '已归档');
  await D.start(order,user,tx);
  order.order_status=D.WAIT;
  a.equal(requests.length,1);
  const request=Object.assign(requests[0],{items:[lines[0]],invoice_type:'收据'});
  a.equal(lines[0].source_sn_id,'ID0');
  a.equal(request.supplier_id,undefined);
  await D.prepare({request:{body:{displayPurchase:{supplierId:'SUP',unitPrice:'500'}}},state:{user}},request,tx);
  a.equal(request.actual_total,500);
  a.equal(request.supplier_id,'SUP');
  a.equal(lines[0].subtotal,500);
  await D.setStatus(['ID0'],D.HOLD,'in_stock',tx);
  Object.assign(sns[0],{inventory_type:'normal_qty',supplier_id:'SUP',inbound_price:500});
  const status=await D.complete(request,order,sns[0],user,tx);
  a.equal(status,count===1?'已归档':D.WAIT);
  a.equal(resume.mock.callCount(),count===1?1:0);
  if (count===2) {
    a.equal(lines[1].source_sn_id,'ID1');
    a.ok(sns.every(sn=>sn.status===D.HOLD));
  }
});

test('待采购SN仍计入占用，不可直接调拨',async()=>{
  a.equal(require('../src/modules/inventory/serializedInventoryBalance').getSerializedStockField(D.HOLD,'display_qty'),'pending_qty');
  await a.rejects(require('../src/utils/snEligibility').assertSnEligible({status:D.HOLD},{movement:true}),/等待铺货采购/);
});

test('原采购审批通过按实际单价生成一次未付应付，免二次入库，重复审批不重复挂账',async t=>{
  const {order,requests,lines,sns}=setup(t);
  await D.start(order,user,tx);
  order.order_status=D.WAIT;
  const request=requests[0], sn=sns[0];
  request.items=lines;
  lines[0].item_id=12;
  const mock=(model,key,fn)=>t.mock.method(M[model],key,fn);
  const transaction=Object.assign(tx,{commit:async()=>{},rollback:async()=>{}});
  mock('sequelize','transaction',async()=>transaction);
  for(const model of ['Inbound','InboundItem','InboundItemSn','Payable','FreightRecord','Product']) mock(model,'findOne',async()=>null);
  mock('PurchaseRequest','findByPk',async()=>request);
  mock('PurchaseRequestItem','findAll',async()=>lines);
  mock('Product','findAll',async()=>[{product_id:'P',need_sn:1}]);
  mock('Supplier','findByPk',async()=>({name:'供货方'}));
  mock('Store','findByPk',async()=>({distributor_id:'D'}));
  mock('ProductSn','findOne',async()=>sn);
  mock('SnLog','create',async()=>{});
  const payable=mock('Payable','create',async()=>{});
  const resume=t.mock.method(require('../src/modules/sales/controller'),'resumeDisplaySale',async()=> '已归档');
  M.Location.findOne.mock.mockImplementation(async({where})=>({location_id:where.location_id,type:where.location_id}));
  sn.location_id='display_qty'; sn.store_id='S';
  t.mock.method(require('../src/modules/approval/businessRuntime'),'advance',async()=>true);
  t.mock.method(require('../src/modules/inventory/controller'),'moveSnInventoryAggregate',async()=> 'normal_qty');
  const path=require.resolve('../src/modules/purchase/controller');
  delete require.cache[path];
  const {approveRequest}=require(path);
  const ctx={params:{requestId:request.request_id},state:{user:{...user,accessibleStoreIds:['S']}},
    throw:(code,message)=>{throw Error(message);},request:{body:{status:'approved',
      displayPurchase:{supplierId:'SUP',unitPrice:'500.00'},purchaseEdits:{paymentMethod:'COMPANY_CREDIT',invoiceType:'收据',quoteTaxMode:'UNTAXED',agreedTaxRate:null,
      items:[{itemId:12,grossProfitCostMode:'PURCHASE_PRICE'}]}}}};
  await approveRequest(ctx);
  await approveRequest(ctx);
  a.equal(payable.mock.callCount(),1);
  const [data,opts]=payable.mock.calls[0].arguments;
  a.equal(opts.transaction,tx);
  a.deepEqual([data.supplier_id,data.total_amount,data.status,data.request_id],['SUP',500,'unpaid',request.request_id]);
  a.equal(resume.mock.callCount(),1);
});
