<template>
  <div class="indicator-report">
    <div class="filter-bar">
      <TaskPeriodPicker report v-model="monthKey" @change="load" />
      <el-select v-model="source" clearable placeholder="全部来源" style="width: 140px">
        <el-option label="公司下发" value="company" /><el-option label="门店自建" value="store" />
      </el-select>
      <el-button type="primary" :loading="loading" @click="load">查询</el-button>
      <el-button type="success" :loading="exporting" @click="exportReport">导出 Excel</el-button>
      <el-tag v-if="scope.definitionId || scope.releaseId || scope.indicatorId" closable @close="clearIndicatorScope">从经营任务筛选</el-tag>
    </div>
    <el-table v-if="weekly.length" :data="weekly" border stripe v-loading="loading" style="margin-top:14px">
      <el-table-column label="周度指标" min-width="180" fixed>
        <template #default="{row}"><b>{{row.name}} · {{labels[row.metric]}}</b><div>{{row.store}} · {{row.employee||'全店'}}</div></template>
      </el-table-column>
      <el-table-column v-for="(col,i) in columns" :key="col.key" :label="col.label" width="158" align="center">
        <template #header>{{col.label}}<div v-if="!col.counted" class="week-note">计入下月</div></template>
        <template #default="{row}">
          <el-button v-if="row.weeks[i].id" link :type="tone(row.weeks[i].status)" @click="detail=row.weeks[i]">
            {{row.weeks[i].status}} {{row.weeks[i].rate==null?'':row.weeks[i].rate+'%'}}
          </el-button>
          <span v-else class="week-note">未下发</span>
        </template>
      </el-table-column>
      <el-table-column prop="summary" label="达标周数" width="125" fixed="right"/>
    </el-table>
    <el-dialog :model-value="!!detail" title="周任务详情" width="440px" align-center @close="detail=null">
      <el-descriptions v-if="detail" :column="1" border>
        <el-descriptions-item label="指标">{{detail.name}} · {{labels[detail.metric]}}</el-descriptions-item>
        <el-descriptions-item label="考核周">{{detail.from}} 至 {{detail.to}}</el-descriptions-item>
        <el-descriptions-item label="对象">{{detail.store}} · {{detail.employee||'全店'}}</el-descriptions-item>
        <el-descriptions-item label="目标">{{detail.target??'—'}}</el-descriptions-item>
        <el-descriptions-item label="实际">{{detail.actual??'—'}}</el-descriptions-item>
        <el-descriptions-item label="达成">{{detail.status}} {{detail.rate==null?'':detail.rate+'%'}}</el-descriptions-item>
      </el-descriptions>
    </el-dialog>
    <el-table v-for="group in groups" :key="group.title" :data="group.rows" stripe border v-loading="loading" style="margin-top: 14px">
      <el-table-column :label="group.title">
        <el-table-column prop="periodLabel" label="周期" min-width="112"/>
        <el-table-column prop="status" label="状态" min-width="90"/>
        <el-table-column prop="name" label="指标" min-width="150" />
        <el-table-column prop="scopeLabel" label="考核范围" min-width="155" />
        <el-table-column prop="store" label="门店" />
        <el-table-column label="人员"><template #default="{ row }">{{ row.employee || '全店' }}</template></el-table-column>
        <el-table-column label="来源"><template #default="{ row }">{{ row.source === 'company' ? '公司下发' : '门店自建' }}</template></el-table-column>
        <el-table-column label="类型"><template #default="{ row }">{{ labels[row.metric] }}</template></el-table-column>
        <el-table-column label="目标"><template #default="{ row }">{{ row.target ?? '—' }}</template></el-table-column>
        <el-table-column label="已分解"><template #default="{ row }">{{ row.allocated ?? '—' }}</template></el-table-column>
        <el-table-column label="实际"><template #default="{ row }">{{ row.actualStatus === 'pending' ? '待核算' : (row.actual ?? '—') }}</template></el-table-column>
        <el-table-column label="达成率"><template #default="{ row }">{{ row.rate == null ? '—' : row.rate + '%' }}</template></el-table-column>
        <el-table-column v-if="group.title === '管理类指标'" label="待审"><template #default="{ row }">{{ row.pendingCount }}</template></el-table-column>
      </el-table-column>
    </el-table>
  </div>
</template>
<script setup>
import TaskPeriodPicker from './TaskPeriodPicker.vue'
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import api from '../api'
const route = useRoute(), router = useRouter()
const scope = computed(() => route.path === '/reports/achievement' ? route.query : {})
const currentMonth = new Date(Date.now()+8*3600000).toISOString().slice(0,7)
const weekly=ref([]),columns=ref([]),detail=ref(null)
const tone=status=>status==='已达标'?'success':status==='未达标'?'danger':status==='进行中'?'primary':'info'
const monthKey = ref(currentMonth)
const labels = { sales: '销售额', profit: '销售毛利', quantity: '销售数量', management: '完成次数' }
const source = ref(''), rows = ref([]), loading = ref(false), exporting = ref(false)
const groups = computed(() => {
  const visible = rows.value
  return [{ title: '经营类指标', rows: visible.filter(row => row.metric !== 'management'&&row.kind!=='ability') },
    {title:'销售能力指标',rows:visible.filter(row=>row.kind==='ability')},
    { title: '管理类指标', rows: visible.filter(row => row.metric === 'management') }]
})
function params() {
  return { monthKey: monthKey.value, overview:/^\d{4}-\d{2}$/.test(monthKey.value)?'month':undefined, source: source.value, storeId: scope.value.storeId,
    definitionId:scope.value.definitionId,releaseId: scope.value.releaseId, indicatorId: scope.value.indicatorId }
}
let request = 0
async function load() {
  const id = ++request
  weekly.value=[]; rows.value=[]; detail.value=null
  loading.value = true
  try {
    const response = await api.getMonthlyIndicatorAchievement(params())
    if (id !== request) return
    weekly.value=response.data.weekly||[]
    columns.value=response.data.columns||[]
    rows.value=response.data.otherPeriods??response.data.rows
  } catch (error) { if (id === request) ElMessage.error(error.response?.data?.message || '加载指标失败') }
  finally { if (id === request) loading.value = false }
}
watch(() => [scope.value.monthKey, scope.value.storeId, scope.value.releaseId, scope.value.indicatorId,scope.value.definitionId], () => {
  monthKey.value = typeof scope.value.monthKey === 'string' ? scope.value.monthKey : currentMonth
  source.value = ''
  load()
}, { immediate: true })
function clearIndicatorScope() {
  router.replace({ path: '/reports/achievement', query: { monthKey: monthKey.value } })
}
async function exportReport() {
  exporting.value = true
  try {
    const response = await api.exportMonthlyIndicatorAchievement(params())
    const url = URL.createObjectURL(response.data)
    const link = document.createElement('a')
    link.href = url
    link.download = `经营任务达成_${monthKey.value}.xlsx`
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  } catch { ElMessage.error('导出指标失败') }
  finally { exporting.value = false }
}
</script>
<style scoped>
.filter-bar { display: flex; gap: 12px; align-items: center; }
</style>

<style scoped>
.week-note { color:var(--el-text-color-secondary);font-size:12px; }
</style>
