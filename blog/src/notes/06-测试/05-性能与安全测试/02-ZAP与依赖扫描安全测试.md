---
title: "ZAP与依赖扫描安全测试"
category: "06-测试"
---

# ZAP与依赖扫描安全测试

> 这篇从安全测试的定位与边界讲起，先用 ZAP 跑通被动扫描最小闭环，再展开认证扫描、上下文与作用域、主动扫描限制和规则配置，然后补齐扫描器测不到的业务安全测试（水平/垂直越权、ID 枚举、价格篡改、重复提交与幂等）、依赖与镜像扫描（SCA/CVE）、密钥与配置扫描，最后落到 CI 安全门禁、漏洞分级、豁免记录、故障排查和订单系统安全扫描案例。
>
> 学完能独立搭建“密钥扫描 + SCA + 镜像扫描 + ZAP 基线 + 业务安全接口测试”的 CI 门禁，判定漏洞优先级与修复窗口，写清豁免记录，并用 curl 与 JUnit 验证越权、价格篡改和幂等缺陷。

## 一、安全测试的定位与边界

![ZAP与依赖扫描安全测试技术全景](./assets/02-ZAP与依赖扫描安全测试/01-技术全景.svg)

**核心判断**：自动化安全扫描只能证明“已知规则覆盖的问题没有出现”，不能证明“系统安全”。它的价值在于把可自动化的检查变成每次提交都可重复的门禁，把人力留给业务授权、状态机和并发一致性这些扫描器测不到的地方。

### 1.1 威胁模型先于工具

动手扫之前先写清四件事，否则扫描范围、漏洞分级和修复优先级都只能拍脑袋：

| 要素 | 订单系统示例 | 用途 |
|---|---|---|
| 资产 | 订单、支付记录、收货地址、优惠券、后台管理接口、镜像仓库 | 决定保护对象与日志脱敏范围 |
| 入口与攻击者 | 公网 API、管理后台、支付回调、文件上传；游客、普通用户 A、低权限员工、自动化脚本 | 决定 ZAP 作用域与每个用例的执行身份 |
| 信任边界 | 网关→应用、应用→MySQL/Redis、应用→第三方支付、用户 A→用户 B 的数据 | 决定越权与数据泄露测试点 |

配套用 STRIDE 过一遍：假冒（令牌伪造、会话固定）、篡改（价格/数量/状态字段）、抵赖（缺少审计日志）、信息泄露（错误码、越权读取、ID 枚举）、拒绝服务（限流、重复提交占库存）、提权（普通用户调管理接口、批量赋值改角色）。

### 1.2 分工：安全编码、安全测试与渗透测试

| 活动 | 谁做 | 时机 | 覆盖什么 | 不能替代什么 |
|---|---|---|---|---|
| 安全编码 | 开发 | 写代码时 | 参数化查询、输入校验、输出编码、最小权限、鉴权注解 | 已存在的配置、依赖和历史泄露 |
| SAST | CI | 每次提交 | 代码级危险模式（拼接 SQL、硬编码密钥等） | 运行时配置与跨服务业务逻辑，误报较高 |
| SCA / 镜像扫描 | CI / 定时任务 | 每次构建与每日 | 已知 CVE、许可证、镜像与配置问题 | 不可达漏洞判断、误报核实 |
| DAST（ZAP） | CI / 夜间 | 部署测试环境后 | 黑盒 HTTP 漏洞、缺失安全响应头、部分注入 | 越权、价格篡改、幂等、状态机跳过 |
| 业务安全接口测试 | CI / staging | 每次发布前 | 已编写的越权、价格、数量、幂等、状态机用例 | 未编写用例和创造性链路组合 |
| 人工渗透测试 | 安全团队或外部 | 上线前、重大变更 | 链路组合、业务逻辑绕过、权限设计缺陷 | 无法每次提交持续执行 |
| 密钥扫描 | pre-commit / CI | 提交时、全历史定时 | 已知模式的凭证泄露 | 业务逻辑漏洞、非模式化的敏感数据 |

![分工：安全编码、安全测试与渗透测试](./assets/02-ZAP与依赖扫描安全测试/02-分工-安全编码-安全测试与渗透测试.svg)

> 边界：只扫描有书面授权的测试/staging 环境；主动扫描与业务安全测试会创建或修改数据，使用专用测试租户与可恢复快照；不扫描第三方支付、合作方系统，不对生产执行主动扫描，不把真实密钥或生产数据放进扫描报告和日志。发现真实漏洞按内部流程修复与复验，不对外传播利用细节。

> 版本基线（2026-11）：ZAP 2.16+（官方镜像 `ghcr.io/zaproxy/zaproxy:stable`）、Trivy 0.6x、Grype 0.9x 及以上（配合 Syft 生成 SBOM）、Gitleaks 8.x、OWASP Dependency-Check 12.x（需要 NVD API Key）、JDK 21 / Spring Boot 3.5、GitHub Actions。扫描规则与漏洞库每天都在更新，结论以扫描当日数据库为准，镜像与工具版本固定到团队审计过的 tag。

## 二、ZAP 安装与最小验证

### 2.1 安装与版本确认

ZAP（Zed Attack Proxy，OWASP 出品）是开源 Web/API 黑盒安全扫描器，默认端口 8080 的代理加扫描引擎；CI 里优先用官方 Docker 镜像，桌面版用于探索与导出配置。

| 方式 | 命令或渠道 | 适用场景 | 注意 |
|---|---|---|---|
| Docker（推荐） | `ghcr.io/zaproxy/zaproxy:stable` | CI、定时扫描、可重复环境 | 固定 digest 或版本 tag，不挂载无关目录 |
| 桌面版 | 官方安装包（macOS/Windows/Linux） | 手工探索、配置认证与策略、查看告警证据 | 不直接用于日常 CI |
| 包管理器 | `snap` / `flatpak` 等社区渠道 | 个人学习 | 版本可能滞后，不用于团队门禁 |

```bash
# 文件：security/zap/install-zap.sh（仓库根目录执行）
docker pull ghcr.io/zaproxy/zaproxy:stable
docker run --rm ghcr.io/zaproxy/zaproxy:stable zap.sh -version
```

预期输出（版本号随镜像更新）：`2.16.1`。

### 2.2 被动扫描最小闭环

`zap-baseline.py` 是官方打包脚本：只做爬虫（Spider）与被动扫描，不发攻击 payload，适合每次部署到测试环境后跑。以下假设被测应用已运行在 `http://127.0.0.1:8080`。

```bash
# 文件：security/zap/run-baseline.sh（仓库根目录执行）
mkdir -p security/zap/reports
docker run --rm --add-host=host.docker.internal:host-gateway \
  -v "$PWD/security/zap:/zap/wrk:rw" \
  ghcr.io/zaproxy/zaproxy:stable \
  zap-baseline.py -t http://host.docker.internal:8080 \
  -r reports/baseline.html -J reports/baseline.json -w reports/baseline.md
echo "exit=$?"
```

预期输出（摘录，数量随应用变化）：`PASS: 57  WARN-NEW: 2  FAIL-NEW: 0  FAIL-INPROG: 0`，报告写入 `reports/baseline.html`、`.json`、`.md`，`exit=0`。

| 脚本 | 行为 | 何时用 | 常用参数 |
|---|---|---|---|
| `zap-baseline.py` | Spider + 被动扫描，不发攻击载荷 | PR 发布前门禁、每次部署测试环境 | `-t` 目标、`-r` HTML、`-J` JSON、`-w` Markdown、`-c` 规则配置 |
| `zap-full-scan.py` | Spider + 主动扫描（发攻击 payload） | 夜间或发布前，仅限一次性测试环境 | 同上，需先确认作用域与数据可恢复 |
| `zap-api-scan.py` | 按 OpenAPI / GraphQL / SOAP 定义逐接口扫描 | 已有 API 契约的接口测试 | `-f openapi`、`-t` 契约文件、`-r/-J/-w` |

