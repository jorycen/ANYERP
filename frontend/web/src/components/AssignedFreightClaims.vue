<template>
  <el-button @click="open">待认领运费</el-button>
  <el-dialog v-model="visible" title="待认领运费" width="min(740px, 94vw)">
    <el-button :disabled="!selected.length" @click="chooseBatch('claim')">批量认领</el-button>
    <el-button :disabled="!selected.length" @click="chooseBatch('request_transfer')">批量申请转派</el-button>
    <el-table :data="rows" v-loading="loading" border @selection-change="value => selected = value">
      <el-table-column type="selection" width="45" />
      <el-table-column label="归属单位" min-width="110"><template #default="{ row }">{{ row.store_name || row.attribution_unit_name }}</template></el-table-column>
      <el-table-column prop="express_no" label="快递单号" min-width="135" />
      <el-table-column prop="business_date" label="发生日期" width="115" />
      <el-table-column label="平台实结" width="100">
        <template #default="{ row }">{{ row.actual_cents == null ? '—' : `¥${(Number(row.actual_cents) / 100).toFixed(2)}` }}</template>
      </el-table-column>
      <el-table-column label="操作" width="140">
        <template #default="{ row }">
          <el-button link type="primary" @click="choose(row, 'claim')">认领</el-button>
          <el-button link @click="choose(row, 'request_transfer')">申请转派</el-button>
          <el-button link @click="choose(row, 'dispute')">提出异议</el-button>
        </template>
      </el-table-column>
    </el-table>
    <el-pagination v-model:current-page="page" :page-size="30" :total="total"
      layout="total, prev, pager, next" @current-change="load" />
  </el-dialog>
  <el-dialog v-model="actionVisible" :title="titles[form.action]" width="min(440px, 94vw)">
    <el-form label-width="90px">
      <el-form-item v-if="form.action === 'claim'" label="费用用途">
        <el-select v-model="form.purpose">
          <el-option label="门店经营费用" value="other" />
          <el-option label="门店售后费用" value="after_sales" />
        </el-select>
      </el-form-item>
      <el-form-item v-if="form.action === 'claim' && !form.freightIds" label="关联订单">
        <el-input v-model.trim="form.orderNo" placeholder="本门店已归档销售订单号，选填" />
      </el-form-item>
      <el-form-item :label="form.action === 'claim' ? '备注' : '原因'">
        <el-input v-model.trim="form.reason" type="textarea" maxlength="255" />
      </el-form-item>
    </el-form>
    <template #footer><el-button type="primary" :loading="saving" @click="handle">确认</el-button></template>
  </el-dialog>
</template>

<script setup>
import { reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import api from '../api'

const rows = ref([])
const selected = ref([])
const page = ref(1)
const total = ref(0)
const loading = ref(false)
const saving = ref(false)
const visible = ref(false)
const actionVisible = ref(false)
const form = reactive({})
const titles = { claim: '确认费用归属', request_transfer: '申请财务转派', dispute: '退回财务核查' }

async function open() {
  visible.value = true
  page.value = 1
  await load()
}

async function load() {
  loading.value = true
  try {
    const { data } = await api.listAssignedFreightClaims(page.value)
    rows.value = data.list
    total.value = data.total
  } finally { loading.value = false }
}

function choose(row, action) {
  Object.assign(form, { accountId: row.prepaid_account_id, freightId: row.freight_id, freightIds: null,
    action, purpose: 'other', orderNo: '', reason: '' })
  actionVisible.value = true
}

function chooseBatch(action) {
  const accountId = selected.value[0]?.prepaid_account_id
  if (!accountId || selected.value.some(row => row.prepaid_account_id !== accountId)) {
    return ElMessage.warning('请在同一预付账户内选择运费')
  }
  choose(selected.value[0], action)
  form.freightIds = selected.value.map(row => row.freight_id)
}

async function handle() {
  if (saving.value) return
  saving.value = true
  try {
    if (form.freightIds) {
      const { data } = await api.batchHandleFreightClaims(form.accountId, form)
      const failed = data.filter(row => !row.ok)
      if (failed.length) ElMessage.warning(`${failed.length} 笔未处理：${failed[0].message}`)
    } else {
      await api.handleAssignedFreightClaim(form.accountId, form.freightId, form)
    }
    actionVisible.value = false
    await load()
  } finally { saving.value = false }
}
</script>
