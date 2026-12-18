---
title: "CloudMonitor云监控与成本优化"
category: "07-运维"
---

# CloudMonitor云监控与成本优化

> 这篇从云监控的四类信号讲起，依次讲清基础监控与主机监控、站点监控、告警规则与联系组、事件订阅、日志服务 SLS 的采集/索引/查询/告警/保留、告警治理、云成本模型与 FinOps 报表，最后落到排障现场手册和一个订单业务的监控与月度成本治理案例。

> 学完能做什么：能用云监控加日志服务搭起覆盖资源与可用性的告警体系——配得出能落地的告警规则与联系组，查得清实例无数据、告警不触发、日志延迟和账单突增，并用标签分账、预算告警、生命周期与自动启停把云成本降下来、说清楚。

## 一、云监控的定位与体系

![CloudMonitor云监控与成本优化技术全景](./assets/04-CloudMonitor云监控与成本优化/01-技术全景.svg)

核心判断：**云监控负责“云资源是否健康、是否快超限”，自建 Prometheus 负责“应用与业务指标、SLO 与细粒度告警”。** 先用云监控把 ECS、RDS、OSS 和站点可用性兜住，再用 Prometheus 做业务观测，不要用一套工具硬扛所有信号。

### 1.1 四类信号与三云产品边界

| 信号 | 阿里云 | AWS | 腾讯云 | 回答的问题 | 何时用自建或别家 |
|---|---|---|---|---|---|
| 指标 Metrics | CloudMonitor + 托管 Prometheus | CloudWatch Metrics | 云监控 | 水位、趋势、阈值 | 需要业务维度、PromQL、SLO 时用自建 Prometheus |
| 事件 Events | 云监控事件中心 + EventBridge | CloudWatch Events / EventBridge | 事件中心 | 实例状态变更、安全事件、重启 | 需要复杂编排或工单联动时交给事件总线 |
| 日志 Logs | 日志服务 SLS | CloudWatch Logs | 日志服务 CLS | 单条报错、审计、全文检索 | 应用日志聚合可配 Loki，云产品审计优先 SLS |
| 链路 Traces | 链路追踪 / ARMS / 托管 Prometheus | X-Ray / OTel | TAPM / 链路追踪 | 一次请求经过哪些服务 | 自建 Tempo/Jaeger 或 OTel Collector |

云监控与自建 Prometheus 的边界：

- 云监控的 ECS、RDS、SLS、OSS 指标无需部署采集器，按命名空间直接查询；自建 Prometheus 管应用 RED 指标、JVM、业务指标和 SLO burn rate（见《Prometheus指标监控》）。
- 同一个指标不要在两套系统里各配一条告警，否则要么重复通知、要么两边阈值不一致；按“谁拥有这个 SLO”决定放哪边。
- 高基数、按请求 ID 的维度不要进云监控或 Prometheus 指标，放日志或链路；跨云和自建主机的指标用 Prometheus remote_write，不要把 Prometheus 当云监控的长周期存储。
- 云监控自定义指标 API（`PutCustomMetric`）适合少量业务水位，托管 Prometheus 适合大规模应用指标，两者都先看计费再放量。

![四类信号与三云产品边界](./assets/04-CloudMonitor云监控与成本优化/02-四类信号与三云产品边界.svg)

> 版本基线（2026-11）：云监控 OpenAPI `2019-01-01`（控制台已有云监控 2.0：通知策略按“IM 机器人群 + 通知对象”路由，1.0 是报警规则直接绑定联系组，概念一一对应）；云监控插件支持云控制台一键安装与云助手批量安装，新版本主机采集组件与 LoongCollector 同期演进；SLS 支持 Standard/Query 两种 Logstore 规格与“按使用功能 / 按写入数据量”两种计费模式；账单 API 为 bssopenapi `2017-12-14`；ossutil 2.x。

> 边界：云监控指标存储时长随统计周期变化：`Period < 60s` 存 7 天、`Period = 60s` 存 31 天、`Period >= 300s` 存 91 天，不适合做年度容量分析或高基数查询；文中单价为中国站公共云按量价示例（2026-11），实际以官网价格页和最终账单为准；`DescribeMetricList` 等查询 API 每月有 100 万次免费额度，超出需开通基础云监控按量计费。

## 二、基础监控与主机监控

核心判断：**ECS 基础监控只有 CPU、网络、磁盘 IO 等虚拟化层指标，内存、磁盘使用率、负载和进程必须靠主机监控插件；没装插件的实例，内存告警永远不会触发。**

### 2.1 基础监控、操作系统监控与云服务监控

| 维度 | ECS 基础监控 | 操作系统监控（主机监控插件） | 云服务预置监控 |
|---|---|---|---|
| 数据来源 | 虚拟化层，无需安装 | ECS 内云监控插件 | 云产品服务端直接上报 |
| 典型指标 | CPU、网络速率、磁盘读写 | 内存使用率、磁盘使用率、负载、进程 | RDS 连接/CPU/磁盘、OSS 流量、SLB 状态 |
| 前提 | 实例运行即采集 | 安装并运行插件，实例可出站访问服务端点 | 产品开通即可 |
| 计费 | 基础监控不单独收费 | 随主机监控提供，不单独收费 | 多数免费，部分产品指标按规则计费 |
| 典型告警 | CPU 持续高、网络打满 | 内存、磁盘、负载、关键进程消失 | 连接数、磁盘、可用性 |

### 2.2 安装与验证主机监控插件

在云监控控制台“主机监控 > ECS 实例”勾选实例一键安装（推荐，通过云助手批量执行），老镜像或批量环境用云助手 `RunCommand` 执行控制台给出的官方安装命令；不需要手工猜下载地址。装完用 API 批量核对状态：

```bash
aliyun cms DescribeMonitoringAgentStatuses --InstanceIds 'i-bp1a...order01,i-bp1b...order02'
```

预期输出（节选，示例）：

```json
{"Success": true, "NodeStatusList": {"NodeStatus": [
  {"InstanceId": "i-bp1a...order01", "Status": "running", "OsMonitorStatus": "running", "OsMonitorVersion": "1.3.x"},
  {"InstanceId": "i-bp1b...order02", "Status": "running", "OsMonitorStatus": "running", "OsMonitorVersion": "1.3.x"}]}}
```

`Status` 不是 `running` 时同时看 `OsMonitorErrorCode` / `OsMonitorErrorDetail`（常见为安装下载失败、地域端点不通）。再确认指标确实落库：

```bash
aliyun cms DescribeMetricList --Namespace acs_ecs_dashboard --MetricName CPUUtilization \
  --Dimensions '[{"instanceId":"i-bp1a...order01"}]' --Period 60 \
  --StartTime "2026-11-28 09:00:00" --EndTime "2026-11-28 09:10:00"
```

预期 `Datapoints` 是 JSON 字符串，包含 `[{"timestamp":1795827600000,"instanceId":"i-bp1a...order01","Average":23.5,"Maximum":41.2,"Minimum":12.1}]` 这类采样点（时间为 2026-11-28 09:00 +8:00）。内存指标把 `MetricName` 换成 `memory_usedutilization`，磁盘换成 `diskusage_utilization`。

### 2.3 关键指标与推荐阈值

| 对象 | 指标 | 命名空间 / 维度 | 推荐阈值（Average，连续 5 个周期） |
|---|---|---|---|
| ECS | CPU 使用率 `CPUUtilization` | `acs_ecs_dashboard`，`instanceId` | Warn ≥75%，Critical ≥85% |
| ECS | 内存使用率 `memory_usedutilization` | `acs_ecs_dashboard`，`instanceId`（需插件） | Warn ≥80%，Critical ≥90% |
| ECS | 磁盘使用率 `diskusage_utilization` | `acs_ecs_dashboard`，`instanceId`（需插件） | Warn ≥80%，Critical ≥85% |
| ECS | 1 分钟负载 `load_1m` | `acs_ecs_dashboard`，`instanceId` | 超过 vCPU 核数 1.5 倍持续 5 分钟 |
| RDS | CPU、内存、磁盘、连接数使用率 | `acs_rds_dashboard`，实例维度（指标名以控制台“云产品监控”为准） | 连接数 ≥80%，磁盘 ≥80%，CPU ≥85% |
| 站点 | 可用率、响应时间 | 站点监控任务 | 可用率 <99% 连续 2 次，响应时间超基线 2 倍 |
| 业务 | 错误日志条数 | SLS 日志告警 | 5 分钟 ERROR 数 > 阈值，见 4.4 |

