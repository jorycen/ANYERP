import test from 'node:test'
import assert from 'node:assert/strict'
import { employeeSelection } from '../src/utils/expenseRecipient.mjs'

const applicant = { staffId: 3, name: '员工甲' }
const employees = ['5', '3'].map(staffId => ({ staffId, name: '员工甲', label: '员工甲（' + staffId + '）' }))
test('本人按编号默认选中，只出现一次，同名员工仍可选', () => {
  const picker = employeeSelection({}, applicant, employees)
  assert.equal(picker.value, '3')
  assert.deepEqual(picker.options.map(row => row.label), ['员工甲（3）', '员工甲（5）'])
  assert.equal(employeeSelection({ recipient: { staffId: 5 } }, applicant, employees).value, '5')
  assert.equal(employeeSelection({ recipient: { mode: 'EMPLOYEE' } }, applicant, employees).value, '3')
})
test('尚未选门店时显示本人，编辑时保留原申请人和指定收款人', () => {
  assert.equal(employeeSelection({}, applicant, []).options[0].label, '员工甲（3）')
  const form = { expenseId: 'E', applicantStaffId: 5, applicantName: '员工甲' }
  assert.equal(employeeSelection(form, applicant, employees).value, '5')
  assert.equal(employeeSelection({ ...form, recipient: { staffId: '3' } }, applicant, employees).value, '3')
})
