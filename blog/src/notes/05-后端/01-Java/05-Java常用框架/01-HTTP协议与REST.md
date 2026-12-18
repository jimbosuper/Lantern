---
title: "HTTP协议与REST"
category: "05-后端"
---

# HTTP协议与REST

> 本篇介绍 HTTP 请求响应结构、方法语义、状态码、缓存、HTTPS 与 REST 资源设计，覆盖从调试到接口契约设计的完整流程。
>
> 学习后能独立设计清晰一致的 REST API，正确使用状态码、幂等与分页，并排查超时、缓存、跨域和代理链路问题。

## 一、概述

HTTP 是无状态的请求-响应应用层协议；REST 是一套围绕资源、统一接口与无状态交互的 API 设计风格。

![HTTP 与 REST 技术全景](./assets/01-HTTP协议与REST/01-技术全景.svg)

| 范围 | 内容 |
|---|---|
| 报文结构 | 请求行/状态行、Header、Body、URL 查询参数 |
| 方法语义 | GET 查询、POST 创建/动作、PUT 替换、PATCH 局部更新、DELETE 删除 |
| 状态码 | 2xx 成功、3xx 重定向、4xx 调用方问题、5xx 服务端问题 |
| REST 设计 | 资源命名、层级、分页过滤、版本兼容、幂等 |
| 安全与性能 | HTTPS、认证头、缓存头、超时重试、代理头 |

核心判断：**HTTP 接口是契约：方法、状态码、字段、错误结构与幂等语义必须明确且稳定。**

### 1.2 核心概念

| 概念 | 说明 |
|---|---|
| URL | 资源定位：协议 + 主机 + 路径 + 查询参数 |
| Header | 元数据：`Content-Type`、`Authorization`、`Cache-Control` |
| Body | 请求/响应负载，常用 JSON |
| 幂等 | 同一请求执行多次结果相同，支持安全重试 |
| 无状态 | 每次请求携带足够上下文，服务端不依赖会话内存 |
| REST | 资源导向、HTTP 方法语义、统一错误表示 |

## 二、环境配置

调试工具：

```bash
# curl 查看完整请求与响应头
curl -i https://api.example.com/v1/orders/ORD-1

# 带认证与 JSON 请求体
curl -X POST https://api.example.com/v1/orders \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: 9f1c2a" \
  -d '{"customerId":"C-1","items":[{"skuId":"SKU-1","quantity":2}]}'
```

## 三、快速开始

### 3.1 请求与响应

```http
GET /v1/orders/ORD-1 HTTP/1.1
Host: api.example.com
Accept: application/json
Authorization: Bearer <token>
```

```http
HTTP/1.1 200 OK
Content-Type: application/json; charset=utf-8
Cache-Control: no-store

{
  "orderId": "ORD-1",
  "status": "PAID",
  "amountCents": 19900
}
```

### 3.2 请求生命周期

![HTTP 请求生命周期](./assets/01-HTTP协议与REST/02-请求生命周期.svg)

客户端 → DNS/TLS → 反向代理/网关 → 应用路由 → 业务处理 → 数据库/依赖 → 响应。排障时按链路检查连接、TLS、代理头、超时与日志 requestId。

## 四、核心知识

### 4.1 方法与状态码语义

| 方法 | 语义 | 幂等 | 成功状态码 |
|---|---|---|---|
| GET | 查询资源，不改变状态 | 是 | 200 |
| POST | 创建资源或执行动作 | 否（可加幂等键） | 201 / 202 / 200 |
| PUT | 全量替换资源 | 是 | 200 / 204 |
| PATCH | 局部更新 | 视实现 | 200 / 204 |
| DELETE | 删除资源 | 是 | 204 / 200 |

状态码选择：

- `400` 参数错误、`401` 未认证、`403` 无权限、`404` 不存在、`409` 冲突、`422` 业务校验失败；
- `429` 限流，带 `Retry-After`；
- `500` 未知服务端错误，`502` 上游响应错误，`503` 暂时不可用，`504` 上游超时；
- 不要所有错误都返回 `200` 并在 body 写业务错误码，也不所有错误都返回 `500`。

### 4.2 REST 资源与版本

