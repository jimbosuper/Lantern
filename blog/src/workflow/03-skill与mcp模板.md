---
title: "03-skill与mcp模板"
---

# skill 与 mcp 模板

装在哪、怎么装见 `01-全局AGENTS模板.md` 与仓库 README。**本文只回答一件事：每个角色用哪个 skill、连哪个 MCP。**

## 一、先装通用工具

**先装通用的（skills 市场 + 常用 MCP），再单独装 Archify（架构与运维出图）。**

```bash
# 技能来源
/plugin marketplace add anthropics/skills
/plugin marketplace add obra/superpowers

# 产品角色的提问技能（只装这两个，不装 grill-with-docs）
npx skills@latest add mattpocock/skills --skill=grill-me --skill=grilling --agent opencode --global

# MCP 按需添加
opencode mcp add context7 --global --url https://mcp.context7.com/mcp
opencode mcp add gitlab --global --url https://gitlab.example.com/api/v4/mcp
```

验证：`opencode mcp list` 里已配的 server 显示 `connected`；`ls ~/.agents/skills/` 能看到 `grill-me` 与 `grilling`。

**`grill-with-docs` 不装。** 它会往仓库根写 `GLOSSARY.md`、往它自己的 `docs/adr/` 写 ADR，和我们的 `docs/02-产品/05-产品术语表/01-产品术语表.md` / `docs/03-架构/07-ADR重要决策/` 是两套。两套术语表同时存在比没有更糟。

**`grill-me` 的已知限制**：它的 frontmatter 带 `disable-model-invocation: true`，只能由人在会话里手动 `/grill-me` 触发，**子代理自己调不动**。所以 `product-workflow` 的 §4.3 把 grilling 的协议（设计树、frontier、每问带推荐答案、frontier 空才收工）内联进了文档——skill 触发不了也能按文档做。

### 1.1 每个角色用哪个 skill、连哪个 MCP

**表里写死的是常用技能。要做的事跟表里对不上时，用 `find-skills` 现找，不硬扛。**

| 角色 | skill | MCP |
|---|---|---|
| **产品** | `mattpocock:grill-me`（提问主力，见上面的限制）、`superpowers:brainstorming`（起草候选方案）、`superpowers:writing-plans`（落成带验收标准的文档） | 飞书项目、Context7 |
| **设计** | `find-skills` | **Playwright**（看站、截图、量参数） |
| **架构** | `superpowers:writing-plans`（写 ADR）、**`archify`（出图，skill + CLI）** | GitLab、Context7、Postgres |
| **全栈开发** | `superpowers:test-driven-development`、`superpowers:systematic-debugging`、`superpowers:executing-plans` | GitLab、Context7、Postgres、Chrome DevTools |
| **测试** | `anthropics:webapp-testing`（浏览器验证）、`superpowers:verification-before-completion` | GitLab、Postgres |
| **审查** | `code-review`（内置，只用于代码）、`superpowers:verification-before-completion` | GitLab、Serena、Semgrep |
| **运维** | `anthropics:webapp-testing`（冒烟）、`superpowers:verification-before-completion`、**`archify`（部署拓扑）** | GitLab、Sentry、阿里云 |

**后端 MCP（Postgres / Sentry / 阿里云）按项目实际技术栈装，用不到就不装。**

**Archify 的一切 json 都在 `docs/99-tmp/`**：源规格 `<角色>-<任务>/<图名>.json`，收据用 `--out-dir <角色>-<任务>/03-receipts/`。**业务目录只留 html 和它旁边的 `.delivery.json`**（后者工具强制生成，`--out-dir` 搬不走）。

### 1.2 设计角色的工具：Playwright + 参考站

**没有需要单独安装的设计工具。** 设计角色的做法是「读对标、量数值、自己写 HTML」，靠内置 Read/Write/Edit/Bash 加 Playwright 就够。

| 要拿什么 | 怎么拿 |
|---|---|
| 对标站的截图、尺寸、字号、间距 | Playwright 打开公开页，量并截图 |
| 对标站的令牌（颜色/圆角/阴影） | `webfetch` 拿 HTML 与内联 CSS，或浏览器里看 computed style |
| 登录态页面 | **拿不到**，找编排者要截图或线上 CSS（见 design skill 4.3） |

**Playwright 的浏览器内核要用 `webapp-testing` skill 那套装法**，装不上时报编排者——不要临时 `npm i playwright` 绕过（版本与内核不匹配会浪费一整轮）。

### 1.3 Archify（架构角色与运维角色出图）

