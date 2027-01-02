// 铺货归档只负责发起采购和管理锁。采购审批、应付和库存转换仍归原采购流程。
const M = require('../../models');
const { generateUUID, generateRequestNo } = require('../../utils');
const { recordBusinessAction } = require('../../utils/businessActionLog');
const { Op } = require('sequelize');
const WAIT = '待采购确认';
const HOLD = 'display_hold';
const locked = transaction => ({transaction, lock:transaction.LOCK.UPDATE});
const fail = message => { throw Object.assign(new Error(message), {status:409}); };
const info = request => typeof request.display_sale === 'string' ? JSON.parse(request.display_sale) : request.display_sale;

async function submit(order, link, transaction) {
  const line = link.lines[link.index], user = link.applicant;
  const requestId = generateUUID(), requestNo = generateRequestNo(), now = new Date();
  const target = await M.Location.findOne({where:{store_id:order.store_id,type:'normal_qty',status:1},
    order:[['location_id','ASC']],transaction});
  if (!target) fail('本店没有可用销售仓，请先维护库位');
  const store = await M.Store.findOne({where:{store_id:order.store_id,status:1,is_deleted:0},transaction});
  if (!store?.distributor_id) fail('请核对采购门店和经销商');
  const reason = '铺货转采购 · ' + order.order_no + ' · SN ' + line.snCode;
  await M.PurchaseRequest.create({
    request_id:requestId, request_no:requestNo, store_id:order.store_id, distributor_id:store.distributor_id,
    display_sale:link, reason, status:'pending', payment_method:'COMPANY_CREDIT', invoice_type:null,
    purchase_basis_version:require('./purchaseBasis').options.version,
    total_amount:0, actual_total:0, freight_amount:0, rebate_deduction:0,
    apply_user:user.name, applicant_staff_id:user.staffId, operator_staff_id:user.staffId,
    operator_name:user.name, create_user:user.name, create_staff_id:user.staffId,
    submit_user:user.name, submit_time:now, create_time:now, update_time:now
  },{transaction});
  await M.PurchaseRequestItem.create({
    request_id:requestId, product_id:line.productId, product_name:line.name, pn_code:line.pn,
    source_sn_id:line.snId, target_location_id:target.location_id, quantity:1, gross_profit_cost_mode:line.mode,
    unit_price:null, subtotal:null, rebate_deduction:0,
    store_allocations:JSON.stringify([{storeId:order.store_id,quantity:1,
      locationAllocations:[{locationId:target.location_id,locationName:target.name,quantity:1}]}])
  },{transaction});
  await recordBusinessAction({businessType:'purchase_request',businessId:requestId,businessNo:requestNo,
    action:'submitted',toStatus:'pending',user,comment:reason,detail:{orderId:order.order_id,externalStock:await require('./externalStock').snapshot(requestId,transaction)},transaction});
  await recordBusinessAction({businessType:'sales_order',businessId:order.order_id,businessNo:order.order_no,
    action:'display_purchase_submitted',toStatus:WAIT,user,comment:requestNo,detail:{requestId,sn:line.snCode},transaction});
  return requestNo;
}

