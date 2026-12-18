---
title: "Docker容器引擎"
category: "07-运维"
---

# Docker容器引擎

> 本篇介绍 Docker 的环境配置、镜像构建、容器运行、数据卷、网络、Compose 编排、运行原理与生产部署运维。
>
> 学习后可独立完成 Spring Boot + Redis + Nginx 应用的容器化部署、发布回滚、数据备份与故障排查。

## 一、概述

### 1.1 技术全景

![Docker 技术全景](./assets/01-Docker容器引擎/01-技术全景.svg)

- **重点掌握（绿色）**：Dockerfile、镜像与镜像仓库、容器运行、数据卷、网络、Compose；
- **上线前补齐（橙色）**：日志轮转、资源限制、非 root 与权限、健康检查、发布与回滚、故障排查；
- **理解即可（蓝色）**：CLI → dockerd → containerd → runc 调用链，Namespace、cgroup 与写时复制；
- **本篇不展开（灰色）**：Kubernetes 集群编排、Docker Swarm、多机调度与跨机高可用。

### 1.2 Docker 是什么

Docker 是容器引擎：将应用及其运行依赖封装为镜像，并在宿主机上以容器方式运行和管理。

它解决的核心问题是环境一致性：同一镜像在开发机、CI 与生产环境的行为一致，不依赖手工同步 JDK、系统库和启动步骤。容器共享宿主机内核，启动快、开销低，可快速创建、停止和删除。

### 1.3 核心概念

- **镜像**：只读模板，包含程序、运行环境、依赖和启动命令；
- **容器**：镜像的运行实例，一个镜像可启动多个容器；
- **镜像仓库**：集中存放镜像的服务，如 Docker Hub、Harbor 或云厂商镜像仓库；
- **Dockerfile**：定义镜像构建过程的脚本。

### 1.4 与虚拟机、Kubernetes 的区别

| 对象 | 定位 | 与 Docker 的差异 |
|---|---|---|
| 虚拟机 | 虚拟化整台机器 | 隔离性强、资源开销较高；容器共享宿主机内核，启动快、开销低 |
| Docker | 单机镜像构建与容器运行 | 适用于开发机、CI 与单机部署 |
| Kubernetes | 多机调度、扩缩容、自愈与服务编排 | 通过 CRI 对接 containerd，节点无需安装 Docker |

> 边界：Docker 不负责多机调度、跨机高可用与配置管理，这些由 Kubernetes、GitOps 与配置中心承担。单机场景无需引入 Kubernetes。

---

## 二、安装与配置

### 2.1 版本基线

> 版本基线（2026-11）：Docker Engine 29.x、containerd 2.x、BuildKit 默认启用、Compose v2（`docker compose` 子命令）、OCI 镜像规范 1.1；示例环境以 Ubuntu 24.04/26.04 LTS 和 Rocky Linux 9/10 为主。

`docker-compose`（带连字符）为旧版 Python 实现，新环境统一使用 `docker compose` 子命令。

### 2.2 Ubuntu 安装

```bash
# 1) 安装 CA 证书与下载工具
sudo apt-get update
sudo apt-get install -y ca-certificates curl

# 2) 添加 Docker 官方 GPG 密钥
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc

# 3) 添加官方软件源
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] \
https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo $VERSION_CODENAME) stable" \
  | sudo tee /etc/apt/sources.list.d/docker.list > /dev/null

# 4) 安装 Docker Engine、CLI、containerd、Buildx 和 Compose 插件
sudo apt-get update
sudo apt-get install -y docker-ce docker-ce-cli containerd.io \
  docker-buildx-plugin docker-compose-plugin
```

其他平台：

```bash
# Rocky Linux 9/10
sudo dnf -y install dnf-plugins-core
sudo dnf config-manager --add-repo https://download.docker.com/linux/centos/docker-ce.repo
sudo dnf install -y docker-ce docker-ce-cli containerd.io \
  docker-buildx-plugin docker-compose-plugin
sudo systemctl enable --now docker

# macOS：Docker Desktop 或 Homebrew Cask
brew install --cask docker
```

| 系统 | 安装方式（示例） | 说明 |
|---|---|---|
| macOS | Docker Desktop 或 `brew install --cask docker` | 容器运行在轻量 Linux 虚拟机里，适合开发 |
| Windows | `winget install Docker.DockerDesktop` | 先启用 WSL2；适合开发，不用于生产服务器 |
| Linux 服务器 | Docker 官方 apt/dnf 仓库 | 生产环境优先官方仓库，不用系统自带旧包 |

### 2.3 服务启动与用户权限

```bash
# 设置开机自启并立即启动
sudo systemctl enable --now docker

# 验证 Client 和 Server 都有输出
docker version

# 把可信用户加入 docker 组，重新登录后生效
sudo usermod -aG docker "$USER"
newgrp docker
```

```text
Client: Docker Engine - Community
 Version:           29.0.0

Server: Docker Engine - Community
 Engine:
  Version:          29.0.0
```

> 警告：`docker` 组等价于宿主机 root 权限：可运行容器并挂载任意目录，进而读写宿主机文件。多用户主机仅授予可信用户，公共环境保留 `sudo` 并审计。

