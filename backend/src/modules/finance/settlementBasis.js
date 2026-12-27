// Supplier terms are rebuilt under the payment transaction, including lines added before the new contract.
const conflict = message => { throw Object.assign(new Error(message), { status:409 }); };
const known = new Set(['UNTAXED','TAX_INCLUDED']);
function combine(values) {
  if (!values?.length || values.some(v => !v || v === 'UNKNOWN')) return 'UNKNOWN';
  if (values.includes('MIXED')) return 'MIXED';
  if (!values.every(v=>known.has(v))) return 'UNKNOWN';
  return new Set(values).size === 1 ? values[0] : 'MIXED';
}
function snapshot(payables, requests, parse) {
  const byId = new Map(requests.map(r => [String(r.request_id), r]));
  const lines = payables.map(p => {
    const r = byId.get(String(p.request_id));
    const label = p.request_no || p.payable_id;
    if (!r || !p.request_id || (r.status && r.status !== 'approved') ||
      (r.distributor_id && p.distributor_id && String(p.distributor_id)!==String(r.distributor_id)) ||
      (p.supplier_id && r.supplier_id && String(p.supplier_id) !== String(r.supplier_id)))
      conflict('来源采购单缺失、未生效或供应商不一致，请核实 ' + label);
    const parsed = parse(r.invoice_type);
    if (!known.has(parsed.taxStatus)) conflict('采购单 '+label+' 的约定票种待补，请先核实或移出结算单');
    const mode = r.quote_tax_mode || null;
    if (r.purchase_basis_version != null && (Number(r.purchase_basis_version)!==1 || !known.has(mode) ||
      !['专票13%', '收据'].includes(r.invoice_type) ||
      (r.invoice_type==='收据' ? r.agreed_tax_rate!=null : Number(r.agreed_tax_rate)!==13)))
      conflict('采购单 '+label+' 报价或约定税率缺失，请核对原单');
    return { status:parsed.taxStatus, document:parsed.documentType, rate:parsed.taxRate, mode };
  });
  if (!lines.length) conflict('缺少结算来源明细');
  if (new Set(lines.map(x=>JSON.stringify(x))).size!==1) conflict('含税、未税或约定票种和税率不同，请分开结算');
  return {tax_status:lines[0].status, purchase_basis:lines[0]};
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
    const prev=settlement.purchase_basis;
    if (settlement.tax_status!==result.tax_status || (!prev && result.purchase_basis.mode) ||
      (prev && Object.keys(result.purchase_basis).some(k=>prev[k]!==result.purchase_basis[k])))
      conflict('结算票税快照与有效采购来源不一致，请退回草稿重新核实');
  }
  return result;
}
module.exports={combine,snapshot,validate};
