---
title: "Playwright端到端测试"
category: "06-测试"
---

# Playwright端到端测试

> 这篇从端到端测试的职责边界讲起，经过环境搭建、配置与最小验证、语义选择器与自动等待、页面对象模型、认证与多角色、测试数据与网络拦截、并行分片与调试产物，最后落到 GitHub Actions 持续集成和一个电商后台订单支付流程的完整案例。
>
> 学完能用 Playwright + TypeScript 独立搭建一套可并行、可调试、能进 CI 的 E2E 测试工程，并把登录、下单、支付这类跨系统流程稳定地自动化。

## 一、端到端测试的职责边界

核心判断：E2E 只验证“跨边界的用户可感知结果”，不替代单元测试和接口测试。能用接口测试或组件测试覆盖的逻辑不要塞进 E2E；E2E 数量少而精，只保留最值钱的流程。

### 1.1 各层测试的分工

| 层级 | 验证对象 | 典型例子 | 反馈速度 | 维护成本 |
|---|---|---|---|---|
| 单元测试 | 单个类或函数 | 优惠金额计算、状态机转换 | 毫秒级 | 低 |
| 集成测试 | 模块与数据库、消息队列 | Repository 写库、事务回滚 | 秒级 | 中 |
| 接口与契约测试 | HTTP 接口、字段与状态码 | 下单返回 201、金额字段不变 | 秒级 | 中 |
| 组件测试 | 单个页面或前端组件 | 表单校验、按钮禁用态 | 秒级 | 中 |
| E2E 测试 | 浏览器到后端的完整链路 | 登录、下单、支付、后台发货 | 十秒到分钟级 | 高 |

E2E 擅长捕捉“各层单独正确、拼在一起出错”的问题：字段名与后端不一致、认证跳转死循环、支付回调后状态没刷新、权限菜单缺失。它不擅长穷举边界值，也不适合验证纯计算逻辑。

### 1.2 哪些流程值得自动化

筛选候选流程问五个问题：是否直接产生营收或影响合规；是否跨系统或跨角色；是否曾在生产出过事故；是否每次发布都要手工回归；失败时用户能否感知。命中越多优先级越高。

| 流程 | 是否自动化 | 理由 |
|---|---|---|
| 登录与退出 | 是，1 条主路径 | 所有流程入口，坏了全站不可用 |
| 搜索商品并下单 | 是 | 核心营收路径，跨前端与订单服务 |
| 支付成功与订单状态刷新 | 是 | 跨支付网关和订单状态机 |
| 管理员审批退款 | 是 | 涉及权限与资金 |
| 表单的 20 种字段校验 | 否，放组件测试 | 分支多、E2E 执行慢 |
| 一次性营销页、活动页样式差异 | 否 | 存活短或基线受字体渲染影响 |

### 1.3 在测试体系中的位置

![在测试体系中的位置](./assets/01-Playwright端到端测试/02-在测试体系中的位置.svg)

> 边界：Playwright 能驱动浏览器、发 API 请求和拦截网络，但不做压力测试，也不代替接口测试；压测用 k6 或 JMeter。视觉回归只覆盖关键页面，基线截图在统一的 Linux 容器中生成，不跨操作系统共享，否则字体渲染差异会把测试变成噪声。

## 二、环境与最小验证

这章解决“装好并能跑起来”：固定 Node 与 Playwright 版本，装浏览器，确认版本匹配。

### 2.1 版本基线

> 版本基线（2026-11）：Node.js 22 LTS（最低 20）、`@playwright/test` 1.66.0、TypeScript 7.0、GitHub Actions `ubuntu-24.04`。浏览器由 Playwright 自带管理器下载，版本必须与 `@playwright/test` 匹配。

| 组件 | 版本 | 说明 |
|---|---|---|
| Node.js | 22 LTS | 与 CI 一致，写入 `.nvmrc` |
| `@playwright/test` | 1.66.0 | 锁定精确版本，升级单独提交并跑全量回归 |
| TypeScript | 7.0 | 只负责类型检查，运行由 Playwright 转译 |
| 浏览器与运行环境 | Chromium（1.66.0 配套）/ Ubuntu 24.04 | CI 只装 Chromium；本地 macOS 与 CI 有字体和时区差异 |

### 2.2 初始化工程

```bash
mkdir order-e2e && cd order-e2e
npm init -y
npm i -D @playwright/test@1.66.0 typescript@7.0.0 @types/node@22
npx playwright install chromium
npx playwright --version
```

预期输出（省略下载进度）：`Version 1.66.0`。Linux 上首次安装还要补系统依赖，CI 使用 `npx playwright install --with-deps chromium`，输出中会出现 `Chromium downloaded to /home/runner/.cache/ms-playwright/chromium-...`。

### 2.3 目录与基础文件

```text
order-e2e/
├── package.json / package-lock.json   # 锁文件必须提交
├── playwright.config.ts / tsconfig.json / .gitignore
└── tests/e2e/{smoke,pages,fixtures,support}/
```

```gitignore title=".gitignore"
node_modules/
playwright-report/
blob-report/
test-results/
playwright/.auth/
.env.e2e
```

`playwright/.auth/` 存放登录后的会话文件，里面有 cookie 和 token，绝不能提交到仓库，这一行从建工程第一天就要写。

