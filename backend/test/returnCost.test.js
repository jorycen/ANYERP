const {plan,mode}=require('../src/modules/sales/returnCost');
const test=require('node:test');
const assert=require('node:assert/strict');
const row=(item_id,price,cost,quantity=1)=>({sourceItem:{item_id, sale_price:price,original_inventory_cost:cost},quantity});
const input={mode:'goods',orderGross:6000,rows:[row(1,6000,5000)],pricing:[],original:600000,receipt:600000,prior:[],ratio:1,priorRatio:0};
test('先仅退款再分批退货，按实付分配优惠且最后一批吸收分币尾差',()=>{
  const prior=[{return_type:'refund_only',refund_amount:100.01}];
  const part={...input,rows:[row(1,3000,2000)],original:540000,receipt:270000,ratio:.5,prior};
  const first=plan(part);
  assert.equal(first.amount,2649.99);
  prior.push({return_type:'partial',refund_amount:first.amount,resource_return_actions:JSON.stringify({
    refundPolicy:{version:'RETURN_REFUND_V2',costPlan:first}
  })});
  const last=plan({...part,rows:[row(2,3000,1800)],priorRatio:.5});
  assert.equal(last.amount,2650);
  assert.equal(last.retained,0);
  assert.equal(last.retainedIncome,0);
});
test('客户保留五百，销售六千的机器再次销售五千二时只赚七百',()=>{
  const p=plan({...input,requested:5500});
  assert.equal(p.retained,500);
  assert.equal(p.lines[0].inboundCost,4500);
  assert.equal(5200-p.lines[0].inboundCost,700);
  assert.equal(plan(input).amount,6000);
});
test('多商品退款按销售额分配，数量拆分保留每一分',()=>{
  const p=plan({...input,rows:[row(1,6000,5000),row(2,500,300)],original:650000,receipt:650000,requested:6500});
  assert.deepEqual(p.lines.map(l=>l.refund),[6000,500]);
  assert.deepEqual(p.lines.map(l=>l.inboundCost),[5000,300]);
  const q=plan({...input,rows:[row(1,2000,1500,3)],requested:'5999.99'});
  assert.deepEqual(q.lines[0].batches,[{quantity:1,unitCost:1499.99},{quantity:2,unitCost:1500}]);
});
test('先仅退款再退货时不重复扣减，超额和空商品错配均拦截，入库不为负',()=>{
  const prior=[{return_type:'refund_only',refund_amount:200}];
  assert.equal(plan({...input,prior,requested:5300}).lines[0].inboundCost,4500);
  assert.throws(()=>plan({...input,prior,requested:5801}),/剩余可退/);
  assert.equal(plan({...input,prior}).amount,5800);
  const reduced=plan({...input,requested:500});
  assert.equal(reduced.retainedIncome,500);
  assert.equal(reduced.lines[0].inboundCost,0);
  assert.throws(()=>mode({returnMode:'goods',items:[]}),/商品/);
  assert.throws(()=>plan({...input,rows:[row(1,6000,null)]}),/历史出库成本/);
});
test('零成本服务、赠品与亏损商品按实收退款，部分退货不能占用其他商品实付',()=>{
  const service={...input,rows:[row(1,60,0)],pricing:[{itemId:1,purchasePrice:0,purchasePriceKnown:true}],receipt:6000,ratio:.01};
  assert.equal(plan(service).amount,60);
  assert.equal(plan({...service,requested:20}).retainedIncome,40);
  assert.throws(()=>plan({...service,requested:61}),/剩余可退/);
  assert.equal(plan({...input,rows:[row(1,0,100)],receipt:0,ratio:0}).amount,0);
  assert.equal(plan({...input,rows:[row(1,6000,7000)]}).amount,6000);
  const multi=plan({...service,rows:[row(1,60,0),row(2,30,0)],pricing:[...service.pricing,{itemId:2,purchasePrice:0,purchasePriceKnown:true}],receipt:9000});
  assert.deepEqual(multi.lines.map(l=>l.refund),[60,30]);
});
