---
title: "RestAssured接口自动化测试"
category: "06-测试"
---

# RestAssured接口自动化测试

> 这篇从接口测试的职责边界讲起，经过 curl/Bruno 手工验证、RestAssured 的 Maven 环境与首个测试、Given/When/Then 请求构造、状态码/业务码/Header/认证断言、JSONPath 与 JSON Schema 校验、401/403/404/409/422 与参数校验/分页/幂等场景、MockMvc 切片的边界、测试数据准备、Allure 报告与 CI 接入，最后落到排障表和一套订单接口的完整测试套件。
>
> 学完能独立用 Java 21 + Spring Boot 3.5 + Maven 为 REST 接口搭建可重复、可读、可接入 CI 的自动化测试，并从失败日志快速定位是请求、断言、数据还是环境的问题。

## 一、接口测试的定位与边界

![RestAssured接口自动化测试技术全景](./assets/01-RestAssured接口自动化测试/01-技术全景.svg)

接口测试绕过页面，直接对 HTTP 端点发请求、检查响应，验证“外部可观察的契约与业务结果”，而不是内部实现。

**核心判断**：接口自动化测试验证协议、契约、鉴权与跨层业务结果；单元测试能廉价覆盖的分支不要堆到接口层。涉及 HTTP 绑定、序列化、鉴权、事务边界、状态码语义和幂等性的场景，才值得放进接口测试套件。

### 1.1 接口测试验证什么

| 维度 | 验证内容 | 订单接口示例 |
|---|---|---|
| 协议与路由 | 方法、路径、Content-Type、405/415 | `POST /api/v1/orders` 返回 201 |
| 请求绑定与校验 | 必填、类型、范围、格式 | `quantity=0` 返回 422 并指出字段 |
| 响应契约 | 状态码、Header、JSON 结构与字段类型 | `Location` 头、订单响应 Schema |
| 业务结果 | 金额、状态等计算结果 | 2×19.90 + 1×5.00 = 44.80 |
| 认证与授权 | 401 未认证、403 越权 | bob 读取 alice 的订单返回 403 |
| 幂等与错误语义 | 重复提交、统一错误结构、错误码 | 同一 `Idempotency-Key` 只生成一单；`code=ORDER_NOT_FOUND` |

不放进接口测试：私有方法分支、SQL 与索引、缓存 Key 细节、前端渲染、第三方服务真实行为（用沙箱或 stub 替代）。

### 1.2 与集成测试、E2E 的分工

| 层级 | 启动什么 | 速度 | 主要覆盖 | 不覆盖 |
|---|---|---|---|---|
| E2E | 浏览器 + 全部前后端 | 分钟级 | 用户流程、页面与接口协同 | 边界分支、错误码细节 |
| 接口测试（RestAssured） | 真实服务进程/容器，走 HTTP | 秒级/用例 | 契约、校验、鉴权、业务结果 | 内部实现、第三方真实故障 |
| 集成测试（Testcontainers） | JVM 内测试 + 真实数据库/中间件 | 秒级 | 持久化、事务、消息收发 | 网关、真实网络链路 |
| 切片测试（MockMvc） | 只加载 Web 层，Mock 业务 Bean | 毫秒级 | 路由、绑定、校验、序列化、异常映射 | 真实端口、完整装配、数据库 |
| 单元测试 | 纯类 | 毫秒级 | 算法、金额、状态机分支 | HTTP 协议与序列化 |

![与集成测试、E2E 的分工](./assets/01-RestAssured接口自动化测试/02-与集成测试-E2E-的分工.svg)

接口测试一般针对已启动的服务实例发请求，地址由 `baseUrl` 参数传入：本地打 `http://localhost:8080`，CI 打 compose 起的容器，同一套用例两种环境复用。集成测试（Testcontainers 连接真实数据库与中间件）介于接口测试和单元测试之间，见第 7 章的边界对比。

### 1.3 版本基线与边界

> 版本基线（2026-11）：Java 21 LTS（Temurin 21.0.x）、Spring Boot 3.5.x、Maven 3.9.9+、JUnit 5.11+、RestAssured 5.5.x（`rest-assured`、`json-schema-validator`、`spring-mock-mvc` 同版本）、Allure 2.32.x、Bruno 2.x、curl 8.x。Spring Boot 3.5 对应 Spring Framework 6.2，替换 Bean 用 `@MockitoBean`，`@MockBean` 已弃用。

> 边界：本文只讲同步 HTTP + JSON 接口的功能自动化，不覆盖 gRPC、GraphQL、WebSocket 和消息队列协议；性能与安全测试只说明接口层如何配合。接口测试全绿不等于系统可上线——数据迁移、配置、外部依赖、前端交互仍需各自验证。

## 二、准备与最小验证

### 2.1 被测服务与接口清单

示例服务 `order-service`（Spring Boot 3.5，本地 8080）提供订单核心接口；`dev` profile 预置 `alice`、`bob`、`admin` 账号，CI 通过环境变量注入密码。

| 方法 | 路径 | 说明 | 成功状态 |
|---|---|---|---|
| POST | `/api/v1/auth/token` | 账号密码换取访问令牌 | 200 |
| POST | `/api/v1/orders` | 创建订单，要求 `Idempotency-Key` | 201 |
| GET | `/api/v1/orders/{orderId}` | 查询订单详情 | 200 |
| GET | `/api/v1/orders` | 分页查询，支持 `customerId`、`status`、`sort` | 200 |
| GET | `/actuator/health` | 健康检查（首个测试用） | 200 |

成功响应统一为 `{"code":"OK","message":"success","data":{...},"traceId":"..."}`；错误响应 `data` 为 `null`，`code` 是稳定错误码，字段校验失败时附 `errors` 数组。

### 2.2 手工验证：curl 与 Bruno

先用 curl 把接口打通，确认服务、端口、认证和请求体，这些命令也是排障时的复现用例。