阈值不是拍脑袋：先看 14 天 P95 与业务高峰，再留出余量；告警阈值要低于“业务受影响”的阈值，但高于正常波动。

### 2.4 站点监控与可用性探测

站点监控从多地运营商探测点主动访问目标（HTTP/HTTPS、PING、TCP、DNS），回答“用户视角是否可用、响应多快”，和主机监控互为补充：主机活着不等于域名解析正常、证书没过期、接口 200 返回正确。

- 订单业务至少配三条：首页 HTTPS 可用性、下单接口健康检查 URL、支付回调域名 DNS 解析；内网服务用 ECS 私有探测或自建 blackbox exporter。
- HTTP 探测建议匹配状态码与响应体关键字（例如健康检查返回 `"status":"UP"`），只判断 200 会把返回错误页的请求当成成功。
- 证书到期、DNS 劫持、CDN 回源失败这类问题主机监控看不到，站点监控能看到；探测点越多越能区分“局部网络故障”还是“服务端故障”。

### 2.5 事件监控、事件订阅与 Dashboard

- **事件监控**：ECS 实例状态变化、系统事件、安全组变更、RDS 主备切换等以事件形式上报，不需要阈值；实例重启或宕机属于事件驱动告警，别指望 CPU 指标间接发现。
- **事件订阅**：把云监控事件中心或事件总线 EventBridge 的事件推送到 MNS、函数计算或 Webhook，用于自动打标签、自动重启、建工单、通知值班群。示例：订阅“ECS 实例状态由 Running 变为 Stopped”，函数计算自动记录并通知负责人。
- **Dashboard 与应用分组**：按业务（如 `order-prod`）把 ECS、RDS、SLB、SLS 指标放到同一个 Dashboard，并共享给业务负责人；应用分组可按标签动态圈定资源。

## 三、告警规则、联系组与事件订阅

核心判断：**一条告警规则必须有明确的“谁收到、多久内、做什么”，否则它只是噪音；规则里的统计方法、连续次数和沉默周期决定了它会不会半夜误报。**

### 3.1 告警规则的构成

| 要素 | 说明 | 常见错误 |
|---|---|---|
| 命名空间 + 监控项 | 如 `acs_ecs_dashboard` + `CPUUtilization` | 内存/磁盘用基础监控指标名找不到数据 |
| 维度 Resources | 如 `[{"instanceId":"i-bp1a..."}]` | 少了实例或磁盘挂载点维度，规则不匹配 |
| 统计周期 Period / 统计方法 | 60 秒，Average / Maximum | 60 秒 Average 阈值太低，瞬时毛刺反复触发 |
| 连续次数 Times | 连续 N 个周期满足才触发 | 写 1 次，发布重启就告警 |
| 级别 Escalations | Critical / Warn / Info 分别设阈值 | 只设 Critical，没有提前量的 Warn |
| 生效时间 / 沉默周期 | 生效区间；触发后多久再重复通知，`SilenceTime` 默认 86400 秒 | 沉默周期太短造成重复轰炸；太长导致持续故障失联 |
| 无数据策略 | 无数据时保持上状态或按规则处理 | 插件离线后规则“无数据”不告警，以为服务正常 |
| 联系组 / 通知策略 | 1.0 绑定联系组，2.0 用通知策略 | 联系组里邮箱手机没激活，通知发不出去 |

### 3.2 告警分级与通知路由

| 业务级别 | 云监控规则级别 | 通知方式 | 响应要求 | 示例 |
|---|---|---|---|---|
| P1 | Critical | 电话 + 短信 + 钉钉群 @值班（绑到含电话渠道的值班组） | 5 分钟内响应，15 分钟升级 | 站点不可用、RDS 连接数打满、磁盘 ≥85% |
| P2 | Warn | 短信 + 钉钉群（绑到不含电话渠道的组，避免半夜被叫醒） | 30 分钟内响应 | ECS CPU/内存 ≥85% 持续 5 分钟、ERROR 日志激增 |
| P3 | Info | 邮件 + 群，汇总到日报 | 次日处理或进待办 | 证书 30 天内到期、快照策略未执行 |

通知渠道由联系人配置与所绑联系组决定；`DescribeAlertLogList` 里的 `Level` 是通知级别：P2 为电话+短信+邮件+钉钉，P3 为短信+邮件+钉钉，P4 为邮件+钉钉，`OK` 表示恢复。P1 规则绑到含电话渠道的联系组，P2/P3 绑到只有短信/钉钉/邮件的联系组，就能在同一套云监控里实现分级触达。

### 3.3 创建报警联系人与联系组

报警联系人需要先激活：手机号和邮箱会收到激活链接，**24 小时内未点击激活不会收到告警**。先在控制台或 API 建联系人，再建联系组：

```bash
aliyun cms PutContact --ContactName order-lead --Describe "订单值班负责人" \
  --Channels.Mail order-lead@example.com --Channels.SMS 13800000000 \
  --Channels.DingWebHook 'https://oapi.dingtalk.com/robot/send?access_token=***' --Lang zh-cn
aliyun cms PutContactGroup --ContactGroupName order-oncall --Describe "订单业务值班" \
  --ContactNames.1 order-lead --ContactNames.2 order-backup --EnableSubscribed true
```

预期输出：`{"Code":"200","Message":"successful","RequestId":"...","Success":true}`。验证联系人是否已激活：`aliyun cms DescribeContactList` 返回的 `Channels` 状态中邮箱/手机应为已激活，未激活时控制台显示“待激活”。

### 3.4 用 CLI 创建告警规则

规则设计清单（`monitor/rules/order-alerts.md` 中登记，按此在控制台或 CLI 创建）：

| 规则 | 命名空间 / 指标 | 周期 × 次数 | 阈值 | 级别 | 联系组 |
|---|---|---|---|---|---|
| `order-ecs-cpu-high` | `acs_ecs_dashboard` / `CPUUtilization` | 60s × 5 | Warn ≥75%，Critical ≥85%（Average） | Critical | `order-oncall` |
| `order-ecs-mem-high` | `acs_ecs_dashboard` / `memory_usedutilization` | 60s × 5 | Warn ≥80%，Critical ≥90% | Critical | `order-oncall` |
| `order-ecs-disk-high` | `acs_ecs_dashboard` / `diskusage_utilization` | 60s × 5 | Warn ≥80%，Critical ≥85% | Critical | `order-oncall` |
| `order-rds-conn-high` | `acs_rds_dashboard` / 连接数使用率（以控制台为准） | 60s × 5 | ≥80% | Critical | `order-oncall` |
| `order-site-api-down` | 站点监控 / 下单接口可用率 | 60s × 2 | <99% | Critical | `order-oncall` |

以 CPU 规则为例（CLI 用 `PutResourceMetricRule`，一个规则可同时给多台实例）：

```bash
aliyun cms PutResourceMetricRule --RuleName order-ecs-cpu-high --Namespace acs_ecs_dashboard \
  --MetricName CPUUtilization --Resources '[{"instanceId":"i-bp1a...order01"},{"instanceId":"i-bp1b...order02"}]' \
  --Period 60 --Interval 60 --SilenceTime 600 \
  --Escalations.Warn.Statistics Average --Escalations.Warn.ComparisonOperator GreaterThanOrEqualToThreshold \
  --Escalations.Warn.Threshold 75 --Escalations.Warn.Times 5 \
  --Escalations.Critical.Statistics Average --Escalations.Critical.ComparisonOperator GreaterThanOrEqualToThreshold \
  --Escalations.Critical.Threshold 85 --Escalations.Critical.Times 5 \
  --ContactGroups order-oncall
```

