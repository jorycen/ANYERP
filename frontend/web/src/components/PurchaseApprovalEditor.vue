<template>
  <div v-if="modelValue" class="purchase-approval-editor">
    <template v-if="modelValue.displaySale">
      <el-alert :closable="false" type="info" :title="'铺货转采购 · '+modelValue.displaySale.orderNo+' · SN '+modelValue.displaySale.sn+' · 销售价 ¥'+modelValue.displaySale.salePrice" />
      <el-form v-if="!readOnly" label-width="110px" style="margin-top:14px" :disabled="disabled">
        <el-form-item label="采购供应商" required>
          <el-select filterable :model-value="modelValue.displaySale.supplierId" @update:model-value="value => changeSale('supplierId',value)" placeholder="搜索供应商">
            <el-option v-for="s in suppliers" :key="s.supplier_id" :value="s.supplier_id" :label="s.name" />
          </el-select>
        </el-form-item>
        <el-form-item label="采购单价" required><el-input :model-value="modelValue.displaySale.unitPrice" inputmode="decimal" placeholder="请输入实际采购价" @update:model-value="value => changeSale('unitPrice',value)" /></el-form-item>
      </el-form>
    </template>
    <el-alert v-if="modelValue.zeroCostNotice?.hasZeroCost" :title="modelValue.zeroCostNotice.message" type="warning" :closable="false" show-icon style="margin-bottom:12px" />
    <el-descriptions :column="2" border style="margin-bottom:12px">
      <el-descriptions-item label="供应商">{{ modelValue.supplierName || '-' }}</el-descriptions-item>
      <el-descriptions-item label="申请门店">{{ modelValue.storeName || '-' }}</el-descriptions-item>
      <el-descriptions-item label="采购金额">{{ modelValue.displaySale && !modelValue.displaySale.unitPrice ? '待审批人填写' : '¥' + (modelValue.displaySale?.unitPrice || modelValue.purchaseAmount) }}</el-descriptions-item>
      <el-descriptions-item label="货型">{{ modelValue.productType }}</el-descriptions-item>
      <el-descriptions-item label="采购运费">¥{{ modelValue.freightAmount }}</el-descriptions-item>
      <el-descriptions-item label="快递单号">{{ modelValue.expressNo }}</el-descriptions-item>
      <el-descriptions-item label="配送平台">{{ modelValue.freightPlatformName }}</el-descriptions-item>
      <el-descriptions-item label="毛利计算方式" :span="2">按下方各商品的计价方式计算</el-descriptions-item>
    </el-descriptions>
    <el-descriptions v-if="readOnly" :column="2" border style="margin-bottom:12px">
      <el-descriptions-item label="付款方式">{{ ({ COMPANY_CREDIT: '公司账期', PERSONAL_ADVANCE: '个人垫付', COMPANY_DIRECT: '公司直接付款' })[modelValue.paymentMethod] || modelValue.paymentMethod || '未设置' }}</el-descriptions-item>
      <el-descriptions-item label="报价口径">{{ quoteLabel(modelValue.quoteTaxMode) }}</el-descriptions-item>
      <el-descriptions-item label="发票类型">{{ modelValue.invoiceType || '未设置' }}</el-descriptions-item>
    </el-descriptions>
    <el-alert v-if="!readOnly && !disabled" title="修改随本次审批通过保存；拒绝审批不保存修改。" type="info" :closable="false" />
    <el-form v-if="!readOnly" :disabled="disabled" label-width="110px" style="margin-top:14px">
      <el-form-item v-if="!modelValue.displaySale" label="付款方式" required><el-select :model-value="modelValue.paymentMethod" @update:model-value="value => change('paymentMethod', value)"><el-option label="公司账期" value="COMPANY_CREDIT" /><el-option label="个人垫付" value="PERSONAL_ADVANCE" /></el-select></el-form-item>
      <el-form-item label="报价与约定" required>
        <PurchaseBasisFields :invoice-type="modelValue.invoiceType" :quote-tax-mode="modelValue.quoteTaxMode"
          @change="changeBasis"/>
      </el-form-item>
    </el-form>
    <PurchaseZeroProof v-if="!modelValue.displaySale" :items="modelValue.items" review :read-only="readOnly || disabled" @review="reviewLine"/>
    <el-table :data="modelValue.items" border size="small">
      <el-table-column prop="productName" label="商品" min-width="200" />
      <el-table-column prop="pnCode" label="PN" min-width="140" />
      <el-table-column prop="quantity" label="数量" width="70" />
      <el-table-column prop="unitPrice" label="采购单价" width="100" />
      <el-table-column prop="subtotal" label="小计" width="100" />
      <el-table-column label="毛利计价方式" min-width="180"><template #default="{ row, $index }">
        <span v-if="readOnly">{{ row.grossProfitCostMode === 'COMPANY_PRICE' ? '按公司定价' : row.grossProfitCostMode === 'PURCHASE_PRICE' ? '按采购价' : '未设置' }}</span>
        <el-select v-else :model-value="row.grossProfitCostMode" :disabled="disabled || row.isUsedProduct" @update:model-value="value => changeItem($index, value)"><el-option label="按公司定价" value="COMPANY_PRICE" /><el-option label="按采购价" value="PURCHASE_PRICE" /></el-select>
      </template></el-table-column>
    </el-table>
  </div>
</template>
<script setup>
import { ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import api from '../api'
import PurchaseBasisFields from './PurchaseBasisFields.vue'
import PurchaseZeroProof from './PurchaseZeroProof.vue'
import {quoteLabel} from '../utils/purchaseApproval'
function changeBasis(values){
  emit('update:modelValue',{...props.modelValue,...values,items:props.modelValue.items.map(line=>({...line,proofReviewed:false}))})
}
function reviewLine(index,flag){
  emit('update:modelValue',{...props.modelValue,items:props.modelValue.items.map((line,i)=>i===index?{...line,proofReviewed:flag}:line)})
}
const suppliers = ref([])
const changeSale = (key,value) => change('displaySale',{...props.modelValue.displaySale,[key]:value})
const props = defineProps({ modelValue: Object, disabled: Boolean, readOnly: Boolean })
const emit = defineEmits(['update:modelValue'])
const change = (key, value) => emit('update:modelValue', { ...props.modelValue, [key]: value })
const changeItem = (index, mode) => emit('update:modelValue', { ...props.modelValue,
  items: props.modelValue.items.map((item, i) => i === index ? { ...item, grossProfitCostMode: mode } : item) })
watch(() => Boolean(props.modelValue?.displaySale && !props.readOnly), async active => {
  if (!active) return
  try { suppliers.value = (await api.getAllSuppliers()).data || [] }
  catch { ElMessage.error('供应商加载失败，请重新打开审批详情') }
}, {immediate:true})
</script>
