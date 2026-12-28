const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../src/models');
const { assigned, salesApproval } = require('../src/modules/sales/refundDisplay');
const { approvalRow } = require('../src/modules/approval/depositRefundDetail');

test('仅当前节点或实际已办理人员可查看账号，申请人及取消、等待任务不放行',()=>{
  const task={assignee_staff_id:7,status:'pending',node_index:2,round_no:0};
  const instance={Tasks:[task],current_node_index:2,resubmit_count:0,status:'pending',applicant_staff_id:1};
  const user={staffId:'7'};
  assert.equal(assigned(instance,user),true);
  assert.equal(assigned(instance,{staffId:1}),false);
  instance.current_node_index=3;
  assert.equal(assigned(instance,user),false);
  for(const status of ['waiting','cancelled','approved','rejected']){
    task.status=status;
    assert.equal(assigned(instance,user),['approved','rejected'].includes(status));
  }
});

test('销售和定金指定账户按权限显示原文，保留前导零，不透传原始字段',async t=>{
  t.mock.method(M.DailyStatementDetail,'findOne',async()=>null);
  const info='开户行：测试银行；户名：测试；账号：001234567890';
  const record={toJSON:()=>({refund_method:'specified',refund_bank_info:info})};
  for (const full of [false,true]) {
    const sale=await salesApproval(record,full);
    const deposit=await approvalRow(record,full);
    for(const data of [sale,deposit]){
      assert.equal(data.refund_bank_info,undefined);
      assert.equal(JSON.stringify(data).includes(info),full);
      if(!full) assert.doesNotMatch(JSON.stringify(data),/00123456/);
    }
  }
});
test('原路退款只展示原收款，不回显旧账号，无来源不推算',async t=>{
  t.mock.method(M.OrderPayment,'findAll',async()=>[]);
  const data=await salesApproval({refund_method:'original',order_id:'1',refund_bank_info:'1234567890'},true);
  assert.equal(data.original_receipts,'未记录');
  assert.doesNotMatch(JSON.stringify(data),/1234567890/);
});