预期返回 `Success=true`、`Code=200` 并生成 `RuleId`。`Statistics` 只能填该指标支持的统计方法（如 Average、Maximum），填错会校验失败；`SilenceTime` 单位是秒，600 表示未恢复时每 10 分钟最多重复通知一次。内存、磁盘规则把 `MetricName` 与阈值替换即可，RDS 规则的 `Resources` 维度按控制台“云产品监控”里列出的维度填写。

### 3.5 告警验证、静默与事件订阅

- 验证规则是否能触发：临时把测试实例的阈值调到必然命中（或对测试实例压测），观察 `DescribeAlertLogList` 出现 `TRIGGERED` 事件与通知送达，再把阈值改回。
- 查询报警历史：

```bash
aliyun cms DescribeAlertLogList --RuleName order-ecs-cpu-high --EventType TRIGGERED \
  --StartTime 1795831200000 --EndTime 1795834800000 --PageSize 20
```

预期 `AlertLogList` 中每条含 `RuleName`、`Product`、`MetricName`、`Level`（通知级别 P2/P3/P4）、`AlertTime`、`LevelChange`（如 `P2->P2` 与恢复时的 `P2->OK`）。`StartTime` 与 `EndTime` 为毫秒时间戳，跨度不能超过 15 天，只能查最近一年。

- 发布或割接前在控制台对相关规则设置**报警黑名单 / 静默**并设定结束时间，避免维护窗口内刷屏；变更结束立即解除。
- **事件订阅**：在云监控事件中心或 EventBridge 为 ECS 状态变化、安全事件创建订阅，投递到 MNS 队列、函数计算或 Webhook；事件类告警不需要阈值，例如“实例进入 Stopped”直接走 P1 通知。

## 四、日志服务 SLS 的采集、索引、查询与保留

核心判断：**日志服务不是免费硬盘，成本由写入、索引和存储共同决定；索引字段每多一个都在持续付费，先定保留期和索引白名单，再谈采集。**

### 4.1 模型与三云对照

| 概念 | 阿里云 SLS | AWS CloudWatch Logs | 腾讯云 CLS |
|---|---|---|---|
| 顶层隔离 | Project（地域内） | Log group | Logset |
| 日志库 | Logstore（Standard / Query 规格） | Log stream | Topic |
| 采集端 | Logtail（新版本为 LoongCollector / iLogtail 2.x） | CloudWatch Agent / Lambda | LogListener |
| 索引与查询 | 全文索引 + 字段索引 + SQL | Logs Insights | 索引 + 检索 SQL |
| 保留期 | 1–3650 天，可分层热/低频/归档 | 1 天–永久，可导出 S3 | 1–3600 天，可投递 COS |

### 4.2 采集配置与 Logtail 检查

标准流程：创建 Project 与 Logstore → 在 ECS 上用控制台一键安装 Logtail（或机器组页面复制的安装命令）→ 创建机器组并按 IP 或自定义标识圈定实例 → 创建 Logtail 采集配置（例如采集 `/var/log/order/*.log`）→ 开启字段索引。

采集配置的关键项：

- 日志路径用通配但别写成 `/var/log/**` 扫全盘；按应用分目录，避免把系统日志一并采进来。
- 格式优先 JSON（一行一条），业务代码直接输出结构化 JSON；Java 多行堆栈用“多行模式”按行首匹配合并成单条，否则异常堆栈会被拆散。
- 在采集端就过滤掉 `DEBUG` 与健康检查访问日志，比采进来再删除便宜得多。
- 容器场景只选一种采集方式（Logtail DaemonSet 采集 stdout 或节点文件），不要两边都采导致重复日志。

在 ECS 上确认 Logtail 进程在运行：`ps -ef | grep -iE 'ilogtail|logtail' | grep -v grep`，并在 SLS 控制台机器组页看心跳状态为正常；没有心跳先查安装命令里的地域与机器组标识是否和当前地域一致。

### 4.3 索引与 SQL 查询

索引默认关闭，不开索引无法查询。开启原则：**只给排障和告警要用到的字段建字段索引**；全文索引按需开启。订单服务推荐索引字段：`level`、`orderId`、`traceId`、`path`、`status`、`latencyMs`；不要把 `msg` 这种长文本同时建全文和字段索引。

```sql
-- 最近 15 分钟 ERROR 日志按分钟聚合（告警与看板使用）
level: ERROR | select date_trunc('minute', __time__) as minute, count(*) as err_cnt
  group by minute order by minute desc limit 30

-- 过去 1 小时报错最多的 10 个订单
level: ERROR | select "orderId" as order_id, count(*) as cnt
  group by order_id order by cnt desc limit 10

-- 下单接口慢请求分布
path: "/api/orders" and latencyMs > 1000
| select count(*) as slow_cnt, approx_percentile(latencyMs, 0.95) as p95
```

命令行查询（`aliyunlog` 为 SLS 旧版 CLI，查询分析语法与上面一致）：

```bash
aliyunlog log get_log_all --project="order-prod-sls" --logstore="order-app" --from_time="2026-11-28 10:00:00+8:00" \
  --to_time="2026-11-28 10:10:00+8:00" --query='level: ERROR | select count(*) as err_cnt' --format-output=json
```

预期返回中 `meta.hasSQL=true`、`meta.keys` 含 `err_cnt`，`data` 为对应计数（示例值 12）。查询为空先检查索引是否开启、时间范围是否覆盖、字段名大小写与分词方式。

### 4.4 SLS 日志告警

SLS 告警规则直接对查询或分析结果判断，适合“云监控看不到的业务信号”，例如错误日志激增、下单接口 500 比例升高、支付回调失败。配置三要素：

```sql
-- 查询区间 5 分钟，触发条件：err_cnt > 50
level: ERROR | select count(*) as err_cnt
```

- 查询区间与触发条件配对：区间 5 分钟，条件 `err_cnt > 50`，连续 2 次触发才算 P2；阈值可按分钟均值换算，别直接照搬 1 分钟的数量。
- 通知渠道复用同一值班联系人：钉钉机器人 + 短信，P1 类可加电话；配置恢复通知，避免告警恢复后没人知道。
- 同一个错误导致 20 个订单失败时，按 `orderId` 聚合后的 SQL 比“每条 ERROR 一条告警”安静得多；也可以设置合并/静默窗口。

### 4.5 保留期与计费

Logstore 默认保留 30 天，范围 1–3650 天（3650 表示永久）。两种计费模式与主要计费项如下（中国站公共云按量价示例，2026-11，实际以官网为准）：

| 计费项 | 单价（示例） | 说明 |
|---|---|---|
| 原始写入数据量（按写入数据量计费） | 0.4 元/GB | 写入后 30 天内热存储免费，加工、投递、告警等不另计费 |
| 读写流量（按使用功能计费） | 0.18 元/GB | 按压缩后大小计算，压缩率通常 5–10 倍；每月 500 MB 免费额度 |
| 索引流量-日志索引 | 0.35 元/GB（Standard）；Query 规格 0.1 元/GB | 按原始未压缩日志中建索引的部分计算；每月 500 MB 免费额度 |
| 存储空间-热存储 | 0.0115 元/GB/天 | 压缩后的日志 + 未压缩的索引数据；每月 500 MB 免费额度 |
| 存储空间-低频存储 / 归档存储 | 0.005 / 0.0017 元/GB/天 | 高频查询 30 天以上用低频；长期审计归档用归档 |

智能分层存储的约束：热存储至少 7 天后可转低频，热存储至少 30 天后可转归档，低频至少 30 天后可转归档，归档至少存 60 天；分层数据仍可查询分析，无需取回。选择计费模式的快速判断：**保留接近或超过 30 天、索引字段多，按写入数据量计费通常更划算；只存很短或只有少量日志，按使用功能计费的免费额度更友好。** 只归档审计、只需要关键词检索不需要 SQL 时，用 Query 规格 Logstore（仅支持关键词搜索，不支持 SQL 分析）。

## 五、运维告警治理

