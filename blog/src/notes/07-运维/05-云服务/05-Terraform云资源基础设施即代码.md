---
title: "Terraform云资源基础设施即代码"
category: "07-运维"
---

# Terraform云资源基础设施即代码

> 这篇从 Terraform 的声明式 IaC 定位讲起，经过安装与最小验证、HCL 基础、state 管理、标准工作流、模块化、多环境、已有资源导入与漂移控制，再到 CI 中的 plan/apply 审批流，最后落到常见故障排查和一个用 Terraform 创建 VPC、ECS/EC2、安全组与对象存储并接入 CI 的完整案例。
>
> 学完能用 Terraform/OpenTofu 声明式地创建、变更与销毁云资源，把 state 放进带锁的远程 backend，用模块与目录隔离多环境，并让每次基础设施变更都经过 plan 评审与可追溯的 CI 流程。

## 一、Terraform 的定位与边界

![Terraform云资源基础设施即代码技术全景](./assets/05-Terraform云资源基础设施即代码/01-技术全景.svg)

### 1.1 核心判断：声明式配置 + state 账本

Terraform 用 HCL 描述云资源的期望终态：`plan` 同时比较**配置**、**state**、**云端真实状态**三方差异并输出"将新增/修改/销毁几个资源"，`apply` 通过 provider 调云 API 把真实状态收敛到配置。没有配置就不知道终态，没有 state 就不知道哪些资源已经存在、对应哪个云上 ID。

> 核心判断：Terraform 管"云资源的存在与规格"（VPC、子网、安全组、ECS/EC2、对象存储、数据库实例、IAM、DNS），以声明式配置为唯一输入、以 state 为唯一账本。state 丢了就等于失去控制，所以远程 backend 与锁不是高级选项，而是第一天就要做的事。

![核心判断：声明式配置 + state 账本](./assets/05-Terraform云资源基础设施即代码/02-核心判断-声明式配置-state-账本.svg)

### 1.2 声明式 IaC 与 Ansible 的分工

| 维度 | 声明式 IaC（Terraform / OpenTofu） | 命令式（CLI 脚本 / Shell / Ansible ad-hoc） |
|---|---|---|
| 输入 | 期望终态 | 操作步骤 |
| 变更预览 | `plan` 精确到每个属性 diff | 无，或自己写 dry-run |
| 状态账本 | state 记录资源 ID 与属性 | 无，靠命名约定或实时查询 |
| 适合 | 云资源生命周期、网络、IAM、DNS、存储 | 一次性操作、数据迁移、资源内部配置 |

| 层 | 回答的问题 | 工具 |
|---|---|---|
| 云资源 | 是否存在、规格多大、网络与权限关系 | Terraform / OpenTofu |
| 资源内配置 | 装什么包、写什么文件、起什么进程 | Ansible / cloud-init |
| 运行时负载 | 副本数、滚动发布、流量与弹性 | Kubernetes + Argo CD |

一句话：**Terraform 建出房子，Ansible 装修，Kubernetes 决定谁住在里面**。Terraform 用 `output` 输出实例 IP 与资源 ID，实例创建后的 Java、Nginx、配置模板由 Ansible 管。

### 1.3 什么时候不该用 Terraform

- **资源内部配置**：装包、写配置文件、改内核参数、滚动重启属于配置管理；用 `remote-exec`/`local-exec` 做这些既不可预览也不幂等，交给 Ansible 或 cloud-init。
- **秒级/高频弹性与流量**：自动伸缩组、HPA、网关权重由运行时控制器负责；Terraform 只定义伸缩组本身，不追着每次扩缩容改 state。
- **单人本地 state 的多人生产环境**：没有共享 backend、锁与评审的 Terraform 只是"能调云 API 的脚本"。

> 版本基线（2026-11）：Terraform 1.13+（BUSL 许可；1.10 起 S3 backend 原生锁 `use_lockfile`，1.5 起 `import` 块，1.7 起 `removed` 块）；OpenTofu 1.10+（MPL 2.0 开源分支，命令为 `tofu`，HCL 与 Terraform 1.5+ 基本兼容并额外提供 state 加密）；AWS Provider 6.x。本篇以 AWS 为例，其他云厂商 resource 名称不同但 HCL 语义一致。

> 边界：`terraform apply` 会真实创建或删除云资源并产生费用；任何出现销毁（`-/+` 替换、`destroy`、删除资源块）的 plan 都必须人工确认。state 文件包含全部资源属性与敏感值，提交进 Git 等同泄露凭据与内网拓扑。

## 二、安装与最小验证

### 2.1 安装与版本固定

```bash
# macOS：brew install terraform（OpenTofu：brew install opentofu）
# Linux amd64：下载二进制并校验 SHA256（版本号按最新补丁替换）
export TFVER=1.13.4
curl -fsSLO "https://releases.hashicorp.com/terraform/${TFVER}/terraform_${TFVER}_linux_amd64.zip"
curl -fsSLO "https://releases.hashicorp.com/terraform/${TFVER}/terraform_${TFVER}_SHA256SUMS"
sha256sum -c --ignore-missing "terraform_${TFVER}_SHA256SUMS"
sudo unzip -o "terraform_${TFVER}_linux_amd64.zip" -d /usr/local/bin
terraform version        # 预期：Terraform v1.13.4 / on linux_amd64
```

版本固定做两层：仓库根放 `.terraform-version`（tenv、asdf、mise 读取），配置里写 `required_version`。OpenTofu 只需把命令换成 `tofu`，参数与 HCL 一致；两者不要在同一 state 上交替执行。

### 2.2 provider 认证（以 AWS 为例）

