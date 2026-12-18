---
title: "MyBatis-Plus数据访问"
category: "05-后端"
---

# MyBatis-Plus数据访问

> 本篇介绍 MyBatis-Plus 的 BaseMapper、IService、条件构造器、分页插件与逻辑删除，帮助在保持 SQL 可控的同时减少重复 CRUD。
>
> 学习后能独立配置 MyBatis-Plus，写出安全的分页条件查询、批量操作与逻辑删除，并排查插件失效、分页异常与性能问题。

## 一、概述

MyBatis-Plus 是 MyBatis 的增强工具：提供通用 CRUD、条件构造器、分页、逻辑删除、自动填充等能力，不改变 MyBatis 的 SQL 可插拔特性。

![MyBatis-Plus 技术全景](./assets/03-MyBatis-Plus数据访问/01-技术全景.svg)

| 范围 | 内容 |
|---|---|
| 通用 CRUD | `BaseMapper<T>` 提供 insert/selectById/update/delete 等方法 |
| 条件构造器 | `LambdaQueryWrapper` / `LambdaUpdateWrapper` 类型安全构建条件 |
| 插件 | 分页插件、乐观锁插件、防止全表更新删除插件 |
| 工程实践 | 逻辑删除、自动填充、主键策略、批量性能、边界控制 |

核心判断：**MyBatis-Plus 适合标准 CRUD；复杂 SQL 仍写 XML 或注解，条件必须参数化，禁止无条件全表更新/删除。**

### 1.2 核心概念

| 概念 | 说明 |
|---|---|
| `BaseMapper<T>` | 继承后获得单表 CRUD 方法 |
| `IService<T>` / `ServiceImpl` | Service 层封装，提供 save/saveBatch/updateById 等 |
| `Wrapper` | 条件构造器，推荐 Lambda 形式避免字段名字符串 |
| 分页插件 | 拦截 SQL 自动拼接 count 与分页，需显式注册 |
| 逻辑删除 | 用删除标记字段代替物理删除，查询自动过滤 |

> 边界：本篇聚焦 MyBatis-Plus 标准用法；复杂联表、性能优化仍按 MyBatis SQL 方式处理。

## 二、环境配置

```xml
<dependency>
  <groupId>com.baomidou</groupId>
  <artifactId>mybatis-plus-spring-boot3-starter</artifactId>
  <version>3.5.7</version>
</dependency>
```

```java
@Configuration
public class MybatisPlusConfig {
    @Bean
    public MybatisPlusInterceptor mybatisPlusInterceptor() {
        MybatisPlusInterceptor interceptor = new MybatisPlusInterceptor();
        interceptor.addInnerInterceptor(new PaginationInnerInterceptor(DbType.MYSQL));  // 注册分页插件
        interceptor.addInnerInterceptor(new BlockAttackInnerInterceptor());             // 阻止全表更新与删除
        return interceptor;
    }
}
```

```yaml
mybatis-plus:
  configuration:
    map-underscore-to-camel-case: true
    log-impl: org.apache.ibatis.logging.stdout.StdOutImpl   # 开发调试，生产改用日志框架
  global-config:
    db-config:
      logic-delete-field: deleted
      logic-delete-value: 1
      logic-not-delete-value: 0
```

## 三、快速开始

```java
@TableName("orders")
public class Order {
    @TableId(type = IdType.ASSIGN_ID)                // 雪花 ID 或数据库自增按项目约定
    private Long id;
    private String orderId;
    private String status;
    private Long amountCents;
    @TableLogic
    private Integer deleted;
    // getter/setter 省略
}

@Mapper
public interface OrderMapper extends BaseMapper<Order> {
}

Order order = new Order();
order.setOrderId("ORD-1001");
order.setStatus("PENDING");
order.setAmountCents(19900L);
orderMapper.insert(order);                            // 自动生成 SQL

Order found = orderMapper.selectById(order.getId());
```

## 四、核心知识

### 4.1 条件构造器

![MyBatis-Plus 查询链路](./assets/03-MyBatis-Plus数据访问/02-查询与插件链路.svg)

```java
import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;

List<Order> orders = orderMapper.selectList(
        new LambdaQueryWrapper<Order>()
                .eq(Order::getStatus, "PAID")
                .ge(Order::getAmountCents, 10000L)
                .likeRight(Order::getOrderId, "ORD-")
                .orderByDesc(Order::getId)
                .last("LIMIT 100")
);
```

