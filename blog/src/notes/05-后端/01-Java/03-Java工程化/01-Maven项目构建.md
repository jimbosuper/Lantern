---
title: "Maven项目构建"
category: "05-后端"
---

# Maven项目构建

> 本篇介绍 Maven 坐标、POM 依赖管理、生命周期、插件与多模块构建，覆盖从创建项目到可发布制品的完整流程。
>
> 学习后能独立编写可维护的 pom.xml，管理依赖冲突与版本，执行构建测试打包，并配置多模块项目。

## 一、概述

Maven 是基于 POM 的 Java 项目构建与依赖管理工具：统一目录结构，通过坐标管理依赖，通过生命周期与插件完成编译、测试、打包、发布。

![Maven 技术全景](./assets/01-Maven项目构建/01-Maven技术全景.svg)

| 范围 | 内容 | 本篇位置 |
|---|---|---|
| 项目模型 | 坐标、目录结构、POM 继承、多模块 | 1～4.1 |
| 依赖管理 | 作用域、传递依赖、冲突、BOM | 4.2 |
| 构建生命周期 | validate → compile → test → package → verify → install/deploy | 4.3 |
| 插件与配置 | 编译器、Surefire、Spring Boot、Profile | 4.4 |
| 工程实践 | 版本锁定、CI 缓存、私服、安全扫描 | 第 5 章 |

核心判断：**pom.xml 是项目构建契约，依赖版本、编译参数、测试与打包行为都应显式可复现。**

### 1.2 核心概念

| 概念 | 说明 |
|---|---|
| 坐标 | `groupId:artifactId:version`（+ `packaging`）唯一标识制品 |
| 本地仓库 | 用户目录下的 `.m2/repository` 缓存 |
| 远程仓库 | 中央仓库或公司私服 |
| 依赖作用域 | `compile`、`provided`、`runtime`、`test`、`import` |
| 生命周期 | 一系列阶段组成，执行后面的阶段会依次执行前面阶段 |
| 插件 Goal | 实际执行任务，如编译、测试、打包、复制资源 |

> 边界：本篇以 Maven 3.9+ 与 JDK 21 为准；Gradle 机制不同，属于独立主题。

## 二、环境配置

```bash
# 检查 Maven 与 JDK
mvn -version
javac -version

# 创建标准项目骨架（可选，也可由 Spring Initializr 生成）
mvn archetype:generate -DgroupId=com.example \
  -DartifactId=order-api -DarchetypeArtifactId=maven-archetype-quickstart

# 查看全局与用户 Settings
mvn help:effective-settings
```

镜像与私服配置在 `~/.m2/settings.xml` 中设置 mirror 与认证信息，密钥不写入项目 pom。

## 三、快速开始

### 3.1 最小 pom.xml

```xml
<project xmlns="http://maven.apache.org/POM/4.0.0"
         xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
         xsi:schemaLocation="http://maven.apache.org/POM/4.0.0
                             https://maven.apache.org/xsd/maven-4.0.0.xsd">
  <modelVersion>4.0.0</modelVersion>

  <groupId>com.example</groupId>                   <!-- 组织或业务线 -->
  <artifactId>order-api</artifactId>               <!-- 项目唯一名 -->
  <version>1.0.0-SNAPSHOT</version>                <!-- 快照版本，发布时改正式版本 -->
  <packaging>jar</packaging>                       <!-- 制品类型：jar / pom / war -->

  <properties>
    <maven.compiler.release>21</maven.compiler.release>  <!-- 编译目标与 JDK 21 一致 -->
    <project.build.sourceEncoding>UTF-8</project.build.sourceEncoding>
  </properties>

  <dependencies>
    <dependency>
      <groupId>org.junit.jupiter</groupId>
      <artifactId>junit-jupiter</artifactId>
      <version>5.10.2</version>
      <scope>test</scope>                          <!-- 仅测试类路径可见 -->
    </dependency>
  </dependencies>
</project>
```

### 3.2 常用命令

