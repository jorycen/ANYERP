<template>
  <el-dialog v-model="visible" :title="currentReturn ? '核实退货红票' : '核实销售实开票'" width="min(930px, 96vw)" append-to-body
    :close-on-click-modal="false" :close-on-press-escape="!saving" :show-close="!saving" @closed="clear">
    <div v-loading="loading" class="review">
      <el-alert v-if="error" :title="error" type="error" :closable="false" />
      <template v-if="data">
        <div class="top">
          <strong>{{ data.returnNo || data.orderNo }} · {{ data.period || '缺入账日' }}</strong>
          <el-tag>{{ data.status }}</el-tag>
          <el-button v-if="currentReturn" link type="primary" :disabled="saving" @click="switchTo(null)">查看原销售 {{ data.orderNo }}</el-button>
          <el-button v-else-if="origin.returnId" link type="primary" :disabled="saving" @click="switchTo(origin.returnId)">返回退货单</el-button>
        </div>
        <p>原单开票意向为 {{ data.intent || '未记录' }}，申请金额 {{ data.requested ?? '未记录' }} 元。这里只登记已核实的票面事实，不会向外开票、红冲或重复退款。</p>
        <el-table v-if="data.records.length" :data="data.records" border size="small" max-height="170">
          <el-table-column label="依据" width="110"><template #default="{row}">{{ types[row.kind] }}</template></el-table-column>
          <el-table-column prop="invoiceNo" label="实际票号" min-width="178" />
          <el-table-column prop="date" label="票面日期" width="110" />
          <el-table-column prop="amount" label="价税合计" width="100" />
          <el-table-column prop="tax" label="税额" width="90" />
          <el-table-column prop="evidence" label="核实依据" min-width="160" />
        </el-table>
        <el-alert v-if="data.blocked" :type="data.complete?'success':'warning'" :title="data.blocked" :closable="false" />
        <el-form v-else label-position="top" :disabled="saving">
          <el-form-item label="核实结果" required>
            <el-radio-group v-model="kind" @change="resetFields">
              <el-radio v-if="!currentReturn || data.blueOptions.length" :value="currentReturn?'red':'blue'">{{ currentReturn?'登记实际红票':'登记实际蓝票' }}</el-radio>
              <el-radio v-if="data.noInvoiceAllowed" :value="currentReturn?'not_required':'unissued'">{{ currentReturn?'已核实无需红冲，关闭待办':'已核实未开票' }}</el-radio>
            </el-radio-group>
          </el-form-item>
          <template v-if="kind==='blue' || kind==='red'">
            <el-form-item v-if="kind==='red'" label="本次冲回的原蓝票" required>
              <el-select v-model="form.blueId" @change="selectBlue">
                <el-option v-for="b in data.blueOptions" :key="b.id" :label="b.invoiceNo" :value="b.id" />
              </el-select>
            </el-form-item>
            <div class="fields">
              <el-form-item label="实际票号" required><el-input v-model.trim="form.invoiceNo" maxlength="128" /></el-form-item>
              <el-form-item label="票面日期" required><el-date-picker v-model="form.date" value-format="YYYY-MM-DD" /></el-form-item>
              <el-form-item label="价税合计（元）" required><el-input v-model.trim="form.amount" inputmode="decimal" /></el-form-item>
              <el-form-item label="总税额（元）" required><el-input v-model.trim="form.tax" inputmode="decimal" /></el-form-item>
            </div>
            <p>按实际票面逐行勾选，金额和税额填正向数值，零税率也须明确填写。上限只表示可登记余额。</p>
            <el-table :data="lines" border size="small">
              <el-table-column width="46"><template #default="{row}"><el-checkbox v-model="row.selected" :disabled="!row.cap" aria-label="登记本行" /></template></el-table-column>
              <el-table-column prop="name" label="原商品" min-width="160" />
              <el-table-column prop="itemId" label="原行" width="78" />
              <el-table-column prop="cap" label="登记上限" width="100" />
              <el-table-column label="本次含税额" width="138"><template #default="{row}"><el-input v-model.trim="row.amount" :disabled="!row.selected" /></template></el-table-column>
              <el-table-column label="税额" width="124"><template #default="{row}"><el-input v-model.trim="row.tax" :disabled="!row.selected" /></template></el-table-column>
              <el-table-column label="税率（%）" width="110"><template #default="{row}"><el-input v-model.trim="row.rate" :disabled="!row.selected || kind==='red'" /></template></el-table-column>
            </el-table>
            <el-form-item v-if="kind==='blue'" label="本单蓝票是否全部登记" required>
              <el-radio-group v-model="form.final"><el-radio :value="true">是，已核对完整</el-radio><el-radio :value="false">否，仍有其他票</el-radio></el-radio-group>
            </el-form-item>
          </template>
          <el-form-item v-if="kind" label="核实依据" required><el-input v-model.trim="evidence" maxlength="512" type="textarea" :rows="2" placeholder="说明已核查的票据、原销售行、未开票或无需红冲的依据" /></el-form-item>
        </el-form>
      </template>
    </div>
    <template #footer>
      <el-button :disabled="saving" @click="visible=false">关闭</el-button>
      <el-button v-if="error" :disabled="saving || loading" @click="switchTo(currentReturn)">重新读取</el-button>
      <el-button v-if="data && !data.blocked" type="primary" :disabled="!kind || evidence.length<2 || loading" :loading="saving" @click="submit">确认登记</el-button>
    </template>
  </el-dialog>
