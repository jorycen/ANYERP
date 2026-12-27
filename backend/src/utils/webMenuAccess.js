const { randomUUID } = require('node:crypto');
const managers = ['boss', 'admin'];
const assetRoles = [...managers, 'finance', 'manager', 'store_manager', 'store_admin', 'staff', 'clerk'];
function canViewAssets(roles = []) {
  return !roles.includes('mall_report_viewer') && roles.some(role => assetRoles.includes(role));
}
const catalog = [
  ['fixed_assets', '固定资产管理', null, '/fixed-assets', 'Box', assetRoles],
  ['sales_sn_bonus', '销售红包发放明细', 'sales', '/sales/sn-bonus', null, [...managers, 'finance']],
  ['anyshop', '商城管理', null, '/shop', 'Goods', managers],
  ['shop-referrals', '推荐管理', 'customer_ops', '/customer-ops/referrals', null, managers],
  ['inventory_thresholds', '库存经营阈值', 'inventory', '/inventory/thresholds', null, managers],
  ['reports_care_credit', 'CARE卡可用金', 'reports', '/reports/care-credit', null,
    [...managers, 'finance', 'purchaser', 'manager', 'store_manager', 'clerk', 'staff']],
];

// Seed grants once. Restarting must never undo an administrator's changes.
async function ensureWebMenus(db) {
  await db.transaction(async transaction => {
    const lock = db.getDialect() === 'mysql' ? ' FOR UPDATE' : '';
    const [rows] = await db.query('SELECT MENU_ID, MENU_CODE, PATH, PARENT_ID, SORT_ORDER FROM T_MENU' + lock, { transaction });
    for (const [code, name, parentCode, path, icon, roles] of catalog) {
      if (rows.some(row => row.MENU_CODE === code || row.PATH === path)) continue;
      const parent = rows.find(row => row.MENU_CODE === parentCode)?.MENU_ID || null;
      const order = 1 + Math.max(0, ...rows.filter(row => (row.PARENT_ID || null) === parent).map(row => Number(row.SORT_ORDER || 0)));
      const id = randomUUID().replaceAll('-', '');
      await db.query(`INSERT INTO T_MENU (MENU_ID,MENU_CODE,NAME,PARENT_ID,MENU_TYPE,PATH,ICON,SORT_ORDER,STATUS)
        VALUES (?, ?, ?, ?, 'menu', ?, ?, ?, 1)`, { transaction, replacements: [id, code, name, parent, path, icon, order] });
      await db.query(`INSERT INTO T_ROLE_MENU (ROLE_ID,MENU_ID)
        SELECT ROLE_ID, ? FROM T_ROLE WHERE ROLE_CODE IN (?) AND STATUS=1`, { transaction, replacements: [id, roles] });
      rows.push({ MENU_ID: id, MENU_CODE: code, PATH: path, PARENT_ID: parent, SORT_ORDER: order });
    }
  });
}

async function allStores(user) {
  if (user.roles?.includes('boss') || user.accessibleStoreIds?.includes('*')) return true;
  if (!user.accessibleStoreIds?.length) return false;
  const { Store } = require('../models');
  const { Op } = require('sequelize');
  return (await Store.count({ where: { status: 1, is_deleted: 0, store_id: { [Op.notIn]: user.accessibleStoreIds } } })) === 0;
}

async function visibleMenus(menus, user) {
  // The online shop has its own catalog, inventory and orders. Referral data remains company-wide.
  const referrals = '/customer-ops/referrals';
  const showReferrals = menus.some(m => m.path === referrals) && await allStores(user);
  return menus.filter(m => (m.path !== referrals || showReferrals)
    && (m.path !== '/fixed-assets' || canViewAssets(user.roles))
    && (m.path !== '/sales/sn-bonus' || user.roles.some(role => [...managers, 'finance'].includes(role)))
    && (m.path !== '/inventory/thresholds' || user.roles.some(role => managers.includes(role))));
}

async function hasMenu(user, path) {
  if (!user?.roles?.length) return false;
  const { sequelize } = require('../models');
  const [rows] = await sequelize.query(`SELECT 1 FROM T_MENU m
    JOIN T_ROLE_MENU rm ON rm.MENU_ID=m.MENU_ID JOIN T_ROLE r ON r.ROLE_ID=rm.ROLE_ID
    WHERE m.PATH=? AND m.STATUS=1 AND r.STATUS=1 AND r.ROLE_CODE IN (?) LIMIT 1`,
    { replacements: [path, user.roles] });
  if (!rows.length) return false;
  return path !== '/customer-ops/referrals' || await allStores(user);
}

const requireMenu = path => async (ctx, next) => {
  if (!await hasMenu(ctx.state.user, path)) ctx.throw(403, '无此菜单权限');
  return next();
};

module.exports = { canViewAssets, ensureWebMenus, visibleMenus, allStores, hasMenu, requireMenu };
