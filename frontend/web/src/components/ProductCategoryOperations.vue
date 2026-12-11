<template>
  <div class="product-operations">
    <el-card v-loading="profitLoading">
      <template #header>
        <div class="section-heading"><strong>产品线经营分析</strong><el-date-picker v-model="month" type="month" value-format="YYYY-MM" placeholder="统计月份" :clearable="false" @change="loadProfit('')" /></div>
      </template>
      <el-alert v-if="profitError" :title="profitError" type="error" :closable="false" />
      <template v-if="profit">
        <div class="profit-grid">
          <div v-for="card in financialCards" :key="card.label" class="profit-tile">
            <span>{{ card.label }}</span>
            <strong>{{ card.value == null ? '待核算' : currency(card.value) }}</strong>
          </div>
          <div v-for="provider in providerCards" :key="provider.id" class="profit-tile">
            <span>{{ provider.name }}任务达成 · {{ profit.taskQuarter }}</span>
            <small v-if="!provider.report">无权限</small>
            <small v-for="row in provider.report?.rows || []" :key="row.category">
              {{ row.category }} {{ taskValue(row, row.actual) }} /
              {{ row.target == null ? '未配置' : taskValue(row, row.target) }}
              <b v-if="row.percentage != null">{{ row.percentage }}%</b>
            </small>
          </div>
        </div>
        <p class="muted" v-if="profit.amounts.current.pendingCount || profit.amounts.previous.pendingCount || profit.amounts.yoy.pendingCount">
          毛利按已核算金额比较。待核算明细数：本期 {{ profit.amounts.current.pendingCount }}、去年同期 {{ profit.amounts.yoy.pendingCount }}、上月同期 {{ profit.amounts.previous.pendingCount }}。
        </p>
        <el-button v-if="profit.serviceTargets.length" @click="showTargets">服务商季度任务配置</el-button>
        <el-dialog v-model="targetOpen" :title="`服务商季度任务配置 · ${profit.taskQuarter}`" width="min(700px, 95vw)">
          <el-table :data="targetRows" size="small">
            <el-table-column prop="supplier" label="服务商" />
            <el-table-column prop="category" label="品类" />
            <el-table-column label="目标" min-width="200">
              <template #default="{ row }">
                <el-input-number v-model="row.target" :min="0" :precision="row.unit === 'quantity' ? 0 : 2" />
                {{ row.unit === 'quantity' ? '台' : '元' }}
              </template>
            </el-table-column>
            <el-table-column label="操作" width="80">
              <template #default="{ row }"><el-button link type="primary" :disabled="!(row.target > 0)" :loading="row.saving" @click="saveTarget(row)">保存</el-button></template>
            </el-table-column>
          </el-table>
          <el-alert v-if="targetError" :title="targetError" type="error" :closable="false" />
        </el-dialog>
        <div class="section-heading category-heading">
          <h3>品类毛利分布</h3>
          <el-breadcrumb separator="/">
            <el-breadcrumb-item><el-button link @click="loadProfit('')">全部品类</el-button></el-breadcrumb-item>
            <el-breadcrumb-item v-for="entry in breadcrumbs" :key="entry.path"><el-button link @click="loadProfit(entry.path)">{{ entry.name }}</el-button></el-breadcrumb-item>
          </el-breadcrumb>
        </div>
        <el-table :data="profit.categories" size="small" empty-text="当前分类暂无产品端毛利">
          <el-table-column label="分类" min-width="150"><template #default="{ row }"><el-button v-if="row.hasChildren" link type="primary" @click="loadProfit(row.path)">{{ row.name }}</el-button><span v-else>{{ row.name }}</span></template></el-table-column>
          <el-table-column label="产品端毛利" min-width="200">
            <template #default="{ row }">{{ row.amount == null ? `待核算 · 已知 ${currency(row.knownAmount)}` : currency(row.amount) }}</template>
          </el-table-column>
          <el-table-column label="金额分布" min-width="180"><template #default="{ row }"><div class="bar-axis"><span :class="['bar', { negative: row.knownAmount < 0 }]" :style="barStyle(row.knownAmount)" /></div></template></el-table-column>
        </el-table>
      </template>
    </el-card>

    <el-card v-loading="pickupLoading">
      <template #header>
        <div class="section-heading"><strong>服务商季度提货</strong><div class="quarter-select">
          <el-date-picker v-model="year" type="year" value-format="YYYY" placeholder="年份" :clearable="false" @change="loadPickup" />
          <el-select v-model="quarter" placeholder="季度" @change="loadPickup"><el-option v-for="n in 4" :key="n" :value="n" :label="`第 ${n} 季度`" /></el-select>
        </div></div>
      </template>
      <el-alert v-if="pickupError" :title="pickupError" type="error" :closable="false" />
      <template v-if="pickup">
        <p class="muted">{{ pickup.startDate }} 至 {{ pickup.endDate }} · 已完成采购入库减当季已完成退库</p>
        <el-empty v-if="!pickup.rows.length" description="授权范围内暂无对应提货公司" :image-size="60" />
        <section v-for="pair in pickup.rows" :key="pair.distributorId" class="provider">
          <h3>{{ pair.company }} · {{ pair.supplier }}</h3>
          <el-alert v-if="pair.issue" :title="pair.issue" type="warning" :closable="false" />
          <template v-else>
            <p v-if="pair.uncategorizedCount" class="muted">{{ pair.uncategorizedCount }} 条单据明细商品分类待核实</p>
            <el-table :data="pair.groups" size="small">
              <el-table-column prop="name" label="品类" min-width="110" />
              <el-table-column prop="quantity" label="净提货台数" min-width="110" />
              <el-table-column label="含税净提货金额" min-width="150"><template #default="{ row }">{{ row.amount == null ? `待核实 · 已知 ${currency(row.knownAmount)}` : currency(row.amount) }}</template></el-table-column>
              <el-table-column label="原单" min-width="90"><template #default="{ row }"><el-button link type="primary" @click="openDetails(pair, row)">查看明细</el-button></template></el-table-column>
            </el-table>
          </template>
        </section>
      </template>
    </el-card>

    <el-dialog v-model="detailOpen" :title="detailTitle" width="min(900px, 95vw)">
      <el-alert v-if="detailError" :title="detailError" type="error" :closable="false" />
      <el-table :data="detail.lines" v-loading="detailLoading" size="small" empty-text="该期间暂无提货明细">
        <el-table-column prop="date" label="完成日期" width="105" />
        <el-table-column label="单据类型" width="95"><template #default="{ row }">{{ row.kind === 'inbound' ? '采购入库' : '采购退库' }}</template></el-table-column>
        <el-table-column prop="number" label="原单号" min-width="145" />
        <el-table-column prop="product" label="商品" min-width="155" />
        <el-table-column prop="quantity" label="台数" width="75" />
        <el-table-column label="含税金额" min-width="110"><template #default="{ row }">{{ row.amount == null ? '待核实' : currency(row.amount) }}</template></el-table-column>
      </el-table>
      <el-pagination v-if="detail.total > 25" :current-page="detail.page" :page-size="25" :total="detail.total" layout="prev, pager, next, total" @current-change="loadDetails" />
    </el-dialog>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import api from '../api'

