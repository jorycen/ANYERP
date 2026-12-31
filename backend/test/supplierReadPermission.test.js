const test = require('node:test');
const assert = require('node:assert/strict');
const { storeAccessMiddleware } = require('../src/middleware/auth');
const purchaseRouter = require('../src/modules/purchase/routes');
const models = require('../src/models');
const purchase = require('../src/modules/purchase/controller');
const sales = require('../src/modules/sales/controller');
const { enforceOrderStoreOwnership } = require('../src/middleware/permission');

function context(path, method = 'GET') {
  return {
    path,
    method,
    query: {},
    request: { body: {} },
    state: {
      user: {
        roles: ['clerk'],
        accessibleStoreIds: []
      }
    },
    throw(status, message) {
      const error = new Error(message);
      error.status = status;
      throw error;
    }
  };
}

function storeContext(body) {
  const value = context('/api/v1/sales/create', 'POST');
  value.request.body = body;
  value.state.user.accessibleStoreIds = ['STORE_A'];
  return value;
}

test('supplier reads do not require a store assignment', async () => {
  let called = false;
  await storeAccessMiddleware(context('/api/v1/purchase/supplier-list'), async () => {
    called = true;
  });
  assert.equal(called, true);
});

test('采购列表经控制器限制到授权门店，空授权不得扩大范围', async t => {
  for (const model of [models.Payable, models.Expense]) t.mock.method(model,'findAll',async()=>[]);
  t.mock.method(models.Store,'findAll',async ({where})=>where.store_id.map(store_id=>({store_id})));
  const scopes=[];
  t.mock.method(models.PurchaseRequest,'findAndCountAll',async ({where})=>{
    scopes.push(where.store_id);
    return {count:0,rows:[]};
  });
  for (const ids of [[],['STORE_A']]) {
    const ctx=context('/api/v1/purchase/request-list');
    Object.assign(ctx.state.user,{staffId:7,accessibleStoreIds:ids});
    await storeAccessMiddleware(ctx,()=>purchase.getRequestList(ctx));
    assert.deepEqual(ctx.body.list,[]);
  }
  assert.deepEqual(scopes,[[],['STORE_A']]);
});

test('辅助销售人的其他门店归属不应被当作订单操作门店拦截', async () => {
  let called = false;
  await storeAccessMiddleware(storeContext({
    storeId: 'STORE_A',
    auxiliarySalesList: [{ staffId: 'STAFF_B', storeId: 'STORE_B' }]
  }), async () => {
    called = true;
  });
  assert.equal(called, true);
});

test('开单控制器拒绝未授权经销商的主门店，辅助销售人不能扩大范围', async t => {
  const ctx=storeContext({storeId:'STORE_B',items:[{quantity:1}],
    auxiliarySalesList:[{staffId:'STAFF_A',storeId:'STORE_A'}]});
  ctx.state.user.accessibleDistributorIds=['DIST_A'];
  const lookup=t.mock.method(models.Store,'findOne',async()=>({store_id:'STORE_B',distributor_id:'DIST_B'}));
  const denial={status:403,message:'无权操作该门店订单'};
  await assert.rejects(storeAccessMiddleware(ctx,()=>enforceOrderStoreOwnership(ctx,
    async()=>assert.fail('跨经销商开单应在路由层拦截'))),denial);
  await assert.rejects(sales.create(ctx),denial);
  assert.equal(lookup.mock.callCount(),2);
  assert.deepEqual(lookup.mock.calls[0].arguments[0].where,{store_id:'STORE_B',is_deleted:0,status:1});
});

test('purchase request query and submission do not require purchaser role', () => {
  const requestListRoute = purchaseRouter.stack.find(layer => layer.path === '/request-list');
  const createRequestRoute = purchaseRouter.stack.find(layer => layer.path === '/create-request');
  assert.deepEqual(requestListRoute.stack.map(handler => handler.name), ['getRequestList']);
  assert.deepEqual(createRequestRoute.stack.map(handler => handler.name), ['createRequest']);
});

test('采购审批进入统一流程，供应商维护仍拦截普通店员', async () => {
  const approveRoute = purchaseRouter.stack.find(layer => layer.path === '/approve-request/:requestId');
  const createSupplierRoute = purchaseRouter.stack.find(layer => layer.path === '/supplier' && layer.methods.includes('POST'));
  assert.deepEqual(approveRoute.stack,[purchase.approveRequest]);
  assert.equal(createSupplierRoute.stack.length, 2);
  const ctx=context('/api/v1/purchase/supplier','POST');
  await assert.rejects(createSupplierRoute.stack[0](ctx,async()=>assert.fail('店员不应进入供应商维护')),{status:403});
  ctx.state.user.roles=['purchaser'];
  let allowed=false;
  await createSupplierRoute.stack[0](ctx,async()=>{allowed=true;});
  assert.equal(allowed,true);
});

for (const crossStore of [true,false]) test(crossStore ? '采购审批拒绝跨店单据' : '采购角色没有本节点待办时拒绝审批并回滚',async t=>{
  const ctx=context('/api/v1/purchase/approve-request/R1','POST');
  Object.assign(ctx.state.user,{staffId:7,roles:['purchaser'],accessibleStoreIds:['STORE_A']});
  ctx.params={requestId:'R1'};
  ctx.request.body={status:'approved'};
  const items=[{product_id:'P',quantity:1}];
  const request={request_id:'R1',applicant_staff_id:5,status:'pending',items,
    store_id:crossStore?'STORE_B':'STORE_A'};
  const rollback=t.mock.fn(async()=>{});
  const tx={LOCK:{UPDATE:'UPDATE'},rollback,commit:async()=>assert.fail('不得提交审批')};
  const begin=t.mock.method(models.sequelize,'transaction',async()=>tx);
  t.mock.method(models.PurchaseRequest,'findByPk',async()=>request);
  t.mock.method(models.PurchaseRequestItem,'findAll',async()=>items);
  t.mock.method(models.Inbound,'findOne',async()=>null);
  t.mock.method(models.Staff,'findByPk',async()=>({staff_id:5}));
  t.mock.method(models.Store,'findByPk',async()=>({distributor_id:'D'}));
  t.mock.method(models.ApprovalFlowInstance,'findOne',async()=>({
    instance_id:'I',status:'pending',current_node_index:2,resubmit_count:1
  }));
  const task=t.mock.method(models.ApprovalTask,'findOne',async()=>null);
  await assert.rejects(purchase.approveRequest(ctx),{status:403,
    message:crossStore?'无权访问该门店采购数据':'当前账号不是该节点的待审批人'});
  assert.equal(begin.mock.callCount(),crossStore?0:1);
  assert.equal(rollback.mock.callCount(),crossStore?0:1);
  if (!crossStore) assert.deepEqual(task.mock.calls[0].arguments[0].where,{
    instance_id:'I',assignee_staff_id:7,status:'pending',node_index:2,round_no:1
  });
});
