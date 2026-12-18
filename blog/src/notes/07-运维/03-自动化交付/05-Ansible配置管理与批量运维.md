---
title: "Ansible配置管理与批量运维"
category: "07-运维"
---

# Ansible配置管理与批量运维

> 这篇从 Ansible 的 agentless 定位讲起，经过 control node 安装与最小验证、inventory 与组变量、ad-hoc 命令与常用模块、playbook 与 handlers、Jinja2 模板、roles 与 collections、幂等性与 ansible-lint、ansible-vault，再到滚动发布、健康检查与回滚，最后落到排障现场手册和一个批量部署 Java 服务的完整案例。
>
> 学完能在不装 agent 的 Linux 机群上用 playbook 完成配置管理、批量命令与滚动发布；能判断什么问题该不该交给 Ansible，并在 SSH、权限、Python、handler、幂等性出错时按现象查到第一条检查命令。

## 一、Ansible 的定位与边界

![Ansible配置管理与批量运维技术全景](./assets/05-Ansible配置管理与批量运维/01-技术全景.svg)

### 1.1 核心判断：agentless 的 SSH 配置管理

Ansible 的模型只有三样：**inventory**（管哪些机器）、**module**（每台机器上做什么原子动作）、**playbook**（按什么顺序、在哪些机器上做）。被管节点不装 agent，也没有中心数据库：control node 通过 SSH 登录，把用到的 module 临时推过去执行，结果以 JSON 回传后临时文件删除。

> 核心判断：Ansible 管的是"已经存在的服务器上的终态配置"。它不创建云资源（那是 Terraform/OpenTofu 的事），也不替代容器编排（那是 Kubernetes 与 GitOps 的事）。它的不可替代性来自 agentless：只要 SSH 和 Python 通，一台机器就能纳入批量管理，变更以 playbook 形式可评审、可重复执行。

![核心判断：agentless 的 SSH 配置管理](./assets/05-Ansible配置管理与批量运维/02-核心判断-agentless-的-SSH.svg)

每批任务都是"SSH 连上 → 传临时模块 → 执行 → 回传结果"：这解释了为什么 Ansible 接入旧机器几乎没有成本，以及为什么 SSH 不通时 Ansible 什么也做不了。

### 1.2 与 Shell 脚本、容器化、Kubernetes 的分工

| 维度 | Shell 脚本 | Ansible | 容器 / Compose | Kubernetes + GitOps |
|---|---|---|---|---|
| 变更对象 | 单机或一小批主机 | 一批主机上的配置与服务 | 应用进程与依赖 | 集群内工作负载与流量 |
| 状态模型 | 命令序列，跑几遍做几遍 | 声明式 task，默认幂等 | 镜像不可变，容器可重建 | 控制器持续调和 |
| 分批并发 | 自己写循环 | `serial`、`forks`、`max_fail_percentage` | 单机 | Deployment 滚动策略 |
| 前置条件 | SSH 或本机 | SSH + 目标机 Python | 有容器运行时 | 有集群与 Git 流程 |
| 典型场景 | 一次性排障、构建脚本 | 装包、写配置、改内核参数、起服务、滚动重启 | 单机应用交付 | 微服务、弹性伸缩、渐进式发布 |

一句话分工：**云资源归 Terraform，主机终态归 Ansible，运行时负载归容器与 Kubernetes**。Terraform 建出虚机与安全组，Ansible 在虚机上装好基础组件与服务，容器化把应用从"主机上的进程"变成"编排系统里的工作负载"。

### 1.3 什么时候不该用 Ansible

- **创建和删除云资源**：用 Ansible 调云 API 建 VPC、ECS、RDS 没有状态账本与差异计划，资源关系一复杂就难以回滚，交给 Terraform/OpenTofu。
- **管理容器化负载的发布与流量**：应用跑在 Kubernetes 上后，扩缩容、滚动更新、灰度由 Deployment/Argo Rollouts/Argo CD 负责；再用 Ansible `kubectl set image` 会制造第二个真相源。
- **秒级高频的配置下发与服务发现**：配置中心（Nacos、Apollo、Consul）或 ConfigMap 更合适；Ansible 是分钟级批次"推"模型，不是常驻配置同步器。
- **没有 SSH、没有 Python 的受控设备**：只能靠 `raw` 或专用 collection（如 `ansible.netcommon`），能力受限，不要假设 `package`、`systemd_service` 可用。

> 版本基线（2026-11）：ansible-core 2.19+（控制节点 Python 3.11+，被管节点 Python 3.8+，推荐 3.11+）；ansible-lint 25.x；ansible.posix 1.6+；community.general 10.x+。命令以 Ubuntu 24.04 控制节点与被管节点为主，RHEL 系差异单独标注。

> 边界：Ansible 的幂等性来自"用对模块"，不来自 playbook 本身。`command`/`shell`/`raw` 默认每次执行且报告 changed，必须补 `creates`、`removes`、`changed_when` 或换专用模块，否则幂等性与 handlers 都会失效。同一主机同一时间只应由一个 playbook 操作，发布流水线要自己加锁。

## 二、安装与最小验证

### 2.1 control node 安装

control node 只能是 Linux 或 macOS（Windows 用 WSL2）。用 `pipx` 或虚拟环境安装并锁定版本，不用发行版自带的旧 `ansible` 包：

```bash
python3 -m pip install --user pipx && pipx ensurepath
pipx install "ansible-core==2.19.*" && pipx inject ansible-core "ansible-lint==25.*"
# 或虚拟环境：python3 -m venv ~/.venv/ansible && source ~/.venv/ansible/bin/activate
#   pip install "ansible-core>=2.19,<2.21" "ansible-lint>=25.0,<26.0"
ansible --version
```

### 2.2 SSH 密钥与 known_hosts

被管节点只需要三件事：`sshd` 可达、有一个可登录用户、该用户的 `authorized_keys` 里有 control node 的公钥。为 Ansible 单独生成一把密钥：

```bash
ssh-keygen -t ed25519 -C "ansible@control-01" -f ~/.ssh/id_ed25519_ansible
ssh-copy-id -i ~/.ssh/id_ed25519_ansible.pub ops@10.0.1.11
ssh-copy-id -i ~/.ssh/id_ed25519_ansible.pub ops@10.0.1.12
ssh ops@10.0.1.11 'chmod 700 ~/.ssh && chmod 600 ~/.ssh/authorized_keys'   # 权限过宽 sshd 会拒绝公钥
```

