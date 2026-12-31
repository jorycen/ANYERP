const M = require('../../models');
const { Op } = require('sequelize');
const { canAccessDistributor, distributorWhere } = require('../../utils/distributorScope');
const { recordCustomerRefund } = require('./salesReturnSettlement');
const { refundReason, destination } = require('../approval/depositRefundDetail');
const { originalSales, receiptLine } = require('./refundDisplay');
const { hasAnyRole } = require('../../middleware/permission');

const pending = 'customer_refund_pending';
const sale = { model: M.SalesReturnSettlement, status: 'settlement_status', id: 'return_id', amount: 'customer_refund_amount' };
const deposit = { model: M.DepositRefund, status: 'status', id: 'refund_id', amount: 'amount' };

function pendingWhere(config) {
  return { [config.status]: pending, [config.amount]: { [Op.gt]: 0 } };
}

async function approvalTimes(salesIds, depositIds, transaction) {
  const types = [['sales_return', salesIds], ['deposit_refund', depositIds]]
    .filter(([, ids]) => ids.length);
  if (!types.length) return new Map();
  const instances = await M.ApprovalFlowInstance.findAll({
    where: { status: 'approved', completed_time: { [Op.ne]: null },
      [Op.or]: types.map(([business_type, business_id]) => ({ business_type, business_id })) },
    attributes: ['business_type', 'business_id', 'completed_time'],
    order: [['completed_time', 'ASC']],
    raw: true, transaction
  });
  return new Map(instances.map(row => [`${row.business_type}:${row.business_id}`, row.completed_time]));
}

function refundDates(request, approvedAt) {
  const reviewTimes = [request?.store_review_time, request?.distributor_review_time,
    request?.deng_review_time, request?.li_review_time].filter(Boolean);
  return {
    requestedAt: request?.create_time ?? null,
    approvedAt: approvedAt ?? reviewTimes.sort((a, b) => new Date(b) - new Date(a))[0] ?? null
  };
}

function salesperson(type, source) {
  return (type === 'sales' ? source?.operator_name || source?.create_user : source?.create_user) || null;
}

async function pendingRows(ctx, transaction) {
  const stores = await M.Store.findAll({ where: distributorWhere(ctx.state.user), attributes: ['store_id', 'name', 'distributor_id'], raw: true, transaction });
  const names = new Map(stores.map(row => [row.store_id, row]));
  const storeIds = [...names.keys()];
  const [sales, deposits] = await Promise.all([
    sale.model.findAll({ transaction, where: { ...pendingWhere(sale), store_id: storeIds } }),
    deposit.model.findAll({ transaction, where: pendingWhere(deposit),
      include: [{ model: M.DepositOrder, required: true, where: { store_id: storeIds } }] })
  ]);
  const [requests, orders, approved] = await Promise.all([
    sales.length ? M.SalesReturnRequest.findAll({ transaction, where: { return_id: sales.map(row => row.return_id), store_id: storeIds } }) : [],
    sales.length ? M.Order.findAll({
      where: { order_id: sales.map(row => row.order_id), store_id: storeIds },
      attributes: ['order_id', 'store_id', 'operator_name', 'create_user'], raw: true, transaction
    }) : [],
    approvalTimes(sales.map(row => row.return_id), deposits.map(row => row.refund_id), transaction)
  ]);
  const byId = new Map(requests.map(row => [row.return_id, row]));
  const ordersById = new Map(orders.map(row => [`${row.store_id}:${row.order_id}`, row]));
  const receipts = await originalSales(sales.filter(row =>
    byId.get(row.return_id)?.refund_method === 'original' &&
    ordersById.has(`${row.store_id}:${row.order_id}`)).map(row=>row.order_id),transaction);
  const rows = [
    ...sales.filter(row=>byId.get(row.return_id)?.refund_choice !== 'no').map(row => ({ type: 'sales', id: row.return_id, storeId: row.store_id, number: row.return_no, original: row.order_no,
      salesperson: salesperson('sales', ordersById.get(`${row.store_id}:${row.order_id}`)),
      originalReceipts: byId.get(row.return_id)?.refund_method === 'original' ? receipts.get(row.order_id) || '未记录' : '',
      ...refundDates(byId.get(row.return_id), approved.get(`sales_return:${row.return_id}`)),
      store: names.get(row.store_id)?.name, distributorId: names.get(row.store_id)?.distributor_id, amount: row.customer_refund_amount,
      customer: byId.get(row.return_id)?.customer_name, method: byId.get(row.return_id)?.refund_method, destination: byId.get(row.return_id)?.refund_bank_info,
      redInvoiceRequired: false, redInvoiceStatus: row.red_invoice_status,
      invoiceFollowup: require('./invoiceEvidence').label(row.red_invoice_status) })),
    ...deposits.filter(row=>row.refund_choice !== 'no').map(row => ({ type: 'deposit', id: row.refund_id, storeId: row.DepositOrder.store_id, number: row.refund_no, original: row.DepositOrder.deposit_no,
      salesperson: salesperson('deposit', row.DepositOrder),
      originalReceipts: row.refund_method === 'original' ? receiptLine(row.DepositOrder.payment_method,row.DepositOrder.amount) : '',
      ...refundDates(row, approved.get(`deposit_refund:${row.refund_id}`)),
      store: names.get(row.DepositOrder.store_id)?.name, distributorId: names.get(row.DepositOrder.store_id)?.distributor_id,
      customer: row.DepositOrder.customer_name, amount: row.amount, method: row.refund_method, destination: row.refund_bank_info }))
  ];
  return rows;
}

