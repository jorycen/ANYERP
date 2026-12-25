// One-order correction authorized by the user. Preview by default.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const M = require('../src/models');
const GP = require('../src/modules/sales/grossProfit');
const { isMallCoupon } = require('../src/modules/sales/mallCouponTax');
const { recordBusinessAction } = require('../src/utils/businessActionLog');
const no = 'ORD202612200835514913';
const action = 'correct_legacy_mall_coupon_tax';
const batch = 'MALL-COUPON-TAX-20261224-' + no;
const plain = row => JSON.parse(JSON.stringify(row));
const json = value => typeof value === 'string' ? JSON.parse(value) : value;
const cents = value => Math.round(Number(value) * 100);
const dir = path.resolve(__dirname, '../backup/order-corrections', batch);
const apply = process.argv.includes('--apply');

async function main() {
  const result = await M.sequelize.transaction(async transaction => {
    const locked = { transaction, lock: transaction.LOCK.UPDATE };
    const order = await M.Order.findOne({ where: { order_no: no }, ...locked });
    assert(order && Number(order.is_deleted) === 0, 'Order missing/deleted');
    assert.equal(order.order_status, '已归档');
    await M.Store.findByPk(order.store_id, locked);
    const periods = await M.sequelize.query(
      'SELECT MONTH_KEY FROM T_FINANCIAL_PROFIT_PERIOD WHERE MONTH_KEY = :month FOR UPDATE',
      { replacements: { month: '2026-12' }, type: M.sequelize.QueryTypes.SELECT, transaction });
    assert.equal(periods.length, 0, 'Period closed');
    assert.equal(await M.SalesReturnRequest.count({ where: { order_id: order.order_id }, transaction }), 0, 'Return exists');
    const adjustments = await M.PerformanceProfitAdjustment.findAll({ where: { order_id: order.order_id }, ...locked });
    assert.equal(adjustments.length, 0, 'Other corrections exist');
    const snapshot = await M.OrderGrossProfit.findOne({ where: { order_id: order.order_id }, ...locked });
    assert(snapshot && snapshot.snapshot_status === 'final');
    const audit = await M.BusinessActionLog.findOne({ where: { business_type: 'sales_order', business_id: order.order_id, action }, transaction });
    if (audit) {
      assert.equal(cents(snapshot.vat_amount), 0);
      assert.equal(cents(snapshot.gross_profit_amount), 70500);
      assert(json(snapshot.payment_fee_details).filter(isMallCoupon).every(p => p.mallCouponVatIncluded === false));
      return { alreadyCorrected: true, auditId: audit.log_id, vat: 0, grossProfit: 705 };
    }
    assert.equal(order.invoice_status, '开专票');
    assert.equal(cents(order.invoice_amount), 699900);
    assert.equal(cents(snapshot.invoice_amount), 699900);
    assert.equal(cents(snapshot.vat_amount), 65000);
    assert.equal(cents(snapshot.vat_taxable_amount), 500000);
    assert.equal(cents(snapshot.gross_profit_amount), 25500);
    const payments = json(snapshot.payment_fee_details);
    const coupons = payments.filter(isMallCoupon);
    assert.equal(coupons.length, 1);
    assert.equal(cents(coupons[0].amount), 500000);
    assert.equal(coupons[0].mallCouponVatIncluded, true);
    const lines = json(snapshot.product_pricing_details);
    assert(lines.length && lines.every(line => line.purchaseTaxBasis), 'Missing frozen purchase tax evidence');
    const supplements = json(snapshot.supplement_details);
    const calculate = paymentDetails => GP.calculateGrossProfitValues({
      receivableAmount: snapshot.receivable_amount, paymentDetails, productPricingDetails: lines,
      supplementDetails: supplements.filter(row => row.source !== 'freight_cost'),
      freightCostDetails: supplements.filter(row => row.source === 'freight_cost'),
      invoiceAmount: order.invoice_amount, invoiceStatus: order.invoice_status, formulaVersion: snapshot.formula_version
    });
    const before = calculate(payments);
    const checks = { receivable_amount: 'receivableAmount', product_pricing_amount: 'productPricingAmount',
      payment_fee_amount: 'paymentFeeAmount', invoice_amount: 'invoiceAmount', vat_taxable_amount: 'vatTaxableAmount',
      vat_amount: 'vatAmount', supplement_amount: 'supplementAmount', freight_cost_amount: 'freightCostAmount', gross_profit_amount: 'grossProfitAmount' };
    for (const [key, output] of Object.entries(checks)) assert.equal(cents(snapshot[key]), cents(before[output]), 'Baseline differs: ' + key);
    const nextPayments = payments.map(row => isMallCoupon(row) ? { ...row, mallCouponVatIncluded: false } : row);
    const after = calculate(nextPayments);
    assert.equal(cents(after.vatAmount), 0);
    assert.equal(cents(after.vatTaxableAmount), 0);
    assert.equal(cents(after.grossProfitAmount), 70500);
    for (const key of Object.values(checks).filter(k => !['vatTaxableAmount', 'vatAmount', 'grossProfitAmount'].includes(k))) assert.equal(cents(after[key]), cents(before[key]), key);
    assert.equal(cents(before.externalAdjustmentFee), 0);
    assert.equal(cents(after.externalAdjustmentFee), 20000);
    const summary = { orderNo: no, invoiceAmount: 6999, vatBefore: 650, vatAfter: 0, externalFeeBefore: 0, externalFeeAfter: 200, profitBefore: 255, profitAfter: 705, month: '2026-12' };
    if (!apply) return { ...summary, preview: true };
    const beforeSnapshot = plain(snapshot);
    const unchanged = {
      order: plain(order),
      items: plain(await M.OrderItem.findAll({ where: { order_id: order.order_id }, order: [['item_id', 'ASC']], ...locked })),
      payments: plain(await M.OrderPayment.findAll({ where: { order_id: order.order_id }, ...locked })),
      settlements: plain(await M.ProductSettlementOrder.findAll({ where: { source_order_id: order.order_id }, ...locked }))
    };
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'before.json'), JSON.stringify({ batch, summary, snapshot: beforeSnapshot, unchanged }, null, 2), { flag: 'wx' });
    await snapshot.update({ payment_fee_details: nextPayments, vat_taxable_amount: after.vatTaxableAmount,
      vat_amount: after.vatAmount, gross_profit_amount: after.grossProfitAmount,
      calculated_by: batch, calculated_at: new Date(), update_time: new Date() }, { transaction });
    const saved = plain(await M.OrderGrossProfit.findByPk(snapshot.gross_profit_id, { transaction }));
    const changed = ['payment_fee_details', 'vat_taxable_amount', 'vat_amount', 'gross_profit_amount', 'calculated_by', 'calculated_at', 'update_time'];
    for (const key of Object.keys(beforeSnapshot)) if (!changed.includes(key)) assert.deepEqual(saved[key], beforeSnapshot[key], key);
    assert.deepEqual(plain(await M.Order.findByPk(order.order_id, { transaction })), unchanged.order);
    assert.deepEqual(plain(await M.OrderItem.findAll({ where: { order_id: order.order_id }, order: [['item_id', 'ASC']], transaction })), unchanged.items);
    assert.deepEqual(plain(await M.OrderPayment.findAll({ where: { order_id: order.order_id }, transaction })), unchanged.payments);
    assert.deepEqual(plain(await M.ProductSettlementOrder.findAll({ where: { source_order_id: order.order_id }, transaction })), unchanged.settlements);
    const log = await recordBusinessAction({ businessType: 'sales_order', businessId: order.order_id, businessNo: no,
      action, fromStatus: order.order_status, toStatus: order.order_status, user: { name: 'Codex（用户授权执行）' },
      comment: '用户明确要求“帮我把这单更新一下”：取消购物卡额外单扣650元税费，沿用冻结的V12原公式复算外调费为200元、最终毛利705元。保留实际专票6999元、原收款、商品及产品端结算；单笔直接纠正，不冒充审批。',
      detail: { batch, authorization: '帮我把这单更新一下', ...summary, beforeSnapshot, afterSnapshot: saved }, transaction });
    return { ...summary, applied: true, auditId: log.log_id };
  });
  if (result.applied || result.alreadyCorrected) {
    const row = await M.OrderGrossProfit.findOne({ where: { order_no: no }, raw: true });
    assert.equal(cents(row.vat_amount), 0);
    assert.equal(cents(row.gross_profit_amount), 70500);
    assert(json(row.payment_fee_details).filter(isMallCoupon).every(p => p.mallCouponVatIncluded === false));
    const response = GP.snapshotToResponse(row);
    assert.equal(cents(response.vatAmount), 0);
    assert.equal(cents(response.mallCouponVatAmount), 0);
    assert.equal(cents(response.externalAdjustmentFee), 20000);
    assert.equal(cents(response.grossProfitAmount), 70500);
    result.verified = true;
    fs.writeFileSync(path.join(dir, 'verified.json'), JSON.stringify(result, null, 2));
  }
  console.log(JSON.stringify(result));
}
main().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => M.sequelize.close());