退出码约定：`0` 没有规则被触发为失败级别，`1` 有规则触发失败级别（脚本打印 `FAIL-NEW` 数量与规则），`2` 扫描本身出错（目标不可达、配置错误、超时）。CI 里退出码非 0 即阻断，不允许 `|| true` 吞掉。

> 边界：未认证的 baseline 只覆盖登录页与公开接口，对需要 Token 的 `/api/orders` 基本扫不到东西。拿到 `FAIL-NEW: 0` 不代表业务接口安全，只代表“匿名可见的页面没有触发被动规则”，下一步必须做认证扫描。

### 2.3 报告怎么读

`baseline.json` 里每条告警包含 `alert`（规则名）、`riskcode`（0 信息、1 低、2 中、3 高）、`riskdesc`（如 `Medium (Medium)`）、`confidence`、`instances[].uri`、`instances[].evidence` 与 `solution`。先看 High/Medium 的 `uri` 与 `evidence`，确认是真实响应而不是扫描器误读；Markdown 适合粘进 PR 评论，JSON 用于聚合趋势与门禁判断，HTML 用于人工评审。

## 三、ZAP 认证扫描、上下文与作用域、主动扫描限制

### 3.1 认证扫描：先让扫描器“登录进去”

认证扫描要回答三个问题：怎么登录（认证方法）、登录后怎么带身份（会话管理）、怎么确认登录成功（验证）。ZAP 支持表单认证、JSON 认证、HTTP/NTLM、脚本认证和手工已有会话；CI 推荐用 Automation Framework 的 YAML 把上下文、认证、爬虫和报告一次描述清楚。下面的模板用 JSON 登录，密码由 CI 通过 `envsubst` 注入，生成物放在 `.gitignore` 里。

```yaml
# 文件：security/zap/zap-auth.yaml.tpl（ZAP Automation Framework；JSON 登录，ZAP 2.12+）
env:
  contexts:
    - name: order-app
      urls: ["https://staging.example.test"]
      includePaths: ["https://staging\\.example\\.test/.*"]
      excludePaths:
        - "https://staging\\.example\\.test/api/.*/logout"
        - "https://staging\\.example\\.test/api/.*/(cancel|delete)"
        - "https://staging\\.example\\.test/payment/callback.*"
      authentication:
        method: json
        parameters:
          loginRequestUrl: "https://staging.example.test/api/auth/login"
          loginRequestBody: '{"username":"{%username%}","password":"{%password%}"}'
        verification:
          method: response
          loggedInRegex: "\\Q\"code\":\"OK\"\\E"
          loggedOutRegex: "\\Q\"code\":\"UNAUTHORIZED\\E"
      sessionManagement: { method: cookie }
      users:
        - name: scan-user
          credentials: { username: "zap_scan_user", password: "${ZAP_SCAN_PASSWORD}" }
jobs:
  - type: spider
    parameters: { context: order-app, maxDuration: 5, maxDepth: 5 }
  - type: passiveScan-wait
    parameters: { maxDuration: 5 }
  - type: report
    parameters: { template: traditional-html, reportDir: /zap/wrk/reports, reportFile: auth-baseline.html }
```

```bash
# 文件：security/zap/run-auth.sh（仓库根目录执行；不要在命令行回显密码）
export ZAP_SCAN_PASSWORD='***'   # 来自 CI Secret / 本地密钥管理器
envsubst '$ZAP_SCAN_PASSWORD' < security/zap/zap-auth.yaml.tpl > security/zap/.zap-auth.generated.yaml
docker run --rm --add-host=host.docker.internal:host-gateway -v "$PWD/security/zap:/zap/wrk:rw" \
  ghcr.io/zaproxy/zaproxy:stable zap.sh -cmd -autorun /zap/wrk/.zap-auth.generated.yaml
rm -f security/zap/.zap-auth.generated.yaml
```

预期输出（摘录）：各 `Job ... finished` 均无报错，最后一行 `Automation plan succeeded!`，退出码 0；`reports/auth-baseline.html` 与 `.json` 生成。

要点：`verification` 必须能区分登录成功和未登录响应，否则登录失败时 ZAP 会把登录页当业务页扫一遍还报告“通过”；表单登录改用 `method: form` 并补 `loginPageUrl`；扫描账号用专用账号，不与其他测试或人工共用。扫描后要核对爬虫发现的 URL 数量与接口清单是否匹配，数量明显偏少通常是认证没生效或作用域写窄了。

### 3.2 上下文与作用域：别让扫描器跑出边界

上下文（Context）把一组 URL、认证、会话、用户与排除路径绑在一起；作用域（Scope）控制哪些 URL 参与爬虫、被动扫描和主动扫描。只包含测试环境主机，必须排除：

| 排除对象 | 示例路径 | 原因 |
|---|---|---|
| 登出与会话失效 | `/logout`、`/api/auth/logout` | 爬虫点到后整个扫描会话失效，后续请求全部 401 |
| 写操作与破坏性接口 | `POST /api/orders`、`/cancel`、`/delete`、`/api/admin/users/*/role` | 主动扫描或重复爬取会造垃圾数据、改状态或改权限 |
| 外部回调与第三方支付 | `/payment/callback`、第三方跳转地址 | 会触发真实外部请求或破坏订单状态 |
| 静态资源与 CDN | 外链 CDN、字体、统计脚本 | 不必要流量，且可能超出授权范围 |

```bash
# 文件：security/zap/check-scope.sh（确认报告只出现授权主机）
jq -r '.site[] | .alerts[]?.instances[]?.uri' security/zap/reports/baseline.json \
  | sed -E 's#(https?://[^/]+).*#\1#' | sort -u
```

预期输出（只允许被授权的测试主机）：`http://host.docker.internal:8080`。

出现其他主机名说明爬虫跟出了作用域，先在上下文 `excludePaths` 加规则，或者把 `includePaths` 收紧到具体路径前缀后重扫，不要把报告里的外部域名当成“顺便测了”。

### 3.3 主动扫描限制与常见漏洞类型

主动扫描会向参数注入 payload（SQL 注入、XSS、路径穿越、命令注入等），可能写数据、触发短信/邮件/支付回调、锁定账号甚至拖垮测试环境。硬性约束：只在一次性、有快照的测试环境；填好上下文的包含/排除路径；限速与限时；不在业务高峰、不对生产；扫描前通知可能收到测试通知的相关人；扫描后恢复环境快照。

ZAP Desktop 的 Scan Policy Manager 用阈值（OFF / Low / Medium / High）与强度（Low / Medium / High / Insane）控制规则；CI 里的夜间任务在认证上下文后追加主动扫描 job（策略 `Order-Active` 在 Desktop 定义后随配置导出，或由团队维护的配置文件加载）：

```yaml
# 文件：security/zap/zap-active.yaml.tpl（夜间一次性环境使用的 jobs 节选，其余 env 同上）
jobs:
  - type: spiderAjax
    parameters: { context: order-app, maxDuration: 5 }
  - type: passiveScan-wait
    parameters: { maxDuration: 5 }
  - type: activeScan
    parameters: { context: order-app, policy: Order-Active, maxRuleDurationInMins: 2, maxScanDurationInMins: 20 }
  - type: report
    parameters: { template: traditional-html, reportDir: /zap/wrk/reports, reportFile: active.html }
```

| 漏洞类型 | ZAP 自动化覆盖 | 典型检查与限制 | 补充手段 |
|---|---|---|---|
| SQL 注入 | 主动扫描可覆盖基础 payload | SQL Injection 等规则；二次注入、复杂 ORM 拼接覆盖有限 | 代码审计 + 业务接口测试 |
| XSS（反射/存储） | 主动扫描擅长反射型，存储型需触发流程 | Cross Site Scripting 规则；需爬虫能到达输入页面 | 人工验证 + 前端输出编码评审 |
| 安全配置错误 | 被动扫描覆盖较好 | 缺少 CSP、`X-Content-Type-Options`、`Strict-Transport-Security`、Cookie 缺 Secure/HttpOnly、目录浏览 | 基线修复并纳入 ZAP 门禁 |
| 敏感信息泄露 | 被动扫描覆盖部分 | 错误页堆栈、调试信息、响应头泄露版本 | 日志与响应体规范检查 |
| 访问控制 / 越权 / 价格 / 幂等 | 基本测不到 | 扫描器不知道对象属于谁，也不理解业务规则与状态机 | 第四章业务安全接口测试 |
| 组件漏洞 | 仅前端 JS 库有被动规则 | Vulnerable JS Library 覆盖有限 | Trivy / Grype 等 SCA 为主 |
| SSRF / 文件上传 / 反序列化 | 部分主动规则 + 大量人工 | 依赖回调与文件系统状态 | 人工渗透 + 专项评审 |

