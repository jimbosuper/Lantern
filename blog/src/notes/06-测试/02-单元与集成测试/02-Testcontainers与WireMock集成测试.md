---
title: "Testcontainers与WireMock集成测试"
category: "06-测试"
---

# Testcontainers与WireMock集成测试

> 这篇从集成测试的边界讲起，先确认哪些依赖必须真实、哪些用替身，再落地 Testcontainers 的容器生命周期、PostgreSQL/MySQL/Redis/Kafka 容器、等待策略、复用与清理，随后覆盖数据库迁移、事务、数据隔离与回滚、Spring Boot 接入、WireMock 的 stub、匹配、延迟、故障注入与请求验证，最后给出 CI 编排、故障排查和一个订单服务连真实 MySQL、用 WireMock 模拟库存服务超时与失败的完整案例。
>
> 学完能独立搭建可重复、可并行、可在 CI 稳定运行的集成测试，并能按现象定位容器起不来、镜像版本不匹配、等待策略失效、端口冲突和残留容器等问题。

## 一、集成测试的边界与替身决策

![Testcontainers与WireMock集成测试技术全景](./assets/02-Testcontainers与WireMock集成测试/01-技术全景.svg)

核心判断：集成测试验证的是**组件与真实基础设施、外部协议之间的接缝**——SQL 方言、迁移脚本、事务传播、JSON 序列化、连接池、HTTP 超时与重试——不是把整个生产拓扑搬进测试。需要真实数据库才能暴露的问题，用 Testcontainers 起真实数据库；外部合作方的 HTTP 服务不在你的控制范围内，用 WireMock 模拟其协议行为。

![一、集成测试的边界与替身决策](./assets/02-Testcontainers与WireMock集成测试/02-一-集成测试的边界与替身决策.svg)

| 依赖 | 集成测试里的选择 | 理由 |
|---|---|---|
| 关系数据库 | 真实容器（MySQL 8.4 / PostgreSQL 17） | 方言、索引、锁、JSON 列、约束只有真实数据库一致 |
| 内存数据库 H2 | 不用 | 兼容模式仍与 MySQL 有差异，迁移脚本和 SQL 换到生产会挂 |
| Redis | 真实容器 | 过期、Lua 脚本、序列化和连接行为与真实一致 |
| Kafka | 真实容器（KRaft） | 分区、消费组、序列化、重投递语义需要 broker 验证 |
| 外部 HTTP 服务（库存、支付） | WireMock | 可控地制造超时、5xx、重试、错误报文，不依赖对方环境 |
| 公司内部另一个微服务 | 契约测试 + WireMock | 端到端联调放在独立环境，集成测试追求可重复 |
| 文件系统、临时目录 | JUnit `@TempDir` | 无需容器，隔离足够 |

为什么不用 H2 代替 MySQL：H2 没有 MySQL 的 `JSON` 列行为、`utf8mb4` 排序规则、`INSERT ... ON DUPLICATE KEY UPDATE`、索引长度限制和 InnoDB 锁语义。用 H2 跑通的迁移脚本和 Repository 测试，迁移到真实 MySQL 时经常在启动阶段就失败。另一个常见借口是“容器测试太慢”，实测单个 MySQL 容器冷启动约 8–15 秒，类级共享容器后每个测试类只付一次成本。

> 边界：集成测试不追求覆盖所有业务分支，那是单元测试的职责；也不替代契约测试与端到端测试。命名上用 `*IT` 交给 Failsafe，在 `mvn verify` 执行，避免拖慢每次 `mvn test`。

## 二、环境与最小验证

> 版本基线（2026-11）：Java 21 LTS、Spring Boot 3.5.6、Testcontainers for Java 1.21.x（由 Spring Boot BOM 管理）、WireMock 3.13.x（不在 Boot BOM 中，需显式版本）、MySQL 8.4 LTS、PostgreSQL 17、Redis 7.4、Apache Kafka 4.0（KRaft 模式）、Docker Engine 29.x 或 Docker Desktop 4.x / OrbStack；CI 使用 ubuntu-24.04 runner。

### 2.1 Docker 检查与资源要求

```bash
# 命令行（项目根目录）：确认 Docker daemon 可达与资源
docker info --format 'Server {{.ServerVersion}} | Memory {{.MemTotal}} | CPUs {{.NCPU}}'
docker ps
```

预期输出（示例，内存单位字节）：

```text
Server 29.0.0 | Memory 8375189504 | CPUs 8
CONTAINER ID   IMAGE     COMMAND   CREATED   STATUS    PORTS     NAMES
```

建议给 Docker 至少 4 核 CPU、8 GB 内存、20 GB 磁盘空闲：同时跑 MySQL 与 Kafka 时内存低于 6 GB 容易在等待策略处超时。Linux 上确认当前用户在 `docker` 组（`id -nG | grep docker`），macOS 确认 Docker Desktop 或 OrbStack 已启动；Testcontainers 通过 `DOCKER_HOST`、`~/.testcontainers.properties` 或默认 `/var/run/docker.sock` 找到 daemon。

### 2.2 Maven 依赖

```xml
<!-- pom.xml（依赖片段，基于第一篇 POM；Testcontainers 版本由 Boot BOM 管理） -->
<dependency><groupId>org.springframework.boot</groupId><artifactId>spring-boot-starter-web</artifactId></dependency>
<dependency><groupId>org.springframework.boot</groupId><artifactId>spring-boot-starter-test</artifactId><scope>test</scope></dependency>
<!-- Spring Boot 3.1+ 的 @ServiceConnection 支持 -->
<dependency><groupId>org.springframework.boot</groupId><artifactId>spring-boot-testcontainers</artifactId><scope>test</scope></dependency>
<dependency><groupId>org.testcontainers</groupId><artifactId>junit-jupiter</artifactId><scope>test</scope></dependency>
<dependency><groupId>org.testcontainers</groupId><artifactId>mysql</artifactId><scope>test</scope></dependency>
<!-- WireMock 不在 Boot BOM 中；standalone 自带 Jetty，避免与 Spring 依赖冲突 -->
<dependency><groupId>org.wiremock</groupId><artifactId>wiremock-standalone</artifactId><version>3.13.1</version><scope>test</scope></dependency>
```

用到 PostgreSQL、Kafka 时再加 `org.testcontainers:postgresql`、`org.testcontainers:kafka`，版本同样由 Boot BOM 管理，不写 `<version>`。Flyway 连 MySQL 需要 `org.flywaydb:flyway-core` 与 `org.flywaydb:flyway-mysql` 两个依赖。

### 2.3 第一个容器集成测试

