---
title: "Linux核心命令"
category: "07-运维"
---

# Linux核心命令

> 这篇只讲日常运维真正会反复用到的 Linux 命令：命令行基础、文件与目录、文本处理、用户权限、进程与资源、磁盘与文件系统、服务日志与定时任务、网络排障、包管理，最后落到排障现场手册和一个从应用日志出发的慢请求定位案例。
>
> 学完能独立完成日常巡检与故障定位：用 man/tldr 查清命令行为，安全地做文件操作与日志分析，用 ps/ss/df/journalctl/systemctl 按现象定位进程、端口、磁盘、网络与服务问题，并清楚哪些命令在生产环境不能直接敲。

## 一、命令行基础

![Linux核心命令技术全景](./assets/02-Linux核心命令/01-技术全景.svg)

### 1.1 核心判断与执行模型

**核心判断**：Linux 命令是单一职责的小程序，运维效率不取决于背下多少参数，而取决于三件事——查得到（`man`/`--help`/`tldr`）、接得起来（管道与重定向）、判得清结果（退出码）。每条带写入、终止或删除动作的命令执行前，先用只读命令确认对象。命令经过四步：Shell 分词并展开变量与通配符 → 建立管道与重定向 → 执行 → 返回 0–255 的退出码；后文的排障流程与排障现场手册都按这个模型展开。

> 版本基线（2026-11）：Ubuntu 24.04/26.04 LTS（GNU coreutils 9.4+、Bash 5.2、util-linux 2.39+、iproute2 6.x、systemd 255+、curl 8.x、jq 1.7），Rocky Linux 9/10（coreutils 8.32+/9.x、Bash 5.1+、systemd 252+、dnf5 在 Rocky 10 成为默认）。两系差异集中在包管理（apt/dnf）、journal 默认存储和 SELinux（Rocky 默认 Enforcing，Ubuntu 默认未启用）。

> 边界：本文只收最常用命令与参数，不做参数全集；`--help` 输出的是当前机器版本的参数，比笔记更准。删除、改权限、杀进程先在测试机验证；同名命令在 GNU 与 BusyBox 上参数可能不同，脚本用 `command -v` 确认。

### 1.2 帮助体系：man / --help / tldr

| 命令 | 用途 | 最常用参数 | 示例 |
|---|---|---|---|
| `man` | 完整手册页；节号 1 用户命令、5 配置格式、8 管理命令 | `-k` 关键词搜索、节号 | `man 5 crontab`、`man 8 mount` |
| `--help` | 参数摘要 | 多数命令等价 `-h` | `ss --help` |
| `tldr` | 社区维护的常用示例 | `-u` 更新缓存 | `tldr tar` |

`tldr` 需另装（如 `sudo apt install tldr` / `sudo dnf install tldr`，部分仓库包名为 `tealdeer`）。`man -k "^ip-"` 可按名称搜索手册页，`curl --help all` 才会列出 curl 全部参数。

### 1.3 管道、重定向与退出码

| 写法 | 含义 | 注意点 |
|---|---|---|
| `cmd > file` / `cmd >> file` | 标准输出覆盖 / 追加 | `>` 会先清空文件 |
| `cmd 2> err.log` | 标准错误写文件 | 文件描述符 2 是 stderr |
| `cmd > out.log 2>&1` | stdout 与 stderr 合并写入 | 顺序不能反：`2>&1 > out.log` 会把错误留在终端 |
| `cmd1 \| cmd2` | 管道 | 默认退出码只看最后一个命令 |
| `cmd \| tee file` | 输出到屏幕并写文件 | `-a` 追加 |

```bash
/opt/order/deploy.sh > /var/log/order/deploy.log 2>&1   # 正确：错误一起进日志
find /etc -name "*.conf" 2>/dev/null | head             # 丢弃权限报错
```

退出码 `$?`：0 成功；1 一般错误（如 `grep` 未匹配）；2 用法错误；126 不可执行；127 命令不存在；128+N 被信号 N 终止（130 Ctrl-C、137 `kill -9`、143 `kill -15`）；255 `ssh` 连接失败。管道返回最后一环的退出码，脚本加 `set -o pipefail`；`&&` 前者成功才执行后者，`||` 前者失败才执行后者。例如 `systemctl is-active nginx; echo "exit=$?"` 输出 `active` 与 `exit=0`，而 `grep -q "ERROR" app.log; echo "exit=$?"` 在未匹配时得到 `exit=1`——这是有效结果，不是命令执行失败。

### 1.4 环境变量、sudo 与 xargs

| 命令 | 用途 | 最常用参数 | 示例 |
|---|---|---|---|
| `env` / `printenv` | 查看环境变量 | `-i` 清空、`-u` 删除 | `env \| grep -i proxy` |
| `export` / `VAR=值 cmd` | 设置变量 / 只对本次命令生效 | 无 | `JAVA_OPTS="-Xmx2g" ./start.sh` |
| `sudo` | 以他人身份执行 | `-i` 登录 shell、`-u` 指定用户、`-l` 列权限、`-E` 保留环境、`-k` 清缓存 | `sudo -u postgres psql -c '\l'` |
| `visudo` | 安全编辑 sudoers | `-f` 指定文件、`-c` 只检查语法 | `sudo visudo -f /etc/sudoers.d/ops` |
| `xargs` | 把 stdin 拼成命令参数 | `-0` NUL 分隔、`-r` 空输入不执行、`-n` 每次几个、`-P` 并发、`-I` 占位替换 | `find ... -print0 \| xargs -0 -r rm -v` |

systemd 服务只认 unit 里的 `Environment=`/`EnvironmentFile=`，不读 `~/.bashrc`；“手工跑正常、服务跑报错”先比这两套环境。

```bash
sudo echo "x" > /etc/issue                          # 错：重定向由当前 shell 执行，报 Permission denied
echo "x" | sudo tee /etc/issue > /dev/null          # 对：让 sudo 执行 tee
find /var/log/order -name "*.gz" -mtime +30 -print0 | xargs -0 -r ls -lh      # 预演
find /var/log/order -name "*.gz" -mtime +30 -print0 | xargs -0 -r rm -v       # 实际删除
find /data/import -name "*.csv" -print0 | xargs -0 -r -n 1 -P 4 gzip          # 4 并发压缩
```

### 1.5 通配符与安全边界

`*` 任意字符（不匹配 `.` 开头文件）、`?` 单字符、`[0-9]` 范围、`[!0-9]` 取反、`{a,b}` 花括号展开（先于通配符）、`**` 递归（需 `shopt -s globstar`）。通配符由 Shell 先展开，于是：`rm -rf /data/app/*` 不删隐藏文件；未加引号的变量会再次分词与通配（`dir="/data/a b"; rm -rf $dir` 拆成两个路径）；文件太多会报 `Argument list too long`，改用 `find ... -print0 | xargs -0` 或 `find -delete`。

**核心判断**：`rm -rf` 的危险在于目标可能为空、为 `/` 或拼错。删除前先 `ls`/`find` 打印清单；变量用 `${VAR:?}` 防空；路径末尾不多加斜杠（`"$DIR/"` 在 `DIR` 为空时就是 `/`）。

```bash
TARGET=/data/build-cache
test -d "$TARGET" && find "$TARGET" -maxdepth 2 | head
rm -rf -- "${TARGET:?TARGET is empty}"    # 变量为空直接报错，不执行
rm -- -weird-file.txt                      # 文件名以 - 开头时用 -- 结束选项
```

## 二、文件与目录

### 2.1 定位与浏览：pwd / cd / ls / stat / file

| 命令 | 用途 | 最常用参数 | 示例 |
|---|---|---|---|
| `pwd` / `cd` | 当前目录 / 切换 | `pwd -P` 解析链接；`cd -` 回上一次、`~` 家、`..` 上级 | `cd /var/log/order && cd -` |
| `ls` | 列目录 | `-l` 长格式、`-a` 含隐藏、`-h` 人类可读、`-t` 按时间、`-S` 按大小、`-d` 目录本身、`-i` inode | `ls -laht /var/log/order` |
| `stat` | 元数据：权限、大小、inode、时间 | `-c` 自定义格式 | `stat -c '%A %U:%G %s %i %n' /etc/nginx/nginx.conf` |
| `file` | 真实文件类型（gzip、文本、ELF 等） | `-i` MIME、`-L` 跟随链接 | `file /data/backup/orders-2026-11-30.sql.gz` |

```bash
ls -lah /data/backup/orders-2026-11-23.dump
# -rw-r----- 1 postgres postgres 30G Nov 23 02:14 /data/backup/orders-2026-11-23.dump
stat -c '%A %U:%G %s %n' /etc/nginx/nginx.conf
# -rw-r--r-- root:root 1447 /etc/nginx/nginx.conf
```

