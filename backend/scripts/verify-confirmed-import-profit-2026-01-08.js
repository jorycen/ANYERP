// Existing backend report queries and controller/export checks on read-only connections.
const fs = require('fs'), path = require('path'), assert = require('node:assert/strict');
const { injectReplacements } = require('sequelize/lib/utils/sql');
const M = require('../src/models');
const R = require('./repair-confirmed-import-profit-2025');
const S = require('./repair-confirmed-import-profit-2026-01-08');
const H = require('../src/modules/sales/historicalImportProfit');
const { RealtimeSqlDashboardDataSource } = require('../src/modules/report/dashboardDataSource');
const { aggregateOperatingProfit } = require('../src/modules/report/operatingProfit');
const DIR = path.resolve(__dirname, '../backup/historical-import-profit-2026-01-08');
const cents = x => Math.round(Number(x) * 100);
const csv = (name, rows) => { const keys = Object.keys(rows[0]);
  fs.writeFileSync(path.join(DIR, name), '\ufeff' + [keys, ...rows.map(r => keys.map(k => r[k]))]
    .map(row => row.map(v => '"' + String(v ?? '').replace(/"/g, '""') + '"').join(',')).join('\r\n')); };

(async () => {
  const expected = JSON.parse(fs.readFileSync(path.join(DIR, 'verified-result.json'), 'utf8'));
  const preview = JSON.parse(fs.readFileSync(path.join(DIR, 'preview.json'), 'utf8'));
  const d = await R.connect();
  try {
    await d.query('SET TRANSACTION READ ONLY'); await d.query('START TRANSACTION WITH CONSISTENT SNAPSHOT');
    const source = new RealtimeSqlDashboardDataSource();
    source.query = async (sql, replacements) => (await d.query(injectReplacements(sql, M.sequelize.dialect, replacements || {})))[0];
    const ids = [...new Set(expected.storeMonths.map(r => r.storeId))];
    const filters = { storeIds: ids }, range = { startAt: '2026-01-01 00:00:00', endAt: '2026-08-31 23:59:59', startDate: '2026-01-01', endDate: '2026-08-31' };
    const events = await source.getEmployeeOrderRows(filters, range), adjustments = await source.getApprovedAdjustments(filters, range);
    assert.equal(events.length, 20868); assert.equal(adjustments.length, 0);
    const operating = aggregateOperatingProfit(events, adjustments);
    assert.equal(cents(operating.summary.salesAmount), 3864580039); assert.equal(cents(operating.summary.grossProfit), 543192547);
    const byKey = new Map();
    for (const r of events) {
      assert(!r.entry_type); const key = `${String(r.create_time).slice(0, 7)}|${r.store_id}`;
      const g = byKey.get(key) || { count: 0, sales: 0, profit: 0 }; g.count++; g.sales += cents(r.sales_amount); g.profit += cents(r.base_gross_profit); byKey.set(key, g);
    }
    for (const r of expected.storeMonths) assert.deepEqual(byKey.get(`${r.month}|${r.storeId}`),
      { count: r.count, sales: r.salesCents, profit: r.detailProfitCents }, `后台店月不一致 ${r.month}/${r.storeId}`);
    const [stores] = await d.query('SELECT STORE_ID,NAME FROM T_STORE WHERE STORE_ID IN (?)', [ids]);
    const names = new Map(stores.map(s => [s.STORE_ID, s.NAME]));
    const old = new Map(preview.storeMonths.map(r => [`${r.month}|${r.storeId}`, r]));
    const matrix = [], months = [], storeRows = [];
    for (let m = 1; m <= 8; m++) {
      const month = `2026-${String(m).padStart(2, '0')}`;
      const sums = { count: 0, sales: 0, before: 0, profit: 0 };
      for (const id of ids) {
        const key = `${month}|${id}`, g = byKey.get(key), before = old.get(key);
        matrix.push({ 月份: month, 门店: names.get(id), 门店ID: id, 数据状态: g ? '有导入记录，逐条及汇总一致' : '无导入记录',
          记录数: g?.count ?? '', 销售额: g ? g.sales / 100 : '', 修复前毛利: before ? before.snapshotProfitCents / 100 : '',
          正确明细毛利: g ? g.profit / 100 : '', 修复后报表毛利: g ? g.profit / 100 : '', 差异: g ? 0 : '' });
        if (g) { sums.count += g.count; sums.sales += g.sales; sums.before += before.snapshotProfitCents; sums.profit += g.profit; }
      }
      months.push({ 月份: month, 记录数: sums.count, 销售额: sums.sales / 100, 修复前毛利: sums.before / 100,
        正确明细毛利: sums.profit / 100, 修复后报表毛利: sums.profit / 100, 差异: 0 });
    }
    for (const id of ids) { const r = operating.rows.find(x => x.storeId === id);
      storeRows.push({ 门店: names.get(id), 门店ID: id, 记录数: r.orderCount, 销售额: r.salesAmount,
        修复前毛利: preview.storeMonths.filter(x=>x.storeId===id).reduce((s,x)=>s+x.snapshotProfitCents,0)/100,
        正确明细毛利: r.grossProfit, 修复后报表毛利: r.grossProfit, 差异: 0 }); }
    const [checks] = await d.query(`SELECT COUNT(*) checkedLines,
      SUM(NOT (jt.savedProfit <=> oi.SALES_GROSS_PROFIT)) mismatches,
      SUM(g.FORMULA_VERSION <> ?) unprotected FROM T_ORDER_GROSS_PROFIT g JOIN T_ORDER o ON o.ORDER_ID=g.ORDER_ID
      JOIN JSON_TABLE(g.PRODUCT_PRICING_DETAILS,'$[*]' COLUMNS (itemId BIGINT PATH '$.itemId',savedProfit DECIMAL(12,2) PATH '$.savedGrossProfit')) jt
      LEFT JOIN T_ORDER_ITEM oi ON oi.ITEM_ID=jt.itemId AND oi.ORDER_ID=o.ORDER_ID WHERE ${S.TARGET}`, [H.VERSION]);
    assert.equal(Number(checks[0].checkedLines), 20868); assert.equal(Number(checks[0].mismatches), 0); assert.equal(Number(checks[0].unprotected), 0);
    const [original] = await d.query("SELECT o.ARCHIVE_TIME,r.GROSS_PROFIT_AMOUNT FROM T_ORDER o JOIN T_SALES_RETURN_GROSS_PROFIT r ON r.ORDER_ID=o.ORDER_ID WHERE o.ORDER_NO='HIS2026012609'");
    assert.equal(original[0].ARCHIVE_TIME, null); assert.equal(cents(original[0].GROSS_PROFIT_AMOUNT), -12899);
    await d.rollback();

    M.sequelize.addHook('afterConnect', 'history_2026_read_only', async conn => { await conn.promise().query('SET SESSION TRANSACTION READ ONLY'); });
    const controller = require('../src/modules/report/controller'), XLSX = require('xlsx');
    const samples = [];
    for (const [no, profit] of [['HIS2026006567', 1187.40], ['HIS2026012699', -3], ['RET202608003800', 4084.71], ['HIS2026012609', 129]]) {
      const ctx = () => ({ query: { startDate: '2026-01-01', endDate: '2026-08-31', orderNo: no },
        state: { user: { staffId: '__read_only_verification__', roles: ['finance'], accessibleStoreIds: ids, accessibleDistributorIds: ['DIST001','DIST002'] } },
        set() {}, throw(status, message) { throw Object.assign(new Error(message), { status }); } });
      const detail = ctx(); await controller.getEmployeePerformanceReport(detail);
      assert.equal(detail.body.list.length, 1, no); const r = detail.body.list[0];
      assert.equal(cents(r.baseGrossProfit), cents(profit)); assert.equal(cents(r.calculation.items.reduce((s,i)=>s+i.grossProfit,0)), cents(profit));
      assert.equal(r.grossProfitSource, H.SOURCE); assert.equal(r.calculation.snapshot.paymentFeeAmount, null);
      const out = ctx(); await controller.getEmployeePerformanceReport(out, true);
      const book = XLSX.read(out.body, { type: 'buffer' }), records = XLSX.utils.sheet_to_json(book.Sheets['销售商品毛利']);
      assert.equal(records.length, 1); assert.equal(cents(records[0]['商品分摊基础毛利']), cents(profit));
      const snapshot = await M.OrderGrossProfit.findOne({ where: { order_no: no } });
      const force = await require('../src/modules/sales/grossProfit').calculateAndSaveOrderGrossProfit(snapshot.order_id, { force: true, final: true });
      assert.equal(cents(force.gross_profit_amount), cents(profit)); assert.equal(force.formula_version, H.VERSION);
      samples.push({ no, profit, detailMatches: true, exportMatches: true, forceProtected: true });
    }
    csv('2026年1-8月各月核对.csv', months); csv('2026年1-8月各店核对.csv', storeRows); csv('2026年1-8月各月各店核对.csv', matrix);
    const result = { verifiedAt: new Date().toISOString(), mode: 'read_only', query: 'existing report data source + controller + Excel export',
      count: events.length, months: 8, stores: ids.length, observedStoreMonths: byKey.size,
      emptyStoreMonths: matrix.filter(x=>x.数据状态==='无导入记录').length, sales: operating.summary.salesAmount, profit: operating.summary.grossProfit,
      allDifferencesZero: true, sourceDatesAndReturnLedgerUnchanged: true, samples, monthRows: months, storeRows, exception: expected.exception };
    fs.writeFileSync(path.join(DIR, 'report-verification.json'), JSON.stringify(result, null, 2));
    console.log(JSON.stringify({ ...result, monthRows: undefined, storeRows: undefined }));
  } finally { await d.end(); await M.sequelize.close(); }
})().catch(e => { console.error(e.stack); process.exitCode = 1; });
