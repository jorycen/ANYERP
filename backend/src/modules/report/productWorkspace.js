const { getUserRoles } = require('../../middleware/permission');
const { canAccessDistributor, normalizeRoles } = require('../../utils/distributorScope');
const { isProductWarehouse } = require('./profitAttribution');
const { select, cents } = require('./productCategoryOperations');
const clean = value => String(value ?? '').trim();
const keyOf = (id, pn) => JSON.stringify([clean(id), clean(pn).toUpperCase()]);
const sum = (rows, field) => rows.some(row => row[field] == null) ? null : rows.reduce((n, row) => n + Number(row[field]), 0);
const money = (rows, field) => rows.some(row => row[field] == null) ? null :
  rows.reduce((n, row) => n + cents(row[field]), 0) / 100;

async function load(input) {
  const { ctx, storeIds, period } = input;
  const user = ctx.state.user;
  const roles = getUserRoles(user);
  const rebateAccess = roles.some(role => ['boss', 'admin', 'finance'].includes(role));
  const purchaseAccess = !roles.some(role => ['clerk', 'staff'].includes(role));
  const [inventory, purchases, pool, stores] = await Promise.all([
    require('./inventoryReport').load({ costView: 'actual', dimensions: 'product' }, user, { storeIds }),
    purchaseAccess && storeIds.length ? select(`SELECT r.REQUEST_NO number, r.DISTRIBUTOR_ID distributor,
      DATE_FORMAT(r.SUBMIT_TIME,'%Y-%m-%d') date, s.NAME store, v.NAME supplier, t.NAME goodsType,
      i.PRODUCT_ID productId, i.PN_CODE pn, i.PRODUCT_NAME name, i.QUANTITY quantity, i.UNIT_PRICE price
      FROM T_PURCHASE_REQUEST r JOIN T_PURCHASE_REQUEST_ITEM i ON i.REQUEST_ID=r.REQUEST_ID
      JOIN T_STORE s ON s.STORE_ID=r.STORE_ID
      LEFT JOIN T_SUPPLIER v ON v.SUPPLIER_ID=r.SUPPLIER_ID
      LEFT JOIN T_GOODS_TYPE t ON t.GOODS_TYPE_ID=COALESCE(i.GOODS_TYPE_ID,r.GOODS_TYPE_ID)
      WHERE r.STORE_ID IN (:storeIds) AND r.STATUS='approved'
      AND r.SUBMIT_TIME >= :startDate AND r.SUBMIT_TIME < DATE_ADD(:endDate,INTERVAL 1 DAY)
      ORDER BY r.SUBMIT_TIME DESC, i.ITEM_ID`, { storeIds, ...period }) : [],
    rebateAccess ? require('./employeeProfitSections').rebateRecords(user, period, storeIds) : { records: [] },
    require('./commissionConfig').scope(user, '', true)
  ]);
  const rebates = pool.records.map(r => ({
    productId: r.ProductSn.product_id, pn: r.ProductSn.pn_code, number: r.settlement_no,
    date: r.create_time, name: r.ResourceCategory?.name || r.resource_type,
    matched: r.matched_amount == null ? null : Number(r.matched_amount),
    pending: r.amount == null || r.matched_amount == null ? null : (cents(r.amount) - cents(r.matched_amount)) / 100
  }));
  const priorSales=input.config ? await require('./productOverview').olderSales(select,storeIds,input.config,input.recent) : [];
  const stockStates=await require('./externalStockRates').load(select,
    [...new Set(input.items.map(i=>i.item_id).filter(Boolean))]);
  const result = build({ ...input, priorSales, stockStates, query: ctx.query, inventory: inventory.details, rebates,
    purchases: purchases.filter(row => canAccessDistributor(user, row.distributor)), asOf: inventory.meta.asOf });
  return { ...result, rebateEstimates: require('./productOverview').estimatedRebates(rebateAccess ? pool.records : null), stores: stores.map(s => ({ storeId: s.store_id, name: s.name, regionId:s.region_id })), period, asOf: inventory.meta.asOf, rebateAccess, purchaseAccess,
    quoteAccess: normalizeRoles(user).some(role => ['boss', 'admin'].includes(role)) };
}

