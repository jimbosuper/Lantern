---
title: "Jenkins持续集成流水线"
category: "07-运维"
---

# Jenkins持续集成流水线

> 这篇从 Jenkins 的定位与边界讲起，经过三种安装方式、初始配置与反向代理、声明式 Jenkinsfile、agent 与节点管理、凭据、触发器与 Multibranch Pipeline、构建测试与镜像发布、Shared Library、安全备份，最后落到排障现场手册和订单服务的完整案例。

> 学完能独立部署并加固一套 Jenkins，写出可落地的声明式 Jenkinsfile，让 PR 只做验证、main 构建并推送带 SHA 的镜像，并在 agent 离线、磁盘满、报告缺失或插件不兼容时按现象查到第一条检查。

## 一、定位与边界

![Jenkins持续集成流水线技术全景](./assets/04-Jenkins持续集成流水线/01-技术全景.svg)

### 1.1 核心判断

Jenkins 是自建 CI 里生态最广、历史包袱也最重的一台“可编程构建控制器”：控制器负责调度、界面、凭据与插件，agent 负责真正执行。选它通常不是因为它更先进，而是因为下面至少一条成立：

- 构建必须发生在客户内网或强隔离网段，SaaS CI 的托管 Runner 进不去；
- 已有大量自由式任务、专用构建机、Windows/macOS 节点与冷门工具链，迁移成本高于继续治理；
- 需要极细的节点标签、插件扩展或本地硬件（USB Key、许可证服务器、老数据库客户端）；
- 组织已有 Jenkins 运维能力，愿意为插件升级、安全补丁和备份投入人力。

反过来，新项目若没有上述约束，优先 SaaS 的一体化 CI（GitLab CI 或 GitHub Actions）。Jenkins 的“灵活”来自插件和 Groovy，代价是控制器升级、插件兼容、agent 补丁与凭据安全全都要自己负责；把 Jenkins 当“免费的 GitHub Actions”来用，通常一年内会变成无人敢升级的遗留系统。

### 1.2 与 GitLab CI、GitHub Actions 的差异

| 维度 | Jenkins | GitLab CI | GitHub Actions |
|---|---|---|---|
| 定义位置 | 仓库 `Jenkinsfile`，或任务界面配置 | `.gitlab-ci.yml` | `.github/workflows/*.yml` |
| 调度与执行 | 自建控制器 + agent | GitLab 调度 + Runner | GitHub 调度 + Runner |
| 复用单元 | Shared Library、模板任务、插件 | Components、模板、`extends` | Reusable Workflow、Action |
| 制品与测试报告 | 插件：JUnit、JaCoCo、archiveArtifacts | 原生 `artifacts:reports` | 社区 Action + 制品上传 |
| 凭据 | Credentials 插件 + `withCredentials` | CI/CD Variables、OIDC | Secrets、OIDC |
| 升级与补丁 | 自己负责控制器、插件、agent | GitLab 或 SaaS 负责平台，Runner 自己升级 | GitHub 托管，Runner 映像自己维护 |
| 运维成本 | 最高 | 中（SaaS 最低） | 低到中 |

Jenkins 的优势在“可编排的极端场景”：同一流水线跨 Linux、Windows、macOS 节点，调用内网许可证服务器，或包装十年前只有命令行入口的构建工具。代价是每个能力都要用插件拼，插件之间的版本兼容与安全公告需要持续跟踪。

### 1.3 版本基线、边界与不该选 Jenkins 的场景

> 版本基线（2026-11）：Jenkins 2.580.x LTS（控制器与 agent 使用同一版本线），运行在 JDK 21（2026 年 LTS 线要求 Java 21 及以上，不再使用 Java 11/17）；官方镜像 `jenkins/jenkins:lts-jdk21`；Docker Engine 29.x；Maven 3.9、Temurin JDK 21、Spring Boot 3.5。插件使用当期兼容 LTS 的版本并锁定清单。

> 边界：Jenkins 不提供托管制品库、代码托管、镜像库或 GitOps 控制器，这些仍需 Nexus/Harbor、Git 平台与 Argo CD 等配套。它也不该被当成“所有自动化的总入口”：定时备份、数据库迁移、生产重启这类操作应交给专用运维平台或 GitOps，CI 只负责从提交到不可变镜像这一段。

明确不该选 Jenkins 的三种情况：

- 新项目、单仓库、无内网构建约束：托管 CI 的维护成本低一个数量级；
- 团队没有 Jenkins 运维经验，也不打算设专人负责升级、备份、安全补丁：控制器会变成高危单点；
- 需要多租户强隔离、按秒计费的弹性构建：Kubernetes 原生构建服务或托管 CI 更合适，Jenkins 的隔离依赖你自己配。

## 二、安装与最小验证

### 2.1 Docker、发行版包与 WAR 三种安装

**Docker（推荐用于验证与容器化团队）**：把 `$JENKINS_HOME` 放在命名卷中，只把 8080 绑定到本机回环，由反向代理对外提供 HTTPS；不要把宿主 `/var/run/docker.sock` 挂进控制器，否则控制器里的任意脚本都等价于宿主机 root。

```bash
# 文件：终端（Docker 主机）
docker volume create jenkins_home
docker run -d --name jenkins --restart unless-stopped \
  -p 127.0.0.1:8080:8080 \
  -v jenkins_home:/var/jenkins_home \
  jenkins/jenkins:lts-jdk21
docker logs --tail 5 jenkins
```

预期输出（节选，示例）：

```text
Jenkins initial setup is required. An admin user has been created...
Jenkins is fully up and running
```

**发行版包（Ubuntu 24.04 LTS，适合由 systemd 管理的虚拟机）**：Jenkins 仓库签名密钥会在到期前轮换，2026 年 LTS 使用 `jenkins.io-2026.key`；看到 `NO_PUBKEY` 时按官网更新密钥，不要用 `trusted=yes` 跳过签名校验。

```bash
# 文件：终端（Ubuntu 24.04，LTS 发行版包）
sudo apt update && sudo apt install -y fontconfig openjdk-21-jre
sudo wget -O /etc/apt/keyrings/jenkins-keyring.asc https://pkg.jenkins.io/debian-stable/jenkins.io-2026.key
echo "deb [signed-by=/etc/apt/keyrings/jenkins-keyring.asc] https://pkg.jenkins.io/debian-stable binary/" | sudo tee /etc/apt/sources.list.d/jenkins.list > /dev/null
sudo apt update && sudo apt install -y jenkins
sudo systemctl status jenkins --no-pager | head -n 4
```

预期输出（节选，示例）：

```text
● jenkins.service - Jenkins Continuous Integration Server
     Loaded: loaded (/usr/lib/systemd/system/jenkins.service; enabled; preset: enabled)
     Active: active (running)
```

**WAR（最快验证，不用于生产）**：前提是本机有 JDK 21，数据目录落在 `$JENKINS_HOME`；生产若要这样跑，应交给 systemd 托管并为它创建独立低权限用户。

