const M = require('../../models');
const { canAccessDistributor } = require('../../utils/distributorScope');
const { hasMenu } = require('../../utils/webMenuAccess');
const scope = require('./expenseProfitDeduction');

function invalid(message) { throw Object.assign(new Error(message), { status: 400 }); }
const masked = number => number ? '****' + number.slice(-4) : '';
const key = (type, id) => ({ document_type: type, document_id: id });

async function employees(store, user, staffId, transaction) {
  if (!store?.distributor_id || !canAccessDistributor(user, store.distributor_id) ||
      !(user.accessibleStoreIds || []).some(id => id === '*' || String(id) === String(store.store_id))) return [];
  const where = scope.staffWhere(store, user);
  if (staffId) where.staff_id = staffId;
  return M.Staff.findAll({ where, attributes: ['staff_id', 'name', 'store_id'], order: [['name', 'ASC'], ['staff_id', 'ASC']], raw: true, transaction });
}

async function prepare(input, { store, user, applicant, existing, draft, transaction }) {
  if (input?.mode !== 'EXTERNAL_PERSON') {
    if (input?.mode === 'EMPLOYEE' && input.staffId) {
      const [staff] = await employees(store, user, String(input.staffId), transaction);
      if (!staff) invalid('收款员工已停用或不在当前经销商和门店权限内');
      return { snapshot: { version: 1, mode: 'EMPLOYEE', staffId: String(staff.staff_id), payeeName: staff.name, description: '支付至员工账户' } };
    }
    return { snapshot: { version: 1, mode: 'EMPLOYEE', payeeName: applicant, description: '支付至员工账户' } };
  }
  const name = String(input.payeeName || '').trim(), bank = String(input.bankName || '').trim();
  let number = typeof input.accountNumber === 'string' ? input.accountNumber.trim() : '';
  if (existing && /^\*{4}\d{4}$/.test(number)) {
    const saved = await M.PersonalAdvanceAccount.findOne({ where: key('expense', existing.expense_id), transaction });
    if (!saved || masked(saved.account_number) !== number) invalid('收款账号已变化，请重新填写');
    number = saved.account_number;
  }
  if (!draft && (!name || !bank || !number)) invalid('请填写外部收款人姓名、开户行和银行账号');
  if (name.length > 64 || bank.length > 128 || (number && !/^\d{5,128}$/.test(number))) invalid('请核对收款人姓名、开户行及银行账号，账号须为数字');
  return { number, snapshot: { version: 1, mode: 'EXTERNAL_PERSON', payeeName: name, bankName: bank, accountNumber: masked(number) } };
}

async function saveNumber(expenseId, number, transaction) {
  const where = key('expense', expenseId);
  if (number) await M.PersonalAdvanceAccount.upsert({ ...where, account_number: number }, { transaction });
  else await M.PersonalAdvanceAccount.destroy({ where, transaction });
}

function paymentSnapshot(recipient) {
  if (recipient?.mode !== 'EXTERNAL_PERSON') return null;
  return JSON.stringify({ mode: recipient.mode, companyName: recipient.payeeName, bankName: recipient.bankName, accountNumber: recipient.accountNumber });
}

async function freeze(expenseId, settlementId, transaction) {
  const source = await M.PersonalAdvanceAccount.findOne({ where: key('expense', expenseId), transaction });
  if (!source?.account_number) invalid('外部个人收款账户缺失，无法生成付款单');
  await M.PersonalAdvanceAccount.create({ ...key('settlement', settlementId), account_number: source.account_number }, { transaction });
}

// Only hydrate scoped payment responses. Approval data always contains the masked snapshot.
async function paymentAccounts(rows, user) {
  const external = rows.filter(row => row?.payee_type === 'external_person' && canAccessDistributor(user, row.distributor_id));
  if (!external.length || !await hasMenu(user, '/finance/payment')) return;
  const numbers = await M.PersonalAdvanceAccount.findAll({ where: { document_type: 'settlement', document_id: external.map(r => r.settlement_id) }, raw: true });
  const byId = new Map(numbers.map(r => [r.document_id, r.account_number]));
  for (const row of external) {
    const number = byId.get(row.settlement_id);
    if (!number) invalid('外部个人付款账户快照缺失');
    const snapshot = JSON.parse(row.supplier_account_snapshot);
    row.setDataValue('supplier_account_snapshot', JSON.stringify({ ...snapshot, accountNumber: number }));
  }
}
function isExternal(snapshot) {
  try { return JSON.parse(snapshot || '{}')?.mode === 'EXTERNAL_PERSON'; }
  catch (_) { return false; }
}
module.exports = { isExternal, employees, prepare, saveNumber, freeze, paymentSnapshot, paymentAccounts };
