<template>
  <div class="bonus-page">
    <div class="heading"><div><h2>销售红包发放明细</h2><p>按销售归档政策奖励主销售，线下微信发放后登记，费用由产品端承担。</p></div><el-button @click="load">刷新</el-button></div>
    <el-tabs v-model="tab" @tab-change="reset"><el-tab-pane label="待发红包" name="pending" /><el-tab-pane label="已发红包" name="paid" /></el-tabs>
    <div class="filters">
      <el-input v-model="keyword" placeholder="订单号、商品、PN、SN或主销售" clearable @keyup.enter="reset" style="width:320px" />
      <el-checkbox v-if="tab==='paid'" v-model="recoveryOnly" @change="reset">只看待追回</el-checkbox>
      <el-button @click="reset">查询</el-button>
      <el-button v-if="tab==='pending'" type="primary" :disabled="!selected.length" @click="openRegister(selected)">批量登记已发放（{{ selected.length }}）</el-button>
    </div>
    <el-table ref="table" :data="rows" v-loading="loading" row-key="award_id" @selection-change="selected=$event" border stripe>
      <el-table-column v-if="tab==='pending'" type="selection" width="48" :selectable="row=>row.can_register" />
      <el-table-column prop="order_no" label="销售订单" min-width="195" />
      <el-table-column label="奖励机器" min-width="210"><template #default="{row}"><strong>{{ row.product_name }}</strong><div class="muted">{{ row.pn_code }}</div><div class="sn">SN：{{ row.sn_code }}</div></template></el-table-column>
      <el-table-column prop="staff_name" label="主销售" width="100" />
      <el-table-column label="红包金额" width="110" align="right"><template #default="{row}"><strong class="amount">¥{{ money(row.amount) }}</strong></template></el-table-column>
      <el-table-column label="归档时间" width="165"><template #default="{row}">{{ dateTime(row.archive_time) }}</template></el-table-column>
      <el-table-column label="发放状态" width="115"><template #default="{row}"><el-tag :type="row.status==='recovery_pending'?'danger':row.status==='paid'?'success':'info'">{{ states[row.status] || row.status }}</el-tag></template></el-table-column>
      <template v-if="tab==='paid'">
        <el-table-column label="线下发放" min-width="145"><template #default="{row}">{{ row.payer_name }}<div class="muted">{{ row.paid_date }}</div></template></el-table-column>
        <el-table-column label="报销进度" min-width="190"><template #default="{row}">{{ expenseStates[row.expense_status] || row.expense_status || '待生成' }}<div class="muted">{{ row.expense_no }}</div></template></el-table-column>
        <el-table-column label="已追回" width="100" align="right"><template #default="{row}">¥{{ money(row.recovered_amount) }}</template></el-table-column>
      </template>
      <el-table-column label="操作" min-width="185" fixed="right"><template #default="{row}">
        <el-button v-if="row.can_register" link type="primary" @click="openRegister([row])">登记已发放</el-button>
        <el-button v-if="row.expense_id && ['draft','withdrawn','rejected'].includes(row.expense_status)" link type="primary" @click="openExpense(row.expense_id)">填写报销</el-button>
        <el-button v-if="row.can_rebuild" link type="primary" @click="rebuild(row)">续办报销</el-button>
        <el-button v-if="row.can_recover" link type="danger" @click="openRecovery(row)">登记追回</el-button>
      </template></el-table-column>
      <template #empty>当前条件下暂无红包记录</template>
    </el-table>
    <el-pagination v-model:current-page="page" :total="total" :page-size="20" layout="total, prev, pager, next" @current-change="load" />

    <el-dialog v-model="visible" :title="recovering ? '登记实际追回红包' : '登记微信已发放红包'" width="1100px" :close-on-click-modal="false" :before-close="closeDialog">
      <el-alert :title="recovering ? '仅在实际收回款项后登记；已提交报销须先按原流程撤回处理。' : '请先通过微信实际发给下列主销售。确认登记后按来源门店生成报销草稿，报销收款人为你本人。'" type="info" :closable="false" />
      <el-table :data="chosen" size="small" max-height="220"><el-table-column prop="sn_code" label="SN" /><el-table-column prop="staff_name" label="主销售" /><el-table-column prop="amount" label="原红包金额" /></el-table>
      <el-form label-width="100px" class="payment-form">
        <el-form-item :label="recovering ? '实际追回日期' : '实际发放日期'" required><el-date-picker v-model="form.date" value-format="YYYY-MM-DD" :disabled-date="future" /></el-form-item>
        <template v-if="recovering"><el-form-item label="追回金额" required><el-input-number v-model="form.amount" :precision="2" :min="0.01" /></el-form-item><el-form-item label="款项归还至"><el-tag>{{ form.destination==='company'?'公司（原报销已付款）':'垫付人（原报销未付款）' }}</el-tag></el-form-item></template>
        <el-form-item label="转账凭证" required><div><input type="file" accept=".jpg,.jpeg,.png,.webp,.pdf,.xlsx,.xls" multiple :disabled="busy || uploading" @change="upload" /><div v-for="(file,index) in form.proofs" :key="file.url" class="proof">{{ file.name }} <el-button link :disabled="busy" @click="form.proofs.splice(index,1)">移除</el-button></div><span v-if="uploading">上传中…</span></div></el-form-item>
      </el-form>
      <template #footer><el-button :disabled="busy || uploading" @click="visible=false">取消</el-button><el-button type="primary" :loading="busy" :disabled="uploading" @click="submit">{{ recovering?'确认登记实际追回':'确认已发放并生成报销草稿' }}</el-button></template>
    </el-dialog>
  </div>
