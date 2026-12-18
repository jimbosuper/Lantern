---
title: "Sentinel限流熔断"
category: "05-后端"
---

# Sentinel限流熔断

> 本篇介绍 Sentinel 的流量控制、熔断降级、热点参数限流与规则持久化，帮助微服务在流量突增和依赖故障时保持核心链路可用。
>
> 学习后能独立为接口配置限流和熔断规则，设计降级返回，排查规则不生效与误限流问题。

## 一、概述

Sentinel 是面向分布式服务的流量治理组件，通过资源统计实时 QPS、并发与 RT，按规则执行限流、熔断、热点保护和系统保护。

![Sentinel 技术全景](./assets/04-Sentinel限流熔断/01-技术全景.svg)

| 范围 | 内容 |
|---|---|
| 资源 | 需要保护的方法/接口，通过注解或埋点定义 |
| 规则 | 流控、熔断、热点、系统、授权 |
| 控制台 | 查看实时指标、配置规则（生产需持久化） |
| 降级 | 限流/熔断时快速失败或返回兜底 |

核心判断：**限流保护自己，熔断保护调用方；规则必须持久化并可版本管理，不能只存在控制台内存。**

### 1.2 核心概念

| 概念 | 说明 |
|---|---|
| 资源 Resource | 被保护的接口或方法名 |
| QPS 限流 | 每秒请求数阈值，超出快速失败/排队 |
| 并发线程数 | 控制同时执行的线程数量 |
| 熔断降级 | 慢调用比例、异常比例/数量触发 |
| 热点参数 | 按参数值（如商品 ID）单独限流 |
| 系统规则 | 负载、CPU、入口 QPS 等整体保护 |

## 二、环境配置

```xml
<dependency>
  <groupId>com.alibaba.cloud</groupId>
  <artifactId>spring-cloud-starter-alibaba-sentinel</artifactId>
  <version>2023.0.3.2</version>
</dependency>
```

```yaml
spring:
  cloud:
    sentinel:
      transport:
        dashboard: ${SENTINEL_DASHBOARD:127.0.0.1:8858}
      eager: true                              # 启动即连接控制台
```

## 三、快速开始

```java
@RestController
public class OrderController {
    @GetMapping("/orders/{id}")
    @SentinelResource(value = "orderDetail",
            blockHandler = "detailBlocked",       // 限流/熔断处理
            fallback = "detailFallback")          // 业务异常降级
    public OrderResponse detail(@PathVariable String id) {
        return orderService.get(id);
    }

    public OrderResponse detailBlocked(String id, BlockException ex) {
        return OrderResponse.degraded("请求过多，请稍后重试");   // 兜底响应
    }

    public OrderResponse detailFallback(String id, Throwable ex) {
        return OrderResponse.degraded("订单服务暂时不可用");
    }
}
```

## 四、核心知识

### 4.1 规则类型

| 规则 | 作用 | 常用配置 |
|---|---|---|
| 流控规则 | 限制 QPS 或并发线程 | 资源、阈值、流控模式、效果 |
| 熔断规则 | 依赖异常/慢调用时断开 | 慢调用比例、异常比例、异常数、熔断时长 |
| 热点规则 | 按参数值限流 | 参数索引、阈值、例外参数 |
| 系统规则 | 整机保护 | 入口 QPS、线程数、CPU 使用率 |
| 授权规则 | 黑/白名单 | 应用来源 |

### 4.2 限流与熔断执行流程

![Sentinel 限流熔断流程](./assets/04-Sentinel限流熔断/02-规则执行.svg)

请求进入资源 → SlotChain 统计与规则检查 → 通过进入业务 → 不通过抛 `BlockException` → `blockHandler` 降级；调用下游异常/慢调用累计 → 达到熔断阈值打开断路器 → 后续请求直接降级 → 熔断时长结束进入半开试探。

流控效果：

- 快速失败：直接拒绝，适合保护核心资源；
- Warm Up：从阈值逐渐升高，适合冷启动；
- 排队等待：匀速排队，适合削峰但会增加延迟。

### 4.3 熔断与降级设计

```yaml
# 规则示意（实际通过控制台或配置文件/数据源加载）
- resource: orderDetail
  grade: 1                 # 1=QPS 2=并发线程数
  count: 100
  strategy: 0              # 直接
  controlBehavior: 0       # 快速失败
  clusterMode: false
```

- 对弱依赖（推荐、评价）熔断后返回空数据或缓存；
- 核心依赖（库存、支付）熔断后明确失败，不伪造成功；
- 降级返回必须带可识别标识，便于前端提示；
- 熔断阈值基于历史压测与线上指标调整，不随意拍脑袋。

### 4.4 规则持久化

控制台默认可把规则保存在内存，重启丢失，生产不能依赖手工配置：

- 使用 Nacos/Apollo 等配置中心作为规则数据源；
- 规则变更纳入代码评审与发布流程；
- 按环境区分配置（dev 阈值低，prod 按容量设置）；
- 监控限流/熔断次数与资源 RT，告警异常增长。

## 五、生产实践

### 5.1 常见问题排查

| 现象 | 原因 | 首查 | 处理 |
|---|---|---|---|
| 规则配置不生效 | 资源名不一致、控制台未连接、未触发统计 | Sentinel 控制台与日志 | 核对资源名与依赖 |
| 重启后规则丢失 | 未持久化 | 控制台数据源 | 使用 Nacos 持久化规则 |
| 所有请求被限流 | 阈值过低、规则误配 | 规则列表 | 调整阈值与 QPS 统计窗口 |
| 降级方法未命中 | 方法签名不匹配 | 异常日志 | 核对参数与返回类型 |
| 熔断不恢复 | 半开请求仍失败 | 下游健康状态 | 修复下游并观察熔断状态 |
| 与 Gateway/Feign 重复治理 | 多层限流叠加 | 配置链路 | 明确每层职责，避免过度拒绝 |

### 5.2 检查清单

- [ ] 核心资源、弱依赖都有保护策略；
- [ ] 限流阈值有压测与容量依据；
- [ ] 熔断有降级处理且语义明确；
- [ ] 规则持久化到配置中心；
- [ ] 监控限流、熔断、RT 与异常率；
- [ ] 不把业务校验错误计入熔断统计。

## 六、最佳实践案例：商品详情接口限流熔断

![商品详情限流熔断案例](./assets/04-Sentinel限流熔断/03-案例限流.svg)

```text
资源：productDetail
流控：QPS 500 快速失败
熔断：慢调用比例 > 0.5（RT > 800ms）熔断 10s
热点：按 productId 限流 50 QPS
降级：返回缓存快照并提示稍后重试
```

**结论**：Sentinel 的价值在于保护系统不被突发流量或故障依赖拖垮。规则要按容量设计、持久化管理，并配合降级与监控，才能真正稳定线上服务。
