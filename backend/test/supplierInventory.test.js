const test = require('node:test');
const assert = require('node:assert/strict');
const XLSX = require('xlsx');
const { normalizePn, parseSupplierWorkbook } = require('../src/modules/inventory/supplierInventory');

function workbookBuffer(sheets) {
  const workbook = XLSX.utils.book_new();
  Object.entries(sheets).forEach(([name, rows]) => XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), name));
  return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
}

test('汇一只移除确认的 -XN 后缀', () => {
  assert.equal(normalizePn(' 83DA0000CD-XN ', 'tianjin'), '83DA0000CD');
  assert.equal(normalizePn('ABC-TEST', 'tianjin'), 'ABC-TEST');
});

test('佳华跨报价表汇总，保留文字库存', () => {
  const buffer = workbookBuffer({
    NB报价单: [
      ['系列', '商品编码', '产品明细', '含税单价', 'SEC', '自有1库', '成都K'],
      ['', 'PN000001', '产品A', 100, 2, 3, '少量']
    ],
    DT报价单: [
      ['系列', 'MTM', '产品明细', '含税单价', 'SEC', '自有1库', '成都K'],
      ['', 'PN000001', '产品A', 100, 1, 0, '']
    ]
  });
  const parsed = parseSupplierWorkbook(buffer, 'changhong');
  assert.equal(parsed.records.length, 1);
  assert.equal(parsed.records[0].quantity, 6);
  assert.equal(parsed.records[0].text, '少量');
  assert.equal(parsed.records[0].price, 100);
  assert.equal(parsed.records[0].priceType, '含税单价');
});

test('汇一识别双行表头并汇总四个库存列', () => {
  const buffer = workbookBuffer({ 产品: [
    ['系统编码', '配置', '代理价', '库存合计', '', '', ''],
    ['', '', '', '成都SEC', '成都诚义', '重庆诚义', '重庆SEC'],
    ['83DA0000CD-XN', '产品A', 3999, 2, 3, 4, 5]
  ] });
  const parsed = parseSupplierWorkbook(buffer, 'tianjin');
  assert.equal(parsed.records[0].pn, '83DA0000CD');
  assert.equal(parsed.records[0].quantity, 14);
  assert.equal(parsed.records[0].price, 3999);
  assert.equal(parsed.records[0].priceType, '代理价');
});

test('汇一优先读取促销价并保留代理价', () => {
  const { records } = parseSupplierWorkbook(workbookBuffer({ 产品: [
    ['系统编码', '配置', '代理价', '促销价', '库存', '', '', ''],
    ['', '', '', '', '成都SEC', '成都诚义', '重庆诚义', '重庆SEC'],
    ['83DA0000CD', '产品A', 3999, 3799, 2, 3, 4, 5]
  ] }), 'tianjin');
  assert.equal(records[0].price, 3799);
  assert.equal(records[0].agent, 3999);
  assert.equal(records[0].priceType, '促销价');
});

test('佳华库存只匹配仓库列，价格和提货说明的 SEC 字样不计数量', () => {
  const { records } = parseSupplierWorkbook(workbookBuffer({ NB报价单: [
    ['MTM', '产品明细', '含税单价\n标黄部分仅限SEC提货', 'SEC提货政策', 'SEC', '自有1库', '成都K\n非原封'],
    ['PN000001', '产品A', 4999, 300, 2, 3, 4]
  ] }), 'changhong');
  assert.equal(records[0].quantity, 9);
  assert.equal(records[0].price, 4999);
});
