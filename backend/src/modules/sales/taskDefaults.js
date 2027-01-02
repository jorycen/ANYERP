'use strict';
const {taskPeriod}=require('./taskPeriod');
const M=require('../../models');
const {recordBusinessAction}=require('../../utils/businessActionLog');
const cycles=['week','month','quarter','year'];

async function saveDefaults(ctx,definition,stores,input,transaction,target) {
  const {definition_id:id,config}=definition;
  const cycle=config.cycle;
  if(!cycles.includes(cycle))ctx.throw(400,'请选择考核周期');
  const allowed=new Set(stores.map(s=>String(s.store_id)));
  const seen=new Set();
  const totals={},allocated={};
  const clean=(values,required)=>{
    const result={};
    for(const metric of config.metrics){
      if(!required && (values?.[metric]==null || values[metric]===''))continue;
      result[metric]=target(ctx,values?.[metric],metric,'默认目标');
    }
    return result;
  };
  if(!Array.isArray(input.storeTargets)||!input.storeTargets.length)ctx.throw(400,'请选择默认分解门店');
  Object.assign(totals,clean(input.companyTargets,true));
  const storeTargets=input.storeTargets.map(item=>{
    const storeId=String(item?.storeId);
    if(!allowed.has(storeId))ctx.throw(403,'无权设置该门店');
    if(seen.has(storeId))ctx.throw(400,'门店重复');
    seen.add(storeId);
    const values=clean(item,false);
    if(!Object.keys(values).length)ctx.throw(400,'每家门店至少填写一个目标');
    for(const [metric,value] of Object.entries(values))allocated[metric]=(allocated[metric]||0)+Math.round(value*100);
    return {storeId,...values};
  });
  for(const metric of config.metrics){
    if(!allocated[metric])ctx.throw(400,'每个考核项至少分解到一家门店');
    allocated[metric]/=100;
  }
  const previous=await M.TaskTemplate.findAll({where:{definition_id:id},transaction,lock:transaction.LOCK.UPDATE});
  const plans=previous.filter(t=>t.payload.storeTargets);
  const active=plans.filter(t=>t.enabled&&t.cycle!==cycle);
  if(active.length && input.replaceCycles!==true)ctx.throw(409,'请先确认替换原循环周期');
  for(const old of active)await old.update({enabled:false},{transaction});
  const current=taskPeriod(cycle);
  const prior=plans.find(t=>t.cycle===cycle);
  const deferred=!!prior || active.length>0;
  const payload={companyTargets:totals,storeTargets,allocated};
  const enabled=input.enabled!==false;
  await M.TaskTemplate.upsert({template_id:id+':'+cycle,definition_id:id,cycle,owner:String(ctx.state.user.staffId),
    enabled,payload,last_key:deferred?current.key:null,message:deferred?'下周期生效':'待首次生成'},{transaction});
  await recordBusinessAction({businessType:'task_template',businessId:id,action:'set_defaults',user:ctx.state.user,transaction,
    detail:{cycle,enabled,before:plans.map(t=>({cycle:t.cycle,payload:t.payload})),after:payload}});
}
module.exports={saveDefaults,cycles};
