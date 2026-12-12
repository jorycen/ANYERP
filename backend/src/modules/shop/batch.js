const { Goods, Sku, Config, ImportLog, id } = require('./models');
const S = require('../customerOps/security');
const V = require('../customerOps/service');
const C = require('./catalog');
const P = require('./pn');
const { check, text, list, money } = C;

function snapshot(g, rows) {
  if (!g) return null;
  return {
    id: g.id,
    code: g.code,
    version: g.version,
    title: g.title,
    category: g.category,
    child: g.child || '',
    online: !!g.online,
    featured: !!g.featured,
    rank: g.rank,
    ...g.info,
    skus: rows.map((s) => ({
      id: s.id,
      product: s.product,
      pn: s.pn || '',
      label: s.label,
      note: s.note || '',
      image: s.image || '',
      price: money(s.price),
      original: money(s.original),
      stock: s.stock,
      held: s.held,
    })),
  };
}
async function inventory(extra = null) {
  const [settings, items, skus] = await Promise.all([
    Config.findByPk('main'),
    Goods.findAll({ order: [['code', 'ASC']] }),
    Sku.findAll({ order: [['id', 'ASC']] }),
  ]);
  const byGoods = new Map();
  for (const s of skus) {
    if (!byGoods.has(s.goods)) byGoods.set(s.goods, []);
    byGoods.get(s.goods).push(s);
  }
  return {
    cfg: settings.data,
    version: settings.version,
    byGoods,
    items: new Map(items.map((g) => [g.id, g])),
    codes: new Map(items.map((g) => [g.code, g])),
    bound: new Map(skus.map((s) => [s.product, s])),
    pns: extra && (await P.lookup([...skus.map((s) => s.pn), ...extra])),
  };
}
async function exportGoods() {
  const data = await inventory();
  return { list: [...data.items.values()].map((g) => snapshot(g, data.byGoods.get(g.id) || [])) };
}
function value(v) {
  return String(v ?? '').trim();
}
function flag(v) {
  check(['是', '否', '1', '0'].includes(v), '开关请填是或否');
  return v === '是' || v === '1';
}
function number(v) {
  check(/^\d+$/.test(v), '请输入非负整数：' + v);
  return C.int(Number(v));
}
function applyInfo(item, m) {
  for (const k of ['title', 'category', 'child', 'intro', 'description']) {
    if (value(m[k])) item[k] = value(m[k]);
  }
  if (value(m.tags))
    item.tags = value(m.tags)
      .split(/[,，、]/)
      .map((x) => x.trim())
      .filter(Boolean);
  if (value(m.rank)) item.rank = number(value(m.rank));
  for (const k of ['featured', 'ask']) if (value(m[k])) item[k] = flag(value(m[k]));
}
function prepare(group, mode, db) {
  const { masters, variants, paths } = group;
  check(!group.error, group.error);
  check(masters.length <= 1, '主商品编码或分组重复');
  const m = masters[0] || {};
  const code = C.productCode(
    value(m.code) ||
      (mode === 'create'
        ? 'SP' +
          S.hash(
            variants
              .map((r) => P.key(r.pn))
              .sort()
              .join('|'),
          ).slice(0, 14)
        : group.key),
  );
  const current = db.codes.get(code);
  const before = snapshot(current, db.byGoods.get(current?.id) || []);
  if (mode === 'create') {
    check(masters.length === 1, '缺少主商品资料');
    check(!current, '主商品已存在，请选择更新模式');
    check(value(m.title) && value(m.category), '请填写商品标题和一级分类');
  } else check(current, '找不到商城主商品：' + code);
  const item = before
    ? structuredClone(before)
    : {
        code,
        online: false,
        featured: false,
        ask: false,
        rank: 0,
        images: [],
        detail: [],
        tags: [],
        intro: '',
        description: '',
        skus: [],
      };
  if (mode === 'info' || mode === 'create') applyInfo(item, m);
  const configs = [];
  if (['create', 'append', 'price', 'stock'].includes(mode)) check(variants.length, '缺少配置行');
  for (const row of variants) {
    const match = P.resolve(db.pns, row.pn);
    const existing = item.skus.find((s) => s.product === match.product);
    const adding = mode === 'create' || mode === 'append';
    check(adding ? !existing : !!existing, '第' + row.row + '行 PN 重复或不属于该主商品：' + row.pn);
    const sku = existing || {
      product: match.product,
      pn: match.pn,
      price: '',
      stock: 0,
      original: '',
      image: '',
      note: '',
    };
    check(!sku.pn || P.key(sku.pn) === P.key(row.pn), 'PN 与原配置不同：' + row.pn);
    if (!sku.pn) sku.pn = match.pn;
    if (adding) {
      check(value(row.stock) !== '', '新增配置请填写库存');
      sku.label = value(row.label) || match.name;
      item.skus.push(sku);
    }
    if (adding || mode === 'info') {
      if (value(row.label)) sku.label = value(row.label);
      if (value(row.note)) sku.note = value(row.note);
    }
    if (adding || mode === 'price') {
      if (value(row.price)) sku.price = value(row.price);
      if (value(row.original)) sku.original = value(row.original);
    }
    if ((adding || mode === 'stock') && value(row.stock)) sku.stock = number(value(row.stock));
    configs.push({ ...match, row: row.row });
  }
  if (mode === 'images') check(paths.length, '未找到匹配图片');
  const seen = new Set();
  for (const path of paths) {
    const file = path
      .split('/')
      .pop()
      .replace(/\.(jpg|jpeg|png|webp)$/i, '');
    const match = /^(主图|详情)(\d{1,2})$/.exec(file);
    const slot = match ? match[1] + Number(match[2]) : P.key(file);
    check(!seen.has(slot), '图片位置重复：' + path);
    seen.add(slot);
    if (match) {
      const images = match[1] === '主图' ? item.images : item.detail;
      const i = Number(match[2]) - 1;
      check(i >= 0 && i < (match[1] === '主图' ? 9 : 20), '图片序号越界：' + path);
      images[i] = '@' + path;
    } else {
      const sku = item.skus.find((s) => s.pn && P.key(s.pn) === P.key(file));
      check(sku, '图片没有对应配置：' + path);
      sku.image = '@' + path;
    }
  }
  for (const images of [item.images, item.detail])
    check(Array.from(images).every(Boolean), '主图和详情图请从01连续编号');
  check(!before || JSON.stringify(before) !== JSON.stringify(item), '本模式没有需要更新的字段');
  return { item, configs, before };
}
function replaceFiles(item, files, preview = false) {
  function link(src) {
    if (!src?.startsWith('@')) return src;
    if (preview) return 'local:' + src.slice(1);
    const f = files[src.slice(1)];
    check(typeof f === 'string' && f.startsWith('cloud://'), '图片上传未完成：' + src.slice(1));
    return C.image(f);
  }
  return {
    ...item,
    images: item.images.map(link),
    detail: item.detail.map(link),
    skus: item.skus.map((s) => ({ ...s, image: link(s.image) })),
  };
}
function seal(plan, actor) {
  return S.token('shop-import:' + actor, JSON.stringify(plan));
}
async function preview(body, actor) {
  const { mode } = body;
  check(['create', 'append', 'info', 'stock', 'price', 'images'].includes(mode), '导入模式无效');
  const masters = list(body.masters || [], 500),
    variants = list(body.variants || [], 3000),
    paths = list(body.paths || [], 3000);
  check(!paths.length || ['images', 'create', 'append'].includes(mode), '当前模式不支持图片');
  const db = await inventory(variants.map((v) => v.pn));
  const batch = id(),
    groups = new Map(),
    aliases = new Map(),
    used = new Map();
  function group(k) {
    const key = value(k).toUpperCase();
    if (!groups.has(key)) groups.set(key, { key, masters: [], variants: [], paths: [] });
    return groups.get(key);
  }
  for (const m of masters) {
    const g = group(m.code || m.group || (masters.length === 1 ? 'AUTO' : '缺少分组-' + m.row));
    if (!m.code && !m.group && masters.length > 1) g.error = '主商品编码留空时请填写唯一分组号';
    g.masters.push(m);
    if (m.group) {
      const alias = value(m.group).toUpperCase();
      if (aliases.has(alias)) g.error = group(aliases.get(alias)).error = '分组号重复：' + alias;
      aliases.set(alias, g.key);
    }
  }
  for (const [alias, key] of aliases) {
    if (groups.has(alias) && alias !== key)
      group(alias).error = group(key).error = '分组号与其他主商品编码相同：' + alias;
  }
  for (const row of variants) {
    const found = db.pns.get(P.key(row.pn));
    const owner = db.bound.get(found?.product);
    const key =
      row.code ||
      aliases.get(value(row.group).toUpperCase()) ||
      row.group ||
      (mode === 'create' && masters.length === 1 ? [...groups.keys()][0] : db.items.get(owner?.goods)?.code);
    const g = group(key || '未匹配-' + row.row);
    g.variants.push(row);
    if (!found) g.error = '配置第' + row.row + '行，PN 不存在、无效或关联不唯一：' + value(row.pn);
    else if (used.has(found.product)) {
      const other = used.get(found.product);
      other.error = g.error = '同一批次中 PN 或 ERP 商品重复：' + row.pn;
    } else used.set(found.product, g);
  }
  for (const path of paths) {
    check(
      typeof path === 'string' && /^[^/\\]+\/[^/\\]+\.(jpe?g|png|webp)$/i.test(path),
      '图片路径无效：' + path,
    );
    const prefix = path.split('/')[0].toUpperCase();
    group(aliases.get(prefix) || prefix).paths.push(path);
  }
  check(groups.size > 0 && groups.size <= 500, '请一次导入1至500个主商品');
  const rows = [];
  for (const g of groups.values()) {
    const row = {
      key: g.key,
      title: g.masters[0]?.title || db.codes.get(g.key)?.title || '',
      paths: g.paths,
      masterRows: g.masters.map((m) => m.row),
      variantRows: g.variants.map((v) => v.row),
    };
    try {
      const { item, configs, before } = prepare(g, mode, db);
      await C.save(replaceFiles(item, {}, true), null, true, db);
      const plan = { batch, mode, version: db.version, item };
      Object.assign(row, {
        plan,
        prior: before?.skus.map((s) => ({ product: s.product, price: s.price, stock: s.stock })),
        signature: seal(plan, actor),
        configs,
        title: item.title,
        missing: !item.images.length,
      });
    } catch (e) {
      if (!e.status) throw e;
      row.error = e.message;
    }
    rows.push(row);
  }
  return {
    batch,
    rows,
    summary: {
      goods: rows.length,
      variants: variants.length,
      images: paths.length,
      invalid: rows.filter((r) => r.error).length,
      missing: rows.filter((r) => r.missing).length,
    },
  };
}

