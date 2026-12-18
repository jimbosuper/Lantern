---
title: "Python类型注解"
category: "05-后端"
---

# Python类型注解

> 本篇介绍 Python 类型注解、泛型、Protocol、TypedDict 与静态类型检查，覆盖从函数标注到 mypy/pyright 落地的完整流程。
>
> 学习后能为函数、数据结构与接口编写清晰类型注解，使用 dataclass/TypedDict/Protocol 表达契约，并配置检查工具避免 Any 泛滥。

## 一、概述

Python 是动态类型语言，类型注解本身不阻止运行时错误，但配合静态检查器、IDE 与运行时框架（Pydantic/FastAPI），可以提前发现类型错误、提升可读性并自动生成文档。

![Python 类型注解技术全景](./assets/03-Python类型注解/01-技术全景.svg)

| 范围 | 内容 |
|---|---|
| 基础标注 | 参数、返回值、变量、容器类型 |
| 复合类型 | `Optional`、`Union`、`Callable`、`Literal`、`TypeVar`、`A \| B`（Python 3.10+ 联合类型） |
| 结构化类型 | `Protocol`、`TypedDict`、`dataclass` |
| 工具链 | mypy、pyright、IDE 类型提示、CI 检查 |
| 运行时校验 | Pydantic/FastAPI 模型与注解配合 |

核心判断：**注解是静态契约，不会在运行时自动校验；外部输入仍需显式校验或使用 Pydantic。**

### 1.2 核心概念

| 概念 | 说明 |
|---|---|
| 类型注解 | 变量、参数、返回值的类型声明 |
| 静态类型检查 | 不运行程序，用工具分析类型错误 |
| `Any` | 放弃类型检查，应尽量限制 |
| 泛型 | 用 `TypeVar`/类型参数表示可复用类型关系 |
| `Protocol` | 结构化子类型，无需显式继承 |
| `TypedDict` | 描述 dict 的键和值类型 |
| 运行时校验 | 注解通常不校验，Pydantic 等负责校验 |

## 二、环境配置

```bash
python3 -m venv .venv && source .venv/bin/activate
pip install mypy pydantic
```

```toml
# pyproject.toml
[tool.mypy]
python_version = "3.12"
strict = true                     # 新项目建议严格模式
warn_unused_ignores = true
disallow_untyped_defs = true
```

运行：

```bash
mypy src/
```

## 三、快速开始

```python
from decimal import Decimal

def calculate_total(amount: Decimal, discount_percent: int = 0) -> Decimal:
    if amount < 0:
        raise ValueError("amount must be >= 0")
    return amount * (Decimal(100 - discount_percent) / Decimal(100))

total: Decimal = calculate_total(Decimal("199.00"), 10)
print(total)                                    # 179.100
```

类型检查可以发现 `calculate_total("199", 10)` 这样的参数错误，即使程序运行前不会报错。

## 四、核心知识

### 4.1 基础与复合类型

![类型检查流程](./assets/03-Python类型注解/02-检查与校验.svg)

```python
from collections.abc import Callable, Iterable, Iterator, Mapping, Sequence
from typing import Literal, TypeAlias

OrderId: TypeAlias = str                        # 类型别名，提升可读性
Status = Literal["PENDING", "PAID", "CANCELLED"]

def find_orders(status: Status, limit: int = 20) -> list[dict[str, object]]:
    return []                                   # 示例

def process(ids: Iterable[OrderId], callback: Callable[[OrderId], None]) -> None:
    for order_id in ids:
        callback(order_id)

def merge(a: Mapping[str, int], b: Mapping[str, int]) -> dict[str, int]:
    return {**a, **b}
```

| 写法 | 含义 | 建议 |
|---|---|---|
| `list[str]` | 字符串列表 | Python 3.9+ 优先内置泛型 |
| `dict[str, int]` | 字符串到整数映射 | 键值类型明确 |
| `str \| None` | 可为空字符串 | 3.10+ 写法，替代 `Optional[str]` |
| `Literal["PAID"]` | 限定字面量集合 | 状态枚举或字符串常量 |
| `Callable[[str], None]` | 可调用对象 | 回调与依赖注入接口 |
| `Any` | 未知类型 | 仅在边界使用并注释原因 |

### 4.2 dataclass、TypedDict 与 Protocol

```python
from dataclasses import dataclass

@dataclass(frozen=True)
class Order:
    order_id: str
    amount_cents: int
    status: str = "PENDING"

from typing import TypedDict

class OrderDict(TypedDict):
    order_id: str
    amount_cents: int
    status: str

from typing import Protocol

class PaymentChannel(Protocol):
    def pay(self, order_id: str, amount_cents: int) -> str: ...
```

