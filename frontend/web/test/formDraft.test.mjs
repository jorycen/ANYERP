import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
const source = readFileSync(new URL('../src/utils/formDraft.js', import.meta.url), 'utf8')
const factory = Function('api', 'ElMessage', 'ElMessageBox',
  source.slice(source.indexOf('export function'), source.indexOf('export async function')).replace('export function', 'return function'))

test('incomplete, failed validation and corrected save follow separate paths', async () => {
  let data = { revision: '', content: '' }
  const draft = factory({
    readFormDraft: async () => ({ code: 0, data }),
    writeFormDraft: async (_, id, payload) => {
      assert.equal(id, 'new')
      assert.equal(payload.revision, data.revision)
      data = { revision: payload.content ? 'v' : '', content: payload.content }
      return { code: 0, data }
    }
  }, { success() {}, warning() {} }, { confirm: async () => {} })('purchase')
  const input = { price: '', remark: ' 未完成 ', zero: 0 }
  await draft.save('', input, true, () => assert.fail())
  assert.equal(await draft.pending(''), true)
  let restored
  await draft.restore('', value => { restored = value })
  assert.deepEqual(restored, input)
  const fail = status => () => Promise.reject({ response: { status } })
  assert.ok((await draft.save('', input, false, fail(400))).privateDraft)
  for (const status of [401, 403, 404, 409, 500]) await assert.rejects(draft.save('', input, false, fail(status)))
  await draft.save('', input, false, async () => ({ code: 0 }))
  assert.equal(await draft.pending(''), false)
})
