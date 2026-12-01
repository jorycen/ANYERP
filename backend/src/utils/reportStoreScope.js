const { QueryTypes } = require('sequelize');
const { sequelize } = require('../models');

const EXCLUDED_REPORT_REGION = '合作经营（虚拟）';

async function excludeVirtualReportStores(storeIds, query = (sql, replacements) =>
  sequelize.query(sql, { type: QueryTypes.SELECT, replacements })) {
  if (!storeIds.length) return [];
  const global = storeIds.includes('*');
  const rows = await query(
    `SELECT s.STORE_ID AS storeId
       FROM T_STORE s
      WHERE ${global ? 's.IS_DELETED = 0 AND s.STATUS = 1' : 's.STORE_ID IN (:storeIds)'}
        AND NOT EXISTS (
          SELECT 1 FROM T_REGION r WHERE r.REGION_ID = s.REGION_ID AND r.NAME = :excludedRegion
        )`,
    { excludedRegion: EXCLUDED_REPORT_REGION, ...(global ? {} : { storeIds }) }
  );
  const included = new Set(rows.map(row => String(row.storeId)));
  return global ? [...included] : storeIds.filter(id => included.has(String(id)));
}

async function resolveVisibleReportStoreIds(user, query) {
  const { resolveReportStoreIds } = require('./storePermissions');
  return excludeVirtualReportStores(await resolveReportStoreIds(user), query);
}

module.exports = { EXCLUDED_REPORT_REGION, excludeVirtualReportStores, resolveVisibleReportStoreIds };
