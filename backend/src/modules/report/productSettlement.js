const {
  Order,
  OrderItem,
  OrderGrossProfit,
  SalesReturnRequestItem,
  Product,
  ProductPrice,
  ProductSn,
  Store,
  ProductSettlementOrder,
  ProductSettlementItem,
  ProductSettlementAdjustment,
  ProductSettlementAdjustmentItem,
  RebateEstimate,
  sequelize
} = require('../../models');
const { Op, QueryTypes } = require('sequelize');
const { generateUUID } = require('../../utils');
const { externalIncomeSql, policyIncomeSql, pendingPolicySql, bearerIncomeSql } = require('./productIncomeSql');

const PRODUCT_SETTLEMENT_FORMULA_VERSION = 'PRODUCT_GP_V1_20260831';
const ARCHIVED_ORDER_STATUSES = new Set(['已归档', 'completed', 'archived']);

function toNumber(value) {
  const number = Number(value || 0);
  return Number.isFinite(number) ? number : 0;
}

function money(value) {
  return Number(toNumber(value).toFixed(2));
}

function parseJsonArray(value) {
  if (Array.isArray(value)) return value;
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

function normalizePricingDetails(snapshot) {
  const rows = parseJsonArray(snapshot?.product_pricing_details || snapshot?.settlement_cost_details);
  return new Map(rows.map(row => [String(row.itemId ?? row.item_id ?? ''), row]));
}

function buildProductSettlementItem({ item, product, productPrice, productPricingDetail, sn }) {
  const quantity = Math.max(1, Math.trunc(toNumber(item.quantity) || 1));
  const productUnitPrice = money(
    productPricingDetail?.unitPricing
      ?? productPricingDetail?.unit_pricing
      ?? productPrice?.standard_price
  );
  const productPriceSource = String(
    productPricingDetail?.source
      || (productPricingDetail?.isSpecialPrice ? 'sn_special_price' : 'product_standard_price')
  );

  const isSn = Boolean(item.sn_id || item.sn_code || Number(product?.need_sn) === 1);
  const unresolved = require('../../utils/costKnowledge').unresolvedSaleCost(productPricingDetail);
  const lockedZeroCost = Number(productPrice?.cost_price_locked || 0) === 1
    && require('../../utils/costKnowledge').costAmount(productPrice?.cost_price) === 0;
  const confirmedNonPurchaseCost = ['GIFT', 'SALES_COMPONENT_RECOVERY'].includes(productPricingDetail?.nonPurchaseSource)
    && productPricingDetail?.purchasePriceKnown === true
    && require('../../utils/costKnowledge').costAmount(productPricingDetail.purchasePrice) !== null;
  const frozenCost = require('../../utils/costKnowledge').knownCost(productPricingDetail?.purchasePrice,
    productPricingDetail?.purchasePriceKnown === true);
  const { costAmount } = require('../../utils/costKnowledge');
  const original = costAmount(item.original_inventory_cost);
  const rawCost = unresolved ? null : frozenCost ?? (lockedZeroCost ? 0 : original ??
    (isSn ? costAmount(item.original_pickup_price) ?? costAmount(sn?.inbound_price) ?? costAmount(sn?.original_pickup_price) : null));
  const purchaseUnitCost = money(rawCost);
  const pricingKnown = !productPriceSource.startsWith('missing_') && require('../../utils/costKnowledge').costAmount(productPricingDetail?.unitPricing
    ?? productPricingDetail?.unit_pricing ?? productPrice?.standard_price) !== null;
  const costStatus = !unresolved && pricingKnown && rawCost !== null ? 'ready' : 'pending';
  const costMethod = lockedZeroCost ? 'manual_locked_cost' : isSn ? 'sn_actual_cost' : 'weighted_average';
  const costSource = productPricingDetail?.recoveryFinancialAllocationPending === true || productPricingDetail?.nonPurchaseSource === 'SALES_COMPONENT_RECOVERY'
    ? 'sales_component_recovery_value' : unresolved ? 'missing_sale_cost' : confirmedNonPurchaseCost ? 'approved_non_purchase_receipt' : frozenCost !== null ? 'frozen_purchase_cost' : lockedZeroCost ? 'locked_zero_inventory_cost' : isSn
    ? (rawCost !== null
      ? 'order_item_or_sn_inbound_cost' : 'missing_sn_cost')
    : (original !== null ? 'order_item_cost_snapshot' : 'missing_sale_cost');
  const basis = productPricingDetail?.purchaseTaxBasis;
  const exact = require('../sales/stockEvidence').frozenAmounts(basis,quantity);
  const productPricingAmount = exact && !productPricingDetail.isCompanyPriced
    ? money(productPricingDetail.pricingAmount) : money(productUnitPrice * quantity);
  const purchaseCostAmount = exact ? exact.purchaseAmount : money(purchaseUnitCost * quantity);

  return {
    source_order_item_id: item.item_id,
    product_id: item.product_id || null,
    product_name: item.product_name || product?.name || '',
    pn_code: item.pn_code || '',
    sn_id: item.sn_id || sn?.sn_id || null,
    sn_code: item.sn_code || sn?.sn_code || '',
    quantity,
    ...(exact ? {exactPricingAmount:productPricingAmount} : {}),
    product_unit_price: productUnitPrice,
    product_price_source: productPriceSource,
    purchase_unit_cost: purchaseUnitCost,
    purchase_cost_amount: purchaseCostAmount,
    cost_method: basis?.valuation === 'moving_average' ? 'moving_average' : costMethod,
    cost_source: costSource,
    cost_status: costStatus,
    gross_profit_amount: costStatus === 'ready'
      ? money(productPricingAmount - purchaseCostAmount)
      : 0
  };
}

function summarizeProductSettlementItems(items) {
  const productPricingAmount = money(items.reduce((sum, item) => sum + (item.exactPricingAmount ??
    toNumber(item.product_unit_price) * toNumber(item.quantity)), 0));
  const purchaseCostAmount = money(items.reduce((sum, item) => sum + toNumber(item.purchase_cost_amount), 0));
  const costPendingAmount = money(items
    .filter(item => item.cost_status !== 'ready')
    .reduce((sum, item) => sum + toNumber(item.product_unit_price) * toNumber(item.quantity), 0));
  const grossProfitAmount = items.some(item => item.cost_status !== 'ready')
    ? 0
    : money(productPricingAmount - purchaseCostAmount);
  return {
    productPricingAmount,
    purchaseCostAmount,
    costPendingAmount,
    grossProfitAmount,
    status: items.some(item => item.cost_status !== 'ready') ? 'cost_pending' : 'posted'
  };
}

async function createProductSettlementOrder({ orderId, transaction = null, createdBy = 'system' } = {}) {
  const existing = await ProductSettlementOrder.findOne({
    where: { source_order_id: orderId },
    transaction,
    lock: transaction?.LOCK?.UPDATE
  });
  if (existing) return existing;

  const order = await Order.findByPk(orderId, { transaction, raw: true });
  if (!order) throw new Error(`销售订单不存在：${orderId}`);
  if (!ARCHIVED_ORDER_STATUSES.has(String(order.order_status || ''))) {
    throw new Error('只有最终归档的销售订单可以生成产品端结算单');
  }

  const [items, snapshot, store] = await Promise.all([
    OrderItem.findAll({ where: { order_id: orderId }, transaction, raw: true }),
    OrderGrossProfit.findOne({ where: { order_id: orderId }, transaction, raw: true }),
    Store.findByPk(order.store_id, { attributes: ['store_id', 'distributor_id', 'region_id'], transaction, raw: true })
  ]);
  const productIds = [...new Set(items.map(item => item.product_id).filter(Boolean))];
  const snCodes = [...new Set(items.map(item => item.sn_code).filter(Boolean))];
  const [products, prices, sns] = await Promise.all([
    productIds.length ? Product.findAll({ where: { product_id: { [Op.in]: productIds } }, transaction, raw: true }) : [],
    productIds.length ? ProductPrice.findAll({ where: { product_id: { [Op.in]: productIds } }, transaction, raw: true }) : [],
    snCodes.length ? ProductSn.findAll({ where: { sn_code: { [Op.in]: snCodes } }, transaction, raw: true }) : []
  ]);
  const productMap = new Map(products.map(product => [String(product.product_id), product]));
  const priceMap = new Map(prices.map(price => [String(price.product_id), price]));
  const snMap = new Map(sns.map(sn => [`${sn.product_id}:${sn.sn_code}`, sn]));
  const pricingMap = normalizePricingDetails(snapshot);
  const settlementItems = items.map(item => buildProductSettlementItem({
    item,
    product: productMap.get(String(item.product_id || '')),
    productPrice: priceMap.get(String(item.product_id || '')),
    productPricingDetail: pricingMap.get(String(item.item_id)) || null,
    sn: snMap.get(`${item.product_id}:${item.sn_code || ''}`) || null
  }));
  const summary = summarizeProductSettlementItems(settlementItems);
  const settlementId = generateUUID();
  const settlement = await ProductSettlementOrder.create({
    settlement_id: settlementId,
    settlement_no: `PSET${String(order.order_no || settlementId).replace(/[^A-Za-z0-9]/g, '').slice(-24)}`,
    source_order_id: order.order_id,
    source_order_no: order.order_no,
    distributor_id: store?.distributor_id || null,
    region_id: store?.region_id || null,
    store_id: order.store_id,
    business_date: order.create_time || new Date(),
    product_pricing_amount: summary.productPricingAmount,
    purchase_cost_amount: summary.purchaseCostAmount,
    gross_profit_amount: summary.grossProfitAmount,
    cost_pending_amount: summary.costPendingAmount,
    status: summary.status,
    formula_version: PRODUCT_SETTLEMENT_FORMULA_VERSION,
    create_user: createdBy,
    create_time: new Date(),
    update_time: new Date()
  }, { transaction });
  await ProductSettlementItem.bulkCreate(
    settlementItems.map(({exactPricingAmount,...item}) => ({ settlement_id: settlementId, create_time: new Date(), ...item })),
    { transaction }
  );
  return settlement;
}

async function createProductSettlementReturnAdjustment({ returnRequest, transaction = null, createdBy = 'system' } = {}) {
  if (!returnRequest?.return_id || !returnRequest?.order_id) return null;
  const existing = await ProductSettlementAdjustment.findOne({
    where: { source_return_id: returnRequest.return_id },
    transaction,
    lock: transaction?.LOCK?.UPDATE
  });
  if (existing) return existing;

  const sourceSettlement = await ProductSettlementOrder.findOne({
    where: { source_order_id: returnRequest.order_id },
    include: [{ model: ProductSettlementItem, as: 'items' }],
    transaction,
    lock: transaction?.LOCK?.UPDATE
  });
  if (!sourceSettlement) return null;
  const returnItems = await SalesReturnRequestItem.findAll({
    where: { return_id: returnRequest.return_id },
    transaction,
    raw: true
  });
  const costItems = await require('./soldCostRevision').effective(sourceSettlement.items || [], transaction);
  const sourceItems = new Map(costItems.map(require('./zeroSettlement').resolveZero).map(item => [String(item.source_order_item_id), item]));
  const adjustmentItems = [];
  for (const returnItem of returnItems) {
    const sourceItem = sourceItems.get(String(returnItem.order_item_id));
    if (!sourceItem) continue;
    const quantity = Math.min(
      Math.max(1, Math.trunc(toNumber(returnItem.quantity) || 1)),
      Math.max(1, Math.trunc(toNumber(sourceItem.quantity) || 1))
    );
    const full = quantity === Number(sourceItem.quantity) && sourceItem.purchase_cost_amount != null &&
      sourceItem.gross_profit_amount != null && sourceItem.cost_status === 'ready';
    const productPricingAmount = full ? -money(Number(sourceItem.purchase_cost_amount)+Number(sourceItem.gross_profit_amount))
      : -money(toNumber(sourceItem.product_unit_price) * quantity);
    const purchaseCostAmount = sourceItem.cost_status === 'ready'
      ? -money(full ? sourceItem.purchase_cost_amount : toNumber(sourceItem.purchase_unit_cost) * quantity)
      : 0;
    adjustmentItems.push({
      source_return_item_id: returnItem.item_id,
      source_order_item_id: sourceItem.source_order_item_id,
      product_id: sourceItem.product_id,
      product_name: sourceItem.product_name,
      pn_code: sourceItem.pn_code,
      sn_id: sourceItem.sn_id,
      sn_code: sourceItem.sn_code,
      quantity: -quantity,
      product_unit_price: sourceItem.product_unit_price,
      product_pricing_amount: productPricingAmount,
      purchase_unit_cost: sourceItem.purchase_unit_cost,
      purchase_cost_amount: purchaseCostAmount,
      cost_method: sourceItem.cost_method,
      cost_status: sourceItem.cost_status,
      gross_profit_amount: sourceItem.cost_status === 'ready'
        ? money(productPricingAmount - purchaseCostAmount)
        : 0
    });
  }
  if (!adjustmentItems.length) return null;

  const ready = adjustmentItems.every(item => item.cost_status === 'ready');
  const summary = {
    productPricingAmount: money(adjustmentItems.reduce((sum, item) => sum + toNumber(item.product_pricing_amount), 0)),
    purchaseCostAmount: money(adjustmentItems.reduce((sum, item) => sum + toNumber(item.purchase_cost_amount), 0)),
    grossProfitAmount: ready ? money(adjustmentItems.reduce((sum, item) => sum + toNumber(item.gross_profit_amount), 0)) : 0,
    costPendingAmount: ready ? 0 : money(adjustmentItems.reduce((sum, item) => sum + Math.abs(toNumber(item.product_pricing_amount)), 0)),
    status: ready ? 'posted' : 'cost_pending'
  };
  const adjustmentId = generateUUID();
  const adjustment = await ProductSettlementAdjustment.create({
    adjustment_id: adjustmentId,
    adjustment_no: `PSET-RET-${String(returnRequest.return_no || adjustmentId).replace(/[^A-Za-z0-9]/g, '').slice(-22)}`,
    source_return_id: returnRequest.return_id,
    source_return_no: returnRequest.return_no,
    source_order_id: sourceSettlement.source_order_id,
    source_order_no: sourceSettlement.source_order_no,
    distributor_id: sourceSettlement.distributor_id,
    region_id: sourceSettlement.region_id,
    store_id: sourceSettlement.store_id,
    business_date: returnRequest.update_time || returnRequest.create_time || new Date(),
    product_pricing_amount: summary.productPricingAmount,
    purchase_cost_amount: summary.purchaseCostAmount,
    gross_profit_amount: summary.grossProfitAmount,
    cost_pending_amount: summary.costPendingAmount,
    status: summary.status,
    formula_version: PRODUCT_SETTLEMENT_FORMULA_VERSION,
    create_user: createdBy,
    create_time: new Date()
  }, { transaction });
  await ProductSettlementAdjustmentItem.bulkCreate(
    adjustmentItems.map(item => ({ adjustment_id: adjustmentId, create_time: new Date(), ...item })),
    { transaction }
  );
  return adjustment;
}

async function queryProductSettlementSummary({ startDate, endDate, storeIds = [] } = {}) {
  const endExclusive = new Date(new Date(`${String(endDate).slice(0, 10)}T00:00:00+08:00`).getTime() + 86400000);
  const data = await listProductSettlementOrders({ storeIds, startDate: new Date(`${String(startDate).slice(0, 10)}T00:00:00+08:00`), endDate: endExclusive, pageSize: 1 });
  return { ...data.summary, orderCount: data.summary.orderCount, costPendingOrderCount: data.summary.costPendingOrderCount };
}

function buildProductSettlementEntrySql({
  storeIds = [],
  startDate,
  endDate,
  status,
  entryType,
  keyword,
  settlementNo,
  sourceOrderNo
} = {}) {
  const conditions = ['entries.STORE_ID IN (:storeIds)'];
  const replacements = { storeIds: storeIds.length ? storeIds : ['__NO_STORE__'] };
  if (startDate) {
    conditions.push('entries.BUSINESS_DATE >= :startDate');
    replacements.startDate = startDate;
  }
  if (endDate) {
    conditions.push('entries.BUSINESS_DATE < :endDate');
    replacements.endDate = endDate;
  }
  if (status) {
    conditions.push('entries.STATUS = :status');
    replacements.status = status;
  }
  if (['sale', 'return', 'education', 'manufacturer', 'external', 'external_return', 'bearer'].includes(entryType)) {
    conditions.push('entries.ENTRY_TYPE = :entryType');
    replacements.entryType = entryType;
  }
  if (settlementNo) {
    conditions.push('entries.ENTRY_NO LIKE :settlementNo');
    replacements.settlementNo = `%${settlementNo}%`;
  }
  if (sourceOrderNo) {
    conditions.push('entries.SOURCE_ORDER_NO LIKE :sourceOrderNo');
    replacements.sourceOrderNo = `%${sourceOrderNo}%`;
  }
  if (keyword) {
    replacements.itemKeyword = `%${keyword}%`;
    conditions.push(`(
      EXISTS (SELECT 1 FROM T_ORDER_ITEM oi WHERE oi.ORDER_ID = entries.SOURCE_ORDER_ID
        AND (oi.PRODUCT_NAME LIKE :itemKeyword OR oi.PN_CODE LIKE :itemKeyword OR oi.SN_CODE LIKE :itemKeyword))
      OR EXISTS (
        SELECT 1 FROM T_PRODUCT_SETTLEMENT_ITEM item
         WHERE item.SETTLEMENT_ID = entries.ENTRY_ID
           AND (item.PRODUCT_NAME LIKE :itemKeyword OR item.PN_CODE LIKE :itemKeyword OR item.SN_CODE LIKE :itemKeyword)
      )
      OR EXISTS (
        SELECT 1 FROM T_PRODUCT_SETTLEMENT_ADJUSTMENT_ITEM item
         WHERE item.ADJUSTMENT_ID = entries.ENTRY_ID
           AND (item.PRODUCT_NAME LIKE :itemKeyword OR item.PN_CODE LIKE :itemKeyword OR item.SN_CODE LIKE :itemKeyword)
      )
      OR EXISTS (
        SELECT 1 FROM T_RESOURCE_RIGHT_CHANGE_ORDER resource_entry
        INNER JOIN T_ORDER_ITEM item ON item.ORDER_ID = resource_entry.RELATED_SALE_ORDER_ID AND item.SN_ID = resource_entry.SN_ID
        WHERE resource_entry.CHANGE_ID = entries.ENTRY_ID
          AND (item.PRODUCT_NAME LIKE :itemKeyword OR item.PN_CODE LIKE :itemKeyword OR item.SN_CODE LIKE :itemKeyword)
      )
    )`);
  }
  return {
    sql: `
      SELECT entries.*, store.NAME AS STORE_NAME
        FROM (
          SELECT 'sale' AS ENTRY_TYPE,
                 SETTLEMENT_ID AS ENTRY_ID,
                 SETTLEMENT_NO AS ENTRY_NO,
                 SOURCE_ORDER_ID,
                 SOURCE_ORDER_NO,
                 DISTRIBUTOR_ID,
                 REGION_ID,
                 STORE_ID,
                 BUSINESS_DATE,
                 PRODUCT_PRICING_AMOUNT + COALESCE(costOrder.priceDelta,0) AS PRODUCT_PRICING_AMOUNT,
                 PURCHASE_COST_AMOUNT + COALESCE(costOrder.costDelta,0) AS PURCHASE_COST_AMOUNT,
                 COALESCE(projected.zeroGross,GROSS_PROFIT_AMOUNT) + COALESCE(costOrder.priceDelta,0) - COALESCE(costOrder.costDelta,0) AS GROSS_PROFIT_AMOUNT,
                 IF(projected.zeroId IS NULL,COST_PENDING_AMOUNT,0) AS COST_PENDING_AMOUNT,
                 IF(projected.zeroId IS NULL,STATUS,'posted') AS STATUS,
                 FORMULA_VERSION
            FROM T_PRODUCT_SETTLEMENT_ORDER originalSale
            ${require('./zeroSettlement').projectionJoin(false)}
            ${require('./soldCostRevision').join('originalSale')}
          UNION ALL
          SELECT 'return' AS ENTRY_TYPE,
                 ADJUSTMENT_ID AS ENTRY_ID,
                 ADJUSTMENT_NO AS ENTRY_NO,
                 SOURCE_ORDER_ID,
                 SOURCE_ORDER_NO,
                 DISTRIBUTOR_ID,
                 REGION_ID,
                 STORE_ID,
                 BUSINESS_DATE,
                 PRODUCT_PRICING_AMOUNT,
                 PURCHASE_COST_AMOUNT,
                 COALESCE(projected.zeroGross,GROSS_PROFIT_AMOUNT) AS GROSS_PROFIT_AMOUNT,
                 IF(projected.zeroId IS NULL,COST_PENDING_AMOUNT,0) AS COST_PENDING_AMOUNT,
                 IF(projected.zeroId IS NULL,STATUS,'posted') AS STATUS,
                 FORMULA_VERSION
            FROM T_PRODUCT_SETTLEMENT_ADJUSTMENT originalReturn
            ${require('./zeroSettlement').projectionJoin(true)}
          UNION ALL
          ${policyIncomeSql()}
          UNION ALL
          ${pendingPolicySql()}
          UNION ALL
          ${externalIncomeSql()}
          UNION ALL
          ${bearerIncomeSql()}
        ) entries
        LEFT JOIN T_STORE store ON store.STORE_ID = entries.STORE_ID
       WHERE ${conditions.join(' AND ')}`,
    replacements
  };
}

function explainSettlementItem(item) {
  item = require('./zeroSettlement').resolveZero(item);
  const pending = item.cost_status !== 'ready';
  const reasons = [];
  if (pending) {
    if (item.product_unit_price == null || !item.product_price_source || item.product_price_source.startsWith('missing_')) reasons.push('缺少定价来源，请核对原单（允许零元定价）');
    if (item.purchase_unit_cost == null || !item.cost_source || item.cost_source.startsWith('missing_')) reasons.push('缺少采购成本来源，请核对原采购入库或销售快照');
    if (!reasons.length) reasons.push('历史结算仍为待补状态，需核对原始成本证据');
  }
  const sources = {
    corrected_sn_cost: '已售SN采购成本纠错', approved_settlement_price_correction: '已审批结算定价纠错',
    missing_sale_cost: '销售成本来源待核实',
    approved_non_purchase_receipt: '已审批回收/获赠库存成本',
    frozen_purchase_cost: '已确认采购成本快照',
    sales_component_recovery_value: '拆机回收经营确认价值（公司财务成本分摊待核实）',
    manual_sold_cost: '已售商品人工补录采购成本', locked_zero_inventory_cost: '人工锁定零成本', order_item_or_sn_inbound_cost: '订单或SN入库成本',
    missing_sn_cost: '未取得SN成本', order_item_cost_snapshot: '订单成本快照',
    product_price_cost_price: '商品库存成本', sn_special_price: 'SN特价', product_standard_price: '产品标准定价'
  };
  return { ...item,
    canSupplementCost: pending && toNumber(item.purchase_unit_cost) <= 0 && item.cost_source !== 'manual_sold_cost',
    priceSourceLabel: sources[item.product_price_source] || item.product_price_source || '原销售结算定价',
    costSourceLabel: sources[item.cost_source] || item.cost_source || '原销售结算成本',
    pendingReason: reasons.join('；'),
    calculation: pending ? '待核实，本项未确认毛利' :
      item.purchase_cost_amount!=null && money((item.product_unit_price-item.purchase_unit_cost)*item.quantity)!==money(item.gross_profit_amount)
        ? `按整行金额核算，${money(Number(item.purchase_cost_amount)+Number(item.gross_profit_amount))} - ${money(item.purchase_cost_amount)} = ${money(item.gross_profit_amount)}`
        : `（${money(item.product_unit_price)} - ${money(item.purchase_unit_cost)}） × ${toNumber(item.quantity)} = ${money(item.gross_profit_amount)}`
  };
}

async function listProductSettlementOrders({
  storeIds = [],
  startDate,
  endDate,
  status,
  entryType,
  keyword,
  settlementNo,
  sourceOrderNo,
  page = 1,
  pageSize = 20,
  maxPageSize = 100
} = {}) {
  const safePage = Math.max(1, Number.parseInt(page, 10) || 1);
  const safeMaxPageSize = Math.max(1, Number.parseInt(maxPageSize, 10) || 100);
  const safePageSize = Math.min(safeMaxPageSize, Math.max(1, Number.parseInt(pageSize, 10) || 20));
  const query = buildProductSettlementEntrySql({
    storeIds,
    startDate,
    endDate,
    status,
    entryType,
    keyword,
    settlementNo,
    sourceOrderNo
  });
  const summaryRows = await sequelize.query(
    `SELECT COUNT(*) AS total,
            ROUND(COALESCE(SUM(PRODUCT_PRICING_AMOUNT), 0), 2) AS productPricingAmount,
            ROUND(COALESCE(SUM(PURCHASE_COST_AMOUNT), 0), 2) AS purchaseCostAmount,
            ROUND(COALESCE(SUM(CASE WHEN STATUS = 'posted' AND ENTRY_TYPE IN ('sale','return','bearer') THEN GROSS_PROFIT_AMOUNT ELSE 0 END), 0), 2) AS grossProfitAmount,
            ROUND(COALESCE(SUM(CASE WHEN STATUS = 'posted' AND ENTRY_TYPE IN ('external','external_return') THEN GROSS_PROFIT_AMOUNT ELSE 0 END), 0), 2) AS externalFeeAmount,
            ROUND(COALESCE(SUM(CASE WHEN STATUS = 'posted' AND ENTRY_TYPE IN ('education','manufacturer') THEN GROSS_PROFIT_AMOUNT ELSE 0 END), 0), 2) AS realizedPolicyIncomeAmount,
            ROUND(COALESCE(SUM(CASE WHEN STATUS = 'policy_pending' THEN GROSS_PROFIT_AMOUNT ELSE 0 END), 0), 2) AS estimatedPolicyIncomeAmount,
            COUNT(CASE WHEN STATUS = 'posted' AND ENTRY_TYPE IN ('sale','return') THEN 1 END) AS orderCount,
            COUNT(CASE WHEN STATUS = 'cost_pending' THEN 1 END) AS costPendingOrderCount,
            ROUND(COALESCE(SUM(COST_PENDING_AMOUNT), 0), 2) AS costPendingAmount
       FROM (${query.sql}) filtered_entries`,
    { replacements: query.replacements, type: QueryTypes.SELECT }
  );
  const rows = await sequelize.query(
    `${query.sql}
      ORDER BY entries.BUSINESS_DATE DESC, entries.ENTRY_ID DESC
      LIMIT ${safePageSize} OFFSET ${(safePage - 1) * safePageSize}`,
    { replacements: query.replacements, type: QueryTypes.SELECT }
  );
  const policyEntryIds = rows.filter(row => ['education','manufacturer'].includes(row.ENTRY_TYPE) && row.STATUS === 'posted').map(row => row.ENTRY_ID);
  const policyEntries = policyEntryIds.length ? await require('../../models').ProductProfitIncome.findAll({ where: { entry_id: { [Op.in]: policyEntryIds } }, attributes: ['entry_id','settlement_id'], raw: true }) : [];
  const policySettlementIds = new Map(policyEntries.map(row => [row.entry_id, row.settlement_id]));
  const saleIds = rows.filter(row => row.ENTRY_TYPE === 'sale').map(row => row.ENTRY_ID);
  const returnIds = rows.filter(row => row.ENTRY_TYPE === 'return').map(row => row.ENTRY_ID);
  const [saleItems, returnItems] = await Promise.all([
    saleIds.length ? ProductSettlementItem.findAll({ where: { settlement_id: { [Op.in]: saleIds } }, raw: true }) : [],
    returnIds.length ? ProductSettlementAdjustmentItem.findAll({ where: { adjustment_id: { [Op.in]: returnIds } }, raw: true }) : []
  ]);
  const sourceIds = returnItems.filter(i => i.cost_status === 'pending').map(i => i.source_order_item_id);
  if (sourceIds.length) {
    const originals = await ProductSettlementItem.findAll({ where:{ source_order_item_id:{ [Op.in]:sourceIds } },
      attributes:['source_order_item_id','cost_source','product_price_source'], raw:true });
    const byId = new Map(originals.map(i => [String(i.source_order_item_id), i]));
    for (const line of returnItems) Object.assign(line, byId.get(String(line.source_order_item_id)));
  }
  const details = new Map();
  const saleDetails = await require('./soldCostRevision').effective(saleItems, null, true);
  for (const [type, items, key] of [['sale', saleDetails, 'settlement_id'], ['return', returnItems, 'adjustment_id']]) {
    for (const item of items) {
      const id = `${type}:${item[key]}`;
      if (!details.has(id)) details.set(id, []);
      details.get(id).push(explainSettlementItem(item));
    }
  }
  const summary = summaryRows[0] || {};
  const policy = summary;
  const baseGrossProfitAmount = money(summary.grossProfitAmount);
  const realizedPolicyIncomeAmount = money(policy.realizedPolicyIncomeAmount);
  return {
    items: rows.map(row => ({
      items: details.get(`${row.ENTRY_TYPE}:${row.ENTRY_ID}`) || [],
      pendingCostReason: (details.get(`${row.ENTRY_TYPE}:${row.ENTRY_ID}`) || []).filter(item => item.pendingReason).map(item => `${item.product_name || item.pn_code || '商品'}：${item.pendingReason}`).join('；') || (row.STATUS === 'cost_pending' ? '缺少明细，请核查历史结算数据' : ''),
      calculationNote: row.ENTRY_TYPE === 'bearer' ? '审批确认的负毛利承担；与销售端等额反向，公司总毛利不变；退货按累计比例冲回'
        : ['education', 'manufacturer'].includes(row.ENTRY_TYPE)
        ? (row.STATUS === 'policy_pending' ? '返利池待整笔核销，暂不计入产品端毛利' : '返利整笔核销确认收益；撤销核销按原确认额负向冲回')
        : ['external', 'external_return'].includes(row.ENTRY_TYPE) ? '原销售归档快照已扣外调费转入产品端；退单按原销售冲回比例扣回'
        : row.STATUS === 'cost_pending' ? '存在待补商品，整单提货差暂不确认；待补金额为待补商品定价额' : '产品定价合计 − 实际采购成本合计；退货按原结算快照负向冲回',
      entryType: row.ENTRY_TYPE,
      entryId: row.ENTRY_ID,
      policySettlementId: ['education','manufacturer'].includes(row.ENTRY_TYPE) ? (row.STATUS === 'policy_pending' ? row.ENTRY_ID : policySettlementIds.get(row.ENTRY_ID)) : null,
      entryNo: row.ENTRY_NO,
      settlementId: row.ENTRY_TYPE === 'sale' ? row.ENTRY_ID : null,
      settlementNo: row.ENTRY_TYPE === 'sale' ? row.ENTRY_NO : null,
      sourceOrderId: row.SOURCE_ORDER_ID,
      sourceOrderNo: row.SOURCE_ORDER_NO,
      distributorId: row.DISTRIBUTOR_ID,
      regionId: row.REGION_ID,
      storeId: row.STORE_ID,
      storeName: row.STORE_NAME || '',
      businessDate: row.BUSINESS_DATE,
      productPricingAmount: money(row.PRODUCT_PRICING_AMOUNT),
      purchaseCostAmount: money(row.PURCHASE_COST_AMOUNT),
      grossProfitAmount: ['policy_pending', 'cost_pending'].includes(row.STATUS) ? null : money(row.GROSS_PROFIT_AMOUNT),
      policyPendingAmount: row.STATUS === 'policy_pending' ? money(row.GROSS_PROFIT_AMOUNT) : 0,
      costPendingAmount: money(row.COST_PENDING_AMOUNT),
      status: row.STATUS,
      formulaVersion: row.FORMULA_VERSION
    })),
    total: Number(summary.total || 0),
    page: safePage,
    pageSize: safePageSize,
    summary: {
      productPricingAmount: money(summary.productPricingAmount),
      purchaseCostAmount: money(summary.purchaseCostAmount),
      grossProfitAmount: baseGrossProfitAmount,
      costPendingAmount: money(summary.costPendingAmount),
      externalFeeAmount: money(summary.externalFeeAmount),
      orderCount: Number(summary.orderCount || 0),
      costPendingOrderCount: Number(summary.costPendingOrderCount || 0),
      realizedPolicyIncomeAmount,
      estimatedPolicyIncomeAmount: money(policy.estimatedPolicyIncomeAmount),
      realizedGrossProfitAmount: money(baseGrossProfitAmount + money(summary.externalFeeAmount) + realizedPolicyIncomeAmount)
    }
  };
}

module.exports = {
  PRODUCT_SETTLEMENT_FORMULA_VERSION,
  createProductSettlementOrder,
  createProductSettlementReturnAdjustment,
  queryProductSettlementSummary,
  listProductSettlementOrders,
  _test: {
    explainSettlementItem,
    buildProductSettlementItem,
    summarizeProductSettlementItems,
    normalizePricingDetails,
    buildProductSettlementEntrySql
  }
};
