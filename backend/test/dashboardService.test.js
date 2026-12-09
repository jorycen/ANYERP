const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeParticipants, ARCHIVED_STATUSES, GROSS_PROFIT_FORMULA_VERSION, _test: dashboardDataSourceTest } = require('../src/modules/report/dashboardDataSource');
const {
  DashboardService,
  buildRanges,
  comparisonRate,
  buildEmployeePerformance,
  canViewProfit
} = require('../src/modules/report/dashboardService');

test('经营看板区域筛选兼容MySQL DISTINCT严格排序规则', async () => {
  let regionSql = '';
  const dataSource = {
    query: async sql => {
      if (sql.includes('SELECT s.STORE_ID AS storeId')) return [{ storeId: 'STORE_1' }];
      if (sql.includes('SELECT DISTINCT r.REGION_ID')) regionSql = sql;
      return [];
    },
    getFilters: async () => ({ stores: [], employees: [], productLines: [] })
  };

  await new DashboardService(dataSource).buildFilters({ roles: ['boss'], accessibleStoreIds: ['*'] });
  assert.match(regionSql, /r\.SORT_ORDER AS sortOrder/);
  assert.match(regionSql, /ORDER BY sortOrder ASC, regionId ASC/);
});

test('经营看板默认日期使用中国时区本周并生成等长环比周期', () => {
  const ranges = buildRanges({}, new Date('2026-07-05T03:00:00.000Z'));
  assert.equal(ranges.current.startDate, '2026-06-29');
  assert.equal(ranges.current.endDate, '2026-07-05');
  assert.equal(ranges.previous.startDate, '2026-06-22');
  assert.equal(ranges.previous.endDate, '2026-06-28');
  assert.equal(ranges.yoy.startDate, '2025-06-29');
  assert.equal(ranges.yoy.endDate, '2025-07-05');
  assert.equal(ranges.current.startAt, '2026-06-29 00:00:00.000');
  assert.equal(ranges.current.endAt, '2026-07-05 23:59:59.999');
});

test('经营看板正向统计排除整单退货原订单并使用当前毛利公式', () => {
  assert.deepEqual(ARCHIVED_STATUSES, ['已归档', 'completed', 'archived']);
  assert.equal(ARCHIVED_STATUSES.includes('returned'), false);
  assert.equal(GROSS_PROFIT_FORMULA_VERSION, require('../src/modules/sales/grossProfit').FORMULA_VERSION);
});

test('经营看板全部范围包含未归档订单且排除已作废订单', () => {
  const allScope = dashboardDataSourceTest.buildSalesWhere({ storeIds: ['STORE-1'], archiveScope: 'all' }, {
    startAt: '2026-09-01 00:00:00', endAt: '2026-09-01 23:59:59'
  });
  assert.match(allScope.sql, /ORDER_STATUS IS NULL OR o\.ORDER_STATUS NOT IN/);
  assert.deepEqual(allScope.replacements.voidedStatuses, ['已作废', 'voided', 'cancelled', 'canceled']);
  assert.equal(Object.hasOwn(allScope.replacements, 'archivedStatuses'), false);
});

test('经营看板销售额以订单实收总额为准，并按明细比例分摊订单级差额', () => {
  const sql = dashboardDataSourceTest.orderItemSalesAmountSql();
  assert.match(sql, /o\.TOTAL_AMOUNT/);
  assert.match(sql, /oi\.SUBTOTAL/);
  assert.match(sql, /oit\.ITEM_SUBTOTAL/);
});

test('退单负向毛利只记到对应个人，普通调整仍按参与人均分', () => {
  const result = buildEmployeePerformance([{
    order_id: 'ORDER_RETURN_1',
    order_no: 'SO-RETURN-1',
    create_time: '2026-08-13T02:00:00.000Z',
    store_name: '测试门店',
    create_staff_id: 1,
    create_user: '主销售',
    auxiliary_sales_list: [{ staffId: 2, selected: '辅助销售' }],
    sales_amount: 1000,
    base_gross_profit: 200
  }], [{
    orderId: 'ORDER_RETURN_1',
    participantKey: 'id:1',
    signedAmount: -50,
    reason: '销售退单 RET001 完成，冲减原订单毛利',
    adjustmentType: 'return',
    adjustmentNo: 'RET001'
  }], '', true);

  const primary = result.ranking.find(row => row.staffId === '1');
  const auxiliary = result.ranking.find(row => row.staffId === '2');
  assert.equal(primary.grossProfit, 50);
  assert.equal(primary.approvedAdjustment, -50);
  assert.equal(auxiliary.grossProfit, 100);
  assert.equal(auxiliary.approvedAdjustment, 0);
  assert.equal(result.details.find(row => row.staffId === '1').reasons[0].adjustmentType, 'return');
});

test('同比和环比在基数为零时返回 null', () => {
  assert.equal(comparisonRate(100, 0), null);
  assert.equal(comparisonRate(120, 100), 20);
  assert.equal(comparisonRate(80, 100), -20);
});

test('归档后多次调整毛利，辅助销售固定分利仍为原金额', () => {
  const sale = {
    order_id: 'ORDER_FIXED_SHARE',
    create_staff_id: 1,
    create_user: '主销售',
    auxiliary_sales_list: [{ staffId: 2, name: '辅助销售', profitAmount: 500, ratio: 0 }],
    base_gross_profit: 1087.77
  };
  const adjustments = [713.40, -174].map((signedAmount, index) => ({
    orderId: `adjustment-${index}`,
    adjustmentNo: `PPA-${index}`,
    signedAmount
  }));
  const events = adjustments.map(({ orderId }) => ({
    ...sale,
    order_id: orderId,
    entry_type: 'return_adjustment',
    allocation_gross_profit: sale.base_gross_profit,
    base_gross_profit: 0
  }));
  const { ranking } = buildEmployeePerformance([sale, ...events], adjustments, '', true);
  assert.equal(ranking.find(row => row.staffId === '1').grossProfit, 1127.17);
  assert.equal(ranking.find(row => row.staffId === '2').grossProfit, 500);
});

