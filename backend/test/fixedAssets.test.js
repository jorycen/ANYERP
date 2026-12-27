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
  Store: table('Store', { ...fields, store_id: pk, distributor_id: D.STRING }),
  Location: table('Location', { name: D.STRING, store_id: D.STRING, status: D.INTEGER }),
  Staff: table('Staff', { ...fields, staff_id: { type: D.STRING, primaryKey: true }, store_id: D.STRING })
}
isolate('../src/models', db)
const { Asset, Event, ensureTables } = require('../src/modules/fixedAssets/models')
const api = require('../src/modules/fixedAssets/service')
const { importFile, workbook } = require('../src/modules/fixedAssets/workbook')
const XLSX = require('xlsx')
const user = { staffId: '10', name: '财务甲', roles: ['finance'], accessibleStoreIds: ['a','b','c'] }
const data = { storeId: 'a', siteId: 'b', name: '办公电脑', category: '电子设备', cost: '1350.50',
  kind: '固定资产', keeperId: '10', bought: '2026-12-01', status: '使用中', sn: 'SN-1' }
let s
const add = (values = data) => sequelize.transaction(t => api.create(s, values, t))
test.before(async () => {
  await sequelize.sync()
  await ensureTables()
  await db.Store.bulkCreate(['a','b','c'].map(id => ({ ...active, store_id: id, name: id === 'b' ? '直营仓' : id, distributor_id: id === 'c' ? '2' : '1' })))
  await db.Staff.create({ ...active, staff_id: '10', name: '员工甲', store_id: 'a' })
  s = await api.scope(user)
})
test.beforeEach(async () => {
  await Event.destroy({ where: {} })
  await Asset.destroy({ where: {} })
})
test.after(() => sequelize.close())
test('两类分账，按存放门店汇总与导出一致', async () => {
  await add()
  await add({ ...data, cost: '21.50', kind: '低值易耗品', name: '鼠标' })
  const result = await api.list(s, { group: 'site' })
  assert.equal(result.total, 2)
  assert.equal(Number(result.amount), 1372)
  assert.equal(result.groups[0].name, '直营仓')
  const rows = await api.list(s, { kind: '低值易耗品' }, true)
  const book = XLSX.read(await workbook(s, rows))
  const values = XLSX.utils.sheet_to_json(book.Sheets['资产台账'])
  assert.equal(values.length, 1)
  assert.equal(values[0]['原值（元）'], 21.5)
})
test('调拨不换编号，重复提交、跨经销商、已报废修改被拒绝', async () => {
  const code = await add()
  const change = (action, patch) => api.change(s, code, action, { revision: 1, reason: '调店', ...patch })
  await assert.rejects(change('调拨', { storeId: 'c' }), /经销商/)
  await change('调拨', { storeId: 'b' })
  await assert.rejects(change('调拨', { storeId: 'b' }), /刷新/)
  await assert.rejects(change('删除', { revision: 2 }), /误建档/)
  await change('报废', { revision: 2 })
  await assert.rejects(change('编辑', { revision: 3 }), /已报废/)
  const log = await api.history(s, code)
  assert.deepEqual(log.map(x => x.action), ['报废', '调拨', '建档'])
  assert.equal(log[1].snapshot.storeId, 'b')
})
test('员工只看本人，店长只申请，财务退回后待处理清空', async () => {
  const code = await add()
  const staff = await api.scope({ ...user, roles: ['staff'] })
  assert.equal((await api.list(staff, {})).list[0].cost, undefined)
  const other = await api.scope({ ...user, roles: ['clerk'], staffId: '11' })
  assert.equal((await api.list(other, {})).total, 0)
  const manager = await api.scope({ ...user, roles: ['manager'] })
  await assert.rejects(api.create(manager, data), /财务/)
  await assert.rejects(api.change(manager, code, '报废', {}), /权限/)
  await api.change(manager, code, '申请', { type: '报废', reason: '损坏', revision: 1 })
  assert.equal((await api.list(s, { pending: '1' })).total, 1)
  await api.change(s, code, '退回', { revision: 2, reason: '先维修' })
  assert.equal((await api.list(s, { pending: '1' })).total, 0)
})
test('门店越权、无门店、无效金额和日期均受限', async () => {
  const code = await add()
  const empty = await api.scope({ ...user, accessibleStoreIds: [] })
  assert.equal((await api.list(empty, {})).total, 0)
  await assert.rejects(api.history(empty, code), /无权限/)
  await assert.rejects(api.list(empty, { storeId: 'a' }), /无权/)
  await assert.rejects(api.change(empty, code, '删除', { revision: 1 }), /无权限/)
  for (const patch of [{ cost: '' }, { cost: '-1' }, { cost: '1.001' }, { bought: '2026-02-30' }, { keeperId: '99' }, { storeId: 'x' }]) {
    await assert.rejects(add({ ...data, ...patch }))
  }
})
test('误建档删除仍留痕，修改后不能直接删除', async () => {
  const code = await add()
  await api.change(s, code, '删除', { revision: 1, reason: '重录' })
  assert.equal((await api.list(s, {})).total, 0)
  assert.equal((await api.list(s, { deleted: '1' })).total, 1)
  assert.equal((await api.history(s, code))[0].action, '删除')
  const next = await add()
  await api.change(s, next, '编辑', { ...data, revision: 1, cost: '123' })
  await assert.rejects(api.change(s, next, '删除', { revision: 2, reason: '测试' }), /误建档/)
})
test('真实 Excel 模板回读，错误行回滚整批及日志', async () => {
  const book = XLSX.read(await workbook(s))
  const sheet = book.Sheets['批量建档']
  const row = ['低值易耗品','办公用品','鼠标','a','直营仓','货架','员工甲','2026-12-01',20,'闲置']
  XLSX.utils.sheet_add_aoa(sheet, [row, [...row.slice(0,8), -5, '闲置']], { origin: 'A2' })
  const buffer = () => XLSX.write(book, { type: 'buffer', bookType: 'xlsx' })
  await assert.rejects(importFile(s, buffer()), /第3行/)
  assert.equal(await Asset.count(), 0)
  assert.equal(await Event.count(), 0)
  XLSX.utils.sheet_add_aoa(sheet, [[45]], { origin: 'I3' })
  assert.equal((await importFile(s, buffer())).count, 2)
  assert.equal(await Event.count(), 2)
})


