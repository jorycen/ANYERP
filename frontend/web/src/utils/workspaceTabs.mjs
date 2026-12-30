export const tabLinksKey = Symbol('workspace-links')
export const tabHostKey = Symbol('workspace-host')

export function closeTargets(tabs, path, action) {
  const index = tabs.findIndex(tab => tab.path === path)
  if (index < 0) return []
  return tabs.filter((tab, i) => tab.path !== '/' && (
    action === 'all' || (action === 'one' && i === index) ||
    (action === 'others' && i !== index) || (action === 'left' && i < index) ||
    (action === 'right' && i > index)
  ))
}

export function neighbor(tabs, active, closing) {
  const index = tabs.findIndex(t => t.path === active)
  const available = t => !closing.includes(t)
  return tabs.slice(index).find(available) || tabs.slice(0, index).reverse().find(available)
}

export function savedPaths(raw, allowed) {
  try {
    const paths = JSON.parse(raw)
    if (Array.isArray(paths)) return [...new Set(paths.filter(path => path !== '/' && allowed.has(path)))]
  } catch { /* A damaged session should not block navigation. */ }
  return []
}

export function menuEntries(menus) {
  return menus.flatMap(menu => menu.children?.length ? menuEntries(menu.children) : [menu])
}
