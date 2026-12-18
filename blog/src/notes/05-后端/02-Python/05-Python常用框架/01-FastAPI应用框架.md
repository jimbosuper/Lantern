---
title: "FastAPI应用框架"
category: "05-后端"
---

# FastAPI应用框架

> 本篇介绍 FastAPI 的路由、Pydantic 模型、依赖注入、异步接口、OpenAPI 文档与生产运行配置，覆盖从创建接口到部署的完整流程。
>
> 学习后能独立搭建分层 FastAPI 服务，处理校验、依赖复用、异步数据库与统一异常，并排查 422、阻塞事件循环和部署问题。

## 一、概述

FastAPI 基于 Starlette 与 Pydantic，使用 Python 类型注解自动完成参数解析、校验、依赖注入与 OpenAPI 文档生成，适合异步 API 与 AI 服务。

![FastAPI 技术全景](./assets/01-FastAPI应用框架/01-技术全景.svg)

| 范围 | 内容 |
|---|---|
| 路由与参数 | APIRouter、Path/Query/Body/Header 解析 |
| 校验与文档 | Pydantic v2 模型、自动 422 错误、OpenAPI |
| 依赖注入 | `Depends` 管理数据库会话、当前用户、配置 |
| 异步 | async 路由、AsyncSession、并发下游 |
| 生产 | uvicorn/gunicorn、健康检查、日志、超时 |

核心判断：**FastAPI 自动校验输入，但业务规则仍需 Service 层校验；异步路由中禁止同步阻塞调用。**

### 1.2 核心概念

| 概念 | 说明 |
|---|---|
| APIRouter | 按模块组织路由 |
| Pydantic BaseModel | 请求/响应模型与校验 |
| `Depends` | 依赖注入，自动管理资源生命周期 |
| lifespan | 应用启动/关闭钩子，初始化连接池等 |
| ASGI | 异步服务器接口，uvicorn 运行应用 |
| OpenAPI | `/docs`、`/openapi.json` 自动接口文档 |

## 二、环境配置

```bash
pip install "fastapi>=0.115" "uvicorn[standard]" "pydantic>=2" "sqlalchemy>=2"
```

```bash
uvicorn app.main:app --reload --port 8000   # 开发
uvicorn app.main:app --host 0.0.0.0 --port 8000 --workers 2  # 演示；生产可用多 worker/容器
```

## 三、快速开始

```python
# app/main.py
from fastapi import FastAPI
from pydantic import BaseModel, Field

app = FastAPI(title="order-api")

class CreateOrderRequest(BaseModel):
    customer_id: str = Field(min_length=1)
    amount_cents: int = Field(gt=0)

class OrderResponse(BaseModel):
    order_id: str
    amount_cents: int
    status: str = "PENDING"

@app.post("/orders", response_model=OrderResponse, status_code=201)
async def create_order(req: CreateOrderRequest) -> OrderResponse:
    return OrderResponse(order_id="ORD-1001", amount_cents=req.amount_cents)
```

```bash
curl -X POST http://127.0.0.1:8000/orders \
  -H "Content-Type: application/json" \
  -d '{"customer_id":"C-1","amount_cents":19900}'
# {"order_id":"ORD-1001","amount_cents":19900,"status":"PENDING"}
```

## 四、核心知识

### 4.1 请求处理与依赖注入

![FastAPI 请求处理链路](./assets/01-FastAPI应用框架/02-请求处理链路.svg)

```python
from typing import Annotated
from fastapi import Depends, HTTPException, Path, Query
from sqlalchemy.ext.asyncio import AsyncSession

async def get_db() -> AsyncIterator[AsyncSession]:
    async with AsyncSessionLocal() as session:
        yield session                            # 请求结束自动关闭

@app.get("/orders/{order_id}", response_model=OrderResponse)
async def get_order(
    order_id: Annotated[str, Path(min_length=1)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> OrderResponse:
    order = await order_service.get(db, order_id)
    if order is None:
        raise HTTPException(status_code=404, detail="订单不存在")
    return OrderResponse.model_validate(order)
```

- `Depends` 管理数据库会话、用户、分页参数等复用逻辑；
- 异步依赖中使用 `yield` 并在 finally/with 释放资源；
- 路由只做参数转换与调用 Service，不写 SQL；
- Pydantic 模型 `response_model` 过滤多余字段，避免泄露敏感数据。

### 4.2 校验与统一错误

