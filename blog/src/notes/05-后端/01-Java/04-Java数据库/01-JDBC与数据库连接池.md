---
title: "JDBC与数据库连接池"
category: "05-后端"
---

# JDBC与数据库连接池

> 本篇介绍 JDBC 核心接口、PreparedStatement、事务控制、结果集映射与 HikariCP 连接池配置，覆盖从直连数据库到生产连接治理的完整流程。
>
> 学习后能独立编写安全的 JDBC 数据访问代码，正确管理连接、事务与资源，并排查连接泄漏、慢查询和连接池耗尽问题。

## 一、概述

JDBC 是 Java 访问关系数据库的标准 API；连接池复用物理连接，解决频繁建连成本与并发连接上限问题。

![JDBC 与连接池全景](./assets/01-JDBC与数据库连接池/01-技术全景.svg)

| 范围 | 内容 | 本篇位置 |
|---|---|---|
| JDBC 核心 | `DriverManager`/`DataSource`、`Connection`、`PreparedStatement`、`ResultSet` | 3～4.1 |
| 安全与事务 | 参数化 SQL、SQL 注入防护、提交/回滚 | 4.2 |
| 连接池 | HikariCP 配置、连接生命周期、监控 | 4.3 |
| 工程实践 | 资源关闭、超时、批处理、反例与排查 | 第 5 章 |

核心判断：**生产代码不直接 `DriverManager.getConnection`，而是通过连接池 `DataSource` 获取连接，并始终保证关闭。**

### 1.2 核心概念

| 概念 | 说明 |
|---|---|
| `DataSource` | 连接工厂，连接池实现的入口 |
| `Connection` | 一次数据库连接，事务边界 |
| `PreparedStatement` | 预编译参数化 SQL，防注入并提升复用 |
| `ResultSet` | 查询结果游标，逐行读取 |
| 事务 | 同一连接上 `autoCommit=false`，提交或回滚 |
| 连接池 | 管理物理连接复用、最大连接数与超时 |

> 边界：本篇面向关系型数据库 JDBC；ORM 框架 MyBatis/JPA 在后续笔记展开。

## 二、环境配置

使用 Maven 引入 JDBC 驱动与连接池：

```xml
<dependency>
  <groupId>com.mysql</groupId>
  <artifactId>mysql-connector-j</artifactId>
  <version>9.0.0</version>
</dependency>
<dependency>
  <groupId>com.zaxxer</groupId>
  <artifactId>HikariCP</artifactId>
  <version>6.0.0</version>
</dependency>
```

JDBC URL 示例：`jdbc:mysql://localhost:3306/order_db?useUnicode=true&characterEncoding=utf8&serverTimezone=UTC`（示例地址，生产用配置注入）。

## 三、快速开始

```java
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;

public class JdbcQuickStart {
    public static void main(String[] args) throws Exception {
        String url = "jdbc:mysql://localhost:3306/order_db";   // 生产改为配置中心/环境变量
        try (Connection conn = DriverManager.getConnection(url, "app", "secret");
             PreparedStatement ps = conn.prepareStatement(
                     "SELECT order_id, amount_cents FROM orders WHERE status = ?")) {
            ps.setString(1, "PAID");                            // 参数化，禁止字符串拼接 SQL
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    System.out.println(rs.getString("order_id") + " " + rs.getLong("amount_cents"));
                }
            }
        }
    }
}
```

## 四、核心知识

### 4.1 JDBC 执行流程

![JDBC 执行流程](./assets/01-JDBC与数据库连接池/02-JDBC执行流程.svg)

1. 从 `DataSource` 获取连接；
2. 创建 `PreparedStatement` 并设置参数；
3. 执行查询或更新；
4. 处理结果集；
5. 关闭 `ResultSet`、`PreparedStatement`、`Connection`（try-with-resources 自动完成）。

```java
public int updateOrderStatus(DataSource dataSource, String orderId, String status) throws SQLException {
    String sql = "UPDATE orders SET status = ? WHERE order_id = ?";
    try (Connection conn = dataSource.getConnection();
         PreparedStatement ps = conn.prepareStatement(sql)) {
        ps.setString(1, status);
        ps.setString(2, orderId);
        return ps.executeUpdate();                             // 返回受影响行数
    }
}
```

### 4.2 SQL 注入与参数化

```java
// 错误：拼接用户输入，存在 SQL 注入
String sql = "SELECT * FROM users WHERE name = '" + name + "'";

// 正确：使用占位符，由驱动安全绑定参数
String sql = "SELECT * FROM users WHERE name = ?";
```

- 所有外部输入必须通过 `?` 占位符绑定；
- 表名、列名等无法用占位符时使用白名单映射，不信任外部字符串；
- 批处理使用 `addBatch()` / `executeBatch()`，设置合理批大小；
- 数据库异常保留 SQLState、errorCode，不把原始 SQL 和敏感参数直接展示给用户。

### 4.3 事务控制

```java
public void payOrder(DataSource ds, String orderId) throws SQLException {
    try (Connection conn = ds.getConnection()) {
        conn.setAutoCommit(false);                             // 关闭自动提交，开启事务
        try (PreparedStatement updateOrder = conn.prepareStatement(
                "UPDATE orders SET status = 'PAID' WHERE order_id = ? AND status = 'PENDING'");
             PreparedStatement insertLog = conn.prepareStatement(
                     "INSERT INTO order_logs(order_id, action) VALUES (?, 'PAID')")) {
            updateOrder.setString(1, orderId);
            int rows = updateOrder.executeUpdate();
            if (rows != 1) {
                conn.rollback();                               // 状态不符合预期，回滚
                return;
            }
            insertLog.setString(1, orderId);
            insertLog.executeUpdate();
            conn.commit();                                     // 全部成功才提交
        } catch (SQLException ex) {
            conn.rollback();                                   // 异常回滚，向上抛出
            throw ex;
        } finally {
            conn.setAutoCommit(true);                          // 归还连接前恢复默认状态
        }
    }
}
```

