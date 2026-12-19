export function getUserInfo() {
  try {
    return JSON.parse(localStorage.getItem('userInfo') || '{}')
  } catch {
    return {}
  }
}

export function getRoleCode() {
  return String(getUserInfo().roleCode || '').trim().toLowerCase()
}

export function getRoleCodes() {
  const user = getUserInfo()
  const rawRoles = Array.isArray(user.roles) && user.roles.length > 0
    ? user.roles
    : String(user.roleCode || '').split(',')
  return rawRoles
    .map(role => String(role || '').trim().toLowerCase())
    .filter(Boolean)
}

export function isSalesQueryOnly(user = getUserInfo()) {
  const roles = Array.isArray(user.roles) && user.roles.length ? user.roles : String(user.roleCode || '').split(',')
  return roles.some(role => String(role).trim().toLowerCase() === 'mall_report_viewer')
}

export function getStoreId() {
  return isStoreUser() ? (getUserInfo().storeId || '') : ''
}

export function getStoreName() {
  return getStoreId() ? (getUserInfo().storeName || '') : ''
}

export function isStoreUser() {
  const user = getUserInfo()
  if (user.scopeType) return user.scopeType === 'store'
  const roles = getRoleCodes().filter(role => !role.startsWith('role_'))
  return roles.length > 0 && roles.every(role => ['clerk', 'staff', 'manager', 'store_manager', 'store_admin'].includes(role))
}

export function isDistributorAccount() {
  return !isSalesQueryOnly() && getRoleCodes().length > 0 && !isStoreUser()
}

export function hasRole(roles) {
  const currentRoles = getRoleCodes()
  return currentRoles.includes('boss') || currentRoles.includes('admin') || currentRoles.some(role => roles.includes(role))
}
