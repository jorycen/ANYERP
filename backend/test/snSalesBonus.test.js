const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const {Op}=require('sequelize');
const R=require('../src/modules/sales/snBonusRules');
const id=n=>String(n).padStart(32,'0');
const day=new Date(Date.now()+8*3600000).toISOString().slice(0,10);
const asDate=s=>new Date(s+'T00:00:00+08:00');
function fixture() {
  let serial=100;
  const tables={};
  function matches(row,where={}) { return Reflect.ownKeys(where).every(k=>{
    if(k===Op.or)return where[k].some(part=>matches(row,part));
    if(k===Op.and)return where[k].every(part=>matches(row,part));
    const v=where[k];if(v && typeof v==='object' && !(v instanceof Date))return Reflect.ownKeys(v).every(op=>op===Op.in?v[op].map(String).includes(String(row[k])):op===Op.notIn?!v[op].map(String).includes(String(row[k])):op===Op.lte?row[k]<=v[op]:op===Op.gte?row[k]>=v[op]:false);
    return String(row[k])===String(v);
  }); }
  function model(name,pk){
    const state=tables[name]=[];
    const wrap=data=>data && Object.assign(data,{async update(p){Object.assign(this,p);return this;},toJSON(){return Object.fromEntries(Object.entries(this).filter(([,v])=>typeof v!=='function'));}});
    return {state,async create(data){const value=wrap({...data});state.push(value);return value;},async findByPk(key){return state.find(row=>String(row[pk])===String(key)) || null;},
      async findAll({where}={}){return state.filter(row=>matches(row,where));},async findOne(opts){return (await this.findAll(opts))[0] || null;},
      async findAndCountAll(opts){const rows=await this.findAll(opts);return {rows:rows.slice(opts.offset,opts.offset+opts.limit),count:rows.length};}};
  }
  const names={Policy:'policy_id',Award:'award_id',Batch:'batch_id',Recovery:'recovery_id',Store:'store_id',ProductSn:'sn_id',OrderItem:'item_id',Staff:'staff_id',Expense:'expense_id',ExpenseType:'type_id',SalesReturnRequest:'return_id',SalesReturnRequestItem:'id',SnDistributorPrice:'price_id',SnDistributorPriceChangeLog:'change_id'};
  const models=Object.fromEntries(Object.entries(names).map(([name,pk])=>[name,model(name,pk)]));
  const tx={LOCK:{UPDATE:'UPDATE'}};
  const M={...models,sequelize:{async query(){return f.financialClosed ? [{MONTH_KEY:day.slice(0,7)}] : [];},async transaction(fn){
    const saved=Object.fromEntries(Object.entries(tables).map(([name,rows])=>[name,JSON.parse(JSON.stringify(rows))]));
    try{return await fn(tx);}catch(error){for(const [name,rows] of Object.entries(saved)){tables[name].splice(0);for(const row of rows)await models[name].create(row);}throw error;}
  }}};
  const logs=[];
  const dependencies={
    '../../models':M,'sequelize':{Op,QueryTypes:{SELECT:'SELECT'}},'./snBonusModels':models,'./snBonusRules':R,
    '../../utils':{generateUUID:()=>id(++serial)},'../../utils/businessActionLog':{async recordBusinessAction(row){logs.push(row);}},
    './grossProfit':{normalizeGrossProfitParticipants:order=>[{staffId:order.create_staff_id,employeeName:order.create_user,participantRole:'primary'}]},
    '../finance/expenseApplication':{attachments:values=>{if(!Array.isArray(values)||!values.length)R.fail('缺少凭证');return values;}},
    '../finance/expenseAccountingController':{async assertPeriodOpen(){if(f.closed)R.fail('月份已关闭',409);}}
  };
  const sandbox={require:name=>{if(!(name in dependencies))throw Error('Unexpected dependency '+name);return dependencies[name];},module:{exports:{}},console,Date};
  vm.runInNewContext(fs.readFileSync(require.resolve('../src/modules/sales/snSalesBonus'),'utf8'),sandbox);
  const f={...models,api:sandbox.module.exports,logs,closed:false,user:{roles:['boss'],staffId:'1',name:'垫付人',accessibleStoreIds:['S']},
    ctx(body={},params={},query={}){return {state:{user:this.user},request:{body},params,query};},
    async seed(){await models.Store.create({store_id:'S',distributor_id:'D'});await models.Staff.create({staff_id:'2',name:'主销售',status:1,is_deleted:0});await models.ExpenseType.create({type_id:'T',name:'销售红包奖励',status:1});
      await models.Award.create({award_id:id(1),policy_id:'P',sn_id:'SN',sn_code:'SN01',order_id:'O',order_no:'ORD01',order_item_id:1,store_id:'S',distributor_id:'D',staff_id:'2',staff_name:'主销售',amount:100,status:'pending',recovered_amount:0,archive_time:asDate(day)});return this;},
    pay(ids=[id(1)],key='request-0001'){return this.ctx({awardIds:ids,requestKey:key,paidDate:day,proofUrls:[{url:'/uploads/proof.png',name:'proof.png'}]});},
    recover(amount=100,key='recover-0001',destination='payer'){return this.ctx({amount,requestKey:key,recoveryDate:day,destination,proofUrls:[{url:'/uploads/refund.png',name:'refund.png'}]},{awardId:id(1)});}
  };
  return f;
}