```java
// src/test/java/com/example/order/smoke/RedisContainerIT.java
package com.example.order.smoke;
import org.junit.jupiter.api.Test;
import org.testcontainers.containers.GenericContainer;
import org.testcontainers.containers.wait.strategy.Wait;
import org.testcontainers.junit.jupiter.*;
import org.testcontainers.utility.DockerImageName;
import static org.assertj.core.api.Assertions.assertThat;

@Testcontainers
class RedisContainerIT {
    @Container
    static GenericContainer<?> redis = new GenericContainer<>(DockerImageName.parse("redis:7.4-alpine"))
            .withExposedPorts(6379)
            .waitingFor(Wait.forLogMessage(".*Ready to accept connections tcp.*", 1));
    @Test
    void startsRedisAndExposesMappedPort() {
        assertThat(redis.isRunning()).isTrue();
        assertThat(redis.getMappedPort(6379)).isPositive();
        System.out.printf("redis => %s:%d%n", redis.getHost(), redis.getMappedPort(6379));
    }
}
```

Failsafe 配置见 6.2 节，运行并查看预期输出：

```bash
# 命令行（项目根目录）
mvn -B verify -Dit.test=RedisContainerIT
```

预期输出（节选，镜像首次拉取会更慢）：

```text
[INFO] Running com.example.order.smoke.RedisContainerIT
... Container redis:7.4-alpine started in 2.1 seconds
redis => localhost:32771
[INFO] Tests run: 1, Failures: 0, Errors: 0, Skipped: 0, Time elapsed: 4.036 s -- in com.example.order.smoke.RedisContainerIT
[INFO] BUILD SUCCESS
```

> 边界：Testcontainers 需要本机有可用的 Docker daemon，CI 必须提供 Docker（见第九节），它不是纯 JVM 内存测试库。其他语言的对应工具是 Python 的 `testcontainers-python` + `pytest`、Go 的 `testcontainers-go` + `go test`、Rust 的 `testcontainers` crate + `cargo test`，思路相同：测试进程通过 Docker API 起真实依赖，结束时清理。

## 三、Testcontainers 生命周期与容器管理

核心判断：Testcontainers 的生命周期就是容器的生命周期。测试代码只负责声明镜像、端口、等待策略和何时启动，删除容器由 JUnit 扩展、`stop()` 和 Ryuk 资源回收器三件事保证。

![三、Testcontainers 生命周期与容器管理](./assets/02-Testcontainers与WireMock集成测试/03-三-Testcontainers-生命周.svg)

### 3.1 @Container 与手动管理

| 写法 | 启动时机 | 适用场景 |
|---|---|---|
| `@Container static` + `@Testcontainers` | 类中第一个测试前一次，类结束后停止 | 一个测试类内共享，最常用 |
| `@Container` 非 static | 每个测试方法启动、停止 | 需要绝对干净状态的单测方法，代价大 |
| `@ServiceConnection` + `@Container static` | 同 `static`，Spring Boot 自动注入连接信息 | Boot 3.1+ 集成测试，省去 `@DynamicPropertySource` |

手动单例模式用 `static { MYSQL.start(); }` 在类加载时启动容器，并在 JVM 退出时停止或交给 Ryuk 回收；`public static final MySQLContainer<?>` 字段配合抽象基类即可被所有子类共享（见第五节）。镜像必须写明确版本（`mysql:8.4`、`redis:7.4-alpine`），禁止 `latest`；公司内网统一在镜像名前加仓库前缀，或设置 `~/.testcontainers.properties` 的 `hub.image.name.prefix`。需要固定平台时用 `.withCreateContainerCmdModifier(cmd -> cmd.withPlatform("linux/amd64"))`，但 Apple Silicon 上走模拟层会明显变慢。

### 3.2 等待策略

容器 `start()` 返回只代表进程已创建，不代表服务可用。等待策略选错，测试会间歇性 `Connection refused`。

| 策略 | 写法 | 适用 | 注意 |
|---|---|---|---|
| 端口监听（默认） | `Wait.forListeningPort()` | 进程监听端口即就绪 | 端口先打开、初始化后完成时会过早通过 |
| 日志匹配 | `Wait.forLogMessage(".*Ready to accept connections.*", 1)` | Redis、Nginx 等有明确启动日志 | 正则依赖镜像日志版本 |
| HTTP 探测 | `Wait.forHttp("/actuator/health").forStatusCode(200)` | HTTP 服务容器 | 需指定 `forPort` 与超时 |
| 镜像健康检查 | `Wait.forHealthcheck()` | 镜像内置 `HEALTHCHECK` | 镜像没有定义时会报错 |
| 容器内置策略 | `MySQLContainer`、`KafkaContainer` 自带 | 官方数据库与 Kafka 容器 | 用 `withStartupTimeout` 调整上限 |
| 固定 `Thread.sleep` | 不推荐 | 无 | 慢机器一定失败，快机器浪费时间 |

调整启动超时用 `withStartupTimeout(Duration.ofMinutes(3))`，CI 机器慢或 Kafka 首次启动时尤其需要。

### 3.3 复用与清理

`withReuse(true)` 让容器在 JVM 退出后保留并供下次测试复用，前提是在 `~/.testcontainers.properties` 写 `testcontainers.reuse.enable=true`。复用只适合本机反复调试同一个测试类；**CI 禁止开启复用**，否则上一个流水线的数据与配置会泄漏到下一个。即使本地复用，也要在每个测试前清理数据，不能假设数据库是空的。

清理的三个检查点：`@Container` 字段在测试类结束后自动 `stop()`；手动单例注册 shutdown hook 或 `@AfterAll` 停止；JVM 被 `kill -9` 时 Ryuk 容器按 `org.testcontainers=true` 标签回收。若 Ryuk 也被网络或权限挡住，只能手工清理：`docker ps -a --filter label=org.testcontainers=true` 与 `docker ps -a --filter ancestor=testcontainers/ryuk`（完整排查见 10.5 节）。

> 边界：不要关闭 Ryuk（`TESTCONTAINERS_RYUK_DISABLED=true`）来“解决”启动问题，除非是在无外网、无法拉取 Ryuk 镜像的隔离环境并且已有外部清理任务。`docker container prune` 会删除所有已停止容器，只应在开发机确认没有其他需要保留的容器后执行。

## 四、常用容器：PostgreSQL、MySQL、Redis 与 Kafka

| 容器 | 依赖模块 | 镜像基线 | 默认端口 | 连接信息 |
|---|---|---|---|---|
| `PostgreSQLContainer` | `postgresql` | `postgres:17-alpine` | 5432 | `getJdbcUrl()` / `@ServiceConnection` |
| `MySQLContainer` | `mysql` | `mysql:8.4` | 3306 | `getJdbcUrl()` / `@ServiceConnection` |
| `GenericContainer`（Redis） | 核心即可 | `redis:7.4-alpine` | 6379 | `getHost()` + `getMappedPort(6379)` |
| `KafkaContainer` | `kafka` | `apache/kafka:4.0.0` | 9092 | `getBootstrapServers()` / `@ServiceConnection` |

