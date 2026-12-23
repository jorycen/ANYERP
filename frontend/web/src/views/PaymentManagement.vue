<template>
  <div class="payment-management-page">
    <ExpenseInvoiceDialog ref="invoiceDialog" />
    <component :is="embedded ? 'div' : 'el-card'" :class="{ 'embedded-payment-panel': embedded }">
      <template v-if="!embedded" #header>
        <span>付款管理</span>
      </template>

      <el-form v-if="!showCustomerRefunds" inline @submit.prevent="searchAllPayments">
        <el-form-item label="全局关键词">
          <el-input v-model.trim="paymentKeyword" clearable maxlength="100" placeholder="付款批次、结算单、来源单、收款方或备注"
            style="width: min(360px, 70vw)" @clear="searchAllPayments" />
        </el-form-item>
        <el-form-item><el-button type="primary" native-type="submit">查询</el-button></el-form-item>
      </el-form>
      <el-tabs v-model="paymentListView" @tab-change="onPaymentListChange">
        <el-tab-pane label="待付款清单" name="payable" />
        <el-tab-pane label="已付款清单" name="paid" />
        <el-tab-pane label="已付款明细" name="paidDetails" />
      </el-tabs>
      <div v-show="paymentListView === 'payable'">
      <div class="section-header">
        <el-radio-group v-model="paymentCandidateSourceFilter" @change="changePaymentSource">
          <el-radio-button value="">全部待付</el-radio-button>
          <el-radio-button value="expense">费用待付</el-radio-button>
          <el-radio-button value="reimbursement">报销待付</el-radio-button>
          <el-radio-button value="supplier">采购待付</el-radio-button>
          <el-radio-button value="customer_refund">退款管理</el-radio-button>
        </el-radio-group>
      </div>
      <CustomerRefunds v-if="showCustomerRefunds" />
      <template v-else>
      <div v-if="paymentCandidateSummary" class="section-header">
        <strong>当前待付 ¥{{ paymentCandidateSummary.payableAmount.toFixed(2) }}</strong>
        <span v-if="paymentCandidateSummary.refundAmount">供应商待退款 ¥{{ paymentCandidateSummary.refundAmount.toFixed(2) }}</span>
      </div>
      <div class="section-header">
        <div class="toolbar">
          <el-select v-model="paymentAccountId" placeholder="选择付款账户" clearable filterable style="width: 260px">
            <el-option
              v-for="acc in settlementAccounts"
              :key="acc.account_id"
              :label="formatSettlementAccountOption(acc)"
              :value="acc.account_id"
            />
          </el-select>
          <el-select v-model="paymentCandidateStatusFilter" placeholder="付款状态" clearable style="width: 140px" @change="loadPaymentCandidates">
            <el-option label="全部" value="" />
            <el-option label="未付款" value="unpaid" />
            <el-option label="部分付款" value="partial_paid" />
            <el-option label="待退款到账" value="pending_refund" />
          </el-select>
          <el-select v-model="paymentCandidateDistributorFilter" placeholder="经销商" clearable style="width: 150px" @change="loadPaymentCandidates">
            <el-option v-for="item in distributorOptions" :key="item.distributor_id" :label="item.name" :value="item.distributor_id" />
          </el-select>
          <el-select v-model="paymentCandidateTaxFilter" placeholder="税务属性" clearable style="width: 140px" @change="loadPaymentCandidates">
            <el-option label="专票" value="SPECIAL_INVOICE" />
            <el-option label="普票" value="ORDINARY_INVOICE" />
            <el-option label="无发票" value="NO_INVOICE" />
            <el-option label="含税" value="TAX_INCLUDED" />
            <el-option label="未税" value="UNTAXED" />
          </el-select>
          <el-input
            v-model="paymentCandidateNoFilter"
            placeholder="输入结算单号"
            clearable
            style="width: 180px"
            @keyup.enter="searchPaymentCandidates"
            @clear="searchPaymentCandidates"
          />
          <el-button @click="searchPaymentCandidates">查询</el-button>
          <el-button type="primary" @click="handleExportPayments">导出付款清单</el-button>
          <el-button type="warning" :disabled="selectedPaymentCandidates.length === 0" @click="openBatchPayment">
            批量付款（已选 {{ selectedPaymentCandidates.length }}）
          </el-button>
          <el-button type="success" @click="openPaymentImport">导入付款结果</el-button>
        </div>
      </div>

      <el-table v-loading="paymentCandidatesLoading" :data="paymentCandidateData" stripe border row-key="settlement_id" @selection-change="handlePaymentSelectionChange">
        <el-table-column type="selection" width="48" :selectable="row => Number(row.remaining_amount) > 0" />
        <el-table-column prop="settlement_no" label="结算单号" width="180">
          <template #default="{ row }">
            <el-button link type="primary" @click="openSettlementDetail(row)">
              {{ row.settlement_no || '-' }}
            </el-button>
          </template>
        </el-table-column>
        <el-table-column label="付款对象" width="150">
          <template #default="{ row }">{{ row.payee_name || row.supplier_name || '-' }}</template>
        </el-table-column>
        <el-table-column label="来源类型" width="110">
          <template #default="{ row }">
            <el-tag :type="row.settlement_type === 'reimbursement' ? 'warning' : 'info'" size="small">
              {{ row.settlement_type === 'reimbursement' ? '个人报销' : row.settlement_type === 'expense' ? '费用' : '采购结算' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="distributor_name" label="经销商" width="130">
          <template #default="{ row }">{{ distributorText(row) }}</template>
        </el-table-column>
        <el-table-column prop="invoice_tax_rate" label="票面税率（%）" width="125" />
        <el-table-column prop="tax_status" label="税务属性" width="100">
          <template #default="{ row }">
            <el-tag :type="taxStatusTagType(row.tax_status)" size="small">{{ row.requires_invoice_confirmation ? '票种待确认' : taxStatusText(row.tax_status) }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="对方收款信息" min-width="230">
          <template #default="{ row }">{{ counterpartySummary(row) }}</template>
        </el-table-column>
        <el-table-column prop="total_amount" label="结算金额" width="120">
          <template #default="{ row }">¥{{ formatAmount(row.total_amount) }}</template>
        </el-table-column>
        <el-table-column prop="paid_amount" label="已付金额" width="120">
          <template #default="{ row }">¥{{ formatAmount(row.paid_amount) }}</template>
        </el-table-column>
        <el-table-column prop="fund_direction_label" label="资金方向" width="120" />
        <el-table-column prop="remaining_amount" label="剩余应付/退款" width="140">
          <template #default="{ row }">¥{{ formatAmount(row.remaining_amount) }}</template>
        </el-table-column>
        <el-table-column prop="payment_status" label="付款状态" width="110">
          <template #default="{ row }">
            <el-tag :type="getPaymentStatusTagType(row.payment_status)">
              {{ getPaymentStatusText(row.payment_status) }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="confirmed_time" label="提交时间" width="170">
          <template #default="{ row }">{{ formatDateTime(row.confirmed_time) }}</template>
        </el-table-column>
        <el-table-column prop="remark" label="结算备注" min-width="180" show-overflow-tooltip />
        <el-table-column label="操作" width="210" fixed="right">
          <template #default="{ row }">
            <el-button v-if="row.requires_invoice_confirmation" link type="warning" @click="confirmInvoice(row)">确认票种</el-button>
            <el-button v-else-if="Number(row.remaining_amount) > 0" link type="primary" @click="openImmediatePayment(row)">立即付款</el-button>
            <el-button v-if="row.fund_direction === 'refund'" link type="success" @click="openSupplierRefund(row)">确认退款到账</el-button>
          </template>
        </el-table-column>
      </el-table>

      <el-pagination
        v-model:current-page="paymentCandidateQuery.page"
        v-model:page-size="paymentCandidateQuery.pageSize"
        :total="paymentCandidateTotal"
        layout="total, sizes, prev, pager, next"
        @size-change="loadPaymentCandidates"
        @current-change="loadPaymentCandidates"
      />
      </template>
      </div>
      <div v-show="paymentListView === 'paid'">
      <div class="section-header batch-header">
        <span>已付款清单</span>
        <div class="toolbar">
        <el-input v-model="paymentBatchFilters.batchNo" placeholder="批次号" clearable style="width: 180px" @keyup.enter="searchPaymentBatches" @clear="searchPaymentBatches" />
        <el-input v-model="paymentBatchFilters.supplierName" placeholder="收款方名称" clearable style="width: 190px" @keyup.enter="searchPaymentBatches" @clear="searchPaymentBatches" />
        <el-select v-model="paymentBatchFilters.distributorId" placeholder="经销商" clearable style="width: 150px" @change="searchPaymentBatches">
          <el-option v-for="item in distributorOptions" :key="item.distributor_id" :label="item.name" :value="item.distributor_id" />
        </el-select>
        <el-select v-model="paymentBatchFilters.settlementType" placeholder="全部付款来源" clearable style="width: 150px" @change="searchPaymentBatches">
          <el-option label="采购" value="supplier" />
          <el-option label="费用" value="expense" />
          <el-option label="报销" value="reimbursement" />
        </el-select>
        <el-date-picker v-model="paymentBatchDates" type="daterange" value-format="YYYY-MM-DD" start-placeholder="开始时间" end-placeholder="结束时间" style="width: 260px" @change="searchPaymentBatches" />
        <el-button @click="searchPaymentBatches">查询</el-button>
        <el-button @click="resetPaymentBatchFilters">重置</el-button>
        <el-button type="primary" :loading="paymentBatchExporting" :disabled="paymentBatchesLoading" @click="exportPaymentBatches">导出批次</el-button>
        </div>
      </div>

      <el-table v-loading="paymentBatchesLoading" :data="paymentBatchData" stripe border>
        <el-table-column prop="batch_no" label="付款批次号" width="190" />
        <el-table-column prop="supplier_names" label="供应商" min-width="220" show-overflow-tooltip />
        <el-table-column prop="account_name" label="付款账户" width="180" />
        <el-table-column prop="distributor_name" label="经销商" width="130">
          <template #default="{ row }">{{ distributorText(row) }}</template>
        </el-table-column>
        <el-table-column prop="invoice_tax_rate" label="票面税率（%）" width="125" />
        <el-table-column prop="tax_status" label="税务属性" width="100">
          <template #default="{ row }">
            <el-tag :type="taxStatusTagType(row.tax_status)" size="small">{{ taxStatusText(row.tax_status) }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="total_amount" label="付款总额" width="120">
          <template #default="{ row }">¥{{ formatAmount(row.total_amount) }}</template>
        </el-table-column>
        <el-table-column prop="fund_direction_label" label="资金方向" width="150" />
        <el-table-column prop="total_count" label="笔数" width="80" />
        <el-table-column prop="status" label="状态" width="90">
          <template #default="{ row }">
            <el-tag :type="row.status === 'active' ? 'success' : 'info'">
              {{ row.status === 'active' ? '正常' : '已撤销' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="create_user" label="操作人" width="110" />
        <el-table-column prop="create_time" label="操作时间" width="170">
          <template #default="{ row }">{{ formatDateTime(row.create_time) }}</template>
        </el-table-column>
        <el-table-column label="操作" width="160">
          <template #default="{ row }">
            <el-button link type="primary" @click="openPaymentBatchDetail(row)">查看</el-button>
          </template>
        </el-table-column>
      </el-table>

      <el-pagination
        v-model:current-page="paymentBatchQuery.page"
        v-model:page-size="paymentBatchQuery.pageSize"
        :total="paymentBatchTotal"
        layout="total, sizes, prev, pager, next"
        @size-change="loadPaymentBatches"
        @current-change="loadPaymentBatches"
      />
      </div>
      <div v-if="paymentListView === 'paidDetails'">
        <el-form inline @submit.prevent="searchPaidDetails">
          <el-form-item label="付款记录状态">
            <el-select v-model="paidDetailFilters.recordStatus" style="width:125px">
              <el-option label="已登记" value="active" />
              <el-option label="已撤销" value="voided" />
              <el-option label="全部状态" value="all" />
            </el-select>
          </el-form-item>
          <el-form-item label="付款来源">
            <el-select v-model="paidDetailFilters.settlementType" clearable placeholder="全部来源" style="width:125px">
              <el-option label="采购" value="supplier" />
              <el-option label="费用" value="expense" />
              <el-option label="报销" value="reimbursement" />
            </el-select>
          </el-form-item>
          <el-form-item label="经销商">
            <el-select v-model="paidDetailFilters.distributorId" clearable placeholder="全部经销商" style="width:150px">
              <el-option v-for="item in distributorOptions" :key="item.distributor_id" :label="item.name" :value="item.distributor_id" />
            </el-select>
          </el-form-item>
          <el-form-item label="付款日期">
            <el-date-picker v-model="paidDetailDates" type="daterange" value-format="YYYY-MM-DD" start-placeholder="开始日期" end-placeholder="结束日期" />
          </el-form-item>
          <el-form-item>
            <el-button type="primary" native-type="submit">查询</el-button>
            <el-button @click="resetPaidDetails">重置</el-button>
            <el-button :loading="paidDetailsExporting" :disabled="paidDetailLoading" @click="exportPaidDetails">导出已付明细</el-button>
          </el-form-item>
        </el-form>
        <el-table v-loading="paidDetailLoading" :data="paidDetailRows" row-key="payment_id" stripe border>
          <el-table-column prop="payment_time" label="付款时间" width="175">
            <template #default="{ row }">{{ formatDateTime(row.payment_time) }}</template>
          </el-table-column>
          <el-table-column prop="settlement_no" label="结算单号" width="190">
            <template #default="{ row }"><el-button link type="primary" @click="openSettlementDetail(row)">{{ row.settlement_no }}</el-button></template>
          </el-table-column>
          <el-table-column prop="source_no" label="来源单号" min-width="165" show-overflow-tooltip />
          <el-table-column label="付款来源" width="105">
            <template #default="{ row }">{{ paidDetailSourceLabels[row.settlement_type] || '—' }}</template>
          </el-table-column>
          <el-table-column prop="payee_name" label="收款方" min-width="160" show-overflow-tooltip />
          <el-table-column label="本次实付" width="120" align="right">
            <template #default="{ row }">¥{{ formatAmount(row.amount) }}</template>
          </el-table-column>
          <el-table-column prop="record_status_label" label="付款记录状态" width="125" />
          <el-table-column prop="payment_status_label" label="结算付款状态" width="125" />
          <el-table-column prop="attribution_store_names" label="归属门店" min-width="150" show-overflow-tooltip />
          <el-table-column prop="expense_types" label="报销类型" min-width="130" show-overflow-tooltip />
          <el-table-column prop="invoice_type_label" label="发票类型" width="100" />
          <el-table-column prop="invoice_tax_rate" label="票面税率（%）" width="125" />
          <el-table-column prop="account_name" label="付款账户" min-width="150" show-overflow-tooltip />
          <el-table-column label="经销商" width="130">
            <template #default="{ row }">{{ distributorText(row) }}</template>
          </el-table-column>
          <el-table-column prop="batch_no" label="付款批次" width="185">
            <template #default="{ row }"><el-button link type="primary" @click="openPaymentBatchDetail(row)">{{ row.batch_no }}</el-button></template>
          </el-table-column>
          <el-table-column prop="create_user" label="操作人" width="105" />
          <el-table-column prop="remark" label="付款备注" min-width="150" show-overflow-tooltip />
          <el-table-column prop="settlement_remark" label="结算备注" min-width="150" show-overflow-tooltip />
          <el-table-column prop="expense_remarks" label="业务备注" min-width="150" show-overflow-tooltip />
        </el-table>
        <el-pagination
          v-model:current-page="paidDetailPage" v-model:page-size="paidDetailPageSize"
          :total="paidDetailTotal" layout="total, sizes, prev, pager, next" @change="loadPaidDetails"
        />
      </div>
    </component>

    <el-dialog v-model="settlementDetailVisible" title="应付结算单详情" width="820px" destroy-on-close>
      <div v-if="settlementDetail">
        <el-descriptions :column="2" border size="small">
          <el-descriptions-item label="结算单号">{{ settlementDetail.settlement_no || '-' }}</el-descriptions-item>
          <el-descriptions-item label="供应商">{{ settlementDetail.supplier_name || '-' }}</el-descriptions-item>
          <el-descriptions-item label="经销商">{{ distributorText(settlementDetail) }}</el-descriptions-item>
          <el-descriptions-item v-if="['expense','reimbursement'].includes(settlementDetail.settlement_type)" label="票面税率（%）">{{ settlementDetail.invoice_tax_rate ?? '未记录' }}</el-descriptions-item>
          <el-descriptions-item label="税务属性"><el-tag :type="taxStatusTagType(settlementDetail.tax_status)" size="small">{{ taxStatusText(settlementDetail.tax_status) }}</el-tag></el-descriptions-item>
          <el-descriptions-item label="收款单位">{{ counterpartyCompany(settlementDetail) }}</el-descriptions-item>
          <el-descriptions-item label="开户行">{{ counterpartyBank(settlementDetail) }}</el-descriptions-item>
          <el-descriptions-item label="收款账号">{{ counterpartyAccount(settlementDetail) }}</el-descriptions-item>
          <el-descriptions-item label="收款方税号">{{ counterpartyTaxNo(settlementDetail) }}</el-descriptions-item>
          <el-descriptions-item label="收款备注" :span="2">{{ counterpartyRemark(settlementDetail) }}</el-descriptions-item>
          <el-descriptions-item label="结算金额">¥{{ settlementDetail.total_amount || 0 }}</el-descriptions-item>
          <el-descriptions-item label="已付金额">¥{{ settlementDetail.paid_amount || 0 }}</el-descriptions-item>
          <el-descriptions-item label="付款状态">
            <el-tag :type="getPaymentStatusTagType(settlementDetail.payment_status)">
              {{ getPaymentStatusText(settlementDetail.payment_status) }}
            </el-tag>
          </el-descriptions-item>
          <el-descriptions-item label="结算备注" :span="2">
            <DocumentRemarkEditor kind="settlement" :document-id="settlementDetail.settlement_id" :value="settlementDetail.remark ?? ''" @saved="syncSettlementRemark" />
          </el-descriptions-item>
          <el-descriptions-item label="提交时间">{{ formatDateTime(settlementDetail.confirmed_time) }}</el-descriptions-item>
        </el-descriptions>

        <el-table :data="settlementDetail.items || []" stripe border class="mt-20">
          <el-table-column label="来源单号" min-width="180">
            <template #default="{ row }">
              <el-button v-if="row.expense_id || row.purchase_request_id" link type="primary"
                :loading="sourceLoading && sourceRow === row" @click="openPaymentSource(row)">
                {{ row.expense_id ? (row.source_no || row.request_no || '查看费用／报销') : (row.purchase_request_no || row.request_no || '查看采购单') }}
              </el-button>
              <span v-else>{{ row.source_no || row.request_no || '—' }}</span>
              <el-button v-if="row.expense_id && row.purchase_request_id" link type="primary"
                @click="openPaymentSource(row, true)">采购单 {{ row.purchase_request_no || '' }}</el-button>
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

    <el-dialog v-model="immediatePaymentVisible" title="付款登记" width="560px">
      <section v-loading="immediatePaymentLoading" style="min-height:50px;margin-bottom:16px">
        <h4>申请附件</h4>
        <el-alert v-if="immediatePaymentAttachmentError" :title="immediatePaymentAttachmentError" type="warning" :closable="false" />
        <el-button v-if="immediatePaymentAttachmentError" link type="primary" @click="openImmediatePayment(immediatePaymentSettlement)">重新加载附件</el-button>
        <div v-for="(file, index) in immediatePaymentAttachments" :key="file.url" style="display:flex;align-items:center;gap:12px;margin:8px 0">
          <el-image v-if="isPaymentImage(file) && file.displayUrl" :src="file.displayUrl" :preview-src-list="[file.displayUrl]" preview-teleported fit="cover" style="width:72px;height:72px"><template #error>图片加载失败</template></el-image>
          <div><div>{{ file.sourceNo }} · {{ file.name || `申请附件${index + 1}` }}</div><el-button link type="primary" :disabled="!file.displayUrl" @click="openPaymentAttachment(file)">打开附件</el-button><span v-if="!file.displayUrl">附件暂不可用</span></div>
        </div>
        <el-text v-if="!immediatePaymentLoading && !immediatePaymentAttachmentError && !immediatePaymentAttachments.length" type="info">申请时未提交附件</el-text>
      </section>
      <el-descriptions v-if="immediatePaymentSettlement" :column="1" border size="small">
        <el-descriptions-item label="结算单号">{{ immediatePaymentSettlement.settlement_no || '-' }}</el-descriptions-item>
        <el-descriptions-item label="供应商">{{ immediatePaymentSettlement.supplier_name || '-' }}</el-descriptions-item>
        <el-descriptions-item label="经销商">{{ distributorText(immediatePaymentSettlement) }}</el-descriptions-item>
        <el-descriptions-item label="税务属性"><el-tag :type="taxStatusTagType(immediatePaymentSettlement.tax_status)" size="small">{{ taxStatusText(immediatePaymentSettlement.tax_status) }}</el-tag></el-descriptions-item>
        <el-descriptions-item label="对方收款单位">{{ counterpartyCompany(immediatePaymentSettlement) }}</el-descriptions-item>
        <el-descriptions-item label="对方开户行">{{ counterpartyBank(immediatePaymentSettlement) }}</el-descriptions-item>
        <el-descriptions-item label="对方收款账号">{{ counterpartyAccount(immediatePaymentSettlement) }}</el-descriptions-item>
        <el-descriptions-item label="收款备注">{{ counterpartyRemark(immediatePaymentSettlement) }}</el-descriptions-item>
        <el-descriptions-item label="剩余应付">¥{{ formatAmount(immediatePaymentRemaining) }}</el-descriptions-item>
      </el-descriptions>

      <el-form label-width="100px" class="mt-20">
        <el-form-item label="付款金额" required>
          <el-input-number
            v-model="immediatePaymentForm.amount"
            :min="0.01"
            :max="immediatePaymentRemaining"
            :precision="2"
            :step="100"
            controls-position="right"
            style="width: 100%"
          />
        </el-form-item>
        <el-form-item label="付款账户" required>
          <el-select v-model="immediatePaymentForm.accountId" placeholder="请选择付款账户" filterable style="width: 100%">
            <el-option
              v-for="acc in settlementAccounts"
              :key="acc.account_id"
              :label="formatSettlementAccountOption(acc)"
              :value="acc.account_id"
            />
          </el-select>
        </el-form-item>
      </el-form>

      <el-alert
        v-if="immediatePaymentAccount"
        :title="`当前余额 ¥${formatAmount(immediatePaymentAccount.balance)}，付款后余额 ¥${formatAmount(immediatePaymentProjectedBalance)}`"
        :type="immediatePaymentProjectedBalance < 0 ? 'warning' : 'info'"
        show-icon
        :closable="false"
      />

      <template #footer>
        <el-button @click="immediatePaymentVisible = false">取消</el-button>
        <el-button type="primary" :loading="immediatePaymentSubmitting" :disabled="immediatePaymentLoading" @click="submitImmediatePayment">
          确定付款
        </el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="batchPaymentVisible" title="批量付款（支持部分付款）" width="900px">
      <el-alert
        title="本次只处理已勾选的结算单；可修改每张单据的付款金额，少于剩余应付时将记为部分付款。"
        type="info"
        show-icon
        :closable="false"
      />
      <el-table :data="batchPaymentRows" stripe border class="mt-20" max-height="420">
        <el-table-column prop="settlementNo" label="结算单号" width="180" />
        <el-table-column prop="supplierName" label="供应商" min-width="150" show-overflow-tooltip />
        <el-table-column label="剩余应付" width="120">
          <template #default="{ row }">¥{{ formatAmount(row.remainingAmount) }}</template>
        </el-table-column>
        <el-table-column label="本次付款" width="190">
          <template #default="{ row }">
            <el-input-number v-model="row.amount" :min="0.01" :max="row.remainingAmount" :precision="2" :step="100" controls-position="right" style="width: 165px" />
          </template>
        </el-table-column>
        <el-table-column label="付款后状态" width="110">
          <template #default="{ row }">
            <el-tag :type="Number(row.amount) < Number(row.remainingAmount) ? 'warning' : 'success'">
              {{ Number(row.amount) < Number(row.remainingAmount) ? '部分付款' : '付清' }}
            </el-tag>
          </template>
        </el-table-column>
      </el-table>
      <el-form label-width="90px" class="mt-20">
        <el-form-item label="付款账户" required>
          <el-select v-model="batchPaymentForm.accountId" placeholder="请选择付款账户" filterable style="width: 100%">
            <el-option v-for="acc in settlementAccounts" :key="acc.account_id" :label="formatSettlementAccountOption(acc)" :value="acc.account_id" />
          </el-select>
        </el-form-item>
        <el-form-item label="批次备注">
          <el-input v-model="batchPaymentForm.remark" maxlength="200" placeholder="选填" />
        </el-form-item>
      </el-form>
      <el-alert
        v-if="batchPaymentAccount"
        :title="`共 ${batchPaymentRows.length} 笔，付款合计 ¥${formatAmount(batchPaymentTotal)}；账户余额 ¥${formatAmount(batchPaymentAccount.balance)}，付款后 ¥${formatAmount(batchPaymentProjectedBalance)}`"
        :type="batchPaymentProjectedBalance < 0 ? 'warning' : 'info'"
        show-icon
        :closable="false"
      />
      <template #footer>
        <el-button @click="batchPaymentVisible = false">取消</el-button>
        <el-button type="primary" :loading="batchPaymentSubmitting" @click="submitBatchPayment">确认批量付款</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="paymentImportPreviewVisible" title="导入付款结果" width="min(860px, 95vw)"
      :close-on-click-modal="!paymentImportBusy" :close-on-press-escape="!paymentImportBusy" :show-close="!paymentImportBusy">
      <el-form label-width="90px">
        <el-form-item label="付款账户">
          <el-select v-model="paymentImportAccountId" placeholder="选择付款账户" filterable
            :disabled="paymentImportBusy" @change="clearPaymentImportFile">
            <el-option v-for="acc in settlementAccounts" :key="acc.account_id"
              :label="formatSettlementAccountOption(acc)" :value="acc.account_id" />
          </el-select>
        </el-form-item>
      </el-form>
      <div class="payment-import-tools">
        <el-button type="primary" plain :loading="paymentTemplateLoading" @click="downloadPaymentTemplate">下载导入模板</el-button>
        <span>模板按当前查询范围生成。核对结算单号，填写本次付款金额，可填写付款时间和备注，并保留导入标识。</span>
      </div>
      <el-upload ref="paymentImportUpload" drag :auto-upload="false" :show-file-list="false"
        :disabled="paymentImportBusy" accept=".xlsx,.xls" :on-change="handlePaymentImportFile">
        <el-icon class="el-icon--upload"><Upload /></el-icon>
        <div class="el-upload__text">将 Excel 文件拖到此处，或 <em>点击上传</em></div>
      </el-upload>
      <el-tag v-if="paymentImportFileName" class="payment-import-file" :closable="!paymentImportBusy"
        @close="clearPaymentImportFile">{{ paymentImportFileName }}</el-tag>
      <div v-if="paymentImportValidating" class="payment-import-file">正在校验付款结果…</div>
      <div v-if="paymentImportErrors.length > 0">
        <el-alert title="导入校验失败，整批未处理" type="error" show-icon :closable="false" />
        <el-table :data="paymentImportErrors" stripe border class="mt-20">
          <el-table-column prop="row" label="行号" width="80" />
          <el-table-column prop="settlementNo" label="结算单号" width="180" />
          <el-table-column prop="message" label="错误原因" min-width="260" />
        </el-table>
      </div>
      <div v-else-if="paymentImportRows.length">
        <el-alert
          :title="`本次将从账户「${selectedPaymentAccountName}」扣款，付款 ${paymentImportPreview.totalCount || 0} 笔，合计 ¥${paymentImportPreview.totalAmount || 0}`"
          type="warning"
          show-icon
          :closable="false"
        />
        <el-table :data="paymentImportRows" stripe border class="mt-20">
          <el-table-column prop="settlementNo" label="结算单号" width="180" />
          <el-table-column prop="supplierName" label="供应商" width="130" />
          <el-table-column prop="distributorName" label="经销商" width="130">
            <template #default="{ row }">{{ distributorText({ distributor_name: row.distributorName, distributor_id: row.distributorId }) }}</template>
          </el-table-column>
          <el-table-column prop="taxStatus" label="税务属性" width="100">
            <template #default="{ row }"><el-tag :type="taxStatusTagType(row.taxStatus)" size="small">{{ taxStatusText(row.taxStatus) }}</el-tag></template>
          </el-table-column>
          <el-table-column label="对方收款信息" min-width="230">
            <template #default="{ row }">{{ counterpartySummary(row) }}</template>
          </el-table-column>
          <el-table-column label="对方开户行" min-width="180" show-overflow-tooltip>
            <template #default="{ row }">{{ counterpartyBank(row) }}</template>
          </el-table-column>
          <el-table-column label="对方收款账号" min-width="180" show-overflow-tooltip>
            <template #default="{ row }">{{ counterpartyAccount(row) }}</template>
          </el-table-column>
          <el-table-column prop="remainingAmount" label="剩余应付" width="120">
            <template #default="{ row }">¥{{ row.remainingAmount }}</template>
          </el-table-column>
          <el-table-column prop="amount" label="本次付款" width="120">
            <template #default="{ row }">¥{{ row.amount }}</template>
          </el-table-column>
          <el-table-column prop="paymentTime" label="付款时间" width="170">
            <template #default="{ row }">{{ formatDateTime(row.paymentTime) }}</template>
          </el-table-column>
          <el-table-column prop="remark" label="备注" min-width="140" />
        </el-table>
      </div>
      <template #footer>
        <el-button :disabled="paymentImportBusy" @click="paymentImportPreviewVisible = false">关闭</el-button>
        <el-button
          v-if="paymentImportRows.length && paymentImportErrors.length === 0"
          :disabled="paymentImportValidating"
          type="primary"
          :loading="paymentImportCommitting"
          @click="commitPaymentImport"
        >
          确认扣款并入账
        </el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="supplierRefundVisible" title="确认供应商退款到账" width="560px">
      <p>结算单：{{ supplierRefundSettlement?.settlement_no }}。负金额表示供应商应退回的款项。</p>
      <el-form label-width="125px">
        <el-form-item label="到账账户" required><el-select v-model="supplierRefundForm.accountId" filterable>
          <el-option v-for="account in settlementAccounts" :key="account.account_id" :value="account.account_id" :label="account.account_name || account.name" />
        </el-select></el-form-item>
        <el-form-item label="本次实收金额" required><el-input-number v-model="supplierRefundForm.amount" :min="0.01" :precision="2" /></el-form-item>
        <el-form-item label="到账凭证/流水号" required><el-input v-model="supplierRefundForm.evidence" maxlength="200" type="textarea" /></el-form-item>
        <el-form-item label="备注"><el-input v-model="supplierRefundForm.remark" maxlength="150" /></el-form-item>
      </el-form>
      <template #footer><el-button @click="supplierRefundVisible = false">取消</el-button><el-button type="primary" :loading="supplierRefundSubmitting" @click="submitSupplierRefund">确认已到账</el-button></template>
    </el-dialog>

    <el-dialog v-model="paymentBatchDetailVisible" title="付款批次详情" width="860px">
      <div v-if="paymentBatchDetail">
        <el-descriptions :column="2" border size="small">
          <el-descriptions-item label="批次号">{{ paymentBatchDetail.batch_no || '-' }}</el-descriptions-item>
          <el-descriptions-item label="付款账户">{{ paymentBatchDetail.account_name || '-' }}</el-descriptions-item>
          <el-descriptions-item label="经销商">{{ distributorText(paymentBatchDetail) }}</el-descriptions-item>
          <el-descriptions-item label="税务属性"><el-tag :type="taxStatusTagType(paymentBatchDetail.tax_status)" size="small">{{ taxStatusText(paymentBatchDetail.tax_status) }}</el-tag></el-descriptions-item>
          <el-descriptions-item label="付款总额">¥{{ paymentBatchDetail.total_amount || 0 }}</el-descriptions-item>
          <el-descriptions-item label="付款笔数">{{ paymentBatchDetail.total_count || 0 }}</el-descriptions-item>
          <el-descriptions-item label="状态">{{ paymentBatchDetail.status === 'active' ? '正常' : '已撤销' }}</el-descriptions-item>
          <el-descriptions-item label="操作时间">{{ formatDateTime(paymentBatchDetail.create_time) }}</el-descriptions-item>
          <el-descriptions-item label="撤销时间">{{ formatDateTime(paymentBatchDetail.void_time) }}</el-descriptions-item>
          <el-descriptions-item label="撤销原因">{{ paymentBatchDetail.void_reason || '-' }}</el-descriptions-item>
        </el-descriptions>
        <el-table :data="paymentBatchDetail.records || []" stripe border class="mt-20">
          <el-table-column prop="settlement_no" label="结算单号" width="180" />
          <el-table-column prop="supplier_name" label="供应商" width="130" />
          <el-table-column prop="distributor_name" label="经销商" width="130">
            <template #default="{ row }">{{ distributorText(row) }}</template>
          </el-table-column>
          <el-table-column prop="invoice_tax_rate" label="票面税率（%）" width="125" />
        <el-table-column prop="tax_status" label="税务属性" width="100">
            <template #default="{ row }"><el-tag :type="taxStatusTagType(row.tax_status)" size="small">{{ taxStatusText(row.tax_status) }}</el-tag></template>
          </el-table-column>
          <el-table-column label="对方收款信息" min-width="230">
            <template #default="{ row }">{{ counterpartySummary(row) }}</template>
          </el-table-column>
          <el-table-column label="对方开户行" min-width="180" show-overflow-tooltip>
            <template #default="{ row }">{{ counterpartyBank(row) }}</template>
          </el-table-column>
          <el-table-column label="对方收款账号" min-width="180" show-overflow-tooltip>
            <template #default="{ row }">{{ counterpartyAccount(row) }}</template>
          </el-table-column>
          <el-table-column prop="amount" label="付款金额" width="120">
            <template #default="{ row }">¥{{ row.amount }}</template>
          </el-table-column>
          <el-table-column prop="payment_time" label="付款时间" width="160">
            <template #default="{ row }">{{ formatDateTime(row.payment_time) }}</template>
          </el-table-column>
          <el-table-column prop="status" label="状态" width="90">
            <template #default="{ row }">{{ row.status === 'active' ? '正常' : '已撤销' }}</template>
          </el-table-column>
          <el-table-column prop="settlement_remark" label="结算备注" min-width="180" show-overflow-tooltip />
          <el-table-column label="操作" width="110" fixed="right">
            <template #default="{ row }">
              <el-button link type="primary" @click="openSettlementDetail(row)">结算单详情</el-button>
            </template>
          </el-table-column>
        </el-table>
      </div>
    </el-dialog>


    <el-dialog v-model="sourceVisible" :title="sourceIsExpense ? '费用／报销详情' : '采购单详情'" width="min(840px, 95vw)" append-to-body destroy-on-close>
    <template v-if="sourceDetail">
      <el-descriptions :column="2" border>
        <el-descriptions-item label="单号">{{ sourceDetail.expense_no || sourceDetail.request_no }}</el-descriptions-item>
        <el-descriptions-item label="状态">{{ sourceDetail.display_status || sourceDetail.status || '—' }}</el-descriptions-item>
        <el-descriptions-item :label="sourceIsExpense ? '报销类型' : '供应商'">{{ sourceDetail.expense_type || sourceDetail.Supplier?.name || sourceDetail.supplier_name || '—' }}</el-descriptions-item>
        <el-descriptions-item :label="sourceIsExpense ? '申请人' : '申请门店'">{{ sourceIsExpense ? (sourceDetail.applicant_name || sourceDetail.create_user || '—') : (sourceDetail.store_name || sourceDetail.Store?.name || '—') }}</el-descriptions-item>
        <el-descriptions-item label="金额">¥{{ formatAmount(sourceDetail.amount ?? sourceDetail.current_total_amount ?? sourceDetail.total_amount) }}</el-descriptions-item>
        <el-descriptions-item label="备注">{{ sourceDetail.remark || sourceDetail.reason || '—' }}</el-descriptions-item>
      </el-descriptions>
      <el-table v-if="!sourceIsExpense" :data="sourceDetail.items || []" border>
        <el-table-column prop="product_name" label="商品" min-width="180" />
        <el-table-column prop="quantity" label="数量" />
        <el-table-column prop="unit_price" label="单价" />
      </el-table>
    </template>
  </el-dialog>
  </div>
</template>

<script setup>
import { ref, reactive, computed, onMounted } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Upload } from '@element-plus/icons-vue'
import * as XLSX from 'xlsx'
import api from '../api'
import ExpenseInvoiceDialog from '../components/ExpenseInvoiceDialog.vue'
import DocumentRemarkEditor from '../components/DocumentRemarkEditor.vue'
import CustomerRefunds from './CustomerRefunds.vue'

const props = defineProps({
  initialSource: { type: String, default: '' },
  embedded: {
    type: Boolean,
    default: false
  }
})

const settlementAccounts = ref([])
const supplierRefundVisible = ref(false)
const supplierRefundSubmitting = ref(false)
const supplierRefundSettlement = ref(null)
const supplierRefundForm = reactive({ accountId: '', amount: 0, evidence: '', remark: '', requestId: '' })
const openSupplierRefund = row => {
  supplierRefundSettlement.value = row
  Object.assign(supplierRefundForm, { accountId: '', amount: row.refund_remaining_amount, evidence: '', remark: '',
    requestId: globalThis.crypto?.randomUUID?.() || `refund_${Date.now()}_${Math.random().toString(36).slice(2)}` })
  supplierRefundVisible.value = true
}
const submitSupplierRefund = async () => {
  if (supplierRefundSubmitting.value) return
  if (!supplierRefundForm.accountId || !supplierRefundForm.evidence.trim()) return ElMessage.warning('请选择到账账户并填写到账凭证或流水号')
  supplierRefundSubmitting.value = true
  try {
    const result = await api.confirmSupplierRefund({ settlementId: supplierRefundSettlement.value.settlement_id, ...supplierRefundForm })
    if (result.code !== 0) throw new Error(result.message || '确认退款失败')
    supplierRefundVisible.value = false
    ElMessage.success('供应商退款到账已确认')
    await Promise.all([loadPaymentCandidates(), loadPaymentBatches(), loadSettlementAccounts()])
  } catch (error) {
    ElMessage.error(error.response?.data?.message || error.message || '确认退款失败')
  } finally { supplierRefundSubmitting.value = false }
}
const paymentAccountId = ref('')
const paymentCandidateData = ref([])
const paymentCandidateTotal = ref(0)
const paymentCandidatesLoading = ref(false)
const paymentCandidateStatusFilter = ref('')
const paymentCandidateSourceFilter = ref(props.initialSource || '')
const paymentCandidateSummary = ref(null)
const paymentListView = ref('payable')
const showCustomerRefunds = computed(() => paymentListView.value === 'payable' && paymentCandidateSourceFilter.value === 'customer_refund')
const paymentKeyword = ref('')
const appliedPaymentKeyword = ref('')
function searchAllPayments() {
  appliedPaymentKeyword.value = paymentKeyword.value.trim()
  onPaymentListChange(paymentListView.value)
}
const paymentCandidateDistributorFilter = ref('')
const paymentCandidateTaxFilter = ref('')
const paymentCandidateNoFilter = ref('')
const distributorOptions = ref([
  { distributor_id: 'DIST001', name: '艾诺云' },
  { distributor_id: 'DIST002', name: '艾诺志兴' }
])
const paymentBatchData = ref([])
const paymentBatchTotal = ref(0)
const paymentBatchesLoading = ref(false)
const paymentBatchStatusFilter = ref('active')
const paymentBatchFilters = reactive({ batchNo: '', supplierName: '', distributorId: '', settlementType: '' })
const paymentBatchDates = ref([])
const paymentBatchExporting = ref(false)
let loadedPaymentBatchFilters = {}
let loadedPaymentCandidateFilters = {}
const paymentBatchFilterParams = () => ({ ...paymentBatchFilters, keyword: appliedPaymentKeyword.value, status: paymentBatchStatusFilter.value,
  startDate: paymentBatchDates.value?.[0] || '', endDate: paymentBatchDates.value?.[1] || '' })
const changePaymentSource = () => {
  paymentCandidateData.value = []
  paymentCandidateTotal.value = 0
  selectedPaymentCandidates.value = []
  paymentCandidateStatusFilter.value = ''
  if (!showCustomerRefunds.value) searchPaymentCandidates()
}
const paidDetailSourceLabels = { supplier: '采购', expense: '费用', reimbursement: '报销' }
const paidDetailFilters = reactive({ recordStatus: 'active', settlementType: '', distributorId: '' })
const paidDetailDates = ref([])
const paidDetailPage = ref(1)
const paidDetailPageSize = ref(20)
const paidDetailTotal = ref(0)
const paidDetailRows = ref([])
const paidDetailLoading = ref(false)
let paidDetailRequest = 0
let appliedPaidDetailFilters = { ...paidDetailFilters }
const paidDetailsExporting = ref(false)
const paidDetailParams = () => ({ ...appliedPaidDetailFilters, keyword: appliedPaymentKeyword.value })
async function exportPaidDetails() {
  paidDetailsExporting.value = true
  try { await api.exportPaidSettlementPaymentDetails(paidDetailParams()) }
  catch (error) { ElMessage.error(error.response?.data?.message || '导出已付款明细失败') }
  finally { paidDetailsExporting.value = false }
}
async function loadPaidDetails() {
  const request = ++paidDetailRequest
  paidDetailLoading.value = true
  try {
    const res = await api.getPaidSettlementPaymentDetails({
      ...paidDetailParams(), page: paidDetailPage.value, pageSize: paidDetailPageSize.value
    })
    if (request !== paidDetailRequest) return
    if (res.code !== 0) throw new Error(res.message)
    paidDetailRows.value = res.data.list
    paidDetailTotal.value = res.data.pagination.total
  } catch (error) {
    if (request !== paidDetailRequest) return
    paidDetailRows.value = []
    paidDetailTotal.value = 0
    ElMessage.error(error.response?.data?.message || error.message || '加载已付款明细失败')
  } finally {
    if (request === paidDetailRequest) paidDetailLoading.value = false
  }
}
function searchPaidDetails() {
  appliedPaidDetailFilters = { ...paidDetailFilters, startDate: paidDetailDates.value?.[0], endDate: paidDetailDates.value?.[1] }
  paidDetailPage.value = 1
  loadPaidDetails()
}
function resetPaidDetails() {
  Object.assign(paidDetailFilters, { recordStatus: 'active', settlementType: '', distributorId: '' })
  paidDetailDates.value = []
  searchPaidDetails()
}
const onPaymentListChange = view => {
  if (view === 'payable') searchPaymentCandidates()
  if (view === 'paid') searchPaymentBatches()
  if (view === 'paidDetails') searchPaidDetails()
}
const searchPaymentBatches = () => { paymentBatchQuery.page = 1; loadPaymentBatches() }
const resetPaymentBatchFilters = () => {
  Object.assign(paymentBatchFilters, { batchNo: '', supplierName: '', distributorId: '', settlementType: '' })
  paymentBatchDates.value = []; paymentBatchStatusFilter.value = 'active'; searchPaymentBatches()
}
const exportPaymentBatches = async () => {
  paymentBatchExporting.value = true
  try { await api.exportSettlementPaymentBatches(loadedPaymentBatchFilters) }
  catch (error) { ElMessage.error('导出付款批次失败') }
  finally { paymentBatchExporting.value = false }
}
const settlementDetailVisible = ref(false)
const settlementDetail = ref(null)
const paymentImportPreviewVisible = ref(false)
const paymentImportPreview = ref({})
const paymentImportRows = ref([])
const paymentImportRawRows = ref([])
const paymentImportErrors = ref([])
const paymentImportCommitting = ref(false)
const paymentImportValidating = ref(false)
const paymentTemplateLoading = ref(false)
const paymentImportUpload = ref(null)
const paymentImportFileName = ref('')
const paymentImportAccountId = ref('')
const paymentImportBusy = computed(() => paymentImportValidating.value || paymentImportCommitting.value)
const paymentBatchDetailVisible = ref(false)
const paymentBatchDetail = ref(null)
const immediatePaymentVisible = ref(false)
const immediatePaymentSettlement = ref(null)
const immediatePaymentSubmitting = ref(false)
const immediatePaymentForm = reactive({ accountId: '', amount: 0 })
const selectedPaymentCandidates = ref([])
const batchPaymentVisible = ref(false)
const batchPaymentRows = ref([])
const batchPaymentSubmitting = ref(false)
const batchPaymentForm = reactive({ accountId: '', remark: '' })

const paymentCandidateQuery = reactive({ page: 1, pageSize: 20 })
const paymentBatchQuery = reactive({ page: 1, pageSize: 20 })

const selectedPaymentAccountName = computed(() => {
  const account = settlementAccounts.value.find(acc => acc.account_id === paymentImportAccountId.value)
  return account ? formatSettlementAccountOption(account) : '-'
})

const immediatePaymentRemaining = computed(() => Number(immediatePaymentSettlement.value?.remaining_amount || 0))
const immediatePaymentAccount = computed(() => {
  return settlementAccounts.value.find(acc => acc.account_id === immediatePaymentForm.accountId) || null
})
const immediatePaymentProjectedBalance = computed(() => {
  return Number(immediatePaymentAccount.value?.balance || 0) - Number(immediatePaymentForm.amount || 0)
})
const batchPaymentTotal = computed(() => batchPaymentRows.value.reduce((sum, row) => sum + Number(row.amount || 0), 0))
const batchPaymentAccount = computed(() => settlementAccounts.value.find(acc => acc.account_id === batchPaymentForm.accountId) || null)
const batchPaymentProjectedBalance = computed(() => Number(batchPaymentAccount.value?.balance || 0) - batchPaymentTotal.value)

onMounted(() => {
  loadDistributorOptions()
  loadSettlementAccounts()
  loadPaymentCandidates()
  loadPaymentBatches()
})

const formatSettlementAccountOption = (account) => {
  return `${account.account_name || '-'}（余额：¥${Number(account.balance || 0).toFixed(2)}）`
}

const formatAmount = (amount) => Number(amount || 0).toFixed(2)

const distributorText = row => row?.distributor_name || distributorOptions.value.find(item => String(item.distributor_id) === String(row?.distributor_id))?.name || row?.distributor_id || '未知经销商'
const taxStatusText = status => ({ SPECIAL_INVOICE: '专票', ORDINARY_INVOICE: '普票', NO_INVOICE: '无发票', TAX_INCLUDED: '含税', UNTAXED: '未税', MIXED: '含税+未税', UNKNOWN: '未知' }[String(status || '').toUpperCase()] || '未知')
const taxStatusTagType = status => ({ TAX_INCLUDED: 'success', UNTAXED: 'warning', MIXED: 'danger', UNKNOWN: 'info' }[String(status || '').toUpperCase()] || 'info')

const counterpartyInfo = row => row?.counterparty_payment_info || row?.supplier_account_snapshot_parsed || row?.counterpartyPaymentInfo || row?.supplierAccount || {}
const counterpartyCompany = row => counterpartyInfo(row).companyName || row?.payee_name || row?.supplier_name || row?.supplierName || '-'
const counterpartyBank = row => counterpartyInfo(row).bankName || '-'
const counterpartyAccount = row => counterpartyInfo(row).accountNumber || '-'
const counterpartyTaxNo = row => counterpartyInfo(row).taxNo || '-'
const counterpartyRemark = row => counterpartyInfo(row).remark || row?.other_payment_remark || '-'
const maskAccount = value => {
  const account = String(value || '').trim()
  if (!account) return ''
  if (account.length <= 8) return account
  return `${account.slice(0, 4)} **** ${account.slice(-4)}`
}
const counterpartySummary = row => {
  const info = counterpartyInfo(row)
  const values = [counterpartyCompany(row)]
  if (info.bankName) values.push(info.bankName)
  if (info.accountNumber) values.push(maskAccount(info.accountNumber))
  if (values.length === 1 && !info.remark && !row?.other_payment_remark) return '未配置'
  return values.join(' / ')
}

const formatDateTime = (time) => {
  if (!time) return '-'
  const d = new Date(time)
  if (Number.isNaN(d.getTime())) return '-'
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  const h = String(d.getHours()).padStart(2, '0')
  const min = String(d.getMinutes()).padStart(2, '0')
  const s = String(d.getSeconds()).padStart(2, '0')
  return `${y}-${m}-${day} ${h}:${min}:${s}`
}

const getPaymentStatusText = (status) => {
  const map = {
    unpaid: '未付款',
    partial_paid: '部分付款',
    pending_refund: '待退款到账',
    refunded: '退款已到账',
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

const loadSettlementAccounts = async () => {
  try {
    const pageSize = 100
    const res = await api.getSettlementAccountsBalance({ page: 1, pageSize })
    if (res.code !== 0) throw new Error(res.message || '加载付款账户失败')

    const data = res.data || {}
    const accounts = [...(data.list || [])]
    const totalPages = Math.ceil(Number(data.total || accounts.length) / pageSize)
    for (let page = 2; page <= totalPages; page += 1) {
      const pageRes = await api.getSettlementAccountsBalance({ page, pageSize })
      if (pageRes.code !== 0) throw new Error(pageRes.message || '加载付款账户失败')
      accounts.push(...(pageRes.data?.list || []))
    }

    settlementAccounts.value = accounts.filter(account => account.account_type === 'FUND')
  } catch (err) {
    ElMessage.error('加载付款账户失败')
  }
}

const loadDistributorOptions = async () => {
  try {
    const res = await api.getUserDistributors()
    if (res.code === 0 && Array.isArray(res.data) && res.data.length) distributorOptions.value = res.data
  } catch (err) {
    // 固定的双经销商只读展示项保留，筛选接口失败不影响付款数据加载。
  }
}

const loadPaymentCandidates = async () => {
  if (paymentCandidateSourceFilter.value === 'customer_refund') return
  paymentCandidatesLoading.value = true
  paymentCandidateSummary.value = null
  try {
    const filters = paymentCandidateFilterParams()
    const res = await api.getSettlementPaymentCandidates({ ...paymentCandidateQuery, ...filters })
    if (res.code === 0) {
      loadedPaymentCandidateFilters = filters
      paymentCandidateSummary.value = res.data?.summary || null
      paymentCandidateData.value = res.data?.list || []
      paymentCandidateTotal.value = res.data?.pagination?.total || res.data?.total || 0
    }
  } catch (err) {
    ElMessage.error('加载待付款清单失败')
  } finally {
    paymentCandidatesLoading.value = false
  }
}

const loadPaymentBatches = async () => {
  paymentBatchesLoading.value = true
  try {
    const filters = paymentBatchFilterParams()
    const res = await api.getSettlementPaymentBatches({ ...paymentBatchQuery, ...filters })
    if (res.code === 0) {
      loadedPaymentBatchFilters = filters
      paymentBatchData.value = res.data?.list || []
      paymentBatchTotal.value = res.data?.pagination?.total || res.data?.total || 0
    }
  } catch (err) {
    ElMessage.error('加载付款批次失败')
  } finally {
    paymentBatchesLoading.value = false
  }
}

const sourceVisible = ref(false)
const sourceDetail = ref(null)
const sourceIsExpense = ref(false)
const sourceLoading = ref(false)
const sourceRow = ref(null)

async function openPaymentSource(row, purchaseOnly = false) {
  if (sourceLoading.value) return
  sourceRow.value = row
  sourceLoading.value = true
  try {
    const isExpense = Boolean(row.expense_id && !purchaseOnly)
    const result = isExpense
      ? await api.getExpenseDetail(row.expense_id)
      : await api.getPurchaseRequestDetail(row.purchase_request_id)
    if (result.code !== 0 || !result.data) throw new Error(result.message || '加载来源单据失败')
    sourceDetail.value = result.data
    sourceIsExpense.value = isExpense
    sourceVisible.value = true
  } catch (error) {
    ElMessage.error(error.response?.data?.message || error.message || '加载来源单据失败')
  } finally {
    sourceLoading.value = false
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

const searchPaymentCandidates = () => {
  paymentCandidateQuery.page = 1
  loadPaymentCandidates()
}

const syncSettlementRemark = remark => {
  const id = settlementDetail.value?.settlement_id
  if (!id) return
  settlementDetail.value = { ...settlementDetail.value, remark }
  paymentCandidateData.value = paymentCandidateData.value.map(item => item.settlement_id === id ? { ...item, remark } : item)
  if (paymentBatchDetail.value) paymentBatchDetail.value = {
    ...paymentBatchDetail.value,
    records: (paymentBatchDetail.value.records || []).map(item => item.settlement_id === id ? { ...item, settlement_remark: remark } : item)
  }
}

const immediatePaymentAttachments = ref([])
const immediatePaymentLoading = ref(false)
const immediatePaymentAttachmentError = ref('')
let immediatePaymentLoadSequence = 0
const isPaymentImage = file => /\.(png|jpe?g|gif|webp|bmp)(?:[?#]|$)/i.test(file.displayUrl || file.url || '')
const openPaymentAttachment = file => {
  if (/^(https?:\/\/|\/(?!\/))/i.test(file.displayUrl || '')) window.open(file.displayUrl, '_blank', 'noopener,noreferrer')
}
const openImmediatePayment = async (row) => {
  const seq = ++immediatePaymentLoadSequence
  immediatePaymentSettlement.value = row
  immediatePaymentForm.accountId = paymentAccountId.value || ''
  immediatePaymentForm.amount = Number(row.remaining_amount || 0)
  immediatePaymentAttachments.value = []
  immediatePaymentAttachmentError.value = ''
  immediatePaymentLoading.value = true
  immediatePaymentVisible.value = true
  try {
    const res = await api.getSettlementDetail(row.settlement_id)
    if (seq !== immediatePaymentLoadSequence || !immediatePaymentVisible.value) return
    if (res.code !== 0 || !res.data) throw new Error(res.message || '申请资料加载失败')
    if (!Array.isArray(res.data.application_attachments)) throw new Error('附件暂不可用。')
    immediatePaymentSettlement.value = { ...row, ...res.data }
    const files = (res.data.application_attachments || []).map(file => ({ ...file, displayUrl: file.url.startsWith('cloud://') ? '' : file.url }))
    immediatePaymentAttachments.value = files
    const cloudFiles = files.filter(file => file.url.startsWith('cloud://'))
    for (let i = 0; i < cloudFiles.length; i += 20) {
      const resolved = await api.resolveCloudFileUrls(cloudFiles.slice(i, i + 20).map(file => file.url))
      if (seq !== immediatePaymentLoadSequence || !immediatePaymentVisible.value) return
      for (const file of cloudFiles.slice(i, i + 20)) file.displayUrl = resolved.data?.items?.find(item => item.fileId === file.url)?.url || ''
    }
    immediatePaymentAttachments.value = files
    if (files.some(file => !file.displayUrl)) immediatePaymentAttachmentError.value = '部分附件地址解析失败，可重新加载或核对原申请'
  } catch (err) {
    if (seq === immediatePaymentLoadSequence) immediatePaymentAttachmentError.value = err?.response?.data?.message || err.message || '申请附件加载失败，请重试'
  } finally {
    if (seq === immediatePaymentLoadSequence) immediatePaymentLoading.value = false
  }
}

const handlePaymentSelectionChange = rows => {
  selectedPaymentCandidates.value = rows
}

const invoiceDialog = ref(null)
function confirmInvoice(row) {
  invoiceDialog.value.open({
    heading: '确认待付款票种',
    initialType: row.invoice_type_suggestion,
    onSave: async data => {
      const result = await api.confirmPaymentInvoiceType(row.settlement_id, data)
      if (result.code === 0) await loadPaymentCandidates()
      return result
    }
  })
}

const openBatchPayment = () => {
  const rows = selectedPaymentCandidates.value
  if (!rows.length) return ElMessage.warning('请先勾选待付款结算单')
  const distributorIds = [...new Set(rows.map(row => String(row.distributor_id || '')))]
  if (distributorIds.length > 1) return ElMessage.warning('不同经销商的结算单不能在同一批次付款')
  if (rows.some(row => row.requires_invoice_confirmation)) return ElMessage.warning('请先确认所选结算单的发票类型')
  const groups = { SPECIAL_INVOICE: 'TAX_INCLUDED', ORDINARY_INVOICE: 'UNTAXED' }
  const taxStatuses = [...new Set(rows.map(row => groups[row.tax_status] || row.tax_status || 'UNKNOWN'))]
  if (taxStatuses.length > 1) return ElMessage.warning('含税与未税结算单不能在同一批次付款')
  batchPaymentRows.value = rows.map(row => ({
    settlementId: row.settlement_id,
    settlementNo: row.settlement_no,
    supplierName: row.supplier_name || '',
    remainingAmount: Number(row.remaining_amount || 0),
    amount: Number(row.remaining_amount || 0)
  }))
  batchPaymentForm.accountId = paymentAccountId.value || ''
  batchPaymentForm.remark = ''
  batchPaymentVisible.value = true
}

const submitBatchPayment = async () => {
  if (!batchPaymentForm.accountId) return ElMessage.warning('请选择付款账户')
  if (!batchPaymentRows.value.length) return ElMessage.warning('请至少勾选一张待付款结算单')
  const invalid = batchPaymentRows.value.find(row => !Number.isFinite(Number(row.amount)) || Number(row.amount) <= 0 || Number(row.amount) > Number(row.remainingAmount))
  if (invalid) return ElMessage.warning(`结算单 ${invalid.settlementNo} 的付款金额不正确`)
  if (batchPaymentProjectedBalance.value < 0) {
    try {
      await ElMessageBox.confirm(
        `账户余额不足，本批付款后余额为 ¥${formatAmount(batchPaymentProjectedBalance.value)}。仍要继续吗？`,
        '余额不足提示',
        { confirmButtonText: '继续付款', cancelButtonText: '取消', type: 'warning' }
      )
    } catch (err) {
      if (err === 'cancel' || err === 'close') return
      throw err
    }
  }
  batchPaymentSubmitting.value = true
  try {
    const res = await api.createBatchSettlementPayment({
      accountId: batchPaymentForm.accountId,
      remark: batchPaymentForm.remark,
      items: batchPaymentRows.value.map(row => ({ settlementNo: row.settlementNo, amount: Number(row.amount) }))
    })
    if (res.code !== 0) return ElMessage.error(res.message || '批量付款失败')
    ElMessage.success(res.message || '批量付款成功')
    batchPaymentVisible.value = false
    selectedPaymentCandidates.value = []
    await Promise.all([loadPaymentCandidates(), loadPaymentBatches(), loadSettlementAccounts()])
  } catch (err) {
    ElMessage.error(err.response?.data?.message || '批量付款失败')
  } finally {
    batchPaymentSubmitting.value = false
  }
}

const submitImmediatePayment = async () => {
  const settlement = immediatePaymentSettlement.value
  const amount = Number(immediatePaymentForm.amount)
  if (!settlement) return
  if (!immediatePaymentForm.accountId) {
    ElMessage.warning('请选择付款账户')
    return
  }
  if (!Number.isFinite(amount) || amount <= 0) {
    ElMessage.warning('付款金额必须大于0')
    return
  }
  if (amount > immediatePaymentRemaining.value) {
    ElMessage.warning('付款金额不能超过剩余应付金额')
    return
  }

  if (immediatePaymentProjectedBalance.value < 0) {
    try {
      await ElMessageBox.confirm(
        `账户余额不足，本次付款后余额为 ¥${formatAmount(immediatePaymentProjectedBalance.value)}。仍要登记付款吗？`,
        '余额不足提示',
        { confirmButtonText: '继续付款', cancelButtonText: '取消', type: 'warning' }
      )
    } catch (err) {
      if (err === 'cancel' || err === 'close') return
      throw err
    }
  }

  immediatePaymentSubmitting.value = true
  try {
    const res = await api.createDirectSettlementPayment({
      settlementId: settlement.settlement_id,
      accountId: immediatePaymentForm.accountId,
      amount
    })
    if (res.code === 0) {
      immediatePaymentVisible.value = false
      if (Number(res.data?.balanceAfter) < 0) {
        ElMessage.warning(`${res.message}，付款后余额 ¥${formatAmount(res.data.balanceAfter)}`)
      } else {
        ElMessage.success(res.message || '付款登记成功')
      }
      await Promise.all([loadPaymentCandidates(), loadPaymentBatches(), loadSettlementAccounts()])
    } else {
      ElMessage.error(res.message || '付款登记失败')
    }
  } catch (err) {
    ElMessage.error(err.response?.data?.message || '付款登记失败')
  } finally {
    immediatePaymentSubmitting.value = false
  }
}

const paymentCandidateFilterParams = () => ({
  keyword: appliedPaymentKeyword.value,
  settlementType: paymentCandidateSourceFilter.value,
  paymentStatus: paymentCandidateStatusFilter.value,
  distributorId: paymentCandidateDistributorFilter.value,
  taxStatus: paymentCandidateTaxFilter.value,
  settlementNo: paymentCandidateNoFilter.value.trim()
})

const handleExportPayments = async () => {
  try {
    await api.exportSettlementPayments(loadedPaymentCandidateFilters)
  } catch (err) {
    ElMessage.error('导出付款清单失败')
  }
}

const clearPaymentImportFile = () => {
  paymentImportUpload.value?.clearFiles()
  paymentImportFileName.value = ''
  paymentImportPreview.value = {}
  paymentImportRows.value = []
  paymentImportRawRows.value = []
  paymentImportErrors.value = []
}

const openPaymentImport = () => {
  clearPaymentImportFile()
  paymentImportAccountId.value = paymentAccountId.value
  paymentImportPreviewVisible.value = true
}

const downloadPaymentTemplate = async () => {
  paymentTemplateLoading.value = true
  try {
    await api.exportSettlementPayments({ ...loadedPaymentCandidateFilters, importTemplate: 1 })
  } catch (err) {
    ElMessage.error(err.response?.data?.message || '下载付款结果导入模板失败')
  } finally {
    paymentTemplateLoading.value = false
  }
}

const handlePaymentImportFile = async (file) => {
  if (paymentImportBusy.value) return
  clearPaymentImportFile()
  if (!paymentImportAccountId.value) {
    ElMessage.warning('请先选择付款账户')
    return
  }

  const rawFile = file.raw
  if (!rawFile) return
  paymentImportFileName.value = rawFile.name
  paymentImportValidating.value = true

  try {
    const buffer = await rawFile.arrayBuffer()
    const workbook = XLSX.read(buffer, { type: 'array', cellDates: true })
    const sheetName = workbook.SheetNames[0]
    const worksheet = workbook.Sheets[sheetName]
    const rows = XLSX.utils.sheet_to_json(worksheet, { defval: '' })
    if (!rows.length) {
      ElMessage.warning('导入文件没有数据')
      return
    }

    paymentImportRawRows.value = rows
    const res = await api.validateSettlementPaymentImport({
      accountId: paymentImportAccountId.value,
      rows
    })

    paymentImportPreview.value = res.data || {}
    paymentImportRows.value = res.data?.list || []
    paymentImportErrors.value = res.data?.errors || []
  } catch (err) {
    ElMessage.error(err.response?.data?.message || '解析导入文件失败')
  } finally {
    paymentImportValidating.value = false
  }
}

const commitPaymentImport = async () => {
  if (paymentImportBusy.value || !paymentImportRows.value.length || paymentImportErrors.value.length) return
  if (!paymentImportAccountId.value) {
    ElMessage.warning('请先选择付款账户')
    return
  }

  paymentImportCommitting.value = true
  try {
    const res = await api.commitSettlementPaymentImport({
      accountId: paymentImportAccountId.value,
      rows: paymentImportRawRows.value
    })

    if (res.code === 0) {
      ElMessage.success(res.message || '付款导入成功')
      paymentImportPreviewVisible.value = false
      clearPaymentImportFile()
      loadPaymentCandidates()
      loadPaymentBatches()
      loadSettlementAccounts()
    } else {
      paymentImportErrors.value = res.data?.errors || [{ row: 0, message: res.message || '导入失败' }]
    }
  } catch (err) {
    ElMessage.error(err.response?.data?.message || '付款导入失败')
  } finally {
    paymentImportCommitting.value = false
  }
}

const openPaymentBatchDetail = async (row) => {
  try {
    const res = await api.getSettlementPaymentBatchDetail(row.batch_id)
    if (res.code === 0) {
      paymentBatchDetail.value = res.data || null
      paymentBatchDetailVisible.value = true
    }
  } catch (err) {
    ElMessage.error('加载付款批次详情失败')
  }
}

</script>

<style scoped>
.payment-import-tools {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 12px;
  margin-bottom: 12px;
}

.payment-import-file {
  margin: 10px 0;
}

.section-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 16px;
  font-weight: 700;
}

.toolbar {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}

.batch-header {
  margin-top: 28px;
}

.el-pagination {
  margin-top: 16px;
  justify-content: flex-end;
}

.mt-20 {
  margin-top: 20px;
}
</style>
