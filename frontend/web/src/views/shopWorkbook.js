import * as XLSX from 'xlsx';
import { unzipSync } from 'fflate';

const master = {
  code: '主商品编码',
  group: '分组号',
  title: '商城名称',
  category: '一级分类',
  child: '二级分类',
  tags: '商品标签',
  rank: '排序',
  featured: '首页推荐',
  ask: '仅咨询',
  intro: '核心卖点',
  description: '详情说明',
};
const variant = {
  code: '主商品编码',
  group: '分组号',
  pn: 'PN',
  label: '配置名称',
  price: '售价',
  original: '划线价',
  stock: '库存',
  note: '配置说明',
};
const sheets = ['主商品', '商品配置', '填写说明'];
export function download(name, tables) {
  const book = XLSX.utils.book_new();
  for (const [title, rows] of Object.entries(tables)) {
    const sheet = XLSX.utils.aoa_to_sheet(rows);
    if (name === '商城商品导入模板' && sheets.slice(0, 2).includes(title)) {
      // 给空模板的编码列预设文本格式，避免 Excel 自动去掉前导零。
      const last = title === sheets[0] ? 501 : 3001;
      for (const col of title === sheets[0] ? ['A', 'B'] : ['A', 'B', 'C']) {
        for (let i = 2; i <= last; i++) sheet[col + i] = { t: 's', v: '', z: '@' };
      }
      sheet['!ref'] = sheet['!ref'].replace(/1$/, String(last));
    }
    sheet['!cols'] = rows[0].map((_, i) => ({
      wch: Math.min(90, Math.max(16, ...rows.slice(0, 100).map((r) => String(r[i] ?? '').length * 2 + 3))),
    }));
    XLSX.utils.book_append_sheet(book, sheet, title);
  }
  XLSX.writeFile(book, name + '.xlsx', { compression: true });
}
export function workbook(cfg, items) {
  const main = [Object.values(master)],
    specs = [Object.values(variant)];
  for (const item of items || []) {
    const row = {
      ...item,
      tags: item.tags.join(','),
      featured: item.featured ? '是' : '否',
      ask: item.ask ? '是' : '否',
    };
    main.push(Object.keys(master).map((k) => row[k] ?? ''));
    for (const sku of item.skus)
      specs.push(Object.keys(variant).map((k) => (k === 'code' ? item.code : (sku[k] ?? ''))));
  }
  const tips = [
    ['项目', '填写方法'],
    ['新增', '一行主商品对应多行配置。新商品默认下架，检查后再上架。'],
    [
      '主商品编码',
      '字母、数字、短横线、下划线。留空自动生成。留空时两张表和图片文件夹使用相同分组号，例如 G01。',
    ],
    ['PN', '按文本填写有效 ERP 厂商编码，保留前导零。每个 ERP 商品只关联一个配置。'],
    ['售价与库存', '价格单位元，库存为商城总库存，非增量。仅咨询商品可不填售价。开关填是或否。'],
    [
      '更新',
      '价格或库存可只填商品配置表的 PN 和目标值。空白不覆盖，划线价填 0 可取消。更新资料可填写主商品和配置说明。',
    ],
    [
      '图片包',
      '文件夹用主商品编码命名。主图01.jpg 到 主图09.jpg，详情01.jpg 到 详情20.jpg。配置图用 PN.jpg。支持 JPG、PNG、WebP。',
    ],
    ['配置示例', '主商品编码 XX001，PN 为 ERP 中该配置实际 PN，配置名称 16G/1T，售价 5599，库存 5。'],
    ['已有标签', (cfg.tags || []).join('，')],
    ['一级分类', '二级分类（多个用逗号分隔，导入时选其一）'],
    ...(cfg.tree || []).map((c) => [c.name, c.children.map((x) => x.name).join('，')]),
  ];
  download(items ? '商城商品导出' : '商城商品导入模板', {
    [sheets[0]]: main,
    [sheets[1]]: specs,
    [sheets[2]]: tips,
  });
}
export async function parseBook(file) {
  if (!file) return { masters: [], variants: [] };
  if (file.size > 10 * 1024 * 1024) throw Error('Excel 文件请控制在10MB以内');
  const book = XLSX.read(await file.arrayBuffer(), { type: 'array', sheetRows: 3002 });
  function read(title, fields) {
    const sheet = book.Sheets[title];
    if (!sheet) return [];
    if (sheet['!fullref']) throw Error('单表超过3000行，请拆分文件');
    const [headers = [], ...rows] = XLSX.utils.sheet_to_json(sheet, {
      header: 1,
      raw: false,
      defval: '',
      blankrows: true,
    });
    if (!headers.length) return [];
    const names = headers.map((x) => String(x).trim());
    if (!names.includes(title === '主商品' ? '主商品编码' : 'PN'))
      throw Error('请按模板填写「' + title + '」表头');
    return rows
      .map((values, i) => {
        const data = {};
        for (const [key, name] of Object.entries(fields)) {
          const v = String(values[names.indexOf(name)] ?? '').trim();
          if (v) data[key] = v;
        }
        return Object.keys(data).length ? { ...data, row: i + 2 } : null;
      })
      .filter(Boolean);
  }
  const masters = read(sheets[0], master),
    variants = read(sheets[1], variant);
  if (!masters.length && !variants.length) throw Error('未读到主商品或商品配置，请使用下载的模板');
  return { masters, variants };
}

