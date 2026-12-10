---
title: "HTTP协议与浏览器网络"
category: "04-前端"
---

# HTTP协议与浏览器网络

> 订单后台的每一次点击都落成一次或几次 HTTP 往返。这篇从报文结构、方法与状态码讲到 HTTP/1.1、2、3 的差别，再讲强缓存与协商缓存、同源策略与 CORS 预检。
>
> 学完能读懂网络面板里的每条记录，也能为订单接口配出正确的缓存头与跨域响应。

## 一、请求与响应

HTTP 是请求与响应配对的协议。客户端发一份报文，服务端回一份报文，连接上可以连续跑多个来回。报文本身是纯文本（HTTP/1.1 与 HTTP/2 的头部在传输层有编码差异，语义一致），结构固定，读懂结构就抓住了排查的入口。

### 1.1 报文的结构

一份请求由四段组成：起始行、头部、空行、正文。响应同理，起始行换成状态行。

```http
GET /api/orders/1001?fields=status,total HTTP/1.1
Host: api.example.com
Authorization: Bearer eyJhbGciOi...
Accept: application/json
If-None-Match: "a1b2c3"
```

```http
HTTP/1.1 200 OK
Content-Type: application/json; charset=utf-8
Cache-Control: private, no-cache
ETag: "a1b2c3"
Content-Length: 412

{"id":"1001","status":"paid","total":128000}
```

| 部分 | 请求中的内容 | 响应中的内容 |
|---|---|---|
| 起始行 | 方法、路径、版本 | 版本、状态码、原因短语 |
| 头部 | `Host`、`Authorization`、`Accept` | `Content-Type`、`Cache-Control`、`ETag` |
| 空行 | 分隔头部与正文 | 同左 |
| 正文 | 表单、JSON、文件 | HTML、JSON、二进制 |

路径只带路径与查询串，不带协议与主机。主机写在 `Host` 头里，一个 IP 上因此能挂多个站点。写完整 URL 的请求行只出现在代理场景。

头部名不区分大小写，`Content-Type` 与 `content-type` 等价。HTTP/2 要求头部名全部小写，中转时由协议层统一，应用层不用关心。

正文长度由 `Content-Length` 或 `Transfer-Encoding: chunked` 决定。两者同时出现属于协议错误，网关通常直接返回 400。响应没有正文时（204、304），`Content-Length` 可以省略。

### 1.2 方法与语义

方法表达意图，不是命令。同一个 URL 上不同方法做不同的事，是 REST 的基本约定。

| 方法 | 幂等 | 安全 | 典型用途 |
|---|---|---|---|
| `GET` | 是 | 是 | 查询订单列表、详情 |
| `HEAD` | 是 | 是 | 只取头部，探测资源是否存在 |
| `POST` | 否 | 否 | 创建订单、提交退款 |
| `PUT` | 是 | 否 | 整体替换收货地址 |
| `PATCH` | 否 | 否 | 局部更新订单备注 |
| `DELETE` | 是 | 否 | 删除草稿订单 |
| `OPTIONS` | 是 | 是 | 预检、查询允许的方法 |

幂等指执行一次与执行多次的效果相同，不指返回相同。`DELETE /orders/1001` 第一次返回 204，第二次返回 404，效果仍是「订单已删除」，属于幂等。

幂等决定能否自动重试。网络抖动导致的失败，网关与前端都会重试；对非幂等方法重试，会造出两笔订单或两次退款。

```js
// 只对幂等方法重试
const RETRYABLE = new Set(['GET', 'HEAD', 'PUT', 'DELETE', 'OPTIONS'])

export async function request(path, init = {}) {
  const method = (init.method ?? 'GET').toUpperCase()
  const attempts = RETRYABLE.has(method) ? 3 : 1
  // 省略具体实现
  return attempts
}
```

```text
GET  /api/orders/1001        重试 3 次
POST /api/orders             重试 1 次
POST /api/orders/1001/refund 重试 1 次
```

服务端也要守这条线。方法用错时回 405 并给出 `Allow` 头，比回 404 更容易排查。

```text
$ curl -i -X GET https://api.example.com/api/orders/1001/cancel
HTTP/1.1 405 Method Not Allowed
Allow: POST
Content-Type: application/json

{"code":"METHOD_NOT_ALLOWED","message":"取消订单只接受 POST"}
```

### 1.3 状态码

