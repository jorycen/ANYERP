// Customer payments and channel net settlements are different facts.
const VERSION = 'RETURN_REFUND_V2';
const money = n => Math.round(Number(n) * 100) / 100;
const parse = value => typeof value === 'string' ? JSON.parse(value) : value || {};
const fail = message => { throw Object.assign(new Error(message), { status: 400 }); };
function amount(value) {
  if (value === '' || value == null || !/^\d+(\.\d{1,2})?$/.test(String(value)) || !Number.isFinite(Number(value)) || Number(value) > 9999999999.99) fail('请输入有效退款金额，最多两位小数');
  return money(value);
}
function selectCustomerPayments(payments) {
  return (payments || []).filter(p => !p.coupon_snapshot && !String(p.payment_method).includes('政策补贴应收'));
}
function calculate({ payments, feeDetails, fallbackReceipt, ratio = 1, priorRatio = 0, method, choice = 'yes', requestedAmount }) {
  if (!(ratio >= 0 && ratio <= 1 && priorRatio >= 0 && ratio + priorRatio <= 1.000000001)) fail('退货比例无效');
  const allocate = value => money(money(value * Math.min(1, priorRatio + ratio)) - money(value * priorRatio));
  const customerPayments = selectCustomerPayments(payments);
  if ((!payments?.length && (fallbackReceipt == null || fallbackReceipt === '')) || customerPayments.some(p => p.amount == null || p.amount === '' || !Number.isFinite(Number(p.amount)) || Number(p.amount) < 0)) fail('原客户付款金额缺失，请先核实');
  const originalReceipt = money(payments?.length ? customerPayments.reduce((s, p) => s + Number(p.amount), 0) : Number(fallbackReceipt));
  if (!Number.isFinite(originalReceipt) || originalReceipt < 0) fail('原客户付款金额缺失，请先核实');
  const receiptAmount = allocate(originalReceipt);
  if (choice === 'no') return { version: VERSION, method: '', receiptAmount, customerRefundAmount: 0, feeAmount: 0, profitDifference: 0, feeDetails: [] };
  if (!['original', 'specified'].includes(method)) fail('请选择退款方式');
  const customerRefundAmount = method === 'original' ? receiptAmount : amount(requestedAmount);
  if (method === 'original' && requestedAmount != null && requestedAmount !== '' && amount(requestedAmount) !== receiptAmount) fail('原路退款金额必须等于对应客户原付款金额');
  const details = [];
  if (method === 'specified' && receiptAmount > 0) {
    if (!customerPayments.length) fail('缺少原支付渠道，无法自动计算手续费');
    const frozen = typeof feeDetails === 'string' ? JSON.parse(feeDetails) : feeDetails || [];
    for (const p of customerPayments) {
      if (Number(p.amount) === 0) continue;
      const matches = frozen.filter(f => String(f.paymentId) === String(p.payment_id) && f.paymentId != null);
      const f = matches.length === 1 ? matches[0] : null;
      if (!f || f.taxRate == null || f.taxRate === '' || !Number.isFinite(Number(f.taxRate)) || Number(f.taxRate) < 0 || Number(f.taxRate) > 100) fail('缺少原支付费率快照，不能使用当前费率代替');
      const baseAmount = allocate(Number(p.amount));
      details.push({ paymentId: p.payment_id, method: p.payment_method, baseAmount, rate: Number(f.taxRate), fee: allocate(Number(p.amount) * Number(f.taxRate) / 100) });
    }
  }
  const feeAmount = money(details.reduce((s, d) => s + d.fee, 0));
  return { version: VERSION, method, receiptAmount, customerRefundAmount, feeAmount,
    profitDifference: money(receiptAmount - customerRefundAmount - feeAmount), feeDetails: details };
}
function fromRequest(request) {
  const policy = parse(request.resource_return_actions).refundPolicy;
  return policy?.version === VERSION ? policy : null;
}
function displayRequest(record) {
  const row = record.toJSON ? record.toJSON() : record;
  const policy = fromRequest(row);
  if (policy?.costPlan) row.return_mode_label = policy.costPlan.mode==='refund_only' ? '仅退款' : '退货退款';
  return { ...row, ...(policy ? { original_customer_receipt: policy.receiptAmount,
    refund_fee_amount: policy.feeAmount, refund_profit_difference: policy.profitDifference } : {}) };
}
async function quote({ order, ratio = 1, priorRatio = 0, method, choice, requestedAmount, transaction, dynamic }) {
  const M = require('../../models');
  const payments = await M.OrderPayment.findAll({ where: { order_id: order.order_id }, transaction, raw: true });
  const snapshot = await M.OrderGrossProfit.findOne({ where: { order_id: order.order_id }, transaction });
  const inputs = { payments, feeDetails: snapshot?.payment_fee_details, fallbackReceipt: order.actual_payment };
  const depositPayments=payments.filter(p=>p.deposit_id || ['定金','定金抵扣','deposit'].includes(String(p.payment_method).trim().toLowerCase()));
  const deposit=money(order.deposit_deduction_total || 0);
  if (!(deposit>=0) || (depositPayments.length && (!deposit || money(depositPayments.reduce((s,p)=>s+Number(p.amount),0))!==deposit))) fail('请核实原单定金抵扣');
  if (deposit && !dynamic) fail('定金订单请更新客户端后重新测算');
  inputs.payments=payments.filter(p=>!depositPayments.includes(p));
  if (!dynamic) return calculate({ ...inputs, ratio, priorRatio, method, choice, requestedAmount });
  const { plan, cents } = require('./returnCost');
  const original = calculate({ ...inputs, choice:'no' }).receiptAmount;
  if (deposit && original>Number(order.actual_payment)) fail('原销售直接收款超过实付，请先核对');
  const receipt = calculate({ payments:[],fallbackReceipt:money(original+deposit), ratio, priorRatio, choice:'no' }).receiptAmount;
  const costPlan = plan({ ...dynamic, deposit:cents(deposit), original:cents(original), receipt:cents(receipt),
    pricing:parse(snapshot?.product_pricing_details || []), requested:requestedAmount, choice, ratio, priorRatio });
  const only = dynamic.mode === 'refund_only';
  const cash=costPlan.cashAmount ?? costPlan.amount;
  const charge = cash > 0 && method === 'specified';
  if (cash && !['original','specified'].includes(method)) fail('请选择退款方式');
  const result = calculate({ ...inputs, ratio:deposit || only ? (original ? cash / original : 0) : ratio, priorRatio:deposit || only ? 0 : priorRatio,
    method, choice:charge ? 'yes':'no', requestedAmount:cash });
  return { ...result, method:cash ? method : '', customerRefundAmount:cash,
    ...(deposit ? {totalReturnAmount:costPlan.amount,depositRestoreAmount:costPlan.depositRestoreAmount} : {}),
    profitDifference: result.feeAmount ? -result.feeAmount : 0, costPlan };
}
async function postDifference({ order, returnRequest, policy, user, transaction }) {
  if (!policy || policy.profitDifference === 0) return null;
  if (!transaction?.LOCK?.UPDATE) throw Error('退款差额必须在退货完成事务内记账');
  const M = require('../../models');
  const no = `AUTO-RFD-${returnRequest.return_id}`;
  const existing = await M.PerformanceProfitAdjustment.findOne({ where: { adjustment_no: no }, transaction, lock: transaction.LOCK.UPDATE });
  if (existing) return existing;
  const now = new Date();
  const month = new Date(now.getTime() + 28800000).toISOString().slice(0, 7);
  const closed = await M.sequelize.query('SELECT MONTH_KEY FROM T_FINANCIAL_PROFIT_PERIOD WHERE MONTH_KEY = :month FOR UPDATE',
    { replacements: { month }, type: M.sequelize.QueryTypes.SELECT, transaction });
  if (closed.length) throw Object.assign(Error('退款差额所属月份已关账'), { status: 409 });
  const row = await M.PerformanceProfitAdjustment.create({
    adjustment_id: require('../../utils').generateUUID(), adjustment_no: no, order_id: order.order_id,
    order_no: order.order_no, store_id: order.store_id, employee_name: order.create_user || '',
    adjustment_type: 'refund_diff', amount: Math.abs(policy.profitDifference), signed_amount: policy.profitDifference,
    base_gross_profit: 0, correction_data: { postingVersion: 'APPROVED_DIFFERENCE_V2', refundPolicy: policy,
      returnId: returnRequest.return_id, result: { salesDelta: policy.profitDifference, productDelta: 0, operationsDelta: 0, after: { snapshot: {} } } },
    reason: `退货${returnRequest.return_no}退款差额：原客户付款抵扣退款及手续费`, status: 'approved',
    applicant_staff_id: order.create_staff_id, applicant_name: order.create_user || '',
    admin_reviewer_id: user?.staffId || null, admin_reviewer_name: user?.name || '',
    admin_review_comment: '沿用退货审批，原销售毛利冲回后只计一次退款差额', admin_review_time: now,
    create_time: now, update_time: now
  }, { transaction });
  await require('../../utils/businessActionLog').recordBusinessAction({ businessType: 'sales_return',
    businessId: returnRequest.return_id, businessNo: returnRequest.return_no, action: 'post_refund_difference',
    user, detail: { adjustmentId: row.adjustment_id, ...policy }, transaction });
  return row;
}
module.exports = { VERSION, calculate, quote, fromRequest, displayRequest, postDifference, selectCustomerPayments };
