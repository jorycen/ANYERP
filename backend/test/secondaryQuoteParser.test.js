const test = require('node:test');
const assert = require('node:assert/strict');
const { parseQuoteText, PLAIN_UNTAXED } = require('../src/modules/inventory/secondaryQuoteParser');

test('解析正文、价格标签和报价条件，保留原文', () => {
  const text = '小新-14 U5-135H/16G/512G/14寸/灰色 4840/5100H 分销一手\\\n' +
    '🚩来酷GT16 Cor5-205H 16G 512 3050 5030未 5350含、原封一手\n' +
    'R9000P R9-8945H 32G+1T RTX5070-8G=16600含/15450未/黑/04CD/原';
  const rows = parseQuoteText(text, PLAIN_UNTAXED);
  assert.deepEqual(rows.map(row => [row.untaxed, row.taxed, row.remarks, row.issue]), [
    ['4840', '5100', '分销一手', null], ['5030', '5350', '原封一手', null], ['15450', '16600', '黑/04CD/原', null]
  ]);
  assert.match(rows[0].configuration, /135H/);
  assert.match(rows[1].raw, /🚩/u);
});

test('只对启用固定口径的二批商识别裸价与 H', () => {
  const text = '小新-14 U5-135H/16G/512G 4420';
  assert.equal(parseQuoteText(text)[0].issue, '价格或票税待确认');
  assert.equal(parseQuoteText(text, PLAIN_UNTAXED)[0].untaxed, '4420');
});
