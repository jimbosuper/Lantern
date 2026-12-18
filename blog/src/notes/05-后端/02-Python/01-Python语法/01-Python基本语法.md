---
title: "Python基本语法"
category: "05-后端"
---

# Python基本语法

> 本篇介绍 Python 环境、变量与类型、控制流、函数、常用容器、异常处理与项目结构，覆盖从第一个脚本到可维护命令行工具的完整流程。
>
> 学习后能独立创建虚拟环境，编写符合规范、处理异常、可验证的 Python 脚本，并避免可变默认参数、浅拷贝与编码等常见问题。

## 一、概述

Python 是动态类型、解释执行的高级语言，语法简洁、生态丰富，广泛用于后端接口、自动化脚本、数据处理与 AI 应用。

![Python 技术全景](./assets/01-Python基本语法/01-技术全景.svg)

| 颜色 | 范围 | 内容 |
|---|---|---|
| 绿色 | 语言核心 | 变量类型、控制流、函数、容器、异常、模块 |
| 蓝色 | 运行与工程 | 虚拟环境、依赖管理、标准库、项目结构 |
| 橙色 | 应用方向 | Web/FastAPI、数据处理、自动化、AI 应用 |
| 灰色 | 范围外 | CPython 源码、GIL 底层、C 扩展开发 |

### 1.2 核心概念

| 概念 | 说明 |
|---|---|
| 动态类型 | 变量不声明类型，运行时绑定对象 |
| 不可变对象 | `int`、`str`、`tuple`、`frozenset` |
| 可变对象 | `list`、`dict`、`set` |
| 缩进 | 使用 4 个空格表示代码块 |
| 虚拟环境 | 隔离项目依赖的独立 Python 环境 |
| 模块与包 | `.py` 文件为模块，目录为包 |

核心判断：**Python 写法简洁，但更要显式处理类型、异常边界与可变状态，避免“灵活”变成难排查。**

## 二、环境配置

推荐 Python 3.12/3.13，项目一律使用虚拟环境：

```bash
# 查看版本
python3 --version

# 创建虚拟环境并激活
python3 -m venv .venv
source .venv/bin/activate          # Windows: .venv\Scripts\activate

# 升级 pip 并安装依赖
python -m pip install --upgrade pip
pip install requests

# 导出依赖清单
pip freeze > requirements.txt
```

> 注意：不要把全局环境的包当成项目依赖；每个项目独立 `.venv`，`.venv/` 不提交 Git。

## 三、快速开始

```python
# hello.py
def main() -> None:
    name = "Python 3.12"                      # 局部变量，类型注解便于阅读
    print(f"Hello, {name}")                    # f-string 格式化

if __name__ == "__main__":                     # 直接运行脚本时才执行
    main()
```

```bash
python hello.py
# Hello, Python 3.12
```

## 四、核心知识

### 4.1 变量、类型与容器

![Python 类型与容器](./assets/01-Python基本语法/02-类型与容器.svg)

```python
count = 42                                    # int
price = 19.90                                 # float，金额建议用 Decimal 或整数分
name = "张三"                                  # str，不可变
enabled = True                                # bool
items = ["SKU-1", "SKU-2"]                    # list，可变有序
point = (10, 20)                              # tuple，不可变
tags = {"paid", "urgent"}                     # set，去重无序
order = {"id": "ORD-1", "amount": 19900}      # dict，键值映射
print(type(order), order.get("amount", 0))    # <class 'dict'> 19900
```

| 容器 | 有序 | 可变 | 允许重复 | 适用 |
|---|---|---|---|---|
| `list` | 是 | 是 | 是 | 列表、序列 |
| `tuple` | 是 | 否 | 是 | 固定结构、函数返回多值 |
| `set` | 否 | 是 | 否 | 去重、集合运算 |
| `dict` | 3.7+ 保持插入顺序 | 是 | 键唯一 | 映射、计数 |

### 4.2 控制流与推导式

```python
score = 86
if score >= 90:
    level = "A"
elif score >= 80:
    level = "B"
else:
    level = "C"

for index, item in enumerate(["a", "b"]):      # 同时取下标与值
    print(index, item)

numbers = [1, 2, 3, 4]
evens = [n * n for n in numbers if n % 2 == 0]  # 列表推导式
mapping = {n: n * n for n in numbers}           # 字典推导式
print(evens, mapping)                           # [4, 16] {1: 1, 2: 4, 3: 9, 4: 16}
```

- 条件与循环不需要括号，但冒号与缩进必须正确；
- 推导式只写简单转换，复杂逻辑用普通循环保持可读；
- 不修改正在遍历的列表，需要过滤用新列表或 `remove_if` 类似逻辑。

### 4.3 函数与参数

```python
def calculate_total(amount_cents: int, discount_percent: int = 0, *, dry_run: bool = False) -> int:
    """计算折扣后金额；dry_run=True 时只计算不产生副作用。"""
    if amount_cents < 0:
        raise ValueError("amount_cents must be >= 0")
    discount = min(max(discount_percent, 0), 50)   # 限制折扣范围 0-50
    total = round(amount_cents * (100 - discount) / 100)
    if dry_run:
        print("dry run total:", total)
    return total

print(calculate_total(19900, 10))              # 关键字、默认参数
```

