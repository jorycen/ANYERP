const B = require('./batch');
const T = require('./categories');
const P = require('./pn');
const { Op, Config, Goods, Orders, Link, Visit, Credit, Address, Basket, Qr, config } = require('./models');
const { Member } = require('../customerOps/models');
const { Staff, Store } = require('../../models');
const S = require('../customerOps/security');
const V = require('../customerOps/service');
const C = require('./catalog');
const O = require('./orders');
const R = require('./referral');
const { check, text, page, active, url } = C;
const stores = (ids) =>
  Store.findAll({
    where: { ...active, ...(ids ? { store_id: ids } : {}) },
    attributes: ['store_id', 'name', 'address'],
    order: [['name', 'ASC']],
  });
const ok = (fn) => async (ctx) => {
  ctx.body = await fn(ctx.request.body || {}, ctx.state.member, ctx);
};
const get = (fn) => async (ctx) => {
  ctx.body = await fn(ctx.query, ctx.state.member, ctx);
};
async function qrFor(staff, cfg) {
  if (staff && (await Staff.count({ where: { staff_id: staff, ...active } }))) {
    const row = await Qr.findOne({ where: { staff } });
    if (row?.image) return url(row.image);
  }
  return url(cfg.qr);
}
function open(customer, limit) {
  customer.get(
    '/shop/catalog',
    limit,
    get((q) => C.catalog(q)),
  );
  customer.get(
    '/shop/home',
    limit,
    get(async (q) => {
      const cfg = await config();
      const v = q.visit && (await Visit.findByPk(text(q.visit)));
      return {
        categories: T.tree(cfg, true).map((r) => r.name),
        categoryTree: T.tree(cfg, true),
        banners: await Promise.all(cfg.banners.map(url)),
        notice: cfg.notice,
        stores: await stores(cfg.stores),
        qr: await qrFor(v?.expires > new Date() ? v.staff : null, cfg),
        memberApp: process.env.CUSTOMER_WECHAT_APPID,
      };
    }),
  );
  customer.post(
    '/shop/visit',
    limit,
    ok(async (b) => {
      const v = await R.click(text(b.link), b.goods ? 'shop' : 'member', b.goods ? text(b.goods) : '');
      check(v, '邀请链接无效');
      return { visit: v.id };
    }),
  );
}
async function link(member, goods = '') {
  const channel = goods ? 'shop' : 'member';
  if (goods) check(await Goods.count({ where: { id: goods, online: true } }), '商品已下架');
  const [row] = await Link.findOrCreate({ where: { owner: member.id, goods, channel } });
  return row.id;
}
async function report(q, member) {
  const where = member ? { owner: member.id } : {};
  const relation = q.kind === 'visit';
  if (relation) where.accepted = { [Op.ne]: null };
  else if (q.kind === 'staff') where.staff = { [Op.ne]: null };
  else if (!member) where.staff = null;
  const { rows, count } = await (relation ? Visit : Credit).findAndCountAll({
    where,
    ...page(q),
    order: [
      ['created', 'DESC'],
      ['id', 'DESC'],
    ],
  });
  const list = await Promise.all(
    rows.map(async (r) => {
      const staff = r.staff && (await Staff.findByPk(r.staff, { attributes: ['name'] }));
      const current = relation && (await R.last(r.phone, new Date()));
      const buyer = String(r.phone).replace(/^(...).*?(....)$/, '$1****$2');
      return {
        buyer,
        date: relation ? r.accepted : r.created,
        points: r.points,
        status: relation
          ? r.expires > new Date()
            ? current?.id === r.id
              ? '已接受'
              : '已被覆盖'
            : '已过期'
          : r.closed
            ? '已冲回'
            : r.staff
              ? '员工推广'
              : '已奖励',
        ...(!member ? { owner: r.owner, staff: staff?.name, sale: r.sale, expires: r.expires } : {}),
      };
    }),
  );
  return { list, total: count };
}
function privateRoutes(customer) {
  customer.get(
    '/shop/share',
    get((q, m) => link(m, text(q.goods)).then((key) => ({ key }))),
  );
  customer.post(
    '/shop/accept',
    ok((b, m) => V.transaction((t) => R.accept(m, text(b.visit), t))),
  );
  customer.get(
    '/shop/referrals',
    get(async (q, m) => {
      const { days, rate, cap } = await config();
      const where = { owner: m.id };
      return {
        ...(await report(q, m)),
        days,
        rate,
        cap,
        memberId: m.id,
        key: await link(m),
        verified: !!m.phone_verified_at,
        staff: !!(await R.staffFor(m)),
        invited: await Visit.count({
          where: { ...where, accepted: { [Op.ne]: null } },
          distinct: true,
          col: 'phone',
        }),
        deals: await Credit.count({ where: { ...where, closed: false } }),
        earned: String((await Credit.sum('points', { where })) || 0),
      };
    }),
  );
  customer.get(
    '/shop/cart',
    get(async (q, m) => O.quote(await Basket.findAll({ where: { member: m.id } }))),
  );
  customer.post(
    '/shop/cart',
    ok((b, m) => O.cart(m.id, b)),
  );
  customer.post(
    '/shop/quote',
    ok((b) => O.quote(b.lines)),
  );
  customer.post(
    '/shop/order',
    ok((b, m, ctx) => O.create(m, b, ctx.get('Idempotency-Key'))),
  );
  customer.get(
    '/shop/orders',
    get((q, m) => O.orders(q, m.id)),
  );
  customer.get(
    '/shop/addresses',
    get((q, m) => Address.findAll({ where: { member: m.id }, order: [['created', 'DESC']] })),
  );
  customer.post(
    '/shop/address',
    ok(async (b, m) => {
      const where = { member: m.id };
      if (b.remove) {
        await Address.destroy({ where: { ...where, id: text(b.remove) } });
        return { removed: true };
      }
      check((await Address.count({ where })) < 30, '最多保存30个地址');
      return Address.create({
        ...where,
        name: text(b.name, 40),
        phone: V.phoneInput(b.phone),
        address: text(b.address, 500),
      });
    }),
  );
}
function admin(staff) {
  staff.use('/shop', async (ctx, next) => {
    const u = ctx.state.user;
    S.admin(u);
    if (!u.roles?.includes('boss') && !u.accessibleStoreIds?.includes('*')) {
      const excluded = await Store.count({
        where: { ...active, store_id: { [Op.notIn]: u.accessibleStoreIds || [] } },
      });
      if (!u.accessibleStoreIds?.length || excluded) S.fail(403, '公司商城仅向有全部门店权限的管理员开放');
    }
    await next();
  });
  staff.get(
    '/shop/config',
    get(async () => {
      const row = await Config.findByPk('main');
      return {
        ...row.data,
        tree: T.tree(row.data),
        version: row.version,
        options: await stores(),
        qrUrl: await url(row.data.qr),
        bannerUrls: await Promise.all(row.data.banners.map(url)),
      };
    }),
  );
  staff.post(
    '/shop/config',
    ok((b) => V.transaction((t) => C.saveConfig(b, t))),
  );
  staff.get(
    '/shop/overview',
    get(async () => ({
      online: await Goods.count({ where: { online: true } }),
      pending: await Orders.count({ where: { state: '待联系' } }),
      confirmed: await Orders.count({ where: { state: '已确认' } }),
      completed: await Orders.count({ where: { state: '已完成' } }),
    })),
  );
  staff.get(
    '/shop/pn',
    get(async (q) => ({ match: P.resolve(await P.lookup([text(q.pn)]), q.pn) })),
  );
  const actor = (ctx) => text(String(ctx.state.user.staffId || ''));
  staff.post(
    '/shop/import/preview',
    ok((b, m, ctx) => B.preview(b, actor(ctx))),
  );
  staff.post(
    '/shop/import/commit',
    ok(async (b, m, ctx) => {
      const rows = [];
      for (const input of C.list(b.entries, 20)) {
        try {
          rows.push(await B.record(input, actor(ctx)));
        } catch (e) {
          rows.push({ error: e.status ? e.message : '保存失败，请重试或检查导入记录' });
        }
      }
      return { rows };
    }),
  );
  staff.post(
    '/shop/publish',
    ok((b, m, ctx) => B.publish(b, actor(ctx))),
  );
  staff.get(
    '/shop/import/history',
    get((q) => B.history(q)),
  );
  staff.get(
    '/shop/export',
    get(() => B.exportGoods()),
  );
  staff.get(
    '/shop/goods',
    get((q) => C.catalog(q, true)),
  );
  staff.post(
    '/shop/goods',
    ok((b) => V.transaction((t) => C.save(b, t))),
  );
  staff.get(
    '/shop/orders',
    get((q) => O.orders(q)),
  );
  staff.post(
    '/shop/state',
    ok((b, m, ctx) => {
      check(b.state !== '已超时');
      return O.change(text(b.id), text(b.state), String(ctx.state.user.staffId), b.note);
    }),
  );
  staff.get(
    '/shop/referrals',
    get((q) => report(q)),
  );
  staff.get(
    '/shop/qr',
    get(async (q) => {
      const row = await Qr.findOne({ where: { staff: text(q.staff) } });
      return { url: await url(row?.image), member: row?.member || '' };
    }),
  );
  staff.post(
    '/shop/qr',
    ok(async (b) => {
      const staff = text(String(b.staff));
      check(await Staff.count({ where: { staff_id: staff, ...active } }), '员工不存在或已停用');
      const [row] = await Qr.findOrCreate({ where: { staff } });
      const member = b.member ? text(b.member, 32) : null;
      if (member) {
        check(await Member.count({ where: { id: member, status: 'active' } }), '会员编号不存在');
        const other = await Qr.findOne({ where: { member } });
        check(!other || other.staff === staff, '该会员已关联其他员工');
      }
      await row.update({ image: b.image === undefined ? row.image : C.image(b.image), member });
      return { url: await url(row.image), member };
    }),
  );
}
module.exports = { open, privateRoutes, admin };
