// Keep the locked plans local to the transaction. Only the final pricing snapshot
// (or tagged pending stock during approval) survives commit.
const { takeLayers, remainingLayers } = require('../inventory/foundationCostLayers');
const F = require('../inventory/foundation');
const M = require('../../models');
const plans = new WeakMap();
const cents = n => Math.round(n * 100);
const sum = layers => layers.reduce((n,l) => n + l.quantity, 0);

function summarize(layers, quantity) {
  if (!Array.isArray(layers) || !layers.length || sum(layers) !== Number(quantity) || layers.some(l =>
    !Number.isSafeInteger(l.quantity) || l.quantity <= 0 || !Number.isFinite(l.unitCost) ||
    l.unitCost < 0 || l.estimated || !['收据','专票13%','混合票税'].includes(l.invoiceType))) return null;
  let total = 0, deductible = 0;
  for (const l of layers) {
    const part = l.invoiceType === '收据' ? 0 : l.deductibleUnitCost ?? (l.invoiceType === '专票13%' ? l.unitCost : null);
    if (!Number.isFinite(part) || part < 0 || part > l.unitCost) return null;
    total += cents(l.unitCost) * l.quantity;
    deductible += cents(part) * l.quantity;
  }
  return { invoiceType: layers.every(l => l.invoiceType === layers[0].invoiceType) ? layers[0].invoiceType : '混合票税',
    purchaseAmount: total / 100, deductibleAmount: deductible / 100, deductibleUnitCost: deductible / 100 / quantity };
}

async function readStock(row, field, transaction) {
  const key = 'inventory:' + row.inventory_id + ':' + field;
  const opts = {transaction, lock: transaction.LOCK.UPDATE};
  const ref = await M.InventoryFoundationRef.findByPk(key, opts);
  if (!ref || (ref.store_id && String(ref.store_id) !== String(row.store_id))) return null;
  const raw = await M.InventoryFoundation.findByPk(ref.basis_id, {...opts,raw:true});
  const b = F.view(raw);
  if (String(b.productId) !== String(row.product_id) || b.status === 'conflict' || b.source?.identityConflict || b.source?.taxScope) return null;
  return b;
}
function remember(transaction,item,layers) {
  if (!plans.has(transaction)) plans.set(transaction,new Map());
  plans.get(transaction).set(String(item.item_id),{productId:item.product_id,layers});
}
async function capture(operations,transaction) {
  if (!transaction?.LOCK?.UPDATE) return;
  const offsets = new Map(), pools = new Map();
  const avg = require('../inventory/movingAverage');
  for (const op of operations) {
    if (!op.inventoryAllocations?.length) continue;
    const layers = [];
    for (const a of op.inventoryAllocations) {
      const row = a.row, id = row.inventory_id;
      const held = Math.max(Number(row.normal_qty || 0), ['regular_qty','subsidy_qty','second_qty'].reduce((n,k)=>n+Number(row[k]||0),0));
      const b = await readStock(row,'normal_qty',transaction);
      const offset = offsets.get(id) || 0;
      const stored = b?.source?.costLayers;
      const valid = !stored || (Array.isArray(stored) && sum(stored) === held && stored.every(l=>Number.isSafeInteger(l.quantity)&&l.quantity>0));
      // Slice by the cumulative quantity so duplicate product rows cannot reuse a layer.
      const key = JSON.stringify([row.store_id,row.product_id]);
      if (!pools.has(key)) pools.set(key,await avg.project(row.store_id,row.product_id,transaction));
      const pool = pools.get(key);
      const legacy = remainingLayers(valid ? b : null,held);
      // Never use an incomplete pool as a confirmed average. Keep local evidence for estimates only.
      const layersForStock = pool === null && valid && b
        ? legacy.map(l=>({...l,valuation:avg.method,estimated:true,estimateSource:'inventory_foundation'}))
        : avg.sliceBasis(pool,row,'normal_qty',legacy,held);
      const prefix = takeLayers(layersForStock,offset+a.quantity);
      let skip = offset;
      a.layers = [];
      for (const l of prefix) {
        const drop = Math.min(skip,l.quantity);
        skip -= drop;
        if (l.quantity > drop) a.layers.push({...l,quantity:l.quantity-drop,inventoryId:id,basisId:b?.basisId,revision:b?.revision});
      }
      offsets.set(id,offset+a.quantity);
      layers.push(...a.layers);
    }
    remember(transaction,op.item,layers);
  }
}
// A missing tax document does not change the value already issued.
function frozenAmounts(basis,quantity) {
  if (basis?.source!=='sale_fifo') return null;
  if (basis.status==='confirmed') return summarize(basis.layers,quantity);
  if (basis.valuation!=='moving_average' || basis.missingCost!==false || !Array.isArray(basis.layers) ||
      !basis.layers.length || sum(basis.layers)!==Number(quantity) ||
      basis.layers.some(l=>!Number.isSafeInteger(l.quantity)||l.quantity<=0||l.estimated||!Number.isFinite(l.unitCost)||l.unitCost<0)) return null;
  const amount=basis.layers.reduce((s,l)=>s+cents(l.unitCost)*l.quantity,0)/100;
  return amount===basis.purchaseAmount ? {purchaseAmount:amount,deductibleAmount:0} : null;
}