> 边界：不要手工装 Chrome 再让 Playwright 去连。Playwright 对浏览器版本有严格匹配，手工装的浏览器升级后可能出现协议不兼容。CI 与本地都使用 `npx playwright install` 下载的浏览器，版本随 `@playwright/test` 锁定。

## 三、配置与第一个测试

这章用一份最小配置跑通第一个用例，并看清运行输出和报告的位置。

### 3.1 最小配置

```ts title="playwright.config.ts"
import { defineConfig, devices } from '@playwright/test';

const baseURL = process.env.E2E_BASE_URL ?? 'http://127.0.0.1:8080';

export default defineConfig({
  testDir: './tests/e2e',
  testMatch: '**/*.spec.ts',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  expect: { timeout: 8_000 },
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]],
  use: {
    baseURL,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: process.env.CI
    ? undefined
    : { command: 'docker compose -f docker-compose.e2e.yml up --wait', url: `${baseURL}/healthz`, reuseExistingServer: true },
});
```

| 配置 | 作用 | 注意 |
|---|---|---|
| `baseURL` | 测试里用相对路径，切换环境只改环境变量 | CI 与本地都通过环境变量注入 |
| `fullyParallel`/`forbidOnly`/`retries` | 同文件并行；CI 出现 `test.only` 直接失败；失败重试 1 次 | 重试只用于暴露 flaky，不能掩盖缺陷；并行前提是数据与账号隔离 |
| `trace`/`screenshot`/`video` | 首次重试录 trace，失败时保留截图和视频 | 失败后能回看 DOM 快照与操作时序 |
| `locale`/`timezoneId`/`webServer` | 固定语言和时区；自动拉起被测应用并等健康检查 | 避免时区漂移；CI 由 compose 单独启动，这里条件关闭 |

### 3.2 第一个测试

```ts title="tests/e2e/smoke/login.spec.ts"
import { test, expect } from '@playwright/test';

test('登录后可以进入订单列表 @smoke', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('账号').fill('demo_user');
  await page.getByLabel('密码').fill('Demo@123456');
  await page.getByRole('button', { name: '登录' }).click();

  await expect(page).toHaveURL(/\/dashboard/);
  await expect(page.getByRole('heading', { name: '今日待处理订单' })).toBeVisible();

  await page.getByRole('link', { name: '订单管理' }).click();
  await expect(page.getByRole('table', { name: '订单列表' })).toBeVisible();
});
```

### 3.3 运行、输出与报告

```bash
npx playwright test tests/e2e/smoke/login.spec.ts --project=chromium
```

预期输出：

```text
Running 1 test using 1 worker
  ✓  1 tests/e2e/smoke/login.spec.ts:4:1 › 登录后可以进入订单列表 @smoke (3.2s)
  1 passed (4.8s)
To open last HTML report run:
  npx playwright show-report
```

只看简洁结果用 `--reporter=line`，输出为 `1 passed (4.5s)`。HTML 报告写到 `playwright-report/index.html`，用 `npx playwright show-report playwright-report` 打开；失败用例的 trace、截图、视频在 `test-results/` 下按用例分目录。

> 边界：`webServer.reuseExistingServer: true` 方便本地反复跑，但如果本地已经起了旧版本应用，Playwright 会直接复用，出现“改了代码但测试的是旧服务”。本地结果与代码不符时先确认端口上的进程是不是最新构建；CI 中由 compose 管理应用。

## 四、语义选择器、自动等待与 web-first 断言

这章解决“测试稳不稳”：定位器面向用户可感知的属性，动作前由框架自动等待，断言用可重试的 web-first 形式。

### 4.1 选择器优先级

| 定位器 | 适用场景 | 示例 | 稳定性 |
|---|---|---|---|
| `getByRole` | 按钮、链接、输入框、表格行 | `getByRole('button', { name: '提交订单' })` | 最高，贴近无障碍语义 |
| `getByLabel` | 带 label 的表单字段 | `getByLabel('收货人手机号')` | 高 |
| `getByPlaceholder` | 无 label 但有占位符的输入框 | `getByPlaceholder('请输入优惠码')` | 中 |
| `getByText` | 非交互的说明文字、状态标签 | `getByText('已支付')` | 中，注意文本变化 |
| `getByTestId` | 无语义元素或动态列表项 | `getByTestId('order-no')` | 中，需要开发配合加属性 |
| CSS/XPath | 兜底 | `locator('.order-row:nth-child(2)')` | 低，样式重构即碎 |

`getByRole` 的 `name` 优先用可访问名称匹配：按钮文本、`aria-label`、关联 label 都算。表格行可以先定位行，再在行内找按钮：

```ts title="tests/e2e/orders/order-list.spec.ts（片段）"
const row = page.getByRole('row', { name: /ORD-20261117-0001/ });
await row.getByRole('button', { name: '查看' }).click();
```

严格模式（strict mode）下，一个定位器匹配多个元素就会报错：`Error: strict mode violation: getByRole('button', { name: '删除' }) resolved to 3 elements`。这不是坏事，它阻止了“点到第一个碰巧匹配的按钮”；修复方式是缩小范围或用更精确的名称，不要用 `.first()` 掩盖。

### 4.2 自动等待做了什么

Playwright 在执行点击、填写等动作前持续检查目标元素状态，全部满足才执行；任一项不满足就轮询直到超时。

| 检查项 | 含义 |
|---|---|
| visible | 元素有非空边界框且不是 `visibility: hidden` |
| stable | 连续两帧边界框没有移动，避免动画中点到错位置 |
| receives events | 元素不在遮罩下，没有被其他元素挡住 |
| enabled / editable | 不是 disabled；对 `fill` 等输入动作可编辑 |
| attached | 元素已挂到 DOM |

