const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../src/models');
const A = require('../src/modules/finance/expenseApplication');
const C = require('../src/modules/finance/controller');
const Service = require('../src/modules/finance/expenseService');
const approval = require('../src/modules/approval/service');
const { summarizeAllocatedExpenses } = require('../src/modules/finance/expenseCostAllocation');
const tx = { LOCK: { UPDATE: 'UPDATE' } };
const row = values => ({ ...values, async update(patch) { Object.assign(this, patch); return this; }, toJSON() { return { ...this }; } });
const recipient = { source: 'TEMPORARY', payeeName: '临时收款人', bankName: '测试银行', accountNumber: '001234567890' };
const file = { url: 'cloud://test/expense/receipt.xlsx', name: '费用明细.xlsx' };
const ctx = (body = {}) => ({ request: { body }, state: { user: { staffId: 1, name: '申请员工', roles: ['clerk'], accessibleStoreIds: ['S1'] } }, params: {}, throw(status, message) { throw Object.assign(Error(message), { status }); } });

test('三类付款信息冻结在申请单；员工只显示员工账户，手工账户保留前导零', () => {
  assert.equal(A.recipient(recipient, 'CORPORATE', '员工').mode, 'UNIT');
  assert.equal(A.recipient(recipient, 'CORPORATE_OTHER', '员工').mode, 'OTHER');
  assert.equal(A.recipient(recipient, 'CORPORATE', '员工').accountNumber, '001234567890');
  assert.deepEqual(A.recipient(recipient, 'PERSONAL_ADVANCE', '员工'), { version: 1, mode: 'EMPLOYEE', payeeName: '员工', description: '支付至员工账户' });
  assert.throws(() => A.recipient({}, 'CORPORATE', ''), /付款账号/);
  assert.throws(() => A.recipient({ ...recipient, source: 'SUPPLIER' }, 'CORPORATE', ''), /请选择已有供应商/);
});

test('单一付款信息输入保留原文，审批和付款快照均可读取，不要求拆分字段', () => {
  const text = '临时单位\n测试银行\n001234567890';
  const value = A.recipient({ paymentText: text }, 'CORPORATE', '员工');
  assert.equal(value.paymentText, text);
  assert.equal(value.accountNumber, text);
  const expense = M.Expense.build({ recipient_snapshot_json: JSON.stringify(value) });
  assert.equal(expense.recipient_display, text);
  assert.equal(A.recipient(value, 'CORPORATE', '员工').paymentText, text);
  assert.throws(() => A.recipient({ paymentText: '  ' }, 'CORPORATE', ''), /付款账号/);
  assert.throws(() => A.recipient({ paymentText: 'a'.repeat(2001) }, 'CORPORATE', ''), /2000/);
  assert.equal(A.recipient({ paymentText: text }, 'PERSONAL_ADVANCE', '员工').paymentText, undefined);
});

test('提交必须有图片、PDF或Excel附件，草稿可不传，拒绝脚本等文件类型', () => {
  assert.throws(() => A.attachments([]), /至少上传/);
  assert.equal(A.attachments([], true).length, 0);
  assert.equal(A.attachments([file, { url: 'https://example.com/proof.pdf', name: '凭证.pdf' }, 'cloud://test/proof.jpg']).length, 3);
  assert.throws(() => A.attachments([{ url: 'https://example.com/a.html', name: 'a.html' }]), /仅支持/);
  assert.throws(() => A.attachments([{ url: 'javascript:alert(1)', name: 'a.pdf' }]), /地址无效/);
});

test('分摊金额精确到分，拒绝负数、不完整金额与一分钱差额', () => {
  const input = { attributionType: 'STORE', attributionMethod: 'MANUAL', totalAmount: 100, sourceStoreId: 'S1' };
  for (const amount of [-1, 'not money', 99.99, 100.01, 100.001]) {
    assert.throws(() => Service.normalizeAttribution({ ...input, allocationDetails: [{ targetId: 'S1', amount }] }));
  }
});

