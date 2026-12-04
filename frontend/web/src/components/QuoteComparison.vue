<template>
  <div class="quote-toolbar">
    <el-input v-model="keyword" placeholder="搜索商品名称或 PN" clearable @keyup.enter="load(1)" />
    <el-button type="primary" :loading="loading" @click="load(1)">查询</el-button>
  </div>
  <el-alert v-if="error" type="error" :title="error" :closable="false" />
  <el-table v-loading="loading" :data="rows" row-key="pn_id" empty-text="暂无可比价的商品">
    <el-table-column type="expand">
      <template #default="{ row }">
        <div class="quote-details">
          <p v-for="vendor in [row.jiahua, row.huiyi].filter(Boolean)" :key="vendor.vendor_code">
            {{ vendor.vendor_code === 'changhong' ? '佳华' : '汇一' }} · {{ vendor.price_type }} {{ money(vendor.price) }} · {{ vendor.source_file_name }} · {{ date(vendor.uploaded_at) }}
            <template v-if="vendor.vendor_code === 'tianjin'"> · 促销 {{ money(vendor.promo) }} · 代理 {{ money(vendor.agent) }}<template v-if="vendor.promo_until"> · 促销截至 {{ vendor.promo_until }}</template></template>
          </p>
          <p v-for="quote in row.details" :key="quote.id">
            {{ quote.vendor }} · 含税 {{ money(quote.taxed) }} · 未税 {{ money(quote.untaxed) }} · {{ date(quote.uploaded_at) }}<br>{{ quote.raw }}
          </p>
          <el-button v-if="row.details.length" size="small" @click="openHistory(row)">历史报价</el-button>
          <details v-if="row.layers.length">
            <summary>销售仓成本明细</summary>
            <p v-for="(layer, index) in row.layers" :key="index">门店 {{ layer.storeId }} · 批次 {{ layer.batch || '—' }} · 剩余 {{ layer.quantity }} · 单位成本 {{ money(layer.unitCost) }} · {{ layer.invoiceType || '票税待核实' }}</p>
          </details>
        </div>
      </template>
    </el-table-column>
    <el-table-column prop="name" label="商品" min-width="180" />
    <el-table-column prop="pn_code" label="PN" min-width="125" />
    <el-table-column label="我的提货价" min-width="125">
      <template #default="{ row }">{{ money(row.average) }}<div>{{ row.averageStatus }}</div></template>
    </el-table-column>
    <el-table-column label="佳华含税" min-width="115">
      <template #default="{ row }">{{ money(row.jiahua?.price) }}<div v-if="row.differences.jiahua !== null">较成本 {{ money(row.differences.jiahua) }}</div></template>
    </el-table-column>
    <el-table-column label="汇一含税" min-width="115">
      <template #default="{ row }">{{ money(row.huiyi?.price) }}<div>{{ row.huiyi?.price_type }}</div><div v-if="row.differences.huiyi !== null">较成本 {{ money(row.differences.huiyi) }}</div></template>
    </el-table-column>
    <el-table-column label="二批最低未税" min-width="125">
      <template #default="{ row }">{{ money(row.untaxed?.untaxed) }}<div>{{ row.untaxed?.vendor }}</div></template>
    </el-table-column>
    <el-table-column label="二批最低含税" min-width="125">
      <template #default="{ row }">{{ money(row.taxed?.taxed) }}<div>{{ row.taxed?.vendor }}</div></template>
    </el-table-column>
  </el-table>
  <el-pagination v-if="total > size" :total="total" :page-size="size" :current-page="page" layout="prev, pager, next, total" @current-change="load" />
  <el-dialog v-model="historyOpen" :title="historyProduct?.name + ' · 二批历史报价'" append-to-body>
    <el-alert v-if="historyError" :title="historyError" type="error" :closable="false" />
    <div v-loading="historyLoading" class="quote-details">
      <p v-for="quote in historyRows" :key="quote.id">
        {{ quote.vendor }} · 含税 {{ money(quote.taxed) }} · 未税 {{ money(quote.untaxed) }} · {{ date(quote.uploaded_at) }}<br>{{ quote.raw }}
      </p>
    </div>
    <el-button :disabled="historyPage <= 1 || historyLoading" @click="loadHistory(historyPage - 1)">上一页</el-button>
    <el-button :disabled="!historyMore || historyLoading" @click="loadHistory(historyPage + 1)">下一页</el-button>
  </el-dialog>
</template>

<script setup>
import { onMounted, ref } from 'vue'
import api from '../api'

const keyword = ref('')
const rows = ref([])
const page = ref(1)
const size = ref(25)
const total = ref(0)
const loading = ref(false)
const error = ref('')
const historyOpen = ref(false)
const historyProduct = ref(null)
const historyRows = ref([])
const historyPage = ref(1)
const historyMore = ref(false)
const historyLoading = ref(false)
const historyError = ref('')
const money = value => value == null ? '—' : `¥${Number(value).toFixed(2)}`
const date = value => value ? new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }) : '—'

async function load(next) {
  if (loading.value) return
  loading.value = true
  error.value = ''
  try {
    const result = await api.get('/inventory/secondary-quotes/comparison', { params: { keyword: keyword.value, page: next } })
    if (result.code !== 0) throw new Error(result.message || '比价查询失败')
    rows.value = result.data.rows
    page.value = result.data.page
    total.value = Number(result.data.total)
    size.value = result.data.size
  } catch (failure) {
    error.value = failure.response?.data?.message || failure.message
    rows.value = []
    total.value = 0
  } finally { loading.value = false }
}

function openHistory(product) {
  historyProduct.value = product
  historyRows.value = []
  historyOpen.value = true
  loadHistory(1)
}

async function loadHistory(next) {
  const pnId = historyProduct.value.pn_id
  historyLoading.value = true
  historyError.value = ''
  try {
    const result = await api.get('/inventory/secondary-quotes/history', { params: { pnId, page: next } })
    if (result.code !== 0) throw new Error(result.message || '历史报价查询失败')
    if (historyProduct.value?.pn_id === pnId) {
      historyRows.value = result.data.rows
      historyPage.value = result.data.page
      historyMore.value = result.data.hasMore
    }
  } catch (failure) {
    historyError.value = failure.response?.data?.message || failure.message
  } finally { historyLoading.value = false }
}

onMounted(() => load(1))
</script>

<style scoped>
.quote-toolbar { display: flex; gap: 12px; margin-bottom: 12px; max-width: 420px; }
.quote-details { padding: 8px 24px; overflow-wrap: anywhere; }
</style>
