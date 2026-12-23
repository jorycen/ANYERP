const { Op } = require('sequelize');
const {
  sequelize,
  Staff,
  Store,
  Role,
  StaffStorePermission,
  StaffDistributorPermission,
  ApprovalFlowDefinition,
  ApprovalFlowInstance,
  ApprovalTask,
  ApprovalActionLog
} = require('../../models');
const { generateUUID } = require('../../utils');

const APPROVER_TYPES = new Set([
  'fixed_user',
  'store_manager',
  'store_staff',
  'direct_supervisor',
  'role'
]);

function parseJson(value, fallback = {}) {
  if (value && typeof value === 'object') return value;
  try { return value ? JSON.parse(value) : fallback; } catch (error) { return fallback; }
}

const routes = require('./applicantRoutes');
function normalizeFlowConfig(config) {
  const input = parseJson(config, {});
  const nodes = Array.isArray(input.nodes) ? input.nodes : [];
  if (nodes.length === 0) throw new Error('审批流程至少需要一个审批节点');
  return {
    ...(input.applicantRoutes===undefined ? {} : {applicantRoutes:routes.validate(input.applicantRoutes)}),
    nodes: nodes.map((node, index) => {
      const signMode = node.signMode || node.sign_mode || 'serial';
      if (!['serial', 'or'].includes(signMode)) throw new Error(`第${index + 1}个节点的签批方式无效`);
      const approvers = Array.isArray(node.approvers) ? node.approvers : [];
      if (approvers.length === 0) throw new Error(`第${index + 1}个审批节点未配置审批人`);
      approvers.forEach(rule => {
        if (!APPROVER_TYPES.has(rule.type)) throw new Error(`审批人类型不支持：${rule.type}`);
        if (rule.type === 'fixed_user' && !rule.staffId && !rule.staff_id) throw new Error('指定人员审批必须填写员工');
        if (rule.type === 'fixed_user' && (!Number.isSafeInteger(Number(rule.staffId || rule.staff_id)) || Number(rule.staffId || rule.staff_id) <= 0)) throw new Error('指定审批人员工ID无效');
        if (rule.scope && !['subject_store', 'subject_distributor'].includes(rule.scope)) throw new Error('审批范围无效');
        if (rule.type === 'role' && !rule.roleCode && !rule.role_code) throw new Error('角色审批必须填写角色');
      });
      return {
        name: String(node.name || `审批节点${index + 1}`).trim(),
        signMode,
        approvers: approvers.map(rule => ({
          type: rule.type,
          staffId: rule.staffId || rule.staff_id || undefined,
          roleCode: rule.roleCode || rule.role_code || undefined,
          scope: rule.scope || 'subject_store'
        }))
      };
    })
  };
}

