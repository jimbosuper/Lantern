---
title: "Java反射与注解"
category: "05-后端"
---

# Java反射与注解

> 本篇介绍 Java 反射机制、类元数据读取、成员访问、动态调用以及注解定义与运行时处理，覆盖从框架原理到安全使用的完整流程。
>
> 学习后能独立编写基于注解与反射的轻量校验工具，理解 Spring 等框架的依赖注入与注解处理方式，并规避性能、封装与安全问题。

## 一、概述

反射让程序在运行时读取类结构、创建对象和调用成员；注解把元数据附加到代码元素上。框架通过“注解声明 + 反射读取”实现声明式能力，例如依赖注入、参数校验、序列化和权限检查。

### 1.1 反射与注解技术全景

![Java 反射与注解技术全景](./assets/03-Java反射与注解/01-技术全景.svg)

| 颜色 | 范围 | 内容 | 本篇位置 |
|---|---|---|---|
| 绿色 | 反射核心 | `Class`、`Field`、`Method`、`Constructor`、动态调用 | 3～4 章 |
| 蓝色 | 注解体系 | 内置注解、元注解、自定义注解、`RetentionPolicy` | 4 章 |
| 橙色 | 框架应用 | 依赖注入、参数校验、序列化、AOP 代理 | 4～6 章 |
| 灰色 | 范围外 | 字节码生成、编译期注解处理器、Agent 增强 | 不在本篇范围 |

### 1.2 反射与注解是什么

- **反射 Reflection**：程序在运行时检查类、字段、方法、构造器并执行操作的能力。入口是 `Class<?>` 对象。
- **注解 Annotation**：附加在类、方法、字段、参数上的元数据。本身不执行逻辑，需要由反射或编译期处理器读取后产生行为。

核心判断：**反射是手段，注解是声明；真正的业务行为由读取注解的框架代码产生。**

### 1.3 核心概念

| 概念 | 说明 |
|---|---|
| `Class<?>` | 每个类、接口、数组、基本类型在 JVM 中唯一的元数据对象 |
| `Field` | 字段元数据，可读取类型、修饰符、值 |
| `Method` | 方法元数据，可读取参数、返回类型、注解并调用 |
| `Constructor` | 构造器元数据，可通过 `newInstance` 创建对象 |
| `@Retention` | 注解保留策略：`SOURCE`、`CLASS`、`RUNTIME` |
| `@Target` | 注解可修饰的元素：类型、方法、字段、参数等 |
| 运行时注解 | `RUNTIME` 保留，可通过反射读取 |
| 编译期注解 | `SOURCE` 保留，供注解处理器在编译时检查或生成代码 |

> 边界：反射适合框架、基础设施、测试工具与通用校验；普通业务代码优先静态代码与接口调用。

### 1.4 与其他机制边界

| 机制 | 运行时机 | 适用 |
|---|---|---|
| 直接调用 | 编译期确定 | 业务代码、性能敏感路径 |
| 反射 | 运行时动态 | 框架、插件、通用工具 |
| `MethodHandle` | 运行时动态但更轻量 | 高性能动态调用 |
| 编译期注解处理器 | 编译时 | 生成代码、编译检查（Lombok、MapStruct） |
| 动态代理 | 运行时生成代理 | AOP、事务、缓存、远程调用抽象 |

## 二、环境配置

JDK 21 即可，无需第三方库：

```bash
javac -version
java -version

# 创建示例目录
mkdir -p reflection-demo/src/main/java/com/example/reflect
```

项目结构：

```text
reflection-demo/
└── src/main/java/com/example/reflect/
    ├── Audited.java            # 自定义运行时注解
    ├── Validator.java          # 注解校验工具
    ├── UserService.java        # 被校验的业务类
    └── Main.java               # 演示入口
```

## 三、快速开始

### 3.1 读取 Class 元数据

