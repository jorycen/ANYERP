const { randomUUID } = require('node:crypto');
const { QueryTypes } = require('sequelize');
const { sequelize } = require('../../config/database');

const direction = new Map([
  ['recharge', 1],
  ['consumption', -1],
  ['consumption_refund', 1],
  ['recharge_refund', -1],
  ['adjustment', 0],
  ['reconciliation_adjustment', 0]
]);

function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

function required(value, length, label) {
  const result = typeof value === 'string' ? value.trim() : '';
  if (!result || result.length > length) fail(`${label}不能为空且最多 ${length} 字符`);
  return result;
}

function dateOnly(value) {
  const date = required(value, 10, '业务日期');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) fail('业务日期格式无效');
  const parsed = new Date(date);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) fail('业务日期无效');
  return date;
}

function toCents(value) {
  const match = /^(-?)(\d{1,10})(?:\.(\d{1,2}))?$/.exec(String(value ?? ''));
  if (!match) fail('金额须为最多两位小数的有效金额');
  const [, sign, whole, fraction = ''] = match;
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  return sign && cents ? -cents : cents;
}

function signedCents(type, amount) {
  if (!direction.has(type)) fail('流水类型无效');
  const cents = toCents(amount);
  const sign = direction.get(type);
  if (!cents || (sign && cents < 0)) fail('流水金额方向无效');
  return sign ? sign * cents : cents;
}

function select(sql, replacements, transaction) {
  return sequelize.query(sql, { replacements, transaction, type: QueryTypes.SELECT });
}

async function appendEntry(input, { transaction, authorize }) {
  if (!transaction || typeof authorize !== 'function') {
    throw new TypeError('预付费用流水必须在已授权的业务事务中写入');
  }
  const data = {
    account_id: required(input.accountId, 32, '预付账户'),
    event_key: required(input.eventKey, 128, '流水事件标识'),
    entry_type: input.type,
    signed_cents: signedCents(input.type, input.amount),
    source_type: required(input.sourceType, 32, '来源类型'),
    source_id: required(input.sourceId, 128, '来源单据'),
    business_date: dateOnly(input.businessDate),
    reason: required(input.reason, 255, '流水原因'),
    created_by: required(input.operator, 64, '操作人')
  };
  const [account] = await select(
    'SELECT * FROM T_PREPAID_EXPENSE_ACCOUNT WHERE account_id = :account_id FOR UPDATE',
    data, transaction
  );
  if (!account) fail('预付账户不存在', 404);
  await authorize(account);
  const [existing] = await select(
    'SELECT * FROM T_PREPAID_EXPENSE_ENTRY WHERE account_id = :account_id AND event_key = :event_key FOR UPDATE',
    data, transaction
  );
  if (existing) {
    const same = ['entry_type', 'signed_cents', 'source_type', 'source_id', 'business_date', 'reason']
      .every(field => String(existing[field]) === String(data[field]));
    if (!same) fail('流水事件已用于其他记账内容', 409);
    return existing;
  }
  if (account.status !== 'active') fail('预付账户未启用', 409);
  if (data.business_date < account.opening_date) fail('不能对启用日前的业务记账', 409);
  const [closedMonth] = await select(
    "SELECT month_key FROM T_PREPAID_EXPENSE_MONTH WHERE account_id = :account_id AND month_key >= :month_key AND status = 'closed' LIMIT 1 FOR UPDATE",
    { ...data, month_key: data.business_date.slice(0, 7) }, transaction
  );
  if (closedMonth) fail('该预付账户月份已结账', 409);

  data.entry_id = randomUUID().replaceAll('-', '');
  await sequelize.query(`
    INSERT INTO T_PREPAID_EXPENSE_ENTRY (
      entry_id, account_id, event_key, entry_type, signed_cents, source_type,
      source_id, business_date, reason, created_by
    ) VALUES (
      :entry_id, :account_id, :event_key, :entry_type, :signed_cents, :source_type,
      :source_id, :business_date, :reason, :created_by
    )`, { replacements: data, transaction });
  return data;
}

module.exports = { appendEntry, dateOnly, required, signedCents, toCents };
