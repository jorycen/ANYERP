import test from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import { zipSync } from 'fflate';
import { parseBook, unpack } from '../src/views/shopWorkbook.js';

test('read the operator workbook, keeping text PN, zero stock, sheet row numbers and blank fields', async () => {
  const b = XLSX.utils.book_new();
  for (const [key, rows] of Object.entries({
    主商品: [
      ['主商品编码', '商城名称', '二级分类'],
      ['XX', '小新', '轻薄本'],
    ],
    商品配置: [['主商品编码', 'PN', '配置名称', '库存', '售价'], [], ['XX', '00123', '16G', 0, '']],
  })) {
    XLSX.utils.book_append_sheet(b, XLSX.utils.aoa_to_sheet(rows), key);
  }
  const data = await parseBook(new File([XLSX.write(b, { type: 'buffer', bookType: 'xlsx' })], 'shop.xlsx'));
  assert.deepEqual(data.masters, [{ code: 'XX', title: '小新', child: '轻薄本', row: 2 }]);
  assert.deepEqual(data.variants, [{ code: 'XX', pn: '00123', label: '16G', stock: '0', row: 3 }]);
});
const zip = (paths) =>
  new File([zipSync(Object.fromEntries(paths.map((p) => [p, new Uint8Array([1, 2, 3])])))], 'images.zip');
test('map Chinese image paths from a wrapper folder; reject collisions and unsafe names', async () => {
  const files = await unpack(
    zip(['商品/XX/主图01.jpg', '商品/XX/详情01.png', '商品/XX/00123.webp', '__MACOSX/ignore']),
  );
  assert.deepEqual([...files.keys()], ['XX/主图01.jpg', 'XX/详情01.png', 'XX/00123.webp']);
  assert.equal(files.get('XX/00123.webp').type, 'image/webp');
  await assert.rejects(unpack(zip(['a/XX/PN.jpg', 'b/XX/PN.jpg'])), /重复/);
  await assert.rejects(unpack(zip(['../XX/PN.jpg'])), /目录无效/);
  await assert.rejects(unpack(zip(['XX/PN.svg'])), /不支持/);
  await assert.rejects(unpack(zip(['主图01.jpg'])), /文件夹/);
});
