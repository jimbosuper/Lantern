---
title: "GitLab CI持续集成流水线"
category: "07-运维"
---

# GitLab CI持续集成流水线

> 这篇从 GitLab CI 的定位与边界讲起，经过 Runner 注册与 executor 选型、流水线语法、变量与 Secrets、触发控制、缓存与测试报告、docker:dind 镜像构建、环境与回滚、模板复用、质量门禁，落到排障手册和订单服务的完整案例。

> 学完能在 GitLab 一体化仓库里独立搭出“MR 跑单测与接口测试、main 构建并推送带 SHA 镜像”的流水线，并按现象定位 Runner、dind、缓存、制品与权限故障。

## 一、定位与边界

![GitLab CI持续集成流水线技术全景](./assets/03-GitLab%20CI持续集成流水线/01-技术全景.svg)

### 1.1 核心判断

GitLab CI 的价值不在“能跑脚本”，而在它和仓库、Merge Request、Container Registry、Environments 共用一套权限与事件模型：同一个平台完成验证、出镜像、记录部署，审计链不用跨系统拼。判断是否选它，看三条：

- 代码主阵地是否就是 GitLab：MR 是协作入口，门禁、测试报告、覆盖率标注、镜像库都在项目里；
- 是否接受“配置即 YAML”：`.gitlab-ci.yml` 跟代码走，模板与组件能集中治理，复杂编排仍受 YAML 表达力约束；
- 是否有人维护 Runner：SaaS 托管 Runner 起步最快，自建 Runner 则升级、缓存存储、特权容器与磁盘清理都归自己。

CI 的产出边界是“经过验证的不可变制品”。`environment` 能记录部署，但生产集群的期望状态应由 GitOps 控制器收敛；把 `kubectl apply` 长期写进 CI 只适合 review app 或过渡期方案。

### 1.2 与 GitHub Actions、Jenkins 的差异

| 维度 | GitLab CI | GitHub Actions | Jenkins |
|---|---|---|---|
| 定义位置 | 仓库根 `.gitlab-ci.yml`，可 `include` 拆分 | `.github/workflows/*.yml` | `Jenkinsfile` 或自由式任务 |
| 调度与执行 | GitLab 调度，GitLab Runner 执行 | GitHub 调度，Runner 执行 | 控制器调度，agent 执行 |
| 复用单元 | `extends`、模板、CI/CD Components | Reusable Workflow、Composite Action | Shared Library、插件 |
| MR/PR 门禁 | 勾选 Pipelines must succeed | 分支保护 + required checks | 插件与外部脚本拼装 |
| 内置制品库 | Container Registry、Package Registry | GHCR、Packages | 无，接 Nexus/Harbor |
| 运维重心 | Runner 与缓存对象存储 | Runner 与 Action 供应链 | 控制器、插件、agent、磁盘 |

GitLab 的优势是“一体化”：`CI_REGISTRY_*` 由平台注入，MR 直接显示流水线、测试与覆盖率，Environments 保存部署历史；代价是绑定 GitLab。代码主阵地在 GitHub 或 Bitbucket 时，单独搭 GitLab 跑 CI 通常得不偿失。

### 1.3 版本基线与不适用场景

> 版本基线（2026-11）：GitLab 18.8+/19.x（Self-Managed 或 GitLab.com SaaS），GitLab Runner 与 GitLab 同代且最多落后一个小版本；`glab` 1.5x；Docker Engine 29.x、`docker:29-cli` 与 `docker:29-dind`；JDK 21（Temurin）、Maven 3.9、Spring Boot 3.5。示例 Runner 主机为 Ubuntu 24.04。

> 边界：GitLab CI 不适合做跨平台编排中心。同时调度 Windows、macOS、Linux 裸机和大量人工审批的遗留流程，Jenkins 插件生态更灵活；组织已以 GitHub 为中心时，新项目按仓库归属二选一，不要为了某个功能搭第二套 SCM。

## 二、Runner 安装、注册与最小流水线

### 2.1 安装 GitLab Runner

Runner 是执行 job 的进程，装在独立虚拟机、物理机或 Kubernetes 中；不要和 GitLab 主服务挤在同一台生产机，构建占满 CPU、内存或磁盘会拖垮 GitLab。

```bash
# 文件：终端（Ubuntu 24.04 Runner 主机，需 sudo）
curl -L "https://packages.gitlab.com/install/repositories/runner/gitlab-runner/script.deb.sh" | sudo bash
sudo apt-get install -y gitlab-runner
gitlab-runner --version && gitlab-runner status
```

预期输出（示例）：

```text
Version:      18.8.0
gitlab-runner: Service is running
```

### 2.2 注册 Runner 与 tag 路由

GitLab 15.10 起使用 Runner 认证令牌（`glrt-` 开头），旧的注册令牌已淘汰。Runner 按归属分实例级（shared，所有项目可用）、组级、项目级三种；在 Admin Area、组 Settings → CI/CD → Runners、项目 Settings → CI/CD → Runners 创建 Runner，勾选标签、是否接收未打标签 job、是否锁定到当前项目，再把认证令牌放进环境变量注入，不写进 shell 历史。

```bash
# 文件：终端（Runner 主机，令牌来自密码管理器注入的环境变量）
sudo --preserve-env=RUNNER_AUTH_TOKEN gitlab-runner register \
  --non-interactive --url "https://gitlab.example.com" --token "$RUNNER_AUTH_TOKEN" \
  --executor "docker" --docker-image "maven:3.9-eclipse-temurin-21" \
  --description "docker-builder-01" --tag-list "docker,linux" \
  --run-untagged="false" --locked="true" --docker-privileged="false"
sudo gitlab-runner verify
```

预期输出（示例）：

```text
Verifying runner... is alive                        runner=glrt-xxxx
```

tag 路由是“子集匹配”：job 的每个 `tags` 都必须出现在某个在线 Runner 的标签集合里；没写 `tags` 的 job 只能落到允许“运行未打标签 job”的 Runner。用标签把普通构建、特权 dind 构建、Kubernetes 构建隔离，别让所有 job 都能落进 `privileged = true` 的 Runner。

| 标签示例 | 路由到的 Runner | 用途 |
|---|---|---|
| `docker` | 普通 `docker` executor | Maven 构建、单测、接口测试 |
| `docker-dind` | 专用 `docker` executor，`privileged = true` | 镜像构建，仅允许受保护分支 |
| `k8s` | `kubernetes` executor | 弹性并发、Pod 级资源限制 |

### 2.3 executor 选型：shell、docker、kubernetes

