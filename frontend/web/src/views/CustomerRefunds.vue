<template>
  <el-table :data="rows" v-loading="loading" stripe>
    <el-table-column label="类型" width="110"><template #default="{ row }">{{ row.type === 'sales' ? '销售退款' : '定金退款' }}</template></el-table-column>
    <el-table-column label="退款单号" min-width="170">
      <template #default="{ row }"><el-button v-if="row.number" link type="primary" @click="openDetail(row, 'refund')">{{ row.number }}</el-button><span v-else>—</span></template>
    </el-table-column>
    <el-table-column label="原单号" min-width="170">
      <template #default="{ row }"><el-button v-if="row.original" link type="primary" @click="openDetail(row, 'original')">{{ row.original }}</el-button><span v-else>—</span></template>
    </el-table-column>
    <el-table-column prop="store" label="门店" />
    <el-table-column prop="customer" label="客户" />
    <el-table-column label="销售人" min-width="100"><template #default="{ row }">{{ row.salesperson || '未记录' }}</template></el-table-column>
    <el-table-column label="退款发起时间" min-width="175"><template #default="{ row }">{{ formatTime(row.requestedAt) }}</template></el-table-column>
    <el-table-column label="审批完成时间" min-width="175"><template #default="{ row }">{{ formatTime(row.approvedAt) }}</template></el-table-column>
    <el-table-column label="退款去向" min-width="160"><template #default="{ row }">{{ row.method === 'original' ? '原路退回' : row.method === 'specified' ? row.destination || '指定账户' : '未记录' }}</template></el-table-column>
    <el-table-column prop="amount" label="待退款（元）" width="130" />
    <el-table-column label="操作" width="110" fixed="right"><template #default="{ row }"><el-button link type="primary" @click="open(row)">确认完成</el-button></template></el-table-column>
  </el-table>
  <el-dialog v-model="detailVisible" :title="detailTitle" width="min(820px, 94vw)">
    <div v-if="detailLoading" v-loading="true" style="min-height: 100px" role="status" aria-label="正在加载单据" />
    <el-alert v-else-if="detailError" :title="detailError" type="error" :closable="false" show-icon />
    <template v-else-if="documentDetail">
      <el-descriptions :column="2" border>
        <el-descriptions-item label="单号">{{ documentDetail.number || '未记录' }}</el-descriptions-item>
        <el-descriptions-item label="状态">{{ documentStatus }}</el-descriptions-item>
        <el-descriptions-item label="门店">{{ documentDetail.store || '未记录' }}</el-descriptions-item>
        <el-descriptions-item label="客户">{{ documentDetail.customer || '未记录' }}</el-descriptions-item>
        <el-descriptions-item label="销售人">{{ documentDetail.salesperson || '未记录' }}</el-descriptions-item>
        <el-descriptions-item :label="detailKind === 'refund' ? '待退款金额' : '原单实收金额'">{{ documentDetail.amount == null ? '未记录' : '¥' + documentDetail.amount }}</el-descriptions-item>
        <template v-if="detailKind === 'refund'">
          <el-descriptions-item label="原单号">{{ documentDetail.original || '未记录' }}</el-descriptions-item>
          <el-descriptions-item label="退款发起人">{{ documentDetail.applicant || '未记录' }}</el-descriptions-item>
          <el-descriptions-item label="退款发起时间">{{ formatTime(documentDetail.requestedAt) }}</el-descriptions-item>
          <el-descriptions-item label="审批完成时间">{{ formatTime(documentDetail.approvedAt) }}</el-descriptions-item>
          <el-descriptions-item label="退款去向" :span="2">{{ documentDetail.destination || '未记录' }}</el-descriptions-item>
          <el-descriptions-item label="退款原因" :span="2">{{ documentDetail.reason || '未记录' }}</el-descriptions-item>
          <template v-if="documentDetail.refundPolicy">
            <el-descriptions-item label="原客户付款">¥{{ documentDetail.refundPolicy.receiptAmount }}</el-descriptions-item>
            <el-descriptions-item label="手续费">¥{{ documentDetail.refundPolicy.feeAmount }}</el-descriptions-item>
            <el-descriptions-item label="退款差额毛利">¥{{ documentDetail.refundPolicy.profitDifference }}</el-descriptions-item>
          </template>
        </template>
        <template v-else>
          <el-descriptions-item v-if="detailType === 'sales'" label="折扣金额">{{ documentDetail.discountAmount == null ? '未记录' : '¥' + documentDetail.discountAmount }}</el-descriptions-item>
          <el-descriptions-item label="开单时间">{{ formatTime(documentDetail.createdAt) }}</el-descriptions-item>
          <el-descriptions-item v-if="detailType === 'deposit'" label="收款方式">{{ documentDetail.paymentMethod || '未记录' }}</el-descriptions-item>
          <el-descriptions-item v-if="detailType === 'deposit'" label="预定商品" :span="2">{{ documentDetail.reservedProduct || '未记录' }}</el-descriptions-item>
          <el-descriptions-item label="备注" :span="2">{{ documentDetail.remark || '未记录' }}</el-descriptions-item>
        </template>
      </el-descriptions>
      <el-table v-if="documentDetail.items?.length" :data="documentDetail.items" style="margin-top: 16px">
        <el-table-column prop="product_name" label="商品" min-width="160" />
        <el-table-column prop="pn_code" label="PN" min-width="120" />
        <el-table-column prop="sn_code" label="SN" min-width="120" />
        <el-table-column prop="quantity" label="数量" width="65" />
        <el-table-column prop="subtotal" label="小计（元）" width="100" />
      </el-table>
    </template>
  </el-dialog>
  <el-dialog v-model="visible" title="确认客户退款已完成" width="480px" :close-on-click-modal="false" :show-close="!saving">
    <el-form v-if="selected" label-width="110px">
      <el-form-item label="退款单号">{{ selected.number }}</el-form-item>
      <el-form-item label="退款金额">¥{{ selected.amount }}</el-form-item>
      <el-form-item label="实际退款账户" required>
        <el-select v-model="accountId" filterable placeholder="请选择实际支出账户">
          <el-option v-for="account in accounts" :key="account.account_id" :value="account.account_id" :label="account.account_name" />
        </el-select>
      </el-form-item>
      <el-form-item v-if="selected.redInvoiceRequired" label="红字发票号码" required><el-input v-model.trim="redInvoiceNo" maxlength="128" /></el-form-item>
    </el-form>
    <template #footer>
      <el-button :disabled="saving" @click="visible = false">取消</el-button>
      <el-button type="primary" :loading="saving" :disabled="!accountId || (selected?.redInvoiceRequired && !redInvoiceNo)" @click="complete">确认已退款</el-button>
    </template>
  </el-dialog>
