const { createHash } = require('node:crypto');
const { Op } = require('sequelize');
const { ProductImportTask, ResourceCategory, sequelize } = require('../../models');
const { generateUUID } = require('../../utils');
const { getUserRoles } = require('../../middleware/permission');
const rights = require('./resourceRights');

const TYPE = 'education_policy';
const QUEUED = 'edu_queued';
const PROCESSING = 'edu_processing';
const ACTIVE = [QUEUED, PROCESSING];
const scheduled = new Set();

function owner(ctx) {
  const user = ctx.state.user;
  if (!user?.staffId || !getUserRoles(user).some(role => ['boss', 'admin', 'finance', 'manager'].includes(role))) {
    ctx.throw(403, '无权操作教育优惠导入');
  }
  return String(user.staffId);
}

function taskWhere(id) {
  return { task_id: id, import_type: TYPE };
}

function stateOf(task) {
  return { actorName: '', errors: [], groups: {}, initialized: false, cleared: 0, ...JSON.parse(task.error_json || '{}') };
}

function taskData(task, detail = false) {
  const state = stateOf(task);
  const rows = [...state.errors, ...Object.values(state.groups).flat()];
  return {
    taskId: task.task_id, taskNo: task.task_no, fileName: task.source_file_name,
    status: task.status === QUEUED ? 'queued' : task.status === PROCESSING ? 'processing' : task.status,
    totalRows: task.total_rows, processedRows: task.processed_rows,
    failedRows: task.failed_rows, savedRows: task.success_rows, clearedExpiredRights: state.cleared,
    updatedInStock: rows.reduce((sum, row) => sum + (row.updatedInStock || 0), 0),
    updatedSold: rows.reduce((sum, row) => sum + (row.updatedSold || 0), 0),
    createTime: task.create_time, finishTime: task.finish_time, errorMessage: task.error_message,
    canResume: ['failed', 'partial_failed'].includes(task.status)
      && (state.interrupted || task.processed_rows < task.total_rows || Object.values(state.groups).some(group => group.some(row => row.policyStatus === 'failed'))),
    ...(detail ? { rows: rows.sort((a, b) => a.sheet.localeCompare(b.sheet) || a.row - b.row) } : {})
  };
}

function receiptKey(bytes, staffId, submittedAt) {
  const date = new Date(submittedAt.getTime() + 28800000).toISOString().slice(0, 10);
  return 'EDU-' + createHash('sha256').update(staffId + '|' + date + '|').update(bytes).digest('hex').slice(0, 48);
}

async function create(ctx) {
  const staffId = owner(ctx);
  const file = ctx.file;
  if (!file?.buffer || !/\.(xlsx|xls)$/i.test(file.originalname || '')) ctx.throw(400, '请上传 .xlsx 或 .xls 教育优惠表');
  const submittedAt = new Date();
  const taskNo = receiptKey(file.buffer, staffId, submittedAt);
  const [task] = await ProductImportTask.findOrCreate({
    where: { task_no: taskNo, import_type: TYPE, create_user: staffId },
    defaults: {
      task_id: generateUUID(), source_file_name: String(file.originalname).slice(0, 255), file_data: file.buffer,
      create_time: submittedAt, status: QUEUED,
      error_json: JSON.stringify({ actorName: ctx.state.user.name || staffId, submittedAt: submittedAt.toISOString() })
    }
  });
  if (ACTIVE.includes(task.status)) schedule(task.task_id);
  ctx.status = 202;
  ctx.body = { code: 0, data: taskData(task, true) };
}

async function list(ctx) {
  const tasks = await ProductImportTask.findAll({
    where: { import_type: TYPE, create_user: owner(ctx) }, attributes: { exclude: ['file_data'] },
    order: [['create_time', 'DESC'], ['task_id', 'DESC']], limit: 20
  });
  ctx.body = { code: 0, data: tasks.map(task => taskData(task)) };
}

async function get(ctx) {
  const task = await ProductImportTask.findOne({
    where: { ...taskWhere(ctx.params.taskId), create_user: owner(ctx) }, attributes: { exclude: ['file_data'] }
  });
  if (!task) ctx.throw(404, '教育优惠导入任务不存在');
  if (ACTIVE.includes(task.status)) schedule(task.task_id);
  ctx.body = { code: 0, data: taskData(task, true) };
}

async function resume(ctx) {
  const staffId = owner(ctx);
  const task = await sequelize.transaction(async transaction => {
    const row = await ProductImportTask.findOne({
      where: { ...taskWhere(ctx.params.taskId), create_user: staffId }, transaction, lock: transaction.LOCK.UPDATE,
      attributes: { exclude: ['file_data'] }
    });
    if (!row) ctx.throw(404, '教育优惠导入任务不存在');
    if (!taskData(row).canResume) ctx.throw(409, '该任务没有可续跑的处理项');
    const state = stateOf(row);
    delete state.interrupted;
    for (const [key, results] of Object.entries(state.groups)) {
      if (results.some(result => result.policyStatus === 'failed')) delete state.groups[key];
    }
    await row.update({ ...progress(state), status: QUEUED, finish_time: null, error_message: null }, { transaction });
    return row;
  });
  schedule(task.task_id);
  ctx.body = { code: 0, data: taskData(task, true) };
}

