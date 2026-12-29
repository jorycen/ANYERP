<template>
  <div class="section-header">
    <strong>待退款 {{ summary?.count ?? '—' }} 笔　¥{{ summary?.amount ?? '—' }}</strong>
    <span>已选 {{ picked.length }} 笔　¥{{ pickedTotal ?? '—' }}</span>
  </div>
  <div class="toolbar">
    <el-select v-model="filters.distributorId" placeholder="经销商" clearable filterable>
      <el-option v-for="item in distributors" :key="item.value" v-bind="item" />
    </el-select>
    <el-select v-model="filters.storeIds" multiple collapse-tags collapse-tags-tooltip placeholder="门店" clearable filterable>
      <el-option v-for="item in stores" :key="item.value" v-bind="item" />
    </el-select>
    <el-select v-model="filters.type" placeholder="退款类型" clearable>
      <el-option label="销售退款" value="sales"/><el-option label="定金退款" value="deposit"/>
    </el-select>
    <el-select v-model="filters.method" placeholder="退款去向" clearable>
      <el-option label="原路退回" value="original"/><el-option label="指定账户" value="specified"/>
    </el-select>
    <el-date-picker v-model="dates" type="daterange" value-format="YYYY-MM-DD" start-placeholder="审批完成起日" end-placeholder="审批完成止日" />
    <el-input v-model.trim="filters.number" placeholder="退款单号 / 原单号" clearable @keyup.enter="load"/>
    <el-input v-model.trim="filters.customer" placeholder="客户" clearable @keyup.enter="load"/>
    <el-input v-model.trim="filters.salesperson" placeholder="销售人" clearable @keyup.enter="load"/>
    <el-button @click="load" :loading="loading">查询</el-button>
    <el-button @click="reset">重置</el-button>
    <el-button type="primary" @click="download" :disabled="loading || !rows.length" :loading="exporting">导出付款清单</el-button>
    <el-button type="success" :disabled="loading || !summary" @click="openImport">导入付款结果</el-button>
  </div>
  <el-table :data="rows" v-loading="loading" stripe border row-key="key" @selection-change="selectRows">
    <el-table-column type="selection" width="48" />
    <el-table-column label="类型" width="110"><template #default="{ row }">{{ row.type === 'sales' ? '销售退款' : '定金退款' }}</template></el-table-column>
    <el-table-column label="退款单号" min-width="170">
      <template #default="{ row }"><el-button v-if="row.number" link type="primary" @click="openDetail(row, 'refund')">{{ row.number }}</el-button><span v-else>—</span></template>
    </el-table-column>
    <el-table-column label="原单号" min-width="170">
      <template #default="{ row }"><el-button v-if="row.original" link type="primary" @click="openDetail(row, 'original')">{{ row.original }}</el-button><span v-else>—</span></template>
    </el-table-column>
    <el-table-column prop="distributor" label="经销商" min-width="120"/>
    <el-table-column prop="store" label="门店" min-width="130"/>
    <el-table-column prop="customer" label="客户" min-width="110"/>
    <el-table-column label="销售人" min-width="100"><template #default="{ row }">{{ row.salesperson || '未记录' }}</template></el-table-column>
    <el-table-column label="退款发起时间" min-width="175"><template #default="{ row }">{{ formatTime(row.requestedAt) }}</template></el-table-column>
    <el-table-column label="审批完成时间" min-width="175"><template #default="{ row }">{{ formatTime(row.approvedAt) }}</template></el-table-column>
    <el-table-column label="退款去向" min-width="240"><template #default="{ row }">{{ row.method === 'original' ? '原路退回' : row.method === 'specified' ? row.destination || '指定账户' : '未记录' }}<div v-if="row.originalReceipts">原收款　{{ row.originalReceipts }}</div></template></el-table-column>
    <el-table-column prop="amount" label="待退款（元）" width="130" />
    <el-table-column label="操作" width="110" fixed="right"><template #default="{ row }"><el-button link type="primary" @click="open(row)">确认完成</el-button></template></el-table-column>
  </el-table>
  <el-dialog v-model="importVisible" title="导入付款结果" width="1100px" :close-on-click-modal="false"
    :show-close="!importing" :close-on-press-escape="!importing" destroy-on-close>
    <div class="toolbar">
      <el-select v-model="batchAccount" class="account" filterable placeholder="实际退款账户" :disabled="importing" @change="clearFile">
        <el-option v-for="a in batchAccounts" :key="a.account_id" :value="a.account_id" :label="a.account_name"/>
      </el-select>
      <input ref="upload" hidden type="file" accept=".xlsx" @change="readResults"/>
      <el-button :disabled="!batchAccount || importing" @click="upload.click()">选择 Excel</el-button>
      <span>{{ fileName }}</span>
    </div>
    <el-empty v-if="!preview" :image-size="58" description="仅保留同一账户已退款的行，在付款结果列填写“成功”"/>
    <template v-else>
      <div class="section-header">
        <strong>校验通过 {{ preview.summary.count }} 笔　¥{{ preview.summary.amount }}</strong>
        <el-tag :type="preview.errors ? 'danger' : 'success'">异常 {{ preview.errors }} 笔</el-tag>
      </div>
      <el-table :data="preview.rows" border stripe max-height="350">
        <el-table-column prop="line" label="行号" width="65"/>
        <el-table-column prop="number" label="退款单号" min-width="180"/>
        <el-table-column prop="customer" label="客户" min-width="100"/>
        <el-table-column label="退款去向" min-width="200"><template #default="{row}">{{ row.destination }}<div v-if="row.originalReceipts">原收款　{{ row.originalReceipts }}</div></template></el-table-column>
        <el-table-column prop="amount" label="退款金额" width="110" align="right"/>
        <el-table-column label="校验结果" min-width="190"><template #default="{row}">
          <el-text :type="row.error ? 'danger' : 'success'">{{ row.error || '通过' }}</el-text>
        </template></el-table-column>
      </el-table>
      <el-alert class="warning" type="warning" :closable="false" :title="preview.errors ? '本批未登记，请修正异常后重新导入。' : '请确认款项已实际退回。登记将生成负向日结，不会发起银行转账。'"/>
    </template>
    <template #footer>
      <el-button :disabled="importing" @click="importVisible=false">取消</el-button>
      <el-button type="primary" :loading="importing" :disabled="!preview || !!preview.errors" @click="confirmImport">确认登记退款</el-button>
    </template>
  </el-dialog>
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
          <el-descriptions-item v-if="documentDetail.originalReceipts" label="原收款方式及金额" :span="2">{{ documentDetail.originalReceipts }}</el-descriptions-item>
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
          <el-descriptions-item v-if="detailType === 'deposit' || documentDetail.paymentMethod" label="收款方式">{{ documentDetail.paymentMethod || '未记录' }}</el-descriptions-item>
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
  <el-dialog v-model="visible" title="确认客户退款已完成" width="760px" :close-on-click-modal="false" :show-close="!saving">
    <el-form v-if="selected" label-width="110px">
      <el-form-item label="退款单号">{{ selected.number }}</el-form-item>
      <el-form-item label="退款金额">¥{{ selected.amount }}</el-form-item>
      <el-form-item v-if="selected.originalReceipts" label="原收款方式">{{ selected.originalReceipts }}</el-form-item>
      <el-form-item v-else-if="selected.method === 'specified'" label="退款收款账户">{{ selected.destination || '未记录' }}</el-form-item>
      <el-form-item label="实际退款账户" required>
        <el-select v-model="accountId" filterable placeholder="请选择实际支出账户">
          <el-option v-for="account in accounts" :key="account.account_id" :value="account.account_id" :label="account.account_name" />
        </el-select>
      </el-form-item>
      <el-form-item v-if="selected.invoiceFollowup" label="票据跟进">{{ selected.invoiceFollowup }} · 在销售单或公司利润分析中独立核实</el-form-item>
    </el-form>
    <template #footer>
      <el-button :disabled="saving" @click="visible = false">取消</el-button>
      <el-button type="primary" :loading="saving" :disabled="!accountId" @click="complete">确认已退款</el-button>
    </template>
  </el-dialog>
