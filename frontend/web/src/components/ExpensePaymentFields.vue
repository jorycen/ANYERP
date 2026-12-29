<template>
  <template v-if="paymentMethod === 'PERSONAL_ADVANCE' && recipient.mode === 'EXTERNAL_PERSON'">
    <el-form-item label="开户行" required><el-input :model-value="recipient.bankName" maxlength="128" @update:model-value="bankName => set({ bankName })" /></el-form-item>
    <el-form-item label="银行账号" required><el-input :model-value="recipient.accountNumber" maxlength="128" inputmode="numeric" @update:model-value="accountNumber => set({ accountNumber })" /></el-form-item>
  </template>
  <el-form-item v-else-if="paymentMethod === 'PERSONAL_ADVANCE'" label="收款信息"><el-tag>{{ employeeName }} · 支付至员工账户</el-tag></el-form-item>
  <template v-else-if="paymentMethod !== 'PROFIT_DEDUCTION'">
    <el-form-item v-if="accounts.length > 1" label="收款账户"><el-select :model-value="recipient.accountId" @change="chooseAccount"><el-option v-for="row in accounts" :key="row.account_id" :value="row.account_id" :label="accountText(row)" /></el-select></el-form-item>
    <el-form-item label="收款账号" required><el-input :model-value="paymentText" type="textarea" :rows="4" maxlength="2000" placeholder="填写收款账户名称、开户银行、账号等付款信息" @update:model-value="manualAccount" /></el-form-item>
  </template>
  <el-dialog v-model="searchVisible" title="查询公司合作伙伴" width="1100px" append-to-body>
    <el-input v-model="keyword" placeholder="输入合作伙伴名称" clearable @keyup.enter="search(keyword)"><template #append><el-button @click="search(keyword)">查询</el-button></template></el-input>
    <el-table v-loading="searching" :data="matches" max-height="350" @row-dblclick="chooseSupplier($event.supplier_id)">
      <el-table-column prop="name" label="供应商名称" /><el-table-column label="操作" width="80"><template #default="{ row }"><el-button link type="primary" @click="chooseSupplier(row.supplier_id)">选择</el-button></template></el-table-column>
      <template #empty>未找到供应商，请手工填写付款账号</template>
    </el-table>
  </el-dialog>
  <el-form-item label="附件凭证" required>
    <AttachmentPicker category="expense" label="选择凭证（可多选）" :disabled="disabled"
      accept=".jpg,.jpeg,.png,.webp,.gif,.heic,.heif,.pdf,.xls,.xlsx" :remaining="20 - attachments.length"
      @busy="uploading = $event" @uploaded="emit('update:attachments', [...attachments, ...$event])" />
    <div v-for="(file, index) in attachments" :key="index"><el-button link @click="open(file)">{{ file.name || '费用凭证' }}</el-button><el-button link type="danger" :disabled="uploading || disabled" @click="$emit('update:attachments', attachments.filter((_, i) => i !== index))">移除</el-button></div>
    <div>图片、PDF 或 Excel，1–20 份，每份不超过 10MB。选文件时可按 Ctrl+A 全选。</div>
  </el-form-item>
</template>
<script setup>
import { computed, onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
import api from '../api'
import AttachmentPicker from './AttachmentPicker.vue'
const props = defineProps({ disabled: Boolean, recipient: { type: Object, default: () => ({}) }, employeeName: String, paymentMethod: String, attachments: { type: Array, default: () => [] } })
const emit = defineEmits(['update:recipient', 'update:attachments', 'supplier-selected'])
const suppliers = ref([]), uploading = ref(false)
const searchVisible = ref(false), keyword = ref('')
const matches = ref([]), searching = ref(false)
let requestId = 0
async function search(value) {
  const id = ++requestId
  keyword.value = value || ''
  matches.value = []
  searching.value = searchVisible.value = true
  try {
    const result = await api.getExpenseFormOptions({ supplierKeyword: keyword.value })
    if (id === requestId) matches.value = result.data.suppliers
  } catch { ElMessage.error('查询失败，请重试') }
  finally { if (id === requestId) searching.value = false }
}
const accounts = computed(() => suppliers.value.find(row => row.supplier_id === props.recipient.supplierId)?.accounts || [])
const set = patch => emit('update:recipient', { ...props.recipient, ...patch })
const accountText = row => [row.company_name, row.bank_name, row.account_number].filter(Boolean).join('\n')
const paymentText = computed(() => props.recipient.paymentText || (props.recipient.accountNumber ? [props.recipient.payeeName, props.recipient.bankName, props.recipient.accountNumber].filter(Boolean).join('\n') : ''))
function chooseSupplier(id) {
  const supplier = matches.value.find(row => row.supplier_id === id)
  if (!supplier) return
  suppliers.value = [supplier]
  const row = supplier.accounts?.[0]
  emit('update:recipient', { source: 'SUPPLIER', supplierId: id, accountId: row?.account_id || '', payeeName: row?.company_name || supplier.name, bankName: row?.bank_name || '', accountNumber: row?.account_number || '', paymentText: row ? accountText(row) : '' })
  emit('supplier-selected', supplier.name)
  searchVisible.value = false
  if (!row) ElMessage.info('该供应商暂无收款账户，请手工填写付款账号')
}
function chooseAccount(id) { const row = accounts.value.find(row => row.account_id === id); if (row) set({ accountId: id, payeeName: row.company_name || '', bankName: row.bank_name, accountNumber: row.account_number, paymentText: accountText(row) }) }
function manualAccount(value) { set({ accountId: '', payeeName: '', bankName: '', accountNumber: '', paymentText: value }) }
defineExpose({ search, uploading })
async function open(file) {
  let url = typeof file === 'string' ? file : file.url
  if (url?.startsWith('cloud://')) { const result = await api.resolveCloudFileUrls([url]); url = result.data?.items?.[0]?.url }
  if (url) window.open(url, '_blank', 'noopener')
}
onMounted(async () => { try { const result = await api.getExpenseFormOptions(); suppliers.value = result.data?.suppliers || [] } catch (error) { ElMessage.error('收款方账户加载失败，可手工填写本单收款信息') } })
</script>