function frozenValue(transaction,item) {
  const entry = plans.get(transaction)?.get(String(item.item_id));
  if (!entry || String(entry.productId)!==String(item.product_id)) return null;
  const layers = entry.layers, qty = Number(item.quantity);
  if (!layers.length || sum(layers)!==qty || qty<=0 ||
      layers.some(l=>l.estimated || !Number.isFinite(l.unitCost) || l.unitCost<0)) return null;
  const amount = layers.reduce((n,l)=>n+cents(l.unitCost)*l.quantity,0);
  return {unitCost:Math.round(amount/qty)/100,amount:amount/100};
}
function apply(line,transaction) {
  const entry = plans.get(transaction)?.get(String(line.itemId));
  if (!entry || String(entry.productId)!==String(line.productId) || line.snCode || line.salesCostPolicy ||
    require('./purchaseVat').isService(line)) return line;
  const layers = entry.layers;
  const recovered = layers.some(l=>l.origin?.startsWith?.('recovery:'));
  if (recovered) line={...line,recoveryFinancialAllocationPending:true};
  else if (line.nonPurchaseSource || line.recoveryFinancialAllocationPending) return line;
  const facts = summarize(layers,line.quantity);
  const b = line.inventoryFoundation;
  const manual = b?.basisId && (b.status==='conflict' || b.source?.identityConflict || b.source?.taxScope ||
    b.manuallyUpdated);
  if (manual && !layers.some(l=>l.estimateSource)) return line;
  const tax = {version:require('./purchaseVat').VERSION,source:'sale_fifo',service:false,layers};
  const averaged = layers.length && layers.every(l=>l.valuation === 'moving_average');
  if (averaged) tax.valuation='moving_average';
  if (averaged && layers.some(l=>l.estimateSource)) {
    const complete = sum(layers) === Number(line.quantity) && layers.every(l=>Number.isFinite(l.unitCost) && l.unitCost>=0);
    const estimate = complete ? layers.reduce((n,l)=>n+cents(l.unitCost)*l.quantity,0)/100 : null;
    const invoiceType = layers.every(l=>l.invoiceType===layers[0].invoiceType) ? layers[0].invoiceType : null;
    return {...line,purchasePrice:null,purchasePriceKnown:false,
      ...(!line.isCompanyPriced && line.costModeSnapshot==='PURCHASE_PRICE' ?
        {unitPricing:null,pricingAmount:null,source:'missing_purchase_price'}:{}),
      purchaseTaxBasis:{...tax,status:'pending',missingCost:true,invoiceType,costEstimated:complete,
        estimatedPurchaseAmount:estimate,reason:complete?'门店移动均价待确认，保留库存档案估算成本':'门店移动均价缺少成本依据'}};
  }
  if (!facts && averaged) {
    const cost = frozenValue(transaction,{item_id:line.itemId,product_id:line.productId,quantity:line.quantity});
    if (cost) return {...line,purchasePrice:cost.unitCost,purchasePriceKnown:true,
      ...(!line.isCompanyPriced && line.costModeSnapshot==='PURCHASE_PRICE' ?
        {unitPricing:cost.unitCost,pricingAmount:cost.amount,source:'inventory_foundation'}:{}),
      purchaseTaxBasis:{...tax,status:'pending',purchaseAmount:cost.amount,missingCost:false,reason:'采购票税依据待核实'}};
  }
  if (!facts) {
    // Older imports often have a verified invoice classification and an
    // estimated cost. Keep the existing cost policy and freeze only that tax fact.
    const type = layers[0]?.invoiceType;
    const knownTax = layers.every(l=>l.unitCost>0) && sum(layers)===Number(line.quantity) && ['收据','专票13%'].includes(type) &&
      layers.every(l=>l.invoiceType===type && l.deductibleUnitCost==null);
    if (knownTax && line.purchasePriceKnown===true && Number.isFinite(line.purchasePrice) && line.purchasePrice>0) {
      return {...line,purchaseTaxBasis:{...tax,status:'confirmed',invoiceType:type,costEstimated:true,
        purchaseAmount:cents(line.purchasePrice*line.quantity)/100}};
    }
    const missing = layers.some(l=>l.unitCost==null || l.unitCost<0 || l.estimated);
    const reason = layers.some(l=>!l.basisId) ? '库存档案缺失或冲突' :
      layers.some(l=>!l.invoiceType) ? '库存批次缺少采购票种' : '销售批次成本或数量待核实';
    return {...line,...(missing ? {purchasePrice:null,purchasePriceKnown:false}:{}),
      ...(averaged && missing && line.costModeSnapshot==='PURCHASE_PRICE' ?
        {unitPricing:null,pricingAmount:null,source:'missing_purchase_price'} : {}),
      purchaseTaxBasis:{...tax,status:'pending',missingCost:missing,reason}};
  }
  const unit = Math.round(facts.purchaseAmount * 100 / line.quantity) / 100;
  return {...line,purchaseTaxBasis:{...tax,...facts,status:'confirmed'},purchasePrice:unit,purchasePriceKnown:true,
    ...(!line.isCompanyPriced && line.costModeSnapshot==='PURCHASE_PRICE' ?
      {unitPricing:unit,pricingAmount:facts.purchaseAmount,source:'inventory_foundation'}:{})};
}
// Pending stock can contain several orders. Only consume this item's tags.
async function settleReservation(item,storeId,transaction,release=false,preview=false) {
  if (!transaction?.LOCK?.UPDATE) return false;
  const rows = await M.Inventory.findAll({where:{product_id:item.product_id,store_id:storeId,
    pending_qty:{[require('sequelize').Op.gt]:0}},transaction,lock:transaction.LOCK.UPDATE});
  const matches = [], all = [];
  let hasTaggedStock=false;
  for (const row of rows) {
    const b = await readStock(row,'pending_qty',transaction);
    const layers = b?.source?.costLayers || [];
    if (layers.some(l=>l.reservationItemId!=null)) hasTaggedStock=true;
    const own = layers.filter(l=>String(l.reservationItemId)===String(item.item_id));
    if (!own.length) continue;
    if (sum(layers)!==Number(row.pending_qty)) throw Object.assign(Error('预占批次数量不一致'),{status:409});
    const restored = own.map(({reservationItemId,...l})=>l);
    all.push(...restored);
    matches.push({row,restored,remaining:layers.filter(l=>!own.includes(l))});
  }
  if (!matches.length) {
    if (hasTaggedStock) throw Object.assign(Error('未找到本行预占批次，不能使用其他订单的库存'),{status:409});
    return false;
  }
  if (sum(all)!==Number(item.quantity)) throw Object.assign(Error('预占批次与订单数量不一致'),{status:409});
  if (preview) {
    remember(transaction,item,all);
    return true;
  }
  for (const {row,restored,remaining} of matches) {
    await row.update({pending_qty:sum(remaining),...(release?{normal_qty:Number(row.normal_qty)+sum(restored)}:{})},
      {transaction,remainingPendingLayers:remaining,foundationReceipt:{productId:item.product_id,costLayers:restored}});
  }
  if (!release) remember(transaction,item,all);
  return true;
}
function hasPlan(transaction,itemId) { return plans.get(transaction)?.has(String(itemId)); }
module.exports={frozenAmounts,frozenValue,hasPlan,settleReservation,summarize,capture,apply,readStock,remember};
