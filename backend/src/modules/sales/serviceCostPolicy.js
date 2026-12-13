const { PN: inspectionRepairPn } = require('../../utils/inspectionRepair');
const ZERO_COST_SERVICE_PNS = new Set([
  'ANY-CL', 'ANY-FW-XTCZ', 'ANY-FW-JCQJ(BMQH)', 'ANY-FW-SCBY(QHHGZ)', inspectionRepairPn
]);

function isCareCategory(product = {}, categoryById = new Map()) {
  let node = categoryById.get(String(product.category_id || ''));
  if (!node) {
    const [root, branch] = String(product.categoryPath || product.category_path_legacy || '')
      .split(/[\\/]/).map(part => part.trim().toLowerCase());
    return root === '售后' && branch === 'care服务';
  }
  const visited = new Set();
  while (node && !visited.has(node.category_id)) {
    visited.add(node.category_id);
    const parent = categoryById.get(String(node.parent_id || ''));
    if (String(node.name || '').trim().toLowerCase() === 'care服务'
      && String(parent?.name || '').trim() === '售后') return true;
    node = parent;
  }
  return false;
}

function salesCostPolicy(pn, product, categoryById) {
  const code = String(pn || '').trim().toUpperCase();
  if (code === 'ANY-FW-JSWX') return 'actual_purchase';
  if (ZERO_COST_SERVICE_PNS.has(code)) return 'confirmed_zero';
  if (isCareCategory(product, categoryById)) return 'care_zero_purchase';
  return null;
}

function hasZeroPurchaseCost(line) {
  return ['confirmed_zero', 'care_zero_purchase'].includes(line.salesCostPolicy);
}

function applySalesCostPolicy(line, purchaseCost = null) {
  if (hasZeroPurchaseCost(line)) {
    const companyPriced = line.salesCostPolicy === 'care_zero_purchase' && line.careSalesPrice != null;
    const unitPricing = companyPriced ? line.careSalesPrice : 0;
    return { ...line, purchasePrice: 0, purchasePriceKnown: true, unitPricing,
      pricingAmount: Math.round((unitPricing * Number(line.quantity) + Number.EPSILON) * 100) / 100,
      isCompanyPriced: companyPriced, isSpecialPrice: false,
      costModeSnapshot: companyPriced ? 'COMPANY_PRICE' : 'PURCHASE_PRICE',
      grossProfitUpliftAmount: 0, externalAdjustmentEligible: false, externalAdjustmentExempt: true,
      source: companyPriced ? 'product_standard_price' : 'confirmed_zero_service_policy' };
  }
  if (line.salesCostPolicy === 'actual_purchase') {
    const cost = purchaseCost ?? (line.purchasePriceKnown ? line.purchasePrice : null);
    return { ...line, purchasePrice: cost, purchasePriceKnown: cost !== null, unitPricing: cost,
      pricingAmount: cost === null ? null : Math.round((cost * Number(line.quantity) + Number.EPSILON) * 100) / 100,
      isCompanyPriced: false, isSpecialPrice: false, costModeSnapshot: 'PURCHASE_PRICE',
      source: cost === null ? 'missing_product_price' : 'purchase_price' };
  }
  return line;
}

module.exports = { isCareCategory, salesCostPolicy, hasZeroPurchaseCost, applySalesCostPolicy };
