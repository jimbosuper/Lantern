---
title: "SpringMVC请求处理"
category: "05-后端"
---

# SpringMVC请求处理

> 本篇介绍 Spring MVC 的 DispatcherServlet、参数绑定、校验、统一响应、异常处理与拦截器，覆盖 REST 接口请求处理的完整流程。
>
> 学习后能独立编写清晰的分层 Controller，正确处理参数校验、统一错误结构和跨域，并排查 404、400、415 与序列化问题。

## 一、概述

Spring MVC 是基于前端控制器模式的 Web 框架：`DispatcherServlet` 接收所有请求，按 `HandlerMapping` 找到 Controller 方法，通过参数解析器绑定参数并调用，再由返回值处理器转换为 HTTP 响应。

![Spring MVC 技术全景](./assets/03-SpringMVC请求处理/01-技术全景.svg)

| 范围 | 内容 | 本篇位置 |
|---|---|---|
| 请求入口 | `DispatcherServlet`、`HandlerMapping`、拦截器 | 1～4.1 |
| 参数处理 | `@PathVariable`、`@RequestParam`、`@RequestBody`、`@Valid` | 4.2～4.3 |
| 响应处理 | `@RestController`、`ResponseEntity`、JSON 序列化 | 4.4 |
| 异常与横切 | `@RestControllerAdvice`、统一错误、拦截器/Filter | 4.5～5 |

核心判断：**Controller 只负责 HTTP 协议转换与校验，业务逻辑放在 Service；错误响应必须稳定、可区分、可追踪。**

### 1.2 核心概念

| 概念 | 说明 |
|---|---|
| `DispatcherServlet` | 请求分发中心，注册在 Servlet 容器 |
| `HandlerMapping` | 根据 URL 与方法定位 Controller 方法 |
| `HandlerAdapter` | 调用方法并处理参数解析与返回值 |
| 参数解析器 | 解析路径变量、查询参数、请求体、Header 等 |
| `@RestControllerAdvice` | 全局异常与响应处理 |
| 消息转换器 | Jackson 负责 JSON 序列化与反序列化 |

## 二、环境配置

```xml
<dependency>
  <groupId>org.springframework.boot</groupId>
  <artifactId>spring-boot-starter-web</artifactId>
</dependency>
<dependency>
  <groupId>org.springframework.boot</groupId>
  <artifactId>spring-boot-starter-validation</artifactId>
</dependency>
```

```yaml
spring:
  mvc:
    problemdetails:
      enabled: true                 # 可选：标准 Problem Details 错误格式
server:
  error:
    include-message: never          # 生产不向客户端暴露内部错误信息
```

## 三、快速开始

```java
@RestController
@RequestMapping("/api/orders")
public class OrderController {
    private final OrderService orderService;

    public OrderController(OrderService orderService) {
        this.orderService = orderService;
    }

    @GetMapping("/{orderId}")
    public OrderResponse get(@PathVariable String orderId) {
        return OrderResponse.from(orderService.get(orderId));
    }

    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    public OrderResponse create(@Valid @RequestBody CreateOrderRequest request) {
        return OrderResponse.from(orderService.create(request));
    }
}
```

```http
GET /api/orders/ORD-1
HTTP/1.1 200 OK
Content-Type: application/json

{"orderId":"ORD-1","status":"PAID","amountCents":19900}
```

## 四、核心知识

### 4.1 请求处理流程

![请求处理链路](./assets/03-SpringMVC请求处理/02-请求处理链路.svg)

1. 请求进入 `DispatcherServlet`；
2. 拦截器 `preHandle` 执行鉴权、日志、耗时记录；
3. `HandlerMapping` 根据路径、方法、Header 找到处理方法；
4. 参数解析器解析路径变量、查询参数、请求体并执行校验；
5. 调用 Controller → Service；
6. 返回值处理器与消息转换器写出 JSON 响应；
7. 异常由 `HandlerExceptionResolver` / `@RestControllerAdvice` 处理。

### 4.2 参数绑定

```java
@GetMapping("/search")
public PageResponse<OrderResponse> search(
        @RequestParam(required = false) String status,             // 查询参数，可选
        @RequestParam(defaultValue = "1") int page,               // 默认值
        @RequestParam(defaultValue = "20") int size,              // 上限在 Service 校验
        @RequestHeader("X-Request-Id") String requestId) {        // 请求头
    int safeSize = Math.min(Math.max(size, 1), 100);
    return orderService.search(status, page, safeSize, requestId);
}

@PutMapping("/{orderId}")
public OrderResponse update(@PathVariable String orderId,
                            @RequestBody UpdateOrderRequest request) { ... }
```

常见错误：

| 现象 | 原因 | 处理 |
|---|---|---|
| `400 MissingServletRequestParameterException` | 必填查询参数缺失 | 设置 `required=false` 或明确返回校验错误 |
| `415 Unsupported Media Type` | 未设置 `Content-Type: application/json` | 客户端加请求头 |
| `HttpMessageNotReadableException` | JSON 格式错误或字段类型不匹配 | 统一异常处理返回 400 |
| 路径变量与参数名不一致 | 编译未保留参数名 | 显式 `@PathVariable("id")` |