test('菜单授权、接口挂载、撤权与重新初始化', async () => {
  for (const statement of [
    'CREATE TABLE T_MENU (MENU_ID TEXT, MENU_CODE TEXT, NAME TEXT, PARENT_ID TEXT, MENU_TYPE TEXT, PATH TEXT, ICON TEXT, SORT_ORDER INT, STATUS INT)',
    'CREATE TABLE T_ROLE_MENU (ROLE_ID TEXT, MENU_ID TEXT)',
    'CREATE TABLE T_ROLE (ROLE_ID TEXT, ROLE_CODE TEXT, STATUS INT)',
    "INSERT INTO T_ROLE VALUES ('r1','finance',1),('r2','staff',1)"
  ]) await sequelize.query(statement)
  const menus = require('../src/utils/webMenuAccess')
  await menus.ensureWebMenus(sequelize)
  const Router = require('koa-router')
  const root = new Router({ prefix: '/api/v1' })
  root.use('/fixed-assets', require('../src/modules/fixedAssets/routes').routes())
  const call = async (method, path, body = {}, identity = user) => {
    const ctx = { method, path: '/api/v1/fixed-assets/' + path, request: { body }, state: { user: identity },
      response: { get: () => '' }, query: {}, throw(status, msg) { throw Object.assign(new Error(msg), { status }) } }
    await require('../src/middleware/responseFormatter').responseFormatter(ctx, () => root.routes()(ctx, async () => {}))
    return ctx.body
  }
  const res = await call('POST', 'create', data)
  assert.equal(res.code, 0)
  assert.match(res.data.assetCode, /^ZC/)
  const result = await call('GET', 'list')
  assert.equal(result.data.total, 1)
  const log = await call('GET', res.data.assetCode + '/history')
  assert.equal(typeof log.data[0].time, 'string')
  await assert.rejects(call('POST', 'create', data, { ...user, roles: ['staff'] }), { status: 403 })
  await sequelize.query("DELETE FROM T_ROLE_MENU WHERE ROLE_ID='r1'")
  await menus.ensureWebMenus(sequelize)
  await assert.rejects(call('GET', 'list'), { status: 403 })
})
test('汇总和导出按同一条件跨页，空门店不会返回数据', async () => {
  for (let i = 0; i < 21; i++) await add({ ...data, cost: '10', name: '办公椅' + i })
  await add()
  const q = { page: 2, keyword: '办公椅', storeId: 'a', siteId: 'b' }
  const page = await api.list(s, q)
  assert.equal(page.list.length, 1)
  assert.equal(page.total, 21)
  assert.equal(Number(page.amount), 210)
  assert.equal((await api.list(s, q, true)).length, 21)
  assert.equal((await api.list(s, { storeId: 'b' })).total, 0)
})


test('导入读取 Excel 原始金额，日期序列按工作簿转换', async () => {
  const book = XLSX.read(await workbook(s))
  const sheet = book.Sheets['批量建档']
  XLSX.utils.sheet_add_aoa(sheet, [['固定资产','电子设备','电脑','a','','','','',1000.129,'闲置']], { origin: 'A2' })
  sheet.H2 = { t: 'n', v: 46023, z: 'm/d/yy' }
  sheet.I2.z = '#,##0.00'
  const input = () => XLSX.write(book, { type: 'buffer', bookType: 'xlsx' })
  await assert.rejects(importFile(s, input()), /原值/)
  sheet.I2.v = 1000.12
  await importFile(s, input())
  const row = await Asset.findOne()
  assert.equal(Number(row.cost), 1000.12)
  assert.equal(row.bought, '2026-01-01')
})
