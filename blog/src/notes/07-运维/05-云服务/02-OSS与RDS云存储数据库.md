---
title: "OSS与RDS云存储数据库"
category: "07-运维"
---

# OSS与RDS云存储数据库

> 这篇从对象存储与块存储、托管数据库与自建数据库的边界讲起，经过 OSS 的 Bucket 权限、预签名直传、生命周期、版本控制与 CDN，RDS 的规格高可用、只读实例、备份时间点恢复、连接池与白名单，最后落到按现象查第一条命令的排障手册，以及商品图片上 OSS 加 CDN、订单数据放 RDS 加只读报表实例的完整案例。产品以阿里云为主线，并用表格对照 AWS 与腾讯云的等价服务。

> 学完能做什么：能独立设计并落地一套商品图片与订单数据的云上存储方案：用私有 Bucket、预签名 URL 与 CDN 承载高并发图片访问，用 RDS 高可用实例、只读实例和 PITR 守住订单数据；遇到 OSS 403、CORS、生命周期不生效、RDS 连接打满、主从延迟和恢复失败时，能按表定位第一条检查命令并给出修复与验证步骤。

## 一、云存储与云数据库的定位

![OSS与RDS云存储数据库技术全景](./assets/02-OSS与RDS云存储数据库/01-技术全景.svg)

云上数据服务先按访问模式分类，再按一致性、运维责任和成本选型。选错类型，后面调再多参数也补不回来。

### 1.1 对象存储、块存储与文件存储

| 类型 | 代表服务 | 访问方式 | 适合 | 不适合 |
|---|---|---|---|---|
| 对象存储 | OSS、S3、COS | HTTP(S) API、SDK、CDN | 图片、视频、备份、静态站点、数据湖 | 低延迟随机改写、数据库文件、POSIX 目录语义 |
| 块存储 | ESSD、EBS、云硬盘 | 挂载到单台 ECS 的块设备 | 系统盘、数据库数据盘、单机应用 | 多机共享读写、跨可用区同时挂载 |
| 文件存储 | NAS、EFS、CFS | NFS/SMB 共享目录 | 多机共享配置、内容管理、训练数据 | 数据库主数据、高并发小文件 |
| 归档存储 | OSS Archive、S3 Glacier、COS Archive | 按需取回 | 合规留存、冷备份 | 需要毫秒访问的在线资源 |

对象存储是扁平的键值命名空间，不是文件系统。Prefix 只是对象 key 的前缀，没有目录 inode，没有原子 rename，也不能挂载后直接跑数据库。它的优势是容量近乎无限、按量计费、天然多副本和 HTTP 直连，适合“一次写入、多次读取、通过 URL 分发”的数据。

### 1.2 托管数据库与自建数据库

| 维度 | 托管 RDS | 自建数据库（ECS 上的 MySQL/PostgreSQL） |
|---|---|---|
| 备份与 PITR | 自动备份、日志备份、控制台按时间点恢复 | 自己写脚本、校验 binlog/WAL、恢复流程自担 |
| 高可用 | 多可用区主备、自动或受控切换 | 自己搭主从、VIP/代理、选主和脑裂处理 |
| 日常运维 | 系统补丁、监控、磁盘扩容由云承担 | OS、内核、参数、升级全部自己负责 |
| 成本 | 单价较高，包含托管能力 | 同规格账单可能更低，但人力和故障成本高 |
| 控制力 | 参数、超级权限、插件受产品限制 | 完全控制，适合特殊扩展或旧版本兼容 |

托管不等于不用优化：慢 SQL、缺失索引、连接池泄漏、大事务仍然会把 RDS 拖垮。云厂商负责数据库能跑、能备份、能切换，不负责业务 SQL 的质量。只有需要特殊插件、内核定制或明确成本模型时才自建。

### 1.3 主流云厂商产品对照

| 能力 | 阿里云 | AWS | 腾讯云 |
|---|---|---|---|
| 对象存储 | OSS | S3 | COS |
| 关系数据库 MySQL | RDS MySQL | Amazon RDS for MySQL | TencentDB for MySQL（原 CDB） |
| 关系数据库 PostgreSQL | RDS PostgreSQL | Amazon RDS for PostgreSQL | TencentDB for PostgreSQL |
| 缓存 | Tair、云数据库 Redis | ElastiCache（Valkey/Redis OSS） | TencentDB for Redis |
| 文档数据库 | 云数据库 MongoDB | DocumentDB、MongoDB Atlas | TencentDB for MongoDB |
| 宽表/键值 | Tablestore | DynamoDB | TcaplusDB |
| CDN | 阿里云 CDN | CloudFront | 腾讯云 CDN、EdgeOne |
| 密钥管理 | KMS | KMS | 腾讯云 KMS |
| 权限与审计 | RAM、ActionTrail | IAM、CloudTrail | CAM、CloudAudit |

OSS、COS 与 S3 都提供 S3 兼容 API，但签名细节、错误码、生命周期与复制配置语法、子资源支持存在差异。跨云迁移时不要假设“换个 endpoint 就能等价运行”，鉴权、预签名、事件通知和桶策略必须逐项验证。

## 二、核心判断与版本基线

### 2.1 六条核心判断

1. **按访问模式选存储。** 静态资源和大对象放对象存储，单机低延迟块设备用云盘，多机共享目录用文件存储，强事务数据放 RDS；不要拿 OSS 当数据库、消息队列或文件系统。
2. **Bucket 默认私有，公开访问只走受控入口。** 浏览器读取走 CDN，读取和上传用短期预签名 URL 或 STS；禁止把长期 AK 写进前端、App、镜像或代码仓库。
3. **浏览器直传，应用只做鉴权与记账。** 图片字节不经过应用服务器，后端负责校验用户、生成对象 key、签发上传凭证、校验结果并记录元数据；上传大小、类型和频率在签发时限制。
4. **交易写主库，报表读只读实例。** 主库承担写入与短事务；只读实例接受异步延迟，用于报表、导出和扫描；报表查询必须带索引和时间范围，不能把只读实例当无限资源。
5. **连接数是全链路预算。** 应用池上限 × 副本数 + 报表 + 运维 + 迁移任务，必须低于数据库 `max_connections` 的 70%；加机器前先算连接账，再决定是否上代理。
6. **安全、删除保护和成本策略内建。** 默认加密、开启访问日志、开启版本控制/删除保护、配置生命周期和预算告警；这些设置后补的代价远高于创建时打开。

### 2.2 版本基线

> 版本基线（2026-11）：OSS 使用 S3 兼容 API 与 OSS 原生 API，支持服务端 AES256/KMS 加密与 TLS 1.2+；RDS MySQL 8.4 LTS（8.0 存量兼容）、PostgreSQL 16/17；Redis 7.x 或兼容 Valkey；客户端基线为 OSS Java SDK 3.x、AWS SDK for Java 2.x、MySQL Connector/J 8.x 及以上。生命周期最短存储天数、取回时延、配额与价格以各厂商 2026-11 当期文档为准。

### 2.3 适用边界