async function start(order,user,transaction) {
  if (order.order_status !== '未归档' || Number(order.inventory_reserved)) return null;
  const items = await M.OrderItem.findAll({where:{order_id:order.order_id},order:[['item_id','ASC']],transaction});
  const codes = items.map(i=>i.sn_code?.trim()).filter(Boolean);
  if (!codes.length) return null;
  const sns = await M.ProductSn.findAll({where:{store_id:order.store_id,is_deleted:0,sn_code:{[Op.in]:codes},
    status:{[Op.in]:['in_stock',HOLD]}},order:[['sn_id','ASC']],...locked(transaction)});
  if (!sns.some(sn=>sn.inventory_type==='display_qty')) return null;
  const lines = [], holds = [];
  for (const item of items.filter(i=>i.sn_code?.trim())) {
    const matches = sns.filter(sn=>sn.sn_code.toUpperCase()===item.sn_code.trim().toUpperCase()
      && sn.product_id===item.product_id && (!item.sn_id || item.sn_id===sn.sn_id));
    const sn = matches[0];
    if (matches.length!==1 || sn.status!=='in_stock' || holds.includes(sn.sn_id) || Number(item.quantity)!==1 ||
        !['normal_qty','display_qty'].includes(sn.inventory_type) || sn.pn_code!==item.pn_code)
      fail('请核对SN、PN、数量及占用状态：'+item.sn_code);
    if (!item.sn_id) await item.update({sn_id:sn.sn_id},{transaction});
    holds.push(sn.sn_id);
    if (sn.inventory_type!=='display_qty') continue;
    const location = await M.Location.findOne({where:{location_id:sn.location_id,store_id:order.store_id,type:'display_qty',status:1},transaction});
    if (!location) fail('铺货仓库位异常：'+sn.sn_code);
    const duplicate = await M.PurchaseRequestItem.findOne({where:{source_sn_id:sn.sn_id},
      include:[{model:M.PurchaseRequest,where:{status:{[Op.in]:['draft','pending']}}}],...locked(transaction)});
    if (duplicate) fail('该SN已有未结束采购申请：'+sn.sn_code);
    const product = await M.Product.findByPk(item.product_id,{transaction});
    if (!product || Number(product.purchase_allowed)===0 && product.purchase_allowed!=null) fail('商品已停用采购：'+sn.sn_code);
    if (Number(product?.need_sn)!==1) fail('铺货转采购仅支持SN管理商品');
    lines.push({itemId:String(item.item_id),snId:sn.sn_id,snCode:sn.sn_code,productId:item.product_id,
      pn:item.pn_code,name:item.product_name || product.name,salePrice:item.sale_price,mode:product.gross_profit_cost_mode || 'PURCHASE_PRICE'});
  }
  if (!lines.length) return null;
  if (!user.staffId) fail('缺少归档人员信息');
  await setStatus(holds,'in_stock',HOLD,transaction);
  return submit(order,{orderId:order.order_id,orderNo:order.order_no,index:0,lines,holds,
    applicant:{staffId:user.staffId,name:user.name || String(user.staffId)}},transaction);
}

async function setStatus(ids,from,to,transaction) {
  if (!ids.length) return;
  const [count] = await M.ProductSn.update({status:to},{where:{sn_id:{[Op.in]:ids},status:from,is_deleted:0},transaction});
  if (count!==ids.length) fail('铺货销售SN状态发生变化，请核对库存');
  const rows=await M.ProductSn.findAll({where:{sn_id:{[Op.in]:ids}},attributes:['store_id','product_id'],raw:true,transaction});
  const pairs=new Map(rows.map(sn=>[sn.store_id+':'+sn.product_id,sn]));
  for (const sn of pairs.values()) {
    await require('../inventory/serializedInventoryBalance').syncSerializedInventoryBalance({
      storeId:sn.store_id, productId:sn.product_id,transaction
    });
  }
}

function approvalFields(input) {
  if (!input?.supplierId || typeof input.supplierId!=='string') fail('请选择采购供应商');
  if (!['string','number'].includes(typeof input.unitPrice) || !/^\d{1,10}(\.\d{1,2})?$/.test(String(input.unitPrice)) || !(Number(input.unitPrice)>0))
    fail('采购单价须大于0且最多两位小数');
  return {supplierId:input.supplierId,price:Number(input.unitPrice)};
}

async function prepare(ctx,request,transaction) {
  const link=info(request), line=link.lines[link.index];
  const order=await M.Order.findByPk(link.orderId,locked(transaction));
  if (!order || order.order_status!==WAIT || order.store_id!==request.store_id || Number(order.is_deleted))
    fail('关联销售订单已变化，请刷新核对');
  const item=request.items[0];
  if (request.items.length!==1 || item.source_sn_id!==line.snId || item.product_id!==line.productId)
    fail('铺货采购SN与销售订单不匹配');
  const {supplierId,price}=approvalFields(ctx.request.body.displayPurchase);
  const supplier=await M.Supplier.findOne({where:{supplier_id:supplierId,status:1,is_deleted:0},transaction});
  if (!supplier) fail('请选择有效供应商');
  if (request.payment_method!=='COMPANY_CREDIT' || !['专票13%','收据'].includes(request.invoice_type))
    fail('铺货采购请确认发票类型及公司账期');
  await request.update({supplier_id:supplierId,total_amount:price,actual_total:price},{transaction});
  await item.update({unit_price:price,subtotal:price},{transaction});
  await recordBusinessAction({businessType:'purchase_request',businessId:request.request_id,businessNo:request.request_no,
    action:'display_purchase_priced',user:ctx.state.user,detail:{supplierId,price,sn:line.snCode},transaction});
  return order;
}