```bash
mvn clean compile        # 清理并编译主代码
mvn test                 # 编译并运行单元测试
mvn package              # 打包，产物在 target/ 下
mvn verify               # 集成测试与验证
mvn install              # 安装到本地仓库，供其他模块使用
mvn dependency:tree      # 查看依赖树，排查冲突
```

## 四、核心知识

### 4.1 标准目录与多模块

```text
order-platform/
├── pom.xml                         # 父 POM：统一依赖版本、插件、模块清单
├── order-api/
│   ├── pom.xml
│   └── src/main/java/...
└── order-service/
    ├── pom.xml
    └── src/main/java/...
```

标准单模块目录：

```text
order-api/
├── pom.xml
├── src/main/java/          # Java 主代码
├── src/main/resources/     # 配置文件
├── src/test/java/          # 测试代码
└── target/                 # 构建输出（不提交 Git）
```

父 POM 中 `<modules>` 声明子模块，`<dependencyManagement>` 统一版本；子模块使用 `<parent>` 继承。

### 4.2 依赖作用域与冲突

![依赖作用域与传递依赖](./assets/01-Maven项目构建/03-依赖作用域与冲突.svg)

| 作用域 | 编译 | 测试 | 运行 | 打包 | 典型用途 |
|---|---|---|---|---|---|
| `compile` | 是 | 是 | 是 | 是 | 业务库（Jackson、Spring） |
| `provided` | 是 | 是 | 否 | 否 | Servlet API、Lombok |
| `runtime` | 否 | 是 | 是 | 是 | JDBC 驱动 |
| `test` | 否 | 是 | 否 | 否 | JUnit、Mockito |
| `system` | 是 | 是 | 是 | 是 | 不推荐，避免使用 |
| `import` | — | — | — | — | BOM 版本导入，仅用于 dependencyManagement |

依赖冲突规则：

- Maven 采用“最短路径优先”和“先声明优先”，不同版本可能覆盖；
- 用 `mvn dependency:tree -Dverbose` 查看冲突来源；
- 用 `<exclusions>` 排除不必要的传递依赖；
- 统一版本放在父 POM 的 `<dependencyManagement>` 或导入 BOM：

```xml
<dependencyManagement>
  <dependencies>
    <dependency>
      <groupId>org.springframework.boot</groupId>
      <artifactId>spring-boot-dependencies</artifactId>
      <version>3.5.0</version>
      <type>pom</type>
      <scope>import</scope>                       <!-- 导入 BOM 统一版本 -->
    </dependency>
  </dependencies>
</dependencyManagement>
```

### 4.3 生命周期与插件

![Maven 生命周期与仓储流转](./assets/01-Maven项目构建/02-生命周期与仓储.svg)

- `clean`：删除 `target/`；
- `validate` → `compile` → `test` → `package` → `verify` → `install` → `deploy`；
- `install` 把制品安装到本地仓库；`deploy` 推送到远程仓库/私服；
- 插件绑定到阶段执行，例如 `maven-compiler-plugin` 绑定 `compile`，`maven-surefire-plugin` 绑定 `test`，`spring-boot-maven-plugin` 绑定 `repackage`。

常用构建配置：

```xml
<build>
  <plugins>
    <plugin>
      <groupId>org.apache.maven.plugins</groupId>
      <artifactId>maven-compiler-plugin</artifactId>
      <version>3.13.0</version>
      <configuration>
        <release>21</release>                       <!-- 明确字节码与 API 目标 -->
      </configuration>
    </plugin>
    <plugin>
      <groupId>org.apache.maven.plugins</groupId>
      <artifactId>maven-surefire-plugin</artifactId>
      <version>3.2.5</version>
    </plugin>
  </plugins>
</build>
```

### 4.4 Profile 与属性

```xml
<profiles>
  <profile>
    <id>prod</id>
    <properties>
      <env>prod</env>
    </properties>
  </profile>
</profiles>
```

```bash
mvn -Pprod package      # 激活 prod profile
mvn package -DskipTests # 跳过测试，仅用于明确不跑测试的场景
```