```bash
# 取令牌（本地 dev 账号）
TOKEN=$(curl -fsS -X POST http://localhost:8080/api/v1/auth/token -H 'Content-Type: application/json' \
  -d '{"username":"alice","password":"alice-pass"}' | jq -r '.data.accessToken')

# 创建订单
curl -i -sS -X POST http://localhost:8080/api/v1/orders \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: 7b1f6c2e-4a1d-4f3e-9c2a-1f0e2d3c4b5a' \
  -d '{"customerId":"C-1001","items":[{"sku":"SKU-001","quantity":2,"unitPrice":"19.90"}]}'
```

预期输出（订单 ID 与时间每次不同）：

```text
HTTP/1.1 201
Location: /api/v1/orders/9f2c1d7e-5a44-4c1b-9a0e-6f8d3b2c1a90
Content-Type: application/json
{"code":"OK","message":"success","data":{"orderId":"9f2c1d7e-5a44-4c1b-9a0e-6f8d3b2c1a90","customerId":"C-1001","status":"CREATED","totalAmount":"39.80","createdAt":"2026-11-18T09:30:12Z","items":[{"sku":"SKU-001","quantity":2,"unitPrice":"19.90","subtotal":"39.80"}]},"traceId":"3f9c2a"}
```

Bruno 用于探索式调试和团队共享的手工集合，集合放 `bruno/` 进仓库，环境变量区分 `local` 与 `ci`；它可以带断言，但不是回归主力。

```javascript
// bruno/orders/create-order.bru 的 Tests 脚本
test("creates order with valid contract", function () {
  expect(res.getStatus()).to.equal(201);
  expect(res.getHeader("Location")).to.match(/^\/api\/v1\/orders\/[0-9a-f-]{36}$/);
  expect(res.getBody().data.status).to.equal("CREATED");
});
```

### 2.3 Maven 依赖与目录

接口测试命名 `*IT.java`，由 `maven-failsafe-plugin` 在 `verify` 阶段执行；单元测试 `*Test.java` 由 Surefire 在 `test` 阶段执行。这样 `mvn test` 不依赖运行中的服务，`mvn verify` 才跑接口测试。

```xml
<!-- pom.xml（测试相关片段） -->
<properties>
  <rest-assured.version>5.5.2</rest-assured.version>
  <allure.version>2.32.0</allure.version>
  <baseUrl>http://localhost:8080</baseUrl>   <!-- 必须有默认值，见下方说明 -->
</properties>
<dependencies>
  <dependency>
    <groupId>org.springframework.boot</groupId><artifactId>spring-boot-starter-test</artifactId><scope>test</scope>
  </dependency>
  <dependency>
    <groupId>io.rest-assured</groupId><artifactId>rest-assured</artifactId><version>${rest-assured.version}</version><scope>test</scope>
  </dependency>
  <dependency>
    <groupId>io.rest-assured</groupId><artifactId>json-schema-validator</artifactId><version>${rest-assured.version}</version><scope>test</scope>
  </dependency>
  <dependency>
    <groupId>io.qameta.allure</groupId><artifactId>allure-junit5</artifactId><version>${allure.version}</version><scope>test</scope>
  </dependency>
  <dependency>
    <groupId>io.qameta.allure</groupId><artifactId>allure-rest-assured</artifactId><version>${allure.version}</version><scope>test</scope>
  </dependency>
</dependencies>
<build><plugins>
    <plugin>
      <groupId>org.apache.maven.plugins</groupId><artifactId>maven-failsafe-plugin</artifactId><version>3.5.2</version>
      <executions><execution><goals><goal>integration-test</goal><goal>verify</goal></goals></execution></executions>
      <configuration><systemPropertyVariables><baseUrl>${baseUrl}</baseUrl></systemPropertyVariables></configuration>
    </plugin>
    <plugin>
      <groupId>io.qameta.allure</groupId><artifactId>allure-maven</artifactId><version>2.15.2</version>
      <configuration><reportVersion>${allure.version}</reportVersion></configuration>
    </plugin>
</plugins></build>
```

`<baseUrl>` 必须在 `<properties>` 给默认值：否则命令行不传时，failsafe 会把字面量 `${baseUrl}` 传进 JVM，覆盖代码里的默认地址。

```text
order-api-tests/
├── pom.xml  +  bruno/orders/create-order.bru
└── src/test/
    ├── java/com/example/order/api/{HealthIT,OrderCreateIT,OrderQueryIT,OrderSecurityIT,OrderValidationIT,OrderIdempotencyIT}.java
    ├── java/com/example/order/api/{support/ApiBase,support/TestData,model/CreateOrderRequest,web/OrderControllerSliceTest}.java
    └── resources/schemas/{order-response,error-response}.json
```

### 2.4 第一个测试与预期输出

```java
// src/test/java/com/example/order/api/HealthIT.java
package com.example.order.api;

import io.restassured.RestAssured;
import org.junit.jupiter.api.*;
import static io.restassured.RestAssured.given;
import static org.hamcrest.Matchers.equalTo;

class HealthIT {
    @BeforeAll
    static void setUp() {
        RestAssured.baseURI = System.getProperty("baseUrl", "http://localhost:8080");
        RestAssured.enableLoggingOfRequestAndResponseIfValidationFails(); // 仅失败时打印请求响应
    }
    @Test
    void healthEndpointReportsUp() {
        given().when().get("/actuator/health")
            .then().statusCode(200).body("status", equalTo("UP"));
    }
}
```

```bash
mvn -B -DbaseUrl=http://localhost:8080 -Dit.test=HealthIT verify
```

预期输出（节选）：

```text
[INFO] Tests run: 1, Failures: 0, Errors: 0, Skipped: 0
[INFO] BUILD SUCCESS
```

## 三、Given/When/Then 与请求构造

### 3.1 Given/When/Then 骨架