```bash
# 文件：终端（临时验证目录）
curl -fLO https://get.jenkins.io/war-stable/latest/jenkins.war
JENKINS_HOME="$HOME/jenkins-home" java -jar jenkins.war --httpPort=8080
```

预期输出（节选，示例）：

```text
Jenkins is fully up and running
```

### 2.2 初始管理员密码与推荐插件

解锁页面 `http://127.0.0.1:8080` 需要初始管理员密码；它在 `secrets/initialAdminPassword`，属于密钥材料，只用于首次解锁，不要贴到工单或聊天记录。Docker 路径读取方式：

```bash
# 文件：终端（Docker 安装，读取初始管理员密码）
docker exec jenkins cat /var/jenkins_home/secrets/initialAdminPassword
```

预期输出（示例，值已脱敏）：

```text
a1b2c3d4e5f6...（32 位十六进制字符串）
```

发行版包路径是 `/var/lib/jenkins/secrets/initialAdminPassword`，WAR 路径是 `~/jenkins-home/secrets/initialAdminPassword`。解锁后创建管理员账号，不要继续使用默认的 `admin` 用户名加初始密码；随后进入“Customize Jenkins”安装插件。插件建议按“核心 + 安全 + 流水线能力”最小集合安装：

| 插件 | 用途 | 是否核心 |
|---|---|---|
| `workflow-aggregator`（Pipeline） | 声明式/脚本式流水线引擎 | 必须 |
| `git`、`github-branch-source` 或 `gitlab-branch-source` | 拉代码、Multibranch 与 Webhook | 必须 |
| `credentials-binding`、`ssh-agent` | 凭据绑定与 SSH 代理 | 必须 |
| `docker-workflow` | Docker agent、`withRegistry` | 用容器则必须 |
| `junit`、`jacoco` | JUnit 报告与覆盖率趋势 | 测试需要 |
| `ws-cleanup`、`timestamper`、`build-timeout` | workspace 清理、时间戳、超时 | 强烈建议 |
| `role-strategy`、`configuration-as-code` | 权限矩阵、配置可复现 | 建议 |

容器内可用 `jenkins-plugin-cli` 批量安装，装完重启容器；生产更推荐写进自定义镜像并锁定插件版本（见 9.3 节）：

```bash
# 文件：终端（Docker 安装，容器内安装插件后重启）
docker exec jenkins jenkins-plugin-cli --plugins workflow-aggregator git github-branch-source \
  credentials-binding ssh-agent docker-workflow junit jacoco ws-cleanup timestamper \
  build-timeout role-strategy configuration-as-code
docker restart jenkins
```

预期输出（节选，示例）：

```text
Done. 14 plugins installed.
```

### 2.3 反向代理、HTTPS 与最小验证

生产入口用 Nginx 终止 TLS，Jenkins 只监听 `127.0.0.1:8080`；Webhook、Multibranch 与界面都走 `https://jenkins.example.com`。如果使用入站 agent，JNLP 50000 端口只在内网开放，或改用 SSH/WebSocket agent 而不暴露 50000。

```nginx
# 文件：/etc/nginx/conf.d/jenkins.conf
server {
    listen 443 ssl http2;
    server_name jenkins.example.com;
    ssl_certificate     /etc/nginx/tls/jenkins.example.com.crt;
    ssl_certificate_key /etc/nginx/tls/jenkins.example.com.key;
    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_read_timeout 300s;
        client_max_body_size 64m;
    }
}
```

重载 Nginx 并做最小验证：

```bash
# 文件：终端（Nginx 主机）
sudo nginx -t && sudo systemctl reload nginx
curl -fsS -o /dev/null -w '%{http_code}\n' https://jenkins.example.com/login
```

预期输出（示例）：

```text
nginx: configuration file /etc/nginx/nginx.conf test is successful
200
```

之后到 Manage Jenkins → System 把 Jenkins URL 设为 `https://jenkins.example.com/`，否则 Webhook 回调、邮件链接与 agent 地址会指向 `http://localhost:8080`。在反向代理后启用 CSRF Protection 时勾选 “Enable proxy compatibility”（代理必须正确传 `X-Forwarded-*`），否则 Webhook 与 CLI 容易被 403 拦截。

## 三、Jenkinsfile 声明式流水线

### 3.1 执行模型与骨架

一次构建由控制器调度：读取仓库里的 `Jenkinsfile`，解析成节点、阶段、步骤，分配 executor，在 agent 或容器里执行 shell，再把测试报告、制品与日志回传。理解“控制器 / agent / executor / workspace”四层，才能解释 pending、workspace 冲突和报告缺失。

![执行模型与骨架](./assets/04-Jenkins持续集成流水线/02-执行模型与骨架.svg)

### 3.2 agent、options、environment、stages、steps、post

下面是一个可直接改造的声明式骨架，包含顶层 `agent`、`options`、`environment`、阶段与 `post`。`agent` 顶层写 `label` 表示整条流水线占用该标签下的一个 executor；stage 内再写 Docker agent 时，节点还需要额外 executor。

```groovy
// 文件：Jenkinsfile（声明式骨架）
pipeline {
  agent { label 'docker-linux' }
  options {
    timestamps()
    timeout(time: 25, unit: 'MINUTES')
    disableConcurrentBuilds(abortPrevious: true)
    buildDiscarder(logRotator(numToKeepStr: '30', artifactNumToKeepStr: '10'))
  }
  environment {
    MAVEN_CLI_OPTS = '-B -ntp -Dmaven.repo.local=/root/.m2/repository'
    IMAGE_REPO     = 'registry.example.com/orders'
  }
  stages {
    stage('Checkout') {
      steps {
        checkout scm
        script { env.GIT_SHA = sh(script: 'git rev-parse HEAD', returnStdout: true).trim() }
      }
    }
    stage('Build and Test') {
      agent { docker { image 'maven:3.9-eclipse-temurin-21'; args '-v maven-repo:/root/.m2'; reuseNode true } }
      steps { sh './mvnw $MAVEN_CLI_OPTS verify' }
    }
    stage('Publish Image') {
      when { branch 'main' }
      steps { echo "publish ${env.IMAGE_REPO}:${env.GIT_SHA}" }
    }
  }
  post {
    always { junit testResults: '**/target/*-reports/TEST-*.xml', allowEmptyResults: true }
    success { echo 'build succeeded' }
    cleanup { cleanWs(deleteDirs: true, notFailBuild: true) }
  }
}
```

各部分职责与边界：

| 部分 | 作用 | 注意点 |
|---|---|---|
| `agent` | 选择在哪个节点/容器执行 | 顶层 `agent` 占用 executor；stage 级 `docker` 还要一个 executor |
| `options` | 超时、并发、保留、时间戳 | `disableConcurrentBuilds()` 只限制同一 job，不限制不同 MR |
| `environment` | 注入环境变量 | 不要写密钥；密钥走 `withCredentials` |
| `stages/steps` | 阶段与具体命令 | `sh` 非零退出即失败，后续 `steps` 不再执行 |
| `post` | 无论成败的收尾 | 条件按 `always → success/failure → cleanup` 顺序执行，清理放 `cleanup` |

