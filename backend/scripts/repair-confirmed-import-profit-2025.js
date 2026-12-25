// User-authorized 2025 import correction. Preview first; exact hashes gate execution.
// Does not start the application, reprice products, rewrite source facts or post money.
const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const mysql = require('mysql2/promise');
const config = require('../src/config').database;
const H = require('../src/modules/sales/historicalImportProfit');
const guards = require('../src/modules/sales/historicalImportProfitGuards');
const DIR = path.resolve(__dirname, '../backup/historical-import-profit-2025');
const BATCH = 'CONFIRMED-IMPORT-PROFIT-2025-20261225';
const normalize = x => Array.isArray(x) ? x.map(normalize) : x && typeof x === 'object'
  ? Object.fromEntries(Object.keys(x).sort().map(k => [k, normalize(x[k])])) : x;
const hash = x => createHash('sha256').update(JSON.stringify(normalize(x))).digest('hex');
const sorted = (rows, key) => [...rows].sort((a, b) => String(a[key]).localeCompare(String(b[key])));
const localTime = () => new Date(Date.now() + 28800000).toISOString().slice(0, 19).replace('T', ' ');
const save = (name, data) => fs.writeFileSync(path.join(DIR, name), JSON.stringify(data, null, 2));
const keyLower = row => Object.fromEntries(Object.entries(row).map(([k, v]) => [k.toLowerCase(), v]));
const parseJsonColumns = row => Object.fromEntries(Object.entries(row).map(([k, v]) => [k,
  /_details$/i.test(k) && typeof v === 'string' ? JSON.parse(v) : v]));
const canonicalSnapshot = rows => sorted(rows.map(parseJsonColumns), 'GROSS_PROFIT_ID');
const centsTotal = (rows, field) => rows.reduce((sum, row) => sum + H.cents(row[field]), 0);

async function connect() {
  const d = await mysql.createConnection({ host: config.host, port: config.port, user: config.username,
    password: config.password, database: config.database, charset: 'utf8mb4', dateStrings: true,
    decimalNumbers: false, connectTimeout: 15000 });
  await d.query("SET time_zone = '+08:00'");
  return d;
}

async function read(d, lock = false) {
  const suffix = lock ? ' FOR UPDATE' : '';
  const [orders] = await d.query(`SELECT * FROM T_ORDER WHERE CREATE_TIME >= '2025-01-01' AND CREATE_TIME < '2026-01-01' ORDER BY ORDER_ID${suffix}`);
  const [items] = await d.query(`SELECT i.* FROM T_ORDER_ITEM i JOIN T_ORDER o ON o.ORDER_ID=i.ORDER_ID
    WHERE o.CREATE_TIME >= '2025-01-01' AND o.CREATE_TIME < '2026-01-01' ORDER BY i.ITEM_ID${suffix}`);
  const [snapshots] = await d.query(`SELECT g.* FROM T_ORDER_GROSS_PROFIT g JOIN T_ORDER o ON o.ORDER_ID=g.ORDER_ID
    WHERE o.CREATE_TIME >= '2025-01-01' AND o.CREATE_TIME < '2026-01-01' ORDER BY g.GROSS_PROFIT_ID${suffix}`);
  return { orders, items, snapshots };
}

function proof(data) {
  return { orders: hash(sorted(data.orders, 'ORDER_ID')), items: hash(sorted(data.items, 'ITEM_ID')),
    snapshots: hash(canonicalSnapshot(data.snapshots)) };
}

function build(data, now) {
  const byOrder = new Map();
  for (const item of data.items) {
    const list = byOrder.get(item.ORDER_ID) || []; list.push(keyLower(item)); byOrder.set(item.ORDER_ID, list);
  }
  assert.equal(data.orders.length, 13513, '目标范围记录数变化，须重新核实');
  assert.equal(data.snapshots.length, data.orders.length, '快照缺失或重复，须单独核实');
  const targets = data.orders.map(order => {
    assert.equal(order.IS_DELETED, 0); assert.equal(order.ORDER_STATUS, '已归档');
    return { orderId: order.ORDER_ID, orderNo: order.ORDER_NO,
      payload: H.buildSnapshot(keyLower(order), byOrder.get(order.ORDER_ID) || [], BATCH, now) };
  });
  assert.equal(centsTotal(data.orders, 'TOTAL_AMOUNT'), 2350992746, '销售额变化');
  assert.equal(centsTotal(data.items, 'SALES_GROSS_PROFIT'), 341254384, '已确认明细毛利变化');
  return targets;
}

