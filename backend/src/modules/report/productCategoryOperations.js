const { QueryTypes, Op } = require('sequelize');
const { sequelize, Product, ProductCategory, OrderItem } = require('../../models');
const { resolveFilters, queryFinancialProfit } = require('./financialProfitController');
const { buildFinanceCategoryIndex, RealtimeSqlDashboardDataSource } = require('./dashboardDataSource');
const { summarizeTrend } = require('./dashboardService');
const { isProductWarehouse } = require('./profitAttribution');

const dataSource = new RealtimeSqlDashboardDataSource({ maxConcurrentQueries: 4 });

const pairs = [
  { distributorId: 'DIST001', company: '艾诺云', supplier: '长虹佳华', aliases: ['长虹佳华', '四川长虹佳华', '四川长虹佳华信息产品有限责任公司', '佳华'] },
  { distributorId: 'DIST002', company: '艾诺志兴', supplier: '天津汇一', aliases: ['天津汇一', '天津汇一科技有限公司', '汇一'] }
];
const groups = ['笔记本', '台机', '手机', '平板'];
const cents = value => Math.round(Number(value) * 100);
const localDate = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format();
const iso = (year, month, day) => new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10);
const select = (sql, replacements) => sequelize.query(sql, { replacements, type: QueryTypes.SELECT });

function monthRanges(value, today) {
  const month = value || today.slice(0, 7);
  if (!/^20\d\d-(0[1-9]|1[0-2])$/.test(month) || month > today.slice(0, 7)) {
    throw Object.assign(new Error('请选择有效统计月份'), { status: 400 });
  }
  const [year, number] = month.split('-').map(Number);
  const elapsed = month === today.slice(0, 7) ? Number(today.slice(-2)) : Infinity;
  const range = (y, m) => ({ startDate: iso(y, m, 1), endDate: iso(y, m, Math.min(elapsed, Number(iso(y, m + 1, 0).slice(-2)))) });
  return { current: range(year, number), previous: range(year, number - 1), yoy: range(year - 1, number) };
}

function quarterRange(value, today) {
  const current = `${today.slice(0, 4)}-Q${Math.ceil(Number(today.slice(5, 7)) / 3)}`;
  const quarter = value || current;
  if (!/^20\d\d-Q[1-4]$/.test(quarter) || quarter > current) throw Object.assign(new Error('请选择有效季度'), { status: 400 });
  const year = Number(quarter.slice(0, 4));
  const month = Number(quarter.slice(-1)) * 3 - 2;
  return { quarter, startDate: iso(year, month, 1), endExclusive: iso(year, month + 3, 1), endDate: iso(year, month + 3, 0) };
}

const comparison = (current, base) => current == null || base == null ? { difference: null, rate: null } : {
  difference: (cents(current) - cents(base)) / 100,
  rate: base > 0 ? Number(((current - base) * 100 / base).toFixed(2)) : null
};

function productMetrics(report) {
  const events = report.profitDetails;
  const transactions = events.filter(row => ['sale', 'return'].includes(row.entryType));
  const eligible = transactions.filter(row => row.productGrossProfit != null && row.grossRevenue != null && Number.isFinite(Number(row.grossRevenue)));
  const totals = eligible.reduce((result, row) => ({
    revenue: result.revenue + cents(row.grossRevenue), profit: result.profit + cents(row.productGrossProfit)
  }), { revenue: 0, profit: 0 });
  const pending = events.filter(row => row.productGrossProfit == null).length;
  const hasKnown = events.some(row => row.productGrossProfit != null &&
    (['sale', 'return'].includes(row.entryType) || Number(row.productGrossProfit) !== 0));
  return { grossProfit: pending && !hasKnown ? null : report.summary.knownProductGrossProfit,
    grossMargin: totals.revenue > 0 ? Number((totals.profit * 100 / totals.revenue).toFixed(2)) : null,
    pending, excludedFromMargin: transactions.length - eligible.length };
}

