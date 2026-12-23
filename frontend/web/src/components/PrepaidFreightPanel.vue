<template>
  <section class="prepaid-panel">
    <div class="prepaid-tools">
      <el-select v-model="accountId" filterable placeholder="选择预付账户" aria-label="预付账户">
        <el-option v-for="row in accounts" :key="row.account_id" :value="row.account_id" :label="row.account_name" />
      </el-select>
      <el-button @click="newAccount = true">新增账户</el-button>
      <el-button @click="loadAccounts">刷新余额</el-button>
    </div>
    <el-descriptions v-if="account" :column="3" border>
      <el-descriptions-item label="所属公司">{{ account.company_name }}</el-descriptions-item>
      <el-descriptions-item label="账面余额">{{ money(account.book_balance_cents) }}</el-descriptions-item>
      <el-descriptions-item label="最近平台确认余额">{{ money(account.last_platform_balance_cents) }}</el-descriptions-item>
    </el-descriptions>
    <el-tabs v-if="account" v-model="view">
      <el-tab-pane label="账户流水" name="entries">
        <el-table :data="entries" border>
          <el-table-column prop="business_date" label="发生日期" width="120" />
          <el-table-column label="流水类型" width="145"><template #default="{ row }">{{ entryLabel[row.entry_type] }}</template></el-table-column>
          <el-table-column label="金额" width="120"><template #default="{ row }">{{ money(row.signed_cents) }}</template></el-table-column>
          <el-table-column prop="source_id" label="来源凭证" min-width="180" />
          <el-table-column prop="reason" label="原因" min-width="140" />
        </el-table>
        <el-pagination v-model:current-page="page" :page-size="30" :total="entryTotal"
          layout="total, prev, pager, next" @current-change="loadEntries" />
      </el-tab-pane>
      <el-tab-pane label="账单导入与对账" name="bills">
        <div class="prepaid-tools">
          <el-date-picker v-model="bill.month" type="month" value-format="YYYY-MM" placeholder="账单月份" />
          <input type="file" accept=".xlsx,.csv" aria-label="快递平台账单" @change="readFile" />
        </div>
        <el-form inline>
          <el-form-item v-for="field in billFields" :key="field.key" :label="field.label">
            <el-input v-model.trim="bill.mapping[field.key]" placeholder="账单列名" />
          </el-form-item>
        </el-form>
        <div class="prepaid-tools">
          <el-button :loading="busy" @click="previewBill">预览账单</el-button>
          <el-button type="primary" :loading="busy" :disabled="!previewData" @click="saveBill">保存账单批次</el-button>
          <el-input v-model.trim="batchId" placeholder="账单批次 ID" aria-label="账单批次 ID" />
          <el-button :disabled="!batchId" @click="loadBill">查询批次</el-button>
        </div>
        <el-table :data="billRows" border max-height="460">
          <el-table-column prop="line_no" label="行号" width="75" />
          <el-table-column prop="express_no" label="快递单号" min-width="145" />
          <el-table-column prop="platform_transaction_id" label="平台交易号" min-width="145" />
          <el-table-column prop="business_date" label="账单日期" width="120" />
          <el-table-column label="金额" width="110"><template #default="{ row }">{{ money(row.signed_cents) }}</template></el-table-column>
          <el-table-column label="状态" width="100"><template #default="{ row }">{{ billLabel[row.status] }}</template></el-table-column>
          <el-table-column label="操作" width="130">
            <template #default="{ row }"><el-button v-if="savedBatch && row.status === 'pending'" link type="primary"
              :disabled="busy" @click="openConfirm(row)">确认对账</el-button></template>
          </el-table-column>
        </el-table>
      </el-tab-pane>
      <el-tab-pane label="账户月结" name="month">
        <div class="prepaid-tools">
          <el-date-picker v-model="month" type="month" value-format="YYYY-MM" placeholder="结账月份" />
          <el-button :disabled="!month" @click="loadMonth">核对期末</el-button>
        </div>
        <el-descriptions v-if="monthData" :column="3" border>
          <el-descriptions-item v-for="item in monthFields" :key="item.key" :label="item.label">
            {{ item.money ? money(monthData[item.key]) : monthData[item.key] }}
          </el-descriptions-item>
          <el-descriptions-item label="平台确认期末余额">{{ money(monthData.closed?.platform_cents) }}</el-descriptions-item>
        </el-descriptions>
        <el-table v-if="monthData" :data="monthSummary" border class="month-actions">
          <el-table-column label="归属单位" min-width="140"><template #default="{ row }">{{ row.store_name || row.attribution_unit_name || '待归属' }}</template></el-table-column>
          <el-table-column label="来源" width="120"><template #default="{ row }">{{ sourceLabels[row.source_type] || row.source_type }}</template></el-table-column>
          <el-table-column prop="row_count" label="运单笔数" width="90" />
          <el-table-column label="登记额" width="120"><template #default="{ row }">{{ money(row.recorded_cents) }}</template></el-table-column>
          <el-table-column label="平台实结" width="120"><template #default="{ row }">{{ money(row.actual_cents) }}</template></el-table-column>
          <el-table-column label="对账差异" width="120"><template #default="{ row }">{{ money(row.difference_cents) }}</template></el-table-column>
        </el-table>
        <div v-if="monthData && !monthData.closed" class="prepaid-tools month-actions">
          <el-input v-model.trim="closeForm.platformBalance" placeholder="平台期末余额（元）" aria-label="平台期末余额" />
          <el-input v-model.trim="closeForm.evidence" placeholder="平台余额凭证" aria-label="平台余额凭证" />
          <el-button type="primary" :loading="busy" @click="closeMonth">确认账户月结</el-button>
          <el-switch v-model="exceptionEnabled" active-text="申请例外结账" />
          <template v-if="exceptionEnabled">
            <el-input v-model.trim="closeForm.exceptionReason" placeholder="异常原因" aria-label="异常原因" />
            <el-input v-model.trim="closeForm.followUp" placeholder="后续处理责任和计划" aria-label="后续处理责任和计划" />
          </template>
        </div>
        <div v-else-if="monthData?.closed" class="prepaid-tools month-actions">
          <el-button plain :loading="busy" @click="reopenMonth">授权反结账</el-button>
        </div>
      </el-tab-pane>
    </el-tabs>
    <el-dialog v-model="newAccount" title="新建预付账户" width="min(520px, 94vw)">
      <el-form label-width="130px">
        <el-form-item v-for="field in accountFields" :key="field.key" :label="field.label">
          <el-input v-model.trim="accountForm[field.key]" />
        </el-form-item>
        <el-form-item label="配送平台">
          <el-select v-model="accountForm.platformId">
            <el-option v-for="row in platforms" :key="row.platform_id" :label="row.platform_name" :value="row.platform_id" />
          </el-select>
        </el-form-item>
        <el-form-item label="期初日期">
          <el-date-picker v-model="accountForm.openingDate" value-format="YYYY-MM-DD" />
        </el-form-item>
      </el-form>
      <template #footer><el-button type="primary" :loading="busy" @click="saveAccount">建立账户</el-button></template>
    </el-dialog>
    <el-dialog v-model="confirmVisible" title="确认账单明细" width="min(520px, 94vw)">
      <el-form label-width="125px">
        <el-form-item label="指定运费记录"><el-input v-model.trim="confirmation.freightId" placeholder="有歧义或追加收费时填写运费 ID" /></el-form-item>
        <el-form-item label="确认差额"><el-checkbox v-model="confirmation.acceptDifference">核实金额差异或后续收费、退款</el-checkbox></el-form-item>
        <el-form-item v-if="confirmation.acceptDifference" label="差额原因"><el-input v-model.trim="confirmation.reason" /></el-form-item>
      </el-form>
      <template #footer><el-button type="primary" :loading="busy" @click="confirmBill">确认对账</el-button></template>
    </el-dialog>
  </section>