RestAssured 链式 API 对应 BDD 三段式：`given()` 准备请求规范与数据，`when()` 发 HTTP 调用，`then()` 校验响应。常用静态导入为 `RestAssured.given`、`Matchers.*`、`JsonSchemaValidator.matchesJsonSchemaInClasspath`、`Assertions.assertThat`。

```java
given().spec(jsonSpec(token)).header("Idempotency-Key", key).body(request)  // 准备
.when().post("/api/v1/orders")                                               // 发起调用
.then().statusCode(201).body("code", equalTo("OK"));                         // 断言响应
```

### 3.2 公共请求规范

把 `baseUri`、`Content-Type`、`Accept`、认证头和 Allure 过滤器收进 `RequestSpecification`，避免重复拼装和漏带令牌。

```java
// src/test/java/com/example/order/api/support/ApiBase.java
package com.example.order.api.support;

import io.qameta.allure.restassured.AllureRestAssured;
import io.restassured.builder.RequestSpecBuilder;
import io.restassured.specification.RequestSpecification;

public abstract class ApiBase {
    protected static final String BASE_URL = System.getProperty("baseUrl", "http://localhost:8080");
    protected static RequestSpecification jsonSpec(String token) {
        return new RequestSpecBuilder().setBaseUri(BASE_URL)
            .setContentType("application/json;charset=UTF-8").setAccept("application/json")
            .addHeader("Authorization", "Bearer " + token)
            .addFilter(new AllureRestAssured())   // 请求/响应附到 Allure 报告
            .build();
    }
}
```

### 3.3 请求构造速查

| 需求 | 写法 | 注意 |
|---|---|---|
| 查询 / 路径参数 | `.queryParam("page", 0)`；`.get("/api/v1/orders/{orderId}", orderId)` | 编码交给 RestAssured，不手拼 URL |
| Header / 令牌 | `.header("Idempotency-Key", key)`；`.auth().oauth2(token)` | `oauth2()` 自动加 `Bearer ` 前缀 |
| Basic / Cookie | `.auth().preemptive().basic(user, pass)`；`.cookie("SESSION", sid)` | 预发认证头用 `preemptive()` |
| JSON 请求体 | `.body(pojo)`、`.body(Map.of(...))` 或文本块 `"""..."""` | 需要正确的 `contentType` |
| 上传 / 日志 | `.multiPart("file", new File(path))`；`.log().ifValidationFails()` | 多部分上传不手动设 Content-Type |

### 3.4 请求体序列化：POJO、Map 与 JSON 文件

优先用 POJO（Java record），字段拼写由编译器检查；边界与异常输入用原始 JSON 文本块或 JSON 文件。

```java
// src/test/java/com/example/order/api/model/CreateOrderRequest.java
package com.example.order.api.model;

import com.fasterxml.jackson.annotation.JsonFormat;
import java.math.BigDecimal;
import java.util.List;

public record CreateOrderRequest(String customerId, List<OrderItem> items, String couponCode) {
    public record OrderItem(
        String sku, int quantity,
        // 金额在接口上按字符串传递，避免浮点精度和格式不一致
        @JsonFormat(shape = JsonFormat.Shape.STRING) BigDecimal unitPrice) {}
}
```

边界输入直接用 Java 文本块构造，例如 `String bad = """{"customerId":"C-1001","items":[{"sku":"SKU-001","quantity":0}]}""";`。

> 边界：RestAssured 自带 Jackson 序列化，不共享 Spring 容器的 `ObjectMapper`，日期格式与蛇形命名要显式配置；`ContentType.JSON` 与 `application/json;charset=UTF-8` 在个别服务端过滤器下行为不同，团队统一一种写法并写进公共 `jsonSpec`。

## 四、响应断言：状态码、业务码、Header 与认证

### 4.1 状态码、Header 与 Content-Type

```java
given().spec(jsonSpec(token)).header("Idempotency-Key", key).body(request)
.when().post("/api/v1/orders")
.then()
    .statusCode(201)
    .contentType("application/json")                 // 只比较媒体类型，忽略 charset
    .header("Location", matchesPattern("/api/v1/orders/[0-9a-f-]{36}"))
    .body("code", equalTo("OK"))
    .time(lessThan(3000L));                          // 粗粒度冒烟，不要卡得太紧
```

201 只说明“创建成功”，不能说明 `Location` 正确、金额算对、响应结构没变。状态码是第一断言，不是唯一断言。

### 4.2 业务码与统一响应结构

HTTP 状态码表达传输与资源语义，业务 `code` 表达具体结果；两者都断言，并且先断言错误响应结构，再断言具体错误码。

| 层次 | 断言内容 | 失败说明 |
|---|---|---|
| HTTP 状态与响应头 | 200/201/4xx、`Location`、`Content-Type`、`WWW-Authenticate` | 路由、鉴权、协议契约被破坏 |
| 响应 Schema | 字段齐全、类型正确 | 结构回归，最早发现破坏性变更 |
| 业务码与业务数据 | `code=OK` 或具体错误码；金额、状态、列表元素、归属 | 业务语义不符或数据访问错误 |

### 4.3 认证与鉴权断言

| 状态码 | 含义 | 触发场景 | 断言要点 |
|---|---|---|---|
| 401 | 未认证 | 缺令牌、过期、格式错误 | `WWW-Authenticate` 含 `Bearer`，`code=UNAUTHENTICATED` |
| 403 | 已认证但无权限 | 访问他人订单、角色不足 | `code=ACCESS_DENIED`，不泄露订单内容 |
| 404 | 资源不存在或不可见 | 不存在的订单 ID | `code=ORDER_NOT_FOUND`，`data` 为 `null` |

```java
// 401：不带令牌
given().contentType("application/json;charset=UTF-8").body(request)
.when().post("/api/v1/orders")
.then().statusCode(401)
    .header("WWW-Authenticate", containsString("Bearer"))
    .body("code", equalTo("UNAUTHENTICATED"));
```

