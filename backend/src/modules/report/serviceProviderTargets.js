const { QueryTypes } = require('sequelize');
const { sequelize } = require('../../models');
const { canAccessDistributor } = require('../../utils/distributorScope');
const { buildRanges, buildEmployeePerformance } = require('./dashboardService');
const { loadCategorySales } = require('./dashboardCategorySales');
const { loadOperatingEvents } = require('./operatingProfit');

const targets = {
  DIST001: { 笔记本: 'quantity', 台机: 'quantity', 手机: 'quantity' },
  DIST002: { 笔记本: 'quantity', 台机: 'salesAmount', 手机: 'salesAmount', 平板: 'salesAmount' }
};
const categories = {
  笔记本电脑: '笔记本', 笔记本: '笔记本', 台机: '台机', 台式机: '台机',
  台式电脑: '台机', 手机: '手机', 平板: '平板', 平板电脑: '平板'
};
const read = (sql, replacements) => sequelize.query(sql, { replacements, type: QueryTypes.SELECT });

async function achievement(user, stores, period, index, source, pairs) {
  const visible = pairs.filter(pair => canAccessDistributor(user, pair.distributorId));
  if (!visible.length) return [];
  const storeRows = stores.length ? await read(
    'SELECT STORE_ID AS id, DISTRIBUTOR_ID AS distributor FROM T_STORE WHERE STORE_ID IN (:stores)', { stores }) : [];
  const goals = await read(
    'SELECT DISTRIBUTOR_ID AS distributor, CATEGORY AS category, TARGET AS target FROM T_SERVICE_PROVIDER_QUARTER_TARGET WHERE QUARTER_KEY=:quarter AND DISTRIBUTOR_ID IN (:ids)',
    { quarter: period.quarter, ids: visible.map(pair => pair.distributorId) });
  const range = buildRanges({ startDate: period.startDate, endDate: period.endDate }).current;
  return Promise.all(visible.map(async pair => {
    const storeIds = storeRows.filter(row => row.distributor === pair.distributorId).map(row => row.id);
    const { orders } = await loadOperatingEvents({ storeIds, archiveScope: 'archived' }, range, source);
    const details = buildEmployeePerformance(orders, [], '', false, { allDetails: true }).details;
    const sales = await loadCategorySales(source, orders, details, index, '');
    const buckets = new Map();
    for (const line of sales) {
      const category = line.categoryPath.split('/').map(part => categories[part]).find(Boolean);
      const unit = targets[pair.distributorId][category];
      if (unit) buckets.set(category, (buckets.get(category) || 0) + Number(line[unit]));
    }
    const rows = Object.entries(targets[pair.distributorId]).map(([category, unit]) => {
      const goal = goals.find(row => row.distributor === pair.distributorId && row.category === category);
      const actual = Number((buckets.get(category) || 0).toFixed(2));
      const target = goal ? Number(goal.target) : null;
      return { category, unit, actual, target, percentage: target == null ? null : Number((actual * 100 / target).toFixed(2)) };
    });
    return { distributorId: pair.distributorId, supplier: pair.supplier, quarter: period.quarter, rows };
  }));
}

async function save(ctx) {
  const { distributorId, quarter, category, target } = ctx.request.body || {};
  if (!canAccessDistributor(ctx.state.user, distributorId)) ctx.throw(403, '无权配置此经销商的季度目标');
  const provider = Object.hasOwn(targets, distributorId) ? targets[distributorId] : {};
  const unit = Object.hasOwn(provider, category) ? provider[category] : null;
  if (!unit || !/^20\d{2}-Q[1-4]$/.test(quarter || '') ||
      !/^\d{1,12}(?:\.\d{1,2})?$/.test(String(target)) || Number(target) <= 0 ||
      (unit === 'quantity' && !Number.isInteger(Number(target)))) ctx.throw(400, '季度、品类或目标值无效');
  await sequelize.query(
    `INSERT INTO T_SERVICE_PROVIDER_QUARTER_TARGET (DISTRIBUTOR_ID, QUARTER_KEY, CATEGORY, TARGET, UPDATED_BY)
     VALUES (:distributorId, :quarter, :category, :target, :actor)
     ON DUPLICATE KEY UPDATE TARGET=VALUES(TARGET), UPDATED_BY=VALUES(UPDATED_BY)`,
    { replacements: { distributorId, quarter, category, target, actor: String(ctx.state.user.staffId || '') } });
  ctx.body = { code: 0, data: true };
}
module.exports = { achievement, save };
