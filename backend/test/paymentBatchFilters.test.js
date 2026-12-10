const test = require('node:test');
const assert = require('node:assert/strict');
const { Op } = require('sequelize');
const XLSX = require('xlsx');
const M = require('../src/models');
const C = require('../src/modules/finance/payableController');

test('付款批次合并供应商，列表和导出共用筛选且导出不限当前页', async t => {
  const captured = [];
  const batch = { batch_id: 'B', batch_no: 'PB001', distributor_id: 'D', total_amount: 300, total_count: 3, status: 'active',
    create_time: new Date('2026-10-21T00:00:00+08:00'), records: [
      { Settlement: { supplier_name: '供应商甲', distributor_id: 'D', tax_status: 'UNTAXED' } },
      { Settlement: { supplier_name: '供应商乙', distributor_id: 'D', tax_status: 'UNTAXED' } },
      { Settlement: { supplier_name: '供应商甲', distributor_id: 'D', tax_status: 'UNTAXED' } }
    ] };
  t.mock.method(M.sequelize, 'query', async () => { throw Error('No database access in test'); });
  t.mock.method(M.SettlementPaymentBatch, 'findAndCountAll', async options => { captured.push(options); return { count: 2, rows: [batch] }; });
  t.mock.method(M.SettlementPaymentBatch, 'findAll', async options => { captured.push(options); return [batch]; });
  t.mock.method(M.Distributor, 'findAll', async () => [{ distributor_id: 'D', name: '经销商一' }]);
  const query = { keyword: 'EX001', batchNo: 'PB', supplierName: '供应商甲', distributorId: 'D', startDate: '2026-10-01', endDate: '2026-10-21', page: 2, pageSize: 20 };
  const ctx = { query, state: { user: { roles: ['boss'] } }, set() {} };
  await C.getPaymentBatches(ctx, () => {});
  assert.equal(ctx.body.list[0].supplier_names, '供应商甲、供应商乙');
  assert.equal(ctx.body.list[0].total_amount, 300);
  assert.equal(captured[0].where.batch_no[Op.like], '%PB%');
  assert.equal(captured[0].where.distributor_id, 'D');
  assert.equal(captured[0].where.create_time[Op.gte].toISOString(), '2026-09-30T16:00:00.000Z');
  assert.equal(captured[0].where.create_time[Op.lte].toISOString(), '2026-10-21T15:59:59.999Z');
  assert.match(captured[0].where[Op.and][0].val, /EXISTS.*SELECT 1/s);
  assert.match(captured[0].where[Op.and][1].val, /SettlementPaymentBatch.BATCH_NO.*search_payable.SOURCE_NO/s);
  assert.equal(captured[0].offset, 20);
  await C.exportPaymentBatches(ctx);
  assert.equal(captured[1].limit, undefined);
  assert.deepEqual(captured[0].where, captured[1].where);
  const book = XLSX.read(ctx.body, { type: 'buffer' });
  const rows = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]]);
  assert.equal(rows[0]['供应商'], '供应商甲、供应商乙');
  assert.equal(rows[0]['付款总额'], 300);
});

test('经销商筛选与供应商筛选不能覆盖账号权限', async t => {
  let options;
  t.mock.method(M.SettlementPaymentBatch, 'findAndCountAll', async value => { options = value; return { count: 0, rows: [] }; });
  await C.getPaymentBatches({ query: { supplierName: "a' OR 1=1 --", distributorId: 'OTHER' },
    state: { user: { roles: ['finance'], accessibleDistributorIds: ['D'] } } });
  assert.equal(options.where.distributor_id, 'OTHER');
  assert.equal(options.where[Op.and].length, 2);
  assert.match(options.where[Op.and][0].val, /\\'/);
});

test('逐笔已付款明细与 Excel 共用查询，并保留归属门店、类型、状态和备注', async t => {
  const captured = [];
  const settlement = {
    settlement_id: 'S', settlement_type: 'reimbursement', source_no: 'EX-001', payment_status: 'partial_paid',
    payee_name: '李某', distributor_id: 'D', remark: '结算说明', items: [{ payable_id: 'P' }]
  };
  const record = {
    Settlement: settlement,
    toJSON() {
      return {
        Settlement: { ...settlement }, SettlementPaymentBatch: { batch_no: 'PB001', account_name: '银行', distributor_id: 'D' },
        settlement_no: 'ST001', amount: 120, status: 'active', remark: '付款说明'
      };
    }
  };
  t.mock.method(M.SettlementPaymentRecord, 'findAndCountAll', async options => {
    captured.push(options);
    return { count: 3, rows: [record] };
  });
  t.mock.method(M.SettlementPaymentRecord, 'findAll', async options => {
    captured.push(options);
    return [record];
  });
  t.mock.method(M.Payable, 'findAll', async () => [{ payable_id: 'P', source_type: 'reimbursement', source_id: 'E' }]);
  t.mock.method(M.Expense, 'findAll', async () => [{
    expense_id: 'E', expense_type: '多类型费用', store_id: 'A', attribution_type: 'STORE',
    attribution_details_json: '[{"target_name":"甲店"}]',
    expense_items_json: '[{"expenseType":"运费"},{"expenseType":"差旅","attribution":{"stores":[{"target_name":"乙店"}]}}]',
    remark: '报销事由',
    toJSON() { return { expense_id: this.expense_id }; }
  }]);
  t.mock.method(M.Store, 'findAll', async () => [{ store_id: 'A', name: '开单店' }]);
  t.mock.method(M.Distributor, 'findAll', async () => [{ distributor_id: 'D', name: '经销商一' }]);
  const ctx = {
    query: { keyword: "EX-00%", settlementType: 'reimbursement', page: 2, pageSize: 1, recordStatus: 'active' },
    state: { user: { accessibleDistributorIds: ['D'] } }, set() {}
  };
  await C.getPaidPaymentDetails(ctx);
  const row = ctx.body.list[0];
  assert.equal(row.attribution_store_names, '甲店、乙店');
  assert.equal(row.expense_types, '运费、差旅');
  assert.equal(row.payment_status_label, '部分付款');
  assert.equal(row.record_status_label, '已登记');
  assert.equal(captured[0].offset, 1);
  assert.match(captured[0].where[Op.and][0].val, /LOCATE\('EX-00%',.*search_payable\.SOURCE_NO\)/s);
  assert.deepEqual(captured[0].include[0].where[Op.and][0].distributor_id[Op.in], ['D']);
  await C.exportPaidPaymentDetails(ctx);
  assert.equal(captured[1].limit, undefined);
  assert.deepEqual(captured[0].where, captured[1].where);
  const book = XLSX.read(ctx.body, { type: 'buffer' });
  const [entry] = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]]);
  assert.equal(entry['归属门店'], row.attribution_store_names);
  assert.equal(entry['报销类型'], row.expense_types);
  assert.equal(entry['付款金额'], 120);
  assert.equal(entry['付款备注'], '付款说明');
  assert.equal(entry['结算备注'], '结算说明');
  assert.equal(entry['业务备注'], '报销事由');
});