规则配置原则：只把“确认过是误报或已登记豁免”的规则调低或在上下文中排除，并把理由、负责人、到期日写进豁免台账；不要为了绿灯把整个策略调成 Low 或关掉整类规则。基线脚本可用 `-c` 传入规则文件，但改动必须经过代码评审。

## 四、业务安全测试：扫描器测不到的部分

**核心判断**：越权、价格篡改、重复提交不是 payload 特征问题，而是“身份 × 对象 × 状态”的授权与一致性问题，必须用带身份的接口测试在 CI 里持续验证。

![四、业务安全测试：扫描器测不到的部分](./assets/02-ZAP与依赖扫描安全测试/03-四-业务安全测试-扫描器测不到的部分.svg)

### 4.1 水平越权（IDOR / BOLA）

场景：用户 A 创建订单得到 `orderNo`，用户 B 用自己的 Token 访问、取消或支付 A 的订单；同类问题还存在于收货地址、发票、优惠券、售后单。期望统一返回 404（推荐，不泄露对象是否存在）或 403，绝不能返回 200 与数据。

```bash
# 文件：security/biz/check-idor.sh（仅测试环境，账号为专用测试账号）
API=http://127.0.0.1:8080
login() { curl -s -X POST "$API/api/auth/login" -H 'Content-Type: application/json' \
  -d "{\"username\":\"$1\",\"password\":\"$2\"}" | jq -r '.data.accessToken'; }
TOKEN_A=$(login user_a "$PASSWORD_A"); TOKEN_B=$(login user_b "$PASSWORD_B")
ORDER_A=$(curl -s -X POST "$API/api/orders" -H "Authorization: Bearer $TOKEN_A" \
  -H "Idempotency-Key: idor-$(date +%s)" -H 'Content-Type: application/json' \
  -d '{"skuId":1001,"quantity":1,"addressId":2001}' | jq -r '.data.orderNo')
curl -s -w '\nB GET A order: HTTP %{http_code}\n' \
  -H "Authorization: Bearer $TOKEN_B" "$API/api/orders/$ORDER_A"
curl -s -o /dev/null -w 'B cancel A order: HTTP %{http_code}\n' -X POST \
  -H "Authorization: Bearer $TOKEN_B" "$API/api/orders/$ORDER_A/cancel"
```

预期输出（修复后）：

```text
{"code":"ORDER_NOT_FOUND","message":"订单不存在"}
B GET A order: HTTP 404
B cancel A order: HTTP 404
```

如果返回 200 或取消成功，就是高危水平越权缺陷：记录请求、响应、账号与订单号，修复方向是数据访问层强制带 `user_id` 条件（例如 `findByOrderNoAndUserId`），并在 Controller/Service 层统一返回 404。

### 4.2 垂直越权与批量赋值

- 普通用户 Token 调 `/api/admin/orders/export`、`/api/admin/coupons`、`/api/admin/users/{id}/role`，用 `curl -H "Authorization: Bearer $TOKEN_A" ...` 验证全部返回 403；
- 批量赋值：`PATCH /api/users/me` 请求体夹带 `role=ADMIN`、`balance=999999`，期望返回 `{"role":"USER","balance":"0.00"}` 且数据库保持原值；请求 DTO 只暴露允许修改的字段；
- JWT 篡改与信任客户端头：改 payload 中 `role`、把 `alg` 改为 `none`、伪造 `X-User-Id`/`X-Role`/`X-Forwarded-User` 均返回 401 或不生效；路径变形 `//api/admin/...`、`/api/admin/../admin/...`、`X-HTTP-Method-Override` 也不能绕过网关与 Spring Security 的路径匹配。

### 4.3 ID 枚举与信息泄露

可预测的订单号/用户 ID 加上不一致的响应，会让攻击者遍历出全量订单。测试方法：用用户 B 的 Token 遍历一组不存在的与可能存在的 ID，比较状态码、响应体长度和耗时；未登录访问应统一 401 且不暴露资源是否存在；订单号使用 UUID/ULID 等不可枚举格式（只是增加遍历成本，不能替代对象级鉴权）。

```bash
# 文件：security/biz/check-enum.sh
for id in 1001 1002 1003 1004 1005; do
  printf '%s -> ' "$id"
  curl -s -o /dev/null -w '%{http_code} %{size_download} %{time_total}s\n' \
    -H "Authorization: Bearer $TOKEN_B" "$API/api/orders/$id"
done
```

预期输出（状态码与响应体长度一致，不因对象存在与否而变化）：

```text
1001 -> 404 43 0.004s
1002 -> 404 43 0.004s
1003 -> 404 43 0.005s   # 1004、1005 输出格式与长度相同
```

若“存在的对象返回 403、不存在返回 404”或响应长度差很多，同样算存在性泄露。登录、短信验证码、找回密码接口还要验证限流（429）与响应时间一致性，避免账号枚举和暴力尝试。

### 4.4 价格与数量篡改

原则：所有金额（单价、总价、优惠、运费、应付）只能由服务端按商品目录、优惠规则和用户资格计算；客户端传来的价格字段一律忽略或直接拒绝；数量必须为正整数且有业务上限；优惠券校验归属、状态、有效期、互斥规则与使用次数；支付回调再次核对金额。

```bash
# 文件：security/biz/check-price.sh
curl -s -X POST "$API/api/orders" -H "Authorization: Bearer $TOKEN_A" \
  -H 'Content-Type: application/json' -H "Idempotency-Key: price-$(date +%s)" \
  -d '{"skuId":1001,"quantity":1,"addressId":2001,"unitPrice":0.01,"totalAmount":0.01}' \
  | jq '{code, payAmount: .data.payAmount}'
curl -s -o /dev/null -w 'qty=-1 -> HTTP %{http_code}\n' -X POST "$API/api/orders" \
  -H "Authorization: Bearer $TOKEN_A" -H 'Content-Type: application/json' \
  -H "Idempotency-Key: qty-$(date +%s)" -d '{"skuId":1001,"quantity":-1,"addressId":2001}'
```

预期输出（金额以商品目录价 199.00 为准，非法数量被拒绝）：

```text
{"code":"OK","payAmount":"199.00"}
qty=-1 -> HTTP 400
```

同时补测：`quantity=0`、小数、超大整数、库存不足、他人优惠券、已使用优惠券、重复叠加优惠券、币种不一致、支付金额与订单金额不一致，全部按业务规则返回 400/409 而不是 500 或静默接受。

### 4.5 重复提交与幂等

重复提交来自用户双击、客户端超时重试、网关重试和消息重投。要求：创建订单接口必须带 `Idempotency-Key`；服务端以 `(user_id, idempotency_key)` 唯一约束落库，同一键同一请求体返回同一订单（200/201），同一键不同请求体返回 409；幂等记录有 TTL（如 24 小时）；库存只扣一次。只在应用层“先查再插”或只用会过期的分布式锁，都挡不住并发重复。

```bash
# 文件：security/biz/check-idempotency.sh
KEY="idem-$(date +%s)"
for i in 1 2 3 4 5; do
  curl -s -X POST "$API/api/orders" -H "Authorization: Bearer $TOKEN_A" \
    -H 'Content-Type: application/json' -H "Idempotency-Key: $KEY" \
    -d '{"skuId":1001,"quantity":1,"addressId":2001}' \
    -o "/tmp/idem-$i.json" -w "req$i HTTP %{http_code}\n" &
done; wait
jq -r '.data.orderNo // .code' /tmp/idem-*.json | sort | uniq -c
```

