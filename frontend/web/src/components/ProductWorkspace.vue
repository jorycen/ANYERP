<template>
  <section class="goods">
    <div class="headline"><h3>商品经营明细 <small>{{ data.total }} 项</small></h3>
      <el-button v-if="data.unassigned.length" link type="primary" @click="unassigned=true">期间未分配原单 {{ data.unassigned.length }} 笔 ›</el-button>
    </div>
    <p>按商品与 PN 归集 · {{ data.period.startDate }} 至 {{ data.period.endDate }} · 库存截至 {{ stamp(data.asOf) }}</p>
    <div class="issues">
      <button :class="{active:!issue}" @click="emit('issue','')">全部商品</button>
      <button v-for="item in data.issues" :key="item.name" :class="{active:issue===item.name}" @click="emit('issue',item.name)">{{ item.name }}　{{ item.count }}</button>
    </div>
    <div class="tiles">
      <button v-for="[key,label,tab] in cards" :key="key" @click="active=tab;sortBy(key)">
        {{ label }}<strong>{{ format(data.totals[key],key) }}</strong>
      </button>
    </div>
    <el-tabs v-model="active">
      <el-tab-pane v-for="(cols,name) in groups" :key="name" :label="name" :name="name"/>
    </el-tabs>
    <p>{{ notes[active] }}</p>
    <el-table :data="data.rows" row-key="key" stripe @sort-change="sortTable" empty-text="当前条件下没有商品记录">
      <el-table-column label="商品 / PN" min-width="210" fixed>
        <template #default="{row}"><button class="product" @click="open(row)">{{ row.name }}<b>{{ row.pn || 'PN 待核' }}　›</b></button></template>
      </el-table-column>
      <el-table-column v-for="[field,title] in groups[active]" :key="field" :label="title" :prop="field" :min-width="field==='path'?190:140"
        :sortable="sortable.includes(field)?'custom':false" :align="sortable.includes(field)?'right':'left'">
        <template #default="{row}">{{ format(row[field],field) }}</template>
      </el-table-column>
      <el-table-column label="关注事项" min-width="156"><template #default="{row}"><span class="warn">{{ row.flags.join(' · ') || '—' }}</span></template></el-table-column>
      <el-table-column label="查看" width="88" fixed="right"><template #default="{row}"><el-button type="primary" link @click="open(row)">查原单</el-button></template></el-table-column>
    </el-table>
    <el-pagination v-if="data.total>20" :current-page="data.page" :page-size="20" :total="data.total" layout="total, prev, pager, next" @current-change="p=>emit('page',p)"/>
    <el-drawer v-model="unassigned" title="期间未分配原单 · 不按商品摊派" size="min(760px,95vw)">
      <p>当前日期及门店范围内的未分配差额或待核事件，不跟随商品筛选。多商品订单显示扣除已拆定价差后的余额。</p>
      <el-table :data="data.unassigned" max-height="620">
        <el-table-column v-for="[field,title] in eventCols" :key="field" :label="title" min-width="130"><template #default="{row}">{{ format(row[field],field) }}</template></el-table-column>
      </el-table>
    </el-drawer>
    <el-drawer v-model="opened" :title="selected?.name" size="min(920px,96vw)" @closed="quoteRequest++">
      <template v-if="selected">
        <b>{{ selected.pn || 'PN 待核' }}　·　{{ selected.path }}</b>
        <p>{{ data.period.startDate }} 至 {{ data.period.endDate }}　净销量 {{ selected.quantity }}　归集毛利 {{ format(selected.amount,'amount') }}</p>
        <el-tabs v-model="section" @tab-change="tab=>tab==='quotes' && loadQuote()">
          <el-tab-pane v-for="[field,title] in sections" :key="field" :name="field" :label="title"/>
        </el-tabs>
        <template v-if="section==='quotes'">
          <p>当前报价，按原比价权限查询。进货成本与内部供货价分开，不据此推断历史外调原因。</p>
          <el-alert v-if="quoteError" type="warning" :title="quoteError" :closable="false"/>
          <div v-loading="quoteLoading">
            <el-descriptions v-if="quote" :column="2" border>
              <el-descriptions-item label="佳华">{{ cash(quote.jiahua?.price) }}</el-descriptions-item>
              <el-descriptions-item label="汇一">{{ cash(quote.huiyi?.price) }}</el-descriptions-item>
              <el-descriptions-item label="二级含税最低">{{ cash(quote.taxed?.taxed) }}</el-descriptions-item>
              <el-descriptions-item label="二级未税最低">{{ cash(quote.untaxed?.untaxed) }}</el-descriptions-item>
            </el-descriptions>
          </div>
        </template>
        <template v-else>
          <p>{{ hints[section] }}</p>
          <el-table :key="section" :data="selected[section]" max-height="560" empty-text="当前范围暂无可追溯记录">
            <el-table-column v-for="[field,title] in details[section]" :key="field" :label="title" :min-width="['number','request','sn'].includes(field)?190:124">
              <template #default="{row}">{{ format(row[field],field) }}</template>
            </el-table-column>
          </el-table>
        </template>
      </template>
    </el-drawer>
  </section>
