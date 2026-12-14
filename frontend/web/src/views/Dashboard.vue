<template>
  <div class="dashboard-page">
    <section class="welcome-panel">
      <div>
        <p class="welcome-eyebrow">经营工作台</p>
        <h2>{{ greeting }}，{{ userName }}</h2>
        <p>{{ todayText }}</p>
      </div>
      <div class="welcome-badge"><el-icon><DataAnalysis /></el-icon><span>当前账号可见范围</span></div>
    </section>

    <section class="metric-grid">
      <article v-for="metric in metrics" :key="metric.label" class="metric-card">
        <div class="metric-icon" :class="metric.tone"><el-icon><component :is="metric.icon" /></el-icon></div>
        <div class="metric-content"><span>{{ metric.label }}</span><strong>{{ metric.value }}</strong><small>{{ metric.note }}</small></div>
      </article>
    </section>

    <section class="content-card task-card">
      <header class="section-header"><div><h3>月度任务达成</h3><p>按自然月实时汇总</p></div><div class="task-filters"><el-radio-group v-model="taskDimension" size="small" @change="loadMonthlyTask"><el-radio-button label="store">门店</el-radio-button><el-radio-button label="staff">员工</el-radio-button></el-radio-group><el-select v-if="taskDimension === 'store'" v-model="taskStoreId" clearable placeholder="全部门店" @change="loadMonthlyTask"><el-option label="全部门店" value="" /><el-option v-for="item in taskStores" :key="item.storeId" :label="item.name" :value="item.storeId" /></el-select><el-select v-else v-model="taskStaffId" clearable filterable placeholder="全部员工" @change="loadMonthlyTask"><el-option label="全部员工" value="" /><el-option v-for="item in taskStaff" :key="item.staffId" :label="item.name" :value="String(item.staffId)" /></el-select></div></header>
      <el-table v-loading="taskLoading" :data="taskRows" size="small" empty-text="当前范围暂无月度任务"><el-table-column prop="targetName" :label="taskDimension === 'store' ? '门店' : '员工'" min-width="130" /><el-table-column label="销售达成" align="right" min-width="210"><template #default="{ row }">¥{{ money(row.sales?.actual) }} / ¥{{ money(row.sales?.target) }}</template></el-table-column><el-table-column label="总体完成率" width="194" align="right"><template #default="{ row }">
        <div v-if="row.overallRate != null" class="completion" :class="{ reached: Number(row.overallRate) >= 100 }">
          <span class="completion-track" aria-hidden="true"><i :style="{ width: row.overallRate + '%' }"></i></span>
          <span>{{ row.overallRate }}%</span>
        </div>
        <span v-else>--</span>
      </template></el-table-column></el-table>
    </section>

    <section class="content-card">
      <header class="section-header">
        <div><h3>最近销售订单 <span class="record-count">展示 {{ number(recentOrders.length) }} 条</span></h3></div>
        <el-button v-if="canOpenSales" type="primary" plain @click="$router.push('/sales/order')">查看全部</el-button>
      </header>
      <el-table v-loading="loading" :data="recentOrders" stripe>
        <el-table-column prop="order_no" label="订单号" min-width="190" />
        <el-table-column prop="create_time" label="提交时间" width="180"><template #default="{ row }">{{ formatDateTime(row.create_time) }}</template></el-table-column>
        <el-table-column prop="customer_name" label="客户" min-width="130"><template #default="{ row }">{{ row.customer_name || '-' }}</template></el-table-column>
        <el-table-column prop="total_amount" label="订单金额" width="140" align="right"><template #default="{ row }"><strong class="money">{{ money(row.total_amount) }}</strong></template></el-table-column>
        <el-table-column prop="order_status" label="状态" width="120"><template #default="{ row }"><el-tag :type="statusType(row.order_status)" effect="light">{{ statusText(row.order_status) }}</el-tag></template></el-table-column>
        <template #empty><el-empty description="暂无最近销售订单" :image-size="72" /></template>
      </el-table>
    </section>
  </div>
