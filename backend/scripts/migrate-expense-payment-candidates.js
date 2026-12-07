const { Op } = require('sequelize');
const { sequelize, Expense, Payable } = require('../src/models');
const { getAllocationSummary } = require('../src/modules/finance/settlementAllocation');
const { createDirectExpensePayment, directExpensePaymentBalance } = require('../src/modules/finance/expenseService');

const apply = process.argv.includes('--apply');
const validStatuses = ['approved', 'processing', 'partial_reimbursement', 'pending_payment'];
const payableStatuses = ['unpaid', 'partial_settled', 'settling'];

async function run() {
  const payables = await Payable.findAll({ where: {
    source_type: { [Op.in]: ['expense', 'reimbursement'] },
    status: { [Op.in]: payableStatuses }
  }, order: [['payable_id', 'ASC']] });
  const allocations = await getAllocationSummary(payables.map(row => row.payable_id));
  const totals = { candidates: 0, candidateCents: 0, migrated: 0, skipped: 0, cancelled: 0, exceptions: [] };
  for (const row of payables) {
    const balance = directExpensePaymentBalance(row, allocations.get(String(row.payable_id)));
    if (balance <= 0) continue;
    const sourceType = row.source_type === 'reimbursement' ? 'PERSONAL_ADVANCE' : 'CORPORATE';
    const check = expense => expense && !Number(expense.is_deleted) &&
      validStatuses.includes(expense.status) && expense.payment_method === sourceType &&
      String(expense.distributor_id || '') === String(row.distributor_id || '');
    const expense = await Expense.findByPk(row.source_id);
    if (expense?.status === 'cancelled') {
      totals.cancelled++;
      continue;
    }
    if (!check(expense)) {
      totals.exceptions.push({ sourceNo: row.source_no, balance, reason: '费用状态、支付方式或归属不匹配' });
      continue;
    }
    totals.candidates++;
    totals.candidateCents += Math.round(balance * 100);
    if (!apply) continue;
    try {
      const settlement = await sequelize.transaction(async transaction => {
        const locked = await Expense.findByPk(row.source_id, { transaction, lock: transaction.LOCK.UPDATE });
        if (!check(locked)) return null;
        return createDirectExpensePayment(locked, { name: '报销及费用待付款迁移' }, transaction);
      });
      if (settlement) totals.migrated++;
      else totals.skipped++;
    } catch (error) {
      totals.exceptions.push({ sourceNo: row.source_no, balance, reason: error.message });
    }
  }
  console.log(JSON.stringify({ mode: apply ? 'apply' : 'preview', ...totals, candidateAmount: totals.candidateCents / 100 }));
  if (totals.exceptions.length && apply) process.exitCode = 1;
}

run().catch(error => { console.error(error.message); process.exitCode = 1; }).finally(() => sequelize.close());
