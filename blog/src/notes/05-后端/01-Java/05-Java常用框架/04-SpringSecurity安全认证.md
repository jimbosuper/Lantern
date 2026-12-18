---
title: "SpringSecurity安全认证"
category: "05-后端"
---

# SpringSecurity安全认证

> 本篇介绍 Spring Security 6 的认证、授权、会话与 JWT 无状态配置、方法级权限与安全头，覆盖从默认登录到生产安全链路的完整流程。
>
> 学习后能独立配置安全过滤器链，实现登录认证与接口权限控制，排查 401/403、CSRF 与跨域问题。

## 一、概述

Spring Security 是基于过滤器链的安全框架，负责认证（你是谁）、授权（你能做什么）、会话/令牌、密码编码与常见 Web 安全防护。

![Spring Security 技术全景](./assets/04-SpringSecurity安全认证/01-技术全景.svg)

| 范围 | 内容 |
|---|---|
| 认证 | 用户名密码、表单登录、JWT、OAuth2 Resource Server |
| 授权 | URL 规则、方法级 `@PreAuthorize`、角色与权限 |
| 会话 | 有状态 Session 或无状态 JWT |
| 防护 | CSRF、CORS、安全响应头、密码编码 |
| 工程实践 | 密码策略、最小权限、审计日志、密钥轮换 |

核心判断：**认证和授权必须在服务端完成；前端隐藏按钮只是体验，不能作为安全边界。**

### 1.2 核心概念

| 概念 | 说明 |
|---|---|
| `Authentication` | 当前认证信息（主体、权限、凭证） |
| `SecurityContext` | 当前线程的安全上下文，`SecurityContextHolder` 持有 |
| `AuthenticationManager` | 认证入口，找到 `AuthenticationProvider` 验证凭证 |
| `UserDetailsService` | 加载用户信息与权限 |
| `PasswordEncoder` | 密码编码器，默认 BCrypt |
| `SecurityFilterChain` | Servlet 过滤器安全链，匹配 URL 与规则 |

## 二、环境配置

```xml
<dependency>
  <groupId>org.springframework.boot</groupId>
  <artifactId>spring-boot-starter-security</artifactId>
</dependency>
<dependency>
  <groupId>org.springframework.boot</groupId>
  <artifactId>spring-boot-starter-oauth2-resource-server</artifactId>
</dependency>
<dependency>
  <groupId>org.springframework.boot</groupId>
  <artifactId>spring-boot-starter-validation</artifactId>
</dependency>
```

## 三、快速开始

```java
@Configuration
@EnableWebSecurity
public class SecurityConfig {
    @Bean
    public SecurityFilterChain securityFilterChain(HttpSecurity http) throws Exception {
        http
            .csrf(csrf -> csrf.disable())                    // 纯 JWT API 可关闭；Cookie 会话必须启用 CSRF
            .cors(Customizer.withDefaults())                 // 复用 CorsConfigurationSource
            .authorizeHttpRequests(auth -> auth
                .requestMatchers("/api/public/**", "/actuator/health").permitAll()
                .requestMatchers("/api/admin/**").hasRole("ADMIN")
                .anyRequest().authenticated()
            )
            .httpBasic(Customizer.withDefaults());            // 演示；生产使用 JWT 或表单登录
        return http.build();
    }

    @Bean
    public PasswordEncoder passwordEncoder() {
        return new BCryptPasswordEncoder();                  // 密码只存哈希，使用强编码器
    }
}
```

## 四、核心知识

### 4.1 过滤器链与安全流程

![Spring Security 过滤器链](./assets/04-SpringSecurity安全认证/02-过滤器链.svg)

请求 → `SecurityFilterChain` 中多个过滤器（CORS、CSRF、认证、会话、异常翻译）→ 授权过滤器检查当前用户权限 → Controller → `@PreAuthorize` 方法级检查 → 响应。

### 4.2 认证实现

```java
@Configuration
public class UserConfig {
    @Bean
    public UserDetailsService userDetailsService(UserRepository repository, PasswordEncoder encoder) {
        return username -> {
            UserEntity user = repository.findByUsername(username)
                    .orElseThrow(() -> new UsernameNotFoundException("用户不存在"));
            return org.springframework.security.core.userdetails.User
                    .withUsername(user.getUsername())
                    .password(user.getPasswordHash())        // 数据库中存 BCrypt 哈希
                    .roles(user.getRoles().toArray(String[]::new))
                    .build();
        };
    }

    @Bean
    public AuthenticationManager authenticationManager(AuthenticationConfiguration config)
            throws Exception {
        return config.getAuthenticationManager();
    }
}
```

登录失败与成功处理：

- 不向前端暴露“用户不存在”与“密码错误”的差别，统一为认证失败；
- 登录失败计数与限速防暴力破解；
- 记录登录审计日志（成功/失败、IP、时间），不打印密码；
- 密码最少长度、复杂度与泄露密码字典检查。