function buildProductKpis(periods, inventory) {
  const metric = key => ({ value: periods.current[key], yoy: comparison(periods.current[key], periods.yoy[key]),
    mom: comparison(periods.current[key], periods.previous[key]) });
  const rate = key => {
    const result = metric(key);
    return { ...result, yoy: { ...result.yoy, rate: null }, mom: { ...result.mom, rate: null } };
  };
  return { salesAmount: metric('salesAmount'), grossProfit: metric('grossProfit'), grossMargin: rate('grossMargin'),
    orderCount: metric('orderCount'), averageOrderValue: metric('averageOrderValue'),
    inventoryAmount: { value: inventory, yoy: comparison(null, null), mom: comparison(null, null), reason: '无库存历史快照' } };
}

async function eventAllocations(events, categoryByProduct) {
  const ids = [...new Set(events.flatMap(event => (event.detailItems || []).map(item => item.itemId)).filter(Boolean))];
  const saleIds = events.filter(e => e.entryType === 'sale' && !e.closed).map(e => e.orderId).filter(Boolean);
  const returns = events.filter(e => e.entryType === 'return' && !e.closed).map(e => e.eventKey.slice(7));
  const [items, sales, adjustments] = await Promise.all([
    ids.length ? OrderItem.findAll({ where: { item_id: { [Op.in]: ids } }, attributes: ['item_id', 'product_id', 'pn_code'], raw: true }) : [],
    saleIds.length ? select(`SELECT h.SOURCE_ORDER_ID AS id, i.PRODUCT_ID AS productId, i.PN_CODE AS pn, i.GROSS_PROFIT_AMOUNT - COALESCE(costLine.costDelta,0) AS amount
      FROM T_PRODUCT_SETTLEMENT_ORDER h JOIN T_PRODUCT_SETTLEMENT_ITEM i ON i.SETTLEMENT_ID = h.SETTLEMENT_ID
      ${require('./soldCostRevision').join('h','i')}
      WHERE h.STATUS = 'posted' AND h.SOURCE_ORDER_ID IN (:ids)`, { ids: saleIds }) : [],
    returns.length ? select(`SELECT h.SOURCE_RETURN_ID AS id, i.PRODUCT_ID AS productId, i.PN_CODE AS pn, i.GROSS_PROFIT_AMOUNT AS amount
      FROM T_PRODUCT_SETTLEMENT_ADJUSTMENT h JOIN T_PRODUCT_SETTLEMENT_ADJUSTMENT_ITEM i ON i.ADJUSTMENT_ID = h.ADJUSTMENT_ID
      WHERE h.STATUS = 'posted' AND h.SOURCE_RETURN_ID IN (:ids)`, { ids: returns }) : []
  ]);
  const pendingGroups = new Map();
  const zero = require('./zeroSettlement');
  for (const [ids, rows, returned] of [[saleIds, sales, false], [returns, adjustments, true]]) {
    const posted = new Set(rows.map(r => r.id));
    const pending = await zero.pendingLines(select, ids.filter(id => !posted.has(id)), returned);
    for (const [id,lines] of pending) {
      if (zero.total(lines) === null) pendingGroups.set((returned?'return:':'sale:')+id,lines);
      if (zero.total(lines) !== null) rows.push(...lines.map(line => ({ ...line, amount:line.gross_profit_amount })));
    }
  }
  const productByItem = new Map(items.map(item => [String(item.item_id), item.product_id]));
  const index = new Map();
  for (const [type, rows] of [['sale', sales], ['return', adjustments]]) {
    for (const row of rows) {
      const key = `${type}:${row.id}`;
      if (!index.has(key)) index.set(key, []);
      index.get(key).push({ productId: row.productId, pn: row.pn, path: categoryByProduct.get(row.productId) || '', amount: cents(row.amount) });
    }
  }
  const allocations = events.flatMap(event => {
    const detail = event.detailItems || [];
    const paths = [...new Set(detail.map(item => categoryByProduct.get(productByItem.get(String(item.itemId))) || ''))];
    const mapped = event.productId ? categoryByProduct.get(event.productId) : paths.length === 1 ? paths[0] : '';
    const value = event.productGrossProfit;
    if (value == null) return [{ path: mapped || '', amount: null }];
    const split = index.get(event.eventKey) || [];
    if (mapped || !split.length) return [{ path: mapped || '', amount: cents(value) }];
    const remainder = cents(value) - split.reduce((sum, row) => sum + row.amount, 0);
    return remainder ? [...split, { path: '', amount: remainder }] : split;
  });
  return { allocations, settlementByEvent: index, items,
    estimates:await require('./salesContribution').estimates(select,pendingGroups) };
}

