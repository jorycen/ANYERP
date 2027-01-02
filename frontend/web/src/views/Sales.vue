<template>
  <div class="sales-page">
    <el-card>
      <template #header>
        <div class="card-header">
          <span>{{ queryOnly ? '业绩查询' : '销售订单' }}</span>
          <div v-if="!traceReadonly && !queryOnly" class="sales-actions">
            <AssignedFreightClaims />
            <el-button @click="openDepositManager">定金管理</el-button>
            <el-button type="primary" @click="handleCreate">新建订单</el-button>
            <el-button v-if="canExportOrders" :loading="exporting" @click="handleExport">导出订单</el-button>
          </div>
        </div>
      </template>

      <div v-if="!traceReadonly" class="filter-bar erp-query-grid">
        <div class="erp-query-field"><span class="erp-query-label">门店</span><el-select v-model="queryParams.storeId" placeholder="门店" clearable class="sales-filter-control" v-loading="storesLoading">
          <el-option label="全部门店" :value="''" />
          <el-option v-for="store in stores" :key="store.store_id" :label="store.name" :value="store.store_id" />
        </el-select></div>
        <div class="erp-query-field"><span class="erp-query-label">提交人</span><el-input v-model="queryParams.submitUser" placeholder="提交人" clearable class="sales-filter-control" @keyup.enter="handleSearch" /></div>
        <div class="erp-query-field"><span class="erp-query-label">客户姓名</span><el-input v-model="queryParams.customerName" placeholder="客户姓名" clearable class="sales-filter-control" @keyup.enter="handleSearch" /></div>
        <div class="erp-query-field"><span class="erp-query-label">订单号</span><el-input v-model="queryParams.orderNo" placeholder="订单号" clearable class="sales-filter-control" @keyup.enter="handleSearch" /></div>
        <div class="erp-query-field"><span class="erp-query-label">商品名称（模糊查找）</span><el-input v-model="queryParams.productName" placeholder="商品名称（模糊查找）" clearable class="sales-filter-product" @keyup.enter="handleSearch" /></div>
        <div class="erp-query-field"><span class="erp-query-label">商品编码</span><el-input v-model="queryParams.productCode" placeholder="商品编码" clearable class="sales-filter-control" @keyup.enter="handleSearch" /></div>
        <div class="erp-query-field"><span class="erp-query-label">状态</span><el-select v-model="queryParams.status" placeholder="状态" clearable class="sales-filter-status">
          <el-option label="全部" value="" />
          <el-option label="草稿" value="draft" />
          <el-option label="待审批" value="pending_approval" />
          <el-option label="未归档" value="未归档" />
          <el-option label="待采购确认" value="待采购确认" />
          <el-option label="已归档" value="已归档" />
          <el-option label="已取消" value="cancelled" />
          <el-option label="退库处理中" value="return_pending" />
          <el-option label="已退单" value="returned" />
          <el-option label="已完成（历史）" value="completed" />
          <el-option v-if="!queryOnly" label="定金收款" value="deposit" />
        </el-select></div>
        <div class="erp-query-field erp-query-field--range"><span class="erp-query-label">日期范围</span><el-date-picker
          v-model="dateRange"
          type="daterange"
          value-format="YYYY-MM-DD"
          range-separator="至"
          start-placeholder="开始日期"
          end-placeholder="结束日期"
          clearable
          class="sales-filter-date"
        /></div>
        <div class="erp-query-actions"><el-button type="primary" :loading="loading" @click="handleSearch">搜索</el-button>
      </div>
          </div>

      <el-row v-if="queryOnly" :gutter="16" class="query-summary" v-loading="loading">
        <el-col :xs="24" :sm="8"><el-card shadow="never"><el-statistic title="订单数" :value="querySummary.orderCount" /></el-card></el-col>
        <el-col :xs="24" :sm="8"><el-card shadow="never"><el-statistic title="订单金额合计" :value="Number(querySummary.totalAmount)" :precision="2" prefix="¥" /></el-card></el-col>
        <el-col :xs="24" :sm="8"><el-card shadow="never"><el-statistic title="实付金额合计" :value="Number(querySummary.actualPayment)" :precision="2" prefix="¥" /></el-card></el-col>
        <el-col :span="24"><p class="query-summary-note">合计包含所有符合筛选条件的订单。</p></el-col>
      </el-row>
      <div v-if="!traceReadonly" class="sales-table-scroll">
        <table class="sales-order-table">
          <thead>
            <tr>
              <th class="order-no-column">订单号</th>
              <th>业务类型</th>
              <th>门店</th>
              <th>创建时间</th>
              <th>提交人</th>
              <th>客户姓名</th>
              <th>联系电话</th>
              <th class="money-column">订单金额</th>
              <th class="money-column">实付金额</th>
              <th class="remark-column">备注</th>
              <th>状态</th>
              <th v-if="!queryOnly" class="settlement-status-column">下账状态</th>
              <th class="operation-column">操作</th>
            </tr>
          </thead>
          <tbody v-if="!loading && tableData.length">
            <tr v-for="row in tableData" :key="row.order_id">
              <td class="order-no-cell"><span class="order-no-text">{{ row.order_no || '-' }}</span></td>
              <td>{{ row.record_type === 'deposit' ? '定金收款' : (row.record_type === 'sales_return' ? '销售退单' : '销售订单') }}</td>
              <td>{{ row.Store?.name || '-' }}</td>
              <td class="order-date-cell">{{ formatDate(row.create_time) }}</td>
              <td>{{ row.submit_user || row.create_user || '-' }}</td>
              <td>{{ row.customer_name || '-' }}</td>
              <td>{{ row.customer_phone || '-' }}</td>
              <td class="money-column">¥{{ row.total_amount || 0 }}</td>
              <td class="money-column">¥{{ row.actual_payment || 0 }}</td>
              <td class="remark-column" :title="row.remark || ''">{{ row.remark || '-' }}</td>
              <td class="order-status-cell"><el-tag :type="getStatusType(row.order_status)">{{ getStatusText(row.order_status) }}</el-tag></td>
              <td v-if="!queryOnly" class="settlement-status-column">
                <el-tag v-if="dailySettlementLabels[row.daily_settlement_status]" :type="dailySettlementLabels[row.daily_settlement_status].type">
                  {{ dailySettlementLabels[row.daily_settlement_status].text }}
                </el-tag>
                <span v-else>{{ row.record_type ? '-' : '不可用' }}</span>
              </td>
              <td class="operation-column">
              <el-button link type="primary" @click="handleEditDraft(row)" v-if="!queryOnly && !row.record_type && row.order_status === 'draft'">编辑</el-button>
              <el-button link type="success" @click="handleSubmitDraft(row)" v-if="!queryOnly && !row.record_type && row.order_status === 'draft'">提交</el-button>
              <el-button link type="danger" @click="handleDeleteDraft(row)" v-if="!queryOnly && !row.record_type && row.can_delete_draft">删除</el-button>
              <el-button link type="success" @click="handleArchive(row)" v-if="!queryOnly && !row.record_type && row.order_status === '未归档'">归档</el-button>
              <el-button link type="danger" @click="handleVoid(row)" v-if="!queryOnly && !row.record_type && isUnarchivedOrder(row.order_status)">作废</el-button>
              <el-button link type="warning" @click="handleReturn(row)" v-if="!queryOnly && !row.record_type && isArchivedOrder(row.order_status)">退单</el-button>
              <el-button link type="primary" @click="handleView(row)">查看</el-button>
              </td>
            </tr>
          </tbody>
        </table>
        <div v-if="loading" class="sales-table-state">正在加载销售订单...</div>
        <div v-else-if="tableData.length === 0" class="sales-table-state">暂无销售订单</div>
      </div>

      <el-pagination
        v-if="!traceReadonly"
        v-model:current-page="queryParams.page"
        v-model:page-size="queryParams.pageSize"
        :total="total"
        :page-sizes="[10, 20, 50]"
        layout="total, sizes, prev, pager, next"
        @size-change="loadData"
        @current-change="loadData"
      />
    </el-card>

    <!-- 新建/编辑订单对话框 -->
    <el-dialog v-model="dialogVisible" :title="dialogTitle" width="1100px" class="sales-order-dialog" @close="handleDialogClose">
      <el-form :model="orderForm" label-width="90px">
        <el-row :gutter="20">
          <el-col :span="8">
            <el-form-item label="门店">
              <el-select v-model="orderForm.storeId" @change="onSalesStoreChange" placeholder="选择门店" v-loading="storesLoading">
                <el-option v-for="store in stores" :key="store.store_id" :label="store.name" :value="store.store_id" />
              </el-select>
            </el-form-item>
          </el-col>
          <el-col :span="8">
            <el-form-item :label="isInstantRetailSource ? '平台订单号' : isProductOutboundSource ? '供应商' : '客户姓名'">
              <el-autocomplete
                v-if="isProductOutboundSource"
                v-model="orderForm.customerName"
                :fetch-suggestions="searchSupplierSuggestions"
                :loading="supplierSearchLoading"
                :trigger-on-focus="false"
                :debounce="300"
                clearable
                placeholder="输入供应商名称/联系人/电话"
                style="width: 100%"
                @select="handleSupplierSelect"
              >
                <template #default="{ item }">
                  <div class="supplier-suggestion">
                    <span>{{ item.name }}</span>
                    <span class="supplier-suggestion-meta">{{ item.contact || item.phone || '' }}</span>
                  </div>
                </template>
              </el-autocomplete>
              <el-input v-else v-model="orderForm.customerName" :placeholder="isInstantRetailSource ? '请输入平台订单号' : '请输入客户姓名'" />
            </el-form-item>
          </el-col>
          <el-col :span="8">
            <el-form-item label="联系电话">
              <el-input v-model="orderForm.customerPhone" placeholder="请输入联系电话" />
            </el-form-item>
          </el-col>
        </el-row>
        <el-row :gutter="20">
          <el-col :span="8">
            <el-form-item label="客户来源">
              <div style="display: flex; gap: 8px">
                <el-select v-model="orderForm.customerSourceL1" placeholder="一级来源" clearable style="width: 140px" @change="onCustomerSourceL1Change">
                  <el-option v-for="cs in customerSourceL1List" :key="cs.source_id" :label="cs.name" :value="cs.source_id" />
                </el-select>
                <el-select v-model="orderForm.customerSourceL2" placeholder="二级来源" clearable style="width: 140px" :disabled="!orderForm.customerSourceL1" @change="onCustomerSourceL2Change">
                  <el-option v-for="cs in customerSourceL2Options" :key="cs.source_id" :label="cs.name" :value="cs.source_id" />
                </el-select>
              </div>
            </el-form-item>
          </el-col>
          <el-col :span="8">
            <el-form-item label="发票类型">
              <el-select v-model="orderForm.invoiceStatus" placeholder="请选择" @change="markInvoiceStatusManual">
                <el-option label="不开票" value="不开票" />
                <el-option label="普通发票" value="普通发票" />
                <el-option label="增值税发票" value="增值税发票" />
                <el-option label="开专票" value="开专票" />
              </el-select>
            </el-form-item>
          </el-col>
        </el-row>

        <el-row v-if="orderForm.invoiceStatus !== '不开票'" :gutter="20">
          <el-col :span="8"><el-form-item label="开票金额">
            <el-input v-model="orderForm.invoiceAmount" type="number" min="0" step="0.01" @input="markInvoiceManual" />
          </el-form-item></el-col>
          <el-col :span="16"><el-form-item label="开票信息">
            <el-input v-model="orderForm.invoiceInfo" type="textarea" placeholder="单位名称、税号等" />
          </el-form-item></el-col>
        </el-row>

        <!-- 商品明细 -->
        <el-form-item label="商品明细" class="product-details-item">
          <div class="items-table">
            <el-table :data="orderForm.items" border size="small" scrollbar-always-on>
              <el-table-column label="商品名称" min-width="200">
                <template #default="{ row, $index }">
                  <el-select
                    v-model="row.productId"
                    filterable
                    remote
                    reserve-keyword
                    placeholder="输入名称/编码搜索"
                    :remote-method="(q) => remoteSearchProduct(q, $index)"
                    :loading="row.searchLoading"
                    clearable
                    value-key="product_id"
                    style="width: 100%"
                    @change="(val) => onProductChange(val, $index)"
                  >
                    <el-option
                      v-for="p in row.searchOptions"
                      :key="p.product_id"
                      :label="formatProductOptionLabel(p)"
                      :value="p.product_id"
                    />
                  </el-select>
                  <el-tag v-if="row.needSn" type="warning" size="small" class="ml-5">SN管理</el-tag>
                </template>
              </el-table-column>
              <el-table-column label="PN码" width="140">
                <template #default="{ row, $index }">
                  <el-select
                    v-model="row.pnCode"
                    placeholder="选择PN"
                    size="small"
                    clearable
                    filterable
                    style="width: 100%"
                    :loading="row.pnLoading"
                    @change="onPnChange($index)"
                    @blur="onPnBlur($index)"
                  >
                    <el-option v-for="pn in (row.pnList || [])" :key="pn" :label="pn" :value="pn" />
                  </el-select>
                </template>
              </el-table-column>
              <el-table-column label="SN码" width="200">
                <template #default="{ row, $index }">
                  <el-select
                    v-if="row.needSn"
                    v-model="row.snCodes"
                    placeholder="可多选SN"
                    size="small"
                    clearable
                    filterable
                    multiple
                    collapse-tags
                    collapse-tags-tooltip
                    :loading="row.snLoading"
                    style="width: 100%"
                    @change="(val) => onSnChange(val, $index)"
                  >
                    <el-option
                      v-for="sn in (row.snList || [])"
                      :key="sn.sn_id || sn.sn_code"
                      :label="sn.requires_display_purchase ? sn.sn_code + ' · 铺货转采购' : sn.sn_code"
                      :value="sn.sn_code"
                    />
                    <el-option v-for="sn in getCurrentSnFallbacks(row)" :key="`current-${sn.sn_code}`" :label="sn.sn_code" :value="sn.sn_code" />
                  </el-select>
                  <span v-else class="muted">无需SN</span>
                </template>
              </el-table-column>
              <el-table-column label="货品销售标签 / 可用权益" min-width="250">
                <template #default="{ row }">
                  <template v-if="row.selectedSns?.length">
                    <div class="selected-sn-count">已选 {{ row.selectedSns.length }} 个 SN</div>
                    <div><el-tag size="small" :type="row.selectedSns.some(sn => sn.warning_message) ? 'warning' : 'success'">{{ row.selectedSns[0].sales_resource_label || '已选SN' }}</el-tag></div>
                    <div class="resource-checks">
                      <el-checkbox-group v-model="row.selectedResourceTypes">
                        <el-checkbox v-for="resource in saleResourceCategories" :key="resource.category_code" :value="resource.category_code" :disabled="!resourceAvailable(row, resource.category_code)">{{ resource.short_name || resource.name }}</el-checkbox>
                      </el-checkbox-group>
                    </div>
                    <div v-if="isEduSubsidySelected(row)" class="resource-education-amount">
                      教育优惠：¥{{ getItemEducationSubsidyAmount(row).toFixed(2) }}
                    </div>
                    <div v-if="row.selectedSns.some(sn => sn.warning_message)" class="resource-warning">{{ row.selectedSns.find(sn => sn.warning_message)?.warning_message }}</div>
                  </template>
                  <span v-else class="muted">选择SN后自动显示</span>
                </template>
              </el-table-column>
              <el-table-column label="单价" width="120">
                <template #default="{ row }">
                  <el-input v-model="row.salePrice" size="small" style="width: 100%" />
                </template>
              </el-table-column>
              <el-table-column label="数量" width="70">
                <template #default="{ row }">
                  <span v-if="row.needSn && row.snCodes?.length" class="sn-quantity">{{ row.snCodes.length }}</span>
                  <el-input v-else v-model="row.quantity" size="small" style="width: 60px" />
                </template>
              </el-table-column>
              <el-table-column label="小计" width="90">
                <template #default="{ row }">
                  ¥{{ getItemSubtotal(row).toFixed(2) }}
                </template>
              </el-table-column>
              <el-table-column label="操作" width="60">
                <template #default="{ $index }">
                  <el-button link type="danger" @click="removeItem($index)">删除</el-button>
                </template>
              </el-table-column>
            </el-table>
            <el-button type="primary" size="small" @click="addItem" class="mt-10">添加商品</el-button>
          </div>
        </el-form-item>

        <!-- 补贴信息 -->
        <el-row :gutter="20">
          <el-col :span="8">
            <el-form-item label="国补金额">
              <el-input v-model="orderForm.nationalSubsidy" placeholder="0" style="width: 100%" />
            </el-form-item>
          </el-col>
          <el-col :span="8">
            <el-form-item label="教育优惠合计">
              <el-input :model-value="educationSubsidyTotal.toFixed(2)" readonly style="width: 100%" />
            </el-form-item>
          </el-col>
          <el-col :span="8">
            <el-form-item label="折扣金额">
              <el-input v-model="orderForm.discountAmount" placeholder="0" style="width: 100%" />
            </el-form-item>
          </el-col>
        </el-row>

        <!-- 支付方式 -->
        <el-form-item label="支付方式">
          <div class="payment-methods">
            <el-checkbox-group v-model="selectedPaymentDisplays">
              <el-checkbox v-for="name in paymentDisplayOptions" :key="name" :label="name">
                {{ name }}
              </el-checkbox>
            </el-checkbox-group>
            <div class="payment-amounts mt-10">
              <template v-for="pm in selectedPayments" :key="pm">
                <div v-if="couponGroup(pm)" class="deposit-payment-row">
                  <span>{{ couponGroup(pm) }}</span>
                  <el-select :model-value="couponMethod(pm)?.name || ''" placeholder="选择配置方案" style="width: 260px" @change="name => selectCouponPlan(pm, name)">
                    <el-option v-for="scheme in couponSchemes(pm)" :key="scheme.method_id" :label="scheme.coupon_entry.label" :value="scheme.name" :disabled="!scheme.coupon_entry.available" />
                  </el-select>
                  <el-input v-if="couponMethod(pm)?.coupon_entry.manual" v-model="paymentAmounts[pm]"
                    inputmode="decimal" placeholder="实际抵扣金额" style="width: 178px" clearable>
                    <template #prefix>¥</template>
                  </el-input>
                  <span v-else-if="couponMethod(pm)">抵扣金额：¥{{ paymentAmounts[pm] }}</span>
                </div>
                <div v-else-if="isDepositPaymentName(pm)" class="deposit-payment-row">
                  <el-select
                    v-model="orderForm.depositId"
                    placeholder="选择待核销定金单"
                    filterable
                    style="width: 320px"
                    :loading="depositLoading"
                    @visible-change="(visible) => visible && loadAvailableDeposits()"
                    @change="onDepositChange"
                  >
                    <el-option
                      v-for="deposit in availableDepositList"
                      :key="deposit.deposit_id"
                      :label="`${deposit.deposit_no} ${deposit.customer_name} ¥${deposit.available_amount || deposit.amount}`"
                      :value="deposit.deposit_id"
                    />
                  </el-select>
                  <el-input
                    v-model="paymentAmounts[pm]"
                    disabled
                    placeholder="定金金额"
                    style="width: 150px"
                  />
                </div>
                <el-input
                  v-else
                  v-model="paymentAmounts[pm]"
                  :placeholder="getPaymentName(pm)"
                  style="width: 150px; margin-right: 10px"
                />
              </template>
            </div>
          </div>
        </el-form-item>

        <el-form-item label="配送运费">
          <el-button v-if="!orderForm.shipmentFreight" plain @click="orderForm.shipmentFreight = {}">登记运费</el-button>
          <template v-else>
            <ShipmentFreightFields v-model="orderForm.shipmentFreight" :store-id="orderForm.storeId" />
            <el-button link @click="orderForm.shipmentFreight = null">移除运费</el-button>
          </template>
        </el-form-item>
        <el-form-item label="备注">
          <el-input v-model="orderForm.remark" type="textarea" :rows="2" />
        </el-form-item>

        <div class="order-summary">
          <div class="summary-item">商品总额: <span>¥{{ totalAmount.toFixed(2) }}</span></div>
          <div class="summary-item">国补: <span>-¥{{ orderForm.nationalSubsidy.toFixed(2) }}</span></div>
          <div class="summary-item">教补: <span>-¥{{ educationSubsidyTotal.toFixed(2) }}</span></div>
          <div class="summary-item">折扣: <span>-¥{{ orderForm.discountAmount.toFixed(2) }}</span></div>
          <div class="summary-item" v-if="selectedDeposit">定金抵扣: <span>-¥{{ Number(selectedDeposit.available_amount || selectedDeposit.amount || 0).toFixed(2) }}</span></div>
          <div class="summary-item total">实付金额: <span>¥{{ actualPayment.toFixed(2) }}</span></div>
        </div>
      </el-form>

      <template #footer>
        <el-button @click="dialogVisible = false">取消</el-button>
        <el-button type="info" @click="saveOrderDraft">保存草稿</el-button>
        <el-button type="primary" @click="handleSubmit" :loading="submitLoading">确定</el-button>
      </template>
    </el-dialog>

    <!-- 订单详情对话框 -->
    <el-dialog v-model="detailVisible" class="sales-detail-dialog" :title="currentOrder?.record_type === 'deposit' ? '定金收款详情' : (currentOrder?.record_type === 'sales_return' ? '销售退单详情' : '订单详情')" width="1100px">
      <div v-if="currentOrder" class="order-detail">
        <el-descriptions :column="2" border>
          <el-descriptions-item label="订单号">{{ currentOrder.order_no }}</el-descriptions-item>
          <el-descriptions-item label="订单状态">
            <el-tag :type="getStatusType(currentOrder.order_status)">{{ getStatusText(currentOrder.order_status) }}</el-tag>
          </el-descriptions-item>
          <el-descriptions-item label="门店">{{ currentOrder.Store?.name || '-' }}</el-descriptions-item>
          <el-descriptions-item label="客户姓名">{{ currentOrder.customer_name }}</el-descriptions-item>
          <el-descriptions-item label="联系电话">{{ currentOrder.customer_phone }}</el-descriptions-item>
          <el-descriptions-item label="客户来源">{{ currentOrder.customer_source || '-' }}</el-descriptions-item>
          <el-descriptions-item label="发票类型">{{ currentOrder.invoice_status }}</el-descriptions-item>
          <el-descriptions-item label="创建时间">{{ formatDate(currentOrder.create_time) }}</el-descriptions-item>
          <el-descriptions-item label="提交人">{{ currentOrder.submit_user || currentOrder.create_user || '-' }}</el-descriptions-item>
          <el-descriptions-item label="提交时间">{{ formatDate(currentOrder.submit_time) }}</el-descriptions-item>
          <el-descriptions-item label="审批人">{{ currentOrder.approve_user || '-' }}</el-descriptions-item>
          <el-descriptions-item label="审批时间">{{ formatDate(currentOrder.approve_time) }}</el-descriptions-item>
          <el-descriptions-item label="审批意见" :span="2">{{ currentOrder.approve_comment || '-' }}</el-descriptions-item>
          <el-descriptions-item label="商品总额">¥{{ currentOrder.total_amount }}</el-descriptions-item>
          <el-descriptions-item v-if="!currentOrder.record_type" label="折扣金额">{{ currentOrder.discount_amount == null ? '未记录' : `¥${Number(currentOrder.discount_amount).toFixed(2)}` }}</el-descriptions-item>
          <el-descriptions-item label="实付金额">¥{{ currentOrder.actual_payment }}</el-descriptions-item>
          <el-descriptions-item label="国补">¥{{ currentOrder.national_subsidy }}</el-descriptions-item>
          <el-descriptions-item label="教补">¥{{ currentOrder.education_subsidy }}</el-descriptions-item>
          <el-descriptions-item label="备注" :span="2">
            <div v-if="queryOnly || traceReadonly || currentOrder.record_type === 'deposit'">{{ currentOrder.remark || '-' }}</div>
            <div v-else class="remark-editor">
              <el-input v-model="remarkDraft" type="textarea" :rows="2" maxlength="2000" show-word-limit />
              <el-button type="primary" :loading="remarkSaving" @click="saveRemark">保存备注</el-button>
            </div>
          </el-descriptions-item>
        </el-descriptions>

        <h4 class="mt-20">流程记录</h4>
        <el-timeline v-if="currentOrder.action_logs?.length">
          <el-timeline-item v-for="log in currentOrder.action_logs" :key="log.log_id" :timestamp="formatDate(log.create_time)">
            <strong>{{ actionLabel(log.action) }}</strong>
            <span style="margin-left: 10px; color: #606266">{{ log.actor_name || '-' }}</span>
            <span v-if="log.comment" style="margin-left: 10px; color: #909399">{{ log.comment }}</span>
          </el-timeline-item>
        </el-timeline>
        <el-empty v-else description="暂无流程记录" :image-size="60" />

        <template v-if="currentOrder.cost_preview">
          <h4 class="mt-20">毛利预估（已保存订单）</h4>
          <el-alert v-if="currentOrder.cost_preview.pricingMessage" :title="currentOrder.cost_preview.pricingMessage" type="warning" :closable="false" />
          <el-descriptions :column="2" border>
            <el-descriptions-item label="预估商品成本">{{ currentOrder.cost_preview.productPricingAmount == null ? '—' : `¥${Number(currentOrder.cost_preview.productPricingAmount).toFixed(2)}` }}</el-descriptions-item>
            <el-descriptions-item label="预估订单毛利">{{ currentOrder.cost_preview.grossProfitAmount == null ? '—' : `¥${Number(currentOrder.cost_preview.grossProfitAmount).toFixed(2)}` }}</el-descriptions-item>
          </el-descriptions>
        </template>
        <h4 class="mt-20">商品明细</h4>
        <el-table :data="currentOrder.OrderItems || []" border size="small">
          <el-table-column prop="product_name" label="商品名称" />
          <el-table-column prop="pn_code" label="PN码" width="120" />
          <el-table-column prop="sn_code" label="SN码" width="150" />
          <el-table-column label="采购含税属性" width="120"><template #default="{row}">{{ row.inventory_foundation?.invoiceTypeLabel || '待确认' }}</template></el-table-column>
          <el-table-column v-if="orderCanSeeOriginalCost" label="基础采购成本/件" width="145"><template #default="{row}">{{ row.inventory_foundation?.purchaseCost == null ? '待确认' : `¥${Number(row.inventory_foundation.purchaseCost).toFixed(2)}` }}</template></el-table-column>
          <el-table-column label="货品销售标签" min-width="190"><template #default="{row}">
            <el-tag v-if="row.resource_summary">{{ row.resource_summary.sales_resource_label }}</el-tag>
            <span v-else>-</span>
          </template></el-table-column>
          <el-table-column prop="sale_price" label="单价" width="100">
            <template #default="{ row }">¥{{ row.sale_price }}</template>
          </el-table-column>
          <el-table-column prop="quantity" label="数量" width="80" />
          <el-table-column prop="subtotal" label="小计" width="100">
            <template #default="{ row }">¥{{ row.subtotal }}</template>
          </el-table-column>
          <el-table-column v-if="orderCanSeeOriginalCost" prop="original_inventory_cost" :label="currentOrder.cost_preview ? '预估采购成本/件' : '归档采购成本/件'" width="140">
            <template #default="{ row }">{{ row.original_inventory_cost === undefined || row.original_inventory_cost === null ? '-' : `¥${row.original_inventory_cost}` }}</template>
          </el-table-column>
          <el-table-column v-if="orderHasSettlementCost && !currentOrder.cost_preview" prop="cost_adjustment_amount" label="政策调整" width="100">
            <template #default="{ row }">{{ row.sales_settlement_cost === null || row.sales_settlement_cost === undefined ? '-' : `-¥${row.cost_adjustment_amount || 0}` }}</template>
          </el-table-column>
          <el-table-column v-if="orderHasSettlementCost || currentOrder.cost_preview" prop="sales_settlement_cost" :label="currentOrder.cost_preview ? '预估计价成本/件' : '毛利计价成本/件'" width="140">
            <template #default="{ row }">{{ row.cost_status === 'pending' ? (row.cost_pending_reason || '计价待核实') : row.sales_settlement_cost === null || row.sales_settlement_cost === undefined ? '-' : `¥${row.sales_settlement_cost}` }}</template>
          </el-table-column>
          <el-table-column v-if="orderHasSettlementCost || currentOrder.cost_preview" prop="sales_gross_profit" :label="currentOrder.cost_preview ? '商品预估毛利' : '销售毛利'" width="120">
            <template #default="{ row }">{{ row.sales_gross_profit === null || row.sales_gross_profit === undefined ? '-' : `¥${row.sales_gross_profit || 0}` }}</template>
          </el-table-column>
        </el-table>

        <template v-if="currentOrder.supplements?.length">
          <h4 class="mt-20">金额补录明细</h4>
          <el-table :data="currentOrder.supplements" border size="small">
            <el-table-column prop="item_name" label="补录项目" min-width="140" />
            <el-table-column label="金额" width="110">
              <template #default="{ row }">¥{{ row.amount || 0 }}</template>
            </el-table-column>
            <el-table-column label="毛利方向" width="110">
              <template #default="{ row }">
                <el-tag :type="row.amount_type === 'decrease' ? 'danger' : 'success'">
                  {{ row.amount_type === 'decrease' ? '减少' : '增加' }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column prop="freight_platform_name" label="配送平台" width="110" />
            <el-table-column prop="express_no" label="快递单号" min-width="165" />
            <el-table-column prop="content" label="补录内容" min-width="220" show-overflow-tooltip>
              <template #default="{ row }">{{ row.content || '-' }}</template>
            </el-table-column>
            <el-table-column prop="coupon_code" label="券码" min-width="150" show-overflow-tooltip>
              <template #default="{ row }">{{ row.coupon_code || '-' }}</template>
            </el-table-column>
            <el-table-column prop="create_user" label="补录人" width="110">
              <template #default="{ row }">{{ row.create_user || '-' }}</template>
            </el-table-column>
            <el-table-column prop="create_time" label="补录时间" width="165">
              <template #default="{ row }">{{ formatDate(row.create_time) }}</template>
            </el-table-column>
            <el-table-column label="凭证" width="90">
              <template #default="{ row }">
                <el-link v-if="row.proof_photo_url" :href="row.proof_photo_url" target="_blank" type="primary">查看</el-link>
                <span v-else>-</span>
              </template>
            </el-table-column>
          </el-table>
          <div class="supplement-net-total">
            补录净额：¥{{ currentOrder.supplement_total || 0 }}
          </div>
        </template>

        <template v-if="Number(currentOrder.freight_cost_amount || 0) > 0 || currentOrder.freight_cost_details?.length">
          <h4 class="mt-20">运费明细</h4>
          <el-table :data="currentOrder.freight_cost_details || []" border size="small">
            <el-table-column label="来源采购申请" min-width="190">
              <template #default="{ row }">{{ row.sourceNo || '-' }}</template>
            </el-table-column>
            <el-table-column label="配送平台" min-width="120">
              <template #default="{ row }">{{ row.platformName || '-' }}</template>
            </el-table-column>
            <el-table-column prop="snCode" label="SN码" min-width="150" />
            <el-table-column prop="quantity" label="数量" width="80" />
            <el-table-column label="分摊运费" width="120">
              <template #default="{ row }">¥{{ Number(row.amount || 0).toFixed(2) }}</template>
            </el-table-column>
          </el-table>
          <div class="supplement-net-total">
            运费合计：¥{{ Number(currentOrder.freight_cost_amount || 0).toFixed(2) }}
          </div>
        </template>

        <h4 class="mt-20" v-if="currentOrder.OrderPayments?.length">支付记录</h4>
        <el-table :data="currentOrder.OrderPayments || []" border size="small">
          <el-table-column prop="payment_method" label="支付方式" />
          <el-table-column label="优惠券分担" min-width="230"><template #default="{ row }"><span v-if="row.coupon_snapshot">商场承担¥{{ row.coupon_snapshot.mallAmount }}；门店承担¥{{ row.coupon_snapshot.companyAmount }}；平台手续费¥{{ row.coupon_snapshot.platformFee }}；商场返还税点¥{{ row.coupon_snapshot.mallReturnTaxAmount ?? 0 }}；应结算¥{{ row.coupon_snapshot.settlementAmount }}</span><span v-else>—</span></template></el-table-column>
          <el-table-column label="绑定定金单" width="190">
            <template #default="{ row }">{{ row.DepositOrder?.deposit_no || '-' }}</template>
          </el-table-column>
          <el-table-column prop="amount" label="金额" width="120">
            <template #default="{ row }">¥{{ row.amount }}</template>
          </el-table-column>
          <el-table-column prop="payment_time" label="支付时间" width="160" />
        </el-table>
      </div>
    </el-dialog>

    <!-- 销售退单申请对话框 -->
    <el-dialog v-model="depositRefundVisible" title="定金退款申请" width="760px" :close-on-click-modal="false" :show-close="!depositRefundBusy" :close-on-press-escape="!depositRefundBusy">
      <el-form label-width="100px" :disabled="depositRefundBusy">
        <el-form-item label="定金单号">{{ depositRefundForm.row?.deposit_no }}</el-form-item>
        <el-form-item label="可退余额">¥{{ depositRefundForm.row?.available_amount ?? '待核实' }}</el-form-item>
        <el-form-item label="退款原因" required><el-input v-model="depositRefundForm.reason" type="textarea" placeholder="请填写实际退款原因" /></el-form-item>
        <el-form-item label="退款去向"><el-radio-group v-model="depositRefundForm.method" @change="depositRefundFiles = []">
          <el-radio label="original">原路退回</el-radio><el-radio label="specified">指定账户</el-radio><el-radio label="no">不办理退款</el-radio>
        </el-radio-group></el-form-item>
        <el-form-item v-if="depositRefundForm.method === 'specified'" label="银行卡信息"><el-input v-model="depositRefundForm.bankInfo" type="textarea" placeholder="开户行：…；户名：…；账号：…" /></el-form-item>
        <el-form-item v-if="depositRefundForm.method !== 'no'" :label="depositRefundForm.method === 'original' ? '原支付截图' : '收款截图'">
          <el-upload v-model:file-list="depositRefundFiles" :auto-upload="false" accept="image/*" :limit="1"><el-button>选择图片</el-button></el-upload>
        </el-form-item>
      </el-form>
      <template #footer><el-button :disabled="depositRefundBusy" @click="depositRefundVisible = false">取消</el-button><el-button type="primary" :loading="depositRefundBusy" @click="submitDepositRefund">提交申请</el-button></template>
    </el-dialog>
    <el-dialog v-model="returnDialogVisible" title="销售退单" width="1100px" :close-on-click-modal="!returnSubmitting" :close-on-press-escape="!returnSubmitting" :show-close="!returnSubmitting">

      <el-form :model="returnForm" :disabled="returnSubmitting" label-width="90px" class="return-form">
        <el-form-item label="订单号">
          <span>{{ returnOrder?.order_no || '-' }}</span>
        </el-form-item>
        <el-form-item label="退货商品">
          <div style="width:100%">
            <div v-for="item in returnLines" :key="item.item_id" style="display:flex;align-items:center;gap:12px;margin-bottom:10px">
              <el-checkbox v-model="item.selected" style="height:auto;white-space:normal;flex:1;min-width:0">
                {{item.product_name}} {{item.sn_code || item.pn_code}}
              </el-checkbox>
              <el-input-number v-if="item.selected" v-model="item.qty" :min="1" :max="Number(item.quantity)" :precision="0" style="width:112px"/>
            </div>
            <el-tag>{{ returnSelection.length ? '退货退款' : '仅退款' }}</el-tag>
          </div>
        </el-form-item>
        <el-form-item label="退单原因" required>
          <el-input v-model="returnForm.reason" type="textarea" :rows="4" maxlength="500" show-word-limit placeholder="请输入退单原因" />
        </el-form-item>
        <template v-if="returnDialogVisible">
          <el-form-item v-if="returnQuote?.customerRefundAmount !== 0" label="退款方式">
            <el-radio-group v-model="returnForm.refundMethod">
              <el-radio label="original">原路退回</el-radio>
              <el-radio label="specified">指定账户</el-radio>
            </el-radio-group>
          </el-form-item>
          <el-form-item :label="returnQuote?.totalReturnAmount != null ? '退回总额' : '退款金额'" required>
            <el-input :model-value="returnForm.refundAmount || (returnQuote?.totalReturnAmount ?? returnQuote?.customerRefundAmount)?.toFixed(2) || ''"
              @update:model-value="returnForm.refundAmount = $event" placeholder="请输入退回总额" />
          </el-form-item>

          <el-alert v-if="returnQuoteError" :title="returnQuoteError" type="error" :closable="false" />
          <el-descriptions v-if="returnQuote" :column="1" border style="margin:12px 0">
            <el-descriptions-item v-if="returnQuote.returnMode === 'goods'" label="所选商品可退">¥{{ returnQuote.selectedRefundLimit }}</el-descriptions-item>
            <el-descriptions-item v-else label="剩余可退">¥{{ returnQuote.remainingRefund }}</el-descriptions-item>
            <el-descriptions-item v-if="returnQuote.retainedAmount > 0" label="本次折损">¥{{ returnQuote.retainedAmount }}</el-descriptions-item>
            <el-descriptions-item v-if="returnQuote.depositRestoreAmount > 0" label="恢复定金">¥{{ returnQuote.depositRestoreAmount }}（需在原定金单另行申请退款）</el-descriptions-item>
            <el-descriptions-item label="销售退款">¥{{ returnQuote.customerRefundAmount }}</el-descriptions-item>
            <el-descriptions-item label="手续费">¥{{ returnQuote.feeAmount }}</el-descriptions-item>

          </el-descriptions>
          <el-form-item v-if="returnForm.refundMethod && returnQuote?.customerRefundAmount !== 0" :label="returnForm.refundMethod === 'original' ? '原支付截图' : '收款截图'">
            <el-upload v-model:file-list="returnRefundFiles" :auto-upload="false" :disabled="returnSubmitting" accept="image/*" :limit="1">
              <el-button>选择截图</el-button>
            </el-upload>
          </el-form-item>
          <el-form-item v-if="returnForm.refundMethod === 'specified' && returnQuote?.customerRefundAmount !== 0" label="银行卡信息">
            <el-input v-model="returnForm.refundBankInfo" type="textarea" placeholder="填写收款人、开户银行和账号，或上传收款截图" />
          </el-form-item>
        </template>
        <el-form-item label="处理备注">
          <el-input v-model="returnForm.refundRemark" maxlength="512" show-word-limit placeholder="可填写退款处理说明" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button :disabled="returnSubmitting" @click="returnDialogVisible = false">取消</el-button>
        <el-button type="warning" :loading="returnSubmitting" @click="submitReturn">提交退单申请</el-button>
      </template>
    </el-dialog>

    <!-- 拒绝原因对话框 -->
    <el-dialog v-model="rejectDialogVisible" title="拒绝原因" width="550px">
      <el-input v-model="rejectReason" type="textarea" :rows="3" placeholder="请输入拒绝原因" />
      <template #footer>
        <el-button @click="rejectDialogVisible = false">取消</el-button>
        <el-button type="danger" @click="confirmReject" :loading="rejectLoading">确认拒绝</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="depositDialogVisible" title="定金管理" width="1100px">
      <div class="filter-bar">
        <el-select v-model="depositQuery.status" placeholder="状态" clearable style="width: 140px">
          <el-option label="全部" value="" />
          <el-option label="可使用" value="available" />
          <el-option label="已提交" value="submitted" />
          <el-option label="已归档" value="archived" />
          <el-option label="已核销" value="redeemed" />
          <el-option label="已退款" value="refunded" />
          <el-option label="退款审批中" value="refund_pending" />
        </el-select>
        <el-input v-model="depositQuery.customerPhone" placeholder="客户电话" clearable style="width: 180px" />
        <el-button type="primary" @click="loadDeposits">搜索</el-button>
        <el-button type="primary" @click="openDepositCreate">新建定金单</el-button>
      </div>
      <el-table :data="depositList" border stripe v-loading="depositListLoading">
        <el-table-column prop="deposit_no" label="定金单号" width="180" />
        <el-table-column label="预定商品" min-width="180">
          <template #default="{ row }"><div style="white-space: pre-wrap; overflow-wrap: anywhere">{{ row.reserved_product || '—' }}</div></template>
        </el-table-column>
        <el-table-column label="门店" width="130">
          <template #default="{ row }">{{ row.Store?.name || '-' }}</template>
        </el-table-column>
        <el-table-column prop="customer_name" label="客户" width="100" />
        <el-table-column prop="customer_phone" label="电话" width="120" />
        <el-table-column prop="amount" label="金额" width="100">
          <template #default="{ row }">¥{{ row.amount }}</template>
        </el-table-column>
        <el-table-column prop="payment_method" label="收款方式" width="130" />
        <el-table-column prop="create_user" label="收定金人" width="100" />
        <el-table-column prop="status" label="状态" width="100">
          <template #default="{ row }">
            <el-tag :type="getDepositStatusType(row.status)">{{ getDepositStatusText(row.status) }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="create_time" label="创建时间" width="160">
          <template #default="{ row }">{{ formatDate(row.create_time) }}</template>
        </el-table-column>
        <el-table-column label="操作" fixed="right" width="160">
          <template #default="{ row }">
            <el-button v-if="row.status === 'submitted'" link type="success" @click="archiveDeposit(row)">归档</el-button>
            <el-button v-if="['available', 'submitted', 'archived'].includes(row.status)" link type="danger" @click="refundDeposit(row)">退款</el-button>
          </template>
        </el-table-column>
      </el-table>
      <el-pagination
        v-model:current-page="depositQuery.page"
        v-model:page-size="depositQuery.pageSize"
        :total="depositTotal"
        :page-sizes="[10, 20, 50]"
        layout="total, sizes, prev, pager, next"
        @size-change="loadDeposits"
        @current-change="loadDeposits"
      />
    </el-dialog>

    <el-dialog v-model="depositCreateVisible" title="新建定金单" width="760px" @close="resetDepositForm">
      <el-form :model="depositForm" label-width="90px">
        <el-form-item label="门店">
          <el-select v-model="depositForm.storeId" placeholder="选择门店" :disabled="isStoreUser()" v-loading="storesLoading">
            <el-option v-for="store in stores" :key="store.store_id" :label="store.name" :value="store.store_id" />
          </el-select>
        </el-form-item>
        <el-form-item label="客户姓名">
          <el-input v-model="depositForm.customerName" placeholder="请输入客户姓名" />
        </el-form-item>
        <el-form-item label="联系电话">
          <el-input v-model="depositForm.customerPhone" placeholder="请输入联系电话" />
        </el-form-item>
        <el-form-item label="预定商品" required>
          <el-input v-model="depositForm.reservedProduct" type="textarea" :autosize="{ minRows: 2, maxRows: 5 }"
            maxlength="300" show-word-limit placeholder="请输入商品名称、型号、颜色等，多件商品可分行填写" />
        </el-form-item>
        <el-form-item label="定金金额">
          <el-input v-model="depositForm.amount" placeholder="请输入定金金额" />
        </el-form-item>
        <el-form-item label="收款方式">
          <el-select v-model="depositForm.paymentMethod" placeholder="请选择收款方式" style="width: 100%">
            <el-option
              v-for="method in depositPaymentMethods"
              :key="method.method_id || method.name"
              :label="method.name"
              :value="method.name"
            />
          </el-select>
        </el-form-item>
        <el-form-item label="备注">
          <el-input v-model="depositForm.remark" type="textarea" :rows="2" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="depositCreateVisible = false">取消</el-button>
        <el-button type="primary" @click="submitDeposit" :loading="depositSubmitLoading">确定</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup>
import { confirmNegativeProfitBearer } from '../utils/negativeProfitBearer'
import { ref, reactive, computed, onMounted, watch, nextTick } from 'vue'
import { useRoute } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import api from '../api'
import { formDraft, refreshDraftProducts } from '../utils/formDraft'
const workCopy = formDraft('sales')
import { createSalesRequestId } from '../utils/salesRequestId'
import ShipmentFreightFields from '../components/ShipmentFreightFields.vue'
import AssignedFreightClaims from '../components/AssignedFreightClaims.vue'
import { getStoreId, isStoreUser, isDistributorAccount, hasRole, isSalesQueryOnly } from '../utils/user'

const route = useRoute()
const queryOnly = isSalesQueryOnly()
const dailySettlementLabels = {
  settled: { text: '已下账', type: 'success' },
  partial: { text: '部分下账', type: 'warning' },
  unsettled: { text: '未下账', type: 'info' }
}
const querySummary = ref({ orderCount: 0, totalAmount: 0, actualPayment: 0 })
const traceReadonly = computed(() => !queryOnly && Boolean(route.query.orderId) && String(route.query.trace || '') === '1')
const stores = ref([])
const storesLoaded = ref(false)
const storesLoading = ref(false)
const paymentMethods = ref([])
const couponMethod = name => paymentMethods.value.find(p => p.name === name && p.coupon_entry)
const couponGroup = name => couponMethod(name)?.coupon_entry.group || (paymentMethods.value.some(p => p.coupon_entry?.group === name) ? name : '')
const couponSchemes = name => paymentMethods.value.filter(p => p.coupon_entry?.group === couponGroup(name))
const paymentDisplayOptions = computed(() => [...new Set(paymentMethods.value.map(p => p.coupon_entry?.group || p.name))])
const selectedPaymentDisplays = computed({
  get: () => [...new Set(selectedPayments.value.map(name => couponGroup(name) || name))],
  set: names => { selectedPayments.value = names.flatMap(name => {
    const previous = selectedPayments.value.filter(p => (couponGroup(p) || p) === name)
    return previous.length ? previous : [name]
  }) }
})
const selectCouponPlan = (previous, name) => {
  const method = couponMethod(name)
  if (!method?.coupon_entry.available) return
  selectedPayments.value = selectedPayments.value.map(p => p === previous ? name : p)
  if (previous !== name) delete paymentAmounts[previous]
  if (previous !== name || !method.coupon_entry.manual) paymentAmounts[name] = method.coupon_entry.amount ?? ''
}

const tableData = ref([])
const total = ref(0)
const loading = ref(false)
const exporting = ref(false)

const dialogVisible = ref(false)
const detailVisible = ref(false)
const submitLoading = ref(false)
const dialogTitle = ref('新建订单')
const currentOrder = ref(null)
const remarkDraft = ref('')
const remarkSaving = ref(false)
const returnDialogVisible = ref(false)
const returnSubmitting = ref(false)
const returnOrder = ref(null)
const returnForm = reactive({ reason: '', refundHandling: 'pending', refundRemark: '', refundMethod: '', refundBankInfo: '', refundAmount: '' })
const returnQuote = ref(null), returnQuoteError = ref(''), returnQuoteLoading = ref(false)
const returnLines = ref([])
const returnSelection = computed(() => returnLines.value.filter(i=>i.selected).map(i=>({itemId:i.item_id,quantity:i.qty})))
const returnSource = () => ({items:returnSelection.value,returnMode:returnSelection.value.length ? 'goods' : 'refund_only'})
let returnQuoteSequence = 0, returnTimer
watch(returnSelection, () => { returnForm.refundAmount = '' }, {flush:'sync'})
watch(() => [returnForm.refundMethod, returnForm.refundAmount, returnSelection.value, returnDialogVisible.value], () => {
  clearTimeout(returnTimer)
  if (returnDialogVisible.value && (returnSelection.value.length || returnForm.refundAmount)) returnTimer=setTimeout(loadReturnQuote,350)
  returnQuoteSequence++; returnQuote.value = null; returnQuoteError.value = ''; returnQuoteLoading.value = false
})
async function loadReturnQuote() {
  const sequence = ++returnQuoteSequence
  returnQuote.value = null; returnQuoteError.value = ''; returnQuoteLoading.value = true
  try {
    const result = await api.previewReturnRefund({ ...returnSource(), orderId: returnOrder.value?.order_id,
      refundMethod: returnForm.refundMethod, refundChoice: returnForm.refundHandling === 'no_refund' ? 'no' : 'yes',
      refundAmount: returnForm.refundAmount || undefined })
    if (result.code !== 0) throw Error(result.message || '退款测算失败')
    if (sequence !== returnQuoteSequence) return null
    if (result.data.returnMode !== returnSource().returnMode) throw Error('请先更新退单服务')
    if (result.data.returnMode === 'goods' && ![result.data.selectedRefundLimit, result.data.retainedAmount].every(Number.isFinite)) throw Error('请先更新退单服务')
    returnQuote.value = result.data
    return result.data
  } catch (error) {
    if (sequence === returnQuoteSequence) returnQuoteError.value = error.response?.data?.message || error.message
    return null
  } finally { if (sequence === returnQuoteSequence) returnQuoteLoading.value = false }
}
const returnRefundFiles = ref([])

const canExportOrders = computed(() => isDistributorAccount() || hasRole(['manager', 'store_manager', 'store_admin']))
const actionLabel = (action) => ({
  created: '创建订单',
  draft_created: '创建销售草稿',
  draft_saved: '保存销售草稿',
  submitted: '提交订单',
  approved: '审批通过',
  approved_and_archived: '审批通过并自动归档',
  rejected: '审批拒绝',
  archive_pending_approval: '归档待审批',
  archived: '订单归档',
  cancelled: '订单取消',
  deleted: '删除草稿',
  status_updated: '状态变更'
}[action] || action || '操作')
const orderHasSettlementCost = computed(() => {
  return (currentOrder.value?.OrderItems || []).some(item => item.sales_settlement_cost !== null && item.sales_settlement_cost !== undefined)
})
const orderCanSeeOriginalCost = computed(() => {
  return (currentOrder.value?.OrderItems || []).some(item => item.original_inventory_cost !== undefined)
})

const isArchivedOrder = (status) => ['已归档', 'completed', 'archived'].includes(String(status || ''))
const isUnarchivedOrder = (status) => String(status || '') === '未归档'

const queryParams = reactive({
  page: 1,
  pageSize: 20,
  storeId: '',
  status: '',
  submitUser: '',
  customerName: '',
  orderNo: '',
  productName: '',
  productCode: ''
})
const dateRange = ref([])

let restoringOrder = false
const selectedPayments = ref([])
const paymentAmounts = reactive({})
const availableDepositList = ref([])
const depositLoading = ref(false)
const depositDialogVisible = ref(false)
const depositCreateVisible = ref(false)
const depositListLoading = ref(false)
const depositSubmitLoading = ref(false)
const depositList = ref([])
const depositTotal = ref(0)

const depositQuery = reactive({
  page: 1,
  pageSize: 20,
  status: '',
  customerPhone: ''
})

const depositForm = reactive({
  reservedProduct: '',
  storeId: '',
  customerName: '',
  customerPhone: '',
  amount: '',
  paymentMethod: '',
  remark: ''
})

const orderForm = reactive({
  orderId: null,
  saveRevision: null,
  storeId: '',
  customerName: '',
  customerPhone: '',
  customerSource: '',
  customerSourceL1: '',
  customerSourceL2: '',
  invoiceStatus: '不开票',
  invoiceAmount: '',
  invoiceInfo: '',
  depositId: '',
  items: [],
  nationalSubsidy: 0,
  educationSubsidy: 0,
  discountAmount: 0,
  shipmentFreight: null,
  remark: ''
})
const saleResourceCategories = ref([])

const rejectDialogVisible = ref(false)
const rejectLoading = ref(false)
const rejectReason = ref('')
const rejectOrderId = ref('')

const totalAmount = computed(() => {
  return orderForm.items.reduce((sum, item) => {
    return sum + getItemSubtotal(item)
  }, 0)
})

const actualPayment = computed(() => {
  return Math.max(0, totalAmount.value - (orderForm.nationalSubsidy || 0) - educationSubsidyTotal.value - (orderForm.discountAmount || 0))
})

const selectedDeposit = computed(() => {
  return availableDepositList.value.find(item => item.deposit_id === orderForm.depositId) || null
})

const getItemSubtotal = (item) => {
  const selectedCount = item?.needSn && Array.isArray(item.selectedSns) && item.selectedSns.length
    ? item.selectedSns.length
    : Number(item?.quantity || 1)
  return Number(item?.salePrice || 0) * selectedCount
}

const isEduSubsidySelected = (item) => Boolean(item?.useEduSubsidy)
  || (Array.isArray(item?.selectedResourceTypes) && item.selectedResourceTypes.includes('EDU_SUBSIDY'))

const getSnEducationSubsidyAmount = (sn) => Number(
  sn?.rights?.find(right => right.resource_type === 'EDU_SUBSIDY' && right.current_status === 'AVAILABLE')?.amount || 0
)

const getItemEducationSubsidyAmount = (item) => {
  if (!isEduSubsidySelected(item)) return 0
  const sns = Array.isArray(item?.selectedSns) && item.selectedSns.length
    ? item.selectedSns
    : (item?.selectedSn ? [item.selectedSn] : [])
  if (sns.length && sns.some(sn => Array.isArray(sn.rights))) {
    return sns.reduce((sum, sn) => sum + getSnEducationSubsidyAmount(sn), 0)
  }
  return Number(item?.educationSubsidyAmount || 0)
}

const educationSubsidyTotal = computed(() => {
  const selectedItems = orderForm.items.filter(isEduSubsidySelected)
  return selectedItems.length
    ? selectedItems.reduce((sum, item) => sum + getItemEducationSubsidyAmount(item), 0)
    : Number(orderForm.educationSubsidy || 0)
})

onMounted(async () => {
  if (traceReadonly.value) {
    await openRouteOrderDetail()
    return
  }
  if (isStoreUser() && !queryOnly) {
    queryParams.storeId = getStoreId()
  }
  if (queryOnly) {
    await loadData()
    await openRouteOrderDetail()
    return
  }
  await Promise.allSettled([
    loadData(),
    loadStores(),
    loadPaymentMethods(),
    loadCustomerSources(),
    loadSaleResourceCategories()
  ])
  await openRouteOrderDetail()
})

const loadSaleResourceCategories = async () => {
  try {
    const res = await api.getResourceCategories({ activeOnly: 1 })
    const rows = Array.isArray(res?.data) ? res.data : []
    saleResourceCategories.value = rows.filter(item => item.supports_sale_use)
  } catch (error) {
    console.error('[Sales] 加载资源类别失败:', error)
    saleResourceCategories.value = []
  }
}

watch(() => route.query.orderId, () => {
  openRouteOrderDetail()
})

let invoiceDefaultRevision = 0
let invoiceDefaultManual = false
let invoiceStatusManual = false
let corporateInvoiceAuto = false
let invoiceAmountAuto = false
const markInvoiceStatusManual = () => { invoiceStatusManual = true; corporateInvoiceAuto = false }
const markInvoiceManual = () => { invoiceDefaultManual = true; invoiceDefaultRevision += 1 }
const syncCorporateInvoiceDefaults = async () => {
  const revision = ++invoiceDefaultRevision
  if (orderForm.orderId || invoiceDefaultManual || !dialogVisible.value) return true
  try {
    const res = await api.getSalesInvoiceDefaults({
      payments: selectedPayments.value.map(method => ({ method, amount: paymentAmounts[method], couponGroup: couponGroup(method) })),
      totalAmount: totalAmount.value,
      discountAmount: orderForm.discountAmount,
      educationSubsidy: educationSubsidyTotal.value,
      nationalSubsidy: orderForm.nationalSubsidy
    })
    if (revision !== invoiceDefaultRevision || invoiceDefaultManual) return true
    if (res.code !== 0) throw new Error(res.message || '获取开票默认信息失败')
    if (res.data.applies) {
      if (res.data.invoiceStatus && (!invoiceStatusManual || res.data.invoiceStatus === '开普票')) {
        corporateInvoiceAuto = true
        orderForm.invoiceStatus = res.data.invoiceStatus
      } else if (corporateInvoiceAuto) {
        corporateInvoiceAuto = false
        orderForm.invoiceStatus = '不开票'
      }
      invoiceAmountAuto = true
      orderForm.invoiceAmount = res.data.invoiceAmount
    } else {
      if (corporateInvoiceAuto) orderForm.invoiceStatus = '不开票'
      if (invoiceAmountAuto) orderForm.invoiceAmount = ''
      corporateInvoiceAuto = false
      invoiceAmountAuto = false
    }
    return true
  } catch (error) {
    if (revision === invoiceDefaultRevision) ElMessage.error(error.message || '获取开票默认信息失败，请重试')
    return false
  }
}
watch(() => [selectedPayments.value.map(method => [method, paymentAmounts[method]]), orderForm.nationalSubsidy, orderForm.discountAmount, educationSubsidyTotal.value, totalAmount.value], () => {
  if (!restoringOrder && dialogVisible.value && !orderForm.orderId) syncCorporateInvoiceDefaults()
}, { deep: true })

watch(selectedPayments, (payments) => {
  if (restoringOrder) return
  const hasDeposit = payments.some(isDepositPaymentName)
  if (hasDeposit) {
    loadAvailableDeposits()
  } else {
    orderForm.depositId = ''
    Object.keys(paymentAmounts).forEach(key => {
      if (isDepositPaymentName(key)) delete paymentAmounts[key]
    })
  }
})

function onSalesStoreChange() {
  selectedPayments.value=[]
  Object.keys(paymentAmounts).forEach(key=>delete paymentAmounts[key])
}
watch(() => orderForm.storeId, () => loadPaymentMethods())
watch(() => [orderForm.customerPhone, orderForm.storeId], () => {
  if (restoringOrder) return
  if (selectedPayments.value.some(isDepositPaymentName)) {
    orderForm.depositId = ''
    Object.keys(paymentAmounts).forEach(key => {
      if (isDepositPaymentName(key)) paymentAmounts[key] = 0
    })
    loadAvailableDeposits()
  }
})

const getSalesQueryParams = (includePagination = true) => {
  const [startDate, endDate] = Array.isArray(dateRange.value) ? dateRange.value : []
  const params = {
    storeId: queryParams.storeId || undefined,
    status: queryParams.status || undefined,
    submitUser: queryParams.submitUser || undefined,
    customerName: queryParams.customerName || undefined,
    orderNo: queryParams.orderNo || undefined,
    productName: queryParams.productName || undefined,
    productCode: queryParams.productCode || undefined,
    startDate: startDate || undefined,
    endDate: endDate || undefined
  }
  if (includePagination) {
    params.page = queryParams.page
    params.pageSize = queryParams.pageSize
    if (!queryOnly) params.includeDailySettlement = '1'
  }
  return params
}

const handleSearch = () => {
  queryParams.page = 1
  loadData()
}

const loadData = async () => {
  if (loading.value) return
  loading.value = true
  try {
    const res = await api.getSalesList(getSalesQueryParams())
    if (res.code === 0) {
      tableData.value = res.data?.list || []
      total.value = res.data?.pagination?.total || res.data?.total || 0
      if (queryOnly) {
        querySummary.value = res.data?.summary || { orderCount: 0, totalAmount: 0, actualPayment: 0 }
        stores.value = res.data?.storeOptions || []
      }
    }
  } catch (err) {
    tableData.value = []
    total.value = 0
    querySummary.value = { orderCount: 0, totalAmount: 0, actualPayment: 0 }
    ElMessage.error('加载销售数据失败: ' + (err.message || ''))
  } finally {
    loading.value = false
  }
}

const handleExport = async () => {
  if (exporting.value) return
  exporting.value = true
  try {
    await api.exportSales(getSalesQueryParams(false))
    ElMessage.success('订单导出成功')
  } catch (err) {
    ElMessage.error(err.message || '订单导出失败')
  } finally {
    exporting.value = false
  }
}

const loadStores = async () => {
  if (storesLoaded.value) return stores.value
  storesLoading.value = true
  try {
    // 销售订单允许在同一经销商内临时切换门店，不能使用只返回个人所属门店的通用列表。
    const res = await api.getOrderStoreOptions()
    if (res && res.code === 0 && Array.isArray(res.data)) {
      stores.value = res.data
      storesLoaded.value = true
      return stores.value
    } else {
      stores.value = []
      return []
    }
  } catch (err) {
    ElMessage.error('加载门店列表失败: ' + (err.message || ''))
    stores.value = []
    return []
  } finally {
    storesLoading.value = false
  }
}

let paymentMethodsRequestId=0
const loadPaymentMethods = async () => {
  const requestId=++paymentMethodsRequestId
  try {
    const res = await api.getPaymentMethods(orderForm.storeId || undefined)
    if(requestId!==paymentMethodsRequestId)return
    if (res.code === 0) {
      paymentMethods.value = res.data || []
      ensureDepositPaymentMethod()
    }
  } catch (err) {
    if(requestId!==paymentMethodsRequestId)return
    paymentMethods.value = [
      { method_id: '1', code: 'cash', name: '现金' },
      { method_id: '2', code: 'wechat', name: '微信支付' },
      { method_id: '3', code: 'alipay', name: '支付宝' },
      { method_id: '4', code: 'bank', name: '银行转账' },
      { method_id: 'PM_DEPOSIT', code: 'deposit', name: '定金' }
    ]
  }
}

const ensureDepositPaymentMethod = () => {
  if (!paymentMethods.value.some(pm => isDepositPaymentName(pm.name) || pm.code === 'deposit')) {
    paymentMethods.value.push({ method_id: 'PM_DEPOSIT', code: 'deposit', name: '定金' })
  }
}

const customerSourceL1List = ref([])
const customerSourceL2Options = ref([])
const supplierSearchLoading = ref(false)

const selectedCustomerSourceL1 = computed(() => {
  return customerSourceL1List.value.find(item => String(item.source_id) === String(orderForm.customerSourceL1)) || null
})

const isProductOutboundSource = computed(() => {
  const sourceName = selectedCustomerSourceL1.value?.name || orderForm.customerSourceL1
  return String(sourceName || '').trim() === '产品端出库'
})
const isInstantRetailSource = computed(() => String(selectedCustomerSourceL1.value?.name || orderForm.customerSourceL1 || '').trim() === '即时零售')

const loadCustomerSources = async () => {
  try {
    const res = await api.getCustomerSourceTree()
    if (res.code === 0) {
      customerSourceL1List.value = res.data || []
    }
  } catch (err) {
    console.error('Failed to load customer sources')
  }
}

const onCustomerSourceL1Change = (l1Id) => {
  orderForm.customerSourceL2 = ''
  if (l1Id) {
    const parent = customerSourceL1List.value.find(cs => cs.source_id === l1Id)
    customerSourceL2Options.value = parent?.children || []
  } else {
    customerSourceL2Options.value = []
  }
  syncCustomerSourceValue()
}

const onCustomerSourceL2Change = () => {
  syncCustomerSourceValue()
}

const syncCustomerSourceValue = () => {
  const parent = selectedCustomerSourceL1.value
  const child = customerSourceL2Options.value.find(item => String(item.source_id) === String(orderForm.customerSourceL2))
  orderForm.customerSource = [parent?.name, child?.name].filter(Boolean).join(' / ')
}

const searchSupplierSuggestions = async (queryString, callback) => {
  if (!isProductOutboundSource.value || !String(queryString || '').trim()) {
    callback([])
    return
  }
  supplierSearchLoading.value = true
  try {
    const res = await api.getSupplierList({
      view: 'lookup',
      keyword: String(queryString).trim(),
      status: 1,
      page: 1,
      pageSize: 10
    })
    callback(res.code === 0 ? (res.data?.list || []) : [])
  } catch (error) {
    callback([])
  } finally {
    supplierSearchLoading.value = false
  }
}

const handleSupplierSelect = (supplier) => {
  orderForm.customerName = supplier?.name || ''
  if (!orderForm.customerPhone && supplier?.phone) {
    orderForm.customerPhone = supplier.phone
  }
}

const getPaymentName = (name) => {
  const pm = paymentMethods.value.find(p => p.name === name)
  return pm ? pm.name : name
}

const isDepositPaymentName = (name) => {
  const value = String(name || '').trim().toLowerCase()
  return value === '定金' || value === 'deposit'
}

const depositPaymentMethods = computed(() => paymentMethods.value.filter(method => {
  const name = String(method.name || '')
  return !isDepositPaymentName(name) && !name.includes('政策补贴应收') && !name.includes('客户实收')
}))

const loadAvailableDeposits = async (preserve = false) => {
  if (!orderForm.customerPhone || !orderForm.storeId) {
    availableDepositList.value = []
    return
  }
  depositLoading.value = true
  try {
    const res = await api.getAvailableDeposits({
      customerPhone: orderForm.customerPhone,
      storeId: orderForm.storeId
    })
    if (res.code === 0) {
      availableDepositList.value = res.data || []
      if (preserve !== true && orderForm.depositId) onDepositChange(orderForm.depositId)
    }
  } catch (err) {
    availableDepositList.value = []
  } finally {
    depositLoading.value = false
  }
}

const onDepositChange = (depositId) => {
  const deposit = availableDepositList.value.find(item => item.deposit_id === depositId)
  const methodName = selectedPayments.value.find(isDepositPaymentName) || '定金'
  paymentAmounts[methodName] = deposit ? Number(deposit.available_amount || deposit.amount || 0).toFixed(2) : 0
}

async function restoreOrder(order) {
  restoringOrder = true
  try {
    resetForm()
    orderForm.saveRevision = null
    if (order) hydrateDraftForm(order)
    else if (isStoreUser()) orderForm.storeId = getStoreId()
    if (!await workCopy.restore(order?.order_id, draft => {
      if (order && JSON.stringify(draft.form.saveRevision) !== JSON.stringify(order.saveRevision)) {
        throw new Error('原订单版本已变化，请重新打开并选择使用原表单核对')
      }
      Object.assign(orderForm, draft.form, { orderId: order?.order_id || null, saveRevision: order?.saveRevision })
      selectedPayments.value = draft.methods
      Object.keys(paymentAmounts).forEach(key => delete paymentAmounts[key])
      Object.assign(paymentAmounts, draft.amounts)
      invoiceDefaultManual = draft.invoiceDefaultManual
      invoiceStatusManual = draft.invoiceStatusManual
    })) return false
    await nextTick()
    await Promise.all([loadPaymentMethods(), loadSaleResourceCategories()])
    if (selectedPayments.value.some(isDepositPaymentName)) await loadAvailableDeposits(true)
    let changed = false
    let products = new Map()
    if (orderForm.storeId) {
      try {
        products = await refreshDraftProducts(orderForm.items, params =>
          api.searchProduct({ ...params, storeId: orderForm.storeId }))
      } catch { changed = true }
    }
    for (const [index, item] of orderForm.items.entries()) {
      const product = products.get(String(item.productId))
      if (product) {
        item.searchOptions = [product]
        item.standardPrice = product.standard_price
        item.stockQty = product.stock_qty
        if (Number(product.stock_qty) < Number(item.quantity)) changed = true
      } else if (item.productId && orderForm.storeId) changed = true
      if (!orderForm.storeId || !item.productId) continue
      try {
        const res = await api.getProductPns(orderForm.storeId, item.productId)
        item.pnList = res.data || []
        if (item.pnCode && !item.pnList.includes(item.pnCode)) changed = true
        if (item.needSn) {
          await loadSnList(index)
          for (const sn of item.selectedSns || []) {
            const current = item.snList.find(row => row.sn_code === sn.sn_code)
            if (!current) changed = true
            else Object.assign(sn, current)
          }
        }
      } catch { changed = true }
    }
    if (changed) ElMessage.warning('部分商品库存已变化或无法刷新，请核对 PN 和 SN')
    return true
  } finally {
    await nextTick()
    restoringOrder = false
  }
}

const handleCreate = async () => {
  storesLoaded.value = false
  await loadStores()
  if (!stores.value.length) {
    ElMessage.warning('当前账号没有可选门店，请先配置门店权限')
    return
  }
  dialogTitle.value = '新建订单'
  if (!await restoreOrder(null)) return
  dialogVisible.value = true
}

const handleView = async (row) => {
  if (row.record_type === 'deposit' || row.record_type === 'sales_return') {
    currentOrder.value = {
      ...row,
      OrderItems: row.record_type === 'sales_return' ? (row.OrderItems || []) : [],
      OrderPayments: row.record_type === 'sales_return' ? [] : [{
        payment_method: row.payment_method,
        amount: row.amount,
        payment_time: row.create_time
      }],
      action_logs: []
    }
    remarkDraft.value = currentOrder.value.remark || ''
    detailVisible.value = true
    return
  }
  await openOrderDetail(row.order_id)
}

const handleArchive = async (row) => {
  try {
    const detailResponse = await api.getSalesDetail(row.order_id)
    const orderDetail = detailResponse.data?.data || detailResponse.data || {}
    const orderItems = orderDetail.OrderItems || orderDetail.items || orderDetail.order_items || []
    const soPolicyLines = []
    for (const item of orderItems) {
      const pn = item.pn_code || item.pn || item.product_code
      if (!pn) continue
      const response = await api.getInventoryNbPolicies({ pn, page: 1, pageSize: 100 })
      const result = response.data || response
      const container = result.data || result
      const records = Array.isArray(container) ? container : (container.rows || container.list || [])
      const today = new Date().toISOString().slice(0, 10)
      const policy = records.find(entry => String(entry.pn || '') === String(pn) && String(entry.so_policy || '').trim()
        && String(entry.effective_date || '').slice(0, 10) <= today
        && (!entry.expire_date || String(entry.expire_date).slice(0, 10) >= today))
      if (policy) soPolicyLines.push(`${pn}：${policy.so_policy}`)
    }
    const policyNotice = soPolicyLines.length ? `\n\n以下商品有 SO 政策待获取：\n${[...new Set(soPolicyLines)].join('\n')}\n归档后可在 SN 可用资源中查看并标记完成。` : ''
    await ElMessageBox.confirm(
      `确认归档销售订单 ${row.order_no || ''}？归档后将执行库存、SN、毛利、返利和结算校验。${policyNotice}`,
      '归档确认',
      { type: 'warning', confirmButtonText: '确认归档', cancelButtonText: '取消' }
    )
    const res = await api.updateSales(row.order_id, { order_status: '已归档' })
    if (res.pendingPurchase) ElMessage.info(res.message)
    else if (res.status === 'pending_approval' || res.pendingApproval) {
      ElMessage.warning(res.message || '订单已进入负毛利审批')
    } else if (res.status === '已归档' || res.code === 0) {
      ElMessage.success(res.message || '订单已归档')
    } else {
      ElMessage.error(res.message || '归档失败')
    }
    await loadData()
  } catch (err) {
    if (err === 'cancel' || err === 'close') return
    ElMessage.error(err.response?.data?.message || '归档失败')
  }
}

const handleVoid = async (row) => {
  try {
    const { value } = await ElMessageBox.prompt('请输入作废原因（将记录到订单备注）', `作废订单 ${row.order_no || ''}`, {
      inputType: 'textarea',
      confirmButtonText: '确认作废',
      cancelButtonText: '取消',
      inputPlaceholder: '请输入作废原因',
      type: 'warning'
    })
    const reason = String(value || '').trim()
    const remark = [row.remark, reason ? `作废原因：${reason}` : ''].filter(Boolean).join('\n')
    const res = await api.updateSales(row.order_id, { order_status: 'voided', remark })
    if (res.status === 'voided' || res.code === 0) {
      ElMessage.success(res.message || '订单已作废')
      await loadData()
    } else {
      ElMessage.error(res.message || '作废失败')
    }
  } catch (err) {
    if (err === 'cancel' || err === 'close') return
    ElMessage.error(err.response?.data?.message || '作废失败')
  }
}

const handleReturn = async (row) => {
  const res = await api.getSalesDetail(row.order_id)
  const detail = res.data?.data || res.data || {}
  const lines = detail.OrderItems || detail.items || detail.order_items
  if (!lines?.length) return ElMessage.error('无法获取原单商品')
  returnLines.value = lines.map(i=>({...i,selected:false,qty:Number(i.quantity)}))
  returnOrder.value = row
  returnForm.reason = ''
  returnForm.refundHandling = 'actual_refund'
  returnForm.refundRemark = ''
  returnForm.refundMethod = 'original'
  returnForm.refundBankInfo = ''
  returnForm.refundAmount = ''
  returnQuote.value = null; returnQuoteError.value = ''; returnQuoteLoading.value = false
  returnQuoteSequence++
  returnRefundFiles.value = []
  returnDialogVisible.value = true
}

const submitReturn = async () => {
  const orderId = returnOrder.value?.order_id
  const reason = String(returnForm.reason || '').trim()
  if (!orderId) return ElMessage.warning('订单信息不存在')
  if (!reason) return ElMessage.warning('请输入退单原因')
  returnSubmitting.value = true
  try {
    const refundChoice = returnForm.refundHandling === 'no_refund' ? 'no' : 'yes'
    const refundMethod = refundChoice === 'yes' ? returnForm.refundMethod : ''
    clearTimeout(returnTimer)
    if (!(await loadReturnQuote())) return
    const refundProofUrls = []
    const proofFile = refundMethod && returnQuote.value.customerRefundAmount > 0 ? returnRefundFiles.value[0] : null
    if (proofFile?.raw) {
      if (!proofFile.refundProofUrl) {
        const result = await api.uploadFile(proofFile.raw, 'sales-return')
        const data = result.data || result
        proofFile.refundProofUrl = data.fileId || data.url
        if (!proofFile.refundProofUrl) throw new Error('退款凭证上传失败')
      }
      refundProofUrls.push(proofFile.refundProofUrl)
    }
    const res = await api.submitSalesReturnRequest({
      ...returnSource(),
      orderId,
      reason,
      refundHandling: returnForm.refundHandling || 'pending',
      refundChoice,
      refundMethod,
      refundAmount: returnQuote.value.customerRefundAmount,
      returnTotalAmount: returnQuote.value.totalReturnAmount,
      depositRestoreAmount: returnQuote.value.depositRestoreAmount,
      refundProofUrls,
      refundBankInfo: refundMethod === 'specified' ? returnForm.refundBankInfo.trim() : '',
      refundRemark: String(returnForm.refundRemark || '').trim()
    })
    if (res.code === 0) {
      ElMessage.success(res.message || '退单申请已提交')
      returnDialogVisible.value = false
      await loadData()
    } else {
      ElMessage.error(res.message || '退单申请提交失败')
    }
  } catch (err) {
    ElMessage.error(err.response?.data?.message || '退单申请提交失败')
  } finally {
    returnSubmitting.value = false
  }
}

const openDepositManager = () => {
  depositDialogVisible.value = true
  loadDeposits()
}

const loadDeposits = async () => {
  depositListLoading.value = true
  try {
    const params = { ...depositQuery }
    const res = await api.getDepositList(params)
    if (res.code === 0) {
      depositList.value = res.data?.list || []
      depositTotal.value = res.data?.pagination?.total || res.data?.total || 0
    }
  } catch (err) {
    ElMessage.error('加载定金单失败')
  } finally {
    depositListLoading.value = false
  }
}

const openDepositCreate = async () => {
  await loadStores()
  if (!stores.value.length) {
    ElMessage.warning('当前账号没有可选门店，请先配置门店权限')
    return
  }
  resetDepositForm()
  if (isStoreUser()) {
    depositForm.storeId = getStoreId()
  }
  depositCreateVisible.value = true
}

const resetDepositForm = () => {
  depositForm.storeId = ''
  depositForm.customerName = ''
  depositForm.customerPhone = ''
  depositForm.amount = ''
  depositForm.reservedProduct = ''
  depositForm.paymentMethod = ''
  depositForm.remark = ''
}

const submitDeposit = async () => {
  if (!depositForm.storeId) {
    ElMessage.warning('请选择门店')
    return
  }
  if (!depositForm.customerName || !depositForm.customerPhone) {
    ElMessage.warning('请填写客户信息')
    return
  }
  if (!depositForm.reservedProduct.trim()) {
    ElMessage.warning('请填写预定商品')
    return
  }
  if (Number(depositForm.amount || 0) <= 0) {
    ElMessage.warning('定金金额必须大于0')
    return
  }
  if (!depositForm.paymentMethod) {
    ElMessage.warning('请选择收款方式')
    return
  }
  depositSubmitLoading.value = true
  try {
    const res = await api.createDeposit({
      storeId: depositForm.storeId,
      customerName: depositForm.customerName,
      customerPhone: depositForm.customerPhone,
      amount: depositForm.amount,
      reservedProduct: depositForm.reservedProduct.trim(),
      paymentMethod: depositForm.paymentMethod,
      remark: depositForm.remark
    })
    if (res.code === 0) {
      ElMessage.success(res.data?.message || '定金单已提交')
      depositCreateVisible.value = false
      loadDeposits()
    } else {
      ElMessage.error(res.message || '创建定金单失败')
    }
  } catch (err) {
    ElMessage.error(err.response?.data?.message || '创建定金单失败')
  } finally {
    depositSubmitLoading.value = false
  }
}

const archiveDeposit = async (row) => {
  try {
    await ElMessageBox.confirm(`确认归档定金单 ${row.deposit_no}？`, '归档确认', { type: 'warning' })
    const res = await api.archiveDeposit(row.deposit_id)
    if (res.code === 0) {
      ElMessage.success(res.data?.message || '定金单已归档')
      loadDeposits()
    } else {
      ElMessage.error(res.message || '归档失败')
    }
  } catch (err) {
    if (err !== 'cancel') {
      ElMessage.error(err.response?.data?.message || '归档失败')
    }
  }
}

const depositRefundVisible = ref(false)
const depositRefundBusy = ref(false)
const depositRefundFiles = ref([])
const depositRefundForm = reactive({ row: null, reason: '', method: 'original', bankInfo: '' })
function refundDeposit(row) {
  Object.assign(depositRefundForm, { row, reason: '', method: 'original', bankInfo: '' })
  depositRefundFiles.value = []
  depositRefundVisible.value = true
}
async function submitDepositRefund() {
  if (depositRefundBusy.value) return
  const { row, reason, method, bankInfo } = depositRefundForm
  if (!reason.trim()) return ElMessage.warning('请填写实际退款原因')
  const file = depositRefundFiles.value[0]
  if (method === 'original' && !file) return ElMessage.warning('请上传原支付单截图')
  if (method === 'specified' && !file && !bankInfo.trim()) return ElMessage.warning('请填写银行卡信息或上传收款截图')
  depositRefundBusy.value = true
  try {
    const proofUrls = []
    if (method !== 'no' && file) {
      if (!file.refundProofUrl) {
        const result = await api.uploadFile(file.raw, 'deposit-refund-proof')
        const data = result.data || result
        file.refundProofUrl = data.fileId || data.url
        if (!file.refundProofUrl) throw new Error('退款凭证上传失败')
      }
      proofUrls.push(file.refundProofUrl)
    }
    const res = await api.refundDeposit(row.deposit_id, { amount: row.available_amount,
      reason: reason.trim(), refundChoice: method === 'no' ? 'no' : 'yes', refundMethod: method === 'no' ? '' : method,
      refundBankInfo: method === 'specified' ? bankInfo.trim() : '', refundProofUrls: proofUrls })
    if (res.code !== 0) throw new Error(res.message || '提交退款申请失败')
    depositRefundVisible.value = false
    ElMessage.success('已提交定金退款申请')
    loadDeposits()
  } catch (err) {
    ElMessage.error(err.response?.data?.message || err.message || '提交退款申请失败')
  } finally {
    depositRefundBusy.value = false
  }
}

const openRouteOrderDetail = async () => {
  const orderId = route.query.orderId
  if (orderId) {
    await openOrderDetail(orderId)
  }
}

const openOrderDetail = async (orderId) => {
  if (!orderId) return
  try {
    const res = await api.getSalesDetail(orderId, String(route.query.trace || '') === '1' ? { trace: '1' } : undefined)
    if (res.code === 0) {
      currentOrder.value = res.data
      remarkDraft.value = currentOrder.value.remark || ''
      detailVisible.value = true
    } else {
      ElMessage.error(res.message || '加载订单详情失败')
    }
  } catch (err) {
    ElMessage.error('加载订单详情失败')
  }
}

const saveRemark = async () => {
  if (queryOnly || traceReadonly.value) return
  if (!currentOrder.value?.order_id || currentOrder.value.record_type) return
  remarkSaving.value = true
  try {
    const res = await api.updateSales(currentOrder.value.order_id, { remark: remarkDraft.value })
    if (res.code === 0 || res.status) {
      currentOrder.value.remark = remarkDraft.value
      const row = tableData.value.find(item => item.order_id === currentOrder.value.order_id)
      if (row) row.remark = remarkDraft.value
      ElMessage.success(res.message || '备注已保存')
    } else {
      ElMessage.error(res.message || '备注保存失败')
    }
  } catch (err) {
    ElMessage.error(err.response?.data?.message || '备注保存失败')
  } finally {
    remarkSaving.value = false
  }
}

const handleDialogClose = () => {
  resetForm()
}

const resetForm = () => {
  orderForm.orderId = null
  orderForm.storeId = ''
  orderForm.customerName = ''
  orderForm.customerPhone = ''
  orderForm.customerSource = ''
  orderForm.customerSourceL1 = ''
  orderForm.customerSourceL2 = ''
  invoiceDefaultRevision += 1
  invoiceDefaultManual = false
  invoiceStatusManual = false
  corporateInvoiceAuto = false
  invoiceAmountAuto = false
  orderForm.invoiceStatus = '不开票'
  orderForm.invoiceAmount = ''
  orderForm.invoiceInfo = ''
  orderForm.depositId = ''
  orderForm.items = []
  orderForm.nationalSubsidy = 0
  orderForm.educationSubsidy = 0
  orderForm.discountAmount = 0
  orderForm.shipmentFreight = null
  orderForm.remark = ''
  selectedPayments.value = []
  availableDepositList.value = []
  Object.keys(paymentAmounts).forEach(k => delete paymentAmounts[k])
}

const hydrateDraftForm = (order) => {
  orderForm.orderId = order.order_id
  orderForm.saveRevision = order.saveRevision
  orderForm.storeId = order.store_id || ''
  orderForm.customerName = order.customer_name || ''
  orderForm.customerPhone = order.customer_phone || ''
  orderForm.customerSource = order.customer_source || ''
  orderForm.invoiceStatus = order.invoice_status || '不开票'
  orderForm.invoiceAmount = order.invoice_amount || ''
  orderForm.invoiceInfo = order.invoice_info || ''
  orderForm.depositId = ''
  orderForm.nationalSubsidy = Number(order.national_subsidy || 0)
  orderForm.educationSubsidy = Number(order.education_subsidy || 0)
  orderForm.discountAmount = Number(order.discount_amount || 0)
  orderForm.shipmentFreight = order.shipment_freight || null
  orderForm.remark = order.remark || ''
  orderForm.items = (order.OrderItems || []).map(item => ({
    productId: item.product_id || '',
    productName: item.product_name || '',
    pnCode: item.pn_code || '',
    snCode: item.sn_code || '',
    snId: item.sn_id || '',
    snCodes: item.sn_code ? [item.sn_code] : [],
    snIds: item.sn_id ? [item.sn_id] : [],
    supplierId: item.supplier_id || '',
    supplierName: item.supplier_name || '',
    salePrice: Number(item.sale_price || 0),
    quantity: Number(item.quantity || 1),
    subtotal: Number(item.subtotal || 0),
    needSn: isSnManaged(item.need_sn ?? item.needSn ?? item.Product?.need_sn) || Boolean(item.sn_code || item.sn_id),
    standardPrice: Number(item.sale_price || 0),
    searchLoading: false,
    searchOptions: item.product_id ? [{ product_id: item.product_id, name: item.product_name, need_sn: item.need_sn ?? item.Product?.need_sn }] : [],
    pnList: item.pn_code ? [item.pn_code] : [],
    snList: item.sn_code ? [{ sn_code: item.sn_code, sn_id: item.sn_id || '' }] : [],
    pnLoading: false,
    snLoading: false,
    selectedSn: item.sn_code ? { sn_code: item.sn_code, sn_id: item.sn_id || '' } : null,
    selectedSns: item.sn_code ? [{ sn_code: item.sn_code, sn_id: item.sn_id || '', supplier_id: item.supplier_id || '', supplier_name: item.supplier_name || '' }] : [],
    selectedResourceTypes: typeof item.selected_resource_types === 'string' ? (() => { try { return JSON.parse(item.selected_resource_types) } catch (_) { return [] } })() : (item.selected_resource_types || []),
    educationSubsidyAmount: Number(item.education_subsidy_amount || 0),
    useGovSubsidy: Boolean(item.use_gov_subsidy),
    useEduSubsidy: Boolean(item.use_edu_subsidy),
    useSalesReport: Boolean(item.use_sales_report)
  }))
  selectedPayments.value = (order.OrderPayments || []).map(payment => payment.payment_method).filter(Boolean)
  Object.keys(paymentAmounts).forEach(key => delete paymentAmounts[key])
  ;(order.OrderPayments || []).forEach(payment => {
    paymentAmounts[payment.payment_method] = Number(payment.amount || 0)
    if (payment.deposit_id) orderForm.depositId = payment.deposit_id
  })
  let depositItems = order.deposit_items
  if (typeof depositItems === 'string') {
    try { depositItems = JSON.parse(depositItems) } catch (_) { depositItems = [] }
  }
  if (Array.isArray(depositItems) && depositItems.length) {
    const deposit = depositItems[0]
    if (!selectedPayments.value.some(isDepositPaymentName)) selectedPayments.value.push('定金')
    paymentAmounts['定金'] = Number(deposit.available_amount ?? deposit.amount)
    orderForm.depositId = deposit.depositId || deposit.deposit_id || ''
  }
}

const handleEditDraft = async (row) => {
  try {
    const res = await api.getSalesDetail(row.order_id)
    if (res.code !== 0) {
      ElMessage.error(res.message || '加载销售订单草稿失败')
      return
    }
    storesLoaded.value = false
    await loadStores()
    if (res.data.order_status !== 'draft') return ElMessage.warning('订单状态已变化，请刷新列表')
    if (!await restoreOrder(res.data)) return
    dialogTitle.value = '编辑销售订单草稿'
    dialogVisible.value = true
  } catch (err) {
    ElMessage.error(err.response?.data?.message || '加载销售订单草稿失败')
  }
}

const handleSubmitDraft = async (row) => {
  if (await workCopy.pending(row.order_id)) return handleEditDraft(row)
  try {
    await ElMessageBox.confirm(`提交销售订单草稿 ${row.order_no}？`, '提交订单', {
      confirmButtonText: '确认提交',
      cancelButtonText: '取消',
      type: 'warning'
    })
    const res = await api.submitSalesDraft(row.order_id)
    if (res.code === 0) {
      ElMessage.success(res.data?.message || '销售订单已提交')
      await loadData()
    } else {
      ElMessage.error(res.message || '提交失败')
    }
  } catch (err) {
    if (err !== 'cancel') ElMessage.error(err.response?.data?.message || '提交失败')
  }
}

const handleDeleteDraft = async (row) => {
  try {
    await ElMessageBox.confirm(`确认删除销售订单草稿 ${row.order_no}？`, '删除草稿', {
      confirmButtonText: '确认删除',
      cancelButtonText: '取消',
      type: 'warning'
    })
    const res = await api.deleteSalesDraft(row.order_id)
    if (res.code === 0) {
      ElMessage.success('销售订单草稿已删除')
      await loadData()
    } else {
      ElMessage.error(res.message || '删除失败')
    }
  } catch (err) {
    if (err !== 'cancel') ElMessage.error(err.response?.data?.message || '删除失败')
  }
}

const addItem = () => {
  orderForm.items.push({
    productId: '',
    productName: '',
    pnCode: '',
    snCode: '',
    snId: '',
    snCodes: [],
    snIds: [],
    supplierId: '',
    supplierName: '',
    salePrice: 0,
    quantity: 1,
    subtotal: 0,
    needSn: false,
    standardPrice: 0,
    searchLoading: false,
    searchOptions: [],
    pnList: [],
    snList: [],
    pnLoading: false,
    snLoading: false,
    selectedSn: null,
    selectedSns: [],
    selectedResourceTypes: [],
    educationSubsidyAmount: 0,
    useGovSubsidy: false,
    useEduSubsidy: false,
    useSalesReport: false
  })
}

const removeItem = (index) => {
  orderForm.items.splice(index, 1)
}

const remoteSearchProduct = async (query, index) => {
  if (!query || query.trim() === '') {
    orderForm.items[index].searchOptions = []
    return
  }
  orderForm.items[index].searchLoading = true
  try {
    const params = { keyword: query, pageSize: 10 }
    if (orderForm.storeId) params.storeId = orderForm.storeId
    const res = await api.searchProduct(params)
    if (res.code === 0) {
      orderForm.items[index].searchOptions = res.data?.list || []
    } else {
      orderForm.items[index].searchOptions = []
    }
  } catch {
    orderForm.items[index].searchOptions = []
  } finally {
    orderForm.items[index].searchLoading = false
  }
}

const formatProductOptionLabel = (product) => {
  const price = product.standard_price ?? 0
  let stockText = ''
  if (product.current_store_stock_qty > 0) {
    stockText = ` 当前门店库存:${product.current_store_stock_qty}`
  } else if (product.other_store_stock_qty > 0) {
    stockText = ` 其他门店库存:${product.other_store_stock_qty}`
  } else if (product.stock_qty != null || product.total_stock_qty != null) {
    stockText = ' 无库存'
  }
  return `${product.name} [${product.product_code}] ¥${price}${stockText}`
}

const normalizePnCodes = (value) => {
  if (!value) return []
  if (Array.isArray(value)) {
    return value.map(v => typeof v === 'string' ? v : (v?.pn_code || v?.pnCode || v?.pn || '')).filter(Boolean)
  }
  return String(value).split(new RegExp('[,\\s\\uFF0C\\u3001]+')).map(v => v.trim()).filter(Boolean)
}

const isSnManaged = (value) => value === true || value === 1 || value === '1' || String(value).toLowerCase() === 'true'

const getMatchedPnCodes = (product) => {
  const codes = [
    ...normalizePnCodes(product?.pn_list),
    ...normalizePnCodes(product?.pnList),
    ...normalizePnCodes(product?.pn_code),
    ...normalizePnCodes(product?.pn),
    ...normalizePnCodes(product?.manufacturer_code),
    ...normalizePnCodes(product?.manufacturerCode)
  ]
  return [...new Set(codes)]
}

const onProductChange = async (productId, index) => {
  const opts = orderForm.items[index].searchOptions || []
  const found = opts.find(p => p.product_id === productId)
  if (found) {
    const matchedPns = getMatchedPnCodes(found)
    orderForm.items[index].productName = found.name
    orderForm.items[index].salePrice = parseFloat(found.standard_price) || 0
    orderForm.items[index].needSn = isSnManaged(found.need_sn)
    orderForm.items[index].standardPrice = parseFloat(found.standard_price) || 0
    orderForm.items[index].pnCode = matchedPns[0] || ''
    orderForm.items[index].snCode = ''
    orderForm.items[index].snCodes = []
    orderForm.items[index].snIds = []
    orderForm.items[index].pnList = matchedPns
    orderForm.items[index].snList = []
    orderForm.items[index].snId = ''
    orderForm.items[index].supplierId = ''
    orderForm.items[index].supplierName = ''
    orderForm.items[index].selectedSn = null
    orderForm.items[index].selectedSns = []
    orderForm.items[index].selectedResourceTypes = []
    orderForm.items[index].useGovSubsidy = false
    orderForm.items[index].useEduSubsidy = false
    orderForm.items[index].useSalesReport = false
    orderForm.items[index].stockQty = found.stock_qty

    if (orderForm.storeId && productId) {
      orderForm.items[index].pnLoading = true
      try {
        console.log('[onProductChange] fetching PNs for store:', orderForm.storeId, 'product:', productId)
        const pnRes = await api.getProductPns(orderForm.storeId, productId)
        console.log('[onProductChange] PN result:', pnRes)
        if (pnRes.code === 0 && pnRes.data && pnRes.data.length > 0) {
          const mergedPns = [...new Set([...matchedPns, ...pnRes.data])]
          orderForm.items[index].pnList = mergedPns
          if (!orderForm.items[index].pnCode) {
            orderForm.items[index].pnCode = mergedPns[0]
          }
          console.log('[onProductChange] set pnList:', mergedPns, 'default pnCode:', orderForm.items[index].pnCode)
          if (isSnManaged(found.need_sn)) {
            console.log('[onProductChange] product needs SN, loading SN list...')
            await loadSnList(index)
          }
        } else if (isSnManaged(found.need_sn) && orderForm.items[index].pnCode) {
          await loadSnList(index)
        }
      } catch (e) { console.error('[onProductChange] error loading PNs:', e) }
      finally { orderForm.items[index].pnLoading = false }
    }

  } else {
    orderForm.items[index].productName = ''
    orderForm.items[index].salePrice = 0
    orderForm.items[index].needSn = false
    orderForm.items[index].snCode = ''
    orderForm.items[index].snCodes = []
    orderForm.items[index].snId = ''
    orderForm.items[index].snIds = []
    orderForm.items[index].selectedSn = null
    orderForm.items[index].selectedSns = []
    orderForm.items[index].pnList = []
  }
}

const loadSnList = async (index) => {
  const item = orderForm.items[index]
  if (!orderForm.storeId || !item.productId) {
    console.log('[loadSnList] skipped, storeId:', orderForm.storeId, 'productId:', item.productId)
    return
  }
  item.snLoading = true
  try {
    console.log('[loadSnList] fetching SNs for store:', orderForm.storeId, 'product:', item.productId, 'pn:', item.pnCode)
    const snRes = await api.getProductSns(orderForm.storeId, item.productId, item.pnCode || '')
    console.log('[loadSnList] result:', snRes)
    if (snRes.code === 0) {
      item.snList = snRes.data || []
      console.log('[loadSnList] loaded', item.snList.length, 'SNs')
    } else {
      console.log('[loadSnList] api error:', snRes.message)
      item.snList = []
    }
  } catch (e) {
    console.error('[loadSnList] exception:', e)
    item.snList = []
  }
  finally { item.snLoading = false }
}

const onPnChange = async (index) => {
  const item = orderForm.items[index]
  item.snCode = ''
  item.snCodes = []
  item.snId = ''
  item.snIds = []
  item.supplierId = ''
  item.supplierName = ''
  item.selectedSn = null
  item.selectedSns = []
  if (item.needSn) item.quantity = 1
  item.selectedResourceTypes = []
  item.useGovSubsidy = false
  item.useEduSubsidy = false
  item.useSalesReport = false
  if (item.needSn) {
    console.log('[onPnChange] PN changed, reloading SN list for pn:', item.pnCode)
    await loadSnList(index)
  }
}

const onSnChange = (value, index) => {
  const item = orderForm.items[index]
  const snCodes = (Array.isArray(value) ? value : [value])
    .map(code => String(code || '').trim())
    .filter(Boolean)
  const selectedSns = snCodes.map(snCode => (
    (item.snList || []).find(row => String(row.sn_code || '').trim() === snCode)
      || { sn_code: snCode, sn_id: '' }
  ))
  const firstSn = selectedSns[0] || null
  item.snCodes = snCodes
  item.snIds = selectedSns.map(sn => sn.sn_id).filter(Boolean)
  item.snCode = firstSn?.sn_code || ''
  item.snId = firstSn?.sn_id || ''
  item.supplierId = firstSn?.supplier_id || ''
  item.supplierName = firstSn?.supplier_name || ''
  item.selectedSns = selectedSns
  item.selectedSn = firstSn
  item.quantity = snCodes.length || 1
  item.salePrice = firstSn
    ? (parseFloat(firstSn.effective_sale_price) || item.standardPrice || 0)
    : (item.standardPrice || 0)
  item.selectedResourceTypes = []
  item.useGovSubsidy = false
  item.useEduSubsidy = false
  item.useSalesReport = false
}

const getCurrentSnFallbacks = (item) => {
  const selectedCodes = Array.isArray(item?.snCodes) ? item.snCodes : []
  return selectedCodes
    .filter(code => !(item.snList || []).some(sn => String(sn.sn_code || '').trim() === String(code).trim()))
    .map(sn_code => ({ sn_code }))
}

const resourceAvailable = (item, type) => {
  const selectedSns = Array.isArray(item.selectedSns) && item.selectedSns.length
    ? item.selectedSns
    : (item.selectedSn ? [item.selectedSn] : [])
  return selectedSns.length > 0 && selectedSns.every(sn => (
    sn.rights?.some(right => right.resource_type === type && right.current_status === 'AVAILABLE')
  ))
}

const onPnBlur = async (index) => {
  await onPnChange(index)
}

const buildSalesOrderPayload = (untaxedInvoiceConfirmed = false) => ({
  ...(orderForm.orderId ? { saveContract: 1, expectedRevision: orderForm.saveRevision, requestId: createSalesRequestId() } : {}),
  storeId: orderForm.storeId,
  customerName: orderForm.customerName,
  customerPhone: orderForm.customerPhone,
  customerSource: orderForm.customerSource,
  invoiceStatus: orderForm.invoiceStatus,
  invoiceAmount: orderForm.invoiceStatus === '不开票' ? 0 : orderForm.invoiceAmount,
  invoiceInfo: orderForm.invoiceInfo,
  untaxedInvoiceConfirmed,
  items: orderForm.items.flatMap(item => {
    const baseItem = {
      productId: item.productId,
      productName: item.productName,
      pnCode: item.pnCode,
      supplierId: item.supplierId || '',
      supplierName: item.supplierName || '',
      unitPrice: item.salePrice,
      quantity: item.quantity,
      useGovSubsidy: item.useGovSubsidy,
      useEduSubsidy: item.useEduSubsidy,
      educationSubsidyAmount: getItemEducationSubsidyAmount(item),
      useSalesReport: item.useSalesReport,
      selectedResourceTypes: item.selectedResourceTypes || []
    }
    const selectedSns = item.needSn && Array.isArray(item.selectedSns)
      ? item.selectedSns.filter(sn => sn && sn.sn_code)
      : []
    if (!selectedSns.length) {
      return [{ ...baseItem, snCode: item.snCode, snId: item.snId || '' }]
    }
    return selectedSns.map(sn => ({
      ...baseItem,
      educationSubsidyAmount: getSnEducationSubsidyAmount(sn),
      snCode: sn.sn_code,
      snId: sn.sn_id || '',
      supplierId: sn.supplier_id || '',
      supplierName: sn.supplier_name || '',
      quantity: 1
    }))
  }),
  payments: selectedPayments.value.map(pm => ({
    method: pm,
    amount: paymentAmounts[pm] || 0,
    depositId: isDepositPaymentName(pm) ? orderForm.depositId : undefined
  })),
  nationalSubsidy: orderForm.nationalSubsidy,
  educationSubsidy: educationSubsidyTotal.value,
  discountAmount: orderForm.discountAmount,
  shipmentFreight: orderForm.shipmentFreight,
  remark: orderForm.remark
})

const saveOrderDraft = async () => {
  if (submitLoading.value) return
  submitLoading.value = true
  try {
    const id = orderForm.orderId
    const incomplete = !orderForm.storeId || orderForm.items.some(item =>
      !item.productId || item.salePrice == null || item.salePrice === '' || !item.quantity) ||
      selectedPayments.value.some(name => paymentAmounts[name] == null || paymentAmounts[name] === '')
    const items = orderForm.items.map(item => ({ ...item, searchLoading: false, snLoading: false, pnLoading: false,
      searchOptions: (item.searchOptions || []).filter(row => row.product_id === item.productId), snList: [], pnList: [] }))
    const snapshot = { form: { ...orderForm, items }, methods: selectedPayments.value, amounts: paymentAmounts,
      invoiceDefaultManual, invoiceStatusManual }
    const res = await workCopy.save(id, snapshot, incomplete, () => {
      const data = buildSalesOrderPayload()
      return id ? api.updateSalesDraft(id, data) : api.saveSalesDraft(data)
    })
    if (res.privateDraft || res.code === 0) {
      if (!res.privateDraft) ElMessage.success(res.data?.message || '销售订单草稿已保存')
      dialogVisible.value = false
      await loadData()
    } else {
      ElMessage.error(res.message || '保存草稿失败')
    }
  } catch (err) {
    ElMessage.error(err.response?.data?.message || '保存草稿失败')
  } finally {
    submitLoading.value = false
  }
}

const handleSubmit = async () => {
  if (!await syncCorporateInvoiceDefaults()) return
  if (!orderForm.storeId) {
    ElMessage.warning('请选择门店')
    return
  }
  if (!orderForm.customerName || !orderForm.customerPhone) {
    ElMessage.warning('请填写客户信息')
    return
  }
  if (orderForm.items.length === 0) {
    ElMessage.warning('请添加商品')
    return
  }

  for (let i = 0; i < orderForm.items.length; i++) {
    const item = orderForm.items[i]
    if (!item.productId) {
      ElMessage.warning(`第 ${i + 1} 行未选择商品`)
      return
    }
  }

  const paymentTotal = selectedPayments.value.reduce((sum, pm) => sum + (Number(paymentAmounts[pm]) || 0), 0)
  if (selectedPayments.value.some(pm => couponGroup(pm) && !couponMethod(pm))) {
    ElMessage.warning('请选择优惠券方案')
    return
  }
  if (selectedPayments.value.some(pm => couponMethod(pm)?.coupon_entry.manual &&
    (!/^\d+(?:\.\d{1,2})?$/.test(String(paymentAmounts[pm] ?? '')) || Number(paymentAmounts[pm]) <= 0))) {
    ElMessage.warning('请填写大于 0 的实际抵扣金额，最多两位小数')
    return
  }
  if (Math.abs(paymentTotal - actualPayment.value) > 0.01) {
    ElMessage.warning('支付金额与实付金额不匹配')
    return
  }
  const depositPayment = selectedPayments.value.find(isDepositPaymentName)
  if (depositPayment && !orderForm.depositId) {
    ElMessage.warning('请选择需要核销的定金单')
    return
  }

  submitLoading.value = true
  try {
    let untaxedInvoiceConfirmed = false
    if (orderForm.invoiceStatus !== '不开票' && orderForm.items.some(item => (
      item.selectedSns?.some(sn => sn?.tax_type === 'UNTAXED') || item.selectedSn?.tax_type === 'UNTAXED'
    ))) {
      await ElMessageBox.confirm('该机器为未税库存，请确认是否允许开票销售。', '未税库存提醒', { type: 'warning', confirmButtonText: '确认继续', cancelButtonText: '返回修改' })
      untaxedInvoiceConfirmed = true
    }
    const data = buildSalesOrderPayload(untaxedInvoiceConfirmed)
    let res
    if (orderForm.orderId) {
      res = await api.updateSalesDraft(orderForm.orderId, data)
      if (res.code === 0) res = await api.submitSalesDraft(orderForm.orderId)
    } else {
      res = await api.createSales(data)
    }
    if (res.code === 0) {
      await workCopy.clear(orderForm.orderId)
      if (res.data?.negativeGrossProfit) {
        ElMessage.warning(res.data.message || '订单已提交，当前为负毛利，归档时将进入审批')
      } else {
        ElMessage.success(res.data?.message || '订单创建成功')
      }
      dialogVisible.value = false
      await loadData()
    } else {
      ElMessage.error(res.message || '创建失败')
    }
  } catch (err) {
    if (err === 'cancel' || err === 'close') return
    const msg = err.response?.data?.message || (err.isAxiosError ? err.message : '') || '创建订单失败'
    ElMessage.error(msg)
  } finally {
    submitLoading.value = false
  }
}

const handleApprove = async (row) => {
  try {
    const data = await confirmNegativeProfitBearer()
    const res = await api.approveOrder(row.order_id, data)
    if (res.code === 0) {
      ElMessage.success(res.message || '审批通过')
      loadData()
    } else {
      ElMessage.error(res.message || '审批失败')
    }
  } catch (err) {
    if (err !== 'cancel') {
      const msg = err.response?.data?.message || '审批失败'
      ElMessage.error(msg)
    }
  }
}

const handleReject = (row) => {
  rejectOrderId.value = row.order_id
  rejectReason.value = ''
  rejectDialogVisible.value = true
}

const confirmReject = async () => {
  rejectLoading.value = true
  try {
    const res = await api.rejectOrder(rejectOrderId.value, { reason: rejectReason.value })
    if (res.code === 0) {
      ElMessage.success(res.message || '已拒绝')
      rejectDialogVisible.value = false
      loadData()
    } else {
      ElMessage.error(res.message || '操作失败')
    }
  } catch (err) {
    const msg = err.response?.data?.message || '操作失败'
    ElMessage.error(msg)
  } finally {
    rejectLoading.value = false
  }
}

const formatDate = (dateStr) => {
  if (!dateStr) return '-'
  const date = new Date(dateStr)
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  const hour = String(date.getHours()).padStart(2, '0')
  const minute = String(date.getMinutes()).padStart(2, '0')
  const second = String(date.getSeconds()).padStart(2, '0')
  return `${year}-${month}-${day} ${hour}:${minute}:${second}`
}

const getStatusType = (status) => {
  const types = { draft: 'info', completed: 'success', archived: 'success', '已归档': 'success', '未归档': 'warning', pending_approval: 'warning', pending_store_approval: 'warning', pending_distributor_approval: 'warning', cancelled: 'danger', voided: 'danger', '已作废': 'danger', return_pending: 'warning', return_rejected: 'danger', returned: 'info', deposit_receipt: 'success' }
  return types[status] || 'info'
}

const getStatusText = (status) => {
  const texts = { draft: '草稿', completed: '已归档', archived: '已归档', '已归档': '已归档', '未归档': '未归档', pending_approval: '待店长审批', pending_store_approval: '待店长审批', pending_distributor_approval: '待经销商总权限审批', cancelled: '已取消', voided: '已作废', '已作废': '已作废', return_pending: '退单审批中', return_rejected: '退单已拒绝', returned: '已退单', deposit_receipt: '定金收款' }
  return texts[status] || status
}

const getDepositStatusType = (status) => {
  const types = {
    available: 'success',
    submitted: 'warning',
    archived: 'success',
    redeemed: 'info',
    refund_pending: 'warning',
    refunded: 'danger',
    voided: 'danger'
  }
  return types[status] || 'info'
}

const getDepositStatusText = (status) => {
  const texts = {
    available: '可使用',
    submitted: '已提交',
    archived: '已归档',
    redeemed: '已核销',
    refund_pending: '退款审批中',
    refunded: '已退款',
    voided: '已作废'
  }
  return texts[status] || status
}
</script>

<style scoped>
.sales-table-scroll { border-radius: 8px; }
.sales-order-table { font-size: 13px; }
.sales-order-table th { height: 44px; }
.sales-order-table td { padding-block: 10px; }
.sales-order-table .money-column { font-variant-numeric: tabular-nums; }
.sales-order-table td.order-date-cell { white-space: normal; line-height: 20px; }
.sales-order-table td.order-status-cell { white-space: normal; }
.sales-order-table td.order-status-cell :deep(.el-tag) { height: auto; white-space: normal; padding: 4px 8px; line-height: 18px; }
.sales-order-table td.operation-column { white-space: normal; line-height: 30px; }
.sales-order-table .operation-column :deep(.el-button) { margin: 0 10px 0 0; }
.order-detail h4 { padding: 10px 12px; border-left: 3px solid var(--erp-primary); background: var(--erp-primary-soft); border-radius: 0 6px 6px 0; color: var(--erp-text); }
:global(.sales-detail-dialog) { max-width: calc(100vw - 40px); }

.query-summary { margin-bottom: 16px; }
.query-summary-note { color: #909399; font-size: 12px; margin: 12px 0 0; }
:global(.sales-order-dialog) {
  max-width: calc(100vw - 40px);
}
:global(.sales-order-dialog .el-dialog__body) {
  overflow-x: hidden;
}
.card-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 16px;
}
.card-header > div {
  display: flex;
  flex-shrink: 0;
}
.sales-actions {
  align-items: center;
  gap: 8px;
}
.sales-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}
.filter-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  margin-bottom: 16px;
}
.sales-filter-control {
  width: 150px;
}
.sales-filter-product {
  width: 190px;
}
.sales-filter-status {
  width: 150px;
}
.sales-filter-date {
  width: 240px;
}
.sales-filter-date :deep(.el-range-input) {
  width: 76px;
}
.sales-filter-date :deep(.el-range-separator) {
  width: 24px;
}
.sales-page {
  width: 100%;
  min-width: 0;
}
.sales-table-scroll {
  position: relative;
  width: 100%;
  max-width: 100%;
  overflow-x: auto;
  overflow-y: hidden;
  border: 1px solid var(--el-border-color-lighter);
}
.sales-order-table {
  width: 100%;
  min-width: 1300px;
  border-collapse: collapse;
  table-layout: fixed;
}
.sales-order-table .order-no-column {
  width: 150px;
}
.sales-order-table .settlement-status-column {
  width: 94px;
}
.sales-order-table .order-no-cell {
  white-space: normal;
  vertical-align: middle;
}
.sales-order-table .order-no-text {
  display: -webkit-box;
  max-height: 40px;
  overflow: hidden;
  line-height: 20px;
  overflow-wrap: anywhere;
  word-break: break-all;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}
