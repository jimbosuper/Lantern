---
title: "MyBatis映射与动态SQL"
category: "05-后端"
---

# MyBatis映射与动态SQL

> 本篇介绍 MyBatis Mapper 接口、SQL 映射、参数与结果映射、动态 SQL 与插件机制，覆盖从配置到生产使用的完整流程。
>
> 学习后能独立编写清晰可维护的 MyBatis Mapper，处理条件查询、更新与批量操作，避免 SQL 注入、N+1 查询与映射错误。

## 一、概述

MyBatis 是半自动 ORM 框架：SQL 由开发者编写，框架负责参数绑定、语句执行与结果集映射，适合需要精细控制 SQL 的业务。

![MyBatis 技术全景](./assets/02-MyBatis映射与动态SQL/01-技术全景.svg)

| 范围 | 内容 | 本篇位置 |
|---|---|---|
| 核心对象 | `SqlSessionFactory`、`SqlSession`、`Mapper`、`Executor` | 1～4.1 |
| SQL 映射 | `#{}`/`${}`、结果映射、主键回填 | 4.1～4.2 |
| 动态 SQL | `<if>`、`<where>`、`<foreach>`、`<choose>` | 4.3 |
| 工程实践 | 参数绑定、分页、N+1、批量、日志与性能 | 第 5 章 |

核心判断：**MyBatis 一定用 `#{}` 绑定参数；只在表名、列名、排序字段等白名单场景考虑 `${}`。**

### 1.2 核心概念

| 概念 | 说明 |
|---|---|
| `SqlSession` | 一次会话，执行 SQL 与管理事务 |
| Mapper 接口 | 方法对应 SQL 语句，Spring 生成代理 |
| `#{}` | 预编译占位符，防 SQL 注入 |
| `${}` | 字符串直接替换，慎用 |
| `resultType` | 结果映射到指定类型 |
| `resultMap` | 字段与属性、关联对象映射 |
| 动态 SQL | 根据参数拼接语句的标签 |

> 边界：MyBatis-Plus 的 CRUD 封装、分页插件与代码生成在后续笔记展开。

## 二、环境配置

Maven 依赖与数据源：

```xml
<dependency>
  <groupId>org.mybatis.spring.boot</groupId>
  <artifactId>mybatis-spring-boot-starter</artifactId>
  <version>3.0.3</version>
</dependency>
```

```yaml
# application.yml
mybatis:
  mapper-locations: classpath:mapper/**/*.xml     # XML 映射文件位置
  type-aliases-package: com.example.order.domain
  configuration:
    map-underscore-to-camel-case: true             # order_id 映射 orderId
```

## 三、快速开始

### 3.1 Mapper 接口与 XML

```java
// OrderMapper.java
package com.example.order.mapper;

import com.example.order.domain.Order;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;

import java.util.List;

@Mapper
public interface OrderMapper {
    Order findById(@Param("orderId") String orderId);
    List<Order> findByStatus(@Param("status") String status);
    int updateStatus(@Param("orderId") String orderId, @Param("status") String status);
}
```

```xml
<!-- resources/mapper/OrderMapper.xml -->
<mapper namespace="com.example.order.mapper.OrderMapper">
  <select id="findById" resultType="com.example.order.domain.Order">
    SELECT order_id, status, amount_cents, created_at
    FROM orders
    WHERE order_id = #{orderId}
  </select>

  <select id="findByStatus" resultType="com.example.order.domain.Order">
    SELECT order_id, status, amount_cents, created_at
    FROM orders
    WHERE status = #{status}
    ORDER BY created_at DESC
  </select>

  <update id="updateStatus">
    UPDATE orders
    SET status = #{status}
    WHERE order_id = #{orderId} AND status = 'PENDING'
  </update>
</mapper>
```

### 3.2 Service 调用

```java
@Service
public class OrderService {
    private final OrderMapper orderMapper;

    public OrderService(OrderMapper orderMapper) {
        this.orderMapper = orderMapper;
    }

    public Order get(String orderId) {
        return orderMapper.findById(orderId);           // 结果自动映射为 Order
    }
}
```

