const codes = Object.freeze({ 专票: 'SPECIAL_INVOICE', 普票: 'ORDINARY_INVOICE', 无发票: 'NO_INVOICE' });
const labels = Object.freeze({ SPECIAL_INVOICE: '专票', ORDINARY_INVOICE: '普票', NO_INVOICE: '无发票' });
function normalize(value) {
  const text = String(value || '').trim();
  const name = text.replace(/\s*[（(]?\d+(?:\.\d+)?%[）)]?$/, '');
  if (/^(专票|增专票|(?:增值税)?(?:电子)?专用发票|special)$/i.test(name)) return '专票';
  if (/^(普票|(?:增值税)?(?:电子)?普通发票|ordinary)$/i.test(name)) return '普票';
  if (text === '无发票' || text === 'NO_INVOICE') return '无发票';
  return '';
}
function requireType(value) {
  const type = normalize(value);
  if (!type) throw Object.assign(new Error('请选择专票、普票或无发票'), { status: 400 });
  return type;
}
function settlementCode(value) { return codes[normalize(value)] || 'UNKNOWN'; }
function paymentNeedsInvoice(settlement) {
  return ['expense', 'reimbursement'].includes(settlement.settlement_type) && !Object.hasOwn(labels, settlement.tax_status);
}
module.exports = { labels, normalize, requireType, settlementCode, paymentNeedsInvoice };