test('当前审批人可读取本单收款附件，非审批人不能通过更换单号访问', async t => {
  const expense = row({ expense_id: 'E', applicant_staff_id: 2, source_type: 'expense', store_id: 'OTHER', recipient_snapshot_json: JSON.stringify(recipient), attachment_urls: JSON.stringify([file]) });
  t.mock.method(M.Expense, 'findByPk', async () => expense);
  t.mock.method(M.ApprovalFlowInstance, 'findOne', async () => ({ instance_id: 'I' }));
  let assigned = true;
  t.mock.method(M.ApprovalTask, 'findOne', async () => assigned ? { task_id: 'T' } : null);
  const request = ctx(); request.params.id = 'E';
  await C.getExpenseDetail(request);
  assert.equal(request.body.data.recipient_snapshot_json, JSON.stringify(recipient));
  assigned = false;
  await assert.rejects(C.getExpenseDetail(request), error => error.status === 403);
});

function fixtures(t) {
  const periods = [], created = [], instances = [];
  t.mock.method(M.sequelize, 'query', async () => { throw Error('Unexpected database access'); });
  t.mock.method(M.sequelize, 'transaction', async callback => callback(tx));
  t.mock.method(M.ExpenseType, 'findOne', async () => ({ type_id: 'TYPE', name: '经营费用' }));
  t.mock.method(M.ExpenseType, 'findAll', async () => [{ type_id: 'TYPE', name: '经营费用' }]);
  t.mock.method(M.Store, 'findByPk', async () => ({ store_id: 'S1', name: '源门店', distributor_id: 'D1' }));
  t.mock.method(M.Store, 'findAll', async options => ['S1', 'S2'].filter(id => (options.where.store_id[require('sequelize').Op.in] || options.where.store_id).includes(id)).map(id => ({ store_id: id, name: id === 'S1' ? '源门店' : '跨经销商门店', distributor_id: id === 'S1' ? 'D1' : 'D2' })));
  t.mock.method(M.ExpenseAccountingPeriod, 'findOne', async options => { periods.push(options.where.distributor_id); return null; });
  t.mock.method(M.Expense, 'create', async values => { const result = row(values); created.push(result); return result; });
  t.mock.method(M.ApprovalFlowDefinition, 'findOne', async () => ({ status: 'published' }));
  t.mock.method(approval, 'startInstance', async values => { instances.push(values); return {}; });
  return { periods, created, instances };
}

test('多类型费用由后台合计，仅创建一份整单审批并冻结所有类型',async t=>{
  t.mock.method(Date, 'now', () => Date.parse('2026-11-01T00:00:00+08:00'));
 const f=fixtures(t);
 t.mock.method(M.ExpenseType,'findAll',async()=>[{type_id:'TYPE',name:'交通'},{type_id:'TYPE2',name:'住宿'}]);
 const body={storeId:'S1',expenseParty:'费用单位',expenseItems:[{expenseTypeId:'TYPE',amount:10.01},{expenseTypeId:'TYPE2',amount:20.02}],paymentMethod:'PERSONAL_ADVANCE', invoiceType: '无发票', expenseDate:'2026-11-16',attachmentUrls:[file],attributionType:'STORE'};
 await C.createExpense(ctx(body));
 assert.equal(f.created.length,1);assert.equal(f.created[0].amount,30.03);assert.equal(f.instances.length,1);
 assert.equal(f.instances[0].payload.expenseItems.length,2);
 assert.equal(JSON.parse(f.created[0].expense_items_json)[1].expenseType,'住宿');
 await assert.rejects(C.createExpense(ctx({...body,amount:30.02})),/总额/);
 await assert.rejects(C.createExpense(ctx({...body,expenseItems:[]})),/明细/);
 assert.equal(f.created.length,1);
});