</template>
<script setup>
import { ref } from 'vue'
import { ElMessage } from 'element-plus'
import api from '../api'
const emit=defineEmits(['updated'])
const types={blue:'实际蓝票', red:'实际红票', unissued:'确认未开票', not_required:'无需红冲'}
const visible=ref(false),loading=ref(false),saving=ref(false),origin=ref({}),data=ref(null),currentReturn=ref(null)
const kind=ref(''),evidence=ref(''),error=ref(''),form=ref({}),lines=ref([])
let request=0
function clear(){request++;data.value=null;kind.value='';error.value='';loading.value=false}
function setLines(rows){ lines.value=rows.map(row=>({...row,selected:false,amount:'',tax:'',rate:row.rate??''})) }
function resetFields(){form.value={requestKey:crypto.randomUUID()};evidence.value='';setLines(kind.value==='blue'?data.value.lines:[])}
function selectBlue(id){setLines(data.value.blueOptions.find(b=>b.id===id)?.lines || [])}
async function switchTo(returnId){
  const seq=++request
  currentReturn.value=returnId
  error.value='';data.value=null;kind.value='';loading.value=true
  try{
    const {orderId,storeId}=origin.value
    const r=await api.getSalesInvoiceFacts(orderId,{storeId,returnId})
    if(seq===request) data.value=r.data
  }catch(e){if(seq===request) error.value=e.response?.data?.message || e.message || '读取票据失败'}
  finally{if(seq===request) loading.value=false}
}
function open(row){
  origin.value={orderId:row.source_order_id || row.orderId || row.order_id,storeId:row.storeId || row.store_id,returnId:row.returnId || row.return_id}
  visible.value=true
  switchTo(origin.value.returnId)
}
async function submit(){
  if(saving.value || !data.value || data.value.blocked) return
  saving.value=true;error.value=''
  try{
    const chosen=lines.value.filter(l=>l.selected).map(({itemId,amount,tax,rate})=>({itemId,amount,tax,rate}))
    const {storeId,orderId,token}=data.value
    const result=await api.registerSalesInvoiceFact(orderId,{...form.value,kind:kind.value,returnId:currentReturn.value,storeId,token,evidence:evidence.value,lines:chosen})
    ElMessage.success(result.message)
    emit('updated')
    await switchTo(currentReturn.value)
  }catch(e){error.value=e.response?.data?.message || e.message || '登记失败，请核对'}
  finally{saving.value=false}
}
defineExpose({open})
</script>
<style scoped>
.review{min-height:100px}.top{display:flex;align-items:center;gap:12px;flex-wrap:wrap}.fields{display:grid;grid-template-columns:1.2fr 1fr 1fr 1fr;gap:12px}.review p{line-height:1.6;color:var(--el-text-color-regular);font-size:13px}.review .el-table,.review .el-alert{margin:12px 0}.review :deep(.el-date-editor){width:100%}
@media(max-width:700px){.fields{grid-template-columns:1fr 1fr}}
</style>
