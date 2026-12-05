<template>
  <div class="product-operations">
    <el-card v-loading="profitLoading">
      <template #header>
        <div class="section-heading"><strong>产品线经营分析</strong><el-date-picker v-model="month" type="month" value-format="YYYY-MM" placeholder="统计月份" :clearable="false" @change="loadProfit('')" /></div>
      </template>
      <el-alert v-if="profitError" :title="profitError" type="error" :closable="false" />
      <template v-if="profit">
        <div class="profit-grid">
          <div v-for="metric in metrics" :key="metric.key" class="profit-tile">
            <span>{{ metric.label }}</span>
            <strong>{{ metricValue(metric, profit.kpis[metric.key].value) }}</strong>
            <small>同比 {{ comparisonText(metric, profit.kpis[metric.key].yoy) }}</small>
            <small>环比 {{ comparisonText(metric, profit.kpis[metric.key].mom) }}</small>
            <small v-if="metric.key === 'grossProfit' && profit.amounts.current.pendingCount">已核算金额 · {{ profit.amounts.current.pendingCount }} 条待核算</small>
            <small v-if="metric.key === 'grossMargin' && profit.marginExcluded">{{ profit.marginExcluded }} 条销售或退货未纳入</small>
            <small v-if="metric.key === 'inventoryAmount'">当前库存快照</small>
          </div>
        </div>
        <p class="muted" v-if="profit.amounts.current.pendingCount || profit.amounts.previous.pendingCount || profit.amounts.yoy.pendingCount">
          毛利按已核算金额比较。待核算明细数：本期 {{ profit.amounts.current.pendingCount }}、去年同期 {{ profit.amounts.yoy.pendingCount }}、上月同期 {{ profit.amounts.previous.pendingCount }}。
        </p>
        <h3>产品端毛利趋势</h3>
        <div v-if="profit.trend.length" ref="trendElement" class="trend-chart"></div>
        <el-empty v-else description="本期暂无产品端毛利明细" :image-size="55" />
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
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import * as echarts from 'echarts'
import api from '../api'

const metrics = [
  { key: 'salesAmount', label: '销售额' }, { key: 'grossProfit', label: '产品端毛利' },
  { key: 'grossMargin', label: '产品端毛利率', unit: 'percent' }, { key: 'orderCount', label: '成交单量', unit: 'count' },
  { key: 'averageOrderValue', label: '客单价' }, { key: 'inventoryAmount', label: '库存经营（自有库）' }
]
const month = ref('')
const year = ref('')
const quarter = ref(null)
const profit = ref(null)
const pickup = ref(null)
const profitLoading = ref(false)
const pickupLoading = ref(false)
const profitError = ref('')
const pickupError = ref('')
const trendElement = ref(null)
const detailOpen = ref(false)
const detailLoading = ref(false)
const detailError = ref('')
const detailTitle = ref('')
const detail = ref({ lines: [], total: 0, page: 1 })
const breadcrumbs = computed(() => (profit.value?.path || '').split('/').filter(Boolean).map((name, i, parts) => ({ name, path: parts.slice(0, i + 1).join('/') })))
const maxAmount = computed(() => Math.max(1, ...(profit.value?.categories || []).map(row => Math.abs(row.knownAmount))))
const currency = value => new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' }).format(value)
function metricValue(metric, value) {
  if (value == null) return metric.key === 'grossProfit' ? '待核算' : '—'
  if (metric.unit === 'percent') return `${value}%`
  if (metric.unit === 'count') return Number(value).toLocaleString('zh-CN')
  return currency(value)
}
function comparisonText(metric, comparison) {
  if (comparison.rate != null) return `${comparison.rate > 0 ? '+' : ''}${comparison.rate}%`
  if (comparison.difference != null) {
    const value = metric.unit === 'percent' ? `${comparison.difference} 个百分点` : metricValue(metric, comparison.difference)
    return `${comparison.difference > 0 ? '+' : ''}${value}`
  }
  return profit.value.kpis[metric.key].reason || '暂无可比数据'
}
const barStyle = amount => ({ width: `${Math.abs(amount) / maxAmount.value * 50}%` })
let chart
let resize
let detailParams
let profitRequest = 0
let pickupRequest = 0
let detailRequest = 0

async function readReport(request) {
  const result = await request
  if (result.code !== 0) throw new Error(result.message || '数据查询失败')
  return result.data
}

function disposeChart() {
  resize?.disconnect()
  chart?.dispose()
  chart = null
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
    await nextTick()
    if (request !== profitRequest) return
    disposeChart()
    if (trendElement.value) {
      chart = echarts.init(trendElement.value)
      chart.setOption({ tooltip: { trigger: 'axis' }, grid: { left: 64, right: 22, top: 25, bottom: 32 },
        xAxis: { type: 'category', data: report.trend.map(row => row.date.slice(5)) }, yAxis: { type: 'value' },
        series: [{ name: '产品端毛利', type: 'line', data: report.trend.map(row => row.amount), showSymbol: true }] })
      resize = new ResizeObserver(() => chart?.resize())
      resize.observe(trendElement.value)
    }
  } catch (error) { if (request === profitRequest) { profitError.value = error.response?.data?.message || error.message; profit.value = null; disposeChart() } }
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
onBeforeUnmount(() => { profitRequest++; pickupRequest++; detailRequest++; disposeChart() })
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
.trend-chart { width: 100%; height: 210px; }
.provider + .provider { margin-top: 20px; }
.bar-axis { height: 14px; position: relative; background: linear-gradient(90deg, transparent 49.7%, #a5b4c4 50%, transparent 50.3%); }
.bar { position: absolute; left: 50%; top: 2px; height: 10px; border-radius: 2px; background: #1b78a6; }
.bar.negative { left: auto; right: 50%; background: #b74b42; }
</style>
