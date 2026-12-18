---
title: "ECS与VPC云服务器网络"
category: "07-运维"
---

# ECS与VPC云服务器网络

> 这篇从云上资源模型讲起，经过 ECS 选型与登录、VPC 子网路由、安全组与网络 ACL、负载均衡与域名证书、快照备份和计费，最后落到一张按现象查第一条命令的排障手册，以及一个三台 ECS 跨可用区部署 Java 服务的完整案例。产品以阿里云为主线，同时用表格对照 AWS 与腾讯云的等价服务，概念按云厂商通用模型讲解。

> 学完能做什么：能独立规划一个生产 VPC，选对 ECS 规格与带宽，用 cloud-init 初始化实例，把入口收敛到负载均衡与堡垒机，完成跨可用区部署、故障切换和快照备份；遇到 SSH 连不上、公网不通、DNS 异常、丢包或磁盘满时，能按表定位到第一条检查命令。

## 一、云上资源模型与产品地图

![ECS与VPC云服务器网络技术全景](./assets/01-ECS与VPC云服务器网络/01-技术全景.svg)

云上排障一半的时间花在找资源：实例在哪个可用区、挂的是哪个安全组、路由表指向哪个 NAT、公网 IP 绑在 ECS 还是 NAT 上。先把资源层级和边界理清，后面的命令才有落点。

### 1.1 地域、可用区与资源层级

地域（Region）是物理城市级的数据中心集群，可用区（Availability Zone，AZ）是同一地域内电力、网络、制冷相互独立的机房。可用区之间通过低时延内网互联，可以做到毫秒级通信；地域之间默认网络隔离，跨地域访问要走公网、云企业网或跨地域对等连接。

选择顺序是：先按用户位置、数据合规和云产品可用性选地域，再在地域内选至少两个可用区做高可用；单可用区部署只适合开发测试，不适合承担生产写入。

| 层级 | 阿里云对象 | 作用 | 关键点 |
|---|---|---|---|
| 账号 | 阿里云账号 / RAM | 计费与安全隔离边界 | 生产与测试分账号；root 只做身份管理 |
| 地域 | Region，如 `cn-shanghai` | 物理位置与合规边界 | 跨地域默认不走内网，需显式打通 |
| 可用区 | Zone，如 `cn-shanghai-e` | 故障隔离域 | 同一子网只能属于一个可用区 |
| 网络 | VPC、vSwitch、路由表 | 私网地址与流量路径 | VPC 的 CIDR 不能与本地网或其他 VPC 重叠 |
| 计算 | ECS 实例、镜像、云盘 | 运行应用与保存数据 | 云盘和快照的生命周期不随实例自动结束 |
| 安全 | 安全组、网络 ACL、堡垒机 | 东西向与南北向访问控制 | 安全组绑定网卡，网络 ACL 绑定子网 |
| 标识 | 标签、资源组 | 成本分摊与自动化筛选 | 标签缺失会导致账单和备份策略漏网 |

### 1.2 账号、项目与标签

账号是最终的安全和计费隔离边界，项目或资源组只是管理分组。把生产与测试放在同一个账号的不同“项目”里，无法阻止一个误配的安全组把生产数据库暴露到公网；正确做法是生产、测试用独立账号，再通过资源目录或组织统一管控。

| 概念 | 阿里云 | AWS | 腾讯云 | 主要用途 |
|---|---|---|---|---|
| 账号与组织 | 账号、资源目录 | Accounts、Organizations | 账号、集团账号 | 隔离计费、配额与安全边界 |
| 项目分组 | 资源组 | Resource Groups | 项目 | 按业务分组授权与查看账单 |
| 标签 | Tag | Tag | 标签 | 成本分摊、自动化筛选、审计 |
| 身份 | RAM 用户/角色 | IAM 用户/角色 | CAM 用户/角色 | 最小权限访问 |

生产账号至少统一五个标签：`env`（prod/staging）、`app`、`owner`、`cost-center`、`backup-policy`。标签不要只靠人填：用 IaC 默认值加标签策略校验，未带 `owner` 的资源不允许创建。标签也是自动化入口，例如“每天给 `backup-policy=daily` 的云盘打快照”。

### 1.3 主流云厂商产品对照

| 能力 | 阿里云 | AWS | 腾讯云 | 备注 |
|---|---|---|---|---|
| 云服务器 | ECS | EC2 | CVM | 实例规格族命名不同，概念一致 |
| 专有网络 | VPC、vSwitch | VPC、Subnet | VPC、Subnet | 子网均绑定可用区 |
| 弹性公网 IP | EIP | Elastic IP | EIP | 可解绑重绑，闲置也可能计费 |
| NAT 出网 | NAT 网关 | NAT Gateway | NAT 网关 | 出网依赖路由与 SNAT |
| 负载均衡 | ALB、NLB、CLB（SLB） | ALB、NLB、CLB | CLB（四层/七层） | 三家对 CLB 的定义不完全同名 |
| 域名解析 | 云解析 DNS | Route 53 | DNSPod（腾讯云 DNSPod） | 托管区、记录、TTL |
| 证书 | 数字证书管理服务 | ACM | SSL 证书 | 可托管到期提醒与部署 |
| 对象存储 | OSS | S3 | COS | 见《OSS与RDS云存储数据库》 |
| 关系数据库 | RDS | RDS | TencentDB for MySQL（原 CDB） | 托管备份、主备与只读实例 |
| 缓存 | Tair、云数据库 Redis | ElastiCache | TencentDB for Redis | 私网访问与持久化策略不同 |
| 监控与审计 | 云监控、ActionTrail | CloudWatch、CloudTrail | 云监控、CloudAudit | 控制面操作必须先开审计 |

> 名称陷阱：腾讯云的 CLB 同时承担四层与七层负载均衡，AWS 的 CLB 是已不推荐新建的 Classic Load Balancer；阿里云说“SLB”时通常指负载均衡产品大类，具体要再分清 ALB、NLB 还是 CLB。写方案和工单时一律用具体产品名，不写“SLB”了事。

## 二、核心判断与版本基线

### 2.1 五条核心判断

1. **默认全部私网，入口集中收敛。** ECS 不分配公网 IP，SSH 只从堡垒机进入，公网入口只留 ALB、NAT 网关等受控组件；数据库、缓存只开私网地址。
2. **高可用靠多可用区和可替换性，不靠单机质量。** 无状态应用至少跨两个可用区，关键写入链路依赖多可用区主备；同一时刻要能承受一个实例退出而不影响入口。
3. **安全组引用安全组，规则可解释。** 后端只信任负载均衡安全组，运维端口只信任堡垒机安全组；每条规则有描述和负责人，不写“临时全开”。
4. **网络路径必须双向可验证。** 一个包能过去还要能回来：路由表、NAT 的 SNAT、NACL 的无状态临时端口、对等连接两端路由，缺一段都表现为“不通”。
5. **备份能不能恢复要演练过才算数。** 快照、镜像、自动快照策略和跨地域复制各有用途，但不等于可恢复的业务备份；关键系统至少每季度做一次恢复验证。

