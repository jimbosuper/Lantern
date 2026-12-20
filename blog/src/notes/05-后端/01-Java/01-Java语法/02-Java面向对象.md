---
title: "Java面向对象"
category: "05-后端"
---

# Java面向对象

> 本篇介绍 Java 类与对象、封装、继承、多态、抽象类与接口、`Object` 通用方法及组合设计，覆盖从对象建模到可扩展业务代码的完整流程。
>
> 学习后能独立设计职责清晰的类与接口，正确使用访问控制、构造器、重写与多态，避免继承滥用、可变状态泄露和 `equals`/`hashCode` 不一致等问题。

## 一、概述

面向对象是把业务概念抽象为**类**，运行时创建**对象**，通过封装隐藏实现、通过继承复用结构、通过多态让调用方依赖抽象。

### 1.1 面向对象技术全景

![Java 面向对象技术全景](./assets/02-Java面向对象/01-面向对象技术全景.svg)

| 颜色 | 范围 | 内容 | 本篇位置 |
|---|---|---|---|
| 绿色 | 对象建模核心 | 类与对象、封装、继承、多态、抽象类与接口 | 1～4 章 |
| 蓝色 | 运行机制 | 对象内存布局、构造器调用、动态分派、`Object` 方法 | 4 章 |
| 橙色 | 工程实践 | 组合优先、不可变、SOLID、API 边界、常见缺陷 | 第 5 章 |
| 灰色 | 范围外 | 反射、注解处理器、字节码增强、JVM 对象布局调优 | 后续 JVM/框架笔记 |

### 1.2 面向对象是什么

面向对象是一种用“对象（数据 + 行为）”组织软件的方法。

它解决的核心问题是**复杂度控制**：把变化封装在对象内部，让调用方只依赖稳定的接口，从而降低修改影响范围。

四条基础原则：

- **封装**：隐藏内部实现，只暴露必要方法，维护对象不变量；
- **继承**：复用父类结构与行为，但只在 “is-a” 关系成立且行为可替换时使用；
- **多态**：同一个接口调用，运行时执行不同实现；
- **抽象**：用类、抽象类、接口描述共性，隔离变化。

> 边界：本篇讲语言层面向对象机制与基础设计。设计模式的完整体系、领域驱动设计、框架 AOP 代理实现属于后续专题。

### 1.3 核心概念

| 概念 | 定义 | 关键点 |
|---|---|---|
| 类 Class | 描述对象结构与行为的模板 | 编译后生成 `.class` 元数据 |
| 对象 Object | 类在堆上的实例 | 每个对象独立字段，共享方法代码 |
| 字段 Field | 对象或类的数据 | 实例字段属于对象，静态字段属于类 |
| 方法 Method | 对象的行为 | 可重载、可重写 |
| 构造器 Constructor | 创建对象时初始化状态 | 名称与类相同，无返回类型 |
| 封装 | 限制直接访问内部状态 | 使用访问修饰符与校验方法 |
| 继承 | 子类扩展父类 | `extends`，单继承 |
| 多态 | 父类引用指向子类对象 | 运行时动态分派 |
| 接口 Interface | 行为契约 | `implements`，可多实现 |
| 抽象类 Abstract Class | 部分实现的模板 | 可含字段、构造器、具体方法 |

### 1.4 与其他范式的边界

| 范式 | 组织方式 | 适用 |
|---|---|---|
| 面向对象 | 对象封装状态与行为 | 业务模型、复杂状态流转、框架扩展 |
| 函数式 | 不可变数据 + 函数 | 数据转换、流式处理、并发 |
| 过程式 | 步骤与函数 | 简单脚本、算法、工具函数 |
| 领域驱动 | 以领域模型和限界上下文组织对象 | 复杂业务系统 |

## 二、环境配置

本篇不依赖第三方库，JDK 21 环境即可运行：

```bash
# 验证编译器与运行时
javac -version
java -version

# 创建源码目录
mkdir -p oop-demo/src/main/java/com/example/oop
```

建议目录与包名一致：

```text
oop-demo/
└── src/main/java/com/example/oop/
    ├── Order.java
    ├── PaymentChannel.java
    └── Main.java
```

> 说明：示例中的 `package com.example.oop;` 必须与源码相对路径一致，否则 `javac` 会找不到类。

## 三、快速开始

### 3.1 最小类与对象

