const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { injectReplacements } = require('sequelize/lib/utils/sql');
const M = require('../src/models');
const advance = require('../src/modules/finance/personalAdvance');
const application = require('../src/modules/finance/expenseApplication');

const store = { store_id: 'A', distributor_id: 'D' };
const user = { accessibleDistributorIds: ['D'], accessibleStoreIds: ['A', 'B'], roles: ['finance'] };
function setup(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE T_STORE(store_id,distributor_id,status,is_deleted);
    INSERT INTO T_STORE VALUES ('A','D',1,0),('B','D',1,0),('C','D',1,0),
      ('X','E',1,0),('Y','D',0,0),('Z','D',1,1);
    CREATE TABLE T_STAFF(staff_id INTEGER PRIMARY KEY,name,distributor_id,store_id,role_code,status,is_deleted,is_backend_account);
    INSERT INTO T_STAFF VALUES
      (1,'Admin1','E',NULL,'system_admin',1,0,0),(2,'Admin2','D',NULL,'admin',1,0,0),
      (3,'Legacy','D','A','staff',1,0,0),(4,'Hidden','D','A','admin',1,0,1),
      (5,'Disabled','D','A','staff',0,0,0),(6,'Deleted','D','A','staff',1,1,0),
      (7,'Other','D','A','admin',1,0,0),(8,'Unassigned','D','A','admin',1,0,0),
      (9,'Outside','D',NULL,'staff',1,0,0),(10,'Inactive stores','D','A','staff',1,0,0);
    CREATE TABLE T_STAFF_DISTRIBUTOR_PERMISSION(staff_id,distributor_id);
    INSERT INTO T_STAFF_DISTRIBUTOR_PERMISSION VALUES (1,'E'),(1,'D'),(2,'D'),(7,'E');
    CREATE TABLE T_STAFF_STORE_PERMISSION(staff_id,store_id);
    INSERT INTO T_STAFF_STORE_PERMISSION VALUES (1,'A'),(1,'B'),(2,'B'),(3,'A'),(4,'A'),
      (5,'A'),(6,'A'),(7,'A'),(9,'C'),(10,'Y'),(10,'Z'),(10,'X');
  `);
  t.mock.method(M.sequelize, 'query', async (sql, options) =>
    db.prepare(injectReplacements(sql, M.sequelize.dialect, options.replacements)).all());
  return db;
}

test('报销表单按实际授权返回无主门店的管理员，多门店不重复，保留旧经销商归属', async t => {
  setup(t);
  for (const model of [M.Store, M.Supplier, M.SupplierPaymentAccount, M.Distributor]) {
    t.mock.method(model, 'findAll', async () => model === M.Store ? [store] : []);
  }
  const ctx = { state: { user }, query: { storeId: 'A', advancePayees: '1' } };
  await application.options(ctx);
  assert.deepEqual(ctx.body.advancePayees.map(p => p.staffId), ['1','2','3']);
  assert.deepEqual(await advance.employees(store, {...user, accessibleDistributorIds:['E']}), []);
  assert.deepEqual(await advance.employees(store, {...user, accessibleStoreIds:['B']}), []);
  const all = await advance.employees(store, {...user, accessibleStoreIds:['*']});
  assert.deepEqual(all.map(p => p.staff_id), [1,2,3,9]);
});

test('提交按同一范围重新校验，授权撤销后拒绝，不能伪造姓名或指定越权员工', async t => {
  const db = setup(t);
  const transaction = {};
  const submit = id => advance.prepare({mode:'EMPLOYEE',staffId:String(id),payeeName:'Other'}, {store,user,transaction});
  assert.equal((await submit(1)).snapshot.payeeName, 'Admin1');
  assert.equal(M.sequelize.query.mock.calls[0].arguments[1].transaction, transaction);
  assert.equal((await submit(2)).snapshot.payeeName, 'Admin2');
  db.exec('DELETE FROM T_STAFF_STORE_PERMISSION WHERE staff_id=1');
  for (const id of [1,4,5,6,7,8,9,10]) await assert.rejects(submit(id), {status:400});
});
