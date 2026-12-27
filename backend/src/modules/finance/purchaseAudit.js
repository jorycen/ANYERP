'use strict';
const {QueryTypes}=require('sequelize');
const {validateStored}=require('../purchase/purchaseBasis');

function inspect(requests) {
  const issues=[];
  for (const r of requests) {
    try {
      validateStored(r,r.items);
    } catch (error) {
      if (error.code!=='PURCHASE_BASIS_INVALID') throw error;
      issues.push({entryNo:r.request_no,businessDate:r.createdDay,createdDay:r.createdDay,
        owner:'采购、财务',deadline:'入库或付款前',reason:error.message,kind:'purchase',
        legacy:r.purchase_basis_version==null});
    }
  }
  return issues;
}
async function scan(month,scope=null) {
  if(scope && (!scope.owners.length || !scope.stores.length)) return [];
  const {sequelize}=require('../../models');
  const rows=await sequelize.query(`SELECT p.REQUEST_ID request_id,p.REQUEST_NO request_no,
    p.SUPPLIER_ID supplier_id,p.DISTRIBUTOR_ID distributor_id,p.PURCHASE_BASIS_VERSION purchase_basis_version,
    p.QUOTE_TAX_MODE quote_tax_mode,p.AGREED_TAX_RATE agreed_tax_rate,p.INVOICE_TYPE invoice_type,
    p.TOTAL_AMOUNT total_amount,p.ACTUAL_TOTAL actual_total,p.REBATE_DEDUCTION rebate_deduction,
    DATE_FORMAT(p.CREATE_TIME,'%Y-%m-%d') createdDay,
    i.ITEM_ID itemId,i.SOURCE_SN_ID source_sn_id,i.UNIT_PRICE unit_price,i.QUANTITY quantity,i.SUBTOTAL subtotal,i.ZERO_COST_PROOF zero_cost_proof
    FROM T_PURCHASE_REQUEST p LEFT JOIN T_PURCHASE_REQUEST_ITEM i ON i.REQUEST_ID=p.REQUEST_ID
    WHERE p.STATUS IN ('approved','pending') AND p.CREATE_TIME>=:start
    AND p.CREATE_TIME<DATE_ADD(:start,INTERVAL 1 MONTH)
    ${scope?'AND p.STORE_ID IN (:stores) AND p.DISTRIBUTOR_ID IN (:owners)':''}
    ORDER BY p.REQUEST_ID,i.ITEM_ID`,{type:QueryTypes.SELECT,replacements:{start:month+'-01',...scope}});
  const requests=new Map();
  for(const {itemId,source_sn_id,unit_price,quantity,subtotal,zero_cost_proof,...r} of rows) {
    if(!requests.has(r.request_id))requests.set(r.request_id,{...r,items:[]});
    if(itemId!=null)requests.get(r.request_id).items.push({request_id:r.request_id,item_id:itemId,source_sn_id,unit_price,quantity,subtotal,zero_cost_proof});
  }
  return inspect(requests.values());
}

// Read-only. No automatic edits, external notifications or individual document data in logs.
let timer;
function schedule(){
  if(timer)return;
  let running=false,completed;
  const tick=async()=>{
    const day=new Date(Date.now()+8*3600000).toISOString().slice(0,10);
    if(running || completed===day)return;
    running=true;
    try{
      const month=day.slice(0,7);
      const previous=new Date(Date.parse(month+'-01')-86400000).toISOString().slice(0,7);
      for(const period of [previous,month]){
        const issues=await scan(period);
        const missingVersion=issues.filter(r=>r.legacy).length;
        const expenses=await require('./evidenceQueue').pending(period);
        console.info('[PurchaseAudit]',{period,missingVersion,invalidBasis:issues.length-missingVersion,pendingExpenses:expenses.length});
      }
      completed=day;
    }catch(error){
      console.error('[PurchaseAudit] 只读巡检失败，下次重试',error.name);
    }finally{running=false}
  };
  timer=setInterval(tick,15*60*1000);
  timer.unref?.();
  void tick();
}
module.exports={inspect,scan,schedule};
