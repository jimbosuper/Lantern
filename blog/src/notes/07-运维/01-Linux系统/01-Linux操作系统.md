---
title: "Linux操作系统"
category: "07-运维"
---

# Linux操作系统

> 这篇讲 Linux 操作系统本身：内核与用户空间的边界、从固件到 systemd 的启动链路、进程与线程、文件系统与 I/O、用户与权限、CPU/内存/网络/I/O 的工作原理，以及包管理与服务管理模型。命令只保留定位问题所需的最小集合，完整命令手册见《Linux核心命令》。
>
> 学完能从系统模型出发，定位高负载、内存不足/OOM、磁盘或 inode 满、服务启动失败、权限不足、端口占用、僵尸进程等现场问题，并说清 cgroups、namespace 与容器/Kubernetes 的关系。

## 一、核心判断与 Linux 的组成边界

**核心判断**：Linux 排障不是背命令，而是先判断问题落在哪一层的哪个资源上。下面四条是后续章节的纲：

1. 内核管资源，用户空间管业务。机器变慢、服务起不来，最终都能归到进程、CPU、内存、I/O、网络、权限这六个面之一。
2. 发行版 ≠ 内核。Ubuntu、Rocky 的差异主要是包管理、默认配置与 userland 版本；系统调用接口一致，所以同一套容器镜像可以跨发行版运行（前提是 glibc 等基础库版本兼容）。
3. 容器没有自己的内核。容器是受 cgroup 限制资源、被 namespace 隔离视野、换了根目录的普通进程；“容器里是 root”不等于“宿主机是 root”，但配置不当时可以等价。
4. 指标要结合语义看：`free` 低不一定是内存不足，load 高不一定是 CPU 忙，进程还在不代表服务健康。

### 1.1 内核的五项核心职责

内核是唯一直接操作硬件、分配资源的软件层，对用户空间只暴露系统调用（syscall）这一道门：

| 子系统 | 负责什么 | 现场对应 |
|---|---|---|
| 进程调度 | 决定哪个任务上 CPU、运行多久、何时被抢占 | load average、上下文切换、nice、CPU 限流 |
| 内存管理 | 虚拟地址空间、页表、缺页、page cache、swap、OOM | `free`、RSS、OOM killer、swap 抖动 |
| 文件系统与 I/O | VFS、ext4/XFS、块层、脏页回写 | `df`、inode、iowait、`await`、已删除未释放文件 |
| 网络协议栈 | socket、TCP/IP、netfilter、路由、邻居表 | `ss`、`TIME_WAIT`、conntrack、丢包 |
| 设备驱动 | 把网卡、磁盘、NVMe 抽象成统一接口 | `dmesg`、`ethtool`、中断与软中断 |

四者并不独立：内存管理给文件系统提供 page cache，网络收发也经过内存与驱动；所以磁盘写满可能同时表现为 load 高、内存回收压力大、延迟上升。排障要顺着资源依赖找根因，而不是按现象猜。

### 1.2 用户空间：Shell、libc 与发行版

- **libc**（通常是 glibc）：把 syscall 包装成 `open()`、`malloc()`、`pthread_create()`，并负责 DNS 解析（NSS）、用户/组查询、locale。应用不直接写 syscall，而是链接 libc；Ubuntu 24.04 是 glibc 2.39，Rocky 9 是 glibc 2.34，在 2.39 上编译、依赖新符号的二进制放到 Rocky 9 会报 `GLIBC_2.38 not found`——旧基础镜像配新二进制时最常见。
- **Shell**（bash、sh、zsh）：普通用户态程序，负责解析命令、展开变量、fork+exec 子进程，不管调度也不管权限。`cd`、`ulimit`、`umask` 是 Shell 内建命令，影响的是当前 Shell 及其子进程。

发行版是“内核 + userland + 包管理 + 默认配置 + 支持周期”的集合：

| 项 | Ubuntu 24.04 LTS | Rocky Linux 9 | Rocky Linux 10 |
|---|---|---|---|
| 内核 | 6.8 | 5.14（大量 backport） | 6.12 |
| systemd | 255 | 252 | 257 |
| glibc | 2.39 | 2.34 | 2.39 |
| 包管理 | apt / dpkg | dnf / rpm | dnf / rpm |
| 默认文件系统 / 安全模块 | ext4 / AppArmor | XFS / SELinux enforcing | XFS / SELinux enforcing |

发行版内核版本号低不等于旧：RHEL 系把安全与驱动补丁 backport 到 5.14，但不改版本号，也不承诺上游新特性。内核模块（驱动）按 `$(uname -r)` 放在 `/lib/modules/` 下，必须与运行内核完全匹配，升级内核后要重启才生效。

```bash
uname -r; cat /etc/os-release | head -2; ldd --version | head -1; cat /proc/cmdline
# 6.8.0-45-generic
# PRETTY_NAME="Ubuntu 24.04.1 LTS"
# ldd (Ubuntu GLIBC 2.39-0ubuntu8.3) 2.39
# BOOT_IMAGE=/vmlinuz-6.8.0-45-generic root=UUID=3f2a... ro quiet
```

> 版本基线（2026-11）：Ubuntu 24.04/26.04 LTS、Rocky Linux 9/10，x86_64；Ubuntu 用 apt，RHEL 系用 dnf。两者默认都是 cgroup v2 统一层级、systemd 管理服务、nftables 作为内核包过滤框架；差异集中在包管理、SELinux（Rocky）与 AppArmor（Ubuntu）。

### 1.3 分层调用图与边界

![分层调用图与边界](./assets/01-Linux操作系统/02-分层调用图与边界.svg)

> 边界：本篇聚焦内核与系统层的模型和机制，不展开 TCP 拥塞控制算法、文件系统源码与内核模块开发；命令只做最小说明，完整用法见《Linux核心命令》。

## 二、启动流程：从固件到 systemd

启动链路的价值是定位“卡在哪一段”：固件找不到引导、GRUB 进不去、initramfs 挂不上根，还是 systemd 某个 unit 起不来——每段的日志与修复入口都不同。

### 2.1 固件：BIOS 与 UEFI

- **BIOS（legacy）**：从 MBR（磁盘前 512 字节）读第一阶段引导，GRUB 把 core.img 装在 MBR 之后的间隙；MBR 分区表有单盘 2TB 限制。
- **UEFI**：从 GPT 分区表的 ESP（FAT32，挂在 `/boot/efi`，512MB–1GB）加载 `.efi` 文件；Ubuntu 是 `\EFI\ubuntu\shimx64.efi`，Rocky 是 `\EFI\rocky\shimx64.efi`。Secure Boot 开启时 shim → GRUB → 内核必须逐级签名，自编译内核或第三方驱动（如 NVIDIA）会加载失败。

```bash
[ -d /sys/firmware/efi ] && echo UEFI || echo BIOS; efibootmgr -v | head -5   # 判断固件模式；UEFI 启动项与顺序
```

### 2.2 GRUB 与内核命令行

最终配置 `/boot/grub/grub.cfg`（Rocky UEFI 实际是 `/boot/efi/EFI/rocky/grub.cfg`）是生成文件，不要手改。改参数走 `/etc/default/grub` 再重新生成：Ubuntu 用 `sudo update-grub`，Rocky 用 `sudo grub2-mkconfig -o /boot/efi/EFI/rocky/grub.cfg` 或 `sudo grubby --update-kernel=ALL --args="quiet"`。

内核命令行（`/proc/cmdline`）决定根分区、控制台、只读挂载等；排障时可在 GRUB 菜单按 `e` 临时编辑本次参数，或修改配置持久化。典型参数：`systemd.unit=rescue.target`（跳过大部分服务进单用户救援模式，修 fstab 或权限）、`rd.break`（RHEL 系在 initramfs 阶段停下，用于重置 root 密码、修 LUKS/LVM）、`console=ttyS0,115200n8`（串口控制台，云主机排障常用）。

### 2.3 kernel + initramfs

GRUB 只做两件事：把 `vmlinuz-<ver>` 和 `initrd.img-<ver>` 读进内存，把控制权交给内核。之后的顺序：

1. 内核自解压、初始化内存管理与 CPU、加载内建驱动；
2. 把 initramfs（压缩的 cpio 归档）展开成临时根，执行其中的 `/init`；
3. `/init` 加载挂根所必需的模块（存储控制器、文件系统、LVM、LUKS、软 RAID、网络根），按 `root=` 找到真实根分区并挂载；
4. `switch_root` 切换到真实根、释放 initramfs 内存，执行 `/sbin/init`（systemd）成为 PID 1。

initramfs 只放“挂根必需的驱动”，所以磁盘控制器从 AHCI 改成 RAID 后没重新生成 initramfs，会看到 `Gave up waiting for root file system device` 并掉进 `(initramfs)` shell。内核升级后 initramfs 要配套更新（Ubuntu：`sudo update-initramfs -u -k all`；Rocky：`sudo dracut -f --regenerate-all`）。

```bash
lsinitramfs /boot/initrd.img-$(uname -r) | head     # 看 initramfs 内容
dmesg -T | grep -i -E 'error|fail|timeout' | head; journalctl -k -b -p warning --no-pager   # 启动期内核报错
```

### 2.4 systemd：unit、service、target、journal

systemd 是用户空间的起点（PID 1）：并行启动服务、按依赖排序、为每个服务建 cgroup、收集日志、管理登录会话与定时器。模型只有四个词：

| 概念 | 是什么 | 关键点 |
|---|---|---|
| unit | 最小配置单元，按后缀分 `.service`、`.target`、`.socket`、`.timer`、`.mount`、`.path`、`.slice`、`.scope` | 查找优先级 `/etc/systemd/system` > `/run/systemd/system` > `/usr/lib/systemd/system` |
| service | 一个受管进程（组），由 `ExecStart` 定义 | `Type=simple` 启动即视为成功；`Type=notify` 等应用就绪通知；`Type=forking` 只给自后台化的旧程序 |
| target | 一组 unit 的同步点，不是进程；`multi-user.target` ≈ 旧运行级 3，`graphical.target` ≈ 5 | 默认目标用 `systemctl get-default` 看；`rescue.target`、`emergency.target` 用于救援 |
| journal | systemd-journald 收集的结构化日志：服务 stdout/stderr、内核 kmsg、syslog、audit | 持久化与否看 `/var/log/journal` 是否存在；`Storage=auto` 时目录存在即落盘 |

