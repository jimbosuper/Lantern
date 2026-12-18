---
title: "Rust HTTP客户端与CLI"
category: "05-后端"
---

# Rust HTTP客户端与CLI

> 这篇从 reqwest 的客户端分层讲起，经过 Client 复用与三层超时、JSON 请求与错误分类、响应体限额、重试与退避、trace 透传、TLS/代理/重定向边界与脱敏日志，再转到 clap 4 的参数、子命令、环境变量、退出码和配置优先级，最后落到一个可复现的订单查询 CLI 和一份排障手册。
>
> 学完能把“调用下游 HTTP API”封装成有期限、可重试、可追踪、错误可判定的客户端，并用 clap 4 做成退出码正确、能被脚本和流水线消费的运维工具。

## 一、客户端分层与核心判断

![Rust HTTP客户端与CLI技术全景](./assets/04-Rust%20HTTP客户端与CLI/01-技术全景.svg)

### 1.1 reqwest 的分层

reqwest 把 hyper 的 HTTP 编解码、tower 的中间件、rustls 的 TLS 和连接池包成一层 API。一次 `send().await` 背后是“连接池命中或新建 → 发请求 → 等响应头 → 读响应体 → 归还连接”。

| 层 | 组件 | 职责 |
|---|---|---|
| 命令行 | clap 4 | 解析参数、环境变量、子命令，用法错误退出码 2 |
| 业务封装 | `OrderClient` | 拼 URL、认证头、请求号、重试、退出码映射 |
| 客户端 | `reqwest::Client` | 默认头、三层超时、代理、重定向、连接池 |
| 协议与传输 | hyper / rustls / tokio | HTTP/1.1 与 HTTP/2、TLS 握手、TCP |

![reqwest 的分层](./assets/04-Rust%20HTTP客户端与CLI/02-reqwest-的分层.svg)

### 1.2 核心判断

- `Client` 是连接池 + 策略模板，不是“一次请求一个实例”；每请求新建 `Client` 等于放弃 keep-alive，还放大 TLS 握手和端口占用。
- 等待必须有期限：`connect_timeout` 管建连，`read_timeout` 管等待与读停顿，`timeout` 管单次尝试总预算；不设 `timeout` 时 reqwest 默认无限等。
- 重试的前提是幂等：只重试 GET/HEAD 这类幂等请求和超时、连接失败、429、5xx；POST/PATCH 没有幂等键就不重试。
- 先分类再处理：超时、连接、状态码、解码四类错误分别决定是否重试、日志字段和进程退出码。

> 版本基线（2026-11）：Rust 1.99 / `edition = "2024"`（最低 1.85）；tokio 1.54；reqwest 0.13.5（默认 feature 含 `default-tls` = `rustls`、`http2`、`charset`、`system-proxy`，0.12 的 `rustls-tls` 已改名 `rustls`）；clap 4.6.10（`derive` + `env`）；thiserror 2；tracing 0.1。

> 边界：reqwest 只负责一次 HTTP 交换，不负责业务重试策略、熔断、限流和脱敏；它的内置 `retry` 只处理协议层 NACK。本文的重试、错误分类、响应体限额都在业务封装层完成。

## 二、构建客户端与三层超时

### 2.1 依赖与最小请求

```toml
[dependencies]
reqwest = { version = "0.13", features = ["json"] }
tokio = { version = "1.54", features = ["rt-multi-thread", "macros", "time"] }
serde = { version = "1", features = ["derive"] }
```

```rust
let client = reqwest::Client::builder()
    .connect_timeout(Duration::from_millis(500)).read_timeout(Duration::from_secs(2))
    .timeout(Duration::from_secs(2)).build()?;
let resp = client.get("http://127.0.0.1:8080/api/orders/1001").bearer_auth("dev-token").send().await?;
println!("status={} body={}", resp.status(), resp.text().await?); // 生产必须限额，见 3.4
```

`build()` 构造连接池与 TLS 配置，`send()` 才真正发请求。`resp.text()` 和 `resp.json()` 没有大小上限，不能直接用于不可信的下游。

### 2.2 Client 复用与连接池

`Client` 内部是 `Arc`，`clone()` 只增加引用计数，可以放进 `AppState`、`Arc<OrderClient>` 或跨任务共享。连接池按 `(scheme, host, port)` 复用 HTTP/1.1 keep-alive 连接，HTTP/2 则在同一条连接上复用多条流。

| 配置 | 默认值 | 含义 | 什么时候改 |
|---|---|---|---|
| `pool_max_idle_per_host` | `usize::MAX` | 每个主机最多保留多少空闲连接 | 服务里按“并发数 × 安全余量”设上限，防止连接堆积 |
| `pool_idle_timeout` | 90 秒 | 空闲连接多久被回收 | 要短于下游/网关的 keep-alive 超时，避免复用到已被对端关闭的连接 |

连接复用的前提：上一次响应体被**读完或丢弃**、服务端没有发 `Connection: close`、连接未超过空闲超时。错误分支不读 body 直接返回，连接通常被关闭而不是放回池里，这就是“错误一多连接数就涨”；错误页只读前 4 KiB 再丢弃，代价很小。

> 边界：每个请求 `Client::new()` 是最常见的误用：代码能跑，压测时全是新 TCP/TLS 握手，表现为 P99 飙升、下游看到大量短连接。用 `grep -rn "Client::new\|Client::builder" src/` 确认只出现在构造函数里。

### 2.3 三层超时

| 配置 | 覆盖范围 | 何时触发 | 建议 |
|---|---|---|---|
| `connect_timeout` | DNS + TCP + TLS 握手（含代理 CONNECT） | 建连阶段超过预算 | 内网 300–500ms，公网不超过 1–2 秒 |
| `read_timeout` | 等待响应头，以及每次读 body 的等待；成功读取后重置 | 对端迟迟不吐字节 | 防“连上了但不响应/半截卡住”，按接口 P99 设 |
| `timeout` | 从开始建连到响应体读完的**总**预算 | 整个尝试超过预算 | 业务可接受的最长等待，必须显式设置 |

```rust
let http = reqwest::Client::builder()
    .connect_timeout(Duration::from_millis(500)).read_timeout(Duration::from_millis(800))
    .timeout(Duration::from_millis(1200)) // 单次尝试上限，不含重试退避
    .build()?;
```

