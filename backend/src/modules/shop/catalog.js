const { Goods, Sku, Op, Config, config } = require('./models');
const { Product, Store } = require('../../models');
const { fail } = require('../customerOps/security');
const V = require('../customerOps/service');
const { cents } = require('../customerOps/math');
const { getSignedCloudFileUrl, validateCloudFileId } = require('../../utils/cloudStorage');
const active = { status: 1, is_deleted: 0 };
function check(ok, msg = '请检查输入内容') {
  if (!ok) fail(400, msg);
}
function text(x, max = 64, optional = false) {
  check(
    typeof x === 'string' && x.trim().length <= max && (optional || x.trim()),
    '请填写有效内容，最多' + max + '字',
  );
  return x.trim();
}
function int(x, min = 0, max = 1000000) {
  check(Number.isSafeInteger(x) && x >= min && x <= max, '请输入 ' + min + ' 至 ' + max + ' 的整数');
  return x;
}
function image(x) {
  if (!x) return '';
  check(typeof x === 'string' && x.startsWith('cloud://'), '请上传图片');
  validateCloudFileId(x);
  return x;
}
async function url(x) {
  return x ? (await getSignedCloudFileUrl(x)).url : '';
}
function price(x) {
  check(/^\d{1,7}(\.\d{1,2})?$/.test(String(x)), '请输入正确的价格');
  return Number(cents(x));
}
const money = (n) => (Number(n) / 100).toFixed(2);
const list = (x, max = 60) => {
  check(Array.isArray(x) && x.length <= max, '列表过长或缺失');
  return x;
};
const names = (x) => [...new Set(list(x).map((v) => text(v)))];
async function saveConfig(b, t) {
  const row = await Config.findByPk('main', V.lock(t));
  check(b.version === row.version, '设置已更新，请刷新');
  const stores = names(b.stores);
  check(
    (await Store.count({ where: { store_id: stores, ...active }, transaction: t })) === stores.length,
    '请检查自提门店',
  );
  const categories = names(b.categories),
    tags = names(b.tags);
  for (const item of await Goods.findAll({ transaction: t })) {
    check(
      categories.includes(item.category) && item.info.tags.every((v) => tags.includes(v)),
      '请先移除商品正在使用的分类或标签',
    );
  }
  await row.update(
    {
      version: row.version + 1,
      data: {
        categories,
        tags,
        stores,
        qr: image(b.qr),
        banners: list(b.banners, 8).map(image),
        notice: text(b.notice, 500, true),
        minutes: int(b.minutes, 1, 43200),
        days: int(b.days, 1, 3650),
        rate: int(b.rate, 0, 1000),
        cap: int(b.cap, 0, 1000000000),
      },
    },
    { transaction: t },
  );
  return { saved: true };
}
async function save(b, t) {
  const cfg = await config(t, true);
  const tags = names(b.tags);
  check(
    cfg.categories.includes(b.category) && tags.every((v) => cfg.tags.includes(v)),
    '请选择有效分类和标签',
  );
  const fields = {
    title: text(b.title, 180),
    category: b.category,
    online: b.online === true,
    rank: int(b.rank),
    featured: b.featured === true,
    info: {
      tags,
      ask: b.ask === true,
      images: list(b.images, 9).map(image),
      detail: list(b.detail, 20).map(image),
      intro: text(b.intro, 250, true),
      description: text(b.description, 8000, true),
    },
  };
  check(!fields.online || fields.info.images[0], '请先上传主图');
  const item = b.id
    ? await Goods.findByPk(b.id, V.lock(t))
    : await Goods.create({ ...fields, version: 0 }, { transaction: t });
  check(item && item.version === (b.version || 0), '商品已变更，请刷新');
  const old = await Sku.findAll({ where: { goods: item.id }, ...V.lock(t) });
  const rows = list(b.skus, 100);
  check(rows.length && new Set(rows.map((s) => s.product)).size === rows.length, '请选择不重复的 ERP 商品');
  check(
    (await Product.count({
      where: { product_id: rows.map((s) => text(s.product)), ...active },
      transaction: t,
    })) === rows.length,
    'ERP 商品已失效',
  );
  for (const s of old)
    if (!rows.some((v) => v.id === s.id)) {
      check(!s.held, '有预占库存的规格不能删除');
      await s.destroy({ transaction: t });
    }
  for (const s of rows) {
    const prev = old.find((v) => v.id === s.id);
    check(!s.id || (prev && prev.product === s.product), '原规格不能更换 ERP 商品');
    const stock = int(s.stock),
      value = price(s.price || 0),
      original = price(s.original || 0);
    check(stock >= (prev?.held || 0), '库存不得低于预占数量');
    check(fields.info.ask || value > 0, '公开售价须大于零');
    check(!original || original >= value, '划线价不得低于售价');
    const data = {
      goods: item.id,
      product: s.product,
      label: text(s.label, 180),
      stock,
      price: value,
      original,
    };
    if (prev) await prev.update(data, { transaction: t });
    else {
      check(
        !(await Sku.findOne({ where: { product: s.product }, transaction: t })),
        'ERP 商品已关联其他规格',
      );
      await Sku.create(data, { transaction: t });
    }
  }
  await item.update({ ...fields, version: item.version + 1 }, { transaction: t });
  return { id: item.id };
}
function spec(s, ask = false) {
  return {
    id: s.id,
    label: s.label,
    price: ask ? null : money(s.price),
    original: !ask && s.original ? money(s.original) : null,
    available: s.stock - s.held,
    buyable: !ask && s.stock > s.held,
  };
}
async function present(g, skus, admin, detail) {
  const { images, detail: pics, ...info } = g.info;
  const rows = skus.filter((s) => s.goods === g.id);
  const first = rows.find((s) => s.stock > s.held) || rows[0];
  const result = {
    id: g.id,
    title: g.title,
    category: g.category,
    featured: g.featured,
    rank: g.rank,
    ...info,
    cover: await url(images[0]),
    price: info.ask ? '咨询价格' : first ? '¥' + money(first.price) : '暂无报价',
    available: rows.some((s) => s.stock > s.held),
  };
  if (detail || admin) {
    result.images = admin ? images : await Promise.all(images.map(url));
    result.detail = admin ? pics : await Promise.all(pics.map(url));
    result.skus = rows.map((s) =>
      admin ? { ...spec(s), product: s.product, stock: s.stock, held: s.held } : spec(s, info.ask),
    );
  }
  if (admin) {
    const files = [...images, ...pics];
    const previews = Object.fromEntries(await Promise.all(files.map(async (f) => [f, await url(f)])));
    Object.assign(result, { version: g.version, online: g.online, previews });
  }
  return result;
}
function page(q) {
  return { limit: 20, offset: (int(Number(q.page || 1), 1, 100000) - 1) * 20 };
}
async function catalog(q, admin = false) {
  const where = admin ? {} : { online: true };
  if (q.id) where.id = text(q.id);
  if (q.q) where.title = { [Op.like]: '%' + text(q.q) + '%' };
  if (q.category) where.category = text(q.category);
  const { rows, count } = await Goods.findAndCountAll({
    where,
    ...page(q),
    order: [
      ['featured', 'DESC'],
      ['rank', 'ASC'],
      ['id', 'DESC'],
    ],
  });
  const skus = await Sku.findAll({
    where: { goods: rows.map((g) => g.id) },
    order: [
      ['price', 'ASC'],
      ['id', 'ASC'],
    ],
  });
  const data = await Promise.all(rows.map((g) => present(g, skus, admin, !!q.id)));
  if (admin) {
    const products = await Product.findAll({
      where: { product_id: skus.map((s) => s.product) },
      attributes: ['product_id', 'product_code'],
    });
    const codes = new Map(products.map((p) => [p.product_id, p.product_code]));
    for (const g of data) for (const s of g.skus) s.code = codes.get(s.product);
  }
  return { list: data, total: count };
}
module.exports = { check, text, int, money, list, active, image, url, saveConfig, save, spec, page, catalog };