核心判断：**告警的价值不在数量，而在每一条都能指向动作；误报和不可行动的告警比没有告警更糟，因为它会训练所有人忽略告警。**

### 5.1 告警分级与响应 SLA

| 级别 | 判定标准 | 通知 | 首次响应 | 升级 / 关闭条件 |
|---|---|---|---|---|
| P1 | 用户可感知的不可用或数据风险 | 电话 + 短信 + 钉钉 @值班 | 5 分钟 | 15 分钟未确认升级到负责人；用户恢复且告警解除后关单 |
| P2 | 资源即将耗尽或业务指标劣化 | 短信 + 钉钉群 | 30 分钟 | 2 小时未处理升级；指标恢复正常关单 |
| P3 | 趋势类、到期提醒、非核心 | 邮件 + 日报汇总 | 次日 | 进待办，周会过一遍 |
| P4 | 信息记录 | 仅记录或周报 | 无 | 不通知个人，避免打扰 |

### 5.2 抑制、静默与维护窗口

- **维护静默**：发布、扩缩容、数据库变更前，在云监控对涉及的规则设“报警黑名单/静默”，在 SLS 告警设静默或临时关闭，并写清开始与结束时间；变更结束立刻解除。
- **依赖抑制**：主机宕机或网络中断时，抑制同一实例上的 CPU、磁盘、进程类告警，只保留一条根因告警；否则一次宕机触发 10 条不同规则。
- **聚合与去重**：同一规则多实例同时命中时在通知模板里按规则聚合；SLS 告警在 SQL 层按 `orderId`、错误码聚合；设置合理的通道沉默周期（未恢复每 10–30 分钟提醒一次）。
- **告警风暴止损**：一次发布引发 50+ 条告警时，先人工静默相关规则并保留入口/可用性两类 P1，别在群里逐条排查。

### 5.3 值班与通知路由

- 联系组按业务线拆（`order-oncall`、`payment-oncall`），不把所有告警塞进一个群；每个联系组至少 2 人，主备都激活手机/邮箱/钉钉。
- 值班表与电话升级：云监控 1.0 的规则只能绑联系组，要做“15 分钟未确认再打给 backup”就用 Webhook 把告警接到 OnCall/工单系统，或用云监控 2.0 的通知策略与腾讯云告警策略自带的升级能力。
- 告警内容要带上下文：实例 ID、当前值、阈值、首次触发时间、Dashboard 链接和 Runbook 链接；只写“CPU 高”的告警等于没写。
- 用 `PutContactGroup --EnableSubscribed true` 开启周报订阅给团队邮箱，日常趋势不必靠告警发现。

### 5.4 误报治理闭环

每周花 30 分钟做一次告警复盘，分四步：

1. **统计**：导出上周 `DescribeAlertLogList` 与 SLS 告警记录，按规则名统计条数、确认时长与是否有人采取动作。注意 `DescribeAlertLogList` 的 `Level` 是通知级别（P2–P4/OK），不是规则严重级别。
2. **分类**：把每条告警标为“可行动 / 误报 / 重复 / 无动作”。常见误报原因是阈值过低、用 60 秒 Average 抓瞬时毛刺、维护窗口未静默、实例已下线但规则未删、无数据未处理。
3. **调整**：把统计周期拉长到 5 分钟并增加连续次数、阈值按 P95 上调、加生效时间、合并重复规则、删除 90 天无动作的规则；云监控 2.0 的通知策略优先按严重级别路由，避免所有告警电话轰炸。
4. **复审**：调整后观察一周，确认没有漏报（对照事故记录）也没有新增噪音；把结论写进规则注释或值班手册。

### 5.5 告警质量指标

| 指标 | 口径 | 目标 |
|---|---|---|
| 日均告警数 | 7 天触发告警总数 / 7 | 环比不上升，P1 占比 ≤10% |
| 有效告警率 | 触发后 24 小时内有处理动作或 Close 的比例 | ≥80% |
| 误报率 | 标记为误报的告警 / 总告警 | <10% |
| 平均确认时长 MTTA | 告警触发到值班确认 | P1 ≤5 分钟，P2 ≤30 分钟 |
| 僵尸规则数 | 90 天未触发或无人处理动作的规则 | 0 |
| 无数据规则数 | 因插件离线导致无数据的告警规则 | 0（纳入巡检） |

## 六、成本模型与 FinOps 方法

核心判断：**云账单不是一张“总价”，而是计费方式 × 资源规格 × 使用时长 × 流量与请求 × 存储层级 的乘积；先做标签分账让每一块钱有主人，再谈优化。**

### 6.1 计费方式

| 方式 | 适用场景 | 折扣与风险 | 注意事项 |
|---|---|---|---|
| 按量付费 | 波峰波谷大、测试环境、短期项目 | 单价最高，随停随省 | 忘记释放会持续扣费；配合定时启停 |
| 包年包月 | 7×24 稳定运行的生产资源 | 比按量便宜，需预付；提前退订有约束 | 降配与退订规则按官网；停机仍计费 |
| 节省计划 / 预留实例券 | 长期稳定用量，承诺 1 年或 3 年 | 以承诺换折扣，适合基线用量 | 只抵扣匹配的产品与规格范围，先算清基线再承诺 |
| 抢占式实例 | 无状态批处理、可中断任务 | 最便宜，随时可能被回收 | 不用于数据库与订单核心链路 |

### 6.2 费用构成与容易忽略的项

| 类别 | 费用项 | 常见浪费 |
|---|---|---|
| 计算 | ECS 实例、系统盘、镜像 | 低利用率不降配；测试环境 7×24 开机 |
| 存储 | 云盘、快照、OSS 标准/低频/归档、归档取回 | 手动快照越积越多；冷数据一直放标准存储 |
| 网络 | 公网出流量、EIP、NAT 网关、跨地域流量、CDN 回源 | 按固定带宽却在低谷付费；未绑定的 EIP 持续计费 |
| 可观测性 | SLS 写入/索引/存储、云监控站点与自定义指标、KMS 密钥与凭据、安全产品版本 | SLS 全字段索引 + 365 天热存；无用的日志仍在写入 |
| 其他 | SLB 实例费、Key Management、域名与证书 | 测试环境遗留 SLB、过期资源未释放 |

### 6.3 标签分账

标签是分账的最小单位。先定标签规范，再要求所有新资源必须带标签，月末核对未打标比例与分账账单：

| 标签 Key | 取值示例 | 说明 |
|---|---|---|
| `env` | `prod` / `staging` / `test` | 环境，用于区分生产与测试成本 |
| `app` | `order-service` | 应用或系统名 |
| `team` | `order-team` | 负责团队 |
| `cost-center` | `CC-1001` | 财务成本中心，预算与分账的主维度 |
| `project` | `order-2026` | 项目，可选 |

批量打标示例（ECS）：

```bash
aliyun ecs TagResources --RegionId cn-shanghai --ResourceType instance \
  --ResourceId.1 i-bp1a...order01 --ResourceId.2 i-bp1b...order02 \
  --Tag.1.Key env --Tag.1.Value prod --Tag.2.Key app --Tag.2.Value order-service \
  --Tag.3.Key team --Tag.3.Value order-team --Tag.4.Key cost-center --Tag.4.Value CC-1001
```

预期返回 `RequestId` 且无报错；核对标签：

```bash
aliyun ecs DescribeInstances --RegionId cn-shanghai | jq -r '.Instances.Instance[] | [.InstanceId, (.Tags.Tag // [] | map(.TagKey+"="+.TagValue) | join(","))] | @tsv'
```

预期每行输出 `i-bp1a...order01  env=prod,app=order-service,team=order-team,cost-center=CC-1001`。除 ECS 外，OSS Bucket、RDS、SLS Project、EIP 等也要按同一套 Key 打标；没有打标的资源在分账账单里只能落入“未分配”。

### 6.4 预算与成本告警

