<template>
  <div class="reports-page">
    <el-card>
      <template #header>
        <span>报表统计</span>
      </template>

      <el-tabs v-model="activeTab" class="module-tabs" @tab-change="onTabChange">
        <el-tab-pane label="员工毛利汇总" name="employee-profit-summary" lazy><EmployeeProfitSummary /></el-tab-pane>
        <el-tab-pane label="业务达成" name="achievement" lazy><MonthlyIndicatorReport /></el-tab-pane>
        <el-tab-pane label="经营数据看板" name="dashboard" lazy>
          <BusinessDashboard />
        </el-tab-pane>

        <el-tab-pane v-if="canSeeCare" label="CARE卡可用金" name="care-credit" lazy>
          <CareCreditReport />
        </el-tab-pane>

        <el-tab-pane label="销售报表" name="sales">
          <div class="sales-statement-toolbar">
            <div class="sales-statement-period">
              <span>统计周期</span>
              <el-date-picker v-model="salesStatementPeriod" type="monthrange" value-format="YYYY-MM" format="YYYY年MM月" range-separator="至" start-placeholder="开始月份" end-placeholder="结束月份" unlink-panels />
              <el-date-picker v-model="salesStatementDateRange" type="daterange" value-format="YYYY-MM-DD" range-separator="至" start-placeholder="指定开始日期（优先）" end-placeholder="指定结束日期" clearable />
              <el-button type="primary" :loading="salesStatementLoading" @click="loadSalesReport">查询</el-button>
              <el-button type="success" :loading="salesStatementExporting" :disabled="salesStatementLoading || !salesStatementRows.length" @click="exportSalesStatement">导出 Excel</el-button>
            </div>
            <span class="sales-statement-hint">统计已归档订单和已确认费用</span>
          </div>
          <el-table :data="salesStatementRows" stripe border row-key="storeName" :row-class-name="({ row }) => row.storeName === '合计' ? 'sales-statement-total-row' : ''" v-loading="salesStatementLoading" class="sales-statement-table" empty-text="当前周期暂无已归档销售数据">
            <el-table-column prop="storeId" label="门店编号" width="125" fixed="left" />
            <el-table-column prop="storeName" label="门店名称" width="170" fixed="left" />
            <el-table-column label="经营分析" align="center">
          <el-table-column label="销售额" width="125" align="right"><template #default="{ row }">¥{{ formatMoney(row.salesTotal) }}</template></el-table-column>
          <el-table-column label="门店考核毛利" width="125" align="right"><template #default="{ row }">{{ formatStatementProfit(row.grossProfit) }}</template></el-table-column>
          <el-table-column label="费用" width="125" align="right"><template #default="{ row }">{{ formatStatementProfit(row.expenseTotal) }}</template></el-table-column>
          <el-table-column label="净利润" width="125" align="right"><template #default="{ row }">{{ formatStatementProfit(row.netProfit) }}</template></el-table-column>
          <el-table-column label="毛利率" width="100" align="right"><template #default="{ row }">{{ formatStatementPercent(row.grossProfitRate) }}</template></el-table-column>
          <el-table-column label="费用率" width="100" align="right"><template #default="{ row }">{{ formatStatementPercent(row.expenseRate) }}</template></el-table-column>
          <el-table-column v-for="item in statementMarginCategories" :key="'margin-' + item.key" :label="item.label + '毛利率'" width="115" align="right"><template #default="{ row }">{{ formatStatementPercent(row.categoryGrossProfitRate?.[item.key]) }}</template></el-table-column>
        </el-table-column>
        <el-table-column label="销售收入" align="center">
          <el-table-column label="仅退款" width="115" align="right"><template #default="{ row }">{{ row.refundOnlyAmount == null ? '—' : '¥' + formatMoney(row.refundOnlyAmount) }}</template></el-table-column>
          <el-table-column label="合计" width="125" align="right"><template #default="{ row }">¥{{ formatMoney(row.salesTotal) }}</template></el-table-column>
          <el-table-column v-for="item in statementCategories" :key="'sales-' + item.key" :label="item.label" align="center">
            <el-table-column label="销售额" width="125" align="right"><template #default="{ row }">¥{{ formatMoney(row.sales?.[item.key]) }}</template></el-table-column>
            <el-table-column label="占比" width="85" align="right"><template #default="{ row }">{{ formatStatementPercent(row.salesShare?.[item.key]) }}</template></el-table-column>
          </el-table-column>
        </el-table-column>
        <el-table-column label="毛利构成" align="center">
          <el-table-column label="合计" width="125" align="right"><template #default="{ row }">{{ formatStatementProfit(row.grossProfit) }}</template></el-table-column>
          <el-table-column v-for="item in statementCategories" :key="'profit-' + item.key" :label="item.label" align="center">
            <el-table-column label="毛利" width="125" align="right"><template #default="{ row }">{{ formatStatementProfit(row.categoryGrossProfit?.[item.key]) }}</template></el-table-column>
            <el-table-column label="占比" width="85" align="right"><template #default="{ row }">{{ formatStatementPercent(row.categoryGrossProfitShare?.[item.key]) }}</template></el-table-column>
          </el-table-column>
          <el-table-column label="运营端份额" width="120" align="right"><template #default="{ row }">{{ formatStatementProfit(row.retailOperationsGrossProfit) }}</template></el-table-column>
          <el-table-column label="员工承担费用" width="120" align="right"><template #default="{ row }">{{ formatStatementProfit(row.expensePerformanceDeduction) }}</template></el-table-column>
          <el-table-column label="审批调整及口径差额" width="165" align="right"><template #default="{ row }">{{ formatStatementProfit(row.grossProfitAdjustment) }}</template></el-table-column>
          <el-table-column label="已确认返利（单列）" width="165" align="right"><template #default="{ row }">{{ formatStatementProfit(row.rebate) }}</template></el-table-column>
        </el-table-column>
        <el-table-column label="费用构成" align="center">
          <el-table-column label="合计" width="125" align="right"><template #default="{ row }">{{ formatStatementProfit(row.expenseTotal) }}</template></el-table-column>
          <el-table-column label="固定费用" width="125" align="right"><template #default="{ row }">{{ formatStatementProfit(row.expenses?.fixed) }}</template></el-table-column>
          <el-table-column label="人员费用" width="125" align="right"><template #default="{ row }">{{ formatStatementProfit(row.expenses?.personnel) }}</template></el-table-column>
          <el-table-column label="日常费用" width="125" align="right"><template #default="{ row }">{{ formatStatementProfit(row.expenses?.daily) }}</template></el-table-column>
          <el-table-column label="其他费用" width="125" align="right"><template #default="{ row }">{{ formatStatementProfit(row.expenses?.other) }}</template></el-table-column>
        </el-table-column>
          </el-table>
        </el-tab-pane>

        <el-tab-pane label="库存报表" name="inventory">
          <div class="filter-bar">
            <el-select v-model="inventoryParams.storeId" placeholder="选择门店" clearable>
              <el-option label="全部门店" value="" />
              <el-option v-for="store in stores" :key="store.store_id" :label="store.name" :value="store.store_id" />
            </el-select>
            <el-button type="primary" @click="loadInventoryReport">查询</el-button>
            <el-input v-model="inventoryParams.keyword" clearable placeholder="商品编码 / 商品 / PN / SN" style="width:240px" />
            <el-select v-model="inventoryParams.category" clearable filterable placeholder="分类（包含下级）" style="width:240px"><el-option v-for="item in inventoryMeta.categoryOptions || []" :key="item" :label="item" :value="item" /></el-select>
            <el-select v-model="inventoryParams.inventoryType" clearable placeholder="库存状态" style="width:150px"><el-option v-for="item in inventoryTypes" :key="item.value" :value="item.value" :label="item.label" /></el-select>
            <el-checkbox-group v-model="inventoryDimensions"><el-checkbox value="category">分类</el-checkbox><el-checkbox value="store">门店</el-checkbox><el-checkbox value="product">产品</el-checkbox></el-checkbox-group>
            <el-button type="success" :disabled="!inventoryMeta.asOf" :loading="inventoryExporting" @click="exportInventory">导出全部结果</el-button>
          </div>
          <el-popover trigger="click" placement="bottom-start" :width="480">
            <template #reference><el-button link>统计口径</el-button></template>
            <p v-if="inventoryMeta.costBasis">{{ inventoryMeta.costBasis }}</p>
            <p v-if="inventoryMeta.taxBasis">{{ inventoryMeta.taxBasis }}</p>
            <div>统计时点：{{ inventoryMeta.asOf ? formatDateTime(inventoryMeta.asOf) : '—' }}；明确服务/虚拟项已单列 {{ inventoryMeta.excludedQuantity ?? '—' }} 件；仍保留的实物属性待核对项 {{ inventoryMeta.scopePendingQuantity ?? '—' }} 件。</div>
          </el-popover>
          <el-button v-if="inventoryExcluded.length" link @click="inventoryExcludedVisible=true">查看单列服务/虚拟项</el-button>
          <el-dialog v-model="inventoryExcludedVisible" title="单列服务/虚拟项（不计入实物汇总）" width="1100px"><el-table :data="inventoryExcluded" border><el-table-column prop="storeName" label="门店" width="140" /><el-table-column prop="productName" label="商品" min-width="230" /><el-table-column prop="quantity" label="数量" width="90" /><el-table-column prop="reason" label="单列原因" min-width="180" /></el-table></el-dialog>

          <div class="summary-row">
            <div class="summary-item">在库数量（含范围待核对项）：<strong>{{ inventorySummary.totalCount ?? '—' }}</strong></div>
            <div class="summary-item">实际采购成本：<strong>{{ inventoryAmount(inventorySummary.actualCostAmount) }}</strong></div>
            <div class="summary-item">扣税后采购成本：<strong>{{ inventoryAmount(inventorySummary.actualNetCostAmount) }}</strong></div>
            <div class="summary-item">已确认零成本：<strong>{{ inventorySummary.confirmedZeroCount ?? '—' }} 件</strong></div>
          </div>

          <el-table :data="inventoryData" stripe border v-loading="inventoryLoading">
            <el-table-column v-if="inventoryMeta.dimensions?.includes('category')" prop="category" label="商品分类" min-width="220" />
            <el-table-column v-if="inventoryMeta.dimensions?.includes('store')" prop="storeName" label="门店" width="150" />
            <el-table-column v-if="inventoryMeta.dimensions?.includes('product')" prop="productCode" label="商品编码" width="120" />
            <el-table-column v-if="inventoryMeta.dimensions?.includes('product')" prop="productName" label="商品" min-width="240" />
            <el-table-column prop="totalCount" label="在库数量" width="100" />
            <el-table-column v-for="item in inventoryTypes" :key="item.value" :prop="item.value" :label="item.label" width="85" />
            <el-table-column label="实际采购成本" width="145">
              <template #default="{row}">{{ inventoryAmount(row.actualCostAmount) }}</template>
            </el-table-column>
            <el-table-column label="扣税后采购成本" width="160">
              <template #default="{row}">{{ inventoryAmount(row.actualNetCostAmount) }}</template>
            </el-table-column>
            <el-table-column v-for="item in inventoryAgeBuckets" :key="item.key" :label="item.label" width="170"><template #default="{row}">{{ row[item.key] }} 件 / {{ inventoryAmount(row.ageAmounts[item.key]) }}</template></el-table-column>
            <el-table-column label="操作" width="100" fixed="right"><template #default="{row}"><el-button link type="primary" @click="openInventoryDetails(row)">查看明细</el-button></template></el-table-column>
          </el-table>
          <el-pagination :current-page="inventoryPage" :page-size="50" :total="inventoryTotal" layout="total, prev, pager, next" @current-change="changeInventoryPage" />
          <el-dialog v-model="inventoryDetailVisible" title="库存来源明细" width="1100px">
            <el-table :data="inventoryDetails" border v-loading="inventoryDetailLoading">
              <el-table-column prop="storeName" label="门店" width="130" /><el-table-column prop="productName" label="商品" min-width="220" />
              <el-table-column prop="pn" label="PN" width="150" /><el-table-column prop="sn" label="SN" width="160" /><el-table-column prop="location" label="库位" width="120" />
              <el-table-column prop="typeName" label="状态" width="90" /><el-table-column prop="quantity" label="数量" width="80" />
              <el-table-column label="实际采购成本" width="140"><template #default="{row}">{{ inventoryAmount(row.costAmount) }}</template></el-table-column>
              <el-table-column label="扣税后采购成本" width="150"><template #default="{row}">{{ inventoryAmount(row.netEstimate) }}</template></el-table-column>
              <el-table-column prop="costSource" label="成本来源" min-width="200" />
              <el-table-column prop="invoiceType" label="采购凭证" width="120" />
              <el-table-column prop="purchaseRequestNo" label="关联采购单" min-width="180" />
              <el-table-column prop="sourceInboundNo" label="关联入库单" min-width="180" />
              <el-table-column prop="invoiceSource" label="票据依据" min-width="140" />
              <el-table-column prop="invoiceNos" label="关联发票号码" min-width="170" />
              <el-table-column prop="evidenceReason" label="关联说明/待核实原因" min-width="260" />
              <el-table-column label="已有采购候选" min-width="220"><template #default="{row}">{{ row.sourceCandidates?.map(item => item.requestNo).join('、') || '—' }}</template></el-table-column>
              <el-table-column prop="scopeWarning" label="实物范围提示" min-width="170" />
              <el-table-column label="首次入库时间" width="170"><template #default="{row}">{{ row.inboundTime ? formatDateTime(row.inboundTime) : '未知' }}</template></el-table-column>
            </el-table>
            <el-pagination :current-page="inventoryDetailPage" :page-size="50" :total="inventoryDetailTotal" layout="total, prev, pager, next" @current-change="loadInventoryDetails" />
          </el-dialog>

          <div class="chart-container">
            <div ref="inventoryChartRef" class="chart"></div>
          </div>
        </el-tab-pane>

        <el-tab-pane label="员工业绩统计" name="employee">
          <div class="filter-bar">
            <el-date-picker
              v-model="employeeParams.dateRange"
              type="daterange"
              range-separator="至"
              start-placeholder="开始日期"
              end-placeholder="结束日期"
              value-format="YYYY-MM-DD"
            />
            <el-select v-model="employeeParams.storeId" placeholder="输入关键词选择门店" filterable clearable style="width: 200px">
              <el-option label="全部门店" value="" />
              <el-option v-for="store in stores" :key="store.store_id" :label="store.name" :value="store.store_id" />
            </el-select>
            <el-select v-model="employeeParams.staffName" placeholder="输入关键词选择员工" filterable clearable style="width: 200px">
              <el-option label="全部员工" value="" />
              <el-option v-for="name in employeeOptions" :key="name" :label="name" :value="name" />
            </el-select>
            <el-input v-model="employeeParams.orderNo" placeholder="订单号" clearable style="width: 190px" @keyup.enter="loadEmployeePerformance" />
            <el-button type="primary" @click="loadEmployeePerformance">查询</el-button>
            <el-button v-if="employeeCanViewProfit" type="success" :loading="employeeExporting" @click="exportEmployeeProfits">导出毛利明细</el-button>
            <el-button @click="openAdjustmentCenter('mine')">我的毛利调整</el-button>
            <el-button v-if="canReviewAdjustments" type="warning" @click="openAdjustmentCenter('review')">待我审核</el-button>
          </div>

          <el-alert
            v-if="employeeSummary.legacyOrderCount > 0"
            type="warning"
            :closable="false"
            style="margin-bottom: 16px"
            :title="`有 ${employeeSummary.legacyOrderCount} 笔历史订单未保存归档毛利，当前使用旧成本口径兼容展示，建议由授权账号逐单重算。`"
          />

          <div class="summary-row">
            <div class="summary-item">订单数：<strong>{{ employeeSummary.orderCount || 0 }}</strong></div>
            <div class="summary-item">退单数：<strong>{{ employeeSummary.returnCount || 0 }}</strong></div>
            <div class="summary-item">销售额：<strong>¥{{ formatMoney(employeeSummary.totalAmount) }}</strong></div>
            <div class="summary-item">实收：<strong>¥{{ formatMoney(employeeSummary.actualPayment) }}</strong></div>
            <div class="summary-item">基础毛利：<strong>¥{{ formatMoney(employeeSummary.baseGrossProfit) }}</strong></div>
            <div class="summary-item">期间 Care 抵扣：<strong :class="Number(employeeSummary.careCreditAdjustment || 0) >= 0 ? 'profit-positive' : 'profit-negative'">{{ Number(employeeSummary.careCreditAdjustment || 0) >= 0 ? '+' : '-' }}¥{{ formatMoney(Math.abs(employeeSummary.careCreditAdjustment || 0)) }}</strong></div>
            <div class="summary-item">期间其他调整：<strong :class="Number(employeeSummary.otherApprovedAdjustment || 0) >= 0 ? 'profit-positive' : 'profit-negative'">{{ Number(employeeSummary.otherApprovedAdjustment || 0) >= 0 ? '+' : '-' }}¥{{ formatMoney(Math.abs(employeeSummary.otherApprovedAdjustment || 0)) }}</strong></div>
            <div v-if="employeeSummary.cumulativeOrderAdjustment != null" class="summary-item">
              所查订单累计调整：<strong>{{ Number(employeeSummary.cumulativeOrderAdjustment) >= 0 ? '+' : '-' }}¥{{ formatMoney(Math.abs(employeeSummary.cumulativeOrderAdjustment)) }}</strong>
            </div>
            <div class="summary-item">业绩毛利：<strong>¥{{ formatMoney(employeeSummary.grossProfit) }}</strong></div>
            <div v-if="employeeCanViewProfit" class="summary-item">费用扣减：<strong class="profit-negative">¥{{ formatMoney(employeeSummary.expensePerformanceDeduction) }}</strong></div>
            <div v-if="employeeCanViewProfit" class="summary-item">扣减后毛利：<strong :class="Number(employeeSummary.netGrossProfit || 0) >= 0 ? 'profit-positive' : 'profit-negative'">¥{{ formatMoney(employeeSummary.netGrossProfit) }}</strong></div>
          </div>

          <el-table
            v-if="employeeCanViewProfit && !employeeLoading && appliedEmployeeName && appliedEmployeeName === employeeParams.staffName && (employeeSummary.expenseDeductions || []).length"
            :data="employeeSummary.expenseDeductions"
            stripe
            border
            size="small"
            style="margin: 16px 0"
          >
            <el-table-column prop="staffName" label="员工" width="130" />
            <el-table-column prop="amount" label="费用扣减毛利" width="150">
              <template #default="{ row }"><span class="profit-negative">-¥{{ formatMoney(row.amount) }}</span></template>
            </el-table-column>
          </el-table>

          <el-table :data="employeeData" stripe border v-loading="employeeLoading">
            <el-table-column type="expand">
              <template #default="{ row }">
                <div class="profit-process">
                  <div class="process-line">{{ row.calculation?.revenueNote }}</div>
                  <div class="process-line">整单毛利：{{ row.calculation?.orderFormula }}</div>
                  <div v-if="row.entryType !== 'return' && row.careCostAmount" class="process-line">
                    Care 商品成本 -¥{{ formatMoney(row.careCostAmount) }} 已计入基础毛利；
                    可用金抵扣 {{ row.careCreditAdjustment >= 0 ? '+' : '-' }}¥{{ formatMoney(Math.abs(row.careCreditAdjustment)) }}；
                    净计入员工成本 ¥{{ formatMoney(row.careCostAmount - row.careCreditAdjustment) }}
                  </div>
                  <el-table v-if="row.approvalAdjustments?.length" :data="row.approvalAdjustments" size="small" border>
                    <el-table-column prop="adjustmentNo" label="审批单号" min-width="180" />
                    <el-table-column prop="typeName" label="调整类型" min-width="140" />
                    <el-table-column prop="product" label="商品及 SN" min-width="200" />
                    <el-table-column prop="reason" label="调整原因" min-width="150" />
                    <el-table-column label="审批通过 / 入账时间" min-width="185">
                      <template #default="{ row: adjustment }">
                        <div v-if="adjustment.approvedAt">{{ formatDateTime(adjustment.approvedAt) }}</div>
                        <div>{{ formatDateTime(adjustment.postingTime) }}</div>
                      </template>
                    </el-table-column>
                    <el-table-column label="定价或开票金额调整" min-width="165">
                      <template #default="{ row: adjustment }">
                        <span v-if="adjustment.beforeValue != null && adjustment.afterValue != null">¥{{ formatMoney(adjustment.beforeValue) }} → ¥{{ formatMoney(adjustment.afterValue) }}</span>
                        <span v-else>—</span>
                      </template>
                    </el-table-column>
                    <el-table-column label="销售毛利调整" min-width="180">
                      <template #default="{ row: adjustment }">
                        <div v-if="adjustment.salesBefore != null && adjustment.salesAfter != null">¥{{ formatMoney(adjustment.salesBefore) }} → ¥{{ formatMoney(adjustment.salesAfter) }}</div>
                        <div>{{ adjustment.amount >= 0 ? '+' : '−' }}¥{{ formatMoney(Math.abs(adjustment.amount)) }}</div>
                      </template>
                    </el-table-column>
                    <el-table-column v-if="row.approvalAdjustments.some(adjustment => adjustment.productDelta != null)" label="产品端毛利调整" min-width="180">
                      <template #default="{ row: adjustment }">
                        <span v-if="adjustment.productDelta != null">¥{{ formatMoney(adjustment.productBefore) }} → ¥{{ formatMoney(adjustment.productAfter) }}</span>
                        <span v-else>—</span>
                      </template>
                    </el-table-column>
                  </el-table>
                  <template v-if="row.calculation?.snapshot">
                    <el-descriptions class="snapshot-breakdown" :column="5" border size="small">
                      <el-descriptions-item label="用户应收">
                        <span class="profit-positive">+¥{{ formatMoney(row.calculation.snapshot.receivableAmount) }}</span>
                      </el-descriptions-item>
                      <el-descriptions-item label="商品定价">
                        <span class="profit-negative">-¥{{ formatMoney(row.calculation.snapshot.productPricingAmount) }}</span>
                      </el-descriptions-item>
                      <el-descriptions-item label="支付手续费">
                        <span class="profit-negative">-¥{{ formatMoney(row.calculation.snapshot.paymentFeeAmount) }}</span>
                      </el-descriptions-item>
                      <el-descriptions-item label="增值税">
                        <span class="profit-negative">-¥{{ formatMoney(row.calculation.snapshot.vatAmount) }}</span>
                        <small v-if="row.calculation.snapshot.mallCouponInvoiceAmount > 0" style="display: block">
                          商品 ¥{{ formatMoney(row.calculation.snapshot.productVatAmount) }} · 商场券 ¥{{ formatMoney(row.calculation.snapshot.mallCouponVatAmount) }}
                        </small>
                      </el-descriptions-item>
                      <el-descriptions-item label="补录净额">
                        <span :class="Number(row.calculation.snapshot.supplementAmount || 0) >= 0 ? 'profit-positive' : 'profit-negative'">
                          {{ Number(row.calculation.snapshot.supplementAmount || 0) >= 0 ? '+' : '' }}¥{{ formatMoney(row.calculation.snapshot.supplementAmount) }}
                        </span>
                      </el-descriptions-item>
                      <el-descriptions-item label="运费">
                        <span class="profit-negative">-¥{{ formatMoney(row.calculation.snapshot.freightCostAmount) }}</span>
                      </el-descriptions-item>
                      <el-descriptions-item label="开票金额">¥{{ formatMoney(row.calculation.snapshot.invoiceAmount) }}</el-descriptions-item>
                      <el-descriptions-item label="外调费">
                        <span class="profit-negative">-¥{{ formatMoney(row.calculation.snapshot.externalAdjustmentFee) }}</span>
                      </el-descriptions-item>
                      <el-descriptions-item label="基础毛利">
                        <strong :class="Number(row.calculation.snapshot.grossProfitAmount || 0) >= 0 ? 'profit-positive' : 'profit-negative'">
                          ¥{{ formatMoney(row.calculation.snapshot.grossProfitAmount) }}
                        </strong>
                      </el-descriptions-item>
                    </el-descriptions>

                    <el-table v-if="row.calculation.snapshot.paymentDetails?.length" :data="row.calculation.snapshot.paymentDetails" size="small" border class="snapshot-detail-table">
                      <el-table-column label="支付方式" min-width="150">
                        <template #default="{ row: detail }">{{ detail.method || detail.paymentMethod || '-' }}</template>
                      </el-table-column>
                      <el-table-column label="支付金额" width="120">
                        <template #default="{ row: detail }">¥{{ formatMoney(detail.amount) }}</template>
                      </el-table-column>
                      <el-table-column label="手续费率" width="110">
                        <template #default="{ row: detail }">{{ Number(detail.taxRate || 0) }}%</template>
                      </el-table-column>
                      <el-table-column label="手续费" width="120">
                        <template #default="{ row: detail }"><span class="profit-negative">-¥{{ formatMoney(detail.fee) }}</span></template>
                      </el-table-column>
                    </el-table>

                    <el-table v-if="row.calculation.snapshot.supplementDetails?.length" :data="row.calculation.snapshot.supplementDetails" size="small" border class="snapshot-detail-table">
                      <el-table-column label="补录项目" min-width="180">
                        <template #default="{ row: detail }">{{ detail.itemName || detail.content || '补录' }}</template>
                      </el-table-column>
                      <el-table-column label="方向" width="100">
                        <template #default="{ row: detail }">{{ detail.amountType === 'decrease' ? '扣减' : '增加' }}</template>
                      </el-table-column>
                      <el-table-column label="金额" width="130">
                        <template #default="{ row: detail }">
                          <span :class="detail.amountType === 'decrease' ? 'profit-negative' : 'profit-positive'">
                            {{ detail.amountType === 'decrease' ? '-' : '+' }}¥{{ formatMoney(detail.amount) }}
                          </span>
                        </template>
                      </el-table-column>
                    </el-table>

                    <el-table v-if="row.calculation.snapshot.freightCostDetails?.length" :data="row.calculation.snapshot.freightCostDetails" size="small" border class="snapshot-detail-table">
                      <el-table-column label="运费来源" min-width="160">
                        <template #default="{ row: detail }">{{ detail.sourceNo || detail.platformName || detail.sourceType || '-' }}</template>
                      </el-table-column>
                      <el-table-column prop="snCode" label="SN" min-width="150" />
                      <el-table-column prop="quantity" label="数量" width="80" />
                      <el-table-column label="运费" width="130">
                        <template #default="{ row: detail }"><span class="profit-negative">-¥{{ formatMoney(detail.amount) }}</span></template>
                      </el-table-column>
                    </el-table>
                  </template>
                  <div v-if="row.participantAllocations?.length" class="snapshot-detail-table">
                    <strong>员工业绩毛利分配</strong>
                    <el-table :data="row.participantAllocations" size="small" border>
                      <el-table-column prop="employeeName" label="销售人" min-width="110" />
                      <el-table-column label="身份" width="90">
                        <template #default="{ row: participant }">{{ participant.role === 'primary' ? '主销售' : '辅助销售' }}</template>
                      </el-table-column>
                      <el-table-column label="分配依据" min-width="120">
                        <template #default="{ row: participant }">{{ row.entryType === 'return' ? '按原销售记录冲回' : participant.role === 'primary' && row.customAllocation ? '剩余毛利' : Number(participant.fixedAmount) > 0 ? `固定 ¥${formatMoney(participant.fixedAmount)}` : Number(participant.ratio) > 0 ? `${participant.ratio}%` : '平均分配' }}</template>
                      </el-table-column>
                      <el-table-column label="基础毛利" width="115">
                        <template #default="{ row: participant }">¥{{ formatMoney(participant.baseGrossProfit) }}</template>
                      </el-table-column>
                      <el-table-column label="业绩毛利" width="115">
                        <template #default="{ row: participant }">¥{{ formatMoney(participant.grossProfit) }}</template>
                      </el-table-column>
                    </el-table>
                  </div>
                  <el-table :data="row.calculation?.items || []" size="small" border>
                    <el-table-column prop="productName" label="商品" min-width="180" />
                    <el-table-column prop="pnCode" label="PN" width="130" />
                    <el-table-column prop="snCode" label="SN" width="130" />
                    <el-table-column prop="quantity" label="数量" width="70" />
                    <el-table-column label="销售小计" width="110">
                      <template #default="{ row: item }">¥{{ formatMoney(item.allocatedRevenue) }}</template>
                    </el-table-column>
                    <el-table-column label="产品定价" width="100">
                      <template #default="{ row: item }">¥{{ formatMoney(item.unitCost) }}</template>
                    </el-table-column>
                    <el-table-column label="定价合计" width="100">
                      <template #default="{ row: item }">¥{{ formatMoney(item.costAmount) }}</template>
                    </el-table-column>
                    <el-table-column prop="formula" label="毛利计算" min-width="180" />
                  </el-table>
                </div>
              </template>
            </el-table-column>
            <el-table-column label="业务类型" width="100">
              <template #default="{ row }"><el-tag :type="row.entryType === 'return' ? 'danger' : 'success'">{{ row.entryType === 'return' ? '退单冲回' : row.entryType === 'performance_adjustment' ? '审批调整' : row.entryType === 'invoice_adjustment' ? '\u5f00\u7968\u6bdb\u5229\u8c03\u6574' : row.entryType === 'reward_redemption' ? '积分兑换核销' : '销售' }}</el-tag></template>
            </el-table-column>
            <el-table-column prop="orderNo" label="销售/退单号" width="180" />
            <el-table-column prop="sourceOrderNo" label="关联原销售单" width="180" />
            <el-table-column prop="orderTime" label="时间" width="160">
              <template #default="{ row }">{{ formatDateTime(row.orderTime) }}</template>
            </el-table-column>
            <el-table-column prop="employeeName" label="员工" width="100" />
            <el-table-column prop="storeName" label="门店" width="120" />
            <el-table-column prop="customerName" label="客户" width="100" />
            <el-table-column label="实收" width="100">
              <template #default="{ row }">¥{{ formatMoney(row.actualPayment) }}</template>
            </el-table-column>
            <el-table-column label="产品定价" width="100">
              <template #default="{ row }">¥{{ formatMoney(row.totalCost) }}</template>
            </el-table-column>
            <el-table-column label="基础毛利" width="105">
              <template #default="{ row }">
                ¥{{ formatMoney(row.baseGrossProfit) }}
                <el-tooltip v-if="row.grossProfitSource === 'legacy_fallback'" content="历史订单兼容口径" placement="top">
                  <el-tag size="small" type="warning">旧</el-tag>
                </el-tooltip>
              </template>
            </el-table-column>
            <el-table-column label="Care可用金抵扣" width="145">
              <template #default="{ row }">
                <span :class="row.careCreditAdjustment >= 0 ? 'profit-positive' : 'profit-negative'">
                  {{ row.careCreditAdjustment >= 0 ? '+' : '-' }}¥{{ formatMoney(Math.abs(row.careCreditAdjustment)) }}
                </span>
              </template>
            </el-table-column>
            <el-table-column label="其他调整" width="105">
              <template #default="{ row }">
                <span :class="row.otherApprovedAdjustment >= 0 ? 'profit-positive' : 'profit-negative'">{{ row.otherApprovedAdjustment >= 0 ? '+' : '-' }}¥{{ formatMoney(Math.abs(row.otherApprovedAdjustment)) }}</span>
              </template>
            </el-table-column>
            <el-table-column label="业绩毛利" width="110">
              <template #default="{ row }">
                <span :class="row.grossProfit >= 0 ? 'profit-positive' : 'profit-negative'">¥{{ formatMoney(row.grossProfit) }}</span>
              </template>
            </el-table-column>
            <el-table-column label="毛利率" width="90">
              <template #default="{ row }">{{ row.grossRate }}%</template>
            </el-table-column>
            <el-table-column label="操作" width="155" fixed="right">
              <template #default="{ row }">
                <el-button v-if="!['reward_redemption','invoice_adjustment','performance_adjustment'].includes(row.entryType)" link type="primary" @click="openAdjustmentApply(row)">申请业务纠错</el-button>
                <el-button v-if="!['reward_redemption','invoice_adjustment','performance_adjustment'].includes(row.entryType)" link @click="openOrderAdjustments(row)">记录</el-button>
                <span v-if="row.entryType === 'reward_redemption'">核销时确认</span>
              </template>
            </el-table-column>
          </el-table>

          <el-pagination
            v-model:current-page="employeeParams.page"
            v-model:page-size="employeeParams.pageSize"
            :total="employeeTotal"
            :page-sizes="[10, 20, 50]"
            layout="total, sizes, prev, pager, next"
            @size-change="loadEmployeePerformance"
            @current-change="loadEmployeePerformance"
          />
        </el-tab-pane>
      </el-tabs>
    </el-card>

    <el-dialog v-model="adjustmentApplyVisible" title="订单业务纠错申请" width="1100px" @closed="resetAdjustmentForm">
      <el-form label-width="100px">
        <el-form-item label="订单">
          <span>{{ adjustmentOrder?.orderNo }} / {{ adjustmentOrder?.employeeName }}</span>
        </el-form-item>
        <el-form-item label="基础毛利">¥{{ formatMoney(adjustmentOrder?.baseGrossProfit) }}</el-form-item>
        <el-form-item label="纠错类型">
          <el-select v-model="adjustmentForm.adjustmentType" @change="onCorrectionTypeChange">
            <el-option label="结算定价错误" value="price_correction" />
            <el-option :label="correctionInvoiceStatus === '不开票' ? '补开票' : '开票金额更正'" value="invoice_amount" />
            <el-option v-if="historicalMallCouponAvailable || (correctionInvoiceStatus && correctionInvoiceStatus !== '不开票')" :label="historicalMallCouponAvailable ? '商场券税费差额调整' : '历史税费差额调整'" value="historical_tax" />
            <el-option label="二手回收增加毛利" value="used_recovery" />
          </el-select>
        </el-form-item>
        <el-alert v-if="correctionError && !isUsedRecovery" :title="correctionError" type="warning" :closable="false" />
        <el-alert v-if="adjustmentForm.adjustmentType === 'price_correction' && !correctionLoading && !correctionError && !correctionOptions.length" title="本订单无可纠错的公司结算定价商品；可按实际情况选择开票金额纠错。" type="warning" :closable="false" />
        <el-form-item v-if="adjustmentForm.adjustmentType === 'price_correction'" label="订单商品" required>
          <el-select v-model="adjustmentForm.itemId" :loading="correctionLoading" placeholder="选择需纠错的商品 / SN" style="width:100%" @change="onCorrectionItemChange">
            <el-option v-for="item in correctionOptions" :key="item.itemId" :label="item.label" :value="item.itemId" />
          </el-select>
        </el-form-item>
        <el-form-item v-if="adjustmentForm.adjustmentType === 'price_correction'" label="正确定价" required>
          <el-input-number v-model="adjustmentForm.unitPrice" :min="0" :max="999999999.99" :precision="2" controls-position="right" style="width: 220px" />
        </el-form-item>
        <el-form-item v-if="adjustmentForm.adjustmentType === 'invoice_amount'" label="开票类型" required><el-select v-model="adjustmentForm.invoiceStatus" :disabled="correctionInvoiceStatus !== '不开票'"><el-option v-for="type in ['普通发票','增值税发票','开专票']" :key="type" :label="type" :value="type" /></el-select><span style="margin-left:12px">原类型：{{ correctionInvoiceStatus || '待核实' }}</span></el-form-item>
        <el-form-item label="差额归属">审批通过当月单独计入，保留原归档毛利</el-form-item>
        <el-form-item v-if="adjustmentForm.adjustmentType === 'invoice_amount'" label="原开票金额"><span v-if="correctionInvoiceAmount !== null">¥{{ formatMoney(correctionInvoiceAmount) }}</span><span v-else>待核实</span></el-form-item>
        <el-form-item v-if="adjustmentForm.adjustmentType === 'invoice_amount'" label="正确开票金额" required><el-input-number v-model="adjustmentForm.invoiceAmount" :min="0" :max="999999999.99" :precision="2" placeholder="请输入新的开票金额" controls-position="right" style="width:220px" /></el-form-item>
        <template v-if="isUsedRecovery">
          <el-form-item label="实际净收益" required>
            <el-input-number v-model="adjustmentForm.netProfit" :min="0.01" :max="999999999.99" :precision="2" controls-position="right" style="width:220px" />
          </el-form-item>
          <el-form-item label="凭据编号" required>
            <el-input v-model.trim="adjustmentForm.recoveryReference" maxlength="128" placeholder="填写本笔回收或转售收益的唯一凭据编号" />
          </el-form-item>
        </template>
        <el-form-item v-if="(adjustmentForm.adjustmentType === 'price_correction' && adjustmentForm.unitPrice === 0) || (adjustmentForm.adjustmentType === 'invoice_amount' && adjustmentForm.invoiceAmount === 0)" label="零元确认"><el-checkbox v-model="adjustmentForm.confirmZero">{{ adjustmentForm.adjustmentType === 'invoice_amount' ? '确认本订单开票金额为零元，开票类型保持不变' : '确认本商品结算定价为零元' }}</el-checkbox></el-form-item>
        <el-form-item :label="isUsedRecovery ? '结算依据' : adjustmentForm.adjustmentType === 'price_correction' ? '定价依据' : '票税依据'" required>
          <el-input v-model="adjustmentForm.evidence" type="textarea" :rows="2" maxlength="2000" show-word-limit :placeholder="isUsedRecovery ? '说明回收支出、转售收入、直接费用及结算凭据' : '填写发票、合同、已批准通知等凭据编号及内容'" />
        </el-form-item>
        <el-form-item :label="isUsedRecovery ? '收益说明' : '错误说明'" required>
          <el-input v-model="adjustmentForm.reason" type="textarea" :rows="4" maxlength="1000" show-word-limit />
        </el-form-item>
        <el-form-item label="影响预览">
          <el-button :loading="correctionPreviewing" :disabled="!canPreviewCorrection" @click="previewCorrection">预览纠错影响</el-button>
        </el-form-item>
        <el-descriptions v-if="correctionPreview" :column="1" border>
          <el-descriptions-item v-if="adjustmentForm.adjustmentType === 'price_correction'" label="结算定价">¥{{ formatMoney(correctionPreview.beforeUnitPrice) }} → ¥{{ formatMoney(correctionPreview.afterUnitPrice) }}</el-descriptions-item>
          <el-descriptions-item v-else-if="!isUsedRecovery" label="开票金额">¥{{ formatMoney(correctionPreview.beforeInvoiceAmount) }} → ¥{{ formatMoney(correctionPreview.afterInvoiceAmount) }}</el-descriptions-item>
          <el-descriptions-item v-if="!isUsedRecovery && adjustmentForm.adjustmentType !== 'price_correction'" label="开票类型">{{ correctionPreview.beforeInvoiceStatus }} → {{ correctionPreview.afterInvoiceStatus }}</el-descriptions-item>
          <el-descriptions-item label="差额归属月份">以最终审批通过月份为准</el-descriptions-item>
          <el-descriptions-item v-if="!isUsedRecovery && adjustmentForm.adjustmentType !== 'price_correction'" label="税费扣减">¥{{ formatMoney(correctionPreview.vatBefore) }} → ¥{{ formatMoney(correctionPreview.vatAfter) }}</el-descriptions-item>
          <el-descriptions-item v-if="isUsedRecovery" label="新增销售端毛利">+¥{{ formatMoney(correctionPreview.salesDelta) }}</el-descriptions-item>
          <el-descriptions-item v-else label="销售端毛利">¥{{ formatMoney(correctionPreview.salesBefore) }} → ¥{{ formatMoney(correctionPreview.salesAfter) }}（变化 ¥{{ formatMoney(correctionPreview.salesDelta) }}）</el-descriptions-item>
          <el-descriptions-item label="处理说明">{{ correctionPreview.note }}</el-descriptions-item>
        </el-descriptions>
        <el-form-item label="证明附件">
          <el-upload
            v-model:file-list="adjustmentUploadFiles"
            :auto-upload="false"
            multiple
            :limit="5"
            accept=".jpg,.jpeg,.png,.pdf,.xls,.xlsx,.doc,.docx"
            :on-change="handleAdjustmentFileChange"
            :on-remove="handleAdjustmentFileChange"
          >
            <el-button>选择文件</el-button>
            <template #tip><div class="el-upload__tip">最多5个，单个不超过10MB</div></template>
          </el-upload>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="adjustmentApplyVisible = false">取消</el-button>
        <el-button type="primary" :loading="adjustmentSubmitting" :disabled="!correctionPreview || !canPreviewCorrection || correctionPreviewing" @click="submitAdjustment">提交申请</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="adjustmentCenterVisible" :title="adjustmentCenterTitle" width="1100px">
      <el-table :data="adjustmentData" stripe border v-loading="adjustmentLoading" max-height="520">
        <el-table-column prop="adjustment_no" label="申请单号" width="190" />
        <el-table-column prop="order_no" label="订单号" width="175" />
        <el-table-column prop="employee_name" label="业绩员工" width="100" />
        <el-table-column prop="applicant_name" label="申请人" width="90" />
        <el-table-column label="纠错内容 / 历史调整" min-width="260">
          <template #default="{ row }">
            <div v-if="row.adjustment_type === 'used_recovery'">
              <div>{{ row.correction_type_name }}　+¥{{ formatMoney(row.correction_sales_delta) }}</div>
              <div>凭据：{{ row.correction_reference }} · 归属：{{ row.correction_target_month }}</div>
              <div>依据：{{ row.correction_evidence }}</div>
            </div>
            <div v-else-if="['price_correction', 'invoice_amount', 'historical_tax'].includes(row.adjustment_type)">
              <div>{{ row.correction_type_name }}</div>
              <div>{{ row.correction_product }}</div>
              <div v-if="row.adjustment_type === 'price_correction'">结算定价：¥{{ formatMoney(row.correction_before_price) }} → ¥{{ formatMoney(row.correction_after_price) }}</div>
              <template v-else><div v-if="row.correction_after_invoice_status">开票类型：{{ row.correction_before_invoice_status }} → {{ row.correction_after_invoice_status }}；差额归属：{{ row.correction_target_month }}</div><div>开票金额：¥{{ formatMoney(row.correction_before_invoice_amount) }} → ¥{{ formatMoney(row.correction_after_invoice_amount) }}</div><div>税费扣减：¥{{ formatMoney(row.correction_vat_before) }} → ¥{{ formatMoney(row.correction_vat_after) }}</div></template>
              <div>销售端毛利：¥{{ formatMoney(row.correction_sales_before) }} → ¥{{ formatMoney(row.correction_sales_after) }}</div>
              <div>依据：{{ row.correction_evidence }}</div>
            </div>
            <span v-else :class="Number(row.signed_amount) >= 0 ? 'profit-positive' : 'profit-negative'">
              {{ Number(row.signed_amount) >= 0 ? '+' : '' }}¥{{ formatMoney(row.signed_amount) }}
            </span>
          </template>
        </el-table-column>
        <el-table-column prop="reason" label="原因" min-width="180" show-overflow-tooltip />
        <el-table-column label="状态" width="115">
          <template #default="{ row }"><el-tag :type="adjustmentStatusType(row.status)">{{ row.approval_node_name || adjustmentStatusText(row.status) }}</el-tag></template>
        </el-table-column>
        <el-table-column label="附件" min-width="140">
          <template #default="{ row }">
            <el-button
              v-for="file in row.attachments || []"
              :key="file.attachment_id"
              link
              type="primary"
              @click="downloadAdjustmentAttachment(file)"
            >{{ file.original_name }}</el-button>
            <span v-if="!(row.attachments || []).length">-</span>
          </template>
        </el-table-column>
        <el-table-column label="审核记录" min-width="180">
          <template #default="{ row }">
            <div v-if="row.finance_reviewer_name">财务：{{ row.finance_reviewer_name }} {{ row.finance_review_comment || '' }}</div>
            <div v-if="row.admin_reviewer_name">admin：{{ row.admin_reviewer_name }} {{ row.admin_review_comment || '' }}</div>
            <span v-if="!row.finance_reviewer_name && !row.admin_reviewer_name">-</span>
          </template>
        </el-table-column>
        <el-table-column v-if="adjustmentScope === 'review'" label="操作" width="125" fixed="right">
          <template #default="{ row }">
            <el-button link type="success" @click="reviewAdjustment(row, 'approve')">通过</el-button>
            <el-button link type="danger" @click="reviewAdjustment(row, 'reject')">拒绝</el-button>
          </template>
        </el-table-column>
      </el-table>
      <el-pagination
        v-model:current-page="adjustmentParams.page"
        :page-size="adjustmentParams.pageSize"
        :total="adjustmentTotal"
        layout="total, prev, pager, next"
        @current-change="loadAdjustments"
      />
    </el-dialog>
  </div>