</template>

<script setup>
import { computed, onMounted, reactive, ref } from 'vue'
import { Box, DataAnalysis, Money, Tickets } from '@element-plus/icons-vue'
import api from '../api'

const loading = ref(false)
const recentOrders = ref([])
const userInfo = JSON.parse(localStorage.getItem('userInfo') || '{}')
const userName = computed(() => userInfo.name || '伙伴')
function menusContainPath(menus, prefix) { return (menus || []).some(menu => String(menu.path || '').startsWith(prefix) || menusContainPath(menu.children, prefix)) }
const canOpenSales = computed(() => menusContainPath(userInfo.menus, '/sales'))
const stats = reactive({ todaySales: 0, todayOrders: 0, inventoryCount: 0 })
const taskLoading = ref(false), taskDimension = ref('store'), taskStoreId = ref(''), taskStaffId = ref(''), taskStores = ref([]), taskStaff = ref([]), taskRows = ref([])
const now = new Date()
const greeting = computed(() => now.getHours() < 12 ? '上午好' : now.getHours() < 18 ? '下午好' : '晚上好')
const todayText = computed(() => new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' }).format(now))
const metrics = computed(() => [
  { label: '今日销售额', value: money(stats.todaySales), note: '按当前数据权限统计', icon: Money, tone: 'blue' },
  { label: '今日订单', value: number(stats.todayOrders), note: '今日销售订单数量', icon: Tickets, tone: 'violet' },
  { label: '库存商品', value: number(stats.inventoryCount), note: '当前可查询商品记录', icon: Box, tone: 'green' },
])

function money(value) { return new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY', minimumFractionDigits: 2 }).format(Number(value || 0)) }
function number(value) { return new Intl.NumberFormat('zh-CN').format(Number(value || 0)) }
function formatDateTime(value) { return value ? new Date(value).toLocaleString('zh-CN', { hour12: false }) : '-' }
function statusText(status) { return ({ completed: '已完成', archived: '已归档', '已归档': '已归档', cancelled: '已取消', pending: '待处理', draft: '草稿' })[status] || status || '-' }
function statusType(status) { return ({ completed: 'success', archived: 'success', '已归档': 'success', cancelled: 'danger', pending: 'warning', draft: 'info' })[status] || 'info' }
async function loadMonthlyTask() { taskLoading.value = true; try { const r = await api.getMonthlyTaskAchievement({ monthKey: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(now).slice(0, 7), dimension: taskDimension.value, storeId: taskDimension.value === 'store' ? taskStoreId.value : '', staffId: taskDimension.value === 'staff' ? taskStaffId.value : '' }); const d = r.data || r; taskRows.value = taskDimension.value === 'store' ? (d.stores || []) : (d.employees || []) } finally { taskLoading.value = false } }

onMounted(async () => {
  loading.value = true
  try {
    const [salesResult, inventoryResult, ordersResult, filtersResult] = await Promise.allSettled([
      api.getSalesReport({ date: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(now) }),
      api.getInventoryReport(),
      api.getSalesList({ page: 1, pageSize: 8 }), api.getDashboardFilters()
    ])
    if (salesResult.status === 'fulfilled' && salesResult.value.code === 0) {
      stats.todaySales = salesResult.value.data?.totalAmount || 0
      stats.todayOrders = salesResult.value.data?.orderCount || 0
    }
    if (inventoryResult.status === 'fulfilled' && inventoryResult.value.code === 0) {
      const inventoryData = inventoryResult.value.data
      stats.inventoryCount = Array.isArray(inventoryData) ? inventoryData.length : Number(inventoryData?.total || inventoryData?.count || 0)
    }
    if (ordersResult.status === 'fulfilled' && ordersResult.value.code === 0) recentOrders.value = ordersResult.value.data?.list || ordersResult.value.data || []
    if (filtersResult.status === 'fulfilled') { const d = filtersResult.value.data || filtersResult.value; taskStores.value = d.stores || []; taskStaff.value = d.employees || [] }
    await loadMonthlyTask()
  } finally { loading.value = false }
})
</script>

<style scoped>
.dashboard-page { display: flex; flex-direction: column; gap: 18px; }
.welcome-panel {
  display:flex;
  align-items:center;
  justify-content:space-between;
  gap:14px;
  padding:18px 24px;
  border-radius:18px;
  background:radial-gradient(ellipse at 88% 160%,transparent 43%,#ffffffa8 44%,transparent 54%),linear-gradient(115deg,#fff 12%,#e1edff 64%,#c9f2ef);
  color:#162d54;
}
.welcome-panel > div:first-child { display:flex; gap:8px 16px; flex-wrap:wrap; align-items:baseline; }
.welcome-panel h2 { margin:0; font-size:23px; overflow-wrap:anywhere; }
.welcome-panel p { margin:0; font-size:13px; color:#4f6581; }
.welcome-panel .welcome-eyebrow { flex-basis:100%; color:#1a5bbc; font-weight:600; }
.welcome-badge { display:flex; align-items:center; gap:7px; padding:8px 12px; border:1px solid white; border-radius:24px; background:#ffffffaa; backdrop-filter:blur(12px); font-size:12px; white-space:nowrap; }
.completion { display:flex; gap:10px; align-items:center; justify-content:flex-end; color:#2259be; font-weight:600; }
.completion-track { flex:1; height:7px; border-radius:9px; background:#edf2fb; overflow:hidden; }
.completion-track i { display:block; height:100%; max-width:100%; border-radius:inherit; background:#377ced; }
.reached { color:#067863; }
.reached i { background:#0aad91; }
.record-count { margin-left:8px; font-size:12px; color:#576b86; font-weight:400; }
.dashboard-page { font-variant-numeric:tabular-nums; }
.metric-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px; }
.metric-card { display: flex; min-height: 106px; align-items: center; gap: 16px; padding: 20px; border: 1px solid var(--erp-border-soft); border-radius: 16px; background: #fff; box-shadow: var(--erp-shadow); }
.metric-icon { display: flex; flex: 0 0 46px; width: 46px; height: 46px; align-items: center; justify-content: center; border-radius: 10px; font-size: 21px; }
.metric-icon.blue { color: #2563eb; background: #eff6ff; }.metric-icon.violet { color: #7c3aed; background: #f5f3ff; }.metric-icon.green { color: #079455; background: #ecfdf3; }.metric-icon.orange { color: #dc6803; background: #fff7ed; }
.metric-content { display: flex; min-width: 0; flex-direction: column; }.metric-content > span { color: #667085; font-size: 12px; }.metric-content strong { margin-top: 4px; overflow-wrap: anywhere; color: #182230; font-size: 22px; font-weight: 680; letter-spacing: -.02em;  }.metric-content small { margin-top: 5px; color: #64758d; font-size: 12px; }
.content-card { padding: 0 20px 20px; border: 1px solid var(--erp-border-soft); border-radius: 16px; background: #fff; box-shadow: var(--erp-shadow); }
.task-filters { display: flex; gap: 10px; align-items: center; }.task-filters .el-select { width: 160px; }
.section-header { display: flex; min-height: 70px; align-items: center; justify-content: space-between; gap: 20px; }.section-header h3 { margin: 0; color: #182230; font-size: 16px; font-weight: 650; }.section-header p { margin-top: 4px; color: #64758d; font-size: 11px; }.money { color: #344054; font-weight: 650; }
@media (max-width: 1120px) {
  .metric-card { padding:14px; gap:10px; }
  .metric-content strong { font-size:19px; }
  .metric-icon { display:none; }
}
@media (max-width: 870px) {
  .welcome-badge { display:none; }
  .section-header,.task-filters { flex-wrap:wrap; gap:10px; padding-block:10px; }
  .metric-grid { grid-template-columns:1fr; gap:10px; }
  .metric-card { min-height:0; }
}
</style>