```bash
export AWS_PROFILE=terraform-prod          # ~/.aws/config 中配置 SSO 或 assume role
export AWS_REGION=ap-southeast-1
aws sso login --profile "$AWS_PROFILE"     # 本地用短期 SSO 凭证，不落长期 Access Key
aws sts get-caller-identity               # 预期输出含 Account 与 arn:aws:sts::<账号>:assumed-role/...
```

原则：provider 不写死密钥，走标准凭证链（环境变量、`AWS_PROFILE`、CI 的 OIDC Web Identity）；密钥不写进 `.tf`、`.tfvars`、README 或 CI 日志。

### 2.3 最小资源示例

```hcl
# main.tf
terraform {
  required_version = "~> 1.13.0"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }
}

provider "aws" {
  region = "ap-southeast-1"
}

resource "aws_s3_bucket" "demo" {
  bucket_prefix = "octo-tf-demo-"
  tags = {
    Project = "terraform-demo"
    Managed = "terraform"
  }
}

output "bucket_arn" {
  value = aws_s3_bucket.demo.arn
}
```

```bash
terraform fmt -check
terraform init
terraform validate
terraform plan -out=tfplan
terraform apply tfplan
terraform output bucket_arn
```

预期输出（示例）：

```text
Terraform has been successfully initialized! ... Plan: 1 to add, 0 to change, 0 to destroy.
Apply complete! Resources: 1 added, 0 changed, 0 destroyed.
"arn:aws:s3:::octo-tf-demo-20261217000000000000000000"
```

### 2.4 清理与 .gitignore

`terraform destroy` 的预期输出为 `Destroy complete! Resources: 1 destroyed.`。`.gitignore` 至少排除：

```gitignore
# .gitignore
.terraform/
*.tfstate
*.tfstate.*
*.tfplan
terraform.tfvars
crash.log
```

`.terraform.lock.hcl` **必须提交**：它记录 provider 精确版本与校验和，保证任何机器 `terraform init` 拿到同一个 provider 二进制；`.terraform/` 是 provider 缓存目录，不提交。`terraform.tfvars` 只有非敏感值时才可提交，含敏感值的文件用别的文件名并通过 `-var-file` 显式传入。

## 三、HCL 基础

### 3.1 文件组织与块类型

Terraform 把一个目录下所有 `*.tf` 当作同一个 module 合并加载，文件名只是组织手段；推荐按职责拆 `versions.tf`、`providers.tf`、`backend.tf`、`variables.tf`、`main.tf`、`storage.tf`、`outputs.tf`。变量文件自动加载 `terraform.tfvars`、`terraform.tfvars.json`、`*.auto.tfvars`，其余用 `-var-file` 传入。

| 块 | 作用 | 关键点 |
|---|---|---|
| `terraform {}` | 版本约束、provider 需求、backend | 可多次出现，配置合并 |
| `provider "aws" {}` | region、默认标签、认证参数 | 认证走环境，不写密钥 |
| `resource "type" "name"` | 声明一个云资源 | 地址形如 `aws_instance.app` |
| `variable "name" {}` | 模块输入 | 带 `type`、`default`、`validation` |
| `locals {}` | 局部命名与派生值 | 不对外暴露 |
| `output "name" {}` | 模块输出 | 跨 stack 只暴露必要值 |

### 3.2 resource 与 data source

data source 查询动态信息（AMI 随镜像更新变化、可用区随账号变化），resource 声明资源；resource 引用 data 或其他 resource 的属性时自动建立**隐式依赖**，不需要手写 `depends_on`。

```hcl
# data.tf
data "aws_ami" "ubuntu" {
  most_recent = true
  owners      = ["099720109477"]        # Canonical 官方账号
  filter {
    name   = "name"
    values = ["ubuntu/images/hvm-ssd-gp3/ubuntu-noble-24.04-amd64-server-*"]
  }
}
```

resource 常用 meta-argument：`count`、`for_each`、`depends_on`、`provider`、`lifecycle`。`depends_on` 只用于隐式引用表达不了的依赖（例如等待外部控制器写完权限），滥用会让 plan 无法并行并掩盖建模问题。`provisioner "local-exec"` 不进入 plan 差异、失败还会留下半成品资源，只作最后手段。

### 3.3 variable、locals 与 output

```hcl
# variables.tf
variable "env" {
  type    = string
  default = "prod"
}

variable "instance_type" {
  type        = string
  default     = "t3.micro"
  validation {
    condition     = contains(["t3.micro", "t3.small"], var.instance_type)
    error_message = "instance_type 只允许 t3.micro 或 t3.small。"
  }
}

# locals.tf
locals {
  name = "octo-orders-${var.env}"
  common_tags = {
    Project     = "octo-orders"
    Environment = var.env
    ManagedBy   = "terraform"
  }
}
```

`variable` 是模块的输入契约（类型 + 校验 + 默认值），`locals` 是模块内部的命名与派生（外部无法覆盖）。`validation` 把错误拦在 plan 之前：非法规格、`0.0.0.0/0` 这类危险 CIDR 都应在这里拒绝。`output` 加 `sensitive = true` 后 CLI 显示 `(sensitive value)`，但 state 中仍是明文（见 4.3 节）。

### 3.4 表达式、count 与 for_each

| 维度 | `count` | `for_each` |
|---|---|---|
| 输入 | 整数 | map 或 set(string) |
| 访问 | `[count.index]` | `[each.key]` / `each.value` |
| 删除中间项 | 后续索引位移，可能重建资源 | 只影响被删除的 key |
| 适用 | 完全等价、不单独增删的副本 | 有稳定 key 的资源集合（子网、桶、用户） |

```hcl
locals {
  public_subnets = {
    for idx, az in slice(data.aws_availability_zones.available.names, 0, 2) :
    az => cidrsubnet("10.10.0.0/16", 8, idx + 1)   # 10.10.1.0/24、10.10.2.0/24
  }
}
```

