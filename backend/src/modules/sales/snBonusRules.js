function fail(message, status = 400) { throw Object.assign(new Error(message), { status }); }
function money(value) { return Math.round(Number(value) * 100) / 100; }
function amount(value) {
  const n = Number(value);
  if (typeof value === 'boolean' || !Number.isFinite(n) || n <= 0 || n > 9999999999.99 || Math.abs(n * 100 - Math.round(n * 100)) > 0.000001) fail('金额须大于0且最多两位小数');
  return money(n);
}
function instant(value) {
  if (value instanceof Date) return value;
  const s = String(value || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?$/.test(s)) fail('请填写北京时间，格式YYYY-MM-DD HH:mm:ss');
  const normalized = s.replace(' ', 'T') + (s.length === 16 ? ':00' : '');
  const d = new Date(normalized + '+08:00');
  if (!Number.isFinite(d.getTime()) || new Date(d.getTime() + 8*3600000).toISOString().slice(0,19) !== normalized) fail('日期时间无效');
  return d;
}
function windowFields(start, end, optional = true) {
  const empty = value => value == null || (typeof value === 'string' && !value.trim());
  if (empty(start) && empty(end) && optional) return { effective_start: null, effective_end: null };
  if (empty(start) || empty(end)) fail('请填写完整有效期，或清空起止时间以长期生效');
  const a = instant(start), b = instant(end);
  if (a > b) fail('有效期结束时间不能早于开始时间');
  return { effective_start: a, effective_end: b };
}
function active(row, at = new Date()) {
  const n = new Date(at).getTime();
  return Number(row.status) === 1 && Number.isFinite(n) && (!row.effective_start || new Date(row.effective_start) <= at)
    && (!row.effective_end || new Date(row.effective_end) >= at);
}
function date(value) {
  const s = String(value || '');
  const parsed = new Date(s + 'T00:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0,10) !== s) fail('实际付款/追回日期无效');
  const today = new Date(Date.now()+8*3600000).toISOString().slice(0,10);
  if (s > today) fail('实际付款/追回日期不能在未来');
  return s;
}
function requestKey(value) { if (!/^[\w-]{8,64}$/.test(String(value || ''))) fail('缺少有效防重复编号'); return String(value); }
function returnStatus(award, requests) {
  const completed = requests.find(r => ['approved','completed'].includes(r.status));
  if (completed) return { status: award.batch_id ? (money(award.recovered_amount) >= money(award.amount) ? 'recovered' : 'recovery_pending') : 'cancelled', return_id: completed.return_id };
  if (requests.some(r => r.status === 'pending') && !award.batch_id) return { status: 'paused' };
  if (award.status === 'paused') return { status: award.staff_id ? 'pending' : 'needs_review' };
  return {};
}
function validWhere(at = new Date()) {
  const { Op } = require('sequelize');
  return { [Op.and]: [
    { [Op.or]: [{ effective_start: null }, { effective_start: { [Op.lte]: at } }] },
    { [Op.or]: [{ effective_end: null }, { effective_end: { [Op.gte]: at } }] }
  ] };
}
module.exports = { fail, money, amount, instant, windowFields, active, date, requestKey, returnStatus, validWhere };
