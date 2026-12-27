const { priceOf, zeroProof, options } = require('../purchase/purchaseBasis');

function batchBasis(row, value) {
  const unitPrice = priceOf(value, '批量入库');
  const mode = options.quoteTaxModes.find(m=>m.label===String(row['报价口径'] || '').trim() || m.value===row.quoteTaxMode);
  if (!mode) throw Object.assign(new Error('请填报价口径「含税报价」或「未税报价」'), {status:400});
  const proof = unitPrice === 0 ? zeroProof({
    reason:row['零元原因'], evidence:row['零元凭据'],
    ownership:row['权属']==='自有可售'?'OWNED':null,
    hasFuturePayment:row['后续应付']!=='无', hasAllocation:row['待分摊']!=='无'
  }, '批量入库') : null;
  return {version:1, quoteTaxMode:mode.value, unitPrice, zeroCostProof:proof};
}
function checkBatch(item) {
  const basis=item.receipt_basis;
  const price=priceOf(item.unit_price,'第'+item.row_no+'行');
  if (!options.invoiceTypes.some(t=>t.value===item.invoice_type) || !basis || basis.version!==1 ||
      !options.quoteTaxModes.some(t=>t.value===basis.quoteTaxMode) || basis.unitPrice!==price || basis.invoiceType!==item.invoice_type)
    throw Object.assign(new Error('第'+item.row_no+'行报价、凭证或价格缺失或已变化，请核对后重新提交'),{status:409});
  if (price===0) zeroProof(basis.zeroCostProof);
}
module.exports={batchBasis,checkBatch};