在“费用与成本 > 预算管理”配置预算（提交前核对最新计费延迟：**账单数据相对实际消耗约延迟 24 小时，实例级规格等信息延迟约 48 小时，当月最终账单在次月 3 日 12:00 后生成**）。所以不要只设 100% 实际阈值，要加 80% 提前预警和预测阈值。

预算配置定义（`finance/budgets/order-prod-monthly.json`，按控制台字段填写并版本化保存）：

```json
{
  "BudgetName": "order-prod-monthly",
  "Period": "MONTHLY",
  "Amount": 30000,
  "Currency": "CNY",
  "Scope": {"Type": "Tag", "Key": "cost-center", "Value": "CC-1001"},
  "Thresholds": [
    {"Type": "ACTUAL", "At": 80, "Notify": ["finance@example.com", "order-oncall"]},
    {"Type": "ACTUAL", "At": 100, "Notify": ["finance@example.com", "order-oncall", "cto@example.com"]},
    {"Type": "FORECAST", "At": 100, "Notify": ["finance@example.com"]}
  ]
}
```

配套规则：预算按标签 `cost-center` 圈定而不是整个账号，否则会把别的团队算进来；设置“当周环比上涨超过 20%”的异常提醒；通知接收人必须是已激活的联系方式；每月初把实际账单与预算执行率写进 FinOps 报表。

### 6.5 账单查询命令

```bash
# 按产品汇总某账期费用（当月数据仅供参考）
aliyun bssopenapi QueryAccountBill --BillingCycle 2026-11 --Granularity MONTHLY \
  --IsGroupByProduct true --PageSize 100
# 按天、按实例查明细（Granularity=DAILY 时 BillingDate 必填）
aliyun bssopenapi DescribeInstanceBill --BillingCycle 2026-11 --Granularity DAILY \
  --BillingDate 2026-11-27 --ProductCode ecs --MaxResults 100
```

预期输出（`QueryAccountBill` 节选，示例）：

```json
{"Success": true, "Code": "Success", "Data": {"BillingCycle": "2026-11", "TotalCount": 7, "Items": {"Item": [
  {"ProductCode": "ecs", "ProductName": "云服务器ECS", "SubscriptionType": "Subscription", "PretaxAmount": 12600.00, "PaymentAmount": 12600.00},
  {"ProductCode": "oss", "ProductName": "对象存储OSS", "SubscriptionType": "PayAsYouGo", "PretaxAmount": 5600.00, "PaymentAmount": 5600.00}]}}}
```

`DescribeInstanceBill` 结果按实例列出 `InstanceID`、`InstanceSpec`、`BillingItem`（如带宽、云盘、实例）与应付金额，翻页用返回的 `NextToken`。分拆型产品（OSS、CDN、共享带宽等）按 Bucket、域名、EIP 拆分的费用不在 `QueryAccountBill` 里，要到“分账账单”查看。

## 七、成本优化实操

核心判断：**优化顺序按“先零风险、后动架构”：闲置与浪费先清（释放、降保留、生命周期），再谈计费方式与规格，最后才动架构；每一项都要能回到单位经济指标，而不是只看账单降了多少。**

### 7.1 优化优先级

| 措施 | 节省潜力 | 风险 | 实施周期 | 说明 |
|---|---|---|---|---|
| 释放闲置 EIP、未挂载云盘、废弃 SLB | 中 | 低（先确认无流量） | 1 天 | 释放后不可恢复 |
| 快照清理与自动策略 | 中 | 低（保留必要恢复点） | 1 周 | 历史快照长期计费 |
| SLS 保留期、索引字段、计费模式 | 高 | 低（确认审计要求） | 1 周 | 日志常是隐藏大户 |
| OSS 生命周期与碎片清理 | 高 | 中（删除规则不可逆） | 1 周 | 规则覆盖语义，先查现有规则 |
| 公网带宽计费方式、闲置 EIP 释放 | 中 | 低 | 1 周 | 按使用流量需设带宽峰值 |
| 非生产资源定时启停 | 高（测试环境） | 低 | 1 周 | 仅对按量实例节省计算费 |
| 低利用率 ECS 降配、按量转包年/节省计划 | 高 | 中（需停机或变更窗口） | 2–4 周 | 先观察 14 天 P95 |
| 架构改造（读写分离、CDN、缓存） | 高 | 高 | 1–3 个月 | 最后做，按业务价值排序 |

### 7.2 闲置资源识别

```bash
# 未绑定的 EIP（InstanceId 为空）
aliyun vpc DescribeEipAddresses --RegionId cn-shanghai | jq -r '.EipAddresses.EipAddress[] | select((.InstanceId // "") == "") | [.AllocationId, .IpAddress, .Bandwidth, .InternetChargeType] | @tsv'
# 未挂载的云盘（Status=Available），释放前先快照确认无数据依赖
aliyun ecs DescribeDisks --RegionId cn-shanghai --Status Available | jq -r '.Disks.Disk[] | [.DiskId, .Size, .Category, .InstanceId] | @tsv'
# 人工快照清点：按创建时间排序看是否有过期手动快照
aliyun ecs DescribeSnapshots --RegionId cn-shanghai --PageSize 100 | jq -r '.Snapshots.Snapshot[] | [.SnapshotId, .SourceDiskId, .CreationTime, .Description] | @tsv' | sort -k3 | head -20
```

预期输出：第一条每行一个未绑定 EIP 的 `AllocationId`、IP、带宽与计费方式（如 `eip-bp1... 203.0.113.21 5 PayByTraffic`，无闲置时为空）；第二条每行一个 `Available` 状态云盘的 ID、容量、类型与空实例列；第三条按创建时间列出最早的 20 个快照供人工判断是否过期。

释放前先确认：EIP 是否被 DNS 解析或白名单引用；云盘是否挂载在快照恢复流程里；SLB 后端是否还有流量（看云监控连接数与流量为 0 持续 14 天再删）。

### 7.3 低利用率 ECS 的降配与计费方式转换

- 观察 14 天：CPU 使用率 P95 <20%、内存 P95 <40%（需主机监控）、磁盘用量与业务确认有余量，才进入降配候选。
- 降配一次 1–2 档（如 4C16G → 2C8G），在维护窗口执行并观察一周错误率与延迟；包年包月实例降配与退款规则按官网，避免先买再退的差价损失。
- 稳定运行的按量实例改为包年包月或纳入节省计划；节省计划只承诺基线部分，峰值仍走按量，避免承诺过量。
- 不要把数据库或有状态中间件放抢占式实例；无状态批处理与 CI Runner 才适合。

### 7.4 快照与镜像治理

- 为生产云盘绑定自动快照策略（如每天 03:00，保留 30 天），测试环境保留 7 天；手动快照仅在变更前打，变更验证通过 7 天后删除。
- 自动快照策略只能约束自动快照，**手动快照不会自动过期**，必须月度清点。
- 释放云盘前确认是否还需要保留快照；不再需要的快照与镜像一并删除。删除前先用 `DescribeSnapshots` 导出清单并二次确认，删除不可恢复。

### 7.5 OSS 生命周期与存储类型

把“热数据”和“冷数据”分开：近 30 天要频繁读取的放标准存储，较少访问转低频访问，长期只读审计转归档，临时目录到期删除。`finance/oss/order-log-lifecycle.xml`：

```xml
<?xml version="1.0" encoding="UTF-8"?>
<LifecycleConfiguration>
  <Rule>
    <ID>exports-archive</ID><Prefix>exports/</Prefix><Status>Enabled</Status>
    <Transition><Days>30</Days><StorageClass>IA</StorageClass></Transition>
    <Transition><Days>90</Days><StorageClass>Archive</StorageClass></Transition>
    <Expiration><Days>365</Days></Expiration>
  </Rule>
  <Rule>
    <ID>tmp-cleanup</ID><Prefix>tmp/</Prefix><Status>Enabled</Status>
    <Expiration><Days>7</Days></Expiration>
    <AbortMultipartUpload><Days>3</Days></AbortMultipartUpload>
  </Rule>
</LifecycleConfiguration>
```

