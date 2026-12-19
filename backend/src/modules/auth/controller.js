const { visibleMenus } = require('../../utils/webMenuAccess');
/**
 * 认证控制器
 */
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const { Staff, Role, Menu, RoleMenu, StaffRole, Store, Region, Distributor } = require('../../models');
const config = require('../../config');
const { resolveAccessibleStoreIds, resolvePrimaryStoreId, resolveConfiguredRegions, isStoreScopedAccount } = require('../../utils/storePermissions');
const { resolveStaffDistributorIds } = require('../../utils/distributorScope');

/**
 * 登录
 */
async function login(ctx) {
  const { phone, password } = ctx.request.body;

  if (!phone || !password) {
    ctx.throw(400, '请输入手机号和密码');
  }

  // 查询用户（包含角色信息）
  const staff = await Staff.findOne({
    where: { phone, is_deleted: 0 },
    include: [
      { model: Role, as: 'Roles', where: { status: 1 }, required: false },
      { model: Store, as: 'Store', include: [{ model: Region, as: 'Region' }] }
    ]
  });

  if (!staff) {
    ctx.throw(401, '账号或密码错误');
  }

  // 验证密码
  const isValid = await bcrypt.compare(password, staff.password_hash);
  if (!isValid) {
    ctx.throw(401, '账号或密码错误');
  }

  // 检查状态
  if (staff.status !== 1) {
    ctx.throw(401, '账号已停用');
  }

  // 获取角色信息 - 优先从关联表, 回退到 staff.role_code
  let roles = staff.Roles || [];
  if (roles.length === 0 && staff.role_code) {
    roles = await Role.findAll({
      where: { role_code: staff.role_code, status: 1 }
    });
  }
  const roleCodes = roles.map(r => String(r.role_code || '').trim().toLowerCase()).filter(Boolean);
  const roleNames = roles.map(r => r.name);
  const assignedStoreIds = await resolveAccessibleStoreIds(staff, roleCodes);
  const effectiveStoreId = isStoreScopedAccount(roleCodes)
    ? resolvePrimaryStoreId(staff, assignedStoreIds)
    : null;
  const effectiveStore = effectiveStoreId
    ? await Store.findByPk(effectiveStoreId, { attributes: ['store_id', 'name'] })
    : null;

  // 查询菜单权限
  const roleIds = roles.map(r => r.role_id);
  const roleMenus = await RoleMenu.findAll({
    where: { role_id: roleIds },
    attributes: ['menu_id']
  });
  const menuIds = [...new Set(roleMenus.map(rm => rm.menu_id))];
  const menus = await Menu.findAll({
    where: { menu_id: menuIds, status: 1 },
    order: [['sort_order', 'ASC'], ['menu_id', 'ASC']]
  });

  const configuredRegions = await resolveConfiguredRegions(staff, roleCodes);
  const accessibleDistributorIds = roleCodes.includes('boss') ? ['*'] : await resolveStaffDistributorIds(staff);

  // 生成 token
  const token = jwt.sign(
    {
      staffId: staff.staff_id,
      phone: staff.phone,
      roleCode: staff.role_code
    },
    config.jwt.secret,
    { expiresIn: config.jwt.expiresIn }
  );

  const distributor = staff.distributor_id
    ? await Distributor.findByPk(staff.distributor_id, { attributes: ['distributor_id', 'name'] })
    : null;

  ctx.body = {
    token,
    userInfo: {
      staffId: staff.staff_id,
      name: staff.name,
      phone: staff.phone,
      roleCode: staff.role_code,
      roleName: roleNames.join('、') || '员工',
      roleNames,
      roles: roleCodes,
      distributorId: staff.distributor_id || '',
      distributorIds: accessibleDistributorIds,
      accessibleDistributorIds,
      distributorName: distributor?.name || '',
      scopeType: isStoreScopedAccount(roleCodes) ? 'store' : (roleCodes.includes('boss') ? 'global' : 'distributor'),
      storeId: effectiveStoreId,
      storeName: effectiveStore?.name || '',
      regionId: staff.region_id,
      regionCodes: configuredRegions.codes,
      regionIds: configuredRegions.ids,
      storeIds: assignedStoreIds,
      menus: buildMenuTree(await visibleMenus(menus, { roles: roleCodes, accessibleStoreIds: assignedStoreIds }))
    }
  };
}

/**
 * 获取用户信息
 */