### 2.2 版本基线

> 版本基线（2026-11）：Ubuntu 24.04/26.04 LTS、Rocky Linux 9/10；阿里云 ECS 第 8 代实例（g8i/c8i/r8i 等）、ESSD PL0–PL3、ALB/NLB/CLB；Terraform 1.9+ 与 alicloud provider 1.x；aliyun CLI 3.x；cloud-init 24.x。AWS 与腾讯云按 EC2、S3、RDS、CVM、COS、CDB 当前通用能力作概念对照，具体规格与配额以控制台为准。

### 2.3 适用边界

> 边界：这篇覆盖单账号、单地域内以 ECS 和 VPC 为核心的中小型生产架构，以及跨可用区高可用的基础做法；不展开 Kubernetes 网络插件、多账号 Landing Zone 的完整治理、等保测评流程和实时价格。文中命令输出均为示例，资源 ID、可用区、价格与配额必须用当前账号查询；生产变更前先在测试账号验证。

## 三、ECS 实例

ECS 是运行在 VPC 里的虚拟机，选型分为“算力规格”和“存储、网络、计费属性”两部分。实例买小了可以升配，但升配通常需要重启；带宽和磁盘可以在线调整，但都受规格上限约束。

### 3.1 实例族与规格选型

| 实例族 | CPU:内存 | 典型场景 | 选型提示 |
|---|---|---|---|
| 通用型 g | 1:4 | Java/Go Web、应用服务、中间件 | 大多数业务默认起点 |
| 计算型 c | 1:2 | 高并发网关、转码、批处理 | 内存敏感度低再选 |
| 内存型 r | 1:8 | 内存缓存、搜索、大堆应用 | 先确认单位内存成本 |
| 突发型 t | 积分制 | 开发测试、低负载工具机 | 不适合持续高负载与生产数据库 |
| 裸金属/GPU | 特殊规格 | 高性能计算、推理、图形 | 单独评估驱动、库存与计费 |

Java 服务先按 2 vCPU / 8 GiB 或 4 vCPU / 16 GiB 起评，JVM 堆加上元空间、线程栈、直接内存和页缓存后，给系统留出至少 20% 余量：2 vCPU / 8 GiB 的 `ecs.g8i.large` 适合中小流量，8 GiB 内存里堆上限通常设到 70% 左右，而不是把 8 GiB 全给堆。判断规格是否合适看过去两周的 CPU、内存、网络、磁盘四项 15 分钟峰值，不看开机时的瞬时值。

x86_64 与 ARM（如倚天系列）价格和性能不同。ARM 不是不能跑 Java，但必须先确认基础镜像、JDK、监控 Agent、私有依赖和本地库都有 arm64 版本，并在预发环境压测后再迁移。

### 3.2 磁盘、镜像、带宽与计费模式

| 维度 | 选择 | 生产建议 |
|---|---|---|
| 系统盘 | ESSD PL0/PL1，40–60 GiB | 只放 OS、运行时和基础 Agent；日志与业务数据放数据盘 |
| 数据盘 | ESSD PL1 独立云盘，100 GiB 起 | 挂载到 `/data`；用 UUID 写 `/etc/fstab`，避免设备名变化 |
| 镜像 | 公共镜像 Ubuntu 24.04 LTS，或加固后的自定义镜像 | 版本化命名，基础镜像走流水线构建；不要长期手工改“金机” |
| 固定带宽 | 按固定 Mbps 计费 | 流量稳定、可预测的入口或 NAT 出网 |
| 按使用流量 | 按 GB 计费并设峰值上限 | 流量波动大、低频任务；必须设带宽峰值防账单失控 |
| 共享带宽/共享流量包 | 多 EIP 共用带宽池 | 多个公网 IP 时摊薄成本，仍需设置每实例上限 |
| 抢占式实例 | 价格低，可被系统回收 | 只跑可重试、可中断的无状态批处理；不跑数据库和单副本生产 |

可用区内的云盘是三副本存储，但**云盘不是备份**：误删文件、误删表、勒索加密会同步到所有副本。生产数据盘开启自动快照策略，系统盘在重大变更前手工打快照；快照是增量块级备份，不能保证应用事务一致，数据库要用数据库自己的备份能力。

### 3.3 SSH 密钥登录

生产服务器禁止密码登录和 root 直登。运维机为每个环境生成独立的 ed25519 密钥，再在控制台或通过 `aliyun ecs ImportKeyPair` 把公钥导入云账号并绑定实例；私钥只存在运维机和堡垒机：

```bash
# 终端：运维机；密钥目录：~/.ssh
ssh-keygen -t ed25519 -C "ops@order-prod" -f ~/.ssh/order-prod_ed25519
ssh-keygen -lf ~/.ssh/order-prod_ed25519.pub
```

预期输出（示例）：

```text
256 SHA256:9xQ2s0m5vYq8K3n1c7p4r6t8w2z5a1b3 ops@order-prod (ED25519)
```

登录时显式指定密钥并禁用密码兜底，经过堡垒机用 `ProxyJump`，不要给每台 ECS 绑 EIP：

```bash
# 终端：运维机；工作目录：/ops/runbooks
ssh -i ~/.ssh/order-prod_ed25519 -o IdentitiesOnly=yes -o PasswordAuthentication=no \
  -J ops@bastion.example.com ops@10.20.1.11 'hostname; id -un'
```

预期输出（示例）：`order-prod-a` 与 `ops` 两行。sshd 收紧配置写入独立 drop-in，避免升级覆盖主配置：

```ini
# 文件：/etc/ssh/sshd_config.d/99-hardening.conf
PermitRootLogin no
PasswordAuthentication no
KbdInteractiveAuthentication no
PubkeyAuthentication yes
AllowUsers ops deploy
MaxAuthTries 3
LoginGraceTime 30
X11Forwarding no
```

```bash
# 终端：order-prod-a（经堡垒机）；工作目录：/etc/ssh/sshd_config.d
sudo sshd -t && sudo systemctl reload ssh && systemctl is-active ssh
```

预期输出（示例）：`active`。Ubuntu 24.04 用 `ssh` 服务，RHEL/Rocky 用 `sshd`；reload 前先 `sshd -t`，并保留一个已登录会话，另开终端确认新连接成功后再退出。

### 3.4 安全组

安全组绑定在弹性网卡（ENI）上，是有状态的：允许某个入站连接后，该连接的回包自动放行；出站同理。阿里云安全组规则以允许为主，没有显式拒绝规则（网络 ACL 才有拒绝）；新建安全组默认入站拒绝、出站允许，生产要按需收紧出站。

