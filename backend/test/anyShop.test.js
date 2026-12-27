const test = require('node:test');
const assert = require('node:assert/strict');
const { Sequelize, DataTypes: D } = require('sequelize');
const { DatabaseSync } = require('node:sqlite');
// Isolated in-memory SQL driver. Never import the configured ERP connection.
class Database {
  constructor(filename, mode, cb) {
    assert.equal(filename, ':memory:');
    this.filename = filename;
    this.db = new DatabaseSync(filename);
    queueMicrotask(() => cb());
  }
  serialize(fn) {
    fn();
  }
  run(sql, params = [], cb) {
    this.exec('run', sql, params, cb);
  }
  all(sql, params = [], cb) {
    this.exec('all', sql, params, cb);
  }
  exec(method, sql, params, cb) {
    if (typeof params === 'function') {
      cb = params;
      params = [];
    }
    try {
      for (const key of Object.keys(params))
        if (typeof params[key] === 'boolean') params[key] = Number(params[key]);
      const data = this.db.prepare(sql)[method](...(Array.isArray(params) ? params : [params]));
      cb?.call({ changes: data.changes, lastID: data.lastInsertRowid }, null, data);
    } catch (e) {
      if (cb) cb(e);
      else throw e;
    }
  }
  close(fn) {
    this.db.close();
    fn?.();
  }
}
const sequelize = new Sequelize({
  dialect: 'sqlite',
  storage: ':memory:',
  dialectModule: { Database },
  logging: false,
});
function isolate(path, exports) {
  const filename = require.resolve(path);
  require.cache[filename] = { filename, loaded: true, exports };
}
isolate('../src/config/database', { sequelize, Sequelize });
const table = (name, fields) => sequelize.define(name, fields, { timestamps: false });
const pk = { type: D.STRING, primaryKey: true };
const active = { status: 1, is_deleted: 0 };
const fields = { name: D.STRING, status: D.INTEGER, is_deleted: D.INTEGER };
const db = {
  sequelize,
  Product: table('product', { product_id: { ...pk }, product_code: D.STRING, config: D.STRING, ...fields }),
  ProductPn: table('pn', { pn_id: { ...pk }, product_id: D.STRING, pn_code: D.STRING, ...fields }),
  Store: table('store', { store_id: { ...pk }, address: D.STRING, distributor_id: D.STRING, ...fields }),
  Staff: table('staff', { staff_id: { ...pk }, phone: D.STRING, store_id: D.STRING, ...fields }),
  OrderItem: table('items', {
    item_id: { ...pk },
    order_id: D.STRING,
    quantity: D.INTEGER,
    sale_price: D.STRING,
    product_id: D.STRING,
  }),
  SalesReturnRequest: table('refund', { return_id: { ...pk }, order_id: D.STRING, status: D.STRING }),
  SalesReturnRequestItem: table('refundline', {
    return_id: D.STRING,
    order_item_id: D.STRING,
    quantity: D.INTEGER,
  }),
};
isolate('../src/models', db);
isolate('../src/utils/cloudStorage', {
  getSignedCloudFileUrl: async (v) => ({ url: 'https://test/' + v }),
  validateCloudFileId() {},
});
process.env.CUSTOMER_OPS_ENABLED = 'true';
process.env.CUSTOMER_TOKEN_SECRET = 'test-only-not-used-for-real-requests'.repeat(2);
const M = require('../src/modules/customerOps/models'),
  V = require('../src/modules/customerOps/service');
const A = require('../src/modules/shop/models'),
  C = require('../src/modules/shop/catalog'),
  O = require('../src/modules/shop/orders'),
  R = require('../src/modules/shop/referral');