自动等待覆盖“动作之前”，不覆盖“动作之后的业务结果”。点击“提交订单”后要等接口返回和页面刷新，必须用断言等待，不能立刻读 DOM。

### 4.3 web-first 断言

`expect(locator)` 会自动重试直到断言通过或超时，包括 `toBeVisible`、`toHaveText`、`toContainText`、`toHaveValue`、`toHaveCount`、`toBeEnabled`、`toBeChecked`、`toHaveURL`、`toBeOK` 等。

```ts title="tests/e2e/smoke/order-await.spec.ts"
test('支付回调后状态自动刷新为支付成功', async ({ page }) => {
  await page.goto('/orders/ORD-20261117-0001');
  await page.getByRole('button', { name: '去支付' }).click();
  await page.getByRole('button', { name: '确认支付' }).click();
  // 轮询等待业务状态，超时时间按最慢接口设定
  await expect(page.getByRole('status')).toHaveText('支付成功', { timeout: 15_000 });
  await expect(page.getByTestId('order-status')).toHaveText('已支付');
});
```

下面的写法看着直观，但都是反模式：

| 反模式 | 后果 | 正确写法 |
|---|---|---|
| `await page.waitForTimeout(3000)` | 快时白等，慢时仍失败 | `await expect(locator).toBeVisible()` |
| `expect(await locator.textContent()).toBe('已支付')` | 取一次值，不会重试 | `await expect(locator).toHaveText('已支付')` |
| `await locator.click({ force: true })` | 绕过遮挡与可见检查，点到不可交互元素也“成功” | 查清为什么不可点，等它可用 |
| `locator('.btn-primary').first()` 或 `if (await locator.isVisible())` 做等待 | 样式变化点错；`isVisible` 立即返回布尔值不等待 | 按 role 和 name 定位；用 `waitFor` 或断言 |

> 边界：断言超时应该比被测接口的 P99 略大，接口 8 秒返回就设 12 秒；把超时调到 60 秒不会让测试更稳，只会拖慢故障反馈。全局 `expect.timeout` 设 5–10 秒，慢接口单独给单条断言设置超时。

## 五、页面对象模型与公共流程封装

![Playwright端到端测试技术全景](./assets/01-Playwright端到端测试/01-技术全景.svg)

这章解决“用例多了以后怎么维护”：把页面结构、重复动作封进页面对象，把定位变化收拢到一处。

### 5.1 页面对象的职责边界

页面对象模型（Page Object Model，POM）用类封装一个页面的定位器和动作。约定三条规则：

- 定位器写在页面对象里，测试里不出现 CSS 选择器；
- 动作写在页面对象里，如 `login()`、`addProduct()`、`submit()`；
- 业务结果断言写在测试里，页面对象只负责完成动作；等动作生效用 `waitFor()`，不把 `expect` 散落在页面对象中。

公共区域（顶部导航、侧边菜单、弹窗、Toast）抽成组件对象，由页面对象组合使用。定位变化只改 POM，流程与断言放在测试和 fixture 里，数据由 API 工厂提供。

### 5.2 登录页对象

```ts title="tests/e2e/pages/LoginPage.ts"
import { type Locator, type Page } from '@playwright/test';

export class LoginPage {
  readonly username: Locator;
  readonly password: Locator;
  readonly submit: Locator;

  constructor(private readonly page: Page) {
    this.username = page.getByLabel('账号');
    this.password = page.getByLabel('密码');
    this.submit = page.getByRole('button', { name: '登录' });
  }
  async goto(): Promise<void> {
    await this.page.goto('/login');
  }
  async login(username: string, password: string): Promise<void> {
    await this.username.fill(username);
    await this.password.fill(password);
    await this.submit.click();
  }
}
```

### 5.3 下单页对象

```ts title="tests/e2e/pages/OrderCreatePage.ts"
import { type Locator, type Page } from '@playwright/test';

export class OrderCreatePage {
  readonly productSearch: Locator;
  readonly cartRows: Locator;
  readonly submitOrder: Locator;
  readonly confirmDialog: Locator;
  readonly successHeading: Locator;
  readonly orderNoText: Locator;
  constructor(private readonly page: Page) {
    this.productSearch = page.getByRole('searchbox', { name: '搜索商品' });
    this.cartRows = page.getByRole('table', { name: '购物车' }).getByRole('row');
    this.submitOrder = page.getByRole('button', { name: '提交订单' });
    this.confirmDialog = page.getByRole('dialog', { name: '确认订单' });
    this.successHeading = page.getByRole('heading', { name: '订单创建成功' });
    this.orderNoText = page.getByTestId('order-no');
  }
  async goto(): Promise<void> {
    await this.page.goto('/orders/new');
  }
  async addProduct(sku: string, quantity: number): Promise<void> {
    await this.productSearch.fill(sku);
    const row = this.page.getByRole('row', { name: new RegExp(sku) });
    await row.getByRole('spinbutton', { name: '数量' }).fill(String(quantity));
    await row.getByRole('button', { name: '加入购物车' }).click();
    await this.cartRows.filter({ hasText: sku }).waitFor();
  }
  async submit(): Promise<string> {
    await this.submitOrder.click();
    await this.confirmDialog.getByRole('button', { name: '确认提交' }).click();
    await this.successHeading.waitFor();
    return (await this.orderNoText.innerText()).trim();
  }
}
```