</template>

<script setup>
import { ref, reactive, computed, onMounted, watch } from 'vue'
import { useRoute } from 'vue-router'
import { menuPaths } from '../utils/webMenus'
import { ElMessage, ElMessageBox } from 'element-plus'
import * as echarts from 'echarts'
import api from '../api'
import MonthlyIndicatorReport from '../components/MonthlyIndicatorReport.vue'
import { getRoleCode } from '../utils/user'
import BusinessDashboard from '../components/BusinessDashboard.vue'
import EmployeeProfitSummary from '../components/EmployeeProfitSummary.vue'
import CareCreditReport from '../components/CareCreditReport.vue'

const route = useRoute()
const canSeeCare = computed(() => {
  const page = route.path
  return page === '/reports/care-credit' || menuPaths(JSON.parse(localStorage.getItem('userInfo') || '{}').menus).includes('/reports/care-credit')
})
const activeTab = ref(String(route.meta.tab || 'dashboard'))
const syncTabFromRoute = () => {
  const tab = String(route.meta.tab || 'dashboard')
  if (activeTab.value !== tab) activeTab.value = tab
  onTabChange(tab)
}
const stores = ref([])
const salesData = ref([])
const salesCategoryData = ref([])
const salesStatementLoading = ref(false)
const salesStatementExporting = ref(false)
const salesStatementRows = ref([])
const salesStatementLoadedPeriod = ref(null)
const statementCategories = [
  { key: 'nb', label: 'NB' }, { key: 'dt', label: 'DT' }, { key: 'phone', label: '手机' },
  { key: 'tablet', label: '平板' }, { key: 'service', label: '服务' }, { key: 'option', label: '其他IoT/选件' }
]
const statementMarginCategories = statementCategories.filter(item => item.key !== 'dt')
const currentDate = new Date()
const currentMonth = `${currentDate.getFullYear()}-${String(currentDate.getMonth() + 1).padStart(2, '0')}`
const salesStatementPeriod = ref([currentMonth, currentMonth])
const salesStatementDateRange = ref([])
const salesCanViewProfit = ref(false)
const inventoryData = ref([])
const inventoryLoading = ref(false)
const inventoryExporting = ref(false)
const inventoryMeta = ref({})
const inventoryExcluded = ref([])
const inventoryExcludedVisible = ref(false)
const inventoryDimensions = ref(['category'])
const inventoryPage = ref(1)
const inventoryTotal = ref(0)
const appliedInventoryParams = ref({})
const inventoryTypes = [{value:'normal_qty',label:'可售'},{value:'pending_qty',label:'占用'},{value:'display_qty',label:'展示'},{value:'demo_qty',label:'样机'},{value:'rental_demo_qty',label:'租赁样机'},{value:'unsellable_qty',label:'残次'}]
const inventoryAgeBuckets = [{key:'d0_30',label:'0–30天'},{key:'d31_60',label:'31–60天'},{key:'d61_90',label:'61–90天'},{key:'d90_plus',label:'90天以上'},{key:'unknown',label:'库龄未知'}]
const inventoryAmount = value => value === null || value === undefined ? '待补/待核实' : `¥${formatMoney(value)}`
const inventoryDetailVisible=ref(false),inventoryDetailLoading=ref(false),inventoryDetails=ref([]),inventoryDetailPage=ref(1),inventoryDetailTotal=ref(0)
let inventoryDetailKey=''
let inventoryDetailSequence=0
let inventorySequence=0
const inventorySummary = ref({})
const employeeData = ref([])
const employeeOptions = ref([])
const employeeSummary = ref({})
const appliedEmployeeName = ref('')
const employeeTotal = ref(0)
const employeeLoading = ref(false)
const employeeExporting = ref(false)
const salesPerformanceLoading = ref(false)
const salesPerformanceDetails = ref([])
const salesPerformanceCanViewProfit = ref(false)
const dashboardFilterOptions = reactive({ stores: [], employees: [] })
const adjustmentApplyVisible = ref(false)
const adjustmentSubmitting = ref(false)
const adjustmentOrder = ref(null)
const adjustmentFiles = ref([])
const adjustmentUploadFiles = ref([])
const adjustmentCenterVisible = ref(false)
const adjustmentLoading = ref(false)
const adjustmentData = ref([])
const adjustmentTotal = ref(0)
const adjustmentScope = ref('mine')
const adjustmentOrderId = ref('')
const salesChartRef = ref(null)
const inventoryChartRef = ref(null)