const tx = V.transaction;
let buyer, owner, sku, gid;
const phone = '13800000001';
const form = { name: '验收用户', phone, address: '测试地址', consent: true, lines: [] };
const goods = {
  title: '测试电脑',
  category: '电脑',
  online: true,
  rank: 1,
  images: ['cloud://test'],
  detail: [],
  intro: '',
  description: '',
  tags: ['新品'],
  skus: [
    { product: 'p1', pn: 'PNp1', label: '16GB', price: '10.10', stock: 3 },
    { product: 'p2', pn: 'PNp2', label: '32GB', price: '20', stock: 1 },
  ],
};
const save = (b) => tx((t) => C.save(b, t));
const create = (key, b = {}) => O.create(buyer, { ...form, ...b }, 'shop-request-0000' + key);
test.before(async () => {
  for (const model of [
    ...Object.values(db).slice(1),
    M.Member,
    M.Identity,
    M.Ledger,
    M.Rule,
    M.Account,
    M.Claim,
    M.Binding,
  ])
    await model.sync();
  await sequelize.query('CREATE TABLE T_MENU (MENU_ID TEXT PRIMARY KEY, MENU_CODE TEXT UNIQUE, NAME TEXT, PARENT_ID TEXT, MENU_TYPE TEXT, PATH TEXT, ICON TEXT, SORT_ORDER INTEGER, STATUS INTEGER)');
  await sequelize.query('CREATE TABLE T_ROLE (ROLE_ID TEXT PRIMARY KEY, ROLE_CODE TEXT, STATUS INTEGER)');
  await sequelize.query('CREATE TABLE T_ROLE_MENU (ROLE_ID TEXT, MENU_ID TEXT, PRIMARY KEY(ROLE_ID,MENU_ID))');
  await sequelize.query("INSERT INTO T_ROLE VALUES ('1','boss',1),('2','admin',1),('3','operator',1),('4','referrer',1),('5','staff',1)");
  await sequelize.query("INSERT INTO T_MENU (MENU_ID,MENU_CODE,SORT_ORDER,STATUS) VALUES ('parent','customer_ops',9,1)");
  await require('../src/utils/webMenuAccess').ensureWebMenus(sequelize);
  await A.migrate();
  await db.Product.bulkCreate(['p1', 'p2'].map((product_id) => ({ product_id, ...active })));
  await db.ProductPn.bulkCreate(
    ['p1', 'p2'].map((p) => ({ pn_id: p, product_id: p, pn_code: 'PN' + p, ...active })),
  );
  await db.Store.create({ store_id: 's', name: '自提点', distributor_id: 'd', ...active });
  buyer = await M.Member.create({ phone, phone_verified_at: new Date() });
  owner = await M.Member.create({ phone: '13800000002', phone_verified_at: new Date() });
  await tx((t) => C.saveConfig({ ...awaitConfig, version: 1 }, t));
  gid = (await save(goods)).id;
  sku = (await A.Sku.findOne({ where: { product: 'p1' } })).id;
  form.lines = [{ sku, price: '10.10', qty: 2 }];
});
const awaitConfig = {
  categories: ['电脑'],
  tags: ['新品'],
  stores: ['s'],
  notice: '测试',
  rate: 100,
  days: 30,
  minutes: 60,
  cap: 0,
  banners: [],
};
test.after(() => sequelize.close());
test('catalog keeps ERP IDs private and supports multiple configurations', async () => {
  const g = (await C.catalog({ id: gid })).list[0];
  assert.equal(g.skus.length, 2);
  assert.equal(g.skus[0].product, undefined);
  assert.equal(g.skus[0].price, '10.10');
  assert.equal((await C.catalog({ q: '无此商品' })).total, 0);
});
test('server quote, cart, idempotency, order visibility, reservation and cancellation', async () => {
  await O.cart(buyer.id, { sku, qty: 2 });
  const q = await O.quote(form.lines);
  assert.equal(q.total, '20.20');
  const a = await create(1, { cart: true });
  assert.equal((await create(1)).id, a.id);
  assert.equal(await A.Basket.count(), 0);
  assert.equal((await A.Sku.findByPk(sku)).held, 2);
  assert.equal((await O.orders({}, owner.id)).total, 0);
  assert.equal((await O.orders({}, buyer.id)).list[0].total, '20.20');
  await assert.rejects(create(2), /库存/);
  await O.change(a.id, '已取消', 'admin');
  assert.equal((await A.Sku.findByPk(sku)).held, 0);
});
test('reject stale price, invalid pickup, unconsented profile and forged stock', async () => {
  await assert.rejects(create(3, { lines: [{ sku, qty: 1, price: '0' }] }), /价格/);
  await assert.rejects(create(4, { store: 'x' }), /自提/);
  await assert.rejects(create(5, { consent: false }), /确认/);
  await assert.rejects(create(6, { lines: [{ sku, qty: -1 }] }));
});
test('timeout releases stock, confirmation stops timer, completion consumes stock', async () => {
  const a = await create(7);
  await A.Orders.update({ expires: new Date(0) }, { where: { id: a.id } });
  await O.sweep();
  await O.sweep();
  assert.equal((await A.Orders.findByPk(a.id)).state, '已超时');
  const b = await create(8, { store: 's', phone: '13800000003' });
  const recipient = await M.Member.findByPk((await A.Orders.findByPk(b.id)).recipient);
  assert.equal(recipient.phone_verified_at, null);
  assert.notEqual(recipient.id, buyer.id);
  await O.change(b.id, '已确认', 'admin');
  assert.equal((await A.Orders.findByPk(b.id)).expires, null);
  await O.change(b.id, '已完成', 'admin');
  const s = await A.Sku.findByPk(sku);
  assert.deepEqual([s.stock, s.held], [1, 0]);
  await assert.rejects(O.change(b.id, '已取消', 'admin'));
});
test('consult-only hides prices and blocks ordering and cart', async () => {
  const item = (await C.catalog({ id: gid }, true)).list[0];
  await save({ ...item, ask: true });
  assert.equal((await C.catalog({ id: gid })).list[0].skus[0].price, null);
  await assert.rejects(O.cart(buyer.id, { sku, qty: 1 }));
  await assert.rejects(create(9, { lines: [{ sku, price: '10.10', qty: 1 }] }));
});
test('last click across channels, self-referral protection and expiry', async () => {
  const first = await A.Link.create({ owner: owner.id, goods: gid, channel: 'shop' });
  const last = await A.Link.create({ owner: owner.id, goods: '', channel: 'member' });
  const a = await R.click(first.id, 'shop', gid),
    b = await R.click(last.id, 'member');
  await a.update({ at: Date.now() - 500 });
  await assert.rejects(
    tx((t) => R.accept(owner, b.id, t)),
    /自己/,
  );
  await tx((t) => R.accept(buyer, b.id, t));
  await tx((t) => R.accept(buyer, a.id, t));
  assert.equal((await R.last(phone, new Date())).id, b.id);
  assert.equal(await R.last(phone, new Date(Date.now() + 31 * 86400000)), null);
});
const order = (id) => ({ order_id: id, customer_phone: phone, store_id: 's', archive_time: new Date() });
async function sell(id) {
  await db.OrderItem.create({
    order_id: id,
    item_id: id,
    quantity: 2,
    sale_price: '10.00',
    product_id: 'p1',
  });
  return tx((t) => V.snapshotOrder(order(id), t));
}
test('ERP archive rewards once without requiring a buyer claim', async () => {
  await M.Rule.create({
    distributor_id: 'd',
    effective_at: new Date(0),
    product_ids: [],
    numerator: '1',
    denominator: '10',
  });
  await sell('a');
  await sell('b');
  await tx((t) => V.snapshotOrder(order('a'), t));
  assert.equal(await A.Credit.count(), 1);
  assert.equal(Number((await M.Account.findOne()).balance), 200);
});
test('partial return, duplicate callback, full reversal and restored eligibility', async () => {
  for (const id of ['r1', 'r2']) {
    const req = await db.SalesReturnRequest.create({ return_id: id, order_id: 'a', status: 'completed' });
    await db.SalesReturnRequestItem.create({ return_id: id, order_item_id: 'a', quantity: 1 });
    for (let i = 0; i < 2; i++) await tx((t) => V.reverseReturn(order('a'), req, t));
    assert.equal(Number((await M.Account.findOne()).balance), id === 'r1' ? 100 : 0);
    assert.equal(await A.Credit.count({ where: { activePhone: phone } }), id === 'r1' ? 1 : 0);
  }
  await sell('c');
  assert.equal(Number((await M.Account.findOne()).balance), 200);
});
test('employee attribution never credits points', async () => {
  await db.Staff.create({ staff_id: 'staff1', phone: owner.phone, ...active });
  await sell('d');
  assert.equal((await A.Credit.findOne({ where: { sale: 'd' } })).staff, 'staff1');
  assert.equal(Number((await M.Account.findOne()).balance), 200);
});
test('round down, monthly cap and Shanghai day boundary', () => {
  assert.equal(R.reward(3, 50, 0, 0), 1n);
  assert.equal(R.reward(100, 100, 60, 54), 6n);
  assert.equal(R.monthOf(new Date('2026-11-30T16:00:00Z')), '2026-12');
});
// Exercise the same Koa routes and response envelope as the clients, with
// independent staff/customer sessions. WeChat transport is replaced at the edge.
const Koa = require('koa'),
  Router = require('koa-router');
