const { createHash, randomUUID } = require('node:crypto');
const { Op, QueryTypes } = require('sequelize');
const XLSX = require('xlsx');
const { sequelize, FreightRecord, ApprovalFlowInstance } = require('../../models');
const approval = require('../approval/service');
const { canAccessDistributor } = require('../../utils/distributorScope');
const { appendEntry, dateOnly, required, toCents } = require('./prepaidExpenseLedger');
const { recordBusinessAction } = require('../../utils/businessActionLog');

const key = () => randomUUID().replaceAll('-', '');
const select = (sql, replacements, transaction) =>
  sequelize.query(sql, { replacements, transaction, type: QueryTypes.SELECT });
const write = (sql, replacements, transaction) => sequelize.query(sql, { replacements, transaction });
const actor = user => required(String(user.staffId ?? user.id ?? ''), 64, '操作人');

async function accountFor(ctx, transaction) {
  const accountId = required(ctx.params.accountId, 32, '预付账户');
  const [account] = await select(
    `SELECT * FROM T_PREPAID_EXPENSE_ACCOUNT WHERE account_id = :accountId${transaction ? ' FOR UPDATE' : ''}`,
    { accountId }, transaction
  );
  if (!account || !canAccessDistributor(ctx.state.user, account.distributor_id)) ctx.throw(404, '预付账户不存在');
  return account;
}

function monthKey(value) {
  return dateOnly(`${required(value, 7, '账单月份')}-01`).slice(0, 7);
}

async function openPeriod(ctx, account, month, transaction) {
  const [closed] = await select(
    "SELECT month_key FROM T_PREPAID_EXPENSE_MONTH WHERE account_id = :id AND month_key >= :month AND status = 'closed' LIMIT 1",
    { id: account.account_id, month }, transaction
  );
  if (closed) ctx.throw(409, '该账户月份已结账');
}

function parseBill(ctx) {
  const body = ctx.request.body || {};
  const month = monthKey(body.month);
  const fileName = required(body.fileName, 255, '账单文件名称');
  if (!/\.(xlsx|csv)$/i.test(fileName)) ctx.throw(400, '账单格式须为 XLSX 或 CSV');
  if (typeof body.content !== 'string' || body.content.length > 3_000_000) ctx.throw(400, '账单文件为空或过大');
  const buffer = Buffer.from(body.content, 'base64');
  if (!buffer.length) ctx.throw(400, '账单文件为空');
  const mapping = {};
  for (const field of ['transactionId', 'expressNo', 'amount', 'date']) {
    mapping[field] = field === 'transactionId' && !body.mapping?.[field]
      ? null : required(body.mapping?.[field], 128, '账单列名');
  }
  let rows;
  try {
    let source = buffer;
    let type = 'buffer';
    if (/\.csv$/i.test(fileName)) {
      try {
        source = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
      } catch {
        source = new TextDecoder('gb18030', { fatal: true }).decode(buffer);
      }
      type = 'string';
    }
    const workbook = XLSX.read(source, { type, raw: true, cellNF: true, sheetRows: 5002 });
    rows = XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]], { header: 1, raw: false, defval: '' });
  } catch {
    ctx.throw(400, '无法读取账单文件');
  }
  const [header = [], ...details] = rows;
  const column = {};
  for (const [field, label] of Object.entries(mapping)) {
    column[field] = label ? header.indexOf(label) : -1;
    if (label && (column[field] < 0 || header.lastIndexOf(label) !== column[field])) ctx.throw(400, `列名不存在或重复：${label}`);
  }
  if (!details.length || details.length > 5000) ctx.throw(400, '每批账单须包含 1 至 5000 条明细');
  const lines = details.map((raw, index) => {
    const row = { lineNo: index + 2, raw, transactionId: null, expressNo: null, date: null, cents: null, status: 'pending' };
    try {
      row.transactionId = column.transactionId < 0 || !raw[column.transactionId] ? null
        : required(raw[column.transactionId], 128, '平台交易号');
      row.expressNo = required(raw[column.expressNo], 128, '运单号');
      row.date = dateOnly(raw[column.date]);
      row.cents = toCents(raw[column.amount]);
      if (!row.cents || row.date.slice(0, 7) !== month) row.status = 'invalid';
    } catch {
      row.status = 'invalid';
    }
    return row;
  });
  const digest = createHash('sha256').update(buffer).digest('hex');
  const previewKey = createHash('sha256').update(JSON.stringify({ digest, month, mapping })).digest('hex');
  return { month, fileName, buffer, mapping, lines, digest, previewKey };
}

async function preview(ctx) {
  await accountFor(ctx);
  const bill = parseBill(ctx);
  ctx.body = { code: 0, data: { month: bill.month, previewKey: bill.previewKey, lines: bill.lines } };
}

