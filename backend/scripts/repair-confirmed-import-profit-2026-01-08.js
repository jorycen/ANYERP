// Explicitly authorized HIS Jan-Jul and RET August import repair; September is excluded.
const fs = require('fs'), path = require('path'), assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const H = require('../src/modules/sales/historicalImportProfit');
const guards = require('../src/modules/sales/historicalImportProfitGuards');
const R = require('./repair-confirmed-import-profit-2025');
const DIR = path.resolve(__dirname, '../backup/historical-import-profit-2026-01-08');
const BATCH = 'CONFIRMED-IMPORT-PROFIT-20260108-20261225';
const TARGET = `((o.ORDER_NO REGEXP '^HIS2026[0-9]{6}$' AND o.CREATE_TIME >= '2026-01-01' AND o.CREATE_TIME < '2026-08-01')
  OR (o.ORDER_NO REGEXP '^RET202608[0-9]{6}$' AND o.CREATE_TIME >= '2026-08-01' AND o.CREATE_TIME < '2026-09-01'))`;
const save = (name, value) => fs.writeFileSync(path.join(DIR, name), JSON.stringify(value, null, 2));
const lower = row => Object.fromEntries(Object.entries(row).map(([k, v]) => [k.toLowerCase(), v]));
const same = (a, b) => assert.deepEqual(a, b);

async function read(d, lock = false) {
  const suffix = lock ? ' FOR UPDATE' : '';
  const [orders] = await d.query(`SELECT o.* FROM T_ORDER o WHERE ${TARGET} ORDER BY o.ORDER_ID${suffix}`);
  const [items] = await d.query(`SELECT i.* FROM T_ORDER_ITEM i JOIN T_ORDER o ON o.ORDER_ID=i.ORDER_ID WHERE ${TARGET} ORDER BY i.ITEM_ID${suffix}`);
  const [snapshots] = await d.query(`SELECT g.* FROM T_ORDER_GROSS_PROFIT g JOIN T_ORDER o ON o.ORDER_ID=g.ORDER_ID WHERE ${TARGET} ORDER BY g.GROSS_PROFIT_ID${suffix}`);
  return { orders, items, snapshots };
}

function build(data, now) {
  assert.equal(data.orders.length, 20868); assert.equal(data.items.length, 20868); assert.equal(data.snapshots.length, 20868);
  assert.equal(data.orders.filter(o => o.ORDER_NO.startsWith('HIS')).length, 16060);
  assert.equal(data.orders.filter(o => o.ORDER_NO.startsWith('RET202608')).length, 4808);
  assert.equal(R.centsTotal(data.orders, 'TOTAL_AMOUNT'), 3864580039);
  assert.equal(R.centsTotal(data.items, 'SALES_GROSS_PROFIT'), 543192547);
  const byOrder = new Map();
  for (const item of data.items) { const list = byOrder.get(item.ORDER_ID) || []; list.push(lower(item)); byOrder.set(item.ORDER_ID, list); }
  return data.orders.map(o => {
    assert.equal(o.IS_DELETED, 0);
    assert(['已归档', 'returned'].includes(o.ORDER_STATUS));
    if (o.ORDER_STATUS === 'returned') assert.equal(o.ORDER_NO, 'HIS2026012609');
    return { orderId: o.ORDER_ID, orderNo: o.ORDER_NO,
      payload: H.buildSnapshot(lower(o), byOrder.get(o.ORDER_ID), BATCH, now, { scope: '2026-01-08' }) };
  });
}

async function dependencies(d) {
  const data = {};
  for (const [key, table, field, pk] of [
    ['returns', 'T_SALES_RETURN_REQUEST', 'ORDER_ID', 'RETURN_ID'],
    ['returnLedger', 'T_SALES_RETURN_GROSS_PROFIT', 'ORDER_ID', 'LEDGER_ID'],
    ['adjustments', 'T_PERFORMANCE_PROFIT_ADJUSTMENT', 'ORDER_ID', 'ADJUSTMENT_ID'],
    ['productSettlements', 'T_PRODUCT_SETTLEMENT_ORDER', 'SOURCE_ORDER_ID', 'SETTLEMENT_ID']
  ]) data[key] = (await d.query(`SELECT t.* FROM ${table} t JOIN T_ORDER o ON o.ORDER_ID=t.${field} WHERE ${TARGET} ORDER BY t.${pk}`))[0];
  data.closedPeriods = (await d.query("SELECT * FROM T_FINANCIAL_PROFIT_PERIOD WHERE MONTH_KEY >= '2026-01' AND MONTH_KEY < '2026-09' ORDER BY MONTH_KEY"))[0];
  return data;
}