`for` 表达式把可用区列表转成 `{可用区 => CIDR}` 映射：可用区名作 key，以后增删可用区不会让已有子网整体位移；表达式可用 `terraform console` 验证（`cidrsubnet("10.10.0.0/16", 8, 1)` 输出 `10.10.1.0/24`）。

## 四、State 管理

### 4.1 state 是什么、本地 state 的问题

state 是 Terraform 的账本：把配置地址（`aws_instance.app`）映射到真实资源 ID 与全部属性，并记录依赖关系。`plan` 靠 state 区分"要新建"还是"要修改"；删掉 state 里的条目，Terraform 就认为资源不存在并计划重建。本地 `terraform.tfstate` 无法多人协作、没有跨机器锁、换台电脑就"丢失基础设施"、含全部敏感属性且没有历史版本，只适合第一次单机试验。

### 4.2 远程 backend：S3 与原生锁

```hcl
# backend.tf
terraform {
  backend "s3" {
    bucket       = "octo-tfstate-2026"
    key          = "prod/orders/terraform.tfstate"
    region       = "ap-southeast-1"
    encrypt      = true
    use_lockfile = true   # Terraform 1.10+：用 <key>.tflock 对象加锁，替代 DynamoDB 表
  }
}
```

state 桶本身在 Terraform 之外引导创建，并满足：开启版本控制（state 写坏可回滚历史版本）、服务端加密（SSE-S3 或 SSE-KMS）、阻止公共访问、桶策略拒绝非 TLS、IAM 只允许访问指定 key 前缀。Terraform < 1.10 需额外用 `dynamodb_table = "terraform-locks"` 做锁；1.10+ 设 `use_lockfile = true` 后不再需要。迁移本地 state：`terraform init -migrate-state`，确认复制后本地 `terraform.tfstate` 可删除。跨 stack 引用用 `data "terraform_remote_state" "network"` 只读对方暴露的 `outputs`。

### 4.3 锁与敏感信息

- 锁冲突 `Error acquiring the state lock`：有另一个 apply 正在进行，或上次进程被强杀留下锁。**先确认持有者已死**（看 CI run 状态、锁对象最后修改时间），再 `terraform force-unlock <LOCK_ID>`；不要手删 `.tflock` 文件。
- state 明文含资源属性、连接串、随机密码：`sensitive = true` 只控制终端不显示，plan 文件与 `terraform show -json` 里仍是明文。保护手段是后端 SSE-KMS、IAM 最小权限、S3 访问日志与 CloudTrail，CI 日志不打印 `terraform show -json`。
- 尽量不让 Terraform 生成或持有长期密钥：数据库密码由 Secrets Manager 生成，Terraform 只建 secret 容器；必须传入的初始口令用变量 + `sensitive`，并安排轮换。

### 4.4 workspace 与目录隔离

| 方式 | 隔离粒度 | 凭据与审批 | 适用场景 |
|---|---|---|---|
| 目录隔离（推荐） | 每环境独立目录、backend key、state | 可按目录配不同 CI 角色与审批 | 生产/预发/开发差异大 |
| workspace | 同一份配置多个 state（`terraform.workspace`） | 共享凭据与后端，易 apply 错 workspace | 临时环境、完全同构副本 |
| 只有 tfvars 不同 | **同一个 state** | 没有隔离 | 不能用于环境隔离 |

## 五、标准工作流

### 5.1 init → validate → plan → apply → destroy

```bash
terraform init -input=false -backend-config=backend.hcl   # 下载 provider、初始化 backend
terraform fmt -recursive                                  # 统一格式；CI 用 -check 只检查
terraform validate                                        # 语法与类型校验，不访问云 API
terraform plan -input=false -lock-timeout=5m -out=tfplan  # 生成二进制 plan 文件
terraform show -no-color tfplan                           # 转文本供审阅或贴 PR 评论
terraform apply -input=false tfplan                       # 应用已审阅的那份 plan
terraform destroy                                         # 仅非生产/沙箱；生产下线走删配置 + 评审
```

`plan -out=tfplan` 把"审阅的那份计划"固定下来，`apply tfplan` 不再重新计算，避免审阅后到执行之间云上变化被悄悄带入。`-detailed-exitcode` 给 CI 用：退出码 `0` 无变更、`1` 出错、`2` 有变更待应用。

```bash
terraform plan -detailed-exitcode -lock=false >/dev/null; echo "exit=$?"
# 无变更：exit=0；有待变更：exit=2
```

### 5.2 target 与 replace 的边界

```bash
terraform plan -target=module.network            # 只对单个模块计划，仅限救火或首次引导
terraform plan -replace=aws_instance.app         # 显式重建，替代已废弃的 terraform taint
```

`-target` 会留下"只更新部分 state"的结果，后续全量 plan 可能冒出当时被跳过的耦合变更，只用于紧急修复且事后必须补一次完整 plan/apply。日常重建用 `-replace` 并在 PR 说明原因；两者都不应出现在常规发布脚本里。

## 六、模块化

### 6.1 何时拆模块

同一组资源在 3 个以上环境或项目重复、有清晰输入输出边界（如 network 只产出 `vpc_id` 与子网列表）、需要按版本被多个 stack 引用时再拆；为两个 resource 包一层 module 只增加跳转成本，不是模块化。

### 6.2 module 调用与版本

```hcl
module "network" {
  source = "../../modules/network"     # 本地路径；registry/git 源才支持 version
  # version = "~> 1.2.0"

  project        = "octo-orders"
  env            = var.env
  vpc_cidr       = "10.10.0.0/16"
  azs            = slice(data.aws_availability_zones.available.names, 0, 2)
  public_subnets = ["10.10.1.0/24", "10.10.2.0/24"]
}
```