`known_hosts` 原则：**生产保持 `host_key_checking = True`**，主机指纹由 CMDB 或镜像构建流程预置，或人工首次 `ssh` 确认；`ssh-keyscan` 会把未知主机直接写入（TOFU），只适合测试环境。实验环境临时关闭校验时在 `~/.ssh/config` 限定 `Host 10.0.1.*` 并设 `StrictHostKeyChecking no`、`UserKnownHostsFile /dev/null`。

### 2.3 ansible.cfg 与最小 inventory

项目根目录的 `ansible.cfg` 优先于 `/etc/ansible/ansible.cfg`；`pipelining = True` 合并 SSH 会话、`ControlPersist` 复用连接、`auto_silent` 自动探测 Python、`profile_tasks, timer` 输出任务耗时：

```ini
# ansible.cfg
[defaults]
inventory = ./inventories/prod/hosts.yml
remote_user = ops
private_key_file = ~/.ssh/id_ed25519_ansible
host_key_checking = True
forks = 20
interpreter_python = auto_silent
callbacks_enabled = profile_tasks, timer
collections_paths = ./collections:~/.ansible/collections
vault_identity_list = prod@~/.ansible/vault-prod.pass
[ssh_connection]
pipelining = True
ssh_args = -o ControlMaster=auto -o ControlPersist=60s
```

最小 inventory：

```yaml
# inventories/prod/hosts.yml
all:
  children:
    web:
      hosts:
        web-01: {ansible_host: 10.0.1.11}
        web-02: {ansible_host: 10.0.1.12}
        web-03: {ansible_host: 10.0.1.13}
    db:
      hosts:
        db-01: {ansible_host: 10.0.2.21, ansible_user: dba}
```

### 2.4 ansible all -m ping 最小验证

`ansible.builtin.ping` 不是 ICMP ping：它通过 SSH 在被管节点执行 Python 探测模块，返回 `pong` 说明 **SSH 通 + Python 可用 + 模块能执行**，但不覆盖 sudo 权限。

```bash
ansible all -m ansible.builtin.ping
ansible web -b -m ansible.builtin.ping --ask-become-pass   # 需要 sudo 密码时加 -K
```

```text
# 预期输出（示例）
web-01 | SUCCESS => {"ansible_facts": {"discovered_interpreter_python": "/usr/bin/python3"}, "changed": false, "ping": "pong"}
web-02 | SUCCESS => { ... "ping": "pong" }   # 另：ansible web-01 -m setup -a "filter=ansible_distribution*" 可看发行版
```

三种返回要分清：`SUCCESS` 正常；`UNREACHABLE!` 是连接或认证失败（网络、SSH、密钥、known_hosts、用户名，问题在传输层）；`FAILED!` 是连上了但模块执行报错（Python 缺失、参数错误、权限不足）。

## 三、Inventory 与组变量

### 3.1 分组、嵌套与主机变量

inventory 按"组 → 主机 → 主机变量"组织，`all` 与 `ungrouped` 是内置组。新项目统一 YAML：支持嵌套（`all.children.app.children.web`，子组自动继承父组 `vars`）、类型清晰、可被 `ansible-inventory` 无损导出。`ansible-inventory --graph` 查看组与主机树，`ansible-inventory --host web-01` 查看单台主机的最终变量。

### 3.2 多环境目录结构与组变量

组变量与主机变量放在 inventory 同级的 `group_vars/`、`host_vars/`；每个环境一个 inventory 目录，变量跟着环境走：

```text
ansible/
├── ansible.cfg
├── inventories/
│   ├── prod/
│   │   ├── hosts.yml
│   │   ├── group_vars/
│   │   │   └── all/{vars.yml,vault.yml}   # vars 非敏感；vault 加密，只放密钥
│   │   └── host_vars/web-01.yml           # 单机覆盖（可选）
│   └── staging/{hosts.yml,group_vars/...}
├── playbooks/deploy.yml
└── roles/app_deploy/
```

组变量查找顺序是 `group_vars/all` → 父组 → 子组 → `host_vars/<主机名>`，同名变量后者覆盖前者；同级组用 `ansible_group_priority` 控制合并顺序，数值越大越晚合并、优先级越高。

```yaml
# inventories/prod/group_vars/all/vars.yml
env_name: prod
app_name: orders
app_version: "1.4.1"               # 默认版本，发布时 -e app_version=1.4.2 覆盖
app_port: 8080
db_host: 10.0.2.21
db_name: orders
db_user: orders_app
db_password: "{{ vault_db_password }}"   # 明文引用加密变量，模板只写 db_password
health_url: "http://127.0.0.1:8080/actuator/health"
```

> 边界：变量放 `group_vars` 还是 `host_vars` 的判据是"是否会因主机而异"。环境级配置放 `group_vars/all`，角色级配置放 `group_vars/<角色组>`，只有单机网络/硬件差异才放 `host_vars`；把单机差异塞进组变量会让所有机器跟着改。

### 3.3 变量优先级速查

| 优先级（低→高） | 来源 | 典型用途 |
|---|---|---|
| 1 | role `defaults/main.yml` | 角色默认值，最容易被覆盖 |
| 2 | inventory `group_vars/all` | 环境公共变量 |
| 3 | inventory 父组 / 子组 `group_vars` | 角色组变量 |
| 4 | inventory `host_vars` | 单机覆盖 |
| 5 | play `vars` / `vars_files` | playbook 内固定变量 |
| 6 | role `vars/main.yml` | 角色内部常量，inventory 覆盖不了 |
| 7 | `set_fact` / `register` | 运行时结果 |
| 8 | `-e` / `--extra-vars` | 命令行覆盖，永远最高 |

"变量不是我想的值"先跑 `ansible web-01 -m ansible.builtin.debug -a "var=app_version"` 与 `ansible-inventory --host web-01`。云主机数量随时变化时改用动态 inventory plugin（如 `amazon.aws.aws_ec2`），按云标签实时拉取并用 `keyed_groups` 成组；认证走实例角色或环境变量，资源创建与标签规范归 Terraform。

## 四、Ad-hoc 命令与常用模块

### 4.1 命令语法与主机模式

格式：`ansible <pattern> -m <module> -a '<args>' [options]`。常用选项：`-b`（become）、`-K`（询问 sudo 密码）、`-i`（覆盖 inventory）、`-l/--limit`、`-f`（并发）、`-v/-vv/-vvv`（连接层调试）、`--check`、`--diff`。

```bash
ansible 'web' -m ansible.builtin.ping                  # web 组全部
ansible 'web:!web-03' -m ansible.builtin.ping          # web 组排除 web-03
ansible web -b --check --diff -m ansible.builtin.copy -a 'src=files/motd dest=/etc/motd'
```

