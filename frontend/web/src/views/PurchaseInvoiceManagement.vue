<template>
  <div class="page-container">
    <div class="page-header">
      <h2>采购进项发票管理</h2>
      <div class="header-actions">
        <el-button @click="showQueue">票税与成本待核</el-button>
        <el-button type="success" :loading="candidateExporting" @click="exportCandidates">导出未登记发票</el-button>
        <el-tooltip content="Excel 税率填小数（13% 填 0.13）。同票各行票面信息一致，分摊合计须等于价税合计。">
          <el-button type="primary" :loading="importing" @click="invoiceFileInput?.click()">导入发票登记</el-button>
        </el-tooltip>
        <input ref="invoiceFileInput" type="file" accept=".xlsx,.xls" class="hidden-file-input" @change="importInvoiceFile" />
      </div>
    </div>

    <el-drawer v-model="queueVisible" title="票税与成本待核" size="78%">
      <el-date-picker type="month" v-model="queueMonth" value-format="YYYY-MM" :clearable="false" @change="showQueue"/>
      <el-button @click="showQueue" :loading="queueBusy">重新核对</el-button>
      <el-alert v-if="queueError" type="error" :title="queueError" :closable="false"/>
      <p>按采购建单月、费用归属月和产品结算月核对。</p>
      <p v-if="queueDaily">{{ queueDaily.day }} · 所选月份今日建单仍待核 {{ queueDaily.newPending }} 条，所选月采购待核 {{ queueDaily.purchaseIssues }} 单，今日核实费用 {{ queueDaily.confirmedExpenses }} 笔、补齐成本 {{ queueDaily.confirmedCosts }} 行。待核费用原单金额 {{ money(queueDaily.expenseAmount) }} 元，另有 {{ queueDaily.unknownCostLines }} 行成本或定价待核，未计入金额。</p>
      <el-table v-loading="queueBusy" :data="queueRows" empty-text="当前条件下没有待核记录" height="70vh">
        <el-table-column prop="entryNo" label="单号" width="205"/>
        <el-table-column prop="businessDate" label="日期" width="115"/>
        <el-table-column prop="reason" label="核实内容" min-width="190"/>
        <el-table-column prop="owner" label="责任岗位" width="120"/>
        <el-table-column prop="deadline" label="完成节点" width="120"/>
        <el-table-column label="后续处理" width="140"><template #default="{row}">
          <el-button v-if="row.expected" link type="primary" @click="openExpense(row)">登记费用实票</el-button>
          <span v-else>{{row.itemId?'按原销售行核价':'复核原凭据'}}</span>
        </template></el-table-column>
      </el-table>
    </el-drawer>
    <el-dialog v-model="proofVisible" title="核实整张费用发票" width="760px">
      <p>{{expenseProof.entryNo}} · 原单 ¥{{expenseProof.amount}} · {{expenseProof.invoiceType}}</p>
      <el-alert type="info" title="仅限单张发票，金额和票种须与原单一致。" :closable="false"/>
      <el-form label-width="105px" style="margin-top:16px">
        <el-form-item label="发票号码"><el-input v-model="expenseProof.invoiceNo" maxlength="64"/></el-form-item>
        <el-form-item label="开票日期"><el-date-picker v-model="expenseProof.invoiceDate" value-format="YYYY-MM-DD"/></el-form-item>
        <el-form-item label="价税合计"><el-input-number v-model="expenseProof.totalAmount" :precision="2" :min="0"/></el-form-item>
        <el-form-item label="税率（%）"><el-input-number v-model="expensePercent" :min="0" :max="100" :precision="2" :step="1"/></el-form-item>
        <el-form-item label="票面税额"><el-input-number v-model="expenseProof.actualTax" :min="0" :precision="2"/></el-form-item>
        <el-form-item label="核实依据"><el-input v-model="expenseProof.evidence" type="textarea" maxlength="512"/></el-form-item>
      </el-form>
      <template #footer><el-button @click="proofVisible=false">取消</el-button><el-button type="primary" :loading="proofBusy" @click="saveExpense">确认实票</el-button></template>
    </el-dialog>
    <el-row :gutter="12" class="summary">
      <el-col :span="8"><el-statistic title="应收票金额" :value="summary.receivable_amount || 0" prefix="¥" /></el-col>
      <el-col :span="8"><el-statistic title="未收票金额" :value="summary.unreceived_amount || 0" prefix="¥" /></el-col>
      <el-col :span="8"><el-statistic title="逾期未收" :value="summary.overdue_amount || 0" prefix="¥" /></el-col>
    </el-row>

    <el-tabs v-model="activeTab">
      <el-tab-pane label="待收票" name="pending">
        <el-form inline class="filters">
          <el-form-item label="经销商"><el-select v-model="filter.distributorId" clearable filterable style="width:200px"><el-option v-for="item in distributors" :key="item.distributor_id" :label="item.name" :value="item.distributor_id" /></el-select></el-form-item>
          <el-form-item label="供应商"><el-input v-model="filter.supplier" clearable /></el-form-item>
          <el-form-item label="付款日期"><el-date-picker v-model="filter.dateRange" type="daterange" value-format="YYYY-MM-DD" /></el-form-item>
          <el-form-item label="预警状态">
            <el-select v-model="filter.warning" clearable>
              <el-option label="正常" value="normal" />
              <el-option label="临期" value="near_due" />
              <el-option label="逾期" value="overdue" />
            </el-select>
          </el-form-item>
          <el-button type="primary" @click="loadCandidates">筛选</el-button>
          <el-button @click="resetFilter">重置</el-button>
          <el-button type="primary" :disabled="!selected.length" @click="openCreate(selected)">统一登记（{{ selected.length }}）</el-button>
          <span style="margin-left:12px">选中未收票合计 {{ selectionLoading ? '统计中…' : selectedAmount == null ? '不可用' : `¥${money(selectedAmount)}` }}</span>
        </el-form>
        <el-table :data="candidates" border stripe @selection-change="selectionChanged">
          <el-table-column type="selection" width="45" />
          <el-table-column prop="distributor_name" label="经销商" min-width="160" />
          <el-table-column prop="supplier_name" label="供应商" min-width="150" />
          <el-table-column label="结算单号" min-width="180">
            <template #default="{ row }"><el-button link type="primary" @click="openSettlementDetail(row)">{{ row.settlement_no || '-' }}</el-button></template>
          </el-table-column>
          <el-table-column prop="payment_time" label="付款时间" width="170" />
          <el-table-column label="付款金额" width="120"><template #default="{ row }">¥{{ money(row.paid_amount) }}</template></el-table-column>
          <el-table-column label="未收票" width="120"><template #default="{ row }">¥{{ money(row.remaining_amount) }}</template></el-table-column>
          <el-table-column label="状态" width="100">
            <template #header><el-tooltip content="按有效账户付款流水统计，付款后第 20 天临期，第 30 天逾期"><span>状态 ⓘ</span></el-tooltip></template>
            <template #default="{ row }"><el-tag :type="row.warning_status === 'overdue' ? 'danger' : row.warning_status === 'near_due' ? 'warning' : 'success'">{{ warningText(row.warning_status) }}</el-tag></template>
          </el-table-column>
          <el-table-column label="操作" width="90"><template #default="{ row }"><el-button link type="primary" @click="openCreate([row])">登记</el-button></template></el-table-column>
        </el-table>
      </el-tab-pane>

      <el-tab-pane label="已收发票" name="received">
        <div class="received-filters">
          <el-select v-model="invoiceFilter.distributorId" clearable filterable placeholder="全部经销商" style="width:200px"><el-option v-for="item in distributors" :key="item.distributor_id" :label="item.name" :value="item.distributor_id" /></el-select>
          <el-input v-model="invoiceFilter.keyword" clearable placeholder="供应商或发票号码" style="width:220px" @keyup.enter="loadInvoices" />
          <el-date-picker v-model="invoiceFilter.dateRange" type="daterange" value-format="YYYY-MM-DD" start-placeholder="开票开始日期" end-placeholder="开票结束日期" />
          <el-button type="primary" @click="loadInvoices">查询</el-button>
          <el-button @click="resetInvoiceFilter">重置</el-button>
          <el-button type="success" :loading="exporting" @click="exportInvoices">导出</el-button>
        </div>
        <el-table :data="invoices" border stripe>
          <el-table-column prop="distributor_name" label="经销商" min-width="160" />
          <el-table-column prop="supplier_name" label="供应商" min-width="150" />
          <el-table-column prop="invoice_numbers_text" label="发票号码" min-width="200" />
          <el-table-column prop="invoice_date" label="开票日期" width="120" />
          <el-table-column label="登记日期" width="120"><template #default="{ row }">{{ registerDate(row.create_time) }}</template></el-table-column>
          <el-table-column prop="invoice_type" label="票种" min-width="150" />
          <el-table-column label="税率" width="90"><template #default="{ row }">{{ taxRateText(row.tax_rate) }}</template></el-table-column>
          <el-table-column label="价税合计" width="120"><template #default="{ row }">¥{{ money(row.total_amount) }}</template></el-table-column>
          <el-table-column label="关联结算单" min-width="230">
            <template #default="{ row }">
              <div v-for="link in row.settlement_links || []" :key="`${row.invoice_id}-${link.settlement_id}`" class="settlement-link">
                <el-button link type="primary" @click="openSettlementDetail(link)">{{ link.settlement_no || '-' }}</el-button>
                <span>分摊 ¥{{ money(link.allocation_amount) }}</span>
              </div>
              <span v-if="!(row.settlement_links || []).length">-</span>
            </template>
          </el-table-column>
          <el-table-column prop="create_user" label="登记人" width="110" />
          <el-table-column label="操作" width="90" fixed="right"><template #default="{ row }"><el-button link type="warning" :loading="returningInvoiceId === row.invoice_id" :disabled="!!returningInvoiceId" @click="returnReceivedInvoice(row)">退回</el-button></template></el-table-column>
        </el-table>
      </el-tab-pane>
    </el-tabs>

    <el-dialog v-model="visible" title="登记进项发票" width="min(860px, 96vw)">
      <el-form :model="form" label-position="top" class="invoice-form" v-loading="initializing" :disabled="initializing">
        <div class="parties"><span>经销商　{{ dialogRows[0]?.distributor_name || '归属待核对' }}</span><span>供应商　{{ dialogRows[0]?.supplier_name || '—' }}</span></div>
        <el-row :gutter="12">
          <el-col :span="24"><el-form-item label="发票号码" required>
            <div style="width:100%">
              <div v-for="(_, index) in form.invoiceNumbers" :key="index" style="display:flex;gap:8px;margin-bottom:8px">
                <el-input v-model="form.invoiceNumbers[index]" maxlength="64" placeholder="输入发票号码" />
                <el-button v-if="form.invoiceNumbers.length > 1" @click="form.invoiceNumbers.splice(index, 1)">删除</el-button>
              </div>
              <el-tooltip content="仅添加开票日期、票种和税率相同的发票">
                <el-button :disabled="form.invoiceNumbers.length >= 100" @click="form.invoiceNumbers.push('')">添加发票号</el-button>
              </el-tooltip>
            </div>
          </el-form-item></el-col>
          <el-col :xs="24" :sm="8"><el-form-item label="开票日期" required><el-date-picker v-model="form.invoiceDate" value-format="YYYY-MM-DD" /></el-form-item></el-col>
          <el-col :xs="24" :sm="8"><el-form-item label="票种" required><el-radio-group v-model="form.invoiceType"><el-radio-button label="专票" /><el-radio-button label="普票" /></el-radio-group></el-form-item></el-col>
          <el-col :xs="24" :sm="8"><el-form-item label="税率（%）" required><el-input-number v-model="invoicePercent" :min="0" :max="100" :precision="2" :step="1" placeholder="例如 13" @change="previewAmounts(form.totalAmount == null)" /></el-form-item></el-col>
          <el-col :xs="24" :sm="12"><el-form-item label="价税合计" required><el-input-number v-model="form.totalAmount" :min="0" :precision="2" @change="previewAmounts(false)" /></el-form-item></el-col>
          <el-col :xs="24" :sm="12"><el-form-item label="票面税额" required><el-input-number v-model="form.actualTax" :min="0" :precision="2" @input="taxEdited = true" @change="taxEdited = true"/></el-form-item></el-col>
          <el-col :xs="24" :sm="12"><el-form-item label="不含税金额">{{ form.amountWithoutTax == null ? '待测算' : money(form.amountWithoutTax) }}</el-form-item></el-col>
          <el-col :xs="24" :sm="12"><el-form-item label="测算税额">{{ form.taxAmount == null ? '待测算' : money(form.taxAmount) }}</el-form-item></el-col>
        </el-row>
        <el-divider>本组关联付款</el-divider>
        <el-table :data="dialogRows" border>
          <el-table-column label="结算单" min-width="180">
            <template #default="{ row }"><el-button link type="primary" @click="openSettlementDetail(row)">{{ row.settlement_no || '-' }}</el-button></template>
          </el-table-column>
          <el-table-column label="可分摊" width="120"><template #default="{ row }">¥{{ money(row.remaining_amount) }}</template></el-table-column>
          <el-table-column label="本组分摊" width="180"><template #default="{ row }"><el-input-number v-model="amounts[row.payment_id]" :min="0" :max="Number(row.remaining_amount)" :precision="2" @change="previewAmounts(true)" /></template></el-table-column>
        </el-table>
      </el-form>
      <template #footer>
        <el-button @click="visible = false">取消</el-button>
        <el-button type="primary" :loading="saving" :disabled="initializing || previewLoading || form.taxAmount == null || form.actualTax == null" @click="save">保存并计入已收票</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="settlementDetailVisible" title="结算单采购明细" width="1100px">
      <el-skeleton v-if="settlementDetailLoading" :rows="6" animated />
      <template v-else-if="settlementDetail">
        <el-descriptions :column="2" border size="small">
          <el-descriptions-item label="结算单号">{{ settlementDetail.settlement_no || '-' }}</el-descriptions-item>
          <el-descriptions-item label="供应商">{{ settlementDetail.supplier_name || settlementDetail.payee_name || '-' }}</el-descriptions-item>
          <el-descriptions-item label="结算金额">¥{{ money(settlementDetail.total_amount) }}</el-descriptions-item>
          <el-descriptions-item label="已付金额">¥{{ money(settlementDetail.paid_amount) }}</el-descriptions-item>
          <el-descriptions-item label="结算状态">{{ settlementStatusText(settlementDetail.status) }}</el-descriptions-item>
          <el-descriptions-item label="付款状态">{{ paymentStatusText(settlementDetail.payment_status) }}</el-descriptions-item>
          <el-descriptions-item label="创建时间">{{ settlementDetail.create_time || '-' }}</el-descriptions-item>
          <el-descriptions-item label="备注">{{ settlementDetail.remark || '-' }}</el-descriptions-item>
        </el-descriptions>
        <h4 class="detail-title">本次结算的采购明细</h4>
        <el-table :data="settlementDetail.items || []" border stripe size="small">
          <el-table-column label="采购单号" min-width="170"><template #default="{ row }">{{ row.source_no || row.request_no || '-' }}</template></el-table-column>
          <el-table-column prop="product_name" label="采购商品" min-width="200" />
          <el-table-column label="数量" width="90"><template #default="{ row }">{{ quantity(row.quantity) }}</template></el-table-column>
          <el-table-column label="单价" width="110"><template #default="{ row }">{{ row.unit_price === null || row.unit_price === undefined ? '-' : `¥${money(row.unit_price)}` }}</template></el-table-column>
          <el-table-column label="结算金额" width="120"><template #default="{ row }">¥{{ money(row.amount) }}</template></el-table-column>
        </el-table>
      </template>
      <el-empty v-else description="暂无结算单明细" />
    </el-dialog>
  </div>
