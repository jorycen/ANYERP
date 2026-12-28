const M = require('../../models');
const { Op } = require('sequelize');
const S = require('./service');

// Business modules own their effects; this layer owns snapshots, tasks and votes.
const registry = {
  sales_component_recovery: { model: 'NonPurchaseReceipt', id: 'receipt_id', no: 'receipt_no', states: ['pending'], extra: { source_type: 'SALES_COMPONENT_RECOVERY' }, module: '../inventory/nonPurchaseReceipt', handler: 'review', param: 'receiptId' },
  gift_receipt: { model: 'NonPurchaseReceipt', id: 'receipt_id', no: 'receipt_no', states: ['pending'], extra: { source_type: 'GIFT' }, module: '../inventory/nonPurchaseReceipt', handler: 'review', param: 'receiptId' },
  purchase_request: { model: 'PurchaseRequest', id: 'request_id', no: 'request_no', states: ['pending'], module: '../purchase/controller', handler: 'approveRequest', param: 'requestId', actionKey: 'status', past: true },
  product_application: { model: 'ProductApplication', id: 'application_id', no: 'application_no', states: ['pending'], module: '../product/controller', handler: 'reviewProductApplication', param: 'applicationId', past: true },
  sales_return: { model: 'SalesReturnRequest', id: 'return_id', no: 'return_no', states: ['pending'], module: '../sales/controller', handler: 'reviewSalesReturn', param: 'returnId', past: true, stages: ['pending_store', 'pending_duan', 'pending_deng', 'pending_li'] },
  deposit_refund: { model: 'DepositRefund', id: 'refund_id', no: 'refund_no', states: ['pending'], module: '../sales/controller', handler: 'reviewDepositRefund', param: 'refundId', past: true, stages: ['pending_store', 'pending_deng', 'pending_li'] },
  return_stock: { model: 'ReturnStock', id: 'return_id', no: 'return_no', states: ['pending'], module: '../inventory/controller', handler: 'approveReturn', bodyId: 'returnId', past: true },
  resource_claim: { model: 'ResourceRightChangeOrder', id: 'change_id', no: 'change_order_no', status: 'approval_status', states: ['pending_finance'], module: '../inventory/resourceRights', handler: 'reviewClaim', param: 'changeId' },
  sales_cash_rebate_claim: { model: 'SalesCashRebateClaim', id: 'claim_id', no: 'claim_no', status: 'status', states: ['pending_finance'], module: '../inventory/resourceRights', handler: 'reviewSalesCashRebateClaim', param: 'claimId' },
  profit_adjustment: { model: 'PerformanceProfitAdjustment', id: 'adjustment_id', no: 'adjustment_no', states: ['pending_finance', 'pending_admin'], module: '../report/profitAdjustmentController', handler: 'approveProfitAdjustment', reject: 'rejectProfitAdjustment', param: 'adjustmentId' },
  manufacturer_rebate_confirmation: { model: 'RebateEstimate', id: 'estimate_id', no: 'sales_order_no', status: 'status', states: ['pending_confirmation'], module: '../finance/rebateController', handler: 'reviewManufacturerRebateConfirmation', param: 'estimateId' },
  subsidy_receivable_adjustment: { model: 'SubsidyReceivableAdjustment', id: 'adjustment_id', states: ['PENDING'], module: '../finance/controller', handler: 'reviewSubsidyAdjustment', param: 'id' },
  expense_performance_allocation: { model: 'ExpensePerformanceAllocation', id: 'allocation_id', no: 'allocation_no', states: ['pending_finance', 'pending_admin'], module: '../finance/expenseAccountingController', handler: 'reviewExpensePerformanceAllocation', param: 'allocationId' },
  purchase_expense: { model: 'Expense', id: 'expense_id', no: 'expense_no', states: ['pending_approval'], extra: { [Op.or]: [{ source_type: { [Op.ne]: 'expense' } }, { source_type: { [Op.is]: null } }] }, module: '../finance/controller', handler: 'reviewExpense', param: 'id', past: true },
  sales_order_negative_gross_profit: { model: 'Order', id: 'order_id', no: 'order_no', status: 'order_status', states: ['pending_store_approval', 'pending_approval', 'pending_distributor_approval'], module: '../sales/controller', handler: 'approve', reject: 'reject', param: 'orderId' },
  // Retained only so legacy managed approval instances stay hidden from the
  // generic approval center. New transfer operations do not call this runtime.
  inventory_transfer: { model: 'Transfer', id: 'transfer_id', no: 'transfer_no', states: ['pending'], store: 'from_store_id', manual: '/inventory/transfer', retired: true },
  inventory_transfer_receipt: { model: 'Transfer', id: 'transfer_id', no: 'transfer_no', states: ['out_confirmed'], store: 'to_store_id', manual: '/inventory/transfer', retired: true },
  inventory_batch: { model: 'InventoryBatchApplication', id: 'application_id', no: 'application_no', states: ['pending'], module: '../inventory/batchMaintenance', handler: 'reviewBatchApplication', param: 'applicationId' },
  sale_resource_reward: { model: 'ResourceRightChangeOrder', id: 'change_id', no: 'change_order_no', status: 'approval_status', states: ['pending_manager_review'], extra: { change_reason: 'SALE_RESOURCE_TASK', resource_type: { [Op.in]: ['EDU_SUBSIDY', 'SALES_REPORT'] } }, module: '../inventory/resourceRights', handler: 'reviewSaleResourceTask', param: 'changeId' },
  sale_share: { model: 'ResourceRightChangeOrder', id: 'change_id', no: 'change_order_no', status: 'approval_status', states: ['pending_manager_review'], extra: { change_reason: 'SALE_RESOURCE_TASK', resource_type: { [Op.notIn]: ['EDU_SUBSIDY', 'SALES_REPORT'] } }, module: '../inventory/resourceRights', handler: 'reviewSaleResourceTask', param: 'changeId' }
};