```text
GET    /v1/orders?status=PAID&page=1&size=20        # 列表与过滤分页
GET    /v1/orders/{orderId}                          # 详情
POST   /v1/orders                                    # 创建
PATCH  /v1/orders/{orderId}                          # 局部更新
POST   /v1/orders/{orderId}/refunds                  # 子资源动作
DELETE /v1/orders/{orderId}                          # 删除/作废
```

- 资源用名词复数，不用动词路径（如 `/getOrders` 不推荐）；
- 嵌套不超过必要层级，子资源动作可用 POST；
- 版本放在 URL 前缀或内容协商，保持至少一个主版本兼容；
- 列表返回统一分页结构：`items`、`total`、`page`、`size`。

### 4.3 幂等、重试与超时

![REST 接口与幂等重试](./assets/01-HTTP协议与REST/03-REST接口与幂等.svg)

- 创建/支付等操作接收 `Idempotency-Key`，服务端持久化幂等记录，重复请求返回同一结果；
- 超时不等于失败，重试前查询结果或依赖幂等键；
- 只对网络错误、5xx、429 重试，使用指数退避与抖动；4xx 参数错误不重试；
- 调用链每层设置超时，上游超时大于下游总预算；
- 错误响应包含 `code`、`message`、`requestId`，不暴露堆栈。

```json
{
  "code": "ORDER_STATE_CONFLICT",
  "message": "订单当前状态不允许支付",
  "requestId": "req-9f1c2a",
  "retryable": false
}
```

### 4.4 缓存、CORS 与代理

- 静态资源长缓存 + 文件名哈希；接口按业务设置 `Cache-Control: no-store` 或 ETag；
- CORS 区分简单请求与预检 `OPTIONS`，明确允许源、方法与头部，不使用 `*` 配凭证；
- 反向代理透传 `X-Forwarded-For`、`X-Forwarded-Proto`、`Host`，应用按可信代理配置解析真实 IP；
- HTTPS 终止在网关时，内部服务需明确信任边界与安全头。

## 五、生产实践

### 5.1 常见问题排查

| 现象 | 常见原因 | 首查 | 处理 |
|---|---|---|---|
| 调用超时 | 下游慢、连接池不足、超时设置过大 | 链路耗时与日志 | 优化下游、设超时与重试 |
| 跨域失败 | 预检未允许头部/方法 | 浏览器 Network | 配置 CORS |
| 401/403 混淆 | 未认证与无权限未区分 | 请求头与权限 | 401 重新认证，403 说明权限 |
| POST 重复创建 | 超时重试无幂等 | 业务日志 | Idempotency-Key + 唯一约束 |
| 返回 502/504 | 上游连接失败/超时 | 网关日志 | 检查端口、健康与超时 |
| 缓存命中错误 | 缓存键不含用户/权限 | 响应头与缓存键 | 区分私有数据与公共缓存 |

### 5.2 检查清单

- [ ] URL 资源化、方法语义正确；
- [ ] 状态码与错误结构统一；
- [ ] 写操作有幂等与并发冲突处理；
- [ ] 超时、重试、退避与限流明确；
- [ ] 认证授权与 HTTPS 覆盖；
- [ ] 分页有上限，过滤参数可组合；
- [ ] 代理头与真实 IP 处理明确；
- [ ] 接口契约文档与示例同步。

## 六、最佳实践案例：创建订单接口

![案例创建订单接口流程](./assets/01-HTTP协议与REST/04-案例创建订单.svg)

```http
POST /v1/orders
Idempotency-Key: 9f1c2a
Content-Type: application/json

{
  "customerId": "C-1",
  "items": [{"skuId": "SKU-1", "quantity": 2}],
  "currency": "CNY"
}
```

响应 `201 Created`：

```json
{
  "orderId": "ORD-1001",
  "status": "PENDING_PAYMENT",
  "amountCents": 19900
}
```

同一幂等键重复请求返回同一 `orderId`；参数错误返回 `400` 与字段级错误；库存不足返回 `409` 或 `422`；服务超时客户端按幂等键重试或查询订单结果。

**结论**：HTTP/REST 设计要同时考虑可读性、幂等、错误语义与链路超时。接口契约清晰、错误可区分、重试安全，才能支撑稳定的前后端与微服务协作。
