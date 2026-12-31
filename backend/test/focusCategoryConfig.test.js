const test = require('node:test');
const assert = require('node:assert/strict');
const { ensureFocusCategoryColumn } = require('../src/utils/focusCategoryMigration');
const { DashboardService } = require('../src/modules/report/dashboardService');
const models = require('../src/models');
const controller = require('../src/modules/product/controller');
const ctx = body => ({ request: { body }, params: { categoryId: 'leaf' }, throw(status, message) { throw Object.assign(Error(message), { status }); } });

test('category update persists focus switch, omission preserves it, and invalid values are rejected', async t => {
  let saved;
  t.mock.method(models.ProductCategory, 'findByPk', async () => ({ name: 'Leaf', status: 1, update: async values => { saved = values; } }));
  await controller.updateCategory(ctx({ isFocusCategory: true }));
  assert.equal(saved.is_focus_category, 1);
  await controller.updateCategory(ctx({ sortOrder: 4 }));
  assert.equal(Object.hasOwn(saved, 'is_focus_category'), false);
  await controller.updateCategory(ctx({ isFocusCategory: false }));
  assert.equal(saved.is_focus_category, 0);
  await assert.rejects(controller.updateCategory(ctx({ isFocusCategory: 'false' })), { status: 400 });
});

test('focus column migration is idempotent and fails on unavailable schema', async () => {
  let exists = false, alters = 0;
  const db = { query: async sql => {
    if (sql.startsWith('ALTER')) { alters++; exists = true; return []; }
    return [exists ? [{ COLUMN_NAME: 'IS_FOCUS_CATEGORY' }] : []];
  } };
  await ensureFocusCategoryColumn(db); await ensureFocusCategoryColumn(db);
  assert.equal(alters, 1);
  await assert.rejects(ensureFocusCategoryColumn({ query: async sql => {
    if (sql.startsWith('ALTER')) throw Error('DDL denied');
    return [[]];
  } }), /DDL denied/);
});

test('重点分类依据销售及退货明细，独立于排行前十和临时筛选，按权限展示毛利', async () => {
  const categories = [
    { categoryId: 'root', name: 'Root', isFocusCategory: 1 },
    { categoryId: 'leaf', parentId: 'root', name: 'Leaf', isFocusCategory: 1 },
    { categoryId: 'other', name: 'Other', isFocusCategory: 0 },
    { categoryId: 'zero', name: 'Zero', isFocusCategory: 1 }
  ];
  const events=[
    {order_id:'O',store_id:'S1',create_staff_id:7,sales_amount:130.13,base_gross_profit:-1.43},
    {order_id:'R',store_id:'S1',create_staff_id:7,entry_type:'return',return_id:'R',sales_amount:-10.01,base_gross_profit:0.11}
  ];
  const source = { query: async (sql,params) => {
      if (sql.includes('T_REGION')) return [{storeId:'S1'}];
      if (sql.includes('T_PRODUCT_CATEGORY')) return categories;
      const refund=sql.includes('T_SALES_RETURN_REQUEST_ITEM');
      assert.ok(refund || sql.includes('FROM T_ORDER_ITEM'),sql);
      assert.deepEqual(params.ids,[refund?'R':'O']);
      const id=refund?'return:R':'O';
      return [{sourceId:id,eventId:id,categoryId:'leaf',categoryPath:'stale',
        quantity:refund?-1:13,subtotal:refund?10.01:130.13}];
    },
    getEmployeeOrderRows: async filters => {
      assert.deepEqual(filters.storeIds,['S1']);
      return events;
    },
    // Deliberately different from the event totals to detect a ranking-based fallback.
    getProductRows: async () => Array.from({ length: 12 }, (_, index) => ({ productId: String(index), categoryId: 'other', categoryPath: 'Other', quantity: 3, salesAmount: 30, grossProfit: 4 })),
    getInventory: async () => ({ inventoryQuantity: 0, inventoryAmount: 0, ageStructure: [], staleProducts: [] }) };
  for (const method of ['getTrend', 'getStoreRanking', 'getStoreProductTypeQuantities', 'getProductLineRows', 'getProductCategoryRows', 'getApprovedAdjustments']) source[method] = async () => [];
  const service = new DashboardService(source);
  const run = (roles, staffId) => service.buildOverview({ roles, staffId, accessibleStoreIds: ['S1'] }, { focusCategoryPaths: '["Other"]' });
  const result = await run(['boss'], 'ADMIN');
  const rows = result.productAnalysis.focusCategories;
  assert.deepEqual(rows.map(row => row.categoryPath), ['Root', 'Root/Leaf', 'Zero']);
  assert.equal(rows[0].quantity, 12);
  assert.equal(rows[0].salesAmount, 120.12);
  assert.equal(rows[0].grossProfit, -1.32);
  assert.equal(rows[1].salesAmount, rows[0].salesAmount);
  assert.equal(rows[1].quantity,12);
  assert.equal(rows[2].quantity,0);
  assert.equal(rows[2].grossProfit, 0);
  assert.equal(result.productAnalysis.salesTop10.length, 10);
  const hidden = await run(['sales']);
  assert.equal(hidden.meta.canViewProfit, false);
  assert.ok(hidden.productAnalysis.focusCategories.every(row => row.grossProfit === null));
});
