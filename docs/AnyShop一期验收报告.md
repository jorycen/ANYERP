# AnyShop 一期开发与验收报告

2026-12-12　交付状态为本地实现完成，未部署、未推送、未发布小程序。

## 结论

本地运行 41 项测试，通过 41，失败 0，跳过 0。包括 21 项商城专项和 20 项现有会员与权益相关回归。Web 生产构建、无头 Chrome 页面检查和两个小程序模板样式编译通过。尚不具备生产上线验收结论。

| 阶段 | 本地交付 | 验收方式 |
| --- | --- | --- |
| 1 数据及 API | backend/src/modules/shop 的模型、目录、订单、推荐和路由，接入客户运营服务 | 同一套 Sequelize 模型连接 SQLite 内存数据库，重复建表保留配置和订单。未在云数据库执行迁移 |
| 2 Web | /shop 商城管理、/customer-ops/referrals 推荐管理、系统用户编辑中的企业微信码，部署资源在 backend/public | Vite 生产构建通过。Chrome 使用拦截的接口响应检查商品编辑框、分类、设置、订单确认请求和推荐规则，无 Vue 运行时错误 |
| 3 AnyShop | 首页、分类、购物车、我的、详情、确认订单、地址、订单、推荐共 9 页 | 路由文件、脚本语法、WXML 和 WXSS 编译通过。模拟 wx 接口，实际页面脚本调用 Koa 和内存数据库 |
| 4 推荐 | 核验手机号后接受邀请，销售归档计奖、退货冲回、员工只记录推广 | 测试多个分享人、跨入口去重、奖励比例和上限、旧客、员工、部分及全额退货 |
| 5 会员中心 | member 首页增加邀请好友入口、邀请记录、成交及积分流水，未增加商城入口 | 10 个路由页面脚本检查、模板及样式编译通过。模拟两个 AppID 同一 UnionID，核对下单人与会员身份 |
| 6 联调 | 真实 Koa 路由、响应包装、权限校验、事务和页面调用 | 隔离测试覆盖匿名、登录、管理员、受限用户、跨会员数据隔离和重复调用。目标 MySQL 和真机见下文 |

## 重点验收记录

以下为隔离测试样本，不是经营数据。

- 两规格商品，单价 10.10 元、数量 2，后台报价 20.20 元。重复请求返回同一单号，预占 2 件。库存不足、价格被修改、负数数量、未确认收货资料用途、无效自提门店均拒绝。多行订单后一行校验失败，前一行库存回滚。
- 取消和超时释放，重复扫描不重复释放。确认后清除截止时间，完成后只消耗商城库存。下架商品不再公开。询价商品隐藏价格，拒绝加购和直接下单。
- 下单人与收货档案分离。其他会员看不到订单，也不能删除别人的地址。匿名点击可记录订单来源，单独点击或填写手机号不会触发积分奖励。
- 实际 AnyShop 页面脚本走商品展示、分享、加购、报价、提交、查询。与管理员订单 API 对照，订单总额与收货号码一致。会员邀请页面的会员编号与同一测试微信身份的下单人一致。
- 推荐奖励样本首次销售获得 200 积分，重复回调或第二笔销售不重复发放。退一半保留 100 分，全退后恢复资格，再次成交可重新计奖。验证已领消费积分时购买人和推荐人同步冲回，重复退款回调不重复扣分。
- 最后接受的有效关系按原始点击时间排序，较早的邀请晚接受也不能覆盖较新点击。自荐被拒绝。测试过期、北京时间跨月、33 分封顶及员工停用后二维码回退。
- 管理员设置和商品编辑使用版本号防止旧页面覆盖新值。管理员限老板或覆盖所有有效门店的 admin，普通员工和门店受限管理员无法读取公司商城订单。
- 构建输出有大文件体积提示，非阻断。保留了原 public 目录历史资源，不应将全部未跟踪资源视为本次改动。未改 sdxcx。

## 操作与默认值

1. 管理后台进入商城管理，在分类与标签里输入名称并回车，保存后添加商品。通过现有 ERP 商品搜索选择各个配置，每个 ERP 商品只关联一个商城规格，维护售价、划线价、总库存、图片、配置和卖点。上架须有主图。推荐商品优先，再按排序升序。
2. 首页装修上传轮播图。商城设置上传公司客服码、设置自提门店和购买须知。预占初始值 60 分钟，可调整，后台约每 30 秒扫描一次，扫描有延迟。已联系仍会到期，已确认停止到期。订单展开后可看收货信息和跟进记录。
3. 在用户编辑中上传企业微信二维码，上传后独立保存。员工识别可登记会员编号，或匹配已验证的员工手机号。未识别的账号按普通会员处理，上线前应完成员工关联。员工二维码缺失或员工停用回退公司客服。
4. 推荐管理中设置有效期、比例和上限。默认 30 天、100%、每人自然月不限额。按北京时间月份统计净奖励，积分向下取整。扣回按原计奖规则和剩余商品计算。每个被推荐购机手机号仅一次有效奖励，全退恢复资格。手机号变更、号码复用等身份争议需人工核实。
5. 用户可自由浏览，提交订单时勾选信息使用说明。下单创建或匹配收货档案，微信验证后优先关联已验证会员。建档不等于获得对应微信登录权限。既有消费积分仍按原会员领取流程，推荐奖励由有效 ERP 归档触发。仅已配置积分规则、符合计分条件的销售可形成推荐积分。
6. 不含在线支付、自动生成销售单、ERP 实物库存扣减、现金佣金或多级分销。独立商城订单由工作人员线下跟进。会员中心只分享自身页面。

