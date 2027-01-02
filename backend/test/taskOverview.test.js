const test=require('node:test');
const assert=require('node:assert/strict');
const {monthPeriods,describe,weeklySummary}=require('../src/modules/sales/taskOverview');
const {parsePeriod,taskPeriod}=require('../src/modules/sales/taskPeriod');

test('year boundary and leap year in Beijing',()=>{
  const year=parsePeriod('Y2028');
  assert.equal(year.from,'2028-01-01');
  assert.equal(year.to,'2028-12-31');
  assert.equal(+year.endAt-+year.startAt,366*86400000);
  assert.equal(+year.endAt,+parsePeriod('Y2029').startAt);
  assert.equal(year.key,taskPeriod('year','2028-02-29').key);
});
test('monthly report includes entire overlap weeks, quarter and year',()=>{
  const march=monthPeriods('2027-03'),april=monthPeriods('2027-04');
  assert.equal(march[4].key,april[0].key);
  assert.equal(april[0].from,'2027-03-29');
  assert.equal(april[0].to,'2027-04-04');
  assert.deepEqual(april.slice(-3).map(p=>p.key),['2027-04','2027-Q2','Y2027']);
  assert.equal(monthPeriods('2027-02').length,7);
  assert.equal(monthPeriods('2027-05').length,9);
  assert.throws(()=>monthPeriods('Y2027'));
});
const row={active:true,id:'a',definitionId:'d',storeId:'A',staffId:'1',metric:'quantity',target:100,actual:150};
test('Sunday ownership across months, no compensation and no pooling across staff',()=>{
  const [p,q]=monthPeriods('2027-04');
  const a=describe(row,p,'2027-05-01');
  const b=describe({...row,id:'b',actual:50},q,'2027-05-01');
  const c=describe({...row,id:'c',staffId:'2'},q,'2027-05-01');
  assert.equal(weeklySummary([a],'2027-03')[0].total,0);
  assert.deepEqual(weeklySummary([a,b,c],'2027-04').map(g=>g.summary),['1/2','1/1']);
});
test('unstarted, in progress, unavailable, hidden and rounded rates do not leak or overstate',()=>{
  const p=monthPeriods('2027-04')[0];
  assert.equal(describe(row,p,'2027-03-28').status,'未开始');
  assert.equal(describe({...row,actual:1},p,'2027-03-29').status,'进行中');
  assert.equal(describe({...row,actual:null},p,'2027-04-05').status,'待核算');
  assert.equal(describe({...row,actual:99.999,rate:100},p,'2027-04-05').status,'未达标');
  assert.equal(describe({...row,target:null,actual:null},p,'2027-04-05').status,'无权限');
});
