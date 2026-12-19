const T = require('./categories');
const P = require('./pn');
const { id, Goods, Sku, Op, Config, config } = require('./models');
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
async function saveConfig(b, t, canEditRules = true) {
  const row = await Config.findByPk('main', V.lock(t));
  check(b.version === row.version, '设置已更新，请刷新');
  if (!canEditRules) b = { ...b, days: row.data.days, rate: row.data.rate, cap: row.data.cap };
  const stores = names(b.stores);
  check(
    (await Store.count({ where: { store_id: stores, ...active }, transaction: t })) === stores.length,
    '请检查自提门店',
  );
  const tags = names(b.tags);
  const tree = await T.update(row.data, b, tags, t);
  const categories = tree.map((r) => r.name);
  await row.update(
    {
      version: row.version + 1,
      data: {
        categories,
        tree,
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
function productCode(raw) {
  const code = text(raw, 64).toUpperCase();
  check(/^[A-Z0-9_-]+$/.test(code), '主商品编码只支持字母、数字、短横线和下划线');
  return code;
}
async function save(b, t, preview = false, cache = null) {
  const cfg = cache?.cfg || (await config(t, true));
  const tags = names(b.tags);
  const lock = t ? V.lock(t) : {};
  const item = b.id ? (cache ? cache.items.get(b.id) : await Goods.findByPk(b.id, lock)) : null;
  check(!b.id || (item && item.version === b.version), '商品已变更，请刷新');
  const code = item?.code || productCode(b.code || 'SP' + id().slice(0, 14));
  if (!item)
    check(
      !(cache ? cache.codes.has(code) : await Goods.findOne({ where: { code }, ...lock })),
      '主商品编码已存在：' + code,
    );
  const child = b.child === undefined ? item?.child || null : b.child || null;
  check(
    T.allows(cfg, b.category, child, !!b.online) && tags.every((v) => cfg.tags.includes(v)),
    '请选择有效且启用的分类和标签',
  );
  const slot = (x) => (preview && typeof x === 'string' && x.startsWith('local:') ? x : image(x));
  const fields = {
    code,
    child,
    title: text(b.title, 180),
    category: b.category,
    online: b.online === true,
    rank: int(b.rank),
    featured: b.featured === true,
    info: {
      tags,
      ask: b.ask === true,
      images: list(b.images, 9).map(slot),
      detail: list(b.detail, 20).map(slot),
      intro: text(b.intro, 250, true),
      description: text(b.description, 8000, true),
    },
  };
  check(!fields.online || fields.info.images[0], '请先上传主图');
  const old = !item
    ? []
    : cache
      ? cache.byGoods.get(item.id) || []
      : await Sku.findAll({ where: { goods: item.id }, ...lock });
  const rows = list(b.skus, 100);
  check(rows.length, '请至少添加一种配置');
  const pns =
    cache?.pns ||
    (await P.lookup(
      rows.map((s) => s.pn || old.find((v) => v.id === s.id)?.pn),
      t,
    ));
  const updated = [],
    used = new Set();
  for (const s of rows) {
    const prev = old.find((v) => v.id === s.id);
    check(!s.id || prev, '原配置不存在');
    const pn = s.pn || prev?.pn;
    const match = pn ? P.resolve(pns, pn) : null;
    check(match || (prev && !prev.pn), '新配置必须通过 PN 关联 ERP 商品');
    const product = match?.product || prev.product;
    check(
      (!s.product || s.product === product) && (!prev || prev.product === product),
      'PN 与原配置 ERP 商品不一致',
    );
    if (!match)
      check(
        await Product.count({ where: { ...active, product_id: product }, transaction: t }),
        '原 ERP 商品已失效',
      );
    check(!used.has(product), '同一 ERP 商品不能重复关联：' + pn);
    used.add(product);
    if (!prev) {
      const taken = cache ? cache.bound.get(product) : await Sku.findOne({ where: { product }, ...lock });
      if (taken) {
        const owner = cache ? cache.items.get(taken.goods) : await Goods.findByPk(taken.goods, lock);
        check(
          false,
          'ERP 商品已关联 ' + (owner?.title || taken.goods) + '（' + (owner?.code || taken.goods) + '）',
        );
      }
    }
    const stock = int(s.stock),
      value = price(s.price || 0),
      original = price(s.original || 0);
    check(stock >= (prev?.held || 0), '库存不得低于预占数量');
    check(fields.info.ask || value > 0, '公开售价须大于零');
    check(!original || original >= value, '划线价不得低于售价');
    updated.push({
      prev,
      data: {
        product,
        pn: match?.pn || null,
        image: slot(s.image ?? prev?.image),
        note: text(s.note ?? prev?.note ?? '', 500, true),
        label: text(s.label, 180),
        stock,
        price: value,
        original,
      },
    });
  }
  const removed = old.filter((s) => !updated.some((v) => v.prev === s));
  check(!removed.some((s) => s.held), '有预占库存的规格不能删除');
  if (preview) return { code };
  const goods = item || (await Goods.create({ ...fields, version: 0 }, { transaction: t }));
  for (const s of removed) await s.destroy({ transaction: t });
  for (const { prev, data } of updated) {
    if (prev) await prev.update(data, { transaction: t });
    else await Sku.create({ ...data, goods: goods.id }, { transaction: t });
  }
  await goods.update({ ...fields, version: goods.version + 1 }, { transaction: t });
  return { id: goods.id, goodsCode: code };
}
function spec(s, ask = false) {
  return {
    id: s.id,
    label: s.label,
    note: s.note || '',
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
    child: g.child || '',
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
    result.skus = await Promise.all(
      rows.map(async (s) =>
        admin
          ? {
              ...spec(s),
              product: s.product,
              pn: s.pn || '',
              image: s.image || '',
              stock: s.stock,
              held: s.held,
            }
          : { ...spec(s, info.ask), image: await url(s.image) },
      ),
    );
  }
  if (admin) {
    const files = [...images, ...pics, ...rows.map((s) => s.image).filter(Boolean)];
    const previews = Object.fromEntries(await Promise.all(files.map(async (f) => [f, await url(f)])));
    Object.assign(result, { code: g.code, version: g.version, online: g.online, previews });
  }
  return result;
}
function page(q) {
  return { limit: 20, offset: (int(Number(q.page || 1), 1, 100000) - 1) * 20 };
}
async function catalog(q, admin = false) {
  const where = admin ? {} : { online: true };
  if (q.id) where.id = text(q.id);
  if (q.q) {
    const like = { [Op.like]: '%' + text(q.q) + '%' };
    if (admin) {
      const matches = await Sku.findAll({ where: { pn: like }, attributes: ['goods'] });
      where[Op.and] = { [Op.or]: [{ title: like }, { code: like }, { id: matches.map((r) => r.goods) }] };
    } else where.title = like;
  }
  if (!admin || q.category || q.child) where[Op.or] = T.filter(await config(), q, admin);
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
      attributes: ['product_id', 'product_code', 'name', 'config'],
    });
    const codes = new Map(products.map((p) => [p.product_id, p]));
    for (const g of data)
      for (const s of g.skus) {
        const p = codes.get(s.product);
        s.code = p?.product_code;
        s.erpName = p?.name;
        s.model = p?.config;
      }
  }
  return { list: data, total: count };
}
module.exports = {
  productCode,
  check,
  text,
  int,
  money,
  list,
  active,
  image,
  url,
  saveConfig,
  save,
  spec,
  page,
  catalog,
};
