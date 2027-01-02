'use strict';
const {randomUUID} = require('node:crypto');
const M = require('../../models');
const {recordBusinessAction}=require('../../utils/businessActionLog');
const I = require('./monthlyIndicators');
const {taskPeriod,parsePeriod,today} = require('./taskPeriod');
const {resolveStaffDistributorIds} = require('../../utils/distributorScope');
const {cycles}=require('./taskDefaults');
const ok = (ctx,data) => {ctx.body={code:0,data};};
const templateId = (id,cycle) => id+':'+cycle;

async function access(user, definition) {
  const stores = (await I.storesFor(user)).map(s=>({...s,...I.permissions(user,s)}));
  return I.definitionStores(definition,stores);
}

async function list(ctx) {
  const stores = (await I.storesFor(ctx.state.user)).map(s=>({...s,...I.permissions(ctx.state.user,s)}));
  if(ctx.query.indicatorId) {
    const row=await M.MonthlyIndicator.findByPk(ctx.query.indicatorId);
    if(!row?.definition_id || !cycles.includes(ctx.query.cycle) ||
       !stores.some(s=>s.manager && s.store_id===row.store_id))ctx.throw(403,'仅正式店长可查看员工模板');
    const rule=await M.TaskTemplate.findByPk(templateId(row.definition_id,ctx.query.cycle)+':'+row.store_id+':'+row.metric);
    return ok(ctx,{entries:rule?.payload.entries??null});
  }
  const definitions = await M.MonthlyIndicatorDefinition.findAll({where:{status:1,
    distributor_id:[...new Set(stores.map(s=>s.distributor_id))]},raw:true});
  const allowed = definitions.filter(d=>I.definitionStores(d,stores).length);
  if(ctx.query.sourceKey){
    const d=allowed.find(d=>d.definition_id===ctx.query.definitionId);
    if(!d)ctx.throw(403,'无权提取指标');
    return ok(ctx,await sourceTargets(ctx,d,I.definitionStores(d,stores),ctx.query.sourceKey));
  }
  const rows = await M.TaskTemplate.findAll({where:{definition_id:allowed.map(d=>d.definition_id)},raw:true});
  for(const r of rows.filter(t=>t.payload.storeTargets)){
    const sums={};
    for(const store of r.payload.storeTargets){
      for(const k of ['profit','sales','quantity','management'])if(store[k]!=null)sums[k]=(sums[k]||0)+Math.round(store[k]*100);
    }
    r.allocated=Object.fromEntries(Object.entries(sums).map(([k,v])=>[k,v/100]));
  }
  ok(ctx,rows.filter(r=>r.payload.storeTargets).map(r=>({...r,name:allowed.find(d=>d.definition_id===r.definition_id).name})));
}

async function sourceTargets(ctx,d,stores,sourceKey,transaction) {
  try {parsePeriod(sourceKey);} catch {ctx.throw(400,'无效来源周期');}
  const where = {definition_id:d.definition_id,month_key:sourceKey,status:1};
  const rows = await M.MonthlyIndicator.findAll({where:{...where,store_id:stores.map(s=>s.store_id)},transaction});
  const plan = await M.MonthlyIndicatorPlan.findOne({where,transaction});
  const targets = new Map();
  for (const row of rows) {
    if(!d.config.metrics.includes(row.metric)) ctx.throw(409,'指标类型已变更，请核对定义');
    if(!targets.has(row.store_id)) targets.set(row.store_id,{storeId:row.store_id});
    targets.get(row.store_id)[row.metric]=Number(row.target);
  }
  if (!targets.size) ctx.throw(400,'没有可提取的有效门店目标');
  return {sourceKey,storeTargets:[...targets.values()],companyTargets:plan?.company_targets||{}};
}

async function copy(ctx) {
  const {definitionId,sourceKey,periodKey}=ctx.request.body;
  let period;
  try {period=parsePeriod(periodKey);}catch{ctx.throw(400,'无效目标周期');}
  if(period.to<today() || periodKey===sourceKey)ctx.throw(400,'请选择不同的当前或未来周期');
  const d=await M.MonthlyIndicatorDefinition.findByPk(definitionId);
  if(!d?.status)ctx.throw(400,'指标已停用');
  const stores=await access(ctx.state.user,d);
  if(!stores.length)ctx.throw(403,'无权复制该指标');
  const payload=await sourceTargets(ctx,d,stores,sourceKey);
  ok(ctx,{count:await run(ctx.state.user,{definition_id:definitionId,payload},period)});
}

