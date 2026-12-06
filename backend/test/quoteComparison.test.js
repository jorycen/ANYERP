const test = require('node:test');
const assert = require('node:assert/strict');
const { sequelize } = require('../src/models');
const foundation = require('../src/modules/inventory/foundation');
const { compare, history } = require('../src/modules/inventory/quoteComparison');
const { save } = require('../src/modules/inventory/secondaryQuotes');

function context(roles, query = {}) {
  return { state: { user: { roles, distributorId: 'dealer-a', accessibleDistributorIds: ['dealer-a'], accessibleStoreIds: ['store-a'] } },
    query, throw(status, message) { throw Object.assign(new Error(message), { status }); } };
}

test('普通员工无权查询经销商报价', async () => {
  await assert.rejects(compare(context(['clerk'])), { status: 403 });
});

test('仅授权销售仓参与均价，结合汇一代理价和二批来源显示', async t => {
  t.mock.method(sequelize, 'query', async (sql, options = {}) => {
    if (/CREATE TABLE/.test(sql)) return [];
    if (/COUNT\(\*\)/.test(sql)) return [{ total: 1 }];
    if (/SELECT pn.pn_id/.test(sql)) return [{ pn_id: 'pn-a', pn_code: 'PN00001', product_id: 'product-a', name: '测试商品' }];
    if (/FROM T_SUPPLIER_QUOTE_CURRENT WHERE/.test(sql)) {
      return [{ vendor_code: 'tianjin', normalized_pn: 'PN00001', price: '3900.00', agent: '4200.00', promo_until: '2000-01-01' }];
    }
    if (/FROM T_SECONDARY_QUOTE_LINE q/.test(sql)) return [{ id: 'q1', pn_id: 'pn-a', taxed: '4350.00', vendor: '二批甲' }];
    if (/FROM T_(PRODUCT_SN|INVENTORY) stock/.test(sql)) {
      assert.match(sql, /l\.type = 'normal_qty'/);
      assert.deepEqual(options.replacements, [['store-a'], ['product-a']]);
      return sql.includes('PRODUCT_SN stock') ? [] : [{ inventory_id: 'inv-a', product_id: 'product-a', store_id: 'store-a', normal_qty: 3 }];
    }
    assert.fail(sql);
  });
  t.mock.method(foundation, 'load', async keys => {
    assert.deepEqual(keys, ['inventory:inv-a:normal_qty']);
    return new Map([[keys[0], { productId: 'product-a', status: 'confirmed', invoiceType: '专票13%', source: {
      costLayers: [{ quantity: 2, unitCost: 4000, invoiceType: '专票13%' }, { quantity: 1, unitCost: 4300, invoiceType: '专票13%' }]
    } }]]);
  });
  const ctx = context(['admin']);
  await compare(ctx);
  const [row] = ctx.body.data.rows;
  assert.equal(row.average, 4100);
  assert.equal(row.huiyi.price, '4200.00');
  assert.equal(row.differences.huiyi, '100.00');
  assert.equal(row.differences.taxed, '250.00');
  assert.equal(row.taxed.vendor, '二批甲');
  await assert.rejects(compare(context(['admin'], { storeId: 'store-b' })), { status: 403 });
});

test('无经销商绑定的老板可查询全部销售仓和共享历史报价', async t => {
  const ctx = context(['boss']);
  ctx.state.user = { roles: ['boss'] };
  t.mock.method(sequelize, 'query', async (sql, options = {}) => {
    if (/CREATE TABLE/.test(sql)) return [];
    if (/SELECT store_id FROM T_STORE/.test(sql)) {
      assert.deepEqual(options.replacements, []);
      return [{ store_id: 'store-a' }, { store_id: 'store-b' }];
    }
    if (/COUNT\(\*\)/.test(sql)) {
      assert.doesNotMatch(sql, /distributor_id/);
      return [{ total: 0 }];
    }
    if (/SELECT pn.pn_id/.test(sql)) return [];
    if (/FROM T_SECONDARY_QUOTE_LINE q/.test(sql)) {
      assert.doesNotMatch(sql, /q\.distributor_id/);
      assert.deepEqual(options.replacements, ['pn-a', 0]);
      return [{ id: 'old-quote' }];
    }
    assert.fail(sql);
  });
  await compare(ctx);
  assert.equal(ctx.body.data.total, 0);
  ctx.query = { pnId: 'pn-a' };
  await history(ctx);
  assert.deepEqual(ctx.body.data.rows, [{ id: 'old-quote' }]);
});

test('老板可保存历史二批商报价，重试共用同一批次', async t => {
  const ctx = context(['boss']);
  ctx.state.user = { roles: ['boss'] };
  ctx.request = { body: { vendorId: 'vendor-a', text: '型号A 4200H', requestId: 'import-test-001' } };
  const saved = [];
  t.mock.method(sequelize, 'transaction', async callback => callback({}));
  t.mock.method(sequelize, 'query', async (sql, { replacements } = {}) => {
    if (/CREATE TABLE/.test(sql)) return [];
    if (/SELECT id, convention, distributor_id/.test(sql)) {
      return [{ id: 'vendor-a', convention: 'explicit', distributor_id: 'legacy-owner' }];
    }
    if (/FOR UPDATE/.test(sql)) return [{ id: 'vendor-a' }];
    if (/SELECT id, pn_id/.test(sql)) {
      assert.deepEqual(replacements.slice(0, 2), ['legacy-owner', 'vendor-a']);
      return saved;
    }
    if (/DATE_FORMAT/.test(sql)) return [{ uploadedAt: '2026-12-06 12:00:00' }];
    if (/SELECT DISTINCT q.pn_id/.test(sql)) return [{ pn_id: 'pn-a' }];
    if (/INSERT INTO T_SECONDARY_QUOTE_LINE/.test(sql)) {
      assert.deepEqual(replacements.slice(1, 3), ['legacy-owner', 'vendor-a']);
      saved.push({ id: replacements[0], pn_id: replacements[12] });
      return [];
    }
    assert.fail(sql);
  });
  await save(ctx);
  const result = ctx.body.data;
  assert.equal(result.matched + result.pending, 1);
  await save(ctx);
  assert.deepEqual(ctx.body.data, result);
  assert.equal(saved.length, 1);
});
