const { randomUUID } = require('node:crypto');
const { QueryTypes } = require('sequelize');
const { sequelize } = require('../../config/database');
const { FreightPlatform, Store } = require('../../models');
const { accessibleDistributorIds, canAccessDistributor, validateDistributorIds } = require('../../utils/distributorScope');
const { dateOnly, required, toCents } = require('./prepaidExpenseLedger');
const { unitsForUser } = require('./freightAttribution');

async function listAccounts(ctx) {
  const ids = accessibleDistributorIds(ctx.state.user);
  const scope = ids.includes('*') ? '' : 'WHERE a.distributor_id IN (:ids)';
  const data = ids.length ? await sequelize.query(`
    SELECT a.*, COALESCE(e.recharged_cents, 0) AS recharged_cents,
      COALESCE(e.consumed_cents, 0) AS consumed_cents,
      COALESCE(e.refund_adjustment_cents, 0) AS refund_adjustment_cents,
      a.opening_cents + COALESCE(e.net_cents, 0) AS book_balance_cents,
      (SELECT m.platform_cents FROM T_PREPAID_EXPENSE_MONTH m WHERE m.account_id = a.account_id
        ORDER BY m.month_key DESC LIMIT 1) AS last_platform_balance_cents,
      (SELECT MAX(m.closed_at) FROM T_PREPAID_EXPENSE_MONTH m WHERE m.account_id = a.account_id) AS last_reconciled_at
    FROM T_PREPAID_EXPENSE_ACCOUNT a
    LEFT JOIN (
      SELECT account_id, SUM(signed_cents) AS net_cents,
        SUM(CASE WHEN entry_type = 'recharge' THEN signed_cents ELSE 0 END) AS recharged_cents,
        SUM(CASE WHEN entry_type = 'consumption' THEN -signed_cents ELSE 0 END) AS consumed_cents,
        SUM(CASE WHEN entry_type NOT IN ('recharge', 'consumption') THEN signed_cents ELSE 0 END) AS refund_adjustment_cents
      FROM T_PREPAID_EXPENSE_ENTRY GROUP BY account_id
    ) e ON a.account_id = e.account_id
    ${scope}
    ORDER BY a.account_name, a.account_id
  `, { replacements: { ids }, type: QueryTypes.SELECT }) : [];
  ctx.body = { code: 0, data };
}

async function accountOptions(ctx) {
  const user = ctx.state.user;
  let distributorId;
  if (ctx.query.unitId) {
    const unitId = required(ctx.query.unitId, 32, '费用归属单位');
    const unit = (await unitsForUser(user)).find(row => row.unit_id === unitId);
    if (!unit) ctx.throw(403, '无权查看该单位预付账户');
    distributorId = unit.distributor_id;
  } else {
    const storeId = required(ctx.query.storeId, 32, '门店');
    const storeIds = user.accessibleStoreIds || [];
    if (!storeIds.includes('*') && !storeIds.includes(storeId)) ctx.throw(403, '无权查看该门店预付账户');
    const store = await Store.findByPk(storeId);
    if (!store || store.is_deleted || !canAccessDistributor(user, store.distributor_id)) ctx.throw(404, '门店不存在');
    distributorId = store.distributor_id;
  }
  const data = await sequelize.query(`
    SELECT account_id, account_name, platform_id FROM T_PREPAID_EXPENSE_ACCOUNT
    WHERE distributor_id = :id AND expense_type = 'freight' AND status = 'active' ORDER BY account_name, account_id
  `, { type: QueryTypes.SELECT, replacements: { id: distributorId } });
  ctx.body = { code: 0, data };
}

async function createAccount(ctx) {
  const user = ctx.state.user;
  const body = ctx.request.body || {};
  const distributorId = required(body.distributorId, 32, '经销商权限范围');
  if (!canAccessDistributor(user, distributorId)) ctx.throw(403, '无权管理该经销商的预付账户');
  const platformId = required(body.platformId, 32, '配送平台');
  await validateDistributorIds([distributorId]);
  if (!await FreightPlatform.findOne({ where: { platform_id: platformId, status: 1 } })) {
    ctx.throw(400, '配送平台不存在或已停用');
  }
  const data = {
    accountId: randomUUID().replaceAll('-', ''),
    distributorId,
    platformId,
    companyName: required(body.companyName, 128, '所属公司'),
    accountName: required(body.accountName, 128, '账户名称'),
    rechargeAccount: required(body.rechargeAccount, 128, '充值账号'),
    openingDate: dateOnly(body.openingDate),
    openingCents: toCents(body.openingAmount),
    openingEvidence: required(body.openingEvidence, 255, '财务确认期初依据'),
    operator: required(String(user.staffId ?? user.id ?? ''), 64, '操作人')
  };
  try {
    await sequelize.query(`
      INSERT INTO T_PREPAID_EXPENSE_ACCOUNT (
        account_id, distributor_id, company_name, account_name, expense_type, platform_id,
        recharge_account, opening_date, opening_cents, opening_evidence, created_by
      ) VALUES (
        :accountId, :distributorId, :companyName, :accountName, 'freight', :platformId,
        :rechargeAccount, :openingDate, :openingCents, :openingEvidence, :operator
      )
    `, { replacements: data });
  } catch (error) {
    if (error.name === 'SequelizeUniqueConstraintError') ctx.throw(409, '该平台充值账号已建立预付账户');
    throw error;
  }
  ctx.status = 201;
  ctx.body = { code: 0, data: { accountId: data.accountId } };
}

async function listEntries(ctx) {
  const accountId = required(ctx.params.accountId, 32, '预付账户');
  const [account] = await sequelize.query(
    'SELECT distributor_id FROM T_PREPAID_EXPENSE_ACCOUNT WHERE account_id = :accountId',
    { replacements: { accountId }, type: QueryTypes.SELECT }
  );
  if (!account || !canAccessDistributor(ctx.state.user, account.distributor_id)) {
    ctx.throw(404, '预付账户不存在');
  }
  const page = Number(ctx.query.page || 1);
  const pageSize = Number(ctx.query.pageSize || 30);
  if (!Number.isSafeInteger(page) || page < 1 || page > 1000000 ||
      !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 200) {
    ctx.throw(400, '分页参数无效');
  }
  const [list, [count]] = await Promise.all([
    sequelize.query(`
      SELECT * FROM T_PREPAID_EXPENSE_ENTRY WHERE account_id = :accountId
      ORDER BY business_date DESC, created_at DESC, entry_id DESC LIMIT :pageSize OFFSET :offset
    `, { replacements: { accountId, pageSize, offset: (page - 1) * pageSize }, type: QueryTypes.SELECT }),
    sequelize.query('SELECT COUNT(*) AS total FROM T_PREPAID_EXPENSE_ENTRY WHERE account_id = :accountId',
      { replacements: { accountId }, type: QueryTypes.SELECT })
  ]);
  ctx.body = { code: 0, data: { list, total: Number(count.total) } };
}

module.exports = { accountOptions, listAccounts, createAccount, listEntries };
