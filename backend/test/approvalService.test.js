const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  normalizeFlowConfig,
  getApprovalStoreIds,
  canReadApprovalStore,
  resolveApprovers
} = require('../src/modules/approval/service');
const M = require('../src/models');

test('直属上级跨公司按节点范围核实明确授权，缺授权不放行', async t => {
  const transaction = { marker: 'approval-transaction' };
  const subject = {staff_id:47,status:1,is_deleted:0,store_id:'HOME',distributor_id:'DIST001',supervisor_staff_id:4};
  const supervisor = {staff_id:4,status:1,is_deleted:0,distributor_id:'DIST001',role_code:'admin',Roles:[]};
  let company = true, store = true;
  t.mock.method(M.Staff,'findByPk',async()=>subject);
  t.mock.method(M.Staff,'findAll',async options=>{
    assert.equal(options.where.status,1); assert.equal(options.where.is_deleted,0);
    return supervisor.status===1 && !supervisor.is_deleted ? [supervisor] : [];
  });
  t.mock.method(M.StaffDistributorPermission,'findAll',async options=>{
    assert.equal(options.transaction,transaction); assert.equal(options.where.distributor_id,'DIST002');
    return company ? [{staff_id:4}] : [];
  });
  t.mock.method(M.StaffStorePermission,'findAll',async options=>{
    assert.equal(options.transaction,transaction); assert.equal(options.where.store_id,'ORDER_STORE');
    return store ? [{staff_id:4}] : [];
  });
  const instance={subject_staff_id:47,store_id:'ORDER_STORE',distributor_id:'DIST002'};
  const node=scope=>({name:'直属上级审批',approvers:[{type:'direct_supervisor',scope}]});
  assert.deepEqual(await resolveApprovers(node('subject_store'),instance,transaction),[4]);
  company=false;
  await assert.rejects(resolveApprovers(node('subject_store'),instance,transaction),/未解析到可用审批人/);
  company=true; store=false;
  await assert.rejects(resolveApprovers(node('subject_store'),instance,transaction),/未解析到可用审批人/);
  assert.deepEqual(await resolveApprovers(node('subject_distributor'),instance,transaction),[4]);
  await assert.rejects(resolveApprovers(node('subject_store'),{...instance,store_id:null},transaction),/未解析到可用审批人/);
  store=true; supervisor.status=0;
  await assert.rejects(resolveApprovers(node('subject_store'),instance,transaction),/未解析到可用审批人/);
  supervisor.status=1; supervisor.is_deleted=1;
  await assert.rejects(resolveApprovers(node('subject_store'),instance,transaction),/未解析到可用审批人/);
  supervisor.is_deleted=0; subject.supervisor_staff_id=null;
  await assert.rejects(resolveApprovers(node('subject_store'),instance,transaction),/未解析到可用审批人/);
});

test('审批流程配置支持串行签批和或签', () => {
  const config = normalizeFlowConfig({
    nodes: [
      { name: '店长审批', signMode: 'serial', approvers: [{ type: 'store_manager' }] },
      { name: '财务或签', signMode: 'or', approvers: [{ type: 'role', roleCode: 'finance', scope: 'subject_distributor' }] }
    ]
  });

  assert.equal(config.nodes[0].signMode, 'serial');
  assert.equal(config.nodes[1].signMode, 'or');
  assert.equal(config.nodes[1].approvers[0].scope, 'subject_distributor');
});

test('审批流程配置拒绝空节点和未知审批人类型', () => {
  assert.throws(() => normalizeFlowConfig({ nodes: [] }), /至少需要一个审批节点/);
  assert.throws(() => normalizeFlowConfig({ nodes: [{ approvers: [{ type: 'unknown' }] }] }), /审批人类型不支持/);
});

test('通用审批允许申请人进入审批人任务', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/modules/approval/service.js'), 'utf8');
  assert.doesNotMatch(source, /id !== Number\(instance\.applicant_staff_id\)/);
});

test('explicit store permission remains valid across distributor ownership', async t => {
  const subject = {
    staff_id: 14,
    status: 1,
    is_deleted: 0,
    store_id: 'D023000',
    distributor_id: 'DIST002',
    toJSON() { return { ...this }; }
  };
  const crossDistributorAdmin = {
    staff_id: 47,
    status: 1,
    is_deleted: 0,
    role_code: 'admin',
    distributor_id: 'DIST001',
    Roles: [{ role_code: 'admin' }]
  };
  t.mock.method(M.Staff, 'findByPk', async () => subject);
  t.mock.method(M.StaffStorePermission, 'findAll', async () => [{ staff_id: 47 }]);
  t.mock.method(M.Staff, 'findAll', async () => [crossDistributorAdmin]);

  const ids = await resolveApprovers({
    name: 'transfer receipt',
    signMode: 'or',
    approvers: [{ type: 'store_staff', scope: 'subject_store' }]
  }, {
    subject_staff_id: 14,
    store_id: 'D023000',
    distributor_id: 'DIST002'
  });

  assert.deepEqual(ids, [47]);
});

