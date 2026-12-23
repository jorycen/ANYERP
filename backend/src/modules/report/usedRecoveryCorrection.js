const { Op, QueryTypes } = require('sequelize');
const M = require('../../models');
const { recordBusinessAction } = require('../../utils/businessActionLog');
const { fingerprint } = require('./correctionFingerprint');

const TYPE = 'used_recovery';
const LABEL = '二手回收增加毛利';
const NOTE = '实际净收益单独计入终审通过月份的销售端毛利。原销售单退货不自动冲回独立成立的回收收益。';
const ARCHIVED_STATES = ['已归档', 'completed', 'archived', 'return_pending', 'returned', '退单', '已退单', '退库处理中'];

function fail(message, status = 409) {
  throw Object.assign(new Error(message), { status });
}

function validate(body) {
  const amount = String(body.netProfit ?? '').trim();
  if (!['number', 'string'].includes(typeof body.netProfit) || !/^\d{1,9}(\.\d{1,2})?$/.test(amount) || Number(amount) <= 0) {
    fail('回收净收益须为大于零的金额，最多两位小数', 400);
  }
  const reference = typeof body.recoveryReference === 'string' ? body.recoveryReference.normalize('NFKC').trim().toUpperCase() : '';
  if (!reference || reference.length > 128) fail('请填写可唯一识别本笔收益的凭据编号，最多128字', 400);
  return { type: TYPE, netProfit: Number(amount), recoveryReference: reference };
}

async function select(ctx, orderId, input, transaction = null, { adjustmentId = null, postingTime = new Date() } = {}) {
  if (typeof orderId !== 'string' || !orderId || orderId.length > 32) fail('请选择有效订单', 400);
  const options = { transaction, ...(transaction ? { lock: transaction.LOCK.UPDATE } : {}) };
  const order = await M.Order.findByPk(orderId, options);
  const stores = (ctx.state.user.accessibleStoreIds || []).map(String);
  if (!order || Number(order.is_deleted) === 1 || (!stores.includes('*') && !stores.includes(String(order.store_id)))) {
    fail('订单不存在或无权操作', 404);
  }
  if (!ARCHIVED_STATES.includes(order.order_status)) fail('仅已归档的销售订单可以申请二手回收毛利');
  const store = await M.Store.findByPk(order.store_id, options);
  if (!store?.distributor_id) fail('无法确认原单所属经销商');
  const distributorId = String(store.distributor_id);
  // Serialize reservations of the same receipt across stores in the distributor.
  if (transaction && !await M.Distributor.findByPk(distributorId, options)) fail('原单所属经销商不存在');

  const snapshot = await M.OrderGrossProfit.findOne({ where: { order_id: orderId }, ...options });
  if (snapshot?.gross_profit_amount == null || !Number.isFinite(Number(snapshot.gross_profit_amount))) {
    fail('缺少原归档毛利，请先核实原单');
  }
  const duplicates = await M.sequelize.query(`
    SELECT ADJUSTMENT_ID FROM T_PERFORMANCE_PROFIT_ADJUSTMENT
    WHERE ADJUSTMENT_TYPE = :type AND STATUS IN ('pending_finance', 'pending_admin', 'approved')
      AND JSON_UNQUOTE(JSON_EXTRACT(CORRECTION_DATA, '$.input.recoveryReference')) = :reference
      AND JSON_UNQUOTE(JSON_EXTRACT(CORRECTION_DATA, '$.result.distributorId')) = :distributorId
      AND ADJUSTMENT_ID <> :adjustmentId LIMIT 1`, {
    replacements: { type: TYPE, reference: input.recoveryReference, distributorId, adjustmentId: adjustmentId || '' },
    type: QueryTypes.SELECT, transaction,
    ...(transaction ? { useMaster: true } : {})
  });
  if (duplicates.length) fail('此回收凭据已有待审批或已生效的毛利调整');
  const automatic = await M.NonPurchaseReceipt.findOne({
    where: { distributor_id: distributorId, receipt_no: input.recoveryReference, adjustment_id: { [Op.ne]: null } },
    attributes: ['receipt_id'], transaction
  });
  if (automatic) fail('此回收凭据已通过验收入库产生毛利，不能重复申请');

  const targetMonth = new Date(postingTime.getTime() + 8 * 3600000).toISOString().slice(0, 7);
  if (adjustmentId) {
    const closed = await M.sequelize.query('SELECT MONTH_KEY FROM T_FINANCIAL_PROFIT_PERIOD WHERE MONTH_KEY = :month FOR UPDATE',
      { replacements: { month: targetMonth }, type: QueryTypes.SELECT, transaction });
    if (closed.length) fail('终审月份已关账，请由财务通过期间调整流程处理');
    await require('../finance/expenseAccountingController').assertPeriodOpen(distributorId, targetMonth, transaction);
  }

  const result = { correctionType: TYPE, distributorId, recoveryReference: input.recoveryReference,
    salesBefore: Number(snapshot.gross_profit_amount), salesDelta: input.netProfit,
    ...(adjustmentId ? { targetMonth } : {}) };
  // Returning the original sale does not change the evidence for this independent gain.
  const previewHash = fingerprint(input, { distributorId, salesBefore: result.salesBefore },
    { order_id: orderId, store_id: order.store_id });
  return { order, result, previewHash };
}

async function apply(ctx, adjustment, saved, transaction, postingTime) {
  if (saved.input.type !== TYPE) fail('二手回收纠错类型与申请依据不一致');
  const input = validate({ netProfit: saved.input.netProfit, recoveryReference: saved.input.recoveryReference });
  const selected = await select(ctx, adjustment.order_id, input, transaction,
    { adjustmentId: adjustment.adjustment_id, postingTime });
  if (selected.previewHash !== saved.previewHash) fail('回收收益依据或订单归属已变化，请重新核对');
  await adjustment.update({
    signed_amount: selected.result.salesDelta,
    correction_data: { ...saved, appliedAt: postingTime.toISOString(), result: selected.result }
  }, { transaction });
  await recordBusinessAction({ businessType: 'used_recovery_correction', businessId: adjustment.order_id,
    businessNo: adjustment.adjustment_no, action: 'post_used_recovery_profit', user: ctx.state.user,
    comment: adjustment.reason, detail: { adjustmentId: adjustment.adjustment_id, evidence: saved.evidence, ...selected.result },
    transaction });
}

module.exports = { TYPE, LABEL, NOTE, validate, select, apply };
