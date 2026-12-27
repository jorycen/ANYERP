<template>
  <el-card shadow="never">
    <template #header><strong>商场销量查询</strong></template>
    <el-form inline @submit.prevent="search">
      <el-form-item label="上报日期">
        <el-date-picker v-model="dates" type="daterange" value-format="YYYY-MM-DD"
          start-placeholder="开始日期" end-placeholder="结束日期" range-separator="至" />
      </el-form-item>
      <el-form-item label="订单号">
        <el-input v-model.trim="orderNo" clearable placeholder="输入销售订单号" />
      </el-form-item>
      <el-form-item>
        <el-button type="primary" native-type="submit">查询</el-button>
        <el-button @click="reset">重置</el-button>
      </el-form-item>
    </el-form>
    <el-alert v-if="error" type="error" :title="error" :closable="false" />
    <el-table v-else v-loading="loading" :data="rows" row-key="order_id" border
      empty-text="暂无已上报订单">
      <el-table-column type="expand">
        <template #default="{ row }">
          <el-table :data="row.OrderItems" empty-text="暂无商品明细" stripe>
            <el-table-column prop="product_name" label="商品名称" min-width="180" />
            <el-table-column prop="pn_code" label="PN" min-width="140" />
            <el-table-column prop="sn_code" label="SN" min-width="160" />
            <el-table-column prop="quantity" label="数量" width="80" align="right" />
            <el-table-column prop="sale_price" label="单价（元）" align="right" width="125" />
            <el-table-column prop="subtotal" label="小计（元）" align="right" width="125" />
          </el-table>
        </template>
      </el-table-column>
      <el-table-column label="上报时间" width="180">
        <template #default="{ row }">{{ time(row.mall_report_time) }}</template>
      </el-table-column>
      <el-table-column label="门店" min-width="145">
        <template #default="{ row }">{{ row.Store?.name || row.store_name || '—' }}</template>
      </el-table-column>
      <el-table-column prop="order_no" label="销售订单号" min-width="220" />
      <el-table-column label="上报人" min-width="105">
        <template #default="{ row }">{{ row.mall_report_staff_name || '—' }}</template>
      </el-table-column>
      <el-table-column prop="actual_payment" label="订单实付（元）" align="right" width="145" />
      <el-table-column label="下单时间" width="180">
        <template #default="{ row }">{{ time(row.create_time) }}</template>
      </el-table-column>
    </el-table>
    <el-pagination v-if="total" layout="total, prev, pager, next" :total="total"
      :current-page="page" :page-size="20" @current-change="load" />
  </el-card>
</template>

<script setup>
import { ref, onMounted } from 'vue'
import api from '../api'

const dates = ref([])
const orderNo = ref('')
const rows = ref([])
const page = ref(1)
const total = ref(0)
const loading = ref(false)
const error = ref('')
const clock = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'medium'
})
function time(value) {
  if (!value) return '—'
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)) return value
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '—' : clock.format(date)
}

let filters = {}
let requestId = 0
async function load(nextPage) {
  const id = ++requestId
  loading.value = true
  error.value = ''
  try {
    const res = await api.getSalesList({ ...filters, onlyReportedToMall: 1, page: nextPage, pageSize: 20 })
    if (id !== requestId) return
    if (res.code !== 0 || !Array.isArray(res.data?.list)) throw new Error(res.message || '查询失败')
    rows.value = res.data.list
    total.value = res.data.pagination?.total ?? res.data.total
    page.value = nextPage
  } catch (err) {
    if (id !== requestId) return
    rows.value = []
    total.value = 0
    error.value = err.message || '商场销量查询失败'
  } finally {
    if (id === requestId) loading.value = false
  }
}
function search() {
  const [reportStartDate, reportEndDate] = dates.value || []
  filters = { reportStartDate, reportEndDate, orderNo: orderNo.value }
  return load(1)
}
function reset() {
  dates.value = []
  orderNo.value = ''
  return search()
}
onMounted(search)
</script>

<style scoped>
.el-pagination { margin-top: 18px; justify-content: flex-end; }
</style>
