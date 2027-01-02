const { costAmount } = require('../../utils/costKnowledge');
const cents = v => Math.round(Number(v)*100);

function layersFor(details, itemId) {
  const lines = typeof details === 'string' ? JSON.parse(details) : details;
  const line = Array.isArray(lines) && lines.find(l=>String(l.itemId)===String(itemId));
  const basis = line?.purchaseTaxBasis;
  if (basis?.source !== 'sale_fifo' || basis.status !== 'pending' || line.nonPurchaseSource ||
      line.recoveryFinancialAllocationPending || !Array.isArray(basis.layers)) return [];
  return basis.layers;
}

function estimateLine(line, layers, bases) {
  if (line.cost_status==='ready') return line.gross_profit_amount == null ? null : cents(line.gross_profit_amount);
  if (line.cost_source!=='missing_sale_cost' || !line.product_price_source ||
      line.product_price_source.startsWith('missing_') || costAmount(line.product_unit_price)===null ||
      !layers.length || !Number(line.quantity)) return null;
  let amount=0, count=0;
  for (const l of layers) {
    if (!l.basisId || l.valuation!=='moving_average' || !Number.isSafeInteger(l.quantity) || l.quantity<=0) return null;
    let unit=costAmount(l.unitCost);
    if (unit===null) {
      const b=bases.get(l.basisId);
      if (!b || b.productId!==line.productId || b.revision!==Number(l.revision) || !b.costEstimated ||
          b.status==='conflict' || b.source?.identityConflict || b.source?.taxScope) return null;
      unit=costAmount(b.purchaseCost);
    }
    if (unit===null) return null;
    count+=l.quantity;
    amount+=cents(unit)*l.quantity;
  }
  const qty=Number(line.quantity);
  if (Math.abs(qty)>count || (qty>0 && qty!==count)) return null;
  return cents(line.product_unit_price)*qty-Math.round(amount*qty/count);
}

async function estimates(select, groups) {
  const result = new Map();
  const ids = [...new Set([...groups.values()].flat().filter(l=>l.cost_status!=='ready').map(l=>l.itemId))];
  if (!ids.length) return result;
  const rows=await select(`SELECT i.ITEM_ID id,g.PRODUCT_PRICING_DETAILS details FROM T_ORDER_ITEM i
    JOIN T_ORDER_GROSS_PROFIT g ON g.ORDER_ID=i.ORDER_ID AND g.SNAPSHOT_STATUS='final'
    WHERE i.ITEM_ID IN (:ids)`,{ids});
  const layers=new Map(rows.map(r=>[String(r.id),layersFor(r.details,r.id)]));
  const keys=[...new Set([...layers.values()].flat().filter(l=>l.unitCost==null && l.basisId).map(l=>l.basisId))];
  const bases=new Map();
  if (keys.length) {
    const M=require('../../models'), F=require('../inventory/foundation');
    for (const row of await M.InventoryFoundation.findAll({where:{basis_id:keys},raw:true}))
      bases.set(row.basis_id,F.view(row));
  }
  for (const [key,lines] of groups) {
    const values=lines.map(l=>estimateLine(l,layers.get(String(l.itemId))||[],bases));
    if (values.length && values.every(Number.isSafeInteger)) result.set(key,values.reduce((a,b)=>a+b,0));
  }
  return result;
}

function summarize(events, posted, estimates) {
  let known=0, pending=0, estimated=0, count=0;
  for (const e of events) {
    const lines=posted.get(e.eventKey);
    if (e.productGrossProfit!=null && lines?.length && lines.every(l=>Number.isSafeInteger(l.amount))) {
      known+=lines.reduce((n,l)=>n+l.amount,0);
    } else {
      pending++;
      if (estimates.has(e.eventKey)) { count++; estimated+=estimates.get(e.eventKey); }
    }
  }
  return {pricing:pending && pending===events.length ? null : known/100, pricingPendingCount:pending,
    pricingEstimatedCount:count, pricingEstimated:count ? estimated/100 : null};
}
module.exports={layersFor,estimateLine,estimates,summarize};
