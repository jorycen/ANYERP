// All allocations are in cents. The final cumulative share absorbs rounding.
const cents = n => Math.round(Number(n) * 100);
const fail = msg => { throw Object.assign(new Error(msg), {status:400}); };
function split(total, weights) {
  const sum = weights.reduce((a,b)=>a+b,0);
  if (!sum && total) fail('商品成本合计为零，无法分摊，请核实成本');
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
function plan({mode, rows, pricing, original, receipt, prior, requested, choice, ratio, priorRatio, orderGross}) {
  const only=mode==='refund_only';
  const remaining=original-prior.reduce((s,r)=>s+cents(r.refund_amount),0);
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
  const refund=choice==='no'?0:manual?cents(requested):Math.min(total,remaining);
  if (!Number.isSafeInteger(refund)||refund<0||refund>remaining) fail('退款超过剩余可退金额 ¥'+(remaining/100).toFixed(2));
  if (only && refund<=0) fail('仅退款金额必须大于零');
  const base={mode,orderGross,amount:refund/100,remaining:remaining/100,lines:[]};
  if (only) return base;
  base.priorGross=cents(orderGross*priorRatio)/100;
  // Prior price concessions belong to the still unreturned goods, never deduct them twice.
  const concessions=prior.reduce((s,r)=>s+(r.return_type==='refund_only'?cents(r.refund_amount):0)
    -cents(require('./refundPolicy').fromRequest(r)?.costPlan?.priorConcession||0),0);
  const applied=Math.round(concessions*Math.min(1,ratio/Math.max(1-priorRatio,1e-9)));
  const retained=receipt-applied-refund;
  if (retained>total) fail('折损超过商品成本，请核实退款金额');
  const weights=total?costs:rows.map(r=>r.quantity);
  if (!total && rows.length>1 && (refund || retained)) fail('商品成本合计为零，无法按成本分摊');
  const shares=split(refund,weights), deductions=split(retained,weights);
  return {...base,priorConcession:applied/100,retained:retained/100,
    lines:rows.map(({sourceItem:i,quantity},k)=>({
      itemId:String(i.item_id),quantity,originalCost:costs[k]/100,refund:shares[k]/100,
      inboundCost:(costs[k]-deductions[k])/100,batches:batches(costs[k]-deductions[k],quantity)
    }))};
}
module.exports={mode,plan,split,batches,cents};
