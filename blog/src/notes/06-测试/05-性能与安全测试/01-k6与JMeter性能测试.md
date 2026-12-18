---
title: "k6与JMeter性能测试"
category: "06-测试"
---

# k6与JMeter性能测试

> 这篇从性能测试回答什么问题讲起，先固定 QPS、并发、P50/P95/P99、错误率和资源消耗的口径，再按基准、负载、压力、稳定性、容量、尖峰六类测试展开，用 k6 写出能进 CI 的脚本与场景，用 JMeter 做对照，最后落到压测环境、分层瓶颈定位、故障排查表和一次大促前订单接口容量验证。
>
> 学完能独立设计并执行性能测试，读懂 k6 与 JMeter 的报告，按层次定位应用、JVM、数据库、Redis 和网络层的瓶颈，并用数据给出容量结论。

## 一、性能测试的定位与边界

![k6与JMeter性能测试技术全景](./assets/01-k6与JMeter性能测试/01-技术全景.svg)

**核心判断**：性能测试回答的是“在明确的硬件、数据和流量模型下，系统能否守住延迟与错误率目标，以及先从哪里坏”，不是“跑一个好看的分数”。没有 SLO、没有流量模型、没有监控数据的压测，只能算一次有并发量的接口调用。

### 1.1 性能测试回答什么

一次合格的性能测试要回答五个问题：预期峰值流量下延迟和错误率是否满足 SLO；守住 SLO 时最多能扛多少 QPS、拐点在哪里；超过设计负载后是快速失败、排队变慢还是雪崩，流量回落后能否恢复；长时间运行时内存、GC、连接池、文件句柄是否泄漏或延迟漂移；瓶颈在压测机、网关、应用、JVM、数据库、Redis 还是网络。

### 1.2 性能测试、稳定性测试、容量测试与“压测”

“压测”是口语统称，落到验收标准上必须说清是哪一种测试，否则结果无法复用：

| 概念 | 回答的问题 | 负载特征 | 主要产出 | 常见误区 |
|---|---|---|---|---|
| 性能测试 | 总称：负载下的延迟、吞吐与资源表现 | 按测试类型而定 | 指标报告与瓶颈结论 | 把单接口结果当系统容量 |
| 基准测试 | 当前版本、当前环境下的指标基线 | 1–2 VU 或极低到达率 | 可比较的基线数据 | 用平均响应时间做版本对比 |
| 负载测试 | 预期峰值下是否满足 SLO | 预期峰值的 80%–100% | 是否通过的结论 | 只压到峰值的 30% |
| 压力测试 | 超过设计负载后哪里先崩、能否恢复 | 持续加码直到 SLO 破坏 | 拐点、失败模式、恢复时间 | 崩了不记录就直接停 |
| 稳定性测试 | 长时间运行会不会泄漏或变慢 | 峰值的 70%–80%，2–24 小时 | 延迟漂移、内存与连接趋势 | 只跑 10 分钟就宣称稳定 |
| 容量测试 | 守住 SLO 的最大吞吐与余量 | 阶梯加压，每级稳定运行 | 容量水位、扩容倍数 | 用压测机瓶颈低估被测系统 |
| 尖峰测试 | 瞬时突增流量的表现与恢复能力 | 低负载中突然拉高再回落 | 限流、排队、扩缩容表现 | 没有前置低负载阶段 |

### 1.3 测试闭环与类型关系

![测试闭环与类型关系](./assets/01-k6与JMeter性能测试/02-测试闭环与类型关系.svg)

顺序不能乱：基准测试证明脚本和环境没问题；负载测试证明预期峰值能过；容量和压力测试才去试探边界；稳定性测试验证长时间没有慢性劣化；尖峰测试验证弹性与限流。跳过基准直接压峰值，出了问题分不清是脚本写错、环境配错还是系统真慢。

> 边界：性能测试不验证业务正确性（checks 只能拦住明显错误），不替代容量规划、混沌工程和全链路生产压测。生产环境的全链路压测需要单独的流量染色、影子库和数据隔离方案，不能在白天对线上真实写入接口直接施压。第三方支付、短信、物流回调等外部依赖，要么用契约等价的挡板，要么按真实配额限速，不能假设对方无限容量。

> 版本基线（2026-11）：k6 1.x（v1.0 之后脚本 API 稳定，本文按 1.x 语法编写）；Apache JMeter 5.6.x；被测应用 JDK 21、Spring Boot 3.5；MySQL 8.4；Redis 7.4；压测机与被测机分离部署，Ubuntu 24.04 LTS 或 Rocky Linux 9。

## 二、指标口径：QPS、并发与分位数

**核心判断**：性能报告里最贵的错误不是数字难看，而是口径不一致。QPS 按成功请求还是全部请求算、并发指线程数还是在途请求数、P95 是单机聚合还是整体聚合，任何一个没写清，结论就会被推翻。

### 2.1 QPS、RPS、TPS 与吞吐量

| 指标 | 定义 | 口径要点 |
|---|---|---|
| QPS / RPS | 每秒请求数（Requests Per Second） | 写清是“总请求”还是“成功请求”；一次下单可能包含登录、查库存、下单多个请求 |
| TPS | 每秒业务事务数（Transactions Per Second） | 一笔订单是一 TPS，落到数据库可能是多次写操作 |
| 吞吐量 | 单位时间处理的数据量，如 MB/s、条/s | 与 QPS 不是一回事，必须注明单位 |
| 并发 | 同时在系统里的请求或用户数 | 区分 VU 数、在途请求数、TCP 连接数；k6 的 VU 是执行迭代的工作协程，不等于业务并发用户 |

闭模型与开模型先分清：

- **闭模型**：固定 VU 或线程，上一次请求完成后才开始下一次，QPS 随响应时间变慢而自动下降。k6 的 `constant-vus` / `ramping-vus` 和 JMeter 线程组都是闭模型；
- **开模型**：固定到达率，比如每秒 360 个请求，不管系统变慢都按这个速率发。k6 的 `constant-arrival-rate` / `ramping-arrival-rate` 是开模型，更适合模拟真实用户到达和大促流量。

Little's Law 把三个量绑在一起：

```text
并发（在途请求数） = 吞吐（QPS） × 平均响应时间（秒）
平均响应时间（秒） = 并发 ÷ QPS
```

例：开模型 360 QPS、平均响应时间 95 ms，系统平均同时在途 `360 × 0.095 ≈ 34` 个请求。闭模型 50 VU、每个迭代包含 150 ms 请求与 50 ms 思考时间，理论上限 `50 ÷ 0.2 = 250 QPS`。JMeter 同理：20 个线程、平均 120 ms 响应加 100 ms 定时器，上限约 `20 ÷ 0.22 ≈ 91 QPS`。

### 2.2 响应时间与分位数

| 指标 | 含义 | 什么时候看 |
|---|---|---|
| 平均响应时间（avg） | 全部请求的算术平均 | 只看趋势，不能作为验收标准，长尾会被平均掉 |
| P50（中位数） | 50% 的请求快于该值 | 看典型用户体验 |
| P90 / P95 | 90% / 95% 的请求快于该值 | 负载测试和 SLO 最常用的验收线 |
| P99 | 99% 的请求快于该值 | 看长尾、GC 停顿、锁等待、慢查询 |
| Max | 最慢的一次请求 | 排查异常超时，样本少时噪声大 |

