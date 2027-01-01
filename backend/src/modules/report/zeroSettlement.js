const sources = ['product_price_cost_price','manual_sold_cost','locked_zero_inventory_cost',
  'frozen_purchase_cost','order_item_or_sn_inbound_cost','order_item_cost_snapshot'];

function eligibleSql(i, p = i) {
  return `(${i}.COST_STATUS='pending' AND ${i}.PURCHASE_UNIT_COST=0 AND ${i}.PURCHASE_COST_AMOUNT=0
    AND ${i}.QUANTITY<>0 AND ${i}.PRODUCT_UNIT_PRICE>=0 AND ${p}.COST_SOURCE IN ('${sources.join("','")}')
    AND ${p}.PRODUCT_PRICE_SOURCE<>'' AND (LEFT(${p}.PRODUCT_PRICE_SOURCE,8)<>'missing_'
      OR (${p}.PRODUCT_PRICE_SOURCE='missing_purchase_price' AND ${p}.COST_SOURCE='manual_sold_cost'
        AND ${i}.PRODUCT_UNIT_PRICE=0)))`;
}

// Group before pagination so totals, filters and line explanations use the same status.
function projectionJoin(returned) {
  const key = returned ? 'ADJUSTMENT_ID' : 'SETTLEMENT_ID';
  const table = returned ? 'ADJUSTMENT' : 'ORDER';
  const price = returned ? 'i.PRODUCT_PRICING_AMOUNT' : 'ROUND(i.PRODUCT_UNIT_PRICE*i.QUANTITY,2)';
  return `LEFT JOIN (SELECT i.${key} AS zeroId,
    SUM(CASE WHEN i.COST_STATUS='ready' THEN i.GROSS_PROFIT_AMOUNT ELSE ${price} END) AS zeroGross
    FROM T_PRODUCT_SETTLEMENT_${table} z JOIN T_PRODUCT_SETTLEMENT_${returned?'ADJUSTMENT_':''}ITEM i ON i.${key}=z.${key}
    ${returned ? 'LEFT JOIN T_PRODUCT_SETTLEMENT_ITEM p ON p.SOURCE_ORDER_ITEM_ID=i.SOURCE_ORDER_ITEM_ID' : ''}
    WHERE z.STATUS='cost_pending' AND z.STORE_ID IN (:storeIds) GROUP BY i.${key}
    HAVING COUNT(*)=SUM(CASE WHEN i.COST_STATUS='ready' OR ${eligibleSql('i',returned?'p':'i')} THEN 1 ELSE 0 END)
    ) projected ON projected.zeroId=${returned?'originalReturn':'originalSale'}.${key}`;
}
// Project pending zero-cost rows without changing posted amounts or source documents.
function resolveZero(line) {
  const zero = v => v != null && String(v).trim() !== '' && Number(v) === 0;
  if (line.cost_status !== 'pending' || !zero(line.purchase_unit_cost) || !zero(line.purchase_cost_amount)
      || !Number(line.quantity) || line.product_unit_price == null || String(line.product_unit_price).trim() === '' || !(Number(line.product_unit_price) >= 0)) return line;
  if (!sources.includes(line.cost_source)) return line;
  const pricing = line.product_price_source;
  const pickup = pricing === 'missing_purchase_price' && line.cost_source === 'manual_sold_cost' && zero(line.product_unit_price);
  if (!pricing || (pricing.startsWith('missing_') && !pickup)) return line;
  const amount = line.product_pricing_amount ?? Number(line.product_unit_price) * Number(line.quantity);
  if (!Number.isFinite(Number(amount))) return line;
  return { ...line, cost_status:'ready', gross_profit_amount:Number(Number(amount).toFixed(2)) };
}

async function pendingLines(select, ids, returned, transaction) {
  if (!ids.length) return new Map();
  const key = returned ? 'ADJUSTMENT_ID' : 'SETTLEMENT_ID';
  const source = returned ? 'SOURCE_RETURN_ID' : 'SOURCE_ORDER_ID';
  const rows = await select(`SELECT h.${source} id,i.SOURCE_ORDER_ITEM_ID itemId,i.PRODUCT_ID productId,i.PN_CODE pn,
    i.COST_STATUS cost_status,i.PURCHASE_UNIT_COST purchase_unit_cost,i.PURCHASE_COST_AMOUNT purchase_cost_amount,
    i.PRODUCT_UNIT_PRICE product_unit_price,i.QUANTITY quantity,i.GROSS_PROFIT_AMOUNT gross_profit_amount,
    ${returned ? 'i.PRODUCT_PRICING_AMOUNT product_pricing_amount,' : ''}
    p.COST_SOURCE cost_source,p.PRODUCT_PRICE_SOURCE product_price_source
    FROM T_PRODUCT_SETTLEMENT_${returned ? 'ADJUSTMENT' : 'ORDER'} h
    JOIN T_PRODUCT_SETTLEMENT_${returned ? 'ADJUSTMENT_' : ''}ITEM i ON i.${key}=h.${key}
    LEFT JOIN T_PRODUCT_SETTLEMENT_ITEM p ON p.SOURCE_ORDER_ITEM_ID=i.SOURCE_ORDER_ITEM_ID
    WHERE h.STATUS='cost_pending' AND h.${source} IN (:ids)`, { ids }, transaction);
  const groups = new Map();
  for (const row of rows) {
    if (!groups.has(row.id)) groups.set(row.id, []);
    groups.get(row.id).push(resolveZero(row));
  }
  return groups;
}

function total(lines) {
  if (!lines?.length || lines.some(l => l.cost_status !== 'ready' || l.gross_profit_amount == null)) return null;
  return lines.reduce((sum,l) => sum + Math.round(Number(l.gross_profit_amount)*100),0)/100;
}
module.exports = { eligibleSql, projectionJoin, resolveZero, pendingLines, total };
