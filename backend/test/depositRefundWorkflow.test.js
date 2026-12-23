const test = require('node:test');
const assert = require('node:assert/strict');
const { Op } = require('sequelize');
const M = require('../src/models');
const { refundDeposit, withdrawDepositRefund } = require('../src/modules/sales/controller');
const { installHooks } = require('../src/modules/approval/businessRuntime');

const tx = { LOCK: { UPDATE: 'UPDATE' } };
const context = (params, body = {}) => ({
  params, request: { body },
  state: { user: { staffId: 4, name: '申请人', accessibleStoreIds: ['WAREHOUSE'] } },
  throw(status, message) { throw Object.assign(new Error(message), { status }); }
});

test('终审前只有申请人可撤回，关闭待办并恢复原定金状态', async t => {
  installHooks();
  const refund = M.DepositRefund.build({ refund_id: 'DR1', deposit_id: 'D1', create_staff_id: 4, status: 'pending' }, { isNewRecord: false });
  const deposit = { status: 'refund_pending', store_id: 'WAREHOUSE', async update(values) { Object.assign(this, values); } };
  const instance = { instance_id: 'AP1', status: 'pending', payload_json: '{"depositStatusBeforeRefund":"submitted"}',
    async update(values) { Object.assign(this, values); } };
  t.mock.method(M.sequelize, 'transaction', run => run(tx));
  t.mock.method(M.DepositRefund, 'findByPk', async () => refund);
  t.mock.method(M.DepositOrder, 'findByPk', async () => deposit);
  t.mock.method(M.ApprovalFlowInstance, 'findOne', async () => instance);
  t.mock.method(refund, 'update', async (values, options) => {
    refund.set(values);
    await M.DepositRefund.runHooks('afterSave', refund, options);
  });
  const closeTasks = t.mock.method(M.ApprovalTask, 'update', async () => {});
  const logs = t.mock.method(M.ApprovalActionLog, 'create', async () => {});
  const ctx = context({ refundId: 'DR1' });
  ctx.state.user.staffId = 44;
  await assert.rejects(withdrawDepositRefund(ctx), { status: 403 });
  ctx.state.user.staffId = 4;
  await withdrawDepositRefund(ctx);
  assert.equal(deposit.status, 'submitted');
  assert.equal(instance.status, 'cancelled');
  assert.equal(refund.status, 'cancelled');
  assert.deepEqual(closeTasks.mock.calls[0].arguments[1].where.status[Op.in], ['pending', 'waiting']);
  assert.equal(logs.mock.calls[0].arguments[0].action, 'withdraw');
  await assert.rejects(withdrawDepositRefund(ctx), { status: 409 });
  assert.equal(logs.mock.callCount(), 1);
});

test('修改重提生成新退款单，沿用原凭证并保留被撤回单据', async t => {
  const previous = { refund_no: 'DR1', status: 'cancelled', deposit_id: 'D1', create_staff_id: 4, amount: 50,
    refund_method: 'specified', refund_proof_urls: '["cloud://refund-proof"]', refund_bank_info: '原收款资料' };
  const deposit = { status: 'available', store_id: 'WAREHOUSE', create_staff_id: 4, amount: 50,
    async update(values) { Object.assign(this, values); } };
  t.mock.method(M.sequelize, 'transaction', run => run(tx));
  t.mock.method(M.DepositRefund, 'findByPk', async () => previous);
  t.mock.method(M.DepositOrder, 'findOne', async () => deposit);
  const create = t.mock.method(M.DepositRefund, 'create', async values => values);
  const audit = t.mock.method(M.BusinessActionLog, 'create', async () => {});
  const ctx = context({ depositId: 'D1' }, { previousRefundId: 'DR1', reason: '修改后的原因', refundMethod: 'specified' });
  await refundDeposit(ctx);
  const [newRefund] = create.mock.calls[0].arguments;
  assert.notEqual(newRefund.refund_no, previous.refund_no);
  assert.equal(newRefund.approval_stage, 'pending_store');
  assert.equal(newRefund.refund_proof_urls, previous.refund_proof_urls);
  assert.equal(newRefund.refund_bank_info, previous.refund_bank_info);
  assert.equal(previous.status, 'cancelled');
  assert.equal(audit.mock.calls[0].arguments[0].detail_json, '{"previousRefundNo":"DR1"}');
  await assert.rejects(refundDeposit(ctx), { status: 400 });
  deposit.status = 'available';
  deposit.redeemed_amount = 10;
  await assert.rejects(refundDeposit(ctx), /只支持全额退款/);
  assert.equal(create.mock.callCount(), 1);
});