| source 形式 | 示例 | 版本固定 |
|---|---|---|
| 本地路径 | `../../modules/network` | 随仓库一起评审 |
| Registry | `terraform-aws-modules/vpc/aws` | 必须写 `version = "~> 5.0"` |
| Git | `git::https://github.com/org/repo.git//modules/network?ref=v1.2.0` | 固定 tag 或 commit SHA，不用分支 |

模块升级流程：改 `version` → `terraform init -upgrade` → `terraform plan` 审阅（重点看 `-/+` 替换）→ 先 staging apply → 再合入 prod。

### 6.3 最小模块示例：modules/network

模块输入 `variables.tf`：`project`、`env`、`vpc_cidr`（均 string），`azs`、`public_subnets`（均 list(string)）。

```hcl
# modules/network/main.tf
resource "aws_vpc" "this" {
  cidr_block           = var.vpc_cidr
  enable_dns_hostnames = true
  tags                 = { Name = "${var.project}-${var.env}-vpc" }
}
resource "aws_internet_gateway" "this" {
  vpc_id = aws_vpc.this.id
  tags   = { Name = "${var.project}-${var.env}-igw" }
}
resource "aws_subnet" "public" {
  count                   = length(var.public_subnets)
  vpc_id                  = aws_vpc.this.id
  cidr_block              = var.public_subnets[count.index]
  availability_zone       = var.azs[count.index]
  map_public_ip_on_launch = true
  tags                    = { Name = "${var.project}-${var.env}-public-${count.index + 1}" }
}
resource "aws_route_table" "public" {
  vpc_id = aws_vpc.this.id
  route {
    cidr_block = "0.0.0.0/0"
    gateway_id = aws_internet_gateway.this.id
  }
}
resource "aws_route_table_association" "public" {
  count          = length(aws_subnet.public)
  subnet_id      = aws_subnet.public[count.index].id
  route_table_id = aws_route_table.public.id
}
```

```hcl
# modules/network/outputs.tf
output "vpc_id" {
  value = aws_vpc.this.id
}
output "public_subnet_ids" {
  value = aws_subnet.public[*].id      # splat 表达式：取所有子网 ID 组成列表
}
```

### 6.4 模块反模式

不要在模块里堆 `enable_xxx` 布尔开关（超过 3 个就该拆成两个模块）；硬编码 region、账号 ID、环境名；输出整个 resource 对象而不是最小必要字段；把 `provider` 块写进子模块（子模块应继承调用方 provider）；没有 README 与示例。模块的输入输出就是它的 API，改 API 要像改公共库一样做兼容性评审。

## 七、多环境管理

### 7.1 推荐目录结构

```text
infra/
├── modules/
│   └── network/{main.tf,variables.tf,outputs.tf}
└── envs/
    ├── staging/{backend.hcl,terraform.tfvars,versions.tf,providers.tf,variables.tf,main.tf,outputs.tf}
    └── prod/{backend.hcl,terraform.tfvars,versions.tf,providers.tf,variables.tf,main.tf,storage.tf,outputs.tf}
```

每个环境目录是一份独立 root module：独立 backend key、state、变量文件与 CI 审批。共享逻辑放 `modules/`，环境差异放各自的 `terraform.tfvars` 与少量 `main.tf`（如 prod 多可用区、删除保护）。

### 7.2 tfvars、backend.hcl 与变量优先级

`backend.tf` 只写 `terraform { backend "s3" {} }`，桶与 key 放 `backend.hcl`，让同一套目录在本地与 CI 注入不同配置：

```hcl
# infra/envs/prod/backend.hcl
bucket       = "octo-tfstate-2026"
key          = "prod/orders/terraform.tfstate"
region       = "ap-southeast-1"
encrypt      = true
use_lockfile = true
```

变量优先级从低到高：`variable` 默认值 → `TF_VAR_name` 环境变量 → `terraform.tfvars` / `terraform.tfvars.json` → `*.auto.tfvars`（按文件名字典序）→ `-var-file` / `-var`（按命令行顺序，后者覆盖前者）。`-var` 适合临时覆盖，不要把密钥放命令行参数（会进 shell 历史和 `ps`）。

```bash
cd infra/envs/prod
terraform init -backend-config=backend.hcl
terraform plan -var-file=terraform.tfvars -out=tfplan
```

## 八、已有资源、漂移与变更控制

### 8.1 导入已有资源

`import` 块（Terraform 1.5+）把已存在的云资源纳入 state，配合 `-generate-config-out` 生成 HCL 草稿：

```hcl
# import.tf
import {
  to = aws_s3_bucket.assets
  id = "octo-orders-prod-assets"
}
```

```bash
terraform plan -generate-config-out=generated.tf    # 为 import 目标生成配置草稿
# 审阅 generated.tf：补齐 tags、versioning 等真实配置后移入正式 .tf，删除 generated.tf
terraform plan                                      # 应只显示 import，不再有属性变更
terraform apply
```

`terraform import aws_s3_bucket.assets octo-orders-prod-assets` 是旧方式，只写 state 不生成配置。导入的验收标准是**导入后再 plan 得到 `No changes`**：如果 plan 还显示修改，直接 apply 会把资源改成配置的样子，必须先对齐。所有环境都 apply 过后，从配置里删除 `import` 块。

### 8.2 漂移检测

`terraform plan` 默认先 refresh：读取真实属性并更新内存中的 state，所以控制台手工改过的标签、规格会出现在 plan 里（显示为把真实值改回配置值）。

