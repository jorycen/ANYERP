const test = require('node:test');
const assert = require('node:assert/strict');
const financeRouter = require('../src/modules/finance/routes');
const financeController = require('../src/modules/finance/controller');

test('日结筛选国补 POS 主名称时兼容客户实收明细', () => {
  const condition = financeController.buildDailyPaymentMethodWhere('国补POS（电脑）');

  assert.deepEqual(condition, {
    [require('sequelize').Op.or]: ['国补POS（电脑）', '国补POS（电脑）-客户实收']
  });
  assert.equal(financeController.buildDailyPaymentMethodWhere('现金'), '现金');
  assert.equal(financeController.buildDailyPaymentMethodWhere('国补POS（电脑）-客户实收'), '国补POS（电脑）-客户实收');
});

test('日结筛选国补 OMO 主名称时兼容客户实收明细', () => {
  const condition = financeController.buildDailyPaymentMethodWhere('国补OMO（手机平板）');

  assert.deepEqual(condition, {
    [require('sequelize').Op.or]: ['国补OMO（手机平板）', '国补OMO（手机平板）-客户实收']
  });
});

test('费用单草稿提供保存、编辑、提交和删除接口', () => {
  const saveRoute = financeRouter.stack.find(layer => layer.path === '/expense-draft' && layer.methods.includes('POST'));
  const updateRoute = financeRouter.stack.find(layer => layer.path === '/expense-draft/:id' && layer.methods.includes('PUT'));
  const submitRoute = financeRouter.stack.find(layer => layer.path === '/expense-draft/:id/submit' && layer.methods.includes('PUT'));
  const deleteRoute = financeRouter.stack.find(layer => layer.path === '/expense-draft/:id' && layer.methods.includes('DELETE'));

  assert.ok(saveRoute);
  assert.ok(updateRoute);
  assert.ok(submitRoute);
  assert.ok(deleteRoute);
  assert.equal(typeof financeController.saveExpenseDraft, 'function');
  assert.equal(typeof financeController.updateExpenseDraft, 'function');
  assert.equal(typeof financeController.deleteExpenseDraft, 'function');
});

test('已驳回报销作废保留原驳回记录并审计状态变更', async t => {
  const models = require('../src/models');
  const transaction = { LOCK: { UPDATE: 'UPDATE' } };
  const record = {
    expense_id: 'expense-1', expense_no: 'EXP1', status: 'rejected', source_type: 'expense',
    store_id: 'store-1', distributor_id: 'dealer-1', applicant_staff_id: 42,
    accounting_month: '2026-12', review_comment: '请补充说明',
    async update(values) { Object.assign(this, values); }
  };
  t.mock.method(models.sequelize, 'transaction', run => run(transaction));
  t.mock.method(models.Expense, 'findByPk', async () => record);
  t.mock.method(models.ExpenseAccountingPeriod, 'findOne', async () => null);
  t.mock.method(models.Settlement, 'findAll', async () => []);
  t.mock.method(models.ApprovalFlowInstance, 'findAll', async () => []);
  const audit = t.mock.method(models.BusinessActionLog, 'create', async () => {});
  const ctx = {
    state: { user: { staffId: 42, distributorId: 'dealer-1', accessibleStoreIds: ['store-1'] } },
    params: { id: record.expense_id },
    request: { body: { reason: '  ', expectedStatus: 'rejected' } },
    throw(status, message) { throw Object.assign(new Error(message), { status }); }
  };

  await assert.rejects(financeController.cancelExpense(ctx), { status: 400 });
  ctx.request.body.reason = '无需报销';
  ctx.state.user.accessibleStoreIds = ['store-2'];
  await assert.rejects(financeController.cancelExpense(ctx), { status: 403 });
  ctx.state.user.accessibleStoreIds = ['store-1'];
  await financeController.cancelExpense(ctx);
  assert.equal(record.status, 'cancelled');
  assert.equal(ctx.body.message, '报销单已作废');
  const [entry, options] = audit.mock.calls[0].arguments;
  assert.equal(entry.actor_staff_id, 42);
  assert.equal(entry.comment, '无需报销');
  assert.equal(JSON.parse(entry.detail_json).previousReview.comment, '请补充说明');
  assert.equal(options.transaction, transaction);
  await assert.rejects(financeController.cancelExpense(ctx), { status: 409 });
  await assert.rejects(financeController.submitExpense(ctx), { status: 400 });
});