不要用“状态码是 4xx”这种宽泛断言代替精确状态码，否则 401 被改成 403、404 被改成 500 都发现不了。

## 五、JSONPath 与 JSON Schema 校验

### 5.1 JSONPath 提取与 GPath 断言

| 路径 | 含义 | 示例结果 |
|---|---|---|
| `data.orderId` / `data.items[0].sku` | 单字段 / 数组首元素 | `"9f2c..."` / `"SKU-001"` |
| `data.items.size()` / `data.items.sku` | 数组长度 / 数组字段展开 | `2` / `["SKU-001","SKU-002"]` |
| `errors.find { it.field == 'items[0].quantity' }.message` | 按条件取元素 | `"must be greater than 0"` |

```java
JsonPath body = given().spec(jsonSpec(token))
.when().get("/api/v1/orders/{orderId}", orderId)
.then().statusCode(200)
    .body("data.items.sku", containsInAnyOrder("SKU-001", "SKU-002"))
    .body("data.items.quantity", everyItem(greaterThan(0))).extract().jsonPath();
assertThat(body.getString("data.totalAmount")).isEqualTo("44.80");
```

金额字段接口统一用字符串返回，测试直接精确比较；如果接口返回 JSON 数字，RestAssured 默认把小数解析成 `Float`，应先用 `getString` 取出再交给 `new BigDecimal(...)` 比较，不要写 `equalTo(39.80)` 赌精度。

### 5.2 JSON Schema 校验

`src/test/resources/schemas/order-response.json`：

```json
{
  "$schema": "http://json-schema.org/draft-07/schema#",
  "title": "OrderResponse", "type": "object",
  "required": ["code", "message", "data", "traceId"],
  "properties": {
    "code": { "const": "OK" }, "message": { "type": "string" }, "traceId": { "type": "string", "minLength": 1 },
    "data": {
      "type": "object",
      "required": ["orderId", "customerId", "status", "totalAmount", "createdAt", "items"],
      "properties": {
        "orderId": { "type": "string", "pattern": "^[0-9a-f-]{36}$" }, "customerId": { "type": "string" },
        "status": { "type": "string", "enum": ["CREATED", "PAID", "CANCELLED"] },
        "totalAmount": { "type": "string", "pattern": "^[0-9]+\\.[0-9]{2}$" },
        "createdAt": { "type": "string", "format": "date-time" },
        "items": {
          "type": "array", "minItems": 1,
          "items": {
            "type": "object", "required": ["sku", "quantity", "unitPrice", "subtotal"],
            "properties": {
              "sku": { "type": "string" }, "quantity": { "type": "integer", "minimum": 1 },
              "unitPrice": { "type": "string" }, "subtotal": { "type": "string" }
            },
            "additionalProperties": false
          }
        }
      }
    }
  }
}
```

错误响应另有 `schemas/error-response.json`：`required` 为 `code`、`message`、`traceId`，`data` 为 `null`，`errors` 是 `{field, message}` 数组。两个文件都放在 `src/test/resources/schemas/` 下。

```java
import static io.restassured.module.jsv.JsonSchemaValidator.matchesJsonSchemaInClasspath;

given().spec(jsonSpec(token))
.when().get("/api/v1/orders/{orderId}", orderId)
.then().statusCode(200)
    .body(matchesJsonSchemaInClasspath("schemas/order-response.json"));
```

Schema 里的 `additionalProperties: false` 是双刃剑：它挡住未评审的新字段，也会让合法的“只增字段”发布失败。若团队允许响应增量兼容，就删掉该约束，把破坏性判断交给契约测试或评审。

### 5.3 断言粒度与软断言

- 一个用例断言一个主题：成功创建用例断言状态码、关键字段和 Schema，不要把全部字段塞进一条链导致失败位置难读；集合用 `containsInAnyOrder`、`hasItem`、`everyItem`，不依赖数据库返回顺序，排序用例单独传 `sort` 并明确断言顺序；
- 需要一次看到全部差异时用 AssertJ 的 `SoftAssertions`：`soft.assertThat(...)` 连续断言后调用 `soft.assertAll()`；纯 Hamcrest 断言遇错即停。

## 六、状态码语义与业务场景验证

### 6.1 状态码语义速查

| 状态码 | 本项目含义 | 订单接口示例 | 错误码 |
|---|---|---|---|
| 400 | 请求无法解析或缺少必要头 | JSON 语法错误、缺 `Idempotency-Key` | `BAD_REQUEST`、`IDEMPOTENCY_KEY_REQUIRED` |
| 401 | 未认证或令牌无效 | 无令牌、过期令牌 | `UNAUTHENTICATED` |
| 403 | 已认证但无权限 | bob 查 alice 的订单 | `ACCESS_DENIED` |
| 404 | 资源不存在 | 不存在的订单 ID | `ORDER_NOT_FOUND` |
| 409 | 与当前资源状态冲突 | 同幂等键不同请求体 | `IDEMPOTENCY_KEY_REUSED` |
| 415 | 不支持的媒体类型 | 以 `text/plain` 提交 JSON | `UNSUPPORTED_MEDIA_TYPE` |
| 422 | 语法正确但字段语义不合法 | `quantity=0`、`items` 为空 | `VALIDATION_FAILED` |

400 与 422 的界线由团队定死并写进 API 文档：本项目把“解析失败、结构缺失”归 400，把“字段能解析但不满足业务约束”归 422。最怕同类错误时而 400 时而 422，测试无法稳定断言。

### 6.2 参数校验

