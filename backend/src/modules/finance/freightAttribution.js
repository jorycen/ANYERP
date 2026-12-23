const { randomUUID } = require('node:crypto');
const { Op } = require('sequelize');
const { sequelize, Staff } = require('../../models');
const { accessibleDistributorIds, canAccessDistributor, validateDistributorIds } = require('../../utils/distributorScope');
const { required } = require('./prepaidExpenseLedger');
const { select, write } = require('./freightReconciliation');
const { recordBusinessAction } = require('../../utils/businessActionLog');

async function unitsForUser(user, transaction) {
  const ids = accessibleDistributorIds(user);
  const staffId = user.staffId;
  if (!staffId || !ids.length) return [];
  const scope = ids.includes('*') ? '' : 'AND u.distributor_id IN (:ids)';
  return select(`SELECT u.unit_id, u.unit_name, u.distributor_id FROM T_FREIGHT_ATTRIBUTION_UNIT u
    JOIN T_FREIGHT_ATTRIBUTION_MEMBER m ON m.unit_id = u.unit_id
    WHERE m.staff_id = :staffId AND u.status = 'active' ${scope} ORDER BY u.unit_name`,
  { staffId, ids }, transaction);
}

async function listUnits(ctx) {
  const ids = accessibleDistributorIds(ctx.state.user);
  const scope = ids.includes('*') ? '' : 'WHERE u.distributor_id IN (:ids)';
  const rows = ids.length ? await select(`
    SELECT u.unit_id, u.distributor_id, u.unit_name, u.status, m.staff_id FROM T_FREIGHT_ATTRIBUTION_UNIT u
    LEFT JOIN T_FREIGHT_ATTRIBUTION_MEMBER m ON m.unit_id = u.unit_id ${scope}
    ORDER BY u.unit_name, u.unit_id, m.staff_id`, { ids }) : [];
  const units = new Map();
  for (const { staff_id, ...unit } of rows) {
    if (!units.has(unit.unit_id)) units.set(unit.unit_id, { ...unit, staff_ids: [] });
    if (staff_id != null) units.get(unit.unit_id).staff_ids.push(String(staff_id));
  }
  ctx.body = { code: 0, data: [...units.values()] };
}

async function saveUnit(ctx) {
  const body = ctx.request.body || {};
  const user = ctx.state.user;
  const distributorId = required(body.distributorId, 32, '归属经销商');
  if (!canAccessDistributor(user, distributorId)) ctx.throw(403, '无权配置该公司运费归属');
  await validateDistributorIds([distributorId]);
  const unitName = required(body.unitName, 128, '归属单位名称');
  if (!Array.isArray(body.staffIds) || body.staffIds.length > 200 ||
      body.staffIds.some(id => !/^[1-9]\d{0,14}$/.test(String(id)))) ctx.throw(400, '成员须为有效员工 ID');
  const ids = [...new Set(body.staffIds.map(String))];
  const requestedId = ctx.params.unitId;
  const unitId = requestedId || randomUUID().replaceAll('-', '');
  await sequelize.transaction(async transaction => {
    const staff = ids.length ? await Staff.findAll({
      where: { staff_id: { [Op.in]: ids }, distributor_id: distributorId, status: 1, is_deleted: 0 },
      transaction
    }) : [];
    if (staff.length !== ids.length) ctx.throw(409, '成员不存在、已停用或不属于该公司');
    const values = { distributorId, unitName, unitId };
    if (requestedId) {
      const [unit] = await select('SELECT * FROM T_FREIGHT_ATTRIBUTION_UNIT WHERE unit_id = :unitId FOR UPDATE', values, transaction);
      if (!unit || unit.distributor_id !== distributorId) ctx.throw(404, '归属单位不存在');
      await write('UPDATE T_FREIGHT_ATTRIBUTION_UNIT SET unit_name = :unitName WHERE unit_id = :unitId', values, transaction);
      await write('DELETE FROM T_FREIGHT_ATTRIBUTION_MEMBER WHERE unit_id = :unitId', values, transaction);
    } else {
      await write(`INSERT INTO T_FREIGHT_ATTRIBUTION_UNIT (unit_id, distributor_id, unit_name)
        VALUES (:unitId, :distributorId, :unitName)`, values, transaction);
    }
    for (const staffId of ids) {
      await write('INSERT INTO T_FREIGHT_ATTRIBUTION_MEMBER (unit_id, staff_id) VALUES (:unitId, :staffId)',
        { unitId, staffId }, transaction);
    }
    await recordBusinessAction({
      businessType: 'freight_attribution_unit', businessId: unitId, action: requestedId ? 'update' : 'create',
      user, detail: { unitName, staffIds: ids }, transaction
    });
  });
  ctx.body = { code: 0, data: { unitId } };
}

module.exports = { listUnits, saveUnit, unitsForUser };
