const test=require('node:test');
const assert=require('node:assert/strict');
const M=require('../src/models');
const T=require('../src/modules/sales/taskTemplates');
const {taskPeriod}=require('../src/modules/sales/taskPeriod');
const store={store_id:'A',name:'门店',manager_staff_id:2,distributor_id:'D'};
const definition={definition_id:'d',source:'company',distributor_id:'D',status:1,name:'毛利',config:{
  kind:'operating',roleCodes:['staff'],metrics:['profit'],categoryIds:[],productIds:['sku']
}};
const period=taskPeriod('week');
const ctx=(body,staffId=1)=>({state:{user:{staffId,roles:['boss'],distributorId:'D'}},request:{body},query:{},
  throw(status,message){throw Object.assign(new Error(message),{status});}});
function fixture(t) {
  const templates=new Map(),rows=[],people=[];
  const mock=(model,name,fn)=>t.mock.method(model,name,fn);
  mock(M.sequelize,'transaction',async fn=>fn({LOCK:{UPDATE:'UPDATE'}}));
  mock(M.BusinessActionLog,'create',async()=>{});
  mock(M.Store,'findAll',async()=>[store]);
  mock(M.MonthlyIndicatorDefinition,'findByPk',async()=>definition);
  mock(M.MonthlyIndicator,'findByPk',async()=>({...store,definition_id:'d',metric:'profit',role_codes:['staff']}));
  mock(M.MonthlyIndicator,'findAll',async()=>rows);
  mock(M.MonthlyIndicator,'findOne',async()=>null);
  mock(M.MonthlyIndicator,'bulkCreate',async items=>rows.push(...items));
  mock(M.MonthlyIndicatorPlan,'findOne',async()=>null);
  mock(M.MonthlyIndicatorPlan,'create',async()=>{});
  mock(M.Staff,'findByPk',async id=>({...store,staff_id:Number(id),status:1,role_code:'staff'}));
  mock(M.Product,'count',async()=>1);
  mock(M.Role,'count',async()=>1);
  mock(M.TaskTemplate,'upsert',async row=>templates.set(row.template_id,row));
  mock(M.TaskTemplate,'findByPk',async id=>templates.get(id));
  mock(M.MonthlyIndicatorAssignment,'create',async row=>people.push(row));
  templates.set('d:week',{enabled:true,owner:'1',cycle:'week',definition_id:'d',template_id:'d:week',
    payload:{storeTargets:[{storeId:'A',profit:123.45}]}});
  return {templates,rows,people};
}
const request={id:'d:week',periodKey:period.key};
const staffRule={cycle:'week',indicatorId:'i',entries:[{staffId:'3',percent:true,value:130},{staffId:'4',value:20}]};
test('only designated manager sets staff templates, fixed plus over 100% with cent rounding',async t=>{
  const {rows,people}=fixture(t);
  await assert.rejects(T.save(ctx(staffRule)),{status:403});
  await T.save(ctx(staffRule,2));
  const c=ctx(request);
  await T.generate(c);
  assert.equal(c.body.data.count,1);
  assert.deepEqual(rows[0].product_ids,['sku']);
  assert.equal(rows[0].month_key,period.key);
  assert.deepEqual(people.map(r=>r.target),[160.49,20]);
  await T.generate(c);
  assert.equal(c.body.data.count,0);
  assert.equal(rows.length,1);
  assert.equal(people.length,2);
});
test('reject wrong period, expired period and disabled templates',async t=>{
  const {templates}=fixture(t);
  for(const periodKey of ['2026-02','W2020-01-06','bad'])await assert.rejects(T.generate(ctx({...request,periodKey})),{status:400});
  templates.get('d:week').enabled=false;
  await assert.rejects(T.generate(ctx(request)),{status:400});
});
test('extract prior month targets without retaining live references',async t=>{
  const {templates,rows}=fixture(t);
  rows.push({store_id:'A',metric:'profit',target:'600.00'});
  await T.save(ctx({definitionId:'d',sourceKey:'2026-12',cycle:'quarter'}));
  rows[0].target=1;
  assert.equal(templates.get('d:quarter').payload.storeTargets[0].profit,600);
});
test('manager change blocks stale assignments',async t=>{
  const {templates}=fixture(t);
  await T.save(ctx(staffRule,2));
  templates.get('d:week:A:profit').owner='9';
  await assert.rejects(T.generate(ctx(request)),{status:409});
});
test('batch adjustment previews then rejects a changed target',async t=>{
  const {rows}=fixture(t);
  const row={indicator_id:'i',store_id:'A',target:100,update:async fields=>Object.assign(row,fields)};
  rows.push(row);
  const c=ctx({definitionId:'d',periodKey:period.key,metric:'profit',storeIds:['A'],percent:15});
  await T.adjust(c);
  assert.equal(row.target,100);
  assert.equal(c.body.data[0].after,115);
  c.request.body.preview=c.body.data;
  row.target=120;
  await assert.rejects(T.adjust(c),{status:409});
  row.target=100;
  await T.adjust(c);
  assert.equal(row.target,115);
});
test('copy into a custom period once without changing recurring templates',async t=>{
  const {templates,rows}=fixture(t);
  rows.push({store_id:'A',metric:'profit',target:100});
  const c=ctx({definitionId:'d',sourceKey:'2026-12',periodKey:'C2090-01-01~2090-02-12'});
  await T.copy(c);
  assert.equal(c.body.data.count,0);
  assert.equal(templates.size,1);
});
test('scheduler rechecks active owner, generates once and records completed period',async t=>{
  const {templates,rows}=fixture(t);
  const rule=templates.get('d:week');
  rule.template_id='d:week';
  t.mock.method(M.TaskTemplate,'findAll',async()=>[rule]);
  t.mock.method(M.TaskTemplate,'update',async fields=>Object.assign(rule,fields));
  M.Staff.findByPk.mock.mockImplementation(async()=>({staff_id:1,status:1,role_code:'boss',distributor_id:'D'}));
  await T.tick();
  await T.tick();
  assert.equal(rule.last_key,period.key);
  assert.equal(rows.length,1);
});
test('current report includes current custom and calendar cycles but no expired custom tasks',async t=>{
  fixture(t);
  const I=require('../src/modules/sales/monthlyIndicators');
  const {today}=require('../src/modules/sales/taskPeriod');
  const current=taskPeriod('custom',today(),today()).key;
  const seen=[];
  M.MonthlyIndicator.findAll.mock.mockImplementation(async ({where,group})=>{
    if(group)return [{month_key:current},{month_key:'C2020-01-02~2020-01-03'}];
    seen.push(where.month_key);return [];
  });
  for(const model of [M.MonthlyIndicatorAssignment,M.MonthlyIndicatorEvidence,M.ApprovalFlowInstance,M.Staff])
    t.mock.method(model,'findAll',async()=>[]);
  t.mock.method(require('../src/utils/reportStoreScope'),'excludeVirtualReportStores',async ids=>ids);
  t.mock.method(require('../src/modules/report/monthlyTaskAchievement'),'loadActuals',async()=>new Map());
  const c=ctx({});
  c.query.monthKey='current';
  await I.report(c);
  assert.deepEqual(seen,[period.key,taskPeriod('month').key,taskPeriod('quarter').key,taskPeriod('year').key,current]);
});
test('definition, cycle and targets saved together, revisions defer to next year',async t=>{
  const {templates}=fixture(t);
  const I=require('../src/modules/sales/monthlyIndicators');
  let saved;
  t.mock.method(M.MonthlyIndicatorDefinition,'create',async d=>{saved=d});
  t.mock.method(M.TaskTemplate,'findAll',async ({where})=>[...templates.values()].filter(t=>t.definition_id===where.definition_id));
  const c=ctx({name:'年度销售',kind:'operating',source:'company',distributorId:'D',cycle:'year',
    roleCodes:['staff'],productIds:['sku'],metrics:['quantity'],
    defaults:{companyTargets:{quantity:100},storeTargets:[{storeId:'A',quantity:120}]}});
  c.params={};
  await I.saveDefinition(c);
  assert.equal(saved.config.cycle,'year');
  const id=saved.definition_id+':year';
  assert.equal(templates.get(id).last_key,null);
  assert.equal(templates.get(id).payload.allocated.quantity,120);
  assert.equal(templates.get(id).payload.companyTargets.quantity,100);
  c.params.definitionId=saved.definition_id;
  M.MonthlyIndicatorDefinition.findByPk.mock.mockImplementation(async()=>({...saved,update:async()=>{}}));
  c.request.body.defaults.companyTargets.quantity=130;
  await I.saveDefinition(c);
  assert.equal(templates.get(id).last_key,taskPeriod('year').key);
  c.request.body.defaults.storeTargets[0].storeId='B';
  await assert.rejects(I.saveDefinition(c),{status:403});
  c.request.body.defaults.storeTargets[0].storeId='A';
  c.request.body.defaults.companyTargets.quantity=1.5;
  await assert.rejects(I.saveDefinition(c),{status:400});
});
test('monthly API includes the same cross-month assignment twice but counts its Sunday only once',async t=>{
  fixture(t);
  const I=require('../src/modules/sales/monthlyIndicators');
  const keys=['W2026-03-30','2026-04','2026-Q2','Y2026'];
  M.MonthlyIndicator.findAll.mock.mockImplementation(async ({where})=>keys.includes(where.month_key)?[{
    indicator_id:where.month_key,definition_id:'d',month_key:where.month_key,store_id:'A',
    metric:'management',name:'巡检',source:'company',target:1,status:1
  }]:[]);
  t.mock.method(M.MonthlyIndicatorAssignment,'findAll',async({where})=>[{
    indicator_id:where.indicator_id[0],assignment_id:'employee-'+where.indicator_id[0],staff_id:3,target:1
  }]);
  t.mock.method(M.MonthlyIndicatorEvidence,'findAll',async({where})=>[{assignment_id:where.assignment_id[0],instance_id:'proof'}]);
  t.mock.method(M.ApprovalFlowInstance,'findAll',async()=>[{instance_id:'proof',status:'approved'}]);
  t.mock.method(M.Staff,'findAll',async()=>[{staff_id:3,name:'员工'}]);
  t.mock.method(require('../src/utils/reportStoreScope'),'excludeVirtualReportStores',async ids=>ids);
  const c=ctx({});
  c.query={overview:'month',monthKey:'2026-03',staffId:'3'};
  await I.report(c);
  const march=c.body.data;
  assert.equal(march.weekly.length,1);
  assert.equal(march.weekly[0].weeks.at(-1).counted,false);
  assert.equal(march.weekly[0].total,0);
  c.query.monthKey='2026-04';
  await I.report(c);
  const april=c.body.data;
  assert.equal(april.weekly[0].weeks[0].id,march.weekly[0].weeks.at(-1).id);
  assert.equal(april.weekly[0].summary,'1/1');
  assert.equal(april.weekly[0].weeks[1].status,'未下发');
  assert.deepEqual(april.otherPeriods.map(r=>r.cycle),['month','quarter','year']);
});