| 方向 | 协议/端口 | 源或目的 | 用途 |
|---|---|---|---|
| 入站 | TCP 8080 | `sg-order-alb` | 只允许负载均衡访问应用 |
| 入站 | TCP 22 | `sg-bastion` | 只允许堡垒机 SSH |
| 出站 | TCP 3306 | `10.20.10.0/24` | 数据库子网，配合 RDS 白名单 |
| 出站 | TCP 443 | `0.0.0.0/0` | 经 NAT 访问软件源和外部 HTTPS |

> 边界：安全组引用安全组 ID 只适合同一 VPC 内的场景；跨 VPC 或跨账号不能直接引用，需要改用对等连接、私网连接或明确的 CIDR 白名单。撤销安全组规则后，新建连接会立即按新规则评估，但已建立的长连接不一定马上断开，验证时要用新建连接复测。

### 3.5 弹性公网 IP

EIP 是可独立申请、解绑、重新绑定的公网 IP，计费由保有费和带宽/流量费组成；未绑定的 EIP 也可能产生费用。它的价值是让公网地址与实例生命周期解耦：重建 ECS 时把 EIP 从旧网卡解绑到新网卡，DNS 或对端白名单不用改。

生产里推荐的使用位置只有三类：

- NAT 网关：私网 ECS 通过 NAT 的 EIP 出网，出站源 IP 固定，方便对端加白；
- 堡垒机或 VPN：管理入口只暴露一个受审计的公网地址；
- 负载均衡或特殊单点：ALB 自带公网入口时不必另绑 EIP，自建四层代理才需要 EIP。

应用 ECS 不绑 EIP。实例创建时随实例分配的公网 IP 通常不能解绑和保留，和 EIP 不是一回事；如果一开始就想要“IP 可迁移”，直接申请 EIP 再绑定，而不是给实例勾选临时公网 IP。

### 3.6 cloud-init 初始化

cloud-init 在实例首次启动时读取 user-data（阿里云叫实例自定义数据），完成主机名、用户、软件包、文件和首次命令。它只适合“从空白实例变成可接管的主机”，不要在 user-data 里写数据库密码、私钥或长期 AK，因为自定义数据在控制台和元数据里可见。

下面是一台生产应用节点的初始化文件，三台实例只需替换主机名后分别渲染：

```yaml
#cloud-config
# 文件：deploy/cloud-init/order-prod-a.yaml
hostname: order-prod-a
timezone: Asia/Shanghai

users:
  - name: ops
    groups: [sudo]
    shell: /bin/bash
    sudo: "ALL=(ALL) NOPASSWD:ALL"
    ssh_authorized_keys:
      - ssh-ed25519 REPLACE_WITH_OPS_PUBLIC_KEY ops@order-prod
  - name: app
    system: true
    shell: /usr/sbin/nologin
    home: /var/lib/order

package_update: true
packages: [openjdk-21-jre-headless, chrony, curl, jq]

write_files:
  - path: /etc/systemd/journald.conf.d/99-size.conf
    owner: root:root
    permissions: "0644"
    content: |
      [Journal]
      SystemMaxUse=1G
      MaxRetentionSec=14day

runcmd:
  - [systemctl, enable, --now, chrony]
  - [systemctl, restart, systemd-journald]
  - [install, -d, -o, app, -g, app, -m, "0750", /opt/order, /data/order]
```

数据盘不在 cloud-init 里按设备名直接格式化：不同实例规格的盘符可能是 `/dev/vdb` 或 `/dev/nvme1n1`，误判会清空错误磁盘。正确顺序是先用云盘 ID 挂载到实例，确认 `lsblk` 和序列号后再格式化，并把 UUID 写入 `/etc/fstab`。cloud-init 完成后验证：

```bash
# 终端：order-prod-a（经堡垒机）；工作目录：/var/log
cloud-init status --long
```

预期输出（示例）：

```text
status: done
extended_status: done
errors: []
```

cloud-init 只运行一次，失败后不会自动重试。排查失败看 `/var/log/cloud-init-output.log` 和 `/var/log/cloud-init.log`；已经承载业务的实例不要执行 `cloud-init clean` 重跑，那会重置 SSH 主机密钥、网络配置并可能重复执行 `runcmd`。后续变更交给配置管理或自定义镜像流水线。

## 四、VPC 网络

VPC 是逻辑隔离的私网，地址规划一旦上线就很难改：子网 CIDR 不能原地扩大，跨 VPC 打通又要求网段不重叠。先画地址表，再创建资源。

### 4.1 网络规划与子网

案例网络采用 `10.20.0.0/16`，为每个可用区划一个应用子网，数据库单独使用数据子网，避免应用网段与数据库网段混在一起：

| 名称 | CIDR | 可用区 | 用途 |
|---|---|---|---|
| `vpc-order-prod` | `10.20.0.0/16` | 地域级 | 订单生产 VPC |
| `vsw-order-app-a` | `10.20.1.0/24` | 可用区 A | 应用节点 a、ALB 节点 |
| `vsw-order-app-b` | `10.20.2.0/24` | 可用区 B | 应用节点 b、ALB 节点 |
| `vsw-order-app-c` | `10.20.3.0/24` | 可用区 C | 应用节点 c |
| `vsw-order-data-a` | `10.20.10.0/24` | 可用区 A | 数据库主节点（预留） |
| `vsw-order-data-b` | `10.20.11.0/24` | 可用区 B | 数据库备节点（预留） |

子网规划留足增长：每个子网都有几个被云平台保留的地址（网关、DNS、系统服务），不要按 254 个全可用计算；业务增长快时用 `/24` 起步，不要一开始切 `/28`。避免使用 `192.168.0.0/16` 作为 VPC 主网段，很多办公网和家用 VPN 都在这个范围，后续混合云互联容易冲突。

> 边界：同一 VPC 内不同子网默认互通，安全组是主要的东西向控制；如果子网之间必须隔离（如数据库子网只允许应用访问），优先用安全组白名单，网络 ACL 只做粗粒度兜底，不要用 NACL 拼出复杂的微分段。

### 4.2 路由表与 NAT 网关

每个交换机关联一张路由表，路由表的本地路由（VPC CIDR 内互通）由系统维护，自定义路由决定默认流量去哪。私网应用子网的默认路由指向同可用区的 NAT 网关，由 NAT 网关做 SNAT 访问公网：

| 路由表 | 目标网段 | 下一跳 | 说明 |
|---|---|---|---|
| `vsw-order-app-a` | `10.20.0.0/16` | local | 系统路由，VPC 内互通 |
| `vsw-order-app-a` | `0.0.0.0/0` | NAT 网关 A | 经 EIP-A 出公网 |
| `vsw-order-app-b` | `0.0.0.0/0` | NAT 网关 B | 经 EIP-B 出公网 |
| `vsw-order-app-c` | `0.0.0.0/0` | NAT 网关 C | 经 EIP-C 出公网 |
| `vsw-order-data-*` | 无默认路由 | 无 | 数据库不出公网 |