排序由依赖决定：`After=`/`Before=` 只管先后、不管拉起对方；`Requires=`/`Wants=` 才是依赖，前者失败会连带失败、后者不影响自己。`WantedBy=multi-user.target` 只在 `enable` 时生效，它把 unit 软链进 `multi-user.target.wants/`。完整链路：UEFI/BIOS → GRUB → vmlinuz + initramfs（`/init` 加载驱动、挂真实根）→ `switch_root` → systemd（PID 1）→ `default.target` → `multi-user.target` → 各 service。

```bash
systemd-analyze; systemd-analyze blame | head -3; systemctl --failed --no-pager
# Startup finished in 1.842s (firmware) + 2.014s (loader) + 3.216s (kernel) + 4.108s (initrd) + 12.735s (userspace) = 23.915s
# 5.214s cloud-init.service
# 0 loaded units listed.
```

`journalctl` 是 systemd 服务的统一日志入口，查服务先看它：

```bash
journalctl -u order-api -n 50 --no-pager        # 最近 50 行
journalctl -u order-api --since "09:00" --until "09:30"; journalctl -b -p err --no-pager
journalctl -b -1 -k --no-pager; journalctl --disk-usage   # 上次启动内核日志；journal 占用磁盘
journalctl -k | grep -i -E 'oom|killed process'
```

> 边界：不要直接编辑 `/usr/lib/systemd/system/` 下的 vendor unit（升级会被覆盖），也不要手改 grub.cfg。改 unit 用 `systemctl edit <unit>` 生成 `/etc/systemd/system/<unit>.d/override.conf`；改 unit 后必须 `systemctl daemon-reload`，但 `EnvironmentFile` 的内容改动不需要 `daemon-reload`，需要重启服务才生效。

## 三、进程、线程与隔离

### 3.1 进程的组成：地址空间、PID、文件描述符

一个进程由五样东西组成：虚拟地址空间（代码段、堆、栈、mmap 区、共享库）、一个或多个线程、文件描述符表、信号处理设置、身份凭证（UID/GID、capabilities）。Linux 用同一套 `task_struct` 表示线程和进程，区别只在 `clone()` 时共享哪些资源：线程共享地址空间与 fd 表，进程各自独立。进程创建走 fork/clone + exec：`fork()` 复制页表（写时复制），`execve()` 用新程序替换地址空间但保留 PID 和已打开的 fd（除非设置了 `FD_CLOEXEC`）。PID 由内核分配，`ppid` 是父进程号；容器里的 PID 是 namespace 内视角的编号，宿主机上仍是全局 PID（`/proc/PID/status` 的 `NSpid` 同时列出各层编号）。

| 命令 | 看什么 | 典型用途 |
|---|---|---|
| `ps -eo pid,ppid,stat,user,pcpu,pmem,rss,comm` | 进程快照与父子关系 | 找父进程、状态、资源占用 |
| `ps -eLf` / `top -H -p PID` | 线程（LWP/SPID） | Java 线程多、CPU 高时定位到线程 |
| `ls -l /proc/PID/fd` / `cat /proc/PID/status` / `readlink /proc/PID/exe` | 打开的 fd / 单进程指标 / 可执行文件 | 数 FD；看 RSS、线程数；二进制被替换后显示 `(deleted)` |

### 3.2 进程状态、前后台与守护进程

`ps` 的 `STAT` 列第一位是进程状态：`R` 运行或排队等 CPU（大量 R 说明 CPU 是瓶颈）；`S` 可中断睡眠，等网络/sleep/锁，是绝大多数进程的常态；`D` 不可中断睡眠，等 I/O 或内核锁，**SIGKILL 也要等它返回**，连续 D 往往指向磁盘/NFS 卡顿；`T` 被 SIGSTOP/SIGTSTP（Ctrl-Z）或调试器停住；`Z` 僵尸，已退出等父进程回收，不占内存但占 PID 表项；`I` 内核空闲线程，不计入 load。

前后台与作业控制是 Shell 的功能，不是进程属性：`&` 放后台，`Ctrl-Z` 发 SIGTSTP 暂停并放回作业表，`fg`/`bg`/`jobs` 管理当前 Shell 的作业。终端关闭时 Shell 对作业发 SIGHUP；`nohup` 只是忽略 SIGHUP 并把输出改到 `nohup.out`，并没有真正脱离终端与环境。传统守护进程的写法是 fork、子进程 `setsid()` 脱离控制终端、再次 fork 并 `chdir("/")`、重定向 0/1/2 到 `/dev/null`。systemd 时代更推荐**不自我后台化**：程序留在前台，由 systemd 当监督者，stdout/stderr 给 journal，退出由 `Restart=` 决定。systemd 停止服务时默认向该服务 cgroup 内所有进程发 SIGTERM，等 `TimeoutStopSec`（默认 90 秒）后 SIGKILL；需要优雅停机的应用必须在超时前处理完 SIGTERM。

### 3.3 信号与退出码

信号是内核或进程发给另一个进程的异步通知，进程可以捕获处理，但 SIGKILL（9）和 SIGSTOP（19）不可捕获、不可忽略。

| 信号 | 编号 | 默认行为 | 典型用途 |
|---|---|---|---|
| SIGHUP | 1 | 终止 | 终端断开；很多服务用 `reload` 发它重读配置 |
| SIGINT / SIGQUIT | 2 / 3 | 终止 / 终止并 core dump | Ctrl-C / Ctrl-\（Java 线程栈 dump） |
| SIGKILL | 9 | 立即终止 | 最后手段，进程无法清理、可能损坏数据 |
| SIGSEGV | 11 | 终止并 core dump | 非法内存访问，段错误 |
| SIGTERM | 15 | 终止 | `systemctl stop`、`kill` 的默认信号，优雅停机入口 |
| SIGTSTP / SIGCONT | 20 / 18 | 暂停 / 继续 | Ctrl-Z、`fg`/`bg` |

退出码是 0–255 的整数，0 表示成功。Shell 约定：126 表示文件找到了但不可执行，127 命令不存在；被信号杀死记作 128 + 信号编号。几个必须记住的映射：`1` 应用自身报错（配置、依赖、业务异常）；`137 = 128+9` 被 SIGKILL 杀死，最常见是 OOM killer 或 cgroup OOM；`143 = 128+15` 被 SIGTERM 终止（`systemctl stop`、`kill`、K8s 删除 Pod）；`139 = 128+11` 段错误。systemd 里对应 `code=exited, status=1/FAILURE` 或 `code=killed, signal=KILL`，容器里 `docker inspect` 的 `ExitCode` 是同一套语义。

### 3.4 调度优先级：nice 与 cgroup 配额

Linux 默认调度器在 6.6 起由 CFS 换成 EEVDF，模型一致：按权重分配 CPU 时间。普通进程的 nice 值范围 -20（最高）到 19（最低），默认 0；权重约每差 1 级按 1.25 倍变化，nice 10 的进程大约只能拿到 nice 0 进程 1/10 的 CPU。

```bash
nice -n 10 /opt/app/bin/batch.sh        # 以较低优先级启动；renice -n 5 -p 1234 调整运行中进程
ionice -c 2 -n 7 -p 1234                # 降低块设备 I/O 优先级（best-effort）
```

三点边界：nice 只影响“抢 CPU”时的分配，进程不缺 CPU 时改了没用；它不限制 I/O 和内存；容器/Kubernetes 的 CPU 限制由 cgroup v2 的 `cpu.max` 按配额和周期强制（超配额被 throttle），不是 nice。实时调度（`chrt -f`）只用于硬实时场景，配错会让系统饿死。

### 3.5 僵尸进程与孤儿进程

**僵尸进程**：子进程已退出，父进程没有调用 `wait()`/`waitpid()` 回收其退出状态。大部分资源已释放，只剩 task_struct 和 PID 表项，状态 `Z`、命令 `<defunct>`。僵尸不能被杀——它已经死了，问题在父进程：

```bash
ps -eo stat,ppid,pid,comm | awk '$1 ~ /^Z/'; ps -o pid,stat,comm -p <PPID>   # 列出僵尸及父 PID；看父进程是谁
```

处理方式是修复或重启父进程让它回收；父进程异常时对它发 SIGTERM 或重启它，僵尸由 PID 1 接管后自动回收。大量僵尸会耗尽 `kernel.pid_max`，导致新进程起不来（`fork: Resource temporarily unavailable`）。**孤儿进程**则是父进程先退出，子进程过继给 PID 1（或最近的 subreaper，如 systemd --user、容器里的 tini），由收养者回收，通常不会变僵尸。容器里 PID 1 往往就是应用本身：应用 fork 子进程又不回收，就会在自己名下堆僵尸——Docker 用 `--init`（tini），或让应用正确处理 SIGCHLD 与 `Process.waitFor()`。

### 3.6 cgroups 与 namespace：容器与 Kubernetes 的基石

容器不是虚拟化技术，而是三个内核机制的组合：**cgroup 限制与计量资源**、**namespace 隔离可见性**、**rootfs 换根目录**（配合 capabilities 与 seccomp 收窄权限）。cgroup v2 是单一层级树，挂在 `/sys/fs/cgroup`；每个节点是一个目录，控制器通过 `cgroup.subtree_control` 下放，进程只能放在叶子节点（no internal process 规则）：

| 接口 | 作用 | 示例 |
|---|---|---|
| `memory.max` / `memory.current` | 内存上限与当前用量（含 page cache） | `536870912` 即 512MiB |
| `memory.events` | 记录 `high`、`max`、`oom`、`oom_kill` 次数 | 判断容器是否被 cgroup OOM |
| `cpu.max` / `cpu.stat` | 配额/周期；`nr_throttled`、`throttled_usec` 记录限流 | `150000 100000` 即 1.5 核 |
| `io.max` / `pids.max` | 块设备读写上限 / 进程线程数上限（`cgroup.procs` 列组内 PID） | 防 I/O 抢占与 fork 炸弹；找容器内进程 |