## 四、核心知识

### 4.1 `#{}` 与 `${}`

![参数绑定与执行流程](./assets/02-MyBatis映射与动态SQL/02-参数绑定流程.svg)

```xml
<!-- 正确：预编译占位符，参数安全绑定 -->
SELECT * FROM orders WHERE order_id = #{orderId}

<!-- 错误：直接字符串替换，存在 SQL 注入风险 -->
SELECT * FROM orders WHERE order_id = '${orderId}'
```

`${}` 仅用于无法使用占位符的标识符，且必须白名单校验：

```java
private static final Set<String> SORT_COLUMNS = Set.of("created_at", "amount_cents");
public List<Order> list(String sortColumn, String order) {
    if (!SORT_COLUMNS.contains(sortColumn)) throw new IllegalArgumentException("invalid sort");
    String direction = "desc".equalsIgnoreCase(order) ? "DESC" : "ASC";
    return mapper.listSorted(sortColumn, direction);   // XML 中 ORDER BY ${sortColumn} ${direction}
}
```

### 4.2 参数与结果映射

- 单参数可直接引用属性；多参数使用 `@Param` 命名，XML 中使用参数名；
- 对象参数可直接引用属性名；集合参数使用 `@Param` 后在 `<foreach>` 中指定名称；
- 下划线转驼峰开启 `map-underscore-to-camel-case`，复杂映射使用 `<resultMap>`；
- 插入后回填主键：`useGeneratedKeys="true" keyProperty="id"`；
- 查询列显式列出，避免 `SELECT *` 与数据库结构变更耦合。

```xml
<insert id="insert" parameterType="com.example.order.domain.Order"
        useGeneratedKeys="true" keyProperty="id">
  INSERT INTO orders(order_id, status, amount_cents, created_at)
  VALUES (#{orderId}, #{status}, #{amountCents}, NOW())
</insert>
```

### 4.3 动态 SQL

![动态 SQL 与查询构建](./assets/02-MyBatis映射与动态SQL/03-动态SQL.svg)

```xml
<select id="search" resultType="com.example.order.domain.Order">
  SELECT order_id, status, amount_cents, created_at
  FROM orders
  <where>
    <if test="status != null and status != ''">
      AND status = #{status}
    </if>
    <if test="minAmount != null">
      AND amount_cents &gt;= #{minAmount}
    </if>
    <if test="orderIds != null and orderIds.size() > 0">
      AND order_id IN
      <foreach collection="orderIds" item="id" open="(" separator="," close=")">
        #{id}
      </foreach>
    </if>
  </where>
  ORDER BY created_at DESC
  LIMIT #{offset}, #{limit}
</select>
```

要点：

- `<where>` 自动去掉首个多余 `AND`，避免手写 `WHERE 1=1`；
- `<choose>/<when>/<otherwise>` 处理多分支条件；
- `<set>` 用于动态更新，自动去掉末尾逗号；
- `<trim>` 自定义前后缀裁剪；
- `<foreach>` 明确 `collection`、`item`、`open`、`separator`、`close`；
- 动态条件不能导致全表无索引扫描，必要时限制必填筛选或分页上限。

### 4.4 关联查询与 N+1 问题

```xml
<resultMap id="orderWithItems" type="com.example.order.domain.Order">
  <id column="order_id" property="orderId"/>
  <result column="status" property="status"/>
  <collection property="items" ofType="com.example.order.domain.OrderItem">
    <id column="item_id" property="itemId"/>
    <result column="sku_id" property="skuId"/>
    <result column="quantity" property="quantity"/>
  </collection>
</resultMap>
```

- 一对多优先一次关联查询或二次批量查询，避免每条订单再查一次明细（N+1）；
- 分页插件与 collection 联用时注意先分页主表，再批量补充子表，防止分页数量错误；
- 嵌套结果映射列名需要别名去重。

## 五、生产实践

### 5.1 缓存与事务