async function list(ctx) {
  ctx.body = { code: 0, data: await pendingRows(ctx) };
}

async function detail(ctx) {
  const { type, id } = ctx.params;
  if (!['sales', 'deposit'].includes(type)) ctx.throw(404, '退款类型不存在');
  const isSale = type === 'sales';
  const config = isSale ? sale : deposit;
  const refund = await config.model.findOne({
    where: { ...pendingWhere(config), [config.id]: id },
    include: isSale ? [] : [{ model: M.DepositOrder, required: true }]
  });
  if (!refund) ctx.throw(404, '待付款退款单不存在或已处理');
  const store = await M.Store.findByPk(isSale ? refund.store_id : refund.DepositOrder.store_id,
    { attributes: ['name', 'distributor_id'] });
  if (!store?.distributor_id || !canAccessDistributor(ctx.state.user, store.distributor_id)) {
    ctx.throw(403, '无权查看该门店退款');
  }

  const [request, source, approved] = await Promise.all([
    isSale ? M.SalesReturnRequest.findOne({
      where: { return_id: id, order_id: refund.order_id, store_id: refund.store_id },
      include: [{ model: M.SalesReturnRequestItem, as: 'items',
        attributes: ['product_name', 'pn_code', 'sn_code', 'quantity', 'subtotal'] }]
    }) : refund,
    isSale ? M.Order.findOne({
      where: { order_id: refund.order_id, store_id: refund.store_id },
      attributes: ['order_id', 'order_no', 'customer_name', 'operator_name', 'create_user',
        'create_time', 'order_status', 'actual_payment', 'discount_amount', 'remark'],
      include: [{ model: M.OrderItem, attributes: ['product_name', 'pn_code', 'sn_code', 'quantity', 'subtotal'] }]
    }) : refund.DepositOrder,
    isSale ? approvalTimes([id], []) : approvalTimes([], [id])
  ]);
  const dates = refundDates(request, approved.get(`${isSale ? 'sales_return' : 'deposit_refund'}:${id}`));
  const originalReceipts = request?.refund_method !== 'original' ? '' : isSale
    ? (source && (await originalSales([source.order_id])).get(source.order_id)) || '未记录'
    : receiptLine(source.payment_method,source.amount);
  ctx.body = { code: 0, data: {
    refund: {
      number: isSale ? refund.return_no : refund.refund_no,
      original: isSale ? refund.order_no : source.deposit_no,
      store: store.name,
      customer: request?.customer_name || source?.customer_name,
      salesperson: salesperson(type, source),
      status: '待付款',
      amount: refund[config.amount],
      ...(isSale ? { refundPolicy: require('./refundPolicy').fromRequest(request || {}) } : {}),
      applicant: request?.create_user,
      reason: isSale ? request?.reason : refundReason(request?.reason),
      destination: request ? destination(request, request.refund_bank_info, hasAnyRole(ctx.state.user,['finance'])) : null,
      originalReceipts,
      items: request?.items,
      ...dates
    },
    original: source ? {
      number: isSale ? source.order_no : source.deposit_no,
      store: store.name,
      customer: source.customer_name,
      salesperson: salesperson(type, source),
      status: isSale ? source.order_status : source.status,
      createdAt: source.create_time,
      amount: isSale ? source.actual_payment : source.amount,
      ...(isSale ? { discountAmount: source.discount_amount } : {}),
      paymentMethod: isSale ? originalReceipts : source.payment_method,
      reservedProduct: source.reserved_product,
      remark: source.remark,
      items: source.OrderItems
    } : null
  } };
}

