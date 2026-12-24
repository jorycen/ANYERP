const test=require('node:test'),a=require('node:assert/strict'),M=require('../src/models'),F=require('../src/modules/inventory/foundation'),I=require('../src/modules/inventory/foundationIntake'),V=require('../src/modules/sales/purchaseVat');
const tx={LOCK:{UPDATE:'UPDATE'}};

test('首次非SN采购保存前冻结零余额，保存后不会把新收1件误作旧库存',async t=>{
  I.enable();const created=[];
  t.mock.method(M.Product,'findByPk',async()=>({name:'配件',need_sn:0}));
  t.mock.method(M.ProductPrice,'findOne',async()=>({cost_price:245}));
  t.mock.method(M.Location,'findByPk',async()=>({type:'normal_qty'}));
  t.mock.method(M.InventoryFoundationRef,'findByPk',async()=>null);
  t.mock.method(M.InventoryFoundationRef,'create',async()=>{});
  t.mock.method(M.InventoryFoundation,'findByPk',async()=>null);
  t.mock.method(M.InventoryFoundation,'create',async x=>{created.push(x);return x;});
  const row=M.Inventory.build({inventory_id:'I',product_id:'P',store_id:'S',location_id:'L',normal_qty:1});
  const options={transaction:tx,foundationReceipt:{productId:'P',unitCost:'99.00',invoiceType:'专票13%',purchaseId:'PR',receiptItemId:5903}};
  await M.Inventory.runHooks('beforeSave',row,options);
  row.isNewRecord=false;row._previousDataValues={...row.dataValues};
  await I.captureInventory(row,options);
  a.equal(created[0].purchase_cost,99);a.equal(created[0].invoice_type,'专票13%');
  a.equal(created[0].source_data.priorQuantity,0);
  a.deepEqual(created[0].source_data.costLayers,[{origin:'purchase:PR:5903',quantity:1,unitCost:99,invoiceType:'专票13%',estimated:false}]);
});

