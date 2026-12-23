const { sequelize } = require('../../config/database');
const { Op } = require('sequelize');
const { ApprovalFlowInstance } = require('../../models');
const approval = require('../approval/service');
const { required, toCents } = require('./prepaidExpenseLedger');
const { accountFor, monthKey, openPeriod, select, write } = require('./freightReconciliation');
const { recordBusinessAction } = require('../../utils/businessActionLog');

async function calculate(account, month, transaction) {
  const id = account.account_id;
  const values = { id, month };
  const [ledger] = await select(`
    SELECT COALESCE(SUM(CASE WHEN business_date < CONCAT(:month, '-01') THEN signed_cents ELSE 0 END), 0) prior_cents,
      COALESCE(SUM(CASE WHEN entry_type = 'recharge' AND LEFT(business_date, 7) = :month THEN signed_cents ELSE 0 END), 0) recharge_cents,
      COALESCE(SUM(CASE WHEN entry_type = 'consumption' AND LEFT(business_date, 7) = :month THEN -signed_cents ELSE 0 END), 0) consumption_cents,
      COALESCE(SUM(CASE WHEN entry_type NOT IN ('recharge', 'consumption') AND LEFT(business_date, 7) = :month THEN signed_cents ELSE 0 END), 0) adjustment_cents
    FROM T_PREPAID_EXPENSE_ENTRY WHERE account_id = :id AND LEFT(business_date, 7) <= :month
  `, values, transaction);
  const [bill] = await select(`
    SELECT COUNT(CASE WHEN l.status NOT IN ('confirmed', 'duplicate') THEN 1 END) unresolved,
      COUNT(CASE WHEN l.status = 'confirmed' THEN 1 END) confirmed
    FROM T_FREIGHT_BILL_LINE l JOIN T_FREIGHT_BILL_BATCH b ON b.batch_id = l.batch_id
    WHERE b.account_id = :id AND b.month_key = :month
  `, values, transaction);
  const [freight] = await select(`
    SELECT COUNT(CASE WHEN reconciliation_status IS NULL THEN 1 END) unmatched,
      COUNT(CASE WHEN claim_status IN ('unclaimed', 'assigned', 'disputed', 'transfer_requested') THEN 1 END) unclaimed
    FROM T_FREIGHT_RECORD f WHERE f.prepaid_account_id = :id AND f.status = 'active'
      AND (LEFT(f.business_date, 7) = :month OR EXISTS (
        SELECT 1 FROM T_FREIGHT_BILL_LINE l
        WHERE l.freight_id = f.freight_id AND l.status = 'confirmed' AND LEFT(l.business_date, 7) = :month
      ))
  `, values, transaction);
  const [closed] = await select(`
    SELECT * FROM T_PREPAID_EXPENSE_MONTH WHERE account_id = :id AND month_key = :month AND status = 'closed'
  `, values, transaction);
  const openingCents = Number(account.opening_cents) + Number(ledger.prior_cents);
  const rechargeCents = Number(ledger.recharge_cents);
  const consumptionCents = Number(ledger.consumption_cents);
  const adjustmentCents = Number(ledger.adjustment_cents);
  return {
    month, openingCents, rechargeCents, consumptionCents, adjustmentCents,
    bookCents: openingCents + rechargeCents - consumptionCents + adjustmentCents,
    unmatchedCount: Number(freight.unmatched),
    unclaimedCount: Number(freight.unclaimed),
    unresolvedBillCount: Number(bill.unresolved),
    confirmedBillCount: Number(bill.confirmed),
    closed: closed || null
  };
}

async function preview(ctx) {
  const account = await accountFor(ctx);
  const month = monthKey(ctx.params.month);
  ctx.body = { code: 0, data: await calculate(account, month) };
}

async function report(ctx) {
  const account = await accountFor(ctx);
  const month = monthKey(ctx.params.month);
  const data = await select(`
    SELECT f.store_id, f.store_name, f.attribution_unit_id, f.attribution_unit_name, f.source_type, f.claim_status,
      COUNT(*) AS row_count,
      SUM(CASE WHEN LEFT(f.business_date, 7) = :month AND f.source_type <> 'platform_bill'
        THEN ROUND(f.amount * 100) ELSE 0 END) AS recorded_cents,
      SUM(bill.actual_cents) AS actual_cents,
      SUM(CASE WHEN bill.actual_cents IS NOT NULL AND f.source_type <> 'platform_bill' THEN bill.actual_cents -
        CASE WHEN LEFT(f.business_date, 7) = :month THEN ROUND(f.amount * 100) ELSE 0 END END) AS difference_cents
    FROM T_FREIGHT_RECORD f
    LEFT JOIN (
      SELECT freight_id, SUM(signed_cents) AS actual_cents
      FROM T_FREIGHT_BILL_LINE WHERE account_id = :id AND status = 'confirmed' AND LEFT(business_date, 7) = :month
      GROUP BY freight_id
    ) bill ON bill.freight_id = f.freight_id
    WHERE f.prepaid_account_id = :id AND f.status = 'active'
      AND (LEFT(f.business_date, 7) = :month OR bill.freight_id IS NOT NULL)
    GROUP BY f.store_id, f.store_name, f.attribution_unit_id, f.attribution_unit_name, f.source_type, f.claim_status
    ORDER BY f.store_name, f.store_id, f.source_type, f.claim_status
  `, { id: account.account_id, month });
  ctx.body = { code: 0, data };
}

