---
title: "Pact消费者驱动契约测试"
category: "06-测试"
---

# Pact消费者驱动契约测试

> 这篇从契约测试的定位讲起，理清它与接口测试、集成测试的分工，经过 Pact JVM 环境与最小消费者契约、消费者 DSL 与 Provider State、Provider 端验证、Pact Broker 发布与 can-i-deploy 兼容性检查、字段变更兼容规则、CI 门禁，最后落到排障表和订单服务对库存、优惠服务的完整契约实践。
>
> 学完能为 Java 21 + Spring Boot 3.5 的微服务编写消费者驱动的契约测试，用 Pact Broker 管住服务间接口演进，并把验证与兼容性检查接进 CI 门禁。

## 一、契约测试的定位

![Pact消费者驱动契约测试技术全景](./assets/02-Pact消费者驱动契约测试/01-技术全景.svg)

### 1.1 它解决的是“双方理解是否一致”

`order-service` 创建订单时要调用 `inventory-service` 预占库存、调用 `coupon-service` 锁定优惠券。传统做法是等联调或预发环境跑端到端：提供者把响应字段改名、把金额从字符串改成数字、把错误码从 `STOCK_INSUFFICIENT` 改成 `STOCK_NOT_ENOUGH`，提供者自己的测试全绿，故障却发生在消费者的运行期。契约测试把这段风险前移：消费者用测试声明“我实际依赖的请求和响应长什么样”，生成契约文件交给提供者验证，双方各自流水线就能发现不兼容。

**核心判断**：契约测试验证服务间“请求/响应的形状、状态码与状态约定”，不验证业务算法或端到端结果；它由消费者生成契约、由提供者持续验证，双边的部署门禁检查彼此兼容后才放行。契约保护的是“消费者真正用到的字段”，不是提供者的完整 API 文档。

### 1.2 与接口测试、集成测试的区别

| 维度 | 接口测试（RestAssured） | 集成测试（Testcontainers） | 契约测试（Pact） |
|---|---|---|---|
| 关注点 | 本服务对外行为 | 多组件真实协作 | 消费者与提供者之间的交互约定 |
| 怎么运行 | 对已部署服务发真实 HTTP | JVM 内测试 + 真实数据库/中间件 | 消费者对 mock server；提供者回放契约 |
| 谁定义 | 测试或开发 | 开发或测试 | 消费者定义需求，提供者负责满足 |
| 失败含义 | 接口行为不符 | 集成链路或数据问题 | 双方契约不兼容 |
| 运行时机 | 每次提交、定时回归 | 合并前、夜间 | 双方每次提交，部署前查兼容性 |
| 不覆盖 | 跨服务契约演进 | 网关、真实网络链路 | 业务正确性、多步骤流程、性能 |

![与接口测试、集成测试的区别](./assets/02-Pact消费者驱动契约测试/02-与接口测试-集成测试的区别.svg)

“消费者驱动”的含义：消费者只记录自己用到的字段和值，提供者不能单方面重命名、删除或改变类型；提供者想新增字段、新增可选能力则不受旧契约限制。

### 1.3 边界与版本基线

> 版本基线（2026-11）：Java 21 LTS、Spring Boot 3.5.x、Maven 3.9.9+、JUnit 5.11+、Pact JVM 4.6.x（`au.com.dius.pact.consumer:junit5`、`au.com.dius.pact.provider:junit5`、`au.com.dius.pact.provider:maven` 同版本）、Pact 规范 V3（团队统一 V3，兼容性最好）、自建 Pact Broker 或 PactFlow、`pactfoundation/pact-cli` 镜像。

> 边界：本文覆盖同步 HTTP + JSON 交互，使用 JUnit 5 与 Spring Boot 3.5；消息队列、gRPC（protobuf 更适合用 schema 校验）、GraphQL 与多步骤端到端流程不在范围内。Pact 不验证提供者业务逻辑是否正确，只验证它在给定 Provider State 下能返回满足契约的响应；也不能替代消费者自身的接口测试。

## 二、环境与最小验证

### 2.1 消费者端依赖

在消费者项目 `order-service` 中引入 Pact 消费者 JUnit 5 支持，版本由属性统一管理。

```xml
<!-- pom.xml（order-service，消费者片段） -->
<properties>
  <pact.version>4.6.17</pact.version>
</properties>
<dependencies>
  <dependency>
    <groupId>au.com.dius.pact.consumer</groupId><artifactId>junit5</artifactId>
    <version>${pact.version}</version><scope>test</scope>
  </dependency>
  <dependency>
    <groupId>org.junit.jupiter</groupId><artifactId>junit-jupiter</artifactId><scope>test</scope>
  </dependency>
  <dependency>
    <groupId>org.assertj</groupId><artifactId>assertj-core</artifactId><scope>test</scope>
  </dependency>
</dependencies>
```

消费者测试不启动 Spring 上下文、不连数据库、不访问真实提供者：Pact 在测试进程内起一个 HTTP mock server，按契约返回响应，`InventoryClient` 用 `RestClient` 指向这个 mock server 的真实 URL。

### 2.2 消费者最小契约测试

客户端与模型（消费者生产代码）：

```java
// src/main/java/com/example/order/inventory/InventoryClient.java
package com.example.order.inventory;

import org.springframework.web.client.RestClient;

public class InventoryClient {
    private final RestClient client;
    public InventoryClient(String baseUrl) {
        this.client = RestClient.builder().baseUrl(baseUrl).build();
    }
    public Reservation reserve(ReserveStockRequest request) {
        return client.post().uri("/api/v1/stock/reservations").body(request)
            .retrieve().body(Reservation.class);
    }
}
```

```java
// src/main/java/com/example/order/inventory/ReserveStockRequest.java 与 Reservation.java
public record ReserveStockRequest(String orderId, String sku, int quantity) {}
public record Reservation(String reservationId, String status) {}
```

