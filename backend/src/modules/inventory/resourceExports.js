const rights = require('./resourceRights');
const rewards = require('./rewardConfig');
const { sendExcel } = require('../../utils/excelExport');

const product = row => row.Product || {};
const excelDate = value => value instanceof Date
  ? new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(value) : value;

function exporter(list, name, columns, select = result => result, { paginated = false } = {}) {
  return async ctx => {
    const request = Object.create(ctx);
    Object.defineProperty(request, 'query', { value: { ...ctx.query, page: 1, pageSize: 100 } });
    Object.defineProperty(request, 'body', { value: undefined, writable: true });
    const rows = [];
    let pageCount = 1;
    for (let page = 1; page <= pageCount; page++) {
      request.query.page = page;
      await list(request);
      const data = request.body?.data || request.body;
      if (paginated) pageCount = data?.pagination?.totalPages ?? Math.ceil(Number(data?.total || 0) / 100);
      rows.push(...select(data));
    }
    const headers = Object.keys(columns);
    const data = rows.map(row => Object.fromEntries(headers.map(header => {
      const field = columns[header];
      return [header, excelDate(typeof field === 'function' ? field(row) : row[field]) ?? ''];
    })));
    sendExcel(ctx, data, headers, name + '.xlsx', name, { textHeaders: ['PN', 'SN', '变更单号'] });
  };
}

const items = data => data?.list || [];
const paginated = { paginated: true };
module.exports = {
  education: exporter(rights.listEducationPolicies, '教育优惠政策', {
    商品编号: 'productCode', PN: 'pn', 商品: 'productName', 学生优惠: 'studentDiscount', 资源回算金额: 'resourceRecalculationAmount',
    生效日期: 'promotionStart', 失效日期: 'promotionEnd', 来源工作表: 'sourceSheet', 更新时间: 'update_time'
  }),
  nb: exporter(rights.listNbPolicies, '产品运作政策', {
    PN: 'pn', 商品: 'product_name', 结算价: row => Number(row.settlement_price), SO政策: 'so_policy', PO政策: 'po_policy',
    其他政策: 'other_policy', 生效日期: 'effective_date', 失效日期: 'expire_date', 备注: 'remark'
  }, items, paginated),
  cash: exporter(rights.listSalesCashRebatePolicies, '销售红包政策', {
    PN: 'pn_code', 商品: 'product_name', 红包类型: 'rebate_type', 金额: row => Number(row.amount), 供应商: row => row.supplier_name || '所有供应商',
    生效日期: 'effective_start', 失效日期: 'effective_end', 状态: 'status', 备注: 'remark'
  }, items, paginated),
  changes: exporter(rights.listChanges, '权益变更记录', {
    变更单号: 'change_order_no', SN: 'sn_code', 权益类型: 'resource_type', 变更前: 'before_status', 变更后: 'after_status',
    原因: 'change_reason', 审批状态: 'approval_status', 时间: 'create_time'
  }, items, paginated),
  rewards: exporter(rewards.listRewardRules, '权益奖励规则', {
    规则名称: 'name', 适用范围: 'scope', 分类: 'categoryName', 分类ID: 'categoryId', PN: 'pnCode', 包含子类: row => row.includeDescendants ? '是' : '否',
    金额: 'amount', 生效日期: 'start', 失效日期: 'end', 启用: row => row.enabled ? '是' : '否'
  }, data => data.rules || []),
  costs: exporter(rights.listCostConfigs, '商品资源成本定义', {
    PN: row => product(row).product_code, 商品: row => product(row).name, 权益类型: 'resource_type', 供应商: 'supplier_name',
    计算方式: 'calculation_type', 计算值: 'calculation_value', 金额: 'cost_amount', 生效日期: 'effective_start',
    失效日期: 'effective_end', 状态: 'status', 备注: 'remark'
  }),
  ledger: exporter(rights.listCostAdjustments, '产品资源成本流水', {
    SN: 'sn_code', 权益类型: 'resource_type', 调整金额: 'adjustment_amount', 调整前成本: 'before_product_cost',
    调整后成本: 'after_product_cost', 来源单ID: 'source_id', 确认人: 'operator_name', 确认时间: 'create_time'
  }, items, paginated)
};