```java
// src/main/java/com/example/oop/Order.java
package com.example.oop;

public class Order {
    private final String orderId;            // 私有字段：外部不能直接修改
    private long amountCents;                // 金额使用整数分
    private String status = "PENDING";       // 默认状态

    public Order(String orderId, long amountCents) {   // 构造器：创建时校验不变量
        if (orderId == null || orderId.isBlank()) {
            throw new IllegalArgumentException("orderId must not be blank");
        }
        if (amountCents < 0) {
            throw new IllegalArgumentException("amountCents must be >= 0");
        }
        this.orderId = orderId;
        this.amountCents = amountCents;
    }

    public String getOrderId() {
        return orderId;
    }

    public long getAmountCents() {
        return amountCents;
    }

    public String getStatus() {
        return status;
    }

    public void markPaid() {                  // 通过方法修改状态，保留校验入口
        if (!"PENDING".equals(status)) {
            throw new IllegalStateException("only pending order can be paid");
        }
        status = "PAID";
    }
}
```

```java
// src/main/java/com/example/oop/Main.java
package com.example.oop;

public class Main {
    public static void main(String[] args) {
        Order order = new Order("ORD-1001", 19900);  // new：堆上分配对象并执行构造器
        System.out.println(order.getOrderId() + " " + order.getAmountCents());
        order.markPaid();
        System.out.println(order.getStatus());
    }
}
```

```bash
# 编译
javac -d out src/main/java/com/example/oop/Order.java \
  src/main/java/com/example/oop/Main.java

# 运行
java -cp out com.example.oop.Main
```

输出示例：

```text
ORD-1001 19900
PAID
```

### 3.2 类与对象的内存关系

![类与对象内存布局](./assets/02-Java面向对象/02-类与对象内存布局.svg)

例子：调用方声明的是 `Notification` 引用，堆上实际创建的是 `SmsNotification` 实例，调用 `send` 时按运行时类型分派到子类实现

```java
// Notification.java
public class Notification {
    public void send(String message) {
        System.out.println("发送通知：" + message);
    }
}

// SmsNotification.java
public class SmsNotification extends Notification {
    @Override  // @Override 重写注解
    public void send(String message) {
        super.send(message);                     					// 先执行父类实现
        System.out.println("输出短信网关日志：" + message);  // 再追加短信网关日志
    }
}
```

```java
Notification notification = new SmsNotification();  // 引用类型是 Notification，实际对象是 SmsNotification
notification.send("订单已支付");                     // 动态分派到 SmsNotification.send
```

输出示例：

```text
发送通知：订单已支付
输出短信网关日志：订单已支付
```

从内存关系看，栈帧中的 `notification` 保存的是堆上 `SmsNotification` 对象的引用；对象的实际类型决定调用哪个重写方法，而 `super.send(message)` 会回到父类 `Notification` 的实现。这个例子也为 4.4 的继承与 4.5 的动态分派做铺垫。

- 类元数据进入方法区/元空间，保存字段描述、方法字节码、常量池；
- `new Order(...)` 在堆上分配对象，包含对象头、实例字段和引用；
- 栈帧中的 `order` 保存堆对象引用；
- 方法代码由类共享，`getOrderId()` 执行时隐式传入 `this` 引用；
- 构造器执行完之前对象不应泄露给其他线程（`this` 逃逸风险）。

## 四、核心知识

### 4.1 字段、方法与 static

```java
public class Counter {
    private static int total;                 // 静态字段属于类，所有对象共享
    private int count;                        // 实例字段属于对象

    public Counter() {
        total++;                              // 每次创建对象类变量自增
    }

    public void increment() {
        count++;                              // 修改当前对象实例字段
    }

    public int getCount() {
        return count;
    }

    public static int getTotal() {
        return total;
    }

    public static Counter create() {          // 静态工厂方法，命名比构造器表达力更强
        return new Counter();
    }
}
```

规则：

- 静态方法不能直接访问实例字段与 `this`；
- 静态字段是全局状态，测试难隔离、并发要加锁，业务代码优先少用；
- 工具方法可为静态（如 `Math.max`），有状态对象不要设计成静态；
- 常量用 `static final`，不可变对象字段用 `final`。

### 4.2 构造器与初始化顺序

```java
public class InitializeOrder {
    static {
        System.out.println("1 父类/本类静态初始化块只执行一次");
    }

    private final String id = "default";      // 字段初始值
    private final long amount;

    {
        System.out.println("2 实例初始化块");
    }

    public InitializeOrder(long amount) {
        System.out.println("3 构造器体");
        this.amount = amount;                 // 构造器最后设置最终字段
    }
}
```

完整顺序：

