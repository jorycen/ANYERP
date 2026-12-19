// Custom menu roles do not replace an existing store identity. Keep all roles for action checks.
const storeRoles = new Set(['clerk','staff','manager','store_manager','store_admin','mall_report_viewer']);

function scopeRoles(roles) {
  if (!roles.some(role => storeRoles.has(role))) return roles;
  return roles.filter(role => !role.startsWith('role_'));
}

module.exports = { scopeRoles };