```java
// src/test/java/com/example/order/support/PostgresSupport.java
@Testcontainers
abstract class PostgresSupport {
    @Container
    @ServiceConnection   // Boot 自动配置 spring.datasource.*
    static PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>("postgres:17-alpine")
            .withDatabaseName("orderdb").withUsername("order").withPassword("order-test-pwd");
}
```

MySQL 同样用 `@Container @ServiceConnection static MySQLContainer<?> mysql = new MySQLContainer<>("mysql:8.4")`，再按需 `withDatabaseName/withUsername/withPassword`、`withUrlParam("connectionTimeZone", "UTC")` 与 `withConfigurationOverride("mysql")`（对应 `src/test/resources/mysql/my.cnf`）。MySQL 8.4 要点：镜像带 `utf8mb4` 字符集（`withCommand("--character-set-server=utf8mb4", "--collation-server=utf8mb4_0900_ai_ci")` 或自定义 `my.cnf`）；时间统一用 UTC；`mysql:8.0` 与 `8.4` 默认认证插件不同，驱动不匹配会在连接阶段报 `Public Key Retrieval is not allowed`，用 `allowPublicKeyRetrieval=true` 或升级驱动解决。

```java
// src/test/java/com/example/order/support/RedisSupport.java（Redis 用 GenericContainer）
@Testcontainers
abstract class RedisSupport {
    @Container
    static GenericContainer<?> REDIS = new GenericContainer<>(DockerImageName.parse("redis:7.4-alpine"))
            .withExposedPorts(6379)
            .waitingFor(Wait.forLogMessage(".*Ready to accept connections tcp.*", 1));
    @DynamicPropertySource
    static void redisProps(DynamicPropertyRegistry registry) {
        registry.add("spring.data.redis.host", REDIS::getHost);
        registry.add("spring.data.redis.port", () -> REDIS.getMappedPort(6379));
    }
}
```

```java
// src/test/java/com/example/order/support/KafkaSupport.java
@Testcontainers
abstract class KafkaSupport {
    @Container @ServiceConnection   // 自动配置 spring.kafka.bootstrap-servers
    static KafkaContainer KAFKA = new KafkaContainer(DockerImageName.parse("apache/kafka:4.0.0"))
            .withStartupTimeout(Duration.ofMinutes(3));
    @DynamicPropertySource
    static void kafkaProps(DynamicPropertyRegistry registry) {
        registry.add("spring.kafka.consumer.auto-offset-reset", () -> "earliest");
        registry.add("spring.kafka.consumer.group-id", () -> "it-" + UUID.randomUUID());
    }
}
```

Kafka 4.0 只有 KRaft 模式，不再需要 ZooKeeper；`KafkaContainer` 已处理好 broker 的 advertised listeners，宿主机测试进程可以直接用 `getBootstrapServers()` 连接，Confluent 镜像 `confluentinc/cp-kafka:7.9.x` 同样可用。消费断言用唯一消费组 + Awaitility 轮询，不要固定 `sleep`；Kafka 启动通常要 5–15 秒，是整个集成测试里最重的容器，能不用就不放进默认测试集。

> 边界：不要在一个测试类里同时起 Kafka、MySQL、Redis 三个容器却不做范围控制，启动时间会从 10 秒涨到 40 秒以上。一个测试类只起它真正要验证的依赖，其余用测试切片或 WireMock。

## 五、数据库集成测试：迁移、事务与数据隔离

### 5.1 Flyway 迁移与真实库验证

集成测试里的表结构必须由与生产相同的迁移脚本创建，不能用 `ddl-auto: create-drop` 代替 Flyway。测试配置固定 `spring.jpa.hibernate.ddl-auto=validate`，让实体与迁移脚本对不上时在启动阶段就失败。

```sql
-- src/main/resources/db/migration/V1__create_orders.sql
CREATE TABLE orders (
    id           VARCHAR(64)   NOT NULL PRIMARY KEY,
    customer_id  VARCHAR(64)   NOT NULL,
    status       VARCHAR(32)   NOT NULL,
    total_amount DECIMAL(12,2) NOT NULL,
    items_json   JSON          NOT NULL,
    created_at   TIMESTAMP(6)  NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
```

```sql
-- src/main/resources/db/migration/V2__add_order_index.sql
ALTER TABLE orders ADD COLUMN coupon_code VARCHAR(32) NULL;
CREATE INDEX idx_orders_customer_created ON orders (customer_id, created_at);
```

共享 MySQL 容器的抽象基类（第五节与案例共用）：

```java
// src/test/java/com/example/order/support/MySqlIntegrationTestBase.java
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@ActiveProfiles("test")
public abstract class MySqlIntegrationTestBase {
    static final MySQLContainer<?> MYSQL = new MySQLContainer<>(DockerImageName.parse("mysql:8.4"))
            .withDatabaseName("orderdb").withUsername("order").withPassword("order-test-pwd")
            .withCommand("--character-set-server=utf8mb4", "--collation-server=utf8mb4_0900_ai_ci");
    static { MYSQL.start(); } // 必须在 Spring 上下文创建前启动，@DynamicPropertySource 才拿得到端口
    @DynamicPropertySource
    static void mysqlProps(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", MYSQL::getJdbcUrl);
        registry.add("spring.datasource.username", MYSQL::getUsername);
        registry.add("spring.datasource.password", MYSQL::getPassword);
    }
}
```

```java
// src/test/java/com/example/order/integration/FlywayMigrationIT.java
class FlywayMigrationIT extends MySqlIntegrationTestBase {
    @Autowired JdbcTemplate jdbc;

    @Test
    void appliesAllMigrationsAndEnforcesMysqlSchema() {
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM flyway_schema_history WHERE success = 1", Integer.class)).isEqualTo(2);
        Timestamp now = Timestamp.from(Instant.parse("2026-11-20T08:00:00Z"));
        String insert = "INSERT INTO orders (id, customer_id, status, total_amount, items_json, created_at) "
                + "VALUES (?, ?, ?, ?, ?, ?)";
        jdbc.update(insert, "o-1", "c-1", "PENDING", new BigDecimal("10.00"),
                "[{\"sku\":\"SKU-1\",\"quantity\":1,\"unitPrice\":10.00}]", now);
        assertThatThrownBy(() -> jdbc.update(insert, "o-1", "c-1", "PENDING",
                new BigDecimal("10.00"), "[]", now)).isInstanceOf(DuplicateKeyException.class);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM information_schema.statistics "
                + "WHERE table_schema = DATABASE() AND table_name = 'orders' AND index_name = 'idx_orders_customer_created'",
                Integer.class)).isEqualTo(2);
    }
}
```

### 5.2 事务、回滚与数据隔离

`@SpringBootTest` 测试方法上加 `@Transactional` 会在测试结束后回滚，看起来干净，但它不能验证真实提交，也有明确的失效场景：

