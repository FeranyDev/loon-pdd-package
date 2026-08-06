# HAR 请求摘要

提供的 HAR 中包含一条包裹查询请求：

- 方法：`POST`
- 主机：`api.pinduoduo.com`
- 路径：`/api/express_trackbox/station/package`
- 查询参数：`pdduid`
- 请求体字段：
  - `entry_source`
  - `dynamic_qrcode`
  - `install_token`
  - `dp_source`
- 主要身份上下文：
  - `Cookie`
  - `accesstoken`
  - `pdduid`
- 抓包中还存在动态校验相关请求头：
  - `anti-token`
  - `rctk`
  - `rctk-sign`
  - `p-proc-time`
  - `x-b3-ptracer`

为避免泄露账户信息，本项目文件没有写入 HAR 中的真实 Cookie、Token、手机号、订单号、运单号和地址。