NAT 网关卡在某个可用区的交换机里：如果三个应用子网都把默认路由指向可用区 A 的一个 NAT，可用区 A 故障时 B、C 两个可用区的实例也全部失去出网能力。生产要求每个承载出网的可用区各有一个 NAT 网关，对应 SNAT 条目只允许本可用区子网。预算紧张时可以缩成两个可用区、两个 NAT，但不能省成“多可用区应用 + 单点 NAT”。

### 4.3 安全组与网络 ACL

| 维度 | 安全组 | 网络 ACL |
|---|---|---|
| 作用对象 | 实例的弹性网卡 | 交换机（子网） |
| 规则类型 | 允许规则为主 | 允许与拒绝 |
| 状态 | 有状态，回包自动放行 | 无状态，回包和临时端口要显式放行 |
| 匹配顺序 | 按优先级，命中即停止 | 按规则号从小到大，最后有默认拒绝 |
| 典型用途 | 分层白名单、引用安全组 ID | 子网级粗粒度隔离、兜底拒绝危险网段 |

网络 ACL 最容易踩的坑是只放行入站 8080，忘了无状态回包：客户端能发出 SYN，但服务端返回的包被出站 ACL 拒绝，表现为握手超时。允许业务端口的 ACL 必须同时放行双向流量和临时端口范围；只做安全组能覆盖的场景，就不要额外加 NACL。

### 4.4 VPC 对等与私网访问

VPC 对等连接是 1:1 的私网互通，双方网段不能重叠，且路由需要在两端 VPC 都配置（A 加一条去 B 的路由，B 加一条去 A 的路由）；对等连接本身不做传递路由，A 连 B、B 连 C 不代表 A 能到 C。超过两个 VPC 的星型互联，应使用云企业网（阿里云 CEN、AWS Transit Gateway、腾讯云 CCN）而不是堆叠对等连接。

访问云服务不一定要走公网。阿里云 OSS 在同地域有内网 Endpoint，也可以使用私网连接（PrivateLink）；AWS 用 VPC Endpoint（S3 网关终端节点、其他服务接口终端节点）；腾讯云用私有连接或内网访问。原则是：能走私网就不走公网，尤其数据库、对象存储和镜像仓库。

本地办公网或 IDC 接入 VPC 有两条路：IPsec VPN 成本低、上线快，适合运维访问和小流量；专线（Express Connect、Direct Connect、专线接入）时延稳定、带宽大，适合长期混合云。无论哪条路，都要同步规划路由和 DNS 转发，否则“网络通了但域名解析到公网 IP”依然连不上内网服务。

## 五、负载均衡与域名证书

负载均衡把入口地址与后端实例解耦，健康检查决定流量发给谁。它不修复应用报错，但能在实例退出时把新流量切走；没有健康检查的“负载均衡”只是一台昂贵的转发器。

### 5.1 SLB、ALB、CLB 与 NLB 怎么选

| 产品 | 工作层次 | 适合场景 | 关键点 |
|---|---|---|---|
| ALB（阿里云应用型负载均衡） | 七层 HTTP/HTTPS/gRPC | Web API、域名/路径路由、灰度 | 支持基于域名、Header、Cookie 的转发；至少两个可用区交换机 |
| NLB（网络型负载均衡） | 四层 TCP/UDP | 超高性能、固定 IP、非 HTTP 协议 | 连接级转发，不做七层路径路由 |
| CLB（阿里云传统型负载均衡，旧称 SLB） | 四层和七层 | 存量系统、简单 TCP/HTTP | 功能较少，新项目优先 ALB/NLB |
| AWS ALB / NLB / CLB | 七层 / 四层 / 传统 | 对应场景同上 | AWS CLB 是存量产品，不用于新建 |
| 腾讯云 CLB | 四层和七层 | 腾讯云内统一负载均衡入口 | 支持四层与七层监听器，按监听器配置 |

新项目做 HTTP 服务选 ALB，需要直通四层、静态 IP 或用非 HTTP 协议选 NLB。ALB 的可用区靠“至少两个不同可用区的交换机”保证，后端实例可以挂三个可用区的；只挂一个可用区不算多可用区入口。

### 5.2 健康检查、DNS 与证书

健康检查指向应用的就绪检查接口（如 `/actuator/health`），不要指向首页：首页 200 不代表数据库可用，也不代表能接流量。健康检查间隔 5 秒、超时 3 秒、不健康阈值 3 次时，最早约 15 秒摘除故障后端；对切换时间敏感的入口要缩短间隔、配合连接优雅退出和客户端重试，但不能把阈值设成 1 次，否则网络抖动会反复摘除健康节点。

DNS 记录用 CNAME 指向负载均衡域名，TTL 取 60–300 秒，切换前先调低 TTL；不要用 A 记录硬编码某台 ECS 的 EIP。中国内地地域的域名对外提供网站服务需要先完成 ICP 备案，这是合规前置，不是云厂商的技术限制。

证书由云证书服务或 ACME 自动签发、续期，绑定到 ALB 或 CDN 的 443 监听；TLS 最低 1.2，启用 HTTP 跳转 HTTPS，HSTS 在 HTTPS 全站验证通过后再开。私钥只存在证书服务或密钥管理服务里，不进 Git、不进镜像、不发聊天工具。

```bash
# 终端：运维机；工作目录：/ops/runbooks
dig +short order.example.com
openssl s_client -connect order.example.com:443 -servername order.example.com </dev/null 2>/dev/null \
  | openssl x509 -noout -subject -dates
```

预期输出（示例）：

```text
order-prod-xxxx.cn-shanghai.alb.aliyuncs.com.
subject=CN = order.example.com
notBefore=Nov 01 00:00:00 2026 GMT
notAfter=Jan 30 23:59:59 2027 GMT
```

## 六、快照、镜像、备份与计费

### 6.1 快照、自定义镜像与备份

| 能力 | 是什么 | 典型用途 | 不能替代什么 |
|---|---|---|---|
| 快照 | 某块云盘在某个时刻的块级副本 | 回滚系统盘、变更前保护、制作镜像 | 应用一致性备份、跨地域容灾 |
| 自定义镜像 | 系统盘/数据盘快照 + 实例元数据 | 批量创建一致环境、版本化发布 | 配置管理与持续补丁 |
| 云备份/备份库 | 策略驱动的备份与保留 | 文件、数据库、整机备份与归档 | 未验证的恢复流程 |

```bash
# 终端：运维机；工作目录：/ops/runbooks
aliyun ecs CreateSnapshot --RegionId cn-shanghai --DiskId d-REPLACE_ME \
  --SnapshotName order-a-pre-release-20261130 --Description "before release 1.4.2"
```

预期输出（示例）：

```json
{
  "SnapshotId": "s-2zeexample0001",
  "RequestId": "7B1E4B2A-0000-0000-0000-EXAMPLE"
}
```