状态码分五段，前端关心的是「这一档该怎么处理」。2xx 成功，3xx 重定向与缓存，4xx 客户端问题，5xx 服务端问题。

| 状态码 | 含义 | 前端处理 |
|---|---|---|
| `200` | 成功 | 正常渲染 |
| `201` | 已创建 | 从 `Location` 取新资源地址 |
| `204` | 成功但无正文 | 不解析 body |
| `301` / `308` | 永久重定向 | 地址已变，更新书签与配置 |
| `304` | 协商缓存命中 | 使用本地副本 |
| `400` | 请求格式错误 | 提示参数问题，不重试 |
| `401` | 未认证或令牌过期 | 刷新令牌，失败则跳登录 |
| `403` | 已认证但无权限 | 提示无权限，不跳登录 |
| `404` | 资源不存在 | 空状态页 |
| `409` | 状态冲突 | 提示并刷新最新数据 |
| `422` | 语义校验失败 | 按字段展示错误 |
| `429` | 触发限流 | 按 `Retry-After` 退避 |
| `500` | 服务端异常 | 兜底提示并上报 |
| `502` / `504` | 网关错误或超时 | 可重试 |
| `503` | 维护或过载 | 提示维护时间 |

401 与 403 常被混用。401 表示身份没确认，处理动作是重新认证；403 表示身份已确认但权限不足，重新登录没有用。把权限不足回成 401，前端会陷入「刷新令牌、再失败、再跳登录」的循环。

4xx 不重试，5xx 有条件重试。`429` 带 `Retry-After`，按秒数退避；`503` 带 `Retry-After` 时表示预计恢复时间；`501` 表示方法未实现，重试无意义。

业务错误码放在正文，不占 HTTP 状态码。订单状态不允许取消，返回 `409` 加 `{"code":"ORDER_STATUS_CONFLICT"}`，前端按 `code` 决定提示，不解析中文文案。

3xx 的细节在发布与登录跳转时会遇到。301 与 302 允许客户端把 POST 改成 GET，重定向后正文丢失；307 与 308 保留方法与正文。订单支付完成的回跳地址用 303 明确改成 GET，接口版本迁移用 308 保留方法与缓存语义。

### 1.4 头部

头部承载元信息，按用途分几类。

| 类别 | 头部 | 作用 |
|---|---|---|
| 内容协商 | `Accept`、`Content-Type`、`Accept-Encoding` | 声明与描述正文格式 |
| 认证 | `Authorization`、`Cookie` | 传递身份凭证 |
| 缓存 | `Cache-Control`、`ETag`、`If-None-Match` | 控制存储与校验 |
| 追踪 | `X-Request-Id`、`traceparent` | 串联前后端日志 |
| 跨域 | `Origin`、`Access-Control-Allow-Origin` | 声明来源与放行 |
| 连接 | `Connection`、`Keep-Alive` | 连接复用 |

`Content-Type` 决定正文如何解析，缺省时浏览器按 `text/plain` 处理。接口返回 JSON 却不带 `application/json`，`fetch` 调 `response.json()` 仍能解析，但预检判定、错误处理、部分网关的行为都会偏离预期。

`X-Request-Id` 是联调阶段最省成本的投入。前端生成一个 ID 随请求发出，服务端写进日志，排查时用这一个值把浏览器记录与服务端日志对上。

```js
const requestId = crypto.randomUUID()

await fetch('/api/orders/1001', {
  headers: {
    'X-Request-Id': requestId,
  },
})

console.log(requestId)
```

```text
浏览器请求头: X-Request-Id: 6f1a0c3e-8b2d-4a91-9f3c-1d2e7a5b4c60
服务端日志:   trace=6f1a0c3e-8b2d-4a91-9f3c-1d2e7a5b4c60 path=/api/orders/1001 cost=42ms
```

自定义头有代价：跨域时会触发预检，`Access-Control-Allow-Headers` 里必须列出名字，否则请求在浏览器侧直接失败。只在排障与审计需要时加，不要给每个请求都塞一串自定义头。

边界在职责划分。状态码只描述这次请求的处理结果，业务状态放在正文。把「订单状态不允许取消」做成 200 加一段错误 JSON，网关与监控会统计成成功，告警永远不响；把参数校验失败做成 500，客户端问题被算进服务端可用性，错误率指标随之失真。

## 二、HTTP 版本

1996 年的 1.0、1997 年的 1.1、2015 年的 2、2022 年标准化的 3，四代协议解决的核心问题是同一个：一个页面上几十个请求，怎么在一条或几条连接上跑得更快。