`addProduct` 用 `cartRows.filter({ hasText: sku })` 等待购物车出现对应商品；`submit` 返回订单号给测试继续使用。页面对象不判断“订单金额对不对”，那属于测试的断言。

### 5.4 自定义 fixture 注入页面对象

```ts title="tests/e2e/fixtures/pages.ts"
import { test as base } from '@playwright/test';
import { LoginPage } from '../pages/LoginPage';
import { OrderCreatePage } from '../pages/OrderCreatePage';

type PageFixtures = { loginPage: LoginPage; orderCreatePage: OrderCreatePage };
export const test = base.extend<PageFixtures>({
  loginPage: async ({ page }, use) => use(new LoginPage(page)),
  orderCreatePage: async ({ page }, use) => use(new OrderCreatePage(page)),
});
export { expect } from '@playwright/test';
```

测试里用 `async ({ page, orderCreatePage })` 就能拿到已构造好的页面对象，不需要每个 `beforeEach` 手工 `new`。

> 边界：页面对象不是越厚越好。不要把一个页面上的所有业务判断都做成 `expectXxx()` 方法，也不要在 POM 里直接发 API 造数；POM 只描述“怎么操作这个页面”，测试组织流程和断言，API 工厂负责数据。页面改版时只改 POM 和必要的测试。

## 六、认证状态与多角色

这章解决“每个用例都从登录开始太慢”和“普通用户、管理员两种身份怎么测”。

### 6.1 storageState 的原理

`storageState` 把浏览器的 cookies 和 localStorage 导出成 JSON，新的浏览器上下文加载这个文件后就处于已登录状态，它只保存会话，不保存密码。文件里含 `cookies` 和 `origins[].localStorage` 两部分，有效期跟随服务端会话策略。

### 6.2 用 setup project 生成登录态

```ts title="tests/e2e/auth.setup.ts"
import fs from 'node:fs';
import { test as setup, expect } from '@playwright/test';
import { LoginPage } from './pages/LoginPage';

const userFile = 'playwright/.auth/user.json';
const adminFile = 'playwright/.auth/admin.json';
setup.beforeAll(() => fs.mkdirSync('playwright/.auth', { recursive: true }));
setup('普通用户登录 @setup', async ({ page }) => {
  const login = new LoginPage(page);
  await login.goto();
  await login.login(process.env.E2E_USER!, process.env.E2E_PASSWORD!);
  await expect(page).toHaveURL(/\/dashboard/);
  await page.context().storageState({ path: userFile });
});

setup('管理员登录 @setup', async ({ page }) => {
  const login = new LoginPage(page);
  await login.goto();
  await login.login(process.env.E2E_ADMIN_USER!, process.env.E2E_ADMIN_PASSWORD!);
  await expect(page).toHaveURL(/\/admin\/dashboard/);
  await page.context().storageState({ path: adminFile });
});
```

在配置里增加 setup project，并让 chromium project 依赖它：

```ts title="playwright.config.ts（认证相关片段）"
projects: [
  { name: 'setup', testMatch: /auth\.setup\.ts/ },
  { name: 'chromium', use: { ...devices['Desktop Chrome'], storageState: 'playwright/.auth/user.json' }, dependencies: ['setup'] },
],
```

运行完整套件时 Playwright 先执行 setup，再并行执行 chromium 下的用例。单独调试时不要带 `--grep`，原因见 9.3 节。

### 6.3 管理员与多角色用例

管理员用例覆盖默认的 `storageState`：

```ts title="tests/e2e/orders/order-payment.admin.spec.ts"
import { randomUUID } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { createPaidOrderViaApi, createProductViaApi } from '../support/order-api';

test.use({ storageState: 'playwright/.auth/admin.json' });

test('管理员在订单列表能看到已支付订单 @regression', async ({ page, request }) => {
  const suffix = randomUUID().slice(0, 8);
  const sku = `SKU-E2E-${suffix}`;
  await createProductViaApi(request, { sku, name: `后台可见性商品 ${suffix}`, price: '10.00' });
  const order = await createPaidOrderViaApi(request, { sku, quantity: 1 });

  await page.goto('/admin/orders');
  const row = page.getByRole('row', { name: new RegExp(order.orderNo) });
  await expect(row.getByText('已支付')).toBeVisible();
});
```

一个测试需要同时操作用户端和管理端时，用 `browser.newContext()` 打开两个上下文，分别传入用户和管理员的 `storageState` 文件，并显式传入 `baseURL`；在 `finally` 中关闭两个上下文，避免泄漏。

多角色三种用法：绝大多数用例只用一个角色，靠不同 `storageState` 区分；同一文件统一角色时用 `test.use({ storageState })`；真正的跨角色实时协作才用 `browser.newContext()` 开两个上下文。

> 边界：storageState 含有效会话，泄露等同于账号泄露，必须被 `.gitignore` 忽略，CI 运行后清理；不要把真实生产账号放进 E2E。会话过期、验证码、MFA 会让 setup 失败，正确做法是让测试环境提供专用账号并关闭二次验证，或由后端提供测试登录接口，不要在主流程里绕过验证码。多个并行 worker 共用同一个账号会因会话互踢或数据共享而冲突，多角色务必准备独立账号。

## 七、测试数据、网络拦截与 API mock

