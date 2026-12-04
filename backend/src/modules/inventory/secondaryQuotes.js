const { createHash, randomUUID } = require('node:crypto');
const { Op, QueryTypes } = require('sequelize');
const { sequelize, Product, ProductPn } = require('../../models');
const { canAccessDistributor, normalizeRoles } = require('../../utils/distributorScope');
const { parseQuoteText, PLAIN_UNTAXED } = require('./secondaryQuoteParser');
const supplierInventory = require('./supplierInventory');

const id = () => randomUUID().replace(/-/g, '');
const key = value => createHash('sha256').update(value).digest('hex');
const compact = value => String(value || '').normalize('NFKC').toUpperCase().replace(/(\d)([GT])B\b/g, '$1$2').replace(/[^\p{L}\p{N}]/gu, '');
let ready;

async function scope(ctx) {
  const user = ctx.state.user || {};
  const distributor = String(user.distributorId || user.distributor_id || '');
  if (!distributor || !normalizeRoles(user).includes('admin') || !canAccessDistributor(user, distributor)) {
    ctx.throw(403, '仅经销商账号可以使用商品比价');
  }
  ready ||= sequelize.query(`CREATE TABLE IF NOT EXISTS T_SECONDARY_QUOTE_VENDOR (
    id CHAR(32) PRIMARY KEY, distributor_id VARCHAR(32) NOT NULL, name VARCHAR(80) NOT NULL,
    convention VARCHAR(32) NOT NULL, UNIQUE KEY (distributor_id, name)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`).then(() => sequelize.query(`CREATE TABLE IF NOT EXISTS T_SECONDARY_QUOTE_LINE (
    id CHAR(32) PRIMARY KEY, distributor_id VARCHAR(32) NOT NULL, vendor_id CHAR(32) NOT NULL,
    batch_id CHAR(64) NOT NULL, line_no INT NOT NULL, configuration TEXT NOT NULL, match_key CHAR(64) NOT NULL,
    raw TEXT NOT NULL, remarks TEXT NULL, issue VARCHAR(100) NULL, taxed DECIMAL(14,2) NULL,
    untaxed DECIMAL(14,2) NULL, pn_id VARCHAR(32) NULL, uploaded_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    UNIQUE KEY (distributor_id, vendor_id, batch_id, line_no),
    KEY (distributor_id, vendor_id, match_key), KEY (distributor_id, pn_id, uploaded_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`)).catch(error => { ready = null; throw error; });
  await ready;
  return distributor;
}

const select = (sql, replacements, transaction) => sequelize.query(sql, { replacements, transaction, type: QueryTypes.SELECT });
const write = (sql, replacements, transaction) => sequelize.query(sql, { replacements, transaction });
const success = (ctx, data) => { ctx.body = { code: 0, data }; };

async function vendors(ctx) {
  const distributor = await scope(ctx);
  success(ctx, await select('SELECT id, name, convention FROM T_SECONDARY_QUOTE_VENDOR WHERE distributor_id = ? ORDER BY name', [distributor]));
}

async function createVendor(ctx) {
  const distributor = await scope(ctx);
  const { name, plainUntaxed } = ctx.request.body || {};
  const label = String(name || '').trim();
  if (!label || label.length > 80) ctx.throw(400, '请输入 1 到 80 字的二批商名称');
  await write('INSERT INTO T_SECONDARY_QUOTE_VENDOR VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE name = name',
    [id(), distributor, label, plainUntaxed === true ? PLAIN_UNTAXED : 'explicit']);
  await vendors(ctx);
}

