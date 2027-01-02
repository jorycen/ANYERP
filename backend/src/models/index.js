/**
 * 模型索引 - Sequelize 模型定义
 */
const { DataTypes } = require('sequelize');
const { sequelize } = require('../config/database');

// ----------------------------------------
// 组织架构模型
// ----------------------------------------

// 区域
const Region = sequelize.define('Region', {
  region_id: { type: DataTypes.STRING(32), primaryKey: true },
  region_code: { type: DataTypes.STRING(32), unique: true, allowNull: false },
  name: { type: DataTypes.STRING(128), allowNull: false },
  sort_order: { type: DataTypes.INTEGER, defaultValue: 0 },
  status: { type: DataTypes.TINYINT, defaultValue: 1 }
}, { tableName: 'T_REGION', timestamps: false });

// 经销商
const Distributor = sequelize.define('Distributor', {
  distributor_id: { type: DataTypes.STRING(32), primaryKey: true },
  region_id: { type: DataTypes.STRING(32) },
  name: { type: DataTypes.STRING(255), allowNull: false },
  equity_ratio: { type: DataTypes.DECIMAL(5, 2) },
  phone: { type: DataTypes.STRING(32) },
  address: { type: DataTypes.STRING(512) },
  status: { type: DataTypes.TINYINT, defaultValue: 1 },
  is_deleted: { type: DataTypes.TINYINT(1), defaultValue: 0 }
}, { tableName: 'T_DISTRIBUTOR', timestamps: false });

// 门店
const Store = sequelize.define('Store', {
  store_id: { type: DataTypes.STRING(32), primaryKey: true },
  distributor_id: { type: DataTypes.STRING(32) },
  region_id: { type: DataTypes.STRING(32) },
  manager_staff_id: { type: DataTypes.BIGINT(20), comment: '门店店长员工ID' },
  name: { type: DataTypes.STRING(255), allowNull: false },
  address: { type: DataTypes.STRING(512) },
  phone: { type: DataTypes.STRING(32) },
  status: { type: DataTypes.TINYINT, defaultValue: 1 },
  is_deleted: { type: DataTypes.TINYINT(1), defaultValue: 0 }
}, { tableName: 'T_STORE', timestamps: false });

// 员工
const Staff = sequelize.define('Staff', {
  staff_id: { type: DataTypes.BIGINT(20), primaryKey: true, autoIncrement: true },
  distributor_id: { type: DataTypes.STRING(32), allowNull: false },
  store_id: { type: DataTypes.STRING(32) },
  supervisor_staff_id: { type: DataTypes.BIGINT(20), comment: '直属上级员工ID' },
  is_backend_account: { type: DataTypes.TINYINT, allowNull: false, defaultValue: 0 },
  performance_identity: { type: DataTypes.STRING(16), allowNull: true },
  region_id: { type: DataTypes.STRING(32) },
  name: { type: DataTypes.STRING(64), allowNull: false },
  phone: { type: DataTypes.STRING(32), allowNull: false, unique: true },
  password_hash: { type: DataTypes.STRING(128) },
  role_code: { type: DataTypes.STRING(32), defaultValue: 'staff' },
  status: { type: DataTypes.TINYINT, defaultValue: 1 },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  update_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  is_deleted: { type: DataTypes.TINYINT(1), defaultValue: 0 }
}, { tableName: 'T_STAFF', timestamps: false });

// ----------------------------------------
// 权限模型
// ----------------------------------------

// 菜单
const Menu = sequelize.define('Menu', {
  menu_id: { type: DataTypes.STRING(32), primaryKey: true },
  menu_code: { type: DataTypes.STRING(64), unique: true, allowNull: false },
  name: { type: DataTypes.STRING(128), allowNull: false },
  parent_id: { type: DataTypes.STRING(32) },
  menu_type: { type: DataTypes.STRING(16) },
  path: { type: DataTypes.STRING(256) },
  icon: { type: DataTypes.STRING(64) },
  sort_order: { type: DataTypes.INTEGER, defaultValue: 0 },
  status: { type: DataTypes.TINYINT, defaultValue: 1 }
}, { tableName: 'T_MENU', timestamps: false });

// 角色
const Role = sequelize.define('Role', {
  role_id: { type: DataTypes.STRING(32), primaryKey: true },
  role_code: { type: DataTypes.STRING(64), unique: true, allowNull: false },
  name: { type: DataTypes.STRING(128), allowNull: false },
  description: { type: DataTypes.STRING(512) },
  is_system: { type: DataTypes.TINYINT(1), defaultValue: 0 },
  status: { type: DataTypes.TINYINT, defaultValue: 1 }
}, { tableName: 'T_ROLE', timestamps: false });

// 角色菜单关联
const RoleMenu = sequelize.define('RoleMenu', {
  id: { type: DataTypes.BIGINT(20), primaryKey: true, autoIncrement: true },
  role_id: { type: DataTypes.STRING(32), allowNull: false },
  menu_id: { type: DataTypes.STRING(32), allowNull: false }
}, { tableName: 'T_ROLE_MENU', timestamps: false });

// 员工角色关联
const StaffRole = sequelize.define('StaffRole', {
  id: { type: DataTypes.BIGINT(20), primaryKey: true, autoIncrement: true },
  staff_id: { type: DataTypes.BIGINT(20), allowNull: false },
  role_id: { type: DataTypes.STRING(32), allowNull: false }
}, { tableName: 'T_STAFF_ROLE', timestamps: false });

