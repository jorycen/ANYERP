// Supplier terms are rebuilt under the payment transaction, including lines added before the new contract.
const conflict = message => { throw Object.assign(new Error(message), { status:409 }); };
const known = new Set(['UNTAXED','TAX_INCLUDED']);
function combine(values) {
  if (!values?.length || values.some(v => !v || v === 'UNKNOWN')) return 'UNKNOWN';
  if (values.includes('MIXED')) return 'MIXED';
  if (!values.every(v=>known.has(v))) return 'UNKNOWN';
  return new Set(values).size === 1 ? values[0] : 'MIXED';
}
// 仅兼容明确的旧凭证，不覆盖已记录的报价，也不将空税率当作零税率。
function legacyQuoteMode(r) {
  if (r.purchase_basis_version != null || r.quote_tax_mode != null) return null;
  const voucher = String(r.invoice_type || '').trim();
  if (voucher === '收据' && r.agreed_tax_rate == null) return 'UNTAXED';
  if (voucher === '专票13%' && (r.agreed_tax_rate == null || Number(r.agreed_tax_rate) === 13)) return 'TAX_INCLUDED';
  return null;
}
function describe(terms) {
  const mode = {TAX_INCLUDED:'含税', UNTAXED:'未税'}[terms.mode] || '未记录';
  return [terms.status === 'TAX_INCLUDED' ? '含税' : '未税', terms.document,
    terms.rate == null ? '无约定税率' : terms.rate + '%', '报价' + mode];
}
const cents = value => Math.round(Number(value) * 100);

// Net each previous settlement by purchase before applying its payment ratio.
// A positive line already cleared by its own credit is not another payment.
async function paidCreditAvailable(request, amounts, transaction, currentId) {
  const { getActiveSettlementState } = require('./settlementAllocation');
  const sources = await require('../../models').Payable.findAll({
    where: { request_id: request.request_id, supplier_id: request.supplier_id,
      distributor_id: request.distributor_id, source_type: ['purchase', 'purchase_adjustment'] },
    order: [['payable_id', 'ASC']],
    ...(transaction ? { transaction, lock: transaction.LOCK.UPDATE } : {})
  });
  const history = new Map();
  let originalCount = 0;
  for (const p of sources) {
    if (['cancelled','voided'].includes(p.status)) continue;
    const original = p.source_type === 'purchase';
    if (original && String(p.source_id) !== String(request.request_id)) return 0;
    if (!original && Number(p.total_amount) >= 0) continue;
    if (original) originalCount++;
    const state = await getActiveSettlementState(p.payable_id, transaction);
    let used = 0;
    for (const line of state.items) {
      const id = line.settlement_id;
      if (currentId != null && String(id) === String(currentId)) continue;
      const settlement = state.settlementMap.get(id);
      const total = cents(settlement.total_amount);
      const paid = cents(state.paidMap.get(id) ?? 0);
      const entry = history.get(id) || { net: 0, ratio: total > 0 ? Math.min(1, Math.max(0, paid / total)) : 0 };
      entry.net += cents(line.amount);
      history.set(id, entry);
      used += cents(line.amount);
    }
    const remaining = Math.abs(cents(p.total_amount)) - cents(p.offset_amount ?? 0) - Math.abs(used);
    const selected = Math.abs(amounts.get(String(p.payable_id)) ?? 0);
    if (!Number.isSafeInteger(remaining) || selected > remaining) return 0;
    if (original && remaining !== selected)
      conflict('采购单 ' + request.request_no + ' 请先选齐原单未结算余额，与负向调整等额冲平');
  }
  if (!originalCount) return 0;
  let available = 0;
  for (const { net, ratio } of history.values()) {
    // Credits in other active drafts already reserve the full amount.
    available += net > 0 ? net * ratio : net;
  }
  return Math.round(available);
}