</template>

<script setup>
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import api from '../api'

defineProps({ platforms: { type: Array, default: () => [] } })
const accounts = ref([])
const accountId = ref('')
const account = computed(() => accounts.value.find(row => row.account_id === accountId.value))
const view = ref('entries')
const entries = ref([])
const entryTotal = ref(0)
const page = ref(1)
const busy = ref(false)
const newAccount = ref(false)
const confirmVisible = ref(false)
const accountForm = reactive({})
const bill = reactive({ month: '', fileName: '', content: '', mapping: {} })
const previewData = ref(null)
const billRows = ref([])
const batchId = ref('')
const savedBatch = ref('')
const confirmation = reactive({})
const month = ref('')
const monthData = ref(null)
const monthSummary = ref([])
const closeForm = reactive({})
const exceptionEnabled = ref(false)
const accountFields = [
  { key: 'distributorId', label: '经销商 ID' }, { key: 'companyName', label: '所属公司' },
  { key: 'accountName', label: '账户名称' }, { key: 'rechargeAccount', label: '充值账号' },
  { key: 'openingAmount', label: '期初余额（元）' }, { key: 'openingEvidence', label: '期初确认依据' }
]
const billFields = [
  { key: 'transactionId', label: '平台交易号' }, { key: 'expressNo', label: '快递单号' },
  { key: 'amount', label: '金额（元）' }, { key: 'date', label: '发生日期' }
]
const monthFields = [
  { key: 'openingCents', label: '期初余额', money: true }, { key: 'rechargeCents', label: '本月充值', money: true },
  { key: 'consumptionCents', label: '本月消费', money: true }, { key: 'adjustmentCents', label: '退款及调整', money: true },
  { key: 'bookCents', label: '账面期末余额', money: true }, { key: 'unmatchedCount', label: '未匹配运费' },
  { key: 'unclaimedCount', label: '未认领运费' }, { key: 'unresolvedBillCount', label: '未处理账单行' }
]
const entryLabel = { recharge: '充值', consumption: '消费', consumption_refund: '消费退款',
  recharge_refund: '充值退款', adjustment: '余额调整', reconciliation_adjustment: '对账差额' }