const salesPerformanceParams = reactive({
  dateRange: currentWeekRange(),
  storeId: '',
  employeeId: ''
})
const inventoryParams = reactive({ storeId: '' })
const employeeParams = reactive({ dateRange: recentSevenDayRange(), storeId: '', staffName: '', orderNo: '', page: 1, pageSize: 20 })
const adjustmentForm = reactive({ adjustmentType: 'price_correction', itemId: '', unitPrice: undefined, invoiceAmount: undefined, invoiceStatus: '', periodMode: 'current', confirmZero: false, evidence: '', reason: '', netProfit: undefined, recoveryReference: '' })
const isUsedRecovery = computed(() => adjustmentForm.adjustmentType === 'used_recovery')
const canPreviewCorrection = computed(() => {
  if (isUsedRecovery.value) return adjustmentForm.netProfit > 0 && Boolean(adjustmentForm.recoveryReference)
  if (correctionLoading.value || correctionError.value) return false
  if (adjustmentForm.adjustmentType === 'price_correction') return Boolean(adjustmentForm.itemId)
  return adjustmentForm.invoiceAmount != null
})
const correctionInvoiceAmount = ref(null)
const correctionInvoiceStatus = ref('')
const historicalMallCouponAvailable = ref(false)
const correctionOptions = ref([])
const correctionLoading = ref(false)
const correctionPreviewing = ref(false)
const correctionPreview = ref(null)
const correctionError = ref('')
let correctionRequestVersion = 0
let correctionOptionsRequestVersion = 0
watch(() => [adjustmentForm.adjustmentType, adjustmentForm.itemId, adjustmentForm.unitPrice, adjustmentForm.invoiceAmount, adjustmentForm.invoiceStatus, adjustmentForm.periodMode, adjustmentForm.confirmZero, adjustmentForm.netProfit, adjustmentForm.recoveryReference], () => {
  correctionRequestVersion += 1
  correctionPreview.value = null
}, { flush: 'sync' })
const adjustmentParams = reactive({ page: 1, pageSize: 20 })
const currentRoles = String(getRoleCode() || '').split(',').map(role => role.trim())
const employeeCanViewProfit = computed(() => currentRoles.some(role => ['boss', 'admin', 'finance', 'manager', 'store_manager', 'store_admin'].includes(role)))
const canReviewAdjustments = computed(() => currentRoles.includes('finance') || currentRoles.includes('admin'))
const adjustmentCenterTitle = computed(() => {
  if (adjustmentScope.value === 'review') return '待我审核的毛利调整'
  if (adjustmentScope.value === 'order') return `订单 ${adjustmentOrder.value?.orderNo || ''} 的毛利调整记录`
  return '我的毛利调整申请'
})