```java
// src/main/java/com/example/reflect/QuickReflect.java
package com.example.reflect;

import java.lang.reflect.Method;
import java.util.Arrays;

public class QuickReflect {
    public static void main(String[] args) throws Exception {
        Class<?> clazz = String.class;             // 方式一：类字面量
        System.out.println(clazz.getName());      // java.lang.String
        System.out.println(clazz.getSimpleName()); // String

        Class<?> byName = Class.forName("java.lang.String"); // 方式二：类路径加载
        Class<?> byInstance = "hello".getClass();           // 方式三：实例.getClass()
        System.out.println(byName == byInstance);           // true，同一个 Class 对象

        Method[] methods = clazz.getMethods();              // 公共方法，含继承方法
        System.out.println(Arrays.stream(methods)
                .filter(m -> m.getName().equals("length"))
                .count());                                  // 1
    }
}
```

```bash
javac -d out src/main/java/com/example/reflect/QuickReflect.java
java -cp out com.example.reflect.QuickReflect
```

输出示例：

```text
java.lang.String
String
true
1
```

### 3.2 反射创建对象并调用方法

```java
import java.lang.reflect.Constructor;
import java.lang.reflect.Method;

Class<?> clazz = Class.forName("com.example.reflect.UserService");
Constructor<?> ctor = clazz.getDeclaredConstructor();   // 获取无参构造器
Object instance = ctor.newInstance();                   // 创建对象
Method method = clazz.getMethod("hello", String.class); // 获取公共方法
Object result = method.invoke(instance, "world");       // 动态调用
System.out.println(result);                             // Hello world
```

## 四、核心知识

### 4.1 反射获取类与成员

![反射调用流程](./assets/03-Java反射与注解/02-反射调用流程.svg)

```java
import java.lang.annotation.Annotation;
import java.lang.reflect.Constructor;
import java.lang.reflect.Field;
import java.lang.reflect.Method;

public class ReflectApi {
    public static void main(String[] args) throws Exception {
        Class<?> clazz = Class.forName("com.example.reflect.UserService");

        // 1) 构造器
        Constructor<?>[] constructors = clazz.getConstructors();          // 公共构造器
        Constructor<?> declaredCtor = clazz.getDeclaredConstructor();     // 包含私有构造器

        // 2) 字段
        Field[] publicFields = clazz.getFields();                         // 公共字段（含继承）
        Field[] allFields = clazz.getDeclaredFields();                    // 本类全部字段

        // 3) 方法
        Method[] publicMethods = clazz.getMethods();                      // 公共方法（含继承）
        Method[] declaredMethods = clazz.getDeclaredMethods();            // 本类全部方法
        Method method = clazz.getDeclaredMethod("privateMethod", int.class);

        // 4) 注解
        Annotation[] annotations = clazz.getAnnotations();
        Audited audited = clazz.getAnnotation(Audited.class);

        System.out.println(constructors.length + " " + allFields.length
                + " " + declaredMethods.length + " " + annotations.length);
    }
}
```

关键区别：

| API | 范围 | 是否包含非 public |
|---|---|---|
| `getMethods()` | 本类与父类的 public 方法 | 否 |
| `getDeclaredMethods()` | 本类声明的方法 | 是 |
| `getFields()` | public 字段，含继承 | 否 |
| `getDeclaredFields()` | 本类声明的字段 | 是 |
| `getAnnotation` | 只返回 `RUNTIME` 保留的注解 | 否 |
| `getDeclaredAnnotation` | 忽略继承注解，仅当前元素 | 否 |

### 4.2 访问字段与方法

```java
public class UserService {
    private String name = "系统";

    public String hello(String target) {
        return "Hello " + target + " from " + name;
    }

    private void privateMethod(int count) {
        System.out.println("count=" + count);
    }
}
```

