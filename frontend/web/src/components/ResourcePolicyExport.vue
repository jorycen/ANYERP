<template>
  <el-button :loading="exporting" @click="download">导出</el-button>
</template>

<script setup>
import { ref } from 'vue'
import { ElMessage } from 'element-plus'
import api from '../api'

const props = defineProps({ section: { type: String, required: true }, params: Object, fileName: { type: String, required: true } })
const exporting = ref(false)
async function download() {
  if (exporting.value) return
  exporting.value = true
  try {
    await api.exportInventoryResourcePolicy(props.section, props.params, props.fileName)
  } catch (error) {
    ElMessage.error(error.message || '导出失败')
  } finally {
    exporting.value = false
  }
}
</script>