test('北京时间有效期边界、旧长期特价、独立有效期及金额输入',()=>{
  const row={status:1,...R.windowFields('2026-12-24 00:00:00','2026-12-24 23:59:59')};
  assert(R.active(row,new Date('2026-12-23T16:00:00Z')));assert(R.active(row,new Date('2026-12-24T15:59:59Z')));
  assert(!R.active(row,new Date('2026-12-24T16:00:00Z')));assert(!R.active(row,new Date('2026-12-23T15:59:59Z')));
  assert(R.active({status:1}));assert(!R.active({...row,status:0}));
  for(const n of [0,-1,'',true,Infinity,'bad',1.001])assert.throws(()=>R.amount(n));
  assert.equal(R.amount('0.01'),0.01);assert.throws(()=>R.windowFields('2026-02-30 00:00:00','2026-03-01 00:00:00'));
  assert.throws(()=>R.date('2026-99-99'));assert.throws(()=>R.windowFields('2026-12-25 00:00:00','2026-12-24 00:00:00'));
});

test('实际发放一次生成产品端垫付报销草稿，受奖人与报销人分离',async()=>{
  const f=await fixture().seed(),ctx=f.pay();await f.api.register(ctx);
  assert.equal(f.Expense.state.length,1);const e=f.Expense.state[0];
  assert.equal(e.status,'draft');assert.equal(e.amount,100);assert.equal(e.attribution_type,'PRODUCT_SIDE');
  assert.equal(e.applicant_staff_id,'1');assert.equal(JSON.parse(e.recipient_snapshot_json).payeeName,'垫付人');
  assert.equal(f.Award.state[0].staff_id,'2');assert.equal(f.Award.state[0].status,'paid');assert.equal(f.logs[0].action,'register_paid');
  await f.api.register(f.pay());assert.equal(f.Expense.state.length,1);assert.equal(f.Batch.state.length,1);
  await assert.rejects(f.api.register(f.pay([id(1)],'different-request')),/状态已变化/);
});

test('批量登记按来源门店拆分，任一项无权限时事务不创建任何发放或报销',async()=>{
  const f=await fixture().seed();await f.Store.create({store_id:'S2',distributor_id:'D'});
  await f.Award.create({...f.Award.state[0].toJSON(),award_id:id(2),store_id:'S2'});
  await assert.rejects(f.api.register(f.pay([id(1),id(2)])),/无权/);assert.equal(f.Expense.state.length,0);
  f.user.accessibleStoreIds.push('S2');await f.api.register(f.pay([id(1),id(2)]));
  assert.equal(f.Batch.state.length,2);assert.equal(f.Expense.state.length,2);
  assert.equal(f.Expense.state.reduce((s,e)=>s+e.amount,0),200);
});

