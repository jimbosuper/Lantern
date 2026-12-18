---
title: "RAM与KMS云权限密钥管理"
category: "07-运维"
---

# RAM与KMS云权限密钥管理

> 这篇从云账号体系讲起，依次讲清最小权限与资源级授权、跨账号角色与 CI 的 OIDC 无长期密钥、AccessKey 与登录安全、ECS/OSS/RDS 的权限边界、KMS 密钥与信封加密、凭据管家，以及 ActionTrail、配置审计和云安全中心组成的审计闭环，最后落到排障现场手册和一个订单服务的最小权限落地案例。

> 学完能做什么：能为一套云上业务设计并实施最小权限——用角色和临时凭证取代长期 AccessKey，用 KMS 管理数据密钥与敏感配置，能读懂 AccessDenied 的真实原因，并在 AccessKey 泄露时按步骤止损。

## 一、云账号体系与权限模型

![RAM与KMS云权限密钥管理技术全景](./assets/03-RAM与KMS云权限密钥管理/01-技术全景.svg)

核心判断：**云上权限的第一原则是“人用身份登录、程序用角色取证、主账号只做兜底”。** 长期 AccessKey 和主账号 AccessKey 是最常见的泄露源，能用角色与 STS 临时凭证覆盖的场景，不要下发长期密钥。

### 1.1 主账号、RAM 用户、用户组与角色

| 身份 | 凭证 | 权限来源 | 典型用途 | 主要风险 |
|---|---|---|---|---|
| 阿里云账号（主账号） | 登录密码、主账号 AccessKey | 全部权限，不受 RAM 策略限制 | 充值、发票、实名认证、紧急兜底 | 泄露后无法用策略止损 |
| RAM 用户 | 登录密码、AccessKey、可绑定 MFA | 直接授予或从用户组继承的策略 | 运维个人、遗留脚本 | 长期 AK 易泄露、离职未回收 |
| 用户组 | 无凭证 | 组上挂的策略，成员全部继承 | 按职能批量授权（运维组、审计组） | 组策略过宽会放大到所有人 |
| RAM 角色 | 无长期凭证 | 信任策略决定谁能扮演，权限策略决定能干什么 | ECS 应用、CI 发布、跨账号访问、云服务 | 信任策略条件过松（如不限制 `sub`） |
| STS 临时凭证 | AccessKeyId + AccessKeySecret + SecurityToken | 扮演角色后获得，默认 1 小时 | 角色扮演、OIDC、实例元数据 | 过期未刷新、被写进日志 |

> 边界：主账号不是“超级管理员”，而是“不可被权限策略限制的根身份”。应创建一个带 MFA 的 RAM 管理员用户并授予 `AdministratorAccess`，主账号只留给计费、实名认证、账号找回和“RAM 管理员被锁”时兜底；主账号的 AccessKey 不创建。

### 1.2 用户组、策略与授权关系

阿里云 RAM 有三类策略，挂载位置不同，作用完全不同：

- **身份策略（RAM Policy）**：挂在 RAM 用户、用户组或角色上，回答“这个身份能对哪些资源做哪些动作”。
- **资源策略（Resource Policy）**：挂在资源上，如 OSS Bucket Policy、KMS 密钥策略、凭据策略，回答“谁能从外部访问这个资源”。
- **信任策略（Trust Policy）**：挂在角色上，回答“哪些主体可以扮演这个角色”，主体可以是账号、RAM 用户、云服务或 OIDC 身份提供商。

策略分系统策略（如 `ReadOnlyAccess`）与自定义策略（自己写 JSON）；服务关联角色由云产品自动创建。同一个人可在多个用户组里，权限取并集；显式 `Deny` 压过任何 `Allow`；没有被任何语句允许的请求默认拒绝（隐式拒绝）。这三句话是后面所有排障的根。

### 1.3 STS 临时凭证与角色扮演链路

程序拿 RAM 角色的方式只有一种：调用 STS 的 `AssumeRole*` 接口换取临时凭证（`AccessKeyId`、`AccessKeySecret`、`SecurityToken`、`Expiration`）。临时凭证过期只能重新扮演，没有续期接口。

![STS 临时凭证与角色扮演链路](./assets/03-RAM与KMS云权限密钥管理/02-STS-临时凭证与角色扮演链路.svg)

| 接口 | 谁来调用 | 信任策略主体 | 调用方前置权限 |
|---|---|---|---|
| `AssumeRole` | 同账号或跨账号的 RAM 用户、角色 | `RAM` 账号或具体用户/角色 | 调用方需有 `sts:AssumeRole` |
| `AssumeRoleWithSAML` | 企业 IdP 联合登录 | `SAML` 身份提供商 | 匿名调用，仅看信任策略 |
| `AssumeRoleWithOIDC` | GitHub Actions、GitLab CI 等 OIDC 工作负载 | `Federated` OIDC 身份提供商 | 匿名调用，仅看信任策略 |

`AssumeRole*` 支持传 `Policy` 参数（会话策略），最终权限是“角色权限策略 ∩ 会话策略”；`RoleSessionName` 会出现在 ActionTrail 中，CI 应带流水线运行 ID，便于区分具体是哪次发布。

### 1.4 三云账号与权限模型对照

| 维度 | 阿里云 RAM | AWS IAM | 腾讯云 CAM |
|---|---|---|---|
| 主账号 / 子账号 | 阿里云账号（root）/ RAM 用户 | root user / IAM user | 主账号 / 子账号 |
| 用户组与角色 | RAM 用户组 / RAM 角色 | IAM user group / IAM role | 用户组 / 角色 |
| 身份策略 | 权限策略（自定义、系统） | Identity-based policy | 预设策略、自定义策略 |
| 资源策略 | OSS Bucket Policy、KMS 密钥策略 | S3 bucket policy、KMS key policy | COS Bucket Policy、KMS 密钥策略 |
| 跨账号角色 | 信任策略 `Principal.RAM` + `sts:ExternalId` | Trust policy + `ExternalId` | 角色载体 + 跨账号授权 |
| CI OIDC | OIDC 身份提供商 + `AssumeRoleWithOIDC` | IAM OIDC + `AssumeRoleWithWebIdentity` | 角色 SSO（OIDC） |
| 模拟与审计 | 模拟鉴权、ActionTrail、配置审计 | Policy Simulator、CloudTrail、Config | CAM 策略模拟、CloudAudit、配置审计 |

> 版本基线（2026-11）：RAM 权限策略版本 `"Version": "1"`；STS OpenAPI `2015-04-01`（`DurationSeconds` 默认 3600 秒，范围 900 秒至角色 `MaxSessionDuration`，角色最大会话时间 1–12 小时）；KMS OpenAPI `2016-01-20`（软件密钥支持 7–365 天自动轮转）；OIDC 身份提供商由 IAM/IMS OpenAPI `2019-08-15` 管理；客户端基线为阿里云 CLI 3.x、ossutil 2.x。
>
> 边界：本文只讲云上身份、权限与密钥治理，不展开企业 IdP 的账号生命周期和 Kubernetes RBAC（见《Kubernetes集群与核心对象》）。文中账号 ID、KeyId、角色 ARN、AccessKey 均为占位符，执行前替换。

## 二、最小权限与资源级授权

核心判断：**最小权限不是“少给几个 Action”，而是“主体 × 动作 × 资源 × 条件”四元组同时收紧**；能写进 Resource 的资源不写 `*`，能用 Condition 加锁的不放开来源。

### 2.1 策略四要素与求值逻辑

- `Effect`：`Allow` 或 `Deny`。
- `Action`：格式 `产品前缀:动作`，如 `oss:GetObject`、`ecs:DescribeInstances`，支持 `*` 通配，生产策略尽量少用。
- `Resource`：资源 ARN，格式 `acs:<产品>:<地域>:<账号ID>:<资源>`，地域或账号不敏感时写 `*`，如 `acs:oss:*:*:order-prod/exports/*`。
- `Condition`：由运算符（`StringEquals`、`StringLike`、`Bool`、`IpAddress` 等）与条件键组成，见 2.5。

![策略四要素与求值逻辑](./assets/03-RAM与KMS云权限密钥管理/03-策略四要素与求值逻辑.svg)

> 边界：只有部分云产品和部分 API 支持资源级授权，其余 API 的 `Resource` 只能写 `*`。判断某个 Action 是否支持资源级，以 RAM 控制台策略编辑器提示、API 文档“授权信息”表或模拟鉴权结果为准。

### 2.2 只读策略示例

只读类 `Describe/List` API 多数不支持资源级授权，只能 `Resource: "*"`；对 OSS 对象读取再用前缀收窄，并用显式 `Deny` 焊死高危动作，后续有人误挂宽策略也不会顺带拿到删除权。

`ram/policies/order-readonly-audit.json`：