</template>
<script setup>
import { ref, computed } from 'vue'
import api from '../api'
const props=defineProps({data:Object,issue:String,storeId:String})
const emit=defineEmits(['page','issue','sort'])
const cards=[['revenue','财务销售净额','经营总览'],['own','自营仓销售毛利','产品收益'],['pricing','定价毛利','产品收益'],['amount','可归集毛利','产品收益'],['available','当前销售仓数量','库存效率'],['cost','当前库存成本','库存效率']]
const sortable=['revenue','amount','quantity','pricing','own','inventory','available','cost','aged','agedCost','requested','pending','matched']
const groups=computed(()=>({
  经营总览:[['path','商品类别'],['quantity','净销量'],['revenue','财务销售净额'],['amount','可归集毛利'],['available','销售仓数量']],
  产品收益:[['quantity','净销量'],['own','自营仓毛利'],['pricing','定价毛利'],['amount','可归集毛利']],
  库存效率:[['inventory','实物数量'],['available','销售仓数量'],['cost','库存成本'],['aged','已知超90天数量'],['agedCost','已知超90天成本']],
  商品竞争力:[['path','品类'],['cost','当前库存成本'],...(props.data.purchaseAccess?[['supplierNames','采购渠道']]:[])],
  采购与销售保障:[['available','销售仓数量'],['quantity','期间净销量'],...(props.data.purchaseAccess?[['requested','批准申请量'],['supplierNames','采购渠道']]:[])],
  厂家任务与返利:[['path','商品类别'],...(props.data.rebateAccess?[['pending','待下账'],['matched','已核销']]:[])]
}))
const notes=computed(()=>({
  经营总览:'点击指标按全量排序，点击商品查看构成。财务净额按财务销售与退货行汇总，和原看板归档销售额分列。',
  产品收益:'按可追溯事件归集。总毛利包含其他已入账项目，多商品单未分配部分单列，待核算不按零计算。',
  库存效率:'当前实物分仓查看，销售仓不含铺货、样机及占用。超 90 天仅为库龄分组，历史周转缺少连续日末估值。',
  商品竞争力:props.data.quoteAccess?'点击商品查询当前授权报价。缺少申请时库存和可比价，不判定历史外调责任。':'无报价查看权限。历史有货外调率缺少申请时点证据。',
  采购与销售保障:'批准申请按提交日统计，不等于在途。铺货标准、可靠到货日和主销范围待确认。',
  厂家任务与返利:props.data.rebateAccess?'按创建日、授权 SN 当前门店列示，不重复计入毛利。季度目标不分摊到 PN。':'季度目标在下方查看。当前账号无返利池权限。'
}))
const eventCols=[['number','原单号'],['date','业务日期'],['type','类型'],['store','门店'],['amount','归集金额']]
const details={
  sales:[...eventCols.slice(0,4),['quantity','数量'],['revenue','财务净额']],
  earnings:[...eventCols,['pricing','定价毛利']],
  stock:[['store','门店'],['location','库位'],['type','性质'],['quantity','数量'],['cost','成本'],['basis','成本依据'],['date','入库时间'],['sn','SN'],['basisId','库存档案'],['number','入库单'],['request','采购申请']],
  purchases:[['number','采购申请'],['date','提交日期'],['store','门店'],['supplier','渠道'],['goodsType','货型'],['quantity','数量'],['price','申请单价']],
  rebates:[['number','下账单号'],['date','创建时间'],['name','资源'],['pending','待下账'],['matched','已核销']]
}
const hints={sales:'退货按过账日负向列示。',earnings:'每项按财务事件归集，未分配差额在原单单独列示。',stock:'按当前库存和成本依据列示。同商品含未识别 PN 的库存时，独立列示，单个 PN 的库存合计待核。',purchases:'仅含期间内提交且已批准的匹配申请。',rebates:'核销不等同到账，不额外计入产品毛利。'}
const sections=computed(()=>[['sales','销售与退货'],['earnings','收益来源'],['stock','库存批次'],...(props.data.purchaseAccess?[['purchases','采购申请']]:[]),...(props.data.quoteAccess?[['quotes','当前报价']]:[]),...(props.data.rebateAccess?[['rebates','返利记录']]:[])])
const active=ref('经营总览'), selected=ref(), section=ref('sales'), opened=ref(false),unassigned=ref(false)
const quote=ref(),quoteError=ref(''),quoteLoading=ref(false)
let quoteRequest=0
const cash=v=>v==null?'—':new Intl.NumberFormat('zh-CN',{style:'currency',currency:'CNY'}).format(v)
const stamp=v=>new Date(v).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})
function format(v,k){
  if(v==null||v==='')return ['inventory','available','aged','agedCost','pending','matched','amount','cost','pricing','own','revenue'].includes(k)?'待核算':'—'
  if(k==='date' && String(v).includes('T'))return stamp(v)
  return ['revenue','amount','pricing','own','cost','pending','matched','price','agedCost'].includes(k)?cash(v):v
}
function sortBy(k){ emit('sort',k,'desc') }
function sortTable({prop,order}){emit('sort',order?prop:'revenue',order==='ascending'?'asc':'desc')}
function open(row){
  selected.value=row
  const tab=({'库存效率':'stock','产品收益':'earnings','商品竞争力':'quotes','采购与销售保障':'purchases','厂家任务与返利':'rebates'})[active.value]
  section.value=sections.value.some(([k])=>k===tab)?tab:'sales'
  opened.value=true
  if(section.value==='quotes')loadQuote()
}
async function loadQuote(){
  const id=++quoteRequest
  quote.value=null
  quoteLoading.value=false
  quoteError.value=''
  const {pn,productId}=selected.value
  if(!pn){quoteError.value='缺少可靠 PN，无法比价';return}
  quoteLoading.value=true
  try{
    const result=await api.getSecondaryQuoteComparison({pn,productId,storeId:props.storeId})
    if(id!==quoteRequest)return
    quote.value=result.data?.rows?.[0]
    if(!quote.value)quoteError.value=result.message||'无匹配的有效报价'
  }catch(e){if(id===quoteRequest)quoteError.value=e.message}
  finally{if(id===quoteRequest)quoteLoading.value=false}
}
</script>
<style scoped>
.goods{background:white;border:1px solid #e2e9f3;border-radius:14px;padding:18px;min-width:0}
.headline,.issues{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
h3{margin:0}small,p{color:#60718b;font-size:13px;font-weight:400;line-height:1.6}
button{border:0;cursor:pointer;color:#2355a5;background:transparent;text-align:left;font:inherit}
.issues{justify-content:flex-start;margin:12px 0}
.issues button{border-radius:20px;padding:6px 12px;background:#f1f5fa}
.issues .active{background:#165ed5;color:white}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(145px,1fr));gap:8px;margin:16px 0}
.tiles button{padding:12px;border-radius:10px;background:#f3f7fc;color:#586c86;font-size:13px}
.tiles button:hover{background:#e4f0ff}
strong,.product b{display:block;margin-top:6px;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
strong{font-size:19px;color:#132e54}
.product{white-space:normal;padding:4px 0}
.warn{color:#9a541e;font-size:12px}
.el-pagination{justify-content:flex-end;margin-top:14px}
</style>
