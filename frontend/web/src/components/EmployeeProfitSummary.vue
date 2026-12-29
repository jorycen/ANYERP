<template>
  <div v-loading="loading">
    <div class="toolbar">
      <el-date-picker v-model="dates" type="daterange" value-format="YYYY-MM-DD" start-placeholder="开始日期" end-placeholder="结束日期" />
      <el-radio-group v-model="reportRole" @change="changeRole"><el-radio-button v-for="r in reportRoles" :key="r.value" :label="r.value">{{ r.label }}</el-radio-button></el-radio-group>
      <el-select v-model="storeId" filterable clearable placeholder="选择门店" style="width:180px"><el-option v-for="s in filters.stores" :key="s.storeId" :label="s.storeName || s.name" :value="String(s.storeId)" /></el-select>
      <el-select v-model="employeeId" filterable clearable placeholder="选择员工" style="width:160px"><el-option v-for="s in filters.employees" :key="s.staffId" :label="s.employeeName || s.name" :value="String(s.staffId)" /></el-select>
      <el-button type="primary" @click="load">查询</el-button>
      <el-button type="success" :disabled="!applied || loading" :loading="exporting" @click="exportFile">导出员工汇总</el-button>
      <el-button :disabled="!applied || loading || exporting || !data.rows?.some(r => r.issues?.length)" @click="downloadReview()">下载待核算清单</el-button>
      <el-upload v-if="data.canConfigure" :show-file-list="false" :auto-upload="false" accept=".xlsx" :on-change="previewReview" :disabled="reviewLoading"><el-button :loading="reviewLoading">上传核算资料</el-button></el-upload>
      <el-button v-if="data.canConfigure" @click="openConfig">提成参数配置</el-button>
    </div>
    <el-row :gutter="16" class="panels">
      <el-col v-for="p in visiblePanels" :key="p.key" :span="visiblePanels.length === 1 ? 24 : 8"><el-card shadow="never"><div>{{ p.name }}毛利 / 提成</div><strong>{{ money(data.panels?.[p.key]?.grossProfit) }} / {{ money(data.panels?.[p.key]?.commission, p.key === 'sales' ? (data.panels?.sales?.status === 'pending' ? '待核算' : '待配置') : '待定') }}</strong></el-card></el-col>
    </el-row>
    <el-alert v-if="data.note" :title="data.note" type="info" :closable="false" class="note" />
    <template v-if="data.sections">
      <section v-for="part in ['people','system']" :key="part" class="profit-section">
        <h3>{{ part === 'people' ? '人员经营毛利' : '系统生成明细' }}</h3>
        <div class="toolbar">
          <span>经营毛利：{{ money(data.sections[part].grossProfit) }}</span>
          <template v-if="part === 'system'">
            <el-select v-model="category" clearable placeholder="全部分类" @change="filterSystem"><el-option v-for="option in data.categoryOptions" :key="option.value" :label="option.label" :value="option.value" /></el-select>
            <el-select v-model="state" clearable placeholder="全部状态" @change="filterSystem"><el-option label="经营分配" value="operating"/><el-option label="待下账" value="PENDING"/><el-option label="部分核销" value="PARTIALLY_SETTLED"/><el-option label="已核销" value="SETTLED"/></el-select>
            <span v-if="data.rebateAccess">待确认返利：{{ money(data.pendingAmount) }}；已核销返利：{{ money(data.confirmedAmount) }}（独立列示）</span>
          </template>
        </div>
        <el-table :data="data.sections[part].rows" border stripe empty-text="当前条件下暂无记录">
          <el-table-column v-if="part === 'people'" prop="employeeName" label="员工" min-width="120"/>
          <el-table-column prop="storeName" label="门店" min-width="130"/>
          <el-table-column label="分类 / 来源" min-width="150"><template #default="{row}">{{ row.resourceName || row.sourceLabel }}</template></el-table-column>
          <el-table-column v-if="part === 'system'" prop="orderNo" label="来源单号" min-width="210"/>
          <el-table-column v-if="part === 'system'" prop="businessDate" label="业务日期" min-width="150"/>
          <el-table-column v-if="part === 'system'" prop="snCode" label="SN" min-width="130"/>
          <el-table-column v-if="part === 'system'" prop="pnCode" label="PN" min-width="130"/>
          <el-table-column v-if="part === 'system'" label="状态" min-width="110"><template #default="{row}">{{ {operating:'经营分配',PENDING:'待下账',PARTIALLY_SETTLED:'部分核销',SETTLED:'已核销'}[row.state] || '—' }}</template></el-table-column>
          <el-table-column label="经营毛利" min-width="120"><template #default="{row}">{{ row.category && row.category !== 'operating' ? '—' : money(row.grossProfit) }}</template></el-table-column>
          <el-table-column v-if="part === 'system'" label="待确认返利" min-width="130"><template #default="{row}">{{ row.pendingAmount == null ? '—' : money(row.pendingAmount) }}</template></el-table-column>
          <el-table-column v-if="part === 'system'" label="已核销返利" min-width="130"><template #default="{row}">{{ row.confirmedAmount == null ? '—' : money(row.confirmedAmount) }}</template></el-table-column>
          <el-table-column prop="remark" label="说明" min-width="220"/>
        </el-table>
        <el-pagination :current-page="data.sections[part].page" :page-size="data.sections[part].pageSize" :total="data.sections[part].total" :page-sizes="[20,50,100]" layout="total, sizes, prev, pager, next" @current-change="value=>pageSection(part,value)" @size-change="value=>sizeSection(part,value)"/>
      </section>
    </template>
    <el-table v-else :data="data.rows || []" border stripe>
      <el-table-column v-if="data.reportRole === 'manager'" type="expand"><template #default="{row}">
        <el-table :data="row.commissionDetails || []" border size="small" style="margin:12px;width:calc(100% - 24px)">
          <el-table-column prop="businessDate" label="业绩日期" width="120" />
          <el-table-column prop="orderNo" label="业务单号" min-width="220" />
          <el-table-column prop="sourceOrderNo" label="原销售单号" min-width="220" />
          <el-table-column prop="storeId" label="原门店编号" min-width="130" />
          <el-table-column v-for="f in stageDetailColumns" :key="f.key" :label="f.label" min-width="150"><template #default="{row:detail}">{{ money(detail[f.key]) }}</template></el-table-column>
        </el-table>
        <details style="margin:6px 0 10px;font-size:13px;line-height:1.7;color:var(--el-text-color-secondary)"><summary style="cursor:pointer;color:var(--el-color-primary)">费用扣减说明</summary><div style="padding:6px 0">费用扣减按两个阶段个人毛利占比分摊，见汇总列；个人退货按退货当月阶段扣减，向下跨线拆分15%/25%。门店提成仍按原业务店长归属冲回。</div></details>
      </template></el-table-column>
      <el-table-column v-for="c in data.columns || []" :key="c.key" :label="c.label" :min-width="c.key === 'remark' ? 300 : 125"><template #header><span :style="c.bold ? {fontWeight:700} : {}">{{ c.label }}</span></template><template #default="{ row }"><span :style="c.bold ? {fontWeight:700} : {}">{{ typeof row.cells?.[c.key] === 'number' ? money(row.cells[c.key]) : row.cells?.[c.key] }}</span></template></el-table-column>
      <el-table-column label="操作" fixed="right" width="170"><template #default="{row}"><el-button v-if="row.issues?.length" link type="primary" :disabled="loading || exporting" @click="downloadReview(row)">下载待核算清单</el-button></template></el-table-column>
    </el-table>
    <el-dialog v-model="reviewOpen" title="核算资料上传预览" width="1100px" :close-on-click-modal="false">
      <el-alert title="仅明确的基数与历史任期会保存；单据及价格问题只记录待人工核实，不自动修改历史单据。" type="info" :closable="false" />
      <el-alert v-if="!reviewData.valid" title="暂不能提交：存在未通过校验的行，或没有可提交内容。请查看左侧“校验结果”；历史任期需填写店长、生效开始、生效结束和依据说明。" type="warning" :closable="false" class="note" />
      <el-table :data="reviewData.rows || []" border max-height="450"><el-table-column prop="row" label="Excel行" width="90" fixed="left"/><el-table-column prop="message" label="校验结果" min-width="240" fixed="left"/><el-table-column prop="employee" label="员工"/><el-table-column prop="store" label="门店"/><el-table-column prop="month" label="月份"/><el-table-column prop="before" label="修改前"/><el-table-column prop="after" label="确认内容"/><el-table-column prop="from" label="生效开始" min-width="120"/><el-table-column prop="to" label="生效结束（不含）" min-width="140"/><el-table-column prop="evidence" label="依据" min-width="180"/></el-table>
      <template #footer><el-button @click="reviewOpen=false" :disabled="reviewLoading">取消</el-button><el-button type="primary" :disabled="!reviewData.valid" :loading="reviewLoading" @click="applyReview">确认提交</el-button></template>
    </el-dialog>
    <el-dialog v-model="configOpen" title="月度提成参数配置" width="1100px" destroy-on-close>
      <div class="toolbar"><el-date-picker v-model="month" type="month" value-format="YYYY-MM" :clearable="false" @change="loadConfig" /><span>按月独立保存，0 表示明确零基数</span></div>
      <div v-loading="configLoading">
        <h4>个人提成基数</h4>
        <el-table :data="config.employees" max-height="320" border><el-table-column prop="employeeName" label="员工" /><el-table-column prop="storeName" label="门店" /><el-table-column label="提成基数"><template #default="{ row }"><el-input v-model="row.commissionBase" placeholder="待配置" /></template></el-table-column><el-table-column label="操作" width="90"><template #default="{ row }"><el-button link type="primary" :disabled="saving" @click="save('staff', row)">保存</el-button></template></el-table-column></el-table>
        <h4>门店盈亏平衡线（按当月全店销售端流水累计；跨线前个人毛利15%，跨线后个人毛利25%）</h4>
        <el-table :data="config.stores" max-height="260" border><el-table-column prop="storeName" label="门店" /><el-table-column label="盈亏平衡线"><template #default="{ row }"><el-input v-model="row.breakEvenLine" placeholder="待配置" /></template></el-table-column><el-table-column label="操作" width="90"><template #default="{ row }"><el-button link type="primary" :disabled="saving" @click="save('store', row)">保存</el-button></template></el-table-column></el-table>
      </div>
      <template #footer><el-button @click="configOpen = false">关闭</el-button></template>
    </el-dialog>
  </div>