function build({ events, items, settlementByEvent, products, categoryByProduct, inventory, purchases, rebates, query, config, recent, recentEvents, recentItems, priorSales, stockStates=new Map(), asOf }) {
  const catalog = new Map(products.map(p => [p.product_id, p]));
  const source = new Map(items.map(i => [String(i.item_id), i]));
  const groups = new Map();
  const unassigned = [];
  function group(id, pn, name) {
    const key = keyOf(id, pn);
    const p = catalog.get(id);
    if (!groups.has(key)) groups.set(key, {
      key, productId: id, pn: clean(pn), name: p?.name || name || '未命名商品',
      path: categoryByProduct.get(id) || '未归类', line: p?.category?.split('/')[0] || '未分类',
      sales: [], stock: [], purchases: [], rebates: [], earnings: []
    });
    return groups.get(key);
  }
  // 同一财务事件只归集一次。多商品只能拆已入账定价差，其余金额保留在原单。
  for (const e of events) {
    const base = { number: e.entryNo || e.orderNo || e.eventKey, date: e.businessDate, store: e.storeName,
      type: e.entryTypeLabel || e.entryType, amount: e.productGrossProfit ?? null };
    const transaction = ['sale','return'].includes(e.entryType);
    const touched = new Set();
    let missing = false;
    for (const item of transaction ? e.detailItems || [] : []) {
      const original = source.get(String(item.itemId));
      if (!original?.product_id) { missing = true; continue; }
      const g = group(original.product_id, original.pn_code, item.productName);
      touched.add(g);
      g.sales.push({ stockState:stockStates.get(String(item.itemId))||'unknown', number: base.number, date: base.date, store: base.store, type: base.type,
        quantity: item.quantity, revenue: item.grossRevenue });
    }
    const own = isProductWarehouse(e.storeId);
    const split = transaction && !own && !e.closed ? settlementByEvent.get(e.eventKey) || [] : [];
    const byGroup = new Map();
    for (const part of split) {
      const g = groups.get(keyOf(part.productId, part.pn));
      if (!touched.has(g)) continue;
      byGroup.set(g, (byGroup.get(g) || 0) + part.amount);
    }
    if (!missing && touched.size === 1) {
      const [g] = touched;
      g.earnings.push({ ...base, own: own ? base.amount : 0,
        pricing: own ? 0 : byGroup.has(g) ? byGroup.get(g) / 100 : null });
    } else if (transaction && touched.size) {
      let balance = base.amount == null ? null : cents(base.amount);
      for (const g of touched) {
        const share = balance != null && byGroup.has(g) ? byGroup.get(g) : null;
        g.earnings.push({ ...base, amount: share == null ? null : share / 100, own: own ? null : 0,
          pricing: own ? 0 : share == null ? null : share / 100, type: base.type + ' · 多商品定价拆分' });
        if (share != null) balance -= share;
      }
      if (balance !== 0 || missing) unassigned.push({ ...base, amount: balance == null ? null : balance / 100 });
    } else if (base.amount !== 0 || transaction) unassigned.push(base);
  }
  for (const item of recentItems || []) if (item.product_id && item.pn_code) group(item.product_id, item.pn_code, '');
  for (const d of inventory) {
    const pn = String(d.pn || '').includes('、') ? '' : d.pn;
    group(d.productId, pn, d.productName).stock.push({ store: d.storeName, type: d.typeName, warehouse: d.type,
      serialized:d.serialized, availableForSale:d.availableForSale, sn: d.sn, location: d.location, basisId: d.basisId, quantity: d.quantity, cost: d.costAmount, date: d.inboundTime, age: d.ageBucket,
      number: d.sourceInboundNo, request: d.purchaseRequestNo, basis: d.costSource });
  }
  for (const d of purchases) if (d.productId) group(d.productId, d.pn, d.name).purchases.push(d);
  for (const d of rebates) if (d.productId) group(d.productId, d.pn).rebates.push(d);

  const options = values => [...new Set(values.filter(Boolean))].sort((a,b) => a.localeCompare(b,'zh-CN'));
  const all = [...groups.values()];
  const unresolvedStock = new Set(all.filter(g => !g.pn && g.stock.length).map(g => g.productId));
  const keyword = clean(query.keyword).toUpperCase();
  const filtered = all.filter(g => (!keyword || [g.name, g.pn].some(x => x.toUpperCase().includes(keyword))) &&
    (!query.line || g.line === query.line) &&
    (!query.category || g.path === query.category || g.path.startsWith(query.category + '/')));
  const matches = p => (!query.supplier || p.supplier === query.supplier) && (!query.goodsType || p.goodsType === query.goodsType);
  const rows = filtered.filter(g => !(query.supplier || query.goodsType) || g.purchases.some(matches)).map(g => {
    g.purchases = g.purchases.filter(matches);
    const sales = g.sales;
    const stock = g.stock;
    const saleable=stock.filter(x=>x.warehouse==='normal_qty' && x.availableForSale!==false);
    const flags = [];
    if (g.earnings.some(x => x.amount == null)) flags.push('毛利待核');
    if (stock.some(x => x.cost == null)) flags.push('成本待补');
    if (stock.some(x=>x.serialized && x.warehouse==='normal_qty' && x.availableForSale===false)) flags.push('SN 库位待核');
    if (saleable.some(x => x.age === 'd90_plus')) flags.push('库龄超90天');
    if (saleable.some(x => x.serialized!==false && x.age === 'unknown')) flags.push('库龄未知');
    if (saleable.some(x=>x.serialized===false)) flags.push('非 SN 可售库存');
    if (sales.some(x=>x.stockState==='unknown')) flags.push('外调待核');
    if (require('./externalStockRates').tracksWithStock(g.path) && sales.some(x=>x.stockState==='withStock')) flags.push('有货外调');
    if (sales.some(x=>x.stockState==='withoutStock')) flags.push('无货外调');
    const uncertain = !!g.pn && unresolvedStock.has(g.productId);
    if (uncertain) flags.push('库存PN待核');
    if (!g.pn) flags.push('PN待核');
    if (g.earnings.some(x => x.pricing == null)) flags.push('定价待核');
    if (g.rebates.some(x => x.pending > 0)) flags.push('返利待下账');
    return { ...g, flags, quantity: sum(sales,'quantity'), revenue: money(sales,'revenue'),
      amount: money(g.earnings,'amount'), pricing: money(g.earnings,'pricing'), own: money(g.earnings,'own'),
      inventory: uncertain ? null : sum(stock,'quantity'), available: uncertain ? null : sum(saleable,'quantity'),
      cost: uncertain ? null : money(stock,'cost'),
      aged: uncertain ? null : sum(saleable.filter(x => x.age === 'd90_plus'),'quantity'),
      agedCost: uncertain ? null : money(saleable.filter(x => x.age === 'd90_plus'),'cost'),
      requested: g.purchases.reduce((n,p) => n + Number(p.quantity),0),
      supplierNames: options(g.purchases.map(p => p.supplier)).join('、'),
      pending: money(g.rebates,'pending'), matched: money(g.rebates,'matched') };
  });
  const issues = options(rows.flatMap(g => g.flags)).map(name => ({ name, count: rows.filter(g => g.flags.includes(name)).length }));
  const visible = rows.filter(g => !query.issue || g.flags.includes(query.issue));
  const sort = ['quantity','revenue','amount','pricing','own','inventory','available','cost','aged','agedCost','requested','pending','matched'].includes(query.sort) ? query.sort : 'revenue';
  visible.sort((a,b) => Number(a[sort] == null) - Number(b[sort] == null) ||
    (query.direction === 'asc' ? 1 : -1) * (a[sort] - b[sort]) || a.key.localeCompare(b.key));
  const page = Math.min(Math.max(1, Math.floor(Number(query.page) || 1)), Math.max(1, Math.ceil(visible.length / 20)));
  const totals = {};
  for (const field of ['revenue','amount','pricing','own','cost','quantity','available']) {
    // 全量范围包含待核行时，实物只按原始库存层汇总一次。
    if (field === 'cost' || field === 'available') {
      const included = new Set(visible.filter(g => !g.pn).map(g => g.productId));
      const incomplete = visible.some(g => unresolvedStock.has(g.productId) && !included.has(g.productId));
      const stock = visible.flatMap(g => g.stock);
      totals[field] = !visible.length || incomplete ? null : field === 'cost' ? money(stock,'cost') :
        sum(stock.filter(x => x.warehouse === 'normal_qty' && x.availableForSale!==false),'quantity');
    } else totals[field] = visible.length ? money(visible,field) : null;
  }
  const overview = config && { recent, external:require('./externalStockRates').summarize(rows), ...require('./productOverview').inventoryMetrics({ config, recentEvents, recentItems, priorSales, rows, asOf }) };
  return { overview, page, total: visible.length, rows: visible.slice((page-1)*20, page*20), issues, totals, unassigned,
    lines: options(all.map(g => g.line)), categories: options(all.flatMap(g => g.path.split('/').map((_,i,a) => a.slice(0,i+1).join('/')))),
    suppliers: options(purchases.map(p => p.supplier)), goodsTypes: options(purchases.map(p => p.goodsType)) };
}
module.exports = { build, load };