onMounted(() => {
  activeTab.value = String(route.meta.tab || 'dashboard')
  loadStores()
  loadDashboardFilterOptions()
  if (activeTab.value === 'sales') loadSalesReport()
  if (activeTab.value === 'employee') loadEmployeePerformance()
})

watch(() => route.path, syncTabFromRoute)

const onTabChange = (tabName) => {

  if (tabName === 'sales') {
    loadSalesReport()
  }
  if (tabName === 'inventory' && inventoryData.value.length === 0) {
    loadInventoryReport()
  }
  if (tabName === 'employee' && employeeData.value.length === 0) {
    loadEmployeePerformance()
  }
}

const loadStores = async () => {
  try {
    const res = await api.getReadableStoreList()
    if (res.code === 0) stores.value = (res.data || []).filter(s => s.store_id != null)
  } catch (err) { console.error(err) }
}

const loadSalesReport = async () => {
  if ((!salesStatementPeriod.value || salesStatementPeriod.value.length !== 2) && salesStatementDateRange.value?.length !== 2) {
    ElMessage.warning('请选择开始月份和结束月份')
    return
  }
  salesStatementLoading.value = true
  try {
    const res = await api.getSalesStatement(salesStatementDateRange.value?.length === 2
      ? { startDate: salesStatementDateRange.value[0], endDate: salesStatementDateRange.value[1] }
      : { startMonth: salesStatementPeriod.value[0], endMonth: salesStatementPeriod.value[1] })
    if (res.code === 0) {
      const data = res.data || {}
      salesCanViewProfit.value = Boolean(data.canViewProfit)
      salesStatementRows.value = data.summary ? [data.summary, ...(data.rows || [])] : (data.rows || [])
      salesStatementLoadedPeriod.value = data.period || { start: salesStatementPeriod.value[0], end: salesStatementPeriod.value[1] }
    }
  } catch (err) {
    ElMessage.error(err?.response?.data?.message || '销售报表加载失败')
  } finally {
    salesStatementLoading.value = false
  }
}