async function dependencies(d) {
  const specs = [
    ['returns', 'T_SALES_RETURN_REQUEST', 'ORDER_ID'],
    ['returnLedger', 'T_SALES_RETURN_GROSS_PROFIT', 'ORDER_ID'],
    ['adjustments', 'T_PERFORMANCE_PROFIT_ADJUSTMENT', 'ORDER_ID'],
    ['productSettlements', 'T_PRODUCT_SETTLEMENT_ORDER', 'SOURCE_ORDER_ID']
  ];
  const result = {};
  for (const [key, table, field] of specs) {
    const [rows] = await d.query(`SELECT t.* FROM ${table} t JOIN T_ORDER o ON o.ORDER_ID=t.${field}
      WHERE o.CREATE_TIME >= '2025-01-01' AND o.CREATE_TIME < '2026-01-01'`);
    result[key] = { count: rows.length, hash: hash(rows.map(normalize).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))) };
  }
  const [periods] = await d.query("SELECT * FROM T_FINANCIAL_PROFIT_PERIOD WHERE MONTH_KEY >= '2025-01' AND MONTH_KEY < '2026-01'");
  result.closedPeriods = { count: periods.length, hash: hash(periods) };
  return result;
}

async function untouchedProof(d, snapshotColumns, targetCondition = null) {
  const pairs = snapshotColumns.flatMap(c => [`'${c}'`, `g.${c}`]).join(',');
  const [rows] = await d.query(`SELECT g.GROSS_PROFIT_ID id,SHA2(CAST(JSON_OBJECT(${pairs}) AS CHAR),256) digest
    FROM T_ORDER_GROSS_PROFIT g LEFT JOIN T_ORDER o ON o.ORDER_ID=g.ORDER_ID
    WHERE ${targetCondition ? `o.ORDER_ID IS NULL OR NOT (${targetCondition})` : "o.ORDER_ID IS NULL OR o.CREATE_TIME < '2025-01-01' OR o.CREATE_TIME >= '2026-01-01'"} ORDER BY g.GROSS_PROFIT_ID`);
  return { count: rows.length, hash: hash(rows) };
}

function groups(data) {
  const itemTotals = new Map();
  for (const item of data.items) itemTotals.set(item.ORDER_ID, (itemTotals.get(item.ORDER_ID) || 0) + H.cents(item.SALES_GROSS_PROFIT));
  const snapshots = new Map(data.snapshots.map(g => [g.ORDER_ID, g]));
  const result = new Map();
  for (const o of data.orders) {
    const month = String(o.CREATE_TIME).slice(0, 7), key = `${month}|${o.STORE_ID}`;
    const row = result.get(key) || { month, storeId: o.STORE_ID, count: 0, salesCents: 0, detailProfitCents: 0, snapshotProfitCents: 0 };
    row.count++; row.salesCents += H.cents(o.TOTAL_AMOUNT); row.detailProfitCents += itemTotals.get(o.ORDER_ID);
    row.snapshotProfitCents += H.cents(snapshots.get(o.ORDER_ID).GROSS_PROFIT_AMOUNT); result.set(key, row);
  }
  return [...result.values()].sort((a, b) => (a.month + a.storeId).localeCompare(b.month + b.storeId));
}

function verifyData(before, after, targets) {
  assert.equal(after.snapshots.length, targets.length, '快照数量变化');
  // Source verification must not repeatedly canonicalize all large snapshot JSON.
  assert.equal(hash(sorted(before.orders, 'ORDER_ID')), hash(sorted(after.orders, 'ORDER_ID')), '原订单字段变化');
  assert.equal(hash(sorted(before.items, 'ITEM_ID')), hash(sorted(after.items, 'ITEM_ID')), '原明细字段变化');
  const wanted = new Map(targets.map(t => [t.orderId, t.payload]));
  const old = new Map(before.snapshots.map(s => [s.ORDER_ID, s]));
  for (const raw of after.snapshots) {
    const actual = keyLower(parseJsonColumns(raw)), expected = wanted.get(raw.ORDER_ID);
    assert(expected, '范围外快照');
    for (const [key, value] of Object.entries(expected)) {
      if (Array.isArray(value)) assert.equal(hash(actual[key]), hash(value), `快照明细不一致 ${raw.ORDER_NO}.${key}`);
      else if (typeof value === 'number') assert.equal(H.cents(actual[key]), H.cents(value), `快照金额不一致 ${raw.ORDER_NO}.${key}`);
      else assert.equal(actual[key], value, `快照字段不一致 ${raw.ORDER_NO}.${key}`);
    }
    for (const [key, value] of Object.entries(raw)) {
      if (!(key.toLowerCase() in expected)) assert.deepEqual(value, old.get(raw.ORDER_ID)[key], `未授权字段变化 ${key}`);
    }
  }
  for (const row of groups(after)) assert.equal(row.detailProfitCents, row.snapshotProfitCents, `店月不一致 ${row.month}/${row.storeId}`);
}