const S = require('../src/modules/customerOps/security');
const W = require('../src/modules/customerOps/wechat');
const { customer, staff } = require('../src/modules/customerOps/routes');
const { responseFormatter } = require('../src/middleware/responseFormatter');
const app = new Koa(),
  root = new Router({ prefix: '/api/v1' });
root.use('/customer-ops', staff.routes());
app.use(responseFormatter);
app.use(customer.routes());
app.use(root.routes());
const run = require('koa-compose')(app.middleware);
async function http(path, who, body, headers = {}) {
  const user = typeof who === 'object' ? who : undefined;
  const url = '/api/v1/' + (user ? 'customer-ops' : 'customer') + path;
  const req = {
    method: body ? 'POST' : 'GET',
    url,
    headers: { ...headers, authorization: user ? '' : 'Bearer ' + (who || '') },
    socket: { remoteAddress: '127.0.0.1' },
  };
  const res = new (require('node:http').ServerResponse)(req);
  const ctx = app.createContext(req, res);
  ctx.request.body = body || {};
  if (user) ctx.state.user = user;
  await run(ctx);
  assert.equal(ctx.status, 200);
  assert.equal(ctx.body.code, 0);
  return JSON.parse(JSON.stringify(ctx.body.data));
}
const boss = { staffId: '1', roles: ['boss'] };
test('Koa public catalog, customer isolation, staff roles and admin scope', async () => {
  const p = await http('/shop/catalog');
  assert.equal(p.list[0].price, '咨询价格');
  assert.equal(p.list[0].skus, undefined);
  await assert.rejects(http('/shop/orders'), { status: 401 });
  await assert.rejects(http('/shop/orders', { roles: ['staff'] }), { status: 403 });
  const onlineOnly = { roles: ['admin'], accessibleStoreIds: [] };
  assert.equal((await http('/shop/orders', onlineOnly)).total, 3);
  await assert.rejects(http('/shop/qr', onlineOnly), { status: 403 });
  const admin = await http('/shop/orders', boss);
  assert.equal(admin.total, 3);
  const own = await http('/shop/orders', S.sign(buyer));
  assert.equal(own.total, admin.total);
  assert.equal(own.list[0].total, admin.list[0].total);
  assert.equal(own.list[0].history, undefined);
  assert.equal((await http('/shop/orders', S.sign(owner))).total, 0);
  assert.equal((await http('/shop/overview', boss)).completed, 1);
});
test('two distinct app identities reuse an exact UnionID, never a recipient phone', async () => {
  W.login = async (code, shop) => ({
    appid: shop ? 'shop' : 'member',
    openid: code,
    unionid: code === 'other' ? null : 'UnionA',
  });
  const shop = await http('/auth/wechat', '', { code: 'one', shop: true });
  const member = await http('/auth/wechat', '', { code: 'two' });
  const other = await http('/auth/wechat', '', { code: 'other' });
  assert.equal(shop.memberId, member.memberId);
  assert.notEqual(shop.memberId, other.memberId);
  W.phone = async () => phone;
  await http('/member/phone', shop.token, { code: 'verified', shop: true });
  assert.equal((await http('/member/profile', member.token)).phoneAuthorized, true);
  assert.equal((await http('/member/profile', other.token)).phoneAuthorized, false);
});
test('signed-in member invite, employee QR, staff promotion and masked history', async () => {
  const token = S.sign(owner);
  const share = await http('/shop/share?goods=' + gid, token);
  await http('/shop/qr', boss, { staff: 'staff1', image: 'cloud://staff-qr' });
  const { visit } = await http('/shop/visit', '', { link: share.key, goods: gid });
  const home = await http('/shop/home?visit=' + visit);
  assert.match(home.qr, /staff-qr/);
  const info = await http('/shop/referrals', token);
  assert.equal(info.earned, '200');
  assert.equal(info.staff, true);
  assert.ok(info.list.every((i) => i.buyer.includes('****') && !i.sale && !i.phone));
  const promotions = await http('/shop/referrals?kind=staff', boss);
  assert.equal(promotions.total, 1);
  await db.Staff.update({ status: 0 }, { where: { staff_id: 'staff1' } });
  assert.equal((await http('/shop/home?visit=' + visit)).qr, '');
});
test('admin configuration version check and optimistic product edits', async () => {
  const cfg = await http('/shop/config', boss);
  await http('/shop/config', boss, { ...cfg, minutes: 90 });
  await assert.rejects(http('/shop/config', boss, cfg), /设置已更新/);
  const g = (await http('/shop/goods', boss)).list[0];
  await http('/shop/goods', boss, { ...g, online: false });
  await assert.rejects(http('/shop/goods', boss, g), /商品已变更/);
  assert.equal((await http('/shop/catalog')).total, 0);
});
test('multi-SKU failure rolls back every hold and never creates an order', async () => {
  const g = (await http('/shop/goods', boss)).list[0];
  await http('/shop/goods', boss, { ...g, ask: false, online: true });
  const lines = g.skus
    .map((s) => ({ sku: s.id, price: s.price, qty: 1 }))
    .sort((a, b) => a.sku.localeCompare(b.sku));
  lines[1].price = '0.01';
  await assert.rejects(create('multi', { lines }), /价格/);
  assert.equal(await A.Sku.sum('held'), 0);
  assert.equal(await A.Orders.count(), 3);
});
test('buyer and referral ledgers reverse together, repeated full return is harmless', async () => {
  const claim = await M.Claim.findOne({ where: { order_id: 'c' } });
  await tx(async (t) => {
    const account = await V.account(buyer.id, 'd', t);
    await V.post(account, 200n, { type: 'earn', business_key: 'earn:c', order_id: 'c' }, t);
    await M.Binding.create(
      {
        member_id: buyer.id,
        account_id: account.id,
        order_id: 'c',
        snapshot: claim.snapshot,
        awarded: '200',
      },
      { transaction: t },
    );
  });
  const req = await db.SalesReturnRequest.create({ return_id: 'r3', order_id: 'c', status: 'completed' });
  await db.SalesReturnRequestItem.create({ return_id: 'r3', order_item_id: 'c', quantity: 2 });
  for (let i = 0; i < 2; i++) await tx((t) => V.reverseReturn(order('c'), req, t));
  for (const m of [owner, buyer]) assert.equal((await http('/member/points', S.sign(m))).balance, '0');
  assert.equal(await A.Credit.count({ where: { activePhone: phone } }), 0);
});
test('last accepted link wins between two different members, cap is persisted', async () => {
  const newer = await M.Member.create({});
  const invite = await http('/shop/referrals', S.sign(newer));
  const { visit } = await http('/shop/visit', '', { link: invite.key });
  await http('/shop/accept', S.sign(buyer), { visit });
  const cfg = await http('/shop/config', boss);
  await http('/shop/config', boss, { ...cfg, cap: 33 });
  await sell('e');
  assert.equal((await http('/member/points', S.sign(newer))).balance, '33');
  assert.equal((await http('/member/points', S.sign(owner))).balance, '0');
});
// Optional local integration with the independent client projects.
const fs = require('node:fs'),
  path = require('node:path');
