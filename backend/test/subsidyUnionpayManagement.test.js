const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const read = relativePath => fs.readFileSync(path.join(root, relativePath), 'utf8');

test('国补应收支持云闪付订单号展示查询和导出', () => {
  const controller = read('backend/src/modules/finance/controller.js');
  const view = read('frontend/web/src/views/Finance.vue');
  const model = read('backend/src/models/index.js');
  const migration = read('backend/src/utils/dbMigration.js');
  assert.match(controller, /unionpayOrderNo/);
  assert.match(controller, /unionpay_order_no/);
  assert.match(controller, /云闪付订单号: row\.unionpay_order_no/);
  assert.match(view, /prop="unionpay_order_no" label="云闪付订单号"/);
  assert.match(view, /params\.unionpayOrderNo = subsidyQuery\.unionpayOrderNo\.trim\(\)/);
  assert.match(model, /unionpay_order_no: \{ type: DataTypes\.STRING\(128\)/);
  assert.match(migration, /idx_daily_unionpay_order_no/);
});

test('国补应收支持手工登记，批量下账按SN匹配，缺少应收时整批阻止', async t => {
  const controller = read('backend/src/modules/finance/controller.js');
  const routes = read('backend/src/modules/finance/routes.js');
  const view = read('frontend/web/src/views/Finance.vue');
  assert.match(controller, /async function createManualNationalSubsidyReceivable/);
  assert.match(controller, /source_type: 'manual'/);
  assert.match(controller, /normalizeUnionpayOrderNos/);
  const M = require('../src/models');
  const { Op } = require('sequelize');
  const finance = require('../src/modules/finance/controller');
  t.mock.method(M.sequelize,'transaction',async()=>assert.fail('未全部匹配不得下账'));
  t.mock.method(M.sequelize,'query',async()=>assert.fail('禁止连接真实数据'));
  t.mock.method(M.OrderItem,'findAll',async ({where})=>{
    assert.deepEqual(where.sn_code[Op.in],['SN1','SN2']);
    return [{order_id:'O1',sn_code:'SN1'},{order_id:'O2',sn_code:'SN2'}];
  });
  t.mock.method(M.DailyStatementDetail,'findAll',async ({where})=>{
    assert.deepEqual(where[Op.and][1].order_id[Op.in],['O1','O2']);
    return [{order_id:'O1',detail_id:'D1'}];
  });
  const ctx={request:{body:{snCodes:['SN1',' SN2 ','SN1']}},
    throw(status,message){throw Object.assign(new Error(message),{status});}};
  await assert.rejects(finance.settleNationalSubsidyReceivables(ctx),
    {status:400,message:'以下SN未找到国补应收记录：SN2'});
  assert.equal(ctx.request.body.detailIds,undefined);
  assert.match(routes, /national-subsidy-receivables\/manual/);
  assert.match(view, /手工登记国补数据/);
  assert.match(view, /按SN批量下账/);
  assert.match(view, /settleNationalSubsidyReceivables\(\{ snCodes \}\)/);
});
