const test = require('node:test');
const assert = require('node:assert/strict');
const { router, FormDraft } = require('../src/modules/formDrafts');
const { sequelize, BusinessActionLog, Product } = require('../src/models');

test('private drafts isolate staff and scope, preserve blanks and reject stale writes', async t => {
  const rows = new Map();
  const events = [];
  t.mock.method(sequelize, 'transaction', fn => fn({}));
  t.mock.method(BusinessActionLog, 'create', row => events.push(row));
  t.mock.method(FormDraft, 'findByPk', key => rows.get(key));
  t.mock.method(FormDraft, 'create', row => rows.set(row.key_hash, row));
  t.mock.method(FormDraft, 'update', (values, { where }) => {
    const row = rows.get(where.key_hash);
    if (row?.revision !== where.revision) return [0];
    Object.assign(row, values);
    return [1];
  });
  t.mock.method(FormDraft, 'destroy', ({ where }) => rows.get(where.key_hash)?.revision === where.revision && rows.delete(where.key_hash));
  const invoke = async (body, staffId = 1, stores = ['a'], kind = 'purchase') => {
    const ctx = {
      method: body ? 'PUT' : 'GET', path: '/' + kind + '/new',
      state: { user: { staffId, accessibleStoreIds: stores } }, request: { body },
      set() {}, throw(code) { throw Error(String(code)); }
    };
    await router.routes()(ctx, async () => {});
    return ctx.body;
  };
  const content = JSON.stringify({ price: '', quantity: null, rebate: 0, sn: ' abC ' });
  const saved = await invoke({ revision: '', content });
  assert.equal((await invoke()).content, content);
  assert.equal((await invoke(null, 2)).content, '');
  assert.equal((await invoke(null, 1, ['b'])).content, '');
  assert.equal((await invoke(null, 1, ['a'], 'sales')).content, '');
  await assert.rejects(invoke(null, null), /401/);
  const next = await invoke({ ...saved, content: '{}' });
  await assert.rejects(invoke({ ...saved, content }), /409/);
  await assert.rejects(invoke({ ...saved, content: '' }), /409/);
  await invoke({ ...next, content: '' });
  assert.equal((await invoke()).content, '');
  assert.deepEqual(events.map(e => e.action), ['save', 'save', 'clear']);
});

test('draft price flags re-read all selected products without returning prices', async t => {
  let price = null;
  t.mock.method(Product, 'findAll', () => [{ product_id: 'outside-page', ProductPrice: { standard_price: price } }]);
  const { draftPriceStatus } = require('../src/modules/purchase/controller');
  const ctx = { request: { body: { productIds: ['outside-page', 'absent'] } } };
  await draftPriceStatus(ctx);
  assert.equal(ctx.body[0].available, false);
  price = 12;
  await draftPriceStatus(ctx);
  assert.deepEqual(ctx.body, [{ id: 'outside-page', available: true }, { id: 'absent', available: false }]);
});