### 4.2 command、shell 与 raw 的边界

| 模块 | 经过 shell | 管道/重定向/变量展开 | 默认幂等 | 用途 |
|---|---|---|---|---|
| `ansible.builtin.command` | 否 | 否 | 否，需 `creates`/`removes`/`changed_when` | 执行二进制或脚本 |
| `ansible.builtin.shell` | 是（`/bin/sh`） | 是 | 否，需自行补齐 | 必须用管道的场景（尽量少用） |
| `ansible.builtin.raw` | 经 SSH 直接执行 | 取决于远程 shell | 否 | 目标机没有 Python 时的引导命令 |

```yaml
# 推荐：用 creates 让命令只在产物不存在时执行，天然幂等
- name: 初始化数据库（仅首次）
  ansible.builtin.command: {cmd: /opt/orders/bin/init-db.sh, creates: /var/lib/orders/.initialized}
```

`command` 不做 shell 展开，`cmd: echo $HOME > /tmp/x` 会失败（把 `>` 当普通参数）；需要管道时用 `shell`，或把脚本放 `files/` 用 `script` 模块。有专用模块时不用 `shell`。

### 4.3 常用模块速查与示例

| 模块 | 作用 | 关键参数 | 幂等性要点 |
|---|---|---|---|
| `ansible.builtin.copy` | 复制静态文件 | `src`/`content`、`dest`、`owner`、`mode` | 内容一致即 unchanged |
| `ansible.builtin.template` | 渲染 Jinja2 模板 | `src`、`dest`、`validate` | 渲染结果一致即 unchanged |
| `ansible.builtin.file` | 文件/目录/软链 | `path`、`state`、`src`、`mode` | 状态一致即 unchanged |
| `ansible.builtin.lineinfile` | 按行修改配置 | `path`、`regexp`、`line`、`validate` | `regexp` 需同时匹配新旧行 |
| `ansible.builtin.user` | 管理用户 | `name`、`groups`、`append`、`shell` | 属性一致即 unchanged |
| `ansible.builtin.package` | 跨发行版装包 | `name`、`state` | 已安装即 unchanged |
| `ansible.builtin.service` | 通用服务管理 | `name`、`state`、`enabled` | 用 `started` 不重启 |
| `ansible.builtin.systemd_service` | systemd 服务管理 | `name`、`state`、`daemon_reload` | `restarted`/`reloaded` 每次 changed |
| `ansible.builtin.cron` | 管理 crontab | `name`、`minute`、`job`、`state` | 条目一致即 unchanged |
| `ansible.builtin.iptables` | 管理 iptables 规则 | `chain`、`protocol`、`destination_port`、`jump`、`state` | 规则存在即 unchanged |

```bash
ansible web -b -m ansible.builtin.systemd_service -a 'name=nginx state=started enabled=yes'
# 改配置行；validate 让 sshd 语法错误时拒绝写回，避免把自己锁在外面
ansible web -b -m ansible.builtin.lineinfile \
  -a 'path=/etc/ssh/sshd_config regexp="^#?PermitRootLogin" line="PermitRootLogin no" validate="/usr/sbin/sshd -t -f %s"'
# append=yes 保留原有附加组，适合给用户追加 docker 组
ansible all -b -m ansible.builtin.user -a 'name=deploy groups=docker append=yes state=present'
```

### 4.4 防火墙：iptables 模块与边界

```yaml
- name: 只允许 VPC 网段访问 8080
  ansible.builtin.iptables: {chain: INPUT, protocol: tcp, source: "10.0.0.0/8", destination_port: "8080", jump: ACCEPT, comment: "orders from vpc", state: present}
```

两个边界：第一，`iptables` 模块改运行时规则表，**重启后丢失**，Ubuntu/Debian 需配合 `iptables-persistent`（`netfilter-persistent save`），且目标机必须装 `iptables` 包；第二，RHEL 系默认 `firewalld`，应改用 `ansible.posix.firewalld`，两套混管会互相覆盖。云安全组（Terraform 管）与主机防火墙（Ansible 管）是两层，规则要成对设计。

## 五、Playbook 结构、Handlers 与 Tags

### 5.1 Play 的骨架

playbook 是 play 列表；每个 play 绑定一组主机，顺序执行 `pre_tasks` → `roles` → `tasks` → `post_tasks`，handler 在 play 末尾或 `flush_handlers` 时执行：

```yaml
# playbooks/site.yml
---
- name: 配置 web 基础环境
  hosts: web
  become: true
  tasks:
    - name: 安装 nginx
      ansible.builtin.package: {name: nginx, state: present}
      tags: [nginx, packages]
    - name: 渲染站点配置
      ansible.builtin.template: {src: nginx-site.conf.j2, dest: /etc/nginx/conf.d/orders.conf, owner: root, group: root, mode: "0644", validate: nginx -t -c /etc/nginx/nginx.conf}
      notify: reload nginx
      tags: [nginx, config]
    - name: 启动并开机自启 nginx
      ansible.builtin.systemd_service: {name: nginx, state: started, enabled: true}
      tags: [nginx, service]
  handlers:
    - name: reload nginx
      ansible.builtin.systemd_service: {name: nginx, state: reloaded}
```

### 5.2 Handlers 与 notify 的触发规则

handler 是被 notify 唤醒的 task，只在被通知且通知方 `changed` 时执行。四条规则：

- **只有 changed 才通知**：通知方返回 `changed: false` 时不排队（`ok`、`failed`、`skipped` 都不触发）；
- **名称必须完全一致**：`notify` 匹配 handler 的 `name`，大小写和空格都算；也可共享 `listen: restart app` 主题，`notify` 主题名；
- **同名去重**：同一 play 内多个任务 notify 同一个 handler 只执行一次，顺序按 handler 声明顺序；
- **默认在 play 末尾执行**：健康检查写在 handler 之前会"还没重启就检查"；用 `ansible.builtin.meta: flush_handlers` 强制提前，或用 `post_tasks` 做重启后验证。

```yaml
- name: 渲染应用配置
  ansible.builtin.template: {src: application.yml.j2, dest: /opt/orders/config/application.yml}
  notify: restart orders
- ansible.builtin.meta: flush_handlers   # 强制让已排队的 handler 在后续健康检查之前执行
```

`--check` 模式下 handler 不会真正执行，只能预览"哪些任务会变化、哪些 handler 会被通知"，不能代替真实演练。

### 5.3 Tags 与 become

