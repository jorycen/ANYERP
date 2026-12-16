// Financial cost moves within the original acquisition. No new purchase or input VAT.
const M = require('../../models');
const { saleSql } = require('./commissionDates');
const { recordBusinessAction } = require('../../utils/businessActionLog');
const { canAccessDistributor } = require('../../utils/distributorScope');
const { Op } = require('sequelize');
const hash = data => require('node:crypto').createHash('sha256').update(JSON.stringify(data)).digest('hex');
const cents = v => v == null || !/^\d+(\.\d{1,2})?$/.test(String(v)) ? null : Math.round(Number(v)*100);
const payload = r => typeof r.payload_json==='string' ? JSON.parse(r.payload_json) : r.payload_json;
const kind = 'SALES_COMPONENT_RECOVERY';
const select = (sql,replacements,transaction) => M.sequelize.query(sql,{type:'SELECT',replacements,transaction});

function preview(receipt, sources, components, siblings) {
  const data = payload(receipt);
  const blockers = new Set(), groups = new Map(), lines = [], seen = new Set();
  let total = 0;
  for (const part of data.items) {
    const id = String(part.orderItemId);
    const source = sources.find(x=>String(x.itemId)===id);
    const matches = components.filter(x=>String(x.id)===String(part.inboundItemId));
    const actual = matches[0];
    const unit = cents(part.recoveryUnitCost), qty = Number(part.quantity);
    if (sources.filter(x=>String(x.itemId)===id).length!==1 || !source || source.productId!==part.sourceProductId || source.storeId!==receipt.store_id ||
        !['已归档','archived','completed'].includes(source.state) || !source.day ||
        source.quantity!=1 || source.costStatus!=='ready' || cents(source.cost)==null ||
        source.costSource==='sales_component_recovery_value') blockers.add('原单商品、数量或成本需复核');
    if (seen.has(part.inboundItemId) || matches.length!==1 || actual?.productId!==part.productId ||
        !Number.isSafeInteger(qty) || qty<1 || unit==null || cents(actual?.cost)!==unit ||
        Number(actual?.qty)!==qty || (part.needSn && (!actual?.snId || actual.snCode!==part.snCode || qty!==1)))
      blockers.add('回收明细与审批或入库记录不一致');
    seen.add(part.inboundItemId);
    if (source?.closed || actual?.closed) blockers.add('涉及已关账月份，请在开放月份登记调整');
    if (source?.reviewed || actual?.reviewed) blockers.add('已有财务核实记录，请先核对原凭据');
    if (source?.returned || actual?.returned) blockers.add('关联退货，须先核对冲销');
    if (actual?.otherStore) blockers.add('再销售涉及其他门店，需跨店复核');
    if (actual?.soldId && (actual.costSource!=='sales_component_recovery_value' || actual.soldQty!=qty ||
        cents(actual.soldCost)!==unit || !actual.saleDay)) blockers.add('再销售成本或批次需复核');
    const amount = unit*qty;
    total += amount;
    if (!groups.has(id)) {
      const prior = siblings.filter(s=>s.receipt_id!==receipt.receipt_id)
        .flatMap(s=>payload(s).allocation?.sources || []).filter(s=>String(s.itemId)===id)
        .reduce((n,s)=>n+s.amountCents,0);
      groups.set(id,{itemId:id,name:source?.name,beforeCents:cents(source?.cost)==null?null:cents(source.cost)-prior,amountCents:0,day:source?.day});
    }
    groups.get(id).amountCents+=amount;
    lines.push({inboundItemId:part.inboundItemId,sourceItemId:id,productId:part.productId,
      name:part.productName,quantity:qty,unitCost:unit==null?null:unit/100,amount:amount/100,
      soldNo:actual?.otherStore?null:actual?.soldNo,soldId:actual?.otherStore?null:actual?.soldId,saleDay:actual?.otherStore?null:actual?.saleDay,
      needSn:Boolean(part.needSn)});
  }
  const originals=[...groups.values()].map(g=>({...g,before:g.beforeCents==null?null:g.beforeCents/100,
    after:g.beforeCents==null?null:(g.beforeCents-g.amountCents)/100,amount:g.amountCents/100}));
  if (!lines.length || components.length!==lines.length || total!==cents(receipt.total_amount)) blockers.add('回收总额或数量不一致');
  if (originals.some(g=>g.beforeCents==null || g.beforeCents<g.amountCents)) blockers.add('原商品可分摊成本不足');
  const result={receiptId:receipt.receipt_id,receiptNo:receipt.receipt_no,storeId:receipt.store_id,orderNo:receipt.order_no,
    total:total/100,sources:originals,lines,blocker:[...blockers].join('，')};
  return {...result,token:hash(result)};
}