> 边界：`environment` 里的值会进入进程环境与 Groovy 环境，能被脚本、日志甚至插件读取；它不是秘密存储。凭据只能通过 `withCredentials` 或 `credentials()` 绑定，且默认只在 `withCredentials` 块内有效。

### 3.3 指令边界与常见错误

- 顶层 `agent { label 'docker-linux' }` 在整个流水线期间占一个 executor；stage 内 `docker { reuseNode true }` 还会在同一节点再要一个 executor。只有一个 executor 的静态 agent 会卡在 `Waiting for next available executor`。案例里的 `docker-linux` 节点配 4 个 executor，并用 `disableConcurrentBuilds()` 串行化同一 job。
- `post` 的 `always` 先于 `success`，若在 `always` 里 `cleanWs()`，后面的 `archiveArtifacts` 就找不到文件；归档放 `success`，清理放 `cleanup`。
- `when { branch 'main' }` 在 Multibranch 的 PR 构建里通常不命中（`BRANCH_NAME` 是 `PR-123`），但不要只靠这一条：显式加 `expression { env.CHANGE_ID == null }`，防止某些 branch source 把 PR 当作分支构建。
- 在 `steps` 中先 `sh 'mvn test'` 再 `junit ...`：Maven 测试失败时第二步不会执行，报告就丢了；把 `junit` 放进 stage 的 `post { always { ... } }` 或流水线 `post { always { ... } }`。
- `String` 单引号不展开 Groovy 变量，shell 变量用单引号三引号 `'''...'''` 或双引号转义；在 `sh` 里 `echo "$SECRET"` 即使被掩码也会留下风险，凭据只通过 stdin 使用。

## 四、Agent 与节点管理

### 4.1 内置节点、SSH agent 与标签调度

内置节点（Built-In Node）就是控制器本身。推荐把控制器 executor 数设为 0：Manage Jenkins → Nodes → Built-In Node → Configure → Number of executors 改为 0，让所有构建落到 agent。控制器只做调度、界面、凭据与插件管理，构建的 CPU、磁盘和不可信代码就不会直接冲击它。

SSH agent 配置路径：Manage Jenkins → Nodes → New Node，输入 `docker-linux-01`，勾选 Permanent Agent，设置远程工作目录 `/home/jenkins/agent`、标签 `docker-linux jdk21 docker`、Usage 选 “Only build jobs with label expressions matching this node”，启动方式选 “Launch agents via SSH”，填主机、`/usr/bin/java`、SSH 凭据（专门的 agent 密钥，不用个人密钥）。agent 主机需要：

- 与控制器同代或兼容的 JDK 21（`java -version` 与控制器一致）；
- Docker Engine，且 `jenkins` 用户在 `docker` 组（或改用 rootless Docker）；
- 独立的 workspace 磁盘与足够空间，定期清理旧 workspace 与镜像；
- 到控制器 443（WebSocket/SSH 反向）或 8080+50000（入站）的受控连通。

节点标签用于调度：`agent { label 'docker-linux && jdk21' }` 表示两个标签都必须存在；`agent { label 'linux || windows' }` 表示任一。不要把所有 agent 都打同一个通用标签，否则需要 Docker、需要许可证、需要 GPU 的 job 会落到错误节点。标签命名保持“能力 + 环境”，例如 `docker-linux`、`docker-windows`、`license-oracle`、`k8s`。

### 4.2 Docker agent、并发与 workspace 清理

Docker agent 让每个 stage 在干净容器里跑 Maven/Node，不在 agent 主机装多版本工具链：

```groovy
// 文件：Jenkinsfile（Docker agent 节选）
stage('Build and Test') {
  agent {
    docker {
      image 'maven:3.9-eclipse-temurin-21'
      label 'docker-linux'
      args '-v maven-repo:/root/.m2 -e MAVEN_OPTS=-Dmaven.repo.local=/root/.m2/repository'
      reuseNode true
      alwaysPull false
    }
  }
  steps { sh './mvnw -B -ntp verify' }
}
```

`label` 指定在哪个标签的节点上启动容器；`args` 用命名卷持久化 Maven 缓存，避免每次全量下载；`reuseNode true` 表示沿用顶层 agent 的 workspace（源码已在其中），适合顶层已经选择同一节点的场景；`alwaysPull true` 保证每次取最新基础镜像，但会牺牲速度与可复现性，生产更推荐把镜像固定到 digest 并定期重建。Node 项目把镜像换成 `node:22-bookworm`，用 `npm ci` 而不是 `npm install`。

并发与清理的规则：

- 每个 agent 的 executor 数按 CPU/内存设，构建容器密集时按内存而不是核数设，通常 2–4 个；`disableConcurrentBuilds()` 只约束同一 job 的 workspace，不能防不同 job 抢同一台机器；
- 顶层 agent 加嵌套 docker agent 会占 2 个 executor，并行 stage 每个再占 1 个；案例节点 4 个 executor 才能同时容纳顶层 + 容器 + 并行分支；
- `post { cleanup { cleanWs(deleteDirs: true, notFailBuild: true) } }` 每次清理 workspace；`buildDiscarder(logRotator(...))` 限制构建记录与归档制品数量，防止 `$JENKINS_HOME` 与 agent 磁盘慢慢被撑满；
- 容器内以 root 写入 workspace 时，宿主机 `jenkins` 用户可能删不掉文件；用 `docker { args '-u ...' }` 对齐 UID，或把 workspace 放在容器可写且宿主机可清理的位置，并在上线前验证 `cleanWs` 能成功。Docker daemon 不可用、Docker socket 权限不足与 root 文件残留，是 agent “权限拒绝”和磁盘满的两大来源。

## 五、凭据管理

### 5.1 凭据类型、作用域与绑定

凭据统一在 Manage Jenkins → Credentials 管理；Multibranch 项目还可以用 Folder 级凭据，把“订单项目的 Harbor 密码”限制在订单文件夹内，减少全局凭据被其他 job 读取的范围。常用类型与绑定方式：

| 凭据类型 | 典型用途 | 绑定方式 |
|---|---|---|
| Username with password | Harbor/Nexus 登录、Git HTTPS | `usernamePassword(...)` |
| Secret text | API token、Webhook 校验串 | `string(credentialsId: ..., variable: ...)` |
| Secret file | kubeconfig、Maven settings.xml、证书 | `file(credentialsId: ..., variable: ...)` |
| SSH Username with private key | agent SSH、Git SSH、部署到主机 | `sshUserPrivateKey(...)` / `sshagent([...])` |
| Certificate | 双向 TLS 客户端证书 | `certificate(...)` |

```groovy
// 文件：Jenkinsfile（凭据绑定与安全使用示例）
withCredentials([
  usernamePassword(credentialsId: 'harbor-orders-push', usernameVariable: 'REGISTRY_USER', passwordVariable: 'REGISTRY_PASS'),
  string(credentialsId: 'orders-webhook-token', variable: 'WEBHOOK_TOKEN')
]) {
  sh '''
    set -eu
    export DOCKER_CONFIG="$WORKSPACE/.docker"
    mkdir -p "$DOCKER_CONFIG"
    trap 'rm -rf "$DOCKER_CONFIG"' EXIT
    printf '%s' "$REGISTRY_PASS" | docker login registry.example.com -u "$REGISTRY_USER" --password-stdin
  '''
}
```

