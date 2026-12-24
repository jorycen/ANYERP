// Compatibility migration only: preserve existing policy dates and business rows.
const { QueryTypes } = require('sequelize');
async function ensure(db) {
  const inspect = () => db.query(`SELECT COLUMN_NAME, IS_NULLABLE FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='T_SN_SALES_BONUS_POLICY'
      AND COLUMN_NAME IN ('EFFECTIVE_START','EFFECTIVE_END')`, { type: QueryTypes.SELECT });
  const fields = await inspect();
  if (fields.length !== 2) throw new Error('销售红包有效期字段缺失，请先完成政策表迁移');
  if (fields.some(row => row.IS_NULLABLE !== 'YES')) {
    await db.query('ALTER TABLE T_SN_SALES_BONUS_POLICY MODIFY COLUMN EFFECTIVE_START DATETIME NULL, MODIFY COLUMN EFFECTIVE_END DATETIME NULL');
    const checked = await inspect();
    if (checked.length !== 2 || checked.some(row => row.IS_NULLABLE !== 'YES')) throw new Error('销售红包有效期字段仍不可为空，迁移未完成');
  }
}
module.exports = { ensure };