预期输出（5 个并发请求只产生 1 个订单号；也可能是 1 个 201 加 4 个 409，但订单号必须唯一）：

```text
req1 HTTP 201
req2 HTTP 200   # req3–req5 同为 HTTP 200
      5 O202612170002
```

另外验证：同一 Key 改 `quantity=2` 再提交应返回 409；不带 Key 的创建请求返回 400；支付回调重复投递 3 次只产生一条支付流水。验收不能只看 HTTP 响应，还要查数据库订单数与库存流水。

### 4.6 JUnit 接口测试示例（RestAssured）

把上面的关键用例写成接口测试并接入 CI，针对 staging 的专用账号执行。下面测试类覆盖水平越权、价格篡改和垂直越权；幂等并发可用 `CountDownLatch` 或上面脚本另测。

```java
// 文件：src/test/java/com/example/order/security/OrderSecurityIT.java
package com.example.order.security;

import io.restassured.http.ContentType;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import java.util.Map;
import java.util.UUID;
import static io.restassured.RestAssured.given;
import static org.hamcrest.Matchers.equalTo;

class OrderSecurityIT {
    private String api, tokenA, tokenB;

    @BeforeEach
    void setUp() {
        api = System.getenv().getOrDefault("API_BASE_URL", "http://127.0.0.1:8080");
        tokenA = login("user_a", System.getenv("SEC_USER_A_PASSWORD"));
        tokenB = login("user_b", System.getenv("SEC_USER_B_PASSWORD"));
    }

    private String login(String user, String password) {
        return given().contentType(ContentType.JSON).body(Map.of("username", user, "password", password))
            .when().post(api + "/api/auth/login").then().statusCode(200).extract().path("data.accessToken");
    }

    private String createOrder(String token, String body) {
        return given().contentType(ContentType.JSON).header("Authorization", "Bearer " + token)
                .header("Idempotency-Key", UUID.randomUUID().toString()).body(body)
            .when().post(api + "/api/orders").then().statusCode(201).extract().path("data.orderNo");
    }

    @Test
    void userBCannotReadOrCancelUserAOrder() {
        String orderNo = createOrder(tokenA, "{\"skuId\":1001,\"quantity\":1,\"addressId\":2001}");
        given().header("Authorization", "Bearer " + tokenB).when().get(api + "/api/orders/" + orderNo).then().statusCode(404);
        given().header("Authorization", "Bearer " + tokenB).when().post(api + "/api/orders/" + orderNo + "/cancel").then().statusCode(404);
    }

    @Test
    void clientPriceIsIgnored() {
        String orderNo = createOrder(tokenA, "{\"skuId\":1001,\"quantity\":1,\"addressId\":2001,\"unitPrice\":0.01,\"totalAmount\":0.01}");
        given().header("Authorization", "Bearer " + tokenA).when().get(api + "/api/orders/" + orderNo)
            .then().statusCode(200).body("data.payAmount", equalTo("199.00"));
    }

    @Test
    void normalUserCannotCallAdminApi() {
        given().header("Authorization", "Bearer " + tokenA).when().get(api + "/api/admin/orders/export").then().statusCode(403);
    }
}
```

```bash
# 文件：security/biz/run-biz-security-tests.sh（staging 已部署且测试账号就绪）
export API_BASE_URL="${API_BASE_URL:-https://staging.example.test}"
export SEC_USER_A_PASSWORD='***' SEC_USER_B_PASSWORD='***'   # 来自 CI Secret
mvn -B -Dtest=OrderSecurityIT -DfailIfNoTests=false test
```

预期输出：`Tests run: 3, Failures: 0, Errors: 0, Skipped: 0` 与 `BUILD SUCCESS`。业务安全用例会真实创建与取消订单，只能跑在 staging 的专用账号与可重置数据上；日志不打印完整 Token。除上述用例，还应覆盖：优惠券越权/复用/叠加（400/403/409）、JWT 篡改与 `alg=none`（401）、同 Key 不同请求体（409）、支付回调重复投递（只产生一条流水）、未支付订单直接退款或已取消订单支付等状态机跳过（409）。

## 五、依赖与镜像扫描（SCA / CVE）

**核心判断**：依赖漏洞的难点不是“扫出来”，而是“哪些真可达、哪些必须马上修、哪些可以带期限豁免”。工具给的是候选列表，优先级要结合运行时可达性、暴露面、KEV、修复版本是否已有和现有缓解措施。

### 5.1 概念对齐

| 术语 | 含义 | 在门禁里的用法 |
|---|---|---|
| SCA | 软件成分分析，识别依赖清单、版本与已知漏洞 | 依赖与镜像扫描的统称 |
| CVE / GHSA | 漏洞编号，前者是 CVE 体系，后者是 GitHub Advisory 编号 | 报告与豁免台账里用编号追溯 |
| CVSS | 漏洞严重度评分 0–10 | 分级参考，不单独决定优先级 |
| CISA KEV | 已被在野利用的漏洞清单 | 命中即升级处理，即使 CVSS 不高 |
| SBOM | 软件物料清单（CycloneDX 或 SPDX）；EPSS 是未来 30 天被利用概率的估计 | SBOM 随版本归档；EPSS 辅助判断优先级 |
| 可达性 / VEX | 漏洞代码是否在运行时被调用；VEX 用文档声明“不受影响/已修复”等状态 | 降低误报与合理豁免，不能只凭口头判断 |

### 5.2 选型：Trivy、Grype 与 OWASP Dependency-Check

| 工具 | 强项 | 局限 | 推荐定位 |
|---|---|---|---|
| Trivy | 一个工具覆盖文件系统依赖、镜像、配置、密钥、SBOM；速度快，CI 接入简单；Apache-2.0 | Java 可达性分析有限；数据库更新受网络影响 | 默认主门禁：PR 跑 `fs`，构建后跑 `image` |
| Grype | 镜像与 SBOM 扫描快，与 Syft 的 SBOM 工作流配合好；可按 `--fail-on` 分级失败 | 自身不生成完整 SBOM，需要 Syft 或 Trivy 产出 | 供应链/镜像二次校验、SBOM 归档后扫描 |
| OWASP Dependency-Check | Java 生态成熟，Maven/Gradle 插件直接接入；报告适合合规留档 | 依赖 NVD，首次下载慢且需要 API Key；CPE 匹配偶有误报 | 已有 Java 合规流程或必须出 Dependency-Check 报告时 |
| Dependabot / Renovate | 自动提依赖升级 PR | 不是扫描门禁，覆盖范围取决于配置 | 负责“持续升级”，与扫描门禁互补 |

选型原则：一个团队只设一个阻断门禁（推荐 Trivy），避免三套工具互相矛盾；Grype 用于 SBOM 复核，Dependency-Check 只在合规要求或存量 Java 项目需要时接入。工具版本、镜像与漏洞库必须固定并可重复，不能今天升级规则导致同一构建结果漂移。

### 5.3 最小验证：Trivy 扫依赖与镜像

```bash
# 文件：security/sca/run-trivy.sh（仓库根目录执行；有 HIGH/CRITICAL 且存在修复版本时退出码非 0）
trivy fs --scanners vuln --severity HIGH,CRITICAL --ignore-unfixed \
  --format table --exit-code 1 .
trivy image --severity HIGH,CRITICAL --ignore-unfixed --exit-code 1 \
  registry.example.com/order/order-api:1.4.2
# 生成 CycloneDX SBOM 随版本归档
trivy image --format cyclonedx -o security/reports/order-api-sbom.json \
  registry.example.com/order/order-api:1.4.2
```

预期输出（示例数据，漏洞编号与等级以扫描当日数据库为准）：

```text
Java (jar)
Total: 1 (HIGH: 1, CRITICAL: 0)
Library: org.apache.tomcat.embed:tomcat-embed-core
Vulnerability: CVE-2025-24813  Severity: HIGH  Installed: 10.1.34  Fixed: 10.1.35
```