namespace 决定“进程能看到什么”。Linux 提供八种：`pid`（进程号空间）、`net`（网卡、端口、路由）、`mnt`（挂载点）、`uts`（主机名）、`ipc`、`user`（UID/GID 映射）、`cgroup`、`time`。每个进程的 namespace 成员关系在 `/proc/PID/ns/` 下，以 inode 号标识。

```bash
lsns; unshare -Urnm bash; nsenter -t 1187 -n -m ss -lntp   # 查看 / 新建 / 进入 namespace

CID=$(docker inspect -f '{{.Id}}' app)
cat /sys/fs/cgroup/system.slice/docker-${CID}.scope/memory.max   # 536870912
cat /sys/fs/cgroup/system.slice/docker-${CID}.scope/cpu.max      # 150000 100000（--cpus 1.5）
```

Kubernetes 不直接写这些文件：kubelet 通过 CRI 让 containerd 为每个 Pod/容器建 cgroup（路径形如 `/sys/fs/cgroup/kubepods.slice/kubepods-burstable.slice/.../cri-containerd-<id>.scope`）。`limits` 落成 `memory.max`/`cpu.max`，超了触发 OOM 或 CPU throttling；`requests` 参与调度并按 `cpu.weight` 分配空闲 CPU；QoS 等级（Guaranteed、Burstable、BestEffort）由 requests 与 limits 是否相等决定，也是节点内存不足时驱逐顺序的依据。

> 边界：namespace 隔离的是“视野”，不是完整的安全沙箱。所有容器共享同一个内核，内核漏洞、`--privileged`、挂载宿主机目录或 `docker.sock` 都能突破边界；强隔离多租户要叠加虚拟机或 user namespace（rootless 容器、Podman、`userns-remap`），并把默认能力、seccomp 与只读根文件系统当基线。

## 四、文件系统与 I/O

### 4.1 ext4 与 XFS：inode、block 与日志

文件数据分两部分：**inode** 存元数据（类型、权限、属主、大小、时间戳、数据块指针、链接计数），**block** 存内容；目录也是文件，内容是“文件名 → inode 号”的映射。文件名不在 inode 里，所以同一个 inode 可以有多个名字（硬链接）。

| 维度 | ext4（Ubuntu 默认） | XFS（Rocky/RHEL 默认） |
|---|---|---|
| 结构 | 块组 + 位图 + 日志，支持 extents、延迟分配 | B+ 树 + 分配组（AG），日志只记元数据 |
| inode | 格式化时固定分配数量，大小常见 256 字节 | 动态分配，随文件创建消耗块空间 |
| 扩容/缩容 | 支持在线扩容；缩容只能离线 | 支持在线扩容（`xfs_growfs`）；**不支持缩容** |
| 修复 | `e2fsck`（必须卸载或只读挂载） | `xfs_repair`（必须卸载） |
| 特点 | 成熟、工具多、云盘镜像普遍 | 大文件与并发写性能好、支持 reflink 写时复制 |
| inode 耗尽表现 | `df -i` 100% 但 `df -h` 还有空间 | 动态 inode 占块，表现为 `df -h` 满（ENOSPC） |

日志保证崩溃一致性：ext4 默认 `data=ordered`，先写数据块、再提交元数据日志，掉电后不会出现“元数据指向未初始化的块”。日志不保证数据不丢——要持久化的文件必须 `fsync()`，数据库和消息队列靠自己刷盘；文件系统日志只保证结构一致，最近几十秒的脏页仍可能丢。

```bash
df -hT /var; df -i /var; stat -c 'inode=%i links=%h blocks=%b size=%s %n' /etc/hosts
# Filesystem     Type  Size  Used Avail Use% Mounted on
# /dev/nvme0n1p1 ext4   38G   34G  2.4G  94% /        ← 容量 94%，但 inode 只用 13%
# Filesystem      Inodes  IUsed   IFree IUse% Mounted on
# /dev/nvme0n1p1 2490368 318402 2171966   13% /
# inode=1835012 links=1 blocks=8 size=214 /etc/hosts
```

### 4.2 挂载与目录约定

挂载是把一个文件系统接到目录树某个点上的动作。`/etc/fstab` 是持久化配置，systemd 读取它并生成 `.mount` unit；开机挂载失败时，根或 `/usr` 失败会掉进 emergency 模式，带 `nofail` 的数据盘只让对应 unit 失败。改完 fstab 必须验证：`sudo findmnt --verify` 查语法，`sudo systemctl daemon-reload && sudo mount -a` 实测，不要等重启才发现写错。挂载只对执行它的 mount namespace 生效，容器里看到的挂载来自镜像层加显式 bind mount。

```text
# /etc/fstab：设备用 UUID，避免盘符漂移
UUID=3f2a1c7e-...  /       ext4  defaults,noatime  0 1
UUID=9b41d0a2-...  /data   xfs   defaults,nofail   0 2
```

| 目录 | 放什么 | 关键点 |
|---|---|---|
| `/etc` | 本机配置（文本、少量二进制） | 包升级不覆盖用户修改；备份核心 |
| `/var` | 可变数据：日志、队列、缓存、数据库、容器数据 | 建议独立分区或配额；写满根分区是最常见事故 |
| `/usr` | 发行版提供的程序、库、头文件、文档（`/bin`、`/sbin`、`/lib` 是指向它的软链） | 只读语义，手工安装不要覆盖这里 |
| `/home`、`/opt` | 用户主目录；第三方独立软件包（如 `/opt/order-api`） | 可独立分区/配额；`/opt` 自带目录结构与版本，适合放发布包 |
| `/tmp` | 临时文件，全局可写，带 sticky bit（`1777`） | systemd-tmpfiles 默认清理 10 天前文件；不放持久数据 |
| `/proc`、`/sys` | procfs（进程与内核参数）；sysfs（设备、驱动、电源、cgroup 对象树） | 不占磁盘、读写映射内核数据结构；sysfs 只读为主，udev 依据它创建设备节点 |
| `/dev`、`/run` | devtmpfs + udev 的设备文件；tmpfs 运行态（PID、socket、lock） | 容器里的 `/dev` 是精简复制；`/run` 重启即清空，`/var/run` 是它的软链；`/boot`、`/boot/efi` 放内核、initramfs 与 GRUB |

### 4.3 软链接与硬链接

```bash
ln /data/a.txt /data/b.txt           # 硬链接：同一 inode 的第二个名字
ln -s /opt/order-api/releases/1.4.2 /opt/order-api/current   # 软链接：存目标路径
stat -c '%i %h %n' /data/a.txt /data/b.txt
# 1835021 2 /data/a.txt
# 1835021 2 /data/b.txt
```

| 维度 | 硬链接 | 软链接（符号链接） |
|---|---|---|
| 本质 | 同一 inode 的另一个目录项，`Links` 计数 +1 | 独立 inode，内容是目标路径字符串 |
| 跨文件系统 / 指向目录 | 不行（EXDEV）/ 不允许（防环） | 可以 / 允许 |
| 目标删除后 | 数据仍在，直到最后一个名字和 fd 关闭 | 变成悬空链接（`No such file`） |
| 权限与属主 | 与目标相同（同一 inode） | 被忽略，访问时按目标判断 |

硬链接用于同盘去重与版本保留；软链接用于发布切换（`ln -sfn` 原子替换 `current`；库版本如 `libfoo.so → libfoo.so.1.2`），检查链接链用 `readlink -f`。可执行文件被新版本替换后，旧进程的 `/proc/PID/exe` 显示 `(deleted)`，说明运行中的仍是旧二进制，必须重启进程才用上新版本。

### 4.4 文件描述符、标准输入输出与重定向

文件描述符（fd）是进程内打开文件、socket、管道、epoll 实例的整数句柄。每个进程默认有三个：0 stdin（`< file`、`<<< "str"`、`<<EOF` 重定向）、1 stdout（`>` 截断、`>>` 追加）、2 stderr（`2> err.log`、`2>&1`、`&> all.log`）。重定向的本质是 `open()` 后 `dup2()` 替换 fd 表项，**从左到右生效**：`cmd > out.log 2>&1` 让 fd 1 指向文件、fd 2 复制 fd 1，两条都进文件；反过来 `cmd 2>&1 > out.log` 中 fd 2 先复制了终端 stdout，错误仍打在屏幕上。管道 `|` 连接写端与读端，读端退出后写端再写收到 SIGPIPE（退出码 141）；`tee` 一边落盘一边继续往 stdout 传。

fd 限制有两层：每进程软/硬限制（`RLIMIT_NOFILE`，超了是 `EMFILE: Too many open files`）与系统级上限（`fs.file-max`，耗尽为 `ENFILE`）。Ubuntu 24.04 与 Rocky 9 上 systemd 服务的默认 `LimitNOFILE` 是 soft 1024 / hard 524288，对连接数几百上千的 Java、Nginx、数据库进程，1024 很容易成为隐蔽天花板。

```bash
ulimit -Sn; ulimit -Hn; ulimit -n 65535     # 当前 shell 的软/硬限制；临时改 soft（仅本 shell 及子进程）
PID=$(pgrep -f app.jar | head -1); sudo grep 'Max open files' /proc/$PID/limits
sudo ls /proc/$PID/fd | wc -l               # 当前打开数
lsof +L1                                    # 链接数为 0 但仍被打开的文件（已删未释放）
```

### 4.5 page cache、buffer/cache 与 swap

Linux 把空闲内存拿来做 **page cache**：读文件时把页留在内存，写文件时先写进内存中的脏页（dirty page），再由内核线程按 `vm.dirty_background_ratio`（默认 10%）、`vm.dirty_ratio`（默认 20%）或超时（`vm.dirty_expire_centisecs`，默认 30 秒）回写磁盘。所以：

