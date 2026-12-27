const { accessibleDistributorIds, isBoss } = require('../../utils/distributorScope');
const { scope, select, success, supplierInventory } = require('./secondaryQuotes');
const foundation = require('./foundation');
const { remainingLayers, combineUnitCost } = require('./foundationCostLayers');
const { loadPurchases } = require('./storePurchasePrices');

function effectiveSupplierQuote(quote, today) {
  if (!quote || quote.vendor_code !== 'tianjin' || !quote.promo_until || quote.promo_until >= today) return quote || null;
  return { ...quote, price: quote.agent, price_type: quote.agent == null ? '促销已到期' : '代理价' };
}

async function salesCosts(stores, products) {
  if (!stores.length || !products.length) return new Map();
  const location = `JOIN T_LOCATION l ON l.location_id = stock.location_id AND l.store_id = stock.store_id
    AND l.type = 'normal_qty' AND l.status = 1 JOIN T_STORE st ON st.store_id = stock.store_id
    JOIN T_PRODUCT p ON p.product_id = stock.product_id`;
  const where = 'st.status = 1 AND st.is_deleted = 0 AND stock.store_id IN (?) AND stock.product_id IN (?)';
  const args = [stores, products];
  const [sn, inventory] = await Promise.all([
    select(`SELECT stock.sn_id, stock.product_id, stock.pn_id, stock.pn_code, stock.store_id, stock.batch_no
      FROM T_PRODUCT_SN stock ${location} WHERE ${where} AND p.need_sn = 1
      AND stock.inventory_type = 'normal_qty' AND stock.status = 'in_stock' AND stock.is_deleted = 0`, args),
    select(`SELECT stock.inventory_id, stock.product_id, stock.store_id, stock.normal_qty
      FROM T_INVENTORY stock ${location} WHERE ${where} AND p.need_sn = 0 AND stock.normal_qty > 0`, args)
  ]);
  const entries = sn.map(row => ({ ...row, quantity: 1, ref: `sn_current:${row.sn_id}` }))
    .concat(inventory.map(row => ({ ...row, quantity: Number(row.normal_qty), ref: `inventory:${row.inventory_id}:normal_qty` })));
  const bases = await foundation.load(entries.map(row => row.ref));
  const result = new Map();
  for (const row of entries) {
    const source = bases.get(row.ref);
    const basis = source?.productId === row.product_id && !source.costEstimated ? source : null;
    const layers = remainingLayers(basis, row.quantity).map(layer => ({ ...layer,
      unitCost: layer.estimated ? null : layer.unitCost, storeId: row.store_id, batch: row.batch_no || basis?.batchNo || null,
      basisId: basis?.basisId || null, pnId: row.pn_id, pnCode: row.pn_code, serialized: Boolean(row.sn_id) }));
    if (!result.has(row.product_id)) result.set(row.product_id, []);
    result.get(row.product_id).push(...layers);
  }
  return result;
}

function lowest(rows, field) {
  return rows.reduce((best, row) => row[field] != null && (!best || Number(row[field]) < Number(best[field])) ? row : best, null);
}

