const {pnKey,available,sites,virtual}=require('../purchase/externalStock');
const {isService}=require('../sales/purchaseVat');
function parse(v) {
  if (typeof v!=='string') return v;
  try { return JSON.parse(v); } catch { return null; }
}
function statusAtSubmission(row) {
  if (!row || !row.pn || !row.requestId) return 'unknown';
  if (row.snapshot!=null) {
    if (!Array.isArray(parse(row.snapshot))) return 'unknown';
    const found=parse(row.snapshot).filter(x=>String(x.itemId)===String(row.requestItem) && x.pn===row.pn);
    if (found.length===1 && ['withStock','withoutStock'].includes(found[0].state)) return found[0].state;
    return 'unknown';
  }
  if (Number(row.present)>0) return 'withStock';
  return Number(row.population)>0 && Number(row.uncertain)===0 ? 'withoutStock':'unknown';
}

// Never use today's changed stock as evidence. An unchanged serial can prove availability.
// Absence requires every known serial to be accounted for, including prior sales and re-entry.
async function evidence(select,requestItems) {
  if (!requestItems.length) return new Map();
  const rows=await select(`SELECT i.ITEM_ID requestItem,i.REQUEST_ID requestId,
    UPPER(TRIM(COALESCE(NULLIF(TRIM(i.PN_CODE),''),i.MANUFACTURER_CODE))) pn,
    (SELECT JSON_EXTRACT(a.DETAIL_JSON,'$.externalStock') FROM T_BUSINESS_ACTION_LOG a
      WHERE a.BUSINESS_ID=r.REQUEST_ID AND a.BUSINESS_TYPE='purchase_request' AND a.ACTION='submitted'
      ORDER BY a.CREATE_TIME DESC LIMIT 1) snapshot
    FROM T_PURCHASE_REQUEST_ITEM i JOIN T_PURCHASE_REQUEST r ON r.REQUEST_ID=i.REQUEST_ID
    WHERE i.ITEM_ID IN (:ids) AND r.SUBMIT_TIME IS NOT NULL AND r.STATUS='approved'`,{ids:requestItems});
  const missing=rows.filter(r=>r.snapshot==null && r.pn).map(r=>r.requestItem);
  if (missing.length) {
    const facts=await select(`SELECT i.ITEM_ID requestItem,COUNT(n.SN_ID) population,
      MAX(CASE WHEN n.UPDATE_TIME<r.SUBMIT_TIME AND n.INBOUND_TIME<r.SUBMIT_TIME AND
          l.UPDATE_TIME<r.SUBMIT_TIME AND s.UPDATE_TIME<r.SUBMIT_TIME AND ${available}
          AND NOT EXISTS(SELECT 1 FROM T_SN_LOG g WHERE g.SN_ID=n.SN_ID AND g.CREATE_TIME>=r.SUBMIT_TIME)
        THEN 1 ELSE 0 END) present,
      SUM(CASE WHEN n.IS_DELETED=1 OR n.ORIGINAL_INBOUND_TIME IS NULL THEN 1
        WHEN n.ORIGINAL_INBOUND_TIME>r.SUBMIT_TIME AND n.CREATE_TIME>r.SUBMIT_TIME
          AND NOT EXISTS(SELECT 1 FROM T_SN_LOG g WHERE g.SN_ID=n.SN_ID AND g.CREATE_TIME<=r.SUBMIT_TIME) THEN 0
        WHEN n.STATUS IN ('sold','out_stock') AND n.UPDATE_TIME<r.SUBMIT_TIME THEN 0
        WHEN n.UPDATE_TIME<r.SUBMIT_TIME AND n.INVENTORY_TYPE IN ('demo_qty','rental_demo_qty','pending_qty','display_qty','unsellable_qty')
          AND NOT EXISTS(SELECT 1 FROM T_SN_LOG g WHERE g.SN_ID=n.SN_ID AND g.CREATE_TIME>=r.SUBMIT_TIME) THEN 0
        ELSE 1 END) uncertain
      FROM T_PURCHASE_REQUEST_ITEM i JOIN T_PURCHASE_REQUEST r ON r.REQUEST_ID=i.REQUEST_ID
      JOIN T_PRODUCT p ON p.PRODUCT_ID=i.PRODUCT_ID AND p.NEED_SN=1
      JOIN T_PRODUCT_SN n ON n.PN_CODE=COALESCE(NULLIF(TRIM(i.PN_CODE),''),i.MANUFACTURER_CODE)
      ${sites('n')}
      WHERE i.ITEM_ID IN (:ids) GROUP BY i.ITEM_ID`,{ids:missing,virtual});
    const history=new Map(facts.map(f=>[String(f.requestItem),f]));
    for (const row of rows) Object.assign(row,history.get(String(row.requestItem)));
  }
  return new Map(rows.map(r=>[String(r.requestItem),r]));
}