- reqwest 的 `timeout` 默认是 `None`，不设就是无限等；`read_timeout` 与 `timeout` 同时设置时先到者生效。
- `timeout` 是**每次尝试**的预算，重试 2 次最坏耗时约 `3 × timeout + 退避`。调用方有总期限时，在业务外层再包一层 `tokio::time::timeout`，让“尝试次数 × 单次超时 + 退避”不超过总预算。
- 流式下载或大响应不要设很小的 `timeout`，它会连正常传输一起掐断；这时只设 `connect_timeout` + `read_timeout`，用外层取消或总预算控制整体。

> 边界：外层 `tokio::time::timeout` 触发时 future 被 drop，连接直接关闭（不会复用）；优先把 reqwest 的 `timeout` 设得略小于外层预算，让连接有机会正常收尾。

### 2.4 默认头与逐请求头

用 `Client::builder().default_headers(h)` 设置 `User-Agent: order-cli/0.1`、`Accept: application/json` 这类所有请求都一样的头（`HeaderMap` + `HeaderValue::from_static`，完整写法见 7.2 的 `default_headers`）；`Authorization`、`x-request-id` 放逐请求头。认证头如果放进默认头，同一个 `Client` 访问任何主机都会带上它，一旦被重定向或误用到别的 base URL 就是凭据外泄；`bearer_auth(token)` 只在当前请求上设置 `Authorization: Bearer ...`。

## 三、请求、响应与错误分类

### 3.1 JSON 请求与响应

```rust
#[derive(serde::Serialize)] struct CreateOrder { sku: String, qty: u32 }
#[derive(serde::Deserialize)] struct Order { id: u64, status: String, amount_cents: i64, currency: String }

let order: Order = client.post("https://api.example.com/api/orders")
    .json(&CreateOrder { sku: "A-1".into(), qty: 2 }) // 自动设 Content-Type: application/json
    .send().await?.error_for_status()?.json().await?; // 4xx/5xx 转 Err，错误响应体被丢弃
```

`error_for_status()` 只适合“失败原因不重要”的场景；要读业务错误体（`{"code":"NOT_FOUND",...}`）就得先取 `status()`，再自行限额读 body。`resp.json()` 解码失败得到 `is_decode()` 错误；手动 `serde_json::from_slice` 得到自己的错误类型，更好分类。

### 3.2 状态码检查

先取 `resp.status()`，再决定读成功体还是错误体；禁用重定向下 3xx 也走失败分支，只有 408/429/5xx 可重试。

| 状态码 | 分类 | 重试 | 典型处理 |
|---|---|---|---|
| 2xx | 成功 | 否 | 限额读 body → 反序列化 |
| 3xx | 失败（`Policy::none()` 下） | 否 | 多半是配置错（http→https、路径变更） |
| 其他 4xx（400/401/403/404/422） | 请求、认证或资源错误 | 否 | 检查请求体、token、权限、ID，不重试 |
| 408 / 429 | 临时限流/超时 | 是 | 看 `Retry-After`，退避重试 |
| 500 / 502 / 503 / 504 | 上游临时故障 | 是 | 指数退避 + 抖动，限制次数 |

### 3.3 错误分类

错误类型要回答三个问题：能不能重试、日志写什么 `code`、退出码是多少。完整枚举和 `classify_reqwest` 见 7.2 的 `error.rs`，到 `reqwest::Error` 的边界映射有三条规则：

- 先判 `is_timeout()` 再判 `is_connect()`：连接超时两者都为真，不先判会被归错类；`is_decode()` 是 JSON 解码失败。
- 用 `err.without_url()` 去掉错误里附带的完整 URL，避免 query 里的签名、token 进入日志；再沿 `source()` 链拼出最内层原因（如 `Connection refused`）。
- 状态码错误自己看 `resp.status()` 构造，不要把状态码错误和传输层错误混在一个字符串里；不要对错误文本做 `contains("timeout")` 匹配，库的文案会变。`is_redirect()` 在自定义重定向策略拒绝时出现，`is_body()` 是读 body 中途失败。

### 3.4 响应体大小限制

`resp.json()` / `resp.text()` 会把整个响应读进内存，下游异常返回一个几百 MB 的 HTML 就能把进程打满。限额读取分两步：

```rust
// 1. Content-Length 是声明值，可以先拒掉明显超限的响应
if resp.content_length().is_some_and(|len| len > limit as u64) { return Err(AppError::BodyTooLarge { limit }); }
// 2. chunked 响应没有 Content-Length：按块累加，超限立即中止
while let Some(chunk) = resp.chunk().await.map_err(classify_reqwest)? {
    if buf.len() + chunk.len() > limit { return Err(AppError::BodyTooLarge { limit }); }
    buf.extend_from_slice(&chunk);
}
```

案例里成功响应限额 256 KiB、错误响应只留 4 KiB。超限或提前中止时 `Response` 被 drop，连接不会复用——这是有意的：宁可丢一条连接，也不把内存交给不可信响应。`BodyTooLarge` 不重试，同样的请求大概率得到同样的超大响应。

### 3.5 重试与指数退避

重试只对**幂等请求 + 临时故障**生效：

| 条件 | 是否重试 | 说明 |
|---|---|---|
| GET/HEAD 超时、连接失败 | 是 | 请求可安全重放 |
| GET/HEAD 返回 408/429/5xx | 是 | 429 优先看 `Retry-After` |
| 4xx（除 408/429） | 否 | 确定性失败，重试只会刷日志 |
| 2xx 但 JSON 解析失败、响应超限 | 否 | 重试不会改变响应 |
| POST/PATCH 没有幂等键 | 否 | 可能重复下单/扣款；有 `Idempotency-Key` 才可重试 |

退避时间按 `min(200ms × 2^(attempt-1), 5s) + jitter(0..100ms)` 计算，`attempt` 是刚失败的尝试序号（1 → 200ms，2 → 400ms，3 → 800ms……）。有 `Retry-After` 时优先用它但封顶 5 秒，避免被上游一个超大值拖住；抖动打散并发实例的重试时刻，避免同一秒一起再打过去。每次重试都要**重新构造请求**（重新调用 `.get(url)`，或对可复制的 body 字节重建），请求体不能是已消费的一次性流。