**它是 skill + Node CLI，不是 MCP。** skill 让 agent 知道怎么画，CLI 负责校验和渲染。

**走代理，否则克隆会 300 秒超时。** 下面按 Clash 默认端口 7897 写，你自己的端口用 `nc -z 127.0.0.1 7897` 之类确认：

```bash
export https_proxy=http://127.0.0.1:7897
export http_proxy=http://127.0.0.1:7897

# 全局装（推荐）
npx -y skills@latest add https://archify.si --skill archify --agent opencode --global --copy --yes
```

**源必须是 `https://archify.si`，不是 `archify.si`。** 前者走 well-known 端点只拉 skill 本体（203 个文件），后者会被当成 git 仓库去克隆，直接报 `repository 'archify.si' does not exist`。也不要写 `tt-a1i/archify`——仓库 141 MB，大概率超时。

装到 `~/.agents/skills/archify`。

**验证：**

```bash
node ~/.agents/skills/archify/bin/archify.mjs doctor
```

20 多项全 `[ok]` 才算装好（Node 版本、11 个 renderer、schema、viewer 运行时）。

**怎么用：** 填一份 JSON 描述结构，跑 `finalize`，它做四个校验（schema / 交付 / 产物 / 真实浏览器渲染）。

```bash
node ~/.agents/skills/archify/bin/archify.mjs finalize architecture \
  docs/99-tmp/架构-<任务>/architecture.json \
  docs/03-架构/02-架构图示/v<版本>/01-<短名>_总览_v<版本>.html --quality showcase --json \
  --out-dir docs/99-tmp/架构-<任务>/03-receipts/
```

**四个校验全过才算交付。** 过了还要看返回里的 `visualReviewRecommendation`——有交叉连线就按它给的 hints 调坐标重跑，最多两轮。**校验过了不等于图好看。**

| 项 | 说明 |
|---|---|
| 产物 | **单个自包含 HTML**（约 850 KB），零依赖，`file://` 直接打开 |
| 附带 | `.finalize.json` + `.browser-check.json` 交付凭据 |
| 导出 | PNG / JPEG / WebP / SVG（双主题）/ WebM（带运动） |
| 运行依赖 | Node.js ≥ 18，无其他依赖 |
| 输出位置 | 架构角色 → `docs/03-架构/02-架构图示/`、`03-架构/03-状态机/`、`03-架构/06-ER图/`（三者恒为目录，文件名带序号，不建 `index.html`）；运维角色 → `docs/06-运维/02-部署拓扑/` |

**10 种图型**：架构、工作流、时序、数据流、生命周期、ERD、类图、树、时间线、瀑布。

**两条硬约束：**

| 约束 | 值 |
|---|---|
| 节点数 | **8–12 个**，超过就拆图 |
| 画布宽 | ≤ 1240px（宽高比 ≥ 1.55 时可到 1790px）；再宽文字会小到读不了 |

**它不是绘图编辑器，也不是 Mermaid 换皮。** 官方定位是「把技术意图变成可沟通的产物」——不做拖拽精修，不做托管分享，不是无限画布。复杂到 40 个节点以上，该拆成多张图。

**我们只用它画三种东西：**

| 图 | Archify 类型 | 产物 | 谁产出 |
|---|---|---|---|
| 架构图示（逻辑架构 + 系统上下文） | `architecture` | `03-架构/02-架构图示/v<版本>/01-<短名>_总览_v<版本>.html` | 架构角色 |
| 状态机 | `lifecycle` | `03-架构/03-状态机/v<版本>/01-<实体>_状态机_v<版本>.html`（每个实体一张，恒为目录） | 架构角色 |
| ER 图（全字段表结构） | `erd` | `03-架构/06-ER图/v<版本>/01-<域>_ER图_v<版本>.html`（一张 8–12 表） | 架构角色 |
| 部署拓扑（测试 + 生产，各一个区域 + 私网） | `architecture` + `engineering_profile: deployment-ownership` | `06-运维/02-部署拓扑/01-<环境>_部署拓扑.html` | 运维角色 |

**一次 `finalize` 只能出一种图。** Archify 的 `meta.views` 是同一张图的聚焦切换（比如只高亮某几个节点），不是把架构图和状态机拼在一起——两者 schema 完全不同。所以架构、状态机、ER 是三个独立文件。

**流程时序图仍然用 Mermaid 写在 `03-架构/01-系统架构/v<版本>/01-*.md` 里。** 它数量多、改得勤、要对着读，做成 HTML 不划算。
