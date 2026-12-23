const { Op } = require('sequelize');
const { accessibleDistributorIds } = require('../../utils/distributorScope');
const {
  FreightPlatform,
  FreightRecord,
  FreightRecordItem,
  OrderSupplement,
  Order,
  OrderItem,
  OrderGrossProfit,
  Store,
  sequelize
} = require('../../models');
const { generateUUID } = require('../../utils');

function toMoney(value) {
  const amount = Number(value || 0);
  return Number.isFinite(amount) ? Number(amount.toFixed(2)) : 0;
}

function normalizePlatformId(value) {
  return String(value || '').trim();
}

async function resolvePlatform(platformId, platformName, transaction) {
  const id = normalizePlatformId(platformId);
  const name = String(platformName || '').trim();
  if (!id && !name) return null;
  const platform = await FreightPlatform.findOne({
    where: id ? { platform_id: id, status: 1 } : { platform_name: name, status: 1 },
    transaction
  });
  if (!platform) {
    const error = new Error('配送平台不存在或已停用');
    error.status = 400;
    throw error;
  }
  return platform;
}

async function getStoreName(storeId, transaction) {
  if (!storeId) return '';
  const store = await Store.findByPk(storeId, { attributes: ['store_id', 'name'], transaction, raw: true });
  return store?.name || '';
}

function allocateAmount(totalAmount, items) {
  const rows = Array.isArray(items) ? items : [];
  if (!rows.length) return [];
  const weights = rows.map(row => Math.max(0, Number(row.quantity || 0)));
  const weightTotal = weights.reduce((sum, value) => sum + value, 0) || rows.length;
  let allocated = 0;
  return rows.map((row, index) => {
    const quantity = Math.max(1, Number(row.quantity || 1));
    const amount = index === rows.length - 1
      ? toMoney(totalAmount - allocated)
      : toMoney(totalAmount * (weights[index] || 1) / weightTotal);
    allocated = toMoney(allocated + amount);
    return {
      ...row,
      quantity,
      allocatedAmount: amount,
      unitAmount: toMoney(amount / quantity)
    };
  });
}

function requiresExpressNo(platform) {
  return !!platform && platform.platform_id !== 'platform_other' && String(platform.platform_name).trim() !== '其他';
}

function isFreightSupplement(name) {
  return /运费|提货费用/.test(String(name || ''));
}

async function shipment({ platformId, platformName, amount, expressNo, draft = false, transaction }) {
  const platform = await resolvePlatform(platformId, platformName, transaction);
  const number = String(expressNo ?? '').trim();
  const reject = message => { throw Object.assign(new Error(message), { status: 400 }); };
  if (!platform && (Number(amount) > 0 || number)) reject('请选择配送平台');
  if (!draft && requiresExpressNo(platform) && !number) reject('请填写快递单号');
  if (number.length > 128) reject('快递单号不能超过128个字符');
  return {
    freight_platform_id: platform?.platform_id || null,
    freight_platform_name: platform?.platform_name || null,
    express_no: number || null
  };
}

async function applySupplementShipping(normalized, supplements, currentSupplements, transaction) {
  const unchanged = new Map(currentSupplements.map(row => [String(row.supplement_id), row]));
  for (const [index, row] of normalized.entries()) {
    if (!isFreightSupplement(row.item_name)) continue;
    const input = supplements[index];
    const key = String(input.supplementId || input.supplement_id || '');
    const previous = unchanged.get(key);
    unchanged.delete(key);
    const platformId = input.freightPlatformId || input.freight_platform_id || '';
    const expressNo = String(input.expressNo ?? input.express_no ?? '').trim();
    // Editing another supplement must not force a retrospective waybill or erase a saved one.
    if (previous && previous.item_id === row.item_id && Number(previous.amount) === row.amount &&
        (previous.content || '') === row.content && (previous.proof_photo_url || '') === row.proof_photo_url &&
        ((!platformId && !expressNo) || (previous.freight_platform_id === platformId && previous.express_no === expressNo))) {
      row.freight_platform_id = previous.freight_platform_id;
      row.freight_platform_name = previous.freight_platform_name;
      row.express_no = previous.express_no;
    } else {
      Object.assign(row, await shipment({ platformId, expressNo, amount: row.amount, transaction }));
    }
  }
}