// 员工门店权限。门店范围必须精确到门店，不能复用区域权限代替。
const StaffStorePermission = sequelize.define('StaffStorePermission', {
  id: { type: DataTypes.BIGINT(20), primaryKey: true, autoIncrement: true },
  staff_id: { type: DataTypes.BIGINT(20), allowNull: false },
  store_id: { type: DataTypes.STRING(32), allowNull: false },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_STAFF_STORE_PERMISSION', timestamps: false });

// 员工可操作的经销商范围。店员/店长通常只有一条，中台账号可以有多条。
const StaffDistributorPermission = sequelize.define('StaffDistributorPermission', {
  id: { type: DataTypes.BIGINT(20), primaryKey: true, autoIncrement: true },
  staff_id: { type: DataTypes.BIGINT(20), allowNull: false },
  distributor_id: { type: DataTypes.STRING(32), allowNull: false },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_STAFF_DISTRIBUTOR_PERMISSION', timestamps: false });

// 区域权限
const RegionPermission = sequelize.define('RegionPermission', {
  id: { type: DataTypes.BIGINT(20), primaryKey: true, autoIncrement: true },
  staff_id: { type: DataTypes.STRING(32), allowNull: false },
  region_code: { type: DataTypes.STRING(32), allowNull: false },
  can_view: { type: DataTypes.TINYINT(1), defaultValue: 1 },
  can_manage: { type: DataTypes.TINYINT(1), defaultValue: 0 }
}, { tableName: 'T_REGION_PERMISSION', timestamps: false });

// ----------------------------------------
// 商品模型
// ----------------------------------------

// 商品主表（仅基础信息，不含价格和编码）
const Product = sequelize.define('Product', {
  product_id: { type: DataTypes.STRING(32), primaryKey: true },
  product_code: { type: DataTypes.STRING(32), unique: true, allowNull: false },
  name: { type: DataTypes.STRING(255), allowNull: false },
  category: { type: DataTypes.STRING(128), allowNull: true, comment: '商品分类（一级分类维度）' },
  category_id: { type: DataTypes.STRING(32), allowNull: true, comment: '选中的商品分类节点，可为空' },
  category_path_legacy: { type: DataTypes.STRING(512), allowNull: true, comment: '历史分类路径，仅用于兼容追溯' },
  config: { type: DataTypes.STRING(512), allowNull: true, comment: '厂商商品名称' },
  manufacturer_code: { type: DataTypes.STRING(512), allowNull: true, comment: '厂商编码' },
  need_sn: { type: DataTypes.TINYINT(1), defaultValue: 0 },
  need_imei: { type: DataTypes.TINYINT(1), defaultValue: 0 },
  unit: { type: DataTypes.STRING(16), defaultValue: '台' },
  specs_json: { type: DataTypes.JSON, allowNull: true },
  brand: { type: DataTypes.STRING(64), allowNull: true, comment: '品牌' },
  series: { type: DataTypes.STRING(64), allowNull: true, comment: '系列' },
  model: { type: DataTypes.STRING(64), allowNull: true, comment: '型号' },
  processor: { type: DataTypes.STRING(64), allowNull: true, comment: '处理器' },
  memory: { type: DataTypes.STRING(32), allowNull: true, comment: '内存' },
  storage: { type: DataTypes.STRING(32), allowNull: true, comment: '存储' },
  color: { type: DataTypes.STRING(32), allowNull: true, comment: '颜色' },
  gpu: { type: DataTypes.STRING(64), allowNull: true, comment: '显卡/GPU' },
  accessory_type: { type: DataTypes.STRING(64), allowNull: true, comment: '配件类别' },
  extras: { type: DataTypes.TEXT, allowNull: true, comment: '扩展属性JSON' },
  remark: { type: DataTypes.STRING(512), allowNull: true },
  is_used_product: { type: DataTypes.TINYINT(1), defaultValue: 0 },
  gross_profit_cost_mode: { type: DataTypes.STRING(24), allowNull: false, defaultValue: 'PURCHASE_PRICE', comment: '销售毛利商品成本口径：COMPANY_PRICE公司定价，PURCHASE_PRICE采购价' },
  purchase_allowed: { type: DataTypes.TINYINT(1), allowNull: false, defaultValue: 1 },
  is_focus_product: { type: DataTypes.TINYINT(1), defaultValue: 0, comment: '是否属于经营看板重点产品' },
  create_time: { type: DataTypes.DATE, comment: '创建时间' },
  status: { type: DataTypes.TINYINT, defaultValue: 1, comment: '1启用 0暂停' },
  is_deleted: { type: DataTypes.TINYINT(1), defaultValue: 0 }
}, { 
  tableName: 'T_PRODUCT', 
  timestamps: false,
  underscored: true
});

// PN料号
const ProductPn = sequelize.define('ProductPn', {
  pn_id: { type: DataTypes.STRING(32), primaryKey: true },
  product_id: { type: DataTypes.STRING(32), allowNull: false },
  pn_code: { type: DataTypes.STRING(64), unique: true, allowNull: false },
  barcode: { type: DataTypes.STRING(64) },
  is_primary: { type: DataTypes.TINYINT(1), defaultValue: 0 },
  status: { type: DataTypes.TINYINT, defaultValue: 1 },
  is_deleted: { type: DataTypes.TINYINT(1), defaultValue: 0 }
}, { tableName: 'T_PRODUCT_PN', timestamps: false });

// SN序列号
const ProductSn = sequelize.define('ProductSn', {
  sn_id: { type: DataTypes.STRING(32), primaryKey: true },
  product_id: { type: DataTypes.STRING(32), allowNull: false },
  pn_code: { type: DataTypes.STRING(64) },
  pn_id: { type: DataTypes.STRING(32) },
  sn_code: { type: DataTypes.STRING(128), allowNull: false },
  imei1: { type: DataTypes.STRING(32) },
  imei2: { type: DataTypes.STRING(32) },
  status: { type: DataTypes.STRING(32), defaultValue: 'in_stock' },
  inventory_type: { type: DataTypes.STRING(32), defaultValue: 'normal_qty' },
  store_id: { type: DataTypes.STRING(32) },
  location_id: { type: DataTypes.STRING(32) },
  inbound_time: { type: DataTypes.DATE },
  original_inbound_time: { type: DataTypes.DATE, comment: '公司首次采购入库时间，调拨不重置' },
  update_time: { type: DataTypes.DATE },
  inbound_price: { type: DataTypes.DECIMAL(12, 2) },
  original_pickup_price: { type: DataTypes.DECIMAL(12, 2) },
  supplier_id: { type: DataTypes.STRING(32), comment: '采购来源供应商ID' },
  supplier_name: { type: DataTypes.STRING(255), comment: '采购来源供应商名称快照' },
  gross_profit_use_standard_price: { type: DataTypes.TINYINT(1), allowNull: true, comment: '采购毛利口径：1产品部定价，0采购价加上浮；NULL为历史口径' },
  gross_profit_uplift_amount: { type: DataTypes.DECIMAL(12, 2), allowNull: true, comment: '采购毛利单件上浮金额快照' },
  tax_type: { type: DataTypes.STRING(32), defaultValue: 'UNKNOWN', comment: '税务属性' },
  source_type: { type: DataTypes.STRING(32), defaultValue: 'OTHER', comment: '库存货源性质' },
  batch_no: { type: DataTypes.STRING(64) },
  remark: { type: DataTypes.STRING(255) },
  is_deleted: { type: DataTypes.TINYINT(1), defaultValue: 0 }
}, { tableName: 'T_PRODUCT_SN', timestamps: false });

// SN资源权益当前状态。库存本体与可变权益分离。
const InventoryResourceRight = sequelize.define('InventoryResourceRight', {
  right_id: { type: DataTypes.STRING(32), primaryKey: true },
  sn_id: { type: DataTypes.STRING(32), allowNull: false },
  sn_code: { type: DataTypes.STRING(128), allowNull: false },
  product_id: { type: DataTypes.STRING(32), allowNull: false },
  resource_type: { type: DataTypes.STRING(32), allowNull: false },
  rule_config_id: { type: DataTypes.STRING(32) },
  source_request_id: { type: DataTypes.STRING(32) },
  source_request_item_id: { type: DataTypes.BIGINT(20) },
  source_inbound_id: { type: DataTypes.STRING(32) },
  supplier_id: { type: DataTypes.STRING(32) },
  supplier_name: { type: DataTypes.STRING(255) },
  initial_status: { type: DataTypes.STRING(32), allowNull: false, defaultValue: 'NOT_APPLICABLE' },
  current_status: { type: DataTypes.STRING(32), allowNull: false, defaultValue: 'NOT_APPLICABLE' },
  amount: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  effective_start: { type: DataTypes.DATE },
  effective_end: { type: DataTypes.DATE },
  source: { type: DataTypes.STRING(128) },
  locked_source_type: { type: DataTypes.STRING(32) },
  locked_source_id: { type: DataTypes.STRING(32) },
  remark: { type: DataTypes.STRING(512) },
  version: { type: DataTypes.INTEGER, defaultValue: 0 },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  update_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_INVENTORY_RESOURCE_RIGHT', timestamps: false });

// 可配置资源类别。代码仅作为内部稳定标识，业务界面展示名称。
const ResourceCategory = sequelize.define('ResourceCategory', {
  category_id: { type: DataTypes.STRING(32), primaryKey: true },
  category_code: { type: DataTypes.STRING(32), unique: true, allowNull: false },
  name: { type: DataTypes.STRING(128), allowNull: false },
  short_name: { type: DataTypes.STRING(64) },
  resource_kind: { type: DataTypes.STRING(32), defaultValue: 'SALE_USE' },
  default_account_id: { type: DataTypes.STRING(64) },
  supports_purchase_select: { type: DataTypes.TINYINT(1), defaultValue: 1 },
  supports_sale_use: { type: DataTypes.TINYINT(1), defaultValue: 1 },
  supports_company_claim: { type: DataTypes.TINYINT(1), defaultValue: 1 },
  trigger_on_sale: { type: DataTypes.TINYINT(1), defaultValue: 0 },
  generates_settlement: { type: DataTypes.TINYINT(1), defaultValue: 1 },
  generates_staff_care_credit: { type: DataTypes.TINYINT(1), defaultValue: 0 },
  affects_performance_profit: { type: DataTypes.TINYINT(1), defaultValue: 0 },
  performance_profit_ratio: { type: DataTypes.DECIMAL(8, 4), defaultValue: 100 },
  rule_config_json: { type: DataTypes.TEXT },
  sort_order: { type: DataTypes.INTEGER, defaultValue: 0 },
  status: { type: DataTypes.TINYINT(1), defaultValue: 1 },
  remark: { type: DataTypes.STRING(512) },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  update_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_RESOURCE_CATEGORY', timestamps: false });

// 采购货型模板。货型只负责组合资源类别，不替代SN维度的独立权益状态。
const GoodsType = sequelize.define('GoodsType', {
  goods_type_id: { type: DataTypes.STRING(32), primaryKey: true },
  name: { type: DataTypes.STRING(128), unique: true, allowNull: false },
  sort_order: { type: DataTypes.INTEGER, defaultValue: 0 },
  status: { type: DataTypes.TINYINT(1), defaultValue: 1 },
  remark: { type: DataTypes.STRING(512) },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  update_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_GOODS_TYPE', timestamps: false });

const GoodsTypeResource = sequelize.define('GoodsTypeResource', {
  goods_type_id: { type: DataTypes.STRING(32), primaryKey: true },
  category_id: { type: DataTypes.STRING(32), primaryKey: true },
  sort_order: { type: DataTypes.INTEGER, defaultValue: 0 },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_GOODS_TYPE_RESOURCE', timestamps: false });

// 权益变更单兼作不可删除的状态流水；套回申请由财务审批。
const ResourceRightChangeOrder = sequelize.define('ResourceRightChangeOrder', {
  change_id: { type: DataTypes.STRING(32), primaryKey: true },
  change_order_no: { type: DataTypes.STRING(64), unique: true, allowNull: false },
  sn_id: { type: DataTypes.STRING(32), allowNull: false },
  sn_code: { type: DataTypes.STRING(128), allowNull: false },
  product_id: { type: DataTypes.STRING(32), allowNull: false },
  resource_type: { type: DataTypes.STRING(32), allowNull: false },
  before_status: { type: DataTypes.STRING(32), allowNull: false },
  after_status: { type: DataTypes.STRING(32), allowNull: false },
  change_amount: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  reward_snapshot_json: { type: DataTypes.TEXT, comment: '销售归档冻结的权益奖励规则及金额' },
  change_reason: { type: DataTypes.STRING(32), allowNull: false },
  approval_status: { type: DataTypes.STRING(32), defaultValue: 'approved' },
  related_order_id: { type: DataTypes.STRING(32) },
  related_sale_order_id: { type: DataTypes.STRING(32) },
  attachment_url: { type: DataTypes.STRING(1000) },
  applicant_staff_id: { type: DataTypes.BIGINT(20) },
  applicant_name: { type: DataTypes.STRING(64) },
  reviewer_staff_id: { type: DataTypes.BIGINT(20) },
  reviewer_name: { type: DataTypes.STRING(64) },
  review_comment: { type: DataTypes.STRING(512) },
  review_time: { type: DataTypes.DATE },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  remark: { type: DataTypes.STRING(512) }
}, { tableName: 'T_RESOURCE_RIGHT_CHANGE_ORDER', timestamps: false });

// 商品+资源类型成本定义，不参与销售结算成本自动扣减。
const ProductResourceCostConfig = sequelize.define('ProductResourceCostConfig', {
  config_id: { type: DataTypes.STRING(32), primaryKey: true },
  product_id: { type: DataTypes.STRING(32), allowNull: false },
  resource_type: { type: DataTypes.STRING(32), allowNull: false },
  supplier_id: { type: DataTypes.STRING(32) },
  supplier_name: { type: DataTypes.STRING(255) },
  cost_amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
  calculation_type: { type: DataTypes.STRING(32), defaultValue: 'fixed_amount' },
  calculation_value: { type: DataTypes.DECIMAL(12, 4), defaultValue: 0 },
  effective_start: { type: DataTypes.DATE },
  effective_end: { type: DataTypes.DATE },
  trigger_condition: { type: DataTypes.STRING(64), defaultValue: 'sale_archived' },
  affects_performance_profit: { type: DataTypes.TINYINT(1), defaultValue: 0 },
  performance_profit_ratio: { type: DataTypes.DECIMAL(8, 4), defaultValue: 100 },
  rule_config_json: { type: DataTypes.TEXT },
  status: { type: DataTypes.TINYINT(1), defaultValue: 1 },
  remark: { type: DataTypes.STRING(512) },
  create_user: { type: DataTypes.STRING(64) },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  update_user: { type: DataTypes.STRING(64) },
  update_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_PRODUCT_RESOURCE_COST_CONFIG', timestamps: false });

// 产品资源成本流水，与厂家政策及销售结算成本流水隔离。
const InventoryResourceCostAdjustment = sequelize.define('InventoryResourceCostAdjustment', {
  adjustment_id: { type: DataTypes.STRING(32), primaryKey: true },
  sn_id: { type: DataTypes.STRING(32), allowNull: false },
  sn_code: { type: DataTypes.STRING(128), allowNull: false },
  product_id: { type: DataTypes.STRING(32), allowNull: false },
  resource_type: { type: DataTypes.STRING(32), allowNull: false },
  adjustment_amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
  before_product_cost: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  after_product_cost: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  source_type: { type: DataTypes.STRING(32), allowNull: false },
  source_id: { type: DataTypes.STRING(32), allowNull: false },
  affect_sales_settlement_cost: { type: DataTypes.TINYINT(1), defaultValue: 0 },
  operator_id: { type: DataTypes.BIGINT(20) },
  operator_name: { type: DataTypes.STRING(64) },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  remark: { type: DataTypes.STRING(512) }
}, { tableName: 'T_INVENTORY_RESOURCE_COST_ADJUSTMENT', timestamps: false });

// 权益使用/套回后形成的待下账记录；下账后才进入真实资金或受限额度账户。
const ResourceSettlement = sequelize.define('ResourceSettlement', {
  settlement_id: { type: DataTypes.STRING(32), primaryKey: true },
  distributor_id: { type: DataTypes.STRING(32) },
  settlement_no: { type: DataTypes.STRING(64), unique: true, allowNull: false },
  source_type: { type: DataTypes.STRING(32), allowNull: false },
  source_id: { type: DataTypes.STRING(64), allowNull: false },
  batch_no: { type: DataTypes.STRING(64) },
  sn_id: { type: DataTypes.STRING(32) },
  sn_code: { type: DataTypes.STRING(128) },
  product_id: { type: DataTypes.STRING(32) },
  resource_type: { type: DataTypes.STRING(32), allowNull: false },
  counterparty_id: { type: DataTypes.STRING(32) },
  counterparty_name: { type: DataTypes.STRING(255) },
  amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
  matched_amount: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  status: { type: DataTypes.STRING(32), defaultValue: 'PENDING' },
  target_account_id: { type: DataTypes.STRING(64) },
  settled_at: { type: DataTypes.DATE },
  settled_by: { type: DataTypes.BIGINT(20) },
  settled_by_name: { type: DataTypes.STRING(64) },
  create_staff_id: { type: DataTypes.BIGINT(20) },
  create_user: { type: DataTypes.STRING(64) },
  cancelled_at: { type: DataTypes.DATE },
  cancelled_by: { type: DataTypes.BIGINT(20) },
  cancelled_by_name: { type: DataTypes.STRING(64) },
  reversed_at: { type: DataTypes.DATE },
  reversed_by: { type: DataTypes.BIGINT(20) },
  reversed_by_name: { type: DataTypes.STRING(64) },
  correction_reason: { type: DataTypes.STRING(512) },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  update_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  remark: { type: DataTypes.STRING(512) }
}, { tableName: 'T_RESOURCE_SETTLEMENT', timestamps: false });

const SalesCashRebatePolicy = sequelize.define('SalesCashRebatePolicy', {
  policy_id: { type: DataTypes.STRING(32), primaryKey: true },
  pn_code: { type: DataTypes.STRING(64), allowNull: false },
  product_id: { type: DataTypes.STRING(32) },
  product_name: { type: DataTypes.STRING(255) },
  rebate_type: { type: DataTypes.STRING(64), allowNull: false },
  amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
  supplier_id: { type: DataTypes.STRING(32) },
  supplier_name: { type: DataTypes.STRING(255) },
  effective_start: { type: DataTypes.DATEONLY },
  effective_end: { type: DataTypes.DATEONLY },
  status: { type: DataTypes.TINYINT(1), defaultValue: 1 },
  remark: { type: DataTypes.STRING(512) },
  create_user: { type: DataTypes.STRING(64) },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  update_user: { type: DataTypes.STRING(64) },
  update_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_SALES_CASH_REBATE_POLICY', timestamps: false });

const SalesCashRebateClaim = sequelize.define('SalesCashRebateClaim', {
  claim_id: { type: DataTypes.STRING(32), primaryKey: true },
  claim_no: { type: DataTypes.STRING(64), unique: true, allowNull: false },
  supplier_id: { type: DataTypes.STRING(32) },
  supplier_name: { type: DataTypes.STRING(255) },
  rebate_type: { type: DataTypes.STRING(64), allowNull: false },
  total_amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
  item_count: { type: DataTypes.INTEGER, defaultValue: 0 },
  store_id: { type: DataTypes.STRING(32) },
  distributor_id: { type: DataTypes.STRING(32) },
  applicant_staff_id: { type: DataTypes.BIGINT(20), allowNull: false },
  applicant_name: { type: DataTypes.STRING(64), allowNull: false },
  status: { type: DataTypes.STRING(32), defaultValue: 'pending_finance' },
  reviewer_staff_id: { type: DataTypes.BIGINT(20) },
  reviewer_name: { type: DataTypes.STRING(64) },
  review_comment: { type: DataTypes.STRING(512) },
  review_time: { type: DataTypes.DATE },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  update_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  remark: { type: DataTypes.STRING(512) }
}, { tableName: 'T_SALES_CASH_REBATE_CLAIM', timestamps: false });

const SalesCashRebateClaimItem = sequelize.define('SalesCashRebateClaimItem', {
  claim_item_id: { type: DataTypes.STRING(32), primaryKey: true },
  claim_id: { type: DataTypes.STRING(32), allowNull: false },
  policy_id: { type: DataTypes.STRING(32), allowNull: false },
  order_id: { type: DataTypes.STRING(32), allowNull: false },
  order_no: { type: DataTypes.STRING(64), allowNull: false },
  order_item_id: { type: DataTypes.BIGINT(20), allowNull: false },
  sn_id: { type: DataTypes.STRING(32) },
  sn_code: { type: DataTypes.STRING(128) },
  product_id: { type: DataTypes.STRING(32) },
  product_name: { type: DataTypes.STRING(255) },
  pn_code: { type: DataTypes.STRING(64) },
  store_id: { type: DataTypes.STRING(32) },
  supplier_id: { type: DataTypes.STRING(32) },
  supplier_name: { type: DataTypes.STRING(255) },
  rebate_type: { type: DataTypes.STRING(64), allowNull: false },
  amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
  resource_settlement_id: { type: DataTypes.STRING(32) },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_SALES_CASH_REBATE_CLAIM_ITEM', timestamps: false });

const SalesCashRebateReceipt = sequelize.define('SalesCashRebateReceipt', {
  receipt_id: { type: DataTypes.STRING(32), primaryKey: true },
  settlement_id: { type: DataTypes.STRING(32), allowNull: false },
  account_id: { type: DataTypes.STRING(64), allowNull: false },
  account_transaction_id: { type: DataTypes.STRING(32), allowNull: false },
  adjustment_id: { type: DataTypes.STRING(32), allowNull: false },
  amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
  status: { type: DataTypes.STRING(32), defaultValue: 'active' },
  create_staff_id: { type: DataTypes.BIGINT(20) },
  create_user: { type: DataTypes.STRING(64) },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  reverse_reason: { type: DataTypes.STRING(512) }
}, { tableName: 'T_SALES_CASH_REBATE_RECEIPT', timestamps: false });

// 销售个人 Care 可用金流水。该额度归属销售个人，不归属客户。
const StaffCareCreditTransaction = sequelize.define('StaffCareCreditTransaction', {
  transaction_id: { type: DataTypes.STRING(32), primaryKey: true },
  staff_id: { type: DataTypes.BIGINT(20) },
  staff_name: { type: DataTypes.STRING(64), allowNull: false },
  type: { type: DataTypes.STRING(32), allowNull: false, defaultValue: 'income' },
  amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
  balance_after: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  source_type: { type: DataTypes.STRING(32), allowNull: false },
  source_id: { type: DataTypes.STRING(64), allowNull: false },
  order_id: { type: DataTypes.STRING(32) },
  order_no: { type: DataTypes.STRING(64) },
  order_item_id: { type: DataTypes.BIGINT(20) },
  sn_id: { type: DataTypes.STRING(32) },
  sn_code: { type: DataTypes.STRING(128) },
  product_id: { type: DataTypes.STRING(32) },
  resource_type: { type: DataTypes.STRING(32) },
  status: { type: DataTypes.STRING(32), defaultValue: 'active' },
  remark: { type: DataTypes.STRING(512) },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_STAFF_CARE_CREDIT_TRANSACTION', timestamps: false });

// 商品条码（厂商编码/69码，一个商品可有多个）
const ProductBarcode = sequelize.define('ProductBarcode', {
  barcode_id: { type: DataTypes.STRING(32), primaryKey: true },
  product_id: { type: DataTypes.STRING(32), allowNull: false },
  barcode_type: { type: DataTypes.STRING(16), allowNull: false, comment: '条码类型' },
  barcode_code: { type: DataTypes.STRING(128), allowNull: false },
  sort_order: { type: DataTypes.INTEGER, defaultValue: 0 },
  status: { type: DataTypes.TINYINT, defaultValue: 1 }
}, { tableName: 'T_PRODUCT_BARCODE', timestamps: false });

// SN变更日志
const SnLog = sequelize.define('SnLog', {
  log_id: { type: DataTypes.STRING(32), primaryKey: true },
  sn_id: { type: DataTypes.STRING(32), allowNull: false },
  sn_code: { type: DataTypes.STRING(128) },
  old_sn_code: { type: DataTypes.STRING(128) },
  product_id: { type: DataTypes.STRING(32) },
  product_name: { type: DataTypes.STRING(255) },
  store_id: { type: DataTypes.STRING(32) },
  action: { type: DataTypes.STRING(32), allowNull: false },
  remark: { type: DataTypes.STRING(512) },
  create_user: { type: DataTypes.STRING(64) },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_SN_LOG', timestamps: false });

// 商品分类（最多四级树形结构；商品主数据按分类/品牌/系列/型号分字段保存）
const ProductCategory = sequelize.define('ProductCategory', {
  category_id: { type: DataTypes.STRING(32), primaryKey: true },
  parent_id: { type: DataTypes.STRING(32), allowNull: true },
  name: { type: DataTypes.STRING(128), allowNull: false },
  level: { type: DataTypes.INTEGER, defaultValue: 1 },
  sort_order: { type: DataTypes.INTEGER, defaultValue: 0 },
  show_in_finance: { type: DataTypes.TINYINT(1), defaultValue: 0, comment: '是否展示在财务页面' },
  is_focus_category: { type: DataTypes.TINYINT(1), allowNull: false, defaultValue: 0, comment: '是否为报表重点分类' },
  status: { type: DataTypes.TINYINT, defaultValue: 1 }
}, { tableName: 'T_PRODUCT_CATEGORY', timestamps: false });

// 商品分类字段配置（一级分类默认，下级分类按需保存覆盖配置）
const ProductCategoryField = sequelize.define('ProductCategoryField', {
  field_id: { type: DataTypes.STRING(32), primaryKey: true },
  category_id: { type: DataTypes.STRING(32), allowNull: false },
  field_label: { type: DataTypes.STRING(64), allowNull: false, comment: '字段显示名' },
  field_key: { type: DataTypes.STRING(64), allowNull: false, comment: '字段标识' },
  field_type: { type: DataTypes.STRING(32), defaultValue: 'text', comment: '字段类型' },
  field_options: { type: DataTypes.TEXT, comment: '下拉选项（JSON数组）' },
  field_placeholder: { type: DataTypes.STRING(128), comment: '输入提示词' },
  sort_order: { type: DataTypes.INTEGER, defaultValue: 0 },
  required: { type: DataTypes.TINYINT, defaultValue: 0 },
  status: { type: DataTypes.TINYINT, defaultValue: 1 }
}, { tableName: 'T_PRODUCT_CATEGORY_FIELD', timestamps: false });

// 新建商品申请（审批通过后才写入正式商品主表）
const ProductApplication = sequelize.define('ProductApplication', {
  application_id: { type: DataTypes.STRING(32), primaryKey: true },
  application_no: { type: DataTypes.STRING(64), unique: true, allowNull: false },
  product_name: { type: DataTypes.STRING(255), allowNull: false },
  category_id: { type: DataTypes.STRING(32) },
  category_name: { type: DataTypes.STRING(128) },
  category_path_legacy: { type: DataTypes.STRING(512), comment: '历史分类路径，仅用于兼容追溯' },
  payload_json: { type: DataTypes.JSON, allowNull: false },
  applicant_staff_id: { type: DataTypes.BIGINT(20), allowNull: false },
  applicant_name: { type: DataTypes.STRING(64), allowNull: false },
  distributor_id: { type: DataTypes.STRING(32) },
  status: { type: DataTypes.STRING(32), defaultValue: 'pending' },
  review_staff_id: { type: DataTypes.BIGINT(20) },
  review_user_name: { type: DataTypes.STRING(64) },
  review_comment: { type: DataTypes.STRING(512) },
  review_time: { type: DataTypes.DATE },
  product_id: { type: DataTypes.STRING(32) },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  update_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_PRODUCT_APPLICATION', timestamps: false });

// 商品价格（与商品基础信息分离）
const ProductPrice = sequelize.define('ProductPrice', {
  price_id: { type: DataTypes.STRING(32), primaryKey: true },
  product_id: { type: DataTypes.STRING(32), allowNull: false },
  cost_price: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0, comment: '库存成本价（加权平均）' },
  cost_price_locked: { type: DataTypes.TINYINT(1), defaultValue: 0, comment: '人工锁定库存成本，禁止自动重算' },
  standard_price: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0, comment: '产品定价（订单毛利商品成本）' },
  retail_price: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0, comment: '零售价（销售默认带入价）' },
  min_sale_price: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0, comment: '最低销售价' },
  output_tax_rate: { type: DataTypes.DECIMAL(6, 4), defaultValue: 0.13, comment: '销项税率' },
  input_tax_rate: { type: DataTypes.DECIMAL(6, 4), defaultValue: 0.13, comment: '进项税率' },
  input_tax_deductible: { type: DataTypes.TINYINT, defaultValue: 1, comment: '进项税是否可抵扣' },
  effective_time: { type: DataTypes.DATE, comment: '生效时间' },
  create_user: { type: DataTypes.STRING(64) },
  status: { type: DataTypes.TINYINT, defaultValue: 1 }
}, { tableName: 'T_PRODUCT_PRICE', timestamps: false });

const ProductPriceImportBatch = sequelize.define('ProductPriceImportBatch', {
  batch_id: { type: DataTypes.STRING(32), primaryKey: true },
  batch_no: { type: DataTypes.STRING(64), unique: true, allowNull: false },
  source_file_name: { type: DataTypes.STRING(255) },
  total_rows: { type: DataTypes.INTEGER, defaultValue: 0 },
  total_products: { type: DataTypes.INTEGER, defaultValue: 0 },
  total_changes: { type: DataTypes.INTEGER, defaultValue: 0 },
  status: { type: DataTypes.STRING(32), defaultValue: 'effective' },
  remark: { type: DataTypes.STRING(512) },
  create_user: { type: DataTypes.STRING(64) },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_PRODUCT_PRICE_IMPORT_BATCH', timestamps: false });

const ProductPriceChangeLog = sequelize.define('ProductPriceChangeLog', {
  change_id: { type: DataTypes.STRING(32), primaryKey: true },
  batch_id: { type: DataTypes.STRING(32) },
  batch_no: { type: DataTypes.STRING(64) },
  row_no: { type: DataTypes.INTEGER },
  product_id: { type: DataTypes.STRING(32), allowNull: false },
  product_code: { type: DataTypes.STRING(32) },
  product_name: { type: DataTypes.STRING(255) },
  manufacturer_code: { type: DataTypes.STRING(128) },
  price_field: { type: DataTypes.STRING(32), allowNull: false },
  old_price: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  new_price: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
  effective_time: { type: DataTypes.DATE, allowNull: false },
  source: { type: DataTypes.STRING(32), defaultValue: 'import' },
  change_reason: { type: DataTypes.STRING(512) },
  remark: { type: DataTypes.STRING(512) },
  status: { type: DataTypes.STRING(32), defaultValue: 'pending' },
  create_user: { type: DataTypes.STRING(64) },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  applied_time: { type: DataTypes.DATE },
  fail_reason: { type: DataTypes.STRING(512) }
}, { tableName: 'T_PRODUCT_PRICE_CHANGE_LOG', timestamps: false });

// 商品和定价 Excel 导入任务。文件先落库，后台异步处理，避免大文件占用上传请求。
const ProductImportTask = sequelize.define('ProductImportTask', {
  task_id: { type: DataTypes.STRING(32), primaryKey: true },
  task_no: { type: DataTypes.STRING(64), unique: true, allowNull: false },
  import_type: { type: DataTypes.STRING(32), allowNull: false, comment: '导入类型' },
  source_file_name: { type: DataTypes.STRING(255) },
  file_data: { type: DataTypes.BLOB('long'), allowNull: false },
  total_rows: { type: DataTypes.INTEGER, defaultValue: 0 },
  processed_rows: { type: DataTypes.INTEGER, defaultValue: 0 },
  valid_rows: { type: DataTypes.INTEGER, defaultValue: 0 },
  success_rows: { type: DataTypes.INTEGER, defaultValue: 0 },
  failed_rows: { type: DataTypes.INTEGER, defaultValue: 0 },
  affected_products: { type: DataTypes.INTEGER, defaultValue: 0 },
  price_changes: { type: DataTypes.INTEGER, defaultValue: 0 },
  pending_changes: { type: DataTypes.INTEGER, defaultValue: 0 },
  effective_changes: { type: DataTypes.INTEGER, defaultValue: 0 },
  batch_no: { type: DataTypes.STRING(64) },
  status: { type: DataTypes.STRING(32), defaultValue: 'queued' },
  error_json: { type: DataTypes.TEXT('long') },
  error_message: { type: DataTypes.STRING(1000) },
  create_user: { type: DataTypes.STRING(64) },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  start_time: { type: DataTypes.DATE },
  finish_time: { type: DataTypes.DATE }
}, { tableName: 'T_PRODUCT_IMPORT_TASK', timestamps: false });

// 经销商按单台 SN 维护的销售特价。商品统一调价不得覆盖本表。
const SnDistributorPrice = sequelize.define('SnDistributorPrice', {
  effective_start: { type: DataTypes.DATE, allowNull: true },
  effective_end: { type: DataTypes.DATE, allowNull: true },
  price_id: { type: DataTypes.STRING(32), primaryKey: true },
  sn_id: { type: DataTypes.STRING(32), allowNull: false },
  sn_code: { type: DataTypes.STRING(128), allowNull: false },
  distributor_id: { type: DataTypes.STRING(32), allowNull: false },
  special_price: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
  status: { type: DataTypes.TINYINT(1), defaultValue: 1 },
  remark: { type: DataTypes.STRING(512) },
  create_staff_id: { type: DataTypes.BIGINT(20) },
  create_user: { type: DataTypes.STRING(64) },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  update_staff_id: { type: DataTypes.BIGINT(20) },
  update_user: { type: DataTypes.STRING(64) },
  update_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_SN_DISTRIBUTOR_PRICE', timestamps: false });

// SN 经销商特价变更审计。设置、修改和取消均追加记录，不物理删除。
const SnDistributorPriceChangeLog = sequelize.define('SnDistributorPriceChangeLog', {
  change_id: { type: DataTypes.STRING(32), primaryKey: true },
  price_id: { type: DataTypes.STRING(32), allowNull: false },
  sn_id: { type: DataTypes.STRING(32), allowNull: false },
  sn_code: { type: DataTypes.STRING(128), allowNull: false },
  distributor_id: { type: DataTypes.STRING(32), allowNull: false },
  action: { type: DataTypes.STRING(32), allowNull: false },
  old_price: { type: DataTypes.DECIMAL(12, 2) },
  new_price: { type: DataTypes.DECIMAL(12, 2) },
  remark: { type: DataTypes.STRING(512) },
  operator_staff_id: { type: DataTypes.BIGINT(20) },
  operator_name: { type: DataTypes.STRING(64) },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_SN_DISTRIBUTOR_PRICE_CHANGE_LOG', timestamps: false });

// ----------------------------------------
// 库房模型
// ----------------------------------------

// 库位
const Location = sequelize.define('Location', {
  location_id: { type: DataTypes.STRING(32), primaryKey: true },
  store_id: { type: DataTypes.STRING(32), allowNull: false },
  name: { type: DataTypes.STRING(64), allowNull: false },
  type: { type: DataTypes.STRING(32), defaultValue: 'normal' },
  is_sellable: { type: DataTypes.TINYINT(1), defaultValue: 1 },
  status: { type: DataTypes.TINYINT, defaultValue: 1 }
}, { tableName: 'T_LOCATION', timestamps: false });

// 库存预警配置
const InventoryWarning = sequelize.define('InventoryWarning', {
  warning_id: { type: DataTypes.STRING(32), primaryKey: true },
  product_id: { type: DataTypes.STRING(32) },
  category: { type: DataTypes.STRING(64) },
  min_stock: { type: DataTypes.INTEGER, defaultValue: 0 },
  aging_days: { type: DataTypes.INTEGER, defaultValue: 90 },
  warning_type: { type: DataTypes.STRING(32) },
  status: { type: DataTypes.TINYINT, defaultValue: 1 }
}, { tableName: 'T_INVENTORY_WARNING', timestamps: false });

// 退库日志
const ReturnStock = sequelize.define('ReturnStock', {
  applicant_staff_id: { type: DataTypes.BIGINT(20) },
  return_id: { type: DataTypes.STRING(32), primaryKey: true },
  return_no: { type: DataTypes.STRING(64), unique: true, allowNull: false },
  inbound_id: { type: DataTypes.STRING(32), allowNull: false },
  inbound_no: { type: DataTypes.STRING(64) },
  store_id: { type: DataTypes.STRING(32), allowNull: false },
  purchase_request_id: { type: DataTypes.STRING(32) },
  distributor_id: { type: DataTypes.STRING(32), comment: '退库所属经销商快照' },
  supplier_id: { type: DataTypes.STRING(32) },
  supplier_name: { type: DataTypes.STRING(255) },
  total_quantity: { type: DataTypes.INTEGER, defaultValue: 0 },
  total_amount: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  reason: { type: DataTypes.STRING(512) },
  status: { type: DataTypes.STRING(32), defaultValue: 'pending' },
  approve_user: { type: DataTypes.STRING(64) },
  approve_comment: { type: DataTypes.STRING(512) },
  approve_time: { type: DataTypes.DATE },
  execute_user: { type: DataTypes.STRING(64) },
  execute_time: { type: DataTypes.DATE },
  payable_id: { type: DataTypes.STRING(32) },
  create_user: { type: DataTypes.STRING(64) },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_RETURN_STOCK', timestamps: false });

// 退库明细
const ReturnStockItem = sequelize.define('ReturnStockItem', {
  item_id: { type: DataTypes.BIGINT(20), primaryKey: true, autoIncrement: true },
  return_id: { type: DataTypes.STRING(32), allowNull: false },
  inbound_item_id: { type: DataTypes.BIGINT(20) },
  product_id: { type: DataTypes.STRING(32), allowNull: false },
  product_name: { type: DataTypes.STRING(255) },
  pn_code: { type: DataTypes.STRING(64) },
  sn_code: { type: DataTypes.STRING(128) },
  sn_id: { type: DataTypes.STRING(32) },
  quantity: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
  unit_price: { type: DataTypes.DECIMAL(12, 2) },
  location_id: { type: DataTypes.STRING(32) },
  inventory_type: { type: DataTypes.STRING(32), defaultValue: 'normal_qty' },
  product_type: { type: DataTypes.STRING(32) },
  remark: { type: DataTypes.STRING(255) }
}, { tableName: 'T_RETURN_STOCK_ITEM', timestamps: false });

// 库存聚合
const Inventory = sequelize.define('Inventory', {
  inventory_id: { type: DataTypes.STRING(32), primaryKey: true },
  product_id: { type: DataTypes.STRING(32), allowNull: false },
  store_id: { type: DataTypes.STRING(32), allowNull: false, defaultValue: '' },
  location_id: { type: DataTypes.STRING(32), allowNull: false, defaultValue: '' },
  normal_qty: { type: DataTypes.INTEGER, defaultValue: 0 },
  regular_qty: { type: DataTypes.INTEGER, defaultValue: 0, comment: '正规货数量' },
  subsidy_qty: { type: DataTypes.INTEGER, defaultValue: 0, comment: '国补货数量' },
  second_qty: { type: DataTypes.INTEGER, defaultValue: 0, comment: '纯二批数量' },
  display_qty: { type: DataTypes.INTEGER, defaultValue: 0 },
  demo_qty: { type: DataTypes.INTEGER, defaultValue: 0 },
  unsellable_qty: { type: DataTypes.INTEGER, defaultValue: 0 },
  pending_qty: { type: DataTypes.INTEGER, defaultValue: 0 },
  rental_demo_qty: { type: DataTypes.INTEGER, defaultValue: 0, comment: '租赁样机仓库存' }
}, { tableName: 'T_INVENTORY', timestamps: false, createdAt: false, updatedAt: 'update_time' });

// 库存批量维护申请单。Excel导入只生成申请，审批通过前不改变库存事实。
const InventoryBatchApplication = sequelize.define('InventoryBatchApplication', {
  application_id: { type: DataTypes.STRING(32), primaryKey: true },
  application_no: { type: DataTypes.STRING(64), unique: true, allowNull: false },
  operation_type: { type: DataTypes.STRING(32), allowNull: false },
  trigger_resource_rights: { type: DataTypes.TINYINT(1), defaultValue: 0 },
  source_file_name: { type: DataTypes.STRING(255) },
  store_ids: { type: DataTypes.TEXT },
  total_rows: { type: DataTypes.INTEGER, defaultValue: 0 },
  valid_rows: { type: DataTypes.INTEGER, defaultValue: 0 },
  error_rows: { type: DataTypes.INTEGER, defaultValue: 0 },
  status: { type: DataTypes.STRING(32), defaultValue: 'pending' },
  error_json: { type: DataTypes.TEXT('medium') },
  execute_error: { type: DataTypes.STRING(1000) },
  execute_attempts: { type: DataTypes.INTEGER, defaultValue: 0 },
  execute_start_time: { type: DataTypes.DATE },
  applicant_staff_id: { type: DataTypes.BIGINT(20) },
  applicant_name: { type: DataTypes.STRING(64) },
  applicant_distributor_id: { type: DataTypes.STRING(32) },
  reviewer_staff_id: { type: DataTypes.BIGINT(20) },
  reviewer_name: { type: DataTypes.STRING(64) },
  review_comment: { type: DataTypes.STRING(512) },
  review_time: { type: DataTypes.DATE },
  execute_time: { type: DataTypes.DATE },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  update_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  remark: { type: DataTypes.STRING(512) }
}, { tableName: 'T_INVENTORY_BATCH_APPLICATION', timestamps: false });

const InventoryBatchApplicationItem = sequelize.define('InventoryBatchApplicationItem', {
  receipt_basis: { type: DataTypes.JSON, allowNull: true },
  item_id: { type: DataTypes.BIGINT(20), primaryKey: true, autoIncrement: true },
  application_id: { type: DataTypes.STRING(32), allowNull: false },
  row_no: { type: DataTypes.INTEGER, allowNull: false },
  operation_type: { type: DataTypes.STRING(32), allowNull: false },
  product_id: { type: DataTypes.STRING(32) },
  product_code: { type: DataTypes.STRING(32) },
  product_name: { type: DataTypes.STRING(255) },
  need_sn: { type: DataTypes.TINYINT(1), defaultValue: 0 },
  pn_code: { type: DataTypes.STRING(64) },
  sn_id: { type: DataTypes.STRING(32) },
  sn_code: { type: DataTypes.STRING(128) },
  store_id: { type: DataTypes.STRING(32) },
  location_id: { type: DataTypes.STRING(32) },
  inventory_type: { type: DataTypes.STRING(32), defaultValue: 'normal_qty' },
  quantity: { type: DataTypes.INTEGER, defaultValue: 0 },
  before_qty: { type: DataTypes.INTEGER, defaultValue: 0 },
  after_qty: { type: DataTypes.INTEGER, defaultValue: 0 },
  unit_price: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  invoice_type: { type: DataTypes.STRING(24) },
  original_pickup_price: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  resource_types: { type: DataTypes.TEXT },
  trigger_resource_rights: { type: DataTypes.TINYINT(1), defaultValue: 0 },
  validation_status: { type: DataTypes.STRING(32), defaultValue: 'valid' },
  error_message: { type: DataTypes.STRING(1000) },
  execute_status: { type: DataTypes.STRING(32), defaultValue: 'pending' },
  execute_error: { type: DataTypes.STRING(1000) },
  execute_time: { type: DataTypes.DATE },
  raw_json: { type: DataTypes.TEXT },
  result_json: { type: DataTypes.TEXT },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  remark: { type: DataTypes.STRING(512) }
}, { tableName: 'T_INVENTORY_BATCH_APPLICATION_ITEM', timestamps: false });

// 非SN商品按批次管理资源权益。
const NonSnInventoryBatchRight = sequelize.define('NonSnInventoryBatchRight', {
  right_id: { type: DataTypes.STRING(32), primaryKey: true },
  application_id: { type: DataTypes.STRING(32), allowNull: false },
  item_id: { type: DataTypes.BIGINT(20) },
  product_id: { type: DataTypes.STRING(32), allowNull: false },
  store_id: { type: DataTypes.STRING(32), allowNull: false },
  location_id: { type: DataTypes.STRING(32), defaultValue: '' },
  resource_type: { type: DataTypes.STRING(32), allowNull: false },
  rule_config_id: { type: DataTypes.STRING(32) },
  total_quantity: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  remaining_quantity: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  amount_per_unit: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  source_type: { type: DataTypes.STRING(32), defaultValue: 'BATCH_INBOUND' },
  status: { type: DataTypes.STRING(32), defaultValue: 'AVAILABLE' },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  update_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  remark: { type: DataTypes.STRING(512) }
}, { tableName: 'T_NON_SN_INVENTORY_BATCH_RIGHT', timestamps: false });

// ----------------------------------------
// 采购模型
// ----------------------------------------

// 供应商
const Supplier = sequelize.define('Supplier', {
  supplier_id: { type: DataTypes.STRING(32), primaryKey: true },
  name: { type: DataTypes.STRING(255), allowNull: false },
  contact: { type: DataTypes.STRING(64) },
  phone: { type: DataTypes.STRING(32) },
  address: { type: DataTypes.STRING(512) },
  invoice_type: { type: DataTypes.STRING(32) },
  is_service_provider: { type: DataTypes.TINYINT(1), defaultValue: 1, comment: '是否服务商；服务商毛利成本使用产品定价' },
  gross_profit_uplift_amount: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0, comment: '非服务商每件毛利上浮金额' },
  purchase_cost_mode_default: { type: DataTypes.STRING(24), allowNull: true, comment: '采购申请毛利成本口径默认值，空为商品默认值' },
  purchase_cost_mode_allowed: { type: DataTypes.STRING(64), allowNull: false, defaultValue: 'COMPANY_PRICE,PURCHASE_PRICE', comment: '采购申请允许的毛利成本口径' },
  remark: { type: DataTypes.STRING(512) },
  sort_order: { type: DataTypes.INTEGER, defaultValue: 0 },
  status: { type: DataTypes.TINYINT, defaultValue: 1 },
  is_deleted: { type: DataTypes.TINYINT(1), defaultValue: 0 },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  update_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_SUPPLIER', timestamps: false });

const SupplierPaymentAccount = sequelize.define('SupplierPaymentAccount', {
  account_id: { type: DataTypes.STRING(32), primaryKey: true },
  supplier_id: { type: DataTypes.STRING(32), allowNull: false },
  company_name: { type: DataTypes.STRING(255) },
  tax_no: { type: DataTypes.STRING(64) },
  bank_name: { type: DataTypes.STRING(128) },
  account_number: { type: DataTypes.STRING(128) },
  remark: { type: DataTypes.STRING(512) },
  sort_order: { type: DataTypes.INTEGER, defaultValue: 0 },
  status: { type: DataTypes.TINYINT, defaultValue: 1 },
  is_deleted: { type: DataTypes.TINYINT(1), defaultValue: 0 },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  update_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_SUPPLIER_PAYMENT_ACCOUNT', timestamps: false });

// 厂家返利政策。厂家按现有供应商管理，不单独造厂家主数据。
const ManufacturerRebatePolicy = sequelize.define('ManufacturerRebatePolicy', {
  policy_id: { type: DataTypes.STRING(32), primaryKey: true },
  supplier_id: { type: DataTypes.STRING(32), allowNull: false },
  supplier_name: { type: DataTypes.STRING(255) },
  policy_name: { type: DataTypes.STRING(128), allowNull: false },
  policy_type: { type: DataTypes.STRING(32), defaultValue: 'activity' },
  product_id: { type: DataTypes.STRING(32) },
  product_name: { type: DataTypes.STRING(255) },
  pn: { type: DataTypes.STRING(64) },
  model: { type: DataTypes.STRING(128) },
  start_date: { type: DataTypes.DATE },
  end_date: { type: DataTypes.DATE },
  rebate_calculation_type: { type: DataTypes.STRING(32), defaultValue: 'fixed_amount' },
  rebate_amount: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  rebate_rate: { type: DataTypes.DECIMAL(8, 4), defaultValue: 0 },
  affect_sales_settlement_cost: { type: DataTypes.TINYINT(1), defaultValue: 0 },
  cost_adjustment_type: { type: DataTypes.STRING(32), defaultValue: 'fixed_amount' },
  cost_adjustment_value: { type: DataTypes.DECIMAL(12, 4), defaultValue: 0 },
  max_cost_adjustment_amount: { type: DataTypes.DECIMAL(12, 2) },
  cost_adjustment_remark: { type: DataTypes.STRING(512) },
  remark: { type: DataTypes.STRING(512) },
  status: { type: DataTypes.TINYINT, defaultValue: 1 },
  create_user: { type: DataTypes.STRING(64) },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  update_user: { type: DataTypes.STRING(64) },
  update_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_MANUFACTURER_REBATE_POLICY', timestamps: false });

// 厂家价格历史。厂家按现有供应商管理。
const ManufacturerPriceHistory = sequelize.define('ManufacturerPriceHistory', {
  id: { type: DataTypes.STRING(32), primaryKey: true },
  supplier_id: { type: DataTypes.STRING(32), allowNull: false },
  supplier_name: { type: DataTypes.STRING(255) },
  product_id: { type: DataTypes.STRING(32) },
  product_name: { type: DataTypes.STRING(255) },
  pn: { type: DataTypes.STRING(64), allowNull: false },
  model: { type: DataTypes.STRING(128) },
  effective_date: { type: DataTypes.DATE, allowNull: false },
  expire_date: { type: DataTypes.DATE },
  pickup_price: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
  p0_price: { type: DataTypes.DECIMAL(12, 2) },
  settlement_price: { type: DataTypes.DECIMAL(12, 2) },
  po_rebate_amount: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  extra_resource: { type: DataTypes.STRING(255) },
  pickup_policy: { type: DataTypes.STRING(512) },
  so_policy: { type: DataTypes.STRING(512) },
  po_policy: { type: DataTypes.STRING(512) },
  other_policy: { type: DataTypes.STRING(512) },
  import_batch_no: { type: DataTypes.STRING(64) },
  source_file_url: { type: DataTypes.STRING(512) },
  remark: { type: DataTypes.STRING(512) },
  created_by: { type: DataTypes.STRING(64) },
  created_at: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  updated_by: { type: DataTypes.STRING(64) },
  updated_at: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_MANUFACTURER_PRICE_HISTORY', timestamps: false });

// 采购申请
const PurchaseRequest = sequelize.define('PurchaseRequest', {
  quote_tax_mode: { type: DataTypes.STRING(20), allowNull: true },
  agreed_tax_rate: { type: DataTypes.DECIMAL(5,2), allowNull: true },
  purchase_basis_version: { type: DataTypes.INTEGER, allowNull: true },
  display_sale: { type: DataTypes.JSON, allowNull: true, comment: '铺货归档关联销售单及锁定SN' },
  request_id: { type: DataTypes.STRING(32), primaryKey: true },
  request_no: { type: DataTypes.STRING(64), unique: true, allowNull: false },
  store_id: { type: DataTypes.STRING(32), allowNull: false },
  distributor_id: { type: DataTypes.STRING(32), comment: '采购业务所属经销商快照' },
  supplier_id: { type: DataTypes.STRING(32) },
  gross_profit_use_standard_price: { type: DataTypes.TINYINT(1), allowNull: true, comment: '1按产品部定价，0按采购价加200；NULL为历史单' },
  gross_profit_pricing_reason: { type: DataTypes.STRING(512), comment: '毛利口径与供应商建议不同时的确认原因' },
  goods_type_id: { type: DataTypes.STRING(32), comment: '关联货型配置ID' },
  product_type: { type: DataTypes.STRING(128), comment: '货型名称快照' },
  invoice_type: { type: DataTypes.STRING(32) },
  express_no: { type: DataTypes.STRING(128), comment: '快递单号' },
  payment_method: { type: DataTypes.STRING(32), defaultValue: 'COMPANY_CREDIT', comment: '支付方式' },
  supplier_chat_screenshot_ids: { type: DataTypes.TEXT },
  supplier_chat_screenshot_urls: { type: DataTypes.TEXT },
  total_amount: { type: DataTypes.DECIMAL(12, 2) },
  rebate_deduction: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  actual_total: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  freight_platform_id: { type: DataTypes.STRING(32), comment: '配送平台ID' },
  freight_platform_name: { type: DataTypes.STRING(64), comment: '配送平台名称快照' },
  freight_amount: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0, comment: '运费金额' },
  reason: { type: DataTypes.TEXT },
  status: { type: DataTypes.STRING(32), defaultValue: 'pending' },
  apply_user: { type: DataTypes.STRING(64) },
  applicant_staff_id: { type: DataTypes.BIGINT(20) },
  operator_staff_id: { type: DataTypes.BIGINT(20), comment: '采购经手人员工ID' },
  operator_name: { type: DataTypes.STRING(64), comment: '采购经手人姓名快照' },
  create_staff_id: { type: DataTypes.BIGINT(20), comment: '采购申请制单人员工ID' },
  create_user: { type: DataTypes.STRING(64), comment: '采购申请制单人姓名快照' },
  submit_user: { type: DataTypes.STRING(64) },
  submit_time: { type: DataTypes.DATE },
  approve_user: { type: DataTypes.STRING(64) },
  approve_time: { type: DataTypes.DATE },
  approve_comment: { type: DataTypes.STRING(512) },
  revoke_user: { type: DataTypes.STRING(64) },
  revoke_time: { type: DataTypes.DATE },
  revoke_comment: { type: DataTypes.STRING(512) },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  update_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_PURCHASE_REQUEST', timestamps: false });

// 运费配送平台
const FreightPlatform = sequelize.define('FreightPlatform', {
  platform_id: { type: DataTypes.STRING(32), primaryKey: true },
  platform_name: { type: DataTypes.STRING(64), allowNull: false, unique: true },
  sort_order: { type: DataTypes.INTEGER, defaultValue: 0 },
  status: { type: DataTypes.TINYINT(1), defaultValue: 1 },
  create_user: { type: DataTypes.STRING(64) },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  update_user: { type: DataTypes.STRING(64) },
  update_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_FREIGHT_PLATFORM', timestamps: false });

// 运费记录（采购/调拨单头）
const FreightRecord = sequelize.define('FreightRecord', {
  business_date: { type: DataTypes.DATEONLY },
  actual_cents: { type: DataTypes.BIGINT },
  reconciliation_status: { type: DataTypes.STRING(24) },
  claim_status: { type: DataTypes.STRING(24) },
  attribution_unit_id: { type: DataTypes.STRING(32) },
  attribution_unit_name: { type: DataTypes.STRING(128) },
  linked_order_id: { type: DataTypes.STRING(32) },
  linked_order_no: { type: DataTypes.STRING(64) },
  payment_mode: { type: DataTypes.STRING(24) },
  prepaid_account_id: { type: DataTypes.STRING(32) },
  distributor_id: { type: DataTypes.STRING(32) },
  purpose: { type: DataTypes.STRING(32) },
  remark: { type: DataTypes.STRING(255) },
  express_no: { type: DataTypes.STRING(128), comment: '快递单号' },
  freight_id: { type: DataTypes.STRING(32), primaryKey: true },
  source_type: { type: DataTypes.STRING(32), allowNull: false },
  source_id: { type: DataTypes.STRING(32), allowNull: false },
  source_no: { type: DataTypes.STRING(64) },
  platform_id: { type: DataTypes.STRING(32) },
  platform_name: { type: DataTypes.STRING(64) },
  amount: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  store_id: { type: DataTypes.STRING(32) },
  store_name: { type: DataTypes.STRING(255) },
  from_store_id: { type: DataTypes.STRING(32) },
  from_store_name: { type: DataTypes.STRING(255) },
  to_store_id: { type: DataTypes.STRING(32) },
  to_store_name: { type: DataTypes.STRING(255) },
  status: { type: DataTypes.STRING(32), defaultValue: 'active' },
  create_user: { type: DataTypes.STRING(64) },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  update_user: { type: DataTypes.STRING(64) },
  update_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_FREIGHT_RECORD', timestamps: false });

// 运费记录按商品分摊明细，用于销售时取商品最近一次运费
const FreightRecordItem = sequelize.define('FreightRecordItem', {
  item_id: { type: DataTypes.BIGINT(20), primaryKey: true, autoIncrement: true },
  freight_id: { type: DataTypes.STRING(32), allowNull: false },
  product_id: { type: DataTypes.STRING(32) },
  sn_id: { type: DataTypes.STRING(32) },
  sn_code: { type: DataTypes.STRING(128) },
  quantity: { type: DataTypes.INTEGER, defaultValue: 1 },
  allocated_amount: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  unit_amount: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_FREIGHT_RECORD_ITEM', timestamps: false });

// 采购申请明细
const PurchaseRequestItem = sequelize.define('PurchaseRequestItem', {
  zero_cost_proof: { type: DataTypes.JSON, allowNull: true },
  item_id: { type: DataTypes.BIGINT(20), primaryKey: true, autoIncrement: true },
  request_id: { type: DataTypes.STRING(32), allowNull: false },
  product_id: { type: DataTypes.STRING(32), allowNull: true },
  product_name: { type: DataTypes.STRING(255) },
  product_code: { type: DataTypes.STRING(64), comment: '商品编码快照' },
  manufacturer_code: { type: DataTypes.STRING(512), comment: '厂商编码快照' },
  pn_code: { type: DataTypes.STRING(64) },
  is_used_product: { type: DataTypes.TINYINT(1), defaultValue: 0 },
  gross_profit_cost_mode: { type: DataTypes.STRING(24), allowNull: true, comment: '采购选择的商品毛利成本口径：COMPANY_PRICE公司定价，PURCHASE_PRICE采购价' },
  direct_inbound: { type: DataTypes.TINYINT(1), defaultValue: 0 },
  direct_inbound_sn_code: { type: DataTypes.STRING(128) },
  source_sn_id: { type: DataTypes.STRING(32), comment: '特殊仓采购转换来源SN' },
  target_location_id: { type: DataTypes.STRING(32), comment: '特殊仓采购转换目标库位' },
  quantity: { type: DataTypes.INTEGER, allowNull: false },
  unit_price: { type: DataTypes.DECIMAL(12, 2) },
  subtotal: { type: DataTypes.DECIMAL(12, 2) },
  rebate_deduction: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  goods_type_id: { type: DataTypes.STRING(32), comment: '关联货型配置ID' },
  product_type: { type: DataTypes.STRING(128), comment: '货型名称快照' },
  store_allocations: { type: DataTypes.TEXT },
  selected_resource_types: { type: DataTypes.TEXT },
  new_product_payload: { type: DataTypes.TEXT, comment: '二手商品完整建档信息JSON' }
}, { tableName: 'T_PURCHASE_REQUEST_ITEM', timestamps: false });

// 采购单
const PurchaseOrder = sequelize.define('PurchaseOrder', {
  order_id: { type: DataTypes.STRING(32), primaryKey: true },
  order_no: { type: DataTypes.STRING(64), unique: true, allowNull: false },
  request_id: { type: DataTypes.STRING(32) },
  store_id: { type: DataTypes.STRING(32), allowNull: false },
  supplier_id: { type: DataTypes.STRING(32), allowNull: false },
  total_amount: { type: DataTypes.DECIMAL(12, 2) },
  total_quantity: { type: DataTypes.INTEGER },
  status: { type: DataTypes.STRING(32), defaultValue: 'purchased' },
  create_user: { type: DataTypes.STRING(64) }
}, { tableName: 'T_PURCHASE_ORDER', timestamps: false });

// 采购单明细
const PurchaseOrderItem = sequelize.define('PurchaseOrderItem', {
  item_id: { type: DataTypes.BIGINT(20), primaryKey: true, autoIncrement: true },
  order_id: { type: DataTypes.STRING(32), allowNull: false },
  product_id: { type: DataTypes.STRING(32), allowNull: false },
  product_name: { type: DataTypes.STRING(255) },
  pn_code: { type: DataTypes.STRING(64) },
  quantity: { type: DataTypes.INTEGER, allowNull: false },
  unit_price: { type: DataTypes.DECIMAL(12, 2) },
  subtotal: { type: DataTypes.DECIMAL(12, 2) }
}, { tableName: 'T_PURCHASE_ORDER_ITEM', timestamps: false });

// 采购退单/采购数量调整单
const PurchaseAdjustment = sequelize.define('PurchaseAdjustment', {
  adjustment_id: { type: DataTypes.STRING(32), primaryKey: true },
  adjustment_no: { type: DataTypes.STRING(64), unique: true, allowNull: false },
  request_id: { type: DataTypes.STRING(32), allowNull: false },
  request_no: { type: DataTypes.STRING(64) },
  store_id: { type: DataTypes.STRING(32) },
  distributor_id: { type: DataTypes.STRING(32), comment: '采购调整所属经销商快照' },
  supplier_id: { type: DataTypes.STRING(32) },
  supplier_name: { type: DataTypes.STRING(255) },
  total_quantity_delta: { type: DataTypes.INTEGER, defaultValue: 0 },
  total_amount_delta: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  reason: { type: DataTypes.STRING(512) },
  status: { type: DataTypes.STRING(32), defaultValue: 'completed' },
  create_user: { type: DataTypes.STRING(64) },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_PURCHASE_ADJUSTMENT', timestamps: false });

// 采购退单/采购数量调整明细
const PurchaseAdjustmentItem = sequelize.define('PurchaseAdjustmentItem', {
  item_id: { type: DataTypes.BIGINT(20), primaryKey: true, autoIncrement: true },
  adjustment_id: { type: DataTypes.STRING(32), allowNull: false },
  request_item_id: { type: DataTypes.BIGINT(20), allowNull: false },
  inbound_id: { type: DataTypes.STRING(32) },
  inbound_item_id: { type: DataTypes.BIGINT(20) },
  store_id: { type: DataTypes.STRING(32) },
  product_id: { type: DataTypes.STRING(32), allowNull: false },
  product_name: { type: DataTypes.STRING(255) },
  unit_price: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  original_quantity: { type: DataTypes.INTEGER, defaultValue: 0 },
  received_quantity: { type: DataTypes.INTEGER, defaultValue: 0 },
  pending_quantity_before: { type: DataTypes.INTEGER, defaultValue: 0 },
  target_quantity: { type: DataTypes.INTEGER, defaultValue: 0 },
  quantity_delta: { type: DataTypes.INTEGER, defaultValue: 0 },
  amount_delta: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  remark: { type: DataTypes.STRING(512) }
}, { tableName: 'T_PURCHASE_ADJUSTMENT_ITEM', timestamps: false });

// ----------------------------------------
// 销售模型
// ----------------------------------------

// 销售订单
const Order = sequelize.define('Order', {
  shipment_freight: { type: DataTypes.JSON },
  order_id: { type: DataTypes.STRING(32), primaryKey: true },
  order_no: { type: DataTypes.STRING(64), unique: true, allowNull: false },
  store_id: { type: DataTypes.STRING(32), allowNull: false },
  create_staff_id: { type: DataTypes.BIGINT(20) },
  create_user: { type: DataTypes.STRING(64) },
  operator_staff_id: { type: DataTypes.BIGINT(20), comment: '销售经手人员工ID' },
  operator_name: { type: DataTypes.STRING(64), comment: '销售经手人姓名快照' },
  customer_name: { type: DataTypes.STRING(64) },
  customer_phone: { type: DataTypes.STRING(32) },
  customer_source: { type: DataTypes.STRING(64) },
  customer_source_detail: { type: DataTypes.STRING(128) },
  auxiliary_sales_list: { type: DataTypes.JSON },
  total_amount: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  discount_amount: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  national_subsidy: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  education_subsidy: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  deposit_deduction_total: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  deposit_items: { type: DataTypes.JSON },
  actual_payment: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  invoice_status: { type: DataTypes.STRING(32), defaultValue: '不开票' },
  invoice_info: { type: DataTypes.TEXT },
  invoice_amount: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  order_status: { type: DataTypes.STRING(32), defaultValue: 'completed' },
  submit_user: { type: DataTypes.STRING(64) },
  submit_time: { type: DataTypes.DATE },
  approve_user: { type: DataTypes.STRING(64) },
  approve_time: { type: DataTypes.DATE },
  approve_comment: { type: DataTypes.STRING(1000) },
  mall_report_status: { type: DataTypes.STRING(32), comment: '商场上报状态：reported 表示已上报' },
  mall_report_time: { type: DataTypes.DATE, comment: '商场上报时间' },
  mall_report_staff_id: { type: DataTypes.BIGINT(20), comment: '商场上报操作人员工ID' },
  mall_report_staff_name: { type: DataTypes.STRING(64), comment: '商场上报操作人姓名快照' },
  inventory_reserved: { type: DataTypes.TINYINT(1), allowNull: false, defaultValue: 0 },
  subsidy_status: { type: DataTypes.STRING(32) },
  subsidy_person: { type: DataTypes.STRING(64) },
  subsidy_id: { type: DataTypes.STRING(32) },
  subsidy_photos: { type: DataTypes.JSON },
  product_photo_urls: { type: DataTypes.JSON },
  education_subsidy_photo_url: { type: DataTypes.TEXT },
  education_subsidy_coupon_code: { type: DataTypes.STRING(128) },
  education_subsidy_ocr_text: { type: DataTypes.TEXT },
  personal_info_photo: { type: DataTypes.JSON },
  remark: { type: DataTypes.TEXT },
  archive_time: { type: DataTypes.DATE },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  update_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  is_deleted: { type: DataTypes.TINYINT(1), defaultValue: 0 }
}, { tableName: 'T_ORDER', timestamps: false });

// 订单明细
const OrderItem = sequelize.define('OrderItem', {
  item_id: { type: DataTypes.BIGINT(20), primaryKey: true, autoIncrement: true },
  order_id: { type: DataTypes.STRING(32), allowNull: false },
  product_id: { type: DataTypes.STRING(32), allowNull: true },
  product_name: { type: DataTypes.STRING(255) },
  pn_code: { type: DataTypes.STRING(64) },
  sn_id: { type: DataTypes.STRING(32) },
  sn_code: { type: DataTypes.STRING(128) },
  imei1: { type: DataTypes.STRING(32) },
  imei2: { type: DataTypes.STRING(32) },
  sale_price: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
  quantity: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
  subtotal: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
  original_inventory_cost: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  original_pickup_price: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  supplier_id: { type: DataTypes.STRING(32), comment: '采购来源供应商ID快照' },
  supplier_name: { type: DataTypes.STRING(255), comment: '采购来源供应商名称快照' },
  current_pickup_price_at_sale: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  p0_difference_amount: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  cost_adjustment_amount: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  sales_settlement_cost: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  sales_gross_profit: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  freight_cost: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0, comment: '销售时扣减的最近一次运费成本' },
  use_gov_subsidy: { type: DataTypes.TINYINT(1), defaultValue: 0 },
  use_edu_subsidy: { type: DataTypes.TINYINT(1), defaultValue: 0 },
  education_subsidy_amount: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0, comment: '本商品行教育优惠金额' },
  use_sales_report: { type: DataTypes.TINYINT(1), defaultValue: 0 },
  selected_resource_types: { type: DataTypes.TEXT }
}, { tableName: 'T_ORDER_ITEM', timestamps: false });

// 订单支付记录
const OrderPayment = sequelize.define('OrderPayment', {
  coupon_snapshot: { type: DataTypes.JSON, allowNull: true },
  payment_id: { type: DataTypes.BIGINT(20), primaryKey: true, autoIncrement: true },
  order_id: { type: DataTypes.STRING(32), allowNull: false },
  payment_method: { type: DataTypes.STRING(64), allowNull: false },
  deposit_id: { type: DataTypes.STRING(32) },
  amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
  payment_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_ORDER_PAYMENT', timestamps: false });

// 销售退单申请
const SalesReturnRequest = sequelize.define('SalesReturnRequest', {
  return_id: { type: DataTypes.STRING(32), primaryKey: true },
  return_no: { type: DataTypes.STRING(64), unique: true, allowNull: false },
  order_id: { type: DataTypes.STRING(32), allowNull: false },
  order_no: { type: DataTypes.STRING(64), allowNull: false },
  store_id: { type: DataTypes.STRING(32), allowNull: false },
  customer_name: { type: DataTypes.STRING(64) },
  customer_phone: { type: DataTypes.STRING(32) },
  return_type: { type: DataTypes.STRING(32), defaultValue: 'full' },
  refund_amount: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  return_gov_subsidy: { type: DataTypes.TINYINT(1), defaultValue: 0, comment: '是否退回已核销国补资格' },
  policy_subsidy_refund_amount: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0, comment: '退回国补资格时冲减的政策补贴应收' },
  refund_choice: { type: DataTypes.STRING(16), defaultValue: 'yes' },
  refund_method: { type: DataTypes.STRING(32) },
  refund_proof_urls: { type: DataTypes.TEXT },
  refund_bank_info: { type: DataTypes.TEXT },
  resource_return_actions: { type: DataTypes.TEXT, comment: '退单时资源权益处理快照' },
  reason: { type: DataTypes.STRING(512) },
  status: { type: DataTypes.STRING(32), defaultValue: 'pending' },
  approval_stage: { type: DataTypes.STRING(32), defaultValue: 'pending_store' },
  store_review_user: { type: DataTypes.STRING(64) },
  store_review_comment: { type: DataTypes.STRING(512) },
  store_review_time: { type: DataTypes.DATE },
  deng_review_user: { type: DataTypes.STRING(64) },
  deng_review_comment: { type: DataTypes.STRING(512) },
  deng_review_time: { type: DataTypes.DATE },
  li_review_user: { type: DataTypes.STRING(64) },
  li_review_comment: { type: DataTypes.STRING(512) },
  li_review_time: { type: DataTypes.DATE },
  distributor_review_user: { type: DataTypes.STRING(64) },
  distributor_review_comment: { type: DataTypes.STRING(512) },
  distributor_review_time: { type: DataTypes.DATE },
  create_staff_id: { type: DataTypes.BIGINT(20) },
  create_user: { type: DataTypes.STRING(64) },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  update_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_SALES_RETURN_REQUEST', timestamps: false });

const SalesReturnRequestItem = sequelize.define('SalesReturnRequestItem', {
  item_id: { type: DataTypes.BIGINT(20), primaryKey: true, autoIncrement: true },
  return_id: { type: DataTypes.STRING(32), allowNull: false },
  order_item_id: { type: DataTypes.BIGINT(20) },
  product_id: { type: DataTypes.STRING(32) },
  product_name: { type: DataTypes.STRING(255) },
  pn_code: { type: DataTypes.STRING(64) },
  sn_code: { type: DataTypes.STRING(128) },
  quantity: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
  unit_price: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  subtotal: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 }
}, { tableName: 'T_SALES_RETURN_REQUEST_ITEM', timestamps: false });

// 销售退单负向结算。金额字段均按会计方向保存为负数，原销售订单和原收款流水不改写。
const SalesReturnSettlement = sequelize.define('SalesReturnSettlement', {
  settlement_id: { type: DataTypes.STRING(32), primaryKey: true },
  settlement_no: { type: DataTypes.STRING(64), unique: true, allowNull: false },
  return_id: { type: DataTypes.STRING(32), unique: true, allowNull: false },
  return_no: { type: DataTypes.STRING(64), allowNull: false },
  order_id: { type: DataTypes.STRING(32), allowNull: false },
  order_no: { type: DataTypes.STRING(64), allowNull: false },
  store_id: { type: DataTypes.STRING(32), allowNull: false },
  user_receivable_amount: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0, comment: '负向用户应收' },
  customer_received_amount: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0, comment: '负向客户实收' },
  policy_subsidy_receivable_amount: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0, comment: '负向政策补贴应收' },
  education_subsidy_amount: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0, comment: '负向教育补贴' },
  customer_refund_amount: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0, comment: '待退客户实付正数金额' },
  settlement_status: { type: DataTypes.STRING(32), defaultValue: 'pending_refund', comment: '结算状态' },
  refund_method: { type: DataTypes.STRING(128) },
  refund_remark: { type: DataTypes.STRING(512) },
  finance_confirm_user: { type: DataTypes.STRING(64) },
  finance_confirm_time: { type: DataTypes.DATE },
  red_invoice_status: { type: DataTypes.STRING(32), defaultValue: 'not_required', comment: '红字发票处理状态' },
  red_invoice_id: { type: DataTypes.STRING(32) },
  snapshot_json: { type: DataTypes.TEXT },
  create_user: { type: DataTypes.STRING(64) },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  update_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_SALES_RETURN_SETTLEMENT', timestamps: false });

const SalesReturnSettlementItem = sequelize.define('SalesReturnSettlementItem', {
  settlement_item_id: { type: DataTypes.STRING(32), primaryKey: true },
  settlement_id: { type: DataTypes.STRING(32), allowNull: false },
  return_id: { type: DataTypes.STRING(32), allowNull: false },
  order_item_id: { type: DataTypes.BIGINT(20) },
  product_id: { type: DataTypes.STRING(32) },
  product_name: { type: DataTypes.STRING(255) },
  quantity: { type: DataTypes.INTEGER, defaultValue: 0 },
  user_receivable_amount: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  customer_received_amount: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  policy_subsidy_receivable_amount: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  education_subsidy_amount: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_SALES_RETURN_SETTLEMENT_ITEM', timestamps: false });

const SalesReturnRedInvoice = sequelize.define('SalesReturnRedInvoice', {
  red_invoice_id: { type: DataTypes.STRING(32), primaryKey: true },
  return_id: { type: DataTypes.STRING(32), allowNull: false },
  settlement_id: { type: DataTypes.STRING(32), allowNull: false },
  order_id: { type: DataTypes.STRING(32), allowNull: false },
  order_no: { type: DataTypes.STRING(64), allowNull: false },
  amount: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  status: { type: DataTypes.STRING(32), defaultValue: 'pending', comment: '处理状态' },
  invoice_no: { type: DataTypes.STRING(128) },
  create_user: { type: DataTypes.STRING(64) },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  confirm_user: { type: DataTypes.STRING(64) },
  confirm_time: { type: DataTypes.DATE }
}, { tableName: 'T_SALES_RETURN_RED_INVOICE', timestamps: false });

// 订单补录金额。金额方向在录入时保存快照，避免字典修改后历史毛利漂移。
const OrderSupplement = sequelize.define('OrderSupplement', {
  express_no: { type: DataTypes.STRING(128), comment: '快递单号' },
  freight_platform_id: { type: DataTypes.STRING(32) },
  freight_platform_name: { type: DataTypes.STRING(64) },
  supplement_id: { type: DataTypes.STRING(32), primaryKey: true },
  order_id: { type: DataTypes.STRING(32), allowNull: false },
  item_id: { type: DataTypes.STRING(64) },
  item_name: { type: DataTypes.STRING(128), allowNull: false },
  amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
  amount_type: { type: DataTypes.STRING(16), allowNull: false, defaultValue: 'increase' },
  content: { type: DataTypes.STRING(500) },
  proof_photo_url: { type: DataTypes.STRING(1024) },
  coupon_code: { type: DataTypes.STRING(128) },
  coupon_ocr_text: { type: DataTypes.TEXT },
  create_staff_id: { type: DataTypes.BIGINT(20) },
  create_user: { type: DataTypes.STRING(64) },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  update_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  is_deleted: { type: DataTypes.TINYINT(1), defaultValue: 0 }
}, { tableName: 'T_ORDER_SUPPLEMENT', timestamps: false });

// 订单经营毛利快照。所有后续经营看板和员工业绩基础毛利均读取此表。
const OrderGrossProfit = sequelize.define('OrderGrossProfit', {
  gross_profit_id: { type: DataTypes.STRING(32), primaryKey: true },
  order_id: { type: DataTypes.STRING(32), allowNull: false, unique: true },
  order_no: { type: DataTypes.STRING(64), allowNull: false },
  store_id: { type: DataTypes.STRING(32), allowNull: false },
  formula_version: { type: DataTypes.STRING(32), allowNull: false },
  received_amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0, comment: '兼容旧版用户实收字段，不再用于新公式' },
  receivable_amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0, comment: '用户应收' },
  settlement_cost_amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0, comment: '兼容旧版销售结算成本字段' },
  product_pricing_amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0, comment: '订单产品定价合计' },
  payment_fee_amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
  invoice_amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
  vat_taxable_amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
  vat_amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
  supplement_amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
  freight_cost_amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
  gross_profit_amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
  payment_fee_details: { type: DataTypes.JSON },
  settlement_cost_details: { type: DataTypes.JSON, comment: '兼容旧版销售结算成本明细' },
  product_pricing_details: { type: DataTypes.JSON },
  supplement_details: { type: DataTypes.JSON },
  snapshot_status: { type: DataTypes.STRING(16), allowNull: false, defaultValue: 'draft' },
  calculated_by: { type: DataTypes.STRING(64) },
  calculated_at: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  update_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_ORDER_GROSS_PROFIT', timestamps: false });

// 产品端结算单。由已最终归档的销售订单一对一生成，不产生新的库存动作。
// 产品端毛利只记录产品定价/结算价与实际采购成本的提货差；厂家返利、价保等政策仍走独立政策链路。
const ProductProfitIncome = sequelize.define('ProductProfitIncome', {
  entry_id: { type: DataTypes.STRING(32), primaryKey: true },
  entry_key: { type: DataTypes.STRING(160), allowNull: false, unique: true },
  entry_type: { type: DataTypes.STRING(32), allowNull: false },
  settlement_id: { type: DataTypes.STRING(32), allowNull: false },
  source_order_id: { type: DataTypes.STRING(32) },
  source_order_no: { type: DataTypes.STRING(64) },
  store_id: { type: DataTypes.STRING(32), allowNull: false },
  amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
  business_date: { type: DataTypes.DATE, allowNull: false },
  reverses_entry_id: { type: DataTypes.STRING(32), unique: true },
  detail_json: { type: DataTypes.JSON },
  create_user: { type: DataTypes.STRING(64) }
}, { tableName: 'T_PRODUCT_PROFIT_INCOME', timestamps: false });

const ProductSettlementOrder = sequelize.define('ProductSettlementOrder', {
  settlement_id: { type: DataTypes.STRING(32), primaryKey: true },
  settlement_no: { type: DataTypes.STRING(64), unique: true, allowNull: false },
  source_order_id: { type: DataTypes.STRING(32), allowNull: false, unique: true },
  source_order_no: { type: DataTypes.STRING(64), allowNull: false },
  distributor_id: { type: DataTypes.STRING(32) },
  region_id: { type: DataTypes.STRING(32) },
  store_id: { type: DataTypes.STRING(32), allowNull: false },
  business_date: { type: DataTypes.DATE, allowNull: false },
  product_pricing_amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
  purchase_cost_amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
  gross_profit_amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
  cost_pending_amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
  status: { type: DataTypes.STRING(32), allowNull: false, defaultValue: 'posted' },
  formula_version: { type: DataTypes.STRING(32), allowNull: false },
  create_user: { type: DataTypes.STRING(64) },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  update_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_PRODUCT_SETTLEMENT_ORDER', timestamps: false });

const ProductSettlementItem = sequelize.define('ProductSettlementItem', {
  settlement_item_id: { type: DataTypes.BIGINT(20), primaryKey: true, autoIncrement: true },
  settlement_id: { type: DataTypes.STRING(32), allowNull: false },
  source_order_item_id: { type: DataTypes.BIGINT(20), allowNull: false },
  product_id: { type: DataTypes.STRING(32) },
  product_name: { type: DataTypes.STRING(255) },
  pn_code: { type: DataTypes.STRING(64) },
  sn_id: { type: DataTypes.STRING(32) },
  sn_code: { type: DataTypes.STRING(128) },
  quantity: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
  product_unit_price: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
  product_price_source: { type: DataTypes.STRING(64) },
  purchase_unit_cost: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
  purchase_cost_amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
  cost_method: { type: DataTypes.STRING(64), allowNull: false },
  cost_source: { type: DataTypes.STRING(128) },
  cost_status: { type: DataTypes.STRING(32), allowNull: false, defaultValue: 'ready' },
  gross_profit_amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_PRODUCT_SETTLEMENT_ITEM', timestamps: false });

// 销售退货完成后生成的产品端负向调整单，原产品端结算单保持不变。
const ProductSettlementAdjustment = sequelize.define('ProductSettlementAdjustment', {
  adjustment_id: { type: DataTypes.STRING(32), primaryKey: true },
  adjustment_no: { type: DataTypes.STRING(64), unique: true, allowNull: false },
  source_return_id: { type: DataTypes.STRING(32), allowNull: false, unique: true },
  source_return_no: { type: DataTypes.STRING(64), allowNull: false },
  source_order_id: { type: DataTypes.STRING(32), allowNull: false },
  source_order_no: { type: DataTypes.STRING(64), allowNull: false },
  distributor_id: { type: DataTypes.STRING(32) },
  region_id: { type: DataTypes.STRING(32) },
  store_id: { type: DataTypes.STRING(32), allowNull: false },
  business_date: { type: DataTypes.DATE, allowNull: false },
  product_pricing_amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
  purchase_cost_amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
  gross_profit_amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
  cost_pending_amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
  status: { type: DataTypes.STRING(32), allowNull: false, defaultValue: 'posted' },
  formula_version: { type: DataTypes.STRING(32), allowNull: false },
  create_user: { type: DataTypes.STRING(64) },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_PRODUCT_SETTLEMENT_ADJUSTMENT', timestamps: false });

const ProductSettlementAdjustmentItem = sequelize.define('ProductSettlementAdjustmentItem', {
  adjustment_item_id: { type: DataTypes.BIGINT(20), primaryKey: true, autoIncrement: true },
  adjustment_id: { type: DataTypes.STRING(32), allowNull: false },
  source_return_item_id: { type: DataTypes.BIGINT(20), allowNull: false },
  source_order_item_id: { type: DataTypes.BIGINT(20), allowNull: false },
  product_id: { type: DataTypes.STRING(32) },
  product_name: { type: DataTypes.STRING(255) },
  pn_code: { type: DataTypes.STRING(64) },
  sn_id: { type: DataTypes.STRING(32) },
  sn_code: { type: DataTypes.STRING(128) },
  quantity: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
  product_unit_price: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
  product_pricing_amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
  purchase_unit_cost: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
  purchase_cost_amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
  cost_method: { type: DataTypes.STRING(64), allowNull: false },
  cost_status: { type: DataTypes.STRING(32), allowNull: false, defaultValue: 'ready' },
  gross_profit_amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_PRODUCT_SETTLEMENT_ADJUSTMENT_ITEM', timestamps: false });

// 销售退货完成后创建负向毛利台账。
// 每个原订单参与人保存一条记录，使退货影响体现到个人业绩，且不修改原始快照。
const SalesReturnGrossProfitLedger = sequelize.define('SalesReturnGrossProfitLedger', {
  ledger_id: { type: DataTypes.STRING(32), primaryKey: true },
  return_id: { type: DataTypes.STRING(32), allowNull: false },
  return_no: { type: DataTypes.STRING(64), allowNull: false },
  order_id: { type: DataTypes.STRING(32), allowNull: false },
  order_no: { type: DataTypes.STRING(64), allowNull: false },
  store_id: { type: DataTypes.STRING(32), allowNull: false },
  participant_key: { type: DataTypes.STRING(128), allowNull: false },
  staff_id: { type: DataTypes.BIGINT(20) },
  employee_name: { type: DataTypes.STRING(64), allowNull: false },
  participant_role: { type: DataTypes.STRING(32), allowNull: false, defaultValue: 'primary' },
  returned_sales_amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
  gross_profit_amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
  reason: { type: DataTypes.STRING(512), allowNull: false },
  create_user: { type: DataTypes.STRING(64) },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_SALES_RETURN_GROSS_PROFIT', timestamps: false });

// 定金单
const DepositOrder = sequelize.define('DepositOrder', {
  deposit_id: { type: DataTypes.STRING(32), primaryKey: true },
  deposit_no: { type: DataTypes.STRING(64), unique: true, allowNull: false },
  reserved_product: { type: DataTypes.STRING(300), comment: '预定商品' },
  store_id: { type: DataTypes.STRING(32), allowNull: false },
  customer_name: { type: DataTypes.STRING(64) },
  customer_phone: { type: DataTypes.STRING(32) },
  customer_source: { type: DataTypes.STRING(64) },
  amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
  payment_method: { type: DataTypes.STRING(128), allowNull: false, comment: '收取定金时的收款方式' },
  redeemed_amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
  refunded_amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
  status: { type: DataTypes.STRING(32), defaultValue: 'available' },
  related_order_id: { type: DataTypes.STRING(32) },
  related_order_no: { type: DataTypes.STRING(64) },
  remark: { type: DataTypes.TEXT },
  create_staff_id: { type: DataTypes.BIGINT(20) },
  create_user: { type: DataTypes.STRING(64) },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  archive_user: { type: DataTypes.STRING(64) },
  archive_time: { type: DataTypes.DATE },
  update_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  is_deleted: { type: DataTypes.TINYINT(1), defaultValue: 0 }
}, { tableName: 'T_DEPOSIT_ORDER', timestamps: false });

// 定金退款记录。当前不处理资金账户，只记录业务事实。
const DepositRefund = sequelize.define('DepositRefund', {
  refund_id: { type: DataTypes.STRING(32), primaryKey: true },
  refund_no: { type: DataTypes.STRING(64), unique: true, allowNull: false },
  deposit_id: { type: DataTypes.STRING(32), allowNull: false },
  amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
  reason: { type: DataTypes.STRING(512) },
  refund_choice: { type: DataTypes.STRING(16), defaultValue: 'yes' },
  refund_method: { type: DataTypes.STRING(32) },
  refund_proof_urls: { type: DataTypes.TEXT },
  refund_bank_info: { type: DataTypes.TEXT },
  status: { type: DataTypes.STRING(32), defaultValue: 'pending' },
  approval_stage: { type: DataTypes.STRING(32), defaultValue: 'pending_store' },
  store_review_user: { type: DataTypes.STRING(64) },
  store_review_comment: { type: DataTypes.STRING(512) },
  store_review_time: { type: DataTypes.DATE },
  deng_review_user: { type: DataTypes.STRING(64) },
  deng_review_comment: { type: DataTypes.STRING(512) },
  deng_review_time: { type: DataTypes.DATE },
  li_review_user: { type: DataTypes.STRING(64) },
  li_review_comment: { type: DataTypes.STRING(512) },
  li_review_time: { type: DataTypes.DATE },
  create_staff_id: { type: DataTypes.BIGINT(20) },
  create_user: { type: DataTypes.STRING(64) },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_DEPOSIT_REFUND', timestamps: false });

// 定金核销记录
const DepositRedemption = sequelize.define('DepositRedemption', {
  redemption_id: { type: DataTypes.STRING(32), primaryKey: true },
  deposit_id: { type: DataTypes.STRING(32), allowNull: false },
  order_id: { type: DataTypes.STRING(32), allowNull: false },
  order_no: { type: DataTypes.STRING(64) },
  amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
  status: { type: DataTypes.STRING(32), defaultValue: 'active' },
  void_reason: { type: DataTypes.STRING(512) },
  void_time: { type: DataTypes.DATE },
  create_staff_id: { type: DataTypes.BIGINT(20) },
  create_user: { type: DataTypes.STRING(64) },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_DEPOSIT_REDEMPTION', timestamps: false });

// 订单附件
const OrderAttachment = sequelize.define('OrderAttachment', {
  attach_id: { type: DataTypes.BIGINT(20), primaryKey: true, autoIncrement: true },
  order_id: { type: DataTypes.STRING(32), allowNull: false },
  attach_type: { type: DataTypes.STRING(64) },
  file_url: { type: DataTypes.STRING(1024), allowNull: false }
}, { tableName: 'T_ORDER_ATTACHMENT', timestamps: false });

// ----------------------------------------
// 库房操作模型
// ----------------------------------------

const NonPurchaseReceipt = sequelize.define('NonPurchaseReceipt', {
  receipt_id: { type: DataTypes.STRING(32), primaryKey: true },
  receipt_no: { type: DataTypes.STRING(64), allowNull: false, unique: true },
  request_key: { type: DataTypes.STRING(64), allowNull: false, unique: true },
  source_type: { type: DataTypes.STRING(32), allowNull: false },
  order_id: { type: DataTypes.STRING(32) },
  order_no: { type: DataTypes.STRING(64) },
  store_id: { type: DataTypes.STRING(32), allowNull: false },
  distributor_id: { type: DataTypes.STRING(32) },
  applicant_staff_id: { type: DataTypes.BIGINT, allowNull: false },
  applicant_name: { type: DataTypes.STRING(64), allowNull: false },
  reason: { type: DataTypes.STRING(1000), allowNull: false },
  payload_json: { type: DataTypes.TEXT('long'), allowNull: false },
  status: { type: DataTypes.STRING(32), allowNull: false, defaultValue: 'pending' },
  total_amount: { type: DataTypes.DECIMAL(12, 2), allowNull: true },
  inbound_id: { type: DataTypes.STRING(32) },
  adjustment_id: { type: DataTypes.STRING(32) },
  reviewer_name: { type: DataTypes.STRING(64) },
  review_time: { type: DataTypes.DATE },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  update_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_NON_PURCHASE_RECEIPT', timestamps: false });

// 入库单
const Inbound = sequelize.define('Inbound', {
  inbound_id: { type: DataTypes.STRING(32), primaryKey: true },
  inbound_no: { type: DataTypes.STRING(64), unique: true, allowNull: false },
  store_id: { type: DataTypes.STRING(32), allowNull: false },
  source_type: { type: DataTypes.STRING(32) },
  source_no: { type: DataTypes.STRING(64) },
  purchase_request_id: { type: DataTypes.STRING(32) },
  total_amount: { type: DataTypes.DECIMAL(12, 2) },
  total_quantity: { type: DataTypes.INTEGER },
  status: { type: DataTypes.STRING(32), defaultValue: 'pending' },
  create_user: { type: DataTypes.STRING(64) },
  receive_user: { type: DataTypes.STRING(64) },
  receive_time: { type: DataTypes.DATE },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  update_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_INBOUND', timestamps: false });

// 入库明细
const InboundItem = sequelize.define('InboundItem', {
  item_id: { type: DataTypes.BIGINT(20), primaryKey: true, autoIncrement: true },
  inbound_id: { type: DataTypes.STRING(32), allowNull: false },
  product_id: { type: DataTypes.STRING(32), allowNull: false },
  product_name: { type: DataTypes.STRING(255) },
  pn_code: { type: DataTypes.STRING(64) },
  sn_id: { type: DataTypes.STRING(32) },
  sn_code: { type: DataTypes.STRING(128) },
  unit_price: { type: DataTypes.DECIMAL(12, 2) },
  original_pickup_price: { type: DataTypes.DECIMAL(12, 2) },
  quantity: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
  received_quantity: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  received_sn_codes: { type: DataTypes.TEXT },
  receive_user: { type: DataTypes.STRING(64) },
  receive_time: { type: DataTypes.DATE },
  remark: { type: DataTypes.STRING(512) },
  location_id: { type: DataTypes.STRING(32) },
  inventory_type: { type: DataTypes.STRING(32), defaultValue: 'normal_qty' },
  product_type: { type: DataTypes.STRING(32), comment: '货型：正规货/国补货/纯二批' },
  store_allocations: { type: DataTypes.TEXT },
  selected_resource_types: { type: DataTypes.TEXT },
  purchase_request_item_id: { type: DataTypes.BIGINT(20) },
  gross_profit_use_standard_price: { type: DataTypes.TINYINT(1), allowNull: true },
  gross_profit_uplift_amount: { type: DataTypes.DECIMAL(12, 2), allowNull: true }
}, { tableName: 'T_INBOUND_ITEM', timestamps: false });

// 入库明细与实际接收SN的不可变关联。SN后续调拨、销售退回或改码不改变采购入库归属。
const InboundItemSn = sequelize.define('InboundItemSn', {
  inbound_item_sn_id: { type: DataTypes.BIGINT(20), primaryKey: true, autoIncrement: true },
  inbound_id: { type: DataTypes.STRING(32), allowNull: false },
  inbound_item_id: { type: DataTypes.BIGINT(20), allowNull: false },
  sn_id: { type: DataTypes.STRING(32), allowNull: false },
  sn_code: { type: DataTypes.STRING(128), allowNull: false },
  product_id: { type: DataTypes.STRING(32), allowNull: false },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_INBOUND_ITEM_SN', timestamps: false });

// 出库单
const Outbound = sequelize.define('Outbound', {
  outbound_id: { type: DataTypes.STRING(32), primaryKey: true },
  outbound_no: { type: DataTypes.STRING(64), unique: true, allowNull: false },
  store_id: { type: DataTypes.STRING(32), allowNull: false },
  dest_store_id: { type: DataTypes.STRING(32) },
  out_type: { type: DataTypes.STRING(32) },
  source_order_no: { type: DataTypes.STRING(64) },
  total_quantity: { type: DataTypes.INTEGER },
  status: { type: DataTypes.STRING(32), defaultValue: 'pending' },
  create_user: { type: DataTypes.STRING(64) }
}, { tableName: 'T_OUTBOUND', timestamps: false });

// 出库明细
const OutboundItem = sequelize.define('OutboundItem', {
  item_id: { type: DataTypes.BIGINT(20), primaryKey: true, autoIncrement: true },
  outbound_id: { type: DataTypes.STRING(32), allowNull: false },
  product_id: { type: DataTypes.STRING(32), allowNull: false },
  sn_id: { type: DataTypes.STRING(32) },
  sn_code: { type: DataTypes.STRING(128) },
  quantity: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 }
}, { tableName: 'T_OUTBOUND_ITEM', timestamps: false });

// 调拨单
const Transfer = sequelize.define('Transfer', {
  rental_only: { type: DataTypes.TINYINT, allowNull: false, defaultValue: 0 },
  express_no: { type: DataTypes.STRING(128), comment: '快递单号' },
  applicant_staff_id: { type: DataTypes.BIGINT(20) },
  transfer_id: { type: DataTypes.STRING(32), primaryKey: true },
  transfer_no: { type: DataTypes.STRING(64), unique: true, allowNull: false },
  from_store_id: { type: DataTypes.STRING(32), allowNull: false },
  to_store_id: { type: DataTypes.STRING(32), allowNull: false },
  freight_platform_id: { type: DataTypes.STRING(32), comment: '配送平台ID' },
  freight_platform_name: { type: DataTypes.STRING(64), comment: '配送平台名称快照' },
  freight_amount: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0, comment: '运费金额' },
  total_quantity: { type: DataTypes.INTEGER },
  outbound_quantity: { type: DataTypes.INTEGER, defaultValue: 0 },
  remaining_quantity: { type: DataTypes.INTEGER, defaultValue: 0 },
  remaining_status: { type: DataTypes.STRING(32), defaultValue: 'pending' },
  status: { type: DataTypes.STRING(32), defaultValue: 'pending' },
  apply_user: { type: DataTypes.STRING(64) },
  confirm_user: { type: DataTypes.STRING(64) },
  inbound_confirm_user: { type: DataTypes.STRING(64) },
  distributor_id: { type: DataTypes.STRING(32) },
  region_id: { type: DataTypes.STRING(32) },
  shipping_photos: { type: DataTypes.JSON },
  receiving_photos: { type: DataTypes.JSON },
  shipping_user: { type: DataTypes.STRING(64) },
  receiving_user: { type: DataTypes.STRING(64) },
  shipping_time: { type: DataTypes.DATE },
  receiving_time: { type: DataTypes.DATE },
  remark: { type: DataTypes.STRING(2000), comment: '调拨备注' },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_TRANSFER', timestamps: false, createdAt: 'create_time', updatedAt: false });

// 调拨明细
const TransferItem = sequelize.define('TransferItem', {
  item_id: { type: DataTypes.BIGINT(20), primaryKey: true, autoIncrement: true },
  transfer_id: { type: DataTypes.STRING(32), allowNull: false },
  product_id: { type: DataTypes.STRING(32), allowNull: false },
  pn_code: { type: DataTypes.STRING(64) },
  sn_id: { type: DataTypes.STRING(32) },
  sn_code: { type: DataTypes.STRING(128) },
  quantity: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 }
}, { tableName: 'T_TRANSFER_ITEM', timestamps: false });

// 库存转换单（拆分/组装）
const InventoryConversion = sequelize.define('InventoryConversion', {
  conversion_id: { type: DataTypes.STRING(32), primaryKey: true },
  conversion_no: { type: DataTypes.STRING(64), unique: true, allowNull: false },
  conversion_type: { type: DataTypes.STRING(32), allowNull: false, comment: '转换类型' },
  store_id: { type: DataTypes.STRING(32), allowNull: false },
  status: { type: DataTypes.STRING(32), defaultValue: 'completed', comment: '处理状态' },
  total_source_cost: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  total_target_cost: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  service_cost: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  remark: { type: DataTypes.STRING(512) },
  void_reason: { type: DataTypes.STRING(512) },
  create_user: { type: DataTypes.STRING(64) },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  void_user: { type: DataTypes.STRING(64) },
  void_time: { type: DataTypes.DATE }
}, { tableName: 'T_INVENTORY_CONVERSION', timestamps: false });

// 库存转换明细
const InventoryConversionItem = sequelize.define('InventoryConversionItem', {
  item_id: { type: DataTypes.BIGINT(20), primaryKey: true, autoIncrement: true },
  conversion_id: { type: DataTypes.STRING(32), allowNull: false },
  line_role: { type: DataTypes.STRING(32), allowNull: false, comment: '明细行角色' },
  product_id: { type: DataTypes.STRING(32) },
  product_name: { type: DataTypes.STRING(255) },
  pn_code: { type: DataTypes.STRING(64) },
  sn_id: { type: DataTypes.STRING(32) },
  sn_code: { type: DataTypes.STRING(128) },
  source_sn_id: { type: DataTypes.STRING(32) },
  source_sn_code: { type: DataTypes.STRING(128) },
  quantity: { type: DataTypes.INTEGER, defaultValue: 1 },
  unit_cost: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  total_cost: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  inventory_type: { type: DataTypes.STRING(32), defaultValue: 'normal_qty' },
  location_id: { type: DataTypes.STRING(32) },
  remark: { type: DataTypes.STRING(512) }
}, { tableName: 'T_INVENTORY_CONVERSION_ITEM', timestamps: false });

// ----------------------------------------
// 财务模型
// ----------------------------------------

// 日结单
const DailyStatement = sequelize.define('DailyStatement', {
  statement_id: { type: DataTypes.STRING(32), primaryKey: true },
  store_id: { type: DataTypes.STRING(32), allowNull: false },
  statement_date: { type: DataTypes.DATEONLY, allowNull: false },
  total_revenue: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  total_order_count: { type: DataTypes.INTEGER, defaultValue: 0 },
  total_settled: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0, comment: '已下账金额' },
  status: { type: DataTypes.STRING(32), defaultValue: 'pending', comment: '结算状态' },
  submit_staff: { type: DataTypes.STRING(64) },
  confirm_staff: { type: DataTypes.STRING(64) }
}, { tableName: 'T_DAILY_STATEMENT', timestamps: false });

// 日结单明细（每笔订单的收款情况）
const DailyStatementDetail = sequelize.define('DailyStatementDetail', {
  detail_id: { type: DataTypes.STRING(64), primaryKey: true },
  statement_id: { type: DataTypes.STRING(32), allowNull: false },
  order_id: { type: DataTypes.STRING(32), allowNull: false },
  order_no: { type: DataTypes.STRING(64) },
  customer_name: { type: DataTypes.STRING(64) },
  payment_method: { type: DataTypes.STRING(128), comment: '收款方式名称' },
  payment_code: { type: DataTypes.STRING(64), comment: '收款方式编码' },
  business_type: { type: DataTypes.STRING(32), defaultValue: 'sales_receipt', comment: '业务类型' },
  unionpay_order_no: { type: DataTypes.STRING(128), comment: '云闪付订单号' },
  source_type: { type: DataTypes.STRING(32), defaultValue: 'system', comment: '数据来源：system/manual' },
  remark: { type: DataTypes.STRING(512) },
  create_user: { type: DataTypes.STRING(64) },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  amount: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0, comment: '收款金额' },
  settlement_account_id: { type: DataTypes.STRING(64), comment: '结算账号ID' },
  settled: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0, comment: '已下账金额' },
  settled_at: { type: DataTypes.DATE, comment: '下账时间' }
}, { tableName: 'T_DAILY_STATEMENT_DETAIL', timestamps: false });

const SubsidyAccountRoute = sequelize.define('SubsidyAccountRoute', {
  region_id: { type: DataTypes.STRING(32), primaryKey: true },
  account_id: { type: DataTypes.STRING(64) },
  update_user: { type: DataTypes.STRING(64) },
  update_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_SUBSIDY_ACCOUNT_ROUTE', timestamps: false });

const SubsidyReceipt = sequelize.define('SubsidyReceipt', {
  receipt_id: { type: DataTypes.STRING(32), primaryKey: true },
  receipt_no: { type: DataTypes.STRING(64), unique: true, allowNull: false },
  region_id: { type: DataTypes.STRING(32), allowNull: false },
  account_id: { type: DataTypes.STRING(64), allowNull: false },
  account_name_snapshot: { type: DataTypes.STRING(128), allowNull: false },
  receipt_date: { type: DataTypes.DATEONLY, allowNull: false },
  bank_reference: { type: DataTypes.STRING(128) },
  amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
  allocated_amount: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  refunded_amount: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  status: { type: DataTypes.STRING(32), defaultValue: 'UNALLOCATED' },
  remark: { type: DataTypes.STRING(512) },
  create_user: { type: DataTypes.STRING(64) },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  reverse_reason: { type: DataTypes.STRING(512) },
  reversed_by: { type: DataTypes.STRING(64) },
  reversed_at: { type: DataTypes.DATE }
}, { tableName: 'T_SUBSIDY_RECEIPT', timestamps: false });

const SubsidyReceiptAllocation = sequelize.define('SubsidyReceiptAllocation', {
  allocation_id: { type: DataTypes.STRING(32), primaryKey: true },
  receipt_id: { type: DataTypes.STRING(32), allowNull: false },
  detail_id: { type: DataTypes.STRING(64), allowNull: false },
  amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
  create_user: { type: DataTypes.STRING(64) },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_SUBSIDY_RECEIPT_ALLOCATION', timestamps: false });

const SubsidyReceivableAdjustment = sequelize.define('SubsidyReceivableAdjustment', {
  adjustment_id: { type: DataTypes.STRING(32), primaryKey: true },
  detail_id: { type: DataTypes.STRING(64), allowNull: false },
  adjustment_type: { type: DataTypes.STRING(32), allowNull: false },
  amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
  finance_category: { type: DataTypes.STRING(128), allowNull: false },
  reason: { type: DataTypes.STRING(512), allowNull: false },
  status: { type: DataTypes.STRING(32), defaultValue: 'PENDING' },
  applicant_id: { type: DataTypes.STRING(32) },
  applicant_name: { type: DataTypes.STRING(64) },
  reviewer_id: { type: DataTypes.STRING(32) },
  reviewer_name: { type: DataTypes.STRING(64) },
  review_comment: { type: DataTypes.STRING(512) },
  review_time: { type: DataTypes.DATE },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_SUBSIDY_RECEIVABLE_ADJUSTMENT', timestamps: false });

// 支出记录
const PersonalAdvanceAccount = sequelize.define('PersonalAdvanceAccount', {
  document_type: { type: DataTypes.STRING(16), primaryKey: true },
  document_id: { type: DataTypes.STRING(64), primaryKey: true },
  account_number: { type: DataTypes.STRING(128), allowNull: false }
}, { tableName: 'T_PERSONAL_ADVANCE_ACCOUNT', timestamps: false });

const Expense = sequelize.define('Expense', {
  prepaid_expense_account_id: { type: DataTypes.STRING(32) },
  expense_id: { type: DataTypes.STRING(32), primaryKey: true },
  expense_no: { type: DataTypes.STRING(64), unique: true, allowNull: false },
  store_id: { type: DataTypes.STRING(32), allowNull: false },
  distributor_id: { type: DataTypes.STRING(32), comment: '费用所属经销商快照' },
  region_id: { type: DataTypes.STRING(32) },
  region_name: { type: DataTypes.STRING(128) },
  expense_type_id: { type: DataTypes.STRING(32) },
  expense_type: { type: DataTypes.STRING(128), allowNull: false },
  expense_items_json: { type: DataTypes.TEXT('long'), comment: '费用单报销类型及金额明细JSON；兼容历史单据保留主类型' },
  expense_party: { type: DataTypes.STRING(255), allowNull: false },
  amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
  settled_amount: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  accounting_month: { type: DataTypes.STRING(7), comment: '费用经营归属月份，格式 YYYY-MM' },
  amortization_start_month: { type: DataTypes.STRING(7), comment: '分月摊销开始月份' },
  amortization_end_month: { type: DataTypes.STRING(7), comment: '分月摊销结束月份（含）' },
  affects_store_profit: { type: DataTypes.TINYINT(1), defaultValue: 1, comment: '是否计入门店经营费用' },
  payment_method: { type: DataTypes.STRING(64), comment: '支付方式' },
  has_invoice: { type: DataTypes.TINYINT(1), defaultValue: 0 },
  invoice_type: { type: DataTypes.STRING(64) },
  invoice_tax_rate: { type: DataTypes.DECIMAL(5, 2), allowNull: true, comment: '票面税率百分数，仅记录' },
  invoice_no: { type: DataTypes.STRING(128) },
  expense_date: { type: DataTypes.DATEONLY },
  attribution_type: { type: DataTypes.STRING(32), defaultValue: 'STORE', comment: '费用归属：个人/门店/产品端/公司/返利' },
  attribution_method: { type: DataTypes.STRING(16), defaultValue: 'AVERAGE', comment: '分摊方式：平均或手工金额' },
  attribution_details_json: { type: DataTypes.TEXT('long'), comment: '费用归属及分摊明细JSON' },
  rebate_settlement_id: { type: DataTypes.STRING(32), comment: '返利归属对应待核销单ID' },
  attachment_urls: { type: DataTypes.TEXT('long') },
  recipient_snapshot_json: { type: DataTypes.TEXT('long'), comment: '费用申请收款方式及收款账户快照' },
  recipient_display: { type: DataTypes.VIRTUAL, get() {
    let data; try { data = JSON.parse(this.getDataValue('recipient_snapshot_json') || 'null'); } catch (_) { return ''; }
    if (data?.mode === 'EXTERNAL_PERSON') return ['外部个人', data.payeeName, data.bankName, data.accountNumber].filter(Boolean).join(' · ');
    if (data?.mode === 'PROFIT_DEDUCTION') return `抵扣毛利：${data.performanceMonth}；${(data.allocations||[]).map(row=>`${row.staffName} ¥${row.amount}`).join('；')}`;
    return data ? data.mode === 'EMPLOYEE' ? `支付至员工账户：${data.payeeName || ''}` : (data.paymentText || `${data.mode === 'UNIT' ? '单位账户' : '其他账户'}：${data.payeeName || ''}；${data.bankName || ''}；${data.accountNumber || ''}`) : '';
  } },
  status: { type: DataTypes.STRING(32), defaultValue: 'pending_approval' },
  applicant_staff_id: { type: DataTypes.BIGINT(20) },
  applicant_name: { type: DataTypes.STRING(64) },
  operator_staff_id: { type: DataTypes.BIGINT(20), comment: '费用经手人员工ID' },
  operator_name: { type: DataTypes.STRING(64), comment: '费用经手人姓名快照' },
  review_staff_id: { type: DataTypes.BIGINT(20) },
  review_user_name: { type: DataTypes.STRING(64) },
  review_comment: { type: DataTypes.STRING(512) },
  review_time: { type: DataTypes.DATE },
  source_type: { type: DataTypes.STRING(32), defaultValue: 'expense' },
  source_id: { type: DataTypes.STRING(64) },
  source_no: { type: DataTypes.STRING(64) },
  payable_id: { type: DataTypes.STRING(32) },
  settlement_id: { type: DataTypes.STRING(32) },
  submit_user: { type: DataTypes.STRING(64) },
  settle_user: { type: DataTypes.STRING(64) },
  settled_payment_method: { type: DataTypes.STRING(64) },
  settlement_account_id: { type: DataTypes.STRING(64) },
  settled_at: { type: DataTypes.DATE },
  related_order_no: { type: DataTypes.STRING(64) },
  remark: { type: DataTypes.TEXT('long') },
  create_user: { type: DataTypes.STRING(64) },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  update_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  is_deleted: { type: DataTypes.TINYINT(1), defaultValue: 0 },
}, { tableName: 'T_EXPENSE', timestamps: false });

// 费用对员工绩效毛利的部分分摊，不改写订单毛利或费用原始金额。
const ExpensePerformanceAllocation = sequelize.define('ExpensePerformanceAllocation', {
  allocation_id: { type: DataTypes.STRING(32), primaryKey: true },
  allocation_no: { type: DataTypes.STRING(64), unique: true, allowNull: false },
  expense_id: { type: DataTypes.STRING(32), allowNull: false },
  expense_no: { type: DataTypes.STRING(64), allowNull: false },
  distributor_id: { type: DataTypes.STRING(32) },
  region_id: { type: DataTypes.STRING(32) },
  store_id: { type: DataTypes.STRING(32), allowNull: false },
  performance_month: { type: DataTypes.STRING(7), allowNull: false },
  staff_id: { type: DataTypes.BIGINT(20), allowNull: false },
  staff_name: { type: DataTypes.STRING(64), allowNull: false },
  amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
  reason: { type: DataTypes.STRING(1000), allowNull: false },
  status: { type: DataTypes.STRING(32), defaultValue: 'pending_finance' },
  applicant_staff_id: { type: DataTypes.BIGINT(20), allowNull: false },
  applicant_name: { type: DataTypes.STRING(64), allowNull: false },
  finance_reviewer_id: { type: DataTypes.BIGINT(20) },
  finance_reviewer_name: { type: DataTypes.STRING(64) },
  finance_review_comment: { type: DataTypes.STRING(512) },
  finance_review_time: { type: DataTypes.DATE },
  admin_reviewer_id: { type: DataTypes.BIGINT(20) },
  admin_reviewer_name: { type: DataTypes.STRING(64) },
  admin_review_comment: { type: DataTypes.STRING(512) },
  admin_review_time: { type: DataTypes.DATE },
  reject_stage: { type: DataTypes.STRING(32) },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  update_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_EXPENSE_PERFORMANCE_ALLOCATION', timestamps: false });

// 费用经营月份锁定表。锁定后只能通过冲销/调整流程改变，不直接覆盖历史事实。
const ExpenseAccountingPeriod = sequelize.define('ExpenseAccountingPeriod', {
  period_id: { type: DataTypes.STRING(32), primaryKey: true },
  distributor_id: { type: DataTypes.STRING(32), allowNull: false },
  month_key: { type: DataTypes.STRING(7), allowNull: false },
  status: { type: DataTypes.STRING(16), defaultValue: 'open' },
  closed_staff_id: { type: DataTypes.BIGINT(20) },
  closed_user: { type: DataTypes.STRING(64) },
  closed_time: { type: DataTypes.DATE },
  reopened_staff_id: { type: DataTypes.BIGINT(20) },
  reopened_user: { type: DataTypes.STRING(64) },
  reopened_time: { type: DataTypes.DATE },
  remark: { type: DataTypes.STRING(512) },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  update_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_EXPENSE_ACCOUNTING_PERIOD', timestamps: false });

// ----------------------------------------
// 应付管理模型
// ----------------------------------------

// 应付款记录
const Payable = sequelize.define('Payable', {
  payable_id: { type: DataTypes.STRING(32), primaryKey: true },
  supplier_id: { type: DataTypes.STRING(32), allowNull: true },
  supplier_name: { type: DataTypes.STRING(255) },
  request_id: { type: DataTypes.STRING(32), allowNull: true },
  request_no: { type: DataTypes.STRING(64) },
  payee_type: { type: DataTypes.STRING(32), defaultValue: 'supplier' },
  payee_id: { type: DataTypes.STRING(64) },
  payee_name: { type: DataTypes.STRING(255) },
  source_type: { type: DataTypes.STRING(32), defaultValue: 'purchase' },
  source_id: { type: DataTypes.STRING(64) },
  source_no: { type: DataTypes.STRING(64) },
  distributor_id: { type: DataTypes.STRING(32), comment: '应付款所属经销商快照' },
  region_id: { type: DataTypes.STRING(32), allowNull: true, comment: '业务区域快照' },
  total_amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
  settled_amount: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  offset_amount: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  offset_payable_id: { type: DataTypes.STRING(32) },
  paid_amount: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  status: { type: DataTypes.STRING(32), defaultValue: 'unpaid' },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_PAYABLE', timestamps: false });

// 结算单
const Settlement = sequelize.define('Settlement', {
  settlement_id: { type: DataTypes.STRING(32), primaryKey: true },
  settlement_no: { type: DataTypes.STRING(64), unique: true, allowNull: false },
  supplier_id: { type: DataTypes.STRING(32), allowNull: true },
  supplier_name: { type: DataTypes.STRING(255) },
  settlement_type: { type: DataTypes.STRING(32), defaultValue: 'supplier', comment: '结算类型' },
  payee_type: { type: DataTypes.STRING(32), defaultValue: 'supplier', comment: '收款方类型' },
  payee_id: { type: DataTypes.STRING(64) },
  payee_name: { type: DataTypes.STRING(255) },
  source_type: { type: DataTypes.STRING(32) },
  source_id: { type: DataTypes.STRING(64) },
  source_no: { type: DataTypes.STRING(64) },
  distributor_id: { type: DataTypes.STRING(32), comment: '结算单所属经销商快照；跨组织结算禁止' },
  tax_status: { type: DataTypes.STRING(32), defaultValue: 'UNKNOWN', comment: '税务属性快照' },
  purchase_basis: { type: DataTypes.JSON, allowNull: true },
  invoice_tax_rate: { type: DataTypes.DECIMAL(5, 2), allowNull: true, comment: '票面税率百分数，仅记录' },
  region_id: { type: DataTypes.STRING(32), allowNull: true, comment: '业务区域快照；跨区域为空' },
  supplier_account_id: { type: DataTypes.STRING(32) },
  supplier_account_snapshot: { type: DataTypes.TEXT },
  other_payment_remark: { type: DataTypes.TEXT },
  other_payment_image: { type: DataTypes.TEXT('long') },
  rebate_deduction: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0, comment: '结算时使用的供应商返利金额' },
  rebate_allocation_json: { type: DataTypes.TEXT, comment: '结算返利按应付款分配快照' },
  total_amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
  paid_amount: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  status: { type: DataTypes.STRING(32), defaultValue: 'draft', comment: '结算单状态' },
  payment_status: { type: DataTypes.STRING(32), defaultValue: 'unpaid' },
  is_deleted: { type: DataTypes.TINYINT(1), defaultValue: 0 },
  remark: { type: DataTypes.STRING(512) },
  create_user: { type: DataTypes.STRING(64) },
  create_staff_id: { type: DataTypes.BIGINT(20), comment: '结算单制单人员工ID' },
  operator_staff_id: { type: DataTypes.BIGINT(20), comment: '结算单经手人员工ID' },
  operator_name: { type: DataTypes.STRING(64), comment: '结算单经手人姓名快照' },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  submit_time: { type: DataTypes.DATE },
  confirmed_time: { type: DataTypes.DATE },
  approval_user: { type: DataTypes.STRING(64) },
  approval_time: { type: DataTypes.DATE },
  approval_comment: { type: DataTypes.STRING(512) },
  voided_time: { type: DataTypes.DATE },
  paid_time: { type: DataTypes.DATE }
}, { tableName: 'T_SETTLEMENT', timestamps: false });

// 结算明细
const SettlementItem = sequelize.define('SettlementItem', {
  item_id: { type: DataTypes.BIGINT(20), primaryKey: true, autoIncrement: true },
  settlement_id: { type: DataTypes.STRING(32), allowNull: false },
  payable_id: { type: DataTypes.STRING(32), allowNull: false },
  request_item_id: { type: DataTypes.BIGINT(20) },
  product_id: { type: DataTypes.STRING(32) },
  product_name: { type: DataTypes.STRING(255) },
  quantity: { type: DataTypes.DECIMAL(12, 4) },
  unit_price: { type: DataTypes.DECIMAL(12, 4) },
  request_no: { type: DataTypes.STRING(64) },
  amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false }
}, { tableName: 'T_SETTLEMENT_ITEM', timestamps: false });

// 应付付款批次
const SettlementPaymentBatch = sequelize.define('SettlementPaymentBatch', {
  batch_id: { type: DataTypes.STRING(32), primaryKey: true },
  batch_no: { type: DataTypes.STRING(64), unique: true, allowNull: false },
  account_id: { type: DataTypes.STRING(64), allowNull: false },
  distributor_id: { type: DataTypes.STRING(32), comment: '付款批次所属经销商快照' },
  account_name: { type: DataTypes.STRING(128) },
  total_amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
  total_count: { type: DataTypes.INTEGER, defaultValue: 0 },
  status: { type: DataTypes.STRING(32), defaultValue: 'active' },
  remark: { type: DataTypes.STRING(512) },
  create_user: { type: DataTypes.STRING(64) },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  void_user: { type: DataTypes.STRING(64) },
  void_time: { type: DataTypes.DATE },
  void_reason: { type: DataTypes.STRING(512) }
}, { tableName: 'T_SETTLEMENT_PAYMENT_BATCH', timestamps: false });

// 应付付款记录
const SettlementPaymentRecord = sequelize.define('SettlementPaymentRecord', {
  payment_id: { type: DataTypes.STRING(32), primaryKey: true },
  batch_id: { type: DataTypes.STRING(32), allowNull: false },
  settlement_id: { type: DataTypes.STRING(32), allowNull: false },
  settlement_no: { type: DataTypes.STRING(64), allowNull: false },
  distributor_id: { type: DataTypes.STRING(32), comment: '付款记录所属经销商快照' },
  supplier_name: { type: DataTypes.STRING(255) },
  account_id: { type: DataTypes.STRING(64), allowNull: false },
  amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
  payment_time: { type: DataTypes.DATE },
  remark: { type: DataTypes.STRING(512) },
  import_key: { type: DataTypes.STRING(128) },
  transaction_id: { type: DataTypes.STRING(64) },
  status: { type: DataTypes.STRING(32), defaultValue: 'active' },
  create_user: { type: DataTypes.STRING(64) },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  void_transaction_id: { type: DataTypes.STRING(64) }
}, { tableName: 'T_SETTLEMENT_PAYMENT_RECORD', timestamps: false });

const PurchaseInvoice = sequelize.define('PurchaseInvoice', {
  invoice_id: { type: DataTypes.STRING(32), primaryKey: true }, distributor_id: { type: DataTypes.STRING(32), allowNull: false }, supplier_name: { type: DataTypes.STRING(255) }, supplier_tax_no: { type: DataTypes.STRING(64), allowNull: true }, invoice_code: { type: DataTypes.STRING(64), allowNull: false, defaultValue: '' }, invoice_no: { type: DataTypes.STRING(64), allowNull: false }, invoice_date: { type: DataTypes.DATEONLY, allowNull: false }, invoice_type: { type: DataTypes.STRING(64), allowNull: false }, tax_rate: { type: DataTypes.DECIMAL(6, 4) }, amount_without_tax: { type: DataTypes.DECIMAL(12, 2), allowNull: false }, tax_amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false }, total_amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false }, status: { type: DataTypes.STRING(32), defaultValue: 'active' }, remark: { type: DataTypes.STRING(512) }, create_user: { type: DataTypes.STRING(64) }, create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_PURCHASE_INVOICE', timestamps: false });
const PurchaseInvoiceNumber = sequelize.define('PurchaseInvoiceNumber', {
  number_id: { type: DataTypes.STRING(32), primaryKey: true },
  invoice_id: { type: DataTypes.STRING(32), allowNull: false },
  distributor_id: { type: DataTypes.STRING(32), allowNull: false },
  supplier_name: { type: DataTypes.STRING(255), allowNull: false },
  supplier_tax_no: { type: DataTypes.STRING(64), allowNull: true },
  invoice_no: { type: DataTypes.STRING(64), allowNull: false }
}, { tableName: 'T_PURCHASE_INVOICE_NUMBER', timestamps: false });
const PurchaseInvoiceAllocation = sequelize.define('PurchaseInvoiceAllocation', {
  allocation_id: { type: DataTypes.STRING(32), primaryKey: true }, invoice_id: { type: DataTypes.STRING(32), allowNull: false }, payment_id: { type: DataTypes.STRING(32), allowNull: false }, settlement_id: { type: DataTypes.STRING(32), allowNull: false }, amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false }, create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_PURCHASE_INVOICE_ALLOCATION', timestamps: false });

// ----------------------------------------
// 返利管理模型
// ----------------------------------------

const SupplierRebate = sequelize.define('SupplierRebate', {
  rebate_id: { type: DataTypes.STRING(32), primaryKey: true },
  distributor_id: { type: DataTypes.STRING(32) },
  supplier_id: { type: DataTypes.STRING(32), allowNull: false },
  supplier_name: { type: DataTypes.STRING(255) },
  type: { type: DataTypes.STRING(32), allowNull: false, comment: '返利操作类型' },
  amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
  balance: { type: DataTypes.DECIMAL(12, 2), allowNull: false, comment: '操作后余额' },
  related_no: { type: DataTypes.STRING(64), comment: '关联单号' },
  remark: { type: DataTypes.STRING(512) },
  status: { type: DataTypes.STRING(32), defaultValue: 'active' },
  source_type: { type: DataTypes.STRING(32), defaultValue: 'manual' },
  source_id: { type: DataTypes.STRING(64) },
  reversal_of: { type: DataTypes.STRING(32) },
  create_user: { type: DataTypes.STRING(64) },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_SUPPLIER_REBATE', timestamps: false });

// 返利预上账单。生效时增加供应商返利可用余额，后续与返利下账单进行核销。
const RebatePostingOrder = sequelize.define('RebatePostingOrder', {
  posting_id: { type: DataTypes.STRING(32), primaryKey: true },
  distributor_id: { type: DataTypes.STRING(32) },
  posting_no: { type: DataTypes.STRING(64), unique: true, allowNull: false },
  supplier_id: { type: DataTypes.STRING(32), allowNull: true },
  supplier_name: { type: DataTypes.STRING(255) },
  settlement_type: { type: DataTypes.STRING(32), defaultValue: 'supplier', comment: '结算类型' },
  payee_type: { type: DataTypes.STRING(32), defaultValue: 'supplier' },
  payee_id: { type: DataTypes.STRING(64) },
  payee_name: { type: DataTypes.STRING(255) },
  source_type: { type: DataTypes.STRING(32) },
  source_id: { type: DataTypes.STRING(64) },
  source_no: { type: DataTypes.STRING(64) },
  posting_date: { type: DataTypes.DATEONLY, allowNull: false },
  amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
  matched_amount: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  status: { type: DataTypes.STRING(32), defaultValue: 'UNMATCHED' },
  rebate_id: { type: DataTypes.STRING(32) },
  create_staff_id: { type: DataTypes.BIGINT(20) },
  create_user: { type: DataTypes.STRING(64) },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  reversed_at: { type: DataTypes.DATE },
  reversed_by: { type: DataTypes.BIGINT(20) },
  reversed_by_name: { type: DataTypes.STRING(64) },
  reversal_reason: { type: DataTypes.STRING(512) },
  remark: { type: DataTypes.STRING(512), allowNull: false }
}, { tableName: 'T_REBATE_POSTING_ORDER', timestamps: false });

// 返利上账单与返利下账单之间的多对多核销金额。
const RebateSettlementAllocation = sequelize.define('RebateSettlementAllocation', {
  allocation_id: { type: DataTypes.STRING(32), primaryKey: true },
  settlement_id: { type: DataTypes.STRING(32), allowNull: false },
  posting_id: { type: DataTypes.STRING(32), allowNull: false },
  amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
  status: { type: DataTypes.STRING(32), defaultValue: 'ACTIVE' },
  create_staff_id: { type: DataTypes.BIGINT(20) },
  create_user: { type: DataTypes.STRING(64) },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  reversed_at: { type: DataTypes.DATE },
  reversed_by: { type: DataTypes.BIGINT(20) },
  reversed_by_name: { type: DataTypes.STRING(64) },
  reversal_reason: { type: DataTypes.STRING(512) }
}, { tableName: 'T_REBATE_SETTLEMENT_ALLOCATION', timestamps: false });

// 厂家返利预估记录，用于后台对账，不直接等同销售奖励。
const RebateEstimate = sequelize.define('RebateEstimate', {
  estimate_id: { type: DataTypes.STRING(32), primaryKey: true },
  distributor_id: { type: DataTypes.STRING(32) },
  store_id: { type: DataTypes.STRING(32) },
  applicant_staff_id: { type: DataTypes.BIGINT(20) },
  applicant_name: { type: DataTypes.STRING(64) },
  sn_id: { type: DataTypes.STRING(32) },
  sales_order_id: { type: DataTypes.STRING(32), allowNull: false },
  sales_order_no: { type: DataTypes.STRING(64) },
  sales_order_item_id: { type: DataTypes.BIGINT(20) },
  supplier_id: { type: DataTypes.STRING(32) },
  supplier_name: { type: DataTypes.STRING(255) },
  product_id: { type: DataTypes.STRING(32) },
  product_name: { type: DataTypes.STRING(255) },
  pn: { type: DataTypes.STRING(64) },
  sn: { type: DataTypes.STRING(128) },
  sale_price: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  original_pickup_price: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  pickup_price_at_sale: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  settlement_price_at_sale: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  po_rebate_amount_at_sale: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  po_extra_resource_at_sale: { type: DataTypes.STRING(255) },
  pickup_policy_at_sale: { type: DataTypes.STRING(512) },
  policy_remark: { type: DataTypes.STRING(512) },
  po_policy_at_sale: { type: DataTypes.STRING(512) },
  so_policy_at_sale: { type: DataTypes.STRING(512) },
  other_policy_at_sale: { type: DataTypes.STRING(512) },
  policy_content: { type: DataTypes.STRING(1000) },
  policy_id: { type: DataTypes.STRING(32) },
  policy_name: { type: DataTypes.STRING(128) },
  policy_type: { type: DataTypes.STRING(32) },
  rebate_estimate_amount: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  quantity: { type: DataTypes.DECIMAL(12, 3), defaultValue: 1 },
  unit_price_delta: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  source_policy_batch_no: { type: DataTypes.STRING(64) },
  status: { type: DataTypes.STRING(32), defaultValue: 'estimated' },
  remark: { type: DataTypes.STRING(512) },
  source_type: { type: DataTypes.STRING(32), defaultValue: 'manual' },
  source_id: { type: DataTypes.STRING(64) },
  reversal_of: { type: DataTypes.STRING(32) },
  created_at: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  updated_at: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_REBATE_ESTIMATE', timestamps: false });

// 销售结算成本调整明细，用于销售毛利和提成结算口径。
const SalesSettlementCostAdjustment = sequelize.define('SalesSettlementCostAdjustment', {
  id: { type: DataTypes.STRING(32), primaryKey: true },
  sales_order_id: { type: DataTypes.STRING(32), allowNull: false },
  sales_order_no: { type: DataTypes.STRING(64) },
  sales_order_item_id: { type: DataTypes.BIGINT(20) },
  supplier_id: { type: DataTypes.STRING(32) },
  supplier_name: { type: DataTypes.STRING(255) },
  product_id: { type: DataTypes.STRING(32) },
  product_name: { type: DataTypes.STRING(255) },
  pn: { type: DataTypes.STRING(64) },
  sn: { type: DataTypes.STRING(128) },
  original_inventory_cost: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  original_pickup_price: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  current_pickup_price_at_sale: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  policy_id: { type: DataTypes.STRING(32) },
  policy_name: { type: DataTypes.STRING(128) },
  policy_type: { type: DataTypes.STRING(32) },
  rebate_estimate_id: { type: DataTypes.STRING(32) },
  rebate_estimate_amount: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  affect_sales_settlement_cost: { type: DataTypes.TINYINT(1), defaultValue: 0 },
  cost_adjustment_amount: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  final_sales_settlement_cost: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  remark: { type: DataTypes.STRING(512) },
  created_at: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  updated_at: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_SALES_SETTLEMENT_COST_ADJUSTMENT', timestamps: false });

// 来源业绩调整及订单业务纠错；纠错单保存原始事实及前后快照。
const PerformanceProfitAdjustment = sequelize.define('PerformanceProfitAdjustment', {
  adjustment_id: { type: DataTypes.STRING(32), primaryKey: true },
  adjustment_no: { type: DataTypes.STRING(64), unique: true, allowNull: false },
  order_id: { type: DataTypes.STRING(32), allowNull: false },
  order_no: { type: DataTypes.STRING(64), allowNull: false },
  store_id: { type: DataTypes.STRING(32), allowNull: false },
  product_id: { type: DataTypes.STRING(32) },
  employee_name: { type: DataTypes.STRING(64) },
  adjustment_type: { type: DataTypes.STRING(16), allowNull: false },
  amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
  signed_amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
  base_gross_profit: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  correction_data: { type: DataTypes.JSON, allowNull: true },
  reason: { type: DataTypes.STRING(1000), allowNull: false },
  status: { type: DataTypes.STRING(32), defaultValue: 'pending_finance' },
  applicant_staff_id: { type: DataTypes.BIGINT(20), allowNull: false },
  applicant_name: { type: DataTypes.STRING(64), allowNull: false },
  finance_reviewer_id: { type: DataTypes.BIGINT(20) },
  finance_reviewer_name: { type: DataTypes.STRING(64) },
  finance_review_comment: { type: DataTypes.STRING(512) },
  finance_review_time: { type: DataTypes.DATE },
  admin_reviewer_id: { type: DataTypes.BIGINT(20) },
  admin_reviewer_name: { type: DataTypes.STRING(64) },
  admin_review_comment: { type: DataTypes.STRING(512) },
  admin_review_time: { type: DataTypes.DATE },
  reject_stage: { type: DataTypes.STRING(32) },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  update_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_PERFORMANCE_PROFIT_ADJUSTMENT', timestamps: false });

const PerformanceProfitAdjustmentAttachment = sequelize.define('PerformanceProfitAdjustmentAttachment', {
  attachment_id: { type: DataTypes.STRING(32), primaryKey: true },
  adjustment_id: { type: DataTypes.STRING(32), allowNull: false },
  original_name: { type: DataTypes.STRING(255), allowNull: false },
  storage_name: { type: DataTypes.STRING(255), allowNull: false },
  mime_type: { type: DataTypes.STRING(128) },
  file_size: { type: DataTypes.BIGINT(20), defaultValue: 0 },
  file_path: { type: DataTypes.STRING(1024), allowNull: false },
  upload_staff_id: { type: DataTypes.BIGINT(20), allowNull: false },
  upload_user: { type: DataTypes.STRING(64) },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_PERFORMANCE_PROFIT_ADJUSTMENT_ATTACHMENT', timestamps: false });

// 月度任务主表。门店与员工目标独立保存，商品批次和门店毛利分摊使用从表。
const MonthlyTask = sequelize.define('MonthlyTask', {
  task_id: { type: DataTypes.STRING(32), primaryKey: true },
  distributor_id: { type: DataTypes.STRING(32), allowNull: false },
  month_key: { type: DataTypes.STRING(7), allowNull: false },
  target_type: { type: DataTypes.STRING(16), allowNull: false, comment: '任务对象类型' },
  target_id: { type: DataTypes.STRING(32), allowNull: false },
  parent_store_id: { type: DataTypes.STRING(32), comment: '员工任务所属门店快照' },
  sales_target: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  gross_profit_target: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
  status: { type: DataTypes.TINYINT(1), defaultValue: 1 },
  create_staff_id: { type: DataTypes.BIGINT(20) },
  create_user: { type: DataTypes.STRING(64) },
  update_staff_id: { type: DataTypes.BIGINT(20) },
  update_user: { type: DataTypes.STRING(64) },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  update_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_MONTHLY_TASK', timestamps: false });

const MonthlyTaskProductBatch = sequelize.define('MonthlyTaskProductBatch', {
  batch_id: { type: DataTypes.STRING(32), primaryKey: true },
  task_id: { type: DataTypes.STRING(32), allowNull: false },
  batch_name: { type: DataTypes.STRING(128), allowNull: false },
  sort_order: { type: DataTypes.INTEGER, defaultValue: 0 },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  update_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_MONTHLY_TASK_PRODUCT_BATCH', timestamps: false });

const MonthlyTaskProduct = sequelize.define('MonthlyTaskProduct', {
  id: { type: DataTypes.BIGINT(20), primaryKey: true, autoIncrement: true },
  batch_id: { type: DataTypes.STRING(32), allowNull: false },
  product_id: { type: DataTypes.STRING(32), allowNull: false },
  product_name: { type: DataTypes.STRING(255), allowNull: false },
  target_quantity: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_MONTHLY_TASK_PRODUCT', timestamps: false });

const MonthlyTaskGrossProfitAllocation = sequelize.define('MonthlyTaskGrossProfitAllocation', {
  allocation_id: { type: DataTypes.STRING(32), primaryKey: true },
  task_id: { type: DataTypes.STRING(32), allowNull: false },
  staff_id: { type: DataTypes.BIGINT(20), allowNull: false },
  allocated_target: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
  create_staff_id: { type: DataTypes.BIGINT(20) },
  create_user: { type: DataTypes.STRING(64) },
  update_staff_id: { type: DataTypes.BIGINT(20) },
  update_user: { type: DataTypes.STRING(64) },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  update_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_MONTHLY_TASK_GROSS_PROFIT_ALLOCATION', timestamps: false });

// -------------------------------------------
// 字典模型
// -------------------------------------------

// 客户来源
const CustomerSource = sequelize.define('CustomerSource', {
  source_id: { type: DataTypes.STRING(64), primaryKey: true },
  parent_id: { type: DataTypes.STRING(64) },
  name: { type: DataTypes.STRING(128), allowNull: false },
  level: { type: DataTypes.INTEGER, defaultValue: 1 },
  sort_order: { type: DataTypes.INTEGER, defaultValue: 0 },
  status: { type: DataTypes.TINYINT, defaultValue: 1 }
}, { tableName: 'T_DICT_CUSTOMER_SOURCE', timestamps: false });

// 支付方式
const PaymentMethod = sequelize.define('PaymentMethod', {
  coupon_rule: { type: DataTypes.JSON, allowNull: true },
  method_id: { type: DataTypes.STRING(64), primaryKey: true },
  name: { type: DataTypes.STRING(128), allowNull: false },
  code: { type: DataTypes.STRING(64) },
  icon: { type: DataTypes.STRING(64) },
  settlement_account_id: { type: DataTypes.STRING(64) },
    receivable_settlement_account_id: { type: DataTypes.STRING(64), comment: '政策补贴应收账户ID' },
    default_tax_rate: { type: DataTypes.DECIMAL(8, 4), allowNull: false, defaultValue: 0, comment: '默认收款手续费税率（百分数）' },
    is_global: { type: DataTypes.TINYINT(1), defaultValue: 1 },
  sort_order: { type: DataTypes.INTEGER, defaultValue: 0 },
  status: { type: DataTypes.TINYINT, defaultValue: 1 }
}, { tableName: 'T_DICT_PAYMENT_METHOD', timestamps: false });

// 结算账号
const SettlementAccount = sequelize.define('SettlementAccount', {
  account_id: { type: DataTypes.STRING(64), primaryKey: true },
  account_name: { type: DataTypes.STRING(128), allowNull: false, comment: '账号名称' },
  bank_name: { type: DataTypes.STRING(128), comment: '开户行' },
  account_number: { type: DataTypes.STRING(128), comment: '账号' },
  account_type: { type: DataTypes.STRING(32), defaultValue: 'FUND', comment: '结算账户类型' },
  distributor_id: { type: DataTypes.STRING(32), allowNull: true, comment: '账户所属经销商；为空表示共享/系统级账户' },
  region_id: { type: DataTypes.STRING(32), allowNull: true, comment: '账户所属区域；为空表示公司级' },
  supplier_id: { type: DataTypes.STRING(32) },
  usage_note: { type: DataTypes.STRING(512) },
  sort_order: { type: DataTypes.INTEGER, defaultValue: 0 },
  status: { type: DataTypes.TINYINT, defaultValue: 1 }
}, { tableName: 'T_SETTLEMENT_ACCOUNT', timestamps: false });

// 结算账户流水
const SettlementAccountTransaction = sequelize.define('SettlementAccountTransaction', {
  transaction_id: { type: DataTypes.STRING(64), primaryKey: true },
  account_id: { type: DataTypes.STRING(64), allowNull: false },
  type: { type: DataTypes.STRING(32), allowNull: false, comment: '流水类型' },
  amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
  balance_after: { type: DataTypes.DECIMAL(12, 2), comment: '操作后余额' },
  description: { type: DataTypes.STRING(512), comment: '摘要' },
  related_ref: { type: DataTypes.STRING(128), comment: '关联单号' },
  create_user: { type: DataTypes.STRING(64) },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_SETTLEMENT_ACCOUNT_TRANSACTION', timestamps: false });

// 附加服务费
const SupplementItem = sequelize.define('SupplementItem', {
  item_id: { type: DataTypes.STRING(64), primaryKey: true },
  name: { type: DataTypes.STRING(128), allowNull: false },
    amount: { type: DataTypes.DECIMAL(10, 2), defaultValue: 0 },
    amount_type: { type: DataTypes.STRING(16), allowNull: false, defaultValue: 'increase' },
    is_active: { type: DataTypes.TINYINT(1), defaultValue: 1 },
  sort_order: { type: DataTypes.INTEGER, defaultValue: 0 }
}, { tableName: 'T_DICT_SUPPLEMENT_ITEM', timestamps: false });

// 报销类型字典
const ExpenseType = sequelize.define('ExpenseType', {
  type_id: { type: DataTypes.STRING(32), primaryKey: true },
  name: { type: DataTypes.STRING(128), allowNull: false, unique: true },
  sort_order: { type: DataTypes.INTEGER, defaultValue: 0 },
  status: { type: DataTypes.TINYINT(1), defaultValue: 1 },
  remark: { type: DataTypes.STRING(512) },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  update_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_EXPENSE_TYPE', timestamps: false });

// 通用审批流程定义。业务单据只引用审批实例，审批通过后的业务副作用仍由业务模块负责。
const ApprovalFlowDefinition = sequelize.define('ApprovalFlowDefinition', {
  definition_id: { type: DataTypes.STRING(32), primaryKey: true },
  flow_code: { type: DataTypes.STRING(64), allowNull: false },
  name: { type: DataTypes.STRING(128), allowNull: false },
  business_type: { type: DataTypes.STRING(64), allowNull: false },
  subject_type: { type: DataTypes.STRING(32), defaultValue: 'staff' },
  version: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
  status: { type: DataTypes.STRING(16), allowNull: false, defaultValue: 'draft' },
  config_json: { type: DataTypes.TEXT('medium'), allowNull: false },
  create_staff_id: { type: DataTypes.BIGINT(20) },
  update_staff_id: { type: DataTypes.BIGINT(20) },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  update_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_APPROVAL_FLOW_DEFINITION', timestamps: false });

const ApprovalFlowInstance = sequelize.define('ApprovalFlowInstance', {
  instance_id: { type: DataTypes.STRING(32), primaryKey: true },
  instance_no: { type: DataTypes.STRING(64), allowNull: false, unique: true },
  definition_id: { type: DataTypes.STRING(32), allowNull: false },
  definition_version: { type: DataTypes.INTEGER, allowNull: false },
  business_type: { type: DataTypes.STRING(64), allowNull: false },
  business_id: { type: DataTypes.STRING(64), allowNull: false },
  title: { type: DataTypes.STRING(255), allowNull: false },
  summary: { type: DataTypes.STRING(1000) },
  applicant_staff_id: { type: DataTypes.BIGINT(20), allowNull: false },
  subject_staff_id: { type: DataTypes.BIGINT(20), allowNull: false },
  distributor_id: { type: DataTypes.STRING(32) },
  store_id: { type: DataTypes.STRING(32) },
  current_node_index: { type: DataTypes.INTEGER, defaultValue: 0 },
  status: { type: DataTypes.STRING(16), allowNull: false, defaultValue: 'pending' },
  resubmit_count: { type: DataTypes.INTEGER, defaultValue: 0 },
  payload_json: { type: DataTypes.TEXT('medium') },
  definition_snapshot_json: { type: DataTypes.TEXT('medium'), allowNull: false },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  update_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  completed_time: { type: DataTypes.DATE }
}, { tableName: 'T_APPROVAL_FLOW_INSTANCE', timestamps: false });

const ApprovalTask = sequelize.define('ApprovalTask', {
  task_id: { type: DataTypes.STRING(32), primaryKey: true },
  instance_id: { type: DataTypes.STRING(32), allowNull: false },
  node_index: { type: DataTypes.INTEGER, allowNull: false },
  node_name: { type: DataTypes.STRING(128), allowNull: false },
  sign_mode: { type: DataTypes.STRING(16), allowNull: false },
  round_no: { type: DataTypes.INTEGER, defaultValue: 0 },
  task_order: { type: DataTypes.INTEGER, defaultValue: 0 },
  assignee_staff_id: { type: DataTypes.BIGINT(20), allowNull: false },
  status: { type: DataTypes.STRING(16), allowNull: false, defaultValue: 'waiting' },
  action: { type: DataTypes.STRING(16) },
  comment: { type: DataTypes.STRING(1000) },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  acted_time: { type: DataTypes.DATE }
}, { tableName: 'T_APPROVAL_TASK', timestamps: false });

const ApprovalActionLog = sequelize.define('ApprovalActionLog', {
  log_id: { type: DataTypes.STRING(32), primaryKey: true },
  instance_id: { type: DataTypes.STRING(32), allowNull: false },
  task_id: { type: DataTypes.STRING(32) },
  action: { type: DataTypes.STRING(32), allowNull: false },
  actor_staff_id: { type: DataTypes.BIGINT(20), allowNull: false },
  actor_name: { type: DataTypes.STRING(64) },
  comment: { type: DataTypes.STRING(1000) },
  detail_json: { type: DataTypes.TEXT },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_APPROVAL_ACTION_LOG', timestamps: false });

// 销售、采购、调拨等业务单据的统一操作审计日志。业务模块保留原有状态字段，
// 该表只追加事实记录，不覆盖历史，便于详情页展示完整流程。
const BusinessActionLog = sequelize.define('BusinessActionLog', {
  log_id: { type: DataTypes.STRING(32), primaryKey: true },
  business_type: { type: DataTypes.STRING(32), allowNull: false },
  business_id: { type: DataTypes.STRING(64), allowNull: false },
  business_no: { type: DataTypes.STRING(64) },
  action: { type: DataTypes.STRING(64), allowNull: false },
  from_status: { type: DataTypes.STRING(32) },
  to_status: { type: DataTypes.STRING(32) },
  actor_staff_id: { type: DataTypes.BIGINT(20) },
  actor_name: { type: DataTypes.STRING(64) },
  comment: { type: DataTypes.STRING(1000) },
  detail_json: { type: DataTypes.TEXT },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_BUSINESS_ACTION_LOG', timestamps: false });

// 收款方式-门店关联（一个门店可以有多个收款方式，一个收款方式可以属于多个门店）
const PaymentMethodStore = sequelize.define('PaymentMethodStore', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  method_id: { type: DataTypes.STRING(64), allowNull: false },
  store_id: { type: DataTypes.STRING(64), allowNull: false },
  settlement_account_id: { type: DataTypes.STRING(64) },
  receivable_settlement_account_id: { type: DataTypes.STRING(64), comment: '政策补贴应收账户ID' },
  tax_rate_override: { type: DataTypes.DECIMAL(8, 4), allowNull: true, comment: '门店收款手续费税率覆盖值（百分数）' }
}, { tableName: 'T_DICT_PAYMENT_METHOD_STORE', timestamps: false });

// ----------------------------------------
// 关联关系定义
// ----------------------------------------

// 组织架构关联
Region.hasMany(Distributor, { foreignKey: 'region_id', sourceKey: 'region_id' });
Distributor.belongsTo(Region, { foreignKey: 'region_id', targetKey: 'region_id' });

Distributor.hasMany(Store, { foreignKey: 'distributor_id', sourceKey: 'distributor_id' });
Store.belongsTo(Distributor, { foreignKey: 'distributor_id', targetKey: 'distributor_id' });

Region.hasMany(Store, { foreignKey: 'region_id', sourceKey: 'region_id' });
Store.belongsTo(Region, { foreignKey: 'region_id', targetKey: 'region_id' });
Region.hasMany(SettlementAccount, { foreignKey: 'region_id', sourceKey: 'region_id' });
SettlementAccount.belongsTo(Region, { foreignKey: 'region_id', targetKey: 'region_id' });

Staff.belongsTo(Distributor, { foreignKey: 'distributor_id', targetKey: 'distributor_id' });
Staff.belongsTo(Store, { foreignKey: 'store_id', targetKey: 'store_id', as: 'Store' });
Staff.belongsTo(Region, { foreignKey: 'region_id', targetKey: 'region_id', as: 'Region' });
Staff.belongsTo(Staff, { foreignKey: 'supervisor_staff_id', targetKey: 'staff_id', as: 'Supervisor' });
Staff.hasMany(Staff, { foreignKey: 'supervisor_staff_id', sourceKey: 'staff_id', as: 'Subordinates' });
Store.belongsTo(Staff, { foreignKey: 'manager_staff_id', targetKey: 'staff_id', as: 'Manager' });
Staff.hasMany(Store, { foreignKey: 'manager_staff_id', sourceKey: 'staff_id', as: 'ManagedStores' });

// 权限关联
Role.belongsToMany(Menu, { through: RoleMenu, foreignKey: 'role_id', otherKey: 'menu_id' });
Menu.belongsToMany(Role, { through: RoleMenu, foreignKey: 'menu_id', otherKey: 'role_id' });

Staff.belongsToMany(Role, { through: StaffRole, foreignKey: 'staff_id', otherKey: 'role_id', as: 'Roles' });
Role.belongsToMany(Staff, { through: StaffRole, foreignKey: 'role_id', otherKey: 'staff_id' });

Staff.belongsToMany(Store, { through: StaffStorePermission, foreignKey: 'staff_id', otherKey: 'store_id', as: 'AssignedStores' });
Store.belongsToMany(Staff, { through: StaffStorePermission, foreignKey: 'store_id', otherKey: 'staff_id', as: 'AssignedStaff' });
StaffStorePermission.belongsTo(Staff, { foreignKey: 'staff_id', targetKey: 'staff_id' });
StaffStorePermission.belongsTo(Store, { foreignKey: 'store_id', targetKey: 'store_id' });
Staff.belongsToMany(Distributor, { through: StaffDistributorPermission, foreignKey: 'staff_id', otherKey: 'distributor_id', as: 'AssignedDistributors' });
Distributor.belongsToMany(Staff, { through: StaffDistributorPermission, foreignKey: 'distributor_id', otherKey: 'staff_id', as: 'AssignedStaff' });
StaffDistributorPermission.belongsTo(Staff, { foreignKey: 'staff_id', targetKey: 'staff_id' });
StaffDistributorPermission.belongsTo(Distributor, { foreignKey: 'distributor_id', targetKey: 'distributor_id' });

Staff.hasMany(RegionPermission, { foreignKey: 'staff_id', sourceKey: 'staff_id', as: 'RegionPermissions' });
RegionPermission.belongsTo(Staff, { foreignKey: 'staff_id', targetKey: 'staff_id', as: 'Staff' });

// 商品关联
ProductApplication.belongsTo(Staff, { foreignKey: 'applicant_staff_id', targetKey: 'staff_id', as: 'Applicant' });
Product.hasMany(ProductPn, { foreignKey: 'product_id', sourceKey: 'product_id' });
ProductPn.belongsTo(Product, { foreignKey: 'product_id', targetKey: 'product_id' });

Product.hasMany(ProductSn, { foreignKey: 'product_id', sourceKey: 'product_id' });
ProductSn.belongsTo(Product, { foreignKey: 'product_id', targetKey: 'product_id' });

ProductPn.hasMany(ProductSn, { foreignKey: 'pn_id', sourceKey: 'pn_id' });
ProductSn.belongsTo(ProductPn, { foreignKey: 'pn_id', targetKey: 'pn_id' });

ProductSn.hasMany(InventoryResourceRight, { foreignKey: 'sn_id', sourceKey: 'sn_id', as: 'resourceRights' });
InventoryResourceRight.belongsTo(ProductSn, { foreignKey: 'sn_id', targetKey: 'sn_id' });
Product.hasMany(InventoryResourceRight, { foreignKey: 'product_id', sourceKey: 'product_id' });
InventoryResourceRight.belongsTo(Product, { foreignKey: 'product_id', targetKey: 'product_id' });
Product.hasMany(ProductResourceCostConfig, { foreignKey: 'product_id', sourceKey: 'product_id', as: 'resourceCostConfigs' });
ProductResourceCostConfig.belongsTo(Product, { foreignKey: 'product_id', targetKey: 'product_id' });
ResourceRightChangeOrder.belongsTo(ProductSn, { foreignKey: 'sn_id', targetKey: 'sn_id' });
InventoryResourceCostAdjustment.belongsTo(ProductSn, { foreignKey: 'sn_id', targetKey: 'sn_id' });
ResourceCategory.belongsTo(SettlementAccount, { foreignKey: 'default_account_id', targetKey: 'account_id', as: 'DefaultAccount' });
GoodsType.belongsToMany(ResourceCategory, { through: GoodsTypeResource, foreignKey: 'goods_type_id', otherKey: 'category_id', as: 'ResourceCategories' });
ResourceCategory.belongsToMany(GoodsType, { through: GoodsTypeResource, foreignKey: 'category_id', otherKey: 'goods_type_id', as: 'GoodsTypes' });
GoodsTypeResource.belongsTo(GoodsType, { foreignKey: 'goods_type_id', targetKey: 'goods_type_id' });
GoodsTypeResource.belongsTo(ResourceCategory, { foreignKey: 'category_id', targetKey: 'category_id' });
ResourceSettlement.belongsTo(ResourceCategory, { foreignKey: 'resource_type', targetKey: 'category_code', as: 'ResourceCategory' });
ResourceSettlement.belongsTo(Product, { foreignKey: 'product_id', targetKey: 'product_id' });
ResourceSettlement.belongsTo(ProductSn, { foreignKey: 'sn_id', targetKey: 'sn_id' });
ResourceSettlement.belongsTo(Distributor, { foreignKey: 'distributor_id', targetKey: 'distributor_id', as: 'Distributor' });
ResourceSettlement.belongsTo(SettlementAccount, { foreignKey: 'target_account_id', targetKey: 'account_id', as: 'TargetAccount' });
ResourceSettlement.hasMany(RebateSettlementAllocation, { foreignKey: 'settlement_id', sourceKey: 'settlement_id', as: 'Allocations' });
RebateSettlementAllocation.belongsTo(ResourceSettlement, { foreignKey: 'settlement_id', targetKey: 'settlement_id', as: 'Settlement' });
RebatePostingOrder.hasMany(RebateSettlementAllocation, { foreignKey: 'posting_id', sourceKey: 'posting_id', as: 'Allocations' });
RebateSettlementAllocation.belongsTo(RebatePostingOrder, { foreignKey: 'posting_id', targetKey: 'posting_id', as: 'PostingOrder' });
RebatePostingOrder.belongsTo(Supplier, { foreignKey: 'supplier_id', targetKey: 'supplier_id', as: 'Supplier' });
StaffCareCreditTransaction.belongsTo(Staff, { foreignKey: 'staff_id', targetKey: 'staff_id' });

Product.hasMany(ProductBarcode, { foreignKey: 'product_id', sourceKey: 'product_id' });
ProductBarcode.belongsTo(Product, { foreignKey: 'product_id', targetKey: 'product_id' });

Product.hasOne(ProductPrice, { foreignKey: 'product_id', sourceKey: 'product_id' });
ProductPrice.belongsTo(Product, { foreignKey: 'product_id', targetKey: 'product_id' });

Product.hasMany(ProductPriceChangeLog, { foreignKey: 'product_id', sourceKey: 'product_id' });
ProductPriceChangeLog.belongsTo(Product, { foreignKey: 'product_id', targetKey: 'product_id' });
ProductPriceImportBatch.hasMany(ProductPriceChangeLog, { foreignKey: 'batch_id', sourceKey: 'batch_id', as: 'changes' });
ProductPriceChangeLog.belongsTo(ProductPriceImportBatch, { foreignKey: 'batch_id', targetKey: 'batch_id' });
ProductSn.hasMany(SnDistributorPrice, { foreignKey: 'sn_id', sourceKey: 'sn_id', as: 'DistributorPrices' });
SnDistributorPrice.belongsTo(ProductSn, { foreignKey: 'sn_id', targetKey: 'sn_id' });
Distributor.hasMany(SnDistributorPrice, { foreignKey: 'distributor_id', sourceKey: 'distributor_id' });
SnDistributorPrice.belongsTo(Distributor, { foreignKey: 'distributor_id', targetKey: 'distributor_id' });
SnDistributorPrice.hasMany(SnDistributorPriceChangeLog, { foreignKey: 'price_id', sourceKey: 'price_id', as: 'changes' });
SnDistributorPriceChangeLog.belongsTo(SnDistributorPrice, { foreignKey: 'price_id', targetKey: 'price_id' });

ProductCategory.belongsTo(ProductCategory, { foreignKey: 'parent_id', targetKey: 'category_id', as: 'Parent' });
ProductCategory.hasMany(ProductCategory, { foreignKey: 'parent_id', sourceKey: 'category_id', as: 'Children' });

ProductCategory.hasMany(ProductCategoryField, { foreignKey: 'category_id', sourceKey: 'category_id', as: 'fields' });
ProductCategoryField.belongsTo(ProductCategory, { foreignKey: 'category_id', targetKey: 'category_id' });

// 库房关联
Store.hasMany(Location, { foreignKey: 'store_id', sourceKey: 'store_id' });
Location.belongsTo(Store, { foreignKey: 'store_id', targetKey: 'store_id' });

Store.hasMany(ProductSn, { foreignKey: 'store_id', sourceKey: 'store_id' });
ProductSn.belongsTo(Store, { foreignKey: 'store_id', targetKey: 'store_id' });

Location.hasMany(ProductSn, { foreignKey: 'location_id', sourceKey: 'location_id' });
ProductSn.belongsTo(Location, { foreignKey: 'location_id', targetKey: 'location_id' });

// 库存聚合关联
Product.hasOne(Inventory, { foreignKey: 'product_id', sourceKey: 'product_id' });
Inventory.belongsTo(Product, { foreignKey: 'product_id', targetKey: 'product_id' });
Store.hasMany(Inventory, { foreignKey: 'store_id', sourceKey: 'store_id' });
Inventory.belongsTo(Store, { foreignKey: 'store_id', targetKey: 'store_id' });

// 退库关联
Inbound.hasMany(ReturnStock, { foreignKey: 'inbound_id', sourceKey: 'inbound_id' });
ReturnStock.belongsTo(Inbound, { foreignKey: 'inbound_id', targetKey: 'inbound_id' });

Store.hasMany(ReturnStock, { foreignKey: 'store_id', sourceKey: 'store_id' });
ReturnStock.belongsTo(Store, { foreignKey: 'store_id', targetKey: 'store_id' });

// 调拨关联
Transfer.hasMany(TransferItem, { foreignKey: 'transfer_id', sourceKey: 'transfer_id' });
TransferItem.belongsTo(Transfer, { foreignKey: 'transfer_id', targetKey: 'transfer_id' });

Product.hasMany(TransferItem, { foreignKey: 'product_id', sourceKey: 'product_id' });
TransferItem.belongsTo(Product, { foreignKey: 'product_id', targetKey: 'product_id' });

Transfer.belongsTo(Store, { foreignKey: 'from_store_id', targetKey: 'store_id', as: 'FromStore' });
Transfer.belongsTo(Store, { foreignKey: 'to_store_id', targetKey: 'store_id', as: 'ToStore' });

ReturnStock.hasMany(ReturnStockItem, { foreignKey: 'return_id', sourceKey: 'return_id', as: 'items' });
ReturnStockItem.belongsTo(ReturnStock, { foreignKey: 'return_id', targetKey: 'return_id' });

InventoryConversion.belongsTo(Store, { foreignKey: 'store_id', targetKey: 'store_id' });
Store.hasMany(InventoryConversion, { foreignKey: 'store_id', sourceKey: 'store_id' });
InventoryConversion.hasMany(InventoryConversionItem, { foreignKey: 'conversion_id', sourceKey: 'conversion_id', as: 'items' });
InventoryConversionItem.belongsTo(InventoryConversion, { foreignKey: 'conversion_id', targetKey: 'conversion_id' });
Product.hasMany(InventoryConversionItem, { foreignKey: 'product_id', sourceKey: 'product_id' });
InventoryConversionItem.belongsTo(Product, { foreignKey: 'product_id', targetKey: 'product_id' });

InventoryBatchApplication.hasMany(InventoryBatchApplicationItem, { foreignKey: 'application_id', sourceKey: 'application_id', as: 'items' });
InventoryBatchApplicationItem.belongsTo(InventoryBatchApplication, { foreignKey: 'application_id', targetKey: 'application_id' });
Store.hasMany(InventoryBatchApplicationItem, { foreignKey: 'store_id', sourceKey: 'store_id' });
InventoryBatchApplicationItem.belongsTo(Store, { foreignKey: 'store_id', targetKey: 'store_id' });
Product.hasMany(InventoryBatchApplicationItem, { foreignKey: 'product_id', sourceKey: 'product_id' });
InventoryBatchApplicationItem.belongsTo(Product, { foreignKey: 'product_id', targetKey: 'product_id' });
InventoryBatchApplication.hasMany(NonSnInventoryBatchRight, { foreignKey: 'application_id', sourceKey: 'application_id', as: 'nonSnRights' });
NonSnInventoryBatchRight.belongsTo(InventoryBatchApplication, { foreignKey: 'application_id', targetKey: 'application_id' });

// 订单关联
Store.hasMany(Order, { foreignKey: 'store_id', sourceKey: 'store_id' });
Order.belongsTo(Store, { foreignKey: 'store_id', targetKey: 'store_id' });
Order.belongsTo(Staff, { foreignKey: 'create_staff_id', targetKey: 'staff_id', as: 'Applicant' });

Order.hasMany(OrderItem, { foreignKey: 'order_id', sourceKey: 'order_id' });
OrderItem.belongsTo(Order, { foreignKey: 'order_id', targetKey: 'order_id' });
Order.hasOne(ProductSettlementOrder, { foreignKey: 'source_order_id', sourceKey: 'order_id', as: 'productSettlement' });
ProductSettlementOrder.belongsTo(Order, { foreignKey: 'source_order_id', targetKey: 'order_id', as: 'sourceOrder' });
ProductSettlementOrder.hasMany(ProductSettlementItem, { foreignKey: 'settlement_id', sourceKey: 'settlement_id', as: 'items' });
ProductSettlementItem.belongsTo(ProductSettlementOrder, { foreignKey: 'settlement_id', targetKey: 'settlement_id', as: 'settlement' });
ProductSettlementOrder.hasMany(ProductSettlementAdjustment, { foreignKey: 'source_order_id', sourceKey: 'source_order_id', as: 'adjustments', constraints: false });
ProductSettlementAdjustment.belongsTo(ProductSettlementOrder, { foreignKey: 'source_order_id', targetKey: 'source_order_id', as: 'sourceSettlement', constraints: false });
ProductSettlementAdjustment.hasMany(ProductSettlementAdjustmentItem, { foreignKey: 'adjustment_id', sourceKey: 'adjustment_id', as: 'items' });
ProductSettlementAdjustmentItem.belongsTo(ProductSettlementAdjustment, { foreignKey: 'adjustment_id', targetKey: 'adjustment_id', as: 'adjustment' });
OrderItem.hasOne(ProductSettlementItem, { foreignKey: 'source_order_item_id', sourceKey: 'item_id', as: 'productSettlementItem' });
ProductSettlementItem.belongsTo(OrderItem, { foreignKey: 'source_order_item_id', targetKey: 'item_id', as: 'sourceItem' });
Order.hasMany(RebateEstimate, { foreignKey: 'sales_order_id', sourceKey: 'order_id', as: 'rebateEstimates' });
RebateEstimate.belongsTo(Order, { foreignKey: 'sales_order_id', targetKey: 'order_id' });
Order.hasMany(SalesSettlementCostAdjustment, { foreignKey: 'sales_order_id', sourceKey: 'order_id', as: 'costAdjustments' });
SalesSettlementCostAdjustment.belongsTo(Order, { foreignKey: 'sales_order_id', targetKey: 'order_id' });
OrderItem.hasMany(SalesSettlementCostAdjustment, { foreignKey: 'sales_order_item_id', sourceKey: 'item_id', as: 'costAdjustments' });
SalesSettlementCostAdjustment.belongsTo(OrderItem, { foreignKey: 'sales_order_item_id', targetKey: 'item_id' });
Order.hasMany(PerformanceProfitAdjustment, { foreignKey: 'order_id', sourceKey: 'order_id', as: 'performanceProfitAdjustments' });
PerformanceProfitAdjustment.belongsTo(Order, { foreignKey: 'order_id', targetKey: 'order_id' });
PerformanceProfitAdjustment.hasMany(PerformanceProfitAdjustmentAttachment, { foreignKey: 'adjustment_id', sourceKey: 'adjustment_id', as: 'attachments' });
PerformanceProfitAdjustmentAttachment.belongsTo(PerformanceProfitAdjustment, { foreignKey: 'adjustment_id', targetKey: 'adjustment_id' });
MonthlyTask.belongsTo(Store, { foreignKey: 'target_id', targetKey: 'store_id', as: 'TargetStore', constraints: false });
MonthlyTask.belongsTo(Staff, { foreignKey: 'target_id', targetKey: 'staff_id', as: 'TargetStaff', constraints: false });
MonthlyTask.hasMany(MonthlyTaskProductBatch, { foreignKey: 'task_id', sourceKey: 'task_id', as: 'productBatches' });
MonthlyTaskProductBatch.belongsTo(MonthlyTask, { foreignKey: 'task_id', targetKey: 'task_id' });
MonthlyTaskProductBatch.hasMany(MonthlyTaskProduct, { foreignKey: 'batch_id', sourceKey: 'batch_id', as: 'products' });
MonthlyTaskProduct.belongsTo(MonthlyTaskProductBatch, { foreignKey: 'batch_id', targetKey: 'batch_id' });
MonthlyTask.hasMany(MonthlyTaskGrossProfitAllocation, { foreignKey: 'task_id', sourceKey: 'task_id', as: 'grossProfitAllocations' });
MonthlyTaskGrossProfitAllocation.belongsTo(MonthlyTask, { foreignKey: 'task_id', targetKey: 'task_id' });
MonthlyTaskGrossProfitAllocation.belongsTo(Staff, { foreignKey: 'staff_id', targetKey: 'staff_id', as: 'Staff' });
Product.hasMany(OrderItem, { foreignKey: 'product_id', sourceKey: 'product_id' });
OrderItem.belongsTo(Product, { foreignKey: 'product_id', targetKey: 'product_id' });

Order.hasMany(OrderPayment, { foreignKey: 'order_id', sourceKey: 'order_id' });
OrderPayment.belongsTo(Order, { foreignKey: 'order_id', targetKey: 'order_id' });
Order.hasMany(SalesReturnRequest, { foreignKey: 'order_id', sourceKey: 'order_id', as: 'salesReturns' });
SalesReturnRequest.belongsTo(Order, { foreignKey: 'order_id', targetKey: 'order_id', as: 'order' });
SalesReturnRequest.hasMany(SalesReturnRequestItem, { foreignKey: 'return_id', sourceKey: 'return_id', as: 'items' });
SalesReturnRequestItem.belongsTo(SalesReturnRequest, { foreignKey: 'return_id', targetKey: 'return_id' });
SalesReturnRequest.hasOne(SalesReturnSettlement, { foreignKey: 'return_id', sourceKey: 'return_id', as: 'settlement' });
SalesReturnSettlement.belongsTo(SalesReturnRequest, { foreignKey: 'return_id', targetKey: 'return_id', as: 'salesReturn' });
SalesReturnSettlement.hasMany(SalesReturnSettlementItem, { foreignKey: 'settlement_id', sourceKey: 'settlement_id', as: 'items' });
SalesReturnSettlementItem.belongsTo(SalesReturnSettlement, { foreignKey: 'settlement_id', targetKey: 'settlement_id', as: 'settlement' });
SalesReturnSettlement.hasOne(SalesReturnRedInvoice, { foreignKey: 'settlement_id', sourceKey: 'settlement_id', as: 'redInvoice' });
SalesReturnRedInvoice.belongsTo(SalesReturnSettlement, { foreignKey: 'settlement_id', targetKey: 'settlement_id', as: 'settlement' });
Order.hasMany(OrderSupplement, { foreignKey: 'order_id', sourceKey: 'order_id', as: 'supplements' });
OrderSupplement.belongsTo(Order, { foreignKey: 'order_id', targetKey: 'order_id' });
Order.hasOne(OrderGrossProfit, { foreignKey: 'order_id', sourceKey: 'order_id', as: 'grossProfitSnapshot' });
OrderGrossProfit.belongsTo(Order, { foreignKey: 'order_id', targetKey: 'order_id' });
Order.hasMany(SalesReturnGrossProfitLedger, { foreignKey: 'order_id', sourceKey: 'order_id', as: 'salesReturnGrossProfitLedgers' });
SalesReturnGrossProfitLedger.belongsTo(Order, { foreignKey: 'order_id', targetKey: 'order_id', as: 'order' });
SalesReturnRequest.hasMany(SalesReturnGrossProfitLedger, { foreignKey: 'return_id', sourceKey: 'return_id', as: 'grossProfitLedgers' });
SalesReturnGrossProfitLedger.belongsTo(SalesReturnRequest, { foreignKey: 'return_id', targetKey: 'return_id', as: 'salesReturn' });
OrderPayment.belongsTo(DepositOrder, { foreignKey: 'deposit_id', targetKey: 'deposit_id' });
DepositOrder.hasMany(OrderPayment, { foreignKey: 'deposit_id', sourceKey: 'deposit_id' });
DepositOrder.belongsTo(Store, { foreignKey: 'store_id', targetKey: 'store_id' });
Store.hasMany(DepositOrder, { foreignKey: 'store_id', sourceKey: 'store_id' });
DepositOrder.hasMany(DepositRefund, { foreignKey: 'deposit_id', sourceKey: 'deposit_id', as: 'refunds' });
DepositRefund.belongsTo(DepositOrder, { foreignKey: 'deposit_id', targetKey: 'deposit_id' });
DepositOrder.hasMany(DepositRedemption, { foreignKey: 'deposit_id', sourceKey: 'deposit_id', as: 'redemptions' });
DepositRedemption.belongsTo(DepositOrder, { foreignKey: 'deposit_id', targetKey: 'deposit_id' });
Order.hasMany(DepositRedemption, { foreignKey: 'order_id', sourceKey: 'order_id', as: 'depositRedemptions' });
DepositRedemption.belongsTo(Order, { foreignKey: 'order_id', targetKey: 'order_id' });

Order.hasMany(OrderAttachment, { foreignKey: 'order_id', sourceKey: 'order_id' });
OrderAttachment.belongsTo(Order, { foreignKey: 'order_id', targetKey: 'order_id' });

// 采购关联
Supplier.hasMany(PurchaseRequest, { foreignKey: 'supplier_id', sourceKey: 'supplier_id' });
PurchaseRequest.belongsTo(Supplier, { foreignKey: 'supplier_id', targetKey: 'supplier_id' });

Store.hasMany(PurchaseRequest, { foreignKey: 'store_id', sourceKey: 'store_id' });
PurchaseRequest.belongsTo(Store, { foreignKey: 'store_id', targetKey: 'store_id' });
PurchaseRequest.belongsTo(Staff, { foreignKey: 'applicant_staff_id', targetKey: 'staff_id', as: 'Applicant' });

FreightPlatform.hasMany(FreightRecord, { foreignKey: 'platform_id', sourceKey: 'platform_id', as: 'records' });
FreightRecord.belongsTo(FreightPlatform, { foreignKey: 'platform_id', targetKey: 'platform_id', as: 'platform' });
FreightRecord.hasMany(FreightRecordItem, { foreignKey: 'freight_id', sourceKey: 'freight_id', as: 'items' });
FreightRecordItem.belongsTo(FreightRecord, { foreignKey: 'freight_id', targetKey: 'freight_id', as: 'freightRecord' });
Product.hasMany(FreightRecordItem, { foreignKey: 'product_id', sourceKey: 'product_id', as: 'freightItems' });
FreightRecordItem.belongsTo(Product, { foreignKey: 'product_id', targetKey: 'product_id', as: 'product' });

PurchaseRequest.hasMany(PurchaseRequestItem, { foreignKey: 'request_id', sourceKey: 'request_id', as: 'items' });
PurchaseRequestItem.belongsTo(PurchaseRequest, { foreignKey: 'request_id', targetKey: 'request_id' });
PurchaseRequest.hasMany(PurchaseAdjustment, { foreignKey: 'request_id', sourceKey: 'request_id', as: 'adjustments' });
PurchaseAdjustment.belongsTo(PurchaseRequest, { foreignKey: 'request_id', targetKey: 'request_id' });
PurchaseAdjustment.hasMany(PurchaseAdjustmentItem, { foreignKey: 'adjustment_id', sourceKey: 'adjustment_id', as: 'items' });
PurchaseAdjustmentItem.belongsTo(PurchaseAdjustment, { foreignKey: 'adjustment_id', targetKey: 'adjustment_id' });
PurchaseRequestItem.hasMany(PurchaseAdjustmentItem, { foreignKey: 'request_item_id', sourceKey: 'item_id', as: 'adjustmentItems' });
PurchaseAdjustmentItem.belongsTo(PurchaseRequestItem, { foreignKey: 'request_item_id', targetKey: 'item_id' });
Inbound.hasMany(PurchaseAdjustmentItem, { foreignKey: 'inbound_id', sourceKey: 'inbound_id', as: 'purchaseAdjustmentItems' });
PurchaseAdjustmentItem.belongsTo(Inbound, { foreignKey: 'inbound_id', targetKey: 'inbound_id' });
InboundItem.hasMany(PurchaseAdjustmentItem, { foreignKey: 'inbound_item_id', sourceKey: 'item_id', as: 'purchaseAdjustmentItems' });
PurchaseAdjustmentItem.belongsTo(InboundItem, { foreignKey: 'inbound_item_id', targetKey: 'item_id' });

PurchaseRequest.hasMany(PurchaseRequestItem, { foreignKey: 'request_id', sourceKey: 'request_id' });
PurchaseRequestItem.belongsTo(PurchaseRequest, { foreignKey: 'request_id', targetKey: 'request_id' });

Store.hasMany(PurchaseRequest, { foreignKey: 'store_id', sourceKey: 'store_id' });
PurchaseRequest.belongsTo(Store, { foreignKey: 'store_id', targetKey: 'store_id' });

Supplier.hasMany(PurchaseOrder, { foreignKey: 'supplier_id', sourceKey: 'supplier_id' });
PurchaseOrder.belongsTo(Supplier, { foreignKey: 'supplier_id', targetKey: 'supplier_id' });

PurchaseOrder.hasMany(PurchaseOrderItem, { foreignKey: 'order_id', sourceKey: 'order_id' });
PurchaseOrderItem.belongsTo(PurchaseOrder, { foreignKey: 'order_id', targetKey: 'order_id' });

// 入库关联
Store.hasMany(Inbound, { foreignKey: 'store_id', sourceKey: 'store_id' });
Inbound.belongsTo(Store, { foreignKey: 'store_id', targetKey: 'store_id' });

Expense.belongsTo(Store, { foreignKey: 'store_id', targetKey: 'store_id' });
Expense.belongsTo(SettlementAccount, { foreignKey: 'settlement_account_id', targetKey: 'account_id', as: 'SettlementAccount' });
Expense.hasMany(ExpensePerformanceAllocation, { foreignKey: 'expense_id', sourceKey: 'expense_id', as: 'performanceAllocations' });
ExpensePerformanceAllocation.belongsTo(Expense, { foreignKey: 'expense_id', targetKey: 'expense_id', as: 'Expense' });
ExpensePerformanceAllocation.belongsTo(Staff, { foreignKey: 'staff_id', targetKey: 'staff_id', as: 'Staff' });

PurchaseRequest.hasMany(Inbound, { foreignKey: 'purchase_request_id', sourceKey: 'request_id' });
Inbound.belongsTo(PurchaseRequest, { foreignKey: 'purchase_request_id', targetKey: 'request_id' });

Inbound.hasMany(InboundItem, { foreignKey: 'inbound_id', sourceKey: 'inbound_id', as: 'items' });
InboundItem.belongsTo(Inbound, { foreignKey: 'inbound_id', targetKey: 'inbound_id' });

// 应付关联
Supplier.hasMany(Payable, { foreignKey: 'supplier_id', sourceKey: 'supplier_id' });
Payable.belongsTo(Supplier, { foreignKey: 'supplier_id', targetKey: 'supplier_id' });

Supplier.hasMany(SupplierPaymentAccount, { foreignKey: 'supplier_id', sourceKey: 'supplier_id', as: 'paymentAccounts' });
SupplierPaymentAccount.belongsTo(Supplier, { foreignKey: 'supplier_id', targetKey: 'supplier_id' });
Supplier.hasMany(ManufacturerRebatePolicy, { foreignKey: 'supplier_id', sourceKey: 'supplier_id' });
ManufacturerRebatePolicy.belongsTo(Supplier, { foreignKey: 'supplier_id', targetKey: 'supplier_id' });
Supplier.hasMany(ManufacturerPriceHistory, { foreignKey: 'supplier_id', sourceKey: 'supplier_id' });
ManufacturerPriceHistory.belongsTo(Supplier, { foreignKey: 'supplier_id', targetKey: 'supplier_id' });

Supplier.hasMany(Settlement, { foreignKey: 'supplier_id', sourceKey: 'supplier_id' });
Settlement.belongsTo(Supplier, { foreignKey: 'supplier_id', targetKey: 'supplier_id' });

Settlement.hasMany(SettlementItem, { foreignKey: 'settlement_id', sourceKey: 'settlement_id', as: 'items' });
SettlementItem.belongsTo(Settlement, { foreignKey: 'settlement_id', targetKey: 'settlement_id' });

Settlement.hasMany(SettlementPaymentRecord, { foreignKey: 'settlement_id', sourceKey: 'settlement_id', as: 'payments' });
SettlementPaymentRecord.belongsTo(Settlement, { foreignKey: 'settlement_id', targetKey: 'settlement_id' });
SettlementPaymentBatch.hasMany(SettlementPaymentRecord, { foreignKey: 'batch_id', sourceKey: 'batch_id', as: 'records' });
SettlementPaymentRecord.belongsTo(SettlementPaymentBatch, { foreignKey: 'batch_id', targetKey: 'batch_id' });
SettlementAccount.hasMany(SettlementPaymentBatch, { foreignKey: 'account_id', sourceKey: 'account_id' });
SettlementPaymentBatch.belongsTo(SettlementAccount, { foreignKey: 'account_id', targetKey: 'account_id' });
PurchaseInvoice.hasMany(PurchaseInvoiceAllocation, { foreignKey: 'invoice_id', sourceKey: 'invoice_id', as: 'allocations' });
PurchaseInvoiceAllocation.belongsTo(PurchaseInvoice, { foreignKey: 'invoice_id', targetKey: 'invoice_id' });
SettlementPaymentRecord.hasMany(PurchaseInvoiceAllocation, { foreignKey: 'payment_id', sourceKey: 'payment_id', as: 'invoiceAllocations' });
PurchaseInvoiceAllocation.belongsTo(SettlementPaymentRecord, { foreignKey: 'payment_id', targetKey: 'payment_id' });

// 支付方式关联结算账号
SettlementAccount.hasMany(PaymentMethod, { foreignKey: 'settlement_account_id', sourceKey: 'account_id' });
PaymentMethod.belongsTo(SettlementAccount, { foreignKey: 'settlement_account_id', targetKey: 'account_id' });
SettlementAccount.hasMany(PaymentMethod, { foreignKey: 'receivable_settlement_account_id', sourceKey: 'account_id', as: 'ReceivablePaymentMethods' });
PaymentMethod.belongsTo(SettlementAccount, { foreignKey: 'receivable_settlement_account_id', targetKey: 'account_id', as: 'ReceivableSettlementAccount' });

SettlementAccount.hasMany(SettlementAccountTransaction, { foreignKey: 'account_id', sourceKey: 'account_id' });
SettlementAccountTransaction.belongsTo(SettlementAccount, { foreignKey: 'account_id', targetKey: 'account_id' });

// 收款方式-门店多对多关联
PaymentMethod.belongsToMany(Store, { through: PaymentMethodStore, foreignKey: 'method_id', otherKey: 'store_id', as: 'Stores' });
Store.belongsToMany(PaymentMethod, { through: PaymentMethodStore, foreignKey: 'store_id', otherKey: 'method_id', as: 'PaymentMethods' });
PaymentMethodStore.belongsTo(PaymentMethod, { foreignKey: 'method_id', targetKey: 'method_id' });
PaymentMethodStore.belongsTo(Store, { foreignKey: 'store_id', targetKey: 'store_id' });
PaymentMethodStore.belongsTo(SettlementAccount, { foreignKey: 'settlement_account_id', targetKey: 'account_id' });
PaymentMethodStore.belongsTo(SettlementAccount, { foreignKey: 'receivable_settlement_account_id', targetKey: 'account_id', as: 'ReceivableSettlementAccount' });
PaymentMethod.hasMany(PaymentMethodStore, { foreignKey: 'method_id', sourceKey: 'method_id' });
Store.hasMany(PaymentMethodStore, { foreignKey: 'store_id', sourceKey: 'store_id' });

DailyStatement.belongsTo(Store, { foreignKey: 'store_id', targetKey: 'store_id' });
Store.hasMany(DailyStatement, { foreignKey: 'store_id', sourceKey: 'store_id' });
DailyStatement.hasMany(DailyStatementDetail, { foreignKey: 'statement_id', sourceKey: 'statement_id', as: 'Details' });
DailyStatementDetail.belongsTo(DailyStatement, { foreignKey: 'statement_id', targetKey: 'statement_id' });

ApprovalFlowDefinition.hasMany(ApprovalFlowInstance, { foreignKey: 'definition_id', sourceKey: 'definition_id', as: 'Instances' });
ApprovalFlowInstance.belongsTo(ApprovalFlowDefinition, { foreignKey: 'definition_id', targetKey: 'definition_id', as: 'Definition' });
ApprovalFlowInstance.hasMany(ApprovalTask, { foreignKey: 'instance_id', sourceKey: 'instance_id', as: 'Tasks' });
ApprovalTask.belongsTo(ApprovalFlowInstance, { foreignKey: 'instance_id', targetKey: 'instance_id', as: 'Instance' });
ApprovalFlowInstance.hasMany(ApprovalActionLog, { foreignKey: 'instance_id', sourceKey: 'instance_id', as: 'Logs' });
ApprovalActionLog.belongsTo(ApprovalFlowInstance, { foreignKey: 'instance_id', targetKey: 'instance_id', as: 'Instance' });
  ApprovalTask.belongsTo(Staff, { foreignKey: 'assignee_staff_id', targetKey: 'staff_id', as: 'Assignee' });
  ApprovalActionLog.belongsTo(Staff, { foreignKey: 'actor_staff_id', targetKey: 'staff_id', as: 'Actor' });

require('../utils/snCode').installSnModelNormalization(sequelize.models);

const InventoryFoundation = sequelize.define('InventoryFoundation', {
  basis_id: { type: DataTypes.STRING(32), primaryKey: true },
  identity_key: { type: DataTypes.STRING(191), allowNull: false, unique: true },
  product_id: { type: DataTypes.STRING(32), allowNull: false },
  product_name: { type: DataTypes.STRING(255) },
  entity_type: { type: DataTypes.STRING(24), allowNull: false },
  sn_code: { type: DataTypes.STRING(128) },
  batch_no: { type: DataTypes.STRING(128) },
  purchase_cost: { type: DataTypes.DECIMAL(14,2), allowNull: true },
  cost_mode: { type: DataTypes.STRING(24), allowNull: true },
  company_price: { type: DataTypes.DECIMAL(14,2), allowNull: true },
  invoice_type: { type: DataTypes.STRING(24), allowNull: true },
  status: { type: DataTypes.STRING(24), allowNull: false, defaultValue: 'pending' },
  reason: { type: DataTypes.STRING(1000) },
  source_data: { type: DataTypes.JSON },
  revision: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
  updated_by: { type: DataTypes.STRING(64) },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  update_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_INVENTORY_FOUNDATION', timestamps: false });
const InventoryFoundationRef = sequelize.define('InventoryFoundationRef', {
  reference_key: { type: DataTypes.STRING(191), primaryKey: true },
  basis_id: { type: DataTypes.STRING(32), allowNull: false },
  store_id: { type: DataTypes.STRING(32), allowNull: false },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_INVENTORY_FOUNDATION_REF', timestamps: false,
  indexes: [{ fields: ['basis_id'] }, { fields: ['store_id'] }] });


const TaskTemplate = sequelize.define('TaskTemplate', {
  template_id: {type: DataTypes.STRING(150), primaryKey: true},
  definition_id: {type: DataTypes.STRING(36), allowNull:false},
  cycle: {type: DataTypes.STRING(12), allowNull:false},
  owner: {type: DataTypes.STRING(36), allowNull:false},
  payload: {type: DataTypes.JSON, allowNull:false},
  last_key: DataTypes.STRING(22),
  message: DataTypes.STRING(255),
  enabled: {type: DataTypes.BOOLEAN, defaultValue:true}
}, {tableName:'T_OPERATING_TASK_TEMPLATE', timestamps:true, underscored:true});

const MonthlyIndicatorDefinition = sequelize.define('MonthlyIndicatorDefinition', {
  definition_id: { type: DataTypes.STRING(36), primaryKey: true },
  distributor_id: { type: DataTypes.STRING(32), allowNull: false },
  store_id: { type: DataTypes.STRING(32) },
  source: { type: DataTypes.STRING(16), allowNull: false },
  name: { type: DataTypes.STRING(128), allowNull: false },
  config: { type: DataTypes.JSON, allowNull: false },
  status: { type: DataTypes.TINYINT, defaultValue: 1 }
}, { tableName: 'T_MONTHLY_INDICATOR_DEFINITION', timestamps: false,
  indexes: [{ name: 'idx_mid_distributor_store', fields: ['distributor_id', 'store_id'] }] });

const MonthlyIndicator = sequelize.define('MonthlyIndicator', {
  indicator_id: { type: DataTypes.STRING(36), primaryKey: true },
  definition_id: { type: DataTypes.STRING(36) },
  release_id: { type: DataTypes.STRING(36) },
  month_key: { type: DataTypes.STRING(22), allowNull: false },
  store_id: { type: DataTypes.STRING(32), allowNull: false },
  source: { type: DataTypes.STRING(16), allowNull: false },
  name: { type: DataTypes.STRING(128), allowNull: false },
  role_code: { type: DataTypes.STRING(32), allowNull: false },
  role_codes: { type: DataTypes.JSON },
  metric: { type: DataTypes.STRING(16), allowNull: false },
  target: { type: DataTypes.DECIMAL(16, 2), allowNull: false },
  product_ids: { type: DataTypes.JSON, allowNull: false },
  category_ids: { type: DataTypes.JSON },
  scope_config: { type: DataTypes.JSON },
  check_method: { type: DataTypes.STRING(16) },
  requirements: { type: DataTypes.STRING(1000), allowNull: false },
  status: { type: DataTypes.TINYINT, defaultValue: 1 },
  created_by: { type: DataTypes.BIGINT, allowNull: false }
}, { tableName: 'T_MONTHLY_INDICATOR', timestamps: false, indexes: [{ name: 'idx_mi_month_store', fields: ['month_key', 'store_id'] }] });

const MonthlyIndicatorPlan = sequelize.define('MonthlyIndicatorPlan', {
  plan_id: { type: DataTypes.STRING(36), primaryKey: true },
  month_key: { type: DataTypes.STRING(22), allowNull: false },
  definition_id: { type: DataTypes.STRING(36), allowNull: false },
  company_targets: { type: DataTypes.JSON, allowNull: false },
  status: { type: DataTypes.TINYINT, defaultValue: 1 }
}, { tableName: 'T_MONTHLY_INDICATOR_PLAN', timestamps: false,
  indexes: [{ name: 'idx_mip_month_definition', unique: true, fields: ['month_key', 'definition_id'] }] });

const MonthlyIndicatorAssignment = sequelize.define('MonthlyIndicatorAssignment', {
  assignment_id: { type: DataTypes.STRING(36), primaryKey: true },
  indicator_id: { type: DataTypes.STRING(36), allowNull: false },
  staff_id: { type: DataTypes.BIGINT, allowNull: false },
  target: { type: DataTypes.DECIMAL(16, 2), allowNull: false }
}, { tableName: 'T_MONTHLY_INDICATOR_ASSIGNMENT', timestamps: false,
  indexes: [
    { name: 'uk_mia_indicator_staff', unique: true, fields: ['indicator_id', 'staff_id'] },
    { name: 'idx_mia_staff', fields: ['staff_id'] }
  ] });

const MonthlyIndicatorEvidence = sequelize.define('MonthlyIndicatorEvidence', {
  evidence_id: { type: DataTypes.STRING(36), primaryKey: true },
  assignment_id: { type: DataTypes.STRING(36), allowNull: false },
  instance_id: { type: DataTypes.STRING(36) },
  applicant_staff_id: { type: DataTypes.BIGINT, allowNull: false },
  supervisor_staff_id: { type: DataTypes.BIGINT, allowNull: false },
  original_name: { type: DataTypes.STRING(255), allowNull: false },
  mime_type: { type: DataTypes.STRING(120), allowNull: false },
  attachment: { type: DataTypes.BLOB('medium'), allowNull: false },
  result_text: { type: DataTypes.TEXT },
  create_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, { tableName: 'T_MONTHLY_INDICATOR_EVIDENCE', timestamps: false,
  indexes: [
    { name: 'idx_mie_assignment', fields: ['assignment_id'] },
    { name: 'uk_mie_instance', unique: true, fields: ['instance_id'] }
  ] });

module.exports = {
  TaskTemplate, MonthlyIndicatorPlan, MonthlyIndicatorDefinition, MonthlyIndicator, MonthlyIndicatorAssignment, MonthlyIndicatorEvidence,
  InventoryFoundation,
  InventoryFoundationRef,
  sequelize,
  Region,
  Distributor,
  Store,
  Staff,
  Menu,
  Role,
  RoleMenu,
  StaffRole,
  StaffStorePermission,
  StaffDistributorPermission,
  RegionPermission,
  ApprovalFlowDefinition,
  ApprovalFlowInstance,
  ApprovalTask,
  ApprovalActionLog,
  BusinessActionLog,
  Product,
  ProductPn,
  ProductSn,
  ResourceCategory,
  GoodsType,
  GoodsTypeResource,
  InventoryResourceRight,
  ResourceRightChangeOrder,
  ProductResourceCostConfig,
  InventoryResourceCostAdjustment,
  ResourceSettlement,
  SalesCashRebatePolicy,
  SalesCashRebateClaim,
  SalesCashRebateClaimItem,
  SalesCashRebateReceipt,
  StaffCareCreditTransaction,
  ProductBarcode,
  SnLog,
  ProductCategory,
  ProductCategoryField,
  ProductApplication,
  ProductPrice,
  ProductPriceImportBatch,
  ProductPriceChangeLog,
  ProductImportTask,
  SnDistributorPrice,
  SnDistributorPriceChangeLog,
  Location,
  InventoryWarning,
  Supplier,
  PurchaseRequest,
  PurchaseRequestItem,
  FreightPlatform,
  FreightRecord,
  FreightRecordItem,
  PurchaseAdjustment,
  PurchaseAdjustmentItem,
  PurchaseOrder,
  PurchaseOrderItem,
  Order,
  OrderItem,
  OrderPayment,
  SalesReturnRequest,
  SalesReturnRequestItem,
  SalesReturnSettlement,
  SalesReturnSettlementItem,
  SalesReturnRedInvoice,
  OrderSupplement,
  OrderGrossProfit,
  ProductProfitIncome,
  ProductSettlementOrder,
  ProductSettlementItem,
  ProductSettlementAdjustment,
  ProductSettlementAdjustmentItem,
  SalesReturnGrossProfitLedger,
  DepositOrder,
  DepositRefund,
  DepositRedemption,
  OrderAttachment,
  Inbound,
  NonPurchaseReceipt,
  InboundItem,
  InboundItemSn,
  Outbound,
  OutboundItem,
  Transfer,
  TransferItem,
  InventoryConversion,
  InventoryConversionItem,
  InventoryBatchApplication,
  InventoryBatchApplicationItem,
  NonSnInventoryBatchRight,
  ReturnStock,
  ReturnStockItem,
  DailyStatement,
  DailyStatementDetail,
  SubsidyAccountRoute,
  SubsidyReceipt,
  SubsidyReceiptAllocation,
  SubsidyReceivableAdjustment,
  Expense,
  PersonalAdvanceAccount,
  ExpenseType,
  ExpensePerformanceAllocation,
  ExpenseAccountingPeriod,
  CustomerSource,
  PaymentMethod,
  PaymentMethodStore,
  SupplementItem,
  SettlementAccount,
  SettlementAccountTransaction,
  Payable,
  SupplierPaymentAccount,
  ManufacturerRebatePolicy,
  ManufacturerPriceHistory,
  Settlement,
  SettlementItem,
  SettlementPaymentBatch,
  SettlementPaymentRecord,
  PurchaseInvoice,
  PurchaseInvoiceNumber,
  PurchaseInvoiceAllocation,
  SupplierRebate,
  RebatePostingOrder,
  RebateSettlementAllocation,
  RebateEstimate,
  SalesSettlementCostAdjustment,
  PerformanceProfitAdjustment,
  PerformanceProfitAdjustmentAttachment,
  MonthlyTask,
  MonthlyTaskProductBatch,
  MonthlyTaskProduct,
  MonthlyTaskGrossProfitAllocation,
  Inventory
};

require('../modules/inventory/foundationIntake').install(module.exports);
