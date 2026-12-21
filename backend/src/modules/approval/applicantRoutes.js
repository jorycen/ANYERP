// Compatibility defaults for the verified purchase definition only. An explicit [] disables them.
function configFor(flow, config) {
  if (flow.flow_code !== 'purchase_request' || flow.business_type !== 'purchase_request' ||
      flow.definition_id !== '962f09b34b8c44938f6c400c706751d1' || Number(flow.version)!==3 ||
      config.applicantRoutes !== undefined) return config;
  return {...config, applicantRoutes:[
    {applicantId:19,firstIds:[9,18],finalId:3},
    {applicantId:47,firstIds:[],finalId:3}
  ]};
}
function validate(routes) {
  if (!Array.isArray(routes)) throw Error('发起人路径格式错误');
  const seen=new Set();
  return routes.map(r=>{
    if (!Array.isArray(r?.firstIds)) throw Error('请选择初审人员或留空');
    const ids=[r.applicantId,r.finalId,...r.firstIds];
    if (ids.some(x=>!['string','number'].includes(typeof x)||!Number.isSafeInteger(Number(x))||Number(x)<=0))
      throw Error('请选择有效的发起人和审批人');
    const [applicantId,finalId,...firstIds]=ids.map(Number);
    if (seen.has(applicantId) || new Set(ids.map(Number)).size!==ids.length)
      throw Error('发起人不能重复，发起人、初审和终审人员不能相同');
    seen.add(applicantId);
    return {applicantId,firstIds,finalId};
  });
}
function select(config,staffId) {
  const route=config.applicantRoutes?.find(r=>r.applicantId===Number(staffId));
  if (!route) return {nodes:config.nodes};
  const fixed=staffId=>({type:'fixed_user',staffId,scope:'subject_store'});
  const nodes=[];
  if (route.firstIds.length) nodes.push({name:'采购初审',signMode:'or',approvers:route.firstIds.map(fixed)});
  nodes.push({name:'采购终审',signMode:'serial',approvers:[fixed(route.finalId)]});
  return {nodes,routeApplicantId:route.applicantId};
}
module.exports={configFor,validate,select};