const billLabel = { pending: '待对账', invalid: '异常', confirmed: '已确认', duplicate: '重复' }
const sourceLabels = { sales_order: '销售订单', independent: '独立运费', platform_bill: '平台账单' }
const money = cents => cents == null ? '—' : `¥${(Number(cents) / 100).toFixed(2)}`

async function run(action) {
  if (busy.value) return
  busy.value = true
  try { await action() } finally { busy.value = false }
}

async function loadAccounts() {
  accounts.value = (await api.getPrepaidExpenseAccounts()).data || []
  if (!account.value) accountId.value = accounts.value[0]?.account_id || ''
}

async function loadEntries() {
  const id = accountId.value
  if (!id) return
  const { data } = await api.getPrepaidExpenseEntries(id, { page: page.value, pageSize: 30 })
  if (accountId.value !== id) return
  entries.value = data.list
  entryTotal.value = data.total
}

function saveAccount() {
  return run(async () => {
    const response = await api.createPrepaidExpenseAccount(accountForm)
    newAccount.value = false
    await loadAccounts()
    accountId.value = response.data.accountId
    ElMessage.success('预付账户已建立')
  })
}

function readFile(event) {
  const file = event.target.files?.[0]
  bill.content = ''
  bill.fileName = file?.name || ''
  if (!file) return
  if (file.size > 2_200_000) return ElMessage.error('请选择 2.2 MB 以内的账单文件')
  const reader = new FileReader()
  reader.onload = () => {
    if (event.target.files?.[0] === file) bill.content = String(reader.result).split(',')[1] || ''
  }
  reader.readAsDataURL(file)
}

function previewBill() {
  return run(async () => {
    if (!bill.content || !bill.month) return ElMessage.warning('请选择账单文件和月份')
    const { data } = await api.previewFreightBill(accountId.value, bill)
    previewData.value = data
    savedBatch.value = ''
    billRows.value = data.lines.map(row => ({
      line_no: row.lineNo, express_no: row.expressNo, business_date: row.date, signed_cents: row.cents,
      platform_transaction_id: row.transactionId, status: row.status
    }))
  })
}

function saveBill() {
  return run(async () => {
    const { data } = await api.importFreightBill(accountId.value, { ...bill, previewKey: previewData.value.previewKey })
    batchId.value = data.batchId
    previewData.value = null
    await loadBill()
  })
}

async function loadBill() {
  const id = accountId.value
  const batch = batchId.value
  const { data } = await api.getFreightBill(id, batch)
  if (id !== accountId.value || batch !== batchId.value) return
  savedBatch.value = batch
  billRows.value = data
}

function openConfirm(row) {
  Object.assign(confirmation, { line: row.line_no, freightId: '', acceptDifference: false, reason: '' })
  confirmVisible.value = true
}

function confirmBill() {
  return run(async () => {
    const { data } = await api.confirmFreightBillLine(accountId.value, savedBatch.value, confirmation.line, confirmation)
    if (data.approvalPending) ElMessage.info(`差额审核 ${data.approvalNo} 已提交，审核通过后请再次确认对账`)
    confirmVisible.value = false
    await Promise.all([loadBill(), loadAccounts(), loadEntries()])
  })
}

async function loadMonth() {
  const id = accountId.value
  const period = month.value
  const [snapshot, summary] = await Promise.all([api.getFreightMonth(id, period), api.getFreightMonthSummary(id, period)])
  if (id === accountId.value && period === month.value) {
    monthData.value = snapshot.data
    monthSummary.value = summary.data
  }
}

function closeMonth() {
  return run(async () => {
    await ElMessageBox.confirm(`确认关闭 ${account.value.account_name} 的 ${month.value} 月份？`, '账户月结')
    const { data } = await api.closeFreightMonth(accountId.value, month.value, exceptionEnabled.value
      ? closeForm : { platformBalance: closeForm.platformBalance, evidence: closeForm.evidence })
    if (data.approvalPending) ElMessage.info(`例外结账审批 ${data.approvalNo} 已提交，审批通过后请再次确认月结`)
    await Promise.all([loadAccounts(), loadMonth()])
  })
}

function reopenMonth() {
  return run(async () => {
    const { value } = await ElMessageBox.prompt('填写重新打开最近已结月份的原因', '账户反结账', {
      inputValidator: value => !!value?.trim() || '请填写原因'
    })
    await api.reopenFreightMonth(accountId.value, month.value, { reason: value })
    await loadMonth()
  })
}

watch([() => bill.month, () => bill.content, () => bill.mapping], () => { previewData.value = null }, { deep: true })
watch(month, () => { monthData.value = null })
watch(accountId, () => {
  page.value = 1
  entries.value = []
  entryTotal.value = 0
  billRows.value = []
  batchId.value = ''
  savedBatch.value = ''
  previewData.value = null
  monthData.value = null
  loadEntries()
})
onMounted(loadAccounts)
</script>

<style scoped>
.prepaid-panel { display: grid; gap: 12px; }
.prepaid-tools { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; margin-bottom: 10px; }
.prepaid-tools :deep(.el-input), .prepaid-tools :deep(.el-select) { width: 210px; max-width: 100%; }
.month-actions { margin-top: 12px; }
.el-pagination { justify-content: flex-end; margin-top: 10px; }
</style>
