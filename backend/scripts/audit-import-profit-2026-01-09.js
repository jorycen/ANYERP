// Read-only investigation. No historical repair authorization is inferred.
const fs = require('fs'), path = require('path'), mysql = require('mysql2/promise');
const config = require('../src/config').database;
const DIR = path.resolve(__dirname, '../backup/sales-profit-audit-2026-01-09');
const round = n => Math.round(n * 100) / 100;
const cents = n => Math.round(Number(n) * 100);
const scope = "o.CREATE_TIME >= '2026-01-01' AND o.CREATE_TIME < '2026-10-01'";
const csv = (name, rows) => {
  if (!rows.length) return;
  const keys = Object.keys(rows[0]);
  fs.writeFileSync(path.join(DIR, name), '\ufeff' + [keys, ...rows.map(r => keys.map(k => r[k]))]
    .map(r => r.map(v => '"' + String(v ?? '').replace(/"/g, '""') + '"').join(',')).join('\r\n'));
};
function group(rows, getKey) {
  const map = new Map();
  for (const r of rows) {
    const key = getKey(r), g = map.get(key) || { key, records: 0, sales: 0, detailProfit: 0, snapshotProfit: 0,
      difference: 0, differentRecords: 0, positiveToNegative: 0, missingSnapshot: 0, missingItemProfit: 0, salesMismatch: 0,
      zeroSales: 0, negativeSales: 0, negativeSnapshot: 0, negativeDetail: 0 };
    g.records++; g.sales += cents(r.sales); g.detailProfit += cents(r.detailProfit);
    if (r.snapshotProfit == null) g.missingSnapshot++;
    else {
      g.snapshotProfit += cents(r.snapshotProfit);
      g.difference += cents(r.snapshotProfit) - cents(r.detailProfit);
      g.differentRecords += Math.abs(cents(r.snapshotProfit) - cents(r.detailProfit)) > 1;
      g.positiveToNegative += Number(r.detailProfit) >= 0 && Number(r.snapshotProfit) < 0;
      g.negativeSnapshot += Number(r.snapshotProfit) < 0;
    }
    g.missingItemProfit += Number(r.missingItemProfit) > 0 || !r.items;
    g.salesMismatch += Math.abs(cents(r.sales) - cents(r.itemSales)) > 1;
    g.zeroSales += Number(r.sales) === 0; g.negativeSales += Number(r.sales) < 0; g.negativeDetail += Number(r.detailProfit) < 0;
    map.set(key, g);
  }
  return [...map.values()].map(g => ({ ...g, sales: g.sales / 100, detailProfit: g.detailProfit / 100,
    snapshotProfit: g.snapshotProfit / 100, difference: g.difference / 100 })).sort((a, b) => a.key.localeCompare(b.key));
}
async function run() {
  fs.mkdirSync(DIR, { recursive: true });
  const d = await mysql.createConnection({ host: config.host, port: config.port, user: config.username, password: config.password,
    database: config.database, charset: 'utf8mb4', decimalNumbers: true, dateStrings: true });
  try {
    await d.query("SET time_zone = '+08:00'"); await d.query('SET TRANSACTION READ ONLY');
    await d.query('START TRANSACTION WITH CONSISTENT SNAPSHOT');
    const q = async sql => (await d.query(sql))[0];
    const rows = await q(`SELECT o.ORDER_ID id,o.ORDER_NO no,o.STORE_ID storeId,s.NAME store,o.ORDER_STATUS status,
      o.IS_DELETED deleted,o.CREATE_TIME created,o.ARCHIVE_TIME archived,o.CUSTOMER_SOURCE source,o.TOTAL_AMOUNT sales,
      (o.SUBMIT_TIME IS NULL) noSubmit,(TIME(o.CREATE_TIME)='12:00:00') noon,(COALESCE(o.REMARK,'') LIKE '%导入%') importRemark,
      o.DISCOUNT_AMOUNT discount,o.NATIONAL_SUBSIDY subsidy,o.EDUCATION_SUBSIDY edu,
      i.items,i.itemSales,i.detailProfit,i.missingItemProfit,i.cost,i.quantity,
      gp.GROSS_PROFIT_AMOUNT snapshotProfit,gp.PRODUCT_PRICING_AMOUNT pricing,gp.PRODUCT_PRICING_DETAILS pricingDetails,
      gp.FORMULA_VERSION version,gp.SNAPSHOT_STATUS snapshotStatus,gp.CALCULATED_BY calculatedBy,gp.CALCULATED_AT calculated
      FROM T_ORDER o LEFT JOIN T_STORE s ON s.STORE_ID=o.STORE_ID
      LEFT JOIN (SELECT ORDER_ID,COUNT(*) items,SUM(SUBTOTAL) itemSales,SUM(SALES_GROSS_PROFIT) detailProfit,
        SUM(SALES_GROSS_PROFIT IS NULL) missingItemProfit,SUM(SALES_SETTLEMENT_COST*QUANTITY) cost,SUM(QUANTITY) quantity
        FROM T_ORDER_ITEM GROUP BY ORDER_ID) i ON i.ORDER_ID=o.ORDER_ID
      LEFT JOIN T_ORDER_GROSS_PROFIT gp ON gp.ORDER_ID=o.ORDER_ID WHERE ${scope}`);
    for (const r of rows) {
      r.kind = /^HIS/.test(r.no) ? 'HIS历史导入' : /^RET202608/.test(r.no) ? '8月RET批次（来源待核）' : /^ORD/.test(r.no) ? 'ORD业务订单' : '其他来源';
      r.delta = r.snapshotProfit == null ? null : round(r.snapshotProfit - r.detailProfit);
    }
    const valid = rows.filter(r => !r.deleted && ['已归档', 'completed', 'archived', 'returned', '已退单', 'return_pending'].includes(r.status)
      && !String(r.source || '').trim().startsWith('艾诺互调'));
    const imports = valid.filter(r => r.kind === 'HIS历史导入');
    const august = valid.filter(r => r.kind === '8月RET批次（来源待核）');
    const live = valid.filter(r => r.kind === 'ORD业务订单');
    const dependencies = {};
    for (const [key, table, field] of [['returns', 'T_SALES_RETURN_REQUEST', 'ORDER_ID'],
      ['returnLedger', 'T_SALES_RETURN_GROSS_PROFIT', 'ORDER_ID'], ['adjustments', 'T_PERFORMANCE_PROFIT_ADJUSTMENT', 'ORDER_ID'],
      ['productSettlements', 'T_PRODUCT_SETTLEMENT_ORDER', 'SOURCE_ORDER_ID']]) {
      dependencies[key] = await q(`SELECT LEFT(o.ORDER_NO,3) prefix,COUNT(*) records FROM ${table} t JOIN T_ORDER o ON o.ORDER_ID=t.${field}
        WHERE ${scope} GROUP BY 1`);
    }
    const closedPeriods = await q("SELECT MONTH_KEY monthKey,COUNT(*) records FROM T_FINANCIAL_PROFIT_PERIOD WHERE MONTH_KEY >= '2026-01' AND MONTH_KEY < '2026-10' GROUP BY 1");
    const importedReturn = await q(`SELECT o.ORDER_NO orderNo,o.ORDER_STATUS orderStatus,o.ARCHIVE_TIME archiveTime,
      r.RETURN_NO returnNo,r.STATUS returnStatus,l.RETURNED_SALES_AMOUNT salesReversal,l.GROSS_PROFIT_AMOUNT profitReversal,l.CREATE_TIME postedAt
      FROM T_SALES_RETURN_REQUEST r JOIN T_ORDER o ON o.ORDER_ID=r.ORDER_ID
      LEFT JOIN T_SALES_RETURN_GROSS_PROFIT l ON l.RETURN_ID=r.RETURN_ID WHERE ${scope} AND o.ORDER_NO LIKE 'HIS%'`);
    const sampleNos = [...imports.filter(r => r.delta != null).sort((a, b) => a.delta - b.delta).slice(0, 3).map(r => r.no),
      ...imports.filter(r => Number(r.sales) === 0 && Number(r.detailProfit) !== 0).slice(0, 2).map(r => r.no)];
    const [samples] = sampleNos.length ? await d.query(`SELECT o.ORDER_NO,oi.ITEM_ID,oi.PRODUCT_NAME,oi.PN_CODE,oi.QUANTITY,
      oi.SUBTOTAL,oi.SALES_SETTLEMENT_COST,oi.SALES_GROSS_PROFIT FROM T_ORDER_ITEM oi JOIN T_ORDER o ON o.ORDER_ID=oi.ORDER_ID
      WHERE o.ORDER_NO IN (?)`, [sampleNos]) : [[]];
    await d.rollback();
    const result = { readAt: new Date().toISOString(), dateScope: '订单创建日2026-01-01至2026-09-30（北京时间），含期间内已归档及退货状态原单；非期间净毛利',
      allStatusCounts: group(rows, r => `${r.kind}|${r.status}|deleted=${r.deleted}`), totals: group(valid, r => r.kind),
      months: group(valid, r => `${r.created.slice(0, 7)}|${r.kind}`),
      importMonths: group(imports, r => r.created.slice(0, 7)), ordMonths: group(live, r => r.created.slice(0, 7)),
      augustRetail: group(august, () => '8月RET批次（来源待核）'),
      provenance: [...new Set(valid.map(r => r.kind))].map(kind => { const subset = valid.filter(r => r.kind === kind);
        return { kind, records: subset.length, noon: subset.filter(r => r.noon).length,
          importRemark: subset.filter(r => r.importRemark).length, noSubmit: subset.filter(r => r.noSubmit).length }; }),
      importStores: group(imports, r => `${r.storeId}|${r.store}`),
      importStoreMonths: group(imports, r => `${r.created.slice(0, 7)}|${r.storeId}|${r.store}`),
      importVersions: group(imports, r => r.version || '无快照'),
      importCalculationActors: group(imports, r => r.calculatedBy || '未知'),
      importCalculationDates: group(imports, r => r.calculated ? String(r.calculated).slice(0, 10) : '未知'),
      importSources: group(imports, r => {
        const lines = typeof r.pricingDetails === 'string' ? JSON.parse(r.pricingDetails) : (r.pricingDetails || []);
        return [...new Set(lines.map(l => l.source || '未知'))].sort().join('|') || '无明细';
      }), dependencies, closedPeriods, importedReturn, samples,
      augustSamples: august.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta)).slice(0, 3).map(({ pricingDetails, ...r }) => r),
      worstImportDifferences: imports.filter(r => r.delta != null).sort((a, b) => a.delta - b.delta).slice(0, 8).map(({ pricingDetails, ...r }) => r) };
    fs.writeFileSync(path.join(DIR, 'audit.json'), JSON.stringify(result, null, 2));
    fs.writeFileSync(path.join(DIR, 'order-facts.json'), JSON.stringify(rows));
    csv('2026年1-9月全部原单按月核对.csv', result.months.map(g => ({ 月份及来源: g.key, 记录数: g.records, 销售额: g.sales,
      明细保存毛利: g.detailProfit, 报表快照毛利: g.snapshotProfit, 快照减明细差额: g.difference,
      差异记录数: g.differentRecords, 缺快照: g.missingSnapshot })));
    csv('2026年1-9月导入数据按月核对.csv', result.importMonths.map(g => ({ 月份: g.key, 记录数: g.records, 销售额: g.sales,
      明细保存毛利: g.detailProfit, 报表快照毛利: g.snapshotProfit, 快照减明细差额: g.difference,
      差异记录数: g.differentRecords, 原毛利非负快照为负: g.positiveToNegative, 缺快照: g.missingSnapshot })));
    csv('2026年1-9月导入数据按店核对.csv', result.importStores.map(g => ({ 门店: g.key, 记录数: g.records, 销售额: g.sales,
      明细保存毛利: g.detailProfit, 报表快照毛利: g.snapshotProfit, 快照减明细差额: g.difference, 差异记录数: g.differentRecords })));
    csv('2026年1-9月导入数据差异明细.csv', imports.filter(r => r.delta != null && Math.abs(cents(r.delta)) > 1).map(r => ({
      订单号: r.no, 日期: r.created, 门店: r.store, 销售额: r.sales, 明细保存毛利: r.detailProfit,
      报表快照毛利: r.snapshotProfit, 差额: r.delta, 公式版本: r.version, 计算程序: r.calculatedBy, 计算时间: r.calculated })));
    console.log(JSON.stringify({ ...result, allStatusCounts: undefined, importStoreMonths: undefined,
      importCalculationDates: result.importCalculationDates.map(x => ({ date: x.key, records: x.records })),
      worstImportDifferences: result.worstImportDifferences.slice(0, 3) }, null, 2));
  } finally { await d.end(); }
}
if (require.main === module) run().catch(e => { console.error(e.stack); process.exitCode = 1; });
module.exports = { group };