凭据 ID 用“用途-环境-权限”命名，例如 `harbor-orders-push`、`harbor-orders-readonly`、`agent-ssh-docker-linux-01`；不要让一个高权限凭据被所有 job 共用。凭据值永远不在 Jenkinsfile、日志、构建参数与工单中出现；Jenkins 对控制台输出有掩码，但掩码只匹配原值，分片、编码或写入文件后再打印都可能绕过。

### 5.2 Registry 凭据与防泄漏边界

Harbor 推送用 Username with password（推荐 robot account，只给 `orders` 项目的 push 权限）；Credential ID 是 `harbor-orders-push`。如果使用 Docker Pipeline 的 `docker.withRegistry('https://registry.example.com', 'harbor-orders-push')`，第二个参数填凭据 ID，再用 `docker.build("registry.example.com/orders/orders:${env.GIT_SHA}").push()` 推送，不要直接写用户名密码。

> 边界：`docker.withRegistry` 会用临时 `DOCKER_CONFIG` 目录登录，并在块结束后删除，凭据不落 agent 的 `~/.docker/config.json`；手工 `docker login` 默认写入该文件，多个 job 并发时还会互相覆盖登录态，所以案例用手工时把 `DOCKER_CONFIG` 指向 workspace 下的临时目录，并在 `trap ... EXIT` 中删除。别在 PR 构建里绑定生产推送凭据：GitHub Branch Source 的 fork/不受信任贡献者构建只应拿只读或零凭据，生产发布凭据只给受保护分支（main）和受信任的 Jenkinsfile 路径。

## 六、触发器与多分支流水线

### 6.1 Webhook、Multibranch Pipeline 与轮询

推荐的组合是 **Git Webhook + Multibranch Pipeline**：仓库里的 `Jenkinsfile` 是被执行定义，Multibranch 自动发现分支与 PR，Webhook 在 push/PR 事件时触发分支索引与构建，不再靠每分钟轮询 Git 服务器。

| 触发方式 | 配置位置 | 延迟 | 适用 |
|---|---|---|---|
| GitHub Webhook | 仓库 Settings → Webhooks，URL `https://jenkins.example.com/github-webhook/` | 秒级 | GitHub / GitHub Enterprise Server |
| GitLab Webhook | 仓库 Settings → Webhooks，URL `https://jenkins.example.com/gitlab-webhook/post` | 秒级 | GitLab 自建 |
| Multibranch 分支索引 | Job 配置 Scan Multibranch Pipeline Triggers | 由 Webhook 或定时触发 | 自动发现分支/PR 与 Jenkinsfile |
| `cron` | Jenkinsfile `triggers { cron('H 2 * * *') }` | 定时 | 夜间全量扫描、依赖巡检 |
| `pollSCM` | Jenkinsfile `triggers { pollSCM('H/5 * * * *') }` | 最高 5 分钟 | Webhook 不可达时的兜底 |

`H` 让 Jenkins 用哈希把任务散布到不同分钟，避免整点同时压垮控制器与 Git 服务器；`H/5 * * * *` 表示每 5 分钟窗口内的某个固定分钟。Jenkinsfile 里写 `triggers { cron('H 2 * * *'); pollSCM('H/5 * * * *') }` 作为定时与轮询兜底；Multibranch 的分支扫描周期在 Job 配置的 “Scan Multibranch Pipeline Triggers” 里设，不写在 `triggers` 里。Webhook 与轮询不要同时高频开启，否则同一次 push 可能触发多次索引；Webhook 丢事件时，5 分钟级的分支索引已经足够兜底。

GitHub Enterprise Server 的 Webhook 需要 Jenkins 能从内网访问、证书受信任、Jenkins URL 配置正确。触发器不工作时，先看 Manage Jenkins → System Log → “GitHub Hook Log”（GitLab 看 “GitLab Hook Log”），再对照仓库 Webhook 的 Recent Deliveries 响应码：404 通常是 Job 名/分支源配置不匹配，403 多见于 CSRF 与反向代理头，超时是网络或控制器负载。

### 6.2 PR 与 main 的条件分流

PR 只验证、main 才发布，是成本与安全的最小分工。声明式用 `when` 把条件写进 stage，不要在执行脚本里用 `if [ "$BRANCH_NAME" = main ]` 偷偷判断，否则阶段视图、日志与制品归档都会模糊。

```groovy
// 文件：Jenkinsfile（PR 与 main 条件分流节选）
stage('PR Validation') {
  when { changeRequest() }
  steps { sh './mvnw -B -ntp verify' }
}
stage('Publish Image') {
  when { allOf { branch 'main'; expression { env.CHANGE_ID == null } } }
  steps { echo 'build and push image here' }
}
```

`changeRequest()` 在 GitHub Branch Source 的 PR 构建、GitLab Branch Source 的 MR 构建中为真；`branch 'main'` 匹配目标/分支名为 main 的非 PR 分支构建；再加 `env.CHANGE_ID == null` 是为了把“从 main 开的 PR”与 main 分支本身的构建彻底分开。PR 构建应跳过推送与部署 stage，也不应拿到生产凭据；main 合并后再由 main 分支流水线出镜像，这样 PR 的构建缓存与权限边界都更干净。

## 七、构建、测试与镜像发布

### 7.1 Maven/Node 容器与 parallel stages

单测与接口/静态检查互不共享 `target/` 时，可用 `parallel` 并行；顶层 `agent none` 时每个并行分支自带 agent 与 `checkout scm`，各自拥有独立 workspace，避免并行写同一目录：

```groovy
// 文件：Jenkinsfile（parallel stages 节选，顶层 agent none）
stage('Tests') {
  parallel {
    stage('Unit') {
      agent { docker { image 'maven:3.9-eclipse-temurin-21'; label 'docker-linux'; args '-v maven-repo:/root/.m2' } }
      steps { checkout scm; sh './mvnw -B -ntp -Dmaven.repo.local=/root/.m2/repository test' }
      post { always { junit testResults: '**/target/surefire-reports/TEST-*.xml', allowEmptyResults: true } }
    }
    stage('API') {
      agent { docker { image 'maven:3.9-eclipse-temurin-21'; label 'docker-linux'; args '-v maven-repo:/root/.m2' } }
      steps { checkout scm; sh './mvnw -B -ntp -Dmaven.repo.local=/root/.m2/repository verify -DskipUnitTests=true' }
      post { always { junit testResults: '**/target/failsafe-reports/TEST-*.xml', allowEmptyResults: true } }
    }
  }
}
```

并行分支数量乘以每个分支的 executor 与内存占用，必须小于节点容量；否则不是更快，而是全部排队。Node 项目用 `node:22-bookworm` 镜像执行 `npm ci && npm test`；需要浏览器端到端测试时，用带 Playwright/Chromium 的专用镜像，并给容器加 `--shm-size=1g`，不要把浏览器依赖装进 agent 主机。