脚本不要解析 `ls` 输出（文件名含空格、换行会错），改用 `find -print0`、`stat -c` 或通配符。

### 2.2 创建、复制、移动与删除：mkdir / touch / cp / mv / rm

| 命令 | 用途 | 最常用参数 | 示例 |
|---|---|---|---|
| `mkdir` | 建目录 | `-p` 递归、`-m` 权限 | `sudo mkdir -p -m 750 /data/app/releases` |
| `touch` | 建空文件或更新时间戳 | `-d` 指定时间 | `touch /tmp/health.ok` |
| `cp` | 复制 | `-a` 归档保留权限时间、`-r` 递归、`-u` 只复制更新、`-i` 覆盖询问 | `cp -a /etc/nginx /etc/nginx.$(date +%F).bak` |
| `mv` | 移动或重命名 | `-i`、`-u`、`-v` | `mv app.conf.new app.conf` |
| `rm` | 删除，不可恢复 | `-i` 逐个确认、`-I` 批量/递归确认一次、`-r` 递归、`-f` 强制、`--preserve-root` 默认开 | `rm -i -- *.tmp` |

`mv` 同文件系统内只改目录项、原子；跨文件系统（如 `/tmp` 到 `/data`）退化为复制再删除，原 inode 改变，移动被进程打开的大文件会慢且占用双倍空间。

> 边界：`rm` 没有回收站。`rm -rf /` 会被 `--preserve-root` 拦截，但 `rm -rf /*`、变量拼错、参数间多一个空格的 `rm -rf /data/app /` 都不受保护。root 建议 `alias rm='rm -I --preserve-root'`，批量删除先用 `find -print` 预演再 `-delete`。

### 2.3 链接与查找：ln / find / locate

| 命令 | 用途 | 最常用参数 | 示例 |
|---|---|---|---|
| `ln -s` | 符号链接 | `-f` 覆盖、`-n` 把目录链接当普通文件（更新 current 必带）、`-v` | `sudo ln -sfn /data/app/releases/20261130 /data/app/current` |
| `ln` | 硬链接，同 inode 的另一个名字，不能跨文件系统或指向目录 | 无 | `ln app.jar app.jar.bak` |
| `find` | 按条件遍历目录树 | `-name`/`-iname`、`-type f/d`、`-size +200M`、`-mtime +7`、`-mmin -30`、`-perm -4000`、`-user`、`-maxdepth`、`-xdev`、`-exec ... {} +`、`-delete` | 见下 |
| `locate` | 查预建索引，快但可能过期 | `-i` 忽略大小写、`sudo updatedb` 更新 | `locate -i order-api` |

```bash
find /var -xdev -type f -size +200M -exec ls -lh {} + | awk '{print $5, $9}'   # 大文件
find /etc -type f -mmin -60 -ls                                                # 1 小时内改动
find / -xdev -type f -perm -4000 -ls                                           # SUID 审计

find /data/spool -type f -name "*.tmp" -mtime +7 -print | head -20             # 预演
find /data/spool -type f -name "*.tmp" -mtime +7 -delete                       # 确认后删除
```

`-delete` 隐含 `-depth`，必须放表达式最后；`-exec ... {} +` 批量传参比 `\;` 每条起一个进程快得多。`locate` 需 `plocate`/`mlocate` 包，新建文件要 `sudo updatedb` 后才查得到。

### 2.4 归档与同步：tar / gzip / zip / rsync

| 命令 | 用途 | 最常用参数 | 示例 |
|---|---|---|---|
| `tar` | 打包/解包 | `-c` 创建、`-x` 解包、`-t` 列表、`-z` gzip、`-f` 文件、`-C` 切目录、`--exclude` | `tar -czf app.tar.gz -C /opt app` |
| `gzip` / `gunzip` | 单文件压缩 | `-k` 保留原文件、`-d` 解压 | `gzip -k access.log.1` |
| `zip` / `unzip` | 跨平台 zip | zip 用 `-r`；unzip 用 `-l` 列表、`-d` 目录、`-o` 覆盖 | `zip -r release.zip dist` |
| `rsync` | 增量同步，本地或远程 | `-a` 归档、`-v`、`-z` 压缩、`-n` 演练、`--delete`、`--exclude`、`--partial`、`--bwlimit`、`-e ssh` | `rsync -avn --delete src/ dst/` |

```bash
tar -czf /data/backup/order-conf-20261130.tar.gz -C /opt/order config   # 用 -C 避免归档内出现绝对路径（-tzf 可只列内容）
tar -xzf /data/backup/order-conf-20261130.tar.gz -C /tmp/restore        # 解包到指定目录
rsync -avn --delete /data/app/ /backup/app/                             # 演练：源末尾带 / 表示同步目录内容
rsync -avz --partial --bwlimit=20M -e ssh /data/app/ backup@10.0.0.8:/backup/app/
```

> 边界：rsync 的 `--delete` 会删除目标端所有源端没有的文件，源路径写错或挂载丢失会把备份清空，必须先 `-n` 演练并核对文件数；`tar` 默认不保留 ACL/SELinux 上下文，`zip` 不保留 Linux 权限位，整机迁移用 `rsync -aHAX` 或 `tar --acls --xattrs --selinux`。

## 三、查看与处理文本

### 3.1 查看、统计与截取：cat / less / head / tail / wc / sort / uniq / cut / tr / tee

| 命令 | 用途 | 最常用参数 | 示例 |
|---|---|---|---|
| `cat` | 输出整个文件 | `-n` 行号、`-A` 显示不可见字符 | `cat -n /etc/hosts` |
| `less` | 分页看大文件，`/` 搜索、`F` 跟踪、`q` 退出 | `+F` 直接跟踪（Ctrl-C 退出跟踪）、`-N`、`-S` | `less +F /var/log/order/app.log` |
| `head` / `tail` | 头 / 尾 N 行 | `-n` 行数；`tail -f` 跟踪、`tail -F` 应对轮转重建 | `tail -n 100 -F /var/log/order/app.log` |
| `wc` | 统计行、词、字节 | `-l` 行、`-w` 词、`-c` 字节 | `wc -l access.log` |
| `sort` | 排序 | `-n` 数值、`-h` 带单位、`-r` 倒序、`-k` 列、`-t` 分隔符、`-u` 去重 | `sort -t: -k3 -n /etc/passwd` |
| `uniq` | 去重/计数，输入必须已排序 | `-c` 计数、`-d` 只看重复 | `... \| sort \| uniq -c \| sort -rn` |
| `cut` | 按列截取 | `-d` 分隔符、`-f` 字段、`-c` 字符 | `cut -d: -f1,3 /etc/passwd` |
| `tr` | 字符替换/删除/压缩 | `-d` 删除、`-s` 压缩连续重复 | `tr -d '\r' < deploy.sh > deploy.sh.unix` |
| `tee` | 屏幕输出并写文件 | `-a` 追加 | `... \| tee -a /tmp/audit.log` |

`tail -f` 跟着文件描述符，logrotate 改名重建后不再更新；`tail -F` 等于 `--follow=name --retry`，会重新打开新文件。`uniq` 只比较相邻行，必须先 `sort`。`cut -d' '` 遇到连续空格会列错位，空白对齐的日志改用 `awk`。`cat file | grep x` 多余，直接 `grep x file`。

```bash
printf '%s\n' 502 200 404 200 502 200 500 | sort | uniq -c | sort -rn
#       3 200
#       2 502
#       1 404
#       1 500
```

### 3.2 搜索：grep

`grep` 常用参数：`-r` 递归目录（`-R` 跟随符号链接）、`-i` 忽略大小写、`-n` 行号、`-v` 反向匹配、`-E` 扩展正则、`-F` 字面量匹配、`-c` 只输出匹配行数、`-o` 只输出匹配部分、`-A/-B/-C N` 输出后/前/前后 N 行上下文、`-m N` 匹配 N 行后停止、`-l` 只输出文件名、`-q` 静默并用退出码表示结果、`--include` 限定文件模式、`--exclude-dir` 排除目录。

```bash
grep -rnI --exclude-dir=".git" --exclude="*.bak" "proxy_pass" /etc/nginx
# /etc/nginx/sites-enabled/order.conf:12:        proxy_pass http://127.0.0.1:8080;
grep -cE '" 5[0-9]{2} [0-9]+ ' /var/log/nginx/order.access.log    # 5xx 行数
zgrep "10:15:0" /var/log/nginx/order.access.log.2.gz | head        # 压缩日志直接搜
grep -A 3 -B 3 "Out of memory" /var/log/messages | tail -20        # 看报错上下文
```