### 2.1 HTTP/1.1 的连接复用

1.1 引入持久连接，默认不关闭，一个 TCP 连接上可以连续发多个请求，省掉每次握手的往返。请求仍要排队：前一个响应没回来，后一个请求无法在同一连接上发出，这个问题叫队头阻塞。

浏览器的绕法是并发连接。单个源最多 6 条 TCP 连接，加上域名分片，一个页面能开到 30 条以上。连接数一多，服务端要为每条连接保留状态，拥塞控制各自为战，握手与慢启动的开销被放大。

```text
域名分片的历史做法
static1.example.com  6 条连接
static2.example.com  6 条连接
static3.example.com  6 条连接
合计 18 条 TCP 连接，18 次 TLS 握手
```

HTTP/1.1 的管道化（pipelining）理论上能在一条连接上连发请求，实践中被浏览器全部关闭，因为响应必须按序返回，前一个慢响应仍然阻塞后面全部。

这一代的优化手段都围绕「减少请求数」：精灵图、CSS 合并、内联小图、打包成一个大文件。代价是缓存粒度变粗，改一个图标导致整张精灵图失效。

### 2.2 HTTP/2 的帧与流

2 把报文切成二进制帧，帧上带流 ID。同一个连接上的多个流交替传输，互不阻塞，这就是多路复用。一条连接承担原来 6 条连接的工作。

```mermaid
flowchart LR
  C["浏览器 一条 TCP 连接"] --> S["服务端"]
  C -->|"流 1 HEADERS 加 DATA"| S
  C -->|"流 3 HEADERS 加 DATA"| S
  C -->|"流 5 HEADERS 加 DATA"| S
  S -->|"流 3 先完成"| C
  S -->|"流 1 后完成"| C
  classDef blue fill:#eff6ff,stroke:#93c5fd,color:#1e3a8a;
  classDef green fill:#ecfdf5,stroke:#86efac,color:#166534;
  classDef amber fill:#fffbeb,stroke:#fcd34d,color:#92400e;
  classDef gray fill:#f8fafc,stroke:#cbd5e1,color:#334155;
  class C blue;
  class S amber;
```

头部压缩用 HPACK，维护一张静态表与一张动态表，重复的头部只发索引。订单接口每次都带 `Authorization`、`Content-Type`、`User-Agent` 这类长头部，压缩后每请求能省几百字节。

服务端推送（Server Push）已被主流浏览器移除，不要在设计里依赖它。真正有效的替代是 `preload` 与 103 早期提示。

启用只需要在服务端声明。浏览器通过 TLS 的 ALPN 协商版本，不支持的客户端自动回落到 1.1。

```nginx
server {
  listen 443 ssl;
  http2 on;
  server_name api.example.com;
}
```

```text
$ curl -sI --http2 https://api.example.com/api/orders/1001 | head -1
HTTP/2 200
```

2 的队头阻塞从应用层移到了传输层。TCP 保证字节有序，一个包丢失，整条连接上所有流都要等重传。丢包率高的移动网络下，2 的表现可能不如 1.1 的多连接。

帧还有优先级与流量控制。浏览器会给 HTML、CSS、首屏脚本更高权重，图片与埋点靠后；服务端通过 `SETTINGS` 帧声明并发流上限，默认通常是 100 到 128。订单后台的接口请求多、体积小，受并发上限影响明显，把同一页面的十几个接口压到一个域名上时，超出的部分要排队。

### 2.3 HTTP/3 与 QUIC

3 把传输层换成 QUIC，跑在 UDP 上。QUIC 在用户态实现重传与拥塞控制，每个流独立排序，一个流丢包不影响其他流。

握手也更快。QUIC 把传输握手与 TLS 1.3 合并，首次连接 1 个往返，恢复连接可以 0-RTT 直接带数据。连接迁移是另一个收益：手机从 Wi-Fi 切到蜂窝网络，IP 变了，连接 ID 不变，连接不断。

| 版本 | 传输层 | 多路复用 | 头部压缩 | 握手往返 | 丢包影响 |
|---|---|---|---|---|---|
| 1.1 | TCP | 无，靠多连接 | 无 | TCP 1 + TLS 2 | 连接级阻塞 |
| 2 | TCP | 有，帧与流 | HPACK | TCP 1 + TLS 2 | 连接级阻塞 |
| 3 | QUIC over UDP | 有，流独立 | QPACK | 1，恢复可 0-RTT | 仅单流 |