`max_retries = 2` 表示首次之外最多重试 2 次，即最多 3 次尝试；重试日志必须带 `request_id`、`attempt`、`delay_ms`。服务内调用通常只留 1–2 次重试：下游 503 时如果每个实例都立刻重试 3 次，等于把故障流量放大 4 倍，这就是重试风暴。

> 边界：重试有三条硬约束：指数退避 + 抖动、限制次数、只在调用方总预算内重试。批量任务或服务端场景再加熔断和并发舱壁；CLI 用 `--max-retries 0` 关掉重试，便于区分“本来就慢”和“重试拖长”。

### 3.6 trace / request-id 透传

请求号在一次业务操作开始时确定，重试时**复用同一个**，下游就能按 `x-request-id` 把三次尝试串起来；如果上游传入 `traceparent`（W3C Trace Context），原样透传给下游，不要自己拼格式。发送时在请求上 `.header("x-request-id", request_id)`，重试循环每次构造请求都带同一个值，每条日志也带 `request_id`。

`request_id` 来自外部（`--request-id`、环境变量、入站请求头）时要做字符与长度校验，只允许 ASCII 字母、数字和 `-_.`，最长 64 字符，防止换行注入日志或撑爆 header。CLI 不传时用 `cli-<毫秒时间戳>-<自增序号>` 生成即可，不必为此引入 UUID 依赖。

## 四、TLS、代理、重定向与脱敏日志

### 4.1 TLS

reqwest 0.13 的 `default-tls` 指向 `rustls`（aws-lc-rs + `rustls-platform-verifier` 读取系统根证书），不需要像 0.12 那样手写 `features = ["rustls-tls"]`；要最小依赖时写 `default-features = false, features = ["rustls", "json"]`，但会失去 `system-proxy`。

```rust
// 内网自签 CA：只追加信任，不关闭校验；mTLS 同理用 Identity::from_pem
let ca = reqwest::Certificate::from_pem(&std::fs::read("corp-ca.pem")?)?;
let client = reqwest::Client::builder().add_root_certificate(ca).build()?;
```

`danger_accept_invalid_certs(true)` 只允许出现在本地调试分支，生产代码里出现即视为缺陷；TLS 校验失败时用 `openssl s_client` 查证书链和有效期，不要用关闭校验来“解决”。

### 4.2 代理与重定向边界

| 行为 | reqwest 0.13 默认 | 运维 CLI / API 客户端的建议 |
|---|---|---|
| 代理 | 读 `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` / `NO_PROXY`，并自动使用 Windows/macOS 系统代理 | 内网服务显式 `.no_proxy()` 或设 `NO_PROXY`；需要代理时 `.proxy(Proxy::all("http://proxy:3128")?)` |
| 重定向 | `Policy::limited(10)`，自动跟随 | API 客户端用 `Policy::none()`，把 3xx 当失败，避免路径配置错被掩盖 |
| 认证头 | 跨主机重定向会移除 `Authorization`/`Cookie` 等敏感头 | 不要依赖默认行为；认证头逐请求添加，重定向直接禁用 |

```rust
let client = reqwest::Client::builder()
    .redirect(reqwest::redirect::Policy::none()) // 3xx 当失败
    .no_proxy() // 只访问内网 API，忽略本机/环境代理；调试抓包时再移除
    .build()?;
```

> 边界：企业电脑常开着系统代理或 `HTTPS_PROXY`，访问 `127.0.0.1` 也可能被送进代理，表现为“curl 正常、程序连接失败或超时”。先 `env | grep -i proxy` 确认；CLI 默认 `.no_proxy()` 是刻意取舍，访问公网 API 时删掉这一行并按需设置 `NO_PROXY`。

### 4.3 敏感信息脱敏日志

日志只记录结构化字段：`request_id`、`attempt`、`method`、`path`、`status`、`latency_ms`、错误分类。以下内容不进日志：`Authorization`、`Proxy-Authorization`、`Cookie`、`--token` 的值；完整 URL 的 query（签名、临时 token 常在 query 里）与 userinfo；完整请求体和响应体（可能是手机号、地址、支付信息）。需要记录地址时只拼 `format!("{}://{}{}", url.scheme(), url.host_str().unwrap_or("-"), url.path())`，即 `safe_path` 的写法，丢掉 query、fragment 和 userinfo。

clap 侧配合 `hide_env_values = true`：`--help` 只显示 `[env: ORDER_API_TOKEN]` 而不打印变量值。注意 `--token` 写在命令行上会被 `ps` 和 shell history 看到，生产只走环境变量或密钥文件，文档里只写变量名。

## 五、clap 4：参数、子命令与退出码

### 5.1 derive 定义参数与子命令

`derive` 宏把结构体映射成命令树：`Parser` 是入口，`Subcommand` 是子命令枚举，`Args` 可 `flatten` 复用。下面是 7.2 `main.rs` 的精简骨架：

```rust
use clap::{Args, Parser, Subcommand};

#[derive(Parser, Debug)]
#[command(name = "order-cli", version, about = "订单查询运维 CLI")]
struct Cli {
    #[command(flatten)]
    global: GlobalArgs,
    #[command(subcommand)]
    command: Command,
}
#[derive(Args, Debug, Clone)]
struct GlobalArgs {
    #[arg(long, env = "ORDER_API_TOKEN", hide_env_values = true)]
    token: String, // 缺省时读 ORDER_API_TOKEN，帮助里不显示值
    #[arg(long, env = "ORDER_API_TIMEOUT_MS", default_value_t = 2000,
          value_parser = clap::value_parser!(u64).range(100..=60_000))]
    timeout_ms: u64, // 默认 2000，范围 100..=60000，越界由 clap 报错（退出码 2）
}
#[derive(Subcommand, Debug)]
enum Command {
    /// 查询订单详情
    Get { #[arg(value_parser = clap::value_parser!(u64).range(1..))] order_id: u64 },
}
```

