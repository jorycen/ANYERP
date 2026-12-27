const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildReturnAdjustmentItems,
  getReturnAdjustmentSummary,
  ensurePurchaseReturnAccounting
} = require('../src/modules/purchase/purchaseReturnAccounting');
const { _test: purchaseTest } = require('../src/modules/purchase/controller');

test('采购退库明细生成负向数量和金额，并保留原入库关联', () => {
  const rows = buildReturnAdjustmentItems({
    returnNo: 'RTN-1',
    requestItems: [{
      item_id: 11,
      product_id: 'P-1',
      product_name: '商品A',
      quantity: 5,
      unit_price: 100,
      rebate_deduction: 50
    }],
    inboundItems: [{
      item_id: 21,
      inbound_id: 'IN-1',
      purchase_request_item_id: 11,
      product_id: 'P-1',
      quantity: 5,
      store_id: 'S-1'
    }],
    returnItems: [{
      item_id: 31,
      inbound_item_id: 21,
      product_id: 'P-1',
      quantity: 2,
      unit_price: 100
    }]
  });

  assert.equal(rows.length, 1);
  assert.equal(rows[0].request_item_id, 11);
  assert.equal(rows[0].inbound_item_id, 21);
  assert.equal(rows[0].quantity_delta, -2);
  assert.equal(rows[0].amount_delta, -180);
  assert.deepEqual(getReturnAdjustmentSummary(rows), {
    totalQuantityDelta: -2,
    totalAmountDelta: -180
  });
});

test('历史退库缺少入库明细外键时，仅在商品匹配唯一时兼容修复', () => {
  const rows = buildReturnAdjustmentItems({
    returnNo: 'RTN-2',
    requestItems: [{ item_id: 11, product_id: 'P-1', quantity: 1, unit_price: 20 }],
    inboundItems: [{ item_id: 21, inbound_id: 'IN-1', purchase_request_item_id: 11, product_id: 'P-1', quantity: 1 }],
    returnItems: [{ item_id: 31, product_id: 'P-1', quantity: 1, unit_price: 20 }]
  });
  assert.equal(rows[0].inbound_item_id, 21);
  assert.throws(() => buildReturnAdjustmentItems({
    returnNo: 'RTN-3',
    requestItems: [{ item_id: 11, product_id: 'P-1', quantity: 2, unit_price: 20 }],
    inboundItems: [
      { item_id: 21, inbound_id: 'IN-1', purchase_request_item_id: 11, product_id: 'P-1', quantity: 1 },
      { item_id: 22, inbound_id: 'IN-2', purchase_request_item_id: 11, product_id: 'P-1', quantity: 1 }
    ],
    returnItems: [{ item_id: 31, product_id: 'P-1', quantity: 1, unit_price: 20 }]
  }), /无法唯一匹配/);
});

test('采购退库不自动冲减任何原应付，保留负向应付供财务选择', async t => {
  const M=require('../src/models'),transaction={LOCK:{UPDATE:'UPDATE'}};
  const mock=(model,method,fn)=>t.mock.method(M[model],method,fn);
  mock('Inbound','findByPk',async()=>({purchase_request_id:'p',items:[{item_id:21,purchase_request_item_id:11,product_id:'P',quantity:1}]}));
  mock('PurchaseRequest','findByPk',async()=>({request_id:'p',supplier_id:'s',items:[{item_id:11,product_id:'P',quantity:1,unit_price:100}]}));
  mock('ReturnStockItem','findAll',async()=>[{item_id:31,inbound_item_id:21,product_id:'P',quantity:1,unit_price:100}]);
  mock('ProductPrice','findOne',async()=>null);
  mock('PurchaseAdjustment','findOne',async()=>({request_id:'p',adjustment_id:'a'}));
  let original,credit;
  mock('Payable','findOne',async({where})=>where.source_type==='purchase_return'?null:original);
  mock('Payable','create',async data=>credit=data);
  mock('Payable','update',async()=>assert.fail('不得改写原应付'));
  for (const [status,paid_amount,settled_amount] of [['unpaid',0,0],['paid',0,0],['unpaid',10,0],['unpaid',0,1]]) {
    original={status,paid_amount,settled_amount,update:async()=>assert.fail('不得自动冲减')};
    credit=null;
    const result=await ensurePurchaseReturnAccounting({returnStock:{return_no:'R',return_id:'r',inbound_id:'in',update:async()=>{}},transaction});
    assert.equal(result.offsetAmount,0);
    assert.equal(credit.source_type,'purchase_return');
    assert.equal(credit.total_amount,-100);
    assert.equal(credit.status,'credit');
    assert.equal(credit.offset_amount,0);
  }
});