const workspace = path.resolve(__dirname, '../../..');
test(
  'mini clients through Koa: browse, share, login, cart, checkout, orders, member invitation',
  {
    skip: !['AnyShop', 'member'].every((p) => fs.existsSync(path.join(workspace, p, 'app.json'))),
  },
  async () => {
    const session = new Map(),
      appState = {},
      toasts = [];
    let instance;
    global.Page = (p) => {
      instance = p;
      p.setData = (patch) => Object.assign(p.data, patch);
    };
    global.getApp = () => appState;
    global.wx = {
      hideShareMenu() {},
      showShareMenu() {},
      navigateTo() {},
      login({ success }) {
        success({ code: 'test-cross-client' });
      },
      showToast({ title }) {
        toasts.push(title);
      },
      getStorageSync: (k) => session.get(k),
      setStorageSync: (k, v) => session.set(k, v),
      removeStorageSync: (k) => session.delete(k),
      async request(o) {
        try {
          const p = new URL(o.url).pathname.split('/api/v1/customer')[1];
          const body = o.method === 'POST' ? o.data : undefined;
          const data = await http(
            p + (!body && o.data ? '?' + new URLSearchParams(o.data) : ''),
            o.header.Authorization.slice(7),
            body,
            { 'idempotency-key': o.header['Idempotency-Key'] },
          );
          o.success({ statusCode: 200, data: { code: 0, data } });
        } catch (e) {
          o.success({ statusCode: e.status || 500, data: { message: e.message } });
        }
      },
    };
    W.login = async (code, shop) => ({
      appid: shop ? 'shop' : 'member',
      openid: code,
      unionid: 'client-test-union',
    });
    const load = (p, project = 'AnyShop') => {
      require(path.join(workspace, project, 'pages', p, 'index.js'));
      return instance;
    };
    try {
      const goods = load('goods');
      await goods.onLoad({ id: gid });
      assert.equal(goods.data.g.title, '测试电脑');
      assert.equal(session.size, 0);
      await goods.prepare();
      assert.ok(goods.onShareAppMessage().path.includes('&link='));
      await goods.add();
      assert.ok(toasts.includes('已加入购物车'), JSON.stringify(toasts));
      const cart = load('cart');
      await cart.load();
      assert.equal(cart.data.quote.total, '10.10');
      cart.buy();
      const checkout = load('checkout');
      await checkout.onLoad();
      assert.equal(checkout.data.quote.total, '10.10');
      checkout.setData({ name: '客户', phone: '13800000008', address: '测试地址', consent: true });
      await checkout.submit();
      assert.equal(checkout.data.result?.state, '待联系', JSON.stringify(toasts));
      const orders = load('orders');
      await orders.load(1);
      const admin = await http('/shop/orders?q=' + checkout.data.result.id, boss);
      assert.equal(admin.list[0].total, orders.data.rows[0].total);
      assert.equal(admin.list[0].phone, orders.data.rows[0].phone);
      const member = load('invite', 'member');
      await member.onLoad({});
      assert.ok(member.onShareAppMessage().path.startsWith('/pages/invite/index?link='));
      assert.equal(member.data.info.memberId, admin.list[0].buyer);
    } finally {
      delete global.Page;
      delete global.getApp;
      delete global.wx;
    }
  },
);
test('address ownership, express and pickup address isolation', async () => {
  const address = await http('/shop/address', S.sign(buyer), { phone, name: '用户', address: '配送地址' });
  await http('/shop/address', S.sign(owner), { remove: address.id });
  assert.equal((await http('/shop/addresses', S.sign(owner))).length, 0);
  assert.equal((await http('/shop/addresses', S.sign(buyer))).length, 1);
  await http('/shop/address', S.sign(buyer), { remove: address.id });
  assert.equal((await http('/shop/addresses', S.sign(buyer))).length, 0);
});
test('anonymous click can identify order source but does not authorize phone or award points', async () => {
  const sender = await M.Member.create({});
  const visitor = await M.Member.create({});
  const before = await A.Credit.count();
  const key = (await http('/shop/share?goods=' + gid, S.sign(sender))).key;
  const { visit } = await http('/shop/visit', '', { link: key, goods: gid });
  await assert.rejects(http('/shop/accept', S.sign(visitor), { visit }), { status: 409 });
  const s = await A.Sku.findOne({ where: { product: 'p2' } });
  const result = await O.create(
    visitor,
    { ...form, visit, lines: [{ sku: s.id, qty: 1, price: '20.00' }] },
    'click-test-123456789',
  );
  const row = await A.Orders.findByPk(result.id);
  assert.equal(row.source, sender.id);
  assert.equal((await A.Visit.findByPk(visit)).accepted, null);
  assert.equal(await A.Credit.count(), before);
  await O.change(result.id, '已取消', 'admin');
});
test('idempotent startup migration preserves published settings and orders', async () => {
  const before = await A.Orders.count();
  await A.migrate();
  assert.equal(await A.Orders.count(), before);
  assert.equal((await A.config()).cap, 33);
});

