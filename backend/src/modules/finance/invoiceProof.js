const { invoiceAmounts } = require('./invoiceAmounts');
const {normalize} = require('./expenseInvoiceType');
const fail = message => {throw Object.assign(new Error(message),{status:400, expose:true})};
function amount(value, label) {
  if (!['number','string'].includes(typeof value) || !/^\d{1,10}(?:\.\d{1,2})?$/.test(String(value).trim())) fail(label+'须按票面填写，最多两位小数');
  return Number(value);
}
function face(row) {
  const date=String(row.invoiceDate??'').trim(), type=String(row.invoiceType??'').trim();
  if(!/^\d{4}-\d\d-\d\d$/.test(date) || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0,10)!==date) fail('请按 YYYY-MM-DD 填写实际开票日期');
  if(date>new Date(Date.now()+28800000).toISOString().slice(0,10)) fail('实际开票日期不能晚于今天');
  if(!['专票','普票'].includes(normalize(type))) fail('票种须为专票或普票');
  const raw=String(row.taxRate??'').trim();
  if(!/^(?:0(?:\.\d{1,4})?|1(?:\.0{1,4})?)$/.test(raw)) fail('税率请使用小数，例如 0.13');
  const total=amount(row.totalAmount,'价税合计'), tax=amount(row.actualTax,'实际税额');
  const calc=invoiceAmounts(total,Number(raw));
  if(total<=0 || tax>total || Math.abs(Math.round(100*calc.taxAmount)-Math.round(100*tax))>1 || (Number(raw)===0 && tax!==0)) fail('票面金额、税额与税率不符，请分税率核实');
  return {...calc,invoiceDate:date,invoiceType:type,taxAmount:tax,amountWithoutTax:(Math.round(total*100)-Math.round(tax*100))/100};
}
function enrich(parsed,rows) {
  const byId=new Map(rows.map(r=>[String(r.paymentId??r['付款流水ID']??'').trim(),r]));
  for(const item of parsed.selected) {
    const r=byId.get(item.paymentId);
    try {
      item.face=face({invoiceDate:r.invoiceDate??r['开票日期'],invoiceType:r.invoiceType??r['票种'],taxRate:r.taxRate??r['税率（小数）'],actualTax:r.actualTax??r['票面税额'],totalAmount:r.totalAmount??r['价税合计']});
      item.allocation=amount(r.allocation??r['本次分摊'],'本次分摊');
      if(!item.allocation)fail('分摊金额须大于零');
    } catch(e){parsed.errors.push({row:item.row,message:e.message})}
  }
  return parsed;
}
function checkCapacity(rows,key,limit,requested) {
  // Locking current reads are serialized by the invoice header, even under REPEATABLE READ.
  let used=0;
  for (const row of rows) if(row.EVENT_KEY!==key) {
    const n=Number(row.used);
    if(!Number.isFinite(n))fail('历史进项分摊记录不完整');
    used+=Math.round(n*100);
  }
  const next=used+Math.round(requested*100);
  if(next<0 || next>Math.round(limit*100)) fail('累计分摊或冲回超出票组可用税额');
}
async function usage(M,id,transaction) {
  return M.sequelize.query(`SELECT EVENT_KEY, JSON_UNQUOTE(JSON_EXTRACT(REVIEW_JSON,'$.amounts.deductibleInputVat')) used
    FROM T_FINANCIAL_PROFIT_REVIEW WHERE JSON_UNQUOTE(JSON_EXTRACT(REVIEW_JSON,'$.invoiceReference.invoiceId'))=:id FOR UPDATE`,
    {replacements:{id},type:M.sequelize.QueryTypes.SELECT,transaction});
}
module.exports={face,enrich,amount,checkCapacity,usage};
