import { ElMessage, ElMessageBox } from 'element-plus'
import api from '../api'

// Each editor owns one new-document slot and one slot per existing document.
export function formDraft(kind) {
  let active = null
  async function read(id) {
    // Order-only accounts may use the original sales endpoints without personal storage.
    const res = await api.readFormDraft(kind, id || 'new').catch(err => {
      if (kind === 'sales' && err.response?.status === 403) return { code: 0, data: { revision: '', content: '' } }
      throw err
    })
    if (res.code !== 0 || !res.data) throw new Error(res.message || '读取暂存失败')
    return res.data
  }
  async function clear(id) {
    if (!active?.revision || active.id !== (id || 'new')) return
    try {
      const res = await api.writeFormDraft(kind, active.id, { revision: active.revision, content: '' })
      if (res.code !== 0) throw new Error()
      active = null
    } catch {
      ElMessage.warning('暂存未清除，再次打开时请核对，避免重复提交')
    }
  }
  async function restore(id, apply) {
    active = null
    try {
      const { revision, content } = await read(id)
      active = { id: id || 'new', revision }
      if (content) {
        try {
          await ElMessageBox.confirm('有未完成的个人草稿，继续编辑吗？', '恢复草稿', {
            confirmButtonText: '继续编辑', cancelButtonText: '使用原表单', distinguishCancelAndClose: true
          })
        } catch (action) { return action === 'cancel' }
        await apply(JSON.parse(content))
      }
      return true
    } catch (err) {
      ElMessage.error(err.response?.data?.message || err.message || '读取暂存失败')
      return false
    }
  }
  async function pending(id) {
    try {
      if (!(await read(id)).content) return false
      ElMessage.warning('有尚未合并的个人草稿，请先编辑核对')
    } catch { ElMessage.error('无法核对暂存，请稍后重试') }
    return true
  }
  async function save(id, snapshot, incomplete, persist) {
    const key = id || 'new'
    const content = JSON.stringify(snapshot)
    if (!incomplete) {
      try {
        const res = await persist()
        if (res.code === 0) await clear(id)
        if (![400, 422].includes(res.code)) return res
      } catch (err) {
        if (![400, 422].includes(err.response?.status) ||
          /无权|权限|状态|已删除|已提交|版本|刷新|不存在该单/.test(err.response?.data?.message || '')) throw err
      }
    }
    const revision = active?.id === key ? active.revision : ''
    const res = await api.writeFormDraft(kind, key, { revision, content })
    if (res.code !== 0 || !res.data?.revision) throw new Error(res.message || '暂存失败')
    active = { id: key, revision: res.data.revision }
    ElMessage.success(id ? '已个人暂存，重新编辑可继续填写，原单未变' : '已个人暂存，再次新建可继续填写')
    return { privateDraft: true }
  }
  return { restore, pending, save, clear }
}

export async function refreshDraftProducts(items, request) {
  const ids = [...new Set(items.map(item => item.productId).filter(Boolean))]
  const products = new Map()
  for (let i = 0; i < ids.length; i += 50) {
    const res = await request({ draftProductIds: ids.slice(i, i + 50).join(','), page: 1, pageSize: 50 })
    if (res.code !== 0) throw new Error(res.message)
    for (const row of res.data.list) products.set(String(row.product_id), row)
  }
  return products
}
