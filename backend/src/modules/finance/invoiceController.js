const { PurchaseInvoice, PurchaseInvoiceNumber, PurchaseInvoiceAllocation, SettlementPaymentRecord, Settlement, Supplier, Distributor, sequelize } = require('../../models');
const proof = require('./invoiceProof');
const { invoiceAmounts, invoiceNumbers } = require('./invoiceAmounts');
const { Op } = require('sequelize');
const { generateUUID } = require('../../utils');
const { canAccessDistributor, distributorWhere } = require('../../utils/distributorScope');
const { sendExcel } = require('../../utils/excelExport');
const { recordBusinessAction } = require('../../utils/businessActionLog');

const money = value => Math.round(Number(value || 0) * 100) / 100;
const text = value => String(value || '').trim();

function scope(where, user) { Object.assign(where, distributorWhere(user)); return where; }

function chinaDate(value = new Date()) {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}( |$)/.test(value)) return value.slice(0,10);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(value));
}

function buildInvoiceWhere(query, user) {
  const where = scope({ status: 'active' }, user);
  if (query.distributorId) where[Op.and] = [{ distributor_id: String(query.distributorId) }];
  if (query.keyword) where[Op.or] = [...['invoice_no', 'supplier_name'].map(key => ({ [key]: { [Op.like]: `%${text(query.keyword)}%` } })),
    sequelize.literal(`EXISTS (SELECT 1 FROM T_PURCHASE_INVOICE_NUMBER n WHERE n.INVOICE_ID=PurchaseInvoice.INVOICE_ID AND n.INVOICE_NO LIKE ${sequelize.escape(`%${text(query.keyword)}%`)})`)];
  if (query.startDate || query.endDate) {
    where.invoice_date = {};
    if (query.startDate) where.invoice_date[Op.gte] = query.startDate;
    if (query.endDate) where.invoice_date[Op.lte] = query.endDate;
  }
  return where;
}

async function queryInvoices(where) {
  const list = await PurchaseInvoice.findAll({ where, include: [{ model: PurchaseInvoiceAllocation, as: 'allocations' }], order: [['invoice_date', 'DESC'], ['create_time', 'DESC']] });
  const distributors = list.length ? await Distributor.findAll({where:{distributor_id:{[Op.in]:[...new Set(list.map(row=>row.distributor_id).filter(Boolean))]}},attributes:['distributor_id','name'],raw:true}) : [];
  const numberRows = list.length ? await PurchaseInvoiceNumber.findAll({ where: { invoice_id: { [Op.in]: list.map(row => row.invoice_id) } }, raw: true }) : [];
  const settlementIds = [...new Set(list.flatMap(row => (row.allocations || []).map(item => item.settlement_id).filter(Boolean).map(String)))];
  const settlements = settlementIds.length
    ? await Settlement.findAll({ where: { settlement_id: { [Op.in]: settlementIds }, is_deleted: 0 }, attributes: ['settlement_id', 'settlement_no', 'supplier_name', 'total_amount', 'status', 'payment_status'] })
    : [];
  const settlementMap = new Map(settlements.map(row => [String(row.settlement_id), row]));
  list.forEach(invoice => {
    invoice.setDataValue('distributor_name', distributors.find(row=>String(row.distributor_id)===String(invoice.distributor_id))?.name || '归属待核对');
    const numbers = numberRows.filter(row => row.invoice_id === invoice.invoice_id).map(row => row.invoice_no);
    invoice.setDataValue('invoice_numbers', numbers.length ? numbers : [invoice.invoice_no]);
    invoice.setDataValue('invoice_numbers_text', (numbers.length ? numbers : [invoice.invoice_no]).join('、'));
    const links = buildInvoiceSettlementLinks(invoice.allocations, settlementMap);
    invoice.setDataValue('settlement_links', links);
  });
  return list;
}

function buildInvoiceSettlementLinks(allocations = [], settlementMap = new Map()) {
  const links = new Map();
  allocations.forEach(allocation => {
    const settlementId = String(allocation.settlement_id || '');
    if (!settlementId) return;
    const settlement = settlementMap.get(settlementId);
    const current = links.get(settlementId);
    if (current) {
      current.allocation_amount = money(current.allocation_amount + Number(allocation.amount || 0));
      return;
    }
    links.set(settlementId, {
      settlement_id: allocation.settlement_id,
      settlement_no: settlement?.settlement_no || allocation.settlement_id,
      allocation_amount: money(allocation.amount),
      settlement_total_amount: settlement ? money(settlement.total_amount) : null,
      status: settlement?.status || '',
      payment_status: settlement?.payment_status || ''
    });
  });
  return [...links.values()];
}

