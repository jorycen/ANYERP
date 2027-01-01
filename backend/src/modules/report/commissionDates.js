const opening = require('./commissionOpeningExceptions.json');
const historicalImportProfit = require('../sales/historicalImportProfit');
const periodExceptions = require('./commissionPeriodExceptions.json');
const exceptions = new Map(opening.orders.map(row => [String(row.orderId), row]));
const salesPeriods=new Map(periodExceptions.sales.map(row=>[String(row.orderId),row.postingTime]));
const adjustmentPeriods=new Map(periodExceptions.adjustments.map(row=>[String(row.adjustmentId),row.postingTime]));
const day = value => value instanceof Date || /(?:Z|[+-]\d{2}:\d{2})$/i.test(String(value||''))
  ? new Date(new Date(value).getTime()+28800000).toISOString().slice(0,10) : String(value||'').slice(0,10);
function saleTime(order) {
  const id=String(order.order_id??order.orderId),created=order.create_time??order.createdAt,archived=order.archive_time??order.archivedAt;
  if(salesPeriods.has(id))return new Date(salesPeriods.get(id));
  if (archived == null && historicalImportProfit.isProtected(order.grossProfitSnapshot || order.gross_profit_snapshot)) return created;
  return exceptions.has(id)&&day(created).startsWith('2026-09')&&day(archived).startsWith('2026-10') ? created : archived;
}
function identifier(alias){if(!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(alias))throw Error('Invalid SQL alias');return alias;}
function fixedPeriodsSql(field,periods,fallback){
 if(!periods.size)return fallback;
 const cases=[...periods].map(([id,time])=>{
  if(!/^[a-f0-9]{32}$/.test(id)||!Number.isFinite(new Date(time).getTime()))throw Error('Invalid fixed period record');
  const local=new Date(new Date(time).getTime()+28800000).toISOString().slice(0,19).replace('T',' ');
  return `WHEN '${id}' THEN CAST('${local}' AS DATETIME)`;
 }).join(' ');
 return `(CASE ${field} ${cases} ELSE ${fallback} END)`;
}
function saleSql(alias='o') {
  identifier(alias);
  const ids=[...exceptions.keys()].map(id=>{if(!/^[a-f0-9]{32}$/.test(id))throw Error('Invalid opening order ID');return `'${id}'`}).join(',')||"'__NONE__'";
  // A confirmed imported sale keeps its original import date when a returned
  // import has no ARCHIVE_TIME. Never fabricate or rewrite the source date.
  const original=`(CASE WHEN ${alias}.ORDER_ID IN (${ids}) AND ${alias}.CREATE_TIME >= '2026-09-01' AND ${alias}.CREATE_TIME < '2026-10-01' AND ${alias}.ARCHIVE_TIME >= '2026-10-01' AND ${alias}.ARCHIVE_TIME < '2026-11-01' THEN ${alias}.CREATE_TIME ELSE ${alias}.ARCHIVE_TIME END)`;
  const importFallback=`(CASE WHEN ${alias}.ARCHIVE_TIME IS NULL AND EXISTS (SELECT 1 FROM T_ORDER_GROSS_PROFIT hist_confirmed WHERE hist_confirmed.ORDER_ID=${alias}.ORDER_ID AND hist_confirmed.FORMULA_VERSION='${historicalImportProfit.VERSION}') THEN ${alias}.CREATE_TIME END)`;
  return fixedPeriodsSql(`${alias}.ORDER_ID`,salesPeriods,`COALESCE(${original}, ${importFallback})`);
}
const adjustmentSql=(alias='pa')=>fixedPeriodsSql(`${identifier(alias)}.ADJUSTMENT_ID`,adjustmentPeriods,`${alias}.ADMIN_REVIEW_TIME`);
const adjustmentTime=row=>{
 const id=String(row.adjustment_id??row.ADJUSTMENT_ID);
 return adjustmentPeriods.has(id)?new Date(adjustmentPeriods.get(id)):row.admin_review_time??row.ADMIN_REVIEW_TIME??null;
};
// Only the two reviewed full returns have matching final profit and settlement timestamps.
// Do not infer an archive date from creation time or change payroll periods.
function financialSaleSql() {
  return `COALESCE(${saleSql('o')}, CASE WHEN o.ARCHIVE_TIME IS NULL AND o.ORDER_STATUS='returned'
    AND o.ORDER_NO IN ('ORD202609131424550009','ORD202609141027007635')
    THEN (SELECT MAX(h.BUSINESS_DATE) FROM T_PRODUCT_SETTLEMENT_ORDER h
      JOIN T_ORDER_GROSS_PROFIT f ON f.ORDER_ID=h.SOURCE_ORDER_ID AND f.SNAPSHOT_STATUS='final'
        AND f.CREATE_TIME=h.BUSINESS_DATE
      JOIN T_PRODUCT_SETTLEMENT_ADJUSTMENT a ON a.SOURCE_ORDER_ID=h.SOURCE_ORDER_ID
        AND a.STORE_ID=h.STORE_ID AND a.BUSINESS_DATE>=h.BUSINESS_DATE
      JOIN T_SALES_RETURN_REQUEST r ON r.RETURN_ID=a.SOURCE_RETURN_ID AND r.ORDER_ID=o.ORDER_ID AND r.STATUS='completed'
      WHERE h.SOURCE_ORDER_ID=o.ORDER_ID AND h.STORE_ID=o.STORE_ID AND h.SOURCE_ORDER_NO=o.ORDER_NO
      HAVING COUNT(*)=1) END)`;
}
module.exports={financialSaleSql,saleTime,saleSql,adjustmentSql,adjustmentTime,opening,periodExceptions};
