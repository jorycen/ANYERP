<template>
  <div class="freight-page">
    <el-card>
      <template #header><span>运费管理</span></template>
      <el-tabs v-model="activeTab">
        <el-tab-pane label="运费记录" name="records">
          <div class="filter-row">
            <el-date-picker v-model="filters.dates" type="daterange" value-format="YYYY-MM-DD" start-placeholder="开始日期" end-placeholder="结束日期" />
            <el-select v-model="filters.storeId" clearable filterable placeholder="全部门店" style="width: 180px"><el-option v-for="store in stores" :key="store.store_id" :label="store.name" :value="store.store_id" /></el-select>
            <el-select v-model="filters.platformId" clearable placeholder="全部平台" style="width: 160px"><el-option v-for="platform in platforms" :key="platform.platform_id" :label="platform.platform_name" :value="platform.platform_id" /></el-select>
            <el-select v-model="filters.sourceType" clearable placeholder="运费来源" style="width:150px">
              <el-option v-for="(label, value) in sourceLabels" :key="value" :value="value" :label="label" />
            </el-select>
            <el-input v-model.trim="filters.expressNo" maxlength="128" clearable placeholder="完整快递单号，可扫码" style="width:230px" @keyup.enter="searchRecords" />
            <el-button type="primary" @click="searchRecords">查询</el-button>
            <el-button @click="resetFilters">重置</el-button>
            <el-button type="success" @click="exportRecords">导出全部记录</el-button>
            <el-button type="primary" plain @click="openIndependent">新增运费单</el-button>
            <el-button :disabled="!selectedFreight.length" @click="openBatchAssignment">批量分派</el-button>
          </div>
          <el-table :data="records" v-loading="loading" border @selection-change="value => selectedFreight = value">
            <el-table-column type="selection" width="45" :selectable="canAssign" />
            <el-table-column prop="source_no" label="来源单号" min-width="170" />
            <el-table-column label="来源类型" width="120"><template #default="{ row }">{{ sourceLabels[row.source_type] || row.source_type }}</template></el-table-column>
            <el-table-column prop="express_no" label="快递单号" min-width="165" />
            <el-table-column prop="platform_name" label="配送平台" width="120" />
            <el-table-column prop="amount" label="运费金额" width="120"><template #default="{ row }">¥{{ money(row.amount) }}</template></el-table-column>
            <el-table-column label="平台实结" width="120"><template #default="{ row }">{{ row.actual_cents == null ? '—' : `¥${money(Number(row.actual_cents) / 100)}` }}</template></el-table-column>
            <el-table-column label="关联销售订单" min-width="190"><template #default="{ row }">{{ row.linked_order_no || (row.related_order_nos || []).join('、') || '-' }}</template></el-table-column>
            <el-table-column label="归属单位" min-width="180"><template #default="{ row }">{{ row.source_type === 'transfer' ? `${row.from_store_name || '-'} → ${row.to_store_name || '-'}` : row.store_name || row.attribution_unit_name }}</template></el-table-column>
            <el-table-column prop="status" label="状态" width="90"><template #default="{ row }">{{ row.status === 'cancelled' ? '已取消' : row.status === 'draft' ? '草稿' : '生效' }}</template></el-table-column>
            <el-table-column prop="create_user" label="创建人" width="110" />
            <el-table-column prop="create_time" label="创建时间" min-width="170" />
            <el-table-column label="认领处理" width="140">
              <template #default="{ row }">
                <el-button v-if="['unclaimed', 'assigned', 'disputed', 'transfer_requested'].includes(row.claim_status)" link type="primary"
                  @click="openAssignment(row)">分派运费</el-button>
                <span v-else-if="row.claim_status === 'claimed'">已认领</span>
              </template>
            </el-table-column>
          </el-table>
          <div class="pager"><el-pagination v-model:current-page="page" v-model:page-size="pageSize" :total="total" :page-sizes="[20, 50, 100]" layout="total, sizes, prev, pager, next" @current-change="loadRecords" @size-change="loadRecords" /></div>
        </el-tab-pane>
        <el-tab-pane label="预付账户与对账" name="prepaid" lazy><PrepaidFreightPanel :platforms="platforms" /></el-tab-pane>
        <el-tab-pane label="运费归属单位" name="units" lazy>
          <div class="platform-toolbar"><el-button @click="openUnit()">新增归属单位</el-button></div>
          <el-table :data="attributionUnits" border>
            <el-table-column prop="unit_name" label="归属单位" />
            <el-table-column prop="distributor_id" label="经销商 ID" />
            <el-table-column label="操作" width="100">
              <template #default="{ row }"><el-button link @click="openUnit(row)">设置成员</el-button></template>
            </el-table-column>
          </el-table>
        </el-tab-pane>
        <el-tab-pane label="配送平台配置" name="platforms">
          <div class="platform-toolbar"><el-button type="primary" @click="openPlatform()">新增平台</el-button></div>
          <el-table :data="platformsAll" border>
            <el-table-column prop="platform_name" label="平台名称" />
            <el-table-column prop="sort_order" label="排序" width="100" />
            <el-table-column label="状态" width="100"><template #default="{ row }">{{ row.status ? '启用' : '停用' }}</template></el-table-column>
            <el-table-column label="操作" width="180"><template #default="{ row }"><el-button link type="primary" @click="openPlatform(row)">编辑</el-button><el-button v-if="row.status" link type="danger" @click="disablePlatform(row)">停用</el-button></template></el-table-column>
          </el-table>
        </el-tab-pane>
      </el-tabs>
    </el-card>
    <el-dialog v-model="dialogVisible" :title="platformForm.id ? '编辑配送平台' : '新增配送平台'" width="420px">
      <el-form label-width="90px"><el-form-item label="平台名称"><el-input v-model="platformForm.name" maxlength="64" /></el-form-item><el-form-item label="排序"><el-input-number v-model="platformForm.sortOrder" :min="0" :max="999" /></el-form-item><el-form-item label="状态"><el-switch v-model="platformForm.status" /></el-form-item></el-form>
      <template #footer><el-button @click="dialogVisible = false">取消</el-button><el-button type="primary" @click="savePlatform">保存</el-button></template>
    </el-dialog>
    <el-dialog v-model="independentVisible" title="新增独立运费单" width="min(650px, 94vw)">
      <el-form label-width="100px">
        <el-form-item label="归属门店">
          <el-select v-model="freightStore" filterable clearable @change="selectFreightStore">
            <el-option v-for="store in stores" :key="store.store_id" :label="store.name" :value="store.store_id" />
          </el-select>
        </el-form-item>
        <el-form-item v-if="myUnits.length" label="归属单位">
          <el-select v-model="freightUnit" filterable clearable @change="selectFreightUnit">
            <el-option v-for="unit in myUnits" :key="unit.unit_id" :label="unit.unit_name" :value="unit.unit_id" />
          </el-select>
        </el-form-item>
        <el-form-item label="费用用途">
          <el-select v-model="independent.purpose">
            <el-option v-for="(label, value) in purposes" :key="value" :label="label" :value="value" />
          </el-select>
        </el-form-item>
        <el-form-item label="配送与支付"><ShipmentFreightFields v-model="independent" :store-id="freightStore" :unit-id="freightUnit" /></el-form-item>
        <el-form-item label="备注"><el-input v-model.trim="independent.remark" maxlength="255" /></el-form-item>
      </el-form>
      <template #footer><el-button type="primary" :loading="freightSaving" @click="saveIndependent">登记并生效</el-button></template>
    </el-dialog>
    <el-dialog v-model="assignmentVisible" title="分派待认领运费" width="min(480px, 94vw)">
      <el-form label-width="90px">
        <el-form-item label="门店">
          <el-select v-model="assignment.storeId" filterable clearable @change="value => { if (value) assignment.unitId = '' }">
            <el-option v-for="store in stores" :key="store.store_id" :label="store.name" :value="store.store_id" />
          </el-select>
        </el-form-item>
        <el-form-item label="归属单位">
          <el-select v-model="assignment.unitId" filterable clearable @change="value => { if (value) assignment.storeId = '' }">
            <el-option v-for="unit in attributionUnits" :key="unit.unit_id" :label="unit.unit_name" :value="unit.unit_id" />
          </el-select>
        </el-form-item>
        <el-form-item label="分派备注"><el-input v-model.trim="assignment.reason" maxlength="255" /></el-form-item>
      </el-form>
      <template #footer><el-button type="primary" :loading="freightSaving" @click="assignFreight">确认分派</el-button></template>
    </el-dialog>
    <el-dialog v-model="unitVisible" title="配置运费归属单位" width="min(480px, 94vw)">
      <el-form label-width="100px">
        <el-form-item label="经销商 ID"><el-input v-model.trim="unitForm.distributorId" :disabled="!!unitForm.id" /></el-form-item>
        <el-form-item label="单位名称"><el-input v-model.trim="unitForm.unitName" /></el-form-item>
        <el-form-item label="授权员工 ID"><el-input v-model.trim="unitForm.staff" placeholder="完整成员列表，用逗号分隔" /></el-form-item>
      </el-form>
      <template #footer><el-button type="primary" :loading="freightSaving" @click="saveUnit">保存归属单位</el-button></template>
    </el-dialog>
  </div>