### 7.2 JUnit、覆盖率与制品归档

JUnit 插件把 XML 解析为 Tests 页签与趋势；JaCoCo 插件读取 `jacoco.exec` 显示覆盖率趋势；`archiveArtifacts` 把 jar 与报告存到构建记录里，`fingerprint: true` 让“哪个构建产出了哪个 jar、这个 jar 被哪个下游使用”可追溯。Maven 构建要让 `jacoco-maven-plugin` 绑定 `prepare-agent`，并在 `verify` 生成 `target/site/jacoco`；覆盖率门槛用插件 `check` goal 实现，Jenkins 展示不等于门禁。

```groovy
// 文件：Jenkinsfile（测试报告、归档与清理节选）
post {
  always {
    junit testResults: '**/target/*-reports/TEST-*.xml', allowEmptyResults: true
    jacoco execPattern: '**/target/jacoco.exec', classPattern: '**/target/classes', sourcePattern: '**/src/main/java', exclusionPattern: '**/generated/**'
  }
  success {
    archiveArtifacts artifacts: 'target/orders.jar, target/site/jacoco/**', fingerprint: true, allowEmptyArchive: false
  }
  cleanup {
    cleanWs(deleteDirs: true, notFailBuild: true)
  }
}
```

`post` 条件顺序是 `always` → `success`/`failure` → `cleanup`，所以 `always` 里收集报告、`success` 里归档、`cleanup` 里清理不会互相打架。`allowEmptyResults: true` 只避免“构建已失败又因无报告二次报错”，不会让测试失败变成成功——Maven 非零退出已经让 stage 失败；如果构建成功但报告缺失，`junit` 也不会自动失败，所以成功路径上仍要做一次“故意失败测试”自检，确认 Tests 页签有记录。归档 `allowEmptyArchive: false` 会让“本该有 jar 却没有”的成功构建直接失败，这正是制品可追溯的底线。

### 7.3 Docker 构建、推送与版本号

镜像发布要同时满足三点：只在 main 跑、用完整 commit SHA 作 tag、推送后记录 digest 供部署或审计。版本号优先级：完整 commit SHA 用于每次 main 构建与回滚；Git tag（如 `v1.42.0`）用于发布里程碑；`latest` 只给本机试用，生产部署清单禁用可变 tag。

```groovy
// 文件：Jenkinsfile（main 构建并推送镜像节选）
stage('Publish Image') {
  when { allOf { branch 'main'; expression { env.CHANGE_ID == null } } }
  steps {
    withCredentials([usernamePassword(credentialsId: 'harbor-orders-push', usernameVariable: 'REGISTRY_USER', passwordVariable: 'REGISTRY_PASS')]) {
      sh '''
        set -eu
        export DOCKER_CONFIG="$WORKSPACE/.docker" && mkdir -p "$DOCKER_CONFIG" && trap 'rm -rf "$DOCKER_CONFIG"' EXIT
        printf '%s' "$REGISTRY_PASS" | docker login registry.example.com -u "$REGISTRY_USER" --password-stdin
        docker build --pull --label "org.opencontainers.image.revision=$GIT_SHA" -t "$IMAGE" .
        docker push "$IMAGE" && docker inspect --format='{{index .RepoDigests 0}}' "$IMAGE"
      '''
    }
  }
}
```

构建节点需要 Docker CLI 与 daemon 权限；若 stage 运行在顶层 `agent { label 'docker-linux' }` 上，它直接使用 agent 主机的 Docker daemon。不要把 `/var/run/docker.sock` 挂进执行不可信 PR 代码的容器；`Publish Image` 只在 main 运行，PR 构建不接触镜像构建凭据。推送后核对 digest：

```bash
# 文件：终端（工作站，crane 已安装，仓库根目录 main 已更新）
crane digest registry.example.com/orders/orders:"$(git rev-parse HEAD)"
```

预期输出（示例）：

```text
sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08
```

## 八、Shared Library 与模板复用

### 8.1 目录结构与调用方式

多个仓库的 Jenkinsfile 不应各写一套凭据绑定、重试、报告收集与清理逻辑。Shared Library 把通用步骤和流水线模板放进独立 Git 仓库，在 Manage Jenkins → System → Global Pipeline Libraries 注册（例如名字 `platform-ci`，默认版本不写 `main`），Jenkinsfile 通过 `@Library('platform-ci@v1.4.0') _` 显式引用。典型目录：

```text
# 文件：共享库仓库目录结构
platform-ci/
├── vars/mavenTest.groovy, vars/publishImage.groovy   # 全局步骤，文件名即函数名
├── src/com/example/ci/ImageTag.groovy                # 复杂 Groovy 类
└── resources/defaults.yml                           # 默认配置与模板
```

`vars/mavenTest.groovy` 把 Maven 测试与报告收集封装为一个步骤，`try/finally` 确保失败时也收集报告：

```groovy
// 文件：vars/mavenTest.groovy（共享库 platform-ci）
def call(Map cfg = [:]) {
  def goals = cfg.goals ?: 'verify'
  def report = cfg.report ?: '**/target/*-reports/TEST-*.xml'
  try {
    sh "./mvnw -B -ntp -Dmaven.repo.local=/root/.m2/repository ${goals}"
  } finally {
    junit testResults: report, allowEmptyResults: true
  }
}
```

仓库 Jenkinsfile 只需 `@Library('platform-ci@v1.4.0') _` 引入，并把测试阶段 steps 写成 `steps { mavenTest(goals: 'verify') }`；agent 仍由项目 Jenkinsfile 选择（Maven 容器、`reuseNode true` 等），共享库只封装步骤逻辑，不隐式绑定节点与凭据。

### 8.2 版本固定与安全边界

Shared Library 是受信任代码：默认在 Groovy 沙箱之外运行，能调用 Jenkins 控制器 API、读文件、发起网络请求。因此：

- 库仓库的写权限只给平台团队，改动必须代码评审；Jenkinsfile 引用固定 tag 或 commit SHA，不要用 `@main`，升级库先在一个示例项目验证；
- 不要把任何密钥写进库或 `resources`；库里的步骤只接收 credential ID，通过 `withCredentials` 绑定；
- 步骤参数不要直接拼进 `sh` 字符串，尤其来自 PR 的 `parameters`；必须传值时用白名单校验或作为环境变量传入并加引号；
- 只有“所有项目都必须一致”的治理逻辑才放库（凭据绑定、镜像 tag 规则、报告归档、清理）；项目特有的阶段留在各仓库 Jenkinsfile，避免库变成一个没人敢改的巨型模板。

## 九、安全、权限与备份

### 9.1 脚本沙箱与权限矩阵

Jenkinsfile 与共享库都能执行 Groovy，这是 Jenkins 最大的攻击面。声明式流水线默认在 Groovy Sandbox 中运行，非管理员脚本调用 `java.io.File`、`Runtime.exec` 等未签名 API 会被拒；管理员在 Manage Jenkins → In-process Script Approval 审批签名，每次审批都等于扩大所有脚本的权限。不要关闭沙箱，不要批量批准 `java.lang.Runtime`、`groovy.lang.GroovyShell`、`java.io.File` 这类宽签名；需要能力就封装进受控的共享库步骤或插件。

