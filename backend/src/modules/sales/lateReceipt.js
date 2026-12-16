// 未归档销售的后到采购。只处理系统生成的独立待补档案，不能按同商品最新价推断批次。
const M = require('../../models');
const F = require('../inventory/foundation');
const { normalizeInvoiceType } = require('./purchaseVat');
const { recordBusinessAction } = require('../../utils/businessActionLog');
const { QueryTypes } = require('sequelize');
const { normalizePnCode } = require('../../utils/productPn');

const system = { name: 'system' };
const locked = transaction => ({ transaction, lock: transaction.LOCK.UPDATE });
const same = (a, b) => a != null && b != null && String(a) === String(b);
const eligible = order => order && order.order_status === '未归档' && !Number(order.is_deleted)
  && !order.archive_time && !Number(order.inventory_reserved);

function matchesReceipt(order, item, source, receipt, line, inbound, purchase) {
  if (!eligible(order) || !order.create_time || !receipt || !line?.receive_time || !inbound || !purchase || !source ||
    !Number.isInteger(Number(item.quantity)) || Number(item.quantity) <= 0) return false;
  const cost = source.purchaseCost;
  const zero = cost === 0 && receipt.zeroCostConfirmed === true;
  return source.status === 'confirmed' && !source.costEstimated && !source.source.identityConflict &&
    !source.source.taxScope && !receipt.costEstimated && (cost > 0 || zero) &&
    ['收据', '专票13%'].includes(source.invoiceType) &&
    source.invoiceType === normalizeInvoiceType(receipt.invoiceType) &&
    source.invoiceType === (zero ? '收据' : normalizeInvoiceType(purchase.invoice_type)) &&
    [receipt.productId, line.product_id, source.productId].every(id => same(id, item.product_id)) &&
    (!item.pn_code || !line.pn_code || normalizePnCode(item.pn_code) === normalizePnCode(line.pn_code)) &&
    same(receipt.receiptItemId, line.item_id) && same(line.inbound_id, inbound.inbound_id) &&
    same(inbound.store_id, order.store_id) && inbound.status === 'completed' &&
    String(inbound.source_type).toLowerCase() === 'purchase' && purchase.status === 'approved' &&
    same(purchase.request_id, inbound.purchase_request_id) && same(receipt.purchaseId, purchase.request_id) &&
    same(receipt.purchaseNo, purchase.request_no) && same(inbound.source_no, purchase.request_no) &&
    Number(line.received_quantity) === Number(line.quantity) && Number(line.received_quantity) >= Number(item.quantity) &&
    F.money(line.unit_price) === cost && F.money(receipt.unitCost) === cost &&
    new Date(line.receive_time).getTime() > new Date(order.create_time).getTime();
}

function singleBatch(source, available) {
  const s = source.source;
  const layers = s.costLayers;
  return s.source === 'inventory_intake' && s.priorQuantity === 0 && s.quantity === available &&
    Array.isArray(layers) && layers.length === 1 && !layers[0].estimated &&
    layers[0].quantity === available && layers[0].unitCost === source.purchaseCost &&
    layers[0].invoiceType === source.invoiceType;
}