function progress(state) {
  const rows = [...state.errors, ...Object.values(state.groups).flat()];
  return { error_json: JSON.stringify(state), processed_rows: rows.length,
    success_rows: rows.filter(row => row.policyStatus === 'saved').length,
    failed_rows: rows.filter(row => row.policyStatus === 'failed').length };
}

async function withTask(id, work) {
  return sequelize.transaction(async transaction => {
    const task = await ProductImportTask.findOne({
      where: taskWhere(id), attributes: { exclude: ['file_data'] }, transaction, lock: transaction.LOCK.UPDATE
    });
    if (!task || !ACTIVE.includes(task.status)) return;
    return work(task, stateOf(task), transaction);
  });
}

async function processTask(id) {
  const source = await ProductImportTask.findOne({ where: taskWhere(id), attributes: ['file_data', 'status'] });
  if (!source || !ACTIVE.includes(source.status)) return;
  const started = await withTask(id, async (task, _, transaction) => {
    if (task.status === QUEUED) {
      await task.update({ status: PROCESSING, start_time: task.start_time || new Date() }, { transaction });
    }
    return true;
  });
  if (!started) return;
  let prepared;
  try {
    prepared = rights.readEducationImport(source.file_data);
  } catch (error) {
    await withTask(id, (task, _, transaction) => task.update({
      status: 'failed', finish_time: new Date(), error_message: String(error.message).slice(0, 1000)
    }, { transaction }));
    return;
  }

  const totalRows = prepared.errors.length + [...prepared.groups.values()].reduce((sum, rows) => sum + rows.length, 0);
  await withTask(id, (task, _, transaction) => task.update({ total_rows: totalRows }, { transaction }));
  const plan = await withTask(id, async (task, state, transaction) => {
    if (!state.initialized) {
      const category = await ResourceCategory.findOne({ where: { category_code: 'EDU_SUBSIDY', status: 1 }, transaction });
      if (!category) {
        await task.update({ status: 'failed', finish_time: new Date(),
          error_message: '教育补贴资源类别未启用，请启用后续跑' }, { transaction });
        return null;
      }
      state.errors = prepared.errors.map(row => rights.educationRow(row, 'failed', 'not_run', row.message));
      state.plan = await rights.resolveEducationImportGroups([...prepared.groups.keys()], transaction);
      state.cleared = await rights.cleanupExpiredEducationPolicies({
        now: new Date(), user: { staffId: task.create_user, name: state.actorName }, transaction
      });
      state.initialized = true;
      await task.update(progress(state), { transaction });
    }
    return state.plan;
  });
  if (!plan) return;

  for (const { key, codes, productId } of plan) {
    const rows = codes.flatMap(code => prepared.groups.get(code)).sort((a, b) => a.sourceIndex - b.sourceIndex);
    try {
      await withTask(id, async (task, state, transaction) => {
        if (Object.hasOwn(state.groups, key)) return;
        const category = await ResourceCategory.findOne({ where: { category_code: 'EDU_SUBSIDY', status: 1 }, transaction });
        if (!category) throw new Error('教育补贴资源类别未启用');
        state.groups[key] = await rights.applyEducationPolicyRows(rows,
          { staffId: task.create_user, name: state.actorName }, new Date(state.submittedAt || task.create_time), new Date(), transaction, productId);
        await task.update(progress(state), { transaction });
      });
    } catch (error) {
      await withTask(id, async (task, state, transaction) => {
        if (Object.hasOwn(state.groups, key)) return;
        const snFailed = error.educationStage === 'sn';
        const reason = error.original?.code || error.message || '后台处理异常';
        const message = (snFailed ? '库存权益更新失败，政策与权益均已回滚：' : '政策处理失败：') + String(reason).slice(0, 400);
        state.groups[key] = rows.map(row => rights.educationRow(row, 'failed', snFailed ? 'failed' : 'not_run', message));
        await task.update(progress(state), { transaction });
      });
    }
  }
  await withTask(id, async (task, state, transaction) => {
    const totals = progress(state);
    if (totals.processed_rows !== Number(task.total_rows)) return;
    const status = totals.failed_rows === 0 ? 'completed' : totals.failed_rows === totals.processed_rows ? 'failed' : 'partial_failed';
    await task.update({ status, error_message: null, finish_time: new Date() }, { transaction });
  });
}

function schedule(id) {
  if (scheduled.has(id)) return;
  scheduled.add(id);
  setImmediate(() => processTask(id).catch(async error => {
    console.error('[EducationImport] task failed:', id, error.message);
    await withTask(id, (task, state, transaction) => task.update({
      ...progress({ ...state, interrupted: true }), status: 'failed',
      error_message: '后台处理暂时中断，可继续处理未完成记录', finish_time: new Date()
    }, { transaction }));
  }).catch(error => console.error('[EducationImport] result persistence failed:', id, error.message))
    .finally(() => scheduled.delete(id)));
}

async function recover() {
  const tasks = await ProductImportTask.findAll({
    where: { import_type: TYPE, status: { [Op.in]: ACTIVE } }, attributes: ['task_id'], order: [['create_time', 'ASC']]
  });
  tasks.forEach(task => schedule(task.task_id));
}

module.exports = { create, list, get, resume, recover, processTask, receiptKey, TYPE };
