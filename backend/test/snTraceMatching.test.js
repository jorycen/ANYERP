const test = require('node:test');
const assert = require('node:assert/strict');
const { sequelize } = require('../src/models');
const { snTrace } = require('../src/modules/inventory/controller');

test('SN追踪统一匹配当前码、历史旧码及入库JSON明细，保留原单据权限', async t => {
  const hex = value => Buffer.from(value).toString('hex').toUpperCase();
  t.mock.method(sequelize, 'query', async (sql, options) => {
    const r = options.replacements;
    if (sql.includes('FROM T_SN_DISTRIBUTOR_PRICE_CHANGE_LOG') || sql.includes('FROM T_BUSINESS_ACTION_LOG')) {
      assert.equal(r.snId, 'SN-ID');
      return [];
    }
    if (r.snCodeHex) {
      assert.equal(r.snCodeHex, hex('MP2TN2T4'));
      assert.match(sql, /UPPER\(TRIM\(sn_code\)\)/);
      assert.match(sql, /UPPER\(TRIM\(old_sn_code\)\)/);
      return [{ sn_id: 'SN-ID', sn_code: 'new-code', old_sn_code: 'mp2tn2t4' }];
    }
    if (sql.includes('FROM T_PURCHASE_REQUEST pr')) return [{ request_id: 'PR', request_no: 'PR001', store_id: 'STORE', apply_user: '甲', create_time: '2026-10-26 10:30:48' }];
    assert.ok(r.snCodesHex.includes(hex('MP2TN2T4')));
    assert.ok(r.snCodesHex.includes(hex('NEW-CODE')));
    assert.ok(r.snIdsHex.includes(hex('SN-ID')));
    if (sql.includes('FROM T_PRODUCT_SN sn')) {
      assert.match(sql, /UPPER\(TRIM\(sn.SN_CODE\)\)/);
      return [{ sn_id: 'SN-ID', sn_code: 'NEW-code', status: 'sold', store_id: 'STORE', product_name: '电脑' }];
    }
    if (sql.includes('FROM T_SN_LOG')) {
      assert.match(sql, /UPPER\(TRIM\(old_sn_code\)\)/);
      return [];
    }
    if (sql.includes('FROM T_INBOUND_ITEM ii')) {
      assert.match(sql, /UPPER\(TRIM\(ii.sn_code\)\)/);
      assert.match(sql, /JSON_TABLE/);
      assert.match(sql, /UPPER\(TRIM\(received_sn.sn_code\)\)/);
      return [{ inbound_id: 'IN', inbound_no: 'IN001', store_id: 'STORE', source_type: 'purchase', purchase_request_id: 'PR', create_user: '甲', receive_time: '2026-10-26 18:01:30' }];
    }
    if (sql.includes('FROM T_ORDER_ITEM oi')) {
      assert.match(sql, /UPPER\(TRIM\(oi.sn_code\)\)/);
      return [{ order_id: 'ORDER', order_no: 'ORD001', store_id: 'STORE', create_user: '甲', create_time: '2026-10-26 18:07:42' }];
    }
    if (sql.includes('FROM T_RETURN_STOCK_ITEM ri') || sql.includes('FROM T_TRANSFER_ITEM ti')) return [];
    throw new Error('Unexpected trace query');
  });
  for (const code of ['MP2TN2T4', 'mp2tn2t4', '  Mp2tN2t4  ']) {
    const ctx = { params: { snCode: code }, query: {}, state: { user: { roleCode: 'boss' } }, throw(status, message) { throw Object.assign(new Error(message), { status }); } };
    await snTrace(ctx);
    assert.equal(ctx.body.data.currentStatus, 'sold');
    assert.deepEqual(ctx.body.data.timeline.map(row=>row.ref_no), ['ORD001', 'IN001', 'PR001']);
    ctx.state.user = { roleCode: 'finance', accessibleStoreIds: ['OTHER'] };
    await snTrace(ctx);
    const summary = ctx.body.data.timeline;
    assert.deepEqual(summary.map(e => e.type), ['sale', 'purchase_inbound']);
    for (const row of summary) {
      assert.equal(row.can_view_order, false);
      assert.deepEqual(Object.keys(row).sort(), ['can_view_order', 'description', 'label', 'time', 'type']);
    }
    assert.doesNotMatch(JSON.stringify(summary), /ORD001|IN001|PR001|甲/);
  }
});