test('辅助销售参与人去重并保留主销售和辅助销售角色', () => {
  const participants = normalizeParticipants({
    create_staff_id: 1,
    create_user: '主销售',
    auxiliary_sales_list: [
      { staffId: 2, selected: '辅助甲' },
      { staffId: 2, selected: '辅助甲' },
      { staff_id: 3, name: '辅助乙' }
    ]
  });
  assert.deepEqual(participants.map(row => [row.staffId, row.role]), [
    ['1', 'primary'],
    ['2', 'auxiliary'],
    ['3', 'auxiliary']
  ]);
});

test('订单销售额、基础毛利和审批调整在参与人之间平均拆分', () => {
  const result = buildEmployeePerformance([
    {
      order_id: 'ORDER_1',
      order_no: 'SO001',
      create_time: '2026-07-05T02:00:00.000Z',
      store_name: '测试门店',
      create_staff_id: 1,
      create_user: '主销售',
      auxiliary_sales_list: [{ staffId: 2, selected: '辅助销售' }],
      sales_amount: 1000,
      base_gross_profit: 200
    }
  ], [
    {
      orderId: 'ORDER_1',
      signedAmount: 40,
      reason: '重点产品奖励',
      adjustmentType: 'increase',
      adjustmentNo: 'PPA001'
    }
  ], '', true);

  assert.equal(result.ranking.length, 2);
  assert.equal(result.ranking[0].salesAmount, 500);
  assert.equal(result.ranking[0].baseGrossProfit, 100);
  assert.equal(result.ranking[0].approvedAdjustment, 20);
  assert.equal(result.ranking[0].grossProfit, 120);
  assert.equal(result.details[0].participantCount, 2);
  assert.equal(result.details[0].reasons[0].reason, '重点产品奖励');
});

test('毛利权限按已登录员工身份开放，并继续依赖数据范围控制', () => {
  assert.equal(canViewProfit({ staffId: 1, roles: ['boss'] }), true);
  assert.equal(canViewProfit({ staffId: 2, roles: ['manager'] }), true);
  assert.equal(canViewProfit({ staffId: 3, roles: ['clerk'] }), true);
  assert.equal(canViewProfit({ staffId: 4, roles: ['purchaser'] }), true);
  assert.equal(canViewProfit({ roles: ['manager'] }), false);
  assert.equal(canViewProfit(null), false);
});

test('看板查询队列限制并发，失败后也释放连接名额', async t => {
  const { sequelize } = require('../src/models');
  const { RealtimeSqlDashboardDataSource } = require('../src/modules/report/dashboardDataSource');
  const active = [];
  t.mock.method(sequelize, 'query', sql => new Promise((resolve, reject) => active.push({ sql, resolve, reject })));
  const source = new RealtimeSqlDashboardDataSource({ maxConcurrentQueries: 2 });
  const requests = ['A', 'B', 'C', 'D'].map(sql => source.query(sql));
  const results = Promise.allSettled(requests);
  assert.deepEqual(active.map(row => row.sql), ['A', 'B']);
  active[0].reject(new Error('SQL failure'));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(active.map(row => row.sql), ['A', 'B', 'C']);
  active[1].resolve(['B']);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(active.map(row => row.sql), ['A', 'B', 'C', 'D']);
  active[2].resolve(['C']);
  active[3].resolve(['D']);
  assert.deepEqual((await results).map(row => row.status), ['rejected', 'fulfilled', 'fulfilled', 'fulfilled']);
  assert.equal(source.activeQueries, 0);
});

test('员工汇总跨店合为一行、按完整分母排序并隐藏无权查看的毛利', async () => {
  const service = new DashboardService({
    getEmployeeOrderRows: async () => [],
    getApprovedAdjustments: async () => []
  });
  service.resolveOperatingFilters = async () => ({ storeIds: ['A', 'B'] });
  service.salesQuantityDetails = async () => ({ byEmployee: [
    { staffId: '1', employeeName: '甲', storeName: 'A', counts: { owned: 1, laptop: 1, care: 1 } },
    { staffId: '1', employeeName: '甲', storeName: 'B', counts: { owned: 0, laptop: 9, care: 2 } },
    { staffId: '2', employeeName: '乙', counts: { owned: 1, laptop: 2, care: 1 } },
    { staffId: '3', employeeName: '丙', counts: { owned: 0, laptop: 0, care: 1 } }
  ] });
  const result = await service.buildEmployeeSummary({}, { startDate: '2026-11-01', endDate: '2026-12-03', sortKey: 'careRate' },
    async month => { assert.equal(month, '2026-12'); return [{ targetId: '1', overallRate: 80 }]; });
  assert.deepEqual(result.rows.map(row => [row.staffId, row.careRate]), [['2', 50], ['1', 30], ['3', null]]);
  assert.equal(result.rows[1].ownedRate, 10);
  assert.equal(result.rows[1].taskRate, 80);
  assert.equal(result.rows[1].grossProfit, null);
  assert.ok(!result.sortOptions.some(option => option.key === 'grossProfit'));
});