async function inspect(row,siblings,t) {
  const checks = alias => `EXISTS(SELECT 1 FROM T_FINANCIAL_PROFIT_PERIOD WHERE MONTH_KEY=DATE_FORMAT(${saleSql(alias)},'%Y-%m')) closed,
    EXISTS(SELECT 1 FROM T_FINANCIAL_PROFIT_REVIEW WHERE EVENT_KEY=CONCAT('sale:',${alias}.ORDER_ID)) reviewed,
    EXISTS(SELECT 1 FROM T_SALES_RETURN_REQUEST rr WHERE rr.ORDER_ID=${alias}.ORDER_ID AND rr.STATUS NOT IN ('cancelled','rejected')) returned`;
  const sources=await select(`SELECT i.ITEM_ID itemId,i.PRODUCT_ID productId,i.PRODUCT_NAME name,i.QUANTITY quantity,
    o.ORDER_STATUS state,o.STORE_ID storeId,DATE_FORMAT(${saleSql()},'%Y-%m-%d') day,
    p.PURCHASE_COST_AMOUNT cost,p.COST_SOURCE costSource,p.COST_STATUS costStatus,${checks('o')}
    FROM T_ORDER o JOIN T_ORDER_ITEM i ON i.ORDER_ID=o.ORDER_ID LEFT JOIN T_PRODUCT_SETTLEMENT_ITEM p ON p.SOURCE_ORDER_ITEM_ID=i.ITEM_ID
    WHERE o.ORDER_ID=:id AND o.IS_DELETED=0`,{id:row.order_id},t);
  const components=await select(`SELECT d.ITEM_ID id,d.PRODUCT_ID productId,d.RECEIVED_QUANTITY qty,d.UNIT_PRICE cost,d.SN_ID snId,d.SN_CODE snCode,
    s.soldId,s.soldQty,s.soldNo,s.otherStore,s.saleDay,s.closed,s.reviewed,s.returned,s.costSource,s.soldCost
    FROM T_INBOUND_ITEM d JOIN T_INBOUND h ON h.INBOUND_ID=d.INBOUND_ID
    LEFT JOIN (SELECT i.SN_ID sn,i.PRODUCT_ID prod,i.ITEM_ID soldId,i.QUANTITY soldQty,o.ARCHIVE_TIME archivedAt,o.ORDER_NO soldNo,o.STORE_ID<>:store otherStore,
      p.COST_SOURCE costSource,p.PURCHASE_UNIT_COST soldCost,DATE_FORMAT(${saleSql()},'%Y-%m-%d') saleDay,${checks('o')}
      FROM T_ORDER_ITEM i JOIN T_ORDER o ON o.ORDER_ID=i.ORDER_ID LEFT JOIN T_PRODUCT_SETTLEMENT_ITEM p ON p.SOURCE_ORDER_ITEM_ID=i.ITEM_ID
      WHERE o.IS_DELETED=0 AND o.ORDER_STATUS IN ('已归档','completed','archived','returned','return_pending','已退单')) s
    ON s.sn=d.SN_ID AND s.prod=d.PRODUCT_ID AND s.archivedAt>=h.RECEIVE_TIME WHERE h.STATUS='completed' AND h.INBOUND_ID=:id AND h.SOURCE_NO=:no AND h.STORE_ID=:store AND h.SOURCE_TYPE=:kind`,
    {id:row.inbound_id,no:row.receipt_no,store:row.store_id,kind},t);
  return preview(row,sources,components,siblings);
}
async function persist(row,plan,user,reason,automatic,transaction) {
  const allocation={...plan,automatic,reason,at:new Date().toISOString()};
  await row.update({payload_json:JSON.stringify({...payload(row),allocation}),update_time:new Date()},{transaction});
  await recordBusinessAction({businessType:'non_purchase_receipt',businessId:row.receipt_id,businessNo:row.receipt_no,
    action:'allocate_recovery_cost',user,comment:reason,detail:allocation,transaction});
}
async function automatic(row,user,t) {
  if (row.source_type!==kind || payload(row).allocation) return;
  await M.Store.findByPk(row.store_id,{transaction:t,lock:t.LOCK.UPDATE});
  const siblings=await M.NonPurchaseReceipt.findAll({where:{order_id:row.order_id,status:'received',source_type:kind},transaction:t,lock:t.LOCK.UPDATE});
  const plan=await inspect(row,siblings,t);
  if (plan.blocker) return;
  // Inbound may have opened a repeatable-read snapshot before it obtained the
  // store lock. Recheck concurrent close and review using current reads.
  const months=[...new Set(plan.sources.map(s=>s.day.slice(0,7)))];
  const frozen=await select('SELECT MONTH_KEY FROM T_FINANCIAL_PROFIT_PERIOD WHERE MONTH_KEY IN (:months) FOR UPDATE',{months},t);
  const reviewed=await select('SELECT EVENT_KEY FROM T_FINANCIAL_PROFIT_REVIEW WHERE EVENT_KEY=:key FOR UPDATE',{key:'sale:'+row.order_id},t);
  if (!frozen.length && !reviewed.length) await persist(row,plan,user,'按审批及验收入库明细转移原商品成本',true,t);
}
async function list(user,stores) {
  if (!stores.length) return [];
  const receipts=await M.NonPurchaseReceipt.findAll({where:{store_id:{[Op.in]:stores},source_type:kind,status:'received'},order:[['create_time','DESC']]});
  const result=[];
  for (const r of receipts) {
    if (!canAccessDistributor(user,r.distributor_id)) continue;
    const saved=payload(r).allocation;
    if(saved) {result.push({...saved,confirmed:true});continue}
    const plan=await inspect(r,receipts.filter(x=>x.order_id===r.order_id));
    result.push(plan);
  }
  return result;
}
async function confirm(body,user,t) {
  const reason=String(body.reason||'').trim();
  if(reason.length<2 || reason.length>512) throw Object.assign(Error('请填写2至512字的确认依据'),{status:400});
  const row=await M.NonPurchaseReceipt.findOne({where:{receipt_id:body.receiptId,store_id:body.storeId,status:'received',source_type:kind},transaction:t,lock:t.LOCK.UPDATE});
  if (!row || !canAccessDistributor(user,row.distributor_id)) throw Object.assign(Error('无权处理此单'),{status:403});
  if(payload(row).allocation) throw Object.assign(Error('已确认，请刷新'),{status:409});
  const siblings=await M.NonPurchaseReceipt.findAll({where:{order_id:row.order_id,status:'received',source_type:kind},transaction:t,lock:t.LOCK.UPDATE});
  const plan=await inspect(row,siblings,t);
  if(plan.blocker || !body.token || plan.token!==body.token) throw Object.assign(Error(plan.blocker||'依据已变化，请刷新后重新确认'),{status:409});
  await persist(row,plan,user,reason,false,t);
}
async function attach(rows,transaction) {
  if (!rows.length) return;
  const receipts = await select(`SELECT r.ORDER_ID sourceId,r.RECEIPT_NO receiptNo,r.PAYLOAD_JSON data,d.ITEM_ID inboundItemId,
    d.SN_ID snId,d.PRODUCT_ID productId,h.RECEIVE_TIME received FROM T_NON_PURCHASE_RECEIPT r JOIN T_INBOUND h ON h.INBOUND_ID=r.INBOUND_ID
    JOIN T_INBOUND_ITEM d ON d.INBOUND_ID=r.INBOUND_ID WHERE r.SOURCE_TYPE=:kind AND r.STATUS='received'
      AND r.STORE_ID IN (:stores)`,{kind,stores:[...new Set(rows.map(r=>r.storeId))]},transaction);
  const byItem=new Map(),bySn=new Map(),byOrigin=new Map(),processed=new Set();
  for(const r of receipts) {
    const data=typeof r.data==='string'?JSON.parse(r.data):r.data;
    const allocation=data.allocation;
    if(!processed.has(r.receiptNo)) {
      processed.add(r.receiptNo);
      for (const source of allocation?.sources || data.items) {
        const key=String(allocation ? source.itemId : source.orderItemId);
        const info=byItem.get(key)||{amount:0,pending:false,tokens:[]};
        if (!allocation) info.pending=true;
        else {info.amount+=source.amountCents;info.tokens.push(allocation.token)}
        byItem.set(key,info);
      }
    }
    const part=allocation?.lines.find(l=>String(l.inboundItemId)===String(r.inboundItemId) && l.productId===r.productId);
    if(!part) continue;
    const entry={unitCost:part.unitCost,token:allocation.token,quantity:part.quantity,received:r.received,productId:r.productId};
    if(r.snId) {
      const key=r.snId+'|'+r.productId;
      bySn.set(key,bySn.has(key)?null:entry);
    }
    byOrigin.set('recovery:'+r.receiptNo+':'+r.inboundItemId,entry);
  }
  for(const row of rows) {
    const out=byItem.get(String(row.itemId));
    if(out) {
      row.recoveryOut=out.amount/100;
      row.recoveryPending=out.pending;
      row.recoveryHash=hash(out.tokens.sort());
    }
    if(row.purchaseCostSource!=='sales_component_recovery_value') continue;
    const sn=row.stockSnId && bySn.get(row.stockSnId+'|'+row.stockProductId);
    if(sn && new Date(row.archiveTime)>=new Date(sn.received) && Number(row.quantity)===1 && sn.quantity===1 && cents(row.purchaseUnitCost)===cents(sn.unitCost)) {
      row.allocatedRecoveryCost=sn.unitCost;row.recoveryHash=sn.token;
    } else if(!row.stockSnId) {
      const details=typeof row.frozenPricingDetails==='string'?JSON.parse(row.frozenPricingDetails||'[]'):row.frozenPricingDetails;
      const layers=Array.isArray(details)&&details.find(l=>String(l.itemId)===String(row.itemId))?.purchaseTaxBasis?.layers;
      if(Array.isArray(layers) && layers.length && layers.reduce((n,l)=>n+l.quantity,0)===Number(row.quantity) &&
        layers.every(l=>byOrigin.get(l.origin)?.productId===row.stockProductId && byOrigin.has(l.origin) && !l.estimated && l.quantity>0 && l.quantity<=byOrigin.get(l.origin).quantity && l.unitCost===byOrigin.get(l.origin).unitCost)) {
        row.allocatedRecoveryCost=layers.reduce((n,l)=>n+cents(l.unitCost)*l.quantity,0)/100/row.quantity;
        row.recoveryHash=hash(layers.map(l=>byOrigin.get(l.origin).token));
      }
    }
  }
}
module.exports={attach,preview,inspect,list,automatic,confirm};
