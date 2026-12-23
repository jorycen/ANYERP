<template>
  <div class="shipment-fields">
    <el-select :model-value="modelValue.platformId" placeholder="配送平台" aria-label="配送平台"
      @update:model-value="platformId => change({ platformId, accountId: '' })">
      <el-option v-for="platform in platforms" :key="platform.platform_id"
        :label="platform.platform_name" :value="platform.platform_id" />
    </el-select>
    <el-input :model-value="modelValue.expressNo" maxlength="128" placeholder="快递单号" aria-label="快递单号"
      @update:model-value="expressNo => change({ expressNo })" />
    <el-input :model-value="modelValue.amount" placeholder="运费金额（元）" aria-label="运费金额（元）"
      @update:model-value="amount => change({ amount })" />
    <el-date-picker :model-value="modelValue.businessDate" type="date" value-format="YYYY-MM-DD"
      placeholder="运费发生日" aria-label="运费发生日" @update:model-value="businessDate => change({ businessDate })" />
    <el-select :model-value="modelValue.paymentMode" placeholder="支付方式" aria-label="支付方式"
      @update:model-value="paymentMode => change({ paymentMode, accountId: '' })">
      <el-option label="预付账户" value="prepaid" />
      <el-option label="员工垫付" value="employee_advance" />
      <el-option label="公司直付" value="company_direct" />
      <el-option label="到付" value="collect" />
    </el-select>
    <el-select v-if="modelValue.paymentMode === 'prepaid'" :model-value="modelValue.accountId"
      :disabled="(!storeId && !unitId) || !modelValue.platformId" placeholder="预付账户" aria-label="预付账户"
      @update:model-value="accountId => change({ accountId })">
      <el-option v-for="account in eligibleAccounts" :key="account.account_id"
        :label="account.account_name" :value="account.account_id" />
    </el-select>
  </div>
</template>

<script setup>
import { computed, onMounted, ref, watch } from 'vue'
import api from '../api'

const props = defineProps({
  modelValue: { type: Object, required: true },
  storeId: { type: String, default: '' },
  unitId: { type: String, default: '' }
})
const emit = defineEmits(['update:modelValue'])
const platforms = ref([])
const accounts = ref([])
const eligibleAccounts = computed(() => accounts.value.filter(row => row.platform_id === props.modelValue.platformId))
const change = patch => emit('update:modelValue', { ...props.modelValue, ...patch })

onMounted(async () => {
  const result = await api.getFreightPlatforms()
  platforms.value = result.data || []
})

watch(() => [props.storeId, props.unitId, props.modelValue.paymentMode], async ([storeId, unitId, mode], _, cleanup) => {
  let active = true
  cleanup(() => { active = false })
  accounts.value = []
  if ((!storeId && !unitId) || mode !== 'prepaid') return
  const result = await api.getFreightAccountOptions(storeId, unitId)
  if (active) accounts.value = result.data || []
}, { immediate: true })
</script>

<style scoped>
.shipment-fields {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(155px, 1fr));
  gap: 10px;
  width: 100%;
}
.shipment-fields :deep(.el-date-editor) { width: 100%; }
</style>
