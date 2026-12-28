const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../src/models');
const basis = require('../src/modules/finance/settlementBasis');
const { parsePayableInvoice: parse } = require('../src/modules/finance/payableController');

function setup(t,status='revoked') {
  const link = { request_id:'r', supplier_id:'s', distributor_id:'d' };
  const requests = [{ ...link, request_no:'PR1', status, invoice_type:'收据' }];
  const adjustments = [{ ...link, adjustment_id:'a', total_amount_delta:-1640, status:'completed' }];
  const payables = [
    { ...link, payable_id:'p', source_type:'purchase', source_id:'r', total_amount:1640 },
    { ...link, payable_id:'n', source_type:'purchase_adjustment', source_id:'a', total_amount:-1640 }
  ];
  const items = payables.map(p=>({payable_id:p.payable_id,amount:p.total_amount}));
  t.mock.method(M.PurchaseAdjustment,'findAll',async()=>adjustments);
  t.mock.method(M.PurchaseRequest,'findAll',async()=>requests);
  t.mock.method(M.Payable,'findAll',async()=>payables);
  const check = () => basis.verifiedSnapshot(payables,requests,items,parse);
  return {requests,adjustments,payables,items,check};
}
for (const status of ['revoked','replaced']) {
  test(status+' 原应付与对应调整冲平，后续复核重新验证调整状态',async t=>{
    const {check,items,adjustments}=setup(t,status);
    const terms=await check();
    assert.equal(terms.tax_status,'UNTAXED');
    const settlement={...terms,settlement_type:'supplier',supplier_id:'s',distributor_id:'d'};
    assert.deepEqual(await basis.validate(settlement,null,{items}),terms);
    adjustments[0].status='cancelled';
    await assert.rejects(basis.validate(settlement,null,{items}),/已完成负向调整/);
  });
}
test('七笔混合结算按原单冲平两组，保留同金额正常采购，禁止组间差额互抵',async t=>{
  const {check,requests,adjustments,payables,items}=setup(t);
  requests.length=adjustments.length=payables.length=items.length=0;
  for (const [id,amount,closed] of [['a',4330,true],['b',4400,true],['c',4330,false],['d',9280,false],['e',19230,false]]) {
    const link={request_id:id,supplier_id:'s',distributor_id:'d'};
    requests.push({...link,request_no:id,status:closed?'revoked':'approved',invoice_type:'收据'});
    payables.push({...link,payable_id:id,source_type:'purchase',source_id:id,total_amount:amount});
    items.push({payable_id:id,amount});
    if (closed) {
      const credit='adj'+id;
      adjustments.push({...link,adjustment_id:credit,status:'completed',total_amount_delta:-amount});
      payables.push({...link,payable_id:credit,source_type:'purchase_adjustment',source_id:credit,total_amount:-amount});
      items.push({payable_id:credit,amount:-amount});
    }
  }
  assert.equal(items.reduce((sum,i)=>sum+i.amount,0),32840);
  const terms=await check();
  await basis.validate({...terms,settlement_type:'supplier',supplier_id:'s',distributor_id:'d'},null,{items});
  items[0].amount-=1;
  items[3].amount+=1;
  await assert.rejects(check(),/等额冲平/);
});
test('已自动抵扣部分只能冲平剩余金额',async t=>{
  const {check,items,payables}=setup(t,'replaced');
  payables.forEach(p=>p.offset_amount=100);
  await assert.rejects(check(),/负向调整/);
  items[0].amount=1540;
  items[1].amount=-1540;
  await check();
});
test('不允许单独支付、差一分、跨单、跨供应商或跨主体',async t=>{
  const {check,items,payables,adjustments}=setup(t);
  items[0].amount=1639.99;
  await assert.rejects(check(),/等额冲平/);
  items[0].amount=1640;
  for (const key of ['request_id','supplier_id','distributor_id']) {
    const old=adjustments[0][key];
    adjustments[0][key]='other';
    await assert.rejects(check(),/负向调整/);
    adjustments[0][key]=old;
  }
  payables.pop();
  items.pop();
  await assert.rejects(check(),/等额冲平/);
});
test('多笔调整按同一采购单合计，仍查票种和原单状态',async t=>{
  const {check,items,payables,adjustments,requests}=setup(t);
  payables[1].total_amount=items[1].amount=adjustments[0].total_amount_delta=-640;
  payables.push({...payables[1],payable_id:'n2',source_id:'b',total_amount:-1000});
  adjustments.push({...adjustments[0],adjustment_id:'b',total_amount_delta:-1000});
  items.push({payable_id:'n2',amount:-1000});
  await check();
  requests[0].invoice_type=null;
  await assert.rejects(check(),/票种/);
  requests[0].status='draft';
  await assert.rejects(check(),/未生效/);
});
