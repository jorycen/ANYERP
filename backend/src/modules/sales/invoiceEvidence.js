// Financial invoice evidence is independent of the sale's requested invoice and payment.
const crypto = require('node:crypto');
const hash = data => crypto.createHash('sha256').update(JSON.stringify(data)).digest('hex');
const fail = (message, status = 409) => { throw Object.assign(new Error(message), { status }); };
const byId = (a, b) => String(a.itemId).localeCompare(String(b.itemId));
const labels = { verify: '待核实实开情况', pending: '红票待处理', partial: '已部分红冲', completed: '已登记红票', not_required: '无需红票' };
const label = value => labels[value] || '待核实实开情况';
const requiresAction = status => !['completed', 'not_required'].includes(status);

function cents(value, name) {
  if (!['string','number'].includes(typeof value) || !/^\d{1,10}(\.\d{1,2})?$/.test(String(value)))
    fail(name + '须为非负金额，最多两位小数', 400);
  return Math.round(Number(value) * 100);
}
function invoiceDate(value) {
  const parsed = new Date(value + 'T00:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(+parsed) || parsed.toISOString().slice(0,10) !== value ||
      value > new Date(Date.now()+28800000).toISOString().slice(0,10)) fail('请填写实际开票日期，不得晚于今天',400);
  return value;
}
function totals(facts, itemId) {
  return facts.flatMap(f => f.lines).reduce((acc, line) => {
    if (itemId == null || String(line.itemId) === String(itemId)) {
      acc.gross += line.gross;
      acc.tax += line.tax;
    }
    return acc;
  }, { gross:0, tax:0 });
}
function status(facts, returnId) {
  const selected = facts.filter(f => (f.returnId || '') === (returnId || ''));
  const complete = selected.some(f => f.final);
  const empty = selected.some(f => ['unissued','not_required'].includes(f.kind));
  return { selected, complete, empty, ...totals(selected), status: !selected.length ? 'verify' :
    !complete ? 'partial' : empty ? 'not_required' : 'completed' };
}
// For partially invoiced goods an operator must identify the actual blue invoice.
// These are ceilings, not a fabricated red invoice or a tax-rate default.
function optionsFor(state, returnId, blueId) {
  const { items, facts } = state;
  const sale = status(facts);
  const current = status(facts, returnId);
  const target = returnId && state.returns.find(r => r.returnId === returnId);
  if (returnId && !target) fail('退单未完成或未关联原销售');
  const blue = sale.selected.find(f => f.id === blueId && f.kind === 'blue');
  const red = facts.filter(f => f.kind === 'red');
  const lines = (target ? target.lines : items).map(row => {
    const id = row.itemId;
    const sold = items.find(l => String(l.itemId) === String(id));
    if (!sold || !Number.isInteger(row.quantity) || row.quantity <= 0 ||
        (target && state.returns.reduce((n,r) => n+r.lines.filter(x=>x.itemId===id).reduce((v,x)=>v+x.quantity,0),0)>sold.quantity))
      fail('销售与退货原行、数量不一致，请先修复关联');
    const applied = totals(current.selected, id);
    const remaining = row.gross - applied.gross;
    const issued = totals(sale.selected,id);
    const used = totals(red,id);
    const available = target ? Math.min(remaining, issued.gross - used.gross) : remaining;
    const source = blue?.lines.find(x => x.itemId === id);
    const returned = blue && totals(red.filter(f => f.blueId === blue.id),id);
    const cap = blue ? Math.min(available,(source?.gross || 0) - returned.gross) : available;
    if (available < 0 || cap < 0) fail('历史票面金额与原销售或退货行冲突，请核对');
    return { itemId:id, name:sold.name, gross:row.gross, available, cap,
      taxCap: source ? source.tax - returned.tax : null, rate:source?.rate ?? null,
      sourceGross: source ? source.gross - returned.gross : null };
  });
  return { lines, sale, current, target, blue };
}
function validate(state, body) {
  const {kind, returnId, blueId} = body;
  const evidence = typeof body.evidence==='string' ? body.evidence.trim() : '';
  if (evidence.length < 2 || evidence.length > 512) fail('填写核实依据，限2至512字',400);
  if (!['blue','unissued','red','not_required'].includes(kind) || !!returnId !== ['red','not_required'].includes(kind))
    fail('核实类型和单据不匹配',400);
  const { lines, sale, current, target, blue } = optionsFor(state, returnId, blueId);
  if (current.complete) fail('本单已完成票据核实，禁止重复登记');
  if (target && !sale.complete) fail('请先完成原销售蓝票或未开票核实');
  const result = { kind, returnId:returnId || null, evidence, lines:[], final:true, invoiceNo:null, date:null, blueId:null };
  if (kind==='unissued' || kind==='not_required') {
    if (current.selected.length || (target && lines.some(l=>l.available>0))) fail('存在已开蓝票或可冲余额，不能直接关闭');
    if (body.invoiceNo || body.date || body.blueId || body.lines?.length || body.amount!=null || body.tax!=null)
      fail('无票核实不得同时提交票据字段',400);
    return result;
  }
  const invoiceNo = typeof body.invoiceNo === 'string' ? body.invoiceNo.trim().toUpperCase() : '';
  if (!/^[A-Z0-9-]{1,128}$/.test(invoiceNo) || /^0+$/.test(invoiceNo)) fail('请填写真实完整票号',400);
  if (state.facts.some(f=>f.invoiceNo===invoiceNo)) fail('票号已登记，请刷新核对');
  const date = invoiceDate(body.date);
  if (target && (!blue || date < blue.date)) fail('请选择本单有效蓝票，红票日期不得早于蓝票');
  if (!Array.isArray(body.lines) || !body.lines.length || body.lines.length > lines.length) fail('请按原销售行核对本次票面分配',400);
  const seen = new Set();
  result.lines = body.lines.map(input => {
    const itemId=String(input.itemId);
    const line=lines.find(l=>l.itemId===itemId);
    if (!line || seen.has(itemId)) fail('商品行不属于当前单据或重复',400);
    seen.add(itemId);
    const gross=cents(input.amount,'行价税合计'), tax=cents(input.tax,'行税额');
    if (!(gross>0) || gross>line.cap || tax>gross || (target && (tax>line.taxCap || (gross===line.sourceGross && tax!==line.taxCap))))
      fail('行金额或税额超出可登记余额，整行冲回须保留尾差');
    if (!['number','string'].includes(typeof input.rate) || !/^\d{1,3}(\.\d{1,4})?$/.test(String(input.rate)) ||
        Number(input.rate)>100 || (target && Number(input.rate)!==line.rate)) fail('请核对票面税率及原蓝票税率',400);
    const rate=Number(input.rate);
    if ((!rate && tax) || Math.abs(Math.round(gross * rate/(100+rate))-tax)>1) fail('商品行票面税额与含税金额、税率不符，请核对原票');
    return {itemId, gross, tax, rate};
  }).sort(byId);
  const total=totals([result]);
  if (total.gross!==cents(body.amount,'票面价税合计') || total.tax!==cents(body.tax,'票面税额合计')) fail('行分配合计与票面金额或税额不一致');
  if (!target && total.gross + sale.gross > state.gross) fail('累计蓝票金额超过原销售应收');
  result.invoiceNo=invoiceNo;
  result.date=date;
  result.blueId=target ? blue.id : null;
  if (!target && typeof body.final !== 'boolean') fail('请明确蓝票是否已全部登记',400);
  result.final=target ? lines.every(l=>l.available===totals([result],l.itemId).gross) : body.final || total.gross+sale.gross===state.gross;
  return result;
}
module.exports={hash,fail,cents,totals,status,label,requiresAction,optionsFor,validate};