`docker version` 仅有 Client 输出表示 dockerd 未启动；出现 `permission denied while trying to connect to the Docker daemon socket` 时，先检查服务状态，再确认当前用户属于 `docker` 组或命令使用了 `sudo`。

---

## 三、快速开始

本章验证 Docker 环境，并覆盖镜像拉取、容器运行、端口映射与日志查看。

### 3.1 运行 hello-world

```bash
# 拉取并运行官方 hello-world 镜像，--rm 表示结束后删除容器
docker run --rm hello-world
```

输出示例：

```text
Hello from Docker!
This message shows that your installation appears to be working correctly.
```

### 3.2 Nginx 与端口映射

```bash
# 后台运行 nginx：-d 后台，--name 起名，-p 把宿主 8080 转发到容器 80
docker run -d --name web -p 8080:80 nginx:1.27-alpine

# 访问宿主机 8080，应该看到 Nginx 欢迎页
curl -I http://127.0.0.1:8080

# 查看容器日志
docker logs web

# 查看容器状态
docker ps

# 停止并清理容器
docker stop web
docker rm web
```

输出示例（节选）：

```text
HTTP/1.1 200 OK
Server: nginx/1.27.x
Content-Type: text/html
```

> 说明：`docker run` 会自动拉取本地不存在的镜像，该步骤同时验证镜像拉取、容器启动、端口映射与网络；容器启动后立即退出时，通过 `docker logs web` 查看错误。

---

## 四、核心知识

### 4.1 镜像与 Dockerfile

#### 4.1.1 镜像分层与命名

镜像由多个只读层叠加，每条 Dockerfile 指令通常产生一层；容器运行时在最上面加一个可写层，写时复制。

![镜像分层](./assets/01-Docker容器引擎/02-镜像分层.svg)

由此可得：

- 多个镜像可以共享基础层和依赖层，拉取和存储都省；
- 层是缓存的单位，Dockerfile 指令顺序决定构建速度，不常变的放前面，常变的源码放后面。

镜像全名结构：`registry/repo:tag`，例如 `registry.example.com/team/order-api:1.0.0`；省略 registry 默认 `docker.io`，省略 tag 默认 `latest`。生产环境禁用 `latest`（标签可变，不可复现）；需要精确固定版本时使用 digest：

```bash
# 拉取镜像并取出 RepoDigests 中的 sha256 摘要
docker pull nginx:1.27-alpine
DIGEST=$(docker inspect --format '{{index .RepoDigests 0}}' nginx:1.27-alpine | cut -d@ -f2)
echo "$DIGEST"

# 用 名字@摘要 精确拉取，不受同名 tag 被覆盖影响
docker pull "nginx@$DIGEST"
```

> 说明：镜像不是压缩包，而是按层组织的只读文件系统与配置；容器对可写层的修改不会影响镜像，删除容器后可写层随之丢弃。

#### 4.1.2 Dockerfile 编写

以 Spring Boot 3.5 / Java 21 的 `order-api` 为例，假设已通过 Maven 构建出 `target/order-api.jar`，在项目根目录创建 `Dockerfile`：

```dockerfile
# 基础运行镜像：已经包含 Java 21 运行时
FROM eclipse-temurin:21-jre

# 容器内工作目录
WORKDIR /app

# 把本机构建好的 jar 复制进镜像
COPY target/order-api.jar app.jar

# 声明应用监听端口（仅文档声明，不负责宿主机映射）
EXPOSE 8080

# 容器启动时执行的命令，数组形式不经过 Shell 解析
ENTRYPOINT ["java", "-jar", "app.jar"]
```

项目根目录的 `.dockerignore`：

```text
.git
.idea
*.log
```

> 说明：`target/` 不能排除，因为上面的 Dockerfile 需要把本机构建好的 `target/order-api.jar` 复制进镜像；多阶段构建在容器内完成编译，构建上下文才应排除 `target/`（见 4.1.3）。

构建并启动：

```bash
# 构建镜像：-t 指定名字和版本，最后的点表示当前目录是构建上下文
docker build -t order-api:0.1 .

# 查看本地镜像
docker images order-api

# 后台启动容器：-d 后台，--name 起名，-p 把宿主 8080 映射到容器 8080
docker run -d --name order-api -p 8080:8080 order-api:0.1

# 访问健康检查接口，确认应用启动成功
curl -fsS http://127.0.0.1:8080/health

# 查看容器日志
docker logs --tail 50 order-api

# 停止并删除容器（先 stop 给应用优雅退出的机会，再 rm）
docker stop order-api
docker rm order-api
```

输出示例：

```text
{"status":"UP"}

2026-11-13 10:21:08.312  INFO 1 --- [main] ... Started OrderApiApplication in 4.2 seconds
```

常见构建与运行错误：

| 现象 | 常见原因 | 第一条检查 |
|---|---|---|
| `docker build` 报 `COPY failed: file not found` | 没先执行 `mvn package`，或路径写错 | 看 `target/` 下是否有 `order-api.jar` |
| `docker run` 后立刻退出 | 应用启动异常、端口已被占用或内存不足 | `docker logs <容器>` |
| 容器在运行但 curl 不通 | 应用只监听 `127.0.0.1`，或端口没映射 | `docker port <容器>` + `docker logs <容器>` |
| 访问报 `Connection refused` | 容器里的应用没有启动成功 | `docker exec <容器> ps -ef` 看进程 |