```bash
terraform plan -refresh-only        # 只刷新 state 不产生资源变更；apply -refresh-only 即接受现实
terraform plan -refresh=false       # 跳过刷新省 API 调用，大 stack 提速，但看不到漂移
terraform plan -detailed-exitcode   # CI 定时巡检：exit=2 说明有漂移或有待合入的配置变更
```

漂移来源：控制台手改、云厂商自动更新属性、自动伸缩改期望容量、外部控制器加标签。能收回 Terraform 管的就 `plan/apply` 收敛，确属外部系统管理的字段用 `ignore_changes` 声明。

### 8.3 lifecycle：ignore_changes、prevent_destroy 与替换

```hcl
resource "aws_instance" "app" {
  # ... 其他参数
  lifecycle {
    prevent_destroy       = true                        # 禁止通过 Terraform 销毁或替换
    ignore_changes        = [ami, tags["LastModified"]] # 忽略这些属性的远端变化
    create_before_destroy = true                        # 替换时先建新再删旧
  }
}
```

- `prevent_destroy` 只在 Terraform 计划销毁或替换时报错，控制台删除它拦不住；真正要下线时先删这一行、经评审后再 apply。
- `ignore_changes` 用于外部控制器会修改的字段（自动伸缩期望容量、成本系统打的标签、`data.aws_ami` 新版本导致的 `ami` 变化）；它让配置与真实值长期不一致，不要用来掩盖本该收敛的偏差。
- `create_before_destroy` 适合可短暂并存的资源（安全组、证书）；有唯一名称约束的资源可能因冲突失败。`replace_triggered_by` 让某资源随依赖变化重建；`precondition`/`postcondition` 在 plan/apply 时做断言。

### 8.4 moved 与 removed：重构而不重建

改模块结构或重命名资源后地址会变，Terraform 会计划"删旧建新"。用 `moved` 把旧地址映射到新地址，plan 显示"已移动"而不是销毁重建：

```hcl
moved {
  from = aws_subnet.public
  to   = module.network.aws_subnet.public
}
```

带 `count`/`for_each` 的资源要逐实例写地址（`aws_subnet.public[0]` → `module.network.aws_subnet.public[0]`），大规模迁移用 `terraform state mv` 逐条操作。`moved` 写在代码里可评审、可追溯，所有环境 apply 后可删除。要把资源移出管理但不销毁，用 Terraform 1.7+ 的 `removed` 块：`removed { from = aws_instance.legacy  lifecycle { destroy = false } }`（只从 state 移除，不调用删除 API）。

## 九、CI 中执行 plan 与 apply

### 9.1 流程与权限模型

![流程与权限模型](./assets/05-Terraform云资源基础设施即代码/03-流程与权限模型.svg)

五条设计原则：PR 只跑最小权限角色（state 只读 + 锁对象读写）的 `plan` 并更新同一条评论；main 合并后在 `production` 环境审批门后**重新 plan** 再 apply（不复用 PR 的 plan 文件）；OIDC 换短期角色，仓库不存云密钥；`concurrency` 串行化同一环境的运行且不取消进行中的 apply；S3 原生锁兜底并发。plan 角色 trust policy 限定 `sub` 为 `repo:org/repo:pull_request`，apply 角色限定为 `repo:org/repo:environment:production`，权限分离。

### 9.2 workflow：PR 评论 plan，main 审批后 apply

```yaml
# .github/workflows/terraform.yml
name: terraform

on:
  pull_request:
    paths: ["infra/**", ".github/workflows/terraform.yml"]
  push:
    branches: [main]
    paths: ["infra/**"]

permissions:
  id-token: write        # OIDC 换 AWS 短期凭证，不存长期 Access Key
  contents: read
  pull-requests: write   # 在 PR 上发/更新 plan 评论

concurrency:
  group: terraform-prod
  cancel-in-progress: false   # 不能让进行中的 apply 被新 run 取消

env:
  TF_VERSION: 1.13.4
  AWS_REGION: ap-southeast-1

jobs:
  plan:
    runs-on: ubuntu-24.04
    defaults: { run: { working-directory: infra/envs/prod } }
    steps:
      - uses: actions/checkout@v4
      - uses: aws-actions/configure-aws-credentials@v4
        with:
          role-to-assume: ${{ vars.AWS_TF_PLAN_ROLE_ARN }}
          aws-region: ${{ env.AWS_REGION }}
      - uses: hashicorp/setup-terraform@v3
        with: { terraform_version: "${{ env.TF_VERSION }}", terraform_wrapper: false }
      - name: Init and validate
        run: |
          terraform init -input=false -backend-config=backend.hcl
          terraform validate -no-color
      - name: Plan
        id: plan
        run: |
          set +e
          terraform plan -input=false -no-color -lock-timeout=5m -detailed-exitcode -out=tfplan
          rc=$?
          set -e
          if [ "$rc" -ne 0 ] && [ "$rc" -ne 2 ]; then exit "$rc"; fi   # 0 无变更，2 有变更
          echo "exitcode=$rc" >> "$GITHUB_OUTPUT"
      - name: Comment plan on PR
        if: github.event_name == 'pull_request'
        uses: actions/github-script@v7
        env: { PLAN_EXIT: "${{ steps.plan.outputs.exitcode }}" }
        with:
          script: |
            const { execSync } = require('child_process');
            const plan = execSync('terraform show -no-color tfplan', { cwd: 'infra/envs/prod', maxBuffer: 10 * 1024 * 1024 }).toString();
            const fence = '```', marker = '<!-- terraform-plan -->';
            const body = [marker, '### Terraform Plan (prod)', `exit code: ${process.env.PLAN_EXIT}（0=无变更，2=有变更）`, '', '<details><summary>展开 plan</summary>', '', fence + 'hcl', plan.slice(-60000), fence, '', '</details>'].join('\n');
            const { data: comments } = await github.rest.issues.listComments({ ...context.repo, issue_number: context.issue.number });
            const found = comments.find(c => c.body.includes(marker));
            if (found) await github.rest.issues.updateComment({ ...context.repo, comment_id: found.id, body });
            else await github.rest.issues.createComment({ ...context.repo, issue_number: context.issue.number, body });

  apply:
    needs: plan
    if: github.event_name == 'push' && github.ref == 'refs/heads/main'
    runs-on: ubuntu-24.04
    environment: production     # Settings → Environments 配 required reviewers
    defaults: { run: { working-directory: infra/envs/prod } }
    steps:
      - uses: actions/checkout@v4
      - uses: aws-actions/configure-aws-credentials@v4
        with:
          role-to-assume: ${{ vars.AWS_TF_APPLY_ROLE_ARN }}
          aws-region: ${{ env.AWS_REGION }}
      - uses: hashicorp/setup-terraform@v3
        with: { terraform_version: "${{ env.TF_VERSION }}", terraform_wrapper: false }
      - name: Init, plan and apply
        run: |
          terraform init -input=false -backend-config=backend.hcl
          terraform plan -input=false -no-color -lock-timeout=5m -out=tfplan
          terraform apply -input=false -no-color tfplan
