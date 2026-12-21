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