这章解决“数据从哪来、哪些可以 mock、怎么避免并行冲突”。

### 7.1 测试数据策略

| 方式 | 速度 | 稳定性 | 适用 |
|---|---|---|---|
| UI 全程创建 | 慢 | 低，任何一步 UI 失败都造不出数据 | 被测流程本身必须走 UI 时 |
| API 工厂（`request` fixture）建前置数据 | 快 | 高 | 大多数场景的首选 |
| 数据库脚本 seed 字典数据 | 快 | 中，表结构变更会破坏脚本 | 商品分类、角色权限等只读基础数据 |
| 共享固定数据 | 快 | 低，并行下互相改写 | 只读且永不变更的字典 |

默认策略：被测流程用 UI 走，前置条件和夹具数据用 API 工厂造，测试结束清理或依靠唯一标识隔离。

### 7.2 API 工厂

```ts title="tests/e2e/support/order-api.ts"
import { type APIRequestContext } from '@playwright/test';

type Product = { sku: string; name: string; price: string };

export async function createProductViaApi(api: APIRequestContext, input: Product): Promise<void> {
  const res = await api.post('/api/test/products', { data: input });
  if (!res.ok()) throw new Error(`创建测试商品失败: ${res.status()} ${await res.text()}`);
}

export async function createPaidOrderViaApi(
  api: APIRequestContext, input: { sku: string; quantity: number },
): Promise<{ orderNo: string }> {
  const res = await api.post('/api/test/orders/paid', { data: input });
  if (!res.ok()) throw new Error(`创建已支付订单失败: ${res.status()} ${await res.text()}`);
  return res.json();
}
```

`/api/test/*` 只在测试 profile 开启，生产环境不注册这些控制器；每条用例用 `randomUUID()` 生成唯一 SKU 或订单备注，避免与其他 worker 的数据碰撞。`request` fixture 与当前测试的 `page` 共享 cookie 和 `storageState`，管理员用例里用 `request` 调接口也带管理员身份。

### 7.3 网络拦截与外部依赖 mock

只 mock 外部第三方或不可控依赖：支付网关、短信、地图、物流查询。被测系统自己的订单、支付状态接口不能 mock，否则后端缺陷会被完全漏掉。

```ts title="tests/e2e/orders/order-payment.spec.ts"
import { randomUUID } from 'node:crypto';
import { test, expect } from '../fixtures/pages';
import { createProductViaApi } from '../support/order-api';

test.describe('订单支付 @regression', () => {
  test('下单后完成支付，订单状态变为已支付 @smoke', async ({ page, request, orderCreatePage }) => {
    const suffix = randomUUID().slice(0, 8);
    const sku = `SKU-E2E-${suffix}`;
    await createProductViaApi(request, { sku, name: `端到端测试商品 ${suffix}`, price: '99.00' });
    // 只拦截外部支付网关，被测系统的下单与支付状态接口走真实后端
    await page.route('**/api/payments/gateway/**', async (route) => {
      const body = route.request().postDataJSON() as { orderNo: string; amount: string };
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ tradeNo: `MOCK-${body.orderNo}`, status: 'SUCCESS', amount: body.amount }),
      });
    });

    await orderCreatePage.goto();
    await orderCreatePage.addProduct(sku, 2);
    const orderNo = await orderCreatePage.submit();
    await expect(page.getByRole('heading', { name: '订单创建成功' })).toBeVisible();
    await page.getByRole('button', { name: '去支付' }).click();
    await page.getByRole('radio', { name: '测试支付渠道' }).check();
    await page.getByRole('button', { name: '确认支付' }).click();
    await expect(page.getByRole('status')).toHaveText('支付成功');
    await expect(page.getByTestId('order-no')).toHaveText(orderNo);
    await page.goto(`/orders/${orderNo}`);
    await expect(page.getByTestId('order-status')).toHaveText('已支付');
  });
});
```

`route.fulfill` 返回构造的响应，`route.continue()` 放行到真实服务，`route.abort('failed')` 模拟网络失败；拦截要在触发请求前注册。等待某个接口完成时用 `page.waitForResponse` 配合断言，不要用 `waitForTimeout`：

```ts title="tests/e2e/orders/order-submit.spec.ts（片段）"
const [response] = await Promise.all([
  page.waitForResponse((res) => res.url().includes('/api/orders') && res.request().method() === 'POST'),
  page.getByRole('button', { name: '确认提交' }).click(),
]);
expect(response.status()).toBe(201);
```

拦截对象只包括外部支付网关、短信和邮件发送（断言请求体，避免真实外发）；被测系统的订单接口和支付回调必须走真实后端或测试沙箱。

> 边界：mock 越多的用例越像前端单元测试，价值越低，不要用 mock 让测试“变绿”来回避后端 bug。`/api/test/*` 必须只在测试环境挂载，网关层对生产路径上的 `/api/test/` 返回 404，并纳入安全扫描。测试数据禁止写生产库。

## 八、并行、分片、重试边界与调试产物

这章解决“套件跑得慢、失败后查不到原因、flaky 反复出现”。

### 8.1 并行与隔离

Playwright 默认每个测试文件一个 worker，`fullyParallel: true` 后同文件内也能并行。每个测试获得独立的 browser context，cookie、localStorage、页面状态互不共享；并行安全的前提是数据隔离：唯一 SKU、各自创建的订单、测试结束清理。

