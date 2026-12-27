const {status,totals,label,requiresAction,hash,fail}=require('../sales/invoiceEvidence');
const money=n=>Math.round(n*100)/100;
// Called before applying reviews. A change to evidence invalidates the prior review
// without modifying the frozen source order or a closed month's saved values.
function project(event, facts, header, returnId) {
  const sale=status(facts);
  const record=returnId?status(facts,returnId):sale;
  const isReturn=!!returnId;
  const requiresProof = isReturn
    ? header.redStatus!=='not_required' || (header.invoiceStatus!=='不开票' && !sale.empty) || !!record.selected.length
    : header.invoiceStatus!=='不开票' || !!sale.selected.length;
  const complete = !requiresProof || (record.complete && (!isReturn || sale.complete));
  const linksValid = !isReturn || (header.redStatus==='not_required'
    ? !header.redId || (header.redId===header.childId && header.childStatus==='not_required')
    : header.redStatus==='completed' && header.childId && header.redId===header.childId &&
      header.childStatus==='completed' && !!header.childNo &&
      record.selected.some(f=>f.invoiceNo===header.childNo) && Number(header.childAmount)===record.gross/100);
  const mismatch = facts.some(f=>String(f.storeId)!==String(header.storeId) || f.distributorId!==header.distributorId)
    || (isReturn && record.complete && record.status!==header.redStatus)
    || record.selected.some(f=>f.lines.some(l=>!event.detailItems.some(item=>String(item.itemId)===l.itemId)))
    || event.detailItems.some(item=>totals(record.selected,item.itemId).tax>Math.round(Math.abs(item.grossRevenue)*100));
  event.invoicePending=!!(!complete || !linksValid || mismatch);
  event.invoiceLabel=isReturn ? label(header.redStatus) :
    sale.empty?'已核实未开票':sale.complete?'蓝票已核实':sale.selected.length?'蓝票未录齐':
      header.invoiceStatus==='不开票'?'原单明确不开票':'待核实蓝票';
  event.actualInvoiceAmount=record.selected.length ? (isReturn?-1:1)*record.gross/100 : null;
  event.actualInvoiceTax=record.selected.length ? (isReturn?-1:1)*record.tax/100 : null;
  event.invoiceEvidenceHash=hash({intent:header.invoiceStatus,requested:header.requestedAmount,
    distributor:header.distributorId,redStatus:header.redStatus,child:[header.childId,header.childStatus,header.childNo],
    facts:record.selected.map(f=>[f.id,f.invoiceNo,f.lines,f.final]),blue:isReturn?sale.selected.map(f=>f.id):undefined});
  if(event.invoicePending) {
    const reason=mismatch?'票据与原业务主体或明细冲突':isReturn ?
      (requiresAction(header.redStatus)?'退货需核实原蓝票及应红范围':'请复核退货与实际红票关联'):'请核实原销售实开票或未开票依据';
    event.pendingCostReason=[event.pendingCostReason,reason].filter(Boolean).join('；');
    if(event.status==='confirmed') event.status='estimated';
  } else {
    for(const line of event.detailItems) {
      const expected=totals(record.selected,line.itemId).tax / 100;
      line.actualOutputVat=expected;
      line.outputVat=isReturn ? -expected : expected;
      line.netRevenue=money(line.grossRevenue-line.outputVat);
    }
    event.outputVat=(isReturn?-1:1)*record.tax/100;
    event.netRevenue=money(event.grossRevenue-event.outputVat);
    if(event.grossProfit!=null) {
      event.grossProfit=money(event.netRevenue-event.bookCost);
      event.grossMargin=event.netRevenue?money(event.grossProfit/event.netRevenue*100):null;
    }
    if(!isReturn && record.complete) {
      event.pendingCostReason=(event.pendingCostReason||'').split('；').filter(r=>r!=='销项缺少已核实的实际开票税额').join('；');
      if(!event.pendingCostReason && event.status==='estimated') event.status='confirmed';
    }
  }
  return event;
}
function validateReview(event,items) {
  if(event.invoicePending) fail('先核实原销售实开情况和退货红票，再确认财务税额');
  for(const row of items || []) {
    const line=event.detailItems.find(item=>String(item.itemId)===String(row.itemId));
    if(line.actualOutputVat!=null && row.outputVat!==line.actualOutputVat) fail('商品行销项税额与实际蓝票或红票不一致，请核对');
    if(line.noPurchaseInput && row.inputVat!==0) fail('明确收据或零成本行不能分摊采购进项');
  }
}
module.exports={project,validateReview};
