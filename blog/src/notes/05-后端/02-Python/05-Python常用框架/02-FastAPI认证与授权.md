---
title: "FastAPI认证与授权"
category: "05-后端"
---

# FastAPI认证与授权

> 本篇介绍 FastAPI 的 OAuth2 密码/授权码模式、JWT 签发与校验、依赖注入权限控制与刷新令牌，覆盖从登录到接口鉴权的完整流程。
>
> 学习后能独立实现安全登录、密码哈希、JWT 校验和基于角色/权限的接口保护，并排查 401/403、令牌过期与权限绕过。

## 一、概述

认证确认用户身份，授权决定用户能访问哪些接口与数据。FastAPI 通过 `Depends` 组合认证依赖，实现可复用的当前用户与权限检查。

![FastAPI 认证授权全景](./assets/02-FastAPI认证与授权/01-技术全景.svg)

| 范围 | 内容 |
|---|---|
| 认证 | 登录、OAuth2PasswordBearer、JWT 签发 |
| 密码 | bcrypt/argon2 哈希，不存明文 |
| 授权 | 当前用户依赖、角色/权限、数据范围 |
| 生命周期 | access token 短期、refresh token、撤销 |
| 安全 | HTTPS、限流、审计、防爆破 |

核心判断：**认证依赖返回当前用户，但数据权限必须在查询条件中落实；只检查登录不等于安全。**

### 1.2 核心概念

| 概念 | 说明 |
|---|---|
| OAuth2PasswordBearer | 从 `Authorization: Bearer` 读取 Token |
| JWT | 签名令牌，含 `sub`、`exp`、`scope` |
| `get_current_user` | 认证依赖，解析并校验 Token |
| `require_permission` | 权限依赖工厂，校验角色/权限 |
| PasswordEncoder | bcrypt/argon2 哈希与校验 |

## 二、环境配置

```bash
pip install "fastapi[standard]" "python-jose[cryptography]" "passlib[bcrypt]" "pydantic-settings"
# 或使用 pyjwt + argon2 等现代组合，避免过时依赖
```

## 三、快速开始

```python
from datetime import datetime, timedelta, timezone
from jose import jwt
from passlib.context import CryptContext

SECRET_KEY = settings.jwt_secret                    # 环境变量注入，长度足够
ALGORITHM = "HS256"
ACCESS_TOKEN_MINUTES = 15

pwd_context = CryptContext(schemes=["bcrypt"], deprecated="auto")

def hash_password(password: str) -> str:
    return pwd_context.hash(password)

def verify_password(plain: str, hashed: str) -> bool:
    return pwd_context.verify(plain, hashed)

def create_access_token(subject: str, scopes: list[str]) -> str:
    expire = datetime.now(timezone.utc) + timedelta(minutes=ACCESS_TOKEN_MINUTES)
    payload = {"sub": subject, "scope": " ".join(scopes), "exp": expire}
    return jwt.encode(payload, SECRET_KEY, algorithm=ALGORITHM)
```

## 四、核心知识

### 4.1 登录与令牌签发

![登录与令牌校验流程](./assets/02-FastAPI认证与授权/02-登录与校验.svg)

```python
@router.post("/auth/login")
async def login(form: OAuth2PasswordRequestForm = Depends(), db: AsyncSession = Depends(get_db)):
    user = await user_repo.find_by_username(db, form.username)
    if user is None or not verify_password(form.password, user.password_hash):
        raise HTTPException(status_code=401, detail="用户名或密码错误")  # 不区分具体原因
    token = create_access_token(user.username, user.scopes)
    return {"access_token": token, "token_type": "bearer"}
```

- 密码使用 bcrypt/argon2 哈希，不输出到日志；
- 登录失败统一提示，防止枚举用户名；
- 登录接口做限流与失败计数，防暴力破解；
- 返回 `token_type: bearer`，客户端使用 `Authorization: Bearer <token>`。

### 4.2 认证依赖与当前用户