1. 父类静态字段与静态初始化块（首次使用类时一次）；
2. 子类静态字段与静态初始化块；
3. 创建对象时先执行父类实例初始化块、字段初始值与构造器；
4. 再执行子类实例初始化块、字段初始值与构造器。

注意：

- 构造器内不要调用可被重写的实例方法，子类字段尚未初始化；
- 不要在构造器里启动线程或注册监听器，`this` 可能提前逃逸；
- 多个构造器可链式调用 `this(...)`，或通过静态工厂方法控制创建逻辑。

### 4.3 访问控制与封装

| 修饰符 | 同类 | 同包 | 子类 | 其他包 |
|---|---|---|---|---|
| `private` | 是 | 否 | 否 | 否 |
| 默认（无修饰符） | 是 | 是 | 否 | 否 |
| `protected` | 是 | 是 | 是 | 否 |
| `public` | 是 | 是 | 是 | 是 |

封装要求：

- 字段默认 `private`，通过方法暴露受控访问；
- 不返回可变内部集合的引用，返回副本或不可变视图；
- setter 必须校验新值，不能退化成公开字段；
- 类尽量不可变：字段 `final`、对象创建后不修改，天然线程安全且易于推理。

```java
import java.util.List;

public class Order {
    private final List<String> items;

    public Order(List<String> items) {
        this.items = List.copyOf(items);      // 防御性复制，外部修改不影响内部
    }

    public List<String> getItems() {
        return items;                         // List.copyOf 返回不可变列表，安全暴露
    }
}
```

### 4.4 继承与方法重写

![继承与动态分派](./assets/02-Java面向对象/03-继承与方法重写.svg)

```java
public class BaseOrder {
    public String describe() {
        return "普通订单";
    }

    public final String safeCode() {          // final 方法不可被重写
        return "SAFE-" + code();
    }

    protected String code() {
        return "BASE";
    }
}

public class VipOrder extends BaseOrder {
    @Override                                  // 编译期检查：确实重写了父类方法
    public String describe() {
        return "VIP 订单";                      // 重写方法不能降低可见性
    }

    @Override
    protected String code() {
        return "VIP";
    }
}
```

调用：

```java
BaseOrder order = new VipOrder();             // 父类引用指向子类对象
System.out.println(order.describe());        // VipOrder.describe：动态分派
System.out.println(order.safeCode());        // 父类 final 方法调用 VipOrder.code()
```

重写规则：

- 方法名、参数列表必须相同，返回类型可协变；
- 不能降低访问权限，不能抛出更宽的受检异常；
- `private`、`static`、`final` 方法不能被重写（静态方法只能隐藏）；
- 用 `@Override` 注解让编译器检查拼写错误；
- 子类调用父类实现用 `super.method()`。

### 4.5 多态与动态分派

```java
PaymentChannel channel = new AlipayChannel();  					// 代码只依赖接口
PaymentResult result = channel.pay("ORD-1001", 19900);  // 运行时调用实际实现
```

![接口与多态](./assets/02-Java面向对象/04-接口与多态.svg)

- 多态的三个条件：继承/实现、方法重写、父类引用指向子类对象；
- 调用哪个实现由运行时对象类型决定，不由引用变量类型决定；
- 不要在父类引用上强转成具体子类，破坏抽象；确实需要时先 `instanceof`；
- Java 16+ 模式匹配 `if (obj instanceof VipOrder vip)` 可自动绑定变量，减少强转。

### 4.6 抽象类 vs 接口

| 特性 | 抽象类 | 接口 |
|---|---|---|
| 多重继承 | 只能单继承 | 可实现多个接口 |
| 字段 | 可以有实例字段、静态字段 | 只能是 `public static final` 常量 |
| 构造器 | 有 | 无 |
| 方法 | 抽象方法与具体方法 | 抽象方法、`default`、`static`、`private` 方法 |
| 关系语义 | “是什么” is-a | “能做什么” 能力契约 |
| 适用 | 模板方法、共享状态与实现 | 业务能力抽象、可替换策略 |

```java
public interface PaymentChannel {
    PaymentResult pay(String orderId, long amountCents);  // 接口方法隐式 public abstract

    default String name() {                              // 默认方法：接口提供默认行为
        return getClass().getSimpleName();
    }
}
```

选择原则：

- 面向行为扩展、策略替换优先接口；
- 接口默认方法只在确实需要复用逻辑且实现类不依赖状态时使用；
- 抽象类用于有公共状态和固定流程的模板；
- 不为了复用几行代码强行继承，优先组合。

### 4.7 Object 通用方法