.sales-order-table th,
.sales-order-table td {
  box-sizing: border-box;
  height: 48px;
  padding: 0 12px;
  border-right: 1px solid var(--el-border-color-lighter);
  border-bottom: 1px solid var(--el-border-color-lighter);
  color: var(--el-text-color-regular);
  text-align: left;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.sales-order-table th {
  background: var(--el-fill-color-light);
  color: var(--el-text-color-secondary);
  font-weight: 600;
}
.sales-order-table tbody tr:nth-child(even) {
  background: var(--el-fill-color-lighter);
}
.sales-order-table tbody tr:hover {
  background: var(--el-fill-color-light);
}
.sales-order-table .money-column {
  width: 110px;
  text-align: right;
}
.sales-order-table .remark-column {
  width: 180px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sales-order-table .operation-column {
  width: 240px;
}
.sales-table-state {
  box-sizing: border-box;
  width: 100%;
  min-width: 1300px;
  padding: 42px 16px;
  color: var(--el-text-color-secondary);
  text-align: center;
  white-space: nowrap;
}
.items-table {
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  max-width: 100%;
  padding: 12px;
  overflow: hidden;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
  background: var(--el-fill-color-blank);
  box-shadow: 0 1px 3px rgb(0 0 0 / 4%);
}
.product-details-item {
  align-items: flex-start;
}
.product-details-item :deep(.el-form-item__content) {
  min-width: 0;
  max-width: calc(100% - 90px);
}
.items-table :deep(.el-table) {
  width: 100% !important;
  max-width: 100%;
  border-radius: 6px;
}
.items-table :deep(.el-table__inner-wrapper),
.items-table :deep(.el-scrollbar),
.items-table :deep(.el-scrollbar__wrap) {
  max-width: 100%;
}
.items-table :deep(.el-table__header th) {
  background: var(--el-fill-color-light);
}
.items-table > .el-button {
  margin-top: 12px;
}
.mt-10 { margin-top: 10px; }
.mt-20 { margin-top: 20px; }
.ml-5 { margin-left: 5px; }
.supplement-net-total {
  margin-top: 8px;
  color: var(--el-text-color-secondary);
  text-align: right;
  font-size: 13px;
}
.payment-methods {
  border: 1px solid #ebeef5;
  padding: 10px;
  border-radius: 4px;
}
.deposit-payment-row {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  margin-right: 10px;
  margin-bottom: 8px;
}
.order-summary {
  background: #f5f7fa;
  padding: 15px;
  border-radius: 4px;
  margin-top: 20px;
}
.resource-checks { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 4px; }
.resource-warning { color: #e6a23c; font-size: 12px; line-height: 1.4; }
.muted { color: #909399; font-size: 12px; }
.remark-editor {
  display: flex;
  align-items: flex-start;
  gap: 12px;
}
.remark-editor .el-input {
  flex: 1;
}
.return-form {
  margin-top: 20px;
}
.summary-item {
  display: flex;
  justify-content: space-between;
  padding: 5px 0;
}
.summary-item.total {
  font-weight: bold;
  font-size: 16px;
  border-top: 1px solid #ddd;
  padding-top: 10px;
  margin-top: 10px;
}
.summary-item span { color: #f56c6c; }
.supplier-suggestion {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}
.supplier-suggestion-meta {
  color: #909399;
  font-size: 12px;
}
.selected-sn-count {
  margin-bottom: 4px;
  color: var(--el-color-primary);
  font-size: 12px;
}
.sn-quantity {
  display: inline-block;
  width: 60px;
  color: var(--el-text-color-primary);
  text-align: center;
}
</style>