- 敏感配置通过环境变量或配置中心注入，不写进 pom；
- 版本号统一在属性中管理，避免多处硬编码；
- 不同环境优先用运行时配置和配置中心，不靠构建 profile 打包不同代码。

## 五、生产实践

### 5.1 常见问题排查

| 现象 | 原因 | 首查 | 处理 |
|---|---|---|---|
| `Could not resolve dependencies` | 仓库不可达、坐标错误、私服认证 | 错误坐标与网络 | 检查 settings 与依赖版本 |
| 依赖冲突导致运行报错 | 传递依赖版本不一致 | `dependency:tree` | `exclusions` 或 `dependencyManagement` 对齐 |
| 编译报 class 版本错误 | JDK 与 `release` 不匹配 | `mvn -version` | 统一 JDK 21 与 `maven.compiler.release` |
| 测试不执行 | 测试类命名/插件配置问题 | surefire 输出 | 类名以 `Test`/`Tests` 结尾或配置 includes |
| 构建慢 | 每次重新下载依赖 | 本地仓库/私服 | 配置镜像、CI 缓存 `.m2` |
| 打出的 jar 很小不能运行 | 没有打包依赖或主类 | `jar tf` 与插件配置 | 使用 `spring-boot-maven-plugin` 或 assembly/shade |

### 5.2 构建规范检查清单

- [ ] 依赖版本锁定，使用 BOM 或父 POM 管理；
- [ ] 不给 `system` 作用域依赖；
- [ ] 不把密钥、Token 写入 pom 或 settings 仓库副本；
- [ ] 构建目标与 CI JDK 一致；
- [ ] 测试随构建执行，不默认长期跳过；
- [ ] 构建产物版本可追溯，发布版本不使用 `SNAPSHOT`；
- [ ] 私服仓库与镜像配置通过 settings/CI 管理。

## 六、最佳实践案例：多模块订单平台构建

### 6.1 背景与目标

订单平台拆分为 `order-common`（公共模型与工具）和 `order-api`（应用服务）两个模块，需要统一 Java 21 编译、JUnit 5 测试、版本管理与可重复构建。

### 6.2 结构

![多模块 Maven 构建流程](./assets/01-Maven项目构建/04-案例多模块构建.svg)

```text
order-platform/
├── pom.xml                     # 父 POM：properties、dependencyManagement、modules
├── order-common/
│   ├── pom.xml
│   └── src/main/java/...
└── order-api/
    ├── pom.xml                 # 依赖 order-common
    └── src/main/java/...
```

### 6.3 关键配置

```xml
<!-- 父 POM 片段 -->
<modules>
  <module>order-common</module>
  <module>order-api</module>
</modules>
<properties>
  <maven.compiler.release>21</maven.compiler.release>
  <project.build.sourceEncoding>UTF-8</project.build.sourceEncoding>
  <spring.boot.version>3.5.0</spring.boot.version>
</properties>
```

```xml
<!-- order-api/pom.xml 依赖公共模块 -->
<dependency>
  <groupId>com.example</groupId>
  <artifactId>order-common</artifactId>
  <version>${project.version}</version>          <!-- 继承父项目版本，保持一致 -->
</dependency>
```

### 6.4 构建与验证

```bash
# 在父项目根目录执行：一次性构建全部模块
mvn clean verify

# 只构建 order-api 及其依赖模块
mvn -pl order-api -am clean package

# 查看依赖树并检查冲突
mvn dependency:tree -Dincludes=com.fasterxml.jackson.core
```

结果：

- 子模块版本统一由父 POM 控制，避免版本不一致；
- 公共模块被正确安装到本地仓库并在 CI 中复用；
- `mvn clean verify` 通过后再发布制品。

**结论**：Maven 工程的核心是让依赖、版本与构建步骤可复现。通过父 POM、BOM、明确插件版本和有界依赖树，可以避免大多数“本机能构建、流水线失败”的问题。
