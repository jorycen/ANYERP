import test from 'node:test'
import assert from 'node:assert/strict'
import { displayPurchasePayload, purchaseApprovalForm, purchaseApprovalPayload } from '../src/utils/purchaseApproval.js'
test('approval form loads current per-item basis and emits a limited payload without pricing or quantities', () => {
  const form = purchaseApprovalForm({ invoice_type: '收据', payment_method: 'COMPANY_CREDIT', items: [
    { item_id: 7, product_name: 'A', unit_price: 100, quantity: 3, gross_profit_cost_mode: 'COMPANY_PRICE' }
  ] })
  assert.equal(form.items[0].grossProfitCostMode, 'COMPANY_PRICE')
  form.invoiceType = '专票13%'
  form.paymentMethod = 'PERSONAL_ADVANCE'
  const payload = purchaseApprovalPayload(form)
  assert.deepEqual(payload, { invoiceType: '专票13%', paymentMethod: 'PERSONAL_ADVANCE', items: [{ itemId: 7, grossProfitCostMode: 'COMPANY_PRICE' }] })
})

test('铺货审批单只回传当前供应商、单价和原审批选项',()=>{
  assert.deepEqual(displayPurchasePayload(purchaseApprovalForm({})),{})
  const form=purchaseApprovalForm({display_sale:{index:1,orderNo:'O',lines:[{snCode:'A'},{snCode:'B'}]},
    items:[{item_id:3,unit_price:null}],payment_method:'COMPANY_CREDIT'})
  assert.equal(form.displaySale.sn,'B')
  assert.equal(form.displaySale.unitPrice,'')
  Object.assign(form.displaySale,{supplierId:'S',unitPrice:'123.45'})
  form.invoiceType='收据'
  const data=displayPurchasePayload(form)
  assert.deepEqual(data.displayPurchase,{supplierId:'S',unitPrice:'123.45'})
  assert.equal(data.purchaseEdits.invoiceType,'收据')
})

import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

test('采购列表立即弹窗，详情与凭证并行，迟到的旧单不能覆盖新单', async () => {
  const source = readFileSync(new URL('../src/views/Purchase.vue', import.meta.url), 'utf8')
  const calls = []
  const pending = {}
  const screen = {
    ref: value => ({ value }), purchaseApprovalForm,
    currentRequest: {}, purchaseApprovalEdit: {}, approveDialogVisible: {}, approveForm: {},
    ElMessage: { error: assert.fail },
    api: {
      getPurchaseRequestDetail(id, params) {
        calls.push(id, params.view)
        return new Promise(resolve => { pending[id] = resolve })
      },
      async getPurchaseBasisOptions() {
        calls.push('basis')
        return { code:0, data:{ invoiceTypes:[{value:'收据'}] } }
      }
    }
  }
  runInNewContext(source.slice(source.indexOf('const approvalBasis ='), source.indexOf('const handleApproveSubmit =')) + '\nglobalThis.open = handleApprove', screen)
  const first = screen.open({ request_id:'A' })
  assert.equal(screen.approveDialogVisible.value, true)
  assert.equal(screen.purchaseApprovalEdit.value, null)
  assert.deepEqual(calls, ['A','approval','basis'])
  const next = screen.open({ request_id:'B' })
  const response = id => ({ code:0, data:{ request_id:id, items:[{item_id:id}] } })
  pending.B(response('B'))
  await next
  pending.A(response('A'))
  await first
  assert.equal(screen.currentRequest.value.request_id,'B')
  assert.equal(screen.purchaseApprovalEdit.value.items[0].itemId,'B')
})
