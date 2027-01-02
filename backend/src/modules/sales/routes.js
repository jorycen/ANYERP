const careMenu = require('../../utils/webMenuAccess').requireMenu('/reports/care-credit');
/**
 * 销售管理路由
 */
const Router = require('koa-router');
const multer = require('@koa/multer');
const {
  list,
  listProductOrders,
  exportOrders,
  listSalesReturnRequests,
  requestSalesReturn,
  reviewSalesReturn,
  confirmSalesReturnRefund,
  create,
  saveSalesDraft,
  updateSalesDraft,
  submitSalesDraft,
  deleteSalesDraft,
  listOrderStoreChanges,
  changeOrderStore,
  detail,
  update,
  updateOrderItems,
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
  createSubsidyPhotosDownloadTicket
} = require('./controller');
const { enforceStoreOwnership, enforceOrderStoreOwnership, requireRole } = require('../../middleware/permission');
const staffCareCredit = require('./staffCareCredit');
const {
  getMonthlyTaskOptions,
  listMonthlyTasks,
  saveMonthlyTask,
  disableMonthlyTask
} = require('./monthlyTaskController');

const router = new Router();
router.post('/subsidy-preview', require('./controller').previewSubsidy);
router.post('/coupon-preview', require('./controller').previewCouponPayments);
router.post('/coupon-return-preview', require('./controller').previewCouponReturn);
const subsidyPhotoUpload = multer({
  limits: { files: 20, fileSize: 10 * 1024 * 1024 }
});
const subsidyPhotoRoles = requireRole('finance', 'manager', 'store_manager', 'store_admin');

function normalizeDepositId(ctx, next) {
  ctx.params.depositId = ctx.params.depositId
    || ctx.request.body?.depositId
    || ctx.request.body?.deposit_id
    || ctx.query?.depositId
    || ctx.query?.deposit_id;
  return next();
}