```json
{"Version": "1", "Statement": [
  {"Effect": "Allow", "Action": ["ecs:DescribeInstances", "ecs:DescribeDisks", "rds:DescribeDBInstances", "cms:DescribeMetricList", "cms:DescribeAlertLogList"], "Resource": "*"},
  {"Effect": "Allow", "Action": ["oss:ListBuckets", "oss:ListObjects", "oss:GetObject"], "Resource": ["acs:oss:*:*:order-prod", "acs:oss:*:*:order-prod/audit/*"]},
  {"Effect": "Deny", "Action": ["oss:DeleteObject", "rds:DeleteDBInstance", "ecs:DeleteInstance", "kms:ScheduleKeyDeletion", "kms:DisableKey"], "Resource": "*"}
]}
```

### 2.3 只管理某个 OSS 前缀

常见坑是只给 `GetObject/PutObject`，结果控制台和 ossutil 无法列目录：`ListObjects` 作用在 Bucket 上，必须单独授权，并用 `oss:Prefix` 把可列举前缀锁住。

`ram/policies/order-export-oss.json`：

```json
{"Version": "1", "Statement": [
  {"Effect": "Allow", "Action": ["oss:ListObjects"], "Resource": ["acs:oss:*:*:order-prod"], "Condition": {"StringLike": {"oss:Prefix": ["exports/*", "reports/*"]}}},
  {"Effect": "Allow", "Action": ["oss:GetObject", "oss:PutObject", "oss:AbortMultipartUpload"], "Resource": ["acs:oss:*:*:order-prod/exports/*", "acs:oss:*:*:order-prod/reports/*"]},
  {"Effect": "Deny", "Action": ["oss:DeleteObject", "oss:PutBucketAcl", "oss:PutBucketPolicy", "oss:PutBucketLifecycle"], "Resource": ["acs:oss:*:*:order-prod", "acs:oss:*:*:order-prod/*"]}
]}
```

`ListObjects` 的 `Resource` 是 Bucket 名（不带 `/*`），对象读写必须带前缀通配；删除权限不随 `PutObject` 附带，不写就没有。

### 2.4 只管理某标签的 ECS 实例

条件键是 `acs:ResourceTag/<key>`（被操作资源上的标签）与 `acs:RequestTag/<key>`（请求携带的标签），新增资源打上标签即纳入管理。

`ram/policies/ecs-team-order-ops.json`：

```json
{"Version": "1", "Statement": [
  {"Effect": "Allow", "Action": ["ecs:StartInstance", "ecs:StopInstance", "ecs:RebootInstance"], "Resource": ["acs:ecs:*:*:instance/*"], "Condition": {"StringEquals": {"acs:ResourceTag/team": "order", "acs:ResourceTag/env": "prod"}}},
  {"Effect": "Allow", "Action": ["ecs:DescribeInstances", "ecs:DescribeTags", "ecs:ListTagResources", "vpc:DescribeVpcs"], "Resource": "*"},
  {"Effect": "Deny", "Action": ["ecs:TagResources", "ecs:UntagResources", "ecs:DeleteTags", "ecs:DeleteInstance", "ecs:ReleaseEipAddress"], "Resource": "*"}
]}
```

- `DescribeInstances` 不带标签条件，调用时必须带标签过滤：`aliyun ecs DescribeInstances --RegionId cn-shanghai --Tag.1.Key team --Tag.1.Value order --Tag.2.Key env --Tag.2.Value prod`。
- 必须显式拒绝 `TagResources/UntagResources`，否则用户可以先给任意实例打上 `team=order` 再接管它。
- 创建实例时若要求必须带标签，用 `acs:RequestTag/<key>` 条件单独授权 `RunInstances`。

### 2.5 Condition 条件键速查

| 条件键 | 适用位置 | 运算符示例 | 用途 |
|---|---|---|---|
| `acs:SourceIp` | 多数产品、Bucket Policy | `IpAddress` / `NotIpAddress` | 限制办公网或跳板机出口 IP |
| `acs:ResourceTag/<key>`、`acs:RequestTag/<key>` | 支持标签鉴权的资源（ECS 等） | `StringEquals` | 按已有标签授权、强制新建资源带标签 |
| `oss:Prefix` | OSS `ListObjects` | `StringLike` | 限定可列举前缀 |
| `sts:ExternalId` | 角色信任策略 | `StringEquals` | 跨账号角色防混淆代理 |
| `oidc:iss`、`oidc:aud`、`oidc:sub` | OIDC 角色信任策略 | `StringEquals` / `StringLike` | 限定签发方、受众与流水线身份 |

Condition 键名区分产品和场景：`acs:ResourceTag` 只对支持标签鉴权的资源类型生效，用在不支持的产品上不会报错，而是永远不匹配，表现为“策略看着没问题但一直 AccessDenied”。

### 2.6 策略校验与上线流程

策略不直接挂生产：先在 RAM 控制台“模拟鉴权”里跑通“该允许”和“该拒绝”两组用例，再用 `aliyun sts GetCallerIdentity` 确认测试身份；小范围挂到单个用户或新角色，收集 7 天 ActionTrail 中未覆盖的 Action 后，再合并进用户组或角色并删掉过宽语句，每季度复核裁剪一次。核心判断：**不要用 `AdministratorAccess` 让业务“先跑起来再收权”**——收权只能靠猜和试，上线即按最小集合授权，缺什么补什么并留审计记录。

## 三、跨账号角色扮演与无长期密钥

核心判断：**程序拿凭证的优先级是：实例角色 / OIDC 联合身份 > 云服务角色 > 角色扮演 > 长期 AccessKey。前两者能覆盖的场景，绝不引入长期密钥。**

### 3.1 角色与信任策略

角色由信任策略（谁能扮演）和权限策略（扮演后能干什么）组成，本身没有密码和 AccessKey。ECS 实例角色的信任策略如下：

`ram/trust/order-app-role-trust.json`：

```json
{"Version": "1", "Statement": [
  {"Effect": "Allow", "Action": "sts:AssumeRole", "Principal": {"Service": ["ecs.aliyuncs.com"]}}
]}
```

角色最大会话时间由 `MaxSessionDuration` 控制（3600–43200 秒，默认 3600），按任务时长够用设置，不要一律拉到 12 小时。

### 3.2 跨账号角色扮演

B 账号要允许 A 账号的某个身份访问自己的资源：在 B 账号建角色，信任策略把 `Principal.RAM` 指向 A 账号，并用 `sts:ExternalId` 防止混淆代理。

`ram/trust/order-sync-cross-account-trust.json`（在 B 账号创建）：

```json
{"Version": "1", "Statement": [
  {"Effect": "Allow", "Action": "sts:AssumeRole", "Principal": {"RAM": ["acs:ram::1111222233334444:root"]},
   "Condition": {"StringEquals": {"sts:ExternalId": "order-sync-2026"}}}
]}
```

配套要求：A 账号调用方（角色或 RAM 用户，不是主账号）需有目标角色 ARN 的 `sts:AssumeRole` 权限；B 账号给该角色挂只覆盖被访问资源的策略。跨账号访问 OSS 也可用 Bucket Policy，但双方都要允许：Bucket Policy 允许对方账号，对方账号内的身份策略也允许对应 `oss:GetObject`。

### 3.3 为 ECS 实例授予 RAM 角色

ECS 实例上的应用不要把 AccessKey 写进配置，而是把角色绑定到实例，应用从元数据服务 `http://100.100.100.200` 获取自动轮换的临时凭证。

```bash
# 1) 创建角色并挂上权限策略（策略文件见 2.3 与 9.2）
aliyun ram CreateRole --RoleName order-app-role --Description "order-service runtime on ECS" \
  --AssumeRolePolicyDocument "$(jq -c . ram/trust/order-app-role-trust.json)"
aliyun ram AttachPolicyToRole --PolicyType Custom --PolicyName order-app-policy --RoleName order-app-role
# 2) 为实例授予角色（数组参数也可写成 --InstanceIds.1、--InstanceIds.2）
aliyun ecs AttachInstanceRamRole --RegionId cn-shanghai --RamRoleName order-app-role \
  --InstanceIds '["i-bp1a...order01","i-bp1b...order02"]'
```

在实例内验证（不要在日志里打印完整 AccessKeySecret 与 SecurityToken）：

```bash
curl -s http://100.100.100.200/latest/meta-data/ram/security-credentials/order-app-role \
  | jq '{Code, AccessKeyId, Expiration, LastUpdated}'
```

预期输出（示例）：`{"Code":"Success","AccessKeyId":"STS.NU...","Expiration":"2026-11-28T03:15:00Z","LastUpdated":"2026-11-28T02:15:00Z"}`。SDK 默认凭证链会自动读取并提前刷新。