</template>

<script setup>
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import * as XLSX from 'xlsx'
import api from '../api'

const activeTab = ref('pending')
const candidates = ref([])
const invoices = ref([])
const summary = ref({})
const visible = ref(false)
const saving = ref(false)
const returningInvoiceId = ref('')
const exporting = ref(false)
const candidateExporting = ref(false)
const importing = ref(false)
const queueDaily=ref(null)
const queueVisible=ref(false), queueBusy=ref(false), queueError=ref(''), queueRows=ref([])
const queueMonth=ref(new Date(Date.now()+28800000).toISOString().slice(0,7))
const proofVisible=ref(false), expenseProof=ref({}),proofBusy=ref(false)
let queueSequence=0
async function showQueue(){
  const seq=++queueSequence
  queueVisible.value=true;queueBusy.value=true;queueError.value='';queueRows.value=[];queueDaily.value=null
  try{
    const res=await api.getEvidenceQueue({month:queueMonth.value})
    if(res.code!==0)throw Error(res.message)
    if(seq===queueSequence){queueRows.value=res.data.rows;queueDaily.value=res.data.daily}
  }catch(e){if(seq===queueSequence)queueError.value=e.response?.data?.message || e.message || '核对清单暂不可用'}
  finally{if(seq===queueSequence)queueBusy.value=false}
}
function openExpense(row){
  expenseProof.value={id:row.id,entryNo:row.entryNo,amount:row.amount,invoiceType:row.expected,invoiceNo:row.number||''}
  proofVisible.value=true
}
async function saveExpense(){
  if(proofBusy.value)return
  proofBusy.value=true
  try{
    const res=await api.registerExpenseEvidence(expenseProof.value.id,expenseProof.value)
    if(res.code!==0)throw Error(res.message)
    proofVisible.value=false;ElMessage.success('已独立登记实票');await showQueue()
  }catch(e){ElMessage.error(e.response?.data?.message || e.message || '登记失败')}
  finally{proofBusy.value=false}
}
const invoiceFileInput = ref(null)
const selected = ref([])
const distributors = ref([])
const selectedAmount = ref(0)
const selectionLoading = ref(false)
let selectionSequence = 0
const selectionChanged = async rows => {
  selected.value = rows
  const sequence = ++selectionSequence
  selectedAmount.value = null
  if (!rows.length) { selectedAmount.value = 0; selectionLoading.value = false; return }
  selectionLoading.value = true
  try {
    const response = await api.previewPurchaseInvoice({ paymentIds: rows.map(row => row.payment_id) })
    if (sequence !== selectionSequence) return
    if (response.code !== 0) throw new Error(response.message || '勾选金额统计失败')
    selectedAmount.value = response.data.selectedRemainingAmount
  } catch (error) {
    if (sequence === selectionSequence) ElMessage.error(error.response?.data?.message || error.message || '勾选金额统计失败')
  } finally { if (sequence === selectionSequence) selectionLoading.value = false }
}
const dialogRows = ref([])
const amounts = ref({})
const settlementDetailVisible = ref(false)
const settlementDetailLoading = ref(false)
const settlementDetail = ref(null)
const filter = reactive({ supplier: '', dateRange: [], warning: '', distributorId: '' })
const invoiceFilter = reactive({ keyword: '', dateRange: [], distributorId: '' })
const blank = () => ({ invoiceNumbers: [''], invoiceDate: '', invoiceType: '', actualTax:null, taxRate: null, amountWithoutTax: null, taxAmount: null, totalAmount: 0 })
const form = ref(blank())
function percentField(record) {
  return computed({
    get: () => record.value.taxRate == null ? null : Number((record.value.taxRate * 100).toFixed(2)),
    set: value => { record.value.taxRate = value == null ? null : Number((value / 100).toFixed(4)) }
  })
}
const invoicePercent = percentField(form)
const expensePercent = percentField(expenseProof)
const previewLoading = ref(false)
const initializing = ref(false)
const taxEdited = ref(false)
let previewSequence = 0
const currentAllocations = () => dialogRows.value.map(row => ({ paymentId: row.payment_id, amount: amounts.value[row.payment_id] || 0 }))
const previewAmounts = async (useAllocations = false) => {
  const sequence = ++previewSequence
  if (form.value.taxRate == null || (!useAllocations && form.value.totalAmount == null)) {
    previewLoading.value=false; form.value.taxAmount=null; form.value.amountWithoutTax=null; return
  }
  previewLoading.value = true
  try {
    const response = await api.previewPurchaseInvoice({ taxRate: form.value.taxRate,
      ...(useAllocations ? { allocations: currentAllocations() } : { totalAmount: form.value.totalAmount }) })
    if (sequence !== previewSequence) return
    if (response.code !== 0) throw new Error(response.message || '金额测算失败')
    form.value.amountWithoutTax = response.data.amountWithoutTax
    form.value.taxAmount = response.data.taxAmount
    if (useAllocations) form.value.totalAmount = response.data.totalAmount
    if (!taxEdited.value) form.value.actualTax = response.data.taxAmount
  } catch (error) {
    if (sequence !== previewSequence) return
    form.value.amountWithoutTax = null; form.value.taxAmount = null
    ElMessage.error(error.response?.data?.message || error.message || '金额测算失败')
  } finally { if (sequence === previewSequence) previewLoading.value = false }
}