const loadDashboardFilterOptions = async () => {
  try {
    const res = await api.getDashboardFilters()
    if (res.code === 0) {
      dashboardFilterOptions.stores = res.data?.stores || []
      dashboardFilterOptions.employees = res.data?.employees || []
    }
  } catch (err) {
    console.error(err)
  }
}

const loadSalesPerformanceDetails = async () => {
  if (!salesPerformanceParams.dateRange || salesPerformanceParams.dateRange.length !== 2) {
    ElMessage.warning('请选择员工业绩明细日期范围')
    return
  }
  salesPerformanceLoading.value = true
  try {
    const res = await api.getDashboardOverview({
      startDate: salesPerformanceParams.dateRange[0],
      endDate: salesPerformanceParams.dateRange[1],
      storeId: salesPerformanceParams.storeId || undefined,
      employeeId: salesPerformanceParams.employeeId || undefined,
      granularity: 'day'
    })
    if (res.code === 0) {
      salesPerformanceDetails.value = res.data?.employeePerformanceDetails || []
      salesPerformanceCanViewProfit.value = Boolean(res.data?.meta?.canViewProfit)
    }
  } catch (err) {
    ElMessage.error(err?.response?.data?.message || '加载员工业绩订单明细失败')
  } finally {
    salesPerformanceLoading.value = false
  }
}

