const test=require('node:test');
const assert=require('node:assert/strict');
const {requireCost,confirmedReturnCost}=require('../src/modules/inventory/receiptCost');
const M=require('../src/models');
const F=require('../src/modules/inventory/foundation');
test('receipt distinguishes explicit zero from blank and estimate',()=>{
  const check=x=>requireCost({productId:'P',...x},2,'入库','P');
  for(const x of [{unitCost:0},{unitCost:null},{unitCost:''},{unitCost:4,costEstimated:true},
    {unitCost:1,productId:'other'},{costLayers:[{quantity:1,unitCost:0}]},
    {costLayers:[{quantity:2,unitCost:1,estimated:true}]}])assert.throws(()=>check(x),{code:'INVENTORY_COST_UNCONFIRMED'});
  check({unitCost:0,zeroCostConfirmed:true});
  check({costLayers:[{quantity:1,unitCost:0},{quantity:1,unitCost:100}]});
});
test('manual sold zero returns only for matching original quantity',async t=>{
  t.mock.method(M.ProductSettlementOrder,'findOne',async()=>({settlement_id:'A',status:'posted'}));
  t.mock.method(M.ProductSettlementItem,'findOne',async()=>({purchase_unit_cost:0,quantity:2}));
  assert.equal((await confirmedReturnCost({quantity:2},'O')).unitCost,0);
  assert.equal(await confirmedReturnCost({quantity:3},'O'),null);
});
test('SN correction writes confirmed zero and refuses sold SN',async t=>{
  const sn={product_id:'P',sn_code:'S',inbound_price:10,status:'sold',async update(x){Object.assign(this,x)}};
  t.mock.method(M.InventoryFoundationRef,'findAll',async()=>[{reference_key:'sn_current:1'}]);
  t.mock.method(M.ProductSn,'findByPk',async()=>sn);
  t.mock.method(M.SnLog,'create',async()=>{});
  const sync=()=>F.syncCurrentSn({basis_id:'B',product_id:'P',sn_code:'S'},0,{},'确认',{LOCK:{UPDATE:true}});
  await assert.rejects(sync,/非在库/);
  sn.status='in_stock';
  await sync();
  assert.equal(sn.inbound_price,0);
});