const preview = (body) => http('/shop/import/preview', boss, body);
const commit = async (row, files = {}) =>
  (
    await http('/shop/import/commit', boss, {
      entries: [{ plan: row.plan, signature: row.signature, files }],
    })
  ).rows[0];
const firstGood = async (body) => {
  const { rows } = await preview(body);
  assert.equal(rows[0].error, undefined);
  return rows[0];
};
const getAA = async () => (await http('/shop/goods?q=PN3', boss)).list[0];
const publish = async (item, online = true) =>
  (
    await http('/shop/publish', boss, {
      targets: [{ id: item.id, version: item.version, code: item.code, online }],
    })
  ).rows[0];
test('two levels, partial validation, actor-bound plans and idempotent commits', async () => {
  const cfg = await http('/shop/config', boss);
  cfg.tree[0].children.push({ name: '小新', enabled: true });
  await http('/shop/config', boss, cfg);
  for (const n of [3, 4, 5, 6, 7]) {
    await db.Product.create({
      product_id: 'p' + n,
      product_code: 'c' + n,
      name: '商品' + n,
      config: 'i5',
      ...active,
    });
    await db.ProductPn.create({ pn_id: 'pn' + n, product_id: 'p' + n, pn_code: 'PN' + n, ...active });
  }
  assert.equal((await http('/shop/pn?pn=pn3', boss)).match.product, 'p3');
  await assert.rejects(http('/shop/export', { roles: ['staff'] }), { status: 403 });
  const { rows, summary } = await preview({
    mode: 'create',
    masters: [
      { code: 'AA', title: '测试', category: '电脑', child: '小新' },
      { code: 'BB', title: '异常', category: '电脑' },
    ],
    variants: [
      { code: 'AA', pn: 'pn3', label: '16G', price: '199', stock: '3', row: 2, note: '黑色' },
      { code: 'AA', pn: 'PN4', label: '32G', price: '299', stock: '1', row: 3 },
      { code: 'BB', pn: 'NONE', row: 4 },
    ],
    paths: ['AA/主图01.jpg', 'AA/PN3.jpg'],
  });
  const row = rows[0];
  assert.equal(row.error, undefined);
  assert.equal(summary.invalid, 1);
  assert.match(rows[1].error, /PN/);
  assert.match((await commit({ ...row, signature: 'bad' })).error, /预览/);
  assert.match((await commit(row)).error, /上传/);
  const files = { 'AA/主图01.jpg': 'cloud://cover', 'AA/PN3.jpg': 'cloud://variant' };
  const result = await commit(row, files);
  assert.ok(result.id, result.error);
  assert.equal((await commit(row, files)).replayed, true);
  assert.equal((await http('/shop/catalog?id=' + result.id)).total, 0);
  const g = await getAA();
  assert.equal(g.code, 'AA');
  assert.equal(g.skus.length, 2);
  assert.equal((await publish(g)).ok, true);
  const pub = (await http('/shop/catalog?id=' + g.id + '&category=电脑&child=小新')).list[0];
  assert.equal(pub.skus[0].note, '黑色');
  assert.match(pub.skus[0].image, /variant/);
  assert.equal(pub.skus[0].pn, undefined);
  assert.equal((await http('/shop/catalog?child=其他')).total, 0);
});
test('price only, concurrent stock, configuration add, image replacement and audit', async () => {
  const price = await firstGood({ mode: 'price', variants: [{ pn: 'PN3', price: '200.01', stock: '80' }] });
  const stale = await firstGood({ mode: 'stock', variants: [{ pn: 'PN3', stock: '10' }] });
  assert.ok((await commit(price)).id);
  assert.match((await commit(stale)).error, /变化/);
  const s = (await getAA()).skus.find((v) => v.pn === 'PN3');
  assert.equal(s.stock, 3);
  assert.equal(s.price, '200.01');
  await A.Sku.update({ held: 1 }, { where: { id: s.id } });
  assert.match(
    (await preview({ mode: 'stock', variants: [{ pn: 'PN3', stock: '0' }] })).rows[0].error,
    /预占/,
  );
  await A.Sku.update({ held: 0 }, { where: { id: s.id } });
  const append = await firstGood({
    mode: 'append',
    variants: [{ code: 'AA', pn: 'PN5', stock: '1', price: '499' }],
  });
  assert.ok((await commit(append)).id);
  const img = await firstGood({ mode: 'images', paths: ['AA/详情01.png'] });
  assert.ok((await commit(img, { 'AA/详情01.png': 'cloud://detail' })).id);
  const g = await getAA();
  assert.equal(g.skus.length, 3);
  assert.deepEqual(g.images, ['cloud://cover']);
  assert.deepEqual(g.detail, ['cloud://detail']);
  const log = (await http('/shop/import/history', boss)).list.find((r) => r.mode === 'price');
  const { entry } = await http('/shop/import/history?id=' + log.id, boss);
  assert.equal(entry.detail.before.skus.find((r) => r.pn === 'PN3').price, '199.00');
  assert.equal((await http('/shop/export', boss)).list.find((r) => r.code === 'AA').skus.length, 3);
});
test('draft auto code, duplicate bindings, rename, hide, block deletion', async () => {
  const body = {
    mode: 'create',
    masters: [{ group: 'X', title: '新品', category: '电脑' }],
    variants: [{ group: 'X', pn: 'PN6', price: 23, stock: 2 }],
  };
  const draft = await firstGood(body);
  assert.ok(draft.missing);
  assert.ok((await commit(draft)).id);
  assert.match((await publish((await http('/shop/goods?q=PN6', boss)).list[0])).error, /主图/);
  assert.match(
    (await preview({ ...body, variants: [...body.variants, ...body.variants] })).rows[0].error,
    /重复/,
  );
  assert.match(
    (await preview({ mode: 'append', variants: [{ code: 'AA', pn: 'PN6', stock: 2, price: 23 }] })).rows[0]
      .error,
    /已关联/,
  );
  const cfg = await http('/shop/config', boss);
  Object.assign(cfg.tree[0].children[0], { name: '轻薄本', enabled: false });
  await http('/shop/config', boss, cfg);
  const g = await getAA();
  assert.equal(g.child, '轻薄本');
  assert.equal((await http('/shop/catalog?id=' + g.id)).total, 0);
  const next = await http('/shop/config', boss);
  next.tree[0].children = [];
  await assert.rejects(http('/shop/config', boss, next), /正在使用/);
  assert.ok((await publish(g, false)).ok);
});

