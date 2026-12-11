const { buildFinanceCategoryIndex, findInventoryRootCategory } = require('./dashboardDataSource');
const { aggregateOperatingProfit } = require('./operatingProfit');

const cents = value => Math.round(Number(value || 0) * 100);
const unknown = { categoryId: '__UNCLASSIFIED__', name: '未归类' };
const unallocated = { categoryId: '__UNALLOCATED__', name: '未分配调整' };

function split(value, weights) {
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const absolute = Math.abs(value);
  const shares = weights.map(weight => absolute * weight / total);
  const parts = shares.map(Math.floor);
  const remainder = absolute - parts.reduce((sum, part) => sum + part, 0);
  const ranking = shares.map((share, index) => ({ index, fraction: share - parts[index] }))
    .sort((a, b) => b.fraction - a.fraction || a.index - b.index);
  for (const { index } of ranking.slice(0, remainder)) parts[index]++;
  return parts.map(part => part * Math.sign(value));
}

function summarize({ events, adjustments, linesById, index, totals, inventory, filters, profitVisible }) {
  const categories = new Map();
  const rowFor = category => {
    const id = String(category.categoryId);
    if (!categories.has(id)) categories.set(id, { categoryId: id, name: category.name, sales: 0, profit: 0, orderCount: 0, inventoryAmount: 0 });
    return categories.get(id);
  };
  const byAdjustment = new Map();
  for (const row of adjustments) {
    if (!byAdjustment.has(row.orderId)) byAdjustment.set(row.orderId, []);
    byAdjustment.get(row.orderId).push(row);
  }
  for (const event of events) {
    const kind = event.entry_type;
    const key = kind === 'return' ? `return:${event.return_id}` : String(event.order_id);
    const sourceLines = linesById.get(key) || [];
    const byCategory = new Map();
    for (const line of sourceLines) {
      const category = findInventoryRootCategory(line, index) || unknown;
      const target = rowFor(category);
      const entry = byCategory.get(target.categoryId) || { target, weight: 0, count: 0 };
      entry.weight += Math.abs(Number(line.subtotal || 0));
      entry.count++;
      byCategory.set(target.categoryId, entry);
    }
    const groups = [...byCategory.values()].sort((a, b) => a.target.categoryId.localeCompare(b.target.categoryId));
    if (!groups.length) groups.push({ target: rowFor(kind ? unallocated : unknown), weight: 1, count: 1 });
    const weights = groups.some(group => group.weight) ? groups.map(group => group.weight) : groups.map(group => group.count);
    const result = aggregateOperatingProfit([event], byAdjustment.get(event.order_id) || [], filters).summary;
    const sales = split(cents(result.salesAmount), weights);
    const profit = split(cents(result.grossProfit - (filters.storeAssessment ? result.retailOperationsGrossProfit : 0)), weights);
    groups.forEach(({ target }, index) => {
      target.sales += sales[index];
      target.profit += profit[index];
      target.orderCount += result.orderCount;
    });
  }
  for (const category of inventory.categories || []) {
    if (category.amount || category.quantity) rowFor(category).inventoryAmount += cents(category.amount);
  }
  const rows = [...categories.values()];
  const residualSales = cents(totals.salesAmount) - rows.reduce((sum, row) => sum + row.sales, 0);
  const residualProfit = cents(totals.grossProfit) - rows.reduce((sum, row) => sum + row.profit, 0);
  const residualInventory = inventory.inventoryAmount == null ? 0
    : cents(inventory.inventoryAmount) - rows.reduce((sum, row) => sum + row.inventoryAmount, 0);
  if (residualSales || residualProfit) {
    const target = rowFor(unallocated);
    target.sales += residualSales;
    target.profit += residualProfit;
  }
  if (residualInventory) rowFor(unknown).inventoryAmount += residualInventory;
  return [...categories.values()].filter(row => row.sales || row.orderCount || (profitVisible && (row.profit || row.inventoryAmount)))
    .sort((a, b) => b.sales - a.sales || a.name.localeCompare(b.name, 'zh-CN'))
    .map(row => ({
      categoryId: row.categoryId, name: row.name,
      salesAmount: row.sales / 100,
      salesShare: cents(totals.salesAmount) ? Number((row.sales * 100 / cents(totals.salesAmount)).toFixed(2)) : null,
      grossProfit: profitVisible ? row.profit / 100 : null,
      grossMargin: profitVisible && row.sales ? Number((row.profit * 100 / row.sales).toFixed(2)) : null,
      orderCount: row.orderCount,
      averageOrderValue: row.orderCount ? Math.round(row.sales / row.orderCount) / 100 : null,
      inventoryAmount: profitVisible && inventory.inventoryAmount != null ? row.inventoryAmount / 100 : null
    }));
}

async function load(dataSource, { events, adjustments, categoryRows, totals, inventory, filters, profitVisible }) {
  const sales = events.filter(event => !event.entry_type).map(event => event.order_id);
  const returns = events.filter(event => event.entry_type === 'return').map(event => event.return_id);
  const changes = events.filter(event => event.entry_type === 'return_adjustment').map(event => event.order_id.replace(/^return-adjustment:/, ''));
  const linesById = new Map();
  async function collect(ids, sql) {
    const unique = [...new Set(ids.filter(Boolean))];
    for (let start = 0; start < unique.length; start += 800) {
      const rows = await dataSource.query(sql, { ids: unique.slice(start, start + 800) });
      for (const row of rows) {
        if (!linesById.has(row.eventId)) linesById.set(row.eventId, []);
        linesById.get(row.eventId).push(row);
      }
    }
  }
  await Promise.all([
    collect(sales, `SELECT oi.ORDER_ID AS eventId, p.CATEGORY_ID AS categoryId, p.CATEGORY AS categoryPath, oi.SUBTOTAL AS subtotal
      FROM T_ORDER_ITEM oi LEFT JOIN T_PRODUCT p ON p.PRODUCT_ID = oi.PRODUCT_ID WHERE oi.ORDER_ID IN (:ids)`),
    collect(returns, `SELECT CONCAT('return:', ri.RETURN_ID) AS eventId, p.CATEGORY_ID AS categoryId, p.CATEGORY AS categoryPath, ri.SUBTOTAL AS subtotal
      FROM T_SALES_RETURN_REQUEST_ITEM ri LEFT JOIN T_ORDER_ITEM oi ON oi.ITEM_ID = ri.ORDER_ITEM_ID
      LEFT JOIN T_PRODUCT p ON p.PRODUCT_ID = COALESCE(oi.PRODUCT_ID, ri.PRODUCT_ID) WHERE ri.RETURN_ID IN (:ids)`),
    collect(changes, `SELECT CONCAT('return-adjustment:', pa.ADJUSTMENT_ID) AS eventId,
      p.CATEGORY_ID AS categoryId, p.CATEGORY AS categoryPath, 1 AS subtotal
      FROM T_PERFORMANCE_PROFIT_ADJUSTMENT pa JOIN T_PRODUCT p ON p.PRODUCT_ID = pa.PRODUCT_ID WHERE pa.ADJUSTMENT_ID IN (:ids)`)
  ]);
  return summarize({ events, adjustments, linesById, index: buildFinanceCategoryIndex(categoryRows), totals, inventory, filters, profitVisible });
}

module.exports = { load, summarize, split };