async function complete(ctx) {
  const { type, id } = ctx.params;
  const { accountId, redInvoiceNo, red_invoice_no } = ctx.request.body || {};
  if (redInvoiceNo || red_invoice_no) ctx.throw(409,'退款与红票已分开，请刷新并在销售票据核实中单独登记');
  if (!accountId) ctx.throw(400, '请选择实际退款账户');
  await M.sequelize.transaction(transaction => completeOne(ctx, type, id, accountId, transaction));
  ctx.body = { code: 0, message: '退款已确认，负向日结已生成' };
}

async function completeOne(ctx, type, id, accountId, transaction, expected, batchAccount) {
    const config = type === 'sales' ? sale : type === 'deposit' ? deposit : null;
    if (!config) ctx.throw(404, '退款类型不存在');
    const lock = transaction.LOCK.UPDATE;
    const refund = await config.model.findOne({ where: { [config.id]: id }, transaction, lock });
    if (!refund) ctx.throw(404, '退款单不存在');
    if (refund[config.status] !== pending || Number(refund[config.amount]) <= 0) ctx.throw(409, '退款单已处理或无需支付');
    const source = type === 'sales'
      ? await M.Order.findByPk(refund.order_id, { transaction, lock })
      : await M.DepositOrder.findByPk(refund.deposit_id, { transaction, lock });
    const store = source && await M.Store.findByPk(source.store_id, { transaction, lock });
    if (!store?.distributor_id || !canAccessDistributor(ctx.state.user, store.distributor_id)) ctx.throw(403, '无权操作该门店退款');
    const account = batchAccount || await M.SettlementAccount.findByPk(accountId, { transaction });
    if (!account || Number(account.status) !== 1 || account.account_type !== 'FUND' ||
        (account.distributor_id && account.distributor_id !== store.distributor_id)) ctx.throw(400, '退款账户不可用或不属于该经销商');
    const request = type === 'sales' ? await M.SalesReturnRequest.findByPk(id, { transaction, lock }) : refund;
    if (expected && (!request || String(source.store_id) !== String(expected.storeId) ||
        store.distributor_id !== expected.distributorId ||
        Number(refund[config.amount]) !== Number(expected.amount) ||
        ((type === 'sales' ? request : source).customer_name || '') !== (expected.customer || '') ||
        (refund.return_no || refund.refund_no) !== expected.number ||
        (type === 'sales' ? source.order_no : source.deposit_no) !== expected.original ||
        (request.refund_method || '') !== (expected.method || '') ||
        (request.refund_bank_info || '') !== (expected.destination || '') ||
        (request.refund_choice === 'no'))) ctx.throw(409, '退款单 ' + expected.number + ' 已变化，请重新核对');
    const now = new Date();
    const actor = ctx.state.user.name || String(ctx.state.user.staffId || '');
    if (type === 'sales') {
      if (!request || request.refund_choice === 'no') ctx.throw(409, '该销售退单无需退款');
      if (Number(source.deposit_deduction_total)>0) {
        const plan=require('./refundPolicy').fromRequest(request)?.costPlan;
        if (plan?.cashAmount!==Number(refund.customer_refund_amount) ||
            plan.cashAmount!==Number(request.refund_amount) || plan.cashAmount>Number(source.actual_payment))
          ctx.throw(409,'定金抵扣订单未核实销售实收，请先核对退单，禁止重复付款');
      }
      await recordCustomerRefund({ order: source, returnRequest: request, amount: Number(refund.customer_refund_amount), account, transaction });
      await refund.update({ settlement_status: 'refunded', finance_confirm_user: actor, finance_confirm_time: now,
        refund_method: request.refund_method || null,
        update_time: now }, { transaction });
    } else {
      if (refund.refund_choice === 'no') ctx.throw(409, '该定金退单无需退款');
      const {cents}=require('./returnCost');
      if (source.amount!=null && (source.status!=='refund_pending' ||
          cents(source.amount)-cents(source.redeemed_amount||0)-cents(source.refunded_amount||0)!==cents(refund.amount)))
        ctx.throw(409,'定金可退余额已变化，请重新核对');
      await require('./controller').syncDepositRefundToDailyStatement(source, refund, transaction, now, account);
      await refund.update({ status: 'approved' }, { transaction });
      await source.update({ status: 'refunded', refunded_amount: ((cents(source.refunded_amount||0)+cents(refund.amount))/100).toFixed(2), update_time: now }, { transaction });
    }
    await require('../../utils/businessActionLog').recordBusinessAction({ businessType: type === 'sales' ? 'sales_return' : 'deposit_refund',
      businessId: id, businessNo: refund.return_no || refund.refund_no, action: 'complete_customer_refund', user: ctx.state.user,
      detail: { accountId, amount: refund[config.amount] }, transaction });
}

module.exports = { list, detail, complete, ...require('./customerRefundBatch')({ pendingRows, completeOne }) };
