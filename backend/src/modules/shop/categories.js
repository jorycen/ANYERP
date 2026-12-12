const { Goods, Op, id } = require('./models');
const { fail } = require('../customerOps/security');

function tree(cfg, publicOnly = false) {
  const roots =
    cfg.tree ||
    cfg.categories.map((name) => ({
      id: 'legacy-' + require('crypto').createHash('sha256').update(name).digest('hex').slice(0, 16),
      name,
      enabled: true,
      children: [],
    }));
  return publicOnly
    ? roots
        .filter((r) => r.enabled)
        .map((r) => ({
          name: r.name,
          children: r.children.filter((c) => c.enabled).map((c) => ({ name: c.name })),
        }))
    : roots;
}
function allows(cfg, category, child, online) {
  const root = tree(cfg).find((r) => r.name === category);
  return (
    !!root &&
    (!online || root.enabled) &&
    (!child || root.children.some((c) => c.name === child && (!online || c.enabled)))
  );
}
function filter(cfg, q, admin) {
  const branches = [];
  for (const r of tree(cfg, !admin)) {
    if (q.category && q.category !== r.name) continue;
    const children = r.children.map((c) => c.name);
    if (q.child) {
      if (children.includes(q.child)) branches.push({ category: r.name, child: q.child });
    } else {
      branches.push({ category: r.name, [Op.or]: [{ child: null }, { child: '' }, { child: children }] });
    }
  }
  return branches;
}
async function update(cfg, body, tags, transaction) {
  const previous = tree(cfg);
  const input =
    body.tree ||
    (cfg.tree ? previous : body.categories.map((name) => previous.find((r) => r.name === name) || { name }));
  const prior = new Map(previous.map((r) => [r.id || r.name, r]));
  const changed = new Map();
  function normalize(rows, oldRows, root) {
    if (!Array.isArray(rows) || rows.length > 200) fail(400, '单层分类最多200个');
    const seen = new Set(),
      used = new Set();
    return rows.map((row) => {
      const name = String(row.name || '').trim();
      if (!name || name.length > 64 || seen.has(name)) fail(400, '同级分类名称不能为空、重复或超过64字');
      seen.add(name);
      const old = oldRows.get(row.id || name);
      if ((row.id && !old) || (old && used.has(old))) fail(400, '分类已变更，请刷新');
      if (old) used.add(old);
      const next = { id: old?.id || id(), name, enabled: row.enabled !== false };
      if (root) {
        next.children = normalize(
          row.children || [],
          new Map((old?.children || []).map((c) => [c.id, c])),
          false,
        );
        if (old) changed.set(old.name, { old, next });
      }
      return next;
    });
  }
  const roots = normalize(input, prior, true);
  for (const g of await Goods.findAll({ transaction, lock: transaction.LOCK.UPDATE })) {
    const pair = changed.get(g.category);
    const childId = pair?.old.children.find((c) => c.name === g.child)?.id;
    const child = pair?.next.children.find((c) => c.id === childId)?.name;
    if (!pair || (g.child && !child) || !g.info.tags.every((v) => tags.includes(v)))
      fail(400, '请先移除商品正在使用的分类或标签：' + g.title);
    if (g.category !== pair.next.name || (g.child || '') !== (child || ''))
      await g.update(
        { category: pair.next.name, child: child || null, version: g.version + 1 },
        { transaction },
      );
  }
  return roots;
}
module.exports = { tree, allows, filter, update };
