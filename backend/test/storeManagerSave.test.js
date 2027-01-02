const {test}=require('node:test');
const assert=require('node:assert/strict');
const M=require('../src/models');
const H=require('../src/modules/report/storeManagerHistory');
const C=require('../src/modules/store/controller');
const context=body=>({params:{id:'S'},request:{body},state:{user:{roles:['boss'],accessibleStoreIds:['S'],staffId:8}},throw(status,msg){throw Object.assign(Error(msg),{status})}});
test('store edit distinguishes omitted, conflicting, clear and valid manager IDs',()=>{
  for(const body of [{},{managerStaffId:''},{managerStaffId:false},{managerStaffId:39,manager_staff_id:14}])
    assert.throws(()=>H.managerField(context(body)),{status:400});
  assert.equal(H.managerField(context({managerStaffId:null})),null);
  assert.equal(H.managerField(context({manager_staff_id:39})),'39');
});
function setup(t,readback){
  const log=[];
  const store={store_id:'S',manager_staff_id:14,distributor_id:'D',set(v){Object.assign(this,v)}};
  const lock={...store,async update(v){this.manager_staff_id=v.manager_staff_id},async reload(){this.manager_staff_id=readback},toJSON(){return {manager_staff_id:this.manager_staff_id}}};
  t.mock.method(M.Store,'findOne',async()=>store);
  t.mock.method(M.Store,'findByPk',async()=>lock);
  t.mock.method(M.Staff,'findOne',async()=>({staff_id:39,store_id:'OTHER',distributor_id:'D'}));
  t.mock.method(M.sequelize,'transaction',async cb=>cb({LOCK:{UPDATE:true}}));
  t.mock.method(H.Assignment,'findAll',async()=>[]);
  t.mock.method(H.Assignment,'create',async row=>log.push(row));
  t.mock.method(M.BusinessActionLog,'create',async row=>log.push(row));
  return log;
}
test('store update rejects stale form and mismatched readback before audit',async t=>{
  const log=setup(t,14);
  await assert.rejects(C.updateStore(context({})),{status:400});
  await assert.rejects(C.updateStore(context({managerStaffId:39,expectedManagerStaffId:1})),/已变更/);
  await assert.rejects(C.updateStore(context({managerStaffId:39})),/校验失败/);
  assert.equal(log.length,0);
});
test('second store accepts same dealer manager and returns persisted ID with audit',async t=>{
  const log=setup(t,39),ctx=context({managerStaffId:39,expectedManagerStaffId:14});
  await C.updateStore(ctx);
  assert.deepEqual(ctx.body.data,{storeId:'S',managerStaffId:39});
  assert.equal(log[0].staff_id,39);
  assert.equal(log[1].actor_staff_id,8);
  assert.equal(JSON.parse(log[1].detail_json).before,14);
});
