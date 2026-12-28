const test=require('node:test');
const assert=require('node:assert/strict');
const XLSX=require('xlsx');
const M=require('../src/models');
const R=require('../src/modules/sales/customerRefund');
const sales=require('../src/modules/sales/controller');
const pending='customer_refund_pending';
function context(body={}) {
  return {state:{user:{roles:['finance'],name:'测试',accessibleDistributorIds:['D']}},
    request:{body},set(){},throw(status,message){throw Object.assign(new Error(message),{status})}};
}
function setup(t) {
  const tx={LOCK:{UPDATE:'UPDATE'}}, entries=[];
  const account={account_id:'cash',account_name:'测试账户',account_type:'FUND',status:1,distributor_id:'D'};
  const store={store_id:'s',name:'门店',distributor_id:'D'};
  const batch=[1,2].map(n=>{
    const order={deposit_no:'O'+n,store_id:'s',customer_name:'客户'+n,create_user:'员工'+n,
      async update(p){Object.assign(this,p)}};
    return {refund_id:'R'+n,deposit_id:n,refund_no:'D'+n,DepositOrder:order,amount:n===1?'10.10':'20.20',
      refund_method:'original',status:pending,async update(p){Object.assign(this,p)}};
  });
  const sale={return_id:'R1',order_id:'o3',store_id:'s',return_no:'S1',order_no:'O3',customer_refund_amount:'0.30'};
  const mock=(model,method,fn)=>t.mock.method(model,method,fn);
  mock(M.Store,'findAll',async()=>[store]);
  mock(M.Store,'findByPk',async()=>store);
  mock(M.Distributor,'findAll',async()=>[{distributor_id:'D',name:'测试经销商'}]);
  mock(M.SettlementAccount,'findAll',async()=>[account]);
  mock(M.SettlementAccount,'findByPk',async()=>account);
  mock(M.DepositRefund,'findAll',async()=>batch.filter(b=>b.status===pending));
  mock(M.DepositRefund,'findOne',async opts=>{
    assert.equal(opts.lock,'UPDATE');assert.equal(opts.transaction,tx);
    return batch.find(b=>b.refund_id===opts.where.refund_id);
  });
  mock(M.DepositOrder,'findByPk',async id=>batch[id-1].DepositOrder);
  mock(M.SalesReturnSettlement,'findAll',async()=>[sale]);
  const request={return_id:'R1',refund_method:'specified',refund_bank_info:'00123'};
  mock(M.SalesReturnRequest,'findAll',async()=>[request]);
  mock(M.Order,'findAll',async()=>[{order_id:'o3',store_id:'s',operator_name:'店员'}]);
  mock(M.ApprovalFlowInstance,'findAll',async()=>[
    {business_type:'deposit_refund',business_id:'R1',completed_time:'2026-12-27T16:00:00Z'},
    {business_type:'deposit_refund',business_id:'R2',completed_time:'2026-12-28T16:00:00Z'}]);
  mock(M.BusinessActionLog,'create',async()=>{});
  mock(sales,'syncDepositRefundToDailyStatement',async(o,r,transaction,time,a)=>{
    assert.equal(transaction,tx);assert.equal(a,account);
    if(r.blocked) throw Error('日结已下账');
    entries.push(r.refund_no);
  });
  mock(M.sequelize,'transaction',async run=>{
    const before=batch.map(b=>[b.status,b.DepositOrder.status,b.DepositOrder.refunded_amount]);
    const size=entries.length;
    try{return await run(tx)}catch(e){
      entries.length=size;
      batch.forEach((b,i)=>{[b.status,b.DepositOrder.status,b.DepositOrder.refunded_amount]=before[i]});
      throw e;
    }
  });
  return {batch,account,entries,sale,tx,request};
}
async function workbook(body={filters:{type:'deposit'}}) {
  const ctx=context(body);
  await R.export(ctx);
  const sheet=XLSX.read(ctx.body,{type:'buffer'}).Sheets['客户退款'];
  return XLSX.utils.sheet_to_json(sheet,{defval:''}).map(row=>({...row,付款结果:'成功'}));
}

test('汇总、交叉筛选、北京时间审批日边界、勾选导出与Excel回读',async t=>{
  setup(t);
  const ctx=context();
  await R.query(ctx);
  assert.deepEqual(ctx.body.data.summary,{count:3,amount:'30.60'});
  const filters={start:'2026-12-28',end:'2026-12-28',type:'deposit',distributorId:'D',storeIds:['s'],
    number:'o1',customer:'客户',salesperson:'员工1',method:'original'};
  ctx.request.body={filters};
  await R.query(ctx);
  assert.deepEqual(ctx.body.data.summary,{count:1,amount:'10.10'});
  assert.equal((await workbook({filters}))[0].退款单号,'D1');
  ctx.request.body={selected:['sales:R1']};
  await R.selection(ctx);
  assert.deepEqual(ctx.body.data,{count:1,amount:'0.30'});
  const rows=await workbook(ctx.request.body);
  assert.equal(rows.length,1);
  assert.equal(rows[0].退款去向,'00123');
  await assert.rejects(workbook({filters,selected:['sales:R1']}),{status:409});
});

