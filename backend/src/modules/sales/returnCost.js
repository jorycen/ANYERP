// All allocations are in cents. The final cumulative share absorbs rounding.
const cents = n => Math.round(Number(n) * 100);
const fail = msg => { throw Object.assign(new Error(msg), {status:400}); };
function split(total, weights) {
  const sum = weights.reduce((a,b)=>a+b,0);
  if (!sum && total) fail('分摊基数为零，请核实退单明细');
  let running=0, used=0;
  return weights.map(w=>{
    running+=w;
    const cumulative = sum ? Math.round(total * running / sum) : 0;
    const share=cumulative-used;
    used=cumulative;
    return share;
  });
}
function batches(total, quantity) {
  const price=Math.floor(total/quantity), extra=total%quantity;
  return [{quantity:quantity-extra,unitCost:price/100},{quantity:extra,unitCost:(price+1)/100}].filter(b=>b.quantity);
}
function mode(body) {
  const value=body.returnMode;
  if (!value) return null;
  if (!['refund_only','goods'].includes(value) || !Array.isArray(body.items) ||
      (value==='refund_only') !== (body.items.length===0)) fail('请核对退单类型和商品');
  const ids=body.items.map(i=>String(i.itemId || i.item_id || ''));
  if (ids.some(id=>!id) || new Set(ids).size!==ids.length ||
      body.items.some(i=>!Number.isSafeInteger(Number(i.quantity)) || Number(i.quantity)<=0)) fail('退单商品或数量无效');
  return value;
}
function plan({deposit=0, mode, rows, pricing, original, receipt, prior, requested, choice, ratio, priorRatio, orderGross}) {
  const only=mode==='refund_only';
  let direct=original, balance=deposit, outstandingDeposit=deposit;
  for (const r of prior) {
    const past=require('./refundPolicy').fromRequest(r)?.costPlan;
    if (deposit && r.return_type!=='refund_only' && past?.depositBasis==null)
      fail('历史退单未区分定金与实收，请先核对');
    direct-=cents(deposit ? past?.cashBasis ?? r.refund_amount : r.refund_amount);
    balance-=cents(past?.depositBasis || 0);
    outstandingDeposit-=cents(past?.depositRestoreAmount || 0);
  }
  if (direct<0 || balance<0) fail('历史退单超过原收款，请先核对');
  if (deposit && only && !direct) fail('没有可直接退还的实收款，定金须退货恢复后另行申请退款');
  const remaining=direct+(only?0:balance);
  const costs=rows.map(({sourceItem:i,quantity})=>{
    const frozen=pricing.find(p=>String(p.itemId)===String(i.item_id));
    const cost=frozen?.purchasePriceKnown!==false && frozen?.purchasePrice!=null ? frozen.purchasePrice : i.original_inventory_cost;
    if (cost==null || cost==='' || !Number.isSafeInteger(cents(cost)) || Number(cost)<0 ||
        (Number(cost)===0 && frozen?.purchasePriceKnown!==true)) fail('请先核实商品历史出库成本：'+(i.product_name||i.item_id));
    return cents(cost)*quantity;
  });
  const total=costs.reduce((s,n)=>s+n,0);
  const manual=requested!=='' && requested!=null;
  if (manual && !/^\d{1,10}(\.\d{1,2})?$/.test(String(requested))) fail('退款金额最多两位小数');
  // Only outstanding concessions reduce the receipt of still unreturned goods.
  const concessions=prior.reduce((s,r)=>s+(r.return_type==='refund_only'?cents(r.refund_amount):0)
    -cents(require('./refundPolicy').fromRequest(r)?.costPlan?.priorConcession||0),0);
  const applied=only ? 0 : Math.min(receipt, Math.round(Math.max(0,concessions)*Math.min(1,ratio/Math.max(1-priorRatio,1e-9))));
  const available=only ? remaining : Math.min(remaining,receipt-applied);
  const refund=choice==='no'?0:manual?cents(requested):only?0:available;
  if (!Number.isSafeInteger(refund)||refund<0||refund>available) fail('退款超过剩余可退金额 ¥'+(available/100).toFixed(2));
  if (only && refund<=0) fail('仅退款金额必须大于零');
  const base={mode,orderGross,amount:refund/100,remaining:remaining/100,lines:[]};
  if (deposit) {
    const cashBasis=Math.min(direct,only?refund:available);
    const depositBasis=only?0:available-cashBasis;
    const restore=Math.min(refund,depositBasis);
    Object.assign(base,{outstandingDeposit:outstandingDeposit/100,cashBasis:cashBasis/100,depositBasis:depositBasis/100,
      depositRestoreAmount:restore/100,cashAmount:(refund-restore)/100});
  }
  if (only) return base;
  base.priorGross=cents(orderGross*priorRatio)/100;
  const retained=available-refund;
  const sales=rows.map(({sourceItem,quantity})=>cents(sourceItem.sale_price)*quantity);
  const shares=split(refund,sales), deductions=split(Math.min(retained,total),costs);
  const cashShares=deposit ? split(cents(base.cashAmount),shares) : shares;
  return {...base,available:available/100,priorConcession:applied/100,retained:retained/100,
    retainedIncome:Math.max(0,retained-total)/100,
    lines:rows.map(({sourceItem:i,quantity},k)=>({
      itemId:String(i.item_id),quantity,originalCost:costs[k]/100,refund:shares[k]/100,cashRefund:cashShares[k]/100,
      inboundCost:(costs[k]-deductions[k])/100,batches:batches(costs[k]-deductions[k],quantity)
    }))};
}
module.exports={mode,plan,split,batches,cents};