| executor | 隔离方式 | 适合 | 风险与限制 |
|---|---|---|---|
| shell | 直接跑在 Runner 主机 | 内网固定工具链、遗留构建 | 污染宿主机，无法多版本隔离 |
| docker | 每个 job 一个容器，services 同网络 | Java/Node 构建、镜像构建 | dind 需特权，缓存卷与 daemon 要维护 |
| kubernetes | 每个 job 一个 Pod | 已运行 K8s、弹性并发 | 要配 ServiceAccount、RBAC、资源限制 |

主力选 `docker`：普通 job 用 Maven 镜像隔离，镜像构建 job 路由到专用特权 dind Runner。`config.toml` 是 Runner 配置真相源；认证令牌由 register 写入，不要复制到仓库、工单或聊天记录。

```toml
# 文件：/etc/gitlab-runner/config.toml（Runner 主机，节选）
concurrent = 4
check_interval = 3
[[runners]]
  url = "https://gitlab.example.com"
  executor = "docker"
  [runners.docker]
    image = "maven:3.9-eclipse-temurin-21"
    privileged = true
    pull_policy = "if-not-present"
```

> 边界：`privileged = true` 等于把宿主机内核能力交给 job 容器，恶意脚本可逃逸或篡改 Runner 主机。该 Runner 只跑受保护分支、受信任项目的镜像构建 job，必须项目级锁定或专用，不能进共享池；更安全的方向是 rootless BuildKit，但 2026 年多数团队仍以“专用特权 dind + 网络与项目隔离”落地。

### 2.4 最小 `.gitlab-ci.yml` 与本地验证

最小流水线只做一件事：用 Maven 镜像跑单测。`tags` 必须匹配在线的非特权 Runner；开发机先 `glab auth login --hostname gitlab.example.com`。

```yaml
# 文件：.gitlab-ci.yml
stages: [test]
unit-test:
  stage: test
  image: maven:3.9-eclipse-temurin-21
  tags: [docker]
  script:
    - java -version
    - mvn -B -ntp test
```

```bash
# 文件：终端（仓库根目录）
glab ci lint && git add .gitlab-ci.yml && git commit -m "ci: add minimal gitlab pipeline" && git push origin main
glab ci list
```

预期输出（示例）：

```text
✓ CI/CD configuration is valid
ID    STATUS  REF   SHA       NAME
4821  passed  main  a1b2c3d   ci: add minimal gitlab pipeline
```

`glab ci lint` 只检查 YAML 结构、关键字与 include 引用，不检查 Runner 是否存在、脚本是否失败。流水线没跑或一直 pending，先看 Runner 标签与在线状态，而不是反复改 YAML。

## 三、流水线语法与触发控制

### 3.1 stages、jobs 与 script 执行链

流水线由 `stages` 排序、`jobs` 承载、`script` 执行：同 stage 的 job 并行（受 Runner 并发上限约束），后一 stage 默认等前一 stage 全部成功；`needs` 可打破串行形成 DAG。

![stages、jobs 与 script 执行链](./assets/03-GitLab%20CI持续集成流水线/02-stages-jobs-与-script.svg)

默认 stage 为 `.pre → build → test → deploy → .post`，可自定义，建议保留 `test`、`package`、`deploy`。常用关键字：`stage`（默认 `test`）、`image`、`tags`、`rules`、`needs`、`artifacts`、`cache`、`environment`、`resource_group`、`timeout`、`retry`。`retry` 只重试基础设施错误，例如 `when: [runner_system_failure, stuck_or_timeout_failure]`，不要重试测试失败。

### 3.2 before_script 与 after_script 的边界

`before_script` 与 `script` 拼接在同一个 shell 上下文执行，前面 `export` 的变量后面能用；任一行非零退出会中止后续 `script`。`after_script` 在独立 shell 中执行，通常失败时也会运行，但拿不到前面 `export` 的 shell 变量。

```yaml
# 文件：.gitlab-ci.yml（执行顺序示例）
before_script:
  - export BUILD_TS="$(date -u +%Y%m%dT%H%M%SZ)" && printf '%s\n' "$BUILD_TS" > build.env
script:
  - test -s build.env && ./mvnw -B -ntp test
after_script:
  - echo "job=$CI_JOB_NAME status=$CI_JOB_STATUS build_ts=$(cat build.env 2>/dev/null || echo unknown)"
```

`after_script` 适合清理临时容器、打印 `$CI_JOB_STATUS`、释放 review 资源；不要拿它做质量门禁或上传关键制品。它的失败默认不改变 job 退出结果，Runner 失联或被强杀时也跑不到。

### 3.3 变量类型、Secrets 与 OIDC

变量分三类：YAML 公开变量、设置页 CI/CD variables、平台预定义变量（`CI_COMMIT_SHA`、`CI_PROJECT_DIR`、`CI_REGISTRY_*`、`CI_MERGE_REQUEST_IID` 等）。关键优先级：手动/触发流水线传入变量 → 项目变量 → 组变量 → 实例变量 → YAML job 变量 → YAML 全局变量。不要用 YAML 覆盖密钥。设置页 Settings → CI/CD → Variables 常用选项：

| 选项/类型 | 含义 | 使用场景 |
|---|---|---|
| Protected | 只在受保护分支或 tag 注入 | 生产 Harbor 密码、部署凭证 |
| Masked | 日志隐藏该值，需满足字符与长度规则 | 令牌、密码；不是加密，不能阻止外传 |
| File | 变量值是临时文件路径，job 结束删除 | kubeconfig、证书、Maven settings.xml |
| Environment scope | 只在指定环境生效 | staging 与 production 用不同凭证 |

> 边界：Masked 只减少日志意外打印，不能阻止恶意脚本外传；Protected 只覆盖受保护 ref。能修改 `.gitlab-ci.yml` 并在有密钥的 Runner 上跑 MR 的人，都可能外传变量。生产密钥只交给受保护分支或受保护环境，fork/外部贡献者的 MR 走无密钥 Runner。

私有 Maven 仓库的认证用 `File` 变量，脚本写 `./mvnw -s "$MAVEN_SETTINGS_XML" verify` 即可；`MAVEN_SETTINGS_XML` 是设置页里的 File 变量，不是 YAML 变量，缺失时路径为空会直接失败。`$CI_JOB_TOKEN` 是短生命周期令牌，只在允许访问的同实例项目间有效，不能拿来推 Harbor 或外部云；外部系统用受保护变量或 OIDC 换短期凭证：

```yaml
# 文件：.gitlab-ci.yml（OIDC 换 Vault 短期令牌）
exchange-vault-token:
  stage: deploy
  image: curlimages/curl:8.12.1
  tags: [docker]
  id_tokens:
    VAULT_ID_TOKEN:
      aud: "https://vault.example.com"
  script:
    - |
      RESP=$(printf '{"role":"orders-staging","jwt":"%s"}' "$VAULT_ID_TOKEN" | \
        curl -fsS -X POST --data-binary @- "https://vault.example.com/v1/auth/jwt/login")
      printf '%s' "$RESP" | grep -q '"client_token"' && echo "Vault OIDC exchange succeeded"
  rules: [{if: '$CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH'}]
```

