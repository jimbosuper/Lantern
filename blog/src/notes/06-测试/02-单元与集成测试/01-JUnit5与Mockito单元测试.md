---
title: "JUnit5与Mockito单元测试"
category: "06-测试"
---

# JUnit5与Mockito单元测试

> 这篇从单元测试的边界讲起，依次覆盖 JUnit 5 平台与生命周期、断言与 AssertJ、参数化与动态测试、标签与执行控制，再到 Mockito 的 mock、stub、verify、参数捕获、异常模拟与 BDD 风格，最后落到测试替身选择、可测试性设计、构建与 CI 集成、故障排查和一个订单优惠库存的完整单元测试案例。
>
> 学完能为 Java 21 + Spring Boot 3.5 的业务模块写出可重复、可读、可维护的单元测试，能判断什么时候该 mock、什么时候不该 mock，并能定位顺序依赖、mock 不生效、异步测试、私有方法难测与覆盖率误判等问题。

## 一、单元测试的边界与分工

![JUnit5与Mockito单元测试技术全景](./assets/01-JUnit5与Mockito单元测试/01-技术全景.svg)

核心判断：单元测试验证的是单个类或一小簇类的**决策逻辑与契约**——分支、边界、异常、状态迁移、与协作对象的交互——不验证 Spring 容器装配、SQL 方言、网络协议和序列化细节。一个测试如果需要启动数据库或连外部服务，它就不是单元测试，应该交给集成测试。

![一、单元测试的边界与分工](./assets/01-JUnit5与Mockito单元测试/02-一-单元测试的边界与分工.svg)

| 维度 | 单元测试负责 | 单元测试不负责 |
|---|---|---|
| 业务规则 | 折扣计算、金额舍入、状态迁移、校验分支 | 真实 SQL 执行结果、数据库约束 |
| 边界条件 | 空列表、零金额、阈值上下、重复调用 | 网络超时后的服务端真实行为 |
| 异常路径 | 协作方抛异常时本类如何降级或回滚 | 连接池耗尽、线程池拒绝策略 |
| 交互契约 | 是否按顺序调用端口、传了什么参数 | Spring 事务传播、AOP 代理是否生效 |

| 场景 | 放哪一层 | 原因 |
|---|---|---|
| `OrderService` 收到库存不足异常后把订单置为 `REJECTED` | 单元测试 | 纯分支逻辑，stub 抛异常即可 |
| `OrderRepository` 的 JPQL 在 MySQL 8.4 上能执行 | 集成测试 | 方言、索引、锁只有真实数据库能验证 |
| Flyway 脚本建出的唯一索引确实生效 | 集成测试 | 迁移脚本与数据库约束相关 |
| 调用库存 HTTP 服务超时后重试两次 | 集成测试 + WireMock | 超时、重试、JSON 序列化走真实客户端 |

边界原则：**被测类依赖的端口（接口）用替身，端口背后的真实实现（数据库、HTTP、消息队列）留给集成测试。** 单元测试里出现 `@SpringBootTest`、`DataSource` 或真实端口号，先问一句：这个用例在测业务逻辑，还是在测框架装配？

> 边界：单元测试不验证框架行为，也不替代契约测试与端到端测试。不要为了追覆盖率把 getter、Lombok 生成的 `equals/hashCode`、record 的规范构造器都写成测试；那是把测试数量当成绩。

## 二、环境与最小验证

> 版本基线（2026-11）：Java 21 LTS、Spring Boot 3.5.6、Maven 3.9.9、JUnit Jupiter 5.12.x、Mockito 5.x、AssertJ 3.27.x、Surefire 3.5.2、JaCoCo 0.8.12。JUnit 6 已发布并支持 Java 17+，但本主线跟随 Spring Boot BOM，不单独跨大版本升级。

Spring Boot 3.5 的 `spring-boot-starter-test` 已经带入 JUnit Jupiter、Mockito、AssertJ、Awaitility 等测试库，版本由 Boot BOM 管理；不要在业务 POM 里再手写 JUnit 或 Mockito 版本号。

### 2.1 Maven 依赖

```xml
<!-- pom.xml -->
<project xmlns="http://maven.apache.org/POM/4.0.0">
    <modelVersion>4.0.0</modelVersion>
    <parent>
        <groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-starter-parent</artifactId>
        <version>3.5.6</version>
        <relativePath/>
    </parent>
    <groupId>com.example</groupId>
    <artifactId>order-service</artifactId>
    <version>1.0.0</version>
    <properties><java.version>21</java.version></properties>
    <dependencies>
        <!-- 自带 JUnit Jupiter、Mockito、AssertJ、Awaitility，scope 必须是 test -->
        <dependency>
            <groupId>org.springframework.boot</groupId>
            <artifactId>spring-boot-starter-test</artifactId>
            <scope>test</scope>
        </dependency>
    </dependencies>
</project>
```

### 2.2 第一个测试与最小验证

```java
// src/main/java/com/example/order/domain/Money.java
package com.example.order.domain;
import java.math.BigDecimal;
import java.math.RoundingMode;
public record Money(BigDecimal amount) {
    public Money { amount = amount.setScale(2, RoundingMode.HALF_UP); }
    public static Money of(String value) { return new Money(new BigDecimal(value)); }
    public Money add(Money other) { return new Money(amount.add(other.amount)); }
}
```

```java
// src/test/java/com/example/order/domain/MoneyTest.java
package com.example.order.domain;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

@DisplayName("Money 金额模型")
class MoneyTest {
    @Test
    @DisplayName("0.10 加 0.20 等于 0.30，不出现二进制浮点误差")
    void addsWithoutBinaryRoundingError() {
        assertEquals("0.30", Money.of("0.10").add(Money.of("0.20")).amount().toString());
    }
    @Test
    void rejectsNullAmount() { assertThrows(NullPointerException.class, () -> new Money(null)); }
}
```

```bash
# 命令行（项目根目录）
mvn -v
mvn -B test -Dtest=MoneyTest
```

预期输出（节选，`mvn -v` 应显示 `Java version: 21.x`，时间为示例）：

```text
[INFO] Running com.example.order.domain.MoneyTest
[INFO] Tests run: 2, Failures: 0, Errors: 0, Skipped: 0, Time elapsed: 0.045 s -- in com.example.order.domain.MoneyTest
[INFO] Tests run: 2, Failures: 0, Errors: 0, Skipped: 0
[INFO] BUILD SUCCESS
```