const money = value => Number(value || 0).toFixed(2)
const registerDate = value => value ? new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(value)) : '-'
const quantity = value => Number.isFinite(Number(value)) ? String(Number(value)) : '-'
const taxRateText = value => value === null || value === undefined || value === '' ? '-' : `${Number((Number(value) * 100).toFixed(2))}%`
const warningText = value => ({ normal: '正常', near_due: '临期', overdue: '逾期' }[value] || '正常')
const settlementStatusText = value => ({ draft: '草稿', pending_approval: '待审批', confirmed: '待付款', voided: '已作废' }[value] || value || '-')
const paymentStatusText = value => ({ unpaid: '未付款', partial_paid: '部分付款', paid: '已付款' }[value] || value || '-')

const candidateParams = () => ({status:'open', supplierName:filter.supplier, distributorId:filter.distributorId, warning:filter.warning,
  ...(filter.dateRange?.length === 2 ? {startDate:filter.dateRange[0],endDate:filter.dateRange[1]} : {})})

const invoiceParams = () => ({
  ...(invoiceFilter.distributorId ? {distributorId:invoiceFilter.distributorId} : {}),
  ...(invoiceFilter.keyword ? { keyword: invoiceFilter.keyword } : {}),
  ...(invoiceFilter.dateRange?.length === 2 ? { startDate: invoiceFilter.dateRange[0], endDate: invoiceFilter.dateRange[1] } : {})
})

