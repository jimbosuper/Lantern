---
title: "Python面向对象"
category: "05-后端"
---

# Python面向对象

> 本篇介绍 Python 类与对象、属性、继承与 MRO、协议与抽象基类、dataclass 与组合设计，覆盖从数据模型到可扩展业务代码的完整流程。
>
> 学习后能独立设计清晰的数据类与服务类，正确使用封装、属性校验、协议和组合，避免可变类属性与继承滥用。

## 一、概述

Python 的面向对象强调清晰的接口与鸭子类型：类封装数据与行为，魔法方法让对象融入语言协议，组合与协议优先于复杂继承。

![Python 面向对象全景](./assets/02-Python面向对象/01-技术全景.svg)

| 范围 | 内容 |
|---|---|
| 类与对象 | `__init__`、实例属性、类属性、属性校验 |
| 继承与多态 | 单继承、多继承 MRO、方法重写、`super()` |
| 语言协议 | `__str__`、`__repr__`、`__eq__`、`__len__`、迭代协议 |
| 抽象与组合 | `abc` 抽象基类、`Protocol`、dataclass、依赖注入 |
| 工程实践 | 不可变数据、类型注解、避免可变类属性 |

### 1.2 核心概念

| 概念 | 说明 |
|---|---|
| 类 Class | 描述对象属性与方法的模板 |
| 实例 Instance | 类的具体对象 |
| 实例属性 | 存在实例 `__dict__` 中的数据 |
| 类属性 | 所有实例共享，修改需谨慎 |
| 魔术方法 | 以双下划线包围的特殊方法，实现语言协议 |
| `@property` | 将方法变为属性访问，做校验与计算 |
| `dataclass` | 自动生成构造器、比较与表示方法的数据类 |
| `Protocol` | 结构化子类型协议，无需显式继承 |

核心判断：**Python 面向对象优先使用 dataclass 表示数据、用 Protocol/ABC 定义能力、用组合注入依赖；继承仅用于真正的 is-a 关系。**

## 二、环境配置

Python 3.12/3.13 + 虚拟环境即可：

```bash
python3 --version
python3 -m venv .venv && source .venv/bin/activate
```

## 三、快速开始

```python
from dataclasses import dataclass

@dataclass(frozen=True)                          # 不可变数据类，自动生成 __init__/__eq__/__repr__
class Order:
    order_id: str
    amount_cents: int
    status: str = "PENDING"

    def __post_init__(self) -> None:             # 构造后校验不变量
        if self.amount_cents < 0:
            raise ValueError("amount_cents must be >= 0")
        if not self.order_id:
            raise ValueError("order_id must not be blank")

order = Order("ORD-1", 19900)
print(order)                                      # Order(order_id='ORD-1', amount_cents=19900, status='PENDING')
```

## 四、核心知识

### 4.1 类、实例与属性

![Python 类与实例](./assets/02-Python面向对象/02-类与实例.svg)

```python
class OrderService:
    default_status = "PENDING"                   # 类属性：共享且应视为常量

    def __init__(self, repository) -> None:
        self._repository = repository            # 单下划线：约定为内部使用
        self._cache: dict[str, str] = {}          # 每个实例独立，绝不在类上定义可变容器

    @property
    def repository(self):
        return self._repository

    def get_status(self, order_id: str) -> str:
        if order_id in self._cache:
            return self._cache[order_id]
        order = self._repository.find(order_id)
        return order.status
```

注意：

- 类上定义 `items: list = []` 会被所有实例共享，造成数据串扰；
- 属性校验使用 `__post_init__` 或 `@property`；
- 内部属性用单下划线，避免双下划线名称改写导致调试困难；
- 返回可变对象时注意防御性复制或使用不可变类型。

### 4.2 魔术方法与数据模型

```python
@dataclass(frozen=True)
class Money:
    cents: int

    def __post_init__(self):
        if self.cents < 0:
            raise ValueError("cents must be >= 0")

    def __add__(self, other: "Money") -> "Money":     # 支持 money + money
        if not isinstance(other, Money):
            return NotImplemented
        return Money(self.cents + other.cents)

    def format(self) -> str:
        return f"¥{self.cents / 100:.2f}"

print(Money(19900) + Money(100))                   # Money(cents=20000)
```

常用方法：

| 方法 | 用途 |
|---|---|
| `__repr__` | 调试表示，尽量可重建对象 |
| `__str__` | 面向用户展示 |
| `__eq__` / `__hash__` | 值相等与哈希，不可变对象才可安全作为 dict key |
| `__len__` / `__getitem__` | 容器协议 |
| `__iter__` | 可迭代对象 |
| `__enter__`/`__exit__` | 上下文管理器 |

### 4.3 继承、MRO 与多态

![Python 继承与协议](./assets/02-Python面向对象/03-继承与协议.svg)

