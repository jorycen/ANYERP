const test = require('node:test');
const assert = require('node:assert/strict');
const { summarizePurchases, loadPurchases } = require('../src/modules/inventory/storePurchasePrices');
const { sequelize } = require('../src/models');
const { compare } = require('../src/modules/inventory/quoteComparison');
const foundation = require('../src/modules/inventory/foundation');
const line = { invoice: '专票13%', received: 2, returned: 1, price: '100.01', pnId: 'p1', itemId: 'i1' };

test('按 PN、凭证分组，退库净量加权，半分进位，最近与最低独立', () => {
  const map = summarizePurchases([line, { ...line, itemId: 'i2', price: '100.00', received: 4 },
    { ...line, invoice: '收据', price: '99' }, { ...line, pnId: 'p2' },
    { ...line, returned: 2 }, { ...line, returned: 3 }, { ...line, price: '1' },
    { ...line, price: null }, { ...line, invoice: null }]);
  const [gross, net] = map.get('p1');
  assert.deepEqual([gross.latest,gross.minimum,gross.average,gross.quantity], ['100.01','100.00','100.00',4]);
  assert.deepEqual(gross.details.map(x => x.quantity), [1,3]);
  assert.equal(net.average, '99.00');
  assert.equal(map.get('p2')[0].quantity, 1);
  assert.equal(summarizePurchases([line, { ...line, price: '100' }]).get('p1')[0].average, '100.01');
});

test('缺少门店或经销商授权时无采购明细', async () => {
  for (const [stores, distributors] of [[[],['*']], [['s'],[]]]) {
    assert.equal((await loadPurchases(assert.fail, { stores, distributors })).size, 0);
  }
});

test('采购独有 PN 在全量分页前纳入，禁止越权、错误周期，成交价不影响报价', async t => {
  const ctx = { state: { user: { roles: ['admin'], accessibleStoreIds: ['s'], accessibleDistributorIds: ['d'] } },
    query: {}, throw(status) { throw Object.assign(new Error(), { status }); } };
  t.mock.method(foundation,'load',async () => new Map());
  t.mock.method(sequelize, 'query', async (sql, options = {}) => {
    const args = options.replacements;
    if (/CREATE TABLE/.test(sql)) return [];
    if (/FROM T_INBOUND_ITEM j/.test(sql)) {
      assert.deepEqual(args.slice(0,4), [['s'],['s'],['d'],['SP2026052602486','SP2026050877425']]);
      assert.equal(args.at(-2), Number(ctx.query.purchaseDays)-1);
      assert.match(sql,/r.status = 'approved'/);
      assert.match(sql,/h.status = 'completed'/);
      assert.match(sql,/r.supplier_id NOT IN/);
      assert.match(sql,/r.distributor_id IN/);
      return [line];
    }
    if (/COUNT\(\*\)|SELECT pn.pn_id/.test(sql)) {
      assert.match(sql,/OR pn.pn_id IN/);
      assert.ok(args.some(arg => Array.isArray(arg) && arg.includes('p1')));
      return /COUNT/.test(sql) ? [{ total: 1 }] : [{ pn_id: 'p1', pn_code: 'sku', product_id: 'product' }];
    }
    if (/T_SUPPLIER_QUOTE_CURRENT|T_SECONDARY_QUOTE_LINE|T_PRODUCT_SN|T_INVENTORY/.test(sql)) return [];
    assert.fail(sql);
  });
  ctx.query = { purchaseDays: 1 };
  await assert.rejects(compare(ctx), {status:400});
  ctx.query = { purchaseDays: 30, storeId: 'other' };
  await assert.rejects(compare(ctx), {status:403});
  for (const purchaseDays of ['7',30,90]) {
    ctx.query = { purchaseDays, storeId: 's' };
    await compare(ctx);
    const [row] = ctx.body.data.rows;
    assert.equal(row.purchases[0].latest,'100.01');
    assert.equal(row.taxed,null);
    assert.equal(row.untaxed,null);
    assert.deepEqual(row.details,[]);
  }
});
