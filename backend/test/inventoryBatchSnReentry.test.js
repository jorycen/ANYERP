const test = require('node:test');
const assert = require('node:assert/strict');
const XLSX = require('xlsx');
const M = require('../src/models');
const { createBatchApplication, _test } = require('../src/modules/inventory/batchMaintenance');

function batchFixture(t) {
  const tx = { LOCK: { UPDATE: 'UPDATE' }, async rollback() {}, async commit() {} };
  const location = { store_id: 'S', location_id: 'L', status: 1, type: 'normal_qty' };
  const product = id => ({ product_id: id, product_code: id, need_sn: 1, status: 1 });
  const row = data => ({ ...data, async update(patch) { return Object.assign(this, patch); } });
  const sold = row({ sn_id: 'old', sn_code: 'XYZ', pn_code: 'PN-A', product_id: 'A', status: 'sold', store_id: 'S' });
  const stock = [sold];
  const items = [];
  const logs = [];
  const balances = {};
  const mock = (model, name, fn) => t.mock.method(model, name, fn);
  mock(M.sequelize, 'transaction', async () => tx);
  mock(M.sequelize, 'query', async sql => {
    assert.match(sql, /^SELECT /); // 普通仓，无特殊仓历史
    return [];
  });
  mock(M.Product, 'findOne', async ({ where }) => product(where.product_code || where.product_id));
  mock(M.Product, 'findByPk', async id => product(id));
  mock(M.ProductPn, 'findAll', async ({ where }) => where.product_id ? [
    { product_id: where.product_id, pn_code: 'PN-' + where.product_id, status: 1 }
  ] : []);
  mock(M.ProductPn, 'create', async data => ({ ...data, pn_id: data.pn_code }));
  mock(M.Store, 'findOne', async () => ({ store_id: 'S' }));
  mock(M.Location, 'findOne', async () => location);
  mock(M.Location, 'findAll', async () => [location]);
  mock(M.Location, 'findByPk', async () => location);
  mock(M.ProductSn, 'findAll', async ({ where, raw }) => raw
    ? stock.filter(s => s.product_id === where.product_id && s.status === 'in_stock')
    : stock.filter(s => s.pn_code === where.pn_code && s.sn_code === where.sn_code));
  mock(M.ProductSn, 'create', async data => { stock.push(data); return data; });
  mock(M.Inventory, 'findOne', async ({ where }) => balances[where.product_id]);
  mock(M.Inventory, 'findAll', async ({ where }) => [balances[where.product_id]].filter(Boolean));
  mock(M.Inventory, 'create', async data => (balances[data.product_id] = row(data)));
  for (const model of [M.ResourceCategory, M.InventoryResourceRight, M.SalesCashRebatePolicy, M.ProductResourceCostConfig]) {
    mock(model, 'findAll', async () => []);
  }
  mock(M.InventoryResourceRight, 'findOrCreate', async () => [{}, false]);
  mock(M.SnLog, 'create', async (log, options) => logs.push({ ...log, options }));
  mock(M.InventoryBatchApplication, 'create', async data => data);
  mock(M.InventoryBatchApplicationItem, 'create', async data => items.push(row({ ...data, item_id: items.length + 1 })));

  async function upload(products, preview = true) {
    const workbook = XLSX.utils.book_new();
    const rows = products.map(id => ({ 商品编码: id, PN: 'PN-' + id, SN: ' xyz ', 门店ID: 'S', 采购票种: '收据', 最终应付单价: 12, 报价口径: '含税报价' }));
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(rows), '入库');
    const ctx = {
      state: { user: { accessibleStoreIds: ['S'] } },
      request: { body: { operationType: 'INBOUND', importMode: 'SN', previewOnly: preview ? '1' : '0',
        inventoryType: 'normal_qty', resourceTypes: 'REBATE' } },
      file: { buffer: XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) }
    };
    await createBatchApplication(ctx);
    return ctx.body;
  }
  return { upload, tx, items, stock, sold, logs, location };
}

test('批量入库预览和执行按 PN 区分同码 SN，已售原件复用 ID 并开启新周期', async t => {
  const { upload, tx, items, stock, logs } = batchFixture(t);
  assert.deepEqual((await upload(['A', 'B'])).errors, []);
  assert.equal(items.length, 0);
  const { application, validRows } = await upload(['A', 'B'], false);
  assert.equal(validRows, 2);
  for (const item of items) await _test.executeApplicationItem(item, application, tx);
  assert.deepEqual(stock.map(s => [s.pn_code, s.sn_code, s.status]), [
    ['PN-A', 'XYZ', 'in_stock'], ['PN-B', 'XYZ', 'in_stock']
  ]);
  assert.equal(items[0].sn_id, 'old');
  assert.notEqual(items[1].sn_id, 'old');
  assert.deepEqual(items.map(i => i.after_qty), [1, 1]);
  const cycles = logs.filter(log => log.action === 'stock_cycle_reentry');
  assert.equal(cycles.length, 1);
  assert.equal(cycles[0].sn_id, 'old');
  assert.equal(JSON.parse(cycles[0].remark).fromStatus, 'sold');
  assert.equal(cycles[0].options.transaction, tx);
  assert.equal(cycles[0].options.foundationReceipt.invoiceType, '收据');
  assert.equal(cycles[0].options.foundationReceipt.applicationItemId, items[0].item_id);
});

test('同 PN 的 SN 在文件内重复或已在库时拦截，执行时加锁复核最新状态', async t => {
  const { upload, sold, tx, items, logs } = batchFixture(t);
  assert.match((await upload(['A', 'A'])).errors[0].message, /导入文件中SN重复/);
  const { application } = await upload(['A'], false);
  for (const state of ['reserved', 'occupied', 'transferring', 'in_stock']) {
    sold.status = state;
    assert.match((await upload(['A'])).errors[0].message, /不允许重复入库/);
    await assert.rejects(_test.executeApplicationItem(items[0], application, tx), /不允许重复入库/);
    assert.equal(sold.status, state);
  }
  const lastLookup = M.ProductSn.findAll.mock.calls.at(-1).arguments[0];
  assert.equal(lastLookup.lock, tx.LOCK.UPDATE);
  assert.equal(logs.length, 0);
});

test('已售 SN 不得跨商品复用或重新入库至无效门店库位', async t => {
  const { upload, sold, tx, items, logs, location } = batchFixture(t);
  const { application } = await upload(['A'], false);
  sold.product_id = 'B';
  assert.match((await upload(['A'])).errors[0].message, /已关联其他商品/);
  await assert.rejects(_test.executeApplicationItem(items[0], application, tx), /已关联其他商品/);
  sold.product_id = 'A';
  location.status = 0;
  await assert.rejects(_test.executeApplicationItem(items[0], application, tx), /目标库位无效/);
  assert.equal(sold.status, 'sold');
  assert.equal(logs.length, 0);
});
