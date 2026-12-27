const { DataTypes: T } = require('sequelize')
const { sequelize } = require('../../models')

const required = type => ({ type, allowNull: false })
const Asset = sequelize.define('FixedAsset', {
  code: { type: T.STRING(40), primaryKey: true },
  kind: required(T.STRING(16)),
  category: required(T.STRING(64)),
  name: required(T.STRING(120)),
  model: T.STRING(120),
  sn: T.STRING(100),
  storeId: required(T.STRING(32)),
  siteId: required(T.STRING(32)),
  place: T.STRING(100),
  keeperId: T.STRING(32),
  keeper: T.STRING(64),
  bought: required(T.DATEONLY),
  cost: required(T.DECIMAL(14, 2)),
  supplier: T.STRING(120),
  remark: T.STRING(500),
  files: T.JSON,
  status: required(T.STRING(12)),
  revision: required(T.INTEGER),
  pending: T.JSON,
  moved: { type: T.BOOLEAN, defaultValue: false },
  deleted: { type: T.BOOLEAN, defaultValue: false }
}, {
  tableName: 'T_FIXED_ASSET', timestamps: false,
  indexes: [{ fields: ['storeId', 'deleted', 'status'] }, { fields: ['keeperId'] }, { fields: ['sn'] }]
})
const Event = sequelize.define('FixedAssetEvent', {
  id: { type: T.BIGINT, autoIncrement: true, primaryKey: true },
  code: required(T.STRING(40)),
  action: required(T.STRING(16)),
  actorId: required(T.STRING(32)),
  actor: required(T.STRING(64)),
  time: { type: T.DATE, defaultValue: T.NOW },
  reason: T.STRING(500),
  snapshot: required(T.JSON)
}, { tableName: 'T_FIXED_ASSET_EVENT', timestamps: false, indexes: [{ fields: ['code', 'id'] }] })

// Only create missing tables. Never alter or recreate an existing ledger.
async function ensureTables() {
  await Asset.sync()
  await Event.sync()
}
module.exports = { Asset, Event, ensureTables }
