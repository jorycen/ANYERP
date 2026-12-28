const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../src/models');
const { previewInvoice } = require('../src/modules/finance/invoiceController');
const { face } = require('../src/modules/finance/invoiceProof');
const { snapshot } = require('../src/modules/finance/settlementBasis');
const { parsePayableInvoice } = require('../src/modules/finance/payableController');

function setup(t, trace = () => []) {
  const { purchase_basis } = snapshot([{request_id:'r'}], [{
    request_id:'r', invoice_type:'专票13%', agreed_tax_rate:'13.00',
    quote_tax_mode:'TAX_INCLUDED', purchase_basis_version:1
  }], parsePayableInvoice);
  const settlements = ['a','b'].map(settlement_id => ({settlement_id, distributor_id:'D', purchase_basis:{...purchase_basis}}));
  t.mock.method(M.Distributor, 'findAll', async () => [{distributor_id:'D'}]);
  t.mock.method(M.sequelize, 'query', async (sql,options) => sql.includes('FROM T_SETTLEMENT_ITEM') ? trace(sql, options) : ['a','b','c'].map(id => ({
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

function historical(t) {
  const { DatabaseSync } = require('node:sqlite');
  const { injectReplacements } = require('sequelize/lib/utils/sql');
  const db = new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec(`
    CREATE TABLE T_SETTLEMENT(SETTLEMENT_ID, DISTRIBUTOR_ID, SUPPLIER_ID);
    CREATE TABLE T_SETTLEMENT_ITEM(SETTLEMENT_ID, PAYABLE_ID);
    CREATE TABLE T_PAYABLE(PAYABLE_ID, DISTRIBUTOR_ID, SUPPLIER_ID, REQUEST_ID, STATUS);
    CREATE TABLE T_PURCHASE_REQUEST(REQUEST_ID, DISTRIBUTOR_ID, SUPPLIER_ID, STATUS, INVOICE_TYPE,
      AGREED_TAX_RATE, QUOTE_TAX_MODE, PURCHASE_BASIS_VERSION);
    INSERT INTO T_SETTLEMENT VALUES ('a','D','S'),('b','D','S');
    INSERT INTO T_SETTLEMENT_ITEM VALUES ('a','p1'),('a','p2'),('b','p3');
    INSERT INTO T_PAYABLE VALUES ('p1','D','S','r1','paid'),('p2','D','S','r2','paid'),('p3','D','S','r3','paid');
    INSERT INTO T_PURCHASE_REQUEST VALUES ('r1','D','S','approved','专票13%',NULL,NULL,NULL),
      ('r2','D','S','approved','专票13%',NULL,NULL,NULL),('r3','D','S','approved','专票13%',NULL,NULL,NULL);
  `);
  const calls=[];
  const {settlements,preview}=setup(t,(sql,{replacements})=>{
    calls.push(replacements.ids);
    return db.prepare(injectReplacements(sql,M.sequelize.dialect,replacements)).all();
  });
  return { db,calls,settlements,preview:async()=> (await preview()).registration };
}

test('完整快照不查旧单，混合登记及多张旧单仅批量追溯缺项，预填不回写', async t=>{
  const {calls,settlements,preview,db}=historical(t);
  await preview();
  assert.equal(calls.length,0);
  settlements[0].purchase_basis=null;
  assert.equal((await preview()).taxAmount,13);
  assert.deepEqual(calls,[['a']]);
  settlements[1].purchase_basis.rate=null;
  const data=await preview();
  assert.deepEqual(calls[1],['a','b']);
  assert.equal(data.invoiceType,'专票');
  assert.equal(data.taxRate,0.13);
  assert.equal(data.taxAmount,13);
  assert.equal(settlements[0].purchase_basis,null);
  assert.equal(settlements[1].purchase_basis.rate,null);
  db.exec("UPDATE T_PURCHASE_REQUEST SET INVOICE_TYPE='专票9%'");
  assert.equal((await preview()).taxRate,0.09);
  db.exec("UPDATE T_PURCHASE_REQUEST SET INVOICE_TYPE='专票', AGREED_TAX_RATE=0");
  assert.equal((await preview()).taxAmount,0);
});

test('旧单断链、越权、作废、凭证缺失或税率冲突时不猜填', async t=>{
  const {db,settlements,preview}=historical(t);
  settlements[0].purchase_basis=null;
  for (const change of [
    "DELETE FROM T_PAYABLE WHERE PAYABLE_ID='p1'",
    "UPDATE T_PAYABLE SET STATUS='voided'",
    "UPDATE T_PURCHASE_REQUEST SET STATUS='rejected'",
    "UPDATE T_PURCHASE_REQUEST SET DISTRIBUTOR_ID='other'",
    "UPDATE T_PAYABLE SET SUPPLIER_ID='other'",
    "UPDATE T_PURCHASE_REQUEST SET INVOICE_TYPE='专票'",
    "UPDATE T_PURCHASE_REQUEST SET INVOICE_TYPE='收据'",
    "UPDATE T_PURCHASE_REQUEST SET INVOICE_TYPE='专票9%' WHERE REQUEST_ID='r1'",
    "UPDATE T_PURCHASE_REQUEST SET AGREED_TAX_RATE=9"
  ]) {
    db.exec('BEGIN;'+change);
    const data=await preview();
    assert.equal(data.taxRate,null,change);
    assert.equal(data.taxAmount,undefined,change);
    assert.equal(data.totalAmount,113);
    db.exec('ROLLBACK');
  }
});
