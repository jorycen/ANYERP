const { randomUUID } = require('node:crypto')
const { Op, fn, col } = require('sequelize')
const { Store, Staff, Location, sequelize } = require('../../models')
const { canViewAssets } = require('../../utils/webMenuAccess')
const { Asset, Event } = require('./models')

const kinds = ['固定资产', '低值易耗品']
const statuses = ['使用中', '闲置', '维修', '已报废']
const defaults = ['电子设备', '办公家具', '门店设备', '安防设备', '电器设备', '办公用品', '其他']
function check(ok, message, status = 400) {
  if (!ok) throw Object.assign(new Error(message), { status, expose: true })
}
function text(value, length, label, required = false) {
  const v = String(value ?? '').trim()
  check(!required || v, label + '不能为空')
  check(v.length <= length, label + '过长')
  return v
}
function permissions(user) {
  const has = (...roles) => user.roles.some(r => roles.includes(r))
  const finance = has('finance', 'admin', 'boss')
  const manager = has('manager', 'store_manager', 'store_admin')
  check(canViewAssets(user.roles), '无资产访问权限', 403)
  return { finance, manager, own: !finance && !manager }
}

async function scope(user) {
  const rights = permissions(user)
  const ids = user.accessibleStoreIds || []
  const where = { is_deleted: 0, status: 1 }
  if (!ids.includes('*')) where.store_id = { [Op.in]: ids }
  const stores = await Store.findAll({ where, attributes: ['store_id', 'name', 'distributor_id'], raw: true, order: [['name', 'ASC']] })
  const byId = new Map(stores.map(s => [String(s.store_id), s]))
  const base = { storeId: { [Op.in]: [...byId.keys()] } }
  if (rights.own) base.keeperId = String(user.staffId)
  return { user, ...rights, stores, byId, base }
}

function conditions(s, q) {
  const where = { ...s.base, deleted: false }
  if (q.storeId) {
    check(s.byId.has(q.storeId), '无权查询该门店', 403)
    where.storeId = q.storeId
  }
  for (const key of ['kind', 'category', 'status']) if (q[key]) where[key] = String(q[key])
  if (q.deleted === '1') {
    check(s.finance, '无权查询已删除资产', 403)
    where.deleted = true
  }
  if (q.siteId) {
    check(s.byId.has(q.siteId), '无权查询该存放门店', 403)
    where.siteId = q.siteId
  }
  if (q.pending === '1') {
    check(!s.own, '无权查看待处理申请', 403)
    where.pending = { [Op.ne]: null }
  }
  const keyword = text(q.keyword, 120, '关键词')
  if (keyword) where[Op.or] = ['code', 'name', 'model', 'sn', 'keeper', 'place'].map(key => ({
    [key]: { [Op.like]: '%' + keyword + '%' }
  }))
  return where
}
function present(row, s) {
  const data = row.toJSON ? row.toJSON() : { ...row }
  data.store = s.byId.get(data.storeId)?.name
  data.site = s.byId.get(data.siteId)?.name || '其他门店'
  data.canDelete = s.finance && !data.deleted && !data.moved && data.revision === 1
  if (!s.finance) {
    for (const key of ['cost', 'supplier', 'files', 'remark']) delete data[key]
    if (s.own) delete data.pending
  }
  return data
}
async function list(s, q, exporting = false) {
  const where = conditions(s, q)
  const page = Math.max(1, parseInt(q.page, 10) || 1)
  const options = { where, order: [['bought', 'DESC'], ['code', 'DESC']] }
  if (exporting) return (await Asset.findAll(options)).map(row => present(row, s))
  const group = { store: 'storeId', site: 'siteId', place: 'place', category: 'category', status: 'status', kind: 'kind' }[q.group || 'store']
  check(typeof group === 'string', '汇总类型错误')
  const sums = [[fn('COUNT', col('code')), 'count']]
  if (s.finance) sums.push([fn('SUM', col('cost')), 'amount'])
  return sequelize.transaction(async transaction => {
    const rows = await Asset.findAll({ ...options, limit: 20, offset: (page - 1) * 20, transaction })
    const [total] = await Asset.findAll({ where, attributes: sums, raw: true, transaction })
    const groups = await Asset.findAll({ where, attributes: [group, ...sums], group: [group], raw: true, transaction })
    return { list: rows.map(row => present(row, s)), total: Number(total.count), amount: total.amount,
      groups: groups.map(g => ({ name: ['storeId', 'siteId'].includes(group) ? s.byId.get(g[group])?.name || '其他门店' : g[group] || '未填写', count: Number(g.count), amount: g.amount })) }
  })
}
async function options(s) {
  const categories = await Asset.findAll({ where: s.base, attributes: ['category'], group: ['category'], raw: true })
  const locations = s.finance ? await Location.findAll({ where: { store_id: [...s.byId.keys()], status: 1 }, attributes: ['store_id', 'name'], raw: true }) : []
  const staff = s.finance ? await Staff.findAll({
    where: { store_id: [...s.byId.keys()], is_deleted: 0, status: 1 },
    attributes: ['staff_id', 'name', 'store_id'], raw: true, order: [['name', 'ASC']]
  }) : []
  return { finance: s.finance, manager: s.manager, own: s.own, stores: s.stores.map(x => ({ id: x.store_id, name: x.name })),
    staffByStore: Object.fromEntries(s.stores.map(store => [store.store_id, staff.filter(x => x.store_id === store.store_id).map(x => ({ id: String(x.staff_id), name: x.name }))])),
    places: Object.fromEntries(s.stores.map(store => [store.store_id, locations.filter(x => x.store_id === store.store_id).map(x => x.name)])),
    staff: staff.map(x => ({ id: String(x.staff_id), name: x.name, storeId: x.store_id })),
    categories: [...new Set([...defaults, ...categories.map(x => x.category)])], kinds, statuses, editStatuses: statuses.slice(0, 3) }
}
function destination(s, storeId, siteId) {
  const store = s.byId.get(storeId)
  const site = s.byId.get(siteId)
  check(store && site, '归属或存放门店无权限', 403)
  check(store.distributor_id === site.distributor_id, '不支持跨经销商存放')
}
async function custody(s, data, transaction) {
  const storeId = String(data.storeId || '')
  const siteId = String(data.siteId || storeId)
  destination(s, storeId, siteId)
  const keeperId = text(data.keeperId, 32, '保管人')
  let keeper = ''
  if (keeperId) {
    check(/^\d+$/.test(keeperId), '保管人编号不正确')
    const staff = await Staff.findOne({ where: { staff_id: keeperId, store_id: storeId, status: 1, is_deleted: 0 }, transaction })
    check(staff, '保管人须为归属门店的在职员工')
    keeper = staff.name
  }
  return { storeId, siteId, place: text(data.place, 100, '具体位置'), keeperId, keeper }
}
async function fields(s, data, transaction) {
  check(kinds.includes(data.kind), '请选择管理类别')
  check(statuses.slice(0, 3).includes(data.status), '请选择有效使用状态')
  const cost = text(data.cost, 15, '原值', true)
  check(/^(0|[1-9]\d{0,11})(\.\d{1,2})?$/.test(cost), '原值应为非负金额，最多两位小数')
  const bought = text(data.bought, 10, '购入日期', true)
  check(/^[1-9]\d{3}-\d{2}-\d{2}$/.test(bought) && !isNaN(Date.parse(bought)) &&
    new Date(bought).toISOString().slice(0, 10) === bought, '购入日期应为有效的年-月-日')
  const files = data.files ?? []
  check(Array.isArray(files) && files.length <= 6 && files.every(x => typeof x === 'string' &&
    x.length <= 1024 && /^(cloud:\/\/|https:\/\/|\/uploads\/)/.test(x)), '附件无效或超过6个')
  return { ...await custody(s, data, transaction), kind: data.kind, category: text(data.category, 64, '分类', true),
    name: text(data.name, 120, '资产名称', true), sn: text(data.sn, 100, 'SN'), model: text(data.model, 120, '型号'),
    supplier: text(data.supplier, 120, '供应商'), remark: text(data.remark, 500, '备注'), status: data.status, cost, bought, files }
}