</template>

<script setup>
import { onMounted, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import api from '../api'
import PrepaidFreightPanel from '../components/PrepaidFreightPanel.vue'
import ShipmentFreightFields from '../components/ShipmentFreightFields.vue'

const activeTab = ref('records')
const loading = ref(false)
const records = ref([])
const selectedFreight = ref([])
const total = ref(0)
const page = ref(1)
const pageSize = ref(20)
const stores = ref([])
const platforms = ref([])
const platformsAll = ref([])
const filters = reactive({ sourceType:'', expressNo:'', dates: [], storeId: '', platformId: '' })
const dialogVisible = ref(false)
const platformForm = reactive({ id: '', name: '', sortOrder: 0, status: true })
const independentVisible = ref(false)
const assignmentVisible = ref(false)
const independent = ref({})
const freightStore = ref('')
const freightUnit = ref('')
const myUnits = ref([])
const freightSaving = ref(false)
const assignment = reactive({})
const attributionUnits = ref([])
const unitVisible = ref(false)
const unitForm = reactive({})
const sourceLabels = { purchase: '采购申请', transfer: '调拨申请', supplement: '销售补录',
  sales_order: '销售订单', independent: '独立运费单', platform_bill: '平台账单' }
const purposes = { purchase: '采购', purchase_return: '退货', transfer: '库存调拨',
  sales: '销售寄件', after_sales: '售后寄件', marketing: '营销物料', other: '其他' }

const money = value => Number(value || 0).toFixed(2)
const queryParams = () => ({ expressNo:filters.expressNo, sourceType:filters.sourceType, startDate: filters.dates?.[0], endDate: filters.dates?.[1], storeId: filters.storeId || undefined, platformId: filters.platformId || undefined, page: page.value, pageSize: pageSize.value })

async function loadRecords () {
  loading.value = true
  try { const res = await api.getFreightRecords(queryParams()); records.value = res.data?.list || []; total.value = res.data?.total || 0 } finally { loading.value = false }
}
async function loadPlatforms () {
  const [active, all, storeRes] = await Promise.all([api.getFreightPlatforms(), api.getFreightPlatforms({ includeDisabled: 1 }), api.getStoreList({ page: 1, pageSize: 500 })])
  platforms.value = active.data || []; platformsAll.value = all.data || []; stores.value = storeRes.data?.list || []
}
function searchRecords () { page.value = 1; loadRecords() }
function resetFilters () { filters.expressNo = ''; filters.sourceType = ''; filters.dates = []; filters.storeId = ''; filters.platformId = ''; page.value = 1; loadRecords() }
function openPlatform (row = null) { Object.assign(platformForm, { id: row?.platform_id || '', name: row?.platform_name || '', sortOrder: row?.sort_order || 0, status: row ? !!row.status : true }); dialogVisible.value = true }
async function savePlatform () { if (!platformForm.name.trim()) return ElMessage.warning('请输入平台名称'); const data = { platformName: platformForm.name.trim(), sortOrder: platformForm.sortOrder, status: platformForm.status ? 1 : 0 }; platformForm.id ? await api.updateFreightPlatform(platformForm.id, data) : await api.createFreightPlatform(data); ElMessage.success('保存成功'); dialogVisible.value = false; await loadPlatforms(); await loadRecords() }
async function disablePlatform (row) { await ElMessageBox.confirm(`确定停用“${row.platform_name}”？`, '提示', { type: 'warning' }); await api.deleteFreightPlatform(row.platform_id); ElMessage.success('已停用'); await loadPlatforms() }
async function exportRecords () { await api.exportFreightRecords(queryParams()); ElMessage.success('导出成功') }

function openIndependent() {
  independent.value = { requestId: window.crypto.randomUUID().replaceAll('-', '') }
  freightStore.value = filters.storeId || ''
  freightUnit.value = ''
  independentVisible.value = true
}

function selectFreightStore(value) {
  if (value) freightUnit.value = ''
  independent.value.accountId = ''
}

function selectFreightUnit(value) {
  if (value) freightStore.value = ''
  independent.value.accountId = ''
}

async function saveIndependent() {
  if (freightSaving.value) return
  freightSaving.value = true
  try {
    await api.createIndependentFreight({ ...independent.value, storeId: freightStore.value, unitId: freightUnit.value })
    independentVisible.value = false
    ElMessage.success('运费单已生效')
    await loadRecords()
  } finally { freightSaving.value = false }
}

function openAssignment(row) {
  Object.assign(assignment, { freightId: row.freight_id, accountId: row.prepaid_account_id,
    storeId: row.store_id || '', unitId: row.attribution_unit_id || '', reason: '', freightIds: null })
  assignmentVisible.value = true
}

const canAssign = row => ['unclaimed', 'assigned', 'disputed', 'transfer_requested'].includes(row.claim_status)

function openBatchAssignment() {
  const accountId = selectedFreight.value[0]?.prepaid_account_id
  if (!accountId || selectedFreight.value.some(row => row.prepaid_account_id !== accountId)) {
    return ElMessage.warning('请在同一预付账户内选择运费')
  }
  openAssignment(selectedFreight.value[0])
  assignment.storeId = ''
  assignment.unitId = ''
  assignment.freightIds = selectedFreight.value.map(row => row.freight_id)
}

async function assignFreight() {
  if (freightSaving.value) return
  freightSaving.value = true
  try {
    if (assignment.freightIds) {
      const { data } = await api.batchAssignFreightClaims(assignment.accountId, assignment)
      const failed = data.filter(row => !row.ok)
      if (failed.length) ElMessage.warning(`${failed.length} 笔未分派：${failed[0].message}`)
    } else {
      await api.assignFreightClaim(assignment.accountId, assignment.freightId, assignment)
    }
    assignmentVisible.value = false
    await loadRecords()
  } finally { freightSaving.value = false }
}

function openUnit(row) {
  Object.assign(unitForm, { id: row?.unit_id, distributorId: row?.distributor_id || '',
    unitName: row?.unit_name || '', staff: (row?.staff_ids || []).join(', ') })
  unitVisible.value = true
}

async function saveUnit() {
  if (freightSaving.value) return
  freightSaving.value = true
  try {
    await api.saveFreightAttributionUnit(unitForm.id, {
      distributorId: unitForm.distributorId, unitName: unitForm.unitName,
      staffIds: unitForm.staff.split(/[,，\s]+/).filter(Boolean)
    })
    unitVisible.value = false
    await loadUnits()
  } finally { freightSaving.value = false }
}

async function loadUnits() {
  const [all, own] = await Promise.all([api.listFreightAttributionUnits(), api.getMyFreightAttributionUnits()])
  attributionUnits.value = all.data || []
  myUnits.value = own.data || []
}

onMounted(async () => { await Promise.all([loadPlatforms(), loadUnits()]); await loadRecords() })
</script>

<style scoped>
.filter-row,.platform-toolbar{display:flex;gap:12px;align-items:center;margin-bottom:16px;flex-wrap:wrap}.pager{display:flex;justify-content:flex-end;margin-top:16px}.freight-page{padding:4px}
</style>
