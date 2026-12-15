const test = require('node:test');
const assert = require('node:assert/strict');
const { quote, verify } = require('../src/modules/sales/subsidyPricing');

for (const channel of ['POS', 'OMO']) {
  for (const [category, field, amount, policy, receipt, cap] of [
    ['电脑', 'computerAmount', 6470.5, 970.58, 5499.92, 1500],
    ['手机平板', 'mobileAmount', 1000.5, 150.08, 850.42, 500]
  ]) {
    const type = '国补' + channel + '（' + category + '）';
    test(type + ' 半分、封顶和提交复核', () => {
      const input = { totalAmount: amount, computerAmount: '', mobileAmount: '', [field]: amount, payments: [{ type, amount }] };
      const result = quote(input);
      assert.deepEqual(result, {
        nationalSubsidy: policy, actualPayment: receipt, paymentTotal: receipt, differenceAmount: 0,
        payments: [{ method: type + '-客户实收', amount: receipt }, { method: type + '-政策补贴应收', amount: policy }]
      });
      verify({ ...input, nationalSubsidy: policy }, result.payments);
      assert.throws(() => verify({ ...input, nationalSubsidy: policy - 0.01 }, result.payments), /不一致/);
      result.payments[0].amount -= 0.01;
      assert.throws(() => verify({ ...input, nationalSubsidy: policy }, result.payments), /不一致/);
      const large = quote({ totalAmount: 15000, [field]: 15000, payments: [{ type, amount: 15000 }] });
      assert.equal(large.nationalSubsidy, cap);
      assert.equal(large.paymentTotal, 15000 - cap);
    });
  }
}

test('两类各自舍入，混合现金、定金、教育补贴与 OMO 优惠，真实差额不抹平', () => {
  const input = { totalAmount: 2101, computerAmount: 1000.5, mobileAmount: 1000.5,
    discountAmount: 10, educationSubsidy: 20, depositDeductionTotal: 30,
    payments: [{ type: '国补POS（电脑）', amount: 1000.5 }, { type: '国补OMO（手机平板）', amount: 1000.5 },
      { type: '现金', amount: 50 }] };
  const result = quote(input);
  assert.equal(result.nationalSubsidy, 300.16);
  assert.equal(result.actualPayment, 1740.84);
  assert.deepEqual(result.payments.map(p => p.amount), [850.42, 150.08, 840.42, 150.08, 50]);
  assert.equal(result.differenceAmount, 0);
  input.payments[2].amount = 49.99;
  assert.equal(quote(input).differenceAmount, 0.01);
  assert.throws(() => verify({ ...input, nationalSubsidy: 300.16 }, quote(input).payments), /不一致/);
});

test('半分前后、手填补贴和无效输入', () => {
  const base = { totalAmount: 100, payments: [] };
  assert.equal(quote({ ...base, computerAmount: 10.49 }).nationalSubsidy, 1.57);
  assert.equal(quote({ ...base, computerAmount: 10.51 }).nationalSubsidy, 1.58);
  assert.equal(quote({ ...base, nationalSubsidy: 5.1 }).actualPayment, 94.9);
  for (const amount of [0.001, -1, 'x']) assert.throws(() => quote({ ...base, mobileAmount: amount }));
});

test('开单试算校验门店归属，返回同一计算结果', async t => {
  const { Store } = require('../src/models');
  const controller = require('../src/modules/sales/controller');
  const router = require('../src/modules/sales/routes');
  assert.ok(router.stack.some(r => r.path === '/subsidy-preview' && r.methods.includes('POST')));
  t.mock.method(Store, 'findOne', async () => ({ store_id: 'S1', distributor_id: 'D1' }));
  const body = { storeId: 'S1', totalAmount: 6470.50, computerAmount: 6470.50,
    payments: [{ type: '国补POS（电脑）', amount: 6470.50 }] };
  const ctx = { state: { user: { roles: ['finance'], accessibleDistributorIds: ['D2'] } }, request: { body } };
  await assert.rejects(controller.previewSubsidy(ctx), { status: 403 });
  ctx.state.user.accessibleDistributorIds = ['D1'];
  await controller.previewSubsidy(ctx);
  assert.deepEqual(ctx.body, { code: 0, data: quote(body) });
});