const loadInventoryReport = async () => {
  if(!inventoryDimensions.value.length)return ElMessage.warning('请至少选择一个统计维度')
  return fetchInventory({...inventoryParams,costView:'actual',dimensions:inventoryDimensions.value.join(','),page:1,pageSize:50})
}
const fetchInventory = async params => {
  const sequence=++inventorySequence
  inventoryLoading.value=true
  try {
    const res = await api.getInventoryReport(params)
    if(sequence!==inventorySequence)return
    if (res.code === 0) {
      if(![2,3].includes(res.data?.meta?.version))throw Error('库存报表暂不可用。')
      inventoryData.value = res.data.rows
      inventorySummary.value = res.data.summary
      inventoryMeta.value=res.data.meta
      inventoryExcluded.value=res.data.excluded || []
      inventoryPage.value=res.data.pagination.page
      inventoryTotal.value=res.data.pagination.total
      appliedInventoryParams.value={...params}
      initInventoryChart()
    }else throw Error(res.message||'加载库存失败')
  } catch (err) { if(sequence===inventorySequence){inventoryData.value=[];inventorySummary.value={};inventoryMeta.value={};inventoryExcluded.value=[];inventoryTotal.value=0;if(inventoryChartRef.value)echarts.getInstanceByDom(inventoryChartRef.value)?.clear();ElMessage.error(err.response?.data?.message||err.message||'加载失败')} }
  finally {if(sequence===inventorySequence)inventoryLoading.value=false}
}
const changeInventoryPage=page=>fetchInventory({...appliedInventoryParams.value,page})
const exportInventory=async()=>{inventoryExporting.value=true;try{await api.exportInventoryReport(appliedInventoryParams.value)}catch(error){ElMessage.error(error.response?.data?.message||'导出失败')}finally{inventoryExporting.value=false}}
const openInventoryDetails=row=>{inventoryDetailKey=row.key;inventoryDetailVisible.value=true;loadInventoryDetails(1)}
const loadInventoryDetails=async(page=1)=>{
 const sequence=++inventoryDetailSequence
 inventoryDetailLoading.value=true
 try{const response=await api.getInventoryReport({...appliedInventoryParams.value,detailKey:inventoryDetailKey,page,pageSize:50});if(sequence!==inventoryDetailSequence)return;if(response.code!==0)throw Error(response.message);inventoryDetails.value=response.data.details;inventoryDetailPage.value=page;inventoryDetailTotal.value=response.data.pagination.total}
 catch(error){if(sequence===inventoryDetailSequence){inventoryDetails.value=[];inventoryDetailTotal.value=0;ElMessage.error(error.response?.data?.message||'明细读取失败')}}
 finally{if(sequence===inventoryDetailSequence)inventoryDetailLoading.value=false}
}

const loadEmployeePerformance = async () => {
  employeeLoading.value = true
  try {
    const params = {
      storeId: employeeParams.storeId,
      staffName: employeeParams.staffName,
      orderNo: employeeParams.orderNo,
      page: employeeParams.page,
      pageSize: employeeParams.pageSize
    }
    if (employeeParams.dateRange && employeeParams.dateRange.length === 2) {
      params.startDate = employeeParams.dateRange[0]
      params.endDate = employeeParams.dateRange[1]
    }
    const res = await api.getEmployeePerformanceReport(params)
    if (res.code === 0) {
      employeeData.value = res.data?.list || []
      employeeSummary.value = res.data?.summary || {}
      appliedEmployeeName.value = params.staffName
      employeeOptions.value = res.data?.employees || []
      employeeTotal.value = res.data?.pagination?.total || 0
    } else {
      throw new Error(res?.message || `业绩接口返回异常（code: ${res?.code ?? '缺失'}）`)
    }
  } catch (err) {
    console.error('加载员工业绩失败', err)
    ElMessage.error(err?.response?.data?.message || err?.message || '加载员工业绩失败')
  } finally {
    employeeLoading.value = false
  }
}

const exportEmployeeProfits = async () => {
  employeeExporting.value = true
  try {
    const params = {
      storeId: employeeParams.storeId,
      staffName: employeeParams.staffName,
      orderNo: employeeParams.orderNo
    }
    if (employeeParams.dateRange && employeeParams.dateRange.length === 2) {
      params.startDate = employeeParams.dateRange[0]
      params.endDate = employeeParams.dateRange[1]
    }
    await api.exportEmployeePerformanceReport(params)
    ElMessage.success('毛利明细已导出')
  } catch (err) {
    ElMessage.error(err?.response?.data?.message || err?.message || '毛利明细导出失败')
  } finally {
    employeeExporting.value = false
  }
}