| 属性 | 作用 | 常见坑 |
|---|---|---|
| `#[command(flatten)]` | 把公共参数结构体展开进父命令 | 全局参数写在子命令前后都能解析，但帮助里归在父命令 |
| `env = "..."` | 参数未传时读环境变量，需 `features = ["env"]` | 缺 `env` feature 编译失败；值会出现在 `--help`，除非 `hide_env_values` |
| `default_value_t` / `default_value` | 缺省值 | 与 `Option<T>` 二选一：写了默认值就分不清“没传”和“传了默认值” |
| `value_parser!(u64).range(1..)` | 解析时做类型与范围校验 | 越界由 clap 输出错误，退出码 2；`value_enum` 可限定枚举取值 |

### 5.2 `--help`、校验与跨字段检查

- `--help` / `-h` 输出到 stdout，退出码 0；`--version` 同理；参数缺失、未知参数、类型或范围错误由 clap 输出到 stderr，退出码 2，不会进入后续逻辑。
- clap 只做单字段校验；“连接超时不能大于总超时”这类跨字段规则在 `run()` 里检查，不满足时返回 `AppError::Config`，经 `exit_code()` 映射为退出码 2（完整代码见 `main.rs`）。

### 5.3 退出码与 tokio main 集成

`#[tokio::main]` 支持 `async fn main() -> ExitCode`：宏展开成“建运行时 + `block_on`”，把返回的 `ExitCode` 交给进程。`Cli::parse()` 处理用法错误（退出码 2）；`run(cli).await` 的 `Ok` 返回 `ExitCode::SUCCESS`，`Err` 把 `error[code]: message` 打印到 stderr 并返回 `ExitCode::from(err.exit_code())`。不要在异步代码里直接 `std::process::exit`，它会跳过析构与缓冲刷新，还让 `run()` 无法单测。

| 退出码 | 含义 | 触发示例 | stdout | stderr |
|---|---|---|---|---|
| 0 | 成功 | 查到订单并输出 JSON | JSON | 结构化日志 |
| 1 | 上游/业务失败 | 404、401、5xx 重试耗尽、响应解码失败 | 空 | 日志 + `error[...]` |
| 2 | 用法或配置错误 | 缺参数、`get abc`、超时越界、非法 base URL | 空 | clap 错误或 `error[CONFIG]` |
| 3 | 网络或超时 | 连接失败、超时重试耗尽 | 空 | 日志 + `error[TIMEOUT/CONNECT]` |

**数据走 stdout，日志和错误走 stderr**，脚本才能写 `order-cli get 1001 > order.json` 或 `order-cli get 1001 | jq .status`。

### 5.4 配置优先级：CLI > env > 文件 > 默认

clap 内置优先级正是“命令行 > 环境变量 > 默认值”；加上配置文件后变成四层。需要文件层时把字段写成 `Option<T>`、去掉 `default_value`，解析后合并：

```rust
#[derive(serde::Deserialize, Default)]
struct FileConfig { timeout_ms: Option<u64>, max_retries: Option<u32> }
let file = FileConfig::default(); // 实际由 serde_json 从配置文件读取
let timeout_ms = args.timeout_ms.or(file.timeout_ms).unwrap_or(2000); // CLI/env > 文件 > 默认
let max_retries = args.max_retries.or(file.max_retries).unwrap_or(2);
// 合并后再统一校验范围，否则文件里的 99999 会绕过 clap 的 value_parser
```

| 层 | 适合放什么 | 注意 |
|---|---|---|
| CLI | 本次覆盖、临时调试 | 会进 shell history 与 `ps`，不放密钥 |
| 环境变量 | 部署差异、密钥 | 统一大写加下划线；`hide_env_values = true` |
| 文件 | 多参数模板、团队共享 | 严格解码，未知字段报错；合并后再校验 |

> 边界：不要把 `default_value_t` 和配置文件混用：用户没传时 clap 填入默认值，代码就无法判断该不该被文件覆盖。要么全部走 clap 的 CLI/env/默认三层（案例做法），要么统一用 `Option<T>` 做四层合并。

## 六、常见故障排查

| 现象 | 原因 | 第一条检查 |
|---|---|---|
| 请求卡很久才失败 | 没设 `timeout` / `connect_timeout`，或只设了 `read_timeout` | 检查 builder 是否漏 `.timeout`；`curl -w '%{time_total}'` 对照 |
| curl 正常，程序连接超时 | 系统/环境代理拦截了内网地址；或 IPv6 走不通 | `env \| grep -i proxy`；`curl --noproxy '*'` 对照；必要时 `.no_proxy()` |
| 延迟抖动、下游看到大量新连接 | 每请求新建 `Client`、错误响应没读 body、服务端 `Connection: close` | 搜 `Client::new`；`ss -tan state time-wait \| wc -l`；抓包看握手次数 |
| 复用连接偶发 `connection closed before message completed` | 空闲连接被网关/NAT 先关，`pool_idle_timeout` 大于对端 keep-alive | 把 `pool_idle_timeout` 调到对端 keep-alive 以下 |
| TLS 报错，`is_connect()` 为真 | 缺中间证书、证书过期、域名不匹配、企业自签 CA 未信任 | `openssl s_client -connect host:443 -servername host </dev/null 2>/dev/null \| openssl x509 -noout -dates -issuer` |
| 下游 503 时 QPS 反而暴涨 | 重试无退避/无抖动、重试了 4xx、次数过大造成重试风暴 | 看日志里 `delay_ms` 与 `retryable`；`--max-retries 0` 复现对比 |
| 日志或错误里出现 token | 把 `Authorization` 放进默认头并打了 debug，或错误里带完整 URL | 认证头逐请求加；错误用 `without_url()`；只记 `safe_path` |
| `unexpected argument '--timeout'` | 参数名拼错或全局参数放错位置，或 4xx 被当成可重试 | `order-cli --help`、`order-cli get --help` 对照；检查 `is_retryable` |
| 脚本里退出码全是 1 或 0 | clap 错误被吞、`run()` 返回 `Result<(), Box<dyn Error>>` 后靠 `?` 退出 | 用 `Cli::parse()` + `ExitCode`；`echo $?` 验证四类退出码 |

**连接超时与读取超时的区分。** 连接超时说明 TCP/TLS 都没建起来，先查网络、代理、DNS、端口；读超时说明连接已建立但对端迟迟不回或响应很慢，先查下游耗时、慢查询和 `read_timeout` 是否小于下游 P99。两者都会得到 `is_timeout()`，日志里要分开记录阶段。