test('归档时冻结政策与主销售，重复归档不二次奖励；无主销售不猜测',async()=>{
  const f=fixture();await f.seed();f.Award.state.splice(0);
  await f.ProductSn.create({sn_id:'SN',status:'in_stock'});
  await f.Policy.create({policy_id:'P',sn_id:'SN',distributor_id:'D',status:1,amount:100,effective_start:asDate(day),effective_end:new Date(asDate(day).getTime()+86399000)});
  await f.OrderItem.create({item_id:1,order_id:'O',sn_id:'SN',sn_code:'SN01',quantity:1,product_name:'电脑'});
  const order={order_id:'O',order_no:'ORD01',store_id:'S',order_status:'已归档',archive_time:asDate(day),create_staff_id:'2',create_user:'主销售'};
  await f.api.freezeOrder(order,{LOCK:{UPDATE:'UPDATE'}});await f.api.freezeOrder(order,{LOCK:{UPDATE:'UPDATE'}});
  assert.equal(f.Award.state.length,1);assert.equal(f.Award.state[0].amount,100);
  f.Award.state.splice(0);order.create_staff_id=null;await f.api.freezeOrder(order,{LOCK:{UPDATE:'UPDATE'}});
  assert.equal(f.Award.state[0].status,'needs_review');assert.equal(f.Award.state[0].staff_id,null);
});

test('策略过期不奖励，未归档草稿不产生红包',async()=>{
  const f=await fixture().seed();f.Award.state.splice(0);
  await f.OrderItem.create({item_id:1,order_id:'O',sn_id:'SN',quantity:1});
  await f.Policy.create({policy_id:'P',sn_id:'SN',distributor_id:'D',status:1,amount:100,effective_end:new Date(asDate(day).getTime()-1)});
  const order={order_id:'O',store_id:'S',order_status:'未归档',archive_time:null};
  await f.api.freezeOrder(order,{});assert.equal(f.Award.state.length,0);
  await f.api.freezeOrder({...order,order_status:'已归档',archive_time:asDate(day)}, {LOCK:{UPDATE:'UPDATE'}});assert.equal(f.Award.state.length,0);
});

test('退货申请暂停，驳回恢复原资格，正式退货未发取消已发待追回',async()=>{
  const f=await fixture().seed();const tx={LOCK:{UPDATE:'UPDATE'}};
  await f.SalesReturnRequest.create({return_id:'R',order_id:'O',status:'pending'});
  await f.SalesReturnRequestItem.create({id:1,return_id:'R',order_item_id:1});
  await f.api.syncReturns('O',tx);assert.equal(f.Award.state[0].status,'paused');
  await assert.rejects(f.api.register(f.pay()),/状态/);
  f.SalesReturnRequest.state[0].status='rejected';await f.api.syncReturns('O',tx);assert.equal(f.Award.state[0].status,'pending');
  f.SalesReturnRequest.state[0].status='completed';await f.api.syncReturns('O',tx);assert.equal(f.Award.state[0].status,'cancelled');
  f.Award.state[0].batch_id='B';await f.api.syncReturns('O',tx);assert.equal(f.Award.state[0].status,'recovery_pending');
});

test('旧列表绕过暂停状态也不能在退货中登记发放',async()=>{
  const f=await fixture().seed();await f.SalesReturnRequest.create({return_id:'R',order_id:'O',status:'pending'});
  await f.SalesReturnRequestItem.create({id:1,return_id:'R',order_item_id:1});
  await assert.rejects(f.api.register(f.pay()),/正在退货/);assert.equal(f.Expense.state.length,0);
});

test('未报销实际追回退还垫付人，按净额调整草稿，重复请求只登记一次',async()=>{
  const f=await fixture().seed();await f.api.register(f.pay());f.Award.state[0].status='recovery_pending';
  await f.api.recover(f.recover(30));assert.equal(f.Expense.state[0].amount,70);assert.equal(f.Recovery.state[0].destination,'payer');
  await f.api.recover(f.recover(30));assert.equal(f.Recovery.state.length,1);
  await assert.rejects(f.api.recover(f.recover(31)),/金额不同/);
  await f.api.recover(f.recover(70,'recover-0002'));assert.equal(f.Expense.state[0].is_deleted,1);assert.equal(f.Award.state[0].status,'recovered');
});