```java
import java.util.Objects;

public class Money {
    private final long cents;

    public Money(long cents) {
        this.cents = cents;
    }

    @Override
    public boolean equals(Object other) {              // 比较内容，而不是引用地址
        if (this == other) return true;
        if (!(other instanceof Money money)) return false;
        return cents == money.cents;
    }

    @Override
    public int hashCode() {                             // equals 相等则 hashCode 必须相等
        return Objects.hash(cents);
    }

    @Override
    public String toString() {                          // 调试、日志输出可读
        return "Money{cents=" + cents + "}";
    }
}
```

规则：

- `equals` 满足自反、对称、传递、一致性与空值比较；
- 重写 `equals` 必须同时重写 `hashCode`，否则 `HashMap`/`HashSet` 查不到；
- `Objects.equals`、`Objects.hash` 可减少样板与空指针风险；
- 业务对象放入集合前尽量设计为不可变，避免修改后找不到。

### 4.8 内部类与枚举

```java
public class Outer {
    private int value = 10;

    class Inner {                            // 成员内部类：持有外部实例引用
        int read() {
            return value;
        }
    }

    static class Nested {                    // 静态嵌套类：不持有外部实例，优先使用
        int plus(int a, int b) {
            return a + b;
        }
    }
}
```

- 静态嵌套类比非静态内部类更安全，避免隐式外部引用导致内存泄漏；
- 局部类与匿名内部类适合一次性小逻辑，现代代码常用 lambda 替代单方法接口；
- 枚举用于有限状态与常量集合，自带 `name`、`ordinal`、`values`、`valueOf`；
- 枚举可带字段与构造器，但不要依赖 `ordinal()` 持久化（调整顺序会破坏数据）。

## 五、生产实践

### 5.1 组合优先于继承

![组合与不可变设计](./assets/02-Java面向对象/05-组合与不可变设计.svg)

```java
// 不推荐：通过继承复用价格计算，父类改动会破坏子类
public class DiscountOrder extends Order { }

// 推荐：组合一个可替换的折扣策略
public class CheckoutService {
    private final DiscountPolicy discountPolicy;

    public CheckoutService(DiscountPolicy discountPolicy) {
        this.discountPolicy = discountPolicy;
    }

    public long calculate(long amountCents) {
        return discountPolicy.apply(amountCents);
    }
}
```

- 继承表达 is-a，组合表达 has-a / uses-a；
- 子类必须能替换父类（里氏替换）；如果子类需要禁用父类方法或抛 `UnsupportedOperationException`，说明继承关系错误；
- 跨模块共享优先接口 + 组合，避免继承层级过深。

### 5.2 常见问题排查

| 现象 | 原因 | 首查 | 修正 |
|---|---|---|---|
| `NullPointerException` | 对象引用为 null 或自动拆箱空包装类 | 异常堆栈 | 判空、Optional、基本类型校验 |
| `ClassCastException` | 父类引用强转成错误子类 | `instanceof` | 避免强转，用接口约定 |
| `HashSet` 找不到对象 | 只重写 `equals` 没重写 `hashCode` | 类定义 | 同时重写并用 `Objects.hash` |
| 集合元素被意外修改 | getter 返回内部可变集合 | getter 实现 | `List.copyOf` 或不可变视图 |
| 构造器内出现空字段 | 调用可重写方法时子类字段未初始化 | 构造器调用链 | 构造器不调用可重写方法 |
| 修改父类导致子类异常 | 继承滥用、行为不兼容 | 继承树 | 改组合、抽接口 |
| 静态字段状态串数据 | 多实例共享全局状态 | 静态字段 | 改为实例字段或依赖注入 |
| 接口新增方法导致编译失败 | 未提供默认实现 | 接口实现类 | 新增 default 方法或升级调用方 |

### 5.3 编码检查清单

- [ ] 字段私有且不可变优先；
- [ ] 构造器完成不变量校验；
- [ ] 不在构造器中调用可重写方法或泄露 `this`；
- [ ] 重写方法带 `@Override`；
- [ ] 继承满足 is-a 与可替换；
- [ ] 接口职责单一，调用方依赖抽象；
- [ ] 可变集合不直接暴露；
- [ ] 重写 `equals` 同时重写 `hashCode`；
- [ ] 枚举不被 `ordinal` 持久化；
- [ ] 异常包含上下文并保留原因链。

## 六、最佳实践案例：可扩展支付渠道设计

### 6.1 背景与目标

订单系统需要支持支付宝、微信与测试渠道。原代码用 `if (channel.equals("alipay"))` 分支，新增渠道需要修改多处逻辑。目标是用接口与多态重构，新增渠道只增加实现类，不改订单服务。