```

> 边界：fork 提交的 PR 拿不到 `id-token` 与 secrets，OIDC 会失败，这是预期保护，不要为了"让 fork PR 也能跑 plan"改成 `pull_request_target` 并 checkout 不可信代码。plan 文本把 schema 敏感属性显示为 `(sensitive value)`，但 plan 文件与 `show -json` 仍含明文敏感值，不要把 `tfplan` 作为公开 artifact 长期保留。

## 十、常见故障排查

### 10.1 现象速查表

| 现象 | 最可能原因 | 第一条检查 |
|---|---|---|
| `No valid credential sources found` / `failed to refresh cached credentials` | 未配置 profile 或环境变量，SSO 会话过期 | `aws sts get-caller-identity --profile "$AWS_PROFILE"` |
| `AccessDenied` / `not authorized to perform: iam:PassRole` | IAM 权限不足，或 CI OIDC 角色 trust policy 的 `sub` 不匹配 | 读报错里的 `<action>` 与 `User: arn:aws:sts::...:assumed-role/...`，核对策略与 trust |
| `Error acquiring the state lock` | 上次 apply 中断、并发 run、锁对象残留 | `aws s3api head-object --bucket <state桶> --key <key>.tflock --query LastModified` |
| `BucketAlreadyExists` / `BucketAlreadyOwnedByYou` / `already exists` | 桶名全局冲突、控制台已建、state 丢失 | `aws s3api head-bucket --bucket <name> --query @` 后决定改名或 `import` |
| `DependencyViolation` / `ResourceInUse`（删 VPC 失败） | VPC 内仍有安全组、ENI、实例，含手工创建资源 | `aws ec2 describe-network-interfaces --filters Name=vpc-id,Values=<vpc-id>` |
| 依赖顺序错 / `Cycle: ...` 循环依赖 | 缺少隐式引用，或两个安全组互相引用成环 | `terraform graph \| dot -Tsvg > graph.svg` |
| 敏感值出现在日志、评论或 state | 输出漏标 `sensitive`、用了 `show -json`、state 桶权限过宽 | `grep -n "sensitive" outputs.tf`；`aws s3api get-bucket-policy --bucket <state桶>` |
| 版本升级后报错或要求迁移 state | provider 破坏性变更、`required_version` 不满足 | `terraform version && terraform providers` |
| `Inconsistent dependency lock file` / checksum mismatch | `.terraform.lock.hcl` 未提交或缺少目标平台哈希 | `terraform providers lock -platform=linux_amd64 -platform=darwin_arm64` |

### 10.2 认证失败与 state 锁

认证失败先看报错里的 `User`/`Role` ARN 与 `<action>`：是"调用者不对"还是"权限不够"。本地用 `aws sts get-caller-identity` 确认当前身份；CI 检查 `role-to-assume` 的 trust policy 是否允许该仓库的 `sub`，以及仓库变量是否配到了正确环境。看 provider 读了哪条凭证链：`TF_LOG=DEBUG terraform plan 2>&1 | grep -i -E "credential|profile|assume"`。

```text
Error: Error acquiring the state lock
Lock Info:
  ID:        8f3c2a1e-6b1d-4a0e-9d5c-2f7a1b3c4d5e
  Path:      octo-tfstate-2026/prod/orders/terraform.tfstate
  Operation: OperationTypeApply
  Who:       runner@github-actions
  Created:   2026-11-20 08:12:31.123456 +0000 UTC