test('invalid image slots, ambiguous groups, stale settings, operator mismatch and disabled PN', async () => {
  const image = async (paths) => (await preview({ mode: 'images', paths })).rows[0].error;
  assert.match(await image(['AA/主图01.jpg', 'AA/主图1.png']), /重复/);
  assert.match(await image(['AA/详情04.webp']), /连续/);
  assert.match(await image(['AA/PN6.jpg']), /没有对应/);
  const ambiguous = await preview({
    mode: 'create',
    masters: [
      { code: 'A', group: 'Z' },
      { code: 'B', group: 'Z' },
    ],
  });
  assert.equal(ambiguous.summary.invalid, 2);
  const body = { mode: 'info', masters: [{ code: 'AA', intro: '更新卖点' }] };
  const row = await firstGood(body);
  const other = await http('/shop/import/commit', { ...boss, staffId: '42' }, { entries: [row] });
  assert.match(other.rows[0].error, /预览/);
  const cfg = await http('/shop/config', boss);
  await http('/shop/config', boss, cfg);
  assert.match((await commit(row)).error, /设置/);
  const info = await firstGood(body);
  assert.ok((await commit(info)).id);
  assert.equal((await getAA()).intro, '更新卖点');
  const stock = await firstGood({ mode: 'stock', variants: [{ pn: 'PN3', stock: '9' }] });
  assert.ok((await commit(stock)).id);
  assert.equal((await getAA()).skus.find((s) => s.pn === 'PN3').stock, 9);
  await db.ProductPn.update({ status: 0 }, { where: { pn_code: 'PN7' } });
  await assert.rejects(http('/shop/pn?pn=PN7', boss), /PN/);
});
test('legacy product retains ID and configuration without inferred PN on repeated migrations', async () => {
  const prev = await getAA();
  await A.Goods.update({ code: null }, { where: { id: prev.id } });
  await A.Sku.update({ pn: null }, { where: { goods: prev.id } });
  await A.migrate();
  await A.migrate();
  const row = (await http('/shop/goods?id=' + prev.id, boss)).list[0];
  assert.equal(row.code, prev.id.toUpperCase());
  assert.ok(row.skus.every((s) => !s.pn));
  assert.equal(row.skus.length, prev.skus.length);
  assert.ok((await http('/shop/goods', boss, row)).id);
});