async function probeGuards(d, data) {
  const order = data.orders[0], item = data.items.find(i => i.ORDER_ID === order.ORDER_ID);
  const cases = [
    ['snapshotProfit', 'UPDATE T_ORDER_GROSS_PROFIT SET GROSS_PROFIT_AMOUNT=GROSS_PROFIT_AMOUNT+1 WHERE ORDER_ID=?', order.ORDER_ID],
    ['forceFormula', "UPDATE T_ORDER_GROSS_PROFIT SET FORMULA_VERSION='ORDER_GP_V11_PRODUCT_COST_MODE' WHERE ORDER_ID=?", order.ORDER_ID],
    ['snapshotDelete', 'DELETE FROM T_ORDER_GROSS_PROFIT WHERE ORDER_ID=?', order.ORDER_ID],
    ['detailProfit', 'UPDATE T_ORDER_ITEM SET SALES_GROSS_PROFIT=SALES_GROSS_PROFIT+1 WHERE ITEM_ID=?', item.ITEM_ID],
    ['detailCost', 'UPDATE T_ORDER_ITEM SET SALES_SETTLEMENT_COST=SALES_SETTLEMENT_COST+1 WHERE ITEM_ID=?', item.ITEM_ID],
    ['detailDelete', 'DELETE FROM T_ORDER_ITEM WHERE ITEM_ID=?', item.ITEM_ID],
    ['detailInsert', 'INSERT INTO T_ORDER_ITEM SELECT * FROM T_ORDER_ITEM WHERE ITEM_ID=?', item.ITEM_ID],
    ['orderSales', 'UPDATE T_ORDER SET TOTAL_AMOUNT=TOTAL_AMOUNT+1 WHERE ORDER_ID=?', order.ORDER_ID],
    ['orderDelete', 'DELETE FROM T_ORDER WHERE ORDER_ID=?', order.ORDER_ID]
  ];
  const result = [];
  for (const [name, sql, value] of cases) {
    await d.query('SAVEPOINT guard_probe');
    let blocked = false;
    try { await d.query(sql, [value]); }
    catch (e) { if (e.code === 'ER_SIGNAL_EXCEPTION' && e.sqlMessage.includes('HISTORICAL_IMPORT_PROFIT_LOCKED')) blocked = true; else throw e; }
    await d.query('ROLLBACK TO SAVEPOINT guard_probe');
    assert(blocked, `保护未生效：${name}`); result.push({ name, blocked });
  }
  return result;
}

