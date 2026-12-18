---
title: "GitHub Actions测试流水线与治理"
category: "06-测试"
---

# GitHub Actions测试流水线与治理

> 这篇从测试视角讲 GitHub Actions：它解决什么问题、和运维部署流水线怎么分工，然后从最小 workflow 开始，逐步加上触发与并发、阶段依赖、并行缓存矩阵与分片、JUnit/Allure/覆盖率报告、Flaky 治理、分支保护与度量，最后用一条订单服务流水线从 22 分钟压到 9 分钟以内的案例收尾。

> 学完能独立设计并维护一条可复现的 PR 测试流水线：控制触发与权限，用 `needs` 编排失败即停，用缓存和分片压时间，把报告和失败现场稳定归档，并把 Flaky 测试和必需检查纳入治理。

## 一、定位与边界

![GitHub Actions测试流水线与治理技术全景](./assets/04-GitHub%20Actions测试流水线与治理/01-技术全景.svg)

> 核心判断：测试流水线是一条“变更闸门”——在固定环境里对每次变更给出快速、可信、可追溯的通过或失败结论；部署流水线是“发布通道”，负责把已通过测试的不可变制品送进环境。两者共享制品与证据，但不混在同一个职责里。

### 1.1 测试视角 CI 解决什么问题

本地能跑不代表合并后能跑：机器差异、环境变量、数据库版本、遗留数据都会让问题在合并后才暴露。CI 把测试放进每次变更必经的干净环境，并顺手产出四类证据：

| 目标 | 具体表现 | 对应机制 |
|---|---|---|
| 快速反馈 | 5–10 分钟内知道能否合并 | 阶段划分、并行、缓存、测试分片 |
| 环境一致 | 每台 runner 都是全新系统 | 固定 runner 镜像、锁文件、服务容器 |
| 失败可查 | 失败能定位到用例与日志 | JUnit、HTML 报告、trace、制品保留 |
| 门禁可信 | 主干不被红测试或 flaky 污染 | 必需检查、分支保护、Flaky 治理 |

### 1.2 与 07-运维 部署流水线的边界

| 维度 | 测试流水线（本篇） | 部署流水线（07-运维） |
|---|---|---|
| 触发 | PR、push main、每日定时、release 前 | 合入 main 后、打 tag、人工批准 |
| 回答的问题 | 这次变更能不能合并 | 这个制品能不能进测试/生产环境 |
| 主要动作 | 安装依赖、跑测试、上传报告 | 构建镜像、推仓库、改环境、健康检查、回滚 |
| 凭证 | 只读代码 + 少量 checks 权限 | 环境密钥、仓库推送、OIDC 云凭证 |
| 失败处理 | 阻断合并、提示修复 | 停止发布、自动或人工回滚 |
| 产物 | 测试报告、覆盖率、trace | 镜像 digest、部署清单、发布记录 |

![与 07-运维 部署流水线的边界](./assets/04-GitHub%20Actions测试流水线与治理/02-与-07-运维-部署流水线的边界.svg)

> 版本基线（2026-11）：`ubuntu-24.04` GitHub 托管运行器、Node.js 22 LTS、pnpm 10、Vitest 3.2、Playwright 1.56；Actions 版本 `actions/checkout@v5`、`actions/setup-node@v5`、`actions/cache@v4`、`actions/upload-artifact@v4`、`actions/download-artifact@v4`、`pnpm/action-setup@v4`、`dorny/test-reporter@v2`。

> 边界：测试流水线只证明“这个提交在受控环境中通过了这些检查”，不证明线上无缺陷，也不执行生产变更。数据库迁移、云资源、Kubernetes 发布、密钥轮换放在 07-运维；测试流水线里不出现生产凭证，需要云资源时走临时 OIDC 或本地服务容器。

## 二、最小可运行 workflow

先让一条 PR 流水线真的跑起来：检出代码、装依赖、类型检查、跑单元测试。能复现以后再谈优化。

### 2.1 文件与脚本

```yaml
# .github/workflows/test.yml
name: test

on:
  pull_request:
  push:
    branches: [main]

permissions:
  contents: read

jobs:
  test:
    runs-on: ubuntu-24.04
    timeout-minutes: 15
    steps:
      - uses: actions/checkout@v5
      - uses: actions/setup-node@v5
        with: { node-version: 22, cache: npm }
      - run: npm ci
      - run: npm run typecheck
      - run: npm run test:ci
```

```json
// package.json（关键脚本）
{
  "scripts": {
    "typecheck": "tsc --noEmit",
    "test": "vitest run",
    "test:ci": "vitest run --reporter=default --reporter=junit --outputFile.junit=junit/unit.xml"
  }
}
```

`npm ci` 必须配合已提交的 `package-lock.json`，比 `npm install` 更快且不会悄悄改依赖版本。`timeout-minutes` 是必填习惯，防止挂起的测试吃满 6 小时默认上限。

### 2.2 本地检查与首次运行