`--ignore-unfixed` 的含义是只对“已有修复版本但没升级”的漏洞阻断，避免被上游尚未修复的漏洞长期卡死；代价是不可修复漏洞不会出现在本次输出里，必须单独跑一次不带 `--ignore-unfixed` 的报表并纳入风险台账，不能当作不存在。

Grype 与 Dependency-Check 的最小命令：

```bash
# 文件：security/sca/run-grype-and-odc.sh
grype registry.example.com/order/order-api:1.4.2 --fail-on high --only-fixed -o table
grype sbom:security/reports/order-api-sbom.json --fail-on high -o table
export NVD_API_KEY='***'   # 来自密钥管理器；不写进仓库
mvn -B org.owasp:dependency-check-maven:12.1.0:check -DskipTests
```

Dependency-Check 也可以固化在 `pom.xml`，让 `mvn verify` 直接执行：

```xml
<!-- 文件：pom.xml（片段） -->
<plugin>
  <groupId>org.owasp</groupId>
  <artifactId>dependency-check-maven</artifactId>
  <version>12.1.0</version>
  <configuration>
    <failBuildOnCVSS>7</failBuildOnCVSS>
    <nvdApiKey>${env.NVD_API_KEY}</nvdApiKey>
  </configuration>
</plugin>
```

预期输出（存在 CVSS ≥ 7 的依赖时）：`One or more dependencies were identified with vulnerabilities that have a CVSS score greater than or equal to '7.0'`，报告位于 `target/dependency-check/dependency-check-report.html`，`BUILD FAILURE`。

### 5.4 镜像扫描与镜像层噪声

- 扫描最终运行镜像，而不是只扫源码目录：Spring Boot fat jar 里的依赖、基础镜像的系统包、应用层拷贝进去的脚本都在攻击面里；
- 多阶段构建只把运行必需产物拷进最终阶段（`COPY --from=build /src/target/app.jar app.jar`），不要把整个构建目录、Maven 仓库、测试依赖带进去；
- 运行镜像选 `eclipse-temurin:21-jre-jammy`、distroless 或等价精简基础镜像，非 root 用户运行，不安装 `curl`、`git`、编译器等非必需工具；
- 镜像用 digest 或不可变 tag 固定，基础镜像每周重建一次以吸收系统包安全更新；SBOM 与镜像一起归档；
- 镜像里的系统包（Debian/Ubuntu）与语言包（jar、npm、pip）来源不同，扫描器会分别列出；基础镜像越大，噪声越多，先用 `--severity HIGH,CRITICAL --ignore-unfixed` 聚焦可行动项，再用 `docker history` 或 `trivy image --list-all-pkgs` 查哪个层带进来的包。

查看来源层用 `docker history --no-trunc <image> | head -15`，查包清单用 `trivy image --severity HIGH,CRITICAL --list-all-pkgs <image> | grep -E 'git|curl|python|gcc|maven'`。如果 `gcc`、`maven`、`git`、`npm` 出现在最终镜像里，先改 Dockerfile 的多阶段与基础镜像，再谈漏洞豁免；构建阶段工具的漏洞不该出现在运行镜像里。

### 5.5 修复优先级与分级

| 级别 | 判定要点 | 示例 | 修复窗口 | 门禁动作 |
|---|---|---|---|---|
| P0 紧急 | CVSS ≥ 9 且运行时可达/公网暴露，或命中 CISA KEV，或真实密钥泄露 | 远程代码执行、已泄露的数据库密码 | 24 小时内修复或隔离；密钥类先轮换 | 立即阻断合并与发布 |
| P1 高 | High 且在生产运行时路径可达，或有公开利用条件 | 可被未认证请求触发的反序列化、SQL 注入 | 7 个自然日内（紧急 72 小时） | 阻断发布，修复后复扫 |
| P2 中 | Medium；或 High 但仅构建/测试 scope、不可达且已有缓解 | 仅测试依赖的漏洞、需要管理员交互的漏洞 | 30 天内或下个迭代 | 开票跟踪，不阻断 |
| P3 低 | Low；无修复版本且不可达；信息级告警 | 低危信息泄露、旧组件版本号暴露 | 90 天内或随例行升级 | 记录并定期复核 |

优先级判断顺序：先看是否生产运行时依赖与可达（用 `mvn dependency:tree -Dscope=runtime`、镜像 SBOM、实际 jar 清单核实）；再看是否公网暴露或未认证可达；再看 KEV/EPSS 与公开利用；再看是否已有修复版本与现有缓解（WAF 虚拟补丁、功能开关、网络隔离都只能算缓解，不能算修复）。同一漏洞同时出现在测试依赖与运行镜像时，按运行镜像的结论处理，避免用一条豁免掩盖两处。

## 六、密钥与配置扫描

**核心判断**：密钥一旦进入 Git 历史就视为已泄露，删除文件不等于移除历史。正确顺序是先轮换或吊销，再评估是否被利用，最后才清理历史并补门禁。

### 6.1 Gitleaks 最小验证

Gitleaks 8.x 用正则与熵检测识别密钥、Token、私钥、连接串。全历史扫描与工作区扫描分开跑；CI 日志必须加 `--redact`，避免扫描器把真实密钥打印到日志里造成二次泄露。

```bash
# 文件：security/secrets/run-gitleaks.sh（仓库根目录执行）
mkdir -p security/reports
gitleaks git . --no-banner --redact --report-format json --report-path security/reports/gitleaks.json
gitleaks dir . --no-banner --redact --report-format json --report-path security/reports/gitleaks-dir.json
echo "exit=$?"
```

旧版 8.19 之前的命令是 `gitleaks detect --source . --redact -f json -r security/reports/gitleaks.json`；新版本优先用 `gitleaks git` 与 `gitleaks dir`。发现泄露时退出码为 1，预期输出包含 `RuleID: generic-api-key`、`File: src/main/resources/application-test.yml`、`Line: 12`、`Commit: a1b2c3d`、`leaks found: 1`（`--redact` 下密钥值显示为 `***`）。

### 6.2 规则、误报与钩子

默认规则覆盖云厂商 AK/SK、GitHub Token、私钥、常见数据库连接串等，但企业内部的服务 Token 格式需要自定义规则；测试夹具里的假密钥要精确加入白名单，不能整类关闭规则。

```toml
# 文件：.gitleaks.toml
[extend]
useDefault = true

[[rules]]
id = "internal-service-token"
regex = '''svc_tok_[A-Za-z0-9]{32}'''
tags = ["key", "internal"]

[allowlist]
description = "测试夹具与文档示例中的假凭证"
paths = ['''src/test/resources/fixtures/.*''', '''docs/security/examples/.*''']
regexes = ['''EXAMPLE_[A-Z_]+''']
```

```yaml
# 文件：.pre-commit-config.yaml（本地提交前拦截，rev 固定到团队审计过的 release tag）
repos:
  - repo: https://github.com/gitleaks/gitleaks
    rev: v8.24.0
    hooks:
      - id: gitleaks
```

CI 上 PR 只扫新增提交以控制耗时，命令见 `security/secrets/ci-scan.sh`：`gitleaks git . --no-banner --redact --exit-code 1 --log-opts="origin/main..HEAD" --report-format json --report-path security/reports/gitleaks.json`；定时任务去掉 `--log-opts` 扫全历史。`# gitleaks:allow` 只能写在单行测试数据旁，不能作为长期豁免。

配置与密钥卫生：`.env`、`*.pem`、`*.p12`、本地 `application-local.yml` 加入 `.gitignore`；仓库只保留 `.env.example` 占位符；Spring 配置使用 `${DB_PASSWORD}` 等环境变量占位，由 K8s Secret、Vault 或 CI Secret 注入；日志不打印配置对象与请求头里的 `Authorization`；用 Trivy 顺便检查 Dockerfile、Compose、K8s 清单的配置风险：

```bash
# 文件：security/secrets/scan-config.sh
trivy config --severity HIGH,CRITICAL --exit-code 1 .
```