- 同一事务的操作必须使用同一个 `Connection`；
- 连接池归还前恢复 `autoCommit`、隔离级别等状态；
- 事务尽量短，不在事务内调用远程接口或等待用户输入；
- 隔离级别按业务约束选择，注意脏读、不可重复读、幻读。

### 4.4 连接池：HikariCP

![连接池与连接生命周期](./assets/01-JDBC与数据库连接池/03-连接池生命周期.svg)

```java
import com.zaxxer.hikari.HikariConfig;
import com.zaxxer.hikari.HikariDataSource;

HikariConfig config = new HikariConfig();
config.setJdbcUrl(System.getenv("DB_URL"));                     // 连接信息从环境注入
config.setUsername(System.getenv("DB_USER"));
config.setPassword(System.getenv("DB_PASSWORD"));
config.setMaximumPoolSize(20);                                 // 最大连接数，按数据库容量配置
config.setMinimumIdle(5);                                      // 最小空闲连接
config.setConnectionTimeout(3000);                             // 获取连接超时 3 秒
config.setIdleTimeout(600_000);                                // 空闲连接回收
config.setMaxLifetime(1_800_000);                              // 小于数据库 wait_timeout
config.setPoolName("order-db-pool");
HikariDataSource dataSource = new HikariDataSource(config);
```

关键参数：

| 参数 | 作用 | 常见错误 |
|---|---|---|
| `maximumPoolSize` | 控制并发连接上限，保护数据库 | 设置为几百导致数据库连接耗尽 |
| `minimumIdle` | 保持最小空闲连接 | 设置过大浪费连接 |
| `connectionTimeout` | 获取连接等待上限 | 过大导致请求长时间挂起 |
| `maxLifetime` | 连接最大存活时间 | 大于数据库超时时间导致断连 |
| `leakDetectionThreshold` | 连接泄漏检测 | 生产可开启并告警 |

### 4.5 批量与分页

- 大批量写入使用批处理并分批提交，避免单次事务过大；
- 分页使用 `LIMIT ? OFFSET ?`，深分页改用游标或基于索引键的分页；
- 查询只返回必要列，避免 `SELECT *` 大字段传输；
- 结果集映射为不可变对象或 record，避免长时间持有 `ResultSet`。

## 五、生产实践

### 5.1 常见问题排查

| 现象 | 原因 | 首查 | 处理 |
|---|---|---|---|
| 连接池获取超时 | 连接泄漏、慢 SQL、池太小 | 活跃连接数、慢查询 | 修复泄漏、优化 SQL、合理调池 |
| `Connection is closed` | 连接提前关闭或被数据库断开 | 关闭顺序与 `maxLifetime` | try-with-resources、调整存活时间 |
| 事务未生效 | 使用了不同连接或自动提交未关闭 | 检查连接对象 | 同一连接 + `autoCommit=false` |
| 数据丢失/重复 | SQL 条件未加状态约束、无幂等 | 更新行数与业务日志 | 条件更新 + 事务 |
| 批处理很慢 | 自动提交、逐条执行 | 批大小与提交策略 | `addBatch` + 分批提交 |
| 数据库连接爆满 | 多实例连接数叠加 | 各服务连接池配置 | 总连接数受控并监控 |

### 5.2 检查清单

- [ ] 生产通过连接池 `DataSource` 访问数据库；
- [ ] 使用 `PreparedStatement` 参数化，无 SQL 拼接；
- [ ] 所有连接、语句、结果集自动关闭；
- [ ] 事务在同一连接上提交或回滚，异常时回滚；
- [ ] 连接归还前恢复默认状态；
- [ ] 连接池大小、超时、存活时间按数据库容量配置并监控；
- [ ] SQL 有索引、分页与超时限制。

## 六、最佳实践案例：订单支付事务与批量对账查询

### 6.1 背景与目标

实现订单支付状态更新与日志写入的原子提交，并统计一段时间内已支付订单总额。要求使用连接池、事务与参数化查询，异常时回滚。

### 6.2 实现

![订单事务与连接池案例](./assets/01-JDBC与数据库连接池/04-案例订单事务.svg)

```java
public long sumPaidAmount(DataSource ds, String fromDate, String toDate) throws SQLException {
    String sql = """
            SELECT COALESCE(SUM(amount_cents), 0) AS total
            FROM orders
            WHERE status = 'PAID' AND created_at >= ? AND created_at < ?
            """;                                               // 文本块提升 SQL 可读性
    try (Connection conn = ds.getConnection();
         PreparedStatement ps = conn.prepareStatement(sql)) {
        ps.setString(1, fromDate);
        ps.setString(2, toDate);
        try (ResultSet rs = ps.executeQuery()) {
            rs.next();
            return rs.getLong("total");
        }
    }
}
```

### 6.3 结果与复盘

- 支付状态与日志写入放在同一事务，`executeUpdate` 行数不等于 1 时回滚；
- 连接池参数与数据库最大连接数匹配，避免多实例叠加打满；
- 查询显式列与索引条件，结果使用 `long` 金额分；
- 生产需把 SQL 执行耗时、池活跃数、等待数接入监控。

**结论**：JDBC 的核心是资源受控、SQL 安全和事务边界清晰。把连接池、参数化、事务回滚与监控一起落地，才能保证数据库访问稳定可靠。
