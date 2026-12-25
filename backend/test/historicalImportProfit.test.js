const test = require('node:test');
const a = require('node:assert/strict');
const H = require('../src/modules/sales/historicalImportProfit');
const guards = require('../src/modules/sales/historicalImportProfitGuards');
const M = require('../src/models');
const GP = require('../src/modules/sales/grossProfit');
const { RealtimeSqlDashboardDataSource, grossProfitSql } = require('../src/modules/report/dashboardDataSource');
const correction = require('../src/modules/report/settlementPriceCorrection');
const order = { order_id: 'A', order_no: 'HIS2025011791', total_amount: '9984.00', actual_payment: '9984.00', invoice_amount: '0.00' };
const item = { order_id: 'A', item_id: 1, product_id: 'P', product_name: '历史电脑', quantity: 1,
  subtotal: '9984.00', sales_settlement_cost: '9510.00', sales_gross_profit: '388.73' };
const build = (o = order, items = [item]) => H.buildSnapshot(o, items, 'TEST', '2026-12-25 15:00:00');

test('历史正毛利按原值冻结，成本保持原结算成本，原扣增余额不伪称税费', () => {
  const r = build();
  a.equal(r.gross_profit_amount, 388.73); a.equal(r.product_pricing_amount, 9510);
  a.equal(r.supplement_amount, -85.27); a.equal(r.formula_version, H.VERSION);
  a.equal(r.product_pricing_details[0].savedGrossProfit, 388.73);
  a.equal(r.product_pricing_details[0].externalAdjustmentEligible, false);
  a.equal(H.cents(r.receivable_amount) - H.cents(r.product_pricing_amount) + H.cents(r.supplement_amount), 38873);
});

test('零销售额分润、明确零毛利和负数原值均保留', () => {
  const r = build({ ...order, total_amount: 0, actual_payment: 0 }, [{ ...item, product_id: null, subtotal: 0, sales_settlement_cost: 0, sales_gross_profit: 1800 }]);
  a.equal(r.gross_profit_amount, 1800); a.equal(r.supplement_amount, 1800);
  a.equal(build(order, [{ ...item, sales_gross_profit: 0 }]).gross_profit_amount, 0);
  const neg = build({ ...order, total_amount: -100, actual_payment: -100 }, [{ ...item, subtotal: -100, sales_settlement_cost: -80, sales_gross_profit: -20 }]);
  a.equal(neg.receivable_amount, -100); a.equal(neg.product_pricing_amount, -80); a.equal(neg.gross_profit_amount, -20);
});

test('多明细毛利按原值相加，不按销售额比例重分配，分币保持', () => {
  const r = build({ ...order, total_amount: 100 }, [
    { ...item, subtotal: 100, sales_settlement_cost: 50, sales_gross_profit: 49.99 },
    { ...item, item_id: 2, subtotal: 0, sales_settlement_cost: 0, sales_gross_profit: 12.34 }
  ]);
  a.equal(r.gross_profit_amount, 62.33); a.equal(r.product_pricing_details[1].savedGrossProfit, 12.34);
});

test('缺失毛利、跨单明细、订单金额不符及非目标单拒绝生成', () => {
  for (const value of [null, undefined, '', true, 'NaN']) a.throws(() => build(order, [{ ...item, sales_gross_profit: value }]));
  a.throws(() => build(order, [{ ...item, order_id: 'B' }]));
  a.throws(() => build({ ...order, total_amount: 9985 }));
  a.throws(() => build({ ...order, order_no: 'HIS202600001' }));
  a.throws(() => build({ ...order, order_no: 'ORD2025011791' }));
});

test('2026年扩展须显式指定批次，仅允许1—7月HIS和8月RET，9月ORD不能混入', () => {
  const hist = { ...order, order_no: 'HIS2026006567', create_time: '2026-04-26 12:00:00' };
  const retail = { ...order, order_no: 'RET202608003800', create_time: '2026-08-04 12:00:00' };
  const make = o => H.buildSnapshot(o, [item], '2026-TEST', '2026-12-25 17:00:00', { scope: '2026-01-08' });
  a.throws(() => build(hist));
  a.equal(make(hist).gross_profit_amount, 388.73); a.equal(make(retail).gross_profit_amount, 388.73);
  a.throws(() => make({ ...hist, create_time: '2026-09-01 12:00:00' }));
  a.throws(() => make({ ...retail, create_time: '2026-07-31 12:00:00' }));
  a.throws(() => make({ ...hist, order_no: 'ORD202609120719167862' }));
  a.throws(() => H.buildSnapshot(hist, [item], 'X', '2026-12-25', { scope: 'all_history' }));
});

test('8月原结算成本0只作为原字段记录，保留已确认毛利，不伪造实际零采购成本', () => {
  const r = H.buildSnapshot({ ...order, order_no: 'RET202608003800', create_time: '2026-08-04 12:00:00', total_amount: 31999 },
    [{ ...item, subtotal: 31999, sales_settlement_cost: 0, sales_gross_profit: 4084.71 }], 'B', '2026-12-25', { scope: '2026-01-08' });
  a.equal(r.gross_profit_amount, 4084.71); a.equal(r.product_pricing_amount, 0); a.equal(r.supplement_amount, -27914.29);
  a.equal(r.product_pricing_details[0].procurementCostVerified, false);
  a.equal(r.product_pricing_details[0].purchasePrice, undefined);
  a.equal(H.response(r).historicalProcurementCostKnown, false);
});