分位数有三个陷阱：

1. **样本量不足**：100 个请求的 P99 就是最大值。验收 P99 至少准备上万次请求；尖峰或低频接口用 P95 加 Max 和错误数一起看。
2. **聚合方式错误**：不能把两台机器的 P95 求平均。正确做法是合并原始延迟样本重新计算分位数，或使用支持直方图合并的 HdrHistogram / Prometheus histogram。
3. **时间段截断**：k6 的汇总 P95 是整个测试期的聚合值，可能掩盖“第 8 分钟开始劣化”。看时间趋势用 `--out` 导出时序或接 Prometheus/Grafana。

### 2.3 错误率与资源消耗

错误率要分层统计，不能只看 HTTP 状态码：

| 层次 | 定义 | 采集方式 |
|---|---|---|
| 传输/协议错误 | 超时、连接重置、DNS 失败、TLS 失败 | k6 计入 `http_req_failed` 与 `http_req_duration` |
| HTTP 错误 | 非 2xx/3xx，尤其是 429、500、502、503、504 | k6 `http_req_failed`（4xx/5xx 都算失败） |
| 业务错误 | HTTP 200 但 `code` 非成功，如库存不足、风控拒绝、幂等冲突 | 自定义 `Rate` 指标，如 `order_business_failed` |
| 断言失败 | 状态码、响应字段不符合预期 | k6 `checks`，通过率通常要求高于 99% 或 99.5% |

资源消耗至少覆盖四类，记录“峰值 / 饱和点 / 平均值”，不要只记平均 CPU：计算（CPU 使用率、Load Average、上下文切换、steal）；内存（RSS、JVM 堆与 Metaspace、GC 频率与暂停、页缓存）；连接与线程（Tomcat 工作线程 busy 数、HikariCP 活跃/等待连接、MySQL `Threads_running`、Redis `connected_clients`、TIME_WAIT 数量）；I/O 与网络（磁盘 IOPS/await、网络吞吐与丢包重传、带宽是否打满）。CPU 到 70%–80% 就要当作容量预警；线程池队列、连接池 pending、DB 锁等待这类排队指标比 CPU 更早暴露饱和。

## 三、测试类型：从基准到尖峰

**核心判断**：六类测试的差别不在工具，而在“负载形状 + 持续时间 + 通过标准”。先写清这三项，再决定用 k6 还是 JMeter。

| 类型 | 关键配置 | 典型时长 | 通过标准示例 |
|---|---|---|---|
| 基准测试 | 1–2 VU 或 5 QPS，固定数据量与配置 | 1–3 分钟 | 无错误、数据可重复、延迟基线入库 |
| 负载测试 | 到达率或 VU 按预期峰值运行，含匀速爬坡 | 15–60 分钟 | P95 ≤ 300 ms、P99 ≤ 500 ms、业务失败率 < 0.5%、资源水位 < 70% |
| 压力测试 | 阶梯越过预期峰值，每级 3–5 分钟，直至 SLO 破坏 | 30–60 分钟 | 记录拐点 QPS、首个失败原因、限流是否生效、回落后 5 分钟内恢复 |
| 稳定性测试 | 预期峰值的 70%–80%，恒定负载 | 2–8 小时（核心服务 24 小时） | P95 不随时间漂移、Full GC 后老年代不持续上涨、连接数不泄漏 |
| 容量测试 | 从低到高阶梯加压，每级稳定 5–10 分钟 | 1–2 小时 | 满足 SLO 的最大 QPS、对应资源水位、单实例容量、扩容余量 |
| 尖峰测试 | 低负载 5 分钟 → 30 秒内拉到峰值 2–3 倍 → 保持 2 分钟 → 回落 | 10–15 分钟 | 限流/排队保护生效、无雪崩、回落后恢复正常延迟 |

### 3.1 设计一次测试的六个步骤

1. **写 SLO**：把“快一点”翻译成可测数字，例如“下单接口 360 QPS 下 P95 ≤ 300 ms、P99 ≤ 500 ms、业务失败率 < 0.5%”。
2. **建模流量**：画清用户从浏览到下单的路径与比例，例如浏览商品 60%、查库存 20%、下单 10%、查订单 10%；思考时间按真实操作估计；热点 SKU 按二八分布。
3. **准备数据**：测试库数据量接近生产（至少同一数量级）。20 万行和 3000 万行上的同一条 SQL 执行计划可能完全不同；账号、地址、库存、优惠券提前铺好，避免压测时库存耗尽把业务失败误当性能问题。
4. **准备环境**：版本、JVM 参数、连接池、中间件配置尽可能与生产一致；压测机独立；关闭无关任务；监控先接好再施压。
5. **先基准再全量**：先 1–2 VU 跑通脚本和断言，再逐级加载；每级之间至少等指标稳定 2–3 分钟。
6. **记录与复盘**：保存脚本版本、数据快照大小、配置、命令、汇总 JSON/JTL、监控截图与瓶颈结论，结果要能被下一个人复现。

### 3.2 不要把思考时间写成 0

闭模型里去掉 `sleep`，等于让每个 VU 以最快速度循环，测到的是“无限用户同时点按钮”的压力。开模型下到达率已经包含用户行为和思考时间的综合结果，脚本里通常不再额外 sleep。两种模型选一种并写清，不要混着用。

## 四、k6 安装与最小验证

### 4.1 安装

| 环境 | 安装方式 | 适用场景 |
|---|---|---|
| macOS | `brew install k6` | 本机开发与冒烟 |
| Ubuntu 24.04/26.04 | 官方 apt 仓库（按官方文档添加 GPG 与源）或 GitHub Release 二进制 | CI 与压测机 |
| Rocky Linux 9/10 | 下载官方 Linux amd64/arm64 压缩包解压到 `/usr/local/bin` | 压测机 |
| Docker | `docker run --rm -i grafana/k6:1.0.0 run - < script.js` | 免安装、CI 临时执行 |
| Kubernetes | k6 Operator 或 Grafana Cloud k6 | 大规模分布式压测 |

```bash
# 文件：infra/install-k6.sh（macOS 用 brew；Linux 用官方压缩包，版本号以 Release 为准）
brew install k6
K6_VERSION=1.0.0
curl -fLo k6.tar.gz "https://github.com/grafana/k6/releases/download/v${K6_VERSION}/k6-v${K6_VERSION}-linux-amd64.tar.gz"
sudo tar -xzf k6.tar.gz -C /usr/local/bin --strip-components=1 "k6-v${K6_VERSION}-linux-amd64/k6"
k6 version
```

预期输出：

```text
k6 v1.0.0 (go1.24.2, linux/amd64)
```

> 边界：k6 OSS 单进程没有内置分布式调度，单台压测机适合几百到几千 QPS 的 HTTP 场景；需要多机时用 k6 Operator 或把同一场景拆到多台压测机并合并原始样本。k6 浏览器模块只适合小规模真实浏览器场景，不能替代 HTTP 协议压测。