function validateDependencies(dep, data) {
  assert.equal(dep.returns.length, 1); assert.equal(dep.returnLedger.length, 1);
  assert.equal(dep.adjustments.length, 0); assert.equal(dep.productSettlements.length, 0); assert.equal(dep.closedPeriods.length, 0);
  const ret = dep.returns[0], ledger = dep.returnLedger[0];
  assert.equal(ret.RETURN_NO, 'RET202610080602035034'); assert.equal(ret.STATUS, 'completed');
  assert.equal(ledger.ORDER_NO, 'HIS2026012609'); assert.equal(ledger.RETURN_NO, ret.RETURN_NO);
  assert.equal(H.cents(ledger.RETURNED_SALES_AMOUNT), -12900); assert.equal(H.cents(ledger.GROSS_PROFIT_AMOUNT), -12899);
  assert(String(ledger.CREATE_TIME).startsWith('2026-10-10'));
  const missing = data.orders.filter(o => o.ARCHIVE_TIME == null);
  assert.equal(missing.length, 1); assert.equal(missing[0].ORDER_NO, ledger.ORDER_NO);
  return { orderNo: ledger.ORDER_NO, originalArchiveTime: null, originalDate: missing[0].CREATE_TIME,
    handling: '原订单和10月退货流水不变；已确认导入单的原销售查询日期缺失时读取原创建日，不回写原始日期',
    returnNo: ret.RETURN_NO, returnPostingTime: ledger.CREATE_TIME, existingSalesReversal: -129,
    existingProfitReversal: -128.99, confirmedOriginalProfit: 129, remainingDifference: 0.01,
    remainingDifferenceStatus: '10月已有冲回与确认原毛利相差0.01元，保留待单独核实，不跨范围改写10月' };
}

async function validateAudit(data, targets, file) {
  const audit = JSON.parse(fs.readFileSync(file, 'utf8')).filter(r =>
    (/^HIS2026\d{6}$/.test(r.no) && r.created >= '2026-01-01' && r.created < '2026-08-01') ||
    (/^RET202608\d{6}$/.test(r.no) && r.created >= '2026-08-01' && r.created < '2026-09-01'));
  assert.equal(audit.length, targets.length);
  const byId = new Map(audit.map(r => [r.id, r]));
  for (const t of targets) {
    const row = byId.get(t.orderId); assert(row && row.no === t.orderNo, '已确认清单变化');
    assert.equal(H.cents(t.payload.gross_profit_amount), H.cents(row.detailProfit), '明细毛利变化');
    assert.equal(H.cents(t.payload.receivable_amount), H.cents(row.sales), '销售额变化');
    assert.equal(H.cents(t.payload.product_pricing_amount), H.cents(row.cost), '原结算成本字段变化');
  }
}

async function guardChecks(d, data) {
  const checks = [];
  for (const prefix of ['HIS', 'RET202608']) {
    const orders = data.orders.filter(o => o.ORDER_NO.startsWith(prefix));
    checks.push({ prefix, checks: await R.probeGuards(d, { orders, items: data.items }) });
  }
  return checks;
}