- 优先使用 Lambda 条件构造器，字段重命名后编译期可发现问题；
- `eq/ne/gt/ge/lt/le/like/ between/in/orderBy` 等方法对应 SQL 条件；
- 所有值通过参数绑定，不把用户输入拼接到 `.last()` 或 `apply()` 中；
- `.last("LIMIT 1")` 只能使用常量片段，不能带外部参数；
- 复杂多表查询使用自定义 XML，不强行用 Wrapper 拼接。

### 4.2 分页查询

```java
import com.baomidou.mybatisplus.extension.plugins.pagination.Page;

Page<Order> page = new Page<>(1, 20);                 // 当前页从 1 开始，每页 20
Page<Order> result = orderMapper.selectPage(page,
        new LambdaQueryWrapper<Order>()
                .eq(Order::getStatus, "PAID")
                .orderByDesc(Order::getId));

System.out.println(result.getTotal());               // 总数
System.out.println(result.getRecords());             // 当前页数据
```

- 分页插件必须注册，否则 `Page` 参数不会生效；
- 限制每页最大条数，防止接口一次查询上万条；
- 深分页性能差时改用游标/基于 ID 的分页；
- 统计总数较慢可关闭 count 或使用近似统计。

### 4.3 更新与批量操作

```java
// 条件更新：只更新待支付订单，返回受影响行数，保证幂等语义
int rows = orderMapper.update(null,
        new LambdaUpdateWrapper<Order>()
                .eq(Order::getOrderId, "ORD-1001")
                .eq(Order::getStatus, "PENDING")
                .set(Order::getStatus, "PAID"));
if (rows == 0) {
    throw new IllegalStateException("订单不存在或状态已变更");
}
```

- 更新条件必须包含唯一键或状态条件，防止误更新全部数据；
- 批量插入使用 `saveBatch` 时配置合理 batchSize（如 500），或自定义 `<foreach>` 批量 SQL；
- 逻辑删除自动把 `UPDATE ... SET deleted=1`，查询自动追加 `deleted=0`；
- 自动填充 `createTime`/`updateTime` 使用 `MetaObjectHandler`，避免每个 Service 手动赋值。

## 五、生产实践

### 5.1 常见问题排查

| 现象 | 常见原因 | 首查 | 处理 |
|---|---|---|---|
| 分页返回全部数据 | 分页插件未注册 | 配置类 | 注册 `PaginationInnerInterceptor` |
| 条件字段不生效 | 字段名与列名不一致 | 实体注解与 SQL 日志 | 配置 `@TableField` 或开启驼峰 |
| 逻辑删除后查不到历史数据 | 查询自动过滤 | 业务需求 | 回收站单独查询或物理删除策略 |
| `BlockAttack` 抛异常 | 更新/删除没有 where 条件 | 日志 | 补条件，禁止全表更新 |
| 批量插入慢 | 逐条提交、无分批 | SQL 日志 | 批量 SQL + 分批事务 |
| 主键冲突 | 自定义 ID 与数据库策略不一致 | 表结构 | 统一雪花/自增策略 |

### 5.2 使用边界

- 通用 CRUD 用 BaseMapper/IService，复杂查询写 XML；
- `@TableField(exist=false)` 标记非表字段；
- 逻辑删除字段加索引，避免查询全表过滤；
- 多表联查注意字段别名与 SQL 清晰度；
- 不依赖代码生成直接上生产，生成后必须审查实体注解与查询条件。

## 六、最佳实践案例：订单分页与状态更新

![案例分页与状态更新](./assets/03-MyBatis-Plus数据访问/03-案例分页更新.svg)

```java
@GetMapping("/orders")
public Page<Order> list(@RequestParam(required = false) String status,
                        @RequestParam(defaultValue = "1") long page,
                        @RequestParam(defaultValue = "20") long size) {
    long safeSize = Math.min(size, 100);              // 限制最大页大小
    LambdaQueryWrapper<Order> wrapper = new LambdaQueryWrapper<Order>()
            .eq(status != null && !status.isBlank(), Order::getStatus, status)
            .orderByDesc(Order::getId);
    return orderMapper.selectPage(new Page<>(page, safeSize), wrapper);
}
```

- 动态条件使用条件重载 `.eq(condition, column, value)`，不拼接 SQL；
- 分页上限保护数据库；
- 状态更新使用条件更新返回行数，配合业务幂等判断。

**结论**：MyBatis-Plus 提升 CRUD 效率，但需要明确边界：简单单表交给通用方法，复杂查询回到 SQL；分页、逻辑删除、批量与全表保护都要正确配置并监控。