```bash
# PutBucketLifecycle 是覆盖语义：先导出已有规则再合并，别把别人配的规则覆盖掉
ossutil api put-bucket-lifecycle --bucket order-log-archive --lifecycle-configuration file://finance/oss/order-log-lifecycle.xml
ossutil api get-bucket-lifecycle --bucket order-log-archive
```

预期退出码 0，无报错；`get-bucket-lifecycle` 能看到 `exports-archive` 与 `tmp-cleanup` 两条规则。注意：规则创建后 24 小时内加载，OSS 每天北京时间 8:00 开始执行；低频存储有最短存储天数（30 天）与取回费用，归档存储取回需要解冻时间；`AbortMultipartUpload` 清理未完成分片，能消掉“账单有存储量却看不到对象”的碎片费用。

### 7.6 日志保留与索引降本

- 保留期：线上排障日志热存 30 天 + 低频/归档到 90–180 天，审计日志单独 Logstore 用 Query 规格长期保存；不要默认 365 天全量热存。
- 索引：只对查询与告警必需字段建索引，关闭 `msg` 等长文本的全文/字段索引；日志体量大的可改按写入数据量计费。
- 示例计算：某 Logstore 原始日志 30 GB/天，原全字段索引约 30 GB/天、热存 365 天（按使用功能计费）：索引约 30 × 0.35 × 30 = 315 元/月，存储约 (6 + 30) GB/天累积 × 0.0115 元/GB/天，稳态后每月存储约 4 万元级别；改为 6 个字段索引（约 6 GB/天）、保留 90 天（热 30 天 + 归档 60 天）并切换按写入数据量计费后，费用降幅通常超过 70%。实际以账单试算为准，改完用下一账期账单验证。

### 7.7 公网带宽与流量

- 固定带宽与按使用流量没有绝对优劣：带宽长期跑满（如持续 >60% 峰值）选固定带宽或带宽包；波峰波谷明显、夜间低谷多选按使用流量并设置带宽峰值上限。
- 用云监控的 ECS 网络出速率指标看 14 天 P95 与最大值，按 P95 估算固定带宽，按总出流量估算流量计费，取更省的一种。
- 释放闲置 EIP，多个 EIP 用共享带宽包降低单价；ECS 访问同地域 OSS 走内网 Endpoint，不绕公网；大文件下载与回源走 CDN，减少源站公网出流量。

### 7.8 非生产资源自动启停

测试环境 ECS 只在工作日 08:30–20:30 开机。用一台小 ECS 或 CI Runner 跑脚本，凭证使用实例 RAM 角色（不要放 AK），脚本最小权限只允许启停指定标签的实例：

```bash
#!/usr/bin/env bash
# /usr/local/bin/order-test-ecs-schedule.sh 用法：order-test-ecs-schedule.sh start|stop
set -euo pipefail
ACTION="$1"; INSTANCES=(i-bp1test01 i-bp1test02)
for id in "${INSTANCES[@]}"; do
  if [ "$ACTION" = "start" ]; then
    aliyun ecs StartInstance --RegionId cn-shanghai --InstanceId "$id"
  else
    aliyun ecs StopInstance --RegionId cn-shanghai --InstanceId "$id" --StoppedMode StopCharging
  fi
done
```

```cron
# crontab -e：仅工作日启停，输出写日志便于核对
30 8 * * 1-5 /usr/local/bin/order-test-ecs-schedule.sh start >> /var/log/ecs-schedule.log 2>&1
30 20 * * 1-5 /usr/local/bin/order-test-ecs-schedule.sh stop >> /var/log/ecs-schedule.log 2>&1
```

预期结果：工作日到点后两台测试 ECS 在控制台状态于 `Running` 与 `Stopped` 间切换，`/var/log/ecs-schedule.log` 无报错，非工作时段 CPU 与公网流量指标归零。边界：只有按量付费实例选择 `StopCharging`（节省停机模式）才免收 vCPU 与内存费用，云盘和快照照常计费，实例重启后公网 IP 可能变化；**包年包月实例停机照样扣费**，做定时启停前先确认计费方式。云助手或 OOS 定时运维可以作为不依赖自建脚本的替代方案。

## 八、排障现场手册

云监控与成本的排障顺序是“数据有没有 → 规则对不对 → 通知通不通 → 账单归谁”，不要先改阈值或先删告警。

### 8.1 现象速查表

| 现象 | 最可能原因 | 第一条检查 |
|---|---|---|
| 实例没有监控数据 | 插件未装或未运行、实例刚创建、命名空间/维度填错、查询周期不对 | `aliyun cms DescribeMonitoringAgentStatuses --InstanceIds i-xxx` |
| 内存/磁盘指标缺失 | 只看了基础监控，未装主机监控插件 | 看插件状态与 `DescribeMetricList` 查 `memory_usedutilization` |
| 主机监控 Agent 离线 | 插件进程异常、升级失败、到服务端点 443 不通、系统时间偏差 | `DescribeMonitoringAgentStatuses` 看 `OsMonitorErrorDetail`，实例内查时间与出站 |
| 告警不触发 | 规则未启用、维度不匹配、数据缺失不告警、连续次数未满足、黑名单/静默中 | `DescribeMetricList` 确认有数据，`DescribeAlertLogList` 查历史 |
| 告警不通知 | 联系人未激活、联系组没绑对、钉钉机器人限流/关键词不匹配 | `DescribeContactList` 看激活状态与规则联系组 |
| 告警风暴 / 重复 | 沉默周期太短、同规则多实例未聚合、未做依赖抑制 | 看规则 `SilenceTime`、维护窗口与聚合配置 |
| 日志延迟或查不到 | Logtail 断点重传、采集路径错、索引未开、Shard 打满、时间范围错 | 机器组心跳 + SLS 控制台 Logtail 状态 + 索引配置 |
| 账单突增 | 按量资源忘释放、流量/请求超量、快照或日志增长、新地域资源、AK 泄露挖矿 | `QueryAccountBill` 按产品对比上月；`DescribeInstanceBill` 按天按实例 |
| 预算告警没响 | 账单延迟 24 小时、预算范围或标签错、阈值类型没配、通知未激活 | 查预算范围、阈值、已出账金额与联系组 |
| 标签缺失 | 创建时没打、批量工具漏掉、产品不支持标签、分账账单 T+1 | `DescribeInstances` 看 `.Tags.Tag`，核对未打标清单 |
| SLS 查询无结果 | 索引未开启或字段未建索引、分词/大小写、时间范围不覆盖 | 检查索引配置并用 `*` 查最近 5 分钟 |

### 8.2 实例没监控数据与 Agent 离线

```bash
# 1) 插件状态与错误详情（实例 ID 用逗号分隔）
aliyun cms DescribeMonitoringAgentStatuses --InstanceIds 'i-bp1a...order01'
# 2) 查基础指标是否有数据（时间格式 YYYY-MM-DD hh:mm:ss，区间 ≤31 天）
aliyun cms DescribeMetricList --Namespace acs_ecs_dashboard --MetricName CPUUtilization \
  --Dimensions '[{"instanceId":"i-bp1a...order01"}]' --Period 60 --StartTime "2026-11-28 09:00:00" --EndTime "2026-11-28 09:10:00"
# 3) 查内存指标，确认插件数据是否落库
aliyun cms DescribeMetricList --Namespace acs_ecs_dashboard --MetricName memory_usedutilization \
  --Dimensions '[{"instanceId":"i-bp1a...order01"}]' --Period 60 --StartTime "2026-11-28 09:00:00" --EndTime "2026-11-28 09:10:00"
```

判断顺序：基础监控 `CPUUtilization` 有数据而 `memory_usedutilization` 为空 → 插件问题；两者都为空 → 维度或地域写错，或实例刚创建不足 1–2 分钟。插件 `Status` 非 running 时看 `OsMonitorErrorCode` / `OsMonitorErrorDetail`；在实例内核对 `date -u` 时间是否准确、能否访问云监控服务端点 443（用 `nc -vz metrics.cn-shanghai.aliyuncs.com 443` 验证），不通查安全组出方向、NAT/代理与 DNS；仍无法恢复就重新一键安装插件。