export async function unpack(file) {
  if (!file) return new Map();
  if (file.size > 150 * 1024 * 1024) throw Error('ZIP 超过150MB，请分包上传');
  let total = 0,
    count = 0;
  const seen = new Set();
  const images = unzipSync(new Uint8Array(await file.arrayBuffer()), {
    filter(entry) {
      const name = entry.name;
      if (
        name.endsWith('/') ||
        name.startsWith('__MACOSX/') ||
        /(^|\/)\./.test(name.split('/').pop()) ||
        /Thumbs\.db$/i.test(name)
      )
        return false;
      if (!/\.(jpg|jpeg|png|webp)$/i.test(name)) throw Error('不支持的文件：' + name);
      if (
        name.includes('\\') ||
        name.split('/').some((p) => !p || p === '.' || p === '..') ||
        name.includes(':')
      )
        throw Error('目录无效：' + name);
      if (seen.has(name)) throw Error('重复文件：' + name);
      seen.add(name);
      total += entry.originalSize;
      if (++count > 3000 || total > 240 * 1024 * 1024 || entry.originalSize > 20 * 1024 * 1024)
        throw Error('图片包过大，请拆分。单图最多20MB，解压合计最多240MB');
      return true;
    },
  });
  const files = new Map();
  for (const [key, bytes] of Object.entries(images)) {
    if (!bytes.length || bytes.length > 20 * 1024 * 1024) throw Error('图片为空或尺寸超限：' + key);
    // Windows 压缩工具可能未设置 UTF-8 标记，fflate 会按单字节解码。
    let decoded = key;
    if (/^[\x00-\xff]+$/.test(key) && /[^\x00-\x7f]/.test(key)) {
      const raw = Uint8Array.from(key, (c) => c.charCodeAt(0));
      try {
        decoded = new TextDecoder('utf-8', { fatal: true }).decode(raw);
      } catch {
        decoded = new TextDecoder('gb18030', { fatal: true }).decode(raw);
      }
    }
    const parts = decoded.split('/');
    if (parts.length < 2) throw Error('图片需放入主商品编码文件夹：' + key);
    const path = parts.slice(-2).join('/');
    if (files.has(path)) throw Error('重复图片：' + path);
    const name = parts.pop(),
      ext = name.split('.').pop().toLowerCase().replace('jpg', 'jpeg');
    files.set(path, new File([bytes], name, { type: 'image/' + ext }));
  }
  if (!files.size) throw Error('ZIP 中没有商品图片');
  return files;
}
export async function compress(file) {
  const bitmap = await createImageBitmap(file);
  try {
    if (!bitmap.width || !bitmap.height) throw Error('图片无效');
    const scale = Math.min(1, 2400 / bitmap.width, 10000 / bitmap.height);
    if (scale === 1 && file.size < 2 * 1024 * 1024) return file;
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((r) => canvas.toBlob(r, 'image/webp', 0.9));
    if (!blob || blob.size > 10 * 1024 * 1024) throw Error('图片压缩失败或超过10MB');
    return new File([blob], file.name.replace(/\.[^.]+$/, blob.type === 'image/webp' ? '.webp' : '.png'), {
      type: blob.type,
    });
  } finally {
    bitmap.close();
  }
}