```bash
# 终端：项目根目录，本地静态检查 workflow
brew install actionlint
actionlint .github/workflows/test.yml
npm run test:ci
```

预期输出（`actionlint` 无输出即通过；测试输出节选）：

```text
 ✓ tests/order.test.ts (12 tests) 18ms
 Test Files  6 passed (6)
      Tests  48 passed (48)
   Duration  2.31s
```

推分支后在 GitHub 上查看运行：

```bash
# 终端：项目根目录
gh run watch
gh run view --log-failed
```

预期输出（节选）：

```text
* test (push) #128 [queued] 0s
* test (push) #128 [in_progress] test: lint/typecheck...
✓ test (push) #128 [completed] 1m42s
```

> 边界：最小 workflow 只跑单测和类型检查，不能替代集成与 E2E；它适合作为新仓库第一天的骨架。不要在 workflow 里写业务脚本逻辑，测试命令收进 `package.json`，本地与 CI 跑同一条命令。

## 三、触发器、权限与并发控制

### 3.1 触发事件选择

| 事件 | 推荐配置 | 用途 | 注意 |
|---|---|---|---|
| `pull_request` | 默认 `opened/synchronize/reopened` | PR 门禁 | `github.sha` 是合并提交；fork PR 只有只读 token |
| `push` | `branches: [main]` | 合并后验证与产制品 | 不要在这里取消正在跑的 main 验证 |
| `schedule` | `cron: '0 18 * * *'`（UTC） | 夜间全量与 Flaky 检测 | 只有默认分支生效，可能延迟 |
| `workflow_dispatch` | 可选 `inputs` | 手动补跑与发布前验证 | 权限跟随触发人 |
| `release` | `types: [published]` | 发布前全量套件 | 与 `push` 套件共享代码 |
| `merge_group` | 启用合并队列时必加 | 合并队列验证 | 漏加会导致队列永远等待 |

`pull_request` 默认会在 PR 的合并提交上运行；如果想测 PR 分支自己的提交，用 `actions/checkout@v5` 配合 <span v-pre>`ref: ${{ github.event.pull_request.head.sha }}`</span>。不要为了拿密钥把事件换成 `pull_request_target` 再检出 PR 代码——那等于把仓库凭证交给外部提交者。

### 3.2 最小权限与 fork PR

工作流默认的 `GITHUB_TOKEN` 权限可能偏大，显式收窄到只读，需要写 checks 的 job 单独加：

```yaml
# .github/workflows/junit.yml（片段）
permissions:
  contents: read
  checks: write
```

fork PR 拿不到仓库 Secrets，且 token 默认只读，`checks: write` 会报 `Resource not accessible by integration`。需要 PR 注解时，只对同仓库分支启用 `dorny/test-reporter`，fork PR 降级为 artifact 与 job summary。

### 3.3 并发控制

同一个 PR 连续推送时，旧运行没有意义，直接取消；main 与夜间任务按事件分组，不能被 PR 顶掉：

```yaml
# .github/workflows/test.yml（片段）
concurrency:
  group: test-${{ github.workflow }}-${{ github.event_name }}-${{ github.ref }}
  cancel-in-progress: ${{ github.event_name == 'pull_request' }}
```

| 场景 | group 效果 | cancel-in-progress |
|---|---|---|
| 同一 PR 连推 3 次 | 同一 ref，后到取消先到 | `true` |
| main push 与 nightly 同时 | 事件名不同，互相独立 | `false` |
| PR 更新与 main 验证 | ref 不同，互不影响 | 按事件判断 |

> 边界：`cancel-in-progress` 取消旧运行后，旧运行上的必需检查会显示 cancelled；只要新运行还在跑，分支保护仍会等待最新一次结果。若 job 内部有副作用（上传 release 制品、写外部系统），不要对它开启取消。

## 四、阶段划分与依赖

### 4.1 阶段顺序与失败即停

原则是“便宜的检查先跑，慢的检查后跑，失败就停”。静态检查 1 分钟出结果，不该等到 E2E 跑完 8 分钟才发现类型错误。

![阶段顺序与失败即停](./assets/04-GitHub%20Actions测试流水线与治理/03-阶段顺序与失败即停.svg)

### 4.2 用 needs 串联