| 配置 | 作用 | 注意 |
|---|---|---|
| `workers` | worker 数量 | 本地默认 CPU 核数一半左右，CI 按 runner 核数设置 |
| `fullyParallel: true` | 同文件用例并行 | 需要数据隔离 |
| `test.describe.configure({ mode: 'serial' })` | 组内顺序执行 | 第一步失败后续级联 skip，尽量不用 |

只有存在严格先后依赖的流程才用串行模式；更常见的做法是把步骤放进一个测试，或用 API 工厂各自造数。

### 8.2 分片执行

```bash
npx playwright test --shard=1/4 --reporter=line
npx playwright test --shard=2/4 --reporter=line
npx playwright merge-reports --reporter html ./all-blob-reports
```

预期输出（示例）：

```text
Running 5 tests using 2 workers, shard 1 of 4
·····
  5 passed (18.4s)
Merging 4 blob reports into HTML report
HTML report written to /work/e2e/playwright-report
```

分片按测试文件粒度分配，文件数量少于分片数时部分分片没有用例，不报错但浪费机器；文件较大时均衡性会差，可拆文件改善。

### 8.3 重试的边界

`retries: process.env.CI ? 1 : 0` 表示 CI 只重试一次，本地不重试。重试是让偶发失败留下记录，而不是把红灯变绿：

- 报告里重试后通过的用例标记为 flaky，必须有人跟进；连续两次失败按真失败处理；
- 不要设置 `retries: 3` 或无限重试来“稳定”流水线，这会掩盖死锁、接口超时和数据冲突；
- 已知缺陷用 `test.fail(true, 'BUG-1234 等待修复')` 显式标记，修复后 Playwright 报告 unexpected pass，提醒去掉标记。

### 8.4 trace、截图、视频与调试命令

| 产物 | 推荐配置 | 用途 |
|---|---|---|
| trace | `trace: 'on-first-retry'` 或 `'retain-on-failure'` | 回放每一步 DOM 快照、网络、控制台；首选 |
| 截图 | `screenshot: 'only-on-failure'` | 快速看失败时页面长什么样 |
| 视频 | `video: 'retain-on-failure'` | 看动画、弹窗、跳转时序，体积较大 |

```bash
npx playwright test --ui                                    # 界面模式，单步调试
npx playwright test tests/e2e/smoke/login.spec.ts --debug   # 打开浏览器并停在 Inspector
npx playwright test --trace on                              # 所有用例录 trace，本地排查用
npx playwright show-trace test-results/order-payment-.../trace.zip
```

失败目录里有 `test-failed-1.png`、`video.webm`、`trace.zip` 和 `error-context.md`。`error-context.md` 是失败时的可访问性快照，适合直接贴进缺陷单；trace 保留到 CI artifact 中，保留 7 天即可。

### 8.5 Flaky 治理

![Flaky 治理](./assets/01-Playwright端到端测试/03-Flaky-治理.svg)

验证 flaky 修复：`npx playwright test tests/e2e/orders/order-payment.spec.ts --repeat-each=20 --workers=4`，预期输出为 `Running 20 tests using 4 workers` 和 `20 passed (1.2m)`。

| 常见 flaky 原因 | 证据 | 修法 |
|---|---|---|
| 用固定 sleep 等接口 | trace 里动作发生在响应之前 | 改为断言等待或 `waitForResponse` |
| 定位器匹配多个元素 | strict mode violation 偶发 | 缩小 locator 范围，按 role + name |
| 共享账号互踢或固定数据被改写 | 并行时跳回登录页；订单号、状态互相覆盖 | 每个 worker 独立账号；唯一数据 + API 工厂 |
| 动画中点击失败 | trace 显示元素位置移动 | 等稳定或禁用测试环境动画 |
| 依赖当前时间或时区 | 凌晨、跨月失败 | 固定 `timezoneId`，数据用相对时间 |

> 边界：`--retries` 和 `--repeat-each` 只能用来验证，不要用 `retries` 覆盖已知 flaky；`@quarantine` 的用例必须每天跑并限期修复，隔离不是删除，删除等于丢失覆盖。

## 九、CI：GitHub Actions 集成

这章把测试放进流水线：缓存浏览器、分片执行、上传失败产物、合并报告、按现象排障。

### 9.1 工作流

