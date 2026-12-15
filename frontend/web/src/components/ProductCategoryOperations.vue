<template>
  <div class="product-operations">
    <form class="query-bar" @submit.prevent="search">
      <el-select v-model="mode" aria-label="时间方式" style="width:110px">
        <el-option label="按月" value="month"/><el-option label="自定义" value="range"/>
      </el-select>
      <el-date-picker v-if="mode==='month'" v-model="month" type="month" value-format="YYYY-MM" placeholder="统计月份" :clearable="false"/>
      <el-date-picker v-else v-model="dates" type="daterange" value-format="YYYY-MM-DD" start-placeholder="起日" end-placeholder="止日" :clearable="false"/>
      <el-select v-model="form.regionId" clearable placeholder="全部区域" @change="form.storeId=''">
        <el-option v-for="r in options.regions" :key="r.regionId" :value="r.regionId" :label="r.name"/>
      </el-select>
      <el-select v-model="form.storeId" filterable clearable placeholder="全部门店">
        <el-option v-for="s in stores" :key="s.storeId" :value="s.storeId" :label="s.name"/>
      </el-select>
      <el-select v-for="[field,label,list] in selectors" :key="field" v-model="form[field]" filterable clearable :placeholder="label">
        <el-option v-for="value in list" :key="value" :value="value" :label="value"/>
      </el-select>
      <el-input v-model.trim="form.keyword" clearable placeholder="商品名称 / PN" maxlength="80"/>
      <el-button type="primary" native-type="submit" :loading="profitLoading">查询</el-button>
      <el-button @click="reset">重置</el-button>
    </form>
    <p class="muted scope">商品条件联动指标和明细。渠道、货型按当期批准申请匹配商品，销售和库存展示这些商品的整体表现。季度任务及提货保留授权公司范围。</p>
    <el-alert v-if="profitError" :title="profitError" type="error" :closable="false"/>
    <div v-loading="profitLoading" class="result">
      <ProductWorkspace v-if="profit?.workspace" :data="profit.workspace" :issue="applied.issue" :store-id="applied.storeId"
        @page="p=>update({page:p})" @issue="issue=>update({issue,page:1})" @sort="(sort,direction)=>update({sort,direction,page:1})"/>
      <el-alert v-else-if="profit" :title="profit.workspaceError || '当前后台尚未提供商品联查数据，下方仅展示原报表。'" type="warning" :closable="false"/>
    </div>
    <el-card v-loading="profitLoading">
      <template #header>
        <div class="section-heading"><strong>财务对账 · 所选期间及门店</strong><span class="muted">保留原报表全品类口径，不按商品或异常拆分</span></div>
      </template>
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
        <p class="muted">产品销售额同比 {{ pct(profit.kpis.salesAmount.yoy.rate) }} · 环比 {{ pct(profit.kpis.salesAmount.mom.rate) }}　已核算毛利同比 {{ pct(profit.kpis.grossProfit.yoy.rate) }} · 环比 {{ pct(profit.kpis.grossProfit.mom.rate) }}　对比期 {{ profit.amounts.previous.startDate }} 至 {{ profit.amounts.previous.endDate }}</p>
        <p class="muted" v-if="profit.amounts.current.pendingCount || profit.amounts.previous.pendingCount || profit.amounts.yoy.pendingCount">
          毛利按已核算金额比较。待核算明细数：本期 {{ profit.amounts.current.pendingCount }}、去年同期 {{ profit.amounts.yoy.pendingCount }}、上期 {{ profit.amounts.previous.pendingCount }}。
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
          <h3>品类毛利分布 · 逐级展开</h3>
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
        <div class="section-heading"><strong>服务商季度提货</strong><span class="muted">查询后跟随结束月份，亦可独立核对其他季度</span><div class="quarter-select">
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
import ProductWorkspace from './ProductWorkspace.vue'
const mode=ref('month'), dates=ref([]), form=ref({}), applied=ref({}), options=ref({})
const lists=ref({})
const stores=computed(()=>(lists.value.stores || options.value.stores || []).filter(s=>!form.value.regionId||s.regionId===form.value.regionId))
const selectors=computed(()=>[
  ['line','产品线',lists.value.lines],['category','商品类别',lists.value.categories],
  ['supplier','采购渠道',lists.value.suppliers],['goodsType','货型',lists.value.goodsTypes]
])
function reset(){
  mode.value='month'
  month.value=''
  dates.value=[]
  form.value={}
  search()
}
function search(){
  if(mode.value==='range'&&dates.value?.length!==2){profitError.value='请选择完整起止日期，最多 92 天';return}
  const period=mode.value==='range'?{from:dates.value[0],to:dates.value[1]}:{month:month.value}
  applied.value={...form.value,...period,page:1,issue:''}
  detailOpen.value=false
  detailRequest++
  pickupRequest++
  pickupLoading.value=false
  pickup.value=null
  pickupError.value=''
  profit.value=null
  loadProfit('',true)
}
function update(fields){
  applied.value={...applied.value,...fields}
  loadProfit(profit.value?.path||'')
}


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
const pct = value => value == null ? '无法计算' : value + '%'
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

async function loadProfit(path = '', syncQuarter = false) {
  const request = ++profitRequest
  profitLoading.value = true
  profitError.value = ''
  try {
    const report = await readReport(api.getProductCategoryProfit({ ...applied.value, workspace: 1, categoryPath: path }))
    if (request !== profitRequest) return
    profit.value = report
    if (report.workspace) lists.value = report.workspace
    if (syncQuarter) {
      if (!applied.value.from) {
        applied.value.month=report.month
        if (!month.value) month.value=report.month
      }
      year.value=report.taskQuarter.slice(0,4)
      quarter.value=Number(report.taskQuarter.slice(-1))
      loadPickup()
    }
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

onMounted(() => {
  search()
  api.getDashboardFilters().then(r=>{options.value=r.data||{}}).catch(()=>{profitError.value='区域筛选暂不可用'})
})
onBeforeUnmount(() => { profitRequest++; pickupRequest++; detailRequest++ })
</script>

<style scoped>
.query-bar { display:flex; gap:10px; align-items:center; flex-wrap:wrap; padding:16px; background:linear-gradient(115deg,#ecf4ff,#e4f6f4); border-radius:14px }
.query-bar .el-select {width:154px}
.query-bar .el-input {width:190px}
.query-bar .el-button {margin:0}
.scope { margin:0;font-size:13px;line-height:1.6 }
.result {min-height:42px;min-width:0}
.product-operations { display: grid;grid-template-columns:minmax(0,1fr); gap: 18px; color: #19283a; }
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
