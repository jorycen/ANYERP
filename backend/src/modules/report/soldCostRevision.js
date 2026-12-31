// Append-only corrections to a confirmed, single-unit SN. Archived prices and
// approved performance differences remain intact. Never match on SN text alone.
const type = 'sold_sn_cost';
const action = 'correct_purchase_cost';
const money = n => Math.round(n * 100) / 100;
const plain = row => row?.toJSON ? row.toJSON() : row;

// The financial ledger already posts the pricing approval separately. Only
// settlement detail (which reads the archived price) needs its pricing bridge.
function join(header, item = null) {
  const field = name => "JSON_UNQUOTE(JSON_EXTRACT(DETAIL_JSON, '$." + name + "'))";
  return `LEFT JOIN (
    SELECT BUSINESS_ID AS settlementKey,
      ${item ? 'CAST(' + field('itemId') + ' AS UNSIGNED) AS itemKey,' : ''}
      SUM(CAST(${field('costDelta')} AS DECIMAL(14,2))) AS costDelta,
      SUM(CAST(${field('approvedPriceDelta')} AS DECIMAL(14,2))) AS priceDelta
    FROM T_BUSINESS_ACTION_LOG
    WHERE BUSINESS_TYPE = '${type}' AND ACTION = '${action}'
    GROUP BY BUSINESS_ID${item ? ', itemKey' : ''}
  ) ${item ? 'costLine' : 'costOrder'} ON ${item ? 'costLine' : 'costOrder'}.settlementKey = ${header}.SETTLEMENT_ID
    ${item ? 'AND costLine.itemKey = ' + item + '.SOURCE_ORDER_ITEM_ID' : ''}`;
}

async function load(items, transaction) {
  const ids = [...new Set(items.map(i => i.settlement_id).filter(Boolean))];
  if (!ids.length) return [];
  const logs = await require('../../models').BusinessActionLog.findAll({
    where: { business_type: type, action, business_id: ids },
    attributes: ['business_id','detail_json'], raw: true, transaction
  });
  return logs.map(l => ({ ...JSON.parse(l.detail_json), settlementId: l.business_id }));
}

function revise(items, changes, includePrice = false) {
  if (!changes.length) return items;
  const byItem = new Map(changes.map(c => [String(c.itemId), c]));
  return items.map(row => {
    const c = byItem.get(String(row.source_order_item_id));
    if (!c || c.settlementId !== row.settlement_id) return row;
    const i = plain(row);
    if (i.sn_id !== c.snId || Number(i.quantity) !== 1 ||
        ![c.beforeCost, c.afterCost].includes(Number(i.purchase_unit_cost)))
      throw Error('已售采购成本纠错依据不一致，请核对原结算明细');
    const price = money(Number(i.product_unit_price) + (includePrice ? c.approvedPriceDelta : 0));
    return { ...i, product_unit_price: price, purchase_unit_cost: c.afterCost,
      purchase_cost_amount: c.afterCost, gross_profit_amount: money(price - c.afterCost),
      cost_source: 'corrected_sn_cost',
      ...(includePrice && c.approvedPriceDelta ? { product_price_source: 'approved_settlement_price_correction' } : {}) };
  });
}

async function effective(items, transaction, includePrice = false) {
  return revise(items, await load(items, transaction), includePrice);
}

async function project(state, transaction) {
  const changes = await load(state.items, transaction);
  if (!changes.length) return state;
  const items = revise(state.items, changes);
  const settlement = { ...plain(state.settlement),
    purchase_cost_amount: money(items.reduce((n,i) => n + Number(i.purchase_cost_amount), 0)),
    gross_profit_amount: money(items.reduce((n,i) => n + Number(i.gross_profit_amount), 0)) };
  const snapshot = plain(state.snapshot);
  const lines = typeof snapshot.product_pricing_details === 'string'
    ? JSON.parse(snapshot.product_pricing_details) : snapshot.product_pricing_details;
  const details = lines.map(line => {
    const c = changes.find(x => String(x.itemId) === String(line.itemId));
    if (!c) return line;
    return { ...line, purchasePrice: c.afterCost,
      inventoryFoundation: { ...line.inventoryFoundation, purchaseCost: c.afterCost, revision: c.revision },
      purchaseTaxBasis: { ...line.purchaseTaxBasis, purchaseAmount: c.afterCost, basisRevision: c.revision } };
  });
  return { items, settlement, snapshot: { ...snapshot, product_pricing_details: details } };
}

module.exports = { type, action, join, revise, effective, project };