test('既有零库存补货保存前冻结旧数量，保存后变化的实例快照不吞掉采购成本',async t=>{
  I.enable();const created=[];
  t.mock.method(M.Product,'findByPk',async()=>({name:'配件',need_sn:0}));
  t.mock.method(M.ProductPrice,'findOne',async()=>({cost_price:245}));
  t.mock.method(M.Location,'findByPk',async()=>({type:'normal_qty'}));
  t.mock.method(M.InventoryFoundationRef,'findByPk',async()=>null);
  t.mock.method(M.InventoryFoundationRef,'create',async()=>{});
  t.mock.method(M.InventoryFoundation,'findByPk',async()=>null);
  t.mock.method(M.InventoryFoundation,'create',async x=>{created.push(x);return x;});
  const row=M.Inventory.build({inventory_id:'I',product_id:'P',store_id:'S',location_id:'L',normal_qty:0},{isNewRecord:false,raw:true});
  row.set('normal_qty',1);
  const options={transaction:tx,foundationReceipt:{productId:'P',unitCost:99,invoiceType:'专票13%',purchaseId:'PR',receiptItemId:5903}};
  await M.Inventory.runHooks('beforeSave',row,options);
  row._previousDataValues={...row.dataValues};
  await I.captureInventory(row,options);
  a.equal(created[0].purchase_cost,99);a.equal(created[0].invoice_type,'专票13%');
  a.equal(created[0].source_data.priorQuantity,0);
});
test('SN重新入库建立新周期基础档案，旧销售所用档案保持',async t=>{
  I.enable();const old={basis_id:F.id('sn:S:original'),purchase_cost:1000},records=new Map([[old.basis_id,old]]),ref={basis_id:old.basis_id,async update(x){Object.assign(this,x);}};
  t.mock.method(M.SnLog,'findAll',async()=>[{sn_id:'S',log_id:'REENTRY',create_time:'2026-11-01'}]);
  t.mock.method(M.InventoryFoundation,'findByPk',async key=>records.get(key));
  t.mock.method(M.InventoryFoundation,'create',async value=>{records.set(value.basis_id,value);return value;});
  t.mock.method(M.InventoryFoundationRef,'findByPk',async()=>ref);
  t.mock.method(M.Product,'findByPk',async()=>({name:'笔记本',gross_profit_cost_mode:'PURCHASE_PRICE'}));
  t.mock.method(M.ProductPrice,'findOne',async()=>({standard_price:3000}));
  t.mock.method(V,'resolveDocumentTaxBasis',async(o,ls)=>ls.map(l=>({...l,purchaseTaxBasis:{status:'confirmed',invoiceType:'专票13%'}})));
  await I.captureSn({sn_id:'S',sn_code:'SN',product_id:'P',store_id:'A',status:'in_stock',inbound_price:2000},{transaction:tx});
  a.equal(old.purchase_cost,1000);a.equal(ref.basis_id,F.id('sn:S:REENTRY'));a.equal(records.get(ref.basis_id).purchase_cost,2000);
  a.equal(Object.hasOwn(records.get(ref.basis_id), 'company_price'), false);
});
test('采购入库SN的计价快照优先于商品主数据默认值',async t=>{
  I.enable();const records=new Map(),ref={basis_id:null,async update(x){Object.assign(this,x);}};
  t.mock.method(M.SnLog,'findAll',async()=>[]);
  t.mock.method(M.InventoryFoundation,'findByPk',async key=>records.get(key));
  t.mock.method(M.InventoryFoundation,'create',async value=>{records.set(value.basis_id,value);return value;});
  t.mock.method(M.InventoryFoundationRef,'findByPk',async()=>ref);
  t.mock.method(M.Product,'findByPk',async()=>({name:'笔记本',gross_profit_cost_mode:'COMPANY_PRICE'}));
  t.mock.method(V,'resolveDocumentTaxBasis',async(o,ls)=>ls.map(l=>({...l,purchaseTaxBasis:{status:'confirmed',invoiceType:'专票13%'}})));
  await I.captureSn({sn_id:'PURCHASE-SN',sn_code:'SN',product_id:'P',store_id:'A',status:'in_stock',inbound_price:5450,gross_profit_use_standard_price:0},{transaction:tx});
  const basis=records.get(ref.basis_id);
  a.equal(basis.cost_mode,'PURCHASE_PRICE');
});
test('非SN库存增加不继承旧批次票种和成本；旧销售基础档案不被改写',async t=>{
  I.enable();const old={basis_id:'OLD',invoice_type:'收据',purchase_cost:20},ref={basis_id:'OLD',async update(x){Object.assign(this,x);}},created=[];
  t.mock.method(M.Product,'findByPk',async()=>({name:'配件',need_sn:0}));t.mock.method(M.ProductPrice,'findOne',async()=>({cost_price:50,standard_price:100}));t.mock.method(M.Location,'findByPk',async()=>({type:'normal_qty'}));
  t.mock.method(M.InventoryFoundationRef,'findByPk',async()=>ref);t.mock.method(M.InventoryFoundation,'findByPk',async key=>key==='OLD'?old:null);
  t.mock.method(M.InventoryFoundation,'create',async value=>{created.push(value);return value;});
  await I.captureInventory({inventory_id:1,product_id:'P',store_id:'A',location_id:'L',normal_qty:3},
    {transaction:tx,previousInventory:{normal_qty:1}});
  a.equal(created.length,1);a.equal(created[0].invoice_type,null);a.equal(created[0].purchase_cost,null);a.equal(created[0].status,'pending');a.notEqual(ref.basis_id,'OLD');a.equal(old.invoice_type,'收据');a.equal(old.purchase_cost,20);
  a.equal(Object.hasOwn(created[0], 'company_price'), false);
});
test('原业务确认的同周期成本和计价变更同步统一档案，票种不被数量或价格变动覆盖',async t=>{
  I.enable();const basis={basis_id:F.id('sn:S:original'),product_id:'P',invoice_type:'收据',status:'confirmed',purchase_cost:1000,company_price:2500,cost_mode:'PURCHASE_PRICE',revision:1,source_data:{},
    toJSON(){return {...this};},async update(x){Object.assign(this,x);}};
  t.mock.method(M.SnLog,'findAll',async()=>[]);t.mock.method(M.InventoryFoundation,'findByPk',async()=>basis);
  t.mock.method(M.InventoryFoundationRef,'findByPk',async()=>({async update(){}}));
  const logs=[];t.mock.method(M.BusinessActionLog,'create',async value=>logs.push(value));
  await I.captureSn({sn_id:'S',sn_code:'SN',product_id:'P',store_id:'A',status:'in_stock',inbound_price:2000,original_pickup_price:3000,gross_profit_use_standard_price:1},
    {transaction:tx,previousSn:{status:'in_stock',inbound_price:1000,original_pickup_price:2500,gross_profit_use_standard_price:0}});
  a.equal(basis.purchase_cost,2000);a.equal(basis.company_price,2500);a.equal(basis.cost_mode,'COMPANY_PRICE');a.equal(basis.invoice_type,'收据');a.equal(basis.revision,2);a.equal(logs[0].action,'sync_inventory_fact');
});

