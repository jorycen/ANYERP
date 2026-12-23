const assert = require('node:assert/strict');
const { test } = require('node:test');
const { sequelize } = require('../src/config/database');
const { appendEntry, dateOnly, signedCents } = require('../src/modules/finance/prepaidExpenseLedger');
const { FreightPlatform, FreightRecord, OrderSupplement, Store } = require('../src/models');
const { archiveOrderFreight } = require('../src/modules/finance/shipmentFreight');
const { preview } = require('../src/modules/finance/freightReconciliation');
const { postSettlementPayment } = require('../src/modules/finance/expensePrepayment');
const { Expense } = require('../src/models');

test('预付流水按类型确定分值及方向，并拒绝非法金额和日期', () => {
  assert.equal(signedCents('recharge', '10.20'), 1020);
  assert.equal(signedCents('consumption', '10.20'), -1020);
  assert.equal(signedCents('consumption_refund', '1.01'), 101);
  assert.equal(signedCents('recharge_refund', '1.01'), -101);
  assert.equal(signedCents('reconciliation_adjustment', '-1.01'), -101);
  assert.throws(() => signedCents('recharge', '1.001'));
  assert.throws(() => signedCents('recharge', '-1'));
  assert.throws(() => dateOnly('2026-02-30'));
  assert.equal(dateOnly('2026-02-28'), '2026-02-28');
});

test('销售归档运费保留订单来源，员工垫付不写预付账户', async t => {
  const transaction = { LOCK: { UPDATE: 'UPDATE' } };
  const payments = [];
  t.mock.method(Store, 'findByPk', async (id, options) => {
    assert.equal(options.transaction, transaction);
    return { store_id: id, distributor_id: 'scope', name: '测试店' };
  });
  t.mock.method(FreightPlatform, 'findOne', async () => ({ platform_id: 'carrier', platform_name: '快递' }));
  t.mock.method(FreightRecord, 'findOne', async () => null);
  t.mock.method(OrderSupplement, 'findOne', async () => null);
  t.mock.method(FreightRecord, 'create', async (row, options) => {
    assert.equal(options.transaction, transaction);
    payments.push(row);
    return row;
  });
  t.mock.method(sequelize, 'query', async () => assert.fail('员工垫付不应访问预付表'));
  const order = { order_id: 'order', order_no: 'NO', store_id: 'store' };
  await archiveOrderFreight(order, { staffId: 1 }, transaction);
  assert.equal(payments.length, 0);
  order.shipment_freight = {
    platformId: 'carrier', expressNo: '000123', amount: '15.20',
    businessDate: '2026-12-23', paymentMode: 'employee_advance'
  };
  await archiveOrderFreight(order, { staffId: 1 }, transaction);
  assert.equal(payments.length, 1);
  assert.equal(payments[0].source_id, 'order');
  assert.equal(payments[0].source_type, 'sales_order');
  assert.equal(payments[0].amount, '15.20');
  assert.equal(payments[0].prepaid_account_id, null);
});

test('账单预览按映射保留前导零、退款及异常行，未写入流水', async t => {
  t.mock.method(sequelize, 'query', async sql => {
    assert.match(sql, /^SELECT /);
    return [{ account_id: 'account', distributor_id: 'scope' }];
  });
  const ctx = {
    params: { accountId: 'account' },
    state: { user: { distributorId: 'scope' } },
    request: { body: {
      month: '2026-12', fileName: 'bill.csv',
      content: Buffer.from('交易,单号,金额,日期\nA,0001,15.20,2026-12-23\nB,0001,-2.00,2026-12-24\nC,0002,XX,2026-12-25').toString('base64'),
      mapping: { transactionId: '交易', expressNo: '单号', amount: '金额', date: '日期' }
    } },
    throw(status, message) { throw Object.assign(new Error(message), { status }); }
  };
  await preview(ctx);
  assert.deepEqual(ctx.body.data.lines.map(({ expressNo, cents, status }) => [expressNo, cents, status]), [
    ['0001', 1520, 'pending'], ['0001', -200, 'pending'], ['0002', null, 'invalid']
  ]);
});