</template>
<script setup>
import { computed, ref, onMounted } from 'vue'
import { ElMessage } from 'element-plus'
import api from '../api'
import * as XLSX from 'xlsx'

const rows = ref([]), accounts = ref([]), selected = ref(null)
const loading = ref(false), saving = ref(false), visible = ref(false)
const accountId = ref('')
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
const filters = ref({}), dates = ref([]), stores = ref([]), distributors = ref([])
const summary = ref(null), picked = ref([]), pickedTotal = ref(null), exporting = ref(false)
const importVisible = ref(false), importing = ref(false), preview = ref(null), batchAccounts = ref([])
const upload = ref(null), fileName = ref(''), batchAccount = ref('')
let applied = {}, selectionVersion = 0, loadVersion = 0, payload
function unwrap(result) {
  if (result.code !== 0) throw new Error(result.message)
  return result.data
}
function reset() {
  filters.value = {}
  dates.value = []
  load()
}
async function selectRows(items) {
  const version = ++selectionVersion
  picked.value = items.map(row => row.key)
  pickedTotal.value = items.length ? null : '0.00'
  if (!items.length) return
  try {
    const data = unwrap(await api.refundSelection({filters:applied, selected:picked.value}))
    if (version === selectionVersion) pickedTotal.value = data.amount
  } catch (e) {
    if (version === selectionVersion) ElMessage.error(e.message || '所选金额无法核对')
  }
}
async function load() {
  const version = ++loadVersion
  loading.value = true
  applied = {...filters.value, storeIds:[...(filters.value.storeIds || [])], start:dates.value?.[0], end:dates.value?.[1]}
  selectRows([])
  rows.value = []
  summary.value = null
  try {
    const data = unwrap(await api.queryRefundPayments({ filters:applied }))
    if (version !== loadVersion) return
    rows.value = data.rows
    summary.value = data.summary
    distributors.value = data.distributors
    stores.value = data.stores
    batchAccounts.value = data.accounts
  } catch (error) {
    if (version === loadVersion) ElMessage.error(error.message || '退款清单加载失败')
  } finally { if (version === loadVersion) loading.value = false }
}
async function download() {
  exporting.value = true
  try {
    const {data} = await api.exportRefundPayments({ filters:applied, selected:picked.value })
    const link = document.createElement('a')
    link.href = URL.createObjectURL(data)
    link.download = '客户退款付款清单.xlsx'
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 1000)
  } catch (e) {
    let message = '导出失败，请刷新清单后重试'
    try { message = JSON.parse(await e.response.data.text()).message || message } catch {}
    ElMessage.error(message)
  } finally { exporting.value = false }
}
function clearFile() {
  fileName.value = ''
  preview.value = null
  payload = null
}
function openImport() {
  clearFile()
  batchAccount.value = ''
  importVisible.value = true
}
async function readResults(event) {
  const file = event.target.files?.[0]
  if (!file) return
  event.target.value = ''
  clearFile()
  importing.value = true
  try {
    const book = XLSX.read(await file.arrayBuffer(), {type:'array'})
    const sheet = book.Sheets['客户退款']
    if (!sheet) throw new Error('请使用退款管理导出的付款清单')
    const lines = XLSX.utils.sheet_to_json(sheet, {defval:'', raw:true})
      .map(row => ({...row, excelLine:row.__rowNum__ + 1}))
    payload = { accountId:batchAccount.value, rows:lines }
    preview.value = unwrap(await api.previewRefundPayments(payload))
    fileName.value = file.name
  } catch (e) {
    ElMessage.error(e.message || '无法读取退款清单')
  } finally { importing.value = false }
}
async function confirmImport() {
  if (importing.value || !preview.value || preview.value.errors || !payload) return
  importing.value = true
  try {
    const data = unwrap(await api.confirmRefundPayments(payload))
    ElMessage.success('已登记 ' + data.count + ' 笔退款，合计 ¥' + data.amount)
    importVisible.value = false
    clearFile()
    await load()
  } catch (e) {
    clearFile()
    ElMessage.error(e.message || '请刷新核对退款状态')
  } finally { importing.value = false }
}
async function open(row) {
  selected.value = row
  accountId.value = ''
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
    const result = await api.completeCustomerRefund(selected.value.type, selected.value.id, { accountId: accountId.value })
    if (result.code !== 0) throw new Error(result.message)
    ElMessage.success(result.message)
    visible.value = false
    await load()
  } catch (error) { ElMessage.error(error.response?.data?.message || error.message || '退款确认失败') }
  finally { saving.value = false }
}
onMounted(load)
</script>
<style scoped>
.section-header,.toolbar { display:flex; align-items:center; gap:12px; flex-wrap:wrap; margin-bottom:16px }
.section-header { justify-content:space-between; font-weight:700; font-variant-numeric:tabular-nums }
.toolbar > .el-select,.toolbar > .el-input { width:155px }
.toolbar > .account { width:290px }
.toolbar :deep(.el-date-editor) { flex:0 1 310px; min-width:0 }
.toolbar .el-button + .el-button { margin-left:0 }
.warning { margin-top:14px }
</style>