```bash
ansible-playbook playbooks/site.yml --list-tags
ansible-playbook playbooks/site.yml --tags nginx       # 只跑 nginx 相关
ansible-playbook playbooks/site.yml --skip-tags packages
```

`always` 的任务无论 `--tags` 选什么都执行（前置校验、安全基线）；`never` 的任务只有显式指定 tag 才执行（危险操作如重建实例）。tag 按"可独立验证的变更单元"切分（`config`、`service`、`firewall`），不要每个任务发明一个独有 tag。注意 handler 只有在通知任务已运行且 handler 自身有匹配 tag（或 `always`/`listen`）时才执行——给 task 打了 tag 却漏了 handler，会出现"配置更新了但服务没重载"。

`become: true` 可在 play、role、task 三层设置，子级覆盖父级；`become_user: postgres` 只对单个任务切用户。生产基线：普通用户 SSH 登录 + sudo 提权，禁止 root 直接登录；sudo 权限用 `sudoers.d` 精确授予到命令级（`Defaults:ops !requiretty`，`ops ALL=(ALL) NOPASSWD: /usr/bin/apt-get, /usr/bin/systemctl, /usr/bin/tee`），禁止整组 `NOPASSWD: ALL`。

> 边界：`become` + `NOPASSWD: ALL` 意味着 control node 上任何拿到 `ops` 私钥的人都是所有主机 root；私钥要加口令并用 ssh-agent 缓存，CI 用短期凭证或跳板机。`become_user` 切到应用用户时家目录与 `PATH` 可能不同，脚本用绝对路径。

## 六、变量、Facts、条件、循环与 Jinja2 模板

### 6.1 Facts：自动采集的主机信息

`gather_facts: true`（默认）在 play 开始调用 `setup` 采集主机信息存入 `ansible_facts`。用**方括号**语法访问，避免与变量名冲突：

```yaml
- name: 按发行版安装 JDK
  ansible.builtin.package: {name: "{{ 'openjdk-21-jre-headless' if ansible_facts['os_family'] == 'Debian' else 'java-21-openjdk-headless' }}", state: present}
  when: ansible_facts['os_family'] in ['Debian', 'RedHat']
```

常用 fact：`ansible_facts['hostname']`、`['distribution']`、`['os_family']`、`['memtotal_mb']`、`['processor_vcpus']`、`['default_ipv4']['address']`。不依赖 facts 的 play 设 `gather_facts: false` 可省几秒；facts 慢时可开 fact cache（`fact_caching = jsonfile`、`fact_caching_timeout = 86400`），但缓存过期会让判断读到旧值。

### 6.2 register、when、loop 与 until

`register` 保存任务结果（`rc`、`stdout`、`stdout_lines`、`stderr`、`changed`、`status`、`json`）；`when` 控制是否执行；`loop` 逐项执行；`until` 失败重试直到条件成立：

```yaml
- name: 读取当前版本
  ansible.builtin.command: readlink -f /opt/orders/current
  register: current_link
  changed_when: false
  failed_when: false
- name: 版本不一致才提示
  ansible.builtin.debug: {msg: "准备从 {{ current_link.stdout | basename | default('无', true) }} 升级到 {{ app_version }}"}
  when: (current_link.stdout | basename) != app_version
- name: 批量创建目录
  ansible.builtin.file: {path: "{{ item.path }}", state: directory, owner: "{{ item.owner }}", mode: "{{ item.mode }}"}
  loop: "{{ app_dirs }}"
  loop_control: {label: "{{ item.path }}"}      # 日志只显示路径，不刷整个字典
- name: 等待健康检查通过
  ansible.builtin.uri: {url: "{{ health_url }}", return_content: true, status_code: 200}
  register: health
  until: health.status == 200 and (health.json.status | default('')) == 'UP'
  retries: 20
  delay: 3
```

`when` 里的循环变量是 `item`，多个条件写成列表表示"与"（如 `app_version is version('1.4.0', '>=')`）；`loop_control.label` 让输出可读；`until` 必须配合 `register`，重试耗尽后任务失败。

### 6.3 Jinja2 模板与 template 模块

`template` 模块渲染 `templates/*.j2` 后推到目标机，结果一致则 unchanged。常用过滤器：`default`、`int`、`bool`、`join`、`basename`、`to_json`、`b64encode`：

```jinja2
# roles/app_deploy/templates/application.yml.j2
server:
  port: {{ app_port | int }}
spring:
  application:
    name: {{ app_name }}
  datasource:
    url: jdbc:mysql://{{ db_host }}:3306/{{ db_name }}?useSSL=false&serverTimezone=Asia/Shanghai
    username: {{ db_user }}
    password: {{ db_password }}
  profiles:
    active: {{ env_name }}
app:
  node: {{ inventory_hostname }}
  peers:{% for host in groups['web'] if host != inventory_hostname %}
    - http://{{ hostvars[host]['ansible_host'] }}:{{ app_port }}{% endfor %}
```

```yaml
- name: 渲染应用配置
  ansible.builtin.template: {src: application.yml.j2, dest: "{{ app_home }}/config/application.yml", owner: "{{ app_user }}", group: "{{ app_user }}", mode: "0640"}
  no_log: true        # 模板含口令，任务输出不打印 diff
  notify: restart orders
```

> 边界：`no_log: true` 会把整个任务输出替换成 censored，包括报错信息；模板报错时先在测试环境临时去掉 `no_log` 复现再恢复。不要用 `debug` 打印含密钥的变量；ansible-vault 加密的是磁盘文件，运行期变量在内存中是明文。

## 七、Roles、Collections 与工程组织

### 7.1 Role 的目录职责

```text
roles/app_deploy/
├── defaults/main.yml     # 默认变量，优先级最低，调用方可覆盖
├── vars/main.yml         # 角色内部常量，优先级高，不适合做可配置项
├── tasks/main.yml        # 任务入口
├── handlers/main.yml     # handler 定义
├── templates/            # Jinja2 模板，template 模块按文件名直接找
├── files/                # 静态文件，copy/script 模块按文件名直接找
└── meta/main.yml         # 元数据与依赖
```

`defaults` 与 `vars` 的区别是 review 高频点：`defaults` 是留给调用方的旋钮（inventory、play vars、`-e` 都能覆盖），`vars` 是角色实现依赖的常量（inventory 覆盖不了，只有 `-e` 能压过）。凡部署时可能改的值（端口、版本、路径、URL）一律放 `defaults`。

### 7.2 playbook 调用 role 与依赖