Surefire 报告落在 `target/surefire-reports/`，`-Dtest=类名#方法名` 可只跑单个用例；类名需匹配 `*Test` 等默认规则，否则显示 `No tests to run`。

> 边界：`spring-boot-starter-test` 的 scope 必须是 `test`，否则测试依赖会打进生产 jar；它已经传递引入 `mockito-core` 与 `mockito-junit-jupiter`，不要只引前者而漏掉 JUnit 5 扩展。其他语言的最小验证分别是 `pytest -q`（pytest）、`go test ./...`（Go testing）、`cargo test`（Rust 内置框架），概念一致。

## 三、JUnit 5 平台结构、生命周期与执行控制

JUnit 5 不是单个 jar，而是三层结构：**Jupiter** 是编程 API（注解、断言、扩展），**Platform** 是执行引擎（发现、调度、报告），**Vintage** 用于兼容 JUnit 4 测试。Surefire、IDEA、Gradle 都通过 Platform Launcher 启动测试，所以同一份测试在 IDE 和 CI 上行为一致。

![三、JUnit 5 平台结构、生命周期与执行控制](./assets/01-JUnit5与Mockito单元测试/03-三-JUnit-5-平台结构-生命周期与.svg)

### 3.1 生命周期与实例模型

| 注解 | 执行时机 | 约束 |
|---|---|---|
| `@BeforeAll` | 类中所有测试之前，只一次 | 默认必须是 `static` 方法；`PER_CLASS` 下可为实例方法 |
| `@BeforeEach` | 每个测试方法之前 | 每个测试方法拿到的都是新实例 |
| `@Test` | 测试方法 | 不能被 `private` 修饰 |
| `@AfterEach` | 每个测试方法之后，即使失败也执行 | 用来释放线程池、关闭资源 |
| `@AfterAll` | 类中所有测试之后，只一次 | 默认必须是 `static` 方法 |

JUnit 5 默认 `@TestInstance(Lifecycle.PER_METHOD)`：每个测试方法都新建测试类实例，从根上阻止实例字段在方法间串数据；**能跨测试残留的只剩 `static` 字段、系统属性和外部资源**。`@TestInstance(PER_CLASS)` 允许共享实例和实例级 `@BeforeAll`，代价是必须自己在 `@BeforeEach` 重置状态。

### 3.2 标签、嵌套与执行控制

```java
// src/test/java/com/example/order/domain/CouponTaggingTest.java
package com.example.order.domain;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import java.math.BigDecimal;
import static org.assertj.core.api.Assertions.assertThat;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

@Tag("unit")
class CouponTaggingTest {
    @Nested
    @DisplayName("有门槛券 VIP20")
    class VipCoupon {
        @Test
        void belowThreshold() {
            assertThat(new CouponDiscountPolicy().discountFor(new BigDecimal("199.99"), "VIP20"))
                    .isEqualByComparingTo("0.00");
        }
        @Test @Tag("slow") @Disabled("需求已变更，等待产品确认新门槛")
        void legacyRule() {}
    }
    @Test @EnabledIfEnvironmentVariable(named = "CI", matches = "true")
    void onlyOnCi() { assumeTrue(Runtime.getRuntime().availableProcessors() >= 2, "单核跳过"); }
}
```

| 目的 | 写法 | 结果 |
|---|---|---|
| 只跑单元测试 | `mvn -B test -Dgroups=unit` | 只执行 `@Tag("unit")` 的用例 |
| 排除慢测试 | `mvn -B test -DexcludedGroups=slow` | 跳过 `@Tag("slow")` |
| 只跑嵌套类的某方法 | `-Dtest='CouponTaggingTest$VipCoupon#belowThreshold'` | 嵌套类用 `$` 连接 |
| 条件执行与假设 | `@EnabledIfEnvironmentVariable` / `assumeTrue` | 不满足时标记 skipped |
| 固定方法顺序 | `@TestMethodOrder(MethodOrderer.OrderAnnotation.class)` | 仅排查顺序依赖时临时使用 |

> 边界：`PER_CLASS` 只在测试类需要持有不可重入的昂贵资源（共享线程池、嵌入式容器）时使用；`@TestMethodOrder` 是诊断工具不是设计手段，测试之间不存在先后依赖是底线。发现必须靠顺序才能过，先查共享 `static` 状态、数据库残留和时钟。

## 四、断言、AssertJ 与测试可读性

JUnit Jupiter 自带的 `Assertions` 适合简单等值、真值和异常断言；涉及集合、对象图、递归比较和流式描述时，AssertJ 的可读性和失败信息更好。两者可以共存，同一个类里保持一种主风格。

| 场景 | 推荐写法 | 说明 |
|---|---|---|
| 两个值相等 | `assertEquals(expected, actual, "订单应付金额")` | 失败消息用字符串或 `Supplier<String>`，避免每次拼接 |
| 多字段同时校验 | `assertAll(...)` | 一次报告全部失败字段 |
| 抛异常 | `assertThrows(UnknownCouponException.class, () -> ...)` | 返回异常对象，可继续断言消息；AssertJ 用 `assertThatThrownBy(...).hasMessageContaining(...)` |
| 高精度数 | `assertThat(actual).isEqualByComparingTo("90.00")` | `BigDecimal` 用 `compareTo`，不要用 `equals` 比 scale |
| 集合内容与顺序 | `assertThat(list).extracting(OrderItem::sku).containsExactly(...)` | 不要只断言 `size()` |
| 超时与软断言 | `assertTimeout(...)` / `SoftAssertions.assertSoftly(...)` | 超时默认同线程执行；`assertTimeoutPreemptively` 会另起线程 |

