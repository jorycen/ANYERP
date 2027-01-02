const { cents } = require('./productCategoryOperations');
const DAY = 86400000;
const key = (id, pn) => JSON.stringify([String(id || ''), String(pn || '').trim().toUpperCase()]);

function configuration(query) {
  const bands = String(query.priceBands ?? '3000,5000,8000').split(/[,，]/).map(x => Number(x.trim()));
  const positive = (value, fallback, max) => {
    const n = Number(value ?? fallback);
    if (!Number.isInteger(n) || n <= 0 || n > max) throw Object.assign(new Error('库存指标配置无效'), { status: 400 });
    return n;
  };
  if (bands.length > 10 || bands.some((n, i) => !Number.isInteger(n) || n <= (bands[i - 1] || 0) || n > 1000000)) {
    throw Object.assign(new Error('价位分档请输入从低到高的正整数，用逗号分隔，最多10档'), { status: 400 });
  }
  return { bands, top: positive(query.mainTop, 10, 100), cover: positive(query.coverDays, 14, 365),
    aged: positive(query.agedDays, 90, 3650), slow: positive(query.slowDays, 30, 3650) };
}

function recentPeriod(today) {
  return { endDate: today, startDate: new Date(Date.parse(today) - 29 * DAY).toISOString().slice(0, 10) };
}

