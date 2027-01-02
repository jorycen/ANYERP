const crypto = require('node:crypto');
const { Op,literal } = require('sequelize');
const M = require('../../models');
const { getUserRoles } = require('../../middleware/permission');
const { canAccessDistributor } = require('../../utils/distributorScope');
const { recordBusinessAction, listBusinessActions } = require('../../utils/businessActionLog');
const { _test: { summarizeProductSettlementItems, normalizePricingDetails } } = require('./productSettlement');
const money = value => Math.round(Number(value || 0) * 100) / 100;
function plain(row) { return row?.toJSON ? row.toJSON() : { ...row }; }
function assertPermission(ctx) {
  if (!getUserRoles(ctx.state.user).some(role => ['boss', 'admin', 'finance'].includes(role))) ctx.throw(403, '仅财务或管理员可补录已售商品采购成本');
}
// Fetch the same guard in preview and in the write transaction. Locking the
// store first serializes confirmation against financial close and review.
function periodGuard() {
  const posted=require('./commissionDates').financialSaleSql();
  const locked=date=>`(${date} IS NULL OR EXISTS(SELECT 1 FROM T_FINANCIAL_PROFIT_PERIOD p
        WHERE p.MONTH_KEY=DATE_FORMAT(${date},'%Y-%m')) OR EXISTS(SELECT 1 FROM T_EXPENSE_ACCOUNTING_PERIOD ep
        WHERE ep.DISTRIBUTOR_ID=s.DISTRIBUTOR_ID AND ep.MONTH_KEY=DATE_FORMAT(${date},'%Y-%m') AND ep.STATUS<>'open'))`;
  return literal(`(SELECT CASE
    WHEN ps.STORE_ID<>o.STORE_ID OR s.DISTRIBUTOR_ID IS NULL OR
      (ps.DISTRIBUTOR_ID IS NOT NULL AND ps.DISTRIBUTOR_ID<>s.DISTRIBUTOR_ID) THEN '门店或经营主体不一致'
    WHEN ${locked(posted)} OR ${locked('ps.BUSINESS_DATE')} THEN '销售或产品结算期间缺失或已锁定'
    WHEN EXISTS(SELECT 1 FROM T_FINANCIAL_PROFIT_REVIEW f WHERE f.EVENT_KEY=CONCAT('sale:',o.ORDER_ID))
      THEN '原销售已有财务核实，须走独立复核'
    WHEN EXISTS(SELECT 1 FROM T_SALES_RETURN_REQUEST req LEFT JOIN T_PRODUCT_SETTLEMENT_ADJUSTMENT adj
        ON adj.SOURCE_RETURN_ID=req.RETURN_ID AND adj.SOURCE_ORDER_ID=o.ORDER_ID
      WHERE req.ORDER_ID=o.ORDER_ID AND req.STATUS IN ('pending','approved','completed') AND
        (req.STATUS<>'completed' OR adj.ADJUSTMENT_ID IS NULL)) THEN '退货未完成或缺关联产品结算'
    WHEN EXISTS(SELECT 1 FROM T_PRODUCT_SETTLEMENT_ADJUSTMENT a
      LEFT JOIN T_SALES_RETURN_REQUEST r ON r.RETURN_ID=a.SOURCE_RETURN_ID AND r.ORDER_ID=a.SOURCE_ORDER_ID AND r.STATUS='completed'
      LEFT JOIN (SELECT RETURN_ID,MIN(CREATE_TIME) posted FROM T_SALES_RETURN_GROSS_PROFIT GROUP BY RETURN_ID) g ON g.RETURN_ID=a.SOURCE_RETURN_ID
      WHERE a.SOURCE_ORDER_ID=o.ORDER_ID AND (a.STORE_ID<>o.STORE_ID OR r.RETURN_ID IS NULL OR
        (a.DISTRIBUTOR_ID IS NOT NULL AND a.DISTRIBUTOR_ID<>s.DISTRIBUTOR_ID) OR
        ${locked('a.BUSINESS_DATE')} OR ${locked('g.posted')} OR
        EXISTS(SELECT 1 FROM T_FINANCIAL_PROFIT_REVIEW rf WHERE rf.EVENT_KEY=CONCAT('return:',a.SOURCE_RETURN_ID))))
      THEN '关联退货断链、已核实或期间已锁定'
    ELSE 'open' END FROM T_ORDER o JOIN T_STORE s ON s.STORE_ID=o.STORE_ID
    JOIN T_PRODUCT_SETTLEMENT_ORDER ps ON ps.SOURCE_ORDER_ID=o.ORDER_ID WHERE o.ORDER_ID=\`Order\`.ORDER_ID)`);
}
async function accessibleSettlement(ctx, transaction, checkPeriod=true) {
  const settlement = await M.ProductSettlementOrder.findByPk(ctx.params.settlementId, { transaction, ...(transaction ? { lock: transaction.LOCK.UPDATE } : {}) });
  if (!settlement) ctx.throw(404, '产品端销售结算单不存在');
  const user = ctx.state.user, ids = (user.accessibleStoreIds || []).map(String);
  const lock=transaction ? { lock:transaction.LOCK.UPDATE } : {};
  const store = await M.Store.findByPk(settlement.store_id, { transaction,...lock });
  if (!store || (!ids.includes('*') && !ids.includes(String(settlement.store_id))) || !canAccessDistributor(user, store.distributor_id)) ctx.throw(403, '无权补录此门店的产品成本');
  const order = await M.Order.findByPk(settlement.source_order_id, { transaction,...lock,
    ...(checkPeriod ? {attributes:{include:[[periodGuard(),'period_guard']]}}:{}) });
  if (!order || Number(order.is_deleted) === 1 || !['已归档','completed','archived','returned','已退单','return_pending'].includes(order.order_status)) ctx.throw(409, '仅可补录有效已归档销售的产品成本');
  const guard=order.get ? order.get('period_guard') : order.period_guard;
  if(checkPeriod && guard!=='open')
    ctx.throw(409,guard||'原销售与结算关系不完整，无法补录');
  return settlement;
}
function validateInput(body) {
  const items = body.items;
  if (!Array.isArray(items) || !items.length || items.length > 200) throw Object.assign(new Error('每次请选择1至200项待补成本商品'), { status: 400 });
  const seen = new Set();
  return items.map(item => {
    const id = String(item.itemId || '');
    if (!id || seen.has(id)) throw Object.assign(new Error('商品明细重复或缺少编号'), { status: 400 });
    seen.add(id);
    if (typeof item.unitCost === 'boolean' || item.unitCost === null || item.unitCost === undefined || !/^\d{1,9}(\.\d{1,2})?$/.test(String(item.unitCost))) throw Object.assign(new Error('采购单价须为非负金额，最多两位小数'), { status: 400 });
    if (Number(item.unitCost) === 0 && item.confirmZero !== true) throw Object.assign(new Error('零元采购成本须明确勾选确认'), { status: 400 });
    return { itemId: id, unitCost: money(item.unitCost), confirmZero: item.confirmZero === true };
  });
}
function updatedItem(item, input, pricingDetail) {
  const cost = input.unitCost;
  const rawPricing = pricingDetail?.unitPricing ?? pricingDetail?.unit_pricing;
  const frozenPricingKnown = rawPricing !== null && rawPricing !== undefined && String(rawPricing).trim() !== '' && Number.isFinite(Number(rawPricing)) && Number(rawPricing) >= 0 && !String(pricingDetail?.source || '').startsWith('missing_');
  const pickup = item.product_price_source === 'missing_purchase_price' && cost === 0;
  const priceKnown = frozenPricingKnown || pickup || (item.product_price_source &&
    !item.product_price_source.startsWith('missing_') && require('../../utils/costKnowledge').costAmount(item.product_unit_price) !== null) || Number(item.product_unit_price) > 0;
  const preservePrice = item.product_price_source && !item.product_price_source.startsWith('missing_') &&
    require('../../utils/costKnowledge').costAmount(item.product_unit_price) !== null;
  const price = preservePrice ? money(item.product_unit_price) : frozenPricingKnown ? money(rawPricing) : pickup ? cost : money(item.product_unit_price);
  return { ...item, purchase_unit_cost: cost, purchase_cost_amount: money(cost * Number(item.quantity)),
    product_unit_price: price, cost_status: priceKnown ? 'ready' : 'pending', cost_method: 'manual_sold_cost',
    cost_source: 'manual_sold_cost', gross_profit_amount: priceKnown ? money((price - cost) * Number(item.quantity)) : 0 };
}
function summaryPatch(items) {
  const summary = summarizeProductSettlementItems(items);
  return { product_pricing_amount: summary.productPricingAmount, purchase_cost_amount: summary.purchaseCostAmount,
    gross_profit_amount: summary.grossProfitAmount, cost_pending_amount: Math.abs(summary.costPendingAmount), status: summary.status };
}
async function selection(ctx, transaction, confirmation) {
  const input = validateInput(ctx.request.body || {});
  const settlement = await accessibleSettlement(ctx, transaction);
  const options = { transaction, ...(transaction ? { lock: transaction.LOCK.UPDATE } : {}) };
  const items = await M.ProductSettlementItem.findAll({ where: { settlement_id: settlement.settlement_id }, order: [['settlement_item_id', 'ASC']], ...options });
  const snapshot = await M.OrderGrossProfit.findOne({ where: { order_id: settlement.source_order_id }, ...options });
  if(require('../sales/historicalImportProfit').isProtected(snapshot)) ctx.throw(409,'历史导入毛利已保护，不能用经营结算价补实际采购成本');
  const pricing = normalizePricingDetails(snapshot);
  const byId = new Map(items.map(item => [String(item.settlement_item_id), item]));
  const changes = input.map(incoming => {
    const item = byId.get(incoming.itemId);
    if (!item) ctx.throw(400, '补录商品不属于当前结算单');
    const detail=pricing.get(String(item.source_order_item_id));
    if (confirmation && (item.cost_source!=='missing_sale_cost' || item.product_id!==confirmation.before.product_id ||
        !matchesBasis([detail].filter(Boolean),item.source_order_item_id,item.quantity,confirmation.before)))
      ctx.throw(409,'锁定后的销售成本来源不匹配');
    if(item.cost_source==='sales_component_recovery_value' || detail?.nonPurchaseSource==='SALES_COMPONENT_RECOVERY' ||
       detail?.recoveryFinancialAllocationPending) ctx.throw(409,'拆机回收须在回收成本确认中分摊，不能登记外购成本');
    if(detail?.purchasePriceKnown===true && detail.purchasePrice!=null) ctx.throw(409,'原销售行已有已确认采购成本，需先查明结算差异');
    if (require('./zeroSettlement').resolveZero(plain(item)).cost_status === 'ready' || Number(item.purchase_unit_cost) > 0 || item.cost_source === 'manual_sold_cost') ctx.throw(409, '该商品已有采购成本或已补录，请刷新，不能覆盖已确认成本');
    const after=updatedItem(plain(item),incoming,detail);
    if (confirmation?.after.invoice_type==='收据') after.cost_method='manual_sold_cost_untaxed';
    return {item,before:plain(item),after};
  });
  const afterItems = items.map(item => changes.find(change => change.item === item)?.after || plain(item));
  const adjustments = await M.ProductSettlementAdjustment.findAll({ where: { source_order_id: settlement.source_order_id }, order: [['adjustment_id', 'ASC']], ...options });
  const returnItems = adjustments.length ? await M.ProductSettlementAdjustmentItem.findAll({ where: { adjustment_id: { [Op.in]: adjustments.map(row => row.adjustment_id) } }, order: [['adjustment_item_id', 'ASC']], ...options }) : [];
  if(adjustments.some(a=>!returnItems.some(r=>r.adjustment_id===a.adjustment_id))) ctx.throw(409,'退货结算明细缺失，请先核对关联');
  for(const change of changes) {
    const matches=returnItems.filter(item=>String(item.source_order_item_id)===String(change.before.source_order_item_id));
    if(matches.some(item=>item.cost_status==='ready' || Number(item.quantity)>=0 || Number(item.purchase_unit_cost)>0) ||
       matches.reduce((n,item)=>n+Math.abs(Number(item.quantity)),0)>Number(change.before.quantity))
      ctx.throw(409,'退货已有有效成本或退回数量冲突，不能覆盖');
  }
  const returnChanges = returnItems.map(item => {
    const sale = changes.find(change => String(change.before.source_order_item_id) === String(item.source_order_item_id));
    if (!sale) return { item, before: plain(item), after: plain(item) };
    const quantity = Number(item.quantity);
    return { item, before: plain(item), after: { ...plain(item), purchase_unit_cost: sale.after.purchase_unit_cost,
      purchase_cost_amount: money(sale.after.purchase_unit_cost * quantity), product_unit_price: sale.after.product_unit_price,
      product_pricing_amount: money(sale.after.product_unit_price * quantity), cost_status: sale.after.cost_status,
      cost_method: sale.after.cost_method, gross_profit_amount: sale.after.cost_status === 'ready' ? money((sale.after.product_unit_price - sale.after.purchase_unit_cost) * quantity) : 0 } };
  });
  const result = { settlementId: settlement.settlement_id, sourceOrderNo: settlement.source_order_no,
    before: plain(settlement), after: { ...plain(settlement), ...summaryPatch(afterItems) },
    items: changes.map(change => ({ itemId: change.before.settlement_item_id, productName: change.before.product_name,
      snCode: change.before.sn_code, quantity: change.before.quantity, before: change.before, after: change.after,
      warning: change.after.cost_status !== 'ready' ? '原单缺少可确认的结算定价，采购成本可保存，但该商品仍待核对定价' : '' })),
    returns: adjustments.map(row => ({ adjustmentId: row.adjustment_id, adjustmentNo: row.adjustment_no,
      before: plain(row), after: { ...plain(row), ...summaryPatch(returnChanges.filter(change => change.before.adjustment_id === row.adjustment_id).map(change => change.after)) } })) };
  const previewHash = crypto.createHash('sha256').update(JSON.stringify({ input,result,pricing:[...pricing],
    allItems:items.map(plain),returnItems:returnItems.map(plain) })).digest('hex');
  return { settlement, changes, returnChanges, adjustments, result, previewHash };
}
async function preview(ctx) {
  assertPermission(ctx);
  const { result, previewHash } = await selection(ctx);
  ctx.body = { code: 0, data: { ...result, previewHash } };
}
async function persist(selected,user,reason,transaction,evidence={}) {
  const fields = ['purchase_unit_cost','purchase_cost_amount','product_unit_price','cost_status','cost_method','cost_source','gross_profit_amount'];
  for (const change of selected.changes) await change.item.update(Object.fromEntries(fields.map(key => [key, change.after[key]])), { transaction });
  await selected.settlement.update({ ...summaryPatch(selected.result.items.length ? (await M.ProductSettlementItem.findAll({ where: { settlement_id: selected.settlement.settlement_id }, transaction, raw: true })) : []), update_time: new Date() }, { transaction });
  for (const change of selected.returnChanges) {
    if (JSON.stringify(change.before) === JSON.stringify(change.after)) continue;
    const returnFields = fields.filter(key => key !== 'cost_source').concat('product_pricing_amount');
    await change.item.update(Object.fromEntries(returnFields.map(key => [key, change.after[key]])), { transaction });
  }
  for (const adjustment of selected.adjustments) {
    const row = selected.result.returns.find(row => row.adjustmentId === adjustment.adjustment_id);
    await adjustment.update(Object.fromEntries(['product_pricing_amount','purchase_cost_amount','gross_profit_amount','cost_pending_amount','status'].map(key => [key, row.after[key]])), { transaction });
  }
  await recordBusinessAction({ businessType: 'product_cost_supplement', businessId: selected.settlement.settlement_id,
    businessNo: selected.settlement.settlement_no, action: 'supplement_sold_purchase_cost', user,
    comment: reason, detail: { ...selected.result, ...evidence }, transaction });
}