```yaml
# .github/workflows/test.yml（片段）
jobs:
  static:
    runs-on: ubuntu-24.04
    timeout-minutes: 10
    steps:
      - uses: actions/checkout@v5
      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@v5
        with: { node-version: 22, cache: pnpm }
      - run: pnpm install --frozen-lockfile
      - run: pnpm lint && pnpm typecheck

  unit:
    needs: static
    runs-on: ubuntu-24.04
    timeout-minutes: 12
    steps:
      - uses: actions/checkout@v5
      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@v5
        with: { node-version: 22, cache: pnpm }
      - run: pnpm install --frozen-lockfile
      - run: pnpm vitest run --coverage --reporter=default --reporter=junit --outputFile.junit=junit/unit.xml

  integration:
    needs: static
    runs-on: ubuntu-24.04
    timeout-minutes: 15
    services:
      postgres:
        image: postgres:16-alpine
        env: { POSTGRES_PASSWORD: test, POSTGRES_DB: orders }
        ports: ['5432:5432']
        options: >-
          --health-cmd "pg_isready -U postgres" --health-interval 5s
          --health-timeout 3s --health-retries 10
    env:
      DATABASE_URL: postgres://postgres:test@127.0.0.1:5432/orders
    steps:
      - uses: actions/checkout@v5
      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@v5
        with: { node-version: 22, cache: pnpm }
      - run: pnpm install --frozen-lockfile
      - run: pnpm vitest run tests/integration --reporter=junit --outputFile.junit=junit/integration.xml

  contract:
    needs: static
    runs-on: ubuntu-24.04
    timeout-minutes: 10
    steps:
      - uses: actions/checkout@v5
      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@v5
        with: { node-version: 22, cache: pnpm }
      - run: pnpm install --frozen-lockfile
      - run: pnpm vitest run tests/contract --reporter=junit --outputFile.junit=junit/contract.xml
```

要点：`needs: static` 让单元、集成、契约并行起步；任何一个失败，尚未开始的 `e2e`（`needs: static` 或更后面的阶段）不启动，从而失败即停。服务容器只在本 job 生命周期内存在，每次都是干净数据库。

### 4.3 始终收集报告与 gate 汇总

测试失败时也要上传报告和 trace，所以上传步骤写 `if: always()`。分支保护只认一个稳定的必需检查 `gate`：

```yaml
  gate:
    if: always()
    needs: [static, unit, integration, contract, e2e, merge-reports]
    runs-on: ubuntu-24.04
    steps:
      - name: 检查上游结果
        run: |
          if echo '${{ toJSON(needs) }}' | grep -Eq '"result": "(failure|cancelled)"'; then
            echo "存在失败或被取消的阶段"; exit 1
          fi
          echo "全部测试阶段通过"
```

`gate` 用 `if: always()` 保证即使上游失败也会运行并给出明确失败结论；只把 `gate` 设为必需检查，以后增删内部 job 不用改分支保护。需要保留全部阶段报告时，各 job 在同一个 workflow run 内上传 artifacts 即可。

> 边界：`paths` 或 `paths-ignore` 过滤会让被跳过的 workflow 不产生 `gate` 状态，PR 会一直卡在 “Expected — Waiting for status to be reported”。如果 `gate` 是必需检查，要么不加路径过滤，要么让 `gate` 永远运行并在内部根据变更类型跳过重活。

## 五、并行、缓存、矩阵与分片

### 5.1 并行粒度

拆 job 的收益来自关键路径变短，代价是每个 job 重复 checkout、装依赖和冷启动。经验规则：单 job 超过 10 分钟、或耗时差 3 倍以上的阶段才值得拆；拆完用缓存把重复安装压到 20–40 秒。

| 手段 | 压缩的是 | 典型收益 | 代价 |
|---|---|---|---|
| 阶段并行 | 关键路径 | 单元/集成/契约同时跑 | 更多 runner 并发 |
| 依赖缓存 | 安装时间 | 每次省 30–90 秒 | 缓存失效时要回退重装 |
| 测试分片 | 单个慢套件 | E2E 8 分钟拆 4 片约 2.5 分钟 | 需要合并报告、可能不均 |
| 构建缓存 | 编译与打包 | 大型 TS/Java 工程明显 | 配置与调优成本 |

### 5.2 缓存

| 缓存对象 | 配置 | key 依据 | 失效场景 |
|---|---|---|---|
| npm / pnpm 依赖 | `setup-node` 的 `cache: npm/pnpm` | lockfile 哈希 | 换锁文件、换包管理器版本 |
| Playwright 浏览器 | `actions/cache@v4` | 操作系统 + lockfile 哈希 | 升级 Playwright、换浏览器 |
| 构建产物 | `actions/cache@v4` | 源码哈希 + 工具链版本 | 缓存内容不可变，key 变了自动重建 |

```yaml
# .github/workflows/e2e.yml（片段）
      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@v5
        with: { node-version: 22, cache: pnpm }
      - uses: actions/cache@v4
        with:
          path: ~/.cache/ms-playwright
          key: playwright-${{ runner.os }}-${{ hashFiles('pnpm-lock.yaml') }}
      - run: pnpm exec playwright install --with-deps chromium
```

注意三点：`pnpm/action-setup` 必须放在 `setup-node` 之前，否则 `cache: pnpm` 找不到可执行文件；缓存 key 不可覆盖，改了内容要换 key；不要缓存 `.env`、token 或 `node_modules` 这类与平台绑定的目录。fork PR 的缓存与基础仓库隔离，不会继承 main 的写入，这是安全设计，不是故障。

### 5.3 矩阵

矩阵用于多版本兼容（如 Node 22 与 24）和按浏览器验证；兼容性矩阵放夜间或 main，PR 只跑主版本，避免 PR 耗时翻倍：