async function release(request,user,transaction) {
  const link=info(request);
  const order=await M.Order.findByPk(link.orderId,locked(transaction));
  if (!order || order.order_status!==WAIT) fail('关联销售订单状态已变化');
  await setStatus(link.holds,HOLD,'in_stock',transaction);
  await order.update({order_status:'未归档',update_time:new Date()},{transaction});
  await recordBusinessAction({businessType:'sales_order',businessId:order.order_id,businessNo:order.order_no,
    action:'display_purchase_rejected',fromStatus:WAIT,toStatus:'未归档',user,comment:request.request_no,transaction});
}

// 手工转自有不经过销售归档。只更新本次 SN 周期且有审批明细的档案，票据冲突交由人工核对。
async function confirmDirectReceipt(sn, receipt, user, transaction) {
  const ref = await M.InventoryFoundationRef.findByPk('sn_current:' + sn.sn_id, locked(transaction));
  const basis = ref && await M.InventoryFoundation.findByPk(ref.basis_id, locked(transaction));
  if (!basis || basis.product_id !== receipt.productId || basis.sn_code !== sn.sn_code ||
      basis.purchase_cost == null || Number(basis.purchase_cost) !== receipt.unitCost) {
    fail('特殊仓转采购的库存周期或采购成本不吻合，请先核对本次 SN 档案');
  }
  const invoiceType = receipt.zeroCostConfirmed ? '收据' : receipt.invoiceType;
  await require('../inventory/foundation').confirmTaxEvidence(basis, {
    status: 'confirmed', invoiceType, source: receipt.source, receipt
  }, user, '特殊仓转自有采购审批 ' + receipt.purchaseNo, transaction);
}

async function bindPurchase(order,item,sn,request,transaction) {
  const F=require('../inventory/foundation');
  const ref=await M.InventoryFoundationRef.findByPk('sn_current:'+sn.sn_id,locked(transaction));
  if (!ref) fail('铺货商品缺少当前SN档案');
  const basis=await M.InventoryFoundation.findByPk(ref.basis_id,locked(transaction));
  if (!basis || basis.product_id!==item.product_id || basis.sn_code!==sn.sn_code ||
      Number(basis.purchase_cost)!==Number(request.actual_total)) fail('请核对铺货商品成本档案');
  const receipt={productId:item.product_id,purchaseId:request.request_id,purchaseNo:request.request_no,
    supplierId:request.supplier_id,unitCost:Number(request.actual_total),invoiceType:request.invoice_type,
    purchaseBasisVersion:request.purchase_basis_version,quoteTaxMode:request.quote_tax_mode,agreedTaxRate:request.agreed_tax_rate};
  await F.confirmTaxEvidence(basis,{status:'confirmed',invoiceType:request.invoice_type,
    source:'special_warehouse_purchase',receipt},{name:'system'},'铺货转采购审批 '+request.request_no,transaction);
  const key='order_item:'+item.item_id;
  const old=await M.InventoryFoundationRef.findByPk(key,locked(transaction));
  if (old && old.basis_id!==basis.basis_id) {
    const prior=await M.InventoryFoundation.findByPk(old.basis_id,locked(transaction));
    if (prior?.status!=='pending' || prior.updated_by!=='system' || prior.entity_type!=='import_sale')
      fail('订单已关联其他成本档案，请核对');
    await old.update({basis_id:basis.basis_id},{transaction});
  } else await F.bind(key,basis.basis_id,order.store_id,transaction);
}

async function complete(request,order,sn,user,transaction) {
  const link=info(request), line=link.lines[link.index];
  if (sn.sn_id!==line.snId || sn.inventory_type!=='normal_qty') fail('铺货商品未正确转入销售仓');
  const item=await M.OrderItem.findOne({where:{order_id:order.order_id,item_id:line.itemId,sn_id:sn.sn_id},...locked(transaction)});
  if (!item) fail('关联销售明细已发生改变');
  await item.update({supplier_id:sn.supplier_id,supplier_name:sn.supplier_name,original_inventory_cost:sn.inbound_price},{transaction});
  await bindPurchase(order,item,sn,request,transaction);
  if (link.index+1<link.lines.length) {
    await setStatus([sn.sn_id],'in_stock',HOLD,transaction);
    await submit(order,{...link,index:link.index+1},transaction);
    return WAIT;
  }
  await setStatus(link.holds.filter(id=>id!==sn.sn_id),HOLD,'in_stock',transaction);
  return require('../sales/controller').resumeDisplaySale(order,user,transaction);
}

module.exports={WAIT,HOLD,info,start,prepare,release,complete,approvalFields,setStatus,confirmDirectReceipt};
