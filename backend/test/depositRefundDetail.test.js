const test = require('node:test');
const assert = require('node:assert/strict');
const models = require('../src/models');
const { approvalRow, refundReason } = require('../src/modules/approval/depositRefundDetail');

test('定金审批使用原单及原收款明细，审批响应隐藏完整账号', async t => {
  t.mock.method(models.DailyStatementDetail, 'findOne', async ({ where }) => {
    assert.deepEqual(where, { order_id: 'deposit-1', business_type: 'deposit_receipt' });
    return { settlement_account_id: 'receipt-1' };
  });
  t.mock.method(models.SettlementAccount, 'findByPk', async id => {
    assert.equal(id, 'receipt-1');
    return { account_name: '门店收款账户' };
  });
  const record = { deposit_id: 'deposit-1', DepositOrder: { deposit_no: 'D1', amount: '100.00', payment_method: '刷卡', remark: '原单备注内容' },
    refund_proof_urls: '["cloud://example/refund.jpg","javascript:alert(1)"]',
    amount: '100.00', reason: '客户取消预订', refund_method: 'specified', refund_bank_info: '开户行：中国银行；户名：张三；账号：1234 5678 9012' };
  const display = async () => {
    const row = await approvalRow({ toJSON: () => ({ ...record }) });
    assert.equal(row.refund_bank_info, undefined);
    assert.doesNotMatch(JSON.stringify(row.approval_fields), /1234[ ]?5678/);
    assert.deepEqual(row.refund_proof_files, ['cloud://example/refund.jpg']);
    return Object.fromEntries(row.approval_fields.map(({ label, value }) => [label, value]));
  };
  const fields = await display();
  assert.equal(fields['退款去向'], '指定账户');
  assert.equal(fields['退款收款账户'], '开户行:中国银行 · 户名:张三 · 尾号 9012');
  assert.equal(fields['原收款金额'], '¥100.00');
  assert.equal(fields['原收款账户'], '门店收款账户');
  assert.equal(fields['退款原因'], record.reason);
  assert.equal(fields['原单备注'], '原单备注内容');
  record.refund_bank_info = '开户银行：中国银行 收款人 张三 银行卡号：123456789012';
  assert.equal((await display())['退款收款账户'], fields['退款收款账户']);
  record.refund_bank_info = '';
  assert.equal((await display())['退款收款账户'], '请查看收款截图');
  record.refund_proof_urls = null;
  const withoutProof = async () => (await approvalRow({ toJSON: () => ({ ...record }) })).approval_fields
    .find(field => field.label === '退款收款账户')?.value;
  assert.equal(await withoutProof(), '账号尾号未记录');
  record.refund_method = 'original';
  assert.equal(await withoutProof(), '客户原支付账户（账号未记录）');
  record.refund_proof_urls = '["cloud://example/refund.jpg"]';
  assert.equal((await display())['退款收款账户'], '客户原支付账户（见原支付单截图）');
  record.reason = '小程序定金退款申请';
  assert.equal((await display())['退款去向'], '原路退回');
  assert.equal((await display())['退款原因'], '未记录');
  record.refund_choice = 'no';
  assert.equal((await display())['退款去向'], '不办理退款');
  assert.equal((await display())['退款收款账户'], undefined);
  assert.equal(refundReason('   '), '');
});