退出码：0 有匹配、1 无匹配、2 出错；脚本用 `if grep -q ...; then`。`-I` 忽略二进制文件。GB 级日志先按时间用 `tail -n` 或 `journalctl --since` 缩小范围，再 grep。

### 3.3 流编辑：sed 与 awk

`sed` 按行替换、删除、打印；`awk` 按字段过滤、计算、聚合。常用参数：`sed -n`（不自动打印）、`-i`（原地修改）、`-E`（扩展正则）；`awk -F` 分隔符、`-v` 传变量、`BEGIN/END`。

```bash
sed -n '1,3p' /etc/nginx/nginx.conf                       # 打印第 1-3 行 → user www-data; / worker_processes auto; ...
sed -i.bak 's/10.0.0.12:8080/10.0.0.21:8080/g' /etc/nginx/conf.d/order.conf   # 原地替换并留 .bak
printf 'alice 92\nguest 0\nroot 0\nbob 85\n' > /tmp/scores.txt
awk '$2 >= 80 {print $1}' /tmp/scores.txt                # alice / bob
awk '{sum += $2; n++} END {printf "avg=%.1f count=%d\n", sum / n, n}' /tmp/scores.txt
# avg=44.2 count=4
```

> 边界：`sed -i` 在 GNU 与 macOS/BSD 上参数不同（macOS 要写 `sed -i ''`）；`-i` 不带后缀无法恢复，生产改配置前先 `cp -a file file.bak`，改后先 `nginx -t` 校验再 reload。awk 内置变量：`$0` 整行、`$1`…`$NF` 字段、`NF` 字段数、`NR` 行号；`-v t=1 '$11 > t'` 可传阈值。

### 3.4 JSON 与日志分析管道：jq + grep/awk/sort/uniq

`jq` 是命令行 JSON 标准解析器（`sudo apt install jq` / `sudo dnf install jq`）。常用：`.` 格式化、`-r` 去引号、`-c` 单行、`-e` 用退出码判断、`--arg k v` 传变量、`.[]` 遍历、`select()` 过滤、`@tsv` 转表格。

```bash
# 假设 /tmp/orders.json = {"total":2,"items":[{"id":1001,"status":"PAID","latencyMs":120},{"id":1002,"status":"PENDING","latencyMs":860}]}
jq -r '.items[] | [.id, .status, .latencyMs] | @tsv' /tmp/orders.json
# 1001	PAID	120
# 1002	PENDING	860
jq -e '.total > 0' /tmp/orders.json > /dev/null; echo "exit=$?"    # exit=0
grep '"level":"ERROR"' /var/log/order/app.json.log | jq -r '[.ts, .logger, .msg] | @tsv' | tail -5
```

以下管道使用同一份 nginx access log（combined 格式末尾加 `$request_time`）：`$1` 客户端 IP、`$4` 时间（含 `[`）、`$7` 请求路径、`$9` 状态码、`$10` 响应字节、`$11` 耗时秒。一行样例：`203.0.113.24 - - [30/Nov/2026:10:15:03 +0800] "GET /api/orders?page=2 HTTP/1.1" 504 167 3.012`。

```bash
awk '$9 >= 500 {print substr($4, 2, 17)}' access.log | sort | uniq -c      # 每分钟 5xx 次数（10:15 起）
awk '$11 > 2 {printf "%.3fs %s %s %s\n", $11, $9, $1, $7}' access.log | sort -rn | head -5   # 最慢请求
# 3.012s 504 203.0.113.24 /api/orders?page=2
awk '$9 >= 500 {print $7}' access.log | sort | uniq -c | sort -rn | head -5   # 5xx 集中在哪些接口
awk '{print $1}' access.log | sort | uniq -c | sort -rn | head -10            # 访问量 Top 10 IP
awk '{mb[$1] += $10 / 1048576} END {for (ip in mb) printf "%.1f MB %s\n", mb[ip], ip}' access.log | sort -rn | head -5   # 按 IP 统计流量
```

## 四、用户、组与权限

### 4.1 身份与账号：id / whoami / useradd / usermod / passwd / groupadd

| 命令 | 用途 | 最常用参数 | 示例 |
|---|---|---|---|
| `id` / `whoami` / `who` | 查 UID、GID、附加组 / 当前用户 / 在线用户 | `id -un`、`id -Gn` | `id deploy` |
| `useradd` | 新建用户 | `-m` 建家目录、`-s` 登录 shell、`-G` 附加组、`-u` UID | `sudo useradd -m -s /bin/bash -G apps deploy` |
| `usermod` | 修改用户 | `-aG` 追加组（`-a` 不能省）、`-L`/`-U` 锁定/解锁、`-s` | `sudo usermod -aG apps deploy` |
| `passwd` | 设密码/锁定 | `-l` 锁、`-u` 解锁、`-S` 状态 | `sudo passwd deploy` |
| `groupadd` / `gpasswd` | 新建组 / 管理成员 | gpasswd `-a` 加、`-d` 删 | `sudo gpasswd -a deploy apps` |
| `userdel` | 删除用户 | `-r` 同时删家目录，不可恢复 | `sudo userdel -r olduser` |

```bash
id deploy
# uid=1001(deploy) gid=1001(deploy) groups=1001(deploy),998(apps),27(sudo)
sudo usermod -aG sudo deploy     # Ubuntu 管理员组是 sudo，Rocky 是 wheel
sudo -l -U deploy                # 查该用户被允许的 sudo 命令
```

`usermod -G apps deploy` 少了 `-a` 会把附加组替换成只剩 `apps`，可能顺带丢掉 `sudo` 组。组变更要重新登录或重启进程才生效。

### 4.2 权限模型：chmod / chown / chgrp / umask

`ls -l` 首列 10 位：类型（`-` 文件、`d` 目录、`l` 链接）+ 属主/属组/其他人三组 `rwx`。对文件：`r` 读内容、`w` 改内容、`x` 执行；对目录：`r` 列目录、`w` 在目录内增删改名文件、`x` 进入目录（路径上每级目录都要 `x`）。数字权限 `r=4 w=2 x=1`：`755`=`rwxr-xr-x`、`640`=`rw-r-----`、`600`=`rw-------`；四位首位是特殊位：SUID `4`（执行时以属主身份，如 `/usr/bin/passwd`）、SGID `2`（目录内新文件继承属组）、Sticky `1`（目录内文件只有属主可删，如 `/tmp` 的 `1777`）。

| 命令 | 用途 | 最常用参数 | 示例 |
|---|---|---|---|
| `chmod` | 改权限，数字整体设、符号增减 | `-R` 递归、`X` 只给目录和已有执行位加 `x`、`u/g/o/a`、`+/-/=` | `chmod 750 /data/app`、`chmod u+x,g-w app.sh` |
| `chown` | 改属主与属组 | `-R`、`user:group`、`--reference` | `sudo chown -R deploy:www-data /var/www/order/storage` |
| `chgrp` | 只改属组 | `-R` | `sudo chgrp -R apps /data/app/shared` |
| `umask` | 新建文件/目录的权限掩码 | `-S` 符号显示 | `umask 027` → 文件 640、目录 750 |
| `getfacl` / `setfacl` | 给单个用户额外授权，替代 777 | `setfacl -R -m u:audit:rX`、`-x` 删除 | `sudo setfacl -R -m u:audit:rX /var/log/order` |

`umask` 是从默认上限里减掉的位：文件上限 `666`、目录上限 `777`，`022` 得 `644`/`755`，`027` 得 `640`/`750`；默认值因发行版而异（Ubuntu 用户私有组常见 `002`，root 与多数 RHEL 系统 `022`），以 `umask` 实际输出为准。

```bash
chmod 600 ~/.ssh/id_ed25519            # 私钥只允许自己读写
chmod 2775 /data/app/upload            # SGID：新文件自动继承 apps 属组
chmod 664 /etc/nginx/conf.d/order.conf && chmod g-w,o-r /etc/nginx/conf.d/order.conf   # 符号写法：属组去写、其他人去读，结果 640
```

### 4.3 su、sudo 与权限反例

`su - deploy` 切换用户并加载登录环境（`-` 不能省，否则保留原目录和环境变量）；`sudo -i` 以 root 登录 shell 操作；`sudo -u postgres -H` 以指定用户执行单条命令（`-H` 让 `HOME` 指向目标用户家目录）；`sudo -l` 查权限、`sudo -k` 清缓存。sudo 规则写在 `/etc/sudoers` 与 `/etc/sudoers.d/*`，只用 `visudo -f` 编辑，保存时自动语法检查，按“命令白名单”授权。

