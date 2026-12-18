---
title: "OpenFeign服务调用"
category: "05-后端"
---

# OpenFeign服务调用

> 本篇介绍 Spring Cloud OpenFeign 声明式 HTTP 客户端、服务发现集成、超时重试与降级配置，帮助写出可靠的服务间调用。
>
> 学习后能独立定义 Feign 客户端、配置连接与读取超时、处理错误与日志，并排查服务名解析失败与重复调用问题。

## 一、概述

OpenFeign 用接口 + 注解定义 HTTP 调用，由 Spring Cloud 生成代理并集成负载均衡与服务发现，减少手写 HTTP 客户端代码。

![OpenFeign 技术全景](./assets/02-OpenFeign服务调用/01-技术全景.svg)

| 范围 | 内容 |
|---|---|
| 声明式客户端 | `@FeignClient` 接口、方法映射、参数注解 |
| 服务发现与负载均衡 | 服务名解析为实例列表并选择节点 |
| 可靠性 | 超时、重试、熔断与降级 |
| 工程实践 | 错误解码、日志、幂等与调用链追踪 |

核心判断：**Feign 只是 HTTP 客户端封装；服务间调用的可靠性来自超时、重试、幂等与降级，而不是注解本身。**

### 1.2 核心概念

| 概念 | 说明 |
|---|---|
| `@FeignClient` | 声明客户端，指定服务名或 URL |
| `@GetMapping` 等 | 方法级 HTTP 映射 |
| `ErrorDecoder` | 把非 2xx 响应转为异常或业务错误 |
| `RequestInterceptor` | 统一添加请求头（租户、追踪 ID） |
| 超时配置 | `connectTimeout`、`readTimeout` |
| 负载均衡 | 通过服务实例列表选择节点 |

## 二、环境配置

```xml
<dependency>
  <groupId>org.springframework.cloud</groupId>
  <artifactId>spring-cloud-starter-openfeign</artifactId>
</dependency>
<dependency>
  <groupId>org.springframework.cloud</groupId>
  <artifactId>spring-cloud-starter-loadbalancer</artifactId>
</dependency>
```

```java
@SpringBootApplication
@EnableFeignClients
public class OrderApplication { ... }
```

```yaml
spring:
  cloud:
    openfeign:
      client:
        config:
          inventory-api:                    # 按服务名配置
            connect-timeout: 1000           # 连接超时 ms
            read-timeout: 2000              # 读取超时 ms
            logger-level: basic             # 仅开发调试
```

## 三、快速开始

```java
@FeignClient(name = "inventory-api", path = "/api/inventory")
public interface InventoryClient {
    @GetMapping("/{skuId}")
    InventoryResponse getStock(@PathVariable("skuId") String skuId);

    @PostMapping("/reserve")
    ReserveResponse reserve(@RequestBody ReserveRequest request);
}
```

```java
@Service
public class OrderService {
    private final InventoryClient inventoryClient;
    public OrderService(InventoryClient inventoryClient) { this.inventoryClient = inventoryClient; }

    public void checkStock(String skuId) {
        InventoryResponse stock = inventoryClient.getStock(skuId);
        if (stock.available() < 1) throw new IllegalStateException("库存不足");
    }
}
```

## 四、核心知识

### 4.1 Feign 调用链路

![Feign 调用链路](./assets/02-OpenFeign服务调用/02-调用链路.svg)

调用方法 → Feign 代理生成 HTTP 请求 → 编码请求体 → 拦截器添加 Header → 负载均衡选择实例 → 发起 HTTP → 解码响应或交由 `ErrorDecoder` → 返回结果或异常。

关键点：

- `name` 是服务名，通过注册中心解析；`url` 用于直连调试，不用于生产发现；
- 路径、方法、参数注解必须与服务端完全一致；
- 请求/响应 DTO 与服务端契约一致，版本变更要兼容；
- `@RequestHeader` 可透传认证、租户与 traceId。