权限用 `role-strategy` 做最小集合，禁止继续使用 “Anyone can do anything”：

| 角色 | 建议权限 | 边界 |
|---|---|---|
| anonymous / 普通开发 | Job Read、Workspace Browse（不登录无权限） | 不能看凭据页、不能改系统配置 |
| developer | Job Read、Job Build、Job Cancel、Job Workspace | 只能构建与查看日志；不能配置 job 或凭据 |
| maintainer | developer + Job Configure（限定文件夹/项目）、Credentials 限定范围 | 不能安装插件、不能改全局安全 |
| release-manager | 受保护 job 的 Build + 凭据使用 | 不直接读凭据明文，只能触发绑定凭据的 job |
| admin | Overall Administer、凭据全局管理、插件管理 | 独立账号 + MFA/SSO，日常不用 admin 做构建 |

其他基线：关闭匿名读取；管理员与普通用户分离，给自动化单独 API Token（不复用个人密码）；启用 CSRF Protection 并正确配置 Jenkins URL；Configure Global Security 里把代理（agent）到控制器的访问设为受限，不运行不可信 agent；不把 Docker socket 挂进控制器；所有插件来自官方更新中心并锁定版本。GitHub Branch Source 对 fork PR 配置信任策略（Trusted users / Trusted permissions），不受信任的 PR 不给生产凭据。

### 9.2 备份 $JENKINS_HOME

`$JENKINS_HOME` 包含 `config.xml`、`jobs/`、`nodes/`、`users/`、`plugins/`、`credentials.xml` 与 `secrets/`。其中 `secrets/` 是凭据加密密钥与 HMAC 密钥，必须和 `credentials.xml` 一起备份、一起恢复；备份文件本身等于整套 Jenkins 的身份，权限收紧并加密后异机保存。`workspace/` 与 `caches/` 可从 Git 与镜像重建，不必每次备份。发行版包安装的 `$JENKINS_HOME` 默认在 `/var/lib/jenkins`：

```bash
# 文件：终端（Jenkins 主机，维护窗口内停服务做一致性备份）
sudo systemctl stop jenkins
sudo install -d -m 700 /backup/jenkins
sudo tar --exclude='./workspace' --exclude='./caches' --exclude='./logs' \
  -C /var/lib/jenkins -czf "/backup/jenkins/jenkins-home-$(date +%F-%H%M).tar.gz" .
sudo chmod 600 /backup/jenkins/jenkins-home-*.tar.gz
sudo systemctl start jenkins
ls -lh /backup/jenkins | tail -n 2
```

预期输出（示例）：

```text
-rw------- 1 root root 18M Dec 17 02:00 jenkins-home-2026-12-17-0200.tar.gz
```

Docker 安装备份同一命名卷：`docker run --rm -v jenkins_home:/data:ro -v /backup/jenkins:/backup alpine tar -C /data -czf /backup/jenkins/jenkins-home-$(date +%F).tar.gz .`（需把 `/backup` 挂进临时容器并保证容器用户对卷有读权限；更稳的是存储层快照）。备份策略：每天增量/每周全量、保留 4 周、异机或对象存储、加密；每季度在 staging 恢复一次并验证管理员能登录、凭据可用、Multibranch 能扫描。恢复时保持 Jenkins 版本与插件版本一致，否则先恢复同版本镜像再升级。

### 9.3 插件与控制器升级

升级顺序：先在 staging 恢复生产备份、升级控制器 LTS、再升级插件，跑通一条真实流水线后再动生产。生产镜像把插件清单写进文件并锁定版本，禁止在界面里随手点“自动更新”：

```dockerfile
# 文件：Dockerfile.jenkins（自定义控制器镜像，插件版本锁定后写入 plugins.txt）
FROM jenkins/jenkins:lts-jdk21
COPY plugins.txt /usr/share/jenkins/ref/plugins.txt
RUN jenkins-plugin-cli --plugin-file /usr/share/jenkins/ref/plugins.txt
```

`plugins.txt` 先按名称安装，验证后在每行末尾加 `:版本号` 固定（用 `jenkins-plugin-cli --list` 查看当前版本），并保留上一版镜像 tag 作为回滚。插件不兼容常见于控制器升级后插件尚未适配，或插件依赖更新的核心；升级前读安全公告与插件变更日志，升级后检查 Manage Jenkins → Plugins 的警告与 `jenkins.log` 中的 `SEVERE`。回滚以镜像 tag + `$JENKINS_HOME` 备份为准，不要在生产上直接删 `.jpi` 试错。

## 十、排障现场手册

### 10.1 现象速查表

| 现象 | 原因 | 第一条检查 |
|---|---|---|
| agent 显示离线 | Java 版本不匹配、SSH 凭据错、主机密钥变化、443/50000 不通、时钟偏差 | 看节点页面左侧的 agent 日志；agent 主机 `java -version` 与到控制器的连通性 |
| 构建一直 pending，提示 Waiting for next available executor | 所有 executor 忙、标签不匹配、节点离线、控制器 executor 为 0 | 打开 `/computer/` 看在线与空闲数；对比 job 的 `label` 与节点标签 |
| workspace 磁盘满 | 没配 `buildDiscarder`、workspace 未清理、Docker 镜像/构建缓存堆积、日志过大 | 在控制器与 agent 上 `df -h`；`du -sh` 定位 workspace 与 Docker 目录 |
| 权限拒绝（Permission denied） | 容器以 root 写 workspace、`jenkins` 用户不在 docker 组、凭据在别的文件夹作用域、文件被上次 root 构建占用 | agent 上 `id`、`ls -ln` 看属主；job 日志看是文件写入还是 `docker` 命令被拒 |
| 节点挂死，构建不结束也不超时 | agent Docker daemon 卡住、磁盘 I/O 或负载过高、进程僵死、超时策略缺失 | agent 上 `uptime`、`df -h`、`docker ps`；看节点日志，必要时重启 agent 服务 |
| 插件不兼容/升级后起不来 | 插件依赖新核心、旧插件在新控制器上报 `NoSuchMethodError`、插件间冲突 | `docker logs jenkins` 或 `/var/log/jenkins/jenkins.log` 搜第一个异常；对照 Plugins 页警告 |
| 测试报告缺失，Tests 页签空白 | `junit` 路径 glob 错、放在失败的 `sh` 之后没执行、在 `cleanWs` 之后才收集、glob 未覆盖模块 | 控制台搜 `Recording test results` / `No test report files were found`；核对 `**/target/*-reports/TEST-*.xml` |
| 制品没归档或下游拿不到 | 归档路径错、`post` 顺序在 `cleanWs` 之后、未开 `fingerprint`、归档前 workspace 已被换 | 看控制台 `Archiving artifacts`；检查 `target/orders.jar` 与归档 URL |
| 推镜像 401/403 | 凭据 ID 不存在或作用域不对、Harbor robot 无 push 权限、登录未成功但脚本继续 | 看 `withCredentials` 与 `docker login` 输出；确认凭据在 job 所在文件夹可见 |
| Webhook 不触发或返回 403/404 | URL 少了 `/github-webhook/`、Jenkins URL 配错、CSRF 代理兼容未开、反向代理未传 `X-Forwarded-*`、分支源未扫描到 Jenkinsfile | Manage Jenkins 的 Hook Log 与仓库 Webhook 的 Recent Deliveries；在服务器上 `curl` Jenkins URL |
| `No such DSL method` 或 `NotSerializableException` | 缺少插件提供的步骤，或把不可序列化对象/闭包放进流水线状态 | 看 Compile 错误行与已装插件；把复杂逻辑移入 `script` 局部变量或共享库 |
| 只有 PR 触发却跑了发布 stage | `when` 只写了 `branch 'main'` 或没写，PR 从 main 开出被误匹配 | 检查 `when { allOf { branch 'main'; expression { env.CHANGE_ID == null } } }` |
| 构建成功但没推镜像 | `when` 条件不命中、凭据变量为空、Dockerfile 的 jar 路径不对、构建上下文被 `.dockerignore` 排除 | 看 `Publish Image` 是否 skipped 或 log 中 `docker build` 报错 |