function distribution(allocations, path) {
  const result = new Map();
  for (const row of allocations) {
    if (row.amount === 0 || (path && row.path !== path && !row.path.startsWith(`${path}/`))) continue;
    const suffix = path ? row.path.slice(path.length).replace(/^\//, '') : row.path;
    const name = suffix.split('/')[0] || (path ? '本级商品' : '未归类');
    const childPath = suffix ? [path, name].filter(Boolean).join('/') : null;
    const key = JSON.stringify([name, childPath]);
    const cell = result.get(key) || { name, path: childPath, hasChildren: false, knownCents: 0, pendingCount: 0 };
    cell.hasChildren ||= suffix.includes('/');
    if (row.amount === null) cell.pendingCount++;
    else cell.knownCents += row.amount;
    result.set(key, cell);
  }
  return [...result.values()].map(({ knownCents, ...row }) => ({ ...row, knownAmount: knownCents / 100,
    amount: row.pendingCount ? null : knownCents / 100 })).sort((a, b) => b.knownAmount - a.knownAmount);
}

async function categoryIndex() {
  const categories = await ProductCategory.findAll({ raw: true });
  return buildFinanceCategoryIndex(categories.map(row => ({ categoryId: row.category_id, parentId: row.parent_id,
    name: row.name, level: row.level, sortOrder: row.sort_order, status: row.status })));
}

function workspaceRanges(query, today) {
  if (query.workspace !== '1' || (!query.from && !query.to)) return monthRanges(String(query.month || ''), today);
  const startDate = String(query.from), endDate = String(query.to);
  const valid = day => /^20\d{2}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0,10) === day;
  if (!valid(startDate) || !valid(endDate) || startDate > endDate || endDate > today ||
      Date.parse(endDate) - Date.parse(startDate) >= 92 * 86400000) {
    throw Object.assign(new Error('请选择截至今天、不超过 92 天的有效日期范围'), { status: 400 });
  }
  const before = day => new Date(Date.parse(day) - 86400000).toISOString().slice(0,10);
  const lastYear = day => {
    const [y,m,d] = day.split('-').map(Number);
    return iso(y-1,m,Math.min(d,Number(iso(y-1,m+1,0).slice(-2))));
  };
  return { current: {startDate,endDate}, previous: {endDate:before(startDate),
    startDate:before(new Date(2*Date.parse(startDate)-Date.parse(endDate)).toISOString().slice(0,10))},
    yoy:{startDate:lastYear(startDate),endDate:lastYear(endDate)} };
}