### 4.3 参数校验与统一错误

```java
public record CreateOrderRequest(
        @NotBlank String customerId,
        @NotEmpty @Valid List<OrderItemRequest> items
) {}

@RestControllerAdvice
public class GlobalExceptionHandler {
    @ExceptionHandler(MethodArgumentNotValidException.class)
    @ResponseStatus(HttpStatus.BAD_REQUEST)
    public ErrorResponse handleValidation(MethodArgumentNotValidException ex) {
        List<FieldError> fields = ex.getBindingResult().getFieldErrors();
        String message = fields.stream()
                .map(e -> e.getField() + ": " + e.getDefaultMessage())
                .collect(Collectors.joining("; "));
        return ErrorResponse.badRequest("VALIDATION_FAILED", message, requestId());
    }

    @ExceptionHandler(OrderNotFoundException.class)
    @ResponseStatus(HttpStatus.NOT_FOUND)
    public ErrorResponse handleNotFound(OrderNotFoundException ex) {
        return ErrorResponse.of("ORDER_NOT_FOUND", ex.getMessage(), requestId());
    }

    @ExceptionHandler(Exception.class)
    @ResponseStatus(HttpStatus.INTERNAL_SERVER_ERROR)
    public ErrorResponse handleUnknown(Exception ex) {
        log.error("unexpected error requestId={}", requestId(), ex);   // 日志保留堆栈
        return ErrorResponse.of("INTERNAL_ERROR", "服务暂时不可用", requestId());
    }
}
```

- 错误响应结构统一：`code`、`message`、`requestId`、`retryable`；
- 业务异常与非受检异常区分，未知异常记日志、对外返回通用信息；
- 参数校验错误返回字段级信息，不把内部堆栈返回给用户。

### 4.4 响应与 JSON 序列化

- 使用 `ResponseEntity` 精确控制状态码与响应头；
- 返回 DTO/VO，不直接暴露数据库实体；
- 日期统一 ISO 格式或时间戳，金额使用整数分或字符串；
- `Long` ID 超过 JS 安全整数范围时序列化为字符串；
- 未知字段策略、空值处理、命名策略在全项目统一。

### 4.5 拦截器与过滤器

| 组件 | 作用范围 | 适用 |
|---|---|---|
| Filter | Servlet 层，所有请求 | 编码、CORS、请求 ID、访问日志 |
| HandlerInterceptor | Controller 调用前后 | 权限校验、上下文注入、耗时统计 |
| AOP | Spring Bean 方法 | 事务、审计、限流等业务横切 |
| `@RestControllerAdvice` | Controller 异常与响应 | 统一错误处理 |

## 五、生产实践

### 5.1 常见问题排查

| 现象 | 原因 | 首查 | 处理 |
|---|---|---|---|
| 404 | 扫描路径不对、路由未注册 | `/actuator/mappings` | 调整包路径或请求方法 |
| 405 | 请求方法不匹配 | 路由定义 | 使用正确方法或支持的方法 |
| 400 校验失败 | 请求体字段不符合约束 | 校验消息 | 统一返回字段级错误 |
| JSON 循环引用 | 实体双向关联序列化 | 堆栈与响应 | 使用 DTO 或忽略字段 |
| 请求体过大 | 超过 Tomcat 限制 | 配置与日志 | 调整限制或分片上传 |
| 跨域预检失败 | 未允许 OPTIONS 或 Header | 浏览器 Network | 配置 CORS 规则 |

### 5.2 检查清单

- [ ] Controller 不包含业务规则；
- [ ] 请求参数显式校验并返回字段级错误；
- [ ] 统一异常响应与 requestId 追踪；
- [ ] DTO/VO 与实体分离；
- [ ] 分页参数有上下限；
- [ ] 日志不打印敏感请求体；
- [ ] 跨域、超时与请求体大小配置明确。

## 六、最佳实践案例：订单查询与创建接口

![订单接口请求处理案例](./assets/03-SpringMVC请求处理/03-案例请求处理.svg)

```java
@PostMapping
@ResponseStatus(HttpStatus.CREATED)
public OrderResponse create(@Valid @RequestBody CreateOrderRequest request,
                            @RequestHeader(value = "Idempotency-Key", required = false) String key) {
    return OrderResponse.from(orderService.create(request, key));
}
```

- 创建接口返回 201 与订单 ID；
- 校验失败由全局处理器返回 400 和字段错误；
- 幂等键透传到 Service 执行幂等控制；
- 列表查询限制分页大小，过滤条件参数化。

**结论**：Spring MVC 的关键是把 HTTP 协议转换、参数校验、异常处理与业务逻辑清晰分层。统一错误结构和请求追踪，让接口既好用又可排查。