```java
// src/test/java/com/example/order/domain/AssertionStyleTest.java
package com.example.order.domain;
import org.junit.jupiter.api.Test;
import java.math.BigDecimal;
import java.time.Instant;
import java.util.List;
import static org.assertj.core.api.Assertions.*;
import static org.assertj.core.api.SoftAssertions.assertSoftly;
import static org.junit.jupiter.api.Assertions.*;

class AssertionStyleTest {
    private final List<OrderItem> items = List.of(
            new OrderItem("SKU-1", 2, new BigDecimal("50.00")),
            new OrderItem("SKU-2", 1, new BigDecimal("9.90")));
    private Order order(String coupon) {
        return Order.create("order-1", "cust-1", items, coupon,
                new CouponDiscountPolicy(), Instant.parse("2026-11-20T08:00:00Z"));
    }
    @Test
    void junitAndAssertJStyles() {
        Order order = order("WELCOME10");
        assertAll(
                () -> assertEquals("order-1", order.id()),
                () -> assertEquals(0, order.payable().compareTo(new BigDecimal("98.91"))));
        assertThat(items).extracting(OrderItem::sku, OrderItem::quantity, OrderItem::subtotal)
                .containsExactly(tuple("SKU-1", 2, new BigDecimal("100.00")),
                        tuple("SKU-2", 1, new BigDecimal("9.90")));
        assertSoftly(softly -> softly.assertThat(order(null).discount()).isEqualByComparingTo("0.00"));
        assertThatThrownBy(() -> new CouponDiscountPolicy().discountFor(BigDecimal.TEN, "NOPE"))
                .isInstanceOf(UnknownCouponException.class).hasMessageContaining("NOPE");
    }
}
```

> 边界：`assertTimeoutPreemptively` 在另一个线程执行被测代码，会绕过 Spring 事务与 ThreadLocal，也可能留下未清理的线程，有副作用的代码不要用它。失败消息里不要拼接密钥、完整请求体或用户隐私数据，CI 日志多人可见。

## 五、参数化测试、动态测试与测试数据

### 5.1 参数化测试

| 来源注解 | 适用场景 | 示例 |
|---|---|---|
| `@ValueSource` | 一组简单值：字符串、整数、枚举 | `@ValueSource(strings = {"A", "B"})` |
| `@CsvSource` | 多列内联表格，最常用 | `@CsvSource({"100.00, WELCOME10, 10.00"})` |
| `@CsvFileSource` | 大量用例放 CSV 资源文件 | `@CsvFileSource(resources = "/coupons.csv", numLinesToSkip = 1)` |
| `@MethodSource` | 复杂对象、`Arguments.of(...)` | 返回 `Stream<Arguments>` 的静态方法 |
| `@NullAndEmptySource` | 空值与空串边界 | 与 `@ValueSource` 组合 |

```java
// src/test/java/com/example/order/domain/DiscountParameterizedTest.java
package com.example.order.domain;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.*;
import java.math.BigDecimal;
import java.util.stream.Stream;
import static org.assertj.core.api.Assertions.*;

class DiscountParameterizedTest {
    private final CouponDiscountPolicy policy = new CouponDiscountPolicy();

    @ParameterizedTest(name = "[{index}] 小计 {0} 用 {1} 应减 {2}")
    @CsvSource({"100.00, WELCOME10, 10.00", "333.33, VIP20, 66.67",
            "200.00, VIP20, 40.00", "100.00, VIP20, 0.00"})
    void csvDrivenDiscount(String subtotal, String code, String expected) {
        assertThat(policy.discountFor(new BigDecimal(subtotal), code)).isEqualByComparingTo(expected);
    }
    @ParameterizedTest
    @MethodSource("couponCombinations")
    void discountStaysWithinBounds(BigDecimal subtotal, String code) {
        assertThat(policy.discountFor(subtotal, code)).isBetween(BigDecimal.ZERO, subtotal);
    }
    static Stream<Arguments> couponCombinations() {
        return Stream.of(Arguments.of(new BigDecimal("0.01"), "WELCOME10"),
                Arguments.of(new BigDecimal("199.99"), "VIP20"), Arguments.of(new BigDecimal("99999.99"), "VIP20"));
    }
    @ParameterizedTest @NullAndEmptySource @ValueSource(strings = {"   "})
    void blankCouponMeansNoDiscount(String code) {
        assertThat(policy.discountFor(new BigDecimal("88.00"), code)).isEqualByComparingTo("0.00");
    }
    @ParameterizedTest @ValueSource(strings = {"NOT-EXIST", "WELCOME100", "VIP"})
    void unknownCouponFails(String code) {
        assertThatThrownBy(() -> policy.discountFor(new BigDecimal("100.00"), code))
                .isInstanceOf(UnknownCouponException.class);
    }
}
```

常见坑：参数个数与 `@CsvSource` 列数不一致会报 `ParameterResolutionException`；`@MethodSource` 方法在默认生命周期下必须 `static`。

### 5.2 动态测试与测试数据

当用例集合在运行时才能确定（读取规则表、遍历枚举组合），用 `@TestFactory` 生成 `DynamicTest`；每个动态测试单独出现在报告里，失败时能直接定位到输入组合。

```java
// src/test/java/com/example/order/domain/DynamicInvariantTest.java
package com.example.order.domain;
import org.junit.jupiter.api.DynamicTest;
import org.junit.jupiter.api.TestFactory;
import java.math.BigDecimal;
import java.util.List;
import java.util.stream.Stream;
import static org.assertj.core.api.Assertions.assertThat;

class DynamicInvariantTest {
    @TestFactory
    Stream<DynamicTest> payableNeverNegative() {
        CouponDiscountPolicy policy = new CouponDiscountPolicy();
        List<BigDecimal> amounts = List.of(new BigDecimal("0.01"), new BigDecimal("9.99"),
                new BigDecimal("199.99"), new BigDecimal("200.00"));
        List<String> coupons = List.of("WELCOME10", "VIP20");
        return amounts.stream().flatMap(amount -> coupons.stream()
                .map(code -> DynamicTest.dynamicTest(amount + " + " + code, () -> {
                    BigDecimal discount = policy.discountFor(amount, code);
                    assertThat(discount).isGreaterThanOrEqualTo(BigDecimal.ZERO);
                    assertThat(amount.subtract(discount)).isGreaterThanOrEqualTo(BigDecimal.ZERO);
                })));
    }
}
```

测试数据用构造器（Test Data Builder）集中管理默认值，避免在几十个测试里重复 `new` 长参数对象：`src/test/java/com/example/order/support/OrderItemBuilder.java` 提供固定默认值 `sku="SKU-DEFAULT"`、`quantity=1`、`unitPrice=10.00` 与 `anItem().withSku("SKU-1").withQuantity(2).build()` 链式接口；构造器本身不写测试，测试只断言 `build()` 产出的对象。

