const test = require('node:test');
const assert = require('node:assert/strict');
const { Policy, Award, Batch, Recovery } = require('../src/modules/sales/snBonusModels');

for (const [model, key, links] of [
  [Policy, 'policy_id', {}],
  [Award, 'award_id', { policy_id: 'policy', batch_id: 'batch' }],
  [Batch, 'batch_id', { request_key: 'payment' }],
  [Recovery, 'recovery_id', { award_id: 'award', batch_id: 'batch' }]
]) {
  test(model.name + ' 独立写入主键并保留关联编号', async t => {
    // Exercise the real Sequelize field mapping, stopping before database I/O.
    const qi = model.sequelize.getQueryInterface();
    t.mock.method(model.sequelize, 'query', async () => assert.fail('禁止访问真实数据库'));
    const insert = t.mock.method(qi, 'insert', async (instance, table, values) => {
      assert.equal(table, model.tableName);
      assert.deepEqual({ ...values }, { [key]: 'new-id', ...links });
      return [instance, 1];
    });
    await model.create({ [key]: 'new-id', ...links });
    assert.equal(insert.mock.callCount(), 1);
    assert.equal(model.primaryKeyField, key);
  });
}