test('采购申请详情按采购调整扣减当前数量和金额，原始值仍保留', () => {
  const items = purchaseTest.attachCurrentPurchaseItemAmounts([
    { item_id: 11, quantity: 5, unit_price: 100, subtotal: 500, rebate_deduction: 50, actual_amount: 450 }
  ], [{
    items: [{ request_item_id: 11, quantity_delta: -2, unit_price: 100, amount_delta: -180 }]
  }]);
  assert.equal(items[0].quantity, 5);
  assert.equal(items[0].current_quantity, 3);
  assert.equal(items[0].current_subtotal, 300);
  assert.equal(items[0].current_rebate_deduction, 30);
  assert.equal(items[0].current_actual_amount, 270);
});

test('采购申请将退货调整暴露为独立负向订单，原订单仍保持独立', () => {
  const orders = purchaseTest.buildNegativePurchaseOrders([{
    adjustment_id: 'ADJ-1',
    adjustment_no: 'RET-1',
    request_id: 'REQ-1',
    request_no: 'PR-1',
    total_quantity_delta: -2,
    total_amount_delta: -190,
    status: 'completed',
    items: [{
      request_item_id: 11,
      product_id: 'P-1',
      product_name: '商品A',
      quantity_delta: -2,
      amount_delta: -190,
      unit_price: 95
    }]
  }, {
    adjustment_id: 'ADJ-2',
    adjustment_no: 'ADD-1',
    request_id: 'REQ-1',
    total_quantity_delta: 1,
    total_amount_delta: 95,
    items: []
  }]);

  assert.equal(orders.length, 1);
  assert.equal(orders[0].order_no, 'RET-1');
  assert.equal(orders[0].total_quantity, -2);
  assert.equal(orders[0].total_amount, -190);
  assert.equal(orders[0].items[0].quantity, -2);
  assert.equal(orders[0].items[0].amount, -190);
});

test('采购申请生命周期区分部分退货和全部退货', () => {
  assert.equal(purchaseTest.getPurchaseLifecycleStatus('approved', [
    { status: 'completed' },
    { status: 'returned' }
  ]), 'partial_return');
  assert.equal(purchaseTest.getPurchaseLifecycleStatus('approved', [
    { status: 'returned' },
    { status: 'cancelled' }
  ]), 'returned');
});

test('采购退单取消全部未入库数量时入库单数量归零并标记取消', () => {
  const summary = purchaseTest.summarizePendingInboundItems([
    { quantity: 0, received_quantity: 0, unit_price: 100 },
    { quantity: 0, received_quantity: 0, unit_price: 50 }
  ]);

  assert.equal(summary.totalQuantity, 0);
  assert.equal(summary.pendingQuantity, 0);
  assert.equal(summary.totalAmount, 0);
  assert.equal(summary.status, 'cancelled');
});

test('取消剩余未入库数量时保留已收货数量并完成入库单', () => {
  const summary = purchaseTest.summarizePendingInboundItems([
    { quantity: 2, received_quantity: 2, unit_price: 100 }
  ]);

  assert.equal(summary.totalQuantity, 2);
  assert.equal(summary.receivedQuantity, 2);
  assert.equal(summary.pendingQuantity, 0);
  assert.equal(summary.status, 'completed');
});
