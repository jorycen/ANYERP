const test = require('node:test');
const assert = require('node:assert/strict');
const XLSX = require('xlsx');
const M = require('../src/models');
const { getSnInventoryList, exportSnInventoryList } = require('../src/modules/inventory/controller');

function fixture(t, rows = []) {
  const calls = [];
  t.mock.method(M.sequelize, 'query', async (sql, options) => {
    calls.push({ sql, params: options.replacements });
    return sql.startsWith('SELECT COUNT') ? [{total:rows.length}] : rows;
  });
  for (const model of [M.InventoryResourceRight, M.ResourceCategory, M.SalesCashRebatePolicy]) {
    t.mock.method(model, 'findAll', async () => []);
  }
  const context = (query, role = 'boss') => ({
    query, state: { user: { roles: [role], accessibleStoreIds:['*'], distributorId:'D' } },
    set() {}, throw(code, message) { throw Error(message); }
  });
  return { calls, context };
}

test('跨店库位类型及有无红包在计数、列表和导出共用过滤条件', async t => {
  const { calls, context } = fixture(t);
  for (const bonusOnly of ['1','0','']) {
    calls.length = 0;
    const query = { locationType:'demo_qty', bonusOnly, specialOnly:'1', page:2, pageSize:10 };
    await getSnInventoryList(context(query));
    await exportSnInventoryList(context(query));
    assert.equal(calls.length,4);
    for (const { sql, params } of calls) {
      assert.ok(sql.includes('loc.TYPE = :locationType'));
      assert.equal(params.locationType,'demo_qty');
      assert.ok(sql.includes('sp.PRICE_ID IS NOT NULL'));
      assert.equal(sql.includes('bp.POLICY_ID IS NOT NULL'), bonusOnly === '1');
      assert.equal(sql.includes('bp.POLICY_ID IS NULL'), bonusOnly === '0');
      assert.ok(sql.includes('ba.POLICY_ID=bp.POLICY_ID'));
    }
    assert.equal(calls[1].params.offset,10);
    assert.ok(!calls[3].sql.includes('LIMIT :limit'));
  }
  await getSnInventoryList(context({storeId:'S',locationId:'L'}));
  assert.equal(calls.at(-1).params.locationId,'L');
  assert.ok(!calls.at(-1).sql.includes('loc.TYPE = :locationType'));
  await assert.rejects(getSnInventoryList(context({locationType:'invalid'})),/库位/);
  await assert.rejects(getSnInventoryList(context({locationType:'demo_qty',locationId:'L'})),/库位/);
});

test('实际生成并回读 Excel，保留 SN 备注，按权限合并原因，区分空白和金额', async t => {
  const row = {sn_id:'SN',sn_code:'001',store_id:'S',distributor_id:'D',remark:'原备注',status:'in_stock',
    special_price_id:'SP',special_price:99,special_price_remark:'清仓',bonus_policy_id:'B',bonus_amount:'30.50',bonus_remark:'促销'};
  const { context } = fixture(t, [row, {...row,bonus_remark:'清仓'}, {...row,bonus_policy_id:null},
    {...row,special_price_id:null}, {...row,special_price_id:null,bonus_policy_id:null}]);
  async function read(role) {
    const ctx = context({},role);
    await exportSnInventoryList(ctx);
    const book = XLSX.read(ctx.body,{type:'buffer'});
    return XLSX.utils.sheet_to_json(book.Sheets['SN库存清单'],{defval:''});
  }
  const list = await read('boss');
  assert.deepEqual(list.map(x=>x.公司销售红包),[30.5,30.5,'',30.5,'']);
  assert.deepEqual(list.map(x=>x.备注),['原备注；特价原因：清仓；红包原因：促销','原备注；特价/红包原因：清仓',
    '原备注；特价原因：清仓','原备注；红包原因：促销','原备注']);
  const limited = await read('clerk');
  assert.ok(limited.every(x=>x.备注==='原备注' && !('采购成本' in x)));
  assert.equal(limited[0].公司销售红包,30.5);
});