快照创建是异步的，命令返回只表示任务已受理；执行回滚或更换系统盘之前必须等快照状态变成 `accomplished`。自动快照策略按标签或云盘绑定，保留周期按合规和恢复目标设定，跨地域复制到灾备地域才具备地域级容灾能力。

### 6.2 备份策略与恢复验证

先定 RPO（最多能丢多少数据）和 RTO（最多能停多久），再选工具。应用无状态时，ECS 上只需要备份配置、镜像和部署制品；有状态数据库必须用数据库的原生备份和时间点恢复，例如 RDS 的自动备份加日志备份。3-2-1 原则仍然适用：至少三份副本、两种介质或存储、一份异地。

恢复演练要落到记录：每月抽样恢复一台实例或一个目录，记录实际恢复耗时、缺失配置和修复动作；每季度做一次跨可用区或跨地域的恢复演练。没有演练记录的备份，只能算“有备份任务”，不能算“有恢复能力”。

### 6.3 包年包月与按量付费

| 维度 | 包年包月 | 按量付费 |
|---|---|---|
| 付费方式 | 预付 1 个月到数年 | 按秒/小时结算，周期出账 |
| 单价 | 长期折扣通常更大 | 单价较高，适合短期 |
| 停机行为 | 到期前资源保留 | 普通停机仍可能计费，节省停机模式才减免部分费用 |
| 适用 | 7×24 稳定基线、可预测的数据库 | 临时扩容、压测、CI、试点和突发流量 |
| 主要风险 | 买错规格、退订损失、闲置浪费 | 忘记释放、流量突增、EIP/快照等隐性费用 |

稳定基线用包年包月或节省计划锁定折扣，突发部分用按量付费和弹性伸缩补足。云成本治理从资源生命周期开始：释放 ECS 不会自动释放独立数据盘、快照、EIP、NAT 网关和负载均衡实例，销毁前按资源清单逐项核对；用预算告警、标签分账和每月闲置资源巡检兜底。

## 七、运维安全与多可用区高可用

### 7.1 堡垒机与最小权限

生产 SSH 入口只到堡垒机（阿里云堡垒机、AWS Systems Manager Session Manager、腾讯云堡垒机或自建跳板机）。堡垒机负责账号统一、MFA、命令审计和会话录像；运维人员不共享密钥，不把 22 端口对 `0.0.0.0/0` 开放。没有堡垒机预算时，至少用 VPN 加一台无公网 IP 的跳板实例，跳板实例的安全组只允许 VPN 网段。

云账号本身也是攻击面：root 账号开 MFA、只用于账单和身份管理；日常通过 RAM 用户/角色和 SSO 登录；程序用 RAM 角色或 STS 临时凭证，严禁把长期 AK 写进代码、镜像和环境变量文件。ActionTrail 或 CloudTrail 日志投递到独立账号的日志桶，保留期覆盖审计要求。

禁止公网数据库：数据库、缓存一律只开私网地址。数据库放私网子网，白名单或安全组只放应用安全组/私网地址，管理操作走 DMS、堡垒机或受审计的查询平台。确需临时公网访问时，走审批，限制单个源 IP、启用 TLS、设置到期时间，用完立即关闭并轮换密码。

### 7.2 多可用区高可用原则

| 组件 | 单可用区风险 | 多可用区做法 |
|---|---|---|
| 无状态应用 | 可用区故障导致全部副本不可用 | 至少跨两个可用区，最好三个；每个可用区能承担故障时的剩余流量 |
| 负载均衡 | 入口单点 | ALB/CLB 选择至少两个可用区交换机，开启跨可用区转发 |
| NAT 网关 | 单 AZ 出网单点 | 每个出网可用区一个 NAT 与 EIP，路由指向本 AZ |
| 数据库 | 主节点所在 AZ 故障即中断 | 使用多可用区主备实例，自动或受控切换，应用重连 |
| 缓存/队列 | 单副本丢失或中断 | 托管多可用区版，或接受缓存重建但队列必须持久化 |
| 堡垒机/监控 | 故障时无法登录或看不到现场 | 管理入口和监控独立于业务 VPC，保留应急通道 |

两个可用区各一台实例时，每台都要能承担 100% 流量，否则一台挂掉另一台会被打满；三个可用区各一台时，单台故障后另外两台各多承担 50%，仍需要留出容量余量。高可用不只是“实例数大于 1”，还包括配额（ECS、EIP、ALB 后端数）、连接数和数据库规格都撑得住故障后的集中流量。

## 八、排障现场手册

排障顺序固定为：先看控制面状态和配置，再看实例内进程与路由，最后抓包和看云监控。不要一上来重启实例——重启会清掉现场，也可能让问题暂时消失。

### 8.1 现象速查表

| 现象 | 最可能原因 | 第一条检查 |
|---|---|---|
| 实例连不上、SSH 超时 | 安全组未放行、无公网入口/路由、实例已停机、sshd 未监听 | `aliyun ecs DescribeInstances` 看实例状态与 IP |
| SSH 提示 `Permission denied (publickey)` | 密钥不对、用户名不对、`authorized_keys` 权限或 sshd 禁用该用户 | `ssh -vvv -i <key> -o IdentitiesOnly=yes <user>@<host>` |
| 安全组拦截 | 方向、端口、源 CIDR 或安全组引用写错 | `aliyun ecs DescribeSecurityGroupAttribute` |
| 私网访问公网不通 | 默认路由缺失或指向错 NAT、NAT 与子网不同可用区、SNAT 规则缺失 | `aliyun vpc DescribeRouteTables` 加实例内 `ip route` |
| 域名解析不对或旧 IP | 记录值错、TTL 未过期、本地缓存、CNAME 指向错 | `dig +short <domain>` 并指定 VPC DNS 再查一次 |
| 公网 IP 不通 | EIP 未绑定/带宽为 0、实例无公网 IP、安全组或系统防火墙、欠费 | `aliyun vpc DescribeEipAddresses --AllocationId <eip-id>` |
| 跨可用区或公网丢包、时延高 | 带宽打满、NAT/ALB 规格瓶颈、连接跟踪满、跨地域链路 | `mtr -rwzc 50 <target>` 加云监控网络指标 |
| 磁盘满、服务写日志失败 | journald 无上限、应用日志未轮转、镜像或构建缓存堆积、已删除但仍被占用的文件 | `df -h` 与 `df -i` |
| 跨 VPC 不通 | 只配了一端路由、CIDR 重叠、对等连接未接受、两端安全组未放行 | 检查两端 VPC 的路由表与对等连接状态 |

### 8.2 实例连不上与 SSH 超时

先在控制面确认实例状态与 IP；生产节点没有公网 IP 时，SSH 超时往往是运维机到私网没有路径，而不是安全组：