async function save(ctx) {
  const {definitionId,cycle,sourceKey,indicatorId,entries,enabled,storeTargets,companyTargets} = ctx.request.body;
  if (!cycles.includes(cycle)) ctx.throw(400,'自定义周期不循环');
  const user = ctx.state.user;
  await M.sequelize.transaction(async transaction=>{
    const indicator = indicatorId && await M.MonthlyIndicator.findByPk(indicatorId,{transaction});
    const d = await M.MonthlyIndicatorDefinition.findByPk(indicatorId?indicator?.definition_id:definitionId,{transaction,lock:transaction.LOCK.UPDATE});
    if (!d?.status) ctx.throw(404,'指标定义不可用');
    if(d.config.cycle && !indicatorId)ctx.throw(409,'请在指标配置中维护默认目标');
    if(d.config.cycle && cycle!==d.config.cycle)ctx.throw(409,'请使用指标配置的周期');
    let id = templateId(d.definition_id,cycle);
    let payload;
    if (indicatorId) {
      const store = (await I.storesFor(user)).find(s=>s.store_id===indicator.store_id);
      if (!store || !I.permissions(user,store).manager || store.distributor_id!==d.distributor_id) ctx.throw(403,'仅正式店长可维护员工模板');
      id += ':'+store.store_id+':'+indicator.metric;
      if (!Array.isArray(entries) || new Set(entries.map(e=>e.staffId)).size!==entries.length) ctx.throw(400,'员工不能重复');
      payload={entries:entries.map(e=>{
        if (e.percent && indicator.metric!=='profit') ctx.throw(400,'仅毛利支持百分比');
        return {staffId:String(e.staffId),percent:!!e.percent,value:I.target(ctx,e.value,indicator.metric)};
      })};
      for(const e of payload.entries) await checkStaff(ctx,e,indicator,store,transaction);
    } else {
      const stores = await access(user,d);
      if (!stores.length) ctx.throw(403,'无权维护该模板');
      if (sourceKey) {
        payload=await sourceTargets(ctx,d,stores,sourceKey,transaction);
      } else {
        const old = await M.TaskTemplate.findByPk(id,{transaction});
        if(!old) ctx.throw(404,'请先提取模板');
        payload=old.payload;
        if (storeTargets) {
          if(!Array.isArray(storeTargets)||!storeTargets.length||new Set(storeTargets.map(t=>t.storeId)).size!==storeTargets.length)ctx.throw(400,'门店重复或为空');
          const clean=t=>Object.fromEntries(d.config.metrics.filter(m=>t[m]!=null).map(m=>[m,I.target(ctx,t[m],m)]));
          payload={...payload,companyTargets:clean(companyTargets||{}),storeTargets:storeTargets.map(t=>{
            const values=clean(t);
            if(!stores.some(s=>s.store_id===t.storeId)||!Object.keys(values).length)ctx.throw(400,'门店或目标无效');
            return {storeId:t.storeId,...values};
          })};
        }
      }
    }
    const before=await M.TaskTemplate.findByPk(id,{transaction});
    await recordBusinessAction({businessType:'task_template',businessId:d.definition_id,action:'save',user,transaction,
      detail:{id,before:before?.payload,after:payload,enabled:enabled!==false}});
    await M.TaskTemplate.upsert({template_id:id,definition_id:d.definition_id,cycle,owner:String(user.staffId),
      payload,enabled:enabled!==false,last_key:null,message:null},{transaction});
  });
  ok(ctx,{});
}

async function checkStaff(ctx,e,row,store,transaction) {
  const staff=await M.Staff.findByPk(e.staffId,{transaction});
  if (!staff?.status || staff.is_deleted || staff.distributor_id!==store.distributor_id ||
    (staff.store_id!==store.store_id && String(staff.staff_id)!==String(store.manager_staff_id)) ||
    (!(row.role_codes||[row.role_code]).includes(staff.role_code) &&
      !(row.source==='store' && String(staff.staff_id)===String(store.manager_staff_id)))) ctx.throw(409,store.name+'员工或岗位已变化，请店长更新分解模板');
}

function profitShare(amount, percent) {
  const cents=BigInt(Math.round(Number(amount)*100));
  const points=BigInt(Math.round(Number(percent)*100));
  return Number((cents*points+5000n)/10000n)/100;
}

async function allocate(ctx,rows,stores,transaction) {
  for(const row of rows) {
    await recordBusinessAction({businessType:'operating_task',businessId:row.indicator_id,action:'generate',
      user:ctx.state.user,transaction,detail:{period:row.month_key,store:row.store_id,target:row.target,definition:row.definition_id}});
    const store=stores.find(s=>s.store_id===row.store_id);
    const id=templateId(row.definition_id,parsePeriod(row.month_key).type)+':'+row.store_id+':'+row.metric;
    const rule=await M.TaskTemplate.findByPk(id,{transaction});
    if(!rule?.enabled || !rule.payload.entries.length)continue;
    if(String(rule.owner)!==String(store.manager_staff_id))ctx.throw(409,store.name+'店长已变化，请重新确认模板');
    const manager=await M.Staff.findByPk(rule.owner,{transaction});
    if(!manager?.status||manager.is_deleted)ctx.throw(409,'店长账号已失效');
    for(const e of rule.payload.entries) {
      await checkStaff(ctx,e,row,store,transaction);
      const goal=I.target(ctx,e.percent?profitShare(row.target,e.value):e.value,row.metric);
      await M.MonthlyIndicatorAssignment.create({assignment_id:randomUUID(),indicator_id:row.indicator_id,staff_id:e.staffId,target:goal},{transaction});
    }
  }
}

