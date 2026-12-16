const { costAmount } = require('../../utils/costKnowledge');

function combineUnitCost(layers) {
  let total = 0;
  let quantity = 0;
  for (const layer of layers) {
    if (layer.unitCost === null || (layer.unitCost === 0 && layer.estimated)) return null;
    total += layer.unitCost * layer.quantity;
    quantity += layer.quantity;
  }
  return quantity ? Math.round(total / quantity * 100) / 100 : null;
}

function remainingLayers(basis, quantity) {
  if (!quantity) return [];
  const stored = basis?.source?.costLayers;
  if (basis?.status==='conflict' || basis?.source?.taxScope || basis?.source?.identityConflict)
    return [{quantity,unitCost:null,invoiceType:null,estimated:false}];
  if (Array.isArray(stored) && stored.every(layer => layer.quantity > 0 &&
    (layer.unitCost === null || costAmount(layer.unitCost) === layer.unitCost)) &&
    stored.reduce((sum, layer) => sum + layer.quantity, 0) === quantity) return stored;
  if (stored != null) return [{quantity,unitCost:null,invoiceType:null,estimated:false}];
  return [{ quantity, unitCost: basis?.status === 'conflict' ? null : costAmount(basis?.purchaseCost),
    invoiceType: basis?.status === 'confirmed' && !basis.source?.taxScope ? basis.invoiceType : null,
    ...(basis?.deductibleUnitCost == null ? {} : { deductibleUnitCost: basis.deductibleUnitCost }), estimated: Boolean(basis?.costEstimated) }];
}

function changeLayers(basis, previousQuantity, quantity, receipt) {
  const layers = remainingLayers(basis, previousQuantity).map(layer => ({ ...layer }));
  const increase = quantity - previousQuantity;
  if (increase > 0) {
    if (Array.isArray(receipt?.costLayers) && receipt.costLayers.reduce((sum, layer) => sum + layer.quantity, 0) === increase) {
      return layers.concat(receipt.costLayers.map(layer => ({ ...layer })));
    }
    const raw = costAmount(receipt?.unitCost);
    const unitCost = raw > 0 || (raw === 0 && receipt?.zeroCostConfirmed === true && !receipt.costEstimated) ? raw : null;
    const origin = receipt?.source?.startsWith?.('recovery:') ? receipt.source : receipt?.purchaseId && receipt.receiptItemId ? 'purchase:' + receipt.purchaseId + ':' + receipt.receiptItemId
      : receipt?.applicationItemId ? 'batch:' + receipt.applicationItemId : null;
    const last = layers[layers.length - 1];
    const invoiceType = receipt?.invoiceType || null;
    const estimated = Boolean(receipt?.costEstimated);
    const deductibleUnitCost = receipt?.deductibleUnitCost;
    if (last && !last.reservationItemId && (last.origin || null) === origin && last.unitCost === unitCost && last.invoiceType === invoiceType && last.estimated === estimated && last.deductibleUnitCost === deductibleUnitCost) last.quantity += increase;
    else layers.push({ ...(origin ? {origin} : {}), quantity: increase, unitCost, invoiceType, ...(deductibleUnitCost == null ? {} : { deductibleUnitCost }), estimated });
  } else {
    let outgoing = -increase;
    while (outgoing > 0 && layers.length) {
      const take = Math.min(layers[0].quantity, outgoing);
      layers[0].quantity -= take;
      outgoing -= take;
      if (!layers[0].quantity) layers.shift();
    }
  }
  return layers;
}

function takeLayers(layers, quantity) {
  const result = [];
  for (const layer of layers) {
    if (!quantity) break;
    const take = Math.min(quantity, layer.quantity);
    if (take > 0) result.push({ ...layer, quantity: take });
    quantity -= take;
  }
  return result;
}

// Keep normal_qty and its saleable detail counters in the same update.
// Otherwise a depleted row can reappear via the legacy detail fallback.
function movementBalance(row,field,next) {
  const patch = {[field]:next};
  if (field!=='normal_qty' || next>=Number(row.normal_qty)) return patch;
  const fields=['regular_qty','subsidy_qty','second_qty'];
  let excess = fields.reduce((n,key)=>n+Number(row[key]||0),0)-next;
  for (const key of fields) {
    if (excess<=0) break;
    const old=Number(row[key]||0);
    const take=Math.min(excess,old);
    if(take>0) patch[key]=old-take;
    excess-=take;
  }
  return patch;
}
module.exports = { movementBalance, combineUnitCost, remainingLayers, changeLayers, takeLayers };