function pending(type, row) {
  const d = registry[type];
  if (d.extra?.source_type && row.source_type !== d.extra.source_type) return false;
  return d.states.includes(row[d.status || 'status']) && !row.is_deleted
    && !(type === 'sale_resource_reward' && !['EDU_SUBSIDY', 'SALES_REPORT'].includes(row.resource_type))
    && !(type === 'sale_share' && ['EDU_SUBSIDY', 'SALES_REPORT'].includes(row.resource_type))
    && !(type === 'purchase_expense' && row.source_type === 'expense');
}
function legacyIndex(type, row) {
  const d = registry[type];
  if (d.stages) return Math.max(0, d.stages.indexOf(row.approval_stage === 'pending_distributor' ? 'pending_li' : row.approval_stage));
  return row.status === 'pending_admin' || row.order_status === 'pending_distributor_approval' ? 1 : 0;
}
async function context(type, row, transaction, directory) {
  const d = registry[type];
  let storeId = row[d.store || 'store_id'] || null;
  let staffId = row.applicant_staff_id || row.create_staff_id || row.applicant_id;
  const deposit = type === 'deposit_refund' ? await M.DepositOrder.findByPk(row.deposit_id, { transaction }) : null;
  if (type === 'deposit_refund') storeId = deposit?.store_id;
  if (type === 'resource_claim') storeId = (await M.ProductSn.findByPk(row.sn_id, { transaction }))?.store_id;
  if (['sale_share', 'sale_resource_reward'].includes(type)) storeId = (await M.Order.findByPk(row.related_sale_order_id, { transaction }))?.store_id;
  if (type === 'subsidy_receivable_adjustment') {
    const detail = await M.DailyStatementDetail.findByPk(row.detail_id, { transaction });
    storeId = detail ? (await M.DailyStatement.findByPk(detail.statement_id, { transaction }))?.store_id : null;
  }
  if (!staffId) {
    const name = row.create_user || row.apply_user || row.applicant_name;
    const identifiers = [{ name }, { phone: name }];
    if (/^[1-9]\d*$/.test(String(name || '')) && Number.isSafeInteger(Number(name))) identifiers.push({ staff_id: Number(name) });
    const matches = name ? await M.Staff.findAll({ where: { [Op.or]: identifiers }, limit: 2, transaction }) : [];
    if (matches.length === 1) staffId = matches[0].staff_id;
  }
  if (!staffId) throw Object.assign(new Error('无法唯一确认历史单据申请人，请补全申请人员工信息'), { status: 409 });
  const employee = directory?.staff.get(String(staffId)) || await M.Staff.findByPk(staffId, { transaction });
  if (!employee) throw Object.assign(new Error('审批申请人员工记录不存在'), { status: 409 });
  if (type === 'product_application' && !storeId) storeId = employee.store_id;
  const store = storeId ? directory?.stores.get(String(storeId)) || await M.Store.findByPk(storeId, { transaction }) : null;
  return { subject_staff_id: Number(staffId), store_id: storeId || null, store_name: store?.name || '', distributor_id: store?.distributor_id || row.distributor_id || row.applicant_distributor_id || employee.distributor_id, employee, depositStatus: deposit?.status };
}
function visible(user, info) {
  const { canAccessDistributor } = require('../../utils/distributorScope');
  return info.store_id ? S.canReadApprovalStore(user, info.store_id) : canAccessDistributor(user, info.distributor_id);
}
async function latest(type, row, transaction) {
  return M.ApprovalFlowInstance.findOne({ where: { business_type: type, business_id: String(row[registry[type].id]) }, order: [['create_time', 'DESC']], transaction, ...(transaction ? { lock: transaction.LOCK.UPDATE } : {}) });
}
async function begin(type, row, transaction, { historical = false } = {}) {
  // 调拨已明确改为业务确认流程，不再创建通用审批实例；
  // 保留 registry 仅用于兼容历史审批记录和查询隔离。
  if (registry[type]?.retired) return null;
  if (!pending(type, row)) return null;
  const previous = await latest(type, row, transaction);
  if (previous?.status === 'pending') return previous;
  const info = await context(type, row, transaction);
  const employee = info.employee;
  const instance = await S.startInstance({ flowCode: type, businessType: type, businessId: row[registry[type].id],
    subjectStaffId: info.subject_staff_id, storeId: info.store_id, distributorId: info.distributor_id,
    initialNodeIndex: historical ? legacyIndex(type, row) : 0, historical,
    title: `${row[registry[type].no] || row[registry[type].id]}`, summary: row.reason || row.remark || '',
    payload: { managedBusiness: true, businessNo: row[registry[type].no] || '', manualPath: registry[type].manual || null,
      ...(type === 'deposit_refund' && !historical ? { depositStatusBeforeRefund: info.depositStatus } : {}),
      ...(type === 'sale_resource_reward' ? { resource_type: row.resource_type, sn_code: row.sn_code,
        related_sale_order_id: row.related_sale_order_id, change_amount: row.change_amount,
        reward_snapshot_json: row.reward_snapshot_json, attachment_url: row.attachment_url } : {}) }
  }, { staffId: employee.staff_id, name: employee.name, roles: [], accessibleStoreIds: info.store_id ? [info.store_id] : [], distributorId: info.distributor_id }, transaction);
  if (type==='sale_share' && instance.status==='approved' && !historical) {
    const done={approval_status:'completed',reviewer_staff_id:null,reviewer_name:'系统',
      review_time:new Date(),review_comment:'无需店长审核',remark:'晒单已完成，已跳过店长审核'};
    const [changed]=await M.ResourceRightChangeOrder.update(done,{where:{change_id:row.change_id,
      change_reason:'SALE_RESOURCE_TASK',approval_status:'pending_manager_review'},transaction});
    if (changed!==1) throw new Error('晒单任务状态发生变化，请重新提交');
    row.set(done);
  }
  return instance;
}