test('员工垫付和经营承担方相互独立；跨经销商平均分摊校验两边月份且不扩大付款来源', async t => {
  t.mock.method(Date, 'now', () => Date.parse('2026-10-01T00:00:00+08:00'));
  const fixture = fixtures(t);
  t.mock.method(M.ExpensePerformanceAllocation, 'create', async () => { throw Error('Must not deduct employee performance'); });
  const request = ctx({ storeId: 'S1', expenseTypeId: 'TYPE', expenseParty: '费用单位', amount: 100.01, paymentMethod: 'PERSONAL_ADVANCE', invoiceType: '无发票',
    expenseDate: '2026-10-21', attributionType: 'STORE', attributionMethod: 'AVERAGE', attachmentUrls: [file],
    allocationDetails: [{ targetId: 'S1' }, { targetId: 'S2' }] });
  await C.createExpense(request);
  assert.equal(fixture.created[0].distributor_id, 'D1');
  assert.equal(fixture.created[0].status, 'pending_approval');
  const allocations = JSON.parse(fixture.created[0].attribution_details_json);
  assert.equal(allocations.reduce((sum, item) => Math.round((sum + item.amount) * 100) / 100, 0), 100.01);
  assert.equal(allocations[1].target_name, '跨经销商门店');
  assert.ok(fixture.periods.includes('D2'));
  assert.equal(JSON.parse(fixture.created[0].recipient_snapshot_json).mode, 'EMPLOYEE');
  assert.equal(fixture.instances[0].payload.attachmentUrls[0].name, '费用明细.xlsx');
});

test('公司其他账户申请保留单据快照，不修改供应商档案；缺附件及个人自动绩效归属被阻止', async t => {
  t.mock.method(Date, 'now', () => Date.parse('2026-10-01T00:00:00+08:00'));
  const fixture = fixtures(t);
  t.mock.method(M.Supplier, 'update', async () => { throw Error('Must not change master data'); });
  const body = { storeId: 'S1', expenseTypeId: 'TYPE', expenseParty: '费用收款方', amount: 200, paymentMethod: 'CORPORATE_OTHER', invoiceType: '专票',
    recipient, attachmentUrls: [file], attributionType: 'PRODUCT_SIDE', expenseDate: '2026-10-21' };
  await C.createExpense(ctx(body));
  assert.equal(JSON.parse(fixture.created[0].recipient_snapshot_json).mode, 'OTHER');
  assert.equal(fixture.created[0].payment_method, 'CORPORATE');
  assert.equal(fixture.created[0].attribution_type, 'PRODUCT_SIDE');
  await assert.rejects(C.createExpense(ctx({ ...body, attachmentUrls: [] })), /至少上传/);
  await assert.rejects(C.createExpense(ctx({ ...body, attributionType: 'PERSONAL' })), /不能自动扣减员工绩效/);
  assert.equal(fixture.created.length, 1);
});

test('申请保存跨月摊销，审批更改起止月份后保留申请期间', async t => {
  t.mock.method(Date, 'now', () => Date.parse('2026-10-01T00:00:00+08:00'));
  const fixture = fixtures(t);
  t.mock.method(M.sequelize, 'query', async sql => {
    assert.match(sql, /T_FINANCIAL_PROFIT_PERIOD/);
    return [];
  });
  const application = ctx({ storeId: 'S1', expenseTypeId: 'TYPE', expenseParty: '费用单位',
    amount: 12000, paymentMethod: 'PERSONAL_ADVANCE', invoiceType: '无发票',  expenseDate: '2026-10-21',
    attributionType: 'STORE', attributionMethod: 'MANUAL', attachmentUrls: [file],
    allocationDetails: [{ targetId: 'S1', amount: 7200 }, { targetId: 'S2', amount: 4800 }],
    amortizationStartMonth: '2026-10', amortizationEndMonth: '2026-12' });
  await C.createExpense(application);
  const expense = fixture.created[0];
  assert.deepEqual([expense.amortization_start_month, expense.amortization_end_month], ['2026-10', '2026-12']);
  const instance = row({ instance_id: 'I', create_time: new Date('2026-10-21T00:00:00+08:00'), payload_json: JSON.stringify(fixture.instances[0].payload) });
  t.mock.method(M.Expense, 'findByPk', async () => expense);
  t.mock.method(M.ApprovalFlowInstance, 'findOne', async () => instance);
  t.mock.method(M.ApprovalTask, 'findOne', async () => ({ node_name: '最终审核' }));
  t.mock.method(M.BusinessActionLog, 'create', async () => {});
  const adjustment = ctx({ amortizationStartMonth: '2026-11', amortizationEndMonth: '2027-01' });
  adjustment.params.id = expense.expense_id;
  await C.updateExpenseAttribution(adjustment);
  const payload = JSON.parse(instance.payload_json);
  assert.deepEqual(payload.requestedAmortization, { startMonth: '2026-10', endMonth: '2026-12' });
  assert.deepEqual([payload.amortizationStartMonth, payload.amortizationEndMonth], ['2026-11', '2027-01']);
  const allocations = JSON.parse(expense.attribution_details_json);
  const monthly = require('../src/modules/finance/expenseAmortization').splitSchedule(allocations,
    expense.amortization_start_month, expense.amortization_end_month);
  assert.deepEqual(monthly.map(row => [row.amount, ...row.allocations.map(item => item.amount)]),
    [[4000, 2400, 1600], [4000, 2400, 1600], [4000, 2400, 1600]]);
});