```bash
# 终端：运维机；工作目录：/ops/runbooks
aliyun ecs DescribeInstances --RegionId cn-shanghai --InstanceName order-prod-a \
  | jq -c '.Instances.Instance[] | {Id:.InstanceId,Status,ZoneId,PublicIp:(.PublicIpAddress.IpAddress // []),PrivateIp:.VpcAttributes.PrivateIpAddress.IpAddress}'
```

预期输出（示例）：

```text
{"Id":"i-2zeexample000a","Status":"Running","ZoneId":"cn-shanghai-e","PublicIp":[],"PrivateIp":["10.20.1.11"]}
```

| 报错 | 含义 | 下一步 |
|---|---|---|
| `Connection timed out` | SYN 没有到达或被丢弃 | 查运维机到目标的路由、安全组入站、NACL、实例是否关机 |
| `Connection refused` | 网络可达，目标端口没有服务监听或主动拒绝 | 进实例查 `ss -lntp` 和 `systemctl status ssh` |
| `Permission denied (publickey)` | TCP 和 SSH 握手正常，认证失败 | 用 `ssh -vvv` 看客户端实际提交的密钥、用户名和 `authorized_keys` |

控制面正常后，用 VNC 或云助手绕过 SSH 查进程、监听端口、认证日志与磁盘。`df` 不可省：磁盘写满会让 PAM 写日志和创建会话失败，表现同样像“SSH 挂了”：

```bash
# 终端：order-prod-a（VNC 或云助手）；工作目录：/var/log
systemctl is-active ssh; ss -lntp | grep ':22'; sudo tail -n 20 /var/log/auth.log; df -h / /var
```

预期输出（示例）：

```text
active
LISTEN 0  128  0.0.0.0:22  0.0.0.0:*  users:(("sshd",pid=812,fd=3))
/dev/vda1  ext4  40G  18G  22G  45% /
```

### 8.3 安全组、路由与公网 IP

安全组核对方向、端口、源或目的；`SourceGroupId` 有值表示引用安全组，`SourceCidrIp` 有值表示放行网段：

```bash
# 终端：运维机；工作目录：/ops/runbooks
aliyun ecs DescribeSecurityGroupAttribute --RegionId cn-shanghai \
  --SecurityGroupId sg-REPLACE_APP --Direction ingress \
  | jq -r '.Permissions.Permission[] | [.PortRange, (.SourceCidrIp // ""), (.SourceGroupId // ""), .Description] | @tsv'
```

预期输出（示例）：两行 TSV，分别是 `8080/8080`（源组 `sg-REPLACE_ALB`）和 `22/22`（源组 `sg-REPLACE_BASTION`），CIDR 列为空。

路由看默认路由是否存在、下一跳是否正确、状态是否可用：

```bash
# 终端：运维机；工作目录：/ops/runbooks
aliyun vpc DescribeRouteTables --RegionId cn-shanghai --RouteTableId vtb-REPLACE_A \
  | jq -r '.RouteTables.RouteTable[].RouteEntrys.RouteEntry[] | [.DestinationCidrBlock, .NextHopType, .NextHopId, .Status] | @tsv'
```

预期输出（示例）：`10.20.0.0/16` 为 `local` 路由；`0.0.0.0/0` 下一跳类型 `NatGateway`、下一跳 `ngw-REPLACE_A`，两条状态均为 `Available`。

EIP 的 `Status` 为 `Available` 表示没绑上，`InUse` 才表示已关联资源；`InstanceType` 能看出它绑在 ECS 还是 NAT 上：

```bash
# 终端：运维机；工作目录：/ops/runbooks
aliyun vpc DescribeEipAddresses --RegionId cn-shanghai --AllocationId eip-REPLACE_A \
  | jq -r '.EipAddresses.EipAddress[] | [.IpAddress,.Status,.InstanceType,.InstanceId,.Bandwidth] | @tsv'
```

预期输出（示例）：`47.100.x.x  InUse  NatGateway  ngw-REPLACE_A  20`。再进实例核对操作系统看到的路由和实际出网：

```bash
# 终端：order-prod-a（经堡垒机）；工作目录：/ops/runbooks
ip -4 route
curl -sS --max-time 5 -o /dev/null -w '%{http_code}\n' https://mirrors.aliyun.com/ubuntu/dists/noble/Release
```

预期输出（示例）：`default via 10.20.1.1 dev eth0` 与 `200`。`default via` 指向交换机网关，不等于公网可达；没有 NAT 或 SNAT 规则时包能出实例但回不来。云上路由表、NAT 网关所在可用区、SNAT 条目要一起看。

### 8.4 DNS 与丢包

DNS 先分清是解析错还是缓存旧。公共 DNS 与 VPC 内置 DNS 的答案可能不同；云内私有域名、内网 Endpoint 必须用 VPC DNS 解析：

```bash
# 终端：运维机；工作目录：/ops/runbooks
dig +short order.example.com
dig +short order.example.com @100.100.2.136
```

预期输出（示例）：两条查询都返回 `order-prod-xxxx.cn-shanghai.alb.aliyuncs.com.`。外网正确而 VPC 内错误时，查私有 DNS 解析器、`/etc/resolv.conf` 和安全组出站是否允许到 VPC DNS 的 UDP/TCP 53；改完 DNS 后用 `getent hosts order.example.com` 验证系统解析路径，排除 `systemd-resolved` 或连接池里的旧缓存。

丢包和时延先量化再定位。`mtr` 能看出丢包发生在哪一跳；单跳偶发丢包但后续没有丢包，可能只是该跳路由器对 ICMP 限速，不代表业务路径丢包：

```bash
# 终端：order-prod-b（经堡垒机）；工作目录：/ops/runbooks
mtr -rwzc 50 10.20.1.11
nstat -az TcpRetransSegs TcpOutSegs
```

预期输出（示例）：

```text
HOST: order-prod-b                Loss%   Snt   Last   Avg  Best  Wrst StDev
  1.|-- 10.20.2.1                0.0%    50    0.4   0.5   0.3   1.2   0.2
  2.|-- 10.20.1.11               0.0%    50    0.9   1.0   0.6   2.4   0.4
TcpRetransSegs                     12
TcpOutSegs                     184203
```

重传率接近 0 时不要把业务慢归因于网络；重传高再看实例带宽是否打满（云监控公网出带宽利用率持续超过 80%）、NAT 连接数、ALB 后端超时和跨地域链路。云监控“丢包率”只反映探测结果，不能替代业务请求失败率。

### 8.5 磁盘满

```bash
# 终端：order-prod-a（经堡垒机）；工作目录：/var/log
df -hT
df -i
sudo du -xh --max-depth=2 /data 2>/dev/null | sort -h | tail -n 10
sudo journalctl --disk-usage
sudo lsof +L1 | head -n 20
```

预期输出（示例）：

```text
Filesystem     Type  Size  Used Avail Use% Mounted on
/dev/vdb1      ext4  100G   96G  4.0G  96% /data
Archived and active journals take up 1.2G in the file system.
```

