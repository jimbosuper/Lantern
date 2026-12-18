---
title: Agent 工作流目录
---

# Agent 工作流目录

**一套 AI SDLC（AI 软件开发生命周期）研发流程规范。** 它把产品、设计、架构、开发、测试、审查、运维七个角色写成可执行的岗位规则，用**三个阶段、四道门（六个固定停点，外加阶段 2 每个开发波次一次试看）**把人和 AI 的分工钉死，并把本地环境、阿里云 ECS、本地 GitLab、CI/CD 与飞书机器人纳入同一张交付总图。

**AI SDLC 软件研发流程总图（交互版）**

<div class="project-embed embed-sdlc">
  <iframe src="/workflow/ai-sdlc.html" title="AI SDLC 软件研发流程" loading="lazy"></iframe>
</div>

下表是全部 7 份文档，点标题进正文；左侧边栏是同一套顺序。

| # | 文档 | 装到哪 | 讲什么 |
| --: | --- | --- | --- |
| 0 | [00-内容导读](/workflow/00-内容导读.html) | 读完就懂 | 装什么、怎么让 AI 装、装完怎么用 |
| 1 | [01-全局AGENTS模板](/workflow/01-全局AGENTS模板.html) | `~/.config/opencode/AGENTS.md` | 行为底线、任务分级、四道门 |
| 2 | [02-subagent模板](/workflow/02-subagent模版.html) | 拆成 8 个文件进 `~/.config/opencode/agents/` | 1 个主 agent + 7 个角色，各自的系统提示词 |
| 3 | [03-skill与mcp模板](/workflow/03-skill与mcp模板.html) | 按表装配 | 每角色用哪个 skill、连哪个 MCP |
| 4 | [04-项目AGENTS模板](/workflow/04-项目AGENTS模板.html) | 每个项目复制成 `AGENTS.md` | 项目特有的事实与命令 |
| 5 | [05-docs文档模板](/workflow/05-docs文档模板.html) | 不装，查用 | `docs/` 下每份文档写哪几节 |
| 6 | [06-项目目录模板](/workflow/06-项目目录模板.html) | 不装，查用 | 目录怎么建、怎么裁剪 |

**1–3 是全局的，装一次；4 每个项目装一次；5、6 查用。**