```java
@Test   // 字段级校验：数量为 0 返回 422，errors 指出具体字段
void rejectsZeroQuantityWith422() {
    var request = new CreateOrderRequest(TestData.uniqueCustomerId("invalid"),
        List.of(new CreateOrderRequest.OrderItem("SKU-001", 0, new BigDecimal("19.90"))), null);
    given().spec(jsonSpec(TestData.token("alice")))
        .header("Idempotency-Key", UUID.randomUUID().toString()).body(request)
    .when().post("/api/v1/orders")
    .then().statusCode(422)
        .body(matchesJsonSchemaInClasspath("schemas/error-response.json"))
        .body("code", equalTo("VALIDATION_FAILED"))
        .body("errors.field", hasItem("items[0].quantity"))
        .body("errors.find { it.field == 'items[0].quantity' }.message",
              containsString("must be greater than 0"));
}

@Test   // 400：非法 JSON 语法；415：Content-Type 不支持
void rejectsMalformedJsonWith400AndTextPlainWith415() {
    given().spec(jsonSpec(TestData.token("alice")))
        .header("Idempotency-Key", UUID.randomUUID().toString())
        .body("{\"customerId\":\"C-1001\",\"items\":[")
    .when().post("/api/v1/orders")
    .then().statusCode(400).body("code", equalTo("BAD_REQUEST"));

    given().baseUri(BASE_URL).contentType("text/plain")
        .header("Authorization", "Bearer " + TestData.token("alice"))
        .body("{\"customerId\":\"C-1001\"}")
    .when().post("/api/v1/orders")
    .then().statusCode(415).body("code", equalTo("UNSUPPORTED_MEDIA_TYPE"));
}
```

### 6.3 分页接口

分页用例不断言“全库总数”，那会随环境和执行顺序变化；用独立 `customerId` 造数，只断言该客户名下的切片。

```java
String customerId = TestData.uniqueCustomerId("page");
for (int i = 0; i < 3; i++) {
    TestData.createOrder(TestData.token("alice"), UUID.randomUUID().toString(),
        TestData.sampleRequest(customerId));
}
JsonPath first = given().spec(jsonSpec(TestData.token("alice")))
    .queryParam("customerId", customerId).queryParam("page", 0)
    .queryParam("size", 2).queryParam("sort", "createdAt,desc")
.when().get("/api/v1/orders")
.then().statusCode(200).body("data.items", hasSize(2))
    .body("data.totalElements", equalTo(3)).body("data.totalPages", equalTo(2))
    .body("data.page", equalTo(0)).body("data.size", equalTo(2)).extract().jsonPath();

assertThat(first.getString("data.items[0].customerId")).isEqualTo(customerId);
```

分页参数本身也要有边界用例：`page=-1` 返回 400，`size=101` 返回 422 或 400（以文档为准），`size=0` 返回 400。排序断言依赖 `createdAt` 可区分时，可在创建间留出间隔或让服务端支持可注入时钟，不要在断言里写死时间。

### 6.4 幂等与重复提交

`POST /api/v1/orders` 要求 `Idempotency-Key`。服务端保存“键 → 请求哈希 + 响应”一段时间：同键同请求体重放原响应并加 `Idempotent-Replayed: true`；同键不同请求体返回 409；缺失键返回 400。

```java
@Test   // 同键同请求体：只有一个订单，第二次是重放
void idempotencyKeyReplaysSameOrder() {
    String token = TestData.token("alice");
    String key = UUID.randomUUID().toString();
    var request = TestData.sampleRequest(TestData.uniqueCustomerId("idem"));
    JsonPath first = TestData.createOrder(token, key, request);

    JsonPath replay = given().spec(jsonSpec(token))
        .header("Idempotency-Key", key).body(request)
    .when().post("/api/v1/orders")
    .then().statusCode(anyOf(is(200), is(201)))
        .header("Idempotent-Replayed", equalTo("true")).extract().jsonPath();

    assertThat(replay.getString("data.orderId")).isEqualTo(first.getString("data.orderId"));
    given().spec(jsonSpec(token)).queryParam("customerId", request.customerId())
    .when().get("/api/v1/orders")
    .then().statusCode(200).body("data.totalElements", equalTo(1));
}

@Test   // 同键不同请求体：409，不覆盖原订单
void sameKeyWithDifferentPayloadReturns409() {
    String token = TestData.token("alice");
    String key = UUID.randomUUID().toString();
    TestData.createOrder(token, key, TestData.sampleRequest(TestData.uniqueCustomerId("idem-a")));
    given().spec(jsonSpec(token)).header("Idempotency-Key", key)
        .body(TestData.sampleRequest(TestData.uniqueCustomerId("idem-b")))
    .when().post("/api/v1/orders")
    .then().statusCode(409).body("code", equalTo("IDEMPOTENCY_KEY_REUSED"));
}
```

> 边界：幂等键由客户端生成，每条用例必须用新 UUID，不能复用固定字符串；并发重复提交（两个线程同时发同一键）单独写低频并发用例并给足超时，不要放进每次提交都跑的核心套件。

## 七、MockMvc 切片测试及其边界

### 7.1 @WebMvcTest 切片测试

`@WebMvcTest` 只加载 Controller、`@ControllerAdvice`、参数校验和 Jackson，不启动端口、不连数据库。用 `@MockitoBean` 替换 Service；需要额外引入 `io.rest-assured:spring-mock-mvc`。

```java
// src/test/java/com/example/order/web/OrderControllerSliceTest.java（省略常规 import）
@WebMvcTest(OrderController.class) @Import(GlobalExceptionHandler.class)
@AutoConfigureMockMvc(addFilters = false)  // 专注 Web 层关过滤器；测安全规则则去掉并导入测试安全配置
class OrderControllerSliceTest {
    @Autowired MockMvc mockMvc;
    @MockitoBean OrderService orderService;
    @BeforeEach void setUp() { RestAssuredMockMvc.mockMvc(mockMvc); }

    @Test
    void returns422WhenQuantityIsZero() {
        given().contentType("application/json;charset=UTF-8")
            .body("""
                {"customerId":"C-1001","items":[{"sku":"SKU-001","quantity":0,"unitPrice":"19.90"}]}""")
        .when().post("/api/v1/orders")
        .then().statusCode(422).body("code", equalTo("VALIDATION_FAILED"))
            .body("errors[0].field", equalTo("items[0].quantity"))
            .body("errors[0].message", containsString("must be greater than 0"));
        verifyNoInteractions(orderService);  // 校验失败不进入业务层
    }
}
```

