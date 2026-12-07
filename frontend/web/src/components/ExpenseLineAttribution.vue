<template>
  <div>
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
const props = defineProps({ modelValue: Object, stores: Array, month: String, storeId: String })
const emit = defineEmits(['update:modelValue'])
function update(fields) {
  emit('update:modelValue', { ...props.modelValue, stores: undefined, ...fields })
}
function toggle(enabled) {
  emit('update:modelValue', enabled
    ? { startMonth: props.month, endMonth: props.month, storeIds: props.storeId ? [props.storeId] : [] }
    : null)
}
</script>