> 注意：`EXPOSE` 仅声明应用端口，不会映射到宿主机；端口映射由 `docker run -p 宿主机端口:容器端口` 或 Compose 的 `ports` 完成。

#### 4.1.3 多阶段构建与缓存

生产镜像通常把“构建环境”和“运行环境”分开：JDK、Maven、源码只在构建阶段存在，最终镜像只保留 JRE 和 jar。

```dockerfile
# syntax=docker/dockerfile:1

# ---- 构建阶段：包含 JDK 和 Maven，最终镜像不会保留这一阶段 ----
FROM eclipse-temurin:21-jdk-jammy AS build
WORKDIR /src

# 先复制 Maven 配置和依赖描述：只改 src 时依赖层可复用
COPY mvnw .
COPY .mvn .mvn
COPY pom.xml .
RUN --mount=type=cache,target=/root/.m2 ./mvnw -q dependency:go-offline

# 再复制源码并打包：源码变化只会让这一层和后面的层失效
COPY src src
RUN --mount=type=cache,target=/root/.m2 ./mvnw -q package -DskipTests

# ---- 运行阶段：只带 JRE、jar 和非 root 用户 ----
FROM eclipse-temurin:21-jre-jammy
RUN apt-get update \
 && apt-get install -y --no-install-recommends curl \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --system --uid 1001 app
WORKDIR /app
COPY --from=build --chown=app:app /src/target/order-api.jar app.jar
USER app
EXPOSE 8080
ENV JAVA_OPTS="-XX:MaxRAMPercentage=75"
HEALTHCHECK --interval=15s --timeout=3s --retries=3 \
  CMD curl -fsS http://127.0.0.1:8080/health || exit 1
ENTRYPOINT ["sh", "-c", "exec java $JAVA_OPTS -jar app.jar"]
```

多阶段构建在容器内编译，项目根目录的 `.dockerignore` 需要加入 `target/` 与 `.git/`，避免宿主机旧产物进入构建上下文。

构建与验证：

```bash
# Docker 29.x 默认使用 BuildKit，不需要再手工设置 DOCKER_BUILDKIT=1
docker build -t order-api:1.0.0 .
docker images order-api:1.0.0

# 查看镜像分层，定位是哪一层变大
docker history order-api:1.0.0
```

关键点：

- 多阶段构建：最终镜像仅保留 JRE 与 jar，不包含 JDK、Maven 和源码，体积由 GB 级降至数百 MB；
- 先复制 `pom.xml` 再复制 `src`：源码变化只使后续层缓存失效，依赖层可复用；
- 在生成缓存的同一层清理 apt 缓存：下层删除文件不会缩小上层镜像；
- `--mount=type=cache` 使用 BuildKit 缓存挂载，适合 Maven `~/.m2`、npm cache 等构建缓存；
- `USER app` 以非 root 用户运行；`HEALTHCHECK` 向编排层报告应用可用性；
- `exec java ...` 让 Java 进程成为容器 PID 1，`docker stop` 发送的 SIGTERM 能直接送达应用，保证优雅退出。

> 边界：`docker buildx build --platform linux/amd64,linux/arm64` 支持多平台构建，跨架构通常依赖 QEMU 模拟，速度较慢且受基础镜像支持情况限制；默认 docker 驱动只能构建当前平台，多平台构建需创建 `docker-container` 驱动的 builder。

### 4.2 容器运行

#### 4.2.1 容器生命周期与常用操作

```bash
# 后台运行并设置常用参数
docker run -d \
  --name order-api \
  --restart unless-stopped \
  -p 8080:8080 \
  --memory 512m --cpus 1.0 \
  order-api:1.0.0

# 常用管理命令
docker ps                            # 运行中的容器
docker ps -a                         # 包含已退出容器，查退出码用
docker logs --tail 100 -f order-api  # 跟踪日志
docker exec -it order-api sh         # 进容器看现场
docker inspect order-api             # 查看完整配置和挂载/网络/状态
docker stop order-api && docker rm order-api
```

| 参数 | 作用 | 默认行为 |
|---|---|---|
| `-d` | 后台运行 | 前台占用终端 |
| `--name` | 容器名 | 随机名 |
| `--restart` | 重启策略 | `no` |
| `-p` | 端口映射 `宿主:容器` | 不映射外部不可见 |
| `-v` | 挂载卷或绑定目录 | 容器删除数据丢失 |
| `--memory` / `--cpus` | 资源上限 | 不限制 |

退出码是首要诊断依据：

| 退出码/状态 | 含义 | 第一条检查 |
|---|---|---|
| `exit 0` | 正常退出 | 是否符合预期（一次性任务） |
| `exit 1` | 应用自身错误 | `docker logs` 看异常栈 |
| `exit 137` | 收到 SIGKILL，常见是内存超限 OOM | `docker inspect` 看 `OOMKilled` 与内存限制 |
| `exit 125/126/127` | Docker 或命令本身问题 | 检查 `docker run` 参数和入口命令 |
| `unhealthy` | 健康检查失败 | 进容器手工执行健康检查 |