test('当前审批人可切换产品端或跨经销商分摊，保存前重查节点，保留收款及附件快照', async t => {
  fixtures(t);
  const expense = row({ expense_id: 'E', source_type: 'expense', status: 'pending_approval', amount: 100, store_id: 'S1', distributor_id: 'D1', accounting_month: '2026-10', attribution_type: 'STORE', attribution_details_json: '[]', recipient_snapshot_json: JSON.stringify(recipient) });
  const instance = row({ instance_id: 'I', create_time: new Date('2026-10-21T00:00:00+08:00'), payload_json: JSON.stringify({ attachmentUrls: [file], recipient }) });
  let logs = [];
  t.mock.method(M.Expense, 'findByPk', async () => expense);
  t.mock.method(M.ApprovalFlowInstance, 'findOne', async () => instance);
  t.mock.method(M.ApprovalTask, 'findOne', async () => ({ node_name: '最终审核' }));
  t.mock.method(M.BusinessActionLog, 'create', async values => { logs.push(values); });
  const request = ctx({ attributionType: 'PRODUCT_SIDE', attributionMethod: 'AVERAGE', accountingMonth: '2026-11' }); request.params.id = 'E';
  await C.updateExpenseAttribution(request);
  assert.equal(expense.attribution_type, 'PRODUCT_SIDE');
  assert.equal(expense.accounting_month, '2026-11');
  assert.equal(JSON.parse(instance.payload_json).accountingMonth, '2026-11');
  assert.equal(JSON.parse(instance.payload_json).attachmentUrls[0].name, file.name);
  assert.equal(logs.length, 1);
  request.request.body.accountingMonth = '2026-13';
  await assert.rejects(C.updateExpenseAttribution(request), /YYYY-MM/);
  assert.equal(expense.accounting_month, '2026-11');
  request.request.body.accountingMonth = '2026-12';
  t.mock.method(M.ExpenseAccountingPeriod, 'findOne', async () => ({ status: 'closed' }));
  await assert.rejects(C.updateExpenseAttribution(request), /已锁定/);
  assert.equal(expense.accounting_month, '2026-11');
  t.mock.method(M.ApprovalTask, 'findOne', async () => null);
  await assert.rejects(C.updateExpenseAttribution(request), error => error.status === 403);
});

test('经营统计计入来自其他经销商的门店分摊，合并查询不重复计整笔费用', async t => {
  let index = 0;
  t.mock.method(M.sequelize, 'query', async sql => {
    if (sql.includes('T_SN_SALES_BONUS_RECOVERY')) return [];
    index++;
    if (index === 1 || index === 2) return [{ storeId: 'S2', storeName: '门店二', distributorId: 'D2' }];
    assert.match(sql, /JSON_TABLE/);
    return [{ expenseId: 'E', expenseType: '费用', amount: 100, sourceStoreId: 'S1', distributorId: 'D1', attributionType: 'STORE', attributionDetails: JSON.stringify([
      { target_type: 'store', target_id: 'S1', amount: 40 }, { target_type: 'store', target_id: 'S2', amount: 60 }
    ]) }];
  });
  const result = await summarizeAllocatedExpenses({ storeIds: ['S2'], startDate: '2026-10-01', endDate: '2026-10-31' });
  assert.equal(result.amount, 60);
  assert.equal(result.expenseCount, 1);
});

