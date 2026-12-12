<template>
  <section class="shop" v-loading="busy">
    <header>
      <h2>{{ referrals ? '推荐管理' : '商城管理' }}</h2>
      <el-button @click="load">刷新</el-button>
    </header>
    <div class="stats" v-if="!referrals">
      <div
        v-for="(label, k) in {
          online: '在售商品',
          pending: '待联系',
          confirmed: '已确认',
          completed: '已完成',
        }"
        :key="k"
      >
        {{ label }}<strong>{{ stats[k] ?? '—' }}</strong>
      </div>
    </div>
    <el-tabs v-model="tab" @tab-change="reset"
      ><el-tab-pane v-for="(label, k) in tabs" :key="k" :name="k" :label="label"
    /></el-tabs>
    <el-alert v-if="error" type="error" :title="error" :closable="false" />
    <template v-if="table">
      <div v-if="!referrals" class="tools">
        <el-input
          clearable
          v-model="q"
          :placeholder="tab === 'orders' ? '完整手机号或订单号' : '搜索商品标题'"
          @keyup.enter="search"
          @clear="search"
        />
        <el-select v-if="tab === 'orders'" clearable v-model="state" placeholder="全部状态" @change="search"
          ><el-option
            v-for="s in ['待联系', '已联系', '已确认', '已完成', '已取消', '已超时']"
            :key="s"
            :value="s"
        /></el-select>
        <el-button @click="search">查询</el-button
        ><el-button v-if="tab === 'goods'" type="primary" @click="edit()">添加商城商品</el-button>
      </div>
      <el-table v-if="tab === 'goods'" :data="rows" empty-text="暂无商品，请先维护分类，再从 ERP 添加商品">
        <el-table-column label="主图" width="90"
          ><template #default="{ row }"
            ><el-image :src="row.cover" fit="contain" style="width: 62px; height: 62px" /></template
        ></el-table-column>
        <el-table-column prop="title" label="商城标题" /><el-table-column prop="category" label="分类" />
        <el-table-column label="规格 / 售价 / 可售 / 预占" min-width="240"
          ><template #default="{ row }"
            ><div v-for="s in row.skus" :key="s.id">
              {{ s.label }} · {{ row.ask ? '咨询价格' : '¥' + s.price }} · {{ s.available }} / {{ s.held }}
            </div></template
          ></el-table-column
        >
        <el-table-column label="状态"
          ><template #default="{ row }"
            >{{ row.online ? '已上架' : '已下架' }} {{ row.featured ? ' · 推荐' : '' }}</template
          ></el-table-column
        >
        <el-table-column label="操作"
          ><template #default="{ row }"
            ><el-button link type="primary" @click="edit(row)">编辑</el-button
            ><el-button link @click="submit('goods', { ...row, online: !row.online })">{{
              row.online ? '下架' : '上架'
            }}</el-button></template
          ></el-table-column
        >
      </el-table>
      <el-table v-else-if="tab === 'orders'" :data="rows">
        <el-table-column type="expand"
          ><template #default="{ row }"
            ><div class="detail">
              下单会员 {{ row.buyer }}　收货档案 {{ row.recipient }}　推荐人 {{ row.source || '—' }}
              <p>{{ row.delivery.type }} · {{ row.delivery.address }}　备注 {{ row.remark || '无' }}</p>
              <p v-for="l in row.lines" :key="l.sku">
                {{ l.title }}　{{ l.label }}　¥{{ l.price }} × {{ l.qty }}
              </p>
              <p v-for="h in row.history" :key="h.time">
                {{ time(h.time) }}　{{ h.actor }}　{{ h.state }}　{{ h.note }}
              </p>
            </div></template
          ></el-table-column
        >
        <el-table-column label="订单 / 时间" min-width="210"
          ><template #default="{ row }">{{ row.id }}<br />{{ time(row.created) }}</template></el-table-column
        >
        <el-table-column label="收货人"
          ><template #default="{ row }">{{ row.name }}<br />{{ row.phone }}</template></el-table-column
        >
        <el-table-column prop="total" label="订单金额（元）" /><el-table-column prop="state" label="状态" />
        <el-table-column label="跟进" min-width="205"
          ><template #default="{ row }"
            ><el-button link type="primary" v-for="s in row.actions" :key="s" @click="change(row, s)">{{
              s
            }}</el-button></template
          ></el-table-column
        >
      </el-table>
      <el-table v-else :data="rows"
        ><el-table-column prop="owner" label="推荐会员编号" min-width="190" /><el-table-column
          prop="staff"
          label="员工" /><el-table-column prop="buyer" label="客户" /><el-table-column label="记录时间"
          ><template #default="{ row }">{{ time(row.date) }}</template></el-table-column
        ><el-table-column v-if="tab !== 'visit'" prop="sale" label="销售单" /><el-table-column
          v-if="tab !== 'visit'"
          prop="points"
          label="净奖励" /><el-table-column prop="status" label="状态"
      /></el-table>
      <el-pagination
        layout="total,prev,pager,next"
        :total="total"
        :page-size="20"
        v-model:current-page="page"
        @current-change="load"
      />
    </template>
    <el-form v-else-if="cfg.version" label-width="156px" class="settings">
      <template v-if="tab === 'rules'">
        <el-form-item label="推荐奖励比例"
          ><el-input-number v-model="cfg.rate" :min="0" :max="1000" /> %</el-form-item
        >
        <el-form-item label="推荐有效天数"><el-input-number v-model="cfg.days" :min="1" /></el-form-item>
        <el-form-item label="每人每月积分上限"
          ><el-input-number v-model="cfg.cap" :min="0" />　0 表示不限</el-form-item
        >
        <p>同一客户仅奖励一次，全额退货恢复资格。员工仅记推广业绩。</p>
      </template>
      <template v-if="tab === 'labels'"
        ><el-form-item
          v-for="(label, k) in { categories: '商城分类', tags: '自定义标签' }"
          :key="k"
          :label="label"
          ><el-select
            multiple
            filterable
            allow-create
            default-first-option
            v-model="cfg[k]"
            placeholder="输入名称按回车新增"
            ><el-option v-for="v in cfg[k]" :key="v" :value="v" /></el-select></el-form-item
      ></template>
      <template v-if="tab === 'settings'">
        <el-form-item label="库存预占（分钟）"
          ><el-input-number v-model="cfg.minutes" :min="1" />　确认订单后停止自动释放</el-form-item
        >
        <el-form-item label="自提门店"
          ><el-select multiple filterable v-model="cfg.stores"
            ><el-option
              v-for="s in cfg.options"
              :key="s.store_id"
              :label="s.name"
              :value="s.store_id" /></el-select
        ></el-form-item>
        <el-form-item label="购买须知"><el-input type="textarea" v-model="cfg.notice" /></el-form-item>
        <el-form-item label="公司客服二维码"
          ><el-image v-if="cfg.qrUrl" :src="cfg.qrUrl" style="width: 90px; height: 90px" /><el-upload
            :auto-upload="false"
            :show-file-list="false"
            accept="image/*"
            :on-change="(f) => upload(f, 'qr')"
            ><el-button>上传二维码</el-button></el-upload
          ></el-form-item
        >
      </template>
      <el-form-item v-if="tab === 'home'" label="首页轮播"
        ><div v-for="(u, i) in cfg.bannerUrls" :key="i">
          <el-image :src="u" fit="contain" style="width: 180px; height: 90px" /><el-button
            link
            @click="remove('banners', i)"
            >移除</el-button
          >
        </div>
        <el-upload
          :auto-upload="false"
          :show-file-list="false"
          accept="image/*"
          :on-change="(f) => upload(f, 'banners')"
          ><el-button>添加海报</el-button></el-upload
        ></el-form-item
      >
      <el-form-item
        ><el-button type="primary" @click="submit('config', cfg)">保存设置</el-button></el-form-item
      ></el-form
    >
    <el-dialog v-model="dialog" title="编辑商城商品" width="min(950px,96vw)" destroy-on-close>
      <el-form label-width="100px">
        <el-form-item label="标题"><el-input v-model="item.title" /></el-form-item>
        <el-form-item label="核心卖点"><el-input v-model="item.intro" /></el-form-item>
        <el-form-item label="分类"
          ><el-select v-model="item.category"
            ><el-option v-for="v in cfg.categories" :key="v" :value="v" /></el-select
        ></el-form-item>
        <el-form-item label="标签"
          ><el-select multiple v-model="item.tags"
            ><el-option v-for="v in cfg.tags" :key="v" :value="v" /></el-select
        ></el-form-item>
        <el-form-item label="发布"
          ><el-checkbox v-model="item.online">上架</el-checkbox
          ><el-checkbox v-model="item.featured">首页推荐</el-checkbox
          ><el-checkbox v-model="item.ask">仅咨询</el-checkbox>排序　<el-input-number
            v-model="item.rank"
            :min="0"
        /></el-form-item>
        <el-form-item label="关联ERP"
          ><el-select
            remote
            filterable
            clearable
            :model-value="null"
            :remote-method="find"
            placeholder="输入商品编码或名称添加规格"
            @change="add"
            ><el-option
              v-for="p in products"
              :key="p.product_id"
              :label="p.product_code + ' · ' + p.name"
              :value="p.product_id" /></el-select
        ></el-form-item>
        <el-table :data="item.skus"
          ><el-table-column prop="code" label="ERP 编码" /><el-table-column
            v-for="(label, k) in { label: '规格名称', price: '售价', original: '划线价', stock: '总库存' }"
            :key="k"
            :label="label"
            :min-width="k === 'label' ? 160 : 95"
            ><template #default="{ row }"
              ><el-input v-if="k === 'stock'" type="number" v-model.number="row.stock" /><el-input
                v-else
                v-model="row[k]" /></template></el-table-column
          ><el-table-column label="预占" prop="held" width="62" /><el-table-column width="70"
            ><template #default="scope"
              ><el-button link @click="item.skus.splice(scope.$index, 1)">移除</el-button></template
            ></el-table-column
          ></el-table
        >
        <el-form-item label="配置与详情"
          ><el-input type="textarea" :rows="4" v-model="item.description"
        /></el-form-item>
        <el-form-item
          v-for="(label, k) in { images: '主图与轮播', detail: '详情长图' }"
          :key="k"
          :label="label"
          ><div v-for="(u, i) in item[k]" :key="u + i">
            <el-image
              v-if="previews[u]"
              :src="previews[u]"
              style="width: 65px; height: 65px"
              fit="contain"
            />第{{ i + 1 }}张 <el-button link @click="item[k].splice(i, 1)">移除</el-button>
          </div>
          <el-upload
            :auto-upload="false"
            :show-file-list="false"
            accept="image/*"
            :on-change="(f) => upload(f, k)"
            ><el-button>上传图片</el-button></el-upload
          ></el-form-item
        > </el-form
      ><template #footer
        ><el-button @click="dialog = false">取消</el-button
        ><el-button type="primary" :loading="busy" @click="submit('goods', item)"
          >保存商品</el-button
        ></template
      ></el-dialog
    >
  </section>
