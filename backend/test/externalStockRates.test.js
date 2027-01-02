const test=require('node:test');
const assert=require('node:assert/strict');
const X=require('../src/modules/report/externalStockRates');
const O=require('../src/modules/report/productOverview');
const A=require('../src/modules/purchase/externalStock');

test('SN分母分别剔除未知项，非SN单列，样机不计入',()=>{
  const normal={warehouse:'normal_qty',serialized:true,quantity:1,date:'2026-01-01'};
  const rows=[{pn:'P',stock:[normal,{...normal,date:null},{...normal,serialized:false,quantity:25},{...normal,warehouse:'demo_qty'},{...normal,availableForSale:false}]},
    {pn:'',stock:[normal]}];
  const data=O.inventoryMetrics({config:O.configuration({}),recentEvents:[],recentItems:[],rows,asOf:'2027-01-02'});
  assert.deepEqual(data.stock,{quantity:3,excludedSn:1,nonSn:25,ageChecked:2,saleChecked:1,aged:2,slow:1,unknownAge:1,unknownSale:2,agedRate:100,slowRate:100});
});
test('长窗口查询只补充近30天以外，按同PN排除近期有售商品',async()=>{
  const config=O.configuration({slowDays:60}),recent=O.recentPeriod('2027-01-02');
  const priorSales=await O.olderSales(async(sql,p)=>{
    assert.equal(p.end,recent.startDate);assert.equal(p.start,'2026-11-04');
    return [{pn:'P',sold:'2026-11-20'}];
  },['s'],config,recent);
  const m=O.inventoryMetrics({config,recentEvents:[],recentItems:[],priorSales,asOf:recent.endDate,
    rows:[{pn:'p',stock:[{serialized:true,warehouse:'normal_qty',date:'2026-09-01',quantity:1}]}]});
  assert.equal(m.stock.slowRate,0);
});
test('申请快照覆盖历史推断，无法还原的历史不得当成无货',()=>{
  const row={pn:'A',requestId:'r',requestItem:1,present:1};
  assert.equal(X.statusAtSubmission({...row,snapshot:[{itemId:1,pn:'A',state:'withoutStock'}]}),'withoutStock');
  assert.equal(X.statusAtSubmission({...row,snapshot:[{itemId:1,pn:'B',state:'withStock'}]}),'unknown');
  assert.equal(X.statusAtSubmission(row),'withStock');
  assert.equal(X.statusAtSubmission({...row,present:0,uncertain:1,population:3}),'unknown');
  assert.equal(X.statusAtSubmission({...row,present:0,uncertain:0,population:3}),'withoutStock');
  assert.equal(X.statusAtSubmission(null),'unknown');
});
test('销售及原退货同类冲减，四级汇总排除服务，零分母无比率',()=>{
  const sale=(stockState,quantity)=>({stockState,quantity});
  const rows=[{path:'手机/B/C/D/E',sales:[sale('withStock',2),sale('withStock',-1),sale('owned',2),sale('service',6)]},
    {path:'手机/B/C/D',sales:[sale('withoutStock',1)]}];
  const m=X.summarize(rows);
  assert.equal(m.net,4);assert.equal(m.withRate,25);assert.equal(m.withoutRate,25);
  assert.equal(m.categories.length,1);assert.equal(m.categories[0].path,'手机/B/C/D');
  assert.equal(X.summarize([]).withRate,null);
  const partial=X.summarize([...rows,{path:'手机',sales:[sale('unknown',1)]}]);
  assert.equal(partial.withRate,null);assert.equal(partial.categories[0].withRate,25);
});
test('提交时全公司同PN可用库存归集，模糊PN待核，快照不返回门店及SN',async t=>{
  const M=require('../src/models'),tx={};
  t.mock.method(M.sequelize,'query',async (sql,opts)=>{
    assert.equal(opts.transaction,tx);
    if (sql.includes('T_PURCHASE_REQUEST_ITEM')) return [{id:1,pn:'A'},{id:2,pn:'B'},{id:3,pn:'C'}];
    assert.match(sql,/STATUS='in_stock'/);assert.match(sql,/IS_SELLABLE=1/);
    return [{pn:'A',present:1},{pn:'B',present:null}];
  });
  assert.deepEqual(await A.snapshot('R',tx),[{itemId:1,pn:'A',state:'withStock'},{itemId:2,pn:'B',state:'unknown'},{itemId:3,pn:'C',state:'withoutStock'}]);
});

test('有货仅统计四大类，其他类别不影响有货分母和待核，无货保留全部实物',()=>{
  const row=(path,stockState,quantity=1)=>({path,sales:[{stockState,quantity}]});
  const rows=['手机','笔记本','台机','平板'].map(root=>row(root+'/品牌','withStock'));
  rows.push(row('手机','owned',4),row('电脑配件','withStock'),row('选件','withoutStock'));
  const a=X.summarize(rows);
  assert.deepEqual([a.withStock,a.withNet,a.withRate,a.withoutStock,a.net,a.withoutRate],[4,8,50,1,10,10]);
  assert.equal(a.categories.find(c=>c.path.startsWith('电脑配件')).withApplicable,false);
  const b=X.summarize([...rows,row('显示器','unknown')]);
  assert.equal(b.withRate,50);
  assert.equal(b.withoutRate,null);
});
