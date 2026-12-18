---
title: "SQLAlchemy数据访问"
category: "05-后端"
---

# SQLAlchemy数据访问

> 本篇介绍 SQLAlchemy 2.x ORM、Engine/Session、模型定义、查询、事务与连接池，覆盖 FastAPI/后端服务的数据访问最佳实践。
>
> 学习后能独立配置数据库连接、定义 ORM 模型与关系，正确管理 Session 与事务，并排查连接泄漏、N+1 与懒加载问题。

## 一、概述

SQLAlchemy 是 Python 主流 ORM 与 SQL 工具：Core 提供 SQL 表达式，ORM 映射 Python 类与数据库表，Session 管理事务与对象状态。

![SQLAlchemy 技术全景](./assets/01-SQLAlchemy数据访问/01-技术全景.svg)

| 范围 | 内容 |
|---|---|
| 连接 | `create_engine`、连接池、驱动 URL |
| 会话 | `Session`、事务、提交与回滚 |
| 模型 | `DeclarativeBase`、字段、关系、索引 |
| 查询 | `select()`、条件、分页、聚合、预加载 |
| 工程实践 | Session 生命周期、异步驱动、迁移、N+1 |

核心判断：**一个请求一个 Session，事务边界在 Service；不要在查询中无限懒加载，也不要共享长生命周期 Session。**

### 1.2 核心概念

| 概念 | 说明 |
|---|---|
| Engine | 数据库连接池与方言配置，全局单例 |
| Session | 工作单元，跟踪对象状态并管理事务 |
| `DeclarativeBase` | ORM 模型基类 |
| `Mapped`/`mapped_column` | SQLAlchemy 2.x 类型化字段声明 |
| `select()` | 2.x 查询构造器 |
| `Session.commit/rollback` | 事务提交与回滚 |

## 二、环境配置

```bash
pip install "sqlalchemy>=2.0" psycopg[binary]
# MySQL: pymysql / asyncmy；SQLite 内置
```

```python
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker, DeclarativeBase

class Base(DeclarativeBase):
    pass

engine = create_engine(
    "postgresql+psycopg://app:secret@localhost:5432/order_db",  # 生产读取环境变量
    pool_size=10,
    max_overflow=20,
    pool_pre_ping=True,                 # 取连接前检测有效性，避免数据库断连
    echo=False,                         # 开发可开启 SQL 日志
)
SessionLocal = sessionmaker(bind=engine, expire_on_commit=False)  # 显式管理事务
```

## 三、快速开始

```python
from datetime import datetime
from sqlalchemy import String, DateTime, BigInteger
from sqlalchemy.orm import Mapped, mapped_column

class Order(Base):
    __tablename__ = "orders"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    order_id: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    status: Mapped[str] = mapped_column(String(32), index=True)
    amount_cents: Mapped[int]
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)
```

```python
with SessionLocal() as session:
    order = Order(order_id="ORD-1", status="PENDING", amount_cents=19900)
    session.add(order)
    session.commit()                                    # 提交事务
    print(order.id)                                     # 自增主键回填
```

## 四、核心知识

### 4.1 Engine、Session 与事务

![SQLAlchemy 请求与事务链路](./assets/01-SQLAlchemy数据访问/02-会话事务.svg)

```python
from sqlalchemy import select

def mark_paid(session, order_id: str) -> bool:
    try:
        order = session.scalar(select(Order).where(Order.order_id == order_id))
        if order is None or order.status != "PENDING":
            return False
        order.status = "PAID"
        session.commit()                                # 显式提交
        return True
    except Exception:
        session.rollback()                              # 异常回滚
        raise
```

规则：

- Engine 全局创建一次，不每个请求创建；
- 每个请求持有独立 Session，请求结束关闭（FastAPI 依赖注入 `yield`）；
- 事务由 Service 统一提交或回滚，不跨请求共享 Session；
- `expire_on_commit=False` 让提交后仍可读取对象字段，避免序列化时触发额外查询；
- 查询后修改对象属于脏检查，`commit` 时自动生成 UPDATE。

### 4.2 查询与结果

```python
from sqlalchemy import func, select

# 条件查询
stmt = select(Order).where(Order.status == "PAID").order_by(Order.created_at.desc()).limit(20)
orders = session.scalars(stmt).all()

# 聚合
total = session.scalar(select(func.coalesce(func.sum(Order.amount_cents), 0)).where(Order.status == "PAID"))

# 分页
page = session.scalars(select(Order).offset(40).limit(20)).all()
```

