const { Op, QueryTypes } = require('sequelize');
const M = require('../../models');
const { recordBusinessAction } = require('../../utils/businessActionLog');

const quantityFields = ['normal_qty', 'regular_qty', 'subsidy_qty', 'second_qty', 'display_qty',
  'demo_qty', 'unsellable_qty', 'pending_qty', 'rental_demo_qty'];
const currentSnStatuses = ['in_stock', 'reserved', 'occupied', 'transferring'];
const pendingDocuments = [
  ['销售订单', 'T_ORDER_ITEM', 'T_ORDER', 'ORDER_ID', "h.IS_DELETED = 0 AND h.ORDER_STATUS NOT IN ('已归档','completed','archived','returned','已退单','voided','已作废','cancelled','canceled')"],
  ['销售退货', 'T_SALES_RETURN_REQUEST_ITEM', 'T_SALES_RETURN_REQUEST', 'RETURN_ID', "h.STATUS NOT IN ('completed','rejected','cancelled','canceled','voided')"],
  ['调拨', 'T_TRANSFER_ITEM', 'T_TRANSFER', 'TRANSFER_ID', "h.STATUS NOT IN ('completed','returned','rejected','revoked','cancelled','canceled','voided')"],
  ['入库', 'T_INBOUND_ITEM', 'T_INBOUND', 'INBOUND_ID', "h.STATUS NOT IN ('completed','returned','rejected','cancelled','canceled','voided')"],
  ['出库', 'T_OUTBOUND_ITEM', 'T_OUTBOUND', 'OUTBOUND_ID', "h.STATUS NOT IN ('completed','returned','rejected','cancelled','canceled','voided')"],
  ['采购申请', 'T_PURCHASE_REQUEST_ITEM', 'T_PURCHASE_REQUEST', 'REQUEST_ID', "h.STATUS NOT IN ('approved','completed','deleted','rejected','replaced','revoked','cancelled','canceled','voided')"],
  ['退库', 'T_RETURN_STOCK_ITEM', 'T_RETURN_STOCK', 'RETURN_ID', "h.STATUS NOT IN ('completed','rejected','revoked','cancelled','canceled','voided')"],
  ['库存拆装', 'T_INVENTORY_CONVERSION_ITEM', 'T_INVENTORY_CONVERSION', 'CONVERSION_ID', "h.STATUS NOT IN ('completed','reversed','rejected','revoked','cancelled','canceled','voided')"],
  ['库存批量维护', 'T_INVENTORY_BATCH_APPLICATION_ITEM', 'T_INVENTORY_BATCH_APPLICATION', 'APPLICATION_ID', "h.STATUS NOT IN ('executed','partially_executed','rejected','revoked','cancelled','canceled','voided')"]
];

function reject(status, message, product) {
  throw Object.assign(new Error(message), { status, productCode: product?.product_code, productName: product?.name });
}

async function assertNoPendingDocuments(product, transaction) {
  const conditions = pendingDocuments.map(([label, item, header, key, pending]) =>
    `SELECT '${label}' AS documentType WHERE EXISTS (
      SELECT 1 FROM ${item} i JOIN ${header} h ON h.${key}=i.${key}
      WHERE i.PRODUCT_ID=:productId AND (${pending})
    )`);
  const rows = await M.sequelize.query(conditions.join(' UNION ALL '), {
    replacements: { productId: product.product_id }, type: QueryTypes.SELECT, transaction
  });
  if (rows.length) reject(409, `商品关联未完成单据（${rows.map(row => row.documentType).join('、')}），处理后才能删除`, product);
}

async function deleteProductAndStock(productId, user) {
  return M.sequelize.transaction(async transaction => {
    const locked = { transaction, lock: transaction.LOCK.UPDATE };
    const product = await M.Product.findOne({ where: { product_id: productId, is_deleted: 0 }, ...locked });
    if (!product) reject(404, '商品不存在');
    const where = { product_id: productId };
    const stock = await M.Inventory.findAll({ where, ...locked, raw: true });
    const currentSns = await M.ProductSn.findAll({
      where: { ...where, is_deleted: 0, status: { [Op.in]: currentSnStatuses } }, ...locked, raw: true
    });
    if (stock.some(row => Number(row.pending_qty) !== 0) || currentSns.some(sn => sn.status !== 'in_stock')) {
      reject(409, '存在预占、占用、在途或待处理库存，请处理后再删除', product);
    }
    await assertNoPendingDocuments(product, transaction);
    const balances = stock.filter(row => quantityFields.some(field => Number(row[field] || 0) !== 0));
    if (balances.length || currentSns.length) {
      if (Number(product.status) !== 0) reject(409, '商品还有库存，请先暂停商品再删除', product);
      const allowed = (user?.accessibleStoreIds || []).map(String);
      if (!allowed.includes('*') && [...balances, ...currentSns].some(row => !allowed.includes(String(row.store_id)))) {
        reject(403, '商品存在超出当前账号权限的门店库存', product);
      }
      const clear = Object.fromEntries(quantityFields.map(field => [field, 0]));
      if (balances.length) await M.Inventory.update(clear, {
        where: { ...where, inventory_id: { [Op.in]: balances.map(row => row.inventory_id) } }, transaction
      });
      if (currentSns.length) await M.ProductSn.update({ status: 'out_stock', update_time: new Date() }, {
        where: { ...where, sn_id: { [Op.in]: currentSns.map(sn => sn.sn_id) }, status: 'in_stock' }, transaction
      });
      for (const row of balances) {
        const { inventory_id, store_id, location_id } = row;
        await recordBusinessAction({ businessType: 'product', businessId: productId, businessNo: product.product_code,
          action: 'clear_inventory_on_delete', user, transaction,
          detail: { inventory_id, store_id, location_id, before: Object.fromEntries(quantityFields.map(field => [field, row[field]])) } });
      }
      for (let offset = 0; offset < currentSns.length; offset += 100) {
        const sns = currentSns.slice(offset, offset + 100).map(({ sn_id, sn_code, store_id, location_id, inventory_type }) =>
          ({ sn_id, sn_code, store_id, location_id, inventory_type }));
        await recordBusinessAction({ businessType: 'product', businessId: productId, businessNo: product.product_code,
          action: 'clear_sn_on_delete', fromStatus: 'in_stock', toStatus: 'out_stock', user, transaction, detail: { sns } });
      }
    }
    await product.update({ is_deleted: 1 }, { transaction });
    await M.ProductPrice.update({ status: 0 }, { where, transaction });
    await M.ProductBarcode.update({ status: 0 }, { where, transaction });
    await M.ProductPn.update({ status: 0, is_deleted: 1 }, { where, transaction });
    return { productId, productCode: product.product_code, productName: product.name,
      clearedInventoryRows: balances.length, clearedSns: currentSns.length };
  });
}

module.exports = { deleteProductAndStock };