入口 playbook 在 `roles` 下引用 `app_deploy` 并打 `tags: [deploy]`（完整例子见 12.2 节）；调用方可在 play 里覆盖 role defaults（如 `app_port: 8080`）。role 间依赖写 `meta/main.yml` 的 `dependencies`，被依赖的 role 先执行；基础 role（用户、防火墙、监控 agent）做依赖，业务 role 尽量自包含。

### 7.3 Collections 与 requirements.yml

ansible-core 只带 `ansible.builtin` 模块；`ansible.posix`、`community.general`、`amazon.aws` 在 collection 里，必须显式声明版本并安装，不用完整版 `ansible` 大包碰运气：

```yaml
# collections/requirements.yml（第三方 role 在 roles/requirements.yml 写 name + version + src）
collections:
  - {name: ansible.posix, version: ">=1.6.0,<2.0.0"}
  - {name: community.general, version: ">=10.0.0,<12.0.0"}
  - {name: amazon.aws, version: ">=9.0.0,<11.0.0"}
```

```bash
mkdir -p collections roles
ansible-galaxy collection install -r collections/requirements.yml -p ./collections
ansible-galaxy collection list | grep -E "ansible.posix|community.general"
```

预期输出（示例）：

```text
ansible.posix              1.6.2   /home/ops/ansible/collections/ansible_collections
community.general          10.7.1  /home/ops/ansible/collections/ansible_collections
```

`collections_paths = ./collections:~/.ansible/collections` 让项目内 collection 优先；CI 每次按 `requirements.yml` 安装，不把 `collections/` 提交 Git。playbook 用全限定名（FQCN），如 `ansible.posix.firewalld`、`community.general.ufw`。命名与提交约定：一个仓库一个 `ansible/` 目录，role 名用小写下划线，task 名用动词短语，文件以 `---` 开头；八进制权限必须加引号（`mode: "0644"`，否则 YAML 解析成十进制 420）；不提交 `.retry`、`*.log`、`collections/`、第三方 `roles/` 与 vault 密码文件。

## 八、幂等性、检查模式与质量门禁

### 8.1 幂等性是什么、怎么测

幂等性指同一 playbook 在同一主机连续执行两次，第二次不产生变更（`changed=0`）。否则 handler 每次都会重启服务，滚动发布变成"每次执行都在重启全集群"。验证固定两步：先跑一遍，再跑一遍，第二次 recap 中 `changed=0`；任何 `changed>0` 用 `--check --diff` 定位任务。

### 8.2 check mode、diff 与 syntax-check

```bash
ansible-playbook playbooks/deploy.yml --syntax-check        # 只查语法，不连主机
ansible-playbook playbooks/deploy.yml --list-hosts          # 看影响哪些主机
ansible-playbook playbooks/deploy.yml -e app_version=1.4.2 --check --diff            # 演练+展示 diff
ansible-playbook playbooks/deploy.yml -e app_version=1.4.2 --check --diff --limit web-01
```

check mode 的边界：`command`/`shell` 默认被跳过（除非 `check_mode: false`）；`template`/`copy`/`file`/`package` 支持预测；handler 不执行；依赖上一步真实产物的任务（如读取刚由命令生成的文件）预测可能失真。`--check` 是变更前预演，不是"安全的 dry-run 保证"。

### 8.3 幂等失败的常见写法与修正

| 反模式 | 问题 | 修正 |
|---|---|---|
| `shell: echo "x" >> /etc/conf` | 每次追加、每次 changed | 用 `lineinfile`/`copy`，或加 `creates` |
| `command: systemctl restart app` | 每次都重启 | 改用 `systemd_service` + `notify` |
| `lineinfile` 的 `regexp` 只匹配旧行 | 改完再跑匹配不到，重复追加 | `regexp` 用 `^#?Key` 同时匹配注释与旧值，并配 `validate` |
| `copy` 的 `content` 含 `ansible_date_time` | 内容每次不同 | 去掉时间戳，或改为 `debug` |
| `command` 不写 `changed_when`/`failed_when` | 永远 changed 或非零退出即失败 | 显式声明判定条件，或换专用模块 |

### 8.4 ansible-lint 与 CI 门禁

```yaml
# .ansible-lint
profile: moderate
exclude_paths: [.cache/, collections/, roles/third_party/]
skip_list: ["galaxy[no-changelog]"]
```

```bash
ansible-lint playbooks/ roles/
```

预期输出（示例）：

```text
Passed: 0 failure(s), 0 warning(s) on 14 files.
```

CI 最小门禁顺序：`ansible-galaxy collection install -r collections/requirements.yml` → `--syntax-check` → `ansible-lint` → staging 环境 `--check --diff`。lint 通过才能合并，与 Terraform 的 `validate`/`plan` 门禁是同一思路。

## 九、Secrets 与 ansible-vault

### 9.1 vault 基本操作

`ansible-vault` 对单个文件变量做 AES256 加密，密文文件可安全提交 Git；口令放仓库外（权限 0600）或 CI secret：

```bash
openssl rand -base64 32 > ~/.ansible/vault-prod.pass && chmod 600 ~/.ansible/vault-prod.pass
ansible-vault create inventories/prod/group_vars/all/vault.yml
ansible-vault edit   inventories/prod/group_vars/all/vault.yml
ansible-vault view   inventories/prod/group_vars/all/vault.yml
ansible-vault rekey  inventories/prod/group_vars/all/vault.yml
ansible-vault encrypt inventories/prod/group_vars/all/vault.yml --vault-id prod@~/.ansible/vault-prod.pass
head -1 inventories/prod/group_vars/all/vault.yml     # 预期：$ANSIBLE_VAULT;1.2;AES256;prod
```

`vault.yml` 加密前只放变量（`vault_db_password: "S3cure-Example-Passw0rd"`），不写注释和整段配置。`ansible.cfg` 配好 `vault_identity_list = prod@~/.ansible/vault-prod.pass` 后无需每次手输；未配置时显式传 `--vault-id prod@~/.ansible/vault-prod.pass`、`--vault-password-file` 或 `--ask-vault-pass`。

### 9.2 多 vault-id、轮换与使用原则

不同环境用不同 vault-id 与口令文件：`vault_identity_list = staging@~/.ansible/vault-staging.pass, prod@~/.ansible/vault-prod.pass`。加密时 `--vault-id prod@prompt` 指定标签，解密时 Ansible 按文件头标签找口令；轮换用 `ansible-vault rekey --new-vault-id prod@新口令文件 文件`，旧口令立即作废并通知所有持有者。

