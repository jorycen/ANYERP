const { Op } = require('sequelize');
const { DailyStatementDetail } = require('../../models');
const { dailyDetailScope, isDailyDetailSettled } = require('../finance/dailySettlementStatus');

async function loadOrderDailySettlement(orderIds) {
  const statuses = new Map(orderIds.map(id => [String(id), 'unsettled']));
  if (!orderIds.length) return statuses;

  const details = await DailyStatementDetail.findAll({
    attributes: ['order_id', 'settled', 'settled_at'],
    where: { order_id: { [Op.in]: orderIds }, [Op.or]: dailyDetailScope },
    raw: true
  });
  const settledOrders = new Set();
  const pendingOrders = new Set();
  for (const detail of details) {
    const orders = isDailyDetailSettled(detail) ? settledOrders : pendingOrders;
    orders.add(String(detail.order_id));
  }
  for (const id of settledOrders) {
    statuses.set(id, pendingOrders.has(id) ? 'partial' : 'settled');
  }
  return statuses;
}

module.exports = { loadOrderDailySettlement };
