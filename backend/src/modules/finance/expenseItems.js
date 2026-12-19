const { expandExpenseRows, monthsBetween, scheduleFields, assertScheduleOpen } = require('./expenseAmortization');
function read(value) {
  if (typeof value === 'string') value = JSON.parse(value || '[]');
  if (!Array.isArray(value)) throw Object.assign(new Error('费用明细格式无效'), {status:400});
  return value;
}
function display(row) {
  const items=read(row.expense_items_json || '[]');
  return items.length ? items.map(item => ({
    ...item,
    attributionSummary: item.attribution ? `${item.attribution.startMonth} 至 ${item.attribution.endMonth} · ${item.attribution.stores.map(store => `${store.target_name} ¥${Number(store.amount).toFixed(2)}`).join('、')}` : ''
  })) : [{expenseTypeId:row.expense_type_id||'',expenseType:row.expense_type||'其他',amount:Number(row.amount),remark:''}];
}
// Allocate integral cents with deterministic largest remainders.
function allocate(cents, budgets) {
  const total=budgets.reduce((s,n)=>s+n,0);
  if (!Number.isSafeInteger(cents)||cents<0||cents>total) throw new Error('费用分类分摊金额无效');
  const exact=budgets.map(n=>total?cents*n/total:0), result=exact.map(Math.floor);
  const order=exact.map((n,i)=>({i,remainder:n-result[i]})).sort((a,b)=>b.remainder-a.remainder||a.i-b.i);
  let left=cents-result.reduce((s,n)=>s+n,0);
  for(const {i} of order)if(left>0){result[i]++;left--;}
  return result;
}
function expand(rows, filters) {
  return rows.flatMap(row=>{
    const items=read(row.expenseItemsJson||'[]');
    if (!items.length) return expandExpenseRows([row],filters);
    const hasOverrides = items.some(item => item.attribution);
    const overrides = hasOverrides ? items.flatMap((item, index) => {
      if (!item.attribution) return [];
      const { startMonth, endMonth, stores } = item.attribution;
      return expandExpenseRows([{
        ...row, expenseItemsJson: null, expenseType: item.expenseType,
        expenseTypeKey: `line-${index + 1}`, amount: item.amount, attributionType: 'STORE',
        attributionDetails: stores, amortizationStartMonth: startMonth, amortizationEndMonth: endMonth
      }], filters).filter(part => part.amount > 0);
    }) : [];
    const groups=new Map();
    for(const item of items){const cents=Math.round(Number(item.amount)*100);if(!Number.isSafeInteger(cents)||cents<=0)throw new Error('费用明细金额无效');const key=hasOverrides ? groups.size : String(item.expenseTypeId||item.expenseType);const old=groups.get(key);if(old)old.cents+=cents;else groups.set(key,{...item,cents});}
    const types=[...groups.values()], remaining=types.map(i=>i.cents);
    if(remaining.reduce((s,n)=>s+n,0)!==Math.round(Number(row.amount)*100))throw new Error(`费用 ${row.expenseId} 明细合计与总金额不一致`);
    const parts=row.amortizationStartMonth||row.amortizationEndMonth ? expandExpenseRows([row],{dateMode:'accounting_month',monthKeys:monthsBetween(row.amortizationStartMonth,row.amortizationEndMonth)}) : [row];
    const inherited = parts.flatMap(part=>{
      let details=read(part.attributionDetails||'[]');
      if(!details.length)details=[{target_type:'store',target_id:row.sourceStoreId,amount:part.amount}];
      const perType=types.map(()=>[]);
      for(const detail of details){const split=allocate(Math.round(Number(detail.amount)*100),remaining);split.forEach((n,i)=>{remaining[i]-=n;perType[i].push({...detail,amount:n/100});});}
      const selected=!part.amortizationMonth || (filters.dateMode==='accounting_month' ? filters.monthKeys.includes(part.amortizationMonth) : part.businessDate>=filters.startDate&&part.businessDate<=filters.endDate);
      if (!selected) return [];
      if (hasOverrides && !part.amortizationMonth) {
        const matches = filters.dateMode === 'accounting_month' ? filters.monthKeys.includes(row.accountingMonth)
          : (part.businessDate == null && filters.dateMode === 'financial_period') ||
            (part.businessDate >= filters.startDate && part.businessDate <= filters.endDate);
        if (!matches) return [];
      }
      return types.map((type,i)=>({...part,expenseType:type.expenseType||'其他',expenseTypeKey:hasOverrides ? `line-${i + 1}` : (types.length>1?String(type.expenseTypeId||type.expenseType):null),
        expenseItemsJson:null,amount:perType[i].reduce((s,d)=>s+Math.round(d.amount*100),0)/100,attributionDetails:perType[i]})).filter((p, i) => p.amount > 0 && !types[i].attribution);
    });
    return inherited.concat(overrides);
  });
}
function normalizeInput(ctx, { expenseItems, expenseTypeId, amount }) {
  if (expenseItems !== undefined && (!Array.isArray(expenseItems) || !expenseItems.length || expenseItems.length>100)) ctx.throw(400,'费用明细须为1至100行');
  const requestedItems = Array.isArray(expenseItems) && expenseItems.length
    ? expenseItems
    : (expenseTypeId ? [{ expenseTypeId, amount }] : []);
  if (!requestedItems.length) ctx.throw(400, '请至少添加一条报销类型');
  const normalizedItems = [];
  for (const item of requestedItems) {
    if(!item || typeof item!=='object')ctx.throw(400,'费用明细格式无效');
    const itemTypeId = String(item.expenseTypeId || item.typeId || '').trim();
    const itemAmount = Number(item.amount);
    if (!itemTypeId) ctx.throw(400, '每条费用明细都必须选择报销类型');
    if (!Number.isFinite(itemAmount) || itemAmount <= 0) ctx.throw(400, '每条费用明细金额必须大于0');
    if (Math.abs(itemAmount * 100 - Math.round(itemAmount * 100)) > 0.000001) ctx.throw(400, '费用明细金额最多两位小数');
    normalizedItems.push({ expenseTypeId: itemTypeId, amount: Math.round(itemAmount * 100) / 100, remark: String(item.remark || '').trim(),
      ...(item.attribution ? { attribution: normalizeLineAttribution(ctx, item.attribution) } : {}) });
  }
  const normalizedAmount = Math.round(normalizedItems.reduce((sum, item) => sum + item.amount, 0) * 100) / 100;
  if (!Number.isSafeInteger(Math.round(normalizedAmount * 100)) || normalizedAmount > 9999999999.99) ctx.throw(400, '费用总额超出有效范围');
  return { normalizedItems, normalizedAmount };
}
function normalizeLineAttribution(ctx, input) {
  const { startMonth, endMonth = startMonth, storeIds } = input;
  monthsBetween(startMonth, endMonth);
  if (!Array.isArray(storeIds) || !storeIds.length || storeIds.some(id => typeof id !== 'string' || !id.trim())) {
    ctx.throw(400, '请选择费用明细的归属门店');
  }
  return { startMonth, endMonth, storeIds: [...new Set(storeIds)].sort() };
}

