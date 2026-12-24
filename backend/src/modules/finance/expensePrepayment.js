const { QueryTypes } = require('sequelize');
const { sequelize, Expense } = require('../../models');
const { appendEntry, required } = require('./prepaidExpenseLedger');

async function selectedAccount(ctx, record, store, paymentMethod, transaction) {
  const selected = ctx.request.body.prepaidExpenseAccountId;
  const id = selected === undefined ? record?.prepaid_expense_account_id : selected;
  if (!id) return null;
  if (!['CORPORATE', 'CORPORATE_OTHER'].includes(paymentMethod)) {
    ctx.throw(400, '快递预付费用单须使用对公付款方式');
  }
  const [account] = await sequelize.query(`
    SELECT account_id FROM T_PREPAID_EXPENSE_ACCOUNT
    WHERE account_id = :id AND distributor_id = :distributorId AND expense_type = 'freight' AND status = 'active'
  `, { replacements: { id: required(id, 32, '快递预付账户'), distributorId: store.distributor_id }, type: QueryTypes.SELECT, transaction });
  if (!account) ctx.throw(400, '快递预付账户已停用或不属于费用单门店公司');
  return account.account_id;
}

function paymentDate(value) {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(new Date(value));
  return ['year', 'month', 'day'].map(type => parts.find(part => part.type === type).value).join('-');
}

async function postPayment({ expense, paymentId, sourceType, amount, paidAt, distributorId, user, transaction }) {
  if (!expense?.prepaid_expense_account_id) return;
  return appendEntry({
    accountId: expense.prepaid_expense_account_id,
    eventKey: `recharge:${sourceType}:${paymentId}`,
    type: 'recharge',
    amount,
    sourceType,
    sourceId: paymentId,
    businessDate: paymentDate(paidAt),
    reason: `费用单 ${expense.expense_no} 快递账户预付`,
    operator: String(user.staffId ?? user.id ?? '')
  }, {
    transaction,
    authorize(account) {
      if (!distributorId || account.distributor_id !== distributorId || expense.distributor_id !== distributorId) {
        throw Object.assign(new Error('付款凭证与快递账户所属公司不一致'), { status: 409 });
      }
    }
  });
}

async function postSettlementPayment(settlement, payment, user, transaction) {
  if (settlement.source_type === 'expense' && settlement.source_id) {
    const rewardExpense = await Expense.findByPk(settlement.source_id, { transaction, lock: transaction.LOCK.UPDATE });
    if (rewardExpense) await require('../sales/snSalesBonus').assertExpense(rewardExpense, null, transaction);
  }
  if (settlement.settlement_type !== 'expense' || !settlement.source_id) return;
  const expense = await Expense.findByPk(settlement.source_id, { transaction });
  return postPayment({
    expense, paymentId: payment.payment_id, sourceType: 'settlement_payment',
    amount: payment.amount, paidAt: payment.payment_time, distributorId: settlement.distributor_id, user, transaction
  });
}

module.exports = { selectedAccount, postPayment, postSettlementPayment };