function matchesBasis(details,itemId,qty,before) {
  const records=typeof details==='string'?JSON.parse(details):details;
  const line=Array.isArray(records)&&records.find(x=>String(x.itemId??x.item_id)===String(itemId));
  const basis=line?.inventoryFoundation;
  if (before.entity_type==='sn_cycle' && line?.snCode && line.snCode===before.sn_code &&
    basis?.basisId===before.basis_id && Number(basis.revision)===Number(before.revision) &&
    Number(qty)===1 && line.purchasePriceKnown===false) return true;
  const layers=require('./salesContribution').layersFor(records,itemId);
  return layers.length>0 && layers.every(l=>l.basisId===before.basis_id && Number(l.revision)===Number(before.revision)
    && l.valuation==='moving_average' && (l.unitCost==null || l.estimated===true)
    && Number.isSafeInteger(l.quantity) && l.quantity>0) && layers.reduce((s,l)=>s+l.quantity,0)===Number(qty);
}

// Called inside the inventory confirmation transaction. The locked sale snapshot must
// identify exactly the version being confirmed. Current SKU prices are never evidence.
async function onConfirmation(before,after,user,transaction) {
  const outcome={updated:[],skipped:[]};
  if (!getUserRoles(user).some(role=>['boss','admin','finance'].includes(role)))
    return {...outcome,reason:'需财务权限复核'};
  const rows=await M.sequelize.query(`SELECT h.SETTLEMENT_ID sid,i.SETTLEMENT_ITEM_ID iid,
    i.SOURCE_ORDER_ITEM_ID itemId,i.QUANTITY qty,g.PRODUCT_PRICING_DETAILS details
    FROM T_PRODUCT_SETTLEMENT_ITEM i JOIN T_PRODUCT_SETTLEMENT_ORDER h ON h.SETTLEMENT_ID=i.SETTLEMENT_ID
    JOIN T_ORDER_GROSS_PROFIT g ON g.ORDER_ID=h.SOURCE_ORDER_ID AND g.SNAPSHOT_STATUS='final'
    WHERE h.STATUS='cost_pending' AND i.COST_STATUS='pending' AND i.COST_SOURCE='missing_sale_cost'
    AND i.PRODUCT_ID=:product AND i.PRODUCT_PRICE_SOURCE NOT LIKE 'missing%'
    ORDER BY h.SETTLEMENT_ID,i.SETTLEMENT_ITEM_ID`,
    {type:require('sequelize').QueryTypes.SELECT,replacements:{product:before.product_id},transaction});
  const groups=new Map();
  for(const row of rows) {
    if (!matchesBasis(row.details,row.itemId,row.qty,before)) {
      if (JSON.stringify(row.details).includes(before.basis_id))
        outcome.skipped.push({reason:'销售快照版本不一致或同一销售行存在多个来源，需逐行核实'});
      continue;
    }
    if(!groups.has(row.sid)) groups.set(row.sid,[]);
    groups.get(row.sid).push({itemId:row.iid,unitCost:after.purchase_cost,confirmZero:Number(after.purchase_cost)===0});
  }
  for (const [settlementId,items] of groups) {
    const ctx={params:{settlementId},state:{user},request:{body:{items}},
      throw(status,message){throw Object.assign(new Error(message),{status});}};
    let selected;
    try { selected=await selection(ctx,transaction,{before,after}); }
    catch(err) {
      if (![403,409].includes(err.status)) throw err;
      outcome.skipped.push(err.status===403?{reason:'关联销售超出授权范围'}:{settlementId,reason:err.message});
      continue;
    }
    if (selected.settlement.status!=='cost_pending' || selected.changes.some(c=>
        c.before.product_id!==before.product_id || c.after.cost_status!=='ready')) {
      outcome.skipped.push({settlementId,reason:'结算状态或商品已变化'});
      continue;
    }
    await persist(selected,user,'库存档案确认联动：'+after.reason,transaction,
      {basisId:before.basis_id,fromRevision:before.revision,toRevision:after.revision});
    outcome.updated.push(settlementId);
  }
  return outcome;
}
async function apply(ctx) {
  assertPermission(ctx);
  const body = ctx.request.body || {}, reason = String(body.reason || '').trim();
  if (reason.length < 2 || reason.length > 512) ctx.throw(400, '请填写2至512字的原采购凭据或补录依据');
  let result;
  await M.sequelize.transaction(async transaction => {
    const selected = await selection(ctx, transaction);
    if (!body.previewHash || selected.previewHash !== body.previewHash) ctx.throw(409, '单据或退货记录已变化，请重新预览后保存');
    await persist(selected,ctx.state.user,reason,transaction);
    result = selected.result;
  });
  ctx.body = { code: 0, data: result, message: '采购成本已补录，产品端结算及对应退货已同步，补录记录已保存' };
}
async function history(ctx) {
  assertPermission(ctx);
  const settlement = await accessibleSettlement(ctx,undefined,false);
  ctx.body = { code: 0, data: await listBusinessActions('product_cost_supplement', settlement.settlement_id) };
}
module.exports = { matchesBasis, onConfirmation, periodGuard, preview, apply, history, validateInput, updatedItem, summaryPatch, assertPermission };
