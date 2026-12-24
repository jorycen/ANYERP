// Approved responsibility transfers are independent of purchase-cost confirmation.
// The original sale and its company profit are never rewritten by a transfer.
const { readBearer, freezeBearer } = require('./negativeProfitBearer');
const { money, isInstantRetail, splitInstantRetail } = require('../report/performanceAllocation');
const VERSION = 'NEGATIVE_BEARER_V1';
const TYPE = 'negative_bearer';
const parse = value => typeof value === 'string' ? JSON.parse(value) : value || {};
function projection(data, signedAmount) {
  const saved = parse(data);
  if (saved.responsibilityVersion !== VERSION) return null;
  const amount = money(signedAmount);
  const sales = saved.bearer.type === 'store' ? 0 : amount;
  return { sales, product: saved.bearer.type === 'product' ? -amount : 0,
    operations: saved.bearer.type === 'operations' ? -amount : 0,
    personal: amount, type: saved.bearer.type };
}
function plan(order, snapshot, value) {
  const bearer = freezeBearer(readBearer(value), snapshot, order);
  if (bearer.type === 'personal' || !bearer.amount) return null;
  const salesBase = isInstantRetail(order) ? splitInstantRetail(snapshot.gross_profit_amount).sales : money(snapshot.gross_profit_amount);
  const amount = Math.max(0, -salesBase);
  if (!amount) return null;
  // Reuse the existing balanced-difference contract so deployed readers already
  // recognize the product counterpart. Empty snapshot means no source rewrite.
  return { amount, base: money(snapshot.gross_profit_amount), bearer,
    data: { postingVersion: 'APPROVED_DIFFERENCE_V2', responsibilityVersion: VERSION,
      bearer, originalSalesGrossProfit: salesBase,
      result: { salesDelta: bearer.type === 'store' ? 0 : amount,
        productDelta: bearer.type === 'product' ? -amount : 0,
        operationsDelta: bearer.type === 'operations' ? -amount : 0, after: { snapshot: {} } } } };
}
async function assertOpen(time, transaction) {
  const M = require('../../models');
  const month = new Date(new Date(time).getTime() + 28800000).toISOString().slice(0, 7);
  const rows = await M.sequelize.query('SELECT MONTH_KEY FROM T_FINANCIAL_PROFIT_PERIOD WHERE MONTH_KEY = :month FOR UPDATE',
    { replacements: { month }, type: M.sequelize.QueryTypes.SELECT, transaction });
  if (rows.length) throw Object.assign(Error('负毛利承担所属月份已关账，须走开放期间调整'), { status: 409 });
}
async function post({ order, snapshot, bearer, user, transaction, postingTime = null }) {
  if (!transaction?.LOCK?.UPDATE) throw Error('负毛利承担必须在归档事务内执行');
  const M = require('../../models'), { generateUUID } = require('../../utils');
  // Same order lock is shared by archive, backfill and returns.
  await M.Order.findByPk(order.order_id, { transaction, lock: transaction.LOCK.UPDATE });
  const p = plan(order, snapshot, bearer);
  if (!p) return null;
  const no = `AUTO-NPB-${order.order_id}`;
  const existing = await M.PerformanceProfitAdjustment.findOne({ where: { adjustment_no: no }, transaction, lock: transaction.LOCK.UPDATE });
  if (existing) {
    if (Number(existing.signed_amount) !== p.amount || parse(existing.correction_data).bearer?.type !== p.bearer.type)
      throw Object.assign(Error('原承担记录已生效，不能覆盖，请通过审批更正'), { status: 409 });
    return existing;
  }
  const time = postingTime || order.archive_time || new Date();
  await assertOpen(time, transaction);
  const row = await M.PerformanceProfitAdjustment.create({
    adjustment_id: generateUUID(), adjustment_no: no, order_id: order.order_id, order_no: order.order_no,
    store_id: order.store_id, employee_name: order.create_user || '', adjustment_type: TYPE,
    amount: p.amount, signed_amount: p.amount, base_gross_profit: p.base, correction_data: p.data,
    reason: `负毛利${p.bearer.label}：${p.bearer.reason}`, status: 'approved',
    applicant_staff_id: order.create_staff_id, applicant_name: order.create_user || '',
    admin_reviewer_id: user.staffId || null, admin_reviewer_name: user.name || '',
    admin_review_comment: '复用原负毛利终审，自动生成成对承担调整', admin_review_time: time,
    create_time: new Date(), update_time: new Date()
  }, { transaction });
  await require('../../utils/businessActionLog').recordBusinessAction({ businessType: 'sales_order',
    businessId: order.order_id, businessNo: order.order_no, action: 'negative_bearer_posted', user,
    comment: row.reason, detail: { adjustmentId: row.adjustment_id, ...p.data, ...projection(p.data, p.amount) }, transaction });
  return row;
}
function returnAmount(original, cumulativeReversedGross, alreadyReversed) {
  const base = Math.abs(Number(original.base_gross_profit));
  if (!base) return 0;
  return money(Math.max(0, money(Number(original.amount) * Math.min(1, Math.max(0, cumulativeReversedGross) / base)) - alreadyReversed));
}
async function reverseReturn(order, request, transaction) {
  // Completion calls with a real transaction own responsibility postings.
  // Historical/read-only ledger helpers must not create independent writes.
  if (!transaction?.LOCK?.UPDATE) return null;
  const M = require('../../models'), { Op } = require('sequelize');
  const original = await M.PerformanceProfitAdjustment.findOne({ where: { adjustment_no: `AUTO-NPB-${order.order_id}`, status: 'approved' }, transaction, lock: transaction.LOCK.UPDATE });
  if (!original) return null;
  const no = `AUTO-NPB-RET-${request.return_id}`;
  const exists = await M.PerformanceProfitAdjustment.findOne({ where: { adjustment_no: no }, transaction, lock: transaction.LOCK.UPDATE });
  if (exists) return exists;
  const ledgers = await M.SalesReturnGrossProfitLedger.findAll({ where: { order_id: order.order_id }, transaction });
  const prior = await M.PerformanceProfitAdjustment.findAll({ where: { order_id: order.order_id, status: 'approved',
    adjustment_no: { [Op.like]: 'AUTO-NPB-RET-%' } }, transaction });
  const reversedGross = ledgers.reduce((n, r) => n + Number(r.gross_profit_amount), 0);
  const amount = returnAmount(original, reversedGross, -prior.reduce((n, r) => n + Number(r.signed_amount), 0));
  if (!amount) return null;
  const time = new Date();
  await assertOpen(time, transaction);
  const data = { ...parse(original.correction_data), reversalOf: original.adjustment_id, returnId: request.return_id };
  const reversed = projection(data, -amount);
  data.result = { salesDelta: reversed.sales, productDelta: reversed.product,
    operationsDelta: reversed.operations, after: { snapshot: {} } };
  const values = { ...original.toJSON(), adjustment_id: require('../../utils').generateUUID(), adjustment_no: no,
    amount, signed_amount: -amount, correction_data: data, reason: `退货${request.return_no}，按累计冲回比例撤回原负毛利承担`,
    admin_review_time: time, create_time: time, update_time: time };
  const row = await M.PerformanceProfitAdjustment.create(values, { transaction });
  await require('../../utils/businessActionLog').recordBusinessAction({ businessType: 'sales_order', businessId: order.order_id,
    businessNo: order.order_no, action: 'negative_bearer_return', user: { name: 'system' }, comment: row.reason,
    detail: { adjustmentId: row.adjustment_id, ...data, ...projection(data, -amount) }, transaction });
  return row;
}
module.exports = { TYPE, VERSION, plan, projection, post, reverseReturn, returnAmount };
