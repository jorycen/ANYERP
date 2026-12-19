const test = require('node:test');
const assert = require('node:assert/strict');
const scope = require('../src/utils/storePermissions');
const { isDealerTraceAccount } = require('../src/utils/snTracePermission');
const { storeGuard, isDealerAccount, getUserRoles } = require('../src/middleware/permission');
const inventory = require('../src/modules/inventory/controller')._test;
const sales = require('../src/modules/sales/controller')._test;

test('店长兼商城运营：保留动作角色和授权门店，不升级为经销商', async () => {
  for (const roles of [['manager','role_shop'], ['role_shop','manager'], ['store_admin','role_a','role_b']]) {
    const user = { roles, accessibleStoreIds: ['A'] };
    assert.deepEqual(getUserRoles(user), roles);
    assert.equal(scope.isStoreScopedAccount(roles), true);
    assert.equal(scope.resolvePrimaryStoreId({store_id:'OTHER'},user.accessibleStoreIds), 'A');
    assert.equal(inventory.getTransferVisibilityLevel(user), 'store');
    assert.equal(inventory.isDistributorAccount(user), false);
    assert.equal(isDealerTraceAccount(user), false);
    assert.equal(isDealerAccount(user), false);
    assert.equal(sales.canApproveSalesStage(user,'store'), true);
    assert.equal(sales.canApproveSalesStage(user,'distributor'), false);
    assert.deepEqual(await sales.resolveSalesOrderStoreIds(user),['A']);
    const ctx = {state:{user},method:'POST',path:'/api/v1/inventory/transfer/confirm-out',request:{body:{}},
      throw(status, message) { throw Object.assign(new Error(message), { status }); }};
    assert.equal(storeGuard(ctx),'A');
    ctx.request.body.storeId = 'B';
    assert.throws(() => storeGuard(ctx), {status:403});
  }
});

test('店员兼自定义角色仍限本人，显式经销商角色和只读角色保留原规则', () => {
  const user = {roles:['role_shop','clerk']};
  assert.equal(scope.isSelfOnlyReportUser(user), true);
  assert.equal(sales.canQueryAllSalesOrders(user), false);
  assert.equal(inventory.getTransferVisibilityLevel(user),'participant');
  assert.equal(scope.isStoreScopedAccount(['manager','finance','role_shop']),false);
  assert.equal(scope.isStoreScopedAccount(['role_shop']),false);
  assert.equal(scope.isMallReportViewer(['manager','role_shop','mall_report_viewer']),true);
  assert.equal(inventory.getTransferVisibilityLevel({roles:['boss','manager','role_shop']}),'all');
});

test('Web follows the API scope and retains all assigned action roles', async t => {
  const web = await import('../../frontend/web/src/utils/user.js');
  const data = { roles:['role_shop','manager'], scopeType:'store', storeId:'A' };
  global.localStorage = {getItem:()=>JSON.stringify(data)};
  t.after(()=>{delete global.localStorage});
  assert.equal(web.getStoreId(),'A');
  assert.equal(web.isDistributorAccount(),false);
  assert.equal(web.hasRole(['manager']),true);
  assert.equal(web.hasRole(['role_shop']),true);
  data.scopeType='distributor';
  assert.equal(web.getStoreId(),'');
});
