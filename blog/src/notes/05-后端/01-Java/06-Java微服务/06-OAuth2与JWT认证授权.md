---
title: "OAuth2与JWT认证授权"
category: "05-后端"
---

# OAuth2与JWT认证授权

> 本篇介绍 OAuth2 授权码/客户端凭证流程、JWT 结构与签名校验、Spring Authorization Server/Resource Server 接入，覆盖统一登录与服务间认证设计。
>
> 学习后能独立设计基于 OAuth2 + JWT 的统一认证授权方案，校验令牌、刷新与注销，并排查 401/403 与令牌泄露风险。

## 一、概述

OAuth2 是授权框架，解决第三方应用如何在不获取用户密码的情况下访问受保护资源；JWT 是自包含令牌格式，常用于无状态访问令牌。

![OAuth2 与 JWT 技术全景](./assets/06-OAuth2与JWT认证授权/01-技术全景.svg)

| 范围 | 内容 |
|---|---|
| OAuth2 角色 | Resource Owner、Client、Authorization Server、Resource Server |
| 授权模式 | 授权码 + PKCE、客户端凭证；废弃密码/隐式模式 |
| JWT | Header.Payload.Signature、iss/aud/exp/sub/scope |
| 资源服务器 | 验签、校验声明、映射权限 |
| 工程实践 | 密钥管理、轮换、短令牌、刷新、撤销与审计 |

核心判断：**OAuth2 解决授权，JWT 只是令牌格式；不要自己发明加密令牌，也不要信任未校验的 JWT 内容。**

### 1.2 核心概念

| 概念 | 说明 |
|---|---|
| Access Token | 访问资源令牌，短暂有效，放在 Authorization Header |
| Refresh Token | 用于获取新访问令牌，长期保存，必须安全存储 |
| Authorization Code | 授权码，配合 PKCE 防止拦截 |
| Scope / Authorities | 权限范围，决定接口能否访问 |
| Client Credentials | 服务间无用户场景的认证 |
| JWK Set | 公钥集合，资源服务器用于验签与轮换 |

## 二、环境配置

```xml
<dependency>
  <groupId>org.springframework.boot</groupId>
  <artifactId>spring-boot-starter-oauth2-resource-server</artifactId>
</dependency>
<dependency>
  <groupId>org.springframework.boot</groupId>
  <artifactId>spring-boot-starter-security</artifactId>
</dependency>
```

```yaml
spring:
  security:
    oauth2:
      resourceserver:
        jwt:
          issuer-uri: https://auth.example.com     # 自动获取 OIDC 配置与 JWK Set
```

## 三、快速开始

### 3.1 授权码 + PKCE 流程

![OAuth2 授权码流程](./assets/06-OAuth2与JWT认证授权/02-授权码流程.svg)

1. 客户端生成 `code_verifier` 与 `code_challenge`；
2. 浏览器跳转授权服务器，携带 `client_id`、`redirect_uri`、`scope`、`code_challenge`；
3. 用户登录并同意授权，授权服务器回调 `code`；
4. 客户端用 `code` + `code_verifier` 换取 access_token 与 refresh_token；
5. 客户端携带 `Authorization: Bearer <token>` 访问资源服务器；
6. 资源服务器通过 JWK 验签并检查 `exp`、`iss`、`aud`、`scope`。

### 3.2 资源服务器配置

```java
@Configuration
@EnableWebSecurity
public class ResourceServerConfig {
    @Bean
    public SecurityFilterChain securityFilterChain(HttpSecurity http) throws Exception {
        http
            .authorizeHttpRequests(auth -> auth
                .requestMatchers("/api/public/**").permitAll()
                .requestMatchers("/api/orders/**").hasAuthority("SCOPE_order:read")
                .anyRequest().authenticated()
            )
            .oauth2ResourceServer(oauth2 -> oauth2.jwt(jwt -> jwt
                .jwtAuthenticationConverter(jwtConverter())     // scope 映射为权限
            ));
        return http.build();
    }

    private JwtAuthenticationConverter jwtConverter() {
        JwtAuthenticationConverter converter = new JwtAuthenticationConverter();
        converter.setJwtGrantedAuthoritiesConverter(jwt -> {
            List<String> scopes = jwt.getClaimAsStringList("scope");
            return scopes == null ? List.of() : scopes.stream()
                    .map(s -> new SimpleGrantedAuthority("SCOPE_" + s)).toList();
        });
        return converter;
    }
}
```

### 3.3 JWT 结构与校验

