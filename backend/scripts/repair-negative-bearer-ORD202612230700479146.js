const fs = require('node:fs');
const assert = require('node:assert/strict');
const M = require('../src/models');
const T = require('../src/modules/sales/negativeProfitTransfer');
const stock = require('../src/modules/sales/stockEvidence');
const calc = require('../src/modules/report/productSettlement')._test;
const { recordBusinessAction } = require('../src/utils/businessActionLog');
const oid = '9a878b987af645b7828348668887818d';
const pid = 'db3f2e5c30684e39b05904a4e7e4c940';
const basisId = '08bbb29d0813f3021692c6f19c612130';
const dir = 'backup/negative-bearer-ORD202612230700479146';
const batch = 'NEGATIVE-BEARER-COST-20261224-ORD202612230700479146';
const user = { name: '用户授权纠错（Codex执行）' };
const specs = [
  ['order','Order',{order_id:oid}], ['snapshot','OrderGrossProfit',{order_id:oid}],
  ['orderItems','OrderItem',{order_id:oid}], ['purchase','PurchaseRequest',{request_id:pid}],
  ['purchaseItems','PurchaseRequestItem',{request_id:pid}], ['payables','Payable',{request_id:pid}],
  ['inbound','Inbound',{purchase_request_id:pid}], ['inboundItems','InboundItem',{item_id:5903}],
  ['inventory','Inventory',{inventory_id:'9d655640aa8043b18dea129f35f9effc'}],
  ['basis','InventoryFoundation',{basis_id:basisId}], ['basisRefs','InventoryFoundationRef',{basis_id:basisId}],
  ['settlement','ProductSettlementOrder',{source_order_id:oid}],
  ['settlementItems','ProductSettlementItem',{settlement_id:'9507ee1567004a08b78c4671df6e159c'}]
];
async function read(transaction) {
  const state = {};
  for (const [key,name,where] of specs) state[key] = await M[name].findAll({where,transaction,lock:transaction?.LOCK.UPDATE,logging:false});
  return state;
}
const plain = state => Object.fromEntries(Object.entries(state).map(([k,rows])=>[k,rows.map(row=>row.toJSON())]));
function assertProtected(before,after) {
  const whitelist = { order:[],snapshot:['product_pricing_details','update_time'],orderItems:['original_inventory_cost'],
    purchase:[],purchaseItems:[],payables:[],inbound:[],inboundItems:[],inventory:[],basisRefs:[],
    basis:['purchase_cost','invoice_type','status','reason','source_data','revision','updated_by','update_time'],
    settlement:['purchase_cost_amount','gross_profit_amount','cost_pending_amount','status','update_time'],
    settlementItems:['purchase_unit_cost','purchase_cost_amount','cost_source','cost_status','gross_profit_amount'] };
  const changes = [];
  for (const key of Object.keys(before)) {
    assert.equal(before[key].length,after[key].length);
    before[key].forEach((row,i)=>Object.keys(row).forEach(field=>{
      if (JSON.stringify(row[field])===JSON.stringify(after[key][i][field])) return;
      assert(whitelist[key].includes(field),`未授权差异 ${key}.${field}`);
      changes.push({table:key,field,before:row[field],after:after[key][i][field]});
    }));
  }
  return changes;
}
(async()=>{
  fs.mkdirSync(dir,{recursive:true});
  const apply = process.argv.includes('--apply');
  if (apply) assert(!fs.existsSync(dir+'/verified-result.json'),'该批次已成功执行，禁止重复纠正');
  const transaction = await M.sequelize.transaction();
  try {
    const state = await read(transaction), before = plain(state);
    const [order] = state.order,[snapshot] = state.snapshot,[basis] = state.basis,[settlement] = state.settlement;
    const [item] = state.orderItems,[inboundItem] = state.inboundItems,[request] = state.purchase;
    assert.equal(order.order_no,'ORD202612230700479146');assert.equal(order.order_status,'已归档');
    assert.equal(state.orderItems.length,1);assert.equal(item.item_id,51415);assert.equal(Number(item.quantity),1);
    assert.equal(Number(snapshot.gross_profit_amount),-201.3);assert.equal(Number(snapshot.product_pricing_amount),300);
    assert.equal(request.status,'approved');assert.equal(request.invoice_type,'专票13%');
    assert.equal(Number(request.total_amount),99);assert.equal(Number(request.rebate_deduction),49);assert.equal(Number(request.actual_total),50);
    assert.equal(state.inbound[0].status,'completed');assert.equal(Number(inboundItem.unit_price),99);
    assert.equal(Number(inboundItem.received_quantity),1);assert.equal(inboundItem.purchase_request_item_id,state.purchaseItems[0].item_id);
    assert.equal(inboundItem.product_id,item.product_id);assert.equal(state.inventory[0].normal_qty,0);
    const source = structuredClone(basis.source_data);
    assert.equal(source.purchaseReceipt.purchaseId,pid);assert.equal(source.purchaseReceipt.receiptItemId,5903);
    assert.equal(Number(source.purchaseReceipt.unitCost),99);assert.equal(source.purchaseReceipt.invoiceType,'专票13%');
    assert.equal(source.quantity,1);assert.equal(source.costLayers.length,1);assert.equal(source.costLayers[0].unitCost,null);
    assert.equal(basis.purchase_cost,null);assert.equal(basis.invoice_type,null);assert.equal(settlement.status,'cost_pending');
    assert.equal(await M.SalesReturnRequest.count({where:{order_id:oid},transaction}),0,'存在退货');
    assert.equal(await M.PerformanceProfitAdjustment.count({where:{order_id:oid},transaction}),0,'存在其他调整');
    const periods=await M.sequelize.query("SELECT MONTH_KEY FROM T_FINANCIAL_PROFIT_PERIOD WHERE MONTH_KEY='2026-12' FOR UPDATE",{type:M.sequelize.QueryTypes.SELECT,transaction});
    assert.equal(periods.length,0,'已关账');
    const logs=await M.BusinessActionLog.findAll({where:{business_id:oid,action:'approved_and_archived'},transaction,raw:true});
    assert.equal(logs.length,1);const approved=JSON.parse(logs[0].detail_json).negativeProfitBearer;
    assert.equal(approved.type,'product');assert.equal(Number(approved.amount),201.3);
    const plan=T.plan(order,snapshot,approved);
    assert.equal(plan.amount,201.3);assert.equal(T.projection(plan.data,plan.amount).product,-201.3);
    if (!apply) {
      fs.writeFileSync(dir+'/preview.json',JSON.stringify({batch,before,plan,costEvidence:{unitCost:99,invoiceType:'专票13%',purchaseNo:request.request_no,receiptItemId:5903}},null,2));
      await transaction.rollback();console.log(JSON.stringify({status:'preview_passed',cost:99,salesBefore:-201.3,personalAfter:0,productBaseAfter:201,productAfter:-0.3}));return;
    }
    assert(!fs.existsSync(dir+'/before.json'),'已有执行前快照，请核对上次状态');
    fs.writeFileSync(dir+'/before.json',JSON.stringify(before,null,2));
    const reason='已核实原采购及入库：99元、专票13%；修复首次入库成本层丢失，不更改采购及付款原值';
    const layers=[{origin:`purchase:${pid}:5903`,quantity:1,unitCost:99,invoiceType:'专票13%',estimated:false}];
    const sourceAfter={...source,costLayers:layers,priorQuantity:0,repair:{batch,reason,previousPriorQuantity:source.priorQuantity}};
    await basis.update({purchase_cost:99,invoice_type:'专票13%',status:'confirmed',reason,source_data:sourceAfter,
      revision:Number(basis.revision)+1,updated_by:user.name,update_time:new Date()},{transaction});
    const lines=structuredClone(snapshot.product_pricing_details);assert.equal(lines.length,1);const line=lines[0];
    assert.equal(line.itemId,51415);assert.equal(line.purchasePrice,null);assert.equal(line.unitPricing,300);
    const frozenLayers=layers.map(l=>({...l,inventoryId:state.inventory[0].inventory_id,basisId,revision:basis.revision}));
    const facts=stock.summarize(frozenLayers,1);assert.equal(facts.purchaseAmount,99);
    line.purchasePrice=99;line.purchasePriceKnown=true;
    line.purchaseTaxBasis={...line.purchaseTaxBasis,...facts,layers:frozenLayers,status:'confirmed',missingCost:false,reason};
    await snapshot.update({product_pricing_details:lines,update_time:new Date()},{transaction});
    await item.update({original_inventory_cost:99},{transaction});
    const rebuilt=calc.buildProductSettlementItem({item:item.toJSON(),productPricingDetail:line});
    assert.equal(rebuilt.cost_status,'ready');assert.equal(rebuilt.gross_profit_amount,201);
    await state.settlementItems[0].update({purchase_unit_cost:rebuilt.purchase_unit_cost,purchase_cost_amount:rebuilt.purchase_cost_amount,
      cost_source:rebuilt.cost_source,cost_status:rebuilt.cost_status,gross_profit_amount:rebuilt.gross_profit_amount},{transaction});
    const summary=calc.summarizeProductSettlementItems(state.settlementItems.map(x=>x.toJSON()));
    await settlement.update({purchase_cost_amount:summary.purchaseCostAmount,gross_profit_amount:summary.grossProfitAmount,
      cost_pending_amount:summary.costPendingAmount,status:summary.status,update_time:new Date()},{transaction});
    const after=plain(await read(transaction));const changes=assertProtected(before,after);
    assert.deepEqual(after.snapshot[0].product_pricing_details,lines);
    assert.equal(Number(after.snapshot[0].gross_profit_amount),-201.3);
    const adjustment=await T.post({order,snapshot,bearer:approved,user,transaction,postingTime:order.archive_time});
    const transfer=T.projection(adjustment.correction_data,adjustment.signed_amount);
    assert.equal(transfer.sales+transfer.product+transfer.operations,0);
    const companyBeforeTransfer=Number(snapshot.gross_profit_amount)+summary.grossProfitAmount;
    assert.equal(Number(companyBeforeTransfer.toFixed(2)),-0.3);
    await recordBusinessAction({businessType:'sales_order',businessId:oid,businessNo:order.order_no,
      action:'repair_verified_purchase_cost',user,comment:reason,detail:{batch,changes,adjustmentId:adjustment.adjustment_id,companyTransferDelta:0},transaction});
    await recordBusinessAction({businessType:'inventory_foundation',businessId:basisId,action:'repair_verified_purchase_layer',
      user,comment:reason,detail:{batch,before:before.basis[0],after:after.basis[0]},transaction});
    fs.writeFileSync(dir+'/prepared-after.json',JSON.stringify({batch,after,adjustment:adjustment.toJSON(),changes},null,2));
    await transaction.commit();
    const final=plain(await read());assert.deepEqual(final,after);
    const posted=await M.PerformanceProfitAdjustment.findByPk(adjustment.adjustment_id,{raw:true});
    assert.equal(Number(posted.signed_amount),201.3);assert.deepEqual(posted.correction_data,adjustment.correction_data);
    const result={batch,status:'committed_and_verified',purchaseCost:99,productBase:201,salesOriginal:-201.3,
      salesTransfer:201.3,salesAfter:0,productTransfer:-201.3,productAfter:-0.3,companyTransferDelta:0,
      adjustmentId:adjustment.adjustment_id,changes,after:final};
    fs.writeFileSync(dir+'/verified-result.json',JSON.stringify(result,null,2));
    console.log(JSON.stringify({...result,changes:changes.length,after:undefined}));
  } catch(error) {if(!transaction.finished)await transaction.rollback();throw error;}
})().catch(error=>{console.error(error.stack);process.exitCode=1;}).finally(()=>M.sequelize.close());
