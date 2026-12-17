const test = require('node:test');
const assert = require('node:assert/strict');
const { createDeposit } = require('../src/modules/sales/controller');

test('定金预定商品迁移可重复执行，缺列时不能通过校验', async t => {
  const { sequelize } = require('../src/models');
  const { ensureDepositProductSchema } = require('../src/utils/dbMigration');
  let exists = false, added = 0;
  t.mock.method(sequelize, 'query', async (sql, options) => {
    if (sql.includes('information_schema')) {
      assert.deepEqual(options.replacements, ['T_DEPOSIT_ORDER', 'RESERVED_PRODUCT']);
      return [{ cnt: Number(exists) }];
    }
    if (sql.startsWith('ALTER TABLE')) {
      assert.match(sql, /RESERVED_PRODUCT VARCHAR\(300\) NULL/);
      added++;
      exists = true;
      return;
    }
    assert.match(sql, /^SELECT RESERVED_PRODUCT FROM T_DEPOSIT_ORDER LIMIT 0/);
    if (!exists) throw new Error('missing column');
  });
  await ensureDepositProductSchema();
  await ensureDepositProductSchema();
  assert.equal(added, 1);
  sequelize.query.mock.mockImplementation(async sql => {
    if (sql.includes('information_schema')) return [{ cnt: 1 }];
    throw new Error('missing column');
  });
  await assert.rejects(ensureDepositProductSchema(), /missing column/);
});

test('新建定金拦截未填、过长及含打印控制符的商品', async () => {
  for (const reservedProduct of [undefined, '  ', 'A'.repeat(301), '电脑\x1b@']) {
    await assert.rejects(createDeposit({
      state: { user: { storeId: 'S1', accessibleStoreIds: ['S1'] } },
      request: { body: { reservedProduct, amount: 10 } },
      throw(status, message) { throw Object.assign(new Error(message), { status }); }
    }), { status: 400, message: /预定商品/ });
  }
});