`du` 看不到但 `df` 显示已满，通常是“文件被删除但进程仍持有句柄”，用 `lsof +L1` 找到进程后重启或让它重新打开日志文件，不要 `rm -rf` 不认识的目录。清理顺序：确认可删的旧归档或构建缓存，截断正在写的日志文件（`truncate -s 0`，不要删正在写的文件），最后才考虑在线扩容云盘；扩盘后还要扩分区和文件系统，XFS 用 `xfs_growfs`，ext4 用 `resize2fs`。预防靠 journald 限制、日志轮转和 80%/90% 两级磁盘告警。

## 九、最佳实践案例

![ECS与VPC云服务器网络案例执行流程](./assets/01-ECS与VPC云服务器网络/03-案例执行流程.svg)

### 9.1 案例背景

一个 B2B 订单系统原来是单台 ECS 跑 Spring Boot 3.5 + Java 21，ECS 绑了 EIP，安全组对公网开放 22/8080，应用日志写在系统盘。业务方要求：入口支持 TLS、应用不再单点、单台实例或单个可用区故障时订单查询不中断、SSH 不暴露到公网、故障后 30 分钟内可恢复到新实例。

目标架构：三台 ECS 跨三个可用区部署 Java 服务 + ALB + VPC 安全组；ALB 做 HTTPS 入口和健康检查，后端安全组只允许 ALB 安全组访问 8080，运维通过堡垒机访问 22；每台实例不分配公网 IP，经各自可用区的 NAT 网关出网；每台挂独立数据盘并开启自动快照。约束是只有单个阿里云账号、单地域 `cn-shanghai`，不引入 Kubernetes。

### 9.2 案例实操

**第一步：网络拓扑与资源规划。** 三台应用分布在 `cn-shanghai-e/f/g`，ALB 选用其中两个可用区的交换机做主备入口，数据库子网预留但不创建公网路由：

![案例实操](./assets/01-ECS与VPC云服务器网络/02-案例实操.svg)

| 资源 | 规划值 | 说明 |
|---|---|---|
| VPC | `10.20.0.0/16` | 预留 `10.20.10.0/24`、`10.20.11.0/24` 给数据库 |
| 应用子网 | 每 AZ 一个 `/24` | 每个子网关联独立路由表 |
| ECS | `ecs.g8i.large` ×3，2 vCPU / 8 GiB | ESSD PL1 系统盘 40 GiB + 数据盘 100 GiB，无公网 IP |
| NAT | 每 AZ 一个增强型 NAT + EIP | 路由表 `0.0.0.0/0` 指向本 AZ 的 NAT，SNAT 仅放行本 AZ 子网 |
| ALB | 公网 ALB，主备可用区 A/B | 后端服务器组挂三台 ECS 的 8080 |
| 安全组 | `sg-order-alb`、`sg-order-app` | 8080 只信任 `sg-order-alb`，22 只信任 `sg-bastion`；规则由同一 IaC 模块管理 |
| 镜像初始化 | Ubuntu 24.04 LTS + cloud-init | 用户、JRE、journald 上限和目录在首次启动完成 |

**第二步：用 Terraform 创建网络与 ECS 底座。** 下面节选只列骨架，安全组规则按上表配置；NAT、SNAT、路由和 ALB 在控制台或 IaC 中补齐。`user_data` 读取 3.6 的 cloud-init 文件：

```hcl
# 文件：deploy/terraform/ecs-order.tf（节选）
locals {
  zones = ["cn-shanghai-e", "cn-shanghai-f", "cn-shanghai-g"] # 按账号实际可用区替换
  names = ["a", "b", "c"]
  cidrs = ["10.20.1.0/24", "10.20.2.0/24", "10.20.3.0/24"]
  tags  = { env = "prod", app = "order", owner = "order-team" }
}

resource "alicloud_vpc" "order" {
  vpc_name   = "vpc-order-prod"
  cidr_block = "10.20.0.0/16"
}

resource "alicloud_vswitch" "app" {
  count        = 3
  vpc_id       = alicloud_vpc.order.id
  cidr_block   = local.cidrs[count.index]
  zone_id      = local.zones[count.index]
  vswitch_name = "vsw-order-app-${local.names[count.index]}"
}

resource "alicloud_security_group" "app" {
  vpc_id = alicloud_vpc.order.id
  name   = "sg-order-app"
}

data "alicloud_images" "ubuntu" {
  name_regex  = "^ubuntu_24_04.*x64"
  most_recent = true
  owners      = "system"
}

resource "alicloud_instance" "app" {
  count                         = 3
  instance_name                 = "order-prod-${local.names[count.index]}"
  image_id                      = data.alicloud_images.ubuntu.images[0].id
  instance_type                 = "ecs.g8i.large"
  security_groups               = [alicloud_security_group.app.id]
  vswitch_id                    = alicloud_vswitch.app[count.index].id
  instance_charge_type          = "PostPaid"
  internet_max_bandwidth_out    = 0
  system_disk_category          = "cloud_essd"
  system_disk_size              = 40
  system_disk_performance_level = "PL1"
  data_disks {
    name                 = "order-data-${local.names[count.index]}"
    size                 = 100
    category             = "cloud_essd"
    performance_level    = "PL1"
    delete_with_instance = false
  }
  user_data = base64encode(file("${path.module}/../cloud-init/order-prod-${local.names[count.index]}.yaml"))
  tags      = local.tags
}
```

**第三步：挂载数据盘并部署应用。** 按云盘 ID 对应实例，下面以 `order-prod-a` 为例，b、c 相同。应用用 systemd 管理；`/etc/order/order.env`（非敏感配置）和 `/etc/order/secret.env`（权限 0600）在部署时写入，不进 cloud-init、不进版本库：

```bash
# 终端：order-prod-a（经堡垒机）；工作目录：/ops/order
lsblk -o NAME,SIZE,TYPE,MOUNTPOINT,SERIAL   # 确认 /dev/vdb 是订单数据盘后再格式化
sudo mkfs.ext4 -L order-data-a /dev/vdb && sudo mkdir -p /data
UUID=$(sudo blkid -s UUID -o value /dev/vdb)
echo "UUID=$UUID /data ext4 defaults,nofail 0 2" | sudo tee -a /etc/fstab
sudo mount -a && findmnt /data
```

预期输出（示例）：`/data /dev/vdb ext4 rw,relatime`。

```ini
# 文件：/etc/systemd/system/order.service
[Unit]
Description=Order API
After=network-online.target
Wants=network-online.target
[Service]
User=app
Group=app
WorkingDirectory=/opt/order
EnvironmentFile=/etc/order/order.env
EnvironmentFile=/etc/order/secret.env
ExecStart=/usr/bin/java -XX:MaxRAMPercentage=70 -XX:+ExitOnOutOfMemoryError -jar /opt/order/app.jar
Restart=on-failure
RestartSec=5
LimitNOFILE=65535
SuccessExitStatus=143
TimeoutStopSec=30
[Install]
WantedBy=multi-user.target
```

