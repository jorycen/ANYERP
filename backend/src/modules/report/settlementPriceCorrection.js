const { Op, QueryTypes } = require('sequelize');
const M = require('../../models');
const GP = require('../sales/grossProfit');
const { mallCouponTax } = require('../sales/mallCouponTax');
const { summarizeProductSettlementItems } = require('./productSettlement')._test;
const { recordBusinessAction } = require('../../utils/businessActionLog');
const { isDealerAccount } = require('../../middleware/permission');
const {fingerprint}=require('./correctionFingerprint');
const usedRecovery = require('./usedRecoveryCorrection');

const TYPE = 'price_correction';
const INVOICE_TYPE = 'invoice_amount';
const HISTORICAL_TAX_TYPE = 'historical_tax';
const isInvoiceCorrection = type => [INVOICE_TYPE, HISTORICAL_TAX_TYPE].includes(type);
// 保留销售订单已存的类型原文；金额纠错不能借兼容映射改变票种。
const ISSUED_INVOICE_TYPES = new Set(['普通发票', '开普票', '增值税发票', '开专票', '专票13%']);
const isCorrection = type => type === TYPE || type === usedRecovery.TYPE || isInvoiceCorrection(type);
const money = value => Math.round((Number(value) + Number.EPSILON) * 100) / 100;
const plain = row => row?.toJSON ? row.toJSON() : { ...row };
function fail(message, status = 409) { throw Object.assign(new Error(message), { status }); }
function json(value, fallback = {}) {
  if (typeof value !== 'string') return value ?? fallback;
  try { return JSON.parse(value); } catch (_) { return fallback; }
}
function validate(body) {
  if (body.adjustmentType && !isCorrection(body.adjustmentType)) fail('不支持的业务纠错类型', 400);
  if (body.adjustmentType === usedRecovery.TYPE) return usedRecovery.validate(body);
  if (body.adjustmentType === HISTORICAL_TAX_TYPE) return { type: HISTORICAL_TAX_TYPE, periodMode: 'current' };
  if (body.adjustmentType === INVOICE_TYPE) {
    if (!['number', 'string'].includes(typeof body.invoiceAmount) || !/^\d{1,9}(\.\d{1,2})?$/.test(String(body.invoiceAmount ?? ''))) fail('开票金额须为非负金额，最多两位小数', 400);
    if (Number(body.invoiceAmount) === 0 && body.confirmZero !== true && body.confirmZero !== 'true') fail('零元开票金额须明确确认', 400);
    if (body.invoiceStatus !== undefined && !ISSUED_INVOICE_TYPES.has(body.invoiceStatus)) fail('请选择有效开票类型，已开票不能改为不开票', 400);
    if (body.periodMode !== undefined && !['current', 'original'].includes(body.periodMode)) fail('调整归属月份无效', 400);
    return { type: INVOICE_TYPE, invoiceAmount: money(body.invoiceAmount), ...(body.invoiceStatus !== undefined ? { invoiceStatus: body.invoiceStatus } : {}), ...((body.periodMode !== undefined || body.invoiceStatus !== undefined) ? { periodMode: body.periodMode || 'current' } : {}) };
  }
  const itemId = String(body.itemId || '').trim();
  if (!itemId || !/^\d{1,9}(\.\d{1,2})?$/.test(String(body.unitPrice ?? '')) || typeof body.unitPrice === 'boolean') fail('请选择商品，结算定价须为非负金额，最多两位小数', 400);
  if (Number(body.unitPrice) === 0 && body.confirmZero !== true && body.confirmZero !== 'true') fail('零元结算定价须明确确认', 400);
  return { itemId, unitPrice: money(body.unitPrice) };
}
function snapshotPatch(snapshot, itemId, unitPrice, adjustmentId = null, invoiceInput = null, originalInvoiceStatus = undefined, historicalTax = false, historicalMallCoupon = false) {
  require('../sales/historicalImportProfit').assertMutable(snapshot);
  const amountKeys = ['receivable_amount', 'product_pricing_amount', 'payment_fee_amount', 'invoice_amount',
    'vat_taxable_amount', 'vat_amount', 'supplement_amount', 'freight_cost_amount', 'gross_profit_amount'];
  if (amountKeys.some(key => snapshot[key] === null || snapshot[key] === undefined || typeof snapshot[key] === 'boolean' || String(snapshot[key]).trim() === '' || !Number.isFinite(Number(snapshot[key])))
    || !Array.isArray(json(snapshot.payment_fee_details, null)) || !Array.isArray(json(snapshot.supplement_details, null))) fail('原归档金额或计算明细不完整，请先核实，不能以零值替代');
  const lines = json(snapshot.product_pricing_details, []);
  if (String(snapshot.order_no || '') >= 'ORD202610010000000000' &&
    lines.some(line => !line.purchaseTaxBasis)) {
    fail('该订单采购票税依据尚未核实，请先完成税费口径更新再发起业务纠错');
  }
  if (!Array.isArray(lines) || lines.some(line => !Number.isFinite(Number(line.quantity)) || Number(line.quantity) <= 0
    || GP.validPrice(line.unitPricing) === null || GP.validPrice(line.pricingAmount) === null
    || money(Number(line.unitPricing) * Number(line.quantity)) !== money(line.pricingAmount))) fail('原归档商品定价明细不完整或数量金额不一致，请先核实');
  const line = lines.find(item => String(item.itemId) === String(itemId));
  // Both company-priced and purchase-priced archived lines are eligible.
  // Only missing pricing evidence is blocked; pricing mode is a frozen fact,
  // not a reason to hide the line from business correction.
  if (!invoiceInput && (!line || String(line.source || '').startsWith('missing_'))) fail('仅支持有完整归档依据的商品，请先核实原订单定价依据');
  if (!invoiceInput && Number(line.unitPricing) === unitPrice) fail('申请定价与当前生效定价相同', 400);
  const next = invoiceInput ? lines : lines.map(item => String(item.itemId) === String(itemId) ? {
    ...item, unitPricing: unitPrice, pricingAmount: money(unitPrice * Number(item.quantity)),
    source: 'approved_settlement_price_correction', correctionId: adjustmentId
  } : item);
  const calculate = (productPricingDetails, invoiceAmount, invoiceStatus, frozenVatAmount, includeMallCouponTax = false) => {
    const supplements = json(snapshot.supplement_details, []);
    return GP.calculateGrossProfitValues({ receivableAmount: snapshot.receivable_amount, formulaVersion: snapshot.formula_version,
      paymentDetails: json(snapshot.payment_fee_details, []), productPricingDetails,
      supplementDetails: supplements.filter(item => item.source !== 'freight_cost'),
      freightCostDetails: supplements.filter(item => item.source === 'freight_cost'),
      invoiceAmount, invoiceStatus, frozenVatAmount, includeMallCouponTax });
  };
  if (!GP.CURRENT_FORMULA_VERSIONS.includes(snapshot.formula_version) || snapshot.snapshot_status !== 'final' || !GP.pricingCompleteness(lines).pricingComplete) fail('原订单须有完整的现行归档毛利快照，请先核实历史口径');
  const beforeStatus = originalInvoiceStatus ?? invoiceInput?.invoiceStatus;
  const original = calculate(lines, snapshot.invoice_amount, beforeStatus);
  const increasingIssuedInvoice = invoiceInput && !historicalTax
    && ISSUED_INVOICE_TYPES.has(beforeStatus) && invoiceInput.invoiceAmount > Number(snapshot.invoice_amount);
  const preserveHistoricalTax = increasingIssuedInvoice
    && (original.vatAmount !== money(snapshot.vat_amount) || original.vatTaxableAmount !== money(snapshot.vat_taxable_amount));
  const comparisons = { gross_profit_amount: 'grossProfitAmount', payment_fee_amount: 'paymentFeeAmount',
    product_pricing_amount: 'productPricingAmount', vat_amount: 'vatAmount', vat_taxable_amount: 'vatTaxableAmount',
    supplement_amount: 'supplementAmount', freight_cost_amount: 'freightCostAmount' };
  let baseline = original;
  if (historicalTax || preserveHistoricalTax) {
    delete comparisons.vat_amount;
    delete comparisons.vat_taxable_amount;
    baseline = calculate(lines, snapshot.invoice_amount, beforeStatus, Number(snapshot.vat_amount));
  }
  if (Object.entries(comparisons).some(([stored, computed]) => money(baseline[computed]) !== money(snapshot[stored]))) fail('归档计算依据与现行公式不一致，请先核实原单，不能借业务纠错改写其他口径');
  const nextAmount = invoiceInput ? invoiceInput.invoiceAmount : snapshot.invoice_amount;
  const nextStatus = invoiceInput?.invoiceStatus ?? beforeStatus;
  let values = calculate(next, nextAmount, nextStatus, undefined, historicalMallCoupon);
  if (preserveHistoricalTax) {
    const effectiveVat = money(Number(snapshot.vat_amount) + values.vatAmount - original.vatAmount);
    const effectiveTaxable = money(Number(snapshot.vat_taxable_amount) + values.vatTaxableAmount - original.vatTaxableAmount);
    values = calculate(next, nextAmount, nextStatus, effectiveVat);
    values.vatTaxableAmount = effectiveTaxable;
  }
  if (invoiceInput) return { invoice_amount: values.invoiceAmount, vat_taxable_amount: values.vatTaxableAmount,
    vat_amount: values.vatAmount, gross_profit_amount: values.grossProfitAmount,
    ...(historicalMallCoupon ? { payment_fee_details: values.paymentDetails } : {}) };
  return { product_pricing_details: values.productPricingDetails, product_pricing_amount: values.productPricingAmount,
    vat_taxable_amount: values.vatTaxableAmount, vat_amount: values.vatAmount, gross_profit_amount: values.grossProfitAmount };
}
function productPatch(items, itemId, unitPrice) {
  const after = items.map(item => String(item.source_order_item_id) === String(itemId) ? {
    ...item, product_unit_price: unitPrice, product_price_source: 'approved_settlement_price_correction',
    gross_profit_amount: money((unitPrice - Number(item.purchase_unit_cost)) * Number(item.quantity))
  } : item);
  const summary = summarizeProductSettlementItems(after);
  return { items: after, summary: { product_pricing_amount: summary.productPricingAmount,
    purchase_cost_amount: summary.purchaseCostAmount, gross_profit_amount: summary.grossProfitAmount,
    cost_pending_amount: summary.costPendingAmount, status: summary.status } };
}