function invoiceExportRows(list) {
  return list.flatMap(invoice => {
    const data = invoice.toJSON ? invoice.toJSON() : invoice;
    const links = data.settlement_links?.length ? data.settlement_links : [{}];
    return links.map(link => ({
      经销商: data.distributor_name || '', 供应商: data.supplier_name || '', 销方税号: data.supplier_tax_no || '',
      发票号码: data.invoice_numbers_text || data.invoice_no || '', 开票日期: data.invoice_date || '', 票种: data.invoice_type || '',
      税率: data.tax_rate === null || data.tax_rate === undefined ? '' : `${money(Number(data.tax_rate) * 100)}%`,
      不含税金额: money(data.amount_without_tax), 税额: money(data.tax_amount), 价税合计: money(data.total_amount),
      关联结算单: link.settlement_no || '', 本票分摊金额: link.allocation_amount === undefined ? '' : money(link.allocation_amount),
      登记人: data.create_user || '', 登记时间: data.create_time || '', 备注: data.remark || ''
    }));
  });
}

async function findInvoiceCandidates(query, user) {
  const { supplierName, status = 'open' } = query;
  const rows = await sequelize.query(`
    SELECT p.PAYMENT_ID payment_id, p.SETTLEMENT_ID settlement_id, p.SETTLEMENT_NO settlement_no,
      p.SUPPLIER_NAME supplier_name, p.DISTRIBUTOR_ID distributor_id, p.AMOUNT paid_amount, p.PAYMENT_TIME payment_time,
      COALESCE(SUM(CASE WHEN i.INVOICE_ID IS NULL THEN 0 ELSE a.AMOUNT END), 0) invoiced_amount
    FROM T_SETTLEMENT_PAYMENT_RECORD p
    INNER JOIN T_SETTLEMENT s ON s.SETTLEMENT_ID = p.SETTLEMENT_ID
    LEFT JOIN T_PURCHASE_INVOICE_ALLOCATION a ON a.PAYMENT_ID = p.PAYMENT_ID
    LEFT JOIN T_PURCHASE_INVOICE i ON i.INVOICE_ID = a.INVOICE_ID AND i.STATUS = 'active'
    WHERE p.STATUS = 'active' AND p.AMOUNT > 0 AND s.TAX_STATUS = 'TAX_INCLUDED'
      AND (:supplierName = '' OR p.SUPPLIER_NAME LIKE CONCAT('%', :supplierName, '%'))
    GROUP BY p.PAYMENT_ID
    HAVING (:status <> 'open' OR p.AMOUNT - COALESCE(SUM(CASE WHEN i.INVOICE_ID IS NULL THEN 0 ELSE a.AMOUNT END), 0) > 0.005)
    ORDER BY p.PAYMENT_TIME ASC`, { replacements: { supplierName: text(supplierName), status }, type: sequelize.QueryTypes.SELECT });
  const distributors = await Distributor.findAll({where:distributorWhere(user),attributes:['distributor_id','name'],raw:true});
  return rows.filter(row => canAccessDistributor(user, row.distributor_id) && (!query.distributorId || String(row.distributor_id)===String(query.distributorId)))
    .map(row => ({ ...row, distributor_name: distributors.find(d=>String(d.distributor_id)===String(row.distributor_id))?.name || '归属待核对', remaining_amount: money(row.paid_amount - row.invoiced_amount), due_date: new Date(new Date(row.payment_time).getTime() + 30 * 86400000), warning_status: new Date() > new Date(new Date(row.payment_time).getTime() + 30 * 86400000) ? 'overdue' : new Date() > new Date(new Date(row.payment_time).getTime() + 20 * 86400000) ? 'near_due' : 'normal' }))
    .filter(row=>(!query.warning || row.warning_status===query.warning) && (!query.startDate || chinaDate(row.payment_time)>=query.startDate) && (!query.endDate || chinaDate(row.payment_time)<=query.endDate));
}

