const { split } = require('./dashboardKpiCategories');

const toCents = value => Math.round(Number(value || 0) * 100);

async function loadCategorySales(dataSource, events, details, categoryIndex, productLine) {
  const linesBySource = new Map();
  async function collect(ids, sql) {
    const unique = [...new Set(ids.filter(Boolean))];
    for (let start = 0; start < unique.length; start += 800) {
      const lines = await dataSource.query(sql, { ids: unique.slice(start, start + 800) });
      for (const line of lines) {
        const key = String(line.sourceId);
        if (!linesBySource.has(key)) linesBySource.set(key, []);
        linesBySource.get(key).push(line);
      }
    }
  }
  await Promise.all([
    collect(details.filter(row => row.sourceEntryType === 'sale').map(row => row.orderId), `SELECT
      oi.ORDER_ID AS sourceId, oi.PRODUCT_ID AS productId, p.CATEGORY_ID AS categoryId,
      p.CATEGORY AS categoryPath, oi.SUBTOTAL AS subtotal, oi.QUANTITY AS quantity
      FROM T_ORDER_ITEM oi LEFT JOIN T_PRODUCT p ON p.PRODUCT_ID=oi.PRODUCT_ID
      WHERE oi.ORDER_ID IN (:ids) ORDER BY oi.ORDER_ID, oi.ITEM_ID`),
    collect(details.map(row => row.returnId), `SELECT CONCAT('return:',ri.RETURN_ID) AS sourceId,
      COALESCE(oi.PRODUCT_ID,ri.PRODUCT_ID) AS productId, p.CATEGORY_ID AS categoryId, p.CATEGORY AS categoryPath,
      ri.SUBTOTAL AS subtotal, -ABS(ri.QUANTITY) AS quantity
      FROM T_SALES_RETURN_REQUEST_ITEM ri LEFT JOIN T_ORDER_ITEM oi ON oi.ITEM_ID=ri.ORDER_ITEM_ID
      LEFT JOIN T_PRODUCT p ON p.PRODUCT_ID=COALESCE(oi.PRODUCT_ID,ri.PRODUCT_ID)
      WHERE ri.RETURN_ID IN (:ids) ORDER BY ri.RETURN_ID, ri.ITEM_ID`),
    collect(details.filter(row => row.sourceEntryType === 'return_adjustment').map(row => row.orderId.replace('return-adjustment:', '')), `SELECT
      CONCAT('return-adjustment:',pa.ADJUSTMENT_ID) AS sourceId, p.PRODUCT_ID AS productId,
      p.CATEGORY_ID AS categoryId, p.CATEGORY AS categoryPath, 1 AS subtotal, 0 AS quantity
      FROM T_PERFORMANCE_PROFIT_ADJUSTMENT pa JOIN T_PRODUCT p ON p.PRODUCT_ID=pa.PRODUCT_ID
      WHERE pa.ADJUSTMENT_ID IN (:ids)`)
  ]);

  const returnSizes = new Map();
  for (const event of events) {
    if (event.entry_type !== 'return') continue;
    const key = String(event.return_id);
    returnSizes.set(key, (returnSizes.get(key) || 0) + 1);
  }
  const groups = new Map();
  for (const detail of details) {
    const key = detail.returnId ? `return:${detail.returnId}` : String(detail.orderId);
    const paths = line => categoryIndex.byId.get(String(line.categoryId || ''))?.path || line.categoryPath;
    const matched = (linesBySource.get(key) || []).filter(line => !productLine
      || paths(line) === productLine || paths(line)?.startsWith(productLine + '/'));
    const lines = matched.length ? matched : [{ quantity: 0, subtotal: 0 }];
    const weights = lines.map(line => Math.abs(Number(line.subtotal || 0)));
    const effectiveWeights = weights.some(Boolean) ? weights : lines.map(() => 1);
    const sales = split(toCents(detail.allocatedSalesAmount), effectiveWeights);
    const profit = split(toCents(detail.allocatedGrossProfit), effectiveWeights);
    const divisor = detail.returnId ? returnSizes.get(String(detail.returnId)) || 1 : detail.participantCount || 1;
    lines.forEach((line, index) => {
      const categoryPath = paths(line) || (detail.sourceEntryType === 'sale' ? '未分类' : '未分配调整');
      const row = groups.get(categoryPath) || { categoryPath, sales: 0, profit: 0, quantity: 0, orders: new Set() };
      row.sales += sales[index];
      row.profit += profit[index];
      row.quantity += Number(line.quantity || 0) / divisor;
      if (detail.sourceEntryType === 'sale') row.orders.add(detail.orderId);
      groups.set(categoryPath, row);
    });
  }
  return [...groups.values()].map(row => ({
    categoryPath: row.categoryPath, salesAmount: row.sales / 100, grossProfit: row.profit / 100,
    quantity: row.quantity, orderCount: row.orders.size
  }));
}

module.exports = { loadCategorySales };
