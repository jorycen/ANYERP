const { isMallCoupon, mallCouponTax } = require('./mallCouponTax');
// Form defaults only: never rewrites submitted invoice choices or historical orders.
function corporateInvoiceDefaults(body = {}) {
  const payments = Array.isArray(body.payments) ? body.payments : [];
  const isGuobu = body.subsidyStatus === '国补' || Number(body.nationalSubsidy) > 0
    || payments.some(row => String(row.type || row.method || '').includes('国补') && Number(row.amount) > 0);
  const corporate = payments.filter(row => String(row.type || row.method || '').trim() === '对公转账');
  if (isGuobu || !corporate.length) return { applies: false };
  const amount = corporate.reduce((total, row) => {
    const value = Number(row.amount);
    return total + (Number.isFinite(value) && value > 0 ? Math.round(value * 100) : 0);
  }, 0);
  return { applies: true, invoiceStatus: '开专票', invoiceAmount: (amount / 100).toFixed(2) };
}

function salesInvoiceDefaults(body = {}) {
  const payments = Array.isArray(body.payments) ? body.payments : [];
  const method = row => String(row?.type || row?.method || '').trim();
  const cents = value => {
    const amount = Number(value);
    return Number.isFinite(amount) && amount > 0 ? Math.round(amount * 100) : 0;
  };
  const national = body.subsidyStatus === '国补' || cents(body.nationalSubsidy) > 0
    || payments.some(row => method(row).includes('国补') && cents(row.amount) > 0);
  const lenovoCoupons = payments.filter(row => /^(联想优惠券|联想券)/.test(method(row)));
  const mallCoupon = payments.some(isMallCoupon);
  const recovery = payments.some(row => ['旧机回收抵扣', '二手回收抵扣'].includes(method(row)));
  const educationPayment = payments.filter(row => method(row) === '教育补贴')
    .reduce((sum, row) => sum + cents(row.amount), 0);
  // The education amount can be represented in the order header and payment list.
  const education = cents(body.educationSubsidy) || educationPayment;
  if (body.totalAmount === undefined || body.totalAmount === null || body.totalAmount === ''
    || !Number.isFinite(Number(body.totalAmount)) || Number(body.totalAmount) < 0) {
    return corporateInvoiceDefaults(body);
  }
  if (!national && !education && !lenovoCoupons.length && !mallCoupon && !recovery) return corporateInvoiceDefaults(body);
  const couponAmount = lenovoCoupons.reduce((sum, row) => sum + cents(row.amount), 0);
  const amount = Math.max(0, cents(body.totalAmount) - cents(body.discountAmount) - education - couponAmount - cents(mallCouponTax(payments).faceAmount));
  const corporate = payments.some(row => method(row) === '对公转账');
  return {
    applies: true,
    invoiceAmount: (amount / 100).toFixed(2),
    ...(national ? { invoiceStatus: '开普票' } : corporate ? { invoiceStatus: '开专票' } : {})
  };
}

async function invoiceDefaults(ctx) {
  ctx.body = { code: 0, data: salesInvoiceDefaults(ctx.request.body) };
}
module.exports = { corporateInvoiceDefaults, salesInvoiceDefaults, invoiceDefaults };