async function apply(d, targets) {
  await d.query('CREATE TEMPORARY TABLE confirmed_import_2026_targets (order_id VARCHAR(32) PRIMARY KEY,payload JSON NOT NULL)');
  for (let i = 0; i < targets.length; i += 250) {
    const chunk = targets.slice(i, i + 250);
    await d.query(`INSERT INTO confirmed_import_2026_targets VALUES ${chunk.map(() => '(?,?)').join(',')}`,
      chunk.flatMap(t => [t.orderId, JSON.stringify(t.payload)]));
    if (i % 5000 === 0) console.log(`事务临时表已准备 ${Math.min(i + chunk.length, targets.length)}/${targets.length}`);
  }
  const json = new Set(['payment_fee_details', 'settlement_cost_details', 'product_pricing_details', 'supplement_details']);
  const set = Object.keys(targets[0].payload).map(k =>
    `g.${k.toUpperCase()}=${json.has(k) ? '' : 'JSON_UNQUOTE('}JSON_EXTRACT(t.payload,'$.${k}')${json.has(k) ? '' : ')'}`).join(',');
  const [r] = await d.query(`UPDATE T_ORDER_GROSS_PROFIT g JOIN confirmed_import_2026_targets t ON t.order_id=g.ORDER_ID SET ${set} WHERE g.FORMULA_VERSION<>?`, [H.VERSION]);
  assert.equal(r.affectedRows, targets.length);
}