```yaml title=".github/workflows/e2e.yml"
name: e2e
on:
  pull_request:
    paths: ['frontend/**', 'backend/**', 'e2e/**', 'docker-compose.e2e.yml', '.github/workflows/e2e.yml']
  push:
    branches: [main]
jobs:
  e2e:
    runs-on: ubuntu-24.04
    strategy:
      fail-fast: false
      matrix:
        shard: [1, 2, 3, 4]
    env:
      E2E_BASE_URL: http://127.0.0.1:8080
      E2E_USER: ${{ secrets.E2E_USER }}
      E2E_PASSWORD: ${{ secrets.E2E_PASSWORD }}
      E2E_ADMIN_USER: ${{ secrets.E2E_ADMIN_USER }}
      E2E_ADMIN_PASSWORD: ${{ secrets.E2E_ADMIN_PASSWORD }}
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22, cache: npm, cache-dependency-path: e2e/package-lock.json }
      - name: Cache Playwright browsers
        uses: actions/cache@v4
        with:
          path: ~/.cache/ms-playwright
          key: ${{ runner.os }}-playwright-${{ hashFiles('e2e/package-lock.json') }}
      - name: Install dependencies and Chromium
        working-directory: e2e
        run: |
          npm ci
          npx playwright install --with-deps chromium
      - name: Start stack and run E2E shard ${{ matrix.shard }}/4
        working-directory: e2e
        run: |
          docker compose -f ../docker-compose.e2e.yml up -d --wait
          npx playwright test --shard=${{ matrix.shard }}/4
      - name: Upload blob report
        if: ${{ !cancelled() }}
        uses: actions/upload-artifact@v4
        with: { name: 'blob-report-${{ matrix.shard }}', path: e2e/blob-report, retention-days: 7 }
      - name: Upload failure artifacts
        if: failure()
        uses: actions/upload-artifact@v4
        with: { name: 'test-results-${{ matrix.shard }}', path: e2e/test-results, retention-days: 7 }
  merge-report:
    if: ${{ !cancelled() }}
    needs: [e2e]
    runs-on: ubuntu-24.04
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22 }
      - run: npm ci
        working-directory: e2e
      - uses: actions/download-artifact@v4
        with: { pattern: 'blob-report-*', merge-multiple: true, path: e2e/all-blob-reports }
      - name: Merge reports and upload
        working-directory: e2e
        run: npx playwright merge-reports --reporter html ./all-blob-reports
      - uses: actions/upload-artifact@v4
        if: always()
        with: { name: playwright-html-report, path: e2e/playwright-report, retention-days: 7 }
```

### 9.2 浏览器缓存、容器镜像与失败产物

缓存路径是 `~/.cache/ms-playwright`（Linux），key 必须带 `package-lock.json` 的哈希：Playwright 升级会更换浏览器版本，缓存不失效就会用到旧浏览器。缓存命中后 `npx playwright install --with-deps chromium` 只补缺失的系统依赖，仍需执行；缓存未命中时必须能正常下载，workflow 里不写死 Chromium 版本号。

如果 runner 系统依赖不稳定，可以改用官方镜像 `mcr.microsoft.com/playwright:v1.66.0-noble`（tag 与测试库版本完全一致），配合 `options: --shm-size=1g` 防止 Chromium 共享内存不足崩溃；镜像已预装浏览器并设置 `PLAYWRIGHT_BROWSERS_PATH=/ms-playwright`。

失败时 trace、截图、视频都在 `test-results/`，用 `if: failure()` 上传；blob 报告无论成功失败都要上传，否则合并报告缺少失败分片。报告和 trace 可能包含测试账号、页面数据，artifact 仅对仓库成员可见，保留期 7 天；不要把 `playwright/.auth/` 打进 artifact，上传路径严格限定为 `test-results/` 和 `blob-report/`。

### 9.3 常见故障排查

| 现象 | 常见原因 | 第一条检查 |
|---|---|---|
| `strict mode violation` | 定位器匹配到多个元素 | 看报错里列出的候选元素，改用 role + name 缩小范围 |
| `locator.click: Timeout 10000ms exceeded` | 元素不可见、被遮挡、在 iframe 中或文案变了 | 打开 trace 看最后一次 DOM 快照与 actionability 日志 |
| `page.goto: net::ERR_CONNECTION_REFUSED` | 应用没启动或端口不对 | `curl -i "$E2E_BASE_URL/healthz"` |
| setup 用例失败、后续全部跳过 | 账号密码错误、验证码、会话策略变更 | `npx playwright test --project=setup --headed` |
| `--grep @smoke` 时 setup 没执行 | grep 同时过滤了依赖 project 的 setup 用例 | 先 `--project=setup`，再 `--project=chromium --grep @smoke --no-deps` |
| 单跑通过、并行必挂 | 共享账号或固定数据互相冲突 | `npx playwright test --workers=1` 对比，再查固定订单号 |
| 本地通过、CI 失败 | 浏览器版本、字体、时区、视口不同 | 对比 `npx playwright --version` 与 CI 日志，确认 locale/timezone |
| 重试后通过但每天红一次 | flaky：等待不足或动画竞态 | 看第一次失败的 trace，去掉 sleep，改用 web-first 断言 |
| HTML 报告空白、合并失败或 trace 缺失 | blob 目录为空、分片失败未上传、产物只在失败时保留 | `ls e2e/all-blob-reports`，检查 `use.trace/video` 与各分片 artifact 列表 |

排障顺序固定为：先确认失败在 setup、应用启动还是业务用例，再看 trace 的最后一步 DOM 和网络请求，最后才怀疑 Playwright 本身。多数失败来自应用没就绪、定位器变化和数据冲突。

> 边界：不要为了让 CI 变绿把 `retries` 调大或把失败用例 `skip`。确实是基础设施偶发（网络、runner 抖动）要有重跑记录和排查单；UI 测试覆盖不了的接口字段契约，补到接口与契约测试层，不要在 E2E 里反复加断言。

## 十、最佳实践案例

![Playwright端到端测试案例执行流程](./assets/01-Playwright端到端测试/04-案例执行流程.svg)

### 10.1 案例背景

一个电商后台由前端管理台、订单服务和第三方支付网关组成。发布前原来靠测试人员手工回归：普通用户登录、搜索商品、加购、下单、支付，管理员在后台确认订单，每次约 2.5 小时；线上曾发生支付回调后页面状态不刷新、管理员看不到新订单两次问题。团队决定用 Playwright + TypeScript 覆盖下单到支付的主链路并接入 GitHub Actions 分片执行。约束：同时覆盖普通用户与管理员，必须能并行，CI 总时长控制在 10 分钟内，测试环境可开启 `/api/test/*` 数据接口。