部署 3 需要 CDN 或网关支持，通常与 2 并存。服务端通过 `Alt-Svc` 告知客户端「同一个站点在 UDP 上也可用」，客户端下次直接走 3，失败再回落。

```text
$ curl -sI --http3 https://cdn.example.com/assets/index-a1b2c3.js | head -3
HTTP/3 200
alt-svc: h3=":443"; ma=86400
content-type: application/javascript
```

边界在于中间设备。部分企业网络与老旧防火墙封 UDP 443，3 的握手超时后客户端要等一段时间才回落，首次访问反而更慢。灰度时按地域放量，观察回落比例再扩大。

### 2.4 版本协商与降级

版本不是前端能选的，由浏览器与服务端协商。同一域名下，不同客户端可能走不同版本，服务端日志里三种版本并存是常态。

```bash
curl -sI --http1.1 https://api.example.com/api/orders/1001 | head -1
curl -sI --http2   https://api.example.com/api/orders/1001 | head -1
```

```text
HTTP/1.1 200 OK
HTTP/2 200
```

代理会打断协商。请求经过不支持 2 的中间层，链路退回 1.1，而浏览器侧显示的仍是到边缘节点的版本。判断实际版本要看边缘节点日志与 `server-timing`，不能只看客户端。

2 与 3 都要求 HTTPS。明文 2（h2c）浏览器不支持，只在内网服务之间使用。启用 2 之后，域名分片、资源合并这些 1.1 时代的优化变成负担，同一域名下的并发不再受限，拆成小文件反而命中率更高。

边界在可观测性。协商结果不体现在页面代码里，排查慢请求要先确认链路版本，再看服务端耗时。把 1.1 的队头阻塞当成接口慢，优化方向会落在数据库索引上，改完没有效果。

## 三、缓存

缓存决定一个请求要不要发出去。发出去之前能命中本地副本，往返就省了；不能命中，至少让服务端用 304 告诉客户端「没变」，省掉正文传输。

### 3.1 强缓存

强缓存的有效期内，浏览器直接用本地副本，不发请求。控制字段是 `Cache-Control`。

| 指令 | 含义 | 适用资源 |
|---|---|---|
| `max-age=秒` | 相对过期时间 | 静态资源 |
| `s-maxage=秒` | 共享缓存（CDN）的过期时间 | CDN 上的资源 |
| `no-cache` | 可以存，每次使用前必须校验 | HTML 入口 |
| `no-store` | 不存储 | 含个人信息的响应 |
| `public` | 任何缓存都可存 | 公共静态资源 |
| `private` | 只允许浏览器存 | 用户相关数据 |
| `immutable` | 有效期内不因刷新而校验 | 带内容哈希的文件 |
| `stale-while-revalidate=秒` | 过期后先给旧值，后台更新 | 列表页数据 |

```http
HTTP/1.1 200 OK
Content-Type: application/javascript
Cache-Control: public, max-age=31536000, immutable

console.log("order module")
```

```text
第二次访问同一文件
Status: 200 (from disk cache)
Cache-Control: public, max-age=31536000, immutable
Size: 0 B（未走网络）
```

`no-cache` 的名字容易误读。它允许存储，只要求每次使用前向服务端确认，语义等于「必须校验」。真正禁止存储的是 `no-store`。

`immutable` 解决刷新行为。默认情况下，用户按 F5 时浏览器会对强缓存资源发一次条件请求，命中 304 后继续用本地副本。加上 `immutable`，刷新不再发请求，适合文件名带哈希的资源。

强缓存的代价是「改不回来」。设了 `max-age=31536000`，文件名不变，用户一年内都拿到旧版本。所以长缓存必须配内容哈希，改内容就改文件名。

### 3.2 协商缓存

协商缓存每次都要发请求，但可以用 304 省掉正文。两个校验器：`ETag` 对内容做指纹，`Last-Modified` 记录修改时间。

```mermaid
flowchart TD
  A["浏览器有本地副本"] --> B["发请求带 If-None-Match"]
  B --> C["服务端比对 ETag"]
  C -->|"一致"| D["304 无正文 用本地副本"]
  C -->|"不一致"| E["200 返回新正文与新 ETag"]
  D --> F["更新缓存时间戳"]
  E --> F
  classDef blue fill:#eff6ff,stroke:#93c5fd,color:#1e3a8a;
  classDef green fill:#ecfdf5,stroke:#86efac,color:#166534;
  classDef amber fill:#fffbeb,stroke:#fcd34d,color:#92400e;
  classDef gray fill:#f8fafc,stroke:#cbd5e1,color:#334155;
  class A gray;
  class B,C blue;
  class D,E green;
  class F amber;
```

