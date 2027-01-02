// Capture provenance before stock leaves. Receiving never guesses from today's
// source inventory, a product default, or the most recent purchase.
const { Op, literal } = require('sequelize');
const { remainingLayers, takeLayers } = require('./foundationCostLayers');
const M = require('../../models');
const F = require('./foundation');
const plain = row => row?.toJSON ? row.toJSON() : row;
function consensus(productId, facts, source) {
  const valid = facts.length && facts.every(f => f && f.status === 'confirmed'
    && ['收据', '专票13%', '混合票税'].includes(f.invoiceType) && !f.source?.taxScope);
  const types = new Set(facts.map(f => f?.invoiceType));
  const confirmed = valid && types.size === 1;
  const prices = new Set(facts.map(f => f?.purchaseCost));
  const uniform = fact => !Array.isArray(fact.source?.costLayers) ||
    fact.source.costLayers.every(layer => layer.unitCost === fact.purchaseCost);
  const hasUniformCost = facts.length > 0 && facts.every(f => f?.purchaseCost != null && f.status !== 'conflict' && uniform(f)) && prices.size === 1;
  return { productId, unitCost: hasUniformCost ? facts[0].purchaseCost : null,
    zeroCostConfirmed: Boolean(confirmed && hasUniformCost && facts[0].purchaseCost === 0 && facts.every(fact => !fact.costEstimated && !fact.source?.movement?.costEstimated)),
    costEstimated: hasUniformCost && facts.some(f => f.costEstimated),
    invoiceType: confirmed ? facts[0].invoiceType : null,
    deductibleUnitCost: facts.length === 1 ? facts[0]?.deductibleUnitCost : undefined,
    source, basisIds: facts.map(f => f?.basisId).filter(Boolean),
    reason: confirmed ? '流转原始票税依据一致' : '流转来源缺失、未确认或存在不同票种' };
}
async function inventoryReceipt(productId, storeId, field, locationId, transaction, quantity) {
  const rows = await M.Inventory.findAll({ where: { product_id: productId, store_id: storeId,
    ...(locationId ? { location_id: locationId } : {}), [field]: { [Op.gt]: 0 } }, order: [[literal("CASE WHEN LOCATION_ID = '' THEN 1 ELSE 0 END"), 'ASC'], [field, 'DESC'], ['inventory_id','ASC']],
    transaction, lock: transaction?.LOCK?.UPDATE });
  const avg = require('./movingAverage');
  const pool = avg.fields.includes(field) ? await avg.project(storeId,productId,transaction) : undefined;
  const facts = [];
  const layers = [];
  let remaining = Number(quantity) || 0;
  for (const row of rows) {
    if (quantity > 0 && !remaining) break;
    const ref = await M.InventoryFoundationRef.findByPk(`inventory:${row.inventory_id}:${field}`, { transaction, lock:transaction?.LOCK?.UPDATE });
    const basis = ref && (!ref.store_id || String(ref.store_id)===String(storeId)) &&
      await M.InventoryFoundation.findByPk(ref.basis_id, { transaction, lock:transaction?.LOCK?.UPDATE });
    const fact = F.view(plain(basis));
    const matched = String(fact.productId) === String(productId) && fact.status !== 'conflict' &&
      !fact.source?.taxScope && !fact.source?.identityConflict ? fact : null;
    facts.push(matched);
    if (remaining > 0) {
      const held = Number(row[field]);
      const take = Math.min(held, remaining);
      const stored = matched?.source?.costLayers;
      const valid = !stored || (Array.isArray(stored) && stored.reduce((n,l)=>n+l.quantity,0)===held);
      layers.push(...takeLayers(avg.sliceBasis(pool,row,field,remainingLayers(valid ? matched : null, held),held), take)
        .map(l=>({...l,...(matched?.basisId && !l.origin ? {origin:matched.basisId}:{})})));
      remaining -= take;
    }
  }
  const receipt = consensus(productId, facts, 'inventory_movement');
  if (quantity > 0 && remaining === 0) {
    receipt.costLayers = layers;
    if (pool === null) return {...receipt,unitCost:null,invoiceType:null,reason:'调出门店移动均价依据不完整'};
    const exact = require('../sales/stockEvidence').summarize(layers,Number(quantity));
    if (exact) Object.assign(receipt,{invoiceType:exact.invoiceType,unitCost:Math.round(exact.purchaseAmount*100/quantity)/100,
      deductibleUnitCost:exact.invoiceType==='混合票税'?exact.deductibleUnitCost:undefined,
      zeroCostConfirmed:exact.purchaseAmount===0,costEstimated:false,reason:'按实际流转批次确认'});
  }
  return receipt;
}
async function referenceReceipt(key, productId, transaction) {
  const ref = await M.InventoryFoundationRef.findByPk(key, { transaction });
  const basis = ref && await M.InventoryFoundation.findByPk(ref.basis_id, { transaction });
  const fact = F.view(plain(basis));
  if (String(fact.productId) !== String(productId)) return consensus(productId, [], key);
  const receipt = consensus(productId, [fact], key);
  if (fact.source?.movement?.costEstimated || fact.costEstimated) receipt.costEstimated = true;
  if (Array.isArray(fact.source?.movement?.costLayers)) receipt.costLayers = fact.source.movement.costLayers;
  return receipt;
}
async function save(key, productId, receipt, transaction) {
  const basisId = F.id(key);
  let basis = await M.InventoryFoundation.findByPk(basisId, { transaction, lock: transaction?.LOCK?.UPDATE });
  if (!basis) basis = await M.InventoryFoundation.create({ basis_id: basisId, identity_key: key,
    product_id: productId, entity_type: 'movement', purchase_cost: receipt.unitCost ?? null, invoice_type: receipt.invoiceType,
    status: receipt.invoiceType ? 'confirmed' : 'pending', source_data: { movement: receipt },
    reason: receipt.reason, revision: 1, updated_by: 'system' }, { transaction });
  await F.bind(key, basisId, '', transaction);
  return referenceReceipt(key, productId, transaction);
}
async function saveInventory(key, productId, storeId, field, locationId, transaction, quantity) {
  const evidence=await inventoryReceipt(productId, storeId, field, locationId, transaction, quantity);
  if (key.startsWith('transfer_item:') && quantity>0) {
    const product=await M.Product.findByPk(productId,{raw:true,transaction});
    if (require('./movingAverage').physical(product))
      require('./receiptCost').requireCost(evidence,quantity,(product.name||productId)+' 调拨出库',productId);
  }
  return save(key, productId, evidence, transaction);
}
async function returnReceipt(inbound, item, transaction) {
  const request = await M.SalesReturnRequest.findOne({ where: { return_no: inbound.source_no }, transaction });
  if (!request) return consensus(item.product_id, [], 'sales_return_missing');
  const plan = require('../sales/refundPolicy').fromRequest(request)?.costPlan;
  function unresolved(reason) {
    if (plan) throw Object.assign(Error('无法确认退回商品的原始库存批次，请核实原单'),{status:409});
    return consensus(item.product_id, [], reason);
  }
  const returns = await M.SalesReturnRequestItem.findAll({ where: { return_id: request.return_id, product_id: item.product_id }, transaction });
  const matching = returns.filter(r => !item.sn_code || String(r.sn_code || '').trim().toLowerCase() === String(item.sn_code).trim().toLowerCase());
  const receipts = [];
  let frozen;
  for (const row of matching) {
    if (!row.order_item_id) return unresolved('sales_return_item_missing');
    const original = await M.OrderItem.findByPk(row.order_item_id, { transaction });
    if (!original || original.order_id !== request.order_id || original.product_id !== item.product_id) return unresolved('sales_return_identity_conflict');
    if (!item.sn_code && frozen===undefined) {
      const archived = await M.OrderGrossProfit.findOne({where:{order_id:request.order_id,snapshot_status:'final'},transaction});
      frozen = archived?.product_pricing_details || [];
      if (typeof frozen==='string') { try { frozen=JSON.parse(frozen); } catch { frozen=[]; } }
    }
    const saved = Array.isArray(frozen) && frozen.find(l=>String(l.itemId)===String(row.order_item_id) && l.productId===item.product_id);
    if (!plan && !item.sn_code && saved &&
        (saved.purchasePriceKnown===false || saved.purchaseTaxBasis?.missingCost || saved.purchaseTaxBasis?.costEstimated)) {
      const corrected=await require('./receiptCost').confirmedReturnCost(original,request.order_id,transaction);
      if (corrected && Number(row.quantity)>0 && Number(row.quantity)<=Number(original.quantity)) {
        const quantity=Number(row.quantity);
        const invoiceType=corrected.invoiceType || (saved.purchaseTaxBasis?.status==='confirmed' &&
          ['收据','专票13%'].includes(saved.purchaseTaxBasis.invoiceType) ? saved.purchaseTaxBasis.invoiceType : null);
        receipts.push({quantity,purchaseCost:corrected.unitCost,invoiceType,status:invoiceType?'confirmed':'pending',
          costLayers:[{...corrected,quantity,invoiceType,estimated:false}]});
        continue;
      }
    }
    if (saved?.purchaseTaxBasis?.source==='sale_fifo') {
      const layers = saved.purchaseTaxBasis.layers;
      const qty = Number(row.quantity);
      const uniform = layers?.every(l=>l.unitCost===layers[0].unitCost && l.invoiceType===layers[0].invoiceType &&
        l.origin===layers[0].origin && l.basisId===layers[0].basisId && l.deductibleUnitCost===layers[0].deductibleUnitCost);
      const averaged = saved.purchaseTaxBasis.valuation==='moving_average' &&
        layers?.length && layers.every(l=>Number.isFinite(l.unitCost)&&!l.estimated);
      if ((!averaged && saved.purchaseTaxBasis.status!=='confirmed') || !layers?.length || qty > Number(saved.quantity) ||
        (qty!==Number(saved.quantity) && !uniform && !(averaged && layers.every(l=>l.unitCost===layers[0].unitCost && l.invoiceType===layers[0].invoiceType && l.deductibleUnitCost===layers[0].deductibleUnitCost)))) return unresolved('sales_return_batch_ambiguous');
      const selected = takeLayers(layers,qty);
      const exact = require('../sales/stockEvidence').summarize(selected,qty);
      receipts.push({quantity:qty,costLayers:selected,purchaseCost:exact ? exact.purchaseAmount/qty : null,
        invoiceType:exact?.invoiceType || null,deductibleUnitCost:exact?.deductibleUnitCost,status:exact?'confirmed':'pending'});
      continue;
    }
    const receipt = await referenceReceipt(`order_item:${row.order_item_id}`, item.product_id, transaction);
    if (!receipt.invoiceType || receipt.unitCost === null) {
      let lines = frozen ?? (await M.OrderGrossProfit.findOne({ where: { order_id: request.order_id, snapshot_status: 'final' }, transaction }))?.product_pricing_details;
      if (typeof lines === 'string') { try { lines = JSON.parse(lines); } catch (_) { lines = []; } }
      const line = (Array.isArray(lines) ? lines : []).find(l => String(l.itemId) === String(row.order_item_id) && l.productId === item.product_id);
      const tax = line?.purchaseTaxBasis;
      if (!receipt.invoiceType && tax?.status === 'confirmed' && ['收据', '专票13%'].includes(tax.invoiceType) && !tax.taxScope
        && (tax.purchaseId || tax.receiptItemId || tax.source === 'all_matching_purchase_candidates_agree')) {
        receipt.invoiceType = tax.invoiceType;
      }
      // The original archived purchase amount is acquisition cost, while
      // sales settlement pricing can include company pricing and adjustments.
      if (receipt.unitCost === null) {
        const savedPrice = F.money(line?.purchasePrice);

        if (savedPrice > 0 && line.purchasePriceKnown !== false && !line.purchaseTaxBasis?.costEstimated) receipt.unitCost = savedPrice;
        else if (savedPrice === 0 && line.purchasePriceKnown === true) receipt.unitCost = 0;
      }
    }
    receipts.push({ basisId: receipt.basisIds[0], invoiceType: receipt.invoiceType, deductibleUnitCost: receipt.deductibleUnitCost, purchaseCost: receipt.unitCost,
      costEstimated: receipt.costEstimated, quantity: Number(row.quantity),
      status: receipt.invoiceType ? 'confirmed' : 'pending' });
  }
  const result = consensus(item.product_id, receipts, `sales_return:${request.return_id}`);
  if (plan) {
    const unitCost = Number(item.unit_price);
    const matchingBatch = matching.some(r=>plan.lines.some(line=>line.itemId===String(r.order_item_id) &&
      line.batches.some(b=>b.quantity===Number(item.quantity) && b.unitCost===unitCost)));
    if (!matchingBatch) throw Object.assign(Error('入库数量或成本与退单快照不一致'),{status:409});
    const deductibleUnitCost = result.invoiceType==='混合票税' && result.deductibleUnitCost!=null
      ? Math.min(unitCost,result.deductibleUnitCost) : undefined;
    return {...result, adjustedReturn:true, unitCost, zeroCostConfirmed:unitCost===0, costEstimated:false, deductibleUnitCost,
      costLayers:[{quantity:Number(item.quantity),unitCost,invoiceType:result.invoiceType,deductibleUnitCost,estimated:false}]};
  }
  if (receipts.length && receipts.every(row => row.quantity > 0) &&
    receipts.reduce((sum, row) => sum + row.quantity, 0) === Number(item.quantity)) {
    result.costLayers = receipts.flatMap(row => row.costLayers || ({
      quantity: row.quantity, unitCost: row.purchaseCost, invoiceType: row.invoiceType, ...(row.deductibleUnitCost == null ? {} : { deductibleUnitCost: row.deductibleUnitCost }), estimated: Boolean(row.costEstimated)
    }));
  }
  return result;
}
async function transferReceipt(inbound, item, transaction) {
  const transfer = await M.Transfer.findOne({ where: { transfer_no: inbound.source_no }, transaction });
  if (!transfer) return consensus(item.product_id, [], 'transfer_missing');
  const items = await M.TransferItem.findAll({ where: { transfer_id: transfer.transfer_id, product_id: item.product_id }, transaction });
  const facts = [];
  const layers = [];
  for (const row of items) {
    const receipt = await referenceReceipt(`transfer_item:${row.item_id}`, item.product_id, transaction);
    facts.push({ invoiceType: receipt.invoiceType, deductibleUnitCost: receipt.deductibleUnitCost, purchaseCost: receipt.unitCost, costEstimated: receipt.costEstimated, status: receipt.invoiceType ? 'confirmed' : 'pending', basisId: receipt.basisIds[0] });
    const quantity = Number(row.quantity);
    if (quantity > 0) {
      if (receipt.costLayers?.reduce((sum, layer) => sum + layer.quantity, 0) === quantity) layers.push(...receipt.costLayers);
      else layers.push({ quantity, unitCost: receipt.unitCost, invoiceType: receipt.invoiceType, ...(receipt.deductibleUnitCost == null ? {} : { deductibleUnitCost: receipt.deductibleUnitCost }), estimated: Boolean(receipt.costEstimated) });
    }
  }
  const result = consensus(item.product_id, facts, `transfer:${transfer.transfer_id}`);
  if (layers.length && layers.reduce((sum,l)=>sum+l.quantity,0)!==Number(item.quantity) &&
      layers.some(l=>l.invoiceType!==layers[0].invoiceType || l.unitCost!==layers[0].unitCost || l.origin!==layers[0].origin))
    return consensus(item.product_id,[],'transfer_batch_ambiguous');
  if (layers.length && layers.reduce((sum, layer) => sum + layer.quantity, 0) === Number(item.quantity)) result.costLayers = layers;
  return result;
}
module.exports = { consensus, inventoryReceipt, referenceReceipt, save, saveInventory, returnReceipt, transferReceipt };
