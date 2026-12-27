const test=require('node:test'), assert=require('node:assert/strict');
const P=require('../src/modules/purchase/purchaseBasis');
const Q=require('../src/modules/finance/settlementBasis');
const I=require('../src/modules/finance/invoiceProof');
const B=require('../src/modules/inventory/receiptBasis');
const A=require('../src/modules/product/stockAverages');
const X=require('../src/modules/finance/expenseInvoiceType');
const S=require('../src/modules/sales/invoiceEvidence');
test('明确未知的销售不借用现价、锁零或历史占位数，独立核定仍有效',()=>{
  const build=require('../src/modules/report/productSettlement')._test.buildProductSettlementItem;
  const resolve=require('../src/modules/report/financialProfitController').resolveFinancialCost;
  const input={item:{item_id:1,quantity:1},productPrice:{standard_price:200,cost_price:120}};
  assert.equal(build(input).cost_status,'pending');
  for(const line of [{purchasePriceKnown:false,purchasePrice:100},{purchasePriceKnown:true,purchasePrice:null},
    {purchaseTaxBasis:{missingCost:true},purchasePrice:100}]){
    const productPricingDetail={itemId:1,unitPricing:200,...line};
    const result=build({...input,productPricingDetail,item:{...input.item,sn_id:'1',original_inventory_cost:120},
      productPrice:{cost_price_locked:1,cost_price:0},sn:{inbound_price:130}});
    assert.equal(result.cost_status,'pending');
    assert.equal(result.purchase_cost_amount,0);
    const row={itemId:1,frozenPricingDetails:[productPricingDetail],purchaseUnitCost:99,originalInventoryCost:120};
    assert.equal(resolve(row).unitCost,null);
    assert.equal(resolve({...row,purchaseCostSource:'manual_sold_cost'}).unitCost,99);
  }
});
test('费用原单变更后旧票不能继续放行月结或进项',()=>{
  const {matchesExpense}=require('../src/modules/finance/evidenceQueue');
  const expense={invoice_type:'专票',invoice_no:'A',amount:'113.00',invoice_tax_rate:'13.00'};
  const face={INVOICE_TYPE:'专票',INVOICE_NO:'A',TOTAL_AMOUNT:113,TAX_RATE:'0.1300'};
  assert.ok(matchesExpense(expense,face));
  for(const v of [{invoice_type:'普票'},{invoice_type:'无发票'},{invoice_no:'B'},{amount:112},{invoice_tax_rate:6}])
    assert.equal(matchesExpense({...expense,...v},face),false);
});
test('日报按补齐行去重，缺价不混入待核费用金额',()=>{
  const {dailySummary}=require('../src/modules/finance/evidenceQueue');
  const day='2026-12-27', log={id:4,detail:JSON.stringify({items:[{itemId:1,before:{cost_status:'pending'},after:{cost_status:'ready'}},
    {itemId:2,after:{cost_status:'pending'}}]})};
  assert.deepEqual(dailySummary([{createdDay:day,eventKey:'expense-document:x',amount:'10.01'},{itemId:2}],day,3,[log,log]),
    {day,newPending:1,confirmedExpenses:3,confirmedCosts:1,expenseAmount:10.01,unknownCostLines:1,purchaseIssues:0});
});
test('付款加锁复验原单，拒绝已变更报价及失效应付',async t=>{
  const M=require('../src/models'),tx={LOCK:{UPDATE:'UPDATE'}};
  const source={supplier_id:'S',distributor_id:'D',request_id:'R'};
  const payment={...source,payable_id:'P'},request={...source,status:'approved',invoice_type:'收据',purchase_basis_version:1,quote_tax_mode:'UNTAXED'};
  const settlement={...source,settlement_type:'supplier',settlement_id:'A'};
  for(const [model,rows] of [[M.SettlementItem,[{payable_id:'P'}]],[M.Payable,[payment]],[M.PurchaseRequest,[request]]])
    t.mock.method(model,'findAll',async opts=>{assert.equal(opts.transaction,tx);assert.equal(opts.lock,'UPDATE');return rows});
  Object.assign(settlement,await Q.validate(settlement,tx,{rebuild:true}));
  assert.equal((await Q.validate(settlement,tx)).tax_status,'UNTAXED');
  request.quote_tax_mode='TAX_INCLUDED';
  await assert.rejects(Q.validate(settlement,tx),/快照/);
  payment.status='voided';
  await assert.rejects(Q.validate(settlement,tx),/作废/);
});
test('导入逐行校验实票，不代填日期、分摊及税额',()=>{
  const row={'付款流水ID':'P','开票日期':'2025-04-01','票种':'专票','税率（小数）':'0.13','票面税额':13,'价税合计':113,'本次分摊':113};
  const enrich=data=>I.enrich({selected:[{paymentId:'P',row:2}],errors:[]},[data]);
  assert.equal(enrich(row).selected[0].face.amountWithoutTax,100);
  for(const field of ['开票日期','本次分摊','票面税额'])assert.equal(enrich({...row,[field]:''}).errors[0].row,2);
});
test('日核对复用提交检查，识别旧单、导入缺价和不平的合计，空权限不读数据',async()=>{
  const audit=require('../src/modules/finance/purchaseAudit');
  const r={request_id:'R',supplier_id:'S',distributor_id:'D',purchase_basis_version:1,invoice_type:'收据',
    quote_tax_mode:'UNTAXED',total_amount:'100',actual_total:'100',items:[{request_id:'R',quantity:1,unit_price:'100',subtotal:'100'}]};
  assert.deepEqual(audit.inspect([r]),[]);
  const list=audit.inspect([{...r,purchase_basis_version:null},{...r,actual_total:0},{...r,items:[{...r.items[0],unit_price:null}]}]);
  assert.deepEqual(list.map(x=>x.legacy),[true,false,false]);
  assert.deepEqual(await audit.scan('2026-12',{owners:['D'],stores:[]}),[]);
});
const head={supplierId:'S',quoteTaxMode:'UNTAXED',invoiceType:'收据',agreedTaxRate:null};
const zero={reason:'独立获赠',evidence:'赠与单 A1',ownership:'OWNED',hasFuturePayment:false,hasAllocation:false};
const submit=(price,extra={})=>P.prepare(head,[{quantity:1,price,...extra}],'D');
test('空价、布尔值、负数、精度及跨主体和不同报价均拒绝',()=>{
  for(const p of [null,undefined,'',' ',false,-1,0.001,'1e3',NaN,Infinity])assert.throws(()=>submit(p));
  assert.throws(()=>submit(100,{quoteTaxMode:'TAX_INCLUDED'}));
  assert.throws(()=>submit(100,{distributorId:'OTHER'}));
  assert.equal(P.prepare(head,[{quantity:1,price:''}],'D',true).rows[0].price,null);
});
test('普通采购显式零随审批留痕，特殊仓和历史默认零不自动核定',()=>{
  for(const price of [0,'0','0.00']) {
    const result=submit(price);
    const proof=result.rows[0].zeroCostProof;
    assert.deepEqual(proof,{source:'EXPLICIT_PURCHASE_ZERO'});
    const request={...result.header,request_id:'r',supplier_id:'S',distributor_id:'D',actual_total:0,total_amount:0};
    const item={request_id:'r',item_id:1,product_id:'p',quantity:1,unit_price:0,subtotal:0,zero_cost_proof:proof};
    P.validateStored(request,[item]);
    assert.deepEqual(P.validateReceipt(request,item,{purchase_request_item_id:1,product_id:'p',unit_price:0}).zeroCostProof,proof);
    assert.throws(()=>P.validateStored(request,[{...item,zero_cost_proof:null}]));
    assert.throws(()=>submit(price,{sourceSnId:'sn'}));
    assert.throws(()=>submit(price,{zeroCostProof:proof}));
  }
});
test('真零须可处置、有依据且无待摊对价',()=>{
  for(const key of ['hasFuturePayment','hasAllocation'])assert.throws(()=>submit(0,{zeroCostProof:{...zero,[key]:true}}));
  assert.equal(submit('0.00',{zeroCostProof:zero}).total,0);
  assert.throws(()=>submit(1,{zeroCostProof:zero}));
  const req={...submit(0,{zeroCostProof:zero}).header,request_id:'r',supplier_id:'S',distributor_id:'D'};
  const item={item_id:3,product_id:'P',request_id:'r',quantity:1,unit_price:0,subtotal:0,zero_cost_proof:zero};
  const inbound={purchase_request_item_id:3,product_id:'P',unit_price:0};
  assert.ok(P.validateReceipt(req,item,inbound).zeroCostProof);
  assert.throws(()=>P.validateReceipt(req,item,{...inbound,unit_price:1}));
});
test('批量入库复验票种和同一行价格，提货价不能代替实购价',()=>{
  const row={报价口径:'未税报价',提货价:0,零元原因:'独立赠与',零元凭据:'G1',权属:'自有可售',后续应付:'无',待分摊:'无'};
  assert.throws(()=>B.batchBasis(row,''));
  const entry={unit_price:0,invoice_type:'收据',receipt_basis:{...B.batchBasis(row,0),invoiceType:'收据'}};
  B.checkBatch(entry);
  assert.throws(()=>B.checkBatch({...entry,invoice_type:'专票13%'}));
  assert.throws(()=>B.checkBatch({...entry,unit_price:10}));
});
test('来源未知、票种不一及报价口径不同均不可合并',()=>{
  const pay=[{request_id:'1'},{request_id:'2'}], req={request_id:'1',...submit(1).header};
  const parse=require('../src/modules/finance/payableController').parsePayableInvoice;
  assert.throws(()=>Q.snapshot(pay,[req],parse));
  assert.throws(()=>Q.snapshot(pay,[req,{...req,request_id:'2',quote_tax_mode:'TAX_INCLUDED'}],parse));
  assert.equal(Q.snapshot(pay,[req,{...req,request_id:'2'}],parse).tax_status,'UNTAXED');
});
test('票面不允许默认今日或13%，同一事件重核释放自身，其他行累计不超额',()=>{
  const f={invoiceType:'专票',invoiceDate:'2025-10-12',totalAmount:113,actualTax:13,taxRate:0.13};
  for(const k of Object.keys(f))assert.throws(()=>I.face({...f,[k]:''}));
  assert.equal(I.face(f).amountWithoutTax,100);
  const rows=[{EVENT_KEY:'A',used:9},{EVENT_KEY:'B',used:4}];
  I.checkCapacity(rows,'A',13,9);
  assert.throws(()=>I.checkCapacity(rows,'A',13,9.01));
  assert.throws(()=>I.checkCapacity(rows,'C',13,1));
});
test('费用改票种清空旧税率、票号、已收标志',()=>{
  const prev={invoice_type:'专票',invoice_tax_rate:13,invoice_no:'ABC'};
  for(const kind of ['无发票','普票'])assert.deepEqual(X.documentFields(prev,kind,'ABC'),{invoice_type:kind,invoice_tax_rate:null,invoice_no:'',has_invoice:0});
});
test('分层加权、覆盖不全和真零的均价',()=>{
  const mean=(prices)=>A.summarize(prices.map(([p,q],i)=>({productId:'P',storeId:'S',quantity:q,key:i})),
    new Map(prices.map(([p,q,t],i)=>[i,{basisId:'b'+i,productId:'P',status:'confirmed',purchaseCost:p,invoiceType:t||'收据'}])),
    new Map([['S','D']]),new Map()).get('P')[0];
  assert.equal(mean([[100,3],[200,1]]).purchaseAverage,125);
  assert.equal(mean([[100,2],[200,1]]).purchaseAverage,133.33);
  assert.equal(mean([[113,1,'专票13%'],[100,1]]).netAverage,100);
  assert.equal(mean([[100,1],[0,1]]).purchaseAverage,50);
  assert.equal(mean([[100,1],[null,1]]).purchaseAverage,null);
});
test('红票与蓝票独立，未核实、部分、完成和无需红票分开',()=>{
  const facts=[{kind:'blue',lines:[],final:true}];
  assert.equal(S.status(facts,'r').status,'verify');
  facts.push({kind:'red',returnId:'r',lines:[{gross:10,tax:1}],final:false});
  assert.equal(S.status(facts,'r').status,'partial');
  facts[1].final=true;assert.equal(S.status(facts,'r').status,'completed');
  assert.equal(S.status([{kind:'not_required',returnId:'r',lines:[],final:true}],'r').status,'not_required');
});

test('费用明细禁止零元，采购零元不改变报销门槛',()=>{
  const ctx={throw(status,message){throw Object.assign(Error(message),{status})}};
  for(const amount of [0,'0.00','',null])assert.throws(()=>require('../src/modules/finance/expenseItems').normalizeInput(ctx,{expenseItems:[{expenseTypeId:'X',amount}]}),/大于0/);
});