async function prepareLineAttributions(ctx, items, expense, transaction, application = false) {
  const { Store } = require('../../models');
  const { Op } = require('sequelize');
  const allowed = (ctx.state.user.accessibleStoreIds || []).map(String);
  const ids = [...new Set(items.flatMap(item => item.attribution?.storeIds || []))];
  if (!ids.length) return;
  if (expense.attribution_type !== 'STORE') ctx.throw(400, '明细门店均摊仅适用于门店归属费用');
  if (!allowed.includes('*') && ids.some(id => !allowed.includes(id))) ctx.throw(403, '无权选择该归属门店');
  const stores = await Store.findAll({ where: { store_id: { [Op.in]: ids }, status: 1, is_deleted: 0 }, transaction });
  const byId = new Map(stores.map(store => [String(store.store_id), store]));
  if (byId.size !== ids.length) ctx.throw(400, '归属门店不存在或已停用');
  if (application && stores.some(store => String(store.store_id) !== String(expense.store_id) &&
    (!expense.distributor_id || String(store.distributor_id) !== String(expense.distributor_id)))) {
    ctx.throw(403, '只能分摊到同经销商的门店');
  }
  for (const item of items) {
    if (!item.attribution) continue;
    const { storeIds, startMonth, endMonth } = item.attribution;
    scheduleFields({ amortizationStartMonth: startMonth, amortizationEndMonth: endMonth }, {
      accounting_month: expense.accounting_month, expense_type: item.expenseType, attribution_type: expense.attribution_type
    });
    const cents = Math.round(item.amount * 100);
    item.attribution.stores = storeIds.map((id, index) => ({
      target_type: 'store', target_id: id, target_name: byId.get(id).name,
      amount: (Math.floor(cents / storeIds.length) + (index < cents % storeIds.length ? 1 : 0)) / 100
    }));
  }
}

async function validateLineSchedules(expense, transaction) {
  for (const item of read(expense.expense_items_json || '[]')) {
    if (!item.attribution) continue;
    const { startMonth, endMonth, stores } = item.attribution;
    await assertScheduleOpen({ ...expense, store_id: expense.store_id, distributor_id: expense.distributor_id,
      attribution_details_json: JSON.stringify(stores) }, monthsBetween(startMonth, endMonth), transaction);
  }
}

module.exports={read,display,allocate,expand,normalizeInput,normalizeLineAttribution,prepareLineAttributions,validateLineSchedules};