async function getInvoiceCandidates(ctx) {
  const visible = await findInvoiceCandidates(ctx.query, ctx.state.user);
  ctx.body = { code: 0, data: { list: visible, summary: { receivable_amount: money(visible.reduce((s, r) => s + Number(r.paid_amount), 0)), unreceived_amount: money(visible.reduce((s, r) => s + r.remaining_amount, 0)), overdue_amount: money(visible.filter(r => r.warning_status === 'overdue').reduce((s, r) => s + r.remaining_amount, 0)) } } };
  ctx.body.data.distributors = await Distributor.findAll({where:distributorWhere(ctx.state.user),attributes:['distributor_id','name'],raw:true});
}

async function exportInvoiceCandidates(ctx) {
  const list = await findInvoiceCandidates({ ...ctx.query, status: 'open' }, ctx.state.user);
  const rows = list.map(row => ({
    付款流水ID: row.payment_id,
    经销商: row.distributor_name || '',
    供应商: row.supplier_name || '',
    结算单号: row.settlement_no || '',
    付款时间: row.payment_time || '',
    付款金额: money(row.paid_amount),
    已登记金额: money(row.invoiced_amount),
    未登记金额: money(row.remaining_amount),
    税号: '',
    发票号码: '', 开票日期:'', 票种:'', '税率（小数）':'', 价税合计:'', 票面税额:'', 本次分摊:''
  }));
  sendExcel(ctx, rows, ['付款流水ID', '经销商', '供应商', '结算单号', '付款时间', '付款金额', '已登记金额', '未登记金额', '税号', '发票号码','开票日期','票种','税率（小数）','价税合计','票面税额','本次分摊'], `未登记发票清单_${chinaDate()}.xlsx`, '未登记发票清单', { textHeaders: ['付款流水ID', '结算单号', '税号', '发票号码'] });
}

async function listInvoices(ctx) {
  const list = await queryInvoices(buildInvoiceWhere(ctx.query, ctx.state.user));
  ctx.body = { code: 0, data: { list } };
}

async function exportInvoices(ctx) {
  const list = await queryInvoices(buildInvoiceWhere(ctx.query, ctx.state.user));
  sendExcel(ctx, invoiceExportRows(list), [
    '经销商', '供应商', '销方税号', '发票号码', '开票日期', '票种', '税率',
    '不含税金额', '税额', '价税合计', '关联结算单', '本票分摊金额', '登记人', '登记时间', '备注'
  ], `采购进项发票_${new Date().toISOString().slice(0, 10)}.xlsx`, '采购进项发票');
}

const { normalize: invoiceTypeName } = require('./expenseInvoiceType');
const missingRate = rate => rate == null || String(rate).trim() === '';

async function registrationTerms(settlements, payments) {
  const incomplete = settlements.filter(({ purchase_basis: b }) =>
    !b?.document || !b.status || missingRate(b.rate));
  if (!incomplete.length) return settlements.map(s => s.purchase_basis);

  // Keep unmatched lines: dropping a broken link could make a mixed group look unanimous.
  const sources = await sequelize.query(`
    SELECT i.SETTLEMENT_ID settlement_id, p.PAYABLE_ID payable_id,
      r.REQUEST_ID request_id, r.INVOICE_TYPE invoice_type, r.AGREED_TAX_RATE agreed_tax_rate,
      r.QUOTE_TAX_MODE quote_tax_mode, r.PURCHASE_BASIS_VERSION purchase_basis_version
    FROM T_SETTLEMENT_ITEM i
    JOIN T_SETTLEMENT s ON s.SETTLEMENT_ID = i.SETTLEMENT_ID
    LEFT JOIN T_PAYABLE p ON p.PAYABLE_ID = i.PAYABLE_ID
      AND p.DISTRIBUTOR_ID = s.DISTRIBUTOR_ID AND p.SUPPLIER_ID = s.SUPPLIER_ID
      AND p.STATUS NOT IN ('cancelled','voided')
    LEFT JOIN T_PURCHASE_REQUEST r ON r.REQUEST_ID = p.REQUEST_ID AND r.STATUS = 'approved'
      AND r.DISTRIBUTOR_ID = s.DISTRIBUTOR_ID AND r.SUPPLIER_ID = s.SUPPLIER_ID
    WHERE i.SETTLEMENT_ID IN (:ids)`, {
    replacements: { ids: incomplete.map(s => s.settlement_id) }, type: sequelize.QueryTypes.SELECT
  });
  const grouped = new Map();
  for (const line of sources) {
    if (!grouped.has(line.settlement_id)) grouped.set(line.settlement_id, []);
    grouped.get(line.settlement_id).push(line);
  }
  const { snapshot } = require('./settlementBasis');
  const { parsePayableInvoice } = require('./payableController');
  const resolved = new Map();
  for (const settlement of incomplete) {
    const { settlement_id: id, purchase_basis: saved } = settlement;
    const lines = grouped.get(id);
    if (!lines?.length || !settlement.distributor_id ||
        payments.some(p => p.settlement_id === id && p.distributor_id !== settlement.distributor_id)) continue;
    if (lines.some(line => !line.request_id || invoiceTypeName(line.invoice_type) !== '专票')) continue;
    let basis;
    try {
      basis = snapshot(lines, lines, parsePayableInvoice).purchase_basis;
    } catch (error) {
      if (error.status === 409) continue;
      throw error;
    }
    if (basis.status !== 'TAX_INCLUDED' || (basis.mode && basis.mode !== basis.status) ||
        (saved?.status && saved.status !== basis.status) || (saved?.mode && saved.mode !== basis.status) ||
        (saved?.document && invoiceTypeName(saved.document) !== invoiceTypeName(basis.document))) continue;
    const rates = lines.map(line => line.agreed_tax_rate ?? basis.rate);
    const rate = rates[0];
    if (missingRate(rate) || rates.some(v => missingRate(v) || Number(v) !== Number(rate)) ||
        (basis.rate != null && Number(rate) !== basis.rate) ||
        (!missingRate(saved?.rate) && Number(saved.rate) !== Number(rate))) continue;
    resolved.set(id, { ...basis, rate });
  }
  return settlements.map(s => resolved.get(s.settlement_id) || s.purchase_basis);
}

