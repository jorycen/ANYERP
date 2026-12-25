// September investigation only: never invoke pricing refresh or update any record.
const fs = require('fs'), path = require('path'), mysql = require('mysql2/promise');
const config = require('../src/config').database;
const dates = require('../src/modules/report/commissionDates');
const DIR = path.resolve(__dirname, '../backup/september-profit-audit-2026');
const cents = value => Math.round(Number(value || 0) * 100);
const money = value => value / 100;
const array = value => typeof value === 'string' ? JSON.parse(value || '[]') : (value || []);
const statuses = "('已归档','completed','archived','returned','已退单','return_pending')";
const SCOPE = `o.CREATE_TIME >= '2026-09-01' AND o.CREATE_TIME < '2026-10-01' AND o.IS_DELETED=0
  AND o.ORDER_STATUS IN ${statuses} AND COALESCE(TRIM(o.CUSTOMER_SOURCE),'') NOT LIKE '艾诺互调%'`;
const csv = (name, records) => {
  if (!records.length) return;
  const keys = Object.keys(records[0]);
  fs.writeFileSync(path.join(DIR, name), '\ufeff' + [keys, ...records.map(r => keys.map(k => r[k]))]
    .map(r => r.map(v => '"' + String(v ?? '').replace(/"/g, '""') + '"').join(',')).join('\r\n'));
};

(async () => {
  fs.mkdirSync(DIR, { recursive: true });
  const d = await mysql.createConnection({ host: config.host, port: config.port, user: config.username,
    password: config.password, database: config.database, charset: 'utf8mb4', dateStrings: true, decimalNumbers: true });
  try {
    await d.query("SET time_zone = '+08:00'"); await d.query('SET TRANSACTION READ ONLY');
    await d.query('START TRANSACTION WITH CONSISTENT SNAPSHOT');
    const q = async sql => (await d.query(sql))[0];
    const rows = await q(`SELECT o.ORDER_ID id,o.ORDER_NO no,o.STORE_ID storeId,s.NAME store,o.ORDER_STATUS status,
      o.CREATE_TIME created,o.ARCHIVE_TIME archived,${dates.saleSql()} postingTime,o.TOTAL_AMOUNT sales,o.DISCOUNT_AMOUNT discount,
      i.items,i.itemSales,i.detailProfit,i.cost,g.FORMULA_VERSION version,g.SNAPSHOT_STATUS snapshotStatus,
      g.RECEIVABLE_AMOUNT revenue,g.PRODUCT_PRICING_AMOUNT pricing,g.PAYMENT_FEE_AMOUNT fee,g.VAT_AMOUNT vat,
      g.SUPPLEMENT_AMOUNT supplement,g.FREIGHT_COST_AMOUNT freight,g.GROSS_PROFIT_AMOUNT snapshotProfit,
      g.PRODUCT_PRICING_DETAILS pricingDetails,g.PAYMENT_FEE_DETAILS paymentDetails,g.SUPPLEMENT_DETAILS supplementDetails,
      g.CALCULATED_BY actor,g.CALCULATED_AT calculated
      FROM T_ORDER o LEFT JOIN T_STORE s ON s.STORE_ID=o.STORE_ID
      LEFT JOIN (SELECT ORDER_ID,COUNT(*) items,SUM(SUBTOTAL) itemSales,SUM(SALES_GROSS_PROFIT) detailProfit,
        SUM(SALES_SETTLEMENT_COST*QUANTITY) cost FROM T_ORDER_ITEM GROUP BY ORDER_ID) i ON i.ORDER_ID=o.ORDER_ID
      LEFT JOIN T_ORDER_GROSS_PROFIT g ON g.ORDER_ID=o.ORDER_ID WHERE ${SCOPE}`);
    const relations = {};
    for (const [key, table, field, period] of [
      ['returnRequests', 'T_SALES_RETURN_REQUEST', 'ORDER_ID', null],
      ['returnLedger', 'T_SALES_RETURN_GROSS_PROFIT', 'ORDER_ID', 'CREATE_TIME'],
      ['adjustments', 'T_PERFORMANCE_PROFIT_ADJUSTMENT', 'ORDER_ID', 'ADMIN_REVIEW_TIME'],
      ['productSettlements', 'T_PRODUCT_SETTLEMENT_ORDER', 'SOURCE_ORDER_ID', 'BUSINESS_DATE']
    ]) relations[key] = await q(`SELECT ${period ? `DATE_FORMAT(t.${period},'%Y-%m')` : "'全部'"} period,COUNT(*) records
      FROM ${table} t JOIN T_ORDER o ON o.ORDER_ID=t.${field} WHERE ${SCOPE} GROUP BY 1`);
    const missingDateEvidence = await q(`SELECT o.ORDER_NO orderNo,o.SUBMIT_TIME submittedAt,o.APPROVE_TIME approvedAt,
      (SELECT COUNT(*) FROM T_BUSINESS_ACTION_LOG l WHERE l.BUSINESS_TYPE='sales_order' AND l.BUSINESS_ID=o.ORDER_ID) actionLogs
      FROM T_ORDER o WHERE ${SCOPE} AND ${dates.saleSql()} IS NULL`);
    const missingDateLogActions = await q(`SELECT l.ACTION action,COUNT(*) records,MIN(l.CREATE_TIME) firstTime,MAX(l.CREATE_TIME) lastTime
      FROM T_BUSINESS_ACTION_LOG l JOIN T_ORDER o ON l.BUSINESS_TYPE='sales_order' AND l.BUSINESS_ID=o.ORDER_ID
      WHERE ${SCOPE} AND ${dates.saleSql()} IS NULL GROUP BY l.ACTION`);
    const archiveCandidates = await q(`SELECT o.ORDER_NO orderNo,o.ARCHIVE_TIME originalArchiveTime,o.APPROVE_TIME approvedAt,
      COUNT(l.LOG_ID) archiveLogCount,MIN(l.CREATE_TIME) firstArchiveLogAt,MAX(l.CREATE_TIME) lastArchiveLogAt,
      GROUP_CONCAT(DISTINCT l.ACTION ORDER BY l.ACTION) archiveActions
      FROM T_ORDER o LEFT JOIN T_BUSINESS_ACTION_LOG l ON l.BUSINESS_TYPE='sales_order' AND l.BUSINESS_ID=o.ORDER_ID
        AND l.ACTION IN ('archived','approved_and_archived')
      WHERE ${SCOPE} AND ${dates.saleSql()} IS NULL GROUP BY o.ORDER_ID ORDER BY o.ORDER_NO`);
    await d.rollback();
    const total = key => money(rows.reduce((sum, r) => sum + cents(r[key]), 0));
    const mismatches = rows.filter(r => cents(r.sales) !== cents(r.itemSales));
    const unposted = rows.filter(r => r.postingTime == null);
    const componentMismatches = rows.filter(r => r.pricing != null && array(r.pricingDetails).reduce((sum, l) => sum + cents(l.pricingAmount), 0) !== cents(r.pricing));
    const negativeResidual = rows.filter(r => cents(r.revenue) - cents(r.pricing) - cents(r.fee) - cents(r.vat) + cents(r.supplement) - cents(r.freight) - cents(r.snapshotProfit) < -1);
    const group = (getKey, selected = rows) => {
      const m = new Map();
      for (const r of selected) { const key = getKey(r), v = m.get(key) || { key, records: 0, salesCents: 0, detailCents: 0, snapshotCents: 0 };
        v.records++; v.salesCents += cents(r.sales); v.detailCents += cents(r.detailProfit); v.snapshotCents += cents(r.snapshotProfit); m.set(key, v); }
      return [...m.values()].sort((a,b)=>a.key.localeCompare(b.key));
    };
    const clean = r => ({ 订单号: r.no, 门店: r.store, 状态: r.status, 创建日: r.created, 原归档日: r.archived,
      现有经营入账日: r.postingTime, 订单销售额: r.sales, 明细销售小计: r.itemSales, 明细保存毛利: r.detailProfit,
      快照毛利: r.snapshotProfit, 差额: money(cents(r.snapshotProfit)-cents(r.detailProfit)), 快照版本: r.version,
      快照成本: r.pricing, 原明细结算成本: r.cost,
      计算来源: ['formula_migration','manual_option_pricing_refresh','restore_historical_cost_keep_invoice','final_snapshot_formula_migration','supplier_uplift_recalc_202610'].includes(r.actor) ? r.actor : '业务操作',
      计算时间: r.calculated });
    const result = { readAt: new Date().toISOString(), mode: 'read_only', dateScope: '9月创建且当前有效的原单基础金额；不是9月期间净经营毛利',
      records: rows.length, sales: total('sales'), detailProfit: total('detailProfit'), snapshotProfit: total('snapshotProfit'),
      difference: money(cents(total('snapshotProfit'))-cents(total('detailProfit'))),
      differentRecords: rows.filter(r=>Math.abs(cents(r.snapshotProfit)-cents(r.detailProfit))>1).length,
      statusGroups: group(r=>r.status), versionGroups: group(r=>r.version || '无快照'),
      actorGroups: group(r=>['formula_migration','manual_option_pricing_refresh','restore_historical_cost_keep_invoice','final_snapshot_formula_migration','supplier_uplift_recalc_202610'].includes(r.actor)?r.actor:'业务操作'),
      postingMonthGroups: group(r=>r.postingTime ? String(r.postingTime).slice(0,7) : '入账日缺失'),
      storeGroups: group(r=>`${r.storeId}|${r.store}`),
      headerItemMismatch: { count: mismatches.length, sales: money(mismatches.reduce((s,r)=>s+cents(r.sales),0)),
        itemSales: money(mismatches.reduce((s,r)=>s+cents(r.itemSales),0)), allItemSalesZero: mismatches.every(r=>cents(r.itemSales)===0),
        detailProfit: money(mismatches.reduce((s,r)=>s+cents(r.detailProfit),0)), snapshotProfit: money(mismatches.reduce((s,r)=>s+cents(r.snapshotProfit),0)) },
      missingPostingDate: unposted.length, pricingComponentMismatch: componentMismatches.length,
      snapshotAboveSavedCoreFormula: negativeResidual.length, relations,
      missingDateEvidence, missingDateLogActions, archiveCandidates,
      largeDifferences: [...rows].sort((a,b)=>Math.abs(cents(b.snapshotProfit)-cents(b.detailProfit))-Math.abs(cents(a.snapshotProfit)-cents(a.detailProfit))).slice(0,8).map(clean) };
    csv('9月订单与明细销售额异常.csv', mismatches.map(clean));
    csv('9月原销售入账日缺失.csv', unposted.map(clean));
    csv('9月原入账日期取证候选清单.csv', archiveCandidates.map(r=>({订单号:r.orderNo,现存归档日:r.originalArchiveTime,
      原审批时间:r.approvedAt,归档日志条数:r.archiveLogCount,最早归档日志时间:r.firstArchiveLogAt,
      最后归档日志时间:r.lastArchiveLogAt,日志类型:r.archiveActions,处理状态:'只读取证，未回填'})));
    csv('9月原单毛利对照.csv', rows.map(clean));
    fs.writeFileSync(path.join(DIR, 'audit.json'), JSON.stringify(result, null, 2));
    fs.writeFileSync(path.join(DIR, 'order-facts.json'), JSON.stringify(rows));
    console.log(JSON.stringify({ ...result, statusGroups: undefined, versionGroups: undefined, actorGroups: undefined,
      storeGroups: undefined, largeDifferences: result.largeDifferences.slice(0,3) }, null, 2));
  } finally { await d.end(); }
})().catch(e => { console.error(e.stack); process.exitCode = 1; });