```bash
# 查看退出码、是否被 OOM Kill
docker inspect order-api \
  --format 'status={{.State.Status}} exit={{.State.ExitCode}} oom={{.State.OOMKilled}}'

# 查看一次性资源快照
docker stats --no-stream order-api
```

> 警告：`docker rm -f` 直接发送 SIGKILL，应用没有清理时间，数据库类容器可能损坏数据；应先 `docker stop`（默认 10 秒优雅退出，应用需处理 SIGTERM）再 `docker rm`。

#### 4.2.2 端口映射

![端口映射链路](./assets/01-Docker容器引擎/03-端口映射链路.svg)

容器运行但外部无法访问时，按链路逐段排查：

```bash
# 第一步：确认端口映射存在，能看到 0.0.0.0:8080 -> 8080/tcp
docker port order-api

# 第二步：在容器内部 curl 自己，排除应用没监听/启动失败
docker exec order-api curl -fsS http://127.0.0.1:8080/health

# 第三步：在宿主机访问映射端口，排除宿主机防火墙
curl -v http://127.0.0.1:8080/health

# 第四步：查看应用监听地址，必须监听 0.0.0.0，不能只监听 127.0.0.1
docker exec order-api ss -lntp
```

> 注意：应用在容器内仅监听 `127.0.0.1:8080` 时，映射端口无法转发进入，因为 `127.0.0.1` 指向容器自身的 loopback。Spring Boot 默认监听 `0.0.0.0`，自定义启动脚本时需重点检查。

#### 4.2.3 环境变量与配置

同一镜像用于开发、测试与生产环境时，运行配置应通过环境变量传入：

```bash
docker run -d \
  --name order-api \
  -p 8080:8080 \
  -e SPRING_PROFILES_ACTIVE=dev \
  -e SPRING_DATA_REDIS_HOST=redis \
  order-api:1.0.0
```

| 配置方式 | 适合放什么 | 不适合放什么 |
|---|---|---|
| `-e` / Compose `environment` | 主机名、端口、Profile、功能开关 | 大段 JSON、密钥明文 |
| 配置文件绑定挂载 | Nginx/应用配置文件 | 需要频繁变更的密钥 |
| 构建时 `ARG` | 构建参数如版本号 | 运行时可变配置 |

### 4.3 数据卷

容器可写层随容器删除而消失，数据库、上传文件与 Redis 数据需挂载至外部存储：

| 方式 | 写法 | 数据由谁管理 | 典型场景 |
|---|---|---|---|
| 命名卷 Volume | `-v data:/data` | Docker 管理 | 数据库、Redis、应用数据 |
| 绑定挂载 Bind Mount | `-v /host/config:/app/config` | 用户管理 | 配置文件、开发期源码挂载 |
| tmpfs | `--tmpfs /tmp` | 内存 | 临时敏感文件 |

```bash
# 创建并启动带持久卷的 Redis
docker volume create redis-data
docker run -d \
  --name redis \
  -v redis-data:/data \
  redis:7.4-alpine redis-server --appendonly yes

# 写入测试 key
docker exec redis redis-cli set smoke:key hello

# 优雅停止并删除容器，再以相同 AOF 配置启动，数据应已恢复
docker stop redis
docker rm redis
docker run -d --name redis -v redis-data:/data redis:7.4-alpine redis-server --appendonly yes
docker exec redis redis-cli get smoke:key
```

输出示例：

```text
OK
"hello"
```

> 注意：重启容器时必须保留相同的 `--appendonly yes` 参数，否则 Redis 默认不加载 AOF 文件，数据会“看似丢失”。

命名卷备份与恢复：

```bash
# 备份：起临时容器把卷内容打包到当前目录
docker run --rm \
  -v redis-data:/data \
  -v "$PWD":/backup \
  alpine tar czf /backup/redis-data-$(date +%F).tgz -C /data .

# 恢复：先停止使用该卷的容器（如 docker stop redis），确认目标卷为空或已备份后解压回卷
docker run --rm \
  -v redis-data:/data \
  -v "$PWD":/backup \
  alpine tar xzf /backup/redis-data-2026-11-13.tgz -C /data
```

> 注意：备份文件由容器内 root 写入，Linux 上可能属主为 root；需要时执行 `sudo chown "$USER" redis-data-*.tgz` 调整属主。

> 警告：容器删除时命名卷默认保留；`docker compose down` 不删除卷，`docker compose down -v` 会卸载并删除 Compose 中声明的卷。生产环境禁止执行带 `-v` 的 `down`。

### 4.4 容器网络

默认 `bridge` 网络中的容器只能通过 IP 互访；自定义 bridge 网络提供内置 DNS，可按容器名或服务名解析。

```bash
# 创建自定义网络
docker network create appnet

# Redis 和 app 放到同一个自定义网络里
docker run -d --name redis --network appnet -v redis-data:/data redis:7.4-alpine
docker run -d \
  --name order-api \
  --network appnet \
  -p 8080:8080 \
  -e SPRING_DATA_REDIS_HOST=redis \
  order-api:1.0.0

# 在 app 容器里验证能解析 redis 这个名字
docker exec order-api getent hosts redis
```