</template>
<script setup>
import { computed, ref, onMounted } from 'vue'
import { ElMessage } from 'element-plus'
import api from '../api'

const rows = ref([]), accounts = ref([]), selected = ref(null)
const loading = ref(false), saving = ref(false), visible = ref(false)
const accountId = ref(''), redInvoiceNo = ref('')
const detailVisible = ref(false), detailLoading = ref(false), detailError = ref('')
const detailType = ref(''), detailKind = ref(''), documentDetail = ref(null)
let detailRequest = 0
const detailTitle = computed(() => {
  const documentName = detailType.value === 'sales' ? '销售' : '定金'
  return detailKind.value === 'refund' ? documentName + '退款单详情' : '原' + documentName + '单详情'
})
const documentStatus = computed(() => {
  const status = documentDetail.value?.status
  const labels = detailType.value === 'sales'
    ? { completed: '已归档', archived: '已归档', returned: '已退单', return_pending: '退单审批中', return_rejected: '退单已拒绝', voided: '已作废' }
    : { available: '可使用', submitted: '已提交', archived: '已归档', redeemed: '已核销', refund_pending: '退款待付款', refunded: '已退款', voided: '已作废' }
  return labels[status] || status || '未记录'
})
const dateTime = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
})
function formatTime(value) {
  const date = value ? new Date(value) : null
  return date && Number.isFinite(date.getTime()) ? dateTime.format(date) : '未记录'
}
async function openDetail(row, kind) {
  const request = ++detailRequest
  detailType.value = row.type
  detailKind.value = kind
  documentDetail.value = null
  detailError.value = ''
  detailLoading.value = true
  detailVisible.value = true
  try {
    const result = await api.getCustomerRefundDetail(row.type, row.id)
    if (request !== detailRequest) return
    if (result.code !== 0) throw new Error(result.message)
    documentDetail.value = result.data?.[kind]
    if (!documentDetail.value) detailError.value = '关联单据未找到'
  } catch (error) {
    if (request === detailRequest) detailError.value = error.response?.data?.message || error.message || '单据详情加载失败'
  } finally {
    if (request === detailRequest) detailLoading.value = false
  }
}
async function load() {
  loading.value = true
  try {
    const result = await api.getCustomerRefunds()
    if (result.code !== 0) throw new Error(result.message)
    rows.value = result.data
  } catch (error) { ElMessage.error(error.response?.data?.message || error.message || '退款清单加载失败') }
  finally { loading.value = false }
}
async function open(row) {
  selected.value = row
  accountId.value = ''
  redInvoiceNo.value = ''
  accounts.value = []
  visible.value = true
  try {
    const result = await api.getSettlementAccountsBalance({ page: 1, pageSize: 200 })
    if (selected.value !== row) return
    accounts.value = (result.data?.list || []).filter(account => account.account_type === 'FUND' &&
      (!account.distributor_id || account.distributor_id === row.distributorId))
  } catch (error) { ElMessage.error(error.response?.data?.message || error.message || '付款账户加载失败') }
}
async function complete() {
  if (saving.value || !accountId.value) return
  saving.value = true
  try {
    const result = await api.completeCustomerRefund(selected.value.type, selected.value.id, { accountId: accountId.value, redInvoiceNo: redInvoiceNo.value })
    if (result.code !== 0) throw new Error(result.message)
    ElMessage.success(result.message)
    visible.value = false
    await load()
  } catch (error) { ElMessage.error(error.response?.data?.message || error.message || '退款确认失败') }
  finally { saving.value = false }
}
onMounted(load)
</script>