test('已提交报销须先撤回，不能直接改写；已报销追回归还公司且保留原单',async()=>{
  const f=await fixture().seed();await f.api.register(f.pay());f.Award.state[0].status='recovery_pending';
  f.Expense.state[0].status='pending_approval';await assert.rejects(f.api.recover(f.recover()),/先按原流程撤回/);
  assert.equal(f.Recovery.state.length,0);assert.equal(f.Expense.state[0].amount,100);
  f.Expense.state[0].status='paid';f.Expense.state[0].settled_amount=100;
  await assert.rejects(f.api.recover(f.recover()),/归还公司/);
  await f.api.recover(f.recover(100,'recover-company','company'));
  assert.equal(f.Expense.state[0].amount,100);assert.equal(f.Expense.state[0].status,'paid');assert.equal(f.Recovery.state[0].expense_id,f.Expense.state[0].expense_id);
});

test('报销金额、受款人、产品端归属和原付款事实锁定，退货中不能通过审批付款',async()=>{
  const f=await fixture().seed();await f.api.register(f.pay());const e=f.Expense.state[0];await f.api.assertExpense(e,null,{});
  for(const patch of [{amount:99},{attribution_type:'STORE'},{payment_method:'CORPORATE'},{recipient_snapshot_json:JSON.stringify({mode:'EMPLOYEE',staffId:'2',payeeName:'主销售'})}]){
    await assert.rejects(f.api.assertExpense(e,{...e.toJSON(),...patch},{}));
  }
  f.Award.state[0].status='recovery_pending';await assert.rejects(f.api.assertExpense(e,null,{}),/待追回/);
  await f.api.assertExpense({expense_id:'normal'},null,{});
});

test('删除报销草稿不抹去发放事实，续办只生成一个有效草稿且不可冒领',async()=>{
  const f=await fixture().seed();await f.api.register(f.pay());const batch=f.Batch.state[0];
  await assert.rejects(f.api.rebuild(f.ctx({},{batchId:batch.batch_id})),/继续办理原/);
  f.Expense.state[0].is_deleted=1;await f.api.rebuild(f.ctx({},{batchId:batch.batch_id}));
  assert.equal(f.Award.state[0].status,'paid');assert.equal(f.Batch.state.length,1);assert.equal(f.Expense.state.length,2);
  await assert.rejects(f.api.rebuild(f.ctx({},{batchId:batch.batch_id})),/不能重复生成/);
});

test('锁期、非老板登记、缺凭证和主销售停用均失败且不产生草稿',async()=>{
  const f=await fixture().seed();f.closed=true;await assert.rejects(f.api.register(f.pay()),/关闭/);assert.equal(f.Expense.state.length,0);
  f.closed=false;f.user.roles=['finance'];await assert.rejects(f.api.register(f.pay()),/老板本人/);
  f.user.roles=['boss'];const ctx=f.pay();ctx.request.body.proofUrls=[];await assert.rejects(f.api.register(ctx),/凭证/);
  f.Staff.state[0].status=0;await assert.rejects(f.api.register(f.pay()),/停用/);
});

test('重新设置不会自动二次奖励，明确再次启用前原奖励须追回',async()=>{
  const f=await fixture().seed();await f.ProductSn.create({sn_id:'SN',sn_code:'SN01',store_id:'S',status:'in_stock'});
  await f.Policy.create({policy_id:'P',sn_id:'SN',distributor_id:'D',status:1,version:1,create_time:new Date()});
  const input={bonus:{enabled:true,amount:200,start:day+' 00:00:00',end:day+' 23:59:59'}};
  await f.api.setPolicy(f.ctx(input,{snId:'SN'}));assert.equal(f.Policy.state.length,1);assert.equal(f.Policy.state[0].policy_id,'P');
  await assert.rejects(f.api.setPolicy(f.ctx({bonus:{...input.bonus,rearm:true}},{snId:'SN'})),/尚未取消或追回/);
  f.Award.state[0].status='recovered';f.Award.state[0].recovered_amount=100;
  await f.api.setPolicy(f.ctx({bonus:{...input.bonus,rearm:true}},{snId:'SN'}));assert.equal(f.Policy.state.length,2);
});