```yaml
# .github/workflows/test.yml（片段）
  compat:
    if: github.event_name != 'pull_request'
    runs-on: ubuntu-24.04
    strategy:
      fail-fast: false
      matrix:
        node: [22, 24]
    steps:
      - uses: actions/checkout@v5
      - uses: actions/setup-node@v5
        with: { node-version: ${{ matrix.node }}, cache: npm }
      - run: npm ci && npm test
```

PR 上矩阵用 `fail-fast: true` 尽快停；夜间兼容性矩阵用 `fail-fast: false`，一次看全所有版本的问题。

### 5.4 测试分片与报告合并

Playwright 原生支持分片：`--shard=当前片/总片数`。每个分片用 `blob` reporter 输出二进制结果，最后一个 job 用 `playwright merge-reports` 合成一份 HTML 报告：

```yaml
# .github/workflows/test.yml（片段）
  e2e:
    needs: static
    runs-on: ubuntu-24.04
    timeout-minutes: 20
    strategy:
      fail-fast: false
      matrix:
        shard: [1, 2, 3, 4]
    steps:
      - uses: actions/checkout@v5
      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@v5
        with: { node-version: 22, cache: pnpm }
      - run: pnpm install --frozen-lockfile
      - uses: actions/cache@v4
        with:
          path: ~/.cache/ms-playwright
          key: playwright-${{ runner.os }}-${{ hashFiles('pnpm-lock.yaml') }}
      - run: pnpm exec playwright install --with-deps chromium
      - run: pnpm exec playwright test --shard=${{ matrix.shard }}/4 --grep-invert @quarantine
      - if: always()
        uses: actions/upload-artifact@v4
        with:
          name: blob-report-${{ matrix.shard }}
          path: blob-report/
          retention-days: 7

  merge-reports:
    needs: e2e
    if: always()
    runs-on: ubuntu-24.04
    steps:
      - uses: actions/checkout@v5
      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@v5
        with: { node-version: 22, cache: pnpm }
      - run: pnpm install --frozen-lockfile
      - uses: actions/download-artifact@v4
        with:
          pattern: blob-report-*
          path: blob-report
          merge-multiple: true
      - run: pnpm exec playwright merge-reports --reporter=html blob-report
      - run: pnpm exec playwright merge-reports --reporter=json blob-report > playwright-report.json
      - run: node scripts/flaky-report.mjs
      - if: always()
        uses: actions/upload-artifact@v4
        with:
          name: playwright-html-report
          path: playwright-report/
          retention-days: 7
```

`playwright.config.ts` 中配置 `reporter: process.env.CI ? [['blob'], ['github']] : 'list'`；本地用 `npx playwright test --shard=1/2` 可预览分片分布。Vitest 同样支持分片：`vitest run --shard=1/3`，适合用例多且均衡的单元套件。

> 边界：分片按测试文件与内部调度切分，不保证 4 片耗时完全相同；出现 1 片 5 分钟、其余 2 分钟时先检查是否有一个巨型 spec 文件，再决定拆分用例还是调整片数。分片不是越多越好，3–4 片后收益递减，startup 与浏览器启动成本会反超。

## 六、测试报告与制品

### 6.1 JUnit XML 与 PR 注解

JUnit XML 是通用格式，几乎所有测试运行器与报告平台都能读。单元/集成/契约每个 job 输出独立文件，再用 `dorny/test-reporter@v2` 在 Checks 里生成通过/失败列表：

```yaml
# .github/workflows/test.yml（片段）
  unit:
    permissions:
      contents: read
      checks: write
    steps:
      # ... 其他步骤同 4.2
      - if: always()
        uses: actions/upload-artifact@v4
        with:
          name: junit-unit
          path: junit/unit.xml
          retention-days: 7
      - if: always() && github.event.pull_request.head.repo.full_name == github.repository
        uses: dorny/test-reporter@v2
        with:
          name: unit-tests
          path: junit/unit.xml
          reporter: java-junit
```

预期 Check 输出：

```text
unit-tests — 48 passed, 0 failed, 0 skipped (2.1s)
```

### 6.2 Allure 报告

需要历史趋势与更丰富附件时用 Allure：`allure-playwright` 每个分片写 `allure-results/`，`merge-reports` 或独立 job 汇总后运行 `allure generate` 生成静态站点，作为 artifact 上传或发布到内部报告站点；历史趋势需要把上一份 `allure-report/history` 缓存到下一份报告。

```yaml
# .github/workflows/test.yml（片段，放在 merge-reports 之后）
      - uses: actions/download-artifact@v4
        with: { pattern: 'allure-results-*', path: allure-results, merge-multiple: true }
      - run: pnpm exec allure generate allure-results -o allure-report --clean
      - uses: actions/upload-artifact@v4
        with: { name: allure-report, path: allure-report/, retention-days: 14 }
```

### 6.3 覆盖率报告与阈值

