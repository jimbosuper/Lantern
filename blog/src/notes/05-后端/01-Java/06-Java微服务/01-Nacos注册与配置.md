---
title: "Nacos注册与配置"
category: "05-后端"
---

# Nacos注册与配置

> 本篇介绍 Nacos 服务注册发现、心跳健康检查、命名空间与配置中心，以及 Spring Cloud Alibaba 接入方式。
>
> 学习后能独立完成微服务注册发现与配置管理，理解服务健康、临时/持久实例与配置刷新，并排查实例找不到、配置不生效等问题。

## 一、概述

Nacos 是服务发现与配置管理平台：微服务启动时注册实例，调用方通过服务名发现健康实例；配置中心集中管理多环境配置并支持动态刷新。

![Nacos 技术全景](./assets/01-Nacos注册与配置/01-技术全景.svg)

| 范围 | 内容 |
|---|---|
| 服务发现 | 服务注册、心跳、健康检查、临时/持久实例 |
| 负载均衡 | 调用方从实例列表选择节点 |
| 配置中心 | Data ID、Group、Namespace、配置监听与刷新 |
| 工程实践 | 命名空间隔离、配置加密、集群与鉴权 |

核心判断：**注册中心保存的是实例列表与健康状态；配置中心保存环境配置；两者不能混作业务数据存储。**

### 1.2 核心概念

| 概念 | 说明 |
|---|---|
| 服务 Service | 一组提供相同能力的实例集合 |
| 实例 Instance | 一个服务进程的 IP、端口、元数据与健康状态 |
| 临时实例 | 默认，靠心跳保活，实例下线自动剔除 |
| 持久实例 | 主动健康检查，实例不随心跳消失 |
| Namespace | 环境或租户隔离，如 dev/test/prod |
| Group | 同一命名空间下的配置或服务分组 |
| Data ID | 配置文件名，通常对应应用名与 profile |

## 二、环境配置

```xml
<dependency>
  <groupId>com.alibaba.cloud</groupId>
  <artifactId>spring-cloud-starter-alibaba-nacos-discovery</artifactId>
  <version>2023.0.3.2</version>
</dependency>
<dependency>
  <groupId>com.alibaba.cloud</groupId>
  <artifactId>spring-cloud-starter-alibaba-nacos-config</artifactId>
  <version>2023.0.3.2</version>
</dependency>
```

```yaml
spring:
  application:
    name: order-api
  cloud:
    nacos:
      discovery:
        server-addr: ${NACOS_ADDR:127.0.0.1:8848}
        namespace: ${NACOS_NAMESPACE:dev}
        group: DEFAULT_GROUP
      config:
        server-addr: ${NACOS_ADDR:127.0.0.1:8848}
        namespace: ${NACOS_NAMESPACE:dev}
        file-extension: yaml
  config:
    import: optional:nacos:order-api.yaml
```

## 三、快速开始

```java
@SpringBootApplication
@EnableDiscoveryClient
public class OrderApplication {
    public static void main(String[] args) {
        SpringApplication.run(OrderApplication.class, args);
    }
}
```

启动后访问 Nacos 控制台，`order-api` 服务下出现实例；服务停止后临时实例被摘除。

## 四、核心知识

### 4.1 服务注册与发现流程

![Nacos 服务发现流程](./assets/01-Nacos注册与配置/02-服务发现流程.svg)

1. 服务启动读取配置，向 Nacos 注册实例（IP、端口、元数据）；
2. 客户端定时发送心跳，Nacos 标记健康/不健康；
3. 调用方拉取服务实例列表并缓存；
4. 负载均衡从健康实例中选择节点发起请求；
5. 实例下线或心跳超时后从可用列表移除；
6. 调用方通过定时拉取或推送更新列表。

关键点：

- 注册的 IP 必须是调用方可访问的地址，容器环境中注意网卡选择；
- 临时实例心跳超时后会被摘除，但可能存在短暂不一致，接口仍要处理连接失败与重试；
- 服务名、Group、Namespace 三者共同决定隔离边界，环境不能混用；
- Nacos 集群至少 3 节点 + 外部数据库，生产不单机运行。

### 4.2 配置中心与动态刷新

![配置中心加载与刷新](./assets/01-Nacos注册与配置/03-配置刷新.svg)

```java
@RefreshScope                                      // 配置变更时重建该 Bean
@RestController
@RequestMapping("/api/config")
public class ConfigController {
    @Value("${order.max-page-size:100}")
    private int maxPageSize;

    @GetMapping("/max-page-size")
    public int getMaxPageSize() {
        return maxPageSize;
    }
}
```

配置 Data ID 约定：

```text
${spring.application.name}.${file-extension}
${spring.application.name}-${spring.profiles.active}.${file-extension}
```

配置加载优先级：带 profile 的配置覆盖不带 profile 的配置；远端配置与环境变量按 Spring 配置优先级规则合并。

注意：

- 动态刷新只对 `@RefreshScope` Bean 或绑定的 `@ConfigurationProperties` 生效；
- 数据库连接池等不适合频繁刷新的配置应重启生效；
- 配置变更需版本记录、回滚与灰度，不直接改生产共享配置；
- 密码、密钥使用 ${ENV} 或加密配置，不写明文到 Nacos。

### 4.3 命名空间与隔离

| 隔离维度 | 用途 | 建议 |
|---|---|---|
| Namespace | 环境隔离（dev/test/prod） | 每个环境独立 namespace |
| Group | 业务组或租户分组 | 不滥用，团队统一约定 |
| Service | 同一能力实例集合 | 使用稳定业务名 |
| 元数据 | 版本、区域、泳道 | 用于路由与灰度 |

## 五、生产实践

### 5.1 常见问题排查

| 现象 | 原因 | 首查 | 处理 |
|---|---|---|---|
| 调用方找不到实例 | 服务未注册、命名空间/Group 不一致 | Nacos 控制台 | 核对 namespace、group、服务名 |
| 实例 IP 不可访问 | 注册了容器内网/回环地址 | 实例列表 IP | 指定网卡或注册地址 |
| 配置不生效 | Data ID 拼写错误、namespace 不一致 | 启动日志 | 核对应用名、profile、namespace |
| 配置动态刷新无效 | 未加 `@RefreshScope` 或非配置 Bean | 代码 | 改用 `@ConfigurationProperties` 或加刷新作用域 |
| 服务频繁上下线 | 心跳超时、网络不稳 | Nacos 日志与网络 | 调整超时/排查网络 |
| Nacos 单点故障 | 单机部署与内置存储 | 集群状态 | 生产集群 + 外部 MySQL + 备份 |

### 5.2 检查清单

- [ ] 环境通过 namespace 隔离；
- [ ] 服务注册地址调用方可访问；
- [ ] 配置敏感信息加密或环境变量注入；
- [ ] 关键配置有变更审计与回滚；
- [ ] Nacos 集群多节点与数据持久化；
- [ ] 调用方对实例变更与失败有容错。

## 六、最佳实践案例：订单与库存服务注册发现

![订单库存服务发现案例](./assets/01-Nacos注册与配置/04-案例服务发现.svg)

```text
order-api:  命名空间 prod  实例 2 个  调用 inventory-api
inventory-api: 命名空间 prod  实例 2 个  健康检查心跳正常
配置：order-api-prod.yaml 中 inventory.timeout-ms=1500，动态刷新需 @RefreshScope
```

**结论**：Nacos 解决微服务实例发现与配置集中管理，但可靠性依赖正确的环境隔离、网络地址、健康检查与集群部署。调用方必须假设实例列表可能短暂过期并做好容错。
