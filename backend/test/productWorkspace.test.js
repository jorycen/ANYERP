const test = require('node:test');
const assert = require('node:assert/strict');
const { build } = require('../src/modules/report/productWorkspace');
const { workspaceRanges } = require('../src/modules/report/productCategoryOperations');
const items = ['A','B'].map(id => ({item_id:id,product_id:id,pn_code:'pn'+id}));
const sale = {eventKey:'sale:1',entryType:'sale',storeId:'S',productGrossProfit:35,
  detailItems:items.map(i=>({itemId:i.item_id,quantity:1,grossRevenue:100}))};
const input = {events:[],items,products:[],categoryByProduct:new Map(),inventory:[],purchases:[],rebates:[],query:{},
  settlementByEvent:new Map([['sale:1',items.map((i,k)=>({productId:i.product_id,pn:i.pn_code,amount:(k+1)*1000}))]])};
test('多商品只归集已入账定价差，余额与调整各保留一次',()=>{
  const res=build({...input,events:[sale,{entryType:'policy',productGrossProfit:8}]});
  assert.equal(res.totals.amount,30);
  assert.deepEqual(res.unassigned.map(r=>r.amount),[5,8]);
  assert.equal(build({...input,events:[sale],query:{keyword:'PNa'}}).totals.amount,10);
  assert.equal(build({...input,events:[{...sale,productGrossProfit:null}]}).totals.amount,null);
});
test('自营仓销售退货冲减，返利独立，未拆分收益仍在原单',()=>{
  const one={...sale,storeId:'D028000',detailItems:sale.detailItems.slice(0,1)};
  const res=build({...input,events:[one,{...one,entryType:'return',productGrossProfit:-35,
    detailItems:[{itemId:'A',quantity:-1,grossRevenue:-100}]}],rebates:[{productId:'A',pn:'pna',pending:51,matched:20}]});
  assert.equal(res.totals.own,0);
  assert.equal(res.totals.revenue,0);
  assert.equal(res.totals.quantity,0);
  assert.equal(res.totals.amount,0);
  assert.equal(res.rows[0].pending,51);
  assert.equal(build({...input,events:[{...sale,storeId:'D028000'}]}).unassigned[0].amount,35);
});
test('渠道与货型须来自同一申请行，缺成本保留未知，样机不算销售仓',()=>{
  const base={productId:'A',pn:'pnA'};
  const data={...input,purchases:[{...base,supplier:'甲',goodsType:'一',quantity:1},{...base,supplier:'乙',goodsType:'二',quantity:3}],
    inventory:[{...base,type:'normal_qty',quantity:3,costAmount:null},{...base,type:'demo_qty',quantity:2,costAmount:40}]};
  assert.equal(build({...data,query:{supplier:'甲',goodsType:'二'}}).total,0);
  const r=build({...data,query:{supplier:'甲',issue:'成本待补'}});
  assert.equal(r.rows[0].requested,1);
  assert.equal(r.totals.available,3);
  assert.equal(r.totals.cost,null);
});
test('全量筛选排序后分页，复合PN不重复分配',()=>{
  const inventory=Array.from({length:21},(_,i)=>({productId:'p'+i,pn:'a、b',costAmount:i,quantity:1,type:'normal_qty'}));
  const r=build({...input,inventory,query:{sort:'cost',page:2,issue:'PN待核'}});
  assert.equal(r.rows.length,1);
  assert.equal(r.rows[0].cost,0);
  assert.equal(r.totals.cost,210);
});
test('自定义区间按相邻等长期间比较，闰日对齐，拒绝超长、无效及未来日期',()=>{
  const get=(from,to)=>workspaceRanges({workspace:'1',from,to},'2026-12-15');
  const r=get('2024-02-28','2024-02-29');
  assert.deepEqual(r.previous,{startDate:'2024-02-26',endDate:'2024-02-27'});
  assert.equal(r.yoy.endDate,'2023-02-28');
  for(const date of ['2026-02-30','2026-04-03','2026-12-16']) assert.throws(()=>get('2026-01-01',date));
});

test('同商品有未识别库存时不将指定 PN 展示为零库存，全量保留实物成本',()=>{
  const data={...input,events:[sale],inventory:[{productId:'A',pn:'a、b',costAmount:60,quantity:2,type:'normal_qty'}]};
  assert.equal(build(data).totals.cost,60);
  const one=build({...data,query:{keyword:'pnA'}});
  assert.equal(one.totals.available,null);
  assert.equal(one.rows[0].cost,null);
  assert.ok(one.rows[0].flags.includes('库存PN待核'));
});