运维机的 `~/.ssh/config` 已为三台实例配好经堡垒机的 ProxyJump 别名；滚动部署三台实例，每台重启后等健康检查通过再处理下一台：

```bash
# 终端：运维机；工作目录：/ops/order/release
for h in order-prod-a order-prod-b order-prod-c; do
  scp ./app.jar "$h:/tmp/order-app.jar"
  ssh "$h" 'sudo install -o app -g app -m 0644 /tmp/order-app.jar /opt/order/app.jar \
    && sudo systemctl daemon-reload && sudo systemctl restart order \
    && for i in $(seq 1 30); do curl -fsS http://127.0.0.1:8080/actuator/health >/dev/null && break; sleep 2; done \
    && systemctl is-active order'
done
```

预期输出（示例）：连续三行 `active`。

**第四步：配置 ALB 与 DNS。** 创建公网 ALB，主备可用区选 `vsw-order-app-a` 和 `vsw-order-app-b`；HTTPS 443 绑定 `order.example.com` 证书，HTTP 80 重定向到 HTTPS；服务器组挂三台 ECS 的 8080：

| ALB 配置项 | 值 |
|---|---|
| 服务器组 | `srg-order-prod`，后端 `10.20.1.11/2.11/3.11:8080` |
| 健康检查 | HTTP GET `/actuator/health`，间隔 2 秒，超时 2 秒，健康阈值 2，不健康阈值 2 |
| 连接与会话 | 连接优雅中断 30 秒；不启用源 IP 会话保持 |
| 后端安全组 | `sg-order-app` 入站 8080 源为 `sg-order-alb`；`sg-order-alb` 入站 443/80 来自公网 |
| DNS | `order.example.com` CNAME 指向 ALB 域名，TTL 60 秒 |

**第五步：验证部署。** 先核对三台实例的可用区、私网 IP 和“没有公网 IP”：

```bash
# 终端：运维机；工作目录：/ops/runbooks
aliyun ecs DescribeInstances --RegionId cn-shanghai --InstanceName order-prod \
  | jq -r '.Instances.Instance[] | [.InstanceName, .ZoneId, .VpcAttributes.PrivateIpAddress.IpAddress[0], .Status, ((.PublicIpAddress.IpAddress // []) | length)] | @tsv'
```

预期输出（示例）：

```text
order-prod-a	cn-shanghai-e	10.20.1.11	Running	0
order-prod-b	cn-shanghai-f	10.20.2.11	Running	0
order-prod-c	cn-shanghai-g	10.20.3.11	Running	0
```

再从公网验证入口健康检查、300 次请求的稳定性与解析：

```bash
# 终端：运维机；工作目录：/ops/runbooks
curl -sS -w '\n%{http_code} %{time_total}\n' https://order.example.com/actuator/health
for i in $(seq 1 300); do curl -sS -o /dev/null -w '%{http_code}\n' https://order.example.com/actuator/health; done | sort | uniq -c
dig +short order.example.com
```

预期输出（示例）：

```text
{"status":"UP"}
200 0.038
    300 200
order-prod-xxxx.cn-shanghai.alb.aliyuncs.com.
```

**第六步：故障切换演练。** 计划内切换先把 `order-prod-a` 在服务器组中的权重改为 0，等 30 秒连接排空后再停应用，预期 0 个失败请求。非计划故障直接杀进程，同时在运维机持续探测入口状态码：

```bash
# 终端：运维机；工作目录：/ops/runbooks
(for i in $(seq 1 500); do
  curl -sS -o /dev/null --max-time 2 -w '%{http_code}\n' https://order.example.com/actuator/health
  sleep 0.2
done > /tmp/order-probe.log) &
sleep 2 && ssh order-prod-a 'sudo systemctl kill -s SIGKILL order'
wait && sort /tmp/order-probe.log | uniq -c
```

约 4–6 秒后 ALB 将 a 标记为不健康并把新连接切到 b、c；命令输出探测计数，控制台同时显示后端健康状态，预期（示例）：

```text
    494 200
      6 502
10.20.1.11:8080  Unhealthy
10.20.2.11:8080  Healthy
10.20.3.11:8080  Healthy
```

6 个 502 发生在健康检查判定前的几秒内，这是非计划故障的真实窗口，不要用“多可用区”承诺零错误；对错误敏感的业务要加客户端重试、缩短健康检查间隔或采用计划内摘流。恢复时启动应用并确认入口回到 200：

```bash
# 终端：运维机；工作目录：/ops/runbooks
ssh order-prod-a 'sudo systemctl start order && systemctl is-active order'
curl -sS -o /dev/null -w '%{http_code} %{time_total}\n' https://order.example.com/actuator/health
```

预期输出（示例）：第一行 `active`，第二行 `200 0.041`。

### 9.3 案例结果

最终环境：3 台 `ecs.g8i.large` 分布在 3 个可用区，均无公网 IP；ALB 提供 HTTPS 入口并跨可用区转发；每个可用区一个 NAT 网关出网；应用后端入站只信任 ALB 安全组，SSH 只信任堡垒机安全组。300 次健康检查请求全部返回 200，平均总耗时约 40 毫秒；计划内摘流切换 0 个失败请求；强杀 `order-prod-a` 的演练在健康检查判定窗口内出现 6/500 个 502，约 5 秒后恢复全部 200。

账单与运维上的取舍：每 AZ 一个 NAT 加 EIP 比“只建一个 NAT”多了两组网关费用，但换来了单可用区故障时其余可用区仍能出网；如果预算有限缩成两个可用区，就要保证任意一台实例能承载全部流量，并接受相应的容量冗余。三台实例不绑 EIP、只留 ALB 和堡垒机两个受控入口，公网暴露面从原来的 3×22 + 3×8080 收敛到 ALB 的 443 和堡垒机的受审计入口。

踩过的坑与修正：

- 最初把后端 8080 放开到 `10.20.0.0/16`，虽然通了，但违背分层白名单原则；改成引用 `sg-order-alb` 后，新增后端不需要再改 CIDR，规则数量反而减少。
- 第一版只在一个可用区放了 NAT 网关，三个子网默认路由都指过去。做单可用区出网演练时发现另外两个可用区的实例无法拉取安全更新；改为每个可用区独立 NAT、独立 SNAT 后消除单点。
- 重建实例后数据盘没有自动挂载，原因是 `/etc/fstab` 写了 `/dev/vdb`，新规格盘符变成 `/dev/nvme1n1`。改为按 UUID 挂载，并把数据盘 `delete_with_instance = false`，释放实例时不会连带删盘。
- ALB 健康检查一度指向 `/`，应用返回 200 但数据库连接池已耗尽，流量仍被继续送入。改为指向包含数据库与下游检查的 `/actuator/health` 后，就绪状态才真实反映可服务能力。