```java
import java.lang.reflect.Field;
import java.lang.reflect.Method;

public class AccessMembers {
    public static void main(String[] args) throws Exception {
        Class<?> clazz = UserService.class;
        UserService service = new UserService();

        Field name = clazz.getDeclaredField("name");
        name.setAccessible(true);                     // 破坏封装，仅限框架/调试场景
        System.out.println(name.get(service));       // 系统
        name.set(service, "订单系统");                // 修改私有字段
        System.out.println(name.get(service));       // 订单系统

        Method privateMethod = clazz.getDeclaredMethod("privateMethod", int.class);
        privateMethod.setAccessible(true);            // 允许调用私有方法
        privateMethod.invoke(service, 3);             // count=3

        Method hello = clazz.getMethod("hello", String.class);
        System.out.println(hello.invoke(service, "Java"));  // Hello Java from 订单系统
    }
}
```

规则与风险：

- `setAccessible(true)` 会绕过访问控制，仅用于框架、测试或工具；业务代码不滥用；
- Java 9+ 模块系统下，其他模块的私有成员可能被反射访问限制，需要 `--add-opens`，生产避免依赖它；
- 反射调用异常被包装成 `InvocationTargetException`，应通过 `getCause()` 获取业务异常；
- 注意访问对象类型匹配，否则抛 `IllegalArgumentException`。

### 4.3 注解定义与元注解

```java
import java.lang.annotation.ElementType;
import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;
import java.lang.annotation.Target;

@Target({ElementType.TYPE, ElementType.METHOD})    // 注解可用于类和方法
@Retention(RetentionPolicy.RUNTIME)                 // 运行时保留，反射可读取
public @interface Audited {
    String action() default "";                     // 注解属性，带默认值
    boolean logArgs() default true;                 // 是否记录方法参数
}
```

元注解说明：

| 元注解 | 作用 | 常用取值 |
|---|---|---|
| `@Retention` | 注解保留到哪个阶段 | `SOURCE`、`CLASS`、`RUNTIME` |
| `@Target` | 可修饰的元素 | `TYPE`、`FIELD`、`METHOD`、`PARAMETER`、`CONSTRUCTOR` |
| `@Documented` | 生成文档时包含注解 | — |
| `@Inherited` | 子类继承父类的类注解 | 仅对类注解有效 |
| `@Repeatable` | 同一元素可重复标注 | JDK 8+ |

保留策略对比：

![注解保留策略与处理时机](./assets/03-Java反射与注解/03-注解保留与处理时机.svg)

- `SOURCE`：仅编译期可见，注解处理器可使用，运行时反射读不到（如 `@Override`、`@SuppressWarnings`）；
- `CLASS`：保留在 `.class` 文件，但运行时反射默认不可见；
- `RUNTIME`：保留到运行时，可通过反射读取，框架自定义注解通常选它。

### 4.4 运行时读取注解

```java
import java.lang.reflect.Method;

public class AuditRunner {
    public void run(Object target) throws Exception {
        Class<?> clazz = target.getClass();
        for (Method method : clazz.getDeclaredMethods()) {
            Audited audited = method.getAnnotation(Audited.class);  // RUNTIME 才能读到
            if (audited == null) continue;

            method.setAccessible(true);                              // 允许调用非 public 方法
            Object result = method.invoke(target);
            System.out.printf("action=%s logArgs=%s result=%s%n",
                    audited.action().isBlank() ? method.getName() : audited.action(),
                    audited.logArgs(), result);
        }
    }
}
```

使用：

```java
public class OrderService {
    @Audited(action = "创建订单", logArgs = false)
    public String createOrder() {
        return "ORD-1001";
    }
}
```

### 4.5 案例一：基于注解的字段校验

```java
import java.lang.annotation.ElementType;
import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;
import java.lang.annotation.Target;

@Target(ElementType.FIELD)
@Retention(RetentionPolicy.RUNTIME)
public @interface NotBlank {
    String message() default "字段不能为空";
}

@Target(ElementType.FIELD)
@Retention(RetentionPolicy.RUNTIME)
public @interface MaxLength {
    int value();
}
```