| 校验器 | 依据 | 精度 | 强弱 |
|---|---|---|---|
| `ETag` | 内容哈希或版本号 | 字节级 | 强，弱校验加 `W/` 前缀 |
| `Last-Modified` | 文件修改时间 | 秒级 | 弱，同秒内多次修改分辨不出 |

```http
GET /api/orders/1001 HTTP/1.1
If-None-Match: "a1b2c3"
If-Modified-Since: Wed, 09 Dec 2026 08:12:00 GMT
```

```http
HTTP/1.1 304 Not Modified
ETag: "a1b2c3"
Cache-Control: private, no-cache
```

304 没有正文，头部也少，一次往返只占几百字节。但它仍是一次往返，弱网下 RTT 一样要付。能用强缓存的地方不要退到协商缓存。

两个校验器同时存在时，`ETag` 优先。`Last-Modified` 的问题在于时间源：多台服务器时钟不同步、部署工具保留原时间戳、同一秒内改两次，都会让校验结果偏离。

`ETag` 的生成有成本。对响应体做哈希，几 MB 的列表结果会多出几十毫秒；用版本号或更新时间戳做弱校验 `W/"v42"`，成本低但精度降到版本级。订单详情这类单条数据用强校验，列表页用版本号更合适。

### 3.3 缓存键与分层

缓存键由 URL 决定，加上 `Vary` 里声明的头部。同一个 URL 对不同 `Accept-Encoding` 返回不同内容，就应当在 `Vary` 里列出，否则 CDN 会把 gzip 版本发给不支持的客户端。

| 资源 | 缓存位置 | 策略 |
|---|---|---|
| 入口 HTML | 浏览器、CDN | `no-cache`，每次校验 |
| 带哈希的 JS/CSS | 浏览器、CDN | `max-age=31536000, immutable` |
| 图片、字体 | 浏览器、CDN | `max-age=2592000, immutable` |
| 订单列表接口 | 浏览器私有 | `private, no-cache` |
| 订单详情接口 | 不缓存 | `private, no-store` |
| 字典与配置 | 浏览器、CDN | `max-age=300`，带 `Vary: Origin` |

分层的核心是入口与资源分离。入口 HTML 短缓存，每次校验，它引用的资源文件名带哈希，长缓存。发布时先传资源再传 HTML，任何时刻用户拿到的 HTML 都指向已存在的资源。

`Vary` 用错会串味。接口按 `Origin` 返回不同的 `Access-Control-Allow-Origin`，却没写 `Vary: Origin`，CDN 会把 A 站点的响应发给 B 站点，表现为「偶尔跨域失败」。

`Vary: *` 等于不可缓存，只用于确实无法枚举维度的响应。

### 3.4 失效与版本

缓存的失效靠换 URL，不靠删缓存。删缓存要触达每一层：浏览器、CDN 边缘、CDN 父层、服务端，任何一层漏掉都会出现新旧混杂。

```js
// vite.config.ts 片段
export default {
  build: {
    rollupOptions: {
      output: {
        entryFileNames: 'assets/[name]-[hash].js',
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
      },
    },
  },
}
```

```text
dist/index.html
dist/assets/index-7f3a91.js
dist/assets/order-detail-2c81be.js
dist/assets/index-4d0e77.css
```

发布顺序固定为三步：上传带哈希的资源、刷新 CDN 上的 HTML、最后替换入口。回滚时反向操作，把入口指回上一版 HTML，旧资源仍在 CDN 上，回滚在秒级完成。

CDN 的手工刷新是兜底手段。刷新接口有配额，全网刷新要几分钟，不能当成发布流程的一环。把入口设成 `no-cache` 之后，绝大多数场景不需要手工刷。

边界在个性化内容。订单详情、客户资料、发票下载这些响应一律 `no-store`，缓存到共享层会跨客户泄露数据。`private` 只解决「谁可以存」，不解决「存多久」，敏感数据仍要 `no-store`。

## 四、跨域