| 场景 | 测试事务回滚是否可靠 | 说明 |
|---|---|---|
| 普通 JPA 保存、查询断言 | 可靠 | 单连接内可见，结束自动回滚 |
| `REQUIRES_NEW` 子事务 | 不可靠 | 子事务已独立提交，主事务回滚撤不掉 |
| `@Async` 或手动线程 | 不可靠 | 另一条连接看不到未提交数据，且会留下已提交写入 |
| 唯一约束、外键冲突的提交期行为 | 不可靠 | 未真正 commit，部分错误延迟到 flush/commit |
| 并发锁与另一连接可见性 | 不可靠 | 测试线程持有行锁会阻塞或死锁 |

因此：查询型 Repository 测试用 `@Transactional` 回滚；需要验证“事务提交后状态”的服务测试不加 `@Transactional`，用显式清理保证隔离：

| 隔离方案 | 写法 | 适合 | 代价 |
|---|---|---|---|
| 测试事务回滚 | 方法加 `@Transactional` | 只读、单连接、不验证提交 | 上述场景不可靠 |
| 清理脚本 | `@Sql(scripts = "/cleanup.sql", executionPhase = BEFORE_TEST_METHOD)` | 需要真实提交 | 维护删除顺序与外键 |
| 清空表 | MySQL `SET FOREIGN_KEY_CHECKS=0` 后逐表 `TRUNCATE` | 表少、数据量大 | 注意并发与跨库外键 |
| 唯一数据前缀 | 每个测试生成 UUID 作为业务键 | 同一容器内多测试并行 | 数据累积需定期清理 |

```java
// 需要真实提交的测试：不写 @Transactional，改用 @Sql 清理（cleanup.sql 内容为 DELETE FROM orders;）
@Sql(scripts = "/cleanup.sql", executionPhase = Sql.ExecutionPhase.BEFORE_TEST_METHOD)
class OrderRepositoryIT extends MySqlIntegrationTestBase {
    @Autowired OrderRepository orderRepository;
    @Test
    void savesAndReadsBackJsonItems() {
        var item = new OrderItem("SKU-1", 2, new BigDecimal("19.90"));
        orderRepository.save(Order.pending("o-1", "c-1", List.of(item), Instant.parse("2026-11-20T08:00:00Z")));
        Order found = orderRepository.findById("o-1").orElseThrow();
        assertThat(found.getItems()).containsExactly(item);
        assertThat(found.getCreatedAt()).isEqualTo(Instant.parse("2026-11-20T08:00:00Z"));
    }
}
```

> 边界：`@DataJpaTest` 默认把 DataSource 替换成嵌入式数据库并开启事务回滚；要连真实 MySQL 必须同时加 `@AutoConfigureTestDatabase(replace = AutoConfigureTestDatabase.Replace.NONE)` 和容器连接。测试事务里不要断言“另一个线程能看到数据”，那需要真实提交。

## 六、Spring Boot 集成测试接入

| 测试注解 | 加载什么 | 配合容器的方式 |
|---|---|---|
| `@SpringBootTest` | 完整应用上下文与所有 Bean | MySQL/Redis/Kafka 容器 + `@DynamicPropertySource` 或 `@ServiceConnection` |
| `@SpringBootTest(webEnvironment = RANDOM_PORT)` | 完整上下文 + 嵌入式 Tomcat 随机端口 | HTTP 接口级集成测试，避免 8080 冲突 |
| `@DataJpaTest` | JPA 切片 + 事务回滚 | `@AutoConfigureTestDatabase(replace = NONE)` + 容器 |
| `@WebMvcTest` | MVC 切片 | 依赖用 `@MockitoBean`（Spring 6.2 / Boot 3.4+ 替代 `@MockBean`） |

### 6.1 @ServiceConnection 与 @DynamicPropertySource 的取舍

`@ServiceConnection` 让 Spring Boot 根据容器类型自动注册连接信息（MySQL、PostgreSQL、Kafka 等），代码最短；缺点是抽象基类里共享静态容器时，把注解放到基类静态字段的继承行为不如显式属性直观。`@DynamicPropertySource` 多写几行，但每个属性名一目了然，适合多容器、多属性（URL、用户名、密码、Redis 主机端口）的团队规范。两种写法不要在同一项目里混用，选一种贯穿到底。

### 6.2 Failsafe 与测试配置

```xml
<!-- pom.xml（build/plugins 片段） -->
<plugin>
    <groupId>org.apache.maven.plugins</groupId>
    <artifactId>maven-failsafe-plugin</artifactId>
    <version>3.5.2</version>
    <executions>
        <execution>
            <goals><goal>integration-test</goal><goal>verify</goal></goals>
        </execution>
    </executions>
</plugin>
```

```yaml
# src/test/resources/application-test.yml
spring:
  jpa:
    hibernate:
      ddl-auto: validate      # 表结构只由 Flyway 管理，实体不匹配时启动即失败
    open-in-view: false
    properties:
      hibernate.jdbc.time_zone: UTC
  flyway:
    enabled: true
    locations: classpath:db/migration
  datasource:
    hikari:
      maximum-pool-size: 5
logging:
  level:
    org.testcontainers: INFO
    org.flywaydb: INFO
```

常用命令：`mvn -B verify` 跑单元测试 + 集成测试 + 覆盖率；`mvn -B verify -Dit.test=OrderServiceIT` 只跑指定集成测试；`mvn -B verify -DskipITs` 跳过集成测试（Failsafe 的 `-DskipITs`，不是 `-DskipTests`）；`mvn -B failsafe:integration-test failsafe:verify -Dit.test='*ControllerIT'` 在已编译产物上只跑 Failsafe。

> 边界：`@SpringBootTest` 的上下文缓存按配置组合缓存，`@DynamicPropertySource` 的值变化会生成新上下文。不要在测试里调用 `@DirtiesContext` 图省事，它会重建整个 Spring 上下文并让测试时长翻倍；需要隔离时改数据清理逻辑。

## 七、WireMock：stub、匹配、延迟与请求验证

核心判断：WireMock 测的是**你这一侧 HTTP 客户端的契约与容错**：请求路径、方法、头、请求体序列化、超时与重试、对错误码和异常报文的处理。它不证明对方服务真的实现了这个契约，服务端契约要靠契约测试（如 Spring Cloud Contract 或 Pact）单独守住。

两种形态：JVM 内启动 `WireMockServer`、`@WireMockTest` 或 `WireMockExtension`，适合 Spring Boot 集成测试，端口用 `dynamicPort()`；独立容器 `wiremock/wiremock:3.13.1` 适合黑盒测试其他语言服务。本文主线用 JVM 内启动。

### 7.1 stub、请求匹配与验证

