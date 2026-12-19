const test=require('node:test'),a=require('node:assert/strict');
const C=require('../src/modules/sales/couponConfiguration');
test('entry API supplies grouping and fixed face amount without changing pricing rules',()=>{
  const rule={kind:'douyin',faceAmount:300,purchaseAmount:99,mallRate:50,platformRate:3,mallAccountId:'A',platformAccountId:'A'};
  const method={name:'抖音减满券｜99抵300',coupon_rule:rule};
  const entry=C.entry(method);a.equal(entry.coupon_entry.group,'抖音减满券');a.equal(entry.coupon_entry.amount,300);a.equal(entry.coupon_entry.available,true);
  a.equal(entry.coupon_entry.label,'99抵300');
  a.deepEqual(entry.coupon_rule,rule);a.equal(C.entry({name:'现金'}).coupon_entry,null);
  a.equal(C.entry({name:'商场优惠券'}).coupon_entry.available,false);
  a.equal(C.entry({name:'Mall',coupon_rule:{kind:'mall',faceAmount:0,mallRate:0}}).coupon_entry.available,true);
});

test('零面额商场购物卡按实际金额结算，固定面额与抖音校验不变',()=>{
  const P=require('../src/modules/sales/couponPricing');
  const rule={kind:'mall',faceAmount:0,mallRate:100,mallAccountId:'A'};
  const info=C.entry({name:'商城购物卡',coupon_rule:rule}).coupon_entry;
  a.equal(info.manual,true);
  a.equal(info.available,true);
  a.equal(info.amount,null);
  const snapshot=P.calculateCoupon(rule,'128.36');
  a.equal(snapshot.mallAmount,128.36);
  a.equal(snapshot.companyAmount,0);
  a.equal(snapshot.rule.faceAmount,0);
  a.equal(P.calculateCoupon({...rule,mallRate:50},100).mallAmount,50);
  for (const amount of ['',0,-2,1.234]) a.throws(()=>P.calculateCoupon(rule,amount));
  a.throws(()=>C.entry({name:'抖音',coupon_rule:{...rule,kind:'douyin'}}));
  const fixed={...rule,faceAmount:50};
  a.equal(C.entry({name:'固定券',coupon_rule:fixed}).coupon_entry.manual,false);
  a.throws(()=>P.calculateCoupon(fixed,49));
});

test('优惠券方案仅隐藏重复分类，保留收款标识和方案内部的分隔符',()=>{
  for (const name of ['商场优惠券｜商城购物卡','商城优惠券 | 商城购物卡','商城购物卡','商场优惠券｜购物卡｜A']) {
    const item=C.entry({name,code:name,coupon_rule:{kind:'mall',faceAmount:0,mallRate:100,mallAccountId:'A'}});
    a.equal(item.coupon_entry.label,name.endsWith('A')?'购物卡｜A':'商城购物卡');
    a.equal(item.name,name);
    a.equal(item.code,name);
  }
});