function mockLifecycle(t, { logs = [], inbounds = [], sales = [], returns = [], transfers = [], candidates } = {}) {
  t.mock.method(sequelize, 'query', async (sql, { replacements }) => {
    if (sql.includes('FROM T_SN_DISTRIBUTOR_PRICE_CHANGE_LOG') || sql.includes('FROM T_BUSINESS_ACTION_LOG')) return [];
    if (replacements.snCodeHex) return [];
    if (sql.includes('FROM T_PRODUCT_SN sn')) return candidates || [{ sn_id: '1', product_id: 'A', sn_code: 'S1', pn_code: 'P1', status: 'sold' }];
    if (sql.includes('FROM T_SN_LOG')) return logs;
    if (sql.includes('FROM T_PURCHASE_REQUEST pr') || sql.includes('FROM T_SALES_RETURN_REQUEST\n')) return [];
    if (sql.includes('FROM T_INBOUND_ITEM ii')) {
      assert.match(sql, /T_INBOUND_ITEM_SN/);
      assert.match(sql, /'completed','returned'/);
      return inbounds;
    }
    if (sql.includes('FROM T_ORDER_ITEM oi')) {
      assert.match(sql, /o.is_deleted = 0/);
      assert.match(sql, /NOT IN \('draft','voided'/);
      assert.match(sql, /sri.order_item_id = oi.item_id/);
      assert.match(sql, /oi.sn_id = :selectedId/);
      assert.equal(replacements.selectedId, '1');
      assert.equal(replacements.productId, 'A');
      return sales;
    }
    if (sql.includes('FROM T_RETURN_STOCK_ITEM ri')) return returns;
    if (sql.includes('FROM T_TRANSFER_ITEM ti')) return transfers;
    throw new Error('Unexpected query');
  });
  return async (user, query = {}) => {
    const ctx = { params: { snCode: 'S1' }, query, state: { user },
      throw(status, message) { throw Object.assign(new Error(message), { status }); } };
    await snTrace(ctx);
    return ctx.body.data;
  };
}

test('退库仍保留首次收货，重入和调拨日志与单据合并，跨门店只返回摘要', async t => {
  const trace = mockLifecycle(t, {
    logs: [
      { action: 'return', remark: '采购退库：RTN1', create_time: 20 },
      { action: 'stock_cycle_reentry', remark: '{"document":"IN2","purchaseId":"secret"}', create_time: 29 },
      { action: 'transfer_out_confirm', remark: '单号：TRF1', create_time: 40 },
      { action: 'transfer_in_confirm', remark: '单号：TRF1', create_time: 50 },
    ],
    inbounds: [
      { inbound_id: 'a', inbound_no: 'IN1', source_type: 'purchase', status: 'returned', receive_time: 10, store_name: '甲店' },
      { inbound_id: 'b', inbound_no: 'IN2', source_type: 'purchase', receive_time: 30, store_name: '乙店' },
      { inbound_id: 'c', inbound_no: 'IN3', source_type: 'TRANSFER', source_no: 'TRF1', create_time: 38, store_name: '丙店' }
    ],
    returns: [{ return_id: 'r', return_no: 'RTN1', execute_time: 20, create_time: 15 }],
    transfers: [{ transfer_id: 't', transfer_no: 'TRF1', shipping_time: 40, receiving_time: 51, from_store_name: '乙店', to_store_name: '丙店' }],
    sales: [{ order_id: 'o', order_no: 'SO1', create_user: 'secret', create_time: 55, archive_time: 60 }]
  });
  const { timeline } = await trace({ roles: ['clerk'], name: '其他人' });
  assert.deepEqual(timeline.map(e => e.time), [60,50,40,30,20,10]);
  assert.deepEqual(timeline.map(e => e.label), ['已销售','调拨入库','调拨出库','再次采购入库','采购退库','采购入库']);
  assert.ok(timeline.every(e => !e.ref_id && !e.can_view_order && !e.user && !e.id));
  assert.doesNotMatch(JSON.stringify(timeline), /RTN1|TRF1|IN1|SO1|secret|purchaseId/);
  const boss = await trace({ roles: ['boss'] });
  assert.deepEqual(boss.timeline.map(e => e.ref_no), ['SO1','IN3','TRF1','IN2','RTN1','IN1']);
});

test('销售退货审批和重新收货分开显示，独立操作日志不透传内部备注', async t => {
  const trace = mockLifecycle(t, {
    logs: [
      { action: 'return', remark: '销售退单已审批，待重新入库：R1', create_time: 20 },
      { action: 'inbound', remark: '销售退库重新入库：R1', create_time: 31 },
      { action: 'location_adjust', remark: '{"price":123}', create_time: 40 },
    ],
    sales: [{ order_id: 'o', order_no: 'S', archive_time: 10, sales_return_no: 'R1', sales_return_status: 'completed' }],
    inbounds: [{ inbound_id: 'i', inbound_no: 'I', source_no: 'R1', source_type: 'SALES_RETURN', receive_time: 30 }]
  });
  const { timeline } = await trace({ roles: ['manager'], accessibleStoreIds: [] });
  assert.deepEqual(timeline.map(e => e.label), ['库位调整','销售退货入库','销售退货审批通过','已销售']);
  assert.doesNotMatch(JSON.stringify(timeline), /price|R1/);
});

test('同码多商品先返回候选，不跨商品合并，拒绝无关档案', async t => {
  const lookup = mockLifecycle(t, { candidates: [{sn_id:'1',sn_code:'S1',pn_code:'P1'}, {sn_id:'2',sn_code:'S1',pn_code:'P2'}] });
  const result = await lookup({ roles: ['boss'] });
  assert.deepEqual(result.candidates.map(c => c.pnCode), ['P1','P2']);
  assert.equal(result.timeline, undefined);
  const mismatch = mockLifecycle(t, { candidates: [{sn_id:'3',sn_code:'unrelated'}] });
  await assert.rejects(mismatch({ roles: ['boss'] }, { snId: '3' }), { status: 404 });
});