const loadCandidates = async () => {
  selectionChanged([])
  const response = await api.getPurchaseInvoiceCandidates(candidateParams())
  candidates.value = response.data?.list || []
  summary.value = response.data?.summary || {}
  distributors.value = response.data?.distributors || []
}
const loadInvoices = async () => {
  const response = await api.getPurchaseInvoices(invoiceParams())
  invoices.value = response.data?.list || []
}
const load = async () => Promise.all([loadCandidates(), loadInvoices()])
const returnReceivedInvoice = async row => {
  if (returningInvoiceId.value) return
  const result = await ElMessageBox.prompt(`整组退回发票 ${row.invoice_numbers_text || row.invoice_no}？本组全部关联付款分摊将恢复待收票，原付款日期保持。请填写退回原因。`, '退回已收发票', {
    inputType: 'textarea', confirmButtonText: '整张退回', cancelButtonText: '取消',
    inputValidator: value => !!String(value || '').trim() && String(value).trim().length <= 512 || '请填写退回原因，最多512字'
  }).catch(() => null)
  if (!result || returningInvoiceId.value) return
  returningInvoiceId.value = row.invoice_id
  try {
    const response = await api.returnPurchaseInvoice(row.invoice_id, result.value)
    if (response.code !== 0) throw new Error(response.message || '退回失败')
    selected.value = []
    await load()
    ElMessage.success(response.message || '整张发票已退回')
  } catch (error) { ElMessage.error(error.response?.data?.message || error.message || '退回失败') }
  finally { returningInvoiceId.value = '' }
}
const resetFilter = () => { Object.assign(filter, { supplier: '', dateRange: [], warning: '', distributorId:'' }); loadCandidates() }
const resetInvoiceFilter = () => { Object.assign(invoiceFilter, { keyword: '', dateRange: [], distributorId:'' }); loadInvoices() }