> 边界：构造器默认值必须固定、可预测，不要做成隐藏随机值的数据工厂；同一个测试里的输入与期望要能一眼对上。参数化测试的 CSV 资源文件放在 `src/test/resources` 并随代码评审，不要从生产配置动态拉取。`@TestFactory` 方法本身只被 `@BeforeEach` 执行一次，不能假设每个动态测试都重新初始化。

## 六、Mockito：mock、stub、verify 与参数捕获

核心判断：Mockito 用来**隔离外部协作者**，并验证被测对象与协作者之间的**交互契约**。它不验证真实实现，也不该用来 mock 值对象、集合或实体类。`mockito-junit-jupiter` 通过 `MockitoExtension` 管理 mock 的创建与重置；Mockito 5 默认使用 inline mock maker，能 mock `final` 类，但“能 mock”不代表“该 mock”。

| 写法 | 用途 | 注意 |
|---|---|---|
| `@Mock` + `@ExtendWith(MockitoExtension.class)` | 声明式创建，测试结束自动重置 | 需要 JUnit 5 扩展；手动 `mock(X.class)` 适合少量依赖 |
| `@InjectMocks` | 把 mock 注入被测类 | 优先构造器注入；字段注入易漏、难排查 |
| `@Captor` | 声明参数捕获器 | 配合 `captor.capture()` |
| `@Spy` | 真实对象加记录能力 | 只用于遗留代码，尽量减少 |

协作端口定义在 `com.example.order.port` 包：`InventoryPort.reserve(orderId, items)`、`PaymentPort.charge(PaymentRequest)`，配合 record `PaymentRequest(orderId, amount, idempotencyKey)` 与 `PaymentReceipt(transactionId)`。

```java
// src/test/java/com/example/order/service/MockitoBasicsTest.java
package com.example.order.service;
import com.example.order.domain.OrderItem;
import com.example.order.port.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.*;
import org.mockito.junit.jupiter.MockitoExtension;
import java.math.BigDecimal;
import java.util.List;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.BDDMockito.*;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
class MockitoBasicsTest {
    @Mock InventoryPort inventoryPort;
    @Mock PaymentPort paymentPort;
    @Captor ArgumentCaptor<PaymentRequest> paymentCaptor;

    @Test
    void stubsReturnValueAndCapturesArgument() {
        given(paymentPort.charge(any())).willReturn(new PaymentReceipt("tx-1"));
        paymentPort.charge(new PaymentRequest("order-1", new BigDecimal("90.00"), "pay-order-1"));
        verify(paymentPort, times(1)).charge(paymentCaptor.capture());
        assertThat(paymentCaptor.getValue().amount()).isEqualByComparingTo("90.00");
        verifyNoMoreInteractions(paymentPort);
    }

    @Test
    void simulatesFailuresAndSpy() {
        willThrow(new InventoryUnavailableException("timeout"))
                .given(inventoryPort).reserve(anyString(), anyList());
        assertThatThrownBy(() -> inventoryPort.reserve("order-1", List.of()))
                .isInstanceOf(InventoryUnavailableException.class).hasMessage("timeout");

        PaymentPort spyPort = spy(new PaymentPort() {
            @Override public PaymentReceipt charge(PaymentRequest request) {
                return new PaymentReceipt("real-tx");
            }
        });
        doThrow(new IllegalStateException("declined")).when(spyPort).charge(
                argThat(req -> req.amount().compareTo(new BigDecimal("999.00")) == 0));
        assertThat(spyPort.charge(new PaymentRequest("order-1", BigDecimal.TEN, "k")).transactionId())
                .isEqualTo("real-tx");
        assertThatThrownBy(() -> spyPort.charge(new PaymentRequest("order-1", new BigDecimal("999.00"), "k")))
                .isInstanceOf(IllegalStateException.class);
    }

    @Test
    void matchersOrderAndNoInteraction() {
        given(paymentPort.charge(argThat(req -> req.amount().compareTo(new BigDecimal("90.00")) == 0)))
                .willReturn(new PaymentReceipt("tx-2"));
        inventoryPort.reserve("order-1", List.of(new OrderItem("SKU-1", 1, new BigDecimal("10.00"))));
        paymentPort.charge(new PaymentRequest("order-1", new BigDecimal("90.00"), "pay-order-1"));
        InOrder flow = inOrder(inventoryPort, paymentPort);
        flow.verify(inventoryPort).reserve(anyString(), anyList());
        flow.verify(paymentPort).charge(any());
        verify(paymentPort, never()).charge(argThat(req -> req.amount().signum() < 0));
        verifyNoInteractions(mock(PaymentPort.class));
    }
}
```

| 方法 | 作用 | 典型用途 |
|---|---|---|
| `verify(mock).method(args)` | 默认校验恰好一次 | 确认某协作方被调用 |
| `verify(mock, times(n))` / `never()` | 恰好 n 次 / 从未调用 | 重试次数、异常分支不触发支付 |
| `verify(mock, timeout(500))` / `inOrder(a, b).verify(...)` | 时限内等待调用 / 按相对顺序校验 | 异步任务、先扣库存后支付 |
| `verifyNoInteractions(mock)` / `verifyNoMoreInteractions(mock)` | 完全没有调用 / 除已校验外无其他调用 | 短路分支、严格校验交互面 |
| `ArgumentCaptor.capture()` | 捕获入参后断言 | 校验请求金额、幂等键 |

BDD（Behavior-Driven Development）风格用 `org.mockito.BDDMockito` 把 stub 写成 `given(paymentPort.charge(any())).willReturn(new PaymentReceipt("tx-10"))`，把校验写成 `then(paymentPort).should().charge(captor.capture())`，把异常写成 `willThrow(new IllegalStateException("gateway down")).given(paymentPort).charge(any())`；零交互校验对应 `then(inventoryPort).shouldHaveNoInteractions()`。上面 `MockitoBasicsTest` 已经在用这套 API，它和经典 `when/then` 是同一套实现，团队统一风格即可。

> 边界：`when(mock.method(args))` 会真实调用一次 mock 方法并记录一次调用，对 spy 或带副作用的真实方法不要用 `when`，改用 `doReturn/doThrow(...).when(spy)`。`thenThrow` 模拟检查异常时，异常必须是方法声明允许抛出的类型，否则运行时抛 `MockitoException: Checked exception is invalid for this method`。混用原始参数与匹配器会抛 `InvalidUseOfMatchersException`，要么全用匹配器，要么全用具体值。

