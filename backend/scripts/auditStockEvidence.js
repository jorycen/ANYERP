// Read-only exception preview. Do not register application startup hooks.
const M = require('../src/models');
const F = require('../src/modules/inventory/foundation');
const {FIELDS,getInventoryQuantitySnapshot} = require('../src/utils/inventoryQuantities');
const {summarize} = require('../src/modules/sales/stockEvidence');
const fs = require('node:fs');
const path = require('node:path');
async function audit() {
  const services = new Set((await M.Product.findAll({attributes:['product_id','name','category'],raw:true}))
    .filter(p=>require('../src/modules/sales/purchaseVat').isService({productName:p.name,category:p.category})).map(p=>String(p.product_id)));
  const report = {serviceStocks:0,skippedVoidedLines:0,generated:new Date(),orders:0,lines:0,stock:0,counts:{},exceptions:[]};
  function flag(reason,details) {
    report.counts[reason]=(report.counts[reason]||0)+1;
    report.exceptions.push({reason,...details});
  }
  const select = sql => M.sequelize.query(sql,{type:'SELECT'});
  const rows = await select('SELECT r.reference_key ref,b.* FROM T_INVENTORY_FOUNDATION_REF r JOIN T_INVENTORY_FOUNDATION b ON b.basis_id=r.basis_id');
  const refs = new Map(rows.map(r=>[r.ref,F.view(Object.fromEntries(Object.entries(r).map(([k,v])=>[k.toLowerCase(),v]))) ]));
  function check(key,product,quantity) {
    report.stock++;
    const b = refs.get(key);
    const info = {key,product,quantity};
    if(!b || String(b.productId)!==String(product)) return flag('库存关联缺失或不匹配',info);
    if(b.source?.purchaseBasis?.service || services.has(String(product))) {report.serviceStocks++;return}
    if(b.status==='conflict'||b.source?.taxScope) return flag('库存冲突或限期依据',info);
    if(b.source?.costLayers && !summarize(b.source.costLayers,quantity)) {
      const layers=b.source.costLayers;
      if(layers.every(l=>l.invoiceType && l.unitCost!=null) && layers.some(l=>l.estimated)) return flag('库存含估算成本批次',info);
      return flag('库存批次需核对',info);
    }
    if(!b.source?.costLayers && !b.invoiceType) return flag('库存缺票种',info);
    if(!b.source?.costLayers && (b.costEstimated || b.purchaseCost===null)) flag('库存成本待核对',info);
  }
  for(const sn of await select("SELECT sn_id id,product_id product FROM T_PRODUCT_SN WHERE is_deleted=0 AND status IN ('in_stock','reserved')")) check('sn_current:'+sn.id,sn.product,1);
  for(const row of await select('SELECT i.*,l.type locationType FROM T_INVENTORY i LEFT JOIN T_LOCATION l ON i.location_id=l.location_id JOIN T_PRODUCT p ON p.product_id=i.product_id WHERE p.need_sn=0')) {
    const inv = Object.fromEntries(Object.entries(row).map(([k,v])=>[k.toLowerCase(),v]));
    const qty = getInventoryQuantitySnapshot(inv,row.locationType);
    for(const field of FIELDS) if(qty[field]>0) check('inventory:'+inv.inventory_id+':'+field,inv.product_id,qty[field]);
  }
  let cursor=0;
  for(;;){
    const items=await select(`SELECT i.item_id id,i.product_id product,i.quantity qty,i.sn_id sn,o.order_no no,o.order_status state,
      gp.snapshot_status snapshot,gp.product_pricing_details details
      FROM T_ORDER_ITEM i JOIN T_ORDER o ON o.order_id=i.order_id LEFT JOIN T_ORDER_GROSS_PROFIT gp ON gp.order_id=o.order_id
      WHERE o.is_deleted=0 AND i.item_id>${cursor} ORDER BY i.item_id LIMIT 1000`);
    if(!items.length) break;
    for(const i of items){
      cursor=Number(i.id);
      if(!Number.isSafeInteger(cursor)) throw Error('Invalid item ID');
      report.lines++;
      if(['voided','已作废'].includes(i.state)) { report.skippedVoidedLines++;continue; }
      const info={orderNo:i.no,itemId:i.id,state:i.state,snapshot:i.snapshot};
      let lines=i.details;
      if(typeof lines==='string') {try{lines=JSON.parse(lines)}catch{lines=[]}}
      const l=Array.isArray(lines)&&lines.find(l=>String(l.itemId)===String(i.id));
      if(!l) {flag('缺销售明细快照',info);continue}
      const tax=l.purchaseTaxBasis;
      if(l.recoveryFinancialAllocationPending || l.nonPurchaseSource==='SALES_COMPONENT_RECOVERY') flag('回收成本分摊需复核',info);
      if(tax?.service) {
        if(l.purchasePriceKnown===false || l.purchasePrice==null) flag('服务成本需复核',info);
        continue;
      }
      if(l.purchasePriceKnown===false || l.purchasePrice==null || (!Number(l.purchasePrice)&&!l.purchasePriceKnown)) flag('快照采购成本待核对',info);
      if(tax?.status==='confirmed' && tax.invoiceType) continue;
      const b=refs.get('order_item:'+i.id);
      const exact=i.sn && b?.identityKey?.startsWith('sn:'+i.sn+':') && b.status==='confirmed' && b.invoiceType &&
        !b.costEstimated && !b.source?.taxScope && !b.source?.identityConflict && b.purchaseCost!==null &&
        String(b.productId)===String(i.product) && Number(l.purchasePrice)===b.purchaseCost && l.purchasePriceKnown===true &&
        Number(l.quantity)===Number(i.qty) && String(l.productId)===String(i.product);
      flag(exact?'原序列号档案可复核':'快照缺有效采购票据依据',{...info,source:l.pricingOrigin?.sourceType,
        ...(exact?{basisId:b.basisId,revision:b.revision,before:tax?.invoiceType??null,proposed:b.invoiceType,
          costDelta:0,taxDelta:null,approvalRequired:true}:{})});
    }
  }
  report.orders=(await select('SELECT COUNT(*) n FROM T_ORDER WHERE is_deleted=0'))[0].n;
  const candidates=report.exceptions.filter(e=>e.proposed);
  if (candidates.length) {
    const {calculateOrder} = require('../src/modules/report/financialProfitController');
    const {saleSql} = require('../src/modules/report/commissionDates');
    const preview = await select(`SELECT i.item_id itemId,i.quantity quantity,i.original_inventory_cost originalInventoryCost,
      psi.purchase_unit_cost purchaseUnitCost,psi.cost_status purchaseCostStatus,psi.cost_source purchaseCostSource,
      pp.input_tax_rate inputTaxRate,pp.input_tax_deductible inputTaxDeductible,gp.product_pricing_details frozenPricingDetails,
      EXISTS(SELECT 1 FROM T_FINANCIAL_PROFIT_PERIOD p WHERE p.month_key=DATE_FORMAT(${saleSql()},'%Y-%m')) closed,
      EXISTS(SELECT 1 FROM T_FINANCIAL_PROFIT_REVIEW r WHERE r.event_key=CONCAT('sale:',o.order_id)) reviewed,
      EXISTS(SELECT 1 FROM T_SALES_RETURN_REQUEST rr WHERE rr.order_id=o.order_id) hasReturn
      FROM T_ORDER_ITEM i JOIN T_ORDER o ON o.order_id=i.order_id
      JOIN T_ORDER_GROSS_PROFIT gp ON gp.order_id=o.order_id AND gp.snapshot_status='final'
      LEFT JOIN T_PRODUCT_PRICE pp ON pp.product_id=i.product_id
      LEFT JOIN T_PRODUCT_SETTLEMENT_ITEM psi ON psi.source_order_item_id=i.item_id
      WHERE i.item_id IN (${candidates.map(e=>Number(e.itemId)).join(',')})`);
    for(const e of candidates) {
      const matching=preview.filter(r=>String(r.itemId)===String(e.itemId));
      if(matching.length!==1) {e.hold='缺唯一归档依据';continue}
      const r=matching[0];
      const details=typeof r.frozenPricingDetails==='string'?JSON.parse(r.frozenPricingDetails):r.frozenPricingDetails;
      const before=calculateOrder([r]);
      const after=calculateOrder([{...r,frozenPricingDetails:details.map(l=>String(l.itemId)===String(e.itemId)?
        {...l,purchaseTaxBasis:{status:'confirmed',invoiceType:e.proposed}}:l)}]);
      e.hold=r.closed?'已关账':r.reviewed?'已有财务核实':r.hasReturn?'存在退货申请':
        e.state!=='已归档'?'非普通归档单':before.grossProfit===null?'成本待核实':'需财务复核';
      if(before.grossProfit!==null){
        e.beforeEstimatedInput=before.deductibleInputVat;
        e.afterEstimatedInput=after.deductibleInputVat;
        e.estimatedDelta=Number((e.afterEstimatedInput-e.beforeEstimatedInput).toFixed(2));
      }
    }
  }
  const file=path.resolve(__dirname,'../reports/stock-evidence-'+Date.now()+'.json');
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,JSON.stringify(report,null,2),{flag:'wx'});
  const csv=[['订单号','行号','档案ID','版本','原票种','候选票种','含税成本变化','原估算进项','新估算进项','估算差额','复核原因'],
    ...candidates.map(e=>[e.orderNo,e.itemId,e.basisId,e.revision,e.before,e.proposed,e.costDelta,e.beforeEstimatedInput,e.afterEstimatedInput,e.estimatedDelta,e.hold])];
  const escape=v=>'"'+String(v??'').replace(/^[=+@]/,"'$&").replace(/"/g,'""')+'"';
  fs.writeFileSync(file.replace('.json','.csv'),'\uFEFF'+csv.map(r=>r.map(escape).join(',')).join('\r\n'),{flag:'wx'});
  console.log(JSON.stringify({...report,exceptions:undefined,file}));
}
if(require.main===module) audit().catch(e=>{console.error(e.original?.code||e.name,e.original?.sqlMessage||e.message.slice(0,90));process.exitCode=1}).finally(()=>M.sequelize.close());