OIDC 失败的三个高频原因：`aud` 与目标系统配置不一致、目标系统未信任 GitLab 实例 JWKS、目标角色不允许该分支或环境。不要为“先跑通”改回长期 AK/SK；把角色绑定受保护分支，令牌只在当前 job 生命周期有效。

### 3.4 rules、changes 与 merge_request_event

先用 `workflow: rules` 决定“什么时候生成流水线”，再用 job 的 `rules` 决定“生成哪些 job”。只放行 MR、默认分支和 tag，可同时消除分支流水线与 MR 流水线重复的问题：

```yaml
# 文件：.gitlab-ci.yml（workflow、去重与自动取消）
workflow:
  rules:
    - if: $CI_PIPELINE_SOURCE == "merge_request_event"
    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH
    - if: $CI_COMMIT_TAG
    - when: never
  auto_cancel: {on_new_commit: interruptible}
unit-test:
  stage: test
  interruptible: true
  script: ["./mvnw -B -ntp test"]
  rules: [{if: '$CI_PIPELINE_SOURCE == "merge_request_event"'},
          {if: '$CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH'}]
```

`rules` 按顺序求值，第一条命中即生效，末尾 `when: never` 兜底。常见条件：只在 MR 跑 `$CI_PIPELINE_SOURCE == "merge_request_event"`；只在默认分支跑 `$CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH`；tag 用 `$CI_COMMIT_TAG`；手动用 `when: manual`；路径过滤在同一规则里加 `changes: paths: ["docs/**", "README.md"]`。`rules:changes` 在 MR 流水线比较 MR 变更，在分支流水线比较上一次提交，可用 `compare_to: "refs/heads/main"` 指定基线，但定时或手动流水线无 push 事件时可能恒为真，必须配合 `if`。必过测试不要按路径跳过，否则“只改文档”的 MR 就有合法通道绕过测试；`changes` 只留给可选 job，例如只检查文档变更的 `docs-preview`，不要让它和门禁 job 共用规则。

### 3.5 only/except 迁移与重复流水线去重

`only/except` 仍能运行，但已不推荐，且不能和同一 job 的 `rules` 混用。迁移对照：`only: [main]` → `if: $CI_COMMIT_BRANCH == "main"`；`only: [merge_requests]` → `if: $CI_PIPELINE_SOURCE == "merge_request_event"`；`only: [tags]` → `if: $CI_COMMIT_TAG`；`only: [schedules]` → `if: $CI_PIPELINE_SOURCE == "schedule"`；`only: [web]` → `if: $CI_PIPELINE_SOURCE == "web"`；`except: [branches]` 改为明确列出允许来源再 `when: never`。

同一分支 push 同时触发 branch pipeline 和 MR pipeline，是 GitLab CI 最常见的“为什么跑了两遍”。根因不在 job，而在缺少 `workflow: rules`：分支流水线看到 branch push，MR 流水线看到 `merge_request_event`，两套 job 规则都命中。加上 3.4 的 `workflow` 后，MR 打开期间只保留 MR 流水线；合并到 main 后再由默认分支流水线出镜像。`auto_cancel.on_new_commit: interruptible` 让同一 ref 的新提交取消旧的、标记为可中断的 job，镜像与部署 job 要设 `interruptible: false`。

## 四、缓存、制品与测试报告

### 4.1 cache：依赖缓存

缓存的是“丢了还能重新下载”的依赖目录，不能替代制品。Maven 用项目内 `.m2/repository`，key 绑定 `pom.xml` 与 Maven Wrapper 属性，不把 `target/` 放进缓存：

```yaml
# 文件：.gitlab-ci.yml（Maven 缓存）
variables:
  MAVEN_CLI_OPTS: "-B -ntp -Dmaven.repo.local=.m2/repository"
default:
  cache:
    key: {files: [pom.xml, .mvn/wrapper/maven-wrapper.properties], prefix: "maven-21"}
    paths: [.m2/repository]
    policy: pull-push
unit-test:
  stage: test
  image: maven:3.9-eclipse-temurin-21
  tags: [docker]
  script: ["./mvnw $MAVEN_CLI_OPTS test"]
```

job 日志里命中时会出现 `Checking cache for maven-21-...` 与 `Successfully extracted cache`。缓存不命中的排查顺序：先看日志里 key 是否变化，再看是否同一台 Runner 的本地卷，最后看是否配置分布式缓存。Docker executor 默认缓存在 Runner 主机的 Docker 卷，其他 Runner 天然不共享；多 Runner 要配 S3/MinIO 等分布式缓存（`config.toml` 的 `[runners.cache]`）。如果并行 job 共用一个 key 且要避免互相覆盖上传，可把默认 `policy` 设为 `pull`，只在负责上传的 job 里写完整的 `cache` 块（重复 key 与 paths）并把 `policy` 改成 `pull-push`；job 级 `cache` 会整体覆盖 `default`，不能只写一行 `cache: {policy: pull-push}`。缓存可能被驱逐，构建必须保证“缓存为空也能成功”。

### 4.2 artifacts：跨 job 交付与保留策略

制品是流水线必须保留的产物：jar、测试报告、覆盖率 XML、镜像 digest 文件。路径相对 `$CI_PROJECT_DIR`，不是某个子目录的当前目录；默认 `when: on_success`，失败时不上传——最需要排查的失败构建反而丢报告。

```yaml
# 文件：.gitlab-ci.yml（api-test 的制品、JUnit、JaCoCo 覆盖率字段节选）
api-test:
  script: ["./mvnw -B -ntp verify -DskipUnitTests=true"]
  artifacts:
    when: always
    expire_in: 7 days
    paths: [target/orders.jar, target/failsafe-reports/, target/site/jacoco/]
    reports:
      junit: target/failsafe-reports/TEST-*.xml
      coverage_report: {coverage_format: jacoco, path: target/site/jacoco/jacoco.xml}
```

`reports` 里的文件被 GitLab 解析成结构化数据，`paths` 里的文件供下载。下游 job 用 `needs` 拉取制品时默认下载列表里所有 job 的 artifacts，可用 `needs: [{job: unit-test, artifacts: false}, {job: api-test, artifacts: true}]` 精确控制；镜像 digest 用 `artifacts:reports:dotenv` 传递：job 写 `echo "IMAGE_DIGEST=$DIGEST" > image.env`，artifacts 加 `reports: {dotenv: image.env}`。