### 10.2 Agent、磁盘与报告的命令排查

先通过管理员 API 看节点与队列，不靠猜。用 API Token 写入 `~/.netrc`（权限 600，权限只给当前用户），不要在命令行里拼密码：

```bash
# 文件：终端（工作站，~/.netrc 已配置 Jenkins API Token）
curl -fsS --netrc-file ~/.netrc \
  "$JENKINS_URL/computer/api/json?tree=computer[displayName,offline,temporarilyOffline,numExecutors,idle]" \
  | jq -r '.computer[] | [.displayName, .offline, .numExecutors, .idle] | @tsv'
```

预期输出（示例）：

```text
built-in        false   0       false
docker-linux-01 false   4       true
docker-linux-02 true    4       false
```

第二行离线节点要立刻看节点日志（`/computer/<node>/log`）与 agent 主机的 systemd/容器日志；`idle=false` 且队列持续增长说明 executor 不够或构建挂死。磁盘与容器层在 agent 主机上查：

```bash
# 文件：终端（agent 主机）
df -h /home/jenkins /var/lib/docker
docker system df
```

预期输出（示例）：

```text
Filesystem      Size  Used Avail Use% Mounted on
/dev/sdb1       200G  168G   32G  85% /home/jenkins
TYPE            TOTAL     ACTIVE    SIZE      RECLAIMABLE
Images          142       12        48.6GB    39.2GB (80%)
Build Cache     310       0         11.4GB    11.4GB
```

`workspace` 或 Docker 占满时先 `du -sh /home/jenkins/workspace/* | sort -h | tail` 找大户，确认没有正在运行的构建后清理旧 workspace；Docker 清理只用 `docker image prune -a --filter "until=168h"` 这类带过滤条件的命令，不要在 agent 上执行无条件的 `docker system prune -a --volumes`。报告缺失时不要只盯控制器：Docker agent 的 workspace 位于对应 agent 主机或 Docker 卷中，要到运行该 stage 的节点上确认 `target/*-reports/TEST-*.xml` 是否生成，再检查 `junit` 是否在失败路径执行，以及 glob 是否覆盖多模块路径。

### 10.3 失败模式与修复验证

- 失败构建 Test 页签为空：`junit` 写在 `sh` 之后的同一 `steps` 里，测试失败时没执行；移到 `post { always }`，用故意失败的测试确认失败构建仍显示测试结果。
- 成功构建归档为空：`cleanWs` 放在 `always` 而非 `cleanup`，先删了文件；调整 `post` 顺序后确认 `target/orders.jar` 出现在构建 Artifacts 中。
- agent 反复离线：agent 的 JDK 仍是 17，控制器升级到要求 JDK 21 的 LTS 后无法通信；统一 agent JDK 并加节点标签 `jdk21`，升级后逐台验证 `curl` 与构建。
- Webhook 全 403：反向代理没传 `X-Forwarded-Proto` 且 Jenkins URL 仍是 `http://localhost:8080`；先修代理头与 Jenkins URL，再开启 CSRF “Enable proxy compatibility”，用仓库 Webhook 的 Redeliver 验证。
- 升级插件后控制器起不来：没有预发验证和快照；恢复上一版镜像与 `$JENKINS_HOME` 快照，之后按 9.3 节先 staging 验证并锁定插件版本。

## 十一、最佳实践案例

![Jenkins持续集成流水线案例执行流程](./assets/04-Jenkins持续集成流水线/03-案例执行流程.svg)

### 11.1 案例背景

一个 15 人订单团队，Spring Boot 3.5 + Java 21 + Maven 单仓库，代码托管在内网 GitHub Enterprise Server，镜像库是内网 Harbor，因客户要求所有构建不得出内网，继续使用自建 Jenkins LTS（同时还有若干遗留自由式任务，暂不迁移）。现状：开发机手工打包，合并前没有强制测试，镜像 tag 用 `latest`，线上回滚找不到对应 commit。目标：PR 只跑测试并回传 JUnit/JaCoCo 报告，不推镜像；main 合并后构建并推送 `registry.example.com/orders/orders:<完整 SHA>`，归档 jar 与覆盖率报告；Webhook 秒级触发；所有凭据只存在 Jenkins Credentials 与 Harbor robot account，不出现在 Jenkinsfile 里。约束：控制器 executor 为 0，构建落在带 Docker 的静态 agent `docker-linux-01`（4 个 executor），不需要额外动态云资源。

### 11.2 案例实操

目录结构：

```text
# 文件：仓库目录结构
orders/
├── Jenkinsfile
├── Dockerfile
├── .dockerignore
├── pom.xml
├── mvnw
└── src/
    ├── main/java/com/example/orders/
    ├── test/java/com/example/orders/
    └── test/java/com/example/orders/api/
```

`Dockerfile` 只保留 JRE 与非 root 用户，jar 由 `Build & Test` 阶段产出；`.dockerignore` 排除 `.git`、`.m2` 与 `target/*` 但保留 `!target/orders.jar`：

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

完整的声明式 `Jenkinsfile`：

