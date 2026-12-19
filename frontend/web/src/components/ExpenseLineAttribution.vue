<template>
  <div v-if="application" class="split">
    <span>{{ summary }}</span>
    <el-button type="primary" plain @click="openSplit">分摊</el-button>
    <el-dialog v-model="visible" append-to-body title="费用分摊" width="min(440px,94vw)">
      <p>明细 {{ line }} · {{ title || '未选择类型' }} · ¥{{ amount }}</p>
      <h4>分摊到店</h4>
      <el-radio-group v-model="other"><el-radio-button :value="false">本门店</el-radio-button><el-radio-button :value="true">其他门店</el-radio-button></el-radio-group>
      <el-select v-if="other" v-model="ids" multiple filterable placeholder="同经销商其他门店，多选均摊" style="margin-top:12px">
        <el-option v-for="s in stores" :key="s.store_id" :value="String(s.store_id)" :label="s.name" />
      </el-select>
      <h4>分摊到月</h4>
      <el-radio-group v-model="range"><el-radio-button :value="false">本月（{{ month }}）</el-radio-button><el-radio-button :value="true">其他月份</el-radio-button></el-radio-group>
      <el-date-picker v-if="range" v-model="months" type="monthrange" value-format="YYYY-MM" start-placeholder="开始月份" end-placeholder="结束月份" style="margin-top:12px;width:100%" />
      <template #footer>
        <el-button link @click="other=false;range=false">恢复默认</el-button>
        <el-button @click="visible=false">取消</el-button><el-button type="primary" @click="saveSplit">确认分摊</el-button>
      </template>
    </el-dialog>
  </div>
  <div v-else>
    <el-switch :model-value="Boolean(modelValue)" active-text="单独设置明细归属" @change="toggle" />
    <template v-if="modelValue">
      <el-date-picker :model-value="[modelValue.startMonth, modelValue.endMonth]" type="monthrange"
        value-format="YYYY-MM" start-placeholder="起始月份" end-placeholder="结束月份"
        range-separator="至" :clearable="false"
        @update:model-value="range => range && update({ startMonth: range[0], endMonth: range[1] })" />
      <el-select :model-value="modelValue.storeIds" multiple filterable placeholder="选择均摊门店"
        style="width: 100%" @update:model-value="storeIds => update({ storeIds })">
        <el-option v-for="store in stores" :key="store.store_id" :label="store.name" :value="store.store_id" />
      </el-select>
      <div v-if="modelValue.stores?.length">
        {{ modelValue.stores.map(store => `${store.target_name} ¥${Number(store.amount).toFixed(2)}`).join('、') }}
      </div>
    </template>
  </div>
</template>

<script setup>
import { computed, ref } from 'vue'
import { ElMessage } from 'element-plus'
const props = defineProps({ application: Boolean, title: String, line: Number, amount: Number, modelValue: Object, stores: Array, month: String, storeId: String })
const emit = defineEmits(['update:modelValue'])
const visible = ref(false), ids = ref([]), months = ref([]), other = ref(false), range = ref(false)
const summary = computed(() => {
  const a = props.modelValue
  if (!a) return '默认 · 本门店 · ' + props.month
  const names = a.storeIds.map(id => String(id) === String(props.storeId) ? '本门店' :
    props.stores.find(s => String(s.store_id) === String(id))?.name || id)
  return names.join('、') + ' · ' + a.startMonth + (a.endMonth === a.startMonth ? '' : ' 至 ' + a.endMonth)
})
function openSplit() {
  if (!props.storeId || !props.month) return ElMessage.warning('请先选择门店和费用发生时间')
  const a = props.modelValue
  ids.value = (a?.storeIds || []).map(String).filter(id => id !== String(props.storeId))
  other.value = !!ids.value.length
  months.value = [a?.startMonth || props.month, a?.endMonth || props.month]
  range.value = months.value.some(m => m !== props.month)
  visible.value = true
}
function saveSplit() {
  if (other.value && !ids.value.length) return ElMessage.warning('请选择其他门店')
  if (range.value && !months.value?.length) return ElMessage.warning('请选择月份范围')
  const [startMonth, endMonth] = range.value ? months.value : [props.month, props.month]
  emit('update:modelValue', other.value || range.value ? {
    storeIds: other.value ? ids.value : [String(props.storeId)], startMonth, endMonth
  } : null)
  visible.value = false
}
function update(fields) {
  emit('update:modelValue', { ...props.modelValue, stores: undefined, ...fields })
}
function toggle(enabled) {
  emit('update:modelValue', enabled
    ? { startMonth: props.month, endMonth: props.month, storeIds: props.storeId ? [props.storeId] : [] }
    : null)
}
</script>

<style scoped>.split{display:flex;align-items:center;justify-content:space-between;color:var(--el-text-color-secondary);gap:12px;width:100%}</style>