单元测试输出 `lcov` 与 `json-summary`，同时设置全局阈值和变更行覆盖率阈值；后者防止新增代码大量无测试，而不被历史高覆盖率稀释：

```ts
// vitest.config.ts
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    coverage: {
      provider: 'v8',
      reporter: ['text-summary', 'lcov', 'json-summary'],
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.d.ts', 'src/server.ts'],
      thresholds: { lines: 80, branches: 75, functions: 80, statements: 80 },
    },
  },
});
```

```bash
# 终端：项目根目录
pnpm vitest run --coverage
uvx diff-cover coverage/lcov.info --compare-branch=origin/main --fail-under=80
```

预期输出（节选）：

```text
All files          |   82.41 |    78.12 |   84.05 |   82.41 |
-------------------|---------|----------|---------|---------|
Diff Coverage
Total:   18 lines
Missing: 2 lines
Coverage: 88%
```

diff-cover 需要完整 git 历史，checkout 时用 `fetch-depth: 0`。覆盖率 summary 可以追加到 `$GITHUB_STEP_SUMMARY`，阈值直接由 Vitest 的非零退出码把关。

### 6.4 失败现场保留

| 制品 | 何时上传 | 内容 | 保留 |
|---|---|---|---|
| JUnit XML | 总是 `if: always()` | 每阶段用例结果 | 7 天 |
| Playwright HTML 报告 | 合并后总是 | 失败用例、diff、附件索引 | 7 天 |
| `test-results/` | 仅失败 `if: failure()` | trace、视频、失败截图 | 7 天 |
| Allure 报告 | 合并后总是 | 趋势与详情 | 14 天 |

Playwright 配置里打开失败现场：`use: { trace: 'retain-on-failure', screenshot: 'only-on-failure', video: 'retain-on-failure' }`。`test-results/` 只包含按用例生成的 trace 与截图，体积可控；不要把 `node_modules/` 或整个工作区打包上传。

> 边界：`upload-artifact@v4` 的 artifact 名称在同一 workflow run 内不可重复，分片 job 必须把分片号放进名称（<span v-pre>`blob-report-${{ matrix.shard }}`</span>）。Artifact 计费与保留天数按仓库设置，失败现场保留 7 天足够复盘；不要把 Secrets 写进任何报告或 trace 附件。

## 七、Flaky 测试治理

### 7.1 检测：重试后通过就是 Flaky

`retries: 2` 能让 PR 变绿，但会把 Flaky 藏起来。正确做法是把“重试后通过”的用例单独统计出来，让它在报告里可见，而不是当没发生。Playwright JSON 报告把这类用例状态标为 `flaky`；用脚本汇总并写入 job summary：

```js
// scripts/flaky-report.mjs
import { appendFileSync, existsSync, readFileSync } from 'node:fs';

const file = process.env.PLAYWRIGHT_JSON_REPORT ?? 'playwright-report.json';
if (!existsSync(file)) { console.error(`找不到报告：${file}`); process.exit(1); }
const report = JSON.parse(readFileSync(file, 'utf8'));
const tests = [];
const walk = (suite, path) => {
  const next = suite.title ? [...path, suite.title] : path;
  for (const spec of suite.specs ?? []) for (const test of spec.tests ?? []) {
    if (test.status !== 'skipped') tests.push({ status: test.status, title: [...next, spec.title].join(' › ') });
  }
  for (const child of suite.suites ?? []) walk(child, next);
};
for (const suite of report.suites ?? []) walk(suite, []);
const flaky = tests.filter((t) => t.status === 'flaky');
const rate = tests.length ? (flaky.length / tests.length) * 100 : 0;
const md = ['## Flaky 测试报告', '', `- 执行用例：${tests.length}`, `- 重试后通过：${flaky.length}`,
  `- Flaky 率：${rate.toFixed(2)}%`, ...flaky.map((t) => `- [ ] ${t.title}`), ''].join('\n');
appendFileSync(process.env.GITHUB_STEP_SUMMARY ?? 'flaky-summary.md', `${md}\n`);
console.log(md);
if (rate > Number(process.env.FLAKY_THRESHOLD ?? '1')) process.exit(1);
```

```bash
# 终端：项目根目录，生成 JSON 报告后汇总
PLAYWRIGHT_JSON_REPORT=playwright-report.json node scripts/flaky-report.mjs
```

预期输出（节选，率超阈值时退出码 1）：

```text
## Flaky 测试报告

- 执行用例：48
- 重试后通过：2
- Flaky 率：4.17%
- [ ] 订单列表 › 筛选后分页 › 应保留筛选条件
- [ ] 订单详情 › 备注保存 › 并发编辑提示
```

### 7.2 隔离：打标签、出 PR 门禁、设到期

确认是 Flaky 且短时间修不了的用例：在测试标题加 `@quarantine`，`e2e` job 加 `--grep-invert @quarantine` 把它排除出 PR 门禁；夜间任务单独 `--grep @quarantine --repeat-each=3` 复现。登记文件 `e2e/quarantine.json` 必须写 `owner`、`ticket`、`expires`（不超过 14 天），另写校验脚本放 CI，过期未处理直接失败。修好后删除标签、删除登记、在 PR 描述写根因。

