---
title: "Alembic数据库迁移"
category: "05-后端"
---

# Alembic数据库迁移

> 本篇介绍 Alembic 初始化、配置、自动生成迁移、升级回滚与生产变更流程，覆盖 ORM 模型变更到数据库版本管理的完整链路。
>
> 学习后能独立为 SQLAlchemy 项目配置 Alembic，生成并审核迁移脚本，在生产中安全执行加列、建索引与数据迁移。

## 一、概述

Alembic 是 SQLAlchemy 官方迁移工具，通过版本脚本记录数据库结构变化，使开发、测试与生产结构一致可追溯。

![Alembic 技术全景](./assets/02-Alembic数据库迁移/01-技术全景.svg)

| 范围 | 内容 |
|---|---|
| 初始化 | `alembic init`、`alembic.ini`、`env.py` |
| 版本脚本 | `revision --autogenerate`、`upgrade`、`downgrade` |
| 元数据 | `target_metadata = Base.metadata` |
| 生产实践 | 审核脚本、备份、锁与在线 DDL、数据回填、回滚 |

核心判断：**迁移脚本必须纳入代码评审并能在测试库演练；生产变更要评估锁表时间、回滚方案与数据兼容。**

### 1.2 核心概念

| 概念 | 说明 |
|---|---|
| Revision | 一次数据库结构变更脚本，带唯一版本号 |
| `head` | 当前最新版本 |
| `upgrade` / `downgrade` | 升级/回滚到指定版本 |
| autogenerate | 比较模型元数据与数据库结构生成脚本，仅作草稿 |
| 版本表 | `alembic_version` 记录当前数据库版本 |

## 二、环境配置

```bash
pip install alembic "sqlalchemy>=2.0"

# 在项目根目录初始化
alembic init migrations
```

```ini
# alembic.ini
[alembic]
script_location = migrations
sqlalchemy.url = postgresql+psycopg://app:secret@localhost:5432/order_db
# 生产不要把真实密码写入 ini，改为 env.py 读取环境变量或应用配置
```

```python
# migrations/env.py 片段
from order_tool.db import Base
import os
from sqlalchemy import engine_from_config, pool

config.set_main_option("sqlalchemy.url", os.environ["DATABASE_URL"])
target_metadata = Base.metadata
```

## 三、快速开始

```bash
# 根据模型生成迁移草稿
alembic revision --autogenerate -m "create orders table"

# 查看并审核 migrations/versions/xxxx_create_orders_table.py 后再执行
alembic upgrade head

# 回滚一个版本
alembic downgrade -1
```

生成脚本示例：

```python
def upgrade() -> None:
    op.create_table(
        "orders",
        sa.Column("id", sa.BigInteger(), primary_key=True),
        sa.Column("order_id", sa.String(length=64), nullable=False),
        sa.Column("status", sa.String(length=32), nullable=False),
        sa.Column("amount_cents", sa.BigInteger(), nullable=False),
        sa.UniqueConstraint("order_id", name="uq_orders_order_id"),
    )
    op.create_index("ix_orders_status", "orders", ["status"])

def downgrade() -> None:
    op.drop_index("ix_orders_status", table_name="orders")
    op.drop_table("orders")
```

## 四、核心知识

### 4.1 迁移执行流程

![Alembic 迁移流程](./assets/02-Alembic数据库迁移/02-迁移流程.svg)

模型修改 → `alembic revision --autogenerate` 生成草稿 → 人工审核补全（约束/回填/索引） → 测试库 `upgrade head` 与 `downgrade -1` 演练 → 生产备份 → 应用变更 → 验证结构 → 合并代码。

### 4.2 autogenerate 的盲区

autogenerate 只检测部分差异，以下必须人工检查或手写：

- 列重命名会被识别为删除+新增，可能丢数据；
- 数据迁移、回填、默认值更新；
- 部分索引、表达式索引、检查约束；
- 枚举类型变化、分区表、触发器与存储过程；
- 删除列/表需要先发布兼容版本，确认无代码引用后再删。

### 4.3 生产安全变更策略

| 变更 | 风险 | 安全做法 |
|---|---|---|
| 新增可空列 | 低 | 直接加；大表注意 DDL 锁 |
| 新增非空列 | 高 | 先加可空列 → 回填 → 加约束/默认 |
| 删除列 | 高 | 先停止代码使用，下一版本再删 |
| 修改列类型 | 高 | 新建列 + 双写回填 + 切换 + 删除旧列 |
| 建索引 | 中高 | 大表使用 `CREATE INDEX CONCURRENTLY`（按数据库支持） |
| 数据回填 | 中 | 分批更新，避免长事务和锁表 |

### 4.4 多环境与团队协作

- 开发/测试/生产使用同一迁移链，禁止手工改测试库后不补脚本；
- 多人并行开发出现多个 head 时，用 `alembic merge` 合并分支；
- CI 中对空库执行 `alembic upgrade head` 验证迁移链完整；
- 迁移脚本与应用代码同仓库、同一发布流程。

## 五、生产实践

### 5.1 常见问题排查

| 现象 | 原因 | 首查 | 处理 |
|---|---|---|---|
| Target database is not up to date | 数据库版本与本地 head 不一致 | `alembic current` | upgrade 或 merge 分支 |
| autogenerate 生成空脚本 | env.py 未绑定 metadata / 模型未导入 | env.py | 导入模型并设置 `target_metadata` |
| 循环导入 | env.py 导入应用配置触发循环 | 导入路径 | 只导入 Base 与模型模块 |
| 迁移锁表超时 | 大表 DDL 等待锁 | 数据库锁日志 | 低峰执行、设置 lock_timeout、在线 DDL |
| downgrade 失败 | 回滚脚本缺失或数据无法恢复 | 脚本与备份 | 测试库演练，生产先备份 |
| 数据丢失 | 手改自动脚本或先删列 | 评审记录 | 双写迁移与分阶段删除 |

### 5.2 检查清单

- [ ] 所有结构变更通过迁移脚本，无手工改表；
- [ ] autogenerate 草稿经过人工审核与补全；
- [ ] 迁移在空库与升级路径测试通过；
- [ ] 生产变更前备份并评估锁表时间；
- [ ] 删除/改类型采用兼容迁移分多版本；
- [ ] 团队迁移分支合并到单一 head。

## 六、最佳实践案例：为订单表新增支付时间字段

![订单表迁移案例](./assets/02-Alembic数据库迁移/03-案例迁移.svg)

```text
版本 1：新增可空列 paid_at
版本 2：分批回填历史已支付订单 paid_at = updated_at
版本 3：应用改为读写 paid_at
版本 4：确认无旧引用后添加约束/索引
```

**结论**：Alembic 让数据库结构与代码一样可版本化。关键不是会敲 autogenerate，而是审核脚本、分阶段兼容迁移与生产演练，避免锁表和数据不可逆损失。