```java
// src/test/java/com/example/order/client/InventoryClientStubTest.java
package com.example.order.client;
import com.example.order.domain.OrderItem;
import com.github.tomakehurst.wiremock.junit5.*;
import org.junit.jupiter.api.Test;
import org.springframework.web.client.RestClient;
import java.math.BigDecimal;
import java.util.List;
import static com.github.tomakehurst.wiremock.client.WireMock.*;

@WireMockTest
class InventoryClientStubTest {
    @Test
    void sendsIdempotencyKeyAndJsonBody(WireMockRuntimeInfo wm) {
        stubFor(post(urlEqualTo("/inventory/reserve"))
                .withHeader("Idempotency-Key", equalTo("order-1"))
                .withRequestBody(matchingJsonPath("$.orderId", equalTo("order-1")))
                .willReturn(aResponse().withStatus(200)
                        .withHeader("Content-Type", "application/json")
                        .withBody("{\"reserved\":true}")));
        InventoryClient client = new InventoryClient(RestClient.builder().baseUrl(wm.getHttpBaseUrl()).build());
        client.reserve("order-1", List.of(new OrderItem("SKU-1", 2, new BigDecimal("19.90"))));

        verify(1, postRequestedFor(urlEqualTo("/inventory/reserve"))
                .withHeader("Idempotency-Key", equalTo("order-1"))
                .withRequestBody(matchingJsonPath("$.items[0].quantity", equalTo(2))));
    }
}
```

| 能力 | WireMock 写法 | 说明 |
|---|---|---|
| URL 精确匹配 | `urlEqualTo("/inventory/reserve")` | 包含查询串，查询串不同则不匹配 |
| 路径匹配 + 查询参数 | `urlPathEqualTo("/inventory/reserve")` + `withQueryParam("v", equalTo("2"))` | 参数顺序无关 |
| 请求头匹配 | `withHeader("Idempotency-Key", equalTo("order-1"))` | 另有 `matching(...)`、`absent()`、`containing(...)` |
| JSON 体匹配 | `withRequestBody(equalToJson("{...}", true))` 或 `matchingJsonPath(...)` | `equalToJson` 的 `true` 表示忽略顺序与额外空白 |
| 组合与优先级 | `and(...)`、`or(...)`、`not(...)`、`atPriority(1)` | 数字越小优先级越高，默认 5 |
| 未匹配诊断 | `findAllUnmatchedRequests()`、`findNearMissesForAllUnmatchedRequests()` | 404 时先看 near miss 找出哪个条件差一点 |

### 7.2 延迟、错误响应与状态场景

```java
// src/test/java/com/example/order/client/WireMockFaultDemoTest.java（stub 片段）
// 1) 慢响应：模拟库存服务 1.2 秒才返回，客户端读超时设为 500ms
stubFor(post(urlEqualTo("/inventory/reserve")).willReturn(aResponse()
        .withFixedDelay(1200).withStatus(200).withBody("{\"reserved\":true}")));
// 2) 网络层故障：连接被对端重置
stubFor(post(urlEqualTo("/inventory/reserve"))
        .willReturn(aResponse().withFault(Fault.CONNECTION_RESET_BY_PEER)));
// 3) 先 503 再 200：验证重试与幂等键复用
stubFor(post(urlEqualTo("/inventory/reserve")).inScenario("flaky")
        .whenScenarioStateIs(STARTED).willReturn(aResponse().withStatus(503)).willSetStateTo("recovered"));
stubFor(post(urlEqualTo("/inventory/reserve")).inScenario("flaky")
        .whenScenarioStateIs("recovered").willReturn(aResponse().withStatus(200)));
// 4) 限流与业务拒绝
stubFor(post(urlEqualTo("/inventory/reserve")).willReturn(aResponse().withStatus(429).withHeader("Retry-After", "1")));
stubFor(post(urlEqualTo("/inventory/reserve")).willReturn(aResponse().withStatus(409).withBody("{\"code\":\"STOCK_SHORTAGE\"}")));
```

`Fault` 常用值：`EMPTY_RESPONSE`（直接断开不给响应）、`CONNECTION_RESET_BY_PEER`（连接重置）、`RANDOM_DATA_THEN_CLOSE`（乱码后断开）。响应体可以放到 `src/test/resources/wiremock/__files/` 下，用 `withBodyFile("reserve-ok.json")` 引用；固定映射文件放 `mappings/`，通过 `options().usingFilesUnderClasspath("wiremock")` 加载，适合多个测试类共享的 stub。动态响应可用 `withTransformers("response-template")` 配合 <span v-pre>`{{jsonPath request.body '$.orderId'}}`</span>。

请求验证常用形式：`verify(postRequestedFor(urlEqualTo(...)))` 默认断言恰好一次；`verify(2, postRequestedFor(...))` 断言重试次数；`verify(0, ...)`、`verify(moreThan(1), ...)`、`verify(lessThan(3), ...)` 断言区间；`verify(postRequestedFor(...).withHeader("Idempotency-Key", equalTo("order-1")))` 断言重试时幂等键不变。每个测试方法前后 WireMock 扩展会自动重置 stub 与请求记录，手动 `new WireMockServer` 时要自己按测试重置。

> 边界：WireMock 的默认端口是 8080，和本地应用冲突；永远用 `dynamicPort()` 或 `@WireMockTest(httpPort = 0)`。stub 不要照抄成“永远 200”，超时、5xx、409、429 才是集成测试要覆盖的故障面。

## 八、外部 HTTP 依赖故障注入

故障矩阵决定要写哪些用例，以及每种故障下断言什么：

| 注入方式 | WireMock 配置 | 应用预期行为 | 断言点 |
|---|---|---|---|
| 读超时 | `withFixedDelay(1200)` + 客户端 readTimeout 500ms | 抛 `ResourceAccessException`，按策略重试后降级 | 订单终态、请求次数 |
| 连接重置 | `withFault(Fault.CONNECTION_RESET_BY_PEER)` | 同网络异常处理，不是 500 明文透出 | 异常被包装为业务异常 |
| 5xx | `withStatus(503)` | 有限次数重试，携带同一幂等键 | 重试次数、幂等键一致 |
| 4xx 业务拒绝 | `withStatus(409)` | 不重试，订单拒绝并返回明确原因 | 只请求一次、状态为拒绝 |
| 429 限流 | `withStatus(429).withHeader("Retry-After", "1")` | 退避或快速失败，遵守重试上限 | 不无限重试 |
| 非法 JSON | `withStatus(200).withBody("not-json")` | 反序列化失败转为上游异常 | 不把脏数据写入数据库 |

客户端的超时与重试配置（Spring Boot 3.5）：

```java
// src/main/java/com/example/order/config/InventoryClientConfiguration.java
@Configuration
@EnableRetry
public class InventoryClientConfiguration {
    @Bean
    RestClient inventoryRestClient(RestClient.Builder builder,
                                   @Value("${inventory.base-url}") String baseUrl) {
        var settings = ClientHttpRequestFactorySettings.defaults()
                .withConnectTimeout(Duration.ofMillis(300))
                .withReadTimeout(Duration.ofMillis(500));
        return builder.baseUrl(baseUrl)
                .requestFactory(ClientHttpRequestFactoryBuilder.jdk().build(settings)).build();
    }
}
```

