const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../src/models');
const { complete } = require('../src/modules/sales/customerRefund');
const sales = require('../src/modules/sales/controller');

test('定金退款确认只写一次日结，已完成单据不可重复确认', async t => {
  const transaction = { LOCK: { UPDATE: 'UPDATE' } };
  const deposit = { store_id: 'S1', async update(fields) { Object.assign(this, fields); } };
  const refund = { refund_no: 'DR1', status: 'customer_refund_pending', deposit_id: 'D1', amount: '50.00',
    async update(fields) { Object.assign(this, fields); } };
  t.mock.method(M.sequelize, 'transaction', run => run(transaction));
  t.mock.method(M.DepositRefund, 'findOne', async () => refund);
  t.mock.method(M.DepositOrder, 'findByPk', async () => deposit);
  t.mock.method(M.Store, 'findByPk', async () => ({ distributor_id: 'A' }));
  t.mock.method(M.SettlementAccount, 'findByPk', async () => ({ account_id: 'cash', status: 1, account_type: 'FUND', distributor_id: 'A' }));
  const daily = t.mock.method(sales, 'syncDepositRefundToDailyStatement', async () => {});
  t.mock.method(M.BusinessActionLog, 'create', async () => {});
  const ctx = { params: { type: 'deposit', id: 'DR1' }, request: { body: { accountId: 'cash' } },
    state: { user: { name: '财务', accessibleDistributorIds: ['B'] } },
    throw(status, message) { throw Object.assign(new Error(message), { status }); } };
  await assert.rejects(complete(ctx), { status: 403 });
  assert.equal(daily.mock.callCount(), 0);
  ctx.state.user.accessibleDistributorIds = ['A'];
  await complete(ctx);
  assert.equal(deposit.refunded_amount, '50.00');
  assert.equal(refund.status, 'approved');
  assert.equal(daily.mock.calls[0].arguments[4].account_id, 'cash');
  await assert.rejects(complete(ctx), { status: 409 });
  assert.equal(daily.mock.callCount(), 1);
});