> 边界：禁止把这些带进生产：`chmod -R 777`（所有人可读可写可执行，Web 目录可被上传 webshell，且再也分不清可执行与上传文件）、`chmod -R 777 /var/www`、`chown -R root:root /var/www` 后用 777 补救、给脚本加 SUID（解释器会忽略 SUID，且引入提权面）。

```bash
chmod -R 777 /var/www/order                      # 反例：破坏最小权限与可审计性
sudo chown -R deploy:www-data /var/www/order     # 正例：目录 755、文件 644、归属明确
sudo find /var/www/order -type d -exec chmod 755 {} +
sudo find /var/www/order -type f -exec chmod 644 {} +
namei -l /var/www/order/storage/2026/order.png   # 逐级列出每级目录权限，缺 x 的那一级就是 Permission denied 的来源
```

Rocky 上权限正确仍 denied 时看 SELinux：`getenforce`、`ls -Z <路径>`，修复上下文用 `restorecon -Rv <路径>`，不要 `setenforce 0` 了事。

## 五、进程与系统资源

### 5.1 查看进程：ps / top / htop / pgrep

| 命令 | 用途 | 最常用参数 | 示例 |
|---|---|---|---|
| `ps` | 进程快照 | `aux`、`-ef`、`-eo` 自定义列、`--sort`、`-p` PID、`-L` 线程 | `ps -eo pid,user,%cpu,%mem,rss,etime,stat,args --sort=-%cpu` |
| `top` / `htop` | 实时资源视图 | top：`-b -n 1` 批处理、`-o %CPU`；交互 `P` CPU、`M` 内存、`1` 每核、`c` 命令行、`H` 线程、`k` 杀进程；htop：`F5` 树、`F6` 排序、`F9` 信号、`u` 用户 | `top -b -n 1 -o %CPU \| head -15` |
| `pgrep` | 按名称/命令行找 PID | `-a` 显示完整命令、`-f` 匹配完整命令行、`-u` 用户、`-c` 计数 | `pgrep -af "order-api"` |

ps 的 `STAT`：`R` 运行、`S` 可中断睡眠、`D` 不可中断睡眠（等 IO）、`Z` 僵尸、`T` 暂停；后缀 `s` 会话首进程、`l` 多线程、`+` 前台进程组。

```bash
ps -eo pid,user,%cpu,%mem,rss,etime,stat,args --sort=-%cpu | head -3
#     PID USER     %CPU %MEM    RSS     ELAPSED STAT COMMAND
#    1823 order    62.4  6.1 1002340    02:24:10 Ssl  java -jar /opt/order/order-api.jar
#    1388 postgres  4.2  9.1 1462100   12-02:11:40 Ss   postgres: checkpointer
```

`load average` 高于 `nproc` 说明有排队；`top` 里 `wa` 高查磁盘，`si/so` 或 `free` 的 `available` 低查内存。

### 5.2 信号与终止：kill / pkill

`kill` 发的是信号，默认 `SIGTERM`(15) 请求优雅退出；`SIGKILL`(9) 不可捕获、进程立即消失，可能留下半写文件和锁。

| 信号 | 编号 | 用途 | 信号 | 编号 | 用途 |
|---|---|---|---|---|---|
| `SIGHUP` | 1 | 重载配置（nginx reload） | `SIGTERM` | 15 | 优雅退出（默认） |
| `SIGINT` | 2 | Ctrl-C 中断 | `SIGKILL` | 9 | 强杀，最后手段 |
| `SIGQUIT` | 3 | Ctrl-\，Java 打印线程栈 | `SIGSTOP`/`SIGCONT` | 19/18 | 暂停/继续 |

```bash
pgrep -af "order-api"              # 先看 PID 与完整命令行 → 1823 java -jar /opt/order/order-api.jar
kill -TERM 1823                    # 优雅退出
kill -0 1823 2>/dev/null && echo alive || echo gone     # 只探测进程是否存在
timeout -k 3 10 /opt/ops/report.sh # 10 秒未结束发 TERM，再等 3 秒强杀
```

> 边界：`pkill -f order-api` 会匹配命令行含该字符串的所有进程，包括执行 pkill 的 `bash -c` 父 Shell 和 `tail -f order-api.log`；先 `pgrep -af` 看清单再 `kill PID`。systemd 托管的服务不要直接 kill：`Restart=` 策略可能立刻拉起，且退出原因只有 `systemctl`/journal 记录完整，用 `systemctl restart`/`stop`。

### 5.3 作业控制与优先级：jobs / bg / fg / nice / renice

| 命令 | 用途 | 最常用参数 | 示例 |
|---|---|---|---|
| `jobs` / `bg` / `fg` | 查看后台作业 / 暂停转后台继续 / 调回前台 | `jobs -l`；`%作业号` | `bg %1`、`fg %1` |
| `nohup` / `disown` | 退出终端不中断 / 从作业表移除 | 配合 `> log 2>&1 &` | `nohup ./job.sh > job.log 2>&1 &` |
| `nice` / `renice` | 启动时 / 调整已有进程的优先级（-20 最高…19 最低，默认 0） | `nice -n 10`；`renice -n 5 -p PID` | `sudo renice -n 5 -p 24683` |
| `ionice` | 调整 IO 优先级 | `-c 3` 空闲类 | `ionice -c 3 rsync -a /data/ /backup/` |

```bash
tar -czf /data/backup/conf.tar.gz /etc/nginx   # 前台运行后按 Ctrl-Z 暂停（提示 Stopped）
bg %1                                          # 后台继续；jobs -l 可见 Running 与 PID
fg %1                                          # 调回前台等待完成
```

调高优先级（减小 nice 值）需要 root；备份、压缩类任务用 `nice -n 10` 或 `ionice -c 3`，避免挤占在线服务。

### 5.4 系统资源：uptime / free / vmstat / iostat / watch

| 命令 | 用途 | 最常用参数 | 示例 |
|---|---|---|---|
| `uptime` | 开机时长、1/5/15 分钟平均负载 | `-p`、`-s` | `uptime` |
| `free` | 内存与 Swap | `-h`、`-s` 间隔刷新 | `free -h` |
| `vmstat` | 进程队列、内存、Swap、IO、CPU | `1 5` 每秒一次共 5 次 | `vmstat 1 5` |
| `iostat` | 每块盘的吞吐、延迟、利用率 | `-xz 1 5` | `iostat -xz 1 5` |
| `watch` | 定时刷新并高亮变化 | `-n` 秒、`-d` | `watch -n 2 -d 'ss -s'` |

```bash
uptime          # 10:23:41 up 12 days, 3:12, 2 users, load average: 6.82, 2.41, 1.35   （nproc=4）
free -h
#                total        used        free      shared  buff/cache   available
# Mem:           7.7Gi       4.8Gi       312Mi        18Mi       2.6Gi       2.4Gi
# Swap:          2.0Gi       128Mi       1.9Gi
vmstat 1 2
#  r  b   swpd   free   buff  cache   si   so    bi    bo   in   cs us sy id wa st
#  6  2 131072 120832 102400 2691072    4  128  2048  9820 1820 2410 22  5 61 12  0
```

`free` 看 `available`（buff/cache 可回收，free 小不等于内存不足）；`vmstat` 的 `r` 等 CPU、`b` 等 IO、`si/so` 持续非 0 是内存压力、`wa` 是 IO 等待；`iostat -xz 1 5` 第一次报告是开机以来均值，只看第二次起，`r_await`/`w_await` 明显升高、`%util` 近 100% 说明盘饱和（NVMe/RAID 上 `%util` 可能虚高，要结合 `await` 看）。未安装时 `sudo apt install sysstat` / `sudo dnf install sysstat`。

### 5.5 内核日志、打开文件与 /proc：dmesg / lsof

| 命令 | 用途 | 最常用参数 | 示例 |
|---|---|---|---|
| `dmesg` | 内核环形缓冲区日志 | `-T` 可读时间、`-l`/`--level` 级别、`-w` 跟踪 | `dmesg -T --level=err,warn \| tail` |
| `lsof` | 打开的文件与连接 | `-nP` 不解析、`-i` 网络、`-p` PID、`+D` 目录、`+L1` 已删除仍打开 | `sudo lsof -nP -i :8080` |

```bash
dmesg -T --level=err,warn | tail -2
# [Mon Nov 30 10:15:58 2026] Out of memory: Killed process 2211 (python3) total-vm:4821000kB ...
sudo lsof -nP -i :8080
# COMMAND  PID USER   FD   TYPE DEVICE SIZE/OFF NODE NAME
# java    1823 order  42u  IPv6  41233      0t0  TCP *:8080 (LISTEN)
sudo lsof +L1 | head                    # NLINK=0：已删除但仍被进程打开，占空间（/var/log/order/app.log (deleted)）
```

