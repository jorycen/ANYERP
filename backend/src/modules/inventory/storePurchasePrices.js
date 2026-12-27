// 天津汇一、四川长虹（佳华报价渠道）。蓉诚佳华是另一家普通供应商。
const excluded = ['SP2026052602486', 'SP2026050877425'];

// A receipt item, not a serial number or a purchase order, is the unit of observation.
function summarizePurchases(lines) {
  const products = new Map();
  for (const line of lines) {
    const quantity = Number(line.received) - Number(line.returned);
    const cents = Math.round(Number(line.price) * 100);
    if (!Number.isSafeInteger(quantity) || quantity <= 0 || !Number.isSafeInteger(cents) || cents <= 100) continue;
    const tax = line.invoice === '专票13%' ? '含税' : line.invoice === '收据' ? '未税' : null;
    if (!tax) continue;
    if (!products.has(line.pnId)) products.set(line.pnId, new Map());
    const groups = products.get(line.pnId);
    if (!groups.has(tax)) groups.set(tax, { tax, quantity: 0, amount: 0n, details: [] });
    const group = groups.get(tax);
    group.quantity += quantity;
    group.amount += BigInt(cents) * BigInt(quantity);
    const { receivedAt, store, supplier, requestNo, inboundNo, itemId } = line;
    const price = (cents / 100).toFixed(2);
    group.details.push({ itemId, receivedAt, store, supplier, requestNo, inboundNo, quantity, price });
    if (group.minimum == null || Number(price) < Number(group.minimum)) group.minimum = price;
  }
  for (const [id, groups] of products) {
    products.set(id, ['含税', '未税'].filter(tax => groups.has(tax)).map(tax => {
      const { quantity, amount, minimum, details } = groups.get(tax);
      const units = BigInt(quantity);
      const mean = (amount + units / 2n) / units;
      const average = String(mean / 100n) + '.' + String(mean % 100n).padStart(2, '0');
      // Rows arrive ordered by receipt time, with item id as a stable tie breaker.
      return { tax, quantity, latest: details[0].price, minimum, average, details };
    }));
  }
  return products;
}

async function loadPurchases(select, { days, stores, distributors, today }) {
  if (!stores.length || !distributors.length) return new Map();
  const all = distributors.includes('*');
  // A legacy return with no item link cannot safely be allocated across a receipt.
  const lines = await select(`
    SELECT pn.pn_id AS pnId, j.item_id AS itemId, r.invoice_type AS invoice,
      st.name AS store, v.name AS supplier, r.request_no AS requestNo, i.inbound_no AS inboundNo,
      DATE_FORMAT(j.receive_time, '%Y-%m-%d %H:%i:%s') AS receivedAt,
      j.received_quantity AS received, a.unit_price AS price, COALESCE(rt.qty, 0) AS returned
    FROM T_INBOUND_ITEM j
    JOIN T_INBOUND i ON i.inbound_id = j.inbound_id
    JOIN T_PURCHASE_REQUEST r ON r.request_id = i.purchase_request_id
    JOIN T_PURCHASE_REQUEST_ITEM a ON a.request_id = r.request_id
      AND a.item_id = j.purchase_request_item_id AND a.product_id = j.product_id
    JOIN T_PRODUCT_PN pn ON pn.product_id = j.product_id AND pn.pn_code = j.pn_code
      AND pn.status = 1 AND pn.is_deleted = 0
    JOIN T_PRODUCT p ON p.product_id = pn.product_id AND p.status = 1 AND p.is_deleted = 0
    JOIN T_STORE st ON st.store_id = i.store_id AND st.status = 1 AND st.is_deleted = 0
      AND st.distributor_id = r.distributor_id
    JOIN T_STAFF staff ON staff.staff_id = r.applicant_staff_id AND staff.store_id = r.store_id
    JOIN T_SUPPLIER v ON v.supplier_id = r.supplier_id
    LEFT JOIN (
      SELECT h.inbound_id, t.inbound_item_id, SUM(t.quantity) AS qty
      FROM T_RETURN_STOCK h JOIN T_RETURN_STOCK_ITEM t ON t.return_id = h.return_id
      WHERE h.status = 'completed' GROUP BY h.inbound_id, t.inbound_item_id
    ) rt ON BINARY rt.inbound_id = i.inbound_id AND BINARY rt.inbound_item_id = j.item_id
    WHERE i.source_type = 'purchase' AND i.status IN ('completed','pending') AND r.status = 'approved'
      AND i.store_id IN (?) AND r.store_id IN (?) ${all ? '' : 'AND r.distributor_id IN (?)'}
      AND r.supplier_id NOT IN (?)
      AND j.receive_time >= DATE_SUB(?, INTERVAL ? DAY) AND j.receive_time < DATE_ADD(?, INTERVAL 1 DAY)
      AND j.received_quantity > 0 AND j.received_quantity <= j.quantity
      AND (r.create_staff_id IS NULL OR r.create_staff_id = r.applicant_staff_id)
      AND (NULLIF(TRIM(a.pn_code),'') IS NULL OR a.pn_code = j.pn_code)
      AND COALESCE(a.is_used_product,0) = 0 AND COALESCE(p.is_used_product,0) = 0
      AND a.unit_price > 1 AND j.unit_price = a.unit_price
      AND ((r.invoice_type = '专票13%' AND (r.quote_tax_mode IS NULL OR r.quote_tax_mode = 'TAX_INCLUDED')
        AND (r.agreed_tax_rate IS NULL OR r.agreed_tax_rate = 13))
        OR (r.invoice_type = '收据' AND (r.quote_tax_mode IS NULL OR r.quote_tax_mode = 'UNTAXED')
        AND r.agreed_tax_rate IS NULL))
      AND NOT EXISTS (
        SELECT 1 FROM T_RETURN_STOCK h JOIN T_RETURN_STOCK_ITEM t ON t.return_id = h.return_id
        WHERE h.status = 'completed' AND BINARY h.inbound_id = i.inbound_id
          AND NULLIF(t.inbound_item_id,'') IS NULL)
    ORDER BY j.receive_time DESC, j.item_id DESC`,
  [stores, stores, ...(all ? [] : [distributors]), excluded, today, days - 1, today]);
  return summarizePurchases(lines);
}

module.exports = { loadPurchases, summarizePurchases };
