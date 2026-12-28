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
function snapshot(payables, requests, parse) {
  const byId = new Map(requests.map(r => [String(r.request_id), r]));
  const lines = payables.map(p => {
    const r = byId.get(String(p.request_id));
    const label = r?.request_no || p.request_no || p.payable_id || p.request_id;
    if (!r || !p.request_id || (r.status && r.status !== 'approved') ||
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
  const result=snapshot(payables,requests,require('./payableController').parsePayableInvoice);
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
module.exports={combine,snapshot,validate};
