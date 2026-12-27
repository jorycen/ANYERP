'use strict';

// 新采购按凭证确定口径。已存单据按原始记录复验，价格始终为最终应付单价。
const options = {
  version: 1,
  quoteTaxModes: [
    { value: 'TAX_INCLUDED', label: '含税报价' },
    { value: 'UNTAXED', label: '未税报价' }
  ],
  invoiceTypes: [
    { value: '专票13%', label: '专票13%', quoteTaxMode: 'TAX_INCLUDED', agreedTaxRate: 13 },
    { value: '收据', label: '收据', quoteTaxMode: 'UNTAXED', agreedTaxRate: null }
  ]
};
const blank = value => value == null || (typeof value === 'string' && !value.trim());
function fail(message) {
  throw Object.assign(new Error(message), { status: 400, expose: true, code: 'PURCHASE_BASIS_INVALID' });
}
function priceOf(value, label, draft = false) {
  if (blank(value)) {
    if (draft) return null;
    fail(label + '缺少最终应付单价，请填写实际金额。真实零元请明确填 0');
  }
  if (!['number', 'string'].includes(typeof value) || !/^\d{1,10}(?:\.\d{1,2})?$/.test(String(value).trim())) {
    fail(label + '最终应付单价须为非负金额，最多两位小数');
  }
  return Number(value);
}
function normalizeHeader(source, draft = false) {
  const type = source.invoiceType ?? source.invoice_type;
  const invoice = options.invoiceTypes.find(x => x.value === type);
  if (!invoice && !(draft && blank(type))) fail('请选择采购凭证（约定凭证为专票13%或收据）');
  // 老客户端仍可能发送独立口径、税率，禁止把冲突组合写入新单。
  for (const mode of [source.quoteTaxMode, source.quote_tax_mode]) {
    if (!blank(mode) && mode !== invoice?.quoteTaxMode) fail('报价与采购凭证不一致，请更新客户端并重新选择采购凭证');
  }
  for (const rate of [source.agreedTaxRate, source.agreed_tax_rate]) {
    if (!blank(rate) && (invoice?.agreedTaxRate == null || !['string','number'].includes(typeof rate)
        || !/^13(?:\.0+)?$/.test(String(rate).trim()))) fail('税率与采购凭证不一致，请重新选择采购凭证');
  }
  return { quote_tax_mode: invoice?.quoteTaxMode ?? null, invoice_type: invoice?.value ?? '',
    agreed_tax_rate: invoice?.agreedTaxRate ?? null, purchase_basis_version: options.version };
}

function storedHeader(source) {
  const {quote_tax_mode:mode,invoice_type:type,agreed_tax_rate:rate} = source;
  const invoice = options.invoiceTypes.find(x => x.value === type);
  if (!invoice || !options.quoteTaxModes.some(x => x.value === mode)) fail('原采购凭证或报价记录缺失，请核实原单');
  if (invoice?.agreedTaxRate != null) {
    if ((!['string', 'number'].includes(typeof rate)
      || !/^13(?:\.0{1,2})?$/.test(String(rate).trim()))) fail('请确认整单约定专票税率为 13%，不要自行补填其他税率');
  } else if (!blank(rate)) fail('收据或未选凭证不能填写专票税率，空白与 0% 不同');
  return { quote_tax_mode: blank(mode) ? null : mode, invoice_type: type || '',
    agreed_tax_rate: blank(rate) ? null : Number(rate), purchase_basis_version: options.version };
}

function zeroProof(value, label = '') {
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { fail(label + '零价依据格式无效'); }
  }
  if (!value || Array.isArray(value) || typeof value !== 'object') fail(label + '零元必须逐行填写原因、原始凭据、权属及后续对价');
  if (value.ownership !== 'OWNED' || value.hasFuturePayment !== false || value.hasAllocation !== false) {
    fail(label + '仅自有可处置、无后续应付、无组合对价或费用分摊的商品可按零元采购。请先核实权属和应分摊成本');
  }
  function evidenceText(key, name) {
    const text = typeof value[key] === 'string' ? value[key].trim() : '';
    if (!text || text.length > 512 || /^(无|不详|未知|待补|待定|待确认|0+|[-—.]+)$/.test(text)) fail(label + '请填写可核对的零元' + name + '（最多512字）');
    return text;
  }
  return { reason: evidenceText('reason', '原因'), evidence: evidenceText('evidence', '原始凭据或单号'),
    ownership: 'OWNED', hasFuturePayment: false, hasAllocation: false };
}
// 仅新申请的明确输入生成标记。读取旧行时不能从数据库默认零推断。
function approvedProof(value, label = '', special = false) {
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { fail(label + '零价依据格式无效'); }
  }
  if (!special && value?.source === 'EXPLICIT_PURCHASE_ZERO' && Object.keys(value).length === 1) return value;
  return zeroProof(value, label);
}
function needsZeroReview(item) {
  if (blank(item.unit_price) || Number(item.unit_price) !== 0) return false;
  const proof = approvedProof(item.zero_cost_proof, '采购行 ' + item.item_id + ' ', !!item.source_sn_id);
  return proof.source !== 'EXPLICIT_PURCHASE_ZERO';
}
function lineFacts(item, i, draft, stored = false) {
  const label = '采购第' + (i + 1) + '行';
  if (!item || typeof item !== 'object' || Array.isArray(item)) fail(label + '商品明细无效');
  const rawPrice = Object.hasOwn(item, 'price') ? item.price : item.unit_price;
  const price = priceOf(rawPrice, label, draft);
  const quantity = Number(item.quantity);
  if (!['string','number'].includes(typeof item.quantity) || !Number.isSafeInteger(quantity) || quantity <= 0 || quantity > 2147483647) {
    fail(label + '数量须为正整数');
  }
  const proof = item.zeroCostProof ?? item.zero_cost_proof;
  if (price !== 0 && proof != null) fail(label + '金额已变化，请清除旧的零元依据并重新确认');
  const cents = price === null ? null : Math.round(price * 100) * quantity;
  if (cents > 999999999999) fail(label + '金额超出可保存范围');
  let zeroCostProof = null;
  if (price === 0) {
    const special = !!(item.sourceSnId || item.source_sn_id);
    if (stored) zeroCostProof = approvedProof(proof, label, special);
    else if (proof != null) zeroCostProof = zeroProof(proof, label);
    else if (special && !draft) fail(label + '特殊仓转采购须核实零元依据');
    else if (!special) zeroCostProof = { source: 'EXPLICIT_PURCHASE_ZERO' };
  }
  return { price, quantity, cents, zeroCostProof };
}

