# HAR 分析结论（脱敏）

抓包中的目标接口：

- 方法：`POST`
- 主机：`api.pinduoduo.com`
- 路径：`/api/express_trackbox/station/package`
- 查询参数：`pdduid`
- 请求体包括 `entry_source`、`dynamic_qrcode`、`install_token`、`dp_source`

成功请求除了 Cookie 和 `accesstoken`，还包含动态校验相关请求头：

- `anti-token`
- `rctk`
- `rctk-sign`
- `p-proc-time`
- `x-b3-ptracer`
- `x-yak-llt`

其中 `rctk` 包含时间戳与随机 nonce，`rctk-sign` 与该上下文绑定。旧版保存请求模板并重放会使用过期签名，因此服务端可能返回 `error_code=40003`。

v2 改为拦截真实成功响应：

1. 拼多多 App 正常生成签名并请求目标接口。
2. Loon `http-response` 脚本读取并缓存响应 JSON。
3. 自定义 `http-request` 入口直接返回缓存，不再次访问目标接口。

交付文件不包含 HAR 中的真实 Cookie、Token、手机号、地址、订单号、运单号或取件码。