### 8.3 告警不触发与不通知

```bash
# 1) 指标到底有没有数据（先证明数据面正常）
aliyun cms DescribeMetricList --Namespace acs_ecs_dashboard --MetricName CPUUtilization \
  --Dimensions '[{"instanceId":"i-bp1a...order01"}]' --Period 60 --StartTime "2026-11-28 09:00:00" --EndTime "2026-11-28 09:30:00"
# 2) 看规则的评估与历史报警
aliyun cms DescribeAlertLogList --RuleName order-ecs-cpu-high --LastMin 120 --PageSize 20
```

常见原因逐项排除：规则 `enabled=false`；`Resources` 维度里实例 ID 写错或漏了磁盘挂载点；`Times` 需要连续 N 个周期，抖动未达次数；当前处于报警黑名单/静默或规则不在生效时间段；*无数据*不会触发普通阈值告警；聚合规则与指标周期不匹配。若历史里有 `TRIGGERED` 但人没收到：检查联系人是否已点激活链接、联系组是否绑到规则、钉钉机器人是否被限流或安全设置关键词不匹配、短信/电话额度是否用尽；同时注意 `DescribeAlertLogList` 的 `Level` 是通知级别（P2/P3/P4/OK），不是规则级别，通知没发出去时可能只有较低通知级别或没有记录。

### 8.4 日志延迟与无日志

```bash
# 1) 查 Logstore 配置（保留期、索引等元数据）
aliyunlog log get_logstore --project_name="order-prod-sls" --logstore_name="order-app" --format-output=json
# 2) 不写过滤条件，查最近 5 分钟有没有日志进来
aliyunlog log get_log_all --project="order-prod-sls" --logstore="order-app" \
  --from_time="5 min ago" --to_time="now" --query='*' --format-output=json
```

有数据但查询为空：索引未开启、字段名大小写不匹配、分词方式不对（字段索引 `orderId` 是大小写敏感的精确匹配）、时间范围没覆盖或 SQL 有语法错。最近 5 分钟也没有数据：在 SLS 控制台看机器组心跳和采集配置是否成功下发；实例挂掉重启后 Logtail 会断点续传，积压大时会有延迟；若写入突增导致 Shard 打满（写入限流/延迟），检查 Logstore Shard 数量并按需分裂；采集路径写错或权限不足（Logtail 读不到文件）看采集错误日志。

### 8.5 账单突增排查

```bash
# 1) 按产品对比本月与上月，先定位是哪个产品涨了
aliyun bssopenapi QueryAccountBill --BillingCycle 2026-11 --Granularity MONTHLY --IsGroupByProduct true --PageSize 100
aliyun bssopenapi QueryAccountBill --BillingCycle 2026-10 --Granularity MONTHLY --IsGroupByProduct true --PageSize 100
# 2) 对涨幅最大的产品按天、按实例下钻
aliyun bssopenapi DescribeInstanceBill --BillingCycle 2026-11 --Granularity DAILY \
  --BillingDate 2026-11-27 --ProductCode ecs --MaxResults 100
```

常见元凶：按量付费实例或 GPU 实例忘释放；公网出流量或 NAT 网关流量暴涨；OSS 请求次数与碎片未清理；快照/镜像累积；SLS 写入或索引翻倍；新开地域的资源未接入标签与预算；AccessKey 泄露后用于挖矿（同时查 ActionTrail 的 `RunInstances`、安全组变更与云安全中心告警，见《RAM与KMS云权限密钥管理》）。注意当月账单仅供参考且延迟约 24 小时，最终以次月 3 日 12:00 后账单为准。

### 8.6 预算告警与标签缺失

- 预算没响：账单延迟意味着“已出账金额”低于实际消耗，100% 实际阈值可能很晚才触发；补 80% 阈值与预测阈值；核对预算范围是按标签还是账号，标签缺失的资源不会计入按标签预算；确认通知邮箱/短信已激活。
- 标签缺失：`aliyun ecs DescribeInstances --RegionId cn-shanghai | jq '.Instances.Instance[] | select((.Tags.Tag // []) | length == 0) | .InstanceId'` 列出无标签实例；OSS/RDS 在各自控制台或资源中心补标；分账账单按天更新有延迟，别在打完标签当天质疑报表没变。
- 分拆型费用（OSS Bucket、EIP、CDN 域名）按分账账单查看，不在账号账单的实例明细里。

## 九、FinOps 报表与月度复盘

核心判断：**成本优化不是一次性项目，而是“可见 → 归责 → 优化 → 复盘”的月度循环；只报总金额的报表没有用，报表要能让每个团队看到自己那一行并知道下一步做什么。**

### 9.1 月度 FinOps 报表结构

| 模块 | 指标 | 数据来源 |
|---|---|---|
| 总览 | 当月总账单、环比、预算执行率、月末预测 | `QueryAccountBill`、预算管理 |
| 分产品 | ECS、RDS、OSS、SLS、网络、快照各自金额与环比 | `QueryAccountBill` 按产品汇总 |
| 分团队 | 按 `cost-center` / `team` 标签的费用与占比，未分配金额 | 分账账单、财务单元 |
| 单位经济 | 每千单云成本 = 月云成本 ÷ 月订单量 × 1000；单 GB 存储成本 | 账单 + 业务报表 |
| 优化跟踪 | 本月已实施措施、节省金额、待办项、负责人、截止日期 | 优化台账 |

### 9.2 月度复盘议程与节奏

会议 45 分钟：10 分钟看总览与异常产品，15 分钟看预算预警与未打标资源，15 分钟过优化台账（已完成项验证、未完成项卡点、新增候选），5 分钟确认下月行动项与负责人。节奏固定为：日（预算与 P1 告警）、周（告警质量与误报治理）、月（成本复盘与 FinOps 报表）、季（计费方式、节省计划与架构评审）。

### 9.3 责任与文化

FinOps 分三阶段：Inform（账单可见、标签分账、预算告警）→ Optimize（闲置、保留期、生命周期、计费方式）→ Operate（把成本指标纳入团队常规看板与发布评审）。工程团队对资源使用量与架构效率负责，财务负责规则与预算口径，平台团队提供标签、看板与自动化工具；每条优化项必须有负责人和截止日期，否则复盘会变成“大家都知道但没人动”。

## 十、最佳实践案例

![CloudMonitor云监控与成本优化案例执行流程](./assets/04-CloudMonitor云监控与成本优化/03-案例执行流程.svg)

### 10.1 案例背景

一家电商公司的订单业务：生产 2 台 ECS（4C16G 包年包月）、测试 1 台 ECS（4C8G 按量 7×24 开机）、RDS MySQL 4C8G、SLB、3 个 EIP（其中 1 个未绑定）、OSS `order-prod` 与 `order-log-archive`、2 台 ECS 上的应用日志写入 SLS。改造前月账单 48,600 元，资源几乎没有标签；主机未装云监控插件，只有 CPU 基础告警；137 条告警规则全部发到一个人微信/钉钉群，日均告警 210 条、可行动不足四分之一；快照手动累积 1.8 TB；SLS 日志全字段索引、热存 365 天；没有预算告警，账单突增靠财务月末通知。

目标与验收：标签覆盖率 ≥95%；关键告警 5 分钟内电话/短信触达值班；日均告警量降 ≥60%、有效告警率 ≥80%；月云成本降 ≥25% 且单位每千单成本同步下降；预算在达到 80% 与预测超支时提前预警。

### 10.2 案例实操

**第一步：统一标签并批量补齐**

按 6.3 的五个 Key（`env`、`app`、`team`、`cost-center`、`project`）为 ECS、RDS、OSS、SLS、EIP 打标（ECS 命令见 6.3）。用 6.3 的 `DescribeInstances | jq` 命令核对，预期每台 ECS 都输出五个标签；未绑定的 EIP 先补 `env=prod` 等标签再进入释放评审。标签补齐后分账账单中 `CC-1001` 的“未分配”金额占比从 100% 降到 3%。

**第二步：补齐主机监控并通过 API 验证**

