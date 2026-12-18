---
title: "SpringIoC与AOP原理"
category: "05-后端"
---

# SpringIoC与AOP原理

> 本篇介绍 Spring IoC 容器、Bean 生命周期与依赖注入，以及 AOP 代理、切点通知与事务实现原理，覆盖从配置到排查 Bean 与代理问题的完整流程。
>
> 学习后能独立理解 Bean 创建、作用域、循环依赖与代理机制，编写清晰的服务分层与横切逻辑，并排查事务失效与代理自调用问题。

## 一、概述

Spring 的核心是 IoC（控制反转）与 AOP（面向切面编程）。IoC 让对象依赖由容器创建和装配，AOP 在不修改业务方法的情况下织入日志、事务、权限等横切逻辑。

![Spring IoC 与 AOP 技术全景](./assets/05-SpringIoC与AOP原理/01-技术全景.svg)

| 范围 | 内容 |
|---|---|
| IoC 容器 | `BeanFactory`、`ApplicationContext`、BeanDefinition |
| Bean 管理 | 扫描、实例化、依赖注入、初始化、销毁、作用域 |
| AOP | 代理、切点、通知、织入、事务传播 |
| 工程实践 | 构造器注入、避免循环依赖、事务边界、代理自调用 |

核心判断：**依赖注入优先构造器注入；AOP 通过代理生效，同类内部方法调用不会经过代理。**

### 1.2 核心概念

| 概念 | 说明 |
|---|---|
| Bean | 由 Spring 容器创建和管理的对象 |
| BeanDefinition | Bean 的元数据：类型、作用域、依赖、初始化方法 |
| 依赖注入 DI | 容器把依赖对象注入目标对象 |
| 作用域 | `singleton`、`prototype`、`request`、`session` |
| 切面 Aspect | 横切关注点模块，如日志、事务 |
| 切点 Pointcut | 匹配连接点的表达式 |
| 通知 Advice | 在方法前/后/异常时执行的增强逻辑 |
| 代理 Proxy | JDK 动态代理（接口）或 CGLIB（类子类） |

## 二、环境配置

```xml
<dependency>
  <groupId>org.springframework.boot</groupId>
  <artifactId>spring-boot-starter</artifactId>
</dependency>
<dependency>
  <groupId>org.springframework.boot</groupId>
  <artifactId>spring-boot-starter-aop</artifactId>
</dependency>
```

## 三、快速开始

```java
@Service
public class OrderService {
    private final PaymentGateway paymentGateway;       // 构造器注入，依赖不可变、易测试

    public OrderService(PaymentGateway paymentGateway) {
        this.paymentGateway = paymentGateway;
    }

    @Transactional                                   // 由 AOP 代理开启/提交事务
    public void pay(String orderId) {
        paymentGateway.charge(orderId);
    }
}
```

## 四、核心知识

### 4.1 Bean 生命周期

![Spring Bean 生命周期](./assets/05-SpringIoC与AOP原理/02-Bean生命周期.svg)

1. 扫描与解析 BeanDefinition（注解、配置类、XML）；
2. 实例化 Bean（构造器）；
3. 属性填充与依赖注入；
4. 执行 `BeanNameAware`/`ApplicationContextAware` 等回调；
5. `BeanPostProcessor` 前置处理（含代理创建）；
6. 初始化：`@PostConstruct` → `InitializingBean` → 自定义 init；
7. `BeanPostProcessor` 后置处理（可能返回代理对象）；
8. Bean 就绪进入单例池；
9. 容器关闭时 `@PreDestroy` / `DisposableBean` 销毁。

### 4.2 依赖注入与循环依赖

```java
@Service
public class A {
    private final B b;
    public A(B b) { this.b = b; }                    // 构造器注入
}

@Service
public class B {
    private final A a;
    public B(A a) { this.a = a; }                    // 循环依赖：Spring Boot 默认启动失败
}
```

- 优先构造器注入：字段 `final`、启动即暴露缺失依赖、方便单元测试；
- 循环依赖说明职责边界有问题，应拆分服务而不是靠 `@Lazy` 掩盖；
- 三级缓存只能解决单例 Bean 的 setter/字段注入循环依赖，构造器循环依赖无法解决；
- `prototype` Bean 注入到单例不会自动销毁，需要自行管理生命周期。

