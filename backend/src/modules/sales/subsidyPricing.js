const { numberInput, orderTotals } = require('./orderSaveContract');

function invalid(message) {
  throw Object.assign(new Error(message), { status: 400 });
}

function cents(value) {
  const n = Math.round(numberInput(value ?? 0, '国补测算金额') * 100);
  if (n > 999999999999) invalid('国补测算金额过大');
  return n;
}

// 输入、上限和结果都是分。先加半分再整除，避免用浮点元做临界舍入。
function subsidy(gross, category) {
  return Math.min(Math.floor((gross * 15 + 50) / 100), category === '电脑' ? 150000 : 50000);
}

function quote(input) {
  const { payments, computerAmount, mobileAmount, discountAmount, educationSubsidy, depositDeductionTotal } = input;
  if (!Array.isArray(payments) || payments.length > 50) invalid('请核对收款方式');
  // 开单表单中未参加国补的品类保留空字符串。
  const computer = cents(computerAmount === '' ? 0 : computerAmount);
  const mobile = cents(mobileAmount === '' ? 0 : mobileAmount);
  const nationalSubsidy = computer || mobile
    ? (subsidy(computer, '电脑') + subsidy(mobile, '手机平板')) / 100
    : cents(input.nationalSubsidy) / 100;
  const { actualPayment } = orderTotals([{ subtotal: input.totalAmount }], {
    discount: discountAmount, nationalSubsidy, educationSubsidy, deposit: depositDeductionTotal
  });
  const rows = payments.map(row => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) invalid('请核对收款明细');
    const method = String(row?.type || '').trim();
    if (/^(定金|定金抵扣|deposit)$/i.test(method) || /政策补贴应收|国补.*-客户实收/.test(method)) {
      invalid('国补测算需传入未拆分的收款明细，定金单独传入');
    }
    const match = /^国补(POS|OMO)（(电脑|手机平板)）$/.exec(method);
    return { method, gross: cents(row.amount), category: match?.[2], omo: match?.[1] === 'OMO' };
  });
  const omoRows = rows.filter(row => row.omo && row.gross);
  const omoTotal = omoRows.reduce((sum, row) => sum + row.gross, 0);
  const discount = Math.min(cents(discountAmount), omoTotal);
  let remaining = discount;
  let collected = 0;
  const split = [];
  for (const row of rows) {
    const { method, gross, category } = row;
    if (!category) {
      collected += gross;
      split.push({ method, amount: gross / 100 });
      continue;
    }
    const policy = subsidy(gross, category);
    // 仅 OMO 分摊优惠，最后一行承接剩余优惠。POS 沿用原规则。
    let share = 0;
    if (row.omo && gross) {
      share = row === omoRows[omoRows.length - 1] ? remaining
        : Math.min(remaining, Math.round(discount * gross / omoTotal));
      remaining -= share;
    }
    const receipt = Math.max(0, gross - policy - share);
    collected += receipt;
    split.push({ method: method + '-客户实收', amount: receipt / 100 },
      { method: method + '-政策补贴应收', amount: policy / 100 });
  }
  return { nationalSubsidy, actualPayment, paymentTotal: collected / 100,
    differenceAmount: (cents(actualPayment) - collected) / 100, payments: split };
}

// 按保存时重新核算的商品总额、教育补贴和定金复算，拒绝过期预览。
function verify(input, payments) {
  const result = quote(input);
  if (result.differenceAmount !== 0 || result.nationalSubsidy !== Number(input.nationalSubsidy)
    || payments.length !== result.payments.length || result.payments.some((row, index) =>
      row.method !== payments[index].method || row.amount !== Number(payments[index].amount))) {
    invalid('国补或收款金额不一致，请重新核对后提交');
  }
  return result;
}

module.exports = { quote, verify };
