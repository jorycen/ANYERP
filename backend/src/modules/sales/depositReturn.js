const { cents } = require('./returnCost');
function conflict() {
  throw Object.assign(Error('定金抵扣或退单金额已变化，请核对定金及历史退单'),{status:409});
}

// The original order is locked by the inbound transaction. Keep voided rows for audit.
async function restore(order, request, transaction, models=require('../../models')) {
  const { DepositRedemption, DepositOrder }=models;
  const policy=require('./refundPolicy').fromRequest(request);
  const plan=policy?.costPlan;
  const amount=cents(plan?.depositRestoreAmount);
  if (plan?.mode!=='goods' || request.order_id!==order.order_id ||
      !Number.isSafeInteger(amount) || amount<0 || amount>cents(plan.depositBasis) ||
      cents(plan.cashAmount)!==cents(request.refund_amount) ||
      amount+cents(request.refund_amount)!==cents(plan.amount)) conflict();
  if (!amount) return;
  const options={transaction,lock:transaction.LOCK.UPDATE};
  const rows=await DepositRedemption.findAll({...options,where:{order_id:order.order_id,
    status:['active','redeemed']},order:[['deposit_id','ASC'],['redemption_id','ASC']]});
  // Formal sales orders allow exactly one deposit.
  if (rows.length!==1 || cents(rows[0].amount)!==cents(plan.outstandingDeposit)) conflict();
  const [row]=rows;
  const original=cents(row.amount);
  const share=amount;
  {
    const d=await DepositOrder.findByPk(row.deposit_id,options);
    if (!d || d.is_deleted || !['redeemed','available','refunded'].includes(d.status) ||
        (d.status==='refunded' && !(Number(d.refunded_amount)>0)) ||
        cents(d.redeemed_amount)<original || share>original) conflict();
    const now=new Date();
    await d.update({redeemed_amount:(cents(d.redeemed_amount)-share)/100,status:'available',
      ...(d.related_order_id===order.order_id ? {related_order_id:null,related_order_no:null}:{}),
      update_time:now},{transaction});
    await row.update({status:'voided',void_reason:'销售退单 '+request.return_no+' 恢复定金 '+(share/100).toFixed(2),void_time:now},{transaction});
    if (original>share) await DepositRedemption.create({
      redemption_id:require('../../utils').generateUUID(),deposit_id:row.deposit_id,
      order_id:order.order_id,order_no:order.order_no,amount:(original-share)/100,
      status:'redeemed',create_staff_id:row.create_staff_id,create_user:row.create_user
    },{transaction});
  }
}
module.exports={restore};