test('web menus preserve custom sorting, disabled status and revocations on startup', async () => {
  const { ensureWebMenus, hasMenu, visibleMenus } = require('../src/utils/webMenuAccess');
  const admin = { roles: ['admin'], accessibleStoreIds: ['*'] };
  const [before] = await sequelize.query("SELECT * FROM T_MENU WHERE PATH='/customer-ops/referrals'");
  assert.equal(before[0].PARENT_ID, 'parent');
  assert.equal(await hasMenu(admin, '/inventory/thresholds'), true);
  assert.equal(await hasMenu({ roles: ['staff'] }, '/reports/care-credit'), true);
  await sequelize.query("UPDATE T_MENU SET PARENT_ID='parent', SORT_ORDER=33, STATUS=0 WHERE PATH='/inventory/thresholds'");
  await sequelize.query("DELETE FROM T_ROLE_MENU WHERE ROLE_ID='2' AND MENU_ID IN (SELECT MENU_ID FROM T_MENU WHERE PATH='/shop')");
  await ensureWebMenus(sequelize);
  const [rows] = await sequelize.query('SELECT * FROM T_MENU');
  assert.equal(rows.length, 7);
  assert.equal(rows.filter(row => row.PATH === '/fixed-assets').length, 1);
  assert.equal(rows.filter(row => row.PATH === '/sales/sn-bonus').length, 1);
  const thresholds = rows.find(r => r.PATH === '/inventory/thresholds');
  assert.equal(thresholds.SORT_ORDER, 33);
  assert.equal(thresholds.PARENT_ID, 'parent');
  assert.equal(await hasMenu(admin, '/inventory/thresholds'), false);
  await assert.rejects(http('/shop/orders', admin), { status: 403 });
  const menus = rows.map(r => ({path:r.PATH}));
  const scoped = await visibleMenus(menus, { roles: ['operator'], accessibleStoreIds: ['unknown'] });
  assert.deepEqual(scoped.map(m => m.path), [null, '/shop', '/reports/care-credit']);
});

