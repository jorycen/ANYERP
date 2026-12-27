export const missingPrice = value => value == null || String(value).trim() === ''
export const quoteLabel = mode => ({ TAX_INCLUDED:'含税报价', UNTAXED:'未税报价' })[mode] || '未记录'
export const isZeroPrice = value => !missingPrice(value) && Number(value) === 0
export function purchaseProof(value) {
  if (typeof value === 'string') {
    try { value = JSON.parse(value) } catch { return null }
  }
  return value && typeof value === 'object' ? { ...value } : null
}

export function purchaseApprovalForm(data = {}) {
  const sale = typeof data.display_sale === 'string' ? JSON.parse(data.display_sale) : data.display_sale
  const line = sale?.lines[sale.index]
  return { displaySale: sale ? { orderNo:sale.orderNo, sn:line.snCode, salePrice:line.salePrice,
      supplierId:data.supplier_id || '', unitPrice:data.items?.[0]?.unit_price ?? '' } : null,
    zeroCostNotice: data.zero_cost_notice, supplierName: data.supplier_name || data.Supplier?.name || '', storeName: data.store_name || data.Store?.name || '',
    purchaseAmount: Number(data.total_amount ?? data.totalAmount ?? 0).toFixed(2),
    expressNo: data.express_no || data.expressNo || '-',
    freightAmount: Number(data.freight_amount ?? data.freightAmount ?? 0).toFixed(2),
    freightPlatformName: data.freight_platform_name || data.freightPlatformName || '-',
    productType: data.product_type || data.productType || [...new Set((data.items || []).map(item => item.product_type || item.productType).filter(Boolean))].join('、') || '-',
    invoiceType: data.invoice_type || data.invoiceType || '',
    quoteTaxMode: data.quote_tax_mode || data.quoteTaxMode || '',
    agreedTaxRate: data.agreed_tax_rate ?? data.agreedTaxRate ?? null,
    paymentMethod: data.payment_method || data.paymentMethod || '',
    items: (data.items || []).map(item => ({ itemId: item.item_id || item.itemId,
      productName: item.product_name || item.productName || '', isUsedProduct: Number(item.is_used_product || item.isUsedProduct) === 1,
      pnCode: item.pn_code || item.pnCode || '', quantity: item.quantity, unitPrice: item.unit_price ?? item.unitPrice, subtotal: item.subtotal,
      zeroCostProof: purchaseProof(item.zero_cost_proof ?? item.zeroCostProof), proofReviewed: false,
      grossProfitCostMode: item.gross_profit_cost_mode || item.grossProfitCostMode || 'PURCHASE_PRICE' })) }
}
export function purchaseApprovalPayload(form) {
  return { invoiceType: form.invoiceType, paymentMethod: form.paymentMethod,
    ...(form.quoteTaxMode ? { quoteTaxMode: form.quoteTaxMode, agreedTaxRate: form.agreedTaxRate } : {}),
    items: form.items.map(item => ({ itemId: item.itemId, grossProfitCostMode: item.grossProfitCostMode,
      ...(item.proofReviewed && item.zeroCostProof ? { zeroCostProof: item.zeroCostProof } : {}) })) }
}

export function displayPurchasePayload(form) {
  if (!form?.displaySale) return form?.items?.length ? { purchaseEdits: purchaseApprovalPayload(form) } : {}
  const { supplierId, unitPrice } = form.displaySale
  return { displayPurchase:{supplierId,unitPrice}, purchaseEdits:purchaseApprovalPayload(form) }
}