**连接复用失败。** 在同机压测里用 `ss -tan state time-wait | wc -l` 和 mock 服务的请求日志验证：一次运行 N 个请求，如果连接数接近 N 而不是 1，说明没复用。常见原因是错误分支没有读掉响应体，或者下游返回 `Connection: close`。

**TLS 握手失败。** reqwest 的错误链会给出根因（`UnknownIssuer`、`CertificateExpired`、`NotValidForName`），但 `is_connect()` 只看顶层分类；`RUST_LOG=debug` 看 `source` 链，或用上表的 `openssl s_client` 独立验证服务端证书链。

**重试风暴。** 出问题时先看是否所有实例在同一时刻重试：没有抖动时退避时间相同，流量呈尖峰。其次确认重试是按“每次尝试”还是“每个请求”计数，避免嵌套重试（网关一次 × 服务一次 × SDK 一次）把次数相乘。

**CLI 参数错误与退出码错误。** clap 用法错误退出码固定是 2，业务错误要自己映射；不要用 `Cli::try_parse().unwrap_or_default()` 吞掉错误，也不要让 `main` 返回 `Result` 直接打印 `Error: ...` 后退出（退出码是 1，和业务失败混在一起）。在测试和发布脚本里用 `echo $?` 或 `set -o pipefail` 验证。

> 边界：`RUST_LOG=debug` 能看到 reqwest/hyper 的连接细节，但也会输出请求头相关日志；生产排障结束立刻关掉，且不要把 debug 日志原样贴到公开工单。

## 七、最佳实践案例

![Rust HTTP客户端与CLI案例执行流程](./assets/04-Rust%20HTTP客户端与CLI/03-案例执行流程.svg)

### 7.1 案例背景

发布后值班同学要在 1 分钟内确认某笔订单的状态，现有做法是在跳板机上贴一条 `curl -H "Authorization: Bearer $TOKEN" https://api.example.com/orders/1001`。痛点有四个：没超时，下游抖动时一直挂着；401、404、503 都是一段 HTML，分不清；重试靠手速，还会把 404 也重试；token 粘在命令行里进了 history。

目标与约束：命令形如 `order-cli [全局参数] get <order_id>`；只重试幂等 GET 的超时、连接失败、429 和 5xx，指数退避 + 抖动并尊重 `Retry-After`；默认不跟随重定向、不读系统代理，成功响应限额 256 KiB、错误页只留 4 KiB；请求号 `x-request-id` 透传且重试复用同一个；stdout 只输出订单 JSON，stderr 输出日志与错误；退出码区分 0 成功、1 业务/上游失败、2 用法/配置错误、3 网络或超时。本地 mock 可复现，不依赖外网。

### 7.2 案例实操

目录四个文件：`Cargo.toml`、`src/main.rs`（clap 参数、装配、输出与退出码）、`src/client.rs`（reqwest 客户端、超时、限额、重试、请求号）、`src/error.rs`（错误分类与退出码映射），外加本地 mock 用的 `mock.py`。

`Cargo.toml`：

```toml
[package]
name = "order-cli"
version = "0.1.0"
edition = "2024"
rust-version = "1.85"

[dependencies]
clap = { version = "4.6", features = ["derive", "env"] }
reqwest = { version = "0.13", features = ["json"] }
serde = { version = "1", features = ["derive"] }
serde_json = "1"
thiserror = "2"
tokio = { version = "1.54", features = ["rt-multi-thread", "macros", "time"] }
tracing = "0.1"
tracing-subscriber = { version = "0.3", features = ["env-filter"] }
```

`src/error.rs`：

```rust
use std::time::Duration;
use thiserror::Error;

/// 面向运维的错误分类：决定退出码、日志 code 与是否重试。
#[derive(Debug, Error)]
pub enum AppError {
    #[error("请求超时：{0}")] Timeout(String),
    #[error("连接上游失败：{0}")] Connect(String),
    #[error("上游返回 {status}：{body}")]
    Status { status: u16, body: String, retry_after: Option<Duration> },
    #[error("响应解析失败：{0}")] Decode(String),
    #[error("响应体超过上限 {limit} 字节")] BodyTooLarge { limit: usize },
    #[error("其他 HTTP 错误：{0}")] Http(String),
    #[error("配置错误：{0}")] Config(String),
}
impl AppError {
    /// 只有超时、连接失败、429 和 5xx 值得重试。
    pub fn is_retryable(&self) -> bool {
        match self {
            AppError::Timeout(_) | AppError::Connect(_) => true,
            AppError::Status { status, .. } => *status == 429 || (500..=599).contains(status),
            _ => false,
        }
    }
    pub fn retry_after(&self) -> Option<Duration> {
        match self { AppError::Status { retry_after, .. } => *retry_after, _ => None }
    }
    pub fn code(&self) -> &'static str {
        match self {
            AppError::Timeout(_) => "TIMEOUT",
            AppError::Connect(_) => "CONNECT",
            AppError::Status { status: 404, .. } => "NOT_FOUND",
            AppError::Status { status: 401 | 403, .. } => "AUTH",
            AppError::Status { .. } => "UPSTREAM_STATUS",
            AppError::Decode(_) => "DECODE",
            AppError::BodyTooLarge { .. } => "BODY_TOO_LARGE",
            AppError::Http(_) => "HTTP",
            AppError::Config(_) => "CONFIG",
        }
    }
    /// 0 成功；1 业务/上游失败；2 用法或配置错误；3 网络或超时。
    pub fn exit_code(&self) -> u8 {
        match self {
            AppError::Timeout(_) | AppError::Connect(_) => 3,
            AppError::Config(_) => 2,
            _ => 1,
        }
    }
}

/// 把 reqwest 错误映射为可判定的分类，并保留最内层原因。
pub fn classify_reqwest(err: reqwest::Error) -> AppError {
    let (timeout, connect, decode) = (err.is_timeout(), err.is_connect(), err.is_decode());
    let err = err.without_url(); // 不带 URL，避免 query 里的签名进入日志
    let mut msg = err.to_string();
    let mut source = std::error::Error::source(&err);
    while let Some(cause) = source {
        msg.push_str(": ");
        msg.push_str(&cause.to_string());
        source = cause.source();
    }
    // 连接超时同时满足 is_timeout 和 is_connect，所以先判 timeout
    match (timeout, connect, decode) {
        (true, ..) => AppError::Timeout(msg),
        (_, true, ..) => AppError::Connect(msg),
        (_, _, true) => AppError::Decode(msg),
        _ => AppError::Http(msg),
    }
}
```

