const { QueryTypes } = require('sequelize');
const { sequelize, Store, Order, OrderItem, Product } = require('../../models');
const { isSelfOnlyReportUser } = require('../../utils/storePermissions');
const { resolveVisibleReportStoreIds } = require('../../utils/reportStoreScope');
const { isProductWarehouse } = require('./profitAttribution');
const { buildRanges, canViewProfit } = require('./dashboardService');
const { queryFinancialProfit } = require('./financialProfitController');

const saleTypes = new Set(['批发', '零售', '艾诺互调']);
const financialEventTypes = new Set(['sale', 'return', 'performance_adjustment']);
const money = value => Math.round(value * 100) / 100;

function customerSourceType(order) {
  const [parent, child] = String(order?.customer_source || '').split('/').map(value => value.trim());
  const type = child || String(order?.customer_source_detail || '').trim();
  return parent === '产品端出库' && saleTypes.has(type) ? type : '待确认';
}

async function report(user, query) {
  const { startDate, endDate } = buildRanges(query).current;
  const ids = isSelfOnlyReportUser(user) ? [] : (await resolveVisibleReportStoreIds(user)).filter(isProductWarehouse);
  const warehouses = ids.length ? await Store.findAll({
    where: { store_id: ids }, attributes: ['store_id', 'name'], order: [['name', 'ASC']], raw: true
  }) : [];
  const storeIds = ids.filter(id => !query.storeId || id === String(query.storeId));
  const page = Math.max(1, Math.min(1000000, parseInt(query.page, 10) || 1));
  const pageSize = 30;
  if (!storeIds.length) return { warehouses, summary: [], rows: [], total: 0, page, pageSize };
  const [financial, transfers] = await Promise.all([
    queryFinancialProfit({ storeIds, startDate, endDate }),
    sequelize.query(`
      SELECT CONCAT('transfer:', i.ITEM_ID) AS eventKey, t.TRANSFER_NO AS entryNo,
             t.FROM_STORE_ID AS storeId, s.NAME AS storeName, d.NAME AS destination,
             DATE_FORMAT(COALESCE(t.SHIPPING_TIME, t.CREATE_TIME), '%Y-%m-%d') AS businessDate,
             p.NAME AS productName, p.MODEL AS model, i.QUANTITY AS quantity
        FROM T_TRANSFER t JOIN T_TRANSFER_ITEM i ON i.TRANSFER_ID = t.TRANSFER_ID
        JOIN T_STORE s ON s.STORE_ID = t.FROM_STORE_ID
        LEFT JOIN T_STORE d ON d.STORE_ID = t.TO_STORE_ID
        LEFT JOIN T_PRODUCT p ON p.PRODUCT_ID = i.PRODUCT_ID
       WHERE t.FROM_STORE_ID IN (:storeIds)
         AND t.STATUS IN ('out_confirmed', 'completed', 'returned') AND i.QUANTITY > 0
         AND COALESCE(t.SHIPPING_TIME, t.CREATE_TIME) >= :startDate
         AND COALESCE(t.SHIPPING_TIME, t.CREATE_TIME) < DATE_ADD(:endDate, INTERVAL 1 DAY)`,
    { type: QueryTypes.SELECT, replacements: { storeIds, startDate, endDate } })
  ]);
  const events = financial.profitDetails.filter(event =>
    financialEventTypes.has(event.entryType) && storeIds.includes(String(event.storeId)));
  const orderIds = [...new Set(events.map(event => event.orderId).filter(Boolean))];
  const [orders, items] = orderIds.length ? await Promise.all([
    Order.findAll({ where: { order_id: orderIds }, attributes: ['order_id', 'customer_source', 'customer_source_detail'], raw: true }),
    OrderItem.findAll({ where: { order_id: orderIds }, attributes: ['item_id', 'product_id'], raw: true })
  ]) : [[], []];
  const productIds = [...new Set(items.map(item => item.product_id).filter(Boolean))];
  const products = productIds.length ? await Product.findAll({
    where: { product_id: productIds }, attributes: ['product_id', 'model'], raw: true
  }) : [];
  const sourceByOrder = new Map(orders.map(order => [String(order.order_id), customerSourceType(order)]));
  const modelByProduct = new Map(products.map(product => [String(product.product_id), product.model]));
  const modelByItem = new Map(items.map(item => [String(item.item_id), modelByProduct.get(String(item.product_id))]));
  const showProfit = canViewProfit(user);
  const rows = events.map(event => ({
    eventKey: event.eventKey, entryNo: event.entryNo, orderNo: event.orderNo, entryType: event.entryTypeLabel,
    businessDate: event.businessDate, storeId: event.storeId, storeName: event.storeName,
    type: sourceByOrder.get(String(event.orderId)) || '待确认',
    products: (event.detailItems || []).map(item => ({
      name: item.productName, model: modelByItem.get(String(item.itemId)) || null, quantity: Number(item.quantity)
    })),
    salesAmount: event.grossRevenue ?? (event.entryType === 'performance_adjustment' ? 0 : null),
    grossProfit: showProfit ? event.productGrossProfit ?? null : null
  }));
  for (const transfer of transfers) {
    rows.push({ eventKey: transfer.eventKey, entryNo: transfer.entryNo, entryType: '调拨出库',
      businessDate: transfer.businessDate, storeId: transfer.storeId, storeName: transfer.storeName,
      destination: transfer.destination, type: '库存调拨', salesAmount: null, grossProfit: null,
      products: [{ name: transfer.productName, model: transfer.model, quantity: Number(transfer.quantity) }] });
  }
  const keyword = String(query.model || '').trim().toLowerCase();
  const filtered = rows.filter(row => (!query.warehouseType || row.type === query.warehouseType)
    && (!keyword || row.products.some(product => [product.model, product.name].some(value => String(value || '').toLowerCase().includes(keyword)))));
  const totals = new Map();
  for (const row of filtered) {
    const key = JSON.stringify([row.storeId, row.type]);
    if (!totals.has(key)) totals.set(key, { storeName: row.storeName, type: row.type,
      quantity: 0, salesAmount: row.type === '库存调拨' ? null : 0, grossProfit: showProfit && row.type !== '库存调拨' ? 0 : null });
    const total = totals.get(key);
    total.quantity += row.products.reduce((sum, item) => sum + item.quantity, 0);
    total.salesAmount = total.salesAmount === null || row.salesAmount === null ? null : money(total.salesAmount + Number(row.salesAmount));
    total.grossProfit = total.grossProfit === null || row.grossProfit === null ? null : money(total.grossProfit + Number(row.grossProfit));
  }
  filtered.sort((a, b) => b.businessDate.localeCompare(a.businessDate) || a.eventKey.localeCompare(b.eventKey));
  return { warehouses, summary: [...totals.values()], rows: filtered.slice((page - 1) * pageSize, page * pageSize),
    total: filtered.length, page, pageSize, canViewProfit: showProfit };
}

module.exports = { report, customerSourceType };
