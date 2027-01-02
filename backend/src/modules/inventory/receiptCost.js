const { costAmount } = require('../../utils/costKnowledge');
const invalid = message => { throw Object.assign(new Error(message),{status:409,code:'INVENTORY_COST_UNCONFIRMED'}); };

// Tax classification is independent. Never turn a missing value into a free receipt.
function requireCost(receipt,quantity,label,productId) {
  if (!receipt || (productId && receipt.productId!==productId)) invalid(label+'：缺少对应商品的成本来源，请核对原单');
  if (receipt.costEstimated) invalid(label+'：仅有估算成本，请先确认原单实际采购成本');
  if (Array.isArray(receipt.costLayers)) {
    let total=0;
    for(const l of receipt.costLayers) {
      if (!Number.isSafeInteger(l.quantity)||l.quantity<=0||l.estimated||!Number.isFinite(l.unitCost)||l.unitCost<0)
        invalid(label+'：原批次成本缺失或仅有估价，请核实原单');
      total+=l.quantity;
    }
    if (!total || total!==Number(quantity)) invalid(label+'：成本批次数量与实物不一致');
    return receipt;
  }
  const value=costAmount(receipt.unitCost);
  if (value===null) invalid(label+'：采购成本缺失，请核实原单');
  if (value===0 && receipt.zeroCostConfirmed!==true) invalid(label+'：零元成本缺少确认依据，请核实原单');
  return receipt;
}

async function confirmedReturnCost(item,orderId,transaction) {
  const M=require('../../models');
  const settlement=await M.ProductSettlementOrder.findOne({where:{source_order_id:orderId},transaction,raw:true});
  if (!settlement || !['posted','cost_pending'].includes(settlement.status)) return null;
  const line=await M.ProductSettlementItem.findOne({where:{settlement_id:settlement.settlement_id,
    source_order_item_id:item.item_id,product_id:item.product_id,cost_status:'ready',cost_source:'manual_sold_cost'},transaction,raw:true});
  if (!line || costAmount(line.purchase_unit_cost)===null || Number(line.quantity)!==Number(item.quantity)) return null;
  return {unitCost:costAmount(line.purchase_unit_cost),invoiceType:line.cost_method==='manual_sold_cost_untaxed'?'收据':null,
    origin:'sold_cost:'+line.settlement_item_id};
}
module.exports={requireCost,confirmedReturnCost};