const openAdjustmentApply = async (row) => {
  adjustmentOrder.value = row
  resetAdjustmentForm()
  adjustmentApplyVisible.value = true
  const orderId = row.orderId
  const optionsVersion = ++correctionOptionsRequestVersion
  correctionLoading.value = true
  try {
    const res = await api.getProfitCorrectionOptions(orderId)
    if (optionsVersion !== correctionOptionsRequestVersion || adjustmentOrder.value?.orderId !== orderId || !adjustmentApplyVisible.value) return
    correctionOptions.value = res.data?.options || []
    correctionInvoiceStatus.value = res.data?.invoiceStatus || ''
    historicalMallCouponAvailable.value = Boolean(res.data?.historicalMallCouponAvailable)
    adjustmentForm.invoiceStatus = correctionInvoiceStatus.value === '不开票' ? '普通发票' : correctionInvoiceStatus.value
    correctionInvoiceAmount.value = res.data?.invoiceAmount == null ? null : Number(res.data.invoiceAmount)
  } catch (error) {
    if (optionsVersion === correctionOptionsRequestVersion && adjustmentApplyVisible.value) correctionError.value = error?.response?.data?.message || '加载可纠错商品失败'
  } finally { if (optionsVersion === correctionOptionsRequestVersion) correctionLoading.value = false }
}

const onCorrectionItemChange = () => {
  adjustmentForm.unitPrice = Number(correctionOptions.value.find(item => item.itemId === adjustmentForm.itemId)?.unitPrice)
  adjustmentForm.confirmZero = false
}
const onCorrectionTypeChange = () => {
  adjustmentForm.confirmZero = false
  adjustmentForm.invoiceAmount = undefined
}
const previewCorrection = async () => {
  if (adjustmentForm.adjustmentType === 'invoice_amount' && (adjustmentForm.invoiceAmount == null || adjustmentForm.invoiceAmount === '')) { ElMessage.warning('请输入正确开票金额'); return }
  const requestVersion = correctionRequestVersion
  correctionPreviewing.value = true
  try {
    const res = await api.previewProfitCorrection({ orderId: adjustmentOrder.value.orderId, ...adjustmentForm })
    if (requestVersion !== correctionRequestVersion || !adjustmentApplyVisible.value) return
    correctionPreview.value = res.data
  } catch (error) {
    if (requestVersion !== correctionRequestVersion || !adjustmentApplyVisible.value) return
    correctionPreview.value = null
    ElMessage.error(error?.response?.data?.message || '影响预览失败')
  } finally { correctionPreviewing.value = false }
}

const resetAdjustmentForm = () => {
  correctionRequestVersion += 1
  correctionOptionsRequestVersion += 1
  Object.assign(adjustmentForm, { adjustmentType: 'price_correction', itemId: '', unitPrice: undefined, invoiceAmount: undefined, invoiceStatus: '', periodMode: 'current', confirmZero: false, evidence: '', reason: '', netProfit: undefined, recoveryReference: '' })
  correctionInvoiceAmount.value = null
  correctionInvoiceStatus.value = ''
  historicalMallCouponAvailable.value = false
  correctionOptions.value = []
  correctionPreview.value = null
  correctionError.value = ''
  adjustmentFiles.value = []
  adjustmentUploadFiles.value = []
}

const handleAdjustmentFileChange = (file, uploadFiles) => {
  adjustmentFiles.value = (uploadFiles || []).map(item => item.raw).filter(Boolean)
}

const submitAdjustment = async () => {
  if (adjustmentForm.adjustmentType === 'invoice_amount' && (adjustmentForm.invoiceAmount == null || adjustmentForm.invoiceAmount === '')) { ElMessage.warning('请输入正确开票金额'); return }
  if (!adjustmentOrder.value?.orderId) { ElMessage.warning('请选择订单'); return }
  if (!adjustmentForm.reason.trim()) { ElMessage.warning('请填写调整原因'); return }
  if (!adjustmentForm.evidence.trim()) { ElMessage.warning('请填写纠错依据'); return }
  if (!correctionPreview.value?.previewHash) { ElMessage.warning('请先预览纠错影响'); return }
  adjustmentSubmitting.value = true
  try {
    const formData = new FormData()
    formData.append('orderId', adjustmentOrder.value.orderId)
    formData.append('adjustmentType', adjustmentForm.adjustmentType)
    formData.append('itemId', adjustmentForm.itemId)
    formData.append('unitPrice', String(adjustmentForm.unitPrice))
    if (adjustmentForm.adjustmentType === 'invoice_amount') { formData.append('invoiceAmount', String(adjustmentForm.invoiceAmount)); formData.append('invoiceStatus', adjustmentForm.invoiceStatus); formData.append('periodMode', adjustmentForm.periodMode) }
    if (isUsedRecovery.value) {
      formData.append('netProfit', String(adjustmentForm.netProfit))
      formData.append('recoveryReference', adjustmentForm.recoveryReference)
    }
    formData.append('confirmZero', String(adjustmentForm.confirmZero))
    formData.append('evidence', adjustmentForm.evidence.trim())
    formData.append('previewHash', correctionPreview.value.previewHash)
    formData.append('reason', adjustmentForm.reason.trim())
    adjustmentFiles.value.forEach(file => formData.append('files', file))
    const res = await api.createProfitAdjustment(formData)
    if (res.code === 0) {
      ElMessage.success(res.message || '申请已提交')
      adjustmentApplyVisible.value = false
    } else {
      ElMessage.error(res.message || '提交失败')
    }
  } catch (err) {
    ElMessage.error(err?.response?.data?.message || err?.message || '提交失败')
  } finally {
    adjustmentSubmitting.value = false
  }
}

const openAdjustmentCenter = (scope) => {
  adjustmentScope.value = scope
  adjustmentOrderId.value = ''
  adjustmentOrder.value = null
  adjustmentParams.page = 1
  adjustmentCenterVisible.value = true
  loadAdjustments()
}

const openOrderAdjustments = (row) => {
  adjustmentScope.value = 'order'
  adjustmentOrderId.value = row.orderId
  adjustmentOrder.value = row
  adjustmentParams.page = 1
  adjustmentCenterVisible.value = true
  loadAdjustments()
}

const loadAdjustments = async () => {
  adjustmentLoading.value = true
  try {
    const res = await api.getProfitAdjustments({
      scope: adjustmentScope.value,
      orderId: adjustmentOrderId.value || undefined,
      page: adjustmentParams.page,
      pageSize: adjustmentParams.pageSize
    })
    if (res.code === 0) {
      adjustmentData.value = res.data?.list || []
      adjustmentTotal.value = res.data?.pagination?.total || res.data?.total || 0
    }
  } catch (err) {
    ElMessage.error(err?.response?.data?.message || '加载毛利调整记录失败')
  } finally {
    adjustmentLoading.value = false
  }
}

const reviewAdjustment = async (row, action) => {
  try {
    const result = await ElMessageBox.prompt(
      action === 'approve' ? '可填写审核意见' : '请填写拒绝原因',
      action === 'approve' ? '审核通过' : '拒绝申请',
      {
        confirmButtonText: '确认',
        cancelButtonText: '取消',
        inputValidator: value => action === 'approve' || !!String(value || '').trim() || '拒绝原因不能为空'
      }
    )
    const apiMethod = action === 'approve' ? api.approveProfitAdjustment : api.rejectProfitAdjustment
    const res = await apiMethod(row.adjustment_id, { comment: String(result.value || '').trim() })
    if (res.code === 0) {
      ElMessage.success(res.message || '审核完成')
      await loadAdjustments()
      await loadEmployeePerformance()
    }
  } catch (err) {
    if (err !== 'cancel' && err !== 'close') {
      ElMessage.error(err?.response?.data?.message || '审核失败')
    }
  }
}

const downloadAdjustmentAttachment = async (file) => {
  try {
    const response = await api.downloadProfitAdjustmentAttachment(file.attachment_id)
    const url = window.URL.createObjectURL(new Blob([response.data], { type: file.mime_type || 'application/octet-stream' }))
    const link = document.createElement('a')
    link.href = url
    link.download = file.original_name || '附件'
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    window.URL.revokeObjectURL(url)
  } catch (err) {
    ElMessage.error('附件下载失败')
  }
}

const adjustmentStatusText = status => ({
  pending_finance: '待财务初审',
  pending_admin: '待admin复审',
  approved: '已通过',
  rejected: '已拒绝'
}[status] || status)

const adjustmentStatusType = status => ({
  pending_finance: 'warning',
  pending_admin: 'warning',
  approved: 'success',
  rejected: 'danger'
}[status] || 'info')

const handleExport = () => ElMessage.info('导出功能开发中')

const formatStatementPercent = value => value === null || value === undefined ? '-' : `${Number(value || 0).toFixed(2)}%`
const formatStatementProfit = value => salesCanViewProfit.value && value !== null && value !== undefined ? `¥${formatMoney(value)}` : '-'

const formatMoney = (value) => Number(value || 0).toLocaleString('zh-CN', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2
})

const formatPercent = (value) => `${Number(value || 0).toFixed(2)}%`

const formatSignedMoney = (value) => {
  const amount = Number(value || 0)
  return `${amount > 0 ? '+' : amount < 0 ? '-' : ''}¥${formatMoney(Math.abs(amount))}`
}

function currentWeekRange() {
  const today = new Date()
  const weekday = today.getDay() || 7
  const monday = new Date(today)
  monday.setDate(today.getDate() - weekday + 1)
  const format = date => [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0')
  ].join('-')
  return [format(monday), format(today)]
}

function recentSevenDayRange() {
  const today = new Date()
  const start = new Date(today)
  start.setDate(today.getDate() - 7)
  const format = date => [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0')
  ].join('-')
  return [format(start), format(today)]
}

const formatDateTime = (value) => {
  if (!value) return '-'
  return new Date(value).toLocaleString('zh-CN', { hour12: false })
}