async function close(ctx) {
  const month = monthKey(ctx.params.month);
  const body = ctx.request.body || {};
  const platform = toCents(body.platformBalance);
  const evidence = required(body.evidence, 255, '平台期末余额凭证');
  const operator = required(String(ctx.state.user.staffId ?? ctx.state.user.id ?? ''), 64, '操作人');
  const data = await sequelize.transaction(async transaction => {
    const account = await accountFor(ctx, transaction);
    if (month < account.opening_date.slice(0, 7)) ctx.throw(409, '不能结算账户启用前的月份');
    await openPeriod(ctx, account, month, transaction);
    const snapshot = await calculate(account, month, transaction);
    let exception = null;
    let approvalId = null;
    if (snapshot.unmatchedCount || snapshot.unclaimedCount || snapshot.unresolvedBillCount || snapshot.bookCents !== platform) {
      if (!body.exceptionReason) ctx.throw(409, '仍有未解决运费或余额差异，请处理后结账或发起例外审批');
      const reason = required(body.exceptionReason, 255, '例外结账原因');
      const followUp = required(body.followUp, 255, '异常后续处理责任和计划');
      const businessType = 'freight_month_exception';
      const businessId = `${account.account_id}:${month}`;
      exception = { snapshot, platform, evidence, reason, followUp };
      const instances = await ApprovalFlowInstance.findAll({
        where: { business_type: businessType, business_id: businessId, distributor_id: account.distributor_id,
          status: { [Op.in]: ['pending', 'approved'] } }, order: [['create_time', 'DESC']], transaction
      });
      const match = instances.find(row => JSON.stringify(approval.parseJson(row.payload_json, {}).basis) === JSON.stringify(exception));
      if (!match || match.status !== 'approved') {
        const instance = match || await approval.startInstance({
          flowCode: businessType, businessType, businessId, storeId: null, distributorId: account.distributor_id,
          title: `${account.account_name} ${month} 例外月结`,
          summary: `余额差 ${((snapshot.bookCents - platform) / 100).toFixed(2)} 元，未匹配 ${snapshot.unmatchedCount}，未认领 ${snapshot.unclaimedCount}，未处理账单 ${snapshot.unresolvedBillCount}。原因：${reason}。后续处理：${followUp}`,
          payload: { basis: exception }
        }, ctx.state.user, transaction);
        return { ...snapshot, approvalPending: true, approvalNo: instance.instance_no };
      }
      approvalId = match.instance_id;
    }
    await write(`INSERT INTO T_PREPAID_EXPENSE_MONTH
      (account_id, month_key, book_cents, platform_cents, evidence, closed_by, exception_approval_id, exception_snapshot)
      VALUES (:id, :month, :book, :platform, :evidence, :operator, :approvalId, :exception)
      ON DUPLICATE KEY UPDATE book_cents = VALUES(book_cents), platform_cents = VALUES(platform_cents),
        evidence = VALUES(evidence), closed_by = VALUES(closed_by), exception_approval_id = VALUES(exception_approval_id),
        exception_snapshot = VALUES(exception_snapshot), status = 'closed', closed_at = NOW()`,
    { id: account.account_id, month, book: snapshot.bookCents, platform, evidence, operator,
      approvalId, exception: exception ? JSON.stringify(exception) : null }, transaction);
    await recordBusinessAction({
      businessType: 'prepaid_freight_account', businessId: account.account_id, action: 'close_month',
      user: ctx.state.user, comment: evidence, detail: { ...snapshot, platformCents: platform, approvalId }, transaction
    });
    return { ...snapshot, platformCents: platform, status: 'closed' };
  });
  ctx.body = { code: 0, data };
}

async function reopen(ctx) {
  const month = monthKey(ctx.params.month);
  const reason = required(ctx.request.body?.reason, 255, '反结账原因');
  await sequelize.transaction(async transaction => {
    const account = await accountFor(ctx, transaction);
    const id = account.account_id;
    const [latest] = await select(`SELECT * FROM T_PREPAID_EXPENSE_MONTH
      WHERE account_id = :id AND status = 'closed' ORDER BY month_key DESC LIMIT 1 FOR UPDATE`,
    { id }, transaction);
    if (latest?.month_key !== month) ctx.throw(409, '只能重新打开该账户最近一个已结月份');
    await write(`UPDATE T_PREPAID_EXPENSE_MONTH SET status = 'open'
      WHERE account_id = :id AND month_key = :month`, { id, month }, transaction);
    await recordBusinessAction({
      businessType: 'prepaid_freight_account', businessId: id, action: 'reopen_month',
      user: ctx.state.user, comment: reason, detail: { previousClose: latest }, transaction
    });
  });
  ctx.body = { code: 0, data: { month, status: 'open' } };
}

module.exports = { close, preview, reopen, report };