```java
// src/main/java/com/example/order/client/InventoryClient.java
@Component
public class InventoryClient {
    private final RestClient restClient;
    public InventoryClient(RestClient inventoryRestClient) { this.restClient = inventoryRestClient; }

    @Retryable(retryFor = InventoryUnavailableException.class, maxAttempts = 2, backoff = @Backoff(delay = 100))
    public void reserve(String orderId, List<OrderItem> items) {
        try {
            restClient.post().uri("/inventory/reserve")
                    .header("Idempotency-Key", orderId)
                    .contentType(MediaType.APPLICATION_JSON)
                    .body(new ReserveRequest(orderId, items))
                    .retrieve()
                    .onStatus(status -> status.is4xxClientError() || status.is5xxServerError(), (req, res) -> {
                        if (res.getStatusCode().value() == 409) throw new InsufficientStockException(orderId);
                        throw new InventoryUnavailableException("inventory status " + res.getStatusCode().value());
                    })
                    .toBodilessEntity();
        } catch (ResourceAccessException e) {
            throw new InventoryUnavailableException("inventory I/O failure", e);
        }
    }
}
```

`@Retryable` 依赖 Spring AOP 代理，只有通过 Spring 容器里的 Bean 调用才会重试；测试里直接 `new InventoryClient(...)` 不会触发重试，这也是重试用例必须走 `@SpringBootTest` 或显式 `RetryTemplate` 的原因。重试次数、退避时间都应在配置里可调，测试 profile 把退避压到 100ms 级别，避免把测试拖慢。

> 边界：不要在应用里对 4xx 业务拒绝做重试，也不要在没有幂等键的情况下重试扣库存或支付。故障注入测试要断言“没有重复扣减”，而不只是断言“最终成功”。

## 九、CI 中的容器测试编排

```yaml
# .github/workflows/ci.yml（集成测试 job）
name: ci
on: [push, pull_request]
jobs:
  integration-test:
    runs-on: ubuntu-24.04
    timeout-minutes: 30
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-java@v4
        with: {distribution: temurin, java-version: '21', cache: maven}
      - name: 检查 Docker 并预拉镜像
        run: |
          docker info --format 'Server {{.ServerVersion}}'
          docker pull mysql:8.4
      - name: 单元测试与集成测试（mvn verify）
        run: mvn -B -ntp verify
      - if: always()
        uses: actions/upload-artifact@v4
        with:
          name: it-reports
          path: |
            target/failsafe-reports/
            target/site/jacoco/
      - name: 清理残留容器
        if: always()
        run: docker ps -aq --filter label=org.testcontainers=true | xargs -r docker rm -f
```

`mvn verify` 一次跑完单元测试、集成测试与覆盖率门禁，前置的 `docker pull` 把镜像拉取从测试阶段剥离，避免把网络抖动误判成测试失败。CI 环境的差异与要点：

| CI 环境 | Docker 可用性 | 注意 |
|---|---|---|
| GitHub-hosted `ubuntu-24.04` | 预装 Docker，可直接使用 | 首次拉镜像耗时，建议单独预热步骤 |
| 自托管 Linux runner | 取决于安装，需确认用户在 `docker` 组 | 磁盘与日志清理要纳入维护 |
| Kubernetes Runner | 需 DinD 或挂载 socket，DinD 通常要 privileged | 安全风险高，优先 Testcontainers Cloud 或专用节点 |
| macOS runner | 需 Docker Desktop 或 OrbStack 并处理授权 | 成本高、速度慢，容器集成测试放 Linux |
| GitLab CI + `docker:dind` | 设 `DOCKER_HOST=tcp://docker:2375` 并关闭 TLS（仅限隔离 CI） | 共享 runner 上避免使用特权模式 |

端口冲突在 Testcontainers 里天然很少发生：容器端口映射到宿主随机端口。冲突几乎都来自硬编码端口——WireMock 固定 8080/8089、`server.port=8080`、测试里手写 `localhost:3306`。统一用 `dynamicPort()`、`RANDOM_PORT`、`getMappedPort(...)` 即可根治。并行执行时，同一测试类内共享静态容器，跨测试类各自起容器或共享容器 + 独立数据前缀；数据库测试并行前先确认清理脚本不会互相删数据。

> 边界：CI 上的容器测试失败先看三类原因：Docker 不可用、镜像拉取失败、资源不足超时。不要用重跑掩盖不稳定；连续三次在同一等待点超时，应调整等待策略或资源，而不是加长 `sleep`。

## 十、常见故障排查

| 现象 | 原因 | 第一条检查 |
|---|---|---|
| `Could not find a valid Docker environment` | daemon 未启动、socket 权限不足、`DOCKER_HOST` 未设置 | `docker info` 与 `echo $DOCKER_HOST` |
| `no matching manifest for linux/arm64/v8` | 镜像没有 arm64 变体或 tag 写错 | `docker manifest inspect mysql:8.4` |
| `toomanyrequests: You have reached your pull rate limit` | Docker Hub 匿名拉取限流 | `docker pull mysql:8.4` 单独复现，登录或配镜像加速 |
| `Timed out waiting for container port to open` | 等待策略选错、机器慢、容器启动报错 | `docker ps -a` 找到容器后 `docker logs <容器>` |
| `Bind for 0.0.0.0:3306 failed: port is already allocated` | 代码里硬编码了固定端口 | `lsof -nP -iTCP:3306 -sTCP:LISTEN` 与 `docker ps` |
| 测试结束后容器仍在 | JVM 被强杀、Ryuk 被禁用或网络不通、开启了 reuse | `docker ps -a --filter label=org.testcontainers=true` |
| 第二个测试类连接拒绝或数据被清空 | 共享容器在第一个类 `@AfterAll` 被停止，或清理脚本误删 | 检查容器停止位置与 `cleanup.sql` 范围 |
| Flyway 报 `Migrations have failed validation` | 改了已执行过的迁移脚本或复用了旧数据卷 | 查 `flyway_schema_history`，修脚本或换干净容器 |
| WireMock 返回 404 但看起来 stub 没错 | URL、方法、头或请求体不匹配 | `findNearMissesForAllUnmatchedRequests()` |
| 超时测试偶尔不触发超时 | WireMock 延迟小于客户端 readTimeout，或直连没走 `@Retryable` 代理 | 核对延迟与超时数值及 Bean 调用链 |
| 重试测试断言到 3 次请求而预期 2 次 | `maxAttempts` 含首次调用，或 4xx 被错误重试 | 检查 `@Retryable` 配置与 `retryFor` 范围 |
| Kafka 消费测试看不到消息 | 消费组已提交 offset、auto-offset-reset 不是 earliest、advertised listener 不通 | 用唯一 group-id 并检查 `spring.kafka.*` 属性 |