`/proc` 常用入口：`/proc/<pid>/cmdline`（`tr '\0' ' '` 查看）、`status`（`VmRSS`、`Threads`）、`fd/`（打开的文件）、`cwd`/`exe`（`readlink` 看真实路径）、`/proc/loadavg`、`/proc/meminfo`、`/proc/mounts`、`/proc/diskstats`。`/proc/<pid>/environ` 可能含数据库密码，排障时不要整段输出或贴进工单。

## 六、磁盘与文件系统

### 6.1 容量与目录占用：df / du

| 命令 | 用途 | 最常用参数 | 示例 |
|---|---|---|---|
| `df` | 文件系统级用量 | `-h`、`-T` 类型、`-i` inode | `df -hT`、`df -i /data` |
| `du` | 目录/文件级占用 | `-s` 合计、`-h`、`--max-depth=1`、`-x` 不跨文件系统、`--inodes` 文件数 | `sudo du -xh --max-depth=1 /var \| sort -hr \| head` |

```bash
df -hT /data
# Filesystem     Type  Size  Used Avail Use% Mounted on
# /dev/sdb1      xfs   200G  196G  4.0G  99% /data
df -i /data
# Filesystem       Inodes  IUsed    IFree IUse% Mounted on
# /dev/sdb1      104857600 412033 104445567    1% /data
sudo du -sh /var/* 2>/dev/null | sort -hr | head -3    # 当前层谁最大
# 2.6G	/var/log
# 1.1G	/var/lib
sudo du -xh --max-depth=1 / 2>/dev/null | sort -hr | head -5    # 从根逐层下钻
```

`du -sh *` 不统计隐藏文件（加 `.[!.]*`），不加 `-x` 会把下层挂载点算进去，普通用户读不到的目录被跳过并报错（用 `sudo`）。先 `--max-depth=1` 缩小范围，再逐层深入。

### 6.2 块设备与挂载：lsblk / blkid / mount / umount / fdisk

| 命令 | 用途 | 最常用参数 | 示例 |
|---|---|---|---|
| `lsblk` | 块设备树 | `-f` 显示文件系统、UUID、挂载点 | `lsblk -f` |
| `blkid` | 设备 UUID 与类型 | `-o value -s UUID` | `sudo blkid /dev/sdb1` |
| `mount` / `umount` | 挂载 / 卸载 | `mount -a` 按 fstab 挂载全部 | `sudo mount /dev/sdb1 /data`、`sudo umount /data` |
| `fdisk` | 分区表 | `-l` 只列出；交互 `p` 打印 `n` 新建 `d` 删除 `w` 写入 `q` 退出 | `sudo fdisk -l /dev/sdb` |

```bash
lsblk -f
# NAME   FSTYPE FSVER LABEL UUID                                 FSAVAIL FSUSE% MOUNTPOINTS
# sda2   ext4   1.0         a1b2c3d4-5e6f-7a8b-9c0d-1e2f3a4b5c6d  52G    45% /
# sdb1   xfs                5f6e7d8c-9a0b-1c2d-3e4f-5a6b7c8d9e0f   4G    99% /data
sudo lsof +D /data | head; sudo fuser -vm /data      # umount 报 busy 时先查谁在用
sudo umount /data
```

永久挂载写 `/etc/fstab`，用 UUID 而不是可能漂移的 `/dev/sdb1`：`UUID=5f6e7d8c-... /data xfs defaults,nofail 0 2`。改完 `sudo findmnt --verify` 与 `sudo mount -a` 验证，再 `lsblk -f` 确认，错误 fstab 可能让机器重启进 emergency mode；>2TiB 用 GPT（`gdisk`/`parted`）。

> 边界：`mkfs.xfs`/`mkfs.ext4`、`wipefs -a`、`fdisk` 的 `w` 会破坏数据，执行前用 `lsblk -f` 核对设备名与挂载点；`umount -l` 只把挂载从目录树摘除，仍持有文件的进程会继续写，可能数据不一致，只作最后手段。

### 6.3 inode 满与清理大文件的安全流程

“有空间但写不进”有两种：块用尽（`df -h` 100%）和 inode 用尽（`df -i` 100%，某个目录堆积海量小文件）；`df` 满但 `du` 很小，则是有文件被删除却仍被进程打开。

```bash
df -i | awk 'NR == 1 || $5 + 0 > 80'                  # inode 使用率超 80% 的文件系统
sudo du --inodes -xh --max-depth=2 /data | sort -rn | head -3    # 文件数最多的目录
# 1842310	/data/app/sessions
```

清理按固定顺序：① `df -hT` 与 `df -i` 确认哪种满；② `sudo du -xh --max-depth=2 <挂载点> | sort -hr | head` 找大目录再下钻；③ `sudo lsof +L1`（已删除仍占用）和 `sudo lsof <文件>`（正在写）确认占用；④ `ls -lh`、`stat`、`ps -fp <PID>` 查归属，不确定的改名前先问负责人；⑤ 再释放：被写的日志用 `sudo truncate -s 0 app.log`（句柄保留、立即释放空间），归档文件确认后 `sudo rm -- 文件`，日志交给 `logrotate`，包缓存 `apt clean`/`dnf clean all`，journal 用 `journalctl --vacuum-size=1G`；⑥ 验证 `df -h`、`df -i` 与服务日志。

```bash
rm -rf /var/log/*        # 反例：可能删到正在写的日志或子目录；rm -rf /var/log 连目录都没了
sudo truncate -s 0 /var/log/order/app.log                                    # 正例
sudo find /var/log/order -type f -name "*.log.gz" -mtime +14 -print | head   # 先预演
sudo find /var/log/order -type f -name "*.log.gz" -mtime +14 -delete         # 再删除
sudo journalctl --vacuum-size=500M --vacuum-time=14d
```

## 七、服务、日志与定时任务

### 7.1 服务管理：systemctl

| 命令 | 用途 | 命令 | 用途 |
|---|---|---|---|
| `systemctl status <unit>` | 状态与最近日志（`--no-pager -l`） | `systemctl start/stop/restart` | 启动/停止/重启 |
| `systemctl reload <unit>` | 重载配置不中断（需 `ExecReload=`） | `systemctl enable --now` | 开机自启并立即启动 |
| `systemctl disable --now` | 取消自启并停止 | `systemctl is-active` / `is-enabled` | 只看退出码，脚本用 `--quiet` |
| `systemctl --failed` | 所有失败单元 | `systemctl cat <unit>` | 实际生效的 unit 与 drop-in |
| `systemctl edit <unit>` | 创建 drop-in 覆盖 | `systemctl daemon-reload` | 改/新增 unit 后必须执行 |

```bash
systemctl status order-api --no-pager -l | head -5
# ● order-api.service - Order API
#      Loaded: loaded (/etc/systemd/system/order-api.service; enabled; preset: enabled)
#      Active: active (running) since Mon 2026-11-30 08:00:12 CST; 2h 22min ago
#    Main PID: 1823 (java)
```

`Active:` 为 `active (running)` 正常，`inactive (dead)` 已停，`failed` 失败（下方 `Result:` 与 `Process: ... status=` 给出原因：`exit-code`、`oom-kill`、`timeout`），`activating (auto-restart)` 正在按 `Restart=` 自动重启。`enabled`（开机自启）与 `active`（正在运行）是两回事；`reload` 失败先跑 `nginx -t` 之类的配置校验，不要反复 `restart`。

### 7.2 日志：journalctl

| 参数 | 用途 | 示例 |
|---|---|---|
| `-u <unit>` / `-f` | 按服务 / 实时跟踪 | `journalctl -u order-api -f` |
| `--since` / `--until` | 时间窗（`"10 min ago"`、`"2026-11-30 10:14"`） | `journalctl -u order-api --since "10:14" --until "10:22"` |
| `-p err` | 按优先级（emerg…debug） | `journalctl -p err -b --no-pager` |
| `-b` / `-b -1` | 本次 / 上次启动 | `journalctl -b -1 -p err` |
| `-k` | 只看内核日志 | `journalctl -k -p err -b` |
| `-o json` | 结构化输出，配 `jq` | `journalctl -u order-api -n 1 -o json \| jq -r '.MESSAGE'` |
| `--disk-usage` / `--vacuum-size` | 查看 / 限制占用（或 `--vacuum-time=14d`） | `sudo journalctl --vacuum-size=500M` |

