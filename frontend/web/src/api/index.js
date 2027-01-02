const pendingSalesSaves = new Map()
const pendingSalesCreates = new Map()
function createSalesOnce(url, data) {
  const key = JSON.stringify([url, data])
  let attempt = pendingSalesCreates.get(key)
  if (!attempt) {
    attempt = { id: createSalesRequestId() }
    pendingSalesCreates.set(key, attempt)
  }
  if (attempt.inFlight) return attempt.inFlight
  attempt.inFlight = api.post(url, { ...data, createRequestId: attempt.id })
    .then(result => {
      if (result.code === 0) pendingSalesCreates.delete(key)
      return result
    })
    .finally(() => { attempt.inFlight = null })
  return attempt.inFlight
}
function saveSalesDraftOnce(id, data) {
  const key = JSON.stringify({ id, ...data, requestId: undefined })
  if (data.saveContract) {
    if (pendingSalesSaves.has(key)) data.requestId = pendingSalesSaves.get(key)
    else pendingSalesSaves.set(key, data.requestId)
  }
  return api.put(`/sales/draft/${id}`, data).then(result => { pendingSalesSaves.delete(key); return result })
}
import axios from 'axios'
import { createSalesRequestId } from '../utils/salesRequestId'
import router from '../router'

function normalizeApiBaseUrl(value) {
  const raw = String(value || '/api/v1').trim()
  if (/^https?:\/\//i.test(raw)) {
    return raw.replace(/\/+$/, '')
  }
  const pathValue = raw.replace(/^\/+/, '').replace(/\/+$/, '')
  return `/${pathValue || 'api/v1'}`
}

const configuredApiBaseUrl = String(import.meta.env.VITE_API_BASE_URL || '').trim()
const defaultProductionApiBaseUrl = 'https://anyerp-api-249791-6-1410946266.sh.run.tcloudbase.com/api/v1'
const API_BASE_URL = normalizeApiBaseUrl(
  configuredApiBaseUrl || (import.meta.env.PROD ? defaultProductionApiBaseUrl : '/api/v1')
)
const RETRYABLE_STATUS_CODES = new Set([500, 502, 503, 504])
const IDEMPOTENT_METHODS = new Set(['get', 'head', 'options'])
const MAX_RETRY_COUNT = 2
const RETRY_BASE_DELAY = 1000

const api = axios.create({
  baseURL: API_BASE_URL,
  timeout: 30000
})

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function isRetryableError(error) {
  const method = (error.config?.method || 'get').toLowerCase()
  if (!IDEMPOTENT_METHODS.has(method)) {
    return false
  }
  if (error.code === 'ERR_CANCELED') {
    return false
  }
  if (!error.response) {
    return true
  }
  return RETRYABLE_STATUS_CODES.has(error.response.status)
}

function localizeClientError(error) {
  const serverMessage = error.response?.data?.message
  if (serverMessage) {
    error.message = /[\u4e00-\u9fff]/.test(String(serverMessage))
      ? String(serverMessage)
      : '操作失败，请稍后重试'
    return error
  }

  const message = String(error.message || '')
  if (/^Network Error$/i.test(message)) {
    error.message = '网络连接失败，请检查网络设置'
  } else if (/timeout of \d+ms exceeded/i.test(message)) {
    error.message = '请求超时，请稍后重试'
  } else if (/^Request failed with status code \d+$/i.test(message)) {
    error.message = `请求失败（HTTP ${error.response?.status || '未知'}）`
  } else if (/canceled|cancelled/i.test(message)) {
    error.message = '请求已取消'
  }
  return error
}

function attachResponseInterceptor(client, onSuccess, onUnauthorized) {
  client.interceptors.response.use(
    onSuccess,
    async error => {
      const isLoginRequest = error.config?.url?.endsWith('/auth/login')
      if (error.response?.status === 401 && !isLoginRequest) {
        onUnauthorized()
        return Promise.reject(error)
      }

      const config = error.config || {}
      config.__retryCount = config.__retryCount || 0

      if (config.__retryCount < MAX_RETRY_COUNT && isRetryableError(error)) {
        config.__retryCount += 1
        await sleep(RETRY_BASE_DELAY * 2 ** (config.__retryCount - 1))
        return client.request(config)
      }

      return Promise.reject(localizeClientError(error))
    }
  )
}

// Request interceptor
api.interceptors.request.use(
  config => {
    const token = localStorage.getItem('token')
    if (token) {
      config.headers.Authorization = `Bearer ${token}`
    }
    return config
  },
  error => Promise.reject(error)
)

attachResponseInterceptor(
  api,
  response => {
    const payload = response.data
    if (payload?.data?.pagination && payload.data.total === undefined) {
      payload.data.total = payload.data.pagination.total || 0
    }
    return payload
  },
  () => {
    localStorage.removeItem('token')
    localStorage.removeItem('userInfo')
    router.push('/login')
  }
)

// 专门用于导出的axios实例（绕过响应拦截器）
const exportApi = axios.create({
  baseURL: API_BASE_URL,
  timeout: 60000
})

function buildNativeDownloadUrl(pathname, params = {}) {
  const baseUrl = /^https?:\/\//i.test(API_BASE_URL)
    ? API_BASE_URL
    : `${window.location.origin}${API_BASE_URL}`
  const url = new URL(`${baseUrl}${pathname}`, window.location.origin)
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null && String(value).trim() !== '') {
      url.searchParams.set(key, value)
    }
  })
  return url.toString()
}

function downloadBlobWithProgress(pathname, params = {}, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('GET', buildNativeDownloadUrl(pathname, params), true)
    xhr.responseType = 'blob'
    xhr.onprogress = event => {
      onProgress?.(event.lengthComputable ? Math.round((event.loaded / event.total) * 100) : null)
    }
    xhr.onload = async () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress?.(100)
        resolve({ data: xhr.response, headers: { 'content-disposition': xhr.getResponseHeader('Content-Disposition') || '' } })
        return
      }
      let message = `下载失败（HTTP ${xhr.status}）`
      try {
        const payload = JSON.parse(await xhr.response.text())
        message = payload?.message || message
      } catch (_) {
        // 保留通用错误提示
      }
      reject(Object.assign(new Error(message), { response: { data: xhr.response, status: xhr.status } }))
    }
    xhr.onerror = () => reject(new Error('下载请求失败，请检查网络连接'))
    xhr.onabort = () => reject(new Error('下载已取消'))
    xhr.send()
  })
}

exportApi.interceptors.request.use(
  config => {
    const token = localStorage.getItem('token')
    if (token) {
      config.headers.Authorization = `Bearer ${token}`
    }
    return config
  },
  error => Promise.reject(error)
)

attachResponseInterceptor(
  exportApi,
  response => response,
  () => {
    localStorage.removeItem('token')
    localStorage.removeItem('userInfo')
    router.push('/login')
  }
)

export const apiBaseUrl = API_BASE_URL
export const customerOpsRequest = (method, path, data, key) => api.request({
  method, url: `/customer-ops${path}`, ...(method === 'get' ? { params: data } : { data }),
  headers: key ? { 'Idempotency-Key': key } : {}
}).then(result => result.data)