const openCreate = async rows => {
  if (!rows.length) return
  const first = rows[0]
  if (rows.some(row => String(row.distributor_id || '') !== String(first.distributor_id || '') || String(row.supplier_name || '') !== String(first.supplier_name || ''))) {
    ElMessage.warning('一张发票只能登记同一经销商、同一供应商的付款')
    return
  }
  const sequence = ++previewSequence
  initializing.value = true
  taxEdited.value = false
  previewLoading.value = false
  form.value = blank()
  dialogRows.value = [...rows]
  amounts.value = {}
  visible.value = true
  form.value.totalAmount = null
  try {
    const response = await api.previewPurchaseInvoice({
      paymentIds: rows.map(row => row.payment_id), registrationDefaults: true
    })
    if (sequence !== previewSequence) return
    const data = response.data?.registration
    if (response.code !== 0 || !data) throw new Error(response.message || '未取得登记信息，请刷新后重试')
    const { allocations, ...defaults } = data
    amounts.value = Object.fromEntries(allocations.map(item => [item.paymentId, item.amount]))
    dialogRows.value = dialogRows.value.map(row => ({ ...row, remaining_amount: amounts.value[row.payment_id] }))
    Object.assign(form.value, defaults, { actualTax: defaults.taxAmount ?? null })
  } catch (error) {
    if (sequence !== previewSequence) return
    visible.value = false
    ElMessage.error(error.response?.data?.message || error.message || '读取采购凭证失败')
  } finally {
    if (sequence === previewSequence) initializing.value = false
  }
}

