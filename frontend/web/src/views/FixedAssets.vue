<template>
  <main class="ledger">
    <header>
      <h2>固定资产管理</h2>
      <div v-if="opts.finance" class="actions">
        <el-button :disabled="busy" @click="download('template')">下载模板</el-button>
        <el-upload accept=".xlsx" :show-file-list="false" :http-request="importRows" :disabled="busy">
          <el-button :loading="busy">批量导入</el-button>
        </el-upload>
        <el-button :disabled="busy || loading" @click="download('export')">导出台账</el-button>
        <el-button type="primary" @click="open('建档')">新增资产</el-button>
      </div>
    </header>
    <el-alert v-if="error" :title="error" type="error" :closable="false">
      <el-button link @click="init">重新加载</el-button>
    </el-alert>
    <el-tabs v-model="filters.kind" @tab-change="search">
      <el-tab-pane label="全部资产" name="all" />
      <el-tab-pane v-for="kind in opts.kinds" :key="kind" :label="kind" :name="kind" />
    </el-tabs>
    <form class="filters" @submit.prevent="search">
      <el-select v-for="field in storeFields" :key="field.key" v-model="filters[field.key]" filterable clearable :placeholder="field.label">
        <el-option v-for="x in opts.stores" :key="x.id" :value="x.id" :label="x.name" />
      </el-select>
      <el-select v-model="filters.category" filterable clearable placeholder="资产分类">
        <el-option v-for="x in opts.categories" :key="x" :value="x" />
      </el-select>
      <el-select v-model="filters.status" clearable placeholder="使用状态">
        <el-option v-for="x in opts.statuses" :key="x" :value="x" />
      </el-select>
      <el-input v-model.trim="filters.keyword" clearable placeholder="编号、名称、型号、SN、保管人或位置" />
      <el-select v-if="!opts.own" v-model="filters.scope">
        <el-option label="正常台账" value="active" />
        <el-option label="待处理申请" value="pending" />
        <el-option v-if="opts.finance" label="已删除记录" value="deleted" />
      </el-select>
      <el-button type="primary" native-type="submit">查询</el-button>
      <el-button @click="reset">重置</el-button>
    </form>
    <section class="balance">
      <span>{{ applied.scope === 'deleted' ? '已删除' : applied.scope === 'pending' ? '待处理' : '查询结果' }} <b>{{ result.total ?? '—' }}</b> 件</span>
      <span v-if="opts.finance">原值合计 <b>{{ money(result.amount) }}</b></span>
      <el-button link type="primary" @click="summary = true">分类汇总</el-button>
    </section>
    <el-table v-loading="loading" :data="result.list" row-key="code" empty-text="暂无符合条件的资产" stripe>
      <el-table-column label="资产名称 / 编号" min-width="205" fixed>
        <template #default="{row}">
          <el-button link type="primary" @click="details(row)">{{ row.name }}</el-button>
          <div class="sub">{{ row.code }}</div>
        </template>
      </el-table-column>
      <el-table-column label="管理类别 / 分类" min-width="125">
        <template #default="{row}">{{ row.kind }}<div class="sub">{{ row.category }}</div></template>
      </el-table-column>
      <el-table-column label="归属门店" prop="store" min-width="135" />
      <el-table-column label="存放地点" min-width="145">
        <template #default="{row}">{{ row.site }}<div class="sub">{{ row.place }}</div></template>
      </el-table-column>
      <el-table-column prop="keeper" label="保管人" width="95" />
      <el-table-column prop="bought" label="购入日期" width="110" />
      <el-table-column v-if="opts.finance" label="原值（元）" align="right" min-width="120">
        <template #default="{row}">{{ money(row.cost) }}</template>
      </el-table-column>
      <el-table-column label="状态" width="112">
        <template #default="{row}">
          <el-tag :type="row.deleted || row.status === '已报废' ? 'info' : row.status === '使用中' ? 'success' : 'warning'">{{ row.deleted ? '已删除' : row.status }}</el-tag>
          <div v-if="row.pending" class="pending">申请{{ row.pending.type }}</div>
        </template>
      </el-table-column>
      <el-table-column label="操作" fixed="right" :width="opts.finance ? 175 : 100">
        <template #default="{row}">
          <el-button link type="primary" @click="details(row)">详情</el-button>
          <template v-if="!row.deleted && row.status !== '已报废'">
            <template v-if="opts.finance">
              <template v-if="row.pending">
                <el-button link type="primary" @click="open(row.pending.type,row)">处理</el-button>
                <el-button link @click="open('退回',row)">退回</el-button>
              </template>
              <template v-else>
                <el-button link type="primary" @click="open('编辑',row)">编辑</el-button>
                <el-dropdown @command="action => open(action,row)">
                  <el-button link type="primary">更多 ▾</el-button>
                  <template #dropdown><el-dropdown-menu>
                    <el-dropdown-item command="调拨">调拨</el-dropdown-item>
                    <el-dropdown-item command="报废">报废</el-dropdown-item>
                    <el-dropdown-item v-if="row.canDelete" command="删除" divided>删除误建档</el-dropdown-item>
                  </el-dropdown-menu></template>
                </el-dropdown>
              </template>
            </template>
            <el-button v-else-if="opts.manager && !row.pending" link type="primary" @click="open('申请',row)">申请</el-button>
          </template>
        </template>
      </el-table-column>
    </el-table>
    <el-pagination layout="total, prev, pager, next" :current-page="page" :page-size="20" :total="result.total || 0" @current-change="load" />
    <el-drawer v-model="summary" title="资产汇总" size="min(540px, 100%)">
      <el-select v-model="group" @change="load(page)">
        <el-option v-for="(label,key) in groupLabels" :key="key" :value="key" :label="label" />
      </el-select>
      <el-table v-loading="loading" :data="result.groups">
        <el-table-column :label="groupLabels[group]" prop="name" />
        <el-table-column label="件数" prop="count" width="80" align="right" />
        <el-table-column v-if="opts.finance" label="原值合计" align="right">
          <template #default="{row}">{{ money(row.amount) }}</template>
        </el-table-column>
      </el-table>
    </el-drawer>
    <el-drawer v-model="showDetails" title="资产档案" size="min(620px, 100%)">
      <el-descriptions :column="2" border>
        <el-descriptions-item v-for="(label,key) in labels" :key="key" :label="label">{{ current[key] === '' ? '—' : current[key] ?? '—' }}</el-descriptions-item>
      </el-descriptions>
      <p v-if="current.pending">{{ current.pending.actor }}申请{{ current.pending.type }} · {{ current.pending.reason }}</p>
      <el-button v-for="(file,i) in current.files" :key="file" link type="primary" @click="preview(file)">附件 {{ i + 1 }}</el-button>
      <template v-if="opts.finance">
        <h3>变更记录</h3>
        <el-timeline v-loading="historyBusy">
          <el-timeline-item v-for="event in events" :key="event.id" :timestamp="event.time" placement="top">
            <strong>{{ event.action }} · {{ event.actor }}</strong>
            <p>{{ event.reason }}</p>
            <details><summary>当时的资产档案</summary>
              <p v-for="(label,key) in labels" :key="key">{{ label }}　{{ event.snapshot[key] === '' ? '—' : event.snapshot[key] ?? '—' }}</p>
              <el-button v-for="(file,i) in event.snapshot.files" :key="file" link type="primary" @click="preview(file)">附件 {{ i+1 }}</el-button>
            </details>
          </el-timeline-item>
        </el-timeline>
      </template>
    </el-drawer>
    <el-dialog v-model="showForm" :title="action + '资产'" width="min(720px, 96%)" :close-on-click-modal="false" :show-close="!busy" :close-on-press-escape="!busy">
      <p v-if="current.code">{{ current.name }} · {{ current.code }} · {{ current.store }}</p>
      <el-alert v-if="current.pending" :title="current.pending.actor + '申请' + current.pending.type + ' · ' + current.pending.reason" :closable="false" />
      <el-form label-position="top" class="asset-form" :disabled="busy" @submit.prevent>
        <template v-if="editing">
          <el-form-item label="管理类别" required>
            <el-radio-group v-model="form.kind"><el-radio-button v-for="x in opts.kinds" :key="x" :value="x">{{ x }}</el-radio-button></el-radio-group>
          </el-form-item>
          <el-form-item label="资产分类" required>
            <el-select v-model="form.category" allow-create filterable default-first-option placeholder="选择或输入新分类">
              <el-option v-for="x in opts.categories" :key="x" :value="x" />
            </el-select>
          </el-form-item>
          <el-form-item label="资产名称" required><el-input v-model.trim="form.name" maxlength="120" /></el-form-item>
          <el-form-item label="使用状态" required>
            <el-select v-model="form.status"><el-option v-for="x in opts.editStatuses" :key="x" :value="x" /></el-select>
          </el-form-item>
          <el-form-item label="品牌型号"><el-input v-model.trim="form.model" /></el-form-item>
          <el-form-item label="SN"><el-input v-model.trim="form.sn" /></el-form-item>
        </template>
        <template v-if="editing || action === '调拨'">
          <el-form-item :label="action === '调拨' ? '调入门店' : '归属门店'" required>
            <el-select v-model="form.storeId" filterable :disabled="action === '编辑'" @change="chooseStore">
              <el-option v-for="x in opts.stores" :key="x.id" :label="x.name" :value="x.id" />
            </el-select>
          </el-form-item>
          <el-form-item label="保管人">
            <el-select v-model="form.keeperId" filterable clearable>
              <el-option v-for="x in opts.staffByStore?.[form.storeId]" :key="x.id" :label="x.name" :value="x.id">{{ x.name }} · {{ x.id }}</el-option>
            </el-select>
          </el-form-item>
          <el-form-item label="存放门店 / 仓库" required>
            <el-select v-model="form.siteId" filterable @change="form.place = ''">
              <el-option v-for="x in opts.stores" :key="x.id" :label="x.name" :value="x.id" />
            </el-select>
          </el-form-item>
          <el-form-item label="具体位置">
            <el-select v-model="form.place" filterable clearable allow-create default-first-option placeholder="选择库位或输入位置">
              <el-option v-for="x in opts.places?.[form.siteId]" :key="x" :value="x" />
            </el-select>
          </el-form-item>
        </template>
        <template v-if="editing">
          <el-form-item required label="购入日期"><el-date-picker v-model="form.bought" value-format="YYYY-MM-DD" /></el-form-item>
          <el-form-item required label="单件原值（元）"><el-input v-model.trim="form.cost" inputmode="decimal" /></el-form-item>
          <el-form-item label="供应商"><el-input v-model.trim="form.supplier" /></el-form-item>
          <el-form-item label="备注"><el-input v-model="form.remark" maxlength="500" /></el-form-item>
          <el-form-item label="照片、发票或采购凭证" label-position="top" class="wide">
            <el-upload :show-file-list="false" :http-request="upload" :disabled="uploading || form.files.length >= 6" accept="image/*,application/pdf">
              <el-button :loading="uploading">上传附件</el-button>
            </el-upload>
            <el-tag v-for="(file,i) in form.files" :key="file" closable @close="form.files.splice(i,1)">附件 {{ i+1 }}</el-tag>
          </el-form-item>
        </template>
        <el-form-item v-if="action === '申请'" class="wide" label="申请类型">
          <el-radio-group v-model="form.type"><el-radio value="调拨">调拨</el-radio><el-radio value="报废">报废</el-radio></el-radio-group>
        </el-form-item>
        <el-form-item v-if="!editing" class="wide" required label="原因">
          <el-input v-model.trim="form.reason" type="textarea" maxlength="500" :placeholder="action === '申请' ? '请填写原因，调拨请注明调入门店' : '请填写处理原因'" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button :disabled="busy" @click="showForm = false">取消</el-button>
        <el-button :disabled="uploading" :loading="busy" :type="['删除','报废'].includes(action) ? 'danger' : 'primary'" @click="save">{{ editing ? '保存' : '确认' + action }}</el-button>
      </template>
    </el-dialog>
  </main>
