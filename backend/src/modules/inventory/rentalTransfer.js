const { Op } = require('sequelize');
const { Location, Store, ProductSn, Product, Distributor } = require('../../models');
const { assertTransferStoreScope } = require('../../utils/transferScope');
const TYPE = 'rental_demo_qty';
const active = { status:1, is_deleted:0 };
const isRental = transfer => Number(transfer?.rental_only) === 1;
const fail = message => { throw Object.assign(new Error(message), {status:409, expose:true}); };

function validateLines(items) {
  const seen = new Set();
  if (!items.length) fail('请选择在库租赁样机');
  for (const item of items) {
    const id = String(item.snId || item.sn_id || '').trim();
    if (!id || !(item.snCode || item.sn_code) || Number(item.quantity) !== 1 || seen.has(id)) {
      fail('租赁样机必须按 SN 逐台调拨，不能重复或混入普通商品');
    }
    seen.add(id);
  }
}

function checkSource(state, rental) {
  if (rental && (!state.locationValid || state.location?.type !== TYPE)) {
    fail('该 SN 已不在调出门店租赁样机仓，请刷新库存');
  }
}

function targetId(transfer, state, locations, requested) {
  if (!isRental(transfer) && state.location?.type !== TYPE) return null;
  const matches = locations.filter(l => l.type === TYPE && Number(l.status) === 1 &&
    String(l.store_id) === String(transfer.to_store_id));
  const target = requested ? matches.find(l => String(l.location_id) === String(requested)) : matches[0];
  if (!target) fail('租赁样机只能调入接收门店启用的租赁样机仓');
  return String(target.location_id);
}

async function requireTarget(storeId, transaction) {
  const store = await Store.findOne({where:{...active,store_id:storeId},transaction});
  if (!store?.distributor_id || !await Distributor.findOne({where:{...active,distributor_id:store.distributor_id},transaction})
    || !await Location.findOne({where:{store_id:storeId,status:1,type:TYPE},transaction})) {
    fail('接收门店或经销商不可用，或未启用租赁样机仓');
  }
}

// 只返回本方门店可调的 SN 和对方门店名称，不开放跨经销商库存搜索。
async function options(ctx) {
  const id = String(ctx.query.fromStoreId || '').trim();
  await assertTransferStoreScope(ctx,id);
  const locations = await Location.findAll({where:{type:TYPE,status:1},attributes:['store_id','location_id'],raw:true});
  const source = locations.filter(l=>String(l.store_id)===id).map(l=>l.location_id);
  const targets = [...new Set(locations.map(l=>l.store_id).filter(store=>String(store)!==id))];
  const stores = await Store.findAll({where:{...active,store_id:{[Op.in]:targets}},
    attributes:['store_id','name','distributor_id'],order:[['name','ASC']],raw:true});
  const dealers = await Distributor.findAll({where:{...active,distributor_id:{[Op.in]:[...new Set(stores.map(s=>s.distributor_id).filter(Boolean))]}},
    attributes:['distributor_id','name'],raw:true});
  const names = new Map(dealers.map(d=>[String(d.distributor_id),d.name]));
  const destinations = stores.filter(s=>names.has(String(s.distributor_id))).map(s=>({
    storeId:s.store_id,name:s.name+' · '+names.get(String(s.distributor_id))
  }));
  const sns = await ProductSn.findAll({where:{store_id:id,location_id:{[Op.in]:source},is_deleted:0,status:'in_stock'},
    attributes:['sn_id','sn_code','pn_code','product_id'],order:[['sn_code','ASC']],raw:true});
  const products = await Product.findAll({where:{product_id:{[Op.in]:[...new Set(sns.map(s=>s.product_id))]},is_deleted:0,status:1,need_sn:1},
    attributes:['name','product_code','product_id'],raw:true});
  const byId = new Map(products.map(p=>[String(p.product_id),p]));
  const items = sns.filter(sn=>sn.sn_code && byId.has(String(sn.product_id))).map(sn=>{
    const p=byId.get(String(sn.product_id));
    return {snId:sn.sn_id,snCode:sn.sn_code,productId:sn.product_id,productName:p.name,productCode:p.product_code,
      pnCode:sn.pn_code || '',quantity:1,label:[p.name,sn.pn_code,sn.sn_code].filter(Boolean).join(' · ')};
  });
  ctx.body={code:0,data:{destinations,items,total:items.length}};
}

module.exports={TYPE,isRental,validateLines,checkSource,targetId,requireTarget,options};
