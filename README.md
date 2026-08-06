# Loon 拼多多包裹 JSON 插件

这个插件根据提供的 HAR 请求实现：

- 自动拦截 `api.pinduoduo.com` 的其他请求，保存 Cookie、`accesstoken`、`pdduid` 和常用请求头。
- 当拼多多 App 自己请求包裹接口时，保存请求体及 `anti-token`、`rctk-sign` 等动态请求头模板。
- 访问一个自定义 URL 时，插件主动请求拼多多包裹接口，并直接向该 HTTP 请求返回 JSON。

## 文件

- `pdd-package.plugin`：Loon 插件配置。
- `pdd_package.js`：请求捕获和包裹查询脚本。

## 安装

1. 将这两个文件上传到同一个 GitHub 仓库。
2. 编辑 `pdd-package.plugin`，把下面的占位地址：

   ```text
   https://raw.githubusercontent.com/USER/REPO/main/pdd_package.js
   ```

   替换为你自己的 `pdd_package.js` Raw 地址。
3. 使用 `pdd-package.plugin` 的 Raw 地址导入 Loon。
4. 开启插件，启用 MitM，并确认 Loon 根证书已经安装和信任。
5. 打开拼多多 App，产生任意 `api.pinduoduo.com` 请求以保存 Cookie。
6. 建议进入一次“包裹/多多驿站”页面，让插件捕获完整包裹请求模板和动态签名头。

## 使用

在浏览器、快捷指令或其他 HTTP 客户端访问：

```text
https://api.pinduoduo.com/loon/packages
```

默认返回整理后的 JSON。

返回拼多多原始 JSON：

```text
https://api.pinduoduo.com/loon/packages?raw=1
```

查看当前捕获状态，不发起包裹查询：

```text
https://api.pinduoduo.com/loon/packages?status=1
```

状态接口只返回凭据是否存在，不会输出 Cookie 或 Token 的具体值。

## 默认 JSON 结构

```json
{
  "success": true,
  "error_code": "0",
  "error_msg": "成功",
  "fetched_at": "2026-08-06T09:00:00.000Z",
  "count": 1,
  "stations": [
    {
      "station_code": "A000000000",
      "station_name": "示例驿站",
      "address": "示例地址",
      "contact_phone": "13800000000",
      "packages": [
        {
          "order_sn": "订单号",
          "shipping_name": "快递公司",
          "tracking_number": "运单号",
          "pickup_code": "取件码 1-1-1001",
          "operation_time": "2026-08-06 10:30:00"
        }
      ]
    }
  ],
  "package_out_list": []
}
```

## 注意事项

- Cookie 并不一定足够。抓包请求还包含 `accesstoken`、安装标识和动态签名头，因此脚本会尽量保存完整请求模板。
- 动态签名可能过期。查询失败时，重新打开一次拼多多包裹页面即可刷新模板。
- 插件只在本机 Loon 的持久化存储中保存登录上下文，不会主动上传到第三方服务器。
- 不要把包含真实 Cookie、Token、手机号、运单号的日志或配置公开提交到仓库。
