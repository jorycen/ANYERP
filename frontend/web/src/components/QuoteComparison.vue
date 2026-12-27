<template>
  <el-collapse v-model="importPanels" class="quote-import">
    <el-collapse-item name="import" title="导入二批报价">
      <div class="quote-toolbar">
        <el-select v-model="vendorId" placeholder="选择二批商" :disabled="saving" @change="resetImport">
          <el-option v-for="vendor in vendors" :key="vendor.id" :label="vendor.name" :value="vendor.id" />
        </el-select>
        <el-button :disabled="saving" @click="addingVendor = !addingVendor">新增二批商</el-button>
      </div>
      <div v-if="addingVendor" class="quote-toolbar">
        <el-input v-model="vendorName" maxlength="80" placeholder="二批商名称" :disabled="saving" />
        <el-checkbox v-model="plainUntaxed" :disabled="saving">裸价未税，H 为含税</el-checkbox>
        <el-button :loading="saving" :disabled="!vendorName.trim()" @click="addVendor">保存二批商</el-button>
      </div>
      <el-input v-model="quoteText" type="textarea" :rows="4" maxlength="20000" placeholder="输入或粘贴二批报价" :disabled="saving" @input="resetImport" />
      <el-button type="primary" :loading="saving" :disabled="!vendorId || !quoteText.trim()" @click="importQuotes">保存并分析</el-button>
      <el-alert v-if="importError" type="error" :title="importError" :closable="false" />
      <el-alert v-if="importResult" type="success" :title="`已保存，已匹配 ${importResult.matched} 条，待确认 ${importResult.pending} 条`" :closable="false" />
    </el-collapse-item>
  </el-collapse>
  <div class="quote-toolbar comparison-search">
    <el-input v-model="keyword" placeholder="搜索商品名称或 PN" clearable @keyup.enter="load(1)" />
    <el-radio-group v-model="purchaseDays" aria-label="门店成交统计周期" @change="load(1, true)">
      <el-radio-button v-for="n in [7, 30, 90]" :key="n" :label="n">近{{ n }}天</el-radio-button>
    </el-radio-group>
    <el-button type="primary" :loading="loading" @click="load(1)">查询</el-button>
  </div>
  <el-alert v-if="error" type="error" :title="error" :closable="false" />
  <el-table v-loading="loading" :data="rows" row-key="pn_id" empty-text="暂无可比价的商品">
    <el-table-column type="expand">
      <template #default="{ row }">
        <div class="quote-details">
          <p v-for="vendor in [row.jiahua, row.huiyi].filter(Boolean)" :key="vendor.vendor_code">
            {{ vendor.vendor_code === 'changhong' ? '佳华' : '汇一' }} · {{ vendor.price_type }} {{ money(vendor.price) }} · {{ vendor.source_file_name }} · {{ date(vendor.uploaded_at) }}
            <template v-if="vendor.vendor_code === 'tianjin'"> · 促销 {{ money(vendor.promo) }} · 代理 {{ money(vendor.agent) }}<template v-if="vendor.promo_until"> · 促销截至 {{ vendor.promo_until }}</template></template>
          </p>
          <p v-for="quote in row.details" :key="quote.id">
            {{ quote.vendor }} · 含税 {{ money(quote.taxed) }} · 未税 {{ money(quote.untaxed) }} · {{ date(quote.uploaded_at) }}<br>{{ quote.raw }}
          </p>
          <el-button v-if="row.details.length" size="small" @click="openHistory(row)">历史报价</el-button>
          <details v-if="row.layers.length">
            <summary>销售仓成本明细</summary>
            <p v-for="(layer, index) in row.layers" :key="index">门店 {{ layer.storeId }} · 批次 {{ layer.batch || '—' }} · 剩余 {{ layer.quantity }} · 单位成本 {{ money(layer.unitCost) }} · {{ layer.invoiceType || '票税待核实' }}</p>
          </details>
        </div>
      </template>
    </el-table-column>
    <el-table-column prop="name" label="商品" min-width="180" />
    <el-table-column prop="pn_code" label="PN" min-width="125" />
    <el-table-column label="我的提货价" min-width="125">
      <template #default="{ row }">{{ money(row.average) }}<div>{{ row.averageStatus }}</div></template>
    </el-table-column>
    <el-table-column label="佳华含税" min-width="115">
      <template #default="{ row }">{{ money(row.jiahua?.price) }}<div v-if="row.differences.jiahua !== null">较成本 {{ money(row.differences.jiahua) }}</div></template>
    </el-table-column>
    <el-table-column label="汇一含税" min-width="115">
      <template #default="{ row }">{{ money(row.huiyi?.price) }}<div>{{ row.huiyi?.price_type }}</div><div v-if="row.differences.huiyi !== null">较成本 {{ money(row.differences.huiyi) }}</div></template>
    </el-table-column>
    <el-table-column label="二批最低未税" min-width="125">
      <template #default="{ row }">{{ money(row.untaxed?.untaxed) }}<div>{{ row.untaxed?.vendor }}</div><div v-if="row.differences.untaxed != null">较成本 {{ money(row.differences.untaxed) }}</div></template>
    </el-table-column>
    <el-table-column label="二批最低含税" min-width="125">
      <template #default="{ row }">{{ money(row.taxed?.taxed) }}<div>{{ row.taxed?.vendor }}</div><div v-if="row.differences.taxed != null">较成本 {{ money(row.differences.taxed) }}</div></template>
    </el-table-column>
    <el-table-column :label="'门店成交 · 近' + purchaseDays + '天'" min-width="258">
      <template #default="{ row }">
        <span v-if="!row.purchases">成交数据不可用</span>
        <span v-else-if="!row.purchases.length">暂无成交</span>
        <button v-for="group in row.purchases" :key="group.tax" class="purchase-link" @click="openPurchases(row, group)">
          <strong>{{ group.tax }} · 最近 {{ money(group.latest) }}</strong>　明细 ›<br>
          最低 {{ money(group.minimum) }} · 均价 {{ money(group.average) }}
        </button>
      </template>
    </el-table-column>
  </el-table>
  <el-dialog v-model="purchaseOpen" :title="purchaseTitle" append-to-body width="min(980px, 94vw)">
    <p>按收货时间排列，数量已扣除完成退库。均价按净收货数量加权。</p>
    <el-table :data="purchaseDetails" max-height="460" row-key="itemId">
      <el-table-column prop="receivedAt" label="收货时间" width="170" />
      <el-table-column prop="store" label="收货门店" min-width="115" />
      <el-table-column prop="supplier" label="供应商" min-width="150" />
      <el-table-column prop="quantity" label="数量" align="right" width="70" />
      <el-table-column label="成交单价" align="right" width="110">
        <template #default="{ row }">{{ money(row.price) }}</template>
      </el-table-column>
      <el-table-column label="采购申请 / 入库单" min-width="200">
        <template #default="{ row }">{{ row.requestNo }}<div>{{ row.inboundNo }}</div></template>
      </el-table-column>
    </el-table>
  </el-dialog>
  <el-pagination v-if="total > size" :total="total" :page-size="size" :current-page="page" layout="prev, pager, next, total" @current-change="load" />
  <el-dialog v-model="historyOpen" :title="historyProduct?.name + ' · 二批历史报价'" append-to-body>
    <el-alert v-if="historyError" :title="historyError" type="error" :closable="false" />
    <div v-loading="historyLoading" class="quote-details">
      <p v-for="quote in historyRows" :key="quote.id">
        {{ quote.vendor }} · 含税 {{ money(quote.taxed) }} · 未税 {{ money(quote.untaxed) }} · {{ date(quote.uploaded_at) }}<br>{{ quote.raw }}
      </p>
    </div>
    <el-button :disabled="historyPage <= 1 || historyLoading" @click="loadHistory(historyPage - 1)">上一页</el-button>
    <el-button :disabled="!historyMore || historyLoading" @click="loadHistory(historyPage + 1)">下一页</el-button>
  </el-dialog>