## 七、测试替身选择与严格度

测试替身（Test Double）不止 mock 一种。选错替身，测试会变得既慢又脆，或者明明过了却什么都没验证。

![七、测试替身选择与严格度](./assets/01-JUnit5与Mockito单元测试/04-七-测试替身选择与严格度.svg)

| 替身 | 定义 | 适合验证 | 不该用来 |
|---|---|---|---|
| Dummy | 只占位，不会被真正使用 | 填充必须传但无关的参数 | 任何断言 |
| Stub | 对调用返回预设值或抛预设异常 | 被测类的输出、状态迁移 | 校验调用次数 |
| Spy | 包住真实对象，可选择性 stub | 遗留代码局部替换 | 新代码的常规依赖 |
| Mock | 记录调用，支持 verify | 边界交互契约（次数、参数） | 值对象、实体、集合 |
| Fake | 有真实行为的轻量实现，如内存仓库 | 需要读回状态、行为模型 | 验证协议细节 |

选型规则：**优先断言状态，其次断言交互**——能通过返回值或对象状态确定的，用 stub 或 fake；只有“是否调用、几次、参数是什么”本身是业务要求时才用 `verify`。不要 mock 值对象和实体；外部库类型不要直接 mock，先用适配器包成自己的端口。需要读回写入的数据时优先 fake，例如 `src/test/java/com/example/order/support/InMemoryOrderRepository.java` 用 `LinkedHashMap<String, Order>` 实现 `save` 与 `findById`，测试可以 `save` 后直接 `findById` 断言订单状态迁移，而不是只 `verify(save)`。

严格度决定 Mockito 对“多余 stub”“参数漂移”“未使用 stub”的容忍程度：

| 严格度 | 行为 | 何时使用 |
|---|---|---|
| `STRICT_STUBS`（`MockitoExtension` 默认） | 未使用 stub 报 `UnnecessaryStubbingException`；用不同参数调用被 stub 方法报 `PotentialStubbingProblem` | 绝大多数单元测试 |
| `LENIENT` / `lenient()` | 不检查未使用 stub 与参数漂移 | 共享 `@BeforeEach` fixture 覆盖多个分支时，仅对单条 stub 放宽更精确 |
| `@MockitoSettings(strictness = Strictness.LENIENT)` | 整类放宽 | 遗留测试迁移期，需登记技术债 |

严格模式是朋友：`UnnecessaryStubbingException` 往往说明用例走错了分支、断言没写到，或者某个 stub 根本不再需要。处理方式优先是删除多余 stub 或修正分支，而不是整类改成 `LENIENT`。

> 边界：`@Spy` 会执行真实方法，真实方法里若又有 `new` 出来的外部依赖或静态调用，spy 会把它们一起带进测试；遇到这种情况先改设计。`@MockitoBean`（Spring 6.2 / Boot 3.4+）会启动 Spring 上下文，属于切片测试工具，不要用在纯单元测试里。

## 八、可测试性设计

核心判断：**可测试性是设计出来的，不是测试框架变出来的。** 当代码直接读取当前时间、生成随机 ID、在方法里 `new` HTTP 客户端或访问静态单例时，外部世界就“焊死”在业务逻辑里，任何测试都只能靠真实环境或反射硬撬。

### 8.1 隐藏依赖与替换方式

| 隐藏依赖 | 难测写法 | 可测写法 | 收益 |
|---|---|---|---|
| 当前时间 | 方法内 `Instant.now()`、`LocalDate.now()` | 构造器注入 `java.time.Clock` | 固定时间，月末、跨年、过期边界可测 |
| 时区/语言 | 隐式 `ZoneId.systemDefault()`、`Locale.getDefault()` | 显式传入 `ZoneId`、`Locale` | 开发机与 CI 结果一致 |
| 随机数与 ID | `UUID.randomUUID()`、`new Random()` | 注入 `IdGenerator` 或 `RandomGenerator` | 结果可预测，幂等键可断言 |
| 外部服务 | 方法内 `new RestClient.create()`、静态工具类 | 定义端口接口，构造器注入实现 | 超时、5xx、异常可用替身模拟 |
| 全局状态 | 单例 `XxxHolder.getInstance()`、静态缓存 | 依赖注入 + 实例字段 | 测试之间互不污染，可并行 |
| 框架耦合 | 业务类直接注入 `HttpServletRequest`、`SecurityContext` | 先转为方法参数或领域对象 | 纯单元测试无需启动 Web 容器 |

### 8.2 时钟、ID 与端口注入

ID 生成器是一个单方法接口 `public interface IdGenerator { String nextId(); }`，放在 `service` 包；生产实现返回 `"order-" + UUID.randomUUID()`，测试传入 `() -> "order-1001"`。

```java
// src/main/java/com/example/order/service/OrderService.java
package com.example.order.service;
import com.example.order.domain.*;
import com.example.order.port.*;
import java.time.Clock;
import java.util.List;

public class OrderService {
    private final OrderRepository orderRepository;
    private final DiscountPolicy discountPolicy;
    private final InventoryPort inventoryPort;
    private final PaymentPort paymentPort;
    private final Clock clock;
    private final IdGenerator idGenerator;

    public OrderService(OrderRepository orderRepository, DiscountPolicy discountPolicy,
                        InventoryPort inventoryPort, PaymentPort paymentPort,
                        Clock clock, IdGenerator idGenerator) {
        this.orderRepository = orderRepository;
        this.discountPolicy = discountPolicy;
        this.inventoryPort = inventoryPort;
        this.paymentPort = paymentPort;
        this.clock = clock;
        this.idGenerator = idGenerator;
    }

    public Order createOrder(String customerId, List<OrderItem> items, String couponCode) {
        Order order = Order.create(idGenerator.nextId(), customerId, items,
                couponCode, discountPolicy, clock.instant());
        orderRepository.save(order);

        try {
            inventoryPort.reserve(order.id(), order.items());
        } catch (InsufficientStockException e) {
            order.reject();
            return orderRepository.save(order);
        } catch (InventoryUnavailableException e) {
            order.markInventoryFailed();
            return orderRepository.save(order);
        }

        try {
            PaymentReceipt receipt = paymentPort.charge(
                    new PaymentRequest(order.id(), order.payable(), "pay-" + order.id()));
            order.confirm(receipt.transactionId());
        } catch (PaymentDeclinedException e) {
            order.markPaymentFailed();
        }
        return orderRepository.save(order);
    }
}
```