async function registrationDefaults(rows, totalAmount) {
  const allocations = rows.map(row => ({ paymentId: row.payment_id, amount: row.remaining_amount }));
  const defaults = { allocations, totalAmount, invoiceType: '', taxRate: null };
  const ids = [...new Set(rows.map(row => row.settlement_id))];
  if (!ids.length || ids.some(id => !id)) return defaults;
  const settlements = await Settlement.findAll({
    where: { settlement_id: { [Op.in]: ids }, settlement_type: 'supplier', is_deleted: 0, tax_status: 'TAX_INCLUDED' },
    attributes: ['settlement_id', 'distributor_id', 'purchase_basis']
  });
  if (settlements.length !== ids.length) return defaults;
  // Settlement snapshots store percentage points. Invoice APIs use decimal rates.
  const terms = await registrationTerms(settlements, rows);
  const type = invoiceTypeName(terms[0]?.document);
  if (!['专票', '普票'].includes(type) || terms.some(term =>
    term?.status !== 'TAX_INCLUDED' || invoiceTypeName(term.document) !== type)) return defaults;
  defaults.invoiceType = type;
  const rate = terms[0].rate;
  if (!terms.every(term => /^\d{1,3}(?:\.\d{1,2})?$/.test(String(term.rate)) &&
    Number(term.rate) === Number(rate)) || Number(rate) > 100) return defaults;
  return { ...defaults, ...invoiceAmounts(totalAmount, Number((Number(rate) / 100).toFixed(4))) };
}

async function previewInvoice(ctx) {
  const body = ctx.request.body || {};
  if (body.paymentIds !== undefined) {
    if (!Array.isArray(body.paymentIds) || body.paymentIds.length > 1000) ctx.throw(400, '每次最多统计1000笔付款');
    const ids = [...new Set(body.paymentIds.map(String))];
    const rows = ids.length ? (await findInvoiceCandidates({status:'open'},ctx.state.user)).filter(row=>ids.includes(String(row.payment_id))) : [];
    if (rows.length !== ids.length) ctx.throw(400, '勾选付款已变化或无权限，请刷新后重新勾选');
    ctx.body = {code:0,data:{selectedCount:rows.length,selectedRemainingAmount:money(rows.reduce((sum,row)=>sum+row.remaining_amount,0))}};
    if (body.registrationDefaults === true) {
      ctx.body.data.registration = await registrationDefaults(rows, ctx.body.data.selectedRemainingAmount);
    }
    return;
  }
  const allocations = Array.isArray(body.allocations) ? body.allocations : [];
  if (body.totalAmount === undefined) allocations.forEach(row => invoiceAmounts(row.amount, body.taxRate));
  const total = body.totalAmount === undefined ? money(allocations.reduce((sum, row) => sum + Number(row.amount), 0)) : body.totalAmount;
  ctx.body = { code: 0, data: invoiceAmounts(total, body.taxRate) };
}

