const M = require('../../models');
const { Op } = require('sequelize');
const { canAccessDistributor, distributorWhere } = require('../../utils/distributorScope');
const { recordCustomerRefund } = require('./salesReturnSettlement');

const pending = 'customer_refund_pending';
const sale = { model: M.SalesReturnSettlement, status: 'settlement_status', id: 'return_id', amount: 'customer_refund_amount' };
const deposit = { model: M.DepositRefund, status: 'status', id: 'refund_id', amount: 'amount' };

async function list(ctx) {
  const stores = await M.Store.findAll({ where: distributorWhere(ctx.state.user), attributes: ['store_id', 'name', 'distributor_id'], raw: true });
  const names = new Map(stores.map(row => [row.store_id, row]));
  const storeIds = [...names.keys()];
  const [sales, deposits] = await Promise.all([
    sale.model.findAll({ where: { settlement_status: pending, customer_refund_amount: { [Op.gt]: 0 }, store_id: storeIds } }),
    deposit.model.findAll({ where: { status: pending, amount: { [Op.gt]: 0 } },
      include: [{ model: M.DepositOrder, required: true, where: { store_id: storeIds } }] })
  ]);
  const requests = sales.length ? await M.SalesReturnRequest.findAll({ where: { return_id: sales.map(row => row.return_id) } }) : [];
  const byId = new Map(requests.map(row => [row.return_id, row]));
  const rows = [
    ...sales.map(row => ({ type: 'sales', id: row.return_id, number: row.return_no, original: row.order_no,
      store: names.get(row.store_id)?.name, distributorId: names.get(row.store_id)?.distributor_id, amount: row.customer_refund_amount,
      customer: byId.get(row.return_id)?.customer_name, method: byId.get(row.return_id)?.refund_method, destination: byId.get(row.return_id)?.refund_bank_info,
      redInvoiceRequired: row.red_invoice_status === 'pending' })),
    ...deposits.map(row => ({ type: 'deposit', id: row.refund_id, number: row.refund_no, original: row.DepositOrder.deposit_no,
      store: names.get(row.DepositOrder.store_id)?.name, distributorId: names.get(row.DepositOrder.store_id)?.distributor_id,
      customer: row.DepositOrder.customer_name, amount: row.amount, method: row.refund_method, destination: row.refund_bank_info }))
  ];
  ctx.body = { code: 0, data: rows };
}

async function complete(ctx) {
  const { type, id } = ctx.params;
  const config = type === 'sales' ? sale : type === 'deposit' ? deposit : null;
  if (!config) ctx.throw(404, '退款类型不存在');
  const { accountId, redInvoiceNo } = ctx.request.body || {};
  if (!accountId) ctx.throw(400, '请选择实际退款账户');
  await M.sequelize.transaction(async transaction => {
    const lock = transaction.LOCK.UPDATE;
    const refund = await config.model.findOne({ where: { [config.id]: id }, transaction, lock });
    if (!refund) ctx.throw(404, '退款单不存在');
    if (refund[config.status] !== pending || Number(refund[config.amount]) <= 0) ctx.throw(409, '退款单已处理或无需支付');
    const source = type === 'sales'
      ? await M.Order.findByPk(refund.order_id, { transaction })
      : await M.DepositOrder.findByPk(refund.deposit_id, { transaction, lock });
    const store = source && await M.Store.findByPk(source.store_id, { transaction });
    if (!store?.distributor_id || !canAccessDistributor(ctx.state.user, store.distributor_id)) ctx.throw(403, '无权操作该门店退款');
    const account = await M.SettlementAccount.findByPk(accountId, { transaction });
    if (!account || Number(account.status) !== 1 || account.account_type !== 'FUND' ||
        (account.distributor_id && account.distributor_id !== store.distributor_id)) ctx.throw(400, '退款账户不可用或不属于该经销商');
    const now = new Date();
    const actor = ctx.state.user.name || String(ctx.state.user.staffId || '');
    if (type === 'sales') {
      const request = await M.SalesReturnRequest.findByPk(id, { transaction });
      if (!request || request.refund_choice === 'no') ctx.throw(409, '该销售退单无需退款');
      if (refund.red_invoice_status === 'pending') {
        const invoiceNo = String(redInvoiceNo || '').trim();
        if (!invoiceNo || invoiceNo.length > 128) ctx.throw(400, '请登记红字发票号码');
        await M.SalesReturnRedInvoice.update({ status: 'completed', invoice_no: invoiceNo, confirm_user: actor, confirm_time: now },
          { where: { return_id: id, status: 'pending' }, transaction });
      }
      await recordCustomerRefund({ order: source, returnRequest: request, amount: Number(refund.customer_refund_amount), account, transaction });
      await refund.update({ settlement_status: 'refunded', finance_confirm_user: actor, finance_confirm_time: now,
        refund_method: request.refund_method || null, red_invoice_status: refund.red_invoice_status === 'pending' ? 'completed' : refund.red_invoice_status,
        update_time: now }, { transaction });
    } else {
      if (refund.refund_choice === 'no') ctx.throw(409, '该定金退单无需退款');
      await require('./controller').syncDepositRefundToDailyStatement(source, refund, transaction, now, account);
      await refund.update({ status: 'approved' }, { transaction });
      await source.update({ status: 'refunded', refunded_amount: refund.amount, update_time: now }, { transaction });
    }
    await require('../../utils/businessActionLog').recordBusinessAction({ businessType: type === 'sales' ? 'sales_return' : 'deposit_refund',
      businessId: id, businessNo: refund.return_no || refund.refund_no, action: 'complete_customer_refund', user: ctx.state.user,
      detail: { accountId, amount: refund[config.amount] }, transaction });
  });
  ctx.body = { code: 0, message: '退款已确认，负向日结已生成' };
}

module.exports = { list, complete };
