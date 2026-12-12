const T = require('./categories');
const { Op, Goods, Sku, Orders, Basket, Visit, config } = require('./models');
const { Store } = require('../../models');
const V = require('../customerOps/service');
const S = require('../customerOps/security');
const R = require('./referral');
const { check, text, int, money, list, active, url, page } = require('./catalog');
const states = {
  待联系: ['已联系', '已确认', '已取消'],
  已联系: ['已确认', '已取消'],
  已确认: ['已完成', '已取消'],
  已完成: [],
  已取消: [],
  已超时: [],
};
async function change(id, next, actor, note = '') {
  return V.transaction(async (t) => {
    const order = await Orders.findByPk(id, V.lock(t));
    check(order, '找不到订单');
    const expired = order.expires && +order.expires <= Date.now();
    if (next === '已超时' && !expired) return;
    if (expired) next = '已超时';
    else check(states[order.state]?.includes(next), '订单状态已改变，请刷新');
    if (['已完成', '已取消', '已超时'].includes(next)) {
      for (const line of order.lines) {
        const s = await Sku.findByPk(line.sku, V.lock(t));
        check(s && s.held >= line.qty, '预占库存异常');
        await s.update(
          { held: s.held - line.qty, stock: s.stock - (next === '已完成' ? line.qty : 0) },
          { transaction: t },
        );
        if (next === '已完成')
          await Goods.increment('version', { by: 1, where: { id: s.goods }, transaction: t });
      }
    }
    const history = order.history.concat({
      actor: expired ? 'system' : actor,
      state: next,
      time: new Date(),
      note: text(note, 300, true),
    });
    await order.update(
      { state: next, history, expires: next === '已联系' ? order.expires : null },
      { transaction: t },
    );
    return { state: next };
  });
}
async function sweep() {
  const rows = await Orders.findAll({
    where: { expires: { [Op.lte]: new Date() } },
    attributes: ['id'],
    limit: 100,
    order: [['expires', 'ASC']],
  });
  for (const row of rows) await change(row.id, '已超时', 'system');
}
let timer;
function schedule() {
  if (timer) return;
  const tick = async () => {
    try {
      await sweep();
    } catch (e) {
      console.error('商城库存释放失败', e.name);
    }
    timer = setTimeout(tick, 30000);
    timer.unref();
  };
  timer = setTimeout(tick, 500);
  timer.unref();
}
async function cart(member, b) {
  return V.transaction(async (t) => {
    const sku = text(b.sku),
      qty = int(b.qty, 0, 99);
    const where = { member, sku };
    if (!qty) {
      await Basket.destroy({ where, transaction: t });
      return { saved: true };
    }
    const s = await Sku.findByPk(sku, V.lock(t));
    const g = s && (await Goods.findByPk(s.goods, { transaction: t }));
    const row = await Basket.findOne({ where, ...V.lock(t) });
    if (!row)
      check((await Basket.count({ where: { member }, transaction: t })) < 50, '购物车最多可添加50种规格');
    const count = int(qty + (b.add && row ? row.qty : 0), 1, 99);
    check(
      g?.online &&
        T.allows(await config(t), g.category, g.child, true) &&
        !g.info.ask &&
        count <= s.stock - s.held,
      '商品已下架、仅询价或库存不足',
    );
    if (row) await row.update({ qty: count }, { transaction: t });
    else await Basket.create({ ...where, qty: count }, { transaction: t });
    return { saved: true };
  });
}
async function quote(input, t) {
  const items = list(input, 50)
    .slice()
    .sort((a, b) => String(a.sku).localeCompare(String(b.sku)));
  check(new Set(items.map((i) => i.sku)).size === items.length, '请合并相同规格');
  const lines = [];
  const cfg = await config(t);
  let total = 0;
  for (const item of items) {
    const qty = int(item.qty, 1, 99);
    const s = await Sku.findByPk(text(item.sku), t ? V.lock(t) : {});
    const g = s && (await Goods.findByPk(s.goods, t ? V.lock(t) : {}));
    const valid = !!(
      g?.online &&
      T.allows(cfg, g.category, g.child, true) &&
      !g.info.ask &&
      s.stock - s.held >= qty
    );
    if (t) {
      check(valid, '库存不足或商品已变更');
      check(money(s.price) === item.price, '商品价格已改变，请重新确认');
      await s.update({ held: s.held + qty }, { transaction: t });
    }
    if (valid) total += s.price * qty;
    lines.push({
      sku: item.sku,
      goods: g?.id,
      title: g?.title || '规格已删除',
      label: s?.label,
      qty,
      valid,
      price: valid ? money(s.price) : null,
      ...(t
        ? { product: s.product, pn: s.pn || '', note: s.note || '' }
        : { cover: await url(s?.image || g?.info.images[0]) }),
    });
  }
  return {
    lines,
    total: money(total),
    valid: !!lines.length && lines.every((l) => l.valid),
    ...(t ? { amount: total } : {}),
  };
}
async function create(member, b, key) {
  S.requestKey(key);
  return V.transaction(async (t) => {
    const buyer = member.id,
      request = key;
    const old = await Orders.findOne({ where: { buyer, request }, ...V.lock(t) });
    if (old) return { id: old.id, state: old.state };
    const cfg = await config(t, true);
    const replay = await Orders.findOne({ where: { buyer, request }, ...V.lock(t) });
    if (replay) return { id: replay.id, state: replay.state };
    const name = text(b.name, 40),
      phone = V.phoneInput(b.phone);
    check(b.consent === true, '请确认收货信息使用说明');
    let delivery;
    if (b.store) {
      check(cfg.stores.includes(b.store), '该门店暂不支持自提');
      const store = await Store.findOne({ where: { store_id: b.store, ...active }, transaction: t });
      check(store, '自提门店已停用');
      delivery = { type: '到店自提', store: b.store, address: store.name + ' ' + (store.address || '') };
    } else delivery = { type: '快递包邮', address: text(b.address, 500) };
    const { lines, amount, valid } = await quote(b.lines, t);
    check(valid, '请先选择商品');
    const recipient = (await R.contact(phone, t)).member;
    // A click is order attribution only. It cannot create a verified recommendation.
    let source = member.phone_verified_at ? await R.last(member.phone, new Date(), t) : null;
    const click = b.visit && (await Visit.findByPk(text(b.visit), { transaction: t }));
    if (
      click &&
      click.owner !== buyer &&
      click.expires > new Date() &&
      (!click.phone || click.phone === member.phone) &&
      (!source || Number(click.at) > Number(source.at))
    )
      source = click;
    const order = await Orders.create(
      {
        buyer,
        request,
        recipient,
        phone,
        name,
        delivery,
        lines,
        total: amount,
        source: source?.owner,
        remark: text(b.remark || '', 500, true),
        state: '待联系',
        expires: new Date(Date.now() + cfg.minutes * 60000),
        history: [],
      },
      { transaction: t },
    );
    if (b.cart)
      await Basket.destroy({ where: { member: buyer, sku: lines.map((l) => l.sku) }, transaction: t });
    return { id: order.id, state: order.state };
  });
}
async function orders(q, buyer) {
  const where = buyer ? { buyer } : {};
  if (q.state) where.state = text(q.state);
  if (q.q) where[Op.or] = [{ phone: text(q.q) }, { id: text(q.q) }];
  const { rows, count } = await Orders.findAndCountAll({
    where,
    ...page(q),
    order: [
      ['created', 'DESC'],
      ['id', 'DESC'],
    ],
  });
  return {
    total: count,
    list: rows.map((r) => {
      const { id, name, phone, created, lines, delivery, remark, state, expires } = r;
      return {
        id,
        name,
        phone,
        created,
        lines: buyer ? lines.map(({ product, pn, ...line }) => line) : lines,
        delivery,
        remark,
        state,
        expires,
        total: money(r.total),
        ...(!buyer
          ? {
              actions: states[state],
              history: r.history,
              buyer: r.buyer,
              source: r.source,
              recipient: r.recipient,
            }
          : {}),
      };
    }),
  };
}
module.exports = { change, sweep, schedule, cart, quote, create, orders };
