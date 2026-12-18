---
title: "Seata分布式事务"
category: "05-后端"
---

# Seata分布式事务

> 本篇介绍 Seata 的 AT、TCC、Saga 模式与 TC/TM/RM 角色，帮助微服务在跨库调用中处理一致性、回滚与隔离问题。
>
> 学习后能独立选择分布式事务方案，配置 AT 模式与全局事务，理解全局锁与回滚日志，并避免过度依赖强事务。

## 一、概述

Seata 是分布式事务解决方案，通过事务协调者 TC、事务管理器 TM 与资源管理器 RM 协调多个本地事务，支持 AT、TCC、Saga、XA 模式。

![Seata 分布式事务全景](./assets/05-Seata分布式事务/01-技术全景.svg)

| 角色/模式 | 作用 |
|---|---|
| TC | 事务协调者，维护全局事务状态与回滚 |
| TM | 发起全局事务，开启、提交或回滚 |
| RM | 管理分支事务与资源（数据库），生成回滚日志 |
| AT | 无侵入自动补偿，基于 undo log 与全局锁 |
| TCC | Try/Confirm/Cancel 手工实现，性能与隔离更可控 |
| Saga | 长流程事件与补偿 |

核心判断：**优先通过业务合并数据库或最终一致避免分布式事务；确需强一致时选 AT/TCC，并准备补偿与对账。**

### 1.2 核心概念

| 概念 | 说明 |
|---|---|
| 全局事务 XID | 贯穿多个服务调用的事务 ID |
| 分支事务 | 每个服务本地事务注册到 TC |
| 全局锁 | AT 模式保证跨服务写隔离 |
| undo_log | AT 模式记录修改前后镜像用于回滚 |
| 空回滚 | Try 未执行收到 Cancel |
| 悬挂 | Cancel 先于 Try 到达 |

## 二、环境配置

```xml
<dependency>
  <groupId>com.alibaba.cloud</groupId>
  <artifactId>spring-cloud-starter-alibaba-seata</artifactId>
</dependency>
```

```yaml
seata:
  enabled: true
  application-id: ${spring.application.name}
  tx-service-group: order-tx-group
  service:
    vgroup-mapping:
      order-tx-group: default
  registry:
    type: nacos
    nacos:
      server-addr: ${NACOS_ADDR:127.0.0.1:8848}
```

数据库需建立 `undo_log` 表；`file.conf`/`registry.conf` 或新版本配置按部署环境注入。

## 三、快速开始

```java
@Service
public class OrderTxService {
    @GlobalTransactional(timeoutMills = 30000, name = "create-order") // 全局事务入口
    public void createOrder(String orderId, String skuId, int quantity) {
        orderService.create(orderId);                    // 本地事务 分支 1
        inventoryClient.reserve(orderId, skuId, quantity); // 远程服务 分支 2
        paymentClient.prepay(orderId);                    // 远程服务 分支 3
    }
}
```

## 四、核心知识

### 4.1 AT 模式执行流程

![Seata AT 模式流程](./assets/05-Seata分布式事务/02-AT流程.svg)

1. TM 向 TC 开启全局事务，获得 XID；
2. XID 通过 RPC Header 透传到下游服务；
3. 每个 RM 执行本地事务前解析 SQL，记录前置镜像与后置镜像到 `undo_log`；
4. 本地事务提交前向 TC 注册分支并申请全局锁；
5. 所有分支成功，TM 请求 TC 全局提交，异步删除 undo log；
6. 任一步失败，TM 请求全局回滚，TC 通知各分支根据 undo log 反向补偿。

### 4.2 AT 隔离与限制

- 写隔离依赖全局锁，默认读未提交，需业务确认是否需要 `SELECT ... FOR UPDATE` 等读隔离；
- undo log 基于主键回滚，表必须有主键；
- 数据库支持 MySQL、Oracle、PostgreSQL 等，但需确认版本与 SQL 解析支持；
- 大批量更新会导致 undo log 膨胀与性能下降；
- 默认 AT 模式对业务无侵入，但复杂 SQL（多表关联更新、函数计算）可能无法正确补偿。

### 4.3 TCC 与 Saga

```java
@LocalTCC
public interface InventoryTcc {
    @TwoPhaseBusinessAction(name = "reserve", commitMethod = "confirm", rollbackMethod = "cancel")
    boolean reserve(@BusinessActionContextParameter(paramName = "orderId") String orderId,
                    @BusinessActionContextParameter(paramName = "skuId") String skuId,
                    int quantity);

    boolean confirm(BusinessActionContext context);
    boolean cancel(BusinessActionContext context);
}
```

TCC 要求：

- Try 预占资源、Confirm 确认、Cancel 释放，三者都幂等；
- Cancel 处理空回滚与悬挂；
- 业务上能区分冻结与可用库存。

### 4.4 方案选择

| 方案 | 一致性 | 性能 | 改造成本 | 适用 |
|---|---|---|---|---|
| 本地事务 + 合并服务 | 强 | 高 | 中 | 优先考虑 |
| AT | 最终+全局锁 | 中 | 低 | 常规跨库事务 |
| TCC | 最终较弱 | 高 | 高 | 资金/库存核心 |
| Saga | 最终 | 高 | 中 | 长流程业务 |
| 本地消息表 | 最终 | 高 | 中 | 异步通知 |

## 五、生产实践

### 5.1 常见问题排查

| 现象 | 原因 | 首查 | 处理 |
|---|---|---|---|
| 全局事务回滚失败 | undo log 缺失、数据被外部改动 | TC 日志 | 补主键与对账，人工修复 |
| 分支一直未提交 | TC 或网络异常、事务超时 | TC 控制台 | 检查 TC 健康与超时 |
| 数据被锁等待 | 全局锁冲突 | 锁表与事务日志 | 缩短事务、减少并发写同一行 |
| 回滚后数据不一致 | 非 AT 支持 SQL 或外部副作用 | 业务数据 | 改 TCC/人工补偿 |
| 性能下降 | 全局锁与 undo log 开销 | 压测数据 | 尽量缩小全局事务范围 |

### 5.2 检查清单

- [ ] 优先评估是否能用本地事务或最终一致；
- [ ] 全局事务范围尽量小，不含远程非事务调用；
- [ ] 数据库表有主键、undo_log 表存在并监控；
- [ ] TCC 接口幂等、空回滚与悬挂处理完整；
- [ ] 有对账与人工补偿入口；
- [ ] 事务超时与 TC 高可用配置明确。

## 六、最佳实践案例：下单扣库存事务

![下单扣库存事务案例](./assets/05-Seata分布式事务/03-案例下单事务.svg)

```text
订单创建（本地事务） → 库存预占（AT/TCC 分支） → 支付预下单（分支）
任一步失败：全局回滚，订单作废、库存释放
每日对账：订单状态 vs 库存冻结/扣减记录，差异告警
```

**结论**：Seata 能解决跨服务事务一致性问题，但代价是复杂度与性能；先优化服务边界，再按业务约束选择 AT/TCC/Saga，并做好补偿与对账。
