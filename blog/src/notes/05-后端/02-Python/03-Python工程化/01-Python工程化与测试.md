---
title: "Python工程化与测试"
category: "05-后端"
---

# Python工程化与测试

> 本篇介绍 Python 项目结构、虚拟环境、依赖锁定、代码规范与 pytest 单元测试，覆盖从脚本到可维护工程的流程。
>
> 学习后能独立组织 Python 项目、固定依赖版本、编写 pytest 测试与 mock，让代码在 CI 中可重复验证。

## 一、概述

Python 工程化解决“本机能跑、别人跑不了、改完不敢发”的问题：统一项目结构、依赖管理、测试与静态检查。

![Python 工程化全景](./assets/01-Python工程化与测试/01-技术全景.svg)

| 范围 | 内容 |
|---|---|
| 项目结构 | `src/` 布局、包与模块、入口、配置 |
| 依赖 | 虚拟环境、requirements/pyproject、CI 缓存 |
| 质量 | pytest、coverage、ruff/flake8、mypy |
| 交付 | 可重复安装与构建、环境变量配置 |

核心判断：**工程化的目标是让安装、测试、检查与运行都能在干净环境中一条命令复现。**

### 1.2 核心概念

| 概念 | 说明 |
|---|---|
| 虚拟环境 | `.venv` 隔离项目依赖 |
| `pyproject.toml` | 项目元数据、依赖与工具配置 |
| pytest | Python 主流测试框架，自动发现 `test_*.py` |
| fixture | 测试夹具，准备与清理共享测试资源 |
| mock/monkeypatch | 替换外部依赖，隔离单元测试 |
| 覆盖率 | 测试执行的代码比例，不等于质量全部 |

## 二、环境配置

```bash
python3 -m venv .venv && source .venv/bin/activate
pip install -U pip
pip install pytest pytest-cov requests
pip freeze > requirements.txt
```

```toml
# pyproject.toml
[tool.pytest.ini_options]
testpaths = ["tests"]
addopts = "-q --cov=src --cov-report=term-missing"

[tool.ruff]
line-length = 100

[tool.mypy]
strict = true
```

## 三、快速开始

```python
# src/order_tool/calculator.py
from decimal import Decimal

def calculate_total(amount: Decimal, discount_percent: int = 0) -> Decimal:
    if amount < 0:
        raise ValueError("amount must be >= 0")
    discount = min(max(discount_percent, 0), 50)
    return (amount * (Decimal(100 - discount)) / Decimal(100)).quantize(Decimal("0.01"))
```

```python
# tests/test_calculator.py
from decimal import Decimal
import pytest
from order_tool.calculator import calculate_total

def test_normal_discount():
    assert calculate_total(Decimal("199.00"), 10) == Decimal("179.10")

def test_negative_amount_raises():
    with pytest.raises(ValueError, match="amount must be >= 0"):
        calculate_total(Decimal("-1"))
```

```bash
pytest
# 2 passed
```

## 四、核心知识

### 4.1 项目结构与打包

```text
order-tool/
├── pyproject.toml
├── requirements.txt          # 运行依赖（或 uv/poetry 锁文件）
├── requirements-dev.txt      # 测试与检查依赖
├── src/
│   └── order_tool/
│       ├── __init__.py
│       ├── calculator.py
│       └── cli.py
└── tests/
    ├── conftest.py
    ├── test_calculator.py
    └── test_cli.py
```

- 用 `src/` 布局避免误导入当前目录源码；
- 应用入口与核心逻辑分离，核心函数无 IO 便于测试；
- 依赖固定版本并在 CI 重新安装，禁止依赖本地已有全局包；
- 配置从环境变量读取，不把密钥提交仓库。

### 4.2 pytest 与 fixture

![pytest 与测试分层](./assets/01-Python工程化与测试/02-pytest分层.svg)

```python
import pytest

@pytest.fixture
def sample_order():
    return {"id": "ORD-1", "amount": 19900, "status": "PAID"}

def test_paid_amount(sample_order):
    assert sample_order["status"] == "PAID"

@pytest.mark.parametrize("amount, expected", [
    (0, 0),
    (100, 90),
    (-1, "error"),
])
def test_cases(amount, expected):
    if expected == "error":
        with pytest.raises(ValueError):
            calculate_total(amount)
    else:
        assert calculate_total(amount, 10) == expected
```

- `fixture` 管理数据库临时实例、临时目录等共享资源，yield 后清理；
- `parametrize` 用表格数据覆盖多组边界；
- `tmp_path` 内置临时目录 fixture，不污染真实文件；
- 使用 `conftest.py` 存放跨测试文件共享夹具。

### 4.3 Mock 与隔离外部依赖

```python
from unittest.mock import patch

def test_order_service_uses_api(monkeypatch):
    def fake_fetch(url):
        return {"orderId": "ORD-1", "status": "PAID"}

    monkeypatch.setattr("order_tool.client.fetch_order", fake_fetch)
    result = order_tool.client.get_order("ORD-1")
    assert result["status"] == "PAID"
```

- 单元测试隔离数据库、HTTP、文件、时间等不稳定因素；
- mock 目标路径为“被测试代码查找依赖的位置”，不是定义位置；
- 集成测试用真实依赖或 Testcontainers 验证契约；
- 不为了覆盖率给无意义 getter 写测试，重点覆盖规则、边界与失败路径。

### 4.4 静态检查与 CI

```bash
ruff check src tests        # 代码规范与潜在错误
mypy src                     # 类型检查
pytest --cov=src --cov-fail-under=80
```

CI 流程：创建虚拟环境 → 安装锁定依赖 → 运行 lint → 类型检查 → 单元测试 → 生成报告/制品。失败即阻断合并。

## 五、生产实践

### 5.1 常见问题排查

| 现象 | 原因 | 首查 | 处理 |
|---|---|---|---|
| 本机能跑 CI 失败 | 依赖未固定/缺系统库 | CI 安装日志 | 锁依赖，记录系统依赖 |
| 导入模块失败 | 工作目录不是项目根或未安装包 | `sys.path` | `pip install -e .` 或设置 PYTHONPATH |
| 测试依赖真实网络 | 未隔离外部调用 | 测试日志 | monkeypatch/fake 适配器 |
| 测试互相污染 | 全局状态、共享临时目录 | 测试顺序 | fixture 自动清理、`tmp_path` |
| 覆盖率很高但问题多 | 只覆盖正常路径 | 用例清单 | 补异常与边界用例 |
| 类型检查失败 | 第三方库无 stubs | mypy 输出 | 装 types 包或受控忽略 |

### 5.2 检查清单

- [ ] 项目有标准结构、包名与入口；
- [ ] 依赖固定并在干净环境可安装；
- [ ] 核心逻辑与 IO 分离，可单元测试；
- [ ] 测试覆盖规则、异常和边界；
- [ ] 外部依赖在单元测试中隔离；
- [ ] CI 跑 lint、类型检查与测试；
- [ ] 配置与密钥不写入仓库。

## 六、最佳实践案例：订单金额计算模块与测试

![订单工程化测试流程](./assets/01-Python工程化与测试/03-案例测试流程.svg)

```python
# tests/test_calculator.py
def test_discount_cap_at_50_percent():
    assert calculate_total(Decimal("100.00"), 80) == Decimal("50.00")

def test_discount_negative_treated_as_zero():
    assert calculate_total(Decimal("100.00"), -5) == Decimal("100.00")
```

**结论**：Python 工程化不是额外负担，而是保证代码可安装、可测试、可复现的底线。把项目结构、依赖、测试与静态检查固化进 CI，后续重构才有安全感。
