import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const helper = readFileSync(new URL('../src/utils/couponPlanId.js', import.meta.url), 'utf8').replace('export function', 'function')
const component = readFileSync(new URL('../src/components/CouponPlansEditor.vue', import.meta.url), 'utf8')
const script = component.match(/<script setup>([\s\S]*?)<\/script>/)[1].replace(/^import .*$/gm, '')

for (const [name, crypto] of [
  ['randomUUID available', { randomUUID: () => '12345678-1234-4234-8234-123456789abc' }],
  ['randomUUID unavailable', { getRandomValues: bytes => { for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256); return bytes } }],
  ['crypto unavailable', undefined]
]) {
  test(`adding coupon plans preserves existing data with ${name}`, () => {
    const existing = { id: 'existing', name: '原方案', rule: { faceAmount: 100 } }
    let plans = [existing]
    const context = vm.createContext({ crypto, defineProps: () => ({ get modelValue() { return plans } }),
      defineEmits: () => (event, value) => { assert.equal(event, 'update:modelValue'); plans = value } })
    vm.runInContext(`${helper}\n${script}\nadd();`, context)
    assert.equal(plans.length, 2)
    assert.equal(plans[0], existing)
    assert.match(plans[1].id, /^[a-f0-9]{32}$/)
    assert.equal(plans[1].rule.faceAmount, 0)
    assert.equal(plans[1].rule.mallRate, null)
    if (!crypto?.randomUUID) {
      vm.runInContext('add()', context)
      assert.notEqual(plans[1].id, plans[2].id)
    }
  })
}
