const { DataTypes: D } = require('sequelize');
const { sequelize } = require('../../models');
function model(name, tableName, attrs) { return sequelize.define(name, attrs, { tableName, timestamps: false }); }
// Sequelize adds field metadata to the definition, so each model needs its own object.
const primaryKey = () => ({ type: D.STRING(32), primaryKey: true });
const Policy = model('SnSalesBonusPolicy', 'T_SN_SALES_BONUS_POLICY', {
  policy_id: primaryKey(), sn_id: D.STRING(32), distributor_id: D.STRING(32), amount: D.DECIMAL(12,2),
  effective_start: D.DATE, effective_end: D.DATE, status: D.TINYINT, version: D.INTEGER, remark: D.STRING(512),
  update_user: D.STRING(64), update_time: D.DATE, create_time: D.DATE
});
const Award = model('SnSalesBonusAward', 'T_SN_SALES_BONUS_AWARD', {
  award_id: primaryKey(), policy_id: D.STRING(32), sn_id: D.STRING(32), sn_code: D.STRING(128), pn_code: D.STRING(64), product_name: D.STRING(255),
  order_id: D.STRING(32), order_no: D.STRING(64), order_item_id: D.BIGINT, store_id: D.STRING(32), distributor_id: D.STRING(32),
  staff_id: D.BIGINT, staff_name: D.STRING(64), amount: D.DECIMAL(12,2), status: D.STRING(32), snapshot_json: D.JSON,
  batch_id: D.STRING(32), return_id: D.STRING(32), recovered_amount: D.DECIMAL(12,2), archive_time: D.DATE,
  create_time: D.DATE, update_time: D.DATE
});
const Batch = model('SnSalesBonusBatch', 'T_SN_SALES_BONUS_BATCH', {
  batch_id: primaryKey(), request_key: D.STRING(64), payer_staff_id: D.BIGINT, payer_name: D.STRING(64), store_id: D.STRING(32),
  amount: D.DECIMAL(12,2), expense_id: D.STRING(32), paid_date: D.DATEONLY, proof_json: D.JSON, create_time: D.DATE
});
const Recovery = model('SnSalesBonusRecovery', 'T_SN_SALES_BONUS_RECOVERY', {
  recovery_id: primaryKey(), request_key: D.STRING(64), award_id: D.STRING(32), batch_id: D.STRING(32), store_id: D.STRING(32),
  amount: D.DECIMAL(12,2), destination: D.STRING(16), recovery_date: D.DATEONLY, accounting_month: D.STRING(7),
  expense_id: D.STRING(32), proof_json: D.JSON, operator_id: D.BIGINT, operator_name: D.STRING(64), create_time: D.DATE
});
module.exports = { Policy, Award, Batch, Recovery };
