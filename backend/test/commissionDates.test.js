const {test}=require('node:test'),a=require('node:assert/strict');
const dates=require('../src/modules/report/commissionDates');
const {RealtimeSqlDashboardDataSource}=require('../src/modules/report/dashboardDataSource');
const {buildRanges,buildEmployeePerformance}=require('../src/modules/report/dashboardService');
test('archival date is authoritative; missing archive is unknown, not creation fallback',()=>{
 a.equal(dates.saleTime({order_id:'NEW',create_time:'2026-10-30',archive_time:'2026-11-02'}),'2026-11-02');
 a.equal(dates.saleTime({order_id:'NEW',create_time:'2026-10-30'}),undefined);
 a.equal(dates.saleTime({order_id:'BACKDATED-NEW',create_time:'2026-09-20',archive_time:'2026-10-03'}),'2026-10-03');
});
test('opening exception is a fixed 28-order list; UTC timestamps use China month boundaries',()=>{
 a.equal(dates.opening.orders.length,28);
 for(const order of dates.opening.orders){
  const r={order_id:order.orderId,create_time:new Date(order.createdAt),archive_time:new Date(order.archivedAt)};
  a.equal(dates.saleTime(r),r.create_time);
  a.equal(dates.saleTime({...r,archive_time:'2026-10-31T16:00:00Z'}),'2026-10-31T16:00:00Z');
  a.ok(dates.saleSql().includes(order.orderId));
  a.equal(dates.saleTime({...r,archive_time:new Date('2026-10-31T16:00:00Z')}).toISOString(),'2026-10-31T16:00:00.000Z');
 }
 a.throws(()=>dates.saleSql('o;DROP TABLE t'));
 a.equal(dates.adjustmentTime({create_time:'2026-10-01',update_time:'2026-12-01',admin_review_time:'2026-11-02'}),'2026-11-02');
 a.equal(dates.adjustmentTime({create_time:'2026-10-01'}),null);
});
test('employee source uses archive dates, independent approval events and ledger return dates',async()=>{
 const seen=[],source=new RealtimeSqlDashboardDataSource();source.query=async(sql,p)=>{seen.push({sql,p});return []};
 const filters={storeIds:['S'],archiveScope:'archived'},range=buildRanges({startDate:'2026-11-01',endDate:'2026-11-30'}).current;
 await source.getEmployeeOrderRows(filters,range);await source.getApprovedAdjustments(filters,range);
 const sale=seen.find(x=>x.sql.includes('AS base_gross_profit')&&x.sql.includes('FROM T_ORDER o'));
 a.match(sale.sql,/ELSE o.ARCHIVE_TIME END/);
 const ret=seen.find(x=>x.sql.includes('FROM T_SALES_RETURN_GROSS_PROFIT'));
 a.match(ret.sql,/rgp.CREATE_TIME >= :startAt/);a.doesNotMatch(ret.sql,/ELSE o.ARCHIVE_TIME END/);
 const approvals=seen.filter(x=>x.sql.includes('FROM T_PERFORMANCE_PROFIT_ADJUSTMENT'));
 a.equal(approvals.length,2);
 for(const q of approvals){a.match(q.sql,/ELSE pa.ADMIN_REVIEW_TIME END\) >= :startAt/);a.doesNotMatch(q.sql,/o.ORDER_STATUS IN/);a.doesNotMatch(q.sql,/ADJUSTMENT_NO (?:NOT )?LIKE/)}
});
test('十月3笔销售和62笔纠错、十一月1笔销售和4笔纠错分别按冻结时间归属',()=>{
 const {sales,adjustments}=dates.periodExceptions;
 a.equal(sales.filter(x=>!x.batch).length,3);
 a.equal(adjustments.filter(x=>!x.batch).length,62);
 a.deepEqual(sales.filter(x=>x.batch).map(x=>x.orderNo),['ORD202612011040232789']);
 a.equal(adjustments.filter(x=>x.batch).length,4);
 a.equal(new Set(sales.map(x=>x.orderId)).size,4);
 a.equal(new Set(adjustments.map(x=>x.adjustmentId)).size,66);
 const local=value=>new Date(new Date(value).getTime()+28800000).toISOString().slice(0,19).replace('T',' ');
 for(const row of dates.periodExceptions.sales){
  if(row.batch) a.equal(row.batch,'NOVEMBER-SALE-PERIOD-20261202');
  a.equal(local(row.postingTime).slice(0,7),row.batch?'2026-11':'2026-10');
  const order={order_id:row.orderId,create_time:'2026-10-31',archive_time:row.originalArchiveTime};
  a.equal(dates.saleTime(order).toISOString(),row.postingTime);
  a.ok(dates.saleSql('o').includes(`WHEN '${row.orderId}' THEN CAST('${local(row.postingTime)}' AS DATETIME)`));
 }
 for(const row of dates.periodExceptions.adjustments){
  const approval={adjustment_id:row.adjustmentId,admin_review_time:row.originalApprovalTime};
  a.equal(dates.adjustmentTime(approval).toISOString(),row.postingTime);
  if(row.batch) a.equal(row.batch,'NOVEMBER-CORRECTION-PERIOD-20261202');
  a.equal(local(dates.adjustmentTime(approval)).slice(0,7),row.batch?'2026-11':'2026-10');
  a.ok(dates.adjustmentSql('pa').includes(`WHEN '${row.adjustmentId}' THEN CAST('${local(row.postingTime)}' AS DATETIME)`));
 }
 a.equal(dates.adjustmentTime({adjustment_id:'UNLISTED',admin_review_time:'2026-11-12'}),'2026-11-12');
 a.equal(dates.saleTime({order_id:'UNLISTED',create_time:'2026-10-31',archive_time:'2026-11-01'}),'2026-11-01');
 a.throws(()=>dates.adjustmentSql('pa;DELETE FROM t'));
});
for(const [allocation,expected] of [[{profitAmount:100},0],[{ratio:10},-20]]) test(
 '独立纠错保留固定分利、比例分利按比例调整，不重复计基础毛利和单量 '+JSON.stringify(allocation),()=>{
 const order={order_id:'return-adjustment:A',source_order_id:'OLD',order_no:'ADJ',create_staff_id:1,create_user:'主销',
  auxiliary_sales_list:JSON.stringify([{staffId:2,name:'辅助',...allocation}]),entry_type:'return_adjustment',base_gross_profit:0,allocation_gross_profit:1000,sales_amount:0};
 const r=buildEmployeePerformance([order],[{orderId:order.order_id,signedAmount:-200}],null,true,{allDetails:true});
 a.equal(r.ranking.reduce((s,x)=>s+x.grossProfit,0),-200);a.ok(r.ranking.every(x=>x.baseGrossProfit===0&&x.participatedOrderCount===0));
 a.equal(r.ranking.find(x=>String(x.staffId)==='2').grossProfit,expected);
 a.equal(r.ranking.find(x=>String(x.staffId)==='1').grossProfit,-200-expected);
});
test('new price correction reallocates sides once without adding company profit',()=>{
 const P=require('../src/modules/report/companyProfitDetails');
 const [event]=P.buildEvents({managementAdjustments:[{eventKey:'A',storeId:'S',amount:200,productAmount:-200,businessDate:'2026-11-02'}]});
 a.equal(event.salesGrossProfit,200);a.equal(event.productGrossProfit,-200);a.equal(event.companyGrossProfit,0);
});