</template>

<script setup>
import { computed, onMounted, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import api from '../api'

const opts = ref({}), result = ref({}), page = ref(1), error = ref('')
const loading = ref(false), busy = ref(false), uploading = ref(false)
const initial = () => ({ kind: 'all', scope: 'active', keyword: '' })
const filters = ref(initial()), applied = ref({})
const storeFields = [{ key: 'storeId', label: '归属门店' }, { key: 'siteId', label: '存放门店 / 仓库' }]
const groupLabels = { store: '归属门店', site: '存放门店', place: '具体位置', kind: '管理类别', category: '资产分类', status: '使用状态' }
const group = ref('store'), summary = ref(false)
const showDetails = ref(false), current = ref({}), events = ref([]), historyBusy = ref(false)
const showForm = ref(false), action = ref(''), form = ref({ files: [] })
const editing = computed(() => ['编辑','建档'].includes(action.value))
const labels = computed(() => ({
  code: '资产编号', name: '资产名称', kind: '管理类别', category: '资产分类', model: '品牌型号', sn: 'SN',
  store: '归属门店', site: '存放门店', place: '具体位置', keeper: '保管人', bought: '购入日期', status: '状态',
  ...(opts.value.finance ? { cost: '原值（元）', supplier: '供应商', remark: '备注' } : {})
}))
const money = v => v == null ? '—' : Number(v).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
function unwrap(res) {
  if (res?.code !== 0) throw new Error(res?.message || '操作失败')
  return res.data
}
function fail(err) {
  if (err !== 'cancel' && err !== 'close') ElMessage.error(err.response?.data?.message || err.message || '操作失败')
}
let request = 0
async function load(next = 1) {
  const token = ++request
  loading.value = true
  error.value = ''
  try {
    const data = unwrap(await api.assetList({ ...applied.value, group: group.value, page: next }))
    if (request !== token) return
    if (!data.list.length && next > 1) return load(1)
    result.value = data
    page.value = next
  } catch (err) {
    if (request === token) { result.value = {}; error.value = err.message || '查询失败' }
  } finally {
    if (request === token) loading.value = false
  }
}
function search() {
  const { kind, scope, ...rest } = filters.value
  applied.value = { ...rest, kind: kind === 'all' ? '' : kind, scope,
    pending: scope === 'pending' ? '1' : '', deleted: scope === 'deleted' ? '1' : '' }
  return load(1)
}
function reset() { filters.value = initial(); return search() }
async function init() {
  try { opts.value = unwrap(await api.assetOptions()); await search() }
  catch (err) { error.value = err.message || '资产选项加载失败' }
}
async function details(row) {
  current.value = row
  showDetails.value = true
  events.value = []
  if (!opts.value.finance) return
  historyBusy.value = true
  try {
    const data = unwrap(await api.assetHistory(row.code))
    if (current.value.code === row.code) events.value = data
  } catch (err) { fail(err) }
  finally { if (current.value.code === row.code) historyBusy.value = false }
}
function open(mode, row = {}) {
  current.value = row
  action.value = mode
  form.value = { kind: filters.value.kind === 'all' ? '固定资产' : filters.value.kind,
    status: '使用中', storeId: filters.value.storeId, siteId: filters.value.storeId,
    ...row, files: [...(row.files || [])], reason: '', type: '调拨' }
  if (mode === '调拨') form.value = { storeId: '', siteId: '', reason: '', files: [] }
  showForm.value = true
}
function chooseStore(id) {
  Object.assign(form.value, { siteId: id, keeperId: '', place: '' })
}
async function save() {
  if (busy.value || uploading.value) return
  busy.value = true
  try {
    const row = current.value
    const data = editing.value || action.value === '调拨' ? { ...form.value } : { type: form.value.type, reason: form.value.reason }
    Object.assign(data, { revision: row.revision, action: action.value })
    const res = unwrap(await (row.code ? api.assetChange(row.code, data) : api.assetCreate(data)))
    showForm.value = false
    ElMessage.success(res.assetCode ? '建档成功 · ' + res.assetCode : action.value + '成功')
    await load(row.code ? page.value : 1)
    if (editing.value) opts.value = unwrap(await api.assetOptions())
  } catch (err) { fail(err) }
  finally { busy.value = false }
}
async function download(mode) {
  try { await api.assetWorkbook(mode, mode === 'export' ? applied.value : {}) }
  catch (err) { fail(err) }
}
async function importRows({ file }) {
  if (busy.value) return
  busy.value = true
  try {
    await ElMessageBox.confirm('将按模板逐行新建资产，重复导入会再次建档。确认导入 ' + file.name + '？', '批量建档')
    const data = unwrap(await api.assetImport(file))
    ElMessage.success('已建档 ' + data.count + ' 件')
    await init()
  } catch (err) { fail(err) }
  finally { busy.value = false }
}
async function upload({ file }) {
  uploading.value = true
  const target = form.value
  try {
    const data = unwrap(await api.uploadFile(file, 'fixed-assets'))
    const id = data.fileId || data.url
    if (!id) throw new Error('附件上传失败')
    target.files.push(id)
  } catch (err) { fail(err) }
  finally { uploading.value = false }
}
async function preview(file) {
  try {
    const url = file.startsWith('cloud://') ? unwrap(await api.resolveCloudFileUrls([file])).items[0]?.url : file
    if (!url || (!url.startsWith('https://') && !url.startsWith('/uploads/'))) throw new Error('附件暂不可用')
    window.open(url, '_blank', 'noopener,noreferrer')
  } catch (err) { fail(err) }
}
onMounted(init)
</script>
<style scoped>
.ledger { padding: 20px; background: #fff; color: #20354b; font-variant-numeric: tabular-nums; }
header, .actions, .filters, .balance { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; }
header { justify-content: space-between; margin-bottom: 12px; }
h2 { margin: 0; font-size: 20px; }
h3 { margin: 28px 0 18px; font-size: 16px; }
.actions .el-button, .filters .el-button { margin: 0; }
.filters .el-select { width: 155px; }
.filters .el-input { width: 280px; }
.balance { margin-top: 18px; padding: 12px 16px; background: #edf5f8; border-left: 3px solid #167686; gap: 22px; font-size: 14px; }
.balance b { font-size: 18px; margin-left: 6px; }
.balance .el-button { margin-left: auto; }
.sub { font-size: 12px; color: #61758a; overflow-wrap: anywhere; }
.pending { color: #a35a0a; }
.el-dropdown { vertical-align: middle; margin-left: 10px; }
.el-pagination { margin-top: 18px; justify-content: end; }
.asset-form { display: grid; grid-template-columns: repeat(2, minmax(0,1fr)); gap: 0 18px; margin-top: 12px; }
.asset-form :deep(.el-date-editor) { width: 100%; }
.wide { grid-column: 1 / -1; }
summary { cursor: pointer; color: #167686; }
p { overflow-wrap: anywhere; }
@media (max-width: 640px) {
  .asset-form { grid-template-columns: 1fr; }
  .ledger { padding: 12px; }
  .filters .el-select, .filters .el-input { width: 100%; }
}
</style>
