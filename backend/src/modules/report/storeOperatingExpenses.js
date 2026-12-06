const { QueryTypes } = require('sequelize');
const { sequelize } = require('../../models');
const { load: loadCommission } = require('./employeeProfitSummary');
const { monthsBetween } = require('../finance/expenseAmortization');
const { isSelfOnlyReportUser } = require('../../utils/storePermissions');

const START_MONTH = '2026-11';
const MONTHLY_SALARY = 6000;
const money = amount => Math.round((amount + Number.EPSILON) * 100) / 100;
const sum = (rows, key) => money(rows.reduce((total, row) => total + Number(row[key] || 0), 0));

function classifyExpense(row) {
  const type = String(row.expenseType || '');
  if (/押金/.test(type)) return 'deposit';
  if (row.expenseSourceType === 'purchase' || /采购垫付|采购费[（(]可售商品[）)]/.test(type)) return 'purchase';
  if (/样机/.test(type)) return 'daily';
  if (/房租|租金|物业|水费|电费|水电/.test(type)) return 'facility';
  return 'daily';
}

function splitExpenses(entries) {
  const categories = { facility: 0, daily: 0, purchase: 0, deposit: 0, facilityPending: 0 };
  for (const row of entries) {
    const category = classifyExpense(row);
    const amount = Number(row.bookCost ?? row.amount ?? 0);
    categories[category] += amount;
    if (category === 'facility' && /房租|租金|物业/.test(row.expenseType || '') && !row.amortizationMonth) {
      categories.facilityPending += amount;
    }
  }
  return Object.fromEntries(Object.entries(categories).map(([key, amount]) => [key, money(amount)]));
}

function commissionByStore(rows, storeIds) {
  const totals = new Map(storeIds.map(id => [id, { knownCommission: 0, commissionPending: false }]));
  const add = (id, value) => {
    const row = totals.get(String(id));
    if (!row) return;
    if (value == null) row.commissionPending = true;
    else row.knownCommission += Number(value);
  };
  for (const row of rows) {
    if (row.sideName !== '销售端') continue;
    add(row.storeId, row.salesCommission);
    const ids = row.commissionStoreIds?.length ? row.commissionStoreIds : [row.storeId];
    if (ids.length === 1) add(ids[0], row.storeCommission);
    else if (row.storeCommission == null || Number(row.storeCommission) !== 0) {
      for (const id of ids) add(id, null);
    }
  }
  return totals;
}

function rollup(rows) {
  const fields = ['facility', 'daily', 'purchase', 'deposit', 'facilityPending', 'salary', 'knownCommission',
    'recordedHistoricalCost', 'headcountMonths', 'monthlyBasePayrollBudget'];
  const result = Object.fromEntries(fields.map(key => [key, sum(rows, key)]));
  result.partialMonth = rows.some(row => row.partialMonth);
  result.commissionPending = rows.some(row => row.commissionPending);
  result.hasHistorical = rows.some(row => row.hasHistorical);
  result.knownPersonnel = money(result.salary + result.knownCommission);
  result.operatingExpense = result.partialMonth ? null
    : money(result.facility + result.daily + result.knownPersonnel + result.recordedHistoricalCost);
  return result;
}

const select = (sql, replacements) => sequelize.query(sql, { replacements, type: QueryTypes.SELECT });