生产装配处注入真实实现，测试里注入替身；不要在业务类里 `new` 实现类：

```java
// src/main/java/com/example/order/config/OrderConfiguration.java（核心片段）
@Configuration
public class OrderConfiguration {
    @Bean Clock clock() { return Clock.systemUTC(); }
    @Bean IdGenerator idGenerator() { return () -> "order-" + UUID.randomUUID(); }
    @Bean DiscountPolicy discountPolicy() { return new CouponDiscountPolicy(); }
}
```

`InventoryPort`、`PaymentPort` 由适配器模块提供 Bean，`OrderService` 只依赖接口；测试里不启动这个配置类，直接 `new OrderService(...)` 传入替身。

> 边界：注入 `Clock` 不等于每个类都要加一个 `Clock` 参数，只有涉及“现在”的业务判断（过期、超时、账期、创建时间）才需要；纯计算类不要塞无关依赖。构造器参数超过 5 个时，先审视该类是否职责过多。

## 九、构建与 CI 集成

| 插件 | 绑定阶段 | 默认匹配 | 职责 |
|---|---|---|---|
| `maven-surefire-plugin` | `test` | `*Test`、`Test*`、`*Tests`、`*TestCase` | 单元测试，失败即停 |
| `maven-failsafe-plugin` | `integration-test` / `verify` | `*IT`、`IT*`、`*ITCase` | 集成测试，`mvn verify` 时执行 |
| `jacoco-maven-plugin` | `prepare-agent` / `report` / `check` | 全部测试 | 覆盖率报告与门禁 |

```xml
<!-- pom.xml（build/plugins 片段，续 2.1 的 POM） -->
<plugin>
    <groupId>org.apache.maven.plugins</groupId>
    <artifactId>maven-surefire-plugin</artifactId>
    <version>3.5.2</version>
    <configuration><excludedGroups>integration</excludedGroups></configuration>
</plugin>
<plugin>
    <groupId>org.jacoco</groupId>
    <artifactId>jacoco-maven-plugin</artifactId>
    <version>0.8.12</version>
    <executions>
        <execution>
            <id>prepare-agent</id>
            <goals><goal>prepare-agent</goal></goals>
        </execution>
        <execution>
            <id>report</id><phase>verify</phase>
            <goals><goal>report</goal></goals>
        </execution>
        <execution>
            <id>check</id><phase>verify</phase>
            <goals><goal>check</goal></goals>
            <configuration><rules><rule><element>BUNDLE</element><limits>
                <limit><counter>LINE</counter><value>COVEREDRATIO</value><minimum>0.80</minimum></limit>
                <limit><counter>BRANCH</counter><value>COVEREDRATIO</value><minimum>0.70</minimum></limit>
            </limits></rule></rules></configuration>
        </execution>
    </executions>
</plugin>
```

需要并行时在 `src/test/resources/junit-platform.properties` 设置 `junit.jupiter.execution.parallel.enabled=true`、`mode.default=concurrent`、`mode.classes.default=concurrent`、`config.strategy=fixed`、`config.fixed.parallelism=4`；并行前先确认测试里没有可变的 `static` 字段、共享临时文件、固定端口，有这类资源时用 `@ResourceLock` 或 `@Execution(SAME_THREAD)` 局部降级。

| 命令 | 跑什么 | 预期结尾 |
|---|---|---|
| `mvn -B test` | 单元测试（排除 `integration` 标签） | `Tests run: N, Failures: 0, Errors: 0, Skipped: 0` 与 `BUILD SUCCESS` |
| `mvn -B test -Dtest='*ServiceTest'` | 按类名模式过滤 | 只出现匹配类的 Running 行 |
| `mvn -B verify` | 单元测试 + 集成测试 + JaCoCo 门禁 | `BUILD SUCCESS`，报告在 `target/site/jacoco/index.html` |

CI 以 GitHub Actions 为例，统一用 `mvn -B -ntp verify` 执行门禁，并把测试与覆盖率报告作为 artifact 上传：

```yaml
# .github/workflows/ci.yml
name: ci
on: [push, pull_request]
jobs:
  unit-test:
    runs-on: ubuntu-24.04
    timeout-minutes: 15
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-java@v4
        with: {distribution: temurin, java-version: '21', cache: maven}
      - run: mvn -B -ntp verify   # 单元测试 + 覆盖率门禁
      - if: always()
        uses: actions/upload-artifact@v4
        with: {name: test-reports, path: "target/surefire-reports/\ntarget/site/jacoco/"}
```

同一套能力在其他语言的对应物：

| 能力 | Java 主线 | Python pytest | Go testing | Rust cargo test |
|---|---|---|---|---|
| 跑全部测试 | `mvn -B test` | `pytest -q` | `go test ./...` | `cargo test` |
| 只跑一类 | `-Dtest=...` / `-Dgroups=...` | `-k expr` / `-m marker` | `-run` / build tag | 测试名过滤 / feature |
| 替身与覆盖率 | Mockito / JaCoCo | `pytest-mock` / `pytest --cov` | `testify/mock` / `go test -cover` | `mockall` / `cargo llvm-cov` |

> 边界：覆盖率门禁按模块设置合理阈值（新代码 80% 行覆盖、70% 分支覆盖是常见起点），不要设 100% 逼出无意义断言。`BUNDLE` 级统计会包含配置类与生成代码，应在 JaCoCo 配置里用 `excludes` 排除 `**/dto/**`、`**/config/**`、`**/*Application.class`，并在评审里说明排除理由。

## 十、常见故障排查