### 4.3 AOP 代理与织入

![Spring AOP 调用与代理](./assets/05-SpringIoC与AOP原理/03-AOP代理.svg)

```java
@Aspect
@Component
public class AuditAspect {
    @Around("@annotation(Audited)")                  // 匹配带 @Audited 的方法
    public Object around(ProceedingJoinPoint pjp, Audited audited) throws Throwable {
        long start = System.currentTimeMillis();
        try {
            Object result = pjp.proceed();            // 调用目标方法
            log.info("action={} cost={}ms", audited.action(), System.currentTimeMillis() - start);
            return result;
        } catch (Throwable ex) {
            log.error("action={} failed", audited.action(), ex);
            throw ex;                                // 不吞异常
        }
    }
}
```

- 有接口默认 JDK 动态代理，无接口使用 CGLIB 子类代理；
- 代理只拦截从容器外部经过代理的调用；
- 切点表达式尽量精确，避免拦截所有方法导致性能与排障问题；
- 切面内只做横切逻辑，不写业务规则。

### 4.4 事务与代理失效

```java
@Service
public class OrderService {
    public void outer() {
        this.pay("ORD-1");                           // 同类自调用：不经过代理，@Transactional 失效
    }

    @Transactional
    public void pay(String orderId) { ... }
}
```

常见事务失效原因：

| 原因 | 说明 | 处理 |
|---|---|---|
| 自调用 | 同一对象内部调用绕过代理 | 拆分到另一个 Bean 或使用 `TransactionTemplate` |
| 方法非 public | JDK 代理只代理 public 方法 | 保持 public 或调整代理配置 |
| 异常被吞 | 默认 RuntimeException 才回滚 | 不吞异常，或指定 `rollbackFor` |
| 非 Spring Bean | 自己 new 的对象没有代理 | 交给容器管理 |
| 传播行为错误 | `REQUIRES_NEW` 挂起外层事务 | 按业务选择传播级别 |
| 多线程 | 事务绑定线程，子线程不共享 | 子线程单独事务/合并处理 |

## 五、生产实践

### 5.1 常见问题排查

| 现象 | 原因 | 首查 | 处理 |
|---|---|---|---|
| `NoSuchBeanDefinitionException` | 未扫描、实现类未注册、条件不满足 | 启动日志 | 检查包路径与注解 |
| `NoUniqueBeanDefinitionException` | 多个同类型实现 | Bean 列表 | `@Primary`、`@Qualifier` |
| 循环依赖启动失败 | 构造器互依赖 | 异常堆栈 | 拆分职责，避免 `@Lazy` 掩盖 |
| `@Transactional` 不生效 | 自调用、非 public、异常吞掉 | 代理与调用路径 | 调整调用方式与回滚规则 |
| `@Async` 不生效 | 自调用或未启用异步 | 配置与调用路径 | 拆分 Bean，启用 `@EnableAsync` |
| 切面顺序错误 | 多切面未指定顺序 | `@Order` | 明确日志/权限/事务顺序 |

### 5.2 检查清单

- [ ] 依赖优先构造器注入，字段 final；
- [ ] 不使用 `@Lazy` 随意掩盖循环依赖；
- [ ] 横切逻辑放切面，业务逻辑在 Service；
- [ ] 事务方法 public，跨 Bean 调用，异常可回滚；
- [ ] 切点精确，切面异常不吞原异常；
- [ ] Bean 生命周期钩子只做轻量清理，不依赖复杂业务。

## 六、最佳实践案例：订单支付服务事务与审计

![案例事务与审计代理](./assets/05-SpringIoC与AOP原理/04-案例事务审计.svg)

```java
@Service
public class OrderPaymentFacade {
    private final OrderService orderService;          // 通过独立 Bean 调用，避免自调用

    public OrderPaymentFacade(OrderService orderService) {
        this.orderService = orderService;
    }

    public void pay(String orderId) {
        orderService.pay(orderId);                   // 经过代理，@Transactional 与 @Audited 生效
    }
}
```

**结论**：理解 IoC 与 AOP 的关键是 Bean 生命周期、依赖边界与代理调用路径。避免自调用、合理注入、明确事务传播与切面顺序，才能让 Spring 的“声明式”能力真正生效。
