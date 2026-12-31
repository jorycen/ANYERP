const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../src/modules/report/soldCostRevision');
const raw = { settlement_id:'s', source_order_item_id:1, sn_id:'a', quantity:1,
  product_unit_price:130, purchase_unit_cost:120, purchase_cost_amount:120, gross_profit_amount:10 };
const change = { itemId:1, settlementId:'s', snId:'a', beforeCost:120, afterCost:70,
  approvedPriceDelta:-60, costDelta:-50, revision:2 };

test('归档差额与生效明细分别读取，定价仅计一次',()=>{
  const [base] = R.revise([raw],[change]);
  const [detail] = R.revise([raw],[change],true);
  assert.equal(base.gross_profit_amount,60);
  assert.equal(detail.gross_profit_amount,0);
  assert.equal(detail.purchase_cost_amount,70);
  assert.equal(raw.purchase_cost_amount,120);
  assert.equal(R.revise([detail],[change])[0].gross_profit_amount,0);
});
test('不匹配同码历史行，冲突和多件行拦截',()=>{
  const other={...raw,source_order_item_id:2};
  assert.equal(R.revise([other],[change])[0],other);
  for(const patch of [{sn_id:'b'},{quantity:2},{purchase_unit_cost:150}])
    assert.throws(()=>R.revise([{...raw,...patch}],[change]),/不一致/);
});
test('已审批销售毛利保持不变，重复读取不重复抵扣',async t=>{
  t.mock.method(require('../src/models').BusinessActionLog,'findAll',async()=>[
    {business_id:'s',detail_json:JSON.stringify(change)}
  ]);
  const initial={snapshot:{gross_profit_amount:20,product_pricing_details:[{itemId:1,purchasePrice:120}]},
    items:[{...raw,product_unit_price:70,gross_profit_amount:-50}],settlement:{gross_profit_amount:-50}};
  const next=await R.project(initial);
  assert.equal(next.snapshot.gross_profit_amount,20);
  assert.equal(next.snapshot.product_pricing_details[0].purchasePrice,70);
  assert.equal(next.settlement.gross_profit_amount,0);
  assert.deepEqual(await R.project(next),next);
  assert.equal(initial.settlement.gross_profit_amount,-50);
});
