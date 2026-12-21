const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../src/models');
const S = require('../src/modules/approval/service');
const routes = require('../src/modules/approval/applicantRoutes');
const flow = {definition_id:'962f09b34b8c44938f6c400c706751d1', version:3,
  flow_code:'purchase_request', business_type:'purchase_request'};
test('显式清空路径和其他流程版本不注入默认配置，禁止重复与自审', ()=>{
  assert.deepEqual(routes.configFor(flow,{applicantRoutes:[]}).applicantRoutes,[]);
  assert.deepEqual(routes.configFor({...flow,version:4},{}),{});
  const path = {applicantId:1,firstIds:[2],finalId:3};
  assert.throws(()=>routes.validate([path,path]));
  assert.throws(()=>routes.validate([{...path,finalId:1}]));
});
test('按发起人分配采购待办，店长按所属门店解析，晒单跳过时同步业务状态', async t=>{
  const manager = {name:'店长',approvers:[{type:'store_manager'}]};
  const final = {name:'终审',approvers:[{type:'fixed_user',staffId:3}]};
  const staff = staff_id=>({staff_id,store_id:'A',distributor_id:'D',status:1,is_deleted:0});
  let tasks=[], managerId=8;
  t.mock.method(M.ApprovalFlowDefinition,'findOne',async ({where})=>({...flow,...where,
    config_json:JSON.stringify({nodes:where.flow_code==='sale_share'?[manager]:[manager,final]})}));
  t.mock.method(M.Staff,'findByPk',async id=>staff(id));
  t.mock.method(M.Staff,'findAll',async ({where})=>where.staff_id[require('sequelize').Op.in].map(staff));
  t.mock.method(M.Store,'findByPk',async id=>({manager_staff_id:id==='A'?managerId:99}));
  t.mock.method(M.ApprovalFlowInstance,'create',async values=>({...values,async update(fields){Object.assign(this,fields)}}));
  t.mock.method(M.ApprovalActionLog,'create',async ()=>{});
  t.mock.method(M.ApprovalTask,'bulkCreate',async rows=>{tasks=rows});
  const start=staffId=>S.startInstance({businessId:'DOC',storeId:'B',flowCode:'purchase_request',
    businessType:'purchase_request',payload:{managedBusiness:true}},
    {staffId,accessibleStoreIds:['B'],distributorId:'D'},{});
  const first=await start(19);
  assert.deepEqual(tasks.map(r=>[r.assignee_staff_id,r.status,r.sign_mode]),[[9,'pending','or'],[18,'pending','or']]);
  assert.equal(JSON.parse(first.definition_snapshot_json).nodes[1].approvers[0].staffId,3);
  for(const [id,expected] of [[47,3],[23,8],[8,3]]){
    await start(id);
    assert.deepEqual(tasks.map(r=>r.assignee_staff_id),[expected]);
  }
  managerId=null;
  await start(23);
  assert.equal(tasks[0].assignee_staff_id,3);
  t.mock.method(M.ApprovalFlowInstance,'findOne',async ()=>null);
  t.mock.method(M.Order,'findByPk',async ()=>({store_id:'A'}));
  t.mock.method(M.ResourceRightChangeOrder,'update',async ()=>[1]);
  const row={change_id:'X',change_reason:'SALE_RESOURCE_TASK',resource_type:'SHARE',applicant_staff_id:23,
    approval_status:'pending_manager_review',set(fields){Object.assign(this,fields)}};
  await require('../src/modules/approval/businessRuntime').begin('sale_share',row,{LOCK:{}});
  assert.equal(row.approval_status,'completed');
});