- **只加密值，不加密整个 `vars.yml`**：整文件加密后 diff 不可读、合并冲突无法解决；明文配置与密文变量分离；
- **密钥不落日志**：引用密钥的任务加 `no_log: true`，不在 `debug`/`assert` 的 `fail_msg` 中拼接口令；
- **短期凭证优先**：数据库用动态凭证（Vault、IAM auth），制品库用短期 token；`--vault-password-file` 指向文件，CI 里把口令放 secret，运行时生成临时文件并在 `trap` 中删除。

> 边界：ansible-vault 只保护静态文件，不改变目标机上配置文件是明文的事实（渲染后是 `0640` 的 `application.yml`，能登录主机的人就能读）。真正的密钥应尽量由应用运行时从 Vault/KMS/Secrets Manager 获取，vault 只用于"必须渲染进配置文件"的兜底场景。

## 十、批量发布、滚动重启、健康检查与回滚

### 10.1 分批发布模型

![分批发布模型](./assets/05-Ansible配置管理与批量运维/03-分批发布模型.svg)

模型有三个关键设计：按批次串行（`serial: 1`）保证爆炸半径始终只有一台；`flush_handlers` 保证重启发生在健康检查之前；`block/rescue` 让健康检查失败时切回上一版本并中止后续批次。

### 10.2 serial、失败阈值与健康检查

```yaml
- name: 滚动发布
  hosts: web
  become: true
  serial: 1                     # 每批 1 台；也可写 [1, 2, 5] 或 "25%"
  max_fail_percentage: 0        # 当前批次失败比例超过 0% 即停止后续批次
  any_errors_fatal: true        # 任一台出现未恢复错误，整个 play 立即停止
```

`serial: 1` 适合状态敏感或兼容性未确认的发布，`serial: "25%"` 适合 20 台以上同构集群。`max_fail_percentage` 按当前批次计算，所以 `serial: 1` 时等价于"一失败就停"；配合 `any_errors_fatal: true`，第一批失败后其余主机不会再被碰。

| 场景 | 模块 | 关键写法 |
|---|---|---|
| HTTP 健康接口 | `ansible.builtin.uri` | `status_code: 200` + `until` 检查 JSON |
| 端口监听 | `ansible.builtin.wait_for` | `host`、`port`、`timeout` |
| 进程状态 | `systemd_service` / `service_facts` | 查 `ActiveState` |
| 版本确认 | `ansible.builtin.command` + `changed_when: false` | 读 `/actuator/info` 或版本接口 |

目标机本机检查用 `uri`（在被管节点执行，访问 `127.0.0.1`），配合 `until/retries/delay` 轮询；健康检查必须验证"新版本真的可用"（业务接口或带版本信息的 readiness），只检查端口开着会出现"进程活着但接口全 500"的假绿。

### 10.3 回滚模式

| 方式 | 做法 | 优点 | 缺点 |
|---|---|---|---|
| 软链切换（推荐） | 每次解压到 `releases/<版本>`，`current` 软链指向当前版本，回滚即改软链 | 秒级回滚、保留多个历史版本 | 需要磁盘空间与目录规范 |
| 覆盖式备份 | 发布前把旧 jar 改名 `app.jar.prev`，失败时改回 | 目录简单 | 只能回滚一个版本，易被并发污染 |

`block/rescue/always` 把"发布 + 验证 + 回滚"写在同一个单元里：

```yaml
- name: 发布新版本，健康检查失败时自动回滚
  block:
    - ansible.builtin.uri: {url: "{{ health_url }}", status_code: 200, return_content: true}
      register: health
      until: health.status == 200 and (health.json.status | default('')) == 'UP'
      retries: 20
      delay: 3
  rescue:
    - name: 无上一版本时直接失败
      ansible.builtin.fail: {msg: "无上一版本可回滚"}
      when: previous_version | length == 0
    - ansible.builtin.file: {src: "{{ app_home }}/releases/{{ previous_version }}", dest: "{{ app_home }}/current", state: link, force: true}
    - ansible.builtin.systemd_service: {name: orders, state: restarted}
    - ansible.builtin.fail: {msg: "{{ inventory_hostname }} 健康检查失败，已回滚到 {{ previous_version }}"}
```

> 边界：自动回滚只能处理"新版本起不来或健康接口失败"这类可检测故障。数据库迁移、消息格式变更等不可逆改动不会因为回滚 jar 就恢复；发布前保证 schema 变更向后兼容（先加列、再切代码、最后清旧列），并保留人工介入通道。

## 十一、Ansible 排障现场手册

### 11.1 现象速查表

| 现象 | 最可能原因 | 第一条检查 |
|---|---|---|
| `UNREACHABLE! Failed to connect to ... port 22` | 安全组/防火墙阻断、主机不可达、sshd 未运行 | `ssh -vvv -i ~/.ssh/id_ed25519_ansible -o IdentitiesOnly=yes ops@10.0.1.11` |
| `Permission denied (publickey)` | 密钥不对、用户名不对、authorized_keys 权限过宽 | 同上，先绕过 Ansible 用同等参数 `ssh` 复现 |
| `Host key verification failed` | 新主机未录入 known_hosts，或重装后指纹变化 | `ssh-keygen -F 10.0.1.11` 核对指纹后更新 |
| `Missing sudo password` | become 需要密码但没传 `-K` | `ansible web -b -m ansible.builtin.ping --ask-become-pass` |
| `/usr/bin/python3: not found` / `MODULE FAILURE` | 目标机没有 Python 或解释器路径不对 | `ansible web -m ansible.builtin.raw -a 'command -v python3'` |
| handler 没触发 | notify 名字不一致、任务没 changed、check mode、tag 未覆盖 | `grep -rn "notify:" playbooks roles`；加 `-v` 看是否 `NOTIFIED` |
| 第二次运行仍 changed | command/shell 未补 `creates`/`changed_when`，或模板含动态值 | `ansible-playbook ... --check --diff` 定位 changed 任务 |
| 变量值不是预期 | 被 `set_fact`/role vars/`-e` 覆盖，或放错目录 | `ansible web-01 -m ansible.builtin.debug -a "var=app_version"` |
| `couldn't resolve module/action` | 未按 `requirements.yml` 安装 collection 或 FQCN 拼错 | `ansible-galaxy collection list \| grep -E "posix\|general"` |

### 11.2 SSH 与 Python 失败的排查链

```bash
ansible web-01 -m ansible.builtin.ping -vvv     # 打印实际 SSH 命令行与认证过程
```

认证失败时的关键输出（示例）：