契约测试：用 `@Pact` 方法描述交互，用 `@PactTestFor` 把 mock server 的 URL 交给真实客户端调用并断言结果。

```java
// src/test/java/com/example/order/inventory/InventoryClientPactTest.java
package com.example.order.inventory;

import au.com.dius.pact.consumer.MockServer;
import au.com.dius.pact.consumer.dsl.*;
import au.com.dius.pact.consumer.junit5.*;
import au.com.dius.pact.core.model.*;
import au.com.dius.pact.core.model.annotations.Pact;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import java.util.Map;
import static org.assertj.core.api.Assertions.assertThat;

@ExtendWith(PactConsumerTestExt.class)
@PactTestFor(providerName = "inventory-service", pactVersion = PactSpecVersion.V3)
class InventoryClientPactTest {

    @Pact(consumer = "order-service")
    RequestResponsePact reserveStock(PactDslWithProvider builder) {
        return builder
            .given("SKU-001 可用库存为 10")
            .uponReceiving("订单服务为 O-1001 预占 2 件 SKU-001")
                .path("/api/v1/stock/reservations")
                .method("POST")
                .headers(Map.of("Content-Type", "application/json"))
                .body(new PactDslJsonBody()
                    .stringValue("orderId", "O-1001")
                    .stringValue("sku", "SKU-001")
                    .integerType("quantity", 2))
            .willRespondWith()
                .status(201)
                .headers(Map.of("Content-Type", "application/json"))
                .body(new PactDslJsonBody()
                    .stringType("reservationId", "RSV-0001")
                    .stringValue("status", "RESERVED"))
            .toPact();
    }

    @Test @PactTestFor(pactMethod = "reserveStock")
    void reservesStock(MockServer mockServer) {
        InventoryClient client = new InventoryClient(mockServer.getUrl());
        Reservation reservation = client.reserve(new ReserveStockRequest("O-1001", "SKU-001", 2));
        assertThat(reservation.reservationId()).isNotBlank();
        assertThat(reservation.status()).isEqualTo("RESERVED");
    }
}
```

```bash
mvn -B -Dtest=InventoryClientPactTest test
```

预期输出（节选）：

```text
[INFO] Running com.example.order.inventory.InventoryClientPactTest
[INFO] Tests run: 1, Failures: 0, Errors: 0, Skipped: 0
[INFO] BUILD SUCCESS
```

### 2.3 生成的契约文件与预期输出

测试结束后在 `target/pacts/order-service-inventory-service.json` 生成契约（文件名固定为“消费者-提供者”）：

```json
{
  "consumer": { "name": "order-service" },
  "provider": { "name": "inventory-service" },
  "interactions": [
    {
      "description": "订单服务为 O-1001 预占 2 件 SKU-001",
      "providerStates": [ { "name": "SKU-001 可用库存为 10" } ],
      "request": {
        "method": "POST", "path": "/api/v1/stock/reservations",
        "headers": { "Content-Type": "application/json" },
        "body": { "orderId": "O-1001", "sku": "SKU-001", "quantity": 2 },
        "matchingRules": { "body": {
          "$.orderId": { "matchers": [{ "match": "equality" }] },
          "$.sku": { "matchers": [{ "match": "equality" }] },
          "$.quantity": { "matchers": [{ "match": "type" }] } } }
      },
      "response": {
        "status": 201,
        "headers": { "Content-Type": "application/json" },
        "body": { "reservationId": "RSV-0001", "status": "RESERVED" },
        "matchingRules": { "body": {
          "$.reservationId": { "matchers": [{ "match": "type" }] },
          "$.status": { "matchers": [{ "match": "equality" }] } } }
      }
    }
  ],
  "metadata": { "pactSpecification": { "version": "3.0.0" }, "pact-jvm": { "version": "4.6.17" } }
}
```

阅读契约的三个要点：`providerStates` 是提供者验证前要准备的前置状态；`matchingRules` 决定字段是精确相等（equality）还是只比类型（type）；响应里没有出现的字段，提供者返回了也不会导致失败。

> 边界：`stringValue` 是精确匹配，`stringType` 是类型匹配；`stringType("reservationId", "RSV-0001")` 只要求“这是字符串”，示例值用于生成 mock 响应。若写成 `stringValue`，就等于要求提供者永远返回 `RSV-0001`，这是契约过细的常见来源。

## 三、消费者测试 DSL

### 3.1 请求、响应与匹配器

| DSL | 作用 | 典型用途 |
|---|---|---|
| `.path("/api/v1/stock/reservations")` / `.method("POST")` | 精确路径与方法 | 路径是契约的一部分 |
| `.headers(Map.of("Content-Type", "application/json"))` | 请求/响应头 | 两边统一媒体类型 |
| `.queryParameter("page", "0")` | 查询参数 | 消费者实际发送的分页参数 |
| `.stringValue("status", "RESERVED")` | 精确值 | 枚举、协议常量、消费者分支依赖的值 |
| `.stringType("reservationId", "RSV-0001")` | 类型匹配 | ID、名称、时间等可变值 |
| `.integerType("quantity", 2)` | 整数类型匹配 | 数量、页码 |
| `.stringMatcher("totalAmount", "\\d+\\.\\d{2}", "44.80")` | 正则匹配 | 金额字符串、订单号格式 |
| `.minArrayLike("items", 1, body)` | 数组类型匹配 | 列表字段，要求至少 1 个元素 |
| `.status(201)` | 响应状态码 | 精确匹配状态码 |

请求体、响应体都只写消费者真正读取的字段。消费者不读取 `warehouseCode`、`updatedAt` 这类字段，就不要写进契约里；多写一个字段，就多一条提供者不能改动的约束。

### 3.2 Provider State：给前置条件起一个可验证的名字

`given("SKU-001 可用库存为 10")` 把前置条件写进契约的 `providerStates[].name`，提供者测试用同名 `@State("SKU-001 可用库存为 10")` 方法准备数据。它是双方约定的字符串标识，不是脚本，也不通过网络调用。