> 边界：这篇覆盖以 OSS 与 RDS 为核心的对象存储和在线事务架构，不展开数据仓库/数据湖的湖仓一体设计、跨地域双活的一致性协议、数据库内核调优和具体合规认证结论。价格、QPS、连接数和存储上限随规格与地域变化，必须用当前账号的控制台和价格计算器核对；文中配置与输出为示例，落地前先在测试账号验证。

## 三、对象存储 OSS

OSS 把数据存成对象，所有访问都通过 HTTP API 完成。它的运维重点只有四件事：权限对不对、地址能不能直达、生命周期有没有按预期删转、流量和请求账单是否受控。

### 3.1 Bucket、Object 与 Prefix

Bucket 是命名空间和权限边界，名称全局唯一且绑定地域，创建后不能改地域；命名只用小写字母、数字和连字符，长度 3–63，避免大写、下划线和点（点会影响 HTTPS 通配证书）。Object 由 key、数据和元数据组成，同一个 Bucket 内 key 唯一。

Key 建议包含业务域、日期、对象 ID 和唯一文件名（内容哈希或 UUID）：`product/{yyyy}/{MM}/{productId}/{uuid}.jpg`，下架商品迁到 `product-archive/` 前缀。唯一文件名让 CDN 可以长期缓存；覆盖同一个 key 会导致缓存和版本脏读。Key 由服务端生成，不直接拼用户输入，避免前导 `/`、路径穿越、超长 key 和过度分散的随机前缀（会拉高 LIST 与生命周期扫描成本）。

| 厂商 | 公网 Endpoint 示例 | 同地域内网访问 |
|---|---|---|
| 阿里云 OSS | `oss-cn-shanghai.aliyuncs.com` | ECS 用 `oss-cn-shanghai-internal.aliyuncs.com`，不占公网出口带宽 |
| AWS S3 | `s3.<region>.amazonaws.com`（中国区 `s3.cn-north-1.amazonaws.com.cn`） | 网关 VPC Endpoint 或同地域内网 |
| 腾讯云 COS | `cos.<region>.myqcloud.com` | 同地域 CVM 走内网链路，以控制台说明为准 |

内网 Endpoint 和公网 Endpoint 的签名 Host 不同。应用在同地域 ECS 上优先配置内网 Endpoint，CDN 回源按同地域内网回源配置；跨地域访问走公网或跨地域复制，不要假设内网 Endpoint 可用。

### 3.2 读写权限、Bucket Policy 与 RAM

OSS 的权限由三层叠加：RAM 身份策略决定“这个用户或角色能调用哪些 API”，Bucket Policy 决定“这个桶允许谁在什么条件下做什么”，Bucket ACL 是简化授权。显式 Deny 优先于 Allow；Bucket ACL 为 `public-read` 时对象可被匿名读取，单个 Object ACL 还能覆盖桶 ACL，因此审计时要同时看桶和对象。

生产基线：Bucket ACL 设为 `private`，开启“阻止公共访问”；应用通过 ECS 实例 RAM 角色或 STS 临时凭证访问，不落地长期 AK；跨账号只授必要的前缀和动作。下面策略拒绝非 TLS 请求，并只允许 B 账号的 `archive-reader` 角色读取归档前缀：

`deploy/oss/bucket-policy.json`（JSON）：

```json
{
  "Version": "1",
  "Statement": [
    {
      "Sid": "DenyInsecureTransport",
      "Effect": "Deny",
      "Principal": ["*"],
      "Action": ["oss:*"],
      "Resource": [
        "acs:oss:*:*:img-prod-cn-shanghai",
        "acs:oss:*:*:img-prod-cn-shanghai/*"
      ],
      "Condition": {"Bool": {"acs:SecureTransport": "false"}}
    },
    {
      "Sid": "ArchiveReaderFromAccountB",
      "Effect": "Allow",
      "Principal": ["acs:ram::<ACCOUNT_B_ID>:role/archive-reader"],
      "Action": ["oss:GetObject"],
      "Resource": ["acs:oss:*:*:img-prod-cn-shanghai/product-archive/*"],
      "Condition": {"Bool": {"acs:SecureTransport": "true"}}
    }
  ]
}
```

占位符要替换成真实账号 ID，并在策略校验工具里跑一遍。条件键按厂商语法写：阿里云用 `acs:SecureTransport`，AWS 用 `aws:SecureTransport`，不要跨云照抄。

### 3.3 预签名 URL 与浏览器直传

浏览器直传的流程是：前端带着登录凭证向后端申请上传；后端校验用户、商品 ID、文件类型和配额，生成对象 key 和 10 分钟有效的预签名 PUT URL；浏览器带相同的 `Content-Type` 直接 PUT 到 OSS；后端再通过回调或 HEAD 校验对象大小和类型，最后把元数据写入 RDS。

预签名 URL 在过期前就是持有者凭证，谁拿到都能上传，所以必须短有效期、服务端生成 key、把 `Content-Type` 绑进签名。需要严格限制文件大小和类型时用 PostObject policy 的 `content-length-range` 和条件；大文件用分片上传加 STS，不要用一个 PUT 传几百 MB。

```java
// 文件：src/main/java/com/example/media/PresignService.java
package com.example.media;

import com.aliyun.oss.HttpMethod;
import com.aliyun.oss.OSS;
import com.aliyun.oss.model.GeneratePresignedUrlRequest;
import java.net.URL;
import java.time.Instant;
import java.time.YearMonth;
import java.time.ZoneOffset;
import java.util.Date;
import java.util.UUID;

public class PresignService {
    private final OSS ossClient; // 用实例 RAM 角色或 STS 凭证构建，不硬编码 AK
    private final String bucket;

    public PresignService(OSS ossClient, String bucket) {
        this.ossClient = ossClient;
        this.bucket = bucket;
    }

    public URL presignPut(String productId, String contentType) {
        if (!productId.matches("\\d{1,10}") || !contentType.equals("image/jpeg")) {
            throw new IllegalArgumentException("unsupported upload");
        }
        String month = YearMonth.now(ZoneOffset.UTC).toString().replace("-", "/");
        String key = "product/" + month + "/" + productId + "/" + UUID.randomUUID() + ".jpg";
        GeneratePresignedUrlRequest req =
            new GeneratePresignedUrlRequest(bucket, key, HttpMethod.PUT);
        req.setContentType(contentType); // 客户端 PUT 必须带同一个 Content-Type
        req.setExpiration(Date.from(Instant.now().plusSeconds(600)));
        return ossClient.generatePresignedUrl(req);
    }
}
```

上传后用对象地址和 CDN 地址各验证一次：私有桶直连应为 403，CDN 命中后为 200：

```bash
# 终端：运维机；工作目录：/ops/media-smoke
KEY="product/2026/11/10086/1f3c9a7e.jpg"
curl -sS -X PUT "$UPLOAD_URL" -H "Content-Type: image/jpeg" --upload-file ./cover.jpg -o /dev/null -w 'put=%{http_code}\n'
curl -sS -o /dev/null -w 'oss_private=%{http_code}\n' "https://img-prod-cn-shanghai.oss-cn-shanghai.aliyuncs.com/$KEY"
curl -sS -o /dev/null -w 'cdn=%{http_code}\n' "https://img.example.com/$KEY"
```

