import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

test('SN 跨店和单店查询与导出同参，切换清除旧库位，迟到请求不覆盖新门店', async () => {
  const source = readFileSync(new URL('../src/views/Inventory.vue', import.meta.url),'utf8')
  function block(from, to) {
    const start = source.indexOf(from), end = source.indexOf(to,start)
    assert.ok(start >= 0 && end > start)
    return source.slice(start,end)
  }
  const pending = {}, calls = []
  const page = {
    ref: value => ({value}), reactive: value => value,
    snInventoryLocations:{}, snInventoryData:{}, snInventoryTotal:{}, snInventoryLoading:{}, snInventoryExporting:{},
    ElMessage:{success(){},error:assert.fail},
    api:{
      getLocationsByStore: id => new Promise(resolve => { pending[id] = resolve }),
      async getSnInventoryList(params) {
        calls.push(params)
        return { code:0, data:{list:[],pagination:{total:0}} }
      },
      async exportSnInventoryList(params) { calls.push(params) }
    }
  }
  runInNewContext([
    block('const snInventoryQuery = reactive(', 'const snSpecialPriceVisible'),
    block('const snInventoryLocationsLoading =', 'const canStartSnPurchase'),
    block('const snInventoryParams =', 'const batchCostModeText'),
    block('const querySnInventory =', 'const policyDate ='),
    'Object.assign(globalThis,{snInventoryQuery,querySnInventory,onSnInventoryStoreChange,handleExportSnInventory,resetSnInventoryQuery})'
  ].join('\n'),page)
  const q = page.snInventoryQuery
  Object.assign(q,{page:4,locationType:'demo_qty',bonusOnly:'0',specialOnly:'1'})
  page.querySnInventory()
  await page.handleExportSnInventory()
  assert.deepEqual(calls[0],calls[1])
  assert.equal(calls[0].page,1)
  assert.equal(calls[0].locationType,'demo_qty')
  assert.equal(calls[0].bonusOnly,'0')
  q.storeId='A'
  await page.onSnInventoryStoreChange()
  assert.equal(q.locationType,'')
  q.locationId='old'
  q.storeId='B'
  await page.onSnInventoryStoreChange()
  assert.equal(q.locationId,'')
  pending.B({data:[{location_id:'new'}]})
  pending.A({data:[{location_id:'old'}]})
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(page.snInventoryLocations.value[0].location_id,'new')
  q.locationId='new'
  page.querySnInventory()
  await page.handleExportSnInventory()
  assert.deepEqual(calls.at(-1),calls.at(-2))
  assert.equal(calls.at(-1).locationId,'new')
  assert.equal(calls.at(-1).locationType,'')
  await page.resetSnInventoryQuery()
  for(const key of ['storeId','locationId','locationType','bonusOnly','specialOnly']) assert.equal(q[key],'')
})