制品丢失的常见原因：路径写错（产物在 `target/` 却写了别的相对路径）、`when: on_success` 在失败时跳过上传、过期时间太短、上游 job 失败没生成文件。先在 job 日志找 `Uploading artifacts`；只有出现 `No files to upload` 且路径没错，才继续查 Runner 的 artifacts 配置与管理员设置的大小上限。

### 4.3 JUnit 与覆盖率报告

JUnit 报告让 Pipeline 的 Tests 页签与 MR 测试摘要直接显示失败用例；`coverage` 正则从 job 日志提取覆盖率百分比，显示在 MR 与趋势图；`artifacts:reports:coverage_report` 用 JaCoCo XML 给 MR diff 标注行覆盖率（GitLab 17.6 起原生支持 JaCoCo，不再需要转 Cobertura）。三者用途不同，要一起配：

```yaml
# 文件：.gitlab-ci.yml（unit-test 的覆盖率字段节选）
unit-test:
  script:
    - ./mvnw $MAVEN_CLI_OPTS test jacoco:report
    - awk -F, 'NR>1 {m+=$8; c+=$9} END {printf "LINE_COVERAGE=%.2f%%\n", (m+c ? 100*c/(m+c) : 0)}' target/site/jacoco/jacoco.csv
  coverage: '/LINE_COVERAGE=([0-9.]+)%/'
  artifacts:
    reports:
      junit: target/surefire-reports/TEST-*.xml
      coverage_report: {coverage_format: jacoco, path: target/site/jacoco/jacoco.xml}
```

`coverage` 正则只负责展示，不会让低于门槛的构建失败；要拦住合并，把门槛写进 Maven 的 `jacoco:check`（`BUNDLE` 级 `LINE` 的 `COVEREDRATIO` 不低于当前基线，例如 `0.70`，随覆盖率提升做棘轮）。不要设“全仓 80%”这种永远达不到又没人敢打开的门槛；新增模块用模块级 `BUNDLE` 门槛，避免老代码拖死新代码。

### 4.4 needs 与 DAG 调度

`needs` 让镜像 job 只等真正需要的测试 job，但“只等部分 job”会绕开其他测试门禁。正确写法是列全必过测试，只对产物 job 开启 artifacts 下载：

```yaml
# 文件：.gitlab-ci.yml（publish-image 的 needs 节选）
publish-image:
  needs:
    - {job: unit-test, artifacts: false}
    - {job: api-test, artifacts: true}
```

## 五、镜像构建与推送

### 5.1 services 与 docker:dind 的 TLS 拓扑

`services` 在 job 容器旁启动 sidecar 并接入同一个 job 网络，用别名互相访问。镜像构建用 `docker:29-dind` 作为 service，`docker:29-cli` 在 job 容器里执行 `docker build`/`push`；默认开启 TLS，端口 2376，证书目录 `/certs` 在 job 与 service 间共享。

![services 与 docker:dind 的 TLS 拓](./assets/03-GitLab%20CI持续集成流水线/03-services-与-docker-di.svg)

> 边界：不要用 `DOCKER_TLS_CERTDIR: ""` 把 dind 退回 `tcp://docker:2375` 明文端口，也不要把宿主机 `/var/run/docker.sock` 挂进共享 Runner。前者把 root 级 Docker API 裸露在同网段，后者直接让 job 获得宿主机 root 等价权限。dind 只放在专用特权 Runner，且只服务受保护分支。

### 5.2 构建并推送 GitLab Container Registry 或 Harbor

GitLab 自带镜像库不需要额外密钥：`$CI_REGISTRY`、`$CI_REGISTRY_IMAGE`、`$CI_REGISTRY_USER`、`$CI_REGISTRY_PASSWORD` 由平台按 job 注入，密码是短时的。Dockerfile 用只带 JRE 的最小镜像，jar 由上游 `api-test` 的制品提供：

```dockerfile
# 文件：Dockerfile
FROM eclipse-temurin:21-jre-alpine
RUN addgroup -S app && adduser -S app -G app
USER app
WORKDIR /app
COPY --chown=app:app target/orders.jar app.jar
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=3s --retries=5 \
  CMD wget -qO- http://127.0.0.1:8080/actuator/health >/dev/null || exit 1
ENTRYPOINT ["java", "-XX:MaxRAMPercentage=75", "-jar", "/app/app.jar"]
```

```text
# 文件：.dockerignore
.git
.m2
target/*
!target/orders.jar
```

```yaml
# 文件：.gitlab-ci.yml（dind 构建并推送 GitLab Container Registry，最小骨架）
publish-image:
  stage: package
  image: docker:29-cli
  tags: [docker-dind]
  interruptible: false
  services: [{name: docker:29-dind, alias: docker}]
  variables:
    DOCKER_HOST: tcp://docker:2376
    DOCKER_TLS_CERTDIR: "/certs"
    DOCKER_TLS_VERIFY: "1"
    DOCKER_CERT_PATH: "/certs/client"
  before_script:
    - printf '%s' "$CI_REGISTRY_PASSWORD" | docker login -u "$CI_REGISTRY_USER" --password-stdin "$CI_REGISTRY"
  script:
    - docker build --pull -t "$CI_REGISTRY_IMAGE:$CI_COMMIT_SHA" .
    - docker push "$CI_REGISTRY_IMAGE:$CI_COMMIT_SHA"
    - docker inspect --format='{{index .RepoDigests 0}}' "$CI_REGISTRY_IMAGE:$CI_COMMIT_SHA"
  rules: [{if: '$CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH'}]
```

推 Harbor 时替换仓库与登录凭证：项目设置里建 `Protected + Masked` 的 `HARBOR_USERNAME`、`HARBOR_PASSWORD`（推荐 Harbor robot account），`IMAGE_REPO` 设为 `"$HARBOR_REGISTRY/$HARBOR_PROJECT/orders"`，`before_script` 改为 `printf '%s' "$HARBOR_PASSWORD" | docker login -u "$HARBOR_USERNAME" --password-stdin "$HARBOR_REGISTRY"`，build/push 的 `$CI_REGISTRY_IMAGE` 换成 `$IMAGE_REPO`。

### 5.3 tag 策略与制品校验

| tag | 来源 | 用途 | 可变性 |
|---|---|---|---|
| 完整 commit SHA | `$CI_COMMIT_SHA` | 部署清单、追溯、回滚 | 不可变（同一 commit 不应被覆盖） |
| 语义版本 | Git tag，例如 `v1.42.0` | 发布里程碑 | 不可变 |
| `latest` | 默认分支 | 本机试用 | 会被覆盖 |
| digest `sha256:...` | push 后返回 | 生产清单精确引用 | 内容寻址，不可变 |

推送后从工作站查 digest，确认 tag 指向这次构建：

