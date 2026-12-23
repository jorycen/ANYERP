const { DailyStatementDetail, SettlementAccount, DepositOrder, DepositRefund } = require('../../models');

const missing = '未记录';
const oldReason = '小程序定金退款申请';

function refundReason(value) {
  return typeof value === 'string' && value.trim() !== oldReason ? value.trim() : '';
}

function refundProofUrls(value) {
  let urls = value;
  if (typeof value === 'string') {
    try { urls = JSON.parse(value); } catch { urls = [value]; }
  }
  return (Array.isArray(urls) ? urls : [urls]).filter(url =>
    typeof url === 'string' && /^(?:https?:\/\/|cloud:\/\/|\/uploads\/)/i.test(url));
}

function destination(row, bankInfo) {
  if (row.refund_choice === 'no') return '不办理退款';
  if (row.refund_method === 'original') return '原路退回';
  if (row.refund_method !== 'specified') return missing;
  const text = String(bankInfo || '').normalize('NFKC').trim();
  const parts = text.split(/[;；,，\n]+/).map(part => part.trim());
  const labeled = parts.find(part => /^(?:账号|卡号|账户号码)\s*:/.test(part));
  const account = labeled ? labeled.replace(/^[^:]+:/, '').trim() : text;
  const digits = account.match(/(?:\d[ -]?){6,}/g) || [];
  const tail = digits.length === 1 ? digits[0].replace(/\D/g, '').slice(-4) : '';
  const labels = parts.filter(part => /^(?:开户行|户名)\s*:\s*[\p{L}· ]+$/u.test(part));
  return ['指定账户', ...labels, tail?.length === 4 ? '尾号 ' + tail : '账号尾号未记录'].join(' · ');
}

async function approvalRow(record) {
  const { refund_bank_info, ...row } = record.toJSON();
  const deposit = row.DepositOrder || {};
  const receipt = await DailyStatementDetail.findOne({ where: { order_id: row.deposit_id, business_type: 'deposit_receipt' },
    attributes: ['settlement_account_id'] });
  const account = receipt?.settlement_account_id && await SettlementAccount.findByPk(receipt.settlement_account_id, { attributes: ['account_name'] });
  const reason = refundReason(row.reason);
  const fields = [
    ['原定金单号', deposit.deposit_no], ['原收款时间', deposit.create_time && new Date(deposit.create_time).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })],
    ['原收款金额', deposit.amount != null && '¥' + deposit.amount], ['原收款方式', deposit.payment_method],
    ['原收款账户', account?.account_name], ['退款金额', row.amount != null && '¥' + row.amount],
    ['退款原因', reason], ['原单备注', deposit.remark], ['退款去向', destination(row, refund_bank_info)]
  ];
  return { ...row, reason, refund_proof_files: refundProofUrls(row.refund_proof_urls),
    has_refund_bank_info: Boolean(refund_bank_info), approval_fields: fields.map(([label, value]) => ({ label, value: value || missing })) };
}

async function instanceDetail(id) {
  const row = await DepositRefund.findByPk(id, { include: [{ model: DepositOrder, as: 'DepositOrder' }] });
  return row && approvalRow(row);
}

module.exports = { approvalRow, instanceDetail, refundReason, refundProofUrls, destination };