// Must be called with the business row locked, inside its existing transaction.
async function advance(ctx, type, row, transaction, action, comment = '') {
  if (!transaction) throw new Error('审批必须与业务变更使用同一事务');
  if (!['approve', 'approved', 'reject', 'rejected'].includes(action)) ctx.throw(400, '审批动作无效');
  if (!pending(type, row)) ctx.throw(409, '单据已处理，请刷新后重试');
  await require('./batchApproval').assertBusiness(ctx, type, row, transaction);
  const info = await context(type, row, transaction);
  if (!visible(ctx.state.user, info)) ctx.throw(403, '无权审批该门店或经销商的单据');
  let instance = await latest(type, row, transaction);
  if (instance && instance.status !== 'pending') ctx.throw(409, '审批已处理，需从原单据重新提交');
  if (!instance) instance = await begin(type, row, transaction, { historical: true });
  const task = await M.ApprovalTask.findOne({ where: { instance_id: instance.instance_id, assignee_staff_id: ctx.state.user.staffId, status: 'pending', node_index: instance.current_node_index, round_no: instance.resubmit_count }, transaction });
  if (!task) ctx.throw(403, '当前账号不是该节点的待审批人');
  // Generic service handles store-less documents using their distributor scope here.
  const actor = { ...ctx.state.user, approvalDistributorId: info.distributor_id };
  instance = await S.actionInstance(
    instance.instance_id,
    ['approve', 'approved'].includes(action) ? 'approve' : 'reject',
    comment,
    actor,
    {
      transaction,
      managedBusiness: true,
      stopAfterAction: type === 'sales_order_negative_gross_profit'
        && ['reject', 'rejected'].includes(action)
    }
  );
  ctx.state.businessApproval = {
    status: instance.status,
    instanceId: instance.instance_id,
    currentNodeIndex: Number(instance.current_node_index),
    returnedToDraft: type === 'sales_order_negative_gross_profit' && instance.status === 'cancelled'
  };
  if (instance.status === 'pending') {
    ctx.body = { code: 0, status: 'pending', message: '本次审批已记录，等待其他审批人或下一节点', data: { instanceId: instance.instance_id } };
    return false;
  }
  return true;
}

