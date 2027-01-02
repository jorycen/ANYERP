const { QueryTypes } = require('sequelize');
const { EXCLUDED_REPORT_REGION } = require('../../utils/reportStoreScope');
const pnKey=value=>String(value||'').trim().toUpperCase();
const usable = `s.IS_DELETED=0 AND s.STATUS=1 AND l.STATUS=1 AND l.IS_SELLABLE=1
 AND l.TYPE IN ('normal','normal_qty') AND NOT EXISTS
 (SELECT 1 FROM T_REGION r WHERE r.REGION_ID=s.REGION_ID AND r.NAME=:virtual)`;
const available = `n.IS_DELETED=0 AND n.STATUS='in_stock' AND n.INVENTORY_TYPE='normal_qty' AND ${usable}`;
const sites = (alias)=>`LEFT JOIN T_STORE s ON s.STORE_ID=${alias}.STORE_ID
 LEFT JOIN T_LOCATION l ON l.STORE_ID=s.STORE_ID AND l.LOCATION_ID=${alias}.LOCATION_ID`;

// Only company-wide availability is returned. No location, staff or serial numbers leave the query.
async function snapshot(requestId,transaction) {
  const {sequelize}=require('../../models');
  const select=(sql,params)=>sequelize.query(sql,{transaction,type:QueryTypes.SELECT,replacements:{...params,virtual:EXCLUDED_REPORT_REGION}});
  const items=await select(`SELECT ITEM_ID id, UPPER(TRIM(COALESCE(NULLIF(TRIM(PN_CODE),''),MANUFACTURER_CODE))) pn
    FROM T_PURCHASE_REQUEST_ITEM WHERE REQUEST_ID=:requestId AND GROSS_PROFIT_COST_MODE='PURCHASE_PRICE'`,{requestId});
  const pns=[...new Set(items.map(i=>i.pn).filter(Boolean))];
  if (!pns.length) return [];
  const rows=await select(`SELECT UPPER(TRIM(n.PN_CODE)) pn, MAX(CASE WHEN ${available} THEN 1 ELSE 0 END) present
    FROM T_PRODUCT_SN n ${sites('n')} WHERE n.PN_CODE IN (:pns) GROUP BY UPPER(TRIM(n.PN_CODE))
    UNION ALL
    SELECT UPPER(TRIM(p.PN_CODE)), IF(COUNT(DISTINCT other.PN_CODE)=1,1,NULL)
    FROM T_PRODUCT_PN p JOIN T_PRODUCT t ON t.PRODUCT_ID=p.PRODUCT_ID AND t.NEED_SN=0
    JOIN T_PRODUCT_PN other ON other.PRODUCT_ID=p.PRODUCT_ID AND other.IS_DELETED=0
    JOIN T_INVENTORY v ON v.PRODUCT_ID=p.PRODUCT_ID ${sites('v')}
    WHERE p.IS_DELETED=0 AND p.PN_CODE IN (:pns) AND ${usable}
    AND (v.NORMAL_QTY>0 OR COALESCE(v.REGULAR_QTY,0)+COALESCE(v.SUBSIDY_QTY,0)+COALESCE(v.SECOND_QTY,0)>0)
    GROUP BY p.PRODUCT_ID,UPPER(TRIM(p.PN_CODE))`,{pns});
  return items.filter(i=>i.pn).map(i=>{
    const hits=rows.filter(r=>r.pn===i.pn);
    return {itemId:i.id,pn:i.pn,state:hits.some(r=>Number(r.present)===1)?'withStock':
      hits.some(r=>r.present==null)?'unknown':'withoutStock'};
  });
}
module.exports={snapshot,pnKey,available,sites,virtual:EXCLUDED_REPORT_REGION};