输出示例：

```text
172.18.0.3      redis
```

网络模式对比：

| 模式 | 特点 | 适用 | 不适用 |
|---|---|---|---|
| 默认 `bridge` | NAT，端口需映射 | 单容器对外服务 | 多容器按名字互通 |
| 自定义 `bridge` | 内置 DNS，容器名互通 | app + db/redis 多容器 | 需要直接共享宿主网络栈 |
| `host` | 无网络隔离，直接使用宿主网络栈 | 极少数性能敏感/抓包排障 | 多实例部署、端口冲突场景 |
| `none` | 无网络 | 离线批处理任务 | 需要访问外部或数据库的容器 |

```bash
# 查看网络列表和容器接入情况
docker network ls
docker network inspect appnet

# 用 host 模式运行（仅特殊场景，不作为默认部署方式）
docker run --rm --network host alpine ip addr
```

> 边界：`host` 模式会直接占用宿主端口并失去网络隔离，增加端口冲突与暴露面；仅用于明确的极致性能需求或抓包排障，服务间通信优先使用自定义网络与服务名。

### 4.5 Docker Compose

#### 4.5.1 基础编排

```yaml
services:
  app:
    build: .                         # 用当前目录 Dockerfile 构建
    image: order-api:0.1             # 给构建结果打 tag
    ports:
      - "8080:8080"                  # 宿主:容器
    environment:
      SPRING_DATA_REDIS_HOST: redis  # 服务名就是 DNS 名
    depends_on:
      redis:
        condition: service_healthy   # 等 redis 健康后再启动 app

  redis:
    image: redis:7.4-alpine
    command: ["redis-server", "--appendonly", "yes"]
    volumes:
      - redis-data:/data             # 数据挂到命名卷
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 10s
      timeout: 3s
      retries: 3

volumes:
  redis-data:                        # 声明命名卷
```

启动与验证：

```bash
# 构建并后台启动全部服务
docker compose up -d --build

# 查看服务状态与健康检查
docker compose ps

# 访问应用健康检查
curl -fsS http://127.0.0.1:8080/health

# 看 app 日志
docker compose logs -f app

# 停止并删除容器与网络，但保留命名卷
docker compose down
```

输出示例：

```text
NAME                STATUS
compose-app-1       Up (healthy)
compose-redis-1     Up (healthy)

{"status":"UP"}
```

> 边界：`depends_on` 未配置 `condition: service_healthy` 时仅保证启动顺序，不保证依赖服务可用；数据库、Redis 等服务必须配合 healthcheck 使用。

#### 4.5.2 多环境配置与覆盖文件

基础配置保留公共部分，环境差异放入覆盖文件：

```yaml
# compose.prod.yml：只写生产与基础文件的差异
services:
  app:
    image: registry.example.com/team/order-api:${TAG}
    environment:
      SPRING_PROFILES_ACTIVE: prod
```

```bash
# 生产部署：-f 依次叠加，后面的文件覆盖前面的同名字段
TAG=1.0.0 docker compose -f compose.yml -f compose.prod.yml up -d

# 确认实际生效的镜像与 Profile
docker compose -f compose.yml -f compose.prod.yml config | grep -E 'image:|SPRING_PROFILES_ACTIVE'
```

### 4.6 架构与运行原理

`docker` 命令是客户端，镜像、网络与容器的管理由以下组件完成：

![运行时架构](./assets/01-Docker容器引擎/04-运行时架构.svg)

要点：

- `docker` CLI 挂了不代表容器挂了：dockerd/containerd 还在运行时容器仍可能正常；
- Kubernetes 通过 CRI 直接对接 containerd，不需要装 Docker；生产集群里“没有 Docker”很正常；
- Docker 主要适用于开发机、CI 构建、单机部署与测试环境。

Docker 的隔离与资源限制依赖 Linux 内核机制：

- **Namespace**：为进程提供独立的 PID、网络、文件系统、用户等视图，实现环境隔离；
- **cgroup**：限制 CPU、内存、I/O 等资源用量；
- **写时复制**：容器对可写层的修改不污染镜像，删除容器后可写层随之丢弃。

![隔离与资源限制](./assets/01-Docker容器引擎/05-隔离与资源限制.svg)

> 边界：容器共享宿主机内核，隔离强度低于虚拟机；多租户强隔离场景需叠加虚拟机或 Kata Containers，不能仅依赖容器隔离。

---

## 五、生产部署与运维

生产部署需同时满足：**镜像可追溯、非 root 运行、资源与日志有上限、数据可恢复、故障可排查、版本可回滚**。

### 5.1 镜像与安全基线

- 基础镜像固定版本或 digest，禁止 `latest`；
- 运行阶段只保留 JRE 和产物，构建工具链不进最终镜像；
- 容器内使用非 root 用户运行；
- 不要把数据库密码、API Key 写进 Dockerfile 或镜像层；运行时通过 Secret 或密钥文件挂载注入，普通环境变量对 `docker inspect` 可见，不用于高敏密钥；
- 用 `HEALTHCHECK` 或 Compose healthcheck 探活；
- `.dockerignore` 排除 `.git`、`target`、`node_modules`、本地日志。