async function createInvoice(ctx) {
  const body = ctx.request.body || {}; const allocations = Array.isArray(body.allocations) ? body.allocations : [];
  const numbers = invoiceNumbers(body.invoiceNumbers || [body.invoiceNo]);
  const invoiceNo = numbers[0];
  const calculated = proof.face(body);
  for (const item of allocations) proof.amount(item.amount,'付款分摊');
  const total = calculated.totalAmount, withoutTax = calculated.amountWithoutTax, tax = calculated.taxAmount;
  if (!body.invoiceDate || !text(body.invoiceType)) ctx.throw(400, '请完整填写发票信息');
  if (total <= 0 || withoutTax < 0 || tax < 0 || money(withoutTax + tax) !== total) ctx.throw(400, '发票金额或税额不正确');
  if (!allocations.length || money(allocations.reduce((s, row) => s + Number(row.amount || 0), 0)) !== total) ctx.throw(400, '发票总额必须与付款分摊金额一致');
  if (new Set(allocations.map(row => String(row.paymentId || ''))).size !== allocations.length) ctx.throw(400, '同一付款流水不能重复分摊');
  await sequelize.transaction(async transaction => {
    const paymentRows = [];
    for (const allocation of [...allocations].sort((a,b) => String(a.paymentId).localeCompare(String(b.paymentId)))) {
      const payment = await SettlementPaymentRecord.findOne({ where: { payment_id: allocation.paymentId, status: 'active' }, include: [{ model: Settlement, required: true, where: { tax_status: 'TAX_INCLUDED' } }], transaction, lock: transaction.LOCK.UPDATE });
      if (!payment || !canAccessDistributor(ctx.state.user, payment.distributor_id)) ctx.throw(400, '付款记录不存在、已冲销或无权限');
      const used = await activeInvoiceAmount(payment.payment_id, transaction);
      if (money(allocation.amount) <= 0 || money(used + Number(allocation.amount)) > money(payment.amount)) ctx.throw(400, `付款单 ${payment.settlement_no} 的可收票余额不足`);
      paymentRows.push(payment);
    }
    const first = paymentRows[0];
    if (paymentRows.some(payment => String(payment.distributor_id || '') !== String(first.distributor_id || ''))) ctx.throw(400, '一张发票不能关联不同经销商的付款');
    if (paymentRows.some(p=>p.Settlement?.supplier_id!==first.Settlement?.supplier_id))ctx.throw(400,'同一票组须为同一供应商');
    if (paymentRows.some(payment => String(payment.supplier_name || '') !== String(first.supplier_name || ''))) ctx.throw(400, '一张发票不能关联不同供应商的付款');
    const supplierId = first.Settlement?.supplier_id;
    const supplier = supplierId ? await Supplier.findByPk(supplierId, { transaction }) : null;
    const supplierTaxNo = text(supplier?.tax_no) || null;
    const invoice = await saveInvoice(ctx, { invoice_id: generateUUID(), distributor_id: first.distributor_id, supplier_name: first.supplier_name, supplier_tax_no: supplierTaxNo, invoice_code: '', invoice_no: invoiceNo, invoice_numbers: numbers, invoice_date: body.invoiceDate, invoice_type: text(body.invoiceType), tax_rate: calculated.taxRate, amount_without_tax: withoutTax, tax_amount: tax, total_amount: total, remark: text(body.remark), create_user: ctx.state.user.name || ctx.state.user.staffId }, transaction);
    const paymentMap = new Map(paymentRows.map(row => [String(row.payment_id), row]));
    for (const allocation of allocations) await PurchaseInvoiceAllocation.create({ allocation_id: generateUUID(), invoice_id: invoice.invoice_id, payment_id: allocation.paymentId, settlement_id: paymentMap.get(String(allocation.paymentId)).settlement_id, amount: money(allocation.amount) }, { transaction });
  });
  ctx.body = { code: 0, message: '发票已登记并计入已收票' };
}

async function activeInvoiceAmount(paymentId, transaction) {
  return money(await PurchaseInvoiceAllocation.sum('amount', { where: { payment_id: paymentId },
    include: [{ model: PurchaseInvoice, attributes: [], required: true, where: { status: 'active' } }], transaction }) || 0);
}