### 10.1 容器起不来

先脱离测试代码确认 daemon 可达：

```bash
# 命令行：最小连通性检查
docker info --format '{{.ServerVersion}}'
docker run --rm hello-world
```

Linux 报 `permission denied while trying to connect to the Docker daemon socket` 时，把用户加入 `docker` 组并重新登录（`sudo usermod -aG docker $USER`）；macOS 使用 OrbStack 或 Colima 时确认 `docker context ls` 当前上下文正确，必要时 `export DOCKER_HOST=unix://$HOME/.orbstack/run/docker.sock`。如果 `docker info` 正常而测试仍报找不到环境，检查 IDE 启动的进程是否继承了终端里的 `DOCKER_HOST`。

### 10.2 镜像版本

Apple Silicon 上拉 `mysql:8.0`、部分 Kafka 镜像或旧版 WireMock 常见 `no matching manifest for linux/arm64/v8 in the manifest list entries`。优先换成多架构镜像（`mysql:8.4`、`postgres:17-alpine`、`redis:7.4-alpine`），无法替换时才用 `withCreateContainerCmdModifier` 指定 `linux/amd64` 并接受模拟开销。镜像 tag 一律精确到次版本或补丁版本，升级镜像作为显式改动提交，避免 `latest` 在某天悄悄改变行为。

### 10.3 等待策略

报 `Timed out waiting for container port to open` 时，先找到容器看日志：`docker ps -a` 查最近退出或运行中的容器，再 `docker logs --tail 100 <容器>`。日志显示服务还在初始化，就把默认端口等待换成语义更准确的日志等待或 HTTP 健康检查等待，并把 `withStartupTimeout` 调到 CI 机器能承受的范围（MySQL 2 分钟、Kafka 3 分钟）。数据库和 Kafka 容器自带就绪策略，不要画蛇添足覆盖成更弱的等待。

### 10.4 端口冲突

Testcontainers 默认不占用宿主固定端口，出现 `port is already allocated` 一定是代码里固定了端口：`options().port(8089)`、`@SpringBootTest(webEnvironment = DEFINED_PORT)`、`server.port=8080` 或本地已经有一个 MySQL 占着 3306。用 `lsof -nP -iTCP:<端口> -sTCP:LISTEN` 定位占用者；测试统一改为 `dynamicPort()`、`RANDOM_PORT` 和 `getMappedPort`。多个测试类并行时还要避免共享同一个 WireMock 静态端口。

### 10.5 残留容器

先看残留容器与 Ryuk 状态：

```bash
# 命令行：查看残留容器（示例输出）
docker ps -a --filter label=org.testcontainers=true --format 'table {{.Names}}\t{{.Image}}\t{{.Status}}'
docker ps -a --filter ancestor=testcontainers/ryuk --format 'table {{.Names}}\t{{.Status}}'
```

```text
NAMES                       IMAGE                 STATUS
testcontainers-mysql-3f2a   mysql:8.4             Exited (0) 20 minutes ago
```

JVM 正常退出时残留几乎都来自 `withReuse(true)`；强制关闭 IDE 或 `kill -9` 时依赖 Ryuk 回收，Ryuk 不可用（socket 挂载失败、容器网络受限）就会留下容器。确认没有正在运行的测试后，可用 `docker ps -aq --filter label=org.testcontainers=true | xargs docker rm -f` 清理，这条命令会强制删除所有 Testcontainers 容器，执行前先看清列表。

> 边界：排障先分清是 Docker 层、容器层、应用层还是 WireMock 层的问题。`docker info` 检查 daemon，`docker logs` 看容器，应用日志看连接与 SQL，`findNearMissesForAllUnmatchedRequests()` 看未命中请求；不要一开始就改测试断言或加长 sleep。

## 十一、最佳实践案例

![Testcontainers与WireMock集成测试案例执行流程](./assets/02-Testcontainers与WireMock集成测试/04-案例执行流程.svg)

### 11.1 案例背景

订单服务（Spring Boot 3.5 + MySQL 8.4）下单时通过 HTTP 调用库存服务 `POST /inventory/reserve`，要求携带 `Idempotency-Key` 头；客户端读超时 500ms，遇到网络异常或 5xx 重试一次，遇到 409 视为库存不足不重试。此前只有单元测试（Repository 全被 mock），上线后连续出了两次问题：一次是 Flyway V2 脚本在 MySQL 上因索引与 JSON 列行为不一致导致启动失败，单元测试完全没覆盖；一次是库存服务抖动超时，订单状态停在错误的值，因为超时后的重试逻辑从未在真实客户端上跑过。目标是用真实 MySQL 容器 + WireMock 建立集成测试，覆盖迁移、成功下单、503 重试、超时降级、409 拒绝，CI 上 60 秒内完成。约束是不连真实库存服务，不引入 H2。

### 11.2 案例实操

目录结构：

```text
order-service/src/
├── main/java/com/example/order/
│   ├── config/InventoryClientConfiguration.java   # RestClient 超时 + @EnableRetry
│   ├── client/{InventoryClient,ReserveRequest}.java
│   ├── order/{Order,OrderItem,OrderRepository}.java
│   └── service/OrderService.java
├── main/resources/{application.yml,db/migration/V1__create_orders.sql,V2__add_order_index.sql}
└── test/java/com/example/order/{support/OrderIntegrationTestSupport.java,integration/*IT.java}
```

迁移脚本与 `MySqlIntegrationTestBase` 已在第五节完整给出，`InventoryClient` 与 `InventoryClientConfiguration` 在第八节完整给出。`Order` 是映射 `orders` 表的 JPA 实体：`items` 用 `@JdbcTypeCode(SqlTypes.JSON)` 映射 `items_json` 列，`status` 用 `@Enumerated(EnumType.STRING)` 存枚举名，`pending(...)` 工厂按 `unitPrice * quantity` 汇总 `totalAmount`，并提供 `confirm()/reject()/markInventoryFailed()` 三个状态迁移方法。下单编排：

```java
// src/main/java/com/example/order/service/OrderService.java
@Service
public class OrderService {
    private final OrderRepository orderRepository;
    private final InventoryClient inventoryClient;
    private final Clock clock;
    private final IdGenerator idGenerator;
    // 构造器注入四个依赖

    @Transactional
    public Order placeOrder(String customerId, List<OrderItem> items) {
        Order order = Order.pending(idGenerator.nextId(), customerId, items, clock.instant());
        orderRepository.save(order);
        try {
            inventoryClient.reserve(order.getId(), order.getItems());
            order.confirm();
        } catch (InsufficientStockException e) {
            order.reject();
        } catch (InventoryUnavailableException e) {
            order.markInventoryFailed();
        }
        return order; // 异常在方法内被捕获，事务正常提交，JPA dirty checking 写回状态
    }
}
```