test('待付款列表、合计与导出使用同一关键词和经销商范围', async t => {
  const captured = [];
  t.mock.method(M.Settlement, 'findAndCountAll', async options => {
    captured.push(options);
    return { rows: [], count: 0 };
  });
  t.mock.method(M.Settlement, 'findOne', async options => {
    captured.push(options);
    return { payableAmount: 0, refundAmount: 0 };
  });
  t.mock.method(M.Settlement, 'findAll', async options => {
    captured.push(options);
    return [];
  });
  const ctx = {
    query: { keyword: '运费', settlementType: 'expense', paymentStatus: 'partial_paid' },
    state: { user: { accessibleDistributorIds: ['D'] } }, set() {}
  };
  await C.getPaymentCandidates(ctx);
  await C.exportPaymentCandidates(ctx);
  assert.deepEqual(captured[0].where, captured[1].where);
  assert.deepEqual(captured[0].where, captured[2].where);
  assert.equal(captured[0].where.settlement_type, 'expense');
  assert.equal(captured[0].where.payment_status, 'partial_paid');
  assert.match(captured[0].where[Op.and][0].val, /LOCATE\('运费', Settlement\.SETTLEMENT_NO\).*search_expense\.REMARK/s);
  assert.deepEqual(captured[0].where[Op.and][1].distributor_id[Op.in], ['D']);
  const book = XLSX.read(ctx.body, { type: 'buffer' });
  const [headers] = XLSX.utils.sheet_to_json(book.Sheets['实际付款'], { header: 1 });
  for (const header of ['归属门店', '报销类型', '业务备注', '结算备注', '备注', '导入标识']) {
    assert.ok(headers.includes(header), header);
  }
});

test('财务确认历史待付款票种后解除付款限制，已付清结算不能更改', async t => {
  const transaction = { LOCK: { UPDATE: 'UPDATE' } };
  const row = {
    settlement_id: 'S', settlement_no: 'ST001', settlement_type: 'reimbursement',
    status: 'confirmed', payment_status: 'unpaid', tax_status: 'UNKNOWN', distributor_id: 'D',
    async update(values) { Object.assign(this, values); }
  };
  t.mock.method(M.sequelize, 'transaction', run => run(transaction));
  t.mock.method(M.Settlement, 'findByPk', async () => row);
  const audit = t.mock.method(M.BusinessActionLog, 'create', async () => {});
  const ctx = {
    params: { id: row.settlement_id }, state: { user: { staffId: 32, accessibleDistributorIds: ['D'] } },
    request: { body: { invoiceType: '无发票', reason: '已核对原凭证' } },
    throw(status, message) { throw Object.assign(new Error(message), { status }); }
  };
  await C.confirmPaymentInvoiceType(ctx);
  assert.equal(row.tax_status, 'NO_INVOICE');
  assert.equal(JSON.parse(audit.mock.calls[0].arguments[0].detail_json).previousTaxStatus, 'UNKNOWN');
  row.payment_status = 'paid';
  row.tax_status = 'UNKNOWN';
  await assert.rejects(C.confirmPaymentInvoiceType(ctx), { status: 409 });
});
