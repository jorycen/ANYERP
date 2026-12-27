const Router = require('koa-router')
const multer = require('@koa/multer')
const { requireMenu } = require('../../utils/webMenuAccess')
const { sequelize } = require('../../models')
const { scope, list, options, create, change, history } = require('./service')
const { workbook, importFile } = require('./workbook')

const router = new Router()
const upload = multer({ storage: multer.memoryStorage(), limits: { files: 1, fileSize: 3 * 1024 * 1024 } })
router.use(requireMenu('/fixed-assets'), async (ctx, next) => {
  ctx.state.assets = await scope(ctx.state.user)
  return next()
})
const finance = (ctx, next) => {
  if (!ctx.state.assets.finance) ctx.throw(403, '仅财务及管理人员可操作')
  return next()
}
router.get('/options', async ctx => { ctx.body = await options(ctx.state.assets) })
router.get('/list', async ctx => { ctx.body = await list(ctx.state.assets, ctx.query) })
router.get('/:code/history', finance, async ctx => { ctx.body = await history(ctx.state.assets, ctx.params.code) })
router.post('/create', finance, async ctx => {
  const assetCode = await sequelize.transaction(t => create(ctx.state.assets, ctx.request.body, t))
  ctx.body = { assetCode }
})
router.post('/:code/change', async ctx => {
  const body = ctx.request.body
  ctx.body = { asset: await change(ctx.state.assets, ctx.params.code, body.action, body) }
})
router.post('/import', finance, upload.single('file'), async ctx => {
  const file = ctx.request.file
  if (!file || !/\.xlsx$/i.test(file.originalname)) ctx.throw(400, '请选择xlsx工作簿')
  ctx.body = await importFile(ctx.state.assets, file.buffer)
})
for (const mode of ['template', 'export']) {
  router.get('/' + mode, finance, async ctx => {
    const rows = mode === 'export' ? await list(ctx.state.assets, ctx.query, true) : null
    ctx.attachment('assets-' + mode + '.xlsx')
    ctx.body = await workbook(ctx.state.assets, rows)
  })
}
module.exports = router