async function syncFreightRecord({
  sourceType,
  sourceId,
  sourceNo,
  expressNo,
  platformId,
  platformName,
  amount,
  storeId,
  fromStoreId,
  toStoreId,
  items = [],
  status = 'active',
  user,
  transaction = null
}) {
  const numericAmount = toMoney(amount);
  const platform = await resolvePlatform(platformId, platformName, transaction);
  if (numericAmount > 0 && !platform) {
    const error = new Error('填写运费金额后请选择配送平台');
    error.status = 400;
    throw error;
  }
  const [storeName, fromStoreName, toStoreName] = await Promise.all([
    getStoreName(storeId, transaction),
    getStoreName(fromStoreId, transaction),
    getStoreName(toStoreId, transaction)
  ]);
  const existing = await FreightRecord.findOne({ where: { source_type: sourceType, source_id: sourceId }, transaction });
  const payload = {
    source_type: sourceType,
    source_id: sourceId,
    source_no: sourceNo || '',
    express_no: expressNo || null,
    platform_id: platform?.platform_id || null,
    platform_name: platform?.platform_name || String(platformName || '').trim() || null,
    amount: numericAmount,
    store_id: storeId || toStoreId || null,
    store_name: storeName || toStoreName || '',
    from_store_id: fromStoreId || null,
    from_store_name: fromStoreName,
    to_store_id: toStoreId || null,
    to_store_name: toStoreName,
    status: numericAmount > 0 ? status : 'cancelled',
    update_user: user?.name || user?.phone || 'system',
    update_time: new Date()
  };
  const record = existing
    ? await existing.update(payload, { transaction })
    : await FreightRecord.create({
        freight_id: generateUUID(),
        create_user: user?.name || user?.phone || 'system',
        create_time: new Date(),
        ...payload
      }, { transaction });

  await FreightRecordItem.destroy({ where: { freight_id: record.freight_id }, transaction });
  const allocatedRows = allocateAmount(numericAmount, items);
  if (allocatedRows.length && numericAmount > 0) {
    await FreightRecordItem.bulkCreate(allocatedRows.map(row => ({
      freight_id: record.freight_id,
      product_id: row.productId || row.product_id || null,
      sn_id: row.snId || row.sn_id || null,
      sn_code: row.snCode || row.sn_code || null,
      quantity: row.quantity,
      allocated_amount: row.allocatedAmount,
      unit_amount: row.unitAmount,
      create_time: new Date()
    })), { transaction });
  }
  return record;
}

async function setFreightRecordStatus(sourceType, sourceId, status, user, transaction = null) {
  const record = await FreightRecord.findOne({ where: { source_type: sourceType, source_id: sourceId }, transaction });
  if (!record) return null;
  await record.update({
    status,
    update_user: user?.name || user?.phone || 'system',
    update_time: new Date()
  }, { transaction });
  return record;
}

function buildFreightWhere({ startDate, endDate, storeId, platformId, sourceType, expressNo } = {}) {
  const where = {};
  if (expressNo) where.express_no = expressNo;
  if (sourceType) where.source_type = sourceType;
  if (platformId) where.platform_id = platformId;
  if (storeId) {
    where[Op.or] = [
      { store_id: storeId },
      { from_store_id: storeId },
      { to_store_id: storeId }
    ];
  }
  if (startDate || endDate) {
    const created = {};
    const occurred = {};
    if (startDate) {
      created[Op.gte] = new Date(`${startDate}T00:00:00`);
      occurred[Op.gte] = startDate;
    }
    if (endDate) {
      created[Op.lte] = new Date(`${endDate}T23:59:59`);
      occurred[Op.lte] = endDate;
    }
    where[Op.and] = [{ [Op.or]: [{ business_date: occurred }, { business_date: null, create_time: created }] }];
  }
  return where;
}

