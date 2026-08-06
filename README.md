# Loon 拼多多包裹 JSON 缓存插件 v2

## 为什么改成响应缓存

拼多多包裹接口除了 Cookie 和 `accesstoken`，还使用带时间戳、随机数和签名的动态请求头，例如 `anti-token`、`rctk`、`rctk-sign`。保存这些头后再次重放，很容易返回：

```json
{"error_code":40003,"error_msg":""}
```

v2 不再主动请求拼多多接口。拼多多 App 负责生成有效签名并发出真实请求，Loon 只捕获成功响应并缓存 JSON。

## 文件

- `pdd-package.plugin`：Loon 插件配置。
- `pdd_package.js`：响应捕获和缓存 JSON 接口。
- `HAR_ANALYSIS.md`：脱敏后的抓包结论。

## 安装

1. 将 `pdd-package.plugin` 和 `pdd_package.js` 上传到同一个 GitHub 仓库。
2. 编辑 `pdd-package.plugin`，把两处：

   ```text
   https://raw.githubusercontent.com/USER/REPO/main/pdd_package.js
   ```

   替换成实际的 `pdd_package.js` Raw 地址。
3. 使用 `pdd-package.plugin` 的 Raw 地址导入 Loon。
4. 开启插件和 MitM，并确认 Loon 根证书已安装、信任。
5. 打开拼多多 App 的“包裹”或“多多驿站”页面，等页面正常显示一次。

插件没有填写 `#!loon_version`，避免用未经确认的正式版或 TestFlight build 限制导入。脚本只使用当前官方文档仍支持的 `http-response`、`http-request`、`$persistentStore` 和 `$done` 接口。

## 使用

默认返回整理后的 JSON：

```text
https://api.pinduoduo.com/loon/packages
```

强制返回整理后的 JSON：

```text
https://api.pinduoduo.com/loon/packages?format=normalized
```

返回拼多多原始响应 JSON：

```text
https://api.pinduoduo.com/loon/packages?format=raw
```

兼容旧参数：

```text
https://api.pinduoduo.com/loon/packages?raw=1
```

查看缓存状态、缓存年龄、最近一次上游错误和当前 Loon 运行版本信息：

```text
https://api.pinduoduo.com/loon/packages?status=1
```

清除缓存：

```text
https://api.pinduoduo.com/loon/packages?clear=1
```

## 返回逻辑

- 包裹接口成功且 `success=true`、`error_code=0` 时更新缓存。
- `40003`、非 2xx 或无效 JSON 不会覆盖上一次成功缓存。
- 默认超过 60 分钟后返回中的 `cache.stale` 会变为 `true`，但仍返回缓存。
- 可在插件参数中把过期提示设为 `0`，表示永不标记过期。
- 只有首次成功缓存或包裹内容发生变化时才发送通知。

## 隐私

插件本地缓存包裹响应，其中可能包含手机号、地址、订单号、运单号和取件码。插件不会保存 Cookie、`accesstoken`、`anti-token`、`rctk`、`rctk-sign`，也不会主动上传数据。

不要公开分享 Loon 持久化存储、真实接口响应或未脱敏日志。
