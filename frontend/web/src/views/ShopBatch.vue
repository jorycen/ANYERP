<template>
  <div class="actions">
    <el-button type="primary" plain @click="open('create')">批量导入</el-button>
    <el-button @click="open('images')">批量上传图片</el-button>
    <el-button @click="workbook(cfg)">下载模板</el-button
    ><el-button @click="exportAll">导出全部商品</el-button>
    <el-button :disabled="!selection.length" @click="publish(true)">批量上架</el-button
    ><el-button :disabled="!selection.length" @click="publish(false)">批量下架</el-button>
    <el-button link type="primary" @click="history(1)">导入记录</el-button>
  </div>
  <el-dialog
    append-to-body
    v-model="visible"
    width="min(1150px,96vw)"
    title="批量维护商品"
    destroy-on-close
    :before-close="close"
    @closed="clear"
    :close-on-click-modal="false"
  >
    <fieldset :disabled="busy">
      <el-radio-group v-model="mode" :disabled="busy" @change="clear">
        <el-radio-button v-for="(label, k) in modes" :key="k" :value="k" :label="k">{{
          label
        }}</el-radio-button></el-radio-group
      >
      <p>{{ tips[mode] }}</p>
      <div class="actions" :key="mode">
        <label v-if="mode !== 'images'"
          >Excel <input type="file" accept=".xlsx" @change="pick($event, false)"
        /></label>
        <label v-if="withImages"
          >图片 ZIP <input type="file" accept=".zip" @change="pick($event, true)"
        /></label>
        <el-button type="primary" :loading="busy" @click="preview">校验并预览</el-button>
      </div>
      <p v-if="withImages">
        以主商品编码建立文件夹，放入主图01.jpg、详情01.jpg、PN.jpg 等，再打包为 ZIP。主图最多 9 张，详情最多
        20 张，按序连续编号。支持 JPG、PNG 和 WebP。
      </p>
    </fieldset>
    <el-alert v-if="error" type="error" :title="error" :closable="false" />
    <template v-if="summary">
      <div class="summary">
        {{ summary.goods }} 个主商品　{{ summary.variants }} 行配置　{{ summary.images }} 张图片　{{
          summary.missing
        }}
        个缺主图　{{ summary.invalid }} 个校验失败
      </div>
      <el-table :data="rows" max-height="385" row-key="key">
        <el-table-column type="expand"
          ><template #default="{ row }">
            <div class="details">
              主商品表行号 {{ row.masterRows.join('、') || '—' }}　配置表行号
              {{ row.variantRows.join('、') || '—' }}
              <div v-for="s in row.plan?.item.skus" :key="s.product">
                {{ s.label }}　{{ s.pn }}　{{ row.configs.find((c) => c.product === s.product)?.name }}　售价
                {{ compare(row, s, 'price') }}　库存 {{ compare(row, s, 'stock') }}　预占
                {{ s.held || 0 }}　{{ s.note }}
              </div>
              <div class="actions">
                <div v-for="path in row.paths" :key="path">
                  <el-image
                    fit="contain"
                    :src="thumb(path)"
                    :preview-src-list="[thumb(path)]"
                    preview-teleported
                  /><br />{{ path }}
                </div>
              </div>
            </div>
          </template></el-table-column
        >
        <el-table-column label="编码 / 名称" min-width="170"
          ><template #default="{ row }"
            >{{ row.plan?.item.code || row.key }}<br />{{ row.title }}</template
          ></el-table-column
        >
        <el-table-column label="分类"
          ><template #default="{ row }">{{
            [row.plan?.item.category, row.plan?.item.child].filter(Boolean).join(' / ')
          }}</template></el-table-column
        >
        <el-table-column label="配置 / ERP 匹配" min-width="200"
          ><template #default="{ row }"
            ><div v-for="c in row.configs" :key="c.product">
              {{ c.pn }} · {{ c.code }} {{ c.name }} {{ c.model }}
            </div></template
          ></el-table-column
        >
        <el-table-column label="图片"
          ><template #default="{ row }"
            ><el-image v-if="row.paths.length" :src="thumb(row.paths[0])" fit="contain" />
            {{ row.paths.length }} 张</template
          ></el-table-column
        >
        <el-table-column label="结果" min-width="170"
          ><template #default="{ row }"
            ><el-text
              :type="
                row.error || row.failure
                  ? 'danger'
                  : row.done
                    ? 'success'
                    : row.missing
                      ? 'warning'
                      : 'primary'
              "
              >{{
                row.error ||
                row.failure ||
                (row.done ? '成功' : row.missing ? '缺主图，暂不能上架' : '待确认')
              }}</el-text
            ></template
          ></el-table-column
        >
      </el-table>
    </template>
    <template #footer
      ><span>{{ progress }}</span>
      <el-button v-if="errors.length" @click="report">下载错误明细</el-button>
      <el-button :disabled="busy" @click="visible = false">关闭</el-button>
      <el-button type="primary" :disabled="!ready.length" :loading="busy" @click="commit"
        >确认导入 {{ ready.length }} 个有效商品</el-button
      ></template
    >
  </el-dialog>
  <el-dialog append-to-body title="批量操作记录" v-model="logs" width="min(1000px,96vw)">
    <el-table :data="records"
      ><el-table-column prop="created" label="时间" width="170" /><el-table-column
        prop="batch"
        label="批次"
        show-overflow-tooltip
      /><el-table-column prop="actor" label="操作人 ID" /><el-table-column label="操作"
        ><template #default="{ row }">{{
          modes[row.mode] || (row.mode === 'online' ? '上架' : '下架')
        }}</template></el-table-column
      ><el-table-column prop="code" label="主商品编码" /><el-table-column width="90"
        ><template #default="{ row }"
          ><el-button link type="primary" @click="detail(row.id)">查看变更</el-button></template
        ></el-table-column
      ></el-table
    >
    <el-pagination
      v-model:current-page="page"
      layout="prev,pager,next,total"
      :total="total"
      :page-size="20"
      @current-change="history"
    />
  </el-dialog>
  <el-dialog append-to-body v-model="showDetail" title="商品变更记录"
    ><div class="compare">
      <div v-for="(title, k) in { before: '变更前', after: '变更后' }" :key="k">
        <b>{{ title }}</b>
        <div class="details" v-if="change[k]">
          <h4>{{ change[k].title }} · {{ change[k].code }}</h4>
          {{ change[k].category }} {{ change[k].child }} · {{ change[k].online ? '已上架' : '已下架' }}
          <p>{{ change[k].intro }} {{ change[k].description }}</p>
          <div v-for="s in change[k].skus" :key="s.id">
            <b>{{ s.pn || '原配置' }} · {{ s.label }}</b
            ><br />售价 {{ s.price }}　划线价 {{ s.original }}　库存 {{ s.stock }}　预占 {{ s.held }}
          </div>
          <details>
            <summary>完整数据与图片标识</summary>
            <pre>{{ JSON.stringify(change[k], null, 2) }}</pre>
          </details>
        </div>
        <p v-else>尚未创建</p>
      </div>
    </div></el-dialog
  >