async function importBill(ctx) {
  const bill = parseBill(ctx);
  if (ctx.request.body.previewKey !== bill.previewKey) ctx.throw(409, '账单已变化，请重新预览');
  const data = await sequelize.transaction(async transaction => {
    const account = await accountFor(ctx, transaction);
    const id = account.account_id;
    await openPeriod(ctx, account, bill.month, transaction);
    const [existing] = await select(
      'SELECT batch_id, month_key FROM T_FREIGHT_BILL_BATCH WHERE account_id = :id AND content_digest = :digest',
      { id, digest: bill.digest }, transaction
    );
    if (existing) return { batchId: existing.batch_id, month: existing.month_key, duplicate: true };
    const batchId = key();
    await write(`
      INSERT INTO T_FREIGHT_BILL_BATCH
        (batch_id, account_id, month_key, content_digest, file_name, original_file, column_mapping, created_by)
      VALUES (:batchId, :id, :month, :digest, :fileName, :buffer, :mapping, :operator)
    `, { ...bill, batchId, id, mapping: JSON.stringify(bill.mapping), operator: actor(ctx.state.user) }, transaction);
    for (const line of bill.lines) {
      await write(`
        INSERT INTO T_FREIGHT_BILL_LINE (batch_id, line_no, account_id, platform_transaction_id, express_no,
          business_date, signed_cents, status, raw_record)
        VALUES (:batchId, :lineNo, :id, :transactionId, :expressNo, :date, :cents, :status, :raw)
      `, { ...line, batchId, id, raw: JSON.stringify(line.raw) }, transaction);
    }
    return { batchId, month: bill.month };
  });
  ctx.body = { code: 0, data };
}

async function listBill(ctx) {
  const account = await accountFor(ctx);
  const data = await select(`
    SELECT l.batch_id, l.line_no, l.platform_transaction_id, l.express_no, l.business_date,
      l.signed_cents, l.status, l.freight_id
    FROM T_FREIGHT_BILL_LINE l WHERE l.account_id = :id AND l.batch_id = :batchId
    ORDER BY l.line_no
  `, { id: account.account_id, batchId: required(ctx.params.batchId, 32, '账单批次') });
  ctx.body = { code: 0, data };
}