</template>

<script setup>
import { onMounted, ref } from 'vue'
import api from '../api'

const keyword = ref('')
const purchaseDays = ref(30)
const purchaseOpen = ref(false)
const purchaseTitle = ref('')
const purchaseDetails = ref([])
function openPurchases(row, group) {
  purchaseTitle.value = row.pn_code + ' · 近' + purchaseDays.value + '天门店成交 · ' + group.tax
  purchaseDetails.value = group.details
  purchaseOpen.value = true
}
const rows = ref([])
const page = ref(1)
const size = ref(25)
const total = ref(0)
const loading = ref(false)
const error = ref('')
const historyOpen = ref(false)
const historyProduct = ref(null)
const historyRows = ref([])
const historyPage = ref(1)
const historyMore = ref(false)
const historyLoading = ref(false)
const historyError = ref('')
const money = value => value == null ? '—' : `¥${Number(value).toFixed(2)}`
const date = value => value ? new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }) : '—'

let comparisonRequest = 0
async function load(next, force = false) {
  if (loading.value && !force) return
  const request = ++comparisonRequest
  purchaseOpen.value = false
  rows.value = []
  loading.value = true
  error.value = ''
  try {
    const result = await api.getSecondaryQuoteComparison({ keyword: keyword.value, page: next, purchaseDays: purchaseDays.value })
    if (result.code !== 0) throw new Error(result.message || '比价查询失败')
    if (request !== comparisonRequest) return
    rows.value = result.data.rows
    page.value = result.data.page
    total.value = Number(result.data.total)
    size.value = result.data.size
  } catch (failure) {
    if (request !== comparisonRequest) return
    error.value = failure.response?.data?.message || failure.message
    rows.value = []
    total.value = 0
  } finally { if (request === comparisonRequest) loading.value = false }
}