实例上任何本地用户、容器或 SSRF 漏洞都可能访问 `100.100.100.200`，因此：一个 ECS 只跑一个应用，应用与运维跳板机不共用实例角色；应用层禁止代理任意 URL，并限制出站访问元数据地址的来源进程，新实例若提供元数据“加固模式”优先启用；实例角色权限只覆盖该实例运行所需资源。

### 3.4 CI 的 OIDC 无长期 AccessKey

GitHub Actions 跑在第三方机器上，把 AccessKey 放进 Secrets 仍会经手仓库协作者与 Action 供应链。OIDC 方案下，GitHub 为每次运行签发短时 ID Token，CI 调用匿名的 `AssumeRoleWithOIDC` 换取 30–60 分钟 STS 凭证，阿里云侧不存长期密钥。

**在 RAM 创建 OIDC 身份提供商**：控制台“集成管理 > SSO > 角色 SSO > OIDC > 创建身份提供商”，或调用 `CreateOIDCProvider`（产品 Ims，版本 2019-08-15）。

| 参数 | 值 | 说明 |
|---|---|---|
| 身份提供商名称 | `github-actions` | 同账号内唯一 |
| 颁发者 URL | `https://token.actions.githubusercontent.com` | GitHub OIDC issuer，须完全匹配 |
| 客户端 ID（aud） | `sts.aliyuncs.com` | 与换取 token 时请求的 `audience` 一致 |
| 验证指纹 | GitHub 证书 SHA-1 指纹（去冒号） | 证书轮换前先追加新指纹，观察至少 1 天再删旧指纹 |

```bash
# 计算 GitHub OIDC 颁发者证书的 SHA-1 指纹（去冒号），与控制台『获取指纹』比对
openssl s_client -connect token.actions.githubusercontent.com:443 -servername token.actions.githubusercontent.com \
  </dev/null 2>/dev/null | openssl x509 -fingerprint -sha1 -noout | awk -F= '{print $2}' | tr -d ':'
```

预期输出：40 位十六进制字符串（示例 `a1b2c3d4e5f60718293a4b5c6d7e8f9012345678`，实际随证书变化）。

**信任策略限定只有指定仓库的 tag 推送能扮演**：

`ram/trust/order-ci-role-trust.json`：

```json
{"Version": "1", "Statement": [
  {"Effect": "Allow", "Action": "sts:AssumeRole",
   "Principal": {"Federated": ["acs:ram::1234567890123456:oidc-provider/github-actions"]},
   "Condition": {
     "StringEquals": {"oidc:iss": "https://token.actions.githubusercontent.com", "oidc:aud": "sts.aliyuncs.com"},
     "StringLike": {"oidc:sub": "repo:example-org/order-service:ref:refs/tags/v*"}}}
]}
```

`sub` 是 OIDC 信任的核心：写成 `repo:org/repo:*` 等于允许该仓库所有分支和 PR，来自 fork 的 PR 可能借机拿到角色。只发版就用 `ref:refs/tags/v*`，按分支部署另建角色。请求时注意参数名：`AssumeRoleWithOIDC` 的 token 参数是 `OIDCToken`（不是 `IdToken`），`RoleArn` 和 `OIDCProviderArn` 必填，接口匿名、不需要任何 AccessKey 签名，完整工作流见 9.2。

## 四、AccessKey 与登录安全

核心判断：**AccessKey 是“云账号的密码”，落到代码仓库、镜像层或聊天记录里就等于账号失守；治理目标不是“更频繁地轮换”，而是让长期 AK 的数量趋近于零。**

### 4.1 AccessKey 使用规则

- 主账号不创建 AccessKey；每个 RAM 用户最多 2 个 AK（轮换过渡窗口），只保留确实无法使用角色或联邦的遗留脚本与第三方 SaaS。
- AK 归属到具体人、不共享，离职或项目下线当天禁用次日删除；存进凭据管家或密码管理器，不进代码、镜像、CI 明文变量。
- 90 天轮换一次；超过 90 天未使用的先禁用，观察一周无影响后删除。

### 4.2 轮换标准操作（双 AK 平滑切换）

```bash
aliyun ram ListAccessKeys --UserName order-sync          # 1) 确认现状，最多一个 Active 在跑
aliyun ram CreateAccessKey --UserName order-sync         # 2) 建新 AK，Secret 只在响应里出现一次
# 3) 新 AK 写入托管处并发布给使用方，确认调用成功
aliyun ram UpdateAccessKey --UserName order-sync --AccessKeyId LTAI5tOLD... --Status Inactive   # 4) 先禁用旧 AK
aliyun ram DeleteAccessKey --UserName order-sync --AccessKeyId LTAI5tOLD...                     # 5) 观察 7 天无调用后删除
```

预期输出（`ListAccessKeys` 示例）：

```json
{"RequestId": "6C4E8D2A-...", "AccessKeys": {"AccessKey": [
  {"AccessKeyId": "LTAI5tOLD...", "Status": "Inactive"}, {"AccessKeyId": "LTAI5tNEW...", "Status": "Active"}]}}
```

**核心判断：禁用优先于删除。** 删除不可恢复，禁用可回滚；确认新凭证完全接管且 ActionTrail 中旧 AK 无调用后才删除。

### 4.3 MFA、登录掩码与密码策略

- **MFA**：主账号、RAM 管理员、拥有生产写权限的用户全部在 RAM 控制台“安全设置”绑定。
- **登录掩码**：限制控制台登录来源 IP 为公司出口或办公网段，出差走 VPN。
- **密码策略**：长度 ≥12，大小写+数字+符号，90 天过期，禁止复用最近 5 次。
- **操作保护**：删除实例、删除密钥、修改安全组等敏感操作开启二次校验；管理员组不超过 2–3 人，不给个人直接挂 `AdministratorAccess`。

### 4.4 访问分析与权限审计

- **凭证报告**：RAM 控制台下载 CSV，列出每个 RAM 用户的 AK 数量、AK 最近使用时间、MFA 状态、密码最近登录时间。每月核对，主账号 AK 数必须为 0。
- **访问分析（Access Analyzer）**：识别对公网或跨账号共享的 OSS Bucket、角色、KMS 密钥；清单里的每项要么登记业务理由，要么关闭共享。
- **闲置权限清理**：列出 90 天未使用的策略、AK、未登录用户和从未使用的 Action；先禁用观察，再删除。
- **季度权限复核**：按用户组导出成员与策略，业务负责人确认后保留，未确认的到期回收；ActionTrail 投递 SLS 后可用 SQL 统计每个 RAM 用户近 30 天调用次数与最后使用时间，为复核提供依据。

### 4.5 AccessKey 泄露应急

按“止血 → 取证 → 清后门 → 轮换 → 复盘”五步执行：

```bash
# 1) 5 分钟内止血：禁用 RAM 用户 AK（主账号 AK 直接在控制台删除，同时改密码、查 MFA）
aliyun ram UpdateAccessKey --UserName order-sync --AccessKeyId LTAI5tLEAKED... --Status Inactive
aliyun ram ListAccessKeys --UserName order-sync     # 确认没有第二个被忽略的 AK
# 2) 取证：查该 AK 过去 30 天调用，重点看非常用 IP/地域与写操作
aliyun actiontrail LookupEvents --StartTime "2026-10-29 00:00:00" --EndTime "2026-11-28 23:59:59" \
  --LookupAttributes.1.AttributeKey AccessKeyId --LookupAttributes.1.AttributeValue LTAI5tLEAKED... --MaxResults 50
```

重点事件：`CreateUser`、`CreateAccessKey`、`CreateRole`、`CreatePolicy`、`AttachPolicyToUser`（RAM 后门）；`RunInstances`（挖矿实例）；`AuthorizeSecurityGroup`（开放端口）；`ModifySnapshotAttribute`（共享快照偷数据）；`PutBucketAcl`、`PutBucketPolicy`（OSS 公开或跨账号）；`ScheduleKeyDeletion`、`DisableKey`（破坏加密数据）；`CreateOIDCProvider`（持久化后门）。

**清后门与轮换**：删除未知用户、角色、策略、AK；回收开放的安全组规则；隔离并保留异常 ECS 镜像与快照证据后释放；轮换同一环境可能一并暴露的数据库密码、第三方 API Key 与凭据管家中的凭据。

**复盘加固**：确认 AK 为何进入仓库或镜像；迁到实例角色或 OIDC；仓库启用 secret scanning 与 pre-commit 扫描；云安全中心开启 AK 泄露检测；把 AK 创建与高危 API 做成 SLS 告警（见 7.2）。

## 五、RAM 与云资源边界

核心判断：**RAM 管的是“谁能调用哪个云 API”，不直接管“数据面里的行和表”**；控制面靠 RAM，对象访问靠 Bucket Policy，数据库靠库内账号与白名单，静态数据靠 KMS，几条线不要互相替代。

### 5.1 ECS 实例 RAM 角色与元数据安全

