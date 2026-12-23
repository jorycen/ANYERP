const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../src/models');
const { Op } = require('sequelize');
const jobs = require('../src/modules/inventory/educationImportTasks');
const rights = require('../src/modules/inventory/resourceRights');

const actor = { staffId: 7, name: 'staff', roles: ['finance'] };
const tx = { LOCK: { UPDATE: 'UPDATE' } };
const ctx = query => ({ state: { user: actor }, query,
  throw(status, message) { throw Object.assign(new Error(message), { status }); } });

test('教育政策同时按内部商品编号和有效 PN 查询，并返回两种编码', async t => {
  t.mock.method(M.ProductResourceCostConfig, 'findAll', async ({ where }) => {
    assert.equal(where.resource_type, 'EDU_SUBSIDY');
    return [{ product_id: 'p1', Product: { product_code: 'SP00453', name: '商品' }, cost_amount: 200 }];
  });
  t.mock.method(M.ProductPn, 'findAll', async ({ where }) => {
    assert.deepEqual(where.product_id[Op.in], ['p1']);
    assert.equal(where.status, 1);
    assert.equal(where.is_deleted, 0);
    return [{ product_id: 'p1', pn_code: 'ZAHX0005CN' }];
  });
  for (const pn of ['zAhX0005CN', 'SP00453']) {
    const input = ctx({ pn });
    await rights.listEducationPolicies(input);
    assert.equal(input.body.length, 1);
    assert.equal(input.body[0].productCode, 'SP00453');
    assert.equal(input.body[0].pn, 'ZAHX0005CN');
  }
  const unrelated = ctx({ pn: 'other' });
  await rights.listEducationPolicies(unrelated);
  assert.deepEqual(unrelated.body, []);
});

test('同一账号和上海业务日的同文件上传始终取得原任务', async t => {
  const file = Buffer.from('same file');
  const day = new Date('2026-12-22T16:00:00Z');
  assert.equal(jobs.receiptKey(file, '7', day), jobs.receiptKey(file, '7', new Date('2026-12-23T15:59:00Z')));
  assert.notEqual(jobs.receiptKey(file, '7', day), jobs.receiptKey(file, '8', day));
  assert.notEqual(jobs.receiptKey(file, '7', day), jobs.receiptKey(file, '7', new Date('2026-12-23T16:00:00Z')));
  const keys = [];
  t.mock.method(M.ProductImportTask, 'findOrCreate', async ({ where, defaults }) => {
    keys.push(where);
    return [{ ...defaults, ...where, task_id: 'existing', status: 'completed', processed_rows: 3 }, false];
  });
  for (let i = 0; i < 2; i++) {
    const input = { ...ctx({}), file: { originalname: 'education.xlsx', buffer: file } };
    await jobs.create(input);
    assert.equal(input.status, 202);
    assert.equal(input.body.data.taskId, 'existing');
    assert.equal(input.body.data.status, 'completed');
  }
  assert.deepEqual(keys[0], keys[1]);
});

test('同一文件的商品编号与 PN 合并为同一商品处理组', async t => {
  t.mock.method(M.Product, 'findAll', async () => [{ product_code: 'SP00453', product_id: 'p1' }]);
  t.mock.method(M.ProductPn, 'findAll', async ({ where }) => {
    assert.deepEqual(where.pn_code[Op.in], ['ZAHX0005CN', 'UNKNOWN']);
    return [{ pn_code: 'ZAHX0005CN', product_id: 'p1' }];
  });
  assert.deepEqual(await rights.resolveEducationImportGroups(['SP00453', 'ZAHX0005CN', 'UNKNOWN'], tx), [
    { key: 'product:p1', productId: 'p1', codes: ['SP00453', 'ZAHX0005CN'] },
    { key: 'code:UNKNOWN', productId: undefined, codes: ['UNKNOWN'] }
  ]);
});

