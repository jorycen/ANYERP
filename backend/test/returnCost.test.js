const {plan,mode}=require('../src/modules/sales/returnCost');
const test=require('node:test');
const assert=require('node:assert/strict');
const row=(item_id,price,cost,quantity=1)=>({sourceItem:{item_id, sale_price:price,original_inventory_cost:cost},quantity});
const input={mode:'goods',orderGross:6000,rows:[row(1,6000,5000)],pricing:[],original:600000,receipt:600000,prior:[],ratio:1,priorRatio:0};
test('客户保留五百，销售六千的机器再次销售五千二时只赚七百',()=>{
  const p=plan({...input,requested:5500});
  assert.equal(p.retained,500);
  assert.equal(p.lines[0].inboundCost,4500);
  assert.equal(5200-p.lines[0].inboundCost,700);
  assert.equal(plan(input).amount,5000);
});
test('多商品退款按成本占比分配，数量拆分保留每一分',()=>{
  const p=plan({...input,rows:[row(1,6000,5000),row(2,500,300)],original:650000,receipt:650000,requested:6500});
  assert.deepEqual(p.lines.map(l=>l.refund),[6132.08,367.92]);
  assert.deepEqual(p.lines.map(l=>l.inboundCost),[5000,300]);
  const q=plan({...input,rows:[row(1,2000,1500,3)],requested:'5999.99'});
  assert.deepEqual(q.lines[0].batches,[{quantity:1,unitCost:1499.99},{quantity:2,unitCost:1500}]);
});
test('先仅退款再退货时不重复扣减，超额、负成本、空商品错配均拦截',()=>{
  const prior=[{return_type:'refund_only',refund_amount:200}];
  assert.equal(plan({...input,prior,requested:5300}).lines[0].inboundCost,4500);
  assert.throws(()=>plan({...input,prior,requested:5801}),/剩余可退/);
  assert.throws(()=>plan({...input,requested:500}),/超过/);
  assert.throws(()=>mode({returnMode:'goods',items:[]}),/商品/);
  assert.throws(()=>plan({...input,rows:[row(1,6000,null)]}),/历史出库成本/);
});