预期输出（示例）：

```text
put=200
oss_private=403
cdn=200
```

### 3.4 Lifecycle 生命周期、版本控制与跨区域复制

生命周期规则按前缀或标签匹配对象，执行转存储类型和到期删除。规则异步执行，“天数”通常从对象最后修改时间算起；前缀不写前导 `/`、区分大小写；规则配错时最常见的表现是“等了一天什么都没发生”。开启版本控制后，删除对象只产生删除标记，旧版本仍占存储；必须同时配非当前版本过期规则。未完成的分片上传也会计费，必须配 `abort_multipart_upload`。

```hcl
# 文件：deploy/oss/bucket-lifecycle.tf
resource "alicloud_oss_bucket" "media" {
  bucket        = "img-prod-cn-shanghai"
  acl           = "private"
  force_destroy = false
  versioning { status = "Enabled" }
  server_side_encryption_rule { sse_algorithm = "AES256" }

  lifecycle_rule {
    id      = "housekeeping"
    prefix  = ""
    enabled = true
    abort_multipart_upload { days = 7 }
    noncurrent_version_expiration { noncurrent_days = 30 }
  }

  lifecycle_rule {
    id      = "archive-old-product"
    prefix  = "product-archive/"
    enabled = true
    transition {
      days          = 30
      storage_class = "IA"
    }
    transition {
      days          = 180
      storage_class = "Archive"
    }
    expiration { days = 730 }
    noncurrent_version_expiration { noncurrent_days = 30 }
  }
}
```

注意第一条规则没有给 `product/` 配归档：在售商品图随时可能被 CDN 回源，归档后取回要等待且产生取回费，会把“图片打不开”变成线上故障。只有下架商品迁入 `product-archive/` 后才转低频、归档和到期删除。各厂商最短存储天数、提前删除补费和取回时延以下表为概览，具体以当期文档为准。

| 存储类型 | 阿里云 OSS | AWS S3 | 腾讯云 COS | 特点 |
|---|---|---|---|---|
| 标准 | 标准存储 | Standard | STANDARD | 毫秒访问，单价最高 |
| 低频 | 低频访问（30 天） | Standard-IA（30 天）、Intelligent-Tiering | STANDARD_IA（30 天） | 有最短存储期和取回/请求费 |
| 归档 | 归档（60 天）、冷归档（180 天） | Glacier Instant/Flexible（90 天）、Deep Archive（180 天） | ARCHIVE（90 天）、DEEP_ARCHIVE（180 天） | 取回慢或按次收费 |

跨区域复制（CRR）把源桶的新写入异步复制到另一个地域的桶，用于灾备和就近读取。源桶和目标桶都要开启版本控制；开启后只自动复制新增对象，存量对象需要单独的复制任务回填；KMS 加密对象要求目标地域的密钥可用并授权；删除标记是否复制要显式确认。复制不是备份的同义词：如果源桶的删除同步到目标桶，误删一样会扩散，关键数据仍需独立的合规保留或离线备份。

### 3.5 CDN 加速、静态网站托管与直传

CDN 通过边缘节点缓存 OSS 对象，降低回源请求和公网流出。配置顺序是：在 CDN 添加 `img.example.com` 并完成 CNAME；源站选择 OSS 私有桶，开启 CDN 回源授权（服务关联角色），否则回源 403；同地域优先用内网回源，否则用公网 Endpoint；开启 HTTPS 并配置 TLS 1.2+；对 `product/` 下带唯一文件名的图片设长缓存（如 365 天），对 `index.html` 设不缓存或短缓存。

CDN 使用 URL 签名防盗链时，不要在缓存键里忽略签名参数，否则一次合法请求的缓存可能被无签名的访问复用。覆盖文件名或改配置时才需要刷新缓存，刷新配额有限；优先用内容哈希文件名而不是频繁 purge。监控 CDN 命中率、回源带宽、4xx/5xx 和回源超时，命中率骤降通常意味着缓存规则改了、URL 多变了或上传了不可缓存的头。

静态网站托管只适合公开静态资源：阿里云 OSS 静态网站托管直接访问默认域名时桶需公共读且 HTML 会被强制下载，生产应走 CDN 自定义域名加私有源站；SPA 的 404 回退 `index.html` 在 CDN 或静态托管层配置，不是 Bucket Policy 能解决的；AWS S3 静态网站托管可用 CloudFront 加 OAC 保持桶私有，腾讯云 COS 同理。含敏感信息的文件绝不放进静态站点桶。

### 3.6 加密、访问日志、跨账号授权与删除保护

| 控制 | 做法 | 注意 |
|---|---|---|
| 传输加密 | Bucket Policy 拒绝非 TLS 请求，强制 HTTPS，最低 TLS 1.2 | CDN 回源到 OSS 也走 HTTPS |
| 静态加密 | SSE-OSS（AES256）或 KMS 客户托管密钥 | CMK 跨账号、跨地域授权缺失会让复制或恢复失败 |
| 访问日志 | 服务端访问日志写入独立日志桶，生命周期 180 天；控制面操作进 ActionTrail/CloudTrail | 日志桶私有、禁止公共读；日志投递有延迟 |
| 跨账号授权 | RAM 角色 + Bucket Policy + STS 临时凭证，限定前缀和动作 | 不用长期 AK、不共享账号；第三方角色加 ExternalId 或来源条件 |
| 删除保护 | 版本控制 + 非当前版本保留 + 合规保留 WORM（S3 Object Lock、COS 对象锁定）+ RAM 拒绝 DeleteBucket | 合规保留期内任何角色都不能删；Terraform 设 `force_destroy = false` |

上传内容也是攻击面：用户上传的图片要按魔数校验真实类型，服务端重新编码去掉 EXIF；不要在同一域名下直接渲染用户上传的 HTML 或 SVG；必要时接入病毒扫描和内容审核。公开读取域名与上传域名分离，减少 XSS 和盗链风险。

### 3.7 成本与容量规划

对象存储月成本可以拆成五项：`存储容量 × 存储类型单价 + 请求次数 × 请求单价 + 公网流出流量 × 流量单价 + CDN 流量 × CDN 单价 + 取回/处理/复制费用`。图片站和视频站通常是流量费占大头，备份归档类则是存储费和取回费占大头。

| 成本项 | 常见浪费 | 控制手段 |
|---|---|---|
| 存储分层 | 冷数据长期放标准型，或活跃图片误归档 | 用存储分析找冷前缀，只对归档前缀转 IA/Archive |
| 公网流出 | 同地域 ECS 误用公网 Endpoint，绕过 CDN 直连 OSS | 应用改用内网 Endpoint，图片统一走 CDN |
| 请求费 | 前端频繁 LIST、生命周期高频转换、批量操作太碎 | 分页 LIST、合并批处理、缓存目录结果 |
| 版本与碎片 | 版本控制只增不减、未完成分片长期挂着 | 非当前版本 30 天过期，分片上传 7 天中止 |
| 跨区域复制 | 所有前缀全量复制到多个地域 | 只复制关键前缀和灾备地域，评估跨地域流量费 |
| 盗链与刷流量 | 公共读桶被外站引用 | CDN 签名 URL、Referer 白名单、用量告警和封禁预案 |