- 命名表达业务状态，不表达实现手段：写 `SKU-001 可用库存为 10`，不写 `update stock set qty=10 where sku='SKU-001'`；
- 一个交互只依赖一个主要状态；状态之间不要共享可变数据，避免执行顺序影响结果；
- 消费者只描述“需要什么状态”，不能假设提供者用什么数据库或缓存实现；
- 需要按交互动态换值时用 `fromProviderState`（例如在契约里引用 `${sku}`），值由提供者状态回调提供；简单场景先用固定状态。

### 3.3 契约粒度与版本

- 一个交互对应消费者的一条业务路径（成功、库存不足、优惠券过期等），描述写清“谁对谁做什么”；
- 契约文件由测试生成，禁止手工编辑或直接提交 `target/pacts` 产物；变更通过修改消费者测试完成；
- 契约文件不含消费者版本号：版本由 CI 在发布时赋予（如 `git describe --tags --always`），Broker 用“消费者 + 版本”索引契约；
- OpenAPI 仍可作为提供者的完整 API 文档，Pact 契约是“消费者已用的子集”，两者用途不同、不能互相替代。

## 四、Provider 验证

### 4.1 JUnit 5 + Spring Boot 提供者验证

提供者项目 `inventory-service` 引入 `au.com.dius.pact.provider:junit5`，用真实 Spring Boot 实例接收 Pact 回放的请求。本地最小验证用 `@PactFolder("pacts")` 读取项目根目录 `pacts/` 下的契约文件（从消费者 `target/pacts` 复制而来）；接入 Broker 后在下一章替换为 `@PactBroker`。

```xml
<!-- pom.xml（inventory-service，提供者片段） -->
<dependency>
  <groupId>au.com.dius.pact.provider</groupId><artifactId>junit5</artifactId>
  <version>${pact.version}</version><scope>test</scope>
</dependency>
```

```java
// src/test/java/com/example/inventory/provider/InventoryProviderPactTest.java
package com.example.inventory.provider;

import au.com.dius.pact.provider.junit5.*;
import au.com.dius.pact.provider.junitsupport.Provider;
import au.com.dius.pact.provider.junitsupport.State;
import au.com.dius.pact.provider.junitsupport.loader.PactFolder;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.TestTemplate;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.test.context.ActiveProfiles;

@Provider("inventory-service")
@PactFolder("pacts")
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@ActiveProfiles("pact")   // 使用内存库/独立测试库，不连测试环境
class InventoryProviderPactTest {

    @LocalServerPort int port;
    @Autowired StockRepository stockRepository;
    @BeforeEach
    void setUp(PactVerificationContext context) {
        context.setTarget(new HttpTestTarget("localhost", port));
    }
    @TestTemplate
    @ExtendWith(PactVerificationInvocationContextProvider.class)
    void verifyPacts(PactVerificationContext context) { context.verifyInteraction(); }
    @State("SKU-001 可用库存为 10")
    void sku001HasStock10() {
        stockRepository.reset("SKU-001", 10);   // 必须是已提交的数据
    }
}
```

```bash
mvn -B -Dtest=InventoryProviderPactTest test
```

预期输出（节选，示例）：

```text
[INFO] Running com.example.inventory.provider.InventoryProviderPactTest
[INFO] Verifying a pact between order-service and inventory-service
[INFO]   Given SKU-001 可用库存为 10
[INFO]     returns a response which has status code 201 (OK) and a matching body (OK)
[INFO] Tests run: 1, Failures: 0, Errors: 0, Skipped: 0
[INFO] BUILD SUCCESS
```

### 4.2 验证失败定位

| 失败现象（Pact 报告或日志） | 含义 | 定位动作 |
|---|---|---|
| `No method annotated with @State ...` | 契约里的 Provider State 名没有对应 `@State` 方法 | 对照 pact 文件 `providerStates[].name` 与注解字符串（空格、全半角、参数） |
| 状态方法执行了但返回 404/422 | 数据未提交（测试类上的 `@Transactional` 回滚）、profile 不对、数据被其他状态覆盖 | 去掉测试类 `@Transactional`；打开 Provider 日志看实际查到的数据 |
| `has status code 201 (FAILED)`，实际 400/415 | 请求路径、方法、Content-Type 或字段与提供者接口不符 | 看报告里重放的 request；确认提供者已实现该路径 |
| `has a matching body (FAILED)` + JSON 路径 | 字段缺失、类型不符或值不符 | 看 `$.status Expected "RESERVED" but received "PENDING"` 一类信息 |
| 验证了 0 个交互 | `@PactFolder` 路径不对，或 `@PactBroker` 没拉到契约 | 检查 `pacts/` 文件；Broker 模式下看 selectors 与认证 |
| 只有部分交互执行 | 多个 `@State` 方法互相污染数据，或第一个失败后跳过 | 每个状态自己重置数据；看报告列出的交互清单 |

定位顺序：先确认“契约是否被拉到、Provider State 是否匹配”，再看“请求能否被提供者正确接收”，最后看“响应字段与匹配器是否一致”。不要为了通过验证去改契约里的精确值或删字段，除非确认消费者确实不再需要它。

### 4.3 Provider State 的组织

| Provider State | 准备动作 | 对应契约 |
|---|---|---|
| `SKU-001 可用库存为 10` | 重置 SKU-001 库存为 10 | 预占 2 件成功，201 `RESERVED` |
| `SKU-001 可用库存为 1` | 重置 SKU-001 库存为 1 | 预占 2 件失败，409 `STOCK_INSUFFICIENT` |
| `优惠券 NEW10 有效且订单金额满 39 元` | 写入有效券 NEW10，门槛 39 元，折扣 10% | 锁定成功，200 `LOCKED` |
| `优惠券 EXPIRED 已过期` | 写入已过期券 EXPIRED | 锁定失败，422 `COUPON_EXPIRED` |

