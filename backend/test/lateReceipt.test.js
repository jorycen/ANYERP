const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../src/models');
const F = require('../src/modules/inventory/foundation');
const late = require('../src/modules/sales/lateReceipt');
const gross = require('../src/modules/sales/grossProfit');

// 所有模型调用都使用离线替身，模拟一件先售后入的采购商品。
function fixture(t) {
  const tx = { LOCK: { UPDATE: 'UPDATE' } };
  const order = { order_status: '未归档', order_id: 'order', store_id: 'store', order_no: 'O', create_time: new Date(1000) };
  const item = { item_id: 5, product_id: 'product', quantity: 1, pn_code: 'PN' };
  const receipt = { productId: 'product', purchaseId: 'p', purchaseNo: 'PR', receiptItemId: 7, unitCost: '27.60', invoiceType: '收据' };
  const line = { item_id: 7, inbound_id: 'h', product_id: 'product', quantity: 1, received_quantity: 1,
    location_id: 'loc', unit_price: '27.60', receive_time: new Date(2000), pn_code: 'PN' };
  const inbound = { inbound_id: 'h', store_id: 'store', source_type: 'purchase', source_no: 'PR',
    status: 'completed', inbound_no: 'IN', purchase_request_id: 'p' };
  const purchase = { request_id: 'p', request_no: 'PR', status: 'approved', invoice_type: '收据' };
  const source = { basis_id: 'stock', product_id: 'product', identity_key: 'import_inventory:v:normal_qty',
    status: 'confirmed', revision: 1, purchase_cost: '27.60', invoice_type: '收据', cost_mode: 'PURCHASE_PRICE',
    source_data: { source: 'inventory_intake', inventoryId: 'v', purchaseReceipt: receipt, priorQuantity: 0,
      quantity: 1, costLayers: [{ quantity: 1, unitCost: 27.6, estimated: false, invoiceType: '收据' }] } };
  const target = { basis_id: 'sale', product_id: 'product', identity_key: 'import_sale:5', entity_type: 'import_sale',
    updated_by: 'system', revision: 1, status: 'pending', cost_mode: 'PURCHASE_PRICE', purchase_cost: null,
    source_data: { source: 'order_intake' }, toJSON() { return { ...this }; },
    async update(patch) { Object.assign(this, patch); } };
  const ref = { reference_key: 'order_item:5', store_id: 'store', basis_id: 'sale',
    toJSON() { return { ...this }; }, async update(patch) { Object.assign(this, patch); } };
  const counts = { demand: 1, receipts: 1 };
  const stock = { buildSalesInventoryPlan: async () => ({ totalStock: 1, remaining: 0,
    allocations: [{ row: { inventory_id: 'v', location_id: 'loc' } }] }), isSalesWarehouseSn: async () => true };
  for (const [model, row] of [[M.Order, order], [M.Product, { need_sn: 0 }], [M.InboundItem, line],
    [M.Inbound, inbound], [M.PurchaseRequest, purchase]]) t.mock.method(model, 'findByPk', async () => row);
  t.mock.method(M.OrderItem, 'findAll', async () => [item]);
  t.mock.method(M.OrderGrossProfit, 'findOne', async () => ({ snapshot_status: 'draft' }));
  t.mock.method(M.InventoryFoundationRef, 'findByPk', async () => ({ store_id: 'store', basis_id: 'stock' }));
  t.mock.method(M.InventoryFoundationRef, 'findAll', async () => [ref]);
  t.mock.method(M.InventoryFoundation, 'findByPk', async id => id === 'sale' ? target : source);
  t.mock.method(M.InventoryFoundation, 'findAll', async () => [target]);
  t.mock.method(M.Product, 'findAll', async () => [{ product_id: 'product' }]);
  t.mock.method(M.ProductPrice, 'findAll', async () => []);
  const audit = t.mock.method(M.BusinessActionLog, 'create', async () => {});
  const recalc = t.mock.method(gross, 'calculateAndSaveOrderGrossProfit', async () => {});
  t.mock.method(M.sequelize, 'transaction', async callback => callback(tx));
  t.mock.method(M.sequelize, 'query', async sql => sql.includes('SELECT DISTINCT') ? [{ orderId: 'order' }] : [counts]);
  return { order, item, line, inbound, purchase, source, target, ref, stock, receipt, counts, audit, recalc,
    run: opts => late.reconcile(order, stock, tx, opts) };
}