test('已退货导入单归档时间缺失时以原创建日查询，既有流水日期和普通订单均保持', () => {
  const dates = require('../src/modules/report/commissionDates');
  const o = { order_id: 'IMPORT_RETURN', create_time: '2026-06-10 12:00:00', archive_time: null,
    grossProfitSnapshot: { formula_version: H.VERSION } };
  a.equal(dates.saleTime(o), '2026-06-10 12:00:00');
  a.equal(dates.saleTime({ ...o, grossProfitSnapshot: null }), undefined);
  a.equal(dates.saleTime({ ...o, archive_time: '2026-06-11 12:00:00' }), '2026-06-11 12:00:00');
  a.equal(o.archive_time, null);
  const sql = dates.saleSql('sale_order');
  a.match(sql, /COALESCE\(/);
  a.match(sql, /sale_order\.ARCHIVE_TIME IS NULL AND EXISTS/);
  a.match(sql, /hist_confirmed\.FORMULA_VERSION='HIST_IMPORT_CONFIRMED_V1'/);
  a.throws(() => dates.saleSql('bad;DELETE'));
});

test('历史详情只展示可证实的导入毛利，税费运费等未知组成返回null', () => {
  const snapshot = { ...build(), order_id: 'A' };
  const r = GP.snapshotToResponse(snapshot, order);
  a.equal(r.grossProfitAmount, 388.73); a.equal(r.historicalImportConfirmed, true);
  a.equal(r.historicalNetDifference, -85.27); a.equal(r.recalculationAllowed, false);
  for (const key of ['vatAmount', 'paymentFeeAmount', 'freightCostAmount', 'externalAdjustmentFee', 'supplementAmount']) a.equal(r[key], null);
  a.match(r.formula, /历史导入/); a.deepEqual(r.supplementDetails, []);
});

test('销售列表不把已确认的历史负成本冲销误标为成本待补', () => {
  const snapshot = build({ ...order, total_amount: -100, actual_payment: -100 },
    [{ ...item, subtotal: -100, sales_settlement_cost: -80, sales_gross_profit: -20 }]);
  const normalize = require('../src/modules/sales/controller')._test.normalizeSalesOrderListRow;
  const r = normalize({ ...order, grossProfitSnapshot: snapshot });
  a.equal(r.pricing_status, 'complete'); a.equal(r.gross_profit_amount, -20);
  a.equal(r.gross_profit_source, H.SOURCE);
});

test('强制重算及非持久化预览都提前返回受保护快照，不读取当前价格也不写明细', async t => {
  const snapshot = { ...build(), order_id: 'A' };
  t.mock.method(M.Order, 'findByPk', async () => order);
  t.mock.method(M.OrderGrossProfit, 'findOne', async () => snapshot);
  t.mock.method(M.ProductPrice, 'findAll', () => { throw Error('不得查当前价格'); });
  t.mock.method(M.OrderItem, 'update', () => { throw Error('不得改明细'); });
  a.strictEqual(await GP.calculateAndSaveOrderGrossProfit('A', { force: true, final: true }), snapshot);
  a.strictEqual(await GP.calculateAndSaveOrderGrossProfit('A', { force: true, persist: false }), snapshot);
});

test('批量刷新排除已确认导入版本，缺快照查询也认可该版本', async t => {
  let selected, replacements;
  t.mock.method(M.OrderGrossProfit, 'findAll', async options => { selected = options; return []; });
  t.mock.method(M.sequelize, 'query', async (sql, options) => { replacements = options.replacements; return []; });
  const r = await GP.refreshOutdatedGrossProfitSnapshots();
  a.equal(r.total, 0); a.equal(replacements.formulaVersions.includes(H.VERSION), true);
  const op = Object.getOwnPropertySymbols(selected.where.formula_version)[0];
  a.equal(selected.where.formula_version[op].includes(H.VERSION), true);
});

test('现行业务纠错不得用新公式预览历史已确认毛利', () => {
  a.throws(() => correction.snapshotPatch(build(), '1', 100), e => e.code === 'HISTORICAL_IMPORT_PROFIT_LOCKED' && e.status === 409);
  a.doesNotThrow(() => H.assertMutable({ formula_version: GP.FORMULA_VERSION }));
});

test('按商品及经营流水共用后台明细毛利选择，零收入分润不丢失', async t => {
  const sql = grossProfitSql('i', 'o', 'snap');
  a.match(sql, /snap\.FORMULA_VERSION = 'HIST_IMPORT_CONFIRMED_V1'\s+THEN i\.SALES_GROSS_PROFIT/);
  const source = new RealtimeSqlDashboardDataSource(); const queries = [];
  t.mock.method(source, 'query', async text => { queries.push(text); return []; });
  const events = require('../src/modules/customerOps/profitEvents');
  t.mock.method(events, 'events', async () => []);
  await source.getEmployeeOrderRows({ storeIds: ['S'] }, { startAt: '2025-01-01', endAt: '2025-12-31' });
  a.match(queries[0], /FORMULA_VERSION = 'HIST_IMPORT_CONFIRMED_V1'\s+THEN oi\.SALES_GROSS_PROFIT/);
});

test('数据库保护覆盖强制改版本、删除快照、明细增删改及订单销售额变化，其他订单不受标记约束', () => {
  const specs = guards.definitions(['ORDER_ID', 'FORMULA_VERSION', 'GROSS_PROFIT_AMOUNT']);
  a.equal(specs.length, 7);
  for (const spec of specs) { a.match(spec.statement, /SIGNAL SQLSTATE '45000'/); a.match(spec.statement, /HIST_IMPORT_CONFIRMED_V1/); }
  a.match(specs.find(s => s.name === 'hist_import_gp_update').statement, /NEW.FORMULA_VERSION <=> OLD.FORMULA_VERSION/);
  a.match(specs.find(s => s.name === 'hist_import_item_update').statement, /NEW.SALES_GROSS_PROFIT <=> OLD.SALES_GROSS_PROFIT/);
  a.throws(() => guards.definitions(['ORDER_ID; DROP']));
});