```java
import java.lang.reflect.Field;
import java.util.ArrayList;
import java.util.List;

public class Validator {
    public static List<String> validate(Object target) throws IllegalAccessException {
        List<String> errors = new ArrayList<>();
        for (Field field : target.getClass().getDeclaredFields()) {
            field.setAccessible(true);                    // 读取私有字段
            Object value = field.get(target);

            NotBlank notBlank = field.getAnnotation(NotBlank.class);
            if (notBlank != null && (value == null || value.toString().isBlank())) {
                errors.add(field.getName() + ": " + notBlank.message());
            }

            MaxLength maxLength = field.getAnnotation(MaxLength.class);
            if (maxLength != null && value != null && value.toString().length() > maxLength.value()) {
                errors.add(field.getName() + ": 长度不能超过 " + maxLength.value());
            }
        }
        return errors;
    }
}
```

### 4.6 反射与性能、安全

- 反射调用比直接调用慢，但主要成本在查找 `Class`/`Method` 与装箱，可通过缓存 `Method` 降低；
- 热路径优先使用直接调用、接口或 `MethodHandle`；
- 不反射未知输入的类名；类名来自外部时存在类加载与安全风险；
- 不打印反射调用参数中的密码、Token 等敏感信息；
- 使用 `getDeclaredMethod` 时参数类型必须精确匹配，基本类型与包装类型不同；
- 模块化应用中遵循模块封装，不依赖 `setAccessible` 打开内部 API。

## 五、生产实践

### 5.1 缓存反射元数据

```java
import java.lang.reflect.Method;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

public class MethodCache {
    private final Map<String, Method> cache = new ConcurrentHashMap<>();

    public Method getMethod(Class<?> clazz, String name, Class<?>... paramTypes) {
        String key = clazz.getName() + "#" + name;       // 实际生产应包含参数类型
        return cache.computeIfAbsent(key, k -> {
            try {
                return clazz.getMethod(name, paramTypes); // 查找一次后缓存
            } catch (NoSuchMethodException e) {
                throw new IllegalStateException("method not found: " + key, e);
            }
        });
    }
}
```

### 5.2 常见问题排查

| 现象 | 原因 | 首查 | 处理 |
|---|---|---|---|
| 注解读取为 null | 未设置 `@Retention(RUNTIME)` | 注解定义 | 改为 `RUNTIME` |
| `ClassNotFoundException` | 类名拼错或类不在类路径 | 依赖与包名 | 修复全限定名 |
| `NoSuchMethodException` | 参数类型不匹配或未包含继承方法 | `getMethod` 参数 | 用 `getDeclaredMethod` 或核对参数类型 |
| `IllegalAccessException` | 非 public 成员未 `setAccessible` 或模块限制 | 访问修饰符 | 评估是否应调用私有成员 |
| `InvocationTargetException` | 目标方法内部抛异常 | `getCause()` | 处理真实业务异常 |
| 反射性能差 | 热路径重复查找、频繁装箱 | 调用频率 | 缓存 `Method`、改接口调用 |
| 模块反射报错 | 模块未开放包 | 启动参数与模块 | 避免依赖内部 API 或评估开放策略 |

### 5.3 使用规范检查清单

- [ ] 业务代码优先直接调用，不为“灵活”滥用反射；
- [ ] 自定义运行时注解明确 `@Retention` 与 `@Target`；
- [ ] 反射查找的 `Method`/`Field` 结果做缓存；
- [ ] 不对外部输入执行任意类名加载；
- [ ] `setAccessible` 仅用于受控框架或测试场景；
- [ ] 反射调用异常解包 `InvocationTargetException`；
- [ ] 注解属性有默认值或使用处必填；
- [ ] 不将敏感参数写入审计日志。

## 六、最佳实践案例：注解驱动的审计与校验工具

### 6.1 背景与目标

业务服务需要在关键方法执行前后记录审计信息，并对请求对象字段做校验。若在每个方法内手写日志与校验，重复且容易遗漏。目标是用 `@Audited`、`@NotBlank`、`@MaxLength` 等注解，通过反射统一处理。

