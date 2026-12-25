// One explicitly authorized, unpaid, original-channel refund. Preview by default.
const mysql = require('mysql2/promise');
const fs = require('fs'), path = require('path');
const config = require('../src/config').database;
const policyService = require('../src/modules/sales/refundPolicy');
const orderNo = 'ORD202612190951398904', returnNo = 'RET202612230833132288';
const cents = n => Math.round(Number(n) * 100);
async function run(apply = process.argv.includes('--apply')) {
  const d = await mysql.createConnection({ host: config.host, port: config.port, user: config.username,
    password: config.password, database: config.database, dateStrings: true });
  try {
    if (!apply) await d.query('SET TRANSACTION READ ONLY');
    await d.beginTransaction();
    const q = async (sql, args = []) => (await d.query(sql, args))[0];
    const lock = apply ? ' FOR UPDATE' : '';
    const [order] = await q('SELECT ORDER_ID,ORDER_NO,ORDER_STATUS,ACTUAL_PAYMENT FROM T_ORDER WHERE ORDER_NO=?' + lock, [orderNo]);
    if (!order || order.ORDER_STATUS !== 'returned' || cents(order.ACTUAL_PAYMENT) !== 1859900) throw Error('原订单状态或客户付款已变化');
    const [request] = await q('SELECT RETURN_ID,RETURN_NO,STATUS,RETURN_TYPE,REFUND_AMOUNT,refund_choice,refund_method,RESOURCE_RETURN_ACTIONS FROM T_SALES_RETURN_REQUEST WHERE ORDER_ID=? AND RETURN_NO=?' + lock, [order.ORDER_ID, returnNo]);
    if (!request || request.STATUS !== 'completed' || request.RETURN_TYPE !== 'full' || request.refund_choice !== 'yes' || request.refund_method !== 'original') throw Error('退货必须是已完成的全额原路退款');
    const [settlement] = await q('SELECT SETTLEMENT_ID,CUSTOMER_RECEIVED_AMOUNT,CUSTOMER_REFUND_AMOUNT,SETTLEMENT_STATUS,FINANCE_CONFIRM_TIME,SNAPSHOT_JSON FROM T_SALES_RETURN_SETTLEMENT WHERE RETURN_ID=?' + lock, [request.RETURN_ID]);
    if (!settlement || settlement.SETTLEMENT_STATUS !== 'customer_refund_pending' || settlement.FINANCE_CONFIRM_TIME) throw Error('该退款已付款或不在待付款状态');
    const cash = await q("SELECT DETAIL_ID FROM T_DAILY_STATEMENT_DETAIL WHERE ORDER_ID=? AND BUSINESS_TYPE='sales_return_customer_receipt'", [request.RETURN_ID]);
    if (cash.length) throw Error('已产生退款资金流水，禁止更正');
    const payments = await q('SELECT PAYMENT_ID payment_id,PAYMENT_METHOD payment_method,AMOUNT amount,COUPON_SNAPSHOT coupon_snapshot FROM T_ORDER_PAYMENT WHERE ORDER_ID=?', [order.ORDER_ID]);
    const fingerprint = async () => {
      const rows = [];
      for (const table of ['T_ORDER', 'T_ORDER_ITEM', 'T_ORDER_PAYMENT', 'T_ORDER_GROSS_PROFIT', 'T_DAILY_STATEMENT_DETAIL', 'T_SALES_RETURN_GROSS_PROFIT'])
        rows.push([table, (await q('SELECT * FROM ' + table + ' WHERE ORDER_ID=?', [order.ORDER_ID])).map(r => JSON.stringify(r)).sort()]);
      return require('crypto').createHash('sha256').update(JSON.stringify(rows)).digest('hex');
    };
    const sourceFingerprint = await fingerprint();
    const policy = policyService.calculate({ payments, method: 'original', fallbackReceipt: order.ACTUAL_PAYMENT });
    if (policy.customerRefundAmount !== 18599 || policy.feeAmount !== 0 || policy.profitDifference !== 0) throw Error('退款试算与授权金额不一致');
    const items = await q('SELECT SETTLEMENT_ITEM_ID,CUSTOMER_RECEIVED_AMOUNT,USER_RECEIVABLE_AMOUNT FROM T_SALES_RETURN_SETTLEMENT_ITEM WHERE SETTLEMENT_ID=? ORDER BY SETTLEMENT_ITEM_ID' + lock, [settlement.SETTLEMENT_ID]);
    if (!items.length || items.reduce((n, r) => n + cents(r.CUSTOMER_RECEIVED_AMOUNT), 0) !== cents(settlement.CUSTOMER_RECEIVED_AMOUNT)) throw Error('退款结算明细与汇总不一致');
    const actions = JSON.parse(request.RESOURCE_RETURN_ACTIONS || '{}');
    if (cents(settlement.CUSTOMER_REFUND_AMOUNT) === 1859900 && cents(request.REFUND_AMOUNT) === 1859900 && actions.refundPolicy?.version === policyService.VERSION) {
      await d.rollback(); console.log(JSON.stringify({ mode: 'already_correct', orderNo, returnNo, amount: 18599 })); return;
    }
    if (cents(request.REFUND_AMOUNT) !== 1851020 || cents(settlement.CUSTOMER_REFUND_AMOUNT) !== 1851020 || cents(settlement.CUSTOMER_RECEIVED_AMOUNT) !== -1851020) throw Error('原退款金额已变化，停止更正');
    const closed = await q("SELECT MONTH_KEY FROM T_FINANCIAL_PROFIT_PERIOD WHERE MONTH_KEY='2026-12'" + lock);
    if (closed.length) throw Error('原退款期间已关账');
    const result = { mode: apply ? 'applied' : 'preview', orderNo, returnNo, before: 18510.20, after: 18599, fee: 0, profitDifference: 0, sourceFingerprint };
    if (!apply) { await d.rollback(); console.log(JSON.stringify(result)); return; }
    const backup = path.resolve(__dirname, '../backup/refund-policy-20261225');
    fs.mkdirSync(backup, { recursive: true });
    fs.writeFileSync(path.join(backup, `${orderNo}-${Date.now()}.json`), JSON.stringify({ order, request, settlement, items }, null, 2), { flag: 'wx' });
    actions.refundPolicy = policy; actions.refundAmountSource = 'original_customer_payments_v2';
    const snapshot = JSON.parse(settlement.SNAPSHOT_JSON || '{}');
    snapshot.refundPolicy = policy; snapshot.customerRefundAmount = 18599; snapshot.amountSource = 'original_customer_payments_v2';
    let allocated = 0;
    for (let i = 0; i < items.length; i++) {
      const value = i === items.length - 1 ? 1859900 - allocated : Math.round(1859900 * -cents(items[i].CUSTOMER_RECEIVED_AMOUNT) / 1851020);
      allocated += value;
      await q('UPDATE T_SALES_RETURN_SETTLEMENT_ITEM SET CUSTOMER_RECEIVED_AMOUNT=? WHERE SETTLEMENT_ITEM_ID=?', [-value / 100, items[i].SETTLEMENT_ITEM_ID]);
    }
    await q('UPDATE T_SALES_RETURN_REQUEST SET REFUND_AMOUNT=?,RESOURCE_RETURN_ACTIONS=?,UPDATE_TIME=NOW() WHERE RETURN_ID=?', [18599, JSON.stringify(actions), request.RETURN_ID]);
    await q('UPDATE T_SALES_RETURN_SETTLEMENT SET CUSTOMER_REFUND_AMOUNT=?,CUSTOMER_RECEIVED_AMOUNT=?,SNAPSHOT_JSON=?,UPDATE_TIME=NOW() WHERE SETTLEMENT_ID=?', [18599, -18599, JSON.stringify(snapshot), settlement.SETTLEMENT_ID]);
    const logCols = await q('SHOW COLUMNS FROM T_BUSINESS_ACTION_LOG');
    const values = { LOG_ID: require('crypto').randomUUID().replace(/-/g, ''), BUSINESS_TYPE: 'sales_return', BUSINESS_ID: request.RETURN_ID,
      BUSINESS_NO: returnNo, ACTION: 'correct_original_refund_amount', ACTOR_NAME: 'system', COMMENT: '用户确认原路全额退款且不扣手续费，仅纠正指定待付款单', DETAIL_JSON: JSON.stringify(result), CREATE_TIME: new Date() };
    const allowed = logCols.map(c => c.Field).filter(k => Object.hasOwn(values, k.toUpperCase()));
    if (allowed.length !== Object.keys(values).length) throw Error('业务审计字段不完整，停止更正');
    await q('INSERT INTO T_BUSINESS_ACTION_LOG (' + allowed.map(k => '`' + k + '`').join(',') + ') VALUES (' + allowed.map(() => '?').join(',') + ')', allowed.map(k => values[k.toUpperCase()]));
    const [check] = await q('SELECT CUSTOMER_REFUND_AMOUNT,CUSTOMER_RECEIVED_AMOUNT FROM T_SALES_RETURN_SETTLEMENT WHERE SETTLEMENT_ID=?', [settlement.SETTLEMENT_ID]);
    const [sum] = await q('SELECT SUM(CUSTOMER_RECEIVED_AMOUNT) amount FROM T_SALES_RETURN_SETTLEMENT_ITEM WHERE SETTLEMENT_ID=?', [settlement.SETTLEMENT_ID]);
    if (cents(check.CUSTOMER_REFUND_AMOUNT) !== 1859900 || cents(check.CUSTOMER_RECEIVED_AMOUNT) !== -1859900 || cents(sum.amount) !== -1859900) throw Error('更正后汇总核对失败');
    if (await fingerprint() !== sourceFingerprint) throw Error('原销售、收款、快照、日结或毛利冲回发生非授权变更');
    await d.commit(); console.log(JSON.stringify(result));
  } catch (error) { await d.rollback(); throw error; } finally { await d.end(); }
}
if (require.main === module) run().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { run };
