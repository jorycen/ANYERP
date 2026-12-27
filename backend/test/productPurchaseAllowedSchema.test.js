const { test } = require('node:test');
const assert = require('node:assert/strict');
const { sequelize } = require('../src/models');
const { ensureProductPurchaseAllowedSchema, runSchemaMigrations } = require('../src/utils/dbMigration');

test('商品采购开关缺列时，启动先补列并验证模型可查询', async t => {
  const statements = [];
  t.mock.method(sequelize, 'query', async sql => {
    statements.push(sql);
    if (/information_schema.COLUMNS/.test(sql)) return [{ cnt: 0 }];
    if (/information_schema.TABLES/.test(sql)) throw new Error('remaining schema checks');
    return [];
  });
  t.mock.method(require('../src/modules/report/commissionConfig').Config, 'sync', async () => {
    throw new Error('remaining schema checks');
  });
  await assert.rejects(runSchemaMigrations(), /remaining schema checks/);
  const added = statements.findIndex(sql => sql.startsWith('ALTER TABLE T_PRODUCT ADD COLUMN PURCHASE_ALLOWED'));
  assert.ok(added > 0);
  assert.match(statements[added], /^ALTER TABLE T_PRODUCT ADD COLUMN PURCHASE_ALLOWED TINYINT\(1\) NOT NULL DEFAULT 1/);
  assert.equal(statements[added+1], 'SELECT PURCHASE_ALLOWED FROM T_PRODUCT LIMIT 0');
});

test('商品字段已存在时只验证；字段仍不可读时迁移失败', async t => {
  const statements = [];
  t.mock.method(sequelize, 'query', async sql => {
    statements.push(sql);
    if (/information_schema.COLUMNS/.test(sql)) return [{ cnt: 1 }];
    throw new Error('purchase_allowed unreadable');
  });
  await assert.rejects(ensureProductPurchaseAllowedSchema(), /purchase_allowed unreadable/);
  assert.equal(statements.some(sql => sql.startsWith('ALTER')), false);
});
