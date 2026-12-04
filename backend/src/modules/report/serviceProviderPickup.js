const { categoryIndex, quarterRange, groups, pairs, select, localDate, cents } = require('./productCategoryOperations');
const { canAccessDistributor } = require('../../utils/distributorScope');

const purchaseJoin = `JOIN T_PURCHASE_REQUEST pr ON pr.REQUEST_ID = i.PURCHASE_REQUEST_ID
    OR (i.PURCHASE_REQUEST_ID IS NULL AND pr.REQUEST_NO = i.SOURCE_NO)
  LEFT JOIN T_PRODUCT p ON p.PRODUCT_ID = line.PRODUCT_ID`;
const purchaseFilter = `i.SOURCE_TYPE = 'purchase' AND i.STATUS = 'completed' AND pr.DISTRIBUTOR_ID = :distributor
  AND pr.SUPPLIER_ID = :supplier AND i.STORE_ID IN (:stores)`;

function pickupCategory(path) {
  for (const part of String(path || '').split('/')) {
    if (part === '笔记本电脑' || part === '笔记本') return '笔记本';
    if (['台机', '台式机', '台式电脑'].includes(part)) return '台机';
    if (part === '手机') return '手机';
    if (['平板', '平板电脑'].includes(part)) return '平板';
  }
  return null;
}

async function readPair(pair, index, stores, period) {
  const suppliers = await select(`SELECT SUPPLIER_ID AS supplierId FROM T_SUPPLIER
    WHERE NAME IN (:aliases) AND IS_DELETED = 0 ORDER BY SUPPLIER_ID`, { aliases: pair.aliases });
  if (suppliers.length !== 1) return { ...pair, groups: [], issue: suppliers.length ? '供应商档案有多个匹配，待确认' : '供应商档案未匹配，待确认' };
  const params = { distributor: pair.distributorId, supplier: suppliers[0].supplierId,
    start: `${period.startDate} 00:00:00`, end: `${period.endExclusive} 00:00:00`, stores };
  const lines = stores.length ? await select(`
    SELECT 'inbound' AS kind, i.INBOUND_NO AS number, i.INBOUND_ID AS documentId, line.ITEM_ID AS itemId,
      DATE_FORMAT(i.RECEIVE_TIME, '%Y-%m-%d') AS date, line.PRODUCT_NAME AS product, p.CATEGORY_ID AS categoryId,
      line.RECEIVED_QUANTITY AS quantity, line.UNIT_PRICE AS unitPrice
    FROM T_INBOUND i JOIN T_INBOUND_ITEM line ON line.INBOUND_ID = i.INBOUND_ID
    ${purchaseJoin}
    WHERE ${purchaseFilter} AND i.RECEIVE_TIME >= :start AND i.RECEIVE_TIME < :end AND line.RECEIVED_QUANTITY > 0
    UNION ALL
    SELECT 'return', r.RETURN_NO, r.RETURN_ID, line.ITEM_ID, DATE_FORMAT(r.EXECUTE_TIME, '%Y-%m-%d'),
      line.PRODUCT_NAME, p.CATEGORY_ID, -line.QUANTITY, line.UNIT_PRICE
    FROM T_RETURN_STOCK r JOIN T_RETURN_STOCK_ITEM line ON line.RETURN_ID = r.RETURN_ID
    JOIN T_INBOUND i ON i.INBOUND_ID = r.INBOUND_ID
    ${purchaseJoin}
    WHERE ${purchaseFilter} AND r.STATUS = 'completed' AND r.STORE_ID IN (:stores)
      AND r.EXECUTE_TIME >= :start AND r.EXECUTE_TIME < :end AND line.QUANTITY > 0
    ORDER BY date DESC, number, itemId`, params) : [];
  const buckets = new Map(groups.map(name => [name, { name, quantity: 0, knownCents: 0, missingPriceCount: 0, lines: [] }]));
  let uncategorizedCount = 0;
  for (const line of lines) {
    const path = index.byId.get(String(line.categoryId))?.path;
    const entry = buckets.get(pickupCategory(path));
    if (!entry) { if (!path) uncategorizedCount++; continue; }
    const quantity = Number(line.quantity);
    const amount = line.unitPrice != null && Number.isFinite(Number(line.unitPrice)) && Number(line.unitPrice) >= 0 ? quantity * cents(line.unitPrice) : null;
    entry.quantity += quantity;
    if (amount === null) entry.missingPriceCount++;
    else entry.knownCents += amount;
    entry.lines.push({ ...line, quantity, amount: amount === null ? null : amount / 100 });
  }
  return { ...pair, uncategorizedCount, groups: [...buckets.values()] };
}

async function report(ctx) {
  const period = quarterRange(String(ctx.query.quarter || ''), localDate());
  const permitted = pairs.filter(pair => canAccessDistributor(ctx.state.user, pair.distributorId));
  const stores = ctx.state.user.accessibleStoreIds || [];
  const storeIds = stores.includes('*') ? (await select('SELECT STORE_ID storeId FROM T_STORE', {})).map(row => row.storeId) : stores;
  const index = await categoryIndex();
  const distributorId = String(ctx.query.distributorId || '');
  const category = String(ctx.query.category || '');
  if (distributorId && !permitted.some(pair => pair.distributorId === distributorId)) ctx.throw(403, '无权访问该提货公司');
  if (distributorId && !groups.includes(category)) ctx.throw(400, '请选择提货品类');
  const rows = await Promise.all(permitted.filter(pair => !distributorId || pair.distributorId === distributorId)
    .map(pair => readPair(pair, index, storeIds, period)));
  if (distributorId) {
    const pair = rows[0];
    const lines = pair.groups.find(row => row.name === category)?.lines || [];
    const page = Math.max(1, Math.min(100000, Math.floor(Number(ctx.query.page) || 1)));
    ctx.body = { code: 0, data: { lines: lines.slice((page - 1) * 25, page * 25), page, total: lines.length, issue: pair.issue } };
    return;
  }
  ctx.body = { code: 0, data: { ...period, rows: rows.map(({ aliases, groups, ...pair }) => ({ ...pair,
    groups: groups.map(({ lines, knownCents, ...row }) => ({ ...row,
      amount: row.missingPriceCount ? null : knownCents / 100, knownAmount: knownCents / 100 })) })) } };
}

module.exports = { report, pickupCategory };
