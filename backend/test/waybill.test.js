const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../src/models');
const F = require('../src/modules/finance/freightService');
function platform(t) {
  t.mock.method(M.FreightPlatform, 'findOne', async ({where}) => ({
    platform_id:where.platform_id, platform_name:where.platform_id === 'platform_other' ? '其他' : '京东'
  }));
}
test('京东即使零运费也需要单号，草稿可留空，平台不能用客户端名称伪装', async t => {
  platform(t);
  const input = {platformId:'platform_jd', platformName:'其他', amount:0, expressNo:'   '};
  assert.equal((await F.shipment({...input,draft:true})).express_no,null);
  await assert.rejects(F.shipment(input),/快递单号/);
  assert.equal((await F.shipment({...input,expressNo:' 001JD '})).express_no,'001JD');
  await assert.rejects(F.shipment({...input,expressNo:'x'.repeat(129)}),/128/);
  assert.equal((await F.shipment({platformId:'platform_other',amount:1})).express_no,null);
  assert.equal((await F.shipment({amount:0})).express_no,null);
  await assert.rejects(F.shipment({amount:1}),/配送平台/);
});
test('历史运费不强制追填，新增或更改运费必须校验，普通补录不受影响',async t=>{
  platform(t);
  const old = {supplement_id:'old',item_id:'f',amount:10,express_no:null};
  const input = [{supplementId:'old'}];
  const line = {item_name:'提货费用',item_id:'f',content:'',proof_photo_url:'',amount:10};
  await F.applySupplementShipping([line],input,[old]);
  assert.equal(line.express_no,null);
  await assert.rejects(F.applySupplementShipping([{...line,amount:11}],input,[old]),/配送平台/);
  await assert.rejects(F.applySupplementShipping([line],[{freightPlatformId:'platform_jd'}],[]),/快递单号/);
  await F.applySupplementShipping([line,{item_name:'教育优惠'}],[{freightPlatformId:'platform_jd',expressNo:'JD012'},{}],[]);
  assert.equal(line.express_no,'JD012');
});
test('单号反查和导出共用门店边界，销售补录不重复生成商品运费',async t=>{
  const options={filters:{expressNo:'JD1'},user:{accessibleStoreIds:['S1']}};
  t.mock.method(M.FreightRecord,'findAndCountAll',async q=>{assert.equal(q.where.express_no,'JD1');return {rows:[],count:0}});
  t.mock.method(M.FreightRecord,'findAll',async()=>[]);
  const lookup=q=>{
    assert.equal(q.where.express_no,'JD1');
    assert.equal(q.where.is_deleted,0);
    assert.deepEqual(q.include[0].where.store_id[require('sequelize').Op.in],['S1']);
    return [{supplement_id:'A',Order:{order_no:'SO1',store_id:'S1'},express_no:'JD1'}];
  };
  t.mock.method(M.OrderSupplement,'findAndCountAll',async q=>({count:1,rows:lookup(q)}));
  t.mock.method(M.OrderSupplement,'findAll',async q=>lookup(q));
  const result=await F.listFreightRecords(options);
  assert.equal(result.count,1);
  assert.equal(result.rows[0].source_no,'SO1');
  assert.deepEqual(await F.getFreightExportRows(options),result.rows);
});