</template>
<script setup>
import {ref,reactive,onMounted} from 'vue'
import {useRouter} from 'vue-router'
import {ElMessage,ElMessageBox} from 'element-plus'
import api from '../api'
const router=useRouter(),tab=ref('pending'),keyword=ref(''),recoveryOnly=ref(false),rows=ref([]),selected=ref([]),table=ref(),loading=ref(false),page=ref(1),total=ref(0)
const visible=ref(false),recovering=ref(false),chosen=ref([]),busy=ref(false),uploading=ref(false)
const today=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'}).format(new Date())
const form=reactive({date:today(),proofs:[],amount:0,destination:'payer',requestKey:''})
const states={pending:'待发放',needs_review:'主销售待核对',paused:'退货处理中',cancelled:'已取消',paid:'已发放',recovery_pending:'待追回',recovered:'已追回'}
const expenseStates={draft:'报销草稿',pending_approval:'审批中',processing:'处理中',rejected:'已驳回',withdrawn:'已撤回',pending_payment:'待付款',approved:'已审批',paid:'已报销',deleted:'原草稿已删除',partial_paid:'部分付款'}
const money=value=>Number(value || 0).toFixed(2)
const dateTime=value=>value ? new Date(value).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}) : '-'
const future=value=>value.getTime()>Date.now()
let request=0
async function load(){const id=++request;loading.value=true;selected.value=[];table.value?.clearSelection();try{const res=await api.getSnBonus({tab:tab.value,keyword:keyword.value,recoveryOnly:recoveryOnly.value?'1':'',page:page.value,pageSize:20});if(id!==request)return;rows.value=res.data.list;total.value=res.data.pagination.total}catch(e){if(id===request){rows.value=[];total.value=0;ElMessage.error(e.response?.data?.message || '加载红包失败')}}finally{if(id===request)loading.value=false}}
function reset(){page.value=1;load()}
function setup(items,recovery){chosen.value=items;recovering.value=recovery;Object.assign(form,{date:today(),proofs:[],amount:undefined,destination:'payer',requestKey:crypto.randomUUID()});visible.value=true}
function openRegister(items){setup(items,false)}
function openRecovery(row){setup([row],true);form.amount=Number(row.amount)-Number(row.recovered_amount);form.destination=row.expense_status==='paid' || Number(row.reimbursement_paid)>=Number(row.amount)?'company':'payer'}
function closeDialog(done){if(!busy.value && !uploading.value)done()}
async function upload(event){uploading.value=true;try{for(const file of event.target.files){const res=await api.uploadFile(file,'sn-sales-bonus-proof');const url=res.data?.fileId || res.data?.url;if(!url)throw new Error('未返回附件地址');form.proofs.push({url,name:file.name,size:file.size})}}catch(e){ElMessage.error(e.response?.data?.message || e.message || '上传失败')}finally{uploading.value=false;event.target.value=''}}
const openExpense=id=>router.push({path:'/finance/expense',query:{view:'my',expenseId:id}})
async function rebuild(row){try{const res=await api.rebuildSnBonusExpense(row.batch_id);openExpense(res.data.expenseId)}catch(e){ElMessage.error(e.response?.data?.message || '续办失败')}}
async function submit(){if(busy.value || uploading.value)return;if(!form.date || !form.proofs.length)return ElMessage.warning('请填写实际日期并上传转账凭证');busy.value=true;try{if(recovering.value){await api.recoverSnBonus(chosen.value[0].award_id,{requestKey:form.requestKey,recoveryDate:form.date,amount:form.amount,destination:form.destination,proofUrls:form.proofs});ElMessage.success('实际追回已登记')}else{const res=await api.registerSnBonus({requestKey:form.requestKey,paidDate:form.date,awardIds:chosen.value.map(r=>r.award_id),proofUrls:form.proofs});ElMessage.success('已登记并生成报销草稿');if(res.data.length===1){visible.value=false;await load();await ElMessageBox.confirm('是否现在补充报销内容？','报销草稿已生成',{confirmButtonText:'填写报销',cancelButtonText:'稍后办理'}).then(()=>openExpense(res.data[0].expenseId)).catch(()=>{});return}}visible.value=false;await load()}catch(e){ElMessage.error(e.response?.data?.message || e.message || '操作失败，请核对后重试')}finally{busy.value=false}}
onMounted(load)
</script>
<style scoped>
.bonus-page{padding:24px;background:#fff;border-radius:12px}.heading{display:flex;justify-content:space-between;align-items:center;gap:20px}.heading h2{margin:0;font-size:22px}.heading p,.muted{color:#7a8591;font-size:12px}.heading p{margin:8px 0 20px;font-size:13px}.filters{display:flex;align-items:center;flex-wrap:wrap;gap:12px;margin:12px 0 20px}.amount{color:#c65a18;font-variant-numeric:tabular-nums}.sn{font-family:monospace;font-size:12px;margin-top:4px}.el-pagination{justify-content:flex-end;margin-top:20px}.payment-form{margin-top:20px}.proof{font-size:12px;word-break:break-all}
</style>