```bash
# 文件：终端（工作站，crane 已安装，仓库根目录）
crane digest registry.gitlab.example.com/orders/orders:"$(git rev-parse HEAD)"
```

预期输出（示例）：

```text
sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08
```

生产部署清单只允许完整 SHA tag 或 digest，不允许 `latest`，否则环境页的“回滚到某个 commit”会部署到另一个镜像。给镜像打 OCI label（revision、source）能让镜像库的扫描结果对齐 commit。

## 六、环境、Review Apps 与回滚

### 6.1 environments 与部署追踪

`environment` 把部署记录到 GitLab：环境页显示当前版本、部署历史、谁在何时部署了哪个 commit。`resource_group` 让同一环境的部署串行，避免两个 pipeline 同时 `helm upgrade`；`when: manual` 把发布保留为人触发。

```yaml
# 文件：.gitlab-ci.yml（staging 手动部署示例，deploy-tools 为内部镜像）
deploy:staging:
  stage: deploy
  image: registry.example.com/platform/deploy-tools:1.8.0
  tags: [docker]
  interruptible: false
  resource_group: staging
  environment: {name: staging, url: https://staging.orders.example.com}
  script: ["./scripts/deploy.sh staging \"$CI_COMMIT_SHA\""]
  rules:
    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH
      when: manual
```

部署 job 要能“给一个 commit SHA 就独立重放”：只按 digest/SHA 从镜像库拉镜像，不在部署脚本里重新编译，不依赖上一次流水线留在 Runner 本地的文件。这是环境回滚能工作的前提。

### 6.2 Review Apps 与资源回收

Review App 是每个 MR 一套临时环境，MR 更新时刷新、关闭或过期后销毁；环境名带 `$CI_COMMIT_REF_SLUG`，`on_stop` 指向停止 job，`auto_stop_in` 设过期时间：

```yaml
# 文件：.gitlab-ci.yml（Review App 与停止 job）
deploy:review:
  stage: deploy
  image: registry.example.com/platform/deploy-tools:1.8.0
  tags: [docker]
  resource_group: "review-$CI_COMMIT_REF_SLUG"
  environment: {name: "review/$CI_COMMIT_REF_SLUG", url: "https://$CI_COMMIT_REF_SLUG.review.orders.example.com", on_stop: stop:review, auto_stop_in: 2 days}
  script: ["./scripts/deploy.sh \"review-$CI_COMMIT_REF_SLUG\" \"$CI_COMMIT_SHA\""]
  rules: [{if: '$CI_PIPELINE_SOURCE == "merge_request_event"'}]
stop:review:
  stage: deploy
  image: registry.example.com/platform/deploy-tools:1.8.0
  tags: [docker]
  interruptible: false
  environment: {name: "review/$CI_COMMIT_REF_SLUG", action: stop}
  script: ["./scripts/undeploy.sh \"review-$CI_COMMIT_REF_SLUG\""]
  rules: [{if: '$CI_PIPELINE_SOURCE == "merge_request_event"', when: manual}]
```

Review 环境放在独立集群或独立 namespace，配 ResourceQuota 与 NetworkPolicy，防止一个 MR 吃满资源或访问生产库。停止 job 用 `when: manual` 时 MR 关闭不会自动执行，团队常改为自动执行并用 `auto_stop_in` 兜底，避免环境泄漏。

### 6.3 回滚路径与 GitOps 边界

环境页有两个动作：对最新成功部署点 **Re-deploy** 重新部署同一 commit；对更早的成功部署点 **Rollback environment** 回退到那个 commit。回滚会创建新的 deployment 与新部署 job，只运行部署阶段 job，不重跑测试、不重建镜像，也不重新生成上游制品。因此生产回滚必须满足：镜像按 commit SHA 永久保留，不被镜像库清理策略删掉；部署 job 自包含，不依赖上游 artifacts。若部署脚本依赖 `publish-image` 生成的 `image.env`，回滚会因缺文件失败；正确做法是部署 job 直接用 `$CI_COMMIT_SHA` 拼镜像引用，或手动 pipeline 传入 `IMAGE_TAG`。

> 边界：GitLab 环境回滚是“重新执行旧 commit 的部署脚本”，不是 Kubernetes 控制器层面的自动回滚。生产集群若已使用 Argo CD 等 GitOps 控制器，CI 部署 job 应只更新部署仓库镜像 tag 或触发同步，不要把 `kubectl apply` 作为长期生产发布路径；CI 负责出不可变镜像与记录，集群收敛交给 GitOps。

## 七、includes、模板与组件复用

### 7.1 extends 与 local include

`.gitlab/ci/` 按职责拆文件，`.gitlab-ci.yml` 只做拼装。公共 job 用点号前缀隐藏 job（如 `.maven-base`）配合 `extends` 复用；`extends` 对哈希深合并、对数组整体替换，覆盖 `rules` 时要把完整列表写全。

```yaml
# 文件：.gitlab/ci/maven.yml
.maven-base:
  image: maven:3.9-eclipse-temurin-21
  tags: [docker]
  cache:
    key: {files: [pom.xml, .mvn/wrapper/maven-wrapper.properties], prefix: "maven-21"}
    paths: [.m2/repository]
    policy: pull-push
unit-test:
  extends: .maven-base
  stage: test
  script: ["./mvnw -B -ntp -Dmaven.repo.local=.m2/repository test"]
```

主文件用 `include: [{local: .gitlab/ci/maven.yml}, {local: .gitlab/ci/docker.yml}, {local: .gitlab/ci/deploy.yml}]` 拼装，并声明 `stages: [test, package, deploy]`。

### 7.2 project include、CI/CD Components 与 inputs

跨项目复用优先用 CI/CD Components：组件进 CI/CD Catalog，调用方按语义版本固定版本，用 `spec:inputs` 传参。没有 Catalog 或临时复用时才用 project include，并必须固定 `ref` 到 tag 或 commit SHA，不要指向可变的 `main`。组件定义顶部是 `spec` 与 `inputs`，用 `---` 和 job 分隔：

```yaml
# 文件：templates/maven-test.yml（组件仓库内）
spec:
  inputs:
    stage: {default: test}
    goals: {default: verify}
---
maven-test:
  stage: $[[ inputs.stage ]]
  image: maven:3.9-eclipse-temurin-21
  script: ["mvn -B -ntp $[[ inputs.goals ]]"]
```

```yaml
# 文件：.gitlab-ci.yml（项目模板与组件引用）
include:
  - project: platform/ci-templates
    ref: v2.4.0
    file: /templates/security-scan.yml
  - component: gitlab.example.com/platform/ci-components/maven-test@1.3.0
    inputs: {stage: test, goals: verify}
```

### 7.3 复用边界与版本固定