function openHistory(product) {
  historyProduct.value = product
  historyRows.value = []
  historyOpen.value = true
  loadHistory(1)
}

async function loadHistory(next) {
  const pnId = historyProduct.value.pn_id
  historyLoading.value = true
  historyError.value = ''
  try {
    const result = await api.getSecondaryQuoteHistory({ pnId, page: next })
    if (result.code !== 0) throw new Error(result.message || '历史报价查询失败')
    if (historyProduct.value?.pn_id === pnId) {
      historyRows.value = result.data.rows
      historyPage.value = result.data.page
      historyMore.value = result.data.hasMore
    }
  } catch (failure) {
    historyError.value = failure.response?.data?.message || failure.message
  } finally { historyLoading.value = false }
}

const importPanels = ref([])
const vendors = ref([])
const vendorId = ref('')
const addingVendor = ref(false)
const vendorName = ref('')
const plainUntaxed = ref(false)
const quoteText = ref('')
const saving = ref(false)
const importError = ref('')
const importResult = ref(null)
let requestId

function resetImport() {
  requestId = undefined
  importResult.value = null
}

async function withImportStatus(action) {
  if (saving.value) return
  saving.value = true
  importError.value = ''
  try {
    await action()
  } catch (failure) {
    importError.value = failure.response?.data?.message || failure.message
  } finally {
    saving.value = false
  }
}

function readResult(result) {
  if (result.code !== 0) throw new Error(result.message || '二批报价操作失败')
  return result.data
}

function addVendor() {
  return withImportStatus(async () => {
    const name = vendorName.value.trim()
    vendors.value = readResult(await api.createSecondaryQuoteVendor({ name, plainUntaxed: plainUntaxed.value }))
    vendorId.value = vendors.value.find(vendor => vendor.name === name)?.id || ''
    addingVendor.value = false
    vendorName.value = ''
    plainUntaxed.value = false
    resetImport()
  })
}

function importQuotes() {
  return withImportStatus(async () => {
    requestId ||= `${Date.now()}-${Math.random().toString(36).slice(2)}`
    importResult.value = readResult(await api.saveSecondaryQuotes({ vendorId: vendorId.value, text: quoteText.value, requestId }))
    requestId = undefined
    quoteText.value = ''
    await load(1, true)
  })
}

onMounted(() => {
  load(1)
  withImportStatus(async () => {
    vendors.value = readResult(await api.getSecondaryQuoteVendors())
  })
})
</script>

<style scoped>
.quote-import { margin-bottom: 12px; }
.quote-import .el-textarea { margin-bottom: 8px; }
.quote-toolbar { display: flex; gap: 12px; margin-bottom: 12px; max-width: 420px; }
.quote-details { padding: 8px 24px; overflow-wrap: anywhere; }
.comparison-search { max-width: 700px; }
.comparison-search .el-radio-group { flex-shrink: 0; }
.purchase-link { display: block; text-align: left; font: inherit; border: none; background: none; cursor: pointer; color: #09658b; padding: 5px 0; }
.purchase-link:hover { text-decoration: underline; }
</style>
