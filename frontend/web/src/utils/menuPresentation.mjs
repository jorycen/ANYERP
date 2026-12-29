// Presentation only. Keep the server menu tree intact for permission checks.
const sections = [
  'home', 'sales', 'inventory', 'purchase', 'products', 'approval', 'finance',
  'reports', 'customer_ops', 'anyshop', 'fixed_assets', 'stores', 'system'
]
const financePaths = [
  'daily', 'expense', 'reimbursement', 'payable', 'settlement', 'payment',
  'freight', 'prepaid', 'account', 'purchase-invoice', 'subsidy-receivable',
  'rebate-settlement', 'rebate', 'resource-rights', 'product-settlement', 'profit-statement'
].map(name => '/finance/' + name)

function rank(list, key) {
  const index = list.indexOf(key)
  return index < 0 ? list.length : index
}

function financeChildren(children, roles) {
  const paths = new Set(children.map(item => item.path))
  const management = roles.some(role => ['finance', 'admin', 'boss'].includes(role))
  return children.flatMap(item => {
    if (item.path === '/finance/reimbursement' && paths.has('/finance/expense')) return []
    if (item.path === '/finance/expense' || item.path === '/finance/reimbursement') {
      const personal = item.path === '/finance/reimbursement' || !management
      return [{ ...item, name: '费用与报销', path: '/finance/expense',
        target: personal ? '/finance/expense?view=reimbursement-query' : '/finance/expense' }]
    }
    if (item.path === '/finance/prepaid') {
      return paths.has('/finance/freight') ? [] : [{ ...item, name: '快递预付账户' }]
    }
    return [item]
  }).sort((a, b) => rank(financePaths, a.path) - rank(financePaths, b.path))
}

export function presentMenus(menus, roles) {
  const sectionRank = item => {
    if (item.menuCode === 'system') return sections.length + 1
    return rank(sections, item.path === '/fixed-assets' ? 'fixed_assets' : item.menuCode)
  }
  return menus.map(item => item.menuCode === 'finance' && item.children?.length
    ? { ...item, children: financeChildren(item.children, roles) } : item
  ).sort((a, b) => sectionRank(a) - sectionRank(b))
}