async function load(select,ids) {
  if (!ids.length) return new Map();
  const data=await select(`SELECT i.ITEM_ID id,i.SN_ID sn,i.PN_CODE pn,p.CATEGORY category,p.NAME name,
    g.PRODUCT_PRICING_DETAILS details FROM T_ORDER_ITEM i JOIN T_PRODUCT p ON p.PRODUCT_ID=i.PRODUCT_ID
    LEFT JOIN T_ORDER_GROSS_PROFIT g ON g.ORDER_ID=i.ORDER_ID AND g.SNAPSHOT_STATUS='final'
    WHERE i.ITEM_ID IN (:ids)`,{ids});
  const result=new Map(), pending=new Map(), receiptIds=new Set();
  for (const row of data) {
    const id=String(row.id), pn=pnKey(row.pn);
    const lines=parse(row.details);
    const line=Array.isArray(lines) && lines.find(l=>String(l.itemId??l.item_id)===id);
    if (isService({category:row.category,productName:row.name,pnCode:pn,salesCostPolicy:line?.salesCostPolicy}) || /^(ANY-FW-|ANY-CL$)/.test(pn)) {
      result.set(id,'service'); continue;
    }
    if (line?.costModeSnapshot==='COMPANY_PRICE' || line?.isCompanyPriced===true) {
      result.set(id,'owned');continue;
    }
    result.set(id,'unknown');
    if (!pn || !(line?.costModeSnapshot==='PURCHASE_PRICE' || line?.isCompanyPriced===false)) continue;
    const layers=line.purchaseTaxBasis?.layers||[];
    const origins=[...new Set(layers.map(l=>l.origin))];
    const match=!row.sn && origins.length===1 && /^purchase:([^:]+):(\d+)$/.exec(origins[0]);
    if (match) receiptIds.add(match[2]);
    if (row.sn || match) pending.set(id,{pn,sn:row.sn,match});
  }
  if (!pending.size) return result;
  const snIds=[...pending].filter(([,r])=>r.sn).map(([id])=>id);
  const links=snIds.length ? await select(`SELECT i.ITEM_ID id,x.PURCHASE_REQUEST_ITEM_ID requestItem,
      b.RECEIVE_TIME received
    FROM T_ORDER_ITEM i JOIN T_ORDER o ON o.ORDER_ID=i.ORDER_ID
    JOIN T_INBOUND_ITEM_SN z ON z.SN_ID=i.SN_ID AND z.PRODUCT_ID=i.PRODUCT_ID
    JOIN T_INBOUND_ITEM x ON x.ITEM_ID=z.INBOUND_ITEM_ID AND x.INBOUND_ID=z.INBOUND_ID
    JOIN T_INBOUND b ON b.INBOUND_ID=x.INBOUND_ID AND b.SOURCE_TYPE='purchase' AND b.STATUS='completed'
    WHERE i.ITEM_ID IN (:ids) AND b.RECEIVE_TIME<=o.ARCHIVE_TIME ORDER BY b.RECEIVE_TIME DESC`,{ids:snIds}) : [];
  const receipts=receiptIds.size ? await select(`SELECT x.ITEM_ID id,x.PURCHASE_REQUEST_ITEM_ID requestItem,b.PURCHASE_REQUEST_ID requestId
    FROM T_INBOUND_ITEM x JOIN T_INBOUND b ON b.INBOUND_ID=x.INBOUND_ID
    WHERE x.ITEM_ID IN (:ids) AND b.SOURCE_TYPE='purchase' AND b.STATUS='completed'`,{ids:[...receiptIds]}) : [];
  for (const [id,r] of pending) {
    if (r.sn) {
      const candidates=links.filter(l=>String(l.id)===id);
      if (candidates.length && String(candidates[0].received)!==String(candidates[1]?.received)) r.requestItem=candidates[0].requestItem;
    } else r.requestItem=receipts.find(l=>String(l.id)===r.match[2] && l.requestId===r.match[1])?.requestItem;
  }
  const facts=await evidence(select,[...new Set([...pending.values()].map(r=>r.requestItem).filter(Boolean))]);
  for(const [id,r] of pending) {
    const f=facts.get(String(r.requestItem));
    if (f && f.pn===r.pn) result.set(id,statusAtSubmission(f));
  }
  return result;
}

const focusRoots=new Set(['手机','笔记本','台机','平板']);
function tracksWithStock(path) {
  return focusRoots.has(String(path||'').split('/')[0].trim());
}
function summarize(rows) {
  const groups=new Map();
  const empty=path=>({path,net:0,withNet:0,withUnknown:0,withApplicable:false,withStock:0,withoutStock:0,unknown:0});
  const total=empty('全部实物');
  for (const row of rows) for(const sale of row.sales) {
    if (sale.stockState==='service') continue;
    const parts=row.path.split('/').filter(Boolean);
    const path=parts.length<4 ? row.path+' · 四级分类待补' : parts.slice(0,4).join('/');
    if (!groups.has(path)) groups.set(path,empty(path));
    const focus=tracksWithStock(row.path);
    const qty=Number(sale.quantity);
    for (const g of [total,groups.get(path)]) {
      if (focus) g.withApplicable=true;
      if (!Number.isFinite(qty) || sale.quantity==null) {
        g.incomplete=true;
        if (focus) g.withIncomplete=true;
        continue;
      }
      g.net+=qty;
      if (focus) g.withNet+=qty;
      if (sale.stockState==='withStock') {
        if (focus) g.withStock+=qty;
      } else if (sale.stockState==='withoutStock') g.withoutStock+=qty;
      else if (sale.stockState!=='owned') {
        g.unknown+=Math.abs(qty);
        if (focus) g.withUnknown+=Math.abs(qty);
      }
    }
  }
  function rates(g) {
    const rate=(n,net,pending)=>net>0 && !pending ? Math.round(1000*n/net)/10:null;
    return {...g,withRate:rate(g.withStock,g.withNet,g.withIncomplete||g.withUnknown),
      withoutRate:rate(g.withoutStock,g.net,g.incomplete||g.unknown)};
  }
  return {...rates(total),categories:[...groups.values()].map(rates).sort((a,b)=>b.net-a.net)};
}
module.exports={tracksWithStock,load,summarize,statusAtSubmission,evidence};