async function save(ctx) {
  const distributor = await scope(ctx);
  const { vendorId, text, requestId } = ctx.request.body || {};
  if (typeof text !== 'string' || !text.trim() || text.length > 20000 || !/^[\w-]{10,80}$/.test(requestId || '')) {
    ctx.throw(400, '请输入不超过 20000 字的报价');
  }
  const [vendor] = await select('SELECT id, convention FROM T_SECONDARY_QUOTE_VENDOR WHERE distributor_id = ? AND id = ?', [distributor, String(vendorId || '')]);
  if (!vendor) ctx.throw(404, '二批商不存在');
  const batch = key(requestId);
  const lines = parseQuoteText(text, vendor.convention);
  if (!lines.length || lines.length > 500) ctx.throw(400, '每批请输入 1 到 500 行报价');
  const rows = await sequelize.transaction(async transaction => {
    await select('SELECT id FROM T_SECONDARY_QUOTE_VENDOR WHERE id = ? AND distributor_id = ? FOR UPDATE', [vendor.id, distributor], transaction);
    const existing = await select('SELECT id, pn_id FROM T_SECONDARY_QUOTE_LINE WHERE distributor_id = ? AND vendor_id = ? AND batch_id = ?',
      [distributor, vendor.id, batch], transaction);
    if (existing.length) return existing;
    const [{ uploadedAt }] = await select('SELECT DATE_FORMAT(NOW(6), \'%Y-%m-%d %H:%i:%s.%f\') AS uploadedAt', [], transaction);
    const inserted = [];
    for (const [index, row] of lines.entries()) {
      const match = key(JSON.stringify([compact(row.configuration), compact(row.remarks)]));
      const previous = row.issue ? [] : await select(`SELECT DISTINCT q.pn_id FROM T_SECONDARY_QUOTE_LINE q
        JOIN T_PRODUCT_PN pn ON pn.pn_id = q.pn_id AND pn.status = 1 AND pn.is_deleted = 0
        JOIN T_PRODUCT p ON p.product_id = pn.product_id AND p.status = 1 AND p.is_deleted = 0
        WHERE q.distributor_id = ? AND q.vendor_id = ? AND q.match_key = ?`, [distributor, vendor.id, match], transaction);
      const pn = previous.length === 1 ? previous[0].pn_id : null;
      const lineId = id();
      await write(`INSERT INTO T_SECONDARY_QUOTE_LINE
        (id, distributor_id, vendor_id, batch_id, line_no, configuration, match_key, raw, remarks, issue, taxed, untaxed, pn_id, uploaded_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [lineId, distributor, vendor.id, batch, index, row.configuration, match, row.raw, row.remarks || null, row.issue, row.taxed, row.untaxed, pn, uploadedAt], transaction);
      inserted.push({ id: lineId, pn_id: pn });
    }
    return inserted;
  });
  const matched = rows.filter(row => row.pn_id).length;
  success(ctx, { matched, pending: rows.length - matched });
}

async function pending(ctx) {
  const distributor = await scope(ctx);
  success(ctx, await select(`SELECT q.id, q.raw, q.configuration, q.issue, q.taxed, q.untaxed, v.name AS vendor
    FROM T_SECONDARY_QUOTE_LINE q JOIN T_SECONDARY_QUOTE_VENDOR v ON v.id = q.vendor_id
    WHERE q.distributor_id = ? AND q.pn_id IS NULL ORDER BY q.uploaded_at DESC, q.line_no LIMIT 100`, [distributor]));
}

async function candidates(ctx) {
  await scope(ctx);
  const term = String(ctx.query.keyword || '').trim().slice(0, 80);
  if (!term) return success(ctx, []);
  const like = { [Op.like]: `%${term.replace(/[\\%_]/g, '\\$&')}%` };
  const products = await Product.findAll({ where: { status: 1, is_deleted: 0,
    [Op.or]: [{ name: like }, { model: like }, { config: like }] }, attributes: ['product_id'], raw: true, limit: 80 });
  const candidates = await select(`SELECT pn.pn_id, pn.pn_code, p.name, p.config, p.model,
    p.processor, p.memory, p.storage, p.gpu, p.color FROM T_PRODUCT_PN pn
    JOIN T_PRODUCT p ON p.product_id = pn.product_id AND p.status = 1 AND p.is_deleted = 0
    WHERE pn.status = 1 AND pn.is_deleted = 0 AND (pn.pn_code LIKE ? OR pn.product_id IN (?))
    ORDER BY p.name, pn.pn_code LIMIT 100`, [like[Op.like], products.map(p => p.product_id).concat('')]);
  const configuration = compact(String(ctx.query.configuration || '').slice(0, 512));
  const score = row => [row.model, row.processor, row.memory, row.storage, row.gpu, row.color]
    .filter(value => compact(value) && configuration.includes(compact(value))).length;
  candidates.sort((a, b) => score(b) - score(a));
  success(ctx, candidates.slice(0, 50));
}

async function confirm(ctx) {
  const distributor = await scope(ctx);
  const { pnId, taxed, untaxed } = ctx.request.body || {};
  const pn = await ProductPn.findOne({ where: { pn_id: String(pnId || ''), is_deleted: 0, status: 1 }, raw: true });
  if (!pn || !await Product.findOne({ where: { product_id: pn.product_id, is_deleted: 0, status: 1 }, raw: true })) ctx.throw(400, '请选择有效商品 PN');
  const price = value => {
    if (value == null || value === '') return null;
    if (!/^\d{1,10}(\.\d{1,2})?$/.test(String(value)) || Number(value) <= 0) ctx.throw(400, '请输入有效报价金额');
    return String(value);
  };
  const [line] = await select('SELECT vendor_id FROM T_SECONDARY_QUOTE_LINE WHERE id = ? AND distributor_id = ?', [ctx.params.id, distributor]);
  if (!line) ctx.throw(404, '报价不存在');
  await sequelize.transaction(async transaction => {
    await select('SELECT id FROM T_SECONDARY_QUOTE_VENDOR WHERE id = ? AND distributor_id = ? FOR UPDATE', [line.vendor_id, distributor], transaction);
    const [row] = await select('SELECT * FROM T_SECONDARY_QUOTE_LINE WHERE id = ? AND distributor_id = ? FOR UPDATE', [ctx.params.id, distributor], transaction);
    if (!row) ctx.throw(404, '报价不存在');
    if (row.pn_id && row.pn_id !== pn.pn_id) ctx.throw(409, '报价已被确认，请刷新后重试');
    const nextTaxed = taxed === undefined ? row.taxed : price(taxed);
    const nextUntaxed = untaxed === undefined ? row.untaxed : price(untaxed);
    if (nextTaxed == null && nextUntaxed == null) ctx.throw(400, '请至少确认一个价格及其票税口径');
    await write('UPDATE T_SECONDARY_QUOTE_LINE SET pn_id = ?, taxed = ?, untaxed = ?, issue = NULL WHERE id = ? AND distributor_id = ?',
      [pn.pn_id, nextTaxed, nextUntaxed, row.id, distributor], transaction);
    const previous = await select(`SELECT id FROM T_SECONDARY_QUOTE_LINE WHERE distributor_id = ? AND vendor_id = ?
      AND match_key = ? AND pn_id IS NOT NULL AND pn_id <> ? LIMIT 1`, [distributor, row.vendor_id, row.match_key, pn.pn_id], transaction);
    if (!previous.length) {
      await write(`UPDATE T_SECONDARY_QUOTE_LINE SET pn_id = ? WHERE distributor_id = ? AND vendor_id = ?
        AND match_key = ? AND pn_id IS NULL AND issue IS NULL`, [pn.pn_id, distributor, row.vendor_id, row.match_key], transaction);
    }
  });
  success(ctx, {});
}

module.exports = { scope, vendors, createVendor, save, pending, candidates, confirm, select, success, supplierInventory };