### 4.2 最小脚本与运行

```javascript
// 文件：perf/smoke.js
import http from 'k6/http';
import { check, sleep } from 'k6';

export const options = {
  vus: 1,
  duration: '5s',
  thresholds: {
    http_req_failed: ['rate<0.01'],     // 失败率低于 1%，否则退出码 99
    http_req_duration: ['p(95)<300'],   // 95% 的请求在 300ms 内
    checks: ['rate>0.99'],
  },
};

export default function () {
  const baseUrl = __ENV.BASE_URL || 'http://127.0.0.1:8080';
  const res = http.get(`${baseUrl}/actuator/health`, { tags: { api: 'health' } });
  check(res, {
    'status is 200': (r) => r.status === 200,
    'status is UP': (r) => r.body.includes('"status":"UP"'),
  });
  sleep(1);
}
```

```bash
# 文件：perf/run-smoke.sh（仓库根目录执行，被测服务需先启动）
k6 run -e BASE_URL=http://127.0.0.1:8080 perf/smoke.js
```

预期输出（摘录，数值随机器变化）：

```text
     ✓ status is 200
     ✓ status is UP

     checks.........................: 100.00% 5 out of 5
     http_req_duration..............: avg=2.31ms min=1.8ms med=2.2ms max=6.4ms p(90)=3.1ms p(95)=3.9ms
       { api:health }...............: avg=2.31ms min=1.8ms med=2.2ms max=6.4ms p(90)=3.1ms p(95)=3.9ms
     http_req_failed................: 0.00%  0 out of 5
     http_reqs......................: 5      0.99/s
     iterations.....................: 5      0.99/s
     vus............................: 1      min=1 max=1
     vus_max........................: 1      min=1 max=1
```

看到 `checks` 100%、`http_req_failed` 0%、各项阈值前没有叉号，才算最小闭环通过。阈值被突破时 k6 打印 `thresholds on metrics ... have been crossed` 并以退出码 99 结束，CI 直接用退出码做门禁。需要存档结果时在脚本里加 `handleSummary` 导出 JSON（见 5.7），或用 `--summary-export=perf/reports/smoke-summary.json` 输出汇总、`--out json=perf/reports/smoke-raw.json` 输出逐请求原始数据。

## 五、k6 脚本结构、场景与结果解读

### 5.1 脚本生命周期

![脚本生命周期](./assets/01-k6与JMeter性能测试/03-脚本生命周期.svg)

| 阶段 | 执行次数 | 放什么 | 不要放什么 |
|---|---|---|---|
| 全局/init | 每个 VU 一次 | import、options、自定义指标、`open()` 读测试数据、共享常量 | 压测期间返回的登录态写回全局（各 VU 内存隔离） |
| `setup()` | 整个测试一次 | 批量登录拿 Token、准备测试账号、查基础数据 | 单用户专属数据（并发会互相干扰） |
| `default` / 命名 exec 函数 | 每个 VU 反复执行 | 业务请求、断言、自定义指标、思考时间 | 跨迭代共享的非必要全局可变状态 |
| `teardown()` | 整个测试一次 | 清理测试数据、输出汇总信息 | 长时间阻塞操作 |
| `handleSummary()` | 整个测试一次 | 导出 JSON、HTML 摘要 | 在这里发网络请求 |

### 5.2 VU、迭代与脚本状态

- `__VU` 是当前 VU 编号（从 1 开始），`__ITER` 是当前 VU 的第几次迭代（从 0 开始），适合生成唯一幂等键、分配测试账号，例如 `` `k6-${__VU}-${__ITER}` ``；
- init 阶段声明的普通对象在每个 VU 里是独立副本，不能拿来汇总全局计数；跨 VU 汇总用自定义指标或输出文件；
- 测试数据文件在 init 用 `open('./users.json')` 读取，每个 VU 都会读一次会占内存；大文件用 `SharedArray` 共享只读数据；
- 一个 VU 同一时刻只执行一个迭代，迭代内可用 `http.batch()` 并发发多个不相关请求，但更常用的是用场景和 VU 数控制并发；
- `exec.scenario.name` 在迭代里区分当前场景，`sleep()` 只阻塞当前 VU，不阻塞其他 VU。

### 5.3 场景模型（executors）

| 执行器 | 模型 | 关键参数 | 典型用途 |
|---|---|---|---|
| `shared-iterations` | 闭模型 | `vus`、`iterations`、`maxDuration` | 总量固定的批量任务 |
| `per-vu-iterations` | 闭模型 | `vus`、`iterations` | 每个用户固定操作次数 |
| `constant-vus` | 闭模型 | `vus`、`duration` | 简单负载与稳定性测试 |
| `ramping-vus` | 闭模型 | `stages[{target, duration}]`、`gracefulRampDown` | 用 VU 数爬坡的传统压测 |
| `constant-arrival-rate` | 开模型 | `rate`、`timeUnit`、`duration`、`preAllocatedVUs`、`maxVUs` | 固定 QPS 的接口容量测试 |
| `ramping-arrival-rate` | 开模型 | `stages[{target, duration}]`、`timeUnit`、`preAllocatedVUs`、`maxVUs` | 模拟大促流量曲线，本文案例用这个 |
| `externally-controlled` | 闭模型 | 通过 k6 REST API 实时调 `vus` 与 `duration` | 交互式探索性压测 |

开模型的关键参数是 VU 池：`preAllocatedVUs` 是启动时预分配的 VU 数，`maxVUs` 是自动扩容上限。所有 VU 都在忙、新到达的迭代排不上时，k6 不会无限等，而是丢弃这次迭代并计入 `dropped_iterations`。这个指标大于 0 说明压测机或脚本的 VU 池不够，本次吞吐没有达到目标到达率，结果无效。

```javascript
// 文件：perf/scenarios.js（options 片段：浏览常驻 + 下单爬坡，两个导出函数负责发请求）
export const options = {
  scenarios: {
    browse: {
      executor: 'constant-arrival-rate', exec: 'browse', rate: 120, timeUnit: '1s', duration: '5m',
      preAllocatedVUs: 30, maxVUs: 120, tags: { biz: 'browse' },
    },
    order: {
      executor: 'ramping-arrival-rate', exec: 'order', startTime: '30s', timeUnit: '1s',
      preAllocatedVUs: 40, maxVUs: 200, tags: { biz: 'order' },
      stages: [
        { target: 20, duration: '1m' }, { target: 60, duration: '3m' },
        { target: 60, duration: '5m' }, { target: 0, duration: '30s' },
      ],
    },
  },
  thresholds: {
    'http_req_duration{biz:browse}': ['p(95)<200'],
    'http_req_duration{biz:order}': ['p(95)<300', 'p(99)<500'],
    dropped_iterations: ['count<10'],
  },
};
// export function browse() { 发浏览请求 + sleep(2); }  export function order() { 发下单或预检请求; }
```

场景里的 `tags` 会带到该场景产生的所有指标上，阈值用 `{biz:order}` 精确过滤；同一指标在不同场景下分开判定，不会互相污染。

### 5.4 参数化、登录与数据关联

