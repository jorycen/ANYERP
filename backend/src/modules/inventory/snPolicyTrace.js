// Policy changes belong to the same stable SN identity as stock movements.
const { QueryTypes } = require('sequelize');
const roles = user => Array.isArray(user.roles) ? user.roles : String(user.roleCode || '').split(',');
const read = value => { try { return typeof value === 'string' ? JSON.parse(value) : value || {}; } catch { return {}; } };
function time(value) {
  if (!value) return '';
  const input = typeof value === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value) ? value.replace(' ','T') + '+08:00' : value;
  const date = new Date(input);
  return Number.isFinite(date.getTime()) ? new Date(date.getTime()+8*3600000).toISOString().slice(0,19).replace('T',' ') : '未记录';
}
function state(row, kind) {
  if (!row || Number(row.status) !== 1) return '未启用';
  const amount = Number(kind === 'special' ? row.special_price : row.amount);
  const window = !row.effective_start && !row.effective_end ? '长期生效' : `${time(row.effective_start) || '未记录'} 至 ${time(row.effective_end) || '未记录'}`;
  return `¥${Number.isFinite(amount) ? amount.toFixed(2) : '待核对'}（${window}）`;
}
function project({ user, sn, priceLogs = [], actions = [] }) {
  const output=[], linked=new Set(), boss=roles(user).includes('boss');
  const allowed=(user.accessibleStoreIds || []).map(String);
  function visible(distributorId, storeId) {
    return boss || (distributorId && String(distributorId)===String(sn.distributor_id)
      && (allowed.includes('*') || allowed.includes(String(storeId || sn.store_id))));
  }
  function full(distributorId) {
    return boss || (roles(user).includes('admin') && String(distributorId)===String(user.distributorId || user.distributor_id));
  }
  for (const log of actions) {
    if (String(log.business_id)!==String(sn.sn_id)) continue;
    const detail=read(log.detail_json),before=detail.before || {},after=detail.after || {};
    const dealer=detail.distributorId || after.bonus?.distributor_id || after.special?.distributor_id || before.bonus?.distributor_id || before.special?.distributor_id;
    if(!visible(dealer,detail.storeId))continue;
    if(detail.specialChangeId)linked.add(String(detail.specialChangeId));
    for(const kind of ['special','bonus']) {
      if(!(kind in after))continue;
      const a=state(before[kind],kind),b=state(after[kind],kind);
      const note=String(after[kind]?.remark || '');
      const rearmed=kind==='bonus' && before[kind]?.policy_id && after[kind]?.policy_id && before[kind].policy_id!==after[kind].policy_id;
      if(a===b && String(before[kind]?.remark || '')===note && !rearmed)continue;
      const name=kind==='special'?'特价':'销售红包';
      const label=rearmed?`重新启用${name}`:b==='未启用'?`取消${name}`:a==='未启用'?`设置${name}`:`调整${name}`;
      const event={id:`policy-${log.log_id}-${kind}`,type:'sales_policy',label,time:log.create_time,can_view_order:false};
      output.push(full(dealer)?{...event,description:`${a} → ${b}${note?'；备注：'+note:''}`,user:log.actor_name || '-'}:{type:event.type,label,time:event.time,can_view_order:false,description:'政策变更'});
    }
  }
  for(const log of priceLogs) {
    if(String(log.sn_id)!==String(sn.sn_id) || linked.has(String(log.change_id)) || !visible(log.distributor_id,sn.store_id))continue;
    const label=log.action==='CANCEL'?'取消特价':log.action==='UPDATE'?'调整特价':'设置特价';
    const event={id:`price-${log.change_id}`,type:'sales_policy',label,time:log.create_time,can_view_order:false};
    const price=value=>value==null?'未启用':`¥${Number(value).toFixed(2)}`;
    output.push(full(log.distributor_id)?{...event,description:`${price(log.old_price)} → ${price(log.new_price)}${log.remark?'；备注：'+log.remark:''}`,user:log.operator_name || '-'}:{type:event.type,label,time:event.time,can_view_order:false,description:'政策变更'});
  }
  return output;
}
async function load(db, user, sn) {
  if(!sn?.sn_id)return [];
  const opts={replacements:{snId:sn.sn_id},type:QueryTypes.SELECT};
  const [priceLogs,actions]=await Promise.all([
    db.query('SELECT * FROM T_SN_DISTRIBUTOR_PRICE_CHANGE_LOG WHERE BINARY SN_ID=BINARY :snId ORDER BY CREATE_TIME ASC,CHANGE_ID ASC',opts),
    db.query("SELECT LOG_ID AS log_id,BUSINESS_ID AS business_id,DETAIL_JSON AS detail_json,ACTOR_NAME AS actor_name,CREATE_TIME AS create_time FROM T_BUSINESS_ACTION_LOG WHERE BUSINESS_TYPE='sn_sales_bonus' AND ACTION='save_policy' AND BINARY BUSINESS_ID=BINARY :snId ORDER BY CREATE_TIME ASC,LOG_ID ASC",opts)
  ]);
  // Some MySQL deployments return column names in their original uppercase spelling for SELECT *.
  const normalized=priceLogs.map(row=>Object.fromEntries(Object.entries(row).map(([key,value])=>[key.toLowerCase(),value])));
  return project({user,sn,priceLogs:normalized,actions});
}
module.exports={project,load};