实例角色把凭证获取从配置文件移到元数据服务，但没有缩小权限面：实例上所有进程默认都能访问 `100.100.100.200`。因此实例角色按应用最小化，不把运维权限或跨账号角色绑到应用实例；SSH 运维人员不依赖实例角色做高权限操作；安全组只开放必要入站，禁止应用主动访问不可信地址以降低 SSRF 风险；容器使用 host 网络时同样能访问元数据，Kubernetes 场景用 RRSA 把身份收敛到 ServiceAccount。

### 5.2 OSS Bucket Policy 与公共访问阻断

Bucket Policy 是挂在 Bucket 上的资源策略，与 RAM 身份策略共同生效（显式拒绝优先），适合强制 HTTPS、跨账号只读共享、封禁匿名公共访问。

`ram/policies/oss-order-prod-bucket-policy.json`：

```json
{"Version": "1", "Statement": [
  {"Effect": "Deny", "Principal": ["*"], "Action": ["oss:*"], "Resource": ["acs:oss:*:*:order-prod", "acs:oss:*:*:order-prod/*"], "Condition": {"Bool": {"oss:SecureTransport": ["false"]}}},
  {"Effect": "Allow", "Principal": ["1111222233334444"], "Action": ["oss:GetObject"], "Resource": ["acs:oss:*:*:order-prod/reports/*"]}
]}
```

- 在 OSS 控制台打开“阻止公共访问”，检查所有 Bucket 的 ACL 不是公共读/公共读写；静态网站、公共图片桶属于例外，必须单独登记审批。
- `Principal` 填对方账号 UID（不要写 `*`）；开启阻止公共访问后，任何把资源设为公共的 Bucket Policy 或 ACL 都会被拒；跨账号只给指定前缀的 `oss:GetObject`，不附带 `ListObjects`，对方账号内仍需身份策略允许。
- 用 `acs:SourceIp` 写 IP 白名单前先小范围验证，避免误伤 CDN 回源、图片处理、日志投递等云服务地址。

### 5.3 RDS 的授权边界

| 层次 | 控制什么 | 手段 | 说明 |
|---|---|---|---|
| 控制面 | 创建、变配、备份、恢复、删除实例 | RAM 策略（`rds:DescribeDBInstances`、`rds:CreateBackup`、`rds:DeleteDBInstance` 等） | 部分 API 支持实例级 ARN；删除与变配只给极少数人 |
| 数据面 | 连库、库表读写、DDL | 数据库账号 + `GRANT` + IP 白名单/安全组 | RAM 不控制 SQL 级权限，别给应用高权限账号 |
| 静态数据 | 云盘、备份加密 | KMS 默认密钥或 CMK（云盘加密/TDE） | 开启后通常不可关闭，先确认 |
| 凭据 | 应用数据库密码 | KMS 凭据管家（RDS 凭据、自动轮换） | 应用用实例角色读取，见 6.4 |
| 网络 | 公网可达性 | 关闭公网或白名单限定 ECS 私网网段 | 白名单禁止 `0.0.0.0/0` |

> 边界：RAM 策略管不到“某张表能不能 `SELECT`”，这类需求在数据库里建只读账号、视图或行级权限；反过来数据库账号也管不到“谁能删实例”，两者不能互相替代。

### 5.4 资源级授权支持矩阵与服务关联角色

| 云产品 | 资源级授权 | Resource ARN 示例 | 常见坑 |
|---|---|---|---|
| OSS | 支持（Bucket、对象前缀） | `acs:oss:*:*:order-prod/exports/*` | `ListObjects` 单独授权并加 `oss:Prefix` |
| ECS | 部分支持（实例、磁盘、安全组，可配标签条件） | `acs:ecs:*:*:instance/*` | `Describe/List` 多数要 `*`，靠标签过滤与显式 Deny 兜底 |
| KMS | 支持（Key、Alias、Secret） | `acs:kms:cn-shanghai:1234567890123456:key/<key-id>` | 权限判在 Key 上，别名只是调用时的名字；地域与账号 ID 必须写对 |
| RDS / SLS | 部分支持（实例级 / Project、Logstore） | `acs:rds:cn-shanghai:*:dbinstance/*`；`acs:log:cn-shanghai:<uid>:project/order-prod/logstore/order-app` | RDS 数据面权限不走 RAM；SLS 日志读取按 Logstore 收窄 |
| RAM | 支持（用户、角色、策略） | `acs:ram::1234567890123456:role/order-app-role` | 只给安全管理员 |

ActionTrail 投递日志、SLS 投递 OSS、ECS 快照服务等会创建**服务关联角色**，由云产品自动创建和授权，信任主体是具体云服务。每季度在“角色 > 服务关联角色”核对清单；删除云产品前先确认没有依赖；不要手改其信任策略，也不要把它挂到应用实例上当应用角色用。

## 六、KMS 密钥与凭据管理

核心判断：**KMS 保护的是“密钥”，不是“数据”。业务数据用 KMS 生成的数据密钥（DEK）在本地做信封加密，主密钥只负责加密和解密 DEK；应用只认别名，不认 KeyId，这样轮换与迁移才不用改代码。**

### 6.1 密钥类型与层级

| 类型 | 保护与来源 | 典型用途 | 自动轮转 | 说明 |
|---|---|---|---|---|
| 默认密钥（服务密钥/主密钥） | 阿里云托管，每个地域账号内置，如 `alias/acs/oss` | 云产品服务端加密 | 服务密钥自动管理；主密钥轮转需购买增值服务（365 天） | 免费，不适合应用直接调用 |
| 用户主密钥 CMK（软件） | KMS 软件保护 | 应用信封加密、凭据管家、云产品 BYOK | 支持 7–365 天自动轮转与手动轮转 | 最常用的应用主密钥 |
| 用户主密钥 CMK（硬件） | 托管密码机 HSM 或 KMS 实例 | 合规要求密钥不出密码机 | 视保护级别与实例类型而定 | 成本更高 |
| 外部密钥（BYOK） | 导入密钥材料 | 自有 HSM 合规 | 不支持周期性自动轮转，需手动导入新版本 | 保管好原始密钥材料 |

KMS 有共享网关（OpenAPI Endpoint，管控操作与低频密码运算走这里，调用密码运算 API 需打开公网访问开关）和实例网关（KMS 实例专属，高 QPS、应用接入点 AAP、网络规则）。一般业务用共享网关加本地 DEK 缓存即可。三云 KMS 等价能力对照：

| 能力 | 阿里云 KMS | AWS KMS | 腾讯云 KMS |
|---|---|---|---|
| 密钥类型 | 默认密钥（云产品托管）、用户主密钥（软件/硬件）、外部导入密钥 | AWS 托管密钥、客户托管密钥（对称/非对称）、导入密钥材料 | 默认密钥（云产品托管）、自定义密钥（软件/HSM）、外部导入密钥 |
| 自动轮转 | 软件密钥 7–365 天；默认主密钥 365 天（需购买轮转增值服务） | 客户托管密钥可配置轮转周期；AWS 托管密钥定期自动轮转 | 自定义对称密钥支持周期性自动轮转，周期以控制台为准 |
| 别名与凭据 | 别名 `alias/...`；凭据管家 Secrets Manager | 别名 `alias/...`；Secrets Manager | 别名 `alias/...`；凭据管理系统（SSM） |

### 6.2 创建主密钥、别名与开启轮换

```bash
aliyun kms CreateKey --KeySpec Aliyun_AES_256 --KeyUsage ENCRYPT/DECRYPT \
  --Description "order-prod config envelope key" --EnableAutomaticRotation true --RotationInterval 90d
# 应用与文档只出现别名，KeyId 只出现在策略与运维脚本里
aliyun kms CreateAlias --AliasName alias/order-prod/config --KeyId key-hzz65f3a9c8b7...
aliyun kms DescribeKey --KeyId key-hzz65f3a9c8b7...             # 查看状态与轮转配置
aliyun kms UpdateRotationPolicy --KeyId key-hzz65f3a9c8b7... --EnableAutomaticRotation true --RotationInterval 90d
```

预期输出（节选，示例）：`KeyMetadata.KeyId` 为 `key-hzz65f3a9c8b7...`，`KeyState=Enabled`，`AutomaticRotation=Enabled`，`RotationInterval=7776000s`（即 90 天），`Arn=acs:kms:cn-shanghai:1234567890123456:key/key-hzz65f3a9c8b7...`；`DescribeKey` 能看到同一状态与绑定到该 Key 的别名。

每次轮换生成新密钥版本并设为当前主版本，旧版本保留用于解密历史密文，**历史数据不需要批量重加密**；轮换提供的是密钥泄露后的隔离边界。别名是独立资源，一个密钥可有多个别名、一个别名只指向一个密钥，改别名指向即完成切换，应用无感；别名以 `alias/` 开头，不能占用 `alias/acs/` 保留前缀。