test('预付流水先锁账户并授权，重复事件不产生第二条流水', async t => {
  const transaction = {};
  const calls = [];
  let existing;
  const account = { status: 'active', opening_date: '2026-12-01', distributor_id: 'company-scope' };
  t.mock.method(sequelize, 'query', async (sql, options) => {
    assert.equal(options.transaction, transaction);
    if (sql.includes('FROM T_PREPAID_EXPENSE_ACCOUNT')) {
      assert.match(sql, /FOR UPDATE/);
      calls.push('lock');
      return [account];
    }
    if (sql.includes('FROM T_PREPAID_EXPENSE_ENTRY')) {
      calls.push('lookup');
      return existing ? [existing] : [];
    }
    if (sql.includes('FROM T_PREPAID_EXPENSE_MONTH')) {
      calls.push('period');
      return [];
    }
    assert.match(sql, /INSERT INTO T_PREPAID_EXPENSE_ENTRY/);
    calls.push('insert');
    existing = { ...options.replacements };
    return [];
  });
  const data = {
    accountId: 'account', eventKey: 'recharge:proof', type: 'recharge', amount: '100.00',
    sourceType: 'payment_reference', sourceId: 'proof', businessDate: '2026-12-10',
    reason: '平台充值', operator: 'staff'
  };
  const options = {
    transaction,
    authorize(row) {
      assert.equal(row.distributor_id, 'company-scope');
      calls.push('authorize');
    }
  };
  const created = await appendEntry(data, options);
  assert.equal(created.signed_cents, 10000);
  assert.deepEqual(calls.splice(0), ['lock', 'authorize', 'lookup', 'period', 'insert']);
  assert.equal((await appendEntry(data, options)).entry_id, created.entry_id);
  assert.deepEqual(calls.splice(0), ['lock', 'authorize', 'lookup']);
  await assert.rejects(appendEntry({ ...data, amount: '99.00' }, options), { status: 409 });
  assert.deepEqual(calls.splice(0), ['lock', 'authorize', 'lookup']);
  existing = undefined;
  await assert.rejects(appendEntry({ ...data, businessDate: '2026-11-30' }, options), { status: 409 });
  assert.deepEqual(calls.splice(0), ['lock', 'authorize', 'lookup']);
  await assert.rejects(appendEntry(data, {
    transaction,
    authorize() { throw Object.assign(new Error('无权管理该预付账户'), { status: 403 }); }
  }), { status: 403 });
  assert.deepEqual(calls, ['lock']);
});

test('费用结算只在明确选定快递预付账户时按实际付款入账', async t => {
  const transaction = {};
  const entries = [];
  const expense = { expense_no: 'EXP-TEST', distributor_id: 'company', prepaid_expense_account_id: null };
  t.mock.method(Expense, 'findByPk', async (_id, options) => {
    assert.equal(options.transaction, transaction);
    return expense;
  });
  t.mock.method(sequelize, 'query', async (sql, options) => {
    assert.equal(options.transaction, transaction);
    if (sql.includes('FROM T_PREPAID_EXPENSE_ACCOUNT')) {
      return [{ distributor_id: 'company', status: 'active', opening_date: '2026-12-01' }];
    }
    if (sql.includes('FROM T_PREPAID_EXPENSE_MONTH')) return [];
    if (sql.includes('FROM T_PREPAID_EXPENSE_ENTRY')) {
      return entries.filter(row => row.event_key === options.replacements.event_key);
    }
    assert.match(sql, /INSERT INTO T_PREPAID_EXPENSE_ENTRY/);
    entries.push(options.replacements);
    return [];
  });
  const settlement = { settlement_type: 'expense', source_id: 'expense', distributor_id: 'company' };
  const payment = { payment_id: 'pay-one', amount: '30.00', payment_time: '2026-12-22T17:00:00Z' };
  await postSettlementPayment(settlement, payment, { staffId: 102 }, transaction);
  assert.equal(entries.length, 0);
  expense.prepaid_expense_account_id = 'prepaid';
  await postSettlementPayment(settlement, payment, { staffId: 102 }, transaction);
  await postSettlementPayment(settlement, payment, { staffId: 102 }, transaction);
  await postSettlementPayment(settlement, { ...payment, payment_id: 'pay-two', amount: '15.00' }, { staffId: 102 }, transaction);
  assert.deepEqual(entries.map(entry => [entry.source_id, entry.signed_cents, entry.business_date]), [
    ['pay-one', 3000, '2026-12-23'], ['pay-two', 1500, '2026-12-23']
  ]);
});