### 7.2 MockMvc 切片的能力边界

| 能力 | MockMvc 切片 | 真实 HTTP 接口测试 |
|---|---|---|
| 路由、参数绑定、Bean Validation | 能 | 能 |
| Jackson 序列化（Spring 配置的 ObjectMapper） | 能 | 能 |
| `@ControllerAdvice` 异常映射 | 能（需 `@Import`） | 能 |
| 安全过滤器规则 | 能（需导入 Security 配置） | 能 |
| 真实端口、超时、网关、完整装配与 profile | 不能 | 能 |
| 数据库、事务、缓存、Redis 幂等存储、客户端序列化差异 | 不能 | 能 |

选型规则：路由、校验注解、异常映射放 MockMvc 切片（毫秒级，`src/test/java` 由 `mvn test` 执行）；数据库、事务、缓存、真实鉴权链放接口测试（秒级）；纯算法放单元测试。切片通过只说明 Web 层映射对，不说明数据库约束、幂等存储、认证过滤链在真实环境正确。

## 八、测试数据准备与清理

### 8.1 造数方式对比

| 方式 | 适用场景 | 优点 | 风险 |
|---|---|---|---|
| 通过被测 API 造数 | 订单、用户等有业务入口的聚合 | 顺带验证创建链路，数据合法 | 造数接口坏了会连带失败 |
| 测试专用接口/管理端 | 需要特定状态（已支付、已取消） | 快、状态准确 | 需要服务端提供并维护 |
| SQL / Repository 直插、固定种子数据 | 造数接口不支持的前置条件、只读字典 | 可控、简单 | 耦合表结构、绕过校验、共享环境被改脏 |
| Testcontainers 独立实例 | 本地/CI 自包含回归 | 隔离最好，可随意清理 | 启动慢，需要 Docker |

主路径（创建、查询、幂等）优先用 API 造数；固定种子只读数据不用于会被修改的测试。

### 8.2 唯一数据与清理

- 每次测试运行生成短 `RUN_ID`，可写数据的客户 ID、SKU、优惠券都带该前缀（如 `C-IT-alice-7f3a9c21`）；用例只操作自己 `RUN_ID` 下的数据，列表断言加 `customerId` 过滤，避免共享环境其他数据污染；
- 有删除接口时在 `@AfterEach` 清理；没有时依赖清理任务按前缀回收，禁止在共享环境 `TRUNCATE`；
- 令牌用 `ConcurrentHashMap` 按用户名缓存，整轮只换一次；密码从系统属性或环境变量读取，CI 用 Secret 注入。

### 8.3 测试数据工具类

```java
// src/test/java/com/example/order/api/support/TestData.java
package com.example.order.api.support;

import com.example.order.api.model.CreateOrderRequest;
import io.restassured.path.json.JsonPath;
import java.math.BigDecimal;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;
import static io.restassured.RestAssured.given;

public final class TestData {
    private static final String RUN_ID = UUID.randomUUID().toString().substring(0, 8);
    private static final Map<String, String> TOKENS = new ConcurrentHashMap<>();
    private TestData() {}
    public static String uniqueCustomerId(String label) { return "C-IT-" + label + "-" + RUN_ID; }
    public static CreateOrderRequest sampleRequest(String customerId) {
        return new CreateOrderRequest(customerId,
            List.of(new CreateOrderRequest.OrderItem("SKU-001", 2, new BigDecimal("19.90")),
                    new CreateOrderRequest.OrderItem("SKU-002", 1, new BigDecimal("5.00"))), null);
    }
    public static String token(String username) {
        return TOKENS.computeIfAbsent(username, name -> {
            String password = System.getProperty(name + ".password",
                System.getenv().getOrDefault(name.toUpperCase() + "_PASSWORD", name + "-pass"));
            return given().baseUri(ApiBase.BASE_URL).contentType("application/json;charset=UTF-8")
                .body(Map.of("username", name, "password", password))
            .when().post("/api/v1/auth/token")
            .then().statusCode(200).extract().path("data.accessToken");
        });
    }

    public static JsonPath createOrder(String token, String key, CreateOrderRequest request) {
        return given().spec(ApiBase.jsonSpec(token)).header("Idempotency-Key", key).body(request)
            .when().post("/api/v1/orders")
            .then().statusCode(201).extract().jsonPath();
    }
}
```

## 九、Allure 报告与 CI 接入

### 9.1 Allure 注解与 HTTP 附件

```java
// 用例标注：报告按功能/故事分组，并标出严重级别与负责人
@Feature("订单接口") @Story("创建订单") @Owner("order-team")
class OrderCreateIT extends ApiBase {
    @Test @Severity(SeverityLevel.BLOCKER) @DisplayName("创建订单返回 201 与合法响应结构")
    void createsOrder() {
        // ... 请求与断言 ...
        Allure.addAttachment("created orderId", orderId);   // 关键上下文附到报告
    }
}
```

`allure-rest-assured` 的 `AllureRestAssured` 过滤器把每次请求的方法、URL、头、体和响应附到用例下，失败时不用翻 CI 日志就能看到实际返回。`@Step` 可把多步动作（准备用户 → 创建订单 → 查询列表）拆成报告里的步骤。

### 9.2 生成与查看报告

```bash
mvn -B -ntp -DbaseUrl=http://localhost:8080 verify
mvn -B -ntp allure:report
```

预期输出（节选，示例）：

```text
[INFO] Tests run: 14, Failures: 0, Errors: 0, Skipped: 0
[INFO] Generating report about 14 test cases from /work/order-api-tests/target/allure-results
[INFO] BUILD SUCCESS
```