同源策略是浏览器的隔离机制，不是服务端的访问控制。它限制的是一个源的脚本读取另一个源的响应，不限制请求发出去。理解这一点，才能理解为什么「请求成功了但拿不到数据」。

### 4.1 同源策略

源由协议、主机、端口三部分组成，三者全同才算同源。路径、查询串、片段不参与判定。

| 页面地址 | 请求地址 | 是否同源 | 原因 |
|---|---|---|---|
| `https://admin.example.com/orders` | `https://admin.example.com/api` | 是 | 三项相同 |
| `https://admin.example.com` | `http://admin.example.com` | 否 | 协议不同 |
| `https://admin.example.com` | `https://api.example.com` | 否 | 主机不同 |
| `https://admin.example.com` | `https://admin.example.com:8443` | 否 | 端口不同 |
| `https://admin.example.com` | `https://admin.example.com.evil.cn` | 否 | 主机后缀不同 |

同源策略管三样东西：`fetch` 与 `XMLHttpRequest` 的响应读取、DOM 访问（iframe）、Cookie 的发送范围（另由 `Domain` 与 `SameSite` 约束）。

写操作不受读取限制。表单提交、`<img>`、`<script>` 的 `src` 都能跨站发出请求，服务端照样收到。这也是 CSRF 存在的原因：请求发了，响应读不到，但副作用已经发生。

`document.domain` 的放宽已被废弃，跨子域通信改用 `postMessage` 并校验 `event.origin`。

### 4.2 预检

跨域请求分两类。简单请求直接发出，浏览器检查响应头是否放行；非简单请求先发一个 `OPTIONS` 预检，通过后才发真实请求。

| 请求特征 | 是否预检 |
|---|---|
| `GET` 加 `Accept`、`Accept-Language` | 否 |
| `POST` 加 `application/x-www-form-urlencoded` | 否 |
| `POST` 加 `application/json` | 是，`Content-Type` 不在允许值内 |
| 带 `Authorization` 头 | 是 |
| 带自定义头 `X-Request-Id` | 是 |
| 方法为 `PUT`、`PATCH`、`DELETE` | 是 |

```http
OPTIONS /api/orders HTTP/1.1
Host: api.example.com
Origin: https://admin.example.com
Access-Control-Request-Method: POST
Access-Control-Request-Headers: content-type, x-request-id
```

```http
HTTP/1.1 204 No Content
Access-Control-Allow-Origin: https://admin.example.com
Access-Control-Allow-Methods: GET, POST, PATCH
Access-Control-Allow-Headers: content-type, x-request-id
Access-Control-Max-Age: 600
Vary: Origin
```

预检结果按「源 + 方法 + 头部列表」缓存，缓存时长由 `Access-Control-Max-Age` 决定。Chrome 的上限是 7200 秒，Firefox 是 86400 秒，超过上限按上限算。设 600 秒意味着一小时内同一组合只预检一次。

预检失败的表现很直接：真实请求根本没发出去，网络面板里只有一条红色的 `OPTIONS`，状态码 404 或 403。

自定义响应头默认对脚本不可见。`X-Request-Id` 由服务端回写时，需要在 `Access-Control-Expose-Headers` 里列出，否则 `response.headers.get('x-request-id')` 返回 `null`。这条规则只对跨域生效，同源请求不受限制，所以本地联调正常、线上一接入 CDN 就取不到值。

```mermaid
flowchart LR
  A["fetch POST 加 JSON 正文"] --> B{"是否简单请求"}
  B -->|"否"| C["OPTIONS 预检"]
  C -->|"2xx 且头部放行"| D["发送真实 POST"]
  C -->|"失败"| E["控制台报 CORS 错误 请求未发出"]
  B -->|"是"| D
  D --> F["检查响应头是否放行"]
  F -->|"放行"| G["脚本读到响应"]
  F -->|"缺失"| H["响应被拦截 控制台报错"]
  classDef blue fill:#eff6ff,stroke:#93c5fd,color:#1e3a8a;
  classDef green fill:#ecfdf5,stroke:#86efac,color:#166534;
  classDef amber fill:#fffbeb,stroke:#fcd34d,color:#92400e;
  classDef gray fill:#f8fafc,stroke:#cbd5e1,color:#334155;
  class A gray;
  class B,C,F blue;
  class D,G green;
  class E,H amber;
```

### 4.3 凭证与 Cookie