常见写法是在 `setup()` 里批量登录测试账号，把 Token、地址按用户返回，迭代时按 VU/迭代编号取用。不要所有 VU 共用一个账号：单用户限流、并发登录互踢、幂等键冲突会让结果失真。

```javascript
// 文件：perf/lib-users.js（setup 中批量登录 50 个测试账号）
import http from 'k6/http';
export function setupUsers(baseUrl, prefix, count, password) {
  const users = [];
  for (let i = 1; i <= count; i++) {
    const username = `${prefix}${String(i).padStart(2, '0')}`;
    const res = http.post(`${baseUrl}/api/auth/login`, JSON.stringify({ username, password }),
      { headers: { 'Content-Type': 'application/json' }, tags: { api: 'login' } });
    if (res.status !== 200) throw new Error(`login failed: ${username} ${res.status}`);
    const body = res.json();
    users.push({ username, token: body.data.accessToken, addressId: body.data.defaultAddressId });
  }
  return users;
}
```

CSV 参数化用 `open()` + `SharedArray`，避免每个 VU 复制一份大数组：

```javascript
// 文件：perf/lib-data.js（读取 perf/data/accounts.csv）
import { SharedArray } from 'k6/data';
import papaparse from 'https://jslib.k6.io/papaparse/5.1.1/index.js';
const accounts = new SharedArray('accounts', () => papaparse.parse(
  open('perf/data/accounts.csv'), { header: true, skipEmptyLines: true }).data); // 相对运行 k6 的工作目录
export const pickAccount = (i) => accounts[i % accounts.length];
```

> 边界：依赖公网 CDN 的 jslib 模块在隔离网络里会 import 失败。CI 和内网压测机把依赖库下载到仓库 `perf/lib/` 后用相对路径引入，或干脆用原生 JS 解析简单的 CSV/JSON。

### 5.5 thresholds：把 SLO 写成退出码

```javascript
// 文件：perf/lib-thresholds.js（阈值写法示例）
export const thresholds = {
  http_req_failed: ['rate<0.01'],
  http_req_duration: ['p(95)<300', 'p(99)<500'],
  'http_req_duration{api:create_order}': ['p(95)<300'],   // 只对下单接口判定
  order_business_failed: ['rate<0.005'],
  dropped_iterations: ['count<20'],
  // 慢启动阶段不中止，运行 30 秒后再评估，避免爬坡期误杀
  checks: [{ threshold: 'rate>0.99', abortOnFail: true, delayAbortEval: '30s' }],
};
// 也可对自定义计数设下限：orders_created: ['count>100000']
```

| 指标 | 阈值写法 | 含义 |
|---|---|---|
| `http_req_duration` | `p(95)<300` | 95% 请求耗时小于 300 ms |
| `http_req_failed` | `rate<0.01` | 失败率小于 1% |
| `checks` | `rate>0.99` | 断言通过率大于 99% |
| `http_reqs` | `count>10000` | 总请求数达标，防止“没压到量” |
| 自定义 `Rate` / `Trend` | `rate<0.005` / `p(99)<500` | 业务失败率或自定义耗时达标 |
| `dropped_iterations` | `count<20` | 开模型 VU 池充足 |
| 带 tag 的子指标 | `'http_req_duration{api:create_order}': ['p(95)<300']` | 只对匹配标签的样本判定 |

阈值基于整个测试期的聚合结果判定（加了 `delayAbortEval` 的早停判断除外）。注意 `abortOnFail` 会让测试提前结束，指标只统计到中止时刻，报告里要看 k6 的中止原因。

### 5.6 checks 与自定义指标

`checks` 是布尔断言，保证请求返回的是预期数据，失败计入 `checks` 指标并可设阈值，但它本身不会让单次请求标红，也不中止测试；`thresholds` 是性能与正确性的总验收线，决定退出码。自定义指标有四种：`Counter`（累计计数，如下单成功数）、`Rate`（0/1 比例，如业务失败率）、`Gauge`（瞬时值，如队列深度）、`Trend`（耗时或数值分布，`new Trend('order_latency', true)` 的 `true` 表示按时间单位统计）。

用法在 10.2 的订单脚本里有完整落地：`new Counter('orders_created')`、`new Rate('order_business_failed')`、`new Trend('order_latency', true)` 在 init 阶段声明，每次迭代按业务结果调用 `.add(value, { api: 'create_order' })`。`order_business_failed` 同时记录 HTTP 错误和业务错误（`ok = res.status === 201 && body.code === 'OK'`）；`order_latency` 只记录下单请求耗时，与内置 `http_req_duration` 的区别在于阈值判定不会被健康检查或登录请求稀释。响应体先 `try { body = res.json(); } catch (e) { body = {}; }` 再取字段，避免 502 HTML 页面导致脚本抛错中断迭代。

### 5.7 结果解读顺序与汇总导出

拿到 k6 汇总先不要看平均耗时，按下面顺序读：

1. **checks 与 http_req_failed**：断言通过率和传输失败率是否达标，失败样本的错误码分布是什么；
2. **dropped_iterations**：开模型下大于 0 先解决压测机 VU 池，再看被测系统；
3. **自定义业务失败率**：HTTP 200 里的业务失败是否异常升高，是系统问题还是测试数据耗尽（库存、优惠券、账号锁定）；
4. **延迟分位数**：P95/P99 是否越线，结合 `http_req_blocked`（连接等待）、`http_req_connecting`、`http_req_waiting`（TTFB）、`http_req_receiving` 判断慢在连接、服务端还是响应传输；
5. **吞吐与迭代**：`http_reqs` 的速率是否等于配置到达率，`iterations` 是否达到目标量；
6. **VU 水位**：`vus` 与 `vus_max` 是否接近上限，反映系统变慢后需要的并发工作协程数。

`iteration_duration` 包含迭代内所有请求和 `sleep`，不要拿它当接口响应时间；`http_req_duration` 包含所有 HTTP 请求（包括登录等辅助请求），要看单接口用 tag 或自定义 Trend。

```javascript
// 文件：perf/order-summary.js（附加到脚本：把汇总结果写到文件，供 CI 归档）
export function handleSummary(data) {
  return {
    'perf/reports/order-summary.json': JSON.stringify(data, null, 2),
  };
}
```

运行后 `perf/reports/order-summary.json` 约十几 KB，包含各指标与阈值是否通过的明细，CI 作为构建产物上传；案例里用命令行 `--summary-export` 导出同类汇总，二者选一种即可，不要同时写同一个文件。不要把它和 `--out json` 的逐请求原始数据混为一谈。

## 六、JMeter 对照与结果报告

### 6.1 核心要素对照