### 10.2 案例实操

```text
order-e2e/
├── package.json / package-lock.json / tsconfig.json / .gitignore
├── playwright.config.ts / docker-compose.e2e.yml
├── playwright/.auth/{user,admin}.json    # 运行时生成，不入库
└── tests/e2e/
    ├── auth.setup.ts / fixtures/pages.ts / support/order-api.ts
    ├── pages/{LoginPage,OrderCreatePage}.ts        # 见 5.2、5.3 节
    ├── smoke/login.spec.ts                         # 见 3.2 节
    └── orders/{order-payment,order-payment.admin}.spec.ts  # 见 7.3、6.3 节
```

最终配置与 3.1 节相同，只把 reporters 和 projects 改为下面这样：

```ts title="playwright.config.ts（相对 3.1 节的变化）"
reporter: process.env.CI
  ? [['blob'], ['line']]
  : [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]],
workers: process.env.CI ? '50%' : undefined,
timeout: 45_000,
use: {
  // ...3.1 节的 baseURL、trace、screenshot、video、locale、timezoneId
  actionTimeout: 10_000,
  navigationTimeout: 20_000,
},
projects: [
  { name: 'setup', testMatch: /auth\.setup\.ts/ },
  { name: 'chromium', use: { ...devices['Desktop Chrome'], storageState: 'playwright/.auth/user.json' }, dependencies: ['setup'] },
],
```

```json title="package.json（scripts 部分）"
"scripts": {
  "test:e2e": "playwright test",
  "test:e2e:smoke": "playwright test --project=setup && playwright test --project=chromium --grep @smoke --no-deps",
  "test:e2e:regression": "playwright test --project=setup && playwright test --project=chromium --grep @regression --no-deps",
  "report": "playwright show-report playwright-report",
  "typecheck": "tsc --noEmit"
}
```

核心业务用例见 7.3 节：用 API 创建专属商品，用路由只拦截外部支付网关，其余请求全部走真实后端；管理员用例见 6.3 节：用 API 直接造一笔已支付订单，只验证管理员列表的可见性和状态展示，避免重复走一遍用户支付流程。

本地类型检查与运行：

```bash
npm run typecheck
npx playwright test
```

预期输出（示例，5 条用例：2 条 setup 加 3 条业务用例）：

```text
Running 5 tests using 4 workers
  ✓  1 [setup] tests/e2e/auth.setup.ts:12:1 › 普通用户登录 @setup (1.8s)
  ✓  2 [setup] tests/e2e/auth.setup.ts:21:1 › 管理员登录 @setup (2.0s)
  ✓  3 [chromium] tests/e2e/smoke/login.spec.ts:4:1 › 登录后可以进入订单列表 @smoke (3.1s)
  ✓  4 [chromium] tests/e2e/orders/order-payment.spec.ts:6:1 › 下单后完成支付，订单状态变为已支付 @smoke (5.4s)
  ✓  5 [chromium] tests/e2e/orders/order-payment.admin.spec.ts:8:1 › 管理员在订单列表能看到已支付订单 @regression (3.7s)
  5 passed (14.2s)
```

只跑冒烟：`npm run test:e2e:smoke`，第一段 `Running 2 tests using 2 workers` → `2 passed (3.8s)`（setup），第二段 `Running 2 tests using 2 workers` → `2 passed (7.1s)`（chromium）。CI 分片执行 `npx playwright test --shard=1/4` 的输出为 `Running 18 tests using 2 workers, shard 1 of 4` 和 `5 passed (42.6s)`（示例）。

### 10.3 案例结果

| 项 | 结果 |
|---|---|
| 手工回归耗时 | 2.5 小时降到约 5 分钟自动执行 + 10 分钟人工看报告 |
| CI 时长 | 18 条用例（含 2 条 setup）分 4 片，单分片约 40–55 秒，整条流水线墙钟约 5 分钟 |
| 浏览器覆盖 | 只跑 Chromium，出现跨浏览器需求时再按 project 增加 |
| 失败定位 | trace + 截图 + error-context.md 在 GitHub artifact 下载，保留 7 天 |
| 数据隔离 | 每条用例唯一 SKU，API 工厂造数，禁止共享可变数据 |
| flaky 治理 | CI `retries: 1`，周会看 flaky 率，连续两周超过 3% 就停下功能需求治理 |

上线一个月抓到 3 个真实问题：支付成功文案改了但状态没变、管理员权限菜单漏配、优惠券金额展示未刷新；同时修复 3 个 flaky——一条用了 `waitForTimeout(2000)` 等支付回调，改为 `toHaveText` 断言后稳定；两条并行用例共享固定账号被互踢，改为独立账号后恢复；一条在 CI 凌晨运行时因日期格式断言失败，固定 `timezoneId` 后消除。

复盘三个必须避免的失败模式：第一，把 `playwright/.auth/` 提交进仓库导致会话令牌泄露；第二，用 `--grep @smoke` 直接跑带 setup 依赖的套件，setup 被过滤导致登录态文件不存在，正确做法是先跑 setup 再带 `--no-deps`；第三，为了“覆盖全”去 mock 自家订单接口，页面全绿但后端缺陷一个没测到。下一步是把冒烟用例接到发布流水线，在灰度环境对真实域名跑一组只读冒烟，并补充管理员退款流程的 E2E 覆盖。