默认情况下，跨域请求不带 Cookie。需要携带时，前端设置 `credentials: 'include'`，服务端回 `Access-Control-Allow-Credentials: true`，且 `Access-Control-Allow-Origin` 必须是具体源，不能是 `*`。

```js
await fetch('https://api.example.com/api/orders', {
  method: 'POST',
  credentials: 'include',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ customerId: 'C-2041' }),
})
```

```text
Request Headers
  Origin: https://admin.example.com
  Cookie: sid=8f2c...
Response Headers
  Access-Control-Allow-Origin: https://admin.example.com
  Access-Control-Allow-Credentials: true
```

Cookie 是否随请求发出，还受 `SameSite` 约束。

| 取值 | 跨站请求是否携带 | 适用场景 |
|---|---|---|
| `Strict` | 否 | 后台管理、支付确认 |
| `Lax` | 顶层 GET 导航携带 | 默认值，多数站点 |
| `None` | 是，必须同时加 `Secure` | 跨站嵌入、第三方登录回调 |

后端配置要精确回显来源，不能图省事写 `*`。

```js
app.use(cors({
  origin: ['https://admin.example.com', 'https://ops.example.com'],
  credentials: true,
  methods: ['GET', 'POST', 'PATCH'],
  allowedHeaders: ['content-type', 'x-request-id'],
  maxAge: 600,
}))
```

```text
$ curl -i -X OPTIONS https://api.example.com/api/orders \
    -H 'Origin: https://admin.example.com' \
    -H 'Access-Control-Request-Method: POST'
HTTP/1.1 204 No Content
access-control-allow-origin: https://admin.example.com
access-control-allow-credentials: true
access-control-max-age: 600
vary: Origin
```

白名单是安全要求。回显任意 `Origin` 并允许凭证，等于让任何站点以当前用户身份调用接口。校验时用完整字符串比较，不做后缀匹配，`admin.example.com.evil.cn` 这类域名靠后缀能骗过判断。

凭证有两种载体，取舍不同。Cookie 由浏览器自动携带，需要 `SameSite` 与 `Secure` 配合，跨站嵌入时配置复杂；`Authorization` 头由脚本显式设置，不受 `SameSite` 约束，代价是要自己处理存储与刷新。订单后台用后者，令牌放在内存，刷新令牌放在 `HttpOnly` Cookie 里，两类载体各管一段。

### 4.4 常见错误的排查

跨域问题的报错信息由浏览器给出，措辞模糊，指向的往往不是根因。

| 现象 | 原因 | 修复 |
|---|---|---|
| 预检 404 | 网关未转发 `OPTIONS` | 网关放行 `OPTIONS`，不透传上游 |
| 预检 403 | 白名单未包含该源 | 补白名单，注意协议与端口 |
| 响应头缺 `Allow-Origin` | 只在 200 分支加了头 | 统一在中间件加，覆盖错误响应 |
| 带凭证仍失败 | `Allow-Origin` 写成 `*` | 回显具体源并加 `Vary` |
| Cookie 不发送 | `SameSite=Lax` 且跨站 | 改 `None` 加 `Secure` |
| 偶发跨域失败 | CDN 缓存了其他源的响应 | 响应加 `Vary: Origin` |
| 自定义头被拒 | 未列入 `Allow-Headers` | 补齐头部名 |
| 上传大文件失败 | 预检通过但正文被网关拦截 | 调整网关请求体上限 |

排查顺序固定：看网络面板有没有 `OPTIONS`，有则先解决预检；没有则看真实请求的响应头；响应头齐全但仍报错，检查是否带凭证、是否命中了 CDN 缓存。

错误信息里的「No 'Access-Control-Allow-Origin' header」有两种情况：响应确实没这个头，或者请求根本没到服务端（网关拦了）。看请求的状态码与响应体能否判断，状态码为 0 或 `(failed)` 说明连接层面就没通。

用一条命令复现预检，比在浏览器里点更快。

```bash
curl -i -X OPTIONS https://api.example.com/api/orders \
  -H 'Origin: https://admin.example.com' \
  -H 'Access-Control-Request-Method: POST' \
  -H 'Access-Control-Request-Headers: content-type'
```

```text
HTTP/1.1 403 Forbidden
content-type: text/plain

Forbidden
```

响应里没有 `access-control-allow-origin`，说明白名单或网关把 `OPTIONS` 拦在了服务端之前。把 `Origin` 换成白名单内的值重跑，返回 204 且带齐三个 `access-control-*` 头，问题就落在白名单一侧。