测试基类在 `MySqlIntegrationTestBase` 之上增加 WireMock 与测试专用 `Clock`/`IdGenerator`，并在每个测试前重置 stub 与数据库（`Order` 的 getter 由 Lombok 或手写提供）：

```java
// src/test/java/com/example/order/integration/OrderIntegrationTestSupport.java
@Import(OrderIntegrationTestSupport.FixedBeans.class)
abstract class OrderIntegrationTestSupport extends MySqlIntegrationTestBase {
    static final WireMockServer INVENTORY = new WireMockServer(options().dynamicPort());
    static { INVENTORY.start(); Runtime.getRuntime().addShutdownHook(new Thread(INVENTORY::stop)); }
    @DynamicPropertySource
    static void wireMockProps(DynamicPropertyRegistry registry) {
        registry.add("inventory.base-url", INVENTORY::baseUrl);
    }
    @Autowired OrderRepository orderRepository;
    @BeforeEach
    void resetState() { INVENTORY.resetAll(); orderRepository.deleteAll(); }
    @TestConfiguration
    static class FixedBeans { // @Primary 覆盖生产配置里的 Clock 与 IdGenerator
        @Bean @Primary Clock clock() { return Clock.fixed(Instant.parse("2026-11-20T08:00:00Z"), ZoneOffset.UTC); }
        @Bean @Primary IdGenerator idGenerator() { return () -> "order-1001"; }
    }
}
```

```java
// src/test/java/com/example/order/integration/OrderServiceIT.java（核心片段，测试类同包导入）
class OrderServiceIT extends OrderIntegrationTestSupport {
    @Autowired OrderService orderService;
    @Autowired OrderRepository orderRepository;
    private static final List<OrderItem> ITEMS = List.of(new OrderItem("SKU-1", 2, new BigDecimal("19.90")));
    private static void stubReserve(int status) {
        INVENTORY.stubFor(post(urlEqualTo("/inventory/reserve")).willReturn(
                aResponse().withStatus(status).withHeader("Content-Type", "application/json")
                        .withBody("{\"reserved\":" + (status == 200) + "}")));
    }
    @Test
    void confirmsOrderAndPersistsJsonItems() {
        stubReserve(200);
        orderService.placeOrder("cust-1", ITEMS);
        Order saved = orderRepository.findById("order-1001").orElseThrow();
        assertThat(saved.getStatus()).isEqualTo(Order.Status.CONFIRMED);
        assertThat(saved.getTotalAmount()).isEqualByComparingTo("39.80");
        assertThat(saved.getItems()).isEqualTo(ITEMS);
        INVENTORY.verify(1, postRequestedFor(urlEqualTo("/inventory/reserve"))
                .withHeader("Idempotency-Key", equalTo("order-1001"))
                .withRequestBody(matchingJsonPath("$.orderId", equalTo("order-1001"))));
    }
    @Test
    void retriesOnceWhenInventoryReturns503ThenSucceeds() {
        INVENTORY.stubFor(post(urlEqualTo("/inventory/reserve")).inScenario("flaky")
                .whenScenarioStateIs(STARTED).willReturn(aResponse().withStatus(503)).willSetStateTo("recovered"));
        INVENTORY.stubFor(post(urlEqualTo("/inventory/reserve")).inScenario("flaky")
                .whenScenarioStateIs("recovered").willReturn(aResponse().withStatus(200)));
        Order order = orderService.placeOrder("cust-1", ITEMS);
        assertThat(order.getStatus()).isEqualTo(Order.Status.CONFIRMED);
        // 两次请求必须携带同一个幂等键，否则库存会被重复扣减
        INVENTORY.verify(2, postRequestedFor(urlEqualTo("/inventory/reserve"))
                .withHeader("Idempotency-Key", equalTo("order-1001")));
    }
    @Test
    void marksInventoryFailedWhenInventoryTimesOut() {
        INVENTORY.stubFor(post(urlEqualTo("/inventory/reserve"))
                .willReturn(aResponse().withFixedDelay(1200).withStatus(200)));
        Order order = orderService.placeOrder("cust-1", ITEMS);
        assertThat(order.getStatus()).isEqualTo(Order.Status.INVENTORY_FAILED);
        assertThat(orderRepository.findById("order-1001").orElseThrow().getStatus())
                .isEqualTo(Order.Status.INVENTORY_FAILED);
        INVENTORY.verify(2, postRequestedFor(urlEqualTo("/inventory/reserve")));
    }
    @Test
    void rejectsOrderWhenInventoryReturns409() {
        stubReserve(409);
        Order order = orderService.placeOrder("cust-1", ITEMS);
        assertThat(order.getStatus()).isEqualTo(Order.Status.REJECTED);
        INVENTORY.verify(1, postRequestedFor(urlEqualTo("/inventory/reserve")));
    }
}
```

运行（先确保已拉取 `mysql:8.4` 镜像）：

```bash
# 命令行（项目根目录）
mvn -B verify -Dit.test='*IT'
```

预期输出（节选，首次冷启动约 15–25 秒，第二个类复用容器）：

```text
[INFO] Running com.example.order.integration.FlywayMigrationIT
[INFO] Tests run: 1, Failures: 0, Errors: 0, Skipped: 0, Time elapsed: 13.482 s -- in com.example.order.integration.FlywayMigrationIT
[INFO] Running com.example.order.integration.OrderServiceIT
[INFO] Tests run: 4, Failures: 0, Errors: 0, Skipped: 0, Time elapsed: 5.914 s -- in com.example.order.integration.OrderServiceIT
[INFO] Tests run: 5, Failures: 0, Errors: 0, Skipped: 0
[INFO] BUILD SUCCESS
```

### 11.3 案例结果

5 个集成测试覆盖了迁移与索引、JSON 列读写、503 重试与幂等键、超时降级和 409 拒绝；本机冷启动约 19 秒，CI 预热镜像后稳定在 45 秒左右，全部用例可重复通过。测试落地后马上抓到两个真实缺陷：库存超时后 `OrderService` 原本把 `InventoryUnavailableException` 漏捕成 500，订单状态永远停在 `PENDING`；重试实现最初每次生成新的幂等键，WireMock `verify(2, ...withHeader("Idempotency-Key", equalTo(...)))` 直接让它在合并请求阶段失败。

复盘三个经验：H2 与 mock Repository 都验证不了 Flyway 在 MySQL 8.4 上的行为，真实容器值得那十几秒启动时间；动态端口 + 静态共享容器让测试类之间零冲突，但每个测试前必须同时 `INVENTORY.resetAll()` 与清理数据库，否则状态会串；`@Retryable` 只在 Spring 代理上生效，重试断言必须通过容器里的 Bean 发起。下一步是把 Flyway 检查前移到 CI 构建阶段，并给库存服务补契约测试，避免 WireMock stub 与真实服务长期漂移。