router.post('/invoice-defaults', require('./invoiceDefaults').invoiceDefaults);
router.get('/list', list);
router.get('/product-orders/:productId', listProductOrders);
router.get('/export', exportOrders);
router.get('/subsidy-photos', subsidyPhotoRoles, listSubsidyPhotos);
router.get('/subsidy-photos/batch-download-ticket', subsidyPhotoRoles, createSubsidyPhotosDownloadTicket);
router.get('/subsidy-photos/batch-download', subsidyPhotoRoles, downloadAllSubsidyPhotosArchive);
router.get('/subsidy-photos/:orderId/download', subsidyPhotoRoles, downloadSubsidyPhotosArchive);
router.get('/subsidy-photos/:orderId/files/:photoId', subsidyPhotoRoles, downloadSubsidyPhoto);
router.post('/subsidy-photos/:orderId', subsidyPhotoRoles, subsidyPhotoUpload.array('files', 20), replaceSubsidyPhotos);
const snSalesBonus = require('./snSalesBonus');
const snBonusMenu = require('../../utils/webMenuAccess').requireMenu('/sales/sn-bonus');
router.get('/sn-bonus', requireRole('boss', 'admin', 'finance'), snBonusMenu, snSalesBonus.list);
router.post('/sn-bonus/register', requireRole('boss'), snBonusMenu, snSalesBonus.register);
router.post('/sn-bonus/batches/:batchId/rebuild-expense', requireRole('boss'), snBonusMenu, snSalesBonus.rebuild);
router.post('/sn-bonus/:awardId/recover', requireRole('boss', 'finance'), snBonusMenu, snSalesBonus.recover);
router.get('/return-requests', listSalesReturnRequests);
router.post('/return-requests', enforceStoreOwnership, requestSalesReturn);
router.post('/return-refund-preview', enforceStoreOwnership, require('./controller').previewReturnRefund);
router.post('/return-requests/:returnId/review', reviewSalesReturn);
const customerRefund = require('./customerRefund');
const invoiceFacts = require('./invoiceFacts');
router.get('/orders/:orderId/invoice-facts', requireRole('finance','admin','boss'), invoiceFacts.detail);
router.post('/orders/:orderId/invoice-facts', requireRole('finance','admin','boss'), invoiceFacts.register);
router.get('/customer-refunds', requireRole('finance', 'admin', 'boss'), customerRefund.list);
for (const action of ['query', 'selection', 'export', 'preview', 'confirm']) {
  router.post('/customer-refunds/' + action, requireRole('finance', 'admin', 'boss'), customerRefund[action]);
}
router.get('/customer-refunds/:type/:id', requireRole('finance', 'admin', 'boss'), customerRefund.detail);
router.post('/customer-refunds/:type/:id/complete', requireRole('finance', 'admin', 'boss'), customerRefund.complete);
router.post('/return-requests/:returnId/refund-confirm', requireRole('finance'), confirmSalesReturnRefund);
router.get('/stats', stats);
router.get('/care-credit/me', careMenu, staffCareCredit.getMyCareCredit);
router.get('/care-credit/staff', requireRole('admin', 'boss'), careMenu, staffCareCredit.listStaffCareCredit);
router.get('/care-credit/staff/:staffId', requireRole('admin', 'boss'), careMenu, staffCareCredit.getStaffCareCredit);
router.post('/care-credit/staff/:staffId/adjust', requireRole('admin', 'boss'), careMenu, staffCareCredit.adjustStaffCareCredit);
router.post('/care-credit/staff/:staffId/set-balance', requireRole('admin', 'boss'), careMenu, staffCareCredit.setStaffCareCreditBalance);
router.get('/orders/:orderId/care-credit', staffCareCredit.getOrderCareCredit);
router.post('/orders/:orderId/care-credit', staffCareCredit.reserveOrderCareCredit);
router.post('/orders/:orderId/care-credit/cancel', staffCareCredit.cancelOrderCareCredit);
router.get('/auxiliary-staff', auxiliaryStaff);
const indicators = require('./monthlyIndicators');
const indicatorUpload = require('@koa/multer')({ limits: { files: 1, fileSize: 5 * 1024 * 1024 } });
const templates = require('./taskTemplates');
router.get('/task-templates', templates.list);
router.post('/task-templates', templates.save);
router.post('/task-templates/copy', templates.copy);
router.post('/task-templates/adjust', templates.adjust);
router.post('/task-templates/generate', templates.generate);
router.get('/task-period', ctx => {
  const { taskPeriod, today, parsePeriod } = require('./taskPeriod');
  const { type, from, to } = ctx.query;
  try {
    const date = type === 'year' && from ? from+'-01-01' : type === 'month' && from ? from + '-01' : from || today();
    ctx.body = { code: 0, data: ctx.query.key ? parsePeriod(ctx.query.key) : taskPeriod(type, date, to || date) };
  } catch { ctx.throw(400, '请选择有效任务周期'); }
});
router.get('/monthly-indicators', indicators.setup);
router.post('/monthly-indicators', indicators.create);
router.post('/monthly-indicator-definitions', indicators.saveDefinition);
router.put('/monthly-indicator-definitions/:definitionId', indicators.saveDefinition);
router.put('/monthly-indicators/:indicatorId', indicators.update);
router.post('/monthly-indicator-assignments/:assignmentId/evidence', indicatorUpload.single('file'), indicators.submit);
router.get('/monthly-indicator-evidence/:evidenceId', indicators.download);