async function run() {
  fs.mkdirSync(DIR, { recursive: true });
  const execute = process.argv.includes('--execute'); const d = await R.connect(); let tx = false, phase = 'connect';
  d.on('error', e => save('last-connection-error.json', { at: R.localTime(), phase, code: e.code, message: e.message }));
  try {
    const [columnRows] = await d.query('SHOW COLUMNS FROM T_ORDER_GROSS_PROFIT'); const columns = columnRows.map(c => c.Field);
    if (execute) await guards.install(d, columns);
    await d.query('SET SESSION net_read_timeout=300, net_write_timeout=300');
    await d.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    if (!execute) await d.query('SET TRANSACTION READ ONLY');
    await d.beginTransaction(); tx = true;
    phase = 'read_and_validate';
    const before = await read(d, execute), targets = build(before, R.localTime());
    const dep = await dependencies(d), exception = validateDependencies(dep, before);
    const manifest = targets.map(t => ({ orderId: t.orderId, orderNo: t.orderNo }));
    const already = before.snapshots.every(s => s.FORMULA_VERSION === H.VERSION);
    if (!execute) {
      const audit = path.resolve(__dirname, '../backup/sales-profit-audit-2026-01-09/order-facts.json');
      await validateAudit(before, targets, audit);
      const preview = { batch: BATCH, preparedAt: R.localTime(), count: targets.length,
        proof: R.proof(before), manifest, sales: 38645800.39, confirmedProfit: 5431925.47,
        beforeProfit: R.centsTotal(before.snapshots, 'GROSS_PROFIT_AMOUNT') / 100,
        dependencies: dep, exception, storeMonths: R.groups(before),
        versions: Object.fromEntries([...new Set(before.snapshots.map(s => s.FORMULA_VERSION))]
          .map(v => [v, before.snapshots.filter(s => s.FORMULA_VERSION === v).length])) };
      save('preview.json', preview); await d.rollback(); tx = false;
      console.log(JSON.stringify({ mode: 'preview', count: targets.length, sales: preview.sales, beforeProfit: preview.beforeProfit,
        confirmedProfit: preview.confirmedProfit, versions: preview.versions, storeMonths: preview.storeMonths.length, exception, path: DIR })); return;
    }
    const preview = JSON.parse(fs.readFileSync(path.join(DIR, 'preview.json'), 'utf8'));
    assert.equal(preview.batch, BATCH); same(manifest, preview.manifest); same(dep, preview.dependencies);
    if (already) {
      const snapshots = new Map(before.snapshots.map(s => [s.ORDER_ID, s]));
      for (const t of targets) { t.payload.calculated_at = snapshots.get(t.orderId).CALCULATED_AT; t.payload.update_time = snapshots.get(t.orderId).UPDATE_TIME; }
      R.verifyData(before, before, targets);
      save('repeat-verification.json', { verifiedAt: R.localTime(), idempotent: true, count: targets.length, checks: await guardChecks(d, before) });
      await d.rollback(); tx = false;
    } else {
      const beforeProof = R.proof(before); same(beforeProof, preview.proof);
      assert(before.snapshots.every(s => !H.isProtected(lower(s))), '发现部分已保护记录，禁止混合覆盖');
      const untouched = await R.untouchedProof(d, columns, TARGET);
      const backup = path.join(DIR, 'before-snapshots.json');
      if (fs.existsSync(backup)) assert.equal(R.snapshotProof(JSON.parse(fs.readFileSync(backup, 'utf8'))), beforeProof.snapshots);
      else save('before-snapshots.json', before.snapshots);
      console.log('已核对原值，开始事务内纠正快照');
      phase = 'apply';
      await apply(d, targets);
      console.log('事务内快照已更新，开始逐条和范围校验');
      phase = 'verify_after_update';
      const after = await read(d); R.verifyData(before, after, targets);
      same(await dependencies(d), dep); same(await R.untouchedProof(d, columns, TARGET), untouched);
      const checks = await guardChecks(d, after);
      const result = { batch: BATCH, state: 'prepared', count: targets.length, sales: 38645800.39,
        beforeProfit: preview.beforeProfit, profit: 5431925.47, delta: (543192547 - R.centsTotal(before.snapshots, 'GROSS_PROFIT_AMOUNT')) / 100,
        sourceProof: R.proof(after), storeMonths: R.groups(after), exception, guardChecks: checks, untouched };
      await d.query(`INSERT INTO T_BUSINESS_ACTION_LOG (LOG_ID,BUSINESS_TYPE,BUSINESS_ID,BUSINESS_NO,ACTION,ACTOR_NAME,COMMENT,DETAIL_JSON,CREATE_TIME)
        VALUES (?,?,?,?,?,?,?,?,?)`, [randomUUID().replace(/-/g, ''), 'historical_import', '2026-01-08', BATCH,
        'confirmed_import_profit_repair', '用户明确授权（Codex执行）',
        '用户确认2026年1—8月均为本人导入且明细毛利正确，按2025年方案修复；9月仅排查，保留10月原退货流水',
        JSON.stringify({ batch: BATCH, count: targets.length, beforeProfit: preview.beforeProfit, confirmedProfit: 5431925.47,
          sourceProof: { orders: result.sourceProof.orders, items: result.sourceProof.items }, exception, guardChecks: checks }), R.localTime()]);
      save('prepared-result.json', result); phase = 'commit'; await d.commit(); tx = false; phase = 'committed';
      result.state = 'committed'; save('result.json', result);
    }
    phase = 'independent_readback';
    const final = await read(d), finalProof = R.proof(final);
    assert.equal(finalProof.orders, preview.proof.orders); assert.equal(finalProof.items, preview.proof.items);
    assert.equal(R.centsTotal(final.snapshots, 'GROSS_PROFIT_AMOUNT'), 543192547);
    assert(final.snapshots.every(s => s.FORMULA_VERSION === H.VERSION));
    for (const row of R.groups(final)) assert.equal(row.detailProfitCents, row.snapshotProfitCents);
    same(await dependencies(d), preview.dependencies);
    const verified = { state: 'committed_and_verified', verifiedAt: R.localTime(), count: targets.length,
      sales: 38645800.39, profit: 5431925.47, sourceUnchanged: true, protectedSnapshots: final.snapshots.length,
      storeMonths: R.groups(final), exception };
    save('verified-result.json', verified);
    console.log(JSON.stringify({ ...verified, storeMonths: verified.storeMonths.length, path: DIR }));
  } catch (e) {
    if (tx) {
      let rollbackError = null; try { await d.rollback(); } catch (r) { rollbackError = r.message; }
      save('last-failed-attempt.json', { at: R.localTime(), phase, code: e.code, message: e.message, rollbackError,
        commitRequested: phase === 'commit', commitOutcome: phase === 'commit' ? 'unknown_requires_independent_readback' : 'not_requested' });
    }
    throw e;
  } finally { await d.end(); }
}

if (require.main === module) run().catch(e => { console.error(e.stack); process.exitCode = 1; });
module.exports = { TARGET, build, read, dependencies, validateDependencies };
