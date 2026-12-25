const test = require('node:test');
const assert = require('node:assert/strict');
const policy = require('../src/modules/sales/refundPolicy');
const M = require('../src/models');
const base = { payments: [{ payment_id: 1, payment_method: 'POS', amount: 1000 }],
  feeDetails: [{ paymentId: 1, taxRate: 0.6, fee: 6.5, receivableAmount: 1080 }], method: 'specified', requestedAmount: 1000 };
test('原路退款使用原付款全额，无手续费，不使用净到账994或原快照放大后的手续费', () => {
  const q = policy.calculate({ ...base, method: 'original', fallbackReceipt: 994 });
  assert.equal(q.customerRefundAmount, 1000); assert.equal(q.feeAmount, 0); assert.equal(q.profitDifference, 0);
  assert.throws(() => policy.calculate({ ...base, method: 'original', requestedAmount: 994 }), /原路退款金额/);
});
test('非原路退1000或1020，客户收到输入金额，仅按原付款及原费率计费一次', () => {
  const q = policy.calculate(base);
  assert.equal(q.customerRefundAmount, 1000); assert.equal(q.feeAmount, 6); assert.equal(q.profitDifference, -6);
  assert.equal(policy.calculate({ ...base, requestedAmount: 1020 }).profitDifference, -26);
  assert.equal(policy.calculate({ ...base, requestedAmount: 980 }).profitDifference, 14);
});
test('混合支付排除政策补贴和券，不重复退平台购券款，手续费分渠道计算', () => {
  const payments = [{ payment_id: 1, payment_method: '门店二维码', amount: 3799 },
    { payment_id: 2, payment_method: '国补POS-客户实收', amount: 14800 },
    { payment_id: 3, payment_method: '国补POS-政策补贴应收', amount: 1500 },
    { payment_id: 4, payment_method: '商场券', amount: 100, coupon_snapshot: {} }];
  const q = policy.calculate({ payments, feeDetails: [{ paymentId: 1, taxRate: 0.3 }, { paymentId: 2, taxRate: 0.6 }], method: 'specified', requestedAmount: 18599 });
  assert.equal(q.receiptAmount, 18599); assert.equal(q.feeAmount, 100.20); assert.equal(q.profitDifference, -100.20);
  const original = policy.calculate({ payments, method: 'original' });
  assert.equal(original.customerRefundAmount, 18599); assert.equal(original.feeAmount, 0);
  assert.equal(policy.calculate({ payments: [payments[3]], fallbackReceipt: 100, method: 'original' }).customerRefundAmount, 0);
});
test('缺少或无法识别原渠道费率时阻止指定退款；零费率可明确保存', () => {
  for (const feeDetails of [[], [{ paymentId: 2, taxRate: 0.6 }], [{ paymentId: 1, taxRate: null }], [{ paymentId: 1, taxRate: '' }]])
    assert.throws(() => policy.calculate({ ...base, feeDetails }), /原支付费率/);
  assert.equal(policy.calculate({ ...base, feeDetails: [{ paymentId: 1, taxRate: 0 }] }).feeAmount, 0);
});
test('付款缺失保留未知，不能将空值当作合法零付款', () => {
  assert.throws(() => policy.calculate({ payments: [], fallbackReceipt: null, method: 'original' }), /原客户付款金额缺失/);
  assert.throws(() => policy.calculate({ ...base, payments: [{ ...base.payments[0], amount: '' }] }), /原客户付款金额缺失/);
});
test('原毛利完整冲回后，销售端汇总仅留下退款差额，原手续费不会再扣一次', async t => {
  t.mock.method(M.PerformanceProfitAdjustment, 'findAll', async () => [{ order_id: 'O1', adjustment_no: 'AUTO-RFD-R1', signed_amount: -6 }]);
  t.mock.method(M.SalesReturnGrossProfitLedger, 'findAll', async () => [{ order_id: 'O1', gross_profit_amount: -494 }]);
  const presentation = require('../src/modules/sales/profitPresentation');
  const amounts = await presentation.loadProfitAdjustments(['O1']);
  assert.equal(presentation.presentProfit(494, amounts.get('O1')).performanceGrossProfitAmount, -6);
});
test('退款金额校验以及无需退款处理，不接受负数、精度溢出、NaN或空金额', () => {
  for (const requestedAmount of ['', null, -1, '1.001', 'NaN', Infinity, '1e3', '99999999999'])
    assert.throws(() => policy.calculate({ ...base, requestedAmount }), /有效退款金额/);
  const q = policy.calculate({ ...base, choice: 'no' });
  assert.equal(q.customerRefundAmount, 0); assert.equal(q.feeAmount, 0); assert.equal(q.profitDifference, 0);
});
test('部分退货累计分币，最后一次吃尾差，累计付款与手续费均不超过原单', () => {
  const b = { ...base, payments: [{ ...base.payments[0], amount: 1 }], ratio: 1/3, method: 'original', requestedAmount: undefined };
  const amounts = [0, 1/3, 2/3].map(priorRatio => policy.calculate({ ...b, priorRatio }).customerRefundAmount);
  assert.deepEqual(amounts, [0.33, 0.34, 0.33]);
});
test('报价只使用原归档快照，不查询当前收款方式费率', async t => {
  t.mock.method(M.OrderPayment, 'findAll', async () => base.payments);
  t.mock.method(M.OrderGrossProfit, 'findOne', async () => ({ payment_fee_details: base.feeDetails }));
  t.mock.method(M.PaymentMethod, 'findAll', async () => { throw Error('不可查询当前费率'); });
  const q = await policy.quote({ order: { order_id: 'O1', actual_payment: 994 }, method: 'specified', requestedAmount: 1020 });
  assert.equal(q.profitDifference, -26);
});
test('退款差额复用原审批按开放期间记账，同一退货重试仅生成一次；关闭期间阻止写入', async t => {
  const transaction = { LOCK: { UPDATE: 'UPDATE' } }, rows = [];
  t.mock.method(M.PerformanceProfitAdjustment, 'findOne', async () => rows[0]);
  t.mock.method(M.PerformanceProfitAdjustment, 'create', async row => { rows.push(row); return row; });
  t.mock.method(M.sequelize, 'query', async () => []);
  t.mock.method(M.BusinessActionLog, 'create', async row => row);
  const args = { order: { order_id: 'O1', create_staff_id: 1 }, returnRequest: { return_id: 'R1', return_no: 'RET1' }, policy: policy.calculate(base), transaction };
  await policy.postDifference(args); await policy.postDifference(args);
  assert.equal(rows.length, 1); assert.equal(rows[0].signed_amount, -6);
  assert.equal(rows[0].correction_data.result.productDelta, 0);
  rows.length = 0;
  t.mock.method(M.sequelize, 'query', async () => [{ MONTH_KEY: '2026-12' }]);
  await assert.rejects(policy.postDifference(args), /已关账/); assert.equal(rows.length, 0);
});
