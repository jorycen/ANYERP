const test = require('node:test');
const assert = require('node:assert/strict');
const basis = require('../src/modules/purchase/purchaseBasis');
const {applyPurchaseApprovalEdits} = require('../src/modules/purchase/approvalEdits');

test('采购只传凭证，单价含税与否均按实付金额且零价不变',()=>{
  for (const [invoiceType,mode,rate] of [['收据','UNTAXED',null],['专票13%','TAX_INCLUDED',13]]) {
    const {header,total} = basis.prepare({supplierId:'S',invoiceType},[{price:'100.10',quantity:2},{price:0,quantity:1}],'D');
    assert.equal(total,200.2);
    assert.equal(header.quote_tax_mode,mode);
    assert.equal(header.agreed_tax_rate,rate);
    assert.deepEqual(basis.storedHeader(header),header);
  }
});
test('无凭证只可存草稿，旧客户端矛盾组合不能提交',()=>{
  assert.equal(basis.normalizeHeader({},true).quote_tax_mode,null);
  for (const input of [{},{invoiceType:'专票13%',quoteTaxMode:'UNTAXED'},
    {invoiceType:'收据',quote_tax_mode:'TAX_INCLUDED'},{invoiceType:'收据',agreedTaxRate:13},
    {invoiceType:'专票13%',agreed_tax_rate:0}]) assert.throws(()=>basis.normalizeHeader(input));
});
test('审批沿用历史记录，换凭证时才联动更新税率和口径',async()=>{
  const row={items:[],purchase_basis_version:1,invoice_type:'专票13%',quote_tax_mode:'UNTAXED',agreed_tax_rate:13,
    update:async patch=>Object.assign(row,patch)};
  const approve=invoiceType=>applyPurchaseApprovalEdits({request:{body:{purchaseEdits:{invoiceType}}},state:{}},
    row,null,{Supplier:{findByPk:async()=>({})}},async()=>{});
  await approve('专票13%');
  assert.equal(row.quote_tax_mode,'UNTAXED');
  await approve('收据');
  assert.equal(row.agreed_tax_rate,null);
  await approve('专票13%');
  assert.equal(row.quote_tax_mode,'TAX_INCLUDED');
  assert.equal(row.agreed_tax_rate,13);
});
test('审批忽略旧端回传的报价和税率，保留历史依据且不跳过原单校验',async()=>{
  const writes=[];
  const row={items:[],purchase_basis_version:1,invoice_type:'专票13%',quote_tax_mode:'UNTAXED',agreed_tax_rate:'13.00',
    update:async patch=>{writes.push(patch);Object.assign(row,patch)}};
  const approve=edit=>applyPurchaseApprovalEdits({request:{body:{purchaseEdits:edit}},state:{},throw:(_,msg)=>{throw Error(msg)}},
    row,null,{Supplier:{findByPk:async()=>({})}},async()=>{});
  await approve({invoiceType:'专票13%',quoteTaxMode:'TAX_INCLUDED',agreedTaxRate:'13.00'});
  await approve({quoteTaxMode:'UNTAXED',agreedTaxRate:0});
  assert.deepEqual(writes,[]);
  await approve({invoiceType:'收据',quoteTaxMode:'TAX_INCLUDED',agreedTaxRate:13});
  assert.deepEqual(writes[0],basis.normalizeHeader({invoiceType:'收据'}));
  await approve({invoiceType:'专票13%',quoteTaxMode:'UNTAXED',agreedTaxRate:null});
  assert.deepEqual(writes[1],basis.normalizeHeader({invoiceType:'专票13%'}));
  row.agreed_tax_rate=0;
  await assert.rejects(approve({agreedTaxRate:13}),/税率/);
  assert.equal(writes.length,2);
});
