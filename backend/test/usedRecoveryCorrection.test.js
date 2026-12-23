const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../src/models');
const correction = require('../src/modules/report/settlementPriceCorrection');
const recovery = require('../src/modules/report/usedRecoveryCorrection');
const { project } = require('../src/modules/report/correctionProjection');
const { buildEvents } = require('../src/modules/report/companyProfitDetails');
const { approveProfitAdjustment } = require('../src/modules/report/profitAdjustmentController');
const { adjustmentTime } = require('../src/modules/report/commissionDates');

const transaction = { LOCK: { UPDATE: 'UPDATE' } };
const ctx = {
  state: { user: { staffId: 3, name: '终审人', accessibleStoreIds: ['S1'] } },
  params: { adjustmentId: 'A1' }, request: { body: {} }
};
const input = recovery.validate({ netProfit: '200.25', recoveryReference: ' ｒｅｃ-100 ' });

function fixture(t) {
  const order = { order_id: 'O1', store_id: 'S1', order_status: '已归档', is_deleted: 0 };
  const snapshot = { gross_profit_amount: '300.00', invoice_amount: '5000.00' };
  t.mock.method(M.Order, 'findByPk', async () => order);
  t.mock.method(M.Store, 'findByPk', async () => ({ distributor_id: 'D1' }));
  t.mock.method(M.Distributor, 'findByPk', async () => ({ distributor_id: 'D1' }));
  t.mock.method(M.OrderGrossProfit, 'findOne', async () => snapshot);
  const automatic = t.mock.method(M.NonPurchaseReceipt, 'findOne', async () => null);
  const query = t.mock.method(M.sequelize, 'query', async () => []);
  t.mock.method(M.ExpenseAccountingPeriod, 'findOne', async () => null);
  const audit = t.mock.method(M.BusinessActionLog, 'create', async () => {});
  return { order, snapshot, query, audit, automatic };
}

test('二手回收须提供正数净收益和唯一凭据编号', () => {
  assert.deepEqual(input, { type: 'used_recovery', netProfit: 200.25, recoveryReference: 'REC-100' });
  for (const netProfit of [0, -10, '12.345', '1e3', true, [50]]) {
    assert.throws(() => recovery.validate({ netProfit, recoveryReference: 'REC-100' }), { status: 400 });
  }
  assert.throws(() => recovery.validate({ netProfit: 1, recoveryReference: ' ' }), { status: 400 });
});

test('同经销商重复凭据及已通过回收入库入账的凭据不能再申请', async t => {
  const { query, automatic } = fixture(t);
  query.mock.mockImplementationOnce(async (sql, options) => {
    assert.match(sql, /pending_finance.*pending_admin.*approved/);
    assert.equal(options.replacements.distributorId, 'D1');
    assert.equal(options.replacements.reference, 'REC-100');
    return [{ ADJUSTMENT_ID: 'prior' }];
  });
  await assert.rejects(correction.select(ctx, 'O1', input, transaction), /已有待审批或已生效/);
  automatic.mock.mockImplementationOnce(async () => ({ receipt_id: 'received' }));
  await assert.rejects(correction.select(ctx, 'O1', input, transaction), /已通过验收入库/);
});

test('终审时独立入账，原单退货和历史月份不会改写销售快照或产品毛利', async t => {
  const { order, snapshot, query, audit } = fixture(t);
  const selected = await correction.select(ctx, 'O1', input);
  assert.equal(query.mock.callCount(), 1);
  assert.deepEqual(correction.previewResponse(selected.result, ctx.state.user), {
    correctionType: 'used_recovery', recoveryReference: 'REC-100', salesDelta: 200.25
  });

  order.order_status = 'returned';
  const adjustment = { adjustment_id: 'A1', adjustment_no: 'PPA1', adjustment_type: recovery.TYPE,
    order_id: 'O1', signed_amount: 0, correction_data: { input, previewHash: selected.previewHash, evidence: '已实现收益' },
    async update(values) { Object.assign(this, values); } };
  const postingTime = new Date('2026-12-31T16:01:00.000Z');
  await correction.apply(ctx, adjustment, transaction, postingTime);
  assert.equal(adjustment.signed_amount, 200.25);
  assert.equal(adjustment.correction_data.result.targetMonth, '2027-01');
  assert.equal(query.mock.calls.at(-1).arguments[1].replacements.month, '2027-01');
  assert.equal(audit.mock.calls[0].arguments[0].action, 'post_used_recovery_profit');
  assert.deepEqual(project({ snapshot }, [adjustment]), { snapshot });
  const [event] = buildEvents({ managementAdjustments: [{ eventKey: 'A1', amount: adjustment.signed_amount,
    adjustmentType: recovery.TYPE, businessDate: '2027-01-01', storeId: 'S1' }] });
  assert.equal(event.entryTypeLabel, recovery.LABEL);
  assert.equal(event.salesGrossProfit, 200.25);
  assert.equal(event.productGrossProfit, 0);

  query.mock.mockImplementation(async sql => sql.includes('T_FINANCIAL_PROFIT_PERIOD') ? [{ MONTH_KEY: '2027-01' }] : []);
  await assert.rejects(correction.apply(ctx, adjustment, transaction, postingTime), /终审月份已关账/);
});

test('中间审批不入账，终审的同一时间写入年度月度报表日期', async t => {
  fixture(t);
  const selected = await correction.select(ctx, 'O1', input);
  const adjustment = { adjustment_id: 'A1', adjustment_no: 'PPA1', adjustment_type: recovery.TYPE,
    order_id: 'O1', store_id: 'S1', signed_amount: 0, correction_data: { input, previewHash: selected.previewHash },
    async update(values) { Object.assign(this, values); } };
  t.mock.method(M.PerformanceProfitAdjustment, 'findByPk', async () => adjustment);
  t.mock.method(M.sequelize, 'transaction', callback => callback(transaction));
  let final = false;
  t.mock.method(require('../src/modules/approval/businessRuntime'), 'advance', async () => final);
  await approveProfitAdjustment(ctx);
  assert.equal(adjustment.signed_amount, 0);
  assert.equal(adjustment.admin_review_time, undefined);
  final = true;
  await approveProfitAdjustment(ctx);
  assert.equal(adjustment.status, 'approved');
  assert.equal(adjustment.signed_amount, 200.25);
  assert.equal(adjustmentTime(adjustment).toISOString(), adjustment.correction_data.appliedAt);
});
