export function menuPaths(menus = []) {
  return menus.flatMap(menu => [menu.path, ...menuPaths(menu.children || [])]).filter(Boolean)
}

export function missingMenuPaths(routes, menus) {
  const registered = new Set(menuPaths(menus))
  return routes.filter(r => r.path && !r.redirect && !r.path.includes(':') && !r.meta?.hidden)
    .map(r => '/' + r.path.replace(/^\//, ''))
    .filter(path => path !== '/' && !registered.has(path))
}