常见坑：

- 不要用可变对象（`list`、`dict`）作默认参数：

```python
def bad(item, bucket=[]):                      # 错误：默认列表在函数定义时创建一次
    bucket.append(item)
    return bucket

def good(item, bucket=None):                   # 正确：None 占位，函数内创建新列表
    if bucket is None:
        bucket = []
    bucket.append(item)
    return bucket
```

- 参数超过 3 个建议使用关键字参数或数据类；
- 函数只做一件事，输入输出明确，异常不要静默吞掉。

### 4.4 字符串、格式化与文件

```python
from pathlib import Path

line = "ORD-1001,19900,PAID\n"
parts = line.strip().split(",")                # 去除空白再分割
order_id, amount_str, status = parts
amount = int(amount_str)                       # 显式转换，失败会抛 ValueError

print(f"{order_id}: {amount / 100:.2f} 元 {status}")

path = Path("orders.txt")
path.write_text("ORD-1,19900,PAID\n", encoding="utf-8")   # 显式 UTF-8
for line in path.read_text(encoding="utf-8").splitlines():
    print(line)
```

### 4.5 异常处理

```python
def parse_amount(text: str) -> int:
    try:
        value = int(text)
    except ValueError as exc:
        raise ValueError(f"金额格式错误: {text!r}") from exc  # 保留原因链
    if value < 0:
        raise ValueError("金额不能为负数")
    return value
```

- 捕获具体异常，不用裸 `except:`；
- 自定义业务异常提供错误码与上下文；
- 资源使用 `with` 自动关闭；
- 不在循环里静默跳过错误，需记录错误明细。

### 4.6 模块与项目结构

```text
order_tool/
├── pyproject.toml            # 项目元数据与依赖声明
├── requirements.txt          # 锁定环境依赖（或使用 poetry/uv lock）
├── src/
│   └── order_tool/
│       ├── __init__.py
│       ├── parser.py         # 解析逻辑
│       └── cli.py            # 命令行入口
└── tests/
    └── test_parser.py
```

- 入口统一用 `if __name__ == "__main__":`；
- 业务逻辑与命令行输入输出分离，便于测试；
- 依赖写清版本范围并在 CI 安装锁定依赖。

## 五、生产实践

### 5.1 常见问题排查

| 现象 | 原因 | 首查 | 处理 |
|---|---|---|---|
| `ModuleNotFoundError` | 未激活虚拟环境、包未安装、路径不对 | `which python` / `pip list` | 激活 venv 并从项目根运行 |
| 默认参数被共享 | 使用可变默认参数 | 函数定义 | 改 `None` 后初始化 |
| 修改列表影响原数据 | 浅拷贝或共享引用 | `copy.deepcopy` | 明确复制策略 |
| `UnicodeDecodeError` | 编码不一致 | 文件编码 | 读写显式 `encoding="utf-8"` |
| 缩进错误 | 混用 Tab 与空格 | 行号与空白 | 统一 4 空格 |
| 数值精度 | 使用 float 算金额 | 金额字段 | 改 `Decimal` 或整数分 |
| 异常信息丢失 | `except Exception: pass` | except 块 | 记录日志并保留 `from exc` |

### 5.2 检查清单

- [ ] 每个项目使用独立虚拟环境；
- [ ] 依赖声明且可复现安装；
- [ ] 金额不用 float，文件读写显式编码；
- [ ] 不吞异常，错误包含上下文；
- [ ] 避免可变默认参数与共享可变状态；
- [ ] 主逻辑与 CLI 分离，核心函数可测试；
- [ ] 遵循 PEP 8 命名与格式规范。

## 六、最佳实践案例：订单文本统计工具

![订单文本统计流程](./assets/01-Python基本语法/03-案例统计流程.svg)

```python
from collections import Counter
from decimal import Decimal
from pathlib import Path

def summarize(path: Path) -> dict[str, object]:
    status_count: Counter[str] = Counter()
    total = Decimal("0")
    errors: list[str] = []

    for line_no, line in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1):
        if not line.strip():
            continue
        parts = line.split(",")
        if len(parts) != 3:
            errors.append(f"第 {line_no} 行字段数量错误")
            continue
        order_id, amount_text, status = (p.strip() for p in parts)
        try:
            amount = Decimal(amount_text)
            if amount < 0:
                raise ValueError("金额不能为负")
        except Exception as exc:
            errors.append(f"第 {line_no} 行金额错误: {exc}")
            continue
        status_count[status] += 1
        if status == "PAID":
            total += amount

    return {
        "counts": dict(status_count),
        "paid_total": str(total),
        "errors": errors,
    }

if __name__ == "__main__":
    result = summarize(Path("orders.txt"))
    print(result)
```

**结论**：Python 基础不仅是会写语法，更是掌握类型与可变性、异常边界、文件编码和项目结构。把逻辑写成可测试函数，再包一层 CLI，才能支撑后续 FastAPI、数据和自动化任务。