### 6.3 信封加密流程

直接拿主密钥加密每条业务数据既慢又贵（KMS 有 QPS 限制且每次都是网络调用）。信封加密把“主密钥保护数据密钥、数据密钥加密数据”分层：

![信封加密流程](./assets/03-RAM与KMS云权限密钥管理/04-信封加密流程.svg)

落地要点：明文 DEK 只存在于内存，不写日志、不落盘、不进异常上报；用 AES-256-GCM，12 字节随机 nonce 绝不复用，把记录 ID、租户 ID 作为 AAD 绑定上下文；每条记录、每个文件或每个租户使用独立 DEK，高并发时在内存缓存 DEK（带 TTL 且不超过轮换周期）；密文格式自带版本号，并保存别名与 `CiphertextBlob`。

`app/crypto/envelope.py`：

```python
# app/crypto/envelope.py  依赖：pip install alibabacloud_kms20160120 cryptography
import base64, os
from alibabacloud_kms20160120.client import Client
from alibabacloud_kms20160120 import models
from alibabacloud_tea_openapi import models as open_api_models
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

_b = lambda raw: raw if isinstance(raw, bytes) else base64.b64decode(raw)  # SDK 版本差异，用单测固定

def make_client(region: str) -> Client:   # 不传 AK：默认凭证链读取实例 RAM 角色或环境变量中的 STS
    return Client(open_api_models.Config(region_id=region))

def encrypt(kms: Client, key_id: str, plaintext: bytes, aad: bytes) -> bytes:
    r = kms.generate_data_key(models.GenerateDataKeyRequest(key_id=key_id, key_spec="AES_256"))
    dek, blob, nonce = _b(r.body.plaintext), r.body.ciphertext_blob, os.urandom(12)
    ct = AESGCM(dek).encrypt(nonce, plaintext, aad)
    return b"\x01" + len(blob).to_bytes(2, "big") + blob + nonce + ct   # 版本|DEK密文|nonce|密文

def decrypt(kms: Client, payload: bytes, aad: bytes) -> bytes:
    n = int.from_bytes(payload[1:3], "big")
    r = kms.decrypt(models.DecryptRequest(ciphertext_blob=payload[3:3 + n]))
    return AESGCM(_b(r.body.plaintext)).decrypt(payload[3 + n:3 + n + 12], payload[3 + n + 12:], aad)
```

### 6.4 凭据管家 Secrets Manager

凭据管家解决“数据库密码、第三方 API Key、遗留 AK 放哪里、怎么换”：每个凭据由指定 CMK 加密（`EncryptionKeyId`），带版本状态 `ACSCurrent` 与 `ACSPrevious`，应用默认读 `ACSCurrent`。

| 凭据类型 | 能自动轮换 | 说明 |
|---|---|---|
| RDS、PolarDB、Redis/Tair、ECS、RAM 凭据 | 支持（周期 6 小时–365 天，常用 30 天） | 控制台创建时选实例与账号，轮换由 KMS 托管执行 |
| 通用凭据（Generic） | 不支持自动轮换 | 第三方 API Key 等用 `PutSecretValue` 手工轮换 |

```bash
# 1) 创建通用凭据（支付 API Key），显式指定 CMK 加密；密文值从密码管理器注入，不进 shell 历史
aliyun kms CreateSecret --SecretName order-prod/payment-api-key \
  --SecretData "$(jq -nc --arg k "$PAYMENT_API_KEY" '{apiKey:$k}')" --VersionId v1 \
  --EncryptionKeyId key-hzz65f3a9c8b7... --SecretDataType text
# 2) 控制台创建 RDS 凭据 order-prod/rds-app 后，开启 30 天自动轮换并立即轮转一次验证
aliyun kms UpdateSecretRotationPolicy --SecretName order-prod/rds-app --EnableAutomaticRotation true --RotationInterval 30d
aliyun kms RotateSecret --SecretName order-prod/rds-app
# 3) 应用侧用实例角色读取（需 kms:GetSecretValue；自定义 CMK 加密时还需 kms:Decrypt）
aliyun kms GetSecretValue --SecretName order-prod/rds-app
```

预期输出（节选，示例）：`SecretType=Rds`，`SecretData` 为 `{"AccountName":"order_app","AccountPassword":"***"}`，`VersionId=v2`，`AutomaticRotation=Enabled`，`RotationInterval=2592000s`（30 天），`NextRotationDate` 非空。

- 凭据访问由 RAM 策略控制，资源 ARN 为 `acs:kms:<region>:<accountId>:secret/<secret-name>`；使用自定义 CMK 加密的凭据，调用方还需该 CMK 的 `kms:Decrypt`。
- 应用必须支持轮换：读取后缓存不超过 5–10 分钟；数据库认证失败时丢弃缓存重读 `ACSCurrent` 并重连（`ACSPrevious` 在轮换期间用于平滑过渡）。
- 通用凭据不能自动轮换，RDS 凭据在控制台按实例创建以生成正确的扩展配置；更高隔离要求用 KMS 实例与应用接入点（AAP），把“哪个应用、经哪个网络、访问哪些密钥和凭据”绑定到接入点，凭据策略与密钥策略的显式 Deny 同样优先。

### 6.5 云产品服务端加密

| 产品 | 开启方式 | 可用密钥 | 注意事项 |
|---|---|---|---|
| OSS | Bucket 默认加密选 SSE-KMS | `alias/acs/oss` 或用户 CMK | 只对新写入对象生效，历史对象需复制重写；读写方需 KMS 权限 |
| ECS 云盘 | 创建云盘或快照时勾选加密 | 默认密钥或 CMK | 加密盘不能改为非加密，快照继承加密状态 |
| RDS | 云盘加密 / TDE | 默认密钥或 CMK | 开启后一般不可关闭，先确认备份与恢复链路 |
| SLS | Logstore 服务端加密 | 默认密钥或 BYOK | 审计日志同样要加密，并单独限制删除权限 |

> 边界：开启 OSS SSE-KMS 后，浏览器直传、第三方回调写入若没有 KMS 权限会直接失败。对外上传改用后端签发预签名 URL，或给 STS 临时凭证附加对应密钥的 `kms:GenerateDataKey`/`kms:Decrypt` 会话策略，不要把 Bucket 改回明文。

### 6.6 密钥的禁用、计划删除与容灾

- **禁用先行，再计划删除**：先 `DisableKey` 观察报错范围；`ScheduleKeyDeletion` 进入等待期（通常 7–30 天，以控制台为准，可 `CancelKeyDeletion`），等待期内依赖它的云产品加解密会失败，建议同时开启删除保护（`SetDeletionProtection`）。
- **多地域**：KMS 密钥是地域级资源，跨地域不能直接调用；备地域按同样别名创建独立密钥，数据复制到备地域后重新加密。
- **权限收口**：重点盯 `kms:Decrypt`、`kms:ScheduleKeyDeletion`、`kms:DisableKey`、`kms:PutKeyPolicy`，普通业务角色只给指定 Key ARN 上的 `Decrypt` 与 `GenerateDataKey`。

## 七、审计、合规与持续治理

核心判断：**权限治理是三件套闭环：操作审计回答“谁在什么时候做了什么”，配置审计回答“现在有没有违规”，安全中心与告警回答“有没有正在被攻击”。**

### 7.1 ActionTrail 操作审计

操作审计默认保留 90 天管理事件，够短期排查，不够合规留存与实时告警。生产账号应创建跟踪，把所有地域的管理事件同时投递到独立的 OSS Bucket 与 SLS Logstore。

```bash
aliyun actiontrail DescribeTrails   # EventRW=All、覆盖所有地域、同时投递 OSS 与 SLS 才算合格
aliyun actiontrail LookupEvents --StartTime "2026-11-27 00:00:00" --EndTime "2026-11-28 00:00:00" \
  --LookupAttributes.1.AttributeKey Username --LookupAttributes.1.AttributeValue order-sync --MaxResults 50
```

预期结果：`Events` 列表每条包含事件名、时间、用户身份与来源 IP。审计桶与业务桶分开，禁止业务角色删除审计对象或改其 Bucket Policy，开启版本控制；ActionTrail 跟踪本身只有安全管理员能修改或停止。

### 7.2 投递到 SLS 后的查询与告警

开启 Logstore 字段索引后，用 SQL 做高危事件巡检，覆盖账号接管、后门、权限扩大、审计关闭与破坏性操作：

```sql
"eventName" in ('CreateAccessKey','CreateUser','CreateRole','CreatePolicy','AttachPolicyToUser','AttachPolicyToRole','UpdatePolicy','CreateOIDCProvider','StopLogging','DeleteTrail','AuthorizeSecurityGroup','ModifySnapshotAttribute','ScheduleKeyDeletion','DisableKey','DeleteSecret','PutBucketAcl','PutBucketPolicy')
| select "eventTime", "userIdentity.type" as id_type, "userIdentity.userName" as user_name,
         "eventName", "sourceIpAddress", "acsRegion" as region, "errorCode"
  order by "eventTime" desc limit 100
```

