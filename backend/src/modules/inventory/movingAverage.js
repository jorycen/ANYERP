// Inventory is keyed by store + product. A store must have one known owner.
// Keep document/lot identities for reversals and tax evidence; only inventory value is averaged.
const { randomUUID } = require('node:crypto');
const { Op } = require('sequelize');
const { FIELDS, getInventoryQuantitySnapshot } = require('../../utils/inventoryQuantities');
const { remainingLayers, combineUnitCost } = require('./foundationCostLayers');
const method = 'moving_average';
const fields = FIELDS.filter(f => f !== 'pending_qty');
const keyOf = (id,f) => 'inventory:' + id + ':' + f;

function calculate(entries) {
  let quantity = 0, amount = 0;
  if (!entries.length) return null;
  const first = entries[0];
  if (!first.owner || !first.store || !first.product) return null;
  for (const e of entries) {
    if (e.owner !== first.owner || e.store !== first.store || e.product !== first.product ||
        !Array.isArray(e.layers) || !e.layers.length) return null;
    let count = 0;
    for (const l of e.layers) {
      if (!Number.isSafeInteger(l.quantity) || l.quantity <= 0 || !Number.isFinite(l.unitCost) ||
          l.unitCost < 0 || l.estimated || l.reservationItemId != null) return null;
      count += l.quantity;
      amount += Math.round(l.unitCost * 100) * l.quantity;
    }
    if (count !== e.quantity) return null;
    quantity += count;
  }
  if (!Number.isSafeInteger(amount) || !quantity) return null;
  const unit = Math.floor(amount / quantity);
  let extra = amount % quantity;
  // Distribute the indivisible cents once. Outflow and remaining stock always sum to the input.
  const projected = new Map();
  for (const e of entries) {
    const layers = [];
    for (const l of e.layers) {
      const higher = Math.min(extra, l.quantity);
      extra -= higher;
      for (const [n, cents] of [[higher,unit+1],[l.quantity-higher,unit]]) {
        if (!n) continue;
        const next = {...l, quantity:n, unitCost:cents/100, valuation:method,
          originalUnitCost:l.originalUnitCost ?? l.unitCost};
        if (l.deductibleUnitCost != null && l.unitCost !== next.unitCost) {
          next.originalDeductibleUnitCost = l.originalDeductibleUnitCost ?? l.deductibleUnitCost;
          next.deductibleUnitCost = l.unitCost ? Math.min(cents, Math.round(cents*l.deductibleUnitCost/l.unitCost))/100 : 0;
        }
        layers.push(next);
      }
    }
    projected.set(e.key,layers);
  }
  return {quantity,amount,unitCost:Math.round(amount/quantity)/100,projected};
}

function physical(product) {
  return product && Number(product.need_sn) === 0 && !require('../sales/purchaseVat').isService({
    category:product.category,productName:product.name,pnCode:product.manufacturer_code
  });
}

async function load(store, product, transaction, lock = false) {
  const M = require('../../models'), F = require('./foundation');
  const opts = {transaction,raw:true,...(lock ? {lock:transaction.LOCK.UPDATE} : {})};
  const owner = (await M.Store.findByPk(store,{attributes:['distributor_id'],transaction,raw:true}))?.distributor_id;
  if (!owner) return null;
  const rows = await M.Inventory.findAll({...opts,where:{store_id:store,product_id:product},order:[['inventory_id','ASC']]});
  const ids = rows.map(r=>r.location_id).filter(Boolean);
  const locations = new Map((ids.length ? await M.Location.findAll({where:{location_id:{[Op.in]:ids}},
    attributes:['location_id','type'],transaction,raw:true}) : []).map(l=>[l.location_id,l.type]));
  const entries = [];
  for (const row of rows) {
    const qty = getInventoryQuantitySnapshot(row,locations.get(row.location_id));
    for (const field of fields) if (qty[field] > 0) {
      entries.push({key:keyOf(row.inventory_id,field),owner,store,product,quantity:qty[field]});
    }
  }
  if (!entries.length) return null;
  const refs = await M.InventoryFoundationRef.findAll({...opts,where:{reference_key:{[Op.in]:entries.map(e=>e.key)}}});
  if (refs.length !== entries.length || refs.some(r=>r.store_id && r.store_id !== store)) return null;
  const byKey = new Map(refs.map(r=>[r.reference_key,r.basis_id]));
  const bases = new Map((await M.InventoryFoundation.findAll({...opts,where:{basis_id:{[Op.in]:refs.map(r=>r.basis_id)}}})).map(b=>[b.basis_id,b]));
  for (const e of entries) {
    const raw = bases.get(byKey.get(e.key));
    if (!raw || raw.product_id !== product || raw.status === 'conflict') return null;
    const b = F.view(raw);
    if (b.source?.taxScope || b.source?.identityConflict || b.costEstimated) return null;
    e.layers = remainingLayers(b,e.quantity);
    e.raw = raw;
  }
  const result = calculate(entries);
  // A previous withdrawal can leave the last cent in another bin. Do not
  // redistribute it until a receipt actually changes the weighted price.
  if (result && entries.every(e=>e.layers.every(l=>l.valuation===method)) &&
      entries.every(e=>e.layers.every(l=>Math.abs(Math.round(l.unitCost*100)-result.amount/result.quantity)<1))) {
    for (const e of entries) result.projected.set(e.key,e.layers);
  }
  return result && {...result,entries};
}

// undefined denotes an out-of-scope service/SN. null denotes incomplete evidence.
async function project(store,product,transaction) {
  if (!require('./foundationIntake').isEnabled()) return undefined;
  const p = await require('../../models').Product.findByPk(product,{transaction,raw:true});
  if (!physical(p)) return undefined;
  return load(store,product,transaction,Boolean(transaction));
}
function sliceBasis(pool,row,field,legacy,quantity) {
  if (pool === undefined) return legacy;
  return pool?.projected.get(keyOf(row.inventory_id,field)) ??
    [{quantity,unitCost:null,invoiceType:null,estimated:false,valuation:method}];
}

async function rebalance(inv, transaction) {
  const M = require('../../models'), F = require('./foundation');
  const pool = await load(inv.store_id,inv.product_id,transaction,true);
  if (!pool) return;
  for (const e of pool.entries) {
    const layers = pool.projected.get(e.key);
    const old = e.raw, source = F.view(old).source || {};
    if (layers === e.layers) continue;
    const identity = 'average:' + randomUUID();
    const id = F.id(identity);
    await M.InventoryFoundation.create({basis_id:id,identity_key:identity,entity_type:'import_inventory',
      batch_no:identity,product_id:e.product,product_name:old.product_name,cost_mode:old.cost_mode,
      purchase_cost:combineUnitCost(layers),invoice_type:old.invoice_type,status:old.status,reason:old.reason,
      source_data:{...source,valuation:method,owner:e.owner,store:e.store,previousBasisId:old.basis_id,
        costLayers:layers,quantity:e.quantity,quantityAtAverage:pool.quantity,amountCentsAtAverage:pool.amount},
      revision:1,updated_by:'system'},{transaction});
    const [changed] = await M.InventoryFoundationRef.update({basis_id:id},{where:{reference_key:e.key,basis_id:old.basis_id},transaction});
    if (changed !== 1) throw Object.assign(Error('库存成本已变化，请重新操作'),{status:409});
  }
}
module.exports={project,sliceBasis,calculate,physical,load,rebalance,fields,keyOf,method};