预期输出（示例：Dockerfile 以 root 运行、K8s 容器允许提权）：

```text
Dockerfile (dockerfile): AVD-DS-0002 (HIGH) Specify at least 1 USER command in Dockerfile
deployment.yaml (kubernetes): KSV001 (HIGH) allowPrivilegeEscalation should be false
```

### 6.3 密钥泄露处置

1. **轮换优先**：立即在数据库、云平台、第三方服务侧改密或吊销该凭证，确认旧凭证失效；清理 Git 历史前就要完成。
2. **评估利用**：查数据库登录日志、云审计日志、API 网关访问日志，确认是否被非预期来源使用；有异常按安全事件升级。
3. **清理历史**：与团队约定窗口后用 `git filter-repo` 或 BFG 移除文件并重写历史，通知所有协作者重新克隆；强制推送属于破坏性操作，必须由人批准后执行，并确认远端分支保护与 PR 引用已处理。
4. **补门禁**：加入 pre-commit、CI 增量与全历史扫描、自定义规则或精确 allowlist，复盘泄露原因。
5. **记录**：在安全事件或豁免台账记录凭证类型、暴露时长、轮换时间、清理提交与复核人，不记录凭证值。

## 七、CI 安全门禁、漏洞分级与豁免

### 7.1 门禁设计

每道门禁只负责一件事，阻断条件要能用一句话说清，并且本地可复现：

| 阶段 | 工具 | 阻断条件 | 产物 |
|---|---|---|---|
| PR 提交 | Gitleaks | 任意新增泄露（测试夹具精确白名单除外） | `gitleaks.json` |
| PR 依赖与配置 | Trivy fs + config | 存在修复版本的 HIGH/CRITICAL 依赖；HIGH/CRITICAL 配置错误 | 依赖报告、SBOM |
| 构建镜像 | Trivy image | 存在修复版本的 HIGH/CRITICAL；镜像非 root、来自非受信仓库另行检查 | 镜像 SBOM（CycloneDX） |
| 部署测试环境 | ZAP baseline（认证） | `FAIL-NEW > 0` 或退出码非 0 | HTML/JSON/MD 报告、URL 清单 |
| 测试环境 | 业务安全接口测试 | 任何用例失败 | JUnit 报告 |
| 夜间（一次性环境） | ZAP 主动扫描（认证） | 新增 HIGH 告警阻断发布；其余开票 | 主动扫描报告 |
| 每周 / 每月 | Gitleaks 全历史、Trivy 全量报表、豁免到期检查 | 泄露、超期豁免、未登记豁免 | 安全周报 |
| 每次发布 | `check-exemptions.sh` | 存在过期或缺失审批的豁免 | 台账校验结果 |

### 7.2 GitHub Actions 工作流

```yaml
# 文件：.github/workflows/security.yml
name: security-gate
on:
  pull_request:
  push: { branches: [main] }
  schedule: [{ cron: "0 18 * * 1" }]   # 每周一 02:00 CST 全历史扫描
permissions: { contents: read, security-events: write }
env:
  TRIVY_IMAGE: aquasec/trivy:0.62.1          # 固定到审计过的版本
  GITLEAKS_IMAGE: ghcr.io/gitleaks/gitleaks:v8.24.0
jobs:
  secrets-and-sca:
    runs-on: ubuntu-24.04
    steps:
      - uses: actions/checkout@v4
        with: { fetch-depth: 0 }
      - run: docker run --rm -v "$PWD:/repo" -w /repo "$GITLEAKS_IMAGE" git . --no-banner --redact --exit-code 1
      - run: |
          docker run --rm -v "$PWD:/repo" -w /repo "$TRIVY_IMAGE" \
            fs --scanners vuln,misconfig --severity HIGH,CRITICAL --ignore-unfixed --exit-code 1 /repo
  build-and-verify:
    needs: [secrets-and-sca]
    runs-on: ubuntu-24.04
    env: { API_BASE_URL: "http://127.0.0.1:8080" }
    steps:
      - uses: actions/checkout@v4
      - run: docker build -t order-api:${{ github.sha }} .
      - run: |
          docker run --rm -v /var/run/docker.sock:/var/run/docker.sock "$TRIVY_IMAGE" \
            image --severity HIGH,CRITICAL --ignore-unfixed --exit-code 1 order-api:${{ github.sha }}
      - run: docker compose -f deploy/compose.test.yml up -d --wait
      - run: |
          mkdir -p security/zap/reports
          docker run --rm --add-host=host.docker.internal:host-gateway \
            -v "$PWD/security/zap:/zap/wrk:rw" ghcr.io/zaproxy/zaproxy:stable \
            zap-baseline.py -t http://host.docker.internal:8080 -c baseline-rules.tsv \
            -r reports/baseline.html -J reports/baseline.json -w reports/baseline.md
      - run: ./security/biz/run-biz-security-tests.sh
        env:
          SEC_USER_A_PASSWORD: ${{ secrets.SEC_USER_A_PASSWORD }}
          SEC_USER_B_PASSWORD: ${{ secrets.SEC_USER_B_PASSWORD }}
      - run: ./security/check-exemptions.sh
```

> 边界：每个 job 运行在独立 runner 上，需要数据库或应用的 job 必须自己 `docker compose up -d --wait`，不能假设上一个 job 留下的容器或文件还在；SBOM 与报表在单独步骤或发版流水线生成（`trivy image --format cyclonedx -o security/reports/sbom.json <image>`），不与阻断命令混用；`baseline-rules.tsv` 的任何规则调整必须在 PR 中评审并关联豁免编号。

### 7.3 豁免记录与到期校验

豁免不是“把告警关掉”，而是有负责人、有理由、有补偿措施、有到期日的风险接受记录。每个豁免分配唯一编号 `EX-YYYY-NNN`，扫描配置里的忽略项与台账互相引用；到期后自动恢复告警，续期需要重新审批。

```yaml
# 文件：.security/exemptions.yml（人工与门禁共读的豁免台账，每季度复核）
exemptions:
  - id: EX-2026-014
    target: "10038 Content Security Policy Header Not Set (/legacy/report)"
    reason: "旧报表页依赖内联脚本，改造排期 2027-Q1；仅内部账号可见"
    compensating: "该路径经 SSO 与内网白名单限制，响应头增加 X-Frame-Options: DENY"
    owner: "order-team"
    ticket: "SEC-2317"
    expires_at: "2027-02-15"
    approved_by: "security-lead"
```

Trivy 等工具侧只忽略台账里已有编号的条目，并尽量使用工具原生的带过期时间忽略格式（Trivy 的 ignore 文件支持为条目设置 `expired_at`）；不要把通配符写进忽略文件。CI 在每次发布前校验到期的豁免：

```bash
# 文件：security/check-exemptions.sh（存在过期豁免时打印并失败）
today=$(date -u +%F)
yq -r '.exemptions[] | select(.expires_at < "'"$today"'") | [.id, .expires_at, .owner] | @tsv' \
  .security/exemptions.yml | tee /tmp/expired-exemptions.tsv
test ! -s /tmp/expired-exemptions.tsv || { echo "存在过期安全豁免，请修复或重新审批"; exit 1; }
```

没有任何过期豁免时命令无输出且退出码为 0；一旦过期，`/tmp/expired-exemptions.tsv` 列出编号、到期日与负责人，发布被阻断。审批规则：HIGH/CRITICAL 的豁免最长 30 天且需要安全负责人批准；MEDIUM 最长 90 天；LOW 随例行升级处理；真实密钥和已公开利用的严重漏洞不接受豁免，只能修复或隔离。

## 八、常见故障排查

