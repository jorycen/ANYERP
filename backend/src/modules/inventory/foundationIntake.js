// Source writes feed the canonical foundation. Readers never perform migration
// or mutate it. Quantity changes do not replace confirmed tax attributes.
const { costAmount, confirmedZeroSnIds } = require('../../utils/costKnowledge');

function movementInvoiceType(receipt, normalize) {
  return receipt?.invoiceType === '混合票税' && receipt.deductibleUnitCost != null
    ? receipt.invoiceType : normalize(receipt?.invoiceType);
}
function normalizeReceipt(receipt, productId) {
  if (String(receipt?.productId || '') !== String(productId)) return null;
  if (receipt.zeroCostConfirmed !== true || receipt.costEstimated || costAmount(receipt.unitCost) !== 0) return receipt;
  return {
    ...receipt, unitCost: 0, originalInvoiceType: receipt.originalInvoiceType ?? receipt.invoiceType,
    invoiceType: '收据', deductibleUnitCost: 0
  };
}
let ready=false;
const enable=()=>{ready=true;};
async function captureSn(value,options={}){
  if (!ready || options.deferFoundationToReentry) return;
  const M=require('../../models'),F=require('./foundation'),V=require('../sales/purchaseVat'),sn=value.toJSON?value.toJSON():value;
  if(!['in_stock','reserved','occupied'].includes(sn.status)||Number(sn.is_deleted))return;
  const previous=options.previousSn||(value.isNewRecord===false?value._previousDataValues:null);
  if(!options.transaction)return M.sequelize.transaction(transaction=>captureSn(sn,{...options,previousSn:previous,transaction}));
  const transaction=options.transaction,cycles=await M.SnLog.findAll({where:{sn_id:sn.sn_id,action:'stock_cycle_reentry'},raw:true,transaction}),key=F.snKey(sn.sn_id,cycles),basisId=F.id(key);
  let basis=await M.InventoryFoundation.findByPk(basisId,{transaction,lock:transaction.LOCK.UPDATE});
  const newlyCreated=!basis;
  if (options.splitSource && (!basis || basis.product_id !== sn.product_id)) {
    throw Object.assign(new Error('拆分来源SN当前周期缺少采购成本档案，请先核实'),{status:409});
  }
  const sourceType = String(sn.source_type || '').toUpperCase();
  let receipt = normalizeReceipt(options.foundationReceipt, sn.product_id);
  const zeroConfirmed = costAmount(sn.inbound_price) === 0 && (
    (receipt?.zeroCostConfirmed === true && !receipt.costEstimated && costAmount(receipt.unitCost) === 0)
    || (!receipt && (await confirmedZeroSnIds([sn], transaction)).has(String(sn.sn_id)))
  );
  if (zeroConfirmed && !receipt) {
    receipt = normalizeReceipt({
      productId: sn.product_id, unitCost: 0, zeroCostConfirmed: true, source: sourceType || 'confirmed_zero_cost_sn'
    }, sn.product_id);
  }
  if(!basis){const product=await M.Product.findByPk(sn.product_id,{raw:true,transaction});
    const line={productId:sn.product_id,snCode:sn.sn_code,productName:product?.name||'',quantity:1,purchasePrice:F.money(sn.inbound_price)};
    const intake = receipt || (sourceType === 'SALES_COMPONENT_RECOVERY'
      ? require('./conversionTax').splitReceipt(sn.product_id, F.money(sn.inbound_price), 'sales_component_recovery') : null);
    const docs=intake?.productId===sn.product_id
      ? [{purchaseTaxBasis:{status:movementInvoiceType(intake, V.normalizeInvoiceType)?'confirmed':'pending',invoiceType:movementInvoiceType(intake, V.normalizeInvoiceType),source:intake.source||'purchase_receipt',reason:intake.reason,receipt:intake}}]
      : await V.resolveDocumentTaxBasis({store_id:sn.store_id},[line],transaction),tax=docs[0].purchaseTaxBasis;
    basis=await M.InventoryFoundation.create({basis_id:basisId,identity_key:key,product_id:sn.product_id,product_name:product?.name||'',entity_type:'sn_cycle',sn_code:sn.sn_code,batch_no:sn.batch_no,
      purchase_cost:Number(sn.inbound_price)>0||zeroConfirmed?F.money(sn.inbound_price):null,
      // The SN's intake snapshot is authoritative when present. The product
      // master is only a default for legacy/non-purchase intake and must not
      // overwrite a purchase request's selected cost mode.
      cost_mode:sn.gross_profit_use_standard_price === 1
        ? 'COMPANY_PRICE'
        : sn.gross_profit_use_standard_price === 0
          ? 'PURCHASE_PRICE'
          : product?.gross_profit_cost_mode||null,
      invoice_type:tax.status==='confirmed'?tax.invoiceType:null,status:tax.status==='confirmed'?'confirmed':'pending',
      source_data:{source:'sn_intake',purchaseBasis:tax},reason:tax.reason||'',revision:1,updated_by:'system'}, {transaction});
  }
  if (options.confirmedFoundationId) {
    if (options.confirmedFoundationId!==basisId || newlyCreated || F.money(basis.purchase_cost)!==F.money(sn.inbound_price))
      throw Object.assign(Error('SN 成本确认时库存周期发生变化，请刷新'),{status:409});
    return;
  }
  if(!newlyCreated&&previous&&previous.status!=='out_stock'&&basis.product_id===sn.product_id){
    const patch={};
    if (zeroConfirmed && basis.purchase_cost == null) patch.purchase_cost = 0;
    if(String(previous.inbound_price)!==String(sn.inbound_price))patch.purchase_cost=Number(sn.inbound_price)>0||zeroConfirmed?F.money(sn.inbound_price):null;
    if (options.splitSource) Object.assign(patch,require('./splitValuation').serialChange(
      basis.toJSON(),options.splitSource,costAmount(sn.inbound_price)));
    // The intake snapshot is a business fact. Existing foundations must also
    // follow an explicit SN pricing-mode change, while preserving a deliberate
    // manual override made through SN cost-mode maintenance.
    const sourceData=typeof basis.source_data==='string' ? (()=>{try{return JSON.parse(basis.source_data)||{};}catch(_){return {};}})() : (basis.source_data||{});
    const explicitMode=sn.gross_profit_use_standard_price===1?'COMPANY_PRICE':sn.gross_profit_use_standard_price===0?'PURCHASE_PRICE':null;
    if(explicitMode && !sourceData.pricingModeOverride && basis.cost_mode!==explicitMode) patch.cost_mode=explicitMode;
    if(Object.keys(patch).length){const before=basis.toJSON();await basis.update({...patch,revision:Number(basis.revision)+1,updated_by:'system',update_time:new Date()},{transaction});
      await require('../../utils/businessActionLog').recordBusinessAction({businessType:'inventory_foundation',businessId:basisId,action:'sync_inventory_fact',user:{name:'system'},comment:'原库存业务确认的同周期基础信息变更',detail:{before,after:basis.toJSON(),snId:sn.sn_id},transaction});}
  }
  const receiptTax=receipt?.productId===sn.product_id ? movementInvoiceType(receipt, V.normalizeInvoiceType) : null;
  if (!newlyCreated && basis.status==='pending' && !basis.invoice_type && receiptTax) {
    await F.confirmTaxEvidence(basis,{version:V.VERSION,status:'confirmed',invoiceType:receiptTax,source:'explicit_stock_movement',receipt},
      {name:'system'},'原业务流转补齐明确票税依据',transaction);
  }
  await F.clearScopedTax(basis,transaction);
  const ref=await M.InventoryFoundationRef.findByPk('sn_current:'+sn.sn_id,{transaction,lock:transaction.LOCK.UPDATE});
  if(ref)await ref.update({basis_id:basisId,store_id:sn.store_id},{transaction});
  else await M.InventoryFoundationRef.create({reference_key:'sn_current:'+sn.sn_id,basis_id:basisId,store_id:sn.store_id},{transaction});
}
async function captureInventory(value,options={}){
  if(!ready)return;const M=require('../../models'),F=require('./foundation'),inv=value.toJSON?value.toJSON():value;
  // Use the pre-write balance frozen in hook options. A materialized post-save
  // instance must not turn the received quantity into unknown opening stock.
  const previous=options.foundationNewInventory ? null : options.previousInventory||(value.isNewRecord===false?value._previousDataValues:null);
  if(!options.transaction)return M.sequelize.transaction(transaction=>captureInventory(inv,{...options,previousInventory:previous,transaction}));
  const transaction=options.transaction,product=await M.Product.findByPk(inv.product_id,{raw:true,transaction});if(!product||Number(product.need_sn)===1)return;

  const location=inv.location_id?await M.Location.findByPk(inv.location_id,{raw:true,transaction}):null;
  const quantities=require('../../utils/inventoryQuantities').getInventoryQuantitySnapshot(inv,location?.type);
  const oldQuantities=previous?require('../../utils/inventoryQuantities').getInventoryQuantitySnapshot(previous,location?.type):null;
  for(const field of require('../../utils/inventoryQuantities').FIELDS){if(!(Number(quantities[field])>0))continue;
    const referenceKey='inventory:'+inv.inventory_id+':'+field;
    const ref=await M.InventoryFoundationRef.findByPk(referenceKey,{transaction,lock:transaction.LOCK.UPDATE});
    const quantity = Number(quantities[field]);
    const priorQuantity = Number(oldQuantities?.[field] || 0);
    if (ref && oldQuantities && quantity === priorQuantity) continue;
    const oldBasis = ref ? await M.InventoryFoundation.findByPk(ref.basis_id, { transaction, lock: transaction.LOCK.UPDATE }) : null;
    const oldView = oldBasis && String(oldBasis.product_id) === String(inv.product_id)
      ? F.view(oldBasis.toJSON ? oldBasis.toJSON() : oldBasis) : null;
    const trackedDecrease = quantity < priorQuantity && Array.isArray(oldView?.source?.costLayers);
    if (ref && oldQuantities && quantity < priorQuantity && !trackedDecrease) continue;
    const increasing = quantity > priorQuantity && !!oldQuantities;
    const event = Boolean(ref && (increasing || trackedDecrease));
    const key = 'import_inventory:' + inv.inventory_id + ':' + field + (event ? ':event:' + require('node:crypto').randomUUID() : '');
    const basisId = event ? F.id(key) : ref?.basis_id || F.id(key);
    const existing = await M.InventoryFoundation.findByPk(basisId, { transaction, lock: transaction.LOCK.UPDATE });
    const receipt = normalizeReceipt(options.foundationReceipt, inv.product_id);
    const receiptTax = movementInvoiceType(receipt, require('../sales/purchaseVat').normalizeInvoiceType);
    const { changeLayers, combineUnitCost } = require('./foundationCostLayers');
    const trackCost = increasing || trackedDecrease || !!receipt;
    const residual = receipt?.remainingConversionLayers;
    if (residual && (quantity >= priorQuantity || residual.reduce((sum,l)=>sum+l.quantity,0) !== quantity)) {
      throw Object.assign(new Error('拆分冲销后库存层数量不一致'),{status:409});
    }
    const layers = residual || (field === 'pending_qty' && options.remainingPendingLayers && quantity < priorQuantity
      ? options.remainingPendingLayers : trackCost ? changeLayers(oldView, priorQuantity, quantity, receipt && { ...receipt, invoiceType: receiptTax }) : null);
    const invoiceType = layers?.[0]?.invoiceType && layers.every(layer => layer.invoiceType === layers[0].invoiceType && layer.deductibleUnitCost === layers[0].deductibleUnitCost)
      ? layers[0].invoiceType : null;
    const purchaseCost = layers ? combineUnitCost(layers) : null;
    const costEstimated = Boolean(layers?.some(layer => layer.estimated));
    if (!existing) await M.InventoryFoundation.create({
      basis_id: basisId, identity_key: key, product_id: inv.product_id, product_name: product.name,
      entity_type: 'import_inventory', batch_no: key, purchase_cost: purchaseCost,
      cost_mode: receipt?.costMode || oldView?.costMode || product.gross_profit_cost_mode || null,
      invoice_type: invoiceType, status: invoiceType ? 'confirmed' : 'pending',
      reason: invoiceType ? '入库来源票税已传递，存量票种一致' : receipt?.reason || '库存来源的采购票种待确认',
      source_data: { source: 'inventory_intake', inventoryId: inv.inventory_id, previousBasisId: ref?.basis_id || null,
        purchaseReceipt: receipt, costEstimated, deductibleUnitCost: invoiceType ? layers[0].deductibleUnitCost : undefined, ...(layers ? { costLayers: layers, priorQuantity, quantity } : {}) },
      revision: 1, updated_by: 'system'
    }, { transaction });
    if(ref&&ref.basis_id!==basisId)await ref.update({basis_id:basisId,store_id:inv.store_id},{transaction});
    else await F.bind(referenceKey,basisId,inv.store_id,transaction);
  }
}
function install(M){
  M.Inventory.addHook('beforeSave','inventoryFoundationBeforeSave', (row,opts)=>{
    opts.foundationNewInventory=row.isNewRecord;
    if (!row.isNewRecord && !opts.previousInventory) opts.previousInventory={...row._previousDataValues};
  });
  async function prepareWithdrawal(row,previous,options) {
    if (!ready || !previous || !options.transaction) return;
    const avg = require('./movingAverage');
    if (!avg.fields.some(f=>Number(row[f])<Number(previous[f]))) return;
    const product = await M.Product.findByPk(row.product_id,{transaction:options.transaction,raw:true});
    if (avg.physical(product)) await avg.rebalance(row,options.transaction);
  }
  M.Inventory.addHook('beforeSave','averageBeforeWithdrawal',(row,opts)=>
    prepareWithdrawal(row,opts.previousInventory,opts));
  M.Inventory.addHook('beforeBulkCreate','inventoryFoundationNewBatch', (rows,opts)=>{opts.foundationNewInventory=true;});
  const attach=(model,capture)=>{
    model.addHook('afterSave','inventoryFoundation',capture);
    model.addHook('afterBulkCreate','inventoryFoundation',async(rows,opts)=>{for(const row of rows)await capture(row,opts);});
    model.addHook('beforeBulkUpdate','inventoryFoundationBefore',async opts=>{
      if(!ready||opts.individualHooks)return;
      opts.foundationBefore=await model.findAll({where:opts.where,raw:true,transaction:opts.transaction});
      if(model===M.Inventory && opts.transaction) {
        const avg = require('./movingAverage');
        if (avg.fields.some(f=>Object.hasOwn(opts.attributes||{},f))) {
          for (const row of opts.foundationBefore) {
            const product = await M.Product.findByPk(row.product_id,{transaction:opts.transaction,raw:true});
            if (avg.physical(product)) await avg.rebalance(row,opts.transaction);
          }
        }
      }
    });
    model.addHook('afterBulkUpdate','inventoryFoundation',async opts=>{if(!ready||opts.individualHooks)return;const where = model===M.Inventory && opts.foundationBefore ?
        {inventory_id:opts.foundationBefore.map(r=>r.inventory_id)} : opts.where;
      const rows=await model.findAll({where,transaction:opts.transaction});for(const row of rows)await capture(row,{...opts,
      previousInventory:model===M.Inventory?opts.foundationBefore?.find(x=>x.inventory_id===row.inventory_id):null,
      previousSn:model===M.ProductSn?opts.foundationBefore?.find(x=>x.sn_id===row.sn_id):null});});
  };
  // Apply the same valuation to ORM single, bulk and transfer receipts. The base
  // capture records the source first, so no sales preview has to write inventory.
  async function receive(row, options) {
    if (!ready) return;
    const inv = row.toJSON ? row.toJSON() : row;
    if (!options.transaction) return M.sequelize.transaction(transaction => receive(row,{...options,transaction}));
    await captureInventory(row,options);
    const avg = require('./movingAverage');
    const old = options.foundationNewInventory ? {} : options.previousInventory || row._previousDataValues || {};
    if (!avg.fields.some(f => Number(inv[f] || 0) > Number(old[f] || 0))) return;
    const product = await M.Product.findByPk(inv.product_id,{transaction:options.transaction,raw:true});
    if (avg.physical(product)) await avg.rebalance(inv,options.transaction);
  }
  attach(M.ProductSn,captureSn);attach(M.Inventory,receive);
  const cycle=async(log,opts)=>{if(!ready||log.action!=='stock_cycle_reentry')return;const sn=await M.ProductSn.findByPk(log.sn_id,{transaction:opts.transaction});if(sn)await captureSn(sn,opts);};
  M.SnLog.addHook('afterCreate','inventoryFoundationCycle',cycle);
  M.SnLog.addHook('afterBulkCreate','inventoryFoundationCycle',async(logs,opts)=>{if(opts.individualHooks)return;for(const log of logs)await cycle(log,opts);});
}
module.exports={isEnabled:()=>ready,enable,install,captureSn,captureInventory};