`src/client.rs`：

```rust
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use reqwest::{
    Client, Response, Url,
    header::{ACCEPT, RETRY_AFTER, USER_AGENT},
    redirect::Policy,
};
use serde::{Deserialize, Serialize};
use crate::error::{AppError, classify_reqwest};

const MAX_BODY_BYTES: usize = 256 * 1024;
const MAX_ERROR_BODY_BYTES: usize = 4 * 1024;
const MAX_RETRY_AFTER: Duration = Duration::from_secs(5);
const BASE_BACKOFF_MS: u64 = 200;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Order { pub id: u64, pub status: String, pub amount_cents: i64, pub currency: String }
pub struct ClientConfig {
    pub base_url: String, pub token: String, pub timeout: Duration,
    pub connect_timeout: Duration, pub max_retries: u32,
}
pub struct OrderClient { http: Client, base_url: Url, token: String, max_retries: u32 }

impl OrderClient {
    pub fn new(cfg: ClientConfig) -> Result<Self, AppError> {
        let mut base_url = Url::parse(&cfg.base_url)
            .map_err(|e| AppError::Config(format!("--base-url 不是合法 URL：{e}")))?;
        if !matches!(base_url.scheme(), "http" | "https") {
            return Err(AppError::Config(format!("不支持的协议：{}", base_url.scheme())));
        }
        if base_url.query().is_some() || base_url.fragment().is_some() {
            return Err(AppError::Config("--base-url 不能带 query 或 fragment".into()));
        }
        // 补尾斜杠：否则 Url::join("api/orders/1") 会替换掉最后一段路径
        if !base_url.path().ends_with('/') {
            base_url.set_path(&format!("{}/", base_url.path()));
        }
        // Client 内部持有连接池：进程内只建一个，clone 只增加 Arc 计数
        let http = Client::builder()
            .connect_timeout(cfg.connect_timeout)
            .read_timeout(cfg.timeout)
            .timeout(cfg.timeout)
            .pool_idle_timeout(Duration::from_secs(90))
            .pool_max_idle_per_host(8)
            .redirect(Policy::none()) // 3xx 当失败处理
            .no_proxy() // 内网 API 不走系统/环境代理
            .default_headers(default_headers())
            .build()
            .map_err(|e| AppError::Config(format!("构建 HTTP 客户端失败：{e}")))?;
        Ok(Self { http, base_url, token: cfg.token, max_retries: cfg.max_retries })
    }

    pub async fn get_order(&self, order_id: u64, request_id: &str) -> Result<Order, AppError> {
        let url = self.base_url.join(&format!("api/orders/{order_id}"))
            .map_err(|e| AppError::Config(format!("拼接订单 URL 失败：{e}")))?;
        let mut attempt = 0;
        loop {
            attempt += 1;
            let started = Instant::now();
            let result = self.try_get(&url, request_id).await;
            let latency_ms = started.elapsed().as_millis() as u64;
            match result {
                Ok((order, status)) => {
                    tracing::info!(request_id, attempt, status, latency_ms, order_id, "order fetched");
                    return Ok(order);
                }
                Err(err) => {
                    let retryable = err.is_retryable();
                    tracing::warn!(request_id, attempt, latency_ms, retryable,
                        code = err.code(), error = %err, "request failed");
                    if !retryable || attempt > self.max_retries {
                        return Err(err);
                    }
                    let delay = retry_delay(attempt, err.retry_after());
                    tracing::info!(request_id, attempt, delay_ms = delay.as_millis() as u64, "retrying");
                    tokio::time::sleep(delay).await;
                }
            }
        }
    }

    async fn try_get(&self, url: &Url, request_id: &str) -> Result<(Order, u16), AppError> {
        let resp = self.http.get(url.clone())
            .bearer_auth(&self.token)
            .header("x-request-id", request_id) // 重试复用同一个 id，下游按 id 聚合
            .send().await.map_err(classify_reqwest)?;
        let status = resp.status();
        if status.is_success() {
            let body = read_limited(resp, MAX_BODY_BYTES).await?;
            let order = serde_json::from_slice(&body)
                .map_err(|e| AppError::Decode(format!("订单响应不是合法 JSON：{e}")))?;
            return Ok((order, status.as_u16()));
        }
        let retry_after = resp.headers().get(RETRY_AFTER)
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.trim().parse::<u64>().ok())
            .map(Duration::from_secs);
        // 错误页只留前 4 KiB，够排障又不会读进整页 HTML
        let body = read_limited(resp, MAX_ERROR_BODY_BYTES).await
            .map(|b| String::from_utf8_lossy(&b).trim().to_string()).unwrap_or_default();
        Err(AppError::Status { status: status.as_u16(), body, retry_after })
    }
}

fn default_headers() -> reqwest::header::HeaderMap {
    let mut h = reqwest::header::HeaderMap::new();
    h.insert(USER_AGENT, reqwest::header::HeaderValue::from_static("order-cli/0.1"));
    h.insert(ACCEPT, reqwest::header::HeaderValue::from_static("application/json"));
    h
}

/// 有上限地读 body：先看 Content-Length，再按块累加，超限立即中止。
async fn read_limited(mut resp: Response, limit: usize) -> Result<Vec<u8>, AppError> {
    if resp.content_length().is_some_and(|len| len > limit as u64) {
        return Err(AppError::BodyTooLarge { limit });
    }
    let mut buf = Vec::new();
    while let Some(chunk) = resp.chunk().await.map_err(classify_reqwest)? {
        if buf.len() + chunk.len() > limit {
            return Err(AppError::BodyTooLarge { limit });
        }
        buf.extend_from_slice(&chunk);
    }
    Ok(buf)
}

/// 指数退避 + 抖动；有 Retry-After 时优先，但封顶 5 秒。
fn retry_delay(attempt: u32, retry_after: Option<Duration>) -> Duration {
    if let Some(d) = retry_after { return d.min(MAX_RETRY_AFTER); }
    let shift = attempt.saturating_sub(1).min(5); // 200, 400, 800, 1600, 3200ms
    let base_ms = BASE_BACKOFF_MS.saturating_mul(1u64 << shift);
    let jitter_ms = SystemTime::now().duration_since(UNIX_EPOCH)
        .map(|d| u64::from(d.subsec_nanos()) % 100).unwrap_or(0);
    Duration::from_millis(base_ms + jitter_ms)
}
```