> 边界：Provider State 方法运行在测试线程，而提供者处理回放请求在 Web 线程，两者事务不共享。测试类或状态方法上加 `@Transactional` 会让造数在验证时不可见，这是“明明造了数却返回 422/404”的首要原因。状态方法造的数据必须提交；测试结束再由清理逻辑或独立测试库回收。

## 五、Pact Broker、契约发布与兼容性检查

### 5.1 为什么需要 Broker

多仓库、多团队时，把契约文件复制来复制去不可持续。Pact Broker 是契约与验证结果的中央仓库：按 `pacticipant`（参与方：消费者或提供者）与版本保存契约，记录每次 Provider 验证结果，计算版本兼容矩阵，并通过 `can-i-deploy` 回答“这个版本现在能不能部署到某个环境”。

![为什么需要 Broker](./assets/02-Pact消费者驱动契约测试/03-为什么需要-Broker.svg)

本地或内网自建 Broker 用官方镜像加 PostgreSQL（生产固定到已验证的版本 tag）：

```yaml
# docker-compose.pact.yml
services:
  postgres:
    image: postgres:16
    environment: { POSTGRES_USER: pactbroker, POSTGRES_PASSWORD: pactbroker, POSTGRES_DB: pactbroker }
    healthcheck: { test: ["CMD-SHELL", "pg_isready -U pactbroker"], interval: 5s, retries: 10 }
  pact-broker:
    image: pactfoundation/pact-broker     # 生产固定到已验证的版本 tag
    ports: ["9292:9292"]
    environment:
      PACT_BROKER_DATABASE_URL: postgres://pactbroker:pactbroker@postgres/pactbroker
      PACT_BROKER_BASIC_AUTH_USERNAME: pact
      PACT_BROKER_BASIC_AUTH_PASSWORD: ${PACT_BROKER_BASIC_AUTH_PASSWORD}
    depends_on:
      postgres: { condition: service_healthy }
```

```bash
docker compose -f docker-compose.pact.yml up -d --wait
curl -sS -o /dev/null -w '%{http_code}\n' -u "pact:$PACT_BROKER_BASIC_AUTH_PASSWORD" http://localhost:9292/diagnostic/probe
```

预期输出：`200`（不同版本的探活响应体略有差异，HTTP 200 即就绪）。Cloud 托管方案用 PactFlow，客户端命令与 CLI 参数基本一致，只是认证换成 Token。

### 5.2 发布契约

消费者 CI 在契约测试通过后发布契约。`PACT_BROKER_BASE_URL`、`PACT_BROKER_TOKEN` 来自 CI Secret，不写进命令回显。

```bash
# order-service CI：发布本次构建生成的契约
export VERSION="$(git describe --tags --always)"
docker run --rm -v "$PWD/target/pacts:/pacts" \
  -e PACT_BROKER_BASE_URL -e PACT_BROKER_TOKEN \
  pactfoundation/pact-cli:latest publish /pacts \
  --consumer-app-version "$VERSION" --branch "${BRANCH:-main}"
```

预期输出（示例）：

```text
Publishing 'order-service-inventory-service.json' for order-service version 1.4.2-3-gabc1234
Published contract with provider inventory-service
```

发布规则：每个可追溯的消费者版本只发布一次，同一版本号不要重复发布不同契约；主干构建带 `--branch main`，功能分支可带分支名用于预检；版本号与镜像 tag、Git 提交一一对应，`can-i-deploy` 和故障回溯都靠它。

### 5.3 Provider 从 Broker 拉取契约并回写验证结果

提供者测试把 `@PactFolder` 换成 `@PactBroker`，契约来源变成 Broker；验证哪些消费者版本由 `@PactBroker` 的版本选择器（`consumerVersionSelectors`）决定，团队约定默认验证主干最新版本与目标环境已部署版本。

```java
// InventoryProviderPactTest 的类注解替换（其余代码同 4.1）
@Provider("inventory-service")
@PactBroker(url = "${pactbroker.url}", authentication = @PactBrokerAuth(token = "${pactbroker.token}"))
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class InventoryProviderPactTest { /* 同 4.1 的 setUp、verifyPacts 与 @State */ }
```

```bash
# inventory-service CI：验证并回写结果
export VERSION="$(git describe --tags --always)"
mvn -B -ntp test -Dtest=InventoryProviderPactTest \
  -Dpactbroker.url="$PACT_BROKER_BASE_URL" -Dpactbroker.token="$PACT_BROKER_TOKEN" \
  -Dpact.verifier.publishResults=true \
  -Dpact.provider.version="$VERSION" -Dpact.provider.branch="${BRANCH:-main}"
```

预期输出（节选，示例）：

```text
[INFO] Verifying a pact between order-service (1.4.2-3-gabc1234) and inventory-service
[INFO]   Given SKU-001 可用库存为 10 ... has status code 201 (OK), has a matching body (OK)
[INFO] Tests run: 2, Failures: 0, Errors: 0, Skipped: 0
[INFO] BUILD SUCCESS
```

`pact.verifier.publishResults=true` 必须配合 `pact.provider.version` 才有意义；缺少版本时结果要么不发布，要么每次生成不同版本，`can-i-deploy` 永远等不到对应记录，这是门禁配置最常见的问题。

### 5.4 can-i-deploy 与部署记录

`can-i-deploy` 查询 Broker 的兼容矩阵：对消费者，它检查“该消费者版本依赖的提供者版本是否已在目标环境中验证通过”；对提供者，它检查“目标环境已部署的所有消费者版本是否与当前提供者版本兼容”。两种用法都要先把目标环境创建出来。以下 `pact-broker` 命令假设已安装 CLI，未安装时在 `pactfoundation/pact-cli` 镜像中执行同名子命令。

