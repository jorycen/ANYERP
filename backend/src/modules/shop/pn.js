const { Op, fn, col, where } = require('sequelize');
const { Product, ProductPn } = require('../../models');
const { normalizePnCode, isUsablePnCode } = require('../../utils/productPn');
const { fail } = require('../customerOps/security');
const active = { status: 1, is_deleted: 0 };
const key = normalizePnCode;

async function lookup(inputs, transaction) {
  const keys = [...new Set(inputs.filter(isUsablePnCode).map(key))];
  if (!keys.length) return new Map();
  const opts = transaction ? { transaction, lock: transaction.LOCK.UPDATE } : {};
  const rows = await ProductPn.findAll({
    attributes: ['pn_id', 'pn_code', 'product_id'],
    where: {
      ...active,
      [Op.and]: where(fn('lower', fn('replace', col('pn_code'), ' ', '')), { [Op.in]: keys }),
    },
    transaction,
  });
  if (transaction && rows.length) {
    const locked = await ProductPn.findAll({
      attributes: ['pn_id', 'pn_code', 'product_id'],
      where: { ...active, pn_id: rows.map((r) => r.pn_id) },
      ...opts,
    });
    const current = new Map(locked.map((r) => [r.pn_id, r]));
    if (
      rows.some(
        (r) =>
          current.get(r.pn_id)?.product_id !== r.product_id || current.get(r.pn_id)?.pn_code !== r.pn_code,
      )
    )
      fail(409, 'ERP 商品 PN 已变更，请重新校验');
  }
  const products = await Product.findAll({
    attributes: ['product_id', 'product_code', 'name', 'config'],
    where: { ...active, product_id: rows.map((r) => r.product_id) },
    ...opts,
  });
  const byId = new Map(products.map((p) => [p.product_id, p]));
  const result = new Map();
  for (const r of rows) {
    const p = byId.get(r.product_id),
      k = key(r.pn_code);
    if (result.has(k) || !p) result.set(k, null);
    else
      result.set(k, {
        pn: r.pn_code,
        product: p.product_id,
        code: p.product_code,
        name: p.name,
        model: p.config || '',
      });
  }
  return result;
}
function resolve(map, pn) {
  const item = map.get(key(pn));
  if (!item) fail(400, 'PN 不存在、无效或关联不唯一：' + String(pn || '未填写').slice(0, 64));
  return item;
}
module.exports = { lookup, resolve, key };