容量规划按“期初容量 + 月增量 × 月数 + 版本与副本冗余”估算：650 GB 期初、每月新增 40 GB，一年后约 1.13 TB 原始容量，版本控制和复制会再放大；先把增长最快的前缀、历史版本和访问日志拆出来看，再决定生命周期和预算上限。

## 四、RDS 云关系数据库

RDS 把数据库部署、备份、主备切换和基础监控托管掉，但库表设计、索引、事务边界和连接池仍是应用团队的责任。RDS 的故障大多不是“云挂了”，而是容量、连接和 SQL 把数据库压垮。

### 4.1 MySQL 与 PostgreSQL 选型、规格与存储

| 维度 | MySQL 8.4 LTS | PostgreSQL 16/17 |
|---|---|---|
| 典型场景 | 互联网 OLTP、订单、账户、读多写少业务 | 复杂查询、GIS、JSONB、强 SQL 标准和扩展 |
| 复制与高可用 | binlog 复制、主备、只读实例 | WAL 流复制、主备、只读实例 |
| 运维关注点 | 连接数、在线 DDL、锁等待、复制延迟 | autovacuum 与表膨胀、WAL 保留、连接内存开销 |
| 迁移与生态 | 团队熟悉度高，工具链成熟 | 类型和大小写更严格，扩展生态丰富 |

选型先看团队能力和现有生态，不要为了“先进”把 3 人团队推到不熟悉的数据库上。规格从 4C8G 或 4C16G 起评，生产数据库不用突发型规格；MySQL 常把内存的 60%–70% 留给 InnoDB 缓冲池，PostgreSQL 的 `shared_buffers` 通常从 25% 起并依赖操作系统页缓存，剩余内存留给连接、排序和系统。存储优先 ESSD PL1 或更高，按当前容量、日增量和 12 个月预测规划，避免使用率超过 70% 才手忙脚乱。

| 系列 | 形态 | 适用 | 注意 |
|---|---|---|---|
| 基础系列 | 单节点 | 开发测试、低价值业务 | 无高可用，节点故障即中断 |
| 高可用系列 | 主备跨可用区 | 大多数生产 OLTP | 备节点通常不可读，成本约为单节点的两倍 |
| 集群系列 | 多节点，含可读节点 | 读多写少、要求更高可用 | 拓扑与计费更复杂，按厂商规格选 |
| 只读实例 | 异步副本 | 报表、导出、读扩展 | 不承担自动故障切换 |

### 4.2 高可用主备与故障切换

高可用系列在不同可用区部署主备，主库故障或可用区故障时由云平台检测并切换，应用通过同一个 RDS 内网域名重新连接。切换时间通常在几十秒到几分钟量级，取决于故障类型、引擎和规格；同步或半同步复制能降低丢失风险，但不要把“RPO 接近 0”当成任何故障场景下的绝对承诺，备份和异地留存仍不可少。

![高可用主备与故障切换](./assets/02-OSS与RDS云存储数据库/02-高可用主备与故障切换.svg)

备实例通常不可读，不能拿来跑报表；只读实例是异步复制，不能替代高可用主备。应用连接池要开启连接有效性校验和失败重试，`maxLifetime` 要小于数据库 `wait_timeout` 和代理空闲超时；切换演练要实际验证应用能自动重连，而不是只看到控制台显示“主备正常”。

### 4.3 只读实例与读写分离

只读实例通过异步复制追赶主库，复制延迟可能是毫秒级，也可能因为大事务、DDL、主库写入突增、只读实例缺索引扫描或网络抖动升到分钟级。它适合报表、导出、后台统计和可接受短暂旧数据的读取；不适合“刚下单立刻按单号查不到就报错”的强一致读。

读写分离要处理“读到自己刚写的数据”：用户写完后立即展示的查询走主库，或按业务等待复制位点；报表服务用独立连接串和只读账号，不配主库地址。只读实例不是垃圾桶，给报表 SQL 加时间范围、覆盖索引和并发上限；导出大表要限速或放到低峰期，否则主库没被拖慢，只读延迟却先爆了。

### 4.4 备份与时间点恢复 PITR

RDS 自动备份通常由每日全量备份加持续的 binlog 或 WAL 归档组成，从而支持保留期内任意时间点恢复（PITR）。保留期按业务和合规设置，生产至少 7–14 天，核心交易建议 30 天并额外做跨地域备份。备份窗口放低峰，备份文件加密，备份失败和日志延迟要告警。

恢复原则：**永远恢复到新实例，不覆盖原实例**。步骤是确认误操作发生时间，选误操作之前几秒的时间点；在控制台用“按时间点创建新实例”，放同一 VPC、不开放公网；用账号连上去校验标记数据、表行数、关键聚合和 schema 版本；跑应用冒烟后，再把连接串切换到新实例。超过 binlog 保留范围、备份未完成或实例已释放超过保留期时无法 PITR，所以备份告警和定期演练缺一不可。

逻辑备份（`mysqldump --single-transaction`、`pg_dump -Fc`）适合迁移、单表回滚和跨环境导入，不是 PITR 的替代品；ECS 快照是块级崩溃一致备份，也不能替代数据库原生备份。备份成功的标志是“恢复出来的数据可用”，不是控制台显示“备份完成”。

### 4.5 参数、慢查询与连接池

参数通过参数模板管理，区分动态生效和需要重启的项；不要在业务高峰直接改全局参数，先在测试实例验证。`max_connections` 不是越大越好，连接会占用内存和调度开销，超卖后吞吐可能更低。

| 参数 | 作用 | 建议 |
|---|---|---|
| `max_connections` | 最大连接数 | 按全链路预算设置，峰值使用率不超过 70% |
| `innodb_buffer_pool_size` | InnoDB 缓冲池 | 托管规格多已预置，按命中率和内存监控评估，不随意改 |
| `slow_query_log`、`long_query_time` | 慢日志开关与阈值 | 开启慢日志，阈值从 1 秒按业务调整并投递到日志服务 |
| `wait_timeout`、`max_lifetime` | 空闲断开与连接寿命 | 池 `maxLifetime` 小于数据库 `wait_timeout` 和代理空闲超时 |
| `innodb_lock_wait_timeout` | 锁等待上限 | 设 5–10 秒并配合应用重试，不设无限等待 |

慢查询治理顺序是“找最贵的 SQL → 看执行计划 → 改索引或 SQL → 验证再上线”。在 RDS 控制台或慢日志里按总耗时、扫描行数排序，用 `EXPLAIN`（重查询在只读实例上用 `EXPLAIN ANALYZE`）看是否全表扫描、回表过多、深分页或锁等待；不要对主库热数据执行长时间 `EXPLAIN ANALYZE`。常见修复是组合索引、只查必要列、用游标分页替代大 OFFSET、拆大事务和批量操作。