async function run(user,template,period) {
  const generation={owner:template.owner,id:template.template_id,snapshot:JSON.stringify(template.payload),allocate,count:0};
  const body={...template.payload,definitionId:template.definition_id,monthKey:period.key};
  const ctx={state:{user},request:{body},throw(status,message){throw Object.assign(new Error(message),{status});}};
  await I.create(ctx,null,generation);
  return generation.count;
}

async function generate(ctx) {
  const {id,periodKey}=ctx.request.body;
  const template=await M.TaskTemplate.findByPk(id);
  if(!template?.enabled||!template.payload.storeTargets)ctx.throw(400,'模板未启用');
  let period;
  try {period=parsePeriod(periodKey);} catch {ctx.throw(400,'请选择生成周期');}
  if(period.to<today()||period.type!==template.cycle)ctx.throw(400,'请选择对应的当前或未来周期');
  const d=await M.MonthlyIndicatorDefinition.findByPk(template.definition_id);
  if(!d?.status||!(await access(ctx.state.user,d)).length)ctx.throw(403,'无权使用该模板');
  ok(ctx,{count:await run(ctx.state.user,template,period)});
}

async function actor(id) {
  const staff=await M.Staff.findByPk(id,{include:[{model:M.Role,as:'Roles',through:{attributes:[]},where:{status:1},required:false}]});
  if(!staff?.status||staff.is_deleted)throw new Error('模板维护账号已停用');
  const roles=(staff.Roles||[]).map(r=>String(r.role_code).trim().toLowerCase()).filter(Boolean);
  if(!roles.length)roles.push(String(staff.role_code).toLowerCase());
  const ids=roles.includes('boss')?['*']:await resolveStaffDistributorIds(staff);
  return {staffId:id,roles,roleCode:staff.role_code,distributorId:staff.distributor_id,accessibleDistributorIds:ids,distributorIds:ids};
}

async function tick(){
  const templates=await M.TaskTemplate.findAll({where:{enabled:true}});
  for(const t of templates){
    if(!t.payload.storeTargets)continue;
    const period=taskPeriod(t.cycle);
    if(t.last_key===period.key)continue;
    const where={template_id:t.template_id,updatedAt:t.updatedAt};
    try{
      const count=await run(await actor(t.owner),t,period);
      await M.TaskTemplate.update({last_key:period.key,message:'新增 '+count+' 家，其余已跳过'},{where});
    }catch(error){
      await M.TaskTemplate.update({message:error.status?String(error.message).slice(0,250):'自动生成失败，请检查模板和维护账号'},{where});
      console.error('经营任务生成失败',t.template_id,error.name);
    }
  }
}
function schedule(){
  async function poll(){
    try{await tick();}catch(e){console.error('经营任务调度失败',e.name);}
    finally{setTimeout(poll,60000).unref();}
  }
  poll();
}

async function adjust(ctx) {
  const {definitionId,periodKey,metric,storeIds,percent,preview}=ctx.request.body;
  let period;
  try {period=parsePeriod(periodKey);}catch{ctx.throw(400,'任务周期无效');}
  if(period.to<today() || !Array.isArray(storeIds) || !storeIds.length ||
     !Number.isFinite(percent)||percent<=-100||percent>100000 || Math.abs(percent*100-Math.round(percent*100))>0.001)
    ctx.throw(400,'请核对门店、周期及调整幅度');
  const user=ctx.state.user;
  const changes=await M.sequelize.transaction(async transaction=>{
    const d=await M.MonthlyIndicatorDefinition.findByPk(definitionId,{transaction,lock:transaction.LOCK.UPDATE});
    if(!d || !d.config.metrics.includes(metric))ctx.throw(400,'指标无效');
    const stores=await access(user,d);
    if(storeIds.some(id=>!stores.some(s=>s.store_id===id)))ctx.throw(403,'无权调整所选门店');
    const rows=await M.MonthlyIndicator.findAll({where:{definition_id:definitionId,month_key:periodKey,metric,store_id:storeIds,status:1},
      order:[['indicator_id','ASC']],transaction,lock:transaction.LOCK.UPDATE});
    if(rows.length!==storeIds.length)ctx.throw(409,'部分门店没有有效目标，请刷新');
    const result=rows.map(row=>{
      const before=Number(row.target);
      const next=['management','quantity'].includes(metric)?
        Number((BigInt(before)*BigInt(Math.round((100+percent)*100))+5000n)/10000n):profitShare(before,100+percent);
      return {id:row.indicator_id,store:stores.find(s=>s.store_id===row.store_id).name,before,after:I.target(ctx,next,metric)};
    });
    if(preview!==undefined){
      if(JSON.stringify(preview)!==JSON.stringify(result))ctx.throw(409,'目标已变化，请重新预览');
      for(const [i,row] of rows.entries()){
        await row.update({target:result[i].after},{transaction});
        await recordBusinessAction({businessType:'operating_task',businessId:row.indicator_id,action:'batch_adjust',user,transaction,detail:result[i]});
      }
    }
    return result;
  });
  ok(ctx,changes);
}
module.exports={copy,adjust,save,list,generate,schedule,tick,profitShare};
