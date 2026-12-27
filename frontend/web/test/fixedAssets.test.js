import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { ref, computed } from 'vue'
import { parse, compileScript } from '@vue/compiler-sfc'

const read = name => readFileSync(new URL('../src/' + name, import.meta.url), 'utf8')
const source = read('views/FixedAssets.vue')
function page(api) {
  return runInNewContext(parse(source).descriptor.scriptSetup.content.replace(/^import .*$/gm, '') +
    '\n;({init, search, load, open, save, chooseStore, download, filters, form, result, busy, details, events, error})',
    { ref, computed, api, onMounted() {}, ElMessage: { success() {}, error(msg) { throw Error(msg) } } })
}
const ok = data => ({ code: 0, data })
test('独立菜单使用权限守卫，页面能编译', () => {
  assert.match(read('router/index.js'), /path: 'fixed-assets'.*requireMenu: true/)
  assert.ok(compileScript(parse(source).descriptor, { id: 'fixed-assets', inlineTemplate: true }).content)
})
test('导出沿用已提交筛选条件，切页不采用未提交条件', async () => {
  const calls = []
  const p = page({ assetOptions: () => ok({ finance: true }), assetList: params => {
    calls.push(params)
    return ok({ list: [{ name: '电脑' }], total: 42, amount: '888.00' })
  }, assetWorkbook: (mode, params) => calls.push(params) })
  p.filters.value.kind = '低值易耗品'
  p.filters.value.storeId = 'a'
  await p.init()
  p.filters.value.storeId = 'b'
  await p.load(2)
  await p.download('export')
  assert.equal(calls[1].page, 2)
  assert.equal(calls[2].kind, '低值易耗品')
  assert.equal(calls[2].storeId, 'a')
  assert.equal(calls[2].page, undefined)
  assert.equal(p.result.value.amount, '888.00')
})
test('调拨清除原保管人和原位置，提交资产版本并阻止重复提交', async () => {
  const calls = []
  const p = page({ assetChange: (code, body) => { calls.push({ code, body }); return ok({}) },
    assetList: () => ok({ list: [] }) })
  p.open('调拨', { code: 'ZC1', revision: 2, keeperId: '11', place: '仓库' })
  p.form.value.storeId = 'b'
  p.chooseStore('b')
  await Promise.all([p.save(), p.save()])
  assert.equal(calls.length, 1)
  assert.equal(calls[0].body.revision, 2)
  assert.equal(calls[0].body.siteId, 'b')
  assert.equal(calls[0].body.keeperId, '')
  assert.equal(calls[0].body.place, '')
})
test('较慢的旧查询不能覆盖新查询', async () => {
  let resolve
  const old = new Promise(done => { resolve = done })
  const p = page({ assetList: params => params.keyword ? ok({ list: [{ code: 'new' }] }) : old })
  const first = p.search()
  p.filters.value.keyword = 'new'
  await p.search()
  resolve(ok({ list: [{ code: 'old' }] }))
  await first
  assert.equal(p.result.value.list[0].code, 'new')
})
