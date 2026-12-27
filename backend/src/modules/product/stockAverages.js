// Price management shows the physical balance at read time. Never make a
// product-level average the acquisition price of a serial number or FIFO layer.
const { Op, QueryTypes } = require('sequelize');
const M = require('../../models');
const { resolveAllReadableStoreIds } = require('../../utils/storePermissions');
const { excludeVirtualReportStores } = require('../../utils/reportStoreScope');
const { FIELDS, getInventoryQuantitySnapshot } = require('../../utils/inventoryQuantities');
const { remainingLayers } = require('../inventory/foundationCostLayers');
const { view } = require('../inventory/foundation');
const { taxEstimate } = require('../report/inventoryReport');

const EXTERNAL = new Set(['display_qty', 'rental_demo_qty']);
const PHYSICAL = new Set(['in_stock', 'reserved', 'occupied']);
const cents = n => Math.round(n * 100);
const average = (amount, count) => count ? Math.round(amount / count) / 100 : null;

// Purchase estimates only. This does not establish a deductible invoice.
function netCents(layer, amount) {
  if (amount === 0) return 0;
  const part = layer.deductibleUnitCost;
  if (layer.invoiceType === '混合票税') {
    // Existing conversion receipts carry the portion from confirmed 专票13% components.
    if (!Number.isFinite(part) || part < 0 || part > layer.unitCost) return null;
    const eligible = cents(part) * layer.quantity;
    return amount - cents(taxEstimate(eligible / 100, '专票13%').tax);
  }
  if (part != null && part !== (layer.invoiceType === '收据' ? 0 : layer.unitCost)) return null;
  const estimate = taxEstimate(amount / 100, layer.invoiceType);
  return estimate.net === null ? null : cents(estimate.net);
}

function stockEntries(products, sns, inventory, locations) {
  const serial = new Map(products.map(p => [p.product_id, Number(p.need_sn) === 1]));
  const byLocation = new Map(locations.map(l => [l.location_id, l]));
  const result = [];
  const add = (row, field, quantity, key) => {
    const location = byLocation.get(row.location_id);
    const external = EXTERNAL.has(field) || EXTERNAL.has(location?.type) || row.status === 'display_hold';
    const invalid = !location || location.store_id !== row.store_id || Number(location.status) !== 1;
    result.push({ key, productId:row.product_id, storeId:row.store_id, quantity, external, invalid,
      sn:row.sn_code, sample:field === 'demo_qty' || location?.type === 'demo_qty' });
  };
  for (const sn of sns) {
    if (!serial.get(sn.product_id) || Number(sn.is_deleted) || (!PHYSICAL.has(sn.status) && sn.status !== 'display_hold')) continue;
    add(sn, sn.inventory_type, 1, 'sn_current:' + sn.sn_id);
  }
  for (const row of inventory) {
    if (serial.get(row.product_id) !== false) continue; // SN balance is a projection, not additional stock.
    const qty = getInventoryQuantitySnapshot(row, byLocation.get(row.location_id)?.type);
    for (const field of FIELDS) if (qty[field] > 0) {
      add(row, field, qty[field], 'inventory:' + row.inventory_id + ':' + field);
    }
  }
  return result;
}

