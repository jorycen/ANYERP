const test = require('node:test');
const assert = require('node:assert/strict');
const { splitExpenses, commissionByStore, rollup } = require('../src/modules/report/storeOperatingExpenses');

test('场地分摊、样机租赁、押金和两类采购各自归类', () => {
  const categories = splitExpenses([
    { expenseType: '房租（租金）', bookCost: 300, amortizationMonth: '2026-11' },
    { expenseType: '物业服务费', amount: 50 },
    { expenseType: '电费', amount: 40 },
    { expenseType: '租赁费-样机费用', amount: 90 },
    { expenseType: '押金', amount: 120 },
    { expenseType: '采购费（可售商品）', amount: 15 },
    { expenseType: '其他', expenseSourceType: 'purchase', amount: 200 }
  ]);
  assert.deepEqual(categories, { facility: 390, daily: 90, deposit: 120, purchase: 215, facilityPending: 50 });
});

test('工资和已核提成只计一次，历史店长提成归原店，未知不置为已核实', () => {
  const byStore = commissionByStore([
    { sideName: '销售端', storeId: 'A', salesCommission: 100, commissionStoreIds: ['B'], storeCommission: 60 },
    { sideName: '销售端', storeId: 'B', salesCommission: null, storeCommission: 0 },
    { sideName: '产品端', storeId: 'A', salesCommission: 900, storeCommission: 0 }
  ], ['A', 'B']);
  assert.deepEqual(byStore.get('A'), { knownCommission: 100, commissionPending: false });
  assert.deepEqual(byStore.get('B'), { knownCommission: 60, commissionPending: true });
  assert.equal(rollup([{ facility: 390, daily: 90, salary: 12000, knownCommission: 160 }]).operatingExpense, 12640);
  assert.equal(rollup([{ facility: 390, partialMonth: true, monthlyBasePayrollBudget: 12000 }]).operatingExpense, null);
});