test('追回产品端费用在追回期间独立抵减，原已付款费用不重写',async()=>{
  const source=fs.readFileSync(require.resolve('../src/modules/finance/expenseCostAllocation'),'utf8');
  let expenseReads=0;
  const query=async sql=>{
    if(sql.includes('T_SN_SALES_BONUS_RECOVERY'))return [{recoveryId:'R',storeId:'S',amount:30,recoveryDate:'2026-12-24',accountingMonth:'2026-12',originalExpenseId:'E'}];
    if(sql.includes('FROM T_EXPENSE e')){expenseReads++;return [{expenseId:'E',amount:100,sourceStoreId:'S',distributorId:'D',attributionType:'PRODUCT_SIDE',expenseType:'销售红包奖励'}];}
    return [{storeId:'S',storeName:'一店',distributorId:'D'}];
  };
  const sandbox={module:{exports:{}},require:name=>{
    if(name==='sequelize')return {QueryTypes:{SELECT:'SELECT'}};
    if(name==='../../models')return {sequelize:{query}};
    return require('../src/modules/finance/'+name.replace('./',''));
  }};
  vm.runInNewContext(source,sandbox);
  const result=await sandbox.module.exports.summarizeAllocatedExpenses({storeIds:['S'],startDate:'2026-12-01',endDate:'2026-12-31'});
  assert.equal(result.productAmount,70);assert.equal(result.amount,0);assert.equal(expenseReads,1);
  assert.equal(result.entries[1].amount,-30);assert.equal(result.entries[1].originalExpenseId,'E');
});


test('已纳入结算但未付款不能误判公司已经报销',async()=>{
  const f=await fixture().seed();await f.api.register(f.pay());f.Award.state[0].status='recovery_pending';
  f.Expense.state[0].status='pending_payment';f.Expense.state[0].settled_amount=100;
  await assert.rejects(f.api.recover(f.recover(100,'recover-unpaid','company')),/先按原流程撤回/);
  assert.equal(f.Recovery.state.length,0);
});

test('真实主销售解析使用主销售编号，不取经手人或辅助销售',()=>{
  const {normalizeGrossProfitParticipants}=require('../src/modules/sales/grossProfit');
  const participants=normalizeGrossProfitParticipants({create_staff_id:2,create_user:'主销售',operator_staff_id:1,operator_name:'经手人',auxiliary_sales_list:[{staffId:3,name:'辅助销售'}]});
  assert.equal(participants[0].staffId,'2');assert.equal(participants[0].participantRole,'primary');
});


test('公司利润锁期也阻断发放关联草稿与追回入账，不只检查费用锁期',async()=>{
  const f=await fixture().seed();f.financialClosed=true;
  await assert.rejects(f.api.register(f.pay()),/公司利润.*锁定/);assert.equal(f.Expense.state.length,0);
  f.financialClosed=false;await f.api.register(f.pay());f.Award.state[0].status='recovery_pending';
  f.financialClosed=true;await assert.rejects(f.api.recover(f.recover()),/公司利润.*锁定/);assert.equal(f.Recovery.state.length,0);
});

test('新特价及红包有效期留空长期生效，清空已有有效期保留金额及跟踪快照',async()=>{
 const f=await fixture().seed();await f.ProductSn.create({sn_id:'SN',sn_code:'SN01',store_id:'S',status:'in_stock'});
 const input={special:{enabled:true,amount:800},bonus:{enabled:true,amount:100}};
 await f.api.setPolicy(f.ctx(input,{snId:'SN'}));
 for(const row of [f.SnDistributorPrice.state[0],f.Policy.state[0]]){assert.equal(row.effective_start,null);assert.equal(row.effective_end,null);assert(R.active(row,new Date('2040-01-01')));}
 assert.equal(f.logs[0].detail.specialChangeId,f.SnDistributorPriceChangeLog.state[0].change_id);
 await f.api.setPolicy(f.ctx({special:{...input.special,start:day+' 00:00:00',end:day+' 23:59:59'},bonus:{...input.bonus,start:day+' 00:00:00',end:day+' 23:59:59'}},{snId:'SN'}));
 await f.api.setPolicy(f.ctx(input,{snId:'SN'}));
 assert(f.logs[2].detail.before.bonus.effective_start);assert.equal(f.logs[2].detail.after.bonus.effective_start,null);
 assert.equal(f.Policy.state[0].amount,100);assert.equal(f.SnDistributorPrice.state[0].effective_start,null);
 const before=JSON.stringify(f.Policy.state);await assert.rejects(f.api.setPolicy(f.ctx({bonus:{enabled:true,amount:150,start:day+' 00:00:00'}},{snId:'SN'})),/完整有效期/);assert.equal(JSON.stringify(f.Policy.state),before);
});