- `free` 里 `free` 很小、`buff/cache` 很大是**健康状态**，看 `available` 才是“还能给应用用多少”，大部分 page cache 在应用需要时会被直接回收；
- `Cached` 里还包含 tmpfs/shmem：没有磁盘后备、**不可回收**（除非换出 swap），`df -h /dev/shm` 满会直接导致 `No space left on device`；Docker 容器默认 `/dev/shm` 仅 64MB，跑浏览器、JVM 或共享内存大的程序要用 `--shm-size` 调大；
- 脏页在回写前不可回收。大量写日志或数据库突增写入时，脏页比例顶到 `dirty_ratio`，写进程同步参与回写而卡顿（`wa` 高、延迟抖动），这是“磁盘写满之前先变慢”的常见机制；调高 `dirty_ratio` 能合并更多写，但掉电丢失窗口更大，`fsync()` 是持久性的唯一保证。

**swap** 把不常访问的匿名页（堆、栈）换出到磁盘，用 I/O 换内存空间。`vm.swappiness`（0–200，默认 60）权衡回收 page cache 还是换出匿名页。swap 不是内存的替代品：工作集持续大于物理内存时会在 swap 与内存间抖动（`vmstat` 的 `si`/`so` 持续非零），延迟数量级恶化，数据库和延迟敏感服务要留足内存余量而不是靠 swap 扛；完全关闭 swap 在内存吃紧时会更快触发 OOM killer。

```bash
free -h      # available 为准：Mem total 7.7Gi, used 5.6Gi, free 178Mi, buff/cache 1.9Gi, available 1.1Gi; Swap 2.0Gi used 1.2Gi
vmstat 1 5   # si/so 看换入换出，bi/bo 看块 I/O，wa 看 I/O 等待
swapon --show; grep -E 'MemAvailable|Dirty|Writeback|Shmem' /proc/meminfo
```

> 边界：`echo 3 > /proc/sys/vm/drop_caches` 只用于测试或测量；生产执行会把热缓存清零，所有请求瞬间打回磁盘，性能雪崩，它也不是“释放内存”的常规手段。`free` 低不是告警条件，`available` 低加上换页和 OOM 才是。

## 五、用户、权限与安全基础

### 5.1 用户、组与 UID/GID

| 文件 | 内容 | 注意 |
|---|---|---|
| `/etc/passwd` | `用户名:x:UID:GID:描述:家目录:登录Shell` | `x` 表示密码散列在 shadow；`nologin`/`false` 表示不能交互登录 |
| `/etc/shadow` | 密码散列（如 `$y$` yescrypt）、过期策略 | 仅 root 可读；`!` 或 `*` 表示锁定/不可密码登录 |
| `/etc/group`、`/etc/login.defs` | 组名、GID、成员；UID/GID 范围、umask、密码策略 | 主组在 passwd，附加组在 group；Ubuntu 与 RHEL 9 系统账户 UID < 1000，普通用户从 1000 起 |

系统账户（服务账号）不设密码、Shell 为 `/usr/sbin/nologin`，只让进程以最小权限运行，例如 `order:x:1001:1001:Order API:/opt/order-api:/usr/sbin/nologin`。查用户用 `getent`（走 NSS，包含 LDAP/SSSD 等后端），不要 `grep /etc/passwd`；改附加组后**必须重新登录**才生效，因为进程的组凭证在会话建立时确定。

```bash
id order                                 # uid=1001(order) gid=1001(order) groups=1001(order)
sudo useradd --system --uid 1001 --home-dir /opt/order-api --shell /usr/sbin/nologin order
sudo usermod -aG wheel deploy            # Rocky；Ubuntu 管理组是 sudo
getent passwd order; sudo -u order id    # 以目标用户身份验证身份与组
```

### 5.2 rwx、目录执行位与 umask

权限位分三段（属主 / 属组 / 其他），每段三位：读 4、写 2、执行 1。文件和目录的语义不同：

| 位 | 对文件 | 对目录 |
|---|---|---|
| r | 读内容 | 列出目录项（`ls` 文件名列表） |
| w | 修改内容 | 创建、删除、重命名目录项（**管的是目录项，不是文件内容**） |
| x | 执行（脚本/二进制） | 进入目录、访问目录内文件、`stat` 元数据（traverse） |

三条推论直接对应现场故障：① 目录缺 `x` 位时，里面文件即使是 `777` 也访问不了（`Permission denied`），用 `namei -l` 逐级检查路径上每个目录；② 删除文件看的是**父目录**的 `w+x`，与文件本身权限无关，这就是 `/tmp`（`1777`，sticky bit 防互删）的机制；③ 特殊位：setuid（`4755`，如 `/usr/bin/passwd`，以文件属主身份运行）、setgid（`2755`，目录让新建文件继承属组，团队共享目录常用）、sticky（`1777`）；setuid root 二进制是提权面，定期用 `find / -perm -4000 -type f` 审计。

**umask** 决定新建文件/目录的默认权限：内核新建文件基础权限是 `666`、目录是 `777`，再按位与上 `~umask`：`022` → 文件 644、目录 755（常规默认）；`027` → 640 / 750（同组可读、其他人不可见，服务文件常用）；`077` → 600 / 700（仅属主，私钥与敏感配置）。

```bash
umask 027
touch /tmp/umask-demo && stat -c '%a %n' /tmp/umask-demo    # 640 /tmp/umask-demo
mkdir /tmp/umask-dir && stat -c '%a %n' /tmp/umask-dir      # 750 /tmp/umask-dir
namei -l /var/log/order-api/app.log
# drwxr-xr-x root  root  /var/log/order-api   ← 属主 root，order 用户没有 w，无法写
# -rw-r--r-- root  root  app.log
```

> 边界：`chmod 777` 从来不是修复权限问题的正确方式，它把写权限开放给所有本地用户；正确做法是把属主/属组改对、按最小权限设 `750`/`640`，需要协作时用属组或 ACL（`setfacl -m u:deploy:rx`、`getfacl`）。写不进去还有两类“不是 rwx”的问题：`chattr +i` 不可变属性（`lsattr` 查看，root 也会被拒）和只读挂载/只读文件系统（`findmnt -o TARGET,OPTIONS`）。

### 5.3 sudo、PAM 与 SSH 登录链路

**sudo** 是 setuid root 程序，按 `/etc/sudoers` 与 `/etc/sudoers.d/*` 判断允许谁以谁的身份执行什么命令，并记入 `/var/log/auth.log`（Ubuntu）或 `/var/log/secure`（Rocky）以及 journal。配置必须用 `visudo -cf` 校验语法，写错会让所有人无法 sudo。Ubuntu 管理组是 `%sudo`，Rocky 是 `%wheel`；发布账号只授权单条命令，例如 `deploy ALL=(root) NOPASSWD: /usr/bin/systemctl restart order-api.service`。用 `sudo -l -U deploy` 查授权。

```bash
sudo -l -U deploy; sudo visudo -cf /etc/sudoers.d/deploy   # 查授权规则；校验 sudoers 语法
```

**PAM** 是用户空间认证与会话建立的插件框架，配置在 `/etc/pam.d/` 下：每个服务一个文件（`sshd`、`login`、`su`、`sudo`、`cron`），按 `auth`、`account`、`password`、`session` 四类栈调用模块。`pam_unix` 校验密码，`pam_faillock` 锁定暴力破解，`pam_limits` 应用 `limits.conf`，`pam_systemd` 注册 logind 会话并把进程放进会话 cgroup，`pam_env` 注入环境变量，`pam_mkhomedir` 首次登录建家目录。Ubuntu 把公共栈放在 `common-*`，Rocky 放在 `system-auth`/`password-auth`。

**SSH 登录链路**：TCP 22 连到 sshd → 连接层检查（来源 IP、`AllowUsers`/`DenyUsers`、`MaxStartups`）→ 认证（publickey 读 `~/.ssh/authorized_keys`，家目录/`.ssh` 不能对组和其他可写，否则 StrictModes 拒绝；或 password 交给 PAM）→ PAM account/session（账户是否锁定过期、应用 limits、建立会话 cgroup）→ 切换到目标用户身份，设置附加组、HOME、登录 Shell → 启动 Shell。按链路看日志：

```bash
sudo journalctl -u ssh -n 50 --no-pager      # Ubuntu 服务名 ssh；Rocky 是 sshd
sudo sshd -T | grep -E 'permitrootlogin|passwordauthentication|pubkeyauthentication'
stat -c '%a %U %n' /home/deploy/.ssh /home/deploy/.ssh/authorized_keys   # 期望 700 与 600
```

> 边界：`/etc/security/limits.conf` 由 PAM 的 `pam_limits` 在登录会话时应用，只对经过 PAM 的登录有效；**systemd 管理的服务不读 limits.conf**，必须写 unit 的 `LimitNOFILE=` 或在 `/etc/systemd/system.conf.d/` 设 `DefaultLimitNOFILE=`。另外，Rocky 默认 SELinux enforcing（`ls -Z`、`ausearch -m avc -ts recent`），Ubuntu 默认 AppArmor（`aa-status`），它们会拒绝看似 rwx 正常的访问。

### 5.4 Linux 权限与容器非 root 运行

docker 默认给容器进程 root（UID 0）和一组默认 capabilities（`CHOWN`、`SETUID`、`DAC_OVERRIDE`、`NET_BIND_SERVICE` 等，去掉了 `SYS_ADMIN`、`SYS_PTRACE`、`NET_ADMIN`）：

- 容器内 root 在宿主机上也是 UID 0，只是被 capabilities 和 seccomp 削权；一旦 `--privileged`、挂载宿主目录、暴露 `docker.sock`，`DAC_OVERRIDE` 等能力足以读写宿主文件，等价于 root。
- 非 root 运行（Dockerfile 用数字 `USER app`，Kubernetes 配 `runAsNonRoot: true`、`runAsUser: 1001`、`allowPrivilegeEscalation: false`、`capabilities.drop: ["ALL"]`、`readOnlyRootFilesystem: true`）能大幅缩小被攻破后的影响面；绑定 1024 以下端口需 `CAP_NET_BIND_SERVICE`，更常见的做法是应用监听 8080，由 Service/负载均衡对外暴露 80/443，容器保持无特权。
- 代价是文件权限要对齐：宿主机 bind mount 的目录若属主 root:root `755`，容器内 UID 1001 写不进去（EACCES）；镜像里用 `COPY --chown=app:app`，K8s PVC 用 `fsGroup` 或 initContainer 改属主；宿主 `ps -o uid,user -p <pid>` 直接显示 1001，便于审计。

