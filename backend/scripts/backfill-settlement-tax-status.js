const {
  Settlement,
  SettlementItem,
  Payable,
  PurchaseRequest,
  Expense,
  sequelize
} = require('../src/models');
const { getPayableTaxStatus, combineTaxStatuses } = require('../src/modules/finance/payableController');

const { Op } = require('sequelize');
const expenseInvoice = require('../src/modules/finance/expenseInvoiceType');
const { recordBusinessAction } = require('../src/utils/businessActionLog');

const execute = process.argv.includes('--execute');
const expenseMode = process.argv.includes('--expense-invoice-types');

function historicalExpenseWhere() {
  return {
    is_deleted: 0,
    settlement_type: { [Op.in]: ['expense', 'reimbursement'] },
    status: 'confirmed',
    payment_status: { [Op.in]: ['unpaid', 'partial_paid'] },
    [Op.or]: [{ tax_status: null }, { tax_status: { [Op.notIn]: Object.keys(expenseInvoice.labels) } }]
  };
}

async function loadExpectedStatuses() {
  const settlements = await Settlement.findAll({
    where: expenseMode ? historicalExpenseWhere() : {
      is_deleted: 0,
      [Op.or]: [{ settlement_type: null }, { settlement_type: { [Op.notIn]: ['expense', 'reimbursement'] } }]
    },
    include: [{ model: SettlementItem, as: 'items' }],
    order: [['create_time', 'ASC']]
  });
  const payableIds = [...new Set(settlements.flatMap(row => (row.items || []).map(item => item.payable_id).filter(Boolean)))];
  const payables = payableIds.length ? await Payable.findAll({
    where: { payable_id: payableIds },
    attributes: ['payable_id', 'request_id', 'source_type', 'source_id']
  }) : [];
  const payableMap = new Map(payables.map(row => [String(row.payable_id), row]));
  const requestIds = [...new Set(payables.map(row => row.request_id).filter(Boolean))];
  const expenseIds = [...new Set(payables
    .filter(row => ['expense', 'reimbursement'].includes(row.source_type))
    .map(row => row.source_id).filter(Boolean))];
  const [requests, expenses] = await Promise.all([
    requestIds.length ? PurchaseRequest.findAll({ where: { request_id: requestIds }, attributes: ['request_id', 'invoice_type'] }) : [],
    expenseIds.length ? Expense.findAll({ where: { expense_id: expenseIds }, attributes: ['expense_id', 'invoice_type'] }) : []
  ]);
  const requestMap = new Map(requests.map(row => [String(row.request_id), row.invoice_type]));
  const expenseMap = new Map(expenses.map(row => [String(row.expense_id), row.invoice_type]));

  return settlements.map(settlement => {
    const statuses = (settlement.items || []).map(item => {
      const payable = payableMap.get(String(item.payable_id));
      if (!payable) return 'UNKNOWN';
      const invoiceType = ['expense', 'reimbursement'].includes(payable.source_type)
        ? expenseMap.get(String(payable.source_id))
        : requestMap.get(String(payable.request_id));
      return expenseMode ? expenseInvoice.settlementCode(invoiceType) : getPayableTaxStatus(invoiceType);
    });
    const expected = expenseMode
      ? (Object.hasOwn(expenseInvoice.labels, statuses[0]) && statuses.every(status => status === statuses[0]) ? statuses[0] : null)
      : combineTaxStatuses(statuses);
    return {
      settlement,
      before: String(settlement.tax_status || 'UNKNOWN').toUpperCase(),
      expected,
      sourceCount: statuses.length
    };
  }).filter(item => item.sourceCount > 0 && item.expected && item.before !== item.expected);
}

async function main() {
  const changes = await loadExpectedStatuses();
  const report = changes.map(item => ({
    settlement_no: item.settlement.settlement_no,
    before: item.before,
    after: item.expected,
    source_count: item.sourceCount
  }));
  console.log(JSON.stringify({ mode: execute ? 'execute' : 'preview', count: report.length, settlements: report }, null, 2));
  if (!execute || !changes.length) return;

  let updated = 0;
  await sequelize.transaction(async transaction => {
    for (const item of changes) {
      const locked = await Settlement.findByPk(item.settlement.settlement_id, { transaction, lock: transaction.LOCK.UPDATE });
      if (!locked || locked.is_deleted || String(locked.tax_status || 'UNKNOWN').toUpperCase() !== item.before) continue;
      if (expenseMode) {
        if (!expenseInvoice.paymentNeedsInvoice(locked) || locked.status !== 'confirmed'
          || !['unpaid', 'partial_paid'].includes(locked.payment_status)) continue;
        const lines = await SettlementItem.findAll({ where: { settlement_id: locked.settlement_id }, transaction });
        const payables = await Payable.findAll({ where: { payable_id: lines.map(line => line.payable_id) }, transaction });
        const sources = new Map(payables.filter(payable => ['expense', 'reimbursement'].includes(payable.source_type))
          .map(payable => [String(payable.payable_id), payable.source_id]));
        const expenses = await Expense.findAll({ where: { expense_id: [...sources.values()].filter(Boolean), is_deleted: 0 },
          transaction, lock: transaction.LOCK.UPDATE });
        const byId = new Map(expenses.map(expense => [String(expense.expense_id), expense.invoice_type]));
        if (!lines.length || !lines.every(line => expenseInvoice.settlementCode(
          byId.get(String(sources.get(String(line.payable_id))))
        ) === item.expected)) continue;
        await recordBusinessAction({
          businessType: 'payable_settlement', businessId: locked.settlement_id, businessNo: locked.settlement_no,
          action: 'backfill_expense_invoice_type', user: { name: '历史票种回填' }, comment: '关联费用及报销原单票种一致',
          detail: { previousTaxStatus: locked.tax_status, invoiceType: expenseInvoice.labels[item.expected] }, transaction
        });
      }
      await locked.update({ tax_status: item.expected }, { transaction });
      updated += 1;
    }
  });
  console.log(`Updated ${updated} settlement tax snapshots.`);
}

main()
  .catch(error => { console.error(error.stack || error.message); process.exitCode = 1; })
  .finally(() => sequelize.close());