- 使用 `session.scalars()` 取单列/实体列表，`session.execute()` 取元组行；
- 避免字符串拼接 SQL；动态条件使用 SQLAlchemy 表达式；
- 需要复杂 SQL 时使用 `text()` + 绑定参数或 Core 查询；
- 批量写入使用 `session.add_all()` 并按批次提交。

### 4.3 关系与加载策略

```python
from sqlalchemy import ForeignKey
from sqlalchemy.orm import relationship

class OrderItem(Base):
    __tablename__ = "order_items"
    id: Mapped[int] = mapped_column(primary_key=True)
    order_id: Mapped[int] = mapped_column(ForeignKey("orders.id"))
    sku_id: Mapped[str]
    quantity: Mapped[int]

class Order(Base):
    __tablename__ = "orders"
    id: Mapped[int] = mapped_column(primary_key=True)
    # 其他字段省略
    items: Mapped[list[OrderItem]] = relationship(back_populates="order", lazy="raise")
```

- `lazy="raise"` 强制显式加载，防止序列化时 N+1 查询；
- 使用 `selectinload(Order.items)` 预加载一对多关系；
- `joinedload` 适合一对一/少数量多对一，注意结果去重；
- 异步引擎下懒加载不可用，必须使用 `selectinload` 等预加载。

### 4.4 异步 SQLAlchemy

```python
from sqlalchemy.ext.asyncio import create_async_engine, async_sessionmaker

engine = create_async_engine("postgresql+psycopg://...", pool_size=10)
AsyncSessionLocal = async_sessionmaker(engine, expire_on_commit=False)

async def get_order(order_id: str):
    async with AsyncSessionLocal() as session:
        stmt = select(Order).where(Order.order_id == order_id)
        return await session.scalar(stmt)
```

- FastAPI 异步接口使用 `AsyncSession`，同步接口可用同步 Session；
- 异步 Session 中所有数据库操作必须 `await`；
- 不在异步代码中调用同步数据库驱动阻塞事件循环。

## 五、生产实践

### 5.1 常见问题排查

| 现象 | 原因 | 首查 | 处理 |
|---|---|---|---|
| 连接泄露/池耗尽 | Session 未关闭、长事务 | 连接池指标 | `with Session` 或依赖注入关闭 |
| N+1 查询 | 序列化关系时懒加载 | SQL 日志 | `selectinload` 预加载，`lazy=raise` |
| 数据丢失 | commit 后对象过期访问 | 日志 | `expire_on_commit=False` 或重新查询 |
| 事务未回滚 | 异常路径缺 rollback | 代码 | try/except rollback 后抛出 |
| 并发更新丢失 | 无版本号或条件更新 | 业务日志 | 乐观锁 `version_id_col` 或条件更新 |
| 查询慢 | 缺索引、深分页 | 执行计划 | 建索引、游标分页 |
| 数据库断连 | 云数据库空闲超时 | 连接错误 | `pool_pre_ping=True`、`pool_recycle` |

### 5.2 检查清单

- [ ] Engine 单例，连接池参数按数据库容量配置；
- [ ] 每请求独立 Session 并可靠关闭；
- [ ] 事务边界在 Service，异常回滚；
- [ ] 关系查询显式预加载，避免 N+1；
- [ ] 写操作带唯一约束/条件更新/版本控制；
- [ ] 迁移由 Alembic 管理，不手工改生产表；
- [ ] 查询有索引与分页上限。

## 六、最佳实践案例：订单支付状态更新

![订单支付更新流程](./assets/01-SQLAlchemy数据访问/03-案例订单更新.svg)

```python
from sqlalchemy import update

def pay_order(session, order_id: str) -> bool:
    result = session.execute(
        update(Order)
        .where(Order.order_id == order_id, Order.status == "PENDING")
        .values(status="PAID")
    )
    session.commit()
    return result.rowcount == 1                      # 条件更新保证并发安全
```

**结论**：SQLAlchemy 的核心是正确管理 Session 事务和加载策略。显式事务、预加载关系、条件更新与迁移工具配合，才能避免 ORM 常见的 N+1、连接泄漏与并发问题。