```text
<web-01> SSH: EXEC ssh -C ... -i /home/ops/.ssh/id_ed25519_ansible ops@10.0.1.11 ...
<web-01> ... Permission denied (publickey).
<web-01> Failed to connect to the host via ssh: ops@10.0.1.11: Permission denied (publickey).
```

排查顺序固定：先用同等参数的 `ssh` 绕过 Ansible 复现（区分 Ansible 参数问题与 SSH 本身问题）→ 看 `sshd` 日志（`journalctl -u ssh -n 50` 或 `/var/log/auth.log`）→ 核对用户名、密钥与 `authorized_keys` 权限（家目录 700、`.ssh` 700、`authorized_keys` 600）→ 最后才怀疑 Ansible 配置。连接超时先查网络与云安全组，认证失败先查密钥与用户。

极简镜像可能没有 Python，用 `raw`（不经过 Python）探测并安装：

```bash
ansible web -m ansible.builtin.raw -a 'command -v python3 || echo NO_PYTHON'
ansible web -b -m ansible.builtin.raw -a 'apt-get update && apt-get install -y python3'
ansible web -m ansible.builtin.ping
```

多个 Python 或非标准路径时在 inventory 显式指定 `ansible_python_interpreter: /usr/bin/python3.12`。Ubuntu 22.04+ 默认只有 `python3` 没有 `python`，`interpreter_python = auto_silent` 会自动找到 `python3`；`raw` 适合做引导任务，但没有任何幂等性。

### 11.3 Handlers、幂等与版本差异的深入排查

```bash
grep -rn "notify:" playbooks roles | head -20           # 1. notify 与 handler 名字是否一致
ansible-playbook playbooks/site.yml --limit web-01 -v   # 2. 看通知方是否 changed、是否 NOTIFIED
ansible-playbook playbooks/site.yml --limit web-01 --check --diff   # 3. check mode 下 handler 被跳过
ansible-playbook playbooks/site.yml --list-tasks --tags config      # 4. --tags 时 handler 有匹配标签吗
```

版本差异的原则是**先对齐版本，再谈行为**：在 `requirements.txt` 与 `collections/requirements.yml` 固定版本，CI 与本地用同一份文件安装；报错时先贴 `ansible --version`、`ansible-galaxy collection list` 与出错任务原文。ansible-core 2.19 起模板更严格区分 `None` 与空字符串，旧 playbook 升级后常见报错 `object of type 'NoneType' has no attribute 'strip'`，修法是给变量加 `| default('')` 并用 `| string` 明确转换。

## 十二、最佳实践案例

![Ansible配置管理与批量运维案例执行流程](./assets/05-Ansible配置管理与批量运维/04-案例执行流程.svg)

### 12.1 案例背景

订单团队有 3 台 Ubuntu 24.04 应用服务器（`web-01/02/03`，各 2C4G），运行 Spring Boot 3.5 / Java 21 的 `orders` 服务，systemd 管理，配置由模板渲染，数据库口令需加密存放。过去发版靠人一台台 scp jar、改软链、重启、curl 检查，出过"三台版本不一致""坏包上线后忘了回滚""重启太快还没起好就检查"三类事故。目标：一条命令完成指定版本的滚动发布，每次只动一台，健康检查不过自动回滚并停止后续批次；重复执行幂等；口令不进 Git 明文；全流程有 lint 与语法门禁。

### 12.2 案例实操

目录结构（`ansible.cfg` 用 2.3 节配置，`hosts.yml`、`group_vars`、`vault.yml` 用 3.2、9.1 节内容）：

```text
ansible/
├── inventories/prod/{hosts.yml,group_vars/all/{vars.yml,vault.yml},host_vars/web-01.yml}
├── playbooks/deploy.yml
└── roles/app_deploy/{defaults,tasks,handlers,meta/main.yml,templates/{application.yml.j2,orders.service.j2}}
```

角色默认值写在 `roles/app_deploy/defaults/main.yml`：`app_name: orders`、`app_user: orders`、`app_port: 8080`、`app_home: /opt/orders`、`artifact_base_url: https://nexus.example.com/repository/raw/orders`、`health_url: http://127.0.0.1:8080/actuator/health`、`health_retries: 20`、`health_delay: 3`、`java_package: openjdk-21-jre-headless`。

核心任务 `roles/app_deploy/tasks/main.yml`：

```yaml
# roles/app_deploy/tasks/main.yml
---
- name: 安装 Java 21 运行时
  ansible.builtin.package: {name: "{{ java_package }}", state: present}
- name: 创建服务账号
  ansible.builtin.user: {name: "{{ app_user }}", system: true, shell: /usr/sbin/nologin, create_home: false}
- name: 创建应用、配置与版本目录
  ansible.builtin.file: {path: "{{ item }}", state: directory, owner: "{{ app_user }}", group: "{{ app_user }}", mode: "0755"}
  loop: ["{{ app_home }}", "{{ app_home }}/config", "{{ app_home }}/releases/{{ app_version }}"]
- name: 读取 current 软链（不存在时不报错）
  ansible.builtin.command: readlink -f {{ app_home }}/current
  register: current_link
  changed_when: false
  failed_when: false
- name: 记录发布前版本
  ansible.builtin.set_fact: {previous_version: "{{ current_link.stdout | basename }}"}
- name: 下载制品并按 .sha256 校验
  ansible.builtin.get_url: {url: "{{ artifact_base_url }}/{{ app_version }}/{{ app_name }}-{{ app_version }}.jar", dest: "{{ app_home }}/releases/{{ app_version }}/{{ app_name }}.jar", checksum: "sha256:{{ artifact_base_url }}/{{ app_version }}/{{ app_name }}-{{ app_version }}.jar.sha256", owner: "{{ app_user }}", group: "{{ app_user }}", mode: "0640"}
  notify: restart orders
- name: 渲染应用配置
  ansible.builtin.template: {src: application.yml.j2, dest: "{{ app_home }}/config/application.yml", owner: "{{ app_user }}", group: "{{ app_user }}", mode: "0640"}
  no_log: true
  notify: restart orders
- name: 安装 systemd 单元
  ansible.builtin.template: {src: orders.service.j2, dest: /etc/systemd/system/orders.service, owner: root, group: root, mode: "0644"}
  notify: restart orders
- name: 把 current 指向目标版本
  ansible.builtin.file: {src: "{{ app_home }}/releases/{{ app_version }}", dest: "{{ app_home }}/current", state: link, owner: "{{ app_user }}", group: "{{ app_user }}", force: true}
  notify: restart orders
- name: 立即执行挂起的 handler，确保重启发生在健康检查之前
  ansible.builtin.meta: flush_handlers
- name: 发布新版本，健康检查失败时自动回滚
  block:
    - name: 等待新版本健康检查通过
      ansible.builtin.uri: {url: "{{ health_url }}", status_code: 200, return_content: true, timeout: 5}
      register: health
      until: health.status == 200 and (health.json.status | default('')) == 'UP'
      retries: "{{ health_retries }}"
      delay: "{{ health_delay }}"
  rescue:
    - name: 无上一版本时直接失败
      ansible.builtin.fail: {msg: "{{ inventory_hostname }} 无上一版本可回滚，需要人工处理"}
      when: previous_version | length == 0
    - name: 将 current 切回上一版本
      ansible.builtin.file: {src: "{{ app_home }}/releases/{{ previous_version }}", dest: "{{ app_home }}/current", state: link, force: true}
    - name: 重启以加载上一版本
      ansible.builtin.systemd_service: {name: orders, state: restarted}
    - name: 回滚成功也标记失败，使后续批次不再执行
      ansible.builtin.fail: {msg: "{{ inventory_hostname }} 健康检查失败，已回滚到 {{ previous_version }}"}
```