### 4.2 超时、重试与幂等

![超时重试与降级](./assets/02-OpenFeign服务调用/03-超时重试.svg)

- 必须显式设置连接与读取超时，默认值可能过长导致线程堆积；
- 重试只针对幂等查询或带幂等键的写操作，使用有限次数与退避；
- Feign 默认不重试；引入 Spring Retry 后需单独评估；
- 写操作（扣库存、扣款）必须带幂等键，超时先查询结果；
- 调用链每层超时递减，上游超时要大于下游总耗时预算。

### 4.3 错误处理与降级

```java
@Component
public class FeignErrorDecoder implements ErrorDecoder {
    private final ErrorDecoder defaultDecoder = new ErrorDecoder.Default();

    @Override
    public Exception decode(String methodKey, Response response) {
        if (response.status() == 404) {
            return new ResourceNotFoundException(methodKey);
        }
        if (response.status() >= 500 || response.status() == 429) {
            return new RetryableRemoteException(methodKey, response.status());
        }
        return defaultDecoder.decode(methodKey, response);
    }
}
```

降级方式：

- 使用 `fallback`/`fallbackFactory` 返回默认值或抛出明确业务异常（需启用熔断支持或使用 Sentinel/CircuitBreaker）；
- 降级数据要标明可能不完整，不能返回假成功；
- 非核心依赖（推荐、通知）可降级，核心依赖（库存、支付）不能假成功。

### 4.4 日志与上下文透传

```java
@Configuration
public class FeignConfig {
    @Bean
    public RequestInterceptor traceInterceptor() {
        return template -> {
            String traceId = MDC.get("traceId");           // 透传链路追踪 ID
            if (traceId != null) template.header("X-Trace-Id", traceId);
        };
    }
}
```

- 生产日志级别设为 basic 或 none，避免打印敏感响应体；
- 透传认证 Token 时注意权限最小化，不把用户 Token 无脑转发给所有下游；
- 调用链追踪需要 header 传递并在服务端 MDC 中继续记录。

## 五、生产实践

### 5.1 常见问题排查

| 现象 | 原因 | 首查 | 处理 |
|---|---|---|---|
| `Load balancer does not have available server` | 服务未注册或服务名不一致 | Nacos 控制台 | 核对服务名与命名空间 |
| 连接拒绝 | 实例 IP/端口不可达 | 实例列表 | 修复注册地址与网络 |
| 读超时 | 下游慢、超时设置过小 | 下游耗时 | 优化或调整超时预算 |
| 返回 404/400 | 路径/参数/方法不匹配 | Feign 日志 | 对齐接口契约 |
| JSON 解析失败 | 字段类型或命名不一致 | 响应体日志 | 统一 DTO 与配置 |
| 重试导致重复扣库存 | 写操作未幂等 | 业务日志 | 幂等键 + 状态校验 |

### 5.2 检查清单

- [ ] 每个 Feign 客户端显式配置连接与读超时；
- [ ] 写操作有幂等键，重试有边界；
- [ ] 错误解码区分 4xx/5xx/429；
- [ ] 非核心依赖有降级，核心依赖不假成功；
- [ ] 透传 traceId 与必要租户信息，不泄露敏感头；
- [ ] 日志级别生产受控；
- [ ] 契约测试覆盖服务间接口。

## 六、最佳实践案例：订单查询库存接口

![订单调用库存接口案例](./assets/02-OpenFeign服务调用/04-案例库存调用.svg)

```java
public ReserveResponse reserveWithIdempotency(String orderId, String skuId, int quantity) {
    ReserveRequest request = new ReserveRequest(orderId, skuId, quantity);
    return inventoryClient.reserve(request);          // 服务端按 orderId 幂等
}
```

**结论**：OpenFeign 让远程调用像本地接口一样简洁，但远程调用始终存在网络失败与延迟。显式超时、有限重试、幂等、错误解码与合理降级，才能让微服务调用可靠可控。