在 SLS 控制台把以下规则做成告警，查询区间 5 分钟，触发条件“条数 > 0”，通知安全值班联系组（钉钉机器人 + 短信）：

| 告警 | 查询要点 | 级别 |
|---|---|---|
| 主账号控制台登录 | 登录事件中 `userIdentity.type = root-account`（事件名以实际日志为准） | P1 |
| 审计被关闭或删除 | `StopLogging`、`DeleteTrail`、`UpdateTrail` | P1 |
| 新增 AK 或权限变更 | `CreateAccessKey`、`CreatePolicy`、`AttachPolicyToRole`、`CreateUser` | P2，轮换窗口可静默 |
| 公网开放安全组 | `AuthorizeSecurityGroup` 且请求参数含 `0.0.0.0/0` | P1 |

```bash
aliyunlog log get_log_all --project="order-prod-sls" --logstore="actiontrail" --from_time="2026-11-28 10:00:00+8:00" \
  --to_time="2026-11-28 10:10:00+8:00" --query='* | select count(*) as events' --format-output=json
```

预期输出（节选，示例）：`"data": [{"events": "36"}]`，带 `hasSQL: true`、`keys: ["events"]`。为 0 时检查跟踪是否同时选了 SLS、Logstore 是否建了索引、CLI 地域是否正确。

### 7.3 配置审计 Config

配置审计持续评估资源是否合规，适合抓“已经存在但没人发现”的违规。建议至少启用以下规则并加入合规包：

| 规则（名称以控制台实际列表为准） | 检测内容 | 修复建议 |
|---|---|---|
| OSS Bucket 不允许公共读 | ACL 或 Bucket Policy 允许匿名访问 | 关闭公共读并开启阻止公共访问 |
| 主账号无 AK、RAM 用户有 MFA 且无闲置 AK | 账号 AK、未绑 MFA、AK 超过 90 天未使用 | 删除主账号 AK；强制 MFA；闲置 AK 禁用观察后删除 |
| ECS 安全组不开放高危端口 | 22/3389/3306 对 `0.0.0.0/0` 开放 | 收窄来源或改走堡垒机 |
| RDS 实例不开放公网 | 是否开启公网连接 | 关闭公网，走 VPC |
| KMS 主密钥开启自动轮转 | 用户 CMK 是否关闭轮转 | 按合规周期开启轮转 |

自动修正只对低风险可逆项开启（关闭公开读、补齐标签）；涉及删除、断网的修正一律人工确认或走工单，避免凌晨自动改配置引发故障。

### 7.4 云安全中心与治理指标

云安全中心负责主机与账号侧实时检测：AK 泄露检测、异常登录、云平台配置检查、基线检查与入侵告警；与代码仓库 secret scanning 配合，形成“提交前拦截 → 仓库泄露检测 → 云上行为告警 → 吊销应急”的链路。

| 指标 | 目标值 | 数据来源 |
|---|---|---|
| 主账号 AK 数 / 长期 AK 数 | 0 / 趋近 0，仅登记例外 | RAM 凭证报告、`ListAccessKeys` |
| 90 天未使用的 AK 与用户数 | 0 | 凭证报告、访问分析 |
| 高权限用户 MFA 覆盖率 | 100% | RAM 安全设置 |
| CMK 自动轮换覆盖率 / 公网可读 OSS 数 | 100% / 0 | `DescribeKey` 巡检、配置审计 |
| ActionTrail 跟踪投递、高危告警与季度复核 | 已开启、演练过、100% 完成 | ActionTrail、SLS、复核记录 |

## 八、排障现场手册

RAM 与 KMS 的排障顺序是“先确认当前身份 → 读错误码原文 → 对照策略四要素与信任策略 → 查 KMS 密钥状态 → 查审计事件”。不要一上来给人加 `AdministratorAccess`，那只会把权限问题变成权限事故。

### 8.1 现象速查表

| 现象 | 最可能原因 | 第一条检查 |
|---|---|---|
| `AccessDenied` / `NoPermission`（隐式拒绝） | 没有任何 Allow 命中，或 Action/Resource 写错 | `aliyun sts GetCallerIdentity` 确认身份，再读报错里的 Action 与 Resource |
| 明明给了权限还是拒绝 | 显式 Deny 命中，或资源策略、条件不满足 | 查身份策略、Bucket Policy、密钥策略里的 Deny 语句 |
| 控制台能用 CLI 不能用 | Condition 绑定来源 IP、VPC、标签，CLI 环境不满足 | 对比成功与失败请求的来源 IP、身份、标签 |
| `SecurityTokenExpired` | STS 过期，或凭证被全局缓存未刷新 | 看凭证 `Expiration`，到期前至少 5 分钟重新换取 |
| 角色扮演失败 | 信任策略主体或条件不匹配，缺 `sts:AssumeRole`，ExternalId 不一致 | 读 `AssumeRole` 报错原文，核对信任策略与调用方策略 |
| OIDC 换取 STS 失败 | `iss/aud/sub` 与 token 不一致，或指纹不匹配 | 解码 OIDC token claims，对照信任策略与身份提供商配置 |
| KMS 解密失败 | 缺 `kms:Decrypt`、密钥被禁用或待删除、地域或 KeyId 错 | `aliyun kms DescribeKey --KeyId <id>` 看 `KeyState` 与地域 |
| 开 SSE-KMS 后访问 OSS 403 | 调用方只有 OSS 权限，没有对应 KMS 密钥权限 | 看 403 报错里是否出现 `kms:Decrypt` 或 KMS 服务字段 |
| 删除密钥后业务不可用 | 密钥被禁用或进入计划删除，历史密文无法解密 | 立即 `EnableKey` 或 `CancelKeyDeletion` |
| 疑似 AccessKey 泄露 | AK 进入代码仓库、镜像或日志 | 先禁用 AK 止损，再查 ActionTrail |

### 8.2 AccessDenied 五步定位

```bash
aliyun sts GetCallerIdentity                                   # 1) 我是谁：RAM 用户、角色还是主账号
aliyun ram ListPoliciesForUser --UserName order-svc            # 2) 直接挂了哪些策略
aliyun ram ListGroupsForUser --UserName order-svc              #    在哪些用户组（组策略继承）
aliyun actiontrail LookupEvents --LookupAttributes.1.AttributeKey Username \
  --LookupAttributes.1.AttributeValue order-svc --MaxResults 20  # 3) 最近的拒绝与变更事件
```

预期输出（`GetCallerIdentity` 示例）：`{"AccountId":"1234567890123456","UserId":"2345678901234567","Arn":"acs:ram::1234567890123456:user/order-svc","IdentityType":"RAMUser"}`。

若 `IdentityType` 是 `AssumedRole`，问题应查对应角色的权限策略与信任策略，而不是改某个用户的策略。第 4 步：拿到报错原文的 `Action`、`Resource`、`RequestId`，对照策略检查 ARN 与条件；第 5 步：修复后在 RAM 控制台“模拟鉴权”分别验证“应允许”和“应拒绝”的用例，再让调用方重试。

| 错误码原文 | 含义 | 处理方向 |
|---|---|---|
| `NoPermission` / `Forbidden.RAM` | 没有 Allow 或命中 Deny | 对照 Action、Resource ARN 检查策略，跑模拟鉴权 |
| `InvalidAccessKeyId.NotFound` / `SignatureDoesNotMatch` | AK 已删除，或 AccessKeySecret 错误 | 确认是否轮换过，重新下发密钥，不要手工拼签名 |
| `SecurityTokenExpired` | STS 凭证过期 | 重新扮演角色，检查刷新逻辑 |

### 8.3 STS 过期与凭证刷新

- 现象与原因：调用突然返回 `SecurityTokenExpired`、重启进程后恢复，或长任务跑到一小时后失败——凭证放进全局静态变量只在启动时获取、任务时长短于 `DurationSeconds`、容器时钟偏差过大都会触发。
- 检查：`date -u` 与凭证 `Expiration`（UTC）对比；实例内 `curl -s http://100.100.100.200/latest/meta-data/ram/security-credentials/order-app-role | jq -r .Expiration` 应始终在将来。
- 处理：用 SDK 凭证提供器（`EcsRamRole`、`RamRoleArn`、`OIDCRoleArn` 等）自动刷新，提前量至少 5 分钟；`DurationSeconds` 不小于单次任务时长且不超过 `MaxSessionDuration`（最大 12 小时）；超长任务在循环中重新扮演，不要把会话硬拉到 12 小时。

### 8.4 角色扮演与 OIDC 失败

```bash
echo "$ID_TOKEN" | cut -d. -f2 | tr '_-' '/+' | base64 -d 2>/dev/null | jq '{iss, aud, sub, iat, exp}'
```

