import test from 'node:test'
import assert from 'node:assert/strict'
import { uploadBatch } from '../src/utils/attachmentBatch.mjs'

const file = (name, size = 10) => ({ name, size })
const ok = async f => ({ code: 0, data: { fileId: 'cloud://' + f.name } })
test('全选20份逐份上传，保持顺序并报告进度', async () => {
  const files = Array.from({length:20}, (_, i) => file(i + '.pdf', 10 * 1024 * 1024))
  let active = 0, peak = 0
  const steps = []
  const result = await uploadBatch(files, 20, async f => {
    peak = Math.max(peak, ++active)
    const response = await ok(f)
    active--
    return response
  }, (index, count) => steps.push([index, count]))
  assert.equal(peak, 1)
  assert.deepEqual(result.uploaded.map(x => x.name), files.map(x => x.name))
  assert.deepEqual(steps.at(-1), [20,20])
  assert.deepEqual(result.failed, [])
})
test('混合文件中超限、请求失败、缺失地址均提示，其余文件继续', async () => {
  const files = [file('a.jpg'),file('b.pdf',10485761),file('c.xls'),file('d.png'),file('e.xlsx')]
  const calls = []
  const result = await uploadBatch(files, 6, async f => {
    calls.push(f.name)
    if (f.name === 'c.xls') throw Error('网络失败')
    if (f.name === 'd.png') return { data: {} }
    if (f.name === 'e.xlsx') return { data: { url: '/uploads/e.xlsx' } }
    return ok(f)
  }, () => {})
  assert.deepEqual(calls, ['a.jpg','c.xls','d.png','e.xlsx'])
  assert.deepEqual(result.uploaded.map(x => x.url), ['cloud://a.jpg', '/uploads/e.xlsx'])
  assert.deepEqual(result.failed.map(x => x.split('（')[0]), ['b.pdf','c.xls','d.png'])
})
test('超出剩余名额不截断、不发请求', async () => {
  let calls = 0
  await assert.rejects(uploadBatch([file('a'),file('b')],1,()=>calls++,()=>{}), /还可上传 1 份/)
  assert.equal(calls,0)
})