- MyBatis 一级缓存默认开启（SqlSession 级别），同一会话可能读到旧值，注意在事务与更新后的行为；
- 二级缓存默认关闭，生产谨慎开启，避免多实例与跨表数据不一致；
- 与 Spring 事务集成时，Mapper 调用必须在事务代理内，更新后及时清理缓存；
- 批量操作使用 `ExecutorType.BATCH` 或 `<foreach>` 分批执行，控制批大小与事务长度。

### 5.2 常见问题排查

| 现象 | 原因 | 首查 | 处理 |
|---|---|---|---|
| `Invalid bound statement` | XML 未加载、namespace 不匹配、方法名不一致 | 日志与 XML 位置 | 核对 `mapper-locations`、namespace、id |
| 参数为 null | 未加 `@Param` 或名称写错 | 参数列表 | 多参数加 `@Param` |
| 字段映射为 null | 下划线驼峰未开启或列别名缺失 | 配置与 SQL 列 | 开启配置或 resultMap |
| `TooManyResultsException` | 查询返回多行但方法返回单个对象 | 数据与 SQL | 增加唯一条件或返回 List |
| 更新影响 0 行 | 状态条件不满足或参数错误 | 消息与业务日志 | 检查幂等与状态 |
| 慢查询 | `<if>` 导致索引失效、深分页 | SQL 执行计划 | 补索引、限制条件、游标分页 |
| 批量插入慢 | 逐条提交、无批处理 | 日志与事务 | 批量插入 + 分批提交 |

### 5.3 检查清单

- [ ] 所有外部参数使用 `#{}`，不使用字符串拼接；
- [ ] `${}` 仅用于白名单标识符；
- [ ] 查询列显式，不依赖 `SELECT *`；
- [ ] 多参数使用 `@Param`，参数名与 XML 一致；
- [ ] 动态 SQL 有明确必填条件或分页上限，避免无界查询；
- [ ] 关联查询避免 N+1，结果映射正确；
- [ ] 写入方法具备状态条件或幂等保护；
- [ ] 慢 SQL 与参数日志可观测且不泄露敏感信息。

## 六、最佳实践案例：订单条件查询与状态更新

### 6.1 背景与目标

订单后台需要按状态、金额范围与订单号集合查询并分页，同时完成支付状态更新。要求参数安全、动态条件正确、更新语义幂等。

### 6.2 实现

![订单查询与更新案例](./assets/02-MyBatis映射与动态SQL/04-案例查询更新.svg)

```xml
<!-- OrderMapper.xml -->
<select id="search" resultType="com.example.order.domain.Order">
  SELECT order_id, status, amount_cents, created_at
  FROM orders
  <where>
    <if test="status != null and status != ''">
      AND status = #{status}
    </if>
    <if test="minAmount != null">
      AND amount_cents &gt;= #{minAmount}
    </if>
    <if test="orderIds != null and !orderIds.isEmpty()">
      AND order_id IN
      <foreach collection="orderIds" item="id" open="(" separator="," close=")">
        #{id}
      </foreach>
    </if>
  </where>
  ORDER BY created_at DESC
  LIMIT #{limit} OFFSET #{offset}
</select>
```

### 6.3 结果与复盘

```java
List<Order> list = orderMapper.search("PAID", 10000L, List.of("ORD-1", "ORD-2"), 20, 0);
int updated = orderMapper.updateStatus("ORD-1", "PAID");   // 状态条件保证只更新待支付订单
```

- 动态 SQL 使用 `<where>` 与 `<if>`，无多余 WHERE/AND；
- 使用参数占位符，防止注入；
- 查询限制分页，更新带状态条件保证并发安全；
- 生产补充慢查询监控与 SQL 执行计划检查。

**结论**：MyBatis 的核心是保持 SQL 透明可控，同时用参数绑定、结果映射、动态 SQL 与事务边界保证安全与性能。写清每一条 SQL 的条件与索引，才能避免半自动 ORM 常见的性能和数据问题。