- `dataclass` 表达领域数据对象，类型明确、比较与 `repr` 自动生成；
- `TypedDict` 用于描述 JSON/字典结构，但不会自动校验运行时数据；
- `Protocol` 定义接口能力，实现类不需要显式继承；
- 对外部输入（HTTP、文件、配置）使用 Pydantic `BaseModel` 做运行时校验并生成类型。

### 4.3 泛型与容器类型

```python
from typing import TypeVar, Generic

T = TypeVar("T")

def first(items: list[T]) -> T | None:
    return items[0] if items else None

class Repository(Generic[T]):
    def __init__(self) -> None:
        self._items: list[T] = []

    def add(self, item: T) -> None:
        self._items.append(item)

    def all(self) -> list[T]:
        return list(self._items)
```

- 泛型把输入与输出类型关系表达给检查器；
- 不要为了“看起来高级”引入过度泛型，业务代码以清晰为主；
- 协变/逆变等高级特性仅在库设计中使用。

### 4.4 运行时校验：Pydantic

```python
from pydantic import BaseModel, Field, ValidationError

class CreateOrderRequest(BaseModel):
    customer_id: str = Field(min_length=1)
    amount_cents: int = Field(gt=0)

try:
    req = CreateOrderRequest(customer_id="C-1", amount_cents=-1)
except ValidationError as exc:
    print(exc.errors())                         # 返回结构化校验错误
```

- FastAPI 使用类型注解自动解析请求与生成 OpenAPI 文档；
- 内部函数依赖静态检查，接口边界依赖 Pydantic 等运行时校验；
- 不要信任 `# type: ignore`，优先修复类型而不是忽略。

### 4.5 严格检查与 Any 治理

```python
from typing import Any

def parse_payload(data: Any) -> dict[str, object]:
    if not isinstance(data, dict):
        raise TypeError("payload must be dict")
    return data                                   # 入口收窄后，内部类型可确定
```

- 外部边界可以短暂使用 `Any`，进入系统后尽快收窄为具体类型；
- 使用 `unknown` 思路：先 `isinstance`、`hasattr` 或 Pydantic 校验；
- 新项目开启 `strict`，旧项目先对新增模块严格；
- 在 CI 中运行 mypy/pyright，防止类型退化。

## 五、生产实践

### 5.1 常见问题排查

| 现象 | 原因 | 首查 | 处理 |
|---|---|---|---|
| 类型检查不生效 | 未运行 mypy、文件不在范围 | mypy 输出 | 配置检查目录与 CI |
| 注解与运行时不一致 | 注解不会运行时校验 | 外部输入 | 使用 Pydantic/显式校验 |
| `Any` 扩散 | 入口返回 `Any` | `reveal_type` | 入口收窄并补类型 |
| 循环导入 | 类型注解引用自身模块 | import 错误 | `from __future__ import annotations` 或重排结构 |
| 泛型推导失败 | 容器缺少参数类型 | IDE 提示 | 标注 `list[str]` 等 |
| 第三方库无类型 | 缺少 stubs | mypy 报错 | 安装 types-* 或局部忽略并说明 |

### 5.2 检查清单

- [ ] 公共函数参数与返回值都有注解；
- [ ] 容器写清元素类型，不裸用 `list`/`dict`；
- [ ] 外部输入用 Pydantic 或显式校验；
- [ ] Protocol/TypedDict/dataclass 表达契约；
- [ ] `Any`、`type: ignore` 有理由且受控；
- [ ] CI 执行 mypy/pyright 且配置明确；
- [ ] 类型注解与运行时行为一致。

## 六、最佳实践案例：订单创建请求校验与类型模型

![订单类型与校验案例](./assets/03-Python类型注解/03-案例类型校验.svg)

```python
from pydantic import BaseModel, Field

class OrderItemRequest(BaseModel):
    sku_id: str = Field(min_length=1)
    quantity: int = Field(gt=0, le=999)

class CreateOrderRequest(BaseModel):
    customer_id: str = Field(min_length=1)
    items: list[OrderItemRequest] = Field(min_length=1)

def total_quantity(req: CreateOrderRequest) -> int:
    return sum(item.quantity for item in req.items)  # 类型明确，IDE 可补全
```

**结论**：类型注解的价值在于把隐式约定变成可检查契约。静态检查、Protocol 与 Pydantic 运行时校验配合，能显著减少 Python 项目的低级错误和接口文档漂移。
