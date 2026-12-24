const test=require('node:test'),assert=require('node:assert/strict');
const {project,load}=require('../src/modules/inventory/snPolicyTrace');
const {ensure}=require('../src/modules/inventory/snPolicySchema');
const sn={sn_id:'one',sn_code:'same-code',store_id:'S',distributor_id:'D'};
const boss={roles:['boss']};
const action=(patch={})=>({log_id:'a',business_id:'one',actor_name:'操作员',create_time:'2026-12-24 12:00:00',detail_json:JSON.stringify({storeId:'S',distributorId:'D',specialChangeId:'price-a',before:{special:{status:1,special_price:900,effective_start:'2026-12-01 00:00:00',effective_end:'2026-12-30 23:59:59'},bonus:null},after:{special:{status:1,special_price:800},bonus:{status:1,amount:100,remark:'测试备注'}}}),...patch});
test('跟踪展示特价及红包前后金额、长期有效期、操作人，关联旧价格流水仅显示一次',()=>{
 const events=project({user:boss,sn,actions:[action()],priceLogs:[{sn_id:'one',change_id:'price-a',new_price:800}]});
 assert.deepEqual(events.map(e=>e.label),['调整特价','设置销售红包']);
 assert.match(events[0].description,/900.00.*2026-12-01.*800.00.*长期生效/);
 assert.match(events[1].description,/100.00.*测试备注/);assert.equal(events[1].user,'操作员');
});
test('取消及调整有效期也形成跟踪，未发生变动不重复生成展示事件',()=>{
 const detail={storeId:'S',distributorId:'D',before:{bonus:{status:1,amount:100}},after:{bonus:{status:0,amount:100}}};
 let events=project({user:boss,sn,actions:[action({detail_json:detail})]});assert.equal(events[0].label,'取消销售红包');
 detail.after.bonus={status:1,amount:100,effective_start:'2026-12-24 00:00:00',effective_end:'2026-12-25 00:00:00'};
 events=project({user:boss,sn,actions:[action({detail_json:detail})]});assert.equal(events[0].label,'调整销售红包');
 detail.after=detail.before;assert.equal(project({user:boss,sn,actions:[action({detail_json:detail})]}).length,0);
 detail.before={bonus:{status:1,amount:100,policy_id:'old'}};detail.after={bonus:{status:1,amount:100,policy_id:'new'}};
 assert.equal(project({user:boss,sn,actions:[action({detail_json:detail})]})[0].label,'重新启用销售红包');
});
test('相同SN文本的其他库存身份不串记录，旧价格流水仍可追查',()=>{
 const events=project({user:boss,sn,actions:[action({business_id:'two'})],priceLogs:[{sn_id:'two',change_id:'x'},{sn_id:'one',change_id:'old',action:'CANCEL',old_price:123,new_price:null}]});
 assert.equal(events.length,1);assert.equal(events[0].label,'取消特价');assert.match(events[0].description,/123.00.*未启用/);
});
test('管理员仅本经销商及授权门店展示明细，普通角色隐藏金额、备注和操作人',()=>{
 const input={sn,actions:[action()]};
 assert.equal(project({...input,user:{roles:['admin'],distributorId:'D',accessibleStoreIds:['S']}})[0].user,'操作员');
 for(const user of [{roles:['staff'],accessibleStoreIds:['S']},{roles:['admin'],distributorId:'other',accessibleStoreIds:['S']}]){
  const summary=project({...input,user});assert.equal(summary.length,2);assert.doesNotMatch(JSON.stringify(summary),/操作员|测试备注|900|800|100\.00/);
 }
 assert.equal(project({...input,user:{roles:['admin'],distributorId:'D',accessibleStoreIds:['other']}}).length,0);
 const other=action({detail_json:{distributorId:'other',storeId:'S',after:{bonus:{status:1,amount:999}}}});
 assert.equal(project({sn,user:{roles:['staff'],accessibleStoreIds:['S']},actions:[other]}).length,0);
});
test('加载政策跟踪仅按稳定SN ID查询，兼容MySQL大写字段',async()=>{
 const queries=[];const db={async query(sql,opts){queries.push(sql);assert.deepEqual(opts.replacements,{snId:'one'});return sql.includes('CHANGE_LOG')?[{SN_ID:'one',CHANGE_ID:'old',NEW_PRICE:200,ACTION:'SET'}]:[];}};
 const events=await load(db,boss,sn);assert.equal(queries.length,2);assert.equal(events[0].label,'设置特价');
 assert.match(events[0].description,/200.00/);assert.deepEqual(await load(db,boss,null),[]);
});
test('已有非空有效期迁移为可空且幂等，不修改任何历史业务行',async()=>{
 let nullable='NO',alters=0;const db={async query(sql){if(sql.startsWith('ALTER')){alters++;nullable='YES';return;}
 assert.match(sql,/information_schema/);return ['EFFECTIVE_START','EFFECTIVE_END'].map(COLUMN_NAME=>({COLUMN_NAME,IS_NULLABLE:nullable}));}};
 await ensure(db);await ensure(db);assert.equal(alters,1);
});
test('迁移缺字段、DDL失败或未生效均明确报错',async()=>{
 await assert.rejects(ensure({query:async()=>[]}),/字段缺失/);
 const fields=[{IS_NULLABLE:'NO'},{IS_NULLABLE:'NO'}];
 await assert.rejects(ensure({query:async sql=>{if(sql.startsWith('ALTER'))throw Error('DDL denied');return fields;}}),/DDL denied/);
 await assert.rejects(ensure({query:async()=>fields}),/迁移未完成/);
});