```bash
# 首次创建环境（示例：staging 与 production）
pact-broker create-environment --name staging --display-name "Staging"
pact-broker create-environment --name production --display-name "Production" --production

# 消费者部署前
docker run --rm -e PACT_BROKER_BASE_URL -e PACT_BROKER_TOKEN \
  pactfoundation/pact-cli:latest can-i-deploy \
  --pacticipant order-service --version "$VERSION" --to-environment production
```

预期输出（可以部署，示例）：

```text
Computer says yes \o/
CONNECTION STATUS REQUIRED FOR DEPLOYMENT: YES
```

预期输出（不可以部署，示例）：

```text
Computer says no ¯\_(ツ)_/¯
CONNECTION STATUS REQUIRED FOR DEPLOYMENT: NO
The verification result for the pact between order-service and inventory-service could not be found
```

部署成功后记录部署，后续其他服务的 `can-i-deploy` 才能看到它：

```bash
pact-broker record-deployment --pacticipant order-service --version "$VERSION" --environment production
pact-broker record-deployment --pacticipant inventory-service --version "$PROVIDER_VERSION" --environment production
```

> 边界：`can-i-deploy` 返回 NO 不一定是“代码不兼容”，也可能是“提供者还没验证这个新契约”或“目标环境没有部署记录”。先看输出里的矩阵与说明链接，再决定是补验证、补记录还是修复兼容性。`--to-environment` 依赖环境与部署记录，团队应禁止绕过门禁手工部署，否则矩阵失真。

## 六、字段变更的兼容规则

### 6.1 兼容规则速查

Pact 的验证是“提供者回放契约”：请求按契约发送，响应按契约里的匹配器检查。因此是否破坏兼容取决于消费者契约怎么断言、以及消费者是否真的依赖该字段。

| 变更（提供者视角） | 兼容性 | 原因与处理 |
|---|---|---|
| 响应新增字段 | 通常兼容 | 契约只断言已写字段；消费者侧若有严格 Schema（`additionalProperties: false`）需同步评估 |
| 响应删除字段 | 破坏性 | 使用该字段的契约验证失败；只能先确认 `can-i-deploy` 显示没有消费者依赖后再删 |
| 响应字段改名 | 破坏性 | 等价于删旧增新，旧契约找不到字段直接失败 |
| 响应字段类型变化（字符串→数字） | 破坏性 | 类型匹配器失败；金额字符串改数字是高频事故 |
| 响应字段由非空变可空 | 破坏性 | 现有 type 匹配器不接受 `null`；要加可空匹配并同步消费者判空逻辑 |
| 响应枚举删除或改名一个值 | 破坏性 | 用 `stringValue` 断言的契约失败；消费者分支也可能失效 |
| 响应枚举新增一个值 | 契约层通常兼容 | 但消费者代码若用 `switch` 穷举会出行为问题；新增枚举值前通知消费者 |
| 响应状态码变化（201→200/202） | 破坏性 | 状态码精确匹配，直接失败 |
| 请求新增必填字段 | 破坏性 | 旧消费者不发送该字段，提供者验证旧契约时返回 400/422 |
| 请求新增可选字段或消费者开始发送新字段 | 兼容（需验证） | 提供者需先接受未知字段（如 Jackson 关闭 `FAIL_ON_UNKNOWN_PROPERTIES`），再逐步使用 |
| 请求删除字段或改变请求字段类型 | 破坏性 | 提供者回放旧契约时请求不再被接受 |
| Content-Type 或响应头变化 | 破坏性 | 头与媒体类型不匹配；保持 `application/json` 稳定 |

**核心判断**：对提供者而言，响应“只加不删不改类型”，请求“只加可选不删不改类型”，状态码与媒体类型不轻易变；任何删除、改名、收紧都要走“扩展—迁移—收缩”。

### 6.2 扩展—迁移—收缩

破坏性变更要分三步落地，每步都让 `can-i-deploy` 通过：

![扩展—迁移—收缩](./assets/02-Pact消费者驱动契约测试/04-扩展-迁移-收缩.svg)

例如 `inventory-service` 要把 `reservationId` 改名为 `id`：先在响应中同时返回两个字段（扩展）；`order-service` 改用 `id` 并发布新契约，提供者验证通过、部署（迁移）；确认没有消费者再引用 `reservationId` 后，提供者删除旧字段（收缩）。Pact 只保护被契约覆盖的字段，没有被任何契约断言的字段删了不会报错——这也意味着“契约覆盖率”本身要评审。

## 七、CI 门禁

### 7.1 两条流水线与门禁顺序

| 阶段 | 消费者流水线（order-service） | 提供者流水线（inventory-service） |
|---|---|---|
| 1 测试 | `mvn test` 运行契约测试，生成 `target/pacts` | 拉取 Broker 契约执行验证 |
| 2 发布 | `publish` 契约，带消费者版本与分支 | `publishResults=true` 回写验证结果，带提供者版本与分支 |
| 3 门禁 | `can-i-deploy --pacticipant order-service --to-environment staging` | `can-i-deploy --pacticipant inventory-service --to-environment production` |
| 4 部署 | 部署后 `record-deployment` | 部署后 `record-deployment` |
| 5 触发 | 契约发布后通过 Broker webhook 触发提供者流水线 | 新契约出现或定时触发重新验证 |

推荐在提供者仓库配置 webhook 或在消费者发布后触发提供者构建；没有自动触发时，至少让提供者每次 PR 都重新验证 Broker 上主干最新契约，否则消费者新契约要等到提供者下次构建才会暴露问题。

### 7.2 GitHub Actions 示例

