const { inspectSnEligibility, assertSnEligible } = require('../../utils/snEligibility');
const { accountTypeWhere } = require('../../utils/staffAccount');
const saveContract = require('./orderSaveContract');
const subsidyPricing = require('./subsidyPricing');
const saveModels = require('../../models');
/**
 * 销售管理控制器
 */
const {
  Order,
  OrderItem,
  OrderPayment,
  SalesReturnRequest,
  SalesReturnRequestItem,
  SalesReturnSettlement,
  SalesReturnSettlementItem,
  SalesReturnRedInvoice,
  OrderSupplement,
  OrderGrossProfit,
  OrderAttachment,
  DepositOrder,
  DepositRefund,
  DepositRedemption,
  Store,
  Staff,
  Distributor,
  StaffStorePermission,
  Product,
  ProductPn,
  ProductSn,
  Supplier,
  Location,
  ProductPrice,
  SnDistributorPrice,
  Inventory,
  PaymentMethod,
  SupplementItem,
  ManufacturerPriceHistory,
  ManufacturerRebatePolicy,
  RebateEstimate,
  ResourceSettlement,
  InventoryResourceRight,
  ResourceRightChangeOrder,
  SalesSettlementCostAdjustment,
  DailyStatement,
  DailyStatementDetail,
  Inbound,
  InboundItem,
  SnLog,
  sequelize
} = require('../../models');
const fs = require('fs');
const path = require('path');
const { PassThrough } = require('stream');
const { Op, literal, QueryTypes, Transaction } = require('sequelize');
const { generateOrderNo, generateInboundNo, generateUUID, paginate, formatPaginatedResult } = require('../../utils');
const { normalizePnCode } = require('../../utils/productPn');
const { summariesForSns, alignOrderSubsidyRights, isGovSubsidyEligibleCategory, lockSaleRights, finishSaleRights, releaseSaleRights, createPendingSettlement, triggerSaleResourceBenefits, createSaleResourceTasks } = require('../inventory/resourceRights');
const { getUserRoles } = require('../../middleware/permission');
const { canAccessDistributor, resolveOrderStoreIds } = require('../../utils/distributorScope');
const { isStoreManagerAccount, isMallReportViewer, isStoreScopedAccount } = require('../../utils/storePermissions');
const { recordBusinessAction, listBusinessActions } = require('../../utils/businessActionLog');
const { assertActiveProducts } = require('../../utils/activeProduct');
const { syncSerializedInventoryBalance } = require('../inventory/serializedInventoryBalance');
const { guanghuan: guanghuanConfig } = require('../../config');
const guanghuanClient = require('./guanghuanClient');
const { advance: advanceApproval } = require('../approval/businessRuntime');
const {
  activateOrderCareCredit, releaseOrderCareCredit, reverseForSalesReturn
} = require('./staffCareCredit');
const { loadProfitAdjustments, presentProfit } = require('./profitPresentation');
const { loadOrderDailySettlement } = require('./orderDailySettlement');
const { careCostDetails } = require('./staffCareCredit');

async function isRentalDemoSn(sn, transaction = null) {
  if (sn?.inventory_type === 'rental_demo_qty') return true;
  if (!sn?.location_id) return false;
  const location = await Location.findByPk(sn.location_id, {
    attributes: ['type'],
    transaction
  });
  return location?.type === 'rental_demo_qty';
}

async function isSalesWarehouseSn(sn, transaction = null) {
  if (!sn?.location_id || String(sn.inventory_type || 'normal_qty') !== 'normal_qty') return false;
  const location = await Location.findByPk(sn.location_id, {
    attributes: ['type', 'status', 'store_id'],
    transaction
  });
  if (location?.type !== 'normal_qty' || Number(location.status ?? 1) !== 1) return false;
  await assertSnEligible(sn, { transaction });
  return true;
}
const { issueDownloadTicket } = require('../../utils/downloadTicket');
const { canViewSnTraceReference, isDealerTraceAccount } = require('../../utils/snTracePermission');
const { sendExcel } = require('../../utils/excelExport');
const { getCloudStorageConfig, getSignedCloudFileUrl, parseCloudFileId } = require('../../utils/cloudStorage');
const {
  calculateAndSaveOrderGrossProfit,
  snapshotToResponse,
  pricingCompleteness,
  calculateNationalSubsidyCustomerReceiptAmount
} = require('./grossProfit');
const { applyCostPreview, applyFrozenCostDisplay, readCostSnapshot, applyPendingCost } = require('./costPreview');
const { assertNoPendingOrderAdjustment } = require('../report/pendingOrderAdjustment');
const { createProductSettlementOrder } = require('../report/productSettlement');
const {
  isSubsidyEligibleItem,
  getOrderDailyReceiptTotals
} = require('./salesReturnSettlement');

const SUBSIDY_PHOTO_UPLOAD_DIR = path.resolve(__dirname, '../../../uploads/national-subsidy-photos');
const SUBSIDY_PHOTO_ALLOWED_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const SUBSIDY_PHOTO_MAX_SIZE = 10 * 1024 * 1024;

function chinaDateBoundary(dateText, endOfDay = false) {
  if (!dateText) return null;
  const value = String(dateText).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return new Date(`${value}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}+08:00`);
  }
  return new Date(value);
}

function buildChinaDateRange(startDate, endDate) {
  const range = {};
  if (startDate) {
    const start = chinaDateBoundary(startDate, false);
    if (!isNaN(start.getTime())) range[Op.gte] = start;
  }
  if (endDate) {
    const end = chinaDateBoundary(endDate, true);
    if (!isNaN(end.getTime())) range[Op.lte] = end;
  }
  // Sequelize 的 Op.gte/Op.lte 是 Symbol key，不能用 Object.keys 判断是否有条件。
  return Reflect.ownKeys(range).length ? range : null;
}

/**
 * 销售订单列表
 */
async function auxiliaryStaff(ctx, staffIds) {
  const user = ctx.state.user || {};
  const distributorId = user.distributorId;
  const allowedDistributorIds = require('../../utils/distributorScope').accessibleDistributorIds(user);
  const globalScope = allowedDistributorIds.includes('*');
  if (!globalScope && !allowedDistributorIds.length) ctx.throw(403, '当前账号未绑定经销商');

  // 历史人员可能仍保留 DEFAULT 经销商，但其主门店/授权门店已经属于当前经销商。
  // 辅助销售人应按实际门店归属纳入，不能只依赖 T_STAFF.distributor_id。
  const distributorStores = await Store.findAll({
    where: {
      ...(!globalScope ? { distributor_id: { [Op.in]: allowedDistributorIds } } : {}),
      is_deleted: 0,
      status: 1
    },
    attributes: ['store_id'],
    raw: true
  });
  const distributorStoreIds = distributorStores.map(store => String(store.store_id));
  const assignedStaffRows = distributorStoreIds.length
    ? await StaffStorePermission.findAll({
      where: { store_id: { [Op.in]: distributorStoreIds } },
      attributes: ['staff_id'],
      raw: true
    })
    : [];
  const assignedStaffIds = [...new Set(assignedStaffRows.map(row => row.staff_id).filter(Boolean))];
  const ownershipConditions = [{ distributor_id: { [Op.in]: allowedDistributorIds } }];
  if (distributorStoreIds.length) {
    ownershipConditions.push({ store_id: { [Op.in]: distributorStoreIds } });
  }
  if (assignedStaffIds.length) {
    ownershipConditions.push({ staff_id: { [Op.in]: assignedStaffIds } });
  }

  const rows = await Staff.findAll({
    where: { ...accountTypeWhere('business'),
      ...(Array.isArray(staffIds) ? { staff_id: { [Op.in]: staffIds } } : {}),
      ...(!globalScope ? { [Op.or]: ownershipConditions } : {}),
      is_deleted: 0,
      status: 1
    },
    attributes: ['staff_id', 'name', 'phone', 'role_code', 'store_id', 'region_id', 'distributor_id'],
    include: [
      { model: Store, as: 'Store', attributes: ['store_id', 'name', 'region_id', 'distributor_id'], required: false },
      {
        model: Store,
        as: 'AssignedStores',
        attributes: ['store_id', 'name', 'region_id', 'distributor_id'],
        through: { attributes: [] },
        required: false,
        where: { is_deleted: 0, status: 1 }
      }
    ],
    order: [['store_id', 'ASC'], ['name', 'ASC']]
  });

  const list = rows.map(row => {
    const data = row.toJSON();
    const assignedStores = data.AssignedStores || [];
    const allStores = [data.Store].concat(assignedStores).filter(Boolean);
    const primaryStore = allStores.find(store => (
      String(store.distributor_id || '') === String(distributorId) ||
      distributorStoreIds.includes(String(store.store_id || ''))
    )) || data.Store || assignedStores[0] || null;
    const storeNames = assignedStores.map(store => store.name).filter(Boolean);
    if (primaryStore && primaryStore.name && !storeNames.includes(primaryStore.name)) {
      storeNames.unshift(primaryStore.name);
    }

    return {
      staffId: data.staff_id,
      name: data.name,
      phone: data.phone,
      roleCode: data.role_code || 'staff',
      distributorId: data.distributor_id,
      storeId: primaryStore ? primaryStore.store_id : (data.store_id || ''),
      storeName: storeNames.join('、') || '',
      regionId: data.region_id || (primaryStore ? primaryStore.region_id : '') || ''
    };
  });

  ctx.body = { code: 0, data: list };
}

function canQueryAllSalesOrders(user) {
  // 店长可以查看其已授权门店的全部订单；经销商级账号沿用经销商范围。
  return isDealerTraceAccount(user) || isStoreManagerAccount(getUserRoles(user));
}

function canExportSalesOrders(user) {
  const roles = getUserRoles(user);
  return isDealerTraceAccount(user) || roles.some(role => ['manager', 'store_manager', 'store_admin'].includes(role));
}

function isSalesOrderCreator(order, user) {
  if (!order || !user) return false;
  if (user.staffId && order.create_staff_id) {
    return String(user.staffId) === String(order.create_staff_id);
  }
  return Boolean(user.name && order.create_user && String(user.name) === String(order.create_user));
}

function buildSalesOrderVisibilityCondition(user, managerStoreIds = []) {
  // 店长的订单范围由 accessibleStoreIds 在列表查询前统一限制，不再依赖
  // T_STORE.MANAGER_STAFF_ID，因此同一门店可以由多个店长共享订单权限。
  if (isDealerTraceAccount(user) || isStoreManagerAccount(getUserRoles(user))) return null;

  const conditions = [];
  if (user?.staffId) conditions.push({ create_staff_id: user.staffId });
  if (user?.name) {
    conditions.push({
      [Op.and]: [
        { [Op.or]: [{ create_staff_id: { [Op.is]: null } }, { create_staff_id: '' }] },
        { create_user: user.name }
      ]
    });
  }
  if (managerStoreIds.length) {
    conditions.push({ store_id: { [Op.in]: managerStoreIds } });
  }
  return conditions.length ? { [Op.or]: conditions } : { order_id: '__NO_MATCHING_ORDER__' };
}

const SALES_APPROVAL_STATUSES = Object.freeze({
  legacy: 'pending_approval',
  store: 'pending_store_approval',
  distributor: 'pending_distributor_approval'
});
const DEPOSIT_REFUND_APPROVER_PHONES = Object.freeze({
  deng: '14780834570',
  li: '18010607277'
});
const SALES_RETURN_APPROVER_PHONES = Object.freeze({
  duan: '15308182113',
  deng: '14780834570',
  li: '18010607277'
});
const STORE_APPROVAL_ROLES = ['manager', 'store_manager', 'store_admin', 'admin', 'boss', 'distributor'];
const DISTRIBUTOR_APPROVAL_ROLES = ['admin', 'boss', 'distributor'];

function salesReturnReviewerStage(user) {
  const phone = String(user?.phone || '').trim();
  if (phone === SALES_RETURN_APPROVER_PHONES.duan) return 'pending_duan';
  if (phone === SALES_RETURN_APPROVER_PHONES.deng) return 'pending_deng';
  if (phone === SALES_RETURN_APPROVER_PHONES.li) return 'pending_li';
  return '';
}

function normalizeSalesReturnApprovalStage(stage) {
  // 三段审批启用前遗留的“经销商审批”已经完成此前环节，统一交由李燕作最终审批。
  return stage === 'pending_distributor' ? 'pending_li' : stage;
}

function salesApprovalStageFromStatus(status) {
  const normalized = String(status || '').trim();
  if ([SALES_APPROVAL_STATUSES.legacy, SALES_APPROVAL_STATUSES.store].includes(normalized)) return 'store';
  if (normalized === SALES_APPROVAL_STATUSES.distributor) return 'distributor';
  return '';
}

function salesApprovalStageLabel(stageOrStatus) {
  const stage = ['store', 'distributor'].includes(String(stageOrStatus || '').trim())
    ? String(stageOrStatus).trim()
    : salesApprovalStageFromStatus(stageOrStatus);
  return stage === 'distributor' ? '待经销商总权限审批' : stage === 'store' ? '待店长审批' : '';
}

function isSalesApprovalPendingStatus(status) {
  return Boolean(salesApprovalStageFromStatus(status));
}

function canApproveSalesStage(user, stage) {
  const roles = getUserRoles(user);
  const allowedRoles = stage === 'distributor' ? DISTRIBUTOR_APPROVAL_ROLES : STORE_APPROVAL_ROLES;
  return roles.some(role => allowedRoles.includes(role));
}

function buildCombinedDepositWhere({
  reportStoreIds,
  startDate,
  endDate,
  customerPhone,
  customerName,
  orderNo,
  createUser,
  submitUser
}) {
  const where = { is_deleted: 0, store_id: { [Op.in]: reportStoreIds } };
  const dateRange = buildChinaDateRange(startDate, endDate);
  if (dateRange) where.create_time = dateRange;
  if (customerPhone) where.customer_phone = { [Op.like]: `%${customerPhone}%` };
  if (customerName) where.customer_name = { [Op.like]: `%${customerName}%` };
  if (orderNo) where.deposit_no = { [Op.like]: `%${orderNo}%` };
  if (createUser) where.create_user = { [Op.like]: `%${createUser}%` };
  if (submitUser && !createUser) where.create_user = { [Op.like]: `%${submitUser}%` };
  return where;
}

function normalizeDepositListRow(deposit) {
  const data = deposit.toJSON ? deposit.toJSON() : deposit;
  return {
    ...data,
    record_type: 'deposit',
    deposit_id: data.deposit_id,
    order_id: data.deposit_id,
    order_no: data.deposit_no,
    order_status: 'deposit_receipt',
    submit_user: data.create_user || '',
    total_amount: Number(data.amount || 0),
    actual_payment: Number(data.amount || 0),
    national_subsidy: 0,
    education_subsidy: 0,
    deposit_deduction_total: 0
  };
}

function normalizeSalesOrderListRow(order) {
  const data = order && typeof order.toJSON === 'function' ? order.toJSON() : (order || {});
  const snapshot = data.grossProfitSnapshot || data.gross_profit_snapshot || null;
  const snapshotRow = snapshot && typeof snapshot.toJSON === 'function' ? snapshot.toJSON() : (snapshot || {});
  const history = require('./historicalImportProfit');
  const confirmedImport = history.isProtected(snapshotRow);
  const pricing = confirmedImport
    ? { pricingStatus: 'complete', pricingComplete: true, pricingMessage: '使用已确认的历史导入明细毛利' }
    : pricingCompleteness(snapshotRow.product_pricing_details);
  const hasGrossProfit = snapshotRow.gross_profit_amount !== undefined && snapshotRow.gross_profit_amount !== null &&
    (snapshotRow.snapshot_status === 'final' || pricing.pricingComplete);
  const publicSnapshot = { ...snapshotRow };
  delete publicSnapshot.product_pricing_details;
  if (!hasGrossProfit) publicSnapshot.gross_profit_amount = null;
  return {
    ...data,
    ...(data.grossProfitSnapshot ? { grossProfitSnapshot: publicSnapshot } : {}),
    ...(data.gross_profit_snapshot ? { gross_profit_snapshot: publicSnapshot } : {}),
    pricing_status: pricing.pricingStatus,
    pricing_message: pricing.pricingMessage,
    approval_stage: salesApprovalStageFromStatus(data.order_status),
    approval_stage_label: salesApprovalStageLabel(data.order_status),
    gross_profit_amount: hasGrossProfit ? Number(snapshotRow.gross_profit_amount || 0) : null,
    gross_profit_source: hasGrossProfit ? (confirmedImport ? history.SOURCE : 'order_gross_profit_snapshot') : '',
    gross_profit_snapshot_status: snapshotRow.snapshot_status || '',
    gross_profit_calculated_at: snapshotRow.calculated_at || null
  };
}

function normalizeSalesReturnListRow(returnRequest) {
  const data = returnRequest && typeof returnRequest.toJSON === 'function' ? returnRequest.toJSON() : (returnRequest || {});
  const sourceOrder = data.order || {};
  const settlement = data.settlement || {};
  const sourceSubmitter = sourceOrder.submit_user || sourceOrder.create_user || '';
  const completed = String(data.status || '') === 'completed';
  const rejected = String(data.status || '') === 'rejected';
  return {
    ...sourceOrder,
    record_type: 'sales_return',
    red_invoice_status: settlement.red_invoice_status,
    red_invoice_label: settlement.settlement_id ? require('./invoiceEvidence').label(settlement.red_invoice_status) : '退货尚未结算',
    return_id: data.return_id,
    return_type: data.return_type,
    source_order_id: sourceOrder.order_id || data.order_id,
    source_order_no: sourceOrder.order_no || data.order_no,
    order_id: data.return_id,
    order_no: data.return_no,
    order_status: rejected ? 'return_rejected' : (completed ? 'returned' : 'return_pending'),
    create_time: data.create_time,
    submit_time: data.create_time,
    submit_user: sourceSubmitter,
    create_user: sourceSubmitter,
    operator_user: sourceSubmitter,
    total_amount: Number(settlement.user_receivable_amount || -Math.abs(Number(data.refund_amount || 0))),
    actual_payment: Number(settlement.customer_received_amount || -Math.abs(Number(data.refund_amount || 0))),
    national_subsidy: Number(settlement.policy_subsidy_receivable_amount || 0),
    education_subsidy: Number(settlement.education_subsidy_amount || 0),
    remark: `退单原因：${data.reason || '-'}；源销售订单：${sourceOrder.order_no || data.order_no || '-'}`,
    Store: sourceOrder.Store || null,
    OrderItems: (data.items || []).map(item => ({
      ...item,
      sale_price: -Math.abs(Number(item.unit_price || 0)),
      quantity: -Math.abs(Number(item.quantity || 0)),
      subtotal: -Math.abs(Number(item.subtotal || 0))
    })),
    OrderPayments: [],
    action_logs: []
  };
}

function compareCombinedSalesRows(a, b) {
  const pending = new Set(['draft', 'pending_approval', 'pending_store_approval', 'pending_distributor_approval', '未归档', 'deposit_receipt']);
  const aPending = pending.has(String(a.order_status || '')) ? 0 : 1;
  const bPending = pending.has(String(b.order_status || '')) ? 0 : 1;
  if (aPending !== bPending) return aPending - bPending;
  const aTime = new Date(a.create_time || 0).getTime();
  const bTime = new Date(b.create_time || 0).getTime();
  if (aTime !== bTime) return bTime - aTime;
  return String(b.order_id || '').localeCompare(String(a.order_id || ''));
}

function buildSalesOrderListOrder() {
  return [['create_time', 'DESC']];
}

/**
 * 销售订单的门店范围：经销商级账号按经销商展开，纯门店角色只按已配置管理门店。
 * 详情接口使用的也是 accessibleStoreIds，列表和详情必须保持同一数据范围。
 */
async function resolveSalesOrderStoreIds(user = {}) {
  const roles = getUserRoles(user);
  if (isMallReportViewer(roles)) {
    return [...new Set((Array.isArray(user.accessibleStoreIds) ? user.accessibleStoreIds : [])
      .map(value => String(value || '').trim())
      .filter(Boolean))];
  }
  // Store managers see orders only for stores assigned to their account. The
  // broader distributor store set is for creating and finding one's own orders.
  if (isStoreManagerAccount(roles)) {
    return [...new Set((Array.isArray(user.accessibleStoreIds) ? user.accessibleStoreIds : [])
      .map(value => String(value || '').trim())
      .filter(Boolean))];
  }
  return resolveOrderStoreIds(user);
}

async function list(ctx) {
  if (await require('../approval/businessRuntime').reviewList(ctx, 'sales_order_negative_gross_profit')) return;
  const {
    storeId, startDate, endDate, customerPhone, customerName, orderNo,
    status, createUser, submitUser, productName, productCode, pnCode, snCode,
    invoiceInfo, subsidyPerson, scope, onlyReportedToMall, includeDailySettlement, page = 1, pageSize = 20
  } = ctx.query;
  const user = ctx.state.user;

  const where = { is_deleted: 0 };
  const reportedOnly = ['true', '1', 'yes'].includes(String(onlyReportedToMall || '').toLowerCase());
  if (isMallReportViewer(getUserRoles(user)) || reportedOnly) {
    where.mall_report_status = 'reported';
    const reportRange = buildChinaDateRange(ctx.query.reportStartDate, ctx.query.reportEndDate);
    if (reportRange) where.mall_report_time = reportRange;
  }
  const orderStoreIds = await resolveSalesOrderStoreIds(user);
  const dealerWide = isDealerTraceAccount(user) && !isStoreManagerAccount(getUserRoles(user));
  const storeInclude = { model: Store };
  const applicantInclude = {
    model: Staff,
    as: 'Applicant',
    attributes: ['staff_id', 'name', 'role_code', 'store_id', 'distributor_id'],
    required: false,
    include: [
      { model: Store, as: 'Store', attributes: ['store_id', 'name'], required: false },
      { model: Distributor, attributes: ['distributor_id', 'name'], required: false }
    ]
  };
  const hasGlobalStoreScope = orderStoreIds.includes('*');

  const dateRange = buildChinaDateRange(startDate, endDate);
  if (dateRange) {
    where.create_time = dateRange;
  }
  if (customerPhone) {
    where.customer_phone = { [Op.like]: `%${customerPhone}%` };
  }
  if (customerName) {
    where.customer_name = { [Op.like]: `%${customerName}%` };
  }
  if (orderNo) {
    where.order_no = { [Op.like]: `%${orderNo}%` };
  }
  if (status) {
    where.order_status = status === SALES_APPROVAL_STATUSES.legacy
      ? { [Op.in]: [SALES_APPROVAL_STATUSES.legacy, SALES_APPROVAL_STATUSES.store, SALES_APPROVAL_STATUSES.distributor] }
      : status;
  }
  if (scope === 'review') {
    const roles = getUserRoles(user);
    const reviewStatuses = [];
    if (roles.some(role => STORE_APPROVAL_ROLES.includes(role))) {
      reviewStatuses.push(SALES_APPROVAL_STATUSES.legacy, SALES_APPROVAL_STATUSES.store);
    }
    if (roles.some(role => DISTRIBUTOR_APPROVAL_ROLES.includes(role))) {
      reviewStatuses.push(SALES_APPROVAL_STATUSES.distributor);
    }
    where.order_status = reviewStatuses.length
      ? { [Op.in]: [...new Set(reviewStatuses)] }
      : '__NO_SALES_APPROVAL_ACCESS__';
  }
  if (createUser) {
    where.create_user = { [Op.like]: `%${createUser}%` };
  }
  if (submitUser) {
    where[Op.or] = [
      { submit_user: { [Op.like]: `%${submitUser}%` } },
      {
        [Op.and]: [
          { [Op.or]: [{ submit_user: { [Op.is]: null } }, { submit_user: '' }] },
          { create_user: { [Op.like]: `%${submitUser}%` } }
        ]
      }
    ];
  }
  const invoiceKeyword = String(invoiceInfo || subsidyPerson || '').trim();
  if (invoiceKeyword) {
    where[Op.and] = [...(where[Op.and] || []), {
      [Op.or]: [
        { subsidy_person: { [Op.like]: `%${invoiceKeyword}%` } },
        { invoice_info: { [Op.like]: `%${invoiceKeyword}%` } }
      ]
    }];
  }

  if (storeId) {
    if (!hasGlobalStoreScope && !orderStoreIds.map(String).includes(String(storeId))) {
      ctx.throw(403, '无权访问该门店订单');
    }
    where.store_id = storeId;
  } else if (!hasGlobalStoreScope) {
    if (orderStoreIds.length === 0) {
      ctx.body = formatPaginatedResult([], { page, pageSize, count: 0 });
      return;
    }
    where.store_id = orderStoreIds;
  }

  // 订单列表先按账号已授权门店过滤；店长可查看授权门店全部订单，
  // 其他门店角色仅查看本人创建的订单。
  if (!dealerWide && !isStoreManagerAccount(getUserRoles(user)) && !isMallReportViewer(getUserRoles(user))) {
    const visibility = buildSalesOrderVisibilityCondition(user);
    if (visibility) {
      where[Op.and] = [...(where[Op.and] || []), visibility];
    }
  }

  const itemWhere = {};
  if (pnCode) itemWhere.pn_code = { [Op.like]: `%${pnCode}%` };
  if (snCode) itemWhere.sn_code = { [Op.like]: `%${snCode}%` };
  const itemInclude = { model: OrderItem };
  if (productName) itemWhere.product_name = { [Op.like]: `%${productName}%` };
  if (productCode) {
    // Nested required includes produce an invalid OrderItems alias in Sequelize's
    // paginated order-ID subquery. Resolve product IDs before filtering items.
    const products = await Product.findAll({
      where: { product_code: { [Op.like]: `%${productCode}%` } },
      attributes: ['product_id'],
      raw: true
    });
    itemWhere.product_id = { [Op.in]: products.map(product => product.product_id) };
  }
  if (Object.keys(itemWhere).length > 0) {
    itemInclude.where = itemWhere;
    itemInclude.required = true;
  }

  const orderQuery = {
    where,
    include: [
      storeInclude,
      applicantInclude,
      itemInclude,
      { model: OrderPayment },
      { model: OrderSupplement, as: 'supplements', where: { is_deleted: 0 }, required: false },
      {
        model: OrderGrossProfit,
        as: 'grossProfitSnapshot',
        attributes: ['gross_profit_amount', 'snapshot_status', 'calculated_at', 'product_pricing_details'],
        required: false
      }
    ],
    distinct: true,
    order: buildSalesOrderListOrder()
  };
  const normalizedPage = Math.max(Number(page) || 1, 1);
  const normalizedPageSize = Math.min(Math.max(Number(pageSize) || 20, 1), 100);
  const offset = (normalizedPage - 1) * normalizedPageSize;
  const candidateLimit = offset + normalizedPageSize;
  const hasItemFilter = Object.keys(itemWhere).length > 0;
  const idInclude = hasItemFilter
    ? [{ ...itemInclude, attributes: ['order_id'] }]
    : [];

  // Mall reporting still needs the complete filtered set for its summary.
  // Other users only need the current page; first fetch order IDs and then
  // load the existing associations for those IDs to avoid full-table reads.
  let orders;
  let orderCount;
  if (isMallReportViewer(getUserRoles(user))) {
    orders = await Order.findAll(orderQuery);
    orderCount = orders.length;
  } else {
    const [idRows, count] = await Promise.all([
      Order.findAll({
        where,
        attributes: ['order_id', 'create_time'],
        include: idInclude,
        distinct: true,
        order: orderQuery.order,
        limit: candidateLimit,
        offset: 0
      }),
      Order.count({
        where,
        ...(hasItemFilter ? { include: idInclude, distinct: true, col: 'order_id' } : {})
      })
    ]);
    orderCount = Number(count || 0);
    const orderIds = idRows.map(row => row.order_id);
    orders = orderIds.length
      ? await Order.findAll({
        ...orderQuery,
        where: { ...where, order_id: { [Op.in]: orderIds } }
      })
      : [];
  }
  let returnRows = [];
  let returnCount = 0;
  if (!reportedOnly && String(orderNo || '').trim()) {
    const returnOrderWhere = { ...where };
    delete returnOrderWhere.order_no;
    const returnWhere = { return_no: { [Op.like]: `%${String(orderNo).trim()}%` } };
    const [returnRequests, returnTotal] = await Promise.all([SalesReturnRequest.findAll({
      where: returnWhere,
      limit: isMallReportViewer(getUserRoles(user)) ? undefined : candidateLimit,
      offset: 0,
      include: [
        {
          model: Order,
          as: 'order',
          where: returnOrderWhere,
          required: true,
          include: [storeInclude, applicantInclude, itemInclude, { model: OrderPayment }]
        },
        { model: SalesReturnRequestItem, as: 'items', required: false },
        { model: SalesReturnSettlement, as: 'settlement', required: false }
      ],
      distinct: true,
      order: [['create_time', 'DESC']]
    }), SalesReturnRequest.count({ where: returnWhere, include: [{ model: Order, as: 'order', where: returnOrderWhere, required: true }], distinct: true, col: 'return_id' })]);
    returnRows = returnRequests.map(normalizeSalesReturnListRow);
    returnCount = Number(returnTotal || 0);
  }
  const normalizedRows = [...orders.map(normalizeSalesOrderListRow), ...returnRows].sort(compareCombinedSalesRows);
  const pageRows = isMallReportViewer(getUserRoles(user))
    ? normalizedRows.slice(offset, offset + normalizedPageSize)
    : normalizedRows.slice(offset, offset + normalizedPageSize);
  const profitAdjustments = await loadProfitAdjustments(pageRows
    .filter(row => row.record_type !== 'sales_return')
    .map(row => row.order_id));
  const dailySettlement = includeDailySettlement === '1' && !isMallReportViewer(getUserRoles(user))
    ? await loadOrderDailySettlement(pageRows.filter(row => !row.record_type).map(row => row.order_id))
    : new Map();
  const rows = pageRows.map(row => row.record_type === 'sales_return'
    ? row
    : {
      ...row,
      can_delete_draft: row.order_status === 'draft' && canEditSalesDraft(user, row),
      ...presentProfit(row.gross_profit_amount, profitAdjustments.get(row.order_id)),
      ...(dailySettlement.has(String(row.order_id)) ? { daily_settlement_status: dailySettlement.get(String(row.order_id)) } : {})
    });

  ctx.body = formatPaginatedResult(rows, {
    page: normalizedPage,
    pageSize: normalizedPageSize,
    count: isMallReportViewer(getUserRoles(user)) ? normalizedRows.length : orderCount + returnCount
  });
  if (isMallReportViewer(getUserRoles(user))) {
    // 与列表使用同一批过滤后的订单，汇总不受翻页影响。
    ctx.body.summary = {
      orderCount: normalizedRows.length,
      totalAmount: money(normalizedRows.reduce((sum, row) => sum + Number(row.total_amount || 0), 0)),
      actualPayment: money(normalizedRows.reduce((sum, row) => sum + Number(row.actual_payment || 0), 0))
    };
    ctx.body.storeOptions = await Store.findAll({
      where: { store_id: orderStoreIds, is_deleted: 0 },
      attributes: ['store_id', 'name'],
      order: [['name', 'ASC']]
    });
  }
}

/**
 * 查询经销商范围内某商品的订单，只读且不受当前门店限制。
 * 先取最近的有效订单，再按商品毛利降序展示前5单。
 */
async function listProductOrders(ctx) {
  const productId = String(ctx.params.productId || '').trim();
  const distributorId = String(ctx.state.user?.distributorId || '').trim();
  if (!productId) ctx.throw(400, '商品ID不能为空');
  if (!distributorId) ctx.throw(403, '当前账号未绑定经销商');

  const product = await Product.findOne({
    where: { product_id: productId, is_deleted: 0, status: 1 },
    attributes: ['product_id', 'product_code', 'name']
  });
  if (!product) ctx.throw(404, '商品不存在');

  const rows = await sequelize.query(
    `SELECT o.ORDER_ID AS order_id,
            o.ORDER_NO AS order_no,
            o.ORDER_STATUS AS order_status,
            o.CREATE_TIME AS create_time,
            o.STORE_ID AS store_id,
            s.NAME AS store_name,
            SUM(oi.QUANTITY) AS quantity,
            SUM(oi.SUBTOTAL) AS sales_amount,
            SUM(COALESCE(oi.SALES_GROSS_PROFIT, oi.SUBTOTAL - oi.SALES_SETTLEMENT_COST * oi.QUANTITY)) AS gross_profit
       FROM T_ORDER_ITEM oi
       INNER JOIN T_ORDER o ON oi.ORDER_ID = o.ORDER_ID
       INNER JOIN T_STORE s ON o.STORE_ID = s.STORE_ID
                            AND s.DISTRIBUTOR_ID = :distributorId
      WHERE oi.PRODUCT_ID = :productId
        AND (o.IS_DELETED IS NULL OR o.IS_DELETED = 0)
        AND (o.ORDER_STATUS IS NULL OR o.ORDER_STATUS NOT IN ('draft', 'pending_approval', 'pending_store_approval', 'pending_distributor_approval'))
      GROUP BY o.ORDER_ID, o.ORDER_NO, o.ORDER_STATUS, o.CREATE_TIME, o.STORE_ID, s.NAME
      ORDER BY o.CREATE_TIME DESC, o.ORDER_ID DESC
      LIMIT 50`,
    { replacements: { productId, distributorId }, type: QueryTypes.SELECT }
  );

  const validRows = rows
    .filter(row => !isCancelStatus(row.order_status))
    .slice(0, 5)
    .sort((a, b) => Number(b.gross_profit || 0) - Number(a.gross_profit || 0));

  ctx.body = {
    code: 0,
    data: {
      product: {
        productId: product.product_id,
        productCode: product.product_code || '',
        productName: product.name || ''
      },
      orders: validRows.map(row => ({
        orderId: row.order_id,
        orderNo: row.order_no || '',
        orderStatus: row.order_status || '',
        createTime: row.create_time,
        storeId: row.store_id || '',
        storeName: row.store_name || '',
        quantity: Number(row.quantity || 0),
        salesAmount: Number(row.sales_amount || 0),
        grossProfit: Number(row.gross_profit || 0)
      }))
    }
  };
}

const ORDER_EXPORT_HEADERS = [
  '订单编号', '下单时间', '提交人', '门店名称', '门店ID', '一级来源', '二级来源',
  '会员称呼', '会员联系方式', '订单总计', '优惠金额', '国补', '教育补贴', '应收金额',
  '收款金额汇总', '门店二维码', '现金', '国补POS（电脑）', '国补POS（手机平板）', '国补OMO（电脑）', '国补OMO（手机平板）',
  '定金抵扣', '旧机回收抵扣', '商场优惠券', '智店通POS', '线上OMO平台', '对公转账',
  '对私转账', '龙湖POS（北城专用）', '其他收款方式2', '收款明细', '归档状态', '开票状态', '开票信息',
  '开票金额', '国补状态', '国补人', '国补人ID', '商品名称', '商品分类', '商品编码', 'SN码', 'IMEI1',
  'IMEI2', '数量', '单价', '小计', '商品采购运费', '商品应收金额', '商品收款金额', '辅助销售人比例分配',
  '辅助销售人金额分配', '补录教育优惠', '商品提货运费', '追加商品', '退货商品', '预留字段1',
  '补录信息', '备注', '创建日期', '订单状态', '归档/作废时间', '操作人'
];

const ORDER_EXPORT_PAYMENT_HEADERS = ORDER_EXPORT_HEADERS.slice(15, 30);
const EXPORT_MAIN_PRODUCT_KEYWORDS = ['电脑', '笔记本', '台式机', '一体机', '手机', '平板', 'ipad', 'tablet', 'computer', 'phone'];
const EXPORT_ACCESSORY_KEYWORDS = ['配件', '鼠标', '键盘', '手柄', '支架', '摄像头', '保护夹', '保护壳', '贴膜', '充电器', '耳机', '数据线', 'u盘', '硬盘', '内存', '打印机'];

function parseExportJson(value, fallback = []) {
  if (Array.isArray(value)) return value;
  if (typeof value !== 'string' || !value.trim()) return fallback;
  try {
    const parsed = JSON.parse(value);
    return parsed === null || parsed === undefined ? fallback : parsed;
  } catch (_) {
    return fallback;
  }
}

function normalizeExportPaymentMethod(payment, paymentMethodMap = {}) {
  const rawMethod = String(
    payment?.payment_method ?? payment?.paymentMethod ?? payment?.method ?? payment?.type ?? ''
  ).trim();
  return String(paymentMethodMap[rawMethod] || rawMethod).trim();
}

function resolveExportPaymentHeader(paymentMethod) {
  const baseMethod = String(paymentMethod || '')
    .trim()
    .replace(/-(客户实收|政策补贴应收)$/, '');
  const compactMethod = baseMethod.replace(/\s+/g, '');
  const aliases = {
    '二手回收抵扣': '旧机回收抵扣',
    '智店通 POS': '智店通POS',
    '线上OMO': '线上OMO平台',
    '龙湖POS': '龙湖POS（北城专用）',
    '佳华返利': '其他收款方式2',
    deposit: '定金抵扣',
    '定金': '定金抵扣'
  };
  const resolvedMethod = aliases[baseMethod] || aliases[compactMethod] || baseMethod;
  return ORDER_EXPORT_PAYMENT_HEADERS.includes(resolvedMethod)
    ? resolvedMethod
    : '其他收款方式2';
}

function exportPaymentAmount(payments, header, paymentMethodMap = {}) {
  return (payments || []).reduce((total, payment) => {
    const rawMethod = normalizeExportPaymentMethod(payment, paymentMethodMap);
    return resolveExportPaymentHeader(rawMethod) === header
      ? total + Number(payment.amount ?? payment.payment_amount ?? payment.paymentAmount ?? 0)
      : total;
  }, 0);
}

function getExportArray(data, keys) {
  for (const key of keys) {
    const value = data && data[key];
    const parsed = parseJsonValue(value, null);
    if (Array.isArray(parsed)) return parsed;
  }
  return [];
}

function getExportStoreName(data) {
  const store = data?.Store || data?.store || data?.StoreInfo || data?.storeInfo || {};
  return firstNonEmpty(data, ['store_name', 'storeName'], '')
    || firstNonEmpty(store, ['name', 'store_name', 'storeName'], '');
}

function getExportCustomerSource(data) {
  const source = data?.CustomerSource || data?.customerSourceInfo || {};
  return firstNonEmpty(data, ['customer_source', 'customerSource', 'source', 'sourceName'], '')
    || firstNonEmpty(source, ['name', 'source_name', 'sourceName'], '');
}

function getExportCustomerSourceDetail(data) {
  return firstNonEmpty(data, [
    'customer_source_detail', 'customerSourceDetail', 'source_detail', 'sourceDetail',
    'secondary_source', 'secondarySource'
  ], '');
}

function getExportPaymentDetailMethod(payment, paymentMethodMap = {}) {
  const rawMethod = String(
    payment?.payment_method ?? payment?.paymentMethod ?? payment?.method ?? payment?.type ?? ''
  ).trim();
  const suffixMatch = rawMethod.match(/-(客户实收|政策补贴应收)$/);
  const baseMethod = suffixMatch ? rawMethod.slice(0, -suffixMatch[0].length) : rawMethod;
  const normalizedMethod = normalizeExportPaymentMethod({ payment_method: baseMethod }, paymentMethodMap);
  const resolvedMethod = resolveExportPaymentHeader(normalizedMethod);
  const displayMethod = resolvedMethod === '其他收款方式2' && normalizedMethod !== '其他收款方式2'
    ? normalizedMethod
    : resolvedMethod;
  return displayMethod + (suffixMatch ? suffixMatch[0] : '');
}

function getExportPaymentAmount(payment) {
  return Number(payment?.amount ?? payment?.payment_amount ?? payment?.paymentAmount ?? 0);
}

function exportPaymentDetails(payments, paymentMethodMap = {}) {
  return (payments || [])
    .map(payment => ({
      method: getExportPaymentDetailMethod(payment, paymentMethodMap),
      amount: getExportPaymentAmount(payment)
    }))
    .filter(item => item.method || item.amount !== 0)
    .map(item => `${item.method || '未命名收款'}:${item.amount}`)
    .join('；');
}

function isExportMainProduct(item, allowUnknown = false) {
  const product = item?.Product || item?.product || {};
  const category = String(product.category || product.categoryName || item.category || item.categoryName || '').toLowerCase();
  const accessoryType = String(
    product.accessory_type || product.accessoryType || item.accessory_type || item.accessoryType || ''
  ).toLowerCase();
  const nameAndConfig = [
    product.name || product.productName,
    product.config || product.configuration,
    item.product_name || item.productName
  ].map(value => String(value || '').toLowerCase()).join(' ');
  if (accessoryType || EXPORT_ACCESSORY_KEYWORDS.some(keyword => category.includes(keyword))) return false;
  if (EXPORT_MAIN_PRODUCT_KEYWORDS.some(keyword => category.includes(keyword))) return true;
  if (EXPORT_ACCESSORY_KEYWORDS.some(keyword => nameAndConfig.includes(keyword))) return false;
  if (EXPORT_MAIN_PRODUCT_KEYWORDS.some(keyword => nameAndConfig.includes(keyword))) return true;
  return Number(item.use_gov_subsidy || 0) === 1 || allowUnknown;
}

function allocateExportAmount(total, entries) {
  const amount = money(total || 0);
  const result = new Map();
  if (!entries.length) return result;
  const baseTotal = entries.reduce((sum, entry) => sum + Math.max(0, Number(entry.subtotal || 0)), 0);
  if (baseTotal <= 0) {
    result.set(entries[0].index, amount);
    entries.slice(1).forEach(entry => result.set(entry.index, 0));
    return result;
  }
  let allocated = 0;
  entries.forEach((entry, position) => {
    const allocatedAmount = position === entries.length - 1
      ? money(amount - allocated)
      : money(amount * Math.max(0, Number(entry.subtotal || 0)) / baseTotal);
    result.set(entry.index, allocatedAmount);
    allocated += allocatedAmount;
  });
  return result;
}

function exportSupplementItemName(item) {
  const explicitName = String(item?.item_name ?? item?.itemName ?? item?.name ?? '').trim();
  if (explicitName) return explicitName;
  if (String(item?.source || '').trim() === 'freight_cost') return '运费成本';
  return '';
}

function exportSupplementAmountValue(item) {
  return Number(item?.amount ?? item?.supplement_amount ?? item?.supplementAmount ?? 0);
}

function exportSupplementAmountType(item) {
  return item?.amount_type ?? item?.amountType ?? item?.direction ?? 'increase';
}

function normalizeExportSupplements(value) {
  const source = parseJsonValue(value, []);
  if (!Array.isArray(source)) return [];
  return source
    .filter(item => item && typeof item === 'object')
    .map(item => ({
      ...item,
      item_name: exportSupplementItemName(item),
      amount: exportSupplementAmountValue(item),
      amount_type: exportSupplementAmountType(item),
      content: item.content ?? item.remark ?? '',
      coupon_code: item.coupon_code ?? item.couponCode ?? ''
    }));
}

function getExportSupplements(data = {}) {
  const supplements = normalizeExportSupplements(
    data.supplements ?? data.Supplements ?? data.OrderSupplements ?? data.supplementDetails ?? data.supplement_details
  );
  if (supplements.length) return supplements;

  const snapshot = data.grossProfitSnapshot || data.gross_profit_snapshot || {};
  return normalizeExportSupplements(snapshot.supplement_details ?? snapshot.supplementDetails);
}

function exportSupplementText(supplements, predicate = () => true) {
  return normalizeExportSupplements(supplements)
    .filter(item => predicate(item))
    .map(item => {
      const amount = exportSupplementAmountValue(item);
      const content = String(item.content || '').trim();
      return `${exportSupplementItemName(item)}${amount ? `:${amount}` : ''}${content ? `(${content})` : ''}`;
    })
    .filter(Boolean)
    .join('；');
}

function exportSupplementDetails(supplements) {
  return normalizeExportSupplements(supplements)
    .map(item => {
      const itemName = exportSupplementItemName(item);
      if (!itemName) return '';
      const amount = exportSupplementAmountValue(item);
      const direction = exportSupplementAmountType(item) === 'decrease' ? '减少' : '增加';
      const content = String(item.content || '').trim();
      const couponCode = String(item.coupon_code || '').trim();
      const sourceNo = String(item.sourceNo ?? item.source_no ?? '').trim();
      const platformName = String(item.platformName ?? item.platform_name ?? '').trim();
      const sourceText = [sourceNo ? `来源单号:${sourceNo}` : '', platformName ? `平台:${platformName}` : ''];
      const details = [direction, ...sourceText, content, couponCode ? `券码:${couponCode}` : '']
        .filter(Boolean)
        .join('，');
      return `${itemName}${amount ? `:${amount}` : ''}${details ? `(${details})` : ''}`;
    })
    .filter(Boolean)
    .join('；');
}

function exportSupplementAmount(supplements, predicate) {
  return normalizeExportSupplements(supplements)
    .filter(item => predicate(item))
    .reduce((total, item) => total + exportSupplementAmountValue(item) * (exportSupplementAmountType(item) === 'decrease' ? -1 : 1), 0);
}

function getSupplementNetAmount(supplements = []) {
  return money(normalizeExportSupplements(supplements).reduce((total, item) => {
    const amount = exportSupplementAmountValue(item);
    return total + amount * (exportSupplementAmountType(item) === 'decrease' ? -1 : 1);
  }, 0));
}

function getExportFreightCost(item, supplements = []) {
  const storedAmount = Number(firstNonEmpty(item, ['freight_cost', 'freightCost', 'purchaseFreight'], 0));
  if (Number.isFinite(storedAmount) && storedAmount > 0) return storedAmount;
  const itemId = String(item?.item_id ?? item?.itemId ?? '').trim();
  const productId = String(item?.product_id ?? item?.productId ?? '').trim();
  const snCode = String(item?.sn_code ?? item?.snCode ?? '').trim();
  return normalizeExportSupplements(supplements)
    .filter(detail => String(detail.source || '').trim() === 'freight_cost')
    .filter(detail => {
      const detailItemId = String(detail.itemId ?? detail.item_id ?? '').trim();
      const detailProductId = String(detail.productId ?? detail.product_id ?? '').trim();
      const detailSnCode = String(detail.snCode ?? detail.sn_code ?? '').trim();
      return (itemId && detailItemId === itemId)
        || (productId && detailProductId === productId)
        || (snCode && detailSnCode === snCode);
    })
    .reduce((total, detail) => total + Math.abs(exportSupplementAmountValue(detail)), 0);
}

function isEducationSupplement(item) {
  return /教育|教补/.test(exportSupplementItemName(item));
}

function isFreightSupplement(item) {
  return require('../finance/freightService').isFreightSupplement(exportSupplementItemName(item));
}

function resolveExportManufacturerCode(item, manufacturerCodeById = new Map()) {
  const productId = String(item?.product_id || '').trim();
  const product = item?.Product || item?.product || {};
  const candidates = [
    item?.manufacturer_code,
    item?.manufacturerCode,
    item?.pn_code,
    item?.pnCode,
    product?.manufacturer_code,
    product?.manufacturerCode,
    item?.OrderItem?.manufacturer_code,
    item?.OrderItem?.manufacturerCode,
    item?.OrderItem?.pn_code,
    item?.OrderItem?.pnCode,
    item?.OrderItem?.Product?.manufacturer_code,
    item?.OrderItem?.Product?.manufacturerCode,
    productId ? manufacturerCodeById.get(productId) : ''
  ];
  return candidates.map(value => String(value || '').trim()).find(Boolean) || '';
}

function exportAuxiliaryParticipants(value, primaryName) {
  const participants = [];
  const seen = new Set();
  const addParticipant = (item, fallbackName = '') => {
    const source = item && typeof item === 'object' ? item : {};
    const name = String(
      source.name || source.staffName || source.staff_name || source.selected || fallbackName || ''
    ).trim();
    if (!name) return;
    const staffId = source.staffId ?? source.staff_id ?? source.id ?? '';
    const key = staffId === '' || staffId === null || staffId === undefined
      ? `name:${name}`
      : `id:${String(staffId)}`;
    if (seen.has(key)) return;
    seen.add(key);
    participants.push(name);
  };

  addParticipant(null, primaryName);
  parseExportJson(value, [])
    .filter(item => item && typeof item === 'object')
    .forEach(item => addParticipant(item));
  return participants;
}

function exportAuxiliaryNames(value, primaryName) {
  return exportAuxiliaryParticipants(value, primaryName).join('/');
}

function exportAuxiliaryAmounts(value, primaryName, totalAmount) {
  const auxiliaryItems = parseExportJson(value, [])
    .filter(item => item && typeof item === 'object');
  if (!auxiliaryItems.length) return 0;

  const participants = exportAuxiliaryParticipants(auxiliaryItems, primaryName);
  if (!participants.length) return 0;

  const getAmount = item => {
    const source = item?.amount_distribution && typeof item.amount_distribution === 'object'
      ? { ...item, ...item.amount_distribution }
      : item || {};
    const method = String(firstNonEmpty(source, [
      'allocationType', 'allocation_type', 'distributionType', 'distribution_type',
      'splitType', 'split_type', 'method', 'type', 'ratio'
    ], '')).trim().toLowerCase();
    if (['ratio', 'percentage', 'percent', 'proportion', '比例', '比例分配'].includes(method)) return null;

    const amountKeys = [
      'amount', 'allocatedAmount', 'allocated_amount', 'allocationAmount', 'allocation_amount',
      'salesAmount', 'sales_amount', 'performanceAmount', 'performance_amount',
      'splitAmount', 'split_amount', 'profitAmount', 'profit_amount'
    ];
    const key = amountKeys.find(candidate => Object.prototype.hasOwnProperty.call(source, candidate));
    if (!key) return null;
    const amount = Number(source[key]);
    return Number.isFinite(amount) ? money(amount) : 0;
  };

  const amountByName = new Map();
  let hasAmountDetail = false;
  auxiliaryItems.forEach(item => {
    const name = String(item.name || item.staffName || item.staff_name || item.selected || '').trim();
    if (!name) return;
    const amount = getAmount(item);
    if (amount === null) return;
    hasAmountDetail = true;
    amountByName.set(name, amount);
  });
  if (!hasAmountDetail) return 0;

  const detail = participants
    .filter(name => amountByName.has(name) && amountByName.get(name) > 0)
    .map(name => `${name}:${amountByName.get(name)}`)
    .join('；');
  return detail || 0;
}

function getOrderExportArchiveStatus(status) {
  const normalizedStatus = String(status || '').trim();
  if (normalizedStatus==='待采购确认') return normalizedStatus;
  if (isArchiveStatus(normalizedStatus)) return '已归档';
  if (['voided', '作废', '已作废'].includes(normalizedStatus)) return '已作废';
  if (['cancelled', 'canceled', '已取消'].includes(normalizedStatus)) return '已取消';
  if (['return_pending', '已发起退单申请', '退单审批中'].includes(normalizedStatus)) return '退单审批中';
  if (['return_inbound', '退库处理中', '退货入库中'].includes(normalizedStatus)) return '退货入库中';
  if (['returned', '退单', '已退单'].includes(normalizedStatus)) return '已退单';
  return '';
}

function normalizeSalesReturnReason(value) {
  return String(value === undefined || value === null ? '' : value).trim();
}

function getOrderExportInvoiceAmount(invoiceStatus, invoiceAmount) {
  return String(invoiceStatus || '').trim() === '不开票'
    ? 0
    : Number(invoiceAmount || 0);
}

function exportReturnText(returns) {
  return (returns || [])
    .flatMap(item => (item.items || []).map(detail => {
      const quantity = Number(detail.quantity || 0);
      return `${detail.product_name || ''}${quantity ? ` x${quantity}` : ''}${detail.sn_code ? `(${detail.sn_code})` : ''}`;
    }))
    .filter(Boolean)
    .join('；');
}

function exportProductCategory(product, categoryById) {
  return categoryById.get(String(product?.category_id || ''))?.path ||
    product?.category_path_legacy || product?.category || '';
}

function buildOrderExportRows(orders, paymentMethodMap = {}, categoryById = new Map()) {
  return orders.flatMap(order => {
    const data = order.toJSON();
    const itemsSource = getExportArray(data, ['OrderItems', 'orderItems', 'items', 'goods']);
    const items = itemsSource.length ? itemsSource : [{}];
    const payments = getExportArray(data, ['OrderPayments', 'orderPayments', 'payments', 'paymentMethods']);
    const supplements = getExportSupplements(data);
    const auxiliary = data.auxiliary_sales_list ?? data.auxiliarySalesList ?? [];
    const totalAmount = Number(firstNonEmpty(data, ['total_amount', 'totalAmount'], 0));
    const discountAmount = Number(firstNonEmpty(data, ['discount_amount', 'discountAmount', 'discount'], 0));
    const nationalSubsidy = Number(firstNonEmpty(data, ['national_subsidy', 'nationalSubsidy'], 0));
    const educationSubsidy = Number(firstNonEmpty(data, ['education_subsidy', 'educationSubsidy'], 0));
    const depositDeduction = Number(firstNonEmpty(data, ['deposit_deduction_total', 'depositDeductionTotal'], 0));
    const payableAmount = Math.max(0, totalAmount - discountAmount - nationalSubsidy - educationSubsidy - depositDeduction);
    const itemEntries = items.map((item, index) => ({
      index,
      subtotal: Number(firstNonEmpty(item, ['subtotal', 'subTotal', 'itemSubtotal'], 0))
    }));
    const mainItemEntries = itemEntries.filter(entry => isExportMainProduct(items[entry.index], items.length === 1));
    const nationalSubsidyAmounts = allocateExportAmount(nationalSubsidy, mainItemEntries);
    const paymentTotals = Object.fromEntries(
      ORDER_EXPORT_PAYMENT_HEADERS.map(header => [header, exportPaymentAmount(payments, header, paymentMethodMap)])
    );
    const depositDeductionTotal = Number(depositDeduction || paymentTotals['定金抵扣'] || 0);
    paymentTotals['定金抵扣'] = depositDeductionTotal;
    const paymentAmountsByItem = Object.fromEntries(
      ORDER_EXPORT_PAYMENT_HEADERS.map(header => [header, allocateExportAmount(paymentTotals[header], itemEntries)])
    );
    const supplementEducation = exportSupplementAmount(supplements, isEducationSupplement);
    const supplementFreight = exportSupplementAmount(supplements, isFreightSupplement);
    const supplementDetails = exportSupplementDetails(supplements);
    const paymentDetails = exportPaymentDetails(payments, paymentMethodMap);
    const orderNo = firstNonEmpty(data, ['order_no', 'orderNo'], '');
    const createUser = firstNonEmpty(data, ['create_user', 'createUser'], '');
    const submitUser = firstNonEmpty(data, ['submit_user', 'submitUser'], '') || createUser;
    const orderStatus = firstNonEmpty(data, ['order_status', 'orderStatus', 'status'], '');
    const createTime = firstNonEmpty(data, ['create_time', 'createTime'], '');
    const updateTime = firstNonEmpty(data, ['update_time', 'updateTime'], '');
    const storeId = firstNonEmpty(data, ['store_id', 'storeId'], '');
    const storeName = getExportStoreName(data);
    const customerSource = getExportCustomerSource(data);
    const customerSourceDetail = getExportCustomerSourceDetail(data);
    const customerName = firstNonEmpty(data, ['customer_name', 'customerName', 'contactName'], '');
    const customerPhone = firstNonEmpty(data, ['customer_phone', 'customerPhone', 'contactMethod'], '');

    return items.map((item, itemIndex) => {
      const product = item?.Product || item?.product || {};
      const subtotal = Number(firstNonEmpty(item, ['subtotal', 'subTotal', 'itemSubtotal'], 0));
      const manufacturerCode = resolveExportManufacturerCode(item);
      const isMainProduct = isExportMainProduct(item, items.length === 1);
      const rowPaymentAmounts = Object.fromEntries(
        ORDER_EXPORT_PAYMENT_HEADERS.map(header => [header, paymentAmountsByItem[header].get(itemIndex) || 0])
      );
      const rowPaymentTotal = ORDER_EXPORT_PAYMENT_HEADERS.reduce((sum, header) => sum + Number(rowPaymentAmounts[header] || 0), 0);
      return {
        订单编号: orderNo,
        下单时间: createTime,
        提交人: submitUser,
        门店名称: storeName,
        门店ID: storeId,
        一级来源: customerSource,
        二级来源: customerSourceDetail,
        会员称呼: customerName,
        会员联系方式: customerPhone,
        订单总计: totalAmount,
        优惠金额: discountAmount,
        国补: isMainProduct ? (nationalSubsidyAmounts.get(itemIndex) || 0) : '',
        教育补贴: educationSubsidy,
        应收金额: payableAmount,
        收款金额汇总: rowPaymentTotal,
        ...rowPaymentAmounts,
        收款明细: paymentDetails,
        归档状态: getOrderExportArchiveStatus(orderStatus),
        开票状态: firstNonEmpty(data, ['invoice_status', 'invoiceStatus'], ''),
        开票信息: firstNonEmpty(data, ['invoice_info', 'invoiceInfo'], ''),
        开票金额: getOrderExportInvoiceAmount(
          firstNonEmpty(data, ['invoice_status', 'invoiceStatus'], ''),
          firstNonEmpty(data, ['invoice_amount', 'invoiceAmount'], 0)
        ),
        国补状态: isMainProduct ? firstNonEmpty(data, ['subsidy_status', 'subsidyStatus'], '') : '',
        国补人: isMainProduct ? firstNonEmpty(data, ['subsidy_person', 'subsidyPerson'], '') : '',
        国补人ID: isMainProduct ? firstNonEmpty(data, ['subsidy_id', 'subsidyId'], '') : '',
        商品名称: firstNonEmpty(item, ['product_name', 'productName', 'name'], '') || firstNonEmpty(product, ['name', 'product_name', 'productName'], ''),
        商品分类: exportProductCategory(product, categoryById),
        商品编码: manufacturerCode,
        SN码: firstNonEmpty(item, ['sn_code', 'snCode', 'serialNo'], ''),
        IMEI1: firstNonEmpty(item, ['imei1', 'imei_1'], ''),
        IMEI2: firstNonEmpty(item, ['imei2', 'imei_2'], ''),
        数量: Number(firstNonEmpty(item, ['quantity', 'qty'], 0)),
        单价: Number(firstNonEmpty(item, ['sale_price', 'salePrice', 'price'], 0)),
        小计: subtotal,
        商品采购运费: getExportFreightCost(item, supplements),
        商品应收金额: subtotal,
        商品收款金额: subtotal,
        辅助销售人比例分配: exportAuxiliaryNames(auxiliary, createUser || submitUser),
        辅助销售人金额分配: exportAuxiliaryAmounts(
          auxiliary,
          createUser || submitUser,
          totalAmount
        ),
        补录教育优惠: supplementEducation,
        商品提货运费: supplementFreight,
        追加商品: exportSupplementText(supplements, item => item.amount_type !== 'decrease'),
        退货商品: exportReturnText(data.salesReturns),
        预留字段1: '',
        补录信息: supplementDetails,
        备注: firstNonEmpty(data, ['remark', 'orderRemark'], ''),
        创建日期: createTime,
        订单状态: orderStatus,
        '归档/作废时间': isArchiveStatus(orderStatus) || isCancelStatus(orderStatus) ? updateTime : '',
        操作人: firstNonEmpty(data, ['approve_user', 'approveUser', 'submit_user', 'submitUser', 'create_user', 'createUser'], '')
      };
    });
  });
}

function buildDepositExportRows(deposits, paymentMethodMap = {}) {
  return deposits.map(deposit => {
    const data = deposit.toJSON ? deposit.toJSON() : deposit;
    const amount = Number(data.amount || 0);
    const paymentAmounts = Object.fromEntries(
      ORDER_EXPORT_PAYMENT_HEADERS.map(header => [
        header,
        exportPaymentAmount([
          { payment_method: data.payment_method, amount }
        ], header, paymentMethodMap)
      ])
    );
    return {
      订单编号: data.deposit_no || data.deposit_id || '',
      下单时间: data.create_time || '',
      提交人: data.create_user || '',
      门店名称: data.Store?.name || '',
      门店ID: data.store_id || '',
      一级来源: data.customer_source || '',
      二级来源: '',
      会员称呼: data.customer_name || '',
      会员联系方式: data.customer_phone || '',
      订单总计: amount,
      优惠金额: 0,
      国补: '',
      教育补贴: '',
      应收金额: amount,
      收款金额汇总: amount,
      ...paymentAmounts,
      收款明细: exportPaymentDetails([{ payment_method: data.payment_method, amount }], paymentMethodMap),
      归档状态: data.status || '',
      开票状态: '',
      开票信息: '',
      开票金额: '',
      国补状态: '',
      国补人: '',
      国补人ID: '',
      商品名称: '',
      商品分类: '',
      商品编码: '',
      SN码: '',
      IMEI1: '',
      IMEI2: '',
      数量: '',
      单价: '',
      小计: '',
      商品应收金额: '',
      商品收款金额: '',
      辅助销售人比例分配: '',
      辅助销售人金额分配: '',
      补录教育优惠: '',
      商品提货运费: '',
      追加商品: '',
      退货商品: '',
      预留字段1: '定金收款',
      补录信息: '',
      备注: data.remark || '',
      创建日期: data.create_time || '',
      订单状态: '定金收款',
      '归档/作废时间': data.status === 'refunded' ? (data.update_time || '') : '',
      操作人: data.create_user || ''
    };
  });
}

function firstNonZeroExportNumber(...values) {
  const numbers = values.map(value => Number(value));
  const nonZero = numbers.find(value => Number.isFinite(value) && Math.abs(value) > 0);
  if (nonZero !== undefined) return nonZero;
  return numbers.find(value => Number.isFinite(value)) || 0;
}

function deriveReturnSettlementAmounts(data, item, returnOrderById = new Map()) {
  const orderId = String(data.order_id || '').trim();
  const order = returnOrderById.get(orderId);
  if (!order) return {};
  const orderItems = Array.isArray(order.OrderItems) ? order.OrderItems : [];
  const itemId = String(item.order_item_id || '').trim();
  const sourceItem = orderItems.find(row => String(row.item_id || '').trim() === itemId)
    || orderItems.find(row => String(row.product_id || '').trim() === String(item.product_id || '').trim());
  if (!sourceItem) return {};

  const quantity = Math.abs(Number(item.quantity || 0));
  const sourceGross = money(Math.abs(Number(sourceItem.sale_price || 0)) * quantity);
  const orderGross = money(orderItems.reduce(
    (sum, row) => sum + Math.abs(Number(row.sale_price || 0)) * Math.abs(Number(row.quantity || 0)),
    0
  ));
  if (sourceGross <= 0 || orderGross <= 0) return {};

  const orderReceivable = Math.max(0, money(Number(order.total_amount || 0) - Number(order.discount_amount || 0)));
  const userReceivable = -money(orderReceivable * sourceGross / orderGross);
  const isGovSubsidyItem = Number(sourceItem.use_gov_subsidy || 0) === 1;
  const isEducationSubsidyItem = Number(sourceItem.use_edu_subsidy || 0) === 1;
  const eligibleGross = money(orderItems
    .filter(row => Number(row.use_gov_subsidy || 0) === 1)
    .reduce((sum, row) => sum + Math.abs(Number(row.sale_price || 0)) * Math.abs(Number(row.quantity || 0)), 0));
  const educationEligibleGross = money(orderItems
    .filter(row => Number(row.use_edu_subsidy || 0) === 1)
    .reduce((sum, row) => sum + Math.abs(Number(row.sale_price || 0)) * Math.abs(Number(row.quantity || 0)), 0));
  const policySubsidy = isGovSubsidyItem && eligibleGross > 0
    ? -money(Number(order.national_subsidy || 0) * sourceGross / eligibleGross)
    : 0;
  const educationSubsidy = isEducationSubsidyItem && educationEligibleGross > 0
    ? -money(Number(order.education_subsidy || 0) * sourceGross / educationEligibleGross)
    : 0;
  const customerReceived = -Math.min(
    Math.max(0, Number(order.actual_payment || 0)),
    Math.max(0, Math.abs(userReceivable) - Math.abs(policySubsidy) - Math.abs(educationSubsidy))
  );
  return { userReceivable, customerReceived, policySubsidy, educationSubsidy };
}

function buildSalesReturnSettlementExportRows(settlements, options = {}) {
  const manufacturerCodeById = options.manufacturerCodeById instanceof Map
    ? options.manufacturerCodeById
    : new Map();
  const returnOrderById = options.returnOrderById instanceof Map ? options.returnOrderById : new Map();
  return (settlements || []).flatMap(settlement => {
    const data = settlement.toJSON ? settlement.toJSON() : settlement;
    const snapshot = typeof data.snapshot_json === 'string' ? parseExportJson(data.snapshot_json,{}) : data.snapshot_json;
    const mode = snapshot?.returnMode;
    const sourceOrder = returnOrderById.get(String(data.order_id || '')) || {};
    const sourceSubmitter = sourceOrder.submit_user || sourceOrder.create_user || '';
    const items = Array.isArray(data.items) && data.items.length ? data.items : [{}];
    return items.map((item, lineIndex) => {
      const derivedAmounts = deriveReturnSettlementAmounts(data, item, returnOrderById);
      const userReceivable = mode ? Number(item.user_receivable_amount ?? data.user_receivable_amount) : firstNonZeroExportNumber(
        item.user_receivable_amount,
        data.user_receivable_amount,
        derivedAmounts.userReceivable
      );
      const customerReceived = mode ? Number(item.customer_received_amount ?? data.customer_received_amount) : firstNonZeroExportNumber(
        item.customer_received_amount,
        data.customer_received_amount,
        derivedAmounts.customerReceived
      );
      const policySubsidy = firstNonZeroExportNumber(
        item.policy_subsidy_receivable_amount,
        data.policy_subsidy_receivable_amount,
        derivedAmounts.policySubsidy
      );
      const educationSubsidy = firstNonZeroExportNumber(
        item.education_subsidy_amount,
        data.education_subsidy_amount,
        derivedAmounts.educationSubsidy
      );
      const row = Object.fromEntries(ORDER_EXPORT_HEADERS.map(header => [header, '']));
      const quantity = Number(item.quantity || 0);
      const negativeQuantity = -Math.abs(quantity);
      // 退单导出按会计方向展示：数量和总价为负，单价保留正数。
      const unitPrice = negativeQuantity ? Math.abs(userReceivable) / Math.abs(negativeQuantity) : 0;
      Object.assign(row, {
        订单编号: data.return_no || data.settlement_no || '',
        下单时间: data.create_time || '',
        提交人: sourceSubmitter,
        门店ID: data.store_id || '',
        会员称呼: '',
        订单总计: userReceivable,
        优惠金额: 0,
        国补: policySubsidy,
        教育补贴: educationSubsidy,
        应收金额: userReceivable,
        收款金额汇总: customerReceived,
        其他收款方式2: customerReceived,
        归档状态: '已退单',
        开票状态: require('./invoiceEvidence').label(data.red_invoice_status),
        开票金额: data.red_invoice_status === 'not_required' ? 0 :
          lineIndex === 0 && ['partial','completed'].includes(data.red_invoice_status) &&
          data.redInvoice?.status===data.red_invoice_status && data.redInvoice.invoice_no && data.redInvoice.amount!=null
            ? -Math.abs(Number(data.redInvoice.amount)) : '',
        商品名称: mode === 'refund_only' ? '仅退款' : item.product_name || '销售退单负向结算',
        商品分类: options.categoryByProductId?.get(String(item.product_id ||
          (sourceOrder.OrderItems || []).find(source => String(source.item_id) === String(item.order_item_id))?.product_id || '')) || '',
        商品编码: resolveExportManufacturerCode(item, manufacturerCodeById),
        数量: negativeQuantity,
        单价: unitPrice,
        小计: userReceivable,
        商品应收金额: userReceivable,
        商品收款金额: customerReceived,
        补录教育优惠: educationSubsidy,
        退货商品: mode === 'refund_only' ? '' : `${item.product_name || '销售退货'}${quantity ? ` x-${Math.abs(quantity)}` : ''}`,
        备注: `销售退货单 ${data.return_no || ''}，原销售订单 ${data.order_no || ''}`,
        创建日期: data.create_time || '',
        订单状态: '销售退单负向结算',
        操作人: sourceSubmitter
      });
      return row;
    });
  });
}

async function exportOrders(ctx) {
  const user = ctx.state.user;
  if (!canExportSalesOrders(user)) {
    ctx.throw(403, '仅经销商级账号或店长支持导出订单');
  }

  const {
    storeId, startDate, endDate, customerPhone, customerName, orderNo,
    status, createUser, submitUser, productName, productCode, pnCode, snCode
  } = ctx.query;
  const where = { is_deleted: 0 };
  const storeInclude = { model: Store };
  const orderStoreIds = await resolveSalesOrderStoreIds(user);
  const hasGlobalStoreScope = orderStoreIds.includes('*');
  if (storeId) {
    if (!hasGlobalStoreScope && !orderStoreIds.map(String).includes(String(storeId))) {
      ctx.throw(403, '无权导出该门店订单');
    }
  }
  const { excludeVirtualReportStores } = require('../../utils/reportStoreScope');
  const reportStoreIds = await excludeVirtualReportStores(storeId ? [String(storeId)] : orderStoreIds);
  where.store_id = { [Op.in]: reportStoreIds };
  if (!isDealerTraceAccount(user) && !isStoreManagerAccount(getUserRoles(user))) {
    const visibility = buildSalesOrderVisibilityCondition(user);
    if (visibility) where[Op.and] = [visibility];
  }
  if (startDate || endDate) {
    const dateRange = buildChinaDateRange(startDate, endDate);
    if (dateRange) where.create_time = dateRange;
  }
  if (customerPhone) where.customer_phone = { [Op.like]: `%${customerPhone}%` };
  if (customerName) where.customer_name = { [Op.like]: `%${customerName}%` };
  if (orderNo) where.order_no = { [Op.like]: `%${orderNo}%` };
  if (status) where.order_status = status;
  if (createUser) where.create_user = { [Op.like]: `%${createUser}%` };
  if (submitUser) {
    where[Op.or] = [
      { submit_user: { [Op.like]: `%${submitUser}%` } },
      {
        [Op.and]: [
          { [Op.or]: [{ submit_user: { [Op.is]: null } }, { submit_user: '' }] },
          { create_user: { [Op.like]: `%${submitUser}%` } }
        ]
      }
    ];
  }

  const itemWhere = {};
  if (productName) itemWhere.product_name = { [Op.like]: `%${productName}%` };
  if (pnCode) itemWhere.pn_code = { [Op.like]: `%${pnCode}%` };
  if (snCode) itemWhere.sn_code = { [Op.like]: `%${snCode}%` };
  const itemInclude = { model: OrderItem };
  if (Object.keys(itemWhere).length > 0) {
    itemInclude.where = itemWhere;
    itemInclude.required = true;
  }
  const productInclude = {
    model: Product,
    attributes: ['product_id', 'product_code', 'manufacturer_code', 'name', 'category', 'category_id', 'category_path_legacy', 'config', 'accessory_type'],
    ...(productCode ? { where: { product_code: { [Op.like]: `%${productCode}%` } }, required: true } : {})
  };

  const [orders, deposits, paymentMethods, returnSettlements] = await Promise.all([
    Order.findAll({
      where,
      include: [
        storeInclude,
        { ...itemInclude, include: [productInclude] },
        { model: OrderPayment },
        { model: OrderSupplement, as: 'supplements', where: { is_deleted: 0 }, required: false },
        {
          model: OrderGrossProfit,
          as: 'grossProfitSnapshot',
          attributes: ['supplement_details'],
          required: false
        },
        {
          model: SalesReturnRequest,
          as: 'salesReturns',
          required: false,
          include: [{ model: SalesReturnRequestItem, as: 'items', required: false }]
        }
      ],
      order: [['create_time', 'DESC'], ['order_id', 'DESC']]
    }),
    (!productName && !productCode && !pnCode && !snCode && (!status || status === 'deposit'))
      ? DepositOrder.findAll({
        where: buildCombinedDepositWhere({
          reportStoreIds,
          startDate,
          endDate,
          customerPhone,
          customerName,
          orderNo,
          status,
          createUser,
          submitUser
        }),
        include: [{ model: Store }],
        order: [['create_time', 'DESC'], ['deposit_id', 'DESC']]
      })
      : Promise.resolve([]),
    PaymentMethod.findAll({ attributes: ['code', 'name'] }),
    (!status || ['returned', '已退单', 'return_pending', '退库处理中'].includes(status))
      ? SalesReturnSettlement.findAll({
        where: {
          store_id: { [Op.in]: reportStoreIds },
          ...(startDate || endDate ? { create_time: buildChinaDateRange(startDate, endDate) } : {}),
          ...(orderNo ? {
            [Op.or]: [
              { return_no: { [Op.like]: `%${String(orderNo).trim()}%` } },
              { order_no: { [Op.like]: `%${String(orderNo).trim()}%` } }
            ]
          } : {})
        },
        include: [{ model: SalesReturnSettlementItem, as: 'items', required: false },
          { model: SalesReturnRedInvoice, as: 'redInvoice', required: false }],
        order: [['create_time', 'DESC'], ['settlement_id', 'DESC']]
      })
      : Promise.resolve([])
  ]);
  const returnProductIds = [...new Set(returnSettlements
    .flatMap(settlement => {
      const data = settlement.toJSON ? settlement.toJSON() : settlement;
      return Array.isArray(data.items) ? data.items.map(item => item.product_id) : [];
    })
    .map(value => String(value || '').trim())
    .filter(Boolean))];
  const returnOrderIds = [...new Set(returnSettlements
    .map(settlement => {
      const data = settlement.toJSON ? settlement.toJSON() : settlement;
      return String(data.order_id || '').trim();
    })
    .filter(Boolean))];
  const returnOrders = returnOrderIds.length
    ? await Order.findAll({
      where: { order_id: { [Op.in]: returnOrderIds } },
      attributes: ['order_id', 'submit_user', 'create_user', 'total_amount', 'discount_amount', 'national_subsidy', 'education_subsidy', 'actual_payment'],
      include: [{
        model: OrderItem,
        attributes: ['item_id', 'product_id', 'sale_price', 'quantity', 'use_gov_subsidy', 'use_edu_subsidy'],
        required: false
      }]
    })
    : [];
  const returnOrderById = new Map(returnOrders.map(order => {
    const data = order.toJSON ? order.toJSON() : order;
    return [String(data.order_id), data];
  }));
  for (const order of returnOrderById.values()) {
    for (const item of order.OrderItems || []) {
      if (item.product_id) returnProductIds.push(String(item.product_id));
    }
  }
  const returnProducts = returnProductIds.length
    ? await Product.findAll({
      where: { product_id: { [Op.in]: [...new Set(returnProductIds)] } },
      attributes: ['product_id', 'manufacturer_code', 'category_id', 'category_path_legacy', 'category'],
      raw: true
    })
    : [];
  const returnManufacturerCodeById = new Map(returnProducts.map(product => [String(product.product_id), product.manufacturer_code || '']));
  const categories = await require('../../models').ProductCategory.findAll({
    attributes: ['category_id', 'parent_id', 'name', 'level', 'sort_order', 'status'], raw: true
  });
  const { byId: categoryById } = require('../report/dashboardDataSource').buildFinanceCategoryIndex(
    categories.map(row => ({ categoryId: row.category_id, parentId: row.parent_id,
      name: row.name, level: row.level, sortOrder: row.sort_order, status: row.status }))
  );
  const categoryByProductId = new Map(returnProducts.map(product =>
    [String(product.product_id), exportProductCategory(product, categoryById)]));
  const paymentMethodMap = Object.fromEntries(paymentMethods.map(method => [method.code, method.name]));
  const rows = [
    ...buildOrderExportRows(orders, paymentMethodMap, categoryById),
    ...buildDepositExportRows(deposits, paymentMethodMap),
    ...buildSalesReturnSettlementExportRows(returnSettlements, {
      manufacturerCodeById: returnManufacturerCodeById,
      returnOrderById,
      categoryByProductId
    })
  ].sort((a, b) => new Date(b.下单时间 || 0).getTime() - new Date(a.下单时间 || 0).getTime());
  sendExcel(ctx, rows, ORDER_EXPORT_HEADERS, `销售订单导出_${getChinaDateString()}.xlsx`, '订单明细');
}

function parseJsonValue(value, fallback = null) {
  if (value === null || value === undefined || value === '') return fallback;
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch (_) { return fallback; }
}

function publicCloudFileUrl(fileId) {
  const parsed = parseCloudFileId(fileId);
  const config = getCloudStorageConfig();
  if (!parsed || parsed.cloudEnv !== config.envId || parsed.bucketName !== config.bucket) return '';
  return `https://${parsed.bucketName}.tcb.qcloud.la/${encodeURI(parsed.key)}`;
}

function normalizeSubsidyPhotos(value) {
  const source = parseJsonValue(value, []);
  if (!Array.isArray(source)) return [];
  return source.map((item, index) => {
    if (typeof item === 'string') {
      return { id: `legacy-${index}`, name: `国补照片${index + 1}`, url: item, storage: 'external' };
    }
    if (!item || typeof item !== 'object') return null;
    const url = String(item.url || item.path || '').trim();
    const displayUrl = String(item.display_url || item.displayUrl || '').trim() || publicCloudFileUrl(url);
    if (!url && !displayUrl && !item.storage_name && !item.storageName) return null;
    return {
      id: String(item.id || item.photoId || `legacy-${index}`),
      name: String(item.name || item.originalName || `国补照片${index + 1}`),
      url,
      displayUrl,
      storage: item.storage || (item.storage_name || item.storageName ? 'local' : 'external'),
      storageName: item.storage_name || item.storageName || '',
      mimeType: item.mime_type || item.mimeType || '',
      size: Number(item.size || 0) || 0,
      uploadTime: item.upload_time || item.uploadTime || null
    };
  }).filter(Boolean);
}

function userCanViewSubsidyPhotos(user) {
  return getUserRoles(user).some(role => ['boss', 'admin', 'finance', 'manager', 'store_manager', 'store_admin'].includes(role));
}

function subsidyPhotoStoreWhere(user) {
  const storeIds = Array.isArray(user?.accessibleStoreIds)
    ? user.accessibleStoreIds.filter(Boolean)
    : [];
  if (storeIds.includes('*')) return {};
  return storeIds.length ? { store_id: { [Op.in]: storeIds } } : { store_id: '__NO_ACCESS__' };
}

function buildSubsidyPhotoQuery(user, params = {}) {
  const where = {
    is_deleted: 0,
    [Op.and]: [literal('JSON_LENGTH(COALESCE(SUBSIDY_PHOTOS, JSON_ARRAY())) > 0')]
  };
  const roles = getUserRoles(user);
  const storeInclude = { model: Store, attributes: ['store_id', 'name'] };

  if (!roles.includes('boss')) {
    Object.assign(where, subsidyPhotoStoreWhere(user));
  }

  const { startDate, endDate, storeId, subsidyPerson, subsidyPhone, unionpayOrderNo } = params;
  const accessibleStoreIds = Array.isArray(user?.accessibleStoreIds)
    ? user.accessibleStoreIds.filter(Boolean).map(String)
    : [];
  const hasGlobalStoreScope = roles.includes('boss') || accessibleStoreIds.includes('*');

  if (storeId) {
    const requestedStoreId = String(storeId).trim();
    if (hasGlobalStoreScope || accessibleStoreIds.includes(requestedStoreId)) {
      where.store_id = requestedStoreId;
    } else {
      // 让显式传入未授权门店的请求返回空结果，避免通过查询参数扩大数据范围。
      where.store_id = '__NO_ACCESS__';
    }
  }
  const dateRange = buildChinaDateRange(startDate, endDate);
  if (dateRange) where.create_time = dateRange;
  if (subsidyPerson) where.subsidy_person = { [Op.like]: `%${String(subsidyPerson).trim()}%` };
  if (subsidyPhone) where.customer_phone = { [Op.like]: `%${String(subsidyPhone).trim()}%` };
  if (unionpayOrderNo) where.invoice_info = { [Op.like]: `%${String(unionpayOrderNo).trim()}%` };

  return { where, include: [storeInclude] };
}

function hasSubsidyPhotoFilter(params = {}) {
  return [params.startDate, params.endDate, params.storeId, params.subsidyPerson, params.subsidyPhone, params.unionpayOrderNo]
    .some(value => String(value || '').trim());
}

async function createSubsidyPhotosDownloadTicket(ctx) {
  if (!userCanViewSubsidyPhotos(ctx.state.user)) ctx.throw(403, '无权下载国补照片');
  if (!hasSubsidyPhotoFilter(ctx.query)) ctx.throw(400, '不支持全量下载，请选择查询条件');
  ctx.body = { code: 0, data: { ticket: issueDownloadTicket(ctx.headers.authorization?.replace('Bearer ', '')) } };
}

function subsidyPhotoResponse(order) {
  const data = order.toJSON ? order.toJSON() : order;
  const photos = normalizeSubsidyPhotos(data.subsidy_photos).map((photo, index) => ({
      ...photo,
      downloadName: subsidyPhotoDownloadName(data, photo, index),
      isLocal: photo.storage === 'local',
      accessUrl: photo.storage === 'local' && photo.id
        ? `/api/v1/sales/subsidy-photos/${data.order_id}/files/${encodeURIComponent(photo.id)}`
        : photo.url || photo.displayUrl
  }));
  return {
    orderId: data.order_id,
    orderNo: data.order_no,
    storeId: data.store_id,
    storeName: data.Store?.name || '',
    createTime: data.create_time,
    subsidyPerson: data.subsidy_person || '',
    subsidyPhone: data.customer_phone || '',
    unionpayOrderNo: data.invoice_info || '',
    photos
  };
}

async function listSubsidyPhotos(ctx) {
  if (!userCanViewSubsidyPhotos(ctx.state.user)) ctx.throw(403, '无权访问国补照片');
  const { page = 1, pageSize = 20 } = ctx.query;
  const { where, include } = buildSubsidyPhotoQuery(ctx.state.user, ctx.query);

  const currentPage = Math.max(Number(page) || 1, 1);
  const currentPageSize = Math.min(Math.max(Number(pageSize) || 20, 1), 100);
  const result = await Order.findAndCountAll({
    where,
    include,
    order: [['create_time', 'DESC'], ['order_id', 'DESC']],
    offset: (currentPage - 1) * currentPageSize,
    limit: currentPageSize,
    distinct: true
  });
  ctx.body = formatPaginatedResult(result.rows.map(subsidyPhotoResponse), {
    page: currentPage,
    pageSize: currentPageSize,
    count: result.count
  });
}

function validateSubsidyPhotoFiles(files = []) {
  if (!files.length) throw Object.assign(new Error('请至少上传一张国补照片'), { status: 400 });
  for (const file of files) {
    const extension = path.extname(file.originalname || '').toLowerCase();
    if (!SUBSIDY_PHOTO_ALLOWED_EXTENSIONS.has(extension) || !String(file.mimetype || '').startsWith('image/')) {
      throw Object.assign(new Error(`仅支持 JPG、PNG、WEBP 图片：${file.originalname || '未命名文件'}`), { status: 400 });
    }
    if (file.size > SUBSIDY_PHOTO_MAX_SIZE) {
      throw Object.assign(new Error(`单张照片不能超过10MB：${file.originalname || '未命名文件'}`), { status: 400 });
    }
  }
}

function safeSubsidyPhotoPath(storageName) {
  const filePath = path.resolve(SUBSIDY_PHOTO_UPLOAD_DIR, String(storageName || ''));
  return filePath.startsWith(`${SUBSIDY_PHOTO_UPLOAD_DIR}${path.sep}`) ? filePath : null;
}

async function getSubsidyPhotoOrder(orderId, user) {
  const { where, include } = buildSubsidyPhotoQuery(user);
  where.order_id = orderId;
  return Order.findOne({
    where,
    include
  });
}

async function replaceSubsidyPhotos(ctx) {
  if (!userCanViewSubsidyPhotos(ctx.state.user)) ctx.throw(403, '无权修改国补照片');
  const order = await getSubsidyPhotoOrder(ctx.params.orderId, ctx.state.user);
  if (!order) ctx.throw(404, '订单不存在或无权操作');
  const files = ctx.files || [];
  validateSubsidyPhotoFiles(files);

  await fs.promises.mkdir(SUBSIDY_PHOTO_UPLOAD_DIR, { recursive: true });
  const stored = [];
  try {
    for (let index = 0; index < files.length; index += 1) {
      const file = files[index];
      const photoId = generateUUID();
      const extension = path.extname(file.originalname || '').toLowerCase();
      const storageName = `${photoId}${extension}`;
      const filePath = safeSubsidyPhotoPath(storageName);
      await fs.promises.writeFile(filePath, file.buffer);
      stored.push({
        id: photoId,
        name: subsidyPhotoDownloadName(order, {
          name: path.basename(file.originalname || '国补照片'),
          mimeType: file.mimetype || ''
        }, index),
        storage: 'local',
        storage_name: storageName,
        mime_type: file.mimetype || 'application/octet-stream',
        size: file.size || 0,
        upload_time: new Date().toISOString()
      });
    }

    const previous = normalizeSubsidyPhotos(order.subsidy_photos);
    await sequelize.transaction(async transaction => {
      await order.update({ subsidy_photos: stored, update_time: new Date() }, { transaction });
      await recordBusinessAction({
        businessType: 'sales_order',
        businessId: order.order_id,
        businessNo: order.order_no,
        action: 'subsidy_photos_updated',
        user: ctx.state.user,
        detail: { previousCount: previous.length, currentCount: stored.length, mode: 'replace' },
        transaction
      });
    });

    await Promise.all(previous
      .filter(photo => photo.storage === 'local' && photo.storageName)
      .map(photo => {
        const filePath = safeSubsidyPhotoPath(photo.storageName);
        return filePath ? fs.promises.unlink(filePath).catch(() => {}) : Promise.resolve();
      }));
  } catch (error) {
    await Promise.all(stored.map(photo => {
      const filePath = safeSubsidyPhotoPath(photo.storage_name);
      return filePath ? fs.promises.unlink(filePath).catch(() => {}) : Promise.resolve();
    }));
    throw error;
  }

  ctx.body = { code: 0, message: '国补照片已更新', data: subsidyPhotoResponse(order) };
}

async function downloadSubsidyPhoto(ctx) {
  if (!userCanViewSubsidyPhotos(ctx.state.user)) ctx.throw(403, '无权下载国补照片');
  const order = await getSubsidyPhotoOrder(ctx.params.orderId, ctx.state.user);
  if (!order) ctx.throw(404, '订单不存在或无权访问');
  const photo = normalizeSubsidyPhotos(order.subsidy_photos).find(item => item.id === String(ctx.params.photoId));
  if (!photo || photo.storage !== 'local' || !photo.storageName) ctx.throw(404, '照片不存在');
  const filePath = safeSubsidyPhotoPath(photo.storageName);
  if (!filePath || !fs.existsSync(filePath)) ctx.throw(404, '照片文件不存在');
  await recordBusinessAction({
    businessType: 'sales_order',
    businessId: order.order_id,
    businessNo: order.order_no,
    action: 'subsidy_photo_downloaded',
    user: ctx.state.user,
    detail: { photoId: photo.id, photoName: photo.name }
  });
  ctx.type = photo.mimeType || 'application/octet-stream';
  ctx.attachment(subsidyPhotoDownloadName(order, photo, 0));
  ctx.body = fs.createReadStream(filePath);
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function zipFileName(name, index) {
  const fallback = `国补照片${index + 1}.jpg`;
  const segments = String(name || fallback)
    .split(/[\\/]+/)
    .map(segment => segment.trim())
    .filter(Boolean)
    .map(segment => segment.replace(/[<>:"|?*\x00-\x1f]/g, '_'));
  return segments.length ? segments.join('/') : fallback;
}

function inferSubsidyPhotoExtension(photo) {
  const mimeExtensions = {
    'image/jpeg': '.jpg',
    'image/png': '.png',
    'image/webp': '.webp'
  };
  const candidates = [photo?.name, photo?.storageName, photo?.url, photo?.displayUrl];
  for (const candidate of candidates) {
    const cleanValue = String(candidate || '').split(/[?#]/, 1)[0];
    const extension = path.extname(cleanValue).toLowerCase();
    if (SUBSIDY_PHOTO_ALLOWED_EXTENSIONS.has(extension)) {
      return extension === '.jpeg' ? '.jpg' : extension;
    }
  }
  return mimeExtensions[String(photo?.mimeType || '').toLowerCase()] || '.jpg';
}

function subsidyPhotoFileName(photo, index) {
  const extension = inferSubsidyPhotoExtension(photo);
  const name = zipFileName(photo?.name, index);
  const nameExtension = path.extname(name).toLowerCase();
  return SUBSIDY_PHOTO_ALLOWED_EXTENSIONS.has(nameExtension) ? name : `${name}${extension}`;
}

function safeSubsidyPhotoNamePart(value, fallback) {
  const sanitized = String(value || '')
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
  return sanitized || fallback;
}

function subsidyPhotoDownloadName(order, photo, index) {
  const data = order?.toJSON ? order.toJSON() : order || {};
  const originalName = subsidyPhotoFileName(photo, index).split('/').pop();
  const orderNo = safeSubsidyPhotoNamePart(data.order_no || data.order_id, '无订单号');
  const person = safeSubsidyPhotoNamePart(data.subsidy_person || data.customer_name, '未命名');
  const prefix = `${orderNo}_${person}_`;
  return originalName.startsWith(prefix) ? originalName : `${prefix}${originalName}`;
}

function subsidyPhotoFolderName(order) {
  const data = order?.toJSON ? order.toJSON() : order || {};
  const createTime = data.create_time ? new Date(data.create_time) : new Date();
  const date = Number.isNaN(createTime.getTime()) ? new Date() : createTime;
  const dateParts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(date).reduce((result, item) => {
    result[item.type] = item.value;
    return result;
  }, {});
  const dateText = `${dateParts.year || '0000'}${dateParts.day || '00'}${dateParts.month || '00'}`;
  const person = String(data.subsidy_person || '').trim() || '未命名';
  const phone = String(data.customer_phone || '').trim() || '无手机号';
  return `${dateText}${person}${phone}`;
}

function createSubsidyPhotoZip(entries) {
  const output = new PassThrough();
  (async () => {
    const centralDirectory = [];
    let offset = 0;
    const usedNames = new Map();

    try {
      for (let index = 0; index < entries.length; index += 1) {
        const entry = entries[index];
        const originalName = zipFileName(entry.name, index);
        const duplicateCount = usedNames.get(originalName) || 0;
        const extension = path.extname(originalName);
        const stem = extension ? originalName.slice(0, -extension.length) : originalName;
        const fileName = duplicateCount ? `${stem}_${duplicateCount + 1}${extension}` : originalName;
        const nameBuffer = Buffer.from(fileName, 'utf8');
        let data;
        try {
          data = await entry.load();
          if (!data || !data.length) throw new Error('照片内容为空');
          if (!Buffer.isBuffer(data)) data = Buffer.from(data);
        } catch (error) {
          console.warn('[SubsidyPhotoZip] 跳过无法读取的照片', {
            id: entry.id || '',
            name: entry.name || fileName,
            message: error?.message || String(error)
          });
          continue;
        }
        usedNames.set(originalName, duplicateCount + 1);
        const checksum = crc32(data);
        const header = Buffer.alloc(30);
        header.writeUInt32LE(0x04034b50, 0);
        header.writeUInt16LE(20, 4);
        header.writeUInt16LE(0x0800, 6);
        header.writeUInt16LE(0, 8);
        header.writeUInt16LE(0, 10);
        header.writeUInt16LE(0, 12);
        header.writeUInt32LE(checksum, 14);
        header.writeUInt32LE(data.length, 18);
        header.writeUInt32LE(data.length, 22);
        header.writeUInt16LE(nameBuffer.length, 26);
        header.writeUInt16LE(0, 28);
        output.write(Buffer.concat([header, nameBuffer, data]));

        centralDirectory.push({ nameBuffer, checksum, size: data.length, offset });
        offset += header.length + nameBuffer.length + data.length;
      }

      const centralOffset = offset;
      for (const entry of centralDirectory) {
        const header = Buffer.alloc(46);
        header.writeUInt32LE(0x02014b50, 0);
        header.writeUInt16LE(20, 4);
        header.writeUInt16LE(20, 6);
        header.writeUInt16LE(0x0800, 8);
        header.writeUInt16LE(0, 10);
        header.writeUInt16LE(0, 12);
        header.writeUInt16LE(0, 14);
        header.writeUInt32LE(entry.checksum, 16);
        header.writeUInt32LE(entry.size, 20);
        header.writeUInt32LE(entry.size, 24);
        header.writeUInt16LE(entry.nameBuffer.length, 28);
        header.writeUInt16LE(0, 30);
        header.writeUInt16LE(0, 32);
        header.writeUInt16LE(0, 34);
        header.writeUInt16LE(0, 36);
        header.writeUInt32LE(0, 38);
        header.writeUInt32LE(entry.offset, 42);
        output.write(Buffer.concat([header, entry.nameBuffer]));
        offset += header.length + entry.nameBuffer.length;
      }

      const end = Buffer.alloc(22);
      end.writeUInt32LE(0x06054b50, 0);
      end.writeUInt16LE(0, 4);
      end.writeUInt16LE(0, 6);
      end.writeUInt16LE(centralDirectory.length, 8);
      end.writeUInt16LE(centralDirectory.length, 10);
      end.writeUInt32LE(offset - centralOffset, 12);
      end.writeUInt32LE(centralOffset, 16);
      end.writeUInt16LE(0, 20);
      output.end(end);
    } catch (error) {
      output.destroy(error);
    }
  })();
  return output;
}

async function subsidyPhotoZipEntries(order, folder = '') {
  const photos = normalizeSubsidyPhotos(order.subsidy_photos);
  const entries = [];
  const safeFolder = folder ? zipFileName(folder, 0) : '';
  for (const photo of photos) {
    if (photo.storage === 'local' && photo.storageName) {
      const filePath = safeSubsidyPhotoPath(photo.storageName);
      if (filePath && fs.existsSync(filePath)) {
        entries.push({
          id: photo.id,
          name: safeFolder
            ? `${safeFolder}/${subsidyPhotoDownloadName(order, photo, entries.length)}`
            : subsidyPhotoDownloadName(order, photo, entries.length),
          load: () => fs.promises.readFile(filePath)
        });
      }
      continue;
    }

    if (/^cloud:\/\//i.test(photo.url)) {
      entries.push({
        id: photo.id,
        name: safeFolder
          ? `${safeFolder}/${subsidyPhotoDownloadName(order, photo, entries.length)}`
          : subsidyPhotoDownloadName(order, photo, entries.length),
        load: async () => {
          let sourceUrl = photo.displayUrl;
          try {
            const signed = await getSignedCloudFileUrl(photo.url);
            sourceUrl = signed.url;
          } catch (error) {
            if (!/^https:\/\/[^/]+\.tcb\.qcloud\.la\//i.test(sourceUrl)) throw error;
          }
          const response = await fetch(sourceUrl);
          if (!response.ok) throw new Error(`云存储照片下载失败：HTTP ${response.status}`);
          return Buffer.from(await response.arrayBuffer());
        }
      });
    }
  }
  return entries;
}

async function downloadSubsidyPhotosArchive(ctx) {
  if (!userCanViewSubsidyPhotos(ctx.state.user)) ctx.throw(403, '无权下载国补照片');
  const order = await getSubsidyPhotoOrder(ctx.params.orderId, ctx.state.user);
  if (!order) ctx.throw(404, '订单不存在或无权访问');
  const entries = await subsidyPhotoZipEntries(order);
  if (!entries.length) ctx.throw(404, '没有可下载的国补照片');

  await recordBusinessAction({
    businessType: 'sales_order',
    businessId: order.order_id,
    businessNo: order.order_no,
    action: 'subsidy_photos_batch_downloaded',
    user: ctx.state.user,
    detail: { photoIds: entries.map(entry => entry.id), photoCount: entries.length }
  });

  ctx.type = 'application/zip';
  ctx.attachment(`${order.order_no || order.order_id}-国补照片.zip`);
  ctx.body = createSubsidyPhotoZip(entries);
}

async function downloadAllSubsidyPhotosArchive(ctx) {
  if (!userCanViewSubsidyPhotos(ctx.state.user)) ctx.throw(403, '无权下载国补照片');
  if (!hasSubsidyPhotoFilter(ctx.query)) ctx.throw(400, '不支持全量下载，请选择查询条件');
  const { where } = buildSubsidyPhotoQuery(ctx.state.user, ctx.query);
  const orders = await Order.findAll({
    where,
    // 批量下载只需要订单编号和照片元数据，不加载门店及其他订单字段，减少查询时间和内存占用。
    attributes: ['order_id', 'order_no', 'customer_name', 'subsidy_person', 'subsidy_photos'],
    order: [['create_time', 'DESC'], ['order_id', 'DESC']]
  });

  const entries = [];
  for (const order of orders) {
    const orderEntries = await subsidyPhotoZipEntries(order, subsidyPhotoFolderName(order));
    entries.push(...orderEntries);
  }
  if (!entries.length) ctx.throw(404, '当前查询结果没有可下载的国补照片');

  await Promise.all(orders.map(order => recordBusinessAction({
    businessType: 'sales_order',
    businessId: order.order_id,
    businessNo: order.order_no,
    action: 'subsidy_photos_batch_downloaded',
    user: ctx.state.user,
    detail: { photoCount: normalizeSubsidyPhotos(order.subsidy_photos).length, scope: 'query_result' }
  })));

  ctx.type = 'application/zip';
  ctx.attachment(subsidyPhotoArchiveFileName(ctx.query));
  ctx.body = createSubsidyPhotoZip(entries);
}

function subsidyPhotoDateRangeName(params = {}) {
  const startDate = String(params.startDate || '').trim();
  const endDate = String(params.endDate || '').trim();
  if (!startDate && !endDate) return '不限时间';
  if (startDate && endDate) return startDate === endDate ? startDate : `${startDate}至${endDate}`;
  return `${startDate || '不限开始日期'}至${endDate || '不限结束日期'}`;
}

function subsidyPhotoArchiveFileName(params = {}) {
  return `查询结果-国补照片-${subsidyPhotoDateRangeName(params)}.zip`;
}

function firstNonEmpty(source, keys, defaultValue = '') {
  for (const key of keys) {
    const value = source && source[key];
    if (value !== undefined && value !== null && String(value).trim() !== '') {
      return typeof value === 'string' ? value.trim() : value;
    }
  }
  return defaultValue;
}

function normalizeAuxiliarySalesList(value) {
  let list = value;
  if (typeof list === 'string') {
    try { list = JSON.parse(list); } catch (_) { list = []; }
  }
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  return list.reduce((result, item) => {
    if (!item || typeof item !== 'object') return result;
    const staffId = item.staffId ?? item.staff_id ?? item.id ?? '';
    const name = item.name ?? item.staffName ?? item.staff_name ?? item.selected ?? '';
    const key = staffId ? `id:${staffId}` : `name:${String(name).trim()}`;
    if (key === 'name:' || seen.has(key)) return result;
    seen.add(key);
    result.push({
      ...item,
      staffId: staffId === '' ? null : staffId,
      name: String(name || '').trim() || String(item.selected || '').trim(),
      selected: String(item.selected || name || '').trim()
    });
    return result;
  }, []);
}

async function validateAuxiliarySales(ctx, list) {
  if (!list?.length) return list;
  const people = list.filter(person => person.staffId || !['', '无'].includes(person.name));
  if (people.some(person => !/^[1-9]\d*$/.test(String(person.staffId || '')))) {
    ctx.throw(400, '辅助销售必须选择有效员工');
  }
  if (!people.length) return people;
  const options = { state: ctx.state, throw: ctx.throw.bind(ctx) };
  await auxiliaryStaff(options, people.map(person => person.staffId));
  const byId = new Map(options.body.data.map(person => [String(person.staffId), person]));
  for (const person of people) {
    const employee = byId.get(String(person.staffId));
    if (!employee) {
      ctx.throw(400, '辅助销售员工已停用或不在可选范围');
    }
    person.name = employee.name;
    person.selected = employee.name;
  }
  return people;
}

function normalizeOrderExtendedFields(source = {}) {
  const fieldAliases = {
    customer_source_detail: ['customer_source_detail', 'customerSourceDetail'],
    auxiliary_sales_list: ['auxiliary_sales_list', 'auxiliarySalesList'],
    invoice_info: ['invoice_info', 'invoiceInfo'],
    invoice_amount: ['invoice_amount', 'invoiceAmount'],
    subsidy_status: ['subsidy_status', 'subsidyStatus'],
    subsidy_person: ['subsidy_person', 'subsidyPerson'],
    subsidy_id: ['subsidy_id', 'subsidyId'],
    subsidy_photos: ['subsidy_photos', 'subsidyPhotos'],
    product_photo_urls: ['product_photo_urls', 'productPhotoUrls'],
    education_subsidy_photo_url: ['education_subsidy_photo_url', 'educationSubsidyPhotoUrl'],
    education_subsidy_coupon_code: ['education_subsidy_coupon_code', 'educationSubsidyCouponCode'],
    education_subsidy_ocr_text: ['education_subsidy_ocr_text', 'educationSubsidyOcrText'],
    personal_info_photo: ['personal_info_photo', 'personalInfoPhoto'],
    shipment_freight: ['shipment_freight', 'shipmentFreight']
  };
  const result = {};
  Object.entries(fieldAliases).forEach(([field, aliases]) => {
    const key = aliases.find(alias => Object.prototype.hasOwnProperty.call(source, alias));
    if (!key) return;
    if (field === 'invoice_amount') {
      result[field] = money(source[key]);
    } else if (field === 'auxiliary_sales_list') {
      result[field] = normalizeAuxiliarySalesList(source[key]);
    } else if (field === 'shipment_freight') {
      result[field] = require('../finance/shipmentFreight').normalize(source[key], 'sales');
    } else {
      result[field] = source[key];
    }
  });
  return result;
}

function toBoolean(value) {
  return value === true || value === 1 || String(value).toLowerCase() === 'true' || String(value) === '1';
}

function pickOrderItemsPayload(data = {}) {
  const candidates = [
    data.items,
    data.goods,
    data.OrderItems,
    data.orderItems,
    data.order_items,
    data.productItems,
    data.saleItems,
    data.salesItems,
    data.itemList,
    data.goodsList,
    data.products
  ];
  return candidates.find(Array.isArray) || [];
}

function hasOrderItemsPayload(data = {}) {
  return [
    'items', 'goods', 'OrderItems', 'orderItems', 'order_items',
    'productItems', 'saleItems', 'salesItems', 'itemList', 'goodsList', 'products'
  ].some(key => Object.prototype.hasOwnProperty.call(data, key));
}

function selectedResourcesFromJson(value) {
  try {
    const parsed = Array.isArray(value) ? value : JSON.parse(value || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

function normalizeOrderItemInput(item = {}) {
  const { sale_price: salePrice, quantity, subtotal } = saveContract.lineAmounts(item);
  const snId = firstNonEmpty(item, ['snId', 'sn_id', 'SN_ID', 'inventoryId', 'inventory_id', 'INVENTORY_ID', 'inventorySnId', 'inventory_sn_id']);
  const snCode = firstNonEmpty(item, ['snCode', 'sn_code', 'SN_CODE', 'sn', 'SN', 'serialNo', 'serial_no', 'productSn', 'product_sn']);
  const rawResourceTypes = firstNonEmpty(item, ['selectedResourceTypes', 'selected_resource_types'], []);
  let selectedResourceTypes = selectedResourcesFromJson(rawResourceTypes);
  selectedResourceTypes = [...new Set(selectedResourceTypes.map(value => String(value || '').trim()).filter(Boolean))];

  return {
    item_id: firstNonEmpty(item, ['itemId', 'item_id', 'ITEM_ID', 'orderItemId', 'order_item_id', '_id', 'id']),
    product_id: firstNonEmpty(item, ['productId', 'product_id', 'PRODUCT_ID']),
    product_name: firstNonEmpty(item, ['productName', 'product_name', 'PRODUCT_NAME', 'name']),
    pn_code: firstNonEmpty(item, ['pnCode', 'pn_code', 'PN_CODE', 'pn', 'PN']),
    mtm_code: firstNonEmpty(item, ['mtmCode', 'mtm_code', 'MTM_CODE']),
    sn_id: snId,
    sn_code: snCode,
    supplier_id: firstNonEmpty(item, ['supplierId', 'supplier_id', 'SUPPLIER_ID']),
    supplier_name: firstNonEmpty(item, ['supplierName', 'supplier_name', 'SUPPLIER_NAME']),
    imei1: firstNonEmpty(item, ['imei1', 'imei_1', 'IMEI1']),
    imei2: firstNonEmpty(item, ['imei2', 'imei_2', 'IMEI2']),
    use_gov_subsidy: selectedResourceTypes.includes('GOV_SUBSIDY') || toBoolean(firstNonEmpty(item, ['useGovSubsidy', 'use_gov_subsidy'], false)),
    use_edu_subsidy: selectedResourceTypes.includes('EDU_SUBSIDY') || toBoolean(firstNonEmpty(item, ['useEduSubsidy', 'use_edu_subsidy'], false)),
    education_subsidy_amount: money(firstNonEmpty(item, ['educationSubsidyAmount', 'education_subsidy_amount'], 0)),
    use_sales_report: selectedResourceTypes.includes('SALES_REPORT') || toBoolean(firstNonEmpty(item, ['useSalesReport', 'use_sales_report'], false)),
    selected_resource_types: selectedResourceTypes,
    sale_price: salePrice,
    quantity,
    subtotal
  };
}

function orderSnIdentity(item) {
  const snId = String(item?.sn_id || '').trim();
  const snCode = String(item?.sn_code || '').trim().toUpperCase();
  const pn = String(item?.pn_code || '').trim().toUpperCase();
  if (snCode) return JSON.stringify([item.product_id || '', pn, snCode]);
  return snId ? `id:${snId}` : '';
}

function assertUniqueOrderSnItems(items = [], actionText = '订单') {
  const seen = new Set();
  const seenIds = new Set();
  for (const item of items || []) {
    const snCode = String(item?.sn_code || '').trim().toUpperCase();
    const snId = String(item?.sn_id || '').trim();
    const key = orderSnIdentity(item);
    if (!key) continue;
    if (seen.has(key) || (snId && seenIds.has(snId))) {
      throw archiveError(`${actionText}包含重复SN码 [${snCode || snId}]，同一商品的 SN 只能使用一次`);
    }
    seen.add(key);
    if (snId) seenIds.add(snId);
  }
}

function applyOrderItemDefaults(item) {
  const salePrice = saveContract.numberInput(item.sale_price, '销售单价');
  const quantity = saveContract.numberInput(item.quantity === undefined ? 1 : item.quantity, '数量', true);
  const subtotal = saveContract.subtotal(salePrice, quantity);
  return Object.assign({}, item, {
    sale_price: salePrice,
    quantity,
    subtotal,
    education_subsidy_amount: Number(item.education_subsidy_amount || 0)
  });
}

async function resolveOrderEducationSubsidyAmounts(items = [], transaction = null) {
  let total = 0;
  for (const item of items) {
    if (!item.use_edu_subsidy) {
      item.education_subsidy_amount = 0;
      continue;
    }
    let sn = item.sn_id ? await ProductSn.findByPk(item.sn_id, { transaction }) : null;
    if (!sn && item.sn_code) {
      sn = await ProductSn.findOne({
        where: { sn_code: item.sn_code, product_id: item.product_id, is_deleted: 0 },
        transaction
      });
    }
    if (!sn) {
      throw Object.assign(new Error(`商品 ${item.product_name || item.pn_code || ''} 选择了教育优惠，请先选择有效SN`), { status: 409 });
    }
    item.sn_id = sn.sn_id;
    const right = await InventoryResourceRight.findOne({
      where: { sn_id: sn.sn_id, resource_type: 'EDU_SUBSIDY' },
      transaction
    });
    if (!right || right.current_status !== 'AVAILABLE') {
      throw Object.assign(new Error(`SN ${item.sn_code || sn.sn_code} 没有可用的教育优惠权益`), { status: 409 });
    }
    const amount = money(right.amount || 0);
    if (amount <= 0) {
      throw Object.assign(new Error(`SN ${item.sn_code || sn.sn_code} 的教育优惠金额为0，不能选择教育优惠`), { status: 409 });
    }
    item.education_subsidy_amount = amount;
    total = money(total + amount);
  }
  return total;
}

async function syncOrderItemsFromPayload(order, data = {}, transaction = null, options = {}) {
  const replaceAll = options.replaceAll !== false;
  const rawItems = pickOrderItemsPayload(data);
  if (!hasOrderItemsPayload(data) || !Array.isArray(rawItems)) return [];

  const existingItems = await OrderItem.findAll({
    where: { order_id: order.order_id },
    order: [['item_id', 'ASC']],
    transaction
  });
  const existingById = new Map(existingItems.map(item => [String(item.item_id), item]));
  const usedExistingIds = new Set();
  const results = [];
  let hasLockedResource = null;

  const normalizedItems = rawItems.map(item => {
    const normalized = normalizeOrderItemInput(item);
    if (!replaceAll && normalized.item_id) {
      const prior = existingById.get(String(normalized.item_id));
      if (prior) {
        normalized.preserve_financial_fields = normalized.sale_price === undefined && normalized.quantity === undefined;
        if (normalized.sale_price === undefined) normalized.sale_price = prior.sale_price;
        if (normalized.quantity === undefined) normalized.quantity = prior.quantity;
      }
    }
    return applyOrderItemDefaults(normalized);
  });
  await resolveOrderEducationSubsidyAmounts(normalizedItems, transaction);
  assertUniqueOrderSnItems(normalizedItems, '订单');
  await assertActiveProducts(
    Product,
    normalizedItems.map(item => item.product_id).filter(Boolean),
    transaction ? { transaction } : {}
  );

  function comparable(value) {
    return String(value === undefined || value === null ? '' : value).trim().toUpperCase();
  }

  function findExistingItem(normalized, index) {
    const explicitId = normalized.item_id && existingById.get(String(normalized.item_id));
    if (explicitId && !usedExistingIds.has(String(explicitId.item_id))) return explicitId;

    // 未带明细 ID 时，先按当前商品身份匹配，避免商品换位后错误复用旧行。
    const identity = [
      comparable(normalized.product_id),
      comparable(normalized.pn_code),
      comparable(normalized.sn_code)
    ].join('|');
    if (identity !== '||') {
      const matched = existingItems.find(item => {
        if (usedExistingIds.has(String(item.item_id))) return false;
        return [comparable(item.product_id), comparable(item.pn_code), comparable(item.sn_code)].join('|') === identity;
      });
      if (matched) return matched;
    }

    // 兼容旧页面未回传 itemId 的情况：同一行编辑应覆盖原行，而不是被静默丢弃。
    const byPosition = existingItems[index];
    if (byPosition && !usedExistingIds.has(String(byPosition.item_id))) return byPosition;
    return null;
  }

  for (let index = 0; index < normalizedItems.length; index++) {
    const normalized = normalizedItems[index];
    const existing = findExistingItem(normalized, index);
    const snChanged = comparable(normalized.sn_id) !== comparable(existing?.sn_id) ||
      comparable(normalized.sn_code) !== comparable(existing?.sn_code);
    if (snChanged) {
      if (hasLockedResource === null) {
        hasLockedResource = await InventoryResourceRight.count({
          where: {
            current_status: 'LOCKED',
            locked_source_type: 'SALE_ORDER',
            locked_source_id: order.order_id
          },
          transaction
        }) > 0;
      }
      if (hasLockedResource) {
        throw Object.assign(new Error('该订单存在已锁定的SN资源权益，不能更换SN；请先取消订单后重新开单'), { status: 409 });
      }
    }

    const updatePayload = {
      product_id: normalized.product_id || null,
      product_name: normalized.product_name || '',
      pn_code: normalized.pn_code || '',
      sn_id: normalized.sn_id || null,
      sn_code: normalized.sn_code || '',
      supplier_id: normalized.supplier_id || null,
      supplier_name: normalized.supplier_name || '',
      imei1: normalized.imei1 || '',
      imei2: normalized.imei2 || '',
      sale_price: normalized.sale_price === undefined ? 0 : normalized.sale_price,
      quantity: normalized.quantity || 1,
      subtotal: normalized.subtotal === undefined ? 0 : normalized.subtotal,
      use_gov_subsidy: normalized.use_gov_subsidy ? 1 : 0,
      use_edu_subsidy: normalized.use_edu_subsidy ? 1 : 0,
      education_subsidy_amount: normalized.education_subsidy_amount || 0,
      use_sales_report: normalized.use_sales_report ? 1 : 0,
      selected_resource_types: JSON.stringify(normalized.selected_resource_types || [])
    };

    if (existing) {
      if (normalized.preserve_financial_fields) {
        delete updatePayload.sale_price;
        delete updatePayload.quantity;
        delete updatePayload.subtotal;
      }
      await existing.update(updatePayload, { transaction });
      usedExistingIds.add(String(existing.item_id));
    } else {
      const created = await OrderItem.create({
        order_id: order.order_id,
        ...updatePayload
      }, { transaction });
      usedExistingIds.add(String(created.item_id));
      results.push({ item_id: created.item_id, created: true, updated: updatePayload });
      continue;
    }
    results.push({
      item_id: existing.item_id,
      updated: updatePayload
    });
  }

  if (replaceAll) {
    // 商品列表是保存时的当前状态：页面已删除的旧明细必须同步删除。
    const removedItems = existingItems.filter(item => !usedExistingIds.has(String(item.item_id)));
    if (removedItems.length) {
      await OrderItem.destroy({
        where: { item_id: removedItems.map(item => item.item_id), order_id: order.order_id },
        transaction
      });
      removedItems.forEach(item => results.push({ item_id: item.item_id, deleted: true }));
    }
  }

  const currentItems = await OrderItem.findAll({ where: { order_id: order.order_id }, transaction });
  if (currentItems.some(item => Number(item.use_edu_subsidy || 0) === 1)) {
    const educationSubsidyTotal = money(currentItems.reduce(
      (sum, item) => sum + Number(item.education_subsidy_amount || 0),
      0
    ));
    data.educationSubsidy = educationSubsidyTotal;
    data.education_subsidy = educationSubsidyTotal;
    order.setDataValue('education_subsidy', educationSubsidyTotal);
  }

  return results;
}

/** 新建订单国补试算，不创建单据。 */
async function previewSubsidy(ctx) {
  const body = ctx.request.body || {};
  if (!body.storeId) ctx.throw(400, '请选择门店');
  await assertOrderStoreVisible(body.storeId, ctx.state.user, '无权操作该门店订单');
  ctx.body = { code: 0, data: subsidyPricing.quote(body) };
}

async function previewCouponPayments(ctx) {
  const { storeId, payments = [], orderId } = ctx.request.body || {};
  await assertOrderStoreVisible(storeId, ctx.state.user, '无权查看该门店优惠券');
  if (!Array.isArray(payments) || payments.length > 50) ctx.throw(400, '最多测算50项收款');
  let previous = [];
  if (orderId) {
    const order = await Order.findByPk(orderId);
    if (!order || order.store_id !== storeId) ctx.throw(400, '订单门店不匹配');
    await assertSalesOrderVisible(order, ctx.state.user);
    previous = await OrderPayment.findAll({ where: { order_id: orderId }, raw: true });
  }
  const list = [];
  for (const payment of payments) {
    const snapshot = await require('./couponPricing').paymentSnapshot(payment, storeId, null, previous);
    if (snapshot) list.push({ method: payment.method || payment.payment_method, ...snapshot });
  }
  ctx.body = { code: 0, data: list };
}
async function previewCouponReturn(ctx) {
  const { orderId, items = [], returnGovSubsidy = false } = ctx.request.body || {};
  const order = await Order.findByPk(orderId);
  if (!order) ctx.throw(404, '订单不存在');
  await assertSalesOrderVisible(order, ctx.state.user);
  if (!Array.isArray(items) || items.length > 100) ctx.throw(400, '退单明细格式不正确');
  const originals = await OrderItem.findAll({ where: { order_id: orderId }, raw: true });
  const seen = new Set();
  const selected = items.map(item => {
    const id = String(item.itemId || item.item_id || '');
    const source = originals.find(row => String(row.item_id) === id);
    const quantity = Number(item.quantity);
    if (!source || seen.has(id) || !Number.isInteger(quantity) || quantity <= 0 || quantity > Number(source.quantity)) ctx.throw(400, '退单商品或数量不正确');
    seen.add(id);
    return { ...source, unit_price: source.sale_price, quantity };
  });
  const receipt = await getOrderDailyReceiptTotals(orderId);
  const result = require('./salesReturnSettlement').calculateReturnSettlementAmounts({ order, orderItems: originals, requestItems: selected,
    customerReceiptAmount: receipt.hasCoupon || receipt.customerDetails.length ? receipt.customerReceiptAmount : Number(order.actual_payment || 0),
    policySubsidyAmount: receipt.policyDetails.length ? receipt.policySubsidyAmount : Number(order.national_subsidy || 0) });
  ctx.body = { code: 0, data: { grossAmount: result.returnGross, customerAmount: result.customerRefundAmount,
    policySubsidyAmount: returnGovSubsidy ? result.policyAmount : 0, nationalSubsidyAmount: returnGovSubsidy ? result.policyAmount : 0,
    notice: '优惠券由原平台退回；门店只退其他实收款，正式金额以提交校验为准' } };
}
async function create(ctx) {
  const body = ctx.request.body || {};
  if (body.orderId || body.createRequestId == null) return createSalesRecord(ctx);
  if (typeof body.createRequestId !== 'string' || !/^[\w-]{8,64}$/.test(body.createRequestId)) {
    ctx.throw(400, '新建订单请求编号无效');
  }
  const { createHash } = require('node:crypto');
  const hash = value => createHash('sha256').update(value).digest('hex');
  const canonical = value => Array.isArray(value) ? value.map(canonical)
    : value && typeof value === 'object'
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]))
      : value;
  const user = ctx.state.user;
  const logId = hash(JSON.stringify(['sales_create', user.staffId, body.createRequestId])).slice(0, 32);
  const { createTime, createDate, create_time, create_date, ...orderContent } = body;
  const fingerprint = hash(JSON.stringify(canonical(orderContent)));
  const replay = async () => {
    const entry = await saveModels.BusinessActionLog.findByPk(logId);
    if (!entry || entry.business_type !== 'sales_create') return false;
    const saved = JSON.parse(entry.detail_json);
    await assertOrderStoreVisible(saved.storeId, user);
    if (saved.fingerprint !== fingerprint) ctx.throw(409, '同一提交编号的订单内容已变化');
    ctx.body = saved.response;
    return true;
  };
  if (await replay()) return;
  try {
    await createSalesRecord(ctx, { logId, fingerprint });
  } catch (error) {
    if (error.name !== 'SequelizeUniqueConstraintError' || !(await replay())) throw error;
  }
}

async function createSalesRecord(ctx, creation) {
  const user = ctx.state.user;
  const requestBody = ctx.request.body || {};
  const {
    customerName, customerPhone, customerSource,
    items, payments = [], discountAmount = 0,
    nationalSubsidy = 0, educationSubsidy: requestedEducationSubsidy = 0,
    invoiceStatus = '不开票', remark, storeId, status, orderStatus, untaxedInvoiceConfirmed = false,
    saveDraft = false, orderId: requestedOrderId
  } = requestBody;
  const isDraft = Boolean(saveDraft);
  const extendedOrderFields = normalizeOrderExtendedFields(requestBody);
  if (extendedOrderFields.auxiliary_sales_list) {
    extendedOrderFields.auxiliary_sales_list = extendedOrderFields.auxiliary_sales_list.filter(item => (
      String(item.staffId || '') !== String(user.staffId)
    ));
  }

  if (!Array.isArray(items) || (!isDraft && items.length === 0)) {
    ctx.throw(400, '订单中没有商品');
  }
  if (!Array.isArray(payments)) {
    ctx.throw(400, '收款方式格式不正确');
  }

  let existingOrder = null;
  if (requestedOrderId) {
    existingOrder = await Order.findOne({ where: { order_id: requestedOrderId, is_deleted: 0 } });
    if (!existingOrder) ctx.throw(404, '销售订单不存在');
    await assertOrderStoreVisible(existingOrder.store_id, user);
    if (existingOrder.order_status !== 'draft') ctx.throw(400, '只有草稿状态的销售订单可以保存或提交');
    if (!canEditSalesDraft(user, existingOrder)) ctx.throw(403, '只有草稿创建人、店长或管理员可以编辑');
  }

  const orderNo = existingOrder?.order_no || generateOrderNo();
  const orderId = existingOrder?.order_id || generateUUID();
  const actualStoreId = existingOrder?.store_id || storeId || user.storeId || '';
  if (!actualStoreId) ctx.throw(400, '请选择门店');
  await assertOrderStoreVisible(actualStoreId, user, '无权操作该门店订单');
  if (extendedOrderFields.auxiliary_sales_list) {
    extendedOrderFields.auxiliary_sales_list = await validateAuxiliarySales(ctx, extendedOrderFields.auxiliary_sales_list);
  }

  const normalizedItems = items.map(item => applyOrderItemDefaults(normalizeOrderItemInput(item)));
  const selectedEducationSubsidy = await resolveOrderEducationSubsidyAmounts(normalizedItems);
  const educationSubsidy = normalizedItems.some(item => item.use_edu_subsidy)
    ? selectedEducationSubsidy
    : Number(requestedEducationSubsidy || 0);
  assertUniqueOrderSnItems(normalizedItems, isDraft ? '订单草稿' : '订单');
  const initialTotals = saveContract.orderTotals(normalizedItems, { discount: discountAmount, nationalSubsidy, educationSubsidy });
  const { totalAmount, payableBeforeDeposit } = initialTotals;
  const depositDeductions = normalizeDepositDeductions(requestBody);
  if (!isDraft && depositDeductions.length > 1) {
    ctx.throw(400, '一张正式订单只能绑定一张定金单');
  }
  const depositDeductionTotal = money(depositDeductions.reduce((sum, item) => sum + Number(item.amount || 0), 0));
  const declaredDepositTotal = firstNonEmpty(requestBody, ['depositDeductionTotal', 'deposit_deduction_total'], null);
  if (!isDraft && declaredDepositTotal !== null && Math.abs(money(declaredDepositTotal) - depositDeductionTotal) > 0.01) {
    ctx.throw(400, '定金抵扣汇总与明细金额不一致');
  }
  if (!isDraft && depositDeductionTotal - payableBeforeDeposit > 0.01) {
    ctx.throw(400, '定金抵扣金额不能超过订单应付金额');
  }

  const { actualPayment } = saveContract.orderTotals(normalizedItems, { discount: discountAmount, nationalSubsidy, educationSubsidy, deposit: depositDeductionTotal });
  const orderPayments = payments.filter(payment => !isDepositPayment(payment));
  for (const payment of orderPayments) saveContract.numberInput(payment.amount, '收款金额');
  if (requestBody.subsidyInputs !== undefined) {
    subsidyPricing.verify({
      totalAmount, discountAmount, educationSubsidy, depositDeductionTotal, nationalSubsidy,
      computerAmount: requestBody.computerAmount, mobileAmount: requestBody.mobileAmount,
      payments: requestBody.subsidyInputs
    }, orderPayments);
  }
  const collectedPayments = orderPayments.filter(payment => !isPolicySubsidyReceivable(payment));
  if (!isDraft && actualPayment > 0 && collectedPayments.length === 0) {
    ctx.throw(400, '请填写收款方式');
  }
  const paymentTotal = money(collectedPayments.reduce((sum, payment) => sum + Number(payment.amount || 0), 0));
  if (!isDraft && Math.abs(paymentTotal - actualPayment) > 0.01) {
    ctx.throw(400, '收款金额与订单实付金额不一致');
  }

  const productIds = [...new Set(normalizedItems.map(i => i.product_id).filter(Boolean))];
  await assertActiveProducts(Product, productIds);
  const products = await Product.findAll({
    where: { product_id: { [Op.in]: productIds }, is_deleted: 0, status: 1 }
  });
  const productMap = new Map();
  products.forEach(p => productMap.set(p.product_id, p));

  // 未归档订单允许先记录尚未进入商品主数据的 PN/SN。
  // 无效的商品/库存关联不写入外键，归档时再按 PN/SN 解析并校验。
  for (const item of normalizedItems) {
    if (!productMap.has(item.product_id)) item.product_id = null;
    item.sn_id = null;
  }

  // 订单级补贴只能预标记到商品主数据明确要求 SN、且本行确实填写了 SN 的商品。
  // 防止配件/服务行因前端残留 snCode 被误判为国补资格载体。
  for (const item of normalizedItems) {
    const product = productMap.get(item.product_id);
    if (Number(product?.need_sn || 0) === 1) continue;
    item.use_gov_subsidy = false;
    item.use_edu_subsidy = false;
    item.selected_resource_types = (item.selected_resource_types || [])
      .filter(type => !['GOV_SUBSIDY', 'EDU_SUBSIDY'].includes(type));
  }
  const snItems = normalizedItems.filter(item => {
    const product = productMap.get(item.product_id);
    return Number(product?.need_sn || 0) === 1 && Boolean(item.sn_code);
  });
  if (Number(nationalSubsidy) > 0 && !normalizedItems.some(item => item.use_gov_subsidy)) {
    // 创建阶段不因 SN 缺失或尚不存在而阻断；仅在唯一明确的 SN 行上预标记权益。
    if (snItems.length === 1) {
      snItems[0].use_gov_subsidy = true;
      snItems[0].selected_resource_types = [...new Set([...(snItems[0].selected_resource_types || []), 'GOV_SUBSIDY'])];
    }
  }
  // 教育优惠分为两条互斥路径：订单直录金额归公司；可用资源核销归补录人员。
  // 直录金额不再自动绑定 SN 教育权益，避免后续再次生成资源任务。
  if (!isDraft && invoiceStatus && invoiceStatus !== '不开票' && snItems.length) {
    const snWhere = snItems.map(item => item.sn_id ? { sn_id: item.sn_id } : { sn_code: item.sn_code, product_id: item.product_id });
    const selectedSns = await ProductSn.findAll({ where: { [Op.or]: snWhere, is_deleted: 0 } });
    if (selectedSns.some(sn => sn.tax_type === 'UNTAXED') && !untaxedInvoiceConfirmed) {
      ctx.throw(409, '该机器为未税库存，请确认是否允许开票销售');
    }
  }

  // 负毛利审批后移到归档节点；提交阶段只提示，不阻断订单。
  // 低于最低售价不再单独触发审批。
  const finalOrderStatus = isDraft ? 'draft' : '未归档';
  const previousOrderStatus = existingOrder?.order_status || null;
  const auditAction = isDraft ? (existingOrder ? 'draft_saved' : 'draft_created') : (existingOrder ? 'submitted' : 'created');
  const auditTime = new Date();

  let grossProfitSnapshot = null;
  let draftToken = null;
  let savedDraft = null;
  let draftReplayed = false;
  let response;
  await sequelize.transaction(async (transaction) => {
  const creationLog = creation && await saveModels.BusinessActionLog.create({
    log_id: creation.logId, business_type: 'sales_create', business_id: orderId,
    business_no: orderNo, action: 'created', actor_staff_id: user.staffId,
    actor_name: user.name || '', create_time: auditTime
  }, { transaction });
  if (existingOrder) {
    await existingOrder.reload({ transaction, lock: transaction.LOCK.UPDATE });
    if (Number(existingOrder.is_deleted) === 1) ctx.throw(404, '销售订单不存在');
    draftToken = await saveContract.begin(saveModels, existingOrder, requestBody, user, transaction);
    if (draftToken?.replay) { savedDraft = draftToken.replay; draftReplayed = true; return; }
    if (existingOrder.order_status !== 'draft') ctx.throw(409, '订单已变化，请刷新后重试');
  }
  let reservedDeposit = null;
  if (!isDraft && depositDeductions.length === 1) {
    reservedDeposit = await validateDepositReservation({
      payment: depositDeductions[0],
      user,
      customerPhone,
      payableBeforeDeposit,
      transaction
    });
  }

  const orderPayload = {
    order_id: orderId,
    order_no: orderNo,
    store_id: actualStoreId,
    create_staff_id: existingOrder?.create_staff_id || user.staffId,
    create_user: existingOrder?.create_user || user.name,
    customer_name: customerName,
    customer_phone: customerPhone,
    customer_source: customerSource,
    ...extendedOrderFields,
    total_amount: totalAmount,
    discount_amount: discountAmount,
    national_subsidy: nationalSubsidy,
    education_subsidy: educationSubsidy,
    deposit_deduction_total: depositDeductionTotal,
    deposit_items: depositDeductions,
    actual_payment: actualPayment,
    invoice_status: invoiceStatus,
    order_status: finalOrderStatus,
    // 新建订单只记录销售意向；库存和 SN 在归档时统一校验、扣减。
    inventory_reserved: 0,
    remark: remark || ''
  };
  if (!isDraft) {
    orderPayload.submit_user = user.name || user.phone || String(user.staffId || '');
    orderPayload.submit_time = auditTime;
  }
  const previousDraftCouponPayments = existingOrder ? await OrderPayment.findAll({ where: { order_id: orderId }, transaction, raw: true }) : [];
  if (existingOrder) {
    await existingOrder.update(orderPayload, { transaction });
    await OrderItem.destroy({ where: { order_id: orderId }, transaction });
    await OrderPayment.destroy({ where: { order_id: orderId }, transaction });
  } else {
    await Order.create(orderPayload, { transaction });
  }

  await recordBusinessAction({
    businessType: 'sales_order',
    businessId: orderId,
    businessNo: orderNo,
    action: auditAction,
    fromStatus: previousOrderStatus,
    toStatus: finalOrderStatus,
    user,
    transaction
  });

  for (const item of normalizedItems) {
    await OrderItem.create({
      order_id: orderId,
      product_id: item.product_id || null,
      product_name: item.product_name,
      pn_code: item.pn_code,
      sn_id: null,
      sn_code: item.sn_code,
      supplier_id: item.supplier_id || null,
      supplier_name: item.supplier_name || null,
      imei1: item.imei1,
      imei2: item.imei2,
      sale_price: item.sale_price,
      quantity: item.quantity || 1,
      subtotal: item.subtotal,
      use_gov_subsidy: item.use_gov_subsidy ? 1 : 0,
      use_edu_subsidy: item.use_edu_subsidy ? 1 : 0,
      education_subsidy_amount: item.education_subsidy_amount || 0,
      use_sales_report: item.use_sales_report ? 1 : 0,
      selected_resource_types: JSON.stringify(item.selected_resource_types || [])
    }, { transaction });
  }

  for (const payment of orderPayments) {
    const couponSnapshot = await require('./couponPricing').paymentSnapshot(payment, actualStoreId, transaction, previousDraftCouponPayments);
    await OrderPayment.create({
      coupon_snapshot: couponSnapshot,
      order_id: orderId,
      payment_method: payment.method,
      deposit_id: payment.depositId || payment.deposit_id || null,
      amount: payment.amount
    }, { transaction });
  }

  if (reservedDeposit) {
    await reserveDepositForOrder({
      deposit: reservedDeposit.deposit,
      orderId,
      orderNo,
      amount: reservedDeposit.amount,
      user,
      transaction
    });
  }

  if (!isDraft) {
    grossProfitSnapshot = await calculateAndSaveOrderGrossProfit(orderId, {
      transaction,
      calculatedBy: user.name || 'system',
      force: true,
      final: false
    });
  }

  const persisted = existingOrder || await Order.findByPk(orderId, { transaction });
  savedDraft = await saveContract.finish(saveModels, persisted, requestBody, user, transaction, draftToken,
    { orderId, orderNo, status: finalOrderStatus, message: '订单已保存' });
  const pricing = pricingCompleteness(grossProfitSnapshot?.product_pricing_details);
  const taxPending = grossProfitSnapshot?.tax_calculation_status === 'pending';
  const grossProfitAmount = grossProfitSnapshot && !taxPending && pricing.pricingComplete ? Number(grossProfitSnapshot.gross_profit_amount || 0) : null;
  const negativeGrossProfit = !isDraft && grossProfitAmount < 0;

  response = {
    ...savedDraft,
    orderId, orderNo,
    // 保留旧字段兼容已有客户端，但不再返回低价审批结果。
    needsApproval: false,
    negativeGrossProfit,
    grossProfitAmount,
    pricingStatus: taxPending ? 'pending' : pricing.pricingStatus,
    pricingMessage: taxPending ? (grossProfitSnapshot.pricingMessage || '') : pricing.pricingMessage,
    status: finalOrderStatus,
    message: isDraft
      ? '销售订单草稿已保存'
      : (negativeGrossProfit
        ? `订单已提交，当前为负毛利（¥${grossProfitAmount.toFixed(2)}），归档时将进入审批`
        : '订单创建成功')
  };
  if (creationLog) {
    await creationLog.update({
      detail_json: JSON.stringify({ storeId: actualStoreId, fingerprint: creation.fingerprint, response })
    }, { transaction });
  }
  });
  ctx.body = draftReplayed ? savedDraft : response;
}

function canEditSalesDraft(user, order) {
  const roles = getUserRoles(user);
  const privileged = roles.some(role => ['boss', 'admin', 'manager', 'store_manager', 'store_admin'].includes(role));
  return privileged || String(user?.staffId || '') === String(order.create_staff_id || '') || String(user?.name || '') === String(order.create_user || '');
}

async function orderStoreChangeContext(ctx, transaction, orderId = ctx.params.orderId) {
  const user = ctx.state.user;
  if (isMallReportViewer(getUserRoles(user))) ctx.throw(403, '当前账号不能修改订单');
  const order = await Order.findOne({ where: { order_id: orderId, is_deleted: 0 },
    ...(transaction ? { transaction, lock: transaction.LOCK.UPDATE } : {}) });
  if (!order) ctx.throw(404, '订单不存在');
  await assertSalesOrderVisible(order, user);
  const canManage = getUserRoles(user).some(role => ['boss', 'admin', 'manager', 'store_manager', 'store_admin'].includes(role));
  if (!isSalesOrderCreator(order, user) && !canManage) ctx.throw(403, '无权修改该订单的门店');
  if (order.order_status !== '未归档' || order.archive_time) ctx.throw(409, '只有未归档订单可以切换门店');
  const source = await Store.findOne({ where: { store_id: order.store_id, status: 1, is_deleted: 0 }, transaction });
  if (!source?.distributor_id || !canAccessDistributor(user, source.distributor_id)) ctx.throw(403, '无权操作该订单归属门店');
  const storeIds = await resolveOrderStoreIds(user);
  const where = { distributor_id: { [Op.ne]: null }, status: 1, is_deleted: 0,
    store_id: { [Op.ne]: source.store_id, ...(storeIds.includes('*') ? {} : { [Op.in]: storeIds }) } };
  return { order, source, where };
}

async function listOrderStoreChanges(ctx, orderId = ctx.params.orderId) {
  const { source, where } = await orderStoreChangeContext(ctx, null, orderId);
  const rows = await Store.findAll({ where, attributes: ['store_id', 'name', 'distributor_id'], order: [['name', 'ASC']], raw: true });
  const stores = rows.filter(row => row.distributor_id && canAccessDistributor(ctx.state.user, row.distributor_id));
  const { Distributor } = require('../../models');
  const ids = [...new Set([source.distributor_id, ...stores.map(row => row.distributor_id)])];
  const distributors = await Distributor.findAll({ where: { distributor_id: ids }, attributes: ['distributor_id', 'name'], raw: true });
  const names = new Map(distributors.map(row => [row.distributor_id, row.name]));
  const option = row => ({ storeId: row.store_id, name: row.name, distributorId: row.distributor_id,
    distributorName: names.get(row.distributor_id) || row.distributor_id,
    label: `${names.get(row.distributor_id) || row.distributor_id} / ${row.name}` });
  ctx.body = { code: 0, data: { current: option(source), stores: stores.map(option).sort((a, b) => a.label.localeCompare(b.label, 'zh-CN')) } };
}

async function checkOrderStorePayment(ctx, payment, from, to, transaction) {
  const { PaymentMethodStore } = require('../../models');
  if (payment.deposit_id || isDepositPayment({ method: payment.payment_method })) ctx.throw(409, '订单关联定金，请先处理定金绑定');
  if (payment.coupon_snapshot) ctx.throw(409, '订单已绑定优惠券，请先处理优惠券再切换门店');
  const name = String(payment.payment_method || '').replace(/-(客户实收|政策补贴应收)$/, '');
  const method = await PaymentMethod.findOne({ where: { name, status: 1 }, transaction });
  if (!method) ctx.throw(409, `请先核对收款方式「${name}」`);
  const rows = await PaymentMethodStore.findAll({ where: { method_id: method.method_id, store_id: [from, to] }, raw: true, transaction });
  const config = storeId => rows.find(row => row.store_id === storeId);
  const old = config(from);
  const next = config(to);
  const global = Number(method.is_global) === 1;
  const terms = row => JSON.stringify([row?.settlement_account_id || method.settlement_account_id || null,
    row?.receivable_settlement_account_id || method.receivable_settlement_account_id || null,
    Number(row?.tax_rate_override ?? method.default_tax_rate ?? 0)]);
  if ((!global && (!old || !next)) || terms(old) !== terms(next)) ctx.throw(409, `「${name}」的收款账户或税率不同，请先处理收款记录`);
}

async function changeOrderStore(ctx) {
  const targetId = String(ctx.request.body?.storeId || '').trim();
  const expectedStoreId = String(ctx.request.body?.expectedStoreId || '').trim();
  if (!targetId || !expectedStoreId) ctx.throw(400, '请选择目标门店');
  const result = await sequelize.transaction(async transaction => {
    const { order, source, where } = await orderStoreChangeContext(ctx, transaction);
    if (order.store_id !== expectedStoreId) ctx.throw(409, '订单门店已变化，请刷新后重试');
    const target = await Store.findOne({ where: { ...where, [Op.and]: [{ store_id: targetId }] }, transaction });
    if (!target?.distributor_id || !canAccessDistributor(ctx.state.user, target.distributor_id)) ctx.throw(403, '目标门店不在账号的授权经销商范围');
    if (order.mall_report_status === 'reported') ctx.throw(409, '订单已上报商场，请先处理上报记录');
    if (Number(order.inventory_reserved)) ctx.throw(409, '订单已占用库存，请先解除库存占用');
    if (Number(order.deposit_deduction_total) > 0 || selectedResourcesFromJson(order.deposit_items).length) {
      ctx.throw(409, '订单关联定金，请先处理定金绑定');
    }
    const { DepositRedemption, InventoryResourceRight } = require('../../models');
    const whereOrder = { order_id: order.order_id };
    const [items, payments, deposit, right] = await Promise.all([
      OrderItem.findAll({ where: whereOrder, raw: true, transaction }),
      OrderPayment.findAll({ where: whereOrder, raw: true, transaction }),
      DepositRedemption.findOne({ where: { ...whereOrder, status: 'active' }, transaction }),
      InventoryResourceRight.findOne({ where: { locked_source_type: 'SALE_ORDER', locked_source_id: order.order_id }, transaction })
    ]);
    if (deposit || right) ctx.throw(409, '订单已绑定定金或资源，请先处理绑定');
    if (items.some(item => item.sn_id || item.sn_code)) ctx.throw(409, '订单已选 SN，请先清除序列号再切换门店');
    const auxiliary = selectedResourcesFromJson(order.auxiliary_sales_list);
    if (auxiliary.some(person => (person.storeId || person.store_id) && String(person.storeId || person.store_id) !== targetId)) {
      ctx.throw(409, '订单含其他门店的协销人员，请先核对协销归属');
    }
    const staffIds = [...new Set([order.create_staff_id, order.operator_staff_id,
      ...auxiliary.map(person => person.staffId || person.staff_id)].filter(Boolean).map(String))];
    const { resolveStaffDistributorIds } = require('../../utils/distributorScope');
    for (const staffId of staffIds) {
      const staff = await Staff.findOne({ where: { staff_id: staffId, status: 1, is_deleted: 0 }, raw: true, transaction });
      if (!staff || !(await resolveStaffDistributorIds(staff)).includes(String(target.distributor_id))) {
        ctx.throw(409, '订单有销售人员无法归属目标门店经销商，请先核对人员归属');
      }
    }
    const snapshot = await OrderGrossProfit.findOne({ where: whereOrder, transaction });
    if (snapshot?.snapshot_status === 'final') ctx.throw(409, '订单已有最终毛利快照，无法切换门店');
    for (const payment of payments) await checkOrderStorePayment(ctx, payment, source.store_id, target.store_id, transaction);
    await order.update({ store_id: target.store_id, update_time: new Date() }, { transaction });
    if (snapshot) await calculateAndSaveOrderGrossProfit(order.order_id, { transaction, force: true, final: false, calculatedBy: ctx.state.user.name || 'system' });
    await recordBusinessAction({ businessType: 'sales_order', businessId: order.order_id, businessNo: order.order_no,
      action: 'change_store', user: ctx.state.user, fromStatus: order.order_status, toStatus: order.order_status,
      detail: { fromStoreId: source.store_id, toStoreId: target.store_id, fromStoreName: source.name, toStoreName: target.name,
        fromDistributorId: source.distributor_id, toDistributorId: target.distributor_id }, transaction });
    return { storeId: target.store_id, name: target.name };
  });
  ctx.body = { code: 0, data: result, message: '订单门店已切换' };
}

async function saveSalesDraft(ctx) {
  ctx.request.body = { ...(ctx.request.body || {}), saveDraft: true };
  return create(ctx);
}

async function updateSalesDraft(ctx) {
  ctx.request.body = { ...(ctx.request.body || {}), saveDraft: true, orderId: ctx.params.orderId };
  return create(ctx);
}

async function submitSalesDraft(ctx) {
  const { orderId } = ctx.params;
  const user = ctx.state.user;
  const order = await Order.findOne({
    where: { order_id: orderId, is_deleted: 0 },
    include: [{ model: OrderItem }, { model: OrderPayment }]
  });
  if (!order) ctx.throw(404, '销售订单不存在');
  assertStoreVisible(order.store_id, user);
  if (order.order_status !== 'draft') ctx.throw(400, '只有草稿状态的销售订单可以提交');
  if (!canEditSalesDraft(user, order)) ctx.throw(403, '只有草稿创建人、店长或管理员可以提交');

  const orderJson = order.toJSON();
  const parseJson = value => {
    if (Array.isArray(value)) return value;
    if (!value) return [];
    try { return JSON.parse(value); } catch (_) { return []; }
  };
  const draftPayments = (orderJson.OrderPayments || []).map(payment => ({
    method: payment.payment_method,
    amount: payment.amount,
    depositId: payment.deposit_id || undefined
  }));
  const depositItems = parseJson(order.deposit_items);
  if (depositItems.length > 0) {
    draftPayments.push({
      method: '定金',
      amount: depositItems[0].amount,
      depositId: depositItems[0].depositId || depositItems[0].deposit_id || undefined
    });
  }
  ctx.request.body = {
    orderId: order.order_id,
    storeId: order.store_id,
    customerName: order.customer_name,
    customerPhone: order.customer_phone,
    customerSource: order.customer_source,
    invoiceStatus: order.invoice_status || '不开票',
    items: (orderJson.OrderItems || []).map(item => ({
      productId: item.product_id,
      productName: item.product_name,
      pnCode: item.pn_code,
      snCode: item.sn_code,
      snId: item.sn_id,
      supplierId: item.supplier_id,
      supplierName: item.supplier_name,
      salePrice: item.sale_price,
      quantity: item.quantity,
      subtotal: item.subtotal,
      useGovSubsidy: item.use_gov_subsidy,
      useEduSubsidy: item.use_edu_subsidy,
      useSalesReport: item.use_sales_report,
      selectedResourceTypes: parseJson(item.selected_resource_types)
    })),
    payments: draftPayments,
    nationalSubsidy: order.national_subsidy,
    educationSubsidy: order.education_subsidy,
    discountAmount: order.discount_amount,
    ...(order.shipment_freight ? { shipmentFreight: order.shipment_freight } : {}),
    remark: order.remark
  };
  return create(ctx);
}

async function deleteSalesDraft(ctx) {
  const { orderId } = ctx.params;
  const user = ctx.state.user;
  await sequelize.transaction(async transaction => {
    const order = await Order.findOne({
      where: { order_id: orderId, is_deleted: 0 },
      transaction,
      lock: transaction.LOCK.UPDATE
    });
    if (!order) ctx.throw(404, '销售订单不存在');
    assertStoreVisible(order.store_id, user);
    if (order.order_status !== 'draft') ctx.throw(400, '只有销售订单草稿可以删除');
    if (!canEditSalesDraft(user, order)) ctx.throw(403, '只有草稿创建人、店长或管理员可以删除');
    await order.update({ is_deleted: 1, update_time: new Date() }, { transaction });
    await recordBusinessAction({
      businessType: 'sales_order',
      businessId: order.order_id,
      businessNo: order.order_no,
      action: 'deleted',
      fromStatus: 'draft',
      toStatus: 'deleted',
      user,
      transaction
    });
  });
  ctx.body = { code: 0, message: '销售订单草稿已删除', orderId };
}

/**
 * 订单详情
 */
async function detail(ctx) {
  const { orderId } = ctx.params;

  const order = await Order.findByPk(orderId, {
    include: [
      { model: Store },
      {
        model: Staff,
        as: 'Applicant',
        attributes: ['staff_id', 'name', 'role_code', 'store_id', 'distributor_id'],
        required: false,
        include: [
          { model: Store, as: 'Store', attributes: ['store_id', 'name'], required: false },
          { model: Distributor, attributes: ['distributor_id', 'name'], required: false }
        ]
      },
      { model: OrderItem, include: [{ model: Product, attributes: ['product_id', 'need_sn', 'category'] }] },
      { model: OrderPayment, include: [{ model: DepositOrder }] },
      { model: OrderSupplement, as: 'supplements', where: { is_deleted: 0 }, required: false },
      {
        model: OrderGrossProfit,
        as: 'grossProfitSnapshot',
        attributes: ['freight_cost_amount', 'supplement_details', 'snapshot_status', 'product_pricing_details'],
        required: false
      },
      { model: DepositRedemption, as: 'depositRedemptions' },
      { model: OrderAttachment }
    ]
  });

  if (!order) {
    ctx.throw(404, '订单不存在');
  }

  await assertSalesOrderVisible(order, ctx.state.user);
  if (String(ctx.query.trace || '') === '1') {
    const orderData = order.toJSON();
    if (!canViewSnTraceReference(ctx.state.user, {
      store_id: order.store_id,
      distributor_id: orderData.Store?.distributor_id,
      creator_names: [order.create_user]
    })) {
      ctx.throw(403, '无权查看该销售原始订单');
    }
  }

  let result = order.toJSON();
  result.saveRevision = saveContract.revision(order, order.OrderItems || [], order.OrderPayments || []);
  const grossProfitSnapshot = result.grossProfitSnapshot || {};
  let grossProfitDetails = grossProfitSnapshot.supplement_details;
  if (typeof grossProfitDetails === 'string') {
    try {
      grossProfitDetails = JSON.parse(grossProfitDetails);
    } catch (_) {
      grossProfitDetails = [];
    }
  }
  result.freight_cost_amount = Number(grossProfitSnapshot.freight_cost_amount || 0);
  result.freight_cost_details = Array.isArray(grossProfitDetails)
    ? grossProfitDetails.filter(item => item?.source === 'freight_cost')
    : [];
  const dailyReceipts = await getOrderDailyReceiptTotals(order.order_id);
  result.direct_receipt_amount = dailyReceipts.customerReceiptAmount;
  result.policy_subsidy_receivable_amount = dailyReceipts.policySubsidyAmount;
  result.daily_receipt_details = dailyReceipts.customerDetails;
  result.coupon_refund_notice = dailyReceipts.hasCoupon ? '优惠券由原平台退回，门店只退其他实收款' : '';
  result.coupon_receivable_details = dailyReceipts.couponDetails;
  result.approval_stage = salesApprovalStageFromStatus(result.order_status);
  result.approval_stage_label = salesApprovalStageLabel(result.order_status);
  const supplements = Array.isArray(result.supplements) ? result.supplements : [];
  result.supplement_count = supplements.length;
  result.supplement_total = getSupplementNetAmount(supplements);
  const items = (result.OrderItems || []).map(item => ({
    ...item,
    category: item.category || item.Product?.category || '',
    gov_subsidy_eligible: isGovSubsidyEligibleCategory(item.category || item.Product?.category)
  }));
  result.OrderItems = items;
  const snCodes = items.map(item => item.sn_code).filter(Boolean);
  if (snCodes.length > 0) {
    const snRows = await ProductSn.findAll({
      where: { sn_code: { [Op.in]: snCodes } },
      attributes: ['sn_id', 'product_id', 'sn_code', 'pn_code', 'inventory_type', 'tax_type', 'status'],
      raw: true
    });
    const snMap = new Map(snRows.map(sn => [`${sn.pn_code || ''}|${sn.sn_code}`, sn]));
    const snProductIds = [...new Set(snRows.map(sn => sn.product_id).filter(Boolean))];
    const snProducts = snProductIds.length
      ? await Product.findAll({
          where: { product_id: { [Op.in]: snProductIds }, is_deleted: 0 },
          attributes: ['product_id', 'category'],
          raw: true
        })
      : [];
    const categoryByProductId = new Map(snProducts.map(product => [String(product.product_id), product.category]));
    const summaryMap = await summariesForSns(snRows);
    result.OrderItems = items.map(item => {
      const sn = snRows.find(row => item.sn_id && String(row.sn_id) === String(item.sn_id) && String(row.product_id) === String(item.product_id))
        || (!item.sn_id && snMap.get(`${item.pn_code || ''}|${item.sn_code}`));
      const category = item.category || item.Product?.category || categoryByProductId.get(String(sn?.product_id || '')) || '';
      return {
        ...item,
        category,
        gov_subsidy_eligible: item.gov_subsidy_eligible || isGovSubsidyEligibleCategory(category),
        pn_code: item.pn_code || sn?.pn_code || '',
        sn_code: item.sn_code || '',
        inventory_type: item.inventory_type || sn?.inventory_type || '',
        inventory_status: item.inventory_status || sn?.status || '',
        inventory_status_label: ({
          reserved: '已占用',
          occupied: '已占用',
          sold: '已销售',
          return_pending: '退单待入库',
          in_stock: '在库'
        })[String(sn?.status || '').toLowerCase()] || (sn?.status || ''),
        resource_summary: sn ? summaryMap.get(sn.sn_id) : null
      };
    });
  }
  result = applyFrozenCostDisplay(result, canSeeCost(ctx.state.user) ? grossProfitSnapshot : null);
  const foundationRows = await require('../inventory/foundation').salesBasis(order,
    (result.OrderItems || items).map(item => ({ itemId: item.item_id, productId:item.product_id, snId:item.sn_id, snCode:item.sn_code })), null);
  const foundationByItem = new Map(foundationRows.map(line => [String(line.itemId), line.inventoryFoundation]));
  const detailItems = result.OrderItems || items;
  const detailProductIds = [...new Set(detailItems.map(item => item.product_id).filter(Boolean))];
  const detailProducts = detailProductIds.length ? await Product.findAll({
    where: { product_id: detailProductIds },
    attributes: ['product_id', 'category_id', 'category_path_legacy', 'need_sn', 'gross_profit_cost_mode'],
    raw: true
  }) : [];
  const detailCategories = detailProducts.some(product => product.category_id)
    ? await require('../../models').ProductCategory.findAll({ attributes: ['category_id', 'parent_id', 'name'], raw: true })
    : [];
  const detailProductById = new Map(detailProducts.map(product => [String(product.product_id), product]));
  const detailCategoryById = new Map(detailCategories.map(category => [String(category.category_id), category]));
  const { salesCostPolicy, hasZeroPurchaseCost } = require('./serviceCostPolicy');
  const { usesCompanyPriceWithoutPurchaseTax } = require('./purchaseVat');
  result.OrderItems = detailItems.map(item => {
    const basis = { ...foundationByItem.get(String(item.item_id)) };
    const product = detailProductById.get(String(item.product_id));
    const policy = salesCostPolicy(item.pn_code, product, detailCategoryById);
    const purchaseTaxDisplay = {
      salesCostPolicy: policy,
      isNonSnProduct: product?.need_sn != null && Number(product.need_sn) === 0,
      snCode: item.sn_code,
      isCompanyPriced: (basis.basisId ? basis.costMode : product?.gross_profit_cost_mode) === 'COMPANY_PRICE'
    };
    if (hasZeroPurchaseCost(purchaseTaxDisplay)) {
      basis.invoiceTypeLabel = '不适用（零采购成本服务）';
    } else if (basis.status === 'pending' && !order.archive_time && usesCompanyPriceWithoutPurchaseTax(purchaseTaxDisplay)) {
      basis.invoiceTypeLabel = '采购票税待核实（不影响归档）';
    }
    if (!canSeeCost(ctx.state.user)) { delete basis.purchaseCost; delete basis.companyPrice; delete basis.source; }
    return { ...item, inventory_foundation: basis };
  });
  // Pricing details are internal display inputs, not an additional cost API.
  if (result.grossProfitSnapshot) delete result.grossProfitSnapshot.product_pricing_details;
  if (canSeeCost(ctx.state.user) && ['draft', '未归档', 'pending_approval', 'pending_store_approval', 'pending_distributor_approval'].includes(String(order.order_status))) {
    const { snapshot: preview, pending } = await readCostSnapshot(order.order_id, { final: false });
    result = pending ? applyPendingCost(result, pending) : applyCostPreview(result, preview);
  }
  if (!canSeeCost(ctx.state.user)) {
    result.OrderItems = (result.OrderItems || items).map(item => {
      const sanitized = { ...item };
      delete sanitized.original_inventory_cost;
      delete sanitized.original_pickup_price;
      delete sanitized.current_pickup_price_at_sale;
      return sanitized;
    });
  }

  result.action_logs = await listBusinessActions('sales_order', order.order_id);
  result.negative_profit_bearer = result.action_logs.find(log => log.action === 'approved_and_archived' && log.detail?.negativeProfitBearer)?.detail.negativeProfitBearer || null;

  ctx.body = result;
}

const mallReportInflight = new Map();

async function executeMallReport(order, user) {
  if (!['已归档', 'completed', 'archived'].includes(String(order.order_status || ''))) {
    const error = new Error('只有已归档订单可以上报商场');
    error.status = 400;
    throw error;
  }
  // 同时具备状态和时间才代表后端已经收到商场成功响应。旧数据只有状态时允许重新上报。
  if (order.mall_report_status === 'reported' && order.mall_report_time) {
    return { orderNo: order.order_no, status: 'reported', reportTime: order.mall_report_time, repeated: true };
  }

  const previousMallStatus = order.mall_report_status || '';
  let mallResult = null;
  if (String(order.store_id) === String(guanghuanConfig.storeId)) {
    const fullOrder = await Order.findByPk(order.order_id, {
      include: [{ model: OrderItem }, { model: OrderPayment }]
    });
    if (!fullOrder) {
      const error = new Error('订单不存在');
      error.status = 404;
      throw error;
    }
    try {
      mallResult = await guanghuanClient.reportOrder(fullOrder);
      console.info(`[GuanghuanSync] order=${order.order_no} code=${mallResult.code}`);
    } catch (error) {
      console.error(`[GuanghuanSync] order=${order.order_no} failed=${error.code || error.message}`);
      error.status = error.status || 502;
      throw error;
    }
  }

  const reportTime = new Date();
  await sequelize.transaction(async transaction => {
    await order.update({
      mall_report_status: 'reported',
      mall_report_time: reportTime,
      mall_report_staff_id: user.staffId || null,
      mall_report_staff_name: user.name || user.phone || ''
    }, { transaction });
    await recordBusinessAction({
      businessType: 'sales_order',
      businessId: order.order_id,
      businessNo: order.order_no,
      action: 'mall_reported',
      fromStatus: previousMallStatus,
      toStatus: 'reported',
      user,
      comment: mallResult ? `重庆光环接口返回成功（${mallResult.code}）` : '订单已标记为商场上报',
      transaction
    });
  });
  return { orderNo: order.order_no, status: 'reported', reportTime };
}

async function syncOrderToMall(order, user) {
  const key = String(order.order_id);
  if (mallReportInflight.has(key)) return mallReportInflight.get(key);
  const running = executeMallReport(order, user).finally(() => mallReportInflight.delete(key));
  mallReportInflight.set(key, running);
  return running;
}

/**
 * 上报成功后才写入 reported；重庆光环门店会先调用商场接口。
 */
async function reportToMall(ctx) {
  const user = ctx.state.user;
  if (!isStoreManagerAccount(getUserRoles(user))) ctx.throw(403, '只有店长账号可以上报商场');
  const order = await Order.findByPk(ctx.params.orderId);
  if (!order) ctx.throw(404, '订单不存在');
  await assertSalesOrderVisible(order, user);
  const result = await syncOrderToMall(order, user);
  ctx.body = {
    code: 0,
    message: result.repeated ? '订单已上报商场' : '订单上报商场成功',
    data: result
  };
}

async function archiveSalesOrderEffects(order, transaction, { inventoryAlreadyReserved = false, user } = {}) {
  await require('../finance/shipmentFreight').archiveOrderFreight(order, user, transaction);
  await validateAndDeductInventoryForArchive(order, transaction, {
    inventoryReserved: inventoryAlreadyReserved
  });
  await redeemReservedDepositsForOrder(order, transaction);
  const items = await OrderItem.findAll({ where: { order_id: order.order_id }, transaction });
  await alignOrderSubsidyRights(order, items, transaction);
  await lockSaleRights(order, items, transaction);
  await calculateSalesSettlementCosts(order, transaction);
  await finishSaleRights(order, items, transaction);
  const refreshedItems = await OrderItem.findAll({ where: { order_id: order.order_id }, transaction });
  await triggerSaleResourceBenefits(order, refreshedItems, transaction);
  await createSaleResourceTasks(order, refreshedItems, transaction);
}

async function returnSalesOrderToDraftAfterApproval(order, transaction, user, previousStatus, comment, action) {
  if (order.inventory_reserved) {
    await releaseReservedInventoryForOrder(order, transaction);
  }
  const items = await OrderItem.findAll({ where: { order_id: order.order_id }, transaction });
  await releaseSaleRights(order, items, transaction);
  await releaseOrderCareCredit(order.order_id, transaction);
  await releaseDepositRedemptionForOrder(order, transaction, '审批处理后退回草稿');
  const now = new Date();
  const actorName = user.name || user.phone || String(user.staffId || '');
  await order.update({
    order_status: 'draft',
    inventory_reserved: 0,
    approve_user: actorName,
    approve_time: now,
    approve_comment: comment || '',
    update_time: now
  }, { transaction });
  await recordBusinessAction({
    businessType: 'sales_order',
    businessId: order.order_id,
    businessNo: order.order_no,
    action: 'approval_returned_to_draft',
    fromStatus: previousStatus,
    toStatus: 'draft',
    user,
    comment: comment || `审批人已${action === 'approve' ? '通过' : '拒绝'}，订单退回草稿`,
    transaction
  });
}

/**
 * 审批通过后自动归档。
 */
async function approve(ctx) {
  const { orderId } = ctx.params;
  const user = ctx.state.user;

  const order = await Order.findByPk(orderId);
  if (!order) ctx.throw(404, '订单不存在');
  assertStoreVisible(order.store_id, user);
  const approvalStage = salesApprovalStageFromStatus(order.order_status);
  if (!approvalStage) {
    ctx.throw(400, '该订单无需审批');
  }


  const previousStatus = order.order_status;
  const approveTime = new Date();
  await sequelize.transaction(async (transaction) => {
    const lockedOrder = await Order.findByPk(orderId, {
      transaction,
      lock: transaction.LOCK.UPDATE
    });
    const lockedStage = salesApprovalStageFromStatus(lockedOrder?.order_status);
    if (!lockedOrder || !lockedStage || lockedStage !== approvalStage) {
      ctx.throw(409, '订单审批状态已发生变化，请刷新后重试');
    }
    if (!await advanceApproval(ctx, 'sales_order_negative_gross_profit', lockedOrder, transaction, 'approve', ctx.request.body?.comment || '')) return;
    if (ctx.state.businessApproval?.returnedToDraft) {
      await returnSalesOrderToDraftAfterApproval(
        lockedOrder,
        transaction,
        user,
        previousStatus,
        ctx.request.body?.comment || '',
        'approve'
      );
      return;
    }
    const { readBearer, freezeBearer } = require('./negativeProfitBearer');
    const bearer = readBearer(ctx.request.body?.negativeProfitBearer);
    await archiveSalesOrderEffects(lockedOrder, transaction, {
      user,
      inventoryAlreadyReserved: Number(lockedOrder.inventory_reserved || 0) === 1
    });
    await lockedOrder.update({
      order_status: '已归档',
      archive_time: lockedOrder.archive_time || approveTime,
      inventory_reserved: 0,
      approve_user: user.name || user.phone || String(user.staffId || ''),
      approve_time: approveTime,
      approve_comment: '经销商总权限审批通过',
      remark: (lockedOrder.remark || '') + '\n经销商总权限审批通过，已归档',
      update_time: approveTime
    }, { transaction });
    await require('../customerOps/service').snapshotOrder(lockedOrder, transaction);
    const snapshot = await calculateAndSaveOrderGrossProfit(lockedOrder.order_id, {
      transaction,
      calculatedBy: user.name || 'system',
      force: true,
      final: true
    });
    const negativeProfitBearer = freezeBearer(bearer, snapshot, lockedOrder);
    await require('./negativeProfitTransfer').post({ order: lockedOrder, snapshot,
      bearer: negativeProfitBearer, user, transaction });
    await recordBusinessAction({
      businessType: 'sales_order', businessId: lockedOrder.order_id, businessNo: lockedOrder.order_no,
      action: 'approved_and_archived', fromStatus: previousStatus, toStatus: '已归档', user,
      comment: `经销商总权限审批通过，${bearer.label}`,
      detail: { negativeProfitBearer }, transaction
    });
    await require('./snSalesBonus').freezeOrder(lockedOrder, transaction);
    await activateOrderCareCredit(lockedOrder, transaction);
    await createProductSettlementOrder({
      orderId: lockedOrder.order_id,
      transaction,
      createdBy: user.name || user.phone || 'system'
    });
  });

  if (ctx.state.businessApproval?.status === 'pending') return;
  if (ctx.state.businessApproval?.status === 'approved') {
    syncToDailyStatement(orderId, order.store_id).catch(err => console.error('[DailySync] archive error:', err.message));
    ctx.body = { code: 0, status: '已归档', approvalStage: '', message: '经销商总权限审批通过，订单已自动归档' };
    return;
  }
  if (ctx.state.businessApproval?.returnedToDraft) {
    ctx.body = {
      code: 0,
      status: 'draft',
      approvalStage: '',
      message: '审批已结束，订单已退回草稿，可修改后重新提交'
    };
    return;
  }
  ctx.body = {
    code: 0,
    status: SALES_APPROVAL_STATUSES.distributor,
    approvalStage: 'distributor',
    message: '店长初审通过，已进入经销商总权限复审'
  };
}

/**
 * 审批拒绝
 */
async function reject(ctx) {
  const { orderId } = ctx.params;
  const user = ctx.state.user;

  const order = await Order.findByPk(orderId);
  if (!order) ctx.throw(404, '订单不存在');
  assertStoreVisible(order.store_id, user);
  const approvalStage = salesApprovalStageFromStatus(order.order_status);
  if (!approvalStage) {
    ctx.throw(400, '该订单无需审批');
  }


  const { reason } = ctx.request.body;
  const previousStatus = order.order_status;

  await sequelize.transaction(async (transaction) => {
    const approveTime = new Date();
    const lockedOrder = await Order.findByPk(orderId, {
      transaction,
      lock: transaction.LOCK.UPDATE
    });
    const lockedStage = salesApprovalStageFromStatus(lockedOrder?.order_status);
    if (!lockedOrder || !lockedStage || lockedStage !== approvalStage) {
      ctx.throw(409, '订单审批状态已发生变化，请刷新后重试');
    }
    if (!await advanceApproval(ctx, 'sales_order_negative_gross_profit', lockedOrder, transaction, 'reject', reason || '')) return;
    if (ctx.state.businessApproval?.returnedToDraft) {
      await returnSalesOrderToDraftAfterApproval(lockedOrder, transaction, user, previousStatus, reason || '', 'reject');
      return;
    }
    if (lockedOrder.inventory_reserved) {
      await releaseReservedInventoryForOrder(lockedOrder, transaction);
    }
    const items = await OrderItem.findAll({ where: { order_id: lockedOrder.order_id }, transaction });
    await releaseSaleRights(lockedOrder, items, transaction);
    await releaseOrderCareCredit(lockedOrder.order_id, transaction);
    await releaseDepositRedemptionForOrder(lockedOrder, transaction, '订单审批拒绝');
    await lockedOrder.update({
      order_status: '未归档',
      inventory_reserved: 0,
      approve_user: user.name || user.phone || String(user.staffId || ''),
      approve_time: approveTime,
      approve_comment: reason || '',
      remark: (lockedOrder.remark || '') + `\n${approvalStage === 'store' ? '店长初审拒绝' : '经销商总权限复审拒绝'}: ` + (reason || '无'),
      update_time: approveTime
    }, { transaction });
    await recordBusinessAction({
      businessType: 'sales_order',
      businessId: lockedOrder.order_id,
      businessNo: lockedOrder.order_no,
      action: approvalStage === 'store' ? 'store_approval_rejected' : 'distributor_approval_rejected',
      fromStatus: previousStatus,
      toStatus: '未归档',
      user,
      comment: reason || '',
      transaction
    });
  });

  if (ctx.state.businessApproval?.status === 'pending') return;
  if (ctx.state.businessApproval?.returnedToDraft) {
    ctx.body = {
      code: 0,
      status: 'draft',
      approvalStage: '',
      message: '审批已结束，订单已退回草稿，可修改后重新提交'
    };
    return;
  }
  ctx.body = {
    code: 0,
    status: '未归档',
    approvalStage: '',
    message: `${approvalStage === 'store' ? '店长初审' : '经销商总权限复审'}已拒绝，订单退回未归档，可修改后重新归档`
  };
}

/**
 * 更新订单
 */
const displaySale = require('../purchase/displaySale');

async function runArchive(order, transaction, user, data) {
  const archiveAt = new Date();
  let archivedNow=false, archivePendingApproval=false, archiveGrossProfitAmount=null;
  // 归档点击阶段先完成库存和资源权益校验。负毛利订单还要预占库存、锁定权益，
  // 校验通过后才能进入审批，避免审批期间库存或国补资格被其他订单占用。
  const alreadyReserved = Number(order.inventory_reserved || 0) === 1;
  await validateAndDeductInventoryForArchive(order, transaction, { deduct: false, inventoryReserved: alreadyReserved });
  await require('./lateReceipt').reconcile(order, salesStock, transaction, { archive: true });
  const archiveItems = await OrderItem.findAll({ where: { order_id: order.order_id }, transaction });
  await alignOrderSubsidyRights(order, archiveItems, transaction);
  await lockSaleRights(order, archiveItems, transaction);
  const grossProfitSnapshot = await calculateAndSaveOrderGrossProfit(order.order_id, {
    transaction,
    calculatedBy: user?.name || 'system',
    force: true,
    final: false,
    requireComplete: true,
    pricingAt: archiveAt
  });
  archiveGrossProfitAmount = Number(grossProfitSnapshot?.gross_profit_amount || 0);

  if (archiveGrossProfitAmount < 0) {
    if (Number(order.inventory_reserved || 0) !== 1) {
      await reserveInventoryForOrder(order, transaction);
      order.inventory_reserved = 1;
    }
    data.order_status = SALES_APPROVAL_STATUSES.store;
    data.status = SALES_APPROVAL_STATUSES.store;
    data.inventory_reserved = 1;
    data.approve_user = null;
    data.approve_time = null;
    data.approve_comment = null;
    archivePendingApproval = true;
  } else {
    await archiveSalesOrderEffects(order, transaction, { inventoryAlreadyReserved: alreadyReserved, user });
    data.order_status = '已归档';
    data.status = '已归档';
    data.archive_time = archiveAt;
    data.inventory_reserved = 0;
    archivedNow = true;
  }
  return {archivedNow,archivePendingApproval,archiveGrossProfitAmount};
}

async function finishArchive(order, transaction, user) {
  const orderId=order.order_id;
  await require('./snSalesBonus').freezeOrder(order, transaction);
  await require('../customerOps/service').snapshotOrder(order, transaction);
  await calculateAndSaveOrderGrossProfit(order.order_id, {
    transaction,
    calculatedBy: user?.name || 'system',
    force: true,
    final: true
  });
  await activateOrderCareCredit(order, transaction);
  await createProductSettlementOrder({
    orderId: order.order_id,
    transaction,
    createdBy: user?.name || user?.phone || 'system'
  });
}

async function resumeDisplaySale(order,user,transaction) {
  if (order.order_status!==displaySale.WAIT) throw new Error('订单没有待确认的铺货采购');
  await order.update({order_status:'未归档'},{transaction});
  const data={update_time:new Date()};
  const result=await runArchive(order,transaction,user,data);
  delete data.status;
  await order.update(data,{transaction});
  await require('../customerOps/service').reconcileOrder(order,transaction);
  await recordBusinessAction({businessType:'sales_order',businessId:order.order_id,businessNo:order.order_no,
    action:result.archivedNow?'archived':'archive_pending_approval',fromStatus:displaySale.WAIT,
    toStatus:order.order_status,user,transaction});
  if (result.archivedNow) {
    await finishArchive(order,transaction,user);
    transaction.afterCommit(()=>{syncToDailyStatement(order.order_id,order.store_id).catch(err=>console.error('[DailySync]',err.message));});
  }
  return order.order_status;
}

async function update(ctx) {
  if (isMallReportViewer(getUserRoles(ctx.state.user))) {
    ctx.throw(403, '商场查询账号只读，不能修改订单');
  }
  const { orderId } = ctx.params;
  const data = Object.assign({}, ctx.request.body, normalizeOrderExtendedFields(ctx.request.body || {}));

  const order = await Order.findByPk(orderId);
  if (!order) {
    ctx.throw(404, '订单不存在');
  }

  await assertSalesOrderVisible(order, ctx.state.user);
  const requestedMallStatus = data.mall_report_status ?? data.mallReportStatus;
  const hasMallReportField = requestedMallStatus !== undefined
    || data.mall_report_time !== undefined || data.mallReportTime !== undefined
    || data.mall_report_staff_id !== undefined || data.mallReportStaffId !== undefined
    || data.mall_report_staff_name !== undefined || data.mallReportStaffName !== undefined;
  if (hasMallReportField) {
    if (requestedMallStatus !== 'reported') ctx.throw(400, '商场上报状态不能通过订单编辑修改');
    if (!isStoreManagerAccount(getUserRoles(ctx.state.user))) ctx.throw(403, '只有店长账号可以上报商场');
    const result = await syncOrderToMall(order, ctx.state.user);
    ctx.body = {
      code: 0,
      message: result.repeated ? '订单已上报商场' : '订单上报商场成功',
      data: result
    };
    return;
  }
  if (data.order_status===displaySale.WAIT || data.status===displaySale.WAIT) ctx.throw(400,'待采购确认仅可由归档流程触发');
  const previousRemark = order.remark || '';
  if (data.saveContract !== 1 && isSalesApprovalPendingStatus(order.order_status)) {
    ctx.throw(400, '待审批订单不能直接修改或归档，请先审批或拒绝');
  }
  if (isSalesApprovalPendingStatus(data.order_status || data.status)) {
    ctx.throw(400, '负毛利审批必须由归档流程触发');
  }
  if (data.auxiliary_sales_list) {
    data.auxiliary_sales_list = data.auxiliary_sales_list.filter(item => (
      String(item.staffId || '') !== String(order.create_staff_id || '')
    ));
  }

  const nextStatus = data.order_status || data.status;
  const previousStatus = order.order_status;
  if (data.auxiliary_sales_list || (isArchiveStatus(nextStatus) && !isArchiveStatus(previousStatus))) {
    const people = data.auxiliary_sales_list || normalizeAuxiliarySalesList(order.auxiliary_sales_list);
    data.auxiliary_sales_list = await validateAuxiliarySales(ctx, people);
  }
  const originalStoreId = order.store_id;
  if (isCancelStatus(nextStatus) && !isCancelStatus(previousStatus) && !isVoidableSalesOrder(previousStatus)) {
    if (String(previousStatus || '').trim() === 'draft') ctx.throw(400, '当前订单是草稿，请通过删除草稿处理');
    if (isArchiveStatus(previousStatus)) ctx.throw(400, '已归档订单请使用退单流程');
    ctx.throw(400, '当前订单状态不支持作废，请刷新后核对订单状态');
  }
  if (isArchiveStatus(nextStatus) && isSalesReturnInProgressStatus(previousStatus)) {
    ctx.throw(400, `订单当前处于${getSalesReturnStatusLabel(previousStatus)}，不能再次归档`);
  }
  let savedResponse = null;
  let saveToken = null;
  let replayed = false;
  let archivedNow = false;
  let archivePendingApproval = false;
  let archiveGrossProfitAmount = null;
  await sequelize.transaction(async (transaction) => {
    const hasItemsPayload = hasOrderItemsPayload(data);
    await order.reload({ transaction, lock: transaction.LOCK.UPDATE });
    if (data.shipment_freight !== undefined && (order.archive_time || isArchiveStatus(order.order_status))) {
      ctx.throw(409, '已归档运费请通过运费对账调整');
    }
    if (Number(order.is_deleted) === 1) ctx.throw(404, '销售订单不存在');
    if (order.store_id !== originalStoreId) ctx.throw(409, '订单门店已变化，请刷新后重试');
    saveToken = await saveContract.begin(saveModels, order, ctx.request.body || {}, ctx.state.user, transaction);
    if (saveToken?.replay) { savedResponse = saveToken.replay; replayed = true; return; }
    if (isSalesApprovalPendingStatus(order.order_status)) ctx.throw(400, '待审批订单不能直接修改，请先审批或拒绝');
    if (order.order_status===displaySale.WAIT) ctx.throw(409,'铺货采购审批中，暂不能编辑或重复归档');
    if (order.order_status !== previousStatus) ctx.throw(409, '订单状态已变化，请刷新后重试');
    const profitInputs=require('./grossProfitInputs');
    const previousProfitInputs=profitInputs.hasPayload(data,hasItemsPayload)?await profitInputs.capture(order,transaction):null;
    const releasedReservedOrderItems = hasItemsPayload && Number(order.inventory_reserved || 0) === 1;

    // 商品列表是当前状态的权威来源。只要本次带了商品列表，先释放旧占用，
    // 再同步明细；普通未归档订单随后重新占用，归档/作废则由各自流程继续处理。
    if (releasedReservedOrderItems) {
      await releaseReservedInventoryForOrder(order, transaction);
      data.inventory_reserved = 0;
      order.inventory_reserved = 0;
    }
    await syncOrderItemsFromPayload(order, data, transaction);
    const hasDepositPayload = ['depositItems', 'deposit_items', 'deposits', 'deposit_deduction_total', 'depositDeductionTotal'].some(key => data[key] !== undefined)
      || (Array.isArray(data.payments) && data.payments.some(isDepositPayment));
    if (hasDepositPayload) {
      const currentDeposits = normalizeDepositDeductions({ depositItems: selectedResourcesFromJson(order.deposit_items) });
      const requestedDeposits = normalizeDepositDeductions(data);
      const fingerprint = rows => JSON.stringify(rows.map(item => [String(item.depositId), money(item.amount)]).sort((a, b) => a[0].localeCompare(b[0])));
      const requestedTotal = money(requestedDeposits.reduce((sum, item) => sum + item.amount, 0));
      const declaredTotal = data.deposit_deduction_total ?? data.depositDeductionTotal ?? requestedTotal;
      if (fingerprint(currentDeposits) !== fingerprint(requestedDeposits)
          || requestedTotal !== money(order.deposit_deduction_total || 0)
          || Number(declaredTotal) !== requestedTotal) {
        ctx.throw(400, '定金抵扣已变化，请通过定金抵扣流程处理');
      }
    }
    const hasMoneyPayload = hasItemsPayload || ['total_amount', 'totalAmount', 'actual_payment', 'actualPayment', 'discount_amount', 'national_subsidy', 'education_subsidy'].some(key => data[key] !== undefined);
    if (hasMoneyPayload || Array.isArray(data.payments)) {
      const lines = await OrderItem.findAll({ where: { order_id: orderId }, transaction });
      const totals = saveContract.orderTotals(lines, {
        discount: data.discount_amount ?? order.discount_amount ?? 0,
        nationalSubsidy: data.national_subsidy ?? order.national_subsidy ?? 0,
        educationSubsidy: data.education_subsidy ?? order.education_subsidy ?? 0,
        deposit: order.deposit_deduction_total || 0
      });
      data.total_amount = totals.totalAmount;
      data.actual_payment = totals.actualPayment;
    }
    if (Array.isArray(data.payments)) {
      const payments = data.payments.filter(payment => !isDepositPayment(payment));
      // Deposit reservation remains owned by its existing workflow.
      const collected = money(payments.filter(payment => !isPolicySubsidyReceivable(payment)).reduce((sum, payment) => sum + Number(payment.amount || 0), 0));
      if (Math.abs(collected - data.actual_payment) > 0.01) ctx.throw(400, '收款金额与订单实付金额不一致');
      const previousCouponPayments = await OrderPayment.findAll({ where: { order_id: orderId }, transaction, raw: true });
      await OrderPayment.destroy({ where: { order_id: orderId }, transaction });
      for (const payment of payments) {
        await OrderPayment.create({ order_id: orderId, payment_method: payment.method || payment.payment_method,
          coupon_snapshot: await require('./couponPricing').paymentSnapshot(payment, order.store_id, transaction, previousCouponPayments),
          amount: saveContract.numberInput(payment.amount, '收款金额') }, { transaction });
      }
    }
    if (releasedReservedOrderItems && !isArchiveStatus(nextStatus) && !isCancelStatus(nextStatus)) {
      await reserveInventoryForOrder(order, transaction);
      data.inventory_reserved = 1;
    }

    if (isArchiveStatus(nextStatus) && !isArchiveStatus(order.order_status)) {
      // 先把本次修改后的订单字段落入事务，毛利判断必须基于当前状态。
      const archiveOrderFields = { ...data };
      delete archiveOrderFields.status;
      delete archiveOrderFields.order_status;
      await order.update(archiveOrderFields, { transaction });

      const purchaseNo=await displaySale.start(order,ctx.state.user,transaction);
      if (purchaseNo) {
        await order.update({order_status:displaySale.WAIT,update_time:new Date()},{transaction});
        savedResponse=await saveContract.finish(saveModels,order,ctx.request.body || {},ctx.state.user,transaction,saveToken,
          {status:displaySale.WAIT,pendingPurchase:true,purchaseNo,message:'已发起铺货采购，等待审批'});
        return;
      }
      ({archivedNow,archivePendingApproval,archiveGrossProfitAmount}=await runArchive(order,transaction,ctx.state.user,data));
    } else if (isCancelStatus(nextStatus) && !isCancelStatus(order.order_status)) {
      if (order.inventory_reserved && !releasedReservedOrderItems) {
        await releaseReservedInventoryForOrder(order, transaction);
      }
      const items = await OrderItem.findAll({ where: { order_id: order.order_id }, transaction });
      await releaseSaleRights(order, items, transaction);
      await releaseOrderCareCredit(order.order_id, transaction);
      await releaseDepositRedemptionForOrder(order, transaction, '订单取消');
      data.inventory_reserved = 0;
    }

    const finalOrderData = { ...data };
    delete finalOrderData.status;
    if (finalOrderData.order_status === undefined && data.status !== undefined) {
      finalOrderData.order_status = data.status;
    }
    await order.update(finalOrderData, { transaction });
    await require('../customerOps/service').reconcileOrder(order, transaction);
    const statusAfterUpdate = order.order_status;
    if (statusAfterUpdate !== previousStatus) {
      await recordBusinessAction({
        businessType: 'sales_order',
        businessId: order.order_id,
        businessNo: order.order_no,
        action: archivedNow
          ? 'archived'
          : archivePendingApproval
            ? 'archive_pending_approval'
            : isCancelStatus(statusAfterUpdate) ? 'cancelled' : 'status_updated',
        fromStatus: previousStatus,
        toStatus: statusAfterUpdate,
        user: ctx.state.user,
        transaction
      });
    }
    if (data.remark !== undefined && String(data.remark || '') !== String(previousRemark)) {
      await recordBusinessAction({
        businessType: 'sales_order',
        businessId: order.order_id,
        businessNo: order.order_no,
        action: 'remark_updated',
        fromStatus: previousStatus,
        toStatus: statusAfterUpdate,
        user: ctx.state.user,
        comment: '订单备注已更新',
        transaction
      });
    }
    if (archivedNow) {
      await finishArchive(order,transaction,ctx.state.user);
    } else {
      const affectsGrossProfit = previousProfitInputs!==null&&(!isArchiveStatus(order.order_status)||previousProfitInputs!==await profitInputs.capture(order,transaction));
      const existingGrossProfit = affectsGrossProfit
        ? await OrderGrossProfit.findOne({
            where: { order_id: order.order_id },
            transaction
          })
        : null;
      if (existingGrossProfit) {
        await calculateAndSaveOrderGrossProfit(order.order_id, {
          transaction,
          calculatedBy: ctx.state.user?.name || 'system',
          force: true,
          final: isArchiveStatus(data.order_status || order.order_status)
        });
      }
    }
    savedResponse = await saveContract.finish(saveModels, order, ctx.request.body || {}, ctx.state.user, transaction, saveToken,
      { status: order.order_status, pendingApproval: archivePendingApproval, negativeGrossProfit: archivePendingApproval,
        grossProfitAmount: archiveGrossProfitAmount, message: '订单已保存' });
  });
  if (replayed || savedResponse?.pendingPurchase) { ctx.body = savedResponse; return; }
  if (archivedNow) {
    syncToDailyStatement(orderId, order.store_id).catch(err => console.error('[DailySync] archive error:', err.message));
  }
  ctx.body = {
    ...savedResponse,
    status: order.order_status,
    approvalStage: salesApprovalStageFromStatus(order.order_status),
    pendingApproval: archivePendingApproval,
    negativeGrossProfit: archivePendingApproval,
    grossProfitAmount: archiveGrossProfitAmount,
    message: archivePendingApproval
      ? `归档校验通过，当前为负毛利（¥${Number(archiveGrossProfitAmount || 0).toFixed(2)}），已进入审批`
      : (archivedNow ? '订单已归档' : '订单更新成功')
  };
}

async function getGrossProfit(ctx) {
  const { orderId } = ctx.params;
  if (!canSeeCost(ctx.state.user)) {
    ctx.throw(403, '无权查看订单毛利');
  }
  const order = await Order.findByPk(orderId);
  if (!order) ctx.throw(404, '订单不存在');
  await assertSalesOrderVisible(order, ctx.state.user);

  const { snapshot, pending } = await readCostSnapshot(orderId, {
    calculatedBy: ctx.state.user?.name || 'system',
    persist: false
  });
  if (pending) {
    ctx.body = { code: 0, data: pending };
    return;
  }
  const adjustments = await loadProfitAdjustments([orderId]);
  const careLines = await careCostDetails(snapshot);
  const careCostAmount = Number(careLines.reduce((sum, line) => sum + Number(line.pricingAmount || 0), 0).toFixed(2));
  const previewResponse = snapshotToResponse(snapshot, order);
  ctx.body = { code: 0, data: {
    ...previewResponse,
    ...presentProfit(previewResponse.grossProfitAmount, adjustments.get(orderId)),
    careCostAmount
  } };
}

async function updateSupplements(ctx) {
  const { orderId } = ctx.params;
  const requestBody = ctx.request.body || {};
  const supplements = requestBody.supplements;
  const expectedSupplementIds = requestBody.expectedSupplementIds ?? requestBody.expected_supplement_ids;
  if (!Array.isArray(supplements)) ctx.throw(400, '补录数据格式不正确');
  if (supplements.length > 50) ctx.throw(400, '单笔订单最多保存50条补录记录');
  if (expectedSupplementIds !== undefined && !Array.isArray(expectedSupplementIds)) {
    ctx.throw(400, '补录版本标识格式不正确');
  }

  const order = await Order.findByPk(orderId);
  if (!order) ctx.throw(404, '订单不存在');
  await assertSalesOrderVisible(order, ctx.state.user);

  const normalized = [];
  for (const item of supplements) {
    const itemId = item.itemId || item.item_id || '';
    const itemName = String(item.itemName || item.item_name || '').trim();
    const amount = money(item.amount);
    if (!itemName) ctx.throw(400, '补录项目名称不能为空');
    if (amount <= 0) ctx.throw(400, `补录项目“${itemName}”金额必须大于0`);

    const dictionaryItem = itemId
      ? await SupplementItem.findByPk(itemId)
      : await SupplementItem.findOne({ where: { name: itemName } });
    if (!dictionaryItem) ctx.throw(400, `补录项目“${itemName}”不存在`);
    normalized.push({
      supplement_id: generateUUID(),
      order_id: order.order_id,
      item_id: dictionaryItem.item_id,
      item_name: dictionaryItem.name,
      amount,
      amount_type: dictionaryItem.amount_type === 'decrease' ? 'decrease' : 'increase',
      content: String(item.content || '').trim().slice(0, 500),
      proof_photo_url: String(item.proofPhotoUrl || item.proof_photo_url || '').trim().slice(0, 1024),
      coupon_code: String(item.couponCode || item.coupon_code || '').trim().slice(0, 128),
      coupon_ocr_text: String(item.couponOcrText || item.coupon_ocr_text || '').trim(),
      create_staff_id: ctx.state.user?.staffId || null,
      create_user: ctx.state.user?.name || '',
      create_time: new Date(),
      update_time: new Date(),
      is_deleted: 0
    });
  }

  let snapshot;
  await sequelize.transaction({ isolationLevel: Transaction.ISOLATION_LEVELS.READ_COMMITTED }, async transaction => {
    // 锁住订单并校验客户端读取的补录版本，避免两个保存请求互相覆盖。
    const lockedOrder = await Order.findByPk(order.order_id, {
      transaction,
      lock: transaction.LOCK.UPDATE
    });
    if (!lockedOrder) ctx.throw(404, '订单不存在');
    if (lockedOrder.order_status===displaySale.WAIT) ctx.throw(409,'铺货采购审批中，不能修改补录');
    await assertNoPendingOrderAdjustment(ctx, order.order_id, transaction);
    const currentSupplements = await OrderSupplement.findAll({
      where: { order_id: order.order_id, is_deleted: 0 },
      attributes: ['supplement_id','item_id','amount','content','proof_photo_url','freight_platform_id','freight_platform_name','express_no'],
      order: [['supplement_id', 'ASC']],
      transaction,
      raw: true
    });
    if (expectedSupplementIds !== undefined) {
      const expectedIds = expectedSupplementIds.map(id => String(id || '').trim()).filter(Boolean).sort();
      const currentIds = currentSupplements.map(item => String(item.supplement_id || '').trim()).filter(Boolean).sort();
      if (expectedIds.length !== currentIds.length || expectedIds.some((id, index) => id !== currentIds[index])) {
        ctx.throw(409, '补录已被其他操作更新，请刷新订单后重试');
      }
    }

    await require('../finance/freightService').applySupplementShipping(normalized, supplements, currentSupplements, transaction);
    await OrderSupplement.update(
      { is_deleted: 1, update_time: new Date() },
      { where: { order_id: order.order_id, is_deleted: 0 }, transaction }
    );
    if (normalized.length) {
      await OrderSupplement.bulkCreate(normalized, { transaction });
    }
    snapshot = await calculateAndSaveOrderGrossProfit(order.order_id, {
      transaction,
      calculatedBy: ctx.state.user?.name || 'system',
      force: true,
      final: isArchiveStatus(lockedOrder?.order_status || order.order_status)
    });
    await recordBusinessAction({
      businessType: 'sales_order',
      businessId: order.order_id,
      businessNo: order.order_no,
      action: 'supplements_updated',
      fromStatus: lockedOrder?.order_status || order.order_status,
      toStatus: lockedOrder?.order_status || order.order_status,
      user: ctx.state.user,
      comment: `金额补录已更新，共${normalized.length}条`,
      transaction
    });
  });

  ctx.body = {
    code: 0,
    message: '金额补录已保存',
    data: {
      supplements: normalized.map(item => ({
        supplementId: item.supplement_id,
        itemId: item.item_id,
        itemName: item.item_name,
        amount: item.amount,
        amountType: item.amount_type,
        content: item.content,
        proofPhotoUrl: item.proof_photo_url,
        couponCode: item.coupon_code,
        freightPlatformId: item.freight_platform_id,
        freightPlatformName: item.freight_platform_name,
        expressNo: item.express_no,
        couponOcrText: item.coupon_ocr_text
      })),
      grossProfit: snapshotToResponse(snapshot, order)
    }
  };
}

async function updateOrderItems(ctx) {
  const data = ctx.request.body || {};
  const orderNo = firstNonEmpty(data, ['orderNo', 'order_no', 'ORDER_NO']);
  const orderId = firstNonEmpty(data, ['orderId', 'order_id', 'ORDER_ID']);

  const where = orderId ? { order_id: orderId } : { order_no: orderNo };
  if (!orderId && !orderNo) {
    ctx.throw(400, '订单编号不能为空');
  }

  const order = await Order.findOne({ where });
  if (!order) {
    ctx.throw(404, '订单不存在');
  }

  await assertSalesOrderVisible(order, ctx.state.user);

  let results = [];
  await sequelize.transaction(async (transaction) => {
    await order.reload({ transaction, lock: transaction.LOCK.UPDATE });
    if (order.order_status===displaySale.WAIT) ctx.throw(409,'铺货采购审批中，不能修改销售明细');
    // 该接口也被历史 orderItemRepair 兼容调用用于单行库存 ID 修复，
    // 不能把单行请求误当成整个页面商品列表而删除其他明细。
    results = await syncOrderItemsFromPayload(order, data, transaction, { replaceAll: false });
    if (data.education_subsidy !== undefined) {
      await order.update({ education_subsidy: data.education_subsidy }, { transaction });
    }
  });

  ctx.body = {
    code: 0,
    message: '订单明细更新成功',
    data: {
      orderId: order.order_id,
      orderNo: order.order_no,
      results
    }
  };
}

/**
 * 销售统计
 */
async function stats(ctx) {
  const { storeId, startDate, endDate } = ctx.query;
  const user = ctx.state.user;

  const whereStore = {};
  if (!user.accessibleStoreIds.includes('*')) {
    whereStore.store_id = user.accessibleStoreIds;
  }
  if (storeId) {
    assertStoreVisible(storeId, user, '无权访问该门店销售统计');
    whereStore.store_id = storeId;
  }

  const stores = await Store.findAll({ where: whereStore });
  const storeIds = stores.map(s => s.store_id);

  const where = {
    is_deleted: 0,
    store_id: storeIds
  };

  if (startDate && endDate) {
    where.create_time = {
      [Op.gte]: new Date(startDate),
      [Op.lte]: new Date(endDate + ' 23:59:59')
    };
  }

  const statsByStore = await Order.findAll({
    where,
    attributes: [
      'store_id',
      [sequelize.fn('COUNT', sequelize.col('order_id')), 'orderCount'],
      [sequelize.fn('SUM', sequelize.col('total_amount')), 'totalAmount'],
      [sequelize.fn('SUM', sequelize.col('actual_payment')), 'actualPayment']
    ],
    include: [{ model: Store, attributes: ['name'] }],
    group: ['store_id'],
    raw: true
  });

  ctx.body = { statsByStore };
}

/**
 * 获取支付方式列表
 */
async function paymentMethods(ctx) {
  if (ctx.query.storeId) return require('../dict/controller').getPaymentMethodsByStore(ctx);
  const methods = await PaymentMethod.findAll({
    where: { status: 1 },
    order: [['sort_order', 'ASC']]
  });
  ctx.body = { code: 0, data: methods.filter(method => !method.coupon_rule), message: '成功' };
}

function buildDepositListOrder() {
  return [
    [literal('CASE WHEN DATE(`DepositOrder`.`create_time`) = CURRENT_DATE() THEN 0 ELSE 1 END'), 'ASC'],
    [literal("CASE WHEN `DepositOrder`.`status` = 'archived' THEN 1 ELSE 0 END"), 'ASC'],
    ['create_time', 'DESC'],
    ['deposit_id', 'DESC']
  ];
}

async function listDeposits(ctx) {
  const { storeId, status, customerPhone, page = 1, pageSize = 20 } = ctx.query;
  const user = ctx.state.user;
  const where = { is_deleted: 0 };

  if (status) where.status = status;
  if (customerPhone) where.customer_phone = { [Op.like]: `%${customerPhone}%` };
  if (storeId) {
    assertStoreVisible(storeId, user, '无权访问该门店定金单');
    where.store_id = storeId;
  } else if (!user.accessibleStoreIds.includes('*')) {
    where.store_id = user.accessibleStoreIds;
  }

  const { count, rows } = await DepositOrder.findAndCountAll({
    where,
    include: [{ model: Store }],
    distinct: true,
    // 定金管理按中国自然日优先：当天记录优先，再按未归档/已归档，
    // 同一分组内按收款时间倒序，避免历史未归档记录长期压在当天记录前面。
    order: buildDepositListOrder(),
    ...paginate({}, { page, pageSize })
  });

  ctx.body = formatPaginatedResult(rows.map(row=>({
    ...(row.toJSON ? row.toJSON() : row), available_amount:getDepositAvailableAmount(row)
  })), { page, pageSize, count });
}

async function createDeposit(ctx) {
  const user = ctx.state.user;
  const {
    storeId, store_id,
    customerName, customerPhone, customerSource,
    amount, remark,
    paymentMethod, payment_method
  } = ctx.request.body;
  const actualStoreId = storeId || store_id || user.storeId || '';
  const depositAmount = money(amount);
  const product = ctx.request.body.reservedProduct ?? ctx.request.body.reserved_product;
  const reservedProduct = typeof product === 'string' ? product.replace(/\r\n?/g, '\n').trim() : '';
  const actualPaymentMethod = String(paymentMethod || payment_method || '').trim();

  if (!actualStoreId) ctx.throw(400, '请选择门店');
  assertStoreVisible(actualStoreId, user, '无权操作该门店定金单');
  if (!reservedProduct) ctx.throw(400, '请填写预定商品');
  if (reservedProduct.length > 300 || /[\x00-\x09\x0b-\x1f\x7f]/.test(reservedProduct)) {
    ctx.throw(400, '预定商品最多300字，请勿输入特殊控制字符');
  }
  if (!customerName || !customerPhone) ctx.throw(400, '请填写客户信息');
  if (depositAmount <= 0) ctx.throw(400, '定金金额必须大于0');
  if (!actualPaymentMethod) ctx.throw(400, '请选择收款方式');
  if (isDepositPayment({ method: actualPaymentMethod }) || isPolicySubsidyReceivable({ method: actualPaymentMethod })) {
    ctx.throw(400, '定金收款不能使用定金抵扣或政策补贴应收');
  }

  const paymentMethodRecord = await PaymentMethod.findOne({
    where: { name: actualPaymentMethod, status: 1 }
  });
  if (!paymentMethodRecord) ctx.throw(400, '收款方式不存在或已停用');

  if (Number(paymentMethodRecord.is_global) !== 1) {
    const { PaymentMethodStore } = require('../../models');
    const storeConfig = await PaymentMethodStore.findOne({
      where: { method_id: paymentMethodRecord.method_id, store_id: actualStoreId }
    });
    if (!storeConfig) ctx.throw(400, '该门店未配置此收款方式');
  }

  const depositId = generateUUID();
  const depositNo = generateBusinessNo('DEP');
  const createTime = new Date();
  createTime.setMilliseconds(0);

  await sequelize.transaction(async transaction => {
    await DepositOrder.create({
      deposit_id: depositId,
      deposit_no: depositNo,
      reserved_product: reservedProduct,
      create_time: createTime,
      store_id: actualStoreId,
      customer_name: customerName,
      customer_phone: customerPhone,
      customer_source: customerSource || '',
      amount: depositAmount,
      payment_method: actualPaymentMethod,
      redeemed_amount: 0,
      refunded_amount: 0,
      status: 'available',
      remark: remark || '',
      create_staff_id: user.staffId,
      create_user: user.name
    }, { transaction });

    await syncDepositToDailyStatement({
      depositId,
      depositNo,
      storeId: actualStoreId,
      customerName,
      paymentMethod: actualPaymentMethod,
      amount: depositAmount
    }, transaction);
  });

  ctx.body = {
    depositId, depositNo, status: 'available', message: '定金已存入客户定金库',
    reservedProduct, amount: depositAmount, createUser: user.name, createTime
  };
}

async function archiveDeposit(ctx) {
  const { depositId } = ctx.params;
  const user = ctx.state.user;

  if (!depositId) ctx.throw(400, '缺少定金单ID');
  const deposit = await DepositOrder.findOne({ where: { deposit_id: depositId, is_deleted: 0 } });
  if (!deposit) ctx.throw(404, '定金单不存在');
  assertDepositStoreVisible(deposit, user);
  if (deposit.status !== 'submitted') {
    ctx.throw(400, '只有已提交的定金单可以归档');
  }

  await deposit.update({
    status: 'archived',
    archive_user: user.name,
    archive_time: new Date(),
    update_time: new Date()
  });

  ctx.body = { message: '定金单已归档' };
}

async function refundDeposit(ctx) {
  const { depositId } = ctx.params;
  const user = ctx.state.user;
  const { amount, reason, refundChoice, refund_choice, refundMethod, refund_method, refundProofUrls, refund_proof_urls, refundBankInfo, refund_bank_info, previousRefundId } = ctx.request.body || {};
  const actualReason = require('../approval/depositRefundDetail').refundReason(reason);
  if (!actualReason) ctx.throw(400, '请填写实际退款原因');
  const refundChoiceValue = String(refundChoice || refund_choice || 'yes');
  const refundMethodValue = String(refundMethod || refund_method || '');
  const refundProofValues = refundProofUrls || refund_proof_urls || [];
  const suppliedBankInfo = String(refundBankInfo || refund_bank_info || '').trim();
  if (!['yes', 'no'].includes(refundChoiceValue)) ctx.throw(400, '退款选项无效');
  if (refundChoiceValue === 'yes' && !['original', 'specified'].includes(refundMethodValue)) ctx.throw(400, '请选择退款方式');
  if (!depositId) ctx.throw(400, '缺少定金单ID');
  await sequelize.transaction(async (transaction) => {
    const previous = previousRefundId && await DepositRefund.findByPk(previousRefundId, { transaction, lock: transaction.LOCK.UPDATE });
    if (previousRefundId && (!previous || previous.deposit_id !== depositId || String(previous.create_staff_id) !== String(user.staffId)
      || !['cancelled', 'rejected'].includes(previous.status))) ctx.throw(409, '该退款申请不可重新提交');
    const reusePrevious = previous && refundChoiceValue === 'yes' && previous.refund_method === refundMethodValue;
    const hasNewProof = Array.isArray(refundProofValues) && refundProofValues.length > 0;
    const oldProof = reusePrevious && !suppliedBankInfo
      ? require('../approval/depositRefundDetail').refundProofUrls(previous.refund_proof_urls) : [];
    const proof = refundChoiceValue === 'no' ? [] : (hasNewProof ? refundProofValues : oldProof);
    const bankInfo = refundChoiceValue === 'yes' && refundMethodValue === 'specified'
      ? suppliedBankInfo || (reusePrevious && !hasNewProof ? previous.refund_bank_info : '') || '' : '';
    if (refundChoiceValue === 'yes' && refundMethodValue === 'original' && !proof.length) ctx.throw(400, '请上传原支付单截图');
    if (refundChoiceValue === 'yes' && refundMethodValue === 'specified' && !bankInfo && !proof.length) ctx.throw(400, '请上传收款截图或填写银行卡信息');

    const deposit = await DepositOrder.findOne({
      where: { deposit_id: depositId, is_deleted: 0 },
      transaction,
      lock: transaction.LOCK.UPDATE
    });
    if (!deposit) ctx.throw(404, '定金单不存在');
    assertDepositStoreVisible(deposit, user);
    assertDepositCreator(deposit, user, '只能退款自己收的定金单');
    if (!['submitted', 'available', 'archived'].includes(deposit.status)) {
      ctx.throw(400, '只有未核销的定金单可以退款');
    }

    const availableAmount = getDepositAvailableAmount(deposit);
    const refundAmount = amount === undefined || amount === null || amount === ''
      ? (previous ? money(previous.amount) : availableAmount)
      : money(amount);
    if (refundAmount <= 0) ctx.throw(400, '退款金额必须大于0');
    if (refundAmount !== availableAmount) {
      ctx.throw(400, '定金当前只支持全额退款记录');
    }

    const refund = await DepositRefund.create({
      refund_id: generateUUID(),
      refund_no: generateBusinessNo('DRF'),
      deposit_id: deposit.deposit_id,
      amount: refundAmount,
      reason: actualReason,
      refund_choice: refundChoiceValue,
      refund_method: refundChoiceValue === 'yes' ? refundMethodValue : '',
      refund_proof_urls: JSON.stringify(proof),
      refund_bank_info: bankInfo,
      status: 'pending',
      approval_stage: 'pending_store',
      create_staff_id: user.staffId,
      create_user: user.name
    }, { transaction });

    await deposit.update({
      status: 'refund_pending',
      update_time: new Date()
    }, { transaction });

    if (previous) {
      await recordBusinessAction({ businessType: 'deposit_refund', businessId: refund.refund_id,
        businessNo: refund.refund_no, action: 'resubmit', user,
        detail: { previousRefundNo: previous.refund_no }, transaction });
    }
    return refund;
  });

  ctx.body = { code: 0, message: '退定金申请已提交，等待店长审批' };
}

async function withdrawDepositRefund(ctx) {
  const user = ctx.state.user;
  await sequelize.transaction(async transaction => {
    const refund = await DepositRefund.findByPk(ctx.params.refundId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!refund) ctx.throw(404, '退定金申请不存在');
    if (String(refund.create_staff_id) !== String(user.staffId)) ctx.throw(403, '只有申请人可以撤回');
    if (refund.status !== 'pending') ctx.throw(409, '该退定金申请已处理，无法撤回');
    const deposit = await DepositOrder.findByPk(refund.deposit_id, { transaction, lock: transaction.LOCK.UPDATE });
    if (!deposit || deposit.status !== 'refund_pending') ctx.throw(409, '原定金单状态已变化');
    assertDepositStoreVisible(deposit, user);
    const instance = await saveModels.ApprovalFlowInstance.findOne({
      where: { business_type: 'deposit_refund', business_id: refund.refund_id },
      order: [['create_time', 'DESC']], transaction, lock: transaction.LOCK.UPDATE
    });
    if (!instance || instance.status !== 'pending') ctx.throw(409, '审批已处理，无法撤回');
    const previousStatus = JSON.parse(instance.payload_json || '{}')?.depositStatusBeforeRefund;
    const restoreStatus = ['submitted', 'available', 'archived'].includes(previousStatus)
      ? previousStatus : (deposit.archive_time ? 'archived' : 'available');
    const now = new Date();
    // Status change closes the managed instance and its outstanding tasks through the approval hook.
    await refund.update({ status: 'cancelled', approval_stage: 'cancelled' }, { transaction });
    await deposit.update({ status: restoreStatus, update_time: now }, { transaction });
    await saveModels.ApprovalActionLog.create({
      log_id: generateUUID(), instance_id: instance.instance_id, action: 'withdraw',
      actor_staff_id: user.staffId, actor_name: user.name || '', create_time: now
    }, { transaction });
  });
  ctx.body = { code: 0, message: '退款申请已撤回' };
}

function depositRefundReviewerStage(user) {
  const phone = String(user?.phone || '').trim();
  if (phone === DEPOSIT_REFUND_APPROVER_PHONES.deng) return 'pending_deng';
  if (phone === DEPOSIT_REFUND_APPROVER_PHONES.li) return 'pending_li';
  return '';
}

async function listDepositRefunds(ctx) {
  if (await require('../approval/businessRuntime').reviewList(ctx, 'deposit_refund')) return;
  const { status, approvalStage, storeId, scope, page = 1, pageSize = 50 } = ctx.query;
  const where = {};
  if (status) where.status = status;
  if (approvalStage) where.approval_stage = approvalStage;
  const user = ctx.state.user;
  const include = [{ model: DepositOrder, as: 'DepositOrder', include: [{ model: Store }] }];
  if (scope === 'review') {
    const assignedStage = depositRefundReviewerStage(user);
    const roles = getUserRoles(user);
    if (assignedStage) {
      where.approval_stage = assignedStage;
    } else if (roles.some(role => STORE_APPROVAL_ROLES.includes(role))) {
      where.approval_stage = 'pending_store';
    } else {
      where.refund_id = '__NO_DEPOSIT_REFUND_APPROVAL_ACCESS__';
    }
    where.status = 'pending';
  }
  if (storeId) {
    assertStoreVisible(storeId, user, '无权访问该门店退定金申请');
    include[0].where = { store_id: storeId };
  } else if (!depositRefundReviewerStage(user) && !user.accessibleStoreIds.includes('*')) {
    include[0].where = { store_id: user.accessibleStoreIds };
  }
  const { count, rows } = await DepositRefund.findAndCountAll({
    where,
    include,
    order: [['create_time', 'DESC'], ['refund_id', 'DESC']],
    distinct: true,
    ...paginate({}, { page, pageSize })
  });
  ctx.body = formatPaginatedResult(rows, { page, pageSize, count });
}

async function reviewDepositRefund(ctx) {
  const { refundId } = ctx.params;
  const { action = 'approved', comment = '' } = ctx.request.body || {};
  if (!['approved', 'rejected'].includes(action)) ctx.throw(400, '审批操作无效');
  const user = ctx.state.user;
  const roles = getUserRoles(user);
  const result = await sequelize.transaction(async transaction => {
    const refund = await DepositRefund.findByPk(refundId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!refund) ctx.throw(404, '退定金申请不存在');
    if (refund.status !== 'pending') ctx.throw(400, '该退定金申请当前无需审批');
    const deposit = await DepositOrder.findByPk(refund.deposit_id, { transaction, lock: transaction.LOCK.UPDATE });
    if (!deposit) ctx.throw(404, '关联定金单不存在');
    const stage = refund.approval_stage || 'pending_store';
    if (!await advanceApproval(ctx, 'deposit_refund', refund, transaction, action, comment)) return { status: 'pending' };
    const now = new Date();
    const reviewFields = stage === 'pending_store'
      ? { store_review_user: user.name || user.staffId || '', store_review_comment: comment || '', store_review_time: now }
      : stage === 'pending_deng'
        ? { deng_review_user: user.name || user.staffId || '', deng_review_comment: comment || '', deng_review_time: now }
        : { li_review_user: user.name || user.staffId || '', li_review_comment: comment || '', li_review_time: now };
    if (action === 'rejected') {
      await refund.update({ ...reviewFields, status: 'rejected', approval_stage: 'rejected' }, { transaction });
      await deposit.update({ status: 'available', update_time: now }, { transaction });
      return { status: 'rejected' };
    }
    const needsPayment = refund.refund_choice !== 'no' && Number(refund.amount) > 0;
    await refund.update({ ...reviewFields, status: needsPayment ? 'customer_refund_pending' : 'approved', approval_stage: 'approved' }, { transaction });
    if (!needsPayment) await deposit.update({ status: 'refunded', update_time: now }, { transaction });
    return { status: 'approved', approvalStage: 'approved' };
  });
  ctx.body = { code: 0, data: result, message: result.status === 'approved' ? '退定金审批通过' : result.status === 'rejected' ? '退定金申请已拒绝' : '退定金申请已流转至下一审批环节' };
}

async function availableDeposits(ctx) {
  const user = ctx.state.user;
  const { customerPhone, storeId } = ctx.query;
  const where = {
    is_deleted: 0,
    status: { [Op.in]: ['submitted', 'available', 'archived'] },
    create_staff_id: user.staffId
  };
  if (customerPhone) where.customer_phone = customerPhone;
  if (storeId) {
    assertStoreVisible(storeId, user, '无权访问该门店定金单');
    where.store_id = storeId;
  }
  else if (!user.accessibleStoreIds.includes('*')) where.store_id = user.accessibleStoreIds;

  const rows = await DepositOrder.findAll({
    where,
    order: [['create_time', 'DESC']]
  });

  const availableRows = rows
    .filter(row => getDepositAvailableAmount(row) > 0)
    .map(row => ({
      ...row.toJSON(),
      available_amount: getDepositAvailableAmount(row)
    }));

  ctx.body = { code: 0, data: availableRows, message: '成功' };
}

async function getProductPns(ctx) {
  const { storeId, productId } = ctx.params;
  const product = await Product.findOne({ where: { product_id: productId, is_deleted: 0, status: 1 } });
  if (!product) {
    ctx.throw(404, '商品不存在');
  }

  if (product.need_sn === 1) {
    const snRecords = await ProductSn.findAll({
      where: {
        product_id: productId,
        store_id: storeId,
        status: 'in_stock',
        is_deleted: 0
      },
      attributes: ['pn_code'],
      group: ['pn_code'],
      raw: true
    });
    ctx.body = { code: 0, data: snRecords.map(s => s.pn_code).filter(Boolean) };
    return;
  }

  const inv = storeId ? await Inventory.findOne({ where: { product_id: productId, store_id: storeId } }) : null;
  const normalStock = inv ? Math.max(
    Number(inv.normal_qty || 0),
    Number(inv.regular_qty || 0) + Number(inv.subsidy_qty || 0) + Number(inv.second_qty || 0)
  ) : 0;
  const totalStock = inv ? normalStock + Number(inv.display_qty || 0) : 0;
  if (totalStock <= 0) {
    ctx.body = { code: 0, data: [] };
    return;
  }

  const pnRecords = await ProductPn.findAll({
    where: { product_id: productId, is_deleted: 0 },
    attributes: ['pn_code'],
    order: [['pn_code', 'ASC']],
    raw: true
  });
  const allPnCodes = new Set((product.manufacturer_code || '').split(/[,\s，、]+/).filter(Boolean));
  for (const pn of pnRecords) {
    if (pn.pn_code) allPnCodes.add(pn.pn_code);
  }

  ctx.body = { code: 0, data: [...allPnCodes] };
}

async function getProductSns(ctx) {
  const { storeId, productId } = ctx.params;
  const { pnCode } = ctx.query;
  await assertOrderStoreVisible(storeId, ctx.state.user, '无权访问该门店销售库存');

  const where = {
    product_id: productId,
    store_id: storeId,
    status: 'in_stock',
    is_deleted: 0,
    inventory_type: { [Op.in]: ['normal_qty','display_qty'] }
  };
  if (pnCode) {
    where.pn_code = pnCode;
  }

  const snRecords = await ProductSn.findAll({
    where,
    attributes: ['sn_id', 'sn_code', 'pn_code', 'inventory_type', 'source_type', 'tax_type', 'supplier_id', 'supplier_name', 'location_id', 'store_id'],
    order: [['sn_code', 'ASC']]
  });
  const eligibility = await inspectSnEligibility(snRecords);
  const saleableSnRecords = [];
  for (const sn of snRecords) {
    const state = eligibility.get(String(sn.sn_id));
    if (state?.locationValid && ((state.location.type === 'normal_qty' && !state.restricted) ||
        (state.location.type === 'display_qty' && sn.inventory_type === 'display_qty'))) saleableSnRecords.push(sn);
  }

  const store = await Store.findOne({
    where: { store_id: storeId, is_deleted: 0 },
    attributes: ['store_id', 'distributor_id'],
    raw: true
  });
  if (!store) ctx.throw(404, '门店不存在');
  const productPrice = await ProductPrice.findOne({
    where: { product_id: productId, status: 1 },
    attributes: ['standard_price', 'min_sale_price'],
    raw: true
  });
  const snIds = saleableSnRecords.map(row => row.sn_id);
  const specialPrices = snIds.length > 0 && store.distributor_id
    ? await SnDistributorPrice.findAll({
      where: {
        sn_id: { [Op.in]: snIds },
        distributor_id: store.distributor_id,
        status: 1,
        ...require('./snBonusRules').validWhere()
      },
      attributes: ['sn_id', 'special_price', 'remark'],
      raw: true
    })
    : [];
  const specialPriceMap = new Map(specialPrices.map(row => [row.sn_id, row]));
  const unifiedSalePrice = Number(productPrice?.standard_price || 0);
  const minSalePrice = Number(productPrice?.min_sale_price || 0);
  const summaryMap = await summariesForSns(saleableSnRecords);
  ctx.body = {
    code: 0,
    data: saleableSnRecords.map(s => {
      const special = specialPriceMap.get(s.sn_id);
      const specialPrice = special ? Number(special.special_price || 0) : null;
      return {
        sn_id: s.sn_id,
        sn_code: s.sn_code,
        pn_code: s.pn_code,
        inventory_type: s.inventory_type,
        requires_display_purchase: s.inventory_type === 'display_qty',
        supplier_id: s.supplier_id || '',
        supplier_name: s.supplier_name || '',
        unified_sale_price: unifiedSalePrice,
        min_sale_price: minSalePrice,
        special_price: specialPrice,
        is_special_price: Boolean(special),
        effective_sale_price: specialPrice > 0 ? specialPrice : unifiedSalePrice,
        special_price_remark: special?.remark || '',
        ...summaryMap.get(s.sn_id)
      };
    })
  };
}

async function recalculateSettlementCost(ctx) {
  const { orderId } = ctx.params;
  const user = ctx.state.user;
  const roles = getUserRoles(user);
  if (!roles.some(role => ['boss', 'admin', 'finance'].includes(role))) {
    ctx.throw(403, '无权重算销售结算成本');
  }

  const order = await Order.findByPk(orderId);
  if (!order) ctx.throw(404, '订单不存在');
  if (!isArchiveStatus(order.order_status)) {
    ctx.throw(400, '只有已归档订单可以重算销售结算成本');
  }

  await sequelize.transaction(async (transaction) => {
    await calculateSalesSettlementCosts(order, transaction, { force: true });
    await order.update({ update_time: new Date() }, { transaction });
    await calculateAndSaveOrderGrossProfit(order.order_id, {
      transaction,
      calculatedBy: user?.name || 'system',
      force: true,
      final: true
    });
  });

  ctx.body = { code: 0, message: '销售结算成本已重算' };
}

function isArchiveStatus(status) {
  return ['已归档', 'completed', 'archived'].includes(String(status || ''));
}

function isVoidableSalesOrder(status) {
  return String(status || '').trim() === '未归档';
}

function archiveError(message) {
  const error = new Error(message);
  error.status = 400;
  return error;
}

function money(value) {
  const number = Number(value || 0);
  return Math.round(number * 100) / 100;
}

function generateBusinessNo(prefix) {
  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const hh = String(now.getHours()).padStart(2, '0');
  const mi = String(now.getMinutes()).padStart(2, '0');
  const ss = String(now.getSeconds()).padStart(2, '0');
  const random = String(Math.floor(Math.random() * 10000)).padStart(4, '0');
  return `${prefix}${yyyy}${mm}${dd}${hh}${mi}${ss}${random}`;
}

function pickReturnItemQuantity(item, sourceItem, defaultQuantity = Number(sourceItem.quantity || 1)) {
  const value = item?.quantity ?? item?.returnQuantity ?? item?.return_quantity;
  if (value === undefined || value === null || value === '') return defaultQuantity;
  const quantity = Math.floor(Number(value));
  return Number.isFinite(quantity) ? Math.min(Math.max(quantity, 0), Number(sourceItem.quantity || 1)) : 0;
}

/**
 * 销售退单申请列表
 */
async function listSalesReturnRequests(ctx) {
  if (await require('../approval/businessRuntime').reviewList(ctx, 'sales_return')) return;
  const { status, approvalStage, storeId, orderId, scope, page = 1, pageSize = 100 } = ctx.query;
  const where = {};
  if (status) where.status = status;
  if (approvalStage) where.approval_stage = approvalStage;
  if (storeId) where.store_id = storeId;
  if (orderId) where.order_id = orderId;
  if (storeId) assertStoreVisible(storeId, ctx.state.user);
  if (!ctx.state.user.accessibleStoreIds.includes('*') && !storeId) {
    where.store_id = ctx.state.user.accessibleStoreIds;
  }
  if (scope === 'review') {
    const roles = getUserRoles(ctx.state.user);
    const stageConditions = [];
    if (roles.some(role => STORE_APPROVAL_ROLES.includes(role))) {
      stageConditions.push(
        { approval_stage: 'pending_store' },
        { approval_stage: { [Op.is]: null } },
        { approval_stage: '' }
      );
    }
    const assignedStage = salesReturnReviewerStage(ctx.state.user);
    if (assignedStage) {
      stageConditions.push({ approval_stage: assignedStage });
      if (assignedStage === 'pending_li') stageConditions.push({ approval_stage: 'pending_distributor' });
    }
    if (!stageConditions.length) {
      where.return_id = '__NO_SALES_RETURN_APPROVAL_ACCESS__';
    } else {
      where.status = 'pending';
      where[Op.and] = [{ [Op.or]: stageConditions }];
    }
  }

  const { count, rows } = await SalesReturnRequest.findAndCountAll({
    where,
    include: [
      { model: SalesReturnRequestItem, as: 'items' },
      { model: SalesReturnSettlement, as: 'settlement', include: [{ model: SalesReturnRedInvoice, as: 'redInvoice', required: false }], required: false }
    ],
    order: [['create_time', 'DESC'], ['return_id', 'DESC']],
    ...paginate({}, { page, pageSize })
  });
  ctx.body = formatPaginatedResult(rows.map(require('./refundPolicy').displayRequest), { page, pageSize, count });
}

/**
 * 为已归档销售订单创建退单申请。
 * 申请阶段只改变订单状态，不直接扣库存或执行退款；审批完成后的执行流程另行处理。
 */
async function previewReturnRefund(ctx) {
  const body = ctx.request.body || {};
  const order = await Order.findByPk(body.orderId);
  if (!order) ctx.throw(404, '订单不存在');
  await assertSalesOrderVisible(order, ctx.state.user);
  if (!isArchiveStatus(order.order_status)) ctx.throw(400, '只有已归档订单可测算退单退款');
  const orderItems = await OrderItem.findAll({ where: { order_id: order.order_id } });
  const completed = await SalesReturnRequest.findAll({ where: { order_id: order.order_id, status: 'completed' }, include: [{ model: SalesReturnRequestItem, as: 'items' }] });
  const priorItems = completed.flatMap(r => r.items || []);
  const returnMode = require('./returnCost').mode(body);
  const selected = Array.isArray(body.items) ? body.items : orderItems.map(i => ({ itemId: i.item_id, quantity: i.quantity }));
  const seen = new Set();
  const requestItems = selected.map(i => {
    const id = String(i.itemId ?? i.item_id ?? '');
    const source = orderItems.find(x => String(x.item_id) === id);
    const qty = Number(i.quantity);
    const prior = priorItems.filter(x => String(x.order_item_id) === id).reduce((sum, x) => sum + Number(x.quantity), 0);
    if (!source || seen.has(id) || !Number.isInteger(qty) || qty <= 0 || qty > Number(source.quantity) - prior) ctx.throw(400, '退货商品或数量无效');
    seen.add(id);
    return { ...source.toJSON(), unit_price: source.sale_price, quantity: qty };
  });
  const amounts = require('./salesReturnSettlement').calculateReturnSettlementAmounts({ order, orderItems, requestItems });
  const priorGross = priorItems.reduce((sum, i) => sum + Number(i.unit_price) * Number(i.quantity), 0);
  const refund = await require('./refundPolicy').quote({ order,
    ratio: amounts.orderGross > 0 ? amounts.returnGross / amounts.orderGross : 0,
    priorRatio: amounts.orderGross > 0 ? priorGross / amounts.orderGross : 0,
    dynamic: returnMode && {mode:returnMode, orderGross:amounts.orderGross, prior:completed, rows:requestItems.map(i=>({sourceItem:i,quantity:i.quantity}))},
    method: body.refundMethod || 'original', choice: body.refundChoice || 'yes', requestedAmount: body.refundAmount });
  const { costPlan, ...publicRefund } = refund;
  ctx.body = { code: 0, data: { ...publicRefund, ...(costPlan ? {returnMode, remainingRefund:costPlan.remaining,
    selectedRefundLimit:costPlan.available, retainedAmount:costPlan.retained} : {}), grossAmount: amounts.returnGross, policySubsidyAmount: amounts.policyAmount, nationalSubsidyAmount: amounts.policyAmount } };
}

async function requestSalesReturn(ctx) {
  const {
    orderId: bodyOrderId,
    reason = '',
    items: requestedItems,
    returnGovSubsidy: returnGovSubsidyInput,
    return_gov_subsidy: returnGovSubsidySnake,
    policySubsidyRefundAmount: policySubsidyRefundAmountInput,
    policy_subsidy_refund_amount: policySubsidyRefundAmountSnake,
    refundHandling,
    refund_handling: refundHandlingSnake,
    refundRemark,
    refund_remark: refundRemarkSnake,
    refundChoice,
    refund_choice: refundChoiceSnake,
    refundMethod,
    refund_method: refundMethodSnake,
    refundProofUrls,
    refund_proof_urls: refundProofUrlsSnake,
    refundBankInfo,
    refund_bank_info: refundBankInfoSnake,
    refundAmount: requestedRefundAmount,
    refund_amount: requestedRefundAmountSnake
  } = ctx.request.body || {};
  const normalizedReason = normalizeSalesReturnReason(reason);
  if (!normalizedReason) ctx.throw(400, '退单缘由不能为空');
  if (normalizedReason.length > 512) ctx.throw(400, '退单缘由不能超过512个字符');
  const orderId = ctx.params.orderId || bodyOrderId;
  const user = ctx.state.user;
  if (!orderId) ctx.throw(400, '订单ID不能为空');
  const returnGovSubsidy = returnGovSubsidyInput !== undefined
    ? toBoolean(returnGovSubsidyInput)
    : toBoolean(returnGovSubsidySnake);
  const refundChoiceValue = String(refundChoice || refundChoiceSnake || 'yes');
  const refundMethodValue = String(refundMethod || refundMethodSnake || '');
  const refundProofValues = refundProofUrls || refundProofUrlsSnake || [];
  const refundBankInfoValue = String(refundBankInfo || refundBankInfoSnake || '').trim();
  if (!['yes', 'no'].includes(refundChoiceValue)) ctx.throw(400, '退款选项无效');

  const result = await sequelize.transaction(async transaction => {
    const order = await Order.findByPk(orderId, {
      include: [{ model: OrderItem }],
      transaction,
      lock: transaction.LOCK.UPDATE
    });
    if (!order) ctx.throw(404, '订单不存在');
    await assertSalesOrderVisible(order, user);
    if (!isArchiveStatus(order.order_status)) {
      ctx.throw(400, '只有已归档订单才能提交退单申请');
    }

    const activeRequest = await SalesReturnRequest.findOne({
      where: { order_id: order.order_id, status: { [Op.in]: ['pending', 'approved'] } },
      transaction,
      lock: transaction.LOCK.UPDATE
    });
    if (activeRequest) ctx.throw(409, '该订单已有待处理的退单申请');
    const recovery = await require('../../models').NonPurchaseReceipt.findOne({
      where: { order_id: order.order_id, status: { [Op.in]: ['pending', 'approved', 'received'] } }, transaction
    });
    const returnMode = require('./returnCost').mode(ctx.request.body);
    if (recovery && returnMode !== 'refund_only') ctx.throw(409, '该订单存在拆机回收，请先取消未入库回收；已入库回收需核实配件和毛利后处理，不能直接退回完整原商品');

    const orderItems = order.OrderItems || [];
    if (orderItems.length === 0) ctx.throw(400, '订单没有商品明细，无法提交退单申请');
    const requested = Array.isArray(requestedItems) ? requestedItems : [];
    const hasExplicitItems = Boolean(returnMode) || requested.length > 0;
    const completedReturns = await SalesReturnRequest.findAll({
      where: { order_id: order.order_id, status: 'completed' },
      include: [{ model: SalesReturnRequestItem, as: 'items' }],
      transaction
    });
    const returnedQuantityByItemId = new Map();
    completedReturns.forEach(completedReturn => {
      (completedReturn.items || []).forEach(item => {
        const key = String(item.order_item_id || '');
        returnedQuantityByItemId.set(key, (returnedQuantityByItemId.get(key) || 0) + Number(item.quantity || 0));
      });
    });
    const requestedById = new Map(requested.map(item => [String(item.itemId || item.item_id || item.orderItemId || item.order_item_id || item.id || ''), item]));
    const selectedItems = orderItems.map(sourceItem => {
      const item = requestedById.get(String(sourceItem.item_id)) || (!returnMode && requested.find(candidate => {
        const candidateSn = String(candidate.snCode || candidate.sn_code || '');
        const candidatePn = String(candidate.pnCode || candidate.pn_code || '');
        return (candidateSn || candidatePn) &&
          candidateSn === String(sourceItem.sn_code || '') &&
          candidatePn === String(sourceItem.pn_code || '');
      }));
      if (returnMode && item && Number(item.quantity)>Number(sourceItem.quantity)) ctx.throw(400,'退单数量超过原单');
      const requestedQuantity = hasExplicitItems
        ? pickReturnItemQuantity(item, sourceItem, 0)
        : pickReturnItemQuantity(item, sourceItem);
      const returnedQuantity = returnedQuantityByItemId.get(String(sourceItem.item_id)) || 0;
      const remainingQuantity = Math.max(Number(sourceItem.quantity || 0) - returnedQuantity, 0);
      if (requestedQuantity > remainingQuantity) {
        ctx.throw(400, `商品 ${sourceItem.product_name || sourceItem.product_id} 可退数量仅剩 ${remainingQuantity}`);
      }
      const quantity = requestedQuantity;
      return { sourceItem, quantity };
    }).filter(row => row.quantity > 0);
    const selectedSnKeys = new Set();
    const uniqueSelectedItems = selectedItems.filter(row => {
      const key = orderSnIdentity(row.sourceItem);
      if (!key) return true;
      if (selectedSnKeys.has(key)) return false;
      selectedSnKeys.add(key);
      return true;
    });
    if (returnMode && uniqueSelectedItems.length!==requested.length) ctx.throw(400,'请核实商品与原单的对应关系');
    if (uniqueSelectedItems.length === 0 && returnMode !== 'refund_only') ctx.throw(400, '退单商品明细不能为空');

    const orderGross = orderItems.reduce((sum, item) => sum + money(Number(item.sale_price || 0) * Number(item.quantity || 0)), 0);
    const selectedGross = uniqueSelectedItems.reduce((sum, row) => sum + money(Number(row.sourceItem.sale_price || 0) * Number(row.quantity || 0)), 0);
    const dailyReceipts = await getOrderDailyReceiptTotals(order.order_id, transaction);
    const refundPolicy = await require('./refundPolicy').quote({ order,
      ratio: orderGross > 0 ? Math.min(1, selectedGross / orderGross) : 0,
      priorRatio: orderGross > 0 ? completedReturns.reduce((sum, r) => sum + (r.items || []).reduce((n, i) => n + Number(i.unit_price || 0) * Number(i.quantity || 0), 0), 0) / orderGross : 0,
      dynamic: returnMode && {mode:returnMode,orderGross,prior:completedReturns,rows:uniqueSelectedItems},
      method: refundMethodValue, choice: Number(order.deposit_deduction_total)>0 ? 'yes' : refundChoiceValue,
      requestedAmount: ctx.request.body.returnTotalAmount ?? requestedRefundAmount ?? requestedRefundAmountSnake, transaction });
    const refundAmount = refundPolicy.customerRefundAmount;
    const submitted=ctx.request.body;
    if (refundPolicy.depositRestoreAmount!=null &&
        (submitted.depositRestoreAmount!==refundPolicy.depositRestoreAmount ||
         submitted.returnTotalAmount!==refundPolicy.totalReturnAmount ||
         submitted.refundAmount!==refundAmount || (refundAmount>0 && refundChoiceValue!=='yes')))
      ctx.throw(409,'实收退款或定金恢复金额变化，请更新客户端并重新测算');
    if (refundChoiceValue === 'yes' && refundAmount > 0 && !['original', 'specified'].includes(refundMethodValue)) ctx.throw(400, '请选择退款方式');
    if (refundChoiceValue === 'yes' && refundAmount > 0 && refundMethodValue === 'original' && (!Array.isArray(refundProofValues) || refundProofValues.length === 0)) ctx.throw(400, '请上传原支付单截图');
    if (refundChoiceValue === 'yes' && refundAmount > 0 && refundMethodValue === 'specified' && !refundBankInfoValue && (!Array.isArray(refundProofValues) || refundProofValues.length === 0)) ctx.throw(400, '请上传收款截图或填写银行卡信息');
    const effectiveReturnGovSubsidy = uniqueSelectedItems.some(({ sourceItem }) => (
      selectedResourcesForReturn(sourceItem, order).includes('GOV_SUBSIDY') || isSubsidyEligibleItem(sourceItem)
    ));
    const refundHandlingValue = refundHandling !== undefined ? refundHandling : refundHandlingSnake;
    const normalizedRefundHandling = ['actual_refund', 'no_refund', 'pending'].includes(String(refundHandlingValue || '').trim())
      ? String(refundHandlingValue).trim()
      : 'pending';
    const refundRemarkValue = refundRemark !== undefined ? refundRemark : refundRemarkSnake;
    const normalizedRefundRemark = String(refundRemarkValue || '').trim().slice(0, 512);
    const returnId = generateUUID();
    const returnNo = generateBusinessNo('RET');

    const selectedQuantity = uniqueSelectedItems.reduce((sum, row) => sum + row.quantity, 0);
    const orderQuantity = orderItems.reduce((sum, item) => sum + Number(item.quantity || 0), 0);
    const returnType = returnMode === 'refund_only' ? 'refund_only' : selectedQuantity < orderQuantity ? 'partial' : 'full';
    const requestedPolicySubsidyRefund = Number(
      policySubsidyRefundAmountInput !== undefined
        ? policySubsidyRefundAmountInput
        : (policySubsidyRefundAmountSnake || 0)
    );
    await SalesReturnRequest.create({
      return_id: returnId,
      return_no: returnNo,
      order_id: order.order_id,
      order_no: order.order_no,
      store_id: order.store_id,
      customer_name: order.customer_name || '',
      customer_phone: order.customer_phone || '',
      return_type: returnType,
      refund_amount: refundAmount,
      return_gov_subsidy: effectiveReturnGovSubsidy ? 1 : 0,
      policy_subsidy_refund_amount: effectiveReturnGovSubsidy && Number.isFinite(requestedPolicySubsidyRefund)
        ? Math.max(0, money(requestedPolicySubsidyRefund))
        : 0,
      refund_choice: returnMode && !refundAmount ? 'no' : refundChoiceValue,
      refund_method: returnMode ? refundPolicy.method : refundChoiceValue === 'yes' ? refundMethodValue : '',
      refund_proof_urls: JSON.stringify(refundAmount && Array.isArray(refundProofValues) ? refundProofValues : []),
      refund_bank_info: refundAmount ? refundBankInfoValue : '',
      resource_return_actions: JSON.stringify({
        returnGovSubsidy: effectiveReturnGovSubsidy,
        requestedPolicySubsidyRefund: effectiveReturnGovSubsidy && Number.isFinite(requestedPolicySubsidyRefund)
          ? Math.max(0, money(requestedPolicySubsidyRefund))
          : 0,
        refundHandling: normalizedRefundHandling,
        refundRemark: normalizedRefundRemark,
        refundPolicy,
        refundAmountSource: 'original_customer_payments_v2',
        originalDirectReceiptAmount: dailyReceipts.customerReceiptAmount,
        selectedItemIds: uniqueSelectedItems.map(row => String(row.sourceItem.item_id || ''))
      }),
      reason: normalizedReason,
      status: 'pending',
      approval_stage: 'pending_store',
      create_staff_id: user.staffId || null,
      create_user: user.name || user.staffId || '',
      create_time: new Date(),
      update_time: new Date()
    }, { transaction });

    for (const { sourceItem, quantity } of uniqueSelectedItems) {
      const unitPrice = money(sourceItem.sale_price);
      await SalesReturnRequestItem.create({
        return_id: returnId,
        order_item_id: sourceItem.item_id,
        product_id: sourceItem.product_id || null,
        product_name: sourceItem.product_name || '',
        pn_code: sourceItem.pn_code || '',
        sn_code: sourceItem.sn_code || '',
        quantity,
        unit_price: unitPrice,
        subtotal: money(unitPrice * quantity)
      }, { transaction });
    }

    await order.update({ order_status: 'return_pending', update_time: new Date() }, { transaction });
    await require('./snSalesBonus').syncReturns(order.order_id, transaction);
    return {
      returnId,
      returnNo,
      orderId: order.order_id,
      status: 'pending',
      approvalStage: 'pending_store',
      returnGovSubsidy: effectiveReturnGovSubsidy,
      refundAmount
    };
  });

  ctx.body = { code: 0, data: result, message: '退单申请已提交，待店长审批' };
}

/**
 * 销售退单两级审批：店长通过后进入经销商总权限审批。
 */
async function createSalesReturnInbound({ request, user, transaction, ctx }) {
  const existing = await Inbound.findOne({
    where: { source_type: 'SALES_RETURN', source_no: request.return_no },
    transaction,
    lock: transaction.LOCK.UPDATE
  });
  if (existing) return existing;

  const requestItems = await SalesReturnRequestItem.findAll({
    where: { return_id: request.return_id },
    transaction,
    lock: transaction.LOCK.UPDATE
  });
  if (!requestItems.length) ctx.throw(400, '销售退单申请没有商品明细');

  const orderItems = await OrderItem.findAll({
    where: { item_id: { [Op.in]: requestItems.map(item => item.order_item_id).filter(Boolean) } },
    transaction
  });
  const orderItemMap = new Map(orderItems.map(item => [String(item.item_id), item]));
  const productIds = [...new Set(requestItems.map(item => item.product_id).filter(Boolean))];
  const products = await Product.findAll({
    where: { product_id: { [Op.in]: productIds }, is_deleted: 0 },
    transaction
  });
  const productMap = new Map(products.map(product => [String(product.product_id), product]));
  const inboundItems = [];
  const seenPhysicalSns = new Set();
  let totalQuantity = 0;
  let totalAmount = 0;

  for (const item of requestItems) {
    const product = productMap.get(String(item.product_id || ''));
    if (!product) ctx.throw(400, `销售退单商品不存在：${item.product_name || item.product_id}`);

    const quantity = Math.max(1, Number(item.quantity || 1));
    const orderItem = orderItemMap.get(String(item.order_item_id || ''));
    const plan = require('./refundPolicy').fromRequest(request)?.costPlan;
    const line = plan?.lines.find(l=>l.itemId===String(item.order_item_id));
    if (plan && (!line || line.quantity !== quantity)) ctx.throw(409,'退单商品和成本快照不一致');
    const batches = line?.batches || [{quantity,unitCost:money(orderItem?.original_inventory_cost || item.unit_price || 0)}];
    let snId = null;
    const snCode = String(item.sn_code || '').trim();
    const physicalSnKey = orderSnIdentity(orderItem || item);
    if (physicalSnKey && seenPhysicalSns.has(physicalSnKey)) {
      continue;
    }
    if (physicalSnKey) seenPhysicalSns.add(physicalSnKey);

    if (Number(product.need_sn) === 1) {
    if (!snCode || quantity !== 1) ctx.throw(400, `SN退货明细无效：${item.product_name || product.name}`);
      const sn = await ProductSn.findOne({
        where: {
          ...((orderItem?.sn_id || item.sn_id) ? { sn_id: orderItem?.sn_id || item.sn_id } : {}),
          ...((orderItem?.pn_code || item.pn_code) ? { pn_code: orderItem?.pn_code || item.pn_code } : {}),
          product_id: item.product_id,
          store_id: request.store_id,
          sn_code: snCode,
          status: { [Op.in]: ['sold', 'return_pending'] },
          is_deleted: 0
        },
        transaction,
        lock: transaction.LOCK.UPDATE
      });
      if (!sn) ctx.throw(409, `SN[${snCode}] is not in a returnable state`);
      snId = sn.sn_id;
      if (sn.status === 'sold') {
        await sn.update({
          status: 'return_pending',
          remark: `${sn.remark || ''} [销售退单待重新入库：${request.return_no}]`.trim()
        }, { transaction });
        await SnLog.create({
          log_id: generateUUID(),
          sn_id: sn.sn_id,
          sn_code: sn.sn_code,
          product_id: sn.product_id,
          product_name: sn.product_name || product.name,
          store_id: request.store_id,
          action: 'return',
          remark: `销售退单已审批，待重新入库：${request.return_no}`,
          create_user: request.create_user || user.name || user.staffId || '',
          create_time: new Date()
        }, { transaction });
      }
    }

    for (const batch of batches) inboundItems.push({
      product_id: item.product_id,
      product_name: item.product_name || product.name,
      pn_code: item.pn_code || '',
      sn_id: snId,
      sn_code: snCode,
      unit_price: batch.unitCost,
      quantity: batch.quantity,
      remark: `销售退单：${request.return_no}`,
      inventory_type: 'normal_qty'
    });
    totalQuantity += quantity;
    totalAmount += batches.reduce((sum,b)=>sum+b.unitCost*b.quantity,0);
  }

  const inbound = await Inbound.create({
    inbound_id: generateUUID(),
    inbound_no: generateInboundNo(),
    store_id: request.store_id,
    source_type: 'SALES_RETURN',
    source_no: request.return_no,
    total_amount: money(totalAmount),
    total_quantity: totalQuantity,
    status: 'pending',
    create_user: request.create_user || user.name || user.staffId || '',
    create_time: new Date(),
    update_time: new Date()
  }, { transaction });

  for (const item of inboundItems) {
    await InboundItem.create({ inbound_id: inbound.inbound_id, ...item }, { transaction });
  }
  return inbound;
}

async function reviewSalesReturn(ctx) {
  const { returnId } = ctx.params;
  const { action = 'approved', comment = '' } = ctx.request.body || {};
  const user = ctx.state.user;
  const roles = getUserRoles(user);
  const isAdmin = roles.some(role => ['boss', 'admin'].includes(role));
  const isManager = roles.some(role => ['boss', 'admin', 'manager', 'store_manager', 'store_admin'].includes(role));
  if (!['approved', 'rejected'].includes(action)) ctx.throw(400, '审批动作无效');

  const result = await sequelize.transaction(async transaction => {
    const request = await SalesReturnRequest.findByPk(returnId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!request) ctx.throw(404, '退单申请不存在');
    if (request.status !== 'pending') ctx.throw(400, '该退单申请当前无需审批');

    const now = new Date();
    const rejected = action === 'rejected';
    const stage = normalizeSalesReturnApprovalStage(request.approval_stage || 'pending_store');
    if (!await advanceApproval(ctx, 'sales_return', request, transaction, action, comment)) {
      const stages = ['pending_store', 'pending_duan', 'pending_deng', 'pending_li'];
      const nextStage = stages[Number(ctx.state.businessApproval?.currentNodeIndex)];
      if (nextStage && nextStage !== request.approval_stage) {
        await request.update({ approval_stage: nextStage, update_time: new Date() }, { transaction });
      }
      return { status: 'pending' };
    }

    const reviewData = stage === 'pending_store'
      ? { store_review_user: user.name || user.staffId || '', store_review_comment: comment || '', store_review_time: now }
      : stage === 'pending_duan'
        ? { distributor_review_user: user.name || user.staffId || '', distributor_review_comment: comment || '', distributor_review_time: now }
      : stage === 'pending_deng'
        ? { deng_review_user: user.name || user.staffId || '', deng_review_comment: comment || '', deng_review_time: now }
        : { li_review_user: user.name || user.staffId || '', li_review_comment: comment || '', li_review_time: now };
    let nextStatus = 'pending';
    let nextStage = stage;
    if (rejected) {
      nextStatus = 'rejected';
      nextStage = 'rejected';
    } else {
      nextStatus = 'approved';
      nextStage = 'approved';
    }

    await request.update({ status: nextStatus, approval_stage: nextStage, update_time: now, ...reviewData }, { transaction });
    await require('./snSalesBonus').syncReturns(request.order_id, transaction);
    let inbound = null;
    let resourceRestore = { restored: 0, restoredNationalSubsidy: 0, policySubsidyRefundAmount: 0 };
    if (nextStatus === 'approved' && request.return_type === 'refund_only') {
      const plan = require('./refundPolicy').fromRequest(request)?.costPlan;
      if (plan?.mode !== 'refund_only' || !(plan.amount>0) || plan.amount!==Number(request.refund_amount) || plan.lines.length)
        ctx.throw(409,'仅退款申请快照异常');
      const order = await Order.findByPk(request.order_id,{transaction,lock:transaction.LOCK.UPDATE});
      if (order?.order_status!=='return_pending') ctx.throw(409,'原单退单状态已变化');
      await request.update({status:'completed',approval_stage:'completed',update_time:now},{transaction});
      await order.update({order_status:'已归档',update_time:now},{transaction});
      await require('./grossProfit').createSalesReturnGrossProfitLedger({returnRequest:request,createdBy:user.name,transaction});
      await require('./salesReturnSettlement').createSalesReturnSettlement({returnRequest:request,order,requestItems:[],user,transaction});
      await recordBusinessAction({businessType:'sales_return',businessId:request.return_id,businessNo:request.return_no,
        action:'approve_refund_only',fromStatus:'pending',toStatus:'completed',user,comment,transaction});
      nextStatus = nextStage = 'completed';
    } else if (nextStatus === 'approved') {
      inbound = await createSalesReturnInbound({ request, user, transaction, ctx });
      const returnItems = await SalesReturnRequestItem.findAll({
        where: { return_id: request.return_id },
        transaction,
        lock: transaction.LOCK.UPDATE
      });
      const order = await Order.findByPk(request.order_id, {
        include: [{ model: OrderItem }],
        transaction,
        lock: transaction.LOCK.UPDATE
      });
      const orderItemMap = new Map((order?.OrderItems || []).map(item => [String(item.item_id), item]));
      resourceRestore = await restoreReturnedResources({
        request,
        order,
        requestItems: returnItems,
        orderItemMap,
        user,
        transaction,
        ctx
      });
      await reverseForSalesReturn({
        request, order, requestItems: returnItems, orderItemMap, transaction
      });
      // 延迟加载，避免库存控制器引用定金恢复函数时产生循环初始化。
      await require('../inventory/controller').completeApprovedSalesReturnInbound({
        inbound, user, transaction, fail: ctx.throw.bind(ctx)
      });
      nextStatus = 'completed';
      nextStage = 'completed';
      await recordBusinessAction({
        businessType: 'sales_return', businessId: request.return_id,
        businessNo: request.return_no, action: 'approve_and_inbound',
        fromStatus: 'pending', toStatus: 'completed', user,
        comment: comment || '退单最终审批通过，自动完成入库',
        detail: { inboundId: inbound.inbound_id, inboundNo: inbound.inbound_no },
        transaction
      });
    }
    if (rejected) {
      await Order.update(
        { order_status: '已归档', update_time: now },
        { where: { order_id: request.order_id }, transaction }
      );
    }
    return {
      returnId,
      status: nextStatus,
      approvalStage: nextStage,
      inboundId: inbound?.inbound_id || '',
      inboundNo: inbound?.inbound_no || '',
      restoredResources: resourceRestore.restored,
      restoredNationalSubsidy: resourceRestore.restoredNationalSubsidy,
      policySubsidyRefundAmount: resourceRestore.policySubsidyRefundAmount
    };
  });

  ctx.body = {
    code: 0,
    data: result,
    message: result.status === 'rejected'
      ? '退单申请已拒绝'
      : result.inboundNo
        ? `退单审批已完成，商品已自动入库（${result.inboundNo}）`
        : '退单审批已完成'
  };
}

function isDepositPayment(payment) {
  const method = String(payment?.method || payment?.payment_method || '').trim().toLowerCase();
  return method === '定金' || method === '定金抵扣' || method === 'deposit';
}

function isPolicySubsidyReceivable(payment) {
  const method = String(payment?.method || payment?.payment_method || '').trim();
  return method.includes('政策补贴应收');
}

/**
 * 旧退款记录仅确认退款。实开票和红票走独立财务核实。
 */
async function confirmSalesReturnRefund(ctx) {
  const { returnId } = ctx.params;
  const {
    refundMethod,
    refund_method: refundMethodSnake,
    remark = '',
    redInvoiceNo,
    red_invoice_no: redInvoiceNoSnake
  } = ctx.request.body || {};
  const method = String(refundMethod || refundMethodSnake || '').trim();
  const invoiceNo = String(redInvoiceNo || redInvoiceNoSnake || '').trim();
  if (invoiceNo) ctx.throw(409, '请刷新，红字发票在销售票据核实中单独登记');
  const user = ctx.state.user;
  const result = await sequelize.transaction(async transaction => {
    const settlement = await SalesReturnSettlement.findOne({
      where: { return_id: returnId },
      transaction,
      lock: transaction.LOCK.UPDATE
    });
    if (!settlement) ctx.throw(404, '销售退单负向结算不存在');
    const store = await Store.findByPk(settlement.store_id,{transaction});
    const ids=(user.accessibleStoreIds||[]).map(String);
    if (!store?.distributor_id || (!ids.includes('*') && !ids.includes(String(settlement.store_id))) ||
        !require('../../utils/distributorScope').canAccessDistributor(user,store.distributor_id))
      ctx.throw(403,'无权确认该门店退款');
    if (settlement.settlement_status === 'customer_refund_pending') ctx.throw(409, '请到付款管理的客户退款页面确认');
    if (settlement.settlement_status !== 'pending_refund') ctx.throw(400, '该退单当前不在待退款状态');
    if (Number(settlement.customer_refund_amount || 0) > 0 && !method) ctx.throw(400, '请选择退款方式');
    const now = new Date();
    await settlement.update({
      settlement_status: Number(settlement.customer_refund_amount || 0) > 0 ? 'refunded' : 'offset',
      refund_method: method || null,
      refund_remark: String(remark || '').trim() || null,
      finance_confirm_user: user.name || user.staffId || '',
      finance_confirm_time: now,
      update_time: now
    }, { transaction });
    return settlement;
  });
  ctx.body = { code: 0, data: result, message: '销售退单退款已由财务确认' };
}

function selectedResourcesForReturn(item = {}, order = {}) {
  const rawResourceTypes = item.selected_resource_types ?? item.selectedResourceTypes ?? [];
  const selectedResourceTypes = selectedResourcesFromJson(rawResourceTypes);
  const resources = [...new Set([
    ...selectedResourceTypes,
    item.use_gov_subsidy || item.useGovSubsidy ? 'GOV_SUBSIDY' : null,
    item.use_edu_subsidy || item.useEduSubsidy ? 'EDU_SUBSIDY' : null,
    item.use_sales_report || item.useSalesReport ? 'SALES_REPORT' : null
  ].filter(Boolean).map(value => String(value).trim().toUpperCase()))];
  if (resources.length > 0) return resources;
  const subsidyStatus = item.subsidy_status || item.subsidyStatus || order.subsidy_status || order.subsidyStatus || '';
  return String(subsidyStatus) === '国补' ? ['GOV_SUBSIDY'] : [];
}

async function restoreReturnedResources({ request, order, requestItems, orderItemMap, user, transaction, ctx }) {
  const returnedResourceItems = requestItems.map(requestItem => {
    const sourceItem = orderItemMap.get(String(requestItem.order_item_id || ''));
    const resourceTypes = sourceItem ? selectedResourcesForReturn(sourceItem, order) : [];
    return { requestItem, sourceItem, resourceTypes };
  }).filter(item => item.sourceItem && item.resourceTypes.length > 0);
  const returnedEligibleItems = returnedResourceItems
    .filter(item => Number(request.return_gov_subsidy || 0) && item.resourceTypes.includes('GOV_SUBSIDY'))
    .map(item => item.requestItem);
  let restored = 0;
  let restoredNationalSubsidy = 0;
  for (const { requestItem, sourceItem, resourceTypes } of returnedResourceItems) {
    const snCode = String(requestItem.sn_code || sourceItem?.sn_code || '').trim();
    if (!snCode) continue;
    const sn = await ProductSn.findOne({
      where: {
        product_id: requestItem.product_id || sourceItem.product_id,
        store_id: request.store_id,
        sn_code: snCode,
        status: { [Op.in]: ['sold', 'return_pending'] },
        is_deleted: 0
      },
      transaction,
      lock: transaction.LOCK.UPDATE
    });
    if (!sn) continue;
    for (const resourceType of resourceTypes) {
      if (resourceType === 'GOV_SUBSIDY' && !Number(request.return_gov_subsidy || 0)) continue;
      const saleUseChanges = await ResourceRightChangeOrder.findAll({
        where: {
          related_sale_order_id: order.order_id,
          sn_id: sn.sn_id,
          resource_type: resourceType,
          after_status: 'USED',
          change_reason: 'SALE_USED'
        },
        transaction,
        lock: transaction.LOCK.UPDATE
      });
      if (!saleUseChanges.length) continue;
      const right = await InventoryResourceRight.findOne({
        where: { sn_id: sn.sn_id, resource_type: resourceType },
        transaction,
        lock: transaction.LOCK.UPDATE
      });
      if (!right || right.current_status !== 'USED') continue;
      await right.update({
        current_status: 'AVAILABLE',
        locked_source_type: null,
        locked_source_id: null,
        version: Number(right.version || 0) + 1
      }, { transaction });
      await ResourceRightChangeOrder.create({
        change_id: generateUUID(),
        change_order_no: generateBusinessNo('RRC'),
        sn_id: sn.sn_id,
        sn_code: sn.sn_code,
        product_id: sn.product_id,
        resource_type: resourceType,
        before_status: 'USED',
        after_status: 'AVAILABLE',
        change_amount: Number(right.amount || 0),
        change_reason: 'SALES_RETURN_RESTORE',
        approval_status: 'approved',
        related_sale_order_id: order.order_id,
        applicant_staff_id: user.staffId || null,
        applicant_name: user.name || user.staffId || '',
        reviewer_staff_id: user.staffId || null,
        reviewer_name: user.name || user.staffId || '',
        review_time: new Date(),
        remark: `销售退单 ${request.return_no} 退回${resourceType}权益`
      }, { transaction });
      const pendingSettlements = await ResourceSettlement.findAll({
        where: {
          source_type: 'SALE_USE',
          source_id: { [Op.in]: saleUseChanges.map(change => change.change_id) },
          status: 'PENDING'
        },
        transaction,
        lock: transaction.LOCK.UPDATE
      });
      for (const settlement of pendingSettlements) {
        await settlement.update({
          status: 'CANCELLED',
          cancelled_at: new Date(),
          cancelled_by: user.staffId || null,
          cancelled_by_name: user.name || user.staffId || '',
          correction_reason: `销售退单 ${request.return_no} 退回${resourceType}权益`,
          update_time: new Date()
        }, { transaction });
      }
      await ResourceRightChangeOrder.update({
        approval_status: 'cancelled',
        remark: `销售退单 ${request.return_no} 已取消待处理资源事项`
      }, {
        where: {
          related_sale_order_id: order.order_id,
          sn_id: sn.sn_id,
          resource_type: resourceType,
          change_reason: 'SALE_RESOURCE_TASK',
          approval_status: { [Op.in]: ['pending_submit', 'pending_manager_review', 'rejected'] }
        },
        transaction
      });
      restored += 1;
      if (resourceType === 'GOV_SUBSIDY') restoredNationalSubsidy += 1;
    }
  }

  if (returnedEligibleItems.length === 0) {
    return { restored, restoredNationalSubsidy, policySubsidyRefundAmount: 0 };
  }

  const orderPayments = await OrderPayment.findAll({ where: { order_id: order.order_id }, transaction });
  const paymentMethodRows = orderPayments.length > 0
    ? await PaymentMethod.findAll({
      where: { code: { [Op.in]: orderPayments.map(payment => payment.payment_method) } },
      transaction
    })
    : [];
  const paymentNameByCode = new Map(paymentMethodRows.map(method => [method.code, method.name]));
  const policyPayments = orderPayments.filter(payment => {
    const method = paymentNameByCode.get(payment.payment_method) || payment.payment_method;
    return isPolicySubsidyReceivable({ method });
  });
  const policyPaymentTotal = policyPayments.reduce((sum, payment) => sum + Number(payment.amount || 0), 0)
    || Number(order.national_subsidy || 0);
  const eligibleGross = (order.OrderItems || []).reduce((sum, item) => {
    return selectedResourcesForReturn(item, order).includes('GOV_SUBSIDY')
      ? sum + Number(item.sale_price || 0) * Number(item.quantity || 0)
      : sum;
  }, 0);
  const returnedEligibleGross = returnedEligibleItems.reduce((sum, item) => {
    return sum + Number(item.unit_price || 0) * Number(item.quantity || 0);
  }, 0);
  const calculatedRefund = eligibleGross > 0
    ? money(policyPaymentTotal * Math.min(1, Math.max(0, returnedEligibleGross / eligibleGross)))
    : 0;
  // 国补退回金额按退回国补适用商品自动分摊，不能由申请人手工改写。
  const policySubsidyRefundAmount = money(Math.min(policyPaymentTotal, calculatedRefund));
  if (policySubsidyRefundAmount <= 0) return { restored, restoredNationalSubsidy, policySubsidyRefundAmount: 0 };

  const paymentRows = policyPayments.length > 0
    ? policyPayments
    : [{ payment_method: '国补POS-政策补贴应收', amount: policyPaymentTotal }];
  const paymentMethods = paymentRows === orderPayments
    ? paymentMethodRows
    : await PaymentMethod.findAll({ where: { code: { [Op.in]: paymentRows.map(payment => payment.payment_method) } }, transaction });
  const paymentNames = new Map(paymentMethods.map(method => [method.code, method.name]));
  const statementDate = getChinaDateString();
  const [statement] = await DailyStatement.findOrCreate({
    where: { store_id: order.store_id, statement_date: statementDate },
    defaults: {
      statement_id: generateUUID(),
      store_id: order.store_id,
      statement_date: statementDate,
      total_revenue: 0,
      total_order_count: 0,
      total_settled: 0,
      status: 'pending'
    },
    transaction
  });
  let allocated = 0;
  for (let index = 0; index < paymentRows.length; index += 1) {
    const payment = paymentRows[index];
    const isLast = index === paymentRows.length - 1;
    const amount = isLast
      ? money(policySubsidyRefundAmount - allocated)
      : money(policySubsidyRefundAmount * Number(payment.amount || 0) / Math.max(policyPaymentTotal, 0.01));
    allocated = money(allocated + amount);
    if (amount <= 0) continue;
    await DailyStatementDetail.create({
      detail_id: generateUUID(),
      statement_id: statement.statement_id,
      order_id: request.return_id,
      order_no: request.return_no,
      customer_name: order.customer_name || '',
      payment_method: paymentNames.get(payment.payment_method) || payment.payment_method,
      payment_code: payment.payment_method,
      business_type: 'national_subsidy_return',
      amount: -amount,
      settlement_account_id: await resolveSettlementAccount(order.store_id, paymentNames.get(payment.payment_method) || payment.payment_method, transaction),
      settled: 0
    }, { transaction });
  }
  await refreshDailyStatementTotals(statement, transaction);
  await request.update({ policy_subsidy_refund_amount: policySubsidyRefundAmount }, { transaction });
  return { restored, restoredNationalSubsidy, policySubsidyRefundAmount };
}

function isNationalSubsidyPayment(payment) {
  const method = String(payment?.method || payment?.payment_method || '').trim();
  return method.startsWith('\u56fd\u8865');
}

function isNationalSubsidyCustomerReceipt(payment) {
  const method = String(payment?.method || payment?.payment_method || '').trim();
  return isNationalSubsidyPayment(payment) && method.endsWith('-\u5ba2\u6237\u5b9e\u6536');
}

function normalizeDepositDeductions(data = {}) {
  const explicitItems = [
    data.depositItems,
    data.deposit_items,
    data.deposits
  ].find(Array.isArray);
  const source = explicitItems && explicitItems.length
    ? explicitItems
    : (Array.isArray(data.payments) ? data.payments.filter(isDepositPayment) : []);

  return source.map(item => ({
    depositId: firstNonEmpty(item, ['depositId', 'deposit_id', '_id']),
    depositNo: firstNonEmpty(item, ['depositNo', 'deposit_no']),
    customerName: firstNonEmpty(item, ['customerName', 'customer_name']),
    customerPhone: firstNonEmpty(item, ['customerPhone', 'customer_phone']),
    amount: money(firstNonEmpty(item, ['amount', 'deductionAmount', 'deduction_amount'], 0))
  }));
}

function getDepositAvailableAmount(deposit) {
  return money(Number(deposit.amount || 0) - Number(deposit.redeemed_amount || 0) - Number(deposit.refunded_amount || 0));
}

function assertDepositCreator(deposit, user, message = '只能核销自己收的定金单') {
  if (String(deposit.create_staff_id || '') !== String(user.staffId || '')) {
    const error = new Error(message);
    error.status = 403;
    throw error;
  }
}

function assertDepositStoreVisible(deposit, user) {
  assertStoreVisible(deposit.store_id, user, '无权访问该门店定金单');
}

function assertStoreVisible(storeId, user, message = '无权访问该门店数据') {
  if (user.accessibleStoreIds?.includes('*')) return;
  if (!(user.accessibleStoreIds || []).map(String).includes(String(storeId || ''))) {
    const error = new Error(message);
    error.status = 403;
    throw error;
  }
}

async function assertOrderStoreVisible(storeId, user, message = '无权访问该销售订单') {
  const store = await Store.findOne({
    where: { store_id: storeId, is_deleted: 0, status: 1 },
    attributes: ['store_id', 'distributor_id']
  });
  if (!store || !canAccessDistributor(user, store.distributor_id)) {
    const error = new Error(message);
    error.status = 403;
    throw error;
  }
  return store;
}

async function assertSalesOrderVisible(order, user) {
  // 查询角色优先校验，不能被其他经销商角色或追踪入口提前放行。
  if (isMallReportViewer(getUserRoles(user))) {
    if (!(user.accessibleStoreIds || []).map(String).includes(String(order?.store_id || ''))) {
      const error = new Error('无权访问该销售订单');
      error.status = 403;
      throw error;
    }
    if (order?.mall_report_status !== 'reported' || Number(order?.is_deleted || 0) !== 0) {
      const error = new Error('订单不存在');
      error.status = 404;
      throw error;
    }
    return;
  }
  const store = order?.Store || await Store.findByPk(order?.store_id, {
    attributes: ['store_id', 'distributor_id']
  });
  if (!order || !store || !canAccessDistributor(user, store.distributor_id)) {
    const error = new Error('无权访问该销售订单');
    error.status = 403;
    throw error;
  }
  const roles = getUserRoles(user);
  const isManager = isStoreManagerAccount(roles);
  const isDealer = isDealerTraceAccount(user) && !isManager;
  if (isDealer) return;

  // A manager's read/operation scope is their assigned store(s), not the
  // currently selected store. A regular employee may access only own orders,
  // including orders they created in another store of the same distributor.
  if (!isMallReportViewer(roles) && isManager) {
    const managerStoreIds = await resolveSalesOrderStoreIds(user);
    if (managerStoreIds.includes('*') || managerStoreIds.map(String).includes(String(order.store_id || ''))) return;
    const error = new Error('无权访问该销售订单');
    error.status = 403;
    throw error;
  }
  if (!isMallReportViewer(roles) && isStoreScopedAccount(roles) && isSalesOrderCreator(order, user)) {
    return;
  }

  const accessibleStoreIds = Array.isArray(user?.accessibleStoreIds)
    ? user.accessibleStoreIds.map(String)
    : [];
  if (!accessibleStoreIds.includes('*') && !accessibleStoreIds.includes(String(order.store_id || ''))) {
    const error = new Error('无权访问该销售订单');
    error.status = 403;
    throw error;
  }

  if (isMallReportViewer(getUserRoles(user))) {
    if (order.mall_report_status !== 'reported') {
      const error = new Error('该订单尚未上报商场');
      error.status = 404;
      throw error;
    }
    return;
  }

  const error = new Error('无权访问该销售订单');
  error.status = 403;
  throw error;
}

async function validateDepositReservation({ payment, user, customerPhone, payableBeforeDeposit, transaction }) {
  const depositId = payment.depositId || payment.deposit_id;
  if (!depositId) {
    throw archiveError('请选择需要占用的定金单');
  }
  const deposit = await DepositOrder.findOne({
    where: { deposit_id: depositId, is_deleted: 0 },
    transaction,
    lock: transaction.LOCK.UPDATE
  });
  if (!deposit) {
    throw archiveError('定金单不存在');
  }
  assertDepositCreator(deposit, user, '只能占用自己收的定金单');
  if (!['submitted', 'available', 'archived'].includes(deposit.status)) {
    throw archiveError('该定金单当前不可用于抵扣订单');
  }
  if (customerPhone && deposit.customer_phone && String(customerPhone).trim() !== String(deposit.customer_phone).trim()) {
    throw archiveError('定金单客户电话与当前订单客户电话不一致');
  }

  const availableAmount = getDepositAvailableAmount(deposit);
  if (availableAmount <= 0) {
    throw archiveError('定金单没有可核销余额');
  }
  const requestedAmount = money(payment.amount);
  if (requestedAmount <= 0) {
    throw archiveError('定金抵扣金额必须大于0');
  }
  if (requestedAmount > availableAmount) {
    throw archiveError('定金抵扣金额不能超过可用余额');
  }
  if (requestedAmount - payableBeforeDeposit > 0.01) {
    throw archiveError('定金抵扣金额不能超过订单应付金额');
  }

  return { deposit, amount: requestedAmount };
}

async function reserveDepositForOrder({ deposit, orderId, orderNo, amount, user, transaction }) {
  await DepositRedemption.create({
    redemption_id: generateUUID(),
    deposit_id: deposit.deposit_id,
    order_id: orderId,
    order_no: orderNo,
    amount,
    status: 'reserved',
    create_staff_id: user.staffId,
    create_user: user.name
  }, { transaction });

  await deposit.update({
    status: 'occupied',
    related_order_id: orderId,
    related_order_no: orderNo,
    update_time: new Date()
  }, { transaction });
}

async function redeemReservedDepositsForOrder(order, transaction = null) {
  const reservations = await DepositRedemption.findAll({
    where: { order_id: order.order_id, status: 'reserved' },
    transaction,
    lock: transaction?.LOCK?.UPDATE
  });

  for (const reservation of reservations) {
    const deposit = await DepositOrder.findByPk(reservation.deposit_id, {
      transaction,
      lock: transaction?.LOCK?.UPDATE
    });
    if (!deposit) {
      throw archiveError('订单关联的定金单不存在');
    }
    if (deposit.status !== 'occupied') {
      throw archiveError('订单关联的定金单不是已占用状态');
    }

    const redeemedAmount = money(
      Number(deposit.redeemed_amount || 0) + Number(reservation.amount || 0)
    );
    await deposit.update({
      redeemed_amount: redeemedAmount,
      status: 'redeemed',
      update_time: new Date()
    }, { transaction });
    await reservation.update({ status: 'redeemed' }, { transaction });
  }
}

async function releaseDepositRedemptionForOrder(order, transaction = null, reason = '订单取消') {
  const redemptions = await DepositRedemption.findAll({
    where: { order_id: order.order_id, status: { [Op.in]: ['reserved', 'active', 'redeemed'] } },
    transaction
  });
  for (const redemption of redemptions) {
    const deposit = await DepositOrder.findByPk(redemption.deposit_id, {
      transaction,
      lock: transaction?.LOCK?.UPDATE
    });
    if (deposit) {
      const wasReserved = redemption.status === 'reserved';
      const restoredRedeemedAmount = wasReserved
        ? money(deposit.redeemed_amount || 0)
        : Math.max(0, money(Number(deposit.redeemed_amount || 0) - Number(redemption.amount || 0)));
      await deposit.update({
        redeemed_amount: restoredRedeemedAmount,
        status: 'available',
        related_order_id: deposit.related_order_id === order.order_id ? null : deposit.related_order_id,
        related_order_no: deposit.related_order_no === order.order_no ? null : deposit.related_order_no,
        update_time: new Date()
      }, { transaction });
    }
    await redemption.update({
      status: 'voided',
      void_reason: reason,
      void_time: new Date()
    }, { transaction });
  }
}

function canSeeCost(user) {
  // 毛利查询属于已授权账号的经营查询能力，门店数据范围仍由 assertStoreVisible 控制。
  return Boolean(user && user.staffId);
}

async function findCurrentManufacturerPrice({ productId, pn, saleDate, supplierId = null, transaction = null }) {
  if (!pn) return null;
  const inputDate = saleDate ? new Date(saleDate) : new Date();
  const date = new Date(inputDate.getFullYear(), inputDate.getMonth(), inputDate.getDate());
  return ManufacturerPriceHistory.findOne({
    where: {
      pn,
      [Op.and]: [
        { effective_date: { [Op.lte]: date } },
        {
          [Op.or]: [
            { expire_date: null },
            { expire_date: { [Op.gte]: date } }
          ]
        },
        {
          [Op.or]: [
            { product_id: productId },
            { product_id: null },
            { product_id: '' }
          ]
        }
      ]
    },
    order: [['effective_date', 'DESC'], ['created_at', 'DESC']],
    transaction
  });
}

async function findActiveManufacturerPolicies({ supplierId, productId, pn, saleDate, transaction = null }) {
  if (!supplierId) return [];
  const inputDate = saleDate ? new Date(saleDate) : new Date();
  const date = new Date(inputDate.getFullYear(), inputDate.getMonth(), inputDate.getDate());
  return ManufacturerRebatePolicy.findAll({
    where: {
      supplier_id: supplierId,
      status: 1,
      [Op.and]: [
        {
          [Op.or]: [
            { start_date: null },
            { start_date: { [Op.lte]: date } }
          ]
        },
        {
          [Op.or]: [
            { end_date: null },
            { end_date: { [Op.gte]: date } }
          ]
        },
        {
          [Op.or]: [
            { product_id: productId },
            { product_id: null },
            { product_id: '' }
          ]
        },
        {
          [Op.or]: [
            { pn },
            { pn: null },
            { pn: '' }
          ]
        }
      ]
    },
    order: [['create_time', 'DESC']],
    transaction
  });
}

function calculatePolicyRebate(policy, baseAmount) {
  if (policy.rebate_calculation_type === 'percentage') {
    return money(baseAmount * Number(policy.rebate_rate || 0) / 100);
  }
  return money(policy.rebate_amount || 0);
}

function calculateCostAdjustment(policy, rebateAmount) {
  if (!policy.affect_sales_settlement_cost) return 0;
  let amount = 0;
  if (policy.cost_adjustment_type === 'fixed_amount') {
    amount = Number(policy.cost_adjustment_value || 0);
  } else if (policy.cost_adjustment_type === 'percentage') {
    amount = rebateAmount * Number(policy.cost_adjustment_value || 0) / 100;
  } else {
    amount = 0;
  }
  const max = Number(policy.max_cost_adjustment_amount || 0);
  if (max > 0) amount = Math.min(amount, max);
  return money(amount);
}

async function createEstimateAndAdjustment({
  order,
  item,
  priceHistory,
  policy,
  policyName,
  policyType,
  rebateAmount,
  quantity = 1,
  unitPriceDelta = 0,
  sourcePolicyBatchNo = null,
  affectCost,
  costAdjustmentAmount,
  originalInventoryCost,
  originalPickupPrice,
  currentPickupPrice,
  finalSalesSettlementCost,
  distributorId,
  remark,
  createEstimate = true,
  transaction
}) {
  const estimateId = createEstimate ? generateUUID() : null;
  const snSupplier = (item.sn_id || item.sn_code)
    ? await ProductSn.findOne({
      where: item.sn_id ? { sn_id: item.sn_id } : { sn_code: item.sn_code },
      attributes: ['supplier_id', 'supplier_name'],
      transaction
    })
    : null;
  const supplierId = priceHistory?.supplier_id || policy?.supplier_id || snSupplier?.supplier_id || '';
  const supplierName = priceHistory?.supplier_name || policy?.supplier_name || snSupplier?.supplier_name || '';
  if (createEstimate) await RebateEstimate.create({
    estimate_id: estimateId,
    distributor_id: distributorId,
    sales_order_id: order.order_id,
    sales_order_no: order.order_no,
    sales_order_item_id: item.item_id,
    supplier_id: supplierId,
    supplier_name: supplierName,
    product_id: item.product_id,
    product_name: item.product_name,
    pn: item.pn_code,
    sn: item.sn_code,
    policy_id: policy?.policy_id || null,
    policy_name: policyName,
    policy_type: policyType,
    rebate_estimate_amount: rebateAmount,
    quantity,
    unit_price_delta: unitPriceDelta,
    source_policy_batch_no: sourcePolicyBatchNo,
    status: 'estimated',
    source_type: 'manufacturer_policy',
    source_id: estimateId,
    remark
  }, { transaction });

  if (createEstimate) await createPendingSettlement({
    sourceType: 'MANUFACTURER_REBATE', sourceId: estimateId,
    sn: { sn_id: item.sn_id || `NO_SN_${item.item_id}`, sn_code: item.sn_code || '', product_id: item.product_id },
    resourceType: 'MANUFACTURER_REBATE', amount: rebateAmount,
    counterpartyId: supplierId || null,
    counterpartyName: supplierName,
    distributorId,
    remark: `销售订单 ${order.order_no} 厂商返利预估到账确认`, transaction
  });

  await SalesSettlementCostAdjustment.create({
    id: generateUUID(),
    sales_order_id: order.order_id,
    sales_order_no: order.order_no,
    sales_order_item_id: item.item_id,
    supplier_id: priceHistory?.supplier_id || policy?.supplier_id || '',
    supplier_name: priceHistory?.supplier_name || policy?.supplier_name || '',
    product_id: item.product_id,
    product_name: item.product_name,
    pn: item.pn_code,
    sn: item.sn_code,
    original_inventory_cost: originalInventoryCost,
    original_pickup_price: originalPickupPrice,
    current_pickup_price_at_sale: currentPickupPrice,
    policy_id: policy?.policy_id || null,
    policy_name: policyName,
    policy_type: policyType,
    rebate_estimate_id: estimateId,
    rebate_estimate_amount: rebateAmount,
    affect_sales_settlement_cost: affectCost ? 1 : 0,
    cost_adjustment_amount: costAdjustmentAmount,
    final_sales_settlement_cost: finalSalesSettlementCost,
    remark
  }, { transaction });
}

async function calculateSalesSettlementCosts(order, transaction = null, options = {}) {
  const existing = await SalesSettlementCostAdjustment.count({
    where: { sales_order_id: order.order_id },
    transaction
  });
  if (existing > 0 && !options.force) return;

  if (options.force) {
    const manualConfirmationCount = await RebateEstimate.count({
      where: { sales_order_id: order.order_id, source_type: 'manufacturer_rebate_confirmation' }, transaction
    });
    if (manualConfirmationCount > 0) throw Object.assign(new Error('该订单已生成厂商返利人工确认单，不能重算结算成本'), { status: 409 });
    const estimates = await RebateEstimate.findAll({ where: { sales_order_id: order.order_id }, attributes: ['estimate_id'], transaction });
    const estimateIds = estimates.map(item => item.estimate_id);
    if (estimateIds.length > 0) {
      const settledCount = await ResourceSettlement.count({ where: { source_type: 'MANUFACTURER_REBATE', source_id: { [Op.in]: estimateIds }, status: 'SETTLED' }, transaction });
      if (settledCount > 0) throw Object.assign(new Error('该订单的厂商返利已下账，不能重算'), { status: 409 });
      await ResourceSettlement.destroy({ where: { source_type: 'MANUFACTURER_REBATE', source_id: { [Op.in]: estimateIds }, status: 'PENDING' }, transaction });
    }
    await SalesSettlementCostAdjustment.destroy({ where: { sales_order_id: order.order_id }, transaction });
    await RebateEstimate.destroy({ where: { sales_order_id: order.order_id }, transaction });
  }

  const items = await OrderItem.findAll({ where: { order_id: order.order_id }, transaction });
  const orderStore = await Store.findByPk(order.store_id, { attributes: ['distributor_id'], transaction });
  const distributorId = orderStore?.distributor_id || null;
  const productIds = [...new Set(items.map(item => item.product_id).filter(Boolean))];
  const products = await Product.findAll({where:{product_id:{[Op.in]:productIds}},raw:true,transaction});
  const byProduct = new Map(products.map(p=>[p.product_id,p]));
  const avg = require('../inventory/movingAverage');
  const saleDate = options.saleDate || new Date();

  for (const item of items) {
    const snRecord = item.sn_code || item.sn_id
      ? await ProductSn.findOne({ where: { ...(item.sn_code ? {sn_code:item.sn_code} : {}), product_id: item.product_id, ...(item.sn_id ? { sn_id: item.sn_id } : {}), ...(item.pn_code ? { pn_code: item.pn_code } : {}) }, transaction })
      : null;
    const product = byProduct.get(item.product_id);
    let originalInventoryCost = null;
    if (options.force) {
      // Recalculating rebates must not pull a new inventory cycle into an archived sale.
      originalInventoryCost = require('../../utils/costKnowledge').costAmount(item.original_inventory_cost);
    } else if (snRecord) {
      originalInventoryCost = require('../../utils/costKnowledge').costAmount(snRecord.inbound_price);
    } else if (!item.sn_code && !item.sn_id && avg.physical(product)) {
      // The stock has already been deducted here. Read the pre-deduction plan, including the final unit.
      originalInventoryCost = require('./stockEvidence').frozenValue(transaction,item)?.unitCost ?? null;
    } else if (product && Number(product.need_sn)===0 && !avg.physical(product)) {
      // Non-stock services keep their separate service policy.
      const price = await ProductPrice.findOne({where:{product_id:item.product_id,status:1},transaction});
      originalInventoryCost = money(price?.cost_price ?? 0);
    }
    const originalPickupPrice = money(snRecord?.original_pickup_price || snRecord?.inbound_price || item.original_pickup_price || 0);
    const pickupHistory = await findCurrentManufacturerPrice({
      productId: item.product_id,
      pn: item.pn_code,
      supplierId: snRecord?.supplier_id,
      saleDate: snRecord?.original_inbound_time || snRecord?.inbound_time || order.create_time,
      transaction
    });
    const priceHistory = await findCurrentManufacturerPrice({
      productId: item.product_id,
      pn: item.pn_code,
      supplierId: snRecord?.supplier_id,
      saleDate,
      transaction
    });
    const currentPickupPrice = money(priceHistory?.pickup_price || 0);
    const inventorySupplier = snRecord?.supplier_id ? await Supplier.findByPk(snRecord.supplier_id, { attributes: ['supplier_id', 'is_service_provider'], transaction }) : null;
    const isServiceProvider = Boolean(inventorySupplier && Number(inventorySupplier.is_service_provider) !== 0);
    const pickupSettlementPrice = money(pickupHistory?.settlement_price || (isServiceProvider ? 0 : originalPickupPrice));
    const currentSettlementPrice = money(priceHistory?.settlement_price || priceHistory?.pickup_price || 0);
    const manufacturerRebateRight = snRecord ? await InventoryResourceRight.findOne({
      where: { sn_id: snRecord.sn_id, resource_type: 'MANUFACTURER_REBATE' }, transaction
    }) : null;
    const unitPriceDelta = pickupSettlementPrice > 0 && currentSettlementPrice > 0
      ? money(currentSettlementPrice - pickupSettlementPrice)
      : 0;
    const p0DifferenceAmount = unitPriceDelta > 0 ? unitPriceDelta : 0;

    let totalCostAdjustment = 0;
    const pendingRows = [];

    if (p0DifferenceAmount > 0) {
      totalCostAdjustment += p0DifferenceAmount;
      pendingRows.push({
        policy: null,
        policyName: 'P差',
        policyType: 'p0_difference',
        rebateAmount: money(p0DifferenceAmount * Number(item.quantity || 1)),
        unitPriceDelta,
        affectCost: true,
        costAdjustmentAmount: p0DifferenceAmount,
        remark: `PO价保 = 归档日结算价 ${currentSettlementPrice.toFixed(2)} - 提货时结算价 ${pickupSettlementPrice.toFixed(2)}，数量 ${Number(item.quantity || 1)}`
      });
    }

    const policies = await findActiveManufacturerPolicies({
      supplierId: priceHistory?.supplier_id,
      productId: item.product_id,
      pn: item.pn_code,
      saleDate,
      transaction
    });
    const policyContent = [priceHistory?.so_policy, priceHistory?.po_policy, priceHistory?.other_policy, priceHistory?.remark, ...policies.map(policy => policy.policy_name), ...policies.map(policy => policy.remark)]
      .map(value => String(value || '').trim()).filter(Boolean).filter((value, index, values) => values.indexOf(value) === index).join('；');
    const hasPolicyInEffect = Boolean(priceHistory && (
      String(priceHistory.po_policy || '').trim()
    ));
    const needsManualManufacturerRebate = Boolean(manufacturerRebateRight && hasPolicyInEffect && item.sn_code);
    if (needsManualManufacturerRebate) {
      const confirmationId = generateUUID();
      await RebateEstimate.create({
        estimate_id: confirmationId,
        distributor_id: distributorId,
        store_id: order.store_id,
        applicant_staff_id: order.create_staff_id || null,
        applicant_name: order.create_user || '',
        sales_order_id: order.order_id,
        sales_order_no: order.order_no,
        sales_order_item_id: item.item_id,
        supplier_id: snRecord.supplier_id || priceHistory?.supplier_id || '',
        supplier_name: snRecord.supplier_name || priceHistory?.supplier_name || '',
        product_id: item.product_id,
        product_name: item.product_name,
        pn: item.pn_code,
        sn: item.sn_code,
        sn_id: snRecord.sn_id,
        sale_price: money(item.sale_price || 0),
        original_pickup_price: originalPickupPrice,
        pickup_price_at_sale: money(priceHistory?.pickup_price || 0),
        settlement_price_at_sale: currentSettlementPrice,
        po_rebate_amount_at_sale: money(priceHistory?.po_rebate_amount || 0),
        po_extra_resource_at_sale: String(priceHistory?.extra_resource || '').slice(0, 255),
        pickup_policy_at_sale: String(priceHistory?.pickup_policy || '').slice(0, 512),
        policy_remark: String(priceHistory?.remark || '').slice(0, 512),
        po_policy_at_sale: String(priceHistory?.po_policy || '').slice(0, 512),
        so_policy_at_sale: String(priceHistory?.so_policy || '').slice(0, 512),
        other_policy_at_sale: String(priceHistory?.other_policy || '').slice(0, 512),
        policy_content: policyContent.slice(0, 1000),
        policy_name: policies[0]?.policy_name || (priceHistory?.pickup_policy ? '提货政策' : '厂商返利政策'),
        policy_type: 'manual_confirmation',
        rebate_estimate_amount: 0,
        quantity: 1,
        status: 'pending_confirmation',
        source_type: 'manufacturer_rebate_confirmation',
        source_id: confirmationId,
        remark: '销售归档后由审批人按实际厂商政策填写返利金额'
      }, { transaction });
    }

    const poRebateAmount = money(Number(priceHistory?.po_rebate_amount || 0) * Number(item.quantity || 1));
    if (!needsManualManufacturerRebate && poRebateAmount > 0) {
      const poProfitAdjustment = money(Number(priceHistory.po_rebate_amount || 0) * 0.8);
      totalCostAdjustment += poProfitAdjustment;
      pendingRows.push({
        policy: null,
        policyName: 'NB政策PO后返',
        policyType: 'po_rebate',
        rebateAmount: poRebateAmount,
        affectCost: true,
        costAdjustmentAmount: poProfitAdjustment,
        unitPriceDelta: Number(priceHistory.po_rebate_amount || 0),
        remark: `NB政策批次 ${priceHistory.import_batch_no || '-'}；单件后返 ${Number(priceHistory.po_rebate_amount || 0).toFixed(2)} × 数量 ${Number(item.quantity || 1)}`
      });
    }

    for (const policy of policies) {
      if (policy.policy_type === 'p0_difference') continue;
      if (Number(priceHistory?.po_rebate_amount || 0) > 0 && ['PO_REWARD', 'po_rebate', 'po_reward', 'po_after_rebate'].includes(String(policy.policy_type || '').toLowerCase())) continue;
      const rebateUnitAmount = calculatePolicyRebate(policy, originalInventoryCost);
      if (rebateUnitAmount <= 0) continue;
      const rebateAmount = needsManualManufacturerRebate ? 0 : money(rebateUnitAmount * Number(item.quantity || 1));
      const costAdjustmentAmount = calculateCostAdjustment(policy, rebateUnitAmount);
      totalCostAdjustment += costAdjustmentAmount;
      pendingRows.push({
        policy,
        policyName: policy.policy_name,
        policyType: policy.policy_type,
        rebateAmount,
        unitPriceDelta: rebateUnitAmount,
        affectCost: !!policy.affect_sales_settlement_cost,
        costAdjustmentAmount,
        remark: policy.cost_adjustment_remark || policy.remark || ''
      });
    }

    totalCostAdjustment = money(totalCostAdjustment);
    const finalSalesSettlementCost = originalInventoryCost === null ? null : money(Math.max(0, originalInventoryCost - totalCostAdjustment));
    const salesGrossProfit = finalSalesSettlementCost === null ? null : money(Number(item.subtotal || 0) - finalSalesSettlementCost * Number(item.quantity || 1));

    for (const row of pendingRows) {
      await createEstimateAndAdjustment({
        order,
        item,
        priceHistory,
        policy: row.policy,
        policyName: row.policyName,
        policyType: row.policyType,
        rebateAmount: row.rebateAmount,
        quantity: Number(item.quantity || 1),
        unitPriceDelta: row.unitPriceDelta || 0,
        sourcePolicyBatchNo: priceHistory?.import_batch_no || null,
        affectCost: row.affectCost,
        costAdjustmentAmount: row.costAdjustmentAmount,
        originalInventoryCost,
        originalPickupPrice,
        currentPickupPrice,
        finalSalesSettlementCost,
        distributorId,
        remark: row.remark,
        createEstimate: !(needsManualManufacturerRebate && row.policy),
        transaction
      });
    }

    await item.update({
      original_inventory_cost: originalInventoryCost,
      original_pickup_price: originalPickupPrice,
      current_pickup_price_at_sale: currentPickupPrice,
      p0_difference_amount: p0DifferenceAmount,
      cost_adjustment_amount: totalCostAdjustment,
      sales_settlement_cost: finalSalesSettlementCost,
      sales_gross_profit: salesGrossProfit
    }, { transaction });
  }
}

function isCancelStatus(status) {
  return ['cancelled', 'canceled', 'voided', '已取消', '作废', '已作废'].includes(String(status || ''));
}

function isSalesReturnInProgressStatus(status) {
  return [
    'return_pending',
    'return_inbound',
    'returning',
    '已发起退单申请',
    '退单审批中',
    '退库处理中',
    '退货入库中'
  ].includes(String(status || '').trim());
}

function getSalesReturnStatusLabel(status) {
  const normalized = String(status || '').trim();
  if (['return_pending', 'returning', '已发起退单申请', '退单审批中'].includes(normalized)) return '退单审批中';
  if (['return_inbound', '退库处理中', '退货入库中'].includes(normalized)) return '退货入库中';
  if (['returned', '退单', '已退单'].includes(normalized)) return '已退单';
  return normalized || '退单处理中';
}

async function reserveInventoryForOrder(order, transaction = null) {
  const items = await OrderItem.findAll({ where: { order_id: order.order_id }, order:[['item_id','ASC']], transaction });
  if (!items.length) {
    throw archiveError('订单中没有商品，无法占用库存');
  }
  assertUniqueOrderSnItems(items, '订单');

  const productIds = [...new Set(items.map(i => i.product_id).filter(Boolean))];
  const products = await Product.findAll({ where: { product_id: { [Op.in]: productIds }, is_deleted: 0, status: 1 }, transaction });
  const productMap = new Map(products.map(product => [product.product_id, product]));
  const operations = [];

  for (const item of items) {
    const product = productMap.get(item.product_id);
    if (!product) {
      throw archiveError(`商品 ${item.product_id || item.product_name || ''} 不存在`);
    }

    const quantity = Number(item.quantity || 1);
    if (Number(product.need_sn || 0) === 1) {
      const snCode = String(item.sn_code || '').trim();
      if (!snCode) {
        throw archiveError(`商品 ${item.product_name || product.name} 需要SN管理，请先填写SN码`);
      }

      const snWhere = {
        sn_code: snCode,
        product_id: item.product_id,
        store_id: order.store_id,
        status: 'in_stock',
        is_deleted: 0
      };
      if (item.pn_code) snWhere.pn_code = item.pn_code;

      const snRecord = await ProductSn.findOne({ where: snWhere, transaction });
      if (!snRecord) {
        throw archiveError(`SN码 [${snCode}] 在当前门店没有可用库存，不能提交订单`);
      }
      if (!(await isSalesWarehouseSn(snRecord, transaction))) {
        throw archiveError(`SN码 [${snCode}] 不在销售仓，不允许直接销售`);
      }

      operations.push({ item, quantity, snRecord, inventoryType: snRecord.inventory_type || 'normal_qty' });
    } else {
      await assertAvailableInventory(item, product, order.store_id, quantity, '提交订单', transaction);
      operations.push({ item, quantity, inventoryType: 'normal_qty' });
    }
  }

  await allocateSalesRows(operations,order.store_id,transaction);
  for (const op of operations) {
    if (op.snRecord) {
      await op.snRecord.update({ status: 'reserved' }, { transaction });
      if (!op.item.sn_id) {
        await op.item.update({ sn_id: op.snRecord.sn_id }, { transaction });
      }
    }
    if (!op.snRecord) {
      await applySalesInventoryAllocations(op.inventoryAllocations,transaction,op.item);
      continue;
    }
    await _moveInventoryToPending(op.item.product_id, order.store_id, op.inventoryType, op.quantity, transaction);
    if (op.snRecord) {
      await syncSerializedInventoryBalance({
        productId: op.item.product_id,
        storeId: order.store_id,
        transaction
      });
    }
  }
}

async function releaseReservedInventoryForOrder(order, transaction = null) {
  const items = await OrderItem.findAll({ where: { order_id: order.order_id }, transaction });
  for (const item of items) {
    const quantity = Number(item.quantity || 1);
    let inventoryType = 'normal_qty';
    let restoredSn = false;

    if (item.sn_code) {
      const snWhere = {
        sn_code: String(item.sn_code).trim(),
        product_id: item.product_id,
        store_id: order.store_id,
        status: 'reserved',
        is_deleted: 0
      };
      if (item.pn_code) snWhere.pn_code = item.pn_code;
      const snRecord = await ProductSn.findOne({ where: snWhere, transaction });
      if (snRecord) {
        inventoryType = snRecord.inventory_type || 'normal_qty';
        await snRecord.update({ status: 'in_stock' }, { transaction });
        restoredSn = true;
      }
    }

    if (!restoredSn && await require('./stockEvidence').settleReservation(item,order.store_id,transaction,true)) continue;
    await _releasePendingInventory(item.product_id, order.store_id, inventoryType, quantity, transaction);
    if (restoredSn) {
      await syncSerializedInventoryBalance({
        productId: item.product_id,
        storeId: order.store_id,
        transaction
      });
    }
  }
}

async function assertAvailableInventory(item, product, storeId, quantity, actionText, transaction = null) {
  const inventoryPlan = await buildSalesInventoryPlan(item.product_id, storeId, quantity, transaction);
  const totalStock = inventoryPlan.totalStock;
  if (totalStock < quantity) {
    throw archiveError(`商品 ${item.product_name || product.name} 库存不足(可用:${totalStock}, 需要:${quantity})，不能${actionText}`);
  }
  return inventoryPlan.rows[0] || null;
}

function inventoryQueryOptions(transaction) {
  const options = { transaction };
  if (transaction?.LOCK?.UPDATE) options.lock = transaction.LOCK.UPDATE;
  return options;
}

function getSalesInventoryQuantities(row) {
  const detailTotal = Number(row.regular_qty || 0) +
    Number(row.subsidy_qty || 0) +
    Number(row.second_qty || 0);
  return {
    normal: Math.max(Number(row.normal_qty || 0), detailTotal)
  };
}

function sortSalesInventoryRows(rows) {
  return [...rows].sort((left, right) => {
    const locationCompare = String(left.location_id || '').localeCompare(String(right.location_id || ''));
    if (locationCompare !== 0) return locationCompare;
    return String(left.inventory_id || '').localeCompare(String(right.inventory_id || ''));
  });
}

async function findSalesInventoryRows(productId, storeId, transaction = null) {
  const rows = await Inventory.findAll({
    where: { product_id: productId, store_id: storeId },
    ...inventoryQueryOptions(transaction)
  });
  const locationIds = [...new Set(rows.map(row => String(row.location_id || '')).filter(Boolean))];
  if (!locationIds.length) return [];

  const salesLocations = await Location.findAll({
    where: {
      location_id: { [Op.in]: locationIds },
      type: 'normal_qty',
      status: 1
    },
    attributes: ['location_id'],
    ...inventoryQueryOptions(transaction)
  });
  const salesLocationIds = new Set(salesLocations.map(location => String(location.location_id)));
  return rows.filter(row => salesLocationIds.has(String(row.location_id || '')));
}

function buildSalesInventoryPlanFromRows(rows, quantity, used = new Map()) {
  const orderedRows = sortSalesInventoryRows(rows || []);
  const quantities = new Map(orderedRows.map(row => [row, getSalesInventoryQuantities(row)]));
  const allocations = [];
  let remaining = Math.max(0, Number(quantity) || 0);

  for (const row of orderedRows) {
    if (remaining <= 0) break;
    const available = Math.max(0, Number(quantities.get(row)?.normal || 0) - (used.get(row) || 0));
    if (available <= 0) continue;
    const allocated = Math.min(available, remaining);
    allocations.push({ row, kind: 'normal', quantity: allocated });
    used.set(row,(used.get(row)||0)+allocated);
    remaining -= allocated;
  }

  const totalStock = orderedRows.reduce((sum, row) => {
    const stock = quantities.get(row);
    return sum + stock.normal;
  }, 0);
  return { rows: orderedRows, allocations, totalStock, remaining };
}

async function allocateSalesRows(operations,storeId,transaction) {
  const rows = new Map(), used = new Map();
  for (const op of operations) {
    if (op.snRecord || op.inventoryReserved) continue;
    const id = op.item.product_id;
    if (!rows.has(id)) rows.set(id,await findSalesInventoryRows(id,storeId,transaction));
    const plan = buildSalesInventoryPlanFromRows(rows.get(id),op.quantity,used);
    if (plan.remaining) throw archiveError(`商品 ${op.item.product_name || op.product?.name || id} 库存不足(可用:${op.quantity-plan.remaining}, 需要:${op.quantity})，不能归档`);
    op.inventoryAllocations = plan.allocations;
  }
  await require('./stockEvidence').capture(operations,transaction);
}

async function buildSalesInventoryPlan(productId, storeId, quantity, transaction = null) {
  const rows = await findSalesInventoryRows(productId, storeId, transaction);
  return buildSalesInventoryPlanFromRows(rows, quantity);
}

async function applySalesInventoryAllocations(allocations, transaction = null, reservation = null) {
  const states = new Map();
  for (const allocation of allocations || []) {
    const row = allocation.row;
    if (!states.has(row)) {
      states.set(row, {
        row,
        normal_qty: Number(row.normal_qty || 0),
        regular_qty: Number(row.regular_qty || 0),
        subsidy_qty: Number(row.subsidy_qty || 0),
        second_qty: Number(row.second_qty || 0)
      });
    }

    const state = states.get(row);
    const quantity = Math.max(0, Number(allocation.quantity) || 0);
    const detailColumns = ['regular_qty', 'subsidy_qty', 'second_qty'];
    const detailTotal = detailColumns.reduce((sum, column) => sum + state[column], 0);
    const currentNormal = Math.max(state.normal_qty, detailTotal);
    const deductFromNormal = Math.min(currentNormal, quantity);
    state.normal_qty = currentNormal - deductFromNormal;
    let detailRemaining = deductFromNormal;
    for (const column of detailColumns) {
      if (detailRemaining <= 0) break;
      const deduct = Math.min(state[column], detailRemaining);
      state[column] -= deduct;
      detailRemaining -= deduct;
    }
  }

  for (const state of states.values()) {
    const allocation = reservation && allocations.find(a=>a.row===state.row);
    const foundationReceipt = allocation ? {productId:reservation.product_id,
      costLayers:allocation.layers?.map(l=>({...l,reservationItemId:reservation.item_id}))} : null;
    await state.row.update({
      ...(allocation ? {pending_qty:Number(state.row.pending_qty||0)+allocation.quantity} : {}),
      normal_qty: state.normal_qty,
      regular_qty: state.regular_qty,
      subsidy_qty: state.subsidy_qty,
      second_qty: state.second_qty
    }, { transaction, foundationReceipt });
  }
}

async function validateAndDeductInventoryForArchive(order, transaction = null, {
  deduct = true,
  inventoryReserved = false
} = {}) {
  const items = await OrderItem.findAll({ where: { order_id: order.order_id }, order:[['item_id','ASC']], transaction });
  if (!items.length) {
    throw archiveError('订单中没有商品，无法归档');
  }
  assertUniqueOrderSnItems(items, '订单');
  const pendingProduct = items.find(item => !String(item.product_id || '').trim());
  if (pendingProduct) {
    throw archiveError(`商品「${pendingProduct.product_name || pendingProduct.item_id}」待补档，请选择正式商品后归档`);
  }

  const pnCodes = [...new Set(items.map(item => normalizePnCode(item.pn_code)).filter(Boolean))];
  const pnRows = pnCodes.length
    ? await ProductPn.findAll({
      where: {
        [Op.and]: [sequelize.where(
          sequelize.fn('LOWER', sequelize.fn('REPLACE', sequelize.fn('TRIM', sequelize.col('pn_code')), ' ', '')),
          { [Op.in]: pnCodes.map(code => code.toLowerCase()) }
        )],
        is_deleted: 0,
        status: 1
      },
      transaction
    })
    : [];
  const pnMap = new Map(pnRows.map(row => [normalizePnCode(row.pn_code), row]));

  for (const item of items) {
    const pnCode = String(item.pn_code || '').trim();
    const pnKey = normalizePnCode(pnCode);
    if (!pnCode) {
      throw archiveError(`商品 ${item.product_name || item.item_id} 缺少PN码，不能归档`);
    }
    const pnRecord = pnMap.get(pnKey);
    if (!pnRecord) {
      throw archiveError(`PN码 [${pnCode}] 不存在，不能归档`);
    }
    if (item.product_id && String(item.product_id) !== String(pnRecord.product_id)) {
      throw archiveError(`PN码 [${pnCode}] 与订单商品不匹配，不能归档`);
    }
  }

  const productIds = [...new Set(items.map(i => String(i.product_id || '')).filter(Boolean))];
  const products = productIds.length
    ? await Product.findAll({ where: { product_id: { [Op.in]: productIds }, is_deleted: 0, status: 1 }, transaction })
    : [];
  const productMap = new Map(products.map(product => [String(product.product_id), product]));
  const reservedPendingByProduct = new Map();
  if (inventoryReserved && productIds.length) {
    const reservedInventoryRows = await Inventory.findAll({
      where: { product_id: { [Op.in]: productIds }, store_id: order.store_id },
      ...inventoryQueryOptions(transaction)
    });
    for (const row of reservedInventoryRows) {
      const productId = String(row.product_id || '');
      reservedPendingByProduct.set(
        productId,
        Number(reservedPendingByProduct.get(productId) || 0) + Number(row.pending_qty || 0)
      );
    }
  }
  const operations = [];

  for (const item of items) {
    const product = productMap.get(String(item.product_id || ''));
    if (!product) {
      throw archiveError(`PN码 [${item.pn_code || ''}] 对应的商品不存在，不能归档`);
    }

    const pnCode = String(item.pn_code || '').trim();
    const pnRecord = pnMap.get(normalizePnCode(pnCode));
    if (!pnRecord || String(pnRecord.product_id) !== String(product.product_id)) {
      throw archiveError(`PN码 [${pnCode}] 不存在，不能归档`);
    }

    const quantity = Number(item.quantity || 1);
    const snCode = String(item.sn_code || '').trim();
    if (product.need_sn === 1) {
      if (!snCode) {
        throw archiveError(`商品 ${item.product_name || product.name} 需要SN管理，请先补充SN码后再归档`);
      }

      const snWhere = {
        sn_code: snCode,
        pn_code: pnCode,
        ...(item.sn_id ? { sn_id: item.sn_id } : {}),
        product_id: item.product_id,
        store_id: order.store_id,
        status: { [Op.in]: ['reserved', 'in_stock'] },
        is_deleted: 0
      };

      const snRecord = await ProductSn.findOne({ where: snWhere, transaction });
      if (!snRecord || normalizePnCode(snRecord.pn_code) !== normalizePnCode(pnCode)) {
        throw archiveError(`SN码 [${snCode}] 在当前门店没有可用库存，不能归档`);
      }
      if (!(await isSalesWarehouseSn(snRecord, transaction))) {
        throw archiveError(`SN码 [${snCode}] 不在销售仓，不允许直接销售`);
      }
      if (!item.sn_id) {
        await item.update({ sn_id: snRecord.sn_id }, { transaction });
        item.sn_id = snRecord.sn_id;
      }

      operations.push({
        item,
        product,
        quantity,
        snRecord,
        inventoryType: snRecord.inventory_type || 'normal_qty',
        fromPending: snRecord.status === 'reserved'
      });
    } else {
      if (snCode) {
        const optionalSn = await ProductSn.findOne({
          where: {
            sn_code: snCode,
            pn_code: pnCode,
            ...(item.sn_id ? { sn_id: item.sn_id } : {}),
            product_id: item.product_id,
            store_id: order.store_id,
            status: { [Op.in]: ['reserved', 'in_stock'] },
            is_deleted: 0
          },
          transaction
        });
        if (!optionalSn || normalizePnCode(optionalSn.pn_code) !== normalizePnCode(pnCode)) {
          throw archiveError(`SN码 [${snCode}] 不存在或与PN码不匹配，不能归档`);
        }
        if (!(await isSalesWarehouseSn(optionalSn, transaction))) {
          throw archiveError(`SN码 [${snCode}] 不在销售仓，不允许直接销售`);
        }
        if (!item.sn_id) {
          await item.update({ sn_id: optionalSn.sn_id }, { transaction });
        }
      }
      if (inventoryReserved) {
        const productId = String(item.product_id || '');
        const pendingQty = Number(reservedPendingByProduct.get(productId) || 0);
        if (pendingQty < quantity) {
          throw archiveError(`商品 ${item.product_name || product.name} 预占库存不足(可用:${pendingQty}，需要:${quantity})，不能归档`);
        }
        reservedPendingByProduct.set(productId, pendingQty - quantity);
        operations.push({
          item,
          product,
          quantity,
          inventoryType: 'normal_qty',
          inventoryAllocations: [],
          inventoryReserved: true
        });
        continue;
      }

      operations.push({item,product,quantity,inventoryType:'normal_qty'});
    }
  }

  await allocateSalesRows(operations,order.store_id,transaction);
  if (!deduct) {
    for (const op of operations) if (op.inventoryReserved)
      await require('./stockEvidence').settleReservation(op.item,order.store_id,transaction,false,true);
    return operations;
  }

  for (const op of operations) {
    if (op.snRecord) {
      await op.snRecord.update({ status: 'sold' }, { transaction });
      await _finalizePendingInventory(op.item.product_id, order.store_id, op.quantity, transaction);
      await syncSerializedInventoryBalance({
        productId: op.item.product_id,
        storeId: order.store_id,
        transaction
      });
      if (!op.item.sn_id) {
        await op.item.update({ sn_id: op.snRecord.sn_id }, { transaction });
      }
    }

    if (op.inventoryReserved && !await require('./stockEvidence').settleReservation(op.item,order.store_id,transaction)) {
      await _finalizePendingInventory(op.item.product_id, order.store_id, op.quantity, transaction);
    }
  }
  await applySalesInventoryAllocations(operations.flatMap(op=>op.inventoryAllocations || []),transaction);
  return operations;
}

async function previewSaleStock(order,lines,transaction) {
  if (!transaction?.LOCK?.UPDATE || !['draft','未归档'].includes(order.order_status) || Number(order.inventory_reserved)) return;
  const evidence = require('./stockEvidence');
  const used = new Map(), rows = new Map(), operations = [];
  for (const l of [...lines].sort((a,b)=>Number(a.itemId)-Number(b.itemId))) {
    if (!l.isNonSnProduct || !l.productId || l.snCode || l.salesCostPolicy || evidence.hasPlan(transaction,l.itemId)) continue;
    if (!rows.has(l.productId)) rows.set(l.productId,await findSalesInventoryRows(l.productId,order.store_id,transaction));
    const plan=buildSalesInventoryPlanFromRows(rows.get(l.productId),l.quantity,used);
    if (!plan.remaining) operations.push({item:{item_id:l.itemId,product_id:l.productId},inventoryAllocations:plan.allocations});
  }
  await evidence.capture(operations,transaction);
}
const salesStock = { buildSalesInventoryPlan, isSalesWarehouseSn, previewSaleStock };
module.exports = {
  resumeDisplaySale,
  salesStock,
  listOrderStoreChanges,
  changeOrderStore,
  previewCouponReturn,
  previewSubsidy,
  previewCouponPayments,
  list,
  listProductOrders,
  exportOrders,
  create,
  saveSalesDraft,
  updateSalesDraft,
  submitSalesDraft,
  deleteSalesDraft,
  detail,
  update,
  updateOrderItems,
  listSalesReturnRequests,
  requestSalesReturn,
  previewReturnRefund,
  reviewSalesReturn,
  confirmSalesReturnRefund,
  releaseDepositRedemptionForOrder,
  createSalesReturnInbound,
  stats,
  approve,
  reject,
  auxiliaryStaff,
  paymentMethods,
  listDeposits,
  createDeposit,
  archiveDeposit,
  refundDeposit,
  withdrawDepositRefund,
  listDepositRefunds,
  syncDepositRefundToDailyStatement,
  reviewDepositRefund,
  availableDeposits,
  getProductPns,
  getProductSns,
  reportToMall,
  recalculateSettlementCost,
  getGrossProfit,
  updateSupplements,
  listSubsidyPhotos,
  replaceSubsidyPhotos,
  downloadSubsidyPhoto,
  downloadSubsidyPhotosArchive,
  downloadAllSubsidyPhotosArchive,
  createSubsidyPhotosDownloadTicket,
  _test: {
    normalizeSalesOrderListRow,
    calculateSalesSettlementCosts,
    canQueryAllSalesOrders,
    canExportSalesOrders,
    isSalesOrderCreator,
    buildSalesOrderVisibilityCondition,
    buildSalesOrderListOrder,
    isMallReportViewer,
    resolveSalesOrderStoreIds,
    salesApprovalStageFromStatus,
    salesApprovalStageLabel,
    isSalesApprovalPendingStatus,
    canApproveSalesStage,
    normalizeOrderExtendedFields,
    normalizeAuxiliarySalesList,
    isCancelStatus,
    isVoidableSalesOrder,
    assertUniqueOrderSnItems,
    reserveDepositForOrder,
    redeemReservedDepositsForOrder,
    releaseDepositRedemptionForOrder,
    normalizePnCode,
    validateAndDeductInventoryForArchive,
    reserveInventoryForOrder,
    alignOrderSubsidyRights,
    lockSaleRights,
    normalizeSubsidyPhotos,
    hasSubsidyPhotoFilter,
    inferSubsidyPhotoExtension,
    subsidyPhotoFileName,
    subsidyPhotoDownloadName,
    subsidyPhotoFolderName,
    subsidyPhotoDateRangeName,
    subsidyPhotoArchiveFileName,
    createSubsidyPhotoZip,
    userCanViewSubsidyPhotos,
    subsidyPhotoStoreWhere,
    buildSubsidyPhotoQuery,
    buildChinaDateRange,
    normalizeSalesReturnListRow,
    buildOrderExportRows,
    buildSalesReturnSettlementExportRows,
    buildDepositExportRows,
    buildDepositListOrder,
    getSupplementNetAmount,
    isSalesReturnInProgressStatus,
    getSalesReturnStatusLabel,
    getOrderExportArchiveStatus,
    normalizeSalesReturnReason,
    getOrderExportInvoiceAmount,
    normalizeDepositListRow,
    isExportMainProduct,
    allocateExportAmount,
    compareCombinedSalesRows,
    selectedResourcesForReturn,
    ORDER_EXPORT_HEADERS
  }
};

const INVENTORY_COLUMN_MAP = {
  normal_qty: 'normal_qty',
  display_qty: 'display_qty',
  demo_qty: 'demo_qty',
  unsellable_qty: 'unsellable_qty',
  pending_qty: 'pending_qty'
};

async function _deductInventory(productId, storeId, inventoryType, quantity, transaction = null) {
  const column = INVENTORY_COLUMN_MAP[inventoryType] || 'normal_qty';
  const inv = await Inventory.findOne({
    where: { product_id: productId, store_id: storeId },
    transaction
  });
  if (inv) {
    const qty = Number(quantity) || 0;
    const detailColumns = ['regular_qty', 'subsidy_qty', 'second_qty'];
    const detailTotal = detailColumns.reduce((sum, key) => sum + Number(inv[key] || 0), 0);
    const currentVal = column === 'normal_qty'
      ? Math.max(Number(inv.normal_qty || 0), detailTotal)
      : Number(inv[column] || 0);
    const deductFromColumn = Math.min(currentVal, qty);
    let remaining = qty - deductFromColumn;
    const payload = { [column]: currentVal - deductFromColumn };

    if (column === 'normal_qty') {
      let detailRemaining = deductFromColumn;
      for (const detailColumn of detailColumns) {
        if (detailRemaining <= 0) break;
        const currentDetail = Number(inv[detailColumn] || 0);
        const deduct = Math.min(currentDetail, detailRemaining);
        payload[detailColumn] = currentDetail - deduct;
        detailRemaining -= deduct;
      }

      if (remaining > 0) {
        const displayQty = Number(inv.display_qty || 0);
        const displayDeduct = Math.min(displayQty, remaining);
        payload.display_qty = displayQty - displayDeduct;
      }
    }

    await inv.update(payload, { transaction });
  }
}

async function _moveInventoryToPending(productId, storeId, inventoryType, quantity, transaction = null) {
  const column = INVENTORY_COLUMN_MAP[inventoryType] || 'normal_qty';
  const inv = await Inventory.findOne({
    where: { product_id: productId, store_id: storeId },
    transaction
  });
  if (!inv) {
    throw archiveError(`商品 ${productId} 库存不存在，不能占用`);
  }

  const qty = Number(quantity) || 0;
  const detailColumns = ['regular_qty', 'subsidy_qty', 'second_qty'];
  const detailTotal = detailColumns.reduce((sum, key) => sum + Number(inv[key] || 0), 0);
  const currentVal = column === 'normal_qty'
    ? Math.max(Number(inv.normal_qty || 0), detailTotal)
    : Number(inv[column] || 0);
  const deductFromColumn = Math.min(currentVal, qty);
  let remaining = qty - deductFromColumn;
  const payload = {
    [column]: currentVal - deductFromColumn,
    pending_qty: Number(inv.pending_qty || 0) + qty
  };

  if (column === 'normal_qty') {
    let detailRemaining = deductFromColumn;
    for (const detailColumn of detailColumns) {
      if (detailRemaining <= 0) break;
      const currentDetail = Number(inv[detailColumn] || 0);
      const deduct = Math.min(currentDetail, detailRemaining);
      payload[detailColumn] = currentDetail - deduct;
      detailRemaining -= deduct;
    }

    if (remaining > 0) {
      const displayQty = Number(inv.display_qty || 0);
      const displayDeduct = Math.min(displayQty, remaining);
      payload.display_qty = displayQty - displayDeduct;
    }
  }

  const foundationReceipt = await require('../inventory/foundationMovement').inventoryReceipt(productId, storeId, column, inv.location_id || '', transaction, qty);
  await inv.update(payload, { transaction, foundationReceipt });
}

async function _finalizePendingInventory(productId, storeId, quantity, transaction = null) {
  const inv = await Inventory.findOne({
    where: { product_id: productId, store_id: storeId },
    transaction
  });
  if (!inv) return;
  const qty = Number(quantity) || 0;
  await inv.update({
    pending_qty: Math.max(0, Number(inv.pending_qty || 0) - qty)
  }, { transaction });
}

async function _releasePendingInventory(productId, storeId, inventoryType, quantity, transaction = null) {
  const column = INVENTORY_COLUMN_MAP[inventoryType] || 'normal_qty';
  const inv = await Inventory.findOne({
    where: { product_id: productId, store_id: storeId },
    transaction
  });
  if (!inv) return;
  const qty = Number(quantity) || 0;
  const releaseQty = Math.min(Number(inv.pending_qty || 0), qty);
  const foundationReceipt = await require('../inventory/foundationMovement').inventoryReceipt(productId, storeId, 'pending_qty', inv.location_id || '', transaction, releaseQty);
  await inv.update({
    pending_qty: Math.max(0, Number(inv.pending_qty || 0) - releaseQty),
    [column]: Number(inv[column] || 0) + releaseQty
  }, { transaction, foundationReceipt });
}

/**
 * 同步已完成订单到日结单
 */
async function syncToDailyStatement(orderId, storeId) {
  try {
    const { DailyStatement, DailyStatementDetail, PaymentMethodStore, SettlementAccount, PaymentMethod } = require('../../models');
    const order = await Order.findByPk(orderId, {
      include: [{ model: OrderPayment }, { model: OrderItem }]
    });
    if (!order) return;

    const dateStr = getChinaDateString();

    // 加载所有支付方式字典
    const paymentMethods = await PaymentMethod.findAll({ where: { status: 1 } });
    const paymentMethodMap = {};
    for (const pm of paymentMethods) {
      paymentMethodMap[pm.code] = pm.name;
    }

    const [statement] = await DailyStatement.findOrCreate({
      where: { store_id: storeId, statement_date: dateStr },
      defaults: {
        statement_id: generateUUID(),
        store_id: storeId,
        statement_date: dateStr,
        total_revenue: 0,
        total_order_count: 0,
        total_settled: 0,
        status: 'pending'
      }
    });

    const nationalSubsidyPayments = (order.OrderPayments || []).filter(isNationalSubsidyPayment);
    const nationalAmount = nationalSubsidyPayments.reduce(
      (sum, payment) => sum + Number(payment.amount || 0),
      0
    );
    const subsidyReceivableAmount = nationalSubsidyPayments
      .filter(isPolicySubsidyReceivable)
      .reduce((sum, payment) => sum + Number(payment.amount || 0), 0);

    for (const payment of require('./couponPricing').expandSettlementPayments((order.OrderPayments || []).map(p => p.toJSON ? p.toJSON() : p))) {
      const settleAccountId = payment.coupon_account_id || await resolveSettlementAccount(storeId, payment.payment_method);
      const paymentMethodName = paymentMethodMap[payment.payment_method] || payment.payment_method;
      const businessType = payment.coupon_settlement ? 'coupon_receivable' : isPolicySubsidyReceivable({ method: paymentMethodName })
        ? 'national_subsidy_receivable'
        : 'sales_receipt';
      const statementAmount = isNationalSubsidyCustomerReceipt({ method: paymentMethodName })
        ? calculateNationalSubsidyCustomerReceiptAmount({
          nationalAmount,
          subsidyAmount: subsidyReceivableAmount,
          nationalSubsidyAmount: order.national_subsidy
        })
        : payment.amount;

      const existing = await DailyStatementDetail.findOne({
        where: { statement_id: statement.statement_id, order_id: orderId, payment_code: paymentMethodName }
      });
      if (existing) {
        await existing.update({
          amount: statementAmount,
          settlement_account_id: settleAccountId,
          payment_method: paymentMethodName,
          payment_code: paymentMethodName,
          business_type: businessType,
          unionpay_order_no: businessType === 'national_subsidy_receivable' ? String(order.invoice_info || '').trim() : null,
          source_type: 'system',
          customer_name: order.customer_name,
          order_no: order.order_no
        });
      } else {
        await DailyStatementDetail.create({
          detail_id: generateUUID(),
          statement_id: statement.statement_id,
          order_id: orderId,
          order_no: order.order_no,
          customer_name: order.customer_name || '',
          payment_method: paymentMethodName,
          payment_code: paymentMethodName,
          business_type: businessType,
          unionpay_order_no: businessType === 'national_subsidy_receivable' ? String(order.invoice_info || '').trim() : null,
          source_type: 'system',
          amount: statementAmount,
          settlement_account_id: settleAccountId,
          settled: 0
        });
      }
    }

    await refreshDailyStatementTotals(statement);
  } catch (err) {
    console.error('[DailySync] Error:', err.message);
  }
}

function getChinaDateString(date = new Date()) {
  return new Date(date.getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

async function refreshDailyStatementTotals(statement, transaction = null) {
  const { DailyStatementDetail } = require('../../models');
  const details = await DailyStatementDetail.findAll({
    where: { statement_id: statement.statement_id },
    attributes: ['order_id', 'amount'],
    transaction
  });
  const orderIds = [...new Set(details.map(detail => detail.order_id))];
  const totalRevenue = details.reduce((sum, detail) => sum + Number(detail.amount || 0), 0);
  await statement.update({
    total_revenue: money(totalRevenue),
    total_order_count: orderIds.length
  }, { transaction });
}

async function syncDepositToDailyStatement(deposit, transaction) {
  const { DailyStatement, DailyStatementDetail } = require('../../models');
  const dateStr = getChinaDateString(deposit.createTime || deposit.create_time || new Date());
  const [statement] = await DailyStatement.findOrCreate({
    where: { store_id: deposit.storeId, statement_date: dateStr },
    defaults: {
      statement_id: generateUUID(),
      store_id: deposit.storeId,
      statement_date: dateStr,
      total_revenue: 0,
      total_order_count: 0,
      total_settled: 0,
      status: 'pending'
    },
    transaction
  });
  const settlementAccountId = await resolveSettlementAccount(
    deposit.storeId,
    deposit.paymentMethod,
    transaction
  );

  const detailPayload = {
    order_no: deposit.depositNo,
    customer_name: deposit.customerName || '',
    payment_method: deposit.paymentMethod,
    payment_code: deposit.paymentMethod,
    business_type: 'deposit_receipt',
    amount: deposit.amount,
    settlement_account_id: settlementAccountId
  };
  const existing = await DailyStatementDetail.findOne({
    where: {
      statement_id: statement.statement_id,
      order_id: deposit.depositId,
      business_type: 'deposit_receipt'
    },
    transaction,
    lock: transaction?.LOCK?.UPDATE
  });
  if (existing) {
    await existing.update(detailPayload, { transaction });
  } else {
    await DailyStatementDetail.create({
      detail_id: generateUUID(),
      statement_id: statement.statement_id,
      order_id: deposit.depositId,
      ...detailPayload,
      settled: 0
    }, { transaction });
  }

  await refreshDailyStatementTotals(statement, transaction);
}

async function syncDepositRefundToDailyStatement(deposit, refund, transaction, approvedAt = new Date(), account) {
  const dateStr = getChinaDateString(approvedAt);
  const [statement] = await DailyStatement.findOrCreate({
    where: { store_id: deposit.store_id, statement_date: dateStr },
    defaults: {
      statement_id: generateUUID(), store_id: deposit.store_id, statement_date: dateStr,
      total_revenue: 0, total_order_count: 0, total_settled: 0, status: 'pending'
    },
    transaction
  });
  if (statement.status !== 'pending') throw Object.assign(new Error('当日日结已下账，请先核对当日账务'), { status: 409 });
  const settlementAccountId = account.account_id;
  const detailPayload = {
    order_no: refund.refund_no,
    customer_name: deposit.customer_name || '',
    payment_method: deposit.payment_method,
    payment_code: deposit.payment_method,
    business_type: 'deposit_refund',
    amount: money(-Math.abs(Number(refund.amount || 0))),
    settlement_account_id: settlementAccountId
  };
  const existing = await DailyStatementDetail.findOne({
    where: { statement_id: statement.statement_id, order_id: refund.refund_id, business_type: 'deposit_refund' },
    transaction,
    lock: transaction.LOCK.UPDATE
  });
  if (existing) await existing.update(detailPayload, { transaction });
  else await DailyStatementDetail.create({ detail_id: generateUUID(), statement_id: statement.statement_id, order_id: refund.refund_id, ...detailPayload, settled: 0 }, { transaction });
  await refreshDailyStatementTotals(statement, transaction);
}

async function resolveSettlementAccount(storeId, paymentMethodName, transaction = null) {
  try {
    const { PaymentMethod, PaymentMethodStore } = require('../../models');
    const defaultPolicyReceivableAccountId = 'ACC_POLICY_SUBSIDY_RECEIVABLE';
    const methodName = String(paymentMethodName || '');
    const isPolicyReceivable = methodName.endsWith('-政策补贴应收');
    const baseMethodName = methodName
      .replace(/-客户实收$/, '')
      .replace(/-政策补贴应收$/, '');
    const pm = await PaymentMethod.findOne({
      where: { name: baseMethodName, status: 1 },
      transaction
    });
    if (!pm) return null;

    if (pm.is_global === 1) {
      return isPolicyReceivable
        ? pm.receivable_settlement_account_id || defaultPolicyReceivableAccountId
        : pm.settlement_account_id || null;
    }

    const storeCfg = await PaymentMethodStore.findOne({
      where: { method_id: pm.method_id, store_id: storeId },
      transaction
    });
    return isPolicyReceivable
      ? storeCfg?.receivable_settlement_account_id || pm.receivable_settlement_account_id || defaultPolicyReceivableAccountId
      : storeCfg?.settlement_account_id || null;
  } catch (err) {
    console.error('[resolveSettlementAccount] Error:', err.message);
    return null;
  }
}
