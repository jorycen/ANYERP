<template>
  <el-dialog v-model="visible" :title="title" width="min(480px, 94vw)">
    <el-form label-width="90px" @submit.prevent="save">
      <el-form-item label="发票类型" required>
        <el-select v-model="invoiceType" @change="rate = ''" placeholder="请选择发票类型" style="width: 100%">
          <el-option v-for="type in invoiceTypes" :key="type" :value="type" :label="type" />
        </el-select>
      </el-form-item>
      <el-form-item v-if="editRate && invoiceType && invoiceType !== '无发票'" label="票面税率">
        <el-input v-model.trim="rate" inputmode="decimal" placeholder="选填，例如 6"><template #append>%</template></el-input>
      </el-form-item>
      <el-form-item v-if="needsReason" label="确认依据" required>
        <el-input v-model.trim="reason" type="textarea" maxlength="512" show-word-limit />
      </el-form-item>
    </el-form>
    <template #footer>
      <el-button :disabled="saving" @click="visible = false">取消</el-button>
      <el-button type="primary" :loading="saving" :disabled="!invoiceType || (needsReason && !reason)" @click="save">确认</el-button>
    </template>
  </el-dialog>
</template>

<script setup>
import { ref } from 'vue'
import { ElMessage } from 'element-plus'

const invoiceTypes = ['专票', '普票', '无发票']
const visible = ref(false)
const title = ref('')
const invoiceType = ref('')
const rate = ref('')
const editRate = ref(false)
const reason = ref('')
const needsReason = ref(true)
const saving = ref(false)
let submit

function open({ heading, initialType, onSave, requireReason = true, allowRate = false, initialRate = null }) {
  editRate.value = allowRate
  rate.value = initialRate == null ? '' : String(initialRate)
  needsReason.value = requireReason
  title.value = heading
  invoiceType.value = invoiceTypes.includes(initialType) ? initialType : ''
  reason.value = ''
  submit = onSave
  visible.value = true
}

async function save() {
  if (saving.value || !invoiceType.value || (needsReason.value && !reason.value)) return
  saving.value = true
  try {
    const result = await submit({ invoiceType: invoiceType.value, reason: reason.value, ...(editRate.value ? { invoiceTaxRate: invoiceType.value === '无发票' ? null : rate.value || null } : {}) })
    if (result.code !== 0) throw new Error(result.message || '保存发票类型失败')
    ElMessage.success(result.message)
    visible.value = false
  } catch (error) {
    ElMessage.error(error.response?.data?.message || error.message || '保存发票类型失败')
  } finally {
    saving.value = false
  }
}

defineExpose({ open })
</script>
