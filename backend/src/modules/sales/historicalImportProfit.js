// Confirmed imports are historical facts, not inputs to today's pricing formula.
const VERSION = 'HIST_IMPORT_CONFIRMED_V1';
const SOURCE = 'historical_import_confirmed';
const MESSAGE = '历史导入毛利已确认，禁止通用重算或覆盖；更正须另行核实授权';
const plain = row => row?.toJSON ? row.toJSON() : row;
const isProtected = row => plain(row)?.formula_version === VERSION;

function cents(value, label = '金额') {
  if (value === null || value === undefined || typeof value === 'boolean' ||
      !/^-?\d+(?:\.\d{1,2})?$/.test(String(value))) {
    throw new Error(`历史导入${label}缺失或无效，不能按零处理`);
  }
  const result = Math.round(Number(value) * 100);
  if (!Number.isSafeInteger(result)) throw new Error(`历史导入${label}超出范围`);
  return result;
}
const amount = value => value / 100;

function allowedImport(order, scope) {
  if (scope === '2025') return /^HIS2025\d+$/.test(String(order.order_no));
  if (scope !== '2026-01-08') return false;
  const date = String(order.create_time || '').slice(0, 10);
  return (/^HIS2026\d{6}$/.test(String(order.order_no)) && date >= '2026-01-01' && date < '2026-08-01') ||
    (/^RET202608\d{6}$/.test(String(order.order_no)) && date >= '2026-08-01' && date < '2026-09-01');
}

function buildSnapshot(orderInput, itemInputs, batch, now, { scope = '2025' } = {}) {
  const order = plain(orderInput), items = itemInputs.map(plain);
  if (!allowedImport(order, scope) || !items.length ||
      items.some(item => String(item.order_id) !== String(order.order_id))) {
    throw new Error('仅允许本批已明确确认的导入订单及其原明细');
  }
  let profit = 0, cost = 0, itemSales = 0;
  const lines = items.map(item => {
    const quantity = Number(item.quantity);
    if (!Number.isInteger(quantity) || quantity === 0) throw new Error('历史导入数量缺失或无效');
    const savedProfit = cents(item.sales_gross_profit, '明细毛利');
    const unitCost = cents(item.sales_settlement_cost, '原结算成本');
    const subtotal = cents(item.subtotal, '销售小计');
    profit += savedProfit; cost += unitCost * quantity; itemSales += subtotal;
    return {
      itemId: item.item_id, productId: item.product_id || '', productName: item.product_name || '',
      pnCode: item.pn_code || '', snCode: item.sn_code || '', quantity,
      unitPricing: amount(unitCost), pricingAmount: amount(unitCost * quantity),
      salesSubtotal: amount(subtotal), savedGrossProfit: amount(savedProfit),
      source: SOURCE, historicalImportConfirmed: true,
      ...(scope === '2026-01-08' ? { historicalImportBatch: scope,
        costEvidence: 'original_settlement_field_only', procurementCostVerified: false } : {}),
      // Settlement cost is not proof of procurement price, VAT or external fees.
      externalAdjustmentEligible: false
    };
  });
  const sales = cents(order.total_amount, '订单销售额');
  if (itemSales !== sales) throw new Error('历史导入订单销售额与明细不一致，暂停本单');
  const difference = profit - (sales - cost);
  return {
    formula_version: VERSION, snapshot_status: 'final',
    received_amount: amount(cents(order.actual_payment, '原实收')),
    receivable_amount: amount(sales), settlement_cost_amount: amount(cost),
    product_pricing_amount: amount(cost), gross_profit_amount: amount(profit),
    // Legacy NOT NULL numeric columns are storage placeholders. Public history
    // responses mark their components unknown, never claim actual zero taxes.
    payment_fee_amount: 0, vat_taxable_amount: 0, vat_amount: 0, freight_cost_amount: 0,
    invoice_amount: amount(cents(order.invoice_amount, '原开票金额')),
    supplement_amount: amount(difference), payment_fee_details: [],
    settlement_cost_details: lines, product_pricing_details: lines,
    supplement_details: [{
      source: 'historical_import_net_difference', itemName: '历史原始净差额',
      amount: amount(Math.abs(difference)), amountType: difference < 0 ? 'decrease' : 'increase',
      content: '原始毛利与销售额减原结算成本的净差额；非新增补录，不推定手续费、税费或运费分类',
      historicalImportConfirmed: true, batch
    }],
    calculated_by: 'confirmed_import_repair', calculated_at: now, update_time: now
  };
}

function response(snapshotInput, orderInput = null) {
  const row = plain(snapshotInput), order = plain(orderInput);
  const lines = typeof row.product_pricing_details === 'string'
    ? JSON.parse(row.product_pricing_details) : (row.product_pricing_details || []);
  return {
    grossProfitId: row.gross_profit_id, orderId: row.order_id, orderNo: row.order_no, storeId: row.store_id,
    formulaVersion: VERSION, grossProfitSource: SOURCE, historicalImportConfirmed: true,
    recalculationAllowed: false, receivableAmount: Number(row.receivable_amount),
    productPricingAmount: Number(row.product_pricing_amount), grossProfitAmount: Number(row.gross_profit_amount),
    historicalNetDifference: Number(row.supplement_amount), historicalComponentsKnown: false,
    historicalSettlementCostAmount: Number(row.product_pricing_amount), historicalProcurementCostKnown: false,
    paymentFeeAmount: null, vatTaxableAmount: null, vatRate: null, vatAmount: null,
    productVatAmount: null, mallCouponInvoiceAmount: null, mallCouponVatAmount: null,
    freightCostAmount: null, supplementAmount: null, grossProfitBeforeExternalAdjustment: null,
    externalAdjustmentEligible: false, externalAdjustmentAmount: null, externalAdjustmentFee: null,
    invoiceAmount: Number(row.invoice_amount), pricingComplete: true, pricingStatus: 'complete',
    pricingMessage: '使用已确认的历史导入明细毛利', missingCostItems: [],
    productPricingDetails: lines, paymentDetails: [], supplementDetails: [], freightCostDetails: [],
    snapshotStatus: 'final', calculatedBy: row.calculated_by, calculatedAt: row.calculated_at,
    ...(order ? { orderTotalAmount: Number(order.total_amount), discountAmount: Number(order.discount_amount),
      nationalSubsidy: Number(order.national_subsidy), educationSubsidy: Number(order.education_subsidy) } : {}),
    formula: '历史导入各明细已确认毛利之和；不按当前商品价格、税率或新公式重算'
  };
}

function assertMutable(snapshot) {
  if (isProtected(snapshot)) throw Object.assign(new Error(MESSAGE), { status: 409, code: 'HISTORICAL_IMPORT_PROFIT_LOCKED' });
}

module.exports = { VERSION, SOURCE, MESSAGE, isProtected, cents, allowedImport, buildSnapshot, response, assertMutable };