test('最终审批付款使用本单冻结账户，不使用当前供应商账户；经营费用不生成员工绩效扣减', async t => {
  fixtures(t);
  const expense = row({ expense_id: 'E', expense_no: 'EXP1', source_type: 'expense', status: 'pending_approval', invoice_type: '普票', invoice_tax_rate: '6.25', payment_method: 'CORPORATE',
    amount: 200, store_id: 'S1', distributor_id: 'D1', accounting_month: '2026-10', applicant_name: '申请员工', expense_party: '费用单位',
    recipient_snapshot_json: JSON.stringify({ ...recipient, supplierName: '已选供应商', supplierId: 'SUPPLIER', mode: 'OTHER' }), attachment_urls: JSON.stringify([file]),
    attribution_type: 'PRODUCT_SIDE', attribution_details_json: JSON.stringify([{ target_type: 'product_side', target_id: 'PRODUCT_SIDE', amount: 200 }]) });
  let settlement;
  const payable = row({ payable_id: 'PAYABLE', total_amount: 200, payee_name: '临时收款人', payee_type: 'counterparty', supplier_id: 'SUPPLIER' });
  t.mock.method(M.Expense, 'findByPk', async () => expense);
  t.mock.method(M.Payable, 'findOne', async () => payable);
  t.mock.method(M.Payable, 'findByPk', async () => payable);
  t.mock.method(M.Settlement, 'findOne', async () => null);
  t.mock.method(M.Settlement, 'create', async values => { settlement = values; return values; });
  t.mock.method(M.SettlementItem, 'create', async () => ({}));
  t.mock.method(M.SettlementItem, 'findAll', async () => []);
  t.mock.method(M.SupplierPaymentAccount, 'findAll', async () => { throw Error('Must not reload current supplier bank'); });
  t.mock.method(M.ExpensePerformanceAllocation, 'create', async () => { throw Error('Must not deduct employee performance'); });
  await Service.applyExpenseApproval({ business_id: 'E' }, tx, { staffId: 9, name: '最终审核人' }, 'approved');
  assert.equal(settlement.invoice_tax_rate, '6.25');
  assert.equal(settlement.total_amount, 200);
  assert.equal(settlement.distributor_id, 'D1');
  assert.equal(settlement.payee_name, '临时收款人');
  assert.equal(JSON.parse(settlement.supplier_account_snapshot).accountNumber, '001234567890');
  assert.equal(payable.payee_name, '临时收款人');
  const manualText = '手工账户名称\n开户银行\n00199887766';
  expense.status = 'pending_approval';
  expense.recipient_snapshot_json = JSON.stringify(A.recipient({ paymentText: manualText }, 'CORPORATE', '员工'));
  await Service.applyExpenseApproval({ business_id: 'E' }, tx, { staffId: 9, name: '最终审核人' }, 'approved');
  assert.equal(JSON.parse(settlement.supplier_account_snapshot).accountNumber, manualText);
  assert.equal(settlement.payee_name, '费用单位');
});

test('本人报销查询同时覆盖公司及员工，不混入采购和其他人员', async t => {
  const request = ctx();
  request.query = { scope: 'my', myPayments: '1' };
  t.mock.method(M.Store, 'findAll', async () => [{store_id:'S1'}]);
  let where;
  t.mock.method(M.Expense, 'findAndCountAll', async args => { where=args.where; return { rows:[], count:0 }; });
  await C.getExpenseList(request);
  assert.equal(where.applicant_staff_id, 1);
  assert.equal(where.source_type, 'expense');
  assert.deepEqual(where.payment_method[require('sequelize').Op.in], ['PERSONAL_ADVANCE','CORPORATE','CORPORATE_OTHER']);
});