连接池大小按压测结果定，通常每个应用实例 10–30 个连接，不是越大越好。连接预算公式：`应用副本数 × maximumPoolSize + 报表连接池 + 运维连接 + 迁移任务 < 70% × max_connections`。客户端连接串启用 TLS，设置连接超时、校验超时、最大生命周期和泄漏检测；实例数弹性扩缩容时，连接总量会一起放大，突发型流量或大量短连接客户端应加数据库代理或连接池中间件。

### 4.6 白名单、安全组与公网访问风险

| 厂商 | 网络控制 | 正确做法 |
|---|---|---|
| 阿里云 RDS | VPC + IP 白名单（部分规格支持安全组） | 只加应用 ECS 私网 IP 或数据子网，关闭公网地址 |
| AWS RDS | VPC Security Group + `Publicly Accessible = No` | 安全组引用应用安全组，绝不放 `0.0.0.0/0` |
| 腾讯云 TencentDB | VPC + 安全组 | 只放应用安全组或私网网段 |

RDS 放在独立数据子网，路由表没有默认公网路由；应用安全组出站只允许到数据库端口和数据子网。阿里云 RDS 白名单要写真实的 ECS 私网 IP；自动扩缩容后实例 IP 变化会导致连不上，因此要么用固定出网网段/代理，要么在扩缩容流程里自动更新白名单。管理操作走 DMS 或堡垒机并留审计，不给应用账号 `SUPER`、`GRANT`、`FILE` 等权限。临时公网访问只允许单一源 IP、强制 TLS、强密码并限定关闭时间，不能成为常态。

### 4.7 云 Redis 与 NoSQL 托管服务简述

| 服务 | 阿里云 | AWS | 腾讯云 | 典型用途 | 关键提醒 |
|---|---|---|---|---|---|
| Redis 缓存 | Tair、云数据库 Redis | ElastiCache | TencentDB for Redis | 缓存、会话、计数、排行榜 | 私网访问、密码/ACL、TLS、淘汰策略、备份；不能替代订单账本 |
| 文档数据库 | 云数据库 MongoDB | DocumentDB、MongoDB Atlas | TencentDB for MongoDB | 商品详情、内容、日志 | DocumentDB 不是 100% MongoDB 兼容，驱动与特性要验证 |
| 宽表/键值 | Tablestore | DynamoDB | TcaplusDB | 海量 KV、时序、会话 | 先按访问模式设计主键，避免全表扫描 |

托管 Redis 解决了主从、备份和故障切换，但不解决热 key、大 key 和缓存穿透。缓存采用 Cache-Aside：先更新数据库再删除缓存，TTL 加随机抖动防雪崩；禁止在线上执行 `KEYS *`，用 `SCAN` 分批遍历；会话和分布式锁依赖 Redis 高可用与持久化配置，核心交易状态仍落 RDS。

### 4.8 数据安全与删除保护

| 控制 | RDS 做法 | OSS 对应控制 |
|---|---|---|
| 加密 | TDE/KMS 静态加密，TLS 传输，密钥定期轮换 | SSE-KMS/AES256，HTTPS 强制 |
| 账号与权限 | 应用账号只授 DML，报表账号只读，管理员走 DMS；应用不持有 root | RAM 角色 + Bucket Policy，只授必要前缀 |
| 审计 | SQL 审计、慢日志、错误日志投递到日志服务并设保留期 | 服务端访问日志 + ActionTrail/CloudTrail |
| 跨账号 | RAM 角色 + STS，限定库表和来源，不共享密码 | 角色 + Bucket Policy，限定前缀和动作 |
| 删除保护 | 开启 RDS 删除保护，释放前强制最终快照与审批 | 版本控制、合规保留、`force_destroy = false` |

跨账号访问优先用角色委派和 STS 临时凭证，按最小权限授到库表或前缀；人员离职、第三方到期时先吊销角色和密钥。高危操作（释放实例、删库、改白名单、关审计）要有审批和告警，云账号开 MFA。

### 4.9 成本与容量规划

RDS 月成本约为：`主实例规格 × 时长 + 备实例（高可用系列约双份）+ 只读实例 + 存储与性能级别 + 超出免费额度的备份 + 跨地域备份流量`。包年包月适合长期稳定主备，按量付费适合临时只读实例和恢复演练；不要为了省小钱关掉高可用或备份。

| 资源 | 监控信号 | 优化或扩容触发 |
|---|---|---|
| CPU | 15 分钟峰值持续超过 70% | 先查慢 SQL 和大事务，再升配；读多先加只读实例 |
| 内存 | 缓冲池命中率下降、连接内存吃紧 | 升内存，减少无效连接和大排序 |
| 存储 | 使用率超过 70% 或按增长 30 天内满 | 开存储自动扩容并设上限，清理或归档历史数据 |
| IOPS/时延 | IOPS 持续超过 80%，写延迟升高 | 提升 ESSD 性能级别，冷热数据分离 |
| 连接数 | 峰值超过 `max_connections` 的 70% | 查泄漏、上代理，最后才调上限 |
| 只读延迟 | p95 超过 30 秒 | 查大事务、缺索引或报表扫描，加索引或限流 |

容量规划至少按未来 12 个月估算：订单表按日增量和索引膨胀估算，备份按保留天数估算，只读实例按报表并发估算。每季度做一次闲置实例、过长备份保留、未使用只读实例和慢查询的复盘，成本优化必须建立在数据和监控上。

## 五、排障现场手册

排障先分层：OSS 先分清是直连 OSS 失败还是 CDN 失败，再看错误码；RDS 先看连接层（网络、白名单、连接数），再看 SQL 与复制层。每一步都保留命令输出和请求 ID。

### 5.1 现象速查表

| 现象 | 最可能原因 | 第一条检查 |
|---|---|---|
| OSS 返回 403 `AccessDenied` | 桶私有且无权、Bucket Policy 拒绝、CDN 回源未授权、RAM 缺 `oss:GetObject` | 抓响应头与响应体里的 `Code`、`x-oss-request-id` |
| OSS 返回 403 `SignatureDoesNotMatch` / `RequestTimeTooSkewed` | 密钥或 STS 过期、时钟偏差、签名与实际 `Content-Type`/参数不一致 | 对比请求头、预签名参数、`date -u` |
| 浏览器直传 CORS 失败 | Bucket CORS 没配对 Origin/Method/Header，或经 CDN 直传时 CDN 未配 CORS | `curl -i -X OPTIONS` 复现预检请求 |
| 生命周期不生效 | 前缀写错、对象未达天数、版本控制下非当前版本没有规则、未配分片中止 | 核对规则前缀、对象修改时间与版本列表 |
| RDS 报 `ERROR 1040: Too many connections` | 连接泄漏、扩容后池总量超上限、慢查询长时间占连接 | `SHOW STATUS LIKE 'Threads_connected'`、`Threads_running` |
| 主从延迟高、报表读旧数据 | 大事务或 DDL、只读实例缺索引全表扫描、主库写入突增、复制中断 | 只读实例 `SHOW REPLICA STATUS` 或控制台延迟指标 |
| 备份恢复失败 | 目标时间超出保留范围、备份未完成、实例已删除、新实例白名单或账号缺失 | 控制台备份列表与可恢复时间范围 |
| 公网访问风险 | RDS 开公网地址且白名单过宽、OSS 公共读、安全组对公网开 3306 | 查 RDS 连接地址类型、OSS 阻止公共访问状态 |
| 图片慢、回源高 | CDN 命中率低、缓存 TTL 太短、URL 参数变化多 | 看 CDN 命中率与响应头 `X-Cache` |

