// Read-only verification through the existing report data source, not a second formula.
const fs = require('fs'), path = require('path'), assert = require('node:assert/strict');
const mysql = require('mysql2/promise');
const config = require('../src/config').database;
const M = require('../src/models');
const { injectReplacements } = require('sequelize/lib/utils/sql');
const { RealtimeSqlDashboardDataSource } = require('../src/modules/report/dashboardDataSource');
const { aggregateOperatingProfit } = require('../src/modules/report/operatingProfit');
const H = require('../src/modules/sales/historicalImportProfit');
const DIR = path.resolve(__dirname, '../backup/historical-import-profit-2025');
const cents = n => Math.round(Number(n) * 100);
const csv = (name, rows) => {
  const keys = Object.keys(rows[0]);
  fs.writeFileSync(path.join(DIR, name), '\ufeff' + [keys, ...rows.map(r => keys.map(k => r[k]))]
    .map(r => r.map(v => '"' + String(v ?? '').replace(/"/g, '""') + '"').join(',')).join('\r\n'));
};

(async () => {
  const expected = JSON.parse(fs.readFileSync(path.join(DIR, 'verified-result.json'), 'utf8'));
  const d = await mysql.createConnection({ host: config.host, port: config.port, user: config.username,
    password: config.password, database: config.database, charset: 'utf8mb4', dateStrings: true });
  try {
    await d.query("SET time_zone = '+08:00'");
    await d.query('SET TRANSACTION READ ONLY'); await d.query('START TRANSACTION WITH CONSISTENT SNAPSHOT');
    const source = new RealtimeSqlDashboardDataSource();
    source.query = async (sql, replacements) => (await d.query(injectReplacements(sql, M.sequelize.dialect, replacements || {})))[0];
    const ids = [...new Set(expected.storeMonths.map(r => r.storeId))];
    const filters = { storeIds: ids };
    const range = { startAt: '2025-01-01 00:00:00', endAt: '2025-12-31 23:59:59', startDate: '2025-01-01', endDate: '2025-12-31' };
    const events = await source.getEmployeeOrderRows(filters, range);
    const adjustments = await source.getApprovedAdjustments(filters, range);
    assert.equal(events.length, 13513); assert.equal(adjustments.length, 0);
    const operating = aggregateOperatingProfit(events, adjustments);
    assert.equal(cents(operating.summary.salesAmount), 2350992746);
    assert.equal(cents(operating.summary.grossProfit), 341254384);
    const byKey = new Map();
    for (const r of events) {
      assert(!r.entry_type, '存在未核实的非原销售事件');
      const key = `${String(r.create_time).slice(0, 7)}|${r.store_id}`;
      const g = byKey.get(key) || { count: 0, sales: 0, profit: 0 };
      g.count++; g.sales += cents(r.sales_amount); g.profit += cents(r.base_gross_profit); byKey.set(key, g);
    }
    for (const r of expected.storeMonths) {
      assert.deepEqual(byKey.get(`${r.month}|${r.storeId}`), { count: r.count, sales: r.salesCents, profit: r.detailProfitCents }, `后台经营流水不一致 ${r.month}/${r.storeId}`);
    }
    const [stores] = await d.query('SELECT STORE_ID,NAME FROM T_STORE WHERE STORE_ID IN (?)', [ids]);
    const storeName = new Map(stores.map(s => [s.STORE_ID, s.NAME]));
    const preview = JSON.parse(fs.readFileSync(path.join(DIR, 'preview.json'), 'utf8'));
    const old = new Map(preview.storeMonths.map(r => [`${r.month}|${r.storeId}`, r]));
    const matrix = [], months = [], storeRows = [];
    for (let m = 1; m <= 12; m++) {
      const month = `2025-${String(m).padStart(2, '0')}`;
      const sum = { 月份: month, 记录数: 0, 销售额: 0, 修复前毛利: 0, 正确明细毛利: 0, 修复后报表毛利: 0, 差异: 0 };
      for (const id of ids) {
        const key = `${month}|${id}`, r = byKey.get(key), before = old.get(key);
        matrix.push({ 月份: month, 门店: storeName.get(id), 门店ID: id, 数据状态: r ? '有导入记录，逐条及汇总一致' : '无导入记录',
          记录数: r?.count ?? '', 销售额: r ? r.sales / 100 : '', 修复前毛利: before ? before.snapshotProfitCents / 100 : '',
          正确明细毛利: r ? r.profit / 100 : '', 修复后报表毛利: r ? r.profit / 100 : '', 差异: r ? 0 : '' });
        if (r) { sum.记录数 += r.count; sum.销售额 += r.sales; sum.修复前毛利 += before.snapshotProfitCents; sum.正确明细毛利 += r.profit; sum.修复后报表毛利 += r.profit; }
      }
      for (const k of ['销售额', '修复前毛利', '正确明细毛利', '修复后报表毛利']) sum[k] /= 100;
      months.push(sum);
    }
    for (const id of ids) {
      const r = operating.rows.find(r => r.storeId === id);
      const previous = preview.storeMonths.filter(x => x.storeId === id).reduce((s, x) => s + x.snapshotProfitCents, 0);
      storeRows.push({ 门店: storeName.get(id), 门店ID: id, 记录数: r.orderCount, 销售额: r.salesAmount,
        修复前毛利: previous / 100, 正确明细毛利: r.grossProfit, 修复后报表毛利: r.grossProfit, 差异: 0 });
    }
    const [snapshots] = await d.query(`SELECT g.ORDER_ID,g.GROSS_PROFIT_AMOUNT,g.PRODUCT_PRICING_DETAILS,g.FORMULA_VERSION
      FROM T_ORDER_GROSS_PROFIT g JOIN T_ORDER o ON o.ORDER_ID=g.ORDER_ID WHERE o.CREATE_TIME >= '2025-01-01' AND o.CREATE_TIME < '2026-01-01'`);
    for (const s of snapshots) {
      assert.equal(s.FORMULA_VERSION, H.VERSION);
      const lines = typeof s.PRODUCT_PRICING_DETAILS === 'string' ? JSON.parse(s.PRODUCT_PRICING_DETAILS) : s.PRODUCT_PRICING_DETAILS;
      assert.equal(lines.reduce((sum, l) => sum + cents(l.savedGrossProfit), 0), cents(s.GROSS_PROFIT_AMOUNT), '明细展示金额与订单快照不一致');
    }
    await d.rollback();
    // Real controller/export calls on read-only pooled connections. This is a
    // local service check with the reviewed six-store scope, not a live login.
    M.sequelize.addHook('afterConnect', 'history_verification_read_only', async connection => {
      await connection.promise().query('SET SESSION TRANSACTION READ ONLY');
    });
    const controller = require('../src/modules/report/controller');
    const XLSX = require('xlsx');
    const controllerSamples = [];
    for (const [orderNo, expectedProfit] of [['HIS2025011791', 388.73], ['HIS2025005491', 1800]]) {
      const context = () => ({ query: { startDate: '2025-01-01', endDate: '2025-12-31', orderNo },
        state: { user: { staffId: '__read_only_verification__', roles: ['finance'], accessibleStoreIds: ids, accessibleDistributorIds: ['DIST001'] } },
        set() {}, throw(status, message) { throw Object.assign(new Error(message), { status }); } });
      const ctx = context(); await controller.getEmployeePerformanceReport(ctx);
      assert.equal(ctx.body.list.length, 1);
      const record = ctx.body.list[0];
      assert.equal(cents(record.baseGrossProfit), cents(expectedProfit));
      assert.equal(cents(record.calculation.items.reduce((sum, i) => sum + i.grossProfit, 0)), cents(expectedProfit));
      assert.equal(record.grossProfitSource, H.SOURCE);
      assert.equal(record.calculation.snapshot.paymentFeeAmount, null);
      const exported = context(); await controller.getEmployeePerformanceReport(exported, true);
      const book = XLSX.read(exported.body, { type: 'buffer' });
      const excelRows = XLSX.utils.sheet_to_json(book.Sheets['销售商品毛利']);
      assert.equal(excelRows.length, 1);
      assert.equal(cents(excelRows[0]['商品分摊基础毛利']), cents(expectedProfit));
      assert.equal(cents(excelRows[0]['订单基础毛利']), cents(expectedProfit));
      assert.equal(excelRows[0]['订单组成-支付手续费'] ?? '', '');
      controllerSamples.push({ orderNo, profit: expectedProfit, detailMatches: true, exportMatches: true });
    }
    const protectedSample = await M.OrderGrossProfit.findOne({ where: { order_no: 'HIS2025011791' } });
    const forced = await require('../src/modules/sales/grossProfit').calculateAndSaveOrderGrossProfit(protectedSample.order_id, { force: true, final: true });
    assert.equal(cents(forced.gross_profit_amount), 38873); assert.equal(forced.formula_version, H.VERSION);
    csv('2025年各月核对.csv', months); csv('2025年各店核对.csv', storeRows); csv('2025年各月各店核对.csv', matrix);
    const result = { verifiedAt: new Date().toISOString(), reportQuery: 'RealtimeSqlDashboardDataSource.getEmployeeOrderRows + getApprovedAdjustments + aggregateOperatingProfit',
      sourceCount: events.length, months: 12, stores: ids.length, observedStoreMonths: byKey.size,
      emptyStoreMonths: matrix.filter(x => x.数据状态 === '无导入记录').length,
      sales: operating.summary.salesAmount, profit: operating.summary.grossProfit, allDifferencesZero: true, snapshotDetailChecks: snapshots.length,
      controllerSamples, realForceRecalculationProtected: true, monthRows: months, storeRows };
    fs.writeFileSync(path.join(DIR, 'report-verification.json'), JSON.stringify(result, null, 2));
    console.log(JSON.stringify({ ...result, monthRows: undefined, storeRows: undefined }));
  } finally { await d.end(); await M.sequelize.close(); }
})().catch(e => { console.error(e.stack); process.exitCode = 1; });
