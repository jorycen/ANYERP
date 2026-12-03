const { isExternalAdjustmentEligibleLine } = require('../sales/grossProfit');

const columns = [
  ['laptop', '笔记本总销量', '台'], ['owned', '笔记本·自有库', '台'], ['external', '笔记本·外调', '台'],
  ['unknown', '笔记本·来源待核实', '台'], ['laptopLegion', '笔记本·拯救者', '台'], ['laptopYoga', '笔记本·YOGA', '台'],
  ['laptopOther', '笔记本·其他', '台'], ['phone', '手机总销量', '台'], ['razr', '手机·RAZR', '台'],
  ['phoneY', '手机·Y 系列', '台'], ['phoneG', '手机·G 系列', '台'], ['phoneOther', '手机·其他', '台'],
  ['tablet', '平板总销量', '台'], ['tabletLegion', '平板·拯救者', '台'], ['xiaoxin', '平板·小新', '台'],
  ['tabletYoga', '平板·YOGA', '台'], ['tabletOther', '平板·其他', '台'],
  ['care', 'CARE 卡', '张'], ['cleaning', '清灰', '项'], ['replacement', '维修-配件更换', '项'], ['repair', '联想 服务 技术维修', '项']
].map(([key, label, unit]) => ({ key, label, unit }));

const groups = [
  { key: 'laptop', label: '笔记本', sections: [
    { label: '库存来源', keys: ['owned', 'external', 'unknown'] },
    { label: '产品系列', keys: ['laptopLegion', 'laptopYoga', 'laptopOther'] }
  ] },
  { key: 'phone', label: '手机', sections: [
    { label: '产品系列', keys: ['razr', 'phoneY', 'phoneG', 'phoneOther'] }
  ] },
  { key: 'tablet', label: '平板', sections: [
    { label: '产品系列', keys: ['tabletLegion', 'xiaoxin', 'tabletYoga', 'tabletOther'] }
  ] },
  { key: 'service', label: '服务', quantityOnly: true, sections: [
    { label: '服务项目', keys: ['care', 'cleaning', 'replacement', 'repair'] }
  ] }
];
const denominatorByKey = new Map(groups.filter(group => !group.quantityOnly).flatMap(group =>
  group.sections.flatMap(section => section.keys.map(key => [key, group.key]))));

function classify(row) {
  const name = String(row.productName || '').trim();
  const root = String(row.category || '').split('/')[0].trim().toLowerCase();
  const family = `${row.series || ''} ${name}`;
  const legion = /拯救者|legion/i.test(family);
  const yoga = /yoga/i.test(family);
  if (/^维修\s*[-－—]\s*配件更换$/.test(name) || /^ANY-WH-PJGH/i.test(row.pnCode || '')) return ['replacement'];
  if (/^联想\s*服务\s*技术维修$/.test(name) || row.pnCode === 'ANY-FW-JSWX') return ['repair'];
  if (/清灰/.test(name)) return ['cleaning'];
  const [categoryRoot, categoryBranch] = String(row.categoryPath || '').toLowerCase().split('/');
  if (categoryRoot === '售后' && categoryBranch === 'care服务') return ['care'];
  if (/^(笔记本|laptop|notebook)$/.test(root)) {
    const external = isExternalAdjustmentEligibleLine({
      ...row,
      isCompanyPriced: row.isCompanyPriced === 'false' || row.isCompanyPriced === false ? false : undefined,
      externalAdjustmentEligible: row.externalAdjustmentEligible === 'true' || row.externalAdjustmentEligible === true
    });
    const known = row.externalAdjustmentEligible != null || row.costModeSnapshot === 'COMPANY_PRICE' || row.isCompanyPriced === 'true' || row.isCompanyPriced === true;
    return ['laptop', external ? 'external' : known ? 'owned' : 'unknown',
      legion ? 'laptopLegion' : yoga ? 'laptopYoga' : 'laptopOther'];
  }
  if (/^(手机|phone)$/.test(root)) {
    const phoneFamily = /razr/i.test(family) ? 'razr'
      : /Y\s*(?:系列|\d)/i.test(family) ? 'phoneY'
      : /(?:^|[^a-z0-9])G\s*(?:系列|\d)/i.test(family) ? 'phoneG' : 'phoneOther';
    return ['phone', phoneFamily];
  }
  if (/^(平板|tablet)$/.test(root)) {
    return ['tablet', legion ? 'tabletLegion' : /小新/.test(family) ? 'xiaoxin' : yoga ? 'tabletYoga' : 'tabletOther'];
  }
  return [];
}

function mixRates(counts) {
  return {
    ownedPercentage: counts.laptop > 0 ? Math.trunc(100 * counts.owned / counts.laptop) : null,
    careAttachment: counts.laptop > 0 ? Math.round(1000 * counts.care / counts.laptop) / 10 : null
  };
}
function summarize(events, sortKey, sortOrder) {
  const stores = new Map();
  const staff = new Map();
  const add = (map, key, identity, keys, quantity) => {
    if (!map.has(key)) map.set(key, { ...identity, counts: Object.fromEntries(columns.map(column => [column.key, 0])) });
    const row = map.get(key);
    for (const countKey of keys) row.counts[countKey] += quantity;
  };
  for (const event of events) {
    const keys = classify(event);
    const quantity = Number(event.quantity);
    if (!keys.length || !Number.isFinite(quantity) || !quantity) continue;
    const storeId = String(event.storeId);
    const storeName = event.storeName || storeId;
    const staffId = event.staffId == null ? '' : String(event.staffId);
    const employeeName = staffId ? (event.employeeName || staffId) : '未记录主销售人';
    add(stores, storeId, { rowKey: storeId, storeId, storeName }, keys, quantity);
    add(staff, `${storeId}:${staffId}`, { rowKey: `${storeId}:${staffId}`, storeId, storeName, staffId, employeeName }, keys, quantity);
  }
  const sorted = map => {
    const rows = [...map.values()];
    for (const row of rows) {
      row.percentages = Object.fromEntries([...denominatorByKey].map(([key, totalKey]) => [
        key, row.counts[totalKey] > 0 ? Math.trunc(100 * row.counts[key] / row.counts[totalKey]) : null
      ]));
      row.percentages.careAttachment = mixRates(row.counts).careAttachment;
    }
    const canSort = columns.some(column => column.key === sortKey) && ['ascending', 'descending'].includes(sortOrder);
    const direction = sortOrder === 'ascending' ? 1 : -1;
    const totalKey = denominatorByKey.get(sortKey);
    return rows.sort((a, b) => {
      if (canSort) {
        const countDifference = a.counts[sortKey] - b.counts[sortKey];
        if (totalKey) {
          const aTotal = a.counts[totalKey];
          const bTotal = b.counts[totalKey];
          if ((aTotal > 0) !== (bTotal > 0)) return aTotal > 0 ? -1 : 1;
          if (aTotal > 0) {
            const difference = a.counts[sortKey] * bTotal - b.counts[sortKey] * aTotal;
            if (difference) return difference * direction;
          }
        }
        if (countDifference) return countDifference * direction;
      }
      return a.storeName.localeCompare(b.storeName, 'zh-CN')
        || (a.employeeName || '').localeCompare(b.employeeName || '', 'zh-CN');
    });
  };
  const byStore = sorted(stores);
  const totals = { laptop: 0, owned: 0, care: 0 };
  for (const row of byStore) for (const key of Object.keys(totals)) totals[key] += row.counts[key];
  return { columns, groups, byStore, byEmployee: sorted(staff), mixSummary: {
    counts: totals, ...mixRates(totals)
  } };
}

module.exports = { summarize, mixRates };
