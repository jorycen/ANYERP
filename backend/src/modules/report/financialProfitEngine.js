const { isInstantRetail } = require('./performanceAllocation');
const crypto = require('node:crypto');
const { QueryTypes } = require('sequelize');
const M = require('../../models');
const companyProfit = require('./companyProfitDetails');
const commissionDates = require('./commissionDates');
const { summarizeAllocatedExpenses } = require('../finance/expenseCostAllocation');
const { expenseEventKey } = require('../finance/expenseAmortization');
const money = value => Math.round(Number(value || 0) * 100) / 100;
const parse = value => typeof value === 'string' ? JSON.parse(value) : value;
const date = value => value instanceof Date ? new Date(value.getTime() + 28800000).toISOString().slice(0, 10) : String(value || '').slice(0, 10);
const hash = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const amountFields = ['grossRevenue','netRevenue','outputVat','grossCost','bookCost','deductibleInputVat','grossProfit'];
function sourceHash(event) {
  return hash({ key: event.eventKey, date: event.businessDate, store: event.storeId, revenue: event.grossRevenue, cost: event.grossCost,
    category: event.category, invoiceEvidence: event.invoiceEvidence, scopeStoreIds: event.scopeStoreIds?.map(String).sort(), missingCost: event.grossProfit === null, policyAmount: event.policyAmount, originalTaxBasis: event.originalTaxBasis,
    invoiceEvidenceHash:event.invoiceEvidenceHash,
    items: event.detailItems?.map(item => ({ id: item.itemId, quantity: item.quantity, unitCost: item.unitCost, costSource: item.costSource, revenue: item.grossRevenue, stockEvidenceHash:item.stockEvidenceHash, recoveryHash:item.recoveryHash, purchaseEvidence:item.purchaseEvidence })) });
}
function finish(event) {
  event.businessDate = date(event.businessDate);
  event.sourceHash = sourceHash(event);
  event.taxStatus = event.status === 'confirmed' ? 'confirmed' : 'estimated';
  event.estimatedOutputVat = event.outputVat || 0;
  event.estimatedInputVat = event.deductibleInputVat || 0;
  event.confirmedOutputVat = event.taxStatus === 'confirmed' ? event.outputVat : null;
  event.confirmedInputVat = event.taxStatus === 'confirmed' ? event.deductibleInputVat : null;
  return event;
}
async function select(sql, replacements = {}, transaction) {
  return M.sequelize.query(sql, { replacements, type: QueryTypes.SELECT, transaction });
}
function applyReview(event, review) {
  if (!review) return event;
  const saved = parse(review.REVIEW_JSON);
  if (review.SOURCE_HASH !== event.sourceHash || review.INVALID_INVOICE || event.invoicePending) return { ...event, status: 'source_changed', taxStatus: 'source_changed', review: saved,
    reviewRevision: Number(review.REVISION), reviewedBusinessDate: date(review.BUSINESS_DATE), pendingCostReason: '成本、收入或原始依据发生变化，请重新核实；原确认值保留在操作历史' };
  return { ...event, ...saved.amounts, status: event.entryType === 'policy_pending' ? 'policy_pending' : 'confirmed', taxStatus: 'confirmed',
    confirmedOutputVat: saved.amounts.outputVat || 0, confirmedInputVat: saved.amounts.deductibleInputVat || 0,
    review: saved, reviewRevision: Number(review.REVISION), reviewedBusinessDate: date(review.BUSINESS_DATE), pendingCostReason: '' };
}
function allocate(total, items, key) {
  let allocated = 0; const weight = items.reduce((n,item) => n + Math.abs(item[key] || 0), 0);
  return items.map((item,index) => { const amount = index === items.length - 1 ? money(total - allocated) : money(total * Math.abs(item[key] || 0) / (weight || 1)); allocated = money(allocated + amount); return amount; });
}
function returnEvent(rows, original, calculateOrder) {
  const first = rows[0];
  const byId = new Map(original.detailItems.map(item => [String(item.itemId), item]));
  const originalInput = original.review && original.status === 'confirmed' ? Number(original.review.amounts.deductibleInputVat || 0) : original.deductibleInputVat;
  const originalOutput = original.review && original.status === 'confirmed' ? Number(original.review.amounts.outputVat || 0) : original.outputVat;
  const outputs = allocate(originalOutput, original.detailItems, 'grossRevenue');
  // A non-deductible line must not absorb another item's VAT or rounding balance.
  const eligible = original.detailItems.filter(item => !item.noPurchaseInput);
  const shares = allocate(originalInput, eligible, 'grossCost');
  let next = 0;
  const inputs = original.detailItems.map(item => item.noPurchaseInput ? 0 : shares[next++]);
  let missing = false;
  const detailItems = rows.map(row => {
    const item = byId.get(String(row.itemId));
    const grossRevenue = -Math.abs(Number(row.returnedReceivable));
    const quantity = -Math.abs(Number(row.returnedQuantity));
    const unitCost = item?.unitCost ?? null;
    if (Math.abs(quantity) > 0 && unitCost === null) missing = true;
    let grossCost = money((unitCost || 0) * quantity);
    // A reviewed sale's tax evidence survives in its original source-period snapshot.
    const itemIndex = original.detailItems.findIndex(value => String(value.itemId) === String(row.itemId));
    const cumulativeRevenue = Math.abs(Number(row.cumulativeRevenue ?? row.returnedReceivable));
    const cumulativeQuantity = Math.abs(Number(row.cumulativeQuantity ?? row.returnedQuantity));
    const delta = (total, cumulative, current, originalAmount) => -(money(total * Math.min(1, cumulative / (originalAmount || 1))) - money(total * Math.min(1, Math.max(0, cumulative - current) / (originalAmount || 1))));
    if (item?.exactBatchAmount) grossCost = money(delta(item.grossCost,cumulativeQuantity,Math.abs(quantity),item.quantity));
    const confirmedLine = original.status === 'confirmed' ? original.review?.itemTaxes?.find(value => String(value.itemId) === String(row.itemId)) : undefined;
    const outputVat = money(delta(confirmedLine?.outputVat ?? outputs[itemIndex] ?? 0, cumulativeRevenue, Math.abs(grossRevenue), Math.abs(item?.grossRevenue || 0)));
    const inputVat = money(delta(confirmedLine?.inputVat ?? inputs[itemIndex] ?? 0, cumulativeQuantity, Math.abs(quantity), Math.abs(item?.quantity || 0)));
    return { itemId: row.itemId, productName: row.productName, quantity, unitCost, costSource: item?.costSource || 'missing_inventory_cost', grossRevenue,
      noPurchaseInput:item?.noPurchaseInput,purchaseEvidence:item?.purchaseEvidence,
      outputVat, netRevenue: money(grossRevenue - outputVat), grossCost, estimatedInputVat: inputVat, bookCost: money(grossCost - inputVat) };
  });
  const result = { entryType: 'return', eventKey: `return:${first.returnId}`, entryNo: first.returnNo,
    orderId: first.orderId, orderNo: first.orderNo, storeId: first.storeId, storeName: first.storeName, businessDate: first.returnDate,
    status: missing ? 'cost_pending' : original.status === 'confirmed' && !original.review ? 'confirmed' : 'estimated', detailItems, originalTaxBasis: original.review && original.status === 'confirmed' ? hash({ amounts: original.review.amounts, itemTaxes: original.review.itemTaxes }) : null,
    pendingCostReason: missing ? '原销售商品缺少可确认成本，无法确认退回成本' : '', itemCount: detailItems.length };
  result.costState = missing ? 'pending' : detailItems.every(item => item.unitCost === 0) ? 'confirmed_zero' : 'known';
  for (const key of ['grossRevenue','netRevenue','outputVat','grossCost','bookCost']) result[key] = money(detailItems.reduce((n, item) => n + Number(item[key] || 0), 0));
  result.deductibleInputVat = money(detailItems.reduce((n, item) => n + item.estimatedInputVat, 0));
  result.grossProfit = missing ? null : money(result.netRevenue - result.bookCost);
  result.grossMargin = result.grossProfit === null || !result.netRevenue ? null : money(result.grossProfit / result.netRevenue * 100);
  return finish(result);
}
function group(rows, key) { const map = new Map(); for (const row of rows) { const id = String(row[key]); if (!map.has(id)) map.set(id, []); map.get(id).push(row); } return map; }
function expensesForScope(entries, storeIds, start, end) {
  const ids = storeIds.map(String);
  return entries.filter(row => date(row.businessDate) >= start && date(row.businessDate) <= end &&
    (row.storeId ? ids.includes(String(row.storeId)) : row.scopeStoreIds?.length && row.scopeStoreIds.every(id => ids.includes(String(id)))));
}
function summarize(items, operatingExpense = 0) {
  const ready = items.filter(item => item.grossProfit !== null && item.status !== 'source_changed');
  const sum = (list, key) => money(list.reduce((n, item) => n + Number(item[key] || 0), 0));
  const netRevenue = sum(items, 'netRevenue'), completeRevenue = sum(ready, 'netRevenue'), grossProfit = sum(ready, 'grossProfit');
  const totalAbs = items.reduce((n, item) => n + Math.abs(item.netRevenue), 0);
  const readyAbs = ready.reduce((n, item) => n + Math.abs(item.netRevenue), 0);
  return { orderCount: items.length, pendingOrderCount: items.length - ready.length,
    grossRevenue: sum(items, 'grossRevenue'), netRevenue, completeRevenue, pendingRevenue: sum(items.filter(item => !ready.includes(item)), 'netRevenue'),
    outputVat: sum(items, 'outputVat'), grossCost: sum(items, 'grossCost'), deductibleInputVat: sum(items, 'deductibleInputVat'), bookCost: sum(ready, 'bookCost'), knownBookCost: sum(items, 'bookCost'), completeBookCost: sum(ready, 'bookCost'),
    grossProfit, grossMargin: completeRevenue > 0 ? money(grossProfit / completeRevenue * 100) : null,
    overallGrossMargin: ready.length === items.length && netRevenue > 0 ? money(grossProfit / netRevenue * 100) : null,
    costCompleteness: totalAbs ? money(readyAbs / totalAbs * 100) : 100,
    taxPendingCount: items.filter(item => !item.autoOffset && item.taxStatus !== 'confirmed').length,
    confirmedOutputVat: sum(items.filter(item => item.taxStatus === 'confirmed'), 'outputVat'),
    confirmedInputVat: sum(items.filter(item => item.taxStatus === 'confirmed'), 'deductibleInputVat'),
    operatingExpense, operatingProfit: items.length === ready.length && operatingExpense !== null ? money(grossProfit - operatingExpense) : null };
}
// A matched reversal clears the duplicate task. It never authenticates an invoice.
function reconcileReturn(sale, refund, rows) {
  const first=rows[0];
  refund.refundPending=['pending_refund','customer_refund_pending'].includes(first.settlementStatus);
  refund.redInvoicePending=require('../sales/invoiceEvidence').requiresAction(first.redStatus) || !!refund.invoicePending;
  if (refund.redInvoicePending || sale?.invoicePending || refund.chainBroken) return;
  if (!sale || sale.closed || sale.review || refund.review || sale.status==='source_changed' ||
      refund.status==='source_changed' || sale.grossProfit==null || refund.grossProfit==null ||
      sale.storeId!==refund.storeId || sale.businessDate.slice(0,7)!==refund.businessDate.slice(0,7) ||
      sale.businessDate>refund.businessDate || !['returned','已退单'].includes(first.saleState) ||
      first.requestState!=='completed' || !['not_required','completed'].includes(first.redStatus) ||
      (first.redStatus==='not_required' && first.invoiceStatus!=='不开票') ||
      sale.detailItems.some(l=>l.recoveryPending) || !sale.detailItems.length ||
      rows.length!==sale.detailItems.length || new Set(rows.map(r=>String(r.itemId))).size!==rows.length) return;
  if (!sale.detailItems.every(l=>rows.some(r=>String(r.itemId)===String(l.itemId) &&
      Number(r.returnedQuantity)===-l.quantity && Number(r.cumulativeQuantity)===l.quantity &&
      money(Math.abs(r.returnedReceivable))===money(l.grossRevenue)))) return;
  if (amountFields.some(k=>sale[k]==null || refund[k]==null || money(sale[k]+refund[k])!==0)) return;
  for(const event of [sale,refund]) Object.assign(event,{status:'confirmed',taxStatus:'offset',
    autoOffset:true,confirmedInputVat:null,confirmedOutputVat:null,pendingCostReason:'',
    offsetReason:'同月完整退货，商品数量、收入、成本和税额已冲平'});
}

