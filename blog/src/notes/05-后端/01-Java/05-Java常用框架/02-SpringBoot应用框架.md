---
title: "SpringBoot应用框架"
category: "05-后端"
---

# SpringBoot应用框架

> 本篇介绍 Spring Boot 的起步依赖、自动配置、配置体系、Actuator 监控与打包运行方式，覆盖从创建应用到上线运行的核心流程。
>
> 学习后能独立搭建 Spring Boot 3 项目，理解启动与自动配置机制，管理多环境配置，并排查启动失败、端口冲突与健康检查问题。

## 一、概述

Spring Boot 在 Spring 之上提供约定优于配置：起步依赖统一版本、自动配置按条件装配 Bean、内嵌 Web 服务器直接运行、Actuator 提供运行状态与指标。

![Spring Boot 技术全景](./assets/02-SpringBoot应用框架/01-技术全景.svg)

| 范围 | 内容 |
|---|---|
| 项目起步 | `spring-boot-starter-parent`、starter 依赖、主启动类 |
| 自动配置 | `@SpringBootApplication`、条件装配、配置属性绑定 |
| 配置体系 | `application.yml`、Profile、环境变量、配置优先级 |
| 运行与监控 | 内嵌 Tomcat、Actuator、日志、打包 jar/容器 |
| 常见扩展 | Web、Validation、JPA/MyBatis、Redis、Security |

核心判断：**Spring Boot 减少样板配置，但不隐藏机制；排查问题时必须理解自动配置条件和 Bean 装配顺序。**

### 1.2 核心概念

| 概念 | 说明 |
|---|---|
| Starter | 一组依赖的集合，如 `spring-boot-starter-web` |
| 自动配置 | 根据类路径、属性和 Bean 条件自动注册配置 |
| `@SpringBootApplication` | 组合配置类、自动配置、组件扫描 |
| `@ConfigurationProperties` | 类型安全绑定配置属性 |
| Profile | 按环境激活不同配置 |
| Actuator | 健康检查、指标、环境信息端点 |

## 二、环境配置

JDK 21 + Maven 3.9+，最小 `pom.xml`：

```xml
<parent>
  <groupId>org.springframework.boot</groupId>
  <artifactId>spring-boot-starter-parent</artifactId>
  <version>3.5.0</version>
</parent>
<properties>
  <java.version>21</java.version>
</properties>
<dependencies>
  <dependency>
    <groupId>org.springframework.boot</groupId>
    <artifactId>spring-boot-starter-web</artifactId>
  </dependency>
  <dependency>
    <groupId>org.springframework.boot</groupId>
    <artifactId>spring-boot-starter-actuator</artifactId>
  </dependency>
  <dependency>
    <groupId>org.springframework.boot</groupId>
    <artifactId>spring-boot-starter-validation</artifactId>
  </dependency>
</dependencies>
```

## 三、快速开始

```java
@SpringBootApplication
public class OrderApplication {
    public static void main(String[] args) {
        SpringApplication.run(OrderApplication.class, args);
    }
}
```

```java
@RestController
@RequestMapping("/api/orders")
public class OrderController {
    @GetMapping("/{id}")
    public Map<String, Object> get(@PathVariable String id) {
        return Map.of("orderId", id, "status", "PAID");   // 示例响应
    }
}
```

```bash
mvn spring-boot:run
curl http://127.0.0.1:8080/api/orders/ORD-1
# {"orderId":"ORD-1","status":"PAID"}
```

## 四、核心知识

### 4.1 启动流程与自动配置

![Spring Boot 启动流程](./assets/02-SpringBoot应用框架/02-启动流程.svg)

1. 创建 `SpringApplication`，准备环境（读取配置、Profile、系统属性）；
2. 创建 `ApplicationContext`，注册 Bean 定义；
3. 扫描组件与自动配置类，按条件装配 Bean；
4. 启动内嵌服务器（如 Tomcat），注册 DispatcherServlet；
5. 发布启动事件，执行 `ApplicationRunner`/`CommandLineRunner`。

自动配置核心条件注解：

- `@ConditionalOnClass`：类路径存在某类才生效；
- `@ConditionalOnMissingBean`：缺少用户自定义 Bean 才使用默认配置；
- `@ConditionalOnProperty`：配置属性满足条件才生效。

### 4.2 配置体系与 Profile

![配置加载与 Profile](./assets/02-SpringBoot应用框架/03-配置与Profile.svg)

```yaml
# application.yml
spring:
  application:
    name: order-api
server:
  port: 8080

management:
  endpoints:
    web:
      exposure:
        include: health,info,metrics,prometheus
  endpoint:
    health:
      show-details: when-authorized
```

