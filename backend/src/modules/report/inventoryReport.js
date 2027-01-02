const M=require('../../models');
const {Op,QueryTypes}=require('sequelize');
const { resolveReportStoreIds } = require('../../utils/storePermissions');
const { excludeVirtualReportStores } = require('../../utils/reportStoreScope');

const {FIELDS,getInventoryQuantitySnapshot}=require('../../utils/inventoryQuantities');
const {inventoryPnCode,uniquePnCodes}=require('../../utils/productPn');
const round=v=>Math.round((Number(v)+Number.EPSILON)*100)/100;
const TYPES={normal_qty:'可售',pending_qty:'占用',display_qty:'展示',demo_qty:'样机',rental_demo_qty:'租赁样机',unsellable_qty:'残次'};
const allowed=['category','store','product'];
function nonPhysicalReason(p){
 const text=`${p.name||''} ${p.product_code||''}`;
 if(/care/i.test(text)&&/售后|服务|care/i.test(p.category||''))return 'CARE服务权益';
 if(Number(p.need_sn)!==1 && (p.brand==='服务'||['次','年','月'].includes(p.unit)||p.name==='纯利润'||/^(电脑(检测|优化|故障)维修|检测[-－]|服务[-－])/.test(p.name||'')||/保值换新|碎屏险|延保|意外险/.test(p.name||'')))return '明确服务或虚拟项目';
 return '';
}
function dimensions(value){
 const result=[...new Set((Array.isArray(value)?value:String(value||'category').split(',')).filter(Boolean))];
 if(!result.length||result.some(v=>!allowed.includes(v)))throw Object.assign(Error('请至少选择分类、门店或产品中的一个维度'),{status:400});
 return allowed.filter(v=>result.includes(v));
}
function taxEstimate(cost,type){
 if(cost===null)return {net:null,tax:null};
 if(cost===0)return {net:0,tax:0};
 const document=String(type||'');
 if(/专票|增值税专用/.test(document)){
  const match=document.match(/(\d+(?:\.\d+)?)\s*%/);if(!match)return {net:null,tax:null};
  const rate=Number(match[1])/100;if(rate<0||rate>1)return {net:null,tax:null};
  const amounts=require('../finance/invoiceAmounts').invoiceAmounts(cost,rate);
  return {net:amounts.amountWithoutTax,tax:amounts.taxAmount};
 }
 if(/收据|普通发票|普票/.test(document))return {net:cost,tax:0};
 return {net:null,tax:null};
}
function bucket(time,at){
 if(!time||!Number.isFinite(new Date(time).getTime())||new Date(time)>at)return 'unknown';
 const days=Math.floor((at-new Date(time))/86400000);return days<=30?'d0_30':days<=60?'d31_60':days<=90?'d61_90':'d90_plus';
}
function categoryPaths(rows){
 const map=new Map(rows.map(row=>[String(row.category_id),row])),paths=new Map(),order=new Map();
 function path(row,seen=new Set()){
  if(!row||seen.has(String(row.category_id)))return '';
  seen.add(String(row.category_id));const parent=map.get(String(row.parent_id));
  return [parent?path(parent,seen):'',row.name].filter(Boolean).join('/');
 }
 for(const row of rows)paths.set(String(row.category_id),path(row));
 function visit(parent){for(const row of rows.filter(r=>String(r.parent_id||'')===parent).sort((a,b)=>Number(a.sort_order||0)-Number(b.sort_order||0)||String(a.category_id).localeCompare(String(b.category_id)))){const p=paths.get(String(row.category_id));if(order.has(p))continue;order.set(p,order.size);visit(String(row.category_id));}}
 visit('');return {paths,order};
}
function aggregate(details,dims){
 const groups=new Map();
 for(const d of details){
  const key=JSON.stringify(dims.map(k=>k==='product'?d.productId:k==='store'?d.storeId:d.category));
  if(!groups.has(key))groups.set(key,{key,category:dims.includes('category')?d.category:'',storeName:dims.includes('store')?d.storeName:'',productId:dims.includes('product')?d.productId:'',productCode:dims.includes('product')?d.productCode:'',productName:dims.includes('product')?d.productName:'',
   pn:'',totalCount:0,knownCostAmount:0,estimatedCostAmount:0,knownCostCount:0,estimatedCostCount:0,missingCostCount:0,confirmedZeroCount:0,taxPendingCount:0,taxEstimateCoveredCount:0,netEstimateAmount:0,estimatedTaxAmount:0,
   d0_30:0,d31_60:0,d61_90:0,d90_plus:0,unknown:0,ageAmounts:{d0_30:0,d31_60:0,d61_90:0,d90_plus:0,unknown:0},ageMissing:{d0_30:0,d31_60:0,d61_90:0,d90_plus:0,unknown:0},...Object.fromEntries(FIELDS.map(k=>[k,0]))});
  const r=groups.get(key);if(dims.includes('product'))r.pn=uniquePnCodes([r.pn,d.pn]).join('、');r.totalCount+=d.quantity;r[d.type]+=d.quantity;r[d.ageBucket]+=d.quantity;
  if(d.costAmount===null){r.missingCostCount+=d.quantity;r.ageMissing[d.ageBucket]+=d.quantity;}
  else{r[d.estimated?'estimatedCostAmount':'knownCostAmount']+=d.costAmount;r[d.estimated?'estimatedCostCount':'knownCostCount']+=d.quantity;r.ageAmounts[d.ageBucket]+=d.costAmount;if(d.unitCost===0)r.confirmedZeroCount+=d.quantity;}
  if(d.netEstimate===null)r.taxPendingCount+=d.quantity;
  else{r.netEstimateAmount+=d.netEstimate;r.estimatedTaxAmount+=d.estimatedTax;r.taxEstimateCoveredCount+=d.quantity;}
 }
 return [...groups.values()].map(r=>{
  for(const k of ['knownCostAmount','estimatedCostAmount','netEstimateAmount','estimatedTaxAmount'])r[k]=round(r[k]);
  r.coveredCostAmount=round(r.knownCostAmount+r.estimatedCostAmount);r.totalCost=r.missingCostCount?null:r.coveredCostAmount;
  r.netAmount=r.taxPendingCount?null:r.netEstimateAmount;r.staleCount=r.d31_60+r.d61_90+r.d90_plus;r.staleRate=r.totalCount?round(r.staleCount/r.totalCount*100):0;
  r.actualCostAmount=r.missingCostCount && r.missingCostCount===r.totalCount?null:r.knownCostAmount;
  r.actualNetCostAmount=r.taxPendingCount && r.taxPendingCount===r.totalCount?null:r.netEstimateAmount;
  r.costStatus=r.missingCostCount?'待补成本':r.estimatedCostCount?'含估算成本':'已知成本';
  r.taxStatus=r.totalCount===r.confirmedZeroCount?'零成本':'按采购凭证测算，待税务核实';
  for(const k of Object.keys(r.ageAmounts))r.ageAmounts[k]=round(r.ageAmounts[k]);
  return r;
 }).sort((a,b)=>b.coveredCostAmount-a.coveredCostAmount||a.key.localeCompare(b.key));
}
function actualCostDetails(detail, layers) {
 const matched = Array.isArray(layers) && layers.length > 0 &&
  layers.every(layer => Number.isFinite(layer.quantity) && layer.quantity > 0) &&
  layers.reduce((sum, layer) => sum + layer.quantity, 0) === detail.quantity;
 const entries = matched ? layers : [detail];
 return entries.map(layer => {
  const unitCost = Number.isFinite(layer.unitCost) && layer.unitCost >= 0 ? layer.unitCost : null;
  const costAmount = unitCost === null ? null : round(unitCost * layer.quantity);
  const tax = taxEstimate(costAmount, layer.invoiceType);
  return { ...detail, quantity:layer.quantity, unitCost, costAmount, estimated:false,
   invoiceType:layer.invoiceType || '待核实', netEstimate:tax.net, estimatedTax:tax.tax,
   costSource:unitCost === null ? '实际采购成本待核实' : layer.estimated ? '已采用档案估价' : detail.costSource,
   evidenceReason:detail.evidenceReason };
 });
}
async function load(query,user,{storeIds}={}){
 const actual = query.costView === 'actual';
 const dims=dimensions(query.dimensions);
 const authorized = await resolveReportStoreIds(user);
 if (query.storeId && !authorized.includes('*') && !authorized.includes(String(query.storeId))) {
  throw Object.assign(Error('无权访问该门店库存报表'), { status: 403 });
 }
 const visibleScope = await excludeVirtualReportStores(query.storeId ? [String(query.storeId)] : authorized);
 const scope = storeIds ? visibleScope.filter(id => storeIds.includes(String(id))) : visibleScope;
 return M.sequelize.transaction({readOnly:true},async transaction=>{
  const where={store_id:{[Op.in]:scope}};
  if(query.regionId)where.region_id=query.regionId;
  if(query.distributorId)where.distributor_id=query.distributorId;
  const stores=await M.Store.findAll({where,raw:true,transaction}),storeIds=stores.map(r=>r.store_id);
  const at=new Date();
  const [sns,stock,locations]=await Promise.all([
   M.ProductSn.findAll({where:{is_deleted:0,status:'in_stock',store_id:{[Op.in]:storeIds}},raw:true,transaction}),
   M.Inventory.findAll({where:{store_id:{[Op.in]:storeIds}},raw:true,transaction}),
   M.Location.findAll({where:{store_id:{[Op.in]:storeIds}},raw:true,transaction})]);
  const ids=[...new Set([...sns,...stock].map(r=>r.product_id))];
  const products=ids.length?await M.Product.findAll({where:{product_id:{[Op.in]:ids}},raw:true,transaction}):[];
  const categoryRows=await M.ProductCategory.findAll({where:{status:1},attributes:['category_id','parent_id','name','sort_order'],raw:true,transaction});
  const categories=categoryPaths(categoryRows);
  const [productPns,productBarcodes]=ids.length?await Promise.all([
   M.ProductPn.findAll({where:{product_id:{[Op.in]:ids},status:1,is_deleted:0},raw:true,transaction}),
   M.ProductBarcode.findAll({where:{product_id:{[Op.in]:ids},status:1,barcode_type:'manufacturer'},raw:true,transaction})
  ]):[[],[]];
  const pnsByProduct=new Map(),barcodesByProduct=new Map();
  for(const [items,map]of [[productPns,pnsByProduct],[productBarcodes,barcodesByProduct]])for(const item of items){if(!map.has(item.product_id))map.set(item.product_id,[]);map.get(item.product_id).push(item);}
  const pnFor=(p,sn)=>inventoryPnCode(p,pnsByProduct.get(p.product_id)||[],sn,barcodesByProduct.get(p.product_id)||[]);

  const reviewService=require('./inventoryReview');
  const reviews=await reviewService.load(transaction);
  const foundation=require('../inventory/foundation');
  const baseMap=await foundation.load([...sns.map(sn=>'sn_current:'+sn.sn_id),...stock.flatMap(inv=>FIELDS.map(field=>'inventory:'+inv.inventory_id+':'+field))],transaction);
  const baseSource=b=>({status:b?.status==='confirmed'?'linked':b?.status==='conflict'?'conflict':'unlinked',
    invoiceType:b?.invoiceType||null,evidenceSource:'inventory_foundation',reason:b?.reason||'统一基础档案尚未关联',basisId:b?.basisId||null,
    basisRevision:b?.revision||null,costEstimated:!!b?.costEstimated,purchaseCost:b?.purchaseCost??null,costMode:b?.costMode||null,companyPrice:b?.companyPrice??null});
  const pmap=new Map(products.map(p=>[p.product_id,p])),smap=new Map(stores.map(s=>[s.store_id,s])),lmap=new Map(locations.map(l=>[l.location_id,l]));
  const details=[],excluded=[];
  const add=(p,storeId,locationId,type,quantity,unitCost,estimated,costSource,sn,time,invoice,source={})=>{
   if(!(quantity>0))return;
   const pn=pnFor(p,sn);
   const category=categories.paths.get(String(p.category_id))||[p.category,p.brand,p.series,p.model].filter(Boolean).join('/');
   if(query.category&&category!==query.category&&!category.startsWith(query.category+'/'))return;
   if(query.keyword&&!`${p.name||''} ${p.product_code||''} ${sn?.sn_code||''} ${pn}`.toLowerCase().includes(String(query.keyword).toLowerCase()))return;
   if(query.inventoryType&&type!==query.inventoryType)return;
   const scopeReview=reviews.get('scope:'+p.product_id);
   const reason=scopeReview&&['服务','虚拟'].includes(scopeReview.scope)?'人工确认'+scopeReview.scope:scopeReview?.scope==='实物'?'':nonPhysicalReason(p);
   if(reason){excluded.push({productCode:p.product_code,productName:p.name,category,storeName:smap.get(storeId)?.name||storeId,quantity,reason});return;}
   const layers = source.costLayers;
   const coveredLayers = unitCost !== null && Array.isArray(layers) && layers.length > 0 &&
    layers.every(layer => layer.unitCost !== null) && layers.reduce((sum, layer) => sum + layer.quantity, 0) === quantity;
   const costAmount = unitCost === null ? null : coveredLayers
    ? round(layers.reduce((sum, layer) => sum + layer.quantity * layer.unitCost, 0)) : round(unitCost * quantity);
   const layeredTax = coveredLayers ? layers.map(layer => taxEstimate(round(layer.quantity * layer.unitCost), layer.invoiceType)) : [];
   const canMeasureLayers = layeredTax.length > 0 && layeredTax.every(layer => layer.net !== null);
   const tax = canMeasureLayers ? {
    net: round(layeredTax.reduce((sum, layer) => sum + layer.net, 0)),
    tax: round(layeredTax.reduce((sum, layer) => sum + layer.tax, 0))
   } : taxEstimate(costAmount, invoice);
   const displayInvoice = invoice || (canMeasureLayers && new Set(layers.map(layer => layer.invoiceType)).size > 1 ? '混合票种' : '待核实');
   const loc=lmap.get(locationId);
   const availableForSale=type==='normal_qty' && loc?.store_id===storeId && Number(loc?.status)===1 &&
     Number(loc?.is_sellable)===1 && ['normal_qty','normal'].includes(loc?.type) &&
     Number(smap.get(storeId)?.status)===1 && !Number(smap.get(storeId)?.is_deleted);
   const detail = {serialized:!!sn,availableForSale,productId:p.product_id,productCode:p.product_code||'',productName:p.name||'未命名商品',category:category||'未分类',storeId,storeName:smap.get(storeId)?.name||storeId,location:lmap.get(locationId)?.name||locationId||'未指定库位',type,typeName:TYPES[type]||type,
    quantity,unitCost,costAmount,estimated,costSource,sn:sn?.sn_code||'',pn,inboundTime:time||null,ageBucket:bucket(time,at),netEstimate:tax.net,estimatedTax:tax.tax,invoiceType:displayInvoice,evidenceStatus:source.status||'unlinked',evidenceStatusLabel:({manual_confirmed:'人工确认（预计测算）',linked:'已关联',unlinked:'未关联',conflict:'来源冲突',owner_pending:'经销商归属待确认',invoice_pending:'票种税率待确认',invoice_conflict:'发票口径冲突',batch_pending:'采购批次待对应'})[source.status]||'未关联',evidenceReason:source.reason||'',purchaseRequestNo:source.requestNo||'',sourceInboundNo:source.inboundNo||'',invoiceNos:source.invoiceNos||'',basisId:source.basisId||null,basisRevision:source.basisRevision||null,costMode:source.costMode||null,companyPrice:source.companyPrice??null,invoiceSource:source.evidenceSource==='inventory_foundation'?'统一库存基础资料':source.evidenceSource==='manual_review'?'人工回填确认（非发票认证）':source.evidenceSource==='registered_invoice'?'已登记采购发票':source.evidenceSource==='purchase_request'?'采购申请约定':'待关联',sourceCandidateCount:source.candidateCount||0,sourceCandidates:source.candidates||[],scopeWarning:!scopeReview&&Number(p.need_sn)!==1&&p.category==='售后'?'售后非SN项目，实物属性待核对':''};
   if (actual) details.push(...actualCostDetails(detail, layers));
   else details.push(detail);
  };
  for(const sn of sns){
   const p=pmap.get(sn.product_id);if(!p||Number(p.need_sn)!==1)continue;
   const basis=baseMap.get('sn_current:'+sn.sn_id);
   const source=baseSource(basis?.productId===sn.product_id?basis:null);
   const cost=source.purchaseCost;
   add(p,sn.store_id,sn.location_id,FIELDS.includes(sn.inventory_type)?sn.inventory_type:'normal_qty',1,cost,source.costEstimated,cost===null?'成本待补':'统一库存基础档案',sn,sn.original_inbound_time||sn.inbound_time,['linked','manual_confirmed'].includes(source.status)?source.invoiceType:null,source);
  }
  for(const inv of stock){
   const p=pmap.get(inv.product_id);if(!p||Number(p.need_sn)===1)continue;

   const qty=getInventoryQuantitySnapshot(inv,lmap.get(inv.location_id)?.type);
   for(const field of FIELDS){const basis=baseMap.get('inventory:'+inv.inventory_id+':'+field);const matching=basis?.productId===inv.product_id?basis:null;const source={...baseSource(matching),costLayers:matching?.source?.costLayers};add(p,inv.store_id,inv.location_id,field,qty[field],source.purchaseCost,source.costEstimated,'统一库存基础档案',null,null,source.invoiceType,source);}
  }
  const summary=aggregate(details,[])[0]||aggregate([{quantity:0,type:'normal_qty',ageBucket:'unknown',costAmount:null,netEstimate:null}],[])[0];
  const rows=aggregate(details,dims);
  if(dims.includes('category'))rows.sort((a,b)=>(categories.order.get(a.category)??Number.MAX_SAFE_INTEGER)-(categories.order.get(b.category)??Number.MAX_SAFE_INTEGER)||a.category.localeCompare(b.category,'zh-CN')||a.key.localeCompare(b.key));
  return {rows,categoryStats:rows,inStockStats:[],summary,details,excluded,meta:{asOf:at.toISOString(),dimensions:dims,version:3,
   evidenceLinkedQuantity:details.filter(r=>r.evidenceStatus==='linked').reduce((n,r)=>n+r.quantity,0),
   evidenceCandidateQuantity:details.filter(r=>r.evidenceStatus==='batch_pending').reduce((n,r)=>n+r.quantity,0),
   categoryOptions:[...categories.order.keys()],
   excludedQuantity:excluded.reduce((sum,row)=>sum+row.quantity,0),scopePendingQuantity:details.filter(row=>row.scopeWarning).reduce((sum,row)=>sum+row.quantity,0),
   costBasis:actual?'库存报表优先使用实际采购或入库成本；已采用档案估价的库存以档案金额计入最终成本，缺成本时仅汇总有成本依据的库存。':'SN按实际入库成本；非SN按成本档案估值并标记估算；缺失成本不按零替代。',
   taxBasis:actual?'扣税后采购成本按已确认成本及可用采购票税依据计算，票税依据不足时仅汇总可计算的库存。该金额用于库存报表，不代表已实际抵扣。':'扣税后金额及税额按关联采购凭证测算，并非已核实抵扣或正式账面价值；SN优先关联完整覆盖且口径一致的已登记发票，其次采购申请约定票种；非SN采购候选不作为批次证明。人工回填确认单列为预计测算依据，不等同发票认证；库存变化后自动失效。无依据显示待核实。',
   quantityBasis:'SN与非SN分别取数不叠加；明确服务/虚拟项目单列排除；疑似售后实物属性待核对的项目仍保留；在途及待入库不计入。',
   agingBasis:'SN按首次采购入库时间；非SN无法逐件追溯库龄时列未知，不以最后调拨时间代替。'}};
 });
}
async function exportReport(ctx){
 const report=await load({...ctx.query,costView:'actual'},ctx.state.user),XLSX=require('xlsx');
 const amount=v=>v===null?'待补/待核实':v;
 const group=r=>({分类:r.category,门店:r.storeName,商品编码:r.productCode,商品:r.productName,PN:r.pn||'',数量:r.totalCount,
  可售:r.normal_qty,占用:r.pending_qty,展示:r.display_qty,样机:r.demo_qty,租赁样机:r.rental_demo_qty,残次:r.unsellable_qty,
  实际采购成本:amount(r.actualCostAmount),确认零成本件数:r.confirmedZeroCount,
  扣税后采购成本:amount(r.actualNetCostAmount),
  '0至30天':r.d0_30,'31至60天':r.d31_60,'61至90天':r.d61_90,'90天以上':r.d90_plus,库龄未知:r.unknown,
  '0至30天实际采购成本':r.ageAmounts.d0_30,'31至60天实际采购成本':r.ageAmounts.d31_60,'61至90天实际采购成本':r.ageAmounts.d61_90,'90天以上实际采购成本':r.ageAmounts.d90_plus,库龄未知实际采购成本:r.ageAmounts.unknown,
  成本状态:r.costStatus,税务状态:r.taxStatus});
 const rows=report.rows.map(group);rows.push({...group(report.summary),分类:'合计'});
 const detail=report.details.map(d=>({门店:d.storeName,库位:d.location,分类:d.category,商品编码:d.productCode,商品:d.productName,PN:d.pn,SN:d.sn,库存状态:d.typeName,
  数量:d.quantity,采购单价:amount(d.unitCost),实际采购成本:amount(d.costAmount),成本来源:d.costSource,首次入库时间:d.inboundTime,实物范围提示:d.scopeWarning,
  库龄分段:d.ageBucket,采购凭证:d.invoiceType,采购单号:d.purchaseRequestNo,入库单号:d.sourceInboundNo,发票号码:d.invoiceNos,票据依据来源:d.invoiceSource,关联状态:d.evidenceStatusLabel,待核实原因:d.evidenceReason,采购候选数量:d.sourceCandidateCount,采购候选单号:d.sourceCandidates.map(r=>r.requestNo).join('、'),扣税后采购成本:amount(d.netEstimate)}));
 const productRows=aggregate(report.details,['store','product']).map(group);
 const wb=XLSX.utils.book_new();
 for(const [name,data]of [['当前维度汇总',rows],['门店产品明细',productRows],['库存来源明细',detail],['服务虚拟项单列',report.excluded.map(r=>({商品编码:r.productCode,商品:r.productName,分类:r.category,门店:r.storeName,数量:r.quantity,原因:r.reason}))],['统计口径',Object.entries(report.meta).map(([key,value])=>({项目:key,内容:Array.isArray(value)?value.join('、'):String(value)}))]]){
  const sheet=XLSX.utils.json_to_sheet(data);sheet['!cols']=Object.keys(data[0]||{}).map(k=>({wch:/商品|分类|内容|来源/.test(k)?40:20}));XLSX.utils.book_append_sheet(wb,sheet,name);
 }
 ctx.set('Content-Type','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
 ctx.set('Content-Disposition',`attachment; filename*=UTF-8''${encodeURIComponent('库存资金与库龄报表.xlsx')}`);
 ctx.body=XLSX.write(wb,{type:'buffer',bookType:'xlsx'});
}
module.exports={load,aggregate,actualCostDetails,dimensions,taxEstimate,bucket,TYPES,exportReport,nonPhysicalReason,categoryPaths};
