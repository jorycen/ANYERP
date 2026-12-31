const test = require('node:test'), assert = require('node:assert/strict');
const M = require('../src/models');
const policy = require('../src/modules/sales/refundPolicy');
const sales = require('../src/modules/sales/controller');
const settlementService = require('../src/modules/sales/salesReturnSettlement');
function fixture(t) {
  const transaction = { LOCK: { UPDATE: 'UPDATE' } };
  const item = { item_id: 1, product_id: 'P1', sale_price: 1000, quantity: 1, product_name: '鼠标', toJSON() { return { ...this }; } };
  const order = { order_id: 'O1', order_no: 'SO1', order_status: '已归档', store_id: 'S1', actual_payment: 1000, total_amount: 1000,
    invoice_status: '不开票', create_staff_id: 1, OrderItems: [item], async update(v) { Object.assign(this, v); } };
  t.mock.method(M.Order, 'findByPk', async () => order);
  t.mock.method(M.Store, 'findByPk', async () => ({ distributor_id: 'D1' }));
  t.mock.method(M.OrderItem, 'findAll', async () => [item]);
  t.mock.method(M.OrderPayment, 'findAll', async () => [{ payment_id: 1, payment_method: 'POS', amount: 1000 }]);
  t.mock.method(M.OrderGrossProfit, 'findOne', async () => ({ payment_fee_details: [{ paymentId: 1, taxRate: 0.6 }] }));
  t.mock.method(M.DailyStatementDetail, 'findAll', async () => []);
  t.mock.method(M.SalesReturnRequest, 'findOne', async () => null);
  t.mock.method(M.SalesReturnRequest, 'findAll', async () => []);
  t.mock.method(M.NonPurchaseReceipt, 'findOne', async () => null);
  t.mock.method(M.sequelize, 'transaction', run => run(transaction));
  t.mock.method(require('../src/modules/sales/snSalesBonus'), 'syncReturns', async () => {});
  return { order, transaction, ctx(body) { return { params: {}, request: { body: { orderId: 'O1', reason: '客户退货', ...body } },
    state: { user: { roles: ['boss'], staffId: 1, name: '审批人', accessibleDistributorIds: ['D1'] } },
    throw(status, message) { throw Object.assign(Error(message), { status }); } }; } };
}
for (const [only,refund,profit] of [[true,100,-100],[false,900,-200],[false,100,-100]]) test(only?'仅退款不创建商品行，销售和毛利等额冲减':`退货默认退实付，实际退${refund}，超成本留存只计一次`,async t=>{
  const f=fixture(t), lines=[], ledger=[];
  f.order.OrderItems[0].original_inventory_cost=800;
  let saved;
  t.mock.method(M.SalesReturnRequest,'create',async r=>{saved=r;return r;});
  t.mock.method(M.SalesReturnRequestItem,'create',async r=>lines.push(r));
  const input={returnMode:only?'refund_only':'goods',items:only?[]:[{itemId:1,quantity:1}],
    refundMethod:'original',refundProofUrls:['proof'],refundAmount:only?100:undefined};
  const preview=f.ctx(input);
  await sales.previewReturnRefund(preview);
  assert.equal(preview.body.data.customerRefundAmount,only?100:1000);
  if (!only) assert.equal(preview.body.data.selectedRefundLimit,1000);
  await sales.requestSalesReturn(f.ctx({...input,refundAmount:refund}));
  const frozen=policy.fromRequest(saved);
  assert.equal(lines.length,only?0:1);
  assert.equal(frozen.profitDifference,0);
  if (!only) {
    assert.equal(frozen.costPlan.lines[0].inboundCost,refund===900?700:0);
    assert.equal(frozen.costPlan.retainedIncome,refund===900?0:100);
  }
  t.mock.method(M.SalesReturnGrossProfitLedger,'findAll',async()=>[]);
  t.mock.method(M.SalesReturnGrossProfitLedger,'create',async row=>ledger.push(row));
  t.mock.method(M.SalesReturnRequestItem,'findAll',async()=>lines);
  t.mock.method(M.OrderGrossProfit,'findOne',async()=>({gross_profit_amount:200}));
  t.mock.method(require('../src/modules/sales/negativeProfitTransfer'),'reverseReturn',async()=>{assert.equal(only,false);});
  await require('../src/modules/sales/grossProfit').createSalesReturnGrossProfitLedger({returnRequest:saved,transaction:f.transaction});
  assert.equal(ledger[0].gross_profit_amount,profit);
  assert.equal(ledger[0].returned_sales_amount,-refund);
  let settlement;
  t.mock.method(M.SalesReturnSettlement,'findOne',async()=>null);
  t.mock.method(M.SalesReturnSettlement,'create',async r=>settlement=r);
  t.mock.method(M.SalesReturnSettlementItem,'create',async r=>assert.equal(r.customer_received_amount,-refund));
  t.mock.method(M.DailyStatement,'findOrCreate',async()=>[{statement_id:'D',async update(){}}]);
  t.mock.method(require('../src/modules/customerOps/service'),'reverseReturn',async()=>{assert.equal(only,false);});
  await settlementService.createSalesReturnSettlement({order:f.order,returnRequest:saved,requestItems:lines,transaction:f.transaction});
  assert.equal(settlement.customer_refund_amount,refund);
  assert.equal(settlement.user_receivable_amount,-refund);
});
test('同一后台报价与申请金额一致，并冻结输入金额及原渠道费率，忽略客户端伪造差额', async t => {
  const f = fixture(t); let saved;
  t.mock.method(M.SalesReturnRequest, 'create', async row => { saved = row; return row; });
  t.mock.method(M.SalesReturnRequestItem, 'create', async row => row);
  const body = { refundMethod: 'specified', refundAmount: '1020', refundBankInfo: '已填写账户', refundPolicy: { profitDifference: 999 } };
  const preview = f.ctx(body); await sales.previewReturnRefund(preview);
  assert.equal(preview.body.data.profitDifference, -26);
  await sales.requestSalesReturn(f.ctx(body));
  assert.equal(saved.refund_amount, 1020);
  const frozen = policy.fromRequest(saved);
  assert.equal(frozen.profitDifference, -26); assert.equal(frozen.feeAmount, 6);
  assert.equal(f.order.order_status, 'return_pending');
});
test('报价与申请均拒绝无权限订单，部分退货数量不能超过原单或重复商品', async t => {
  const f = fixture(t), ctx = f.ctx({ refundMethod: 'original' });
  ctx.state.user.accessibleDistributorIds = ['OTHER'];
  ctx.state.user.roles = ['finance'];
  await assert.rejects(sales.previewReturnRefund(ctx), { status: 403 });
  await assert.rejects(sales.requestSalesReturn(ctx), { status: 403 });
  await assert.rejects(sales.previewReturnRefund(f.ctx({ items: [{ itemId: 1, quantity: 2 }] })), /数量无效/);
  await assert.rejects(sales.previewReturnRefund(f.ctx({ items: [{ itemId: 1, quantity: 1 }, { itemId: 1, quantity: 1 }] })), /数量无效/);
});
test('退货完成的结算取已审批退款1020，原销售毛利独立冲回，退款差额只调用一次', async t => {
  const f = fixture(t); let settlement; const items = [];
  t.mock.method(M.SalesReturnSettlement, 'findOne', async () => settlement);
  t.mock.method(M.SalesReturnSettlement, 'create', async row => { settlement = { ...row, async update(v) { Object.assign(this, v); } }; return settlement; });
  t.mock.method(M.SalesReturnSettlementItem, 'create', async row => { items.push(row); });
  const daily = { statement_id: 'DS1', async update() {} };
  t.mock.method(M.DailyStatement, 'findOrCreate', async () => [daily]);
  t.mock.method(require('../src/modules/customerOps/service'), 'reverseReturn', async () => {});
  const posted = t.mock.method(policy, 'postDifference', async args => { assert.equal(args.policy.profitDifference, -26); });
  const refund = policy.calculate({ payments: [{ payment_id: 1, payment_method: 'POS', amount: 1000 }], feeDetails: [{ paymentId: 1, taxRate: 0.6 }], method: 'specified', requestedAmount: 1020 });
  const args = { order: f.order, returnRequest: { return_id: 'R1', return_no: 'RET1', refund_method: 'specified', refund_choice: 'yes', resource_return_actions: JSON.stringify({ refundPolicy: refund }) },
    requestItems: [{ order_item_id: 1, quantity: 1, unit_price: 1000 }], transaction: f.transaction };
  await settlementService.createSalesReturnSettlement(args); await settlementService.createSalesReturnSettlement(args);
  assert.equal(settlement.customer_refund_amount, 1020); assert.equal(settlement.customer_received_amount, -1020);
  assert.equal(items.reduce((n, r) => n + r.customer_received_amount, 0), -1020);
  assert.equal(posted.mock.callCount(), 1);
});