const initSalesChart = () => {
  if (!salesChartRef.value) return
  const chart = echarts.init(salesChartRef.value)
  chart.setOption({
    tooltip: { trigger: 'axis' },
    xAxis: { type: 'category', data: salesData.value.map(d => d.date) },
    yAxis: [{ type: 'value', name: '销售额' } ],
    series: [{ type: 'bar', data: salesData.value.map(d => d.totalAmount) }]
  })
}

const initInventoryChart = () => {
  if (!inventoryChartRef.value) return
  const chart = echarts.getInstanceByDom(inventoryChartRef.value) || echarts.init(inventoryChartRef.value)
  chart.setOption({
    tooltip: { trigger: 'item' },
    series: [{ type: 'pie', radius: '60%', data: inventoryAgeBuckets.map(item=>({value:inventorySummary.value[item.key]||0,name:item.label})) }]
  })
}
const exportSalesStatement = async () => {
  if (!salesStatementRows.value.length) {
    ElMessage.warning('当前没有可导出的报表数据')
    return
  }

  salesStatementExporting.value = true
  try {
    const XLSX = await import('xlsx')
    const columns = []
    const addColumn = (group, label, getValue, options = {}) => columns.push({ group, label, getValue, ...options })
    const addCategory = (group, category, metrics) => metrics.forEach(metric => {
      addColumn(group, category.label, metric.getValue, { category: category.label, leaf: metric.label, percentage: metric.percentage })
    })
    const percent = value => value === null || value === undefined ? '-' : Number(value) / 100
    const moneyOrDash = value => salesCanViewProfit.value && value !== null && value !== undefined ? Number(value || 0) : '-'

    addColumn('经营分析', '销售额', row => Number(row.salesTotal || 0), { vertical: true, money: true })
    addColumn('经营分析', '门店考核毛利', row => moneyOrDash(row.grossProfit), { vertical: true, money: true })
    addColumn('经营分析', '费用', row => Number(row.expenseTotal || 0), { vertical: true, money: true })
    addColumn('经营分析', '净利润', row => moneyOrDash(row.netProfit), { vertical: true, money: true })
    addColumn('经营分析', '毛利率', row => salesCanViewProfit.value ? percent(row.grossProfitRate) : '-', { vertical: true, percentage: true })
    addColumn('经营分析', '费用率', row => percent(row.expenseRate), { vertical: true, percentage: true })
    statementMarginCategories.forEach(category => addColumn('经营分析', `${category.label}毛利率`, row => salesCanViewProfit.value ? percent(row.categoryGrossProfitRate?.[category.key]) : '-', { vertical: true, percentage: true }))

    addColumn('销售收入', '仅退款', row => row.refundOnlyAmount ?? '—', { vertical: true, money: true })
    addColumn('销售收入', '合计', row => Number(row.salesTotal || 0), { vertical: true, money: true })
    statementCategories.forEach(category => addCategory('销售收入', category, [
      { label: '销售额', getValue: row => Number(row.sales?.[category.key] || 0), money: true },
      { label: '占比', getValue: row => percent(row.salesShare?.[category.key]), percentage: true }
    ]))

    addColumn('毛利构成', '合计', row => moneyOrDash(row.grossProfit), { vertical: true, money: true })
    statementCategories.forEach(category => addCategory('毛利构成', category, [
      { label: '毛利', getValue: row => moneyOrDash(row.categoryGrossProfit?.[category.key]), money: true },
      { label: '占比', getValue: row => salesCanViewProfit.value ? percent(row.categoryGrossProfitShare?.[category.key]) : '-', percentage: true }
    ]))
    addColumn('毛利构成', '运营端份额', row => moneyOrDash(row.retailOperationsGrossProfit), { vertical: true, money: true })
    addColumn('毛利构成', '员工承担费用', row => moneyOrDash(row.expensePerformanceDeduction), { vertical: true, money: true })
    addColumn('毛利构成', '审批调整及口径差额', row => moneyOrDash(row.grossProfitAdjustment), { vertical: true, money: true })
    addColumn('毛利构成', '已确认返利（单列）', row => moneyOrDash(row.rebate), { vertical: true, money: true })

    addColumn('费用构成', '合计', row => Number(row.expenseTotal || 0), { vertical: true, money: true })
    addColumn('费用构成', '固定费用', row => Number(row.expenses?.fixed || 0), { vertical: true, money: true })
    addColumn('费用构成', '人员费用', row => Number(row.expenses?.personnel || 0), { vertical: true, money: true })
    addColumn('费用构成', '日常费用', row => Number(row.expenses?.daily || 0), { vertical: true, money: true })
    addColumn('费用构成', '其他费用', row => Number(row.expenses?.other || 0), { vertical: true, money: true })

    const headerTop = ['门店编号', '门店名称']
    const headerMiddle = ['', '']
    const headerBottom = ['', '']
    const merges = [{ s: { r: 0, c: 0 }, e: { r: 2, c: 0 } }, { s: { r: 0, c: 1 }, e: { r: 2, c: 1 } }]
    let columnIndex = 2
    while (columnIndex < columns.length + 2) {
      const group = columns[columnIndex - 2].group
      const start = columnIndex
      while (columnIndex < columns.length + 2 && columns[columnIndex - 2].group === group) columnIndex += 1
      headerTop[start] = group
      for (let col = start + 1; col < columnIndex; col += 1) headerTop[col] = ''
      if (columnIndex - start > 1) merges.push({ s: { r: 0, c: start }, e: { r: 0, c: columnIndex - 1 } })
    }

    columns.forEach((column, index) => {
      const col = index + 2
      if (column.category) {
        const isFirstCategoryColumn = index === 0 || columns[index - 1].category !== column.category || columns[index - 1].group !== column.group
        headerMiddle[col] = isFirstCategoryColumn ? column.category : ''
        headerBottom[col] = column.leaf
        if (isFirstCategoryColumn) {
          const span = columns.slice(index).findIndex(next => next.group !== column.group || next.category !== column.category)
          const endIndex = span < 0 ? columns.length - 1 : index + span - 1
          if (endIndex > index) merges.push({ s: { r: 1, c: col }, e: { r: 1, c: endIndex + 2 } })
        }
      } else {
        headerMiddle[col] = column.label
        headerBottom[col] = ''
        merges.push({ s: { r: 1, c: col }, e: { r: 2, c: col } })
      }
    })

    const rows = salesStatementRows.value.map(row => [row.storeId || '', row.storeName || '', ...columns.map(column => column.getValue(row))])
    const worksheet = XLSX.utils.aoa_to_sheet([headerTop, headerMiddle, headerBottom, ...rows])
    worksheet['!merges'] = merges
    worksheet['!cols'] = [{ wch: 16 }, { wch: 22 }, ...columns.map(column => ({ wch: column.category ? 13 : 15 }))]
    worksheet['!views'] = [{ state: 'frozen', xSplit: 2, ySplit: 3 }]
    rows.forEach((row, rowIndex) => columns.forEach((column, columnIndex) => {
      const cell = worksheet[XLSX.utils.encode_cell({ r: rowIndex + 3, c: columnIndex + 2 })]
      if (cell && typeof cell.v === 'number' && column.money) cell.z = '¥#,##0.00'
      if (cell && typeof cell.v === 'number' && column.percentage) cell.z = '0.00%'
    }))

    const workbook = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(workbook, worksheet, '销售报表')
    const period = salesStatementLoadedPeriod.value || {}
    const start = String(period.start || salesStatementPeriod.value[0] || '').replace('-', '.')
    const end = String(period.end || salesStatementPeriod.value[1] || '').replace('-', '.')
    const range = start === end ? start : `${start}-${end}`
    XLSX.writeFile(workbook, `销售报表_${range}.xlsx`)
  } catch (error) {
    console.error('导出销售报表失败:', error)
    ElMessage.error('销售报表导出失败，请稍后重试')
  } finally {
    salesStatementExporting.value = false
  }
}

</script>

<style scoped>
.module-tabs > :deep(.el-tabs__header) {
  display: none;
}



.sales-statement-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 14px;
}
.sales-statement-period {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.sales-statement-hint {
  color: #748196;
  font-size: 12px;
}
.sales-statement-table {
  width: 100%;
}
.sales-statement-table :deep(.sales-statement-total-row td) {
  background: #f0f6ff !important;
  font-weight: 700;
}

.filter-bar {
  display: flex;
  gap: 12px;
  margin-bottom: 16px;
}
.source-analysis-note {
  margin-bottom: 14px;
}
.source-summary {
  margin-bottom: 16px;
}
.source-summary strong {
  color: #1f2d3d;
  font-size: 20px;
}
.source-metric-label {
  margin-bottom: 6px;
  color: #748196;
  font-size: 12px;
}
.source-category-tag {
  margin: 2px 5px 2px 0;
}
.chart-container {
  margin-top: 20px;
}
.chart {
  height: 300px;
}
.employee-detail-report {
  margin-top: 24px;
  padding-top: 18px;
  border-top: 1px solid #e8edf4;
}
.report-section-heading {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 14px;
}
.report-section-heading h3 {
  margin: 0 0 5px;
  color: #1d2a3e;
  font-size: 16px;
}
.report-section-heading p {
  margin: 0;
  color: #748196;
  font-size: 12px;
}
.employee-detail-filters {
  padding: 12px;
  border: 1px solid #e7edf5;
  border-radius: 8px;
  background: #f8fafd;
}

.performance-reason {
  display: flex;
  flex-direction: column;
  gap: 3px;
  color: #59677a;
  line-height: 1.5;
}
.summary-row {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  margin-bottom: 16px;
}
.summary-item {
  padding: 10px 14px;
  border: 1px solid #e4e7ed;
  border-radius: 4px;
  background: #fafafa;
}
.profit-process {
  padding: 8px 12px;
  background: #fafafa;
}
.process-line {
  margin-bottom: 8px;
  color: #606266;
}
.snapshot-breakdown {
  margin-bottom: 12px;
}
.snapshot-detail-table {
  margin-bottom: 12px;
}
.profit-positive {
  color: #67c23a;
  font-weight: 600;
}
.profit-negative {
  color: #f56c6c;
  font-weight: 600;
}
</style>