预期输出（示例）：`{"iss":"https://token.actions.githubusercontent.com","aud":"sts.aliyuncs.com","sub":"repo:example-org/order-service:ref:refs/tags/v1.4.2","iat":1795831200,"exp":1795834800}`。只看声明，不把完整 token 或签名打印到日志。逐项检查：

1. `RoleArn` 是 `acs:ram::<uid>:role/<name>`（不是 `EntityNotExist.Role` 里的拼写问题），`OIDCProviderArn` 是 `acs:ram::<uid>:oidc-provider/<name>`；
2. 信任策略 `Principal.Federated` 等于 OIDC 身份提供商 ARN，`Action` 为 `sts:AssumeRole`；
3. `oidc:iss` 与颁发者 URL 完全一致（https、无多余斜杠、无 query）；`oidc:aud` 与身份提供商 `ClientIds` 一致（`aud` 可能是数组，包含即可）；
4. `oidc:sub` 用 `StringLike` 匹配实际值，tag 推送、分支推送、PR 三种格式不同；
5. token 的 `iat` 不早于最早签发时间限制（默认 12 小时），证书轮换后指纹已更新；普通 `AssumeRole` 失败时，额外检查调用方是否有目标角色 ARN 的 `sts:AssumeRole`，以及 `sts:ExternalId` 是否一致。

### 8.5 KMS 密钥权限与解密失败

```bash
aliyun kms DescribeKey --KeyId key-hzz65f3a9c8b7...
```

预期输出（节选，示例）：`KeyState=Enabled`、`KeySpec=Aliyun_AES_256`、`AutomaticRotation=Enabled`、`RotationInterval=7776000s`。按顺序排除：

- `KeyState=Disabled` 时确认影响后 `EnableKey`；`PendingDeletion` 时 `CancelKeyDeletion`；
- 地域错误：密钥在另一个地域，换地域 Endpoint 或使用该地域的别名；
- 权限不足：RAM 策略的 `Resource` 必须写 Key ARN，写别名 ARN 不生效；代码里仍用别名调用，权限判在解析出的 Key 上；
- 云产品 SSE-KMS：读 OSS 对象需要 `kms:Decrypt`，写对象需要 `kms:GenerateDataKey`，部分产品还需要 `kms:DescribeKey`；凭据管家读取自定义 CMK 加密的凭据，除 `kms:GetSecretValue` 外还需该 CMK 的 `kms:Decrypt`。
- AccessKey 泄露处置按 4.5 的五步执行；若日志里出现挖矿实例或陌生安全组规则，先禁用 AK，再按“隔离实例保留证据、轮换同环境凭据、全量排查后门”处理。

## 九、最佳实践案例

![RAM与KMS云权限密钥管理案例执行流程](./assets/03-RAM与KMS云权限密钥管理/05-案例执行流程.svg)

### 9.1 案例背景

一家 20 人电商团队的订单服务 `order-service` 部署在华东 2（上海）：2 台 ECS（`i-bp1a...order01`、`i-bp1b...order02`）、RDS MySQL 8.0、OSS Bucket `order-prod` 与日志服务 SLS；CI 用 GitHub Actions 构建，再用 `ossutil` 把发布包上传到 OSS，由 ECS 拉取解压重启。

改造前现状：主账号创建了 1 个 AK 放在 GitHub Secrets 里给 CI 用，半年未换；运维共享 1 个 RAM 用户 AK，挂着 `AliyunOSSFullAccess` 与 `AliyunECSFullAccess`；ECS 配置文件明文保存 RDS 密码和支付 API Key；ActionTrail 未投递，安全组被改找不到人；没人说得清 CI 的 AK 能碰哪些 Bucket。

目标与验收标准：主账号 AK 清零、长期 AK 清零（CI 走 OIDC、ECS 走实例角色）；应用角色只能读 `order-prod/config/*`、读写 `order-prod/exports/*`，只能使用指定 KMS 密钥与 1 个 RDS 凭据；CI 角色只能写 `order-prod/releases/*` 且只有推送 `v*` tag 能扮演；RDS 密码与支付 API Key 进入凭据管家，RDS 凭据 30 天、主密钥 90 天自动轮换；ActionTrail 投递 SLS，高危事件 5 分钟内告警，任意 AccessDenied 10 分钟内定位。

### 9.2 案例实操

**第一步：划分身份与权限**

| 身份 | 类型 | 凭证 | 权限 | 用途 |
|---|---|---|---|---|
| `order-app-role` | RAM 角色，受信 `ecs.aliyuncs.com` | 实例元数据自动刷新 STS | `order-app-policy` | 两台 ECS 上的应用 |
| `order-ci-role` | RAM 角色，受信 OIDC 身份提供商 | OIDC 换取 30 分钟 STS | `order-ci-policy` | GitHub Actions 发布 |
| `ops-admin` | RAM 用户，加入 `ops` 组 | 密码 + MFA，不创建 AK | 运维自定义策略（不含删除与 RAM 管理） | 人工运维 |
| `ram-admin` | RAM 用户，加入 `security` 组 | 密码 + MFA | `AdministratorAccess`（仅 2 人） | 权限与密钥管理 |
| `auditor` | RAM 用户，加入 `audit` 组 | 密码 + MFA | `ReadOnlyAccess` + SLS/ActionTrail 只读 | 审计与值班 |

**第二步：创建 KMS 主密钥与凭据**

```bash
aliyun kms CreateKey --KeySpec Aliyun_AES_256 --KeyUsage ENCRYPT/DECRYPT \
  --Description "order-prod config and secret key" --EnableAutomaticRotation true --RotationInterval 90d
aliyun kms CreateAlias --AliasName alias/order-prod/config --KeyId key-hzz65f3a9c8b7...
# 控制台创建 RDS 凭据 order-prod/rds-app 后，配置 30 天轮换并立即轮转一次
aliyun kms UpdateSecretRotationPolicy --SecretName order-prod/rds-app --EnableAutomaticRotation true --RotationInterval 30d
aliyun kms RotateSecret --SecretName order-prod/rds-app
aliyun kms DescribeSecret --SecretName order-prod/rds-app
```

预期结果：主密钥 `AutomaticRotation=Enabled`、`RotationInterval=7776000s`；凭据 `AutomaticRotation=Enabled`、`RotationInterval=2592000s`、`NextRotationDate` 非空，版本号从 `v1` 变为 `v2`。支付 API Key 用 `read -rs PAYMENT_API_KEY` 交互输入后执行 6.4 的 `CreateSecret` 命令写入通用凭据，随即 `unset PAYMENT_API_KEY`。

**第三步：应用角色与最小权限策略**

`ram/policies/order-app-policy.json`（信任策略见 3.1）：

```json
{"Version": "1", "Statement": [
  {"Effect": "Allow", "Action": ["oss:ListObjects"], "Resource": ["acs:oss:*:*:order-prod"], "Condition": {"StringLike": {"oss:Prefix": ["config/*", "exports/*"]}}},
  {"Effect": "Allow", "Action": ["oss:GetObject"], "Resource": ["acs:oss:*:*:order-prod/config/*", "acs:oss:*:*:order-prod/exports/*"]},
  {"Effect": "Allow", "Action": ["oss:PutObject", "oss:AbortMultipartUpload"], "Resource": ["acs:oss:*:*:order-prod/exports/*"]},
  {"Effect": "Allow", "Action": ["kms:Decrypt", "kms:GenerateDataKey"], "Resource": ["acs:kms:cn-shanghai:1234567890123456:key/key-hzz65f3a9c8b7..."]},
  {"Effect": "Allow", "Action": ["kms:GetSecretValue"], "Resource": ["acs:kms:cn-shanghai:1234567890123456:secret/order-prod/rds-app"]},
  {"Effect": "Deny", "Action": ["oss:DeleteObject", "oss:PutBucketAcl", "oss:PutBucketPolicy", "kms:ScheduleKeyDeletion", "kms:DisableKey"], "Resource": "*"}
]}
```

```bash
aliyun ram CreatePolicy --PolicyName order-app-policy --Description "order app runtime" \
  --PolicyDocument "$(jq -c . ram/policies/order-app-policy.json)"
aliyun ram CreateRole --RoleName order-app-role --Description "ECS role for order-service" \
  --AssumeRolePolicyDocument "$(jq -c . ram/trust/order-app-role-trust.json)"
aliyun ram AttachPolicyToRole --PolicyType Custom --PolicyName order-app-policy --RoleName order-app-role
aliyun ecs AttachInstanceRamRole --RegionId cn-shanghai --RamRoleName order-app-role \
  --InstanceIds '["i-bp1a...order01","i-bp1b...order02"]'
```

