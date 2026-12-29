<template>
  <div class="finance-page">
    <ExpenseInvoiceDialog ref="expenseInvoiceDialog" />
    <el-card>
      <template #header>
        <span>财务管理</span>
        <el-button link type="primary" @click="router.push('/finance/prepaid')">预付费用管理</el-button>
        <el-button v-if="!['expense', 'payment'].includes(activeTab)" link type="primary" @click="router.push('/finance/profit-statement')">财务月结与差异</el-button>
      </template>

      <el-tabs v-model="activeTab" class="module-tabs">
        <el-tab-pane label="日结单" name="daily">
          <div class="filter-bar">
            <el-date-picker v-model="queryParams.dateRange" type="daterange" range-separator="至"
              start-placeholder="开始日期" end-placeholder="结束日期" value-format="YYYY-MM-DD" />
            <el-select v-model="queryParams.storeId" placeholder="选择门店" clearable style="width: 150px" @change="loadDailyData">
              <el-option label="全部门店" value="" />
              <el-option v-for="store in stores" :key="store.store_id" :label="store.name" :value="store.store_id" />
            </el-select>
            <el-select v-model="dailyCustomerName" placeholder="客户名称" clearable filterable remote :remote-method="searchDailyCustomers" :loading="dailyCustomerLoading" style="width: 190px" @change="loadDailyData">
              <el-option v-for="name in dailyCustomerOptions" :key="name" :label="name" :value="name" />
            </el-select>
            <el-select v-model="paymentMethodFilter" placeholder="收款方式" clearable style="width: 130px" @change="loadDailyData">
              <el-option label="全部" value="" />
              <el-option v-for="pm in paymentMethods" :key="pm.method_id" :label="pm.name" :value="pm.name" />
            </el-select>
            <el-select v-model="settledFilter" placeholder="下账状态" clearable style="width: 120px" @change="loadDailyData">
              <el-option label="全部" value="" />
              <el-option label="未下账" value="0" />
              <el-option label="已下账" value="1" />
            </el-select>
            <el-select v-model="settlementAccountFilter" placeholder="结算账号" clearable style="width: 150px" @change="loadDailyData">
              <el-option label="全部" value="" />
              <el-option v-for="acc in settlementAccounts" :key="acc.account_id" :label="acc.account_name" :value="acc.account_id" />
            </el-select>
            <el-button type="primary" @click="loadDailyData">搜索</el-button>
            <el-button type="success" :loading="exportingList === 'daily'" @click="handleExportDaily">导出</el-button>
            <el-button type="success" @click="openBatchSettleDialog" :disabled="selectedDetailIds.length === 0">
              批量下账 ({{ selectedDetailIds.length }})
            </el-button>
          </div>

          <el-table :data="dailyDetails" stripe border @selection-change="onDetailSelectionChange" ref="detailTableRef">
            <el-table-column type="selection" width="40" :selectable="(r) => !r.is_settled" />
            <el-table-column prop="statement_date" label="日期" width="110" sortable />
            <el-table-column prop="order_no" label="业务单号" width="170" />
            <el-table-column label="业务类型" width="100">
              <template #default="{ row }">{{ dailyBusinessTypeText(row.business_type) }}</template>
            </el-table-column>
            <el-table-column prop="customer_name" label="客户" width="100" />
            <el-table-column prop="payment_method" label="收款方式" width="110" />
            <el-table-column label="收款金额" width="110">
              <template #default="{ row }">¥{{ row.amount }}</template>
            </el-table-column>
            <el-table-column label="结算账号" width="140">
              <template #default="{ row }">
                {{ row.settlementAccount?.account_name || '-' }}
              </template>
            </el-table-column>
            <el-table-column label="门店" width="130">
              <template #default="{ row }">{{ row.store_name || '-' }}</template>
            </el-table-column>
            <el-table-column label="状态" width="100">
              <template #default="{ row }">
                <el-tag :type="row.is_settled ? 'success' : 'warning'" size="small">
                  {{ row.is_settled ? '已下账' : '未下账' }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column label="下账时间" width="160">
              <template #default="{ row }">{{ row.settled_at ? formatDateTime(row.settled_at) : '-' }}</template>
            </el-table-column>
            <el-table-column label="操作" width="90" fixed="right">
              <template #default="{ row }">
                <el-button
                  v-if="!row.is_settled"
                  size="small"
                  type="warning"
                  @click="handleSettleDetail(row)"
                >下账</el-button>
                <span v-else style="color: #67c23a; font-size: 12px;">已下账</span>
              </template>
            </el-table-column>
          </el-table>

          <div class="daily-summary">
            <span>共计 <strong>{{ dailyTotal }}</strong> 条记录</span>
            <span style="margin-left: 24px;">总金额：<strong class="total-amount">¥{{ dailyTotalAmount.toFixed(2) }}</strong></span>
          </div>

          <el-pagination
            v-model:current-page="queryParams.page"
            v-model:page-size="queryParams.pageSize"
            :total="dailyTotal"
            layout="total, sizes, prev, pager, next"
            @size-change="loadDailyData"
            @current-change="loadDailyData"
          />
        </el-tab-pane>

        <el-tab-pane label="产品端毛利" name="product-settlement" lazy>
          <div class="filter-bar">
            <el-date-picker
              v-model="productSettlementQuery.dateRange"
              type="daterange"
              range-separator="至"
              start-placeholder="开始日期"
              end-placeholder="结束日期"
              value-format="YYYY-MM-DD"
            />
            <el-select v-model="productSettlementQuery.storeId" placeholder="选择门店" clearable style="width: 150px">
              <el-option label="全部门店" value="" />
              <el-option v-for="store in stores" :key="store.store_id" :label="store.name" :value="store.store_id" />
            </el-select>
            <el-select v-model="dailyBusinessTypeFilter" placeholder="业务类型" clearable style="width: 140px" @change="loadDailyData">
              <el-option label="销售收款" value="sales_receipt" /><el-option label="定金收款" value="deposit_receipt" />
            </el-select>
            <el-select v-model="productSettlementQuery.entryType" placeholder="单据类型" clearable style="width: 140px">
              <el-option label="全部类型" value="" />
              <el-option label="销售结算" value="sale" />
              <el-option label="退货调整" value="return" />
              <el-option label="教育20%返利" value="education" />
              <el-option label="厂家返利/价保" value="manufacturer" />
              <el-option label="外调费收入" value="external" />
              <el-option label="外调费退回" value="external_return" />
            </el-select>
            <el-select v-model="productSettlementQuery.status" placeholder="结算状态" clearable style="width: 140px">
              <el-option label="全部状态" value="" />
              <el-option label="已入账" value="posted" />
              <el-option label="待补成本" value="cost_pending" />
              <el-option label="待核销返利" value="policy_pending" />
            </el-select>
            <el-input v-model="productSettlementQuery.keyword" placeholder="商品 / PN / SN" clearable style="width: 180px" />
            <el-input v-model="productSettlementQuery.sourceOrderNo" placeholder="来源销售订单号" clearable style="width: 180px" />
            <el-button type="primary" @click="loadProductSettlementData">搜索</el-button>
            <el-button type="success" :loading="exportingList === 'product-settlement'" @click="handleExportProductSettlement">导出</el-button>
          </div>

          <details style="margin:6px 0 10px;font-size:13px;line-height:1.7;color:var(--el-text-color-secondary)"><summary style="cursor:pointer;color:var(--el-color-primary)">产品端毛利计算</summary><div style="padding:6px 0">产品端毛利＝提货差＋原单外调费＋已整笔核销的厂家返利、价保及教育补贴20%。待核销返利暂不计入；产品端费用独立列示。待补成本可展开单据后手工补录。</div></details>

          <el-table :data="productSettlementData" stripe border v-loading="productSettlementLoading">
            <el-table-column type="expand" label="详情" width="65">
              <template #default="{ row }">
                <div style="padding: 16px 24px">
                  <p>来源销售订单：{{ row.sourceOrderNo }} ｜ 门店：{{ row.storeName }} ｜ 公式版本：{{ row.formulaVersion }}</p>
                  <p>{{ row.calculationNote }}</p>
                  <el-button v-if="row.policySettlementId" type="primary" link @click="rebatePolicyDetail.open(row.policySettlementId)">查看政策、毛利分配及抵扣记录</el-button>
                  <el-button v-if="canSupplementProductCost && row.entryType === 'sale'" type="primary" @click="productCostTool.open(row)">{{ row.items.some(item => item.canSupplementCost) ? '补录采购成本' : '查看成本补录记录' }}</el-button>
                  <p v-if="row.status === 'cost_pending'" style="color: #b45309">{{ row.pendingCostReason }}</p>
                  <p v-else-if="row.status === 'policy_pending'">待核销返利：¥{{ formatMoney(row.policyPendingAmount) }}，暂不计入毛利。</p>
                  <p v-else>本单已确认产品端毛利：{{ row.status === 'policy_pending' ? '待核销' : row.status === 'cost_pending' ? '待补成本' : '¥' + formatMoney(row.grossProfitAmount) }}</p>
                  <el-table v-if="row.items?.length" :data="row.items" border>
                    <el-table-column prop="product_name" label="商品" min-width="160" />
                    <el-table-column prop="pn_code" label="PN" min-width="130" />
                    <el-table-column prop="sn_code" label="SN" min-width="140" />
                    <el-table-column prop="quantity" label="数量" width="70" />
                    <el-table-column label="结算单价" width="110"><template #default="{ row: item }">¥{{ formatMoney(item.product_unit_price) }}</template></el-table-column>
                    <el-table-column label="采购单价" width="110"><template #default="{ row: item }">¥{{ formatMoney(item.purchase_unit_cost) }}</template></el-table-column>
                    <el-table-column prop="priceSourceLabel" label="定价来源" min-width="150" />
                    <el-table-column prop="costSourceLabel" label="成本来源" min-width="170" />
                    <el-table-column prop="calculation" label="毛利计算（元）" min-width="230" />
                    <el-table-column prop="pendingReason" label="待补原因 / 核对方向" min-width="280" />
                  </el-table>
                  <p v-else-if="['sale', 'return'].includes(row.entryType)">历史结算未保存商品明细，需核查原销售单及结算记录。</p>
                </div>
              </template>
            </el-table-column>
            <el-table-column label="单据类型" width="120">
              <template #default="{ row }">
                <el-tag :type="row.entryType === 'return' ? 'warning' : 'primary'" size="small">
                  {{ productEntryText(row.entryType) }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column prop="entryNo" label="产品端单号" width="190" />
            <el-table-column prop="sourceOrderNo" label="来源销售订单" width="180" />
            <el-table-column prop="businessDate" label="业务日期" width="170">
              <template #default="{ row }">{{ formatDateTime(row.businessDate) }}</template>
            </el-table-column>
            <el-table-column prop="storeName" label="门店" min-width="130" />
            <el-table-column label="产品定价金额" width="135" align="right">
              <template #default="{ row }">¥{{ formatMoney(row.productPricingAmount) }}</template>
            </el-table-column>
            <el-table-column label="实际采购成本" width="135" align="right">
              <template #default="{ row }">¥{{ formatMoney(row.purchaseCostAmount) }}</template>
            </el-table-column>
            <el-table-column label="产品端毛利" width="130" align="right">
              <template #default="{ row }">
                <span :class="Number(row.grossProfitAmount) < 0 ? 'negative-amount' : 'positive-amount'">
                  {{ row.status === 'policy_pending' ? '待核销' : row.status === 'cost_pending' ? '待补成本' : '¥' + formatMoney(row.grossProfitAmount) }}
                </span>
              </template>
            </el-table-column>
            <el-table-column label="待补商品定价额" width="145" align="right">
              <template #default="{ row }">¥{{ formatMoney(row.costPendingAmount) }}</template>
            </el-table-column>
            <el-table-column label="待核销返利" width="130" align="right"><template #default="{ row }">{{ row.policyPendingAmount ? '¥' + formatMoney(row.policyPendingAmount) : '—' }}</template></el-table-column>
            <el-table-column prop="pendingCostReason" label="待补原因" min-width="240" show-overflow-tooltip />
            <el-table-column label="状态" width="110">
              <template #default="{ row }">
                <el-tag :type="row.status === 'cost_pending' ? 'warning' : 'success'" size="small">
                  {{ row.status === 'cost_pending' ? '待补成本' : row.status === 'policy_pending' ? '待核销' : '已入账' }}
                </el-tag>
              </template>
            </el-table-column>
          </el-table>

          <div class="daily-summary">
            <span>共计 <strong>{{ productSettlementTotal }}</strong> 笔</span>
            <span style="margin-left: 24px;">产品定价：<strong class="total-amount">¥{{ formatMoney(productSettlementSummary.productPricingAmount) }}</strong></span>
            <span style="margin-left: 24px;">采购成本：<strong>¥{{ formatMoney(productSettlementSummary.purchaseCostAmount) }}</strong></span>
            <span style="margin-left: 24px;">提货差毛利：<strong>¥{{ formatMoney(productSettlementSummary.grossProfitAmount) }}</strong></span>
            <span style="margin-left:24px">外调费净额：<strong>¥{{ formatMoney(productSettlementSummary.externalFeeAmount) }}</strong></span>
            <span style="margin-left: 24px;">已实现政策收益：<strong>¥{{ formatMoney(productSettlementSummary.realizedPolicyIncomeAmount) }}</strong></span>
            <span style="margin-left: 24px;">产品端毛利合计：<strong class="total-amount">¥{{ formatMoney(productSettlementSummary.realizedGrossProfitAmount) }}</strong></span>
            <span style="margin-left: 24px;">待核销返利：<strong>¥{{ formatMoney(productSettlementSummary.estimatedPolicyIncomeAmount) }}</strong></span>
          </div>

          <p>产品端费用（所选门店及期间）：¥{{ formatMoney(productSettlementSummary.productExpenseAmount) }}；扣费用后：{{ productSettlementSummary.productOperatingProfit === null ? '请清除商品、单号、类型和状态筛选后查看' : `¥${formatMoney(productSettlementSummary.productOperatingProfit)}` }}。{{ productSettlementSummary.expenseScopeNote }}</p>
          <RebatePolicyDetail ref="rebatePolicyDetail" />
          <ProductCostSupplement ref="productCostTool" @saved="loadProductSettlementData" />
          <el-pagination
            v-model:current-page="productSettlementQuery.page"
            v-model:page-size="productSettlementQuery.pageSize"
            :total="productSettlementTotal"
            layout="total, sizes, prev, pager, next"
            @size-change="loadProductSettlementData"
            @current-change="loadProductSettlementData"
          />
        </el-tab-pane>

        <el-tab-pane label="国补应收单" name="nationalSubsidyReceivable">
          <div class="filter-bar">
            <el-date-picker
              v-model="subsidyQuery.dateRange"
              type="daterange"
              range-separator="至"
              start-placeholder="开始日期"
              end-placeholder="结束日期"
              value-format="YYYY-MM-DD"
            />
            <el-select v-model="subsidyQuery.storeId" placeholder="选择门店" clearable style="width: 150px" @change="loadSubsidyReceivables">
              <el-option label="全部门店" value="" />
              <el-option v-for="store in stores" :key="store.store_id" :label="store.name" :value="store.store_id" />
            </el-select>
            <el-select v-model="subsidyQuery.settled" placeholder="到账状态" clearable style="width: 120px" @change="loadSubsidyReceivables">
              <el-option label="全部" value="" />
              <el-option label="待回款" value="0" />
              <el-option label="已发生到账" value="1" />
            </el-select>
            <el-input
              v-model="subsidyQuery.unionpayOrderNo"
              placeholder="云闪付订单号"
              clearable
              style="width: 210px"
              @keyup.enter="loadSubsidyReceivables"
            />
            <el-button type="primary" @click="loadSubsidyReceivables">搜索</el-button>
            <el-button type="success" :loading="exportingList === 'subsidy'" @click="handleExportSubsidy">导出</el-button>
            <el-button type="primary" plain @click="openManualSubsidyDialog">手工登记国补数据</el-button>
            <el-button type="warning" plain @click="openSnBatchSettleDialog">按SN批量下账</el-button>
            <el-button
              type="success"
              :disabled="selectedSubsidyIds.length === 0"
              @click="openSubsidyReceiptDialog(selectedSubsidyRows)"
            >
              登记到账 ({{ selectedSubsidyIds.length }})
            </el-button>
          </div>

          <el-table
            :data="subsidyReceivables"
            stripe
            border
            v-loading="subsidyLoading"
            @selection-change="onSubsidySelectionChange"
          >
            <el-table-column type="selection" width="40" :selectable="(row) => Number(row.remaining_amount || 0) > 0" />
            <el-table-column prop="statement_date" label="应收日期" width="110" sortable />
            <el-table-column label="订单号" width="180">
              <template #default="{ row }">
                <el-button v-if="row.source_type !== 'manual' && (row.order_id || row.order_no)" link type="primary" @click="openSubsidyOrderDetail(row)">{{ row.order_no || row.order_id }}</el-button>
                <span v-else-if="row.order_no">{{ row.order_no }}</span>
                <span v-else>-</span>
              </template>
            </el-table-column>
            <el-table-column prop="unionpay_order_no" label="云闪付订单号" min-width="190" show-overflow-tooltip />
            <el-table-column prop="sn_code" label="SN" min-width="160" show-overflow-tooltip />
            <el-table-column prop="customer_name" label="国补客户" width="110" />
            <el-table-column label="国补类型" min-width="180">
              <template #default="{ row }">{{ subsidyPaymentType(row.payment_method) }}</template>
            </el-table-column>
            <el-table-column label="应收金额" width="120">
              <template #default="{ row }">¥{{ Number(row.amount || 0).toFixed(2) }}</template>
            </el-table-column>
            <el-table-column label="累计核销" width="110">
              <template #default="{ row }">¥{{ Number(row.settled || 0).toFixed(2) }}</template>
            </el-table-column>
            <el-table-column label="剩余应收" width="110">
              <template #default="{ row }">¥{{ Number(row.remaining_amount || 0).toFixed(2) }}</template>
            </el-table-column>
            <el-table-column label="应收账户" min-width="150">
              <template #default="{ row }">{{ row.settlementAccount?.account_name || '-' }}</template>
            </el-table-column>
            <el-table-column prop="store_name" label="门店" width="130" />
            <el-table-column label="数据来源" width="90">
              <template #default="{ row }">{{ row.source_type === 'manual' ? '手工登记' : '销售订单' }}</template>
            </el-table-column>
            <el-table-column label="状态" width="100">
              <template #default="{ row }">
                <el-tag :type="Number(row.remaining_amount || 0) <= 0 ? 'success' : (Number(row.settled || 0) > 0 ? 'warning' : 'info')" size="small">
                  {{ row.receipt_status === 'ADJUSTED' ? '差额结清' : (Number(row.remaining_amount || 0) <= 0 ? '已到账' : (Number(row.settled || 0) > 0 ? '部分到账' : '待回款')) }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column label="结清时间" width="160">
              <template #default="{ row }">{{ row.settled_at ? formatDateTime(row.settled_at) : '-' }}</template>
            </el-table-column>
            <el-table-column label="操作" width="190" fixed="right">
              <template #default="{ row }">
                <el-button
                  v-if="Number(row.remaining_amount || 0) > 0"
                  size="small"
                  type="success"
                  link
                  @click="openSubsidyReceiptDialog([row])"
                >登记到账</el-button>
                <el-button v-if="Number(row.remaining_amount || 0) > 0" size="small" type="warning" link @click="openSubsidyAdjustmentDialog(row)">差额申请</el-button>
              </template>
            </el-table-column>
          </el-table>

          <div class="daily-summary">
            <span>共计 <strong>{{ subsidyTotal }}</strong> 条记录</span>
            <span style="margin-left: 24px;">应收总额：<strong class="total-amount">¥{{ subsidyTotalAmount.toFixed(2) }}</strong></span>
          </div>
          <el-pagination
            v-model:current-page="subsidyQuery.page"
            v-model:page-size="subsidyQuery.pageSize"
            :total="subsidyTotal"
            layout="total, sizes, prev, pager, next"
            @size-change="loadSubsidyReceivables"
            @current-change="loadSubsidyReceivables"
          />

          <el-divider content-position="left">银行到账单与未分配款</el-divider>
          <el-table :data="subsidyReceipts" stripe border size="small">
            <el-table-column prop="receipt_no" label="到账单号" width="190" />
            <el-table-column prop="receipt_date" label="到账日期" width="110" />
            <el-table-column prop="account_name_snapshot" label="实际到账账户" min-width="180" />
            <el-table-column prop="bank_reference" label="银行流水号" min-width="150" />
            <el-table-column label="到账金额" width="110"><template #default="{row}">¥{{ formatMoney(row.amount) }}</template></el-table-column>
            <el-table-column label="未分配" width="110"><template #default="{row}">¥{{ formatMoney(row.unallocated_amount) }}</template></el-table-column>
            <el-table-column label="操作" width="220"><template #default="{row}">
              <el-button v-if="row.status!=='REVERSED' && Number(row.unallocated_amount)>0" link type="primary" @click="openExistingReceiptAllocation(row)">继续核销</el-button>
              <el-button v-if="row.status!=='REVERSED' && Number(row.unallocated_amount)>0" link type="danger" @click="refundSubsidyReceipt(row)">退款</el-button>
              <el-button v-if="row.status!=='REVERSED' && Number(row.refunded_amount||0)===0" link type="danger" @click="reverseSubsidyReceipt(row)">冲销</el-button>
            </template></el-table-column>
          </el-table>

          <el-divider content-position="left">国补差额审批</el-divider>
          <el-table :data="subsidyAdjustments" stripe border size="small">
            <el-table-column prop="detail_id" label="应收明细ID" min-width="190" />
            <el-table-column label="类型" width="100"><template #default="{row}">{{ row.adjustment_type === 'FEE' ? '手续费' : '差额核销' }}</template></el-table-column>
            <el-table-column label="金额" width="110"><template #default="{row}">¥{{ formatMoney(row.amount) }}</template></el-table-column>
            <el-table-column prop="finance_category" label="财务处理科目" width="140" />
            <el-table-column prop="reason" label="原因" min-width="180" />
            <el-table-column prop="applicant_name" label="申请人" width="100" />
            <el-table-column label="状态" width="100"><template #default="{row}">{{ row.status === 'PENDING' ? '待审批' : row.status === 'APPROVED' ? '已通过' : '已拒绝' }}</template></el-table-column>
            <el-table-column label="操作" width="130"><template #default="{row}">
              <template v-if="row.status === 'PENDING'">
                <el-button link type="success" @click="reviewSubsidyAdjustment(row,'approve')">通过</el-button>
                <el-button link type="danger" @click="reviewSubsidyAdjustment(row,'reject')">拒绝</el-button>
              </template>
              <el-button v-else-if="row.status === 'APPROVED'" link type="danger" @click="reverseSubsidyAdjustment(row)">冲销</el-button>
            </template></el-table-column>
          </el-table>
        </el-tab-pane>

        <el-tab-pane label="待下账返利池" name="rebate-settlement" lazy>
          <RebateSettlement @changed="handleRebateSettlementChanged" />
        </el-tab-pane>

        <el-tab-pane label="费用/报销管理" name="expense">
          <div class="filter-bar">
            <el-button :type="expenseView === 'reimbursement-query' ? 'primary' : 'default'" @click="setExpenseView('reimbursement-query')">我的报销</el-button>
            <el-button :type="!expenseView ? 'primary' : 'default'" @click="setExpenseView('')">费用管理</el-button>
          </div>
          <div class="filter-bar">
            <el-select v-model="expenseQuery.distributorId" clearable filterable placeholder="经销商" style="width:180px"><el-option v-for="item in distributorOptions" :key="item.distributor_id" :label="item.name" :value="item.distributor_id" /></el-select>
            <el-input v-if="!expenseView" v-model="expenseQuery.creator" clearable placeholder="制单人" style="width:140px" />
            <el-input v-model="expenseQuery.keyword" clearable maxlength="100"
              placeholder="搜索单号、制单人、金额、收款账号、备注" style="width:300px"
              @keyup.enter="searchExpenseFilters" @clear="searchExpenseFilters" />
            <el-select v-model="expenseQuery.status" clearable placeholder="全部状态"
              style="width:140px" @change="searchExpenseFilters">
              <el-option v-for="option in expenseStatusOptions" :key="option.value" :label="option.label" :value="option.value" />
            </el-select>
            <el-select v-model="expenseQuery.storeId" clearable filterable placeholder="门店" style="width:160px"><el-option v-for="item in stores" :key="item.store_id" :label="item.name" :value="item.store_id" /></el-select>
            <el-date-picker v-model="expenseFilterDates" type="daterange" value-format="YYYY-MM-DD" start-placeholder="制单开始日期" end-placeholder="制单结束日期" />
            <el-select v-model="expenseQuery.expenseType" clearable filterable placeholder="费用类别" style="width:160px"><el-option v-for="item in expenseTypeOptions" :key="item.type_id" :label="item.name" :value="item.name" /></el-select>
            <el-button type="primary" @click="searchExpenseFilters">筛选</el-button>
            <el-button @click="resetExpenseFilters">重置</el-button>
            <el-button type="primary" @click="handleAddExpense">{{ expenseView ? '新增报销' : '新增费用' }}</el-button>
            <el-button type="success" :loading="exportingList === 'expense'" @click="handleExportExpense">导出</el-button>
          </div>
          <FinanceBatchBar v-if="expenseView !== 'reimbursement-query'" kind="expense" :rows="expenseSelected" :query="{ ...expenseQuery, ...expenseViewParams() }" @submitted="loadExpenseData" />
          <el-table :data="expenseData" stripe border @selection-change="rows => expenseSelected = rows">
            <el-table-column v-if="expenseView !== 'reimbursement-query'" type="selection" :selectable="row => row.can_submit === true" width="45" />
            <el-table-column prop="distributor_name" label="经销商" min-width="160" />
            <el-table-column prop="expense_no" :label="expenseView ? '报销单号' : '费用单号'" width="160">
              <template #default="{ row }">
                <el-button link type="primary" @click="openPayableExpenseDetail({ source_type: expenseView ? 'reimbursement' : 'expense', source_id: row.expense_id })">{{ row.expense_no }}</el-button>
              </template>
            </el-table-column>
            <el-table-column prop="create_time" label="时间" width="160"><template #default="{ row }">{{ formatDateTime(row.create_time) }}</template></el-table-column>
            <el-table-column prop="expense_type" label="费用类型" width="100" />
            <el-table-column prop="amount" label="金额" width="120">
              <template #default="{ row }">¥{{ row.amount }}</template>
            </el-table-column>
            <el-table-column prop="expense_date" label="发生日期" width="110" />
            <el-table-column prop="accounting_month" label="经营归属月" width="110" />
            <el-table-column prop="store_name" label="门店" width="120" />
            <el-table-column label="支付／毛利抵扣" min-width="220"><template #default="{row}"><template v-if="row.profit_deduction">抵扣毛利 · {{row.profit_deduction.performanceMonth}}<div>{{row.profit_deduction.allocationText}}</div><el-tag size="small">{{row.status==='approved'?'已生效':row.status==='cancelled'?'已撤销':row.status==='rejected'?'已拒绝':'待审批生效'}}</el-tag></template><span v-else>{{row.payment_method}}</span></template></el-table-column>
            <el-table-column label="费用归属" width="180">
              <template #default="{ row }">
                {{ expenseAttributionText(row) }}
              </template>
            </el-table-column>
            <el-table-column label="绩效已分摊" width="110">
              <template #default="{ row }">¥{{ formatMoney(row.performance_allocation_amount) }}</template>
            </el-table-column>
            <el-table-column prop="create_user" label="制单人" width="80" />
          <el-table-column label="状态" width="100">
            <template #default="{ row }">
                <el-tag :type="getExpenseStatusType(row.status)" size="small">
                  {{row.payment_method==='PROFIT_DEDUCTION' && row.status==='approved'?'已抵扣毛利':getExpenseStatusText(row.status)}}
                </el-tag>
            </template>
          </el-table-column>
            <el-table-column prop="remark" label="备注" min-width="120" />
            <el-table-column v-if="expenseView === 'reimbursement-query'" label="结算及付款进度" min-width="260">
              <template #default="{ row }">
                <template v-if="row.reimbursement_progress">
                  待结算 ¥{{ formatMoney(row.reimbursement_progress.remainingAmount) }} ·
                  待付 ¥{{ formatMoney(row.reimbursement_progress.unpaidSettledAmount) }} ·
                  已付 ¥{{ formatMoney(row.reimbursement_progress.paidAmount) }}
                </template>
                <span v-else>—</span>
              </template>
            </el-table-column>
            <el-table-column v-if="expenseView === 'reimbursement-query'" label="操作" width="140">
              <template #default="{ row }">
                <el-button v-if="row.can_edit_reimbursement && (row.status !== 'rejected' || row.can_manage_rejected)" link type="primary" @click="handleEditExpense(row)">编辑</el-button>
                <el-button v-if="row.can_edit_reimbursement && (row.status === 'draft' || row.can_manage_rejected)" link type="success" @click="handleSubmitExpenseDraft(row)">提交</el-button>
              </template>
            </el-table-column>
            <el-table-column v-else label="操作" width="380">
              <template #default="{ row }">
                <el-button v-if="row.status === 'draft'" link type="primary" @click="handleEditExpense(row)">编辑</el-button>
                <el-button v-if="row.can_edit_withdrawn || row.can_manage_rejected" link type="primary" @click="handleEditExpense(row)">编辑</el-button>
                <el-button v-if="row.status === 'draft' || row.can_manage_rejected" link type="success" @click="handleSubmitExpenseDraft(row)">提交</el-button>
                <el-button v-if="row.can_manage_rejected" link type="danger" @click="handleVoidRejectedExpense(row)">作废</el-button>
                <el-button v-if="row.status === 'draft'" link type="danger" @click="handleDeleteExpenseDraft(row)">删除</el-button>
                <el-button v-if="row.can_cancel_profit_deduction" link type="danger" @click="handleCancelProfitDeduction(row)">撤销毛利抵扣</el-button>
                <el-button v-if="row.can_withdraw" link type="warning" @click="handleWithdrawExpense(row)">撤回</el-button>
                <el-button v-if="row.status === 'pending'" link type="primary" @click="handleSubmitExpense(row)">
                  报销
                </el-button>
                <el-button v-if="row.status === 'pending_approval' && row.source_type === 'expense'" link type="warning" @click="handleEditExpenseAttribution(row)">
                  调整归属
                </el-button>
                <el-button v-if="canManageExpenseAccounting(row) && row.payment_method !== 'PROFIT_DEDUCTION' && !['PERSONAL', 'REBATE'].includes(row.attribution_type)" link type="warning" @click="openExpenseAllocation(row)">绩效分摊</el-button>
              <el-button v-if="row.status === 'processing' && !row.payable_id" link type="success" @click="handlePayExpense(row)">确认付款</el-button>
                <span v-else-if="row.status === 'processing'" style="color: #e6a23c; font-size: 12px;">
                  {{ row.payable_id ? '待付款（付款管理）' : '支付中 · ' + (row.submit_user || '-') }}
                </span>
                <span v-else-if="['paid', 'approved'].includes(row.status)" style="color: #67c23a; font-size: 12px;">已完成</span>
              </template>
            </el-table-column>
          </el-table>

          <el-pagination
            v-model:current-page="expenseQuery.page"
            v-model:page-size="expenseQuery.pageSize"
            :total="expenseTotal"
            layout="total, sizes, prev, pager, next"
            @size-change="loadExpenseData"
            @current-change="loadExpenseData"
          />



        </el-tab-pane>

        <el-tab-pane label="应付管理" name="payable">
          <div class="filter-bar">
            <span style="font-weight: bold; line-height: 32px;">待结算清单</span>
            <el-button type="primary" @click="openSettlementDialog" :disabled="selectedPayableRows.length === 0">生成结算单</el-button>
            <el-button type="success" :loading="exportingList === 'payable'" @click="handleExportPayable">导出</el-button>
            <el-button @click="router.push('/finance/settlement')">应付结算单管理</el-button>
          </div>


          <div class="filter-bar">
            <el-date-picker
              v-model="payableDateRange"
              type="daterange"
              range-separator="至"
              start-placeholder="开始日期"
              end-placeholder="结束日期"
              value-format="YYYY-MM-DD"
              style="width: 260px"
              @change="onPayableFilterChange"
            />
            <el-select v-model="payableSupplierFilter" placeholder="供应商筛选" clearable filterable style="width: 180px" @change="onPayableFilterChange">
              <el-option v-for="s in suppliers" :key="s.supplier_id" :label="s.name" :value="s.supplier_id" />
            </el-select>
            <el-select v-model="payableDistributorFilter" placeholder="经销商筛选" clearable filterable style="width: 160px" @change="onPayableFilterChange">
              <el-option v-for="item in distributorOptions" :key="item.distributor_id" :label="item.name" :value="item.distributor_id" />
            </el-select>
            <el-select v-model="payableSourceFilter" placeholder="来源类型筛选" clearable style="width: 160px" @change="onPayableFilterChange">
              <el-option label="采购" value="purchase" />
              <el-option label="采购调整" value="purchase_adjustment" />
              <el-option label="采购退库" value="purchase_return" />

            </el-select>
            <el-select v-model="payableStatusFilter" placeholder="状态筛选" clearable style="width: 170px" @change="onPayableFilterChange">
              <el-option label="待结算" value="unpaid" />
              <el-option label="部分结算" value="partial_settled" />
              <el-option label="供应商待抵扣" value="credit" />
            </el-select>
            <el-input
              v-model="payableSourceNoFilter"
              placeholder="单号筛选"
              clearable
              style="width: 190px"
              @keyup.enter="onPayableFilterChange"
            />
            <el-button type="primary" @click="onPayableFilterChange">查询</el-button>
          </div>

          <div class="payable-summary">
            <span>筛选结果：<strong>{{ payableFilterSummary.totalCount }}</strong> 条，待结算金额：<strong>¥{{ formatMoney(payableFilterSummary.totalAmount) }}</strong></span>
            <span>已勾选：<strong>{{ selectedPayableRows.length }}</strong> 条，待结算金额：<strong class="total-amount">¥{{ formatMoney(selectedPayableTotalAmount) }}</strong></span>
          </div>

          <el-table
            ref="payableTableRef"
            :data="payableData"
            row-key="payable_id"
            stripe
            border
            @selection-change="onPayableSelectionChange"
          >
            <el-table-column type="selection" width="50" reserve-selection :selectable="isPayableSettlementSelectable" />
            <el-table-column label="来源单号" width="190">
              <template #default="{ row }">
                <el-button v-if="['expense', 'reimbursement'].includes(row.source_type) && row.source_id" link type="primary" @click="openPayableExpenseDetail(row)">
                  {{ row.source_no || row.request_no || '-' }}
                </el-button>
                <el-button v-else-if="row.source_type === 'purchase' || row.request_id" link type="primary" @click="openPurchaseRequestDetail(row)">
                  {{ row.source_no || row.request_no || '-' }}
                </el-button>
                <span v-else>{{ row.source_no || row.request_no || '-' }}</span>
              </template>
            </el-table-column>
            <el-table-column label="来源类型" width="100">
              <template #default="{ row }">
                <el-tag :type="getPayableSourceTagType(row)" size="small">
                  {{ getPayableSourceText(row) }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column prop="distributor_name" label="经销商" width="130">
              <template #default="{ row }">{{ row.distributor_name || row.distributor_id || '-' }}</template>
            </el-table-column>
            <el-table-column prop="invoice_type" label="票据类型" width="150">
              <template #default="{ row }">
                <el-tag type="info" size="small">
                  {{ row.invoice_type || '待补充' }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column label="税务属性" width="100">
              <template #default="{ row }">
                {{ row.tax_status === 'TAX_INCLUDED' ? '含税' : row.tax_status === 'UNTAXED' ? '未税' : row.tax_status === 'MIXED' ? '混合税务' : '待补充' }}
              </template>
            </el-table-column>
            <el-table-column label="税率" width="80">
              <template #default="{ row }">{{ row.invoice_tax_rate === null || row.invoice_tax_rate === undefined ? '-' : `${row.invoice_tax_rate}%` }}</template>
            </el-table-column>
            <el-table-column label="收款方" width="150">
              <template #default="{ row }">{{ getPayablePayeeName(row) }}</template>
            </el-table-column>
            <el-table-column label="采购原价" width="120">
              <template #default="{ row }">
                <span v-if="['purchase', 'purchase_adjustment', 'purchase_return'].includes(row.source_type)">¥{{ formatMoney(row.purchase_original_amount) }}</span>
                <span v-else>-</span>
              </template>
            </el-table-column>
            <el-table-column label="返利抵扣" width="120">
              <template #default="{ row }">
                <span v-if="['purchase', 'purchase_adjustment', 'purchase_return'].includes(row.source_type) && Number(row.purchase_rebate_deduction || 0) > 0">
                  ¥{{ formatMoney(row.purchase_rebate_deduction) }}
                </span>
                <span v-else>-</span>
              </template>
            </el-table-column>
            <el-table-column prop="total_amount" label="应付金额" width="120">
              <template #default="{ row }">¥{{ formatMoney(row.current_total_amount ?? row.total_amount) }}</template>
            </el-table-column>
            <el-table-column prop="paid_amount" label="已付金额" width="120">
              <template #default="{ row }">¥{{ row.paid_amount }}</template>
            </el-table-column>
            <el-table-column prop="remaining_amount" label="剩余待结算" width="120">
              <template #default="{ row }">¥{{ formatMoney(row.remaining_amount) }}</template>
            </el-table-column>
            <el-table-column prop="status" label="状态" width="100">
              <template #default="{ row }">
                <el-tag :type="getPayableStatusTagType(row.status)">
                  {{ getPayableStatusText(row.status) }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column prop="purchase_initiator" label="采购发起人" width="130">
              <template #default="{ row }">{{ ['purchase', 'purchase_adjustment', 'purchase_return'].includes(row.source_type) ? (row.purchase_initiator || '-') : '-' }}</template>
            </el-table-column>
            <el-table-column prop="create_time" label="创建时间" width="160"><template #default="{ row }">{{ formatDateTime(row.create_time) }}</template></el-table-column>
            <el-table-column label="操作" width="140">
              <template #default="{ row }">
                <el-button v-if="row.source_type === 'expense' || row.source_type === 'reimbursement'" link type="primary" @click="handleCreateExpenseSettlement(row)">
                  生成结算单
                </el-button>
                <el-button v-else-if="Math.abs(Number(row.remaining_amount || 0)) > 0.005" link type="primary" @click="openSingleSettlementDialog(row)">
                  {{ Number(row.remaining_amount || 0) < 0 ? '抵扣' : '结算' }}
                </el-button>
              </template>
            </el-table-column>
          </el-table>

          <el-pagination
            v-model:current-page="payableQuery.page"
            v-model:page-size="payableQuery.pageSize"
            :total="payableTotal"
            layout="total, sizes, prev, pager, next"
            @size-change="loadPayableData"
            @current-change="loadPayableData"
          />

        </el-tab-pane>

        <el-tab-pane label="付款管理" name="payment" lazy>
          <PaymentManagement :key="route.query.source || 'all'" embedded :initial-source="route.query.source === 'reimbursement' ? 'reimbursement' : ''" />
        </el-tab-pane>

        <el-tab-pane label="已上账返利" name="rebate">
          <RebatePostingOrders :key="rebatePostingKey" @changed="handleRebatePostingChanged" />

          <div class="filter-bar">
            <strong style="line-height: 32px;">返利余额流水</strong>
            <el-select v-model="rebateSupplierFilter" placeholder="供应商筛选" clearable style="width: 150px" @change="loadRebateList">
              <el-option v-for="s in suppliers" :key="s.supplier_id" :label="s.name" :value="s.supplier_id" />
            </el-select>
            <el-select v-model="rebateTypeFilter" placeholder="类型筛选" clearable style="width: 120px" @change="loadRebateList">
              <el-option label="全部" value="" />
              <el-option label="上账" value="credit" />
              <el-option label="抵扣" value="debit" />
            </el-select>
            <el-button type="success" :loading="exportingList === 'rebate'" @click="handleExportRebate">导出流水</el-button>
          </div>

          <div class="rebate-summary">
            <div class="rebate-summary-header">
              <span>返利余额汇总</span>
              <strong>总余额：¥{{ Number(rebateSummaryTotal).toFixed(2) }}</strong>
            </div>
            <el-table :data="rebateSummary" stripe border size="small" empty-text="暂无返利余额">
              <el-table-column prop="supplier_name" label="供应商" min-width="160" />
              <el-table-column label="当前返利余额" width="140">
                <template #default="{ row }">¥{{ Number(row.balance || 0).toFixed(2) }}</template>
              </el-table-column>
              <el-table-column label="最后变动时间" width="170">
                <template #default="{ row }">{{ row.last_time ? formatDate(row.last_time) : '-' }}</template>
              </el-table-column>
            </el-table>
          </div>

          <el-table :data="rebateData" stripe border>
            <el-table-column prop="supplier_name" label="供应商" width="130" />
            <el-table-column prop="type" label="类型" width="80">
              <template #default="{ row }">
                <el-tag :type="row.type === 'credit' ? 'success' : 'danger'">
                  {{ row.type === 'credit' ? '上账' : '抵扣' }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column prop="amount" label="金额" width="120">
              <template #default="{ row }">
                <span :style="{ color: row.type === 'credit' ? '#67c23a' : '#f56c6c' }">
                  {{ row.type === 'credit' ? '+' : '-' }}¥{{ row.amount }}
                </span>
              </template>
            </el-table-column>
            <el-table-column prop="balance" label="余额" width="120">
              <template #default="{ row }">¥{{ row.balance }}</template>
            </el-table-column>
            <el-table-column prop="related_no" label="关联单号" width="160" />
            <el-table-column prop="remark" label="备注" min-width="140" />
            <el-table-column prop="create_user" label="操作人" width="100" />
            <el-table-column prop="create_time" label="时间" width="160"><template #default="{ row }">{{ formatDateTime(row.create_time) }}</template></el-table-column>
          </el-table>

          <el-pagination
            v-model:current-page="rebateQuery.page"
            v-model:page-size="rebateQuery.pageSize"
            :total="rebateTotal"
            layout="total, sizes, prev, pager, next"
            @size-change="loadRebateList"
            @current-change="loadRebateList"
          />

          <div class="settlement-section">
            <div class="filter-bar">
              <span style="font-weight: bold; line-height: 32px;">返利对账（含PO奖励）</span>
              <el-input v-model="rebateEstimateOrderFilter" placeholder="销售单号" clearable style="width: 160px" @keyup.enter="loadRebateEstimates" />
              <el-select v-model="rebateEstimateSupplierFilter" placeholder="供应商" clearable filterable style="width: 180px" @change="loadRebateEstimates">
                <el-option v-for="s in suppliers" :key="s.supplier_id" :label="s.name" :value="s.supplier_id" />
              </el-select>
              <el-select v-model="rebateEstimateStatusFilter" placeholder="状态" clearable style="width: 130px" @change="loadRebateEstimates">
                <el-option label="待确认" value="estimated" />
                <el-option label="已到账" value="received" />
              </el-select>
              <el-button @click="loadRebateEstimates">搜索</el-button>
            </div>
            <el-table :data="rebateEstimateData" stripe border empty-text="暂无返利对账记录">
              <el-table-column prop="sales_order_no" label="销售单号" width="170" />
              <el-table-column prop="supplier_name" label="供应商" min-width="140" />
              <el-table-column prop="product_name" label="商品" min-width="180" />
              <el-table-column prop="sn" label="SN" min-width="150" />
              <el-table-column prop="policy_name" label="政策/权益" min-width="140" />
              <el-table-column prop="quantity" label="数量" width="80" />
              <el-table-column prop="unit_price_delta" label="单价差/单台返" width="115">
                <template #default="{ row }">¥{{ Number(row.unit_price_delta || 0).toFixed(2) }}</template>
              </el-table-column>
              <el-table-column prop="source_policy_batch_no" label="政策批次" width="150" />
              <el-table-column label="类型" width="110">
                <template #default="{ row }">{{ ({ PO_REWARD: 'PO奖励', po_rebate: 'PO后返', p0_difference: 'PO价保' })[row.policy_type] || row.policy_type }}</template>
              </el-table-column>
              <el-table-column label="预估金额" width="120">
                <template #default="{ row }">¥{{ Number(row.rebate_estimate_amount || 0).toFixed(2) }}</template>
              </el-table-column>
              <el-table-column label="状态" width="100">
                <template #default="{ row }"><el-tag :type="row.status === 'received' ? 'success' : 'warning'">{{ row.status === 'received' ? '已到账' : '待确认' }}</el-tag></template>
              </el-table-column>
              <el-table-column prop="created_at" label="生成时间" width="170" />
            </el-table>
          </div>

          <div class="settlement-section">
            <div class="filter-bar">
              <span style="font-weight: bold; line-height: 32px;">厂家政策</span>
              <el-button type="primary" @click="openManufacturerPolicyDialog()">新增政策</el-button>
              <el-select v-model="manufacturerPolicySupplierFilter" placeholder="供应商/厂家" clearable filterable style="width: 180px" @change="loadManufacturerPolicies">
                <el-option v-for="s in suppliers" :key="s.supplier_id" :label="s.name" :value="s.supplier_id" />
              </el-select>
              <el-input v-model="manufacturerPolicyPnFilter" placeholder="PN" clearable style="width: 140px" @keyup.enter="loadManufacturerPolicies" />
              <el-button @click="loadManufacturerPolicies">搜索</el-button>
            </div>
            <el-table :data="manufacturerPolicyData" stripe border>
              <el-table-column prop="supplier_name" label="供应商/厂家" width="140" />
              <el-table-column prop="policy_name" label="政策名称" width="160" />
              <el-table-column prop="policy_type" label="类型" width="110" />
              <el-table-column prop="pn" label="PN" width="130" />
              <el-table-column prop="rebate_amount" label="返利金额" width="110">
                <template #default="{ row }">¥{{ row.rebate_amount || 0 }}</template>
              </el-table-column>
              <el-table-column label="影响成本" width="90">
                <template #default="{ row }">
                  <el-tag :type="row.affect_sales_settlement_cost ? 'success' : 'info'">
                    {{ row.affect_sales_settlement_cost ? '是' : '否' }}
                  </el-tag>
                </template>
              </el-table-column>
              <el-table-column prop="cost_adjustment_type" label="调整方式" width="120" />
              <el-table-column prop="cost_adjustment_value" label="调整值" width="100" />
              <el-table-column label="操作" width="90">
                <template #default="{ row }">
                  <el-button link type="primary" @click="openManufacturerPolicyDialog(row)">编辑</el-button>
                </template>
              </el-table-column>
            </el-table>
          </div>

          <div class="settlement-section">
            <div class="filter-bar">
              <span style="font-weight: bold; line-height: 32px;">厂家价格管理</span>
              <el-upload
                :auto-upload="false"
                :show-file-list="false"
                accept=".xlsx,.xls"
                :on-change="handleManufacturerPriceImport"
              >
                <el-button type="success">导入价格表</el-button>
              </el-upload>
              <el-upload
                :auto-upload="false"
                :show-file-list="false"
                accept=".xlsx,.xls"
                :on-change="handleNbPolicyImport"
              >
                <el-button type="primary">上传NB政策</el-button>
              </el-upload>
              <el-select v-model="manufacturerPriceSupplierFilter" placeholder="供应商/厂家" clearable filterable style="width: 180px" @change="loadManufacturerPrices">
                <el-option v-for="s in suppliers" :key="s.supplier_id" :label="s.name" :value="s.supplier_id" />
              </el-select>
              <el-input v-model="manufacturerPricePnFilter" placeholder="PN" clearable style="width: 140px" @keyup.enter="loadManufacturerPrices" />
              <el-button @click="loadManufacturerPrices">搜索</el-button>
            </div>
            <el-table :data="manufacturerPriceData" stripe border>
              <el-table-column prop="supplier_name" label="供应商/厂家" width="140" />
              <el-table-column prop="pn" label="PN" width="130" />
              <el-table-column prop="model" label="型号" width="130" />
              <el-table-column prop="pickup_price" label="提货价" width="110">
                <template #default="{ row }">¥{{ row.pickup_price }}</template>
              </el-table-column>
              <el-table-column prop="settlement_price" label="结算价" width="110">
                <template #default="{ row }">¥{{ row.settlement_price || row.pickup_price }}</template>
              </el-table-column>
              <el-table-column prop="po_rebate_amount" label="单台PO后返" width="120">
                <template #default="{ row }">¥{{ row.po_rebate_amount || 0 }}</template>
              </el-table-column>
              <el-table-column prop="extra_resource" label="加磅资源" width="130" />
              <el-table-column prop="pickup_policy" label="提货政策" min-width="180" show-overflow-tooltip />
              <el-table-column prop="p0_price" label="P0价" width="110">
                <template #default="{ row }">¥{{ row.p0_price || 0 }}</template>
              </el-table-column>
              <el-table-column prop="effective_date" label="生效日期" width="160">
                <template #default="{ row }">{{ formatDate(row.effective_date) }}</template>
              </el-table-column>
              <el-table-column prop="expire_date" label="失效日期" width="160">
                <template #default="{ row }">{{ formatDate(row.expire_date) }}</template>
              </el-table-column>
              <el-table-column prop="import_batch_no" label="导入批次" width="160" />
            </el-table>
          </div>

          <div class="settlement-section">
            <div class="filter-bar">
              <span style="font-weight: bold; line-height: 32px;">销售结算成本调整明细</span>
              <el-input v-model="costAdjustmentOrderFilter" placeholder="销售单号" clearable style="width: 160px" @keyup.enter="loadCostAdjustments" />
              <el-input v-model="costAdjustmentPnFilter" placeholder="PN" clearable style="width: 140px" @keyup.enter="loadCostAdjustments" />
              <el-button @click="loadCostAdjustments">搜索</el-button>
            </div>
            <el-table :data="costAdjustmentData" stripe border>
              <el-table-column prop="sales_order_no" label="销售单号" width="170" />
              <el-table-column prop="product_name" label="商品" min-width="160" />
              <el-table-column prop="pn" label="PN" width="130" />
              <el-table-column prop="sn" label="SN" width="150" />
              <el-table-column prop="policy_name" label="政策" width="140" />
              <el-table-column prop="rebate_estimate_amount" label="返利预估" width="110">
                <template #default="{ row }">¥{{ row.rebate_estimate_amount || 0 }}</template>
              </el-table-column>
              <el-table-column prop="cost_adjustment_amount" label="成本调整" width="110">
                <template #default="{ row }">-¥{{ row.cost_adjustment_amount || 0 }}</template>
              </el-table-column>
              <el-table-column prop="final_sales_settlement_cost" label="结算成本" width="110">
                <template #default="{ row }">¥{{ row.final_sales_settlement_cost || 0 }}</template>
              </el-table-column>
            </el-table>
          </div>
        </el-tab-pane>

        <el-tab-pane label="资源权益核销与成本调整" name="resource-rights" lazy>
          <InventoryResourceRights finance-only />
        </el-tab-pane>

        <el-tab-pane label="账户中心" name="account">
          <div class="filter-bar">
            <el-button type="primary" @click="openAccountTransactionDialog()">记账</el-button>
            <el-button @click="refreshAccountBalances">刷新余额</el-button>
          </div>
          <el-table :data="accountList" stripe border>
            <el-table-column prop="account_name" label="账户名称" width="200" />
            <el-table-column label="账户类型" width="140"><template #default="{row}">{{ accountTypeText(row.account_type) }}</template></el-table-column>
            <el-table-column label="厂商" min-width="140">
              <template #default="{ row }">{{ row.supplier_name || '-' }}</template>
            </el-table-column>
            <el-table-column label="银行" min-width="140">
              <template #default="{ row }">{{ row.bank_name || '-' }}</template>
            </el-table-column>
            <el-table-column label="账号" min-width="180">
              <template #default="{ row }">{{ row.account_number || '-' }}</template>
            </el-table-column>
            <el-table-column label="余额" width="140">
              <template #default="{ row }">
                <span :style="{ color: row.balance >= 0 ? '#67c23a' : '#f56c6c', fontWeight: 'bold' }">
                  ¥{{ Number(row.balance).toFixed(2) }}
                </span>
              </template>
            </el-table-column>
            <el-table-column label="操作" width="240">
              <template #default="{ row, $index }">
                <el-button link type="primary" :disabled="$index === 0" @click="moveAccount($index, -1)">上移</el-button>
                <el-button link type="primary" :disabled="$index === accountList.length - 1" @click="moveAccount($index, 1)">下移</el-button>
                <el-button link type="primary" @click="openAccountDetail(row)">查询</el-button>
                <el-button link type="primary" @click="openAccountEdit(row)">编辑</el-button>
              </template>
            </el-table-column>
          </el-table>
          <el-pagination
            v-model:current-page="accountQuery.page"
            v-model:page-size="accountQuery.pageSize"
            :total="accountTotal"
            layout="total, sizes, prev, pager, next"
            @size-change="loadAccountList"
            @current-change="loadAccountList"
          />
        </el-tab-pane>
      </el-tabs>
    </el-card>

    <el-dialog v-model="manualSubsidyDialogVisible" title="手工登记国补数据" width="760px">
      <el-form label-width="120px">
        <el-form-item label="应收日期" required>
          <el-date-picker v-model="manualSubsidyForm.statementDate" type="date" value-format="YYYY-MM-DD" style="width:100%" />
        </el-form-item>
        <el-form-item label="门店" required>
          <el-select v-model="manualSubsidyForm.storeId" filterable style="width:100%" placeholder="请选择门店">
            <el-option v-for="store in stores" :key="store.store_id" :label="store.name" :value="store.store_id" />
          </el-select>
        </el-form-item>
        <el-form-item label="云闪付订单号" required><el-input v-model="manualSubsidyForm.unionpayOrderNo" /></el-form-item>
        <el-form-item label="国补客户"><el-input v-model="manualSubsidyForm.customerName" /></el-form-item>
        <el-form-item label="国补类型" required>
          <el-input v-model="manualSubsidyForm.paymentMethod" placeholder="例如：国补POS-政策补贴应收" />
        </el-form-item>
        <el-form-item label="应收金额" required><el-input-number v-model="manualSubsidyForm.amount" :min="0.01" :precision="2" style="width:100%" /></el-form-item>
        <el-form-item label="备注"><el-input v-model="manualSubsidyForm.remark" type="textarea" :rows="3" /></el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="manualSubsidyDialogVisible=false">取消</el-button>
        <el-button type="primary" :loading="manualSubsidySubmitting" @click="submitManualSubsidy">确认登记</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="unionpayBatchSettleDialogVisible" title="按SN批量下账" width="620px">
      <el-alert title="每行填写一个SN，也支持逗号分隔。系统会先校验全部SN，存在未匹配记录时不会执行下账。" type="warning" :closable="false" show-icon />
      <el-input v-model="unionpayBatchSettleText" type="textarea" :rows="12" placeholder="请输入SN" style="margin-top:16px" />
      <template #footer>
        <el-button @click="unionpayBatchSettleDialogVisible=false">取消</el-button>
        <el-button type="primary" :loading="unionpayBatchSettleSubmitting" @click="submitUnionpayBatchSettle">确认批量下账</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="subsidyReceiptDialogVisible" :title="subsidyReceiptMode === 'create' ? '登记国补银行到账' : '分配未核销到账款'" width="1100px">
      <el-form label-width="110px">
        <el-form-item v-if="subsidyReceiptMode === 'create'" label="到账日期" required>
          <el-date-picker v-model="subsidyReceiptForm.receiptDate" type="date" value-format="YYYY-MM-DD" />
        </el-form-item>
        <el-form-item label="实际到账账户">
          <el-select v-model="subsidyReceiptForm.accountId" disabled style="width:100%">
            <el-option v-for="account in settlementAccounts" :key="account.account_id" :label="account.account_name" :value="account.account_id" />
          </el-select>
        </el-form-item>
        <el-form-item v-if="subsidyReceiptMode === 'create'" label="银行到账金额" required>
          <el-input-number v-model="subsidyReceiptForm.amount" :min="0.01" :precision="2" style="width:220px" />
        </el-form-item>
        <el-form-item v-else label="可分配金额">¥{{ formatMoney(subsidyReceiptForm.amount) }}</el-form-item>
        <el-form-item v-if="subsidyReceiptMode === 'create'" label="银行流水号">
          <el-input v-model="subsidyReceiptForm.bankReference" />
        </el-form-item>
        <el-form-item label="核销明细">
          <el-table :data="subsidyReceiptForm.allocations" border size="small" style="width:100%">
            <el-table-column prop="orderNo" label="订单号" min-width="180" />
            <el-table-column label="剩余应收" width="120"><template #default="{row}">¥{{ formatMoney(row.remaining) }}</template></el-table-column>
            <el-table-column label="本次核销" width="180"><template #default="{row}"><el-input-number v-model="row.amount" :min="0" :max="row.remaining" :precision="2" /></template></el-table-column>
          </el-table>
        </el-form-item>
        <el-form-item v-if="subsidyReceiptMode === 'create'" label="未分配金额">
          ¥{{ formatMoney(Math.max(0, Number(subsidyReceiptForm.amount || 0) - subsidyAllocationTotal)) }}
        </el-form-item>
        <el-form-item label="备注"><el-input v-model="subsidyReceiptForm.remark" type="textarea" /></el-form-item>
      </el-form>
      <template #footer><el-button @click="subsidyReceiptDialogVisible=false">取消</el-button><el-button type="primary" @click="submitSubsidyReceipt">确认</el-button></template>
    </el-dialog>

    <el-dialog v-model="subsidyAdjustmentDialogVisible" title="国补差额申请" width="760px">
      <el-form label-width="100px">
        <el-form-item label="订单号">{{ subsidyAdjustmentForm.orderNo }}</el-form-item>
        <el-form-item label="剩余应收">¥{{ formatMoney(subsidyAdjustmentForm.remaining) }}</el-form-item>
        <el-form-item label="差额类型"><el-select v-model="subsidyAdjustmentForm.adjustmentType"><el-option label="手续费" value="FEE" /><el-option label="差额核销" value="WRITEOFF" /></el-select></el-form-item>
        <el-form-item label="差额金额"><el-input-number v-model="subsidyAdjustmentForm.amount" :min="0.01" :max="subsidyAdjustmentForm.remaining" :precision="2" /></el-form-item>
        <el-form-item label="财务科目" required><el-input v-model="subsidyAdjustmentForm.financeCategory" placeholder="按财务要求填写处理科目" /></el-form-item>
        <el-form-item label="原因" required><el-input v-model="subsidyAdjustmentForm.reason" type="textarea" /></el-form-item>
      </el-form>
      <template #footer><el-button @click="subsidyAdjustmentDialogVisible=false">取消</el-button><el-button type="primary" @click="submitSubsidyAdjustment">提交审批</el-button></template>
    </el-dialog>

    <!-- 结算对话框 -->
    <el-dialog v-model="settlementDialogVisible" title="创建结算单" width="1100px" @close="resetSettlementForm">
      <el-form label-width="100px">
        <el-form-item label="供应商" required>
          <el-select v-model="settlementForm.supplierId" placeholder="请选择供应商" style="width: 100%" :disabled="settlementSelectionLocked" @change="onSupplierChange">
            <el-option v-for="s in suppliers" :key="s.supplier_id" :label="s.name" :value="s.supplier_id" />
          </el-select>
        </el-form-item>
        <el-form-item v-if="Number(settlementTotalAmount) !== 0" label="收款账户" required>
          <el-select v-model="settlementForm.paymentAccountType" placeholder="请选择收款账户" style="width: 100%" @change="onPaymentAccountTypeChange">
            <el-option v-if="Number(settlementTotalAmount) > 0 && settlementRebateBalance > 0" label="返款" value="rebate" />
            <el-option
              v-for="account in currentSupplierPaymentAccounts"
              :key="account.accountId"
              :label="formatSupplierAccountLabel(account)"
              :value="`saved:${account.accountId}`"
            />
            <el-option label="其他" value="other" />
          </el-select>
        </el-form-item>
        <el-form-item v-if="Number(settlementTotalAmount) > 0 && settlementForm.paymentAccountType === 'rebate'" label="返款金额" required>
          <el-input-number v-model="settlementForm.rebateDeduction" :min="0.01" :max="Math.min(settlementRebateBalance, Number(settlementTotalAmount))" :precision="2" :step="100" style="width: 100%" />
          <div class="form-help">可用返款余额：¥{{ formatMoney(settlementRebateBalance) }}；本次结算金额：¥{{ settlementTotalAmount }}</div>
        </el-form-item>
        <el-form-item label="备注">
          <el-input v-model="settlementForm.remark" type="textarea" :rows="2" maxlength="512" show-word-limit placeholder="请输入结算备注" />
        </el-form-item>
        <template v-if="settlementForm.paymentAccountType === 'other'">
          <el-form-item label="其他说明" required>
            <el-input v-model="settlementForm.otherPaymentRemark" type="textarea" rows="2" placeholder="请输入结算账户说明" />
          </el-form-item>
          <el-form-item label="凭证图片" required>
            <el-upload
              :auto-upload="false"
              :limit="1"
              accept="image/*"
              :file-list="otherPaymentFileList"
              :on-change="handleOtherPaymentImageChange"
              :on-remove="handleOtherPaymentImageRemove"
              :on-exceed="handleOtherPaymentImageExceed"
            >
              <el-button>上传图片</el-button>
            </el-upload>
          </el-form-item>
        </template>
      </el-form>

      <div v-if="unpaidList.length > 0">
        <el-alert
          title="负向退货或调整单默认不参与抵扣；请核对金额后手动勾选。"
          type="info"
          :closable="false"
          show-icon
          style="margin-bottom: 12px"
        />
        <el-table :data="unpaidList" stripe border @selection-change="onSelectionChange" ref="settlementTableRef">
          <el-table-column type="selection" width="50" />
          <el-table-column prop="product_name" label="采购商品" min-width="150" />
          <el-table-column label="订单类型" width="120">
            <template #default="{ row }">
              <el-tag :type="getPayableSourceTagType(row)" size="small">{{ getPayableSourceText(row) }}</el-tag>
            </template>
          </el-table-column>
          <el-table-column label="本次金额" width="170">
            <template #default="{ row }">
              <span v-if="Number(row.available_amount || 0) < 0" style="color: #f56c6c; font-weight: 600">
                ¥{{ formatMoney(row.settle_amount) }}
              </span>
              <el-input-number
                v-else
                v-model="row.settle_amount"
                :min="0"
                :max="Number(row.available_amount || 0)"
                :precision="2"
                size="small"
                controls-position="right"
              />
            </template>
          </el-table-column>
          <el-table-column prop="supplier_name" label="供应商" width="130" />
          <el-table-column prop="distributor_name" label="经销商" width="130">
            <template #default="{ row }">{{ row.distributor_name || row.distributor_id || '-' }}</template>
          </el-table-column>
          <el-table-column label="采购单号" width="180">
            <template #default="{ row }">{{ row.source_no || row.request_no || '-' }}</template>
          </el-table-column>
          <el-table-column prop="total_amount" label="应付金额" width="130">
            <template #default="{ row }">¥{{ formatMoney(row.total_amount) }}</template>
          </el-table-column>
          <el-table-column prop="create_time" label="创建时间" width="160"><template #default="{ row }">{{ formatDateTime(row.create_time) }}</template></el-table-column>
        </el-table>
        <div class="settlement-total">
          已选<strong>{{ selectedPayableIds.length }}</strong> 项，
          结算总金额：<strong class="total-amount">¥{{ settlementTotalAmount }}</strong>
          <template v-if="settlementForm.paymentAccountType === 'rebate'">，返款后应付：<strong class="total-amount">¥{{ settlementCashAmount }}</strong></template>
        </div>
        <el-alert v-if="Number(settlementTotalAmount) === 0 && selectedPayableIds.length" title="净额为 0：审批通过后记为已冲平，不产生收付款流水。" type="success" :closable="false" />
        <el-alert v-if="Number(settlementTotalAmount) < 0" title="负额结算：审批通过后等待供应商退款，财务确认到账后登记收款。" type="warning" :closable="false" />
      </div>
      <div v-else>
        <el-empty :description="settlementForm.supplierId ? '该供应商没有待结算的应付款' : '暂无待结算应付款'" />
      </div>

      <template #footer>
        <el-button @click="settlementDialogVisible = false">取消</el-button>
        <el-button type="info" @click="saveSettlementDraft">保存草稿</el-button>
        <el-button type="primary" @click="handleSettlementSubmit" :loading="settlementLoading" :disabled="selectedPayableIds.length === 0">
          生成结算单
        </el-button>
      </template>
    </el-dialog>

    <!-- 添加支出对话框-->
    <el-dialog v-model="expenseDialogVisible" :before-close="beforeExpenseClose" :class="{ 'claim-window': personalExpense }" :fullscreen="personalExpense" destroy-on-close :title="expenseAttributionOnly ? '调整费用归属' : (['withdrawn', 'rejected'].includes(expenseForm.status) ? '编辑并重新提交费用单' : (expenseForm.expenseId ? '编辑费用单草稿' : (personalExpense ? '新增报销' : '新建费用单')))" width="min(760px, 94vw)" @close="handleDialogClose">
      <el-form :model="expenseForm" :class="{ reimbursement: personalExpense }" :label-position="personalExpense ? 'top' : 'right'" label-width="112px">
        <div v-if="personalExpense" class="claim-heading"><strong>费用信息</strong>
          <el-popconfirm v-if="!expenseForm.expenseId" title="确认清空未提交内容？" @confirm="handleAddExpense">
            <template #reference><el-button link type="danger" :disabled="expenseUploading">清空未提交内容</el-button></template>
          </el-popconfirm>
        </div>
        <div class="expense-form-pair">
        <el-form-item label="门店" required>
          <el-select v-model="expenseForm.storeId" @change="resetLineStores" placeholder="请选择门店" style="width: 100%" :disabled="Boolean(expenseForm.expenseId) && expenseForm.status !== 'withdrawn'">
            <el-option v-for="s in stores" :key="s.store_id" :label="s.name" :value="s.store_id" />
          </el-select>
        </el-form-item>
        <el-form-item label="区域"><el-input :model-value="expenseRegionName" readonly placeholder="请先选择门店" /></el-form-item>
        </div>
        <el-form-item v-if="!expenseAttributionOnly && ['CORPORATE', 'CORPORATE_OTHER'].includes(expenseForm.paymentMethod)" label="快递预付账户">
          <el-select v-model="expenseForm.prepaidExpenseAccountId" clearable filterable :disabled="!expenseForm.storeId"
            placeholder="普通费用留空" style="width: 100%">
            <el-option v-for="account in expensePrepaidAccounts" :key="account.account_id"
              :label="account.account_name" :value="account.account_id" />
          </el-select>
          <div v-if="expenseForm.prepaidExpenseAccountId">付款后计入预付余额。</div>
        </el-form-item>
        <div class="expense-form-pair">
        <el-form-item label="支付方式">
          <el-select v-model="expenseForm.paymentMethod" @change="changeExpensePayment" placeholder="请选择" style="width: 100%">
            <el-option :label="personalExpense ? '公司付款' : '公司付款—单位账户'" value="CORPORATE" />
            <el-option v-if="!personalExpense || expenseForm.paymentMethod === 'CORPORATE_OTHER'" label="公司付款—其他账户" value="CORPORATE_OTHER" />
            <el-option label="员工垫付报销" value="PERSONAL_ADVANCE" />
            <el-option v-if="!personalExpense" label="抵扣毛利" value="PROFIT_DEDUCTION" />
          </el-select>
        </el-form-item>
        <el-form-item label="费用发生时间">
          <el-date-picker v-model="expenseForm.expenseDate" :clearable="false" @change="changeExpenseDay" type="date" value-format="YYYY-MM-DD" style="width: 100%" />
        </el-form-item>
        </div>
        <el-form-item v-if="personalExpense && expenseForm.expenseDate?.slice(0,7) < submissionMonth" label="补报计入月份">
          <el-date-picker v-model="expenseForm.accountingMonth" :clearable="false" type="month" value-format="YYYY-MM" />
          <small>补报费用须计入 {{ submissionMonth }} 或以后的月份</small>
        </el-form-item>
        <el-form-item v-if="!expenseAttributionOnly" label="收款人名称" required>
          <div v-if="expenseForm.paymentMethod === 'PERSONAL_ADVANCE'">
            <el-radio-group :model-value="expenseForm.recipient.mode === 'EXTERNAL_PERSON' ? 'EXTERNAL_PERSON' : 'EMPLOYEE'" @change="mode => expenseForm.recipient = { mode }">
              <el-radio label="EMPLOYEE">员工收款</el-radio><el-radio label="EXTERNAL_PERSON">外部个人收款</el-radio>
            </el-radio-group>
            <el-input v-if="expenseForm.recipient.mode === 'EXTERNAL_PERSON'" v-model.trim="expenseForm.recipient.payeeName" placeholder="实际收款人姓名" maxlength="64" />
            <el-select v-else :model-value="employeePicker.value" filterable placeholder="请选择收款员工"
              no-match-text="当前可选范围内未找到该员工" @change="chooseAdvanceEmployee">
              <el-option v-for="person in employeePicker.options" :key="person.staffId" :value="person.staffId" :label="person.label" />
            </el-select>
          </div>
          <el-input v-else v-model="expenseForm.expenseParty" placeholder="输入姓名或单位名称" @input="expenseForm.recipient = {}" @keyup.enter="expensePaymentFields?.search(expenseForm.expenseParty)">
            <template #append><el-button @click="expensePaymentFields?.search(expenseForm.expenseParty)">查询</el-button></template>
          </el-input>

        </el-form-item>
        <el-form-item v-if="!expenseAttributionOnly" label="费用明细" required>
          <div class="expense-item-editor">
            <div v-for="(item, index) in expenseForm.expenseItems" :key="index" class="expense-item-row">
              <template v-if="personalExpense"><span>报销类型</span><span>费用（元）</span><span></span></template>
              <el-select v-model="item.expenseTypeId" placeholder="选择报销类型" aria-label="报销类型" style="flex:1"><el-option v-for="type in expenseTypeOptions" :key="type.type_id" :label="type.name" :value="type.type_id" /></el-select>
              <el-input-number v-model="item.amount" :min="0" :precision="2" controls-position="right" style="width:150px" aria-label="费用金额（元）" />
              <el-button v-if="expenseForm.expenseItems.length > 1" link type="danger" @click="expenseForm.expenseItems.splice(index, 1)">删除</el-button>
              <ExpenseLineAttribution v-if="expenseForm.attributionType === 'STORE'" v-model="item.attribution"
                :application="personalExpense" :line="index+1" :amount="item.amount" :title="expenseTypeOptions.find(t => t.type_id === item.expenseTypeId)?.name"
                class="expense-line-remark" :stores="personalExpense ? otherClaimStores : expenseLineStores" :month="expenseForm.accountingMonth" :store-id="expenseForm.storeId" />
              <el-input v-model="item.remark" placeholder="明细说明" maxlength="1000" class="expense-line-remark" />
            </div>
            <el-button :disabled="expenseForm.expenseItems.length >= 100" link type="primary" @click="expenseForm.expenseItems.push({ expenseTypeId: '', amount: 0, remark: '' })">＋ 新增明细</el-button>
          </div>
        </el-form-item>
        <el-form-item v-else-if="expenseForm.expenseItems.length && expenseForm.attributionType === 'STORE'" label="明细归属">
          <div v-for="(item, index) in expenseForm.expenseItems" :key="index" style="width: 100%">
            <strong>{{ item.expenseType }} · ¥{{ formatMoney(item.amount) }}</strong>
            <ExpenseLineAttribution v-model="item.attribution" :stores="expenseLineStores"
              :month="expenseForm.accountingMonth" :store-id="expenseForm.storeId" />
          </div>
        </el-form-item>
        <div class="expense-form-pair expense-total-row">
          <el-form-item label="汇总金额"><strong class="expense-total">{{ expenseAttributionOnly ? '¥' + formatMoney(expenseForm.amount) : expenseTotalLabel }}</strong></el-form-item>
          <el-form-item v-if="!expenseAttributionOnly" label="发票类型" required>
            <el-select v-model="expenseForm.invoiceType" placeholder="请选择">
              <el-option v-for="type in ['专票', '普票', '无发票']" :key="type" :label="type" :value="type" />
            </el-select>
          </el-form-item>
        </div>
        <template v-if="!personalExpense || (expenseForm.expenseId && legacyAttribution)">
        <el-form-item label="费用归属" required>
          <el-select v-model="expenseForm.attributionType" style="width: 100%" @change="handleAttributionTypeChange">
            <el-option label="归属门店" value="STORE" />
            <el-option label="归属产品端" value="PRODUCT_SIDE" />
            <el-option label="归属公司" value="COMPANY" />
            <el-option label="归属返利" value="REBATE" />
          </el-select>
        </el-form-item>
        <template v-if="expenseForm.attributionType === 'STORE'">
          <el-form-item label="分摊门店">
            <el-select v-model="expenseForm.allocationStoreIds" multiple filterable collapse-tags placeholder="本门店，可多选" style="width: 100%">
              <el-option v-for="s in expenseAllocationStores" :key="s.store_id" :label="s.name" :value="s.store_id" />
            </el-select>
          </el-form-item>
          <el-form-item label="分摊方式">
            <el-select v-model="expenseForm.attributionMethod" style="width: 100%">
              <el-option label="平均分摊" value="AVERAGE" />
              <el-option label="按金额分摊" value="MANUAL" />
            </el-select>
          </el-form-item>
          <div v-if="expenseForm.attributionMethod === 'MANUAL' && expenseForm.allocationStoreIds.length" class="expense-allocation-inputs">
            <div v-for="storeId in expenseForm.allocationStoreIds" :key="storeId" class="expense-allocation-input-row">
              <span>{{ expenseAllocationStores.find(item => item.store_id === storeId)?.name || storeId }}</span>
              <el-input-number v-model="expenseForm.allocationAmounts[storeId]" :min="0" :precision="2" controls-position="right" />
            </div>
          </div>
        </template>
        <template v-else-if="expenseForm.attributionType === 'COMPANY'">
          <el-form-item label="公司归属到" required>
            <el-radio-group v-model="expenseForm.companyTargetType">
              <el-radio value="store">门店</el-radio><el-radio value="distributor">经销商</el-radio>
            </el-radio-group>
          </el-form-item>
          <el-form-item label="归属对象" required>
            <el-select v-model="expenseForm.companyTargetId" filterable style="width: 100%">
              <template v-if="expenseForm.companyTargetType === 'distributor'">
                <el-option :label="currentDistributorName" :value="currentDistributorId" />
              </template>
              <template v-else>
                <el-option v-for="s in stores" :key="s.store_id" :label="s.name" :value="s.store_id" />
              </template>
            </el-select>
          </el-form-item>
        </template>
        <el-form-item v-else-if="expenseForm.attributionType === 'REBATE'" label="返利供应商" required>
          <el-select v-model="expenseForm.rebateSupplierId" filterable style="width: 100%">
            <el-option v-for="s in suppliers" :key="s.supplier_id" :label="s.name" :value="s.supplier_id" />
          </el-select>
        </el-form-item>
        <el-form-item label="计入月份" required>
          <el-date-picker v-model="expenseForm.accountingMonth" type="month" value-format="YYYY-MM" style="width: 100%" />
        </el-form-item>
        <el-form-item label="计入区间">
          <el-date-picker v-model="expenseForm.amortizationRange" type="monthrange" value-format="YYYY-MM"
            start-placeholder="起始月份" end-placeholder="结束月份" range-separator="至" style="width: 100%" />
        </el-form-item>
        <el-form-item v-if="expenseForm.attributionType === 'PRODUCT_SIDE'" label="产品端归属">
          <div class="form-help">产品端承担时请选择自营仓。</div>
        </el-form-item>
        <el-form-item label="门店经营利润">
          <el-switch active-text="计入" :model-value="!expenseForm.prepaidExpenseAccountId && expenseForm.affectsStoreProfit"
            :disabled="!!expenseForm.prepaidExpenseAccountId" @update:model-value="value => expenseForm.affectsStoreProfit = value" />
        </el-form-item>

        </template>
        <ExpenseProfitDeductionFields v-if="expenseForm.paymentMethod === 'PROFIT_DEDUCTION' && !expenseAttributionOnly" v-model="expenseForm.profitDeduction" :store-id="expenseForm.storeId" :amount="expenseItemsTotal" />

        <template v-if="['专票', '普票'].includes(expenseForm.invoiceType)">
          <el-form-item label="发票号码">
            <el-input v-model="expenseForm.invoiceNo" />
          </el-form-item>
        </template>
        <el-form-item label="备注">
          <el-input v-model="expenseForm.remark" type="textarea" rows="3" placeholder="支出备注" />
        </el-form-item>
        <ExpensePaymentFields :disabled="submitLoading" :employee-name="expenseForm.recipient.payeeName || claimant" v-if="!expenseAttributionOnly" ref="expensePaymentFields" v-model:recipient="expenseForm.recipient" v-model:attachments="expenseForm.attachmentUrls" :payment-method="expenseForm.paymentMethod" @supplier-selected="expenseForm.expenseParty = $event" />
      </el-form>
      <template #footer>
        <strong v-if="personalExpense" class="claim-total">合计 {{ expenseTotalLabel }}</strong><el-button :disabled="expenseUploading" @click="expenseDialogVisible = false">取消</el-button>
        <el-button v-if="!expenseAttributionOnly" type="info" :disabled="expenseUploading" @click="saveExpenseDraft" :loading="submitLoading">{{ expenseForm.status === 'rejected' ? '保存修改' : '保存草稿' }}</el-button>
        <el-button type="primary" :disabled="expenseUploading" @click="handleExpenseSubmit" :loading="submitLoading">{{ ['withdrawn', 'rejected'].includes(expenseForm.status) ? '修改并重新提交' : (personalExpense ? '提交报销' : '确定') }}</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="subsidyOrderDetailVisible" title="销售订单详情" width="1100px">
      <el-skeleton v-if="subsidyOrderDetailLoading" :rows="6" animated />
      <template v-else-if="subsidyOrderDetail">
        <el-descriptions :column="2" border>
          <el-descriptions-item label="订单号">{{ subsidyOrderDetail.order_no || '-' }}</el-descriptions-item>
          <el-descriptions-item label="订单状态">{{ subsidyOrderDetail.order_status || '-' }}</el-descriptions-item>
          <el-descriptions-item label="客户">{{ subsidyOrderDetail.customer_name || '-' }}</el-descriptions-item>
          <el-descriptions-item label="联系电话">{{ subsidyOrderDetail.customer_phone || '-' }}</el-descriptions-item>
          <el-descriptions-item label="门店">{{ subsidyOrderDetail.Store?.name || '-' }}</el-descriptions-item>
          <el-descriptions-item label="创建时间">{{ formatDateTime(subsidyOrderDetail.create_time) }}</el-descriptions-item>
          <el-descriptions-item label="商品总额">¥{{ formatMoney(subsidyOrderDetail.total_amount) }}</el-descriptions-item>
          <el-descriptions-item label="实付金额">¥{{ formatMoney(subsidyOrderDetail.actual_payment) }}</el-descriptions-item>
          <el-descriptions-item label="国补金额">¥{{ formatMoney(subsidyOrderDetail.national_subsidy) }}</el-descriptions-item>
          <el-descriptions-item label="教育补贴">¥{{ formatMoney(subsidyOrderDetail.education_subsidy) }}</el-descriptions-item>
          <el-descriptions-item label="备注" :span="2">{{ subsidyOrderDetail.remark || '-' }}</el-descriptions-item>
        </el-descriptions>
        <div style="margin-top: 16px; font-weight: 600">商品明细</div>
        <el-table :data="subsidyOrderDetail.OrderItems || []" border size="small" style="margin-top: 8px">
          <el-table-column prop="product_name" label="商品名称" min-width="220" />
          <el-table-column prop="pn_code" label="PN" width="140" />
          <el-table-column prop="sn_code" label="SN" width="160" />
          <el-table-column prop="quantity" label="数量" width="80" />
          <el-table-column prop="sale_price" label="单价" width="110"><template #default="{ row }">¥{{ formatMoney(row.sale_price) }}</template></el-table-column>
          <el-table-column prop="subtotal" label="小计" width="110"><template #default="{ row }">¥{{ formatMoney(row.subtotal) }}</template></el-table-column>
        </el-table>
      </template>
      <el-empty v-else description="暂无订单详情" />
    </el-dialog>

    <el-dialog v-model="expenseAllocationVisible" title="费用分摊到员工绩效毛利" width="720px" @closed="resetExpenseAllocationForm">
      <el-alert
        v-if="expenseAllocationExpense"
        :title="`费用 ${expenseAllocationExpense.expense_no}：总额 ¥${formatMoney(expenseAllocationExpense.amount)}，已分摊 ¥${formatMoney(expenseAllocationExpense.performance_allocation_amount)}`"
        type="info"
        :closable="false"
        style="margin-bottom: 16px"
      />
      <el-form label-width="100px">
        <el-form-item label="绩效月份" required>
          <el-date-picker v-model="expenseAllocationForm.performanceMonth" type="month" value-format="YYYY-MM" style="width: 180px" />
        </el-form-item>
        <el-form-item label="扣减原因" required>
          <el-input v-model="expenseAllocationForm.reason" maxlength="1000" show-word-limit placeholder="例如：本月门店共同承担的异常费用" />
        </el-form-item>
        <el-form-item label="员工分摊">
          <div class="allocation-editor">
            <div v-for="(row, index) in expenseAllocationRows" :key="index" class="allocation-row">
              <el-select v-model="row.staffId" placeholder="选择员工" filterable style="width: 220px">
                <el-option v-for="staff in expenseStaffOptions" :key="staff.staffId" :label="staff.name" :value="String(staff.staffId)" />
              </el-select>
              <el-input-number v-model="row.amount" :min="0.01" :precision="2" :step="100" controls-position="right" style="width: 170px" />
              <el-button v-if="expenseAllocationRows.length > 1" link type="danger" @click="expenseAllocationRows.splice(index, 1)">删除</el-button>
            </div>
            <el-button link type="primary" @click="expenseAllocationRows.push({ staffId: '', amount: 0 })">增加员工</el-button>
          </div>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="expenseAllocationVisible = false">取消</el-button>
        <el-button type="primary" :loading="expenseAllocationSubmitting" @click="submitExpenseAllocation">提交审批</el-button>
      </template>
    </el-dialog>

    <!-- 确认付款对话框（费用报销） -->
    <el-dialog v-model="payExpenseVisible" title="确认付款" width="550px">
      <el-form label-width="100px">
        <el-form-item label="费用单号">
          <span>{{ payExpenseRow?.expense_no || '-' }}</span>
        </el-form-item>
        <el-form-item label="金额">
          <span style="color: #e6a23c; font-weight: bold;">¥{{ payExpenseRow?.amount || 0 }}</span>
        </el-form-item>
        <el-form-item label="发起人">
          <span>{{ payExpenseRow?.submit_user || '-' }}</span>
        </el-form-item>
        <el-form-item label="结算账号" required>
          <el-select v-model="payExpenseAccountId" placeholder="请选择结算账号" style="width: 100%" filterable>
            <el-option
              v-for="acc in settlementAccounts"
              :key="acc.account_id"
              :label="formatSettlementAccountOption(acc)"
              :value="acc.account_id"
            />
          </el-select>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="payExpenseVisible = false">取消</el-button>
        <el-button type="success" @click="doPayExpense" :loading="payExpenseLoading">确认付款</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="settlementDetailVisible" title="应付结算单详情" width="1100px" destroy-on-close>
      <div v-if="settlementDetail">
        <el-descriptions :column="2" border size="small">
          <el-descriptions-item label="结算单号">{{ settlementDetail.settlement_no || '-' }}</el-descriptions-item>
          <el-descriptions-item label="供应商">{{ settlementDetail.supplier_name || '-' }}</el-descriptions-item>
          <el-descriptions-item label="结算金额">¥{{ settlementDetail.total_amount || 0 }}</el-descriptions-item>
          <el-descriptions-item label="返款抵扣">-¥{{ formatMoney(settlementDetail.rebate_deduction || 0) }}</el-descriptions-item>
          <el-descriptions-item label="已付金额">¥{{ settlementDetail.paid_amount || 0 }}</el-descriptions-item>
          <el-descriptions-item label="结算状态">
            <el-tag :type="getSettlementStatusTagType(settlementDetail.status)">
              {{ getSettlementStatusText(settlementDetail.status) }}
            </el-tag>
          </el-descriptions-item>
          <el-descriptions-item label="付款状态">
            <el-tag :type="getPaymentStatusTagType(settlementDetail.payment_status)">
              {{ getPaymentStatusText(settlementDetail.payment_status) }}
            </el-tag>
          </el-descriptions-item>
          <el-descriptions-item label="收款单位">{{ getCounterpartyCompany(settlementDetail) }}</el-descriptions-item>
          <el-descriptions-item label="开户行">{{ getCounterpartyBank(settlementDetail) }}</el-descriptions-item>
          <el-descriptions-item label="收款账号">{{ getCounterpartyAccount(settlementDetail) }}</el-descriptions-item>
          <el-descriptions-item label="收款方税号">{{ getCounterpartyTaxNo(settlementDetail) }}</el-descriptions-item>
          <el-descriptions-item label="收款备注" :span="2">{{ getCounterpartyRemark(settlementDetail) }}</el-descriptions-item>
          <el-descriptions-item label="创建人">{{ settlementDetail.create_user || '-' }}</el-descriptions-item>
          <el-descriptions-item label="创建时间">{{ formatDateTime(settlementDetail.create_time) }}</el-descriptions-item>
          <el-descriptions-item label="提交时间">{{ formatDateTime(settlementDetail.confirmed_time) }}</el-descriptions-item>
          <el-descriptions-item label="作废时间">{{ formatDateTime(settlementDetail.voided_time) }}</el-descriptions-item>
          <el-descriptions-item label="备注" :span="2"><DocumentRemarkEditor kind="settlement" :document-id="settlementDetail.settlement_id" :value="settlementDetail.remark ?? ''" @saved="value => settlementDetail.remark = value" /></el-descriptions-item>
        </el-descriptions>

        <el-table :data="settlementDetail.items || []" stripe border class="mt-20">
          <el-table-column label="采购单号" min-width="180">
            <template #default="{ row }">
              <el-button v-if="row.purchase_request_id" link type="primary" @click="openPurchaseRequestDetail({ request_id: row.purchase_request_id })">
                {{ row.purchase_request_no || row.request_no || '-' }}
              </el-button>
              <span v-else>{{ row.request_no || '-' }}</span>
            </template>
          </el-table-column>
          <el-table-column prop="amount" label="结算金额" width="130">
            <template #default="{ row }">¥{{ row.amount }}</template>
          </el-table-column>
          <el-table-column prop="payable_id" label="应付款ID" min-width="180" show-overflow-tooltip />
        </el-table>

        <el-table :data="settlementDetail.payments || []" stripe border class="mt-20">
          <el-table-column prop="settlement_no" label="结算单号" width="180" />
          <el-table-column prop="amount" label="付款金额" width="120">
            <template #default="{ row }">¥{{ row.amount }}</template>
          </el-table-column>
          <el-table-column prop="payment_time" label="付款时间" width="160">
            <template #default="{ row }">{{ formatDateTime(row.payment_time) }}</template>
          </el-table-column>
          <el-table-column prop="batch_id" label="付款批次ID" min-width="180" show-overflow-tooltip />
          <el-table-column prop="remark" label="备注" min-width="140" />
        </el-table>
      </div>
    </el-dialog>

    <el-dialog v-model="purchaseDetailVisible" title="采购申请详情" width="1100px" destroy-on-close>
      <div v-if="purchaseDetail">
        <el-descriptions :column="2" border size="small">
          <el-descriptions-item label="采购单号">{{ purchaseDetail.request_no || '-' }}</el-descriptions-item>
          <el-descriptions-item label="供应商">{{ purchaseDetail.supplier_name || purchaseDetail.Supplier?.name || '-' }}</el-descriptions-item>
          <el-descriptions-item label="申请门店">{{ purchaseDetail.store_name || purchaseDetail.Store?.name || '-' }}</el-descriptions-item>
          <el-descriptions-item label="状态">{{ purchaseDetail.display_status || purchaseDetail.lifecycle_status || purchaseDetail.status || '-' }}</el-descriptions-item>
          <el-descriptions-item label="申请金额">¥{{ formatMoney(purchaseDetail.current_total_amount ?? purchaseDetail.total_amount) }}</el-descriptions-item>
          <el-descriptions-item label="是否使用返利">
            <el-tag :type="hasPurchaseRebateDeduction(purchaseDetail) ? 'success' : 'info'">
              {{ hasPurchaseRebateDeduction(purchaseDetail) ? '是' : '否' }}
            </el-tag>
          </el-descriptions-item>
          <el-descriptions-item label="返利抵扣">-¥{{ formatMoney(purchaseDetail.current_rebate_deduction ?? purchaseDetail.rebate_deduction) }}</el-descriptions-item>
          <el-descriptions-item label="实际应付">¥{{ formatMoney(purchaseActualAmount(purchaseDetail)) }}</el-descriptions-item>
          <el-descriptions-item label="申请时间">{{ purchaseDetail.create_time ? formatDate(purchaseDetail.create_time) : '-' }}</el-descriptions-item>
          <el-descriptions-item label="备注" :span="2"><DocumentRemarkEditor kind="purchase" :document-id="purchaseDetail.request_id" :value="purchaseDetail.remark ?? purchaseDetail.reason ?? ''" @saved="value => Object.assign(purchaseDetail, { remark: value, reason: value })" /></el-descriptions-item>
        </el-descriptions>
        <el-table :data="purchaseDetail.items || purchaseDetail.PurchaseRequestItems || []" stripe border size="small" style="margin-top: 14px;">
          <el-table-column prop="product_name" label="商品名称" min-width="180" />
          <el-table-column label="商品编码" width="120" show-overflow-tooltip>
            <template #default="{ row }">{{ row.product_code || '-' }}</template>
          </el-table-column>
          <el-table-column label="厂商编码" width="150" show-overflow-tooltip>
            <template #default="{ row }">{{ row.manufacturer_code || '-' }}</template>
          </el-table-column>
          <el-table-column prop="pn_code" label="PN码" width="140" />
          <el-table-column label="原始数量" width="90"><template #default="{ row }">{{ row.quantity }}</template></el-table-column>
          <el-table-column label="当前数量" width="90">
            <template #default="{ row }">{{ row.current_quantity ?? row.quantity }}</template>
          </el-table-column>
          <el-table-column prop="unit_price" label="单价" width="110">
            <template #default="{ row }">¥{{ row.unit_price || 0 }}</template>
          </el-table-column>
          <el-table-column label="原始小计" width="110"><template #default="{ row }">¥{{ formatMoney(purchaseItemSubtotal(row)) }}</template></el-table-column>
          <el-table-column label="当前小计" width="110">
            <template #default="{ row }">¥{{ formatMoney(row.current_subtotal ?? purchaseItemSubtotal(row)) }}</template>
          </el-table-column>
          <el-table-column label="当前返利抵扣" width="120">
            <template #default="{ row }">-¥{{ formatMoney(row.current_rebate_deduction ?? row.rebate_deduction) }}</template>
          </el-table-column>
          <el-table-column label="抵扣后金额" width="120">
            <template #default="{ row }">¥{{ formatMoney(row.current_actual_amount ?? purchaseItemActualAmount(row)) }}</template>
          </el-table-column>
        </el-table>
        <template v-if="purchaseDetail.adjustments && purchaseDetail.adjustments.length">
          <h4 style="margin: 18px 0 8px">采购退单 / 数量调整明细</h4>
          <el-table :data="purchaseDetail.adjustments" stripe border size="small">
            <el-table-column prop="adjustment_no" label="调整单号" width="180" />
            <el-table-column label="退单商品" min-width="220"><template #default="{ row }">{{ (row.items || []).map(item => `${item.product_name || '-'} ×${item.quantity || 0}（¥${formatMoney(item.amount || 0)}）`).join('；') || '-' }}</template></el-table-column>
            <el-table-column prop="total_quantity_delta" label="数量变化" width="100" />
            <el-table-column prop="total_amount_delta" label="金额变化" width="110"><template #default="{ row }">¥{{ formatMoney(row.total_amount_delta) }}</template></el-table-column>
            <el-table-column prop="reason" label="原因" min-width="160" />
          </el-table>
        </template>
      </div>
    </el-dialog>

    <el-dialog v-model="payableExpenseDetailVisible" :title="payableExpenseDetailTitle" width="1100px">
      <el-skeleton v-if="payableExpenseDetailLoading" :rows="6" animated />
      <template v-else-if="payableExpenseDetail">
        <el-descriptions :column="2" border size="small">
          <el-descriptions-item label="单号">{{ payableExpenseDetail.expense_no || '-' }}</el-descriptions-item>
          <el-descriptions-item label="类型">{{ payableExpenseDetail.expense_type || '-' }}</el-descriptions-item>
          <el-descriptions-item label="收款人名称">{{ payableExpenseDetail.expense_party || '-' }}</el-descriptions-item>
          <el-descriptions-item label="金额">¥{{ formatMoney(payableExpenseDetail.amount) }}</el-descriptions-item>
          <el-descriptions-item label="已结算金额">¥{{ formatMoney(payableExpenseDetail.settled_amount) }}</el-descriptions-item>
          <el-descriptions-item label="状态">
            <el-tag :type="getExpenseStatusType(payableExpenseDetail.status)" size="small">{{ getExpenseStatusText(payableExpenseDetail.status) }}</el-tag>
          </el-descriptions-item>
          <el-descriptions-item label="申请门店">{{ payableExpenseDetail.Store?.name || payableExpenseDetail.store_name || payableExpenseDetail.store_id || '-' }}</el-descriptions-item>
          <el-descriptions-item label="申请人">{{ payableExpenseDetail.applicant_name || payableExpenseDetail.submit_user || payableExpenseDetail.create_user || '-' }}</el-descriptions-item>
          <el-descriptions-item label="费用发生时间">{{ payableExpenseDetail.expense_date || '-' }}</el-descriptions-item>
          <el-descriptions-item label="经营归属月">{{ payableExpenseDetail.accounting_month || '-' }}</el-descriptions-item>
          <el-descriptions-item label="支付方式">{{ expensePaymentMethodText(payableExpenseDetail.payment_method) }}</el-descriptions-item>
          <el-descriptions-item label="收款信息" :span="2">{{ payableExpenseDetail.recipient_display || '-' }}</el-descriptions-item>
          <el-descriptions-item label="费用归属">{{ expenseAttributionText(payableExpenseDetail) }}</el-descriptions-item>
          <el-descriptions-item label="票据类型">{{ payableExpenseDetail.invoice_type || '待核实' }}</el-descriptions-item>
          <el-descriptions-item label="发票号码">{{ payableExpenseDetail.invoice_no || '-' }}</el-descriptions-item>
          <el-descriptions-item label="审批人">{{ payableExpenseDetail.review_user_name || '-' }}</el-descriptions-item>
          <el-descriptions-item label="审批时间">{{ formatDateTime(payableExpenseDetail.review_time) }}</el-descriptions-item>
          <el-descriptions-item label="审批意见" :span="2">{{ payableExpenseDetail.review_comment || '-' }}</el-descriptions-item>
          <el-descriptions-item label="关联订单">{{ payableExpenseDetail.related_order_no || '-' }}</el-descriptions-item>
          <el-descriptions-item label="关联采购单">
            <el-button v-if="payableExpenseDetail.source_type === 'purchase' && payableExpenseDetail.source_id" link type="primary" @click="openExpenseRelatedPurchase(payableExpenseDetail)">
              {{ payableExpenseDetail.source_no || '查看采购单' }}
            </el-button>
            <span v-else>-</span>
          </el-descriptions-item>
          <el-descriptions-item label="备注" :span="2">{{ payableExpenseDetail.remark || '-' }}</el-descriptions-item>
        </el-descriptions>

        <el-table v-if="payableExpenseDetail.reimbursement_settlements?.length" :data="payableExpenseDetail.reimbursement_settlements" stripe border size="small" style="margin-top:16px">
          <el-table-column label="结算单">
            <template #default="{ row }"><el-button link type="primary" @click="openSettlementDetail(row)">{{ row.settlement_no }}</el-button></template>
          </el-table-column>
          <el-table-column label="结算金额"><template #default="{ row }">¥{{ formatMoney(row.total_amount) }}</template></el-table-column>
          <el-table-column label="结算审批"><template #default="{ row }">{{ getSettlementStatusText(row.status) }}</template></el-table-column>
          <el-table-column label="实付记录" min-width="180">
            <template #default="{ row }">
              <div v-for="payment in row.payments" :key="payment.payment_id">{{ formatDateTime(payment.payment_time) }} · ¥{{ formatMoney(payment.amount) }}</div>
              <span v-if="!row.payments.length">—</span>
            </template>
          </el-table-column>
        </el-table>
        <el-table :data="payableExpenseDetail.expense_items || []" stripe border size="small" style="margin-top:16px"><el-table-column prop="expenseType" label="报销类型" /><el-table-column prop="amount" label="金额" /><el-table-column prop="remark" label="明细说明" /><el-table-column prop="attributionSummary" label="明细归属" /></el-table>
        <template v-if="expenseAttributionDetails(payableExpenseDetail).length">
          <h4 style="margin: 18px 0 8px">归属与分摊明细</h4>
          <el-table :data="expenseAttributionDetails(payableExpenseDetail)" stripe border size="small">
            <el-table-column label="归属类型" width="130"><template #default="{ row }">{{ expenseAttributionTargetTypeText(row.target_type) }}</template></el-table-column>
            <el-table-column label="归属对象" min-width="180"><template #default="{ row }">{{ row.target_name || row.name || row.target_id || '-' }}</template></el-table-column>
            <el-table-column label="分摊金额" width="130"><template #default="{ row }">¥{{ formatMoney(row.amount) }}</template></el-table-column>
          </el-table>
        </template>

        <template v-if="expenseAttachmentUrls(payableExpenseDetail).length">
          <h4 style="margin: 18px 0 8px">附件</h4>
          <div class="expense-detail-attachments">
            <el-link v-for="(url, index) in expenseAttachmentUrls(payableExpenseDetail)" :key="`${url}-${index}`" type="primary" @click="openExpenseFile(url)">
              附件{{ index + 1 }}
            </el-link>
          </div>
        </template>
      </template>
      <el-empty v-else description="暂无费用或报销详情" />
    </el-dialog>

    <!-- 厂家政策对话框 -->
    <el-dialog
      v-model="manufacturerPolicyDialogVisible"
      :title="manufacturerPolicyEditingId ? '编辑厂家政策' : '新增厂家政策'"
      width="1100px"
      @close="resetManufacturerPolicyForm"
    >
      <el-form :model="manufacturerPolicyForm" label-width="130px">
        <el-row :gutter="12">
          <el-col :span="12">
            <el-form-item label="供应商/厂家" required>
              <el-select v-model="manufacturerPolicyForm.supplierId" filterable placeholder="请选择供应商" style="width: 100%">
                <el-option v-for="s in suppliers" :key="s.supplier_id" :label="s.name" :value="s.supplier_id" />
              </el-select>
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="政策名称" required>
              <el-input v-model="manufacturerPolicyForm.policyName" placeholder="如 P差政策/活动补贴" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="政策类型">
              <el-select v-model="manufacturerPolicyForm.policyType" style="width: 100%">
                <el-option label="P差" value="p0_difference" />
                <el-option label="活动补贴" value="activity" />
                <el-option label="教育补贴" value="education" />
                <el-option label="其他" value="other" />
              </el-select>
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="状态">
              <el-switch v-model="manufacturerPolicyForm.status" :active-value="1" :inactive-value="0" active-text="启用" inactive-text="停用" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="PN">
              <el-input v-model="manufacturerPolicyForm.pn" placeholder="为空表示按其他条件匹配" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="型号">
              <el-input v-model="manufacturerPolicyForm.model" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="开始日期">
              <el-date-picker v-model="manufacturerPolicyForm.startDate" type="date" value-format="YYYY-MM-DD" style="width: 100%" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="结束日期">
              <el-date-picker v-model="manufacturerPolicyForm.endDate" type="date" value-format="YYYY-MM-DD" style="width: 100%" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="返利计算方式">
              <el-select v-model="manufacturerPolicyForm.rebateCalculationType" style="width: 100%">
                <el-option label="固定金额" value="fixed_amount" />
                <el-option label="按比例" value="percentage" />
              </el-select>
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item :label="manufacturerPolicyForm.rebateCalculationType === 'percentage' ? '返利比例(%)' : '返利金额'">
              <el-input-number
                v-if="manufacturerPolicyForm.rebateCalculationType === 'percentage'"
                v-model="manufacturerPolicyForm.rebateRate"
                :min="0"
                :precision="2"
                style="width: 100%"
              />
              <el-input-number
                v-else
                v-model="manufacturerPolicyForm.rebateAmount"
                :min="0"
                :precision="2"
                style="width: 100%"
              />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="影响销售成本">
              <el-switch v-model="manufacturerPolicyForm.affectSalesSettlementCost" active-text="是" inactive-text="否" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="成本调整方式">
              <el-select v-model="manufacturerPolicyForm.costAdjustmentType" style="width: 100%">
                <el-option label="固定金额" value="fixed_amount" />
                <el-option label="按返利比例" value="percentage" />
                <el-option label="自定义规则(预留)" value="custom_rule" />
              </el-select>
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="成本调整值">
              <el-input-number v-model="manufacturerPolicyForm.costAdjustmentValue" :min="0" :precision="2" style="width: 100%" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="调整上限">
              <el-input-number v-model="manufacturerPolicyForm.maxCostAdjustmentAmount" :min="0" :precision="2" style="width: 100%" />
            </el-form-item>
          </el-col>
          <el-col :span="24">
            <el-form-item label="成本调整说明">
              <el-input v-model="manufacturerPolicyForm.costAdjustmentRemark" type="textarea" rows="2" />
            </el-form-item>
          </el-col>
          <el-col :span="24">
            <el-form-item label="备注">
              <el-input v-model="manufacturerPolicyForm.remark" type="textarea" rows="2" />
            </el-form-item>
          </el-col>
        </el-row>
      </el-form>
      <template #footer>
        <el-button @click="manufacturerPolicyDialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="manufacturerPolicyLoading" @click="handleManufacturerPolicySubmit">保存</el-button>
      </template>
    </el-dialog>

    <!-- 结算账户流水对话框 -->
    <el-dialog v-model="accountDetailVisible" :title="'账户流水 - ' + (accountDetailRow?.account_name || '')" width="1100px">
      <div class="filter-bar" style="margin-bottom: 12px;">
        <span>余额：<b :style="{ color: accountDetailBalance >= 0 ? '#67c23a' : '#f56c6c' }">¥{{ Number(accountDetailBalance).toFixed(2) }}</b></span>
        <el-button
          type="primary"
          size="small"
          :disabled="accountDetailRow?.account_type === 'SUPPLIER_REBATE'"
          @click="openAccountTransactionDialog(accountDetailRow)"
        >
          {{ accountDetailRow?.account_type === 'SUPPLIER_REBATE' ? '已上账返利' : '记账' }}
        </el-button>
      </div>
      <el-table :data="accountTransactions" stripe border>
        <el-table-column prop="create_time" label="时间" width="160">
          <template #default="{ row }">{{ formatDate(row.create_time) }}</template>
        </el-table-column>
        <el-table-column prop="type" label="类型" width="80">
          <template #default="{ row }">
            <el-tag :type="row.type === 'income' ? 'success' : 'danger'" size="small">
              {{ row.type === 'income' ? '入账' : '出账' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="amount" label="金额" width="120">
          <template #default="{ row }">¥{{ Number(row.amount).toFixed(2) }}</template>
        </el-table-column>
        <el-table-column prop="balance_after" label="余额" width="120">
          <template #default="{ row }">¥{{ Number(row.balance_after).toFixed(2) }}</template>
        </el-table-column>
        <el-table-column prop="description" label="摘要" min-width="140" />
        <el-table-column prop="related_ref" label="关联单号" width="140" />
        <el-table-column prop="create_user" label="操作人" width="80" />
      </el-table>
      <el-pagination
        v-model:current-page="accountTxnQuery.page"
        v-model:page-size="accountTxnQuery.pageSize"
        :total="accountTxnTotal"
        layout="total, sizes, prev, pager, next"
        style="margin-top: 12px;"
        @size-change="loadAccountTransactions"
        @current-change="loadAccountTransactions"
      />
    </el-dialog>

    <!-- 编辑账户对话框-->
    <el-dialog v-model="accountEditVisible" title="编辑账户信息" width="760px">
      <el-form :model="accountEditForm" label-width="100px">
        <el-form-item label="账户名称" required>
          <el-input v-model="accountEditForm.accountName" placeholder="输入账户名称" />
        </el-form-item>
        <el-form-item label="账户类型" required>
          <el-select v-model="accountEditForm.accountType" style="width: 100%">
            <el-option v-for="type in settlementAccountTypes" :key="type.value" :label="type.label" :value="type.value" />
          </el-select>
        </el-form-item>
        <el-form-item v-if="accountEditForm.accountType === 'SUPPLIER_REBATE'" label="厂商" required>
          <el-select v-model="accountEditForm.supplierId" placeholder="请选择厂商" filterable style="width: 100%">
            <el-option v-for="supplier in suppliers" :key="supplier.supplier_id" :label="supplier.name" :value="supplier.supplier_id" />
          </el-select>
        </el-form-item>
        <el-form-item label="开户行">
          <el-input v-model="accountEditForm.bankName" placeholder="输入开户行" />
        </el-form-item>
        <el-form-item label="账号">
          <el-input v-model="accountEditForm.accountNumber" placeholder="输入账号" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="accountEditVisible = false">取消</el-button>
        <el-button type="primary" @click="handleAccountEdit" :loading="accountEditLoading">保存</el-button>
      </template>
    </el-dialog>

    <!-- 记账对话框 -->
    <el-dialog v-model="accountTxnDialogVisible" title="记账" width="760px">
      <el-form :model="accountTxnForm" label-width="100px">
        <el-form-item label="结算账户" required>
          <el-select v-model="accountTxnForm.accountId" placeholder="请选择账户" style="width: 100%" filterable>
            <el-option v-for="a in settlementAccounts" :key="a.account_id" :label="`${a.account_name} - ${a.bank_name || ''}`" :value="a.account_id" />
          </el-select>
        </el-form-item>
        <el-form-item label="类型" required>
          <el-radio-group v-model="accountTxnForm.type">
            <el-radio value="income">入账（存入）</el-radio>
            <el-radio value="expense">出账（支出）</el-radio>
          </el-radio-group>
        </el-form-item>
        <el-form-item label="金额" required>
          <el-input v-model="accountTxnForm.amount" placeholder="请输入金额" type="number" />
        </el-form-item>
        <el-form-item label="摘要">
          <el-input v-model="accountTxnForm.description" placeholder="输入摘要" />
        </el-form-item>
        <el-form-item label="关联单号">
          <el-input v-model="accountTxnForm.relatedRef" placeholder="关联单号（可选）" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="accountTxnDialogVisible = false">取消</el-button>
        <el-button type="info" @click="saveAccountTxnDraft">保存草稿</el-button>
        <el-button type="primary" @click="handleAccountTxnSubmit" :loading="accountTxnLoading">确认</el-button>
      </template>
    </el-dialog>
    <el-dialog v-model="dailyAccountDialog" title="选择下账账户" width="1100px" :close-on-click-modal="false" :before-close="done => { if (!dailyAccountSubmitting) done() }">
      <el-alert title="请为未绑定账户的收款记录选择下账账户。已绑定的沿用原账户。" type="info" :closable="false" />
      <el-table :data="dailyAccountDetails" style="margin-top: 16px">
        <el-table-column prop="order_no" label="业务单号" min-width="170" />
        <el-table-column prop="payment_method" label="收款方式" width="110" />
        <el-table-column prop="amount" label="金额" width="100" />
        <el-table-column label="下账账户" min-width="200">
          <template #default="{ row }">
            <el-select v-model="dailyAccountChoices[row.detail_id]" placeholder="请选择账户" filterable :disabled="dailyAccountSubmitting">
              <el-option v-for="account in dailyAccountOptions" :key="account.account_id" :label="account.account_name" :value="account.account_id" />
            </el-select>
          </template>
        </el-table-column>
      </el-table>
      <el-empty v-if="!dailyAccountOptions.length" description="暂无有权限的可用资金账户，请先在结算账户管理中配置" />
      <template #footer>
        <el-button :disabled="dailyAccountSubmitting" @click="dailyAccountDialog = false">取消</el-button>
        <el-button type="primary" :loading="dailyAccountSubmitting" :disabled="!dailyAccountOptions.length" @click="confirmDailyAccounts">确认下账</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup>
import ExpenseProfitDeductionFields from '../components/ExpenseProfitDeductionFields.vue'
import ExpenseLineAttribution from '../components/ExpenseLineAttribution.vue'
import ExpensePaymentFields from '../components/ExpensePaymentFields.vue'
import { ref, reactive, computed, onMounted, nextTick, watch } from 'vue'
import InventoryResourceRights from '../components/InventoryResourceRights.vue'
import RebateSettlement from '../components/RebateSettlement.vue'
import ProductCostSupplement from '../components/ProductCostSupplement.vue'
import RebatePolicyDetail from '../components/RebatePolicyDetail.vue'
import RebatePostingOrders from '../components/RebatePostingOrders.vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import * as XLSX from 'xlsx'
import api from '../api'
import { employeeSelection } from '../utils/expenseRecipient.mjs'
import { formDraft } from '../utils/formDraft'
const workCopy = formDraft('expense')
import DocumentRemarkEditor from '../components/DocumentRemarkEditor.vue'
import FinanceBatchBar from '../components/FinanceBatchBar.vue'
import { saveDraft, loadDraft, clearDraft, cloneDraft } from '../utils/draft'
import { getRoleCode } from '../utils/user'
import PaymentManagement from './PaymentManagement.vue'
import ExpenseInvoiceDialog from '../components/ExpenseInvoiceDialog.vue'

const route = useRoute()
const router = useRouter()
const expenseView = computed(() => String(route.query.view || ''))
const setExpenseView = view => router.push({ path: '/finance/expense', query: view ? { view } : {} })
const activeTab = ref('daily')
const syncTabFromRoute = () => {
  activeTab.value = String(route.meta.tab || 'daily')
}
const FINANCE_EXPENSE_DRAFT_KEY = 'finance-expense-create'
const FINANCE_SETTLEMENT_DRAFT_KEY = 'finance-settlement-create'
const FINANCE_ACCOUNT_TXN_DRAFT_KEY = 'finance-account-transaction-create'
const stores = ref([])
const expenseAllocationStores = ref([])
const expenseLineStores = ref([])
const dailyDetails = ref([])
const dailyTotal = ref(0)
const dailyTotalAmount = ref(0)
const productCostTool = ref(null)
const canSupplementProductCost = ref(false)
const rebatePolicyDetail = ref(null)
const productEntryText = type => ({ sale: '销售结算', return: '退货调整', education: '教育20%返利', manufacturer: '厂家返利/价保', external: '外调费收入', external_return: '外调费退回' })[type] || type
const productSettlementData = ref([])
const productSettlementTotal = ref(0)
const productSettlementLoading = ref(false)
const productSettlementSummary = ref({
  productPricingAmount: 0,
  purchaseCostAmount: 0,
  grossProfitAmount: 0,
  costPendingAmount: 0,
  realizedPolicyIncomeAmount: 0,
  estimatedPolicyIncomeAmount: 0,
  realizedGrossProfitAmount: 0
})
const paymentMethods = ref([])
const paymentMethodFilter = ref('')
const settledFilter = ref('')
const settlementAccountFilter = ref('')
const dailyCustomerName = ref('')
const dailyCustomerOptions = ref([])
const dailyCustomerLoading = ref(false)
const dailyBusinessTypeFilter = ref('')
const settlementAccounts = ref([])
const selectedDetailIds = ref([])
const exportingList = ref('')
const detailTableRef = ref(null)
const subsidyReceivables = ref([])
const subsidyTotal = ref(0)
const subsidyTotalAmount = ref(0)
const subsidyLoading = ref(false)
const selectedSubsidyIds = ref([])
const selectedSubsidyRows = ref([])
const subsidyAccountRoutes = ref([])
const subsidyReceipts = ref([])
const subsidyAdjustments = ref([])
const subsidyReceiptDialogVisible = ref(false)
const currentChinaDate = () => new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10)
const manualSubsidyDialogVisible = ref(false)
const manualSubsidySubmitting = ref(false)
const manualSubsidyForm = reactive({
  statementDate:currentChinaDate(), storeId:'', unionpayOrderNo:'',
  customerName:'', paymentMethod:'国补POS-政策补贴应收', amount:0, remark:''
})
const unionpayBatchSettleDialogVisible = ref(false)
const unionpayBatchSettleText = ref('')
const unionpayBatchSettleSubmitting = ref(false)
const subsidyReceiptMode = ref('create')
const subsidyReceiptForm = reactive({
  receiptId:'', receiptDate:new Date().toISOString().slice(0,10), accountId:'',
  bankReference:'', amount:0, allocations:[], remark:''
})
const subsidyAllocationTotal = computed(() => subsidyReceiptForm.allocations.reduce((sum, row) => sum + Number(row.amount || 0), 0))
const subsidyAdjustmentDialogVisible = ref(false)
const subsidyAdjustmentForm = reactive({ detailId:'', orderNo:'', remaining:0, adjustmentType:'FEE', amount:0, financeCategory:'', reason:'' })
const subsidyOrderDetailVisible = ref(false)
const subsidyOrderDetailLoading = ref(false)
const subsidyOrderDetail = ref(null)
const expenseData = ref([])
const expenseTotal = ref(0)
const expenseAllocationVisible = ref(false)
const expenseAllocationSubmitting = ref(false)
const expenseAllocationExpense = ref(null)
const expenseAllocationRows = ref([{ staffId: '', amount: 0 }])
const expenseStaffOptions = ref([])
const expenseAllocationForm = reactive({ performanceMonth: '', reason: '' })
const financeRoles = String(getRoleCode() || '').split(',').map(role => role.trim().toLowerCase()).filter(Boolean)
const canManageExpenseAllocations = financeRoles.some(role => ['finance', 'admin', 'boss'].includes(role))

const expenseDialogVisible = ref(false)
const submitLoading = ref(false)
const payExpenseVisible = ref(false)
const payExpenseRow = ref(null)
const payExpenseMethod = ref('银行转账')
const payExpenseAccountId = ref('')
const payExpenseLoading = ref(false)
const payableDateRange = ref([])
const payableSupplierFilter = ref('')
const payableDistributorFilter = ref('')
const payableSourceFilter = ref('')
watch(() => route.query.source, source => { payableSourceFilter.value = source === 'reimbursement' ? source : '' }, { immediate: true })
const payableStatusFilter = ref('')
const payableSourceNoFilter = ref('')
const purchaseDetailVisible = ref(false)
const purchaseDetail = ref(null)
const payableExpenseDetailVisible = ref(false)
const payableExpenseDetailLoading = ref(false)
const payableExpenseDetail = ref(null)
const payableExpenseDetailTitle = ref('费用详情')
const payableTableRef = ref(null)
const selectedPayableRows = ref([])
const payableFilterSummary = ref({ totalCount: 0, totalAmount: 0 })
const distributorOptions = ref([
  { distributor_id: 'DIST001', name: '艾诺云' },
  { distributor_id: 'DIST002', name: '艾诺志兴' }
])

const toNumber = (value) => {
  const number = Number(value)
  return Number.isFinite(number) ? number : 0
}

const formatMoney = (value) => toNumber(value).toFixed(2)

const selectedDetailTotalAmount = computed(() => dailyDetails.value
  .filter(row => selectedDetailIds.value.includes(row.detail_id))
  .reduce((sum, row) => sum + toNumber(row.amount), 0))

const getPayableSourceText = (row) => {
  const sourceType = row?.source_type || 'purchase'
  if (sourceType === 'expense') return '费用'
  if (sourceType === 'reimbursement') return '报销'
  if (sourceType === 'purchase_adjustment') return '采购调整'
  if (sourceType === 'purchase_return') return '采购退库'
  return '采购'
}

const getPayableSourceTagType = (row) => {
  const sourceType = row?.source_type || 'purchase'
  return {
    purchase: 'info',
    purchase_adjustment: 'success',
    purchase_return: 'warning',
    expense: 'warning',
    reimbursement: 'danger'
}[sourceType] || 'info'
}

const getPayableTaxText = (status) => ({
  TAX_INCLUDED: '含税',
  UNTAXED: '未税',
  MIXED: '混合税务',
  UNKNOWN: '待补充'
}[String(status || '').toUpperCase()] || '待补充')

const getPayableTaxTagType = (status) => ({
  TAX_INCLUDED: 'success',
  UNTAXED: 'warning',
  MIXED: 'danger',
  UNKNOWN: 'info'
}[String(status || '').toUpperCase()] || 'info')

const getPayableStatusText = (status) => ({
  unpaid: '待结算',
  partial_settled: '部分结算',
  settling: '结算中',
  credit: '供应商待抵扣',
  offset: '已抵扣',
  paid: '已付款'
}[status] || '待付款')

const getPayableStatusTagType = (status) => ({
  unpaid: 'danger',
  partial_settled: 'warning',
  settling: 'warning',
  credit: 'warning',
  offset: 'success',
  paid: 'success'
}[status] || 'danger')

const getPayablePayeeName = (row) => row?.payee_name || row?.supplier_name || row?.expense_party || '-'

const hasPurchaseRebateDeduction = (request) => toNumber(request?.current_rebate_deduction ?? request?.rebate_deduction) > 0

const purchaseActualAmount = (request) => {
  const total = toNumber(request?.current_total_amount ?? request?.total_amount)
  const rebate = toNumber(request?.current_rebate_deduction ?? request?.rebate_deduction)
  if (request?.current_actual_total !== undefined && request?.current_actual_total !== null) {
    return toNumber(request.current_actual_total)
  }
  const actual = toNumber(request?.actual_total)
  if (actual > 0 || total === 0) return actual
  return Math.max(0, total - rebate)
}

const purchaseItemSubtotal = (item) => {
  const subtotal = toNumber(item?.subtotal)
  if (subtotal > 0) return subtotal
  return toNumber(item?.unit_price) * toNumber(item?.quantity)
}

const purchaseItemActualAmount = (item) => {
  return Math.max(0, purchaseItemSubtotal(item) - toNumber(item?.rebate_deduction))
}

const suppliers = ref([])
const payableData = ref([])
const payableTotal = ref(0)
const settlementDialogVisible = ref(false)
const settlementLoading = ref(false)
const settlementRebateBalance = ref(0)
const unpaidList = ref([])
const selectedPayables = ref([])
const settlementTableRef = ref(null)
const settlementSelectionLocked = ref(false)
const otherPaymentFileList = ref([])
const reimbursementSettlementData = ref([])
const reimbursementSettlementTotal = ref(0)
const reimbursementSettlementStatusFilter = ref('')
const reimbursementPaymentStatusFilter = ref('')
const settlementDetailVisible = ref(false)
const settlementDetail = ref(null)

// 返利上账
const rebateData = ref([])
const rebatePostingKey = ref(0)
const rebateTotal = ref(0)
const rebateSummary = ref([])
const rebateSummaryTotal = ref(0)
const rebateSupplierFilter = ref('')
const rebateTypeFilter = ref('')
const rebateEstimateData = ref([])
const rebateEstimateOrderFilter = ref('')
const rebateEstimateSupplierFilter = ref('')
const rebateEstimateStatusFilter = ref('')
const manufacturerPolicyData = ref([])
const manufacturerPolicySupplierFilter = ref('')
const manufacturerPolicyPnFilter = ref('')
const manufacturerPolicyDialogVisible = ref(false)
const manufacturerPolicyLoading = ref(false)
const manufacturerPolicyEditingId = ref('')
const manufacturerPriceData = ref([])
const manufacturerPriceSupplierFilter = ref('')
const manufacturerPricePnFilter = ref('')
const costAdjustmentData = ref([])
const costAdjustmentOrderFilter = ref('')
const costAdjustmentPnFilter = ref('')

const rebateQuery = reactive({
  page: 1,
  pageSize: 20
})

const manufacturerPolicyForm = reactive({
  supplierId: '',
  policyName: '',
  policyType: 'activity',
  pn: '',
  model: '',
  startDate: '',
  endDate: '',
  rebateCalculationType: 'fixed_amount',
  rebateAmount: 0,
  rebateRate: 0,
  affectSalesSettlementCost: true,
  costAdjustmentType: 'fixed_amount',
  costAdjustmentValue: 0,
  maxCostAdjustmentAmount: null,
  costAdjustmentRemark: '',
  remark: '',
  status: 1
})

const payableQuery = reactive({
  page: 1,
  pageSize: 20
})

const reimbursementSettlementQuery = reactive({
  page: 1,
  pageSize: 20
})

const settlementForm = reactive({
  supplierId: '',
  paymentAccountType: '',
  supplierAccountId: '',
  otherPaymentRemark: '',
  otherPaymentImage: '',
  rebateDeduction: 0,
  remark: ''
})

const accountList = ref([])
const accountTotal = ref(0)
const accountQuery = reactive({ page: 1, pageSize: 100 })
const accountDetailVisible = ref(false)
const accountDetailRow = ref(null)
const accountDetailBalance = ref(0)
const accountTransactions = ref([])
const accountTxnTotal = ref(0)
const accountTxnQuery = reactive({ page: 1, pageSize: 20 })
const accountTxnDialogVisible = ref(false)
const accountTxnLoading = ref(false)
const accountEditVisible = ref(false)
const accountEditLoading = ref(false)
const accountEditForm = reactive({
  accountId: '',
  accountName: '',
  accountType: 'FUND',
  supplierId: '',
  bankName: '',
  accountNumber: ''
})
const settlementAccountTypes = [
  { value: 'FUND', label: '资金账户' },
  { value: 'POLICY_RECEIVABLE', label: '政策补贴应收' },
  { value: 'CARE_CREDIT', label: 'Care可用金' },
  { value: 'SUPPLIER_REBATE', label: '返利账户' }
]
const accountTxnForm = reactive({
  accountId: '',
  type: 'income',
  amount: 0,
  description: '',
  relatedRef: ''
})

const queryParams = reactive({
  page: 1,
  pageSize: 20,
  date: '',
  storeId: ''
})

const subsidyQuery = reactive({
  page: 1,
  pageSize: 20,
  dateRange: [],
  storeId: '',
  settled: '',
  unionpayOrderNo: ''
})

const productSettlementQuery = reactive({
  page: 1,
  pageSize: 20,
  dateRange: [],
  storeId: '',
  entryType: '',
  status: '',
  keyword: '',
  sourceOrderNo: ''
})

const expenseStatusOptions = [
  { value: 'draft', label: '草稿' }, { value: 'pending', label: '待提交' },
  { value: 'pending_approval', label: '待审批' }, { value: 'approved', label: '已审批' },
  { value: 'pending_payment,processing', label: '待付款' }, { value: 'paid', label: '已付款' },
  { value: 'partial_reimbursement', label: '部分报销' }, { value: 'rejected', label: '已拒绝' },
  { value: 'withdrawn', label: '已撤回' }, { value: 'cancelled', label: '已撤销' }
]
const expenseQuery = reactive({
  page: 1,
  pageSize: 20,
})
const expenseSelected = ref([])
const expenseFilterDates = ref([])
const searchExpenseFilters = () => {
  expenseQuery.page=1
  expenseQuery.startDate=expenseFilterDates.value?.[0] || ''
  expenseQuery.endDate=expenseFilterDates.value?.[1] || ''
  loadExpenseData()
}
const resetExpenseFilters = () => {
  Object.assign(expenseQuery,{distributorId:'',creator:'',storeId:'',expenseType:'',startDate:'',endDate:'',keyword:'',status:''})
  expenseFilterDates.value=[];searchExpenseFilters()
}

const runListExport = async (key, label, exporter, params) => {
  exportingList.value = key
  try {
    await exporter(params)
    ElMessage.success(`${label}导出成功`)
  } catch (err) {
    ElMessage.error(err.response?.data?.message || `${label}导出失败`)
  } finally {
    exportingList.value = ''
  }
}

const buildDailyExportParams = () => ({
  ...(queryParams.dateRange?.length === 2 ? { startDate: queryParams.dateRange[0], endDate: queryParams.dateRange[1] } : {}),
  ...(queryParams.storeId ? { storeId: queryParams.storeId } : {}),
  ...(paymentMethodFilter.value ? { paymentMethod: paymentMethodFilter.value } : {}),
  ...(settledFilter.value !== '' ? { settled: settledFilter.value } : {}),
  ...(settlementAccountFilter.value ? { settlementAccountId: settlementAccountFilter.value } : {})
})

const buildSubsidyExportParams = () => ({
  ...(subsidyQuery.dateRange?.length === 2 ? { startDate: subsidyQuery.dateRange[0], endDate: subsidyQuery.dateRange[1] } : {}),
  ...(subsidyQuery.storeId ? { storeId: subsidyQuery.storeId } : {}),
  ...(subsidyQuery.settled !== '' ? { settled: subsidyQuery.settled } : {}),
  ...(subsidyQuery.unionpayOrderNo ? { unionpayOrderNo: subsidyQuery.unionpayOrderNo.trim() } : {})
})

const buildProductSettlementParams = () => ({
  ...(productSettlementQuery.dateRange?.length === 2 ? { startDate: productSettlementQuery.dateRange[0], endDate: productSettlementQuery.dateRange[1] } : {}),
  ...(productSettlementQuery.storeId ? { storeId: productSettlementQuery.storeId } : {}),
  ...(productSettlementQuery.entryType ? { entryType: productSettlementQuery.entryType } : {}),
  ...(productSettlementQuery.status ? { status: productSettlementQuery.status } : {}),
  ...(productSettlementQuery.keyword ? { keyword: productSettlementQuery.keyword } : {}),
  ...(productSettlementQuery.sourceOrderNo ? { sourceOrderNo: productSettlementQuery.sourceOrderNo } : {})
})

const handleExportDaily = () => runListExport('daily', '日结单', api.exportDailyDetails, buildDailyExportParams())
const handleExportSubsidy = () => runListExport('subsidy', '国补应收单', api.exportNationalSubsidyReceivables, buildSubsidyExportParams())
const handleExportProductSettlement = () => runListExport('product-settlement', '产品端毛利', api.exportProductSettlementOrders, buildProductSettlementParams())
const expenseViewParams = () => expenseView.value
  ? { scope: 'my', myPayments: '1', creator: '' }
  : { expenseOnly: '1' }
watch(expenseView, () => {
  expenseData.value = []
  expenseTotal.value = 0
  expenseQuery.page = 1
  if (route.path === '/finance/expense') loadExpenseData()
})
const handleExportExpense = () => runListExport('expense', expenseView.value ? '报销清单' : '费用清单', api.exportExpenseList, {
  ...expenseQuery, startDate: expenseFilterDates.value?.[0] || '', endDate: expenseFilterDates.value?.[1] || '', ...expenseViewParams()
})
const handleExportRebate = () => runListExport('rebate', '返利流水', api.exportRebateList, {
  ...(rebateSupplierFilter.value ? { supplierId: rebateSupplierFilter.value } : {}),
  ...(rebateTypeFilter.value ? { type: rebateTypeFilter.value } : {})
})
const buildPayableFilterParams = () => ({
  status: payableStatusFilter.value || 'unpaid',
  ...(payableDateRange.value?.length === 2 ? { startDate: payableDateRange.value[0], endDate: payableDateRange.value[1] } : {}),
  ...(payableSupplierFilter.value ? { supplierId: payableSupplierFilter.value } : {}),
  ...(payableDistributorFilter.value ? { distributorId: payableDistributorFilter.value } : {}),
  ...(payableSourceFilter.value ? { sourceType: payableSourceFilter.value } : {}),
  ...(payableSourceNoFilter.value.trim() ? { sourceNo: payableSourceNoFilter.value.trim() } : {})
})
const handleExportPayable = () => runListExport(
  'payable',
  '应付管理',
  api.exportPayableList,
  buildPayableFilterParams()
)
const handleExportReimbursementSettlement = () => runListExport('reimbursement-settlement', '报销结算单', api.exportSettlementList, {
  settlementType: 'reimbursement',
  ...(reimbursementSettlementStatusFilter.value ? { status: reimbursementSettlementStatusFilter.value } : {}),
  ...(reimbursementPaymentStatusFilter.value ? { paymentStatus: reimbursementPaymentStatusFilter.value } : {})
})

const expenseForm = reactive({
  applicantStaffId: '',
  expenseId: '',
  status: '',
  expenseTypeId: '',
  expenseItems: [{ expenseTypeId: '', amount: 0, remark: '' }],
  storeId: '',
  prepaidExpenseAccountId: '',
  amount: 0,
  expenseParty: '',
  expenseDate: new Date().toISOString().slice(0, 10),
  accountingMonth: new Date().toISOString().slice(0, 7),
  amortizationRange: null,
  affectsStoreProfit: true,
  paymentMethod: 'CORPORATE',
  profitDeduction: {performanceMonth:'',method:'MANUAL',allocations:[]},
  recipient: {}, attachmentUrls: [],
  attributionType: 'STORE',
  attributionMethod: 'AVERAGE',
  allocationStoreIds: [],
  allocationAmounts: {},
  companyTargetType: 'store',
  companyTargetId: '',
  rebateSupplierId: '',
  invoiceType: '',
  invoiceNo: '',
  remark: ''
})

const expenseAttributionOnly = ref(false)
const expensePrepaidAccounts = ref([])
watch(() => [expenseForm.storeId, expenseDialogVisible.value], async ([storeId, opened], _, cleanup) => {
  let active = true
  cleanup(() => { active = false })
  expensePrepaidAccounts.value = []
  if (!opened || !storeId) return
  try {
    const { data } = await api.getFreightAccountOptions(storeId)
    if (active) expensePrepaidAccounts.value = data || []
  } catch {
    if (active) ElMessage.error('无法加载快递预付账户')
  }
})
const personalExpense = computed(() => !!expenseView.value && !expenseAttributionOnly.value)
const applicant = ref(''), submissionMonth = ref(''), otherClaimStores = ref([])
const advancePayees = ref([])
const applicantStaffId = ref('')
const employeePicker = computed(() => employeeSelection(expenseForm,
  { staffId: applicantStaffId.value, name: applicant.value }, advancePayees.value))
function chooseAdvanceEmployee(id) {
  if (id === employeePicker.value.defaultKey) {
    expenseForm.recipient = { mode: 'EMPLOYEE' }
    return
  }
  const person = advancePayees.value.find(item => item.staffId === id)
  expenseForm.recipient = person ? { mode: 'EMPLOYEE', staffId: id, payeeName: person.name } : { mode: 'EMPLOYEE' }
}
const claimant = computed(() => expenseForm.applicantName || applicant.value)
const legacyAttribution = ref(false)
let optionsSequence = 0
watch(() => [expenseForm.storeId, expenseDialogVisible.value], async ([storeId, opened]) => {
  const seq = ++optionsSequence
  otherClaimStores.value = []
  advancePayees.value = []
  if (!opened) return
  try {
    const { data } = await api.getExpenseFormOptions({ storeId, advancePayees: '1' })
    if (seq !== optionsSequence) return
    advancePayees.value = data.advancePayees || []
    applicantStaffId.value = data.applicantStaffId || ''
    applicant.value = data.applicantName
    submissionMonth.value = data.submissionMonth
    if (storeId) otherClaimStores.value = data.lineAllocationStores
  } catch { ElMessage.error('无法加载申请人或分摊门店，请重试') }
})
function changeExpensePayment() {
  if (!['CORPORATE', 'CORPORATE_OTHER'].includes(expenseForm.paymentMethod)) expenseForm.prepaidExpenseAccountId = ''
  expenseForm.recipient = {}
  expenseForm.expenseParty = ''
}
function resetLineStores() {
  expenseForm.prepaidExpenseAccountId = ''
  if (expenseForm.recipient.staffId) expenseForm.recipient = {}
  if (!personalExpense.value) return
  for (const item of expenseForm.expenseItems) {
    if (item.attribution) item.attribution.storeIds = [String(expenseForm.storeId)]
  }
}
function changeExpenseDay(day) {
  if (!personalExpense.value || !day) return
  expenseForm.accountingMonth = day.slice(0,7)
}
watch(() => expenseForm.accountingMonth, (value, old) => {
  if (!personalExpense.value || !expenseDialogVisible.value || !old || !value) return
  for (const { attribution: a } of expenseForm.expenseItems) {
    if (a && a.startMonth === old && a.endMonth === old) a.startMonth = a.endMonth = value
  }
}, { flush: 'sync' })
const currentDistributorId = computed(() => stores.value.find(item => item.store_id === expenseForm.storeId)?.distributor_id || '')
const currentDistributorName = computed(() => {
  const store = stores.value.find(item => item.store_id === expenseForm.storeId)
  return store?.distributor_name || currentDistributorId.value || '当前经销商'
})

const expenseTypeOptions = ref([])
const expenseItemsTotal = ref(null)
const expenseTotalLabel = ref('请填写费用明细')
const expenseRegionName = computed(() => {
  const store = stores.value.find(item => String(item.store_id) === String(expenseForm.storeId))
  return store?.region_name || store?.regionName || store?.Region?.name || ''
})
let expensePreviewSequence = 0
watch(() => expenseForm.expenseItems.map(item => [item.expenseTypeId, item.amount]), async () => {
  const sequence = ++expensePreviewSequence
  expenseItemsTotal.value = null
  if (!expenseForm.expenseItems.length || expenseForm.expenseItems.some(item => !item.expenseTypeId || !(Number(item.amount) > 0))) {
    expenseTotalLabel.value = '请填写费用明细'
    return
  }
  expenseTotalLabel.value = '汇总中…'
  try {
    const result = await api.previewExpenseItems({ expenseItems: expenseForm.expenseItems })
    if (sequence !== expensePreviewSequence) return
    if (result.code !== 0 || !Number.isFinite(Number(result.data?.amount))) throw new Error(result.message || '汇总失败')
    expenseItemsTotal.value = Number(result.data.amount)
    expenseTotalLabel.value = '¥' + formatMoney(result.data.amount)
  } catch (error) {
    if (sequence === expensePreviewSequence) expenseTotalLabel.value = error.message || '汇总不可用，请重试'
  }
}, { deep: true })

const selectedPayableIds = computed(() => [...new Set(selectedPayables.value.map(p => p.payable_id))])

const getPayableRemainingAmount = (row) => {
  if (row?.remaining_amount !== undefined && row?.remaining_amount !== null) return toNumber(row.remaining_amount)
  return Math.max(0, toNumber(row?.total_amount) - toNumber(row?.settled_amount))
}

const selectedPayableTotalAmount = computed(() => {
  return selectedPayableRows.value.reduce((sum, row) => sum + getPayableRemainingAmount(row), 0)
})

const settlementLineAmount = (row) => {
  return Number(row.settle_amount || 0)
}

const settlementTotalAmount = computed(() => {
  return selectedPayables.value.reduce((sum, row) => sum + settlementLineAmount(row), 0).toFixed(2)
})

const settlementCashAmount = computed(() => Math.max(0, Number(settlementTotalAmount.value) - Number(settlementForm.rebateDeduction || 0)).toFixed(2))

const formatSettlementAccountOption = (account) => {
  return `${account.account_name || '-'}（余额：¥${Number(account.balance || 0).toFixed(2)}）`
}

const effectiveSettlementSupplierId = computed(() => {
  if (settlementForm.supplierId) return settlementForm.supplierId
  const supplierIds = [...new Set(selectedPayables.value.map(p => p.supplier_id).filter(Boolean))]
  return supplierIds.length === 1 ? supplierIds[0] : ''
})

const currentSupplierPaymentAccounts = computed(() => {
  const supplier = suppliers.value.find(s => s.supplier_id === effectiveSettlementSupplierId.value)
  const accounts = supplier?.paymentAccounts || supplier?.SupplierPaymentAccounts || []
  return accounts
    .map(account => ({
      accountId: account.accountId || account.account_id || '',
      companyName: account.companyName || account.company_name || '',
      taxNo: account.taxNo || account.tax_no || '',
      bankName: account.bankName || account.bank_name || '',
      accountNumber: account.accountNumber || account.account_number || '',
      remark: account.remark || ''
    }))
    .filter(account => account.accountId)
})

const formatSupplierAccountLabel = (account) => {
  const company = account.companyName || '未填写公司'
  const bank = account.bankName || '未填写开户行'
  const accountNo = account.accountNumber || '未填写账号'
  return `${company} / ${bank} / ${accountNo}`
}

const getCounterpartyInfo = (row) => row?.counterparty_payment_info || row?.supplier_account_snapshot_parsed || {}
const getCounterpartyCompany = (row) => {
  const info = getCounterpartyInfo(row)
  return info.companyName || row?.payee_name || row?.supplier_name || '-'
}
const getCounterpartyBank = (row) => getCounterpartyInfo(row).bankName || '-'
const getCounterpartyAccount = (row) => getCounterpartyInfo(row).accountNumber || '-'
const getCounterpartyTaxNo = (row) => getCounterpartyInfo(row).taxNo || '-'
const getCounterpartyRemark = (row) => {
  const info = getCounterpartyInfo(row)
  return info.remark || row?.other_payment_remark || '-'
}

const getSettlementStatusText = (status) => {
  const map = {
    draft: '草稿',
    pending_approval: '待审批',
    confirmed: '待付款',
    voided: '已作废',
    unpaid: '草稿',
    paid: '待付款',
    cancelled: '已作废'
  }
  return map[status] || status || '-'
}

const getSettlementStatusTagType = (status) => {
  const map = {
    draft: 'info',
    pending_approval: 'warning',
    confirmed: 'warning',
    voided: 'danger',
    unpaid: 'info',
    paid: 'warning',
    cancelled: 'danger'
  }
  return map[status] || 'info'
}

const getPaymentStatusText = (status) => {
  const map = {
    unpaid: '未付款',
    partial_paid: '部分付款',
    paid: '已付款'
  }
  return map[status] || status || '未付款'
}

const getPaymentStatusTagType = (status) => {
  const map = {
    unpaid: 'info',
    partial_paid: 'warning',
    paid: 'success'
  }
  return map[status] || 'info'
}

const resetPaymentAccountFields = () => {
  settlementForm.paymentAccountType = ''
  settlementForm.supplierAccountId = ''
  settlementForm.otherPaymentRemark = ''
  settlementForm.otherPaymentImage = ''
  settlementForm.rebateDeduction = 0
  otherPaymentFileList.value = []
}

onMounted(() => {
  api.getExpenseFormOptions().then(response => { expenseAllocationStores.value = response.data?.allocationStores || []; expenseLineStores.value = response.data?.lineAllocationStores || [] }).catch(() => {})
  syncTabFromRoute()
  loadStores()
  loadPaymentMethods()
  loadSettlementAccounts()
  loadDailyData()
  loadProductSettlementData()
  loadSubsidyReceivables()
  loadSubsidyAuxiliary()
  loadExpenseData()
  loadExpenseTypes()
  loadPayableData()
  loadPayableDistributors()
  loadSuppliers()
  loadReimbursementSettlementData()
  loadRebateList()
  loadRebateSummary()
  loadRebateEstimates()
  loadManufacturerPolicies()
  loadManufacturerPrices()
  loadCostAdjustments()
  loadAccountList()
})

onMounted(async () => {
  const id=String(route.query.expenseId || '')
  if (!id) return
  try { const res=await api.getExpenseDetail(id); if(res.code===0) handleEditExpense(res.data) }
  catch(error) { ElMessage.error(error.response?.data?.message || '加载报销草稿失败') }
})
watch(() => route.path, syncTabFromRoute)
watch(() => route.query.source, () => {
  if (route.path === '/finance/payable') onPayableFilterChange()
})

// ==============================================
// 日结单 - 逐条清单
// ==============================================
const loadDailyData = async () => {
  try {
    const params = {
      page: queryParams.page,
      pageSize: queryParams.pageSize
    }
    if (queryParams.dateRange && queryParams.dateRange.length === 2) {
      params.startDate = queryParams.dateRange[0]
      params.endDate = queryParams.dateRange[1]
    }
    if (queryParams.storeId) params.storeId = queryParams.storeId
    if (paymentMethodFilter.value) params.paymentMethod = paymentMethodFilter.value
    if (settledFilter.value !== '') params.settled = settledFilter.value
    if (settlementAccountFilter.value) params.settlementAccountId = settlementAccountFilter.value
    if (dailyCustomerName.value) params.customerName = dailyCustomerName.value
    if (dailyBusinessTypeFilter.value) params.businessType = dailyBusinessTypeFilter.value

    const res = await api.getDailyDetails(params)
    if (res.code === 0) {
      dailyDetails.value = res.data?.list || []
      dailyTotal.value = res.data?.pagination?.total || res.data?.total || 0
      dailyTotalAmount.value = res.data?.totalAmount || 0
    }
    selectedDetailIds.value = []
  } catch (err) { ElMessage.error('加载日结清单失败') }
}

const searchDailyCustomers = async keyword => {
  if (!keyword) { dailyCustomerOptions.value = []; return }
  dailyCustomerLoading.value = true
  try {
    const params = { page: 1, pageSize: 100, customerName: keyword }
    if (queryParams.dateRange?.length === 2) {
      params.startDate = queryParams.dateRange[0]
      params.endDate = queryParams.dateRange[1]
    }
    if (queryParams.storeId) params.storeId = queryParams.storeId
    const res = await api.getDailyDetails(params)
    dailyCustomerOptions.value = [...new Set((res.data?.list || []).map(row => row.customer_name).filter(Boolean))]
  } finally { dailyCustomerLoading.value = false }
}

const loadProductSettlementData = async () => {
  productSettlementLoading.value = true
  try {
    const res = await api.getProductSettlementOrders({
      page: productSettlementQuery.page,
      pageSize: productSettlementQuery.pageSize,
      ...buildProductSettlementParams()
    })
    if (res.code === 0) {
      productSettlementData.value = res.data?.items || res.data?.list || []
      canSupplementProductCost.value = res.data?.canSupplementCost === true
      productSettlementTotal.value = Number(res.data?.total || res.data?.pagination?.total || 0)
      productSettlementSummary.value = {
        externalFeeAmount: Number(res.data?.summary?.externalFeeAmount || 0),
        productExpenseAmount: Number(res.data?.summary?.productExpenseAmount || 0),
        productOperatingProfit: res.data?.summary?.productOperatingProfit ?? null,
        expenseScopeNote: res.data?.summary?.expenseScopeNote || '',
        productPricingAmount: Number(res.data?.summary?.productPricingAmount || 0),
        purchaseCostAmount: Number(res.data?.summary?.purchaseCostAmount || 0),
        grossProfitAmount: Number(res.data?.summary?.grossProfitAmount || 0),
        costPendingAmount: Number(res.data?.summary?.costPendingAmount || 0),
        realizedPolicyIncomeAmount: Number(res.data?.summary?.realizedPolicyIncomeAmount || 0),
        estimatedPolicyIncomeAmount: Number(res.data?.summary?.estimatedPolicyIncomeAmount || 0),
        realizedGrossProfitAmount: Number(res.data?.summary?.realizedGrossProfitAmount || 0)
      }
    }
  } catch (err) {
    ElMessage.error(err.response?.data?.message || '加载产品端毛利清单失败')
  } finally {
    productSettlementLoading.value = false
  }
}

const onDetailSelectionChange = (val) => {
  selectedDetailIds.value = val.map(d => d.detail_id)
}

const dailyBusinessTypeText = value => value === 'deposit_receipt' ? '定金收款' : '销售收款'

const subsidyPaymentType = value => String(value || '').replace(/-政策补贴应收$/, '')

const loadSubsidyReceivables = async () => {
  subsidyLoading.value = true
  try {
    const params = {
      page: subsidyQuery.page,
      pageSize: subsidyQuery.pageSize
    }
    if (subsidyQuery.dateRange?.length === 2) {
      params.startDate = subsidyQuery.dateRange[0]
      params.endDate = subsidyQuery.dateRange[1]
    }
    if (subsidyQuery.storeId) params.storeId = subsidyQuery.storeId
    if (subsidyQuery.settled !== '') params.settled = subsidyQuery.settled
    if (subsidyQuery.unionpayOrderNo) params.unionpayOrderNo = subsidyQuery.unionpayOrderNo.trim()
    const res = await api.getNationalSubsidyReceivables(params)
    if (res.code === 0) {
      subsidyReceivables.value = res.data?.list || []
      subsidyTotal.value = res.data?.pagination?.total || res.data?.total || 0
      subsidyTotalAmount.value = Number(res.data?.totalAmount || 0)
    }
    selectedSubsidyIds.value = []
    selectedSubsidyRows.value = []
  } catch (err) {
    ElMessage.error(err.response?.data?.message || '加载国补应收单失败')
  } finally {
    subsidyLoading.value = false
  }
}

const onSubsidySelectionChange = rows => {
  selectedSubsidyRows.value = rows
  selectedSubsidyIds.value = rows.map(row => row.detail_id)
}

const openManualSubsidyDialog = () => {
  Object.assign(manualSubsidyForm, {
    statementDate:currentChinaDate(),
    storeId:subsidyQuery.storeId || '', unionpayOrderNo:'', customerName:'',
    paymentMethod:'国补POS-政策补贴应收', amount:0, remark:''
  })
  manualSubsidyDialogVisible.value = true
}

const submitManualSubsidy = async () => {
  if (!manualSubsidyForm.statementDate || !manualSubsidyForm.storeId || !manualSubsidyForm.unionpayOrderNo.trim()) {
    return ElMessage.warning('请填写应收日期、门店和云闪付订单号')
  }
  if (!manualSubsidyForm.paymentMethod.trim() || Number(manualSubsidyForm.amount || 0) <= 0) {
    return ElMessage.warning('请填写国补类型和正确的应收金额')
  }
  manualSubsidySubmitting.value = true
  try {
    await api.createManualNationalSubsidyReceivable({ ...manualSubsidyForm })
    ElMessage.success('国补数据登记成功')
    manualSubsidyDialogVisible.value = false
    await loadSubsidyReceivables()
  } catch (err) {
    ElMessage.error(err.response?.data?.message || err.message || '国补数据登记失败')
  } finally {
    manualSubsidySubmitting.value = false
  }
}

const parseUnionpayOrderNos = value => [...new Set(String(value || '').split(/[\s,，;；]+/).map(item => item.trim()).filter(Boolean))]

const openSnBatchSettleDialog = () => {
  unionpayBatchSettleText.value = ''
  unionpayBatchSettleDialogVisible.value = true
}

const submitUnionpayBatchSettle = async () => {
  const snCodes = parseUnionpayOrderNos(unionpayBatchSettleText.value)
  if (!snCodes.length) return ElMessage.warning('请至少填写一个SN')
  try {
    await ElMessageBox.confirm(`确认按 ${snCodes.length} 个SN批量下账？`, '批量下账确认', { type:'warning' })
  } catch (_) { return }
  unionpayBatchSettleSubmitting.value = true
  try {
    const res = await api.settleNationalSubsidyReceivables({ snCodes })
    ElMessage.success(res.message || '批量下账成功')
    unionpayBatchSettleDialogVisible.value = false
    await Promise.all([loadSubsidyReceivables(), loadAccountList()])
  } catch (err) {
    ElMessage.error(err.response?.data?.message || err.message || '批量下账失败')
  } finally {
    unionpayBatchSettleSubmitting.value = false
  }
}

const openSubsidyOrderDetail = async row => {
  if (row?.source_type === 'manual') return ElMessage.info('该记录为手工登记数据，没有关联销售订单')
  if (!row?.order_id) return ElMessage.warning('该国补应收单未关联销售订单')
  subsidyOrderDetailVisible.value = true
  subsidyOrderDetailLoading.value = true
  subsidyOrderDetail.value = null
  try {
    const res = await api.getSalesDetail(row.order_id)
    const detail = res.data?.order_id ? res.data : (res.data || res)
    if (!detail?.order_id) throw new Error(res.message || '订单详情为空')
    subsidyOrderDetail.value = detail
  } catch (err) {
    subsidyOrderDetailVisible.value = false
    ElMessage.error(err.response?.data?.message || err.message || '加载订单详情失败')
  } finally {
    subsidyOrderDetailLoading.value = false
  }
}

const loadSubsidyAuxiliary = async () => {
  try {
    const [routeRes, receiptRes, adjustmentRes] = await Promise.all([
      api.getSubsidyAccountRoutes(),
      api.getSubsidyReceipts({ page:1, pageSize:50 }),
      api.getSubsidyAdjustments({ status:'', page:1, pageSize:50 })
    ])
    subsidyAccountRoutes.value = routeRes.data || []
    subsidyReceipts.value = receiptRes.data?.list || []
    subsidyAdjustments.value = adjustmentRes.data?.list || []
  } catch (err) {
    ElMessage.error(err.response?.data?.message || '加载国补到账数据失败')
  }
}

const buildSubsidyAllocations = rows => rows.map(row => ({
  detailId:row.detail_id,
  orderNo:row.order_no,
  remaining:Number(row.remaining_amount || 0),
  amount:Number(row.remaining_amount || 0)
}))

const openSubsidyReceiptDialog = async rows => {
  if (!rows?.length) return ElMessage.warning('请选择国补应收单')
  const regionIds = [...new Set(rows.map(row => row.region_id).filter(Boolean))]
  if (regionIds.length !== 1) return ElMessage.warning('一次到账只能核销同一区域的应收单')
  await loadSubsidyAuxiliary()
  const route = subsidyAccountRoutes.value.find(item => item.region_id === regionIds[0])
  if (!route?.account_id) return ElMessage.warning('该区域尚未配置国补实际到账账户')
  Object.assign(subsidyReceiptForm, {
    receiptId:'',
    receiptDate:new Date().toISOString().slice(0,10),
    accountId:route.account_id,
    bankReference:'',
    amount:rows.reduce((sum,row)=>sum+Number(row.remaining_amount||0),0),
    allocations:buildSubsidyAllocations(rows),
    remark:''
  })
  subsidyReceiptMode.value='create'
  subsidyReceiptDialogVisible.value=true
}

const openExistingReceiptAllocation = row => {
  const selected = selectedSubsidyRows.value
  if (!selected.length) return ElMessage.warning('请先在上方选择需要核销的应收单')
  if (selected.some(item => item.region_id !== row.region_id)) return ElMessage.warning('到账单与应收单区域不一致')
  Object.assign(subsidyReceiptForm, {
    receiptId:row.receipt_id, accountId:row.account_id, amount:Number(row.unallocated_amount||0),
    allocations:buildSubsidyAllocations(selected), remark:''
  })
  let available=Number(row.unallocated_amount||0)
  subsidyReceiptForm.allocations.forEach(item=>{item.amount=Math.min(item.remaining,available);available-=item.amount})
  subsidyReceiptMode.value='allocate'
  subsidyReceiptDialogVisible.value=true
}

const submitSubsidyReceipt = async () => {
  const allocations=subsidyReceiptForm.allocations
    .filter(row=>Number(row.amount)>0)
    .map(row=>({detailId:row.detailId,amount:Number(row.amount)}))
  if(!allocations.length)return ElMessage.warning('请填写本次核销金额')
  try{
    if(subsidyReceiptMode.value==='create'){
      await api.createSubsidyReceipt({
        receiptDate:subsidyReceiptForm.receiptDate,accountId:subsidyReceiptForm.accountId,
        bankReference:subsidyReceiptForm.bankReference,amount:subsidyReceiptForm.amount,
        allocations,remark:subsidyReceiptForm.remark
      })
    }else{
      await api.allocateSubsidyReceipt(subsidyReceiptForm.receiptId,{allocations})
    }
    ElMessage.success(subsidyReceiptMode.value==='create'?'到账登记成功':'核销成功')
    subsidyReceiptDialogVisible.value=false
    await Promise.all([loadSubsidyReceivables(),loadSubsidyAuxiliary(),loadDailyData(),loadAccountList()])
  }catch(err){ElMessage.error(err.response?.data?.message||'操作失败')}
}

const refundSubsidyReceipt = async row => {
  try{
    const {value}=await ElMessageBox.prompt(`可退款未分配金额 ¥${formatMoney(row.unallocated_amount)}`,'登记退款',{inputPattern:/^\d+(\.\d{1,2})?$/,inputErrorMessage:'请输入正确金额'})
    await api.refundSubsidyReceipt(row.receipt_id,{amount:Number(value)})
    ElMessage.success('退款登记成功')
    await Promise.all([loadSubsidyAuxiliary(),loadAccountList()])
  }catch(err){if(err!=='cancel'&&err!=='close')ElMessage.error(err.response?.data?.message||'退款失败')}
}

const reverseSubsidyReceipt = async row => {
  try{
    const {value}=await ElMessageBox.prompt('冲销将反向恢复应收并冲回银行账户流水，请填写原因','冲销国补到账',{inputPattern:/\S+/,inputErrorMessage:'请填写冲销原因'})
    await api.reverseSubsidyReceipt(row.receipt_id,{reason:value})
    ElMessage.success('到账单已冲销')
    await Promise.all([loadSubsidyReceivables(),loadSubsidyAuxiliary(),loadDailyData(),loadAccountList()])
  }catch(err){if(err!=='cancel'&&err!=='close')ElMessage.error(err.response?.data?.message||'冲销失败')}
}

const openSubsidyAdjustmentDialog = row => {
  Object.assign(subsidyAdjustmentForm,{detailId:row.detail_id,orderNo:row.order_no,remaining:Number(row.remaining_amount||0),adjustmentType:'FEE',amount:Number(row.remaining_amount||0),financeCategory:'',reason:''})
  subsidyAdjustmentDialogVisible.value=true
}

const submitSubsidyAdjustment = async () => {
  if(!subsidyAdjustmentForm.financeCategory.trim())return ElMessage.warning('请填写财务处理科目')
  if(!subsidyAdjustmentForm.reason.trim())return ElMessage.warning('请填写差额原因')
  try{
    await api.submitSubsidyAdjustment({
      detailId:subsidyAdjustmentForm.detailId,adjustmentType:subsidyAdjustmentForm.adjustmentType,
      amount:subsidyAdjustmentForm.amount,financeCategory:subsidyAdjustmentForm.financeCategory,reason:subsidyAdjustmentForm.reason
    })
    ElMessage.success('差额审批已提交')
    subsidyAdjustmentDialogVisible.value=false
    await loadSubsidyAuxiliary()
  }catch(err){ElMessage.error(err.response?.data?.message||'提交失败')}
}

const reviewSubsidyAdjustment = async (row,action) => {
  try{
    const {value}=await ElMessageBox.prompt(action==='approve'?'确认通过该差额？':'请输入拒绝原因',action==='approve'?'差额审批通过':'差额审批拒绝')
    await api.reviewSubsidyAdjustment(row.adjustment_id,{action,comment:value||''})
    ElMessage.success('审批完成')
    await Promise.all([loadSubsidyReceivables(),loadSubsidyAuxiliary(),loadDailyData()])
  }catch(err){if(err!=='cancel'&&err!=='close')ElMessage.error(err.response?.data?.message||'审批失败')}
}

const reverseSubsidyAdjustment = async row => {
  try{
    const {value}=await ElMessageBox.prompt('冲销后将恢复对应剩余应收，请填写原因','冲销国补差额',{inputPattern:/\S+/,inputErrorMessage:'请填写冲销原因'})
    await api.reverseSubsidyAdjustment(row.adjustment_id,{reason:value})
    ElMessage.success('差额已冲销')
    await Promise.all([loadSubsidyReceivables(),loadSubsidyAuxiliary(),loadDailyData()])
  }catch(err){if(err!=='cancel'&&err!=='close')ElMessage.error(err.response?.data?.message||'冲销失败')}
}

const dailyAccountDialog = ref(false)
const dailyAccountSubmitting = ref(false)
const dailyAccountRequest = ref([])
const dailyAccountDetails = ref([])
const dailyAccountOptions = ref([])
const dailyAccountChoices = reactive({})
const submitDailySettlement = async (detailIds, accounts = {}) => {
  const res = await api.batchSettle({ detailIds, settlementAccounts: accounts })
  if (res.code !== 0) throw new Error(res.message || '下账失败')
  if (res.data?.requiresAccountSelection) {
    dailyAccountRequest.value = [...detailIds]
    dailyAccountDetails.value = res.data.details
    dailyAccountOptions.value = res.data.accounts
    Object.keys(dailyAccountChoices).forEach(key => delete dailyAccountChoices[key])
    dailyAccountDialog.value = true
    return
  }
  dailyAccountDialog.value = false
  ElMessage.success(res.message || '下账成功')
  await loadDailyData()
}
const confirmDailyAccounts = async () => {
  if (dailyAccountDetails.value.some(row => !dailyAccountChoices[row.detail_id])) {
    ElMessage.warning('请为每笔未绑定记录选择下账账户')
    return
  }
  dailyAccountSubmitting.value = true
  try {
    await submitDailySettlement(dailyAccountRequest.value, { ...dailyAccountChoices })
  } catch (err) {
    ElMessage.error(err.response?.data?.message || err.message || '下账失败')
  } finally {
    dailyAccountSubmitting.value = false
  }
}

const handleSettleDetail = async (row) => {
  try {
    await ElMessageBox.confirm(
      `确认将订单 ${row.order_no} 的 ¥${row.amount}（${row.payment_method}）下账到 ${row.settlementAccount?.account_name || '未绑定账号'}？`,
      '下账确认',
      { type: 'warning', confirmButtonText: '确认下账' }
    )
    await submitDailySettlement([row.detail_id])
  } catch (err) {
    if (err !== 'cancel') ElMessage.error(err.response?.data?.message || err.message || '下账失败')
  }
}

const openBatchSettleDialog = async () => {
  if (selectedDetailIds.value.length === 0) {
    ElMessage.warning('请选择要下账的记录')
    return
  }
  const selectedCount = selectedDetailIds.value.length
  const selectedTotalAmount = selectedDetailTotalAmount.value
  try {
    await ElMessageBox.confirm(
      `确认将选中的 ${selectedCount} 笔记录批量下账，总金额：¥${formatMoney(selectedTotalAmount)}？`,
      '批量下账确认',
      { type: 'warning', confirmButtonText: '确认下账' }
    )
    await submitDailySettlement(selectedDetailIds.value)
  } catch (err) {
    if (err !== 'cancel') ElMessage.error(err.response?.data?.message || err.message || '批量下账失败')
  }
}

const formatDateTime = (time) => {
  if (!time) return '-'
  const d = new Date(time)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  const h = String(d.getHours()).padStart(2, '0')
  const min = String(d.getMinutes()).padStart(2, '0')
  const s = String(d.getSeconds()).padStart(2, '0')
  return `${y}-${m}-${day} ${h}:${min}:${s}`
}

let expenseRequestSequence = 0
const loadExpenseData = async () => {
  const sequence = ++expenseRequestSequence
  expenseSelected.value=[]
  try {
    if(!expenseTypeOptions.value.length) await loadExpenseTypes()
    const params = { ...expenseQuery, ...expenseViewParams() }
    const res = await api.getExpenseList(params)
    if (sequence !== expenseRequestSequence) return
    if (res.code === 0) {
      expenseData.value = res.data?.list || []
      expenseTotal.value = res.data?.pagination?.total || res.data?.total || 0
    }
  } catch (err) {
    ElMessage.error('加载数据失败')
  }
}

const loadExpenseTypes = async () => {
  try {
    const res = await api.getExpenseTypes()
    if (res.code === 0) expenseTypeOptions.value = res.data || []
  } catch (err) {
    console.error('Failed to load expense types')
  }
}

const expenseInvoiceDialog = ref(null)
const handleSubmitExpense = async (row) => {
  if (!row.invoice_type_choice) {
    expenseInvoiceDialog.value.open({
      heading: '选择发票类型并提交报销',
      requireReason: false,
      onSave: async ({ invoiceType }) => {
        const result = await api.submitExpense(row.expense_id, { invoiceType })
        if (result.code === 0) await loadExpenseData()
        return result
      }
    })
    return
  }
  try {
    await ElMessageBox.confirm(
      `确认将费用[${row.expense_no}] ¥${row.amount} 提交报销？`,
      '报销确认',
      { confirmButtonText: '确认报销', cancelButtonText: '取消', type: 'warning' }
    )
    const res = await api.submitExpense(row.expense_id)
    if (res.code === 0) {
      ElMessage.success(res.message || '报销申请已提交')
      loadExpenseData()
    } else {
      ElMessage.error(res.message || '操作失败')
    }
  } catch (err) {
    if (err !== 'cancel') ElMessage.error('操作失败')
  }
}

const handleWithdrawExpense = async (row) => {
  try {
    await ElMessageBox.confirm(`撤回费用单 ${row.expense_no} 后，审批将终止；修改后可重新提交。确认撤回？`, '撤回费用申请', { type: 'warning', confirmButtonText: '确认撤回', cancelButtonText: '取消' })
    const res = await api.withdrawExpense(row.expense_id)
    ElMessage.success(res.message || '费用申请已撤回')
    await loadExpenseData()
  } catch (err) {
    if (err !== 'cancel' && err !== 'close') ElMessage.error(err.response?.data?.message || '撤回失败')
  }
}

const formatQuantity = (value) => {
  const number = Number(value)
  if (!Number.isFinite(number)) return '-'
  return String(number).replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1')
}

const formatQuantityInput = (value) => formatQuantity(value)
const parseQuantityInput = (value) => {
  const number = Number(value)
  return Number.isFinite(number) ? number : 0
}

const handleEditExpense = async (row) => {
  if (row.status === 'draft') {
    try {
      const res = await api.getExpenseDetail(row.expense_id)
      if (res.code !== 0 || res.data?.status !== 'draft') return ElMessage.warning('单据状态已变化，请刷新列表')
      row = res.data
    } catch { return ElMessage.error('获取费用草稿失败') }
  }
  resetForm()
  expenseAttributionOnly.value = false
  expenseForm.expenseId = row.expense_id || ''
  expenseForm.status = row.status || ''
  expenseForm.expenseTypeId = row.expense_type_id || ''
  expenseForm.expenseItems = (() => { try { const items = JSON.parse(row.expense_items_json || '[]'); return items.length ? items : [{ expenseTypeId: row.expense_type_id || '', amount: Number(row.amount || 0), remark: '' }] } catch (_) { return [{ expenseTypeId: row.expense_type_id || '', amount: Number(row.amount || 0), remark: '' }] } })()
  expenseForm.storeId = row.store_id || ''
  expenseForm.prepaidExpenseAccountId = row.prepaid_expense_account_id || ''
  expenseForm.amount = Number(row.amount || 0)
  expenseForm.applicantStaffId = row.applicant_staff_id || ''
  expenseForm.applicantName = row.applicant_name || row.create_user || ''
  expenseForm.expenseParty = row.expense_party || ''
  expenseForm.expenseDate = row.expense_date || new Date().toISOString().slice(0, 10)
  expenseForm.accountingMonth = row.accounting_month || expenseForm.expenseDate.slice(0, 7)
  expenseForm.amortizationRange = row.amortization_start_month && row.amortization_end_month
    ? [row.amortization_start_month, row.amortization_end_month] : null
  expenseForm.affectsStoreProfit = Number(row.affects_store_profit ?? 1) === 1
  expenseForm.recipient = (() => { try { return JSON.parse(row.recipient_snapshot_json || '{}') } catch (_) { return {} } })()
  expenseForm.profitDeduction = row.profit_deduction || (row.payment_method === 'PROFIT_DEDUCTION' ? {...expenseForm.recipient} : {performanceMonth:'',method:'MANUAL',allocations:[]})
  expenseForm.attachmentUrls = (() => { try { return typeof row.attachment_urls === 'string' ? JSON.parse(row.attachment_urls || '[]') : (row.attachment_urls || []) } catch (_) { return [] } })()
  expenseForm.paymentMethod = expenseForm.recipient.mode === 'OTHER' ? 'CORPORATE_OTHER' : row.payment_method || 'CORPORATE'
  expenseForm.attributionType = row.attribution_type || 'STORE'
  expenseForm.attributionMethod = row.attribution_method || 'AVERAGE'
  const attributionDetails = Array.isArray(row.attribution_details)
    ? row.attribution_details
    : (() => { try { return JSON.parse(row.attribution_details_json || '[]') } catch (_) { return [] } })()
  expenseForm.allocationStoreIds = attributionDetails.filter(item => item.target_type === 'store').map(item => item.target_id)
  expenseForm.allocationAmounts = Object.fromEntries(attributionDetails.filter(item => item.target_type === 'store').map(item => [item.target_id, Number(item.amount || 0)]))
  if (expenseForm.attributionType === 'COMPANY') {
    expenseForm.companyTargetType = attributionDetails[0]?.target_type || 'store'
    expenseForm.companyTargetId = attributionDetails[0]?.target_id || ''
  }
  if (expenseForm.attributionType === 'REBATE') expenseForm.rebateSupplierId = attributionDetails[0]?.target_id || ''
  expenseForm.invoiceType = row.invoice_type_choice || ''
  expenseForm.invoiceNo = row.invoice_no || ''
  legacyAttribution.value = expenseForm.attributionType !== 'STORE' || !!expenseForm.amortizationRange || !expenseForm.affectsStoreProfit ||
    expenseForm.allocationStoreIds.some(id => String(id) !== String(expenseForm.storeId))
  expenseForm.remark = row.remark || ''
  if (row.status !== 'rejected' && !await restoreExpenseCopy()) return
  expenseDialogVisible.value = true
}

const openExpenseAllocation = async (row) => {
  expenseAllocationExpense.value = row
  expenseAllocationForm.performanceMonth = row.accounting_month || new Date(Date.now() + 28800000).toISOString().slice(0, 7)
  expenseAllocationForm.reason = ''
  expenseAllocationRows.value = [{ staffId: '', amount: 0 }]
  expenseAllocationVisible.value = true
  try {
    const res = await api.getExpensePerformanceStaffOptions(row.expense_id)
    if (res.code === 0) expenseStaffOptions.value = res.data?.employees || []
  } catch (err) {
    ElMessage.error('加载员工列表失败')
  }
  try {
    const res = await api.getExpensePerformanceAllocations(row.expense_id, { page: 1, pageSize: 100 })
    if (res.code === 0) {
      const existing = res.data?.list || []
      expenseAllocationExpense.value = { ...row, performance_allocation_amount: existing
        .filter(item => ['pending_finance', 'pending_admin', 'approved'].includes(item.status))
        .reduce((sum, item) => sum + Number(item.amount || 0), 0) }
    }
  } catch (err) {
    console.error('加载费用绩效分摊记录失败', err)
  }
}

const resetExpenseAllocationForm = () => {
  expenseAllocationExpense.value = null
  expenseAllocationRows.value = [{ staffId: '', amount: 0 }]
  expenseAllocationForm.performanceMonth = ''
  expenseAllocationForm.reason = ''
}

const submitExpenseAllocation = async () => {
  if (!expenseAllocationExpense.value?.expense_id) return
  if (!expenseAllocationForm.performanceMonth) { ElMessage.warning('请选择绩效月份'); return }
  if (!expenseAllocationForm.reason.trim()) { ElMessage.warning('请填写扣减原因'); return }
  const allocations = expenseAllocationRows.value.filter(row => row.staffId && Number(row.amount) > 0)
  if (!allocations.length) { ElMessage.warning('请至少填写一名员工的分摊金额'); return }
  expenseAllocationSubmitting.value = true
  try {
    const res = await api.createExpensePerformanceAllocations(expenseAllocationExpense.value.expense_id, {
      performanceMonth: expenseAllocationForm.performanceMonth,
      reason: expenseAllocationForm.reason.trim(),
      allocations: allocations.map(row => ({ staffId: row.staffId, amount: Number(row.amount) }))
    })
    if (res.code === 0) {
      ElMessage.success(res.message || '已提交审批')
      expenseAllocationVisible.value = false
      await loadExpenseData()
    }
  } catch (err) {
    ElMessage.error(err?.response?.data?.message || '提交费用绩效分摊失败')
  } finally {
    expenseAllocationSubmitting.value = false
  }
}

const handleSubmitExpenseDraft = async (row) => {
  if (row.status !== 'rejected' && await workCopy.pending(row.expense_id)) return handleEditExpense(row)
  try {
    await ElMessageBox.confirm(`确认提交费用单草稿 ${row.expense_no}？`, '提交费用单', {
      confirmButtonText: '确认提交',
      cancelButtonText: '取消',
      type: 'warning'
    })
    const res = await api.submitExpenseDraft(row.expense_id)
    if (res.code === 0) {
      ElMessage.success(res.message || '费用单已提交')
      await loadExpenseData()
    } else {
      ElMessage.error(res.message || '提交失败')
    }
  } catch (err) {
    if (err !== 'cancel') ElMessage.error(err.response?.data?.message || '提交失败')
  }
}

const handleVoidRejectedExpense = async (row) => {
  try {
    const { value } = await ElMessageBox.prompt(
      `作废报销单 ${row.expense_no} 后无法再次提交。请填写原因。`,
      '作废报销单',
      {
        type: 'warning',
        confirmButtonText: '确认作废',
        cancelButtonText: '取消',
        inputValidator: value => {
          const reason = String(value || '').trim()
          return (reason.length > 0 && reason.length <= 512) || '请填写作废原因，最多512字'
        }
      }
    )
    const res = await api.cancelExpense(row.expense_id, { reason: value.trim(), expectedStatus: 'rejected' })
    if (res.code !== 0) {
      ElMessage.error(res.message || '作废失败')
      return
    }
    ElMessage.success(res.message || '报销单已作废')
    await loadExpenseData()
  } catch (err) {
    if (err !== 'cancel' && err !== 'close') ElMessage.error(err.response?.data?.message || '作废失败')
  }
}

const handleDeleteExpenseDraft = async (row) => {
  try {
    await ElMessageBox.confirm(`确认删除费用单草稿 ${row.expense_no}？`, '删除草稿', {
      confirmButtonText: '确认删除',
      cancelButtonText: '取消',
      type: 'warning'
    })
    const res = await api.deleteExpenseDraft(row.expense_id)
    if (res.code === 0) {
      ElMessage.success('费用单草稿已删除')
      await loadExpenseData()
    } else {
      ElMessage.error(res.message || '删除失败')
    }
  } catch (err) {
    if (err !== 'cancel') ElMessage.error(err.response?.data?.message || '删除失败')
  }
}

const handlePayExpense = (row) => {
  payExpenseRow.value = row
  payExpenseMethod.value = '银行转账'
  payExpenseAccountId.value = ''
  payExpenseVisible.value = true
}

const doPayExpense = async () => {
  if (!payExpenseAccountId.value) {
    ElMessage.warning('请选择结算账号')
    return
  }
  payExpenseLoading.value = true
  try {
    const selectedAccount = settlementAccounts.value.find(a => a.account_id === payExpenseAccountId.value)
    const res = await api.payExpense(payExpenseRow.value.expense_id, {
      paymentMethod: selectedAccount ? `${selectedAccount.account_name} - ${selectedAccount.bank_name || ''}` : '银行转账',
      settlementAccountId: payExpenseAccountId.value
    })
    if (res.code === 0) {
      ElMessage.success(res.message || '付款完成')
      payExpenseVisible.value = false
      loadExpenseData()
    } else {
      ElMessage.error(res.message || '操作失败')
    }
  } catch (err) {
    ElMessage.error('付款操作失败')
  } finally {
    payExpenseLoading.value = false
  }
}

const loadStores = async () => {
  try {
    const res = await api.getStoreList({ page: 1, pageSize: 500 })
    if (res && res.code === 0) {
      const list = res.data?.list
      stores.value = Array.isArray(list) ? list : []
    } else {
      stores.value = []
    }
  } catch (err) {
    stores.value = []
  }
}

const loadPaymentMethods = async () => {
  try {
    const res = await api.getPaymentMethods()
    if (res.code === 0) paymentMethods.value = res.data || []
  } catch (err) { console.error('Failed to load payment methods') }
}

const loadSettlementAccounts = async () => {
  try {
    const res = await api.getSettlementAccountsBalance({ page: 1, pageSize: 500 })
    if (res.code === 0) settlementAccounts.value = (res.data?.list || []).filter(account => account.account_type !== 'SUPPLIER_REBATE')
  } catch (err) { console.error('Failed to load settlement accounts') }
}

const loadSuppliers = async () => {
  try {
    const res = await api.getAllSuppliers()
    if (res.code === 0) {
      suppliers.value = res.data || []
    }
  } catch (err) {
    console.error('Failed to load suppliers')
  }
}

const loadPayableData = async () => {
  try {
    const params = { ...payableQuery, ...buildPayableFilterParams() }
    const res = await api.getPayableList(params)
    if (res.code === 0) {
      payableData.value = res.data?.list || []
      payableTotal.value = res.data?.pagination?.total || res.data?.total || 0
      payableFilterSummary.value = {
        totalCount: Number(res.data?.summary?.totalCount || 0),
        totalAmount: Number(res.data?.summary?.totalAmount || 0)
      }
    }
  } catch (err) {
    console.error('Failed to load payables')
  }
}

const canManageExpenseAccounting = (row) => canManageExpenseAllocations
  && ['pending_payment', 'pending', 'processing', 'approved', 'paid'].includes(String(row?.status || ''))
  && Number(row?.affects_store_profit ?? 1) === 1

const loadPayableDistributors = async () => {
  try {
    const res = await api.getUserDistributors()
    if (res.code === 0 && Array.isArray(res.data) && res.data.length) distributorOptions.value = res.data
  } catch (err) {
    // 保留默认经销商选项，接口加载失败不影响应付清单查看。
  }
}

const onPayableFilterChange = () => {
  payableQuery.page = 1
  clearPayableSelection()
  loadPayableData()
}

const clearPayableSelection = () => {
  selectedPayableRows.value = []
  payableTableRef.value?.clearSelection()
}

const openPurchaseRequestDetail = async (row) => {
  if (!row.request_id) {
    ElMessage.warning('该应付款未关联采购订单')
    return
  }
  try {
    const res = await api.getPurchaseRequestDetail(row.request_id)
    if (res.code === 0) {
      purchaseDetail.value = res.data || null
      purchaseDetailVisible.value = true
    } else {
      ElMessage.error(res.message || '加载采购订单失败')
    }
  } catch (err) {
    const msg = err.response?.data?.message || err.message || '加载采购订单失败'
    ElMessage.error(msg)
  }
}

const loadReimbursementSettlementData = async () => {
  try {
    const params = { ...reimbursementSettlementQuery, settlementType: 'reimbursement' }
    if (reimbursementSettlementStatusFilter.value) {
      params.status = reimbursementSettlementStatusFilter.value
    }
    if (reimbursementPaymentStatusFilter.value) {
      params.paymentStatus = reimbursementPaymentStatusFilter.value
    }
    const res = await api.getSettlementList(params)
    if (res.code === 0) {
      reimbursementSettlementData.value = res.data?.list || []
      reimbursementSettlementTotal.value = res.data?.pagination?.total || res.data?.total || 0
    }
  } catch (err) {
    console.error('Failed to load reimbursement settlements')
  }
}

const loadRebateSummary = async () => {
  try {
    const res = await api.getRebateSummary()
    if (res.code === 0) {
      rebateSummary.value = res.data?.list || []
      rebateSummaryTotal.value = Number(res.data?.totalBalance || 0)
    }
  } catch (err) {
    console.error('Failed to load rebate summary')
  }
}

const loadRebateList = async () => {
  try {
    const params = { ...rebateQuery }
    if (rebateSupplierFilter.value) params.supplierId = rebateSupplierFilter.value
    if (rebateTypeFilter.value) params.type = rebateTypeFilter.value
    const res = await api.getRebateList(params)
    if (res.code === 0) {
      rebateData.value = res.data?.list || []
      rebateTotal.value = res.data?.pagination?.total || res.data?.total || 0
    }
  } catch (err) {
    console.error('Failed to load rebate list')
  }
}

const handleRebatePostingChanged = () => Promise.all([loadRebateList(), loadRebateSummary()])
const handleRebateSettlementChanged = () => {
  rebatePostingKey.value += 1
}

const resetManufacturerPolicyForm = () => {
  manufacturerPolicyEditingId.value = ''
  Object.assign(manufacturerPolicyForm, {
    supplierId: '',
    policyName: '',
    policyType: 'activity',
    pn: '',
    model: '',
    startDate: '',
    endDate: '',
    rebateCalculationType: 'fixed_amount',
    rebateAmount: 0,
    rebateRate: 0,
    affectSalesSettlementCost: true,
    costAdjustmentType: 'fixed_amount',
    costAdjustmentValue: 0,
    maxCostAdjustmentAmount: null,
    costAdjustmentRemark: '',
    remark: '',
    status: 1
  })
}

const openManufacturerPolicyDialog = (row = null) => {
  resetManufacturerPolicyForm()
  if (row) {
    manufacturerPolicyEditingId.value = row.policy_id
    Object.assign(manufacturerPolicyForm, {
      supplierId: row.supplier_id || '',
      policyName: row.policy_name || '',
      policyType: row.policy_type || 'activity',
      pn: row.pn || '',
      model: row.model || '',
      startDate: row.start_date ? String(row.start_date).slice(0, 10) : '',
      endDate: row.end_date ? String(row.end_date).slice(0, 10) : '',
      rebateCalculationType: row.rebate_calculation_type || 'fixed_amount',
      rebateAmount: Number(row.rebate_amount || 0),
      rebateRate: Number(row.rebate_rate || 0),
      affectSalesSettlementCost: Boolean(row.affect_sales_settlement_cost),
      costAdjustmentType: row.cost_adjustment_type || 'fixed_amount',
      costAdjustmentValue: Number(row.cost_adjustment_value || 0),
      maxCostAdjustmentAmount: row.max_cost_adjustment_amount === null || row.max_cost_adjustment_amount === undefined ? null : Number(row.max_cost_adjustment_amount),
      costAdjustmentRemark: row.cost_adjustment_remark || '',
      remark: row.remark || '',
      status: row.status === 0 ? 0 : 1
    })
  }
  manufacturerPolicyDialogVisible.value = true
}

const handleManufacturerPolicySubmit = async () => {
  if (!manufacturerPolicyForm.supplierId) {
    ElMessage.warning('请选择供应商/厂家')
    return
  }
  if (!manufacturerPolicyForm.policyName) {
    ElMessage.warning('请输入政策名称')
    return
  }
  manufacturerPolicyLoading.value = true
  try {
    const payload = cloneDraft(manufacturerPolicyForm)
    const res = manufacturerPolicyEditingId.value
      ? await api.updateManufacturerPolicy(manufacturerPolicyEditingId.value, payload)
      : await api.createManufacturerPolicy(payload)
    if (res.code === 0) {
      ElMessage.success(res.message || '厂家政策已保存')
      manufacturerPolicyDialogVisible.value = false
      loadManufacturerPolicies()
    } else {
      ElMessage.error(res.message || '保存失败')
    }
  } catch (err) {
    ElMessage.error(err.response?.data?.message || '保存失败')
  } finally {
    manufacturerPolicyLoading.value = false
  }
}

const loadManufacturerPolicies = async () => {
  try {
    const params = { page: 1, pageSize: 100 }
    if (manufacturerPolicySupplierFilter.value) params.supplierId = manufacturerPolicySupplierFilter.value
    if (manufacturerPolicyPnFilter.value) params.pn = manufacturerPolicyPnFilter.value
    const res = await api.getManufacturerPolicyList(params)
    if (res.code === 0) {
      manufacturerPolicyData.value = res.data?.list || []
    }
  } catch (err) {
    ElMessage.error('加载厂家政策失败')
  }
}

const loadRebateEstimates = async () => {
  try {
    const params = { page: 1, pageSize: 100 }
    if (rebateEstimateOrderFilter.value) params.orderNo = rebateEstimateOrderFilter.value
    if (rebateEstimateSupplierFilter.value) params.supplierId = rebateEstimateSupplierFilter.value
    if (rebateEstimateStatusFilter.value) params.status = rebateEstimateStatusFilter.value
    const res = await api.getRebateEstimateList(params)
    if (res.code === 0) rebateEstimateData.value = res.data?.list || []
  } catch (err) {
    ElMessage.error('加载返利对账记录失败')
  }
}

const loadManufacturerPrices = async () => {
  try {
    const params = { page: 1, pageSize: 100 }
    if (manufacturerPriceSupplierFilter.value) params.supplierId = manufacturerPriceSupplierFilter.value
    if (manufacturerPricePnFilter.value) params.pn = manufacturerPricePnFilter.value
    const res = await api.getManufacturerPriceHistory(params)
    if (res.code === 0) {
      manufacturerPriceData.value = res.data?.list || []
    }
  } catch (err) {
    ElMessage.error('加载厂家价格失败')
  }
}

const loadCostAdjustments = async () => {
  try {
    const params = { page: 1, pageSize: 100 }
    if (costAdjustmentOrderFilter.value) params.orderNo = costAdjustmentOrderFilter.value
    if (costAdjustmentPnFilter.value) params.pn = costAdjustmentPnFilter.value
    const res = await api.getSalesCostAdjustmentList(params)
    if (res.code === 0) {
      costAdjustmentData.value = res.data?.list || []
    }
  } catch (err) {
    ElMessage.error('加载销售结算成本明细失败')
  }
}

const readWorkbookRows = (file) => new Promise((resolve, reject) => {
  const reader = new FileReader()
  reader.onload = (event) => {
    try {
      const data = new Uint8Array(event.target.result)
      const workbook = XLSX.read(data, { type: 'array' })
      const sheet = workbook.Sheets[workbook.SheetNames[0]]
      resolve(XLSX.utils.sheet_to_json(sheet, { defval: '' }))
    } catch (err) {
      reject(err)
    }
  }
  reader.onerror = reject
  reader.readAsArrayBuffer(file)
})

const handleManufacturerPriceImport = async (uploadFile) => {
  const file = uploadFile.raw
  if (!file) return
  try {
    const rows = await readWorkbookRows(file)
    if (!rows.length) {
      ElMessage.warning('价格表没有可导入的数据')
      return
    }
    const res = await api.importManufacturerPrices({ rows, sourceFileUrl: file.name })
    if (res.code === 0) {
      ElMessage.success(`${res.message || '导入成功'}，共 ${res.data?.count || rows.length} 条`)
      loadManufacturerPrices()
    } else {
      const errors = res.data?.errors || []
      const preview = errors.slice(0, 3).map(e => `第${e.row}行：${e.message}`).join('；')
      ElMessage.error(preview || res.message || '导入失败')
    }
  } catch (err) {
    ElMessage.error(err.response?.data?.message || '导入价格表失败')
  }
}

const loadSettlementLines = async (params = {}) => {
  const res = await api.getPayableSettlementItems(params)
  if (res.code !== 0) return []
  return (res.data || []).map(row => ({
    ...row,
    settle_amount: Number(row.available_amount || 0)
  }))
}

const handleNbPolicyImport = async (uploadFile) => {
  const file = uploadFile.raw
  if (!file) return
  try {
    let rows = await readNbPolicyWorkbookRows(file)
    if (!rows.length) {
      ElMessage.warning('NB政策表没有可导入的数据')
      return
    }
    const normalizedKeys = Object.keys(rows[0]).map(key => String(key).toLowerCase().replace(/[\s_\-（）()]/g, ''))
    const hasPeriodColumns = normalizedKeys.some(key => ['生效日期', '开始日期', '开始时间', '促销开始时间', '政策开始时间', '周期开始', '有效期开始', 'effectivedate'].includes(key))
      && normalizedKeys.some(key => ['失效日期', '结束日期', '结束时间', '促销结束时间', '政策结束时间', '周期结束', '有效期结束', 'expiredate'].includes(key))
    if (!hasPeriodColumns) {
      const { value: period } = await ElMessageBox.prompt('表格未识别到周期列，请输入政策周期，例如：2026-09-16 至 2026-10-07', '确认NB政策周期', {
        inputPattern: /^\d{4}-\d{2}-\d{2}\s*(至|~)\s*\d{4}-\d{2}-\d{2}$/,
        inputErrorMessage: '请按 YYYY-MM-DD 至 YYYY-MM-DD 输入完整日期'
      })
      const match = String(period).match(/^(\d{4}-\d{2}-\d{2})\s*(?:至|~)\s*(\d{4}-\d{2}-\d{2})$/)
      if (!match) return
      rows = rows.map(row => ({ ...row, 生效日期: row.生效日期 || match[1], 失效日期: row.失效日期 || match[2] }))
    }
    const res = await api.importManufacturerOperations({ rows, sourceFileUrl: file.name })
    if (res.code === 0) {
      ElMessage.success(`NB政策导入成功，共 ${res.data?.count || rows.length} 条`)
      loadManufacturerPrices()
    } else {
      const errors = res.data?.errors || []
      const preview = errors.slice(0, 3).map(e => `第${e.row}行：${e.message}`).join('；')
      ElMessage.error(preview || res.message || 'NB政策导入失败')
    }
  } catch (err) {
    ElMessage.error(err.response?.data?.message || 'NB政策导入失败')
  }
}

const readNbPolicyWorkbookRows = (file) => new Promise((resolve, reject) => {
  const reader = new FileReader()
  reader.onload = (event) => {
    try {
      const workbook = XLSX.read(new Uint8Array(event.target.result), { type: 'array' })
      const normalize = value => String(value || '').toLowerCase().replace(/[\s_\-（）()]/g, '')
      for (const sheetName of workbook.SheetNames) {
        const matrix = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], { header: 1, defval: '' })
        const headerIndex = matrix.slice(0, 20).findIndex(row => {
          const cells = row.map(normalize)
          const hasProduct = cells.some(value => ['pn', 'pncode', '商品编号', '产品编号', '厂商编码', '型号', 'model'].includes(value))
          const hasPolicyData = cells.some(value => value.includes('结算') || value.includes('后返') || value.includes('资源') || value.includes('提货政策'))
          return hasProduct && hasPolicyData
        })
        if (headerIndex < 0) continue
        const headers = matrix[headerIndex].map((value, index) => String(value || `列${index + 1}`).trim())
        const repeatable = /供应商|厂家|厂商|supplier|manufacturer|生效|开始|失效|结束|周期|有效期/i
        const carry = {}
        const records = matrix.slice(headerIndex + 1)
          .map(values => Object.fromEntries(headers.map((header, index) => [header, values[index] ?? ''])))
          .filter(record => Object.values(record).some(value => String(value || '').trim()))
          .map(record => {
            for (const header of headers) {
              const value = String(record[header] || '').trim()
              if (value) carry[header] = record[header]
              else if (repeatable.test(header) && carry[header] !== undefined) record[header] = carry[header]
            }
            return record
          })
        if (records.length) {
          resolve(records)
          return
        }
      }
      resolve([])
    } catch (err) { reject(err) }
  }
  reader.onerror = reject
  reader.readAsArrayBuffer(file)
})

const openPayableExpenseDetail = async row => {
  const expenseId = row?.source_id
  if (!expenseId) {
    ElMessage.warning('该应付款未关联费用或报销单')
    return
  }
  payableExpenseDetailTitle.value = row.source_type === 'reimbursement' ? '报销单详情' : '费用单详情'
  payableExpenseDetail.value = null
  payableExpenseDetailLoading.value = true
  payableExpenseDetailVisible.value = true
  try {
    const res = await api.getExpenseDetail(expenseId)
    if (res.code === 0) payableExpenseDetail.value = res.data || null
    else ElMessage.error(res.message || '加载费用或报销详情失败')
  } catch (err) {
    payableExpenseDetailVisible.value = false
    ElMessage.error(err.response?.data?.message || err.message || '加载费用或报销详情失败')
  } finally {
    payableExpenseDetailLoading.value = false
  }
}

const openExpenseRelatedPurchase = expense => openPurchaseRequestDetail({
  request_id: expense?.source_id,
  source_no: expense?.source_no
})

const expenseAttributionDetails = expense => {
  if (Array.isArray(expense?.attribution_details)) return expense.attribution_details
  try {
    const value = JSON.parse(expense?.attribution_details_json || '[]')
    return Array.isArray(value) ? value : []
  } catch (_) {
    return []
  }
}

const expenseAttachmentUrls = expense => {
  const safeUrls = values => values.map(item => String((typeof item === 'object' ? item?.url : item) || '').trim()).filter(url => /^(https?:\/\/|cloud:\/\/|\/)/i.test(url))
  if (Array.isArray(expense?.attachment_urls)) return safeUrls(expense.attachment_urls)
  const raw = String(expense?.attachment_urls || '').trim()
  if (!raw) return []
  try {
    const value = JSON.parse(raw)
    if (Array.isArray(value)) return safeUrls(value)
  } catch (_) {
    // 兼容历史逗号或换行分隔附件。
  }
  return safeUrls(raw.split(/[\n,]/))
}
const openExpenseFile = async value => {
  try {
    let url = value
    if (url.startsWith('cloud://')) { const result = await api.resolveCloudFileUrls([url]); url = result.data?.items?.[0]?.url }
    if (url) window.open(url, '_blank', 'noopener')
  } catch (error) { ElMessage.error('附件打开失败') }
}

const expensePaymentMethodText = value => ({
  CORPORATE: '公司付款',
  PERSONAL_ADVANCE: '员工垫付报销'
}[value] || value || '-')

const expenseAttributionTargetTypeText = value => ({
  staff: '个人',
  store: '门店',
  distributor: '经销商',
  product_side: '产品端',
  supplier: '返利供应商'
}[String(value || '').toLowerCase()] || value || '-')

const openSettlementDialog = async () => {
  if (!selectedPayableRows.value.length) {
    ElMessage.warning('请选择需要结算的应付款')
    return
  }
  if (selectedPayableRows.value.some(row => row.source_type === 'expense' || row.source_type === 'reimbursement')) {
    ElMessage.warning('费用和报销请在应付清单中单独生成结算单')
    return
  }
  const supplierIds = [...new Set(selectedPayableRows.value.map(row => row.supplier_id).filter(Boolean))]
  if (supplierIds.length !== 1) {
    ElMessage.warning('请选择同一供应商的应付款再进行结算')
    return
  }
  const distributorIds = [...new Set(selectedPayableRows.value.map(row => row.distributor_id).filter(Boolean).map(String))]
  if (distributorIds.length > 1) {
    ElMessage.warning('请选择同一经销商的应付款再进行结算')
    return
  }
  const supplierId = supplierIds[0]
  const payableIds = selectedPayableRows.value.map(row => row.payable_id)
  settlementSelectionLocked.value = true
  settlementForm.supplierId = ''
  settlementForm.remark = ''
  resetPaymentAccountFields()
  unpaidList.value = []
  selectedPayables.value = []
  settlementDialogVisible.value = true
  try {
    settlementForm.supplierId = supplierId
    settlementRebateBalance.value = Number((await api.getRebateBalance({ supplierId })).data?.balance || 0)
    unpaidList.value = await loadSettlementLines({
      supplierId,
      payableIds: payableIds.join(','),
      ...(distributorIds.length === 1 ? { distributorId: distributorIds[0] } : {})
    })
    await nextTick()
    if (restoreSettlementDraft()) return
    const selectedIds = new Set(payableIds.map(String))
    unpaidList.value.forEach(item => {
      if (selectedIds.has(String(item.payable_id))) {
        settlementTableRef.value?.toggleRowSelection(item, true)
      }
    })
  } catch (err) {
    ElMessage.error('获取待结算明细失败')
  }
}

const openSettlementDialogLegacy = async () => {
  settlementSelectionLocked.value = false
  settlementForm.supplierId = ''
  resetPaymentAccountFields()
  unpaidList.value = []
  selectedPayables.value = []
  settlementDialogVisible.value = true
  try {
    const res = await api.getPayableList({ status: 'unpaid', page: 1, pageSize: 100 })
    if (res.code === 0) unpaidList.value = (res.data?.list || []).filter(item => item.source_type !== 'expense')
    restoreSettlementDraft()
  } catch (err) {
    ElMessage.error('获取应付款失败')
  }
}

const openSingleSettlementDialog = async (row) => {
  if (row.source_type === 'expense' || row.source_type === 'reimbursement') {
    await handleCreateExpenseSettlement(row)
    return
  }
  settlementSelectionLocked.value = true
  settlementForm.supplierId = row.supplier_id || ''
  settlementForm.remark = ''
  resetPaymentAccountFields()
  unpaidList.value = []
  selectedPayables.value = []
  settlementDialogVisible.value = true
  try {
    settlementRebateBalance.value = Number((await api.getRebateBalance({ supplierId: settlementForm.supplierId })).data?.balance || 0)
    unpaidList.value = await loadSettlementLines({
      supplierId: settlementForm.supplierId,
      ...(row.distributor_id ? { distributorId: row.distributor_id } : {}),
      payableIds: row.payable_id
    })
    await nextTick()
    if (restoreSettlementDraft()) return
    if (unpaidList.value.length && settlementTableRef.value) {
      unpaidList.value.forEach(item => {
        if (String(item.payable_id) === String(row.payable_id)) {
          settlementTableRef.value.toggleRowSelection(item, true)
        }
      })
    }
  } catch (err) {
    ElMessage.error('获取待结算明细失败')
  }
}

const openSingleSettlementDialogLegacy = async (row) => {
  if (row.source_type === 'expense') {
    await handleCreateExpenseSettlement(row)
    return
  }
  settlementSelectionLocked.value = false
  settlementForm.supplierId = row.supplier_id || ''
  resetPaymentAccountFields()
  unpaidList.value = []
  selectedPayables.value = []
  settlementDialogVisible.value = true

  try {
    const res = settlementForm.supplierId
      ? await api.getUnpaidBySupplier({ supplierId: settlementForm.supplierId })
      : await api.getPayableList({ status: 'unpaid', page: 1, pageSize: 100 })

    if (res.code === 0) {
      unpaidList.value = (Array.isArray(res.data) ? res.data : (res.data?.list || [])).filter(item => item.source_type !== 'expense')
      await nextTick()
      const target = unpaidList.value.find(item => item.payable_id === row.payable_id)
      if (target && settlementTableRef.value) {
        settlementTableRef.value.toggleRowSelection(target, true)
        selectedPayables.value = [target]
      }
    }
  } catch (err) {
    ElMessage.error('获取应付款失败')
  }
}

const handleCreateExpenseSettlement = async (row) => {
  try {
    const { value } = await ElMessageBox.prompt(
      `请输入本次报销金额（剩余 ¥${Number(row.remaining_amount ?? (Number(row.total_amount || 0) - Number(row.settled_amount || 0))).toFixed(2)}）`,
      '生成报销结算单',
      {
        inputValue: Number(row.remaining_amount ?? (Number(row.total_amount || 0) - Number(row.settled_amount || 0))).toFixed(2),
        inputPattern: /^(0*\.?[0-9]+)$/,
        inputErrorMessage: '请输入有效金额'
      }
    )
    const res = await api.createExpenseSettlement({ payableId: row.payable_id, amount: Number(value) })
    if (res.code === 0) {
      ElMessage.success(res.message || '报销结算单已生成')
      await Promise.all([loadPayableData(), loadReimbursementSettlementData()])
    } else {
      ElMessage.error(res.message || '生成失败')
    }
  } catch (err) {
    if (err !== 'cancel' && err !== 'close') ElMessage.error(err?.response?.data?.message || err?.message || '生成失败')
  }
}

const handleCreateExpenseSettlementLegacy = async (row) => {
  try {
    await ElMessageBox.confirm(
      `确认将费用应付[${row.source_no || row.request_no || row.payable_id}]生成结算单？`,
      '生成费用结算单',
      { type: 'warning' }
    )
    const res = await api.createExpenseSettlement({ payableId: row.payable_id })
    if (res.code === 0) {
      ElMessage.success(res.message || '费用结算单已生成')
      await Promise.all([loadPayableData(), loadReimbursementSettlementData()])
    } else {
      ElMessage.error(res.message || '生成失败')
    }
  } catch (err) {
    if (err !== 'cancel' && err !== 'close') {
      ElMessage.error(err?.response?.data?.message || err?.message || '生成失败')
    }
  }
}

const onSupplierChange = async (supplierId) => {
  resetPaymentAccountFields()
  settlementRebateBalance.value = 0
  try {
    if (supplierId) {
      const rebate = await api.getRebateBalance({ supplierId })
      settlementRebateBalance.value = Number(rebate.data?.balance || 0)
    }
    unpaidList.value = await loadSettlementLines(supplierId ? { supplierId } : {})
    selectedPayables.value = []
  } catch (err) {
    ElMessage.error('获取待结算明细失败')
  }
}

const onSupplierChangeLegacy = async (supplierId) => {
  resetPaymentAccountFields()
  if (!supplierId) {
    const res = await api.getPayableList({ status: 'unpaid', page: 1, pageSize: 100 })
    if (res.code === 0) unpaidList.value = (res.data?.list || []).filter(item => item.source_type !== 'expense')
    return
  }
  try {
    const res = await api.getUnpaidBySupplier({ supplierId })
    if (res.code === 0) {
      unpaidList.value = (res.data || []).filter(item => item.source_type !== 'expense')
      selectedPayables.value = []
    }
  } catch (err) {
    ElMessage.error('获取应付款失败')
  }
}

const onSelectionChange = (selection) => {
  selectedPayables.value = selection
}

const onPayableSelectionChange = (selection) => {
  selectedPayableRows.value = selection
}

const isPayableSettlementSelectable = (row) => {
  const status = String(row?.status || '')
  if (!['unpaid', 'partial_settled', 'settling', 'credit'].includes(status)) return false
  return true
}

const onPaymentAccountTypeChange = (value) => {
  settlementForm.supplierAccountId = ''
  settlementForm.otherPaymentRemark = ''
  settlementForm.otherPaymentImage = ''
  if (value !== 'rebate') settlementForm.rebateDeduction = 0
  otherPaymentFileList.value = []

  if (value && value.startsWith('saved:')) {
    settlementForm.supplierAccountId = value.replace('saved:', '')
  }
}

const handleOtherPaymentImageChange = (file) => {
  const rawFile = file.raw
  if (!rawFile) return
  const reader = new FileReader()
  reader.onload = (event) => {
    settlementForm.otherPaymentImage = event.target?.result || ''
    otherPaymentFileList.value = [file]
  }
  reader.readAsDataURL(rawFile)
}

const handleOtherPaymentImageRemove = () => {
  settlementForm.otherPaymentImage = ''
  otherPaymentFileList.value = []
}

const handleOtherPaymentImageExceed = () => {
  ElMessage.warning('只能上传一张图片')
}

const handleSettlementSubmit = async () => {
  if (!selectedPayables.value.length) {
    ElMessage.warning('请选择需要结算的采购明细')
    return
  }
  if (selectedPayables.value.some(row => row.source_type === 'expense' || row.source_type === 'reimbursement')) {
    ElMessage.warning('报销请在应付清单中单独生成报销结算单')
    return
  }
  settlementLoading.value = true
  try {
    const supplierIds = [...new Set(selectedPayables.value.map(row => row.supplier_id).filter(Boolean))]
    const supplierId = settlementForm.supplierId || (supplierIds.length === 1 ? supplierIds[0] : '')
    if (!supplierId || supplierIds.some(id => id !== supplierId)) {
      ElMessage.warning('请选择同一供应商的采购明细')
      return
    }
    const paymentAccountType = settlementForm.paymentAccountType
    const positiveSettlement = Number(settlementTotalAmount.value) > 0
    const requiresAccount = Number(settlementTotalAmount.value) !== 0
    const isRebatePayment = positiveSettlement && paymentAccountType === 'rebate'
    const isOtherPaymentAccount = requiresAccount && paymentAccountType === 'other'
    if (isRebatePayment) {
      const amount = Number(settlementForm.rebateDeduction || 0)
      if (amount <= 0 || amount > Number(settlementTotalAmount.value) + 0.005 || amount > settlementRebateBalance.value + 0.005) {
        ElMessage.warning('请输入不超过结算金额和返款余额的返款金额')
        return
      }
    }
    if (isOtherPaymentAccount && (!settlementForm.otherPaymentRemark.trim() || !settlementForm.otherPaymentImage)) {
      ElMessage.warning('其他账户必须填写说明并上传凭证')
      return
    }
    if (requiresAccount && !isOtherPaymentAccount && !isRebatePayment && (!paymentAccountType?.startsWith('saved:') || !settlementForm.supplierAccountId)) {
      ElMessage.warning('请选择供应商付款账户')
      return
    }
    const res = await api.createSettlement({
      supplierId,
      payableIds: selectedPayableIds.value,
      allocations: selectedPayables.value.map(row => ({
        payableId: row.payable_id,
        requestItemId: row.request_item_id,
        amount: Number(row.settle_amount || 0)
      })),
      paymentAccountType: isOtherPaymentAccount ? 'other' : (isRebatePayment ? 'rebate' : 'saved'),
      supplierAccountId: isOtherPaymentAccount || isRebatePayment ? '' : settlementForm.supplierAccountId,
      rebateDeduction: isRebatePayment ? Number(settlementForm.rebateDeduction || 0) : 0,
      otherPaymentRemark: isOtherPaymentAccount ? settlementForm.otherPaymentRemark.trim() : '',
      otherPaymentImage: isOtherPaymentAccount ? settlementForm.otherPaymentImage : '',
      remark: settlementForm.remark.trim()
    })
    if (res.code === 0) {
      ElMessage.success('结算单创建成功')
      clearDraft(settlementKey())
      clearPayableSelection()
      settlementDialogVisible.value = false
      await Promise.all([loadPayableData(), loadReimbursementSettlementData()])
    } else ElMessage.error(res.message || '创建失败')
  } catch (err) {
    ElMessage.error(err.response?.data?.message || '创建结算单失败')
  } finally {
    settlementLoading.value = false
  }
}

const handleSettlementSubmitLegacy = async () => {
  if (selectedPayables.value.length === 0) {
    ElMessage.warning('请选择需要结算的应付款项')
    return
  }
  if (selectedPayables.value.some(p => p.source_type === 'expense')) {
    ElMessage.warning('公司对公费用请在应付清单中单独生成费用结算单')
    return
  }

  settlementLoading.value = true
  try {
    let supplierId = settlementForm.supplierId
    if (!supplierId) {
      const supplierIds = [...new Set(selectedPayables.value.map(p => p.supplier_id).filter(Boolean))]
      if (supplierIds.length !== 1) {
        ElMessage.warning('请选择同一供应商的应付款，或先选择供应商筛选')
        settlementLoading.value = false
        return
      }
      supplierId = supplierIds[0]
    }

    const paymentAccountType = settlementForm.paymentAccountType
    const isOtherPaymentAccount = paymentAccountType === 'other'
    if (isOtherPaymentAccount) {
      if (!settlementForm.otherPaymentRemark.trim()) {
        ElMessage.warning('请选择其他账户时必须填写说明')
        settlementLoading.value = false
        return
      }
      if (!settlementForm.otherPaymentImage) {
        ElMessage.warning('请选择其他账户时必须上传图片')
        settlementLoading.value = false
        return
      }
    } else if (!settlementForm.supplierAccountId) {
      ElMessage.warning('请选择供应商付款账号')
      settlementLoading.value = false
      return
    }

    const res = await api.createSettlement({
      supplierId,
      payableIds: selectedPayables.value.map(p => p.payable_id),
      paymentAccountType: isOtherPaymentAccount ? 'other' : 'saved',
      supplierAccountId: isOtherPaymentAccount ? '' : settlementForm.supplierAccountId,
      otherPaymentRemark: isOtherPaymentAccount ? settlementForm.otherPaymentRemark.trim() : '',
      otherPaymentImage: isOtherPaymentAccount ? settlementForm.otherPaymentImage : '',
      remark: settlementForm.remark.trim()
    })

    if (res.code === 0) {
      ElMessage.success('结算单创建成功')
      clearDraft(settlementKey())
      settlementDialogVisible.value = false
      loadPayableData()
    } else {
      ElMessage.error(res.message || '创建失败')
    }
  } catch (err) {
    const msg = err.response?.data?.message || '创建结算单失败'
    ElMessage.error(msg)
  } finally {
    settlementLoading.value = false
  }
}

const openSettlementDetail = async (row) => {
  try {
    const res = await api.getSettlementDetail(row.settlement_id)
    if (res.code === 0) {
      settlementDetail.value = res.data || null
      settlementDetailVisible.value = true
    } else {
      ElMessage.error(res.message || '加载结算单详情失败')
    }
  } catch (err) {
    ElMessage.error(err.response?.data?.message || '加载结算单详情失败')
  }
}

const handleSubmitSettlement = async (row) => {
  try {
    await ElMessageBox.confirm(
      `确认提交结算单 ${row.settlement_no || ''}？提交后将进入审批。`,
      '提交结算单',
      { confirmButtonText: '提交', cancelButtonText: '取消', type: 'warning' }
    )
    const res = await api.submitSettlement({ settlementId: row.settlement_id })
    if (res.code === 0) {
      ElMessage.success(res.message || '结算单已提交，等待审批')
      loadReimbursementSettlementData()
    } else {
      ElMessage.error(res.message || '提交失败')
    }
  } catch (err) {
    if (err !== 'cancel') {
      ElMessage.error(err.response?.data?.message || '提交失败')
    }
  }
}

const handleVoidSettlement = async (row) => {
  try {
    await ElMessageBox.confirm(
      `确认作废结算单 ${row.settlement_no || ''}？作废后不会回到待结算清单。`,
      '作废确认',
      { confirmButtonText: '确认作废', cancelButtonText: '取消', type: 'warning' }
    )
    const res = await api.voidSettlement({ settlementId: row.settlement_id })
    if (res.code === 0) {
      ElMessage.success(res.message || '结算单已作废')
      loadPayableData()
      loadReimbursementSettlementData()
    } else {
      ElMessage.error(res.message || '作废失败')
    }
  } catch (err) {
    if (err !== 'cancel') {
      ElMessage.error(err.response?.data?.message || '作废失败')
    }
  }
}

const resetSettlementForm = () => {
  settlementForm.supplierId = ''
  settlementForm.remark = ''
  settlementForm.rebateDeduction = 0
  settlementRebateBalance.value = 0
  resetPaymentAccountFields()
  unpaidList.value = []
  selectedPayables.value = []
}

const settlementKey = () => {
  const ids = [...new Set(unpaidList.value.map(item => String(item.payable_id)))].sort()
  return FINANCE_SETTLEMENT_DRAFT_KEY + JSON.stringify([settlementForm.supplierId, ids])
}
const lineKey = item => JSON.stringify([item.payable_id, item.request_item_id ?? null])
const saveSettlementDraft = () => {
  saveDraft(settlementKey(), {
    form: settlementForm,
    amounts: selectedPayables.value.map(row => [lineKey(row), row.settle_amount ?? null])
  })
  ElMessage.success('已暂存至本机，选择相同应付款可继续填写')
}

const restoreSettlementDraft = () => {
  const draft = loadDraft(settlementKey())
  if (!draft) return false
  Object.assign(settlementForm, draft.form)
  const amounts = new Map(draft.amounts)
  unpaidList.value.forEach(row => {
    const key = lineKey(row)
    if (amounts.has(key)) row.settle_amount = amounts.get(key)
    settlementTableRef.value?.toggleRowSelection(row, amounts.has(key))
  })
  ElMessage.success('已恢复上次草稿')
  return true
}

const expensePaymentFields = ref(null)
const expenseUploading = computed(() => !!expensePaymentFields.value?.uploading)
function beforeExpenseClose(done) {
  if (expenseUploading.value) return ElMessage.warning('请等待凭证上传完成')
  done()
}
const handleCancelProfitDeduction = async row => {
  try {const {value}=await ElMessageBox.prompt('撤销后恢复原抵扣月份个人毛利，已关账月份不能撤销。请填写原因。','撤销毛利抵扣',{inputValidator:value=>!!String(value||'').trim()||'请填写撤销原因'});await api.cancelExpense(row.expense_id,{reason:value});ElMessage.success('毛利抵扣已撤销');await loadExpenseData()}
  catch(e){if(e!=='cancel'&&e!=='close')ElMessage.error(e.response?.data?.message||e.message)}
}
async function restoreExpenseCopy() {
  await Promise.all([loadStores(), loadExpenseTypes()])
  return workCopy.restore(expenseForm.expenseId, draft => {
    const { expenseId, status, applicantName, applicantStaffId } = expenseForm
    Object.assign(expenseForm, draft, { expenseId, status, applicantName, applicantStaffId })
  })
}

const handleAddExpense = async () => {
  if (expenseUploading.value) return
  resetForm()
  if (personalExpense.value && stores.value.length === 1) expenseForm.storeId = stores.value[0].store_id
  restoreExpenseDraft()
  if (!await restoreExpenseCopy()) return
  expenseDialogVisible.value = true
}

const expenseAttributionText = (row) => {
  const labels = { PERSONAL: '个人', STORE: '门店', PRODUCT_SIDE: '产品端', COMPANY: '公司', REBATE: '返利' }
  const details = Array.isArray(row?.attribution_details)
    ? row.attribution_details
    : (() => { try { return JSON.parse(row?.attribution_details_json || '[]') } catch (_) { return [] } })()
  const targetText = details.map(item => `${item.target_name || item.target_id || '-'} ¥${formatMoney(item.amount)}`).join('、')
  return `${labels[row?.attribution_type] || row?.attribution_type || '门店'}${targetText ? `：${targetText}` : ''}`
}

const handleAttributionTypeChange = () => {
  expenseForm.attributionMethod = 'AVERAGE'
  expenseForm.allocationStoreIds = []
  expenseForm.allocationAmounts = {}
  expenseForm.companyTargetId = ''
  expenseForm.rebateSupplierId = ''
}

const buildAttributionPayload = () => {
  if (expenseForm.attributionType === 'STORE') {
    return {
      attributionType: 'STORE',
      attributionMethod: expenseForm.attributionMethod,
      allocationDetails: expenseForm.allocationStoreIds.map(storeId => ({
        targetId: storeId,
        targetName: stores.value.find(item => item.store_id === storeId)?.name || '',
        amount: expenseForm.attributionMethod === 'MANUAL' ? Number(expenseForm.allocationAmounts[storeId] || 0) : null
      }))
    }
  }
  if (expenseForm.attributionType === 'COMPANY') {
    const target = expenseForm.companyTargetType === 'store'
      ? stores.value.find(item => item.store_id === expenseForm.companyTargetId)
      : null
    return {
      attributionType: 'COMPANY',
      companyTargetType: expenseForm.companyTargetType,
      companyTargetId: expenseForm.companyTargetId,
      companyTargetName: target?.name || currentDistributorName.value
    }
  }
  if (expenseForm.attributionType === 'REBATE') {
    return {
      attributionType: 'REBATE',
      rebateSupplierId: expenseForm.rebateSupplierId,
      rebateSupplierName: suppliers.value.find(item => item.supplier_id === expenseForm.rebateSupplierId)?.name || ''
    }
  }
  return { attributionType: expenseForm.attributionType, attributionMethod: 'MANUAL', allocationDetails: [] }
}

const handleEditExpenseAttribution = (row) => {
  const details = Array.isArray(row.attribution_details)
    ? row.attribution_details
    : (() => { try { return JSON.parse(row.attribution_details_json || '[]') } catch (_) { return [] } })()
  expenseAttributionOnly.value = true
  expenseForm.expenseItems = typeof row.expense_items_json === 'string' ? JSON.parse(row.expense_items_json || '[]') : (row.expense_items_json || [])
  expenseForm.accountingMonth = row.accounting_month || row.expense_date?.slice(0, 7) || ''
  expenseForm.amortizationRange = row.amortization_start_month && row.amortization_end_month
    ? [row.amortization_start_month, row.amortization_end_month] : null
  expenseForm.expenseId = row.expense_id
  expenseForm.storeId = row.store_id || ''
  expenseForm.amount = Number(row.amount || 0)
  expenseForm.attributionType = row.attribution_type || 'STORE'
  expenseForm.attributionMethod = row.attribution_method || 'AVERAGE'
  expenseForm.allocationStoreIds = details.filter(item => item.target_type === 'store').map(item => item.target_id)
  expenseForm.allocationAmounts = Object.fromEntries(details.filter(item => item.target_type === 'store').map(item => [item.target_id, Number(item.amount || 0)]))
  if (expenseForm.attributionType === 'COMPANY') {
    expenseForm.companyTargetType = details[0]?.target_type || 'store'
    expenseForm.companyTargetId = details[0]?.target_id || ''
  }
  if (expenseForm.attributionType === 'REBATE') expenseForm.rebateSupplierId = details[0]?.target_id || ''
  expenseDialogVisible.value = true
}

const buildExpensePayload = () => ({
  expenseTypeId: expenseForm.expenseItems[0]?.expenseTypeId || expenseForm.expenseTypeId,
  expenseItems: expenseForm.expenseItems.map(item => ({ expenseTypeId: item.expenseTypeId, amount: Number(item.amount || 0), remark: item.remark || '', attribution: item.attribution || undefined })),
  storeId: expenseForm.storeId,
  prepaidExpenseAccountId: expenseForm.prepaidExpenseAccountId,
  ...(expenseAttributionOnly.value ? { amount: expenseForm.amount,
    ...(expenseForm.expenseItems.length ? { lineAttributions: expenseForm.expenseItems.map(item => item.attribution || null) } : {})
  } : {}),
  expenseParty: expenseForm.paymentMethod === 'PERSONAL_ADVANCE' ? claimant.value : expenseForm.expenseParty,
  expenseDate: expenseForm.expenseDate,
  accountingMonth: expenseForm.accountingMonth,
  amortizationStartMonth: expenseForm.amortizationRange?.[0] || '',
  amortizationEndMonth: expenseForm.amortizationRange?.[1] || '',
  affectsStoreProfit: expenseForm.affectsStoreProfit,
  paymentMethod: expenseForm.paymentMethod,
  profitDeduction: expenseForm.profitDeduction,
  recipient: expenseForm.recipient,
  attachmentUrls: expenseForm.attachmentUrls,
  ...buildAttributionPayload(),
  invoiceType: expenseForm.invoiceType,
  invoiceNo: expenseForm.invoiceNo,
  remark: expenseForm.remark
})

const validateExpenseForm = () => {
  if(expenseAttributionOnly.value){
    if(expenseForm.attributionType==='STORE'&&expenseForm.attributionMethod==='MANUAL'&&Math.abs(expenseForm.allocationStoreIds.reduce((s,id)=>s+Number(expenseForm.allocationAmounts[id]||0),0)-Number(expenseForm.amount))>0.000001){ElMessage.warning('门店分摊金额必须等于费用总额');return false}
    return true
  }
  if (!expenseForm.expenseItems.length || expenseForm.expenseItems.some(item => !item.expenseTypeId)) {
    ElMessage.warning('请完善每条报销类型')
    return false
  }
  if (!expenseForm.storeId) {
    ElMessage.warning('请选择门店')
    return false
  }
  if (expenseItemsTotal.value === null) { ElMessage.warning('请完成费用明细并等待汇总成功'); return false }
  if (expenseForm.expenseItems.some(item=>!Number.isFinite(Number(item.amount))||Number(item.amount)<=0)) {
    ElMessage.warning('请输入正确的金额')
    return false
  }
  if (expenseForm.paymentMethod !== 'PERSONAL_ADVANCE' && !String(expenseForm.expenseParty || '').trim()) {
    ElMessage.warning('请填写收款人名称')
    return false
  }
  if (!expenseForm.paymentMethod) {
    ElMessage.warning('请选择支付方式')
    return false
  }
  if (expenseForm.attributionType === 'COMPANY' && !expenseForm.companyTargetId) {
    ElMessage.warning('请选择公司归属对象')
    return false
  }
  if (expenseForm.attributionType === 'REBATE' && !expenseForm.rebateSupplierId) {
    ElMessage.warning('请选择返利供应商')
    return false
  }
  if (expenseForm.attributionType === 'STORE' && expenseForm.attributionMethod === 'MANUAL') {
    const total = expenseForm.allocationStoreIds.reduce((sum, storeId) => sum + Number(expenseForm.allocationAmounts[storeId] || 0), 0)
    if (Math.abs(total - expenseItemsTotal.value) > 0.01) {
      ElMessage.warning('门店分摊金额必须等于费用总额')
      return false
    }
  }
  return true
}

const handleExpenseSubmit = async () => {
  if (expenseUploading.value) return
  if (!expenseAttributionOnly.value && ['CORPORATE','CORPORATE_OTHER'].includes(expenseForm.paymentMethod) &&
      !String(expenseForm.recipient.accountNumber || expenseForm.recipient.paymentText || '').trim()) return ElMessage.warning('请填写收款账号')
  if (!expenseAttributionOnly.value && !['专票', '普票', '无发票'].includes(expenseForm.invoiceType)) {
    ElMessage.warning('请选择发票类型')
    return
  }
  if (!expenseAttributionOnly.value && !expenseForm.attachmentUrls.length) return ElMessage.warning("\u8bf7\u4e0a\u4f20\u8d39\u7528\u51ed\u8bc1")
  if (!validateExpenseForm()) return

  submitLoading.value = true
  try {
    const data = buildExpensePayload()
    if (expenseAttributionOnly.value) {
      const res = await api.updateExpenseAttribution(expenseForm.expenseId, data)
      if (res.code === 0) {
        ElMessage.success(res.message || '费用归属已调整')
        expenseDialogVisible.value = false
        await loadExpenseData()
      } else ElMessage.error(res.message || '调整失败')
      return
    }
    let res
    if (expenseForm.expenseId) {
      res = await api.updateExpenseDraft(expenseForm.expenseId, data)
      if (res.code === 0) res = await api.submitExpenseDraft(expenseForm.expenseId)
    } else {
      res = await api.createExpense(data)
    }
    if (res.code === 0) {
      ElMessage.success(res.message || '添加成功')
      await workCopy.clear(expenseForm.expenseId)
      clearDraft(FINANCE_EXPENSE_DRAFT_KEY)
      expenseDialogVisible.value = false
      loadExpenseData()
      loadPayableData()
      loadReimbursementSettlementData()
    } else {
      ElMessage.error(res.message || '添加失败')
    }
  } catch (err) {
    ElMessage.error(err?.response?.data?.message || '添加失败')
  } finally {
    submitLoading.value = false
  }
}

const handleDialogClose = () => {
  expenseAttributionOnly.value = false
  resetForm()
}

const saveExpenseDraft = () => {
  if (expenseUploading.value) return
  const rejected = expenseForm.status === 'rejected'
  if (submitLoading.value || (rejected && !validateExpenseForm())) return
  submitLoading.value = true
  const id = expenseForm.expenseId
  const persist = () => id ? api.updateExpenseDraft(id, buildExpensePayload()) : api.saveExpenseDraft(buildExpensePayload())
  const incomplete = !expenseForm.storeId || !expenseForm.expenseItems.length ||
    expenseForm.expenseItems.some(item => !item.expenseTypeId || !(Number(item.amount) > 0))
  const request = rejected ? persist() : workCopy.save(id, expenseForm, incomplete, persist)
  request.then(res => {
    if (res.privateDraft || res.code === 0) {
      if (!res.privateDraft) ElMessage.success(res.message || res.data?.message || '费用单已保存')
      clearDraft(FINANCE_EXPENSE_DRAFT_KEY)
      expenseDialogVisible.value = false
      return loadExpenseData()
    }
    ElMessage.error(res.message || '保存草稿失败')
  }).catch(err => {
    ElMessage.error(err.response?.data?.message || '保存草稿失败')
  }).finally(() => {
    submitLoading.value = false
  })
}

const restoreExpenseDraft = () => {
  const draft = loadDraft(FINANCE_EXPENSE_DRAFT_KEY)
  if (!draft) return
  if (draft.expenseId) return
  Object.assign(expenseForm, draft)
  ElMessage.success('已恢复上次草稿')
}

const resetForm = () => {
  expenseAttributionOnly.value = false
  expenseForm.expenseId = ''
  expenseForm.applicantStaffId = ''
  expenseForm.applicantName = ''
  expenseForm.status = ''
  expenseForm.expenseTypeId = ''
  expenseForm.expenseItems = [{ expenseTypeId: '', amount: 0, remark: '' }]
  expenseForm.storeId = ''
  expenseForm.prepaidExpenseAccountId = ''
  expenseForm.amount = 0
  expenseForm.expenseParty = ''
  expenseForm.expenseDate = new Date(Date.now() + 8*3600000).toISOString().slice(0, 10)
  expenseForm.accountingMonth = expenseForm.expenseDate.slice(0,7)
  expenseForm.amortizationRange = null
  expenseForm.affectsStoreProfit = true
  expenseForm.profitDeduction = {performanceMonth:'',method:'MANUAL',allocations:[]}
  expenseForm.paymentMethod = 'CORPORATE'
  expenseForm.recipient = {}; expenseForm.attachmentUrls = []
  expenseForm.attributionType = 'STORE'
  expenseForm.attributionMethod = 'AVERAGE'
  expenseForm.allocationStoreIds = []
  expenseForm.allocationAmounts = {}
  expenseForm.companyTargetType = 'store'
  expenseForm.companyTargetId = ''
  expenseForm.rebateSupplierId = ''
  expenseForm.invoiceType = ''
  expenseForm.invoiceNo = ''
  expenseForm.remark = ''
}

const getExpenseStatusType = (status) => {
  const types = {
    draft: 'info',
    pending: 'warning',
    pending_approval: 'warning',
    pending_payment: 'warning',
    processing: 'warning',
    approved: 'success',
    paid: 'success',
    rejected: 'danger',
    withdrawn: 'info'
  }
  return types[status] || 'info'
}

const getExpenseStatusText = (status) => {
  const texts = {
    draft: '草稿',
    pending: '待提交',
    pending_approval: '待审批',
    pending_payment: '待付款',
    processing: '待付款',
    approved: '已审批',
    partial_reimbursement: '部分报销',
    cancelled: '已撤销',
    paid: '已付款',
    rejected: '已拒绝',
    withdrawn: '已撤回'
  }
  return texts[status] || status || '-'
}

const formatDate = (time) => {
  if (!time) return '-'
  return new Date(time).toLocaleDateString('zh-CN')
}

const loadAccountList = async () => {
  try {
    const res = await api.getSettlementAccountsBalance({ ...accountQuery })
    if (res.code === 0) {
      accountList.value = res.data?.list || []
      accountTotal.value = res.data?.pagination?.total || 0
    }
  } catch (err) {
    ElMessage.error('加载账户列表失败')
  }
}

const refreshAccountBalances = async () => {
  await loadAccountList()
  await loadSettlementAccounts()
  ElMessage.success('余额已刷新')
}
const accountTypeText = value => ({
  FUND: '资金账户',
  POLICY_RECEIVABLE: '政策补贴应收',
  CARE_CREDIT: 'Care可用金',
  SUPPLIER_REBATE: '返利账户'
}[value] || '资金账户')

const moveAccount = async (index, direction) => {
  const targetIndex = index + direction
  if (targetIndex < 0 || targetIndex >= accountList.value.length) return

  const sorted = [...accountList.value]
  ;[sorted[index], sorted[targetIndex]] = [sorted[targetIndex], sorted[index]]

  try {
    const res = await api.sortSettlementAccounts({
      items: sorted.map((item, idx) => ({ id: item.account_id, sortOrder: idx }))
    })
    if (res.code === 0) {
      ElMessage.success('排序已更新')
      await loadAccountList()
      await loadSettlementAccounts()
    } else {
      ElMessage.error(res.message || '排序失败')
    }
  } catch (err) {
    ElMessage.error(err?.response?.data?.message || '排序失败')
  }
}

const openAccountDetail = async (row) => {
  accountDetailRow.value = row
  accountDetailBalance.value = row.balance || 0
  accountTxnQuery.page = 1
  await loadAccountTransactions()
  accountDetailVisible.value = true
}

const loadAccountTransactions = async () => {
  if (!accountDetailRow.value) return
  try {
    const res = await api.getAccountTransactions(accountDetailRow.value.account_id, { ...accountTxnQuery })
    if (res.code === 0) {
      accountTransactions.value = res.data?.list || []
      accountTxnTotal.value = res.data?.pagination?.total || 0
      accountDetailBalance.value = res.data?.currentBalance ?? 0
    }
  } catch (err) {
    ElMessage.error('加载流水失败')
  }
}

const openAccountTransactionDialog = async (row) => {
  await loadSettlementAccounts()
  accountTxnForm.accountId = row?.account_id || ''
  accountTxnForm.type = 'income'
  accountTxnForm.amount = 0
  accountTxnForm.description = ''
  accountTxnForm.relatedRef = ''
  restoreAccountTxnDraft()
  accountTxnDialogVisible.value = true
}

const openAccountEdit = (row) => {
  accountEditForm.accountId = row.account_id
  accountEditForm.accountName = row.account_name
  accountEditForm.accountType = row.account_type || 'FUND'
  accountEditForm.supplierId = row.supplier_id || ''
  accountEditForm.bankName = row.bank_name || ''
  accountEditForm.accountNumber = row.account_number || ''
  accountEditVisible.value = true
}

const handleAccountEdit = async () => {
  if (!accountEditForm.accountName) {
    ElMessage.warning('请输入账户名称')
    return
  }
  if (!accountEditForm.accountType) {
    ElMessage.warning('请选择账户类型')
    return
  }
  if (accountEditForm.accountType === 'SUPPLIER_REBATE' && !accountEditForm.supplierId) {
    ElMessage.warning('请选择厂商返利账户对应的厂商')
    return
  }
  accountEditLoading.value = true
  try {
    const res = await api.updateSettlementAccount(accountEditForm.accountId, {
      accountName: accountEditForm.accountName,
      accountType: accountEditForm.accountType,
      supplierId: accountEditForm.accountType === 'SUPPLIER_REBATE' ? accountEditForm.supplierId : null,
      bankName: accountEditForm.bankName,
      accountNumber: accountEditForm.accountNumber
    })
    if (res.code === 0) {
      ElMessage.success('更新成功')
      accountEditVisible.value = false
      loadAccountList()
    } else {
      ElMessage.error(res.message || '更新失败')
    }
  } catch (err) {
    ElMessage.error('更新失败')
  } finally {
    accountEditLoading.value = false
  }
}

const handleAccountTxnSubmit = async () => {
  if (!accountTxnForm.accountId) {
    ElMessage.warning('请选择结算账户')
    return
  }
  if (!accountTxnForm.amount || accountTxnForm.amount <= 0) {
    ElMessage.warning('请输入正确的金额')
    return
  }
  accountTxnLoading.value = true
  try {
    const res = await api.addAccountTransaction({
      accountId: accountTxnForm.accountId,
      type: accountTxnForm.type,
      amount: accountTxnForm.amount,
      description: accountTxnForm.description,
      relatedRef: accountTxnForm.relatedRef
    })
    if (res.code === 0) {
      ElMessage.success('记账成功')
      clearDraft(FINANCE_ACCOUNT_TXN_DRAFT_KEY)
      accountTxnDialogVisible.value = false
      loadAccountList()
      if (accountDetailVisible.value) {
        loadAccountTransactions()
      }
    } else {
      ElMessage.error(res.message || '操作失败')
    }
  } catch (err) {
    const msg = err.response?.data?.message || err.message || '操作失败'
    ElMessage.error(msg)
  } finally {
    accountTxnLoading.value = false
  }
}

const saveAccountTxnDraft = () => {
  saveDraft(FINANCE_ACCOUNT_TXN_DRAFT_KEY, cloneDraft(accountTxnForm))
  ElMessage.success('草稿已保存')
}

const restoreAccountTxnDraft = () => {
  const draft = loadDraft(FINANCE_ACCOUNT_TXN_DRAFT_KEY)
  if (!draft) return
  if (accountTxnForm.accountId && accountTxnForm.accountId !== draft.accountId) return
  Object.assign(accountTxnForm, draft)
  ElMessage.success('已恢复上次草稿')
}
</script>

<style scoped>
.form-help {
  color: #909399;
  font-size: 12px;
  line-height: 1.5;
  margin-top: 4px;
}

.allocation-editor {
  width: 100%;
}

.allocation-row {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 10px;
}




.module-tabs > :deep(.el-tabs__header) {
  display: none;
}

.filter-bar {
  display: flex;
  gap: 12px;
  margin-bottom: 16px;
}
.el-pagination {
  margin-top: 16px;
  justify-content: flex-end;
}
.rebate-summary {
  margin-bottom: 16px;
}
.rebate-summary-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 8px;
  font-size: 14px;
  color: #303133;
}
.rebate-summary-header strong {
  color: #67c23a;
}
.daily-summary {
  margin-top: 12px;
  padding: 10px 16px;
  background: #f5f7fa;
  border-radius: 4px;
  font-size: 14px;
  display: flex;
  align-items: center;
}
.product-settlement-note {
  margin-bottom: 16px;
}
.positive-amount {
  color: #67c23a;
}
.negative-amount {
  color: #f56c6c;
}
.settlement-total {
  margin-top: 12px;
  padding: 10px 16px;
  background: #f5f7fa;
  border-radius: 4px;
  font-size: 14px;
}
.payable-summary {
  display: flex;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 12px;
  padding: 10px 16px;
  background: #f5f7fa;
  border-radius: 4px;
  font-size: 14px;
}
.payable-summary strong {
  color: #303133;
}
.total-amount {
  color: #e6a23c;
  font-size: 16px;
}
.mt-20 {
  margin-top: 20px;
}
.settlement-section {
  margin-top: 20px;
}
.settlement-image-preview {
  display: flex;
  justify-content: center;
  align-items: center;
  min-height: 240px;
}
.settlement-image-preview img {
  max-width: 100%;
  max-height: 70vh;
  object-fit: contain;
}
.expense-detail-attachments {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
}
.expense-item-editor { width:100%; }
.expense-item-row { display:flex; flex-wrap:wrap; align-items:center; gap:8px; margin-bottom:12px; padding-bottom:12px; border-bottom:1px solid #edf1f7; }
.expense-item-row :deep(.el-select) { min-width:145px; }
.expense-form-pair { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 20px; }
.expense-form-pair > * { min-width: 0; }
.expense-form-pair :deep(.el-date-editor.el-input) { width: 100%; }
.expense-total-row { padding: 16px 0 0; margin-bottom: 20px; background: var(--el-fill-color-light); border-radius: 6px; }
.expense-total { color: var(--el-color-primary); font-size: 18px; font-variant-numeric: tabular-nums; }
.expense-item-row { display: grid; grid-template-columns: minmax(145px, 1fr) 150px 32px; }
.expense-line-remark { grid-column: 1 / -1; }
@media (max-width: 760px) {
  .expense-form-pair { grid-template-columns: minmax(0, 1fr); gap: 0; }
}
@media (max-width: 480px) {
  .expense-item-row { grid-template-columns: minmax(0, 1fr) 114px 28px; gap: 6px; }
  .expense-item-row :deep(.el-select) { min-width: 0; }
  .expense-item-row :deep(.el-input-number) { max-width: 100%; }
}
.reimbursement {max-width:820px;margin:auto;font-size:14px}
.claim-heading {display:flex;align-items:center;justify-content:space-between;font-size:16px;margin-bottom:20px}
.claim-total {margin-right:32px;color:var(--el-color-primary)}
.reimbursement :deep(.el-input__wrapper), .reimbursement :deep(.el-select__wrapper) {min-height:40px;box-sizing:border-box}
.reimbursement :deep(.el-date-editor),.reimbursement :deep(.el-input-number){width:100%!important}
.reimbursement .expense-item-row{grid-template-columns:minmax(0,1fr) minmax(0,1fr) auto;background:var(--el-fill-color-lighter);padding:14px;border-radius:10px}
.reimbursement small{color:var(--el-text-color-secondary)}
</style>
<style>
.claim-window .el-dialog__footer{position:sticky;bottom:0;background:var(--el-bg-color);border-top:1px solid var(--el-border-color-lighter);padding:16px;text-align:center;z-index:3}
.claim-window .el-dialog__header{max-width:820px;margin:auto;padding-top:14px}
.claim-window .el-form-item__label{width:auto!important}
.claim-window .el-input-number .el-input__inner{text-align:left}
</style>