async function attachRelatedSalesOrders(rows) {
  if (!rows.length) return rows;
  const freightRows = rows.map(row => row.toJSON ? row.toJSON() : row);
  const identifiers = [...new Set(freightRows.flatMap(row => (row.items || []).flatMap(item => [
    item.product_id, item.sn_id, item.sn_code
  ])).map(value => String(value || '').trim()).filter(Boolean))];
  if (!identifiers.length) return rows;

  const orderItems = await OrderItem.findAll({
    where: {
      [Op.or]: identifiers.flatMap(value => [
        { product_id: value }, { sn_id: value }, { sn_code: value }
      ])
    },
    include: [{ model: Order, attributes: ['order_id', 'order_no', 'store_id', 'create_time', 'archive_time', 'order_status'], where: { is_deleted: 0 }, required: true }],
    attributes: ['item_id', 'order_id', 'product_id', 'sn_id', 'sn_code'],
    raw: true,
    nest: true
  });

  const candidatesByOrderItem = new Map();
  const orderIds = [...new Set(orderItems.map(item => String(item.order_id)))];
  const snapshots = orderIds.length ? await OrderGrossProfit.findAll({
    where: { order_id: { [Op.in]: orderIds }, snapshot_status: 'final' },
    attributes: ['order_id', 'supplement_details'], raw: true
  }) : [];
  const snapshotByOrder = new Map(snapshots.map(row => [String(row.order_id), row]));
  const freightIds = new Set(freightRows.map(row => String(row.freight_id)));
  const calculated = new Map();
  for (const item of orderItems) {
    const order = item.Order || item.OrderItem?.Order;
    if (!order) continue;
    const id = String(item.order_id);
    if (!calculated.has(id)) {
      const frozen = snapshotByOrder.get(id);
      let details = [];
      if (frozen) {
        try { details = typeof frozen.supplement_details === 'string' ? JSON.parse(frozen.supplement_details) : frozen.supplement_details || []; }
        catch (_) { details = []; }
        details = details.filter(line => line.source === 'freight_cost');
      } else if (!order.archive_time) {
        const GP = require('../sales/grossProfit');
        const pricing = await GP.buildProductPricingDetails(id);
        details = await GP.buildFreightCostDetails(order, null, pricing);
      }
      calculated.set(id, details);
    }
    const matched = calculated.get(id).find(line => String(line.itemId) === String(item.item_id) && freightIds.has(String(line.freightId)));
    if (matched) candidatesByOrderItem.set(String(item.item_id), matched.freightId);
  }

  const orderNosByFreight = new Map();
  for (const item of orderItems) {
    const freightId = candidatesByOrderItem.get(String(item.item_id));
    const order = item.Order || item.OrderItem?.Order;
    if (!freightId || !order?.order_no) continue;
    if (!orderNosByFreight.has(freightId)) orderNosByFreight.set(freightId, new Set());
    orderNosByFreight.get(freightId).add(String(order.order_no));
  }
  rows.forEach(row => {
    const freightId = row.freight_id;
    const orderNos = [...(orderNosByFreight.get(freightId) || [])];
    if (row.setDataValue) row.setDataValue('related_order_nos', orderNos);
    else row.related_order_nos = orderNos;
  });
  return rows;
}