async function select(ctx, orderId, input = null, transaction = null, includeInvoiceOptions = false) {
  if (input?.type === usedRecovery.TYPE) return usedRecovery.select(ctx, orderId, input, transaction);
  const invoiceOrOptions = isInvoiceCorrection(input?.type) || (!input && includeInvoiceOptions);
  if (!orderId || typeof orderId !== 'string' || orderId.length > 32) fail('请选择有效订单', 400);
  const options = { transaction, ...(transaction ? { lock: transaction.LOCK.UPDATE } : {}) };
  // Shared with financial month close, so it cannot freeze an intermediate correction.
  const initial = await M.Order.findByPk(orderId, options);
  const ids = (ctx.state.user.accessibleStoreIds || []).map(String);
  if (!initial || Number(initial.is_deleted) === 1 || (!ids.includes('*') && !ids.includes(String(initial.store_id)))) fail('订单不存在或无权操作', 404);
  if (!await M.Store.findByPk(initial.store_id, options)) fail('订单门店不存在，请先核实原单');
  const order = await M.Order.findByPk(orderId, options);
  if (!['已归档', 'completed', 'archived'].includes(order.order_status)) fail('仅已归档且未退货的订单可以申请业务纠错');
  const month = new Date(new Date(order.create_time).getTime() + 8 * 3600000).toISOString().slice(0, 7);
  const financialMonth = new Date(new Date(order.archive_time || order.create_time).getTime() + 8 * 3600000).toISOString().slice(0, 7);
  const closed = await M.sequelize.query('SELECT MONTH_KEY FROM T_FINANCIAL_PROFIT_PERIOD WHERE MONTH_KEY IN (:months)' + (transaction ? ' FOR UPDATE' : ''), { replacements: { months: [...new Set([month, financialMonth])] }, type: QueryTypes.SELECT, transaction });
  if (closed.length) fail('原订单所属月份已锁定，请由财务通过期间调整流程处理');
  const returns = await M.SalesReturnRequest.findAll({ where: { order_id: orderId, status: { [Op.notIn]: ['rejected', 'cancelled', 'canceled', 'voided'] } }, ...options });
  if (returns.length) fail('订单存在退货或退货处理中记录，本期暂不支持，请先联系财务核对关联退货');
  let snapshot = await M.OrderGrossProfit.findOne({ where: { order_id: orderId }, ...options });
  require('../sales/historicalImportProfit').assertMutable(snapshot);
  // Never refresh an archived amount as a side effect of preview/approval.
  let settlement = await M.ProductSettlementOrder.findOne({ where: { source_order_id: orderId }, ...options });
  if (!snapshot || (!settlement && !invoiceOrOptions)) fail('缺少原归档毛利或产品端结算记录，请先核实原单');
  if (!invoiceOrOptions && settlement.status !== 'posted') fail('产品端成本未完整确认，暂不能纠正结算定价');
  const settlementMonth = settlement ? new Date(new Date(settlement.business_date).getTime() + 8 * 3600000).toISOString().slice(0, 7) : null;
  if (settlementMonth && settlementMonth !== month && !invoiceOrOptions) {
    const closedSettlement = await M.sequelize.query('SELECT MONTH_KEY FROM T_FINANCIAL_PROFIT_PERIOD WHERE MONTH_KEY = :month' + (transaction ? ' FOR UPDATE' : ''), { replacements: { month: settlementMonth }, type: QueryTypes.SELECT, transaction });
    if (closedSettlement.length) fail('产品端结算所属月份已锁定，请先联系财务核对');
  }
  let items = settlement ? await M.ProductSettlementItem.findAll({ where: { settlement_id: settlement.settlement_id }, order: [['settlement_item_id', 'ASC']], ...options }) : [];
  const approved = await M.PerformanceProfitAdjustment.findAll({where:{order_id:orderId,status:'approved'},order:[['admin_review_time','ASC'],['create_time','ASC'],['adjustment_id','ASC']],...options});
  ({snapshot,settlement,items}=require('./correctionProjection').project({snapshot,settlement,items},approved));
  ({snapshot,settlement,items}=await require('./soldCostRevision').project({snapshot,settlement,items},transaction));
  // Old snapshots may lack the embedded copy of an already confirmed basis.
  // Read only the canonical foundation, retaining frozen pricing and amounts.
  const frozenLines=json(snapshot.product_pricing_details,[]);
  if(/^ORD\d{18}$/.test(order.order_no)&&order.order_no>='ORD202610010000000000'&&frozenLines.some(line=>!line.purchaseTaxBasis)){
    const attached=await require('../inventory/foundation').syncStoredSalesTaxBasis(order,frozenLines,transaction);
    const byId=new Map(attached.map(line=>[String(line.itemId),line.purchaseTaxBasis]));
    const data={...plain(snapshot),product_pricing_details:frozenLines.map(line=>line.purchaseTaxBasis?line:{...line,purchaseTaxBasis:byId.get(String(line.itemId))})};
    snapshot={...data,toJSON:()=>data};
  }
  if (!invoiceOrOptions && (!items.length || items.some(item => item.cost_status !== 'ready' || GP.validPrice(item.purchase_unit_cost) === null
    || GP.validPrice(item.product_unit_price) === null || GP.validPrice(item.purchase_cost_amount) === null))) fail('产品端明细成本未完整确认，请先核对');
  const originalSummary = summarizeProductSettlementItems(items.map(plain));
  if (!invoiceOrOptions && (items.some(item => Number(item.quantity) <= 0
    || money(Number(item.purchase_unit_cost) * Number(item.quantity)) !== money(item.purchase_cost_amount)
    || money(Number(item.product_unit_price) * Number(item.quantity) - Number(item.purchase_cost_amount)) !== money(item.gross_profit_amount))
    || money(settlement.product_pricing_amount) !== originalSummary.productPricingAmount
    || money(settlement.purchase_cost_amount) !== originalSummary.purchaseCostAmount
    || money(settlement.gross_profit_amount) !== originalSummary.grossProfitAmount)) fail('原产品结算明细与汇总金额不一致，请先核实，不能借定价纠错修正其他金额');
  const orderItems = await M.OrderItem.findAll({ where: { order_id: orderId }, order: [['item_id', 'ASC']], ...options });
  const lines = json(snapshot.product_pricing_details, []);
  const optionsList = lines.filter(line => !String(line.source || '').startsWith('missing_') && GP.validPrice(line.unitPricing) !== null).map(line => ({
    itemId: String(line.itemId), productName: line.productName, snCode: line.snCode || '', quantity: line.quantity,
    unitPrice: line.unitPricing, label: `${line.productName || line.itemId}${line.snCode ? ' / ' + line.snCode : ''} / 当前结算定价 ¥${Number(line.unitPricing).toFixed(2)}`
  }));
  const frozenPayments = json(snapshot.payment_fee_details, []);
  const historicalMallCouponAvailable = order.invoice_status === '不开票'
    && Array.isArray(frozenPayments) && mallCouponTax(frozenPayments).taxAmount > 0
    && !frozenPayments.some(row => row.mallCouponVatIncluded != null);
  if (!input) return { options: optionsList, historicalMallCouponAvailable, invoiceAmount: snapshot.invoice_amount === null || snapshot.invoice_amount === undefined ? null : Number(snapshot.invoice_amount), invoiceStatus: order.invoice_status };
  if (isInvoiceCorrection(input.type)) {
    const historicalTax = input.type === HISTORICAL_TAX_TYPE;
    const historicalMallCoupon = historicalTax && historicalMallCouponAvailable;
    if (historicalTax && !historicalMallCoupon && !ISSUED_INVOICE_TYPES.has(order.invoice_status)) fail('历史税费调整仅用于已开票原单，请通过补开票处理');
    const inputAmount = historicalTax ? snapshot.invoice_amount : input.invoiceAmount;
    if (GP.validPrice(inputAmount) === null) fail('开票金额必须为非负有限金额', 400);
    const originalInvoiceAmount = String(order.invoice_status || '').trim() === '不开票'
      ? 0
      : GP.validPrice(order.invoice_amount);
    const archivedInvoiceAmount = GP.validPrice(snapshot.invoice_amount);
    if (originalInvoiceAmount === null || archivedInvoiceAmount === null
      || money(originalInvoiceAmount) !== money(archivedInvoiceAmount)) fail('订单开票金额与归档快照不一致，请先核实原单');
    const invoiceStatus = input.invoiceStatus || order.invoice_status;
    if (!historicalMallCoupon && !ISSUED_INVOICE_TYPES.has(invoiceStatus)) fail('请选择补开后的开票类型；已开票不能改为不开票', 400);
    if (order.invoice_status !== '不开票' && invoiceStatus !== order.invoice_status) fail('已开票订单仅支持金额调整，开票类型保持不变', 400);
    const originalMonth = month;
    const targetMonth = new Date(Date.now()+8*3600000).toISOString().slice(0,7);
    const targetClosed = await M.sequelize.query('SELECT MONTH_KEY FROM T_FINANCIAL_PROFIT_PERIOD WHERE MONTH_KEY = :month'+(transaction?' FOR UPDATE':''), {replacements:{month:targetMonth},type:QueryTypes.SELECT,transaction});
    if (targetClosed.length) fail('调整归属月份已锁定');
    if (input.periodMode) {
      const store = await M.Store.findByPk(order.store_id,options);
      const period = await M.ExpenseAccountingPeriod.findOne({where:{distributor_id:store.distributor_id,month_key:targetMonth},...options});
      if (period && period.status !== 'open') fail('调整归属月份费用期间已锁定');
    }
    if (!historicalTax && invoiceStatus === order.invoice_status && money(inputAmount) === money(snapshot.invoice_amount)) fail('申请开票金额与当前生效金额相同', 400);
    const patch = snapshotPatch(plain(snapshot), null, null, null, { invoiceAmount: inputAmount, invoiceStatus }, order.invoice_status, historicalTax, historicalMallCoupon);
    if (historicalTax && money(patch.vat_amount) === money(snapshot.vat_amount)) fail('本单没有待调整的历史税费差额', 400);
    if (historicalTax) delete patch.invoice_amount;
    if (Object.entries(patch).some(([key, value]) => key !== 'payment_fee_details' && ( !Number.isFinite(value) || Math.abs(value) > 9999999999.99))) fail('本次纠错结果超出系统金额范围', 400);
    const productProfit = settlement?.status === 'posted' && settlement.gross_profit_amount !== null && Number.isFinite(Number(settlement.gross_profit_amount)) ? Number(settlement.gross_profit_amount) : null;
    const before = { snapshot: plain(snapshot), settlement: settlement ? plain(settlement) : null, items: items.map(plain), orderItems: orderItems.map(plain),
      order: { invoice_amount: order.invoice_amount, invoice_status: order.invoice_status } };
    const result = { correctionType: input.type, beforeInvoiceStatus: order.invoice_status, afterInvoiceStatus: invoiceStatus, originalMonth, targetMonth, periodMode:'current', beforeInvoiceAmount: Number(snapshot.invoice_amount), afterInvoiceAmount: historicalTax ? Number(snapshot.invoice_amount) : patch.invoice_amount,
      vatBefore: Number(snapshot.vat_amount), vatAfter: patch.vat_amount,
      salesBefore: Number(snapshot.gross_profit_amount), salesAfter: patch.gross_profit_amount,
      salesDelta: money(patch.gross_profit_amount - Number(snapshot.gross_profit_amount)),
      productBefore: productProfit, productAfter: productProfit, productDelta: 0,
      before, after: { snapshot: patch, ...(historicalTax ? {} : { order: { invoice_amount: patch.invoice_amount, invoice_status: invoiceStatus } }) } };
    result.orderBasis = require('./correctionFingerprint').businessOrder(plain(order));
    const previewHash = fingerprint(input,before,plain(order));
    return { order, snapshot, settlement, items, result, previewHash };
  }
  const chosen = items.filter(item => String(item.source_order_item_id) === input.itemId);
  const originalItem = orderItems.find(item => String(item.item_id) === input.itemId);
  const line = lines.find(item => String(item.itemId) === input.itemId);
  if (!line || !Number.isFinite(Number(line.quantity)) || Number(line.quantity) <= 0) fail('商品归档数量无效，请先核实原单');
  if (chosen.length !== 1 || !originalItem || !line || Number(chosen[0].quantity) !== Number(line.quantity) || Number(originalItem.quantity) !== Number(line.quantity) || Number(chosen[0].product_unit_price) !== Number(line.unitPricing)) fail('商品行、毛利快照与产品结算数据不一致，请先核实');
  const afterSnapshot = snapshotPatch(plain(snapshot), input.itemId, input.unitPrice, null, null, order.invoice_status);
  const product = productPatch(items.map(plain), input.itemId, input.unitPrice);
  if ([afterSnapshot.product_pricing_amount, afterSnapshot.vat_taxable_amount, afterSnapshot.vat_amount, afterSnapshot.gross_profit_amount,
    product.summary.product_pricing_amount, product.summary.gross_profit_amount].some(value => !Number.isFinite(value) || Math.abs(value) > 9999999999.99)) fail('本次纠错结果超出系统金额范围', 400);
  const before = { snapshot: plain(snapshot), settlement: plain(settlement), items: items.map(plain), orderItems: orderItems.map(plain) };
  const result = { itemId: input.itemId, productName: originalItem.product_name, snCode: originalItem.sn_code || '', quantity: line.quantity,
    beforeUnitPrice: Number(line.unitPricing), afterUnitPrice: input.unitPrice,
    salesBefore: Number(snapshot.gross_profit_amount), salesAfter: afterSnapshot.gross_profit_amount,
    productBefore: Number(settlement.gross_profit_amount), productAfter: product.summary.gross_profit_amount,
    salesDelta: money(afterSnapshot.gross_profit_amount - Number(snapshot.gross_profit_amount)),
    productDelta: money(product.summary.gross_profit_amount - Number(settlement.gross_profit_amount)),
    before, after: { snapshot: afterSnapshot, settlement: product.summary, items: product.items } };
  // These management measures include sales tax/uplift rules; do not label their sum company accounting profit.
  result.orderBasis = require('./correctionFingerprint').businessOrder(plain(order));
  const previewHash = fingerprint(input,before,plain(order));
  return { order, snapshot, settlement, items, originalItem, result, previewHash };
}
async function apply(ctx, adjustment, transaction, postingTime = new Date()) {
  if (!transaction) fail('纠错必须与最终审批使用同一事务');
  const saved = json(adjustment.correction_data);
  if (!saved.input || !saved.previewHash) fail('纠错申请缺少原始依据，请重新提交');
  if (adjustment.adjustment_type === usedRecovery.TYPE) return usedRecovery.apply(ctx, adjustment, saved, transaction, postingTime);
  if (saved.input.type === usedRecovery.TYPE) fail('二手回收纠错类型与申请依据不一致');
  const selected = await select(ctx, adjustment.order_id, saved.input, transaction);
  if (selected.previewHash !== saved.previewHash && !require('./correctionFingerprint').matchesSavedBasis(saved, selected, adjustment)) fail('纠错商品、毛利或结算依据已变化，请重新核对业务依据');
  if (isInvoiceCorrection(adjustment.adjustment_type)) {
    if (saved.input.type !== adjustment.adjustment_type) fail('开票金额纠错类型与申请依据不一致');
    if (selected.result.after.order) await selected.order.update(selected.result.after.order, { transaction });
    await adjustment.update({signed_amount:selected.result.salesDelta,correction_data: { ...saved, postingVersion:'APPROVED_DIFFERENCE_V2',appliedAt: new Date().toISOString(), result: selected.result } }, { transaction });
    await recordBusinessAction({ businessType: 'invoice_amount_correction', businessId: adjustment.order_id,
      businessNo: adjustment.adjustment_no, action: saved.input.type === HISTORICAL_TAX_TYPE ? 'correct_historical_tax' : 'correct_invoice_amount', user: ctx.state.user,
      comment: adjustment.reason, detail: { adjustmentId: adjustment.adjustment_id, evidence: saved.evidence, ...selected.result }, transaction });
    return;
  }
  if (isInvoiceCorrection(saved.input.type)) fail('纠错类型与申请依据不一致');
  const patch = snapshotPatch(selected.result.before.snapshot, saved.input.itemId, saved.input.unitPrice, adjustment.adjustment_id, null, selected.order.invoice_status);
  await adjustment.update({signed_amount:selected.result.salesDelta,correction_data: { ...saved, postingVersion:'APPROVED_DIFFERENCE_V2',appliedAt: new Date().toISOString(), result: { ...selected.result, after: { ...selected.result.after, snapshot: patch } } } }, { transaction });
  await recordBusinessAction({ businessType: 'settlement_price_correction', businessId: adjustment.order_id,
    businessNo: adjustment.adjustment_no, action: 'correct_settlement_price', user: ctx.state.user,
    comment: adjustment.reason, detail: { adjustmentId: adjustment.adjustment_id, evidence: saved.evidence, ...selected.result }, transaction });
}
function previewResponse(result, user) {
  if (result.correctionType === usedRecovery.TYPE) return {
    correctionType: usedRecovery.TYPE, recoveryReference: result.recoveryReference, salesDelta: result.salesDelta
  };
  const { before, after, ...impact } = result;
  const productProfitVisible = isDealerAccount(user);
  return { ...impact, productProfitVisible,
    ...(!productProfitVisible ? { productBefore: null, productAfter: null, productDelta: null } : {}) };
}
function display(row, user) {
  const saved = json(row.correction_data);
  // Original snapshots include purchase costs and must not leak through a report/approval response.
  const output = { ...row };
  delete output.correction_data;
  if (row.adjustment_type === 'refund_diff') return { ...output, correction_type_name: '退款差额毛利',
    correction_sales_delta: row.signed_amount, refund_policy: saved.refundPolicy };
  if (row.adjustment_type === 'negative_bearer') return { ...output, correction_type_name: '负毛利承担调整',
    negative_profit_bearer: saved.bearer, correction_sales_delta: require('../sales/negativeProfitTransfer').projection(saved, row.signed_amount)?.sales };
  if (!isCorrection(row.adjustment_type)) return output;
  if (Array.isArray(output.attachments)) output.attachments = output.attachments.map(file => ({
    attachment_id: file.attachment_id, original_name: file.original_name, mime_type: file.mime_type,
    file_size: file.file_size, create_time: file.create_time
  }));
  const r = saved.result;
  if (row.adjustment_type === usedRecovery.TYPE) return {
    ...output, correction_type_name: usedRecovery.LABEL, correction_evidence: saved.evidence,
    correction_reference: r?.recoveryReference, correction_sales_delta: r?.salesDelta,
    correction_target_month: r?.targetMonth || '终审通过月份', correction_applied_at: saved.appliedAt || null
  };
  if (r) Object.assign(output, { correction_type_name: '结算定价错误', correction_evidence: saved.evidence,
    correction_product: `${r.productName || r.itemId}${r.snCode ? ' / ' + r.snCode : ''}`,
    correction_before_price: r.beforeUnitPrice, correction_after_price: r.afterUnitPrice,
    correction_sales_before: r.salesBefore, correction_sales_after: r.salesAfter,
    correction_sales_delta: r.salesDelta, correction_product_before: r.productBefore,
    correction_product_after: r.productAfter, correction_product_delta: r.productDelta });
  if (r && isInvoiceCorrection(row.adjustment_type)) {
    output.correction_type_name = row.adjustment_type === HISTORICAL_TAX_TYPE ? '历史税费差额调整' : r.beforeInvoiceStatus === '不开票' ? '补开票' : '开票金额更正';
    delete output.correction_product;
    delete output.correction_before_price;
    delete output.correction_after_price;
    Object.assign(output, { correction_before_invoice_amount: r.beforeInvoiceAmount, correction_after_invoice_amount: r.afterInvoiceAmount,
      correction_vat_before: r.vatBefore, correction_vat_after: r.vatAfter, correction_before_invoice_status:r.beforeInvoiceStatus, correction_after_invoice_status:r.afterInvoiceStatus, correction_target_month:r.targetMonth, correction_original_month:r.originalMonth,
      correction_product_note: '本次不调整产品端提货差毛利，原核算状态保持' });
  }
  if (r) {
    const snapshot = r.before?.snapshot || {};
    const after = r.after?.snapshot || {};
    const amount = value => value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? null : Number(value);
    Object.assign(output, {
      correction_scope: isInvoiceCorrection(row.adjustment_type) ? (row.adjustment_type === HISTORICAL_TAX_TYPE ? '整单历史税费' : '整单开票金额') : '指定商品结算定价',
      correction_snapshot_note: '以下金额及商品为申请时的归档快照；最终审批重新校验原单，原单变化须重新预览申请。',
      correction_applied_at: saved.appliedAt || null,
      correction_receivable_amount: amount(snapshot.receivable_amount),
      correction_payment_fee: amount(snapshot.payment_fee_amount), correction_freight: amount(snapshot.freight_cost_amount),
      correction_supplement: amount(snapshot.supplement_amount),
      correction_invoice_type: r.before?.order?.invoice_status || null,
      correction_invoice_amount: amount(snapshot.invoice_amount ?? r.beforeInvoiceAmount),
      correction_pricing_before: amount(snapshot.product_pricing_amount),
      correction_pricing_after: amount(after.product_pricing_amount),
      correction_taxable_before: amount(snapshot.vat_taxable_amount),
      correction_taxable_after: amount(after.vat_taxable_amount),
      correction_vat_before: amount(snapshot.vat_amount ?? r.vatBefore), correction_vat_after: amount(after.vat_amount ?? r.vatAfter),
      correction_order_items: (Array.isArray(r.before?.orderItems) ? r.before.orderItems : []).map(item => ({
        product_name: item.product_name || '未记录商品名称', pn_code: item.pn_code || '', sn_code: item.sn_code || '',
        quantity: amount(item.quantity), unit_price: amount(item.sale_price ?? item.unit_price), amount: amount(item.subtotal),
        correction_target: isInvoiceCorrection(row.adjustment_type) ? '整单税费核算' : String(item.item_id) === String(r.itemId) ? '本次纠错商品' : '不调整定价'
      }))
    });
  }
  const storeIds = (user?.accessibleStoreIds || []).map(String);
  output.correction_product_profit_visible = isDealerAccount(user) && (storeIds.includes('*') || storeIds.includes(String(row.store_id)));
  if (!output.correction_product_profit_visible) Object.assign(output, { correction_product_before: null,
    correction_product_after: null, correction_product_delta: null });
  return output;
}
module.exports = { TYPE, INVOICE_TYPE, HISTORICAL_TAX_TYPE, isInvoiceCorrection, isCorrection, validate, select, apply, display, previewResponse, snapshotPatch, productPatch, json };