4.1.3 的多阶段 Dockerfile 即生产基线写法。验证运行用户：

```bash
# 查看容器实际运行用户，应该是 app 而不是 root
docker exec order-api id
```

输出示例：

```text
uid=1001(app) gid=1001(app) groups=1001(app)
```

### 5.2 日志、资源与重启策略

**日志上限**：Docker 默认 `json-file` 驱动不限制日志大小，容器持续输出会占满磁盘。在 `/etc/docker/daemon.json` 中配置日志轮转：

```json
{
  "log-driver": "json-file",
  "log-opts": {
    "max-size": "10m",
    "max-file": "3"
  },
  "live-restore": true
}
```

```bash
# 修改 daemon.json 后重启 dockerd
sudo systemctl restart docker

# 查看日志驱动是否生效
docker info | grep -A2 "Logging Driver"
```

- `log-opts`：限制单个容器的日志大小与保留数量，避免磁盘写满；
- `live-restore`：dockerd 重启或升级时容器保持运行，单机部署建议开启；
- `registry-mirrors`：按需配置镜像加速地址。

> 注意：`log-opts` 只对之后新建或重建的容器生效，已有容器需重建才会应用新的日志配置。

**资源限制**：为容器设置 CPU 与内存上限，防止单个容器耗尽宿主机资源：

```bash
docker run -d \
  --name order-api \
  --restart unless-stopped \
  --memory 512m \
  --cpus 1.0 \
  -p 8080:8080 \
  order-api:1.0.0
```

退出码 `137` 通常表示内存超限被 OOM 终止，用以下命令确认：

```bash
docker inspect order-api --format '{{.State.OOMKilled}} {{.State.ExitCode}}'
```

### 5.3 发布、回滚与数据安全

**版本与回滚**：每次构建使用可追踪的版本号或 commit SHA，回滚时只切换 tag：

```bash
export TAG=1.0.0
docker build -t registry.example.com/team/order-api:$TAG .
docker push registry.example.com/team/order-api:$TAG

# 回滚：切回上一个已验证版本，不重新构建
TAG=0.9.0 docker compose -f compose.yml -f compose.prod.yml up -d
```

**多环境覆盖**：开发、测试、生产共用 `compose.yml`，环境差异仅写入覆盖文件：

```yaml
# compose.prod.yml
services:
  app:
    image: registry.example.com/team/order-api:${TAG}
    environment:
      SPRING_PROFILES_ACTIVE: prod
    restart: unless-stopped
    deploy:
      resources:
        limits:
          memory: 512M
          cpus: "1.0"
```

```bash
TAG=1.0.0 docker compose -f compose.yml -f compose.prod.yml up -d
```

**备份与删除**：

- `docker compose down`：删容器和网络，命名卷保留；
- `docker compose down -v`：会删 compose 声明的命名卷，生产禁用；
- 卷备份/恢复命令见 4.3；备份后必须做一次恢复演练。

### 5.4 安全边界

| 风险 | 措施 |
|---|---|
| 容器内 root 被攻破 | Dockerfile 切非 root 用户 `USER app` |
| 宿主机用户加入 `docker` 组 | 等价于 root 权限，只给可信用户 |
| 内部 Redis/DB 暴露公网 | 只暴露 Nginx/网关端口，内部服务只走容器网络 |
| 密钥写进镜像 | 运行时使用 Secret 或密钥文件挂载；构建日志与镜像历史会泄露密钥 |
| 使用 `host` 网络 | 默认不用，特殊性能或抓包场景才用 |
| 清理误删数据 | 禁止随手 `docker system prune -a --volumes`，先 `docker system df -v` |

### 5.5 上线检查

```text
[ ] 镜像不是 latest，tag/digest 与代码版本对应
[ ] 运行用户不是 root
[ ] 配了日志大小上限
[ ] 配了 memory/cpu 限制和 restart 策略
[ ] 健康检查能真实反映服务可用
[ ] 数据库/Redis 数据挂命名卷，有备份和恢复演练
[ ] 只有入口暴露端口，内部依赖不映射宿主机端口
[ ] 能用旧 tag 完成回滚
```

### 5.6 故障排查

**现象速查**：

| 现象 | 可能原因 | 首查命令 | 后续处理 |
|---|---|---|---|
| 容器启动后立即退出 | 应用启动报错、配置缺失 | `docker logs --tail 50 <容器>` | 查看退出码与异常栈 |
| 容器退出码 137 | 内存超限被 OOM | <span v-pre>`docker inspect <容器> --format '{{.State.OOMKilled}}'`</span> | 调整内存限制或排查泄漏 |
| 外部无法访问端口 | 未映射、仅监听 `127.0.0.1`、防火墙 | `docker port <容器>` | 容器内 curl，检查监听地址 |
| 容器之间无法通信 | 默认 bridge 无 DNS | `docker network inspect <网络>` | 创建自定义网络并按名称访问 |
| 磁盘空间不足 | 镜像、容器日志或卷堆积 | `docker system df` | 查看明细后按范围清理 |
| 构建缓慢 | Dockerfile 层顺序不当、缓存失效 | `docker build` 查看 `CACHED` | 完善 `.dockerignore`、拆分 COPY |
| 镜像拉取失败 | 网络、Registry 或认证问题 | `docker login <registry>` | 检查镜像源与网络 |
| dockerd 无响应 | 服务异常或 socket 权限 | `systemctl status docker` | 检查日志、权限与磁盘 |