</template>
<script setup>
import { ref, computed, onMounted } from 'vue'
import { ElMessage } from 'element-plus'
import api from '../api'
const local = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' })
const dates = ref([local.slice(0,7) + '-01', local]), storeId = ref(''), employeeId = ref('')
const filters = ref({ stores: [], employees: [] }), data = ref({}), applied = ref(null), loading = ref(false), exporting = ref(false)
const configOpen = ref(false), configLoading = ref(false), saving = ref(false), month = ref(local.slice(0,7)), config = ref({ employees: [], stores: [] })
const panels = [{ key: 'sales', name: '销售端' }, { key: 'product', name: '产品端' }, { key: 'operations', name: '运营端' }]
const reportRole=ref('all')
const category=ref(''),state=ref(''),sectionPages=ref({people:1,system:1}),sectionSizes=ref({people:20,system:20})
function filterSystem(){sectionPages.value.system=1;load(true)}
function pageSection(part,value){sectionPages.value[part]=value;load(true)}
function sizeSection(part,value){sectionSizes.value[part]=value;sectionPages.value[part]=1;load(true)}
const reviewOpen=ref(false),reviewLoading=ref(false),reviewData=ref({}),reviewFile=ref(null)
async function previewReview(file){
  reviewFile.value=file.raw;reviewData.value={};reviewLoading.value=true
  try{const form=new FormData();form.append('file',file.raw);const r=await api.previewEmployeeProfitReview(form);reviewData.value=r.data;reviewOpen.value=true}catch(e){error(e)}finally{reviewLoading.value=false}
}
async function applyReview(){
 reviewLoading.value=true
 try{const form=new FormData();form.append('file',reviewFile.value);form.append('token',reviewData.value.token);const r=await api.applyEmployeeProfitReview(form);ElMessage.success(r.message||'已提交');reviewData.value.valid=false;reviewOpen.value=false;await load()}catch(e){reviewData.value.valid=false;error(e)}finally{reviewLoading.value=false}
}
const reportRoles=[{value:'all',label:'全部'},{value:'staff',label:'店员'},{value:'manager',label:'店长'},{value:'product',label:'产品'},{value:'operations',label:'运营'}]
const stageDetailColumns=[{key:'breakEvenLine',label:'原门店当月盈亏线'},{key:'storeGrossBefore',label:'门店累计毛利（前）'},{key:'storeGrossAfter',label:'门店累计毛利（后）'},{key:'grossProfit',label:'个人毛利'},{key:'lowGrossProfit',label:'15%阶段个人毛利'},{key:'highGrossProfit',label:'25%阶段个人毛利'}]
const visiblePanels=computed(()=>panels.filter(p=>!data.value.reportRole||data.value.reportRole==='all'||p.key===(['staff','manager'].includes(data.value.reportRole)?'sales':data.value.reportRole)))
async function changeRole(){if(['product','operations'].includes(reportRole.value))employeeId.value='';await load()}
const money = (v, empty = '待核算') => v == null || v === '' ? empty : '¥' + Number(v).toLocaleString('zh-CN', {minimumFractionDigits:2,maximumFractionDigits:2})
const error = e => ElMessage.error(e.response?.data?.message || e.message || '操作失败')
async function load(keepPages = false) {
  if(keepPages !== true)sectionPages.value={people:1,system:1}
  if (!dates.value?.[0] || !dates.value?.[1]) return ElMessage.warning('请选择日期范围')
  loading.value = true
  const params = {...(keepPages === true ? applied.value : {startDate:dates.value[0],endDate:dates.value[1],storeId:storeId.value,employeeId:employeeId.value,reportRole:reportRole.value}),category:category.value,state:state.value,peoplePage:sectionPages.value.people,systemPage:sectionPages.value.system,peoplePageSize:sectionSizes.value.people,systemPageSize:sectionSizes.value.system}
  try { const r = await api.getEmployeeProfitSummary(params); data.value = r.data; applied.value = {...params} } catch(e) { data.value = {}; applied.value = null; error(e) } finally { loading.value = false }
}
async function exportFile() { exporting.value = true; try { await api.exportEmployeeProfitSummary(applied.value) } catch(e) { error(e) } finally { exporting.value = false } }
async function downloadReview(row) { if(!applied.value)return;exporting.value=true;try{await api.exportEmployeeProfitReview({...applied.value,...(row?{reviewRowKey:row.reviewKey}:{})})}catch(e){error(e)}finally{exporting.value=false} }
async function loadConfig() { configLoading.value = true; try { const r = await api.getCommissionConfig({month:month.value,storeId:storeId.value}); config.value = r.data; config.value.employees.forEach(e => {e.storeName = config.value.stores.find(s => s.storeId === e.storeId)?.storeName || ''}) } catch(e) { config.value = {employees:[],stores:[]}; error(e) } finally { configLoading.value = false } }
async function openConfig() { month.value = dates.value?.[0]?.slice(0,7) || local.slice(0,7); configOpen.value = true; await loadConfig() }
async function save(type,row) {
  saving.value = true
  try { await api.saveCommissionConfig({month:month.value,entityType:type,entityId:type==='staff'?row.staffId:row.storeId,amount:type==='staff'?row.commissionBase:row.breakEvenLine,revision:row.revision}); ElMessage.success('已保存'); await loadConfig(); await load() } catch(e) {error(e)} finally {saving.value=false}
}
onMounted(async()=>{try{const r=await api.getDashboardFilters(); filters.value=r.data || filters.value}catch(e){error(e)} await load()})
</script>
<style scoped>
.toolbar{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:18px}.panels{margin-bottom:18px}.panels strong{display:block;font-size:21px;margin-top:12px}.note{margin-bottom:16px}h4{margin:20px 0 12px}
</style>
