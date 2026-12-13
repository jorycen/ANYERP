const { Op } = require('sequelize');

// 商品目录按商品编码过滤，销售明细按当时保存的 PN 判定。
const PRODUCT_CODE = 'SP00953';
const PN = 'ANY-FW-JCWX';
const purchaseError = '检测维修为零成本服务，不能采购或采购入库';

function isInspectionRepair(product, pn) {
  return String(product?.product_code || '').trim().toUpperCase() === PRODUCT_CODE
    || String(pn || '').replace(/\s+/g, '').toUpperCase() === PN;
}

function assertPurchasableService(product, pn) {
  if (isInspectionRepair(product, pn)) throw Object.assign(new Error(purchaseError), { status: 400 });
}

function purchaseFilter() {
  return { purchase_allowed: 1, product_code: { [Op.ne]: PRODUCT_CODE } };
}

module.exports = { PN, PRODUCT_CODE, isInspectionRepair, assertPurchasableService, purchaseFilter };