async function log(s, asset, action, reason, transaction) {
  const snapshot = present(asset, { ...s, finance: true })
  await Event.create({ code: asset.code, action, actorId: String(s.user.staffId), actor: s.user.name, reason, snapshot }, { transaction })
}
async function create(s, data, transaction, action = '建档') {
  check(s.finance, '仅财务和管理人员可建档', 403)
  const values = await fields(s, data, transaction)
  const code = 'ZC' + randomUUID().replaceAll('-', '').slice(0, 16).toUpperCase()
  const asset = await Asset.create({ ...values, code, revision: 1 }, { transaction })
  await log(s, asset, action, '', transaction)
  return code
}
async function change(s, code, action, data) {
  check(s.finance || (s.manager && action === '申请'), '无操作权限', 403)
  return sequelize.transaction(async transaction => {
    const asset = await Asset.findOne({ where: { ...s.base, code, deleted: false }, transaction, lock: transaction.LOCK.UPDATE })
    check(asset, '资产不存在或无权限', 404)
    check(asset.revision === data.revision, '资产已变更，请刷新后重试', 409)
    check(asset.status !== '已报废', '已报废资产不能再变更', 409)
    const reason = text(data.reason, 500, '原因', action !== '编辑')
    const patch = { revision: asset.revision + 1 }
    if (asset.pending) {
      check(action === '退回' || action === asset.pending.type, '请先处理已有申请', 409)
      patch.pending = null
    }
    if (action === '编辑') {
      check(data.storeId === asset.storeId, '变更归属请使用调拨')
      Object.assign(patch, await fields(s, data, transaction))
    } else if (action === '调拨') {
      check(data.storeId !== asset.storeId, '请选择不同的调入门店')
      check(s.byId.get(asset.storeId).distributor_id === s.byId.get(data.storeId)?.distributor_id, '仅限同一经销商授权门店调拨', 403)
      Object.assign(patch, await custody(s, data, transaction), { moved: true })
    } else if (action === '报废') {
      patch.status = '已报废'
    } else if (action === '删除') {
      check(!asset.moved && asset.revision === 1, '仅允许删除无后续记录的误建档资产', 409)
      patch.deleted = true
    } else if (action === '申请') {
      check(['调拨', '报废'].includes(data.type), '申请类型不正确')
      patch.pending = { type: data.type, reason, actor: s.user.name }
    } else {
      check(action === '退回' && asset.pending, '无效操作')
    }
    await asset.update(patch, { transaction })
    await log(s, asset, action, reason, transaction)
    return { code, revision: asset.revision }
  })
}
async function history(s, code) {
  check(s.finance, '无权查看变更历史', 403)
  check(await Asset.findOne({ where: { ...s.base, code } }), '资产不存在或无权限', 404)
  const rows = await Event.findAll({ where: { code }, order: [['id', 'DESC']] })
  return rows.filter(row => s.byId.has(row.snapshot.storeId)).map(row => row.toJSON())
}
module.exports = { check, permissions, scope, conditions, list, present, options, create, change, history, fields }