复用的风险是“改一处，全组织流水线同时变红”。共享模板与组件必须版本化：破坏性变更升 major，模板仓库写权限只给平台团队，合并前在示例项目验证。`include:local` 同仓库方便但主文件拆得太散会难追踪；`include:remote` 直接拉外部 URL 的 YAML 等于把流水线控制权交给外部，生产禁用，确需使用必须固定内容并审查。组件 inputs 可控制镜像版本、stage、goals，但不要让调用方传任意 shell 片段，那等于在 YAML 里开远程执行口子。

## 八、质量门禁与分支保护

### 8.1 合并请求门禁配置

门禁由三层组成：流水线必须产生且成功、MR 设置阻止红流水线合并、分支保护阻止绕过 MR 直接 push。项目 Settings → Merge requests 至少勾选 **Pipelines must succeed**、**All threads must be resolved**；按团队规模加 **Require an approved review** 与 **Prevent approval by author**。前提是 MR 流水线真的被创建：如果 `workflow: rules` 只放行 main 与 tag，MR 页面没有 pipeline，Pipelines must succeed 要么卡住合并，要么在没有 head pipeline 时被绕过。门禁 job 不要设 `when: manual`（手动 job 默认视为可选，除非显式 `allow_failure: false`），也不要设 `allow_failure: true`。

### 8.2 保护分支与受保护环境

Settings → Repository → Protected branches：main 设为“No one allowed to push”或只允许 Maintainers 合并，关闭 force push，配置 CODEOWNERS 并开启 Code owner approval。Settings → CI/CD → Protected environments：production 只允许 Maintainers 部署，部署 job 配 `environment: production` 且 `when: manual`。这样即使开发者能改自己的流水线，也拿不到生产环境变量、不能把未验证 commit 推到 main。项目变量里的生产密钥标记 Protected，只对受保护分支/tag 注入；Runner 的 `access_level` 可设为 `ref_protected`，只接受保护 ref 的 job。这是把“能提 MR 的人”和“能用生产凭证的流水线”分开的关键。

### 8.3 合并队列与门禁自检

“每个 MR 单独跑绿，合到一起却红了”是串行合并的经典竞态。Premium/Ultimate 档可启用 merged results pipelines 与 merge trains：把 MR 与目标分支最新提交真实合并后再验证，或把多个 MR 排队依次验证；免费档没有 merge train 时，至少启用只允许流水线成功的 MR 合并，并把 MR 做小降低竞态。

门禁上线后要做一次故意失败自检，确认红流水线真的拦得住：

```bash
# 文件：终端（仓库根目录）
git checkout -b bad-change && printf 'class BrokenTest { @org.junit.jupiter.api.Test void fails() { org.junit.jupiter.api.Assertions.fail("gate check"); } }\n' > src/test/java/BrokenTest.java
git add . && git commit -m "test: verify merge gate" && git push origin bad-change && glab ci list
```

预期输出（示例）：

```text
ID    STATUS  REF         SHA       NAME
4830  failed  bad-change  b4d2a91   test: verify merge gate
```

MR 页面显示 `unit-test` 失败，合并按钮被 “Pipelines must succeed” 禁用；修复测试并推送后转绿，合并按钮才恢复。把这次自检写进每季度门禁巡检，而不是只相信设置页的复选框。

## 九、排障现场手册

### 9.1 现象速查表

| 现象 | 原因 | 第一条检查 |
|---|---|---|
| Runner 不在线，项目里没有可用 Runner | 服务停了、URL/令牌错、时间不同步、网络到 GitLab 不通 | Runner 主机执行 `gitlab-runner status`、`gitlab-runner verify` |
| job 一直 pending，提示 no runners match | job `tags` 与在线 Runner 标签不匹配，或 Runner 不接收未打标签 job | 对比 job 的 `tags` 与 Settings → CI/CD → Runners 的标签 |
| job 一直 running 不结束 | 脚本挂死、等待 dind/service、并发占满、未设 timeout | 看 job 实时日志最后一行；Runner 主机 `docker ps` 与 `journalctl -u gitlab-runner` |
| dind 报 `Cannot connect to the Docker daemon at tcp://docker:2376` | service 未启动、`privileged` 未开、TLS 端口或 `DOCKER_HOST` 不匹配 | 看 job 顶部 service 启动日志；核对 `DOCKER_HOST` 是 2376 非 2375 |
| dind 报 `x509: certificate signed by unknown authority` | `DOCKER_TLS_VERIFY`/`DOCKER_CERT_PATH` 与 `DOCKER_TLS_CERTDIR` 不一致 | 在 job 中 `ls -l /certs/client` 并执行 `docker version` |
| 缓存每次都 miss | key 文件变了、换了 Runner 机器、没配分布式缓存、缓存被清理 | job 日志搜 `Checking cache for` 与 `Successfully extracted cache` |
| artifacts 丢失或下游拿不到 jar | 路径错、`when: on_success` 失败跳过、`needs` 没下载、已过期 | 看上游日志 `Uploading artifacts`；确认路径相对 `$CI_PROJECT_DIR` |
| JUnit 测试页为空 | `reports:junit` glob 没匹配到 XML，或失败后没上传 | 检查 `target/surefire-reports/TEST-*.xml` 是否存在且被 `paths` 包含 |
| MR diff 没有覆盖率标注 | 没配 `coverage_report`、JaCoCo XML 路径错、pipeline 未完成 | 下载 `jacoco.xml` 检查，确认 pipeline 全部完成 |
| YAML 报语法错误或 unknown keys | 缩进错、`script` 有未加引号的冒号、`only` 与 `rules` 混用 | 本地 `glab ci lint`，按报错行号修 |
| MR 合并按钮一直不可用但流水线绿 | 只有 branch pipeline 没有 head pipeline，或 manual/allow_failure 跳过门禁 | 看 MR 的 Pipelines 页签，确认有 `merge_request_event` 流水线 |
| 同一分支跑了两条流水线 | 没配 `workflow: rules`，branch 与 MR 同时触发 | 看两条流水线的 `CI_PIPELINE_SOURCE` 与 workflow 规则 |
| 推镜像 401/403 | 变量未注入（Protected 变量在非保护分支为空）、Harbor 用户无 push 权限、`CI_JOB_TOKEN` 未被目标仓库允许 | 看 job 是否 `docker login` 成功；确认分支 protected 与 Harbor robot 权限 |

### 9.2 Runner、dind、缓存与制品的命令排查

Runner 主机先确认进程、连通性与日志；进程正常但 job 卡住时，用 `docker ps -a --filter "name=runner-"` 找构建容器，再 `docker logs --tail 80 <容器名>` 看执行器输出：

```bash
# 文件：终端（Runner 主机）
sudo gitlab-runner status && sudo gitlab-runner verify
sudo journalctl -u gitlab-runner -n 50 --no-pager
```

