const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../src/models');
const r = require('../src/modules/inventory/rentalTransfer');
const c = require('../src/modules/inventory/controller')._test;
const ctx = {state:{user:{roles:['boss']}},query:{fromStoreId:'A'},throw(status,msg){throw Object.assign(new Error(msg),{status})}};
const line = {snId:'S',snCode:'SN',quantity:1};

test('only rental permits a different dealer or region, source access still mandatory', async t=>{
  const a={store_id:'A',distributor_id:'D',region_id:'R'};
  const b={store_id:'B',distributor_id:'E',region_id:'Z'};
  t.mock.method(M.Store,'findAll',async()=>[a,b]);
  const scope=(rental,user=ctx.state.user)=>c.assertTransferScope({...ctx,state:{user}},'A','B',rental);
  await assert.rejects(scope(false),/同一经销商/);
  assert.equal((await scope(true)).distributorId,'D');
  await assert.rejects(scope(true,{roles:[],distributorId:'E'}),{status:403});
  b.distributor_id='D';
  await assert.rejects(scope(false),/跨区域/);
  b.region_id='R';
  await scope(false);
});
test('each SN must appear exactly once with quantity one',()=>{
  r.validateLines([line,{sn_id:'B',sn_code:'b',quantity:1}]);
  for(const lines of [[],[line,line],[{...line,quantity:2}],[{quantity:1}]]) assert.throws(()=>r.validateLines(lines));
});
test('source and destination rental bins are mandatory',()=>{
  const tr={rental_only:1,to_store_id:'B'};
  const src={locationValid:true,location:{type:r.TYPE}};
  const bin={type:r.TYPE,store_id:'B',status:1,location_id:'R'};
  r.checkSource(src,true);
  assert.throws(()=>r.checkSource({locationValid:true,location:{type:'normal_qty'}},true));
  assert.equal(r.targetId(tr,src,[bin]),'R');
  for(const change of [{status:0},{store_id:'A'},{type:'normal_qty'}]) assert.throws(()=>r.targetId(tr,src,[{...bin,...change}]));
  assert.throws(()=>r.targetId(tr,src,[bin],'SALE'));
});
test('options count real source SN and expose destination names only',async t=>{
  t.mock.method(M.Store,'findOne',async()=>({store_id:'A'}));
  t.mock.method(M.Location,'findAll',async()=>[{store_id:'A',location_id:'L'},{store_id:'B',location_id:'K'}]);
  t.mock.method(M.Store,'findAll',async()=>[{store_id:'B',name:'target',distributor_id:'D'}]);
  t.mock.method(M.Distributor,'findAll',async()=>[{distributor_id:'D',name:'dealer'}]);
  t.mock.method(M.ProductSn,'findAll',async({where})=>{
    assert.equal(where.store_id,'A');
    assert.equal(where.status,'in_stock');
    assert.deepEqual(where.location_id[require('sequelize').Op.in],['L']);
    return [{sn_id:'S',sn_code:'SN',product_id:'P'}];
  });
  t.mock.method(M.Product,'findAll',async()=>[{product_id:'P',name:'demo'}]);
  await r.options(ctx);
  assert.equal(ctx.body.data.total,1);
  assert.deepEqual(ctx.body.data.destinations,[{storeId:'B',name:'target · dealer'}]);
});
test('same name does not authorize rental withdrawal',()=>{
  assert.equal(c.isTransferApplicant({name:'foo',staffId:'2'},{rental_only:1,applicant_staff_id:'1',apply_user_name:'foo'}),false);
});
