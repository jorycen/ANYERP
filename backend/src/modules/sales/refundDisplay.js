const M = require('../../models');
const policy = require('./refundPolicy');
const { destination } = require('../approval/depositRefundDetail');

function assigned(instance, user) {
  if (!user?.staffId) return false;
  return (instance.Tasks || []).some(task =>
    String(task.assignee_staff_id) === String(user.staffId) &&
    (['approved','rejected'].includes(task.status) ||
      (task.status === 'pending' && instance.status === 'pending' &&
       task.node_index === instance.current_node_index && task.round_no === instance.resubmit_count)));
}

function receiptLine(method, amount) {
  const name = String(method || '').trim() || '未记录';
  return amount == null || amount === '' || !Number.isFinite(Number(amount))
    ? name : name + ' ¥' + Number(amount).toFixed(2);
}

async function originalSales(ids, transaction) {
  const orderIds = [...new Set(ids.filter(Boolean))];
  const result = new Map();
  if (!orderIds.length) return result;
  const payments = await M.OrderPayment.findAll({
    where:{order_id:orderIds}, attributes:['order_id','payment_method','amount','coupon_snapshot'],
    order:[['payment_id','ASC']], raw:true, transaction
  });
  for (const p of policy.selectCustomerPayments(payments)) {
    const line = receiptLine(p.payment_method,p.amount);
    const prior = result.get(p.order_id);
    result.set(p.order_id, prior ? prior + '；' + line : line);
  }
  return result;
}

async function salesApproval(record, full = false) {
  const { refund_bank_info, refundBankInfo, ...row } = policy.displayRequest(record);
  const bank = refund_bank_info || refundBankInfo;
  row.refund_destination = destination(row, bank, full);
  const restored=policy.fromRequest(row)?.depositRestoreAmount;
  if (restored>0) row.refund_destination=(Number(row.refund_amount)>0 ? row.refund_destination+'；' : '')+
    '恢复定金 ¥'+restored.toFixed(2)+'，如需付款请在原定金单另行申请';
  if (row.refund_choice !== 'no' && row.refund_method === 'original') {
    row.original_receipts = (await originalSales([row.order_id])).get(row.order_id) || '未记录';
  }
  return row;
}
module.exports = { assigned, receiptLine, originalSales, salesApproval };
