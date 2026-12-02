function isMallCoupon(payment) {
  if (payment?.couponSnapshot?.kind) return payment.couponSnapshot.kind === 'mall';
  const name = String(payment?.type || payment?.method || '').trim();
  return /^(商场优惠券|商场券)/.test(name) || payment?.couponGroup === '商场优惠券';
}

function faceCents(payment) {
  if (!isMallCoupon(payment)) return 0;
  const value = Number(payment.couponSnapshot?.faceAmount ?? payment.amount);
  return Number.isFinite(value) && value > 0 ? Math.round(value * 100) : 0;
}

function mallCouponTax(payments) {
  const face = payments.reduce((sum, row) => sum + faceCents(row), 0);
  return { faceAmount: face / 100, taxAmount: Math.round(face * 13 / 100) / 100 };
}
module.exports = { isMallCoupon, mallCouponTax };
