const { Op, Visit, Link, Credit, Contact, config, Qr } = require('./models');
const { Member, Binding, Account } = require('../customerOps/models');
const { Staff } = require('../../models');
const { fail } = require('../customerOps/security');
const math = require('../customerOps/math');
const V = require('../customerOps/service');
const active = { status: 1, is_deleted: 0 };
const employee = (phone) =>
  phone ? Staff.findOne({ where: { phone, ...active }, attributes: ['staff_id', 'name', 'store_id'] }) : null;
async function staffFor(member) {
  const registration = await Qr.findOne({ where: { member: member.id } });
  if (registration)
    return Staff.findOne({
      where: { staff_id: registration.staff, ...active },
      attributes: ['staff_id', 'name', 'store_id'],
    });
  return employee(member.phone_verified_at && member.phone);
}
async function contact(phone, t) {
  let row = await Contact.findOne({ where: { phone }, ...V.lock(t) });
  const members = await Member.findAll({
    where: { phone },
    limit: 2,
    transaction: t,
    order: [['phone_verified_at', 'DESC']],
  });
  if (row) {
    if (members[0]?.phone_verified_at && row.member !== members[0].id)
      await row.update({ member: members[0].id }, { transaction: t });
    return row;
  }
  const m = members[0] || (await Member.create({ phone }, { transaction: t }));
  return Contact.create({ phone, member: m.id }, { transaction: t });
}
async function click(key, channel, goods = '') {
  const link = await Link.findOne({ where: { id: key, channel, goods } });
  if (!link) return null;
  const owner = await Member.findByPk(link.owner);
  if (owner?.status !== 'active') return null;
  const staff = await staffFor(owner);
  const { days } = await config();
  const at = Date.now();
  return Visit.create({
    at,
    link: key,
    owner: owner.id,
    staff: staff?.staff_id,
    expires: new Date(at + days * 86400000),
  });
}
async function accept(member, key, t) {
  if (!member.phone_verified_at) fail(409, '请先验证本人手机号');
  const visit = await Visit.findByPk(key, V.lock(t));
  if (!visit || visit.expires <= new Date() || (visit.phone && visit.phone !== member.phone))
    fail(409, '邀请已失效');
  const owner = await Member.findByPk(visit.owner, { transaction: t });
  if (!owner || owner.status !== 'active' || owner.id === member.id || owner.phone === member.phone)
    fail(409, '无法接受自己的邀请或无效邀请');
  if (!visit.accepted) await visit.update({ phone: member.phone, accepted: new Date() }, { transaction: t });
  return { accepted: true };
}
function reward(base, rate, cap, used) {
  const amount = (BigInt(base) * BigInt(rate)) / 100n;
  const left = BigInt(cap) - BigInt(used);
  return !cap || amount < left ? amount : left > 0n ? left : 0n;
}
const monthOf = (date) => new Date(+date + 28800000).toISOString().slice(0, 7);
async function last(phone, when, t) {
  return Visit.findOne({
    where: { phone, accepted: { [Op.lte]: when }, expires: { [Op.gt]: when } },
    order: [
      ['at', 'DESC'],
      ['created', 'DESC'],
    ],
    transaction: t,
  });
}
async function settle(order, claim, returned, t) {
  if (!claim || !order.customer_phone || order.is_deleted) return;
  const phone = order.customer_phone,
    sale = order.order_id;
  const when = new Date(order.archive_time || Date.now());
  const visit = await last(phone, when, t);
  if (!visit) return;
  const owner = await Member.findByPk(visit.owner, V.lock(t));
  if (!owner || owner.status !== 'active' || owner.phone === phone) return;
  await contact(phone, t);
  if (await Credit.findOne({ where: { sale }, ...V.lock(t) })) return;
  const staff = visit.staff || (await staffFor(owner))?.staff_id;
  const month = monthOf(when);
  const binding = await Binding.findOne({ where: { order_id: sale }, transaction: t });
  if (binding?.member_id === owner.id) return;
  const snapshot = binding?.snapshot || claim.snapshot;
  const base = math.points(math.remaining(snapshot, returned), snapshot);
  const { rate, cap } = await config(t);
  let points = 0n;
  if (!staff) {
    if (!base || (await Credit.findOne({ where: { activePhone: phone }, ...V.lock(t) }))) return;
    // Current reads after locking the owner prevent two sales from spending the same monthly quota.
    const used = cap
      ? (
          await Credit.findAll({ attributes: ['points'], where: { owner: owner.id, month }, ...V.lock(t) })
        ).reduce((sum, r) => sum + BigInt(r.points), 0n)
      : 0n;
    points = reward(base, rate, cap, used || 0);
    if (!points) return;
    const account = await V.account(owner.id, claim.distributor_id, t);
    await V.post(
      account,
      points,
      {
        type: 'referral',
        business_key: 'recommend:' + sale,
        order_id: sale,
        store_id: order.store_id,
        actor: 'system',
        reason: '好友成交奖励',
      },
      t,
    );
  }
  await Credit.create(
    {
      sale,
      phone,
      activePhone: staff ? null : phone,
      owner: owner.id,
      staff,
      visit: visit.id,
      month,
      rate,
      points: String(points),
      snapshot,
      closed: false,
    },
    { transaction: t },
  );
}
async function reverse(order, request, returned, t) {
  if (process.env.CUSTOMER_OPS_ENABLED !== 'true') return;
  const row = await Credit.findOne({ where: { sale: order.order_id }, ...V.lock(t) });
  if (!row || row.closed) return;
  const full = !request || row.snapshot.lines.every((l) => (returned[l.item_id] || 0) >= l.quantity);
  const base = full ? 0n : math.points(math.remaining(row.snapshot, returned), row.snapshot);
  const old = BigInt(row.points),
    target = reward(base, row.rate, 0, 0);
  if (target < old) {
    const ledger = await require('../customerOps/models').Ledger.findOne({
      where: { business_key: 'recommend:' + row.sale },
      transaction: t,
    });
    const balance = await Account.findByPk(ledger.account_id, V.lock(t));
    await V.post(
      balance,
      target - old,
      {
        type: 'return',
        business_key: 'recommend-return:' + (request?.return_id || 'void:' + row.sale),
        order_id: row.sale,
        store_id: order.store_id,
        return_id: request?.return_id,
        actor: 'system',
        reason: '推荐奖励冲回',
      },
      t,
    );
  }
  await row.update(
    { points: String(target < old ? target : old), closed: full, activePhone: full ? null : row.activePhone },
    { transaction: t },
  );
}
module.exports = { staffFor, contact, click, accept, reward, monthOf, last, settle, reverse };