| 能力 | k6 | JMeter |
|---|---|---|
| 测试计划容器 | 脚本 + `options` | Test Plan |
| 并发与到达模型 | 场景模型（executors） | Thread Group（线程数、Ramp-up、循环/调度器），另有 Concurrency/Arrivals Thread Group 插件 |
| 请求 | `http.get/post`、`http.batch` | HTTP Request、JDBC Request、JMS、TCP、gRPC 插件 |
| 参数化 | `open()`、`SharedArray`、`__ENV` | CSV Data Set Config、User Defined Variables、`${__UUID()}` |
| 关联 | `res.json('path')`、正则 | JSON Extractor、Regex Extractor、Boundary Extractor |
| 断言 | `check()` | Response Assertion、JSON Assertion、Duration Assertion |
| 思考时间 | `sleep()` | Constant Timer、Uniform Random Timer、Gaussian Random Timer |
| 前后置 | `setup()`、`teardown()`、`handleSummary()` | setUp/tearDown Thread Group、JSR223 Pre/PostProcessor |
| 报告 | 终端汇总、`handleSummary`、`--out` | `-l result.jtl`、`-e -o report` HTML Dashboard |
| 分布式 | OSS 靠 k6 Operator 或多机拆分 | 内置 master/slave 分布式 |
| 资源占用 | 单进程 Go，协程模型，体积小 | JVM 进程，线程模型，线程多时内存与 GC 压力大 |
| 适合团队 | 会 JS、走 CI/CD、要代码化评审 | 会 Java、测试人员用 GUI 维护、需要 JDBC/JMS 等 Java 生态协议 |

**核心判断**：新项目、Git 管理的 CI 流水线优先 k6，脚本就是代码，容易评审和参数化；已有 JMeter 资产、需要 GUI 协作或需要 JDBC/JMS/MQ 采样器的团队继续用 JMeter，用非 GUI 模式跑在 CI 里。两者不要在同一套结论里混用指标口径。

### 6.2 JMeter 最小测试计划：线程组、Sampler、断言

在 GUI 中按下面结构创建，保存为 `perf/jmeter/order-smoke.jmx`；GUI 只用于编辑和调试，正式压测用非 GUI 模式。

```text
# 文件：perf/jmeter/order-smoke.jmx（GUI 中的元件结构，参数以 5.6.x 为准）
Test Plan（用户变量：HOST=${__P(HOST,127.0.0.1)}、PORT=${__P(PORT,8080)}、TOKEN=${__P(TOKEN)}）
└── Thread Group：线程数 20、Ramp-up 30s、循环次数 -1、调度器勾选且持续 120s
    ├── HTTP Header Manager：Content-Type=application/json；Authorization=Bearer ${TOKEN}
    ├── HTTP Request（POST /api/orders）
    │   ├── Body Data：{"skuId":1001,"quantity":1,"addressId":2001}
    │   ├── 请求头 Idempotency-Key=${__UUID()}
    │   └── 子项 Response Assertion：响应代码 等于 201
    ├── JSON Assertion：$.code 等于 "OK"
    ├── Constant Timer：100 ms（模拟思考时间）
    └── View Results Tree（仅调试时启用，正式压测禁用）
```

对应关系：Thread Group ≈ `ramping-vus` + `sleep`，HTTP Request ≈ `http.post`，Response/JSON Assertion ≈ `check()`，Constant Timer ≈ `sleep(0.1)`（闭模型下进入 QPS 分母），监听器 ≈ `--out` 或 `handleSummary`；正式压测只保留 Simple Data Writer 或 `-l` 输出 JTL。

线程数换算：`QPS ≈ 线程数 ÷ (平均响应时间秒 + 定时器秒)`。20 线程、平均 50 ms + 定时器 100 ms，理论上限约 133 QPS；要打 360 QPS 且平均响应 100 ms 时，按公式至少需要 54 个线程并留出余量。

### 6.3 非 GUI 运行与报告

```bash
# 文件：perf/jmeter/run.sh（仓库根目录执行）
mkdir -p perf/jmeter/report
jmeter -n -t perf/jmeter/order-smoke.jmx \
  -JHOST=127.0.0.1 -JPORT=8080 -JTOKEN="$TOKEN" \
  -l perf/jmeter/result.jtl -e -o perf/jmeter/report
# 已有 JTL 重新生成 HTML 报告
jmeter -g perf/jmeter/result.jtl -o perf/jmeter/report-from-jtl
ls perf/jmeter/report/index.html
```

预期输出（摘录）：

```text
Created the tree successfully using perf/jmeter/order-smoke.jmx
Waiting for possible Shutdown/StopTestNow/HeapDump/ThreadDump message on port 4445
summary +   4213 in 00:00:31 =  135.9/s Avg:   146 Min:    21 Max:   612 Err:     0 (0.00%) Active: 20
summary =  15234 in 00:02:03 =  123.9/s Avg:   148 Min:    21 Max:   612 Err:     0 (0.00%)
... end of run
```

`result.jtl` 常用列：`timeStamp`、`elapsed`（响应时间 ms）、`label`（Sampler 名称）、`responseCode`、`responseMessage`、`failureMessage`、`success`、`bytes`、`Latency`、`Connect`。HTML Dashboard 的 Statistics 表给出每个 label 的样本数、Average、Min、Max、90th/95th/99th pct、Error % 和 Throughput；不要只截平均响应时间。非 GUI 模式内存不足时用 `HEAP="-Xms2g -Xmx2g" jmeter -n ...` 显式给堆；`View Results Tree` 在正式压测中会吃光内存，必须禁用或删除。

> 边界：JMeter GUI 线程多时会卡死甚至 OOM，只用于编辑；分布式 master/slave 模式下 master 只做汇总，压测线程在 slave 上；JMeter 线程是真实 Java 线程，单机几千线程会因上下文切换和 GC 先拖垮自己，上量前先确认压测机 CPU 与 GC 正常。

## 七、压测环境与压测机自身瓶颈

### 7.1 环境检查清单

| 项 | 要求 | 不满足的后果 |
|---|---|---|
| 压测机位置 | 与被测机同机房/同区，独立机器或独立容器 | 网络 RTT 和带宽干扰结果 |
| 规格与数量 | 压测机剩余 CPU > 30%，单机不够就多台拆分 | 压测机成为瓶颈，低估系统容量 |
| 被测环境 | 版本、JVM 参数、连接池、中间件配置与生产一致 | 调优结论无法上线复现 |
| 数据量 | 表行数、数据分布、热点参数与生产同量级 | SQL 走错索引、缓存命中率失真 |
| 中间件 | 连接数上限、超时、限流阈值按生产比例设置 | 默认 8 个连接的连接池先炸 |
| 监控 | 应用、JVM、DB、Redis、主机指标先接好 | 出问题不知道卡在哪层 |
| 隔离 | 测试环境不与他人共享，施压前无批处理任务 | 结果不可重复 |
| 资源限制 | `ulimit -n`、端口范围、conntrack、TIME_WAIT 调大 | 压测机端口耗尽报 `cannot assign requested address` |

### 7.2 压测机自身瓶颈的信号