test('shop grants work independently of offline scope, referrals still require all stores and grants expire immediately', async () => {
  const shop = { staffId: '30', roles: ['operator'], accessibleStoreIds: ['*'] };
  const referral = { staffId: '40', roles: ['referrer'], accessibleStoreIds: ['*'] };
  await assert.rejects(http('/shop/orders', shop), { status: 403 });
  await sequelize.query("INSERT INTO T_ROLE_MENU SELECT '3', MENU_ID FROM T_MENU WHERE PATH='/shop'");
  await sequelize.query("INSERT INTO T_ROLE_MENU SELECT '4', MENU_ID FROM T_MENU WHERE PATH='/customer-ops/referrals'");
  const scoped = { ...shop, roles: ['manager', 'operator', 'referrer'], accessibleStoreIds: ['s'] };
  await db.Store.create({ store_id: 'other', name: '另一家门店', distributor_id: 'd', ...active });
  await http('/shop/orders', scoped);
  await http('/shop/overview', scoped);
  await http('/shop/goods', scoped);
  await assert.rejects(http('/shop/referrals', scoped), { status: 403 });
  await assert.rejects(http('/shop/referral-rules', scoped, {}), { status: 403 });
  const settings = await http('/shop/config', scoped);
  assert.equal('rate' in settings, false);
  const previous = await http('/shop/referral-rules', referral);
  const { options, ...payload } = settings;
  await http('/shop/config', scoped, { ...payload, rate: previous.rate + 1 });
  assert.equal((await http('/shop/referral-rules', referral)).rate, previous.rate);
  assert.deepEqual(scoped.accessibleStoreIds, ['s']);
  await assert.rejects(http('/shop/referrals', shop), { status: 403 });
  await assert.rejects(http('/shop/referral-rules', shop, {}), { status: 403 });
  await assert.rejects(http('/shop/config', referral), { status: 403 });
  await assert.rejects(http('/shop/goods', referral, {}), { status: 403 });
  await assert.rejects(http('/shop/qr', referral), { status: 403 });
  await http('/shop/orders', shop);
  await http('/shop/referrals', referral);
  const both = { ...shop, roles: ['operator','referrer'] };
  await http('/shop/referrals', both);
  const cfg = await http('/shop/config', shop);
  assert.equal('cap' in cfg, false);
  const initial = await http('/shop/referral-rules', referral);
  await http('/shop/config', shop, { ...cfg, cap: initial.cap + 1 });
  const rules = await http('/shop/referral-rules', referral);
  assert.equal(rules.cap, initial.cap);
  await http('/shop/referral-rules', referral, { ...rules, cap: rules.cap + 1, minutes: 999 });
  assert.equal((await http('/shop/config', shop)).minutes, cfg.minutes);
  assert.equal((await http('/shop/referral-rules', referral)).cap, initial.cap + 1);
  await assert.rejects(http('/shop/referral-rules', referral, rules), /设置已更新/);
  await sequelize.query("DELETE FROM T_ROLE_MENU WHERE ROLE_ID='4'");
  await assert.rejects(http('/shop/referrals', both), { status: 403 });
  await http('/shop/orders', both);
});

test('system menu tree can move, grant and revoke a shop page using existing APIs', async () => {
  const model = (tableName, keys, fields) => sequelize.define(tableName, Object.fromEntries(fields.map(key =>
    [key, { field: key.toUpperCase(), type: ['status','sort_order'].includes(key) ? D.INTEGER : D.STRING,
      primaryKey: keys.includes(key) }])), { tableName, timestamps: false });
  db.Menu = model('T_MENU', ['menu_id'], ['menu_id','menu_code','name','parent_id','menu_type','path','icon','sort_order','status']);
  db.Role = model('T_ROLE', ['role_id'], ['role_id','role_code','status']);
  db.RoleMenu = model('T_ROLE_MENU', ['role_id','menu_id'], ['role_id','menu_id']);
  const system = require('../src/modules/system/controller');
  const ctx = { query: {}, params: { roleId: '4' }, request: { body: {} },
    throw(status, message) { throw Object.assign(new Error(message), { status }); } };
  await system.getMenus(ctx);
  const menu = ctx.body.data.find(row => row.path === '/shop');
  assert.equal(menu.name, '商城管理');
  const thresholds = await db.Menu.findOne({ where: { path: '/inventory/thresholds' } });
  await thresholds.update({ status: 1 });
  ctx.request.body.menuIds = [thresholds.menu_id];
  await assert.rejects(system.assignMenus(ctx), { status: 400 });
  ctx.request.body.menuIds = [menu.menuId];
  await system.assignMenus(ctx);
  ctx.request.body.items = [{ menuId: menu.menuId, parentId: 'parent', sortOrder: 88 }];
  await system.reorderMenus(ctx);
  await require('../src/utils/webMenuAccess').ensureWebMenus(sequelize);
  await system.getMenus(ctx);
  const parent = ctx.body.data.find(row => row.menuId === 'parent');
  assert.equal(parent.children.find(row => row.menuId === menu.menuId).sortOrder, 88);
  await system.getRoleMenus(ctx);
  assert.deepEqual(ctx.body.data, [menu.menuId]);
  const user = { roles: ['referrer'], accessibleStoreIds: ['*'] };
  await http('/shop/orders', user);
  ctx.request.body.menuIds = [];
  await system.assignMenus(ctx);
  await assert.rejects(http('/shop/orders', user), { status: 403 });
});
