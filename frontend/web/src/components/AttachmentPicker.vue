<template>
  <input ref="picker" hidden type="file" multiple :accept="accept" :disabled="disabled || running" @change="pick" />
  <el-button :loading="running" :disabled="disabled || remaining <= 0" @click="picker.click()">
    {{ running ? progress : label }}
  </el-button>
  <el-alert v-if="failures.length" type="warning" title="以下文件未上传，请重新选择" @close="failures = []">
    <div v-for="(message, i) in failures" :key="i">{{ message }}</div>
  </el-alert>
</template>
<script setup>
import { ref } from 'vue'
import { ElMessage } from 'element-plus'
import api from '../api'
import { uploadBatch } from '../utils/attachmentBatch.mjs'

const props = defineProps({ category: String, label: String, accept: String, remaining: Number, disabled: Boolean })
const emit = defineEmits(['uploaded', 'busy'])
const picker = ref(null), running = ref(false), progress = ref(''), failures = ref([])
async function pick(event) {
  const files = Array.from(event.target.files || [])
  event.target.value = ''
  if (running.value || props.disabled || !files.length) return
  running.value = true
  emit('busy', true)
  try {
    const result = await uploadBatch(files, props.remaining, file => api.uploadFile(file, props.category),
      (index, count) => { progress.value = `上传中 ${index}/${count}` })
    failures.value = result.failed
    if (result.uploaded.length) emit('uploaded', result.uploaded)
  } catch (error) {
    ElMessage.warning(error.message)
  } finally {
    running.value = false
    emit('busy', false)
  }
}
</script>
