const { ApprovalFlowDefinition, Staff, Store, sequelize } = require('../../models');
const { startInstance } = require('./service');
const { generateUUID } = require('../../utils');

async function types(ctx) {
  const flows = await ApprovalFlowDefinition.findAll({
    where: { business_type: 'store_demand', status: 'published' },
    attributes: ['flow_code', 'name'], order: [['flow_code', 'DESC']]
  });
  const user = ctx.state.user;
  const allowed = (user.accessibleStoreIds || []).map(String);
  const { Op } = require('sequelize');
  const stores = allowed.length ? await Store.findAll({
    where: { status: 1, is_deleted: 0, ...(allowed.includes('*') ? {} : { store_id: { [Op.in]: allowed } }) },
    attributes: ['store_id', 'name'], order: [['name', 'ASC']]
  }) : [];
  ctx.body = { types: flows.map(flow => ({ code: flow.flow_code, name: flow.name })), stores, defaultStoreId: user.storeId || null };
}

async function submit(ctx) {
  const body = ctx.request.body || {};
  const flowCode = String(body.flowCode || '').trim();
  const requestedStoreId = String(body.storeId || '').trim();
  const description = String(body.description || '').trim();
  const quantity = body.quantity == null || body.quantity === '' ? undefined : Number(body.quantity);
  const expectedDate = String(body.expectedDate || '').trim();
  if (!description || description.length > 500) ctx.throw(400, '请填写1至500字的需求说明');
  if (quantity !== undefined && (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 999999)) ctx.throw(400, '请输入有效的需求数量');
  if (expectedDate && (!/^\d{4}-\d{2}-\d{2}$/.test(expectedDate)
    || Number.isNaN(Date.parse(expectedDate)) || new Date(expectedDate).toISOString().slice(0, 10) !== expectedDate)) ctx.throw(400, '期望到货日期无效');
  const user = ctx.state.user;
  const allowed = (user.accessibleStoreIds || []).map(String);
  const instance = await sequelize.transaction(async transaction => {
    const [flow, staff] = await Promise.all([
      ApprovalFlowDefinition.findOne({ where: { flow_code: flowCode, business_type: 'store_demand', status: 'published' }, transaction }),
      Staff.findOne({ where: { staff_id: user.staffId, status: 1, is_deleted: 0 }, transaction })
    ]);
    if (!flow || !staff) ctx.throw(400, '需求类型或员工已停用，请刷新后重试');
    const storeId = requestedStoreId || String(user.storeId || staff.store_id || (allowed.length === 1 && allowed[0] !== '*' ? allowed[0] : ''));
    if (!storeId) ctx.throw(400, '账号未配置所属门店，请联系管理员');
    if (!allowed.includes('*') && !allowed.includes(storeId)) ctx.throw(403, '无权为该门店提报需求');
    const store = await Store.findOne({ where: { store_id: storeId, status: 1, is_deleted: 0 }, transaction });
    if (!store) ctx.throw(400, '所属门店不存在或已停用，请联系管理员');
    return startInstance({ flowId: flow.definition_id, businessType: 'store_demand', businessId: generateUUID(),
      subjectStaffId: staff.staff_id, storeId, distributorId: store.distributor_id,
      title: `${flow.name} · ${store.name}`, summary: description,
      payload: { demandType: flow.name, storeName: store.name, description, quantity, expectedDate: expectedDate || undefined }
    }, user, transaction);
  });
  ctx.body = { instanceId: instance.instance_id, status: instance.status };
}

module.exports = { types, submit };
