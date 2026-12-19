// Logs are evidence of an operation, not permission to read a document or its free-text notes.
const labels = {
  batch_inbound: '批量入库', batch_outbound: '批量出库', cost_import: '成本导入',
  purchase_cost_correction: '采购成本调整', location_adjust: '库位调整',
  special_warehouse_flow: '特殊仓流转', special_warehouse_purchase: '特殊仓采购',
  modify_sn: '序列号修改', pn_updated: 'PN 更新', force_sold: '标记已售',
  data_cleanup: '档案清理', sn_identity_repair: '序列号档案修复', stock_cycle_reentry: '再次入库',
  inventory_assemble_void: '组装作废', inventory_assemble_source: '组装出库', inventory_assemble_target: '组装入库',
  inventory_split_source: '拆分出库', inventory_split_target: '拆分入库', conversion_location_repair: '转换库位修正',
  duplicate_sn_delete: '重复序列号清理', inventory_type_corrected: '库存类型调整',
  inventory_type_repair: '库存类型修正', location_adjust_repair: '库位修正', inbound_sn_correction: '入库序列号修正',
  transfer_in_confirm: '调拨入库', transfer_out_confirm: '调拨出库', transfer_out: '调拨出库',
  transfer_return: '调拨退回', inbound: '入库', return: '退库', sale: '销售', outbound: '出库'
};

function traceLogs(rows) {
  const used = new Set();
  function take(actions, document) {
    if (!document) return null;
    const matches = rows.filter(row => actions.includes(row.action) &&
      String(row.remark || '').split(/[^\w-]+/).includes(String(document)));
    matches.forEach(row => used.add(row));
    return matches.find(row => row.action === actions[0]) || matches[0];
  }
  function remaining() {
    return rows.filter(row => !used.has(row)).map(row => {
      let label = labels[row.action] || '档案变更';
      if (row.action === 'return') {
        if (/销售退/.test(row.remark)) label = '销售退货审批通过';
        if (/采购退/.test(row.remark)) label = '采购退库';
      }
      return {
        type: row.action, label, description: row.store_name || '',
        time: row.create_time, can_view_order: false,
        ...(row.action === 'modify_sn' ? { oldSnCode: row.old_sn_code } : {})
      };
    });
  }
  return { take, remaining };
}

module.exports = { traceLogs };