云监控控制台一键为 3 台 ECS 安装插件，按 2.2 的命令检查两台生产实例 `Status=running`、`OsMonitorStatus=running`，并用 `DescribeMetricList` 确认 `memory_usedutilization` 有数据；把“插件状态巡检”写进月度检查，避免新扩容实例漏装。

**第三步：重构告警规则与联系组**

联系人/联系组按 3.3 创建并激活，按 3.2 分级。规则从 137 条收敛为 32 条（删除重复、无动作与阈值失效的规则），核心 7 条如下：

| 规则 | 指标 / 查询 | 周期 × 次数 | 阈值 | 级别 | 联系组 |
|---|---|---|---|---|---|
| `order-ecs-cpu-high` | `CPUUtilization`（Average） | 60s × 5 | Warn 75% / Critical 85% | Critical | `order-oncall` |
| `order-ecs-mem-high` | `memory_usedutilization` | 60s × 5 | Warn 80% / Critical 90% | Critical | `order-oncall` |
| `order-ecs-disk-high` | `diskusage_utilization` | 60s × 5 | Warn 80% / Critical 85% | Critical | `order-oncall` |
| `order-rds-conn-high` | RDS 连接数使用率 | 60s × 5 | ≥80% | Critical | `order-oncall` |
| `order-rds-disk-high` | RDS 磁盘使用率 | 60s × 5 | ≥80% | Critical | `order-oncall` |
| `order-site-api-down` | 站点监控 下单接口可用率 | 60s × 2 | <99% | Critical | `order-oncall` |
| `order-sls-error-burst` | SLS：`level: ERROR \| select count(*) as err_cnt` | 5 分钟 × 2 | >50 | Warn | `order-notify` |

其中 `order-oncall` 含电话/短信/钉钉（P1），`order-notify` 仅短信/钉钉（P2）。`order-ecs-cpu-high` 用 3.4 的 `PutResourceMetricRule` 命令创建；SLS 告警在 SLS 控制台按 4.4 创建并绑定 `order-notify` 的钉钉群与短信。ECS 实例状态异常事件在云监控事件中心订阅，进入 Stopped 直接走 P1 电话通知。验证：用 `DescribeAlertLogList --RuleName order-ecs-cpu-high --LastMin 1440` 看到测试触发的 `P2->P2` 与恢复的 `P2->OK`，值班手机与群都收到通知。

**第四步：SLS 降本与日志告警落地**

订单应用日志 30 GB/天，改为只索引 `level`、`orderId`、`traceId`、`path`、`status`、`latencyMs` 六个字段，采集端过滤 DEBUG 与健康检查日志（写入量降到约 22 GB/天），保留期 365 → 90 天（热存 30 天），并切到按写入数据量计费：

```bash
aliyunlog log update_logstore --project_name="order-prod-sls" --logstore_name="order-app" --ttl=90 --hot_ttl=30
aliyunlog log get_logstore --project_name="order-prod-sls" --logstore_name="order-app" --format-output=json
```

预期返回中 `ttl=90`、`hot_ttl=30`（索引字段在控制台“索引属性”修改后生效）。用 4.3 的查询验证错误统计正常，用 4.4 的 SQL 创建 `order-sls-error-burst` 告警。

**第五步：成本治理措施逐项落地**

1. 测试 ECS 按 7.8 的脚本与 crontab 工作日启停，并把脚本运行日志接入云监控告警（脚本失败/退出码非 0 告警）。
2. 生产 `order01` 观察 14 天 CPU P95 11%、内存 P95 34%，在维护窗口从 4C16G 降配到 2C8G；`order02` 保持规格并纳为包年包月基线；两台生产实例把备份策略统一。
3. 快照：生产云盘绑定自动快照策略保留 30 天、测试盘 7 天；清理 1.8 TB 历史手动快照中超过 90 天且无恢复演练记录的部分，保留近 30 天与每月 1 个归档恢复点。
4. OSS：按 7.5 的 `order-log-lifecycle.xml` 为 `order-log-archive` 配置生命周期，用 `ossutil api put-bucket-lifecycle` 执行并 `get-bucket-lifecycle` 核对；清理未完成分片，`exports/` 30 天转 IA、90 天转 Archive、365 天过期，`tmp/` 7 天过期。
5. 网络：释放未绑定 EIP；SLB 与公网带宽从固定带宽改为按使用流量并设 20 Mbps 峰值上限（基于 14 天 P95 与峰值数据）；ECS 访问 OSS 改用内网 Endpoint。
6. 预算：按 6.4 配置 `cost-center=CC-1001` 的月度预算 30,000 元，阈值 80% / 100% 实际与 100% 预测，通知财务邮箱与 `order-oncall`，并加周环比 20% 异常提醒。

**第六步：用账单和告警数据验证效果**

```bash
aliyun bssopenapi QueryAccountBill --BillingCycle 2026-11 --Granularity MONTHLY --IsGroupByProduct true --PageSize 100
aliyun cms DescribeAlertLogList --StartTime 1795795200000 --EndTime 1795881600000 --PageSize 100 --GroupBy product
```

预期 `QueryAccountBill` 返回的 2026-11 各产品应付合计约 32,500 元（最终账单以次月 3 日后为准）；`DescribeAlertLogList` 中 P2/P3 告警集中在少数可行动事件，P4 噪音明显减少。11 月 20 日预算 80% 阈值触发了提前预警，财务与团队在月末前完成了一次非计划 EIP 与未挂载云盘的清理。

### 10.3 案例结果

| 指标 | 改造前 | 改造后 | 验证方式 |
|---|---|---|---|
| 月云成本 | 48,600 元 | 32,500 元（-33.1%） | `QueryAccountBill` 按产品汇总，2026-11 账期 |
| 其中 ECS 计算 / 测试 ECS | 14,800 / 2,300 | 12,200 / 700 | 降配 1 台 + 测试机工作日 12 小时启停 |
| 其中 RDS / 快照 | 6,500 / 2,900 | 5,800 / 900 | 备份保留缩短 + 清理历史手动快照 |
| 其中 OSS / SLS | 8,200 / 9,600 | 5,600 / 4,300 | 生命周期 + 字段索引/保留期/计费模式调整 |
| 其中公网带宽、EIP 与 SLB | 4,300 | 3,000 | 释放闲置 EIP、按流量计费、内网 Endpoint |
| 标签覆盖率 | 0% | 97% | 分账账单未分配金额占比 3% |
| 告警规则数 / 日均告警 | 137 / 210 条 | 32 / 46 条（-78%） | `DescribeAlertLogList` 按日统计 |
| 有效告警率 / 关键告警触达时长 | <25% / 约 25 分钟 | 82% / 2.5 分钟 | 值班记录与告警演练 |
| 每千单云成本（月 120 万单） | 40.5 元 | 27.1 元 | 账单 ÷ 订单量 |

失败模式与复盘：

- **内存告警“无数据”静默失效**：首轮只给 1 台 ECS 装了主机监控插件，另一台内存规则永远无数据却不告警。补装后把 `DescribeMonitoringAgentStatuses` 状态巡检做成月度固定动作，新购实例纳入标签与插件自动检查清单。
- **低阈值 + 1 分钟周期引发误报**：首版 CPU 规则用 60 秒 Average、Warn 60%，发布重启每天触发 30 多条；改为 5 分钟 Average、连续 5 次、Warn 75% / Critical 85% 后误报归零，同时保留站点可用性这条真正反映用户感知的 P1。
- **生命周期删除规则误伤对账数据**：首版把 `exports/` 设为 30 天过期，财务季度对账时发现历史导出缺失；改为 30 天转 IA、90 天转 Archive、365 天过期，并在删除类规则上线前要求数据所有者确认最小保留期。
- **预算只设 100% 实际阈值**：账单延迟 24 小时导致发现太晚；补上 80% 实际与 100% 预测阈值，并在 11 月验证提前 10 天预警。遗留事项：订单业务尚未接入单位经济指标的自动化看板，下月把“每千单云成本”加入 FinOps 月报固定字段。