```yaml
# .github/workflows/contract-consumer.yml（order-service）
name: contract-consumer
on: [push, pull_request]
env:
  PACT_BROKER_BASE_URL: ${{ secrets.PACT_BROKER_BASE_URL }}
  PACT_BROKER_TOKEN: ${{ secrets.PACT_BROKER_TOKEN }}
jobs:
  contract:
    runs-on: ubuntu-24.04
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-java@v4
        with: { distribution: temurin, java-version: '21', cache: maven }
      - run: echo "VERSION=$(git describe --tags --always)" >> "$GITHUB_ENV"
      - run: mvn -B -ntp test
      - name: Publish pacts
        run: |
          docker run --rm -v "$PWD/target/pacts:/pacts" -e PACT_BROKER_BASE_URL -e PACT_BROKER_TOKEN \
            pactfoundation/pact-cli:latest publish /pacts \
            --consumer-app-version "$VERSION" --branch "${GITHUB_REF_NAME}"
      - name: Can I deploy to staging?
        run: |
          docker run --rm -e PACT_BROKER_BASE_URL -e PACT_BROKER_TOKEN \
            pactfoundation/pact-cli:latest can-i-deploy \
            --pacticipant order-service --version "$VERSION" --to-environment staging
```

```yaml
# .github/workflows/contract-provider.yml（inventory-service）
name: contract-provider
on: [push, pull_request]
env:
  PACT_BROKER_BASE_URL: ${{ secrets.PACT_BROKER_BASE_URL }}
  PACT_BROKER_TOKEN: ${{ secrets.PACT_BROKER_TOKEN }}
jobs:
  verify:
    runs-on: ubuntu-24.04
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-java@v4
        with: { distribution: temurin, java-version: '21', cache: maven }
      - run: echo "VERSION=$(git describe --tags --always)" >> "$GITHUB_ENV"
      - name: Verify pacts and publish results
        run: |
          mvn -B -ntp test -Dtest=InventoryProviderPactTest \
            -Dpactbroker.url="$PACT_BROKER_BASE_URL" -Dpactbroker.token="$PACT_BROKER_TOKEN" \
            -Dpact.verifier.publishResults=true \
            -Dpact.provider.version="$VERSION" -Dpact.provider.branch="${GITHUB_REF_NAME}"
      - name: Can I deploy to production?
        run: |
          docker run --rm -e PACT_BROKER_BASE_URL -e PACT_BROKER_TOKEN \
            pactfoundation/pact-cli:latest can-i-deploy \
            --pacticipant inventory-service --version "$VERSION" --to-environment production
```

> 边界：CI 日志里不能打印 Token（`set -x`、调试输出都会泄露）；消费者测试不得连真实提供者或测试环境数据库，提供者验证用独立内存库或 Testcontainers。Broker 不可达时消费者契约测试本身仍应通过（它只用本地 mock server），失败的是发布与门禁步骤，排障时先分清测试失败还是 Broker 失败。

## 八、常见故障排查

### 8.1 现象速查表

| 现象 | 原因 | 第一条检查 |
|---|---|---|
| 消费者测试报请求不匹配 | 客户端实际发送的路径、方法、Content-Type 或字段与 `@Pact` 定义不一致 | 看失败信息里的 expected request 与 actual request |
| 消费者测试启动报找不到 Pact 方法 | 缺 `@ExtendWith(PactConsumerTestExt.class)`，或 `@PactTestFor` 的 `pactMethod` 写错 | 对照注解与方法名；用 `-Dtest=...` 单独跑 |
| Provider 报找不到状态方法 | `@State` 字符串与契约 `providerStates[].name` 不一致 | 打开 pact 文件逐字符对照空格与大小写 |
| 状态方法执行了但返回 404/422 | 数据未提交（`@Transactional`）、profile 不对、数据被其他状态覆盖 | 去掉测试类 `@Transactional`；看 Provider 日志查询结果 |
| Provider 报 body 不匹配 | 字段缺失、类型变化、或消费者误用了 `stringValue` 写死可变值 | 看报告里的 JSON 路径与 Expected/Actual |
| Provider 验证 0 个交互 | `@PactFolder` 路径错，或 `@PactBroker` 认证失败、selectors 没匹配到契约 | 检查项目根目录 `pacts/`；确认 Broker URL/Token |
| 发布成功但 Broker 看不到新契约 | 发布的是旧 `target/pacts` 或版本号重复 | 清理后重跑 `mvn test` 再发布；核对版本号 |
| `can-i-deploy` 一直 NO | 提供者尚未验证该消费者版本，或环境没有部署记录 | 看输出矩阵；确认提供者流水线是否触发 |
| 提供者改了字段消费者没感知 | 该字段不在任何契约里，或消费者契约没发布新版本 | 检查契约覆盖的字段清单与发布记录 |
| 联调环境失败但契约全绿 | 真实环境配置、鉴权、网络、业务数据与契约假设不同 | 用真实请求对比契约；契约只保证形状，不保证环境正确 |
| 契约频繁因无关字段改动失败 | 契约过细：写入了消费者不用的字段或精确值 | 审查 `target/pacts` 中的字段与 `matchingRules` |

### 8.2 契约过细

典型表现：消费者把 `reservationId`、`createdAt` 用 `stringValue` 写死；把提供者返回但自己从不读取的 `warehouseCode`、`operator` 也写进响应体；响应数组用固定长度要求提供者永远返回 1 条。结果是提供者正常演进就触发验证失败，团队开始抱怨“契约碍事”并最终绕过它。修正方法：逐字段问“消费者代码读它吗、值可变吗”，可变值改 `stringType`/`stringMatcher`，不读的字段直接删掉，数组用 `minArrayLike`。

### 8.3 Provider State 不匹配

常见有三种：一是名字不一致，中文全半角空格、大小写或新增参数后忘了同步；二是状态造数在 `@Transactional` 测试方法里，验证请求由 Tomcat 线程处理，读不到未提交数据；三是多个状态方法写同一批数据且不重置，执行顺序变化后偶发失败。处理：把状态名当作契约的一部分评审；每个状态方法自己重置并提交所需数据；在 Provider 测试日志里打印当前状态与造数结果。

### 8.4 环境依赖