test('已驳回报销沿用原单重新发起审批，重复提交不创建第二轮审批', async t => {
  const models = require('../src/models');
  const approval = require('../src/modules/approval/service');
  const transaction = { LOCK: { UPDATE: 'UPDATE' } };
  const record = {
    expense_id: 'expense-1', expense_no: 'EXP1', status: 'rejected', source_type: 'expense',
    store_id: 'store-1', distributor_id: 'dealer-1', applicant_staff_id: 42,
    accounting_month: new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 7),
    payment_method: 'PERSONAL_ADVANCE', invoice_type: '无发票', recipient_snapshot_json: '{"mode":"EMPLOYEE"}',
    attachment_urls: '[{"url":"https://example.com/receipt.pdf","name":"receipt.pdf"}]',
    review_comment: '请补充说明',
    async update(values) { Object.assign(this, values); }
  };
  t.mock.method(models.sequelize, 'transaction', run => run(transaction));
  t.mock.method(models.Expense, 'findByPk', async () => record);
  t.mock.method(models.ExpenseAccountingPeriod, 'findOne', async () => null);
  t.mock.method(models.ApprovalFlowDefinition, 'findOne', async () => ({ definition_id: 'flow-1' }));
  const start = t.mock.method(approval, 'startInstance', async () => {});
  const createPayable = t.mock.method(models.Payable, 'create', async () => {});
  const ctx = {
    state: { user: { staffId: 42, distributorId: 'dealer-1', accessibleStoreIds: ['store-1'] } },
    params: { id: record.expense_id },
    throw(status, message) { throw Object.assign(new Error(message), { status }); }
  };

  await financeController.submitExpense(ctx);
  assert.equal(ctx.body.status, 'pending_approval');
  assert.equal(record.review_comment, '请补充说明');
  assert.equal(start.mock.calls[0].arguments[0].businessId, record.expense_id);
  assert.equal(start.mock.calls[0].arguments[0].payload.expenseNo, 'EXP1');
  await assert.rejects(financeController.submitExpense(ctx), { status: 400 });
  assert.equal(start.mock.calls.length, 1);
  assert.equal(createPayable.mock.calls.length, 0);
});

test('发票类型保留明确的无发票，同时拒绝空值和历史混合描述', () => {
  const invoice = require('../src/modules/finance/expenseInvoiceType');
  assert.equal(invoice.settlementCode('增值税专用发票（13%）'), 'SPECIAL_INVOICE');
  assert.equal(invoice.settlementCode('普通发票'), 'ORDINARY_INVOICE');
  assert.equal(invoice.settlementCode('无发票'), 'NO_INVOICE');
  assert.equal(invoice.settlementCode('收据或普票'), 'UNKNOWN');
  assert.throws(() => invoice.requireType(''), { status: 400 });
  assert.equal(invoice.paymentNeedsInvoice({ settlement_type: 'reimbursement', tax_status: 'UNKNOWN' }), true);
  assert.equal(invoice.paymentNeedsInvoice({ settlement_type: 'reimbursement', tax_status: 'NO_INVOICE' }), false);
  assert.equal(invoice.paymentNeedsInvoice({ settlement_type: 'supplier', tax_status: 'UNKNOWN' }), false);
});

test('仅当前审批人可更正发票类型且保留原票种审计', async t => {
  const models = require('../src/models');
  const transaction = { LOCK: { UPDATE: 'UPDATE' } };
  const record = {
    expense_id: 'expense-1', expense_no: 'EXP1', status: 'pending_approval',
    distributor_id: 'dealer-1', invoice_type: '专票', invoice_tax_rate: '6.00', invoice_no: '123',
    async update(values) { Object.assign(this, values); }
  };
  t.mock.method(models.sequelize, 'transaction', run => run(transaction));
  t.mock.method(models.ApprovalFlowInstance, 'findOne', async () => ({
    instance_id: 'instance-1', current_node_index: 2, resubmit_count: 1
  }));
  let taskOptions;
  let assigned = false;
  t.mock.method(models.ApprovalTask, 'findOne', async options => {
    taskOptions = options;
    return assigned ? { task_id: 'task-1' } : null;
  });
  t.mock.method(models.Expense, 'findByPk', async () => record);
  const audit = t.mock.method(models.BusinessActionLog, 'create', async () => {});
  const ctx = {
    state: { user: { staffId: 42, accessibleDistributorIds: ['dealer-1'] } },
    params: { id: record.expense_id },
    request: { body: { invoiceType: '无发票', reason: '原凭证为收款记录' } },
    throw(status, message) { throw Object.assign(new Error(message), { status }); }
  };

  await assert.rejects(financeController.updateExpenseInvoiceType(ctx), { status: 403 });
  assert.equal(record.invoice_type, '专票');
  assigned = true;
  await financeController.updateExpenseInvoiceType(ctx);
  assert.equal(taskOptions.where.node_index, 2);
  assert.equal(taskOptions.where.round_no, 1);
  assert.equal(record.invoice_type, '无发票');
  assert.equal(record.has_invoice, 0);
  assert.equal(record.invoice_no, '');
  const [log, options] = audit.mock.calls[0].arguments;
  assert.equal(log.actor_staff_id, 42);
  assert.equal(JSON.parse(log.detail_json).previousInvoiceType, '专票');
  assert.equal(options.transaction, transaction);
  assert.equal(record.invoice_tax_rate, null);
  assert.equal(JSON.parse(log.detail_json).previousInvoiceTaxRate, 6);
  for (const [input, expected] of [['6.25', 6.25], ['0', 0], ['', null]]) {
    ctx.request.body = { invoiceType: '普票', invoiceTaxRate: input, reason: '核对票面' };
    await financeController.updateExpenseInvoiceType(ctx);
    assert.equal(record.invoice_tax_rate, expected);
    assert.equal(JSON.parse(audit.mock.calls.at(-1).arguments[0].detail_json).invoiceTaxRate, expected);
  }
  for (const invalid of ['100.01', '-1', '6.123', '6%', true]) {
    ctx.request.body.invoiceTaxRate = invalid;
    await assert.rejects(financeController.updateExpenseInvoiceType(ctx), { status: 400 });
    assert.equal(record.invoice_tax_rate, null);
  }
});