function checkLineScope(item, header, supplierId, distributorId, index) {
  const expected = { supplierId, distributorId, invoiceType: header.invoice_type, quoteTaxMode: header.quote_tax_mode, agreedTaxRate: header.agreed_tax_rate };
  for (const [key, value] of Object.entries(expected)) {
    for (const field of [key, key.replace(/[A-Z]/g, c => '_' + c.toLowerCase())]) {
      if (!Object.hasOwn(item, field)) continue;
      const actual = item[field];
      if (blank(actual) && blank(value)) continue;
      if (!blank(actual) && !blank(value) && (key === 'agreedTaxRate'
        ? ['number', 'string'].includes(typeof actual) && Number(actual) === Number(value)
        : String(actual) === String(value))) continue;
      fail('采购第' + (index + 1) + '行与表头主体、供应商、报价或约定凭证不一致，请拆单并逐单核对数量和金额');
    }
  }
}
function prepare(source, items, distributorId, draft = false) {
  if (!Array.isArray(items) || !items.length) fail('请添加采购明细');
  if (!draft && (!source.supplierId || !distributorId)) fail('请先确认采购供应商和经销商归属');
  if (source.distributorId && String(source.distributorId) !== String(distributorId)) fail('采购主体与门店不一致，请拆单');
  const header = normalizeHeader(source, draft);
  const rows = items.map((item, i) => {
    const facts = lineFacts(item, i, draft);
    checkLineScope(item, header, source.supplierId, distributorId, i);
    return facts;
  });
  const total = rows.reduce((sum, row) => sum + (row.cents ?? 0), 0);
  if (total > 999999999999) fail('采购总额超出可保存范围，请拆单');
  return { header, rows, total: total / 100, incomplete: rows.some(row => row.cents == null) };
}
function verifyApprovedLine(request, item, i) {
  const facts = lineFacts(item, i, false, true);
  if (String(item.request_id) !== String(request.request_id)) fail('采购明细与采购申请不符，请核查来源');
  if (blank(item.subtotal) || Math.round(Number(item.subtotal) * 100) !== facts.cents) {
    fail('采购第' + (i + 1) + '行小计与应付单价、数量不符，请重新提交');
  }
  return facts;
}
// 必须读取已锁定的单头及完整明细，不得以调用方的预览值代替。
function validateStored(request, items) {
  if (!request.supplier_id || !request.distributor_id) fail('采购单缺少供应商或经销商，请核实后重提');
  if (Number(request.purchase_basis_version) !== options.version) fail('原采购单缺少采购凭证记录，请编辑补齐后提交');
  const header = storedHeader(request);
  if (!Array.isArray(items) || !items.length) fail('缺少采购明细');
  let cents = 0;
  for (const [i, item] of items.entries()) {
    checkLineScope(item, header, request.supplier_id, request.distributor_id, i);
    cents += verifyApprovedLine(request, item, i).cents;
  }
  if (blank(request.total_amount) || Math.round(Number(request.total_amount) * 100) !== cents ||
      blank(request.actual_total) || Math.round(Number(request.actual_total) * 100) + Math.round(Number(request.rebate_deduction ?? 0) * 100) !== cents) {
    fail('采购合计、实际应付与返利分摊不一致，请核实后重提');
  }
}
function validateReceipt(request, requestItem, inboundItem) {
  // 老入库沿用原证据链，不能凭新版校验为历史零价背书。
  if (request?.purchase_basis_version == null) return null;
  if (Number(request.purchase_basis_version) !== options.version || !request.supplier_id || !request.distributor_id || !requestItem || !inboundItem
    || requestItem.item_id == null || String(inboundItem.purchase_request_item_id) !== String(requestItem.item_id)
    || !requestItem.product_id || String(requestItem.product_id) !== String(inboundItem.product_id)) {
    fail('入库商品、采购主体或来源行不匹配，请采购人核实原单');
  }
  const header = storedHeader(request);
  const facts = verifyApprovedLine(request, requestItem, 0);
  if (priceOf(inboundItem.unit_price, '入库行') !== facts.price) fail('入库单价与审批采购价不符，请采购人核对');
  return { quoteTaxMode: header.quote_tax_mode, agreedTaxRate: header.agreed_tax_rate,
    invoiceType: header.invoice_type, purchaseBasisVersion: options.version, zeroCostProof: facts.zeroCostProof };
}

module.exports = { options, priceOf, normalizeHeader, storedHeader, zeroProof, approvedProof, needsZeroReview, prepare, checkLineScope, validateStored, validateReceipt };