在 ECS 上验证：`curl -s http://100.100.100.200/latest/meta-data/ram/security-credentials/order-app-role | jq '{Code, AccessKeyId, Expiration}'` 应返回 `{"Code":"Success","AccessKeyId":"STS.NU...","Expiration":"2026-11-28T03:15:00Z"}`；`aliyun sts GetCallerIdentity` 应返回 `IdentityType=AssumedRole` 且 ARN 为 `acs:ram::1234567890123456:role/order-app-role/<session>`。

**第四步：CI OIDC 角色与发布流水线**

OIDC 身份提供商 `github-actions` 按 3.4 配置（Issuer URL、Client ID `sts.aliyuncs.com`、指纹），信任策略用 3.4 的 `ram/trust/order-ci-role-trust.json`。CI 策略 `ram/policies/order-ci-policy.json`：

```json
{"Version": "1", "Statement": [
  {"Effect": "Allow", "Action": ["oss:ListObjects"], "Resource": ["acs:oss:*:*:order-prod"], "Condition": {"StringLike": {"oss:Prefix": ["releases/*"]}}},
  {"Effect": "Allow", "Action": ["oss:GetObject", "oss:PutObject", "oss:AbortMultipartUpload"], "Resource": ["acs:oss:*:*:order-prod/releases/*"]},
  {"Effect": "Deny", "Action": ["oss:DeleteObject", "oss:PutBucketAcl", "oss:PutBucketPolicy"], "Resource": "*"}
]}
```

用第三步同样的 `CreatePolicy`、`CreateRole`、`AttachPolicyToRole` 三条命令创建 `order-ci-policy` 与 `order-ci-role`，信任策略换成 `ram/trust/order-ci-role-trust.json`。`.github/workflows/release.yml`：

```yaml
name: release
on: {push: {tags: ["v*"]}}
permissions: {id-token: write, contents: read}   # id-token 用于申请 GitHub OIDC token
jobs:
  publish:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - name: Assume order-ci-role via OIDC
        run: |
          set -euo pipefail
          ID_TOKEN=$(curl -fsSL -H "Authorization: bearer ${ACTIONS_ID_TOKEN_REQUEST_TOKEN}" \
            "${ACTIONS_ID_TOKEN_REQUEST_URL}&audience=sts.aliyuncs.com" | jq -r .value)
          # AssumeRoleWithOIDC 是匿名接口；token 参数名是 OIDCToken，不是 IdToken
          RESP=$(curl -fsSL "https://sts.cn-shanghai.aliyuncs.com/" \
            --data-urlencode "Action=AssumeRoleWithOIDC" --data-urlencode "Version=2015-04-01" \
            --data-urlencode "RoleArn=acs:ram::1234567890123456:role/order-ci-role" \
            --data-urlencode "OIDCProviderArn=acs:ram::1234567890123456:oidc-provider/github-actions" \
            --data-urlencode "OIDCToken=${ID_TOKEN}" \
            --data-urlencode "RoleSessionName=gh-${GITHUB_RUN_ID}" --data-urlencode "DurationSeconds=1800")
          AK_ID=$(jq -r .Credentials.AccessKeyId <<<"$RESP")
          AK_SECRET=$(jq -r .Credentials.AccessKeySecret <<<"$RESP")
          SEC_TOKEN=$(jq -r .Credentials.SecurityToken <<<"$RESP")
          echo "::add-mask::${AK_ID}"; echo "::add-mask::${AK_SECRET}"; echo "::add-mask::${SEC_TOKEN}"
          { echo "ALIBABA_CLOUD_ACCESS_KEY_ID=${AK_ID}"; echo "ALIBABA_CLOUD_ACCESS_KEY_SECRET=${AK_SECRET}"
            echo "ALIBABA_CLOUD_SECURITY_TOKEN=${SEC_TOKEN}"; echo "ALIBABA_CLOUD_REGION_ID=cn-shanghai"; } >> "$GITHUB_ENV"
      - name: Upload release artifact
        run: ossutil cp -r dist/ "oss://order-prod/releases/${GITHUB_REF_NAME}/" --update
```

验证：推送 `v1.4.2` tag 后流水线日志中换取 STS 成功、`ossutil` 上传到 `oss://order-prod/releases/v1.4.2/`；推送普通分支不会触发工作流，即使手工构造请求，`sub` 不是 `ref:refs/tags/v*` 也会在 STS 阶段返回 `NoPermission`。本地用该角色凭证尝试上传到 `oss://order-prod/exports/should-fail.txt` 应返回 `5003/403` 级别的 `AccessDenied`（`StatusCode=403, ErrorCode=AccessDenied`）。

**第五步：应用读取加密配置与凭据**

应用启动时用 `oss:GetObject` 读取 `config/app-config.enc`，调用 6.3 的 `app/crypto/envelope.py` 解密（`key_id` 传别名 `alias/order-prod/config`）；RDS 账号密码通过 `GetSecretValue` 读取 `order-prod/rds-app`，内存缓存 5 分钟，认证失败时清缓存重读。在 ECS 上的往返验证：

```bash
python3 -c "from app.crypto.envelope import make_client, encrypt, decrypt; k=make_client('cn-shanghai'); print(decrypt(k, encrypt(k,'alias/order-prod/config',b'{\"dbHost\":\"rm-bp1...\"}',b'order-config'),b'order-config').decode())"
```

预期输出 `{"dbHost":"rm-bp1..."}`。同一脚本把 `blob` 写到 `oss://order-prod/config/` 应报 AccessDenied（应用角色对该前缀只读），写到 `oss://order-prod/exports/` 应成功。

**第六步：审计、告警与旧凭证下线**

创建 ActionTrail 跟踪投递到 OSS 与 SLS（项目 `order-prod-sls`，Logstore `actiontrail`），按 7.2 配好三条告警。用 7.2 的 `aliyunlog log get_log_all` 验证同步，预期 `"data": [{"events": "36"}]`。随后 `ops-admin` 验证可用后，先 `aliyun ram UpdateAccessKey --UserName order-sync-old --AccessKeyId LTAI5tOLD... --Status Inactive` 禁用共享运维 AK 与旧 CI AK，观察 7 天、ActionTrail 无调用后再 `DeleteAccessKey` 并删除废弃 RAM 用户（删用户前先移除用户组、解绑策略、删完 AK）；主账号登录控制台删除主账号 AccessKey 并确认 MFA 生效。

### 9.3 案例结果

| 指标 | 改造前 | 改造后 | 验证方式 |
|---|---|---|---|
| 主账号 AK 数 / 长期 AK 数 | 1 / 3 | 0 / 0（仅登记例外） | 凭证报告、对每个用户 `ListAccessKeys` |
| 应用 OSS 权限 | 账号下全部 Bucket 读写 | `order-prod` 的 `config/*` 只读、`exports/*` 读写 | 模拟鉴权 + 跨前缀写入 403 |
| CI 权限 | 全部 OSS 读写，任意分支可用 | `releases/*` 写入，仅 `refs/tags/v*` 可扮演 | 分支与 PR 换取 STS 被拒 |
| 配置与数据库密码 | 2 处明文 | 0 处明文，凭据管家 + 信封加密 | 代码扫描、配置文件检查 |
| 密钥与凭据轮换 | 无 | 主密钥 90 天、RDS 凭据 30 天自动轮换；STS 30 分钟/实例角色 1 小时自动刷新 | `DescribeKey`、`DescribeSecret`、元数据 `Expiration` |
| AccessDenied 定位 / 审计告警 | 约 2 小时、90 天未投递 | 8 分钟、SLS 180 天 + OSS 归档，高危 5 分钟内触达 | 排障演练、`DescribeTrails`、告警演练 |

失败模式与复盘：

- **第一次 CI 换取 STS 报 `NoPermission`**：OIDC 身份提供商只填了 Issuer URL，ClientIds 为空，`oidc:aud` 校验失败；补上 `sts.aliyuncs.com` 后通过。结论：`oidc:aud` 必须与 ClientIds 完全一致。
- **应用上线后读配置 AccessDenied**：策略把 `Resource` 写成别名 ARN `.../alias/order-prod/config`，不生效；KMS 权限判在 Key ARN 上，改为 `key/key-hzz...` 后恢复。约定：策略写 Key ARN，代码与文档写别名。
- **轮换 RDS 凭据后数据库连接失败 3 分钟**：应用把密码缓存在连接池且不会重取；补上“认证失败丢弃缓存、重读 `ACSCurrent` 并指数退避重连”后再次轮换无感知。结论：轮换前先验证应用能平滑切换。
- **旧 CI AK 删除过早引发构建失败**：一个遗留镜像同步任务还在用，改为先禁用、ActionTrail 观察 7 天再删；退役凭证一律“先禁用、后删除”。遗留风险：`ops-admin` 仍可改安全组与重启实例，下季度拆成“只读值班”和“变更执行”两个角色；GitHub OIDC 证书指纹更新加入季度检查清单。
