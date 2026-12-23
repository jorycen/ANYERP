const { Op } = require('sequelize');

const dailyDetailScope = [
  { business_type: { [Op.ne]: 'national_subsidy_receivable' } },
  {
    business_type: { [Op.is]: null },
    payment_method: { [Op.notLike]: '国补%-政策补贴应收' }
  }
];

function isDailyDetailSettled(detail) {
  return Boolean(detail.settled_at) || Number(detail.settled || 0) !== 0;
}

module.exports = { dailyDetailScope, isDailyDetailSettled };