const save = async () => {
  saving.value = true
  try {
    const response = await api.createPurchaseInvoice({ ...form.value, allocations: currentAllocations() })
    if (response.code !== 0) throw new Error(response.message || '登记失败')
    ElMessage.success('发票已登记')
    visible.value = false
    selected.value = []
    await load()
  } catch (error) {
    ElMessage.error(error.response?.data?.message || error.message || '发票登记失败')
  } finally {
    saving.value = false
  }
}

const openSettlementDetail = async row => {
  if (!row?.settlement_id) return ElMessage.warning('该记录未关联结算单')
  settlementDetail.value = null
  settlementDetailLoading.value = true
  settlementDetailVisible.value = true
  try {
    const response = await api.getSettlementDetail(row.settlement_id)
    if (response.code === 0) settlementDetail.value = response.data || null
    else ElMessage.error(response.message || '加载结算单明细失败')
  } catch (error) {
    settlementDetailVisible.value = false
    ElMessage.error(error.response?.data?.message || error.message || '加载结算单明细失败')
  } finally {
    settlementDetailLoading.value = false
  }
}

const exportInvoices = async () => {
  exporting.value = true
  try {
    await api.exportPurchaseInvoices(invoiceParams())
    ElMessage.success('采购进项发票导出成功')
  } catch (error) {
    ElMessage.error(error.response?.data?.message || '采购进项发票导出失败')
  } finally {
    exporting.value = false
  }
}