async function compare(ctx) {
  await scope(ctx);
  // Legacy product lookups request only the quote and current cost.
  const withPurchases = ctx.query.purchaseDays !== undefined;
  if (withPurchases && !['7', '30', '90'].includes(String(ctx.query.purchaseDays))) {
    ctx.throw(400, '成交统计周期仅支持 7、30 或 90 天');
  }
  await supplierInventory.ensureQuoteTable();
  const keyword = `%${String(ctx.query.keyword || '').trim().slice(0, 80).replace(/[\\%_]/g, '\\$&')}%`;
  const page = Math.min(100000, Math.max(1, Math.floor(Number(ctx.query.page) || 1)));
  const size = 25;
  const user = ctx.state.user;
  const allStores = isBoss(user);
  const stores = (user.accessibleStoreIds || []).map(String);
  const storeId = String(ctx.query.storeId || '');
  const storeAccess = allStores || stores.includes('*');
  if (storeId && !storeAccess && !stores.includes(storeId)) ctx.throw(403, '无权查看该门店');
  const permittedStores = storeId ? [storeId] : storeAccess
    ? (await select('SELECT store_id FROM T_STORE WHERE status = 1 AND is_deleted = 0', [])).map(row => row.store_id)
    : stores;
  const distributors = accessibleDistributorIds(user);
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format();
  const purchases = withPurchases ? await loadPurchases(select, {
    days: Number(ctx.query.purchaseDays), stores: permittedStores, distributors, today
  }) : new Map();
  // Include purchase-only PN before both COUNT and LIMIT.
  const purchaseFilter = purchases.size ? 'OR pn.pn_id IN (?)' : '';
  const supplierScope = distributors.includes('*') ? '' : 'distributor_id IN (?) AND ';
  const supplierArgs = supplierScope ? [distributors.length ? distributors : ['__NO_DISTRIBUTOR__']] : [];
  const exact = ctx.query.productId && ctx.query.pn;
  const exactScope = exact && supplierScope ? "q.distributor_id IN (?) AND " : "";
  const where = `FROM T_PRODUCT_PN pn JOIN T_PRODUCT p ON p.product_id = pn.product_id
    WHERE pn.status = 1 AND pn.is_deleted = 0 AND p.status = 1 AND p.is_deleted = 0
    ${exact ? 'AND p.product_id = ? AND pn.pn_code = ?' : 'AND (p.name LIKE ? OR pn.pn_code LIKE ?)'}
    AND (pn.pn_id IN (SELECT q.pn_id FROM T_SECONDARY_QUOTE_LINE q WHERE ${exactScope}q.pn_id IS NOT NULL)
      OR REPLACE(UPPER(pn.pn_code), ' ', '') IN
        (SELECT s.normalized_pn FROM T_SUPPLIER_QUOTE_CURRENT s WHERE ${supplierScope}s.normalized_pn IS NOT NULL)
      ${purchaseFilter}) `;
  const args = exact ? [String(ctx.query.productId), String(ctx.query.pn), ...supplierArgs, ...supplierArgs] : [keyword, keyword, ...supplierArgs];
  if (purchases.size) args.push([...purchases.keys()]);
  const [[{ total }], products] = await Promise.all([
    select(`SELECT COUNT(*) AS total ${where}`, args),
    select(`SELECT pn.pn_id, pn.pn_code, p.product_id, p.name ${where} ORDER BY p.name, pn.pn_id LIMIT ? OFFSET ?`, [...args, size, (page - 1) * size])
  ]);
  if (!products.length) return success(ctx, { rows: [], total, page, size });
  const [suppliers, quotes, costs] = await Promise.all([
    select(`SELECT * FROM T_SUPPLIER_QUOTE_CURRENT WHERE ${supplierScope}normalized_pn IN (?) ORDER BY uploaded_at DESC, distributor_id`,
      [...supplierArgs, products.map(row => supplierInventory.normalizePn(row.pn_code, 'changhong'))]),
    select(`SELECT q.id, q.pn_id, q.taxed, q.untaxed, q.raw, q.remarks, q.uploaded_at, q.vendor_id, q.match_key, v.name AS vendor
      FROM T_SECONDARY_QUOTE_LINE q JOIN T_SECONDARY_QUOTE_VENDOR v ON v.id = q.vendor_id
      WHERE ${exactScope}q.pn_id IN (?) AND NOT EXISTS (
        SELECT 1 FROM T_SECONDARY_QUOTE_LINE n WHERE n.distributor_id = q.distributor_id AND n.vendor_id = q.vendor_id
          AND n.pn_id = q.pn_id AND n.match_key = q.match_key AND n.uploaded_at > q.uploaded_at)
      ORDER BY q.uploaded_at DESC, q.id`, [...(exactScope ? supplierArgs : []), products.map(row => row.pn_id)]),
    salesCosts(permittedStores, products.map(row => row.product_id))
  ]);
  const rows = products.map(product => {
    const layers = costs.get(product.product_id) || [];
    const average = combineUnitCost(layers);
    const invoiceTypes = [...new Set(layers.map(layer => layer.invoiceType))];
    const invoice = invoiceTypes.includes(null) ? '票税待核实' : invoiceTypes.length > 1 ? '混合票税' : invoiceTypes[0] || '票税待核实';
    const pn = supplierInventory.normalizePn(product.pn_code, 'changhong');
    const jiahua = suppliers.find(row => row.normalized_pn === pn && row.vendor_code === 'changhong') || null;
    const huiyi = effectiveSupplierQuote(suppliers.find(row => row.normalized_pn === pn && row.vendor_code === 'tianjin'), today);
    const details = quotes.filter(row => row.pn_id === product.pn_id);
    const taxed = lowest(details, 'taxed');
    const untaxed = lowest(details, 'untaxed');
    const difference = (quote, field, tax) => average != null && quote?.[field] != null && invoice === tax
      ? (Number(quote[field]) - average).toFixed(2) : null;
    return { ...product, average, averageStatus: !layers.length ? '无在库成本' : average === null ? '成本待核实' : invoice,
      layers, jiahua, huiyi, taxed, untaxed, details,
      ...(withPurchases ? { purchases: purchases.get(product.pn_id) || [] } : {}),
      differences: { jiahua: difference(jiahua, 'price', '专票13%'), huiyi: difference(huiyi, 'price', '专票13%'),
        taxed: difference(taxed, 'taxed', '专票13%'), untaxed: difference(untaxed, 'untaxed', '收据') } };
  });
  success(ctx, { rows, total, size, page });
}

async function history(ctx) {
  await scope(ctx);
  const pnId = String(ctx.query.pnId || '').slice(0, 32);
  const page = Math.min(100000, Math.max(1, Math.floor(Number(ctx.query.page) || 1)));
  const rows = await select(`SELECT q.id, q.taxed, q.untaxed, q.raw, q.uploaded_at, v.name AS vendor
    FROM T_SECONDARY_QUOTE_LINE q JOIN T_SECONDARY_QUOTE_VENDOR v ON v.id = q.vendor_id
    WHERE q.pn_id = ? ORDER BY q.uploaded_at DESC, q.line_no, q.id LIMIT 26 OFFSET ?`,
  [pnId, (page - 1) * 25]);
  success(ctx, { rows: rows.slice(0, 25), hasMore: rows.length > 25, page });
}

module.exports = { compare, history };