router.get('/monthly-tasks/options', getMonthlyTaskOptions);
router.get('/monthly-tasks', listMonthlyTasks);
router.post('/monthly-tasks', requireRole('admin', 'boss', 'manager', 'store_manager', 'store_admin'), saveMonthlyTask);
router.put('/monthly-tasks/:taskId', requireRole('admin', 'boss', 'manager', 'store_manager', 'store_admin'), saveMonthlyTask);
router.post('/monthly-tasks/:taskId/disable', requireRole('admin', 'boss', 'manager', 'store_manager', 'store_admin'), disableMonthlyTask);
router.get('/payment-methods', paymentMethods);
router.get('/deposits', listDeposits);
router.post('/deposits', enforceStoreOwnership, createDeposit);
router.get('/deposits/available', availableDeposits);
router.post('/deposits/:depositId/archive', enforceStoreOwnership, archiveDeposit);
router.post('/deposits/:depositId/refund', enforceStoreOwnership, refundDeposit);
router.get('/deposit-refunds', listDepositRefunds);
router.post('/deposit-refunds/:refundId/withdraw', withdrawDepositRefund);
router.post('/deposit-refunds/:refundId/review', reviewDepositRefund);
router.get('/deposit-list', listDeposits);
router.get('/deposits/list', listDeposits);
router.post('/deposit', enforceStoreOwnership, createDeposit);
router.post('/deposit-create', enforceStoreOwnership, createDeposit);
router.post('/deposits/create', enforceStoreOwnership, createDeposit);
router.get('/deposit-available', availableDeposits);
router.get('/available-deposits', availableDeposits);
router.get('/deposits/available-list', availableDeposits);
router.post('/deposit/:depositId/archive', enforceStoreOwnership, archiveDeposit);
router.post('/deposit/:depositId/refund', enforceStoreOwnership, refundDeposit);
router.post('/archive-deposit', normalizeDepositId, enforceStoreOwnership, archiveDeposit);
router.post('/refund-deposit', normalizeDepositId, enforceStoreOwnership, refundDeposit);
router.post('/deposits/archive', normalizeDepositId, enforceStoreOwnership, archiveDeposit);
router.post('/deposits/refund', normalizeDepositId, enforceStoreOwnership, refundDeposit);
router.get('/product-pns/:storeId/:productId', getProductPns);
router.get('/product-sns/:storeId/:productId', getProductSns);
router.post('/create', enforceOrderStoreOwnership, create);
router.post('/draft', enforceOrderStoreOwnership, saveSalesDraft);
router.put('/draft/:orderId', enforceOrderStoreOwnership, updateSalesDraft);
router.post('/draft/:orderId/submit', enforceOrderStoreOwnership, submitSalesDraft);
router.delete('/draft/:orderId', enforceOrderStoreOwnership, deleteSalesDraft);
router.put('/order-items', enforceStoreOwnership, updateOrderItems);
router.post('/order-items', enforceStoreOwnership, updateOrderItems);
router.get('/:orderId/gross-profit', getGrossProfit);
router.get('/:orderId/store-options', ctx => listOrderStoreChanges(ctx));
router.put('/:orderId/store', changeOrderStore);
router.put('/:orderId/supplements', enforceStoreOwnership, updateSupplements);
router.get('/:orderId', detail);
router.post('/:orderId/report-to-mall', reportToMall);
router.put('/:orderId', enforceOrderStoreOwnership, update);
router.post('/:orderId/approve', approve);
router.post('/:orderId/reject', reject);
router.post('/:orderId/return-request', enforceStoreOwnership, requestSalesReturn);
router.post('/:orderId/recalculate-settlement-cost', recalculateSettlementCost);

// 按实际路由处理器白名单保护查询角色，避免 /stats、/deposits 等
// 单段静态路径被通用中间件误认为订单 ID。
const { isMallReportViewer } = require('../../utils/storePermissions');
for (const layer of router.stack) {
  if (layer.stack.includes(list) || layer.stack.includes(detail)) continue;
  layer.stack.unshift(async (ctx, next) => {
    if (isMallReportViewer(ctx.state.user?.roles || ctx.state.user?.roleCode)) {
      ctx.throw(403, '当前账号仅支持查询');
    }
    return next();
  });
}

module.exports = router;
