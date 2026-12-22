<template>
  <el-table :data="rows" v-loading="loading" stripe>
    <el-table-column label="类型" width="110"><template #default="{ row }">{{ row.type === 'sales' ? '销售退款' : '定金退款' }}</template></el-table-column>
    <el-table-column prop="number" label="退款单号" min-width="160" />
    <el-table-column prop="original" label="原单号" min-width="160" />
    <el-table-column prop="store" label="门店" />
    <el-table-column prop="customer" label="客户" />
    <el-table-column label="退款去向" min-width="160"><template #default="{ row }">{{ row.method === 'original' ? '原路退回' : row.method === 'specified' ? row.destination || '指定账户' : '未记录' }}</template></el-table-column>
    <el-table-column prop="amount" label="待退款（元）" width="130" />
    <el-table-column label="操作" width="110"><template #default="{ row }"><el-button link type="primary" @click="open(row)">确认完成</el-button></template></el-table-column>
  </el-table>
  <el-dialog v-model="visible" title="确认客户退款已完成" width="480px" :close-on-click-modal="false" :show-close="!saving">
    <el-form v-if="selected" label-width="110px">
      <el-form-item label="退款单号">{{ selected.number }}</el-form-item>
      <el-form-item label="退款金额">¥{{ selected.amount }}</el-form-item>
      <el-form-item label="实际退款账户" required>
        <el-select v-model="accountId" filterable placeholder="请选择实际支出账户">
          <el-option v-for="account in accounts" :key="account.account_id" :value="account.account_id" :label="account.account_name" />
        </el-select>
      </el-form-item>
      <el-form-item v-if="selected.redInvoiceRequired" label="红字发票号码" required><el-input v-model.trim="redInvoiceNo" maxlength="128" /></el-form-item>
    </el-form>
    <template #footer>
      <el-button :disabled="saving" @click="visible = false">取消</el-button>
      <el-button type="primary" :loading="saving" :disabled="!accountId || (selected?.redInvoiceRequired && !redInvoiceNo)" @click="complete">确认已退款</el-button>
    </template>
  </el-dialog>
</template>
<script setup>
import { ref, onMounted } from 'vue'
import { ElMessage } from 'element-plus'
import api from '../api'

const rows = ref([]), accounts = ref([]), selected = ref(null)
const loading = ref(false), saving = ref(false), visible = ref(false)
const accountId = ref(''), redInvoiceNo = ref('')
async function load() {
  loading.value = true
  try {
    const result = await api.getCustomerRefunds()
    if (result.code !== 0) throw new Error(result.message)
    rows.value = result.data
  } catch (error) { ElMessage.error(error.response?.data?.message || error.message || '退款清单加载失败') }
  finally { loading.value = false }
}
async function open(row) {
  selected.value = row
  accountId.value = ''
  redInvoiceNo.value = ''
  accounts.value = []
  visible.value = true
  try {
    const result = await api.getSettlementAccountsBalance({ page: 1, pageSize: 200 })
    if (selected.value !== row) return
    accounts.value = (result.data?.list || []).filter(account => account.account_type === 'FUND' &&
      (!account.distributor_id || account.distributor_id === row.distributorId))
  } catch (error) { ElMessage.error(error.response?.data?.message || error.message || '付款账户加载失败') }
}
async function complete() {
  if (saving.value || !accountId.value) return
  saving.value = true
  try {
    const result = await api.completeCustomerRefund(selected.value.type, selected.value.id, { accountId: accountId.value, redInvoiceNo: redInvoiceNo.value })
    if (result.code !== 0) throw new Error(result.message)
    ElMessage.success(result.message)
    visible.value = false
    await load()
  } catch (error) { ElMessage.error(error.response?.data?.message || error.message || '退款确认失败') }
  finally { saving.value = false }
}
onMounted(load)
</script>