```python
from fastapi.security import OAuth2PasswordBearer
from jose import JWTError, jwt

oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/auth/login")

async def get_current_user(token: str = Depends(oauth2_scheme)) -> CurrentUser:
    try:
        payload = jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])
    except JWTError:
        raise HTTPException(status_code=401, detail="令牌无效或已过期", headers={"WWW-Authenticate": "Bearer"})
    username = payload.get("sub")
    if not username:
        raise HTTPException(status_code=401, detail="令牌缺少用户信息")
    return CurrentUser(username=username, scopes=payload.get("scope", "").split())
```

- 401 表示未认证或令牌无效，403 表示已认证但无权限；
- `algorithms` 必须固定为服务端支持的算法，禁止接受 `none`；
- 令牌过期时间短，刷新令牌单独管理；
- 依赖可复用：路由参数 `user: CurrentUser = Depends(get_current_user)`。

### 4.3 权限依赖与数据权限

```python
def require_scope(scope: str):
    def checker(user: CurrentUser = Depends(get_current_user)) -> CurrentUser:
        if scope not in user.scopes:
            raise HTTPException(status_code=403, detail="权限不足")
        return user
    return checker

@router.get("/orders/{order_id}")
async def get_order(order_id: str,
                    user: CurrentUser = Depends(require_scope("order:read")),
                    db: AsyncSession = Depends(get_db)):
    order = await order_repo.find_for_user(db, order_id, user.username)  # 数据权限在查询中
    if order is None:
        raise HTTPException(status_code=404, detail="订单不存在")
    return order
```

- 功能权限检查与数据权限查询条件同时存在；
- 普通用户只能查自己的订单，管理员可查全部；不能只在返回后过滤；
- 管理接口使用不同 scope/role；
- 越权尝试应记录审计日志。

### 4.4 刷新令牌与注销

- Access Token 短期有效（5–15 分钟），减少泄露风险；
- Refresh Token 存储在 HttpOnly Secure Cookie 或安全客户端存储，不放入 localStorage；
- 刷新时校验刷新令牌有效性、设备与撤销状态；
- 注销/改密时撤销刷新令牌并维护黑名单或版本号；
- 多实例部署时将撤销记录放 Redis/数据库，不依赖进程内存。

## 五、生产实践

### 5.1 常见问题排查

| 现象 | 原因 | 首查 | 处理 |
|---|---|---|---|
| 所有接口 401 | 未带 Bearer、密钥不一致、过期 | 请求头与日志 | 检查 Token 与配置 |
| 403 权限不足 | scope 未包含或映射错 | Token payload | 补权限与检查依赖 |
| 用户能查别人订单 | 数据权限缺失 | SQL 条件 | 查询加用户条件 |
| 登录被爆破 | 无失败限流 | 访问日志 | IP/账号限流与锁定 |
| 刷新令牌被偷 | 客户端不安全存储 | 客户端与日志 | HttpOnly Cookie/安全存储 + 轮换 |
| 循环依赖依赖注入 | 依赖之间互引 | 启动异常 | 拆依赖或使用函数内获取 |

### 5.2 检查清单

- [ ] 密码强哈希存储，HTTPS 传输；
- [ ] JWT 密钥环境变量注入，校验算法、exp、iss/aud（如使用）；
- [ ] 401/403 区分，错误信息不泄露内部细节；
- [ ] 功能权限 + 数据权限双层校验；
- [ ] 刷新与撤销机制完整；
- [ ] 登录限流与审计日志；
- [ ] 不在日志/URL 输出 Token 与密码。

## 六、最佳实践案例：订单接口权限控制

![订单接口权限控制案例](./assets/02-FastAPI认证与授权/03-案例权限控制.svg)

```text
POST /auth/login → access_token(scope: order:read)
GET /orders/{id} → get_current_user → require_scope("order:read") → 查询加 user 条件
管理员接口 /admin/orders → 需要 order:admin scope
```

**结论**：FastAPI 的依赖注入让认证授权可组合复用，但安全来自正确使用：哈希密码、校验 JWT、区分 401/403、同时在接口与查询层做权限控制。
