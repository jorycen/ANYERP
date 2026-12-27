// A split reprices exactly one physical unit. Stock quantity does not change.
// Keep the old foundation immutable for order and movement references.
const { Op } = require('sequelize');
const M = require('../../models');
const F = require('./foundation');
const { remainingLayers, combineUnitCost } = require('./foundationCostLayers');
const { recordBusinessAction } = require('../../utils/businessActionLog');
const { FIELDS } = require('../../utils/inventoryQuantities');
const fail = message => { throw Object.assign(new Error(message), {status:409}); };

async function lockBalance(productId, storeId, field, locationId, transaction) {
  if (!FIELDS.includes(field) || ['display_qty','rental_demo_qty','pending_qty'].includes(field)) {
    fail('铺货、租赁样机、占用或未知仓位不能直接拆分或冲销');
  }
  const opts = {transaction,lock:transaction.LOCK.UPDATE};
  const rows = await M.Inventory.findAll({...opts, where:{product_id:productId,store_id:storeId,
    ...(locationId ? {location_id:locationId} : {}), [field]:{[Op.gt]:0}},limit:2});
  if (rows.length !== 1 || !rows[0].location_id) fail('请核实拆分商品所在的唯一库存和库位');
  const row = rows[0], quantity = Number(row[field]);
  const ref = await M.InventoryFoundationRef.findByPk('inventory:' + row.inventory_id + ':' + field,opts);
  const basis = ref?.store_id === storeId && await M.InventoryFoundation.findByPk(ref.basis_id,opts);
  const fact = basis && F.view(basis.toJSON());
  if (!fact || fact.productId !== productId || fact.status === 'conflict' || fact.source?.taxScope ||
      fact.source?.identityConflict) fail('拆分来源批次缺失或冲突，请先核实库存基础资料');
  return {row,ref,fact,productName:basis.product_name,quantity,layers:remainingLayers(fact,quantity)};
}

function splitFirst(layers, before, after, conversionId) {
  const [first,...rest] = layers;
  if (!first || first.estimated || first.reservationItemId || first.unitCost !== before ||
      !(before > 0 && after >= 0 && after < before)) fail('拆分来源批次成本已变化或尚未核实');
  const unit = {...first, quantity:1, unitCost:after, origin:'split:' + conversionId};
  if (after === 0) {
    unit.invoiceType = '收据';
    unit.deductibleUnitCost = 0;
  } else if (first.invoiceType === '混合票税') {
    // The removed component does not prove the deductible portion of the residual.
    unit.invoiceType = null;
    delete unit.deductibleUnitCost;
  } else if (first.deductibleUnitCost != null) {
    unit.deductibleUnitCost = first.invoiceType === '专票13%' ? after : 0;
  }
  if (first.quantity > 1) rest.unshift({...first,quantity:first.quantity - 1});
  return [unit,...rest];
}

function restoreSource(layers, original, after, conversionId) {
  const matched = layers.filter(l => l.origin === 'split:' + conversionId);
  if (matched.length !== 1 || matched[0].quantity !== 1 || matched[0].unitCost !== after ||
      matched[0].reservationItemId || !original || original.quantity !== 1 || !(original.unitCost > after)) {
    fail('拆分余件已流转、被占用或原始成本层不完整，不能自动冲销');
  }
  return layers.map(l => l === matched[0] ? {...original} : l);
}

function removeOutputs(layers, item, conversionId) {
  let remaining = Number(item.quantity);
  const result = [];
  for (const l of layers) {
    if (remaining && l.origin === 'split-output:' + conversionId && !l.reservationItemId &&
        l.unitCost === Number(item.unit_cost) && !l.estimated) {
      const take = Math.min(l.quantity,remaining);
      remaining -= take;
      if (take < l.quantity) result.push({...l,quantity:l.quantity-take});
    } else result.push(l);
  }
  if (remaining) fail('原拆出批次已变化或无法定位，请核实后再冲销');
  return result;
}

async function saveBalance(balance, layers, conversionId, action, user, transaction) {
  const {fact,row,ref,quantity} = balance;
  if (layers.reduce((n,l) => n+l.quantity,0) !== quantity) fail('拆分前后库存数量不一致');
  const identity = 'split:' + conversionId + ':' + action;
  const basisId = F.id(identity);
  const invoice = layers[0]?.invoiceType && layers.every(l => l.invoiceType === layers[0].invoiceType &&
    l.deductibleUnitCost === layers[0].deductibleUnitCost) ? layers[0].invoiceType : null;
  await M.InventoryFoundation.create({
    basis_id:basisId, identity_key:identity, product_id:fact.productId, product_name:balance.productName,
    entity_type:'import_inventory', batch_no:identity, purchase_cost:combineUnitCost(layers),
    cost_mode:fact.costMode, invoice_type:invoice, status:invoice ? 'confirmed':'pending',
    source_data:{source:action,conversionId,inventoryId:row.inventory_id,previousBasisId:fact.basisId,
      costEstimated:layers.some(l=>l.estimated),quantity,costLayers:layers,
      deductibleUnitCost:invoice ? layers[0].deductibleUnitCost : undefined},
    reason:invoice ? '按原拆分单调整单件成本' : '按原拆分单分层核实票税',revision:1,updated_by:'system'
  },{transaction});
  await ref.update({basis_id:basisId},{transaction});
  await recordBusinessAction({businessType:'inventory_foundation',businessId:basisId,action,user,
    detail:{conversionId,previousBasisId:fact.basisId,basisId,inventoryId:row.inventory_id},transaction});
}
function serialChange(basis, change, cost) {
  const fact = F.view(basis), source = fact.source || {};
  if (source.identityConflict || source.taxScope || fact.status === 'conflict' || fact.costEstimated ||
      cost == null) fail('拆分来源SN的档案或成本待核实');
  const history = [...(source.splitHistory || [])];
  let status = basis.status, invoice = basis.invoice_type, reason = basis.reason, tax = source.purchaseBasis;
  if (change.reverse) {
    const previous = history.pop();
    if (!previous || previous.id !== change.conversionId || previous.after !== fact.purchaseCost ||
        previous.before !== cost || previous.revision !== fact.revision) {
      fail('SN拆分后批次、成本或票税状态已变化，请先核实，不能自动冲销');
    }
    ({status,invoice,reason,tax} = previous);
    // Successive splits can be undone in reverse order.
    if (history.length) history[history.length-1] = {...history[history.length-1],revision:fact.revision+1};
  } else {
    if (fact.purchaseCost !== change.before || cost >= change.before) fail('SN拆分原值与当前档案不一致');
    history.push({id:change.conversionId,before:change.before,after:cost,revision:fact.revision+1,
      status,invoice,reason,tax});
    if (cost === 0) {
      status='confirmed'; invoice='收据'; reason='拆分成本守恒，余件成本为零';
      tax={source:'split:' + change.conversionId,invoiceType:invoice,deductibleUnitCost:0,status};
    } else if (invoice === '混合票税') {
      status='pending'; invoice=null; reason='拆分后可抵减的组件金额待核实'; tax=null;
    } else if (tax?.deductibleUnitCost != null || tax?.receipt?.deductibleUnitCost != null) {
      tax={...tax,deductibleUnitCost:invoice === '专票13%' ? cost : 0};
    }
  }
  return {purchase_cost:cost,invoice_type:invoice,status,reason,
    source_data:{...source,splitHistory:history,purchaseBasis:tax}};
}
module.exports = {lockBalance,splitFirst,restoreSource,removeOutputs,saveBalance,serialChange};
