import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

const read = path => readFileSync(new URL('../src/' + path, import.meta.url), 'utf8')
test('商场销量菜单、路由及只读账号页面一致', () => {
  const router = read('router/index.js')
  const layout = read('views/Layout.vue')
  assert.match(router, /'sales\/mall-query'.*MallSalesQuery.vue.*requireMenu: true/)
  assert.ok(router.split('const queryMirrorPaths')[1].split('router.beforeEach')[0].includes("'/sales/mall-query'"))
  assert.match(layout, /sales_mall_query.*\/sales\/mall-query/)
  assert.match(layout, /WorkspaceTabs.*:query-only="queryOnly"/)
  assert.match(read('components/WorkspaceTabs.vue'), /!queryOnly \|\| \['\/sales\/order', '\/sales\/mall-query'\]\.includes\(tab.path\)/)
  assert.match(read('components/WorkspacePane.vue'), /router-view :route="location"/)
})

test('查询限定已上报，翻页保留已提交的日期和单号，重置清除条件', async () => {
  const source = read('views/MallSalesQuery.vue').split('<script setup>')[1].split('</script>')[0]
  const calls = []
  const api = { async getSalesList(params) {
    calls.push(params)
    return { code: 0, data: { list: [], pagination: { total: 42 } } }
  } }
  const page = runInNewContext(source.replace(/^import .*$/gm, '') +
    '\n;({search, reset, load, dates, orderNo, total, time})',
    { api, ref: value => ({ value }), onMounted() {} })
  page.dates.value = ['2026-12-26', '2026-12-27']
  page.orderNo.value = 'ORD1'
  await page.search()
  page.orderNo.value = 'ORD2'
  await page.load(2)
  assert.equal(page.total.value, 42)
  assert.equal(calls[1].orderNo, 'ORD1')
  assert.equal(calls[1].reportStartDate, '2026-12-26')
  assert.equal(calls[1].reportEndDate, '2026-12-27')
  assert.equal(calls[1].page, 2)
  await page.reset()
  assert.equal(calls[2].orderNo, '')
  assert.equal(calls[2].reportStartDate, undefined)
  assert.ok(calls.every(call => call.onlyReportedToMall === 1))
  assert.equal(page.time('2026-12-26T16:00:00Z'), '2026-12-27 00:00:00')
})
