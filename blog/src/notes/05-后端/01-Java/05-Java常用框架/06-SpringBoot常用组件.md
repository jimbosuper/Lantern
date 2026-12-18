---
title: "SpringBoot常用组件"
category: "05-后端"
---

# SpringBoot常用组件

> 本篇介绍 Spring Boot 中常用的 Web 配置、缓存、定时任务、异步任务、文件上传、日志与 Actuator 用法，覆盖常见业务基础设施的接入与踩坑。
>
> 学习后能独立在 Spring Boot 3 项目中配置 Jackson、Validation、缓存、异步、定时任务与文件上传，并排查序列化、线程和配置问题。

## 一、概述

Spring Boot 通过 starter 提供常用组件，但“引入依赖”不等于“可以直接上生产”；每个组件都需要明确配置、线程/超时边界和监控。

![Spring Boot 常用组件全景](./assets/06-SpringBoot常用组件/01-技术全景.svg)

| 组件 | 典型用途 | 关键配置 |
|---|---|---|
| Web + Jackson | REST API 与 JSON | 字段命名、时间格式、Long 转字符串 |
| Validation | 参数校验 | 注解、分组、统一错误响应 |
| Cache | 热点数据缓存 | 缓存管理器、TTL、key、一致性 |
| Async | 异步任务 | 自定义线程池、异常处理 |
| Scheduling | 定时任务 | 线程池、持久化防重、超时 |
| Multipart | 文件上传 | 大小限制、类型校验、安全存储 |
| Actuator | 运行监控 | 端点暴露、健康检查、指标 |

核心判断：**组件默认值面向开发；上线前必须把线程池、超时、缓存过期、上传限制与安全端点显式配置。**

### 1.2 核心概念

| 概念 | 说明 |
|---|---|
| 自动配置 | starter 引入后按条件注册默认 Bean |
| `@ConfigurationProperties` | 类型安全读取配置 |
| 自定义 Bean | 用自己配置的线程池/缓存管理器覆盖默认 |
| 优雅停机 | 停止接收新请求并等待处理中请求完成 |

## 二、环境配置

常用依赖：

```xml
<dependency>
  <groupId>org.springframework.boot</groupId>
  <artifactId>spring-boot-starter-web</artifactId>
</dependency>
<dependency>
  <groupId>org.springframework.boot</groupId>
  <artifactId>spring-boot-starter-validation</artifactId>
</dependency>
<dependency>
  <groupId>org.springframework.boot</groupId>
  <artifactId>spring-boot-starter-cache</artifactId>
</dependency>
<dependency>
  <groupId>org.springframework.boot</groupId>
  <artifactId>spring-boot-starter-actuator</artifactId>
</dependency>
```

## 三、快速开始

```java
@Configuration
@EnableCaching
@EnableAsync
@EnableScheduling
public class AppConfig {
    @Bean
    public Clock clock() {
        return Clock.systemUTC();                    // 便于测试时间相关逻辑
    }
}
```

```java
@Service
public class ReportService {
    @Cacheable(cacheNames = "report", key = "#id")  // 命中则直接返回缓存
    public Report load(String id) {
        return repository.find(id);
    }

    @Async("reportExecutor")                        // 指定业务线程池
    public void exportAsync(String id) {
        // 导出逻辑
    }

    @Scheduled(cron = "0 0 2 * * *")                // 每日 02:00 执行
    public void dailySummary() {
        // 定时汇总
    }
}
```

## 四、核心知识

### 4.1 Web 与 Jackson 配置

![配置与组件装配](./assets/06-SpringBoot常用组件/02-配置与装配.svg)

```java
@Configuration
public class JacksonConfig {
    @Bean
    public Jackson2ObjectMapperBuilderCustomizer jacksonCustomizer() {
        return builder -> builder
                .serializers(new com.fasterxml.jackson.databind.ser.std.ToStringSerializer())
                .failOnUnknownProperties(false);          // 忽略未知字段，按团队规范决定
    }
}
```

```yaml
spring:
  jackson:
    time-zone: UTC
    date-format: yyyy-MM-dd'T'HH:mm:ssXXX
    default-property-inclusion: non_null              # 空值不输出，按接口约定选择
```

- Long 类型 ID 超过 JS 安全整数时序列化为字符串；
- 时间统一 UTC 或明确时区，接口返回 ISO-8601；
- DTO 与实体分离，避免循环关联与敏感字段暴露；
- 不全局忽略所有错误，按接口契约决定严格程度。

### 4.2 缓存

```java
@Configuration
@EnableCaching
public class CacheConfig {
    @Bean
    public CacheManager cacheManager() {
        return new ConcurrentMapCacheManager("report"); // 演示；生产用 Redis/Caffeine 并设置 TTL
    }
}
```

缓存注解：

- `@Cacheable`：查询缓存，未命中执行方法并写入；
- `@CachePut`：更新方法结果到缓存；
- `@CacheEvict`：删除缓存，`allEntries` 谨慎使用；
- 同一对象内部调用 `@Cacheable` 方法不经过代理，缓存失效。

缓存风险：

| 问题 | 处理 |
|---|---|
| 一致性 | 更新数据库后删除缓存；可接受旧值设 TTL |
| 大 key/热 key | 压缩数据、拆分 key、本地缓存 |
| 缓存穿透 | 空值缓存 + 参数校验 |
| 序列化变更 | key 带版本或统一序列化器 |