预期输出（示例）：

```text
gitlab-runner: Service is running
Verifying runner... is alive                        runner=glrt-xxxx
```

`verify` 失败时检查 GitLab URL 是否可达、主机时间（`timedatectl`）是否准确、认证令牌是否被删除或轮换。dind 的排查要在 job 内拿 TLS 端口的真实结果，而不是猜：复用 5.2 的 job 配置，在 `script` 开头加 `ls -la /certs/client && docker version && docker info | grep -E 'Server Version|Storage Driver'` 作为临时 `dind-debug` job。如果报 `permission denied` 或 TLS 证书错误，先确认 Runner 的 `privileged = true`，再确认 `DOCKER_HOST` 是 `tcp://docker:2376`、`DOCKER_TLS_CERTDIR` 非空且 `DOCKER_CERT_PATH` 为 `/certs/client`。能连上但 build 极慢或无缓存是 DinD 的正常现象：每次 job 都是新 daemon，层缓存随 job 销毁；跨 job 复用层要配 BuildKit 外部缓存后端，不能指望 DinD 本地缓存。

缓存与制品的诊断看日志关键词：

```bash
# 文件：终端（工作站，跟踪 job 并筛选关键词）
glab ci trace <job-id> 2>&1 | grep -E "Checking cache|Successfully extracted|Uploading artifacts|No files to upload|WARNING"
```

预期输出（示例）：

```text
Checking cache for maven-21-6f1c2...
Successfully extracted cache
Uploading artifacts for successful job...
Uploading artifacts as "junit" to coordinator... 201 Created
```

> 边界：`glab ci trace` 跟踪的是 job 日志，不显示 Runner 主机内部错误；如果日志停在 `Preparing the "docker" executor` 之后没有任何输出，问题在 Runner 与 Docker daemon，不在 YAML。

### 9.3 失败模式与修复验证

- `after_script` 读不到 `$BUILD_TS`：独立 shell 不继承 `script` 的导出变量；改为 `before_script` 写文件、`after_script` 读文件。
- 缓存命中了但构建失败：检查是否把 `target/` 也缓存，旧 class 与新增源码混合；缓存只保留依赖目录。
- 失败构建看不到 JUnit 报告：把 `artifacts.when` 改为 `always` 并确认 XML glob；故意让一个测试失败，确认 Tests 页签仍有报告。
- `rules:changes` 让测试在文档 MR 被跳过：必过 job 不配 `changes`，路径过滤只留给可选 job。
- 回滚提示找不到 `image.env`：部署 job 依赖了上游 artifacts；改为直接按 `$CI_COMMIT_SHA` 拼镜像，再到环境页 Rollback。

## 十、最佳实践案例

![GitLab CI持续集成流水线案例执行流程](./assets/03-GitLab%20CI持续集成流水线/04-案例执行流程.svg)

### 10.1 案例背景

一个 12 人订单团队，Spring Boot 3.5 + Java 21 + Maven 单仓库，托管在自建 GitLab 18.x，镜像库用同一实例的 GitLab Container Registry。现状：开发机手工 `mvn package` 后传 jar 到测试机，合并前测试靠自觉，线上事故查不到镜像对应哪个 commit。目标：MR 必须通过单元测试和基于 PostgreSQL 的接口测试才能合并；main 每次提交构建并推送 `registry.gitlab.example.com/orders/orders:<完整 SHA>`；测试报告、覆盖率标注、镜像 digest 都可追溯；main 流水线不超过 10 分钟。约束：生产镜像构建只走专用 dind Runner，YAML 不写密钥，合并由 “Pipelines must succeed” 锁住。

### 10.2 案例实操

目录结构：

```text
# 文件：仓库目录结构
orders/
├── .gitlab-ci.yml
├── .dockerignore
├── Dockerfile
├── pom.xml
├── mvnw
└── src/
    ├── main/java/com/example/orders/
    ├── test/java/com/example/orders/          # *Test：单元测试
    └── test/java/com/example/orders/api/      # *IT：接口测试
```

POM 需要三处配置：surefire 支持 `-DskipUnitTests=true` 只跳过单测、failsafe 在 `verify` 阶段跑 `*IT`、JaCoCo 的 `prepare-agent` 采集覆盖率；插件版本由 Spring Boot 3.5 父 POM 管理。

```xml
<!-- 文件：pom.xml（测试与覆盖率插件节选） -->
<properties><java.version>21</java.version><skipUnitTests>false</skipUnitTests></properties>
<build>
  <finalName>orders</finalName>
  <plugins>
    <plugin><groupId>org.apache.maven.plugins</groupId><artifactId>maven-surefire-plugin</artifactId>
      <configuration><skipTests>${skipUnitTests}</skipTests></configuration></plugin>
    <plugin><groupId>org.apache.maven.plugins</groupId><artifactId>maven-failsafe-plugin</artifactId>
      <executions><execution><goals><goal>integration-test</goal><goal>verify</goal></goals></execution></executions></plugin>
    <plugin><groupId>org.jacoco</groupId><artifactId>jacoco-maven-plugin</artifactId>
      <executions><execution><id>prepare-agent</id><goals><goal>prepare-agent</goal></goals></execution></executions></plugin>
  </plugins>
</build>
```

`Dockerfile` 与 `.dockerignore` 采用 5.2 节版本：jar 由 `api-test` 的 artifacts 提供，镜像只含 JRE 与非 root 用户。完整 `.gitlab-ci.yml`：