**排障流程**：

![排障决策流程](./assets/01-Docker容器引擎/06-排障决策流程.svg)

**磁盘清理顺序**：

```bash
# 先看总量：镜像、容器、本地卷、构建缓存各占多少
docker system df

# 查看未使用对象明细
docker system df -v

# 只清理一周前未被使用的镜像（先确认没有回滚需要的旧版本）
docker image prune -a --filter "until=168h"

# 清理停止的容器（先确认没有需要保留的现场）
docker container prune

# 清理构建缓存（可选，先评估构建耗时）
docker builder prune
```

> 警告：`docker system prune -a --volumes` 会删除未使用的镜像、容器、网络和卷，包含数据库卷。生产环境禁止整条命令执行；清理前先 `docker system df -v` 确认对象清单。

---

## 六、最佳实践案例：单机 Spring Boot + Redis + Nginx 部署

### 6.1 背景与目标

某 5 人内部项目原通过 Ubuntu 虚拟机上的 systemd 直接运行 `order-api.jar`，Redis 手工安装，存在以下问题：

- 上线依赖手工 `scp` jar 并重启 systemd；
- 测试机缺少 JDK、字体与配置，频繁出现“本机能跑、测试机报错”；
- 回滚需查找旧 jar，Redis 数据无备份；
- 服务器重启后需人工确认服务状态。

目标：在单台 Ubuntu 24.04 服务器上以 Docker Compose 部署 `order-api + Redis + Nginx`，实现镜像版本可追踪、非 root 运行、Redis 数据持久化、健康检查、日志上限，以及单命令发布与回滚。约束：不引入 Kubernetes，使用公司镜像仓库 `registry.example.com`。

### 6.2 部署实施

项目根目录结构（构建与部署命令均在各自机器的项目根目录执行）：

```text
order-api/
├── src/                        # Spring Boot 源码
├── pom.xml                     # Maven 依赖与构建配置
├── mvnw                        # Maven Wrapper 启动脚本
├── .mvn/                       # Maven Wrapper 配置
├── Dockerfile                  # 多阶段构建：JDK 阶段编译，JRE 阶段运行
├── .dockerignore               # 排除 target/、.git/、*.log，减小构建上下文
├── compose.yml                 # 基础编排：app、redis、命名卷与健康检查
├── compose.prod.yml            # 生产覆盖：镜像仓库、资源限制、Nginx 入口
└── nginx.conf                  # Nginx 反向代理配置，转发到 app:8080
```

`order-api/Dockerfile` 使用 4.1.3 的多阶段生产版本，`order-api/.dockerignore` 排除 `target/`、`.git/`、`*.log`；`order-api/compose.yml` 使用 4.5.1 的基础定义。以下只列生产差异文件、入口配置与发布流程。

![案例部署拓扑](./assets/01-Docker容器引擎/07-案例部署拓扑.svg)

`order-api/compose.prod.yml`：

```yaml
services:
  app:
    image: registry.example.com/team/order-api:${TAG}   # 生产直接使用仓库镜像，TAG 决定发布版本
    ports: !reset []                                    # 清除基础配置的 8080 映射，只由 Nginx 暴露 80
    environment:
      SPRING_PROFILES_ACTIVE: prod                      # 启用生产环境配置
    restart: unless-stopped                             # 异常退出或宿主机重启后自动拉起
    deploy:
      resources:
        limits:
          memory: 512M                                  # 内存上限，超限会被 OOM 终止
          cpus: "1.0"                                   # CPU 上限，避免单容器占满宿主机

  redis:
    restart: unless-stopped                             # Redis 异常退出后自动恢复
    deploy:
      resources:
        limits:
          memory: 256M                                  # 限制 Redis 内存，避免占满宿主机
          cpus: "0.5"                                   # 限制 Redis CPU 使用

  nginx:
    image: nginx:1.27-alpine                            # 固定镜像版本，禁止 latest
    ports:
      - "80:80"                                         # 只暴露入口 80 端口
    volumes:
      - ./nginx.conf:/etc/nginx/conf.d/default.conf:ro  # 只读挂载配置，容器内不可修改
    depends_on:
      app:
        condition: service_healthy                      # 等 app 健康检查通过后再启动 Nginx
    restart: unless-stopped                             # 异常退出或宿主机重启后自动拉起
    deploy:
      resources:
        limits:
          memory: 128M                                  # Nginx 仅做反向代理，限制内存上限
          cpus: "0.5"                                   # 限制 Nginx CPU 使用
```

> 说明：`ports: !reset []` 需要 Docker Compose v2.24.4 及以上；更低版本需单独维护一份不含 app 端口映射的生产 compose 文件。

`order-api/nginx.conf`：