async function dispatch(ctx, type, id, action, comment) {
  const d = registry[type];
  if (!d || !['approve', 'reject'].includes(action)) ctx.throw(400, '审批类型或动作无效');
  if (d.manual) ctx.throw(400, '请进入调拨管理选择实物并上传凭证后确认');
  const child = Object.create(ctx);
  child.state = { ...ctx.state };
  child.params = { ...ctx.params, [d.param || 'id']: id };
  child.request = Object.create(ctx.request);
  child.request.body = { ...(ctx.request.body?.businessData || {}), [d.actionKey || 'action']: d.past ? (action === 'approve' ? 'approved' : 'rejected') : action, comment, reason: comment, ...(d.bodyId ? { [d.bodyId]: id } : {}) };
  await require(d.module)[action === 'reject' && d.reject ? d.reject : d.handler](child);
  ctx.body = child.body;
  if (child.state.businessApproval?.status === 'pending') ctx.body = { code: 0, status: 'pending', message: '本次审批已记录，等待其他审批人或下一节点' };
}

// Only the read-only inbox batches lookups. Voting still locks and rechecks the live instance.
async function inboxPage(type, rows, staffId) {
  const d = registry[type];
  const ids = rows.map(row => String(row[d.id]));
  const staffIds = [...new Set(rows.map(row => row.applicant_staff_id || row.create_staff_id || row.applicant_id).filter(Boolean))];
  const storeIds = [...new Set(rows.map(row => row[d.store || 'store_id']).filter(Boolean))];
  const [instances, staff, stores] = await Promise.all([
    M.ApprovalFlowInstance.findAll({
      where: { business_type: type, business_id: { [Op.in]: ids } },
      attributes: ['business_id', 'instance_id', 'status', 'current_node_index', 'resubmit_count', 'create_time'],
      order: [['create_time', 'DESC']]
    }),
    staffIds.length ? M.Staff.findAll({ where: { staff_id: { [Op.in]: staffIds } } }) : [],
    storeIds.length ? M.Store.findAll({ where: { store_id: { [Op.in]: storeIds } }, attributes: ['store_id', 'name', 'distributor_id'] }) : []
  ]);
  const byId = new Map();
  for (const instance of instances) {
    const id = String(instance.business_id);
    if (!byId.has(id)) byId.set(id, instance);
  }
  const current = [...byId.values()].filter(i => i.status === 'pending').map(i => ({
    instance_id: i.instance_id, node_index: i.current_node_index, round_no: i.resubmit_count
  }));
  const assigned = current.length ? await M.ApprovalTask.findAll({
    where: { assignee_staff_id: staffId, status: 'pending', [Op.or]: current },
    attributes: ['instance_id', 'node_name']
  }) : [];
  return {
    byId, assigned: new Map(assigned.map(t => [String(t.instance_id), t])),
    staff: new Map(staff.map(s => [String(s.staff_id), s])),
    stores: new Map(stores.map(s => [String(s.store_id), s]))
  };
}