async function run() {
  fs.mkdirSync(DIR, { recursive: true });
  const execute = process.argv.includes('--execute'), verifyOnly = process.argv.includes('--verify-only');
  assert(!(execute && verifyOnly), '执行及只验证模式不可并用');
  const d = await connect(); let inTransaction = false;
  try {
    const [columns] = await d.query('SHOW COLUMNS FROM T_ORDER_GROSS_PROFIT');
    const snapshotColumns = columns.map(c => c.Field);
    if (!execute && !verifyOnly) {
      await d.query('SET TRANSACTION READ ONLY'); await d.query('START TRANSACTION WITH CONSISTENT SNAPSHOT'); inTransaction = true;
      const data = await read(d), targets = build(data, localTime());
      const auditArg = process.argv.find(a => a.startsWith('--audit='));
      assert(auditArg, '首次预览须提供 --audit=原只读order-facts.json');
      const audit = JSON.parse(fs.readFileSync(path.resolve(auditArg.slice(8)), 'utf8'));
      const old = new Map(audit.map(r => [r.id, r])); assert.equal(old.size, targets.length);
      for (const t of targets) {
        const prior = old.get(t.orderId); assert(prior && prior.no === t.orderNo, '目标清单变化');
        assert.equal(H.cents(t.payload.gross_profit_amount), H.cents(prior.legacyProfit), '已确认明细发生变化');
      }
      const deps = await dependencies(d);
      // Any related event needs separate reconciliation rather than a silent overwrite.
      assert(Object.values(deps).every(x => x.count === 0), `存在关联业务须核对：${JSON.stringify(deps)}`);
      const preview = { batch: BATCH, version: H.VERSION, preparedAt: localTime(), count: targets.length,
        proof: proof(data), manifest: targets.map(t => ({ orderId: t.orderId, orderNo: t.orderNo })),
        sales: centsTotal(data.orders, 'TOTAL_AMOUNT') / 100, detailProfit: centsTotal(data.items, 'SALES_GROSS_PROFIT') / 100,
        beforeProfit: centsTotal(data.snapshots, 'GROSS_PROFIT_AMOUNT') / 100, dependencies: deps,
        untouched: await untouchedProof(d, snapshotColumns), storeMonths: groups(data), triggers: guards.definitions(snapshotColumns).map(t => t.name) };
      save('preview.json', preview); await d.rollback(); inTransaction = false;
      console.log(JSON.stringify({ mode: 'preview', count: preview.count, sales: preview.sales, beforeProfit: preview.beforeProfit,
        confirmedProfit: preview.detailProfit, dependencies: deps, untouchedSnapshots: preview.untouched.count, storeMonths: preview.storeMonths.length, path: DIR })); return;
    }
    const preview = JSON.parse(fs.readFileSync(path.join(DIR, 'preview.json'), 'utf8'));
    assert.equal(preview.batch, BATCH);
    if (execute) await guards.install(d, snapshotColumns);
    // The production database may default to READ COMMITTED. Use an explicit
    // consistent view so concurrent 2026 trading is not mistaken for our writes.
    await d.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    await d.beginTransaction(); inTransaction = true;
    const before = await read(d, execute), targets = build(before, localTime());
    assert.deepEqual(targets.map(t => ({ orderId: t.orderId, orderNo: t.orderNo })), preview.manifest, '目标清单变化');
    if (execute && !before.snapshots.every(s => s.FORMULA_VERSION === H.VERSION)) {
      assert.deepEqual(proof(before), preview.proof, '预览后原值变化，禁止覆盖');
      assert.deepEqual(await dependencies(d), preview.dependencies);
      const untouchedBefore = await untouchedProof(d, snapshotColumns);
      // Other periods may be changing through normal business since preview.
      // Compare only before/after this transaction; never restore their old values.
      const backupFile = path.join(DIR, 'before-snapshots.json');
      if (fs.existsSync(backupFile)) {
        assert.equal(hash(canonicalSnapshot(JSON.parse(fs.readFileSync(backupFile, 'utf8')))),
          hash(canonicalSnapshot(before.snapshots)), '已有备份原值与本次不同，禁止覆盖');
      } else save('before-snapshots.json', before.snapshots); // short-term rollback only
      await d.query('CREATE TEMPORARY TABLE confirmed_import_targets (order_id VARCHAR(32) PRIMARY KEY,payload JSON NOT NULL)');
      for (let i = 0; i < targets.length; i += 250) {
        const chunk = targets.slice(i, i + 250);
        await d.query(`INSERT INTO confirmed_import_targets VALUES ${chunk.map(() => '(?,?)').join(',')}`,
          chunk.flatMap(t => [t.orderId, JSON.stringify(t.payload)]));
      }
      const jsonFields = new Set(['payment_fee_details', 'settlement_cost_details', 'product_pricing_details', 'supplement_details']);
      const assignments = Object.keys(targets[0].payload).map(k =>
        `g.${k.toUpperCase()}=${jsonFields.has(k) ? '' : 'JSON_UNQUOTE('}JSON_EXTRACT(t.payload,'$.${k}')${jsonFields.has(k) ? '' : ')'}`).join(',');
      const [updated] = await d.query(`UPDATE T_ORDER_GROSS_PROFIT g JOIN confirmed_import_targets t ON t.order_id=g.ORDER_ID SET ${assignments} WHERE g.FORMULA_VERSION <> ?`, [H.VERSION]);
      assert.equal(updated.affectedRows, targets.length);
      const after = await read(d); verifyData(before, after, targets);
      assert.deepEqual(await dependencies(d), preview.dependencies, '关联业务发生变化');
      assert.deepEqual(await untouchedProof(d, snapshotColumns), untouchedBefore, '非目标快照发生变化');
      const guardChecks = await probeGuards(d, after);
      const result = { batch: BATCH, state: 'prepared', count: after.orders.length, sales: preview.sales,
        detailProfit: preview.detailProfit, correctedProfit: centsTotal(after.snapshots, 'GROSS_PROFIT_AMOUNT') / 100,
        delta: (centsTotal(after.snapshots, 'GROSS_PROFIT_AMOUNT') - centsTotal(before.snapshots, 'GROSS_PROFIT_AMOUNT')) / 100,
        guardChecks, storeMonths: groups(after), sourceProof: proof(after), untouched: untouchedBefore, dependencies: preview.dependencies };
      await d.query(`INSERT INTO T_BUSINESS_ACTION_LOG
        (LOG_ID,BUSINESS_TYPE,BUSINESS_ID,BUSINESS_NO,ACTION,ACTOR_NAME,COMMENT,DETAIL_JSON,CREATE_TIME)
        VALUES (?,?,?,?,?,?,?,?,?)`, [randomUUID().replace(/-/g, ''), 'historical_import', '2025', BATCH,
        'confirmed_import_profit_repair', '用户明确授权（Codex执行）',
        '用户确认2025年导入明细毛利正确，修复报表快照并保护来源；不改原始数据及其他年份',
        JSON.stringify({ batch: BATCH, count: result.count, beforeProfit: preview.beforeProfit, correctedProfit: result.correctedProfit,
          delta: result.delta, sourceProof: { orders: result.sourceProof.orders, items: result.sourceProof.items }, guardChecks }), localTime()]);
      save('prepared-result.json', result);
      await d.commit(); inTransaction = false;
      result.state = 'committed'; save('result.json', result);
    } else {
      assert(before.snapshots.every(s => s.FORMULA_VERSION === H.VERSION), '只验证模式发现未修复记录');
      // Timestamps describe the original repair, not the time of this repeat check.
      for (const t of targets) { const old = before.snapshots.find(s => s.ORDER_ID === t.orderId);
        t.payload.calculated_at = old.CALCULATED_AT; t.payload.update_time = old.UPDATE_TIME; }
      verifyData(before, before, targets);
      const guardChecks = await probeGuards(d, before);
      save('repeat-verification.json', { verifiedAt: localTime(), count: before.orders.length, groups: groups(before), guardChecks, idempotent: true });
      await d.rollback(); inTransaction = false;
    }
    // Independent read after COMMIT, including original-source fingerprints.
    const final = await read(d);
    assert.equal(proof(final).orders, preview.proof.orders); assert.equal(proof(final).items, preview.proof.items);
    assert.equal(centsTotal(final.snapshots, 'GROSS_PROFIT_AMOUNT'), 341254384);
    for (const r of groups(final)) assert.equal(r.detailProfitCents, r.snapshotProfitCents);
    const verified = { state: 'committed_and_verified', verifiedAt: localTime(), count: final.orders.length,
      sales: centsTotal(final.orders, 'TOTAL_AMOUNT') / 100, profit: centsTotal(final.snapshots, 'GROSS_PROFIT_AMOUNT') / 100,
      storeMonths: groups(final), sourceUnchanged: true, protectedSnapshots: final.snapshots.filter(s => s.FORMULA_VERSION === H.VERSION).length };
    assert.deepEqual(await dependencies(d), preview.dependencies);
    save('verified-result.json', verified);
    console.log(JSON.stringify({ ...verified, storeMonths: verified.storeMonths.length, path: DIR }));
  } catch (e) {
    if (inTransaction) { await d.rollback(); save('last-rolled-back-attempt.json', { at: localTime(), message: e.message, dataCommitted: false }); }
    throw e;
  }
  finally { await d.end(); }
}

if (require.main === module) run().catch(e => { console.error(e.stack); process.exitCode = 1; });
module.exports = { build, groups, verifyData, proof, canonicalSnapshot, normalize, connect, untouchedProof, probeGuards, localTime, centsTotal,
  snapshotProof: rows => hash(canonicalSnapshot(rows)) };