Handler 与入口 playbook（`templates/orders.service.j2` 以 <span v-pre>`ExecStart=/usr/bin/java -XX:MaxRAMPercentage=70 -jar {{ app_home }}/current/{{ app_name }}.jar --spring.config.additional-location=file:{{ app_home }}/config/`</span> 启动、`Restart=on-failure`、`WantedBy=multi-user.target`）：

```yaml
# roles/app_deploy/handlers/main.yml
---
- name: restart orders
  ansible.builtin.systemd_service: {name: orders, state: restarted, enabled: true, daemon_reload: true}
```

```yaml
# playbooks/deploy.yml
---
- name: 滚动发布 orders 服务
  hosts: web
  become: true
  serial: 1
  max_fail_percentage: 0
  roles:
    - role: app_deploy
      tags: [deploy]
```

`roles/app_deploy/meta/main.yml` 声明 `galaxy_info`（`min_ansible_version: "2.19"`、Ubuntu noble）与 `dependencies: []`；`templates/application.yml.j2` 使用 6.3 节模板。门禁、预演与发布：

```bash
cd ansible
ansible-galaxy collection install -r collections/requirements.yml -p ./collections
ansible-playbook playbooks/deploy.yml --syntax-check
ansible-lint playbooks/ roles/
ansible-playbook playbooks/deploy.yml -e app_version=1.4.2 --check --diff --limit web-01   # 预演
ansible-playbook playbooks/deploy.yml -e app_version=1.4.2                              # 正式滚动发布
ansible-playbook playbooks/deploy.yml -e app_version=1.4.2                              # 再跑一次验证幂等
```

预期输出（示例）：

```text
playbook: playbooks/deploy.yml
Passed: 0 failure(s), 0 warning(s) on 14 files.
# --check --diff 显示 current 软链将由 releases/1.4.1 指向 releases/1.4.2
PLAY RECAP（预演，--limit web-01）: web-01 ok=13 changed=3 failed=0

PLAY RECAP（第一次正式发布）**************************************************
web-01 : ok=15 changed=4 unreachable=0 failed=0 skipped=0 rescued=0 ignored=0
web-02 : ok=15 changed=4 unreachable=0 failed=0 skipped=0 rescued=0 ignored=0
web-03 : ok=15 changed=4 unreachable=0 failed=0 skipped=0 rescued=0 ignored=0

PLAY RECAP（同版本第二次执行，幂等）: web-01/02/03 均 ok=14 changed=0 failed=0
```

验证自动回滚——发布健康检查返回 `DOWN` 的坏包 `1.4.3`：

```bash
ansible-playbook playbooks/deploy.yml -e app_version=1.4.3
```

```text
# 预期输出（节选，示例）
FAILED - RETRYING: [web-01]: 等待新版本健康检查通过 (1 retries left).
fatal: [web-01]: FAILED! => {"attempts": 20, "msg": "Status code was 200 and not [200]: ..."}
TASK [app_deploy : 将 current 切回上一版本] ************************************
changed: [web-01]
TASK [app_deploy : 回滚成功也标记失败，使后续批次不再执行] *********************
fatal: [web-01]: FAILED! => {"changed": false, "msg": "web-01 健康检查失败，已回滚到 1.4.2"}
PLAY RECAP *********************************************************************
web-01 : ok=20 changed=6 unreachable=0 failed=1 skipped=0 rescued=1 ignored=0

# 回滚后确认（ad-hoc 只读检查；写进 playbook 需补 changed_when: false）
$ ansible web -m ansible.builtin.command -a 'readlink -f /opt/orders/current' -f 1
web-01 | CHANGED | rc=0 >> /opt/orders/releases/1.4.2
web-02 | CHANGED | rc=0 >> /opt/orders/releases/1.4.1
web-03 | CHANGED | rc=0 >> /opt/orders/releases/1.4.1
```

`web-02`、`web-03` 未出现在发布 recap 中——`max_fail_percentage: 0` 让 play 在第一批失败后停止，两台的 `current` 仍指向 1.4.1。

### 12.3 案例结果

3 台服务器滚动发布 1.4.2 总耗时 2 分 12 秒（每台约 40 秒：下载校验 6 秒、重启 9 秒、健康检查 3 秒，其余为目录与模板渲染），三台健康检查均一次通过；同版本重复执行 `changed=0`，不再触发重启。坏包 `1.4.3` 演练中，`web-01` 在 60 秒重试耗尽后 18 秒内切回 1.4.2 并恢复健康，`web-02/03` 保持原版本未受影响；加密的数据库口令未出现在 Git 历史与任务日志中。失败模式与复盘：试运行时 `get_url` 校验文件 404 导致任务失败，原因是 Nexus 上制品与 `.sha256` 未同目录发布，CI 增加"制品与校验和成对上传"检查后解决；一次 `--tags config` 运行改了配置但服务未重载，定位到 handler 没有匹配 tag，之后统一用 `listen` 并在 playbook 给角色整体打 tag；还有一次运维手工在 `web-02` 上覆盖了 jar，被下一次 `--check --diff` 的软链差异暴露，团队随后把"所有变更走 playbook、生产机禁用手工 scp"写进发布规范。整体教训：Ansible 的可靠性来自"幂等 role + 单台批次 + 健康门禁 + 自动回滚"四件事同时成立，缺任何一件，自动化只是把手工事故放大到全部机器。