function exportExcel(url, params, fallbackFileName) {
  return exportApi.get(url, {
    params,
    responseType: 'blob'
  }).then(response => {
    const blob = new Blob([response.data], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    })
    const downloadUrl = window.URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = downloadUrl

    const contentDisposition = response.headers?.['content-disposition'] || ''
    const encodedFileName = contentDisposition.match(/filename\*=UTF-8''([^;]+)/i)
    const plainFileName = contentDisposition.match(/filename=([^;]+)/i)
    let fileName = fallbackFileName
    if (encodedFileName?.[1]) {
      fileName = decodeURIComponent(encodedFileName[1])
    } else if (plainFileName?.[1]) {
      fileName = plainFileName[1].replace(/["']/g, '')
    }

    link.setAttribute('download', fileName)
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    window.URL.revokeObjectURL(downloadUrl)
    return response
  })
}

function exportPaymentWorkbook(path, params, fileName) {
  return exportApi.get(path, { params, responseType: 'blob' }).then(response => {
    const url = window.URL.createObjectURL(response.data)
    const link = document.createElement('a')
    link.href = url
    link.download = fileName
    document.body.appendChild(link)
    link.click()
    link.remove()
    window.URL.revokeObjectURL(url)
  })
}

export default {
  readFormDraft: (kind, id) => api.get(`/form-drafts/${kind}/${encodeURIComponent(id)}`),
  writeFormDraft: (kind, id, data) => api.put(`/form-drafts/${kind}/${encodeURIComponent(id)}`, data),
  draftPriceStatus: productIds => api.post('/purchase/draft-price-status', { productIds }),
  assetOptions: () => api.get('/fixed-assets/options'),
  assetList: params => api.get('/fixed-assets/list', { params }),
  assetHistory: code => api.get('/fixed-assets/' + code + '/history'),
  assetCreate: data => api.post('/fixed-assets/create', data),
  assetChange: (code, data) => api.post('/fixed-assets/' + code + '/change', data),
  assetWorkbook: (mode, params) => exportPaymentWorkbook('/fixed-assets/' + mode, params, mode === 'template' ? '资产建档模板.xlsx' : '资产台账.xlsx'),
  assetImport: file => {
    const form = new FormData()
    form.append('file', file)
    return api.post('/fixed-assets/import', form, { timeout: 120000 })
  },
  saveServiceProviderTarget: data => api.put('/report/product-category-operations/targets', data),
  getProductCategoryProfit: params => api.get('/report/product-category-operations/profit', { params }),
  getServiceProviderPickup: params => api.get('/report/product-category-operations/pickup', { params }),
  getSecondaryQuoteVendors: () => api.get('/inventory/secondary-quotes/vendors'),
  createSecondaryQuoteVendor: data => api.post('/inventory/secondary-quotes/vendors', data),
  saveSecondaryQuotes: data => api.post('/inventory/secondary-quotes', data),
  getSecondaryQuoteComparison: params => api.get('/inventory/secondary-quotes/comparison', { params }),
  getSecondaryQuoteHistory: params => api.get('/inventory/secondary-quotes/history', { params }),
  getExpenseDeductionOptions: storeId => api.get('/finance/expense/profit-deduction-options',{params:{storeId}}),
  previewExpenseItems: data => api.post('/finance/expense/items-preview', data),
  previewExpenseDeduction: data => api.post('/finance/expense/profit-deduction-preview',data),
  getCouponSchemes: storeId => api.get('/dict/coupon-schemes', {params:{storeId}}),
  saveCouponScheme: (id,data) => id ? api.put(`/dict/coupon-schemes/${id}`,data) : api.post('/dict/coupon-schemes',data),
  deleteCouponScheme: (id,storeId) => api.delete(`/dict/coupon-schemes/${id}`,{params:{storeId}}),
  previewCoupons: data => api.post('/sales/coupon-preview', data),
  // Auth
  login: (data) => api.post('/auth/login', data),
  getUserInfo: () => api.get('/auth/userinfo'),
  changePassword: (data) => api.post('/auth/changepassword', data),

  // Sales
  getSalesList: (params) => api.get('/sales/list', { params }),
  getSalesApprovalList: (params = {}) => api.get('/sales/list', { params: { ...params, status: 'pending_approval', scope: 'review' } }),
  exportSales: (params) => exportExcel('/sales/export', params, `销售订单导出_${new Date().toISOString().slice(0, 10)}.xlsx`),
  getSubsidyPhotos: (params) => api.get('/sales/subsidy-photos', { params }),
  createSubsidyPhotosDownloadTicket: (params) => api.get('/sales/subsidy-photos/batch-download-ticket', { params }),
  getSubsidyPhotosDownloadUrl: (ticket, params) => buildNativeDownloadUrl('/sales/subsidy-photos/batch-download', {
    ...params,
    downloadToken: ticket
  }),
  downloadSubsidyPhotosArchiveWithProgress: (ticket, params, onProgress) => downloadBlobWithProgress(
    '/sales/subsidy-photos/batch-download',
    { ...params, downloadToken: ticket },
    onProgress
  ),
  resolveCloudFileUrls: (fileIds) => api.post('/storage/file-urls', { fileIds }),
  uploadFile: (file, category = 'general', onUploadProgress) => {
    const formData = new FormData()
    formData.append('file', file)
    formData.append('category', category)
    return api.post('/storage/upload', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
      onUploadProgress
    })
  },
  replaceSubsidyPhotos: (orderId, data) => api.post(`/sales/subsidy-photos/${orderId}`, data, {
    headers: { 'Content-Type': 'multipart/form-data' }
  }),
  getSubsidyPhotoFile: (orderId, photoId) => exportApi.get(`/sales/subsidy-photos/${orderId}/files/${encodeURIComponent(photoId)}`, {
    responseType: 'blob'
  }),
  downloadSubsidyPhotosArchive: (orderId) => exportApi.get(`/sales/subsidy-photos/${orderId}/download`, {
    responseType: 'blob'
  }),
  downloadAllSubsidyPhotosArchive: (params) => exportApi.get('/sales/subsidy-photos/batch-download', {
    params,
    responseType: 'blob'
  }),
  createSales: (data) => data.orderId ? api.post('/sales/create', data) : createSalesOnce('/sales/create', data),
  saveSalesDraft: (data) => createSalesOnce('/sales/draft', data),
  updateSalesDraft: saveSalesDraftOnce,
  submitSalesDraft: (id) => api.post(`/sales/draft/${id}/submit`),
  deleteSalesDraft: (id) => api.delete(`/sales/draft/${id}`),
  getSalesDetail: (id, params) => api.get(`/sales/${id}`, { params }),
  getSalesReturnRequests: (params) => api.get('/sales/return-requests', { params }),
  submitSalesReturnRequest: (data) => api.post('/sales/return-requests', data),
  previewReturnRefund: (data) => api.post('/sales/return-refund-preview', data),
  reviewSalesReturn: (id, data) => api.post(`/sales/return-requests/${id}/review`, data),
  getCustomerRefunds: () => api.get('/sales/customer-refunds'),
  queryRefundPayments: data => api.post('/sales/customer-refunds/query', data),
  refundSelection: data => api.post('/sales/customer-refunds/selection', data),
  exportRefundPayments: data => exportApi.post('/sales/customer-refunds/export', data, {responseType:'blob'}),
  previewRefundPayments: data => api.post('/sales/customer-refunds/preview', data, {timeout:60000}),
  confirmRefundPayments: data => api.post('/sales/customer-refunds/confirm', data, {timeout:120000}),
  getSalesInvoiceFacts: (orderId, params) => api.get(`/sales/orders/${orderId}/invoice-facts`, { params }),
  registerSalesInvoiceFact: (orderId, data) => api.post(`/sales/orders/${orderId}/invoice-facts`, data),
  getCustomerRefundDetail: (type, id) => api.get(`/sales/customer-refunds/${type}/${encodeURIComponent(id)}`),
  completeCustomerRefund: (type, id, data) => api.post(`/sales/customer-refunds/${type}/${encodeURIComponent(id)}/complete`, data),
  confirmSalesReturnRefund: (id, data) => api.post(`/sales/return-requests/${id}/refund-confirm`, data),
  getAuxiliaryStaff: () => api.get('/sales/auxiliary-staff'),
  updateSales: (id, data) => api.put(`/sales/${id}`, data),
  approveOrder: (id, data) => api.post(`/sales/${id}/approve`, data),
  rejectOrder: (id, data) => api.post(`/sales/${id}/reject`, data),
  recalculateSalesSettlementCost: (id) => api.post(`/sales/${id}/recalculate-settlement-cost`),
  getPaymentMethods: storeId => api.get('/sales/payment-methods', {params:{storeId}}),
  getDepositList: (params) => api.get('/sales/deposits', { params }),
  createDeposit: (data) => api.post('/sales/deposits', data),
  archiveDeposit: (id) => api.post(`/sales/deposits/${id}/archive`),
  refundDeposit: (id, data) => api.post(`/sales/deposits/${id}/refund`, data),
  withdrawDepositRefund: (id) => api.post(`/sales/deposit-refunds/${id}/withdraw`),
  getDepositRefunds: (params) => api.get('/sales/deposit-refunds', { params }),
  reviewDepositRefund: (id, data) => api.post(`/sales/deposit-refunds/${id}/review`, data),
  getAvailableDeposits: (params) => api.get('/sales/deposits/available', { params }),
  getProductPns: (storeId, productId) => api.get(`/sales/product-pns/${storeId}/${productId}`),
  getProductSns: (storeId, productId, pnCode) => api.get(`/sales/product-sns/${storeId}/${productId}`, { params: { pnCode } }),

  // Inventory
  getInventoryList: (params) => api.get('/inventory/list', { params }),
  exportInventoryList: (params) => exportExcel('/inventory/list/export', params, `库存汇总_${new Date().toISOString().slice(0, 10)}.xlsx`),
  exportInventorySummary: (params) => exportExcel('/inventory/summary-export', params, `库存简表_${new Date().toISOString().slice(0, 10)}.xlsx`),
  importSupplierInventory: (file, vendor) => {
    const formData = new FormData()
    formData.append('file', file)
    formData.append('vendor', vendor)
    return api.post('/inventory/supplier-inventory/import', formData, {
      headers: { 'Content-Type': 'multipart/form-data' }
    })
  },
  getSnInventoryList: (params) => api.get('/inventory/sn-inventory-list', { params }),
  exportSnInventoryList: (params) => exportExcel('/inventory/sn-inventory-list/export', params, `SN库存清单_${new Date().toISOString().slice(0, 10)}.xlsx`),
  getSnSalesPolicy: snId => api.get(`/inventory/sn/${snId}/sales-policy`),
  setSnSalesPolicy: (snId, data) => api.put(`/inventory/sn/${snId}/sales-policy`, data),
  getSnBonus: params => api.get('/sales/sn-bonus', { params }),
  registerSnBonus: data => api.post('/sales/sn-bonus/register', data),
  recoverSnBonus: (id, data) => api.post(`/sales/sn-bonus/${id}/recover`, data),
  rebuildSnBonusExpense: id => api.post(`/sales/sn-bonus/batches/${id}/rebuild-expense`),
  setSnSpecialPrice: (snId, data) => api.put(`/inventory/sn/${snId}/special-price`, data),
  cancelSnSpecialPrice: (snId, data = {}) => api.delete(`/inventory/sn/${snId}/special-price`, { data }),
  getSnSpecialPriceHistory: (snId) => api.get(`/inventory/sn/${snId}/special-price-history`),
  getSnList: (params) => api.get('/inventory/sn-list', { params }),
  getProductFlow: (params) => api.get('/inventory/product-flow', { params }),
  submitSnChangeApplication: (data) => api.post('/inventory/sn-change-applications', data),
  adjustSnLocation: (snId, data) => api.post(`/inventory/sn/${snId}/location-adjust`, data),
  adjustProductLocation: (productId, data) => api.post(`/inventory/product/${productId}/location-adjust`, data),
  getSalesInvoiceDefaults: data => api.post('/sales/invoice-defaults', data),
  snTrace: (snCode, params) => api.get(`/inventory/sn-trace/${encodeURIComponent(snCode)}`, { params }),
  getSnTraceInboundDetail: (inboundId) => api.get(`/inventory/sn-trace-inbound/${encodeURIComponent(inboundId)}`),
  getResourceRights: (params) => api.get('/inventory/resource-rights', { params }),
  getInventoryEducationPolicies: (params) => api.get('/inventory/resource-rights/education-policy', { params }),
  exportInventoryResourcePolicy: (section, params, fileName) => exportExcel('/inventory/' + section + '/export', params, fileName + '.xlsx'),
  exportResourceRights: (params) => exportExcel('/inventory/resource-rights/export', params, `库存资源权益_${new Date().toISOString().slice(0, 10)}.xlsx`),
  getResourceClaimList: (params) => api.get('/inventory/resource-rights/changes', { params }),
  getSnResourceRights: (snId) => api.get(`/inventory/sn/${snId}/resource-rights`),
  saveSnResourceRights: (snId, data) => api.put(`/inventory/sn/${snId}/resource-rights`, data),
  completeOtherPolicyResource: (snId) => api.post(`/inventory/sn/${snId}/other-policy/complete`),
  getResourceRightChanges: (params) => api.get('/inventory/resource-rights/changes', { params }),
  submitResourceClaim: (data) => api.post('/inventory/resource-rights/claim', data),
  reviewResourceClaim: (id, data) => api.post(`/inventory/resource-rights/claim/${id}/review`, data),
  getProductResourceCostConfigs: (params) => api.get('/inventory/resource-rights/cost-configs', { params }),
  getResourceCostAdjustments: (params) => api.get('/inventory/resource-rights/cost-adjustments', { params }),
  saveProductResourceCostConfig: (data) => api.post('/inventory/resource-rights/cost-configs', data),
  batchAdjustResourceRights: (data) => api.post('/inventory/resource-rights/batch-adjust', data),
  importEducationSubsidyPolicies: (file) => {
    const formData = new FormData(); formData.append('file', file)
    return api.post('/inventory/resource-rights/education-policy/import', formData, { headers: { 'Content-Type': 'multipart/form-data' }, timeout: 60000 })
  },
  listEducationImportTasks: () => api.get('/inventory/resource-rights/education-policy/import/tasks'),
  getEducationImportTask: id => api.get(`/inventory/resource-rights/education-policy/import/tasks/${id}`),
  resumeEducationImportTask: id => api.post(`/inventory/resource-rights/education-policy/import/tasks/${id}/resume`),
  getSalesCashRebatePolicies: (params) => api.get('/inventory/sales-cash-rebates/policies', { params }),
  getSalesCashRebateTemplate: () => api.get('/inventory/sales-cash-rebates/policies/template', { responseType: 'blob' }),
  importSalesCashRebatePolicies: (file) => {
    const formData = new FormData(); formData.append('file', file)
    return api.post('/inventory/sales-cash-rebates/policies/import', formData, { headers: { 'Content-Type': 'multipart/form-data' }, timeout: 180000 })
  },
  getEligibleSalesCashRebateItems: (params) => api.get('/inventory/sales-cash-rebates/eligible', { params }),
  createSalesCashRebateClaim: (data) => api.post('/inventory/sales-cash-rebates/claims', data),
  getSalesCashRebateClaims: (params) => api.get('/inventory/sales-cash-rebates/claims', { params }),
  reviewSalesCashRebateClaim: (claimId, data) => api.post(`/inventory/sales-cash-rebates/claims/${claimId}/review`, data),
  supplementEducationResource: (data) => api.post('/inventory/resource-rights/education-supplement', data),
  importBatchResourceRights: (file) => {
    const formData = new FormData(); formData.append('file', file)
    return api.post('/inventory/resource-rights/batch-import', formData, { headers: { 'Content-Type': 'multipart/form-data' }, timeout: 180000 })
  },
  batchRefreshResourceRights: (data) => api.post('/inventory/resource-rights/batch-refresh', data),
  reverseSaleUseResource: (data) => api.post('/inventory/resource-rights/reverse-sale-use', data),
  getResourceCategories: (params) => api.get('/inventory/resource-categories', { params }),
  getResourceRewardRules: (params) => api.get('/inventory/resource-rights/reward-rules', { params }),
  saveResourceRewardRules: (data) => api.post('/inventory/resource-rights/reward-rules', data),
  saveResourceCategory: (data) => api.post('/inventory/resource-categories', data),
  deleteResourceCategory: (categoryId) => api.delete(`/inventory/resource-categories/${categoryId}`),
  getGoodsTypes: (params) => api.get('/inventory/goods-types', { params }),
  saveGoodsType: (data) => api.post('/inventory/goods-types', data),
  deleteGoodsType: (goodsTypeId) => api.delete(`/inventory/goods-types/${goodsTypeId}`),
  getResourceSettlements: (params) => api.get('/inventory/resource-settlements', { params }),
  exportResourceSettlements: (params) => exportExcel('/inventory/resource-settlements/export', params, `待下账返利池_${new Date().toISOString().slice(0, 10)}.xlsx`),
  getRebatePolicyDetail: id => api.get(`/inventory/resource-settlements/${id}/policy-detail`),
  getRebateCreditUsage: id => api.get(`/inventory/resource-settlements/${id}/credit-usage`),
  saveRebateTaxEvidence: (id, data) => api.post(`/inventory/resource-settlements/${id}/tax-evidence`, data),
  createManualRebateSettlement: (data) => api.post('/inventory/resource-settlements/manual-rebate', data),
  batchSettleRebateResources: (data) => api.post('/inventory/resource-settlements/batch-settle', data),
  linkRebateSettlement: (settlementId, data) => api.post(`/inventory/resource-settlements/${settlementId}/link`, data),
  settleResource: (settlementId, data = {}) => api.post(`/inventory/resource-settlements/${settlementId}/settle`, data),
  cancelResourceSettlement: (settlementId, data) => api.post(`/inventory/resource-settlements/${settlementId}/cancel`, data),
  reverseResourceSettlement: (settlementId, data) => api.post(`/inventory/resource-settlements/${settlementId}/reverse`, data),
  getInboundList: (params) => api.get('/inventory/inbound-list', { params }),
  getInboundDetail: (inboundId) => api.get(`/inventory/inbound-detail/${inboundId}`),
  executeInbound: (data) => api.post('/inventory/execute-inbound', data),
  getReturnList: (params) => api.get('/inventory/return-list', { params }),
  requestReturn: (data) => api.post('/inventory/request-return', data),
  approveReturn: (data) => api.post('/inventory/approve-return', data),
  executeReturn: (data) => api.post('/inventory/execute-return', data),
  getLocationsByStore: (storeId, params) => api.get(`/inventory/locations/${storeId}`, { params }),
  inbound: (data) => api.post('/inventory/inbound', data),
  outbound: (data) => api.post('/inventory/outbound', data),
  transfer: (data) => api.post('/inventory/transfer', data),
  rentalTransferOptions: fromStoreId => api.get('/inventory/transfer-rental-options', { params: { fromStoreId, scope:'transfer' } }),
  getTransferList: (params) => api.get('/inventory/transfer-list', { params }),
  getTransferDetail: (id, params) => api.get(`/inventory/transfer/${id}`, { params }),
  confirmTransferOut: (data) => api.post('/inventory/transfer/confirm-out', data),
  confirmTransferIn: (data) => api.post('/inventory/transfer/confirm-in', data),
  returnTransfer: (data) => api.post('/inventory/transfer/return', data),
  revokeTransfer: (data) => api.post('/inventory/transfer/revoke', data),
  rejectTransfer: (data) => api.post('/inventory/transfer/reject', data),
  getConversionList: (params) => api.get('/inventory/conversion-list', { params }),
  getConversionDetail: (id) => api.get(`/inventory/conversion/${id}`),
  createConversion: (data) => api.post('/inventory/conversion', data),
  previewConversion: (data) => api.post('/inventory/conversion/preview', data),
  voidConversion: (id, data) => api.post(`/inventory/conversion/${id}/void`, data),
  getInventoryBatchApplications: (params) => api.get('/inventory/batch-maintenance', { params }),
  getInventoryBatchApplicationDetail: (id) => api.get(`/inventory/batch-maintenance/${id}`),
  importInventoryBatchApplication: (file, data) => {
    const formData = new FormData();
    formData.append('file', file);
    Object.entries(data || {}).forEach(([key, value]) => formData.append(key, value));
    return api.post('/inventory/batch-maintenance/import', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
      timeout: 180000
    });
  },
  reviewInventoryBatchApplication: (id, data) => api.post(`/inventory/batch-maintenance/${id}/review`, data),

  // Purchase
  getPurchaseRequestList: (params) => api.get('/purchase/request-list', { params }),
  exportPurchaseRequests: (params) => exportExcel('/purchase/request-list/export', params, `采购申请_${new Date().toISOString().slice(0, 10)}.xlsx`),
  getPurchaseRequestDetail: (id, params) => api.get(`/purchase/request-detail/${id}`, { params }),
  getPurchaseBasisOptions: () => api.get('/purchase/basis-options'),
  getPurchaseZeroCostNotice: (data) => api.post('/purchase/zero-cost-notice', data),
  updatePurchaseRequestRemark: (id, data) => api.put(`/purchase/request/${id}/remark`, data),
  createPurchaseRequest: (data) => api.post('/purchase/create-request', data),
  savePurchaseRequestDraft: (data) => api.post('/purchase/request-draft', data),
  updatePurchaseRequestDraft: (id, data) => api.put(`/purchase/request-draft/${id}`, data),
  submitPurchaseRequestDraft: (id) => api.post(`/purchase/request-draft/${id}/submit`),
  deletePurchaseRequestDraft: (id) => api.delete(`/purchase/request-draft/${id}`),
  approvePurchaseRequest: (id, data) => api.post(`/purchase/approve-request/${id}`, data),
  revokePurchaseRequest: (id, data) => api.post(`/purchase/revoke-request/${id}`, data),
  getPurchaseAdjustmentPreview: (id) => api.get(`/purchase/adjustment-preview/${id}`),
  createPurchaseAdjustment: (data) => api.post('/purchase/create-adjustment', data),
  getSupplierList: (params) => api.get('/purchase/supplier-list', { params }),
  getAllSuppliers: () => api.get('/purchase/supplier-all'),
  createSupplier: (data) => api.post('/purchase/supplier', data),
  updateSupplier: (id, data) => api.put(`/purchase/supplier/${id}`, data),
  deleteSupplier: (id) => api.delete(`/purchase/supplier/${id}`),
  sortSuppliers: (data) => api.post('/purchase/supplier/sort', data),

  // Finance
  getFreightPlatforms: (params) => api.get('/finance/freight/platforms', { params }),
  getFreightAccountOptions: (storeId, unitId) => api.get('/finance/freight/account-options', { params: { storeId, unitId } }),
  getMyFreightAttributionUnits: () => api.get('/finance/freight/my-attribution-units'),
  createIndependentFreight: (data) => api.post('/finance/freight/independent', data),
  getPrepaidExpenseAccounts: () => api.get('/finance/prepaid-expense/accounts'),
  createPrepaidExpenseAccount: (data) => api.post('/finance/prepaid-expense/accounts', data),
  getPrepaidExpenseEntries: (id, params) => api.get(`/finance/prepaid-expense/accounts/${id}/entries`, { params }),
  previewFreightBill: (id, data) => api.post(`/finance/prepaid-expense/accounts/${id}/bills/preview`, data),
  importFreightBill: (id, data) => api.post(`/finance/prepaid-expense/accounts/${id}/bills`, data),
  getFreightBill: (id, batch) => api.get(`/finance/prepaid-expense/accounts/${id}/bills/${batch}`),
  confirmFreightBillLine: (id, batch, line, data) => api.post(`/finance/prepaid-expense/accounts/${id}/bills/${batch}/lines/${line}/confirm`, data),
  getFreightMonth: (id, month) => api.get(`/finance/prepaid-expense/accounts/${id}/months/${month}`),
  getFreightMonthSummary: (id, month) => api.get(`/finance/prepaid-expense/accounts/${id}/months/${month}/freight-summary`),
  closeFreightMonth: (id, month, data) => api.post(`/finance/prepaid-expense/accounts/${id}/months/${month}/close`, data),
  reopenFreightMonth: (id, month, data) => api.post(`/finance/prepaid-expense/accounts/${id}/months/${month}/reopen`, data),
  assignFreightClaim: (id, freightId, data) => api.post(`/finance/prepaid-expense/accounts/${id}/claims/${freightId}/assign`, data),
  batchAssignFreightClaims: (id, data) => api.post(`/finance/prepaid-expense/accounts/${id}/claims/batch-assign`, data),
  listAssignedFreightClaims: (page) => api.get('/finance/freight/assigned-claims', { params: { page } }),
  listFreightAttributionUnits: () => api.get('/finance/freight/attribution-units'),
  saveFreightAttributionUnit: (id, data) => id
    ? api.put(`/finance/freight/attribution-units/${id}`, data) : api.post('/finance/freight/attribution-units', data),
  handleAssignedFreightClaim: (id, freightId, data) => api.post(`/finance/freight/accounts/${id}/claims/${freightId}/handle`, data),
  batchHandleFreightClaims: (id, data) => api.post(`/finance/freight/accounts/${id}/claims/batch-handle`, data),
  createFreightPlatform: (data) => api.post('/finance/freight/platforms', data),
  updateFreightPlatform: (id, data) => api.put(`/finance/freight/platforms/${id}`, data),
  deleteFreightPlatform: (id) => api.delete(`/finance/freight/platforms/${id}`),
  getFreightRecords: (params) => api.get('/finance/freight/records', { params }),
  exportFreightRecords: (params) => exportExcel('/finance/freight/records/export', params, `运费记录_${new Date().toISOString().slice(0, 10)}.xlsx`),
  getDailyDetails: (params) => api.get('/finance/daily-details', { params }),
  exportDailyDetails: (params) => exportExcel('/finance/daily-details/export', params, `日结单_${new Date().toISOString().slice(0, 10)}.xlsx`),
  getNationalSubsidyReceivables: (params) => api.get('/finance/national-subsidy-receivables', { params }),
  exportNationalSubsidyReceivables: (params) => exportExcel('/finance/national-subsidy-receivables/export', params, `国补应收单_${new Date().toISOString().slice(0, 10)}.xlsx`),
  createManualNationalSubsidyReceivable: (data) => api.post('/finance/national-subsidy-receivables/manual', data),
  getSubsidyAccountRoutes: () => api.get('/finance/national-subsidy-account-routes'),
  saveSubsidyAccountRoute: (data) => api.put('/finance/national-subsidy-account-routes', data),
  getSubsidyReceipts: (params) => api.get('/finance/national-subsidy-receipts', { params }),
  createSubsidyReceipt: (data) => api.post('/finance/national-subsidy-receipts', data),
  allocateSubsidyReceipt: (id, data) => api.post(`/finance/national-subsidy-receipts/${id}/allocate`, data),
  refundSubsidyReceipt: (id, data) => api.post(`/finance/national-subsidy-receipts/${id}/refund`, data),
  reverseSubsidyReceipt: (id, data) => api.post(`/finance/national-subsidy-receipts/${id}/reverse`, data),
  getSubsidyAdjustments: (params) => api.get('/finance/national-subsidy-adjustments', { params }),
  submitSubsidyAdjustment: (data) => api.post('/finance/national-subsidy-adjustments', data),
  reviewSubsidyAdjustment: (id, data) => api.post(`/finance/national-subsidy-adjustments/${id}/review`, data),
  reverseSubsidyAdjustment: (id, data) => api.post(`/finance/national-subsidy-adjustments/${id}/reverse`, data),
  getDailyStatement: (params) => api.get('/finance/daily-statement', { params }),
  getDailyStatementDetail: (id) => api.get(`/finance/daily-statement/${id}`),
  getSettlementSummary: (params) => api.get('/finance/settlement-summary', { params }),
  batchSettle: (data) => api.post('/finance/batch-settle', data),
  listNonPurchaseReceipts: params => api.get('/inventory/non-purchase', { params }),
  createNonPurchaseReceipt: data => api.post('/inventory/non-purchase', data),
  receiveNonPurchaseReceipt: (id, data) => api.post(`/inventory/non-purchase/${id}/receive`, data),
  cancelNonPurchaseReceipt: id => api.post(`/inventory/non-purchase/${id}/cancel`),
  settleNationalSubsidyReceivables: (data) => api.post('/finance/national-subsidy-receivables/settle', data),
  createExpense: (data) => api.post('/finance/expense', data),
  saveExpenseDraft: (data) => api.post('/finance/expense-draft', data),
  updateExpenseDraft: (id, data) => api.put(`/finance/expense-draft/${id}`, data),
  deleteExpenseDraft: (id) => api.delete(`/finance/expense-draft/${id}`),
  submitExpenseDraft: (id) => api.put(`/finance/expense-draft/${id}/submit`),
  cancelExpense: (id,data) => api.post(`/finance/expense/${id}/cancel`,data),
  withdrawExpense: (id, data = {}) => api.post(`/finance/expense/${id}/withdraw`, data),
  getExpenseList: (params) => api.get('/finance/expense-list', { params }),
  exportExpenseList: (params) => exportExcel('/finance/expense-list/export', params, `费用报销管理_${new Date().toISOString().slice(0, 10)}.xlsx`),
  getExpenseDetail: (id) => api.get(`/finance/expense/${id}`),
  updateExpenseInvoiceType: (id, data) => api.put(`/finance/expense/${id}/invoice-type`, data),
  updateExpenseAttribution: (id, data) => api.put(`/finance/expense/${id}/attribution`, data),
  getExpensePerformanceAllocations: (id, params = {}) => api.get(`/finance/expense/${id}/performance-allocations`, { params }),
  getExpensePerformanceStaffOptions: (id) => api.get(`/finance/expense/${id}/performance-staff-options`),
  createExpensePerformanceAllocations: (id, data) => api.post(`/finance/expense/${id}/performance-allocations`, data),
  getExpensePerformanceAllocationReviews: (params = {}) => api.get('/finance/expense-performance-allocations', { params: { ...params, scope: 'review' } }),
  reviewExpensePerformanceAllocation: (id, data) => api.post(`/finance/expense-performance-allocations/${id}/review`, data),
  getExpenseAccountingPeriods: (params = {}) => api.get('/finance/expense-accounting-periods', { params }),
  closeExpenseAccountingPeriod: (monthKey, data = {}) => api.post(`/finance/expense-accounting-periods/${monthKey}/close`, data),
  reopenExpenseAccountingPeriod: (monthKey, data = {}) => api.post(`/finance/expense-accounting-periods/${monthKey}/reopen`, data),
  reviewExpense: (id, data) => api.post(`/finance/expense/${id}/review`, data),
  submitExpense: (id, data) => api.put(`/finance/expense/submit/${id}`, data),
  payExpense: (id, data) => api.put(`/finance/expense/pay/${id}`, data),
  getPayableList: (params) => api.get('/finance/payable-list', { params }),
  getEvidenceQueue:params=>api.get('/finance/purchase-invoices/evidence-queue',{params}),
  registerExpenseEvidence:(id,data)=>api.post('/finance/purchase-invoices/expense/'+id+'/evidence',data),
  getPurchaseInvoiceCandidates: (params) => api.get('/finance/purchase-invoices/candidates', { params }),
  exportPurchaseInvoiceCandidates: (params = {}) => exportExcel('/finance/purchase-invoices/candidates/export', params, `未登记发票清单_${new Date().toISOString().slice(0, 10)}.xlsx`),
  getPurchaseInvoices: (params) => api.get('/finance/purchase-invoices', { params }),
  createPurchaseInvoice: (data) => api.post('/finance/purchase-invoices', data),
  previewPurchaseInvoice: (data) => api.post('/finance/purchase-invoices/preview', data),
  returnPurchaseInvoice: (id, reason) => api.post(`/finance/purchase-invoices/${encodeURIComponent(id)}/return`, { reason }),
  importPurchaseInvoices: (rows) => api.post('/finance/purchase-invoices/import', { rows }),
  exportPurchaseInvoices: (params) => exportExcel('/finance/purchase-invoices/export', params, `采购进项发票_${new Date().toISOString().slice(0, 10)}.xlsx`),
  exportPayableList: (params) => exportExcel('/finance/payable-list/export', params, `应付管理_${new Date().toISOString().slice(0, 10)}.xlsx`),
  getUnpaidBySupplier: (params) => api.get('/finance/unpaid-by-supplier', { params }),
  getPayableSettlementItems: (params) => api.get('/finance/payable-settlement-items', { params }),
  createSettlement: (data) => api.post('/finance/create-settlement', data),
  createExpenseSettlement: (data) => api.post('/finance/create-expense-settlement', data),
  getSettlementList: (params) => api.get('/finance/settlement-list', { params }),
  exportSettlementList: (params) => exportExcel('/finance/settlement-list/export', params, `应付结算单_${new Date().toISOString().slice(0, 10)}.xlsx`),
  getSettlementDetail: (id) => api.get(`/finance/settlement/${id}`),
  updateSettlementRemark: (id, data) => api.put(`/finance/settlement/${id}/remark`, data),
  getSettlementDraft: (id) => api.get(`/finance/settlement/${id}/edit`),
  updateSettlementDraft: (id, data) => api.put(`/finance/settlement/${id}/draft`, data),
  deleteSettlementDraft: (id) => api.delete(`/finance/settlement/${id}`),
  submitSettlement: (data) => api.post('/finance/settlement/submit', data),
  financeSelectionSummary: (kind, ids) => api.post(`/finance/${kind}/selection-summary`, { ids }),
  financeBatchSubmit: (kind, ids) => api.post(`/finance/${kind}/batch-submit`, { ids }),
  revokeSettlement: (data) => api.post('/finance/settlement/revoke', data),
  confirmSettlement: (data) => api.post('/finance/settlement/confirm', data),
  registerSupplierRefund: (data) => api.post('/finance/settlement/supplier-refund', data),
  confirmSupplierRefund: (data) => api.post('/finance/settlement-payment/supplier-refund', data),
  rejectSettlement: (data) => api.post('/finance/settlement/reject', data),
  voidSettlement: (data) => api.post('/finance/settlement/void', data),
  confirmPaymentInvoiceType: (id, data) => api.put(`/finance/settlement-payment/${id}/invoice-type`, data),
  getSettlementPaymentCandidates: (params) => api.get('/finance/settlement-payment/candidates', { params }),
  exportSettlementPayments: (params) => exportApi.get('/finance/settlement-payment/export', {
    params,
    responseType: 'blob'
  }).then(response => {
    const url = window.URL.createObjectURL(new Blob([response.data], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    }))
    const link = document.createElement('a')
    link.href = url
    let fileName = `应付实际付款_${new Date().toISOString().slice(0, 10)}.xlsx`
    const contentDisposition = response.headers['content-disposition']
    if (contentDisposition) {
      const encodedMatch = contentDisposition.match(/filename\*=UTF-8''([^;]+)/i)
      const fileNameMatch = contentDisposition.match(/filename="?([^";]+)"?/i)
      if (encodedMatch && encodedMatch[1]) {
        fileName = decodeURIComponent(encodedMatch[1])
      } else if (fileNameMatch && fileNameMatch[1]) {
        fileName = fileNameMatch[1].replace(/['"]/g, '')
      }
    }
    link.setAttribute('download', fileName)
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    window.URL.revokeObjectURL(url)
  }),
  validateSettlementPaymentImport: (data) => api.post('/finance/settlement-payment/import/validate', data),
  commitSettlementPaymentImport: (data) => api.post('/finance/settlement-payment/import/commit', data),
  createBatchSettlementPayment: (data) => api.post('/finance/settlement-payment/batch', data),
  createDirectSettlementPayment: (data) => api.post('/finance/settlement-payment/direct', data),
  getSettlementPaymentBatches: (params) => api.get('/finance/settlement-payment/batches', { params }),
  getPaidSettlementPaymentDetails: (params) => api.get('/finance/settlement-payment/paid-details', { params }),
  getExpenseFormOptions: params => api.get('/finance/expense/form-options', { params }),
  exportSettlementPaymentBatches: (params) => exportPaymentWorkbook('/finance/settlement-payment/batches/export', params, '付款批次.xlsx'),
  exportPaidSettlementPaymentDetails: (params) => exportPaymentWorkbook('/finance/settlement-payment/paid-details/export', params, '已付款明细.xlsx'),
  getSettlementPaymentBatchDetail: (id) => api.get(`/finance/settlement-payment/batch/${id}`),
  voidSettlementPaymentBatch: (data) => api.post('/finance/settlement-payment/batch/void', data),
  confirmPayment: (data) => api.post('/finance/confirm-payment', data),
  cancelPayment: (data) => api.post('/finance/cancel-payment', data),
  getSettlementAccountsBalance: (params) => api.get('/finance/settlement-accounts/balance', { params }),
  getAccountTransactions: (accountId, params) => api.get(`/finance/settlement-account/${accountId}/transactions`, { params }),
  addAccountTransaction: (data) => api.post('/finance/settlement-account/transaction', data),
  getRebateList: (params) => api.get('/finance/rebate-list', { params }),
  exportRebateList: (params) => exportExcel('/finance/rebate-list/export', params, `返利流水_${new Date().toISOString().slice(0, 10)}.xlsx`),
  getRebateBalance: (params) => api.get('/finance/rebate-balance', { params }),
  getRebateSummary: () => api.get('/finance/rebate-summary'),
  addRebate: (data) => api.post('/finance/add-rebate', data),
  getRebatePostingOrders: (params) => api.get('/finance/rebate-posting-orders', { params }),
  reverseRebatePostingOrder: (id, data) => api.post(`/finance/rebate-posting-orders/${id}/reverse`, data),
  createManufacturerPolicy: (data) => api.post('/finance/manufacturer-policy', data),
  updateManufacturerPolicy: (id, data) => api.put(`/finance/manufacturer-policy/${id}`, data),
  getManufacturerPolicyList: (params) => api.get('/finance/manufacturer-policy-list', { params }),
  importManufacturerPrices: (data) => api.post('/finance/manufacturer-price/import', data),
  importManufacturerOperations: (data) => api.post('/finance/manufacturer-operations/import', data),
  importInventoryNbPolicy: (data) => api.post('/inventory/resource-rights/nb-policy/import', data),
  getInventoryNbPolicies: (params) => api.get('/inventory/resource-rights/nb-policy', { params }),
  getManufacturerPriceHistory: (params) => api.get('/finance/manufacturer-price-history', { params }),
  getRebateEstimateList: (params) => api.get('/finance/rebate-estimate-list', { params }),
  getSalesCostAdjustmentList: (params) => api.get('/finance/sales-cost-adjustment-list', { params }),

  // Product
  getProductList: (params) => api.get('/product/list', { params }),
  searchProduct: (params) => api.get('/product/search', { params }),
  createProduct: (data) => api.post('/product/application', data),
  getProductApplicationList: (params) => api.get('/product/application-list', { params }),
  getProductApplicationDetail: (id) => api.get(`/product/application/${id}`),
  reviewProductApplication: (id, data) => api.post(`/product/application/${id}/review`, data),
  updateProduct: (id, data) => api.put(`/product/update/${id}`, data),
  deleteProduct: (id) => api.delete(`/product/delete/${id}`),
  batchDeleteProducts: (data) => api.post('/product/batch-delete', data),
  togglePause: (id) => api.post(`/product/toggle-pause/${id}`),
  importProducts: (file) => {
    const formData = new FormData();
    formData.append('file', file);
    return api.post('/product/import', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
      timeout: 120000
    });
  },
  getProductImportTask: (taskId) => api.get(`/product/import/task/${taskId}`),
  downloadProductImportErrors: (taskId) => exportExcel(
    `/product/import/task/${taskId}/errors`,
    {},
    '商品导入失败清单.xlsx'
  ),
  exportProducts: (params) => exportExcel('/product/export', params, `商品导出_${new Date().toISOString().slice(0, 10)}.xlsx`),
  exportCostPrices: (params) => exportExcel('/product/export', { ...(params || {}), exportType: 'price' }, `商品成本导出_${new Date().toISOString().slice(0, 10)}.xlsx`),
  getPnList: (params) => api.get('/product/pn-list', { params }),
  addPn: (data) => api.post('/product/pn', data),
  // 商品条码
  getBarcodes: (params) => api.get('/product/barcode', { params }),
  addBarcode: (data) => api.post('/product/barcode', data),
  deleteBarcode: (id) => api.delete(`/product/barcode/${id}`),
  // 商品分类
  getCategoryTree: () => api.get('/product/category/tree'),
  createCategory: (data) => api.post('/product/category', data),
  updateCategory: (id, data) => api.put(`/product/category/${id}`, data),
  deleteCategory: (id) => api.delete(`/product/category/${id}`),
  sortCategories: (data) => api.post('/product/category/sort', data),
  // 分类字段配置
  getCategoryFields: (categoryId) => api.get('/product/category/fields', { params: { categoryId } }),
  saveCategoryFields: (data) => api.post('/product/category/fields', data),
  getCategoryFieldConfig: (categoryId) => api.get('/product/category/field-config', { params: { categoryId } }),
  // 商品价格
  getPriceList: (params) => api.get('/product/price/list', { params }),
  getInventoryPricing: (params) => api.get('/product/price/inventory-pricing', { params }),
  getInventoryFoundation: (params) => api.get('/product/price/inventory-foundation', { params }),
  confirmInventoryCosts: (items) => api.post('/product/price/inventory-foundation/confirm-batch', {items}),
  updateInventoryFoundation: (id, data) => api.put(`/product/price/inventory-foundation/${encodeURIComponent(id)}`, data),
  getInventoryFoundationHistory: (id) => api.get(`/product/price/inventory-foundation/${encodeURIComponent(id)}/history`),
  linkInventoryFoundation: (data) => api.post('/product/price/inventory-foundation/link', data),
  getInventoryPricingHistory: (snId) => api.get(`/product/price/inventory-pricing/${encodeURIComponent(snId)}/history`),
  previewInventoryPricing: (data) => api.post('/product/price/inventory-pricing/preview', data),
  applyInventoryPricing: (data) => api.post('/product/price/inventory-pricing/apply', data),
  setPrice: (data) => api.post('/product/price/set', data),
  refreshCostPrice: (productId) => api.post(`/product/price/refresh-cost/${productId}`),
  batchRefreshCost: (data) => api.post('/product/price/batch-refresh-cost', data),
  setCostPriceLock: (data) => api.post('/product/price/cost-lock', data),
  getPriceChangeHistory: (params) => api.get('/product/price/history', { params }),
  validateImportPrices: (file) => {
    const formData = new FormData();
    formData.append('file', file);
    return api.post('/product/price/import/validate', formData, {
      headers: { 'Content-Type': 'multipart/form-data' }
    });
  },
  importPrices: (file) => {
    const formData = new FormData();
    formData.append('file', file);
    return api.post('/product/price/import', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
      timeout: 120000
    });
  },
  importCostRefresh: (file) => {
    const formData = new FormData();
    formData.append('file', file);
    return api.post('/product/price/import-cost-refresh', formData, {
      headers: { 'Content-Type': 'multipart/form-data' }
    });
  },

  // Store
  getStoreList: (params) => api.get('/store/list', { params }),
  getAllStores: () => api.get('/store/all'),
  getOrderStoreOptions: () => api.get('/store/order-options'),
  getReadableStoreList: () => api.get('/store/readable'),
  getInventoryReadableStoreList: () => api.get('/store/inventory-readable'),
  getInventorySummaryStoreList: () => api.get('/store/inventory-summary-readable'),
  getTransferStores: () => api.get('/store/transfer-options'),
  createStore: (data) => api.post('/store/create', data),
  updateStore: (id, data) => api.put(`/store/update/${id}`, data),
  deleteStore: (id) => api.delete(`/store/delete/${id}`),
  getRegionList: () => api.get('/store/regions'),

  // Report
  getSalesReport: (params) => api.get('/report/sales', { params }),
  getSalesStatement: (params) => api.get('/report/sales-statement', { params }),
  getCustomerSourceAnalysis: (params) => api.get('/report/customer-source-analysis', { params }),
  getCustomerSourceDetail: (params) => api.get('/report/customer-source-analysis/detail', { params }),
  getInventoryReport: (params) => api.get('/report/inventory', { params }),
  getInventoryThresholdConfig: () => api.get('/inventory/threshold-config'),
  saveInventoryThresholdConfig: (data) => api.post('/inventory/threshold-config', data),
  exportInventoryReport: (params) => exportExcel('/report/inventory/export', params, '库存资金与库龄报表.xlsx'),
  getDashboardFilters: () => api.get('/report/dashboard/filters'),
  getDashboardOverview: (params) => api.get('/report/dashboard/overview', { params }),
  getProductAnalysisDetail: (params) => api.get('/report/product-analysis/detail', { params }),
  getFinanceOverview: (params) => api.get('/report/finance-overview', { params }),
  previewProductCost: (id, data) => api.post(`/report/product-settlement-orders/${id}/cost-preview`, data),
  supplementProductCost: (id, data) => api.post(`/report/product-settlement-orders/${id}/cost-supplement`, data),
  productCostHistory: id => api.get(`/report/product-settlement-orders/${id}/cost-history`),
  getProductSettlementOrders: (params) => api.get('/report/product-settlement-orders', { params }),
  exportProductSettlementOrders: (params) => exportExcel('/report/product-settlement-orders/export', params, `产品端毛利_${new Date().toISOString().slice(0, 10)}.xlsx`),
  getFinancialProfitHistory: params => api.get('/report/financial-profit-history', { params }),
  getRecoveryAllocations: params => api.get('/report/financial-profit-recoveries', { params }),
  confirmRecoveryAllocation: data => api.post('/report/financial-profit-recoveries', data),
  confirmFinancialProfit: data => api.post('/report/financial-profit-review', data),
  previewFinancialProfitClose: data => api.post('/report/financial-profit-close-preview', data),
  closeFinancialProfit: data => api.post('/report/financial-profit-close', data),
  createFinancialProfitAdjustment: data => api.post('/report/financial-profit-adjustments', data),
  getFinancialProfitOrders: (params) => api.get('/report/financial-profit-orders', { params }),
  exportFinancialProfitOrders: (params) => exportExcel('/report/financial-profit-orders/export', params, `财务利润表_${new Date().toISOString().slice(0, 10)}.xlsx`),
  getEmployeePerformanceReport: (params) => api.get('/report/employee-performance', { params }),
  getEmployeeProfitSummary: params => api.get('/report/employee-profit-summary', { params }),
  exportEmployeeProfitSummary: params => exportExcel('/report/employee-profit-summary/export', params, '员工毛利汇总.xlsx'),
  exportEmployeeProfitReview: params => exportExcel('/report/employee-profit-summary/export', {...params,review:'1'}, '毛利待核算需补资料清单.xlsx'),
  previewEmployeeProfitReview: form => api.post('/report/employee-profit-summary/review-preview', form, {timeout:180000}),
  applyEmployeeProfitReview: form => api.post('/report/employee-profit-summary/review-apply', form, {timeout:180000}),
  getCommissionConfig: params => api.get('/report/employee-profit-summary/config', { params }),
  saveCommissionConfig: data => api.put('/report/employee-profit-summary/config', data),
  exportEmployeePerformanceReport: (params) => exportExcel('/report/employee-performance/export', params, `个人毛利明细_${new Date().toISOString().slice(0, 10)}.xlsx`),
  getMonthlyTaskAchievement: (params) => api.get('/report/monthly-task-achievement', { params }),
  getMyCareCredit: (params) => api.get('/sales/care-credit/me', { params }),
  getStaffCareCredits: () => api.get('/sales/care-credit/staff'),
  getStaffCareCredit: (staffId, params) => api.get(`/sales/care-credit/staff/${encodeURIComponent(staffId)}`, { params }),
  adjustStaffCareCredit: (staffId, data) => api.post(`/sales/care-credit/staff/${encodeURIComponent(staffId)}/adjust`, data),
  setStaffCareCreditBalance: (staffId, data) => api.post(`/sales/care-credit/staff/${encodeURIComponent(staffId)}/set-balance`, data),
  taskTemplates: params => api.get('/sales/task-templates',{params}),
  saveTaskTemplate: body => api.post('/sales/task-templates',body),
  copyTasks: body => api.post('/sales/task-templates/copy',body),
  adjustTasks: body => api.post('/sales/task-templates/adjust',body),
  generateTasks: body => api.post('/sales/task-templates/generate',body),
  resolveTaskPeriod: params => api.get('/sales/task-period', { params }),
  getMonthlyIndicators: params => api.get('/sales/monthly-indicators', { params }),
  createMonthlyIndicatorDefinition: data => api.post('/sales/monthly-indicator-definitions', data),
  updateMonthlyIndicatorDefinition: (id, data) => api.put('/sales/monthly-indicator-definitions/' + id, data),
  createMonthlyIndicator: data => api.post('/sales/monthly-indicators', data),
  updateMonthlyIndicator: (id, data) => api.put('/sales/monthly-indicators/' + id, data),
  getMonthlyIndicatorAchievement: params => api.get('/report/monthly-indicator-achievement', { params }),
  exportMonthlyIndicatorAchievement: params => exportApi.get('/report/monthly-indicator-achievement', { params: { ...params, format: 'xlsx' }, responseType: 'blob' }),
  downloadMonthlyIndicatorEvidence: id => exportApi.get('/sales/monthly-indicator-evidence/' + id, { responseType: 'blob' }),
  getMonthlyTaskOptions: () => api.get('/sales/monthly-tasks/options'),
  getMonthlyTasks: (params) => api.get('/sales/monthly-tasks', { params }),
  saveMonthlyTask: (data) => api.post('/sales/monthly-tasks', data),
  updateMonthlyTask: (taskId, data) => api.put(`/sales/monthly-tasks/${taskId}`, data),
  disableMonthlyTask: (taskId) => api.post(`/sales/monthly-tasks/${taskId}/disable`),
  getProfitAdjustments: (params) => api.get('/report/profit-adjustments', { params }),
  getProfitCorrectionOptions: (orderId) => api.get('/report/profit-adjustments/correction-options', { params: { orderId } }),
  previewProfitCorrection: (data) => api.post('/report/profit-adjustments/price-preview', data),
  createProfitAdjustment: (data) => api.post('/report/profit-adjustments', data, {
    headers: { 'Content-Type': 'multipart/form-data' }
  }),
  approveProfitAdjustment: (adjustmentId, data) => api.post(`/report/profit-adjustments/${adjustmentId}/approve`, data),
  rejectProfitAdjustment: (adjustmentId, data) => api.post(`/report/profit-adjustments/${adjustmentId}/reject`, data),
  downloadProfitAdjustmentAttachment: (attachmentId) => exportApi.get(`/report/profit-adjustment-attachments/${attachmentId}/download`, {
    responseType: 'blob'
  }),

  // System
  getMenus: (params) => api.get('/system/menus', { params }),
  reorderMenus: (data) => api.post('/system/menus/reorder', data),
  getRoles: () => api.get('/system/roles'),
  getUserDistributors: () => api.get('/system/user-distributors'),
  createRole: (data) => api.post('/system/role', data),
  updateRole: (roleId, data) => api.put(`/system/role/${roleId}`, data),
  deleteRole: (roleId) => api.delete(`/system/role/${roleId}`),
  getRoleMenus: (roleId) => api.get(`/system/role-menus/${roleId}`),
  assignMenus: (roleId, data) => api.post(`/system/role-menus/${roleId}`, data),
  getUsers: (params) => api.get('/system/users', { params }),
  createUser: (data) => api.post('/system/user', data),
  updateUser: (staffId, data) => api.put(`/system/user/${staffId}`, data),
  resetUserPassword: (staffId) => api.post(`/system/user/${staffId}/reset-password`),
  getUserRegions: (userId) => api.get(`/system/user-regions/${userId}`),
  assignUserRegions: (userId, data) => api.post(`/system/assign-user-regions/${userId}`, data),
  getSystemLocations: (params) => api.get('/system/locations', { params }),
  createSystemLocation: (data) => api.post('/system/locations', data),
  updateSystemLocation: (id, data) => api.put(`/system/locations/${id}`, data),
  deleteSystemLocation: (id) => api.delete(`/system/locations/${id}`),
  setStoreManager: (storeId, data) => api.put(`/system/stores/${storeId}/manager`, data),

  // Approval center
  getApprovalFlows: (params) => api.get('/approval/flows', { params }),
  initializeApprovalFlows: () => api.post('/approval/initialize'),
  getBusinessApprovalTasks: () => api.get('/approval/business-tasks'),
  actionBusinessApproval: (type, id, data) => api.post(`/approval/business/${type}/${id}/action`, data),
  getApprovalFlow: (id) => api.get(`/approval/flows/${id}`),
  createApprovalFlow: (data) => api.post('/approval/flows', data),
  updateApprovalFlow: (id, data) => api.put(`/approval/flows/${id}`, data),
  publishApprovalFlow: (id) => api.post(`/approval/flows/${id}/publish`),
  enableApprovalFlow: (id) => api.post(`/approval/flows/${id}/enable`),
  disableApprovalFlow: (id) => api.post(`/approval/flows/${id}/disable`),
  getApprovalAssigneeOptions: () => api.get('/approval/assignee-options'),
  getApprovalTasks: (params) => api.get('/approval/tasks', { params }),
  getBatchApprovalOptions: (items) => api.post('/approval/batch-options', { items }),
  batchApprove: (items) => api.post('/approval/batch-approve', { items }, { timeout: 120000 }),
  getApprovalInstances: (params) => api.get('/approval/instances', { params }),
  getApprovalInstance: (id) => api.get(`/approval/instances/${id}`),
  submitApproval: (data) => api.post('/approval/instances', data),
  actionApproval: (id, data) => api.post(`/approval/instances/${id}/action`, data),
  resubmitApproval: (id, data) => api.post(`/approval/instances/${id}/resubmit`, data),

  // Dict - Customer Source
  getCustomerSourceList: (params) => api.get('/dict/customer-source/list', { params }),
  getAllCustomerSources: () => api.get('/dict/customer-source/all'),
  getCustomerSourceTree: () => api.get('/dict/customer-source/tree'),
  createCustomerSource: (data) => api.post('/dict/customer-source/create', data),
  updateCustomerSource: (id, data) => api.put(`/dict/customer-source/update/${id}`, data),
  deleteCustomerSource: (id) => api.delete(`/dict/customer-source/delete/${id}`),
  sortCustomerSources: (data) => api.post('/dict/customer-source/sort', data),

  // Dict - Payment Method
  getPaymentMethodList: (params) => api.get('/dict/payment-method/list', { params }),
  getAllPaymentMethods: (params) => api.get('/dict/payment-method/all', { params }),
  getPaymentMethodsByStore: (storeId) => api.get('/dict/payment-method/by-store', { params: { storeId } }),
  createPaymentMethod: (data) => api.post('/dict/payment-method/create', data),
  updatePaymentMethod: (id, data) => api.put(`/dict/payment-method/update/${id}`, data),
  deletePaymentMethod: (id) => api.delete(`/dict/payment-method/delete/${id}`),
  sortPaymentMethods: (data) => api.post('/dict/payment-method/sort', data),

  // Dict - Settlement Account
  getSettlementAccountList: (params) => api.get('/dict/settlement-account/list', { params }),
  getAllSettlementAccounts: params => api.get('/dict/settlement-account/all',{params}),
  createSettlementAccount: (data) => api.post('/dict/settlement-account/create', data),
  updateSettlementAccount: (id, data) => api.put(`/dict/settlement-account/update/${id}`, data),
  deleteSettlementAccount: (id) => api.delete(`/dict/settlement-account/delete/${id}`),
  sortSettlementAccounts: (data) => api.post('/dict/settlement-account/sort', data),

  // Dict - Supplement Item
  getSupplementItemList: (params) => api.get('/dict/supplement-item/list', { params }),
  getAllSupplementItems: () => api.get('/dict/supplement-item/all'),
  createSupplementItem: (data) => api.post('/dict/supplement-item/create', data),
  updateSupplementItem: (id, data) => api.put(`/dict/supplement-item/update/${id}`, data),
  deleteSupplementItem: (id) => api.delete(`/dict/supplement-item/delete/${id}`),
  sortSupplementItems: (data) => api.post('/dict/supplement-item/sort', data),

  // Dict - Expense Type
  getExpenseTypes: (params = {}) => api.get('/dict/expense-type/all', { params }),
  createExpenseType: (data) => api.post('/dict/expense-type/create', data),
  updateExpenseType: (id, data) => api.put(`/dict/expense-type/update/${id}`, data),
  deleteExpenseType: (id) => api.delete(`/dict/expense-type/delete/${id}`)
}