`src/main.rs`：

```rust
mod client;
mod error;

use std::process::ExitCode;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use clap::{Args, Parser, Subcommand};
use tracing_subscriber::EnvFilter;
use crate::client::{ClientConfig, OrderClient};
use crate::error::AppError;

#[derive(Parser, Debug)]
#[command(name = "order-cli", version, about = "订单查询运维 CLI")]
struct Cli {
    #[command(flatten)]
    global: GlobalArgs,
    #[command(subcommand)]
    command: Command,
}
#[derive(Args, Debug, Clone)]
struct GlobalArgs {
    /// 订单 API 基址
    #[arg(long, env = "ORDER_API_BASE_URL", default_value = "http://127.0.0.1:8080")]
    base_url: String,
    /// 访问令牌；只从 --token 或 ORDER_API_TOKEN 读取
    #[arg(long, env = "ORDER_API_TOKEN", hide_env_values = true)]
    token: String,
    /// 单次尝试的总超时（毫秒），同时作为读超时
    #[arg(long, env = "ORDER_API_TIMEOUT_MS", default_value_t = 2000,
          value_parser = clap::value_parser!(u64).range(100..=60_000))]
    timeout_ms: u64,
    /// 建立连接的超时（毫秒）
    #[arg(long, env = "ORDER_API_CONNECT_TIMEOUT_MS", default_value_t = 500,
          value_parser = clap::value_parser!(u64).range(50..=10_000))]
    connect_timeout_ms: u64,
    /// 失败后的最大重试次数（只重试幂等的 GET 与临时故障）
    #[arg(long, env = "ORDER_API_MAX_RETRIES", default_value_t = 2,
          value_parser = clap::value_parser!(u32).range(0..=5))]
    max_retries: u32,
    /// 透传给下游的 x-request-id；不传则本地生成
    #[arg(long, env = "ORDER_REQUEST_ID")]
    request_id: Option<String>,
}
#[derive(Subcommand, Debug)]
enum Command {
    /// 查询订单详情
    Get {
        /// 订单号（正整数）
        #[arg(value_parser = clap::value_parser!(u64).range(1..))]
        order_id: u64,
    },
}

#[tokio::main]
async fn main() -> ExitCode {
    tracing_subscriber::fmt().with_writer(std::io::stderr).with_target(false).with_ansi(false)
        .with_env_filter(EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")))
        .init();
    let cli = Cli::parse(); // 用法错误由 clap 打印并以退出码 2 退出
    match run(cli).await {
        Ok(()) => ExitCode::SUCCESS,
        Err(err) => {
            eprintln!("error[{}]: {err}", err.code()); // 错误只写 stderr，stdout 留给数据
            ExitCode::from(err.exit_code())
        }
    }
}

async fn run(cli: Cli) -> Result<(), AppError> {
    let Cli { global, command } = cli;
    // 跨字段校验：clap 的 value_parser 只管单个字段
    if global.connect_timeout_ms > global.timeout_ms {
        return Err(AppError::Config(format!(
            "--connect-timeout-ms ({}) 不能大于 --timeout-ms ({})",
            global.connect_timeout_ms, global.timeout_ms
        )));
    }
    let request_id = match global.request_id {
        Some(id) => { validate_request_id(&id)?; id }
        None => generate_request_id(),
    };
    let client = OrderClient::new(ClientConfig {
        base_url: global.base_url, token: global.token,
        timeout: Duration::from_millis(global.timeout_ms),
        connect_timeout: Duration::from_millis(global.connect_timeout_ms),
        max_retries: global.max_retries,
    })?;
    match command {
        Command::Get { order_id } => {
            let order = client.get_order(order_id, &request_id).await?;
            let text = serde_json::to_string_pretty(&order)
                .map_err(|e| AppError::Decode(format!("输出 JSON 失败：{e}")))?;
            println!("{text}");
            Ok(())
        }
    }
}

/// 外部传入的请求号只允许 1–64 位 ASCII 字母、数字和 - _ .，防止日志注入。
fn validate_request_id(id: &str) -> Result<(), AppError> {
    let ok = (1..=64).contains(&id.len())
        && id.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'));
    if ok { Ok(()) } else { Err(AppError::Config("--request-id 只允许 1–64 位字母、数字和 - _ .".into())) }
}

fn generate_request_id() -> String {
    static SEQ: AtomicU64 = AtomicU64::new(1);
    let ms = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    format!("cli-{ms}-{}", SEQ.fetch_add(1, Ordering::Relaxed))
}
```

`mock.py`（只用 Python 标准库；1001 正常，1002 睡 3 秒模拟慢接口，1003 首次 503 后成功，其余 404）：

```python
import json, sys, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
HITS = {}
def reply(h, code, obj):
    body = json.dumps(obj, ensure_ascii=False).encode()
    h.send_response(code); h.send_header("Content-Type", "application/json")
    h.send_header("Content-Length", str(len(body))); h.end_headers()
    try: h.wfile.write(body)
    except BrokenPipeError: pass  # 客户端已超时断开
class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_GET(self):
        oid = self.path.rsplit("/", 1)[-1]
        print(f"mock: GET {self.path} x-request-id={self.headers.get('X-Request-Id', '-')}",
              file=sys.stderr, flush=True)
        if oid == "1001": return reply(self, 200, {"id": 1001, "status": "paid", "amount_cents": 12800, "currency": "CNY"})
        if oid == "1002":
            time.sleep(3)
            return reply(self, 200, {"id": 1002, "status": "shipped", "amount_cents": 5000, "currency": "CNY"})
        if oid == "1003":
            HITS[oid] = HITS.get(oid, 0) + 1
            if HITS[oid] == 1: return reply(self, 503, {"code": "UNAVAILABLE", "message": "try again"})
            return reply(self, 200, {"id": 1003, "status": "paid", "amount_cents": 990, "currency": "CNY"})
        reply(self, 404, {"code": "NOT_FOUND", "message": f"order {oid} not found"})
ThreadingHTTPServer(("127.0.0.1", 8080), H).serve_forever()
```