### 5.2 OSS 403 与签名错误

先直连 OSS 抓原始响应，把 CDN 和 OSS 的问题分开。CDN 返回的 403 可能来自 CDN 鉴权、回源授权或 OSS 源站；响应头里的 `Via`、`X-Cache`、`X-Oss-Request-Id` 能帮助区分：

```bash
# 终端：运维机；工作目录：/ops/media-smoke
curl -sS -D - "$OSS_URL" -o /tmp/oss-body.txt | sed -n '1p;/[Xx]-[Oo]ss-[Rr]equest-[Ii]d/p'
head -c 240 /tmp/oss-body.txt; echo
date -u
```

预期输出（示例）：

```text
HTTP/1.1 403 Forbidden
x-oss-request-id: 6A1F2C3D4E5F60718293A4B5
<?xml version="1.0" encoding="UTF-8"?><Error><Code>SignatureDoesNotMatch</Code><Message>The request signature we calculated does not match the signature you provided.</Message>...
Mon Nov 30 10:52:40 UTC 2026
```

错误码对应处理：`AccessDenied` 查 RAM/Bucket Policy、对象是否存在和 CDN 回源授权；`SignatureDoesNotMatch` 查签名时用的 `Content-Type`、请求头、查询参数是否和实际请求一致；`RequestTimeTooSkewed` 校时；URL 过期重新申请。浏览器上传失败时，先确认前端是否擅自改了 `Content-Type`、是否复用了过期的 URL，以及签名 URL 是否在 CDN 或其他代理层被改写了 Host 与查询参数。

### 5.3 跨域 CORS

预检请求必须带 `Origin` 和 `Access-Control-Request-Method`，直接复现服务端返回：

```bash
# 终端：运维机；工作目录：/ops/media-smoke
curl -i -X OPTIONS "$UPLOAD_URL" \
  -H "Origin: https://app.example.com" \
  -H "Access-Control-Request-Method: PUT" \
  -H "Access-Control-Request-Headers: content-type"
```

预期输出（示例，正常时）：

```text
HTTP/1.1 200 OK
Access-Control-Allow-Origin: https://app.example.com
Access-Control-Allow-Methods: PUT
Access-Control-Allow-Headers: Content-Type
```

若没有 `Access-Control-Allow-Origin`，就在 OSS 的 Bucket CORS 规则里补：来源匹配完整 `scheme://host[:port]`，方法包含 `PUT`，允许头包含 `Content-Type`（以及实际发送的自定义头），暴露头按需加 `ETag`。带凭证的请求不能用 `Access-Control-Allow-Origin: *`；经 CDN 直传时 CDN 侧也要允许 OPTIONS 透传并配置相同 CORS，预检响应不能被长时间缓存。

### 5.4 生命周期不生效

先确认对象是否满足规则条件，再看规则是否与版本状态一致：

```bash
# 终端：运维机；工作目录：/ops/runbooks
aws --endpoint-url "$OSS_ENDPOINT" s3api list-object-versions \
  --bucket img-prod-cn-shanghai --prefix product-archive/ --max-keys 5 \
  | jq '{versions: [.Versions[]? | {Key, LastModified, IsLatest}], deleteMarkers: [.DeleteMarkers[]? | {Key, LastModified}]}'
```

预期输出（示例）：

```json
{"versions":[{"Key":"product-archive/2025/03/10013/cover.jpg","LastModified":"2025-03-01T08:00:00.000Z","IsLatest":false}],"deleteMarkers":[]}
```

核对四件事：前缀是否精确匹配（没有前导 `/`、大小写一致）；对象 `LastModified` 是否已超过转换天数；版本控制桶的非当前版本是否有独立的过期规则；未完成分片上传是否配置中止规则并实际存在碎片。生命周期是异步任务，不会在阈值到点的那一秒立即删除；如果桶策略、合规保留或对象锁定未到期，规则也不会删除对应版本。

### 5.5 RDS 连接满

先看总连接、活跃连接和按来源分布，判断是泄漏、慢查询还是正常峰值：

```sql
-- 文件：deploy/sql/diagnose-connections.sql
SHOW VARIABLES LIKE 'max_connections';
SHOW STATUS LIKE 'Threads_connected';
SHOW STATUS LIKE 'Threads_running';
SELECT user, host, COUNT(*) AS conns
FROM information_schema.processlist
GROUP BY user, host
ORDER BY conns DESC
LIMIT 10;
```

预期输出（示例）：

```text
max_connections    800
Threads_connected  742
Threads_running    16
order_app          10.20.1.11   41
report_ro          10.20.3.21   598
```

上例说明是报表服务连接泄漏或连接池配置错误，不是数据库规格不够。处理顺序：在 DMS 或管理连接里定位并终止异常空闲会话（先确认不在事务中）；修复连接池泄漏与池上限；给报表账号加连接和查询频率限制；评估加数据库代理。最后才考虑调大 `max_connections`，因为连接过多会吃内存并拖慢所有请求。事后用 `Threads_connected` 峰值和连接池指标回归验证。

### 5.6 主从延迟

在只读实例执行复制状态检查；托管实例若限制该命令，就看控制台“只读实例延迟”与慢日志指标：

```sql
-- 文件：deploy/sql/check-replica-lag.sql
SHOW REPLICA STATUS\G
SHOW PROCESSLIST;
```

预期输出（示例，异常状态）：

```text
Replica_IO_Running: Yes
Replica_SQL_Running: Yes
Seconds_Behind_Source: 84
Last_SQL_Error:
```

读线程和 SQL 线程都为 `Yes` 时，延迟来自回放慢：查主库大事务、DDL、只读实例慢查询与 CPU/IO 饱和度；`Replica_SQL_Running: No` 看 `Last_SQL_Error` 处理复制错误；`Replica_IO_Running: No` 查主库地址、网络和 binlog。PostgreSQL 在只读节点查 `pg_last_wal_replay_lag()`，主库查 `pg_stat_replication`。报表场景先把超过阈值（如 30 秒）的只读延迟告警接上，修索引、拆大查询、限并发，必要时升配只读实例。

### 5.7 备份与恢复失败

先在控制台或 CLI 确认最近的备份是否完成，再确认可恢复时间范围：

```bash
# 终端：运维机；工作目录：/ops/runbooks
aliyun rds DescribeBackups --DBInstanceId rm-order-prod \
  --StartTime 2026-11-28T00:00Z --EndTime 2026-11-30T23:59Z \
  | jq -r '.Backups.Backup[] | [.BackupId,.BackupStartTime,.BackupEndTime,.BackupStatus] | @tsv'
```

预期输出（示例）：

```text
b-2zeexample0001	2026-11-30T02:00:00Z	2026-11-30T02:06:12Z	Finished
```