const exportCandidates = async () => {
  candidateExporting.value = true
  try {
    await api.exportPurchaseInvoiceCandidates(candidateParams())
    ElMessage.success('未登记发票清单导出成功')
  } catch (error) {
    ElMessage.error(error.response?.data?.message || '未登记发票清单导出失败')
  } finally {
    candidateExporting.value = false
  }
}

const importInvoiceFile = async event => {
  const file = event.target.files?.[0]
  event.target.value = ''
  if (!file) return
  importing.value = true
  try {
    const workbook = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: true })
    const worksheet = workbook.Sheets[workbook.SheetNames[0]]
    const rows = XLSX.utils.sheet_to_json(worksheet, { defval: '', raw: false, dateNF:'yyyy-mm-dd' })
    if (!rows.length) return ElMessage.warning('导入文件没有数据')
    const importRows = rows.map((row, index) => ({
      excelRow: index + 2,
      paymentId: row['付款流水ID'],
      supplierTaxNo: row['税号'],
      invoiceNo: row['发票号码'], invoiceDate:row['开票日期'],invoiceType:row['票种'],taxRate:row['税率（小数）'],
      totalAmount:row['价税合计'],actualTax:row['票面税额'],allocation:row['本次分摊']
    }))
    if (!importRows.length) return ElMessage.warning('请先在导出文件中填写税号和发票号码')
    const response = await api.importPurchaseInvoices(importRows)
    if (response.code !== 0) {
      const firstError = response.data?.errors?.[0]
      throw new Error(firstError ? `第${firstError.row || '-'}行：${firstError.message}` : response.message || '导入失败')
    }
    ElMessage.success(response.message || '发票导入登记成功')
    await load()
  } catch (error) {
    const firstError = error.response?.data?.data?.errors?.[0]
    ElMessage.error(firstError ? `第${firstError.row || '-'}行：${firstError.message}` : error.response?.data?.message || error.message || '发票导入失败')
  } finally {
    importing.value = false
  }
}

onMounted(() => load().catch(error => ElMessage.error(error.response?.data?.message || '采购发票数据加载失败')))
</script>

<style scoped>
.invoice-form :deep(.el-input-number), .invoice-form :deep(.el-date-editor.el-input){width:100%}
.invoice-form :deep(.el-form-item__label){white-space:nowrap}
.parties,.page-header,.header-actions,.received-filters{flex-wrap:wrap;gap:12px}
.parties{display:flex;justify-content:space-between;background:var(--el-fill-color-light);padding:12px 16px;margin-bottom:16px;border-radius:6px}
.header-actions .el-button+.el-button,.received-filters .el-button+.el-button{margin-left:0}
.page-header,.header-actions,.received-filters,.settlement-link{display:flex;align-items:center}.page-header{justify-content:space-between}.header-actions,.received-filters{gap:12px}.hidden-file-input{display:none}.summary{margin:16px 0}.filters{margin:16px 0 4px}.received-filters{margin:12px 0}.settlement-link{gap:8px}.detail-title{margin:18px 0 8px}
</style>
