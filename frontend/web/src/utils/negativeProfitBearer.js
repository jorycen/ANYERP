import { h } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'

export async function confirmNegativeProfitBearer() {
  let type = 'personal'
  let reason = ''
  const options = [['personal', '销售个人承担'], ['store', '门店承担'], ['product', '产品端承担'], ['operations', '运营端承担']]
  await ElMessageBox.confirm(h('div', { style: 'display:grid;gap:10px' }, [
    h('label', [h('span', '负毛利承担方 '), h('select', { value: type, onChange: event => { type = event.target.value } },
      options.map(([value, label]) => h('option', { value }, label)))]),
    h('small', '终审归档后自动调整承担归属及考核，保留原始毛利，公司总毛利不变。'),
    h('textarea', { 'aria-label': '承担原因', placeholder: '改选承担方时请填写原因', maxlength: 500, rows: 3,
      onInput: event => { reason = event.target.value } })
  ]), '确认负毛利承担', { confirmButtonText: '确认通过', beforeClose(action, instance, done) {
    if (action === 'confirm' && type !== 'personal' && !reason.trim()) {
      ElMessage.warning('请填写承担原因')
      return
    }
    done()
  } })
  return { negativeProfitBearer: { type, reason: reason.trim() } }
}