async function verifiedSnapshot(payables, requests, items, parse, transaction, currentId) {
  const closed = new Map(requests.filter(r => ['revoked','replaced'].includes(r.status))
    .map(r => [String(r.request_id), r]));
  if (!closed.size) return snapshot(payables, requests, parse);
  const rows = payables.filter(p => closed.has(String(p.request_id)));
  const ids = [...new Set(rows.filter(p => p.source_type === 'purchase_adjustment')
    .map(p => p.source_id).filter(Boolean))];
  const adjustments = ids.length ? await require('../../models').PurchaseAdjustment.findAll({
    where: { adjustment_id: ids },
    ...(transaction ? { transaction, lock: transaction.LOCK.UPDATE } : {})
  }) : [];
  const byId = new Map(adjustments.map(a => [String(a.adjustment_id), a]));
  const amounts = new Map();
  for (const item of items) {
    const key = String(item.payable_id);
    amounts.set(key, (amounts.get(key) ?? 0) + Math.round(Number(item.amount) * 100));
  }
  const totals = new Map();
  const same = (a,b) => !!a && !!b && String(a) === String(b);
  for (const p of new Map(rows.map(row => [String(row.payable_id), row])).values()) {
    const key = String(p.request_id), r = closed.get(key);
    const amount = amounts.get(String(p.payable_id));
    const matches = row => same(row.request_id,r.request_id) && same(row.supplier_id,r.supplier_id)
      && same(row.distributor_id,r.distributor_id);
    const a = byId.get(String(p.source_id));
    const valid = p.source_type === 'purchase'
      ? same(p.source_id,r.request_id) && amount > 0 && Number(p.total_amount) > 0
      : p.source_type === 'purchase_adjustment' && a?.status === 'completed' && matches(a)
        && Number(a.total_amount_delta) < 0 && Number(p.total_amount) < 0 && amount < 0;
    const limit = Math.round(Math.abs(Number(p.total_amount)) * 100) - Math.round(Number(p.offset_amount ?? 0) * 100);
    if (!matches(p) || !valid || !Number.isSafeInteger(amount) || !Number.isSafeInteger(limit) || Math.abs(amount) > limit)
      conflict('采购单 ' + r.request_no + ' 需同时选择原应付和对应的已完成负向调整');
    totals.set(key, (totals.get(key) ?? 0) + amount);
  }
  let credit = 0;
  for (const [key, total] of totals) {
    if (!total) continue;
    const request = closed.get(key);
    const available = total < 0 ? await paidCreditAvailable(request, amounts, transaction, currentId) : 0;
    if (total > 0 || !Number.isSafeInteger(available) || -total > available)
      conflict('采购单 ' + request.request_no + ' 已撤单或换单，未付部分须等额冲平，抵扣不能超过剩余已付金额');
    credit -= total;
  }
  if (credit) {
    const reference = closed.get([...totals].find(([, total]) => total < 0)[0]);
    const other = new Map(payables.map(p => [String(p.payable_id), p]));
    let positive = 0;
    for (const [id, p] of other) {
      if (!same(p.supplier_id, reference.supplier_id) || !same(p.distributor_id, reference.distributor_id))
        conflict('已付采购抵扣须为同供应商、同经销商');
      if (!closed.has(String(p.request_id)) && Number(p.total_amount) > 0)
        positive += Math.max(0, amounts.get(id) ?? 0);
    }
    if (!Number.isSafeInteger(positive) || positive < credit)
      conflict('请勾选同供应商、同经销商的其他正向应付，金额须足以抵扣已付采购调整');
  }
  return snapshot(payables, requests, parse, totals);
}
function snapshot(payables, requests, parse, cleared = new Map()) {
  const byId = new Map(requests.map(r => [String(r.request_id), r]));
  const lines = payables.map(p => {
    const r = byId.get(String(p.request_id));
    const label = r?.request_no || p.request_no || p.payable_id || p.request_id;
    if (!r || !p.request_id || (r.status && r.status !== 'approved' && !cleared.has(String(p.request_id))) ||
      (r.distributor_id && p.distributor_id && String(p.distributor_id)!==String(r.distributor_id)) ||
      (p.supplier_id && r.supplier_id && String(p.supplier_id) !== String(r.supplier_id)))
      conflict('来源采购单缺失、未生效或供应商不一致，请核实 ' + label);
    const parsed = parse(r.invoice_type);
    if (!known.has(parsed.taxStatus)) conflict('采购单 '+label+' 的约定票种待补，请先核实或移出结算单');
    const mode = legacyQuoteMode(r) || r.quote_tax_mode || null;
    if (r.purchase_basis_version != null && (Number(r.purchase_basis_version)!==1 || !known.has(mode) ||
      !['专票13%', '收据'].includes(r.invoice_type) ||
      (r.invoice_type==='收据' ? r.agreed_tax_rate!=null : Number(r.agreed_tax_rate)!==13)))
      conflict('采购单 '+label+' 报价或约定税率缺失，请核对原单');
    return { label, terms: { status:parsed.taxStatus, document:parsed.documentType, rate:parsed.taxRate, mode } };
  });
  if (!lines.length) conflict('缺少结算来源明细');
  const first = lines[0];
  const fields = ['status','document','rate','mode'];
  for (const line of lines.slice(1)) {
    const i = fields.findIndex(k => first.terms[k] !== line.terms[k]);
    if (i < 0) continue;
    const reason = ['税务属性','约定票种','约定税率','报价口径'][i];
    conflict(`${reason}不同，采购单 ${first.label}（${describe(first.terms)[i]}）与 ${line.label}（${describe(line.terms)[i]}），请分开结算`);
  }
  return {tax_status:first.terms.status, purchase_basis:first.terms};
}
async function validate(settlement, transaction, {items, rebuild=false}={}) {
  if(settlement.settlement_type!=='supplier') return {};
  const M=require('../../models'), {Op}=require('sequelize');
  const options=transaction ? {transaction, lock:transaction.LOCK.UPDATE} : {};
  items ||= await M.SettlementItem.findAll({where:{settlement_id:settlement.settlement_id},...options});
  const ids=[...new Set(items.map(i=>i.payable_id))];
  if (!ids.length || ids.some(id=>!id)) conflict('结算明细缺少应付来源');
  const payables=await M.Payable.findAll({where:{payable_id:{[Op.in]:ids}},...options});
  if (ids.length!==payables.length || payables.some(p=>['cancelled','voided'].includes(p.status) ||
    String(p.distributor_id)!==String(settlement.distributor_id) || String(p.supplier_id)!==String(settlement.supplier_id)))
    conflict('结算来源已作废或主体、供应商不一致');
  const requests=await M.PurchaseRequest.findAll({where:{request_id:{[Op.in]:[...new Set(payables.map(p=>p.request_id))]}},...options});
  const result=await verifiedSnapshot(payables,requests,items,require('./payableController').parsePayableInvoice,transaction,settlement.settlement_id);
  if (!rebuild) {
    let prev=settlement.purchase_basis;
    // Existing all-legacy settlements may predate the mode field or the entire snapshot.
    if (prev?.mode == null && requests.every(legacyQuoteMode)) {
      prev = prev ? { ...prev, mode: result.purchase_basis.mode } : result.purchase_basis;
    }
    if (settlement.tax_status!==result.tax_status || (!prev && result.purchase_basis.mode) ||
      (prev && Object.keys(result.purchase_basis).some(k=>prev[k]!==result.purchase_basis[k])))
      conflict('结算票税快照与有效采购来源不一致，请退回草稿重新核实');
  }
  return result;
}
module.exports={combine,snapshot,verifiedSnapshot,validate};