```bash
journalctl -u order-api --since "10:14" --until "10:22" --no-pager | grep -iE "timeout|no space" | tail -1
# Nov 30 10:15:02 prod-order-01 order-api[1823]: ERROR c.z.h.HikariPool - order-db - Connection is not available, request timed out after 3000ms (total=20, active=20, idle=0, waiting=37)
```

配合 `-o json | jq -r '.MESSAGE'` 可只取消息体；数据库相关错误（如 `could not write to file "pg_wal/...": No space left on device`）也会随 `grep -i "no space"` 一起出现。Ubuntu 默认 `/var/log/journal` 不存在时 journal 只在内存（`/run/log/journal`），重启即丢；Rocky 默认持久化到 `/var/log/journal`。要保留：`sudo mkdir -p /var/log/journal && sudo systemctl restart systemd-journald`，并在 `/etc/systemd/journald.conf` 配 `SystemMaxUse=1G`。nginx 等文本日志在 `/var/log/...`，归 logrotate 管，不在 journalctl 里。

### 7.3 定时任务：crontab 与 systemd timer

crontab 每行 `分 时 日 月 周 命令`（`0-59 0-23 1-31 1-12 0-7`，周日可为 0 或 7；`*` 任意、`*/5` 每 5 单位、`1-5` 范围、`1,15` 列表）。`crontab -e` 编辑、`-l` 列出（改前 `crontab -l > ~/crontab.bak`）、`-r` 删除全部且无确认、`sudo crontab -u deploy -l` 看指定用户。cron 服务 Ubuntu 叫 `cron`，Rocky 叫 `crond`。

```bash
SHELL=/bin/bash
PATH=/usr/local/bin:/usr/bin:/bin
MAILTO=""
*/5 * * * * /opt/ops/check.sh >> /var/log/ops/check.log 2>&1
30 3 * * * /usr/bin/find /data/archive -type f -name "*.log.gz" -mtime +14 -delete >> /var/log/ops/clean.log 2>&1
*/10 * * * * /usr/bin/flock -n /tmp/order-sync.lock /opt/ops/sync.sh >> /var/log/ops/sync.log 2>&1
```

> 边界：cron 不加载登录环境，`PATH` 通常只有 `/usr/bin:/bin`，没有 `JAVA_HOME`、`http_proxy`，命令写绝对路径、变量在文件顶部 `export`；命令里的 `%` 会被当作换行符，`date +%F` 要写 `date +\%F`；`2>&1` 必须写，否则错误随邮件丢失；`/etc/crontab` 与 `/etc/cron.d/*` 在时间字段后多一列执行用户。

需要错过补偿、依赖和统一日志时用 systemd timer：`order-backup.service`（`Type=oneshot`、`ExecStart=/opt/ops/backup.sh`）配 `order-backup.timer`（`[Timer]` 下 `OnCalendar=*-*-* 02:30:00`、`Persistent=true`、`RandomizedDelaySec=300`、`Unit=order-backup.service`）。

```bash
systemd-analyze calendar "*-*-* 02:30:00"        # 校验并显示下次触发
sudo systemctl daemon-reload && sudo systemctl enable --now order-backup.timer
systemctl list-timers --all | grep order-backup  # 下次/上次触发时间；执行结果在 journalctl -u order-backup.service
```

## 八、网络排障命令

### 8.1 地址、路由与端口：ip / ss

| 命令 | 用途 | 最常用参数 | 示例 |
|---|---|---|---|
| `ip addr` | 接口地址 | `-br` 简表、`show dev eth0` | `ip -br a` |
| `ip route` | 路由表 | `get <IP>` 查实际路径与源地址 | `ip route get 10.0.0.12` |
| `ip link` / `ip neigh` | 链路统计 / ARP 表 | `-s` 错误与丢包 | `ip -s link show eth0` |
| `ss` | 套接字与连接 | `-l` 监听、`-n` 数字、`-t` TCP、`-u` UDP、`-p` 进程（看他人需 root）、`-a` 全部、`-s` 汇总 | `sudo ss -lntp`、`ss -s` |

```bash
ip -br a
# lo     UNKNOWN  127.0.0.1/8 ::1/128
# eth0   UP       10.0.0.5/24 fe80::5054:ff:fe12:3456/64
ip route get 10.0.0.12          # 10.0.0.12 via 10.0.0.1 dev eth0 src 10.0.0.5 uid 1000
sudo ss -lntp
# LISTEN 0 511  0.0.0.0:80     0.0.0.0:* users:(("nginx",pid=901,fd=6))
# LISTEN 0 128  0.0.0.0:5432   0.0.0.0:* users:(("postgres",pid=1380,fd=5))
# LISTEN 0 100  127.0.0.1:8080 0.0.0.0:* users:(("java",pid=1823,fd=48))
# LISTEN 0 128  [::]:22        [::]:*    users:(("sshd",pid=702,fd=3))
```

监听 `127.0.0.1:8080` 只有本机能连，对外必须 `0.0.0.0` 或 `[::]`；LISTEN 状态的 `Recv-Q` 是当前全连接队列、`Send-Q` 是上限，长期接近上限说明应用 accept 不过来。`ip addr add 10.0.0.5/24 dev eth0` 重启即丢，持久化在 Ubuntu 用 netplan（`sudo netplan try` 再 `apply`），Rocky 用 `nmcli`；`ifconfig`/`route` 已弃用，最小化安装可能没有。

### 8.2 HTTP 探测：curl

`curl` 常用参数：`-sS` 静默但保留错误；`-i`/`-I` 看响应头/只发 HEAD；`-o /dev/null -w '...'` 只取指标；`--connect-timeout 3 --max-time 10` 防卡死；`-H` 自定义头；`-X POST -d '{"k":"v"}'` 发 JSON；`-L` 跟随重定向；`--resolve host:443:IP` 绕过 DNS 指向指定 IP；`--noproxy '*'` 绕过代理环境变量；`--unix-socket` 走本地 socket。

```bash
curl -sS -o /dev/null -w 'code=%{http_code} dns=%{time_namelookup} conn=%{time_connect} tls=%{time_appconnect} ttfb=%{time_starttransfer} total=%{time_total}\n' \
  --connect-timeout 3 --max-time 10 https://api.example.com/health
# code=200 dns=0.004 conn=0.012 tls=0.088 ttfb=0.145 total=0.146
# dns 大→解析慢；conn 大→TCP 不通或丢包；tls 大→握手/证书；ttfb 大→上游应用处理慢
curl -sS --resolve api.example.com:443:10.0.0.12 -o /dev/null -w '%{http_code}\n' https://api.example.com/health   # 200
curl -sS -i http://127.0.0.1:8080/actuator/health | head -3   # HTTP/1.1 200 / Content-Type: application/vnd.spring-boot.actuator.v3+json / {"status":"UP",...}
```

`-k`（跳过证书校验）只用于确认“是不是证书问题”，不能写进脚本或监控；curl 默认读 `http_proxy`/`https_proxy`/`no_proxy`，本机探测结果异常时先 `env | grep -i proxy`。

### 8.3 连通性、DNS 与抓包：ping / traceroute / dig / tcpdump

| 命令 | 用途 | 最常用参数 | 示例 |
|---|---|---|---|
| `ping` | ICMP 连通性、丢包、时延 | `-c` 次数、`-W` 超时、`-i` 间隔 | `ping -c 3 -W 2 10.0.0.12` |
| `traceroute` / `tracepath` | 逐跳路径 / 无需 root 的路径与 MTU 探测 | traceroute `-n`、`-T -p 443` TCP 探测；tracepath `-n` | `traceroute -n -T -p 443 api.example.com` |
| `dig` / `nslookup` | DNS 查询 | `+short`、`@server`、`-x` 反查、`+noall +answer` | `dig @10.0.0.2 api.example.com +noall +answer` |
| `getent hosts` | 按系统 NSS 顺序解析（含 `/etc/hosts`） | 无 | `getent hosts api.example.com` |
| `tcpdump` | 抓包 | `-ni any`、`-c` 限量、`-nn`、`-w` 落盘、`-r` 读取、`-A` 看明文 | `sudo tcpdump -ni any -c 20 'tcp port 8080'` |

```bash
ping -c 3 -W 2 10.0.0.12
# 3 packets transmitted, 3 received, 0% packet loss, time 2003ms
# rtt min/avg/max/mdev = 0.312/0.415/0.520/0.085 ms
dig +short api.example.com            # 10.0.0.12
dig @10.0.0.2 api.example.com +noall +answer   # api.example.com. 60 IN A 10.0.0.12
sudo tcpdump -ni eth0 'host 10.0.0.12 and tcp port 443'          # 指定主机与端口
sudo tcpdump -ni any 'tcp[tcpflags] & (tcp-syn|tcp-rst) != 0 and host 10.0.0.12'   # 只看 SYN/RST
sudo tcpdump -ni eth0 -s0 -w /tmp/order-8080.pcap 'tcp port 8080' && sudo tcpdump -nr /tmp/order-8080.pcap -c 10
```

