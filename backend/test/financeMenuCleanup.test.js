const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const read = relativePath => fs.readFileSync(path.join(root, relativePath), 'utf8');

test('费用与报销保留原菜单权限和旧入口，分为我的报销及费用管理', () => {
  const migration = read('backend/src/utils/dbMigration.js');
  const financeView = read('frontend/web/src/views/Finance.vue');
  const layout = read('frontend/web/src/views/Layout.vue');
  const router = read('frontend/web/src/router/index.js');

  assert.match(migration, /\['finance_expense', '费用\/报销管理'/);
  assert.doesNotMatch(migration, /\['finance_reimbursement', '报销结算'/);
  assert.match(migration, /'paymentManagement', 'finance_reimbursement'/);
  assert.match(financeView, /label="费用与报销" name="expense"/);
  assert.match(financeView, /label="我的报销" name="reimbursement-query"/);
  assert.match(financeView, /label="费用管理" name="expense"/);
  assert.doesNotMatch(financeView, /<el-tab-pane label="报销结算"/);
  assert.match(layout, /'\/finance\/expense': '费用与报销'/);
  assert.match(router, /path: 'finance\/reimbursement'[\s\S]*redirect: '\/finance\/expense\?view=reimbursement-query'/);
});

test('小艾助手费用报销入口使用实际小程序页面', () => {
  const miniPage = JSON.parse(read('../sdxcx/pages/expense-manage/expense-manage.json'));
  assert.equal(miniPage.navigationBarTitleText, '费用报销');
});