```groovy
// 文件：Jenkinsfile
pipeline {
  agent { label 'docker-linux' }
  options {
    timestamps()
    timeout(time: 25, unit: 'MINUTES')
    disableConcurrentBuilds()
    buildDiscarder(logRotator(numToKeepStr: '30', artifactNumToKeepStr: '10'))
  }
  environment {
    MAVEN_CLI_OPTS = '-B -ntp -Dmaven.repo.local=/root/.m2/repository'
    REGISTRY       = 'registry.example.com'
    IMAGE_REPO     = 'orders/orders'
  }
  stages {
    stage('Checkout') {
      steps {
        checkout scm
        script {
          env.GIT_SHA = sh(script: 'git rev-parse HEAD', returnStdout: true).trim()
          env.IMAGE = "${env.REGISTRY}/${env.IMAGE_REPO}:${env.GIT_SHA}"
        }
      }
    }
    stage('Build & Test') {
      agent {
        docker {
          image 'maven:3.9-eclipse-temurin-21'
          args '-v maven-repo:/root/.m2'
          reuseNode true
        }
      }
      steps {
        sh './mvnw $MAVEN_CLI_OPTS verify'
      }
    }
    stage('Publish Image') {
      when {
        allOf {
          branch 'main'
          expression { env.CHANGE_ID == null }
        }
      }
      steps {
        withCredentials([usernamePassword(credentialsId: 'harbor-orders-push', usernameVariable: 'REGISTRY_USER', passwordVariable: 'REGISTRY_PASS')]) {
          sh '''
            set -eu
            export DOCKER_CONFIG="$WORKSPACE/.docker"
            mkdir -p "$DOCKER_CONFIG"
            trap 'rm -rf "$DOCKER_CONFIG"' EXIT
            printf '%s' "$REGISTRY_PASS" | docker login "$REGISTRY" -u "$REGISTRY_USER" --password-stdin
            docker build --pull --label "org.opencontainers.image.revision=$GIT_SHA" -t "$IMAGE" .
            docker push "$IMAGE"
            docker inspect --format='{{index .RepoDigests 0}}' "$IMAGE"
          '''
        }
      }
    }
  }
  post {
    always {
      junit testResults: '**/target/*-reports/TEST-*.xml', allowEmptyResults: true
      jacoco execPattern: '**/target/jacoco.exec', classPattern: '**/target/classes',
             sourcePattern: '**/src/main/java', exclusionPattern: '**/generated/**'
    }
    success {
      archiveArtifacts artifacts: 'target/orders.jar, target/site/jacoco/**',
                       fingerprint: true, allowEmptyArchive: false
    }
    cleanup {
      cleanWs(deleteDirs: true, notFailBuild: true)
    }
  }
}
```

POM 的测试分工与 GitLab CI 案例同构：surefire 跑单元测试，failsafe 在 `verify` 跑 `*IT`，JaCoCo 的 `prepare-agent` 与 `report` 生成 `target/site/jacoco`；`Build & Test` 阶段执行 `verify`，因此单测与接口测试都跑、jar 已生成、覆盖率报告可归档，无需再重复一次 `mvn package`。

第二步，Jenkins 配置：

1. 控制器 Built-In Node executor 设为 0；新增静态 agent `docker-linux-01`，标签 `docker-linux jdk21 docker`，4 个 executor，远程目录 `/home/jenkins/agent`，SSH 用专门凭据；agent 主机装 JDK 21、Docker Engine，并把 `jenkins` 用户加入 `docker` 组。
2. New Item → Multibranch Pipeline，名字 `orders`；Branch Sources 选 GitHub，填 GitHub Enterprise Server API 地址与凭据，Behavior 勾选 “Discover branches” 与 “Discover pull requests from origin”（按团队是否接受 fork 再决定是否加 forks）；Build Configuration 选 “by Jenkinsfile”，Script Path 为 `Jenkinsfile`；Scan 触发器可设 `H/5 * * * *` 作为 Webhook 兜底。
3. 在 `orders` 文件夹的 Credentials 里新增 Username with password：ID `harbor-orders-push`，值是 Harbor robot account（只给 `orders` 项目 push/pull）；在 GitHub Enterprise Server 仓库添加 Webhook：`https://jenkins.example.com/github-webhook/`，Content type 选 `application/json`，事件至少包含 push 与 pull request；确认 Jenkins URL 与 CSRF 代理兼容设置正确。
4. 打开一个 PR 验证：Webhook 触发 `orders` 的 PR 构建，只有 `Checkout` 与 `Build & Test` 运行，`Publish Image` 被 `when` 跳过；合并到 main 后再触发 main 分支构建，`Publish Image` 执行并推送镜像。

第三步，验证 PR 与 main 的构建结果。查看 main 最近一次构建：

```bash
# 文件：终端（工作站，main 已合并，~/.netrc 已配置 API Token）
curl -fsS --netrc-file ~/.netrc \
  "$JENKINS_URL/job/orders/job/main/lastBuild/api/json?tree=number,result,artifacts[relativePath]" \
  | jq -r '"#\(.number) \(.result)", (.artifacts[].relativePath // empty)'
crane digest registry.example.com/orders/orders:"$(git rev-parse HEAD)"
```

预期输出（示例）：

```text
#128 SUCCESS
target/orders.jar
target/site/jacoco/index.html
sha256:4d2c7a1e9b0f3c58d6e2a4b7c9f1e0d3a6b8c2f4e7d9a1b3c5e7f9a2b4c6d8e0
```

第四步，验证门禁与失败路径：在功能分支故意加一个失败用例并开 PR，确认 PR 构建变为 FAILURE、Tests 页签仍显示 JUnit 失败用例、`Publish Image` 没有运行，main 没有任何新镜像。验证完删除失败提交。这一步确保“测试失败不会推送镜像”与“失败也有报告”同时成立。

### 11.3 案例结果

结果（示例）：PR 构建平均 2 分 50 秒（Maven 缓存卷命中后依赖下载约 10 秒）；main 构建加镜像推送平均 4 分 30 秒；镜像约 190 MB，只含 JRE 与 jar，tag 为完整 commit SHA；每次成功构建归档 `orders.jar` 与 JaCoCo 报告，失败构建保留 JUnit 失败用例供排查。上线后一个季度：拦截红 PR 9 次；Webhook 触发把合并前等待从轮询时代的平均 6 分钟降到 20 秒内；Harbor 中每个镜像都能对应到 `orders` 构建号与 commit；一次回滚直接使用上一成功构建的 SHA tag，1 分 50 秒恢复。

失败模式与复盘：

- 第一版为省事在控制器上跑构建，一次大镜像构建把控制器内存打满导致全站不可用；把 Built-In Node executor 调为 0、构建全部迁到 `docker-linux-01` 后恢复稳定，控制器只做调度。
- 第一版把 `junit` 放在 `sh './mvnw verify'` 后面，测试失败时报告丢失；移到 `post { always }` 后，失败构建也能在 Tests 页签看到根因。
- 初次配置 Webhook 全部返回 403，原因是 Nginx 没传 `X-Forwarded-Proto` 且 Jenkins URL 仍是 `http://localhost:8080`；补代理头、改 Jenkins URL、开启代理兼容后 Redeliver 成功。之后把 Webhook 403 列为上线检查项。
- 有次在界面点插件自动更新，重启后控制器起不来；按备份恢复 `$JENKINS_HOME` 并回退镜像后才恢复。复盘后禁止生产界面自动更新，插件清单进 `plugins.txt`，升级只在 staging 验证后发布。
- 早期 `Publish Image` 的 `when` 只写了 `branch 'main'`，从 main 开出的 PR 在部分 branch source 配置下被误匹配并尝试推镜像；改为 `allOf { branch 'main'; expression { env.CHANGE_ID == null } }` 后，PR 只跑验证，main 才发布。Jenkins 的稳定运行靠的不是某个插件，而是节点隔离、固定版本、备份恢复演练与每次失败后的规则固化。