test('店长审批严格使用门店配置的店长，不按经销商角色猜测', async t => {
  const subject = {
    staff_id: 14,
    status: 1,
    is_deleted: 0,
    store_id: 'D023000',
    distributor_id: 'DIST002',
    toJSON() { return { ...this }; }
  };
  t.mock.method(M.Staff, 'findByPk', async () => subject);
  t.mock.method(M.Store, 'findByPk', async () => ({ manager_staff_id: 3 }));
  t.mock.method(M.Staff, 'findAll', async () => [{
    staff_id: 3,
    status: 1,
    is_deleted: 0,
    distributor_id: 'DIST001',
    role_code: 'boss',
    Roles: []
  }]);

  const ids = await resolveApprovers({
    name: '店长审批',
    signMode: 'or',
    approvers: [{ type: 'store_manager', scope: 'subject_store' }]
  }, {
    subject_staff_id: 14,
    store_id: 'D023000',
    distributor_id: 'DIST002'
  });

  assert.deepEqual(ids, [3]);
});

test('门店未配置店长时不回退到其他门店的经理', async t => {
  const subject = { status: 1, is_deleted: 0, store_id: 'D023000', distributor_id: 'DIST002', toJSON() { return { ...this }; } };
  t.mock.method(M.Staff, 'findByPk', async () => subject);
  t.mock.method(M.Store, 'findByPk', async () => ({ manager_staff_id: null }));
  await assert.rejects(resolveApprovers({ name: '店长审批', signMode: 'or', approvers: [{ type: 'store_manager' }] }, {
    subject_staff_id: 14,
    store_id: 'D023000',
    distributor_id: 'DIST002'
  }), /未解析到可用审批人/);
});

test('经销商范围角色审批使用员工的经销商授权，不使用员工所属经销商', async t => {
  const subject = { status: 1, is_deleted: 0, store_id: 'D023000', distributor_id: 'DIST002', toJSON() { return { ...this }; } };
  t.mock.method(M.Staff, 'findByPk', async () => subject);
  t.mock.method(M.Staff, 'findAll', async () => [{
    staff_id: 7,
    status: 1,
    is_deleted: 0,
    distributor_id: 'DIST001',
    role_code: 'finance',
    Roles: []
  }]);
  t.mock.method(M.StaffDistributorPermission, 'findAll', async () => [{ staff_id: 7 }]);

  const ids = await resolveApprovers({
    name: '财务审批',
    signMode: 'or',
    approvers: [{ type: 'role', roleCode: 'finance', scope: 'subject_distributor' }]
  }, {
    subject_staff_id: 14,
    store_id: 'D023000',
    distributor_id: 'DIST002'
  });

  assert.deepEqual(ids, [7]);
});

test('distributor-scoped role remains limited to its distributor', async t => {
  const subject = {
    staff_id: 14,
    status: 1,
    is_deleted: 0,
    store_id: 'D023000',
    distributor_id: 'DIST002',
    toJSON() { return { ...this }; }
  };
  t.mock.method(M.Staff, 'findByPk', async () => subject);
  t.mock.method(M.StaffStorePermission, 'findAll', async () => []);
  t.mock.method(M.Staff, 'findAll', async () => [{
    staff_id: 47,
    status: 1,
    is_deleted: 0,
    role_code: 'admin',
    distributor_id: 'DIST001',
    Roles: [{ role_code: 'admin' }]
  }]);
  t.mock.method(M.StaffDistributorPermission, 'findAll', async () => []);

  await assert.rejects(resolveApprovers({
    name: 'distributor approval',
    signMode: 'or',
    approvers: [{ type: 'role', roleCode: 'admin', scope: 'subject_distributor' }]
  }, {
    subject_staff_id: 14,
    store_id: 'D023000',
    distributor_id: 'DIST002'
  }));
});

test('店长审批范围只包含已分配管理门店', () => {
  const manager = { roles: ['manager'], accessibleStoreIds: ['STORE_1', 'STORE_2'] };
  assert.deepEqual(getApprovalStoreIds(manager), ['STORE_1', 'STORE_2']);
  assert.equal(canReadApprovalStore(manager, 'STORE_1'), true);
  assert.equal(canReadApprovalStore(manager, 'STORE_3'), false);
  assert.deepEqual(getApprovalStoreIds({ roles: ['admin'], accessibleStoreIds: ['STORE_1'] }), ['STORE_1']);
  assert.deepEqual(getApprovalStoreIds({ roles: ['finance'], accessibleStoreIds: ['STORE_1'] }), ['STORE_1']);
  assert.equal(getApprovalStoreIds({ roles: ['boss'], accessibleStoreIds: ['STORE_1'] }), null);
  assert.deepEqual(
    getApprovalStoreIds({ roles: ['manager', 'finance'], accessibleStoreIds: ['STORE_1'] }),
    ['STORE_1']
  );
});