test('原路多渠道和定金收款展示与 Excel、导入预览一致，兼容旧模板',async t=>{
  const {request,batch}=setup(t);
  request.refund_method='original';
  batch[0].DepositOrder.payment_method='微信';
  batch[0].DepositOrder.amount='15.00';
  t.mock.method(M.OrderPayment,'findAll',async()=>[
    {order_id:'o3',payment_method:'刷卡',amount:'20.00'},
    {order_id:'o3',payment_method:'微信',amount:'10.01'},
    {order_id:'o3',payment_method:'政策补贴应收',amount:900},
    {order_id:'o3',payment_method:'商场券',coupon_snapshot:{},amount:200}
  ]);
  const ctx=context();
  await R.query(ctx);
  const methods=ctx.body.data.rows.map(row=>row.originalReceipts);
  assert.deepEqual(methods,['刷卡 ¥20.00；微信 ¥10.01','微信 ¥15.00','未记录']);
  const rows=await workbook({});
  assert.deepEqual(rows.map(r=>r.原收款方式及金额),methods);
  ctx.request.body={accountId:'cash',rows};
  await R.preview(ctx);
  assert.deepEqual(ctx.body.data.rows.map(r=>r.originalReceipts),methods);
  assert.equal(ctx.body.data.errors,0);
  rows[0].原收款方式及金额='错误渠道';
  await R.preview(ctx);
  assert.equal(ctx.body.data.errors,1);
  rows.forEach(row=>delete row.原收款方式及金额);
  await R.preview(ctx);
  assert.equal(ctx.body.data.errors,0);
});

test('预览只读，成功后禁止重复确认',async t=>{
  const {entries}=setup(t);
  const ctx=context({accountId:'cash',rows:await workbook()});
  await R.preview(ctx);
  assert.equal(ctx.body.data.errors,0);
  assert.deepEqual(entries,[]);
  await R.confirm(ctx);
  assert.deepEqual(entries,['D1','D2']);
  assert.equal(ctx.body.data.amount,'30.30');
  await assert.rejects(R.confirm(ctx),{status:409});
  assert.equal(entries.length,2);
});

test('重复、金额或去向被改、非成功、失效标识和账户越权均拦截整批',async t=>{
  const {entries,account}=setup(t);
  const [a,b]=await workbook();
  for(const invalid of [a,{...b,'退款金额（元）':50},{...b,付款结果:'失败'},{...b,退款去向:'其他'},{...b,导入标识:'sales:fake'}]){
    const ctx=context({accountId:'cash',rows:[a,invalid]});
    await R.preview(ctx);
    assert.equal(ctx.body.data.errors,1);
    await assert.rejects(R.confirm(ctx),{status:409});
  }
  account.distributor_id='other';
  await assert.rejects(R.confirm(context({accountId:'cash',rows:[a,b]})),{status:403});
  assert.deepEqual(entries,[]);
});

test('预览后金额变化及第二行日结失败均不留下首行记账',async t=>{
  const {entries,batch}=setup(t);
  const ctx=context({accountId:'cash',rows:await workbook()});
  await R.preview(ctx);
  batch[1].amount='21.00';
  await assert.rejects(R.confirm(ctx),{status:409});
  batch[1].amount='20.20';
  batch[1].blocked=true;
  await assert.rejects(R.confirm(ctx),/日结已下账/);
  assert.deepEqual(entries,[]);
  assert.equal(batch[0].status,pending);
});

test('同一账户可登记销售和定金退款，同名内部ID分开，销售日结写负数',async t=>{
  const {entries,sale,tx}=setup(t);
  sale.settlement_status=pending;
  sale.update=async patch=>Object.assign(sale,patch);
  t.mock.method(M.SalesReturnSettlement,'findOne',async()=>sale);
  t.mock.method(M.Order,'findByPk',async()=>({order_no:'O3',order_id:'o3',store_id:'s'}));
  t.mock.method(M.SalesReturnRequest,'findByPk',async()=>({
    return_id:'R1',return_no:'S1',refund_method:'specified',refund_bank_info:'00123'
  }));
  const details=[];
  t.mock.method(M.DailyStatement,'findOrCreate',async()=>[{statement_id:'day',status:'pending',async update(){}}]);
  t.mock.method(M.DailyStatementDetail,'findOne',async()=>null);
  t.mock.method(M.DailyStatementDetail,'findAll',async()=>details);
  t.mock.method(M.DailyStatementDetail,'create',async (row,opts)=>{
    assert.equal(opts.transaction,tx);
    details.push(row);
  });
  const ctx=context({accountId:'cash',rows:await workbook({selected:['sales:R1','deposit:R1']})});
  await R.preview(ctx);
  assert.equal(ctx.body.data.errors,0);
  await R.confirm(ctx);
  assert.deepEqual(ctx.body.data,{count:2,amount:'10.40'});
  assert.deepEqual(entries,['D1']);
  assert.equal(sale.settlement_status,'refunded');
  assert.equal(details.length,1);
  assert.equal(details[0].amount,-0.3);
  assert.equal(details[0].settlement_account_id,'cash');
});
