const { QueryTypes } = require('sequelize');
const { sequelize } = require('../../models');
const { expandExpenseRows } = require('./expenseAmortization');

function amount(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

function parseDetails(value) {
  if (Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(value || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

async function summarizeAllocatedExpenses({ storeIds = [], dateMode = 'date', startDate, endDate, monthKeys = [], transaction = null } = {}) {
  const selectedStoreIds = [...new Set((storeIds || []).map(String).filter(Boolean))];
  if (!selectedStoreIds.length) return { amount: 0, productAmount: 0, productExpenseCount: 0, expenseCount: 0, byType: [], byStore: [] };

  const selectedStores = await sequelize.query(
    'SELECT STORE_ID AS storeId, NAME AS storeName, DISTRIBUTOR_ID AS distributorId FROM T_STORE WHERE STORE_ID IN (:storeIds)',
    { replacements: { storeIds: selectedStoreIds }, type: QueryTypes.SELECT, transaction }
  );
  const distributorIds = [...new Set(selectedStores.map(row => String(row.distributorId || '')).filter(Boolean))];
  const distributorStores = distributorIds.length
    ? await sequelize.query(
      'SELECT STORE_ID AS storeId, NAME AS storeName, DISTRIBUTOR_ID AS distributorId FROM T_STORE WHERE DISTRIBUTOR_ID IN (:distributorIds) AND STATUS = 1 AND IS_DELETED = 0',
      { replacements: { distributorIds }, type: QueryTypes.SELECT, transaction }
    )
    : [];
  const storesByDistributor = new Map();
  distributorStores.forEach(row => {
    const key = String(row.distributorId || '');
    const list = storesByDistributor.get(key) || [];
    list.push(String(row.storeId));
    storesByDistributor.set(key, list);
  });
  const storeNameMap = new Map([...selectedStores, ...distributorStores].map(row => [String(row.storeId), row.storeName || String(row.storeId)]));

  const businessDateSql = dateMode === 'financial_period' ? "CASE WHEN e.ACCOUNTING_MONTH REGEXP '^[0-9]{4}-(0[1-9]|1[0-2])$' THEN CONCAT(e.ACCOUNTING_MONTH, '-01') ELSE e.EXPENSE_DATE END" : 'e.EXPENSE_DATE';
  const dateClause = dateMode === 'accounting_month'
    ? 'AND e.ACCOUNTING_MONTH IN (:monthKeys)'
    : `AND ((${businessDateSql}) BETWEEN :startDate AND :endDate ${dateMode === 'financial_period' ? `OR (${businessDateSql}) IS NULL` : ''})`;
  const replacements = { storeIds: selectedStoreIds, distributorIds, startDate, endDate, monthKeys,
    startMonth: String(startDate || monthKeys[0] || '').slice(0, 7), endMonth: String(endDate || monthKeys[monthKeys.length - 1] || '').slice(0, 7) };
  const lineItems = "CASE WHEN JSON_VALID(e.EXPENSE_ITEMS_JSON) THEN e.EXPENSE_ITEMS_JSON ELSE '[]' END";
  const rows = await sequelize.query(
    `SELECT e.EXPENSE_ID AS expenseId, e.EXPENSE_NO AS expenseNo, e.SOURCE_TYPE AS expenseSourceType, e.SOURCE_NO AS expenseSourceNo, e.INVOICE_NO AS invoiceNo, e.HAS_INVOICE AS hasInvoice, e.EXPENSE_TYPE AS expenseType, e.EXPENSE_ITEMS_JSON AS expenseItemsJson, e.AMOUNT AS amount,
            e.STORE_ID AS sourceStoreId, e.DISTRIBUTOR_ID AS distributorId, e.ACCOUNTING_MONTH AS accountingMonth,
            e.AMORTIZATION_START_MONTH AS amortizationStartMonth, e.AMORTIZATION_END_MONTH AS amortizationEndMonth,
            ${businessDateSql} AS businessDate, e.ATTRIBUTION_TYPE AS attributionType, e.ATTRIBUTION_DETAILS_JSON AS attributionDetails
       FROM T_EXPENSE e
      WHERE e.IS_DELETED = 0
        AND e.PREPAID_EXPENSE_ACCOUNT_ID IS NULL
        ${dateMode === 'financial_period' ? '' : 'AND e.AFFECTS_STORE_PROFIT = 1'}
        AND e.STATUS IN ('pending_payment', 'pending', 'processing', 'approved', 'paid')
        AND (e.STORE_ID IN (:storeIds) OR e.DISTRIBUTOR_ID IN (:distributorIds)
          OR (e.ATTRIBUTION_TYPE = 'STORE' AND JSON_VALID(e.ATTRIBUTION_DETAILS_JSON)
            AND EXISTS (SELECT 1 FROM JSON_TABLE(CASE WHEN JSON_VALID(e.ATTRIBUTION_DETAILS_JSON) THEN e.ATTRIBUTION_DETAILS_JSON ELSE '[]' END, '$[*]' COLUMNS (target_id VARCHAR(64) PATH '$.target_id')) allocation_target
              WHERE allocation_target.target_id IN (:storeIds)))
          OR EXISTS (SELECT 1 FROM JSON_TABLE(${lineItems}, '$[*].attribution.stores[*]' COLUMNS (
            store_id VARCHAR(64) PATH '$.target_id')) line_store WHERE line_store.store_id IN (:storeIds)))
        AND (${dateClause.replace(/^AND\s+/, '')}
          OR (e.AMORTIZATION_START_MONTH <= :endMonth AND e.AMORTIZATION_END_MONTH >= :startMonth)
          OR EXISTS (SELECT 1 FROM JSON_TABLE(${lineItems}, '$[*].attribution' COLUMNS (
            start_month VARCHAR(7) PATH '$.startMonth', end_month VARCHAR(7) PATH '$.endMonth')) line_period
            WHERE line_period.start_month <= :endMonth AND line_period.end_month >= :startMonth))`,
    { replacements, type: QueryTypes.SELECT, transaction }
  );

  const byType = new Map();
  const byStore = new Map();
  const byStoreType = new Map();
  const countedExpenses = new Set();
  const entries = [];
  let total = 0;
  let productAmount = 0;
  let productExpenseCount = 0;
  const productExpenseIds = new Set();

  require('./expenseItems').expand(rows, { dateMode, startDate, endDate, monthKeys }).forEach(row => {
    const expenseAmount = amount(row.amount);
    const expenseItems = parseDetails(row.expenseItemsJson).filter(item => Number(item.amount) > 0);
    const type = String(row.attributionType || 'STORE').toUpperCase();
    const details = parseDetails(row.attributionDetails);
    if (type === 'PRODUCT_SIDE') {
      // Source store scopes visibility only; it does not bear this department expense.
      if (selectedStoreIds.includes(String(row.sourceStoreId || ''))) {
        productAmount += expenseAmount;
        productExpenseIds.add(String(row.expenseId));productExpenseCount=productExpenseIds.size;
        entries.push({ expenseId: row.expenseId, expenseTypeKey: row.expenseTypeKey, amortizationMonth: row.amortizationMonth, amortizationStartMonth: row.amortizationStartMonth, amortizationEndMonth: row.amortizationEndMonth, invoiceEvidence: { invoiceNo: row.invoiceNo || '', hasInvoice: Number(row.hasInvoice || 0) }, storeId: String(row.sourceStoreId), businessDate: row.businessDate, category: 'product', expenseType: row.expenseType, amount: expenseAmount });
      }
      return;
    }
    if (['PERSONAL', 'REBATE'].includes(type)) return;
    let allocations = [];
    let distributorExpense = false;

    if ((type === 'STORE' && details.length) || (type === 'COMPANY' && details.some(item => String(item.target_type || item.targetType || '').toLowerCase() === 'store'))) {
      allocations = details
        .filter(item => String(item.target_type || item.targetType || 'store').toLowerCase() === 'store')
        .map(item => ({ storeId: String(item.target_id || item.targetId || ''), storeName: item.target_name || item.targetName || '', amount: amount(item.amount) }))
        .filter(item => item.storeId);
    } else if (type === 'COMPANY' && details.some(item => String(item.target_type || item.targetType || '').toLowerCase() === 'distributor')) {
      const target = details.find(item => String(item.target_type || item.targetType || '').toLowerCase() === 'distributor');
      const distributorId = String(target.target_id || target.targetId || row.distributorId || '');
      const allStores = storesByDistributor.get(distributorId) || [];
      distributorExpense = allStores.length > 0 && allStores.every(id => selectedStoreIds.includes(id));
      if (distributorExpense) allocations = [{ storeId: '', storeName: target.target_name || target.targetName || '公司费用', amount: expenseAmount }];
    } else if (row.sourceStoreId) {
      // Compatibility for historical store/company expenses without allocation targets.
      allocations = [{ storeId: String(row.sourceStoreId), storeName: storeNameMap.get(String(row.sourceStoreId)) || '', amount: expenseAmount }];
    }

    const selectedAllocations = allocations.filter(item => !item.storeId || selectedStoreIds.includes(item.storeId));
    if (!selectedAllocations.length) return;
    const allocatedTotal = amount(selectedAllocations.reduce((sum, item) => sum + item.amount, 0));
    if (allocatedTotal <= 0) return;
    for (const item of selectedAllocations) entries.push({ expenseId: row.expenseId, expenseNo: row.expenseNo, expenseSourceType: row.expenseSourceType, expenseSourceNo: row.expenseSourceNo, accountingMonth: row.amortizationMonth || row.accountingMonth, expenseTypeKey: row.expenseTypeKey, amortizationMonth: row.amortizationMonth, amortizationStartMonth: row.amortizationStartMonth, amortizationEndMonth: row.amortizationEndMonth, storeName: item.storeName || storeNameMap.get(item.storeId), invoiceEvidence: { invoiceNo: row.invoiceNo || '', hasInvoice: Number(row.hasInvoice || 0) }, storeId: item.storeId || null, scopeStoreIds: item.storeId ? null : [...(storesByDistributor.get(String(row.distributorId || '')) || [])].sort(), businessDate: row.businessDate, category: type === 'COMPANY' && !item.storeId ? 'company' : 'store', expenseType: row.expenseType, amount: item.amount });
    total += allocatedTotal;
    countedExpenses.add(String(row.expenseId));

    const itemTotal = amount(expenseItems.reduce((sum, item) => sum + Number(item.amount || 0), 0));
    const typeItems = itemTotal > 0 ? expenseItems : [{ expenseType: row.expenseType || '其他', amount: expenseAmount }];
    typeItems.forEach(item => {
      const typeName = item.expenseType || '其他';
      const typeAmount = itemTotal > 0 ? amount(allocatedTotal * Number(item.amount || 0) / itemTotal) : allocatedTotal;
      const typeSummary = byType.get(typeName) || { amount: 0, expenseIds: new Set() };
      typeSummary.amount += typeAmount;
      typeSummary.expenseIds.add(String(row.expenseId));
      byType.set(typeName, typeSummary);
    });

    selectedAllocations.filter(item => item.storeId).forEach(item => {
      const storeSummary = byStore.get(item.storeId) || { storeId: item.storeId, storeName: item.storeName || storeNameMap.get(item.storeId) || item.storeId, amount: 0, expenseIds: new Set() };
      storeSummary.amount += item.amount;
      storeSummary.expenseIds.add(String(row.expenseId));
      byStore.set(item.storeId, storeSummary);

      const storeTypeKey = `${item.storeId}\u0000${row.expenseType || '其他'}`;
      const storeTypeSummary = byStoreType.get(storeTypeKey) || {
        storeId: item.storeId,
        storeName: item.storeName || storeNameMap.get(item.storeId) || item.storeId,
        expenseType: row.expenseType || '其他',
        amount: 0,
        expenseIds: new Set()
      };
      storeTypeSummary.amount += item.amount;
      storeTypeSummary.expenseIds.add(String(row.expenseId));
      byStoreType.set(storeTypeKey, storeTypeSummary);
    });
  });

  // Actual recoveries after reimbursement reverse the product expense once, in the recovery period.
  // They are separate source facts; never rewrite the original paid expense or closed month.
  const recovered = await sequelize.query(`SELECT RECOVERY_ID AS recoveryId, STORE_ID AS storeId,
      AMOUNT AS amount, RECOVERY_DATE AS recoveryDate, ACCOUNTING_MONTH AS accountingMonth, EXPENSE_ID AS originalExpenseId
    FROM T_SN_SALES_BONUS_RECOVERY
    WHERE DESTINATION='company' AND STORE_ID IN (:storeIds)
      AND ${dateMode === 'accounting_month' ? 'ACCOUNTING_MONTH IN (:monthKeys)' : dateMode === 'financial_period'
        ? "CONCAT(ACCOUNTING_MONTH,'-01') BETWEEN :startDate AND :endDate" : 'RECOVERY_DATE BETWEEN :startDate AND :endDate'}`,
    { replacements, type: QueryTypes.SELECT, transaction });
  for (const row of recovered) {
    const value = -amount(row.amount);
    productAmount += value;
    entries.push({ expenseId: `bonus-recovery:${row.recoveryId}`, originalExpenseId: row.originalExpenseId,
      storeId: row.storeId, category: 'product', expenseType: '销售红包追回', amount: value,
      businessDate: dateMode === 'financial_period' ? row.accountingMonth + '-01' : row.recoveryDate });
  }
  return {
    entries,
    amount: amount(total),
    productAmount: amount(productAmount),
    productExpenseCount,
    expenseCount: countedExpenses.size,
    byType: [...byType.entries()].map(([expenseType, row]) => ({ expenseType, amount: amount(row.amount), expenseCount: row.expenseIds.size })).sort((a, b) => b.amount - a.amount),
    byStore: [...byStore.values()].map(row => ({ storeId: row.storeId, storeName: row.storeName, amount: amount(row.amount), expenseCount: row.expenseIds.size })).sort((a, b) => b.amount - a.amount),
    byStoreType: [...byStoreType.values()].map(row => ({
      storeId: row.storeId,
      storeName: row.storeName,
      expenseType: row.expenseType,
      amount: amount(row.amount),
      expenseCount: row.expenseIds.size
    })).sort((a, b) => a.storeId.localeCompare(b.storeId) || a.expenseType.localeCompare(b.expenseType, 'zh-CN'))
  };
}

module.exports = { summarizeAllocatedExpenses };