| 现象 | 原因 | 第一条检查 |
|---|---|---|
| 单个跑通过，整套跑失败 | 测试间共享 `static` 状态、外部文件或未重置的 mock | 单独跑 `mvn -B test -Dtest=失败类`，再跑全量对比 |
| `NullPointerException` 发生在 mock 调用处 | stub 没命中，mock 返回了默认值 `null` | 核对 stub 的参数匹配器与实际调用参数 |
| `InvalidUseOfMatchersException` | 方法参数里混用了原始值与匹配器 | 看报错行，全部统一为 `any()/eq()/argThat()` |
| `UnnecessaryStubbingException` | stub 写了但该分支没有执行到 | 删除多余 stub，或核对用例是否走对分支 |
| `PotentialStubbingProblem` | 严格模式下用未预设参数调用了已 stub 方法 | 对比 stub 参数与实际调用参数 |
| 测试数为 0 或类没执行 | 类名不符 `*Test`、方法是 `private`、`@Test` 导错包 | `mvn -B test -Dtest=类名` 并检查 import |
| 异步测试偶发失败 | `Thread.sleep` 时间不够、线程池没关、共享 Executor | 搜测试中的 `sleep` 与 `new Thread`，改 Awaitility |
| 覆盖率很高但线上仍漏 bug | 断言太弱、只验证调用、生成代码计入 | 打开 JaCoCo HTML 报告逐行看断言是否有效 |
| 只想测私有方法，于是改成 public | 设计边界不清，私有逻辑被放大成公共 API | 抽成包级类或独立协作类，通过公开行为测试 |
| 本机过、CI 挂 | 时区/默认 Locale 不一致、依赖本机文件或网络 | 固定 `Clock`、显式 `ZoneId/Locale`，检查路径与环境变量 |

### 10.1 测试顺序依赖

症状：`mvn test -Dtest=OrderServiceTest` 通过，整套失败，报错指向“期望 `PENDING` 实际 `CONFIRMED`”这类状态不对。多数原因不是执行顺序随机，而是某个测试修改了 `static` 集合、系统属性、单例缓存或外部数据库，下一个测试看到了脏数据。排查时先单独跑失败类确认能过，再用 `-Dtest=A,B` 两个类一起跑缩小污染源，然后搜测试与被测代码里的 `static` 可变字段、`System.setProperty`、临时文件路径以及未关闭的资源。修复方式是把状态收回实例字段、每个测试在 `@BeforeEach` 重建 fixture、外部资源用 `@TempDir` 或独立命名空间；不要用 `@TestMethodOrder` 固定顺序掩盖问题。

### 10.2 mock 不生效

常见四种情况：mock 没有真正注入被测类（手工 `new` 了真实实现）；被测方法内部又 `new` 了一个协作对象；stub 参数不匹配返回 `null` 或走了默认空实现；被测方法边界与预想不同（静态、私有调用）。先看测试代码里被测对象的构造方式，再核对 `verify` 是否报 “Wanted but not invoked”。被测类如果连构造器注入都不支持，应回到第八节改造设计，而不是加反射字段注入。

### 10.3 异步测试

不要用 `Thread.sleep(500)` 等待异步结果——机器慢就失败，机器快就浪费。首选 Awaitility（`starter-test` 已包含）：`await().atMost(Duration.ofSeconds(2)).pollInterval(Duration.ofMillis(20)).untilTrue(done)`；或者 Mockito 的 `verify(notificationPort, timeout(1000)).sent(any())`。测试类里 `@AfterEach void shutdown() { pool.shutdownNow(); }` 关闭自己创建的线程池，不要共用静态 Executor。

如果异步任务依赖 Spring 事务，要特别注意“测试线程看不到未提交事务的数据”：`@Transactional` 测试方法里开出的线程用的是另一个连接。这类用例应移出 `@Transactional`，用真实提交 + 清理脚本，或放到集成测试。

### 10.4 私有方法

私有方法不该被测试直接调用。按优先级处理：私有方法包含独立业务规则时，抽成包级可见的类（如 `CouponDiscountPolicy`）单独测试；只是流程的一部分时，通过公开方法的输入输出与协作方交互来覆盖。反射调用（`ReflectionTestUtils.invokeMethod`）只作为遗留代码的临时手段，一旦重构就会碎。

### 10.5 覆盖率误判

JaCoCo 的行覆盖率只说明“这行字节码被执行过”，不说明断言验证了结果。典型误判：只调用方法不写断言；异常分支只 `assertThrows` 却没验证异常后的状态；Lombok/record 生成方法、配置类把总覆盖率抬高；分支只覆盖了 true 分支。检查方法是在 `target/site/jacoco/` 打开类报告逐行看，重点看分支覆盖率与未覆盖行；对核心领域类再做一次变异测试抽查断言强度：

```bash
# 命令行（项目根目录）：对核心领域包做变异测试
mvn -B org.pitest:pitest-maven:mutationCoverage \
  -DtargetClasses='com.example.order.domain.*' \
  -DtargetTests='com.example.order.domain.*Test'
```

预期输出末尾出现 `Generated N mutations Killed (xx%)`；若行覆盖 95% 但变异杀死率只有 40%，说明断言大多只验证了“没抛异常”。

> 边界：排障时先复现、再缩小范围、最后改根因。连续三次同类尝试失败就停下，把现象、已试方案和怀疑点写进问题记录，不要继续盲改测试断言让结果变绿。

## 十一、最佳实践案例

![JUnit5与Mockito单元测试案例执行流程](./assets/01-JUnit5与Mockito单元测试/05-案例执行流程.svg)

### 11.1 案例背景

一个订单服务原本把下单、优惠、库存、支付都塞在一个 `OrderApplicationService` 里，方法内部直接 `LocalDateTime.now()`、`UUID.randomUUID()` 并 `new` 出 HTTP 客户端。团队只有 3 个依赖真实测试库的“测试”，经常因为数据库脏数据失败，每次改优惠规则都要手工回归。需求是给下单流程补齐单元测试，要求：本机 `mvn -B test` 在 5 秒内跑完、结果可重复、CI 上零外部依赖、核心类行覆盖率不低于 90%。约束是不改业务流程，只允许做构造器注入重构与抽端口。

### 11.2 案例实操

目录结构：

```text
order-service/src/
├── main/java/com/example/order/
│   ├── domain/{Order,OrderItem,Money,CouponDiscountPolicy,DiscountPolicy,UnknownCouponException}.java
│   ├── port/{InventoryPort,PaymentPort,PaymentRequest,PaymentReceipt,*Exception}.java
│   └── service/{OrderService,OrderRepository,IdGenerator}.java
└── test/java/com/example/order/
    ├── domain/{CouponDiscountPolicyTest,DynamicInvariantTest,DiscountParameterizedTest}.java
    └── service/{OrderServiceTest,AsyncNotificationTest}.java
```