常见失败：目标时间晚于备份可恢复窗口（binlog 未归档或超出保留期）、误删后还选错恢复时间、备份任务本身失败或实例已被释放、恢复出的新实例不在应用白名单里、数据库用户 host 限定只允许原实例 IP 导致新实例登录失败。恢复演练前把白名单和应用账号一并列入检查清单。

### 5.8 公网访问风险

检查 RDS 是否存在公网连接地址：

```bash
# 终端：运维机；工作目录：/ops/runbooks
aliyun rds DescribeDBInstanceNetInfo --DBInstanceId rm-order-prod \
  | jq -r '.DBInstanceNetInfos.DBInstanceNetInfo[] | [.IPType,.ConnectionString,.Port] | @tsv'
```

预期输出（示例，安全状态只有一行）：

```text
Private	rm-order-prod.mysql.rds.aliyuncs.com	3306
```

出现 `Public` 行就是风险信号，再查白名单是否包含 `0.0.0.0/0` 或大网段。处置顺序：释放公网地址或关闭公网访问开关；把白名单收窄到应用私网 IP/安全组；轮换数据库密码与密钥；检查 SQL 审计、慢日志和登录异常；确认 OSS 桶没有公共读。对公网安全组开放的 3306、6379、22 端口用同样流程处理：先止血，再修配置，最后加告警防止复发。

## 六、最佳实践案例

![OSS与RDS云存储数据库案例执行流程](./assets/02-OSS与RDS云存储数据库/04-案例执行流程.svg)

### 6.1 案例背景

“优选商城”是 B2C 订单系统，日均 30 万订单、峰值 800 QPS，约 80 万张商品图片共 650 GB，每月新增约 40 GB。旧架构图片放在应用 ECS 的 Nginx 本地盘、经应用服务器转发，订单库是单台自建 MySQL、每晚 `mysqldump`；月底报表直接查主库，导致下单接口 P95 从 180 ms 升到 1.2 s，图片也吃满应用带宽。

目标：图片 P95 低于 200 ms、上传不经过应用服务器带宽；订单库 RPO 不超过 5 分钟、RTO 不超过 30 分钟；报表查询与主库隔离；数据库不暴露公网；下架商品图自动转入低成本存储。约束是沿用 10.20.0.0/16 VPC 和三台 ECS，不引入 Kubernetes，单地域 `cn-shanghai`。

### 6.2 案例实操

**第一步：确定架构与资源。** 图片走 CDN 私有源站，上传由 API 签发预签名 URL 后浏览器直传 OSS；订单应用只写 RDS 主实例，报表服务只读 RDS 只读实例，备份保留 14 天并开启日志备份支持 PITR：

![案例实操](./assets/02-OSS与RDS云存储数据库/03-案例实操.svg)

| 组件 | 配置 | 说明 |
|---|---|---|
| OSS | `img-prod-cn-shanghai`，私有、版本控制、AES256 | 生命周期按 3.4 节配置，活跃前缀不归档 |
| CDN | `img.example.com`，HTTPS，回源授权，私有源站 | 唯一文件名图片长缓存，配置变更才刷新 |
| RDS 主实例 | MySQL 8.4 高可用版，8C32G，500 GB ESSD PL1 | 主 AZ-a、备 AZ-b，仅内网地址，开启强制 SSL |
| 只读实例 | 4C16G，AZ-c，异步复制 | 只跑报表，延迟超 30 秒告警 |
| 备份 | 每日 02:00 全量 + binlog 连续，保留 14 天 | 每月一次 PITR 演练，保留演练记录 |

**第二步：配置存储桶策略和数据库账号。** Bucket 配置沿用 3.4 节的 `deploy/oss/bucket-lifecycle.tf`，再补一条拒绝非 TLS 的桶策略：

`deploy/oss/bucket-policy.json`（JSON）：

```json
{
  "Version": "1",
  "Statement": [
    {
      "Sid": "DenyInsecureTransport",
      "Effect": "Deny",
      "Principal": ["*"],
      "Action": ["oss:*"],
      "Resource": [
        "acs:oss:*:*:img-prod-cn-shanghai",
        "acs:oss:*:*:img-prod-cn-shanghai/*"
      ],
      "Condition": {"Bool": {"acs:SecureTransport": "false"}}
    }
  ]
}
```

应用连接池收紧到每实例 20 个连接，`maxLifetime` 小于数据库空闲超时，连接串强制 TLS：

```yaml
# 文件：/etc/order-api/application-prod.yaml（数据源节选）
spring:
  datasource:
    url: jdbc:mysql://rm-order-prod.mysql.rds.aliyuncs.com:3306/orders?sslMode=REQUIRED&connectTimeout=3000&socketTimeout=10000
    username: order_app
    password: ${DB_PASSWORD}
    hikari:
      maximum-pool-size: 20
      minimum-idle: 5
      connection-timeout: 3000
      validation-timeout: 1000
      max-lifetime: 1500000   # 25 分钟，小于数据库 wait_timeout 与代理空闲超时
      idle-timeout: 600000
      leak-detection-threshold: 20000
```

报表服务单独配置只读实例域名、`report_ro` 账号和 10 个连接；通过 DMS 管理员连接执行建账号与授权（密码占位符替换为密钥管理服务生成的值，不提交真实密码），最后一条查询预期只返回 `report_ro | 10.20.3.21` 一行：

```sql
-- 文件：deploy/sql/01-report-user.sql
CREATE USER IF NOT EXISTS 'report_ro'@'10.20.3.21' IDENTIFIED BY '<REPLACE_STRONG_PASSWORD>';
ALTER USER 'report_ro'@'10.20.3.21' WITH MAX_QUERIES_PER_HOUR 6000;
GRANT SELECT ON orders.* TO 'report_ro'@'10.20.3.21';
SELECT user, host FROM mysql.user WHERE user = 'report_ro';
```

**第三步：验证图片上传与 CDN。** 先申请预签名 URL，把返回的 `uploadUrl` 写入环境变量 `UPLOAD_URL`（签名串不打印全文）；再直传、直连 OSS 与经 CDN 读取各验证一次：

```bash
# 终端：运维机；工作目录：/ops/media-smoke
curl -sS -X POST https://api.example.com/api/media/presign \
  -H "Authorization: Bearer $APP_TOKEN" -H "Content-Type: application/json" \
  -d '{"productId":"10086","contentType":"image/jpeg"}' \
  | jq '{key, uploadUrl: (.uploadUrl | split("?")[0] + "?<signature>")}'
```

预期输出（示例）：

```json
{"key":"product/2026/11/10086/1f3c9a7e.jpg","uploadUrl":"https://img-prod-cn-shanghai.oss-cn-shanghai.aliyuncs.com/product/2026/11/10086/1f3c9a7e.jpg?<signature>"}
```