报告默认生成在 `target/site/allure-maven-plugin/index.html`；`mvn allure:serve` 启动临时服务并自动打开。原始结果在 `target/allure-results`，CI 上传该目录即可在其他环境重新生成报告。

### 9.3 CI 接入

```yaml
# .github/workflows/api-tests.yml
name: api-tests
on: [push, pull_request]
jobs:
  api-test:
    runs-on: ubuntu-24.04
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-java@v4
        with: { distribution: temurin, java-version: '21', cache: maven }
      - run: docker compose -f docker-compose.test.yml up -d --wait   # 等服务健康检查通过
      - env:   # 密码来自 GitHub Secrets，不落仓库
          ALICE_PASSWORD: ${{ secrets.TEST_ALICE_PASSWORD }}
          BOB_PASSWORD: ${{ secrets.TEST_BOB_PASSWORD }}
        run: mvn -B -ntp -DbaseUrl=http://localhost:8080 verify
      - if: always()
        run: mvn -B -ntp allure:report
      - uses: actions/upload-artifact@v4
        if: always()
        with: { name: allure-results, path: target/allure-results }
```

要点：`docker compose up -d --wait` 依赖 compose 里的 `healthcheck`，不用固定 `sleep`；测试失败时仍生成并上传报告（`if: always()`）；不配置自动重试，不稳定用例必须修复；`baseUrl` 由环境决定，不写死在代码里。

> 边界：CI 的接口测试打每次独立启动的容器与数据库，不要指向共享测试环境；共享环境数据不可控，会出现“本机能过、CI 偶发失败”。Secret 只在 env 中引用，禁止 `echo` 或写进 `pom.xml`。

## 十、常见故障排查

### 10.1 现象速查表

| 现象 | 原因 | 第一条检查 |
|---|---|---|
| 期望 201 实际 415 | 未设 `Content-Type`，POJO 被当 `text/plain`；或 charset 不匹配 | `given().log().headers()` 看请求头，用 curl 复现 |
| 期望 201 实际 400 | 字段名/类型/日期格式不符，或缺必填头 | 对照失败日志的请求体与 curl 成功样例 |
| 401 但明明带了令牌 | 令牌过期、`Bearer ` 前缀重复、用错环境账号 | 看 `Authorization` 头是否恰有一个 `Bearer` |
| 403 | 用 bob 的令牌访问 alice 的资源，或角色不匹配 | 核对造数账号与查询账号 |
| 404 | 缺 context-path、`basePath` 重复、ID 拼错 | `given().log().uri()` 看最终 URL |
| `Connection refused` | 服务未启动、端口不是 8080、容器健康假通过 | `curl -i http://localhost:8080/actuator/health`；`lsof -i :8080` |
| 本机通过、CI 失败 | 依赖共享环境数据、并发改脏、时区/语言差异 | 干净环境同命令复跑；查断言是否引用固定总数或时间 |
| JSON Schema 校验失败 | Schema 过期，或 `additionalProperties: false` 拒绝新增字段 | 打印响应体，对照 Schema 的 `required` 与 `properties` |
| 金额 39.8 vs 39.80 断言失败 | JSON 数字被解析为 Float，或接口返回数字 | `getString` 后 `BigDecimal` 比较；统一金额字符串 |
| 幂等用例偶发失败 | 复用固定幂等键，或键已过期 | 每用例生成新 UUID；查服务端幂等记录 TTL |
| 分页总数不对 / Allure 无用例 | 断言全库 `totalElements` 被其他数据污染；漏 `allure-junit5` | 列表加 `customerId` 过滤；`ls target/allure-results` |
| 响应时间断言偶发失败 | `.time()` 阈值过紧或 CI 机器抖动 | 放宽或删除时间断言，性能用压测工具单独测 |

### 10.2 典型故障处理

**400/415：先看实际请求。** 失败日志给出完整请求头与请求体。415 多数是没设 `contentType`，或 `body(String)` 时未显式声明 JSON；400 多数是字段拼写、金额发送成数字而服务端要求字符串、时间格式不一致。用 curl 把日志里的请求原样重放，能快速区分是测试构造问题还是服务端问题。

**序列化：测试端和服务端不是同一个 ObjectMapper。** RestAssured 用自己的 Jackson 配置，Spring 用容器里的 `ObjectMapper`。日期、`BigDecimal`、下划线/驼峰命名、空值字段是否输出，两边都可能不同。测试 DTO 用注解明确格式，不要假设两边一致。

**鉴权：令牌只取一次并缓存。** 每个用例都请求 `/auth/token` 既慢又可能触发限流；缓存后注意 TTL，长套件可在 401 时刷新一次。`auth().oauth2(token)` 自动加 `Bearer `，手写 `Authorization` 时不要重复拼接。

**端口与服务地址。** 本地 8080 可能被占用，用 `lsof -i :8080` 确认；容器映射到其他宿主端口时用 `-DbaseUrl` 传入。CI 等服务就绪用健康检查，不要 `sleep 5`。

**测试数据。** 固定客户 ID 会在共享环境被反复消耗或污染列表；所有可写数据带 `RUN_ID`，列表断言按 `customerId` 过滤。造数失败时先看造数接口响应，不要把“前置创建失败”误判成被测接口失败。

**断言过严。** 不断言 `createdAt` 等于固定时间、不整体 `equalTo` 整个 JSON、不要求响应时间必须小于 100ms、不依赖未承诺的字段顺序。精确断言语义字段，结构用 Schema，集合用无序匹配。

> 边界：排障先判断问题在“请求没发对、服务端返回错、还是断言写错”。前两者改测试构造或报缺陷，第三者改断言；不要用放宽断言来掩盖服务端回归。

## 十一、最佳实践案例

![RestAssured接口自动化测试案例执行流程](./assets/01-RestAssured接口自动化测试/03-案例执行流程.svg)

### 11.1 案例背景

