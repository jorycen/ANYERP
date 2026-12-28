const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../src/models');
const { previewInvoice } = require('../src/modules/finance/invoiceController');
const { face } = require('../src/modules/finance/invoiceProof');
const { snapshot } = require('../src/modules/finance/settlementBasis');
const { parsePayableInvoice } = require('../src/modules/finance/payableController');

function setup(t) {
  const { purchase_basis } = snapshot([{request_id:'r'}], [{
    request_id:'r', invoice_type:'专票13%', agreed_tax_rate:'13.00',
    quote_tax_mode:'TAX_INCLUDED', purchase_basis_version:1
  }], parsePayableInvoice);
  const settlements = ['a','b'].map(settlement_id => ({settlement_id, purchase_basis:{...purchase_basis}}));
  t.mock.method(M.Distributor, 'findAll', async () => [{distributor_id:'D'}]);
  t.mock.method(M.sequelize, 'query', async () => ['a','b','c'].map(id => ({
    payment_id:id, settlement_id:id, distributor_id:id==='c'?'other':'D',
    payment_time:'2026-10-01', paid_amount:60, invoiced_amount:3.5
  })));
  t.mock.method(M.Settlement, 'findAll', async () => settlements);
  async function preview(paymentIds=['a','b'], registrationDefaults=true) {
    const ctx = { request:{body:{paymentIds,registrationDefaults}},
      state:{user:{roles:['finance'],accessibleDistributorIds:['D']}},
      throw(status,message){throw Object.assign(new Error(message),{status})} };
    await previewInvoice(ctx);
    return ctx.body.data;
  }
  return { settlements, preview };
}

test('采购凭证按百分数转小数，合并剩余分摊，按实际票面校验尾差', async t => {
  const {preview} = setup(t);
  const {registration:r} = await preview();
  assert.equal(r.invoiceType,'专票');
  assert.equal(r.taxRate,0.13);
  assert.equal(r.taxAmount,13);
  assert.equal(r.amountWithoutTax,100);
  assert.deepEqual(r.allocations.map(a=>a.amount),[56.5,56.5]);
  const input = {...r,invoiceDate:'2025-01-01',actualTax:12.99};
  assert.equal(face(input).taxAmount,12.99);
  assert.throws(()=>face({...input,actualTax:12.98}),/不符/);
});

test('税率冲突、缺失、真零和缺少凭证分别处理', async t => {
  const {settlements,preview} = setup(t);
  for (const rate of [9,null,'']) {
    settlements[0].purchase_basis.rate=rate;
    const {registration:r}=await preview();
    assert.equal(r.invoiceType,'专票');
    assert.equal(r.taxRate,null);
    assert.equal(r.taxAmount,undefined);
  }
  settlements.forEach(s=>s.purchase_basis.rate=0);
  assert.equal((await preview()).registration.taxAmount,0);
  settlements[0].purchase_basis.document='普通发票';
  assert.equal((await preview()).registration.invoiceType,'');
  settlements[0].purchase_basis=null;
  assert.equal((await preview()).registration.invoiceType,'');
});

test('旧统计请求和越权请求均不读取采购凭证', async t => {
  const {preview}=setup(t);
  assert.deepEqual(await preview(['a','b'],false),{selectedCount:2,selectedRemainingAmount:113});
  await assert.rejects(preview(['c']),{status:400});
  assert.equal(M.Settlement.findAll.mock.callCount(),0);
});