const month = ref('')
const year = ref('')
const quarter = ref(null)
const profit = ref(null)
const pickup = ref(null)
const profitLoading = ref(false)
const pickupLoading = ref(false)
const profitError = ref('')
const pickupError = ref('')
const detailOpen = ref(false)
const detailLoading = ref(false)
const detailError = ref('')
const detailTitle = ref('')
const detail = ref({ lines: [], total: 0, page: 1 })
const breadcrumbs = computed(() => (profit.value?.path || '').split('/').filter(Boolean).map((name, i, parts) => ({ name, path: parts.slice(0, i + 1).join('/') })))
const maxAmount = computed(() => Math.max(1, ...(profit.value?.categories || []).map(row => Math.abs(row.knownAmount))))
const currency = value => new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' }).format(value)
const financialCards = computed(() => [
  { label: '产品销售额', value: profit.value?.kpis.salesAmount.value },
  { label: '产品销售毛利', value: profit.value?.productMargins.sales },
  { label: '产品定价毛利', value: profit.value?.productMargins.pricing },
  { label: '总毛利', value: profit.value?.productMargins.total }
])
const providerCards = computed(() => [
  { id: 'DIST001', name: '佳华' }, { id: 'DIST002', name: '汇一' }
].map(provider => ({ ...provider, report: profit.value?.serviceTargets.find(row => row.distributorId === provider.id) })))
const targetOpen = ref(false)
const targetRows = ref([])
const targetError = ref('')
const taskValue = (row, value) => row.unit === 'quantity' ? `${value} 台` : currency(value)
function showTargets() {
  targetRows.value = profit.value.serviceTargets.flatMap(provider => provider.rows.map(row => ({
    ...row, distributorId: provider.distributorId, supplier: provider.supplier, quarter: provider.quarter
  })))
  targetError.value = ''
  targetOpen.value = true
}
async function saveTarget(row) {
  row.saving = true
  targetError.value = ''
  try {
    const { distributorId, quarter, category, target } = row
    await readReport(api.saveServiceProviderTarget({ distributorId, quarter, category, target }))
    await loadProfit(profit.value?.path || '')
  } catch (error) {
    targetError.value = error.response?.data?.message || error.message
  } finally {
    row.saving = false
  }
}
const barStyle = amount => ({ width: `${Math.abs(amount) / maxAmount.value * 50}%` })
let detailParams
let profitRequest = 0
let pickupRequest = 0
let detailRequest = 0

