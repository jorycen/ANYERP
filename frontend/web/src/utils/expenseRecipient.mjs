// A missing recipient ID means the original applicant, even when another user edits a draft.
export function employeeSelection(form, applicant, employees) {
  const id = String(form.expenseId ? form.applicantStaffId || '' : applicant.staffId || '')
  const name = form.applicantName || (form.expenseId ? '' : applicant.name)
  const defaultKey = id || 'applicant'
  const own = employees.find(row => String(row.staffId) === id)
  const options = employees.filter(row => String(row.staffId) !== id)
  if (own || name) {
    options.unshift(own || { staffId: defaultKey, name, label: id ? name + '（' + id + '）' : name })
  }
  return { options, value: String(form.recipient?.staffId || defaultKey), defaultKey }
}