</template>
<script setup>
import { ref, computed, watch } from 'vue';
import { useRoute } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import api, { customerOpsRequest as request } from '../api';
const route = useRoute(),
  referrals = computed(() => route.meta.referrals);
const tabs = computed(() =>
  referrals.value
    ? { visit: '推荐关系', credit: '奖励记录', staff: '员工推广', rules: '推荐规则' }
    : { goods: '商品管理', labels: '分类与标签', orders: '商城订单', home: '首页装修', settings: '商城设置' },
);
const tab = ref('goods'),
  table = computed(() => ['goods', 'orders', 'visit', 'credit', 'staff'].includes(tab.value));
const busy = ref(false),
  error = ref(''),
  dialog = ref(false),
  item = ref({}),
  cfg = ref({}),
  stats = ref({}),
  products = ref([]),
  previews = ref({});
const q = ref(''),
  state = ref(''),
  rows = ref([]),
  total = ref(0),
  page = ref(1);
const get = (p, data) => request('get', '/shop/' + p, data);
const time = (v) => String(v).replace('T', ' ').slice(0, 19);
let serial = 0;
async function load() {
  const id = ++serial;
  busy.value = true;
  error.value = '';
  try {
    const [settings, summary, data] = await Promise.all([
      get('config'),
      referrals.value ? {} : get('overview'),
      table.value
        ? get(referrals.value ? 'referrals' : tab.value, {
            kind: tab.value,
            page: page.value,
            q: q.value,
            state: state.value,
          })
        : null,
    ]);
    if (id !== serial) return;
    cfg.value = settings;
    stats.value = summary;
    rows.value = data?.list || [];
    total.value = data?.total || 0;
  } catch (e) {
    error.value = e.message;
  } finally {
    if (id === serial) busy.value = false;
  }
}
function search() {
  page.value = 1;
  load();
}
function reset() {
  q.value = '';
  state.value = '';
  rows.value = [];
  search();
}
watch(
  () => route.path,
  () => {
    tab.value = referrals.value ? 'visit' : 'goods';
    reset();
  },
  { immediate: true },
);
async function submit(p, data) {
  if (busy.value) return;
  busy.value = true;
  try {
    const result = await request('post', '/shop/' + p, data);
    dialog.value = false;
    ElMessage.success(result.state || '已保存');
    await load();
  } catch (e) {
    ElMessage.error(e.message);
  } finally {
    busy.value = false;
  }
}
async function change(r, s) {
  const res = await ElMessageBox.prompt('跟进备注（选填）', '更新为' + s).catch(() => null);
  if (res) await submit('state', { id: r.id, state: s, note: res.value || '' });
}
async function find(q) {
  try {
    products.value = q ? (await api.searchProduct({ keyword: q, page: 1, pageSize: 40 })).data.list : [];
  } catch (e) {
    ElMessage.error(e.message);
  }
}
function add(id) {
  const p = products.value.find((v) => v.product_id === id);
  if (p)
    item.value.skus.push({
      product: id,
      code: p.product_code,
      label: p.name,
      price: '',
      original: '',
      stock: 0,
      held: 0,
    });
}
function edit(row) {
  item.value = row
    ? JSON.parse(JSON.stringify(row))
    : { title: '', intro: '', description: '', tags: [], rank: 0, images: [], detail: [], skus: [] };
  if (row) Object.assign(previews.value, row.previews);
  dialog.value = true;
  find('');
}
function remove(k, i) {
  cfg.value[k].splice(i, 1);
  cfg.value.bannerUrls.splice(i, 1);
}
async function upload(file, k) {
  busy.value = true;
  try {
    const { fileId, url } = (await api.uploadFile(file.raw, 'shop')).data;
    if (!fileId) throw Error('未获取图片标识');
    if (k === 'qr') {
      cfg.value.qr = fileId;
      cfg.value.qrUrl = url;
    } else if (k === 'banners') {
      cfg.value.banners.push(fileId);
      cfg.value.bannerUrls.push(url);
    } else {
      item.value[k].push(fileId);
      previews.value[fileId] = url;
    }
  } catch (e) {
    ElMessage.error(e.message);
  } finally {
    busy.value = false;
  }
}
</script>
<style scoped>
.shop {
  background: white;
  padding: 24px;
  color: #182f4f;
  min-height: 65vh;
}
header,
.tools,
.stats {
  display: flex;
  align-items: center;
  gap: 14px;
  margin-bottom: 18px;
  flex-wrap: wrap;
}
header {
  justify-content: space-between;
}
h2 {
  font-size: 21px;
  margin: 0;
}
.stats {
  background: #f3f7fd;
  padding: 20px;
  border-radius: 10px;
}
.stats > div {
  flex: 1;
  min-width: 100px;
  font-size: 14px;
  color: #5c708b;
}
strong {
  display: block;
  font-size: 26px;
  color: #155bbc;
  margin-top: 8px;
}
.tools > * {
  max-width: 245px;
}
.settings {
  max-width: 740px;
  margin-top: 24px;
}
.detail {
  padding: 0 22px;
}
.el-pagination,
.el-table {
  margin: 18px 0;
}
.el-upload {
  margin-left: 12px;
}
</style>