```python
from abc import ABC, abstractmethod

class PaymentChannel(ABC):
    @abstractmethod
    def pay(self, order_id: str, amount_cents: int) -> str:
        """返回交易号"""

class AlipayChannel(PaymentChannel):
    def pay(self, order_id: str, amount_cents: int) -> str:
        if amount_cents <= 0:
            raise ValueError("amount must be > 0")
        return f"ALI-{order_id}"

class WechatChannel(PaymentChannel):
    def pay(self, order_id: str, amount_cents: int) -> str:
        if amount_cents <= 0:
            raise ValueError("amount must be > 0")
        return f"WX-{order_id}"

def checkout(channel: PaymentChannel, order_id: str, amount: int) -> str:
    return channel.pay(order_id, amount)           # 多态：依赖抽象接口
```

- Python 支持多继承，使用 C3 线性化 MRO；优先单继承 + 组合；
- 调用父类方法使用 `super()`，不要直接写父类类名；
- ABC 强制子类实现抽象方法，适合框架扩展点；
- 鸭子类型与 `Protocol` 允许无需继承就满足接口：

```python
from typing import Protocol

class Notifier(Protocol):
    def send(self, order_id: str) -> None: ...

class EmailNotifier:
    def send(self, order_id: str) -> None:
        print("email", order_id)

def notify(notifier: Notifier, order_id: str) -> None:
    notifier.send(order_id)                        # EmailNotifier 结构上满足 Protocol
```

### 4.4 组合与依赖注入

```python
class CheckoutService:
    def __init__(self, channel: PaymentChannel, notifier: Notifier) -> None:
        self._channel = channel                    # has-a / uses-a，便于替换与测试
        self._notifier = notifier

    def pay(self, order_id: str, amount_cents: int) -> str:
        tx_id = self._channel.pay(order_id, amount_cents)
        self._notifier.send(order_id)
        return tx_id
```

- 依赖在构造器传入，不在方法内部 `new` 具体实现；
- 测试时注入 `FakeChannel`/`FakeNotifier`，无需网络；
- 不为“复用几行代码”选择继承；
- 数据类集中业务数据与校验，服务类组织流程。

## 五、生产实践

### 5.1 常见问题排查

| 现象 | 原因 | 首查 | 处理 |
|---|---|---|---|
| 多实例数据互相影响 | 类属性使用可变容器 | 类定义 | 移到 `__init__` 实例属性 |
| `TypeError: takes 1 positional argument` | 忘记 `self` 参数 | 方法签名 | 补 `self` |
| `AttributeError` | 属性未初始化或拼写错误 | 构造器 | 在 `__init__` 初始化全部属性 |
| 对象作为 dict key 行为异常 | 重写 `__eq__` 未重写 `__hash__` | 类定义 | 使用不可变对象或同时重写 |
| 抽象类无法实例化 | 未实现抽象方法 | 异常信息 | 实现方法或改协议 |
| 多继承方法调用混乱 | 层级复杂、`super` 使用错 | MRO 打印 `Cls.__mro__` | 重构为组合 |

### 5.2 检查清单

- [ ] 数据对象优先使用 `dataclass(frozen=True)`；
- [ ] 不把可变容器定义为类属性；
- [ ] 构造器完成不变量校验；
- [ ] 依赖通过构造器注入并依赖抽象/协议；
- [ ] 魔术方法行为符合语言预期；
- [ ] 继承层级浅，优先组合；
- [ ] 类型注解覆盖公共接口。

## 六、最佳实践案例：可替换支付渠道模型

![可替换支付渠道模型](./assets/02-Python面向对象/04-案例支付模型.svg)

```python
from dataclasses import dataclass
from typing import Protocol

@dataclass(frozen=True)
class PaymentResult:
    success: bool
    tx_id: str | None
    message: str

class PaymentChannel(Protocol):
    name: str
    def pay(self, order_id: str, amount_cents: int) -> PaymentResult: ...

class MockChannel:
    name = "mock"
    def pay(self, order_id: str, amount_cents: int) -> PaymentResult:
        if amount_cents <= 0:
            return PaymentResult(False, None, "金额必须大于 0")
        return PaymentResult(True, f"MOCK-{order_id}", "ok")

class CheckoutService:
    def __init__(self, channel: PaymentChannel) -> None:
        self._channel = channel
    def checkout(self, order_id: str, amount_cents: int) -> PaymentResult:
        if not order_id:
            return PaymentResult(False, None, "订单号不能为空")
        return self._channel.pay(order_id, amount_cents)
```

**结论**：Python 面向对象的核心是用数据类表达数据、用协议/抽象类表达能力、用组合注入变化。保持对象不可变与依赖清晰，代码才能在 FastAPI 与业务逻辑中长期可维护。