| 信号 | 工具或指标 | 处理 |
|---|---|---|
| k6 VU 不够 | `dropped_iterations > 0`、`vus` 顶到 `vus_max` | 提高 `preAllocatedVUs` / `maxVUs`，或拆到多台压测机 |
| 压测机 CPU 高 | `top`、`mpstat -P ALL 1`，k6 进程 CPU > 70% | 关闭本机全量 JSON 输出，增加压测机，启用连接复用 |
| 压测机网络打满 | `sar -n DEV 1 5`、`iftop` | 增加压测机；压缩响应体；不要把压测机与被测机放同一台机器 |
| 端口或连接耗尽 | `ss -s` 显示大量 TIME_WAIT，`dmesg` 出现 conntrack 表满 | 调大 `net.ipv4.ip_local_port_range`、`net.ipv4.tcp_tw_reuse=1`、`nf_conntrack_max` |
| 文件句柄不足 | `ulimit -n`、`Too many open files` | 提高 `nofile`，确认 k6 使用连接复用 |
| JMeter GC 抖动 | `jstat -gcutil <pid> 1000`、GC 日志 | 减小线程数、多机分布式、改用 k6、给定合适堆 |
| 压测机 DNS 慢 | 脚本 `http_req_blocked` 高但服务端日志正常 | 用 IP 或本机 hosts，预热 DNS |
| 压测机时钟漂移 | 输出时间戳与监控时间对不上 | 统一 NTP |

```bash
# 文件：perf/check-generator.sh（在压测机执行）
ulimit -n
sysctl net.ipv4.ip_local_port_range net.core.somaxconn 2>/dev/null
ss -s | head -5
mpstat -P ALL 1 3 2>/dev/null || top -l 1 -n 0 | head -10
```

预期输出（Linux 压测机示例）：

```text
65535
net.ipv4.ip_local_port_range = 10240	65000
net.core.somaxconn = 4096
TCP:   84 (estab 22, closed 44, orphaned 0, timewait 12)
CPU    %usr   %nice    %sys %iowait    %irq   %soft  %steal  %idle
all    6.42    0.00    1.18    0.00    0.00    0.36    0.00   92.04
```

压测期间压测机 `%idle` 至少留 30%、`dropped_iterations` 为 0，结论才可信。

## 八、瓶颈定位的分层方法

**核心判断**：先怀疑压测机，再怀疑入口，然后按“入口网关 → 应用与线程池 → JVM → 数据库 → Redis → 下游与网络”逐层看饱和指标。平均 CPU 不高不代表没瓶颈，等待类指标（线程池排队、连接池 pending、锁等待、GC 暂停）往往更早给出答案。

![八、瓶颈定位的分层方法](./assets/01-k6与JMeter性能测试/04-八-瓶颈定位的分层方法.svg)

### 8.1 应用层

先看三个饱和点：Web 线程池、数据库连接池、业务线程池。

```bash
# 文件：perf/diag-app.sh（被测应用开启 actuator metrics 后执行）
curl -s http://127.0.0.1:8080/actuator/metrics/tomcat.threads.busy | jq -c '.measurements'
curl -s http://127.0.0.1:8080/actuator/metrics/hikaricp.connections.pending | jq -c '.measurements'
```

瓶颈期预期输出（Tomcat 最大线程 200）：第一行 `[{"statistic":"VALUE","value":200.0}]`，第二行 pending 为 `17.0`（活跃连接 20/20，17 个请求在等连接）。

`tomcat.threads.busy` 顶到上限、`hikaricp.connections.pending` 持续大于 0，说明请求在等数据库连接；此时应用 CPU 可能只有 50%–60%，真正饱和的是数据库。配合 `jstack <pid>` 看线程都在等什么，再用 async-profiler 或 JFR 看 CPU 热点与锁竞争。

### 8.2 JVM 层

```bash
# 文件：perf/diag-jvm.sh
jcmd <pid> GC.heap_info
jstat -gcutil <pid> 1000 5
```

预期输出（堆接近上限、GC 频繁）：`jcmd` 显示 `G1 Old Gen: 2899102925 (2.7GB) / 3221225472 (3.0GB)`；`jstat` 一行含 `E=91.40 O=84.20 YGC=1842 YGCT=46.20 FGC=6 FGCT=2.10`，老年代占比 84%、Full GC 6 次、累计 GC 约 54 秒。

判读：老年代在多次 Full GC 后仍持续上涨，先怀疑内存泄漏或大对象缓存；老年代能回落但 FGC 频繁，说明堆不够或分配速率过高，先调 `-Xms/-Xmx` 或 `-XX:MaxRAMPercentage`，再优化对象分配与批处理。GC 暂停 200 ms 以上会直接体现在 P99 长尾上，要看 GC 日志里的暂停分布，而不是只看总 GC 时间。

### 8.3 数据库层

```bash
# 文件：perf/diag-mysql.sh（只读诊断，密码用环境变量注入）
mysql -h127.0.0.1 -uroot -p"$DB_PASSWORD" -e "
SHOW GLOBAL STATUS WHERE Variable_name IN ('Threads_connected','Threads_running','Innodb_row_lock_current_waits');
SHOW GLOBAL VARIABLES WHERE Variable_name IN ('max_connections','innodb_buffer_pool_size');"
mysql -h127.0.0.1 -uroot -p"$DB_PASSWORD" -e "SHOW PROCESSLIST;" | head -20
mysql -h127.0.0.1 -uroot -p"$DB_PASSWORD" -e "
EXPLAIN SELECT COUNT(*) FROM t_order WHERE user_id = 10086 AND status = 'PENDING'\G"
```

预期输出（瓶颈期与慢日志摘录）：

```text
Threads_connected  286
Threads_running    41
# Query_time: 0.381204  Lock_time: 0.000061  Rows_sent: 1  Rows_examined: 8421300
SELECT COUNT(*) FROM t_order WHERE user_id = 10086 AND status = 'PENDING';
EXPLAIN: type=ALL  key=NULL  rows=8421300  Extra=Using where
```

`Rows_examined` 远大于 `Rows_sent`、`type: ALL`、`key: NULL`，是缺索引的典型信号。数据库瓶颈先查慢查询和执行计划，再查锁等待与连接数；不要一上来调连接池上限，连接越多，上下文切换与锁竞争越重。

### 8.4 Redis 层

```bash
# 文件：perf/diag-redis.sh
redis-cli -h 10.0.0.20 INFO stats | grep -E 'instantaneous_ops_per_sec|evicted_keys|rejected_connections|keyspace_hits|keyspace_misses'
redis-cli -h 10.0.0.20 SLOWLOG GET 5
redis-cli -h 10.0.0.20 --latency
```

预期输出（示例）：`instantaneous_ops_per_sec:1460`、`evicted_keys:18422`、`rejected_connections:0`、`keyspace_hits:9823411`、`keyspace_misses:412003`；SLOWLOG 第一条耗时 18422 微秒，命令是 `KEYS order:pending:*`。

Redis 以单线程执行命令为主（Redis 8 网络与 I/O 可多线程，命令执行仍以主线程为主），一个大 key 的 `HGETALL`、`KEYS *` 或 `DEL` 就能把 P99 拉高。`evicted_keys` 持续增长说明内存不足导致淘汰，缓存命中率下降会把压力转回数据库；`--latency` 的 P99 到毫秒级以上，优先查慢日志与大 key。生产禁用 `KEYS`，扫描用 `SCAN`。

### 8.5 网络与入口层

```bash
# 文件：perf/diag-net.sh（入口 Nginx 机与被测机执行）
awk '$9 ~ /^[45]/ {print $9}' /var/log/nginx/access.log | sort | uniq -c | sort -rn | head
nstat -az TcpRetransSegs TcpActiveOpens 2>/dev/null || netstat -s | grep -i retrans
ss -lnt | grep -E ':80|:443|:8080'
```

