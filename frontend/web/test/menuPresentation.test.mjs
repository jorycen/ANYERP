import test from 'node:test'
import assert from 'node:assert/strict'
import { presentMenus } from '../src/utils/menuPresentation.mjs'

const finance = (...items) => ({ menuCode: 'finance', children: items.map(key =>
  ({ menuCode: 'finance_' + key, path: '/finance/' + key, name: key })) })

test('财务菜单去重排序，不修改授权数据或其他菜单', () => {
  const menus = [finance('prepaid','payment','expense','reimbursement','daily','freight','payable','account','settlement','other')]
  const before = structuredClone(menus)
  const children = presentMenus(menus, ['finance'])[0].children
  assert.deepEqual(children.map(m => m.name), ['daily','费用与报销','payable','settlement','payment','freight','account','other'])
  assert.equal(children[1].target, '/finance/expense')
  assert.deepEqual(menus, before)
})
test('仅有报销或预付账户入口时保留原目标，不增设运费入口', () => {
  const [personal, prepaid] = presentMenus([finance('reimbursement','prepaid')], ['boss'])[0].children
  assert.equal(personal.target, '/finance/expense?view=reimbursement-query')
  assert.equal(prepaid.path, '/finance/prepaid')
  assert.equal(prepaid.name, '快递预付账户')
  assert.deepEqual(presentMenus([finance('account')], ['finance'])[0].children, finance('account').children)
})
test('默认标签只决定导航目标，不增加授权', () => {
  const menus = [finance('expense','reimbursement')]
  for (const role of ['boss','finance','admin','staff']) {
    const item = presentMenus(menus, [role])[0].children[0]
    assert.equal(item.target, role === 'staff' ? '/finance/expense?view=reimbursement-query' : '/finance/expense')
  }
})
test('只对已有一级菜单排序，保留未知模块，系统设置在末尾', () => {
  const menus = ['system','products','finance','purchase','other','home','sales','inventory'].map(menuCode => ({menuCode}))
  assert.deepEqual(presentMenus(menus, []).map(m=>m.menuCode),
    ['home','sales','inventory','purchase','products','finance','other','system'])
})