### 4.3 授权：URL 与方法级

![认证与授权链路](./assets/04-SpringSecurity安全认证/03-认证与授权.svg)

```java
@RestController
@RequestMapping("/api/orders")
public class OrderController {
    @GetMapping("/{id}")
    @PreAuthorize("hasAuthority('order:read') or #id == authentication.name")
    public OrderResponse get(@PathVariable String id) {
        return orderService.get(id);
    }

    @PostMapping("/{id}/refund")
    @PreAuthorize("hasAuthority('order:refund')")
    public void refund(@PathVariable String id) {
        orderService.refund(id);
    }
}
```

- 角色 `hasRole('ADMIN')` 实际检查 `ROLE_ADMIN`，权限 `hasAuthority('order:read')` 按细粒度控制；
- URL 规则与方法级注解结合：控制入口可达与方法可执行；
- 默认拒绝：只放行明确公开的路径；
- 数据权限（只能看自己部门数据）在 Service/Repository 层加条件，不只靠 URL 权限。

### 4.4 JWT 无状态认证

```java
@Configuration
@EnableWebSecurity
public class JwtSecurityConfig {
    @Bean
    public SecurityFilterChain filterChain(HttpSecurity http, JwtDecoder jwtDecoder) throws Exception {
        http
            .csrf(csrf -> csrf.disable())
            .sessionManagement(session -> session.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
            .authorizeHttpRequests(auth -> auth
                .requestMatchers("/api/public/**").permitAll()
                .anyRequest().authenticated()
            )
            .oauth2ResourceServer(oauth2 -> oauth2.jwt(Customizer.withDefaults()));
        return http.build();
    }
}
```

JWT 要点：

- 签名密钥从环境变量/KMS 注入，长度与轮换策略明确；
- 校验 `iss`、`aud`、`exp`、签名算法，不接受 `none`；
- 短过期时间 + 刷新令牌，令牌撤销/黑名单方案按需设计；
- 不在 URL 查询参数传递 Token，不记录到日志；
- JWT 只存必要声明，不放敏感个人信息。

### 4.5 CSRF、CORS 与安全头

| 机制 | 适用 | 配置要点 |
|---|---|---|
| CSRF | Cookie/Session 认证 | 启用 token 或 SameSite Cookie |
| CORS | 浏览器跨域 | 明确允许的来源、方法与 Header，不使用 `*` 配 credentials |
| 安全头 | 所有 Web | `X-Content-Type-Options`、`X-Frame-Options`、HSTS 等 |
| 密码编码 | 所有认证 | BCrypt/Argon2，不存明文或可逆加密 |

## 五、生产实践

### 5.1 常见问题排查

| 现象 | 原因 | 首查 | 处理 |
|---|---|---|---|
| 所有接口 401 | JWT 解析失败或未携带 Authorization | 请求头/日志 | 检查 Token 与签名配置 |
| 登录后 403 | 权限不足或 CSRF 失败 | 异常日志 | 补权限，检查 CSRF Token |
| CORS 预检 401/403 | OPTIONS 未放行或安全链顺序错误 | 浏览器 Network | 配置 CORS 与 permit OPTIONS |
| 静态资源被拦截 | 路径未放行 | Security 规则 | 放行静态资源或调整匹配 |
| 密码登录异常 | 密码编码器不一致 | 配置类 | 统一 PasswordEncoder Bean |
| JWT 永不过期 | 未设置过期时间 | Token 解析 | 设短有效期并实现刷新 |

### 5.2 检查清单

- [ ] 默认拒绝，只放行必要公共路径；
- [ ] 密码使用强哈希，HTTPS 传输；
- [ ] JWT 校验签名、issuer、audience、exp；
- [ ] 敏感操作有细粒度权限与审计；
- [ ] Cookie 认证启用 CSRF 防护，JWT 纯 API 明确关闭理由；
- [ ] CORS 来源白名单；
- [ ] 401 与 403 区分清晰，错误不泄露内部信息。

## 六、最佳实践案例：订单接口权限设计

![案例权限校验流程](./assets/04-SpringSecurity安全认证/04-案例权限流程.svg)

```text
公开接口：GET /api/public/health
登录：POST /api/auth/login  → 返回短时 accessToken
查询订单：GET /api/orders/{id} → 需要 order:read 且只能查看本人或管理员
退款：POST /api/orders/{id}/refund → 需要 order:refund 权限
```

验证：

```bash
curl -i http://localhost:8080/api/orders/ORD-1                    # 401 未认证
curl -H "Authorization: Bearer <token>" http://localhost:8080/api/orders/ORD-1  # 200 或 403
```

**结论**：Spring Security 的核心是清晰的认证、授权与请求过滤链。最小权限、强密码、正确令牌校验与统一错误处理是安全底线，生产还必须有审计与监控。