async function evidence(order, item, stock, transaction) {
  const options = { ...locked(transaction), raw: true };
  let key, inventory, sn, available;
  if (item.sn_code) {
    const sns = await M.ProductSn.findAll({ ...options, where: {
      store_id: order.store_id, product_id: item.product_id, pn_code: item.pn_code,
      sn_code: item.sn_code, status: 'in_stock', is_deleted: 0
    }, limit: 2 });
    if (sns.length !== 1 || Number(item.quantity) !== 1) return null;
    sn = sns[0];
    if ((item.sn_id && !same(sn.sn_id, item.sn_id)) || !await stock.isSalesWarehouseSn(sn, transaction)) return null;
    key = 'sn_current:' + sn.sn_id;
  } else {
    if (item.sn_id) return null;
    const product = await M.Product.findByPk(item.product_id, { raw: true, transaction });
    if (!product || Number(product.need_sn)) return null;
    const plan = await stock.buildSalesInventoryPlan(item.product_id, order.store_id, Number(item.quantity), transaction);
    if (plan.remaining || plan.allocations.length !== 1) return null;
    inventory = plan.allocations[0].row;
    available = plan.totalStock;
    key = 'inventory:' + inventory.inventory_id + ':normal_qty';
  }
  const ref = await M.InventoryFoundationRef.findByPk(key, options);
  if (!ref || !same(ref.store_id, order.store_id)) return null;
  const source = F.view(await M.InventoryFoundation.findByPk(ref.basis_id, options));
  if (!source.basisId) return null;
  if (sn) {
    if (!source.identityKey.startsWith('sn:' + sn.sn_id + ':') || source.snCode !== item.sn_code ||
      F.money(sn.inbound_price) !== source.purchaseCost) return null;
  } else if (!singleBatch(source, available) || !same(source.source.inventoryId, inventory.inventory_id)) return null;
  const receipt = sn ? source.source.purchaseBasis?.receipt : source.source.purchaseReceipt;
  if (!receipt?.receiptItemId || !receipt.purchaseId) return null;
  const line = await M.InboundItem.findByPk(receipt.receiptItemId, options);
  if (!line || (!sn && (!same(line.location_id, inventory.location_id) || Number(line.received_quantity) !== available))) return null;
  const inbound = await M.Inbound.findByPk(line.inbound_id, options);
  const purchase = await M.PurchaseRequest.findByPk(receipt.purchaseId, options);
  if (!matchesReceipt(order, item, source, receipt, line, inbound, purchase)) return null;
  // 聚合库存没有单件标识。开单后出现多个收货来源或多单争用时不能据当前余量反推。
  if (!sn) {
    const [counts] = await M.sequelize.query(`
      SELECT (SELECT COUNT(*) FROM T_INBOUND_ITEM d JOIN T_INBOUND h ON h.inbound_id=d.inbound_id
        WHERE h.store_id=:store AND d.product_id=:product AND d.received_quantity>0
          AND d.receive_time>:created AND h.status IN ('completed','pending')) AS receipts,
        (SELECT SUM(i.quantity) FROM T_ORDER_ITEM i JOIN T_ORDER o ON o.order_id=i.order_id
         WHERE o.store_id=:store AND i.product_id=:product AND o.order_status='未归档'
           AND o.is_deleted=0 AND o.archive_time IS NULL) AS demand`, {
      replacements: { store: order.store_id, product: item.product_id, created: order.create_time },
      transaction, type: QueryTypes.SELECT
    });
    if (Number(counts.receipts) !== 1 || !(Number(counts.demand) >= Number(item.quantity) &&
      Number(counts.demand) <= available)) return null;
  }
  return { source, proof: { inboundId: inbound.inbound_id, inboundNo: inbound.inbound_no,
    receiptItemId: line.item_id, purchaseNo: purchase.request_no, basisId: source.basisId, revision: source.revision } };
}