async function listBusinessTasks(ctx, onlyType = null) {
  const tasks = [], issues = [];
  // 保持注册顺序。调拨等人工确认仍留在原业务页面。
  const types = Object.entries(registry).filter(([type, d]) =>
    !d.retired && (onlyType ? type === onlyType : !d.manual));
  // 限制并发，避免一个待办请求占满连接池。
  for (let i = 0; i < types.length; i += 3) {
    const group = await Promise.all(types.slice(i, i + 3).map(([type, d]) => listType(type, d)));
    for (const result of group) {
      tasks.push(...result.tasks);
      issues.push(...result.issues);
    }
  }
  async function listType(type, d) {
    const tasks = [], issues = [];
    const model = M[d.model];
    const where = { [d.status || 'status']: { [Op.in]: d.states }, ...d.extra };
    if (model.rawAttributes.is_deleted) where.is_deleted = 0;
    const storeIds = S.getApprovalStoreIds(ctx.state.user);
    const storeField = d.store || 'store_id';
    if (storeIds !== null && model.rawAttributes[storeField] && type !== 'product_application') {
      where[Op.and] = [{ [Op.or]: [{ [storeField]: { [Op.in]: storeIds } }, { [storeField]: { [Op.is]: null } }, { [storeField]: '' }] }];
    }
    let configuredFlow;
    let offset = 0;
    while (true) {
      const rows = await model.findAll({
        where,
        include: type === 'purchase_request' ? [
          { model: M.PurchaseRequestItem, as: 'items' },
          { model: M.Supplier, attributes: ['name'], required: false }
        ] : type === 'sales_return'
          ? [{ model: M.SalesReturnRequestItem, as: 'items' }]
          : type === 'deposit_refund' ? [{ model: M.DepositOrder, as: 'DepositOrder' }]
            : type === 'profit_adjustment' ? [{ model: M.PerformanceProfitAdjustmentAttachment, as: 'attachments', attributes: ['attachment_id', 'original_name', 'mime_type', 'file_size', 'create_time'] }] : undefined,
        order: [[d.id, 'ASC']],
        limit: 200,
        offset
      });
      const page = rows.length > 1 ? await inboxPage(type, rows, ctx.state.user.staffId) : null;
      for (const row of rows) {
        try {
          if (type === 'purchase_request') {
            if (row.Supplier?.name) row.setDataValue('supplier_name', row.Supplier.name);
            const notice = require('../purchase/zeroCost').zeroCostNotice(row.items || []);
            if (row.setDataValue) row.setDataValue('zero_cost_notice', notice);
            else row.zero_cost_notice = notice;
          }
          const info = await context(type, row, undefined, page);
          if (!visible(ctx.state.user, info)) continue;
          const instance = page ? page.byId.get(String(row[d.id])) : await latest(type, row);
          if (instance && instance.status !== 'pending') throw new Error('审批与业务状态不一致，请核对原单据后重新提交');
          let nodeName, canReview = false;
          if (instance?.status === 'pending') {
            const task = page ? page.assigned.get(String(instance.instance_id)) : await M.ApprovalTask.findOne({ where: { instance_id: instance.instance_id, assignee_staff_id: ctx.state.user.staffId, status: 'pending', node_index: instance.current_node_index, round_no: instance.resubmit_count } });
            canReview = Boolean(task); nodeName = task?.node_name;
          } else {
            if (configuredFlow === undefined) configuredFlow = await M.ApprovalFlowDefinition.findOne({ where: { flow_code: type, status: 'published' }, order: [['version', 'DESC']] });
            const flow = configuredFlow;
            if (!flow) throw new Error('流程未发布或已停用');
            const node = S.normalizeFlowConfig(flow.config_json).nodes[legacyIndex(type, row)];
            if (!node) throw new Error('历史审批阶段与配置不匹配，请核对流程');
            const ids = await S.resolveApprovers(node, info);
            canReview = node.signMode === 'serial' ? ids[0] === Number(ctx.state.user.staffId) : ids.includes(Number(ctx.state.user.staffId));
            nodeName = node.name;
          }
          if (canReview) tasks.push({ business_type: type, business_id: String(row[d.id]), business_no: row[d.no] || row[d.id], node_name: nodeName, instance_id: instance?.instance_id, manual_path: d.manual || null,
            row: type === 'deposit_refund' ? await require('./depositRefundDetail').approvalRow(row, true) : type === 'sales_return' ? await require('../sales/refundDisplay').salesApproval(row, true) : type === 'profit_adjustment' ? require('../report/settlementPriceCorrection').display({ ...row.toJSON(), store_name: info.store_name }, ctx.state.user) : row.toJSON() });
        } catch (error) {
          if (ctx.state.user.roles?.some(role => ['admin', 'boss'].includes(role))) issues.push({ businessType: type, message: error.message });
        }
      }
      if (rows.length < 200) break;
      offset += rows.length;
    }
    return { tasks, issues };
  }
  ctx.body = { code: 0, data: tasks, issues: [...new Map(issues.map(item => [`${item.businessType}:${item.message}`, item])).values()] };
}