判读：入口返回 504 但应用日志没有进入记录，查 Nginx `proxy_read_timeout`、upstream 连接队列和内核 `somaxconn`；`TcpRetransSegs` 快速增长查丢包、网卡队列、安全组或 MTU；`Connect`/TLS 耗时高查建连复用与证书链；服务端耗时高但客户端 `http_req_waiting` 低，查响应体大小与出口带宽。

## 九、常见故障排查

| 现象 | 常见原因 | 第一条检查 |
|---|---|---|
| k6 报 `thresholds on metrics have been crossed` | 指标真实越线，或阈值写太严/标签写错导致样本为空 | `k6 run ... --summary-export=summary.json` 后看对应指标与 tag |
| `dropped_iterations` 大于 0 | VU 池不足、压测机 CPU 或网络打满 | k6 输出的 `vus` 与压测机 `top` |
| 压测机 CPU 不高但 QPS 上不去 | 脚本串行请求过多、思考时间过长、连接未复用 | 看 `http_req_blocked`、`http_req_connecting` 与迭代耗时拆分 |
| `http_req_failed` 高但应用 CPU 不高 | 线程池或连接池等待超时、下游慢、DB 锁等待 | `tomcat.threads.busy`、`hikaricp.connections.pending` |
| P95 高且应用 CPU 低 | 等数据库、等锁、GC 停顿、下游超时 | MySQL 慢查询与 `jstat -gcutil` |
| `connection reset by peer` / `context deadline exceeded` | 服务端超时短于压测超时、backlog 满、连接被复用方关闭 | 服务端访问日志、`ss -s`、Nginx 错误日志 |
| `cannot assign requested address` | 压测机临时端口耗尽 | `sysctl net.ipv4.ip_local_port_range` 与 `ss -s` |
| JMeter 非 GUI 模式 OOM 或卡住 | 堆太小、监听器保存全部结果、线程数过多 | `HEAP` 设置与是否残留 `View Results Tree` |
| JMeter 报告无数据或 `index.html` 不存在 | `-o` 目录非空、JTL 为空、命令参数顺序错 | `ls -l result.jtl` 与 `jmeter.log` |
| 稳定性测试第 2 小时延迟抬升 | 内存/连接泄漏、日志磁盘满、数据增长导致执行计划变化 | 对比第 10 分钟与第 2 小时的堆、连接数、慢查询 |

> 边界：`--out json` 全量原始数据在几百 QPS 下会写出数 GB 文件并拖慢压测机，CI 和正式压测优先用 `handleSummary` 导出聚合结果；需要时序时接 Prometheus Remote Write 或把采样输出写到独立磁盘，不要默认开全量 JSON。

## 十、最佳实践案例

![k6与JMeter性能测试案例执行流程](./assets/01-k6与JMeter性能测试/05-案例执行流程.svg)

### 10.1 案例背景

一个 6 人维护的订单平台，平时下单接口峰值约 80 QPS，大促预计峰值 240 QPS。系统组成：Nginx 入口、2 个 `order-api` 实例（4C8G，Spring Boot 3.5 + JDK 21，HikariCP 最大连接 20，Tomcat 最大线程 200）、MySQL 8.4（8C16G）、Redis 7.4（4C8G）。测试环境与生产同版本、同配置比例，测试库铺了 3000 个 SKU、200 万用户、3200 万订单、500 万条待支付订单查询数据。

验收目标：**360 QPS（峰值 240 QPS 的 1.5 倍余量）下，下单接口 P95 ≤ 300 ms、P99 ≤ 500 ms、业务失败率 < 0.5%，稳定运行 10 分钟；再以 240 QPS 做 2 小时稳定性测试，延迟不漂移、无内存与连接泄漏。** 压测机独立 4C8G，k6 1.x。

### 10.2 案例实操

压测目录：`perf/order-capacity.js`（场景脚本）、`perf/lib-users.js`（批量登录）、`perf/data/k6-users.csv`（`perf_user_01..perf_user_50`，仅测试环境账号）、`perf/reports/order-capacity-summary.json`（汇总归档）。

下单接口约定：`POST /api/orders` 需要 Bearer Token 与 `Idempotency-Key`，请求体只传 `skuId`、`quantity`、`addressId`，价格由服务端计算；成功返回 201 与订单号。

```javascript
// 文件：perf/order-capacity.js
import http from 'k6/http';
import { check } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';
import { setupUsers } from './lib-users.js';

const orderLatency = new Trend('order_latency', true);
const orderBusinessFailed = new Rate('order_business_failed');
const ordersCreated = new Counter('orders_created');

export const options = {
  scenarios: {
    order_peak: {
      executor: 'ramping-arrival-rate', exec: 'placeOrder', timeUnit: '1s',
      preAllocatedVUs: 80, maxVUs: 400, gracefulStop: '30s',
      stages: [
        { target: 60, duration: '1m' },    // 日常量级热身
        { target: 180, duration: '2m' },   // 接近日常峰值
        { target: 240, duration: '2m' },   // 大促预计峰值
        { target: 360, duration: '6m' },   // 爬坡到 1.5 倍余量
        { target: 360, duration: '10m' },  // 稳定运行 10 分钟
        { target: 0, duration: '1m' },     // 回落
      ],
      tags: { scenario: 'order_peak' },
    },
  },
  thresholds: {
    order_latency: ['p(95)<300', 'p(99)<500'],
    order_business_failed: ['rate<0.005'],
    http_req_failed: ['rate<0.01'],
    dropped_iterations: ['count<20'],
    checks: ['rate>0.99'],
  },
};

export function setup() {
  const baseUrl = __ENV.BASE_URL;
  const users = setupUsers(baseUrl, 'perf_user_', 50, __ENV.PERF_PASSWORD);
  const res = http.get(`${baseUrl}/api/skus?inStock=true&size=200`,
    { headers: { Authorization: `Bearer ${users[0].token}` }, tags: { api: 'skus' } });
  if (res.status !== 200) throw new Error(`load skus failed: ${res.status}`);
  const skuIds = res.json('data.items').map((item) => item.id);
  if (skuIds.length === 0) throw new Error('no in-stock sku');
  return { baseUrl, users, skuIds };
}

export function placeOrder(data) {
  const user = data.users[(__VU + __ITER) % data.users.length];
  const skuId = data.skuIds[Math.floor(Math.random() * data.skuIds.length)];
  const res = http.post(`${data.baseUrl}/api/orders`,
    JSON.stringify({ skuId, quantity: 1, addressId: user.addressId }),
    { headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${user.token}`,
        'Idempotency-Key': `k6-${user.username}-${__VU}-${__ITER}`,
      },
      tags: { api: 'create_order' }, timeout: '3s' });
  let body = {};
  try { body = res.json(); } catch (e) { body = {}; }
  const ok = res.status === 201 && body.code === 'OK';
  orderLatency.add(res.timings.duration, { api: 'create_order' });
  orderBusinessFailed.add(!ok, { api: 'create_order' });
  if (ok) ordersCreated.add(1);
  check(res, {
    'status is 201': (r) => r.status === 201,
    'business code OK': () => body.code === 'OK',
  });
}
```

```bash
# 文件：perf/run-order-capacity.sh（仓库根目录执行）
export PERF_PASSWORD='***'   # 仅测试环境账号，来自 CI Secret，不写进脚本
mkdir -p perf/reports
k6 run \
  -e BASE_URL=http://staging.example.internal:8080 \
  -e PERF_PASSWORD="$PERF_PASSWORD" \
  --summary-export=perf/reports/order-capacity-summary.json \
  perf/order-capacity.js