</template>
<script setup>
import { ref, computed, onBeforeUnmount } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import api, { customerOpsRequest as request } from '../api';
import { parseBook, unpack, compress, workbook, download } from './shopWorkbook';
const props = defineProps({ cfg: Object, selection: Array }),
  emit = defineEmits(['done']);
const modes = {
  create: '新增商品',
  append: '追加配置',
  info: '更新资料',
  price: '更新价格',
  stock: '更新库存',
  images: '更新图片',
};
const tips = {
  create: '每个主商品可填写多行配置。新增商品默认下架，支持无图建档。',
  append: '填写已有主商品编码和新增配置 PN。已上架商品追加后立即可见。',
  info: '按主商品编码更新资料，按 PN 更新配置名称和说明。空白不覆盖。',
  price: '按 PN 更新售价和划线价，空白不覆盖。',
  stock: '按 PN 设置商城总库存，不能低于预占量。',
  images: '无需 Excel。仅替换同位置图片，其余图片保留。',
};
const mode = ref('create'),
  withImages = computed(() => ['create', 'images', 'append'].includes(mode.value));
const visible = ref(false),
  busy = ref(false),
  progress = ref(''),
  error = ref(''),
  rows = ref([]),
  summary = ref(null);
const ready = computed(() => rows.value.filter((r) => r.plan && !r.done)),
  errors = computed(() => rows.value.filter((r) => r.error || r.failure));
const get = (p, data) => request('get', '/shop/' + p, data),
  post = (p, data) => request('post', '/shop/' + p, data);
let excel, zip, files;
const urls = new Map(),
  uploaded = new Map();
