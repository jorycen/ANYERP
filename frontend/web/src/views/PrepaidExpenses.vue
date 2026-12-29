<template>
  <div class="finance-page">
    <el-card>
      <template #header>快递预付账户</template>
      <PrepaidFreightPanel :platforms="platforms" />
    </el-card>
  </div>
</template>

<script setup>
import { onMounted, ref } from 'vue'
import api from '../api'
import PrepaidFreightPanel from '../components/PrepaidFreightPanel.vue'

const platforms = ref([])
onMounted(async () => {
  platforms.value = (await api.getFreightPlatforms()).data || []
})
</script>
