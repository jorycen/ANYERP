const test = require('node:test');
const assert = require('node:assert/strict');
const { _test } = require('../src/modules/inventory/controller');

const sequelize = {
  literal(value) {
    return { literal: value };
  }
};

test('SN 查询按业务仓型优先级、库龄和状态更新时间在分页前排序', () => {
  const order = _test.buildSnListBusinessOrder(sequelize);

  assert.equal(order.length, 4);
  assert.equal(order[0][1], 'ASC');
  assert.match(order[0][0].literal, /status` = 'in_stock'.*inventory_type` = 'normal_qty' THEN 10/s);
  assert.match(order[0][0].literal, /inventory_type` = 'display_qty' THEN 20/s);
  assert.match(order[0][0].literal, /status` IN \('reserved', 'occupied', 'display_hold'\).*inventory_type` = 'pending_qty'\) THEN 30/s);
  assert.match(order[0][0].literal, /inventory_type` = 'demo_qty' THEN 40/s);
  assert.match(order[0][0].literal, /inventory_type` = 'rental_demo_qty' THEN 50/s);
  assert.match(order[0][0].literal, /inventory_type` = 'unsellable_qty' THEN 60/s);
  assert.match(order[0][0].literal, /status` = 'sold' THEN 90/s);
  assert.match(order[0][0].literal, /ELSE 99/s);
  assert.deepEqual(order.slice(1).map(item => item[1]), ['ASC', 'DESC', 'DESC']);
  assert.match(order[1][0].literal, /COALESCE\(`ProductSn`\.`original_inbound_time`, `ProductSn`\.`inbound_time`\)/);
  assert.match(order[2][0].literal, /`ProductSn`\.`update_time`/);
  assert.equal(order[3][0].literal, '`ProductSn`.`sn_id`');
});

test('实际排序表达式在分页前将销售仓、占用组和已销售 SN 分开，按库龄和更新时间排序', t => {
  const db=new (require('node:sqlite').DatabaseSync)(':memory:');
  t.after(()=>db.close());
  db.exec(`CREATE TABLE ProductSn(sn_id,status,inventory_type,original_inbound_time,inbound_time,update_time);
    INSERT INTO ProductSn VALUES
     (1,'sold','normal_qty',1,1,10),(2,'sold','normal_qty',2,2,20),
     (3,'in_stock','normal_qty',NULL,9,1),(4,'in_stock','normal_qty',2,12,2),
     (5,'display_hold','display_qty',5,5,1),(6,'occupied','normal_qty',4,4,2),
     (7,'reserved','normal_qty',3,3,1),(8,'in_stock','pending_qty',6,6,3),
     (9,'in_stock','display_qty',8,8,1),(10,'in_stock','demo_qty',1,1,1)`);
  const order=_test.buildSnListBusinessOrder(sequelize).map(([expr,dir])=>expr.literal+' '+dir).join(',');
  const page=db.prepare('SELECT sn_id FROM ProductSn ORDER BY '+order+' LIMIT 5 OFFSET ?');
  assert.deepEqual(page.all(0).map(r=>r.sn_id),[4,3,9,7,6]);
  assert.deepEqual(page.all(5).map(r=>r.sn_id),[5,8,10,2,1]);
});

test('SN采购成本仅经销商管理、财务和采购岗位可见', () => {
  for (const role of ['boss', 'admin', 'finance', 'purchaser']) {
    assert.equal(_test.canViewSnPurchaseCost({ roles: [role] }), true);
  }
  for (const role of ['business', 'cashier', 'manager', 'store_manager', 'store_admin', 'clerk', 'staff', 'mall_report_viewer']) {
    assert.equal(_test.canViewSnPurchaseCost({ roles: [role] }), false);
  }
});