test('采购完成后独立补齐、记录依据并重算一次，重试不重复写', async t => {
  const x = fixture(t);
  assert.equal((await x.run({ preview: true })).length, 1);
  assert.equal(x.target.purchase_cost, null);
  await late.afterPurchase('h', x.stock);
  await late.afterPurchase('h', x.stock);
  assert.equal(x.target.purchase_cost, 27.60);
  assert.equal(x.target.invoice_type, '收据');
  assert.equal(x.target.source_data.lateReceipt.receiptItemId, 7);
  assert.equal(x.target.revision, 2);
  assert.equal(x.ref.basis_id, 'sale');
  assert.equal(x.audit.mock.callCount(), 1);
  assert.equal(x.recalc.mock.callCount(), 1);
  assert.equal(x.recalc.mock.calls[0].arguments[1].final, false);
  await x.run({ archive: true });
  x.source.revision++;
  await assert.rejects(x.run({ archive: true }), /已变化/);
});

test('归档前补查，专票保留原采购票种，不依赖入库后任务成功', async t => {
  const x = fixture(t);
  x.purchase.invoice_type = x.receipt.invoiceType = x.source.invoice_type = x.source.source_data.costLayers[0].invoiceType = '专票13%';
  await x.run({ archive: true });
  assert.equal(x.target.invoice_type, '专票13%');
  assert.equal(x.target.purchase_cost, 27.6);
});

test('有 SN 时只关联当前唯一在库周期，不改库存档案', async t => {
  const x = fixture(t);
  x.item.sn_code = x.target.sn_code = x.source.sn_code = 'SN';
  x.source.identity_key = 'sn:unit:cycle';
  x.source.source_data = { source: 'sn_intake', purchaseBasis: { receipt: x.receipt } };
  const rows = [{ sn_id: 'unit', inbound_price: '27.60' }, { sn_id: 'other' }];
  t.mock.method(M.ProductSn, 'findAll', async () => rows);
  assert.deepEqual(await x.run(), []);
  rows.pop();
  await x.run();
  assert.equal(x.ref.basis_id, 'stock');
  assert.equal(x.source.revision, 1);
  assert.equal(x.audit.mock.callCount(), 1);
});

test('无关入库和已有最终快照不触发补写', async t => {
  const x = fixture(t);
  await late.afterPurchase('other', x.stock);
  M.OrderGrossProfit.findOne.mock.mockImplementation(async () => ({ snapshot_status: 'final' }));
  await late.afterPurchase('h', x.stock);
  assert.equal(x.audit.mock.callCount(), 0);
  assert.equal(x.recalc.mock.callCount(), 0);
});

test('入库完成后单笔复核失败记录错误，不把已成功入库报成失败', async t => {
  const x = fixture(t);
  const log = t.mock.method(console, 'error', () => {});
  x.recalc.mock.mockImplementation(async () => { throw new Error('draft calculation failed'); });
  await late.afterPurchase('h', x.stock);
  assert.equal(log.mock.callCount(), 1);
  assert.equal(x.recalc.mock.callCount(), 1);
});

test('明确零成本和原始专票保留原凭证，按现行零成本规则不抵税', async t => {
  const x = fixture(t);
  x.source.purchase_cost = x.line.unit_price = x.receipt.unitCost = x.source.source_data.costLayers[0].unitCost = 0;
  x.receipt.zeroCostConfirmed = true;
  x.purchase.invoice_type = x.receipt.originalInvoiceType = '专票13%';
  await x.run();
  assert.equal(x.target.purchase_cost, 0);
  assert.equal(x.target.invoice_type, '收据');
  assert.equal(x.purchase.invoice_type, '专票13%');
});

for (const [name, change] of Object.entries({
  已归档: x => { x.order.order_status = '已归档'; },
  已审批预占: x => { x.order.inventory_reserved = 1; },
  票种冲突: x => { x.purchase.invoice_type = '专票13%'; },
  不同商品: x => { x.line.product_id = 'other'; },
  不同门店: x => { x.inbound.store_id = 'other'; },
  不同库位: x => { x.line.location_id = 'other'; },
  多次采购: x => { x.counts.receipts = 2; },
  多单争用: x => { x.counts.demand = 2; },
  混合批次: x => { x.source.source_data.costLayers.push({ quantity: 1 }); },
  存量无法追溯: x => { x.source.source_data.priorQuantity = 1; },
  数量不足: x => { x.item.quantity = 2; },
  未完成: x => { x.inbound.status = 'pending'; },
  早于开单: x => { x.line.receive_time = new Date(500); },
  估算成本: x => { x.source.source_data.costEstimated = true; },
  没有零价依据: x => { x.source.purchase_cost = x.line.unit_price = x.receipt.unitCost = x.source.source_data.costLayers[0].unitCost = 0; },
  人工维护: x => { x.target.updated_by = 'manual'; },
  已确认: x => { x.target.status = 'confirmed'; },
  价格冲突: x => { x.target.purchase_cost = 20; }
})) test(name + '不自动补写', async t => {
  const x = fixture(t);
  change(x);
  assert.deepEqual(await x.run(), []);
  assert.equal(x.audit.mock.callCount(), 0);
});