```python
from fastapi import Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

@app.exception_handler(RequestValidationError)
async def validation_handler(request: Request, exc: RequestValidationError):
    return JSONResponse(status_code=422, content={
        "code": "VALIDATION_ERROR",
        "message": "请求参数错误",
        "errors": exc.errors(),
        "requestId": request.headers.get("X-Request-Id"),
    })
```

- 422 是 FastAPI 默认校验错误码，对外可保留或映射为项目统一错误格式；
- 业务异常转 HTTPException 或统一 handler；
- 未知异常记录日志并返回通用 500，不返回堆栈；
- 响应模型避免直接返回 ORM 对象导致懒加载与敏感字段泄漏。

### 4.3 生命周期与异步资源

```python
from contextlib import asynccontextmanager

@asynccontextmanager
async def lifespan(app: FastAPI):
    engine = create_async_engine(settings.database_url)   # 启动时创建连接池
    app.state.engine = engine
    yield
    await engine.dispose()                              # 关闭时释放连接

app = FastAPI(lifespan=lifespan)
```

- 连接池、HTTP 客户端等全局对象在 lifespan 创建与释放；
- 路由中通过 `request.app.state` 或依赖获取；
- 同步阻塞操作使用 `await asyncio.to_thread(...)` 或独立线程池；
- 给下游调用设置超时与重试，避免请求永久挂起。

### 4.4 路由分层与工程结构

```text
app/
├── main.py              # 创建 FastAPI、注册路由与异常
├── api/
│   ├── deps.py          # get_db / get_current_user 等依赖
│   └── routers/
│       ├── orders.py
│       └── health.py
├── schemas/             # Pydantic 请求响应模型
├── services/            # 业务规则
├── repositories/        # 数据访问
└── core/                # 配置、日志、安全
```

## 五、生产实践

### 5.1 配置与日志

```python
from pydantic_settings import BaseSettings, SettingsConfigDict

class Settings(BaseSettings):
    database_url: str
    jwt_secret: str
    model_config = SettingsConfigDict(env_file=".env")

settings = Settings()
```

- 生产配置从环境变量/密钥管理注入，`.env` 只用于本地；
- 访问日志记录 requestId、路径、状态码与耗时，不记录 Token 与请求密码；
- 开启 CORS 白名单与请求体大小限制；
- `/health` 检查应用存活，`/ready` 区分依赖就绪。

### 5.2 常见问题排查

| 现象 | 原因 | 首查 | 处理 |
|---|---|---|---|
| 422 校验错误 | 字段类型/必填不符合模型 | 响应 errors | 修正客户端或模型定义 |
| 接口整体变慢 | 异步路由中调用同步阻塞函数 | 性能分析/事件循环 | 改异步库或 `to_thread` |
| 数据库连接泄漏 | 依赖未 yield/关闭 | 连接池指标 | with Session 生命周期管理 |
| 500 无日志 | 异常未记录 requestId | 日志配置 | 中间件注入 requestId + 异常日志 |
| 文档看不到接口 | 路由未 include_router 或隐藏 | `/openapi.json` | 检查路由注册 |
| 多 worker 状态不一致 | 进程内内存缓存 | 部署配置 | 状态放 Redis/数据库，不存进程内存 |

### 5.3 检查清单

- [ ] 路由、Schema、Service、Repository 分层清晰；
- [ ] 输入使用 Pydantic 校验，输出使用 response_model；
- [ ] 数据库会话依赖自动释放，事务在 Service 边界；
- [ ] 异步路径无同步阻塞调用；
- [ ] 配置走环境变量，健康检查与日志 requestId 完备；
- [ ] 统一异常格式且不泄露内部堆栈；
- [ ] OpenAPI 文档与实际接口一致。

## 六、最佳实践案例：订单查询接口

![订单查询接口案例](./assets/01-FastAPI应用框架/03-案例订单接口.svg)

```python
@router.get("/orders/{order_id}", response_model=OrderResponse)
async def get_order(order_id: str, db: AsyncSession = Depends(get_db)):
    order = await order_repository.find_by_id(db, order_id)
    if order is None:
        raise HTTPException(status_code=404, detail="订单不存在")
    return OrderResponse.model_validate(order)
```

**结论**：FastAPI 用类型注解显著降低接口样板与文档成本，但生产可靠性仍来自分层、依赖生命周期、异步纪律和统一错误处理。遵循这些边界，才能快速构建稳定服务。
