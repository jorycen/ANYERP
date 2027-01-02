'use strict';
const {taskPeriod,parsePeriod,today}=require('./taskPeriod');

function monthPeriods(key) {
  const month=parsePeriod(key);
  if(month.type!=='month')throw new RangeError('请选择自然月');
  const weeks=[];
  let week=taskPeriod('week',month.from);
  while(week.from<=month.to){
    weeks.push(week);
    week=taskPeriod('week',new Date(+week.startAt+8*3600000+7*86400000).toISOString().slice(0,10));
  }
  return [...weeks,month,taskPeriod('quarter',month.from),taskPeriod('year',month.from)];
}

function describe(row,p,date=today()){
  const label={week:p.from.slice(5)+' 至 '+p.to.slice(5),month:p.key,quarter:p.key,year:p.from.slice(0,4)+' 年',custom:p.from+' 至 '+p.to}[p.type];
  const status=!row.active?'已停用':p.from>date?'未开始':row.target==null?'无权限':
    row.actual==null?'待核算':Number(row.actual)>=Number(row.target)?'已达标':p.to<date?'未达标':'进行中';
  return {...row,periodKey:p.key,cycle:p.type,periodLabel:label,from:p.from,to:p.to,status};
}

function weeklySummary(rows,month){
  const groups=new Map();
  for(const r of rows){
    if(r.cycle!=='week'||!r.active)continue;
    const key=JSON.stringify([r.definitionId||r.id,r.storeId,r.staffId,r.metric]);
    if(!groups.has(key))groups.set(key,{id:r.id,name:r.name,metric:r.metric,store:r.store,employee:r.employee,
      weeks:[],met:0,total:0,pending:0});
    const g=groups.get(key);
    const counted=r.to.slice(0,7)===month;
    g.weeks.push({...r,counted});
    if(!counted||r.status==='无权限')continue;
    if(r.status==='已达标'||r.status==='未达标'){
      g.total++;
      if(r.status==='已达标')g.met++;
    }else g.pending++;
  }
  return [...groups.values()].map(g=>({...g,summary:g.weeks.every(r=>r.status==='无权限')?'—':
    (g.total?g.met+'/'+g.total:'—')+(g.pending?' · '+g.pending+' 周待定':'')}));
}
module.exports={monthPeriods,describe,weeklySummary};