async function profit(ctx) {
  const today = localDate();
  const overviewService = require('./productOverview');
  const config = ctx.query.workspace === '1' ? overviewService.configuration(ctx.query) : null;
  const ranges = workspaceRanges(ctx.query, today);
  const filters = await resolveFilters({ ...ctx, state: ctx.state, query: { ...ranges.current, storeId: ctx.query.storeId, regionId: ctx.query.regionId } });
  const storeIds = filters.storeIds;
  const warehouses = storeIds.filter(isProductWarehouse);
  const trend = range => storeIds.length ? dataSource.getTrend({ storeIds, archiveScope: 'archived', employeeId: '', productLine: '' }, {
    ...range, startAt: `${range.startDate} 00:00:00.000`, endAt: `${range.endDate} 23:59:59.999`
  }, 'day') : [];
  const [current, previous, yoy, index, currentSales, previousSales, yoySales, inventory] = await Promise.all([
    queryFinancialProfit({ ...ranges.current, storeIds: filters.storeIds, showBrokenReturns: filters.showBrokenReturns }),
    queryFinancialProfit({ ...ranges.previous, storeIds: filters.storeIds, showBrokenReturns: filters.showBrokenReturns }),
    queryFinancialProfit({ ...ranges.yoy, storeIds: filters.storeIds, showBrokenReturns: filters.showBrokenReturns }), categoryIndex(),
    trend(ranges.current), trend(ranges.previous), trend(ranges.yoy),
    warehouses.length ? dataSource.getInventory({ storeIds: warehouses, allRootCategories: true }) : null
  ]);
  const path = String(ctx.query.categoryPath || '');
  if (path && !index.byPath.has(path)) ctx.throw(400, '商品分类不存在');
  const products = await Product.findAll({ attributes: ['product_id', 'category_id', 'category', 'name'], raw: true });
  const categoryByProduct = new Map(products.map(p => [p.product_id, index.byId.get(String(p.category_id))?.path || '']));
  const amounts = Object.fromEntries(Object.entries({ current, previous, yoy }).map(([key, report]) => [key, {
    ...ranges[key], amount: report.summary.productGrossProfit, knownAmount: report.summary.knownProductGrossProfit,
    pendingCount: report.profitDetails.filter(event => event.productGrossProfit === null).length
  }]));
  const periods = { current: { ...summarizeTrend(currentSales), ...productMetrics(current) },
    previous: { ...summarizeTrend(previousSales), ...productMetrics(previous) }, yoy: { ...summarizeTrend(yoySales), ...productMetrics(yoy) } };
  const month = ranges.current.endDate.slice(0, 7);
  const quarter = `${month.slice(0, 4)}-Q${Math.ceil(Number(month.slice(-2)) / 3)}`;
  const quarterPeriod = quarterRange(quarter, localDate());
  const targetStores = ctx.query.workspace === '1' && (ctx.query.storeId || ctx.query.regionId)
    ? (await resolveFilters({ state: ctx.state, query: ranges.current })).storeIds : storeIds;
  const serviceTargets = await require('./serviceProviderTargets').achievement(ctx.state.user, targetStores, quarterPeriod, index, dataSource, pairs);
  const transactions = current.profitDetails.filter(event => ['sale', 'return'].includes(event.entryType));
  const { allocations, settlementByEvent, items, estimates } = await eventAllocations(current.profitDetails, categoryByProduct);
  const ownSales = transactions.filter(event => isProductWarehouse(event.storeId));
  const settlementEvents = transactions.filter(event => !isProductWarehouse(event.storeId));
  const ownMargin = ownSales.some(row => row.productGrossProfit == null) ? null :
    ownSales.reduce((sum, row) => sum + cents(row.productGrossProfit), 0) / 100;
  const contribution = require('./salesContribution').summarize(settlementEvents,settlementByEvent,estimates);
  let workspace, workspaceError;
  if (ctx.query.workspace === '1') {
    try {
      const recent = overviewService.recentPeriod(today);
      const report = ranges.current.startDate === recent.startDate && ranges.current.endDate === recent.endDate
        ? current : await queryFinancialProfit({ ...recent, storeIds, showBrokenReturns: filters.showBrokenReturns });
      const recentEvents = report.profitDetails.filter(event => ['sale', 'return'].includes(event.entryType));
      const ids = [...new Set(recentEvents.flatMap(event => (event.detailItems || []).map(line => line.itemId)).filter(Boolean))];
      const recentItems = ids.length ? await OrderItem.findAll({ where: { item_id: ids }, attributes: ['item_id', 'product_id', 'pn_code'], raw: true }) : [];
      workspace = await require('./productWorkspace').load({
        ctx, storeIds, period: ranges.current, events: current.profitDetails, items, settlementByEvent,
        products, categoryByProduct, config, recent, recentEvents, recentItems
      });
    } catch (error) {
      ctx.app?.emit('error', error, ctx);
      workspaceError = '商品联查暂不可用，请重试。以下为原报表数据。';
    }
  }
  ctx.body = { code: 0, data: { month, amounts, path, workspace, workspaceError,
    kpis: buildProductKpis(periods, inventory?.inventoryAmount ?? null),
    productMargins: { sales: ownMargin, ...contribution, total: amounts.current.amount },
    overview: config && { config, rebates: workspace?.rebateEstimates ?? overviewService.estimatedRebates(null) },
    serviceTargets, taskQuarter: quarter,
    categories: distribution(allocations, path) } };
}

module.exports = { profit, workspaceRanges, monthRanges, quarterRange, distribution, comparison, categoryIndex, groups, pairs, select, localDate, cents, productMetrics, buildProductKpis };
