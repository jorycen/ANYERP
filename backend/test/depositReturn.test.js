const test=require('node:test');
const assert=require('node:assert/strict');
const {plan}=require('../src/modules/sales/returnCost');
const {restore}=require('../src/modules/sales/depositReturn');
const policy=p=>({order_id:'o',return_no:'r',refund_amount:p.cashAmount,return_type:'partial',
  resource_return_actions:{refundPolicy:{version:'RETURN_REFUND_V2',costPlan:p}}});
function quote(requested,opts={}) {
  return plan({mode:'goods',original:449900,deposit:200000,receipt:649900,prior:[],requested,
    pricing:[],ratio:1,priorRatio:0,orderGross:6499,rows:[{sourceItem:{item_id:'i',sale_price:6499,
      original_inventory_cost:4000},quantity:1}],...opts});
}
test('按来源分开直接退款和恢复定金，折损先扣直接款',()=>{
  for (const [amount,cash,deposit] of [[6499,4499,2000],[5000,3000,2000],[1800,0,1800],[0,0,0]]) {
    const p=quote(amount);
    assert.deepEqual([p.cashAmount,p.depositRestoreAmount,p.lines[0].cashRefund,p.amount],[cash,deposit,cash,amount]);
  }
  assert.throws(()=>quote(6499.01),/超过/);
});
test('分次退货不能再退前次折损，优先直接款',()=>{
  const first=quote(2000,{receipt:300000,ratio:3000/6499});
  const last=quote(undefined,{prior:[policy(first)],receipt:349900,ratio:3499/6499,priorRatio:3000/6499});
  assert.deepEqual([first.cashAmount,first.depositRestoreAmount,last.cashAmount,last.depositRestoreAmount],[2000,0,1499,2000]);
  assert.throws(()=>quote(1,{mode:'refund_only',original:0}),/定金/);
  assert.throws(()=>quote(4500,{mode:'refund_only'}),/超过/);
});
test('定金折价部分恢复保留剩余抵扣，重复入库拒绝',async()=>{
  const p=quote(6000,{original:0,deposit:649900});
  const update=async function(v){Object.assign(this,v)};
  const rows=[{amount:6499,status:'redeemed',deposit_id:'d',update}];
  const d={status:'redeemed',redeemed_amount:6499,update};
  const run=()=>restore({order_id:'o'},policy(p),{LOCK:{UPDATE:true}},
    {DepositOrder:{findByPk:async()=>d},DepositRedemption:{findAll:async()=>rows.filter(r=>r.status==='redeemed'),create:async r=>rows.push(r)}});
  await run();
  assert.deepEqual([d.status,d.redeemed_amount,rows[0].status,rows[1].amount],['available',499,'voided',499]);
  await assert.rejects(run,/定金/);
});

test('原单全定金不生成付款或差额；混合支付仅直接款计手续费',async t=>{
  const M=require('../src/models'),service=require('../src/modules/sales/refundPolicy');
  const payments=[];
  t.mock.method(M.OrderPayment,'findAll',async()=>payments);
  t.mock.method(M.OrderGrossProfit,'findOne',async()=>({payment_fee_details:[{paymentId:'p',taxRate:1}]}));
  const args={order:{actual_payment:0,deposit_deduction_total:6499},method:'specified',ratio:1,
    dynamic:{mode:'goods',orderGross:6499,prior:[],rows:[{quantity:1,sourceItem:{item_id:'i',sale_price:6499,original_inventory_cost:4999}}]}};
  const p=await service.quote(args);
  assert.deepEqual([p.customerRefundAmount,p.depositRestoreAmount,p.method,p.profitDifference],[0,6499,'',0]);
  await assert.rejects(service.quote({...args,dynamic:null}),/更新客户端/);
  payments.push({payment_id:'p',payment_method:'微信',amount:4499});
  const mixed=await service.quote({...args,order:{actual_payment:4499,deposit_deduction_total:2000},requestedAmount:5000});
  assert.deepEqual([mixed.customerRefundAmount,mixed.depositRestoreAmount,mixed.feeAmount],[3000,2000,30]);
});