```

锁处理顺序：看 `Who`/`Created` 对应哪次 CI run 或哪台机器 → 确认对方进程已结束 → `terraform force-unlock 8f3c2a1e-6b1d-4a0e-9d5c-2f7a1b3c4d5e`。如果是流水线并发导致的，检查工作流是否漏了 `concurrency`。

### 10.3 资源冲突、依赖顺序与循环依赖

- **桶/实例名已存在**：自己账号里手工创建的用 `import` 块纳管（8.1 节），不要改名重建丢数据；别人占用的全局唯一名字只改自己的命名（加项目与环境前缀）。
- **删除 VPC 报 `DependencyViolation`**：Terraform 只知道自己 state 里的依赖，VPC 里手工建的 ENI、负载均衡、安全组它不知道；用 `describe-network-interfaces`、`describe-security-groups --filters Name=vpc-id,Values=<vpc-id>` 找残留并清理或导入。
- **依赖顺序错**：优先补隐式引用（`subnet_id = module.network.public_subnet_ids[0]`），只有外部动作才用 `depends_on`。
- **循环依赖 `Cycle`**：典型是应用安全组与数据库安全组在 `ingress` 块里互相引用。修法是把规则拆成独立的 `aws_vpc_security_group_ingress_rule` / `aws_vpc_security_group_egress_rule` 资源：规则引用两个安全组 ID，安全组本身不再互相引用，依赖图变为有向无环。

### 10.4 敏感输出与版本升级

`output` 漏标 `sensitive` 会让值出现在 PR 评论、CI 日志和 `terraform output`；`variable` 加 `sensitive = true` 可让引用它的表达式在 plan 中显示 `(sensitive value)`。已经泄露的密钥视为失陷：先轮换，再改配置，删评论，查 S3 访问日志与 CloudTrail；state 里的明文秘密不能靠改 `sensitive` 消除，需要轮换后由新值覆盖。

版本升级小步走：一次只升一个 minor（Terraform 本体与 AWS provider 分开升）；先在非生产目录执行 `terraform init -upgrade`、`terraform validate`、`terraform plan`，重点读 plan 中任何 `-/+` 替换与 provider 变更说明；`.terraform.lock.hcl` 的变更随 PR 评审提交。大版本升级后 state 可能触发格式升级，升级前用 backend 版本控制保留旧 state 副本；遇到 provider 改名按报错提示执行 `terraform state replace-provider`。

## 十一、最佳实践案例

![Terraform云资源基础设施即代码案例执行流程](./assets/05-Terraform云资源基础设施即代码/04-案例执行流程.svg)

### 11.1 案例背景

订单团队要在 AWS `ap-southeast-1` 为订单服务搭建生产基础环境：一个 VPC（`10.10.0.0/16`，2 个可用区各 1 个公有子网）、一个安全组（只放行来自 VPC 网段的 8080，禁止 `0.0.0.0/0`）、一台 ECS/EC2 计算实例（`t3.micro`，Ubuntu 24.04，强制 IMDSv2）和一个对象存储桶（版本化、阻止公共访问，SSE 加密依赖 S3 默认加密并在评审中确认）。要求：state 放 S3 带原生锁；网络资源复用 `modules/network`；PR 自动贴 plan 评论，合并 main 后经 production 环境审批才 apply；控制台手工改动能被定时 plan 发现。约束：不引入 NAT Gateway 等按小时计费的额外组件，预算每月 15 美元以内。

### 11.2 案例实操

目录结构（仓库根为 `.`）：

```text
.
├── .github/workflows/terraform.yml                  # 9.2 节完整 workflow
└── infra/
    ├── modules/network/{main.tf,variables.tf,outputs.tf}   # 6.3 节完整模块
    └── envs/prod/{backend.hcl,terraform.tfvars,backend.tf,versions.tf,providers.tf,variables.tf,main.tf,storage.tf,outputs.tf}
```

`backend.hcl` 用 7.2 节内容；`backend.tf` 为 `terraform { backend "s3" {} }`（桶与 key 由 `-backend-config` 注入）；`versions.tf` 用 `required_version = "~> 1.13.0"` 与 aws provider `~> 6.0`（同 2.3 节写法）；`providers.tf` 配 `region = var.region` 与 `default_tags { tags = local.common_tags }`（统一标签便于成本分摊与审计）；`terraform.tfvars` 设 `env`、`region`、`instance_type`、`admin_cidr` 四个值。

`variables.tf` 中 `env`、`region` 与带规格校验的 `instance_type` 与 3.3 节完全相同；`admin_cidr` 额外禁止 `0.0.0.0/0`：

```hcl
# infra/envs/prod/variables.tf（节选）
variable "admin_cidr" {
  type        = string
  default     = "10.10.0.0/16"
  description = "允许访问 8080 的源网段，默认仅 VPC 内"
  validation {
    condition     = can(cidrhost(var.admin_cidr, 0)) && var.admin_cidr != "0.0.0.0/0"
    error_message = "admin_cidr 必须是合法 CIDR，且禁止 0.0.0.0/0。"
  }
}
```

`main.tf`（网络模块、安全组、计算实例）：

```hcl
# infra/envs/prod/main.tf
locals {
  name = "octo-orders-${var.env}"
  common_tags = {
    Project     = "octo-orders"
    Environment = var.env
    ManagedBy   = "terraform"
  }
}
data "aws_availability_zones" "available" {
  state = "available"
}
data "aws_ami" "ubuntu" {
  most_recent = true
  owners      = ["099720109477"]        # Canonical
  filter {
    name   = "name"
    values = ["ubuntu/images/hvm-ssd-gp3/ubuntu-noble-24.04-amd64-server-*"]
  }
}
module "network" {
  source         = "../../modules/network"
  project        = "octo-orders"
  env            = var.env
  vpc_cidr       = "10.10.0.0/16"
  azs            = slice(data.aws_availability_zones.available.names, 0, 2)
  public_subnets = ["10.10.1.0/24", "10.10.2.0/24"]
}
resource "aws_security_group" "app" {
  name        = "${local.name}-app"
  description = "orders app: 8080 from admin_cidr"
  vpc_id      = module.network.vpc_id
}
resource "aws_vpc_security_group_ingress_rule" "app_8080" {
  security_group_id = aws_security_group.app.id
  description       = "app port from admin cidr"
  cidr_ipv4         = var.admin_cidr
  from_port         = 8080
  to_port           = 8080
  ip_protocol       = "tcp"
}
resource "aws_instance" "app" {
  ami                         = data.aws_ami.ubuntu.id
  instance_type               = var.instance_type
  subnet_id                   = module.network.public_subnet_ids[0]
  vpc_security_group_ids      = [aws_security_group.app.id]
  associate_public_ip_address = true
  metadata_options {
    http_tokens = "required"        # 强制 IMDSv2，降低 SSRF 窃取实例凭证的风险
  }
  root_block_device {
    volume_size = 20
    volume_type = "gp3"
    encrypted   = true
  }
  lifecycle {
    ignore_changes = [ami]          # 新 AMI 不自动重建实例，升级走变更窗口与 -replace
  }
}
```

`storage.tf` 与 `outputs.tf`（出站沿用安全组默认全放行；生产按需收窄为 80/443）：

```hcl
# infra/envs/prod/storage.tf
resource "aws_s3_bucket" "assets" {
  bucket_prefix = "${local.name}-assets-"   # 全局唯一，Terraform 自动追加随机后缀
}
resource "aws_s3_bucket_versioning" "assets" {
  bucket = aws_s3_bucket.assets.id
  versioning_configuration {
    status = "Enabled"
  }
}
resource "aws_s3_bucket_public_access_block" "assets" {
  bucket                  = aws_s3_bucket.assets.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}