test('人工计价方式覆盖不被SN同步覆盖',async t=>{
  I.enable();const basis={basis_id:F.id('sn:S:original'),product_id:'P',cost_mode:'PURCHASE_PRICE',revision:3,source_data:{pricingModeOverride:true},toJSON(){return {...this};},async update(x){Object.assign(this,x);}};
  t.mock.method(M.SnLog,'findAll',async()=>[]);t.mock.method(M.InventoryFoundation,'findByPk',async()=>basis);
  t.mock.method(M.InventoryFoundationRef,'findByPk',async()=>({async update(){}}));
  await I.captureSn({sn_id:'S',sn_code:'SN',product_id:'P',store_id:'A',status:'in_stock',inbound_price:2000,gross_profit_use_standard_price:1},{transaction:tx,previousSn:{status:'in_stock',inbound_price:2000,gross_profit_use_standard_price:0}});
  a.equal(basis.cost_mode,'PURCHASE_PRICE');a.equal(basis.revision,3);
});

test('入库基础档案将明确零成本记为未税，并保留缺失成本', async t => {
  I.enable();
  const created = [];
  t.mock.method(M.SnLog, 'findAll', async () => []);
  t.mock.method(M.InventoryFoundation, 'findByPk', async () => null);
  t.mock.method(M.InventoryFoundation, 'create', async value => { created.push(value); return value; });
  t.mock.method(M.InventoryFoundationRef, 'findByPk', async () => null);
  t.mock.method(M.InventoryFoundationRef, 'create', async () => {});
  t.mock.method(M.Product, 'findByPk', async () => ({name: '配件', need_sn: 0}));
  t.mock.method(M.ProductPrice, 'findOne', async () => null);
  const receipt = {productId: 'P', unitCost: '0.00', zeroCostConfirmed: true, invoiceType: '专票13%'};
  const sn = {sn_id: 'S', product_id: 'P', store_id: 'A', status: 'in_stock'};
  await I.captureSn({...sn, inbound_price: '0.00'}, {transaction: tx, foundationReceipt: receipt});
  await I.captureSn({...sn, inbound_price: null}, {transaction: tx, foundationReceipt: {...receipt, unitCost: null}});
  const inventory = {inventory_id: 1, product_id: 'P', store_id: 'A', normal_qty: 1};
  await I.captureInventory(inventory, {transaction: tx, foundationReceipt: receipt});
  await I.captureInventory(inventory, {transaction: tx, foundationReceipt: {...receipt, costEstimated: true}});
  a.deepEqual(created.map(row => row.purchase_cost), [0, null, 0, null]);
  a.equal(created[0].invoice_type, '收据');
  a.equal(created[0].source_data.purchaseBasis.receipt.originalInvoiceType, '专票13%');
  a.equal(created[2].invoice_type, '收据');
});