### 7.3 夜间重跑与责任人

```yaml
# .github/workflows/nightly.yml（片段）
on:
  schedule:
    - cron: '0 18 * * *'   # 北京时间次日 02:00
  workflow_dispatch:

jobs:
  full:
    runs-on: ubuntu-24.04
    timeout-minutes: 40
    steps:
      - uses: actions/checkout@v5
      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@v5
        with: { node-version: 22, cache: pnpm }
      - run: pnpm install --frozen-lockfile
      - run: pnpm exec playwright install --with-deps chromium
      - run: pnpm exec playwright test --grep @quarantine --repeat-each=3 --reporter=json
        env:
          PLAYWRIGHT_JSON_OUTPUT_NAME: quarantine-report.json
      - run: node scripts/flaky-report.mjs
        env:
          PLAYWRIGHT_JSON_REPORT: quarantine-report.json
          FLAKY_THRESHOLD: '100'   # 夜间隔离套件只做复现，阈值不阻断
```

责任人用 `CODEOWNERS` 把 `tests/**` 与 `e2e/**` 映射到具体小组，再在登记文件里细化到人。夜间失败自动开 issue，标题带测试名，正文带 Actions 运行链接与 trace 链接；超过 14 天未修复由质量负责人升级。修复时限建议：`@quarantine` 7 天内定位根因，14 天内修复或删除（如果测试本身无价值）。

### 7.4 度量与门禁

| 指标 | 定义 | 数据来源 | 目标 |
|---|---|---|---|
| Flaky 率 | 重试后通过的用例数 / 执行用例数 | Playwright JSON + `flaky-report.mjs` | < 1%（PR），< 0.5%（main） |
| 隔离用例数 | 当前 `@quarantine` 数量 | 登记文件 | ≤ 3 且无过期 |
| 修复周期 | 隔离到移除的中位天数 | 登记文件 + git 历史 | ≤ 7 天 |
| 首跑通过率 | 首次运行即全绿的 PR 占比 | Actions API / 运行记录 | ≥ 85% |

> 边界：重试只应对已确认的基础设施抖动（网络、容器启动、第三方沙箱）设置，并且重试次数与耗时必须计入报告；对断言不稳定、等待不充分的测试，重试是在掩盖 bug。Flaky 率高于 1% 时先停掉新功能合入的自动重试，集中清理一周。

## 八、质量门禁、分支保护与测试度量

### 8.1 必需检查与合并队列

分支保护（或 Rulesets）里只把 `gate` 设为必需状态检查，同时开启：要求 PR、至少 1 个批准、过期批准失效、对话解决、禁止强推。不要逐个把 `unit`、`e2e` 设为必需，否则每次拆 job 都要改保护规则。如果开启 GitHub Merge Queue，workflow 必须加：

```yaml
# .github/workflows/test.yml（on 片段）
on:
  pull_request:
  push:
    branches: [main]
  merge_group:
```

合并队列会以 `merge_group` 事件对队列中的合并结果重新跑 `gate`，通过后自动合入。漏掉 `merge_group` 时，PR 会卡在 “Expected — Waiting for status to be reported”。

### 8.2 门禁分层

| 层 | 何时跑 | 跑什么 | 是否阻断 |
|---|---|---|---|
| PR 快速门禁 | 每次 push | 静态、单元、集成、契约、E2E 冒烟（排除 `@quarantine`） | 阻断合并 |
| main 验证 | 合入 main | 同 PR 全量 + 兼容性矩阵 | 阻断后续发布 |
| 夜间全量 | 每日定时 | 全量 E2E、隔离用例复现、Flaky 统计 | 不阻断合并，开 issue |
| 发布前门禁 | release / tag | 全量 + 冒烟部署验证（交部署流水线） | 阻断发布 |

### 8.3 测试度量

| 指标 | 计算方式 | 目标 | 用途 |
|---|---|---|---|
| PR 反馈时长 | PR 触发到 `gate` 结束的 P50/P90 | P50 ≤ 10 分钟，P90 ≤ 15 分钟 | 判断流水线是否拖慢开发 |
| 首跑通过率 | 未重试即通过的运行 / 总运行 | ≥ 85% | 识别 Flaky 与环境问题 |
| Flaky 率 | 见 7.4 | < 1% | 评估测试可信度 |
| 变更行覆盖率 | diff-cover 结果 | ≥ 80% | 防止新增代码无测试 |
| 逃逸缺陷数 | 合并后由测试遗漏发现的问题 | 每月复盘 | 评估套件有效性 |
| 流水线成本 | 运行分钟数 / 有效 PR | 环比不显著上升 | 控制并发与分片规模 |

### 8.4 流水线配置治理

