const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { _test } = require('../src/modules/report/controller');

test('销售报表按产品分类汇总三种毛利', () => {
  const result = _test.aggregateProductSalesMetrics([
    {
      category: '电脑', categoryPath: '电脑 / 笔记本', brand: '品牌A', series: '系列1', model: '型号1',
      quantity: 2, salesAmount: 10000, salesGrossProfit: 1500, productGrossProfit: 900, financialGrossProfit: 800
    },
    {
      category: '电脑', categoryPath: '电脑 / 笔记本', brand: '品牌A', series: '系列1', model: '型号1',
      quantity: 1, salesAmount: 5000, salesGrossProfit: 700, productGrossProfit: 400, financialGrossProfit: 350
    }
  ]);

  assert.equal(result.length, 1);
  assert.deepEqual(result[0], {
    category: '电脑', categoryPath: '电脑 / 笔记本', brand: '品牌A', series: '系列1', model: '型号1',
    itemCount: 2, totalQuantity: 3, totalAmount: 15000, salesGrossProfit: 2200,
    productGrossProfit: 1300, financialGrossProfit: 1150,
    productGrossProfitPendingCount: 0, financialGrossProfitPendingCount: 0
  });
});

test('产品端或财务成本缺失时不以零毛利展示', () => {
  const [row] = _test.aggregateProductSalesMetrics([{
    category: '手机', categoryPath: '手机', brand: '品牌B', series: '系列2', model: '型号2',
    quantity: 1, salesAmount: 3000, salesGrossProfit: 300, productGrossProfit: null, financialGrossProfit: null
  }]);

  assert.equal(row.productGrossProfit, null);
  assert.equal(row.financialGrossProfit, null);
  assert.equal(row.productGrossProfitPendingCount, 1);
  assert.equal(row.financialGrossProfitPendingCount, 1);
});