边界在它的定位。同源策略是浏览器侧的读取限制，不是服务端鉴权。绕过浏览器的脚本与工具不受它约束，接口能否被调用由令牌与权限决定。把 CORS 配置当成访问控制，会留下一个没有鉴权的入口。

## 五、案例实践

### 5.1 案例背景

一套 B 端订单管理 SaaS，620 家付费客户（示例），客单价 3.87 万元/年（示例）。部署形态是前端 `admin.example.com`、接口 `api.example.com`、静态资源走 CDN，三个域名。

改造前的状况：订单列表首屏 P95 1.9 秒（示例）；每次发布后约 12% 的用户在 30 分钟内仍看到旧页面（示例）；跨域相关工单每月 9 张（示例），集中在「登录后偶发 401」与「上传附件报跨域」；静态资源每天每个客户重复下载 3.2MB（示例）。

排查结论有三条：入口 HTML 被 CDN 缓存 1 小时，发布后无法及时更新；静态资源没设长缓存，每次访问都重新校验；跨域配置回显任意来源但没有 `Vary: Origin`，CDN 缓存串味。

### 5.2 案例实操

第一步，按资源类型分层设置缓存。

```nginx
server {
  listen 443 ssl;
  http2 on;
  server_name admin.example.com;

  location = /index.html {
    add_header Cache-Control "no-cache";
  }

  location /assets/ {
    add_header Cache-Control "public, max-age=31536000, immutable";
  }

  location /api/ {
    add_header Cache-Control "private, no-store";
  }
}
```

```text
$ curl -sI https://admin.example.com/index.html | grep -i cache-control
cache-control: no-cache

$ curl -sI https://admin.example.com/assets/index-7f3a91.js | grep -i cache-control
cache-control: public, max-age=31536000, immutable

$ curl -sI https://admin.example.com/api/orders | grep -i cache-control
cache-control: private, no-store
```

第二步，打开 HTTP/2 并对接口启用协商缓存。

```nginx
server {
  listen 443 ssl;
  http2 on;
  server_name api.example.com;

  location /api/orders/ {
    add_header Cache-Control "private, no-cache";
    add_header ETag $upstream_http_etag always;
  }
}
```

```text
$ curl -sI --http2 https://api.example.com/api/orders/1001 | head -3
HTTP/2 200
cache-control: private, no-cache
etag: "a1b2c3"

$ curl -sI --http2 https://api.example.com/api/orders/1001 \
    -H 'If-None-Match: "a1b2c3"' | head -2
HTTP/2 304
```

第三步，收紧跨域配置并缓存预检。

```js
app.use(cors({
  origin: (origin, callback) => {
    const allow = new Set([
      'https://admin.example.com',
      'https://ops.example.com',
    ])
    callback(null, allow.has(origin))
  },
  credentials: true,
  methods: ['GET', 'POST', 'PATCH', 'DELETE'],
  allowedHeaders: ['content-type', 'x-request-id', 'authorization'],
  exposedHeaders: ['x-request-id'],
  maxAge: 600,
}))

app.use((req, res, next) => {
  res.setHeader('Vary', 'Origin')
  next()
})
```

```text
$ curl -i -X OPTIONS https://api.example.com/api/orders \
    -H 'Origin: https://admin.example.com' \
    -H 'Access-Control-Request-Method: POST' \
    -H 'Access-Control-Request-Headers: content-type,x-request-id'
HTTP/1.1 204 No Content
access-control-allow-origin: https://admin.example.com
access-control-allow-credentials: true
access-control-allow-headers: content-type,x-request-id,authorization
access-control-max-age: 600
vary: Origin
```

`Vary: Origin` 单独用中间件加，是因为 `cors` 库只在匹配到白名单时设置它，错误响应路径上会漏。漏掉这一层的后果是 CDN 把 A 源的 204 响应发给 B 源，表现为「偶发预检失败」。

### 5.3 案例结果

```text
订单列表首屏 P95        1.9s → 0.9s
静态资源日重复下载      3.2MB/客户 → 0.1MB/客户
CDN 命中率              71% → 94%
发布后 30 分钟旧页面占比 12% → 0.4%
预检请求占比            38% → 2%
接口 304 命中率         0 → 62%
跨域相关工单            9 张/月 → 1 张/月
订单列表接口 TTFB P95   210ms → 120ms
单页请求数              41 → 41（合并策略不变）
单页建立连接数          7 → 2
```
