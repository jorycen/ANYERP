const M = require('../../models');
const { Op } = require('sequelize');
const { distributorWhere, canAccessDistributor } = require('../../utils/distributorScope');
const { sendExcel } = require('../../utils/excelExport');

const text = v => String(v ?? '').trim();
const key = row => row.type + ':' + row.id;
const day = new Intl.DateTimeFormat('sv-SE', { timeZone:'Asia/Shanghai' });
function summary(rows) {
  const cents = rows.reduce((n, r) => n + Math.round(Number(r.amount) * 100), 0);
  return { count:rows.length, amount:(cents / 100).toFixed(2) };
}
function matches(row, filters) {
  const { distributorId, storeIds, type, method, number, customer, salesperson, start, end } = filters;
  const includes = (value, search) => text(value).toLowerCase().includes(text(search).toLowerCase());
  if (distributorId && row.distributorId !== distributorId ||
      storeIds?.length && !storeIds.includes(row.storeId) ||
      type && row.type !== type || method && row.method !== method ||
      !includes(row.number, number) && !includes(row.original, number) ||
      !includes(row.customer, customer) || !includes(row.salesperson, salesperson)) return false;
  if (!start && !end) return true;
  if (!row.approvedAt) return false;
  const date = day.format(new Date(row.approvedAt));
  return (!start || date >= start) && (!end || date <= end);
}
function columns(row) {
  return {
    退款单号:row.number, 原单号:row.original, 退款类型:row.type === 'sales' ? '销售退款' : '定金退款',
    经销商:row.distributor, 门店:row.store, 客户:row.customer || '', 销售人:row.salesperson || '',
    '退款金额（元）':Number(row.amount),
    退款去向:row.method === 'original' ? '原路退回' : row.method === 'specified' ? row.destination || '指定账户' : '未记录',
    原收款方式及金额:row.originalReceipts || '', 付款结果:'', 导入标识:key(row)
  };
}
module.exports = function handlers({pendingRows, completeOne}) {
  async function candidates(ctx,transaction) {
    const rows = await pendingRows(ctx,transaction);
    const ids = [...new Set(rows.map(r=>r.distributorId).filter(Boolean))];
    const distributors = ids.length ? await M.Distributor.findAll({
      where:{distributor_id:ids}, attributes:['distributor_id','name'], raw:true,transaction
    }) : [];
    const names = new Map(distributors.map(d=>[d.distributor_id,d.name]));
    return rows.map(row => ({...row, key:key(row), distributor:names.get(row.distributorId) || row.distributorId}));
  }

  async function query(ctx, action='query') {
    const {filters={}, selected=[]} = ctx.request.body;
    const all = await candidates(ctx);
    const rows = all.filter(row=>matches(row, filters));
    const chosen = new Set(selected);
    const picked = rows.filter(row=>chosen.has(row.key));
    if (picked.length !== chosen.size) ctx.throw(409,'所选退款单已变化，请重新查询');
    if (action==='export') {
      const data = (chosen.size ? picked : rows).map(columns);
      if (!data.length) ctx.throw(400,'没有可导出的待退款记录');
      return sendExcel(ctx,data,Object.keys(data[0]),'客户退款付款清单.xlsx','客户退款',{
        textHeaders:['退款单号','原单号','退款去向','原收款方式及金额','导入标识'], autoFilter:true,
        columnWidths:{退款单号:28,原单号:28,退款去向:44,原收款方式及金额:48,导入标识:46}
      });
    }
    if (action==='selection') {
      ctx.body={code:0,data:summary(picked)};
      return;
    }
    const scope = distributorWhere(ctx.state.user);
    const funds = await M.SettlementAccount.findAll({
      where:{status:1,account_type:'FUND',...(Object.keys(scope).length ? {[Op.or]:[scope,{distributor_id:null}]} : {})},
      attributes:['account_id','account_name','distributor_id','account_number'],raw:true,
      order:[['sort_order','ASC'],['account_id','ASC']]
    });
    const accounts=funds.map(({account_id,account_name,distributor_id,account_number})=>{
      const owner=distributor_id ? all.find(row=>row.distributorId===distributor_id)?.distributor || distributor_id : '共享';
      const tail=account_number ? ' · 尾号'+String(account_number).slice(-4) : '';
      return {account_id,distributor_id,account_name:account_name+'（'+owner+tail+'）'};
    });
    const choices = (id,name) => [...new Map(all.map(r=>[r[id],{value:r[id],label:r[name]}])).values()];
    ctx.body={code:0,data:{rows,summary:summary(rows),accounts,
      stores:choices('storeId','store'),distributors:choices('distributorId','distributor')}};
  }

  async function inspect(ctx,transaction) {
    const {accountId,rows} = ctx.request.body;
    if (!accountId || typeof accountId !== 'string') ctx.throw(400,'请选择实际退款账户');
    if (!Array.isArray(rows) || !rows.length) ctx.throw(400,'未读取到退款明细');
    const account = await M.SettlementAccount.findByPk(accountId,transaction ? {transaction,lock:transaction.LOCK.UPDATE} : {});
    if (!account || Number(account.status)!==1 || account.account_type!=='FUND' ||
        account.distributor_id && !canAccessDistributor(ctx.state.user,account.distributor_id)) ctx.throw(403,'退款账户不可用');
    const byKey=new Map((await candidates(ctx,transaction)).map(r=>[r.key,r]));
    const seen=new Set(), valid=[];
    const report=rows.map((input,index)=>{
      const line=input || {};
      const id=text(line.导入标识);
      const row=byKey.get(id);
      let error='';
      if (!id) error='缺少导入标识，请使用导出的清单';
      else if (seen.has(id)) error='重复记录';
      else if (!row) error='已处理、无权限或退款单不存在';
      else if (account.distributor_id && account.distributor_id!==row.distributorId) error='账户与经销商不匹配';
      else if (text(line.付款结果)!=='成功') error='仅可登记实际退款成功的记录，付款结果须填“成功”';
      else {
        const original=columns(row);
        // Older workbooks did not include the informational receipt column.
        const mismatch=Object.keys(original).find(k=>k!=='付款结果' && !(k==='原收款方式及金额' && !(k in line)) &&
          (k==='退款金额（元）' ? !/^\d+(?:\.\d{1,2})?$/.test(text(line[k])) || Number(line[k])!==original[k] :
            text(original[k])!==text(line[k])));
        if (mismatch) error=mismatch+'与待退款记录不符';
      }
      seen.add(id);
      if (!error) valid.push(row);
      return {line:Number.isInteger(line.excelLine) ? line.excelLine : index+2,number:text(line.退款单号),
        customer:row?.customer,amount:row?.amount,originalReceipts:row?.originalReceipts,destination:row && columns(row).退款去向,error};
    });
    return {account,valid,data:{rows:report,summary:summary(valid),errors:report.length-valid.length}};
  }
  async function preview(ctx) {
    ctx.body={code:0,data:(await inspect(ctx)).data};
  }
  async function confirm(ctx) {
    const data=await M.sequelize.transaction(async transaction=>{
      const {account,valid,data}=await inspect(ctx,transaction);
      if (data.errors) ctx.throw(409,'清单已变化或包含异常，本批未登记，请重新预览');
      valid.sort((a,b)=>a.key.localeCompare(b.key));
      for (const row of valid) await completeOne(ctx,row.type,row.id,account.account_id,transaction,row,account);
      return data.summary;
    });
    ctx.body={code:0,data,message:'客户退款已登记，负向日结已生成'};
  }
  return {query:ctx=>query(ctx),selection:ctx=>query(ctx,'selection'),export:ctx=>query(ctx,'export'),preview,confirm};
};