// Supplement charges remain on the sales order. Never create a second cost allocation.
async function supplementRows(filters, user, offset, limit) {
  const ids = (user?.accessibleStoreIds || []).map(String);
  const orderWhere = { is_deleted: 0 };
  if (!ids.includes('*')) orderWhere.store_id = { [Op.in]: ids };
  if (filters.storeId) orderWhere[Op.and] = [{ store_id: filters.storeId }];
  const where = { is_deleted: 0, freight_platform_id: filters.platformId || { [Op.ne]: null } };
  if (filters.expressNo) where.express_no = filters.expressNo;
  if (filters.startDate || filters.endDate) {
    where.create_time = {};
    if (filters.startDate) where.create_time[Op.gte] = new Date(`${filters.startDate}T00:00:00`);
    if (filters.endDate) where.create_time[Op.lte] = new Date(`${filters.endDate}T23:59:59`);
  }
  const query = {
    where, include: [{ model: Order, required: true, where: orderWhere,
      attributes: ['order_id','order_no','store_id'], include: [{model: Store, attributes:['name']}] }],
    order: [['create_time','DESC'],['supplement_id','DESC']]
  };
  const result = limit === undefined ? { rows: await OrderSupplement.findAll(query) }
    : await OrderSupplement.findAndCountAll({ ...query, offset, limit });
  return { count: result.count, rows: result.rows.map(row => ({
    freight_id: row.supplement_id, source_type:'supplement', source_no:row.Order.order_no,
    platform_name:row.freight_platform_name, express_no:row.express_no, amount:row.amount,
    related_order_nos:[row.Order.order_no], store_name:row.Order.Store?.name || row.Order.store_id,
    status:'active', create_user:row.create_user, create_time:row.create_time
  })) };
}

function scopedFreightWhere(filters, user) {
  const where = buildFreightWhere(filters);
  const accessibleStoreIds = user?.accessibleStoreIds || [];
  const distributors = accessibleDistributorIds(user);
  const branches = [
    { distributor_id: null, [Op.or]: accessibleStoreIds.includes('*') ? [{ freight_id: { [Op.ne]: null } }]
      : [{ store_id: { [Op.in]: accessibleStoreIds } }, { from_store_id: { [Op.in]: accessibleStoreIds } },
        { to_store_id: { [Op.in]: accessibleStoreIds } }] },
    { distributor_id: distributors.includes('*') ? { [Op.ne]: null } : { [Op.in]: distributors } }
  ];
  where[Op.and] = [...(where[Op.and] || []), { [Op.or]: branches }];
  return where;
}

async function listFreightRecords({ filters = {}, user, page = 1, pageSize = 20 } = {}) {
  const where = scopedFreightWhere(filters, user);
  const limit = Math.min(Math.max(Number(pageSize) || 20, 1), 200);
  const currentPage = Math.max(Number(page) || 1, 1);
  const offset = (currentPage - 1) * limit;
  if (filters.sourceType === 'supplement') return supplementRows(filters, user, offset, limit);
  const result = await FreightRecord.findAndCountAll({
    where,
    include: [{ model: FreightRecordItem, as: 'items', attributes: ['item_id', 'product_id', 'sn_id', 'sn_code', 'quantity', 'allocated_amount', 'unit_amount'] }],
    order: [['create_time', 'DESC'], ['freight_id', 'DESC']],
    offset: (currentPage - 1) * limit,
    limit,
    distinct: true
  });
  await attachRelatedSalesOrders(result.rows);
  if (filters.expressNo && !filters.sourceType) {
    const sales = await supplementRows(filters, user, Math.max(0, offset - result.count), limit);
    result.count += sales.count;
    result.rows.push(...sales.rows.slice(0, limit - result.rows.length));
  }
  return result;
}

async function getFreightExportRows({ filters = {}, user } = {}) {
  const where = scopedFreightWhere(filters, user);
  if (filters.sourceType === 'supplement') return (await supplementRows(filters, user)).rows;
  const rows = await FreightRecord.findAll({
    where,
    include: [{ model: FreightRecordItem, as: 'items', attributes: ['product_id', 'sn_code', 'quantity', 'allocated_amount', 'unit_amount'] }],
    order: [['create_time', 'DESC'], ['freight_id', 'DESC']]
  });
  await attachRelatedSalesOrders(rows);
  if (filters.expressNo && !filters.sourceType) rows.push(...(await supplementRows(filters, user)).rows);
  return rows;
}

module.exports = {
  requiresExpressNo, shipment, isFreightSupplement, applySupplementShipping,
  toMoney,
  syncFreightRecord,
  setFreightRecordStatus,
  buildFreightWhere,
  listFreightRecords,
  getFreightExportRows
};