### 6.2 项目目录

```text
payment-demo/
└── src/main/java/com/example/payment/
    ├── PaymentChannel.java      # 支付渠道接口
    ├── AlipayChannel.java       # 支付宝实现
    ├── WechatChannel.java       # 微信实现
    ├── MockChannel.java         # 测试渠道
    ├── PaymentResult.java       # 不可变结果记录
    ├── OrderService.java        # 订单支付服务，依赖接口
    └── Main.java                # 入口与演示
```

### 6.3 代码实现

![案例支付流程](./assets/02-Java面向对象/06-案例支付流程.svg)

```java
// PaymentResult.java
package com.example.payment;

public record PaymentResult(boolean success, String channel, String transactionId, String message) {
    public static PaymentResult ok(String channel, String txId) {
        return new PaymentResult(true, channel, txId, "success");
    }

    public static PaymentResult fail(String channel, String message) {
        return new PaymentResult(false, channel, null, message);
    }
}
```

```java
// PaymentChannel.java
package com.example.payment;

public interface PaymentChannel {
    String channelName();

    PaymentResult pay(String orderId, long amountCents);
}
```

```java
// AlipayChannel.java
package com.example.payment;

public class AlipayChannel implements PaymentChannel {
    @Override
    public String channelName() {
        return "alipay";
    }

    @Override
    public PaymentResult pay(String orderId, long amountCents) {
        if (amountCents <= 0) {
            return PaymentResult.fail(channelName(), "支付金额必须大于 0");
        }
        String txId = "ALI-" + orderId;       // 示例：实际调用第三方网关并校验签名
        return PaymentResult.ok(channelName(), txId);
    }
}
```

```java
// WechatChannel.java
package com.example.payment;

public class WechatChannel implements PaymentChannel {
    @Override
    public String channelName() {
        return "wechat";
    }

    @Override
    public PaymentResult pay(String orderId, long amountCents) {
        if (amountCents <= 0) {
            return PaymentResult.fail(channelName(), "支付金额必须大于 0");
        }
        return PaymentResult.ok(channelName(), "WX-" + orderId);
    }
}
```

```java
// MockChannel.java
package com.example.payment;

public class MockChannel implements PaymentChannel {
    @Override
    public String channelName() {
        return "mock";
    }

    @Override
    public PaymentResult pay(String orderId, long amountCents) {
        return PaymentResult.ok(channelName(), "MOCK-" + orderId);
    }
}
```

```java
// OrderService.java
package com.example.payment;

import java.util.Objects;

public class OrderService {
    private final PaymentChannel channel;     // 只依赖接口，不依赖具体实现

    public OrderService(PaymentChannel channel) {
        this.channel = Objects.requireNonNull(channel, "channel must not be null");
    }

    public PaymentResult checkout(String orderId, long amountCents) {
        if (orderId == null || orderId.isBlank()) {
            return PaymentResult.fail(channel.channelName(), "订单号不能为空");
        }
        return channel.pay(orderId, amountCents);  // 多态调用
    }
}
```

```java
// Main.java
package com.example.payment;

public class Main {
    public static void main(String[] args) {
        OrderService service = new OrderService(new AlipayChannel());
        PaymentResult result = service.checkout("ORD-1001", 19900);
        System.out.printf("channel=%s success=%s tx=%s message=%s%n",
                result.channel(), result.success(), result.transactionId(), result.message());

        OrderService mock = new OrderService(new MockChannel());
        System.out.println(mock.checkout("ORD-1002", 100).transactionId());
    }
}
```

### 6.4 编译运行与输出

```bash
javac -d out src/main/java/com/example/payment/*.java
java -cp out com.example.payment.Main
```

输出示例：

```text
channel=alipay success=true tx=ALI-ORD-1001 message=success
MOCK-ORD-1002
```

### 6.5 结果与复盘

| 检查项 | 重构前 | 重构后 |
|---|---|---|
| 新增渠道 | 修改 if/else 多处 | 新增实现类并注入 |
| 业务服务依赖 | 具体渠道字符串 | `PaymentChannel` 接口 |
| 单元测试 | 需启动真实渠道 | 注入 `MockChannel` |
| 结果对象 | 可变字段 | `record` 不可变结果 |
| 参数校验 | 分散 | 构造器与渠道方法内 |

**结论**：面向对象的关键不是“会写 class”，而是用封装维护对象不变量、用接口与多态隔离变化、用组合替代滥用继承。把这些原则落到可运行支付案例中，才能写出易扩展、可测试的业务代码。