```nginx
server {
    listen 80;                                                        # 对外监听 80 端口

    location / {
        # 通过 Compose 内部网络访问 app 服务名，app 无需将 8080 暴露到宿主机
        proxy_pass http://app:8080;
        proxy_set_header Host $host;                                  # 透传原始 Host，供后端生成链接
        proxy_set_header X-Real-IP $remote_addr;                      # 传递客户端真实 IP
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;  # 追加代理链，供应用记录来源 IP
    }
}
```

![案例发布与回滚流程](./assets/01-Docker容器引擎/08-案例发布与回滚.svg)

构建、推送、部署：

```bash
# 1) 构建机：登录私有仓库（首次执行或凭证过期时）
docker login registry.example.com                                     # 输入有推送权限的账号与密码

# 2) 构建机：构建并推送指定版本
export TAG=1.4.2                                                      # 本次发布版本，与代码提交对应
docker build -t registry.example.com/team/order-api:$TAG .            # 用当前目录 Dockerfile 构建镜像
docker push registry.example.com/team/order-api:$TAG                  # 推送到公司镜像仓库，供服务器拉取

# 3) 部署服务器：进入项目根目录，拉取指定版本并启动
export TAG=1.4.2                                                      # 与构建机发布的版本一致
docker compose -f compose.yml -f compose.prod.yml pull app            # 先拉取仓库镜像，避免使用本地旧镜像
docker compose -f compose.yml -f compose.prod.yml up -d               # 后一个 -f 覆盖同名字段，-d 后台运行

# 4) 部署服务器：查看状态，app 与 redis 应为 healthy
docker compose -f compose.yml -f compose.prod.yml ps                  # 在 STATUS 列确认 Up (healthy)

# 5) 部署服务器：验证入口与服务健康
curl -fsS http://127.0.0.1/health                                     # 返回 200 且响应体为 UP
docker compose -f compose.yml -f compose.prod.yml logs --tail 50 app  # 查看应用最近 50 行日志
```

输出示例：

```text
NAME                      STATUS
order-api-app-1           Up (healthy)
order-api-redis-1         Up (healthy)
order-api-nginx-1         Up

{"status":"UP"}
```

回滚：

```bash
# 回滚：切回上一个已验证版本，不重建镜像、不改动数据库
TAG=1.4.1 docker compose -f compose.yml -f compose.prod.yml up -d  # 拉取旧版本镜像并重建 app 容器

# 回滚后复测健康检查，确认接口恢复正常
curl -fsS http://127.0.0.1/health                                  # 返回 200 且响应体为 UP
```

![案例数据持久化与备份](./assets/01-Docker容器引擎/09-案例数据持久化与备份.svg)

Redis 数据持久化与备份验证：

```bash
# 重启 Redis 容器，验证命名卷数据不随容器重建丢失
docker compose -f compose.yml -f compose.prod.yml restart redis  # 只重启 redis，不影响 app 与 nginx
docker exec order-api-redis-1 redis-cli info keyspace            # 查看 keyspace，确认已有数据仍在

# 备份命名卷：启动临时 alpine 容器，将卷内容打包到宿主机当前目录
# --rm：执行完成后自动删除临时容器
# -v order-api_redis-data:/data：挂载待备份的命名卷
# -v "$PWD":/backup：将宿主机当前目录挂载为备份输出目录
# tar czf ...：按日期生成压缩包，-C /data . 只打包卷内内容
docker run --rm \
  -v order-api_redis-data:/data \
  -v "$PWD":/backup \
  alpine tar czf /backup/redis-data-$(date +%F).tgz -C /data .
```

### 6.3 结果与复盘

运行结果（单机 4C8G 示例环境）：

| 指标 | 结果 |
|---|---|
| 最终镜像体积 | 约 290MB（单阶段构建约 1.1GB） |
| 增量发版 | 约 40 秒（只重建 app，Redis 不动） |
| 回滚 | 约 35 秒，`TAG=旧版本 up -d` 一条命令 |
| Redis 数据 | 重启容器后数据完整，每日备份文件可恢复 |
| 运行用户 | `app` 非 root，`docker exec order-api-app-1 id` 验证通过 |

问题与处理：

- 首次部署 app 反复重启，日志显示无法连接 Redis：`depends_on` 仅声明服务名，未配置 `condition: service_healthy`，Redis 未就绪时 app 已启动；补充健康检查条件后恢复。
- 曾有成员误以为 `docker compose down` 会删除数据；实际只有 `down -v` 会删除命名卷。团队已将 `down -v` 列为生产禁用命令，回滚统一使用 `TAG=旧版本 up -d`。
- 一次构建耗时异常增大，原因是 `.dockerignore` 未排除 `target/` 与 `.git/`，构建上下文过大；补齐 `.dockerignore` 后恢复。
- 曾出现容器状态正常但接口返回 502：健康检查通过，但应用仅监听 `127.0.0.1:8080`，Nginx 容器无法访问；改为监听 `0.0.0.0` 后恢复。

单机 Docker 部署的核心不在 `docker run` 本身，而在于同时落实**镜像可复现、增量发布、数据持久化、健康检查、非 root 运行、日志上限、回滚与备份**。