## 六、内存、CPU、网络与 I/O 的工作原理

### 6.1 虚拟内存、RSS 与 OOM killer

每个进程看到独立的虚拟地址空间，由页表映射到物理页；内存按需分配：`malloc` 或 `-Xmx` 只是申请虚拟地址范围（`VmSize`/`VSZ`），写入时才缺页分配物理页（RSS 增长）。所以 `VSZ` 巨大通常不用慌，`RSS`、`PSS`（按共享比例折算）与 `/proc/PID/smaps_rollup` 才反映实际占用。

物理内存不够时内核先回收：丢弃干净的 page cache、回写脏页、换出匿名页到 swap；都不够时触发 **OOM killer**，按 `oom_score`（0–1000，大致与占用内存成正比，加 `oom_score_adj` 调整，`-1000` 表示禁止被杀）挑“最大且不重要”的进程发 SIGKILL，并打印 `Out of memory: Killed process <pid> (<name>)`。在 cgroup v2 里，`memory.max` 顶到会先在**该 cgroup 内**选进程 OOM，`memory.events` 的 `oom_kill` 增加——这就是 Kubernetes 的 `OOMKilled`（退出码 137）和 Docker 的 `OOMKilled: true`，不会拖垮整台宿主机。Ubuntu 22.04+ 默认安装 `systemd-oomd`（多数镜像默认启用），按 PSI 内存压力提前杀 cgroup（日志 `Killed ... due to memory pressure`），它与内核 OOM killer 不是同一个机制。

Java 服务要特别注意 RSS ≠ 堆：`-Xmx2g` 之外还有 Metaspace、线程栈（每个约 1MB）、Code Cache、DirectByteBuffer、GC 结构、glibc malloc arena，线程数百时 RSS 超过 `Xmx` 很正常。容器里若把 `-Xmx` 设成等于 limit，加上非堆开销必然被 cgroup OOM；正确做法是堆上限约为 limit 的 60%–75%（或 `-XX:MaxRAMPercentage=75`）并限制直接内存与线程数。

```bash
free -h; ps -eo pid,user,stat,rss,pcpu,comm --sort=-rss | head -8   # 可用内存；RSS 排行
dmesg -T | grep -i -E 'out of memory|killed process|oom'; journalctl -k | grep -i -E 'oom|killed process'
sudo grep -E 'VmRSS|VmSwap|Threads' /proc/PID/status
cat /sys/fs/cgroup/system.slice/docker-<id>.scope/memory.events   # oom_kill 次数
```

### 6.2 load average、CPU 时间与上下文切换

`load average`（`uptime`、`/proc/loadavg`）是 1、5、15 分钟指数衰减平均值，统计**处于 R（可运行/运行中）与 D（不可中断等待）状态的任务数之和**。三条读法：

1. 没有按核数归一化：4 核机器 load 4.0 约等于满载，load 10 是严重超载，判断时对照 `nproc`。
2. 它是 R + D，**load 高但 CPU 很闲**通常是有大量 D 状态任务——磁盘慢、NFS 挂死、内存回收抖动、块设备队列堵；此时查 `ps -eo stat,pid,comm | awk '$3 ~ /^D/'` 和 `vmstat` 的 `wa`。
3. 15 分钟均值升降都慢，适合看趋势；瞬时判断看 `vmstat` 的 `r`（运行队列长度）和 `b`（阻塞任务，D 状态）。

`vmstat 1` 的 CPU 列：`us` 用户态、`sy` 内核态（系统调用、调度、中断）、`wa` 等 I/O、`id` 空闲、`st` 被虚拟化层抢占（宿主机超卖时显著）。`us` 高是应用计算或 GC；`sy` 高可能是系统调用频繁、上下文切换过多或中断（网络包量大时 `si`/`hi` 与 `ksoftirqd` 升高）。上下文切换分自愿（等锁、等 I/O 主动让出）与非自愿（时间片用完被抢占、可运行线程太多），`vmstat` 的 `cs` 是每秒总切换数，单进程看 `/proc/PID/status` 的 `voluntary_ctxt_switches` / `nonvoluntary_ctxt_switches`。

容器/Kubernetes 还有一类“看起来闲着却慢”的原因：**CPU throttling**。`cpu.max` 按 100ms 周期限额，进程在一个周期开头用光配额就被强制冻结到下一周期，平均 CPU 不高但尾延迟抖动；看 `cpu.stat` 的 `nr_throttled` 与 `throttled_usec` 增长即可确认。

```bash
uptime; nproc; vmstat 1 3
#  r  b   swpd   free   buff  cache   si   so    bi    bo   in   cs us sy id wa st
#  5  2 1258296 182340 41256 1612340  128 2048    84  6240 1820 4210 22  6 56 16  0
pidstat -u -w 1 3; iostat -xz 1 2        # 每进程 CPU/上下文切换；每磁盘 %util、await（sysstat）
```

### 6.3 TCP socket、端口与网卡

一个 TCP socket 由四元组（源 IP、源端口、目的 IP、目的端口）加协议唯一标识。服务端 `socket() → bind(地址:端口) → listen(backlog) → accept()`：

- **监听地址**决定谁能连：`0.0.0.0:8080` 监听所有 IPv4 网卡，`[::]:8080` 通常是 IPv6 双栈，`127.0.0.1:8080` 只接受本机回环——应用只绑 `127.0.0.1` 时外部（含容器端口映射）必然不通，这是“服务在跑但外部访问不了”的头号原因。
- **backlog 与 accept 队列**：`ss -lnt` 里 LISTEN 的 `Recv-Q` 是已完成握手等待 `accept()` 的连接数，`Send-Q` 是 backlog 上限（受 `net.core.somaxconn` 限制）。`Recv-Q` 持续接近上限说明应用 accept 不及时或线程池打满；队列满后新 SYN 被丢弃，客户端表现为超时重试。
- **TIME_WAIT**：主动关闭方进入 TIME_WAIT 持续 2×MSL（Linux 固定 60 秒），保证最后的 ACK 送达并让旧连接的延迟包消逝。高并发短连接（未用连接池的 HTTP 客户端、数据库驱动）会让 TIME_WAIT 堆积；客户端作为主动关闭方还可能耗尽临时端口（`net.ipv4.ip_local_port_range`，默认 32768–60999）报 `EADDRNOTAVAIL`。解法是长连接/连接池；`tcp_tw_recycle` 已从内核移除，不要照旧文档设置。
- **连接状态**：`ESTABLISHED` 的 `Recv-Q`/`Send-Q` 是接收/发送缓冲区中未读的字节数；应用读得慢时 `Recv-Q` 堆积，发送方被零窗口限速。

**网卡收包路径**：包到达网卡 → DMA 写入 ring buffer → 硬中断 → 软中断（NAPI 轮询，多队列由 RSS 分散到多核，`ksoftirqd/N` 处理）→ 协议栈 → socket 接收队列 → 应用 `read()`。任一环顶满都丢包：`ip -s link` 的 RX/TX `dropped`/`errors`、`ethtool -S eth0 | grep -i -E 'drop|err|miss'`、`/proc/net/softnet_stat` 第二列（dropped）增长。覆盖网络（VXLAN 等）会减少可用 MTU（1500 → 1450/1400），PMTU 未正确生效时典型症状是“小请求正常、大响应卡死”。

```bash
ss -lntp                                  # 监听端口与进程（LISTEN 的 Recv-Q/Send-Q 含义见上）
ss -lntp 'sport = :8080'; ss -s           # 指定端口；各状态连接计数汇总
ss -tnp state established | head; ss -tan state time-wait | wc -l
ip -s link show eth0; ip route; ip addr
```

### 6.4 iptables/nftables 与云安全组边界

Linux 主机防火墙基于内核 netfilter 框架。iptables 与 nftables 是两套用户态工具和一个内核框架：nftables 自内核 3.13 引入，Ubuntu 22.04+ 与 RHEL 8+ 的 `iptables` 实际是 iptables-nft 兼容层，原生操作走 `nft`；Rocky 默认 `firewalld`（底层 nftables），Ubuntu 默认 `ufw`。规则挂在五个钩子上：`prerouting`（路由前，DNAT）、`input`（发往本机）、`forward`（转发，容器/路由流量）、`output`（本机发出）、`postrouting`（路由后，SNAT/MASQUERADE）；链内从上到下匹配，首条命中即生效，`ESTABLISHED,RELATED` 由 conntrack 放行回包。Docker 和 Kubernetes 都会往 nat/filter 表插入自己的链（`DOCKER`、`KUBE-SERVICES` 等），排查端口映射或网络策略时不要只看第一条规则。

**边界顺序**是最重要的部分：一个外部请求要穿过“云安全组/网络 ACL → 主机防火墙 → 监听 socket → 应用”，每层失败的表现都是“连不上”，但证据位置完全不同：

| 层 | 位置 | 被拦时的表现 | 查法 |
|---|---|---|---|
| 云安全组 | 云平台虚拟网络层，附着在实例网卡外侧，有状态、仅允许规则 | 包到不了实例：实例内 `tcpdump` 看不到 SYN，`curl` 超时；**出站**被拦则应用连不上数据库/包源 | 云控制台入站/出站规则；实例内抓包确认有没有收到 SYN |
| 网络 ACL | 子网边界，无状态，需同时配入和出 | 类似，返回包也可能被单独拦 | 检查子网 ACL 双向规则与临时端口 |
| 主机防火墙 | 实例内部内核 netfilter | 实例内 `tcpdump` 看到 SYN 到达但没有 SYN-ACK；规则计数器增长 | `nft list ruleset`；`iptables -L -n -v` 看包计数；`ufw status verbose`；`firewall-cmd --list-all` |
| 监听地址/端口 | 应用 socket | 本机 `curl 127.0.0.1:port` 通、外部不通，规则无丢包 | `ss -lntp` 看是 `0.0.0.0` 还是 `127.0.0.1` |
| 应用/上游 | 进程内部 | 连接建立但无响应或 5xx | `journalctl -u <svc>`、应用日志、线程栈 |