async function reconcile(order, stock, transaction, { inboundId, archive = false, preview = false } = {}) {
  if (!eligible(order)) return [];
  const options = locked(transaction);
  const items = await M.OrderItem.findAll({ ...options, where: { order_id: order.order_id }, raw: true });
  const candidates = items.filter(i => i.product_id);
  const bases = await F.load(candidates.map(i => 'order_item:' + i.item_id), transaction);
  const changes = [];
  for (const item of candidates) {
    const key = 'order_item:' + item.item_id;
    const basis = bases.get(key);
    if (!basis?.basisId || !same(basis.productId, item.product_id)) continue;
    const previous = basis.source.lateReceipt;
    if (!previous && (basis.status !== 'pending' || basis.source.source !== 'order_intake' ||
      basis.source.pricingModeOverride || basis.source.costEstimated || basis.source.purchaseBasis?.service ||
      basis.source.identityConflict || basis.source.taxScope || basis.revision !== 1 ||
      basis.source.purchaseBasis?.receipt || !same(basis.snCode || '', item.sn_code || '') ||
      basis.identityKey.split(':').slice(0, 2).join(':') !== 'import_sale:' + item.item_id)) continue;
    if (previous && !archive) continue;
    const match = await evidence(order, item, stock, transaction);
    if (previous) {
      if (!match || !same(previous.basisId, match.proof.basisId) || previous.revision !== match.proof.revision ||
          !same(previous.receiptItemId, match.proof.receiptItemId) || basis.invoiceType !== match.source.invoiceType ||
          basis.purchaseCost !== match.source.purchaseCost || basis.costMode !== match.source.costMode) {
        throw Object.assign(new Error('后到采购库存依据已变化，请核实商品成本和票种后归档'), { status: 409 });
      }
      continue;
    }
    if (!match || (inboundId && !same(inboundId, match.proof.inboundId))) continue;
    const { source, proof } = match;
    const row = await M.InventoryFoundation.findByPk(basis.basisId, options);
    const refs = await M.InventoryFoundationRef.findAll({ ...options, where: { basis_id: basis.basisId } });
    if (!row || row.updated_by !== 'system' || row.status !== 'pending' || row.entity_type !== 'import_sale' ||
      Number(row.revision) !== basis.revision || refs.length !== 1 || refs[0].reference_key !== key ||
      !same(refs[0].store_id, order.store_id) || (row.invoice_type && row.invoice_type !== source.invoiceType) ||
      (basis.purchaseCost !== null && basis.purchaseCost !== source.purchaseCost) ||
      (!item.sn_code && (basis.costMode !== source.costMode || !['PURCHASE_PRICE','COMPANY_PRICE'].includes(source.costMode)))) continue;
    const reason = '后到采购补齐订单 ' + order.order_no + ' 行' + item.item_id + '，采购 ' + proof.purchaseNo +
      '，入库 ' + proof.inboundNo + ' 明细' + proof.receiptItemId;
    changes.push({ itemId: item.item_id, ...proof });
    if (preview) continue;
    if (item.sn_code) {
      const before = refs[0].toJSON();
      await refs[0].update({ basis_id: source.basisId }, { transaction });
      await recordBusinessAction({ businessType: 'inventory_foundation', businessId: source.basisId,
        action: 'link_late_receipt', user: system, comment: reason, detail: { before, after: refs[0].toJSON(), proof }, transaction });
    } else {
      // 非 SN 保持独立档案，不能与以后还会变化的聚合库存共用一个引用。
      await F.update(basis.basisId, { revision: basis.revision, invoiceType: source.invoiceType,
        purchaseCost: source.purchaseCost, confirmZero: source.purchaseCost === 0,
        costMode: basis.costMode, companyPrice: basis.companyPrice, reason }, system, transaction, proof);
    }
  }
  return changes;
}

// 入库已提交。各订单独立复核，单笔失败不得让已完成的收货显示失败。
async function afterPurchase(inboundId, stock) {
  const orders = await M.sequelize.query(`
    SELECT DISTINCT o.order_id AS orderId FROM T_INBOUND h
    JOIN T_INBOUND_ITEM d ON d.inbound_id=h.inbound_id
    JOIN T_ORDER o ON o.store_id=h.store_id AND o.create_time<d.receive_time
    JOIN T_ORDER_ITEM i ON i.order_id=o.order_id AND i.product_id=d.product_id
    JOIN T_INVENTORY_FOUNDATION_REF r ON r.reference_key=CONCAT('order_item:',i.item_id)
    JOIN T_INVENTORY_FOUNDATION b ON b.basis_id=r.basis_id AND b.status='pending'
    WHERE h.inbound_id=:inboundId AND h.status='completed' AND LOWER(h.source_type)='purchase'
      AND o.order_status='未归档' AND o.is_deleted=0 AND o.archive_time IS NULL`,
    { replacements: { inboundId }, type: QueryTypes.SELECT });
  for (const { orderId } of orders) {
    try {
      await M.sequelize.transaction(async transaction => {
        const order = await M.Order.findByPk(orderId, locked(transaction));
        if (!eligible(order)) return;
        const snapshot = await M.OrderGrossProfit.findOne({ ...locked(transaction), where: { order_id: orderId } });
        if (snapshot && snapshot.snapshot_status !== 'draft') return;
        const changed = await reconcile(order, stock, transaction, { inboundId });
        if (changed.length) await require('./grossProfit').calculateAndSaveOrderGrossProfit(orderId,
          { transaction, final: false, calculatedBy: 'system' });
      });
    } catch (error) {
      console.error('采购后补齐订单成本失败，归档时重查', inboundId, orderId, error.code || error.name);
    }
  }
}

module.exports = { reconcile, afterPurchase, matchesReceipt, singleBatch };
