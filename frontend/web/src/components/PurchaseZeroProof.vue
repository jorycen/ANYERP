<template>
  <section v-if="rows.length" class="zero-lines">
    <strong>逐行核对零元采购</strong>
    <p>请先核对赠送条件。代管、后续付款或需要分摊成本的商品，请按实际交易办理。</p>
    <div v-for="{ row, index } in rows" :key="row.itemId || index" class="proof-row">
      <b>第 {{ index + 1 }} 行 · {{ row.productName || '待选商品' }} × {{ row.quantity }}</b>
      <template v-if="review || readOnly">
        <span v-if="row.zeroCostProof">
          {{ row.zeroCostProof.reason }} · 依据 {{ row.zeroCostProof.evidence }} · 自有可处置，无后续应付或分摊
        </span>
        <span v-else>未提供零元依据，请核实原单。</span>
        <el-checkbox v-if="review && !readOnly" :model-value="row.proofReviewed" :disabled="!row.zeroCostProof"
          @change="v => emit('review', index, v)">已核对本行凭据、权属、数量和交易条件</el-checkbox>
      </template>
      <template v-else>
        <el-input :model-value="row.zeroCostProof?.reason" maxlength="512" placeholder="零元原因，例如独立赠送"
          @update:model-value="v => edit(row,index,{reason:v})" />
        <el-input :model-value="row.zeroCostProof?.evidence" maxlength="512" placeholder="原始凭据，例如合同编号及条款"
          @update:model-value="v => edit(row,index,{evidence:v})" />
        <el-checkbox :model-value="confirmed(row)" @change="v => edit(row,index, v
          ? {ownership:'OWNED',hasFuturePayment:false,hasAllocation:false}
          : {ownership:null,hasFuturePayment:null,hasAllocation:null})">
          已取得处置权，无后续应付、组合对价或费用分摊
        </el-checkbox>
        <el-button v-if="rows.length > 1" link type="primary" :disabled="!confirmed(row) || !row.zeroCostProof?.reason || !row.zeroCostProof?.evidence"
          @click="copy(row)">同一依据用于其他未填零元行</el-button>
      </template>
    </div>
  </section>
</template>
<script setup>
import { computed } from 'vue'
import { ElMessageBox } from 'element-plus'
import { isZeroPrice } from '../utils/purchaseApproval'
const props = defineProps({ items: {type:Array, required:true}, review:Boolean, readOnly:Boolean })
const emit = defineEmits(['edit', 'review'])
const rows = computed(() => props.items.map((row,index) => ({row,index}))
  .filter(({row}) => row.zeroCostProof?.source !== 'EXPLICIT_PURCHASE_ZERO' && isZeroPrice(props.review || props.readOnly ? row.unitPrice : row.price)))
const confirmed = row => row.zeroCostProof?.ownership === 'OWNED' && row.zeroCostProof.hasFuturePayment === false && row.zeroCostProof.hasAllocation === false
function edit(row,index,patch) { emit('edit', index, { ...row.zeroCostProof, ...patch }) }
async function copy(source) {
  const targets = rows.value.filter(({row}) => !row.zeroCostProof)
  if (!targets.length) return
  const names = targets.map(({row,index}) => '第' + (index + 1) + '行 ' + row.productName).join('、')
  if (!await ElMessageBox.confirm('确认以下商品与本行的零价条件、权属和原始凭据完全相同？' + names,
    '批量确认零元依据', {type:'warning'}).catch(() => false)) return
  for (const {row,index} of targets) edit(row,index,source.zeroCostProof)
}
</script>
<style scoped>
.zero-lines { width:100%; margin:10px 0; line-height:1.6; color:var(--el-text-color-primary) }
.zero-lines p { color:var(--el-text-color-secondary); margin:4px 0 8px }
.proof-row { display:flex; flex-direction:column; align-items:flex-start; gap:6px; border-left:3px solid var(--el-color-warning); padding:6px 12px; margin:10px 0 }
</style>
