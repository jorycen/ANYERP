const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../src/models');
const { snapshot, validate } = require('../src/modules/finance/settlementBasis');
const { parsePayableInvoice: parse } = require('../src/modules/finance/payableController');

const old = { status:'approved', invoice_type:'专票13%', purchase_basis_version:null,
  quote_tax_mode:null, agreed_tax_rate:null, distributor_id:'D', supplier_id:'S' };
const current = { ...old, purchase_basis_version:1, quote_tax_mode:'TAX_INCLUDED', agreed_tax_rate:'13.00' };
const receipt = { ...old, invoice_type:'收据' };
const newReceipt = { ...receipt, purchase_basis_version:1, quote_tax_mode:'UNTAXED' };
function sources(...rows) {
  const requests = rows.map((row,i)=>({...row, request_no:'PR'+i, request_id:String(i)}));
  const payables = requests.map(r=>({request_id:r.request_id, payable_id:'P'+r.request_id,
    distributor_id:'D', supplier_id:'S'}));
  return { requests, payables };
}
function preview(...rows) {
  const {requests,payables} = sources(...rows);
  return snapshot(payables, requests, parse);
}

test('新旧收据双向合并按未税比较，税率保持空值', () => {
  const expected = {tax_status:'UNTAXED', purchase_basis:{status:'UNTAXED',document:'收据',rate:null,mode:'UNTAXED'}};
  assert.deepEqual(preview(newReceipt,receipt),expected);
  assert.deepEqual(preview(receipt,newReceipt),expected);
  assert.deepEqual(preview(receipt,receipt),expected);
});

test('旧收据不得覆盖显式报价、异常税率、新版缺失字段或混合票种', () => {
  for (const patch of [{quote_tax_mode:'TAX_INCLUDED'},{agreed_tax_rate:0},{agreed_tax_rate:13},{purchase_basis_version:1}]) {
    assert.throws(()=>preview(newReceipt,{...receipt,...patch}),{status:409,message:/PR1/});
  }
  assert.throws(()=>preview(receipt,current),/税务属性.*PR0.*PR1/);
  assert.throws(()=>preview(receipt,{...receipt,invoice_type:'普票'}),/约定票种/);
});

test('旧收据结算复验只兼容缺失快照或空报价，不改写原快照', async t=>{
  const {requests,payables}=sources(receipt,receipt);
  t.mock.method(M.Payable,'findAll',async()=>payables);
  t.mock.method(M.PurchaseRequest,'findAll',async()=>requests);
  const items=payables.map(({payable_id})=>({payable_id}));
  const bill={settlement_type:'supplier',supplier_id:'S',distributor_id:'D',tax_status:'UNTAXED'};
  const check=()=>validate(bill,null,{items});
  const expected=preview(newReceipt);
  assert.deepEqual(await check(),expected);
  bill.purchase_basis=Object.freeze({...expected.purchase_basis,mode:null});
  assert.deepEqual(await check(),expected);
  bill.purchase_basis={...bill.purchase_basis,rate:0};
  await assert.rejects(check(),/快照/);
  Object.assign(requests[1],newReceipt);
  bill.purchase_basis={...expected.purchase_basis,mode:null};
  await assert.rejects(check(),/快照/);
  Object.assign(bill,await validate(bill,null,{items,rebuild:true}));
  assert.deepEqual(await check(),expected);
  bill.purchase_basis.mode='TAX_INCLUDED';
  await assert.rejects(check(),/快照/);
});

test('新旧专票13%任意顺序合并，不回填采购原单', () => {
  const expected = preview(current);
  assert.equal(expected.purchase_basis.mode,'TAX_INCLUDED');
  assert.equal(expected.purchase_basis.rate,13);
  for (const rows of [[old,old,current],[current,old,old],[old,current,old]]) {
    const {requests,payables}=sources(...rows);
    requests.forEach(Object.freeze);
    assert.deepEqual(snapshot(payables, requests, parse), expected);
  }
});

test('真实冲突保留拦截并返回两张采购单号和差异，缺字段的新单不能套用旧规则', () => {
  for (const [patch,reason] of [
    [{invoice_type:'收据'},'税务属性'],
    [{invoice_type:'专票9%'},'约定税率'],
    [{invoice_type:'专票'},'约定税率'],
    [{quote_tax_mode:'UNTAXED'},'报价口径'],
    [{agreed_tax_rate:9},'报价口径']
  ]) assert.throws(()=>preview(current,{...old,...patch}), {status:409,message:new RegExp(reason+'.*PR0.*PR1')});
  assert.throws(()=>preview(current,{...current,quote_tax_mode:null}),/PR1.*缺失/);
  assert.throws(()=>preview(current,{...old,invoice_type:''}),/PR1.*待补/);
  assert.throws(()=>preview({...old,invoice_type:'普票'},{...old,invoice_type:'收据'}),/约定票种.*PR0.*PR1/);
});

test('旧快照空口径可复验，混合单重建后可付款复验，快照篡改仍拦截', async t => {
  const {requests,payables}=sources(old,old);
  t.mock.method(M.Payable,'findAll',async()=>payables);
  t.mock.method(M.PurchaseRequest,'findAll',async()=>requests);
  const items=payables.map(({payable_id})=>({payable_id}));
  const bill={settlement_type:'supplier',supplier_id:'S',distributor_id:'D',tax_status:'TAX_INCLUDED'};
  const check=()=>validate(bill,null,{items});
  const expected=preview(current);
  assert.deepEqual(await check(),expected);
  bill.purchase_basis={...expected.purchase_basis,mode:null};
  assert.deepEqual(await check(),expected);
  assert.equal(bill.purchase_basis.mode,null);
  bill.purchase_basis.rate=9;
  await assert.rejects(check(),/快照/);
  Object.assign(requests[1],current);
  bill.purchase_basis.rate=13;
  await assert.rejects(check(),/快照/);
  Object.assign(bill,await validate(bill,null,{items,rebuild:true}));
  assert.deepEqual(await check(),expected);
  bill.purchase_basis.mode='UNTAXED';
  await assert.rejects(check(),/快照/);
});