test('销售经营报表与导出均取后台销售额、门店考核毛利和分类构成', () => {
  const view = fs.readFileSync(path.resolve(__dirname, '../../frontend/web/src/views/Reports.vue'), 'utf8');
  const table = view.slice(view.indexOf('<el-table :data="salesStatementRows"'),view.indexOf('</el-table>',view.indexOf('<el-table :data="salesStatementRows"')));
  assert.match(view,/api\.getSalesStatement\(/);
  assert.match(table,/label="仅退款".*row\.refundOnlyAmount/);
  assert.match(view,/addColumn\('销售收入', '仅退款', row => row.refundOnlyAmount/);
  assert.match(table,/label="销售额"[^>]*>.*formatMoney\(row.salesTotal\)/);
  assert.match(table,/label="门店考核毛利"[^>]*>.*formatStatementProfit\(row.grossProfit\)/);
  assert.match(table,/row\.sales\?\.\[item.key\]/);
  assert.match(table,/row\.categoryGrossProfit\?\.\[item.key\]/);
  assert.match(view,/addColumn\('经营分析', '门店考核毛利', row => moneyOrDash\(row.grossProfit\)/);
  assert.match(view,/row\.sales\?\.\[category.key\]/);
  assert.match(view,/row\.categoryGrossProfit\?\.\[category.key\]/);
});

test('销售报表按授权门店核对分类销售、退货及总计，拒绝跨店筛选',async t=>{
  const { sequelize }=require('../src/models');
  const { getSalesStatement }=require('../src/modules/report/salesStatementController');
  const stores=[{storeId:'A',storeName:'甲'},{storeId:'B',storeName:'乙'}];
  t.mock.method(sequelize,'query',async(sql,{replacements})=>{
    assert.deepEqual(replacements.storeIds,['A','B']);
    if(sql.includes('FROM T_STORE')) return stores;
    if(/FROM T_ORDER o\b/.test(sql)) return [
      {storeId:'A',categoryPath:'笔记本/轻薄本',salesAmount:100},
      {storeId:'B',categoryPath:'手机',salesAmount:50}
    ];
    assert.match(sql,/FROM T_SALES_RETURN_SETTLEMENT rs/);
    assert.match(sql,/SETTLEMENT_STATUS <> 'cancelled'/);
    return [{storeId:'A',categoryPath:'笔记本/轻薄本',salesAmount:-20,refundOnlyAmount:0}];
  });
  const ctx={state:{user:{roles:['manager'],accessibleStoreIds:['A','B']}},
    query:{startMonth:'2026-11',endMonth:'2026-11'},
    throw(status,message){throw Object.assign(Error(message),{status});}};
  await getSalesStatement(ctx);
  const {rows,summary,canViewProfit}=ctx.body.data;
  assert.equal(canViewProfit,false);
  assert.equal(summary.grossProfit,undefined);
  assert.deepEqual(rows.map(r=>r.salesTotal),[80,50]);
  assert.equal(summary.sales.nb,80);
  assert.equal(summary.sales.phone,50);
  assert.equal(summary.salesTotal,130);
  assert.equal(summary.refundOnlyAmount,0);
  ctx.query.storeId='C';
  await assert.rejects(getSalesStatement(ctx),{status:403});
});

test('仅退款按结算时间和原单范围计一次，普通退货仍分品类，作废及跨期不计',async t=>{
  const { DatabaseSync }=require('node:sqlite');
  const { sequelize }=require('../src/models');
  const { getSalesStatement }=require('../src/modules/report/salesStatementController');
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.function('JSON_SEARCH',{varargs:true},()=>null);
  db.exec(`
    CREATE TABLE T_SALES_RETURN_SETTLEMENT(SETTLEMENT_ID,RETURN_ID,ORDER_ID,STORE_ID,CREATE_TIME,SETTLEMENT_STATUS,CUSTOMER_RECEIVED_AMOUNT);
    CREATE TABLE T_SALES_RETURN_REQUEST(RETURN_ID PRIMARY KEY,RETURN_TYPE);
    CREATE TABLE T_SALES_RETURN_SETTLEMENT_ITEM(SETTLEMENT_ID,ORDER_ITEM_ID,PRODUCT_ID,USER_RECEIVABLE_AMOUNT);
    CREATE TABLE T_ORDER_ITEM(ITEM_ID,PRODUCT_ID);
    CREATE TABLE T_PRODUCT(PRODUCT_ID,CATEGORY);
    CREATE TABLE T_ORDER(ORDER_ID,CUSTOMER_SOURCE,CREATE_STAFF_ID,AUXILIARY_SALES_LIST);
    INSERT INTO T_ORDER VALUES ('O','门店','7',NULL),('X','门店','8',NULL);
    INSERT INTO T_PRODUCT VALUES(1,'笔记本');
    INSERT INTO T_SALES_RETURN_REQUEST VALUES ('R','refund_only'),('G','partial');
    INSERT INTO T_SALES_RETURN_SETTLEMENT VALUES
      ('G','G','O','A','2026-11-04','completed',-20),
      ('R','R','O','A','2026-11-05','completed',-10);
    INSERT INTO T_SALES_RETURN_SETTLEMENT_ITEM VALUES ('G',1,1,-12),('G',2,1,-8);
  `);
  const stores=[{storeId:'A',storeName:'甲'},{storeId:'B',storeName:'乙'}];
  t.mock.method(sequelize,'query',async(sql,{replacements:r})=>{
    if(sql.includes('FROM T_STORE')) return stores;
    if(/FROM T_ORDER o\b/.test(sql)) return [{storeId:'A',categoryPath:'笔记本',salesAmount:100}];
    assert.match(sql,/FROM T_SALES_RETURN_SETTLEMENT rs/);
    const stmt=db.prepare(sql.replace(':storeIds',':first,:second'));
    const {storeIds,archivedStatuses,...params}=r;
    return stmt.all({...params,first:storeIds[0],second:storeIds[1]});
  });
  const ctx={state:{user:{roles:['manager'],accessibleStoreIds:['A','B']}},
    query:{startMonth:'2026-11',endMonth:'2026-11'}};
  await getSalesStatement(ctx);
  assert.equal(ctx.body.data.summary.salesTotal,70);
  db.exec(`
    INSERT INTO T_SALES_RETURN_SETTLEMENT_ITEM VALUES ('R',3,1,-10),('R',4,1,-10);
    INSERT INTO T_SALES_RETURN_REQUEST VALUES ('B','refund_only'),('C','refund_only'),('D','refund_only'),('E','refund_only');
    INSERT INTO T_SALES_RETURN_SETTLEMENT VALUES
      ('B','B','X','B','2026-11-06','completed',-2.35),
      ('C','C','O','A','2026-11-07','cancelled',-100),
      ('D','D','O','A','2026-12-01','completed',-100),
      ('E','E','O','C','2026-11-08','completed',-100);
  `);
  await getSalesStatement(ctx);
  const {rows,summary}=ctx.body.data;
  assert.deepEqual(rows.map(r=>[r.salesTotal,r.refundOnlyAmount]),[[70,-10],[-2.35,-2.35]]);
  assert.equal(summary.sales.nb,80);
  assert.equal(summary.sales.option,0);
  assert.equal(summary.refundOnlyAmount,-12.35);
  assert.equal(summary.salesTotal,67.65);
});