async function readReport(request) {
  const result = await request
  if (result.code !== 0) throw new Error(result.message || '数据查询失败')
  return result.data
}

async function loadProfit(path = '') {
  const request = ++profitRequest
  profitLoading.value = true
  profitError.value = ''
  try {
    const report = await readReport(api.getProductCategoryProfit({ month: month.value, categoryPath: path }))
    if (request !== profitRequest) return
    profit.value = report
    month.value = report.month
  } catch (error) { if (request === profitRequest) { profitError.value = error.response?.data?.message || error.message; profit.value = null } }
  finally { if (request === profitRequest) profitLoading.value = false }
}

async function loadPickup() {
  const request = ++pickupRequest
  pickupLoading.value = true
  pickupError.value = ''
  try {
    const report = await readReport(api.getServiceProviderPickup({ quarter: year.value && quarter.value ? `${year.value}-Q${quarter.value}` : undefined }))
    if (request !== pickupRequest) return
    pickup.value = report
    year.value = report.quarter.slice(0, 4)
    quarter.value = Number(report.quarter.slice(-1))
  } catch (error) { if (request === pickupRequest) { pickupError.value = error.response?.data?.message || error.message; pickup.value = null } }
  finally { if (request === pickupRequest) pickupLoading.value = false }
}

function openDetails(pair, row) {
  detailParams = { quarter: pickup.value.quarter, distributorId: pair.distributorId, category: row.name }
  detailTitle.value = `${pair.company} · ${pair.supplier} · ${row.name}`
  detail.value = { lines: [], total: 0, page: 1 }
  detailOpen.value = true
  loadDetails(1)
}

async function loadDetails(page) {
  const request = ++detailRequest
  detailLoading.value = true
  detailError.value = ''
  try {
    const report = await readReport(api.getServiceProviderPickup({ ...detailParams, page }))
    if (request !== detailRequest) return
    detail.value = report
    detailError.value = report.issue || ''
  } catch (error) { if (request === detailRequest) detailError.value = error.response?.data?.message || error.message }
  finally { if (request === detailRequest) detailLoading.value = false }
}

onMounted(() => { loadProfit(); loadPickup() })
onBeforeUnmount(() => { profitRequest++; pickupRequest++; detailRequest++ })
</script>

<style scoped>
.product-operations { display: grid; gap: 18px; color: #19283a; }
.section-heading, .quarter-select { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.section-heading { justify-content: space-between; }
.quarter-select .el-select { width: 110px; }
.profit-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 12px; }
.profit-tile { display: grid; gap: 6px; padding: 14px; background: #eef4f9; border-radius: 9px; }
.profit-tile strong { font-size: 23px; }
.profit-tile small, .muted { color: #53647a; }
.provider + .provider { margin-top: 20px; }
.bar-axis { height: 14px; position: relative; background: linear-gradient(90deg, transparent 49.7%, #a5b4c4 50%, transparent 50.3%); }
.bar { position: absolute; left: 50%; top: 2px; height: 10px; border-radius: 2px; background: #1b78a6; }
.bar.negative { left: auto; right: 50%; background: #b74b42; }
</style>
