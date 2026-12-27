<template>
  <div class="purchase-basis-fields">
    <div class="basis-line">
      <el-select :model-value="invoiceType" placeholder="请选择采购凭证类型" aria-label="约定采购凭证"
                 :loading="loading" @change="selectInvoice">
        <el-option v-for="option in options.invoiceTypes" :key="option.value" :label="option.label" :value="option.value" />
      </el-select>
    </div>
    <div class="basis-note" v-if="loadError">无法读取采购选项 <el-button link type="primary" @click="load">重试</el-button></div>
    <div class="basis-note" v-else>
      <span v-if="preference">供应商偏好为{{ preference }}，请按本次约定选择。</span>
      专票13%按含税处理，收据按未税处理。不同凭证请分单。填写最终应付单价，系统不会另加税。
    </div>
  </div>
</template>

<script setup>
import { onMounted, ref } from 'vue'
import api from '../api'
const props = defineProps({ invoiceType: String, preference: String, initialOptions: Object })
const emit = defineEmits(['change'])
const options = ref({ invoiceTypes: [] })
const loadError = ref(false)
const loading = ref(false)
async function load() {
  loading.value = true
  try {
    const res = await api.getPurchaseBasisOptions()
    if (res.code !== 0 || !res.data?.invoiceTypes?.length) throw Error()
    options.value = res.data
    loadError.value = false
  } catch { loadError.value = true }
  finally { loading.value = false }
}
function selectInvoice(invoiceType) {
  const option = options.value.invoiceTypes.find(row => row.value === invoiceType)
  if (option) emit('change', { invoiceType })
}
onMounted(() => {
  if (props.initialOptions?.invoiceTypes?.length) options.value = props.initialOptions
  else load()
})
</script>

<style scoped>
.purchase-basis-fields { width:100% }
.basis-line { display:grid; grid-template-columns:repeat(auto-fit,minmax(152px,1fr)); gap:10px }
.basis-note { line-height:1.5; font-size:13px; color:var(--el-text-color-secondary); margin-top:5px }
</style>