| 现象 | 常见原因 | 第一条检查 |
|---|---|---|
| ZAP baseline 报 FAIL，手工复现不了 | 被动规则误报、扫描器看到错误页或缓存页 | 看 JSON 中告警的 `uri`、`evidence`、`confidence`，用 curl 按同路径复放 |
| ZAP 扫描报告出现其他域名 | 作用域/上下文未限制，爬虫跟随外链或重定向 | `jq -r '.site[]\|.alerts[]?.instances[]?.uri' reports/baseline.json` 列主机名 |
| 只扫到登录页或公开页面 | 未配置认证、登录失败、Token 未带上 | 核对爬虫发现 URL 数与 `/api/...` 接口清单是否匹配 |
| 登录态扫描到一半失效 | 爬虫点到登出链接、账号互踢、Token TTL 太短 | 上下文排除 `logout`，用专用扫描账号并查看 verification 结果 |
| 认证一直失败 | 登录接口是 JSON 但配置了 form、验证正则写错、有验证码/MFA | 用 curl 手工走一遍登录并核对 `loggedInRegex` 是否匹配成功响应 |
| 主动扫描改乱测试数据或触发短信 | 爬虫/主动扫描进入了写接口或删除接口 | 上下文排除写路径，检查测试环境快照与恢复脚本 |
| 依赖扫描报出不该有的版本 | CPE 匹配错误、传递依赖版本与运行时不同、测试 scope 被扫到 | `mvn dependency:tree -Dincludes=组:构件` 与解压 jar 的 `META-INF/MANIFEST.MF` 对照 |
| 同一个 jar 报两个版本 | fat jar 内嵌依赖与依赖树不一致、shade 未重定位 | `unzip -l app.jar \| grep -i 'BOOT-INF/lib/'` 看实际打包版本 |
| 镜像扫描告警很多但难以行动 | 基础镜像太大，带入了构建工具、缓存或测试依赖 | `trivy image --severity HIGH,CRITICAL --ignore-unfixed` 与 `docker history` 查来源层 |
| Gitleaks 误报测试假密钥 | fixture、示例文档中的占位 Token | 用 `# gitleaks:allow` 或 `.gitleaks.toml` 按路径加精确 allowlist |
| Gitleaks 扫出真实密钥 | 已提交到历史，删除文件但历史仍在 | 先轮换凭证，再评估日志与清理历史，最后补 pre-commit 与 CI 扫描 |
| Trivy 下载漏洞库超时 | 网络不通、镜像限流、CI 无法访问外网 | 使用内部镜像库或预热 `--cache-dir`，检查代理与 DNS |
| Dependency-Check 很慢或失败 | 没有配置 `NVD_API_KEY` 被限流，缓存未持久化 | 检查 `NVD_API_KEY` 环境变量与 data 目录缓存 |
| CI 里 ZAP 连不上应用 | 应用未就绪、容器网络不同、Linux 无 `host.docker.internal` | 先 `docker compose up -d --wait` 并 curl 健康检查，再加 `--add-host` |
| 豁免用了一年没人复核 | 台账缺 `expires_at`、`owner`，CI 没校验到期 | 运行 `security/check-exemptions.sh` 并检查流水线是否包含该步骤 |

先查告警证据、再查登录账号是两条最快的定位路径：

```bash
# 文件：security/zap/triage.sh
jq -r '.site[] | .alerts[] | select(.riskcode=="3" or .riskcode=="2") |
  [.alert, .riskdesc, .instances[0].uri] | @tsv' security/zap/reports/baseline.json | head -20
curl -s -o /tmp/scan-login.json -w 'login HTTP %{http_code}\n' -X POST \
  https://staging.example.test/api/auth/login -H 'Content-Type: application/json' \
  -d '{"username":"zap_scan_user","password":"'"$ZAP_SCAN_PASSWORD"'"}'
jq '{code, hasToken: (.data.accessToken != null), role: .data.role}' /tmp/scan-login.json
```

预期输出：前两行是 `Content Security Policy (CSP) Header Not Set	Medium (Medium)	https://staging.example.test/login` 与 `X-Content-Type-Options Header Missing	Low (Medium)	...`，后两行是 `login HTTP 200` 与 `{"code":"OK","hasToken":true,"role":"USER"}`。排障时不要把真实 Token、Cookie 或密钥贴进工单、聊天或提交到仓库，报告文件按内部敏感资料管理。

## 九、最佳实践案例

![ZAP与依赖扫描安全测试案例执行流程](./assets/02-ZAP与依赖扫描安全测试/04-案例执行流程.svg)

### 9.1 案例背景

一个 6 人维护的订单系统：`order-api`（Spring Boot 3.5 + JDK 21）、MySQL 8.4、Redis 7.4、Nginx，代码在 GitHub，CI 用 GitHub Actions，测试环境域名 `staging.example.test`。上线前要求：**没有未处置的 High/Critical 漏洞；下单、订单详情、取消、管理导出接口通过越权、价格、数量与幂等测试；任何密钥不得进入仓库；一次 PR 安全门禁在 8 分钟内完成。**

现状：依赖扫描靠人工每月看一次；上个月有人把测试库密码写进 `application-test.yml` 后只删除了文件，历史提交里仍能检出；ZAP 从未接入，账号体系上线后也没人系统测过水平越权。本次目标是把五道门禁落到仓库里，并完成一次完整的修复闭环。

### 9.2 案例实操

仓库新增的安全资产：`security/biz/`（越权、价格、幂等脚本与 `run-biz-security-tests.sh`）、`security/sca/`（`run-trivy.sh`、`run-grype-and-odc.sh`）、`security/secrets/`（`run-gitleaks.sh`、`ci-scan.sh`）、`security/zap/`（`baseline-rules.tsv`、`zap-auth.yaml.tpl`、`zap-active.yaml.tpl`、`reports/`）、`security/check-exemptions.sh`、`.security/exemptions.yml`、`.github/workflows/security.yml`、`.gitleaks.toml`、`.pre-commit-config.yaml`。

#### 第一步：密钥扫描与历史泄露处置

执行 `gitleaks git . --no-banner --redact --report-format json --report-path security/reports/gitleaks.json`。结果：历史提交 `a1b2c3d` 的 `src/main/resources/application-test.yml` 第 12 行检出一个真实测试库密码（输出已脱敏，`leaks found: 1`，退出码 1）。处置顺序：当天轮换测试库密码并确认旧密码失效；查数据库登录日志未发现异常来源；经团队批准与通知后重写历史移除该文件，所有成员重新克隆；新增 `.gitleaks.toml` 与 pre-commit；CI 加 `--redact` 增量扫描和每周全历史扫描。二次扫描 `leaks found: 0`，退出码 0。

#### 第二步：依赖与镜像扫描

```bash
# 文件：security/sca/run-trivy.sh（实际执行摘录）
trivy fs --scanners vuln --severity HIGH,CRITICAL --ignore-unfixed --exit-code 1 .
docker build -t registry.example.com/order/order-api:1.4.2 .
trivy image --severity HIGH,CRITICAL --ignore-unfixed --exit-code 1 registry.example.com/order/order-api:1.4.2
```

首次结果与处理：

| 发现 | 位置 | 级别 | 处置 |
|---|---|---|---|
| `tomcat-embed-core 10.1.34` 命中高危 CVE（修复版本 10.1.35） | `trivy fs` 与 `trivy image` 均检出 | HIGH | 升级到包含 10.1.35+ 的 Tomcat 补丁版本并覆盖 `tomcat.version`，复扫清零 |
| 单阶段镜像 612 MB，带 `maven`、`git`、`gcc` 与构建缓存 | `trivy image` | CRITICAL/HIGH 多条 | 改为多阶段构建，运行阶段换 `eclipse-temurin:21-jre-jammy`、非 root 用户，`.dockerignore` 排除 `target/`、`.git/`、本地配置 |
| 一个 Medium 且暂无修复版本的基础镜像系统包 | `trivy image` 全量报表 | MEDIUM | 登记缺陷单（SEC-2321），30 天内跟进基础镜像更新，不阻断发布 |

改造后镜像 248 MB，`trivy image --severity HIGH,CRITICAL --ignore-unfixed` 输出 `Total: 0`；CycloneDX SBOM 随 1.4.2 归档。这里也踩过一次“噪声”坑：`trivy fs` 扫到了测试 scope 的依赖而生产镜像并不包含，团队把 `fs` 与 `image` 两个口径分开，`fs` 负责早发现，`image` 负责发布阻断，豁免不跨口径复用。