## API 和数据

消费者前缀为 /api/v1/customer，管理端前缀为 /api/v1/customer-ops。正常响应沿用 code、message、data。列表页码从 1 开始，每页 20 条，返回 list 与 total。服务端报价和订单应付金额使用元字符串，内部库存按件、金额按分。日期按系统北京时间响应。

| 范围 | 路由 | 输入与结果 |
| --- | --- | --- |
| 原接口兼容扩展 | POST /auth/wechat、/member/phone | code，商城传 shop=true，会员端原调用保留。微信身份由服务端校验 |
| 直接复用 | GET /api/v1/product/search、POST /api/v1/storage/upload | ERP 搜索 keyword、page、pageSize，使用 data.list。上传 file 和 category，保存 fileId，按需签名 |
| 公开商城 | GET /shop/home、/shop/catalog，POST /shop/visit | visit 获取客服码与展示配置。商品支持 id、q、category、page，分享落地使用 link 和可选 goods 换取 visit |
| 登录会员 | GET /shop/share、/shop/referrals，POST /shop/accept | 分享传 goods，邀请页返回 key、邀请和成交统计，kind=visit 查询邀请。接受传 visit，需要已验证手机 |
| 登录会员 | GET、POST /shop/cart，POST /shop/quote、/shop/order | 购物车 sku、qty、add。报价传 lines，提交带 sku、qty、price、姓名 name、phone、address 或 store、consent、remark、cart、visit 及 Idempotency-Key，返回 id 和 state |
| 登录会员 | GET /shop/orders、/shop/addresses，POST /shop/address | 仅当前账号的订单与地址。新增地址传 name、phone、address，删除传 remove |
| 公司管理 | GET /shop/overview，GET、POST /shop/config、/shop/goods | 在售与订单状态计数、配置及多规格商品。修改携带 version，按发布状态控制展示 |
| 公司管理 | GET /shop/orders、/shop/referrals，POST /shop/state，GET、POST /shop/qr | 订单按 q 完整手机号或单号及 state 查询。跟进传 id、state、note。推荐按 kind 区分 visit、credit、staff。二维码传 staff、member、image |

数据层新增 T_SHOP_ 前缀的 CONFIG、GOODS、SKU、ORDER、BASKET、ADDRESS、CONTACT、QR、LINK、VISIT、CREDIT 共 11 张表。启用客户运营后，应用启动通过 models.migrate 创建缺表并初始化缺失的配置，不使用 force 或 alter，不重算历史销售。沿用现有会员账号、积分规则、流水、销售归档和退货事务。商城订单不会触发 ERP 销售入账。

## 复验

在 ANY-ERP/backend 下使用本次验收环境 Node 24。测试文件通过 node:sqlite 运行隔离 SQL，无需云数据库。跨端脚本用例需同级 AnyShop 和 member 目录。

```powershell
node --test --test-reporter=spec test/anyShop.test.js test/customerPhoneAuthorization.test.js test/customerPendingPoints.test.js test/customerPointMath.test.js test/memberCenterPolicy.test.js test/rewardProducts.test.js test/rewardClients.test.js ../../member/test/*.test.cjs
```

在 ANY-ERP/frontend/web 下运行 npm.cmd run build -- --outDir ../../backend/public --emptyOutDir=false。浏览器验收脚本为 backend/scripts/verify-anyshop-web.cjs，需可解析 playwright-core 及本地 Chrome，可用 CHROME_PATH 指定浏览器。本次测试工具安装在 backend/node_modules/.shop-check/node_modules，非线上依赖。小程序模板使用 miniprogram-compiler 对两端执行 wxmlToJs 和 wxssToJs，未替代微信开发者工具真机验收。

## 上线前未验证项

- 目标 MySQL 需先在隔离预发布库确认建表权限、唯一键、并发抢最后一件、同一手机号并发归档、事务死锁与多实例超时释放，核对退货后双方积分流水。未连接生产库执行这些操作。
- 服务端需启用 CUSTOMER_OPS_ENABLED=true 并配置现有会员应用 CUSTOMER_WECHAT_APPID、CUSTOMER_WECHAT_SECRET、CUSTOMER_TOKEN_SECRET，以及独立 SHOP_WECHAT_APPID、SHOP_WECHAT_SECRET。AppID 来自项目配置。密钥仅存服务端。
- 两端现有 API 基址为 https://jorycen.fun/api/v1/customer。Web 沿用原环境配置。核对两入口指向同一后端实例及数据库，微信合法域名、隐私授权、两 AppID 的共同 UnionID 和单向跳转能力均需真机确认。没有相同 UnionID 时不会仅凭手填手机号合并微信账号。
- 需在预发布环境验证云存储 shop 目录权限、上传和图片签名，配置公司二维码及员工二维码。使用真实测试微信号验证扫码、转发、手机号授权、归档和退货闭环。当前未提供公司二维码，未写入替代图片。
- 未发布或推送。上线时先部署后台与 Web 并确认客户运营健康，再分别预览和发布两个小程序。若版本有问题，先下架或关闭入口，保留订单及积分流水，应先核对未处理订单和退货，再回退应用版本，不清空业务表。