```json
{
  "iss": "https://auth.example.com",
  "sub": "user-1001",
  "aud": "order-api",
  "exp": 1790000000,
  "iat": 1789996400,
  "scope": "openid order:read"
}
```

**JWT 不是加密，只是签名或加密格式；Payload 可被 Base64 解码，禁止放入密码、身份证等敏感信息。**

校验清单：

- 校验签名算法与密钥，拒绝 `none` 或客户端指定算法；
- 校验 `exp`、`nbf`、`iss`、`aud`；
- 校验 `scope` 或权限声明；
- 令牌从 `Authorization: Bearer` 获取，不放在 URL；
- 密钥轮换通过 JWK `kid` 支持新旧公钥并行。

## 四、核心知识

### 4.1 授权模式选择

| 模式 | 适用 | 注意 |
|---|---|---|
| 授权码 + PKCE | 浏览器/移动/桌面应用 | 公开客户端必须 PKCE |
| 客户端凭证 | 服务间调用 | 无用户上下文，不用于代表用户 |
| 密码模式 | 已废弃，仅遗留兼容 | 不用于新系统 |
| 隐式模式 | 已废弃 | 令牌暴露在 URL |

### 4.2 令牌生命周期

![令牌签发刷新与撤销](./assets/06-OAuth2与JWT认证授权/03-令牌生命周期.svg)

- Access Token 短有效期（如 5–15 分钟），Refresh Token 长有效期并绑定设备；
- 刷新时检查 Refresh Token 是否被撤销、是否重放；
- 注销/改密时撤销 Refresh Token 并维护黑名单或使用短期令牌等待过期；
- 客户端安全存储令牌：Web 使用 HttpOnly Cookie + CSRF 或 BFF；移动端使用安全存储；
- 服务端不记录完整 Token 日志。

### 4.3 权限模型

- `scope` 表示客户端被授予的能力范围；
- 服务内部权限映射到角色/权限，避免直接信任客户端传入的角色头；
- 资源服务器校验令牌后仍要做数据权限（只能访问自己的订单）；
- 管理接口与普通接口使用不同 audience/scope。

### 4.4 服务间认证

- 服务间使用客户端凭证获取 token，携带 `client_id` 与 `client_secret`（通过密钥管理注入）；
- 内部调用链路传递用户令牌时限制受众范围，避免 Token 被下游滥用；
- 网关与微服务之间可使用 mTLS 或内部签名 Header + 来源校验；
- 第三方回调校验签名/时间戳/重放。

## 五、生产实践

### 5.1 常见问题排查

| 现象 | 原因 | 首查 | 处理 |
|---|---|---|---|
| 401 无效令牌 | 签名密钥不匹配、issuer/aud 不匹配、过期 | JWT 解码与日志 | 核对配置与时钟 |
| 403 权限不足 | scope 未映射或角色缺失 | Token claims | 修改转换器与授权规则 |
| 登录跳转失败 | redirect_uri 未注册、PKCE 校验失败 | 授权服务器日志 | 注册回调地址与 verifier |
| CORS 失败 | 前端直连资源服务器未配 CORS | 浏览器 Network | 通过 BFF/网关代理并配置 CORS |
| 刷新令牌失效 | 被撤销、过期或重放检测 | 授权服务器日志 | 重新登录并排查存储 |
| Token 泄露 | 写入 URL/日志/前端本地存储 | 日志与代码 | 清理并改用安全存储 |

### 5.2 检查清单

- [ ] 公开客户端使用授权码 + PKCE；
- [ ] 校验签名、iss、aud、exp、nbf；
- [ ] 令牌短有效期 + 刷新 + 撤销机制；
- [ ] 不把敏感信息放 JWT；不在 URL/日志暴露令牌；
- [ ] 权限映射与数据权限分层；
- [ ] JWK 密钥可轮换；
- [ ] 服务间认证凭证走密钥管理。

## 六、最佳实践案例：订单系统统一认证

![订单系统统一认证案例](./assets/06-OAuth2与JWT认证授权/04-案例统一认证.svg)

```text
浏览器 → 授权服务器（OIDC 登录，授权码 + PKCE）
       → access_token(scope: order:read order:write) + refresh_token(HttpOnly Cookie)
API 网关 → 资源服务器验签 → 转发用户身份与 traceId → 订单服务
订单服务 → scope 授权 + 数据权限：只能访问当前用户订单
```

**结论**：OAuth2 与 JWT 的核心是正确划分授权服务器、客户端与资源服务器职责。规范模式、严格校验、短令牌与密钥轮换，才能既实现统一认证又不引入安全漏洞。