function summarize(entries, bases, stores, names) {
  const result = new Map();
  for (const row of entries) {
    if (!stores.has(row.storeId)) continue;
    const owner = stores.get(row.storeId);
    if (!result.has(row.productId)) result.set(row.productId, new Map());
    const groups = result.get(row.productId);
    if (!groups.has(owner)) groups.set(owner, {
      distributorId:owner, distributorName:names.get(owner) || owner || '归属待核实',
      quantity:0, excluded:0, costCovered:0, netCovered:0, zeroQuantity:0,
      gross:0, net:0, reasons:new Set()
    });
    const g = groups.get(owner), basis = bases.get(row.key);
    const source = basis?.source || {};
    const receipt = source.purchaseBasis?.receipt || source.purchaseReceipt || source.movement;
    const notOwned = receipt?.owned === false || source.owned === false;
    if (row.external || notOwned) { g.excluded += row.quantity; continue; }
    const mismatch = !basis?.basisId || basis.productId !== row.productId ||
      (row.sn && basis.snCode && row.sn !== basis.snCode) || source.identityConflict ||
      basis.status === 'conflict' || source.taxScope;
    if (row.sample && (mismatch || row.invalid || basis.costEstimated || basis.purchaseCost == null)) {
      g.excluded += row.quantity;
      g.reasons.add('样品权属待核实，已排除');
      continue;
    }
    g.quantity += row.quantity;
    if (!owner || row.invalid || mismatch) {
      g.reasons.add(!owner ? '经销商待核实' : row.invalid ? '库位待核实' : '库存档案缺失或来源冲突');
      continue;
    }
    // remainingLayers rejects inconsistent quantity and never falls back to
    // an obsolete product price. A pending aggregate can have valid mixed layers.
    for (const layer of remainingLayers(basis, row.quantity)) {
      if (!Number.isFinite(layer.unitCost) || layer.unitCost < 0 || layer.estimated) {
        g.reasons.add(layer.estimated ? '仅有档案估价' : '缺少实收成本或层数量不符');
        continue;
      }
      // Canonical intake records NULL for an unconfirmed zero. An estimated zero
      // may never acquire confirmed status merely because a receipt has a price.
      if (layer.unitCost === 0) g.zeroQuantity += layer.quantity;
      const amount = cents(layer.unitCost) * layer.quantity;
      g.gross += amount;
      g.costCovered += layer.quantity;
      const net = netCents(layer, amount);
      if (net === null) { g.reasons.add('采购凭证、税率或混合成本待核实'); continue; }
      g.net += net;
      g.netCovered += layer.quantity;
    }
  }
  for (const [id, groups] of result) {
    result.set(id, [...groups.values()].map(({ gross, net, reasons, ...g }) => ({
      ...g,
      purchaseAverage:g.costCovered === g.quantity ? average(gross, g.quantity) : null,
      netAverage:g.netCovered === g.quantity ? average(net, g.quantity) : null,
      reason:[...reasons].join('、') || (!g.quantity ? '无自有库存' : '')
    })).sort((a,b) => a.distributorName.localeCompare(b.distributorName, 'zh-CN')));
  }
  return result;
}

async function load(productIds, user) {
  const ids = [...new Set(productIds.filter(Boolean))];
  if (!ids.length) return new Map();
  const allowed = await resolveAllReadableStoreIds(user);
  return M.sequelize.transaction({readOnly:true}, async transaction => {
    const read = { raw:true, transaction };
    const scope = await excludeVirtualReportStores(allowed, (sql,replacements) =>
      M.sequelize.query(sql,{type:QueryTypes.SELECT,replacements,transaction}));
    if (!scope.length) return new Map(ids.map(id => [id,null]));
    const stores = await M.Store.findAll({ ...read, attributes:['store_id','distributor_id'],
      where:{store_id:scope,status:1,is_deleted:0} });
    const owners = new Map(stores.map(s => [s.store_id,s.distributor_id || '']));
    const storeIds = [...owners.keys()];
    const where = { product_id:{[Op.in]:ids}, store_id:{[Op.in]:storeIds} };
    const [distributors, products, sns, inventory, locations] = await Promise.all([
      M.Distributor.findAll({...read,attributes:['distributor_id','name'],where:{distributor_id:[...new Set(owners.values())]}}),
      M.Product.findAll({...read,attributes:['product_id','need_sn'],where:{product_id:ids,is_deleted:0}}),
      M.ProductSn.findAll({...read,attributes:['sn_id','sn_code','product_id','store_id','location_id','status','inventory_type'],
        where:{...where,is_deleted:0,status:[...PHYSICAL,'display_hold']}}),
      M.Inventory.findAll({...read,where}),
      M.Location.findAll({...read,attributes:['location_id','type','store_id','status'],where:{store_id:storeIds}})
    ]);
    const entries = stockEntries(products,sns,inventory,locations);
    const expected = new Map(entries.filter(e => !e.external).map(e => [e.key,e.storeId]));
    const links = expected.size ? await M.InventoryFoundationRef.findAll({...read,
      where:{reference_key:[...expected.keys()],store_id:storeIds}}) : [];
    const refs = links.filter(link => expected.get(link.reference_key) === link.store_id);
    const rows = refs.length ? await M.InventoryFoundation.findAll({...read,
      where:{basis_id:[...new Set(refs.map(link => link.basis_id))]}}) : [];
    const facts = new Map(rows.map(row => [row.basis_id,view(row)]));
    const bases = new Map(refs.map(link => [link.reference_key,facts.get(link.basis_id)]));
    return summarize(entries,bases,owners,new Map(distributors.map(d => [d.distributor_id,d.name])));
  });
}

function describe(averages, id) {
  const groups = averages.get(id);
  return { stock_averages:groups || [], stock_message: groups === null ? '无可见门店' : !groups?.length ? '无库存' : '' };
}

module.exports = { load, describe, stockEntries, summarize };