test('重启恢复已提交的游标，单商品权益失败保留可续跑的行结果', async t => {
  const success = { productCode: 'A', sheet: 'Sheet1', row: 2, policyStatus: 'saved', snStatus: 'checked', inStock: 0 };
  const b = { productCode: 'B', sourceSheet: 'Sheet1', sourceRow: 3 };
  const c = { productCode: 'C', sourceSheet: 'Sheet1', sourceRow: 4 };
  const task = { task_id: 'T', import_type: jobs.TYPE, status: 'edu_processing', create_user: '7',
    create_time: new Date(), total_rows: 3, processed_rows: 1, file_data: Buffer.from('xlsx'),
    error_json: JSON.stringify({ initialized: true, errors: [], groups: { 'code:A': [success] },
      plan: ['A', 'B', 'C'].map(code => ({ key: 'code:' + code, codes: [code] })) }),
    async update(patch, options) { assert.equal(options.transaction, tx); Object.assign(this, patch); } };
  t.mock.method(M.sequelize, 'transaction', async callback => callback(tx));
  t.mock.method(M.ProductImportTask, 'findOne', async () => task);
  t.mock.method(M.ResourceCategory, 'findOne', async () => ({ status: 1 }));
  t.mock.method(rights, 'readEducationImport', () => ({ errors: [], groups: new Map([['A', [{}]], ['B', [b]], ['C', [c]]]) }));
  t.mock.method(rights, 'cleanupExpiredEducationPolicies', async () => { throw Error('must not repeat cleanup'); });
  const saved = [];
  t.mock.method(rights, 'applyEducationPolicyRows', async ([row], _user, _submitted, _now, transaction) => {
    assert.equal(transaction, tx);
    saved.push(row.productCode);
    if (row === b) throw Object.assign(new Error('test SN error'), { educationStage: 'sn' });
    return [rights.educationRow(row, 'saved', 'checked')];
  });
  await jobs.processTask('T');
  assert.deepEqual(saved, ['B', 'C']);
  assert.equal(task.status, 'partial_failed');
  const query = { ...ctx({}), params: { taskId: 'T' } };
  await jobs.get(query);
  assert.equal(query.body.data.canResume, true);
  assert.equal(query.body.data.processedRows, 3);
  assert.deepEqual(query.body.data.rows.map(row => [row.productCode, row.policyStatus, row.snStatus]), [
    ['A', 'saved', 'checked'], ['B', 'failed', 'failed'], ['C', 'saved', 'checked']
  ]);
  let scheduledWork;
  t.mock.method(globalThis, 'setImmediate', callback => { scheduledWork = callback; });
  await jobs.resume(query);
  assert.equal(query.body.data.status, 'queued');
  assert.equal(query.body.data.processedRows, 2);
  rights.applyEducationPolicyRows.mock.mockImplementation(async ([row]) => {
    saved.push(row.productCode);
    return [rights.educationRow(row, 'saved', 'checked')];
  });
  await scheduledWork();
  assert.deepEqual(saved, ['B', 'C', 'B']);
  assert.equal(task.status, 'completed');
  assert.equal(task.processed_rows, 3);
});

test('教育任务查询约束到提交账号和教育导入类型', async t => {
  t.mock.method(M.ProductImportTask, 'findOne', async ({ where }) => {
    assert.deepEqual(where, { task_id: 'private', import_type: 'education_policy', create_user: '7' });
    return null;
  });
  await assert.rejects(jobs.get({ ...ctx({}), params: { taskId: 'private' } }), { status: 404 });
});

test('无在库 SN 仍保存政策，已售同值与锁定权益分别计数', async t => {
  const row = { productCode: 'ZAHX0005CN', sourceSheet: 'Sheet1', sourceRow: 302,
    promotionStart: new Date('2026-05-18T16:00:00Z'), promotionEnd: new Date('2026-12-31T15:59:59.999Z'),
    studentDiscount: 200, resourceRecalculationAmount: 200 };
  t.mock.method(M.Product, 'findOne', async () => null);
  t.mock.method(M.ProductPn, 'findOne', async () => ({ product_id: 'p1' }));
  t.mock.method(M.Product, 'findByPk', async () => ({ product_id: 'p1' }));
  const config = { config_id: 'C', async update(values) { assert.equal(values.calculation_value, 200); } };
  t.mock.method(M.ProductResourceCostConfig, 'findAll', async () => [config]);
  t.mock.method(M.ProductSn, 'findAll', async ({ where }) => {
    assert.deepEqual(where.status[Op.in], ['in_stock', 'sold']);
    return [{ sn_id: '1', status: 'sold' }, { sn_id: '2', status: 'sold' }];
  });
  t.mock.method(M.InventoryResourceRight, 'findAll', async () => [
    { sn_id: '1', current_status: 'AVAILABLE', amount: 200, rule_config_id: 'C', source: 'EDUCATION_POLICY_IMPORT',
      effective_start: row.promotionStart, effective_end: new Date('2026-12-31T15:59:59Z') },
    { sn_id: '2', current_status: 'LOCKED', amount: 200 }
  ]);
  const audit = t.mock.method(M.ResourceRightChangeOrder, 'bulkCreate', async () => {});
  const when = new Date('2026-12-23T07:55:00Z');
  const [result] = await rights.applyEducationPolicyRows([row], actor, when, when, tx);
  assert.equal(result.policyStatus, 'saved');
  assert.equal(result.inStock, 0);
  assert.equal(result.updatedSold, 0);
  assert.equal(result.unchanged, 1);
  assert.equal(result.protected, 1);
  assert.equal(audit.mock.callCount(), 0);
});