消费者契约测试必须纯本地：不启动 Spring 容器、不连数据库、不访问真实提供者，否则就从“快速契约测试”退化成“慢速集成测试”。提供者验证可以用真实 Spring Boot 实例，但数据库用内存库或 Testcontainers，并通过 `@ActiveProfiles("pact")` 隔离；Broker 地址与 Token 只从环境变量读取，本地开发用 `docker-compose.pact.yml` 起本地 Broker，不共享团队测试 Broker 的写权限。

### 8.5 契约无人维护

症状：消费者早就不调用某接口，契约还在 Broker 里；提供者为了过契约在控制器里加特判；契约文件被手工改过；消费者删除字段后不发布新版本。治理手段：

- 契约测试放在消费者正常测试套件里，每次构建必跑，契约随代码一起评审；
- 明确所有权：消费者拥有契约内容，提供者拥有 Provider State 与验证代码；
- `can-i-deploy` 作为部署必经门禁，让“发布契约”成为有意动作；
- 定期清理过期版本与不再使用的契约；提供者对“没有任何消费者依赖”的删除要能从 Broker 矩阵得到证据。

## 九、最佳实践案例

![Pact消费者驱动契约测试案例执行流程](./assets/02-Pact消费者驱动契约测试/05-案例执行流程.svg)

### 9.1 案例背景

`order-service` 创建订单时同步调用两个下游：`inventory-service` 预占库存、`coupon-service` 锁定优惠券。之前只靠预发环境端到端回归，一个季度内出过三次跨服务事故：库存把响应字段 `reservationId` 改名为 `id`，订单解析出空值；优惠券把 `discountAmount` 从字符串 `"4.48"` 改成数字 `4.48`，订单金额计算出错；库存把错误码 `STOCK_INSUFFICIENT` 改成 `STOCK_NOT_ENOUGH`，订单把库存不足误判为系统异常并重试三次。三个服务由不同小组维护，各有 CI，没有契约约束。目标：消费者契约进各自 CI，提供者在合并前知道改动是否破坏订单服务，生产部署前用 `can-i-deploy` 做门禁。

### 9.2 案例实操

先梳理订单服务实际依赖的字段与分支，只把用到的东西写进契约：

| 下游 | 交互 | 请求关键字段 | 响应断言 | 用途 |
|---|---|---|---|---|
| inventory-service | 预占成功 | `orderId`、`sku`、`quantity` | 201；`reservationId`（stringType）、`status="RESERVED"` | 记录预占号 |
| inventory-service | 库存不足 | 同上 | 409；`code="STOCK_INSUFFICIENT"`、`message`（stringType） | 返回友好缺货提示 |
| coupon-service | 锁定成功 | `orderId`、`couponCode`、`orderAmount`（金额格式） | 200；`discountAmount`（金额格式）、`status="LOCKED"` | 计算应付金额 |
| coupon-service | 优惠券过期 | 同上 | 422；`code="COUPON_EXPIRED"` | 提示用户换券 |

库存消费者契约测试（两个交互写在同一个测试类，Provider State 各自独立）：

```java
// src/test/java/com/example/order/inventory/InventoryClientPactTest.java（补充库存不足交互）
@Pact(consumer = "order-service")
RequestResponsePact reserveStock(PactDslWithProvider builder) {
    return builder
        .given("SKU-001 可用库存为 10")
        .uponReceiving("订单服务为 O-1001 预占 2 件 SKU-001")
            .path("/api/v1/stock/reservations").method("POST")
            .headers(Map.of("Content-Type", "application/json"))
            .body(new PactDslJsonBody().stringValue("orderId", "O-1001")
                .stringValue("sku", "SKU-001").integerType("quantity", 2))
        .willRespondWith().status(201).headers(Map.of("Content-Type", "application/json"))
            .body(new PactDslJsonBody().stringType("reservationId", "RSV-0001").stringValue("status", "RESERVED"))
        .toPact();
}
@Pact(consumer = "order-service")
RequestResponsePact rejectWhenStockInsufficient(PactDslWithProvider builder) {
    return builder
        .given("SKU-001 可用库存为 1")
        .uponReceiving("订单服务为 O-1002 预占 2 件 SKU-001 但库存不足")
            .path("/api/v1/stock/reservations").method("POST")
            .headers(Map.of("Content-Type", "application/json"))
            .body(new PactDslJsonBody().stringValue("orderId", "O-1002")
                .stringValue("sku", "SKU-001").integerType("quantity", 2))
        .willRespondWith().status(409).headers(Map.of("Content-Type", "application/json"))
            .body(new PactDslJsonBody().stringValue("code", "STOCK_INSUFFICIENT").stringType("message", "可用库存不足"))
        .toPact();
}
```

对应测试方法用 `@PactTestFor(pactMethod = "...")` 分别调用客户端，断言成功返回 `RESERVED`、失败抛出带 `STOCK_INSUFFICIENT` 的异常（`RestClient` 默认对 4xx 抛 `HttpClientErrorException`，消费者用 `@RestControllerAdvice` 或异常处理读取错误体）。优惠券消费者测试结构相同：