// Reuse the unique invoice identity after return; keep earlier facts in the audit log.
async function saveInvoice(ctx, values, transaction) {
  const numbers = invoiceNumbers(values.invoice_numbers || [values.invoice_no]);
  const scopeWhere = { distributor_id: values.distributor_id, supplier_name: values.supplier_name || '' };
  await Distributor.findByPk(values.distributor_id,{transaction,lock:transaction.LOCK.UPDATE});
  const duplicate = await sequelize.query('SELECT EXPENSE_ID FROM T_EXPENSE_INVOICE_EVIDENCE WHERE DISTRIBUTOR_ID=:owner AND INVOICE_NO IN (:numbers) FOR UPDATE',
    {type:sequelize.QueryTypes.SELECT,transaction,replacements:{owner:values.distributor_id,numbers}});
  if(duplicate.length)ctx.throw(409,'该票号已登记费用实票，不能重复计入采购进项');
  const identities = [scopeWhere, ...(values.supplier_tax_no ? [{ supplier_tax_no: values.supplier_tax_no }] : [])];
  const numberRows = await PurchaseInvoiceNumber.findAll({ where: { [Op.or]: identities, invoice_no: { [Op.in]: numbers } }, transaction, lock: transaction.LOCK.UPDATE });
  // Legacy single invoices have no child rows. Keep them in duplicate checks.
  const collisions = await PurchaseInvoice.findAll({ where: { [Op.or]: [
    { ...scopeWhere, invoice_no: { [Op.in]: numbers } },
    ...(values.supplier_tax_no ? [{ supplier_tax_no: values.supplier_tax_no, invoice_no: { [Op.in]: numbers } }] : []),
    ...(numberRows.length ? [{ invoice_id: { [Op.in]: numberRows.map(row => row.invoice_id) } }] : [])
  ] }, transaction, lock: transaction.LOCK.UPDATE });
  if (collisions.some(row => row.status !== 'returned')) ctx.throw(409, '组内有发票号码已登记，请勿重复登记');
  if (collisions.length > 1) ctx.throw(409, '已退回的不同登记组不能合并，请分别重新登记');
  if (collisions.length === 1) {
    const previousNumbers = await PurchaseInvoiceNumber.findAll({ where: { invoice_id: collisions[0].invoice_id }, transaction });
    const original = previousNumbers.length ? previousNumbers.map(row => row.invoice_no.toUpperCase()).sort() : [collisions[0].invoice_no.toUpperCase()];
    if (JSON.stringify(original) !== JSON.stringify(numbers.map(number => number.toUpperCase()).sort())) ctx.throw(409, '已退回的登记须保留原整组发票号码重新登记');
    values = { ...values, invoice_no: collisions[0].invoice_no, supplier_tax_no: collisions[0].supplier_tax_no };
  }
  const { invoice_numbers, ...header } = values;
  let invoice;
  try { invoice = await saveInvoiceHeader(ctx, header, transaction); }
  catch (error) { if (error.name === 'SequelizeUniqueConstraintError') ctx.throw(409, '发票号码已登记，请刷新核对'); throw error; }
  await PurchaseInvoiceNumber.destroy({ where: { invoice_id: invoice.invoice_id }, transaction });
  try {
    await PurchaseInvoiceNumber.bulkCreate(numbers.map(number => ({ number_id: generateUUID(), invoice_id: invoice.invoice_id,
      ...scopeWhere, supplier_tax_no: values.supplier_tax_no || null, invoice_no: number })), { transaction });
  } catch (error) { if (error.name === 'SequelizeUniqueConstraintError') ctx.throw(409, '发票号码已登记，请刷新核对'); throw error; }
  await recordBusinessAction({ businessType: 'purchase_invoice', businessId: invoice.invoice_id, businessNo: invoice.invoice_no,
    action: 'numbers_registered', user: ctx.state.user, detail: { invoiceNumbers: numbers, totalAmount: values.total_amount }, transaction });
  return invoice;
}

