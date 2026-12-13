const test = require('node:test');
const assert = require('node:assert/strict');
const models = require('../src/models');
const salesController = require('../src/modules/sales/controller');
const customerOpsService = require('../src/modules/customerOps/service');

function buildContext(items) {
  return {
    params: { orderId: 'ORDER_1' },
    request: { body: { items: items.map(item => ({
      productId: 'PRODUCT_1', pnCode: 'PN001', salePrice: 100, quantity: 1,
      selectedResourceTypes: ['GOV_SUBSIDY'], ...item
    })) } },
    state: { user: { staffId: 'STAFF_1', name: 'tester', roleCode: 'staff', accessibleStoreIds: ['STORE_1'], accessibleDistributorIds: ['DIST_1'] } },
    body: null
  };
}

async function withSalesStubs({ lockedCount }, callback) {
  const originals = {
    orderFindByPk: models.Order.findByPk,
    itemFindAll: models.OrderItem.findAll,
    paymentFindAll: models.OrderPayment.findAll,
    productFindAll: models.Product.findAll,
    rightCount: models.InventoryResourceRight.count,
    grossProfitFindOne: models.OrderGrossProfit.findOne,
    transaction: models.sequelize.transaction,
    reconcileOrder: customerOpsService.reconcileOrder
  };
  const updatedItem = {};
  const order = {
    order_id: 'ORDER_1',
    order_no: 'SO001',
    create_staff_id: 'STAFF_1',
    create_user: 'tester',
    Store: { store_id: 'STORE_1', distributor_id: 'DIST_1' },
    store_id: 'STORE_1',
    order_status: '未归档',
    reload: async () => {},
    update: async () => {}
  };
  const item = {
    item_id: 1,
    product_id: 'PRODUCT_1',
    pn_code: 'PN001',
    sale_price: 100,
    quantity: 1,
    subtotal: 100,
    sn_id: null,
    sn_code: 'SN001',
    use_gov_subsidy: 1,
    selected_resource_types: '["GOV_SUBSIDY"]',
    update: async values => Object.assign(updatedItem, values)
  };

  models.Order.findByPk = async () => order;
  models.OrderItem.findAll = async () => [item];
  models.OrderPayment.findAll = async () => [{ payment_method: '现金', amount: 100 }];
  models.Product.findAll = async () => [{ product_id: 'PRODUCT_1', status: 1, is_deleted: 0 }];
  models.InventoryResourceRight.count = async () => lockedCount;
  models.OrderGrossProfit.findOne = async () => null;
  models.sequelize.transaction = async handler => handler({ LOCK: { UPDATE: 'UPDATE' } });
  customerOpsService.reconcileOrder = async () => {};

  try {
    await callback(updatedItem);
  } finally {
    models.Order.findByPk = originals.orderFindByPk;
    models.OrderItem.findAll = originals.itemFindAll;
    models.OrderPayment.findAll = originals.paymentFindAll;
    models.Product.findAll = originals.productFindAll;
    models.InventoryResourceRight.count = originals.rightCount;
    models.OrderGrossProfit.findOne = originals.grossProfitFindOne;
    models.sequelize.transaction = originals.transaction;
    customerOpsService.reconcileOrder = originals.reconcileOrder;
  }
}

test('selected resources do not block filling the real SN id during archive preparation', async () => {
  await withSalesStubs({ lockedCount: 0 }, async updatedItem => {
    const ctx = buildContext([{ itemId: 1, snId: 'SN_ROW_1', snCode: 'SN001' }]);
    await salesController.update(ctx);
    assert.equal(updatedItem.sn_id, 'SN_ROW_1');
    assert.deepEqual(JSON.parse(updatedItem.selected_resource_types), ['GOV_SUBSIDY']);
  });
});

test('an actual resource lock still prevents replacing the SN', async () => {
  await withSalesStubs({ lockedCount: 1 }, async () => {
    const ctx = buildContext([{ itemId: 1, snId: 'OTHER_SN_ROW', snCode: 'SN002' }]);
    await assert.rejects(
      salesController.update(ctx),
      error => error.status === 409 && error.message.includes('存在已锁定的SN资源权益')
    );
  });
});

test('归档时同一 SN 的主机与服务分别绑定库存，同一件重复销售仍会被拒绝', async t => {
  const order = { order_id: 'ORDER_1', store_id: 'STORE_1' };
  const location = { location_id: 'NORMAL', store_id: order.store_id, type: 'normal_qty', status: 1 };
  const items = ['PC', 'CARE'].map((product_id, index) => ({
    item_id: index + 1, product_id, pn_code: 'PN-' + product_id, sn_code: 'SN001', quantity: 1,
    async update(values) { Object.assign(this, values); }
  }));
  t.mock.method(models.OrderItem, 'findAll', async () => items);
  t.mock.method(models.ProductPn, 'findAll', async () => items.map(({ product_id, pn_code }) => ({ product_id, pn_code })));
  t.mock.method(models.Product, 'findAll', async () => items.map(({ product_id }) => ({ product_id, need_sn: 1 })));
  t.mock.method(models.ProductSn, 'findOne', async ({ where }) => {
    assert.equal(where.store_id, order.store_id);
    assert.equal(where.sn_code, 'SN001');
    assert.equal(where.pn_code, 'PN-' + where.product_id);
    return { ...where, sn_id: 'stock-' + where.product_id, location_id: location.location_id, status: 'in_stock' };
  });
  t.mock.method(models.Location, 'findByPk', async () => location);
  t.mock.method(models.sequelize, 'query', async (sql, { replacements }) =>
    sql.includes('FROM T_PRODUCT_SN') ? [{ ...location, snId: replacements.snIds[0] }] : []);
  const check = () => salesController._test.validateAndDeductInventoryForArchive(order, null, { deduct: false });
  await check();
  assert.deepEqual(items.map(row => row.sn_id), ['stock-PC', 'stock-CARE']);
  items.push({ ...items[0], item_id: 3, sn_id: null });
  await assert.rejects(check(), /同一商品的 SN 只能使用一次/);
});