```yaml
# 文件：.gitlab-ci.yml
workflow:
  rules:
    - if: $CI_PIPELINE_SOURCE == "merge_request_event"
    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH
    - when: never
  auto_cancel: {on_new_commit: interruptible}
stages: [test, package]
variables:
  MAVEN_CLI_OPTS: "-B -ntp -Dmaven.repo.local=.m2/repository"
  IMAGE_REPO: "$CI_REGISTRY_IMAGE"
default:
  interruptible: true
  retry: {max: 1, when: [runner_system_failure, stuck_or_timeout_failure]}
  cache:
    key: {files: [pom.xml, .mvn/wrapper/maven-wrapper.properties], prefix: "maven-21"}
    paths: [.m2/repository]
    policy: pull-push
.maven:
  image: maven:3.9-eclipse-temurin-21
  tags: [docker]
  before_script: [test -x ./mvnw || chmod +x ./mvnw]
unit-test:
  extends: .maven
  stage: test
  script:
    - ./mvnw $MAVEN_CLI_OPTS test jacoco:report
    - awk -F, 'NR>1 {m+=$8; c+=$9} END {printf "LINE_COVERAGE=%.2f%%\n", (m+c ? 100*c/(m+c) : 0)}' target/site/jacoco/jacoco.csv
  coverage: '/LINE_COVERAGE=([0-9.]+)%/'
  artifacts:
    when: always
    expire_in: 7 days
    paths: [target/surefire-reports/, target/site/jacoco/]
    reports:
      junit: target/surefire-reports/TEST-*.xml
      coverage_report: {coverage_format: jacoco, path: target/site/jacoco/jacoco.xml}
api-test:
  extends: .maven
  stage: test
  services:
    - name: postgres:16-alpine
      alias: postgres
      variables: {POSTGRES_DB: orders, POSTGRES_USER: orders, POSTGRES_PASSWORD: orders_test}
  variables:
    SPRING_DATASOURCE_URL: "jdbc:postgresql://postgres:5432/orders"
    SPRING_DATASOURCE_USERNAME: orders
    SPRING_DATASOURCE_PASSWORD: orders_test
    SPRING_PROFILES_ACTIVE: integration
  script: ["./mvnw $MAVEN_CLI_OPTS verify -DskipUnitTests=true"]
  artifacts:
    when: always
    expire_in: 1 day
    paths: [target/orders.jar, target/failsafe-reports/]
    reports:
      junit: target/failsafe-reports/TEST-*.xml
publish-image:
  stage: package
  image: docker:29-cli
  tags: [docker-dind]
  interruptible: false
  retry: 0
  cache: []
  needs: [{job: unit-test, artifacts: false}, {job: api-test, artifacts: true}]
  services: [{name: docker:29-dind, alias: docker}]
  variables:
    DOCKER_HOST: tcp://docker:2376
    DOCKER_TLS_CERTDIR: "/certs"
    DOCKER_TLS_VERIFY: "1"
    DOCKER_CERT_PATH: "/certs/client"
  before_script:
    - printf '%s' "$CI_REGISTRY_PASSWORD" | docker login -u "$CI_REGISTRY_USER" --password-stdin "$CI_REGISTRY"
  script:
    - docker build --pull --label "org.opencontainers.image.revision=$CI_COMMIT_SHA" -t "$IMAGE_REPO:$CI_COMMIT_SHA" .
    - docker push "$IMAGE_REPO:$CI_COMMIT_SHA"
    - DIGEST=$(docker inspect --format='{{index .RepoDigests 0}}' "$IMAGE_REPO:$CI_COMMIT_SHA" | cut -d@ -f2)
    - echo "IMAGE_DIGEST=$DIGEST" > image.env
  artifacts:
    expire_in: 30 days
    reports: {dotenv: image.env}
  rules: [{if: '$CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH'}]
```

关键点：`workflow` 只放行 MR 与默认分支，避免重复流水线；`unit-test` 与 `api-test` 没有 job 级 `rules`，因此在 MR 与 main 流水线里都会执行，同在 `test` stage 时并行；`publish-image` 只在 main 运行，等两个测试都成功，且只下载 `api-test` 的 jar 制品；PostgreSQL 密码只用于临时测试库；`publish-image` 关闭自动取消与重试，防止同一 SHA tag 被并发覆盖。

第二步，配置项目：Settings → CI/CD → Runners 建两个项目 Runner（普通 `docker` 与专用 `docker-dind`，后者只接保护分支）；Settings → Merge requests 勾选 “Pipelines must succeed”“All threads must be resolved”；Settings → Repository → Protected branches 保护 `main`，禁止直接 push 与 force push。接口测试的 `integration` profile 只连 `postgres` 服务别名，不连共享测试库。

第三步，运行 MR 验证。推到功能分支并在 source 分支推送后开 MR，确认只生成 MR 流水线：

```bash
# 文件：终端（工作站，仓库根目录）
git checkout -b feat/order-cancel && git push -u origin feat/order-cancel
glab mr create --fill --target-branch main && glab ci list
```

预期输出（示例，MR 流水线只有 test stage）：

```text
# MR pipeline #4901（ref: feat/order-cancel，仅 test stage）
unit-test  passed  1m42s  LINE_COVERAGE=82.40%
api-test   passed  2m18s  37 tests, 0 failures
```

第四步，合并后在 main 构建镜像并校验 digest：

```bash
# 文件：终端（工作站，仓库根目录，main 已更新）
git checkout main && git pull --ff-only && glab ci status
crane digest registry.gitlab.example.com/orders/orders:"$(git rev-parse HEAD)"
```

预期输出（示例）：

```text
Pipeline #4912: passed (test, package)
publish-image  passed  1m26s  pushed registry.gitlab.example.com/orders/orders:<sha>@sha256:4d2c...
sha256:4d2c7a1e9b0f3c58d6e2a4b7c9f1e0d3a6b8c2f4e7d9a1b3c5e7f9a2b4c6d8e0
```

第五步，自检门禁：在功能分支加一个失败用例并推送，MR 应显示 `unit-test failed`、合并按钮禁用；删除该提交后流水线恢复绿色。只做一次验证，不把失败用例留在仓库。

### 10.3 案例结果

流水线时间（示例）：MR 流水线 `unit-test` 1 分 42 秒、`api-test` 2 分 18 秒，并行加排队约 3 分钟；main 在测试后增加 `publish-image` 1 分 26 秒，总计约 5 分钟。缓存命中后 Maven 依赖下载从约 45 秒降到 8 秒左右；镜像约 192 MB，只含 JRE 和 jar，非 root 运行。上线后一个季度：门禁拦截红 MR 11 次；环境页可查到每次 main 镜像对应的 commit 与 digest；一次生产回归按环境页 Rollback 到上一成功部署，1 分 40 秒恢复，因为部署 job 只按镜像 SHA 重放，没有依赖上游 artifact。

失败模式与复盘：

- 第一版没有 `workflow: rules`，MR 同时触发 branch pipeline 与 MR pipeline；补上 workflow 后只保留 MR 流水线，main 合并后再跑默认分支流水线。
- 第一版缓存放在 Runner 主机 Docker 卷，第二台 Runner 上线后命中率掉到 0；改为 S3/MinIO 分布式缓存后稳定；dind 第一次把 `DOCKER_HOST` 写成 2375 而 service 默认启用 TLS，恢复 2376 + `/certs/client` 后通过，并把 `DOCKER_TLS_CERTDIR: ""` 列为 code review 禁用项。
- 早期 `artifacts` 用默认 `when: on_success`，单测失败时没有 JUnit 与 JaCoCo 文件；全部报告 job 改为 `when: always` 后，失败也能直接看失败用例与覆盖率。
- 上线后发现 `publish-image` 只 `needs: api-test`，单测失败时镜像仍可能被推出去；改为同时 `needs` 两个测试 job 后，流水线级别与制品级别才一致。门禁的价值来自“所有必过检查都在依赖里”，漏一个 `needs` 就是漏一道门。