async function saveInvoiceHeader(ctx, values, transaction) {
  const previous = await PurchaseInvoice.findOne({ where: { supplier_tax_no: values.supplier_tax_no,
    invoice_code: values.invoice_code, invoice_no: values.invoice_no }, transaction, lock: transaction.LOCK.UPDATE });
  if (!previous) return PurchaseInvoice.create(values, { transaction });
  if (previous.status !== 'returned') ctx.throw(409, `发票号码 ${values.invoice_no} 已登记，请勿重复登记`);
  if (!canAccessDistributor(ctx.state.user, previous.distributor_id) || String(previous.distributor_id) !== String(values.distributor_id)) ctx.throw(403, '无权重新登记该经销商的发票');
  const allocations = await PurchaseInvoiceAllocation.findAll({ where: { invoice_id: previous.invoice_id }, transaction });
  await recordBusinessAction({ businessType: 'purchase_invoice', businessId: previous.invoice_id, businessNo: previous.invoice_no,
    action: 'reregistered', user: ctx.state.user, fromStatus: 'returned', toStatus: 'active',
    detail: { before: previous.toJSON(), allocations: allocations.map(row => row.toJSON()), after: { ...values, invoice_id: previous.invoice_id, status: 'active' } }, transaction });
  await PurchaseInvoiceAllocation.destroy({ where: { invoice_id: previous.invoice_id }, transaction });
  const { invoice_id, ...patch } = values;
  await previous.update({ ...patch, status: 'active', create_time: new Date() }, { transaction });
  return previous;
}

async function returnInvoice(ctx) {
  const reason = text(ctx.request.body?.reason);
  if (!reason || reason.length > 512) ctx.throw(400, '请填写退回原因，最多512字');
  await sequelize.transaction(async transaction => {
    const invoice = await PurchaseInvoice.findByPk(ctx.params.invoiceId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!invoice) ctx.throw(404, '发票登记不存在');
    if (!canAccessDistributor(ctx.state.user, invoice.distributor_id)) ctx.throw(403, '无权退回该经销商的发票');
    if (invoice.status !== 'active') ctx.throw(409, '该发票已退回或状态已变化，请刷新');
    const used=await proof.usage({sequelize},invoice.invoice_id,transaction);
    if(used.some(x=>Number(x.used)!==0))ctx.throw(409,'该票组已有财务分摊，请先核对原分摊及锁定期间');
    const allocations = await PurchaseInvoiceAllocation.findAll({ where: { invoice_id: invoice.invoice_id }, transaction });
    const numbers = await PurchaseInvoiceNumber.findAll({ where: { invoice_id: invoice.invoice_id }, transaction });
    await recordBusinessAction({ businessType: 'purchase_invoice', businessId: invoice.invoice_id, businessNo: invoice.invoice_no,
      action: 'returned', fromStatus: 'active', toStatus: 'returned', user: ctx.state.user, comment: reason,
      detail: { invoice: invoice.toJSON(), invoiceNumbers: numbers.map(row => row.invoice_no), allocations: allocations.map(row => row.toJSON()) }, transaction });
    await invoice.update({ status: 'returned' }, { transaction });
  });
  ctx.body = { code: 0, message: '整张发票已退回，关联有效付款已恢复待收票金额' };
}

function normalizeInvoiceImportRows(rows) {
  const selected = [];
  const errors = [];
  const seenPayments = new Set();
  (Array.isArray(rows) ? rows : []).forEach((row, index) => {
    const rowNo = Number(row.excelRow) || index + 2;
    const paymentId = text(row.paymentId ?? row['付款流水ID']);
    const supplierTaxNo = text(row.supplierTaxNo ?? row['税号']);
    const invoiceNo = text(row.invoiceNo ?? row['发票号码']);
    if (!supplierTaxNo && !invoiceNo) {
      if(['invoiceDate','invoiceType','taxRate','totalAmount','actualTax','allocation','开票日期','票种','税率（小数）','价税合计','票面税额','本次分摊'].some(k=>String(row[k]??'').trim())) errors.push({row:rowNo,message:'票面信息不完整，请填写税号和发票号码'});
      return;
    }
    if (!paymentId) return errors.push({ row: rowNo, message: '付款流水ID缺失，请使用系统导出的文件' });
    if (!supplierTaxNo || !invoiceNo) return errors.push({ row: rowNo, message: '税号和发票号码必须同时填写' });
    if (seenPayments.has(paymentId)) return errors.push({ row: rowNo, message: '付款流水ID重复' });
    seenPayments.add(paymentId);
    selected.push({ row: rowNo, paymentId, supplierTaxNo, invoiceNo });
  });
  if (!selected.length && !errors.length) errors.push({ row: 0, message: '没有找到已填写税号和发票号码的记录' });
  return { selected, errors };
}