```java
// src/test/java/com/example/order/coupon/CouponClientPactTest.java（核心交互）
@Pact(consumer = "order-service")
RequestResponsePact lockCoupon(PactDslWithProvider builder) {
    return builder
        .given("优惠券 NEW10 有效且订单金额满 39 元")
        .uponReceiving("订单服务为 O-1001 锁定优惠券 NEW10")
            .path("/api/v1/coupons/lock").method("POST")
            .headers(Map.of("Content-Type", "application/json"))
            .body(new PactDslJsonBody().stringValue("orderId", "O-1001").stringValue("couponCode", "NEW10")
                .stringMatcher("orderAmount", "\\d+\\.\\d{2}", "44.80"))
        .willRespondWith().status(200).headers(Map.of("Content-Type", "application/json"))
            .body(new PactDslJsonBody().stringValue("couponCode", "NEW10")
                .stringMatcher("discountAmount", "\\d+\\.\\d{2}", "4.48").stringValue("status", "LOCKED"))
        .toPact();
}
@Pact(consumer = "order-service")
RequestResponsePact rejectExpiredCoupon(PactDslWithProvider builder) {
    return builder
        .given("优惠券 EXPIRED 已过期")
        .uponReceiving("订单服务为 O-1003 锁定已过期的 EXPIRED")
            .path("/api/v1/coupons/lock").method("POST")
            .headers(Map.of("Content-Type", "application/json"))
            .body(new PactDslJsonBody().stringValue("orderId", "O-1003").stringValue("couponCode", "EXPIRED")
                .stringMatcher("orderAmount", "\\d+\\.\\d{2}", "44.80"))
        .willRespondWith().status(422).headers(Map.of("Content-Type", "application/json"))
            .body(new PactDslJsonBody().stringValue("code", "COUPON_EXPIRED").stringType("message", "优惠券已过期"))
        .toPact();
}
```

两个提供者验证类结构一致，差异在 `@Provider` 名与 `@State` 方法。库存提供者：

```java
// src/test/java/com/example/inventory/provider/InventoryProviderPactTest.java（关键部分）
@Provider("inventory-service")
@PactBroker(url = "${pactbroker.url}", authentication = @PactBrokerAuth(token = "${pactbroker.token}"))
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@ActiveProfiles("pact")
class InventoryProviderPactTest {
    @LocalServerPort int port;
    @Autowired StockRepository stockRepository;
    @BeforeEach
    void setUp(PactVerificationContext context) { context.setTarget(new HttpTestTarget("localhost", port)); }
    @TestTemplate @ExtendWith(PactVerificationInvocationContextProvider.class)
    void verifyPacts(PactVerificationContext context) { context.verifyInteraction(); }
    @State("SKU-001 可用库存为 10")
    void stockIs10() { stockRepository.reset("SKU-001", 10); }
    @State("SKU-001 可用库存为 1")
    void stockIs1() { stockRepository.reset("SKU-001", 1); }
}
```

```java
// src/test/java/com/example/coupon/provider/CouponProviderPactTest.java（关键部分）
@Provider("coupon-service")
@PactBroker(url = "${pactbroker.url}", authentication = @PactBrokerAuth(token = "${pactbroker.token}"))
class CouponProviderPactTest {
    // port、setUp、verifyPacts 与库存提供者相同
    @State("优惠券 NEW10 有效且订单金额满 39 元")
    void new10Valid() { couponRepository.upsert("NEW10", new BigDecimal("39.00"), new BigDecimal("0.10"), LocalDate.now().plusDays(7)); }

    @State("优惠券 EXPIRED 已过期")
    void expired() { couponRepository.upsert("EXPIRED", new BigDecimal("0.00"), new BigDecimal("0.10"), LocalDate.now().minusDays(1)); }
}
```

执行与门禁：

```bash
# 1. 消费者：生成契约并发布（order-service）
mvn -B -ntp -Dtest='*PactTest' test
docker run --rm -v "$PWD/target/pacts:/pacts" -e PACT_BROKER_BASE_URL -e PACT_BROKER_TOKEN \
  pactfoundation/pact-cli:latest publish /pacts --consumer-app-version "$VERSION" --branch main
# 2. 提供者：验证并回写结果（inventory-service，coupon-service 同理）
mvn -B -ntp test -Dtest=InventoryProviderPactTest \
  -Dpactbroker.url="$PACT_BROKER_BASE_URL" -Dpactbroker.token="$PACT_BROKER_TOKEN" \
  -Dpact.verifier.publishResults=true -Dpact.provider.version="$PROVIDER_VERSION" -Dpact.provider.branch=main
# 3. 部署前门禁
pact-broker can-i-deploy --pacticipant inventory-service --version "$PROVIDER_VERSION" --to-environment production
```

预期输出（节选）：

```text
[INFO] Tests run: 4, Failures: 0, Errors: 0, Skipped: 0        # 消费者契约测试
[INFO] Verifying a pact between order-service (1.4.2) and inventory-service
[INFO]   Given SKU-001 可用库存为 1 ... has status code 409 (OK), has a matching body (OK)
[INFO] Tests run: 2, Failures: 0, Errors: 0, Skipped: 0        # 提供者验证
Computer says yes \o/                                          # can-i-deploy
CONNECTION STATUS REQUIRED FOR DEPLOYMENT: YES
```

### 9.3 案例结果

三个服务接入门禁后，消费者侧 4 个交互（库存 2 个、优惠券 2 个）在每次 `mvn test` 中约 6 秒跑完；提供者验证在独立测试库上约 20 秒。上线第二周，库存小组提交 `reservationId → id` 的 PR，提供者流水线的契约验证直接失败并指向 `$.reservationId` 字段缺失，改动在合并前改为“新增 `id` 并保留 `reservationId`”的扩展方案，消费者迁移后再删除旧字段；优惠券把 `discountAmount` 改成数字的 PR 同样被 `stringMatcher("discountAmount", "\\d+\\.\\d{2}", ...)` 拦下。错误码 `STOCK_INSUFFICIENT` 在补充失败交互契约后，被纳入提供者验证，未再出现误判。

复盘三个教训：第一，初版契约把 `reservationId`、`createdAt` 用 `stringValue` 写死，并把消费者不用的 `warehouseCode` 写进响应，一周内出现两次误报，改成类型匹配并删除无关字段后恢复稳定；第二，提供者测试类一开始标了 `@Transactional`，状态方法造的数据对 Web 线程不可见，验证全部 422，去掉后解决；第三，只覆盖成功路径时错误码变更无人发现，补上库存不足与优惠券过期两个失败交互后，错误语义也进入门禁。维护约定最终固化为：消费者拥有契约并随代码评审，提供者拥有状态与验证，`can-i-deploy` 不通过不部署，部署成功必须 `record-deployment`。
