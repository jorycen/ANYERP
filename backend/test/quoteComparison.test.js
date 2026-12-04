const test = require('node:test');
const assert = require('node:assert/strict');
const { sequelize } = require('../src/models');
const foundation = require('../src/modules/inventory/foundation');
const { compare } = require('../src/modules/inventory/quoteComparison');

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
      assert.deepEqual(options.replacements, ['dealer-a', ['store-a'], ['product-a']]);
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
  assert.equal(row.taxed.vendor, '二批甲');
  await assert.rejects(compare(context(['admin'], { storeId: 'store-b' })), { status: 403 });
});