async function getUserInfo(ctx) {
  const user = ctx.state.user;

  const staff = await Staff.findByPk(user.staffId, {
    include: [
      { model: Role, as: 'Roles', where: { status: 1 }, required: false },
      { model: Store, as: 'Store', include: [{ model: Region, as: 'Region' }] }
    ]
  });

  if (!staff) {
    ctx.throw(404, '用户不存在');
  }

  // 查询角色和菜单
  let roles = staff.Roles || [];
  if (roles.length === 0 && staff.role_code) {
    roles = await Role.findAll({
      where: { role_code: staff.role_code, status: 1 }
    });
  }
  const roleIds = roles.map(r => r.role_id);
  const roleMenus = await RoleMenu.findAll({
    where: { role_id: roleIds }
  });

  const menuIds = [...new Set(roleMenus.map(rm => rm.menu_id))];
  const menus = await Menu.findAll({
    where: { menu_id: menuIds, status: 1 },
    order: [['sort_order', 'ASC'], ['menu_id', 'ASC']]
  });

  const roleCodes = roles.map(r => String(r.role_code || '').trim().toLowerCase()).filter(Boolean);
  const roleNames = roles.map(r => r.name);
  const assignedStoreIds = await resolveAccessibleStoreIds(staff, roleCodes);
  const configuredRegions = await resolveConfiguredRegions(staff, roleCodes);
  const accessibleDistributorIds = roleCodes.includes('boss') ? ['*'] : await resolveStaffDistributorIds(staff);
  const effectiveStoreId = isStoreScopedAccount(roleCodes)
    ? resolvePrimaryStoreId(staff, assignedStoreIds)
    : null;
  const effectiveStore = effectiveStoreId
    ? await Store.findByPk(effectiveStoreId, { attributes: ['store_id', 'name'] })
    : null;
  const distributor = staff.distributor_id
    ? await Distributor.findByPk(staff.distributor_id, { attributes: ['distributor_id', 'name'] })
    : null;

  ctx.body = {
    staffId: staff.staff_id,
    name: staff.name,
    phone: staff.phone,
    roleCode: staff.role_code,
    roleName: roleNames.join('、') || '员工',
    roleNames,
    roles: roleCodes,
    distributorId: staff.distributor_id || '',
    distributorIds: accessibleDistributorIds,
    accessibleDistributorIds,
    distributorName: distributor?.name || '',
    scopeType: isStoreScopedAccount(roleCodes) ? 'store' : (roleCodes.includes('boss') ? 'global' : 'distributor'),
    storeId: effectiveStoreId,
    storeName: effectiveStore?.name || '',
    regionId: staff.region_id,
    regionCodes: configuredRegions.codes,
    regionIds: configuredRegions.ids,
    storeIds: assignedStoreIds,
    menus: buildMenuTree(await visibleMenus(menus, { roles: roleCodes, accessibleStoreIds: assignedStoreIds }))
  };
}

/**
 * 修改密码
 */
async function changePassword(ctx) {
  const user = ctx.state.user;
  const { oldPassword, newPassword } = ctx.request.body;

  if (typeof oldPassword !== 'string' || typeof newPassword !== 'string' || !oldPassword || !newPassword) {
    ctx.throw(400, '请输入旧密码和新密码');
  }

  if (newPassword.length < 6) {
    ctx.throw(400, '新密码至少 6 位');
  }

  if (oldPassword === newPassword) {
    ctx.throw(400, '新密码不能与旧密码相同');
  }

  const staff = await Staff.findByPk(user.staffId);

  // 验证旧密码
  const isValid = await bcrypt.compare(oldPassword, staff.password_hash);
  if (!isValid) {
    ctx.throw(400, '旧密码错误');
  }

  // 更新密码
  const passwordHash = await bcrypt.hash(newPassword, 10);
  await staff.update({ password_hash: passwordHash });

  ctx.body = { message: '密码修改成功' };
}

/**
 * 构建菜单树
 */
function buildMenuTree(menus) {
  const menuMap = {};
  const rootMenus = [];

  menus.forEach(menu => {
    menuMap[menu.menu_id] = {
      menuId: menu.menu_id,
      menuCode: menu.menu_code,
      name: menu.name,
      path: menu.path,
      icon: menu.icon,
      children: []
    };
  });

  menus.forEach(menu => {
    if (menu.parent_id && menuMap[menu.parent_id]) {
      menuMap[menu.parent_id].children.push(menuMap[menu.menu_id]);
    } else {
      rootMenus.push(menuMap[menu.menu_id]);
    }
  });

  return rootMenus;
}

module.exports = { login, getUserInfo, changePassword };
