# 更新记录

## 2.0.0

- 删除主动重放拼多多包裹请求的逻辑。
- 删除 Cookie、Token、动态签名头捕获和存储。
- 新增 `http-response` 成功响应缓存。
- `40003` 或其他失败响应不覆盖上一次有效缓存。
- 新增 normalized/raw/status/clear 接口。
- 新增缓存年龄和 stale 标记。
- 去掉未经核实的 `#!loon_version` 声明。
- 修正 Loon 响应脚本与请求脚本各自的 `$done` 返回方式。