- `.github/workflows/**` 放进 `CODEOWNERS`，改动必须由平台或测试负责人评审；
- 所有第三方 Action 锁定到完整 commit SHA（Dependabot 负责升级 PR），只读权限，禁止 `pull_request_target` 检出不可信代码；
- `actionlint` 作为本地与 CI 检查，避免 YAML 语法与表达式错误进入主分支；
- 工作流里只引用 Secrets 变量名，不打印、不写入报告；部署凭证不进入测试 workflow；
- 测试命令统一收在 `package.json` 脚本里，workflow 只负责编排。

> 边界：门禁的目标是拦住真实问题，不是让所有指标好看。覆盖率阈值、Flaky 阈值、超时时间都要按团队基线设，过严会催生绕过（加豁免、狂点重跑），过松则失去意义；每次调整阈值在 PR 里写原因。

## 九、常见故障排查

| 现象 | 常见原因 | 第一条检查 |
|---|---|---|
| workflow 没触发 | 分支过滤不匹配、`schedule` 不在默认分支、YAML 缩进错 | `actionlint .github/workflows/*.yml`；看 Actions 页是否有该 workflow |
| PR 一直等待必需检查 | 使用了 `paths` 过滤被跳过，或检查名与分支保护不一致 | `gh pr checks` 看缺哪个上下文；对照 `gate` job 名 |
| `Resource not accessible by integration` | 缺少 `checks: write` 或 fork PR 只读 token | 看 job 的 `permissions` 与 PR 是否来自 fork |
| `pnpm: command not found` / 缓存报错 | `pnpm/action-setup` 放在 `setup-node` 之后 | 调整 step 顺序，确认 `cache: pnpm` |
| 缓存命中率低 | lockfile 改动、key 不含 OS 或工具版本、fork PR 隔离 | 看日志 `Cache restored from key` 与 `Cache not found` |
| Playwright 浏览器缺失 | 未执行 `playwright install --with-deps` 或缓存了错误版本 | `ls ~/.cache/ms-playwright` 与 `pnpm exec playwright --version` |
| 测试偶发超时 | 等待条件写死、服务未就绪、runner 资源不足 | `gh run view --log-failed` 看最后 50 行；`timeout-minutes` 是否过短 |
| 集成测试连不上数据库 | 服务容器健康检查未配、用了 `localhost` 而应 `127.0.0.1` | 检查 `services.postgres.options` 与 `DATABASE_URL` |
| `upload-artifact` 报名称冲突 | 矩阵或分片 job 用了相同 artifact 名 | 名称加 <span v-pre>`${{ matrix.shard }}`</span> 或阶段前缀 |
| `merge-reports` 找不到报告 | 下载时没开 `merge-multiple`，或路径不对 | 检查 `download-artifact` 的 `pattern` 与 `path: blob-report` |
| 合并队列 PR 卡住 | workflow 未监听 `merge_group` | 看 `on:` 是否包含 `merge_group` |
| `npm ci` 报 lockfile 不一致 | 改了 `package.json` 没更新锁文件 | 本地 `npm install` 后提交 `package-lock.json` |
| 输出中文乱码或时间断言失败 | runner 时区/编码与本地不同 | 设 `TZ=Asia/Shanghai`，测试里固定时间而非依赖系统时区 |
| 流水线突然变慢 | 缓存失效、分片不均、某个 job 等待服务健康检查 | 看每个 job 耗时对比上次，`gh run view --json jobs` |

```bash
# 终端：项目根目录
actionlint .github/workflows/*.yml
gh run list --workflow=test.yml --limit 5
gh run view <run-id> --log-failed
gh pr checks
```

> 边界：排查先看“哪个 job 的哪一步失败”，不要一上来重跑。重跑只在确认是基础设施抖动时使用；连续两次同一步失败按真实失败处理。

## 十、最佳实践案例

![GitHub Actions测试流水线与治理案例执行流程](./assets/04-GitHub%20Actions测试流水线与治理/04-案例执行流程.svg)

### 10.1 案例背景

订单服务仓库是一个 pnpm workspace：`apps/api`（TypeScript + Fastify）、`apps/web`（React）、`tests/`（Vitest 单元/集成/契约 + Playwright E2E 48 条）。原先只有一个串行 job：装依赖、lint/typecheck、单元、集成、契约、E2E 全跑完再上传日志，平均 22 分钟；PR 排队时经常 30 分钟以上。E2E `retries: 2` 让红转绿成为常态，团队说不清 Flaky 有多少；失败时只有一段几千行日志，没有 trace。

目标：PR 门禁 P50 压到 9 分钟以内，E2E 覆盖不减少，Flaky 可见且可隔离，失败现场可下载，分支保护只认一个 `gate`。

### 10.2 案例实操

改造前后对比：