test('本人店长节点自动跳过，单节点需求直接通过，采购继续下一节点', async t => {
  const { startInstance } = require('../src/modules/approval/service');
  const approver = { staff_id: 8, store_id: 'S', distributor_id: 'D', name: '店长', status: 1, is_deleted: 0 };
  const product = { staff_id: 3, distributor_id: 'D' };
  const managerNode = { name: '店长审批', approvers: [{ type: 'store_manager' }] };
  let nodes = [managerNode];
  let tasks = [];
  const logs = [];
  t.mock.method(M.ApprovalFlowDefinition, 'findOne', async ({ where }) => ({
    definition_id: 'FLOW', flow_code: where.flow_code, business_type: where.business_type,
    version: 3, config_json: JSON.stringify({ nodes })
  }));
  t.mock.method(M.Staff, 'findByPk', async () => approver);
  t.mock.method(M.Staff, 'findAll', async ({ where }) => [approver, product]
    .filter(staff => where.staff_id[require('sequelize').Op.in].includes(staff.staff_id)));
  t.mock.method(M.Store, 'findByPk', async () => ({ manager_staff_id: 8 }));
  t.mock.method(M.ApprovalFlowInstance, 'create', async values => ({
    ...values, async update(fields) { Object.assign(this, fields); }
  }));
  t.mock.method(M.ApprovalActionLog, 'create', async values => logs.push(values.action));
  t.mock.method(M.ApprovalTask, 'bulkCreate', async values => { tasks = values; });
  const actor = { staffId: 8, name: '店长', accessibleStoreIds: ['S'], distributorId: 'D' };
  const input = { businessId: 'DOC', storeId: 'S', distributorId: 'D', subjectStaffId: 8 };
  const demand = await startInstance({ ...input, flowCode: 'store_demand_stock', businessType: 'store_demand' }, actor, {});
  assert.equal(demand.status, 'approved');
  assert.deepEqual(logs, ['submit', 'skip_store_manager']);
  assert.equal(tasks.length, 0);
  nodes = [managerNode, { name: '产品审批', approvers: [{ type: 'fixed_user', staffId: 3 }] }];
  const purchase = await startInstance({ ...input, flowCode: 'purchase_request', businessType: 'purchase_request',
    payload: { managedBusiness: true } }, actor, {});
  assert.equal(purchase.current_node_index, 1);
  assert.equal(tasks[0].assignee_staff_id, 3);
});

test('定金退款的财务申请人取单据店长，门店员工取档案店长', async t => {
  const { startInstance } = require('../src/modules/approval/service');
  let roles = [{ role_code: 'finance' }];
  const applicant = { staff_id: 4, store_id: 'HOME', distributor_id: 'D', status: 1, is_deleted: 0,
    role_code: 'staff', async getRoles() { return roles; } };
  t.mock.method(M.ApprovalFlowDefinition, 'findOne', async () => ({
    definition_id: 'FLOW', flow_code: 'deposit_refund', business_type: 'deposit_refund',
    version: 1, config_json: JSON.stringify({ nodes: [{ name: '店长审批', approvers: [{ type: 'store_manager' }] }] })
  }));
  t.mock.method(M.Staff, 'findByPk', async () => applicant);
  t.mock.method(M.Staff, 'findAll', async ({ where }) => where.staff_id[require('sequelize').Op.in]
    .map(staff_id => ({ staff_id, distributor_id: 'D' })));
  t.mock.method(M.Store, 'findByPk', async id => ({ manager_staff_id: id === 'WAREHOUSE' ? 3 : 44 }));
  t.mock.method(M.ApprovalFlowInstance, 'create', async values => ({
    ...values, async update(fields) { Object.assign(this, fields); }
  }));
  t.mock.method(M.ApprovalActionLog, 'create', async () => {});
  const tasks = t.mock.method(M.ApprovalTask, 'bulkCreate', async () => {});
  const actor = { staffId: 4, accessibleStoreIds: ['WAREHOUSE'] };
  const input = { businessId: 'DR1', flowCode: 'deposit_refund', businessType: 'deposit_refund', storeId: 'WAREHOUSE' };
  const finance = await startInstance(input, actor, {});
  assert.equal(JSON.parse(finance.definition_snapshot_json).managerStoreId, 'WAREHOUSE');
  assert.equal(tasks.mock.calls[0].arguments[0][0].assignee_staff_id, 3);
  roles = [];
  const staff = await startInstance({ ...input, businessId: 'DR2' }, actor, {});
  assert.equal(JSON.parse(staff.definition_snapshot_json).managerStoreId, 'HOME');
  assert.equal(tasks.mock.calls[1].arguments[0][0].assignee_staff_id, 44);
});