async function confirmLine(ctx) {
  const body = ctx.request.body || {};
  const data = await sequelize.transaction(async transaction => {
    const account = await accountFor(ctx, transaction);
    const id = account.account_id;
    const batchId = required(ctx.params.batchId, 32, '账单批次');
    const lineNo = Number(ctx.params.lineNo);
    if (!Number.isSafeInteger(lineNo) || lineNo < 2) ctx.throw(400, '账单行号无效');
    const [row] = await select(`
      SELECT * FROM T_FREIGHT_BILL_LINE WHERE account_id = :id AND batch_id = :batchId AND line_no = :lineNo
      FOR UPDATE
    `, { id, batchId, lineNo }, transaction);
    if (!row) ctx.throw(404, '账单明细不存在');
    if (row.status === 'confirmed') return { freightId: row.freight_id };
    if (row.status !== 'pending' || row.business_date < account.opening_date) ctx.throw(409, '该行异常或早于账户启用日');
    await openPeriod(ctx, account, row.business_date.slice(0, 7), transaction);
    const reference = row.platform_transaction_id;
    if (!reference) ctx.throw(409, '缺少平台交易标识，请核实账单后补充标识');
    const [duplicate] = await select(`
      SELECT freight_id, express_no, signed_cents, business_date FROM T_FREIGHT_BILL_LINE WHERE account_id = :id
        AND platform_transaction_id = :reference AND status = 'confirmed' LIMIT 1
    `, { id, reference }, transaction);
    if (duplicate) {
      if (duplicate.express_no !== row.express_no || String(duplicate.signed_cents) !== String(row.signed_cents) ||
          duplicate.business_date !== row.business_date) ctx.throw(409, '平台交易号相同但账单内容不同');
      await write(`UPDATE T_FREIGHT_BILL_LINE SET status = 'duplicate', freight_id = :freightId
        WHERE batch_id = :batchId AND line_no = :lineNo`, { batchId, lineNo, freightId: duplicate.freight_id }, transaction);
      return { duplicate: true, freightId: duplicate.freight_id };
    }
    const candidates = await FreightRecord.findAll({
      where: {
        platform_id: account.platform_id, express_no: row.express_no, status: 'active',
        [Op.or]: [{ distributor_id: account.distributor_id }, { distributor_id: null }]
      }, transaction, lock: transaction.LOCK.UPDATE
    });
    let freight;
    if (body.freightId) freight = candidates.find(candidate => candidate.freight_id === body.freightId);
    else if (candidates.length === 1) [freight] = candidates;
    if ((body.freightId && !freight) || (!freight && candidates.length)) ctx.throw(409, '存在冲突运费记录，请核实匹配对象');
    if (freight && freight.prepaid_account_id !== id) {
      ctx.throw(409, '运单支付账户不匹配，请核实原记录');
    }
    if (freight?.business_date) {
      await openPeriod(ctx, account, freight.business_date.slice(0, 7), transaction);
    }
    const cents = Number(row.signed_cents);
    const additional = freight?.actual_cents != null;
    if (additional && (!body.freightId || !body.acceptDifference)) {
      ctx.throw(409, '该运单已对账，后续收费或退款须明确选择原运费并确认原因');
    }
    if (cents < 0 && (!additional || Number(freight.actual_cents) + cents < 0)) {
      ctx.throw(409, '退款须关联已对账消费，且退款不得超过消费净额');
    }
    const booked = freight && !additional ? toCents(freight.amount) : 0;
    const difference = additional ? cents : cents - booked;
    if (freight && difference && !body.acceptDifference) ctx.throw(409, '金额存在差异，请确认并填写原因');
    const reason = difference && freight ? required(body.reason, 255, '差额原因') : '平台账单消费';
    if (difference && freight) {
      const businessType = 'freight_bill_difference';
      const businessId = `${batchId}:${lineNo}`;
      const approvalBasis = {
        accountId: id, freightId: freight.freight_id, booked, previousActualCents: freight.actual_cents ?? null,
        cents, difference, reason
      };
      const instances = await ApprovalFlowInstance.findAll({
        where: { business_type: businessType, business_id: businessId, distributor_id: account.distributor_id,
          status: { [Op.in]: ['pending', 'approved'] } },
        order: [['create_time', 'DESC']], transaction
      });
      const current = instances.find(instance => {
        const payload = approval.parseJson(instance.payload_json, {});
        return payload.basis && JSON.stringify(payload.basis) === JSON.stringify(approvalBasis);
      });
      if (!current || current.status !== 'approved') {
        const instance = current || await approval.startInstance({
          flowCode: businessType, businessType, businessId, storeId: null, distributorId: account.distributor_id,
          title: `快递账单差额 ${row.express_no}`,
          summary: `账单行 ${lineNo}，需调整 ${(difference / 100).toFixed(2)} 元。原因：${reason}`,
          payload: { basis: approvalBasis }
        }, ctx.state.user, transaction);
        return { approvalPending: true, approvalNo: instance.instance_no, freightId: freight.freight_id };
      }
    }
    if (!freight) {
      const freightId = key();
      freight = await FreightRecord.create({
        freight_id: freightId, source_type: 'platform_bill', source_id: freightId, source_no: reference,
        distributor_id: account.distributor_id, platform_id: account.platform_id, express_no: row.express_no,
        amount: (cents / 100).toFixed(2), business_date: row.business_date, prepaid_account_id: id,
        payment_mode: 'prepaid', claim_status: 'unclaimed', create_user: actor(ctx.state.user), status: 'active'
      }, { transaction });
    }
    if (difference) {
      await appendEntry({
        accountId: id, eventKey: `bill:${batchId}:${lineNo}`,
        type: additional ? (difference < 0 ? 'consumption_refund' : 'consumption') : booked ? 'reconciliation_adjustment' : 'consumption',
        amount: ((additional ? Math.abs(difference) : booked ? -difference : difference) / 100).toFixed(2), sourceType: 'freight',
        sourceId: freight.freight_id, businessDate: row.business_date, reason, operator: actor(ctx.state.user)
      }, { transaction, authorize: () => {} });
    }
    await freight.update({
      actual_cents: (additional ? Number(freight.actual_cents) : 0) + cents,
      reconciliation_status: additional || (difference && booked) ? 'adjusted' : 'matched'
    }, { transaction });
    await write(`UPDATE T_FREIGHT_BILL_LINE SET status = 'confirmed', freight_id = :freightId,
      confirmed_by = :operator, confirmed_at = NOW() WHERE batch_id = :batchId AND line_no = :lineNo`,
    { batchId, lineNo, freightId: freight.freight_id, operator: actor(ctx.state.user) }, transaction);
    await recordBusinessAction({
      businessType: 'freight', businessId: freight.freight_id, businessNo: freight.source_no,
      action: 'confirm_bill', user: ctx.state.user, comment: reason,
      detail: { batchId, lineNo, booked, cents, difference }, transaction
    });
    return { freightId: freight.freight_id, differenceCents: difference };
  });
  ctx.body = { code: 0, data };
}

module.exports = { accountFor, confirmLine, importBill, listBill, monthKey, openPeriod, preview, select, write };