```yaml
# application-prod.yml
spring:
  datasource:
    url: ${DB_URL}                    # 生产通过环境变量注入，不写明文
    username: ${DB_USER}
    password: ${DB_PASSWORD}
logging:
  level:
    root: INFO
```

```bash
java -jar order-api.jar --spring.profiles.active=prod
```

配置优先级（高到低简化版）：命令行参数 → 环境变量 → `application-{profile}.yml` → `application.yml` → 默认值。

使用 `@ConfigurationProperties` 绑定：

```java
@Component
@ConfigurationProperties(prefix = "order")
public class OrderProperties {
    private int maxPageSize = 100;
    // getter/setter
}
```

### 4.3 Web 与统一响应/异常

- Controller 只做参数接收与调用 Service，不写业务规则；
- 使用 `@Validated` / `@Valid` 做入参校验；
- `@RestControllerAdvice` 统一异常处理，返回稳定错误结构；
- 配置 Jackson：日期格式、未知字段忽略策略、Long 转字符串防前端精度丢失；
- 限制请求体大小与分页大小，开启超时与线程池配置。

### 4.4 内嵌服务器与打包

```xml
<build>
  <plugins>
    <plugin>
      <groupId>org.springframework.boot</groupId>
      <artifactId>spring-boot-maven-plugin</artifactId>
    </plugin>
  </plugins>
</build>
```

```bash
mvn clean package
java -jar target/order-api-1.0.0.jar
```

- 可执行 jar 包含应用与依赖，通过 `java -jar` 运行；
- 前后端分离或容器化部署时，通常再构建 Docker 镜像；
- 生产避免使用 `spring-boot:run`，使用 jar/镜像与进程管理；
- 配置优雅停机 `server.shutdown=graceful` 与连接排空时间。

## 五、生产实践

### 5.1 日志与监控

- 日志输出到 stdout，由容器/采集器收集；配置滚动文件策略仅用于本地；
- 敏感字段脱敏，不打印请求体中的密码与 Token；
- Actuator 只暴露必要端点，生产限制访问权限；
- 健康检查区分 liveness/readiness，数据库与下游应有独立状态；
- 指标接入 Prometheus，记录请求耗时、错误率、线程池与连接池状态。

### 5.2 常见问题排查

| 现象 | 原因 | 首查 | 处理 |
|---|---|---|---|
| 端口被占用 | 已有进程或容器 | `lsof -i :8080` | 更换端口或停止旧进程 |
| 启动报 datasource 配置缺失 | 引入依赖但未配置连接 | 启动日志 | 补配置或排除自动配置 |
| Bean 冲突 | 多个同类型实现或重复扫描 | 日志与 Bean 定义 | `@Primary`、`@Qualifier` 或排除 |
| 接口 404 | 扫描包路径不对或路径重复 | Actuator mappings | 调整包结构或路由 |
| 循环依赖 | 构造器互相依赖 | 启动异常 | 重构边界，避免 `@Lazy` 掩盖 |
| Profile 配置不生效 | 激活方式或名称拼写错误 | `/actuator/env` | 核对 profile 文件名与参数 |
| 健康检查始终 UP | 依赖未纳入 health indicator | `/actuator/health` | 自定义健康检查 |

### 5.3 检查清单

- [ ] 使用 `spring-boot-starter-parent` 统一依赖版本；
- [ ] 配置敏感信息通过环境变量/配置中心注入；
- [ ] Profile 环境隔离，生产不启用调试端点；
- [ ] 统一异常响应与参数校验；
- [ ] 开启优雅停机与合理线程/连接池配置；
- [ ] Actuator、日志与指标接入监控；
- [ ] 可执行 jar 或镜像可复现构建。

## 六、最佳实践案例：order-api 最小可运行服务

![案例服务启动与验证](./assets/02-SpringBoot应用框架/04-案例启动验证.svg)

项目结构：

```text
order-api/
├── pom.xml
└── src/main/
    ├── java/com/example/order/
    │   ├── OrderApplication.java
    │   ├── OrderController.java
    │   └── OrderProperties.java
    └── resources/
        ├── application.yml
        └── application-prod.yml
```

验证：

```bash
mvn clean package
java -jar target/order-api-1.0.0.jar --spring.profiles.active=prod
curl http://127.0.0.1:8080/actuator/health
curl http://127.0.0.1:8080/api/orders/ORD-1
```

**结论**：Spring Boot 开发效率来自 starter 与自动配置，但生产可维护性来自清晰分层、显式配置、统一异常、健康检查与监控。理解启动流程和条件装配，才能快速定位启动与运行问题。
