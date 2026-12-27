const M = require('../../models');
const { getUserRoles } = require('../../middleware/permission');
const { canAccessDistributor } = require('../../utils/distributorScope');
const { generateUUID } = require('../../utils');
const { recordBusinessAction, listBusinessActions } = require('../../utils/businessActionLog');
const E = require('./financialProfitEngine');
function fail(message, status = 400) { throw Object.assign(new Error(message), { status }); }
function roles(ctx) { if (!getUserRoles(ctx.state.user).some(role => ['boss','admin','finance'].includes(role))) ctx.throw(403, '仅财务或管理员可核实财务依据'); }
function validDate(value) {
  const text = String(value || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || Number.isNaN(Date.parse(`${text}T00:00:00Z`)) || new Date(`${text}T00:00:00Z`).toISOString().slice(0,10) !== text) fail('请填写有效业务日期');
  return text;
}
function decimal(value, name, signed = false) {
  if (value === null || value === undefined || typeof value === 'boolean' || !(signed ? /^-?\d{1,9}(\.\d{1,2})?$/ : /^\d{1,9}(\.\d{1,2})?$/).test(String(value))) fail(`${name}须为${signed ? '' : '非负'}金额，最多两位小数`);
  return E.money(value);
}
function evidence(body) {
  const reason = String(body.reason || '').trim(), basis = String(body.evidence || '').trim(), invoiceNo = String(body.invoiceNo || '').trim();
  if (reason.length < 2 || reason.length > 512 || basis.length < 2 || basis.length > 2000 || invoiceNo.length > 512) fail('请填写核实依据和2至512字的操作原因，凭据说明不超过2000字');
  return { reason, evidence: basis, invoiceNo };
}
function reviewAmounts(event, body) {
  if (event.autoOffset) fail('本单已整单冲平，无需重复核税');
  if (event.detailItems?.some(l=>l.recoveryPending)) fail('请先确认回收成本分摊');
  const proof = evidence(body);
  if (event.entryType === 'policy_pending') fail('尚未整笔核销的政策仅展示待实现信息');
  if (event.entryType === 'policy') {
    if (!['reduce_cost','other_income','defer_inventory','excluded'].includes(body.treatment)) fail('请选择政策财务分类');
    const eligibleAmount = ['defer_inventory','excluded'].includes(body.treatment) ? 0 : decimal(body.eligibleAmount, '本期损益政策金额');
    const taxImpact = eligibleAmount ? decimal(body.taxImpact, '政策税务影响') : 0;
    if (eligibleAmount > Math.abs(event.policyAmount) + 0.001 || taxImpact > eligibleAmount) fail('本期金额不得超过政策全额，税务影响不得超过本期金额');
    const sign = Number(event.policyAmount) < 0 ? -1 : 1;
    return { ...proof, treatment: body.treatment, eligibleAmount, deferredOrExcluded: E.money(Math.abs(event.policyAmount) - eligibleAmount), taxImpact,
      amounts: { policyImpact: E.money(sign * (eligibleAmount - taxImpact)), grossProfit: 0 } };
  }
  if (event.grossProfit === null || event.status === 'cost_pending') fail('请先补齐实际成本依据，再核实税额');
  const input = decimal(body.inputVat, '分摊进项税额'), output = event.entryType === 'expense' ? 0 : decimal(body.outputVat, '销项税额');
  if (input > Math.abs(event.grossCost) + 0.001 || output > Math.abs(event.grossRevenue) + 0.001) fail('税额不得超过对应含税金额');
  if (!['deductible','non_deductible'].includes(body.inputTaxMode)) fail('请选择进项抵扣判断');
  if (body.inputTaxMode === 'non_deductible' && input !== 0) fail('不可抵扣时进项税额须为0');
  let itemTaxes;
  if ((event.detailItems || []).length > 1) {
    if (!Array.isArray(body.itemTaxes) || body.itemTaxes.length !== event.detailItems.length || new Set(body.itemTaxes.map(row => String(row.itemId))).size !== body.itemTaxes.length) fail('混合商品单据须逐行核对税额，不能仅用统一比例分摊');
    itemTaxes = event.detailItems.map(item => {
      const row = body.itemTaxes.find(value => String(value.itemId) === String(item.itemId));
      if (!row) fail('逐行税额与原商品不匹配');
      const lineOutput = decimal(row.outputVat, '商品行销项税'), lineInput = decimal(row.inputVat, '商品行进项税');
      if (lineOutput > Math.abs(item.grossRevenue) + 0.001 || lineInput > Math.abs(item.grossCost) + 0.001) fail('商品行税额超过对应金额');
      return { itemId: item.itemId, outputVat: lineOutput, inputVat: lineInput };
    });
    if (E.money(itemTaxes.reduce((n,row) => n + row.outputVat,0)) !== output || E.money(itemTaxes.reduce((n,row) => n + row.inputVat,0)) !== input) fail('商品行税额合计须与单据税额一致');
  } else if (event.detailItems?.length === 1) itemTaxes = [{ itemId: event.detailItems[0].itemId, outputVat: output, inputVat: input }];
  if (itemTaxes?.some(line=>line.inputVat>0 && event.detailItems.some(item=>String(item.itemId)===String(line.itemId) &&
    item.costSource==='allocated_recovery'))) fail('回收配件不能重复登记采购进项');
  require('./salesInvoiceReview').validateReview(event,itemTaxes);
  const inputVat = E.money(input * (event.grossCost < 0 ? -1 : 1));
  const outputVat = E.money(output * (event.grossRevenue < 0 ? -1 : 1));
  const netRevenue = E.money(event.grossRevenue - outputVat), bookCost = E.money(event.grossCost - inputVat);
  return { ...proof, itemTaxes, inputTaxMode: body.inputTaxMode, amounts: { netRevenue, outputVat, bookCost, deductibleInputVat: inputVat,
    grossProfit: event.entryType === 'expense' ? 0 : E.money(netRevenue - bookCost),
    grossMargin: netRevenue ? E.money((netRevenue - bookCost) / netRevenue * 100) : null } };
}
async function verifyInvoice(ctx, event, saved, transaction) {
  if (!Number(saved.amounts.deductibleInputVat)) return;
  if (!saved.invoiceNo) fail('确认分摊进项税时请填写系统已登记的发票号码；无票或不可抵扣请按0元核实');
  const proof=require('../finance/invoiceProof');
  const expense = event.entryType==='expense' && event.expenseId
    ? await M.Expense.findByPk(event.expenseId,{transaction,lock:transaction.LOCK.UPDATE}) : null;
  const owner=expense?.distributor_id || (await M.Store.findByPk(event.storeId,{transaction}))?.distributor_id;
  if(!owner || !canAccessDistributor(ctx.state.user,owner))fail('无法核对进项所属经销商');
  if(expense){
    const [face]=await E.select(`SELECT * FROM T_EXPENSE_INVOICE_EVIDENCE WHERE EXPENSE_ID=:id AND DISTRIBUTOR_ID=:owner AND INVOICE_NO=:no FOR UPDATE`,
      {id:expense.expense_id,owner,no:saved.invoiceNo},transaction);
    if(!require('../finance/evidenceQueue').matchesExpense(expense,face) || require('../finance/expenseInvoiceType').normalize(face.INVOICE_TYPE)!=='专票')
      fail('请先在费用票据核对中登记该费用对应的专票');
    const id='expense:'+expense.expense_id;
    proof.checkCapacity(await proof.usage(M,id,transaction),event.eventKey,Number(face.TAX_AMOUNT),saved.amounts.deductibleInputVat);
    saved.invoiceReference={source:'expense',expenseId:expense.expense_id,invoiceId:id,invoiceNo:saved.invoiceNo,taxAmount:Number(face.TAX_AMOUNT)};
    return;
  }
  const matches=await E.select(`SELECT DISTINCT i.INVOICE_ID id FROM T_PURCHASE_INVOICE i
    LEFT JOIN T_PURCHASE_INVOICE_NUMBER n ON i.INVOICE_ID=n.INVOICE_ID
    WHERE i.STATUS='active' AND i.DISTRIBUTOR_ID=:owner AND (i.INVOICE_NO=:number OR n.INVOICE_NO=:number)`,
    {owner,number:saved.invoiceNo},transaction);
  if(matches.length!==1)fail('请核实所属主体的有效发票。未登记或存在多个同号票组时不能分摊进项');
  const invoice=await M.PurchaseInvoice.findByPk(matches[0].id,{transaction,lock:transaction.LOCK.UPDATE});
  if(!invoice || invoice.status!=='active' || invoice.distributor_id!==owner ||
    require('../finance/expenseInvoiceType').normalize(invoice.invoice_type)!=='专票')fail('当前票组无效或非专票，请核实');
  const source=await E.select(`SELECT DISTINCT p.SETTLEMENT_ID, pay.REQUEST_ID purchaseId FROM T_PURCHASE_INVOICE_ALLOCATION a
    JOIN T_SETTLEMENT_PAYMENT_RECORD p ON p.PAYMENT_ID=a.PAYMENT_ID AND p.STATUS='active'
    JOIN T_SETTLEMENT s ON s.SETTLEMENT_ID=a.SETTLEMENT_ID AND s.SETTLEMENT_ID=p.SETTLEMENT_ID
    JOIN T_SETTLEMENT_ITEM li ON li.SETTLEMENT_ID=s.SETTLEMENT_ID
    JOIN T_PAYABLE pay ON pay.PAYABLE_ID=li.PAYABLE_ID AND pay.DISTRIBUTOR_ID=p.DISTRIBUTOR_ID
    WHERE a.INVOICE_ID=:id AND p.DISTRIBUTOR_ID=:owner AND p.SUPPLIER_NAME=:supplier
    AND s.IS_DELETED=0 AND s.STATUS NOT IN ('voided','cancelled')`,
    {id:invoice.invoice_id,owner,supplier:invoice.supplier_name},transaction);
  if(!source.length)fail('未找到当前票组的有效同主体、同供应商付款来源');
  for(const line of saved.itemTaxes || []) {
    const item=event.detailItems?.find(d=>String(d.itemId)===String(line.itemId));
    if(line.inputVat>0 && (item?.noPurchaseInput || (item?.purchaseSourceIds?.length &&
        !item.purchaseSourceIds.some(id=>source.some(row=>row.purchaseId===id)))))
      fail('商品行没有可匹配此票组的采购来源，请核实原采购单');
  }
  proof.checkCapacity(await proof.usage(M,invoice.invoice_id,transaction),event.eventKey,Number(invoice.tax_amount),saved.amounts.deductibleInputVat);
  saved.invoiceReference = { source: 'purchase_invoice', invoiceId: invoice.invoice_id, invoiceNo: invoice.invoice_no,
    supplierName: invoice.supplier_name, taxAmount: Number(invoice.tax_amount), allocationNote: '财务人工确认的销售成本/费用分摊依据，不等同于申报抵扣或自动SN分摊' };
}
async function lockStore(ctx, storeId, transaction) {
  const store = await M.Store.findByPk(storeId, { transaction, lock: transaction.LOCK.UPDATE });
  const user = ctx.state.user, ids = (user.accessibleStoreIds || []).map(String);
  if (!store || (!ids.includes('*') && !ids.includes(String(storeId))) || !canAccessDistributor(user, store.distributor_id)) ctx.throw(403, '无权处理此门店财务记录');
  return store;
}
async function isClosed(month, transaction) { return (await E.select('SELECT MONTH_KEY FROM T_FINANCIAL_PROFIT_PERIOD WHERE MONTH_KEY = :month', { month }, transaction)).length > 0; }
async function rawReport(filters, transaction, ignoreClosed = true) { return E.query(filters, require('./financialProfitController').calculateOrder, { transaction, ignoreClosed }); }
async function review(ctx) {
  roles(ctx);
  const body = ctx.request.body || {}, businessDate = validDate(body.businessDate);
  await M.sequelize.transaction(async transaction => {
    await lockStore(ctx, body.storeId, transaction);
    if (await isClosed(businessDate.slice(0,7), transaction)) ctx.throw(409, '该月份已关账，请在开放月份登记调整');
    const accessible = await require('./financialProfitController').resolveFilters({ ...ctx, query: { startDate: businessDate, endDate: businessDate } }, { reportOnly: false });
    const report = await rawReport(accessible, transaction);
    const event = [...report.items,...report.policyItems,...report.expenseEntries].find(row => row.eventKey === body.eventKey);
    if (!event || (event.storeId ? String(event.storeId) !== String(body.storeId) : String([...(event.scopeStoreIds || [])].map(String).sort()[0]) !== String(body.storeId))) ctx.throw(404, '当前权限范围内未找到待核实明细');
    if (event.sourceEventKey) ctx.throw(409, '独立调整记录不可覆盖，请通过另一条调整记录修正');
    if (event.reviewedBusinessDate && await isClosed(event.reviewedBusinessDate.slice(0,7), transaction)) ctx.throw(409, '原始核实记录已关账，改期也不可重写，请登记跨期调整');
    if (event.sourceHash !== body.sourceHash || Number(body.expectedRevision || 0) !== Number(event.reviewRevision || 0)) ctx.throw(409, '明细或核实记录已变化，请刷新后重新核实');
    const saved = reviewAmounts(event, body), revision = Number(event.reviewRevision || 0) + 1;
    await verifyInvoice(ctx, event, saved, transaction);
    await M.sequelize.query(`INSERT INTO T_FINANCIAL_PROFIT_REVIEW (EVENT_KEY,STORE_ID,BUSINESS_DATE,REVISION,SOURCE_HASH,REVIEW_JSON,UPDATE_TIME)
      VALUES (:key,:store,:date,:revision,:hash,:json,NOW(3)) ON DUPLICATE KEY UPDATE REVISION=VALUES(REVISION),SOURCE_HASH=VALUES(SOURCE_HASH),REVIEW_JSON=VALUES(REVIEW_JSON),UPDATE_TIME=NOW(3)`,
      { replacements: { key: event.eventKey, store: String(body.storeId), date: businessDate, revision, hash: event.sourceHash, json: JSON.stringify(saved) }, transaction });
    await recordBusinessAction({ businessType: 'financial_profit_review', businessId: event.eventKey, businessNo: event.entryNo, action: 'confirm_basis',
      user: ctx.state.user, comment: saved.reason, detail: { revision, before: event.review || null, after: saved, sourceHash: event.sourceHash }, transaction });
  });
  ctx.body = { code: 0, message: '财务依据已核实并留痕；资金、库存及销售考核数据保持原记录' };
}
function monthRange(month) {
  if (!/^\d{4}-\d{2}$/.test(String(month || ''))) fail('月份格式须为YYYY-MM');
  const startDate = validDate(`${month}-01`);
  const monthEnd = new Date(`${startDate}T00:00:00Z`); monthEnd.setUTCMonth(monthEnd.getUTCMonth() + 1); monthEnd.setUTCDate(0);
  const endDate = monthEnd.toISOString().slice(0,10);
  const today = new Date(Date.now() + 28800000).toISOString().slice(0,10);
  if (endDate >= today) fail('仅可对已经结束的月份执行月结');
  return { startDate, endDate };
}
function closeBlockers(report) {
  const all = [...report.items.map(row=>row.chainBroken || row.invoicePending || row.redInvoicePending ?
      {...row,status:row.chainBroken?'broken_return':'invoice_pending',pendingCostReason:row.pendingCostReason||'退货原单或销售实票未核实'}:row),
    ...report.policyItems.filter(row => row.entryType === 'policy'), ...report.expenseEntries,...(report.unperiodizedExpenses || []),
    ...(report.profitDetails || []).filter(row => row.profitStatus === 'pending').map(row => ({ ...row, status: 'management_pending', pendingCostReason: row.profitPendingReason }))];
  return all.filter(row => row.status !== 'confirmed').map(row => ({ eventKey: row.eventKey, entryNo: row.entryNo, status: row.status, reason: row.pendingCostReason || '尚未核实税务及分类依据' })).concat((report.discrepancies || []).filter(row => !row.resolved).map(row => ({ eventKey: row.eventKey, entryNo: row.entryNo, status: 'closed_difference', reason: row.reason })));
}
function snapshot(report, month, storeIds) {
  const data = { month, storeIds: storeIds.map(String).sort(), items: [...report.items].sort((a,b) => a.eventKey.localeCompare(b.eventKey)), policyItems: [...report.policyItems].sort((a,b) => a.eventKey.localeCompare(b.eventKey)), expenseEntries: [...report.expenseEntries].sort((a,b) => a.eventKey.localeCompare(b.eventKey)),
    managementAdjustments: [...(report.managementAdjustments || [])].sort((a,b) => a.eventKey.localeCompare(b.eventKey)),
    managementEvents: [...(report.managementEvents || [])].sort((a,b) => a.eventKey.localeCompare(b.eventKey)),
    formulaVersion: 'FINANCIAL_PROFIT_V2_20261023' };
  return { data, hash: E.hash(data) };
}
async function monthFilters(ctx, transaction) {
  if (!getUserRoles(ctx.state.user).includes('boss') || !(ctx.state.user.accessibleStoreIds || []).includes('*')) ctx.throw(403, '全公司月结仅允许有全部门店权限的BOSS执行');
  const dates = monthRange(ctx.request.body.month);
  const stores = await M.Store.findAll({ attributes: ['store_id'], order: [['store_id','ASC']], ...(transaction ? { transaction, lock: transaction.LOCK.UPDATE } : {}), raw: true });
  return { ...dates, storeIds: stores.map(row => String(row.store_id)), showBrokenReturns:true };
}
async function pendingExpenseBlockers(month, transaction) {
  const rows = await E.select(`SELECT EXPENSE_ID, EXPENSE_NO FROM T_EXPENSE
    WHERE IS_DELETED = 0 AND STATUS = 'pending_approval' AND PREPAID_EXPENSE_ACCOUNT_ID IS NULL
      AND (CASE WHEN AMORTIZATION_START_MONTH IS NOT NULL AND AMORTIZATION_END_MONTH IS NOT NULL
        THEN :month BETWEEN AMORTIZATION_START_MONTH AND AMORTIZATION_END_MONTH
        ELSE COALESCE(NULLIF(ACCOUNTING_MONTH, ''), DATE_FORMAT(EXPENSE_DATE, '%Y-%m')) = :month END)
    ORDER BY EXPENSE_NO`, { month }, transaction);
  const missing=await require('../finance/evidenceQueue').pending(month,transaction);
  return missing.concat(rows.map(row => ({ eventKey: 'pending-expense:' + row.EXPENSE_ID,
    entryNo: row.EXPENSE_NO, status: 'pending_approval', reason: '费用单仍待审批，请先完成审批' })));
}
// Some anomalies never enter the profit query because the original posting or
// the inner-joined settlement line is missing. Never infer an accounting date.
async function salesInvoiceBlockers(filters,transaction) {
  const saleDate=require('./commissionDates').saleSql('src');
  return E.select(`SELECT CONCAT('sale-integrity:',src.ORDER_ID) eventKey,src.ORDER_NO entryNo,'source_incomplete' status,
      CASE WHEN ${saleDate} IS NULL THEN '原销售缺入账日，请查归档日志'
        ELSE '原销售缺明细或总额与明细不符，请核对收款、商品及折扣' END reason
    FROM T_ORDER src LEFT JOIN (SELECT ORDER_ID,SUM(SUBTOTAL) amount FROM T_ORDER_ITEM GROUP BY ORDER_ID) li ON li.ORDER_ID=src.ORDER_ID
    WHERE src.IS_DELETED=0 AND src.ORDER_STATUS IN ('completed','archived','已归档','returned','已退单','return_pending')
      AND ((${saleDate} IS NULL AND (DATE(src.CREATE_TIME) BETWEEN :startDate AND :endDate OR EXISTS(
        SELECT 1 FROM T_BUSINESS_ACTION_LOG l WHERE l.BUSINESS_TYPE='sales_order' AND l.BUSINESS_ID=src.ORDER_ID
        AND l.ACTION IN ('archived','approved_and_archived') AND DATE(l.CREATE_TIME) BETWEEN :startDate AND :endDate)))
      OR (DATE(${saleDate}) BETWEEN :startDate AND :endDate AND (li.amount IS NULL OR src.TOTAL_AMOUNT<>li.amount)))
    UNION ALL
    SELECT CONCAT('return-integrity:',r.RETURN_ID),r.RETURN_NO,'source_incomplete','退货缺少有效原单、冲回入账、负向结算或原销售行'
    FROM T_SALES_RETURN_REQUEST r
    LEFT JOIN T_SALES_RETURN_SETTLEMENT s ON s.RETURN_ID=r.RETURN_ID AND s.ORDER_ID=r.ORDER_ID AND s.STORE_ID=r.STORE_ID
    LEFT JOIN T_ORDER src ON src.ORDER_ID=r.ORDER_ID AND src.STORE_ID=r.STORE_ID AND src.IS_DELETED=0
    LEFT JOIN (SELECT RETURN_ID,MIN(CREATE_TIME) posted FROM T_SALES_RETURN_GROSS_PROFIT GROUP BY RETURN_ID) g ON g.RETURN_ID=r.RETURN_ID
    WHERE r.STATUS='completed' AND DATE(COALESCE(g.posted,r.UPDATE_TIME,r.CREATE_TIME)) BETWEEN :startDate AND :endDate AND
      (src.ORDER_ID IS NULL OR g.posted IS NULL OR s.SETTLEMENT_ID IS NULL OR s.SETTLEMENT_STATUS='cancelled'
        OR NOT EXISTS(SELECT 1 FROM T_SALES_RETURN_SETTLEMENT_ITEM i WHERE i.SETTLEMENT_ID=s.SETTLEMENT_ID)
        OR EXISTS(SELECT 1 FROM T_SALES_RETURN_REQUEST_ITEM x WHERE x.RETURN_ID=r.RETURN_ID AND NOT EXISTS(
          SELECT 1 FROM T_SALES_RETURN_SETTLEMENT_ITEM i JOIN T_ORDER_ITEM oi ON oi.ITEM_ID=i.ORDER_ITEM_ID
          WHERE i.SETTLEMENT_ID=s.SETTLEMENT_ID AND i.RETURN_ID=r.RETURN_ID AND oi.ORDER_ID=r.ORDER_ID
            AND i.ORDER_ITEM_ID=x.ORDER_ITEM_ID AND i.QUANTITY=-x.QUANTITY)))
    UNION ALL
    SELECT DISTINCT CONCAT('return-ledger:',g.RETURN_ID),g.RETURN_NO,'source_incomplete','退货冲回缺少有效申请'
    FROM T_SALES_RETURN_GROSS_PROFIT g LEFT JOIN T_SALES_RETURN_REQUEST r ON r.RETURN_ID=g.RETURN_ID
      AND r.ORDER_ID=g.ORDER_ID AND r.STORE_ID=g.STORE_ID AND r.STATUS IN ('completed','approved')
    WHERE DATE(g.CREATE_TIME) BETWEEN :startDate AND :endDate AND r.RETURN_ID IS NULL`,
    {startDate:filters.startDate,endDate:filters.endDate},transaction);
}
async function previewClose(ctx) {
  roles(ctx);
  const filters = await monthFilters(ctx);
  if (await isClosed(ctx.request.body.month)) ctx.throw(409, '该月份已经关账');
  const report = await rawReport(filters, undefined, false);
  ctx.body = { code: 0, data: { month: ctx.request.body.month, summary: report.summary, blockers: [...closeBlockers(report), ...await pendingExpenseBlockers(ctx.request.body.month), ...await salesInvoiceBlockers(filters)], previewHash: snapshot(report, ctx.request.body.month, filters.storeIds).hash } };
}
async function close(ctx) {
  roles(ctx);
  const body = ctx.request.body || {};
  const proof = evidence(body);
  await M.sequelize.transaction(async transaction => {
    // Serialize month close with settlement price corrections before reading facts.
    await M.sequelize.query('SELECT STORE_ID FROM T_STORE ORDER BY STORE_ID FOR UPDATE', { transaction });
    const filters = await monthFilters(ctx, transaction);
    if (await isClosed(body.month, transaction)) ctx.throw(409, '该月份已经关账');
    const report = await rawReport(filters, transaction, false);
    if (closeBlockers(report).length || (await pendingExpenseBlockers(body.month, transaction)).length ||
        (await salesInvoiceBlockers(filters,transaction)).length) ctx.throw(409, '仍有费用待审批、票据待核实或销售退货关联不完整，不能关账');
    const frozen = snapshot(report, body.month, filters.storeIds);
    if (body.previewHash !== frozen.hash) ctx.throw(409, '报表已变化，请重新预览月结');
    await M.sequelize.query('INSERT INTO T_FINANCIAL_PROFIT_PERIOD (MONTH_KEY,SNAPSHOT_JSON,SNAPSHOT_HASH,CLOSED_BY,CLOSED_AT) VALUES (:month,:json,:hash,:name,NOW(3))',
      { replacements: { month: body.month, json: JSON.stringify(frozen.data), hash: frozen.hash, name: ctx.state.user.name || 'BOSS' }, transaction });
    await recordBusinessAction({ businessType: 'financial_profit_period', businessId: body.month, action: 'close', user: ctx.state.user,
      comment: proof.reason, detail: { hash: frozen.hash, summary: report.summary, evidence: proof.evidence }, transaction });
  });
  ctx.body = { code: 0, message: '月结快照已保存，后续差异请在开放月份登记调整' };
}
function adjustmentAmounts(body, original = {}) {
  if (['policy','policy_adjustment','policy_pending'].includes(original.entryType)) return { grossRevenue: 0, grossCost: 0, outputVat: 0, deductibleInputVat: 0, netRevenue: 0, bookCost: 0, grossProfit: 0, policyImpact: decimal(body.policyImpact, '政策损益调整', true) };

  const grossRevenue = decimal(body.grossRevenue, '含税收入调整', true), grossCost = decimal(body.grossCost, '含税成本调整', true);
  const outputVat = decimal(body.outputVat, '销项税调整', true), deductibleInputVat = decimal(body.inputVat, '分摊进项税调整', true);
  const netRevenue = E.money(grossRevenue - outputVat), bookCost = E.money(grossCost - deductibleInputVat);
  // Tax-only corrections are valid, but require explicit evidence in the same record.
  return { grossRevenue, grossCost, outputVat, deductibleInputVat, netRevenue, bookCost, grossProfit: E.money(netRevenue - bookCost) };
}
async function adjust(ctx) {
  roles(ctx);
  const body = ctx.request.body || {}, businessDate = validDate(body.businessDate), proof = evidence(body);
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(String(body.requestKey || ''))) fail('缺少有效的防重复提交编号');
  await M.sequelize.transaction(async transaction => {
    await lockStore(ctx, body.storeId, transaction);
    if (await isClosed(businessDate.slice(0,7), transaction)) ctx.throw(409, '调整日期必须属于开放月份');
    const periods = await E.select('SELECT * FROM T_FINANCIAL_PROFIT_PERIOD WHERE MONTH_KEY < :month', { month: businessDate.slice(0,7) }, transaction);
    let original;
    for (const period of periods) {
      const saved = E.parse(period.SNAPSHOT_JSON);
      original = [...saved.items,...saved.policyItems,...saved.expenseEntries].find(row => row.eventKey === body.sourceEventKey && String(row.storeId || row.scopeStoreIds?.[0]) === String(body.storeId));
      if (original) break;
    }
    if (!original && body.sourceDate) {
      const sourceDate = validDate(body.sourceDate);
      if (!await isClosed(sourceDate.slice(0,7), transaction)) ctx.throw(409, '原始日期须属于已关账月份');
      const sourceReport = await rawReport({ storeIds: [String(body.storeId)], startDate: sourceDate, endDate: sourceDate }, transaction);
      original = [...sourceReport.items,...sourceReport.policyItems,...sourceReport.expenseEntries].find(row => row.eventKey === body.sourceEventKey);
    }
    if (!original) ctx.throw(409, '未找到已关账期间的有效原始依据');
    const amounts = adjustmentAmounts(body, original);
    if (original.entryType === 'expense' && (amounts.grossRevenue !== 0 || amounts.outputVat !== 0)) ctx.throw(400, '费用调整不得填写销售收入或销项税');
    if (Object.values(amounts).every(value => value === 0)) fail('调整金额不能全部为0');
    const duplicate = await E.select('SELECT ADJUSTMENT_ID FROM T_FINANCIAL_PROFIT_ADJUSTMENT WHERE REQUEST_KEY = :key', { key: body.requestKey }, transaction);
    if (duplicate.length) ctx.throw(409, '此调整已保存，请刷新，不能重复提交');
    if (body.observedHash) {
      const sourceDate = validDate(body.sourceDate);
      const sourceFilters = await require('./financialProfitController').resolveFilters({ ...ctx, query: { startDate: sourceDate, endDate: sourceDate } }, { reportOnly: false });
      const live = await rawReport(sourceFilters, transaction);
      const observed = [...live.items,...live.policyItems,...live.expenseEntries].find(row => row.eventKey === body.sourceEventKey);
      if ((observed?.sourceHash || 'deleted') !== body.observedHash) ctx.throw(409, '原始依据再次变化，请重新查看差异后调整');
    }
    const category = original.entryType.startsWith('policy') ? 'policy' : original.entryType === 'expense' ? 'expense' : 'goods';
    const id = generateUUID(), saved = { ...proof, amounts, category, original, resolvedSourceHash: body.observedHash || null, sourceEventKey: body.sourceEventKey };
    await M.sequelize.query(`INSERT INTO T_FINANCIAL_PROFIT_ADJUSTMENT (ADJUSTMENT_ID,REQUEST_KEY,STORE_ID,BUSINESS_DATE,SOURCE_EVENT_KEY,DETAIL_JSON,CREATE_USER,CREATE_TIME)
      VALUES (:id,:key,:store,:date,:source,:json,:name,NOW(3))`, { replacements: { id, key: body.requestKey, store: String(body.storeId), date: businessDate,
        source: body.sourceEventKey, json: JSON.stringify(saved), name: ctx.state.user.name || ctx.state.user.phone || 'finance' }, transaction });
    await recordBusinessAction({ businessType: 'financial_profit_adjustment', businessId: id, action: 'create', user: ctx.state.user,
      comment: proof.reason, detail: saved, transaction });
  });
  ctx.body = { code: 0, message: '跨期调整已登记，原月结快照保持原值' };
}
async function history(ctx) {
  roles(ctx);
  const businessDate = validDate(ctx.query.businessDate);
  const filters = await require('./financialProfitController').resolveFilters({ ...ctx, query: { startDate: businessDate, endDate: businessDate } });
  const report = await E.query(filters, require('./financialProfitController').calculateOrder);
  const event = [...report.items,...report.policyItems,...report.expenseEntries].find(row => row.eventKey === ctx.query.eventKey);
  if (!event) ctx.throw(404, '无权查看该明细历史');
  ctx.body = { code: 0, data: await listBusinessActions('financial_profit_review', event.eventKey) };
}
async function recoveries(ctx) {
  roles(ctx);
  const {storeIds}=await require('./financialProfitController').resolveFilters(ctx);
  const orderNo=String(ctx.query.orderNo||'').trim();
  const results=await require('./recoveryAllocation').list(ctx.state.user,storeIds);
  ctx.body={code:0,data:results.filter(r=>!orderNo || r.orderNo===orderNo || r.lines.some(l=>l.soldNo===orderNo))};
}
async function allocate(ctx) {
  roles(ctx);
  const body=ctx.request.body || {};
  if (typeof body.receiptId!=='string' || typeof body.storeId!=='string') ctx.throw(400,'请选择回收单');
  await M.sequelize.transaction(async t=>{
    await lockStore(ctx,body.storeId,t);
    await require('./recoveryAllocation').confirm(body,ctx.state.user,t);
  });
  ctx.body={code:0,message:'回收成本已分摊，未改变原采购税额及经营毛利'};
}
module.exports = { recoveries, allocate, history, review, previewClose, close, adjust, reviewAmounts, adjustmentAmounts, validDate, monthRange, closeBlockers, snapshot };