`ping` 不通不代表 TCP 不通（云安全组常禁 ICMP），通也不代表 443 通。DNS 顺序：`getent hosts` 与程序用同一解析链路（先 `/etc/hosts` 再 DNS），`dig +short` 直接问 `/etc/resolv.conf` 的 DNS；两者不一致先查 `/etc/hosts`。Ubuntu 24.04 用 systemd-resolved（`127.0.0.53`），`resolvectl status` 看真实上游；`dig` 未装时 `sudo apt install bind9-dnsutils` / `sudo dnf install bind-utils`。

> 边界：HTTPS 在 tcpdump 里只有握手和密文；抓包文件可能含业务数据和凭据，用完即删；`tcpdump` 需 root 或 `CAP_NET_RAW`，生产务必 `-c` 限量、`-w` 落盘，不加 `-c` 打到终端在高峰期会刷屏并拖慢 CPU。

## 九、包管理命令

### 9.1 Ubuntu：apt / apt-cache 与 dpkg 查询

| 命令 | 用途 | 示例 |
|---|---|---|
| `sudo apt update` | 刷新软件源索引（不改已装软件） | 装包前先执行 |
| `sudo apt install` / `remove` / `purge` | 安装 / 卸载 / 连配置一起删 | `sudo apt install -y jq lsof htop sysstat tcpdump` |
| `apt-cache policy <pkg>` | 已装/候选版本与可用源；`apt-cache search` 搜索、`apt show` 看详情 | 排障“为什么升不到某版本”第一步 |
| `sudo apt autoremove` | 清理不再需要的依赖 | 卸载后执行，先看列表 |
| `sudo apt upgrade` / `apt list --upgradable` | 升级 / 列出可升级包 | 脚本里别用 `apt list`，用 `dpkg -l` / `apt-cache` |
| `dpkg -l` / `-L` / `-S` / `-s` | 已装列表（`ii`=已装已配）/ 包内文件 / 文件属主 / 状态 | `dpkg -S /etc/nginx/nginx.conf` |
| `sudo dpkg --configure -a` | 修复中断的安装 | 上次 `dpkg` 被强杀后用 |

```bash
apt-cache policy nginx
# nginx:
#   Installed: 1.24.0-2ubuntu7.1
#   Candidate: 1.24.0-2ubuntu7.1
#   Version table:
#  *** 1.24.0-2ubuntu7.1 500
#         500 http://archive.ubuntu.com/ubuntu noble-updates/main amd64 Packages
```

### 9.2 Rocky Linux：dnf / yum 与 rpm 查询

Rocky 9/10 中 `yum` 是指向 `dnf` 的别名，统一用 `dnf`。

| 命令 | 用途 | 示例 |
|---|---|---|
| `sudo dnf install` / `remove` | 安装 / 卸载 | `sudo dnf install -y jq lsof htop sysstat tcpdump` |
| `dnf info` / `dnf search` | 包详情 / 搜索 | `dnf info nginx` |
| `dnf list installed` | 已安装包 | `dnf list installed \| grep nginx` |
| `dnf provides '*/nginx.conf'` | 反查文件属于哪个包 | `dnf provides '*/bin/ss'` |
| `sudo dnf upgrade --refresh` | 升级 | `--refresh` 强制刷新元数据 |
| `dnf history` / `sudo dnf history undo <id>` | 事务历史 / 回滚某次事务 | `dnf history list` |
| `rpm -qa \| grep nginx` | 已装包 | 不联网，查本地数据库 |
| `rpm -ql` / `rpm -qf <文件>` / `rpm -qi` | 包内文件 / 文件属主 / 包详情 | `rpm -qf "$(command -v ss)"` → `iproute-6.11.0-1.el9.x86_64` |
| `rpm -V nginx` | 校验文件是否被改动（`S` 大小、`5` 摘要、`T` 时间、`c` 配置文件） | `rpm -V nginx` → `S.5....T. c /etc/nginx/nginx.conf` |

```bash
dnf info nginx
# Name    : nginx
# Version : 1.20.1
# Summary : A high performance web server and a reverse proxy server
```

### 9.3 排障第一条命令表

**核心判断**：排障先分域——进程、端口、磁盘、网络、服务，每个域只记第一条命令，拿到结果再决定下一条，不要同时敲五条。

| 排障域 | 典型问题 | 第一条命令 |
|---|---|---|
| 进程 | 进程在不在、谁吃 CPU/内存 | `ps -eo pid,user,%cpu,%mem,etime,stat,args --sort=-%cpu`（看前 10 行） |
| 端口 | 端口是否监听、被谁监听 | `sudo ss -lntp`（配合 `grep :<端口>`） |
| 磁盘 | 空间满、inode 满、df 满 du 小 | `df -hT` → `df -i` → `sudo lsof +L1` |
| 网络 | 地址/路由/连通性/DNS | `ip -br a && ip r`；DNS 用 `dig +short <域名>` |
| 服务 | 状态与失败原因 | `systemctl status <unit> --no-pager -l`，再 `journalctl -u <unit> -n 100 --no-pager` |
| 内存 | 可用内存不足、OOM | `free -h`；OOM 查 `dmesg -T -l err,warn` |
| 权限 | 路径缺 x、SELinux | `namei -l <路径>`；Rocky 加 `ls -Z` |

## 十、排障现场手册

### 10.1 现象速查表

| 现象 | 最可能原因 | 第一条检查 |
|---|---|---|
| 服务起不来 / 起来又退出 | 配置错、端口被占、权限、依赖未就绪 | `systemctl status <unit> --no-pager -l` 后 `journalctl -u <unit> -n 100 --no-pager` |
| 端口外部连不上 | 只监听 `127.0.0.1`、进程没起、防火墙/安全组 | `sudo ss -lntp`，再 `curl -v http://127.0.0.1:<port>/` |
| 接口 502 / 504 | 上游挂了或超时、连接池耗尽 | `tail -n 100 <access.log>` 看上游与耗时；`curl -v` 直连上游 |
| CPU 100% | 死循环、频繁 GC、异常流量 | `top`（按 `P`），再 `ps -L -p <PID> -o tid,pcpu,comm` |
| 内存告警 / 进程被杀 | 应用泄漏、OOM Killer | `free -h`；`dmesg -T -l err,warn` 搜 `Out of memory` |
| 磁盘 100% | 日志、备份、镜像、包缓存 | `df -hT`，再 `sudo du -xh --max-depth=2 <挂载点> \| sort -hr \| head` |
| 有空间但写不进 | inode 耗尽 | `df -i`，再 `sudo du --inodes -xh --max-depth=2 <挂载点> \| sort -rn \| head` |
| df 满但 du 很小 | 已删除文件仍被进程打开 | `sudo lsof +L1`，重启进程或 `truncate` 对应日志 |
| 卡顿、IO 高 | 磁盘饱和、内存不足换页 | `vmstat 1 5` 看 `wa`/`si`/`so`；`iostat -xz 1 3` 看 `await`/`%util` |
| DNS 解析失败 | `/etc/hosts`、resolv.conf、上游 DNS | `getent hosts <域名>` 与 `dig +short <域名>` 对比 |
| 定时任务没执行 | cron 没跑、PATH 不全、`%` 没转义 | `systemctl status cron`（Rocky `crond`）；`journalctl -u cron -n 50 --no-pager` |
| Permission denied 但权限看着对 | 父目录缺 `x`、SELinux、`noexec` | `namei -l <路径>`；Rocky 加 `getenforce`、`ls -Z` |
| 改配置没生效 | 没 reload、改错文件、drop-in 覆盖 | `systemctl status <unit>` 看启动时间；`systemctl cat <unit>` |

### 10.2 排障顺序与纪律

![排障顺序与纪律](./assets/02-Linux核心命令/02-排障顺序与纪律.svg)

**纪律**：先只读再变更——`status`、`journalctl`、`ss`、`df`、`du`、`lsof` 都只读，重启、杀进程、删文件、改配置前先取证并备份（`cp -a file file.$(date +%F-%H%M).bak`）；止损不扩大破坏——删前先 `lsof` 确认，终止先 `kill -TERM` 再考虑 `-9`，数据库异常不要直接重启实例；全程记录时间线（`date -Is | tee -a /tmp/incident.log`），事后才能复盘是哪个变更导致的。