### 6.2 项目目录

```text
reflection-demo/
└── src/main/java/com/example/reflect/
    ├── Audited.java          # 方法审计注解
    ├── NotBlank.java         # 字段非空注解
    ├── MaxLength.java        # 字段最大长度注解
    ├── Validator.java        # 通用字段校验器
    ├── AuditProxy.java       # 审计执行器（简化版 AOP）
    ├── OrderRequest.java     # 业务请求对象
    ├── OrderService.java     # 业务服务
    └── Main.java             # 演示入口
```

### 6.3 实现代码

![审计与校验执行流程](./assets/03-Java反射与注解/04-案例执行流程.svg)

```java
// OrderRequest.java
package com.example.reflect;

public class OrderRequest {
    @NotBlank(message = "订单号不能为空")
    @MaxLength(20)
    private final String orderId;

    @NotBlank(message = "客户名不能为空")
    private final String customer;

    public OrderRequest(String orderId, String customer) {
        this.orderId = orderId;
        this.customer = customer;
    }

    public String getOrderId() { return orderId; }
    public String getCustomer() { return customer; }
}
```

```java
// OrderService.java
package com.example.reflect;

public class OrderService {
    @Audited(action = "创建订单", logArgs = false)
    public String createOrder(OrderRequest request) {
        return "CREATED-" + request.getOrderId();
    }
}
```

```java
// Main.java
package com.example.reflect;

import java.util.List;

public class Main {
    public static void main(String[] args) throws Exception {
        OrderRequest valid = new OrderRequest("ORD-1001", "张三");
        System.out.println("校验结果：" + Validator.validate(valid));

        OrderRequest invalid = new OrderRequest("", "");
        List<String> errors = Validator.validate(invalid);
        System.out.println("校验结果：" + errors);

        OrderService service = new OrderService();
        Object result = AuditProxy.invoke(service, "createOrder", OrderRequest.class,
                new OrderRequest("ORD-1002", "李四"));
        System.out.println("返回值：" + result);
    }
}
```

```java
// AuditProxy.java（简化版反射调用器，理解 AOP 基础）
package com.example.reflect;

import java.lang.reflect.Method;

public class AuditProxy {
    public static Object invoke(Object target, String methodName,
                                Class<?> parameterType, Object argument) throws Exception {
        Method method = target.getClass().getMethod(methodName, parameterType);
        Audited audited = method.getAnnotation(Audited.class);

        if (audited != null) {
            System.out.println("审计：" + audited.action());
        }
        try {
            return method.invoke(target, argument);       // 反射调用业务方法
        } catch (java.lang.reflect.InvocationTargetException ex) {
            throw (Exception) ex.getCause();             // 还原真实业务异常
        }
    }
}
```

### 6.4 运行与输出

```bash
javac -d out src/main/java/com/example/reflect/*.java
java -cp out com.example.reflect.Main
```

输出示例：

```text
校验结果：[]
校验结果：[orderId: 订单号不能为空, customer: 客户名不能为空]
审计：创建订单
返回值：CREATED-ORD-1002
```

![案例注解处理结构](./assets/03-Java反射与注解/05-案例处理结构.svg)

### 6.5 结果与复盘

- 注解统一声明规则，校验器与审计器集中处理，业务方法保持简洁；
- 读取注解前必须确认 `@Retention(RUNTIME)`，否则运行时为 null；
- 反射调用需解包 `InvocationTargetException`，否则业务异常会被吞成反射异常；
- 本案例用于说明框架原理；生产项目通常直接使用 Spring Validation、Spring AOP、Micrometer 等成熟组件，但理解注解与反射机制有助于排查失效原因。

**结论**：反射让代码在运行时具备动态检查与调用能力，注解让规则声明与执行解耦。只有在明确边界、缓存元数据、处理异常与安全风险的前提下，反射与注解才能成为可靠的框架工具。
