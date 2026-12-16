const test=require('node:test');
const assert=require('node:assert/strict');
const M=require('../src/models');
const R=require('../src/modules/report/recoveryAllocation');
const E=require('../src/modules/report/financialProfitEngine');
const C=require('../src/modules/report/financialProfitControl');
const F=require('../src/modules/report/financialProfitController');
const user={roles:['finance'],accessibleStoreIds:['S'],accessibleDistributorIds:['D']};
const tx={LOCK:{UPDATE:'UPDATE'}};
function fixture(t) {
  const items=[1,2].map(id=>({inboundItemId:id,quantity:1,productId:'ram',productName:'内存',sourceProductId:'PC',
    orderItemId:8,needSn:true,snCode:'sn'+id,recoveryUnitCost:1100}));
  const row={receipt_id:'id',receipt_no:'REC',order_id:'O',order_no:'ORD',store_id:'S',distributor_id:'D',
    source_type:'SALES_COMPONENT_RECOVERY',status:'received',total_amount:2200,payload_json:JSON.stringify({items}),
    async update(values,options){assert.equal(options.transaction,tx);Object.assign(this,values)}};
  const sources=[{name:'电脑',itemId:8,productId:'PC',state:'已归档',storeId:'S',quantity:1,day:'2026-10-22',costStatus:'ready',cost:25000}];
  const components=items.map(p=>({id:p.inboundItemId,snId:p.snCode,snCode:p.snCode,productId:'ram',qty:1,cost:1100}));
  const actions=[];
  t.mock.method(M.sequelize,'query',async sql=>{
    if(sql.includes('p.PURCHASE_COST_AMOUNT cost'))return sources;
    if(sql.includes('d.RECEIVED_QUANTITY qty'))return components;
    if(sql.endsWith('FOR UPDATE'))return [];
    if(sql.includes('r.PAYLOAD_JSON data'))return components.map(c=>({sourceId:'O',receiptNo:'REC',data:row.payload_json,
      inboundItemId:c.id,snId:c.snId,productId:c.productId,received:'2026-10-29'}));
    throw Error('Unexpected SQL');
  });
  t.mock.method(M.NonPurchaseReceipt,'findAll',async()=>[row]);
  t.mock.method(M.NonPurchaseReceipt,'findOne',async()=>row);
  t.mock.method(M.Store,'findByPk',async()=>({distributor_id:'D'}));
  t.mock.method(M.BusinessActionLog,'create',async data=>actions.push(data));
  return {row,sources,components,actions,plan:()=>R.preview(row,sources,components,[row])};
}
test('自动分摊保留原采购进项，一根售出、一根在库，无重复成本',async t=>{
  const f=fixture(t);
  await R.automatic(f.row,user,tx);
  await R.automatic(f.row,user,tx);
  assert.equal(f.actions.length,1);
  const visible=require('../src/modules/inventory/nonPurchaseReceipt').publicReceipt({toJSON:()=>({...f.row})});
  assert.equal(JSON.parse(visible.payload_json).allocation,undefined);
  assert.equal(JSON.parse(visible.payload_json).items.length,2);
  const rows=[{itemId:8,quantity:1,purchaseUnitCost:25000,storeId:'S',purchaseCostSource:'frozen_purchase_cost'},
    {itemId:9,quantity:1,purchaseUnitCost:1100,stockProductId:'ram',stockSnId:'sn1',archiveTime:'2026-11-01',
      purchaseCostSource:'sales_component_recovery_value',storeId:'S'}];
  const before=F.calculateOrder([rows[0]]);
  await R.attach(rows,tx);
  const parent=F.calculateOrder([rows[0]]),child=F.calculateOrder([rows[1]]);
  assert.equal(parent.grossCost,22800);
  assert.equal(parent.deductibleInputVat,before.deductibleInputVat);
  assert.equal(child.grossCost,1100);
  assert.equal(child.deductibleInputVat,0);
  assert.equal(parent.grossCost+child.grossCost+1100,25000);
  assert.throws(()=>C.reviewAmounts(child,{inputVat:1,outputVat:0,inputTaxMode:'deductible',evidence:'凭据',reason:'确认'}),/重复登记/);
});
test('人工确认重查成本、权限和重复提交，不接受客户端改价',async t=>{
  const f=fixture(t);
  const body={receiptId:'id',storeId:'S',token:f.plan().token,reason:'已核对回收单',total:1};
  await assert.rejects(R.confirm(body,{...user,accessibleDistributorIds:['X']},tx),/无权/);
  await assert.rejects(R.confirm({...body,reason:''},user,tx),/依据/);
  f.sources[0].cost=24000;
  await assert.rejects(R.confirm(body,user,tx),/变化/);
  await R.confirm({...body,token:f.plan().token},user,tx);
  assert.equal(JSON.parse(f.row.payload_json).allocation.sources[0].after,21800);
  await assert.rejects(R.confirm(body,user,tx),/已确认/);
  assert.equal(f.actions.length,1);
});
test('历史未确认保留原成本并提示，避免跳过人工处理直接关账',async t=>{
  fixture(t);
  const rows=[{storeId:'S',itemId:8,quantity:1,purchaseUnitCost:25000,invoiceStatus:'不开票',
    frozenPricingDetails:[{itemId:8,purchaseTaxBasis:{status:'confirmed',invoiceType:'收据'}}]}];
  await R.attach(rows,tx);
  const event=F.calculateOrder(rows);
  assert.equal(event.grossCost,25000);
  assert.equal(event.needsRecovery,true);
  assert.notEqual(event.status,'confirmed');
  assert.throws(()=>C.reviewAmounts(event,{}),/先确认回收/);
});
test('已关账、已核税、退货、错配、超额均不可自动分摊',async t=>{
  const f=fixture(t);
  for(const patch of [{closed:1},{reviewed:1},{returned:1},{quantity:2},{cost:2000},{storeId:'X'},{productId:'X'}]){
    const orig=f.sources[0];f.sources[0]={...orig,...patch};
    assert.ok(f.plan().blocker);await R.automatic(f.row,user,tx);f.sources[0]=orig;
  }
  for(const patch of [{closed:1},{otherStore:1},{cost:10},{snCode:'X'},{returned:1}])
    assert.ok(R.preview(f.row,f.sources,[{...f.components[0],...patch},f.components[1]],[]).blocker);
  assert.equal(f.actions.length,0);
});
test('同月真实全退免重复核税，退款提醒保留',()=>{
  const {sale,refund,rows}=pair();
  E.reconcileReturn(sale,refund,rows);
  assert.equal(sale.taxStatus,'offset');assert.equal(refund.refundPending,true);
  assert.equal(E.summarize([sale,refund]).taxPendingCount,0);
  assert.equal(E.summarize([sale,refund]).confirmedInputVat,0);
  assert.throws(()=>C.reviewAmounts(refund,{}),/冲平/);
});
function pair(){
  const sale={storeId:'S',businessDate:'2026-10-20',status:'estimated',detailItems:[{itemId:1,quantity:1,grossRevenue:100}]};
  const refund={storeId:'S',businessDate:'2026-10-23',status:'estimated'};
  for(const k of E.amountFields){sale[k]=100;refund[k]=-100}
  const rows=[{itemId:1,returnedQuantity:-1,cumulativeQuantity:1,returnedReceivable:-100,requestState:'completed',saleState:'returned',
    redStatus:'not_required',invoiceStatus:'不开票',settlementStatus:'pending_refund'}];
  return {sale,refund,rows};
}
test('部分退货、红票待办、跨月、未冲平或已有核实不能豁免',()=>{
  for(const change of [{redStatus:'pending'},{saleState:'已归档'},{requestState:'approved'},{returnedQuantity:-2},{returnedReceivable:-99}]) {
    const {sale,refund,rows}=pair();Object.assign(rows[0],change);E.reconcileReturn(sale,refund,rows);
    assert.equal(sale.autoOffset,undefined);
  }
  for(const change of [{businessDate:'2026-11-01'},{grossCost:-99.99},{review:{}},{storeId:'X'},{grossProfit:null}]) {
    const {sale,refund,rows}=pair();Object.assign(refund,change);E.reconcileReturn(sale,refund,rows);
    assert.equal(refund.autoOffset,undefined);
  }
});
test('销售员及无门店权限账号不能确认回收成本',async t=>{
  fixture(t);
  t.mock.method(M.sequelize,'transaction',async fn=>fn(tx));
  for(const actor of [{...user,roles:['sales']},{...user,accessibleStoreIds:[]}])
    await assert.rejects(C.allocate({state:{user:actor},request:{body:{receiptId:'id',storeId:'S'}},throw(status,msg){throw Object.assign(Error(msg),{status})}}),{status:403});
});