async function record(input, actor, publishing = false) {
  return V.transaction(async (t) => {
    const settings = await Config.findByPk('main', V.lock(t));
    let item, batch, mode, fingerprint;
    if (publishing) {
      const { target } = input;
      check(typeof target.online === 'boolean', '缺少发布状态');
      batch = S.requestKey(input.batch);
      mode = target.online ? 'online' : 'offline';
      fingerprint = S.hash(JSON.stringify(target));
      item = target;
    } else {
      const { plan, signature } = input;
      check(plan && signature === seal(plan, actor), '预览无效，请重新预览');
      ({ batch, mode, item } = plan);
      fingerprint = S.hash(signature);
    }
    const previous = await ImportLog.findOne({ where: { batch, code: item.code }, ...V.lock(t) });
    if (previous) {
      check(previous.fingerprint === fingerprint && previous.actor === actor, '批次冲突');
      return { id: previous.detail.after.id, replayed: true };
    }
    const current = item.id ? await Goods.findByPk(item.id, V.lock(t)) : null;
    check(
      !item.id || (current && current.version === item.version && item.code === current.code),
      '商品已变化，请重新预览',
    );
    const before = snapshot(
      current,
      current ? await Sku.findAll({ where: { goods: item.id }, ...V.lock(t) }) : [],
    );
    if (publishing) {
      check(before, '商品不存在');
      item = { ...before, online: item.online };
    } else {
      check(settings.version === input.plan.version, '分类或设置已变化，请重新预览');
      item = replaceFiles(item, input.files || {});
    }
    let result;
    if (publishing && !item.online) {
      // ERP 停用后也必须能及时撤下商品，不重写配置与库存。
      await current.update({ online: false, version: current.version + 1 }, { transaction: t });
      result = { id: current.id };
    } else result = await C.save(item, t);
    const after = snapshot(
      await Goods.findByPk(result.id, { transaction: t }),
      await Sku.findAll({ where: { goods: result.id }, transaction: t }),
    );
    await ImportLog.create(
      { batch, code: after.code, mode, actor, fingerprint, detail: { before, after } },
      { transaction: t },
    );
    return result;
  });
}
async function publish(body, actor) {
  const batch = id(),
    rows = [];
  for (const target of list(body.targets, 100)) {
    try {
      await record({ batch, target }, actor, true);
      rows.push({ code: target.code, ok: true });
    } catch (e) {
      rows.push({ code: target.code, error: e.status ? e.message : '更新失败，请刷新' });
    }
  }
  return { batch, rows };
}
async function history(q) {
  if (q.id) return { entry: await ImportLog.findByPk(text(q.id)) };
  const { rows, count } = await ImportLog.findAndCountAll({
    attributes: { exclude: ['detail', 'fingerprint'] },
    ...C.page(q),
    order: [
      ['created', 'DESC'],
      ['id', 'DESC'],
    ],
  });
  return { list: rows, total: count };
}
module.exports = { preview, record, publish, history, exportGoods };
