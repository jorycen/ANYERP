const { randomUUID } = require('node:crypto');
const { Op, QueryTypes } = require('sequelize');
const { sequelize, FreightRecord, OrderSupplement, Store } = require('../../models');
const { shipment } = require('./freightService');
const { appendEntry, dateOnly, required, toCents } = require('./prepaidExpenseLedger');
const { canAccessDistributor } = require('../../utils/distributorScope');
const { unitsForUser } = require('./freightAttribution');

const paymentModes = ['prepaid', 'employee_advance', 'company_direct', 'collect'];
const purposes = ['purchase', 'purchase_return', 'transfer', 'sales', 'after_sales', 'marketing', 'other'];

function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

function normalize(value, purpose) {
  if (value === null) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('运费格式有误');
  const cents = toCents(value.amount);
  if (cents <= 0) fail('运费金额须大于零');
  const paymentMode = value.paymentMode;
  if (!paymentModes.includes(paymentMode)) fail('请选择运费支付方式');
  const actualPurpose = purpose || value.purpose;
  if (!purposes.includes(actualPurpose)) fail('请选择运费用途');
  return {
    amount: (cents / 100).toFixed(2),
    platformId: required(value.platformId, 32, '配送平台'),
    expressNo: String(value.expressNo || '').trim(),
    businessDate: dateOnly(value.businessDate),
    paymentMode,
    accountId: paymentMode === 'prepaid' ? required(value.accountId, 32, '预付账户') : null,
    purpose: actualPurpose,
    remark: value.remark ? required(value.remark, 255, '备注') : ''
  };
}

async function postFreight({ freight, sourceType, sourceId, sourceNo, store, user, transaction }) {
  if (!store?.distributor_id) fail('运费门店缺少有效经销商归属');
  const shipping = await shipment({ ...freight, transaction });
  const operator = String(user.staffId ?? user.id ?? '');
  if (freight.paymentMode === 'prepaid') {
    const [account] = await sequelize.query(
      'SELECT account_id, distributor_id, platform_id FROM T_PREPAID_EXPENSE_ACCOUNT WHERE account_id = :id FOR UPDATE',
      { replacements: { id: freight.accountId }, type: QueryTypes.SELECT, transaction }
    );
    if (!account || account.distributor_id !== store.distributor_id ||
        account.platform_id !== shipping.freight_platform_id ||
        !canAccessDistributor(user, store.distributor_id)) fail('预付账户与运费门店或配送平台不匹配', 403);
  }
  if (shipping.express_no) {
    const existing = await FreightRecord.findOne({
      where: {
        platform_id: shipping.freight_platform_id,
        express_no: shipping.express_no,
        status: 'active',
        [Op.or]: [{ distributor_id: store.distributor_id }, ...(store.store_id ? [{ store_id: store.store_id }] : [])]
      }, transaction, lock: transaction.LOCK.UPDATE
    });
    if (existing) fail('该平台运单已有生效运费，请核对原记录', 409);
    if (sourceType === 'sales_order' && await OrderSupplement.findOne({
      where: { order_id: sourceId, is_deleted: 0, freight_platform_id: shipping.freight_platform_id, express_no: shipping.express_no },
      transaction
    })) fail('本订单已有同运单销售运费补录', 409);
  }
  const freightId = randomUUID().replaceAll('-', '');
  const record = await FreightRecord.create({
    freight_id: freightId,
    source_type: sourceType,
    source_id: sourceId,
    source_no: sourceNo,
    store_id: store.store_id,
    store_name: store.name,
    attribution_unit_id: store.unit_id,
    attribution_unit_name: store.unit_name,
    distributor_id: store.distributor_id,
    amount: freight.amount,
    platform_id: shipping.freight_platform_id,
    platform_name: shipping.freight_platform_name,
    express_no: shipping.express_no,
    business_date: freight.businessDate,
    payment_mode: freight.paymentMode,
    prepaid_account_id: freight.accountId,
    purpose: freight.purpose,
    remark: freight.remark,
    status: 'active',
    create_user: operator,
    update_user: operator
  }, { transaction });
  if (freight.paymentMode === 'prepaid') {
    await appendEntry({
      accountId: freight.accountId,
      eventKey: `freight:${freightId}:initial`,
      type: 'consumption',
      amount: freight.amount,
      sourceType: 'freight',
      sourceId: freightId,
      businessDate: freight.businessDate,
      reason: sourceType === 'sales_order' ? '销售订单归档运费' : '独立运费单生效',
      operator
    }, {
      transaction,
      authorize(account) {
        if (account.distributor_id !== store.distributor_id ||
          account.platform_id !== shipping.freight_platform_id ||
          !canAccessDistributor(user, store.distributor_id)) fail('预付账户与运费门店或配送平台不匹配', 403);
      }
    });
  }
  return record;
}

async function archiveOrderFreight(order, user, transaction) {
  if (!order.shipment_freight) return;
  const freight = normalize(order.shipment_freight, 'sales');
  const store = await Store.findByPk(order.store_id, { transaction });
  return postFreight({
    freight, sourceType: 'sales_order', sourceId: order.order_id, sourceNo: order.order_no,
    store, user, transaction
  });
}

async function createIndependent(ctx) {
  const body = ctx.request.body || {};
  const user = ctx.state.user;
  if (Boolean(body.storeId) === Boolean(body.unitId)) ctx.throw(400, '请选择一个归属门店或单位');
  const storeId = body.storeId ? required(body.storeId, 32, '归属门店') : null;
  const unitId = body.unitId ? required(body.unitId, 32, '归属单位') : null;
  const requestId = required(body.requestId, 32, '运费登记请求标识');
  if (!/^[a-f0-9]{32}$/i.test(requestId)) ctx.throw(400, '运费登记请求标识无效');
  const storeIds = user.accessibleStoreIds || [];
  if (storeId && !storeIds.includes('*') && !storeIds.includes(storeId)) ctx.throw(403, '无权登记该门店运费');
  const freight = normalize(body);
  const data = await sequelize.transaction(async transaction => {
    const store = storeId ? await Store.findByPk(storeId, { transaction, lock: transaction.LOCK.UPDATE })
      : (await unitsForUser(user, transaction)).find(unit => unit.unit_id === unitId);
    if (!store || store.is_deleted || !canAccessDistributor(user, store.distributor_id)) {
      ctx.throw(403, '门店不可用或超出权限范围');
    }
    const existing = await FreightRecord.findOne({
      where: { source_type: 'independent', source_id: requestId }, transaction, lock: transaction.LOCK.UPDATE
    });
    if (existing) {
      const same = existing.store_id === storeId && existing.attribution_unit_id === unitId && existing.status === 'active' &&
        toCents(existing.amount) === toCents(freight.amount) && existing.platform_id === freight.platformId &&
        (existing.express_no || '') === freight.expressNo && existing.business_date === freight.businessDate &&
        existing.payment_mode === freight.paymentMode && existing.prepaid_account_id === freight.accountId &&
        existing.purpose === freight.purpose && (existing.remark || '') === freight.remark;
      if (!same) ctx.throw(409, '运费登记请求标识已用于其他内容');
      return existing;
    }
    return postFreight({
      freight, sourceType: 'independent', sourceId: requestId, sourceNo: requestId,
      store, user, transaction
    });
  });
  ctx.body = { code: 0, data };
}

module.exports = { archiveOrderFreight, createIndependent, normalize };
