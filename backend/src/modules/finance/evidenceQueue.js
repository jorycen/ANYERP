const M=require('../../models');
const {QueryTypes}=require('sequelize');
const {canAccessDistributor}=require('../../utils/distributorScope');
const doc=require('./expenseInvoiceType');
const proof=require('./invoiceProof');
const {recordBusinessAction}=require('../../utils/businessActionLog');
const select=(sql,replacements,transaction)=>M.sequelize.query(sql,{type:QueryTypes.SELECT,replacements,transaction});
const inMonth= `(CASE WHEN e.AMORTIZATION_START_MONTH IS NOT NULL AND e.AMORTIZATION_END_MONTH IS NOT NULL
 THEN :month BETWEEN e.AMORTIZATION_START_MONTH AND e.AMORTIZATION_END_MONTH
 ELSE COALESCE(NULLIF(e.ACCOUNTING_MONTH,''),DATE_FORMAT(e.EXPENSE_DATE,'%Y-%m'))=:month END)`;
function matchesExpense(expense, face) {
  const type=doc.normalize(expense.invoice_type);
  const number=String(expense.invoice_no??'').trim();
  return !!face && ['专票','普票'].includes(type) && type===doc.normalize(face.INVOICE_TYPE)
    && Number(expense.amount)===Number(face.TOTAL_AMOUNT)
    && (!number || number===face.INVOICE_NO)
    && (expense.invoice_tax_rate==null || Math.round(Number(expense.invoice_tax_rate)*100)===Math.round(Number(face.TAX_RATE)*10000));
}
async function pending(month,transaction,scope=null) {
  if (scope && (!scope.stores.length || !scope.owners.length))return [];
  const rows=await select(`SELECT e.EXPENSE_NO entryNo,e.EXPENSE_ID id,e.AMOUNT amount,e.INVOICE_TYPE doc,
    e.INVOICE_NO number,e.STORE_ID storeId,DATE_FORMAT(e.EXPENSE_DATE,'%Y-%m-%d') businessDate,
    e.SOURCE_TYPE sourceType, e.INVOICE_TAX_RATE declaredRate, DATE_FORMAT(e.CREATE_TIME,'%Y-%m-%d') createdDay,
    ev.INVOICE_TYPE,ev.INVOICE_NO,ev.TOTAL_AMOUNT,ev.TAX_RATE,ev.DISTRIBUTOR_ID verifiedOwner,e.DISTRIBUTOR_ID expenseOwner
    FROM T_EXPENSE e LEFT JOIN T_EXPENSE_INVOICE_EVIDENCE ev ON ev.EXPENSE_ID=e.EXPENSE_ID
    WHERE e.IS_DELETED=0 AND e.STATUS IN ('processing','approved','paid')
    AND (ev.EXPENSE_ID IS NOT NULL OR COALESCE(e.INVOICE_TYPE,'') NOT IN ('无发票','NO_INVOICE')) AND ${inMonth}
    ${scope?'AND e.STORE_ID IN (:stores) AND e.DISTRIBUTOR_ID IN (:owners)':''}
    ORDER BY e.EXPENSE_NO`,{month,...scope},transaction);
  const result=[];
  for(const {INVOICE_TYPE,INVOICE_NO,TOTAL_AMOUNT,TAX_RATE,verifiedOwner,expenseOwner,declaredRate,...r} of rows){
    if(verifiedOwner && verifiedOwner===expenseOwner && matchesExpense({invoice_type:r.doc,invoice_no:r.number,
      amount:r.amount,invoice_tax_rate:declaredRate},{INVOICE_TYPE,INVOICE_NO,TOTAL_AMOUNT,TAX_RATE}))continue;
    result.push({...r,eventKey:'expense-document:'+r.id,status:'invoice_pending',
      expected:verifiedOwner?'':doc.normalize(r.doc),owner:'经办人、财务',deadline:'财务月结前',
      reason:verifiedOwner?'原凭据与当前费用不符，须独立复核':!doc.normalize(r.doc)?'历史票种不清，须独立复核':r.number?'票面金额和税额待核实':'约定票据待收取'});
  }
  return result;
}
function dailySummary(rows,day,confirmedExpenses,logs) {
  const closed=new Set();
  for(const log of logs) {
    const detail=typeof log.detail==='string'?JSON.parse(log.detail):log.detail;
    for(const entry of detail.items) if(entry.before?.cost_status!=='ready' && entry.after?.cost_status==='ready')
      closed.add(String(log.id)+':'+entry.itemId);
  }
  const expenses=rows.filter(r=>r.eventKey);
  const cents=expenses.reduce((sum,r)=>sum+Math.round(Number(r.amount)*100),0);
  return {day,newPending:rows.filter(r=>r.createdDay===day).length,confirmedExpenses,confirmedCosts:closed.size,
    expenseAmount:cents/100,unknownCostLines:rows.filter(r=>r.itemId!=null).length,purchaseIssues:rows.filter(r=>r.kind==='purchase').length};
}
async function queue(ctx){
  const month=String(ctx.query.month||'');
  if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(month))ctx.throw(400,'请选择核对月份');
  const user=ctx.state.user;
  const stores=await require('../../utils/storePermissions').resolveAllReadableStoreIds(user);
  const owners=(await M.Distributor.findAll({attributes:['distributor_id'],raw:true})).map(r=>r.distributor_id).filter(id=>canAccessDistributor(user,id));
  const rows=await pending(month,null,{stores,owners});
  const day=new Date(Date.now()+28800000).toISOString().slice(0,10);
  let confirmedExpenses=0,logs=[];
  if(stores.length && owners.length) {
    const scope={month,day,stores,owners};
    for(const issue of await require('./purchaseAudit').scan(month,{stores,owners}))rows.push(issue);
    const receipts=await select(`SELECT e.EXPENSE_ID id FROM T_EXPENSE_INVOICE_EVIDENCE v
      JOIN T_EXPENSE e ON e.EXPENSE_ID=v.EXPENSE_ID AND e.DISTRIBUTOR_ID=v.DISTRIBUTOR_ID
      WHERE e.STORE_ID IN (:stores) AND e.DISTRIBUTOR_ID IN (:owners) AND e.IS_DELETED=0
        AND e.STATUS IN ('processing','approved','paid') AND ${inMonth}
        AND v.CONFIRMED_AT>=:day AND v.CONFIRMED_AT<DATE_ADD(:day,INTERVAL 1 DAY)`,scope);
    const outstanding=new Set(rows.map(r=>r.id));
    confirmedExpenses=receipts.filter(r=>!outstanding.has(r.id)).length;
    logs=await select(`SELECT o.SETTLEMENT_ID id,l.DETAIL_JSON detail FROM T_BUSINESS_ACTION_LOG l
      JOIN T_PRODUCT_SETTLEMENT_ORDER o ON l.BUSINESS_ID=o.SETTLEMENT_ID
      WHERE l.ACTION='supplement_sold_purchase_cost' AND l.BUSINESS_TYPE='product_cost_supplement'
        AND l.CREATE_TIME>=:day AND l.CREATE_TIME<DATE_ADD(:day,INTERVAL 1 DAY)
        AND o.STORE_ID IN (:stores) AND o.DISTRIBUTOR_ID IN (:owners) AND DATE_FORMAT(o.BUSINESS_DATE,'%Y-%m')=:month`,scope);
    const lines=await select(`SELECT o.SOURCE_ORDER_NO entryNo,o.STORE_ID storeId,
      DATE_FORMAT(o.BUSINESS_DATE,'%Y-%m-%d') businessDate,i.PRODUCT_NAME productName,i.COST_SOURCE src,
      DATE_FORMAT(i.CREATE_TIME,'%Y-%m-%d') createdDay,i.SOURCE_ORDER_ITEM_ID itemId FROM T_PRODUCT_SETTLEMENT_ORDER o JOIN T_PRODUCT_SETTLEMENT_ITEM i ON i.SETTLEMENT_ID=o.SETTLEMENT_ID
      WHERE o.STATUS='cost_pending' AND COALESCE(i.COST_STATUS,'')<>'ready'
      AND NOT COALESCE(${require('../report/zeroSettlement').eligibleSql('i')},0) AND o.STORE_ID IN (:stores)
      AND o.DISTRIBUTOR_ID IN (:owners) AND DATE_FORMAT(o.BUSINESS_DATE,'%Y-%m')=:month ORDER BY o.BUSINESS_DATE`,{stores,owners,month});
    for(const r of lines) rows.push({...r,owner:'采购、产品',deadline:'成本确认前',reason:r.productName+' · '+(r.src==='manual_sold_cost'?'结算定价待核':'核实出库来源、采购成本和定价')});
  }
  ctx.body={code:0,data:{rows,count:rows.length,month,daily:dailySummary(rows,day,confirmedExpenses,logs)}};
}
async function register(ctx){
  const user=ctx.state.user,body=ctx.request.body||{},id=ctx.params.id;
  const face=proof.face(body),number=String(body.invoiceNo||'').trim(),evidence=String(body.evidence||'').trim();
  if(!number || number.length>64 || evidence.length<2 || evidence.length>512)ctx.throw(400,'请提供发票号码和核实依据');
  const stores=await require('../../utils/storePermissions').resolveAllReadableStoreIds(user);
  await M.sequelize.transaction(async transaction=>{
    const row=await M.Expense.findByPk(id,{transaction,lock:transaction.LOCK.UPDATE});
    if(!row || row.is_deleted || !stores.map(String).includes(String(row.store_id)) || !canAccessDistributor(user,row.distributor_id))ctx.throw(403,'费用不在可核对范围内');
    if(!['processing','approved','paid'].includes(row.status) || !matchesExpense(row,{
        INVOICE_TYPE:face.invoiceType,INVOICE_NO:number,TOTAL_AMOUNT:face.totalAmount,TAX_RATE:face.taxRate})) ctx.throw(409,'当前仅可核实同一费用的整张同类发票，差异须单独复核');
    await M.Store.findByPk(row.store_id,{transaction,lock:transaction.LOCK.UPDATE});
    await M.Distributor.findByPk(row.distributor_id,{transaction,lock:transaction.LOCK.UPDATE});
    if((await select('SELECT EXPENSE_ID FROM T_EXPENSE_INVOICE_EVIDENCE WHERE EXPENSE_ID=:id FOR UPDATE',{id},transaction)).length)
      ctx.throw(409,'费用已有独立登记，不能重复覆盖，请刷新后复核');
    const params={id,owner:row.distributor_id,number,evidence,...face,actor:String(user.staffId||user.id||user.name)};
    const lock=await select(`SELECT e.EXPENSE_ID FROM T_EXPENSE e JOIN
      (SELECT MONTH_KEY m FROM T_FINANCIAL_PROFIT_PERIOD UNION SELECT MONTH_KEY FROM T_EXPENSE_ACCOUNTING_PERIOD WHERE DISTRIBUTOR_ID=:owner AND STATUS<>'open') p
      ON ${inMonth.replaceAll(':month','p.m')} WHERE e.EXPENSE_ID=:id`,params,transaction);
    if(lock.length)ctx.throw(409,'该费用涉及已锁期间，不能直接登记');
    const duplicate=await select(`SELECT i.INVOICE_ID FROM T_PURCHASE_INVOICE i LEFT JOIN T_PURCHASE_INVOICE_NUMBER n ON n.INVOICE_ID=i.INVOICE_ID
      WHERE i.DISTRIBUTOR_ID=:owner AND i.STATUS='active' AND (i.INVOICE_NO=:number OR n.INVOICE_NO=:number) FOR UPDATE`,params,transaction);
    if(duplicate.length)ctx.throw(409,'该发票已在采购进项登记');
    await M.sequelize.query(`INSERT INTO T_EXPENSE_INVOICE_EVIDENCE
      (EXPENSE_ID,DISTRIBUTOR_ID,INVOICE_NO,INVOICE_TYPE,INVOICE_DATE,TOTAL_AMOUNT,TAX_RATE,TAX_AMOUNT,EVIDENCE,CONFIRMED_BY,CONFIRMED_AT)
      VALUES (:id,:owner,:number,:invoiceType,:invoiceDate,:totalAmount,:taxRate,:taxAmount,:evidence,:actor,NOW())`,{transaction,replacements:params});
    await recordBusinessAction({businessType:'expense',businessId:id,businessNo:row.expense_no,action:'expense_invoice_verified',user,detail:params,transaction});
  });
  ctx.body={code:0,message:'已独立登记实票，原审批和付款未改变'};
}
module.exports={dailySummary,matchesExpense,pending,queue,register};
