const XLSX = require('xlsx')
const { sequelize } = require('../../models')
const { check, create, options } = require('./service')

const headers = {
  kind: '管理类别', category: '资产分类', name: '资产名称', store: '归属门店', site: '存放门店',
  place: '具体位置', keeper: '保管人', bought: '购入日期', cost: '原值（元）', status: '状态',
  model: '品牌型号', sn: 'SN', supplier: '供应商', remark: '备注'
}
function sheet(rows) {
  const ws = XLSX.utils.aoa_to_sheet(rows)
  ws['!cols'] = rows[0].map(() => ({ wch: 22 }))
  return ws
}
async function workbook(s, rows) {
  const book = XLSX.utils.book_new()
  const cols = rows ? { code: '资产编号', ...headers, deleted: '已删除' } : headers
  const values = (rows || []).map(row => Object.keys(cols).map(key => {
    if (key === 'cost') return Number(row.cost)
    if (key === 'deleted') return row.deleted ? '是' : '否'
    return row[key] ?? ''
  }))
  XLSX.utils.book_append_sheet(book, sheet([Object.values(cols), ...values]), rows ? '资产台账' : '批量建档')
  if (!rows) {
    const opts = await options(s)
    XLSX.utils.book_append_sheet(book, sheet([['门店名称', '门店编号'], ...opts.stores.map(x => [x.name, x.id])]), '授权门店')
    XLSX.utils.book_append_sheet(book, sheet([['归属门店', '保管人', '员工编号'],
      ...opts.staff.map(x => [s.byId.get(x.storeId)?.name, x.name, x.id])]), '保管人')
    XLSX.utils.book_append_sheet(book, sheet([['管理类别', '资产分类（可自填）', '状态'],
      ...opts.categories.map((x, i) => [opts.kinds[i], x, i < 3 ? opts.statuses[i] : ''])]), '分类与状态')
  }
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' })
}

function parse(buffer) {
  let book
  try { book = XLSX.read(buffer, { type: 'buffer', sheetRows: 502, dateNF: 'yyyy-mm-dd' }) }
  catch { check(false, '无法读取工作簿') }
  const ws = book.Sheets[book.SheetNames[0]]
  check(ws?.['!ref'], '工作表为空')
  const range = XLSX.utils.decode_range(ws['!fullref'] || ws['!ref'])
  check(range.e.r <= 500 && range.e.c < 30, '每次最多导入500件，请使用模板')
  const [titles, ...rows] = XLSX.utils.sheet_to_json(ws, { header: 1, raw: false, defval: '', dateNF: 'yyyy-mm-dd' })
  check(titles.length === Object.keys(headers).length && Object.values(headers).every((x, i) => x === titles[i]), '表头不匹配，请使用批量建档模板')
  const result = []
  rows.forEach((cells, i) => {
    if (cells.every(x => !String(x).trim())) return
    const row = Object.fromEntries(Object.keys(headers).map((k, j) => [k, String(cells[j] ?? '').trim()]))
    const cell = key => ws[XLSX.utils.encode_cell({ r: range.s.r + i + 1, c: range.s.c + Object.keys(headers).indexOf(key) })]
    const price = cell('cost')
    // Read the underlying amount, never a rounded Excel display string.
    if (price?.t === 'n') row.cost = String(price.v)
    const date = cell('bought')
    if (date?.t === 'n') {
      row.bought = XLSX.SSF.format('yyyy-mm-dd', date.v, { date1904: !!book.Workbook?.WBProps?.date1904 })
    }
    result.push({ row, line: i + 2 })
  })
  check(result.length, '没有可导入的资产')
  return result
}

function resolve(rows, value, label) {
  const found = rows.filter(x => x.id === value || x.name === value)
  check(found.length === 1, label + '不存在或重名，请核对编号')
  return found[0].id
}
async function importFile(s, buffer) {
  const data = parse(buffer)
  const opts = await options(s)
  return sequelize.transaction(async transaction => {
    for (const { row, line } of data) {
      try {
        row.storeId = resolve(opts.stores, row.store, '归属门店')
        row.siteId = row.site ? resolve(opts.stores, row.site, '存放门店') : row.storeId
        if (row.keeper) row.keeperId = resolve(opts.staff.filter(x => x.storeId === row.storeId), row.keeper, '保管人')
        await create(s, row, transaction, '导入')
      } catch (err) {
        if (err.expose) err.message = '第' + line + '行，' + err.message
        throw err
      }
    }
    return { count: data.length }
  })
}
module.exports = { workbook, parse, importFile }
