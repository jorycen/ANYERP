const { VERSION } = require('./historicalImportProfit');

// Installed explicitly by the authorized repair, never as a startup business migration.
// The marker is written only to the exact reviewed import manifest.
function definitions(snapshotColumns) {
  if (!snapshotColumns.length || snapshotColumns.some(c => !/^[A-Z_]+$/.test(c))) throw new Error('无效快照字段清单');
  const same = snapshotColumns.map(c => `(NEW.${c} <=> OLD.${c})`).join(' AND ');
  const protectedOrder = id => `EXISTS (SELECT 1 FROM T_ORDER_GROSS_PROFIT h WHERE h.ORDER_ID = ${id} AND h.FORMULA_VERSION = '${VERSION}')`;
  const signal = "SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'HISTORICAL_IMPORT_PROFIT_LOCKED: confirmed import cannot be overwritten'";
  const trigger = (name, event, table, condition) => ({ name, table, event,
    statement: `BEGIN IF ${condition} THEN ${signal}; END IF; END` });
  const changed = columns => columns.map(c => `NOT (NEW.${c} <=> OLD.${c})`).join(' OR ');
  return [
    trigger('hist_import_gp_update', 'UPDATE', 'T_ORDER_GROSS_PROFIT', `OLD.FORMULA_VERSION = '${VERSION}' AND NOT (${same})`),
    trigger('hist_import_gp_delete', 'DELETE', 'T_ORDER_GROSS_PROFIT', `OLD.FORMULA_VERSION = '${VERSION}'`),
    trigger('hist_import_item_update', 'UPDATE', 'T_ORDER_ITEM', `(${protectedOrder('OLD.ORDER_ID')} OR ${protectedOrder('NEW.ORDER_ID')}) AND (${changed([
      'ITEM_ID', 'ORDER_ID', 'QUANTITY', 'SALE_PRICE', 'SUBTOTAL', 'SALES_SETTLEMENT_COST', 'SALES_GROSS_PROFIT',
      'ORIGINAL_INVENTORY_COST', 'ORIGINAL_PICKUP_PRICE', 'CURRENT_PICKUP_PRICE_AT_SALE',
      'P0_DIFFERENCE_AMOUNT', 'COST_ADJUSTMENT_AMOUNT', 'FREIGHT_COST'
    ])})`),
    trigger('hist_import_item_delete', 'DELETE', 'T_ORDER_ITEM', protectedOrder('OLD.ORDER_ID')),
    trigger('hist_import_item_insert', 'INSERT', 'T_ORDER_ITEM', protectedOrder('NEW.ORDER_ID')),
    trigger('hist_import_order_update', 'UPDATE', 'T_ORDER', `${protectedOrder('OLD.ORDER_ID')} AND (${changed([
      'ORDER_ID', 'ORDER_NO', 'STORE_ID', 'CREATE_TIME', 'ARCHIVE_TIME', 'TOTAL_AMOUNT',
      'DISCOUNT_AMOUNT', 'NATIONAL_SUBSIDY', 'EDUCATION_SUBSIDY', 'ACTUAL_PAYMENT',
      'DEPOSIT_DEDUCTION_TOTAL', 'INVOICE_AMOUNT', 'INVOICE_STATUS', 'IS_DELETED'
    ])})`),
    trigger('hist_import_order_delete', 'DELETE', 'T_ORDER', protectedOrder('OLD.ORDER_ID'))
  ];
}

async function install(connection, snapshotColumns) {
  for (const spec of definitions(snapshotColumns)) {
    const [existing] = await connection.query(`SELECT ACTION_STATEMENT statement, EVENT_OBJECT_TABLE tableName,
      EVENT_MANIPULATION event FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA=DATABASE() AND TRIGGER_NAME=?`, [spec.name]);
    if (existing.length) {
      const normalize = s => String(s).replace(/\s+/g, ' ').trim();
      if (normalize(existing[0].statement) !== normalize(spec.statement) ||
          existing[0].tableName !== spec.table || existing[0].event !== spec.event) {
        throw new Error(`已有同名保护触发器定义不一致：${spec.name}，禁止覆盖`);
      }
    } else {
      await connection.query(`CREATE TRIGGER ${spec.name} BEFORE ${spec.event} ON ${spec.table} FOR EACH ROW ${spec.statement}`);
    }
  }
}

module.exports = { definitions, install };