实用推论：**安全组拦截的包不会出现在实例抓包里**。“实例内 `tcpdump -ni any port 8080` 看不到任何 SYN”直接把怀疑移到云安全组/上层网络；抓包看到 SYN 进但没有 SYN-ACK 出，再查主机防火墙与监听地址。`nf_conntrack: table full, dropping packet` 是另一个经典现场：连接跟踪表满后新连接被静默丢弃，`dmesg` 有上述行，`/proc/sys/net/netfilter/nf_conntrack_count` 可确认，再评估调大 `nf_conntrack_max` 或缩短已建立连接超时。

```bash
sudo nft list ruleset | head -40; sudo iptables -L INPUT -n -v --line-numbers
sudo ufw status verbose                  # Ubuntu；Rocky 用 sudo firewall-cmd --list-all
sudo tcpdump -ni any -c 5 'tcp port 8080 and tcp[tcpflags] & tcp-syn != 0'
```

## 七、包管理与服务管理模型

![Linux操作系统技术全景](./assets/01-Linux操作系统/01-技术全景.svg)

### 7.1 apt/dpkg 与 dnf/rpm

两个阵营都是“低层包工具管安装与数据库，高层工具解决依赖与仓库”的两层结构：

| 层 | Debian/Ubuntu | RHEL/Rocky | 说明 |
|---|---|---|---|
| 低层工具 | dpkg（`.deb`） | rpm（`.rpm`） | 解开文件、记录数据库、校验文件；不自动解决依赖 |
| 包数据库 | `/var/lib/dpkg/` | `/var/lib/rpm/`（sqlite） | 查询已装包与文件属主 |
| 高层工具 | apt | dnf | 从仓库拉索引、解析依赖、事务化安装/升级/卸载 |
| 仓库配置 | `/etc/apt/sources.list` 与 `sources.list.d/` | `/etc/yum.repos.d/*.repo` | 第三方源需 GPG 校验，不要长期 `--nogpgcheck` |

```bash
# Ubuntu：apt 安装；dpkg 查包、文件属主与完整性
sudo apt update && sudo apt install -y nginx
apt-cache policy nginx; dpkg -l | grep nginx; dpkg -S /usr/sbin/ss; dpkg -V nginx-core
sudo dpkg --configure -a; sudo apt --fix-broken install   # 中断安装/依赖断裂的修复
# Rocky Linux：dnf 安装；rpm 查包与校验（S 大小、5 摘要、T 时间、M 权限变化）
sudo dnf -y install nginx
dnf provides '*/ss'; rpm -qa | grep nginx; rpm -qf /usr/sbin/ss; rpm -V nginx-core
dnf history; dnf updateinfo --security list
```

升级模型的两个事实：第一，**升级包不会重启正在运行的服务**。glibc、OpenSSL、nginx 二进制被替换后，运行中的旧进程仍加载旧库（`/proc/PID/maps` 能看到 `(deleted)` 的库），需要重启对应服务；升级内核后必须重启。Ubuntu 用 `needrestart` 提示需重启的服务与系统，Rocky 用 `dnf needs-restarting -r` / `-s`。第二，发行版只保证仓库内组件的依赖一致；把源码 `make install` 到 `/usr`、把 pip 包装进系统 Python、混用第三方源，都会制造包管理器看不到的“孤儿文件”和版本冲突。第三方软件放 `/opt` 或 `/usr/local` 并自带运行时，是对包管理器边界的尊重。

### 7.2 systemd service 与 journald 深入

unit 文件是服务管理的全部真相，一个生产可用的 Java 服务模板：

```ini
# /etc/systemd/system/order-api.service
[Unit]
Description=Order API service
After=network-online.target
Wants=network-online.target
[Service]
Type=simple
User=order
Group=order
WorkingDirectory=/opt/order-api/current
EnvironmentFile=/etc/order-api/order-api.env
ExecStart=/usr/bin/java $JAVA_OPTS -jar /opt/order-api/current/app.jar
Restart=on-failure
TimeoutStopSec=30
LimitNOFILE=65535:524288
LogsDirectory=order-api
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=/opt/order-api/work
MemoryHigh=5G
MemoryMax=6G
[Install]
WantedBy=multi-user.target
```

逐项说明“为什么”：

- `After=` + `Wants=network-online.target`：依赖启动时访问外部注册中心的服务要等网络在线目标；`Type=simple` + 前台运行让 systemd 以 `MainPID` 监控主进程，`Restart=on-failure` 只在非零退出/被信号杀死时重启，`systemctl stop` 不触发重启。默认 10 秒内最多启动 5 次，超限后 `start-limit-hit`，需 `systemctl reset-failed`。
- `EnvironmentFile` 每行 `KEY=value`、不做 shell 命令替换，改文件后要 `systemctl restart`；`LimitNOFILE=soft:hard`（只写一个值会把软硬上限设为同一个）只对 unit 启动的进程生效（systemd 默认 soft 1024 / hard 524288），`limits.conf` 对 systemd 服务无效。`MemoryHigh` 是软阈值（超过后强回收、变慢），`MemoryMax` 是硬上限（超过触发 cgroup OOM，退出码 137）；`TimeoutStopSec=30` 必须大于应用优雅停机耗时（Spring Boot 默认 30 秒，最好在应用里缩短到 20 秒内）。
- `LogsDirectory=order-api` 由 systemd 创建 `/var/log/order-api` 并设为 `User`/`Group` 所有（默认 `0755`，可用 `LogsDirectoryMode=0750` 收紧），在 `ProtectSystem=strict` 下自动可写——比手工 `mkdir && chown` 可靠。`NoNewPrivileges` 禁止 setuid 提权；`ProtectSystem=strict` 把整个文件系统挂成只读（除 `/dev`、`/proc`、`/sys` 和 `ReadWritePaths`、`LogsDirectory` 等显式放行路径）；还可叠加 `ProtectHome=true`、`PrivateTmp=true` 进一步收窄。加固最常见的副作用是服务写不了某个路径而启动失败，`journalctl -u` 给出 `Read-only file system` 或 `Permission denied`，用 `systemd-analyze security order-api` 看整体暴露面。

```bash
sudo systemctl daemon-reload; sudo systemctl enable --now order-api; sudo systemctl status order-api --no-pager
sudo systemctl show -p MainPID -p ActiveState -p SubState -p Result -p NRestarts order-api
sudo systemctl edit order-api             # 创建 drop-in，保存后自动 daemon-reload
sudo systemd-analyze verify /etc/systemd/system/order-api.service; sudo systemctl mask nginx   # 校验 unit；彻底禁止启动
```

`systemctl status` 的关键字段：`Loaded`（unit 路径、enabled/disabled）、`Active`（active/inactive/failed/activating 及 `Result`）、`Main PID`、`Process`（`code=exited, status=1/FAILURE` 或 `code=killed, signal=KILL`）、最近日志。`Result` 常见 `exit-code`、`signal`、`timeout`、`start-limit-hit`、`oom-kill`；`inactive (dead)` 是正常停止，`failed` 必须看 `Result` 与 `journalctl -u` 第一条报错。

**journald 的落盘与限额**：`/var/log/journal` 存在时日志落二进制文件、跨重启保留，否则只写内存 `/run/log/journal`，重启即丢。日志默认上限是文件系统大小的 10%（`SystemMaxUse=`），不设上限时大日志服务会把根分区写满。另外 journald 对同一 unit 有速率限制（默认 30 秒内 10000 条），突发日志被丢弃并在日志里出现 `Suppressed ... messages`，走 stdout 的刷屏应用关键报错可能被限流吃掉——要么放宽限流，要么应用日志落滚动文件。

```bash
sudo tee /etc/systemd/journald.conf.d/99-limits.conf >/dev/null <<'EOF'
[Journal]
Storage=persistent
SystemMaxUse=2G
MaxRetentionSec=14day
EOF
sudo systemctl restart systemd-journald
journalctl --disk-usage                   # Archived and active journals take up 2.9G ...
sudo journalctl --vacuum-size=1G; sudo journalctl --vacuum-time=14d; journalctl -u order-api -p warning --since today --no-pager
```

### 7.3 cron 与 systemd timer 的定位

| 维度 | cron（cronie） | systemd timer |
|---|---|---|
| 配置 | `crontab -e`、`/etc/cron.d/`、`/etc/crontab` | `<name>.timer` + `<name>.service` 成对 |
| 环境 | 极简 `PATH=/usr/bin:/bin`，无登录环境，无 `~/.bashrc` | service 里显式写 `User=`、`Environment=`、`WorkingDirectory=` |
| 日志 | 只能自己重定向到文件，输出靠 `MAILTO` 邮寄 | 自动进 journal，`journalctl -u <name>.service` 可查 |
| 错过与并发 | 关机错过就错过（anacron 可补）；无内建互斥，需 `flock`；无资源限制 | `Persistent=true` 开机补跑；service 本身是 unit，可叠加资源限制、依赖与超时 |
| 时间精度与抖动 | 分钟级，整点尖峰 | `OnCalendar` 支持秒级，`RandomizedDelaySec` 打散 |
| 适用 | 传统、简单的用户级周期任务 | 运维定时任务，需要日志/依赖/资源限制的作业 |

```ini
# /etc/systemd/system/order-cleanup.service
[Unit]
Description=Cleanup expired order exports
[Service]
Type=oneshot
User=order
ExecStart=/opt/order-api/bin/cleanup-exports.sh

# /etc/systemd/system/order-cleanup.timer（同名 timer 自动激活同名 service）
[Timer]
OnCalendar=*-*-* 02:30:00
RandomizedDelaySec=300
Persistent=true
[Install]
WantedBy=timers.target
```