async function olderSales(select,storeIds,config,recent) {
  if (config.slow<=30 || !storeIds.length) return [];
  const start=new Date(Date.parse(recent.endDate)-(config.slow-1)*DAY).toISOString().slice(0,10);
  const date=require('./commissionDates').financialSaleSql();
  return select(`SELECT UPPER(TRIM(oi.PN_CODE)) pn,DATE_FORMAT(MAX(${date}),'%Y-%m-%d') sold
    FROM T_ORDER o JOIN T_ORDER_ITEM oi ON oi.ORDER_ID=o.ORDER_ID
    WHERE o.IS_DELETED=0 AND o.ORDER_STATUS IN ('completed','archived','已归档','returned','已退单','return_pending')
    AND o.STORE_ID IN (:storeIds) AND oi.QUANTITY>0 AND DATE(${date}) >= :start AND DATE(${date}) < :end
    GROUP BY UPPER(TRIM(oi.PN_CODE))`,{storeIds,start,end:recent.startDate});
}
function inventoryMetrics({ config, recentEvents, recentItems, rows, asOf, priorSales }) {
  const soldByPn=new Map((priorSales||[]).map(r=>[r.pn,r.sold]));
  const uncertainProducts=new Set();
  const byItem = new Map(recentItems.map(row => [String(row.item_id), row]));
  const recent = new Map();
  let unmatched = 0;
  for (const event of recentEvents) {
    for (const line of event.detailItems || []) {
      const item = byItem.get(String(line.itemId));
      if (event.entryType==='sale' && Number(line.quantity)>0) {
        const pn=String(item?.pn_code||'').trim().toUpperCase();
        if (!pn && item?.product_id) uncertainProducts.add(item.product_id);
        if (pn && event.businessDate>(soldByPn.get(pn)||'')) soldByPn.set(pn,event.businessDate);
      }
      if (!item?.product_id || !item.pn_code || line.quantity == null || line.grossRevenue == null) {
        unmatched++;
        continue;
      }
      const id = key(item.product_id, item.pn_code);
      const current = recent.get(id) || { quantity: 0, revenue: 0, lastSold: '' };
      const quantity = Number(line.quantity);
      current.quantity += quantity;
      current.revenue += cents(line.grossRevenue);
      if (event.entryType === 'sale' && quantity > 0 && event.businessDate > current.lastSold) current.lastSold = event.businessDate;
      recent.set(id, current);
    }
  }
  const filtered = new Set(rows.map(row => row.key));
  const bands = [0, ...config.bands].map((min, index) => ({ min, max: config.bands[index] ?? null, products: [] }));
  for (const [id, sale] of recent) {
    if (!filtered.has(id) || sale.quantity <= 0 || sale.revenue <= 0) continue;
    const price = sale.revenue / 100 / sale.quantity;
    bands.find(band => band.max == null || price < band.max).products.push({ id, ...sale });
  }
  const byKey = new Map(rows.map(row => [row.key, row]));
  for (const band of bands) {
    band.products.sort((a,b) => b.quantity - a.quantity || a.id.localeCompare(b.id));
    band.products = band.products.slice(0, config.top).map(sale => {
      const row = byKey.get(sale.id);
      const days = row.available == null ? null : row.available * 30 / sale.quantity;
      return { name: row.name, pn: row.pn, path: row.path, netQuantity: sale.quantity,
        available: row.available, days: days == null ? null : Math.round(days * 10) / 10,
        meets: days == null ? null : days >= config.cover };
    });
    const checked = band.products.filter(row => row.meets != null);
    band.checked = checked.length;
    band.rate = !unmatched && checked.length && checked.length === band.products.length ? Math.round(1000 * checked.filter(row => row.meets).length / checked.length) / 10 : null;
  }
  const snapshot = Date.parse(asOf);
  let excludedSn = 0, nonSn = 0, quantity = 0, aged = 0, slow = 0, unknownAge = 0, unknownSale = 0;
  for (const row of rows) {
    for (const stock of row.stock) {
      if (stock.warehouse !== 'normal_qty') continue;
      const units = Number(stock.quantity);
      if (stock.availableForSale===false) {
        if (stock.serialized) excludedSn+=units;
        continue;
      }
      if (stock.serialized===false || (stock.serialized==null && stock.sn!=null && !stock.sn)) {
        nonSn+=units;
        continue;
      }
      quantity += units;
      const time = Date.parse(stock.date);
      const age = (snapshot - time) / DAY;
      if (!Number.isFinite(age) || age<0) { unknownAge += units; unknownSale += units; continue; }
      if (age >= config.aged) aged += units;
      const last = soldByPn.get(String(row.pn||'').trim().toUpperCase());
      if (!row.pn || (!last && uncertainProducts.has(row.productId)) || (config.slow > 30 && !priorSales && !last && age >= 30)) { unknownSale += units; continue; }
      if (Math.min(age, last ? (snapshot - Date.parse(last)) / DAY : Infinity) >= config.slow) slow += units;
    }
  }
  const ratio = (n, unknown) => quantity > unknown ? Math.round(1000 * n / (quantity-unknown)) / 10 : null;
  return { bands, unmatched, stock: { quantity, excludedSn, nonSn, ageChecked:quantity-unknownAge, saleChecked:quantity-unknownSale, aged, slow, unknownAge, unknownSale, agedRate: ratio(aged, unknownAge), slowRate: ratio(slow, unknownSale) } };
}

function rebates(events) {
  const policy = events.filter(row => row.entryType === 'policy');
  return ['education', 'manufacturer'].map(type => {
    const lines = policy.filter(row => (row.resourceType === 'EDU_SUBSIDY' ? 'education' : 'manufacturer') === type);
    return { type, amount: lines.some(row => row.productGrossProfit == null) ? null : lines.reduce((n, row) => n + cents(row.productGrossProfit), 0) / 100 };
  });
}

function estimatedRebates(records) {
  return [['education','EDU_SUBSIDY'], ['manufacturer','MANUFACTURER_REBATE']].map(([type,code]) => {
    const lines = records?.filter(r => r.resource_type === code && r.source_type !== 'CASH_RED_PACKET' &&
      ['PENDING','PARTIALLY_SETTLED','SETTLED'].includes(r.status) && !r.reversed_at && !r.cancelled_at);
    const amount = !lines || lines.some(r => r.amount == null || !Number.isFinite(Number(r.amount)))
      ? null : lines.reduce((sum,r) => sum + cents(r.amount), 0) / 100;
    return { type, amount };
  });
}
module.exports = { olderSales, estimatedRebates, configuration, recentPeriod, inventoryMetrics, rebates };