| 项目 | 改造前 | 改造后 |
|---|---|---|
| 任务编排 | 单 job 串行 22 分钟 | `static` 后并行：单元/集成/契约/E2E 4 片 |
| 依赖安装 | 每次 2.5 分钟无缓存 | pnpm 缓存 + 锁文件命中，约 35 秒 |
| Playwright 浏览器 | 每次重新下载 | `~/.cache/ms-playwright` 按 lockfile 缓存 |
| E2E 48 条 | 单进程 8.5 分钟 | `--shard=N/4`，最慢分片约 4.9 分钟 |
| 报告 | 只有日志 | JUnit + blob 合并 HTML + 失败 trace 7 天 |
| Flaky | 重试掩盖 | JSON 汇总 + `@quarantine` 登记，夜间复现 |
| 必需检查 | 无 | 只有 `gate`，允许合并队列 |

改造后的 `.github/workflows/test.yml` 由三份已给代码拼成：第 4.2 节的 `static`、`unit`、`integration`、`contract`，第 5.4 节的 `e2e`（`needs: static`，4 分片）与 `merge-reports`，第 4.3 节的 `gate`。案例只额外补上文件头与两处项目化配置：

```yaml
# .github/workflows/test.yml（案例的头部）
name: test
on:
  pull_request:
  push:
    branches: [main]
  merge_group:

concurrency:
  group: test-${{ github.workflow }}-${{ github.event_name }}-${{ github.ref }}
  cancel-in-progress: ${{ github.event_name == 'pull_request' }}

permissions:
  contents: read
```

```ts
// playwright.config.ts（案例片段）
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: true,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['blob'], ['github']] : 'list',
  use: {
    baseURL: 'http://127.0.0.1:4173',
    trace: 'retain-on-failure', screenshot: 'only-on-failure', video: 'retain-on-failure',
  },
  webServer: {
    command: 'pnpm --filter web preview --port 4173 --strictPort',
    url: 'http://127.0.0.1:4173',
    reuseExistingServer: !process.env.CI,
  },
});
```

配套改动：Playwright 配置 `retries: CI ? 1 : 0`、`fullyParallel: true`；`merge-reports` 额外把 blob 合并为 `playwright-report.json` 供 `flaky-report.mjs` 读取；`@quarantine` 用例 3 条登记在 `e2e/quarantine.json`，由 `scripts/check-quarantine.mjs` 校验过期；分支保护只勾选 `gate`，开启合并队列；fork PR 关闭 `dorny/test-reporter`，保留 JUnit artifact 与 summary。

运行结果（一次典型 PR 的各 job 耗时，来自 Actions 时间线）：

```text
static            2.2m   (缓存安装 0.6m + lint/typecheck 1.6m)
unit              1.9m   ┐
integration       3.5m   ├─ 与 e2e 并行
contract          1.4m   ┘
e2e (1/4)         4.6m   ┐
e2e (2/4)         4.9m   ├─ 最慢分片 4.9m
e2e (3/4)         4.4m   │
e2e (4/4)         4.7m   ┘
merge-reports     0.6m
gate              0.2m
关键路径：2.2 + 4.9 + 0.6 + 0.2 + 调度 0.8 ≈ 8.7 分钟
```

该跑次 `flaky-report.mjs` 汇总为“执行用例 45、重试后通过 0、Flaky 率 0.00%”，带 `@quarantine` 的 3 条不进入 PR 分片。

### 10.3 案例结果

| 指标 | 改造前 | 改造后 |
|---|---|---|
| PR 门禁 P50 | 22.0 分钟 | 8.7 分钟（约 9 分钟） |
| PR 门禁 P90 | 31 分钟 | 11.2 分钟 |
| E2E 用例覆盖 | 48 条，含 3 条 flaky 被重试掩盖 | 48 条不变，3 条隔离后修复 2 条、删除 1 条无效用例 |
| Flaky 率 | 约 6.8%（估算，无统计） | 0.9%（月均） |
| 首跑通过率 | 71% | 89% |
| 失败定位时间 | 平均 40 分钟查日志 | 平均 8 分钟（HTML 报告 + trace） |
| 变更行覆盖率 | 无统计 | 门禁 ≥ 80%，上线后首月 86% |

复盘四个教训：

- 一开始把 `e2e` 的 `needs` 写成 `[static, unit, integration, contract]`，关键路径变成 `2.2 + 3.5 + 4.9 + 0.6` 超过 11 分钟；E2E 自带确定性 fixture 与本地 webServer，不需要等集成 job，改为 `needs: static` 后省下 3.5 分钟；
- `merge-reports` 最初下载 artifact 没写 `merge-multiple: true`，结果目录多了一层 `blob-report-1/`，`merge-reports` 报找不到报告；修正后一条命令合并；
- 某周 PR 频繁在 `gate` 处卡 “Waiting for status”，原因是给 workflow 加了 `paths-ignore: ['docs/**']`；去掉路径过滤，改为 `static` 内检测只有文档变更时输出提示并让 `gate` 照常通过；
- 合并队列试点后 PR 一直不进入队列，因为 `on:` 漏了 `merge_group`；补上后队列验证耗时 8.4 分钟，与 PR 门禁一致。

下一步是在 `compat` 夜间矩阵加入 Node 24，并把「变更行覆盖率」接入 `unit` 的 job summary，而不新增阻断点。