```bash
sudo systemctl daemon-reload && sudo systemctl enable --now order-cleanup.timer
systemctl list-timers --all | grep order-cleanup
# NEXT Wed 2026-11-18 02:33:14 CST / LEFT 11h left / ACTIVATES order-cleanup.service
journalctl -u order-cleanup.service -n 30 --no-pager
```

> 边界：cron 的 `%` 要写成 `\%`，`/etc/cron.d/` 的文件必须属主 root、权限 644 且多一个用户列；容器里的 cron 不是 init，容器重启任务即消失，集群周期任务用 Kubernetes CronJob 或外部调度。调度器只负责“按时拉起”，任务是否成功仍靠脚本退出码与告警判断。

## 八、常见故障排查（现场手册）

### 8.1 现象速查表

| 现象 | 原因 | 第一条检查 |
|---|---|---|
| load 高但 CPU 空闲 | D 状态 I/O 等待、磁盘/NFS 卡顿、内存回收 | `vmstat 1 5` 看 `r`/`b`/`wa`；`ps -eo stat,pid,comm \| awk '$1 ~ /^D/'` |
| load 高且 us/sy 高，或 CPU 不高但延迟抖动 | 死循环、GC、线程过多；cgroup CPU 限流 | `top -o %CPU`/`ps -eLf`；`cat /sys/fs/cgroup/.../cpu.stat` 看 `nr_throttled` |
| 内存不足、进程被杀 | 内核 OOM killer、cgroup `memory.max`、systemd-oomd | `dmesg -T \| grep -i -E 'oom\|killed process'`；`journalctl -u <svc> \| tail` 看 137 |
| `free` 很低但服务正常 | page cache 占用，可回收 | `free -h` 看 `available`；`vmstat 1` 看 `si`/`so` |
| swap 持续读写、卡顿 | 匿名内存超出物理内存 | `vmstat 1 5` 看 `si`/`so` 非零；`ps --sort=-rss` |
| 磁盘满 | 日志、journal、core dump、镜像/缓存、已删除未释放文件 | `df -hT` 找满的分区；`du -xh --max-depth=1 <dir> \| sort -rh \| head` |
| 写入报 No space left | inode 耗尽（`df -h` 有空间），或已删除但被进程占用的文件（`df` 满而 `du` 小） | `df -i`；`sudo lsof +L1` |
| 服务起不来 / 反复重启后 failed | unit 配置、端口、权限、依赖、环境变量；超过 `StartLimit` | `systemctl status <svc>`、`journalctl -u <svc> -n 50`；`systemctl reset-failed <svc>` |
| 权限不足 | 属主/属组、路径目录缺 `x`、umask、SELinux/AppArmor、只读挂载 | `namei -l <path>`；`ls -lZ`；`findmnt` |
| 端口被占用，或 `ss` 查不到占用者 | 旧进程未退出、手工 `nohup` 遗留；进程在其他 namespace/未用 sudo | `sudo ss -lntp 'sport = :8080'`；`docker ps`、`lsns` |
| 外部访问不通、本机通 | 应用只绑 `127.0.0.1`、主机防火墙、云安全组 | `ss -lntp` 看监听地址；`nft list ruleset`/`ufw status` |
| Too many open files | `LimitNOFILE` 太低或连接/文件泄漏 | `grep 'Max open files' /proc/<PID>/limits`；`ls /proc/<PID>/fd \| wc -l` |
| 大量 TIME_WAIT / 端口耗尽 | 短连接多、本机是主动关闭方 | `ss -s`；`ss -tan state time-wait \| wc -l` |
| 磁盘 I/O 高、await 大 | 日志/数据库写入过量、swap、脏页回写 | `iostat -xz 1` 看 `%util`/`await`；`iotop -o` |
| 僵尸进程 | 父进程未回收子进程 | `ps -eo stat,ppid,pid,comm \| awk '$1 ~ /^Z/'` |

### 8.2 排障顺序

先确认“是启动问题还是运行问题”：启不来就 `journalctl -u <svc>` 看 `Result` 与第一条报错，按端口 → 权限 → 配置 → 依赖排除；能跑就按“load/CPU（`vmstat` 的 `r`/`wa`/`us`/`sy`）→ 内存（`free -h`、`dmesg` 查 OOM）→ 磁盘/inode（`df -hT`、`df -i`、`lsof +L1`）→ 网络/FD（`ss -lntp`、`/proc/PID/limits`、conntrack）”逐项排除，定位到具体 PID 与资源。**一次只改一个变量**，改完立即用同一条命令复测。

### 8.3 高频故障的最小定位步骤

- **高负载**：先分“CPU 忙”还是“等 I/O”。`vmstat 1` 的 `r` 列持续大于核数而 `wa` 低 → CPU 瓶颈，`pidstat -u 1` 定位进程，`top -H` 定位线程（Java 用 `jstack` 对照线程号）。`b` 列大、`wa` 高 → 看 `iostat -xz 1` 的 `%util` 与 `await`，再看 D 状态进程，常见是磁盘写爆、NFS 挂起、内存回收/swap 抖动。load 高而 `us`/`sy` 都低、`st` 高 → 宿主机/虚拟化层争抢，查云主机监控与规格。
- **内存不足 / OOM**：`dmesg -T | grep -i -E 'oom|killed process'` 找被杀进程与当时内存概况；`journalctl -u <svc>` 看退出码 `137`/`signal=KILL`；容器看 cgroup `memory.events` 的 `oom_kill` 与 `memory.max`，对比 RSS 随时间曲线判断是 limit 太小还是泄漏。区分“被 OOM 杀”（内核/cgroup 发 SIGKILL，退出码 137）与“自己 OOM 异常”（JVM 抛 `OutOfMemoryError`，进程可能仍活着或退出码 1）。
- **磁盘或 inode 满**：`df -hT` 找满的挂载点，`df -i` 看 inode；`du -xh --max-depth=1 / | sort -rh | head` 逐层缩小（`-x` 不跨文件系统）。若 `df` 满而 `du` 加起来远小于容量，查已删除未释放：`sudo lsof +L1`，通常是日志被删但进程还握着 fd，重启该进程释放。inode 满常是会话文件、缓存小文件、邮件队列。
- **服务启动失败**：`systemctl status <svc>` 看 `Result` 与 `Process` 退出码，`journalctl -u <svc> -n 50` 看第一条错误，按“端口（`ss -lntp`）→ 权限（`namei`/`ls -l`）→ 配置（`systemd-analyze verify`）→ 依赖（`systemctl list-dependencies`）→ 环境（`EnvironmentFile`）”排查。`status=203/EXEC` 是 `ExecStart` 路径不存在或不可执行；`status=200/CHDIR` 是 `WorkingDirectory` 不存在；`Read-only file system` 是 `ProtectSystem=strict` 下漏了 `ReadWritePaths=`/`LogsDirectory=`。
- **权限不足**：`ls -l` 看属主与位，`namei -l` 看路径每一级目录的 `x`；再看只读挂载、`lsattr`、SELinux（`ls -Z`、`ausearch -m avc -ts recent`）/AppArmor（`dmesg | grep -i apparmor`）。用 `sudo -u <user> test -r/-w/-x <path>` 复现目标用户视角。
- **端口占用**：`sudo ss -lntp 'sport = :8080'` 直接给进程名与 PID；若是容器发布端口，宿主侧可能是 `docker-proxy`/`containerd`。确认身份再决定：旧版本遗留进程发 SIGTERM 优雅退出，不能直接 `kill -9` 除非确认无状态或已卡死。
- **僵尸进程**：`ps -eo stat,ppid,pid,comm | awk '$1 ~ /^Z/'` 找父进程；父进程是业务进程就修其回收逻辑或重启，父进程是 PID 1（容器内）就加 init 进程。僵尸本身不吃 CPU/内存，风险是耗尽 PID 表项。

## 九、最佳实践案例

![Linux操作系统案例执行流程](./assets/01-Linux操作系统/03-案例执行流程.svg)

### 9.1 案例背景

订单服务 `order-api`（Java 21 + Spring Boot 3.5 可执行 jar）部署在一台 Ubuntu 24.04 LTS 云主机：4 vCPU、8 GiB 内存、40 GiB 云盘，JVM 参数 `-Xms2g -Xmx2g`，以 `order` 用户（UID 1001）由 systemd 管理，Nginx 反代到 `127.0.0.1:8080`，logback 同时写 `/var/log/order-api/app.log` 并输出到 stdout（进 journal）。某次大版本发布后连续出现三件事：① 09:12 发布窗口内服务启动失败，`systemctl start order-api` 后进入 failed；② 修复启动后，14:00 午高峰响应明显变慢，p99 从约 180ms 升到 2.4s，偶发 500，但进程一直 `active`；③ 同时收到磁盘告警：根分区使用率 94%。下面完全按前文的系统模型定位，命令与预期输出均为示例数据。

### 9.2 案例实操

**第一步：启动失败——先看 systemd 给的事实，不猜。**

```bash
systemctl status order-api --no-pager | head -6; journalctl -u order-api -n 30 --no-pager | tail -6
#      Active: activating (auto-restart) (Result: exit-code) since Tue 2026-11-17 09:12:41 CST
#     Process: 2143 ExecStart=/usr/bin/java -Xms2g -Xmx2g -jar /opt/order-api/current/app.jar (code=exited, status=1/FAILURE)
# 2026-11-17 09:12:42 ERROR o.s.b.w.e.tomcat.TomcatWebServer : Tomcat started on port 8080 (http) failed
# org.springframework.boot.web.server.PortInUseException: Port 8080 is already in use
```

按网络模型先查谁占了端口，再确认 1187 的身份：

```bash
sudo ss -lntp 'sport = :8080'
# LISTEN 0      100           *:8080            *:*     users:(("java",pid=1187,fd=31))
ps -o pid,ppid,user,lstart,cmd -p 1187; systemctl status 1187 --no-pager | head -1
#   PID  PPID USER  STARTED                     CMD
#  1187     1 root  Mon Nov 16 22:04:13 2026   java -jar /opt/order-api/releases/1.4.1/app.jar
# ● session-12.scope - Session 12 of User root
```

