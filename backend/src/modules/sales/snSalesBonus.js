// Company-funded SN rewards. External supplier cash rebates deliberately stay separate.
const M = require('../../models');
const { Op, QueryTypes } = require('sequelize');
const { Policy, Award, Batch, Recovery } = require('./snBonusModels');
const R = require('./snBonusRules');
const { generateUUID: uuid } = require('../../utils');
const { recordBusinessAction } = require('../../utils/businessActionLog');
const parse = value => typeof value === 'string' ? JSON.parse(value) : value;
const plain = row => row.toJSON ? row.toJSON() : row;
const locks = transaction => ({ transaction, lock: transaction.LOCK.UPDATE });
const roles = user => Array.isArray(user.roles) ? user.roles : [user.roleCode];
const isBoss = user => roles(user).includes('boss');
async function reimbursementPaid(expense, transaction) {
  if (!expense) return 0;
  if (expense.payable_id) return Number((await require('../finance/settlementAllocation').getActiveSettlementState(expense.payable_id, transaction)).paidAmount || 0);
  return expense.status === 'paid' ? Number(expense.amount) : 0;
}
async function assertRewardPeriodOpen(distributorId, month, transaction) {
  await require('../finance/expenseAccountingController').assertPeriodOpen(distributorId, month, transaction);
  const closed=await M.sequelize.query('SELECT MONTH_KEY FROM T_FINANCIAL_PROFIT_PERIOD WHERE MONTH_KEY=:month FOR UPDATE',
    {replacements:{month},type:QueryTypes.SELECT,transaction});
  if(closed.length)R.fail('公司利润所属月份已锁定，请在开放期间办理',409);
}
function scope(user, storeId) {
  const allowed = (user.accessibleStoreIds || []).map(String);
  if (!allowed.includes('*') && !allowed.includes(String(storeId))) R.fail('无权访问该门店', 403);
}
function payer(user) { if (!isBoss(user) || !user.staffId || !user.name) R.fail('仅老板本人可登记微信垫付发放，请核对员工身份', 403); }
async function audit(user, id, action, detail, transaction) {
  await recordBusinessAction({ businessType: 'sn_sales_bonus', businessId: id, action,
    user, detail, transaction });
}
async function policyScope(ctx, transaction) {
  const user = ctx.state.user;
  if (!roles(user).some(r => ['boss','admin'].includes(r))) R.fail('无权维护SN政策', 403);
  const sn = await M.ProductSn.findByPk(ctx.params.snId, locks(transaction));
  if (!sn || sn.status !== 'in_stock' || Number(sn.is_deleted)) R.fail('仅当前在库SN可以维护政策', 409);
  scope(user, sn.store_id);
  const store = await M.Store.findByPk(sn.store_id, { transaction });
  if (!store?.distributor_id) R.fail('门店缺少经销商');
  if (!isBoss(user) && String(store.distributor_id) !== String(user.distributorId || user.distributor_id)) R.fail('只能维护本经销商SN政策', 403);
  return { sn, store };
}
async function getPolicy(ctx) {
  await M.sequelize.transaction(async transaction => {
    const { sn, store } = await policyScope(ctx, transaction);
    const [special, bonus] = await Promise.all([
      M.SnDistributorPrice.findOne({ where: { sn_id: sn.sn_id, distributor_id: store.distributor_id }, transaction }),
      Policy.findOne({ where: { sn_id: sn.sn_id, distributor_id: store.distributor_id, status: 1 }, transaction })
    ]);
    ctx.body = { code: 0, data: { special: special && plain(special), bonus: bonus && plain(bonus) } };
  });
}
async function setPolicy(ctx) {
  const input = ctx.request.body || {};
  await M.sequelize.transaction(async transaction => {
    const { sn, store } = await policyScope(ctx, transaction);
    const where = { sn_id: sn.sn_id, distributor_id: store.distributor_id };
    const now = new Date(), user = ctx.state.user;
    const previous = {}, next = {};
    let specialChangeId = null;
    if (input.special !== undefined) {
      const current = await M.SnDistributorPrice.findOne({ where, ...locks(transaction) });
      previous.special = current && plain(current);
      const data = input.special.enabled ? {
        special_price: R.amount(input.special.amount), status: 1,
        ...R.windowFields(input.special.start, input.special.end)
      } : { status: 0 };
      Object.assign(data, { remark: String(input.remark || '').slice(0,512), update_user: user.name, update_staff_id: user.staffId, update_time: now });
      let saved = current;
      if (current) await current.update(data, { transaction });
      else if (input.special.enabled) saved = await M.SnDistributorPrice.create({ ...where, ...data, price_id: uuid(), sn_code: sn.sn_code, create_user: user.name, create_staff_id: user.staffId }, { transaction });
      next.special = saved && plain(saved);
      if (saved) await M.SnDistributorPriceChangeLog.create({ change_id: specialChangeId = uuid(), price_id: saved.price_id, ...where,
        sn_code: sn.sn_code, action: input.special.enabled ? 'SET' : 'CANCEL', old_price: previous.special?.special_price,
        new_price: input.special.enabled ? data.special_price : null, remark: data.remark, operator_staff_id: user.staffId, operator_name: user.name }, { transaction });
    }
    if (input.bonus !== undefined) {
      let current = await Policy.findOne({ where: { ...where, status: 1 }, ...locks(transaction) });
      previous.bonus = current && plain(current);
      const earlier = await Award.findAll({ where, ...locks(transaction) });
      if (input.bonus.rearm) {
        if (earlier.some(a => !['cancelled','recovered'].includes(a.status))) R.fail('原奖励尚未取消或追回，不能重新启用再次奖励', 409);
        if (current) await current.update({ status: 0, update_time: now }, { transaction });
        current = null;
      }
      const data = input.bonus.enabled ? { amount: R.amount(input.bonus.amount), status: 1,
        ...R.windowFields(input.bonus.start, input.bonus.end) } : { status: 0 };
      Object.assign(data, { remark: String(input.remark || '').slice(0,512), update_user: user.name, update_time: now });
      if (current) {
        await current.update({ ...data, version: Number(current.version) + 1 }, { transaction });
        next.bonus = plain(current);
      } else if (input.bonus.enabled) {
        // Disabling and enabling must not silently create a second reward for this SN.
        const latest = await Policy.findOne({ where, order: [['create_time','DESC']], ...locks(transaction) });
        if (latest && !input.bonus.rearm) {
          await latest.update({ ...data, version: Number(latest.version) + 1 }, { transaction });
          next.bonus = plain(latest);
        } else next.bonus = plain(await Policy.create({ ...where, ...data, policy_id: uuid(), version: 1, create_time: now }, { transaction }));
      }
    }
    await audit(user, sn.sn_id, 'save_policy', { storeId: sn.store_id, distributorId: store.distributor_id,
      specialChangeId, before: previous, after: next }, transaction);
    ctx.body = { code: 0, data: next, message: '特价及销售红包已保存' };
  });
}
async function freezeOrder(order, transaction) {
  if (!order.archive_time || !['已归档','completed','archived'].includes(order.order_status)) return;
  const store = await M.Store.findByPk(order.store_id, { transaction });
  const items = await M.OrderItem.findAll({ where: { order_id: order.order_id }, transaction });
  const participant = require('./grossProfit').normalizeGrossProfitParticipants(order)[0];
  const staff = participant?.staffId && await M.Staff.findByPk(participant.staffId, { transaction });
  for (const item of items) {
    if (!item.sn_id || Number(item.quantity) !== 1) continue;
    await M.ProductSn.findByPk(item.sn_id, locks(transaction));
    const policy = await Policy.findOne({ where: { sn_id: item.sn_id, distributor_id: store.distributor_id, status: 1 }, ...locks(transaction) });
    if (!policy || !R.active(policy, new Date(order.archive_time))) continue;
    if (await Award.findOne({ where: { policy_id: policy.policy_id }, transaction })) continue;
    const staffValid = staff && Number(staff.status) === 1 && !Number(staff.is_deleted);
    const now = new Date();
    await Award.create({ award_id: uuid(), policy_id: policy.policy_id, sn_id: item.sn_id, sn_code: item.sn_code,
      pn_code: item.pn_code, product_name: item.product_name, order_id: order.order_id, order_no: order.order_no,
      order_item_id: item.item_id, store_id: order.store_id, distributor_id: store.distributor_id,
      staff_id: staffValid ? participant.staffId : null, staff_name: participant?.employeeName || '',
      amount: policy.amount, status: staffValid ? 'pending' : 'needs_review', recovered_amount: 0,
      snapshot_json: { policy: plain(policy), primary: participant, inventory: { snId: item.sn_id, orderItemId: item.item_id } },
      archive_time: order.archive_time, create_time: now, update_time: now }, { transaction });
  }
}
async function syncReturns(orderId, transaction) {
  const awards = await Award.findAll({ where: { order_id: orderId }, ...locks(transaction) });
  if (!awards.length) return;
  const requests = await M.SalesReturnRequest.findAll({ where: { order_id: orderId }, transaction });
  for (const a of awards) {
    const related = [];
    for (const r of requests) if (await M.SalesReturnRequestItem.findOne({ where: { return_id: r.return_id, order_item_id: a.order_item_id }, transaction })) related.push(r);
    const patch = R.returnStatus(a, related);
    if (Object.keys(patch).length) await a.update({ ...patch, update_time: new Date() }, { transaction });
  }
}
async function list(ctx) {
  const user = ctx.state.user, q = ctx.query;
  const where = {}, allowed = (user.accessibleStoreIds || []).map(String);
  if (!allowed.includes('*')) where.store_id = { [Op.in]: allowed };
  if (q.storeId) { scope(user, q.storeId); where.store_id = q.storeId; }
  where.status = q.tab === 'paid' ? { [Op.in]: ['paid','recovery_pending','recovered'] } : { [Op.in]: ['pending','needs_review','paused','cancelled'] };
  if (q.tab === 'paid' && q.recoveryOnly === '1') where.status = 'recovery_pending';
  if (q.keyword) where[Op.or] = ['sn_code','pn_code','product_name','order_no','staff_name'].map(key => ({ [key]: { [Op.like]: `%${String(q.keyword).slice(0,100)}%` } }));
  const page = Math.max(1, parseInt(q.page) || 1), pageSize = Math.min(100, Math.max(1, parseInt(q.pageSize) || 20));
  const { rows, count } = await Award.findAndCountAll({ where, order: [['archive_time','DESC'],['award_id','DESC']], limit: pageSize, offset: (page-1)*pageSize });
  const data = [];
  for (const a of rows) {
    const batch = a.batch_id && await Batch.findByPk(a.batch_id);
    const expense = batch && await M.Expense.findByPk(batch.expense_id);
    data.push({ ...plain(a), snapshot_json: undefined, payer_name: batch?.payer_name || '', paid_date: batch?.paid_date || '',
      expense_id: expense?.expense_id || '', expense_no: expense?.expense_no || '',
      expense_status: expense?.is_deleted ? 'deleted' : expense?.status || '',
      reimbursement_paid: await reimbursementPaid(expense),
      can_register: isBoss(user) && a.status === 'pending',
      can_rebuild: isBoss(user) && String(batch?.payer_staff_id) === String(user.staffId) && Number(a.recovered_amount)<Number(a.amount)
        && (!expense || expense.is_deleted || ['cancelled','canceled'].includes(expense.status)),
      can_recover: (isBoss(user) || roles(user).includes('finance')) && a.status === 'recovery_pending' });
  }
  ctx.body = { code: 0, data: { list: data, pagination: { total: count, page, pageSize } } };
}
async function makeDraft(batch, awards, user, transaction) {
  const store = await M.Store.findByPk(batch.store_id, { transaction });
  const now = new Date(), month = new Date(now.getTime()+8*3600000).toISOString().slice(0,7);
  await assertRewardPeriodOpen(store.distributor_id, month, transaction);
  const total = R.money(awards.reduce((s,a) => s+Number(a.amount)-Number(a.recovered_amount || 0),0));
  if (total <= 0) R.fail('奖励已全部追回，无需报销');
  R.amount(total);
  const type = await M.ExpenseType.findOne({ where: { name: '销售红包奖励', status: 1 }, transaction });
  if (!type) R.fail('销售红包奖励报销类型未启用');
  const id = uuid(), no = 'EXP' + Date.now() + uuid().slice(0,6);
  await M.Expense.create({ expense_id: id, expense_no: no, store_id: store.store_id, distributor_id: store.distributor_id,
    region_id: store.region_id, expense_type_id: type.type_id, expense_type: type.name,
    expense_items_json: JSON.stringify([{ expenseTypeId: type.type_id, expenseType: type.name, amount: total,
      remark: awards.map(a => `${a.order_no} / ${a.sn_code} / ${a.staff_name}`).join('；') }]),
    expense_party: batch.payer_name, amount: total, payment_method: 'PERSONAL_ADVANCE', status: 'draft',
    recipient_snapshot_json: JSON.stringify({ version: 1, mode: 'EMPLOYEE', payeeName: batch.payer_name, description: '支付至申请垫付人员工账户' }),
    accounting_month: month, expense_date: batch.paid_date, attribution_type: 'PRODUCT_SIDE', attribution_method: 'AVERAGE',
    attribution_details_json: JSON.stringify([{ target_type: 'product_side', target_id: 'PRODUCT_SIDE', target_name: '产品端', amount: total }]),
    affects_store_profit: 1, attachment_urls: JSON.stringify(parse(batch.proof_json)),
    related_order_no: 'SNBONUS:' + batch.batch_id,
    applicant_staff_id: batch.payer_staff_id, applicant_name: batch.payer_name, create_user: batch.payer_name,
    source_type: 'expense', source_id: id, source_no: no,
    remark: `销售红包垫付报销（批次${batch.batch_id}），奖励付给主销售，报销付给垫付人。`,
    create_time: now, update_time: now, is_deleted: 0 }, { transaction });
  await batch.update({ expense_id: id }, { transaction });
  return { expenseId: id, expenseNo: no, amount: total };
}
async function register(ctx) {
  const user = ctx.state.user; payer(user);
  const b = ctx.request.body || {}, key = R.requestKey(b.requestKey);
  const ids = [...new Set(b.awardIds || [])].sort();
  if (!ids.length || ids.length > 100 || ids.some(id => !/^[a-f0-9]{32}$/.test(id))) R.fail('请选择1至100条有效红包');
  const paidDate = R.date(b.paidDate);
  const proof = require('../finance/expenseApplication').attachments(b.proofUrls || []);
  const result = await M.sequelize.transaction(async transaction => {
    // Stable order makes repeated/cross-batch selection serialize on the reward rows.
    const rows = await Award.findAll({ where: { award_id: { [Op.in]: ids } }, order: [['award_id','ASC']], ...locks(transaction) });
    if (rows.length !== ids.length) R.fail('部分红包不存在',404);
    for (const a of rows) scope(user,a.store_id);
    if (rows.every(a => a.batch_id)) {
      const batches = await Batch.findAll({ where: { batch_id: { [Op.in]: [...new Set(rows.map(a=>a.batch_id))] } }, transaction });
      if (batches.every(batch=>batch.request_key===key && String(batch.payer_staff_id)===String(user.staffId))) {
        const actual = await Award.findAll({where:{batch_id:{[Op.in]:batches.map(batch=>batch.batch_id)}},transaction});
        if (actual.length !== ids.length || actual.some(a=>!ids.includes(a.award_id))) R.fail('防重复编号对应的原清单不同',409);
        return batches.map(batch => ({batchId:batch.batch_id,expenseId:batch.expense_id,amount:Number(batch.amount),reused:true}));
      }
    }
    const grouped = new Map();
    for (const a of rows) {
      if (a.status !== 'pending' || a.batch_id || !a.staff_id) R.fail(`SN ${a.sn_code}：奖励状态已变化或主销售待核对，请刷新`,409);
      const archiveDay=new Date(new Date(a.archive_time).getTime()+8*3600000).toISOString().slice(0,10);
      if(paidDate<archiveDay)R.fail('实际发放日期不能早于归档日期');
      const staff = await M.Staff.findByPk(a.staff_id,{transaction});
      if (!staff || Number(staff.status)!==1 || Number(staff.is_deleted)) R.fail('主销售已停用，请先核对');
      // Recheck return facts inside the same transaction even if an older UI still says pending.
      const returns = await M.SalesReturnRequest.findAll({where:{order_id:a.order_id,status:{[Op.in]:['pending','approved','completed']}},transaction});
      for (const r of returns) if (await M.SalesReturnRequestItem.findOne({where:{return_id:r.return_id,order_item_id:a.order_item_id},transaction})) R.fail('该SN正在退货或已退货，不能发放',409);
      const group = grouped.get(a.store_id) || []; group.push(a); grouped.set(a.store_id,group);
    }
    const output=[];
    for (const [storeId, awards] of grouped) {
      const duplicate = await Batch.findOne({where:{request_key:key,payer_staff_id:user.staffId,store_id:storeId},transaction});
      if (duplicate) R.fail('该批次编号已经使用，请核对原记录',409);
      const batch = await Batch.create({batch_id:uuid(),request_key:key,payer_staff_id:user.staffId,payer_name:user.name,
        store_id:storeId,amount:R.amount(R.money(awards.reduce((s,a)=>s+Number(a.amount),0))),expense_id:uuid(),paid_date:paidDate,proof_json:proof,create_time:new Date()}, {transaction});
      const draft = await makeDraft(batch,awards,user,transaction);
      for (const a of awards) await a.update({batch_id:batch.batch_id,status:'paid',update_time:new Date()},{transaction});
      await audit(user,batch.batch_id,'register_paid',{awardIds:awards.map(a=>a.award_id),paidDate,proof,...draft},transaction);
      output.push({batchId:batch.batch_id,...draft,items:awards.map(a=>({awardId:a.award_id,snCode:a.sn_code,status:'paid'}))});
    }
    return output;
  });
  ctx.body = {code:0,data:result,message:'已登记发放并生成报销草稿'};
}
async function rebuild(ctx) {
  const user=ctx.state.user; payer(user);
  await M.sequelize.transaction(async transaction=>{
    const batch=await Batch.findByPk(ctx.params.batchId,locks(transaction));
    if(!batch || String(batch.payer_staff_id)!==String(user.staffId))R.fail('只能续办本人垫付报销',403);
    scope(user,batch.store_id);
    const old=await M.Expense.findByPk(batch.expense_id,locks(transaction));
    if(old && !Number(old.is_deleted) && !['cancelled','canceled'].includes(old.status))R.fail('请继续办理原报销单，不能重复生成',409);
    if(old && await reimbursementPaid(old,transaction)>0)R.fail('原单已有实际付款，请核对付款和冲销记录');
    const awards=await Award.findAll({where:{batch_id:batch.batch_id},...locks(transaction)});
    if(awards.some(a=>a.status==='recovery_pending'))R.fail('请先完成退货红包追回');
    const draft=await makeDraft(batch,awards,user,transaction);
    await audit(user,batch.batch_id,'rebuild_expense',draft,transaction);
    ctx.body={code:0,data:draft};
  });
}
async function assertExpense(expense, payload, transaction) {
  if (!String(expense.related_order_no || '').startsWith('SNBONUS:')) return;
  const batch=await Batch.findOne({where:{expense_id:expense.expense_id},transaction});
  if(!batch)R.fail('红包报销缺少发放来源，请先核对',409);
  const awards=await Award.findAll({where:{batch_id:batch.batch_id},transaction});
  if(awards.some(a=>a.status==='recovery_pending'))R.fail('关联红包待追回，请先撤回报销并处理追回',409);
  for (const a of awards.filter(row=>Number(row.recovered_amount)<Number(row.amount))) {
    const requests=await M.SalesReturnRequest.findAll({where:{order_id:a.order_id,status:{[Op.in]:['pending','approved','completed']}},transaction});
    for (const r of requests) if(await M.SalesReturnRequestItem.findOne({where:{return_id:r.return_id,order_item_id:a.order_item_id},transaction}))R.fail('关联SN正在退货或待追回，暂停报销付款',409);
  }
  const expected=R.money(awards.reduce((s,a)=>s+Number(a.amount)-Number(a.recovered_amount || 0),0));
  const data=payload || expense;
  if(payload)payload.related_order_no=expense.related_order_no;
  if(data.prepaid_expense_account_id || Number(data.affects_store_profit)!==1)R.fail('销售红包必须计入产品端费用，不能改为预付账户或不计费用');
  if(Number(data.amount)!==expected || expected<=0 || data.payment_method!=='PERSONAL_ADVANCE' || data.attribution_type!=='PRODUCT_SIDE'
    || String(data.applicant_staff_id)!==String(batch.payer_staff_id) || String(data.store_id)!==String(batch.store_id)) R.fail('销售红包报销金额、产品端归属、门店及垫付人不可更改');
  const recipient=parse(data.recipient_snapshot_json || '{}');
  if(recipient.mode!=='EMPLOYEE' || (recipient.staffId && String(recipient.staffId)!==String(batch.payer_staff_id)) || recipient.payeeName!==batch.payer_name)R.fail('销售红包仅可报销给原垫付人');
  if(parse(data.expense_items_json || '[]').some(i=>i.attribution))R.fail('销售红包不能改为门店分摊');
}
async function recover(ctx) {
  const user=ctx.state.user;
  if(!isBoss(user) && !roles(user).includes('finance'))R.fail('仅老板或财务可登记追回',403);
  const b=ctx.request.body || {}, key=R.requestKey(b.requestKey), amount=R.amount(b.amount), day=R.date(b.recoveryDate);
  const proofs=require('../finance/expenseApplication').attachments(b.proofUrls || []);
  await M.sequelize.transaction(async transaction=>{
    const a=await Award.findByPk(ctx.params.awardId,locks(transaction));
    if(!a)R.fail('红包不存在',404); scope(user,a.store_id);
    const existing=await Recovery.findOne({where:{award_id:a.award_id,request_key:key},transaction});
    if(existing){if(Number(existing.amount)!==amount || existing.destination!==b.destination || String(existing.recovery_date)!==day)R.fail('防重复编号对应的追回金额不同或原登记日期、去向不同',409);ctx.body={code:0,data:plain(existing),reused:true};return;}
    if(a.status!=='recovery_pending' || !a.batch_id)R.fail('该红包无需追回',409);
    if(amount>R.money(Number(a.amount)-Number(a.recovered_amount)))R.fail('追回金额超出未追回余额');
    const batch=await Batch.findByPk(a.batch_id,locks(transaction));
    if(day<String(batch.paid_date))R.fail('追回日期不能早于实际发放日期');
    const expense=await M.Expense.findByPk(batch.expense_id,locks(transaction));
    const settled=await reimbursementPaid(expense, transaction), paid=settled>=Number(expense?.amount || Infinity);
    if(settled>0 && !paid)R.fail('报销部分付款，请财务先按原流程核对处理');
    if(expense && !paid && !Number(expense.is_deleted) && !['draft','withdrawn','rejected','cancelled','canceled'].includes(expense.status))R.fail('报销已提交，请先按原流程撤回后登记追回');
    const destination=paid?'company':'payer';
    if(b.destination!==destination)R.fail(destination==='company'?'已报销，实际追回款须归还公司':'未报销，实际追回款须退还垫付人');
    const month=day.slice(0,7);
    await assertRewardPeriodOpen(a.distributor_id,month,transaction);
    const saved=await Recovery.create({recovery_id:uuid(),request_key:key,award_id:a.award_id,batch_id:batch.batch_id,
      store_id:a.store_id,amount,destination,recovery_date:day,accounting_month:month,expense_id:paid?expense.expense_id:null,
      proof_json:proofs,operator_id:user.staffId,operator_name:user.name,create_time:new Date()},{transaction});
    const recovered=R.money(Number(a.recovered_amount)+amount);
    await a.update({recovered_amount:recovered,status:recovered===Number(a.amount)?'recovered':'recovery_pending',update_time:new Date()},{transaction});
    if(expense && !paid && !Number(expense.is_deleted)) {
      const rows=await Award.findAll({where:{batch_id:batch.batch_id},transaction});
      const total=R.money(rows.reduce((s,r)=>s+Number(r.amount)-Number(r.recovered_amount),0));
      const items=parse(expense.expense_items_json || '[]');
      if(total===0)await expense.update({is_deleted:1,update_time:new Date()},{transaction});
      else await expense.update({amount:total,expense_items_json:JSON.stringify([{...items[0],amount:total}]),
        attribution_details_json:JSON.stringify([{target_type:'product_side',target_id:'PRODUCT_SIDE',target_name:'产品端',amount:total}]),update_time:new Date()},{transaction});
    }
    await audit(user,a.award_id,'record_recovery',{...plain(saved),remaining:R.money(Number(a.amount)-recovered)},transaction);
    ctx.body={code:0,data:plain(saved),message:'已登记实际追回'};
  });
}
module.exports={getPolicy,setPolicy,freezeOrder,syncReturns,list,register,rebuild,recover,assertExpense};
