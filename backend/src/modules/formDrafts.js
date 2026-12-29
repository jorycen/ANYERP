// Private work in progress. Never consumed by approval, posting or submission services.
const Router = require('koa-router');
const { createHash, randomUUID } = require('crypto');
const { DataTypes } = require('sequelize');
const { sequelize } = require('../models');
const { recordBusinessAction } = require('../utils/businessActionLog');

const FormDraft = sequelize.define('FormDraft', {
  key_hash: { type: DataTypes.STRING(64), primaryKey: true },
  revision: { type: DataTypes.STRING(36), allowNull: false },
  content: { type: DataTypes.TEXT('medium'), allowNull: false }
}, { tableName: 'web_form_drafts', timestamps: false });

function draftKey(user, kind, id) {
  const scope = [user.staffId, user.distributorId, user.storeId,
    ...[user.roles, user.accessibleDistributorIds, user.accessibleStoreIds].map(ids => [...(ids || [])].sort())];
  return createHash('sha256').update(JSON.stringify([scope, kind, id])).digest('hex');
}

const router = new Router();
const path = '/:kind/:id';
router.use(async (ctx, next) => {
  if (!ctx.state.user?.staffId) ctx.throw(401);
  await next();
});
async function identify(ctx, next) {
  const { kind, id } = ctx.params;
  if (!['purchase', 'sales', 'expense', 'settlement'].includes(kind) || id.length > 100) ctx.throw(400);
  ctx.state.formKey = draftKey(ctx.state.user, kind, id);
  await next();
}
router.get(path, identify, async ctx => {
  const row = await FormDraft.findByPk(ctx.state.formKey);
  ctx.set('Cache-Control', 'no-store');
  ctx.body = { revision: row?.revision || '', content: row?.content || '' };
});
router.put(path, identify, async ctx => {
  const { revision, content } = ctx.request.body;
  const key_hash = ctx.state.formKey;
  const conflict = '暂存内容已在其他窗口变更，请重新打开核对';
  if (typeof revision !== 'string' || typeof content !== 'string' || Buffer.byteLength(content) > 1000000) ctx.throw(400, '暂存格式错误或内容过大');
  const values = { content, revision: randomUUID() };
  await sequelize.transaction(async transaction => {
    if (!content) {
      if (!revision || !await FormDraft.destroy({ where: { key_hash, revision }, transaction })) ctx.throw(409, conflict);
    } else if (revision) {
      const [changed] = await FormDraft.update(values, { where: { key_hash, revision }, transaction });
      if (!changed) ctx.throw(409, conflict);
    } else {
      try { await FormDraft.create({ key_hash, ...values }, { transaction }); }
      catch (err) {
        if (err.name === 'SequelizeUniqueConstraintError') ctx.throw(409, conflict);
        throw err;
      }
    }
    await recordBusinessAction({
      businessType: 'form_draft', businessId: key_hash.slice(0, 32),
      action: content ? 'save' : 'clear', user: ctx.state.user, detail: { kind: ctx.params.kind }, transaction
    });
  });
  ctx.body = { revision: content ? values.revision : '' };
});
module.exports = { FormDraft, router, draftKey };