结论：旧版本是昨晚有人手工 `nohup java ... &` 起在 root 下的，父进程已退出被 PID 1 收养，但不受 `order-api.service` 管理——`systemctl stop order-api` 管不到它，新进程绑不上 8080。处理：`sudo kill -TERM 1187`，等 3 秒 `sudo ss -lntp 'sport = :8080'` 确认无输出（端口已释放）。

**第二步：再次启动失败——权限问题沿路径逐级看。**

```bash
sudo systemctl start order-api; sleep 5; journalctl -u order-api -n 15 --no-pager
# java.lang.IllegalStateException: Cannot open log file /var/log/order-api/app.log
# Caused by: java.nio.file.AccessDeniedException: /var/log/order-api/app.log
namei -l /var/log/order-api/app.log; ls -ld /var/log/order-api
# drwxr-xr-x root  root  /var/log/order-api     ← 重建目录时用了 root，755 对 order 无写权限
```

结论：发布脚本清理日志目录后以 root 重建，属主变成 `root:root 755`，`order` 用户无写权限。治标是修属主，治本是写进 unit 让 systemd 创建并管理日志目录：

```bash
sudo install -d -o order -g order -m 0750 /var/log/order-api
sudo -u order test -w /var/log/order-api/app.log && echo writable   # writable
# unit 增加 LogsDirectory=order-api、LogsDirectoryMode=0750 后：
sudo systemctl daemon-reload && sudo systemctl start order-api && systemctl is-active order-api   # active
PID=$(systemctl show -p MainPID --value order-api); echo "$PID"; sudo ss -lntp 'sport = :8080'
# 2381
# LISTEN 0 4096 *:8080 *:* users:(("java",pid=2381,fd=42))
```

**第三步：运行中变慢——进程活着，先查 FD 软限制。**

14:05 告警：p99 延迟 2.4 秒、少量 500。服务仍是 active，先看日志与 `/proc`：

```bash
journalctl -u order-api --since "14:00" --no-pager | grep -i -m 1 "too many open files"
# ... java.net.SocketException: Too many open files
sudo grep 'Max open files' /proc/$PID/limits; sudo ls /proc/$PID/fd | wc -l
# Max open files            1024                 524288               files；已打开 1019（逼近 1024 软限制）
sudo ls -l /proc/$PID/fd | awk '{print $NF}' | sed 's/\[.*//' | sort | uniq -c | sort -rn | head -3
#     812 socket / 126 /opt/order-api/current/app.jar / 41 /var/log/order-api/app.log
```

结论：unit 没配 `LimitNOFILE`，服务继承 systemd 默认 soft 1024；新版本连接池与下游连接激增，fd 占满 1019/1024，新连接无法 accept 或建立，请求排队超时。用 drop-in 放宽（soft 提到 65535，hard 保留 524288）：

```bash
sudo systemctl edit order-api      # 写入：[Service] 换行 LimitNOFILE=65535:524288
sudo systemctl daemon-reload && sudo systemctl restart order-api
sudo grep 'Max open files' /proc/$(systemctl show -p MainPID --value order-api)/limits
# Max open files            65535                524288               files
```

**第四步：仍慢——资源四件套定位到磁盘 I/O 与内存紧张。**

FD 放开后延迟回落到 600ms，但高峰仍超过 1 秒。按 CPU/内存/磁盘/网络顺序看：

```bash
uptime; nproc                                # 4 核机器 load average: 11.42, 9.86, 7.31
vmstat 1 3
# procs -----------memory---------- ---swap-- -----io---- -system-- ------cpu-----
#  r  b   swpd   free   buff  cache   si   so    bi    bo   in   cs us sy id wa st
#  5  2 1258296 182340 41256 1612340  128 2048    84  6240 1820 4210 22  6 56 16  0
ps -eo pid,user,stat,rss,pcpu,comm --sort=-rss | head -2
#   PID USER  STAT    RSS %CPU COMMAND
#  2381 order Sl  5218404 212 java
sudo grep -E 'VmRSS|VmSwap|Threads' /proc/$PID/status   # VmRSS: 5218404 kB；VmSwap: 1048576 kB；Threads: 412
free -h                                      # Mem 7.7Gi 总 / 5.6Gi 已用 / 178Mi 空闲 / 1.9Gi buff/cache / 1.1Gi available；Swap 2.0Gi 中 1.2Gi 已用
df -hT /var; sudo du -xh --max-depth=1 /var/log 2>/dev/null | sort -rh | head -3; journalctl --disk-usage
# /dev/nvme0n1p1 ext4   38G   34G  2.4G  94% /
# 3.4G /var/log/order-api；2.9G /var/log/journal；journal 2.9G（Archived and active journals ...）
sudo ls -lh /var/log/order-api/app.log      # -rw-r--r-- 1 order order 3.2G Nov 17 14:21 app.log
```

结论分两层，全部对得上（FD 只是症状放大项，日志与内存治理才是根本）：

1. **日志双写且无限额**：新版本把 root logger 调成 DEBUG，请求日志暴涨，logback 未配滚动，`app.log` 单文件 3.2G；stdout 进 journal，journal 无上限涨到 2.9G。写盘把 `bo` 拉高、`wa` 到 16%，根分区 94%，脏页回写挤占磁盘 I/O。
2. **内存紧张与换页**：`RSS 5.2G` 远超 `-Xmx2g`，多出的部分是 412 个线程栈、Metaspace、DirectByteBuffer 与 glibc arena；叠加 page cache 与脏页后内存不足，1.2G 被换到 swap，`si/so` 非零进一步放大延迟。本次未触发内核 OOM（`dmesg -T | grep -i 'killed process'` 为空），但已处在悬崖边。

修复（应用配置 + 系统配置，各改一处、逐项验证）：

```ini
# /etc/systemd/system/order-api.service.d/override.conf（systemctl edit 生成）
[Service]
LimitNOFILE=65535:524288
MemoryHigh=5G
MemoryMax=6G
Restart=on-failure
RestartSec=5
TimeoutStopSec=30
```

```ini
# /etc/order-api/order-api.env（属于原 unit 的 EnvironmentFile，改完 restart）
JAVA_OPTS="-Xms2g -Xmx2g -XX:MaxDirectMemorySize=512m -XX:MaxMetaspaceSize=512m"
```

```bash
sudo tee /etc/systemd/journald.conf.d/99-limits.conf >/dev/null <<'EOF'
[Journal]
SystemMaxUse=2G
MaxRetentionSec=14day
EOF
sudo systemctl restart systemd-journald; sudo journalctl --vacuum-size=1G
sudo systemctl daemon-reload && sudo systemctl restart order-api
```

应用侧同步修改（不展开配置源码）：logback root 级别改回 INFO，滚动策略设为单文件 100MB、保留 14 天、总量上限 2G；Tomcat 线程池上限收敛到 200，避免 412 线程再涨；日志只保留“文件 + journal 摘要”或仅输出 stdout 由 journald 管理，避免同一份日志双写两份。

**第五步：验证。**

```bash
PID=$(systemctl show -p MainPID --value order-api)
sudo grep 'Max open files' /proc/$PID/limits; sudo ls /proc/$PID/fd | wc -l
# Max open files            65535                524288               files；已用 fd 214
curl -s -o /dev/null -w 'code=%{http_code} time=%{time_total}s\n' http://127.0.0.1:8080/actuator/health   # code=200 time=0.021s
vmstat 1 3
#  r  b   swpd   free   buff  cache   si   so    bi    bo   in   cs us sy id wa st
#  1  0  10240 1210448 42312 2431000    0    0    12   420 1180 1620 18  4 76  2  0
uptime; df -hT /var | tail -1; journalctl --disk-usage
# load average: 2.10, 2.42, 3.05；/dev/nvme0n1p1 ext4 38G 19G 18G 51% /；journals take up 1.0G
systemctl show -p ActiveState -p SubState -p Result -p NRestarts order-api
# ActiveState=active  SubState=running  Result=success  NRestarts=0
```

### 9.3 案例结果

| 指标 | 故障时 | 修复后（次日同一高峰） |
|---|---|---|
| 服务状态 | activating / failed 反复 | active (running)，无异常重启 |
| 健康检查耗时 | p99 2.4s，偶发 500 | p99 0.14s，5xx 为 0 |
| load average（4 核） | 11.42 | 2.10 |
| 进程 FD 上限 / 已用 | 1024 / 1019 | 65535 / 214 |
| 根分区使用率 | 94% | 51% |
| journal 占用 | 2.9G | 1.0G（配置上限 2G） |
| swap 使用与换页 | 1.2Gi，`si/so` 持续非零 | 10Mi，`si/so` 为 0 |

复盘要点：

- 两次启动失败分别是“systemd 之外的遗留进程占端口”和“目录属主/权限链不对”，都不是靠重启解决的；`ss -lntp` 找到 systemd 管不到的旧进程、`namei -l` 逐级找到 root 属主的目录，是这两类问题的固定动作。
- 变慢是三个原因叠加：FD 软限制、日志暴涨打满磁盘 I/O、内存紧张触发换页。只看 `top` 的 CPU 百分比会漏掉 `wa` 与 `si/so`；`vmstat` 一行同时给出运行队列、换页、块 I/O 与 CPU 分解，是高负载排查的第一条命令。每个修复动作后都用同一组命令复测（`systemctl status`、`/proc/PID/limits`、`ss -lntp`、`curl -w`、`vmstat`、`df -hT`、`journalctl --disk-usage`），确保结论有输出支撑，而不是“应该好了”。
- 加固固化进模板：所有 Java 服务 unit 默认带 `LimitNOFILE=65535:524288`、`LogsDirectory=`、`MemoryHigh/MemoryMax`、`TimeoutStopSec` 与 `Restart=on-failure`；`limits.conf` 对 systemd 服务无效，不要再往那里写 `nofile`；journald 统一配 `SystemMaxUse`；禁止在生产机用 `nohup` 手工启动服务，发布只走 systemd。