echo "exit=$?"
```

#### 第一次运行：360 QPS 未达标

第一次运行在 240 QPS 阶段开始出现 `order_latency` P95 超过 400 ms，到 360 QPS 阶段阈值越线：

```text
     order_latency..................: avg=318ms min=18ms med=112ms max=2.94s p(90)=612ms p(95)=1.18s p(99)=1.86s
     order_business_failed..........: 6.82%  18641 out of 273310
     http_req_failed................: 6.85%  18663 out of 272514
     checks.........................: 93.18% 18641 out of 273310
     dropped_iterations.............: 0      0 out of 273310
     exit=99
```

分层定位：

```bash
# 文件：perf/case-diagnose.sh（施压期间在被测机与数据库执行）
curl -s http://127.0.0.1:8080/actuator/metrics/tomcat.threads.busy | jq -c '.measurements'
curl -s http://127.0.0.1:8080/actuator/metrics/hikaricp.connections.pending | jq -c '.measurements'
mysql -h127.0.0.1 -uroot -p"$DB_PASSWORD" -e "SHOW GLOBAL STATUS LIKE 'Threads_running';"
mysql -h127.0.0.1 -uroot -p"$DB_PASSWORD" -e "
EXPLAIN SELECT COUNT(*) FROM t_order WHERE user_id = 10086 AND status = 'PENDING'\G"
```

证据链：

- 压测机 CPU 42%，k6 `dropped_iterations` 为 0，排除压测机瓶颈；
- `order-api` 两个实例 CPU 55%–60%，`tomcat.threads.busy` 200/200，`hikaricp.connections.pending` 17–24，说明请求都卡在等数据库连接；
- MySQL CPU 98%，`Threads_running` 平均 41；慢查询第一条是待支付订单计数 `SELECT COUNT(*) FROM t_order WHERE user_id = ? AND status = 'PENDING'`，平均 380 ms，`Rows_examined` 约 842 万；
- `t_order` 只有主键和 `(order_no)` 唯一索引，没有 `(user_id, status)` 索引，查询退化成全表扫描，把数据库 CPU 打满，连接池被拖到超时，最终表现为 500 和下单失败。

修复动作：新增联合索引 `ALTER TABLE t_order ADD INDEX idx_user_status_created (user_id, status, created_at);`（线上用在线 DDL 工具低峰执行），把接口里的待支付计数改为带索引的 `EXISTS` 查询，并把 HikariCP `connection-timeout` 从 30s 调到 3s 让过载快速失败。索引上线后单条查询从 380 ms 降到 2 ms。

#### 第二次运行：容量验证通过

```text
     checks.........................: 100.00% 376204 out of 376204
     dropped_iterations.............: 0      0 out of 376204
     http_req_duration..............: avg=91.4ms min=12ms med=78ms max=1.32s p(90)=168ms p(95)=212ms p(99)=358ms
       { api:create_order }.........: avg=94.1ms min=12ms med=80ms max=1.32s p(90)=171ms p(95)=214ms p(99)=360ms
     http_req_failed................: 0.02%  83 out of 376204
     order_business_failed..........: 0.01%  38 out of 376204
     order_latency..................: avg=94.1ms min=12ms med=80ms max=1.32s p(90)=171ms p(95)=214ms p(99)=360ms
     http_reqs......................: 376205 219.6/s
     vus............................: 37     min=2  max=291
     vus_max........................: 400    min=400 max=400
     exit=0
```

稳定段（360 QPS 保持 10 分钟）资源水位：`order-api` CPU 58%，Tomcat busy 平均 61/200，Hikari pending 恒为 0；MySQL CPU 66%，`Threads_running` 平均 7，慢查询 0 条；Redis CPU 12%，P99 延迟 0.4 ms。平均在途请求 `360 × 0.094 ≈ 34`，与 `vus` 常态 30–40 一致，场景模型与实测互相印证。

#### 容量边界与稳定性

在 360 QPS 通过后继续阶梯加压找拐点：420 QPS 时 P95 268 ms、P99 441 ms、MySQL CPU 78%，仍达标；480 QPS 时 P95 330 ms、P99 610 ms，超过 SLO，拐点在 450 QPS 左右。测试环境 2 个实例的安全容量约 420 QPS，生产 4 个实例按线性估算可承接约 840 QPS，相对大促 240 QPS 有约 3.5 倍余量。最后以 240 QPS 跑 2 小时稳定性：

```text
t=10min  used_old=612MB  hikaricp_active=9  order_latency_p95=156ms
t=60min  used_old=618MB  hikaricp_active=9  order_latency_p95=161ms
t=120min used_old=620MB  hikaricp_active=9  order_latency_p95=158ms
```

老年代与连接数无持续上涨，P95 无漂移，稳定性通过。

> 边界：本案例在独立测试环境用测试账号和测试数据完成，生产上线后仍需用网关限流（单实例 300 QPS、集群 600 QPS）、数据库连接上限和告警兜底；压测库的 37 万条测试订单按 `client_request_id LIKE 'k6-%'` 留档后从快照恢复，不在生产执行清理脚本。

### 10.3 案例结果

| 指标 | 优化前（360 QPS 段） | 优化后（360 QPS 稳定段） | 结论 |
|---|---|---|---|
| 下单接口 P95 | 1,180 ms | 214 ms | 达标（≤ 300 ms） |
| 下单接口 P99 | 1,860 ms | 360 ms | 达标（≤ 500 ms） |
| 业务失败率 | 6.82% | 0.01% | 达标（< 0.5%） |
| 压测机 `dropped_iterations` | 0 | 0 | 结果可信 |
| MySQL CPU（稳定段） | 98% | 66% | 脱离饱和 |
| HikariCP pending | 17–24 | 0 | 连接池等待消除 |
| 2 小时稳定性 | 未执行 | P95 156→158 ms，老年代 612→620 MB | 通过 |

复盘三个失败模式：第一，第一次运行前只看平均响应时间，误以为“平均 318 ms 还能接受”，实际上 P99 已到 1.86 秒且 6.82% 的请求失败；第二，开模型下若 `dropped_iterations` 不为 0，看到的 QPS 会低于设定到达率，必须先排除压测机瓶颈再下结论；第三，压测账号最初只准备了 1 个，导致登录互踢和单用户限流触发的假失败，改成 50 个测试账号后失败率口径才干净。下一步把 `order-capacity.js` 的冒烟版本（60 QPS、2 分钟）接入每日构建后的定时任务，阈值越线自动阻断发布，并把 MySQL 慢查询和连接池 pending 纳入压测期间的自动采集。
