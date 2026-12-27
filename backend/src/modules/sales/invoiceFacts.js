const M = require('../../models');
const { QueryTypes } = require('sequelize');
const { getUserRoles } = require('../../middleware/permission');
const { canAccessDistributor } = require('../../utils/distributorScope');
const { recordBusinessAction } = require('../../utils/businessActionLog');
const { generateUUID } = require('../../utils');
const { saleSql } = require('../report/commissionDates');
const { hash, fail, cents, status, totals, optionsFor, validate, label } = require('./invoiceEvidence');
const select = (sql, replacements, transaction) => M.sequelize.query(sql,{replacements,type:QueryTypes.SELECT,transaction});
const parse = input => typeof input==='string' ? JSON.parse(input) : input;
const money = value => value==null ? null : value / 100;
const unique = list => [...new Set(list)];

async function loadFacts(orderIds,transaction,lock=false) {
  const grouped = new Map();
  const ids = unique(orderIds);
  for(let i=0;i<ids.length;i+=1000) {
    let rows;
    try {
      rows=await select(`SELECT FACT_ID id, ORDER_ID orderId, STORE_ID storeId, DISTRIBUTOR_ID distributorId,
          RETURN_ID returnId, INVOICE_NO invoiceNo, FACT_TYPE kind, REQUEST_KEY requestKey, DETAILS_JSON data
        FROM T_SALES_INVOICE_FACT WHERE ORDER_ID IN (:ids) ORDER BY ORDER_ID,CREATE_TIME,FACT_ID${lock?' FOR UPDATE':''}`,
        {ids:ids.slice(i,i+1000)},transaction);
    } catch(error) {
      if (!lock && error.original?.code==='ER_NO_SUCH_TABLE') return new Map();
      throw error;
    }
    for(const row of rows) {
      if(!grouped.has(row.orderId)) grouped.set(row.orderId,[]);
      const { data,...header }=row;
      grouped.get(row.orderId).push({...parse(data),...header});
    }
  }
  return grouped;
}
function lineFrom(row,returned=false) {
  const sign=returned?-1:1;
  if (!row.itemId || !Number.isInteger(Number(row.quantity)) || Number(row.quantity)*sign<=0 || row.gross==null || !Number.isFinite(Number(row.gross)) || Number(row.gross)*sign<0)
    fail('原销售或退货行缺失、方向或数量异常，请先核对');
  return { itemId:String(row.itemId), name:row.name, quantity:Number(row.quantity)*sign,
    gross:cents(Math.abs(Number(row.gross)),'商品行金额') };
}
async function read(ctx,transaction) {
  const user=ctx.state.user;
  if (!getUserRoles(user).some(role=>['finance','boss','admin'].includes(role))) fail('无权处理销售票据',403);
  const { orderId }=ctx.params;
  const params=transaction ? ctx.request.body : ctx.query;
  const storeId=String(params.storeId || '');
  const allowed=(user.accessibleStoreIds || []).map(String);
  if (!storeId || (!allowed.includes('*') && !allowed.includes(storeId))) fail('无权处理该门店',403);
  const store=await M.Store.findByPk(storeId,{transaction,...(transaction?{lock:transaction.LOCK.UPDATE}:{})});
  if (!store?.distributor_id || !canAccessDistributor(user,store.distributor_id)) fail('无权处理该主体',403);
  const p={orderId,storeId};
  const lock=transaction?' FOR UPDATE':'';
  const [order]=await select(`SELECT o.ORDER_ID orderId,o.ORDER_NO orderNo,o.INVOICE_STATUS intent,o.INVOICE_AMOUNT requested,
    o.TOTAL_AMOUNT total,o.DISCOUNT_AMOUNT discount,DATE_FORMAT(${saleSql()},'%Y-%m') period
    FROM T_ORDER o WHERE o.ORDER_ID=:orderId AND o.STORE_ID=:storeId AND o.IS_DELETED=0
    AND o.ORDER_STATUS IN ('completed','archived','已归档','returned','已退单','return_pending')${lock}`,p,transaction);
  if (!order || !order.period) fail('原销售已删除、未归档、缺少入账日或与门店不符，请先核对原销售');
  const items=(await select(`SELECT ITEM_ID itemId,PRODUCT_NAME name,QUANTITY quantity,SUBTOTAL gross
    FROM T_ORDER_ITEM WHERE ORDER_ID=:orderId ORDER BY ITEM_ID${lock}`,p,transaction)).map(row=>lineFrom(row));
  if(!items.length || items.reduce((sum,l)=>sum+l.gross,0)!==cents(order.total,'原销售总额')) fail('原销售行金额与表头不符，请先核对');
  const gross=cents(order.total,'原销售总额')-cents(order.discount,'原折扣');
  const rows=await select(`SELECT s.RETURN_ID returnId,s.RETURN_NO returnNo,s.SETTLEMENT_ID settlementId,
      s.RED_INVOICE_STATUS status,s.RED_INVOICE_ID redId,r.RED_INVOICE_ID linkedId,r.STATUS linkedStatus,r.INVOICE_NO recordedNo,
      DATE_FORMAT((SELECT MIN(g.CREATE_TIME) FROM T_SALES_RETURN_GROSS_PROFIT g WHERE g.RETURN_ID=s.RETURN_ID),'%Y-%m') period,
      l.ORDER_ITEM_ID itemId,l.PRODUCT_NAME name,l.QUANTITY quantity,l.USER_RECEIVABLE_AMOUNT gross
    FROM T_SALES_RETURN_SETTLEMENT s
    JOIN T_SALES_RETURN_REQUEST t ON t.RETURN_ID=s.RETURN_ID AND t.ORDER_ID=s.ORDER_ID AND t.STORE_ID=s.STORE_ID
    LEFT JOIN T_SALES_RETURN_SETTLEMENT_ITEM l ON l.SETTLEMENT_ID=s.SETTLEMENT_ID AND l.RETURN_ID=s.RETURN_ID
    LEFT JOIN T_SALES_RETURN_RED_INVOICE r ON r.SETTLEMENT_ID=s.SETTLEMENT_ID AND r.RETURN_ID=s.RETURN_ID AND r.ORDER_ID=s.ORDER_ID
    WHERE s.ORDER_ID=:orderId AND s.STORE_ID=:storeId AND s.SETTLEMENT_STATUS<>'cancelled'
      AND t.STATUS IN ('approved','completed') ORDER BY s.RETURN_ID,l.ORDER_ITEM_ID${lock}`,p,transaction);
  const returns=[];
  for(const entry of rows) {
    let row=returns.find(x=>x.returnId===entry.returnId);
    if(!row) {
      const {itemId,name,quantity,gross,...header}=entry;
      row={...header,lines:[]};returns.push(row);
    }
    if(row.lines.some(l=>l.itemId===String(entry.itemId))) fail('退货行重复，需先核对关联');
    row.lines.push(lineFrom(entry,true));
  }
  const facts=(await loadFacts([orderId],transaction,!!transaction)).get(orderId)||[];
  if(facts.some(f=>String(f.storeId)!==storeId || f.distributorId!==store.distributor_id)) fail('历史票据归属与当前门店不一致');
  const months=unique([order.period,...returns.map(r=>r.period).filter(Boolean)]);
  const closed=(await select('SELECT MONTH_KEY m FROM T_FINANCIAL_PROFIT_PERIOD WHERE MONTH_KEY IN (:months) ORDER BY MONTH_KEY'+lock,
    {months},transaction)).map(r=>r.m);
  const data={order,storeId,distributorId:store.distributor_id,items,returns,gross,facts,closed};
  return {...data,token:hash(data)};
}
function preview(state,returnId) {
  const info=optionsFor(state,returnId);
  const {current,target,sale}=info;
  let blocked='';
  const period=target?target.period:state.order.period;
  if(!period || state.closed.includes(period)) blocked='期间已关账或缺入账日，请由财务核对跨期处理';
  if(target) {
    if((target.redId || target.linkedId) && (target.redId!==target.linkedId || target.status!==target.linkedStatus))
      blocked='退货红票主从记录不一致，请先修复关联';
    if((target.status==='completed' || target.recordedNo) && !current.selected.length)
      blocked='存在历史红票记录，需先核对发票及已冲金额，禁止再次登记';
    if(!sale.complete) blocked='请先核实原销售实开情况';
    if(state.returns.some(r=>r.returnId!==returnId && (r.status==='completed' || r.recordedNo) && !status(state.facts,r.returnId).selected.length))
      blocked='同一销售有未关联的历史红票，需先核对已冲范围';
  }
  if(current.complete) blocked='本单已核实，保留原依据';
  const display=lines=>lines.map(l=>({itemId:l.itemId,name:l.name,gross:money(l.gross),
    available:money(l.available),cap:money(l.cap),taxCap:money(l.taxCap),rate:l.rate}));
  const blueOptions=target?sale.selected.filter(f=>f.kind==='blue').map(f=>({id:f.id,invoiceNo:f.invoiceNo,
    lines:display(optionsFor(state,returnId,f.id).lines)})).filter(f=>f.lines.some(l=>l.cap>0)):[];
  return {orderId:state.order.orderId,orderNo:state.order.orderNo,storeId:state.storeId,intent:state.order.intent,
    requested:state.order.requested,returnId:target?.returnId,returnNo:target?.returnNo,period,token:state.token,blocked,
    saleComplete:sale.complete,complete:current.complete,blueOptions,lines:display(info.lines),
    status:target?label(target.status):sale.empty?'已核未开票':sale.complete?'蓝票已核实':'待核实蓝票',
    noInvoiceAllowed:target ? sale.complete && info.lines.every(l=>!l.available) : !sale.selected.length,
    records:state.facts.filter(f=>!f.returnId || f.returnId===returnId).map(f=>({kind:f.kind,
      amount:money(totals([f]).gross),tax:money(totals([f]).tax),invoiceNo:f.invoiceNo,date:f.date,evidence:f.evidence}))};
}
async function detail(ctx) {
  ctx.body={code:0,data:preview(await read(ctx),ctx.query.returnId || null)};
}
async function syncReturn(state,fact,user,transaction) {
  const target=state.returns.find(r=>r.returnId===fact.returnId);
  const summary=status([...state.facts,fact],target.returnId);
  let redId=target.redId;
  const payload={status:summary.status,amount:money(summary.gross),invoice_no:fact.invoiceNo,
    confirm_user:user.name || String(user.staffId),confirm_time:new Date()};
  if(redId) {
    const [count]=await M.SalesReturnRedInvoice.update(payload,{where:{red_invoice_id:redId,return_id:target.returnId,
      order_id:state.order.orderId,settlement_id:target.settlementId,status:target.linkedStatus},transaction});
    if(count!==1) fail('红票记录变化，请重新核对');
  } else if(!summary.empty) {
    redId=generateUUID();
    await M.SalesReturnRedInvoice.create({...payload,red_invoice_id:redId,return_id:target.returnId,
      settlement_id:target.settlementId,order_id:state.order.orderId,order_no:state.order.orderNo,
      create_user:payload.confirm_user,create_time:new Date()},{transaction});
  }
  const [count]=await M.SalesReturnSettlement.update({red_invoice_status:summary.status,red_invoice_id:redId || null,update_time:new Date()},
    {where:{return_id:target.returnId,settlement_id:target.settlementId,order_id:state.order.orderId,
      store_id:state.storeId,red_invoice_status:target.status},transaction});
  if(count!==1) fail('退货结算已变化，请重新核对');
}
async function register(ctx) {
  const body=ctx.request.body || {};
  if(!/^[a-zA-Z0-9_-]{16,64}$/.test(String(body.requestKey||''))) fail('缺少防重复请求号',400);
  const {token,requestKey,storeId,...input}=body;
  const payloadHash=hash(input);
  try {
    await M.sequelize.transaction(async transaction=>{
      const state=await read(ctx,transaction);
      const old=state.facts.find(f=>f.requestKey===requestKey);
      if(old) {
        if(old.payloadHash!==payloadHash) fail('该请求号已用于其他内容');
        ctx.body={code:0,message:'本次依据已登记，无需重复处理'};return;
      }
      const before=preview(state,input.returnId);
      if(token!==state.token) fail('原单、退货或票据已变化，请刷新核对');
      if(before.blocked) fail(before.blocked);
      const fact={...validate(state,input),payloadHash};
      const summary=totals([fact]);
      const user=ctx.state.user;
      const id=generateUUID();
      await M.sequelize.query(`INSERT INTO T_SALES_INVOICE_FACT
        (FACT_ID,STORE_ID,DISTRIBUTOR_ID,ORDER_ID,RETURN_ID,FACT_TYPE,INVOICE_NO,INVOICE_DATE,BLUE_FACT_ID,
         GROSS_AMOUNT,TAX_AMOUNT,DETAILS_JSON,REQUEST_KEY,CREATE_USER,CREATE_TIME)
        VALUES (:id,:storeId,:distributorId,:orderId,:returnId,:kind,:invoiceNo,:date,:blueId,:gross,:tax,:data,:requestKey,:actor,NOW(3))`,
        {transaction,replacements:{...fact,id,storeId:state.storeId,distributorId:state.distributorId,orderId:state.order.orderId,
          gross:money(summary.gross),tax:money(summary.tax),data:JSON.stringify(fact),requestKey,actor:user.name||String(user.staffId)}});
      if(fact.returnId) await syncReturn(state,fact,user,transaction);
      await recordBusinessAction({businessType:'sales_invoice_fact',businessId:state.order.orderId,
        businessNo:before.returnNo||before.orderNo,action:fact.kind,user,comment:fact.evidence,
        detail:{id,orderId:state.order.orderId,returnId:fact.returnId,from:before.status,previous:before.records,record:fact},transaction});
      ctx.body={code:0,message:'已登记票据依据，未执行开票、红冲或退款'};
    });
  } catch(error) {
    if(error.name==='SequelizeUniqueConstraintError' || error.original?.code==='ER_DUP_ENTRY') fail('票号或本次请求已登记，请核对原记录');
    throw error;
  }
}
module.exports={detail,register,loadFacts,preview,syncReturn};