async function load(user, filters, result) {
  if (!filters.storeIds.length || filters.endDate.slice(0, 7) < START_MONTH || filters.orderNo || filters.status) return null;
  const startDate = filters.startDate < START_MONTH + '-01' ? START_MONTH + '-01' : filters.startDate;
  const months = monthsBetween(startDate.slice(0, 7), filters.endDate.slice(0, 7)).map(month => {
    const lastDay = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).toISOString().slice(0, 10);
    return { month, lastDay, startDate: startDate > month + '-01' ? startDate : month + '-01',
      endDate: filters.endDate < lastDay ? filters.endDate : lastDay };
  });
  const closedMonths = new Set((result.periods || []).map(period => period.month));
  const [stores, headcounts, locked] = await Promise.all([
    select('SELECT STORE_ID storeId, DISTRIBUTOR_ID distributorId FROM T_STORE WHERE STORE_ID IN (:storeIds)', filters),
    select(`SELECT st.STORE_ID storeId, COUNT(DISTINCT st.STAFF_ID) headcount FROM T_STAFF st
      WHERE st.IS_DELETED=0 AND st.STATUS=1 AND COALESCE(st.IS_BACKEND_ACCOUNT,0)=0 AND st.STORE_ID IN (:storeIds)
      AND (st.ROLE_CODE IN (:roles) OR EXISTS (SELECT 1 FROM T_STAFF_ROLE sr JOIN T_ROLE r ON r.ROLE_ID=sr.ROLE_ID
      WHERE sr.STAFF_ID=st.STAFF_ID AND r.STATUS=1 AND r.ROLE_CODE IN (:roles))) GROUP BY st.STORE_ID`, {
      storeIds: filters.storeIds, roles: ['manager','store_manager','clerk','staff','salesperson']
    }),
    select(`SELECT MONTH_KEY month, DISTRIBUTOR_ID distributorId FROM T_EXPENSE_ACCOUNTING_PERIOD
      WHERE STATUS<>'open' AND MONTH_KEY IN (:months)`, { months: months.map(period => period.month) })
  ]);
  const payroll = new Map(headcounts.map(row => [String(row.storeId), Number(row.headcount)]));
  const lockedKeys = new Set(locked.map(row => row.month + ':' + row.distributorId));
  const qualified = month => stores.filter(store => !closedMonths.has(month) && !lockedKeys.has(month + ':' + store.distributorId));
  if (!months.some(period => qualified(period.month).length)) return null;

  const map = new Map(stores.map(store => [String(store.storeId), []]));
  const entries = (result.expenseEntries || []).filter(row => row.category === 'store' && row.storeId);
  const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  const modernEntries = new Set();
  const selfOnly = isSelfOnlyReportUser(user);
  for (const period of months) {
    const openIds = new Set(qualified(period.month).map(st => String(st.storeId)));
    const partialMonth = period.startDate !== period.month + '-01' || period.endDate !== period.lastDay || today < period.lastDay;
    const endDate = period.endDate < today ? period.endDate : today;
    const report = !selfOnly && openIds.size && endDate >= period.startDate
      ? await loadCommission(user, { startDate: period.startDate, endDate, reportRole: 'all' }) : { rows: [] };
    const commissions = commissionByStore(report.rows, [...openIds]);
    for (const [id, list] of map) {
      if (!openIds.has(id)) continue;
      const scoped = entries.filter(row => String(row.storeId) === id && String(row.businessDate).startsWith(period.month));
      scoped.forEach(row => modernEntries.add(row));
      const count = payroll.get(id) || 0;
      const monthlySalary = count * MONTHLY_SALARY;
      const commission = commissions.get(id);
      list.push({ ...splitExpenses(scoped), salary: partialMonth ? 0 : monthlySalary,
        monthlyBasePayrollBudget: monthlySalary, headcountMonths: count, partialMonth,
        knownCommission: commission.knownCommission, commissionPending: commission.commissionPending || selfOnly || partialMonth });
    }
  }
  const activeBreakdowns = new Set([...map].filter(([, list]) => list.length).map(([id]) => id));
  for (const [id, list] of map) {
    const historical = entries.filter(row => String(row.storeId) === id && !modernEntries.has(row));
    if (historical.length) list.push({ hasHistorical: true,
      recordedHistoricalCost: sum(historical.map(row => ({ cost: row.bookCost ?? row.amount })), 'cost') });
  }
  const all = [...map.values()].flat();
  const byStore = new Map([...map].filter(([id]) => activeBreakdowns.has(id)).map(([id, rows]) => [id, rollup(rows)]));
  return { byStore, total: rollup(all), excludedEntries: new Set([...modernEntries]
    .filter(row => ['purchase', 'deposit'].includes(classifyExpense(row)))) };
}

module.exports = { load, splitExpenses, commissionByStore, rollup };