### 4.3 异步与定时任务

![异步与定时任务线程模型](./assets/06-SpringBoot常用组件/03-线程与任务.svg)

```java
@Configuration
@EnableAsync
public class AsyncConfig {
    @Bean(name = "reportExecutor")
    public ThreadPoolTaskExecutor reportExecutor() {
        ThreadPoolTaskExecutor executor = new ThreadPoolTaskExecutor();
        executor.setCorePoolSize(4);
        executor.setMaxPoolSize(8);
        executor.setQueueCapacity(200);                 // 有界队列
        executor.setThreadNamePrefix("report-");
        executor.setRejectedExecutionHandler(new ThreadPoolExecutor.AbortPolicy());
        executor.setWaitForTasksToCompleteOnShutdown(true);
        executor.setAwaitTerminationSeconds(30);
        executor.initialize();
        return executor;
    }
}
```

- `@Async` 方法返回 `void` 时异常默认难追踪，应返回 `Future` 或配置 `AsyncUncaughtExceptionHandler`；
- 必须指定业务线程池，禁止使用默认 `SimpleAsyncTaskExecutor` 无限创建线程；
- 定时任务默认单线程，多个任务会互相阻塞；需要自定义 `TaskScheduler` 线程池；
- 集群部署时定时任务会重复执行，使用分布式锁/调度平台或数据库抢占避免重复；
- 定时任务要监控执行耗时与失败次数。

### 4.4 文件上传

```yaml
spring:
  servlet:
    multipart:
      max-file-size: 10MB
      max-request-size: 20MB
```

```java
@PostMapping("/upload")
public UploadResponse upload(@RequestPart("file") MultipartFile file) throws IOException {
    if (file.isEmpty()) throw new IllegalArgumentException("文件不能为空");
    String contentType = file.getContentType();
    if (contentType == null || !ALLOWED_TYPES.contains(contentType)) {
        throw new IllegalArgumentException("不支持的文件类型");
    }
    Path target = storage.save(file);                 // 自定义实现：UUID 文件名、隔离目录
    return new UploadResponse(target.getFileName().toString());
}
```

- 校验文件大小、MIME 类型与扩展名，不能只看扩展名；
- 文件名随机化，避免路径穿越；不要直接保存到 Web 可执行目录；
- 大文件使用分片/对象存储直传，应用只做签名与元数据；
- 上传接口做鉴权、限流与病毒扫描。

### 4.5 Actuator 与优雅停机

```yaml
server:
  shutdown: graceful
spring:
  lifecycle:
    timeout-per-shutdown-phase: 30s
management:
  endpoints:
    web:
      exposure:
        include: health,info,metrics,prometheus
  endpoint:
    health:
      show-details: when-authorized
```

- 健康检查区分 liveness/readiness，不把非核心依赖都算作启动失败；
- 指标接入 Prometheus，记录接口耗时、错误率、线程池与缓存；
- Actuator 端点按最小权限暴露，生产禁用 env/heapdump 等敏感端点。

## 五、生产实践

### 5.1 常见问题排查

| 现象 | 原因 | 首查 | 处理 |
|---|---|---|---|
| `@Async` 不执行 | 自调用或未启用异步 | 调用路径/配置 | 拆分 Bean 并启用 `@EnableAsync` |
| 定时任务重复执行 | 多实例同时调度 | 部署实例数 | 分布式锁或集中调度 |
| `@Cacheable` 不生效 | 自调用、缓存管理器未配置 | 代理路径与配置 | 拆分调用并检查缓存管理器 |
| 上传超过大小 | 超过 multipart 限制 | 异常信息 | 调整配置或分片上传 |
| Jackson 日期错乱 | 时区未统一 | 序列化配置 | 统一 UTC 与格式 |
| 长 ID 精度丢失 | JS Number 精度不足 | 返回 JSON | Long 转字符串 |
| 停机丢请求 | 未启用优雅停机 | 配置 | `server.shutdown=graceful` |

### 5.2 检查清单

- [ ] 组件依赖有显式线程池、超时与监控；
- [ ] 异步异常可观测，不吞异常；
- [ ] 定时任务集群防重；
- [ ] 缓存 TTL、key 版本与失效策略明确；
- [ ] 文件上传大小、类型、存储安全；
- [ ] Jackson 格式、时区、Long 精度统一；
- [ ] Actuator 端点最小暴露并开启健康检查；
- [ ] 优雅停机配置完成。

## 六、最佳实践案例：报表导出与定时汇总

![报表服务异步与定时任务案例](./assets/06-SpringBoot常用组件/04-案例报表服务.svg)

```java
@Service
public class ReportFacade {
    private final ReportService reportService;

    public ReportFacade(ReportService reportService) {
        this.reportService = reportService;
    }

    public String requestExport(String reportId) {     // 外部调用经过代理，@Async 生效
        reportService.exportAsync(reportId);
        return "accepted";
    }
}
```

**结论**：Spring Boot 常用组件的价值在于快速接入，但生产可靠运行取决于线程池、缓存、上传与监控配置。把默认值改为显式约束，才算真正落地。