```bash
# 终端：运维机；工作目录：/ops/media-smoke
curl -sS -X PUT "$UPLOAD_URL" -H "Content-Type: image/jpeg" \
  -H "Cache-Control: public, max-age=31536000, immutable" \
  --upload-file ./cover.jpg -o /dev/null -w 'put=%{http_code}\n'
curl -sS -o /dev/null -w 'oss_private=%{http_code}\n' \
  "https://img-prod-cn-shanghai.oss-cn-shanghai.aliyuncs.com/product/2026/11/10086/1f3c9a7e.jpg"
for i in 1 2; do
  curl -sS -D - -o /dev/null https://img.example.com/product/2026/11/10086/1f3c9a7e.jpg \
    | sed -n '1p;/[Xx]-[Cc]ache/p;/[Cc]ache-[Cc]ontrol/p'
done
```

预期输出（示例，首次回源 MISS，第二次命中 HIT）：

```text
put=200
oss_private=403
HTTP/2 200
x-cache: MISS
cache-control: public, max-age=31536000, immutable
HTTP/2 200
x-cache: HIT
cache-control: public, max-age=31536000, immutable
```

**第四步：验证数据库隔离、连接数与只读路由。** 先确认 RDS 只有私网地址，再从应用和报表主机分别查节点与只读状态：

```bash
# 终端：运维机；工作目录：/ops/runbooks
aliyun rds DescribeDBInstanceNetInfo --DBInstanceId rm-order-prod \
  | jq -r '.DBInstanceNetInfos.DBInstanceNetInfo[] | [.IPType,.ConnectionString,.Port] | @tsv'
```

预期输出（示例）：

```text
Private	rm-order-prod.mysql.rds.aliyuncs.com	3306
```

```sql
-- 文件：deploy/sql/02-verify-routing.sql
SELECT @@hostname AS node, @@read_only AS read_only, @@server_id AS server_id;
SHOW STATUS LIKE 'Threads_connected';
SHOW VARIABLES LIKE 'max_connections';
```

应用连接（主库）预期输出（示例）：

```text
rm-order-prod	0	1024
Threads_connected	38
max_connections	800
```

报表连接（只读实例）预期输出（示例）：

```text
rr-order-report	1	2048
Threads_connected	6
max_connections	800
```

主库 `read_only=0` 承接写入，报表连接 `read_only=1` 且只有 `report_ro` 账号；主库峰值连接从旧架构的 300 多降到 38。只读延迟在主库或控制台监控，目标 p95 小于 30 秒。

**第五步：备份恢复演练。** 只在测试表 `drill_pitr_marker` 上模拟误删，绝不拿订单表演练。先在主库建标记表并记录时间点 `t0`：

```sql
-- 文件：deploy/sql/03-pitr-before.sql
CREATE TABLE IF NOT EXISTS drill_pitr_marker (
  id TINYINT PRIMARY KEY,
  note VARCHAR(64) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;
REPLACE INTO drill_pitr_marker (id, note) VALUES (1, 'before-drop-20261130');
SELECT NOW() AS t0, COUNT(*) AS marker_rows FROM drill_pitr_marker;
```

预期输出（示例）：

```text
t0                   marker_rows
2026-11-30 10:42:17  1
```

两分钟后模拟误删标记表并记录 `t_drop`：

```sql
-- 文件：deploy/sql/04-pitr-drop.sql
DROP TABLE drill_pitr_marker;
SELECT NOW() AS t_drop;
```

预期输出（示例）：`t_drop = 2026-11-30 10:44:20`。接着在 RDS 控制台选择“备份恢复 → 按时间点创建新实例”，目标时间填 `2026-11-30 10:44:00`（位于 `t0` 与 `t_drop` 之间），规格与主库一致，放同一 VPC，不开放公网，只把演练机的私网 IP 加白名单。新实例可用后连接校验：

```sql
-- 文件：deploy/sql/05-pitr-verify.sql
SELECT @@hostname AS restored_node, (SELECT COUNT(*) FROM drill_pitr_marker) AS marker_rows;
SELECT COUNT(*) AS order_rows, MAX(id) AS max_order_id, MAX(updated_at) AS max_updated_at FROM orders;
```

预期输出（示例）：

```text
restored_node              marker_rows
rm-order-pitr-20261130     1

order_rows  max_order_id  max_updated_at
1284503     9284107       2026-11-30 10:43:58
```

标记表恢复成功且订单行数与时间点前一致，说明 PITR 链路可用。从发起恢复到应用冒烟通过耗时 18 分钟，满足 RTO 30 分钟；恢复到 `10:44:00` 前已提交的数据全部保留（相对恢复目标的 RPO 为 0），目标点到故障时刻 `10:44:20` 的 20 秒数据按预期舍弃，仍在 5 分钟 RPO 目标内。演练结束释放临时实例，避免留存一份带生产数据的未加密副本；把恢复耗时、校验 SQL 和负责人写进演练记录。

### 6.3 案例结果

图片链路：650 GB 商品图全部迁入私有 OSS，应用服务器不再承载图片流量；CDN 命中率稳定在 96.4%，图片 P95 从 180 ms 降到 58 ms，直连 OSS 保持 403，只有 CDN 回源与预签名上传能访问；下架商品迁入 `product-archive/` 后按规则转低频与归档，在售前缀不受影响。

订单链路：报表服务全部切到只读实例后，主库 CPU 峰值从 68% 降到 31%，P95 回到 150 ms 左右；主库 `Threads_connected` 峰值 38 / 800，扩缩容按“每实例 20 个连接”的预算更新。公网地址为零，应用账号只有业务库 DML，报表账号每小时最多 6000 次查询。PITR 演练在 18 分钟内恢复出标记表和数据，RTO 达标；演练把新实例白名单、账号 host 限制和临时实例释放列入了固定检查清单。

踩过的坑与修正：

- CDN 刚接入时源站是私有桶，没有开回源授权，CDN 全部 403；开发曾想把桶改成公共读绕过，最终改为开启回源授权并用桶策略拒绝非 TLS，公共读开关保持关闭。
- 前端直传偶发 403，原因是前端把 `Content-Type` 从签名的 `image/jpeg` 改成了 `image/jpg`，签名不匹配；后端收敛可上传类型、由接口返回精确类型，并把 URL 有效期设为 10 分钟。
- 生命周期曾对 `product/` 整桶配 30 天转归档，下架不久的商品被 CDN 回源时取回很慢；后来只对 `product-archive/` 配分层规则，前缀写成 `/product-archive/` 的那版规则也被校验拦截。
- 应用从 3 台扩到 6 台时，如果仍按每实例 50 个连接配置，6×50 + 报表 30 + 运维会逼近 `max_connections = 400`；上线前统一压到每实例 20 个连接，并在发布流水线里加了连接预算检查。
- 一次月结报表漏了 `(status, created_at)` 组合索引，只读延迟冲到 120 秒；补索引并限制报表时间窗口后，延迟 p95 回到 1.2 秒以内。

复盘：对象存储先把“私有桶、直传、CDN 回源、生命周期前缀”四件事定对，再谈缓存和成本；关系数据库先把连接预算、只读隔离和恢复演练做实，再谈升配。把 CDN 命中率、OSS 公共访问、RDS 连接数、只读延迟和最近一次 PITR 演练时间做成固定巡检项，比出故障后再查日志可靠得多。