async function loadFacts(filters, calculateOrder, transaction) {
  const ids = filters.storeIds.length ? filters.storeIds : ['__NO_STORE__'];
  const p = { storeIds: ids, start: filters.startDate, end: filters.endDate };
  const returns = await select(`SELECT * FROM (SELECT sr.RETURN_ID returnId, sr.RETURN_NO returnNo, sr.ORDER_ID orderId, sr.ORDER_NO orderNo,
      sr.STORE_ID storeId, s.NAME storeName,s.DISTRIBUTOR_ID distributorId, sr.SETTLEMENT_STATUS settlementStatus,
      sr.RED_INVOICE_ID redId,ri.RED_INVOICE_ID childId,ri.INVOICE_NO childNo,ri.STATUS childStatus,ri.AMOUNT childAmount,
      sr.RED_INVOICE_STATUS redStatus,rr.STATUS requestState,so.ORDER_STATUS saleState,so.INVOICE_STATUS invoiceStatus,
      /* Use the same frozen completion posting event as employee reports.
         Request/settlement creation does not establish a completed return. */
      DATE(posting.POSTING_TIME) returnDate, sri.ORDER_ITEM_ID itemId, sri.PRODUCT_NAME productName,
      sri.QUANTITY returnedQuantity, sri.USER_RECEIVABLE_AMOUNT returnedReceivable,
      SUM(ABS(sri.QUANTITY)) OVER (PARTITION BY sri.ORDER_ITEM_ID ORDER BY posting.POSTING_TIME,sr.RETURN_ID ROWS UNBOUNDED PRECEDING) cumulativeQuantity,
      SUM(ABS(sri.USER_RECEIVABLE_AMOUNT)) OVER (PARTITION BY sri.ORDER_ITEM_ID ORDER BY posting.POSTING_TIME,sr.RETURN_ID ROWS UNBOUNDED PRECEDING) cumulativeRevenue
    FROM T_SALES_RETURN_SETTLEMENT sr JOIN T_SALES_RETURN_SETTLEMENT_ITEM sri ON sri.SETTLEMENT_ID = sr.SETTLEMENT_ID
    LEFT JOIN T_ORDER so ON so.ORDER_ID=sr.ORDER_ID JOIN T_STORE s ON s.STORE_ID = sr.STORE_ID JOIN T_SALES_RETURN_REQUEST rr ON rr.RETURN_ID = sr.RETURN_ID
    LEFT JOIN T_SALES_RETURN_RED_INVOICE ri ON ri.RETURN_ID=sr.RETURN_ID AND ri.ORDER_ID=sr.ORDER_ID AND ri.SETTLEMENT_ID=sr.SETTLEMENT_ID
    JOIN (SELECT RETURN_ID, MIN(CREATE_TIME) POSTING_TIME FROM T_SALES_RETURN_GROSS_PROFIT GROUP BY RETURN_ID) posting ON posting.RETURN_ID = sr.RETURN_ID
    WHERE sr.STORE_ID IN (:storeIds) AND sr.SETTLEMENT_STATUS <> 'cancelled' AND rr.STATUS IN ('approved','completed')) return_facts
    WHERE returnDate BETWEEN :start AND LAST_DAY(:end)`, {...p,start:filters.startDate.slice(0,7)+'-01'}, transaction);
  const returnOrders = [...new Set(returns.map(row => row.orderId))];
  const rows = await select(`SELECT o.ORDER_ID orderId, o.ORDER_NO orderNo, DATE(${commissionDates.financialSaleSql()}) businessDate,
      o.CREATE_TIME create_time, o.ARCHIVE_TIME archiveTime, o.CUSTOMER_SOURCE customer_source, o.INVOICE_STATUS invoiceStatus,
      o.INVOICE_AMOUNT requestedAmount,s.DISTRIBUTOR_ID distributorId,
      o.STORE_ID storeId, s.NAME storeName, o.CUSTOMER_NAME customerName, o.TOTAL_AMOUNT totalAmount, o.DISCOUNT_AMOUNT discountAmount,
      oi.ITEM_ID itemId, oi.SN_ID stockSnId, oi.PRODUCT_ID stockProductId, oi.PRODUCT_NAME productName, oi.QUANTITY quantity, oi.SUBTOTAL subtotal, oi.ORIGINAL_INVENTORY_COST originalInventoryCost,
      psi.PURCHASE_UNIT_COST + COALESCE(costLine.costDelta,0) AS purchaseUnitCost, psi.COST_STATUS AS purchaseCostStatus, psi.COST_SOURCE AS purchaseCostSource, psi.COST_METHOD AS purchaseCostMethod, gp.PRODUCT_PRICING_DETAILS AS frozenPricingDetails,
      pp.OUTPUT_TAX_RATE outputTaxRate, pp.INPUT_TAX_RATE inputTaxRate, pp.INPUT_TAX_DEDUCTIBLE inputTaxDeductible,
      pp.COST_PRICE estimatedCurrentCost, gp.GROSS_PROFIT_AMOUNT managementSalesGross,
      pso.GROSS_PROFIT_AMOUNT - COALESCE(costOrder.costDelta,0) managementProductBase, pso.STATUS managementProductStatus,
      CASE WHEN gp.FORMULA_VERSION IN ('ORDER_GP_V9_FREIGHT_SEPARATE','ORDER_GP_V11_PRODUCT_COST_MODE', 'ORDER_GP_V12_EXTERNAL_SHARE') THEN GREATEST(0,ROUND(gp.RECEIVABLE_AMOUNT-gp.PRODUCT_PRICING_AMOUNT-gp.PAYMENT_FEE_AMOUNT-gp.VAT_AMOUNT+gp.SUPPLEMENT_AMOUNT-gp.FREIGHT_COST_AMOUNT-gp.GROSS_PROFIT_AMOUNT,2)) ELSE 0 END managementExternal
    FROM T_ORDER o JOIN T_ORDER_ITEM oi ON oi.ORDER_ID = o.ORDER_ID JOIN T_STORE s ON s.STORE_ID = o.STORE_ID
    LEFT JOIN T_PRODUCT_SETTLEMENT_ORDER pso ON pso.SOURCE_ORDER_ID = o.ORDER_ID
    LEFT JOIN T_PRODUCT_SETTLEMENT_ITEM psi ON psi.SOURCE_ORDER_ITEM_ID = oi.ITEM_ID
    ${require('./soldCostRevision').join('pso')}
    ${require('./soldCostRevision').join('pso','psi')}
    LEFT JOIN T_ORDER_GROSS_PROFIT gp ON gp.ORDER_ID = o.ORDER_ID AND gp.SNAPSHOT_STATUS = 'final'
    LEFT JOIN T_PRODUCT_PRICE pp ON pp.PRODUCT_ID = oi.PRODUCT_ID
    WHERE o.IS_DELETED = 0 AND o.ORDER_STATUS IN ('completed','archived','已归档','returned','已退单','return_pending')
      AND o.STORE_ID IN (:storeIds) AND (DATE(${commissionDates.financialSaleSql()}) BETWEEN :start AND :end OR o.ORDER_ID IN (:returnOrders))`,
    { ...p, returnOrders: returnOrders.length ? returnOrders : ['__NO_ORDER__'] }, transaction);
  const zero = require('./zeroSettlement');
  const pendingIds = [...new Set(rows.filter(r => r.managementProductStatus === 'cost_pending').map(r => r.orderId))];
  const resolved = await zero.pendingLines(select, pendingIds, false, transaction);
  for (const row of rows) {
    const lines = resolved.get(row.orderId);
    if (!lines) continue;
    const line = lines.find(l => String(l.itemId) === String(row.itemId));
    if (line?.cost_status === 'ready') row.purchaseCostStatus = 'ready';
    const amount = zero.total(lines);
    if (amount !== null) {
      row.managementProductBase = amount;
      row.managementProductStatus = 'posted';
    }
  }
  await require('./recoveryAllocation').attach(rows,transaction);
  const expenseSummary = await summarizeAllocatedExpenses({ storeIds: filters.storeIds, startDate: filters.startDate, endDate: filters.endDate, dateMode: 'financial_period', transaction });
  const reviewKeys = [...new Set([...rows.map(row => `sale:${row.orderId}`), ...returns.map(row => `return:${row.returnId}`), ...(expenseSummary.entries || []).map(expenseEventKey)])];
  const reviews = await select(`SELECT * FROM T_FINANCIAL_PROFIT_REVIEW WHERE STORE_ID IN (:storeIds)
    AND (BUSINESS_DATE BETWEEN :start AND :end OR EVENT_KEY IN (:reviewKeys))`, { ...p, reviewKeys: reviewKeys.length ? reviewKeys : ['__NONE__'] }, transaction);
  const invoiceIds = [...new Set(reviews.map(row => parse(row.REVIEW_JSON).invoiceReference?.invoiceId).filter(Boolean))];
  if (invoiceIds.length) {
    const invoices = await select('SELECT INVOICE_ID,STATUS,TAX_AMOUNT FROM T_PURCHASE_INVOICE WHERE INVOICE_ID IN (:ids)', { ids: invoiceIds }, transaction);
    const invoiceMap = new Map(invoices.map(row => [row.INVOICE_ID, row]));
    for (const row of reviews) {
      const saved = parse(row.REVIEW_JSON), invoiceId = saved.invoiceReference?.invoiceId;
      if (invoiceId) { const invoice = invoiceMap.get(invoiceId); row.INVALID_INVOICE = !invoice || invoice.STATUS !== 'active' || Number(invoice.TAX_AMOUNT) + 0.001 < Math.abs(saved.amounts.deductibleInputVat || 0); }
    }
  }
  const reviewMap = new Map(reviews.map(row => [row.EVENT_KEY, row]));
  const neededMonths = [...new Set([...rows.map(row => date(row.businessDate).slice(0,7)), ...reviews.map(row => date(row.BUSINESS_DATE).slice(0,7))].filter(Boolean))];
  const periods = await select('SELECT * FROM T_FINANCIAL_PROFIT_PERIOD WHERE MONTH_KEY BETWEEN :startMonth AND :endMonth OR MONTH_KEY IN (:neededMonths)', { startMonth: filters.startDate.slice(0,7), endMonth: filters.endDate.slice(0,7), neededMonths: neededMonths.length ? neededMonths : ['__NONE__'] }, transaction);
  const frozenSales = new Map();
  for (const period of periods) for (const event of parse(period.SNAPSHOT_JSON).items || []) if (event.entryType === 'sale') frozenSales.set(event.eventKey, event);
  const originals = new Map(); const items = [];
  const returnManagement = returnOrders.length ? await select(`SELECT RETURN_ID, SUM(GROSS_PROFIT_AMOUNT) amount FROM T_SALES_RETURN_GROSS_PROFIT WHERE ORDER_ID IN (:ids) GROUP BY RETURN_ID`, { ids: returnOrders }, transaction) : [];
  const returnProducts = returnOrders.length ? await select('SELECT SOURCE_RETURN_ID, GROSS_PROFIT_AMOUNT, STATUS FROM T_PRODUCT_SETTLEMENT_ADJUSTMENT WHERE SOURCE_ORDER_ID IN (:ids)', { ids: returnOrders }, transaction) : [];
  const projectedReturns = await zero.pendingLines(select, returnProducts.filter(r => r.STATUS === 'cost_pending').map(r => r.SOURCE_RETURN_ID), true, transaction);
  for (const product of returnProducts) {
    const amount = zero.total(projectedReturns.get(product.SOURCE_RETURN_ID));
    if (amount !== null) Object.assign(product, { STATUS:'posted', GROSS_PROFIT_AMOUNT:amount });
  }
  const { externalIncomeSql } = require('./productIncomeSql');
  const returnedExternal = returnOrders.length ? await select(`SELECT ENTRY_ID,GROSS_PROFIT_AMOUNT FROM (${externalIncomeSql()}) ext WHERE ENTRY_TYPE = 'external_return' AND SOURCE_ORDER_ID IN (:ids)`, { ids: returnOrders }, transaction) : [];

  const orderMap = group(rows, 'orderId');
  const invoiceFacts=filters.salesStageOnly ? new Map() :
    await require('../sales/invoiceFacts').loadFacts([...orderMap.keys(),...returnOrders],transaction);
  const invoiceReview=require('./salesInvoiceReview');
  for (const [orderId, orderRows] of orderMap) {
    const raw = finish({ ...calculateOrder(orderRows.sort((a,b) => String(a.itemId).localeCompare(String(b.itemId)))), instantRetail: isInstantRetail(orderRows[0]), entryType: 'sale', eventKey: `sale:${orderId}`, entryNo: orderRows[0].orderNo, managementSalesGross: orderRows[0].managementSalesGross == null ? null : money(orderRows[0].managementSalesGross), managementProductGross: money((orderRows[0].managementProductStatus === 'posted' ? Number(orderRows[0].managementProductBase) : 0) + Number(orderRows[0].managementExternal || 0)), managementPending: orderRows[0].managementProductStatus !== 'posted' });
    if (!filters.salesStageOnly && Object.hasOwn(orderRows[0],'invoiceStatus'))
      finish(invoiceReview.project(raw,invoiceFacts.get(orderId)||[],orderRows[0]));
    const event = applyReview(raw, reviewMap.get(raw.eventKey));
    originals.set(orderId, frozenSales.get(raw.eventKey) || event);
    if (event.businessDate >= filters.startDate && event.businessDate <= filters.endDate) items.push(event);
  }
  for (const returnRows of group(returns, 'returnId').values()) {
    const original = originals.get(String(returnRows[0].orderId)) || frozenSales.get(`sale:${returnRows[0].orderId}`);
    if (!original && !filters.salesStageOnly && !filters.showBrokenReturns) throw Object.assign(new Error('退货无法追溯原销售，请核对原单状态及门店'), { status: 409 });
    // Internal commission chronology only needs the frozen sales ledger below.
    // An unrelated return's missing financial cost must not hide known sales facts.
    const raw = original ? returnEvent(returnRows.sort((a,b) => String(a.itemId).localeCompare(String(b.itemId))), original, calculateOrder)
      : finish({entryType:'return',eventKey:`return:${returnRows[0].returnId}`,entryNo:returnRows[0].returnNo,orderId:returnRows[0].orderId,orderNo:returnRows[0].orderNo,storeId:returnRows[0].storeId,storeName:returnRows[0].storeName,businessDate:returnRows[0].returnDate,detailItems:[],grossProfit:null,grossCost:null,bookCost:null,deductibleInputVat:null,costState:'pending',status:'cost_pending',pendingCostReason:'原销售财务成本未能追溯，销售端仅使用已冻结退货流水'});
    const returnId = returnRows[0].returnId, product = returnProducts.find(row => row.SOURCE_RETURN_ID === returnId);
    raw.returnId=returnId;
    if(!filters.salesStageOnly) {
      raw.chainBroken=!original?.businessDate || original.storeId!==raw.storeId || original.businessDate>raw.businessDate ||
        returnRows.some(r=>!original.detailItems.some(l=>String(l.itemId)===String(r.itemId) &&
          Number(r.cumulativeQuantity)<=Number(l.quantity) && Number(r.returnedQuantity)<0));
      if(raw.chainBroken) {
        raw.status='cost_pending';raw.costState='pending';raw.grossProfit=null;raw.grossMargin=null;
        raw.pendingCostReason='退货与原销售行、入账日或数量断链，需财务查原单及迁移对应关系';
      }
      finish(invoiceReview.project(raw,invoiceFacts.get(String(raw.orderId))||[],returnRows[0],returnId));
    }
    raw.instantRetail = isInstantRetail(orderMap.get(String(raw.orderId))?.[0] || {});
    raw.managementSalesGross = returnManagement.some(row => row.RETURN_ID === returnId) ? money(returnManagement.find(row => row.RETURN_ID === returnId).amount) : null;
    if(!original&&filters.salesStageOnly){
      const header=await M.Order.findByPk(raw.orderId,{attributes:['order_id','create_time','customer_source'],raw:true,transaction});
      if(header)raw.instantRetail=isInstantRetail(header);else raw.managementSalesGross=null;
    }
    raw.managementProductGross = money((product?.STATUS === 'posted' ? Number(product.GROSS_PROFIT_AMOUNT) : 0) + Number(returnedExternal.find(row => row.ENTRY_ID === `EXT-RET-${returnId}`)?.GROSS_PROFIT_AMOUNT || 0));
    raw.managementPending = product?.STATUS !== 'posted';
    const refund=applyReview(raw, reviewMap.get(raw.eventKey));
    reconcileReturn(frozenSales.has('sale:'+raw.orderId) ? null : original,refund,returnRows);
    if (refund.businessDate>=filters.startDate && refund.businessDate<=filters.endDate) items.push(refund);
  }
  const policies = await select(`SELECT CONCAT('policy:',e.ENTRY_ID) eventKey, e.ENTRY_ID entryId, e.SETTLEMENT_ID settlementId,
      r.SETTLEMENT_NO entryNo, e.STORE_ID storeId, s.NAME storeName, DATE(e.BUSINESS_DATE) businessDate, e.SOURCE_ORDER_NO orderNo,
      r.RESOURCE_TYPE resourceType, (CASE WHEN e.AMOUNT < 0 THEN -1 ELSE 1 END) * ABS(COALESCE(NULLIF(CAST(JSON_UNQUOTE(JSON_EXTRACT(e.DETAIL_JSON, '$.matchedAmount')) AS DECIMAL(12,2)),0),r.AMOUNT)) policyAmount,
      e.AMOUNT productAllocation, NULLIF(JSON_UNQUOTE(JSON_EXTRACT(e.DETAIL_JSON, '$.productId')), 'null') productId, 'policy' entryType
    FROM T_PRODUCT_PROFIT_INCOME e JOIN T_RESOURCE_SETTLEMENT r ON r.SETTLEMENT_ID = e.SETTLEMENT_ID JOIN T_STORE s ON s.STORE_ID = e.STORE_ID
    WHERE e.STORE_ID IN (:storeIds) AND DATE(e.BUSINESS_DATE) BETWEEN :start AND :end`, p, transaction);
  const { pendingPolicySql } = require('./productIncomeSql');
  const pending = await select(`SELECT pending.*, pool.AMOUNT fullPolicyAmount FROM (${pendingPolicySql()}) pending JOIN T_RESOURCE_SETTLEMENT pool ON pool.SETTLEMENT_ID = pending.ENTRY_ID WHERE pending.STORE_ID IN (:storeIds) AND DATE(pending.BUSINESS_DATE) BETWEEN :start AND :end`, p, transaction);
  const policyItems = policies.map(row => {
    const raw = finish({ ...row, grossRevenue: 0, grossCost: 0, grossProfit: 0, policyImpact: 0, status: 'policy_unreviewed',
      pendingCostReason: '整笔核销已完成，尚待财务分类及税务依据核实；个人/产品经营分配不重复计入公司收益' });
    return applyReview(raw, reviewMap.get(raw.eventKey));
  });
  for (const row of pending) policyItems.push(finish({ eventKey: `pending:${row.ENTRY_ID}`, settlementId: row.ENTRY_ID, entryNo: row.ENTRY_NO,
    storeId: row.STORE_ID, storeName: row.STORE_NAME, businessDate: row.BUSINESS_DATE, orderNo: row.SOURCE_ORDER_NO,
    entryType: 'policy_pending', status: 'policy_pending', policyAmount: row.fullPolicyAmount, productAllocation: row.GROSS_PROFIT_AMOUNT,
    grossRevenue: 0, grossCost: 0, grossProfit: 0, policyImpact: 0, pendingCostReason: '尚未整笔核销，经营待实现；可在政策详情查看全额返利池' }));
  const adjustmentRows = await select('SELECT * FROM T_FINANCIAL_PROFIT_ADJUSTMENT WHERE STORE_ID IN (:storeIds)', p, transaction);
  const expenseAdjustments = [];
  for (const row of adjustmentRows) {
    if (date(row.BUSINESS_DATE) < filters.startDate || date(row.BUSINESS_DATE) > filters.endDate) continue;
    const saved = parse(row.DETAIL_JSON);
    const event = { ...saved.amounts, eventKey: `adjustment:${row.ADJUSTMENT_ID}`, entryNo: row.ADJUSTMENT_ID, entryType: 'adjustment',
      storeId: row.STORE_ID, businessDate: date(row.BUSINESS_DATE), status: 'confirmed', taxStatus: 'confirmed', review: saved, sourceEventKey: row.SOURCE_EVENT_KEY,
      grossProfit: money(saved.amounts.netRevenue - saved.amounts.bookCost), detailItems: [], sourceHash: hash(saved) };
    if (saved.category === 'policy') policyItems.push({ ...event, entryType: 'policy_adjustment', policyImpact: saved.amounts.policyImpact, grossProfit: 0 });
    else if (saved.category === 'expense') expenseAdjustments.push({ ...event, entryType: 'expense', storeId: saved.original.storeId || null, scopeStoreIds: saved.original.scopeStoreIds, category: saved.original.category || 'store', amount: event.grossCost });
    else items.push(event);
  }
  const performanceDate = commissionDates.adjustmentSql('pa');
  const performance = await select(`SELECT ADJUSTMENT_ID eventKey, STORE_ID storeId, ORDER_ID orderId, ORDER_NO orderNo, ADJUSTMENT_NO entryNo, DATE(${performanceDate}) businessDate,
      SIGNED_AMOUNT amount, ADJUSTMENT_TYPE adjustmentType, CORRECTION_DATA correctionData
      FROM T_PERFORMANCE_PROFIT_ADJUSTMENT pa WHERE STATUS = 'approved' AND STORE_ID IN (:storeIds)
      AND DATE(${performanceDate}) BETWEEN :start AND :end`, p, transaction);
  const managementAdjustments = performance.map(({correctionData,...row}) => {
    const transfer = require('../sales/negativeProfitTransfer').projection(correctionData, row.amount);
    return { ...row, businessDate: date(row.businessDate), amount: transfer ? transfer.sales : money(row.amount),
      operationsAmount: transfer?.operations || 0, bearerType: transfer?.type,
      productAmount: transfer ? transfer.product : parse(correctionData || '{}').postingVersion === 'APPROVED_DIFFERENCE_V2'
        ? money(parse(correctionData).result?.productDelta || 0) : 0 };
  });
  const rewardEvents = await require('../customerOps/profitEvents').events({ storeIds: filters.storeIds },
    require('./dashboardService').buildRanges(filters).current, (sql, replacements) => select(sql, replacements, transaction));
  return { items, policyItems, rewardEvents, expenseEntries: (expenseSummary.entries || []).map(row => { const raw = finish({ ...row, eventKey: expenseEventKey(row), entryNo: row.expenseId, entryType: 'expense', businessDate: date(row.businessDate), grossRevenue: 0, grossCost: row.amount, bookCost: row.amount, grossProfit: 0, status: 'estimated', policyImpact: 0 }); return applyReview(raw, reviewMap.get(raw.eventKey)); }).concat(expenseAdjustments), periods, adjustmentRows, managementAdjustments };
}
function overlayClosed(facts, filters) {
  const discrepancies = [];
  const frozenIndex = new Map();
  for (const period of facts.periods) {
    const snapshot = parse(period.SNAPSHOT_JSON);
    for (const row of [...snapshot.items,...snapshot.policyItems,...snapshot.expenseEntries]) if (row.entryType !== 'policy_pending') frozenIndex.set(row.eventKey, { row, month: period.MONTH_KEY });
  }
  for (const key of ['items','policyItems','expenseEntries']) facts[key] = facts[key].filter(row => {
    const saved = frozenIndex.get(row.eventKey);
    if (!saved || saved.month === row.businessDate.slice(0,7)) return true;
    discrepancies.push({ eventKey: row.eventKey, entryNo: row.entryNo, storeId: row.storeId, businessDate: saved.row.businessDate,
      reason: '已关账明细被改到其他期间，原快照保留，须通过跨期调整反映变化', before: saved.row, after: row }); return false;
  });
  for (const period of facts.periods) {
    if (period.MONTH_KEY < filters.startDate.slice(0, 7) || period.MONTH_KEY > filters.endDate.slice(0, 7)) continue;
    const frozen = parse(period.SNAPSHOT_JSON);
    const inScope = event => filters.storeIds.map(String).includes(String(event.storeId)) && date(event.businessDate) >= filters.startDate && date(event.businessDate) <= filters.endDate;
    for (const key of ['items', 'policyItems']) {
      const live = facts[key].filter(event => event.businessDate.startsWith(period.MONTH_KEY));
      const saved = (frozen[key] || []).filter(inScope);
      const liveMap = new Map(live.map(event => [event.eventKey, event]));
      const savedMap = new Map(saved.map(event => [event.eventKey, event]));
      for (const event of live) if (event.entryType !== 'policy_pending' && (!savedMap.has(event.eventKey) || savedMap.get(event.eventKey).sourceHash !== event.sourceHash || event.status === 'source_changed')) discrepancies.push({ eventKey: event.eventKey, storeId: event.storeId, entryNo: event.entryNo, businessDate: event.businessDate, reason: '已关账期间新增或原始依据发生变化，需在开放月份登记调整', before: savedMap.get(event.eventKey) || null, after: event });
      for (const event of saved) if (event.entryType !== 'policy_pending' && !liveMap.has(event.eventKey)) discrepancies.push({ eventKey: event.eventKey, storeId: event.storeId, entryNo: event.entryNo, businessDate: event.businessDate, reason: '原始记录已不可见，月结结果保留，需财务核实', before: event, after: null });
      facts[key] = facts[key].filter(event => !event.businessDate.startsWith(period.MONTH_KEY)).concat(saved.map(event => ({ ...event, closed: true })));
    }
    if (facts.managementAdjustments) facts.managementAdjustments = facts.managementAdjustments.filter(row => !row.businessDate.startsWith(period.MONTH_KEY)).concat((frozen.managementAdjustments || []).filter(inScope));
    const liveExpenses = facts.expenseEntries.filter(row => row.businessDate.startsWith(period.MONTH_KEY));
    const savedExpenses = expensesForScope(frozen.expenseEntries || [], filters.storeIds, filters.startDate, filters.endDate);
    const liveExpenseMap = new Map(liveExpenses.map(row => [row.eventKey, row]));
    const savedExpenseMap = new Map(savedExpenses.map(row => [row.eventKey, row]));
    for (const key of new Set([...liveExpenseMap.keys(),...savedExpenseMap.keys()])) {
      const before = savedExpenseMap.get(key), after = liveExpenseMap.get(key);
      if (before?.sourceHash !== after?.sourceHash || after?.status === 'source_changed') discrepancies.push({ eventKey: key, entryNo: before?.entryNo || after?.entryNo,
        storeId: before?.storeId || after?.storeId, businessDate: before?.businessDate || after?.businessDate,
        reason: '已关账费用依据变化，继续采用月结费用，请在开放月份调整', before: before || null, after: after || null });
    }
    facts.expenseEntries = facts.expenseEntries.filter(row => !row.businessDate.startsWith(period.MONTH_KEY)).concat(savedExpenses.map(row => ({ ...row, closed: true })));
  }
  return discrepancies;
}
function summarizeScope(facts, filters, items, policyItems, unperiodizedExpenses) {
  const expenseSum = category => money(facts.expenseEntries.filter(row => row.category === category).reduce((n, row) => n + Number(row.bookCost ?? row.amount), 0));
  const expenseTotal = money(facts.expenseEntries.reduce((n, row) => n + Number(row.bookCost ?? row.amount), 0));
  const operatingExpense = filters.orderNo || filters.status ? null : expenseTotal;
  const summary = summarize(items, operatingExpense);
  summary.storeExpense = expenseSum('store'); summary.productExpense = expenseSum('product'); summary.companyExpense = expenseSum('company');
  summary.policyAdjustment = money(policyItems.reduce((n, event) => n + Number(event.policyImpact || 0), 0));
  summary.costPolicyAdjustment = money(policyItems.filter(event => event.review?.treatment === 'reduce_cost').reduce((n, event) => n + Number(event.policyImpact || 0), 0));
  summary.otherIncomeAdjustment = money(policyItems.filter(event => event.review?.treatment === 'other_income').reduce((n, event) => n + Number(event.policyImpact || 0), 0));
  summary.policyPendingCount = policyItems.filter(event => event.entryType === 'policy' && event.status !== 'confirmed').length;
  summary.expenseTaxPendingCount = facts.expenseEntries.filter(row => row.status !== 'confirmed').length;
  summary.unperiodizedExpenseCount = unperiodizedExpenses.length;
  summary.taxComplete = unperiodizedExpenses.length === 0 && summary.taxPendingCount === 0 && summary.policyPendingCount === 0 && summary.expenseTaxPendingCount === 0;
  summary.estimatedOperatingProfit = operatingExpense === null ? null : money(summary.grossProfit + summary.policyAdjustment - operatingExpense);
  summary.operatingProfit = summary.pendingOrderCount || !summary.taxComplete ? null : summary.estimatedOperatingProfit;
  summary.managementSalesGross = money(items.reduce((n,row) => n + Number(row.managementSalesGross || 0),0) + (facts.managementAdjustments || []).reduce((n,row) => n + row.amount,0));
  summary.managementProductGross = money(items.reduce((n,row) => n + Number(row.managementProductGross || 0),0) + policyItems.filter(row => row.entryType === 'policy').reduce((n,row) => n + Number(row.productAllocation || 0),0));
  summary.managementCombinedGross = money(summary.managementSalesGross + summary.managementProductGross);
  summary.financialComparableGross = money(summary.grossProfit + summary.policyAdjustment);
  summary.managementDifference = money(summary.financialComparableGross - summary.managementCombinedGross);
  summary.managementIncomplete = items.some(row => row.managementPending) || summary.pendingOrderCount > 0 || !summary.taxComplete;
  if (filters.orderNo || filters.status) { summary.managementSalesGross = null; summary.managementProductGross = null; summary.managementCombinedGross = null; summary.managementDifference = null; summary.managementIncomplete = true; }
  summary.expenseScopeNote = operatingExpense === null ? '单号/状态筛选仅用于明细，扣期间费用后的收益暂停显示' : '按所选门店及期间统计；公司未分摊费用仅在覆盖其全部归属门店时计入';
  return summary;
}
async function query(filters, calculateOrder, { transaction, ignoreClosed = false } = {}) {
  if (!filters.storeIds.length) return { items: [], policyItems: [], expenseEntries: [], periods: [], discrepancies: [], summary: { ...summarize([], 0), ...companyProfit.summarize([]) }, profitDetails: [], managementEvents: [], operatingExpense: 0 };
  const facts = await loadFacts(filters, calculateOrder, transaction);
  const unperiodizedExpenses = facts.expenseEntries.filter(row => !row.businessDate).map(row => ({ ...row, status: 'period_pending', pendingCostReason: '请先在费用原单补齐归属月份或费用日期，不能自动归入所选期间' }));
  facts.expenseEntries = expensesForScope(facts.expenseEntries, filters.storeIds, filters.startDate, filters.endDate);
  const liveManagementEvents = companyProfit.buildEvents(facts);
  const discrepancies = ignoreClosed ? [] : overlayClosed(facts, filters);
  const managementEvents = ignoreClosed ? liveManagementEvents : companyProfit.overlayClosed(liveManagementEvents, facts.periods, filters, discrepancies);
  for (const difference of discrepancies) {
    difference.adjustmentIds = (facts.adjustmentRows || []).filter(row => row.SOURCE_EVENT_KEY === difference.eventKey && parse(row.DETAIL_JSON).resolvedSourceHash === (difference.after?.sourceHash || 'deleted')).map(row => row.ADJUSTMENT_ID);
    difference.resolved = difference.adjustmentIds.length > 0;
  }
  const matches = event => (!filters.orderNo || String(event.orderNo || event.entryNo || '').includes(filters.orderNo)) && (!filters.status || event.status === filters.status);
  const items = facts.items.filter(matches), policyItems = facts.policyItems.filter(matches);
  const summary = summarizeScope(facts, filters, items, policyItems, unperiodizedExpenses);
  const profitDetails = managementEvents.filter(matches).sort((a,b) => b.businessDate.localeCompare(a.businessDate) || a.eventKey.localeCompare(b.eventKey));
  Object.assign(summary, companyProfit.summarize(profitDetails));
  summary.managementSalesGross = summary.salesGrossProfit;
  summary.managementProductGross = summary.productGrossProfit;
  summary.managementOperationsGross = summary.operationsGrossProfit;
  summary.managementCombinedGross = summary.companyGrossProfit;
  summary.managementIncomplete = summary.profitPendingCount > 0;
  summary.managementDifference = summary.operationsGrossProfit === 0 && summary.companyGrossProfit !== null ? money(summary.financialComparableGross - summary.companyGrossProfit) : null;
  const operatingExpense = summary.operatingExpense;
  const storeSummaries = [];
  if (filters.includeStores) {
    const stores = await select('SELECT STORE_ID AS storeId, NAME AS storeName FROM T_STORE WHERE STORE_ID IN (:storeIds)', { storeIds: filters.storeIds }, transaction);
    const names = new Map(stores.map(row => [String(row.storeId), row.storeName]));
    for (const storeId of filters.storeIds) {
      const belongs = row => String(row.storeId || '') === String(storeId);
      storeSummaries.push({ storeId, storeName: names.get(String(storeId)) || storeId,
        summary: summarizeScope({ expenseEntries: facts.expenseEntries.filter(belongs), managementAdjustments: (facts.managementAdjustments || []).filter(belongs) },
          { ...filters, storeIds: [storeId] }, items.filter(belongs), policyItems.filter(belongs), unperiodizedExpenses.filter(belongs)) });
      Object.assign(storeSummaries.at(-1).summary, companyProfit.summarize(profitDetails.filter(event => belongs(event) || event.entryType === 'management_pending')));
      const storeSummary = storeSummaries.at(-1).summary;
      Object.assign(storeSummary, { managementSalesGross: storeSummary.salesGrossProfit,
        managementProductGross: storeSummary.productGrossProfit, managementOperationsGross: storeSummary.operationsGrossProfit,
        managementCombinedGross: storeSummary.companyGrossProfit, managementIncomplete: storeSummary.profitPendingCount > 0,
        managementDifference: storeSummary.operationsGrossProfit === 0 && storeSummary.companyGrossProfit !== null
          ? money(storeSummary.financialComparableGross - storeSummary.companyGrossProfit) : null });
    }
  }
  const issueItems = [...items,...policyItems.filter(row => row.entryType !== 'policy_pending'),...facts.expenseEntries,...unperiodizedExpenses].filter(row => !row.closed && row.status !== 'confirmed').map(row => ({ ...row }));
  return { profitDetails, managementEvents, items: items.sort((a,b) => b.businessDate.localeCompare(a.businessDate)), issueItems, unperiodizedExpenses, policyItems, expenseEntries: facts.expenseEntries, discrepancies,
    storeSummaries, managementAdjustments: facts.managementAdjustments, periods: facts.periods.filter(row => row.MONTH_KEY >= filters.startDate.slice(0,7) && row.MONTH_KEY <= filters.endDate.slice(0,7)).map(row => ({ month: row.MONTH_KEY, closedAt: row.CLOSED_AT, closedBy: row.CLOSED_BY, hash: row.SNAPSHOT_HASH })), summary, operatingExpense };
}
module.exports = { reconcileReturn, summarizeScope, expensesForScope, query, select, parse, date, hash, money, sourceHash, applyReview, returnEvent, summarize, overlayClosed, amountFields };