`order-service` 由 3 人维护（Spring Boot 3.5 + MySQL + Redis），提供创建、查询、分页与令牌接口。此前回归靠 Postman 手工执行，一轮约 2 天；上线后陆续出现过三个问题：客户 B 能查到客户 A 的订单（越权）、网络重试导致同一订单创建两次（重复下单）、`19.90 × 3` 出现金额分位偏差。团队要求核心订单接口自动化回归 5 分钟内跑完，每次 PR 自动执行，失败时在 Allure 报告直接看到请求与响应；不引入商业工具，CI 用 GitHub Actions，同一套用例本地和 CI 都能跑。

### 11.2 案例实操

目录见 2.3，公共规范见 3.2，造数工具见 8.3，DTO 见 3.4，Schema 见 5.2。测试类分工：`OrderCreateIT`（创建与 Schema）、`OrderQueryIT`（查询与分页）、`OrderValidationIT`（422/400/415，见 6.2）、`OrderSecurityIT`（401/403/404）、`OrderIdempotencyIT`（重放与 409，见 6.4）。下面给出创建与安全两组完整用例。

```java
// src/test/java/com/example/order/api/OrderCreateIT.java（省略常规 import）
@Feature("订单接口") @Story("创建订单") @Owner("order-team")
class OrderCreateIT extends ApiBase {
    @Test @Severity(SeverityLevel.BLOCKER)
    @DisplayName("创建订单返回 201、Location、Schema 与正确金额")
    void createsOrder() {
        String customerId = TestData.uniqueCustomerId("create");
        var request = TestData.sampleRequest(customerId);   // 2×19.90 + 1×5.00
        JsonPath body = given().spec(jsonSpec(TestData.token("alice")))
                .header("Idempotency-Key", UUID.randomUUID().toString()).body(request)
            .when().post("/api/v1/orders")
            .then().statusCode(201)
                .contentType("application/json")
                .header("Location", matchesPattern("/api/v1/orders/[0-9a-f-]{36}"))
                .body(matchesJsonSchemaInClasspath("schemas/order-response.json"))
                .body("code", equalTo("OK")).body("data.customerId", equalTo(customerId))
                .body("data.status", equalTo("CREATED")).body("data.totalAmount", equalTo("44.80"))
                .body("data.items.subtotal", contains("39.80", "5.00")).extract().jsonPath();
        String orderId = body.getString("data.orderId");
        Allure.addAttachment("created orderId", orderId);
        assertThat(orderId).matches("[0-9a-f-]{36}");
    }
}
```

```java
// src/test/java/com/example/order/api/OrderSecurityIT.java（省略常规 import）
@Feature("订单接口") @Story("认证与授权")
class OrderSecurityIT extends ApiBase {
    private String createAliceOrder(String label) {
        return TestData.createOrder(TestData.token("alice"), UUID.randomUUID().toString(),
            TestData.sampleRequest(TestData.uniqueCustomerId(label))).getString("data.orderId");
    }
    @Test
    void ownerCanReadOrder() {
        String orderId = createAliceOrder("owner");
        given().spec(jsonSpec(TestData.token("alice")))
        .when().get("/api/v1/orders/{orderId}", orderId)
        .then().statusCode(200)
            .body(matchesJsonSchemaInClasspath("schemas/order-response.json"))
            .body("data.orderId", equalTo(orderId)).body("data.totalAmount", equalTo("44.80"));
    }
    @Test
    void otherCustomerGets403WithoutOrderContent() {
        String orderId = createAliceOrder("forbid");
        given().spec(jsonSpec(TestData.token("bob")))
        .when().get("/api/v1/orders/{orderId}", orderId)
        .then().statusCode(403)
            .body(matchesJsonSchemaInClasspath("schemas/error-response.json"))
            .body("code", equalTo("ACCESS_DENIED")).body("data", nullValue());
    }
    @Test
    void unknownOrderReturns404AndMissingTokenReturns401() {
        given().spec(jsonSpec(TestData.token("alice")))
        .when().get("/api/v1/orders/{orderId}", UUID.randomUUID())
        .then().statusCode(404).body("code", equalTo("ORDER_NOT_FOUND")).body("data", nullValue());
        given().baseUri(BASE_URL).contentType("application/json;charset=UTF-8")
            .body(TestData.sampleRequest(TestData.uniqueCustomerId("anon")))
        .when().post("/api/v1/orders")
        .then().statusCode(401).body("code", equalTo("UNAUTHENTICATED"));
    }
}
```

执行并生成报告：

```bash
mvn -B -ntp -DbaseUrl=http://localhost:8080 verify
mvn -B -ntp allure:report
open target/site/allure-maven-plugin/index.html   # macOS 打开报告
```

预期输出（节选，时间为示例）：

```text
[INFO] Tests run: 14, Failures: 0, Errors: 0, Skipped: 0
[INFO] Generating report about 14 test cases from /work/order-api-tests/target/allure-results
[INFO] BUILD SUCCESS
```

### 11.3 案例结果

14 条接口用例在本机连接 docker compose 测试栈耗时约 72 秒（首次拉镜像不计），GitHub Actions 上约 2 分 40 秒，满足“5 分钟内、每次 PR 执行”。套件上线第一周复现并确认三个历史缺陷：越权查询（403 用例实际返回 200 且带订单内容）、重复下单（重放用例发现列表出现两条订单）、`19.90 × 3` 金额精度（金额字符串断言失败为 `59.699999`）；每个缺陷在 Allure 报告里都能直接看到请求头、请求体、响应状态与响应体。

复盘经验：`createdAt` 只校验格式与非空，不断言固定值；列表与分页断言绑定本用例的 `customerId`，否则共享环境随机失败；响应时间只留 3 秒宽松上限，不做性能结论；幂等用例每条新 UUID 键，令牌整轮缓存一次。下一步补充服务间契约测试：订单服务依赖的库存与优惠券接口由消费者驱动契约约束，避免提供者改字段时直到联调才发现，见《Pact消费者驱动契约测试》。
