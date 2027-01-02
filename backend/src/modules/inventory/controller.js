const { scopeRoles } = require('../../utils/roleScope');
const { assertPurchasableService } = require('../../utils/inspectionRepair');
const { findInboundSnByIdentity } = require('../../utils/snIdentity');
const { recordDatabaseStage } = require('../../utils/databaseTiming');
const { requireInboundPn } = require('../../utils/inboundPn');
const productSearch = require('../../utils/productSearch');
const receiptProgress = require('./receiptProgress');
const {supplierReturnEligibility}=require('./supplierReturnEligibility');
const { assertSnEligible, assertPurchaseReentrySource, isSpecialWarehouse, isReusableInboundSnStatus, recordSnReentry } = require('../../utils/snEligibility');
const { normalizeSnCode } = require('../../utils/snCode');
/**
 * 库房管理控制器
 * 优化版：非SN商品直接操作聚合库存，SN商品同时维护SN记录和聚合库存
 */
const fs = require('fs');
const path = require('path');
const {
  sequelize, Region, ProductSn, Product, ProductPn, ProductPrice, ProductPriceChangeLog, ProductCategory,
  SnDistributorPrice, SnDistributorPriceChangeLog, ResourceCategory,
  ProductBarcode, Store, Location, InventoryWarning, Inbound, InboundItem, InboundItemSn,
  ReturnStock, ReturnStockItem, PurchaseRequest, PurchaseRequestItem, PurchaseAdjustment, Payable, Supplier, Inventory,
  Distributor,
  SalesReturnRequest, SalesReturnRequestItem,
  SnLog, Order, OrderItem, Transfer, TransferItem, InventoryConversion,
  InventoryConversionItem
} = require('../../models');
const { Op, Sequelize } = require('sequelize');
const { generateInboundNo, generateOutboundNo, generateTransferNo, generateUUID, generateBatchNo, paginate, formatPaginatedResult, buildPendingFirstOrder } = require('../../utils');
const { getUserRoles } = require('../../middleware/permission');
const { initializeSnResourceRightsFromInbound, summariesForSns } = require('./resourceRights');
const { ensureStandardLocationsForStores } = require('../../utils/standardLocations');
const { resolveInventoryWriteLocation } = require('../../utils/inventoryLocation');
const { sendExcel } = require('../../utils/excelExport');
const { issueDownloadTicket } = require('../../utils/downloadTicket');
const { recordBusinessAction, listBusinessActions } = require('../../utils/businessActionLog');
const rentalTransfer = require('./rentalTransfer');
const { assertTransferStoreScope, isTransferScope, transferRegionKeys } = require('../../utils/transferScope');
const { canViewSnTraceReference, isDealerTraceAccount } = require('../../utils/snTracePermission');
const { resolveAllReadableStoreIds } = require('../../utils/storePermissions');
const { accessibleDistributorIds, canAccessDistributor } = require('../../utils/distributorScope');
const { assertSingleSnProductPn } = require('../../utils/productPn');
const { ensureProductPnMaster } = require('../../utils/productPnMaster');
const { syncFreightRecord, setFreightRecordStatus } = require('../finance/freightService');
const { createPurchaseReimbursementAfterInbound } = require('../finance/expenseService');
const { createSalesReturnGrossProfitLedger } = require('../sales/grossProfit');
const { createProductSettlementReturnAdjustment } = require('../report/productSettlement');
const { createSalesReturnSettlement } = require('../sales/salesReturnSettlement');
const { releaseDepositRedemptionForOrder } = require('../sales/controller');
const { assertActiveProducts } = require('../../utils/activeProduct');
const { syncSerializedInventoryBalance } = require('./serializedInventoryBalance');
const { createPurchaseReturnReentry } = require('../purchase/purchaseReturnReentry');
const { buildReturnAdjustmentItems, reduceInventoryCostForPurchaseReturn } = require('../purchase/purchaseReturnAccounting');
const { advance: advanceApproval } = require('../approval/businessRuntime');
const {
  VENDORS: SUPPLIER_INVENTORY_VENDORS,
  parseSupplierWorkbook,
  replaceSupplierInventory,
  inventoryByProduct
} = require('./supplierInventory');

const TRANSFER_SHIPPING_PHOTO_DIR = path.resolve(__dirname, '../../../uploads/transfer-shipping-photos');
const TRANSFER_SHIPPING_PHOTO_ROUTE = '/api/v1/inventory/transfer/shipping-photos';
const TRANSFER_PHOTO_EXTENSIONS = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp'
};

function parseArrayBodyValue(value) {
  if (Array.isArray(value)) return value;
  if (typeof value !== 'string' || !value.trim()) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

async function persistTransferShippingPhotos(ctx, transferId) {
  const references = parseArrayBodyValue(ctx.request.body?.shippingPhotos)
    .map(value => String(value || '').trim())
    .filter(Boolean)
    .slice(0, 9);
  const files = Array.isArray(ctx.files) ? ctx.files : [];
  if (references.length + files.length > 9) {
    ctx.throw(400, '最多上传9张出库凭证照片');
  }

  const storedPaths = [];
  const photos = [...references];
  try {
    if (files.length) await fs.promises.mkdir(TRANSFER_SHIPPING_PHOTO_DIR, { recursive: true });
    for (const file of files) {
      const extension = TRANSFER_PHOTO_EXTENSIONS[String(file.mimetype || '').toLowerCase()];
      if (!extension) ctx.throw(400, '出库凭证仅支持 JPG、PNG、WEBP 图片');
      if (!file.buffer?.length) ctx.throw(400, '出库凭证照片内容为空');

      const photoId = generateUUID();
      const filePath = path.join(TRANSFER_SHIPPING_PHOTO_DIR, `${photoId}${extension}`);
      await fs.promises.writeFile(filePath, file.buffer);
      storedPaths.push(filePath);
      photos.push(`${TRANSFER_SHIPPING_PHOTO_ROUTE}/${encodeURIComponent(transferId)}/${photoId}`);
    }
    return { photos: photos.slice(0, 9), storedPaths };
  } catch (error) {
    await Promise.all(storedPaths.map(filePath => fs.promises.unlink(filePath).catch(() => {})));
    throw error;
  }
}

async function getTransferShippingPhoto(ctx) {
  const { transferId, photoId } = ctx.params;
  const transfer = await Transfer.findByPk(transferId, {
    attributes: ['transfer_id', 'from_store_id', 'to_store_id', 'shipping_photos']
  });
  if (!transfer) ctx.throw(404, '调拨单不存在');

  const accessibleStoreIds = ctx.state.user?.accessibleStoreIds || [];
  const canView = accessibleStoreIds.includes('*')
    || [transfer.from_store_id, transfer.to_store_id].some(storeId => accessibleStoreIds.map(String).includes(String(storeId || '')));
  if (!canView) ctx.throw(403, '无权查看该调拨凭证');

  const photos = parseArrayBodyValue(transfer.shipping_photos);
  const photoUrl = photos.find(photo => String(photo || '').endsWith(`/${photoId}`));
  if (!photoUrl || !/^[a-zA-Z0-9-]+$/.test(String(photoId || ''))) ctx.throw(404, '出库凭证不存在');

  const names = await fs.promises.readdir(TRANSFER_SHIPPING_PHOTO_DIR).catch(() => []);
  const fileName = names.find(name => name.startsWith(`${photoId}.`));
  if (!fileName) ctx.throw(404, '出库凭证文件不存在');
  const filePath = path.join(TRANSFER_SHIPPING_PHOTO_DIR, fileName);
  ctx.type = path.extname(fileName);
  ctx.body = fs.createReadStream(filePath);
}

function isTransferInboundRecord(inbound) {
  return String(inbound?.source_type || '').trim().toUpperCase() === 'TRANSFER';
}

async function restoreDepositForCompletedSalesReturn(order, fullyReturned, transaction, release = releaseDepositRedemptionForOrder) {
  if (!fullyReturned) return false;
  await release(order, transaction, '销售退单整单退货，恢复定金');
  return true;
}

function buildNonTransferInboundCondition() {
  return {
    [Op.or]: [
      { source_type: null },
      Sequelize.where(Sequelize.fn('UPPER', Sequelize.col('source_type')), { [Op.ne]: 'TRANSFER' })
    ]
  };
}

function splitCodes(value) {
  return String(value || '')
    .split(/[,，\s]+/)
    .map(code => code.trim())
    .filter(Boolean);
}

function assertStoreVisible(ctx, storeId) {
  const allowed = ctx.state.user.accessibleStoreIds || [];
  if (!allowed.includes('*') && !allowed.map(String).includes(String(storeId || ''))) {
    ctx.throw(403, '无权访问该门店库存数据');
  }
}

async function assertTransferOperationStore(ctx, storeId) {
  const user = ctx.state.user || {};
  if (getUserRoles(user).includes('boss')) return;
  if (isDistributorAccount(user)) {
    return assertTransferStoreScope(ctx, storeId, { ignoreRegion: true });
  }
  assertStoreVisible(ctx, storeId);
  return null;
}

async function assertTransferSnOutbound(sn, toStoreId, transaction, rental = false) {
  const state = await assertSnEligible(sn, { transaction, movement: true });
  rentalTransfer.checkSource(state, rental);
  if (rental || state.location?.type === rentalTransfer.TYPE) {
    await rentalTransfer.requireTarget(toStoreId, transaction);
    return state;
  }
  if (state.restricted && !await Location.findOne({ where: { store_id: toStoreId, status: 1,
    type: { [Op.in]: ['display_qty', 'rental_demo_qty'] } }, transaction })) {
    throw Object.assign(new Error('接收门店没有有效特殊仓，特殊仓SN不能发往其他仓位'), { status: 409 });
  }
  return state;
}

const CLERK_TRANSFER_ROLE_CODES = new Set(['clerk', 'staff']);
const MANAGER_TRANSFER_ROLE_CODES = new Set(['manager', 'store_manager', 'store_admin']);
const STORE_ONLY_ROLE_CODES = new Set([
  ...CLERK_TRANSFER_ROLE_CODES,
  ...MANAGER_TRANSFER_ROLE_CODES
]);
const TRANSFER_REQUEST_STATUSES = new Set(['pending', 'requested', 'applied', 'shipping']);

function getSnStatusLabel(status) {
  const labels = {
    in_stock: '在库',
    display_hold: '待采购确认',
    reserved: '已占用',
    occupied: '已占用',
    sold: '已销售',
    out_stock: '已出库',
    transferring: '调拨中',
    return_pending: '退货待入库',
    returned: '已退库',
    voided: '已作废'
  };
  return labels[String(status || '').trim()] || String(status || '未知');
}

function getSnInventoryStatusFilter(status) {
  const filters = {
    in_stock: ['in_stock'],
    occupied: ['reserved', 'occupied', 'display_hold'],
    sold: ['sold']
  };
  return filters[String(status || '').trim()] || [];
}

const TRANSFER_PARTICIPANT_FIELDS = [
  'apply_user',
  'confirm_user',
  'inbound_confirm_user',
  'shipping_user',
  'receiving_user'
];

function getTransferVisibilityLevel(user) {
  const roles = scopeRoles(getUserRoles(user));
  if (roles.includes('boss')) return 'all';
  if (roles.some(role => !CLERK_TRANSFER_ROLE_CODES.has(role) && !MANAGER_TRANSFER_ROLE_CODES.has(role))) return 'distributor';
  if (roles.some(role => MANAGER_TRANSFER_ROLE_CODES.has(role))) return 'store';
  return 'participant';
}

function isDistributorAccount(user) {
  const roles = scopeRoles(getUserRoles(user));
  return roles.some(role => !STORE_ONLY_ROLE_CODES.has(role));
}

// 跨经销商单据不得仅因员工同名而可见。
function transferReadScope(user, ids) {
  const clauses = buildTransferVisibilityWhere(user, ids, user.distributorId);
  if (getTransferVisibilityLevel(user) === 'participant') {
    const stores = (ids || []).map(String);
    const scope = [{rental_only:0}, {from_store_id:{[Op.in]:stores}}, {to_store_id:{[Op.in]:stores}}];
    if (user.staffId) scope.push({applicant_staff_id:user.staffId});
    clauses.push({[Op.or]:scope});
  }
  return clauses;
}

function rentalActions(data, user, storeIds) {
  if (!rentalTransfer.isRental(data)) return;
  const all = getTransferVisibilityLevel(user) === 'all';
  const allowed = new Set((storeIds || []).map(String));
  data.canShipRental = all || allowed.has(String(data.from_store_id));
  data.canReceiveRental = all || allowed.has(String(data.to_store_id));
}

function buildTransferVisibilityWhere(user, distributorStoreIds = [], distributorId = '') {
  const level = getTransferVisibilityLevel(user);
  if (level === 'all') return [];

  const storeIds = (distributorStoreIds || []).map(String).filter(Boolean);
  const storeScope = storeIds.length > 0
    ? [
        { from_store_id: { [Op.in]: storeIds } },
        { to_store_id: { [Op.in]: storeIds } }
      ]
    : [];
  const participantName = String(user?.name || '').trim();
  const participantScope = participantName
    ? TRANSFER_PARTICIPANT_FIELDS.map(field => ({ [field]: participantName }))
    : [{ transfer_id: { [Op.in]: ['__NO_TRANSFER_PARTICIPANT__'] } }];
  const visibleScope = level === 'participant'
    ? (storeScope.length > 0 ? [...participantScope, ...storeScope] : participantScope)
    : storeScope;
  const conditions = [{
    [Op.or]: visibleScope.length > 0
      ? visibleScope
      : [{ transfer_id: { [Op.in]: ['__NO_TRANSFER_SCOPE__'] } }]
  }];

  return conditions;
}

async function assertTransferScope(ctx, fromStoreId, toStoreId, rental = false) {
  const stores = await Store.findAll({
    where: { store_id: { [Op.in]: [fromStoreId, toStoreId] }, is_deleted: 0, status: 1 },
    attributes: ['store_id', 'distributor_id', 'region_id'],
    include: [{ model: Region, attributes: ['region_id', 'region_code', 'name'] }]
  });
  const fromStore = stores.find(store => String(store.store_id) === String(fromStoreId));
  const toStore = stores.find(store => String(store.store_id) === String(toStoreId));
  if (!fromStore || !toStore) ctx.throw(400, '调拨门店不存在或已停用');
  if (!fromStore.distributor_id || !toStore.distributor_id || (!rental && String(fromStore.distributor_id) !== String(toStore.distributor_id))) {
    ctx.throw(400, '只能在同一经销商内发起调拨');
  }
  const fromRegionKeys = [fromStore.region_id, fromStore.Region?.region_id, fromStore.Region?.region_code, fromStore.Region?.name]
    .filter(Boolean).map(String);
  const toRegionKeys = [toStore.region_id, toStore.Region?.region_id, toStore.Region?.region_code, toStore.Region?.name]
    .filter(Boolean).map(String);
  if (!rental && (!fromRegionKeys.length || !toRegionKeys.some(key => fromRegionKeys.includes(key)))) {
    ctx.throw(400, '商品不能跨区域调拨，请走出库及采购流程');
  }

  // 调拨申请不要求申请人拥有调出门店的普通库存权限，但申请人仍必须属于
  // 调拨门店所属经销商，避免仅凭区域权限跨经销商发起申请。
  const user = ctx.state.user || {};
  const roles = getUserRoles(user);
  let userDistributorId = '';
  let currentStore = null;
  if (Array.isArray(user.accessibleStoreIds) && !user.accessibleStoreIds.includes('*')) {
    const assignedStore = await Store.findOne({
      where: { store_id: { [Op.in]: user.accessibleStoreIds }, is_deleted: 0, status: 1 },
      attributes: ['distributor_id', 'region_id'],
      include: [{ model: Region, attributes: ['region_id', 'region_code', 'name'] }]
    });
    currentStore = currentStore || assignedStore;
    userDistributorId = String(assignedStore?.distributor_id || '');
  }
  if (!userDistributorId) {
    userDistributorId = String(user.distributorId || '');
  }
  if (!roles.includes('boss') && !canAccessDistributor(user, fromStore.distributor_id)) {
    ctx.throw(403, '无权操作该经销商的调拨');
  }
  const userRegionKeys = [...new Set(
    (Array.isArray(user.regionCodes) ? user.regionCodes : [])
      .concat(transferRegionKeys(currentStore))
      .map(String)
      .filter(Boolean)
  )];
  if (!roles.includes('boss') && !userRegionKeys.includes('*') && userRegionKeys.length && !fromRegionKeys.some(key => userRegionKeys.includes(key))) {
    ctx.throw(403, '无权操作该区域的调拨');
  }
  return { distributorId: fromStore.distributor_id, regionId: fromStore.region_id };
}

function assertTransferRequestOpen(ctx, transfer) {
  if (!TRANSFER_REQUEST_STATUSES.has(String(transfer.status || '').toLowerCase())) {
    ctx.throw(400, '当前调拨申请状态不允许此操作');
  }
}

function isTransferApplicant(user, transfer) {
  if (rentalTransfer.isRental(transfer) && transfer.applicant_staff_id) {
    return String(user.staffId || user.staff_id || '') === String(transfer.applicant_staff_id);
  }
  const applicant = String(transfer.apply_user || '').trim();
  const identities = [user.name, user.userName, user.staffId, user.staff_id, user.userId, user.user_id, user.phone]
    .map(value => String(value || '').trim())
    .filter(Boolean);
  return Boolean(applicant && identities.includes(applicant));
}

function assertTransferApplicant(ctx, transfer) {
  if (!isTransferApplicant(ctx.state.user || {}, transfer)) {
    ctx.throw(403, '只有调拨申请发起人可以撤销申请');
  }
}

async function changeTransferRequestStatus(ctx, targetStatus, action, actorCheck) {
  const t = await sequelize.transaction();
  try {
    const user = ctx.state.user || {};
    const transferId = ctx.request.body?.transferId || ctx.request.body?.transfer_id;
    if (!transferId) ctx.throw(400, '调拨单ID不能为空');
    const transfer = await Transfer.findByPk(transferId, {
      transaction: t,
      lock: t.LOCK.UPDATE
    });
    if (!transfer) ctx.throw(404, '调拨单不存在');

    await actorCheck(ctx, transfer);
    assertTransferRequestOpen(ctx, transfer);

    const reason = String(ctx.request.body?.reason || ctx.request.body?.comment || '').trim().slice(0, 1000);
    if (action === 'rejected' && !reason) {
      ctx.throw(400, '拒绝调拨申请时必须填写拒绝原因');
    }
    const fromStatus = transfer.status;
    await transfer.update({ status: targetStatus }, { transaction: t });
    await setFreightRecordStatus('transfer', transfer.transfer_id, 'cancelled', user, t);
    await recordBusinessAction({
      businessType: 'inventory_transfer',
      businessId: transfer.transfer_id,
      businessNo: transfer.transfer_no,
      action,
      fromStatus,
      toStatus: targetStatus,
      user,
      comment: reason,
      transaction: t
    });

    await t.commit();
    ctx.body = { code: 0, data: { transferId: transfer.transfer_id, status: targetStatus }, message: action === 'revoked' ? '调拨申请已撤销' : '调拨申请已拒绝' };
  } catch (err) {
    await t.rollback();
    if (err.status) ctx.throw(err.status, err.message);
    console.error(`${action} transfer error:`, err);
    ctx.throw(500, action === 'revoked' ? '撤销调拨申请失败' : '拒绝调拨申请失败');
  }
}

async function revokeTransfer(ctx) {
  return changeTransferRequestStatus(ctx, 'revoked', 'revoked', assertTransferApplicant);
}

async function rejectTransfer(ctx) {
  return changeTransferRequestStatus(ctx, 'rejected', 'rejected', (requestCtx, transfer) => {
    return assertTransferOperationStore(requestCtx, transfer.from_store_id);
  });
}

function isTransferAwaitingReceipt(status) {
  return ['out_confirmed', 'shipping_out', 'in_transit'].includes(String(status || '').toLowerCase());
}

/**
 * 退回运输中的调拨。
 *
 * 出库确认时，非 SN 商品已经从调出门店扣减 normal_qty，SN 商品已经标记为
 * transferring；退回必须在同一事务中把这两类库存恢复，并取消关联的待入库单。
 */
async function returnTransfer(ctx) {
  const t = await sequelize.transaction();
  try {
    const user = ctx.state.user || {};
    const transferId = ctx.request.body?.transferId || ctx.request.body?.transfer_id;
    const reason = String(ctx.request.body?.reason || ctx.request.body?.comment || '').trim().slice(0, 1000);

    if (!transferId) ctx.throw(400, '调拨单ID不能为空');

    const transfer = await Transfer.findByPk(transferId, {
      include: [{ model: TransferItem }],
      transaction: t,
      lock: t.LOCK.UPDATE
    });
    if (!transfer) ctx.throw(404, '调拨单不存在');

    // 退回权限与收货一致，由调入门店或经销商账号操作。
    await assertTransferOperationStore(ctx, transfer.to_store_id);
    if (!isTransferAwaitingReceipt(transfer.status)) {
      ctx.throw(400, '只有运输中、待收货的调拨单可以退回');
    }

    const transferInbound = await Inbound.findOne({
      where: { source_type: 'TRANSFER', source_no: transfer.transfer_no },
      transaction: t,
      lock: t.LOCK.UPDATE
    });
    if (transferInbound && transferInbound.status !== 'pending') {
      ctx.throw(409, '该调拨已完成入库，无法退回');
    }

    let restoredQuantity = 0;
    let restoredSnQuantity = 0;
    const restoredItems = [];
    const items = visibleTransferItems(transfer.TransferItems || []);

    for (const item of items) {
      const quantity = Math.max(Number(item.quantity || 0), 0);
      if (!quantity) continue;

      if (item.sn_id || item.sn_code) {
        const snWhere = item.sn_id
          ? { sn_id: item.sn_id, product_id: item.product_id, is_deleted: 0 }
          : { sn_code: item.sn_code, product_id: item.product_id, is_deleted: 0 };
        const sn = await ProductSn.findOne({
          where: snWhere,
          transaction: t,
          lock: t.LOCK.UPDATE
        });
        if (!sn) ctx.throw(409, `SN ${item.sn_code || item.sn_id} 不存在，无法恢复库存`);
        if (String(sn.store_id || '') !== String(transfer.from_store_id)) {
          ctx.throw(409, `SN ${sn.sn_code || item.sn_code || item.sn_id} 已不在原调出门店，无法退回`);
        }
        if (sn.status !== 'transferring') {
          ctx.throw(409, `SN ${sn.sn_code || item.sn_code || item.sn_id} 当前不是运输中状态，无法退回`);
        }

        await sn.update({ status: 'in_stock' }, { transaction: t });
        await SnLog.create({
          log_id: generateUUID(),
          sn_id: sn.sn_id,
          sn_code: sn.sn_code,
          product_id: item.product_id,
          store_id: transfer.from_store_id,
          action: 'transfer_return',
          remark: `调拨退回：${transfer.from_store_id} → ${transfer.to_store_id}，单号：${transfer.transfer_no} ${reason || ""}`.trim(),
          create_user: user.name || user.staffId
        }, { transaction: t });
        restoredSnQuantity += 1;
        restoredQuantity += 1;
        restoredItems.push({ productId: item.product_id, snId: sn.sn_id, quantity: 1 });
        continue;
      }

      await updateInventory(item.product_id, transfer.from_store_id, 'normal_qty', quantity, t, '',
        await require('./foundationMovement').referenceReceipt(`transfer_item:${item.item_id}`, item.product_id, t));
      restoredQuantity += quantity;
      restoredItems.push({ productId: item.product_id, quantity });
    }

    if (transferInbound) {
      await transferInbound.update({ status: 'cancelled', update_time: new Date() }, { transaction: t });
    }

    const fromStatus = transfer.status;
    await transfer.update({
      status: 'returned',
      remaining_status: 'returned'
    }, { transaction: t });
    await recordBusinessAction({
      businessType: 'inventory_transfer',
      businessId: transfer.transfer_id,
      businessNo: transfer.transfer_no,
      action: 'returned',
      fromStatus,
      toStatus: 'returned',
      user,
      comment: reason,
      detail: {
        restoredQuantity,
        restoredSnQuantity,
        inboundId: transferInbound?.inbound_id || '',
        items: restoredItems
      },
      transaction: t
    });

    await t.commit();
    ctx.body = {
      code: 0,
      data: { transferId: transfer.transfer_id, status: 'returned', restoredQuantity },
      message: '调拨已退回，库存已恢复'
    };
  } catch (err) {
    await t.rollback();
    if (err.status) ctx.throw(err.status, err.message);
    console.error('return transfer error:', err);
    ctx.throw(500, '调拨退回失败');
  }
}

const RESOURCE_STATUS_LABELS = {
  AVAILABLE: '可用',
  LOCKED: '已锁定',
  USED: '已核销',
  CLAIMED_BACK: '已套回',
  NOT_APPLICABLE: '不适用',
  EXCEPTION: '异常'
};

function calculateStockAgeDays(inboundTime, now = new Date()) {
  if (!inboundTime) return null;
  const start = new Date(inboundTime);
  if (Number.isNaN(start.getTime())) return null;
  return Math.max(0, Math.floor((now.getTime() - start.getTime()) / (24 * 60 * 60 * 1000)));
}

function buildSnListBusinessOrder(db = sequelize) {
  const sortPrioritySql = `CASE
    WHEN \`ProductSn\`.\`status\` = 'in_stock' AND \`ProductSn\`.\`inventory_type\` = 'normal_qty' THEN 10
    WHEN \`ProductSn\`.\`status\` = 'in_stock' AND \`ProductSn\`.\`inventory_type\` = 'display_qty' THEN 20
    WHEN \`ProductSn\`.\`status\` IN ('reserved', 'occupied', 'display_hold')
      OR (\`ProductSn\`.\`status\` = 'in_stock' AND \`ProductSn\`.\`inventory_type\` = 'pending_qty') THEN 30
    WHEN \`ProductSn\`.\`status\` = 'in_stock' AND \`ProductSn\`.\`inventory_type\` = 'demo_qty' THEN 40
    WHEN \`ProductSn\`.\`status\` = 'in_stock' AND \`ProductSn\`.\`inventory_type\` = 'rental_demo_qty' THEN 50
    WHEN \`ProductSn\`.\`status\` = 'in_stock' AND \`ProductSn\`.\`inventory_type\` = 'unsellable_qty' THEN 60
    WHEN \`ProductSn\`.\`status\` = 'sold' THEN 90
    ELSE 99
  END`;
  const currentInventorySql = `(\`ProductSn\`.\`status\` IN ('reserved', 'occupied', 'display_hold')
    OR (\`ProductSn\`.\`status\` = 'in_stock' AND \`ProductSn\`.\`inventory_type\` IN (
      'normal_qty', 'display_qty', 'pending_qty', 'demo_qty', 'rental_demo_qty', 'unsellable_qty'
    )))`;

  return [
    [db.literal(sortPrioritySql), 'ASC'],
    [db.literal(`CASE WHEN ${currentInventorySql} THEN COALESCE(\`ProductSn\`.\`original_inbound_time\`, \`ProductSn\`.\`inbound_time\`) END`), 'ASC'],
    [db.literal(`CASE WHEN NOT (${currentInventorySql}) THEN \`ProductSn\`.\`update_time\` END`), 'DESC'],
    [db.literal('`ProductSn`.`sn_id`'), 'DESC']
  ];
}

function resolveOriginalInboundTime(originalInboundTime, inboundTime) {
  return originalInboundTime || inboundTime || null;
}

function resolveEffectiveSalePrice(unifiedSalePrice, specialPrice) {
  const special = Number(specialPrice || 0);
  return special > 0 ? special : Number(unifiedSalePrice || 0);
}

function canManageDistributorPrice(user, distributorId) {
  const roles = getUserRoles(user);
  if (roles.includes('boss')) return true;
  return roles.includes('admin') && canAccessDistributor(user, distributorId);
}

// 单台采购成本属于敏感经营数据，仅经销商管理、财务和采购岗位可见。
function canViewSnPurchaseCost(user) {
  const roles = getUserRoles(user);
  return roles.some(role => ['boss', 'admin', 'finance', 'purchaser'].includes(role));
}

async function resolveSnPriceScope(ctx, snId, { requireInStock = false } = {}) {
  const sn = await ProductSn.findOne({
    where: { sn_id: snId, is_deleted: 0 },
    attributes: ['sn_id', 'sn_code', 'product_id', 'store_id', 'status', 'remark']
  });
  if (!sn) ctx.throw(404, 'SN不存在');
  if (requireInStock && sn.status !== 'in_stock') ctx.throw(409, '只有当前在库SN可以设置特价');
  if (!sn.store_id) ctx.throw(400, 'SN未绑定当前门店，无法确定经销商价格范围');

  assertStoreVisible(ctx, sn.store_id);
  const store = await Store.findOne({
    where: { store_id: sn.store_id, is_deleted: 0 },
    attributes: ['store_id', 'name', 'distributor_id']
  });
  if (!store) ctx.throw(404, 'SN所在门店不存在');
  if (!store.distributor_id) ctx.throw(400, 'SN所在门店未绑定经销商');
  if (!canManageDistributorPrice(ctx.state.user, store.distributor_id)) {
    ctx.throw(403, '只能维护当前账号所属经销商的SN特价');
  }
  return { sn, store, distributorId: store.distributor_id };
}

const snLocationTypes = new Set(['normal_qty', 'demo_qty', 'display_qty', 'unsellable_qty', 'pending_qty', 'rental_demo_qty']);

function snExportRemark(row, user) {
  const remark = row.remark || '';
  const stores = (user.accessibleStoreIds || []).map(String);
  if (!canManageDistributorPrice(user, row.distributor_id) ||
      !(stores.includes('*') || stores.includes(String(row.store_id)))) return remark;
  const special = row.special_price_id && String(row.special_price_remark || '').trim();
  const bonus = row.bonus_policy_id && String(row.bonus_remark || '').trim();
  const parts = [remark];
  if (special && special === bonus) parts.push('特价/红包原因：' + special);
  else {
    if (special) parts.push('特价原因：' + special);
    if (bonus) parts.push('红包原因：' + bonus);
  }
  return parts.filter(Boolean).join('；');
}

// 列表、总数和导出使用相同的库位、政策有效期和授权范围。
async function getSnInventoryList(ctx) {
  const {
    keyword = '', storeId = '', locationId = '', locationType = '', status = '', resourceType = '', resourceStatus = '',
    bonusOnly = '', specialOnly = '', minAgeDays = '', maxAgeDays = '', productType = '', sortBy = '', page = 1, pageSize = 20
  } = ctx.query;
  const user = ctx.state.user || {};
  const exportMode = Boolean(ctx.state.inventoryExportMode);
  const canViewPurchaseCost = canViewSnPurchaseCost(user);
  const allowedStoreIds = await resolveAllReadableStoreIds(user);

  if (storeId && !allowedStoreIds.includes('*') && !allowedStoreIds.map(String).includes(String(storeId))) {
    ctx.throw(403, '无权访问该门店库存数据');
  }
  if (!storeId && !allowedStoreIds.includes('*') && allowedStoreIds.length === 0) {
    ctx.body = formatPaginatedResult([], { page, pageSize, count: 0 });
    return;
  }

  const where = [
    "sn.STATUS IN ('in_stock', 'reserved', 'occupied', 'display_hold', 'sold')",
    'sn.IS_DELETED = 0',
    'p.IS_DELETED = 0',
    'p.STATUS = 1',
    'st.IS_DELETED = 0'
  ];
  const replacements = {};

  if (storeId) {
    where.push('sn.STORE_ID = :storeId');
    replacements.storeId = storeId;
  } else if (!allowedStoreIds.includes('*')) {
    where.push('sn.STORE_ID IN (:allowedStoreIds)');
    replacements.allowedStoreIds = allowedStoreIds;
  }
  if (locationType) {
    if (!snLocationTypes.has(locationType) || locationId) ctx.throw(400, '请选择库位类型或具体库位');
    where.push('loc.TYPE = :locationType');
    replacements.locationType = locationType;
  }
  if (locationId) {
    where.push('sn.LOCATION_ID = :locationId');
    replacements.locationId = locationId;
  }
  if (status) {
    const statusValues = getSnInventoryStatusFilter(status);
    if (statusValues.length === 0) ctx.throw(400, 'SN状态筛选值无效');
    where.push('sn.STATUS IN (:statusValues)');
    replacements.statusValues = statusValues;
  }
  const snSearch = productSearch.expressions(sequelize, keyword, 'p', storeId ? [storeId] : allowedStoreIds, 'sn');
  const fieldSearch = productSearch.fieldExpressions(sequelize, ctx.query, 'p', storeId ? [storeId] : allowedStoreIds, 'sn');
  if (fieldSearch) where.push(fieldSearch);
  if (productSearch.tokens(keyword).length) where.push(snSearch.where);
  if (resourceType) {
    const statusSql = resourceStatus ? ' AND rr.CURRENT_STATUS = :resourceStatus' : '';
    where.push(`EXISTS (
      SELECT 1 FROM T_INVENTORY_RESOURCE_RIGHT rr
      WHERE rr.SN_ID = sn.SN_ID AND rr.RESOURCE_TYPE = :resourceType${statusSql}
    )`);
    replacements.resourceType = resourceType;
    if (resourceStatus) replacements.resourceStatus = resourceStatus;
  } else if (resourceStatus) {
    where.push(`EXISTS (
      SELECT 1 FROM T_INVENTORY_RESOURCE_RIGHT rr
      WHERE rr.SN_ID = sn.SN_ID AND rr.CURRENT_STATUS = :resourceStatus
    )`);
    replacements.resourceStatus = resourceStatus;
  }
  if (String(specialOnly) === '1') where.push('sp.PRICE_ID IS NOT NULL');
  if (String(bonusOnly) === '1') where.push('bp.POLICY_ID IS NOT NULL');
  else if (String(bonusOnly) === '0') where.push('bp.POLICY_ID IS NULL');
  if (['computer', 'phone', 'tablet', 'desktop', 'accessory', 'option', 'used'].includes(String(productType))) {
    where.push(`${inventoryProductTypeSql()} = :productType`);
    replacements.productType = String(productType);
  }

  const overdueOnly=String(ctx.query.overdueOnly||'')==='1';
  const minAge = overdueOnly?require('../../utils/inventoryAgePolicy').OVERDUE_MIN_DAYS:Number(minAgeDays);
  if ((overdueOnly||minAgeDays !== '') && Number.isFinite(minAge) && minAge >= 0) {
    where.push('COALESCE(sn.ORIGINAL_INBOUND_TIME, sn.INBOUND_TIME) IS NOT NULL AND TIMESTAMPDIFF(DAY, COALESCE(sn.ORIGINAL_INBOUND_TIME, sn.INBOUND_TIME), NOW()) >= :minAgeDays');
    replacements.minAgeDays = Math.floor(minAge);
  }
  const maxAge = Number(maxAgeDays);
  if (maxAgeDays !== '' && Number.isFinite(maxAge) && maxAge >= 0) {
    where.push('COALESCE(sn.ORIGINAL_INBOUND_TIME, sn.INBOUND_TIME) IS NOT NULL AND TIMESTAMPDIFF(DAY, COALESCE(sn.ORIGINAL_INBOUND_TIME, sn.INBOUND_TIME), NOW()) <= :maxAgeDays');
    replacements.maxAgeDays = Math.floor(maxAge);
  }

  const joins = `
    FROM T_PRODUCT_SN sn
    INNER JOIN T_PRODUCT p ON p.PRODUCT_ID = sn.PRODUCT_ID
    INNER JOIN T_STORE st ON st.STORE_ID = sn.STORE_ID
    LEFT JOIN T_LOCATION loc ON loc.LOCATION_ID = sn.LOCATION_ID
    LEFT JOIN T_PRODUCT_PRICE pp ON pp.PRODUCT_ID = sn.PRODUCT_ID AND pp.STATUS = 1
    LEFT JOIN T_SN_DISTRIBUTOR_PRICE sp
      ON sp.SN_ID = sn.SN_ID
     AND sp.DISTRIBUTOR_ID = st.DISTRIBUTOR_ID
     AND sp.STATUS = 1 AND (sp.EFFECTIVE_START IS NULL OR sp.EFFECTIVE_START <= CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', '+08:00')) AND (sp.EFFECTIVE_END IS NULL OR sp.EFFECTIVE_END >= CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', '+08:00'))
    LEFT JOIN T_SN_SALES_BONUS_POLICY bp ON bp.SN_ID=sn.SN_ID AND bp.DISTRIBUTOR_ID=st.DISTRIBUTOR_ID
      AND bp.STATUS=1 AND (bp.EFFECTIVE_START IS NULL OR bp.EFFECTIVE_START <= CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', '+08:00')) AND (bp.EFFECTIVE_END IS NULL OR bp.EFFECTIVE_END >= CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', '+08:00'))
      AND NOT EXISTS (SELECT 1 FROM T_SN_SALES_BONUS_AWARD ba WHERE ba.POLICY_ID=bp.POLICY_ID)`;
  const whereSql = ` WHERE ${where.join(' AND ')}`;
  const countRows = await sequelize.query(
    `SELECT COUNT(*) AS total ${joins}${whereSql}`,
    { replacements, type: Sequelize.QueryTypes.SELECT }
  );
  const count = Number(countRows[0]?.total || 0);
  const currentPage = Math.max(Number(page) || 1, 1);
  const currentPageSize = Math.min(Math.max(Number(pageSize) || 20, 1), 100);
  const offset = (currentPage - 1) * currentPageSize;

  const paginationSql = exportMode ? '' : ' LIMIT :limit OFFSET :offset';
  const rows = await sequelize.query(
    `SELECT
       sn.SN_ID AS sn_id,
       sn.SN_CODE AS sn_code,
       sn.PN_CODE AS pn_code,
       sn.PRODUCT_ID AS product_id,
       sn.STORE_ID AS store_id,
       sn.LOCATION_ID AS location_id,
       sn.STATUS AS status,
       sn.UPDATE_TIME AS status_change_time,
       COALESCE(sn.ORIGINAL_INBOUND_TIME, sn.INBOUND_TIME) AS original_inbound_time,
       sn.INBOUND_TIME AS inbound_time,
       sn.TAX_TYPE AS tax_type,
       sn.SOURCE_TYPE AS source_type,
       sn.REMARK AS remark,
       p.NAME AS product_name,
       p.PRODUCT_CODE AS product_code,
       p.GROSS_PROFIT_COST_MODE AS gross_profit_cost_mode,
       st.NAME AS store_name,
       st.DISTRIBUTOR_ID AS distributor_id,
       COALESCE(loc.NAME, '未指定库位') AS location_name,
       loc.TYPE AS location_type,
       COALESCE(pp.STANDARD_PRICE, 0) AS unified_sale_price,
       COALESCE(pp.RETAIL_PRICE, 0) AS retail_price,
       COALESCE(pp.MIN_SALE_PRICE, 0) AS min_sale_price,
       bp.POLICY_ID AS bonus_policy_id, bp.AMOUNT AS bonus_amount, bp.EFFECTIVE_END AS bonus_end,${exportMode ? ' bp.REMARK AS bonus_remark,' : ''}
       sp.PRICE_ID AS special_price_id,
       sp.SPECIAL_PRICE AS special_price,
       sp.REMARK AS special_price_remark,
       sp.UPDATE_USER AS special_price_update_user,
       sp.UPDATE_TIME AS special_price_update_time${canViewPurchaseCost ? `,
       sn.INBOUND_PRICE AS purchase_cost,
       sn.SUPPLIER_NAME AS purchase_supplier_name` : ''}
     ${joins}${whereSql}
      ORDER BY ${productSearch.tokens(keyword).length ? snSearch.rank + ' ASC, ' + productSearch.stock(sequelize, 'p', storeId ? [storeId] : allowedStoreIds) + ' DESC, ' : ''}${sortBy === 'specialRecent' && String(specialOnly) === '1' ? 'sp.UPDATE_TIME DESC, sn.SN_ID DESC,' : ''}
               (COALESCE(sn.ORIGINAL_INBOUND_TIME, sn.INBOUND_TIME) IS NULL) ASC,
               TIMESTAMPDIFF(SECOND, COALESCE(sn.ORIGINAL_INBOUND_TIME, sn.INBOUND_TIME), NOW()) DESC,
               COALESCE(sn.ORIGINAL_INBOUND_TIME, sn.INBOUND_TIME) ASC,
               sn.SN_ID DESC${paginationSql}`,
    {
      replacements: exportMode ? replacements : { ...replacements, limit: currentPageSize, offset },
      type: Sequelize.QueryTypes.SELECT
    }
  );

  const summaryMap = await summariesForSns(rows);
  const categories = await ResourceCategory.findAll({
    where: { status: 1 },
    attributes: ['category_code', 'name', 'short_name'],
    raw: true
  });
  const categoryNames = new Map(categories.map(row => [row.category_code, row.short_name || row.name]));
  const list = rows.map(row => {
    const summary = summaryMap.get(row.sn_id) || { rights: [] };
    const resourceStatuses = (summary.rights || [])
      .map(right => right.toJSON ? right.toJSON() : right)
      .filter(right => right.current_status && right.current_status !== 'NOT_APPLICABLE')
      .map(right => ({
        resource_type: right.resource_type,
        resource_name: categoryNames.get(right.resource_type) || right.resource_type,
        current_status: right.current_status,
        status_name: RESOURCE_STATUS_LABELS[right.current_status] || right.current_status,
        amount: Number(right.amount || 0)
      }));
    if (String(row.status || '').toLowerCase() === 'in_stock' && summary.cash_rebate) {
      resourceStatuses.push({
        resource_type: 'SALES_CASH_REBATE',
        resource_name: '销售红包',
        current_status: 'AVAILABLE',
        status_name: `售出可套回 ¥${Number(summary.cash_rebate.amount || 0).toFixed(2)}`,
        amount: Number(summary.cash_rebate.amount || 0)
      });
    }
    const unifiedSalePrice = Number(row.unified_sale_price || 0);
    const specialPrice = row.special_price_id ? Number(row.special_price || 0) : null;
    return {
      ...row,
      status_label: getSnStatusLabel(row.status),
      statusText: getSnStatusLabel(row.status),
      unified_sale_price: unifiedSalePrice,
      min_sale_price: Number(row.min_sale_price || 0),
      retail_price: Number(row.retail_price || 0),
      special_price: specialPrice,
      is_special_price: Boolean(row.special_price_id),
      effective_sale_price: resolveEffectiveSalePrice(unifiedSalePrice, specialPrice),
       stock_age_days: calculateStockAgeDays(row.original_inbound_time),
       status_duration_days: calculateStockAgeDays(row.status_change_time),
      resource_statuses: resourceStatuses
    };
  });

  if (exportMode) {
    const data = list.map(row => ({
      SN: row.sn_code || '',
      PN: row.pn_code || '',
      商品名称: row.product_name || '',
      计价方式: row.gross_profit_cost_mode === 'COMPANY_PRICE' ? '按公司定价' : '按采购价',
      所在门店: row.store_name || '',
      库位: row.location_name || '',
      状态: row.status_label || '',
      状态变更时间: row.status_change_time || '',
      ...(canViewPurchaseCost ? {
        采购成本: Number(row.purchase_cost || 0),
        采购供应商: row.purchase_supplier_name || ''
      } : {}),
      资源情况: (row.resource_statuses || []).map(resource => `${resource.resource_name}: ${resource.status_name}`).join('\n'),
      统一售价: Number(row.unified_sale_price || 0),
      SN特价: row.is_special_price ? Number(row.special_price || 0) : '',
      公司销售红包: row.bonus_policy_id && row.bonus_amount != null ? Number(row.bonus_amount) : '',
      当前适用售价: Number(row.effective_sale_price || 0),
      库龄: row.stock_age_days == null ? '' : row.stock_age_days,
      入库时间: row.original_inbound_time || row.inbound_time || '',
      备注: snExportRemark(row, user)
    }));
    sendExcel(ctx, data, [
      'SN', 'PN', '商品名称', '计价方式', '所在门店', '库位', '状态', '状态变更时间', '资源情况',
      ...(canViewPurchaseCost ? ['采购成本', '采购供应商'] : []),
      '统一售价', 'SN特价', '公司销售红包', '当前适用售价', '库龄', '入库时间', '备注'
    ], `SN库存清单_${new Date().toISOString().slice(0, 10)}.xlsx`, 'SN库存清单', { columnWidths: { 商品名称: 42, 备注: 64 }, autoFilter: true });
    return;
  }

  ctx.body = formatPaginatedResult(list, {
    page: currentPage,
    pageSize: currentPageSize,
    count
  });
}

async function setSnSpecialPrice(ctx) {
  const { snId } = ctx.params;
  const specialPrice = Number(ctx.request.body?.specialPrice);
  const remark = String(ctx.request.body?.remark || '').trim();
  if (!Number.isFinite(specialPrice) || specialPrice <= 0 || specialPrice > 9999999999.99) {
    ctx.throw(400, 'SN特价必须是大于0的有效金额');
  }
  const { sn, distributorId } = await resolveSnPriceScope(ctx, snId, { requireInStock: true });
  const user = ctx.state.user || {};
  let priceId = '';
  let action = 'SET';

  await sequelize.transaction(async transaction => {
    let record = await SnDistributorPrice.findOne({
      where: { sn_id: sn.sn_id, distributor_id: distributorId },
      transaction,
      lock: transaction.LOCK.UPDATE
    });
    const oldPrice = record?.status === 1 ? Number(record.special_price || 0) : null;
    action = record ? (record.status === 1 ? 'UPDATE' : 'SET') : 'SET';
    if (!record) {
      record = await SnDistributorPrice.create({
        price_id: generateUUID(),
        sn_id: sn.sn_id,
        sn_code: sn.sn_code,
        distributor_id: distributorId,
        special_price: specialPrice,
        status: 1,
        remark,
        create_staff_id: user.staffId,
        create_user: user.name,
        update_staff_id: user.staffId,
        update_user: user.name
      }, { transaction });
    } else {
      await record.update({
        sn_code: sn.sn_code,
        special_price: specialPrice,
        status: 1,
        remark,
        update_staff_id: user.staffId,
        update_user: user.name,
        update_time: new Date()
      }, { transaction });
    }
    priceId = record.price_id;
    await SnDistributorPriceChangeLog.create({
      change_id: generateUUID(),
      price_id: record.price_id,
      sn_id: sn.sn_id,
      sn_code: sn.sn_code,
      distributor_id: distributorId,
      action,
      old_price: oldPrice,
      new_price: specialPrice,
      remark,
      operator_staff_id: user.staffId,
      operator_name: user.name
    }, { transaction });
  });

  const productPrice = await ProductPrice.findOne({
    where: { product_id: sn.product_id },
    attributes: ['standard_price', 'retail_price', 'min_sale_price'],
    raw: true
  });
  ctx.body = {
    priceId,
    specialPrice,
    action,
    requiresPriceApproval: Number(productPrice?.min_sale_price || 0) > 0 &&
      specialPrice < Number(productPrice.min_sale_price)
  };
}

async function cancelSnSpecialPrice(ctx) {
  const { snId } = ctx.params;
  const remark = String(ctx.request.body?.remark || '').trim();
  const { sn, distributorId } = await resolveSnPriceScope(ctx, snId);
  const user = ctx.state.user || {};
  let cancelled = false;

  await sequelize.transaction(async transaction => {
    const record = await SnDistributorPrice.findOne({
      where: { sn_id: sn.sn_id, distributor_id: distributorId },
      transaction,
      lock: transaction.LOCK.UPDATE
    });
    if (!record || record.status !== 1) return;
    const oldPrice = Number(record.special_price || 0);
    await record.update({
      status: 0,
      remark: remark || record.remark,
      update_staff_id: user.staffId,
      update_user: user.name,
      update_time: new Date()
    }, { transaction });
    await SnDistributorPriceChangeLog.create({
      change_id: generateUUID(),
      price_id: record.price_id,
      sn_id: sn.sn_id,
      sn_code: sn.sn_code,
      distributor_id: distributorId,
      action: 'CANCEL',
      old_price: oldPrice,
      new_price: null,
      remark,
      operator_staff_id: user.staffId,
      operator_name: user.name
    }, { transaction });
    cancelled = true;
  });

  ctx.body = { cancelled };
}

async function getSnSpecialPriceHistory(ctx) {
  const { sn, distributorId } = await resolveSnPriceScope(ctx, ctx.params.snId);
  const rows = await SnDistributorPriceChangeLog.findAll({
    where: { sn_id: sn.sn_id, distributor_id: distributorId },
    order: [['create_time', 'DESC'], ['change_id', 'DESC']],
    raw: true
  });
  ctx.body = rows;
}

function normalizePnCode(value) {
  const code = String(value || '').trim();
  return code.length > 64 ? code.slice(0, 64) : code;
}

function normalizeSnIdentityValue(value) {
  return String(value || '').trim().replace(/\s+/g, '').toLowerCase();
}

function samePnCode(left, right) {
  return normalizeSnIdentityValue(left) === normalizeSnIdentityValue(right);
}

async function ensureDefaultProductPricing(product, purchasePrice, user, transaction) {
  const pricing = money(purchasePrice);
  if (!product?.product_id || pricing <= 0) return;

  let price = await ProductPrice.findOne({
    where: { product_id: product.product_id },
    transaction,
    lock: transaction?.LOCK?.UPDATE || true
  });
  if (price) return;
  const now = new Date();
  const operator = user?.name || user?.staffId || 'system';
  await ProductPrice.create({
    price_id: generateUUID(), product_id: product.product_id, cost_price: pricing, standard_price: pricing,
    min_sale_price: 0, effective_time: now, create_user: operator, status: 1
  }, { transaction });

  await ProductPriceChangeLog.create({
    change_id: generateUUID(),
    product_id: product.product_id,
    product_code: product.product_code || '',
    product_name: product.name || '',
    manufacturer_code: product.manufacturer_code || '',
    price_field: 'standard_price',
    old_price: 0,
    new_price: pricing,
    effective_time: now,
    source: 'purchase_default',
    change_reason: '产品定价首次默认采用采购价',
    status: 'effective',
    create_user: operator,
    create_time: now,
    applied_time: now
  }, { transaction });
}

function getSalesInventoryQty(inv) {
  return Math.max(
    Number(inv.normal_qty || 0),
    Number(inv.regular_qty || 0) + Number(inv.subsidy_qty || 0) + Number(inv.second_qty || 0)
  );
}

const INVENTORY_QUANTITY_FIELDS = ['normal_qty', 'display_qty', 'demo_qty', 'unsellable_qty', 'pending_qty', 'rental_demo_qty'];

function isSalesWarehouseLocation(locationType) {
  return String(locationType || '').trim() === 'normal_qty';
}

function isInStockSalesWarehouseSn(sn, location) {
  return String(sn?.status || '').trim() === 'in_stock'
    && isSalesWarehouseLocation(location?.type);
}

function getSalesWarehouseInventoryQty(inv, locationType) {
  if (!isSalesWarehouseLocation(locationType)) return 0;
  return getSalesInventoryQty(getInventoryQuantitySnapshot(inv, locationType));
}

function normalizeInventoryQuantityField(value) {
  return INVENTORY_QUANTITY_FIELDS.includes(String(value || '').trim())
    ? String(value).trim()
    : 'normal_qty';
}

function buildInventoryProductKeywordConditions(keyword, historicalSnProductIds = []) {
  const tokens = String(keyword || '').trim().split(/\s+/).filter(Boolean);
  const buildTokenConditions = (token) => {
    const pattern = `%${token}%`;
    return [
      { name: { [Op.like]: pattern } },
      { product_code: { [Op.like]: pattern } },
      { config: { [Op.like]: pattern } },
      { manufacturer_code: { [Op.like]: pattern } },
      { remark: { [Op.like]: pattern } },
      { brand: { [Op.like]: pattern } },
      { series: { [Op.like]: pattern } },
      { model: { [Op.like]: pattern } },
      { memory: { [Op.like]: pattern } },
      { storage: { [Op.like]: pattern } },
      { color: { [Op.like]: pattern } }
    ];
  };
  // 多个词需分别命中商品的任意可检索属性：例如“Y70 白”可匹配型号 Y70 与颜色 冰魄白。
  const productKeywordCondition = tokens.length > 1
    ? { [Op.and]: tokens.map(token => ({ [Op.or]: buildTokenConditions(token) })) }
    : { [Op.or]: buildTokenConditions(tokens[0] || '') };
  const conditions = [productKeywordCondition];
  if (historicalSnProductIds.length > 0) {
    conditions.push({ product_id: { [Op.in]: historicalSnProductIds } });
  }
  return conditions;
}

const INVENTORY_KEYWORD_TEXT_FIELDS = [
  'name', 'config', 'remark', 'brand', 'series', 'model', 'memory', 'storage', 'color'
];

function getInventoryKeywordRelevance(product, keyword, historicalSnProductIds = []) {
  const tokens = String(keyword || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return 0;

  const semanticText = INVENTORY_KEYWORD_TEXT_FIELDS
    .map(field => String(product?.[field] || '').toLowerCase())
    .join(' ');
  const codeText = [product?.product_code, product?.manufacturer_code]
    .map(value => String(value || '').toLowerCase())
    .join(' ');

  const isHistoricalSnMatch = historicalSnProductIds
    .some(productId => String(productId) === String(product?.product_id));
  if (tokens.length === 1) {
    const token = tokens[0];
    const codeMatch = codeText.includes(token);
    if (codeMatch || isHistoricalSnMatch) {
      // 单条件查询优先展示 PN/SN 命中，再展示名称/配置命中。
      return 1000 + (codeMatch ? 50 : 0) + (isHistoricalSnMatch ? 25 : 0);
    }
    return semanticText.includes(token) ? 100 : 0;
  }

  let semanticHits = 0;
  let codeOnlyHits = 0;
  tokens.forEach(token => {
    if (semanticText.includes(token)) {
      semanticHits += 1;
    } else if (codeText.includes(token)) {
      // 编码仍然可以参与搜索，但不能压过商品名称/配置中的语义命中。
      codeOnlyHits += 1;
    }
  });

  return semanticHits * 100 + codeOnlyHits * 10 + (semanticHits === tokens.length ? 5 : 0);
}

function getSnInventoryMoveFields(locationType, snInventoryType) {
  const primaryField = normalizeInventoryQuantityField(locationType || snInventoryType);
  const fields = [primaryField];
  if (primaryField !== 'normal_qty') {
    fields.push('normal_qty', 'regular_qty', 'subsidy_qty', 'second_qty');
  } else {
    fields.push('regular_qty', 'subsidy_qty', 'second_qty');
  }
  return [...new Set(fields)];
}

async function moveSnInventoryAggregate({ sn, storeId, oldLocationId, oldLocation, targetLocation, transaction }) {
  const targetLocationId = String(targetLocation?.location_id || '');
  const targetField = normalizeInventoryQuantityField(targetLocation?.type);
  const oldFieldCandidates = getSnInventoryMoveFields(oldLocation?.type, sn?.inventory_type);

  if (oldLocationId && oldLocationId !== targetLocationId) {
    const oldInventory = await Inventory.findOne({
      where: { product_id: sn.product_id, store_id: storeId, location_id: oldLocationId },
      transaction,
      lock: transaction.LOCK.UPDATE
    });
    if (oldInventory) {
      let remaining = 1;
      for (const field of oldFieldCandidates) {
        if (remaining <= 0) break;
        const current = Number(oldInventory[field] || 0);
        if (current <= 0) continue;
        const moved = Math.min(current, remaining);
        await oldInventory.update({ [field]: current - moved }, { transaction });
        remaining -= moved;
      }
    }
  }

  await updateInventory(sn.product_id, storeId, targetField, 1, transaction, targetLocationId);
  return targetField;
}

/**
 * 仓位类型是库存数量的实际归属维度。
 * 历史数据中存在库存记录已经绑定到不可售仓，但数量仍写在 normal_qty 的情况，
 * 这里按仓位类型归类，并兼容将 normal_qty 写错到非销售仓的旧记录。
 */
function getInventoryQuantitySnapshot(inv, locationType = '') {
  return require('../../utils/inventoryQuantities').getInventoryQuantitySnapshot(inv, locationType);
}

function getSalesResourceQuantitySnapshot(inv, locationType = '') {
  const snapshot = getInventoryQuantitySnapshot(inv, locationType);
  const normalQty = Number(snapshot.normal_qty || 0);
  const regularQty = Number(snapshot.regular_qty || 0);
  const subsidyQty = Number(snapshot.subsidy_qty || 0);
  const secondQty = Number(snapshot.second_qty || 0);
  const detailTotal = regularQty + subsidyQty + secondQty;
  const totalQty = Math.max(normalQty, detailTotal);

  return {
    full_resource_qty: Math.max(regularQty, totalQty - subsidyQty - secondQty),
    subsidy_only_qty: subsidyQty,
    no_subsidy_qty: secondQty
  };
}

function getSnSalesResourceQuantitySnapshot(sn, summary) {
  const label = String(summary?.sales_resource_label || '');
  const available = String(summary?.available_resource_summary || '');
  const taxType = String(sn?.tax_type || '').toUpperCase();

  if (label === '全资源货') return { full_resource_qty: 1, subsidy_only_qty: 0, no_subsidy_qty: 0 };
  if (available.includes('国补')) return { full_resource_qty: 0, subsidy_only_qty: 1, no_subsidy_qty: 0 };
  if (taxType === 'UNTAXED' || label === '未税货') return { full_resource_qty: 0, subsidy_only_qty: 0, no_subsidy_qty: 1 };

  // 没有资源权益明细的历史 SN 默认按全资源货展示，保持与旧 normal_qty 统计一致。
  return { full_resource_qty: 1, subsidy_only_qty: 0, no_subsidy_qty: 0 };
}

async function buildSalesStockMap(productIds, storeId = '', scopedStoreIds = []) {
  const uniqueProductIds = [...new Set((productIds || []).filter(Boolean))];
  const stockMap = {};
  if (uniqueProductIds.length === 0) return stockMap;

  const inventoryWhere = { product_id: { [Op.in]: uniqueProductIds } };
  const visibleStoreIds = [...new Set((scopedStoreIds || []).map(String).filter(Boolean))];
  if (visibleStoreIds.length > 0) inventoryWhere.store_id = { [Op.in]: visibleStoreIds };
  const inventories = await Inventory.findAll({
    where: inventoryWhere,
    raw: true
  });
  const locationIds = [...new Set(inventories.map(inv => inv.location_id).filter(Boolean))];
  const locations = locationIds.length
    ? await Location.findAll({
        where: { location_id: { [Op.in]: locationIds } },
        attributes: ['location_id', 'type'],
        raw: true
      })
    : [];
  const locationTypeMap = new Map(locations.map(location => [location.location_id, location.type]));
  const storeIds = [...new Set(inventories.map(inv => inv.store_id).filter(Boolean))];
  const stores = storeIds.length
    ? await Store.findAll({ where: { store_id: { [Op.in]: storeIds } }, attributes: ['store_id', 'name'], raw: true })
    : [];
  const storeNameMap = new Map(stores.map(store => [store.store_id, store.name]));

  for (const inv of inventories) {
    const productId = inv.product_id;
    if (!stockMap[productId]) {
      stockMap[productId] = { current: 0, other: 0, total: 0, stores: [], currentStore: null, otherStores: [] };
    }

    const qty = getSalesWarehouseInventoryQty(inv, locationTypeMap.get(inv.location_id));
    if (qty <= 0) continue;

    const storeRow = {
      store_id: inv.store_id || '',
      store_name: storeNameMap.get(inv.store_id) || inv.store_id || '未知门店',
      normal_qty: qty,
      is_current: Boolean(storeId && inv.store_id === storeId)
    };

    stockMap[productId].stores.push(storeRow);
    stockMap[productId].total += qty;
    if (storeId && inv.store_id === storeId) {
      stockMap[productId].current += qty;
      stockMap[productId].currentStore = storeRow;
    } else {
      stockMap[productId].other += qty;
      stockMap[productId].otherStores.push(storeRow);
    }
  }

  return stockMap;
}

async function buildSalesCountMap(productIds, storeId = '', scopedStoreIds = [], includeExternal = false) {
  const uniqueProductIds = [...new Set((productIds || []).filter(Boolean))];
  const salesMap = {};
  if (uniqueProductIds.length === 0) return salesMap;

  const now = new Date();
  const date7 = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  const date30 = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
  const salesStoreIds = storeId ? [storeId] : [...new Set((scopedStoreIds || []).filter(Boolean))];
  const storeCondition = salesStoreIds.length ? 'AND o.STORE_ID IN (:salesStoreIds)' : '';
  // Match the pricing snapshot by order line, independently of any order-level fee.
  const externalColumn = includeExternal ? `
            SUM(CASE WHEN o.CREATE_TIME >= :date7 AND EXISTS (
              SELECT 1 FROM T_ORDER_GROSS_PROFIT gp
              JOIN JSON_TABLE(COALESCE(gp.PRODUCT_PRICING_DETAILS, JSON_ARRAY()), '$[*]' COLUMNS (
                itemId BIGINT PATH '$.itemId',
                costMode VARCHAR(32) PATH '$.costModeSnapshot',
                companyPriced VARCHAR(8) PATH '$.isCompanyPriced'
              )) price ON TRUE
              WHERE gp.ORDER_ID = oi.ORDER_ID AND price.itemId = oi.ITEM_ID
                AND (price.costMode = 'PURCHASE_PRICE' OR (price.costMode IS NULL AND price.companyPriced = 'false'))
            ) THEN oi.QUANTITY ELSE 0 END) AS external_7_qty,` : '';
  // Keep the sales quantity metrics at product-line level. A product can appear
  // in an order with several other products, so joining all order items here
  // would multiply the target product quantity by the number of order lines.
  const rows = await recordDatabaseStage('salesVolume', () => sequelize.query(
    `SELECT oi.PRODUCT_ID AS product_id, o.STORE_ID AS store_id,
            SUM(CASE WHEN o.CREATE_TIME >= :date7 THEN oi.QUANTITY ELSE 0 END) AS sales_7_qty,${externalColumn}
            SUM(CASE WHEN o.CREATE_TIME >= :date30 THEN oi.QUANTITY ELSE 0 END) AS sales_30_qty,
            SUM(CASE WHEN o.CREATE_TIME >= :date7 THEN oi.SUBTOTAL ELSE 0 END) AS sales_7_amount,
            SUM(CASE WHEN o.CREATE_TIME >= :date7
                     THEN COALESCE(oi.SALES_GROSS_PROFIT, oi.SUBTOTAL - oi.SALES_SETTLEMENT_COST * oi.QUANTITY)
                     ELSE 0 END) AS gross_profit_7
       FROM T_ORDER_ITEM oi
       INNER JOIN T_ORDER o ON oi.ORDER_ID = o.ORDER_ID
      WHERE oi.PRODUCT_ID IN (:productIds)
        AND o.CREATE_TIME >= :date30
        AND (o.ORDER_STATUS IS NULL OR o.ORDER_STATUS NOT IN ('cancelled', 'rejected'))
        ${storeCondition}
      GROUP BY oi.PRODUCT_ID, o.STORE_ID`,
    {
      replacements: { productIds: uniqueProductIds, date7, date30, ...(salesStoreIds.length ? { salesStoreIds } : {}) },
      type: Sequelize.QueryTypes.SELECT
    }
  ));

  // For high-margin ranking, associate each target product with its distinct
  // orders, then sum every product line in those orders. This makes the rank
  // reflect the total gross profit generated by the orders containing the
  // product, rather than only the product's own line profit.
  const orderGrossProfitRows = await recordDatabaseStage('orderGrossProfit', () => sequelize.query(
    `SELECT order_totals.product_id,
            SUM(order_totals.order_sales_7_amount) AS order_sales_7_amount,
            SUM(order_totals.order_gross_profit_7) AS order_gross_profit_7,
            AVG(order_totals.order_gross_profit_7) AS avg_gross_profit_7,
            MAX(order_totals.order_gross_profit_7) AS max_gross_profit_7,
            COUNT(*) AS order_count_7
       FROM (
         SELECT target.PRODUCT_ID AS product_id,
                target.ORDER_ID AS order_id,
                SUM(all_items.SUBTOTAL) AS order_sales_7_amount,
                SUM(COALESCE(all_items.SALES_GROSS_PROFIT, all_items.SUBTOTAL - all_items.SALES_SETTLEMENT_COST * all_items.QUANTITY)) AS order_gross_profit_7
           FROM (
             SELECT DISTINCT oi.ORDER_ID, oi.PRODUCT_ID
               FROM T_ORDER_ITEM oi
              WHERE oi.PRODUCT_ID IN (:productIds)
           ) target
           INNER JOIN T_ORDER o ON target.ORDER_ID = o.ORDER_ID
           INNER JOIN T_ORDER_ITEM all_items ON all_items.ORDER_ID = o.ORDER_ID
          WHERE o.CREATE_TIME >= :date7
            AND (o.ORDER_STATUS IS NULL OR o.ORDER_STATUS NOT IN ('cancelled', 'rejected'))
            ${storeCondition}
          GROUP BY target.PRODUCT_ID, target.ORDER_ID
       ) order_totals
      GROUP BY order_totals.product_id`,
    {
      replacements: { productIds: uniqueProductIds, date7, ...(salesStoreIds.length ? { salesStoreIds } : {}) },
      type: Sequelize.QueryTypes.SELECT
    }
  ));

  const orderGrossProfitMap = {};
  orderGrossProfitRows.forEach(row => {
    orderGrossProfitMap[row.product_id] = {
      sales_7_amount: Number(row.order_sales_7_amount || 0),
      gross_profit_7: Number(row.order_gross_profit_7 || 0),
      avg_gross_profit_7: Number(row.avg_gross_profit_7 || 0),
      max_gross_profit_7: Number(row.max_gross_profit_7 || 0),
      order_count_7: Number(row.order_count_7 || 0)
    };
  });

  for (const row of rows) {
    const totals = salesMap[row.product_id] ||= {
      sales_7_qty: 0, sales_30_qty: 0, sales_7_amount: 0, gross_profit_7: 0, storeSales: []
    };
    const sales_7_qty = Number(row.sales_7_qty || 0);
    const sales_30_qty = Number(row.sales_30_qty || 0);
    totals.sales_7_qty += sales_7_qty;
    const external_7_qty = Number(row.external_7_qty ?? 0);
    if (includeExternal) totals.external_7_qty = (totals.external_7_qty ?? 0) + external_7_qty;
    totals.sales_30_qty += sales_30_qty;
    totals.sales_7_amount += Number(row.sales_7_amount || 0);
    totals.gross_profit_7 += Number(row.gross_profit_7 || 0);
    if (sales_7_qty !== 0 || sales_30_qty !== 0 || external_7_qty !== 0) {
      totals.storeSales.push({ store_id: row.store_id, sales_7_qty, sales_30_qty, ...(includeExternal ? { external_7_qty } : {}) });
    }
  }
  Object.entries(salesMap).forEach(([productId, totals]) => {
    const orderGrossProfit = orderGrossProfitMap[productId];
    const sales7Amount = orderGrossProfit
      ? orderGrossProfit.sales_7_amount
      : totals.sales_7_amount;
    const grossProfit7 = orderGrossProfit
      ? orderGrossProfit.gross_profit_7
      : totals.gross_profit_7;
    const orderCount7 = orderGrossProfit ? orderGrossProfit.order_count_7 : 0;
    salesMap[productId] = {
      ...totals,
      sales_7_amount: sales7Amount,
      gross_profit_7: grossProfit7,
      avg_gross_profit_7: orderGrossProfit
        ? orderGrossProfit.avg_gross_profit_7
        : (orderCount7 > 0 ? grossProfit7 / orderCount7 : 0),
      max_gross_profit_7: orderGrossProfit ? orderGrossProfit.max_gross_profit_7 : 0,
      gross_margin_7: sales7Amount > 0
        ? grossProfit7 / sales7Amount
        : 0
    };
  });
  return salesMap;
}

async function buildSpecialProductMap(productIds, distributorId, storeId = '', scopedStoreIds = []) {
  const uniqueProductIds = [...new Set((productIds || []).filter(Boolean))];
  const specialMap = {};
  const normalizedDistributorId = String(distributorId || '').trim();
  if (uniqueProductIds.length === 0 || !normalizedDistributorId) return specialMap;

  const specialStoreIds = storeId
    ? [storeId]
    : [...new Set((scopedStoreIds || []).map(String).filter(Boolean))];
  const storeCondition = specialStoreIds.length
    ? 'AND sn.STORE_ID IN (:specialStoreIds)'
    : '';
  const rows = await sequelize.query(
    `SELECT sn.PRODUCT_ID AS product_id,
            COUNT(DISTINCT sn.SN_ID) AS special_sn_count
       FROM T_PRODUCT_SN sn
       INNER JOIN T_SN_DISTRIBUTOR_PRICE sp ON sp.SN_ID = sn.SN_ID
                                            AND sp.DISTRIBUTOR_ID = :distributorId
                                            AND sp.STATUS = 1 AND (sp.EFFECTIVE_START IS NULL OR sp.EFFECTIVE_START <= CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', '+08:00')) AND (sp.EFFECTIVE_END IS NULL OR sp.EFFECTIVE_END >= CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', '+08:00'))
                                            AND sp.SPECIAL_PRICE > 0
      WHERE sn.PRODUCT_ID IN (:productIds)
        AND sn.STATUS = 'in_stock'
        AND sn.IS_DELETED = 0
        ${storeCondition}
      GROUP BY sn.PRODUCT_ID`,
    {
      replacements: {
        productIds: uniqueProductIds,
        distributorId: normalizedDistributorId,
        ...(specialStoreIds.length ? { specialStoreIds } : {})
      },
      type: Sequelize.QueryTypes.SELECT
    }
  );

  rows.forEach(row => {
    specialMap[row.product_id] = Number(row.special_sn_count || 0);
  });
  return specialMap;
}

const INVENTORY_CATEGORY_KEYWORDS = {
  computer: ['电脑', '笔记本'],
  desktop: ['台机', '台式机', '一体机', '主机'],
  tablet: ['平板', 'pad', 'ipad'],
  phone: ['手机', 'iphone'],
  accessory: ['电脑配件', '配件', '鼠标', '键盘', '手柄', '支架', '摄像头', '保护夹', '保护壳', '贴膜', '充电器', '耳机', '数据线', 'u盘', '杯', '包', '硬盘', '打印机', '内存', '膜'],
  option: ['选件'],
  used: ['二手']
};

function includesAny(text, keywords) {
  return keywords.some(keyword => text.includes(keyword));
}

function getInventoryCategoryRank(category, accessoryType, name, config) {
  const categoryText = String(category || '').toLowerCase();
  if (includesAny(categoryText, INVENTORY_CATEGORY_KEYWORDS.used)) return 6;
  if (includesAny(categoryText, INVENTORY_CATEGORY_KEYWORDS.option)) return 5;
  if (includesAny(categoryText, INVENTORY_CATEGORY_KEYWORDS.desktop)) return 1;
  if (includesAny(categoryText, INVENTORY_CATEGORY_KEYWORDS.accessory)) return 4;
  if (includesAny(categoryText, INVENTORY_CATEGORY_KEYWORDS.computer)) return 0;
  if (includesAny(categoryText, INVENTORY_CATEGORY_KEYWORDS.tablet)) return 2;
  if (includesAny(categoryText, INVENTORY_CATEGORY_KEYWORDS.phone)) return 3;

  const accessoryText = String(accessoryType || '').toLowerCase();
  if (accessoryText) return 4;

  const text = [name, config].map(value => String(value || '')).join(' ').toLowerCase();
  if (includesAny(text, INVENTORY_CATEGORY_KEYWORDS.used)) return 6;
  if (includesAny(text, INVENTORY_CATEGORY_KEYWORDS.option)) return 5;
  if (includesAny(text, INVENTORY_CATEGORY_KEYWORDS.desktop)) return 1;
  if (includesAny(text, INVENTORY_CATEGORY_KEYWORDS.accessory)) return 4;
  if (includesAny(text, INVENTORY_CATEGORY_KEYWORDS.computer)) return 0;
  if (includesAny(text, INVENTORY_CATEGORY_KEYWORDS.tablet)) return 2;
  if (includesAny(text, INVENTORY_CATEGORY_KEYWORDS.phone)) return 3;
  return 7;
}

function getInventoryProductType(category, accessoryType, name, config) {
  const rank = getInventoryCategoryRank(category, accessoryType, name, config);
  if (rank === 0) return 'computer';
  if (rank === 1) return 'desktop';
  if (rank === 2) return 'tablet';
  if (rank === 3) return 'phone';
  if (rank === 4) return 'accessory';
  if (rank === 5) return 'option';
  if (rank === 6) return 'used';
  return '';
}

function inventoryProductTypeSql() {
  const category = "LOWER(COALESCE(p.CATEGORY, ''))";
  const detail = "LOWER(CONCAT_WS(' ', COALESCE(p.NAME, ''), COALESCE(p.CONFIG, '')))";
  const includes = (expression, keywords) => `(${keywords.map(keyword => `${expression} LIKE '%${String(keyword).toLowerCase().replace(/'/g, "''")}%'`).join(' OR ')})`;
  const categoryTypes = ['used', 'option', 'desktop', 'accessory', 'computer', 'tablet', 'phone'];
  const detailTypes = categoryTypes;
  const cases = categoryTypes.map(type => `WHEN ${includes(category, INVENTORY_CATEGORY_KEYWORDS[type])} THEN '${type}'`);
  cases.push(`WHEN COALESCE(p.ACCESSORY_TYPE, '') <> '' THEN 'accessory'`);
  cases.push(...detailTypes.map(type => `WHEN ${includes(detail, INVENTORY_CATEGORY_KEYWORDS[type])} THEN '${type}'`));
  return `(CASE ${cases.join(' ')} ELSE '' END)`;
}

function buildProductCategoryOrderMap(categories = []) {
  const childrenByParent = new Map();
  const normalizedRows = categories
    .filter(category => Number(category.status ?? 1) === 1)
    .map(category => ({
      ...category,
      category_id: String(category.category_id || ''),
      parent_id: String(category.parent_id || '')
    }))
    .filter(category => category.category_id);

  normalizedRows.forEach(category => {
    if (!childrenByParent.has(category.parent_id)) childrenByParent.set(category.parent_id, []);
    childrenByParent.get(category.parent_id).push(category);
  });
  childrenByParent.forEach(children => children.sort((a, b) =>
    Number(a.sort_order || 0) - Number(b.sort_order || 0)
    || String(a.category_id).localeCompare(String(b.category_id))
  ));

  const orderMap = new Map();
  const visited = new Set();
  let order = 0;
  const visit = (parentId, parentPath = []) => {
    for (const category of childrenByParent.get(String(parentId || '')) || []) {
      if (visited.has(category.category_id)) continue;
      visited.add(category.category_id);
      const path = [...parentPath, String(category.name || '').trim()].filter(Boolean);
      orderMap.set(`id:${category.category_id}`, order);
      if (path.length) orderMap.set(`path:${path.join('/')}`, order);
      order += 1;
      visit(category.category_id, path);
    }
  };

  visit('');
  normalizedRows
    .filter(category => !visited.has(category.category_id))
    .sort((a, b) => Number(a.level || 0) - Number(b.level || 0)
      || Number(a.sort_order || 0) - Number(b.sort_order || 0)
      || String(a.category_id).localeCompare(String(b.category_id)))
    .forEach(category => visit(category.parent_id));
  return orderMap;
}

function getProductCategoryOrder(product, orderMap) {
  const categoryId = String(product?.category_id || '').trim();
  if (categoryId && orderMap.has(`id:${categoryId}`)) return orderMap.get(`id:${categoryId}`);
  const categoryPath = String(product?.category_path_legacy || product?.category || '').trim();
  if (categoryPath && orderMap.has(`path:${categoryPath}`)) return orderMap.get(`path:${categoryPath}`);
  return Number.MAX_SAFE_INTEGER;
}

const INVENTORY_SUMMARY_CATEGORY_KEYWORDS = [
  ['笔记本', ['笔记本', 'laptop']],
  ['平板', ['平板', 'pad', 'ipad', 'tablet']],
  ['手机', ['手机', 'iphone', 'phone']],
  ['台机', ['台机', '台式机', '台式电脑', '一体机', '主机', 'desktop']],
  ['配件', ['配件']]
];

function getInventorySummaryCategoryRank(category) {
  const categoryText = String(category || '').toLowerCase();
  const matched = INVENTORY_SUMMARY_CATEGORY_KEYWORDS.find(([, keywords]) =>
    includesAny(categoryText, keywords)
  );
  return matched ? INVENTORY_SUMMARY_CATEGORY_KEYWORDS.indexOf(matched) : null;
}

function isSpecialPriceProduct(product) {
  const price = product?.ProductPrice || {};
  const standardPrice = Number(price.standard_price || 0);
  const retailPrice = Number(price.retail_price || 0);
  return standardPrice > 0 && retailPrice > 0 && retailPrice < standardPrice;
}

function matchesInventoryModelFilter(product, sales, modelFilter) {
  if (modelFilter === 'focus') return Number(product.is_focus_product || 0) === 1;
  if (modelFilter === 'special') return Number(sales.special_sn_count || 0) > 0;
  if (modelFilter === 'hot7') return Number(sales.sales_7_qty || 0) > 0;
  if (modelFilter === 'highMargin7') return Number(sales.avg_gross_profit_7 || 0) > 0;
  return true;
}

function compareInventoryModelRows(a, b, modelFilter) {
  if (modelFilter === 'hot7') {
    return Number(b.sales_7_qty || 0) - Number(a.sales_7_qty || 0);
  }
  if (modelFilter === 'highMargin7') {
    return Number(b.avg_gross_profit_7 || 0) - Number(a.avg_gross_profit_7 || 0)
      || Number(b.gross_profit_7 || 0) - Number(a.gross_profit_7 || 0);
  }
  if (modelFilter === 'special') {
    return Number(b.special_sn_count || 0) - Number(a.special_sn_count || 0);
  }
  if (modelFilter === 'focus') {
    return Number(b.sales_7_qty || 0) - Number(a.sales_7_qty || 0);
  }
  return 0;
}

function getSummaryNormalQty(product, inventory, stock) {
  // 库存汇总页的“销售库”统一取销售库明细汇总，避免普通商品沿用
  // 历史 normal_qty，把其他仓位或旧数据误计入销售库。
  return Number(stock?.total || 0);
}

function getInventoryDistributorBucket(distributorName) {
  const name = String(distributorName || '').trim();
  if (name === '艾诺云') return 'aino_yun_inventory_qty';
  if (name === '艾诺志兴') return 'aino_zhixing_inventory_qty';
  return '';
}

function summarizeDistributorInventory(storeStockRows = []) {
  const summary = {
    aino_yun_inventory_qty: 0,
    aino_zhixing_inventory_qty: 0,
    aino_yun_inventory_qty_total: 0,
    aino_zhixing_inventory_qty_total: 0
  };
  storeStockRows.forEach(row => {
    const bucket = getInventoryDistributorBucket(row.distributor_name);
    if (!bucket) return;
    summary[bucket] += Number(row.normal_qty || 0);
    summary[bucket + '_total'] += STORE_EXPORT_QUANTITY_FIELDS.reduce(
      (sum, field) => sum + Number(row[field] || 0), 0
    );
  });
  return summary;
}

const STORE_EXPORT_QUANTITY_FIELDS = [
  'normal_qty', 'display_qty', 'demo_qty', 'unsellable_qty', 'pending_qty', 'rental_demo_qty'
];

function buildStoreInventoryExportRows(productRows) {
  const rows = [];
  productRows.forEach((productRow, productIndex) => {
    const storeMap = new Map();
    (productRow.store_stock_info || []).forEach(item => {
      const storeId = String(item.store_id || item.store_name || '');
      if (!storeId) return;
      if (!storeMap.has(storeId)) {
        storeMap.set(storeId, {
          store_id: item.store_id || '',
          store_name: item.store_name || item.store_id || '',
          normal_qty: 0,
          regular_qty: 0,
          subsidy_qty: 0,
          second_qty: 0,
          display_qty: 0,
          demo_qty: 0,
          unsellable_qty: 0,
          pending_qty: 0,
          rental_demo_qty: 0
        });
      }
      const target = storeMap.get(storeId);
      target.normal_qty += Number(item.normal_qty || 0);
      target.regular_qty += Number(item.regular_qty ?? item.full_resource_qty ?? 0);
      target.subsidy_qty += Number(item.subsidy_qty ?? item.subsidy_only_qty ?? 0);
      target.second_qty += Number(item.second_qty ?? item.no_subsidy_qty ?? 0);
      STORE_EXPORT_QUANTITY_FIELDS.slice(1).forEach(field => {
        target[field] += Number(item[field] || 0);
      });
    });

    const salesByStore = new Map((productRow.store_sales || []).map(row => [String(row.store_id), row]));
    for (const [storeId, sales] of salesByStore) {
      if (storeMap.has(storeId)) continue;
      storeMap.set(storeId, {
        store_id: sales.store_id, store_name: sales.store_name || sales.store_id,
        regular_qty: 0, subsidy_qty: 0, second_qty: 0,
        ...Object.fromEntries(STORE_EXPORT_QUANTITY_FIELDS.map(field => [field, 0]))
      });
    }
    const storeRows = [...storeMap.values()];
    if (storeRows.length === 0) return;
    const storeTotal = store => STORE_EXPORT_QUANTITY_FIELDS.reduce((sum, field) => sum + store[field], 0);
    const totalStock = storeRows.reduce((sum, store) => sum + storeTotal(store), 0);
    storeRows.forEach(store => {
      const currentStock = storeTotal(store);
      const sales = salesByStore.get(String(store.store_id));
      rows.push({
        ...productRow,
        store_id: store.store_id,
        store_name: store.store_name,
        normal_qty: store.normal_qty,
        regular_qty: store.regular_qty,
        subsidy_qty: store.subsidy_qty,
        second_qty: store.second_qty,
        display_qty: store.display_qty,
        demo_qty: store.demo_qty,
        unsellable_qty: store.unsellable_qty,
        pending_qty: store.pending_qty,
        rental_demo_qty: store.rental_demo_qty,
        current_store_stock_qty: currentStock,
        other_store_stock_qty: totalStock - currentStock,
        total_stock_qty: totalStock,
        sales_7_qty: sales?.sales_7_qty ?? 0,
        external_7_qty: sales?.external_7_qty ?? 0,
        sales_30_qty: sales?.sales_30_qty ?? 0,
        _store_product_index: productIndex
      });
    });
  });
  return rows.sort((a, b) => Number(a._store_product_index || 0) - Number(b._store_product_index || 0)
    || String(a.store_name || '').localeCompare(String(b.store_name || ''), 'zh-Hans-CN'));
}

function buildInventorySummaryExportRows(productRows, primaryPnMap = new Map()) {
  return [...productRows]
    .map(row => ({ row, categoryRank: getInventorySummaryCategoryRank(row.category) }))
    .filter(({ row, categoryRank }) => categoryRank !== null && (
      Number(row.total_inventory_qty ?? row.normal_qty ?? 0) > 0
      || !['-', '0', ''].includes(String(row.changhong_inventory || ''))
      || !['-', '0', ''].includes(String(row.tianjin_inventory || ''))
    ))
    .map(({ row }) => row)
    .map(row => ({
      产品类型: row.category || '',
      产品名称: row.product_name || '',
      PN: primaryPnMap.get(row.product_id) || row.pn_code || row.manufacturer_code || '',
      定价: Number(row.standard_price || 0),
      库存: Number(row.normal_qty || 0),
      艾诺云总库存: Number(row.aino_yun_inventory_qty_total || 0),
      艾诺志兴总库存: Number(row.aino_zhixing_inventory_qty_total || 0),
      佳华库存: row.changhong_inventory || '-',
      汇一库存: row.tianjin_inventory || '-',
      近7天销量: Number(row.sales_7_qty ?? 0),
      近7天外调数量: Number(row.external_7_qty ?? 0),
      近30天销量: Number(row.sales_30_qty ?? 0)
    }));
}

async function importSupplierInventory(ctx) {
  if (!ctx.file?.buffer?.length) ctx.throw(400, '请选择Excel文件');
  const vendor = String(ctx.request.body?.vendor || '').trim();
  if (!SUPPLIER_INVENTORY_VENDORS[vendor]) ctx.throw(400, '请选择佳华或汇一');
  const user = ctx.state.user || {};
  const distributorId = user.distributorId || user.distributor_id;
  if (!distributorId) ctx.throw(400, '当前账号未关联经销商');
  let parsed;
  try {
    parsed = parseSupplierWorkbook(ctx.file.buffer, vendor);
  } catch (error) {
    ctx.throw(400, error.message || 'Excel解析失败');
  }
  const count = await replaceSupplierInventory({
    distributorId, vendor,
    fileName: ctx.file.originalname || '',
    uploadedBy: user.staffId || user.staff_id || user.userId || '',
    records: parsed.records
  });
  ctx.body = { code: 0, message: `${SUPPLIER_INVENTORY_VENDORS[vendor]}库存导入成功`, data: {
    vendor, vendorName: SUPPLIER_INVENTORY_VENDORS[vendor], count, ignoredSheets: parsed.ignoredSheets,
    quoteCount: parsed.records.filter(record => record.price != null && !record.priceConflict).length,
    quoteConflictCount: parsed.records.filter(record => record.priceConflict).length
  } };
}

function mergeSnSalesStockBreakdown(inventoryRows, snSalesRows) {
  const nonSalesRows = inventoryRows.map(row => ({
    ...row,
    normal_qty: 0,
    full_resource_qty: 0,
    subsidy_only_qty: 0,
    no_subsidy_qty: 0
  })).filter(row => STORE_EXPORT_QUANTITY_FIELDS.slice(1).some(field => Number(row[field] || 0) > 0));
  return [...snSalesRows, ...nonSalesRows];
}

/**
 * 库存聚合列表 - 按商品汇总，显示5种库存数量
 */
async function getList(ctx) {
  try {
    const {
      storeId, regionId, category, keyword, productType = '', modelFilter = '', stockOnly = '', page = 1, pageSize = 20
    } = ctx.query;
    const user = ctx.state.user;
    const exportMode = Boolean(ctx.state.inventoryExportMode);
    const summaryExportMode = Boolean(ctx.state.inventorySummaryExportMode);

    const transferScope = isTransferScope(ctx);

    // 调拨查询由请求链路的 scope=transfer 标记放行，允许读取被调拨门店的库存。
    // 实际出库仍在 confirmTransferOutPartial 中校验调拨单和调出门店，不能据此绕过写入权限。
    const whereStore = {};
    const readableStoreIds = transferScope
      ? (Array.isArray(user.accessibleStoreIds) ? user.accessibleStoreIds : [])
      : [];
    if (transferScope && !readableStoreIds.includes('*')) {
      whereStore.store_id = readableStoreIds.length ? readableStoreIds : '__NO_STORE__';
    }
    if (transferScope && storeId) {
      await assertTransferStoreScope(ctx, storeId);
      whereStore.store_id = storeId;
    } else if (storeId) {
      // 库存汇总允许跨经销商按门店筛选；调拨场景仍由上方权限校验控制。
      whereStore.store_id = storeId;
    }
    if (regionId) whereStore.region_id = regionId;

    const stores = await Store.findAll({
      where: { ...whereStore, is_deleted: 0, status: 1 },
      attributes: ['store_id', 'name', 'distributor_id', 'region_id'],
      include: [{ model: Distributor, attributes: ['distributor_id', 'name'], required: false }]
    });
    const storeIds = stores.map(s => s.store_id);

    const productWhere = { is_deleted: 0, status: 1 };
    if (transferScope && ctx.query.draftProductIds) {
      productWhere.product_id = { [Op.in]: String(ctx.query.draftProductIds).split(',').filter(Boolean).slice(0, 50) };
    }
    let historicalSnProductIds = [];
    if (category) productWhere.category = category;
    const search = productSearch.expressions(sequelize, keyword, 'Product', storeIds);
    if (productSearch.tokens(keyword).length) productWhere[Op.and] = [sequelize.literal(search.where)];
    const fieldSearch = productSearch.fieldExpressions(sequelize, ctx.query, 'Product', storeIds);
    if (fieldSearch) productWhere[Op.and] = [...(productWhere[Op.and] || []), sequelize.literal(fieldSearch)];
    const allProducts = await recordDatabaseStage('products', () => Product.findAll({
      where: productWhere,
      attributes: {include:[[sequelize.literal(search.rank),'search_rank']]},
      include: [{ model: ProductPrice, attributes: ['standard_price', 'retail_price', 'min_sale_price', 'cost_price'] }],
      order: [['create_time', 'DESC']]
    }));
    const categoryRows = await ProductCategory.findAll({
      where: { status: 1 },
      attributes: ['category_id', 'parent_id', 'name', 'level', 'sort_order', 'status'],
      raw: true
    });
    const categoryOrderMap = buildProductCategoryOrderMap(categoryRows);

    const scopedProducts = productType
      ? allProducts.filter(product => getInventoryProductType(product.category, product.accessory_type, product.name, product.config) === productType)
      : allProducts;
    const scopedProductIds = scopedProducts.map(p => p.product_id);
    const salesMap = storeIds.length ? await buildSalesCountMap(scopedProductIds, storeId, storeIds, exportMode || summaryExportMode) : {};
    const salesStoreNames = new Map(stores.map(store => [store.store_id, store.name]));
    const specialProductMap = await buildSpecialProductMap(
      scopedProductIds,
      user.distributorId,
      storeId,
      storeIds
    );
    const products = scopedProducts.filter(product => {
      return matchesInventoryModelFilter(product, {
        ...(salesMap[product.product_id] || {}),
        special_sn_count: specialProductMap[product.product_id] || 0
      }, modelFilter);
    });
    const productIds = products.map(p => p.product_id);
    const supplierInventoryMap = await recordDatabaseStage('supplierInventory', () => inventoryByProduct(productIds, user.distributorId || user.distributor_id));
    const allStockMap = await recordDatabaseStage('salesStock', () => buildSalesStockMap(productIds, storeId, storeIds));

    const inventoryWhere = { product_id: { [Op.in]: productIds } };
    inventoryWhere.store_id = { [Op.in]: storeIds };

    const inventories = await recordDatabaseStage('storeInventory', () => Inventory.findAll({
      where: inventoryWhere,
      include: [{ model: Store, attributes: ['store_id', 'name'] }]
    }));

    const allStoreMap = new Map();
    const storeDistributorNameMap = new Map();
    stores.forEach(s => {
      allStoreMap.set(s.store_id, s.name);
      storeDistributorNameMap.set(s.store_id, s.Distributor?.name || '');
    });

    const locations = await Location.findAll({
      where: { store_id: { [Op.in]: storeIds }, status: 1 },
      raw: true
    });
    const locationMap = new Map();
    locations.forEach(loc => locationMap.set(loc.location_id, loc));

    const invMap = {};
    const storeStockMap = {};
    for (const inv of inventories) {
      if (!invMap[inv.product_id]) {
        invMap[inv.product_id] = {
          normal_qty: 0,
          regular_qty: 0,
          subsidy_qty: 0,
          second_qty: 0,
          display_qty: 0,
          demo_qty: 0,
          unsellable_qty: 0,
          pending_qty: 0,
          rental_demo_qty: 0
        };
        storeStockMap[inv.product_id] = [];
      }
      const locationId = inv.location_id || '';
      const location = locationId ? locationMap.get(locationId) : null;
      const stockSnapshot = getInventoryQuantitySnapshot(inv, location?.type);
      invMap[inv.product_id].regular_qty += stockSnapshot.regular_qty;
      invMap[inv.product_id].subsidy_qty += stockSnapshot.subsidy_qty;
      invMap[inv.product_id].second_qty += stockSnapshot.second_qty;
      invMap[inv.product_id].normal_qty += stockSnapshot.normal_qty;
      invMap[inv.product_id].display_qty += stockSnapshot.display_qty;
      invMap[inv.product_id].demo_qty += stockSnapshot.demo_qty;
      invMap[inv.product_id].unsellable_qty += stockSnapshot.unsellable_qty;
      invMap[inv.product_id].pending_qty += stockSnapshot.pending_qty;
      invMap[inv.product_id].rental_demo_qty += stockSnapshot.rental_demo_qty;

      const storeQtyRow = {
        normal_qty: stockSnapshot.normal_qty,
        ...getSalesResourceQuantitySnapshot(inv, location?.type),
        display_qty: stockSnapshot.display_qty,
        demo_qty: stockSnapshot.demo_qty,
        unsellable_qty: stockSnapshot.unsellable_qty,
        pending_qty: stockSnapshot.pending_qty,
        rental_demo_qty: stockSnapshot.rental_demo_qty
      };
      const hasStoreQty = Object.values(storeQtyRow).some(value => Number(value || 0) > 0);
      if (hasStoreQty) {
        const storeName = inv.Store?.name || allStoreMap.get(inv.store_id) || inv.store_id;
        storeStockMap[inv.product_id].push({
          store_id: inv.store_id,
          store_name: storeName,
          distributor_name: storeDistributorNameMap.get(inv.store_id) || '',
          location_id: locationId,
          location_name: location?.name || (locationId || '未指定库位'),
          ...storeQtyRow
        });
      }
    }

    const snSalesStockMap = {};
    const snWarehouseStockMap = {};
    if (productIds.length > 0) {
      const snRows = await recordDatabaseStage('snDetails', () => ProductSn.findAll({
        where: {
          product_id: { [Op.in]: productIds },
          status: 'in_stock',
          is_deleted: 0,
          store_id: { [Op.in]: storeIds }
        },
        attributes: ['sn_id', 'product_id', 'store_id', 'location_id', 'status', 'tax_type'],
        raw: true
      }));
      const snResourceSummaryMap = snRows.length ? await summariesForSns(snRows) : new Map();
      const snLocationMap = {};
      for (const sn of snRows) {
        const location = sn.location_id ? locationMap.get(sn.location_id) : null;
        const serializedWarehouseType = normalizeInventoryQuantityField(location?.type || sn.inventory_type);
        if (!snWarehouseStockMap[sn.product_id]) {
          snWarehouseStockMap[sn.product_id] = {
            display_qty: 0,
            demo_qty: 0,
            unsellable_qty: 0,
            pending_qty: 0,
            rental_demo_qty: 0
          };
        }
        if (serializedWarehouseType !== 'normal_qty' && Object.prototype.hasOwnProperty.call(snWarehouseStockMap[sn.product_id], serializedWarehouseType)) {
          snWarehouseStockMap[sn.product_id][serializedWarehouseType] += 1;
        }

        // SN 商品的仓位明细以 ProductSn 为准。样品仓、租赁样机仓等非销售仓
        // 也必须进入门店导出明细，不能只依赖 T_INVENTORY 的历史汇总记录。
        const snLocationKey = `${sn.store_id || ''}|${sn.location_id || ''}`;
        if (!snLocationMap[sn.product_id]) snLocationMap[sn.product_id] = {};
        if (!snLocationMap[sn.product_id][snLocationKey]) {
          snLocationMap[sn.product_id][snLocationKey] = {
            store_id: sn.store_id || '',
            store_name: allStoreMap.get(sn.store_id) || sn.store_id || 'Unknown store',
            distributor_name: storeDistributorNameMap.get(sn.store_id) || '',
            location_id: sn.location_id || '',
            location_name: location?.name || (sn.location_id || 'Unknown location'),
            normal_qty: 0,
            full_resource_qty: 0,
            subsidy_only_qty: 0,
            no_subsidy_qty: 0,
            display_qty: 0,
            demo_qty: 0,
            unsellable_qty: 0,
            pending_qty: 0,
            rental_demo_qty: 0
          };
        }
        const snLocationRow = snLocationMap[sn.product_id][snLocationKey];
        if (serializedWarehouseType === 'normal_qty') {
          snLocationRow.normal_qty += 1;
        } else if (Object.prototype.hasOwnProperty.call(snLocationRow, serializedWarehouseType)) {
          snLocationRow[serializedWarehouseType] += 1;
        }
        if (!isInStockSalesWarehouseSn(sn, location)) continue;

        if (!snSalesStockMap[sn.product_id]) {
          snSalesStockMap[sn.product_id] = {
            current: 0,
            other: 0,
            total: 0,
            stores: [],
            currentStore: null,
            otherStores: []
          };
        }
        const snStock = snSalesStockMap[sn.product_id];
        const storeRowKey = `${sn.store_id || ''}`;
        let stockStore = snStock.stores.find(row => String(row.store_id || '') === storeRowKey);
        if (!stockStore) {
          stockStore = {
            store_id: sn.store_id || '',
            store_name: allStoreMap.get(sn.store_id) || sn.store_id || '未知门店',
            distributor_name: storeDistributorNameMap.get(sn.store_id) || '',
            normal_qty: 0,
            is_current: Boolean(storeId && sn.store_id === storeId)
          };
          snStock.stores.push(stockStore);
        }
        stockStore.normal_qty += 1;
        snStock.total += 1;
        if (storeId && sn.store_id === storeId) {
          snStock.current += 1;
          snStock.currentStore = stockStore;
        } else {
          snStock.other += 1;
          if (!snStock.otherStores.includes(stockStore)) snStock.otherStores.push(stockStore);
        }

        const key = `${sn.store_id || ''}|${sn.location_id || ''}`;
        if (!snLocationMap[sn.product_id]) snLocationMap[sn.product_id] = {};
        if (!snLocationMap[sn.product_id][key]) {
          snLocationMap[sn.product_id][key] = {
            store_id: sn.store_id || '',
            store_name: allStoreMap.get(sn.store_id) || sn.store_id || '未知门店',
            distributor_name: storeDistributorNameMap.get(sn.store_id) || '',
            location_id: sn.location_id || '',
            location_name: location?.name || (sn.location_id || '未指定库位'),
            normal_qty: 0,
            full_resource_qty: 0,
            subsidy_only_qty: 0,
            no_subsidy_qty: 0,
            display_qty: 0,
            demo_qty: 0,
            unsellable_qty: 0,
            pending_qty: 0,
            rental_demo_qty: 0
          };
        }
        const resourceQuantity = getSnSalesResourceQuantitySnapshot(sn, snResourceSummaryMap.get(sn.sn_id));
        snLocationMap[sn.product_id][key].full_resource_qty += resourceQuantity.full_resource_qty;
        snLocationMap[sn.product_id][key].subsidy_only_qty += resourceQuantity.subsidy_only_qty;
        snLocationMap[sn.product_id][key].no_subsidy_qty += resourceQuantity.no_subsidy_qty;
      }

      for (const product of products) {
        if (Number(product.need_sn) !== 1) continue;
        const serializedWarehouseStock = snWarehouseStockMap[product.product_id];
        if (serializedWarehouseStock) {
          for (const field of ['display_qty', 'demo_qty', 'unsellable_qty', 'pending_qty', 'rental_demo_qty']) {
            invMap[product.product_id][field] = serializedWarehouseStock[field];
          }
        }
        // SN 商品以当前在库 ProductSn 为唯一库存明细口径，不能再和
        // T_INVENTORY 的历史汇总行叠加，否则会把同一台机器重复计算。
        storeStockMap[product.product_id] = Object.values(snLocationMap[product.product_id] || {});
      }
    }

    const sortedRows = products.map(p => {
      const inv = invMap[p.product_id] || {
        normal_qty: 0, regular_qty: 0, subsidy_qty: 0, second_qty: 0, display_qty: 0, demo_qty: 0, unsellable_qty: 0, pending_qty: 0, rental_demo_qty: 0
      };
      const stock = Number(p.need_sn) === 1
        ? (snSalesStockMap[p.product_id] || { current: 0, other: 0, total: 0, stores: [], otherStores: [] })
        : (allStockMap[p.product_id] || { current: 0, other: 0, total: 0, stores: [], otherStores: [] });
      const sales = salesMap[p.product_id] || {
        sales_7_qty: 0, sales_30_qty: 0, sales_7_amount: 0, gross_profit_7: 0, avg_gross_profit_7: 0, max_gross_profit_7: 0, gross_margin_7: 0
      };
      const distributorInventory = summarizeDistributorInventory(
        storeStockMap[p.product_id] || stock.stores || []
      );
      return {
        product_id: p.product_id,
        category: p.category || '',
        product_name: p.name || '',
        spec: p.config || '',
        product_code: p.product_code || '',
        manufacturer_code: p.manufacturer_code || '',
        pn_code: p.manufacturer_code || '',
        standard_price: p.ProductPrice ? p.ProductPrice.standard_price : 0,
        retail_price: p.ProductPrice ? p.ProductPrice.retail_price : 0,
        min_sale_price: p.ProductPrice ? p.ProductPrice.min_sale_price : 0,
        cost_price: p.ProductPrice ? p.ProductPrice.cost_price : 0,
        conversion_source_unit_cost: parseConversionCost(p.ProductPrice?.cost_price),
        need_sn: p.need_sn || 0,
        normal_qty: getSummaryNormalQty(p, inv, stock),
        ...distributorInventory,
        regular_qty: inv.regular_qty,
        subsidy_qty: inv.subsidy_qty,
        second_qty: inv.second_qty,
        display_qty: inv.display_qty,
        demo_qty: inv.demo_qty,
        unsellable_qty: inv.unsellable_qty,
        pending_qty: inv.pending_qty,
        rental_demo_qty: inv.rental_demo_qty,
        current_store_stock_qty: stock.current,
        other_store_stock_qty: stock.other,
        total_stock_qty: stock.total,
        // 排序使用销售库库存和全部库存，不能再依赖历史 normal_qty 字段。
        // 对 SN 商品和普通商品统一以销售库汇总结果作为第一排序依据。
        total_inventory_qty: Number(stock.total || 0)
          + Number(inv.display_qty || 0)
          + Number(inv.demo_qty || 0)
          + Number(inv.unsellable_qty || 0)
          + Number(inv.pending_qty || 0)
          + Number(inv.rental_demo_qty || 0),
        current_store_name: stock.currentStore?.store_name || '',
        store_stock_info: storeStockMap[p.product_id]?.length ? storeStockMap[p.product_id] : (stock.stores || []),
        other_store_stock_info: stock.otherStores || [],
        sales_7_qty: sales.sales_7_qty,
        ...(summaryExportMode ? { external_7_qty: sales.external_7_qty ?? 0 } : {}),
        sales_30_qty: sales.sales_30_qty,
        store_sales: (sales.storeSales || []).map(row => ({
          ...row, store_name: salesStoreNames.get(row.store_id)
        })).sort((a, b) => b.sales_7_qty - a.sales_7_qty || b.sales_30_qty - a.sales_30_qty
          || a.store_id.localeCompare(b.store_id)),
        sales_7_amount: sales.sales_7_amount,
        gross_profit_7: sales.gross_profit_7,
        avg_gross_profit_7: sales.avg_gross_profit_7,
        max_gross_profit_7: sales.max_gross_profit_7,
        gross_margin_7: sales.gross_margin_7,
        special_sn_count: specialProductMap[p.product_id] || 0,
        changhong_inventory: supplierInventoryMap.get(String(p.product_id))?.changhong || '-',
        tianjin_inventory: supplierInventoryMap.get(String(p.product_id))?.tianjin || '-',
        supplier_inventory_updated_at: {
          changhong: supplierInventoryMap.get(String(p.product_id))?.changhongUpdatedAt || null,
          tianjin: supplierInventoryMap.get(String(p.product_id))?.tianjinUpdatedAt || null
        },
        _category_order: getProductCategoryOrder(p, categoryOrderMap),
        _category_rank: getInventoryCategoryRank(p.category, p.accessory_type, p.name, p.config),
        _keyword_relevance: -Number(p.get('search_rank') || 0),
        _create_time: p.create_time
      };
    }).sort((a, b) => {
      if (productSearch.tokens(keyword).length) { const relevance = b._keyword_relevance-a._keyword_relevance; if (relevance) return relevance; }
      if (productSearch.tokens(keyword).length) return Number(b.total_stock_qty || 0)-Number(a.total_stock_qty || 0) || String(a.product_id).localeCompare(String(b.product_id));
      const modelCompare = compareInventoryModelRows(a, b, modelFilter);
      if (modelCompare !== 0) return modelCompare;
      const salesStockCompare = Number(b.total_stock_qty || 0) - Number(a.total_stock_qty || 0);
      if (salesStockCompare !== 0) return salesStockCompare;
      const totalInventoryCompare = Number(b.total_inventory_qty || 0) - Number(a.total_inventory_qty || 0);
      if (totalInventoryCompare !== 0) return totalInventoryCompare;
      const keywordRelevanceCompare = Number(b._keyword_relevance || 0) - Number(a._keyword_relevance || 0);
      if (keywordRelevanceCompare !== 0) return keywordRelevanceCompare;
      if (a._category_order !== b._category_order) return a._category_order - b._category_order;
      if (a._category_rank !== b._category_rank) return a._category_rank - b._category_rank;
      return new Date(b._create_time || 0).getTime() - new Date(a._create_time || 0).getTime()
        || String(a.product_id).localeCompare(String(b.product_id));
    });

    const visibleRows = sortedRows.filter(row => {
      if (modelFilter === 'demo') {
        return Number(row.demo_qty) > 0 || Number(row.rental_demo_qty) > 0;
      }
      if (String(stockOnly) !== '1') return true;
      return [row.normal_qty, row.display_qty, row.demo_qty, row.unsellable_qty,
        row.pending_qty, row.rental_demo_qty].some(value => Number(value || 0) > 0);
    });
    const count = visibleRows.length;
    const exportRows = visibleRows.map(({ _category_order, _category_rank, _keyword_relevance, _create_time, ...row }) => row);

    if (summaryExportMode) {
      const primaryPnRows = exportRows.length > 0
        ? await ProductPn.findAll({
          where: {
            product_id: { [Op.in]: exportRows.map(row => row.product_id) },
            is_primary: 1,
            status: 1,
            is_deleted: 0
          },
          attributes: ['product_id', 'pn_code', 'pn_id'],
          order: [['pn_id', 'ASC']],
          raw: true
        })
        : [];
      const primaryPnMap = new Map();
      primaryPnRows.forEach(row => {
        if (!primaryPnMap.has(row.product_id)) primaryPnMap.set(row.product_id, row.pn_code || '');
      });
      const data = buildInventorySummaryExportRows(exportRows, primaryPnMap);
      sendExcel(ctx, data, ['产品类型', '产品名称', 'PN', '定价', '库存', '艾诺云总库存', '艾诺志兴总库存', '佳华库存', '汇一库存', '近7天销量', '近7天外调数量', '近30天销量'],
        `库存简表_${new Date().toISOString().slice(0, 10)}.xlsx`, '库存简表');
      return;
    }

    if (exportMode) {
      const storeExportRows = buildStoreInventoryExportRows(exportRows);
      const data = storeExportRows.map(row => ({
        '\u95e8\u5e97\u7f16\u53f7': row.store_id || '',
        门店: row.store_name || '',
        类别: row.category || '',
        商品名称: row.product_name || '',
        产品配置: row.spec || '',
        PN: row.pn_code || row.manufacturer_code || '',
        销售定价: Number(row.standard_price || 0),
        销售仓: Number(row.normal_qty || 0),
        正规货: Number(row.regular_qty || 0),
        国补货: Number(row.subsidy_qty || 0),
        纯二手货: Number(row.second_qty || 0),
        铺货仓库存: Number(row.display_qty || 0),
        样品仓库存: Number(row.demo_qty || 0),
        不可售库存: Number(row.unsellable_qty || 0),
        占用仓库存: Number(row.pending_qty || 0),
        租赁样机仓库存: Number(row.rental_demo_qty || 0),
        当前门店库存: Number(row.current_store_stock_qty || 0),
        其他门店库存: Number(row.other_store_stock_qty || 0),
        总库存: Number(row.total_stock_qty || 0),
        艾诺云总库存: Number(row.aino_yun_inventory_qty_total || 0),
        艾诺志兴总库存: Number(row.aino_zhixing_inventory_qty_total || 0),
        佳华库存: row.changhong_inventory || '-',
        汇一库存: row.tianjin_inventory || '-',
        近7天销量: Number(row.sales_7_qty || 0),
        近7天外调数量: Number(row.external_7_qty ?? 0),
        近30天销量: Number(row.sales_30_qty || 0)
      }));
      sendExcel(ctx, data, [
        '\u95e8\u5e97\u7f16\u53f7',
        '门店', '类别', '商品名称', '产品配置', 'PN', '销售定价',
        '销售仓', '正规货', '国补货', '纯二手货', '铺货仓库存', '样品仓库存',
        '不可售库存', '占用仓库存', '租赁样机仓库存', '当前门店库存', '其他门店库存', '总库存', '艾诺云总库存', '艾诺志兴总库存',
        '佳华库存', '汇一库存', '近7天销量', '近7天外调数量', '近30天销量'
      ], `库存汇总_${new Date().toISOString().slice(0, 10)}.xlsx`, '库存汇总');
      return;
    }

    const currentPage = Math.max(Number(page) || 1, 1);
    const currentPageSize = Math.max(Number(pageSize) || 20, 1);
    const rows = exportRows.slice((currentPage - 1) * currentPageSize, currentPage * currentPageSize);

    ctx.body = formatPaginatedResult(rows, { page, pageSize, count });
  } catch (error) {
    console.error('Error in getList:', error);
    throw error;
  }
}

async function exportList(ctx) {
  ctx.state.inventoryExportMode = true;
  return getList(ctx);
}

async function exportSummaryList(ctx) {
  ctx.state.inventorySummaryExportMode = true;
  return getList(ctx);
}

async function createSummaryExportTicket(ctx) {
  const token = String(ctx.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!token) ctx.throw(401, '未登录，请先登录');
  ctx.body = { code: 0, data: { ticket: issueDownloadTicket(token) } };
}

async function exportSnInventoryList(ctx) {
  ctx.state.inventoryExportMode = true;
  return getSnInventoryList(ctx);
}

/**
 * 查看序列号 - 仅用于需要SN管理的商品
 */
async function getSnList(ctx) {
  try {
    const { productId, storeId, currentStoreId, status, snCode, page = 1, pageSize = 20 } = ctx.query;
    const user = ctx.state.user;

    // 调拨出库需要读取调出门店的 SN，不应再次套用账号的普通门店查询权限。
    const where = { is_deleted: 0 };
    if (productId) where.product_id = productId;

    if (isTransferScope(ctx) && storeId) {
      await assertTransferStoreScope(ctx, storeId);
      where.store_id = storeId;
    } else if (storeId) {
      const readableStoreIds = await resolveAllReadableStoreIds(user);
      const allowedStoreIds = readableStoreIds.map(String);
      where.store_id = !readableStoreIds.includes('*') && !allowedStoreIds.includes(String(storeId))
        ? '__NO_STORE__'
        : storeId;
    } else {
      const readableStoreIds = await resolveAllReadableStoreIds(user);
      const whereStore = {};
      if (!readableStoreIds.includes('*')) whereStore.store_id = readableStoreIds;
      const stores = await Store.findAll({ where: whereStore });
      const storeIds = stores.map(s => s.store_id);
      where.store_id = { [Op.in]: storeIds };
    }

    if (status) where.status = status;
    if (snCode) where.sn_code = { [Op.like]: `%${snCode}%` };

    const { count, rows } = await ProductSn.findAndCountAll({
      where,
      order: buildSnListBusinessOrder(),
      ...paginate({}, { page, pageSize })
    });

    const productIds = [...new Set(rows.map(row => row.product_id).filter(Boolean))];
    const storeIds = [...new Set(rows.map(row => row.store_id).filter(Boolean))];
    const locationIds = [...new Set(rows.map(row => row.location_id).filter(Boolean))];
    const [products, stores, locations] = await Promise.all([
      productIds.length
        ? Product.findAll({
          where: { product_id: { [Op.in]: productIds } },
          attributes: ['product_id', 'name', 'category', 'config', 'brand', 'series', 'model', 'need_sn'],
          include: [{ model: ProductPrice, attributes: ['standard_price', 'retail_price', 'min_sale_price'] }]
        })
        : [],
      storeIds.length
        ? Store.findAll({ where: { store_id: { [Op.in]: storeIds } }, attributes: ['store_id', 'name', 'region_id'] })
        : [],
      locationIds.length
        ? Location.findAll({ where: { location_id: { [Op.in]: locationIds } }, attributes: ['location_id', 'name', 'type'] })
        : []
    ]);
    const productMap = new Map(products.map(product => [String(product.product_id), product]));
    const storeMap = new Map(stores.map(store => [String(store.store_id), store]));
    const locationMap = new Map(locations.map(location => [String(location.location_id), location]));
    rows.forEach(sn => {
      sn.dataValues.Product = productMap.get(String(sn.product_id)) || null;
      sn.dataValues.Store = storeMap.get(String(sn.store_id)) || null;
      sn.dataValues.Location = locationMap.get(String(sn.location_id)) || null;
    });

    const stockMap = await buildSalesStockMap(productIds, currentStoreId || storeId || '');
    const salesMap = await buildSalesCountMap(productIds);

    const flatRows = rows.map(row => {
      const data = row.toJSON();
      const price = data.Product?.ProductPrice || {};
      const stock = stockMap[data.product_id] || { current: 0, other: 0, total: 0 };
      const sales = salesMap[data.product_id] || { sales_7_qty: 0, sales_30_qty: 0 };
      const originalInboundTime = resolveOriginalInboundTime(data.original_inbound_time, data.inbound_time);
      const statusChangeTime = data.update_time || data.inbound_time || null;
      return {
        ...data,
        original_inbound_time: originalInboundTime,
        inbound_time: originalInboundTime,
        status_change_time: statusChangeTime,
        status_duration_days: calculateStockAgeDays(statusChangeTime),
        stock_age_days: calculateStockAgeDays(originalInboundTime),
        status_label: getSnStatusLabel(data.status),
        statusText: getSnStatusLabel(data.status),
        product_name: data.Product?.name || '',
        name: data.Product?.name || '',
        category: data.Product?.category || '',
        config: data.Product?.config || '',
        spec: data.Product?.config || '',
        brand: data.Product?.brand || '',
        series: data.Product?.series || '',
        model: data.Product?.model || '',
        standard_price: price.standard_price || 0,
        retail_price: price.retail_price || 0,
        min_sale_price: price.min_sale_price || 0,
        settlement_price: price.retail_price || price.standard_price || 0,
        need_sn: data.Product?.need_sn || 0,
        current_store_stock_qty: stock.current,
        other_store_stock_qty: stock.other,
        total_stock_qty: stock.total,
        current_store_name: stock.currentStore?.store_name || '',
        store_stock_info: stock.stores || [],
        other_store_stock_info: stock.otherStores || [],
        sales_7_qty: sales.sales_7_qty,
        sales_30_qty: sales.sales_30_qty,
        stock_qty: currentStoreId || storeId ? stock.current : stock.total,
        stock_rank: stock.current > 0 ? 0 : (stock.total > 0 ? 1 : 2),
        store_name: data.Store?.name || '',
        location_name: data.Location?.name || '未指定库位',
        location_type: data.Location?.type || data.inventory_type || '',
        inventory_type: data.inventory_type || data.Location?.type || ''
      };
    });

    ctx.body = formatPaginatedResult(flatRows, { page, pageSize, count });
  } catch (error) {
    console.error('Error in getSnList:', error);
    throw error;
  }
}

async function updateSn(ctx) {
  ctx.throw(409, 'SN码不能直接修改，请先发起SN修改申请并等待admin或boss审批');
  /*
   * 保留旧实现仅用于兼容历史代码引用；正式入口已经迁移到
   * POST /inventory/sn-change-applications，不能绕过审批直接写入SN。
   */
  try {
    const { snId } = ctx.params;
    const { newSnCode } = ctx.request.body;
    const user = ctx.state?.staff || {};

    if (!newSnCode || normalizeSnCode(newSnCode) === '') {
      ctx.throw(400, '新SN码不能为空');
    }

    const sn = await ProductSn.findByPk(snId);
    if (!sn) {
      ctx.throw(404, 'SN记录不存在');
    }

    const exists = await ProductSn.findOne({
      where: {
        pn_code: sn.pn_code || '',
        sn_code: normalizeSnCode(newSnCode),
        is_deleted: 0
      }
    });
    if (exists && exists.sn_id !== snId) {
      ctx.throw(400, `SN码 [${newSnCode}] 已被使用`);
    }

    const oldSnCode = sn.sn_code;

    await SnLog.create({
      log_id: generateUUID(),
      sn_id: snId,
      sn_code: normalizeSnCode(newSnCode),
      old_sn_code: oldSnCode,
      product_id: sn.product_id,
      product_name: sn.product_name || '',
      store_id: sn.store_id,
      action: 'modify_sn',
      remark: `SN码由 ${oldSnCode} 修改为 ${normalizeSnCode(newSnCode)}`,
      create_user: user.name || user.phone || '-'
    });

    await sn.update({ sn_code: normalizeSnCode(newSnCode) });

    ctx.body = { code: 0, message: 'SN码修改成功' };
  } catch (err) {
    if (err.status) ctx.throw(err.status, err.message);
    console.error('updateSn error:', err);
    ctx.throw(500, '修改SN失败');
  }
}

function validateSnLocationAdjustment({ sn, storeId, locationId, targetLocation, oldLocation }) {
  if (!storeId) return { status: 400, message: '门店不能为空' };
  if (!locationId) return { status: 400, message: '目标库位不能为空' };
  if (!sn) return { status: 404, message: 'SN记录不存在' };
  if (String(sn.store_id || '') !== String(storeId)) {
    return { status: 403, message: '只能调整SN所在门店的库位' };
  }
  if (sn.status !== 'in_stock') {
    return { status: 409, message: '只有在库SN可以调整库位' };
  }
  if ((isSpecialWarehouse(oldLocation?.type) || isSpecialWarehouse(sn.inventory_type))
    && !isSpecialWarehouse(targetLocation?.type)) {
    return { status: 409, message: '特殊仓SN只能在特殊仓流转，进入其他仓请先完成采购转换' };
  }
  if (!targetLocation) {
    return { status: 400, message: '目标库位不存在、已停用或不属于当前门店' };
  }
  return null;
}

/**
 * 同门店调整 SN 库位。
 * 只变更库位，不改变门店、库存数量或 SN 状态。
 */
async function adjustSnLocation(ctx) {
  const t = await sequelize.transaction();
  try {
    const { snId } = ctx.params;
    const body = ctx.request.body || {};
    const storeId = String(body.storeId || body.store_id || '').trim();
    const locationId = String(body.locationId || body.location_id || '').trim();
    const user = ctx.state.user || ctx.state.staff || {};

    if (!storeId) ctx.throw(400, '门店不能为空');
    if (!locationId) ctx.throw(400, '目标库位不能为空');
    assertStoreVisible(ctx, storeId);

    const sn = await ProductSn.findOne({
      where: { sn_id: snId, is_deleted: 0 },
      transaction: t,
      lock: t.LOCK.UPDATE
    });
    const targetLocation = await Location.findOne({
      where: { location_id: locationId, store_id: storeId, status: 1 },
      transaction: t
    });
    if (!sn) ctx.throw(404, 'SN记录不存在');
    const oldLocationId = String(sn.location_id || '');
    if (oldLocationId === locationId) {
      await t.commit();
      ctx.body = { code: 0, message: 'SN已在目标库位，无需调整' };
      return;
    }

    const oldLocation = oldLocationId
      ? await Location.findOne({
          where: { location_id: oldLocationId, store_id: storeId },
          transaction: t
        })
      : null;

    const validationError = validateSnLocationAdjustment({ sn, storeId, locationId, targetLocation, oldLocation });
    if (validationError) ctx.throw(validationError.status, validationError.message);

    await assertSnEligible(sn, { transaction: t, movement: true, targetLocation, targetStoreId: storeId });
    const targetInventoryType = await moveSnInventoryAggregate({
      sn,
      storeId,
      oldLocationId,
      oldLocation,
      targetLocation,
      transaction: t
    });
    await sn.update({ location_id: locationId, inventory_type: targetInventoryType }, { transaction: t });
    if (isSpecialWarehouse(targetInventoryType)) {
      await SnLog.create({ log_id: generateUUID(), sn_id: sn.sn_id, sn_code: sn.sn_code,
        product_id: sn.product_id, store_id: storeId, action: 'special_warehouse_flow',
        remark: JSON.stringify({ toType: targetInventoryType, locationId }), create_user: user.name || user.staffId }, { transaction: t });
    }
    await SnLog.create({
      log_id: generateUUID(),
      sn_id: sn.sn_id,
      sn_code: sn.sn_code,
      product_id: sn.product_id,
      product_name: sn.product_name || '',
      store_id: storeId,
      action: 'location_adjust',
      remark: `同门店库位调整：${oldLocation?.name || '未指定库位'} → ${targetLocation.name}`,
      create_user: user.name || user.staffId || user.phone || '-'
    }, { transaction: t });

    await t.commit();
    ctx.body = {
      code: 0,
      data: {
        snId: sn.sn_id,
        storeId,
        locationId,
        locationName: targetLocation.name
      },
      message: '库位调整成功'
    };
  } catch (err) {
    await t.rollback();
    if (err.status) ctx.throw(err.status, err.message);
    console.error('adjustSnLocation error:', err);
    ctx.throw(500, '调整库位失败');
  }
}

/**
 * SN 生命周期追踪。
 * 以 T_PRODUCT_SN 为当前事实记录，再用 SN_ID 和当前/历史 SN_CODE 关联业务明细。
 * 这样可以兼容旧数据中入库明细未回写 SN_ID、以及 SN 修改后的历史单据。
 */
async function snTrace(ctx) {
  try {
    const requestedSnCode = normalizeSnCode(ctx.params.snCode || '');
    const requestedPnCode = String(ctx.query.pnCode || '').trim();
    const requestedSnId = String(ctx.query.snId || '').trim();
    if (!requestedSnCode) ctx.throw(400, 'SN码不能为空');

    const timeline = [];
    const timelineKeys = new Set();
    const { traceLogs } = require('../../utils/snTraceEvents');
    const traceUser = ctx.state.user || {};
    const emptyFilterValue = '__sn_trace_empty__';
    const uniqueValues = values => [...new Set((values || [])
      .filter(value => value !== null && value !== undefined && String(value).trim() !== '')
      .map(value => String(value).trim()))];
    const toHex = value => Buffer.from(String(value), 'utf8').toString('hex').toUpperCase();
    const snCodeHex = value => toHex(String(value).trim().toUpperCase());
    const snMatch = (alias, snIdColumn, snCodeColumn) => requestedSnId
      ? `BINARY ${alias}.${snIdColumn} = BINARY :requestedSnId`
      : `(BINARY HEX(CAST(${alias}.${snIdColumn} AS BINARY)) IN (:snIdsHex) OR BINARY HEX(CAST(UPPER(TRIM(${alias}.${snCodeColumn})) AS BINARY)) IN (:snCodesHex))`;
    const replacementsFor = (snIds, snCodes) => ({
      snIdsHex: (snIds.length ? snIds : [emptyFilterValue]).map(toHex),
      snCodesHex: [...new Set((snCodes.length ? snCodes : [requestedSnCode]).map(snCodeHex))],
      requestedSnId
    });

    const appendReferenceEvent = (event, reference, options = {}) => {
      const canView = options.dealerOnly
        ? isDealerTraceAccount(traceUser) && canViewSnTraceReference(traceUser, reference)
        : canViewSnTraceReference(traceUser, reference);
      if (!canView && !options.summary) return;
      const key = `${event.type}:${reference.ref_id}`;
      if (timelineKeys.has(key)) return;
      timelineKeys.add(key);
      if (!canView) {
        timeline.push({ type: event.type, label: event.label, time: event.time,
          description: options.summary, can_view_order: false });
        return;
      }
      timeline.push({ ...event, ref_type: reference.ref_type, ref_no: reference.ref_no,
        ref_id: reference.ref_id, can_view_order: true });
    };

    const initialLogs = await sequelize.query(
      `SELECT sn_id, sn_code, old_sn_code
       FROM T_SN_LOG
       WHERE BINARY HEX(CAST(UPPER(TRIM(sn_code)) AS BINARY)) = BINARY :snCodeHex
          OR BINARY HEX(CAST(UPPER(TRIM(old_sn_code)) AS BINARY)) = BINARY :snCodeHex`,
      { replacements: { snCodeHex: snCodeHex(requestedSnCode) }, type: sequelize.QueryTypes.SELECT }
    );
    const initialSnIds = requestedSnId ? [requestedSnId] : uniqueValues(initialLogs.map(row => row.sn_id));
    const initialSnCodes = uniqueValues([
      requestedSnCode,
      ...initialLogs.flatMap(row => [row.sn_code, row.old_sn_code])
    ]);

    const snRows = await sequelize.query(
      `SELECT sn.SN_ID AS sn_id, sn.SN_CODE AS sn_code, sn.PN_CODE AS pn_code,
              sn.PRODUCT_ID AS product_id, sn.STATUS AS status, sn.STORE_ID AS store_id,
              sn.INBOUND_TIME AS inbound_time, p.NAME AS product_name, st.NAME AS store_name, st.DISTRIBUTOR_ID AS distributor_id
       FROM T_PRODUCT_SN sn
       LEFT JOIN T_PRODUCT p ON p.PRODUCT_ID = sn.PRODUCT_ID
       LEFT JOIN T_STORE st ON st.STORE_ID = sn.STORE_ID
       WHERE sn.IS_DELETED = 0
         AND ${snMatch('sn', 'SN_ID', 'SN_CODE')}
         ${requestedSnId ? 'AND sn.SN_ID = :requestedSnId' : ''}
         ${requestedPnCode ? 'AND TRIM(sn.PN_CODE) = :pnCode' : ''}
       ORDER BY (sn.STATUS = 'in_stock') DESC, sn.INBOUND_TIME DESC, sn.SN_ID DESC`,
      {
        replacements: {
          ...replacementsFor(initialSnIds, initialSnCodes),
          requestedSnId,
          requestedSnCode,
          ...(requestedPnCode ? { pnCode: requestedPnCode } : {})
        },
        type: sequelize.QueryTypes.SELECT
      }
    );

    const candidates = [...new Map(snRows.map(row => [String(row.sn_id), {
      snId: row.sn_id, snCode: row.sn_code, pnCode: row.pn_code || '', productId: row.product_id,
      productName: row.product_name || '', status: row.status, storeName: row.store_name || '', inboundTime: row.inbound_time
    }])).values()];
    if (!requestedSnId && candidates.length > 1) {
      ctx.body = { code: 0, data: { snCode: requestedSnCode, candidates } };
      return;
    }

    const selected = snRows[0];
    if ((requestedSnId || requestedPnCode) && !selected) ctx.throw(404, '未找到对应商品的序列号');
    if (requestedSnId && normalizeSnCode(selected.sn_code) !== requestedSnCode &&
        !initialLogs.some(row => String(row.sn_id) === String(selected.sn_id))) {
      ctx.throw(404, '该序列号与所选档案不匹配');
    }
    const relevantLogs = initialLogs.filter(row => !selected || !row.sn_id || String(row.sn_id) === String(selected.sn_id));
    const snIds = selected ? [selected.sn_id] : initialSnIds;
    const snCodes = uniqueValues([requestedSnCode, selected?.sn_code, ...relevantLogs.flatMap(row => [row.sn_code, row.old_sn_code])]);
    const replacements = { ...replacementsFor(snIds, snCodes), productId: selected?.product_id || null,
      selectedId: selected?.sn_id || null, selectedPn: selected?.pn_code || null };
    // Prefer the stable identity. Only fall back to text for legacy rows without an SN id.
    const productMatch = alias => !(selected?.product_id) ? '1=1'
      : `(${alias}.product_id = :productId AND (:selectedPn IS NULL OR NULLIF(TRIM(${alias}.pn_code), '') IS NULL OR TRIM(${alias}.pn_code) = :selectedPn))`;
    const lineMatch = alias => selected
      ? `(${alias}.sn_id = :selectedId OR (NULLIF(${alias}.sn_id, '') IS NULL AND ${productMatch(alias)}
        AND HEX(CAST(UPPER(TRIM(${alias}.sn_code)) AS BINARY)) IN (:snCodesHex)))`
      : snMatch(alias, 'sn_id', 'sn_code');

    const traces = await sequelize.query(
      `SELECT log_id, sn_id, sn_code, old_sn_code, action, remark, create_time, create_user,
              (SELECT name FROM T_STORE WHERE store_id = T_SN_LOG.store_id) AS store_name
       FROM T_SN_LOG
       WHERE (sn_id = :selectedId OR ((:selectedId IS NULL OR (NULLIF(sn_id, '') IS NULL AND product_id = :productId))
         AND (HEX(CAST(UPPER(TRIM(sn_code)) AS BINARY)) IN (:snCodesHex)
           OR HEX(CAST(UPPER(TRIM(old_sn_code)) AS BINARY)) IN (:snCodesHex))))
       ORDER BY create_time ASC`,
      { replacements, type: sequelize.QueryTypes.SELECT }
    );
    const logs = traceLogs(traces);

    const inboundItems = await sequelize.query(
      `SELECT ii.sn_id, ii.sn_code, ii.pn_code, i.inbound_no, i.inbound_id,
              i.store_id, i.purchase_request_id, i.source_type, i.source_no,
              s.distributor_id, s.name AS store_name, i.create_time, i.create_user, i.status,
              COALESCE(ii.receive_time, i.receive_time) AS receive_time
       FROM T_INBOUND_ITEM ii
        JOIN T_INBOUND i ON BINARY ii.inbound_id = BINARY i.inbound_id
        LEFT JOIN T_STORE s ON BINARY i.store_id = BINARY s.store_id
       WHERE i.status IN ('completed','returned')
         AND (EXISTS (SELECT 1 FROM T_INBOUND_ITEM_SN link WHERE link.inbound_item_id = ii.item_id
              AND link.inbound_id = ii.inbound_id
              AND (link.sn_id = :selectedId OR (:selectedId IS NULL AND
                HEX(CAST(UPPER(TRIM(link.sn_code)) AS BINARY)) IN (:snCodesHex))))
          OR (NOT EXISTS (SELECT 1 FROM T_INBOUND_ITEM_SN linked
              WHERE linked.inbound_item_id = ii.item_id AND linked.inbound_id = ii.inbound_id)
            AND (${lineMatch('ii')} OR (${productMatch('ii')} AND EXISTS (
            SELECT 1 FROM JSON_TABLE(
              CASE WHEN JSON_VALID(ii.received_sn_codes) THEN ii.received_sn_codes ELSE JSON_ARRAY() END,
              '$[*]' COLUMNS (sn_code VARCHAR(128) PATH '$')
            ) AS received_sn
            WHERE BINARY HEX(CAST(UPPER(TRIM(received_sn.sn_code)) AS BINARY)) IN (:snCodesHex)
          )))))`,
      { replacements, type: sequelize.QueryTypes.SELECT }
    );

    const purchaseRequestIds = uniqueValues(inboundItems.map(row => row.purchase_request_id));
    const purchaseRequestNos = uniqueValues(inboundItems
      .filter(row => !row.purchase_request_id && row.source_type === 'purchase')
      .map(row => row.source_no));
    const purchaseRequests = purchaseRequestIds.length || purchaseRequestNos.length
      ? await sequelize.query(
          `SELECT pr.request_id, pr.request_no, pr.store_id, pr.apply_user,
                  s.distributor_id, pr.create_time
           FROM T_PURCHASE_REQUEST pr
           LEFT JOIN T_STORE s ON BINARY pr.store_id = BINARY s.store_id
           WHERE BINARY pr.request_id IN (:purchaseRequestIds)
              OR BINARY pr.request_no IN (:purchaseRequestNos)`,
          {
            replacements: {
              purchaseRequestIds: purchaseRequestIds.length ? purchaseRequestIds : [emptyFilterValue],
              purchaseRequestNos: purchaseRequestNos.length ? purchaseRequestNos : [emptyFilterValue]
            },
            type: sequelize.QueryTypes.SELECT
          }
        )
      : [];
    const purchaseRequestMap = new Map();
    purchaseRequests.forEach(row => {
      purchaseRequestMap.set(`id:${row.request_id}`, row);
      purchaseRequestMap.set(`no:${row.request_no}`, row);
    });

    const salesReturnNos = uniqueValues(inboundItems
      .filter(row => String(row.source_type || '').toLowerCase() === 'sales_return')
      .map(row => row.source_no));
    const salesReturnRequests = salesReturnNos.length
      ? await sequelize.query(
          `SELECT return_id, return_no, create_user, create_time
           FROM T_SALES_RETURN_REQUEST
           WHERE BINARY return_no IN (:salesReturnNos)`,
          { replacements: { salesReturnNos }, type: sequelize.QueryTypes.SELECT }
        )
      : [];
    const salesReturnMap = new Map(salesReturnRequests.map(row => [String(row.return_no), row]));

    for (const inbound of inboundItems) {
      const request = purchaseRequestMap.get(`id:${inbound.purchase_request_id}`)
        || purchaseRequestMap.get(`no:${inbound.source_no}`);
      const salesReturnRequest = salesReturnMap.get(String(inbound.source_no || ''));
      const initiator = resolveInboundInitiator(inbound, request, salesReturnRequest);
      const inboundSourceType = String(inbound.source_type || '').trim().toUpperCase();
      const isTransferInbound = inboundSourceType === 'TRANSFER';
      const isPurchaseInbound = inboundSourceType === 'PURCHASE' || Boolean(inbound.purchase_request_id) || Boolean(request);
      const inboundEventType = isTransferInbound ? 'transfer_inbound' : (isPurchaseInbound ? 'purchase_inbound' : 'inbound');
      const inboundLabel = isTransferInbound ? '\u8c03\u62e8\u5165\u5e93' : (isPurchaseInbound ? '\u91c7\u8d2d\u5165\u5e93' : '\u5165\u5e93');
      const inboundDescriptionLabel = isTransferInbound ? '\u8c03\u62e8\u5165\u5e93\u5355\u53f7' : (isPurchaseInbound ? '\u91c7\u8d2d\u5165\u5e93\u5355\u53f7' : '\u5165\u5e93\u5355\u53f7');
      const isSalesReturn = inboundSourceType === 'SALES_RETURN';
      const receiptLog = logs.take(['stock_cycle_reentry', 'inbound', 'batch_inbound'], inbound.inbound_no);
      const returnReceipt = isSalesReturn && logs.take(['inbound'], inbound.source_no);
      const transferLog = isTransferInbound && logs.take(['transfer_in_confirm'], inbound.source_no);
      const label = isSalesReturn ? '销售退货入库'
        : receiptLog?.action === 'stock_cycle_reentry' ? (isPurchaseInbound ? '再次采购入库' : '再次入库') : inboundLabel;
      const store = inbound.store_name || '入库完成';
      appendReferenceEvent({
        id: `inbound-${inbound.inbound_id}`,
        type: inboundEventType,
        label,
        description: `${store} · ${inboundDescriptionLabel}: ${inbound.inbound_no}${inbound.pn_code ? `; PN: ${inbound.pn_code}` : ''}`,
        user: transferLog?.create_user || initiator,
        time: inbound.receive_time || transferLog?.create_time || receiptLog?.create_time || returnReceipt?.create_time || inbound.create_time
      }, {
        ref_type: 'inbound', ref_no: inbound.inbound_no, ref_id: inbound.inbound_id,
        store_id: inbound.store_id, distributor_id: inbound.distributor_id,
        creator_names: [initiator]
      }, { dealerOnly: true, summary: store });

      if (request) {
        const requestInitiator = purchaseInitiatorName(request) || initiator;
        appendReferenceEvent({
          id: `purchase-${request.request_id}`,
          type: 'purchase',
          label: '\u91c7\u8d2d\u7533\u8bf7',
          description: `\u91c7\u8d2d\u7533\u8bf7\u5355\u53f7: ${request.request_no}`,
          user: requestInitiator,
          time: request.create_time || inbound.create_time
        }, {
          ref_type: 'purchase_request', ref_no: request.request_no, ref_id: request.request_id,
          store_id: request.store_id, distributor_id: request.distributor_id,
          creator_names: [requestInitiator]
        });
      }
    }

    const orderItems = await sequelize.query(
      `SELECT oi.order_id AS item_order_id, oi.sn_id, oi.sn_code, o.order_no, o.order_id,
              o.store_id, s.distributor_id, s.name AS store_name, o.archive_time, o.create_time, o.create_user,
              sr.return_no AS sales_return_no, sr.status AS sales_return_status, sr.update_time AS sales_return_time
       FROM T_ORDER_ITEM oi
       JOIN T_ORDER o ON BINARY oi.order_id = BINARY o.order_id
       LEFT JOIN T_STORE s ON BINARY o.store_id = BINARY s.store_id
       LEFT JOIN T_SALES_RETURN_REQUEST_ITEM sri ON sri.order_item_id = oi.item_id
       LEFT JOIN T_SALES_RETURN_REQUEST sr ON sr.return_id = sri.return_id AND sr.order_id = o.order_id
         AND sr.status IN ('approved','completed')
       WHERE ${lineMatch('oi')} AND o.is_deleted = 0
         AND o.order_status NOT IN ('draft','voided','已作废','cancelled','rejected')
         AND (o.archive_time IS NOT NULL OR o.order_status IN ('已归档','completed','archived','returned','return_pending','return_inbound','已发起退单申请'))`,
      { replacements, type: sequelize.QueryTypes.SELECT }
    );
    for (const order of orderItems) {
      const initiator = String(order.create_user || '').trim() || '-';
      const store = order.store_name || '销售完成';
      logs.take(['sale'], order.order_no);
      appendReferenceEvent({
        id: `sale-${order.order_id}`, type: 'sale', label: '已销售',
        description: `${store} · 销售单号：${order.order_no}`,
        user: initiator, time: order.archive_time || order.create_time
      }, {
        ref_type: 'sales_order', ref_no: order.order_no, ref_id: order.order_id,
        store_id: order.store_id, distributor_id: order.distributor_id, creator_names: [initiator]
      }, { summary: store });
      if (order.sales_return_no && !timelineKeys.has('refund:' + order.sales_return_no)) {
        timelineKeys.add('refund:' + order.sales_return_no);
        const approval = logs.take(['return'], order.sales_return_no);
        const receipt = inboundItems.find(i => i.source_no === order.sales_return_no);
        const time = approval?.create_time || receipt?.create_time || order.sales_return_time;
        if (time) timeline.push({ type: 'sales_return', label: approval || receipt || order.sales_return_status === 'approved'
          ? '销售退货审批通过' : '销售退货完成', description: order.store_name || '', time, can_view_order: false });
      }
    }

    const returnItems = await sequelize.query(
      `SELECT ri.sn_id, ri.sn_code, rs.return_no, rs.return_id, rs.store_id,
              s.distributor_id, s.name AS store_name, rs.execute_time, rs.create_time, rs.create_user
       FROM T_RETURN_STOCK_ITEM ri
       JOIN T_RETURN_STOCK rs ON BINARY ri.return_id = BINARY rs.return_id
       LEFT JOIN T_STORE s ON BINARY rs.store_id = BINARY s.store_id
       WHERE ${lineMatch('ri')} AND rs.status = 'completed'`,
      { replacements, type: sequelize.QueryTypes.SELECT }
    );
    for (const row of returnItems) {
      const initiator = String(row.create_user || '').trim() || '-';
      const log = logs.take(['return'], row.return_no);
      const store = row.store_name || '退库完成';
      appendReferenceEvent({
        id: `return-${row.return_id}`, type: 'return', label: '采购退库',
        description: `${store} · 退库单号：${row.return_no}`,
        user: initiator, time: row.execute_time || log?.create_time || row.create_time
      }, {
        ref_type: 'return_stock', ref_no: row.return_no, ref_id: row.return_id,
        store_id: row.store_id, distributor_id: row.distributor_id, creator_names: [initiator]
      }, { summary: store });
    }

    const transferItems = await sequelize.query(
      `SELECT ti.sn_id, ti.sn_code, t.transfer_no, t.transfer_id, t.from_store_id,
              t.to_store_id, fs.name AS from_store_name, ts.name AS to_store_name,
              COALESCE(t.distributor_id, fs.distributor_id, ts.distributor_id) AS distributor_id,
              t.apply_user, t.create_time, t.shipping_time, t.receiving_time, t.status AS transfer_status
       FROM T_TRANSFER_ITEM ti
       JOIN T_TRANSFER t ON BINARY ti.transfer_id = BINARY t.transfer_id
       LEFT JOIN T_STORE fs ON BINARY t.from_store_id = BINARY fs.store_id
       LEFT JOIN T_STORE ts ON BINARY t.to_store_id = BINARY ts.store_id
       WHERE ${lineMatch('ti')}`,
      { replacements, type: sequelize.QueryTypes.SELECT }
    );
    for (const row of transferItems) {
      const initiator = String(row.apply_user || '').trim() || '-';
      const route = [row.from_store_name, row.to_store_name].filter(Boolean).join(' → ') || '门店调拨';
      const ref = {
        ref_type: 'transfer_order', ref_no: row.transfer_no, ref_id: row.transfer_id,
        from_store_id: row.from_store_id, to_store_id: row.to_store_id,
        distributor_id: row.distributor_id, creator_names: [initiator]
      };
      const transferStep = (type, label, time, actor) => {
        if (!time) return;
        appendReferenceEvent({
          id: `${type}-${row.transfer_id}`, type, label,
          description: `${route} · 调拨单号：${row.transfer_no}`, user: actor || initiator, time
        }, ref, { summary: route });
      };
      const out = logs.take(['transfer_out_confirm'], row.transfer_no);
      logs.take(['transfer_out'], row.transfer_no);
      const received = logs.take(['transfer_in_confirm'], row.transfer_no);
      const returned = logs.take(['transfer_return'], row.transfer_no);
      transferStep('transfer_out_confirm', '调拨出库', out?.create_time || row.shipping_time, out?.create_user);
      if (!inboundItems.some(i => i.source_no === row.transfer_no && String(i.source_type).toUpperCase() === 'TRANSFER')) {
        transferStep('transfer_in_confirm', '调拨入库', received?.create_time || row.receiving_time, received?.create_user);
      }
      if (returned) transferStep('transfer_return', '调拨退回', returned.create_time, returned.create_user);
      if (!out && !row.shipping_time && !received && !row.receiving_time && !returned) {
        transferStep('transfer', '调拨申请', row.create_time);
      }
    }
    timeline.push(...logs.remaining());

    const snData = snRows[0] || null;
    if (snData && !inboundItems.length && !timeline.length && snData.inbound_time) {
      timeline.push({
        id: `sn-record-${snData.sn_id}`,
        type: 'stock_record',
        label: '\u5df2\u5f52\u6863',
        description: `PN: ${snData.pn_code || '-'}; \u8bb0\u5f55\u65f6\u95f4: ${snData.inbound_time}`,
        user: '-', time: snData.inbound_time
      });
    }
    timeline.push(...await require('./snPolicyTrace').load(sequelize, traceUser, selected));
    timeline.sort((a, b) => new Date(b.time) - new Date(a.time));

    ctx.body = {
      code: 0,
      data: {
        snCode: requestedSnCode,
        currentStatus: snData ? snData.status : 'unknown',
        currentStatusLabel: snData ? getSnStatusLabel(snData.status) : '未知',
        productId: snData?.product_id || '',
        productName: snData?.product_name || '',
        pnCode: snData?.pn_code || '',
        storeId: snData?.store_id || '',
        storeName: snData?.store_name || '',
        timeline
      }
    };
  } catch (err) {
    if (err.status) ctx.throw(err.status, err.message);
    console.error('snTrace error:', err);
    ctx.throw(500, '查询SN追踪记录失败');
  }
}

async function snTraceLegacy(ctx) {
  try {
    const { snCode } = ctx.params;
    const { pnCode } = ctx.query;

    if (!snCode) {
      ctx.throw(400, 'SN码不能为空');
    }

    const timeline = [];
    const timelineKeys = new Set();
    const traceUser = ctx.state.user || {};

    const appendReferenceEvent = (event, reference, options = {}) => {
      const canView = options.dealerOnly
        ? isDealerTraceAccount(traceUser) && canViewSnTraceReference(traceUser, reference)
        : canViewSnTraceReference(traceUser, reference);
      if (!canView) return;

      const key = `${event.type}:${reference.ref_id}`;
      if (timelineKeys.has(key)) return;
      timelineKeys.add(key);
      timeline.push({
        ...event,
        ref_type: reference.ref_type,
        ref_no: reference.ref_no,
        ref_id: reference.ref_id,
        can_view_order: true
      });
    };

    const traces = await sequelize.query(
      `SELECT log_id, sn_code, old_sn_code, action, remark, create_user, create_time
       FROM T_SN_LOG
       WHERE sn_code = :snCode OR old_sn_code = :snCode2
       ORDER BY create_time ASC`,
      {
        replacements: { snCode, snCode2: snCode },
        type: sequelize.QueryTypes.SELECT
      }
    );

    for (const t of traces) {
      timeline.push({
        id: t.log_id,
        type: t.action,
        label: t.action === 'modify_sn' ? 'SN修改' :
               t.action === 'pn_updated' ? 'PN修改' :
               t.action === 'sale' ? '已销售' :
               t.action === 'inbound' ? '入库' :
               t.action === 'return' ? '退库' : t.action,
        description: t.remark || '',
        user: t.create_user || '-',
        time: t.create_time,
        oldSnCode: t.old_sn_code || null
      });
    }

    const inboundItems = await sequelize.query(
      `SELECT ii.sn_code, i.inbound_no, i.inbound_id, i.store_id, i.purchase_request_id,
              s.distributor_id, i.create_time, i.create_user
       FROM T_INBOUND_ITEM ii
       JOIN T_INBOUND i ON ii.inbound_id = i.inbound_id
       LEFT JOIN T_STORE s ON i.store_id = s.store_id
       WHERE ii.sn_code = :snCode`,
      { replacements: { snCode }, type: sequelize.QueryTypes.SELECT }
    );

    for (const ib of inboundItems) {
      appendReferenceEvent(
        {
          id: 'ib-' + ib.inbound_id,
          type: 'inbound',
          label: '入库',
          description: `入库单号: ${ib.inbound_no}`,
          user: ib.create_user || '-',
          time: ib.create_time
        },
        {
          ref_type: 'inbound',
          ref_no: ib.inbound_no,
          ref_id: ib.inbound_id,
          store_id: ib.store_id,
          distributor_id: ib.distributor_id,
          creator_names: [ib.create_user]
        },
        { dealerOnly: true }
      );

      if (ib.purchase_request_id) {
        const purchaseRequests = await sequelize.query(
          `SELECT pr.request_id, pr.request_no, pr.store_id, pr.apply_user,
                  s.distributor_id, pr.create_time
           FROM T_PURCHASE_REQUEST pr
           LEFT JOIN T_STORE s ON pr.store_id = s.store_id
           WHERE pr.request_id = :requestId`,
          {
            replacements: { requestId: ib.purchase_request_id },
            type: sequelize.QueryTypes.SELECT
          }
        );
        for (const request of purchaseRequests) {
          appendReferenceEvent(
            {
              id: 'pr-' + request.request_id,
              type: 'purchase',
              label: '采购订单',
              description: `采购订单号: ${request.request_no}`,
              user: request.apply_user || '-',
              time: request.create_time || ib.create_time
            },
            {
              ref_type: 'purchase_request',
              ref_no: request.request_no,
              ref_id: request.request_id,
              store_id: request.store_id,
              distributor_id: request.distributor_id,
              creator_names: [request.apply_user]
            }
          );
        }
      }
    }

    const orderItems = await sequelize.query(
      `SELECT oi.sn_code, o.order_no, o.order_id, o.store_id,
              s.distributor_id, o.create_time, o.create_user
       FROM T_ORDER_ITEM oi
       JOIN T_ORDER o ON oi.order_id = o.order_id
       LEFT JOIN T_STORE s ON o.store_id = s.store_id
       WHERE oi.sn_code = :snCode`,
      { replacements: { snCode }, type: sequelize.QueryTypes.SELECT }
    );

    for (const ord of orderItems) {
      appendReferenceEvent(
        {
          id: 'ord-' + ord.order_id,
          type: 'sale',
          label: '已销售',
          description: `销售订单号: ${ord.order_no}`,
          user: ord.create_user || '-',
          time: ord.create_time
        },
        {
          ref_type: 'sales_order',
          ref_no: ord.order_no,
          ref_id: ord.order_id,
          store_id: ord.store_id,
          distributor_id: ord.distributor_id,
          creator_names: [ord.create_user]
        }
      );
    }

    const returnItems = await sequelize.query(
      `SELECT ri.sn_code, rs.return_no, rs.return_id, rs.store_id,
              s.distributor_id, rs.create_time, rs.create_user
       FROM T_RETURN_STOCK_ITEM ri
       JOIN T_RETURN_STOCK rs ON ri.return_id = rs.return_id
       LEFT JOIN T_STORE s ON rs.store_id = s.store_id
       WHERE ri.sn_code = :snCode`,
      { replacements: { snCode }, type: sequelize.QueryTypes.SELECT }
    );

    for (const rt of returnItems) {
      appendReferenceEvent(
        {
          id: 'rt-' + rt.return_id,
          type: 'return',
          label: '退库',
          description: `退库单号: ${rt.return_no}`,
          user: rt.create_user || '-',
          time: rt.create_time
        },
        {
          ref_type: 'return_stock',
          ref_no: rt.return_no,
          ref_id: rt.return_id,
          store_id: rt.store_id,
          distributor_id: rt.distributor_id,
          creator_names: [rt.create_user]
        }
      );
    }

    const transferItems = await sequelize.query(
      `SELECT ti.sn_code, t.transfer_no, t.transfer_id, t.from_store_id, t.to_store_id,
              fs.name as from_store_name, ts.name as to_store_name,
              COALESCE(t.distributor_id, fs.distributor_id, ts.distributor_id) as distributor_id,
              t.apply_user, t.create_time, t.status as transfer_status
       FROM T_TRANSFER_ITEM ti
       JOIN T_TRANSFER t ON ti.transfer_id = t.transfer_id
       LEFT JOIN T_STORE fs ON t.from_store_id = fs.store_id
       LEFT JOIN T_STORE ts ON t.to_store_id = ts.store_id
       WHERE ti.sn_code = :snCode`,
      { replacements: { snCode }, type: sequelize.QueryTypes.SELECT }
    );

    for (const tr of transferItems) {
      appendReferenceEvent(
        {
          id: 'tr-' + tr.transfer_id,
          type: 'transfer',
          label: '调拨' + (tr.transfer_status === 'completed' ? '（已完成）' : '（进行中）'),
          description: `${tr.from_store_name || tr.from_store_id} → ${tr.to_store_name || tr.to_store_id}，单号：${tr.transfer_no}`,
          user: tr.apply_user || '-',
          time: tr.create_time
        },
        {
          ref_type: 'transfer_order',
          ref_no: tr.transfer_no,
          ref_id: tr.transfer_id,
          from_store_id: tr.from_store_id,
          to_store_id: tr.to_store_id,
          distributor_id: tr.distributor_id,
          creator_names: [tr.apply_user]
        }
      );
    }

    timeline.sort((a, b) => new Date(b.time) - new Date(a.time));

    const snWhere = { sn_code: snCode, is_deleted: 0 };
    if (pnCode) {
      snWhere.pn_code = pnCode;
    }

    const sn = await ProductSn.findOne({
      where: snWhere,
      include: [
        { model: Product, attributes: ['name'] },
        { model: Store, attributes: ['store_id', 'name'] }
      ]
    });
    const snData = sn ? sn.toJSON() : null;

    ctx.body = {
      code: 0,
      data: {
        snCode,
        currentStatus: snData ? snData.status : 'unknown',
        currentStatusLabel: snData ? getSnStatusLabel(snData.status) : '未知',
        productId: snData ? snData.product_id : '',
        productName: snData ? (snData.product_name || snData.Product?.name || '') : '',
        storeId: snData ? snData.store_id : '',
        storeName: snData ? (snData.Store?.name || '') : '',
        timeline
      }
    };
  } catch (err) {
    if (err.status) ctx.throw(err.status, err.message);
    console.error('snTrace error:', err);
    ctx.throw(500, '查询SN追踪失败');
  }
}

/**
 * 入库单列表
 */
function parseInboundSnCodes(value) {
  if (Array.isArray(value)) return value.map(code => String(code || '').trim()).filter(Boolean);
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed)
      ? parsed.map(code => String(code || '').trim()).filter(Boolean)
      : [];
  } catch (_) {
    return String(value).split(/[,\s]+/).map(code => code.trim()).filter(Boolean);
  }
}

function enrichInboundItemProgress(item, inboundStatus, isPurchase = true) {
  const data = item?.dataValues || item || {};
  const totalQuantity = Math.max(Number(data.quantity || 0), 0);
  const storedReceived = Math.max(Number(data.received_quantity || 0), 0);
  const receivedQuantity = !isPurchase && inboundStatus === 'completed' ? Math.max(totalQuantity, storedReceived) : Math.min(totalQuantity, storedReceived);
  const snCodes = parseInboundSnCodes(data.received_sn_codes);
  if (snCodes.length === 0 && data.sn_code) snCodes.push(String(data.sn_code).trim());
  data.received_quantity = receivedQuantity;
  data.remaining_quantity = ['pending', 'completed'].includes(inboundStatus)
    ? Math.max(totalQuantity - receivedQuantity, 0)
    : 0;
  data.sn_codes = snCodes;
  return data;
}

function inboundItemDisplayQuantity(item, inboundStatus) {
  return inboundStatus === 'pending'
    ? Math.max(Number(item.remaining_quantity ?? item.quantity ?? 0), 0)
    : Math.max(Number(item.quantity || 0), 0);
}

async function getInboundList(ctx) {
  try {
    const { storeId, status, inboundNo, sourceNo, counterpartyName, page = 1, pageSize = 20 } = ctx.query;

    const where = { [Op.and]: [buildNonTransferInboundCondition()] };
    if (storeId) {
      const allowedStoreIds = (ctx.state.user.accessibleStoreIds || []).map(String);
      if (!allowedStoreIds.includes('*') && !allowedStoreIds.includes(String(storeId))) {
        ctx.throw(403, '无权访问该门店入库记录');
      }
      where.store_id = storeId;
    } else if (!ctx.state.user.accessibleStoreIds.includes('*')) where.store_id = ctx.state.user.accessibleStoreIds;
    if (status === 'partially_received' || status === 'partial') {
      where.status = 'pending';
      where[Op.and].push(Sequelize.literal('EXISTS (SELECT 1 FROM T_INBOUND_ITEM progress_item WHERE progress_item.INBOUND_ID = Inbound.INBOUND_ID AND progress_item.RECEIVED_QUANTITY > 0)'));
    } else if (status) where.status = status;
    if (inboundNo) where.inbound_no = { [Op.like]: `%${String(inboundNo).trim()}%` };
    if (sourceNo) where.source_no = { [Op.like]: `%${String(sourceNo).trim()}%` };
    if (counterpartyName) {
      const requests = await PurchaseRequest.findAll({ attributes: ['request_no'], include: [{ model: Supplier, attributes: [], where: { name: { [Op.like]: `%${String(counterpartyName).trim()}%` } }, required: true }] });
      where.source_no = { [Op.in]: requests.map(item => item.request_no) };
    }

    const { count, rows } = await Inbound.findAndCountAll({
      where,
      order: buildPendingFirstOrder(sequelize, {
        statusColumn: 'Inbound.status',
        pendingStatuses: ['pending'],
        dateColumns: ['Inbound.create_time'],
        idColumn: 'Inbound.inbound_id'
      }),
      ...paginate({}, { page, pageSize })
    });

    for (const inbound of rows) {
      const items = await InboundItem.findAll({ where: { inbound_id: inbound.inbound_id } });
      const store = await Store.findByPk(inbound.store_id);
      items.forEach(item => enrichInboundItemProgress(item, inbound.status, String(inbound.source_type || '').toLowerCase() === 'purchase' || Boolean(inbound.purchase_request_id)));
      inbound.dataValues.items = items;
      inbound.dataValues.Store = store;
    }

    await attachPurchaseInitiatorNames(rows);
    const sourceNos = rows.map(row => row.source_no).filter(Boolean);
    if (sourceNos.length) {
      const requests = await PurchaseRequest.findAll({ where: { request_no: { [Op.in]: sourceNos } }, attributes: ['request_no','express_no','freight_platform_name'], include: [{ model: Supplier, attributes: ['name'] }] });
      const byNumber = new Map(requests.map(request => [request.request_no, request]));
      rows.forEach(row => {
        const request = byNumber.get(row.source_no);
        row.dataValues.supplier_name = request?.Supplier?.name || '';
        row.dataValues.express_no = request?.express_no || null;
        row.dataValues.freight_platform_name = request?.freight_platform_name || null;
      });
    }

    const allProductIds = [];
    rows.forEach(row => {
      if (row.dataValues.items && row.dataValues.items.length > 0) {
        row.dataValues.items.forEach(item => {
          if (item.product_id) allProductIds.push(item.product_id);
        });
      }
    });

    const products = await Product.findAll({
      where: { product_id: { [Op.in]: [...new Set(allProductIds)] } }
    });
    const productMap = new Map();
    products.forEach(p => productMap.set(p.product_id, p));

    const formattedRows = rows.map(row => {
      const result = row.toJSON();
      result.Store = row.dataValues.Store;
      result.items = row.dataValues.items.map(item => {
        const data = item.toJSON ? item.toJSON() : item;
        return {
          ...data,
          original_quantity: Number(data.quantity || 0),
          quantity: inboundItemDisplayQuantity(data, result.status)
        };
      });
      result.store_name = result.Store?.name || '';
      result.counterparty_name = result.supplier_name || '';

      if (result.items && result.items.length > 0) {
        const itemsSummary = result.items.map(item => {
          let productName = item.product_name;
          if (!productName || productName.trim() === '') {
            const product = productMap.get(item.product_id);
            if (product) productName = product.name;
          }
          return `${productName || '未知商品'} x${item.quantity}`;
        });
        result.items_summary = itemsSummary.join('、');
      } else {
        result.items_summary = '';
      }
      Object.assign(result,supplierReturnEligibility(result));
      return receiptProgress.attach(result);
    });

    ctx.body = formatPaginatedResult(formattedRows, { page, pageSize, count });
  } catch (error) {
    console.error('Error in getInboundList:', error);
    throw error;
  }
}

/**
 * 获取入库单详情
 */
async function assertDistributorInboundTraceAccess(ctx, inbound) {
  const user = ctx.state.user || {};
  if (!isDistributorAccount(user)) {
    ctx.throw(403, '仅经销商账号可以查看SN关联入库单');
  }
  if (getUserRoles(user).includes('boss')) return;
  if (!accessibleDistributorIds(user).length) {
    ctx.throw(403, '当前账号未绑定经销商');
  }
  const store = await Store.findOne({
    where: { store_id: inbound.store_id, is_deleted: 0 },
    attributes: ['store_id', 'distributor_id']
  });
  if (!store || !canAccessDistributor(user, store.distributor_id)) {
    ctx.throw(403, '无权查看该入库单');
  }
}

function purchaseInitiatorName(request) {
  return String(request?.apply_user || request?.submit_user || '').trim();
}

function salesReturnRequesterName(request) {
  return String(request?.create_user || request?.createUser || '').trim();
}

function resolveInboundInitiator(inbound, purchaseRequest, salesReturnRequest, transfer) {
  const sourceType = String(inbound?.source_type || '').toLowerCase();
  if (sourceType === 'sales_return') {
    return salesReturnRequesterName(salesReturnRequest || purchaseRequest) || String(inbound?.create_user || '').trim() || '-';
  }
  if (sourceType === 'purchase' || inbound?.purchase_request_id) {
    return purchaseInitiatorName(purchaseRequest) || String(inbound?.create_user || '').trim() || '-';
  }
  if (sourceType === 'transfer') {
    return String(transfer?.apply_user || inbound?.create_user || '').trim() || '-';
  }
  return String(inbound?.create_user || '').trim() || '-';
}

function resolveSnTraceLogUser(row, initiatorByReference) {
  const remark = String(row?.remark || '');
  for (const [referenceNo, initiator] of initiatorByReference.entries()) {
    if (referenceNo && initiator && remark.includes(referenceNo)) return initiator;
  }
  return String(row?.create_user || '').trim() || '-';
}

async function attachPurchaseInitiatorNames(inbounds) {
  const requestIds = [...new Set((inbounds || [])
    .map(inbound => inbound.purchase_request_id)
    .filter(Boolean)
    .map(String))];
  const requestNos = [...new Set((inbounds || [])
    .filter(inbound => String(inbound.source_type || '').toLowerCase() === 'purchase')
    .map(inbound => inbound.source_no)
    .filter(Boolean)
    .map(String))];
  const salesReturnNos = [...new Set((inbounds || [])
    .filter(inbound => String(inbound.source_type || '').toLowerCase() === 'sales_return')
    .map(inbound => inbound.source_no)
    .filter(Boolean)
    .map(String))];
  const conditions = [];
  if (requestIds.length) conditions.push({ request_id: { [Op.in]: requestIds } });
  if (requestNos.length) conditions.push({ request_no: { [Op.in]: requestNos } });
  const [requests, salesReturnRequests] = await Promise.all([
    conditions.length
      ? PurchaseRequest.findAll({
          where: { [Op.or]: conditions },
          attributes: ['request_id', 'request_no', 'apply_user', 'submit_user']
        })
      : Promise.resolve([]),
    salesReturnNos.length
      ? SalesReturnRequest.findAll({
          where: { return_no: { [Op.in]: salesReturnNos } },
          attributes: ['return_no', 'create_user']
        })
      : Promise.resolve([])
  ]);

  const requestMap = new Map();
  requests.forEach(request => {
    const data = request.toJSON ? request.toJSON() : request;
    if (data.request_id) requestMap.set(`id:${String(data.request_id)}`, data);
    if (data.request_no) requestMap.set(`no:${String(data.request_no)}`, data);
  });
  const salesReturnMap = new Map();
  salesReturnRequests.forEach(request => {
    const data = request.toJSON ? request.toJSON() : request;
    if (data.return_no) salesReturnMap.set(String(data.return_no), data);
  });

  (inbounds || []).forEach(inbound => {
    const sourceType = String(inbound.source_type || '').toLowerCase();
    if (sourceType === 'sales_return') {
      const returnRequest = salesReturnMap.get(String(inbound.source_no || ''));
      if (!returnRequest) return;
      const name = salesReturnRequesterName(returnRequest);
      inbound.dataValues.purchase_initiator_name = name;
      inbound.dataValues.purchase_applicant_name = name;
      return;
    }
    const request = (inbound.purchase_request_id && requestMap.get(`id:${String(inbound.purchase_request_id)}`)) ||
      (inbound.source_no && requestMap.get(`no:${String(inbound.source_no)}`));
    if (!request) return;
    const name = purchaseInitiatorName(request);
    inbound.dataValues.purchase_initiator_name = name;
    inbound.dataValues.purchase_applicant_name = name;
  });
  return inbounds;
}

async function getInboundDetailById(ctx, inboundId, { distributorTrace = false } = {}) {
  try {
    const inbound = await Inbound.findByPk(inboundId);
    if (!inbound) ctx.throw(404, '入库单不存在');
    if (distributorTrace) await assertDistributorInboundTraceAccess(ctx, inbound);
    else assertStoreVisible(ctx, inbound.store_id);

    const items = await InboundItem.findAll({ where: { inbound_id: inboundId } });
    const store = await Store.findByPk(inbound.store_id);
    items.forEach(item => enrichInboundItemProgress(item, inbound.status, String(inbound.source_type || '').toLowerCase() === 'purchase' || Boolean(inbound.purchase_request_id)));
    const locationIds = items.map(item => item.location_id).filter(Boolean);
    const locations = locationIds.length
      ? await Location.findAll({ where: { location_id: { [Op.in]: locationIds } }, attributes: ['location_id', 'name'] })
      : [];
    const locationMap = new Map(locations.map(location => [location.location_id, location.name]));
    inbound.dataValues.items = items.map(i => i.toJSON());
    inbound.dataValues.Store = store ? store.toJSON() : null;

    const result = inbound.toJSON();
    result.store_name = result.Store?.name || '';
    result.receive_user = result.receive_user || (result.status === 'completed' ? result.create_user : '');
    result.receive_time = result.receive_time || (result.status === 'completed' ? result.update_time : null);

    const isSalesReturnInbound = String(inbound.source_type || '').toLowerCase() === 'sales_return';
    const purchaseWhere = !isSalesReturnInbound && inbound.purchase_request_id
      ? { request_id: inbound.purchase_request_id }
      : !isSalesReturnInbound && inbound.source_no
        ? { request_no: inbound.source_no }
        : null;
    const purchaseRequest = purchaseWhere
      ? await PurchaseRequest.findOne({
          where: purchaseWhere,
          attributes: ['request_id', 'request_no', 'apply_user', 'submit_user', 'supplier_id'],
          include: [{ model: Supplier, attributes: ['supplier_id', 'name'] }]
        })
      : null;
    const salesReturnRequest = isSalesReturnInbound && inbound.source_no
      ? await SalesReturnRequest.findOne({
          where: { return_no: inbound.source_no },
          attributes: ['return_no', 'create_user']
        })
      : null;
    const purchaseRequestItems = purchaseRequest
      ? await PurchaseRequestItem.findAll({
          where: { request_id: purchaseRequest.request_id },
          attributes: ['item_id', 'product_id', 'pn_code', 'unit_price', 'rebate_deduction'],
          raw: true
        })
      : [];
    const purchaseItemMap = new Map(purchaseRequestItems.map(item => [String(item.item_id), item]));
    if (purchaseRequest || salesReturnRequest) {
      const initiator = salesReturnRequest
        ? salesReturnRequesterName(salesReturnRequest)
        : purchaseInitiatorName(purchaseRequest);
      result.purchase_initiator_name = initiator;
      result.purchase_applicant_name = initiator;
    }
    result.purchase_source = {
      request_id: purchaseRequest?.request_id || inbound.purchase_request_id || '',
      request_no: purchaseRequest?.request_no || inbound.source_no || '',
      supplier_id: purchaseRequest?.supplier_id || '',
      supplier_name: purchaseRequest?.Supplier?.name || '',
      source_type: inbound.source_type || '',
      source_no: inbound.source_no || ''
    };

    if (result.items && result.items.length > 0) {
      const productIds = result.items.map(item => item.product_id).filter(id => id);
      const products = await Product.findAll({
        where: { product_id: { [Op.in]: productIds } }
      });
      const productMap = new Map();
      products.forEach(p => productMap.set(p.product_id, p));

      result.items = result.items.map(item => {
        if (!item.product_name || item.product_name.trim() === '') {
          const product = productMap.get(item.product_id);
          if (product) item.product_name = product.name;
        }
        const purchaseItem = purchaseItemMap.get(String(item.purchase_request_item_id || ''));
        const snCodes = Array.isArray(item.sn_codes)
          ? item.sn_codes
          : (item.sn_code ? [item.sn_code] : []);
        return {
          ...item,
          location_name: item.location_id ? (locationMap.get(item.location_id) || item.location_id) : '',
          need_sn: productMap.get(item.product_id)?.need_sn || 0,
          need_imei: Number(productMap.get(item.product_id)?.need_imei) === 1 ? 1 : 0,
          sn_codes: snCodes,
          received_quantity: Math.max(Number(item.received_quantity || 0), 0),
          receive_user: item.receive_user || '',
          receive_time: item.receive_time || null,
          purchase_unit_price: purchaseItem?.unit_price ?? item.unit_price
        };
      });

      if (result.status === 'completed' && String(result.source_type || '').toLowerCase() === 'purchase') {
        const returnedItems = await ReturnStockItem.findAll({
          include: [{ model: ReturnStock, where: { inbound_id: inboundId, status: 'completed' }, attributes: [] }]
        });
        const returnedQuantity = new Map();
        returnedItems.forEach(item => {
          const id = String(item.inbound_item_id || '');
          returnedQuantity.set(id, (returnedQuantity.get(id) || 0) + Number(item.quantity || 0));
        });
        for (const item of result.items) {
          item.returnable_quantity = Math.max(0, Number(item.received_quantity || item.quantity || 0) - (returnedQuantity.get(String(item.item_id)) || 0));
          item.return_sn_options = Number(item.need_sn) === 1
            ? (await resolveInboundItemReturnSns({ inboundItem: item, storeId: inbound.store_id })).map(sn => ({ sn_id: sn.sn_id, sn_code: sn.sn_code }))
            : [];
          if (Number(item.need_sn) === 1) item.returnable_quantity = Math.min(item.returnable_quantity, item.return_sn_options.length);
        }
      }

      const pnRecords = await ProductPn.findAll({
        where: { product_id: { [Op.in]: productIds }, is_deleted: 0 }
      });
      const barcodeRecords = await ProductBarcode.findAll({
        where: { product_id: { [Op.in]: productIds }, barcode_type: 'manufacturer', status: 1 },
        raw: true
      });
      const pnMap = {};
      for (const pn of pnRecords) {
        if (!pnMap[pn.product_id]) pnMap[pn.product_id] = [];
        pnMap[pn.product_id].push({
          pn_id: pn.pn_id,
          pn_code: pn.pn_code,
          product_name: pn.product_name || ''
        });
      }

      for (const bc of barcodeRecords) {
        if (!bc.barcode_code) continue;
        if (!pnMap[bc.product_id]) pnMap[bc.product_id] = [];
        if (!pnMap[bc.product_id].some(p => p.pn_code === bc.barcode_code)) {
          pnMap[bc.product_id].push({
            pn_id: '',
            pn_code: bc.barcode_code,
            product_name: ''
          });
        }
      }

      for (const product of products) {
        const manufacturerCodes = splitCodes(product.manufacturer_code);
        if (manufacturerCodes.length > 0) {
          if (!pnMap[product.product_id]) pnMap[product.product_id] = [];
          for (const code of manufacturerCodes) {
            if (!pnMap[product.product_id].some(p => p.pn_code === code)) {
              pnMap[product.product_id].push({
                pn_id: '',
                pn_code: code,
                product_name: product.name || ''
              });
            }
          }
        }
      }

      for (const item of items) {
        const itemData = item.toJSON ? item.toJSON() : item;
        const pnCode = itemData.pn_code;
        if (!pnCode) continue;
        if (!pnMap[itemData.product_id]) pnMap[itemData.product_id] = [];
        if (!pnMap[itemData.product_id].some(p => p.pn_code === pnCode)) {
          pnMap[itemData.product_id].push({
            pn_id: '',
            pn_code: pnCode,
            product_name: ''
          });
        }
      }

      result.product_pns = pnMap;
    }

    Object.assign(result,supplierReturnEligibility(result));
    if (String(result.source_type || '').toLowerCase() === 'purchase' || result.purchase_request_id) {
      receiptProgress.attach(result);
      result.receiptHistory = (await listBusinessActions('inbound', inboundId)).filter(row => row.action === 'receipt_batch');
    }
    ctx.body = { code: 0, data: result };
  } catch (error) {
    console.error('Error in getInboundDetail:', error);
    throw error;
  }
}

async function getInboundDetail(ctx) {
  return getInboundDetailById(ctx, ctx.params.inboundId);
}

async function getSnTraceInboundDetail(ctx) {
  return getInboundDetailById(ctx, ctx.params.inboundId, { distributorTrace: true });
}

/**
 * 更新库存聚合（入库/退库）
 * @param {string} productId 商品ID
 * @param {string} storeId 门店ID
 * @param {string} field 字段名: normal_qty | display_qty | demo_qty | unsellable_qty | pending_qty
 * @param {number} delta 变化量（入库为正，退库为负）
 * @param {object} transaction Sequelize事务
 */
async function updateInventory(productId, storeId, field, delta, transaction, locationId = '', foundationReceipt = null, separateDetail = false) {
  const balance = (row,next) => separateDetail ? {[field]:next} : require('./foundationCostLayers').movementBalance(row,field,next);
  const normalizedLocationId = delta > 0
    ? await resolveInventoryWriteLocation(Location, { storeId, field, locationId, transaction })
    : (locationId || '');

  if (delta < 0 && !normalizedLocationId) {
    let remaining = Math.abs(delta);
    const rows = await Inventory.findAll({
      where: { product_id: productId, store_id: storeId },
      order: [
        [sequelize.literal(`CASE WHEN LOCATION_ID = '' THEN 1 ELSE 0 END`), 'ASC'],
        [field, 'DESC'], ['inventory_id','ASC']
      ],
      transaction, lock:transaction?.LOCK?.UPDATE
    });

    for (const row of rows) {
      if (remaining <= 0) break;
      const current = Number(row[field] || 0);
      if (current <= 0) continue;
      const deduct = Math.min(current, remaining);
      await row.update(balance(row,current-deduct), { transaction });
      remaining -= deduct;
    }

    if (remaining <= 0) return;
    delta = -remaining;
  }

  let inv = await Inventory.findOne({
    where: { product_id: productId, store_id: storeId, location_id: normalizedLocationId },
    transaction,
    lock: transaction?.LOCK?.UPDATE
  });

  if (!inv) {
    inv = await Inventory.create({
      inventory_id: generateUUID(),
      product_id: productId,
      store_id: storeId,
      location_id: normalizedLocationId,
      normal_qty: 0,
      regular_qty: 0,
      subsidy_qty: 0,
      second_qty: 0,
      display_qty: 0,
      demo_qty: 0,
      unsellable_qty: 0,
      pending_qty: 0,
      rental_demo_qty: 0
    }, { transaction });
  }

  const newVal = Math.max(0, (inv[field] || 0) + delta);
  await inv.update(balance(inv,newVal), { transaction, foundationReceipt });
  await syncSerializedInventoryBalance({ productId, storeId, transaction });
}


function validateSalesReturnInboundSn({ sn, requestedSnCode = '' }) {
  if (!sn) return { status: 409, message: '销售退单SN不存在' };
  if (sn.status !== 'return_pending') return { status: 409, message: '销售退单SN当前不是待重新入库状态' };
  // SN 查询在数据库中通常不区分大小写；退库校验也必须使用同一口径，避免历史 SN 的大小写录入差异被误判为换 SN。
  const normalizedRequestedSn = String(requestedSnCode || '').trim().toLowerCase();
  const normalizedOriginalSn = String(sn.sn_code || '').trim().toLowerCase();
  if (normalizedRequestedSn && normalizedRequestedSn !== normalizedOriginalSn) {
    return { status: 400, message: `销售退单SN必须为 ${sn.sn_code}` };
  }
  return null;
}

function getTransferableInventoryQuantity(inventories = [], locationTypes = new Map()) {
  return (inventories || []).reduce((total, inventory) => {
    const locationId = String(inventory?.location_id || '');
    const locationType = locationTypes instanceof Map ? locationTypes.get(locationId) : '';
    // 与库存汇总保持同一口径：只把销售仓 normal_qty 计入调拨可用量，
    // 同时兼容历史数据将资源明细拆存在 regular/subsidy/second 字段的情况。
    return total + Number(getInventoryQuantitySnapshot(inventory, locationType).normal_qty || 0);
  }, 0);
}

function isPurchaseInboundItemProgressComplete(item, product, progress = {}) {
  const totalQuantity = Math.max(Number(item?.quantity || 0), 0);
  const receivedQuantity = Math.max(Number(item?.received_quantity || 0), 0) +
    Math.max(Number(progress?.quantity || 0), 0);
  if (receivedQuantity < totalQuantity) return false;
  if (Number(product?.need_sn) !== 1) return true;

  const snCodes = parseInboundSnCodes(item?.received_sn_codes);
  if (snCodes.length === 0 && item?.sn_code) snCodes.push(String(item.sn_code).trim());
  snCodes.push(...(progress?.snCodes || []));
  return new Set(snCodes.map(normalizeSnCode)).size >= totalQuantity;
}

async function adjustProductLocation(ctx) {
  const t = await sequelize.transaction();
  try {
    const { productId } = ctx.params;
    const body = ctx.request.body || {};
    const storeId = String(body.storeId || '').trim();
    const fromLocationId = String(body.fromLocationId || '').trim();
    const toLocationId = String(body.toLocationId || '').trim();
    const quantity = Math.floor(Number(body.quantity));
    if (!storeId || !fromLocationId || !toLocationId || !Number.isInteger(quantity) || quantity <= 0) ctx.throw(400, '门店、原库位、目标库位和数量不能为空且数量必须为正整数');
    if (fromLocationId === toLocationId) ctx.throw(400, '原库位与目标库位不能相同');
    assertStoreVisible(ctx, storeId);
    const product = await Product.findOne({ where: { product_id: productId, is_deleted: 0, status: 1 }, transaction: t, lock: t.LOCK.UPDATE });
    if (!product) ctx.throw(404, '商品不存在或已停用');
    if (Number(product.need_sn) === 1) ctx.throw(400, 'SN商品请通过SN调整库位');
    const [fromLocation, toLocation] = await Promise.all([
      Location.findOne({ where: { location_id: fromLocationId, store_id: storeId, status: 1 }, transaction: t }),
      Location.findOne({ where: { location_id: toLocationId, store_id: storeId, status: 1 }, transaction: t })
    ]);
    if (!fromLocation || !toLocation) ctx.throw(400, '原库位或目标库位不存在、已停用或不属于当前门店');
    const sourceField = normalizeInventoryQuantityField(fromLocation.type);
    const source = await Inventory.findOne({ where: { product_id: productId, store_id: storeId, location_id: fromLocationId }, transaction: t, lock: t.LOCK.UPDATE });
    const available = Number(source?.[sourceField] || 0);
    if (available < quantity) ctx.throw(400, `原库位库存不足，当前可调整数量为 ${available}`);
    const movementReceipt = await require('./foundationMovement').inventoryReceipt(productId, storeId, sourceField, fromLocationId, t, quantity);
    await updateInventory(productId, storeId, sourceField, -quantity, t, fromLocationId);
    await updateInventory(productId, storeId, normalizeInventoryQuantityField(toLocation.type), quantity, t, toLocationId, movementReceipt);
    await recordBusinessAction({ businessType: 'inventory', businessId: productId, businessNo: `PRODUCT-LOCATION-${generateUUID().slice(0, 12)}`, action: 'product_location_adjust', user: ctx.state.user || {}, comment: `非SN商品库位调整：${fromLocation.name} → ${toLocation.name}`, detail: { productId, storeId, fromLocationId, toLocationId, quantity }, transaction: t });
    await t.commit();
    ctx.body = { code: 0, message: '库存库位调整成功', data: { productId, storeId, fromLocationId, toLocationId, quantity } };
  } catch (err) {
    await t.rollback();
    if (err.status) ctx.throw(err.status, err.message);
    console.error('adjustProductLocation error:', err);
    ctx.throw(500, '库存库位调整失败');
  }
}

function collectInboundItemSnReferences(inboundItem, bindings = []) {
  const snIds = new Set(bindings.map(item => String(item.sn_id || '').trim()).filter(Boolean));
  const snCodes = new Set(bindings.map(item => String(item.sn_code || '').trim()).filter(Boolean));

  // 旧单据未回填关联表时，只能使用单据自身保存的精确SN事实，绝不从同款当前库存猜选。
  if (snIds.size === 0 && snCodes.size === 0) {
    if (inboundItem.sn_id) snIds.add(String(inboundItem.sn_id).trim());
    if (inboundItem.sn_code) snCodes.add(String(inboundItem.sn_code).trim());
    parseInboundSnCodes(inboundItem.received_sn_codes).forEach(snCode => snCodes.add(String(snCode).trim()));
  }
  return { snIds, snCodes };
}

async function resolveInboundItemReturnSns({ inboundItem, storeId, transaction }) {
  const bindings = await InboundItemSn.findAll({
    where: { inbound_item_id: inboundItem.item_id },
    transaction
  });
  const { snIds, snCodes } = collectInboundItemSnReferences(inboundItem, bindings);
  if (snIds.size === 0 && snCodes.size === 0) return [];

  const conditions = [];
  if (snIds.size > 0) conditions.push({ sn_id: { [Op.in]: [...snIds] } });
  if (snCodes.size > 0) conditions.push({ sn_code: { [Op.in]: [...snCodes] } });
  return ProductSn.findAll({
    where: {
      product_id: inboundItem.product_id,
      store_id: storeId,
      status: 'in_stock',
      is_deleted: 0,
      [Op.or]: conditions
    },
    transaction
  });
}

async function getTransferableStock(product, productId, storeId, transaction) {
  const inventories = await Inventory.findAll({
    where: { product_id: productId, store_id: storeId },
    transaction
  });
  const locations = await Location.findAll({
    where: { store_id: storeId, status: 1 },
    attributes: ['location_id', 'type'],
    transaction
  });
  const locationTypes = new Map(locations.map(location => [String(location.location_id), location.type]));
  const inventoryQty = getTransferableInventoryQuantity(inventories, locationTypes);

  if (Number(product.need_sn) !== 1) {
    return inventoryQty;
  }

  const snQty = await ProductSn.count({
    where: {
      product_id: productId,
      store_id: storeId,
      status: 'in_stock',
      is_deleted: 0
    },
    transaction,
    include: [{
      model: Location,
      required: true,
      attributes: [],
      where: { type: 'normal_qty', status: 1 }
    }]
  });

  return snQty;
}

async function productHasPn(product, pnCode, transaction) {
  const code = String(pnCode || '').trim();
  if (!code) return false;
  if (Number(product.need_sn) === 1) {
    try {
      const productPns = await ProductPn.findAll({
        where: { product_id: product.product_id, status: 1, is_deleted: 0 },
        attributes: ['pn_code'],
        transaction
      });
      assertSingleSnProductPn({
        needSn: product.need_sn,
        productCode: product.product_code,
        configuredCodes: [productPns.map(item => item.pn_code), product.manufacturer_code],
        requestedCode: code
      });
      return true;
    } catch (_) {
      return false;
    }
  }
  const pn = await ProductPn.findOne({
    where: { product_id: product.product_id, pn_code: code, is_deleted: 0 },
    transaction
  });
  if (pn) return true;
  return splitCodes(product.manufacturer_code).some(item => String(item).trim() === code);
}

async function resolveSnProductPn(product, requestedCode, transaction) {
  const productPns = await ProductPn.findAll({
    where: { product_id: product.product_id, status: 1, is_deleted: 0 },
    attributes: ['pn_code'],
    transaction
  });
  return assertSingleSnProductPn({
    needSn: product.need_sn,
    productCode: product.product_code,
    configuredCodes: [productPns.map(item => item.pn_code), product.manufacturer_code],
    requestedCode
  });
}

function normalizeTransferItem(raw) {
  const productId = raw.productId || raw.product_id;
  const productCode = String(raw.productCode || raw.product_code || '').trim();
  const pnCode = String(raw.pnCode || raw.pn_code || '').trim();
  const snId = raw.snId || raw.sn_id || null;
  const snCode = raw.snCode || raw.sn_code || '';
  const quantity = Math.max(parseInt(raw.quantity || raw.qty || 1, 10), 1);

  return { productId, productCode, pnCode, snId, snCode, quantity };
}

/**
 * 调出确认成功后，为调入门店创建一张真正的待入库单。
 * 用 source_no 做幂等键，兼容历史数据和重复请求。
 */
function transferQuantitySummary(transfer, items = []) {
  const totalQuantity = Math.max(Number(transfer?.total_quantity || 0), 0);
  const status = String(transfer?.status || '').toLowerCase();
  const storedOutbound = Number(transfer?.outbound_quantity);
  const hasStoredOutbound = Number.isFinite(storedOutbound) && storedOutbound > 0;
  const actualItemQuantity = (items || []).reduce((sum, item) => sum + Math.max(Number(item.quantity || 0), 0), 0);
  const outboundQuantity = hasStoredOutbound || !['out_confirmed', 'completed'].includes(status)
    ? Math.max(storedOutbound || 0, 0)
    : actualItemQuantity;
  const remainingQuantity = Math.max(totalQuantity - outboundQuantity, 0);
  return {
    totalQuantity,
    outboundQuantity,
    remainingQuantity,
    remainingStatus: transfer?.remaining_status || (remainingQuantity > 0 ? 'pending' : 'fulfilled')
  };
}

function visibleTransferItems(items = []) {
  return (items || []).filter(item => Number(item.quantity || 0) > 0);
}

function getPendingTransferItems(items = []) {
  return visibleTransferItems(items);
}

function buildPreselectedTransferSelection(item) {
  if (!item || (!item.sn_id && !item.sn_code)) return null;
  return {
    itemId: item.item_id,
    productId: item.product_id,
    pnCode: item.pn_code || '',
    snId: item.sn_id || '',
    snCode: item.sn_code || '',
    quantity: Math.max(Number(item.quantity || 1), 1)
  };
}

async function readTransferPricing(item, sourceStoreId, transaction) {
    const sourceSn = item.sn_id ? await ProductSn.findByPk(item.sn_id, { transaction }) : null;
    const sourceReceipt = !sourceSn ? await InboundItem.findOne({
      where: { product_id: item.product_id },
      include: [{ model: Inbound, required: true, where: { store_id: sourceStoreId, status: 'completed' } }],
      order: [['receive_time', 'DESC'], ['item_id', 'DESC']], transaction
    }) : null;
    const originalPurchase = sourceReceipt?.purchase_request_item_id
      ? await PurchaseRequestItem.findByPk(sourceReceipt.purchase_request_item_id, { transaction }) : null;
    const sourceProduct = await Product.findByPk(item.product_id, { transaction });
    const mode = sourceSn?.gross_profit_use_standard_price
      ?? sourceReceipt?.gross_profit_use_standard_price
      ?? ((originalPurchase?.gross_profit_cost_mode || sourceProduct?.gross_profit_cost_mode) === 'COMPANY_PRICE' ? 1 : 0);
    const uplift = sourceSn?.gross_profit_uplift_amount ?? sourceReceipt?.gross_profit_uplift_amount ?? null;
    const unitPrice = sourceSn?.inbound_price ?? sourceReceipt?.unit_price ?? 0;
    return { gross_profit_use_standard_price: mode, gross_profit_uplift_amount: uplift, unit_price: unitPrice };
}

async function ensureTransferInbound(transfer, items, transaction) {
  const existing = await Inbound.findOne({
    where: { source_type: 'TRANSFER', source_no: transfer.transfer_no },
    transaction,
    lock: transaction.LOCK.UPDATE
  });
  if (existing) return existing;

  const inboundId = generateUUID();
  const inboundNo = generateInboundNo();
  const normalizedItems = (items || []).map(item => ({
    inbound_id: inboundId,
    product_id: item.product_id || item.productId,
    product_name: item.product_name || item.productName || '',
    pn_code: item.pn_code || item.pnCode || '',
    sn_id: item.sn_id || item.snId || null,
    sn_code: item.sn_code || item.snCode || '',
    quantity: Math.max(Number(item.quantity || 1), 1),
    inventory_type: rentalTransfer.isRental(transfer) ? rentalTransfer.TYPE : 'normal_qty'
  }));

  for (const item of normalizedItems) Object.assign(item, await readTransferPricing(item, transfer.from_store_id, transaction));

  await Inbound.create({
    inbound_id: inboundId,
    inbound_no: inboundNo,
    store_id: transfer.to_store_id,
    source_type: 'TRANSFER',
    source_no: transfer.transfer_no,
    total_quantity: normalizedItems.reduce((sum, item) => sum + item.quantity, 0),
    status: 'pending',
    create_user: transfer.apply_user || 'system',
    create_time: new Date(),
    update_time: new Date()
  }, { transaction });

  if (normalizedItems.length) {
    await InboundItem.bulkCreate(normalizedItems, { transaction });
  }
  return Inbound.findByPk(inboundId, { transaction });
}

function resolveTransferInboundSnBinding(transferItem = {}, inboundItem = {}, requested = {}) {
  const transferSnId = transferItem.sn_id || '';
  const inboundSnId = inboundItem.sn_id || '';
  const transferSnCode = String(transferItem.sn_code || '').trim();
  const inboundSnCode = String(inboundItem.sn_code || '').trim();
  const requestedSnId = requested.snId || requested.sn_id || requested.inventoryId || requested.inventory_id || '';
  const requestedSnCode = normalizeSnCode(requested.snCode || requested.sn_code || '');

  return {
    snId: transferSnId || inboundSnId || requestedSnId,
    snCode: transferSnCode || inboundSnCode || requestedSnCode,
    sourceSnIdMismatch: Boolean(transferSnId && inboundSnId && String(transferSnId) !== String(inboundSnId)),
    sourceSnCodeMismatch: Boolean(transferSnCode && inboundSnCode && transferSnCode !== inboundSnCode),
    requestedSnIdMismatch: Boolean((transferSnId || inboundSnId) && requestedSnId && String(transferSnId || inboundSnId) !== String(requestedSnId)),
    requestedSnCodeMismatch: Boolean((transferSnCode || inboundSnCode) && requestedSnCode && (transferSnCode || inboundSnCode) !== requestedSnCode)
  };
}

/**
 * 执行入库
 */
async function executeInboundInTransaction({ inboundId, items = [], user, fail, deferInbound = false, defer_inbound = false, deferredItemIds = [], deferred_item_ids = [], action = '', requestId = '' }, t) {
  const VALID_INVENTORY_TYPES = ['normal_qty', 'display_qty', 'demo_qty', 'unsellable_qty', 'pending_qty', 'rental_demo_qty'];
  const PRODUCT_TYPE_TO_FIELD = {
    '服务商全资源': 'regular_qty',
    '含税仅国补': 'subsidy_qty',
    '含税无国补': 'regular_qty',
    '未税': 'second_qty',
    '正规货': 'regular_qty',
    '国补货': 'subsidy_qty',
    '纯二批': 'second_qty'
  };


    if (!Array.isArray(items) || items.length === 0) fail(400, '请至少提交一条入库明细');

    const inbound = await Inbound.findByPk(inboundId, { transaction: t, lock: t.LOCK.UPDATE });
    if (!inbound) fail(404, '入库单不存在');
    if (Array.isArray(user.accessibleStoreIds) && !user.accessibleStoreIds.map(String).some(id => id === '*' || id === String(inbound.store_id))) fail(403, '无权操作该门店入库单');
    const requestHash = require('crypto').createHash('sha256').update(JSON.stringify(items)).digest('hex');
    if (requestId) {
      if (String(requestId).length > 100) fail(400, '入库请求标识过长');
      const prior = await require('../../models').BusinessActionLog.findOne({where:{business_type:'inbound',business_id:String(inboundId),action:'receipt_batch',comment:String(requestId)},transaction:t});
      if (prior) {
        const detail = JSON.parse(prior.detail_json);
        if (detail.requestHash !== requestHash) fail(409, '请求已提交，请刷新入库单后重试');
        return detail.response;
      }
    }
    // 兼容历史数据：部分采购入库曾被错误写成 completed，但明细实际尚未收齐。
    // 恢复为 pending 后允许继续入库，避免被错误状态锁死。
    const earlyIsPurchaseInbound = String(inbound?.source_type || '').toLowerCase() === 'purchase' || Boolean(inbound?.purchase_request_id);
    if (inbound?.status === 'completed' && earlyIsPurchaseInbound) {
      const earlyInboundItems = await InboundItem.findAll({ where: { inbound_id: inboundId }, transaction: t });
      const hasUnreceivedItem = earlyInboundItems.some(item => (
        Math.max(Number(item.received_quantity || 0), 0) < Math.max(Number(item.quantity || 0), 0)
      ));
      if (hasUnreceivedItem) {
        fail(409, '历史入库单完成状态与数量不一致，请核对入库流水并恢复剩余待收后继续');
      }
    }
    if (!inbound) fail(404, '入库单不存在');

    if (inbound.status !== 'pending') {
      fail(400, '该入库单已处理');
    }

    await require('./nonPurchaseReceipt').validateInboundRequest(inbound, items, user, t);

    const isTransferInbound = isTransferInboundRecord(inbound);
    if (isTransferInbound) {
      fail(400, '调拨入库请在调拨管理中操作');
    }
    const isSalesReturnInbound = String(inbound.source_type || '').toUpperCase() === 'SALES_RETURN';
    const isPurchaseInbound = String(inbound.source_type || '').toLowerCase() === 'purchase' || Boolean(inbound.purchase_request_id);
    const inboundItems = await InboundItem.findAll({ where: { inbound_id: inboundId }, transaction: t, lock: t.LOCK.UPDATE });
    const beforeReceipt = inboundItems.map(item => ({itemId:item.item_id,receivedQuantity:Number(item.received_quantity || 0)}));
    const requestedDeferredItemIds = [...new Set(
      [...(Array.isArray(deferredItemIds) ? deferredItemIds : []), ...(Array.isArray(deferred_item_ids) ? deferred_item_ids : [])]
        .filter(Boolean)
        .map(String)
    )];
    const inboundItemIdSet = new Set(inboundItems.map(item => String(item.item_id)));
    const invalidDeferredItemId = requestedDeferredItemIds.find(itemId => !inboundItemIdSet.has(itemId));
    if (invalidDeferredItemId) fail(400, '暂缓入库商品不属于当前入库单');
    const purchaseRequest = inbound.purchase_request_id
      ? await PurchaseRequest.findByPk(inbound.purchase_request_id, { transaction: t, lock: t.LOCK.UPDATE })
      : isPurchaseInbound && inbound.source_no
        ? await PurchaseRequest.findOne({ where: { request_no: inbound.source_no }, transaction: t, lock: t.LOCK.UPDATE })
        : null;
    const salesReturnRequest = isSalesReturnInbound && inbound.source_no
      ? await SalesReturnRequest.findOne({
          where: { return_no: inbound.source_no },
          attributes: ['return_no', 'create_user'],
          transaction: t
        })
      : null;
    const inboundInitiator = resolveInboundInitiator(inbound, purchaseRequest, salesReturnRequest);
    const defaultTransferLocation = isTransferInbound
      ? await Location.findOne({
          where: { store_id: inbound.store_id, status: 1, type: 'normal_qty' },
          attributes: ['location_id'],
          transaction: t
        })
      : null;
    const supplier = purchaseRequest?.supplier_id
      ? await Supplier.findByPk(purchaseRequest.supplier_id, { transaction: t })
      : null;
    // Cancelled or deferred lines do not participate in this receipt. Validate
    // active status only for submitted products; item binding and remaining
    // quantities below still prevent receiving cancelled lines.
    const productIds = [...new Set(items.map(item => item.productId).filter(Boolean))];
    await assertActiveProducts(Product, productIds, { transaction: t });
    const products = await Product.findAll({ where: { product_id: { [Op.in]: productIds }, is_deleted: 0, status: 1 }, transaction: t });
    const productMap = new Map();
    products.forEach(p => productMap.set(p.product_id, p));
    const progressByItem = new Map();

    for (const item of items) {
      const product = productMap.get(item.productId);
      if (!product) {
        fail(400, `商品 ${item.productId} 不存在`);
      }

      const dbItems = inboundItems.filter(di => di.product_id === item.productId);
      const dbItem = item.inboundItemId || item.inbound_item_id
        ? dbItems.find(di => String(di.item_id) === String(item.inboundItemId || item.inbound_item_id))
        : dbItems.find(di => item.locationId && String(di.location_id || '') === String(item.locationId)) || dbItems[0];
      if (!dbItem) {
        fail(400, `入库单中未找到商品 ${item.productId || product.name} 的明细`);
      }

      const quantity = Number(item.quantity);
      if (!Number.isInteger(quantity) || quantity <= 0) {
        fail(400, `商品 ${dbItem.product_name || product.name} 的入库数量必须为正整数`);
      }
      const itemKey = String(dbItem.item_id);
      const storedReceivedQuantity = Math.max(Number(dbItem.received_quantity || 0), 0);
      const currentProgress = progressByItem.get(itemKey) || { quantity: 0, snCodes: [] };
      const remainingQuantity = Math.max(Number(dbItem.quantity || 0) - storedReceivedQuantity - currentProgress.quantity, 0);
      if (quantity > remainingQuantity) {
        fail(400, `商品 ${dbItem.product_name || product.name} 本次最多还能入库 ${remainingQuantity} 件`);
      }
      currentProgress.quantity += quantity;
      progressByItem.set(itemKey, currentProgress);
      if (dbItem.location_id && item.locationId && String(dbItem.location_id) !== String(item.locationId)) {
        fail(400, `商品 ${dbItem.product_name || product.name} 的入库库位与入库明细不一致`);
      }
      item.pnCode = await requireInboundPn(product, item.pnCode || item.pn_code || dbItem.pn_code || '', t);
      if (isPurchaseInbound && !isSalesReturnInbound && !isTransferInbound) assertPurchasableService(product, item.pnCode);
      const receiptPurchaseItem = dbItem.purchase_request_item_id
        ? await PurchaseRequestItem.findByPk(dbItem.purchase_request_item_id, { transaction: t }) : null;
      const receiptBasis = isPurchaseInbound
        ? require('../purchase/purchaseBasis').validateReceipt(purchaseRequest, receiptPurchaseItem, dbItem) : null;
      const requestedCostMode = receiptPurchaseItem?.gross_profit_cost_mode
        ? String(receiptPurchaseItem.gross_profit_cost_mode).toUpperCase()
        : null;
      const receiptCostMode = ['COMPANY_PRICE', 'PURCHASE_PRICE'].includes(requestedCostMode)
        ? requestedCostMode
        : (product.gross_profit_cost_mode === 'COMPANY_PRICE' ? 'COMPANY_PRICE' : 'PURCHASE_PRICE');
      const expectedPricingFlag = receiptCostMode === 'COMPANY_PRICE' ? 1 : 0;
      // 采购申请决定计价方式；入库只继承，不能通过入库请求改写采购事实。
      const receiptSource = String(inbound.source_type).toUpperCase();
      const nonPurchaseFoundationReceipt = receiptSource === 'GIFT' ? {
        productId: item.productId, unitCost: dbItem.unit_price, zeroCostConfirmed: true, invoiceType: '收据',
        source: `gift:${inbound.source_no}`, reason: '获赠审批确认后按未税入库'
      } : receiptSource === 'SALES_COMPONENT_RECOVERY'
        ? require('./conversionTax').splitReceipt(item.productId, dbItem.unit_price, `recovery:${inbound.source_no}:${dbItem.item_id}`) : null;
      const purchaseFoundationReceipt = nonPurchaseFoundationReceipt || (isPurchaseInbound && purchaseRequest ? {
        productId: item.productId, purchaseId: purchaseRequest.request_id,
        purchaseNo: purchaseRequest.request_no, receiptItemId: dbItem.item_id,
        ...receiptBasis, invoiceType: purchaseRequest.invoice_type, unitCost: dbItem.unit_price,
        zeroCostConfirmed: await require('../purchase/zeroCost').hasReceiptEvidence(inbound, dbItem, t),
        costMode: requestedCostMode
      } : null);
      if (isPurchaseInbound && !isTransferInbound && !isSalesReturnInbound && !nonPurchaseFoundationReceipt)
        require('./receiptCost').requireCost(purchaseFoundationReceipt,quantity,(dbItem.product_name||product.name)+' 采购入库',item.productId);
      if (receiptBasis?.zeroCostProof && !purchaseFoundationReceipt?.zeroCostConfirmed)
        fail(409, '零元采购缺少匹配的终审依据，已停止入库，请核实采购行');
      if (isPurchaseInbound && receiptPurchaseItem && !requestedCostMode) {
        fail(409, `采购明细 ${receiptPurchaseItem.item_id} 缺少有效计价方式，请先修正采购申请`);
      }
      if (isPurchaseInbound && receiptPurchaseItem && dbItem.gross_profit_use_standard_price != null
        && Number(dbItem.gross_profit_use_standard_price) !== expectedPricingFlag) {
        fail(409, `商品 ${dbItem.product_name || product.name} 的入库计价方式与采购申请不一致，请重新生成入库单`);
      }
      if (dbItem.gross_profit_use_standard_price === null || dbItem.gross_profit_use_standard_price === undefined) {
        await dbItem.update({ gross_profit_use_standard_price: expectedPricingFlag }, { transaction: t });
      }
      const locationId = item.locationId || dbItem.location_id || defaultTransferLocation?.location_id || null;
      if (!locationId) {
        fail(400, `商品 ${dbItem.product_name || product.name} 请选择入库库位`);
      }
      const location = locationId
        ? await Location.findOne({
            where: { location_id: locationId, store_id: inbound.store_id, status: 1 },
            attributes: ['location_id', 'type'],
            transaction: t
          })
        : null;
      const inventoryType = VALID_INVENTORY_TYPES.includes(location?.type)
        ? location.type
        : 'normal_qty';
      const originalPickupPrice = Number(item.originalPickupPrice || item.original_pickup_price || dbItem.original_pickup_price || dbItem.unit_price || 0);

      if (Number(product.need_sn) === 1) {
        const submittedSnCode = normalizeSnCode(item.snCode || item.sn_code || '');
        const submittedImei1 = String(item.imei1 || item.imei_1 || '').trim();
        const submittedImei2 = String(item.imei2 || item.imei_2 || '').trim();
        const requiresImei = isPurchaseInbound && Number(product.need_imei) === 1;
        const requestedSnCode = submittedSnCode || (isPurchaseInbound ? '' : String(dbItem.sn_code || '').trim());
        if (isPurchaseInbound && quantity !== 1) {
          fail(400, `商品 ${dbItem.product_name || product.name} 为 SN 商品，每次只能入库 1 件`);
        }
        if (isPurchaseInbound && !submittedSnCode) {
          fail(400, `商品 ${dbItem.product_name || product.name} 需要 SN 管理，本次入库必须填写 SN`);
        }
        if (requiresImei && (!submittedImei1 || !submittedImei2)) {
          fail(400, `商品 ${dbItem.product_name || product.name} 入库必须填写 SN、IMEI1、IMEI2`);
        }
        if (isPurchaseInbound) {
          const existingSnCodes = parseInboundSnCodes(dbItem.received_sn_codes);
          const duplicateSn = existingSnCodes.concat(currentProgress.snCodes)
            .some(code => code.toLowerCase() === requestedSnCode.toLowerCase());
          if (duplicateSn) {
            fail(400, `商品 ${dbItem.product_name || product.name} 的 SN ${requestedSnCode} 已入库或在本次提交中重复`);
          }
          currentProgress.snCodes.push(requestedSnCode);
        }
        const requestedTransferSnId = item.snId || item.sn_id || item.inventoryId || item.inventory_id || dbItem.sn_id || '';
        const salesReturnSn = isSalesReturnInbound
          ? await ProductSn.findOne({
              where: dbItem.sn_id
                ? { sn_id: dbItem.sn_id, product_id: dbItem.product_id, store_id: inbound.store_id, is_deleted: 0 }
                : { product_id: dbItem.product_id, store_id: inbound.store_id, sn_code: dbItem.sn_code, is_deleted: 0 },
              transaction: t,
              lock: t.LOCK.UPDATE
            })
          : null;
        // 历史调拨明细可能没有保存 sn_id；允许使用本次入库请求的库存主键或 SN 反查并修复关联。
        const transferSn = isTransferInbound && (requestedTransferSnId || requestedSnCode)
          ? await ProductSn.findOne({
              where: requestedTransferSnId
                ? { sn_id: requestedTransferSnId, product_id: dbItem.product_id, is_deleted: 0 }
                : { sn_code: requestedSnCode, product_id: dbItem.product_id, is_deleted: 0 },
              transaction: t,
              lock: t.LOCK.UPDATE
            })
          : null;

        if (salesReturnSn) {
          const salesReturnValidation = validateSalesReturnInboundSn({ sn: salesReturnSn, requestedSnCode });
          if (salesReturnValidation) fail(salesReturnValidation.status, salesReturnValidation.message);

          const salesReturnPnCode = await resolveSnProductPn(
            product,
            item.pnCode || item.pn_code || dbItem.pn_code || salesReturnSn.pn_code || '',
            t
          );
          const returnBasis = await require('./foundationMovement').returnReceipt(inbound, dbItem, t);
          await salesReturnSn.update({
            ...(returnBasis.adjustedReturn ? {inbound_price:returnBasis.unitCost,gross_profit_use_standard_price:0} : {}),
            product_name: dbItem.product_name || salesReturnSn.product_name || product.name,
            pn_code: salesReturnPnCode,
            status: 'in_stock',
            inventory_type: inventoryType,
            store_id: inbound.store_id,
            location_id: locationId,
            inbound_time: new Date(),
            remark: item.remark || salesReturnSn.remark || ''
          }, { transaction: t, foundationReceipt: returnBasis, deferFoundationToReentry: Boolean(returnBasis.adjustedReturn) });
          await dbItem.update({
            sn_id: salesReturnSn.sn_id,
            sn_code: salesReturnSn.sn_code,
            pn_code: salesReturnPnCode,
            remark: item.remark,
            location_id: locationId,
            original_pickup_price: originalPickupPrice,
            inventory_type: inventoryType
          }, { transaction: t });
          await SnLog.create({
            log_id: generateUUID(),
            sn_id: salesReturnSn.sn_id,
            sn_code: salesReturnSn.sn_code,
            product_id: salesReturnSn.product_id,
            product_name: salesReturnSn.product_name || product.name,
            store_id: inbound.store_id,
            action: returnBasis.adjustedReturn ? 'stock_cycle_reentry' : 'inbound',
            remark: returnBasis.adjustedReturn ? JSON.stringify({
              document:inbound.inbound_no, returnNo:inbound.source_no, fromStatus:'return_pending', toType:inventoryType, locationId
            }) : `销售退库重新入库：${inbound.source_no || inbound.inbound_no}`,
            create_user: inboundInitiator,
            create_time: new Date()
          }, { transaction: t, foundationReceipt: returnBasis });
        } else if (transferSn) {
          if (!['transferring', 'in_stock'].includes(transferSn.status)) {
            fail(400, `调拨SN ${transferSn.sn_code} 在当前状态 ${transferSn.status} 下不能接收入库`);
          }
          if (transferSn.status === 'in_stock' && String(transferSn.store_id) !== String(inbound.store_id)) {
            fail(400, `调拨SN ${transferSn.sn_code} 已在其他门店库存中`);
          }

          const transferPnCode = await resolveSnProductPn(
            product,
            item.pnCode || item.pn_code || dbItem.pn_code || transferSn.pn_code || '',
            t
          );
          if (transferSn.pn_code && transferPnCode && !samePnCode(transferSn.pn_code, transferPnCode)) {
            fail(400, `调拨SN ${transferSn.sn_code} 与PN ${transferPnCode} 不匹配`);
          }

          const transferTarget = await Location.findByPk(locationId, { transaction: t });
          await assertSnEligible(transferSn, { transaction: t, movement: true, targetLocation: transferTarget, targetStoreId: inbound.store_id });
          if (!transferTarget || transferTarget.type !== inventoryType) fail(409, '调拨目标库位与仓位类型不一致，请刷新后重试');
          await transferSn.update({
            product_name: dbItem.product_name || transferSn.product_name || product.name,
            pn_code: transferPnCode,
            sn_code: requestedSnCode || transferSn.sn_code,
            status: 'in_stock',
            inventory_type: inventoryType,
            store_id: inbound.store_id,
           location_id: locationId,
           // 调拨到店不改变公司首次采购入库时间，库龄继续从原始入库计算。
          }, { transaction: t });
          if (isSpecialWarehouse(inventoryType)) {
            await SnLog.create({ log_id: generateUUID(), sn_id: transferSn.sn_id, sn_code: transferSn.sn_code,
              product_id: transferSn.product_id, store_id: inbound.store_id, action: 'special_warehouse_flow',
              remark: JSON.stringify({ inboundNo: inbound.inbound_no, toType: inventoryType, locationId }),
              create_user: inboundInitiator }, { transaction: t });
          }
          await dbItem.update({
            sn_id: transferSn.sn_id,
            sn_code: requestedSnCode || transferSn.sn_code,
            pn_code: transferPnCode,
            remark: item.remark,
            location_id: locationId,
            original_pickup_price: originalPickupPrice,
            inventory_type: inventoryType
          }, { transaction: t });
        } else {
          if (isSalesReturnInbound) {
            fail(409, `销售退单SN ${dbItem.sn_code || requestedSnCode} 不存在`);
          }
        if (!requestedSnCode) {
          fail(400, `商品 ${dbItem.product_name} 需要SN管理，SN码不能为空`);
        }

        const pnCode = await resolveSnProductPn(
          product,
          item.pnCode || item.pn_code || dbItem.pn_code || '',
          t
        );
        const snCode = requestedSnCode;

        const existingSn = await findInboundSnByIdentity({ pnCode, snCode, transaction: t });
        if (existingSn
          && String(existingSn.product_id || '') !== String(dbItem.product_id || '')) {
          fail(409, `SN码 [${snCode}] 的 PN 已关联其他商品（原PN：${existingSn.pn_code || '-'}），不能重复创建`);
        }
        if (existingSn && !isReusableInboundSnStatus(existingSn.status)) {
          fail(400, `SN码 [${snCode}] 当前状态为${existingSn.status || '未知'}，不允许重复入库`);
        }
        if (existingSn) {
          if (isPurchaseInbound) {
            assertPurchaseReentrySource({ sn: existingSn, inbound, inboundItem: dbItem, purchaseRequest, purchaseItem: receiptPurchaseItem });
          }
          const reentryTarget = await Location.findByPk(locationId, { transaction: t });
          if (!reentryTarget || reentryTarget.type !== inventoryType) fail(409, '入库目标库位与仓位类型不一致，请刷新后重试');
          await assertSnEligible(existingSn, { transaction: t, movement: true, reentry: true, targetLocation: reentryTarget, targetStoreId: inbound.store_id });
        }
        const previousSnStatus = existingSn?.status;
        const reenteringReturnedSn = existingSn?.status === 'returned';

        const pnMaster = await ensureProductPnMaster({
          productId: dbItem.product_id,
          pnCode: pnCode,
          transaction: t
        });
        const snData = {
          product_id: dbItem.product_id,
          pn_id: pnMaster.pn_id,
          pn_code: pnCode,
          sn_code: snCode,
          imei1: submittedImei1 || null,
          imei2: submittedImei2 || null,
          status: 'in_stock',
          inventory_type: inventoryType,
          store_id: inbound.store_id,
           location_id: locationId,
           inbound_time: new Date(),
           original_inbound_time: new Date(),
           inbound_price: dbItem.unit_price,
          original_pickup_price: originalPickupPrice,
          supplier_id: supplier?.supplier_id || null,
          supplier_name: supplier?.name || null,
          ...(['GIFT', 'SALES_COMPONENT_RECOVERY'].includes(inbound.source_type) ? { source_type: inbound.source_type, batch_no: inbound.source_no } : {}),
          gross_profit_use_standard_price: dbItem.gross_profit_use_standard_price,
          gross_profit_uplift_amount: dbItem.gross_profit_uplift_amount,
          remark: item.remark || '',
          is_deleted: 0
        };
        const snRecord = existingSn
          ? (await existingSn.update(snData, { transaction: t, deferFoundationToReentry: true }))
          : await ProductSn.create({
              sn_id: generateUUID(),
              ...snData
            }, { transaction: t, foundationReceipt: purchaseFoundationReceipt });

        await recordSnReentry(snRecord,previousSnStatus,{transaction:t,actor:inboundInitiator,document:inbound.inbound_no,foundationReceipt:purchaseFoundationReceipt});

        await initializeSnResourceRightsFromInbound({
          sn: snRecord,
          inbound,
          inboundItem: dbItem,
          supplier,
          reenteringReturnedSn,
          transaction: t
        });

        if (isSpecialWarehouse(inventoryType)) {
          await SnLog.create({ log_id: generateUUID(), sn_id: snRecord.sn_id, sn_code: snRecord.sn_code,
            product_id: snRecord.product_id, store_id: inbound.store_id, action: 'special_warehouse_flow',
            remark: JSON.stringify({ inboundNo: inbound.inbound_no, toType: inventoryType, locationId }),
            create_user: inboundInitiator }, { transaction: t });
        }

        await dbItem.update({
          sn_id: snRecord.sn_id,
          sn_code: snCode,
          pn_code: pnCode,
          remark: item.remark,
          location_id: locationId,
          original_pickup_price: originalPickupPrice,
          inventory_type: inventoryType
        }, { transaction: t });
        if (isPurchaseInbound || ['GIFT', 'SALES_COMPONENT_RECOVERY'].includes(inbound.source_type)) {
          await InboundItemSn.findOrCreate({
            where: { inbound_item_id: dbItem.item_id, sn_id: snRecord.sn_id },
            defaults: {
              inbound_id: inbound.inbound_id,
              inbound_item_id: dbItem.item_id,
              sn_id: snRecord.sn_id,
              sn_code: snRecord.sn_code,
              product_id: dbItem.product_id
            },
            transaction: t
          });
        }
        }
      } else {
        const pnCode = item.pnCode;

        await dbItem.update({
          pn_code: pnCode,
          remark: item.remark,
          location_id: locationId,
          original_pickup_price: originalPickupPrice,
          inventory_type: inventoryType
        }, { transaction: t });
      }

      const savedPnCode = normalizePnCode(item.pnCode || dbItem.pn_code || splitCodes(product.manufacturer_code)[0] || '');
      if (savedPnCode) {
        await ensureProductPnMaster({ productId: item.productId, pnCode: savedPnCode, transaction: t });
      }

      const foundationReceipt = purchaseFoundationReceipt || (isSalesReturnInbound ? await require('./foundationMovement').returnReceipt(inbound, dbItem, t)
        : isTransferInbound ? await require('./foundationMovement').transferReceipt(inbound, dbItem, t) : null);
      if ((isSalesReturnInbound || isTransferInbound) && require('./movingAverage').physical(product))
        require('./receiptCost').requireCost(foundationReceipt,quantity,(dbItem.product_name||product.name)+
          (isSalesReturnInbound?' 退货入库':' 调拨入库'),item.productId);
      if (dbItem.sn_id && foundationReceipt) {
        const receivedSn = await ProductSn.findByPk(dbItem.sn_id, { transaction: t });
        if (receivedSn) await require('./foundationIntake').captureSn(receivedSn, { transaction: t, foundationReceipt });
      }
      await updateInventory(item.productId, inbound.store_id, inventoryType, quantity, t, locationId, foundationReceipt);
      // A customer-specific deduction belongs only to this re-entry, never to the product master.
      if (!foundationReceipt?.adjustedReturn) await ensureDefaultProductPricing(product, dbItem.unit_price, user, t);

      await require('../purchase/zeroCost').recordReceipt(inbound, dbItem, dbItem.sn_id ? { sn_id: dbItem.sn_id } : null, user, t);
      if (inventoryType === 'normal_qty' && dbItem.product_type) {
        const typeField = PRODUCT_TYPE_TO_FIELD[dbItem.product_type];
        if (typeField) {
          await updateInventory(item.productId, inbound.store_id, typeField, quantity, t, locationId, foundationReceipt);
        }
      }
    }

    for (const [itemKey, progress] of progressByItem.entries()) {
      const dbItem = inboundItems.find(item => String(item.item_id) === itemKey);
      if (!dbItem) continue;
      const receivedQuantity = Math.min(
        Math.max(Number(dbItem.quantity || 0), 0),
        Math.max(Number(dbItem.received_quantity || 0), 0) + progress.quantity
      );
      const existingSnCodes = parseInboundSnCodes(dbItem.received_sn_codes);
      const receivedSnCodes = existingSnCodes.concat(progress.snCodes || []);
      await dbItem.update({
        received_quantity: receivedQuantity,
        received_sn_codes: receivedSnCodes.length ? JSON.stringify(receivedSnCodes) : dbItem.received_sn_codes,
        receive_user: user.name || user.staffId || user.phone || '',
        receive_time: new Date()
      }, { transaction: t });
    }

    const allPurchaseItemsReceived = inboundItems.every(item => {
      const receivedQuantity = Math.max(Number(item.received_quantity || 0), 0);
      return receivedQuantity >= Math.max(Number(item.quantity || 0), 0);
    });
    if (isPurchaseInbound && allPurchaseItemsReceived) {
      const incompleteSnItem = inboundItems.find(item => (
        Number(productMap.get(item.product_id)?.need_sn) === 1 &&
        !isPurchaseInboundItemProgressComplete(
          item,
          productMap.get(item.product_id)
        )
      ));
      if (incompleteSnItem) {
        fail(409, `商品 ${incompleteSnItem.product_name || incompleteSnItem.product_id} 的入库数量已完成，但SN数量不足，不能完成入库`);
      }
    }
    const shouldDeferInbound = Boolean(deferInbound || defer_inbound || action === 'defer' || requestedDeferredItemIds.length);
    if (shouldDeferInbound && !isPurchaseInbound) {
      fail(400, '只有采购入库支持暂缓入库');
    }
    const nextInboundStatus = isPurchaseInbound && !allPurchaseItemsReceived
      ? 'pending'
      : 'completed';
    const receiveTime = new Date();
    await inbound.update({
      status: nextInboundStatus,
      receive_user: user.name || user.staffId || user.phone || '',
      receive_time: receiveTime,
      update_time: receiveTime
    }, { transaction: t });

    if (isPurchaseInbound && nextInboundStatus === 'completed' && purchaseRequest) {
      await createPurchaseReimbursementAfterInbound(purchaseRequest, user, t);
    }

    await require('./nonPurchaseReceipt').completeInbound(inbound, user, t);

    if (isSalesReturnInbound) {
      const salesReturn = await SalesReturnRequest.findOne({
        where: { return_no: inbound.source_no },
        transaction: t,
        lock: t.LOCK.UPDATE
      });
      if (!salesReturn) fail(404, '销售退单申请不存在');
      if (salesReturn.status !== 'approved') {
        fail(409, '销售退单申请尚未审批通过');
      }
      await salesReturn.update({
        status: 'completed',
        approval_stage: 'completed',
        update_time: new Date()
      }, { transaction: t });
      await require('../sales/snSalesBonus').syncReturns(salesReturn.order_id, t);
      const orderItemsForReturn = await OrderItem.findAll({
        where: { order_id: salesReturn.order_id },
        attributes: ['item_id', 'quantity'],
        transaction: t
      });
      const completedReturnItems = await SalesReturnRequest.findAll({
        where: { order_id: salesReturn.order_id, status: 'completed' },
        include: [{ model: SalesReturnRequestItem, as: 'items', attributes: ['order_item_id', 'quantity'] }],
        transaction: t
      });
      const returnedByItemId = new Map();
      completedReturnItems.forEach(completedReturn => {
        (completedReturn.items || []).forEach(item => {
          const key = String(item.order_item_id || '');
          returnedByItemId.set(key, (returnedByItemId.get(key) || 0) + Number(item.quantity || 0));
        });
      });
      const fullyReturned = orderItemsForReturn.length > 0 && orderItemsForReturn.every(item => (
        (returnedByItemId.get(String(item.item_id)) || 0) >= Number(item.quantity || 0)
      ));
      await Order.update(
        { order_status: fullyReturned ? 'returned' : '已归档', update_time: new Date() },
        { where: { order_id: salesReturn.order_id }, transaction: t }
      );
      await createSalesReturnGrossProfitLedger({
        returnRequest: salesReturn,
        transaction: t,
        createdBy: user.name || user.staffId || 'system'
      });
      await createProductSettlementReturnAdjustment({
        returnRequest: salesReturn,
        transaction: t,
        createdBy: user.name || user.staffId || 'system'
      });
      const settlementOrder = await Order.findByPk(salesReturn.order_id, {
        include: [{ model: OrderItem }],
        transaction: t,
        lock: t.LOCK.UPDATE
      });
      const settlementItems = await SalesReturnRequestItem.findAll({
        where: { return_id: salesReturn.return_id },
        transaction: t,
        lock: t.LOCK.UPDATE
      });
      if (Number(settlementOrder.deposit_deduction_total)>0) {
        await require('../sales/depositReturn').restore(settlementOrder,salesReturn,t);
      } else {
        await restoreDepositForCompletedSalesReturn(settlementOrder, fullyReturned, t);
      }
      await createSalesReturnSettlement({
        invoiceFacts: (await require('../sales/invoiceFacts').loadFacts([settlementOrder.order_id], t)).get(settlementOrder.order_id) || [],
        returnRequest: salesReturn,
        order: settlementOrder,
        requestItems: settlementItems,
        user,
        transaction: t
      });
    }

    if (isTransferInbound) {
      const transfer = await Transfer.findOne({
        where: { transfer_no: inbound.source_no },
        transaction: t,
        lock: t.LOCK.UPDATE
      });
      if (!transfer) fail(404, '关联调拨单不存在');
      if (transfer.status === 'out_confirmed') {
        await transfer.update({
          status: 'completed',
          inbound_confirm_user: user.name || user.staffId,
          receiving_user: user.name || user.staffId,
          receiving_time: new Date()
        }, { transaction: t });
      } else if (transfer.status !== 'completed') {
        fail(400, '关联调拨单当前状态不允许入库');
      }
    }

    const response = {
      code: 0,
      message: nextInboundStatus === 'pending' ? '已入库到货商品，未到商品继续保留待入库' : '入库完成',
      data: {
        inboundStatus: nextInboundStatus,
        ...receiptProgress.summarize(inboundItems, nextInboundStatus),
        deferredItemIds: requestedDeferredItemIds
      }
    };
    if (isPurchaseInbound) await recordBusinessAction({businessType:'inbound',businessId:inboundId,businessNo:inbound.inbound_no,
      action:'receipt_batch',toStatus:nextInboundStatus,user,comment:String(requestId || ''),transaction:t,
      detail:{requestHash,before:beforeReceipt,items:items.map(item=>({...item})),response}});
    return response;
}

async function executeInbound(ctx) {
  ctx.body = await sequelize.transaction(transaction => executeInboundInTransaction({
    ...ctx.request.body, user: ctx.state.user, fail: ctx.throw.bind(ctx)
  }, transaction));
  if (ctx.body?.data?.inboundStatus === 'completed') {
    const { inboundId } = ctx.request.body;
    try {
      await require('../sales/lateReceipt').afterPurchase(inboundId, require('../sales/controller').salesStock);
    } catch (error) {
      console.error('入库已完成，订单成本将在归档时重查', inboundId, error.code || error.name);
    }
  }
}

// 由销售退单最终审批调用，事务由审批入口统一提交或回滚。
async function completeApprovedSalesReturnInbound({ inbound, user, transaction, fail }) {
  if (!transaction) throw new Error('退单自动入库必须使用审批事务');
  if (inbound.source_type !== 'SALES_RETURN' || inbound.status !== 'pending') {
    fail(409, '退单入库单状态无效');
  }
  const locationId = await resolveInventoryWriteLocation(Location, {
    storeId: inbound.store_id, field: 'normal_qty', transaction
  });
  const rows = await InboundItem.findAll({
    where: { inbound_id: inbound.inbound_id }, transaction, lock: transaction.LOCK.UPDATE
  });
  return executeInboundInTransaction({
    inboundId: inbound.inbound_id, user, fail,
    items: rows.map(item => ({
      inboundItemId: item.item_id, productId: item.product_id,
      quantity: Number(item.quantity), locationId, snCode: item.sn_code, pnCode: item.pn_code
    }))
  }, transaction);
}

/**
 * 入库操作 - 创建入库单
 */
async function inbound(ctx) {
  try {
    const user = ctx.state.user;
    const { storeId, sourceType, sourceNo, items } = ctx.request.body;
    if (!Array.isArray(items) || items.length === 0) ctx.throw(400, '请至少提交一条入库明细');
    const activeProducts = await assertActiveProducts(Product, items.map(item => item.productId || item.product_id));
    if (String(sourceType || '').trim().toLowerCase() === 'purchase') {
      for (const product of activeProducts) assertPurchasableService(product);
      for (const item of items) assertPurchasableService(null, item.pnCode || item.pn_code);
    }

    const inboundNo = generateInboundNo();
    const inboundId = generateUUID();

    const totalQuantity = items.reduce((sum, item) => sum + (item.quantity || 0), 0);

    await Inbound.create({
      inbound_id: inboundId,
      inbound_no: inboundNo,
      store_id: storeId,
      source_type: sourceType,
      source_no: sourceNo,
      total_quantity: totalQuantity,
      status: 'pending',
      create_user: user.name,
      create_time: new Date(),
      update_time: new Date()
    });

    for (const item of items) {
      await InboundItem.create({
        inbound_id: inboundId,
        product_id: item.productId,
        product_name: item.productName,
        pn_code: item.pnCode,
        unit_price: item.unitPrice,
        quantity: item.quantity,
        remark: item.remark
      });
    }

    ctx.body = { inboundId, inboundNo, message: '入库单创建成功' };
  } catch (error) {
    console.error('Error in inbound:', error);
    throw error;
  }
}

/**
 * 出库操作
 */
async function outbound(ctx) {
  const user = ctx.state.user;
  const { storeId, outType, items } = ctx.request.body;

  const outboundNo = generateOutboundNo();
  const outboundId = generateUUID();

  ctx.body = { outboundId, outboundNo, message: '出库成功' };
}

/**
 * 调拨操作 - 创建调拨申请
 */
function normalizeTransferRemark(value) {
  return String(value || '').trim().slice(0, 2000);
}

function buildTransferInboundSnState(storeId, targetLocation, fallbackInventoryType) {
  return {
    store_id: storeId,
    status: 'in_stock',
    location_id: targetLocation?.location_id || null,
    inventory_type: normalizeInventoryQuantityField(targetLocation?.type || fallbackInventoryType)
  };
}

function resolveTransferInboundLocationId({
  requestedLocationId = '',
  defaultLocationId = '',
  alreadyInDestination = false,
  currentLocationId = '',
  destinationLocationIds = new Set()
} = {}) {
  const requested = String(requestedLocationId || '').trim();
  if (requested) return requested;

  const current = String(currentLocationId || '').trim();
  if (alreadyInDestination && current && destinationLocationIds.has(current)) return current;

  return String(defaultLocationId || '').trim();
}

async function transfer(ctx) {
  const t = await sequelize.transaction();
  try {
    const user = ctx.state.user;
    const { fromStoreId, toStoreId, deliveryPlatformId, deliveryPlatformName, freightAmount, remark,
      freight_platform_id, freight_platform_name, freight_amount } = ctx.request.body;
    const normalizedRemark = normalizeTransferRemark(remark);
    const normalizedFreightPlatformId = deliveryPlatformId || freight_platform_id || '';
    const normalizedFreightPlatformName = deliveryPlatformName || freight_platform_name || '';
    const rawFreightAmount = freightAmount === undefined ? freight_amount : freightAmount;
    const normalizedFreightAmount = Number.isFinite(Number(rawFreightAmount))
      ? Math.max(0, Number(Number(rawFreightAmount).toFixed(2)))
      : 0;
    const shipping = await require('../finance/freightService').shipment({
      platformId: normalizedFreightPlatformId, platformName: normalizedFreightPlatformName, amount: normalizedFreightAmount,
      expressNo: ctx.request.body.expressNo ?? ctx.request.body.express_no, transaction: t
    });
    const rawItems = Array.isArray(ctx.request.body.items) ? ctx.request.body.items : [];
    const items = rawItems.map(normalizeTransferItem);

    if (!fromStoreId || !toStoreId) {
      ctx.throw(400, '请选择调出和调入门店');
    }
    if (String(fromStoreId).trim() === String(toStoreId).trim()) {
      ctx.throw(400, '调出和调入门店不能相同');
    }
    const rental = ctx.request.body.rentalOnly === true;
    const transferScope = await assertTransferScope(ctx, fromStoreId, toStoreId, rental);
    if (rental) {
      await assertTransferStoreScope(ctx, fromStoreId);
      rentalTransfer.validateLines(rawItems);
      rentalTransfer.validateLines(items);
    }
    if (items.length === 0) {
      ctx.throw(400, '????????');
    }
    if (items.some(item => !item.productId)) {
      ctx.throw(400, '?????????');
    }

    const productIds = [...new Set(items.map(item => item.productId))];
    await assertActiveProducts(Product, productIds, { transaction: t });
    const products = await Product.findAll({
      where: { product_id: { [Op.in]: productIds }, is_deleted: 0 },
      transaction: t
    });
    const productMap = new Map(products.map(product => [product.product_id, product]));
    const normalizedItems = [];

    for (const item of items) {
      const product = productMap.get(item.productId);
      if (!product) {
        ctx.throw(400, `????????${item.productId || '-'}`);
      }

      if (item.productCode && String(product.product_code || '') !== item.productCode) {
        ctx.throw(400, `商品编码 ${item.productCode} 与商品记录不一致`);
      }

      if (item.pnCode && !(await productHasPn(product, item.pnCode, t))) {
        ctx.throw(400, `PN ${item.pnCode} 不属于商品编码 ${item.productId}`);
      }

      if (item.snId || item.snCode) {
        if (!item.snId || !item.snCode) {
          ctx.throw(400, `?? ${product.name} ?SN?????`);
        }
        const sn = await ProductSn.findOne({
          where: {
            sn_id: item.snId,
            sn_code: item.snCode,
            product_id: item.productId,
            store_id: fromStoreId,
            status: 'in_stock',
            is_deleted: 0
          },
          transaction: t
        });
        if (!sn) {
          ctx.throw(400, `SN?[${item.snCode}]???????????`);
        }
        if (rental && Number(product.need_sn) !== 1) ctx.throw(400, '租赁样机必须为 SN 商品');
        await assertTransferSnOutbound(sn, toStoreId, t, rental);
        normalizedItems.push({ ...item, quantity: 1, productName: product.name });
        continue;
      }

      const quantity = Math.max(parseInt(item.quantity || 1, 10), 1);
      // The request records the product demand only. Stock is checked and deducted when the source store confirms shipment.
      normalizedItems.push({
        productId: item.productId,
        snId: null,
        snCode: '',
        pnCode: item.pnCode || item.pn_code || '',
        quantity,
        productName: product.name
      });
    }

    const transferNo = generateTransferNo();
    const transferId = generateUUID();
    const totalQuantity = normalizedItems.reduce((sum, item) => sum + Number(item.quantity || 1), 0);

    await Transfer.create({
      rental_only: rental ? 1 : 0,
      applicant_staff_id: user.staffId,
      transfer_id: transferId,
      transfer_no: transferNo,
      from_store_id: fromStoreId,
      to_store_id: toStoreId,
      ...shipping,
      freight_amount: normalizedFreightAmount,
      total_quantity: totalQuantity,
      outbound_quantity: 0,
      remaining_quantity: totalQuantity,
      remaining_status: 'pending',
      status: 'pending',
      apply_user: user.name || user.staffId,
      remark: normalizedRemark || null,
      distributor_id: transferScope.distributorId,
      region_id: transferScope.regionId
    }, { transaction: t });

    await recordBusinessAction({
      businessType: 'inventory_transfer',
      businessId: transferId,
      businessNo: transferNo,
      action: 'submitted',
      toStatus: 'pending',
      user,
      transaction: t
    });

    for (const item of normalizedItems) {
      await TransferItem.create({
        transfer_id: transferId,
        product_id: item.productId,
        pn_code: item.pnCode || item.pn_code || '',
        sn_id: item.snId || null,
        sn_code: item.snCode || '',
        quantity: item.quantity || 1
      }, { transaction: t });

      if (item.snId && item.snCode) {
        await SnLog.create({
          log_id: generateUUID(),
          sn_id: item.snId,
          sn_code: item.snCode,
          product_id: item.productId,
          store_id: fromStoreId,
          action: 'transfer_out',
          remark: `申请调拨：${fromStoreId} → ${toStoreId}，单号：${transferNo}`,
          create_user: user.name || user.staffId
        }, { transaction: t });
      }
    }

    await syncFreightRecord({
      sourceType: 'transfer',
      sourceId: transferId,
      sourceNo: transferNo,
      platformId: shipping.freight_platform_id,
      platformName: shipping.freight_platform_name,
      expressNo: shipping.express_no,
      amount: normalizedFreightAmount,
      fromStoreId,
      toStoreId,
      items: normalizedItems,
      status: 'active',
      user,
      transaction: t
    });

    await t.commit();
    ctx.body = { code: 0, data: { transferId, transferNo }, message: '调拨申请已提交' };
  } catch (err) {
    try {
      await t.rollback();
    } catch (rollbackError) {
      console.error('transfer rollback error:', rollbackError);
    }
    if (err.status) throw err;
    console.error('transfer error:', err);
    throw err;
  }
}

function buildTransferProductKeywordCondition(value) {
  const keyword = String(value || '').trim();
  if (!keyword) return null;
  const pattern = sequelize.escape(`%${keyword.replace(/[!%_]/g, '!$&')}%`);
  return sequelize.literal(`EXISTS (
    SELECT 1 FROM T_TRANSFER_ITEM search_item
    LEFT JOIN T_PRODUCT search_product ON search_product.PRODUCT_ID = search_item.PRODUCT_ID
    WHERE search_item.TRANSFER_ID = Transfer.TRANSFER_ID AND search_item.QUANTITY > 0
      AND (search_product.NAME LIKE ${pattern} ESCAPE '!'
        OR search_product.PRODUCT_CODE LIKE ${pattern} ESCAPE '!'
        OR search_product.MANUFACTURER_CODE LIKE ${pattern} ESCAPE '!'
        OR search_item.PN_CODE LIKE ${pattern} ESCAPE '!'
        OR EXISTS (SELECT 1 FROM T_PRODUCT_PN search_pn
          WHERE search_pn.PRODUCT_ID = search_item.PRODUCT_ID
            AND search_pn.STATUS = 1 AND search_pn.IS_DELETED = 0
            AND search_pn.PN_CODE LIKE ${pattern} ESCAPE '!'))
  )`);
}

async function getTransferList(ctx) {
  try {
    const {
      status,
      fromStoreId,
      toStoreId,
      transferNo,
      productKeyword,
      startDate,
      endDate,
      history,
      page = 1,
      pageSize = 20
    } = ctx.query;
    const user = ctx.state.user || {};
    const visibilityLevel = getTransferVisibilityLevel(user);
    let distributorStoreIds = user.accessibleStoreIds || [];

    if (visibilityLevel === 'distributor') {
      const visibleDistributorIds = accessibleDistributorIds(user);
      if (visibleDistributorIds.includes('*') || visibleDistributorIds.length) {
        const stores = await Store.findAll({
          where: { distributor_id: visibleDistributorIds.includes('*') ? { [Op.ne]: null } : { [Op.in]: visibleDistributorIds }, is_deleted: 0, status: 1 },
          attributes: ['store_id']
        });
        distributorStoreIds = stores.map(store => store.store_id);
      } else if ((!Array.isArray(distributorStoreIds) || distributorStoreIds.length === 0) && !getUserRoles(user).includes('boss')) {
        ctx.body = formatPaginatedResult([], { page, pageSize, count: 0 });
        return;
      }
    }

    const where = { [Op.and]: transferReadScope(user, distributorStoreIds) };
    if (status) where[Op.and].push({ status });
    if (fromStoreId) where[Op.and].push({ from_store_id: fromStoreId });
    if (toStoreId) where[Op.and].push({ to_store_id: toStoreId });
    if (transferNo) where[Op.and].push({ transfer_no: { [Op.like]: `%${String(transferNo).trim()}%` } });
    const productCondition = buildTransferProductKeywordCondition(productKeyword);
    if (productCondition) where[Op.and].push(productCondition);
    const fieldSearch = productSearch.fieldExpressions(sequelize, ctx.query, 'field_product');
    if (fieldSearch) where[Op.and].push(sequelize.literal(`EXISTS (SELECT 1 FROM T_TRANSFER_ITEM field_item JOIN T_PRODUCT field_product ON field_product.PRODUCT_ID=field_item.PRODUCT_ID WHERE field_item.TRANSFER_ID=Transfer.TRANSFER_ID AND field_item.QUANTITY>0 AND ${fieldSearch})`));
    if (startDate || endDate) {
      const createTime = {};
      if (startDate) createTime[Op.gte] = `${String(startDate).slice(0, 10)} 00:00:00`;
      if (endDate) createTime[Op.lte] = `${String(endDate).slice(0, 10)} 23:59:59`;
      where[Op.and].push({ create_time: createTime });
    }

    const { count, rows } = await Transfer.findAndCountAll({
      where,
      distinct: true,
      include: [
        { model: Store, as: 'FromStore', attributes: ['store_id', 'name'] },
        { model: Store, as: 'ToStore', attributes: ['store_id', 'name'] },
        { model: TransferItem, attributes: ['item_id', 'product_id', 'pn_code', 'sn_id', 'sn_code', 'quantity'] }
      ],
      order: String(history || '') === '1' || String(history || '').toLowerCase() === 'true'
        ? [['create_time', 'DESC'], ['transfer_id', 'DESC']]
        : buildPendingFirstOrder(sequelize, {
            statusColumn: 'Transfer.status',
            pendingStatuses: ['pending', 'out_confirmed'],
            dateColumns: ['Transfer.create_time'],
            idColumn: 'Transfer.transfer_id'
          }),
      ...paginate({}, { page, pageSize })
    });

    const productIds = [...new Set(rows.flatMap(row => (row.TransferItems || []).map(item => item.product_id)).filter(Boolean))];
    const products = productIds.length > 0
      ? await Product.findAll({ where: { product_id: { [Op.in]: productIds } }, attributes: ['product_id', 'product_code', 'name', 'need_sn'] })
      : [];
    const productMap = new Map(products.map(product => [product.product_id, product]));
    const transferNos = rows.map(row => row.transfer_no).filter(Boolean);
    const transferInbounds = transferNos.length
      ? await Inbound.findAll({
          where: { source_type: 'TRANSFER', source_no: { [Op.in]: transferNos } },
          attributes: ['inbound_id', 'inbound_no', 'source_no', 'store_id', 'status'],
          raw: true
        })
      : [];
    const inboundMap = new Map(transferInbounds.map(row => [row.source_no, row]));

    const list = rows.map(row => {
      const data = row.toJSON();
      rentalActions(data, user, distributorStoreIds);
      const summary = transferQuantitySummary(data, data.TransferItems || []);
      data.total_quantity = summary.totalQuantity;
      data.outbound_quantity = summary.outboundQuantity;
      data.remaining_quantity = summary.remainingQuantity;
      data.remaining_status = summary.remainingStatus;
      data.TransferItems = visibleTransferItems(data.TransferItems || []).map(item => {
        const product = productMap.get(item.product_id);
        return {
          ...item,
          product_name: product?.name || '',
          product_code: product?.product_code || item.product_id || '',
          need_sn: product?.need_sn || 0
        };
      });
      const inbound = inboundMap.get(data.transfer_no);
      return {
        ...data,
        from_store_name: data.FromStore?.name || '',
        to_store_name: data.ToStore?.name || '',
        inbound_id: inbound?.inbound_id || '',
        inbound_no: inbound?.inbound_no || '',
        inbound_status: inbound?.status || ''
      };
    });

    ctx.body = formatPaginatedResult(list, { page, pageSize, count });
  } catch (err) {
    console.error('getTransferList error:', err);
    ctx.throw(500, '查询调拨列表失败');
  }
}

async function getTransferDetail(ctx) {
  const { transferId } = ctx.params;
  const transfer = await Transfer.findByPk(transferId, {
    include: [
      { model: Store, as: 'FromStore', attributes: ['store_id', 'name', 'distributor_id'] },
      { model: Store, as: 'ToStore', attributes: ['store_id', 'name', 'distributor_id'] },
      { model: TransferItem, attributes: ['item_id', 'product_id', 'pn_code', 'sn_id', 'sn_code', 'quantity'] }
    ]
  });
  if (!transfer) ctx.throw(404, '调拨单不存在');
  const user = ctx.state.user || {};
  let visibleStoreIds = user.accessibleStoreIds || [];
  if (getTransferVisibilityLevel(user) === 'distributor' && accessibleDistributorIds(user).length) {
    const visibleDistributorIds = accessibleDistributorIds(user);
    const stores = await Store.findAll({
      where: { distributor_id: visibleDistributorIds.includes('*') ? { [Op.ne]: null } : { [Op.in]: visibleDistributorIds }, is_deleted: 0, status: 1 },
      attributes: ['store_id']
    });
    visibleStoreIds = stores.map(store => store.store_id);
  }
  const visible = await Transfer.findOne({
    where: {
      transfer_id: transfer.transfer_id,
      [Op.and]: transferReadScope(user, visibleStoreIds)
    },
    attributes: ['transfer_id']
  });
  if (!visible) ctx.throw(403, '无权查看该调拨记录');
  if (String(ctx.query.trace || '') === '1' && !canViewSnTraceReference(user, {
    store_id: transfer.store_id,
    from_store_id: transfer.from_store_id,
    to_store_id: transfer.to_store_id,
    distributor_id: transfer.distributor_id || transfer.FromStore?.distributor_id || transfer.ToStore?.distributor_id,
    creator_names: [transfer.apply_user]
  })) {
    ctx.throw(403, '无权查看该调拨原始订单');
  }

  const data = transfer.toJSON();
  rentalActions(data, user, visibleStoreIds);
  const summary = transferQuantitySummary(data, data.TransferItems || []);
  data.total_quantity = summary.totalQuantity;
  data.outbound_quantity = summary.outboundQuantity;
  data.remaining_quantity = summary.remainingQuantity;
  data.remaining_status = summary.remainingStatus;
  const productIds = [...new Set((data.TransferItems || []).map(item => item.product_id).filter(Boolean))];
  const products = productIds.length
    ? await Product.findAll({ where: { product_id: { [Op.in]: productIds } }, attributes: ['product_id', 'name', 'product_code', 'need_sn'], raw: true })
    : [];
  const productMap = new Map(products.map(product => [product.product_id, product]));
  data.TransferItems = visibleTransferItems(data.TransferItems || []).map(item => ({
    ...item,
    product_name: productMap.get(item.product_id)?.name || '',
    product_code: productMap.get(item.product_id)?.product_code || item.product_id || '',
    need_sn: productMap.get(item.product_id)?.need_sn || 0
  }));
  data.from_store_name = data.FromStore?.name || '';
  data.to_store_name = data.ToStore?.name || '';
  data.action_logs = await listBusinessActions('inventory_transfer', transfer.transfer_id);
  ctx.body = { code: 0, data };
}

/**
 * 确认调拨出库（原门店操作）
 */
async function confirmTransferOutPartial(ctx) {
  const t = await sequelize.transaction();
  const createdShippingPhotoPaths = [];
  try {
    const user = ctx.state.user || {};
    const body = ctx.request.body || {};
    const transferId = body.transferId || body.transfer_id;
    const selections = parseArrayBodyValue(body.items).filter(Boolean);
    let shippingPhotos = [];
    const remainingAction = String(body.remainingAction || 'reject').trim().toLowerCase();
    const byItem = new Map();
    const byProduct = new Map();
    selections.forEach(selection => {
      const itemId = selection.itemId || selection.item_id;
      const productId = selection.productId || selection.product_id;
      if (itemId) {
        const key = String(itemId);
        if (!byItem.has(key)) byItem.set(key, []);
        byItem.get(key).push(selection);
      }
      if (productId) {
        const key = String(productId);
        if (!byProduct.has(key)) byProduct.set(key, []);
        byProduct.get(key).push(selection);
      }
    });
    if (!transferId) ctx.throw(400, '调拨单ID不能为空');

    const transfer = await Transfer.findByPk(transferId, {
      include: [{ model: TransferItem }],
      transaction: t,
      lock: t.LOCK.UPDATE
    });
    if (!transfer) ctx.throw(404, '调拨单不存在');
    await assertTransferOperationStore(ctx, transfer.from_store_id);
    if (transfer.status !== 'pending') ctx.throw(400, '调拨单当前不是待出库确认状态');
    const persistedPhotos = await persistTransferShippingPhotos(ctx, transferId);
    shippingPhotos = persistedPhotos.photos;
    createdShippingPhotoPaths.push(...persistedPhotos.storedPaths);
    if (!shippingPhotos.length) ctx.throw(400, '请至少上传一张发货照片');

    const requestItems = getPendingTransferItems(transfer.TransferItems || []);
    if (!requestItems.length) ctx.throw(400, '调拨单没有待处理明细');
    if (rentalTransfer.isRental(transfer)) rentalTransfer.validateLines(requestItems);
    const preselectedSnItems = requestItems.filter(item => buildPreselectedTransferSelection(item));
    if (!selections.length && !preselectedSnItems.length) {
      ctx.throw(400, '请至少选择一项出库商品');
    }
    const productIds = [...new Set(requestItems.map(item => item.product_id).filter(Boolean))];
    await assertActiveProducts(Product, productIds, { transaction: t });
    const products = await Product.findAll({
      where: { product_id: { [Op.in]: productIds }, is_deleted: 0 },
      transaction: t
    });
    const productMap = new Map(products.map(product => [String(product.product_id), product]));
    const selectedSnIds = new Set();
    let outboundQuantity = 0;

    for (const requestItem of requestItems) {
      const product = productMap.get(String(requestItem.product_id));
      if (!product) ctx.throw(400, `商品 ${requestItem.product_id} 不存在`);
      if (rentalTransfer.isRental(transfer) && Number(product.need_sn) !== 1) ctx.throw(409,'租赁样机商品属性有变，请重新核实');
      const preselected = buildPreselectedTransferSelection(requestItem);
      const selected = byItem.get(String(requestItem.item_id))
        || byProduct.get(String(requestItem.product_id))
        || (preselected ? [preselected] : []);
      if (!selected.length) ctx.throw(400, `请选择商品 ${product.name || requestItem.product_id} 的出库库存`);

      if (preselected) {
        if (Number(product.need_sn) !== 1) {
          ctx.throw(400, `商品 ${product.name} 的调拨明细不能绑定 SN`);
        }
        if (selected.length !== 1) {
          ctx.throw(400, `SN商品 ${product.name} 必须使用原SN`);
        }
        const selectedSnId = selected[0].snId || selected[0].sn_id || selected[0].inventoryId || selected[0].inventory_id || '';
        const selectedSnCode = String(selected[0].snCode || selected[0].sn_code || '').trim();
        if ((preselected.snId && String(selectedSnId) !== String(preselected.snId))
          || (preselected.snCode && selectedSnCode !== String(preselected.snCode).trim())) {
          ctx.throw(400, `SN ${preselected.snCode || preselected.snId} 不允许替换`);
        }
        if (!preselected.snId || !preselected.snCode) {
          ctx.throw(400, `SN商品 ${product.name} 必须填写具体SN`);
        }
        const sn = await ProductSn.findOne({
          where: {
            sn_id: preselected.snId,
            sn_code: preselected.snCode,
            product_id: requestItem.product_id,
            store_id: transfer.from_store_id,
            status: 'in_stock',
            is_deleted: 0
          },
          transaction: t,
          lock: t.LOCK.UPDATE
        });
        if (!sn) ctx.throw(400, `SN ${preselected.snCode} 不在调出门店可用库存中`);
        const pnCode = String(selected[0].pnCode || selected[0].pn_code || selected[0].pn || requestItem.pn_code || sn.pn_code || '').trim();
        if (!pnCode || !(await productHasPn(product, pnCode, t))) {
          ctx.throw(400, `请选择商品 ${product.name} 的有效PN`);
        }
        if (sn.pn_code && !samePnCode(sn.pn_code, pnCode)) {
          ctx.throw(400, `SN ${preselected.snCode} 与PN ${pnCode} 不匹配`);
        }
        if (selectedSnIds.has(String(sn.sn_id))) {
          ctx.throw(400, `SN ${sn.sn_code} 不能重复选择`);
        }
        selectedSnIds.add(String(sn.sn_id));
        await assertTransferSnOutbound(sn, transfer.to_store_id, t, rentalTransfer.isRental(transfer));
        await sn.update({ status: 'transferring' }, { transaction: t });
        await requestItem.update({ pn_code: pnCode, quantity: 1 }, { transaction: t });
        await SnLog.create({
          log_id: generateUUID(),
          sn_id: sn.sn_id,
          sn_code: sn.sn_code,
          product_id: requestItem.product_id,
          store_id: transfer.from_store_id,
          action: 'transfer_out_confirm',
          remark: `调拨出库确认：${transfer.from_store_id} → ${transfer.to_store_id}，单号：${transfer.transfer_no}`,
          create_user: user.name || user.staffId
        }, { transaction: t });
        await syncSerializedInventoryBalance({ productId: requestItem.product_id, storeId: transfer.from_store_id, transaction: t });
        outboundQuantity += 1;
        continue;
      }

      if (Number(product.need_sn) === 1) {
        if (selected.length > Number(requestItem.quantity || 0)) {
          ctx.throw(400, `商品 ${product.name} 选择的SN数量超过申请数量`);
        }
        const defaultPn = String(selected[0].pnCode || selected[0].pn_code || selected[0].pn || requestItem.pn_code || '').trim();
        if (!defaultPn || !(await productHasPn(product, defaultPn, t))) {
          ctx.throw(400, `请选择商品 ${product.name} 的有效PN`);
        }
        await requestItem.update({ quantity: 0, pn_code: defaultPn }, { transaction: t });
        for (const selection of selected) {
          const snId = selection.snId || selection.sn_id || selection.inventoryId || selection.inventory_id || '';
          const snCode = String(selection.snCode || selection.sn_code || '').trim();
          const pnCode = String(selection.pnCode || selection.pn_code || selection.pn || defaultPn).trim();
          if (!snId || !snCode) ctx.throw(400, `SN商品 ${product.name} 必须填写具体SN`);
          if (selectedSnIds.has(String(snId))) ctx.throw(400, `SN ${snCode} 不能重复选择`);
          selectedSnIds.add(String(snId));
          if (!(await productHasPn(product, pnCode, t))) ctx.throw(400, `PN ${pnCode} 不属于商品 ${product.name}`);
          const sn = await ProductSn.findOne({
            where: {
              sn_id: snId,
              sn_code: snCode,
              product_id: requestItem.product_id,
              store_id: transfer.from_store_id,
              status: 'in_stock',
              is_deleted: 0
            },
            transaction: t,
            lock: t.LOCK.UPDATE
          });
          if (!sn) ctx.throw(400, `SN ${snCode} 不在调出门店可用库存中`);
          if (sn.pn_code && !samePnCode(sn.pn_code, pnCode)) ctx.throw(400, `SN ${snCode} 与PN ${pnCode} 不匹配`);
          await assertTransferSnOutbound(sn, transfer.to_store_id, t, rentalTransfer.isRental(transfer));
          await sn.update({ status: 'transferring' }, { transaction: t });
          await TransferItem.create({
            transfer_id: transfer.transfer_id,
            product_id: requestItem.product_id,
            pn_code: pnCode,
            sn_id: sn.sn_id,
            sn_code: sn.sn_code,
            quantity: 1
          }, { transaction: t });
          await SnLog.create({
            log_id: generateUUID(),
            sn_id: sn.sn_id,
            sn_code: sn.sn_code,
            product_id: requestItem.product_id,
            store_id: transfer.from_store_id,
            action: 'transfer_out_confirm',
            remark: `调拨出库确认：${transfer.from_store_id} → ${transfer.to_store_id}，单号：${transfer.transfer_no}`,
            create_user: user.name || user.staffId
          }, { transaction: t });
          outboundQuantity += 1;
        }
        await syncSerializedInventoryBalance({ productId: requestItem.product_id, storeId: transfer.from_store_id, transaction: t });
        continue;
      }

      const selectedQuantity = Math.max(selected.reduce((sum, row) => {
        const value = Number(row.quantity);
        return sum + (Number.isFinite(value) && value > 0 ? value : 1);
      }, 0), 1);
      if (selectedQuantity > Number(requestItem.quantity || 0)) {
        ctx.throw(400, `商品 ${product.name} 选择的数量超过申请数量`);
      }
      const selectedPn = String(selected[0].pnCode || selected[0].pn_code || selected[0].pn || requestItem.pn_code || '').trim();
      if (!selectedPn || !(await productHasPn(product, selectedPn, t))) {
        ctx.throw(400, `请选择商品 ${product.name} 的有效PN`);
      }
      const availableQty = await getTransferableStock(product, requestItem.product_id, transfer.from_store_id, t);
      if (availableQty < selectedQuantity) ctx.throw(400, `商品 ${product.name} 库存不足`);
      await requestItem.update({ quantity: selectedQuantity, pn_code: selectedPn }, { transaction: t });
      await require('./foundationMovement').saveInventory(`transfer_item:${requestItem.item_id}`, requestItem.product_id, transfer.from_store_id, 'normal_qty', '', t, selectedQuantity);
      await updateInventory(requestItem.product_id, transfer.from_store_id, 'normal_qty', -selectedQuantity, t);
      outboundQuantity += selectedQuantity;
    }

    const totalQuantity = Math.max(Number(transfer.total_quantity || 0), 0);
    const remainingQuantity = Math.max(totalQuantity - outboundQuantity, 0);
    if (remainingQuantity > 0 && remainingAction !== 'reject') {
      ctx.throw(400, '部分出库必须确认拒收剩余数量');
    }
    const actualItems = visibleTransferItems(await TransferItem.findAll({
      where: { transfer_id: transfer.transfer_id },
      transaction: t
    }));
    const productMapForInbound = new Map(products.map(product => [String(product.product_id), product]));
    await transfer.update({
      status: 'out_confirmed',
      outbound_quantity: outboundQuantity,
      remaining_quantity: remainingQuantity,
      remaining_status: remainingQuantity > 0 ? 'rejected' : 'fulfilled',
      confirm_user: user.name || user.staffId,
      shipping_user: user.name || user.staffId,
      shipping_photos: shippingPhotos,
      shipping_time: new Date()
    }, { transaction: t });
    await recordBusinessAction({
      businessType: 'inventory_transfer',
      businessId: transfer.transfer_id,
      businessNo: transfer.transfer_no,
      action: remainingQuantity > 0 ? 'outbound_partially_confirmed' : 'outbound_confirmed',
      fromStatus: 'pending',
      toStatus: 'out_confirmed',
      user,
      detail: { shippingPhotos: shippingPhotos.length, outboundQuantity, remainingQuantity, remainingAction },
      transaction: t
    });
    await ensureTransferInbound(transfer, actualItems.map(item => ({
      product_id: item.product_id,
      product_name: productMapForInbound.get(String(item.product_id))?.name || '',
      pn_code: item.pn_code,
      sn_id: item.sn_id,
      sn_code: item.sn_code,
      quantity: item.quantity
    })), t);
    await t.commit();
    ctx.body = {
      code: 0,
      data: { transferId: transfer.transfer_id, outboundQuantity, remainingQuantity, remainingStatus: remainingQuantity > 0 ? 'rejected' : 'fulfilled' },
      message: remainingQuantity > 0 ? '部分出库已确认，剩余数量已拒收' : '出库已确认'
    };
  } catch (err) {
    await t.rollback();
    await Promise.all(createdShippingPhotoPaths.map(filePath => fs.promises.unlink(filePath).catch(() => {})));
    if (err.status) ctx.throw(err.status, err.message);
    console.error('confirmTransferOut partial error:', err);
    ctx.throw(500, '出库确认失败');
  }
}

async function confirmTransferOut(ctx) {
  const t = await sequelize.transaction();
  try {
    const user = ctx.state.user;
    const { transferId } = ctx.request.body;
    const requestedSelections = Array.isArray(ctx.request.body.items) ? ctx.request.body.items.filter(Boolean) : [];
    const selectedSnByItemId = new Map(
      requestedSelections
        .map(item => ({
          itemId: item && (item.itemId || item.item_id || item.transferItemId || item.transfer_item_id),
          snId: item && (item.snId || item.sn_id || item.inventoryId || item.inventory_id)
        }))
        .filter(item => item.itemId && item.snId)
        .map(item => [String(item.itemId), item.snId])
    );
    const selectedByProductId = new Map();
    requestedSelections.forEach(item => {
      const productId = item.productId || item.product_id;
      if (!productId) return;
      if (!selectedByProductId.has(String(productId))) selectedByProductId.set(String(productId), []);
      selectedByProductId.get(String(productId)).push(item);
    });
    const selectedSnIds = new Set();
    const shippingPhotos = Array.isArray(ctx.request.body.shippingPhotos) ? ctx.request.body.shippingPhotos.filter(Boolean).slice(0, 9) : [];

    const transfer = await Transfer.findByPk(transferId, {
      include: [{ model: TransferItem }],
      transaction: t
    });

    if (!transfer) {
      ctx.throw(404, '??????');
    }
    assertStoreVisible(ctx, transfer.from_store_id);
    const pendingTransferStatuses = new Set(['pending', 'requested', 'applied', 'shipping']);
    if (!pendingTransferStatuses.has(String(transfer.status || '').toLowerCase())) {
      ctx.throw(400, '???????????');
    }

    const items = transfer.TransferItems || [];
    if (!requestedSelections.length) {
      ctx.throw(400, '请先选择实际出库商品');
    }
    if (!shippingPhotos.length) {
      ctx.throw(400, '请上传至少一张出库凭证照片');
    }
    const productIds = [...new Set(items.map(item => item.product_id).filter(Boolean))];
    await assertActiveProducts(Product, productIds, { transaction: t });
    const products = productIds.length > 0
      ? await Product.findAll({ where: { product_id: { [Op.in]: productIds } }, transaction: t })
      : [];
    const productMap = new Map(products.map(product => [product.product_id, product]));

    for (const item of items) {
      const product = productMap.get(item.product_id);
      let snId = item.sn_id;
      let snCode = item.sn_code;
      const quantity = Number(item.quantity || 1);
      const productSelections = selectedByProductId.get(String(item.product_id)) || [];
      const selected = selectedSnByItemId.get(String(item.item_id))
        ? requestedSelections.find(selection => String(selection.itemId) === String(item.item_id))
        : productSelections[0];
      const selectedPnCode = String(selected?.pnCode || selected?.pn_code || selected?.pn || '').trim();
      if (!selectedPnCode) {
        ctx.throw(400, `商品 ${product?.name || item.product_id} 出库时必须选择 PN`);
      }
      if (selected && String(selected.productId || selected.product_id) !== String(item.product_id)) {
        ctx.throw(400, '出库商品与申请商品不一致');
      }

      if (!(await productHasPn(product, selectedPnCode, t))) {
        ctx.throw(400, `PN ${selectedPnCode} 不属于商品编码 ${item.product_id}`);
      }

      if (product && Number(product.need_sn) === 1) {
        const selectedSnId = selected?.snId || selected?.inventoryId || selected?.inventory_id || '';
        const selectedSnCode = String(selected?.snCode || selected?.sn_code || '').trim();
        if (!selectedSnId || !selectedSnCode) {
          ctx.throw(400, `商品 ${product.name} 为 SN 商品，必须选择 SN`);
        }
        const selectedSn = await ProductSn.findOne({
          where: {
            sn_id: selectedSnId,
            sn_code: selectedSnCode,
            product_id: item.product_id,
            store_id: transfer.from_store_id,
            status: 'in_stock',
            is_deleted: 0
          },
          transaction: t
        });
        if (!selectedSn) {
          ctx.throw(400, `SN ${selectedSnCode} 不属于调出门店的商品编码 ${item.product_id}`);
        }
        if (selectedSn.pn_code && !samePnCode(selectedSn.pn_code, selectedPnCode)) {
          ctx.throw(400, `SN ${selectedSnCode} 与选择的 PN 不匹配`);
        }
        snId = selectedSn.sn_id;
        snCode = selectedSn.sn_code;
      }

      if (!snId && product && Number(product.need_sn) === 1) {
        snId = selectedSnByItemId.get(String(item.item_id)) || selected?.snId || selected?.inventoryId || selected?.inventory_id || '';
        if (!snId) {
          ctx.throw(400, `商品 ${product.name} 需要选择SN后才能确认出库`);
        }
      }

      if (snId && !snCode) {
        if (selectedSnIds.has(snId)) {
          ctx.throw(400, '同一个SN不能重复选择');
        }
        selectedSnIds.add(snId);

        const sn = await ProductSn.findOne({
          where: {
            sn_id: snId,
            product_id: item.product_id,
            store_id: transfer.from_store_id,
            status: 'in_stock',
            is_deleted: 0
          },
          transaction: t
        });
        if (!sn) {
          ctx.throw(400, `商品 ${product?.name || item.product_id} 选择的SN不在当前门店可用库存中`);
        }
        snId = sn.sn_id;
        snCode = sn.sn_code;
      } else if (snId) {
        if (selectedSnIds.has(snId)) {
          ctx.throw(400, '同一个SN不能重复选择');
        }
        selectedSnIds.add(snId);
      }

      // 无论 SN 是通过下拉选择还是手工传入，都必须把 SN 关联持久化到调拨明细。
      // 否则确认入库时无法从 T_TRANSFER_ITEM 找到对应 ProductSn，SN 会一直停留在 transferring。
      if (snId && snCode) {
        await item.update({
          pn_code: selectedPnCode,
          sn_id: snId,
          sn_code: snCode,
          quantity: 1
        }, { transaction: t });
      }

      if (!item.pn_code || item.pn_code !== selectedPnCode) {
        await item.update({ pn_code: selectedPnCode }, { transaction: t });
      }

      if (selected && selected.productId && String(selected.productId) !== String(item.product_id)) {
        ctx.throw(400, '出库商品与申请商品不一致');
      }
      if (product && Number(product.need_sn) !== 1) {
        const availableQty = await getTransferableStock(product, item.product_id, transfer.from_store_id, t);
        if (availableQty < quantity) {
          ctx.throw(400, `商品 ${product.name} 当前库存不足，现有${availableQty}，需要${quantity}`);
        }
      }

      if (snId && snCode) {
        const outboundSn = await ProductSn.findOne({ where: { sn_id: snId, sn_code: snCode, product_id: item.product_id, store_id: transfer.from_store_id, status: 'in_stock', is_deleted: 0 }, transaction: t, lock: t.LOCK.UPDATE });
        if (!outboundSn) ctx.throw(409, '所选SN已不可用，请刷新库存后重试');
        await assertTransferSnOutbound(outboundSn, transfer.to_store_id, t);
        const [updated] = await ProductSn.update(
          { status: 'transferring' },
          {
            where: {
              sn_id: snId,
              product_id: item.product_id,
              store_id: transfer.from_store_id,
              status: 'in_stock',
              is_deleted: 0
            },
            transaction: t
          }
        );
        if (updated === 0) {
          ctx.throw(400, `SN?[${snCode}]???????????`);
        }

        await SnLog.create({
          log_id: generateUUID(),
          sn_id: snId,
          sn_code: snCode,
          product_id: item.product_id,
          store_id: transfer.from_store_id,
          action: 'transfer_out_confirm',
          remark: `???????${transfer.from_store_id} -> ${transfer.to_store_id}????${transfer.transfer_no}`,
          create_user: user.name || user.staffId
        }, { transaction: t });
      }

      if (snId && Number(product?.need_sn) === 1) await syncSerializedInventoryBalance({ productId: item.product_id, storeId: transfer.from_store_id, transaction: t });
      else {
        await require('./foundationMovement').saveInventory(`transfer_item:${item.item_id}`, item.product_id, transfer.from_store_id, 'normal_qty', '', t, quantity);
        await updateInventory(item.product_id, transfer.from_store_id, 'normal_qty', -quantity, t);
      }
    }

    await transfer.update({
      status: 'out_confirmed',
      confirm_user: user.name || user.staffId,
      shipping_user: user.name || user.staffId,
      shipping_photos: shippingPhotos,
      shipping_time: new Date()
    }, { transaction: t });
    await recordBusinessAction({
      businessType: 'inventory_transfer',
      businessId: transfer.transfer_id,
      businessNo: transfer.transfer_no,
      action: 'outbound_confirmed',
      fromStatus: 'pending',
      toStatus: 'out_confirmed',
      user,
      detail: { shippingPhotos: shippingPhotos.length },
      transaction: t
    });

    await ensureTransferInbound(transfer, items.map(item => ({
      product_id: item.product_id,
      product_name: productMap.get(item.product_id)?.name || '',
      pn_code: item.pn_code,
      sn_id: item.sn_id,
      sn_code: item.sn_code,
      quantity: item.quantity
    })), t);

    await t.commit();
    ctx.body = { code: 0, message: '????????' };
  } catch (err) {
    await t.rollback();
    if (err.status) ctx.throw(err.status, err.message);
    console.error('confirmTransferOut error:', err);
    ctx.throw(500, '????????');
  }
}

async function confirmTransferIn(ctx) {
  const t = await sequelize.transaction();
  try {
    const user = ctx.state.user;
    const { transferId } = ctx.request.body;
    const requestedItems = Array.isArray(ctx.request.body.items) ? ctx.request.body.items.filter(Boolean) : [];
    const receivingPhotos = Array.isArray(ctx.request.body.receivingPhotos) ? ctx.request.body.receivingPhotos.filter(Boolean).slice(0, 9) : [];

    const transfer = await Transfer.findByPk(transferId, {
      include: [{ model: TransferItem }],
      transaction: t,
      lock: t.LOCK.UPDATE
    });

    if (!transfer) {
      ctx.throw(404, '调拨单不存在');
    }
    await assertTransferOperationStore(ctx, transfer.to_store_id);

    const transferInbound = await Inbound.findOne({
      where: { source_type: 'TRANSFER', source_no: transfer.transfer_no, status: 'pending' },
      transaction: t,
      lock: t.LOCK.UPDATE
    });
    const isTransferInbound = Boolean(transferInbound);
    // 已完成的历史调拨如果仍有 transferring SN，允许带 inventoryId 重试一次做状态修复；
    // 普通重复确认仍直接返回，避免重复增加聚合库存。
    const hasRepairableSn = (transfer.TransferItems || []).some(item => item.sn_id) || requestedItems.some(item => (
      item.snId || item.sn_id || item.inventoryId || item.inventory_id
    ));
    if (transfer.status === 'completed' && (!hasRepairableSn || rentalTransfer.isRental(transfer))) {
      await t.commit();
      ctx.body = { code: 0, message: '调拨已完成' };
      return;
    }
    if (!['out_confirmed', 'completed'].includes(transfer.status)) {
      ctx.throw(400, '当前状态不允许确认入库');
    }

    const items = visibleTransferItems(transfer.TransferItems || []);
    if (rentalTransfer.isRental(transfer)) {
      rentalTransfer.validateLines(items);
      if (!transferInbound) ctx.throw(409,'租赁样机调拨缺少待入库单');
      await rentalTransfer.requireTarget(transfer.to_store_id, t);
    }
    const requestedByItemId = new Map(
      requestedItems
        .filter(item => item.itemId || item.item_id)
        .map(item => [String(item.itemId || item.item_id), item])
    );
    const productIds = [...new Set(items.map(item => item.product_id).filter(Boolean))];
    await assertActiveProducts(Product, productIds, { transaction: t });
    const products = productIds.length
      ? await Product.findAll({ where: { product_id: { [Op.in]: productIds } }, transaction: t })
      : [];
    const productMap = new Map(products.map(product => [String(product.product_id), product]));
    const transferInboundItems = transferInbound
      ? await InboundItem.findAll({
          where: { inbound_id: transferInbound.inbound_id },
          order: [['item_id', 'ASC']],
          transaction: t
        })
      : [];
    // 即使是已完成调拨的历史单据，也要准备调入门店的有效销售仓，
    // 以便修复旧数据中 SN 仍指向调出门店仓位的情况。
    const destinationLocations = await Location.findAll({
      where: { store_id: transfer.to_store_id, status: 1 },
      attributes: ['location_id', 'type', 'store_id', 'status'],
      transaction: t
    });
    const destinationLocationIds = new Set(
      destinationLocations.map(location => String(location.location_id || '')).filter(Boolean)
    );
    const defaultTransferLocation = destinationLocations.find(location => location.type === 'normal_qty') || null;

    const requestedLocationIds = [...new Set(
      requestedItems
        .map(item => item.locationId || item.location_id)
        .filter(Boolean)
        .map(String)
    )];
    if (requestedLocationIds.length) {
      const validLocations = await Location.findAll({
        where: {
          location_id: { [Op.in]: requestedLocationIds },
          store_id: transfer.to_store_id,
          status: 1
        },
        attributes: ['location_id'],
        transaction: t
      });
      const validLocationIds = new Set(validLocations.map(location => String(location.location_id)));
      const invalidLocationId = requestedLocationIds.find(locationId => !validLocationIds.has(locationId));
      if (invalidLocationId) {
        ctx.throw(400, '入库库位不存在、已停用或不属于调入门店');
      }
    }

    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      const requested = requestedByItemId.get(String(item.item_id)) || requestedItems[index] || {};
      const product = productMap.get(String(item.product_id));
      const inboundItem = rentalTransfer.isRental(transfer)
        ? transferInboundItems.find(line => String(line.sn_id) === String(item.sn_id))
        : transferInboundItems[index];
      if (rentalTransfer.isRental(transfer) && (!inboundItem || String(inboundItem.product_id) !== String(item.product_id) ||
        Number(product?.need_sn) !== 1 || Number(inboundItem.quantity) !== 1)) ctx.throw(409,'样机调拨与待入库明细不匹配');
      if (inboundItem && (inboundItem.gross_profit_use_standard_price === null || inboundItem.gross_profit_use_standard_price === undefined)) {
        await inboundItem.update(await readTransferPricing(item, transfer.from_store_id, t), { transaction: t });
      }
      const receiptPn = await requireInboundPn(product || item.product_id, requested.pnCode || requested.pn_code || item.pn_code || inboundItem?.pn_code || '', t);
      if (inboundItem) await inboundItem.update({ pn_code: receiptPn }, { transaction: t });
      const snBinding = resolveTransferInboundSnBinding(item, inboundItem, requested);
      if ((isTransferInbound || rentalTransfer.isRental(transfer)) && product && Number(product.need_sn) === 1) {
        if (snBinding.sourceSnIdMismatch || snBinding.sourceSnCodeMismatch) {
          ctx.throw(409, '调拨明细与待入库明细的 SN 不一致');
        }
        if (snBinding.requestedSnIdMismatch || snBinding.requestedSnCodeMismatch) {
          ctx.throw(400, '调拨入库 SN 不允许替换');
        }
      }
      const snId = snBinding.snId;
      const expectedSnCode = snBinding.snCode;
      const requestedLocationId = String(requested.locationId || requested.location_id || (rentalTransfer.isRental(transfer) ? ctx.request.body.locationId : '') || '').trim();
      const locationId = requestedLocationId || defaultTransferLocation?.location_id || '';
      const quantity = Math.max(Number(item.quantity || requested.quantity || 1), 1);

      if (product && Number(product.need_sn) === 1 && !snId) {
        ctx.throw(400, `商品 ${product.name || item.product_id} 缺少关联SN，无法确认入库`);
      }

      let alreadyInDestination = false;
      if (snId) {
        const sn = await ProductSn.findOne({
          where: { sn_id: snId, product_id: item.product_id, is_deleted: 0 },
          transaction: t,
          lock: t.LOCK.UPDATE
        });
        if (!sn) {
          ctx.throw(400, `SN ${expectedSnCode || snId} 不存在或与商品不匹配`);
        }
        await requireInboundPn(product || item.product_id, sn.pn_code || receiptPn, t);
        if (expectedSnCode && String(sn.sn_code) !== expectedSnCode) {
          ctx.throw(400, `SN ${expectedSnCode} 与库存记录不匹配`);
        }
        if (!['transferring', 'in_stock'].includes(sn.status)) {
          ctx.throw(400, `SN ${sn.sn_code} 当前状态为 ${sn.status}，不允许调拨入库`);
        }
        if (sn.status === 'in_stock') {
          if (String(sn.store_id) !== String(transfer.to_store_id)) {
            ctx.throw(400, `SN ${sn.sn_code} 已在其他门店库存中`);
          }
          alreadyInDestination = true;
        } else if (sn.store_id && String(sn.store_id) !== String(transfer.from_store_id)) {
          ctx.throw(400, `SN ${sn.sn_code} 不属于本次调拨的调出门店`);
        }

        const sourceEligibility = await assertSnEligible(sn, { transaction: t, movement: true });
        const previousLocationId = String(sn.location_id || '').trim();
        const matchingSpecialLocation = sourceEligibility.restricted
          ? destinationLocations.find(location => location.type === sourceEligibility.location?.type)
            || destinationLocations.find(location => isSpecialWarehouse(location.type))
          : null;
        rentalTransfer.checkSource(sourceEligibility, rentalTransfer.isRental(transfer));
        const targetLocationId = rentalTransfer.targetId(transfer, sourceEligibility, destinationLocations, requestedLocationId)
          || resolveTransferInboundLocationId({
          requestedLocationId,
          defaultLocationId: (sourceEligibility.restricted ? matchingSpecialLocation : defaultTransferLocation)?.location_id || '',
          alreadyInDestination,
          currentLocationId: previousLocationId,
          destinationLocationIds
        });
        const targetLocation = destinationLocations.find(location => String(location.location_id) === targetLocationId);
        if (!targetLocation) ctx.throw(409, '接收门店缺少有效目标仓位，请先配置对应仓位');
        await assertSnEligible(sn, { transaction: t, movement: true,
          targetLocation: targetLocation.toJSON?.() || targetLocation, targetStoreId: transfer.to_store_id });
        await sn.update(buildTransferInboundSnState(transfer.to_store_id, targetLocation || { location_id: targetLocationId }, sn.inventory_type), { transaction: t });
        if (!alreadyInDestination && isSpecialWarehouse(targetLocation.type)) {
          await SnLog.create({ log_id: generateUUID(), sn_id: sn.sn_id, sn_code: sn.sn_code,
            product_id: item.product_id, store_id: transfer.to_store_id, action: 'special_warehouse_flow',
            remark: JSON.stringify({ transferNo: transfer.transfer_no, toType: targetLocation.type, locationId: targetLocationId }),
            create_user: user.name || user.staffId }, { transaction: t });
        }

        if (!alreadyInDestination) {
          await SnLog.create({
            log_id: generateUUID(),
            sn_id: sn.sn_id,
            sn_code: sn.sn_code,
            product_id: item.product_id,
            store_id: transfer.to_store_id,
            action: 'transfer_in_confirm',
            remark: `调拨入库确认：${transfer.from_store_id} → ${transfer.to_store_id}，单号：${transfer.transfer_no}`,
            create_user: user.name || user.staffId
          }, { transaction: t });
        }

        const transferItemUpdate = {};
        if (String(item.sn_id || '') !== String(sn.sn_id)) transferItemUpdate.sn_id = sn.sn_id;
        if (String(item.sn_code || '') !== String(sn.sn_code)) transferItemUpdate.sn_code = sn.sn_code;
        if (Object.keys(transferItemUpdate).length) {
          await item.update(transferItemUpdate, { transaction: t });
        }

        if (inboundItem) {
          await inboundItem.update({
            sn_id: sn.sn_id,
            sn_code: sn.sn_code,
            location_id: targetLocationId || null
          }, { transaction: t });
        }

        // 历史调拨可能已在目标门店，但 SN 仍指向原门店仓位；
        // 仅更新 SN 不会重建 T_INVENTORY，需要同步物化库存投影。
        if (alreadyInDestination && previousLocationId !== targetLocationId) {
          await syncSerializedInventoryBalance({
            productId: item.product_id,
            storeId: transfer.to_store_id,
            transaction: t
          });
        }
      }

      if (snId && Number(product?.need_sn) === 1) {
        await syncSerializedInventoryBalance({ productId: item.product_id, storeId: transfer.to_store_id, transaction: t });
      } else if (!alreadyInDestination) {
        await updateInventory(item.product_id, transfer.to_store_id, 'normal_qty', quantity, t, locationId,
          await require('./foundationMovement').referenceReceipt(`transfer_item:${item.item_id}`, item.product_id, t));
      }
    }

    if (transferInbound) {
      await transferInbound.update({ status: 'completed', update_time: new Date() }, { transaction: t });
    }

    if (transfer.status === 'out_confirmed') {
      await transfer.update({
        status: 'completed',
        inbound_confirm_user: user.name || user.staffId,
        receiving_user: user.name || user.staffId,
        receiving_photos: receivingPhotos,
        receiving_time: new Date()
      }, { transaction: t });
      await recordBusinessAction({
        businessType: 'inventory_transfer',
        businessId: transfer.transfer_id,
        businessNo: transfer.transfer_no,
        action: 'inbound_confirmed',
        fromStatus: 'out_confirmed',
        toStatus: 'completed',
        user,
        detail: { receivingPhotos: receivingPhotos.length },
        transaction: t
      });
    }

    await t.commit();
    ctx.body = { code: 0, message: '调拨入库确认成功，调拨完成' };
  } catch (err) {
    await t.rollback();
    if (err.status) ctx.throw(err.status, err.message);
    console.error('confirmTransferIn error:', err);
    ctx.throw(500, '确认调拨入库失败');
  }
}

/**
 * 生成退库单号
 */
function generateReturnNo() {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  const hour = String(now.getHours()).padStart(2, '0');
  const minute = String(now.getMinutes()).padStart(2, '0');
  const second = String(now.getSeconds()).padStart(2, '0');
  const random = Math.floor(Math.random() * 900) + 100;
  return `RTN${year}${month}${day}${hour}${minute}${second}${random}`;
}

function getProductTypeInventoryField(productType) {
  const map = {
    '服务商全资源': 'regular_qty',
    '含税仅国补': 'subsidy_qty',
    '含税无国补': 'regular_qty',
    '未税': 'second_qty',
    '正规货': 'regular_qty',
    '国补货': 'subsidy_qty',
    '纯二批': 'second_qty'
  };
  return map[productType] || null;
}

function generateConversionNo(type = 'split') {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  const hour = String(now.getHours()).padStart(2, '0');
  const minute = String(now.getMinutes()).padStart(2, '0');
  const second = String(now.getSeconds()).padStart(2, '0');
  const random = Math.floor(Math.random() * 900) + 100;
  return `${type === 'assemble' ? 'ASM' : 'SPL'}${year}${month}${day}${hour}${minute}${second}${random}`;
}

function money(value) {
  return Math.round((Number(value || 0) + Number.EPSILON) * 100) / 100;
}

function normalizeConversionType(value) {
  return value === 'assemble' ? 'assemble' : 'split';
}

function parseConversionCost(value) {
  if (value === null || value === undefined || typeof value === 'boolean' || String(value).trim() === '') return null;
  const amount = Number(value);
  return Number.isFinite(amount) && amount >= 0 ? money(amount) : null;
}

async function ensurePn(productId, pnCode, transaction) {
  const product = await Product.findOne({
    where: { product_id: productId, is_deleted: 0, status: 1 },
    attributes: ['product_id', 'product_code', 'need_sn', 'manufacturer_code'],
    transaction
  });
  if (!product) return null;
  const code = Number(product.need_sn) === 1
    ? await resolveSnProductPn(product, pnCode, transaction)
    : normalizePnCode(pnCode);
  if (!code) return null;
  return ensureProductPnMaster({ productId, pnCode: code, transaction });
  /*
  let pn = await ProductPn.findOne({ where: { pn_code: code, is_deleted: 0 }, transaction });
  if (pn && String(pn.product_id) !== String(productId)) {
    const err = new Error(`PN ${code} 已绑定其他商品，不能重复关联`);
    err.status = 400;
    throw err;
  }
  if (!pn) {
    pn = await ProductPn.create({
      pn_id: generateUUID(),
      product_id: productId,
      pn_code: code,
      barcode: '',
      is_primary: 0,
      status: 1,
      is_deleted: 0
    }, { transaction });
  }
  return pn;
  */
}

const splitValuation = require('./splitValuation');

async function getAvailableQty(productId, storeId, inventoryType, locationId, transaction) {
  const column = inventoryType || 'normal_qty';
  const where = { product_id: productId, store_id: storeId };
  if (locationId) where.location_id = locationId;
  const rows = await Inventory.findAll({ where, transaction });
  return rows.reduce((sum, inv) => {
    if (column === 'normal_qty') {
      const detailTotal = Number(inv.regular_qty || 0) + Number(inv.subsidy_qty || 0) + Number(inv.second_qty || 0);
      return sum + Math.max(Number(inv.normal_qty || 0), detailTotal);
    }
    return sum + Number(inv[column] || 0);
  }, 0);
}

async function buildConversionSourceRows(sourceItems, conversionType, storeId, transaction) {
  if (!Array.isArray(sourceItems) || sourceItems.length === 0) {
    const label = conversionType === 'assemble' ? '组装组件' : '被拆商品';
    const err = new Error(`请添加${label}`);
    err.status = 400;
    throw err;
  }

  const rows = [];
  for (const raw of sourceItems) {
    const productId = raw.productId || raw.product_id;
    const product = await Product.findOne({
      where: { product_id: productId, is_deleted: 0, status: 1 },
      transaction
    });
    if (!product) {
      const err = new Error(`来源商品不存在：${productId || ''}`);
      err.status = 400;
      throw err;
    }

    let snRecord = null;
    let inventoryType = raw.inventoryType || raw.inventory_type || 'normal_qty';
    let locationId = raw.locationId || raw.location_id || '';
    let quantity = Math.max(1, parseInt(raw.quantity, 10) || 1);
    if (conversionType === 'assemble' && (!Number.isInteger(Number(raw.quantity ?? 1)) || Number(raw.quantity ?? 1) <= 0)) {
      throw Object.assign(new Error(`来源商品 ${product.name} 的数量必须为大于0的整数`), { status: 400 });
    }
    let pnCode = normalizePnCode(raw.pnCode || raw.pn_code || '');
    let snCode = normalizeSnCode(raw.snCode || raw.sn_code || '');

    if (Number(product.need_sn) === 1) {
      pnCode = await resolveSnProductPn(product, pnCode, transaction);
      if (!raw.snId && !raw.sn_id && !snCode) {
        const err = new Error(`来源商品 ${product.name} 需要SN管理，请选择SN`);
        err.status = 400;
        throw err;
      }
      const snWhere = {
        product_id: product.product_id,
        store_id: storeId,
        status: 'in_stock',
        is_deleted: 0
      };
      if (raw.snId || raw.sn_id) snWhere.sn_id = raw.snId || raw.sn_id;
      if (snCode) snWhere.sn_code = snCode;
      if (pnCode) snWhere.pn_code = pnCode;
      snRecord = await ProductSn.findOne({ where: snWhere, transaction, lock: transaction?.LOCK?.UPDATE });
      if (!snRecord) {
        const err = new Error(`来源商品 ${product.name} 未找到可转换的在库SN`);
        err.status = 400;
        throw err;
      }
      await assertSnEligible(snRecord, { transaction });
      quantity = 1;
      inventoryType = snRecord.inventory_type || inventoryType;
      locationId = snRecord.location_id || locationId || '';
      pnCode = snRecord.pn_code || pnCode;
      snCode = snRecord.sn_code || snCode;
    } else {
      const available = await getAvailableQty(product.product_id, storeId, inventoryType, locationId, transaction);
      if (available < quantity) {
        const err = new Error(`来源商品 ${product.name} 库存不足，可用 ${available}，需要 ${quantity}`);
        err.status = 400;
        throw err;
      }
    }

    let splitBalance, storedCost;
    if (snRecord) {
      storedCost = parseConversionCost(snRecord.inbound_price);
    } else if (conversionType === 'split') {
      splitBalance = await splitValuation.lockBalance(product.product_id, storeId, inventoryType, locationId, transaction);
      locationId = splitBalance.row.location_id;
      const layer = splitBalance.layers[0];
      storedCost = layer && !layer.estimated && !layer.reservationItemId ? parseConversionCost(layer.unitCost) : null;
    } else {
      const price = await ProductPrice.findOne({ where: { product_id: product.product_id }, transaction });
      storedCost = parseConversionCost(price?.cost_price);
    }
    if (storedCost === null) {
      throw Object.assign(new Error(`来源商品 ${product.name} 成本待补，不能以手工成本或0元替代`), { status: 400 });
    }
    const unitCost = storedCost;

    if (conversionType !== 'assemble' && unitCost <= 0) {
      const err = new Error(`来源商品 ${product.name} 的单位成本必须大于0`);
      err.status = 400;
      throw err;
    }

    rows.push({
      line_role: 'source',
      product,
      product_id: product.product_id,
      product_name: product.name,
      pn_code: pnCode,
      sn_id: snRecord?.sn_id || raw.snId || raw.sn_id || null,
      sn_code: snCode,
      quantity,
      unit_cost: unitCost,
      total_cost: money(unitCost * quantity),
      inventory_type: inventoryType,
      location_id: locationId,
      snRecord, splitBalance,
      remark: raw.remark || ''
    });
  }
  return rows;
}

async function buildConversionTargetRows(targetItems, conversionType, storeId, sourceRows, transaction) {
  if (!Array.isArray(targetItems) || targetItems.length === 0) {
    const label = conversionType === 'assemble' ? '组装成品' : '拆出商品';
    const err = new Error(`请添加${label}`);
    err.status = 400;
    throw err;
  }

  const defaultSourceSn = sourceRows.length === 1 ? sourceRows[0] : null;
  const rows = [];
  for (const raw of targetItems) {
    const productId = raw.productId || raw.product_id;
    const product = await Product.findOne({
      where: { product_id: productId, is_deleted: 0, status: 1 },
      transaction
    });
    if (!product) {
      const err = new Error(`目标商品不存在：${productId || ''}`);
      err.status = 400;
      throw err;
    }

    const inventoryType = raw.inventoryType || raw.inventory_type || 'normal_qty';
    const locationId = await resolveInventoryWriteLocation(Location, {
      storeId, field: inventoryType,
      locationId: raw.locationId || raw.location_id || '', transaction
    });
    const quantity = Number(product.need_sn) === 1 ? 1 : Math.max(1, parseInt(raw.quantity, 10) || 1);
    if (conversionType === 'assemble' && (!Number.isInteger(Number(raw.quantity ?? 1)) || Number(raw.quantity ?? 1) <= 0)) {
      throw Object.assign(new Error(`目标商品 ${product.name} 的数量必须为大于0的整数`), { status: 400 });
    }
    const unitCost = money(raw.unitCost ?? raw.unit_cost ?? 0);
    const totalCost = money(raw.totalCost ?? raw.total_cost ?? unitCost * quantity);
    const finalUnitCost = unitCost > 0 ? unitCost : money(totalCost / quantity);
    const pnCode = await requireInboundPn(product, raw.pnCode || raw.pn_code || '', transaction);
    const snCode = normalizeSnCode(raw.snCode || raw.sn_code || '');

    if (conversionType === 'assemble' && (parseConversionCost(raw.unitCost ?? raw.unit_cost) === null
      || !Number.isFinite(totalCost) || totalCost < 0 || Math.abs(money(unitCost * quantity) - totalCost) > 0.01)) {
      throw Object.assign(new Error(`目标商品 ${product.name} 的成本必须为非负金额，且单价与合计须一致`), { status: 400 });
    }
    if (conversionType === 'split' && (!Number.isSafeInteger(Number(raw.quantity ?? 1)) ||
        Number(raw.quantity ?? 1) !== quantity || money(finalUnitCost * quantity) !== totalCost)) {
      throw Object.assign(new Error(`拆出商品 ${product.name} 数量、单价与合计不一致，请按分核对`), {status:400});
    }
    if (conversionType !== 'assemble' && (totalCost <= 0 || finalUnitCost <= 0)) {
      const err = new Error(`目标商品 ${product.name} 的成本必须大于0`);
      err.status = 400;
      throw err;
    }

    if (Number(product.need_sn) === 1) {
      if (!snCode) {
        const err = new Error(`目标商品 ${product.name} 需要SN管理，请录入SN`);
        err.status = 400;
        throw err;
      }
      const existingSn = await findInboundSnByIdentity({ pnCode, snCode, transaction });
      if (existingSn) {
        const err = new Error(`SN码 [${snCode}] 已存在，同一 PN 下不允许重复`);
        err.status = 400;
        throw err;
      }
    }

    rows.push({
      line_role: 'target',
      product,
      product_id: product.product_id,
      product_name: product.name,
      pn_code: pnCode,
      sn_id: null,
      sn_code: snCode,
      source_sn_id: raw.sourceSnId || raw.source_sn_id || defaultSourceSn?.sn_id || null,
      source_sn_code: raw.sourceSnCode || raw.source_sn_code || defaultSourceSn?.sn_code || '',
      quantity,
      unit_cost: finalUnitCost,
      total_cost: totalCost,
      inventory_type: inventoryType,
      location_id: locationId,
      remark: raw.remark || ''
    });
  }
  return rows;
}

async function createConversionItem(conversionId, row, transaction) {
  return InventoryConversionItem.create({
    conversion_id: conversionId,
    line_role: row.line_role,
    product_id: row.product_id || null,
    product_name: row.product_name || '',
    pn_code: row.pn_code || '',
    sn_id: row.sn_id || null,
    sn_code: row.sn_code || '',
    source_sn_id: row.source_sn_id || null,
    source_sn_code: row.source_sn_code || '',
    quantity: row.quantity || 1,
    unit_cost: row.unit_cost || 0,
    total_cost: row.total_cost || 0,
    inventory_type: row.inventory_type || 'normal_qty',
    location_id: row.location_id || '',
    remark: row.remark || ''
  }, { transaction });
}

async function getConversionList(ctx) {
  const { conversionType, status, storeId, page = 1, pageSize = 20 } = ctx.query;
  const where = {};
  if (conversionType) where.conversion_type = conversionType;
  if (status) where.status = status;
  if (storeId) {
    const allowedStoreIds = (ctx.state.user.accessibleStoreIds || []).map(String);
    if (!allowedStoreIds.includes('*') && !allowedStoreIds.includes(String(storeId))) {
      ctx.throw(403, '无权访问该门店转换记录');
    }
    where.store_id = storeId;
  } else if (!ctx.state.user.accessibleStoreIds.includes('*')) where.store_id = ctx.state.user.accessibleStoreIds;

  const { count, rows } = await InventoryConversion.findAndCountAll({
    where,
    include: [
      { model: Store, attributes: ['store_id', 'name'] },
      { model: InventoryConversionItem, as: 'items' }
    ],
    order: [['create_time', 'DESC']],
    limit: parseInt(pageSize, 10),
    offset: (parseInt(page, 10) - 1) * parseInt(pageSize, 10),
    distinct: true
  });

  const list = rows.map(row => {
    const data = row.toJSON();
    const items = data.items || [];
    const sourceNames = items.filter(item => item.line_role === 'source').map(item => item.product_name || item.product_id);
    const targetNames = items.filter(item => item.line_role === 'target').map(item => item.product_name || item.product_id);
    return {
      ...data,
      store_name: data.Store?.name || data.store_id,
      source_summary: sourceNames.join('、'),
      target_summary: targetNames.join('、')
    };
  });

  ctx.body = formatPaginatedResult(list, { page, pageSize, count });
}

async function getConversionDetail(ctx) {
  const { conversionId } = ctx.params;
  const conversion = await InventoryConversion.findByPk(conversionId, {
    include: [
      { model: Store, attributes: ['store_id', 'name'] },
      { model: InventoryConversionItem, as: 'items' }
    ]
  });
  if (!conversion) ctx.throw(404, '库存转换单不存在');
  assertStoreVisible(ctx, conversion.store_id);

  const data = conversion.toJSON();
  ctx.body = {
    code: 0,
    data: {
      ...data,
      store_name: data.Store?.name || data.store_id
    }
  };
}

async function prepareConversion(ctx, t) {
    const body = ctx.request.body || {};
    const conversionType = normalizeConversionType(body.conversionType || body.conversion_type);
    const storeId = body.storeId || body.store_id;
    const serviceCost = conversionType === 'assemble' ? money(body.serviceCost ?? body.service_cost ?? 0) : 0;

    if (!storeId) ctx.throw(400, '请选择转换门店');
    if (conversionType === 'assemble' && parseConversionCost(body.serviceCost ?? body.service_cost ?? 0) === null) {
      ctx.throw(400, '组装服务成本必须为非负金额');
    }
    if (serviceCost < 0) ctx.throw(400, '组装服务成本不能小于0');

    const store = await Store.findByPk(storeId, { transaction: t });
    if (!store) ctx.throw(400, '转换门店不存在');

    const sourceRows = await buildConversionSourceRows(body.sourceItems || body.source_items, conversionType, storeId, t);
    const rawTargets = body.targetItems || body.target_items;
    const automaticTargetCost = conversionType === 'assemble' && Array.isArray(rawTargets) && rawTargets.length === 1;
    const targetRows = await buildConversionTargetRows(automaticTargetCost
      ? rawTargets.map(row => ({ ...row, unitCost: 0, unit_cost: 0, totalCost: 0, total_cost: 0 }))
      : rawTargets, conversionType, storeId, sourceRows, t);
    await assertActiveProducts(Product, [
      ...sourceRows.map(item => item.product_id),
      ...targetRows.map(item => item.product_id)
    ], { transaction: t });

    const totalSourceCost = money(sourceRows.reduce((sum, item) => sum + Number(item.total_cost || 0), 0));
    const expectedTargetCost = money(totalSourceCost + serviceCost);
    if (automaticTargetCost) {
      targetRows[0].total_cost = expectedTargetCost;
      targetRows[0].unit_cost = money(expectedTargetCost / targetRows[0].quantity);
    }
    const totalTargetCost = money(targetRows.reduce((sum, item) => sum + Number(item.total_cost || 0), 0));
    if (conversionType === 'split') {
      if (sourceRows.length !== 1 || Number(sourceRows[0].quantity || 1) !== 1) {
        ctx.throw(400, '拆分单一次只能选择一个被拆商品，且数量必须为1');
      }
      if (totalTargetCost <= 0) {
        ctx.throw(400, '拆出商品价格合计必须大于0');
      }
      if (totalTargetCost > totalSourceCost) {
        ctx.throw(400, `拆出商品价格合计 ${totalTargetCost} 不能超过被拆商品当前成本 ${totalSourceCost}`);
      }
    } else if (Math.abs(totalTargetCost - expectedTargetCost) > 0.01) {
      ctx.throw(400, `成本不守恒：目标成本 ${totalTargetCost} 必须等于来源成本 ${totalSourceCost}${serviceCost ? ` + 服务成本 ${serviceCost}` : ''}`);
    }

    return { conversionType, storeId, serviceCost, sourceRows, targetRows, totalSourceCost, totalTargetCost, expectedTargetCost, automaticTargetCost };
}

async function previewConversion(ctx) {
  const t = await sequelize.transaction();
  try {
    const plan = await prepareConversion(ctx, t);
    ctx.body = { code: 0, data: {
      sourceTotal: plan.totalSourceCost, targetTotal: plan.totalTargetCost,
      serviceCost: plan.serviceCost, expectedTargetTotal: plan.expectedTargetCost,
      automaticTargetCost: plan.automaticTargetCost,
      sourceItems: plan.sourceRows.map(row => ({ unitCost: row.unit_cost, totalCost: row.total_cost })),
      targetItems: plan.targetRows.map(row => ({ unitCost: row.unit_cost, totalCost: row.total_cost }))
    } };
  } finally { await t.rollback(); }
}

async function createConversion(ctx) {
  const t = await sequelize.transaction();
  try {
    const body = ctx.request.body || {};
    const user = ctx.state.user || {};
    const { conversionType, storeId, serviceCost, sourceRows, targetRows, totalSourceCost, totalTargetCost } = await prepareConversion(ctx, t);

    const conversionId = generateUUID();
    const conversionNo = generateConversionNo(conversionType);
    const conversion = await InventoryConversion.create({
      conversion_id: conversionId,
      conversion_no: conversionNo,
      conversion_type: conversionType,
      store_id: storeId,
      status: 'completed',
      total_source_cost: totalSourceCost,
      total_target_cost: totalTargetCost,
      service_cost: serviceCost,
      remark: body.remark || '',
      create_user: user.name || user.staffId || '',
      create_time: new Date()
    }, { transaction: t });

    const sourceStatus = conversionType === 'assemble' ? 'assembled' : 'split';
    const sourceAction = conversionType === 'assemble' ? 'inventory_assemble_source' : 'inventory_split_source';
    const targetAction = conversionType === 'assemble' ? 'inventory_assemble_target' : 'inventory_split_target';
    const splitRemainingCost = conversionType === 'split' ? money(totalSourceCost - totalTargetCost) : 0;
    const movement = require('./foundationMovement');
    const conversionTax = require('./conversionTax');
    const conversionFacts = [];
    for (const row of sourceRows) {
      const evidence = row.snRecord
        ? await movement.referenceReceipt(`sn_current:${row.snRecord.sn_id}`, row.product_id, t)
        : await movement.inventoryReceipt(row.product_id, storeId, row.inventory_type, row.location_id, t, row.quantity);
      if (conversionType === 'split') {
        if (row.snRecord && (evidence.costEstimated || (evidence.unitCost != null && evidence.unitCost !== row.unit_cost))) {
          ctx.throw(409, '来源SN与当前采购成本凭据不一致，请先核实');
        }
        if (row.splitBalance) {
          evidence.costLayers = [{ ...row.splitBalance.layers[0], quantity:1 }];
          evidence.unitCost = row.unit_cost;
          evidence.invoiceType = evidence.costLayers[0].invoiceType || null;
          evidence.deductibleUnitCost = evidence.costLayers[0].deductibleUnitCost;
          evidence.costEstimated = false;
        }
      }
      await movement.save(`conversion_source:${conversionId}:${row.product_id}:${row.location_id || ''}`, row.product_id, evidence, t);
      conversionFacts.push(...(evidence.costLayers || [{ quantity: row.quantity, unitCost: evidence.unitCost,
        invoiceType: evidence.invoiceType, deductibleUnitCost: evidence.deductibleUnitCost, estimated: evidence.costEstimated }])
        .map(layer => ({ ...layer, basisIds: evidence.basisIds })));
    }

    for (const row of sourceRows) {
      if (row.snRecord) {
        const updatePayload = conversionType === 'split'
          ? { inbound_price: splitRemainingCost }
          : { status: sourceStatus };
        await row.snRecord.update(updatePayload, { transaction:t,
          ...(conversionType === 'split' ? { splitSource:{conversionId, before:totalSourceCost},
            foundationReceipt:{productId:row.product_id,unitCost:splitRemainingCost,source:'split:' + conversionId,
              zeroCostConfirmed:splitRemainingCost === 0} } : {}) });
        await SnLog.create({
          log_id: generateUUID(),
          sn_id: row.snRecord.sn_id,
          sn_code: row.snRecord.sn_code,
          product_id: row.product_id,
          product_name: row.product_name,
          store_id: storeId,
          action: sourceAction,
          remark: conversionType === 'split'
            ? `库存拆分来源成本调整，单号：${conversionNo}，拆分前成本：${totalSourceCost}，拆出金额：${totalTargetCost}，剩余成本：${splitRemainingCost}`
            : `库存组装来源，单号：${conversionNo}`,
          create_user: conversion.create_user || user.name || user.staffId
        }, { transaction: t });
      } else if (conversionType === 'split') {
        const layers = splitValuation.splitFirst(row.splitBalance.layers, row.unit_cost, splitRemainingCost, conversionId);
        await splitValuation.saveBalance(row.splitBalance,layers,conversionId,'split_source',user,t);
      }
      if (conversionType !== 'split') {
        await updateInventory(row.product_id, storeId, row.inventory_type, -Number(row.quantity || 1), t, row.location_id);
      }
      await createConversionItem(conversionId, {
        ...row,
        remark: conversionType === 'split'
          ? [row.remark, `拆分前成本:${totalSourceCost};拆出金额:${totalTargetCost};拆分后原商品成本:${splitRemainingCost}`].filter(Boolean).join(' ')
          : row.remark
      }, t);
    }

    for (const row of targetRows) {
      let snId = null;
      const source = `conversion:${conversionId}`;
      const foundationReceipt = conversionType === 'split'
        ? conversionTax.splitReceipt(row.product_id, row.unit_cost, source)
        : conversionTax.assemblyReceipt(row.product_id, row.unit_cost, totalTargetCost, conversionFacts, source);
      if (Number(row.product.need_sn) === 1) {
        const pnMaster = await ensurePn(row.product_id, row.pn_code, t);
        snId = generateUUID();
        await ProductSn.create({
          sn_id: snId,
          product_id: row.product_id,
          pn_id: pnMaster.pn_id,
          pn_code: row.pn_code,
          sn_code: row.sn_code,
          status: 'in_stock',
          inventory_type: row.inventory_type,
          store_id: storeId,
           location_id: row.location_id || null,
           inbound_time: new Date(),
           original_inbound_time: new Date(),
           inbound_price: row.unit_cost,
          original_pickup_price: row.unit_cost,
          batch_no: conversionNo,
          remark: `库存${conversionType === 'assemble' ? '组装' : '拆分'}生成，单号：${conversionNo}`,
          is_deleted: 0
        }, { transaction: t, foundationReceipt });
        await SnLog.create({
          log_id: generateUUID(),
          sn_id: snId,
          sn_code: row.sn_code,
          product_id: row.product_id,
          product_name: row.product_name,
          store_id: storeId,
          action: targetAction,
          remark: `库存${conversionType === 'assemble' ? '组装' : '拆分'}生成，单号：${conversionNo}`,
          create_user: conversion.create_user || user.name || user.staffId
        }, { transaction: t });
      }

      if (conversionType === 'split' && !snId) {
        foundationReceipt.costLayers = [{origin:'split-output:' + conversionId, quantity:row.quantity,
          unitCost:row.unit_cost,invoiceType:foundationReceipt.invoiceType,deductibleUnitCost:0,estimated:false}];
      }
      await updateInventory(row.product_id, storeId, row.inventory_type, Number(row.quantity || 1), t, row.location_id, foundationReceipt);
      await createConversionItem(conversionId, { ...row, sn_id: snId }, t);
    }

    if (serviceCost > 0) {
      await createConversionItem(conversionId, {
        line_role: 'service',
        product_name: '组装服务成本',
        quantity: 1,
        unit_cost: serviceCost,
        total_cost: serviceCost,
        remark: body.serviceRemark || body.service_remark || ''
      }, t);
    }

    await t.commit();
    ctx.body = { code: 0, data: { conversionId, conversionNo }, message: '库存转换已完成' };
  } catch (error) {
    await t.rollback();
    if (error.status) ctx.throw(error.status, error.message);
    console.error('createConversion error:', error);
    ctx.throw(500, error.message || '库存转换失败');
  }
}

async function voidConversion(ctx) {
  const t = await sequelize.transaction();
  try {
    const { conversionId } = ctx.params;
    const { reason = '' } = ctx.request.body || {};
    const user = ctx.state.user || {};
    const conversion = await InventoryConversion.findByPk(conversionId, {
      include: [{ model: InventoryConversionItem, as: 'items' }],
      transaction: t, lock:t.LOCK.UPDATE
    });
    if (!conversion) ctx.throw(404, '库存转换单不存在');
    assertStoreVisible(ctx, conversion.store_id);
    if (conversion.status === 'voided') ctx.throw(400, '该转换单已冲销');

    const items = conversion.items || [];
    const targetItems = items.filter(item => item.line_role === 'target');
    const sourceItems = items.filter(item => item.line_role === 'source');
    if (conversion.conversion_type !== 'split') {
      for (const item of sourceItems) await requireInboundPn(item.product_id, item.pn_code || '', t);
    }

    for (const item of targetItems) {
      if (item.sn_id) {
        const sn = await ProductSn.findByPk(item.sn_id, { transaction: t });
        if (!sn || sn.status !== 'in_stock' || (conversion.conversion_type === 'split' &&
            (sn.product_id !== item.product_id || sn.store_id !== conversion.store_id ||
             sn.batch_no !== conversion.conversion_no || parseConversionCost(sn.inbound_price) !== Number(item.unit_cost)))) {
          ctx.throw(400, `目标SN ${item.sn_code || item.sn_id} 已被销售、占用或不存在，不能冲销`);
        }
      } else {
        const available = await getAvailableQty(item.product_id, conversion.store_id, item.inventory_type || 'normal_qty', item.location_id || '', t);
        if (available < Number(item.quantity || 1)) {
          ctx.throw(400, `目标商品 ${item.product_name || item.product_id} 库存不足，不能冲销`);
        }
      }
    }

    const reverseAction = conversion.conversion_type === 'assemble' ? 'inventory_assemble_void' : 'inventory_split_void';

    for (const item of targetItems) {
      if (item.sn_id) {
        const sn = await ProductSn.findByPk(item.sn_id, { transaction: t });
        await sn.update({ status: 'voided' }, { transaction: t });
        await SnLog.create({
          log_id: generateUUID(),
          sn_id: item.sn_id,
          sn_code: item.sn_code,
          product_id: item.product_id,
          product_name: item.product_name,
          store_id: conversion.store_id,
          action: reverseAction,
          remark: `库存转换冲销，单号：${conversion.conversion_no}`,
          create_user: user.name || user.staffId
        }, { transaction: t });
      }
      let reversal = null;
      if (!item.sn_id && conversion.conversion_type === 'split') {
        const balance = await splitValuation.lockBalance(item.product_id,conversion.store_id,item.inventory_type,item.location_id,t);
        reversal = {productId:item.product_id,source:'split-void:' + conversionId,
          remainingConversionLayers:splitValuation.removeOutputs(balance.layers,item,conversionId)};
      }
      await updateInventory(item.product_id, conversion.store_id, item.inventory_type || 'normal_qty', -Number(item.quantity || 1), t, item.location_id || '', reversal);
    }

    for (const item of sourceItems) {
      if (item.sn_id) {
        const sn = await ProductSn.findByPk(item.sn_id, { transaction:t,lock:t.LOCK.UPDATE });
        if (conversion.conversion_type === 'split' && (!sn || sn.status !== 'in_stock' || sn.product_id !== item.product_id ||
            sn.store_id !== conversion.store_id || parseConversionCost(sn.inbound_price) !== money(conversion.total_source_cost-conversion.total_target_cost))) {
          ctx.throw(409,'被拆SN已变化或不在库，不能自动冲销');
        }
        if (sn) {
          const sourceUpdate = conversion.conversion_type === 'split'
            ? { inbound_price: money(item.unit_cost || 0) }
            : { status: 'in_stock' };
          await sn.update(sourceUpdate, { transaction:t,
            ...(conversion.conversion_type === 'split' ? {splitSource:{conversionId,reverse:true}} : {}) });
          await SnLog.create({
            log_id: generateUUID(),
            sn_id: item.sn_id,
            sn_code: item.sn_code,
            product_id: item.product_id,
            product_name: item.product_name,
            store_id: conversion.store_id,
            action: reverseAction,
            remark: conversion.conversion_type === 'split'
              ? `库存拆分冲销恢复来源SN成本，单号：${conversion.conversion_no}，恢复成本：${money(item.unit_cost || 0)}`
              : `库存转换冲销恢复来源SN，单号：${conversion.conversion_no}`,
            create_user: conversion.create_user || user.name || user.staffId
          }, { transaction: t });
        }
      } else if (conversion.conversion_type === 'split' && item.product_id) {
        const balance = await splitValuation.lockBalance(item.product_id,conversion.store_id,item.inventory_type,item.location_id,t);
        const original = await require('./foundationMovement').referenceReceipt(
          `conversion_source:${conversionId}:${item.product_id}:${item.location_id || ''}`,item.product_id,t);
        if (original.costLayers?.length !== 1 || original.costLayers[0].unitCost !== Number(item.unit_cost)) {
          ctx.throw(409,'拆分原始成本依据不完整，请人工核实');
        }
        const restored = splitValuation.restoreSource(balance.layers,original.costLayers[0],
          money(conversion.total_source_cost - conversion.total_target_cost),conversionId);
        await splitValuation.saveBalance(balance,restored,conversionId,'split_void',user,t);
      }
      if (conversion.conversion_type !== 'split') {
        await updateInventory(item.product_id, conversion.store_id, item.inventory_type || 'normal_qty', Number(item.quantity || 1), t, item.location_id || '',
          await require('./foundationMovement').referenceReceipt(`conversion_source:${conversion.conversion_id}:${item.product_id}:${item.location_id || ''}`, item.product_id, t));
      }
    }

    await conversion.update({
      status: 'voided',
      void_reason: reason,
      void_user: user.name || user.staffId || '',
      void_time: new Date()
    }, { transaction: t });

    await t.commit();
    ctx.body = { code: 0, message: '库存转换单已冲销' };
  } catch (error) {
    await t.rollback();
    if (error.status) ctx.throw(error.status, error.message);
    console.error('voidConversion error:', error);
    ctx.throw(500, error.message || '库存转换冲销失败');
  }
}

async function getReturnStockWithItems(returnId, transaction) {
  return ReturnStock.findByPk(returnId, {
    include: [{ model: ReturnStockItem, as: 'items' }],
    transaction,
    lock: transaction.LOCK.UPDATE
  });
}

/**
 * 查询退库申请列表
 */
async function getReturnList(ctx) {
  if (await require('../approval/businessRuntime').reviewList(ctx, 'return_stock')) return;
  const { status, inboundId, returnId, returnNo, inboundNo, scope, page = 1, pageSize = 20 } = ctx.query;
  const where = {};
  if (status) where.status = status;
  if (inboundId) where.inbound_id = inboundId;
  if (returnId) where.return_id = returnId;
  if (returnNo) where.return_no = { [Op.like]: `%${String(returnNo).trim()}%` };
  if (inboundNo) where.inbound_no = { [Op.like]: `%${String(inboundNo).trim()}%` };
  const traceReturnLookup = returnId && String(ctx.query.trace || '') === '1';
  if (!ctx.state.user.accessibleStoreIds.includes('*') && !traceReturnLookup) {
    where.store_id = ctx.state.user.accessibleStoreIds;
  }
  if (scope === 'review' && !getUserRoles(ctx.state.user).some(role => ['purchaser', 'admin', 'boss'].includes(role))) {
    where.return_id = '__NO_RETURN_APPROVAL_ACCESS__';
  }

  const { count, rows } = await ReturnStock.findAndCountAll({
    where,
    include: [{ model: ReturnStockItem, as: 'items' }],
    order: buildPendingFirstOrder(sequelize, {
      statusColumn: 'ReturnStock.status',
      pendingStatuses: ['pending', 'approved'],
      dateColumns: ['ReturnStock.create_time'],
      idColumn: 'ReturnStock.return_id'
    }),
    ...paginate({}, { page, pageSize })
  });

  const storeIds = [...new Set(rows.map(row => row.store_id).filter(Boolean))];
  const stores = storeIds.length > 0
    ? await Store.findAll({ where: { store_id: { [Op.in]: storeIds } }, attributes: ['store_id', 'name', 'distributor_id'] })
    : [];
  const storeMap = new Map(stores.map(store => [store.store_id, store]));

  if (returnId && String(ctx.query.trace || '') === '1') {
    const row = rows[0];
    const store = row ? storeMap.get(row.store_id) : null;
    if (!row || !canViewSnTraceReference(ctx.state.user, {
      store_id: row.store_id,
      distributor_id: store?.distributor_id,
      creator_names: [row.create_user]
    })) {
      ctx.throw(403, '无权查看该退库原始单据');
    }
  }

  const list = rows.map(row => {
    const data = row.toJSON();
    return {
      ...data,
       store_name: storeMap.get(data.store_id)?.name || ''
    };
  });

  ctx.body = formatPaginatedResult(list, { page, pageSize, count });
}

/**
 * 发起退库申请
 */
async function requestReturn(ctx) {
  const t = await sequelize.transaction();
  try {
    const { inboundId, reason, items: selectedItems } = ctx.request.body;
    const user = ctx.state.user;

    const inbound = await Inbound.findByPk(inboundId, { transaction: t, lock: t.LOCK.UPDATE });
    if (!inbound) ctx.throw(404, '入库单不存在');
    if (inbound.status !== 'completed') ctx.throw(400, '只有已完成的入库单才能发起退库申请');
    const eligibility=supplierReturnEligibility(inbound);
    if(!eligibility.can_request_return)ctx.throw(400,eligibility.supplier_return_reason);

    const activeReturn = await ReturnStock.findOne({
      where: {
        inbound_id: inboundId,
        status: { [Op.in]: ['pending', 'approved'] }
      },
      transaction: t
    });
    if (activeReturn) {
      ctx.throw(400, '该入库单已有待处理的退库申请');
    }

    const items = await InboundItem.findAll({
      where: { inbound_id: inboundId },
      transaction: t
    });
    if (items.length === 0) ctx.throw(400, '该入库单没有商品明细');
    if (!Array.isArray(selectedItems) || !selectedItems.length) ctx.throw(400, '请选择需要退库的商品');
    const selections = new Map();
    for (const selected of selectedItems) {
      const itemId = String(selected.inboundItemId || selected.inbound_item_id || '');
      const quantity = Number(selected.quantity || 0);
      if (!itemId || selections.has(itemId) || !Number.isInteger(quantity) || quantity <= 0) ctx.throw(400, '退库商品或数量无效');
      if (selected.snIds != null && !Array.isArray(selected.snIds)) ctx.throw(400, '退库SN格式无效');
      if (selected.sn_ids != null && !Array.isArray(selected.sn_ids)) ctx.throw(400, '退库SN格式无效');
      selections.set(itemId, { quantity, snIds: (selected.snIds || selected.sn_ids || []).map(String) });
    }
    if ([...selections.keys()].some(id => !items.some(item => String(item.item_id) === id))) ctx.throw(400, '退库商品不属于该入库单');
    const previousReturns = await ReturnStockItem.findAll({
      include: [{ model: ReturnStock, where: { inbound_id: inboundId, status: 'completed' }, attributes: [] }],
      transaction: t
    });
    const returnedQuantity = new Map();
    previousReturns.forEach(item => {
      const id = String(item.inbound_item_id || '');
      returnedQuantity.set(id, (returnedQuantity.get(id) || 0) + Number(item.quantity || 0));
    });

    const productIds = items.filter(item => selections.has(String(item.item_id))).map(item => item.product_id);
    await assertActiveProducts(Product, productIds, { transaction: t });
    const products = await Product.findAll({
      where: { product_id: { [Op.in]: productIds }, is_deleted: 0, status: 1 },
      transaction: t
    });
    const productMap = new Map();
    products.forEach(p => productMap.set(p.product_id, p));

    const request = inbound.purchase_request_id
      ? await PurchaseRequest.findByPk(inbound.purchase_request_id, { transaction: t })
      : null;
    const store = await Store.findByPk(inbound.store_id, {
      attributes: ['store_id', 'distributor_id'],
      transaction: t
    });
    const supplier = request?.supplier_id
      ? await Supplier.findByPk(request.supplier_id, { transaction: t })
      : null;

    let totalQuantity = 0;
    let totalAmount = 0;

    const returnId = generateUUID();
    const returnNo = generateReturnNo();

    await ReturnStock.create({
      applicant_staff_id: user.staffId,
      return_id: returnId,
      return_no: returnNo,
      inbound_id: inboundId,
      inbound_no: inbound.inbound_no,
      store_id: inbound.store_id,
      purchase_request_id: inbound.purchase_request_id || '',
      distributor_id: request?.distributor_id || store?.distributor_id || null,
      supplier_id: request?.supplier_id || '',
      supplier_name: supplier?.name || '',
      total_quantity: 0,
      total_amount: 0,
      reason: reason || '',
      status: 'pending',
      create_user: user.name || user.staffId,
      create_time: new Date()
    }, { transaction: t });

    for (const item of items) {
      const selection = selections.get(String(item.item_id));
      if (!selection) continue;
      const product = productMap.get(item.product_id);
      const quantity = selection.quantity;
      const remaining = Math.max(0, Number(item.received_quantity || item.quantity || 0) - (returnedQuantity.get(String(item.item_id)) || 0));
      if (quantity > remaining) ctx.throw(400, `商品 ${item.product_name || item.product_id} 可退库数量不足，最多 ${remaining}`);
      const inventoryType = item.inventory_type || 'normal_qty';
      totalQuantity += quantity;
      totalAmount += (Number(item.unit_price) || 0) * quantity;

      if (product && product.need_sn === 1) {
        const snRecords = await resolveInboundItemReturnSns({
          inboundItem: item,
          storeId: inbound.store_id,
          transaction: t
        });
        const selectedSnIds = new Set(selection.snIds);
        if (selectedSnIds.size !== quantity || snRecords.filter(sn => selectedSnIds.has(String(sn.sn_id))).length !== quantity) {
          ctx.throw(400, `商品 ${item.product_name || item.product_id} 请选择 ${quantity} 个当前在库的原入库SN`);
        }

        for (const snRecord of snRecords.filter(sn => selectedSnIds.has(String(sn.sn_id)))) {
          await ReturnStockItem.create({
            return_id: returnId,
            inbound_item_id: item.item_id,
            product_id: item.product_id,
            product_name: item.product_name || '',
            pn_code: snRecord.pn_code || item.pn_code || '',
            sn_code: snRecord.sn_code || '',
            sn_id: snRecord.sn_id,
            quantity: 1,
            unit_price: item.unit_price,
            location_id: snRecord.location_id || item.location_id || '',
            inventory_type: snRecord.inventory_type || inventoryType,
            product_type: item.product_type || '',
            remark: ''
          }, { transaction: t });
        }
      } else {
        if (selection.snIds.length) ctx.throw(400, '非SN商品不能选择SN');
        const available = await getAvailableQty(item.product_id, inbound.store_id, inventoryType, item.location_id || '', t);
        if (available < quantity) ctx.throw(400, `商品 ${item.product_name || item.product_id} 当前可退库存不足`);
        await ReturnStockItem.create({
          return_id: returnId,
          inbound_item_id: item.item_id,
          product_id: item.product_id,
          product_name: item.product_name || '',
          pn_code: item.pn_code || '',
          sn_code: '',
          sn_id: null,
          quantity: quantity,
          unit_price: item.unit_price,
          location_id: item.location_id || '',
          inventory_type: inventoryType,
          product_type: item.product_type || '',
          remark: ''
        }, { transaction: t });
      }
    }

    await ReturnStock.update(
      { total_quantity: totalQuantity, total_amount: totalAmount },
      { where: { return_id: returnId }, transaction: t }
    );

    await t.commit();
    ctx.body = { code: 0, returnId, returnNo, message: '退库申请已提交，待审批' };
  } catch (error) {
    await t.rollback();
    console.error('Error in requestReturn:', error);
    throw error;
  }
}

/**
 * 审批退库申请
 */
async function approveReturn(ctx) {
  const t = await sequelize.transaction();
  try {
    const { returnId, action = 'approved', comment = '' } = ctx.request.body;
    const user = ctx.state.user;
    if (!['approved', 'rejected'].includes(action)) ctx.throw(400, '审批动作无效');

    const returnStock = await ReturnStock.findByPk(returnId, { transaction: t });
    if (!returnStock) ctx.throw(404, '退库申请不存在');
    assertStoreVisible(ctx, returnStock.store_id);
    if (returnStock.status !== 'pending') ctx.throw(400, '只有待审批的退库申请才能审批');
    await returnStock.reload({ transaction: t, lock: t.LOCK.UPDATE });
    if (!await advanceApproval(ctx, 'return_stock', returnStock, t, action, comment)) { await t.commit(); return; }

    const nextStatus = action === 'rejected' ? 'rejected' : 'approved';
    await returnStock.update({
      status: nextStatus,
      approve_user: user.name || user.staffId,
      approve_comment: comment || '',
      approve_time: new Date()
    }, { transaction: t });

    if (nextStatus === 'approved') {
      // 审批任务、库存和财务效果必须在同一事务提交。
      await executeReturn(ctx, t);
      await t.commit();
      ctx.body = { ...ctx.body, message: '退库申请已审批并自动完成退库' };
      return;
    }
    await t.commit();
    ctx.body = { code: 0, message: '退库申请已拒绝' };
  } catch (error) {
    await t.rollback();
    console.error('Error in approveReturn:', error);
    throw error;
  }
}

/**
 * 执行已审批退库
 */
async function executeReturn(ctx, parentTransaction = null) {
  const t = parentTransaction || await sequelize.transaction();
  try {
    const { returnId } = ctx.request.body;
    const user = ctx.state.user;

    const returnStock = await getReturnStockWithItems(returnId, t);
    if (!returnStock) ctx.throw(404, '退库申请不存在');
    assertStoreVisible(ctx, returnStock.store_id);
    if (returnStock.status !== 'approved') ctx.throw(400, '只有已审批通过的退库申请才能执行退库');

    const inbound = await Inbound.findByPk(returnStock.inbound_id, {
      include: [{ model: InboundItem, as: 'items' }],
      transaction: t
    });
    if (!inbound) ctx.throw(404, '入库单不存在');
    if (inbound.status !== 'completed') ctx.throw(400, '当前入库单状态不能执行退库');

    const items = returnStock.items || [];
    if (items.length === 0) ctx.throw(400, '退库申请没有商品明细');
    await assertActiveProducts(Product, items.map(item => item.product_id), { transaction: t });

    for (const item of items) {
      const quantity = Number(item.quantity || 1);
      const inventoryType = item.inventory_type || 'normal_qty';
      const locationId = item.location_id || '';

      if (item.sn_id) {
        const snRecord = await ProductSn.findOne({
          where: {
            sn_id: item.sn_id,
            store_id: returnStock.store_id,
            status: 'in_stock',
            is_deleted: 0
          },
          transaction: t
        });
        if (!snRecord) {
          ctx.throw(400, `SN ${item.sn_code || item.sn_id} 当前不在库，不能执行退库`);
        }

        await snRecord.update({
          status: 'returned',
          remark: `${snRecord.remark || ''} [退库:${returnStock.return_no}]`
        }, { transaction: t });

        await SnLog.create({
          log_id: generateUUID(),
          sn_id: item.sn_id,
          sn_code: item.sn_code,
          product_id: item.product_id,
          product_name: item.product_name || '',
          store_id: returnStock.store_id,
          action: 'return',
          remark: `采购退库：${returnStock.return_no}`,
          create_user: returnStock.create_user || user.name || user.staffId
        }, { transaction: t });
      }

      if (!item.sn_id) {
        const available = await getAvailableQty(item.product_id, returnStock.store_id, inventoryType, locationId, t);
        if (available < quantity) ctx.throw(409, `商品 ${item.product_name || item.product_id} 当前可退库存不足`);
      }
      await updateInventory(item.product_id, returnStock.store_id, inventoryType, -quantity, t, locationId, null,
        Boolean(item.product_type && getProductTypeInventoryField(item.product_type)));

      if (inventoryType === 'normal_qty' && item.product_type) {
        const typeField = getProductTypeInventoryField(item.product_type);
        if (typeField) {
          await updateInventory(item.product_id, returnStock.store_id, typeField, -quantity, t, locationId);
        }
      }
    }

    if (inbound.purchase_request_id) {
      const requestItems = await PurchaseRequestItem.findAll({
        where: { request_id: inbound.purchase_request_id }, transaction: t
      });
      const costRows = buildReturnAdjustmentItems({
        requestItems, inboundItems: inbound.items || [], returnItems: items, returnNo: returnStock.return_no
      });
      const requestItemMap = new Map(requestItems.map(item => [String(item.item_id), item]));
      await reduceInventoryCostForPurchaseReturn(costRows.map(row => {
        const requestItem = requestItemMap.get(String(row.request_item_id));
        const rebatePerUnit = Number(row.original_quantity || 0) > 0
          ? Number(requestItem?.rebate_deduction || 0) / Number(row.original_quantity)
          : 0;
        return {
          product_id: row.product_id,
          quantity: Math.abs(Number(row.quantity_delta || 0)),
          unit_price: Math.max(0, Number(row.unit_price || 0) - rebatePerUnit)
        };
      }), t);
    }

    await returnStock.update({
      status: 'completed',
      execute_user: user.name || user.staffId,
      execute_time: new Date(),
      payable_id: null
    }, { transaction: t });

    // 只有该入库单的全部数量都退完，原采购申请才显示“已退货”。
    // 部分退库仍保留 completed，由采购申请生命周期状态推导为“部分退货”。
    const completedReturnItems = await ReturnStockItem.findAll({
      include: [{
        model: ReturnStock,
        where: { inbound_id: inbound.inbound_id, status: 'completed' },
        attributes: []
      }],
      transaction: t
    });
    const returnedByInboundItem = new Map();
    completedReturnItems.forEach(item => {
      if (!item.inbound_item_id) return;
      const key = String(item.inbound_item_id);
      returnedByInboundItem.set(key, (returnedByInboundItem.get(key) || 0) + Number(item.quantity || 0));
    });
    const allInboundItemsReturned = (inbound.items || []).length > 0
      && (inbound.items || []).every(item => (
        Number(returnedByInboundItem.get(String(item.item_id)) || 0) >= Number(item.quantity || 0)
      ));
    await inbound.update({
      status: allInboundItemsReturned ? 'returned' : 'completed',
      update_time: new Date()
    }, { transaction: t });
    await createPurchaseReturnReentry({
      inbound, returnStock,
      userName: user.name || user.staffId || '',
      transaction: t
    });

    if (!parentTransaction) await t.commit();
    ctx.body = {
      code: 0,
      returnId,
      message: '退库已执行，所选商品已回到待入库；撤单需在采购申请中办理'
    };
  } catch (error) {
    if (!parentTransaction && !t.finished) await t.rollback();
    console.error('Error in executeReturn:', error);
    throw error;
  }
}

/**
 * 获取指定门店的库位列表
 */
async function getLocationsByStore(ctx) {
  try {
    const { storeId } = ctx.params;
    // 调拨入库需要展示对方门店库位；实际入库仍由 confirmTransferIn 校验调入门店。
    if (isTransferScope(ctx)) {
      await assertTransferStoreScope(ctx, storeId);
    } else {
      assertStoreVisible(ctx, storeId);
    }
    const store = await Store.findOne({ where: { store_id: storeId, is_deleted: 0 } });
    if (!store) ctx.throw(404, '门店不存在');
    let locations = await Location.findAll({ where: { store_id: storeId } });
    if (locations.length === 0) {
      await ensureStandardLocationsForStores(Location, [store]);
      locations = await Location.findAll({ where: { store_id: storeId } });
    }
    locations = locations
      .filter(location => Number(location.status) === 1)
      .sort((left, right) => {
        const order = { normal_qty: 10, demo_qty: 20, display_qty: 30, unsellable_qty: 40, pending_qty: 50, rental_demo_qty: 60 };
        return (order[left.type] || 999) - (order[right.type] || 999) || String(left.name || '').localeCompare(String(right.name || ''));
      });
    ctx.body = { code: 0, data: locations };
  } catch (error) {
    console.error('Error in getLocationsByStore:', error);
    throw error;
  }
}

module.exports = {
  importSupplierInventory,
  getList,
  exportList,
  exportSummaryList,
  createSummaryExportTicket,
  getSnInventoryList,
  exportSnInventoryList,
  setSnSpecialPrice,
  cancelSnSpecialPrice,
  getSnSpecialPriceHistory,
  getSnList,
  getInboundList,
  getInboundDetail,
  getSnTraceInboundDetail,
  executeInbound,
  executeInboundInTransaction,
  findInboundSnByIdentity,
  isReusableInboundSnStatus,
  completeApprovedSalesReturnInbound,
  updateInventory,
  moveSnInventoryAggregate,
  getAvailableQty,
  getReturnList,
  requestReturn,
  approveReturn,
  executeReturn,
  inbound,
  outbound,
  transfer,
  getTransferList,
  getTransferDetail,
  confirmTransferOut: confirmTransferOutPartial,
  getTransferShippingPhoto,
  confirmTransferIn,
  returnTransfer,
  revokeTransfer,
  rejectTransfer,
  getConversionList,
  getConversionDetail,
  createConversion,
  previewConversion,
  voidConversion,
  getLocationsByStore,
  updateSn,
  adjustSnLocation,
  adjustProductLocation,
  snTrace,
  _test: {
    readTransferPricing,
    buildTransferProductKeywordCondition,
    mergeSnSalesStockBreakdown,
    calculateStockAgeDays,
    resolveOriginalInboundTime,
    resolveEffectiveSalePrice,
    canManageDistributorPrice,
    canViewSnPurchaseCost,
    getTransferVisibilityLevel,
    assertTransferScope, assertTransferOperationStore, assertTransferSnOutbound, rentalActions, transferReadScope,
    buildTransferVisibilityWhere,
    isDistributorAccount,
    isTransferApplicant,
    resolveTransferInboundLocationId,
    buildTransferInboundSnState,
    transferQuantitySummary,
    visibleTransferItems,
    getPendingTransferItems,
    buildPreselectedTransferSelection,
    isTransferAwaitingReceipt,
    isTransferRequestOpen: transfer => TRANSFER_REQUEST_STATUSES.has(String(transfer?.status || '').toLowerCase()),
    validateSnLocationAdjustment,
    validateSalesReturnInboundSn,
    getInventoryQuantitySnapshot,
    isSalesWarehouseLocation,
    isInStockSalesWarehouseSn,
    getSalesWarehouseInventoryQty,
    normalizeInventoryQuantityField,
    getSnInventoryMoveFields,
    getTransferableInventoryQuantity,
    getSalesResourceQuantitySnapshot,
    getSnSalesResourceQuantitySnapshot,
    getInventoryProductType,
    buildProductCategoryOrderMap,
    getProductCategoryOrder,
    getSnStatusLabel,
    getSnInventoryStatusFilter,
    buildSnListBusinessOrder,
    isSpecialPriceProduct,
    matchesInventoryModelFilter,
    compareInventoryModelRows,
    buildSalesCountMap,
    buildStoreInventoryExportRows,
    buildInventorySummaryExportRows,
    getInventorySummaryCategoryRank,
    buildInventoryProductKeywordConditions,
    getSummaryNormalQty,
    purchaseInitiatorName,
    resolveInboundInitiator,
    resolveSnTraceLogUser,
    isTransferInboundRecord,
    buildNonTransferInboundCondition,
    updateInventory,
    getAvailableQty,
    salesReturnRequesterName,
    resolveTransferInboundSnBinding,
    findInboundSnByIdentity,
    normalizeSnIdentityValue,
    samePnCode,
    isPurchaseInboundItemProgressComplete,
    collectInboundItemSnReferences,
    resolveInboundItemReturnSns,
    restoreDepositForCompletedSalesReturn,
    normalizeTransferRemark
  }
};