```

`outputs.tf` 输出 `vpc_id`、`public_subnet_ids`、`app_instance_id`、`app_public_ip`、`assets_bucket`（均用对应 resource 或 module 属性，如 `output "assets_bucket" { value = aws_s3_bucket.assets.bucket }`）。

首次落地（state 桶 `octo-tfstate-2026` 已按 4.2 节要求预先创建）：

```bash
cd infra/envs/prod
terraform init -backend-config=backend.hcl
terraform validate
terraform plan -var-file=terraform.tfvars -out=tfplan
```

```text
# 预期输出（示例，节选）
Successfully configured the backend "s3"! ... Success! The configuration is valid.
Plan: 14 to add, 0 to change, 0 to destroy.
Apply complete! Resources: 14 added, 0 changed, 0 destroyed.
app_instance_id = "i-0a1b2c3d4e5f67890"
app_public_ip   = "203.0.113.10"
```

人工审阅后 `terraform apply tfplan`（CI 中由 main 分支的 apply job 在 `production` 环境审批后执行）。验证幂等与漂移：连续执行 `terraform plan -var-file=terraform.tfvars -detailed-exitcode`，无变更时输出 `No changes. Your infrastructure matches the configuration.` 且 `exit=0`；在控制台给实例手工加标签 `Manual=yes` 再 plan，预期出现 `# aws_instance.app will be updated in-place`、`+ "Manual" = "yes"` 与 `Plan: 0 to add, 1 to change, 0 to destroy.`，退出码变为 `exit=2`。执行 `terraform apply tfplan` 后标签收敛回配置，再 plan 恢复 `exit=0`。PR 上 workflow 更新同一条 `<!-- terraform-plan -->` 评论显示 `exit code: 2（有变更）` 与完整 plan；CI 首次运行结果（示例）：PR `plan` 1 分 48 秒通过并评论 `Plan: 14 to add, 0 to change, 0 to destroy.`，main 的 `apply` 在 `production` 环境等待人工审批，批准后 2 分 05 秒完成并输出 `Apply complete! Resources: 14 added, 0 changed, 0 destroyed.`。

成本与清理：

- 成本估算（`ap-southeast-1` 按需价，仅示例，以云厂商价格页与账单为准）：`t3.micro` 约 $7.6/月，公网 IPv4 约 $3.6/月，20 GB gp3 根盘约 $1.6/月，S3 空桶与 state 桶接近 $0，合计约 $13–14/月。没有 NAT Gateway（约 $32/月起），这是 demo 选公有子网的主要原因。
- 清理顺序：S3 桶开了版本控制，直接 `terraform destroy` 会因桶内对象/版本报 `BucketNotEmpty`。先清空对象与历史版本（`aws s3 rm s3://<assets_bucket> --recursive` 并用生命周期规则或控制台清空版本；演示桶也可临时加 `force_destroy = true`，不要带到生产），再在 `infra/envs/prod` 下执行 `terraform destroy -var-file=terraform.tfvars`，预期输出 `Destroy complete! Resources: 14 destroyed.`。

### 11.3 案例结果

首次 plan 给出 14 个新增资源，apply 耗时约 2 分 05 秒（VPC/子网/安全组约 40 秒，EC2 约 70 秒，S3 约 15 秒）；第二次 plan 返回 `No changes`。把同一份配置复制为 `envs/staging` 只改 `backend.hcl` 的 key 与 `terraform.tfvars`，30 分钟内得到一套隔离预发环境，`modules/network` 零修改复用。运行一个月：PR 评论 plan 成为评审标配，一次误改实例规格的提交在 plan 评论里显示 `-/+` 替换（销毁重建），评审当场拦下；控制台手工加标签的漂移被定时 plan 以 `exit=2` 捕获并在下次 apply 收敛；apply job 在 `production` 环境等待人工审批，杜绝了"合并即上线"。失败模式与复盘：首次配置漏写 `use_lockfile`，两个并行 run 出现锁冲突并写了本地 state，迁移 S3 backend 并用 `concurrency` + 原生锁根治；一次导入控制台创建的旧桶后直接 apply，差点把桶 ACL 改掉，之后把"import 后必须 plan 到 No changes 才能 apply"写成硬规则；`ignore_changes = [ami]` 让 AMI 更新不自动重建实例，起初被误认为漂移未收敛，复盘后明确"AMI 更新走带 `-replace` 的变更窗口"并写进运维手册。整体教训：Terraform 的安全感来自"远程 state + 锁 + plan 评审 + 小权限 OIDC + 禁止控制台手改"这套组合，缺任何一环，声明式配置就会和真实云环境悄悄分叉。