function compare(row, s, key) {
  const old = row.prior?.find((v) => v.product === s.product);
  const value = s[key] === '' ? '—' : s[key];
  return old && Number(old[key]) !== Number(s[key]) ? old[key] + ' → ' + value : value;
}
function thumb(p) {
  if (!urls.has(p)) urls.set(p, URL.createObjectURL(files.get(p)));
  return urls.get(p);
}
function reset() {
  urls.forEach((url) => URL.revokeObjectURL(url));
  urls.clear();
  uploaded.clear();
  files = null;
  summary.value = null;
  rows.value = [];
  progress.value = error.value = '';
}
function clear() {
  reset();
  excel = zip = null;
}
onBeforeUnmount(clear);
function open(m) {
  clear();
  mode.value = m;
  visible.value = true;
}
function close(done) {
  if (!busy.value) done();
}
function pick(e, isZip) {
  reset();
  if (isZip) zip = e.target.files[0];
  else excel = e.target.files[0];
}
async function preview() {
  reset();
  busy.value = true;
  try {
    if (mode.value === 'images' ? !zip : !excel) throw Error('请先选择文件');
    const data = await parseBook(excel);
    files = await unpack(zip);
    const res = await post('import/preview', { ...data, paths: [...files.keys()], mode: mode.value });
    rows.value = res.rows;
    summary.value = res.summary;
  } catch (e) {
    error.value = e.message;
  } finally {
    busy.value = false;
  }
}
function report() {
  download('商城导入错误', {
    错误明细: [
      ['主商品编码或分组', '商品名', '主商品表行号', '配置表行号', '图片', '原因'],
      ...errors.value.map((r) => [
        r.key,
        r.title,
        r.masterRows.join(','),
        r.variantRows.join(','),
        r.paths.join(',').slice(0, 32000),
        r.error || r.failure,
      ]),
    ],
  });
}
async function commit() {
  if (busy.value) return;
  const todo = ready.value;
  busy.value = true;
  error.value = '';
  try {
    for (let i = 0; i < todo.length; i += 20) {
      const entries = [],
        group = [];
      for (const row of todo.slice(i, i + 20)) {
        row.failure = '';
        try {
          const ids = {};
          for (const p of row.paths) {
            progress.value = '正在上传 ' + p;
            if (!uploaded.has(p)) {
              const { fileId } = (await api.uploadFile(await compress(files.get(p)), 'shop')).data;
              if (!fileId) throw Error('未获取图片标识：' + p);
              uploaded.set(p, fileId);
            }
            ids[p] = uploaded.get(p);
          }
          entries.push({ plan: row.plan, signature: row.signature, files: ids });
          group.push(row);
        } catch (e) {
          row.failure = e.message;
        }
      }
      if (!entries.length) continue;
      progress.value = '正在保存第 ' + (i + 1) + ' 至 ' + Math.min(i + 20, todo.length) + ' 个商品';
      const res = await post('import/commit', { entries });
      res.rows.forEach((r, j) => {
        group[j].done = !!r.id;
        group[j].failure = r.error;
      });
    }
  } catch (e) {
    error.value = e.message + '，请重试未完成商品';
  } finally {
    busy.value = false;
    progress.value = '已完成 ' + rows.value.filter((r) => r.done).length + ' 个商品　';
    emit('done');
  }
}
async function publish(online) {
  const targets = props.selection.map(({ id, code, version }) => ({ id, code, version, online }));
  if (
    !(await ElMessageBox.confirm(
      '确认' + (online ? '上架' : '下架') + '所选 ' + targets.length + ' 个商品？',
      '批量发布',
    ).catch(() => false))
  )
    return;
  try {
    const res = await post('publish', { targets });
    const failed = res.rows.filter((r) => r.error);
    if (failed.length)
      await ElMessageBox.alert(failed.map((r) => r.code + ' ' + r.error).join('；'), '部分商品未完成').catch(
        () => {},
      );
    else ElMessage.success('发布状态已更新');
  } catch (e) {
    ElMessage.error(e.message);
  } finally {
    emit('done');
  }
}
const logs = ref(false),
  records = ref([]),
  total = ref(0),
  page = ref(1),
  change = ref({}),
  showDetail = ref(false);
async function history(n) {
  try {
    const r = await get('import/history', { page: n });
    records.value = r.list;
    total.value = r.total;
    page.value = n;
    logs.value = true;
  } catch (e) {
    ElMessage.error(e.message);
  }
}
async function detail(id) {
  try {
    change.value = (await get('import/history', { id })).entry.detail;
    showDetail.value = true;
  } catch (e) {
    ElMessage.error(e.message);
  }
}
async function exportAll() {
  try {
    workbook(props.cfg, (await get('export')).list);
  } catch (e) {
    ElMessage.error(e.message);
  }
}
</script>
<style scoped>
.actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  margin: 12px 0 18px;
}
.actions .el-button {
  margin: 0;
}
fieldset {
  border: 0;
  padding: 0;
  margin: 0;
  min-width: 0;
}
p {
  line-height: 1.65;
  color: #506580;
}
.summary,
.details {
  padding: 14px 18px;
  background: #f3f7ff;
  color: #224f82;
  line-height: 1.8;
}
.el-image {
  width: 56px;
  height: 56px;
  vertical-align: middle;
}
.compare {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}
pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  background: #f5f7fa;
  padding: 12px;
}
</style>