#### 第三步：ZAP 基线（匿名 → 认证）

先跑匿名基线：`PASS: 48 WARN-NEW: 1 FAIL-NEW: 0`，报告里只有一个缺失响应头的告警。检查报告发现爬虫只访问了 12 个 URL，`/api/orders`、`/api/admin/**` 一个都没覆盖——**绿色的匿名基线掩盖了 38 个业务接口**。随后按 3.1 的模板配置认证上下文与 `zap_scan_user`，重跑 `zap-auth.yaml.tpl` 自动化计划，爬虫发现 41 个 URL，基线输出 `PASS: 52  WARN-NEW: 3  FAIL-NEW: 0  INFO: 4`，三条 WARN 分别是 `Content Security Policy (CSP) Header Not Set [10038]`、`X-Content-Type-Options Header Missing [10021]`、`Cookie Without HttpOnly Flag [10010]`。

修复：统一安全响应头过滤器补 `X-Content-Type-Options: nosniff`、`Referrer-Policy`、CSP（先以报告模式上线再收紧）；会话 Cookie 设置 `HttpOnly; Secure; SameSite=Lax`。复扫后只剩旧报表页 `/legacy/report` 的 CSP 告警，由内联脚本历史包袱导致，登记豁免 `EX-2026-014`（见 7.3），承诺 2027-Q1 改造。认证基线最终 `FAIL-NEW: 0 WARN-NEW: 1`，门禁将 `FAIL-NEW > 0` 或新的 High 作为阻断条件。

夜间在一次性环境追加主动扫描（`zap-active.yaml.tpl`），发现 1 条 High：管理端订单列表的 `sortBy` 参数被直接拼进 MyBatis `${}`，属于 SQL 注入。复现只在测试环境进行，修复为服务端排序字段白名单映射；复扫 High 清零。主动扫描同时暴露了数据问题：扫描器对写接口发起请求生成了 300 多条垃圾订单并触发一条测试短信，之后把 `POST/PUT/DELETE` 写路径加入上下文排除，扫描前打数据快照、使用独立测试租户。

#### 第四步：业务安全接口测试发现的三处真实缺陷

第一次运行 `mvn -B -Dtest=OrderSecurityIT test` 与并发幂等脚本，全部是扫描器测不到的缺陷：`userBCannotReadOrCancelUserAOrder` 期望 404 实际 200；`clientPriceIsIgnored` 期望 `"199.00"` 实际 `"0.01"`；垂直越权用例单独通过，但幂等并发脚本用 5 个相同 Key 创建了 3 个订单。逐项修复：

- **水平越权**：`GET /api/orders/{orderNo}` 与取消接口只按 `orderNo` 查询，没有校验订单归属，用户 B 能读到并取消用户 A 的订单。修复为 `findByOrderNoAndUserId(orderNo, currentUserId)`，不存在或不属于当前用户一律 404；同类接口（地址、发票、售后）一并补测试。
- **价格篡改**：创建订单请求 DTO 带了 `unitPrice`，服务端在非空时直接采用客户端价格，导致 0.01 元下单成功。修复为删除请求里的价格字段（只保留 `skuId`、`quantity`、`addressId`），金额全部由服务端按 SKU 目录与优惠规则计算，数量加 `@Positive` 与上限校验。
- **并发重复提交**：5 个相同 `Idempotency-Key` 的并发请求创建了 3 个订单，原因是应用层“先查再插”存在竞态。修复为 `t_order` 增加 `idempotency_key` 字段和 `(user_id, idempotency_key)` 唯一索引，插入冲突时读取并返回已创建订单，同一 Key 不同请求体返回 409；复测 5 并发只产生 1 个订单、库存只扣减 1 次。

修复后复跑：`Tests run: 3, Failures: 0, Errors: 0, Skipped: 0`、`BUILD SUCCESS`；幂等脚本 `req1 HTTP 201`、`req2–5 HTTP 200`，5 个响应同一个 `orderNo`，数据库 `t_order` 计数 = 1、库存只扣减 1 次。

#### 第五步：CI 门禁结果

`.github/workflows/security.yml` 的各阶段在 PR 上执行（主动扫描只在夜间定时），首次运行与修复后的对比如下：

| 阶段 | 工具 | 首次结果 | 修复后 | 门禁行为 |
|---|---|---|---|---|
| 密钥扫描 | Gitleaks | 历史 1 条真实泄露，exit 1 | 0，exit 0 | 任意泄露阻断 |
| 依赖与配置 | Trivy fs + misconfig | 3 条 HIGH、1 条 CRITICAL，exit 1 | 0，exit 0 | 有修复版本即阻断 |
| 镜像扫描 | Trivy image | 3 条 HIGH，exit 1 | 0（另有 1 条 MEDIUM 在跟单） | HIGH/CRITICAL 阻断 |
| ZAP 认证基线 | zap-baseline.py | 匿名只覆盖 12 URL；认证后 WARN 3 | FAIL 0，WARN 1（EX-2026-014） | FAIL 阻断，WARN 开票 |
| 夜间主动扫描 | ZAP active | 1 条 HIGH（SQL 注入） | High 0 | 新 High 阻断发布 |
| 业务安全测试 | JUnit + RestAssured + 脚本 | 3 项失败 | 3/3 通过，幂等并发通过 | 任一失败阻断 |
| 豁免校验 | check-exemptions.sh | 无豁免 | 1 条未过期 | 过期阻断 |

PR 门禁总耗时约 6 分 40 秒（在 8 分钟预算内）：Gitleaks 约 20 秒，Trivy fs 约 35 秒，镜像构建与扫描约 1 分 50 秒，ZAP 认证基线约 2 分 10 秒，业务安全测试约 1 分 30 秒；夜间主动扫描约 25 分钟。发布前 `security/check-exemptions.sh` 输出为空且退出码 0。

### 9.3 案例结果

本次上线前加固共发现并关闭 6 个真实问题：历史提交里的测试库密码（已轮换并清理历史）、`tomcat-embed-core` 高危漏洞（升级修复）、管理端 SQL 注入（排序字段白名单）、订单水平越权（归属校验 + 404）、客户端价格篡改（服务端计价）、并发重复提交（唯一索引幂等）。修复后所有阻断门禁为绿，业务安全测试 3/3 通过且幂等并发脚本验证 5 个请求只产生 1 个订单；镜像从 612 MB 降到 248 MB 并归档 SBOM；匿名基线到认证基线的 URL 覆盖从 12 个提升到 41 个；PR 安全门禁 6 分 40 秒完成，夜间主动扫描发现的新问题在 24 小时内修复。

复盘四个失败模式：

- 匿名 ZAP 基线“全绿”最容易让人误判安全，必须同时展示覆盖 URL 数并与接口清单核对；认证失败时宁可让扫描失败，也不要产出看似通过的假报告；
- 扫描账号被另一人同时在桌面登录过一次，导致会话互踢、扫描中途掉线只覆盖了 10 个 URL；之后固定专用账号、扫描前后核对 URL 数，其他人不得登录该账号；
- 主动扫描第一次跑进写接口产生垃圾订单并触发测试短信，之后所有夜间扫描用一次性环境和数据快照，写路径全部排除；
- Gitleaks 第一次接入时 CI 没有加 `--redact`，把测试库明文密码打印进了构建日志；轮换密码并按流程清理日志后，把 `--redact` 写进所有扫描命令与代码评审清单。

后续计划：接入 Dependabot/Renovate 自动升级依赖，减少“有修复版本却拖着不升”；为已确认不可达的漏洞补充 VEX 记录；每月全历史密钥扫描与季度豁免复核纳入固定日程；把优惠券与支付回调的幂等、状态机用例补进 `OrderSecurityIT`，目标把业务安全接口用例从 3 个扩展到 12 个矩阵用例并保持 PR 门禁在 8 分钟内。
