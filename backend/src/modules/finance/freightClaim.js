const { Op } = require('sequelize');
const { sequelize, FreightRecord, Store, Order } = require('../../models');
const { required } = require('./prepaidExpenseLedger');
const { accountFor, openPeriod, select } = require('./freightReconciliation');
const { unitsForUser } = require('./freightAttribution');
const { canAccessDistributor, distributorWhere } = require('../../utils/distributorScope');
const { recordBusinessAction } = require('../../utils/businessActionLog');

async function applyClaim(ctx, assignment, freightId) {
  const user = ctx.state.user;
  const body = ctx.request.body || {};
  const id = required(freightId, 32, '运费记录');
  const data = await sequelize.transaction(async transaction => {
    const account = await accountFor(ctx, transaction);
    const freight = await FreightRecord.findOne({
      where: { freight_id: id, prepaid_account_id: account.account_id, source_type: 'platform_bill', status: 'active' },
      transaction, lock: transaction.LOCK.UPDATE
    });
    if (!freight) ctx.throw(404, '待认领运费不存在');
    await openPeriod(ctx, account, freight.business_date.slice(0, 7), transaction);
    const storeIds = user.accessibleStoreIds || [];
    if (!assignment) {
      const allowedStore = freight.store_id && (storeIds.includes('*') || storeIds.includes(freight.store_id));
      const allowedUnit = freight.attribution_unit_id && (await unitsForUser(user, transaction))
        .some(unit => unit.unit_id === freight.attribution_unit_id);
      if (!allowedStore && !allowedUnit) ctx.throw(403, '无权处理该归属单位运费');
    }
    const allowed = assignment ? ['unclaimed', 'assigned', 'disputed', 'transfer_requested'] : ['assigned'];
    if (!allowed.includes(freight.claim_status)) ctx.throw(409, '运费归属状态已变化，请刷新后重试');
    const previous = { status: freight.claim_status, storeId: freight.store_id, unitId: freight.attribution_unit_id };
    let patch;
    if (assignment) {
      if (Boolean(body.storeId) === Boolean(body.unitId)) ctx.throw(400, '请选择一个门店或费用归属单位');
      if (body.unitId) {
        const [unit] = await select(`SELECT unit_id, unit_name FROM T_FREIGHT_ATTRIBUTION_UNIT
          WHERE unit_id = :unitId AND distributor_id = :distributorId AND status = 'active'`,
        { unitId: required(body.unitId, 32, '归属单位'), distributorId: account.distributor_id }, transaction);
        if (!unit) ctx.throw(403, '归属单位不可用或不属于本账户');
        patch = { store_id: null, store_name: null,
          attribution_unit_id: unit.unit_id, attribution_unit_name: unit.unit_name, claim_status: 'assigned' };
      } else {
        const store = await Store.findByPk(required(body.storeId, 32, '归属门店'), { transaction });
        if (!store || store.is_deleted || store.distributor_id !== account.distributor_id ||
            !canAccessDistributor(user, store.distributor_id)) ctx.throw(403, '门店与运费账户不属于同一经销商');
        patch = { store_id: store.store_id, store_name: store.name,
          attribution_unit_id: null, attribution_unit_name: null, claim_status: 'assigned' };
      }
    } else {
      if (!['claim', 'dispute', 'request_transfer'].includes(body.action)) ctx.throw(400, '归属操作无效');
      const statuses = { claim: 'claimed', dispute: 'disputed', request_transfer: 'transfer_requested' };
      patch = { claim_status: statuses[body.action] };
      if (body.action === 'claim') {
        if (!['sales', 'after_sales', 'other'].includes(body.purpose)) ctx.throw(400, '请选择门店经营或售后费用用途');
        patch.purpose = body.purpose;
        if (body.orderNo) {
          if (!freight.store_id) ctx.throw(409, '请先确认订单所在门店');
          const order = await Order.findOne({
            where: { order_no: required(body.orderNo, 64, '销售订单号'), store_id: freight.store_id, is_deleted: 0 },
            attributes: ['order_id', 'order_no', 'order_status'], transaction
          });
          if (!order || !['已归档', 'archived', 'completed'].includes(order.order_status)) {
            ctx.throw(409, '请选择本门店已归档订单');
          }
          patch.linked_order_id = order.order_id;
          patch.linked_order_no = order.order_no;
        }
      }
    }
    const comment = body.reason ? required(body.reason, 255, '备注')
      : ['disputed', 'transfer_requested'].includes(patch.claim_status) ? required(body.reason, 255, '处理原因') : '';
    await freight.update(patch, { transaction });
    await recordBusinessAction({
      businessType: 'freight', businessId: id, businessNo: freight.source_no, action: patch.claim_status,
      user, fromStatus: previous.status, toStatus: patch.claim_status, comment,
      detail: { fromStoreId: previous.storeId, toStoreId: freight.store_id,
        fromUnitId: previous.unitId, toUnitId: freight.attribution_unit_id, purpose: freight.purpose,
        linkedOrderNo: freight.linked_order_no }, transaction
    });
    return { freightId: id, claimStatus: freight.claim_status };
  });
  return data;
}

async function change(ctx, assignment) {
  ctx.body = { code: 0, data: await applyClaim(ctx, assignment, ctx.params.freightId) };
}

async function batch(ctx, assignment) {
  const freightIds = ctx.request.body?.freightIds;
  if (!Array.isArray(freightIds) || !freightIds.length || freightIds.length > 50) {
    ctx.throw(400, '每批请选择 1 至 50 条运费');
  }
  const ids = [...new Set(freightIds.map(id => required(id, 32, '运费记录')))];
  const results = [];
  for (const id of ids) {
    try {
      results.push({ ...(await applyClaim(ctx, assignment, id)), ok: true });
    } catch (error) {
      if (!error.status || error.status >= 500) throw error;
      results.push({ freightId: id, ok: false, message: error.message });
    }
  }
  ctx.body = { code: 0, data: results };
}

async function listAssigned(ctx) {
  const user = ctx.state.user;
  const stores = user.accessibleStoreIds || [];
  const page = Number(ctx.query.page || 1);
  if (!Number.isSafeInteger(page) || page < 1 || page > 1000000) ctx.throw(400, '分页参数无效');
  const where = { ...distributorWhere(user), source_type: 'platform_bill', claim_status: 'assigned', status: 'active' };
  const unitIds = (await unitsForUser(user)).map(row => row.unit_id);
  where[Op.or] = [
    { store_id: stores.includes('*') ? { [Op.ne]: null } : { [Op.in]: stores } },
    { attribution_unit_id: { [Op.in]: unitIds } }
  ];
  const result = await FreightRecord.findAndCountAll({
    where, limit: 30, offset: (page - 1) * 30, order: [['business_date', 'DESC'], ['freight_id', 'DESC']],
    attributes: ['freight_id', 'prepaid_account_id', 'store_name', 'attribution_unit_name', 'express_no', 'business_date', 'actual_cents'],
    raw: true
  });
  ctx.body = { code: 0, data: { list: result.rows, total: result.count } };
}

module.exports = {
  listAssigned, assign: ctx => change(ctx, true), handle: ctx => change(ctx, false),
  batchAssign: ctx => batch(ctx, true), batchHandle: ctx => batch(ctx, false)
};