编译、启动模拟服务，并核对 `--help`（退出码 0，帮助只显示 `[env: ORDER_API_TOKEN]`，不显示值）：

```bash
cargo build --release
python3 mock.py 2> mock.log &
export ORDER_API_TOKEN=dev-token      # 生产从密钥管理注入，这里只是本地演示
./target/release/order-cli --help | head -6   # 首行 Usage: order-cli [OPTIONS] --token <TOKEN> <COMMAND>
```

正常查询（1001）。日志在 stderr、数据在 stdout，终端里混排如下：

```bash
./target/release/order-cli --request-id demo-1001 get 1001; echo "exit=$?"
```

```text
INFO order fetched request_id="demo-1001" attempt=1 status=200 latency_ms=1 order_id=1001
{
  "id": 1001,
  "status": "paid",
  "amount_cents": 12800,
  "currency": "CNY"
}
exit=0
```

超时查询（1002 等 3 秒，单次预算 300ms，默认最多重试 2 次）。`--connect-timeout-ms` 默认 500 大于 300 会被跨字段校验拒绝，所以一起显式给出：

```bash
./target/release/order-cli --connect-timeout-ms 200 --timeout-ms 300 \
  --request-id demo-timeout get 1002; echo "exit=$?"
```

```text
WARN request failed request_id="demo-timeout" attempt=1 latency_ms=301 retryable=true code="TIMEOUT" error=请求超时：error sending request: operation timed out
INFO retrying request_id="demo-timeout" attempt=1 delay_ms=200
WARN request failed request_id="demo-timeout" attempt=2 latency_ms=303 retryable=true code="TIMEOUT" error=请求超时：error sending request: operation timed out
INFO retrying request_id="demo-timeout" attempt=2 delay_ms=400
WARN request failed request_id="demo-timeout" attempt=3 latency_ms=302 retryable=true code="TIMEOUT" error=请求超时：error sending request: operation timed out
error[TIMEOUT]: 请求超时：error sending request: operation timed out
exit=3
```

超时发生在“等响应头”阶段，三次尝试都带同一个 `request_id=demo-timeout`，`mock.log` 里有三行相同的 `x-request-id`；总耗时约 1.5 秒（`3 × 300ms + 200ms + 400ms + 抖动`）。为排版紧凑，上面日志行省略了时间戳前缀，实际输出带 RFC 3339 时间；`delay_ms` 的抖动每次略有不同，`latency_ms` 也随机器略有波动。

404 查询（9999）。确定性失败，只尝试一次：

```bash
./target/release/order-cli --request-id demo-404 get 9999; echo "exit=$?"
```

```text
WARN request failed request_id="demo-404" attempt=1 latency_ms=2 retryable=false code="NOT_FOUND" error=上游返回 404：{"code": "NOT_FOUND", "message": "order 9999 not found"}
error[NOT_FOUND]: 上游返回 404：{"code": "NOT_FOUND", "message": "order 9999 not found"}
exit=1
```

用法与配置错误（退出码 2，stdout 为空）：`order-cli get abc` 输出 `error: invalid value 'abc' for '<ORDER_ID>': invalid digit found in string`；`--request-id 'a b'` 输出 `error[CONFIG]: 配置错误：--request-id 只允许 1–64 位字母、数字和 - _ .`。另外，1003 首次 503 会在约 200ms 退避后第二次尝试成功（`attempt=2 status=200`，退出码 0）；环境变量 `ORDER_API_TIMEOUT_MS=200` 配命令行 `--timeout-ms 5000` 查询 1002 能成功，证明 CLI 覆盖 env。

### 7.3 案例结果

正常查询 1ms 返回结构化 JSON、退出码 0；慢接口在 300ms 预算下重试 2 次后以退出码 3 失败；404 只请求一次、退出码 1；503 退避后第二次成功；用法错误退出码 2。`mock.log` 证明每次重试携带同一个 `x-request-id`，`http_proxy` 指向坏地址时 `.no_proxy()` 仍能访问本地服务。

| 指标 | 旧 curl 脚本 | order-cli |
|---|---|---|
| 超时 | 无，可能永久挂起 | connect/read/total 三层，单次上限可调 |
| 重试 | 手工，404 也重试 | 仅 GET 的临时故障，指数退避 + 抖动 |
| 错误区分 | 一段 HTML | 结构化 code + 四类退出码 |
| 响应体上限 | 无 | 成功 256 KiB，错误 4 KiB |
| 凭据 | 写在命令行 | `ORDER_API_TOKEN` 环境变量，帮助不显示值 |

失败模式与复盘：

- 第一版把 `--timeout-ms` 设成 300 却忘了连接超时默认 500，运行时直接报跨字段错误；单字段 `value_parser` 不够，跨字段约束必须显式校验并给退出码 2，案例里保留了这条检查。
- 第一版对所有 `send()` 错误统一返回字符串，CLI 只能以 1 退出，脚本无法区分超时和 404；按 `classify_reqwest` + `AppError` 分类后，超时退出 3、404 退出 1、用法错误退出 2。
- 第一版用 `resp.json()` 直接解析且对 404 也重试；改为限额读取并按状态码分类后，日志里 `retryable=false` 一眼可见。
- 第一版 `.map_err(|e| AppError::Http(e.to_string()))` 把 URL 带进日志，改用 `without_url()` 并保留 `source` 链后既脱敏又能看到 `Connection refused` 这类根因；请求号原本在循环内生成，三次重试在 mock 日志里是三个不同 id，移到循环外复用一个后解决。

> 边界：案例把 `read_timeout` 与 `timeout` 取同一值（都来自 `--timeout-ms`），为了 CLI 参数少、行为可预期；常驻服务里两者应分别配置，流式接口不设总超时而只设 `read_timeout`。案例也没有引入配置文件层，需要四层优先级时按 5.4 把字段改成 `Option<T>` 再合并。