function nextInstanceNo() {
  return `AP${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
}

function asStaffId(value) {
  return value === undefined || value === null || value === '' ? null : Number(value);
}

function getApprovalStoreIds(user = {}) {
  const roles = user.roles || user.roleCode || [];
  const normalizedRoles = Array.isArray(roles)
    ? roles.map(role => String(role || '').trim().toLowerCase()).filter(Boolean)
    : String(roles || '').split(',').map(role => role.trim().toLowerCase()).filter(Boolean);
  // 只有 BOSS 是系统全局范围；admin、财务及其他经销商级账号仍必须受
  // auth middleware 生成的 accessibleStoreIds 限制，避免审批列表/详情放大到全系统。
  if (normalizedRoles.includes('boss')) return null;
  const storeIds = Array.isArray(user.accessibleStoreIds)
    ? [...new Set(user.accessibleStoreIds.map(value => String(value || '').trim()).filter(Boolean))]
    : [];
  return storeIds.includes('*') ? null : storeIds;
}

function getApprovalStoreWhere(user = {}) {
  const storeIds = getApprovalStoreIds(user);
  if (storeIds === null) return null;
  return { store_id: storeIds.length ? { [Op.in]: storeIds } : '__NO_STORE__' };
}

function canReadApprovalStore(user = {}, storeId, businessType = '', distributorId = null) {
  const storeIds = getApprovalStoreIds(user);
  if (storeIds === null) return true;
  if (!storeId && distributorId) return require('../../utils/distributorScope').canAccessDistributor(user, distributorId);
  return Boolean(storeId) && storeIds.includes(String(storeId));
}

function assertApprovalStoreVisible(user = {}, storeId) {
  if (!canReadApprovalStore(user, storeId)) throw new Error('无权访问该门店的审批记录');
}

async function getSubject(subjectStaffId, transaction) {
  const subject = await Staff.findByPk(subjectStaffId, { transaction });
  if (!subject || subject.status !== 1 || subject.is_deleted) throw new Error('审批主题员工不存在或已停用');
  return subject;
}

async function resolveRule(rule, subject, transaction) {
  const type = rule.type;
  if (type === 'store_staff') {
    if (!subject.store_id) return [];
    const rows = await StaffStorePermission.findAll({ where: { store_id: subject.store_id }, attributes: ['staff_id'], order: [['staff_id', 'ASC']], transaction });
    return rows.map(row => Number(row.staff_id));
  }
  if (type === 'store_manager') {
    if (!subject.store_id) return [];
    // 门店设置的店长是审批责任人的唯一来源。不能在同一经销商下
    // 按 manager 角色或门店权限猜测，否则会把订单分配给其他门店店长。
    const store = await Store.findByPk(subject.store_id, {
      attributes: ['manager_staff_id'],
      transaction
    });
    const managerStaffId = Number(store?.manager_staff_id || 0);
    return managerStaffId > 0 ? [managerStaffId] : [];
  }
  if (type === 'direct_supervisor') return subject.supervisor_staff_id ? [Number(subject.supervisor_staff_id)] : [];
  if (type === 'fixed_user') return rule.staffId ? [Number(rule.staffId)] : [];

  const roleCode = String(rule.roleCode || '').trim();
  const scope = rule.scope || 'subject_store';
  const roleUsers = await Staff.findAll({
    where: {
      status: 1,
      is_deleted: 0,
      ...(subject.distributor_id && roleCode !== 'boss' && scope !== 'subject_distributor'
        ? { distributor_id: subject.distributor_id }
        : {})
    },
    include: [{ model: Role, as: 'Roles', where: { role_code: roleCode, status: 1 }, attributes: ['role_code'], through: { attributes: [] }, required: false }],
    attributes: ['staff_id', 'role_code'],
    order: [['staff_id', 'ASC']],
    transaction
  });
  let ids = roleUsers.filter(row => row.role_code === roleCode || (row.Roles || []).some(role => role.role_code === roleCode)).map(row => Number(row.staff_id));
  if (scope === 'subject_store') {
    if (!subject.store_id) return [];
    const permissions = await StaffStorePermission.findAll({
      where: { staff_id: ids.length ? { [Op.in]: ids } : [], store_id: subject.store_id },
      attributes: ['staff_id'],
      transaction
    });
    ids = permissions.map(row => Number(row.staff_id));
  } else if (scope === 'subject_distributor') {
    if (!subject.distributor_id) return [];
    if (roleCode === 'boss') return ids;
    const permissions = await StaffDistributorPermission.findAll({
      where: { staff_id: ids.length ? { [Op.in]: ids } : [], distributor_id: subject.distributor_id },
      attributes: ['staff_id'],
      transaction
    });
    ids = permissions.map(row => Number(row.staff_id));
  }
  return ids;
}

async function resolveApprovers(node, instance, transaction, { allowEmpty = false } = {}) {
  const employee = await getSubject(instance.subject_staff_id, transaction);
  const subject = { ...(employee.toJSON ? employee.toJSON() : employee),
    ...(instance.store_id !== undefined ? { store_id: instance.store_id } : {}),
    ...(instance.distributor_id ? { distributor_id: instance.distributor_id } : {}) };
  const ids = [];
  const fixedUserIds = new Set();
  const explicitlyAuthorizedStoreIds = new Set();
  const supervisorStoreIds = new Set();
  const supervisorDistributorIds = new Set();
  for (const rule of node.approvers || []) {
    if (rule.type === 'fixed_user' && rule.staffId) fixedUserIds.add(Number(rule.staffId));
    const target = rule.type==='store_manager' && instance.managerStoreId!==undefined
      ? {...subject,store_id:instance.managerStoreId} : subject;
    const resolvedIds = await resolveRule(rule, target, transaction);
    if (rule.type === 'direct_supervisor') {
      const scopeIds = rule.scope === 'subject_distributor' ? supervisorDistributorIds : supervisorStoreIds;
      resolvedIds.forEach(id => scopeIds.add(Number(id)));
    }
    const usesExplicitStorePermission = ['store_staff', 'store_manager'].includes(rule.type)
      || (rule.type === 'role' && ['subject_store', 'subject_distributor'].includes(rule.scope || 'subject_store'));
    if (usesExplicitStorePermission) {
      resolvedIds.forEach(id => explicitlyAuthorizedStoreIds.add(Number(id)));
    }
    ids.push(...resolvedIds);
  }
  const candidates = ids.length ? await Staff.findAll({
    where: { staff_id: { [Op.in]: [...new Set(ids)] }, status: 1, is_deleted: 0 },
    include: [{ model: Role, as: 'Roles', attributes: ['role_code'], through: { attributes: [] }, required: false }],
    transaction
  }) : [];
  // 直属上级关系只确定候选人；跨公司时仍须核实该候选人的明确授权。
  // 门店范围同时要求公司与该门店授权，不能用其他公司的主归属替代授权。
  const crossSupervisorIds = candidates.filter(staff =>
    subject.distributor_id && String(staff.distributor_id) !== String(subject.distributor_id)
    && (supervisorStoreIds.has(Number(staff.staff_id)) || supervisorDistributorIds.has(Number(staff.staff_id)))
  ).map(staff => Number(staff.staff_id));
  const authorizedSupervisorIds = new Set();
  if (crossSupervisorIds.length) {
    const companyPermissions = await StaffDistributorPermission.findAll({
      where: { staff_id: { [Op.in]: crossSupervisorIds }, distributor_id: subject.distributor_id },
      attributes: ['staff_id'], transaction
    });
    const companyIds = new Set(companyPermissions.map(row => Number(row.staff_id)));
    const storePermissions = subject.store_id && crossSupervisorIds.some(id => supervisorStoreIds.has(id))
      ? await StaffStorePermission.findAll({
        where: { staff_id: { [Op.in]: crossSupervisorIds }, store_id: subject.store_id },
        attributes: ['staff_id'], transaction
      }) : [];
    const storeIds = new Set(storePermissions.map(row => Number(row.staff_id)));
    crossSupervisorIds.forEach(id => {
      if (companyIds.has(id) && (supervisorDistributorIds.has(id) || storeIds.has(id))) authorizedSupervisorIds.add(id);
    });
  }
  const eligible = candidates
    .filter(staff => fixedUserIds.has(Number(staff.staff_id))
      || explicitlyAuthorizedStoreIds.has(Number(staff.staff_id))
      || authorizedSupervisorIds.has(Number(staff.staff_id))
      || !subject.distributor_id
      || staff.distributor_id === subject.distributor_id
      || staff.role_code === 'boss'
      || (staff.Roles || []).some(role => role.role_code === 'boss'))
    .map(staff => Number(staff.staff_id))
    .filter(id => id);
  const unique = [...new Set(ids)].filter(id => eligible.includes(id));
  if (!unique.length && !allowEmpty) throw new Error(`审批节点“${node.name}”未解析到可用审批人，请检查门店店长、直属上级或角色范围配置`);
  return unique;
}

async function writeLog(instanceId, taskId, action, actor, comment, detail, transaction) {
  return ApprovalActionLog.create({
    log_id: generateUUID(),
    instance_id: instanceId,
    task_id: taskId || null,
    action,
    actor_staff_id: actor.staffId,
    actor_name: actor.name,
    comment: comment || '',
    detail_json: detail ? JSON.stringify(detail) : null
  }, { transaction });
}

async function completeBusinessApproval(instance, transaction, actor, comment = '') {
  if (parseJson(instance.payload_json, {}).managedBusiness) return;
  if (instance.business_type === 'expense') {
    const { applyExpenseApproval } = require('../finance/expenseService');
    await applyExpenseApproval(instance, transaction, actor, 'approved', comment);
    return;
  }
  if (instance.business_type === 'payable_settlement') {
    const { applyPayableSettlementApproval } = require('../finance/payableController');
    await applyPayableSettlementApproval(instance, transaction, actor, 'approved', comment);
    return;
  }
  if (instance.business_type !== 'sn_change') return;
  const { applySnChangeApplication } = require('../inventory/snChangeApplication');
  await applySnChangeApplication(instance, transaction, actor);
}

async function rejectBusinessApproval(instance, transaction, actor, comment = '') {
  if (parseJson(instance.payload_json, {}).managedBusiness) return;
  if (instance.business_type === 'expense') {
    const { applyExpenseApproval } = require('../finance/expenseService');
    await applyExpenseApproval(instance, transaction, actor, 'rejected', comment);
    return;
  }
  if (instance.business_type !== 'payable_settlement') return;
  const { applyPayableSettlementApproval } = require('../finance/payableController');
  await applyPayableSettlementApproval(instance, transaction, actor, 'rejected', comment);
}

async function createNodeTasks(instance, config, nodeIndex, roundNo, transaction, actor = null, completionComment = '') {
  const node = config.nodes[nodeIndex];
  if (!node) {
    await instance.update({ status: 'approved', completed_time: new Date(), update_time: new Date() }, { transaction });
    await completeBusinessApproval(instance, transaction, actor, completionComment);
    return;
  }
  const requester = Number(instance.applicant_staff_id);
  const managerRules = node.approvers.filter(rule => rule.type === 'store_manager');
  const remainingRules = node.approvers.filter(rule => rule.type !== 'store_manager');
  const canSkipManager = managerRules.length && (config.skipApplicantStoreManager || roundNo > 0);
  const managed = parseJson(instance.payload_json, {}).managedBusiness;
  let activeNode = node;
  if (canSkipManager && (remainingRules.length || config.nodes[nodeIndex + 1] || !managed || instance.business_type==='sale_share')) {
    const managerIds = await resolveApprovers({ ...node, approvers: managerRules }, {subject_staff_id:instance.subject_staff_id,store_id:instance.store_id,distributor_id:instance.distributor_id,managerStoreId:config.managerStoreId}, transaction, { allowEmpty: true });
    if (!managerIds.length || managerIds.includes(requester)) {
      await writeLog(instance.instance_id, null, 'skip_store_manager', actor || { staffId: requester },
        managerIds.length ? '发起人本人是所属门店店长，跳过店长审批' : '发起人所属门店无可用店长，跳过店长审批',
        { nodeIndex, nodeName: node.name, staffId: requester }, transaction);
      if (!remainingRules.length) {
        return createNodeTasks(instance, config, nodeIndex + 1, roundNo, transaction, actor, completionComment);
      }
      activeNode = { ...node, approvers: remainingRules };
    }
  }
  const assigneeIds = await resolveApprovers(activeNode, {subject_staff_id:instance.subject_staff_id,store_id:instance.store_id,distributor_id:instance.distributor_id,managerStoreId:config.managerStoreId}, transaction);
  const rows = assigneeIds.map((staffId, index) => ({
    task_id: generateUUID(),
    instance_id: instance.instance_id,
    node_index: nodeIndex,
    node_name: node.name,
    sign_mode: node.signMode,
    round_no: roundNo,
    task_order: index,
    assignee_staff_id: staffId,
    status: node.signMode === 'or' || index === 0 ? 'pending' : 'waiting'
  }));
  await ApprovalTask.bulkCreate(rows, { transaction });
  await instance.update({ current_node_index: nodeIndex, status: 'pending', update_time: new Date() }, { transaction });
}

async function startInstance(input, actor, transaction) {
  const flow = await ApprovalFlowDefinition.findOne({
    where: {
      status: 'published',
      ...(input.flowId ? { definition_id: input.flowId } : { flow_code: input.flowCode }),
      ...(input.businessType ? { business_type: input.businessType } : {})
    },
    order: [['version', 'DESC']],
    transaction
  });
  if (!flow) throw new Error('没有找到已发布的审批流程');
  const definition = normalizeFlowConfig(routes.configFor(flow,parseJson(flow.config_json)));
  const config = routes.select(definition,input.historical ? null : actor.staffId);
  const subjectStaffId = asStaffId(input.subjectStaffId) || Number(actor.staffId);
  const subject = await getSubject(subjectStaffId, transaction);
  if (!input.historical && config.nodes.some(n=>n.approvers.some(r=>r.type==='store_manager'))) {
    const applicant=Number(actor.staffId)===Number(subjectStaffId)?subject:await getSubject(actor.staffId,transaction);
    config.managerStoreId=applicant.store_id || null;
    if (flow.business_type === 'deposit_refund' && input.storeId) {
      const roles = await applicant.getRoles({ attributes: ['role_code'], transaction });
      const roleCodes = [applicant.role_code, ...roles.map(role => role.role_code)];
      if (roleCodes.some(code => ['admin', 'boss', 'finance'].includes(code))) config.managerStoreId = input.storeId;
    }
  }
  if (!input.payload?.managedBusiness && actor.distributorId && subject.distributor_id !== actor.distributorId && !actor.roles?.includes('boss')) {
    throw new Error('审批主题员工不在当前经销商范围内');
  }
  const storeId = input.storeId !== undefined ? input.storeId : subject.store_id;
  if (storeId) {
    assertApprovalStoreVisible(actor, storeId);
  }
  if (!config.nodes[input.initialNodeIndex || 0]) throw new Error('历史审批阶段与流程配置不匹配');
  if (!input.businessId) throw new Error('业务单据ID不能为空');
  const instance = await ApprovalFlowInstance.create({
    instance_id: generateUUID(),
    instance_no: nextInstanceNo(),
    definition_id: flow.definition_id,
    definition_version: flow.version,
    business_type: flow.business_type,
    business_id: String(input.businessId),
    title: String(input.title || flow.name).slice(0, 255),
    summary: String(input.summary || '').slice(0, 1000),
    applicant_staff_id: Number(actor.staffId),
    subject_staff_id: subject.staff_id,
    distributor_id: input.distributorId || subject.distributor_id,
    store_id: input.storeId !== undefined ? input.storeId : subject.store_id,
    current_node_index: 0,
    status: 'pending',
    resubmit_count: 0,
    payload_json: input.payload === undefined ? null : JSON.stringify(input.payload),
    definition_snapshot_json: JSON.stringify({ ...config, skipApplicantStoreManager: !input.initialNodeIndex && !input.historical })
  }, { transaction });
  await writeLog(instance.instance_id, null, 'submit', actor, input.comment, { flowCode: flow.flow_code, version: flow.version }, transaction);
  await createNodeTasks(instance, { ...config, skipApplicantStoreManager: !input.initialNodeIndex && !input.historical }, input.initialNodeIndex || 0, 0, transaction, actor);
  return instance;
}

async function getConfiguredFlowNodeApprovers({ flowCode, businessType, subjectStaffId, nodeIndex = 0, transaction = null }) {
  const flow = await ApprovalFlowDefinition.findOne({
    where: { flow_code: flowCode, business_type: businessType, status: 'published' },
    order: [['version', 'DESC']],
    transaction
  });
  if (!flow) return null;
  const config = routes.select(normalizeFlowConfig(routes.configFor(flow,parseJson(flow.config_json))),subjectStaffId);
  const node = config.nodes[Number(nodeIndex)];
  if (!node) return [];
  return resolveApprovers(node, { subject_staff_id: subjectStaffId }, transaction);
}

async function assertConfiguredFlowApprover(options, actor, message = '当前账号不是该审批节点的审批人') {
  const approverIds = await getConfiguredFlowNodeApprovers(options);
  if (approverIds === null) throw Object.assign(new Error('审批流程未配置或已停用，请在审批中心发布流程'), { status: 409 });
  if (!approverIds.includes(Number(actor?.staffId))) {
    const error = new Error(message);
    error.status = 403;
    throw error;
  }
}

async function createInstance(input, actor) {
  return sequelize.transaction(transaction => startInstance(input, actor, transaction));
}

async function actionInstance(instanceId, action, comment, actor, options = {}) {
  if (!['approve', 'reject'].includes(action)) throw new Error('审批动作无效');
  if (action === 'reject' && !String(comment || '').trim()) throw new Error('拒绝时必须填写审批意见');
  const execute = async transaction => {
    const instance = await ApprovalFlowInstance.findByPk(instanceId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!instance) throw new Error('审批实例不存在');
    const managedWithoutStore = options.managedBusiness && !instance.store_id && actor.approvalDistributorId
      && String(actor.approvalDistributorId) === String(instance.distributor_id);
    if (!managedWithoutStore && !canReadApprovalStore(actor, instance.store_id, instance.business_type, instance.distributor_id)) throw new Error('无权访问该门店的审批记录');
    if (parseJson(instance.payload_json, {}).managedBusiness && !options.managedBusiness) throw new Error('该审批必须通过业务审批入口处理');
    if (instance.status !== 'pending') throw new Error('该审批实例当前不可处理');
    const task = await ApprovalTask.findOne({
      where: { instance_id: instanceId, round_no: instance.resubmit_count, assignee_staff_id: actor.staffId, status: 'pending', node_index: instance.current_node_index },
      order: [['task_order', 'ASC']],
      transaction,
      lock: transaction.LOCK.UPDATE
    });
    if (!task) throw new Error('当前账号没有该审批节点的待办任务');
    if (options.batchExpected && options.batchExpected !== require('./batchApproval').instanceToken(instance, task)) {
      throw new Error('审批状态已变化，请刷新后重新勾选');
    }
    const now = new Date();
    await task.update({ status: action === 'approve' ? 'approved' : 'rejected', action, comment: comment || '', acted_time: now }, { transaction });
    await writeLog(instanceId, task.task_id, action, actor, comment, { nodeIndex: task.node_index, roundNo: instance.resubmit_count }, transaction);

    // 销售订单负毛利审批被拒绝时立即结束，由业务模块把订单退回草稿。
    // 审批通过仍按流程定义继续流转，最终节点通过后由业务模块完成归档。
    if (options.stopAfterAction) {
      await ApprovalTask.update({ status: 'cancelled', acted_time: now }, {
        where: {
          instance_id: instanceId,
          status: { [Op.in]: ['pending', 'waiting'] }
        },
        transaction
      });
      await instance.update({ status: 'cancelled', completed_time: now, update_time: now }, { transaction });
      return instance;
    }

    if (action === 'reject') {
      // OR签节点任一审批人拒绝即终止该审批实例，剩余待办在此处统一取消。
      await rejectBusinessApproval(instance, transaction, actor, comment);
      await ApprovalTask.update({ status: 'cancelled', acted_time: now }, { where: { instance_id: instanceId, status: { [Op.in]: ['waiting', 'pending'] } }, transaction });
      await instance.update({ status: 'rejected', completed_time: now, update_time: now }, { transaction });
      return instance;
    }

    if (task.sign_mode === 'serial') {
      const nextTask = await ApprovalTask.findOne({ where: { instance_id: instanceId, round_no: instance.resubmit_count, node_index: task.node_index, status: 'waiting' }, order: [['task_order', 'ASC']], transaction });
      if (nextTask) {
        await nextTask.update({ status: 'pending' }, { transaction });
        return instance;
      }
    } else {
      await ApprovalTask.update({ status: 'cancelled', acted_time: now }, { where: { instance_id: instanceId, round_no: instance.resubmit_count, node_index: task.node_index, status: 'pending' }, transaction });
    }

    const config = parseJson(instance.definition_snapshot_json, {});
    await createNodeTasks(instance, config, Number(instance.current_node_index) + 1, instance.resubmit_count, transaction, actor, comment);
    return instance;
  };
  return options.transaction ? execute(options.transaction) : sequelize.transaction(execute);
}

async function resubmitInstance(instanceId, input, actor) {
  return sequelize.transaction(async transaction => {
    const instance = await ApprovalFlowInstance.findByPk(instanceId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!instance) throw new Error('审批实例不存在');
    if (instance.business_type === 'monthly_indicator_evidence') throw new Error('请从日常工作台重新上传证明');
    if (parseJson(instance.payload_json, {}).managedBusiness) throw new Error('请从原业务单据修改并重新提交');
    if (['freight_bill_difference', 'freight_month_exception'].includes(instance.business_type)) {
      throw new Error('请回到运费业务页面重新发起审批');
    }
    if (!canReadApprovalStore(actor, instance.store_id, instance.business_type, instance.distributor_id)) throw new Error('无权访问该门店的审批记录');
    if (Number(instance.applicant_staff_id) !== Number(actor.staffId)) throw new Error('只有申请人可以重新提交');
    if (instance.status !== 'rejected') throw new Error('只有已拒绝的审批可以重新提交');
    const roundNo = Number(instance.resubmit_count || 0) + 1;
    await instance.update({
      status: 'pending',
      current_node_index: 0,
      resubmit_count: roundNo,
      title: input.title ? String(input.title).slice(0, 255) : instance.title,
      summary: input.summary !== undefined ? String(input.summary).slice(0, 1000) : instance.summary,
      payload_json: input.payload === undefined ? instance.payload_json : JSON.stringify(input.payload),
      completed_time: null,
      update_time: new Date()
    }, { transaction });
    await createNodeTasks(instance, parseJson(instance.definition_snapshot_json, {}), 0, roundNo, transaction, actor);
    if (instance.business_type === 'payable_settlement') {
      const { applyPayableSettlementApproval } = require('../finance/payableController');
      await applyPayableSettlementApproval(instance, transaction, actor, 'resubmitted', input.comment || '');
    }
    await writeLog(instanceId, null, 'resubmit', actor, input.comment, { roundNo }, transaction);
    return instance;
  });
}

module.exports = {
  APPROVER_TYPES,
  normalizeFlowConfig,
  resolveApprovers,
  parseJson,
  createInstance,
  startInstance,
  getConfiguredFlowNodeApprovers,
  assertConfiguredFlowApprover,
  actionInstance,
  resubmitInstance,
  getApprovalStoreIds,
  getApprovalStoreWhere,
  canReadApprovalStore,
  assertApprovalStoreVisible
};