领域模型要点：`OrderItem` 是 record，构造时校验 `sku` 非空、`quantity > 0`、单价非负，`subtotal()` 按分四舍五入；`CouponDiscountPolicy` 内置 `WELCOME10`（10% 无门槛）与 `VIP20`（20%，小计满 200 生效），未知券抛 `UnknownCouponException`，折扣不超过小计；`Order` 持有 `id/customerId/items/subtotal/discount/payable/createdAt/status`，状态枚举为 `PENDING/CONFIRMED/REJECTED/INVENTORY_FAILED/PAYMENT_FAILED`，只允许从 `PENDING` 迁移。`OrderRepository` 是端口接口，`InventoryPort.reserve(orderId, items)` 与 `PaymentPort.charge(request)` 是外部协作端口，异常均为 `RuntimeException` 子类。

`OrderService` 已在 8.2 节完整给出：先创建订单并落库，再依次调用库存与支付端口，捕获 `InsufficientStockException`、`InventoryUnavailableException`、`PaymentDeclinedException` 后迁移到对应终态。测试主体采用 `MockitoExtension` 严格模式 + 真实 `CouponDiscountPolicy` + 固定 `Clock` + 固定 `IdGenerator`：

```java
// src/test/java/com/example/order/service/OrderServiceTest.java（核心片段）
@ExtendWith(MockitoExtension.class)
@DisplayName("OrderService 下单编排")
class OrderServiceTest {
    private static final Instant NOW = Instant.parse("2026-11-20T08:00:00Z");
    @Mock OrderRepository orderRepository;
    @Mock InventoryPort inventoryPort;
    @Mock PaymentPort paymentPort;
    @Captor ArgumentCaptor<PaymentRequest> paymentRequestCaptor;
    private OrderService orderService;

    @BeforeEach
    void setUp() {
        orderService = new OrderService(orderRepository, new CouponDiscountPolicy(),
                inventoryPort, paymentPort, Clock.fixed(NOW, ZoneOffset.UTC), () -> "order-1001");
        // 每个用例都依赖 save 回传订单；个别校验用例在 save 前抛异常，所以这一条显式放宽
        lenient().when(orderRepository.save(any(Order.class)))
                .thenAnswer(invocation -> invocation.getArgument(0));
    }

    @Test
    @DisplayName("库存与支付都成功：订单确认，金额按优惠计算")
    void confirmsOrderWhenInventoryAndPaymentSucceed() {
        given(paymentPort.charge(any())).willReturn(new PaymentReceipt("tx-9001"));
        List<OrderItem> items = List.of(new OrderItem("SKU-1", 2, new BigDecimal("50.00")));
        Order order = orderService.createOrder("cust-1", items, "WELCOME10");
        assertThat(order.status()).isEqualTo(Order.Status.CONFIRMED);
        assertThat(order.subtotal()).isEqualByComparingTo("100.00");
        assertThat(order.discount()).isEqualByComparingTo("10.00");
        assertThat(order.payable()).isEqualByComparingTo("90.00");
        then(inventoryPort).should().reserve("order-1001", order.items());
        then(paymentPort).should().charge(paymentRequestCaptor.capture());
        assertThat(paymentRequestCaptor.getValue())
                .isEqualTo(new PaymentRequest("order-1001", new BigDecimal("90.00"), "pay-order-1001"));
    }
    // 其余 5 个用例：库存不足→REJECTED 且不调支付；库存不可用→INVENTORY_FAILED；
    // 支付被拒→PAYMENT_FAILED；未知优惠码→抛异常且无端口交互；空商品→IllegalArgumentException
}
```

优惠策略测试在第五节参数化用例基础上合并为 `CouponDiscountPolicyTest`，包含 4 组 CSV 折扣、3 组边界组合、3 个空白输入（`null`、空串、空白串）、3 个未知券和 10 个动态测试实例，共 23 个；加上 `OrderServiceTest` 的 6 个，一次 `mvn -B test` 共 29 个测试。运行：

```bash
# 命令行（项目根目录）
mvn -B test
```

预期输出（节选，时间为示例）：

```text
[INFO] Running com.example.order.domain.CouponDiscountPolicyTest
[INFO] Tests run: 23, Failures: 0, Errors: 0, Skipped: 0, Time elapsed: 0.131 s -- in com.example.order.domain.CouponDiscountPolicyTest
[INFO] Running com.example.order.service.OrderServiceTest
[INFO] Tests run: 6, Failures: 0, Errors: 0, Skipped: 0, Time elapsed: 0.284 s -- in com.example.order.service.OrderServiceTest
[INFO] Tests run: 29, Failures: 0, Errors: 0, Skipped: 0
[INFO] BUILD SUCCESS
```

`mvn -B verify` 执行覆盖率门禁，预期出现 `[INFO] All coverage checks have been met.`。案例统计（示例工程实测）：

| 指标 | 重构前 | 重构后 |
|---|---|---|
| 单元测试数量 | 0（3 个依赖真实数据库的脚本） | 29 |
| 单次执行时间 | 20–40 秒且不稳定 | 约 0.4 秒（Surefire 汇总） |
| `domain` + `service` 行覆盖率 | 0% | 94% |
| `domain` + `service` 分支覆盖率 | 0% | 88% |
| 需要数据库或网络的测试 | 3 | 0 |

### 11.3 案例结果

重构后团队把 `mvn -B verify` 设为合并请求的必过门禁，单元测试稳定在 0.4 秒左右，CI 不再需要为单元测试准备数据库。三个直接收益：固定 `Clock` 后跨月、过期券等时间边界第一次被测到；`ArgumentCaptor` 校验支付请求金额时发现原代码在折扣后没有统一保留两位小数，提前拦住一个对账差异；严格模式暴露了两处“stub 写了但分支从未走到”的假覆盖，删除后覆盖率略降但断言更实。

复盘三个失败模式：只 `verify(save)` 不断言 `Order` 状态导致异常分支假通过，改为同时断言状态与交互；`PER_CLASS` 共享实例造成测试互相污染，切回默认 `PER_METHOD`；覆盖率门禁第一版把配置类也计入，排除启动类和配置类后才真正约束业务代码。下一步是把库存、支付适配器交给 `02-Testcontainers与WireMock集成测试.md` 的集成测试覆盖，单元测试继续只守住决策逻辑。