## 十一、最佳实践案例

![Linux核心命令案例执行流程](./assets/02-Linux核心命令/03-案例执行流程.svg)

### 11.1 案例背景

内部订单系统，Ubuntu 24.04，4C8G，200G 数据盘 `/data`（XFS 独立挂载）。nginx 监听 80 反代本机 `127.0.0.1:8080` 的 `order-api`（systemd 托管，Java，HikariCP 连接池 20 连接，`proxy_read_timeout` 3s），PostgreSQL 数据目录 `/data/pgdata`，备份目录 `/data/backup`，access log 末尾记录 `$request_time`。

2026-11-30 10:22 值班收到两条告警：`/data` 使用率 100%，`/api/orders` 5xx 超 40%；客服反馈订单列表转圈或报错。10:23 登录服务器，要求定位根因、恢复服务、不误删数据、留下证据。

### 11.2 案例实操

**第一步：用访问日志圈定时间窗与表现。**

```bash
awk '$9 >= 500 {print substr($4, 2, 17)}' /var/log/nginx/order.access.log | sort | uniq -c
#      41 30/Nov/2026:10:15
#     214 30/Nov/2026:10:16
#     ...（10:17–10:25 依次为 198、187、176、164、142、96、88、81、75）
#      62 30/Nov/2026:10:26
awk '$11 > 2 {printf "%.3fs %s %s %s\n", $11, $9, $1, $7}' /var/log/nginx/order.access.log | sort -rn | head -2
# 3.012s 504 203.0.113.24 /api/orders?page=2
# 3.002s 504 203.0.113.10 /api/orders?page=3
```

5xx 从 10:15 持续到 10:26，共 1,524 次；504 耗时约 3s（nginx 读超时），502 毫秒级返回（上游拒绝连接），集中在 `/api/orders`。

**第二步：看服务状态与 journal，找应用层报错。**

```bash
systemctl status order-api --no-pager -l | head -6
# ● order-api.service - Order API
#      Loaded: loaded (/etc/systemd/system/order-api.service; enabled; preset: enabled)
#      Active: active (running) since Mon 2026-11-30 08:00:12 CST; 2h 22min ago
#    Main PID: 1823 (java)
#       Tasks: 214 (limit: 9414)
#      Memory: 1.9G (peak: 2.1G)
journalctl -u order-api --since "10:14" --until "10:22" --no-pager | grep -iE "timeout|no space|fatal" | tail -2
# Nov 30 10:15:02 prod-order-01 order-api[1823]: ERROR c.z.h.HikariPool - order-db - Connection is not available, request timed out after 3000ms (total=20, active=20, idle=0, waiting=37)
# Nov 30 10:15:02 prod-order-01 order-api[1823]: WARN  o.p.c.v.ConnectionFactory - FATAL: could not write to file "pg_wal/00000001000000000000004A": No space left on device
```

服务活着，但 20 个连接全卡在等数据库，数据库报 `No space left on device`——应用不是根因，问题在写盘。

**第三步：核对进程与端口，确认没有端口错位或僵尸进程。**

```bash
ps -eo pid,user,%cpu,%mem,rss,etime,stat,args --sort=-%cpu | head -3
#     PID USER     %CPU %MEM    RSS     ELAPSED STAT COMMAND
#    1823 order    62.4  6.1 1002340    02:24:10 Ssl  java -jar /opt/order/order-api.jar --spring.profiles.active=prod
sudo ss -lntp | grep -E ':(80|8080|5432)\s'
# LISTEN 0 511 0.0.0.0:80       0.0.0.0:* users:(("nginx",pid=901,fd=6))
# LISTEN 0 128 0.0.0.0:5432     0.0.0.0:* users:(("postgres",pid=1380,fd=5))
# LISTEN 0 100 127.0.0.1:8080   0.0.0.0:* users:(("java",pid=1823,fd=48))
```

**第四步：验证磁盘与 inode，找到增长中的文件。**

```bash
df -hT /data
# Filesystem     Type  Size  Used Avail Use% Mounted on
# /dev/sdb1      xfs   200G  200G  4.0M 100% /data
sudo du -xh --max-depth=2 /data | sort -hr | head -4
# 128G	/data/backup
# 98G	/data/backup/orders-2026-11-30.sql
# 71G	/data/pgdata
# 30G	/data/backup/orders-2026-11-23.dump
sudo lsof /data/backup/orders-2026-11-30.sql
# COMMAND   PID     USER   FD   TYPE DEVICE     SIZE/OFF NODE NAME
# pg_dump 24683 postgres    4w   REG   8,17 98451292160  ... /data/backup/orders-2026-11-30.sql
ps -fp 24683
# postgres 24683 24610  4 10:00 pts/1 00:00:12 pg_dump -h 127.0.0.1 -d orders -f /data/backup/orders-2026-11-30.sql
```

`df -i /data` 显示 `IUse% 1%`，inode 充足，是块用尽。10:00 有人手工跑明文 SQL 格式的 `pg_dump` 直接写到 `/data/backup`，已写到 98G，把 200G 盘写满；PostgreSQL 无法写 WAL，连接池耗尽，接口 502/504。

**第五步：止损——停写盘进程，确认不完整后只删这一个文件。**

```bash
sudo tail -n 2 /data/backup/orders-2026-11-30.sql | cut -c1-110
# INSERT INTO public.order_item VALUES (8823191, 'SKU-0192', 2, 39.90, ...   ← 中途截断，无 "-- PostgreSQL database dump complete"
sudo kill -TERM 24683 && sleep 2 && ps -fp 24683     # 只剩表头：进程已退出；不用 kill -9
sudo rm -v -- /data/backup/orders-2026-11-30.sql     # removed '/data/backup/orders-2026-11-30.sql'
df -hT /data
# /dev/sdb1      xfs   200G  102G   98G  51% /data
```

**第六步：复测服务恢复，确认无新错误。**

```bash
curl -sS -o /dev/null -w '%{http_code} %{time_total}\n' --max-time 5 'http://127.0.0.1:8080/api/orders?page=2'   # 200 0.312
tail -n 200 /var/log/nginx/order.access.log | awk '$9 >= 500' | wc -l              # 0
journalctl -u order-api --since "10:27" --no-pager | grep -ciE "timeout|no space"   # 0
journalctl -u postgresql -n 20 --no-pager | grep -iE "fatal|panic|no space" | tail -3   # 无新输出
```

10:27 空间释放后 PostgreSQL 自动恢复写入，连接池约 20 秒内重新建连，10:28 起 5xx 归零；未重启数据库，也未重启应用。

### 11.3 案例结果

- 影响：5xx 持续 10:15–10:26，共 1,524 次失败（504 为主，集中在 `/api/orders`），10:28 恢复；从登录到释放空间 4 分钟，根因是 10:00 启动的手工明文 `pg_dump` 写出 98G 文件耗尽 `/data`。
- 验证：`df -hT /data` 从 100% 回到 51%，`df -i` 保持 1%；`curl` 返回 200、耗时 0.312s；access log 无新增 5xx；`journalctl -u order-api` 无新增 timeout/no space。
- 预防：备份统一走 `order-backup.timer`，脚本先写 `/data/backup/.tmp/`、`pg_dump -Fc | gzip` 压缩输出、成功后原子 `mv` 到正式目录，并用 `flock` 禁止并发；脚本开头检查 `df --output=pcent /data` 超过 85% 直接退出并告警；数据盘 80% 预警、90% 告警；禁止在数据盘手工重定向导出。

### 11.4 危险命令注意事项

- 没有执行 `sudo rm -rf /data/backup/*`：那会把 30G 的 `orders-2026-11-23.dump`（唯一完整备份）一起删掉；只删了确认不完整且创建者同意的单个文件，并用 `--` 明确路径。
- 没有执行 `kill -9 24683`：`SIGKILL` 不给 `pg_dump` 收尾和释放句柄的机会；`SIGTERM` 已足够让它退出，确认进程消失后再删文件。
- 没有重启 PostgreSQL 和 `order-api`：现象在应用层，根因在磁盘；先用 `journalctl` 证据确认数据库进程未崩溃，释放空间即可恢复，重启数据库只会增加停机并可能触发 WAL 恢复。只有释放空间后连接仍未恢复时，才在确认无长事务后 `systemctl restart order-api`。
- 没有用 `>` 截断不知用途的文件，也没有 `journalctl --vacuum` 误删近期日志（事件期间的 journal 是复盘证据），更没有用 `chmod -R 777` 或关闭 SELinux 绕过权限报错——本次问题与权限无关，乱改权限只会留下更大的安全隐患。
