const labels = Object.freeze({ personal: '销售个人承担', store: '门店承担', product: '产品端承担', operations: '运营端承担' });

function readBearer(value) {
  const type = value?.type === undefined ? 'personal' : value.type;
  if (typeof type !== 'string' || !Object.hasOwn(labels, type)) {
    throw Object.assign(new Error('请选择有效的负毛利承担方'), { status: 400 });
  }
  const reason = typeof value?.reason === 'string' ? value.reason.trim() : '';
  if ((type !== 'personal' && !reason) || reason.length > 500) {
    throw Object.assign(new Error('改由门店、产品端或运营端承担时，请填写不超过500字的原因'), { status: 400 });
  }
  return { type, label: labels[type], reason };
}

function freezeBearer(bearer, snapshot, order) {
  const value = snapshot?.gross_profit_amount;
  if (value == null || value === '' || !Number.isFinite(Number(value))) {
    throw Object.assign(new Error('最终订单毛利未核算，无法记录承担金额'), { status: 409 });
  }
  return { ...bearer, amount: Number(value) < 0 ? -Number(value) : 0, storeId: order.store_id };
}

module.exports = { readBearer, freezeBearer };
