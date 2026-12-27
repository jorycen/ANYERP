# 固定资产一期接口

前缀为 /api/v1/fixed-assets。全部请求校验登录、菜单 /fixed-assets、角色和归属门店。经销商及门店范围沿用当前账号授权。成本、附件、供应商、备注、历史和工作簿仅向财务、老板、管理员提供。店长可发起申请，店员只读本人在授权门店保管的资产。

| 请求 | 用途 |
| --- | --- |
| GET /options | 门店、分类、状态、员工和具体库位选项 |
| GET /list | page 从 1 开始，每页 20 件。按 storeId、siteId、kind、status、category、keyword、pending=1、deleted=1 筛选。group 可取 store、site、place、category、status、kind |
| GET /:code/history | 当前有权访问的资产事件，按新到旧排列，保留当时快照 |
| POST /create | 必填 name、kind、category、storeId、status、bought、cost。可选 siteId、place、keeperId、sn、model、supplier、remark、files |
| POST /:code/change | 必填 revision、action。编辑提交完整字段且不能变更归属。调拨提交新 storeId、siteId、place、keeperId。申请附 type（调拨或报废）。除编辑外均须 reason。报废、退回、删除无需重复提交档案 |
| GET /template | 下载批量建档模板及当前可选项 |
| POST /import | multipart 文件字段 file，xlsx 格式，最多 3 MB、500 行，整批事务，仅新增。重复导入同一表会重复建档 |
| GET /export | 与列表同条件全量导出，不按 page 截断 |

一件一行。原值为人民币元，最多两位小数。购入日期为 YYYY-MM-DD，事件时间按系统北京时间输出。汇总含筛选范围内已报废记录，已删除记录默认排除。无折旧、税额或净值计算。无金额权限时不返回金额。存放点为现有授权门店或仓库，门店下库位用 place 记录。首次启动迁移创建 T_FIXED_ASSET 和 T_FIXED_ASSET_EVENT 并初始化菜单，重复启动不重置角色授权。
