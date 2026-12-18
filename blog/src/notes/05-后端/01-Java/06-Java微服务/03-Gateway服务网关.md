---
title: "Gateway服务网关"
category: "05-后端"
---

# Gateway服务网关

> 本篇介绍 Spring Cloud Gateway 的路由、断言、过滤器、限流与鉴权入口设计，帮助构建统一入口与流量治理层。
>
> 学习后能独立配置路由与过滤器，处理跨域、认证透传、限流和灰度，并排查路由不匹配、404 与代理超时问题。

## 一、概述

Spring Cloud Gateway 基于 Spring WebFlux 的响应式网关，统一处理入口路由、鉴权、限流、跨域、日志与协议转换。

![Gateway 技术全景](./assets/03-Gateway服务网关/01-技术全景.svg)

| 范围 | 内容 |
|---|---|
| 路由 | Route、Predicate 断言、Filter 过滤器链 |
| 流量治理 | 限流、熔断、重试、超时 |
| 安全 | 统一鉴权、请求头清洗、CORS |
| 工程实践 | 高可用部署、路由配置中心、日志追踪 |

核心判断：**网关是入口而不是业务层；只做跨服务通用横切，不把业务逻辑塞进网关。**

### 1.2 核心概念

| 概念 | 说明 |
|---|---|
| Route | 路由规则：ID、目标 URI、断言与过滤器 |
| Predicate | 匹配条件：Path、Method、Header、Host、Query |
| Filter | 请求前/响应后处理，如鉴权、改写路径、限流 |
| StripPrefix | 去掉路径前缀后转发 |
| GlobalFilter | 全局过滤器，适合追踪与鉴权 |

## 二、环境配置

```xml
<dependency>
  <groupId>org.springframework.cloud</groupId>
  <artifactId>spring-cloud-starter-gateway</artifactId>
</dependency>
<dependency>
  <groupId>org.springframework.cloud</groupId>
  <artifactId>spring-cloud-starter-loadbalancer</artifactId>
</dependency>
<dependency>
  <groupId>org.springframework.cloud</groupId>
  <artifactId>spring-cloud-starter-alibaba-nacos-discovery</artifactId>
</dependency>
```

```yaml
spring:
  cloud:
    gateway:
      routes:
        - id: order-route
          uri: lb://order-api
          predicates:
            - Path=/api/orders/**
            - Method=GET,POST,PUT,DELETE
          filters:
            - StripPrefix=1
            - AddRequestHeader=X-Gateway, order-gateway
```

## 三、快速开始

```java
@SpringBootApplication
@EnableDiscoveryClient
public class GatewayApplication {
    public static void main(String[] args) {
        SpringApplication.run(GatewayApplication.class, args);
    }
}
```

访问 `http://gateway:8080/api/orders/ORD-1` → 路由到 `order-api` 的 `/orders/ORD-1`。

## 四、核心知识

### 4.1 请求处理链路

![Gateway 路由与过滤器链](./assets/03-Gateway服务网关/02-路由与过滤器.svg)

请求 → 路由断言匹配 → 全局过滤器 → 路由过滤器（StripPrefix、AddHeader、限流）→ 负载均衡选择实例 → 转发下游 → 响应过滤器返回。

### 4.2 断言与路由

- 路径匹配：`Path=/api/orders/**`；
- 方法匹配：`Method=GET,POST`；
- Header 匹配：`Header=X-Tenant, tenant-a`；
- Host/Query/After/Before 用于灰度与时间窗口；
- 路由按配置中心动态管理，避免硬编码；
- 断言顺序按优先级，避免宽泛规则吞掉特定规则。

### 4.3 过滤器与鉴权

```java
@Component
public class AuthGlobalFilter implements GlobalFilter, Ordered {
    @Override
    public Mono<Void> filter(ServerWebExchange exchange, GatewayFilterChain chain) {
        String path = exchange.getRequest().getURI().getPath();
        if (path.startsWith("/api/public/")) {
            return chain.filter(exchange);                     // 公共路径放行
        }
        String token = exchange.getRequest().getHeaders().getFirst("Authorization");
        if (token == null || !token.startsWith("Bearer ")) {
            exchange.getResponse().setStatusCode(HttpStatus.UNAUTHORIZED);
            return exchange.getResponse().setComplete();        // 直接返回 401
        }
        return chain.filter(exchange);                         // 继续后续过滤器
    }

    @Override
    public int getOrder() {
        return -100;                                           // 鉴权优先执行
    }
}
```

- 认证结果继续透传给下游（内部信任签名头或 JWT 校验），避免下游重复登录；
- 清理客户端伪造的内部 Header（如 `X-User-Id`），防止越权；
- CORS 统一在网关处理，避免下游重复配置冲突；
- 网关超时与下游超时预算一致，避免代理等待过久。

### 4.4 限流与灰度

- 基于 Redis 的 RequestRateLimiter 做入口限流，返回 429 与 `Retry-After`；
- 结合 Nacos 元数据做灰度路由：按 Header/用户标签路由到新版本实例；
- 非法处理：网关异常统一返回 JSON 错误结构，记录 requestId；
- 网关日志记录路由 ID、目标服务、状态码与耗时，不记录密码与 Token。

## 五、生产实践

### 5.1 常见问题排查

| 现象 | 原因 | 首查 | 处理 |
|---|---|---|---|
| 404 Route not found | 断言路径不匹配、服务名错误、StripPrefix 配置错 | 网关路由日志 | 核对 Path、uri 与前缀 |
| 503 无实例 | 服务未注册或命名空间不一致 | 注册中心 | 修复服务发现 |
| 502/504 | 下游端口不可达或超时 | 网关与下游日志 | 检查网络与超时 |
| 401 全部请求 | 鉴权过滤器未放行登录路径 | 过滤器逻辑 | 白名单与错误码 |
| 跨域失败 | CORS 配置冲突 | 浏览器与网关配置 | 仅在网关统一配置 |
| 网关 CPU 高 | 大响应体缓冲、日志过多 | 指标与线程 | 限制请求体、减少日志 |

### 5.2 检查清单

- [ ] 路由配置可动态管理并版本化；
- [ ] 鉴权在白名单、Token 校验、内部头清洗上闭环；
- [ ] 超时、限流、熔断与降级配置明确；
- [ ] CORS 统一在入口处理；
- [ ] 网关无业务逻辑；
- [ ] 网关多实例高可用，入口日志与监控接入。

## 六、最佳实践案例：订单网关路由与限流

![订单网关路由与限流案例](./assets/03-Gateway服务网关/03-案例网关路由.svg)

```yaml
spring:
  cloud:
    gateway:
      routes:
        - id: order-route
          uri: lb://order-api
          predicates:
            - Path=/api/orders/**
          filters:
            - StripPrefix=1
            - name: RequestRateLimiter
              args:
                redis-rate-limiter.replenishRate: 100
                redis-rate-limiter.burstCapacity: 200
```

**结论**：网关承载统一入口治理，核心是路由精确、鉴权可靠、超时和限流合理。不要把业务逻辑写进 Gateway，也不要在每层重复实现 CORS 与认证。