let hooksInstalled = false;
function installHooks() {
  if (hooksInstalled) return;
  hooksInstalled = true;
  for (const [type, d] of Object.entries(registry)) {
    const save = async (row, options) => {
      if (!pending(type, row) || (d.extra?.source_type && row.source_type !== d.extra.source_type)) {
        if (options.transaction && d.states.includes(row.previous(d.status || 'status'))) {
          const instance = await latest(type, row, options.transaction);
          if (instance?.status === 'pending') {
            await instance.update({ status: 'cancelled', completed_time: new Date() }, { transaction: options.transaction });
            await M.ApprovalTask.update({ status: 'cancelled' }, { where: { instance_id: instance.instance_id, status: { [Op.in]: ['pending', 'waiting'] } }, transaction: options.transaction });
          }
          if (type === 'sales_return' && row.status === 'cancelled' && row.order_id) {
            await M.Order.update(
              { order_status: '已归档', update_time: new Date() },
              { where: { order_id: row.order_id, order_status: 'return_pending' }, transaction: options.transaction }
            );
          }
        }
        return;
      }
      const field = d.status || 'status';
      if (!row.isNewRecord && row.previous(field) === row[field]) return;
      // 草稿重新提交通常走非事务的独立接口。状态从草稿变为待审批时，
      // 必须立即创建新审批实例，否则撤销时被取消的旧实例会被误认为仍是当前实例。
      await begin(type, row, options.transaction || null);
    };
    M[d.model].addHook('afterSave', `approval_${type}`, save);
    M[d.model].addHook('afterBulkCreate', `approval_${type}`, async (rows, options) => {
      if (options.transaction) for (const row of rows) if (pending(type, row)) await begin(type, row, options.transaction);
    });
  }
}
async function reviewList(ctx, type) {
  if (ctx.query.scope !== 'review') return false;
  await listBusinessTasks(ctx, type);
  const rows = ctx.body.data.map(item => ({ ...item.row, approval_node_name: item.node_name, approval_instance_id: item.instance_id, can_review: true })).filter(row => {
    const q = ctx.query;
    if (q.storeId && String(row.store_id || '') !== String(q.storeId)) return false;
    if (q.expenseId && String(row.expense_id || '') !== String(q.expenseId)) return false;
    if (q.orderNo && !String(row.order_no || '').includes(q.orderNo)) return false;
    if (q.snCode && !String(row.sn_code || '').includes(q.snCode)) return false;
    return true;
  });
  const page = Math.max(1, Number(ctx.query.page) || 1), pageSize = Math.min(200, Math.max(1, Number(ctx.query.pageSize) || 20));
  ctx.body = { code: 0, data: { list: rows.slice((page - 1) * pageSize, page * pageSize), total: rows.length, page, pageSize }, issues: ctx.body.issues };
  return true;
}
module.exports = { registry, pending, legacyIndex, context, visible, begin, advance, dispatch, listBusinessTasks, reviewList, installHooks };