async function importInvoices(ctx) {
  const rows=ctx.request.body?.rows;
  const parsed = proof.enrich(normalizeInvoiceImportRows(rows),Array.isArray(rows)?rows:[]);
  if (parsed.errors.length) {
    ctx.body = { code: 400, message: '导入校验失败，整批未处理', data: { errors: parsed.errors } };
    return;
  }
  const groups = new Map();
  parsed.selected.forEach(row => {
    const key = `${row.supplierTaxNo}\u0000${row.invoiceNo}`;
    if (!groups.has(key)) groups.set(key, { supplierTaxNo: row.supplierTaxNo, invoiceNo: row.invoiceNo, rows: [] });
    groups.get(key).rows.push(row);
  });

  const result = await sequelize.transaction(async transaction => {
    let allocationCount = 0;
    for (const group of groups.values()) {
      const payments = [];
      const allocations = [];
      for (const source of group.rows) {
        const payment = await SettlementPaymentRecord.findOne({ where: { payment_id: source.paymentId, status: 'active' }, include: [{ model: Settlement, required: true, where: { tax_status: 'TAX_INCLUDED' } }], transaction, lock: transaction.LOCK.UPDATE });
        if (!payment || !canAccessDistributor(ctx.state.user, payment.distributor_id)) ctx.throw(400, `第${source.row}行付款记录不存在、已冲销或无权限`);
        const used = await activeInvoiceAmount(payment.payment_id, transaction);
        const remaining = money(Number(payment.amount || 0) - used);
        if (remaining <= 0) ctx.throw(400, `第${source.row}行结算单 ${payment.settlement_no} 已完成发票登记`);
        payments.push(payment);
        if(source.allocation>remaining)ctx.throw(400,'分摊超过可收票余额，第'+source.row+'行');
        allocations.push({ payment, amount: source.allocation });
      }
      const first = payments[0];
      if (payments.some(payment => String(payment.distributor_id || '') !== String(first.distributor_id || ''))) ctx.throw(400, `发票 ${group.invoiceNo} 关联了不同经销商`);
      if (payments.some(payment => String(payment.supplier_name || '') !== String(first.supplier_name || ''))) ctx.throw(400, `发票 ${group.invoiceNo} 关联了不同供应商`);
      const total = money(allocations.reduce((sum, row) => sum + row.amount, 0));
      const face=group.rows[0].face;
      if(total!==face.totalAmount || group.rows.some(x=>JSON.stringify(x.face)!==JSON.stringify(face)))ctx.throw(400,'同票各行的票面信息须一致，分摊合计须等于价税合计');
      const supplierId=first.Settlement?.supplier_id;
      if(payments.some(p=>p.Settlement?.supplier_id!==supplierId))ctx.throw(400,'供应商不一致');
      const supplier=supplierId && await Supplier.findByPk(supplierId,{transaction});
      if(supplier?.tax_no && text(supplier.tax_no)!==group.supplierTaxNo)ctx.throw(400,'税号与供应商档案不一致');
      const invoice = await saveInvoice(ctx, {
        invoice_id: generateUUID(), distributor_id: first.distributor_id, supplier_name: first.supplier_name,
        supplier_tax_no: group.supplierTaxNo, invoice_code: '', invoice_no: group.invoiceNo,
        invoice_date: face.invoiceDate, invoice_type: face.invoiceType, tax_rate: face.taxRate,
        amount_without_tax: face.amountWithoutTax, tax_amount: face.taxAmount, total_amount: total,
        remark: 'Excel批量导入', create_user: ctx.state.user.name || ctx.state.user.staffId
      }, transaction);
      for (const allocation of allocations) {
        await PurchaseInvoiceAllocation.create({ allocation_id: generateUUID(), invoice_id: invoice.invoice_id, payment_id: allocation.payment.payment_id, settlement_id: allocation.payment.settlement_id, amount: allocation.amount }, { transaction });
        allocationCount += 1;
      }
    }
    return { invoiceCount: groups.size, allocationCount };
  });
  ctx.body = { code: 0, message: `成功登记 ${result.invoiceCount} 张发票，共关联 ${result.allocationCount} 笔付款`, data: result };
}

module.exports = { getInvoiceCandidates, exportInvoiceCandidates, listInvoices, exportInvoices, previewInvoice, createInvoice, importInvoices, returnInvoice, _test: { buildInvoiceSettlementLinks, invoiceExportRows, normalizeInvoiceImportRows, activeInvoiceAmount, saveInvoice } };