test('报销选项按名称查询合作伙伴，其他门店取同经销商和权限交集', () => {
  const stores = ['D1','D1','D2','D1'].map((distributor_id,i)=>({distributor_id,store_id:'S'+i}));
  const data = A.applicationOptions({name:'员工', staffId:3, accessibleStoreIds:['S0','S1','S2']},
    {storeId:'S0',supplierKeyword:' 办公 '}, stores, [{name:'办公用品'},{name:'物流'}]);
  assert.deepEqual(data.lineAllocationStores, [stores[1]]);
  assert.deepEqual(data.suppliers,[{name:'办公用品'}]);
  assert.equal(data.applicantName, '员工');
  assert.equal(data.applicantStaffId, '3');
});

test('申请明细拒绝跨经销商，员工收款名称取申请人', async t => {
  const f = fixtures(t);
  const request = ctx({storeId:'S1', paymentMethod:'PERSONAL_ADVANCE', expenseParty:'其他人',
    expenseDate:'2026-12-18', invoiceType:'无发票', attachmentUrls:[file], attributionType:'STORE',
    expenseItems:[{expenseTypeId:'TYPE', amount:100, attribution:{storeIds:['S2'],startMonth:'2026-12',endMonth:'2027-01'}}]});
  t.mock.method(Date,'now',()=>Date.parse('2026-12-18T00:00:00+08:00'));
  request.state.user.accessibleStoreIds=['S1','S2'];
  await assert.rejects(C.createExpense(request),/同经销商/);
  t.mock.method(M.sequelize, 'query', async (sql, options) => {
    assert.match(sql, /SELECT MONTH_KEY FROM T_FINANCIAL_PROFIT_PERIOD/);
    assert.deepEqual(options.replacements.months, ['2026-12','2027-01']);
    return [];
  });
  request.request.body.expenseItems[0].attribution.storeIds=['S1'];
  await C.createExpense(request);
  assert.equal(f.created[0].expense_party, '申请员工');
  assert.equal(JSON.parse(f.created[0].expense_items_json)[0].attribution.endMonth,'2027-01');
});

test('外部个人快照仅保存尾号，冻结付款账号保留前导零', async t => {
  const advance = require('../src/modules/finance/personalAdvance');
  const input = { mode: 'EXTERNAL_PERSON', payeeName: '实际垫付人', bankName: '测试银行', accountNumber: '001234567890' };
  const result = await advance.prepare(input, { applicant: '申请员工' });
  assert.equal(result.snapshot.accountNumber, '****7890');
  assert.equal(result.snapshot.payeeName, input.payeeName);
  assert.equal(result.number, input.accountNumber);
  await assert.rejects(advance.prepare({ ...input, accountNumber: '' }, {}), { status: 400 });
  t.mock.method(M.PersonalAdvanceAccount, 'findOne', async () => ({ account_number: result.number }));
  const create = t.mock.method(M.PersonalAdvanceAccount, 'create', async () => {});
  await advance.freeze('E', 'S', tx);
  assert.deepEqual(create.mock.calls[0].arguments[0], { document_type: 'settlement', document_id: 'S', account_number: '001234567890' });
  const snapshot = JSON.parse(advance.paymentSnapshot(result.snapshot));
  assert.equal(snapshot.accountNumber, '****7890');
  assert.equal((await advance.prepare({ mode: 'EMPLOYEE', accountNumber: result.number }, { applicant: '申请员工' })).number, undefined);
});

test('费用管理、我的报销均先按创建时间倒序再分页，导出顺序一致', async t => {
  t.mock.method(M.Store, 'findAll', async () => [{store_id:'S1'}]);
  const calls = [];
  t.mock.method(M.Expense, 'findAndCountAll', async args => { calls.push(args); return { rows: [], count: 0 }; });
  t.mock.method(M.Expense, 'findAll', async args => { calls.push(args); return []; });
  for (const query of [{scope:'my',myPayments:'1'}, {expenseOnly:'1'}]) {
    for (const exportMode of [false, true]) {
      const request = ctx();
      request.query = { ...query, page:2, pageSize:20 };
      request.state.exportMode = exportMode;
      await C.getExpenseList(request);
      const args = calls.at(-1);
      assert.deepEqual(args.order, [['create_time','DESC'],['expense_id','DESC']]);
      assert.equal(args.where.is_deleted, 0);
      assert.equal(args.offset, exportMode ? undefined : 20);
    }
  }
});
