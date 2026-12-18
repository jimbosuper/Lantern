---
title: "axe与Playwright可访问性和视觉回归测试"
category: "06-测试"
---

# axe与Playwright可访问性和视觉回归测试

> 这篇讲两件事怎么在 Playwright + TypeScript 工程里落地：用 axe-core 做自动化可访问性扫描，用截图对比做视觉回归。从两者各自能证明什么、不能证明什么讲起，经过环境搭建、axe 扫描与豁免、键盘焦点与语义断言、CI 门禁，再到视觉基线的生成审批、动态内容稳定化和跨平台渲染差异，最后用一套后台管理系统的改造案例串起来。

> 学完能在现有 Playwright 工程里接入严重级别可控的 axe 门禁，写出键盘、焦点、表单错误和 ARIA 结构的可执行断言，建立不污染、可审阅的视觉基线流程，并按现象定位误报与截图抖动。

## 一、定位与边界

![axe与Playwright可访问性和视觉回归测试技术全景](./assets/02-axe与Playwright可访问性和视觉回归测试/01-技术全景.svg)

> 核心判断：axe 是“规则可判定的回归护栏”，不是无障碍合规证明；视觉回归是“像素变化探测器”，不是功能测试，也不是设计验收。两者的共同价值是拦住退化，不是替代人工判断。

### 1.1 自动化可访问性检查覆盖什么

axe-core 在同一页面 DOM 上按 WCAG 规则逐条求值，擅长发现“结构上就能判错”的问题；而“用起来是否顺畅”必须靠键盘脚本和人工走查补足。

| 能力 | axe 自动扫描 | Playwright 行为断言 | 人工走查（读屏/专家） |
|---|---|---|---|
| 图片替代文本缺失、空按钮名称 | 可覆盖 | 辅以名称断言 | — |
| 表单控件缺少关联标签 | 可覆盖 | 校验错误关联与播报 | 确认播报是否可理解 |
| 标题层级跳级、地标缺失 | 部分覆盖 | 断言唯一 `h1`、地标存在 | 判断标题措辞是否准确 |
| 静态文本颜色对比度 | 可覆盖（纯色背景） | 校验焦点环计算样式 | 渐变、图片背景、禁用态判定 |
| 键盘可达与焦点顺序 | 不覆盖 | 可覆盖关键路径 | 判断顺序是否符合视觉直觉 |
| 焦点陷阱、Esc 关闭、焦点归还 | 不覆盖 | 可覆盖 | 确认不丢上下文 |
| 读屏实际播报与任务完成 | 不覆盖 | `ariaSnapshot` 只锁 ARIA 树 | NVDA、VoiceOver 实测 |
| 文案清晰度、认知负荷、动效眩晕 | 不覆盖 | 只能断言 `prefers-reduced-motion` 生效 | 必须人工 |

![自动化可访问性检查覆盖什么](./assets/02-axe与Playwright可访问性和视觉回归测试/02-自动化可访问性检查覆盖什么.svg)

> 版本基线（2026-11）：Node.js 22 LTS、TypeScript 5.9+、Playwright 1.56+、`@axe-core/playwright` 4.10+（内置 axe-core 4.10，支持 `wcag22aa` 标签）、GitHub Actions `ubuntu-24.04` 托管运行器与 `actions/upload-artifact@v4`。

### 1.2 视觉回归与功能 E2E 的区别

功能 E2E 关心“操作后结果对不对”，断言写在业务字段和路由上；视觉回归关心“渲染出来的像素和批准过的基线差多少”，断言是一张图。一个按钮文案正确、点击有效，但被挤出 1366 宽视口，功能测试照样通过，视觉回归才会失败。

| 维度 | 功能 E2E | 视觉回归 |
|---|---|---|
| 判定依据 | 角色、文本、URL、接口响应 | 截图与基线图的像素差异 |
| 失败含义 | 业务行为坏了 | 渲染变了：可能是 bug，也可能是预期改版 |
| 维护成本 | 定位器随结构变化 | 基线随字体、视口、数据、渲染环境变化 |
| 误报来源 | 等待不足、数据不稳定 | 时间、随机数、动画、跨平台字体 |
| 适用对象 | 关键流程 | 稳定页面、设计系统组件、高价值静态区域 |
| 不替代 | — | 不能替代功能断言，不检查可点击性 |

> 边界：axe 报告 0 条违规不等于符合 WCAG 2.2 AA，也不能对外出具合规声明；视觉回归不校验可用性和交互，只回答“像素是否变化”。营销页、强动画页面和频繁 A/B 实验的区域不要全页截图，否则维护成本会吞掉收益。

## 二、环境搭建与最小验证

这章把两条最小链路各跑通一次：一次 axe 扫描、一次截图对比。先证明工具链可用，再谈门禁和规范。

### 2.1 依赖与安装

```json
// package.json
{
  "name": "admin-web",
  "private": true, "type": "module",
  "scripts": {
    "preview": "vite preview --port 4173",
    "test:a11y": "playwright test tests/a11y --reporter=list",
    "test:visual": "playwright test tests/visual --reporter=list",
    "test:visual:update": "playwright test tests/visual --update-snapshots"
  },
  "devDependencies": {
    "@axe-core/playwright": "^4.10.2",
    "@playwright/test": "^1.56.0",
    "typescript": "^5.9.0",
    "vite": "^7.1.0"
  }
}
```

```bash
# 终端：项目根目录（执行一次）
npm install && npx playwright install --with-deps chromium
```

### 2.2 安装与最小 axe 扫描

```ts
// tests/a11y/smoke.spec.ts
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

test('登录页没有 critical 或 serious 可访问性违规', async ({ page }) => {
  await page.goto('/login');
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
    .analyze();
  const blocking = results.violations.filter((v) => v.impact === 'critical' || v.impact === 'serious');
  expect(blocking, JSON.stringify(blocking, null, 2)).toEqual([]);
});
```

```bash
# 终端：项目根目录
npx playwright test tests/a11y/smoke.spec.ts --reporter=list
```

预期输出：

```text
Running 1 test using 1 worker
  ✓  1 [chromium] › tests/a11y/smoke.spec.ts:5:1 › 登录页没有 critical 或 serious 可访问性违规 (1.3s)
  1 passed (2.6s)
```

有违规时失败输出会带出 `id`、`impact` 与 `nodes[0].target`（例如 `"id": "label", "impact": "critical", "target": ["#login-form > input"]`），直接按定位器修 DOM。

### 2.3 最小视觉基线生成与对比

```ts
// tests/visual/smoke.spec.ts
import { test, expect } from '@playwright/test';

test('登录页桌面端视觉基线', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' });
  await page.goto('/login');
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await expect(page).toHaveScreenshot('login-desktop.png', { fullPage: true });
});
```

```bash
# 终端：项目根目录，首次生成基线
npx playwright test tests/visual/smoke.spec.ts --update-snapshots
# 再次运行进入对比模式
npx playwright test tests/visual/smoke.spec.ts --reporter=list
```

预期输出末尾为 `1 passed (1.9s)`，首跑 `--update-snapshots` 生成基线、第二次不更新只对比。

基线文件路径由配置中的 `snapshotPathTemplate` 决定，本项目落在 `tests/__screenshots__/` 下按测试文件分目录存放，随 Git 提交。对比失败时在 `test-results/` 下同时生成 `-actual.png` 与 `-diff.png` 供审阅。

> 边界：`--update-snapshots` 是覆盖操作，只应在本地或独立的手动工作流里执行，并且必须人工看 diff；不要让 CI 在普通 PR 上自动更新基线，否则任何 UI 退化都会被“自动批准”。

## 三、可访问性扫描：axe 的工程化用法

### 3.1 扫描范围与规则集

`withTags` 决定跑哪些规则，`include`/`exclude` 决定扫哪些 DOM。业务代码默认只扫 `wcag2a`、`wcag2aa`、`wcag21a`、`wcag21aa`、`wcag22aa`；`best-practice` 规则用于夜间报告，不阻断 PR，避免把风格建议当硬门禁。

| 用法 | 示例 | 适用场景 |
|---|---|---|
| 全页扫描 | `new AxeBuilder({ page }).withTags(tags)` | 路由级页面 |
| 限定区域 | `.include('[data-testid="order-table"]')` | 大页面里的重点组件 |
| 排除第三方 | `.exclude('#chat-widget')` | 无法改的嵌入组件，需登记说明 |
| 关闭单条规则 | `.disableRules(['region'])` | 仅限工具缺陷且需评审，不常规使用 |
| 扫描打开状态 | 先点击打开弹窗再 `analyze()` | 弹窗、抽屉、错误态、空态 |

axe 会跳过 `display:none`、`visibility:hidden` 和 `aria-hidden="true"` 的节点，所以“扫描通过”不代表隐藏元素没问题；交互后才出现的状态必须显式触发后再扫。

### 3.2 严重级别与失败策略

axe 把违规分为 `critical`、`serious`、`moderate`、`minor` 四档。全档位阻断会让存量项目永远红，全不阻断则门禁形同虚设。可落地的分层：

| 级别 | PR 门禁 | 夜间全量 | 处理时限 |
|---|---|---|---|
| `critical` | 阻断 | 上报 | 当天修复 |
| `serious` | 阻断 | 上报 | 本迭代修复 |
| `moderate` | 只报告不阻断 | 阻断或开 issue | 30 天内排期 |
| `minor` | 只报告不阻断 | 只报告 | 排期择机 |

> 边界：严重级别是 axe 对影响面的估计，不是合规等级。某条规则即使标成 `moderate`，如果出现在登录、支付等关键路径，也应由团队手动升级为阻断项。

### 3.3 多状态扫描与弹窗、错误态的覆盖

```ts
// tests/a11y/orders.spec.ts
import { test, expect } from '@playwright/test';
import { expectNoBlockingA11y } from '../support/a11y';

test('列表页初始状态', async ({ page }) => {
  await page.goto('/admin/orders?fixture=stable');
  await expectNoBlockingA11y(page, 'orders-list');
});

test('新建订单弹窗打开状态', async ({ page }) => {
  await page.goto('/admin/orders?fixture=stable');
  await page.getByRole('button', { name: '新建订单' }).click();
  await expect(page.getByRole('dialog', { name: '新建订单' })).toBeVisible();
  await expectNoBlockingA11y(page, 'orders-create-dialog');
});

test('查询条件校验失败状态', async ({ page }) => {
  await page.goto('/admin/orders?fixture=stable');
  await page.getByRole('button', { name: '查询' }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expectNoBlockingA11y(page, 'orders-validation-error');
});
```

### 3.4 豁免清单与严重级别封装

把“过滤违规、检查过期、写 JSON 报告、断言为空”收进一个 helper，所有测试复用同一套口径。豁免项必须带工单、负责人和到期日；到期日早于当天直接让扫描失败，防止临时豁免变成永久漏洞。

```json
// a11y-exemptions.json
[
  {
    "rule": "color-contrast", "target": "header .legacy-banner", "ticket": "A11Y-142",
    "owner": "design-system", "expires": "2026-12-31", "reason": "旧版渐变小字横幅，品牌升级后删除"
  }
]
```

```ts
// tests/support/a11y.ts
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const BLOCKING = new Set(['critical', 'serious']);
type Exemption = { rule: string; target: string; ticket: string; expires: string; reason: string };

export async function expectNoBlockingA11y(page: Page, name: string): Promise<void> {
  mkdirSync('a11y-report', { recursive: true });
  const exemptions = JSON.parse(readFileSync('a11y-exemptions.json', 'utf8')) as Exemption[];
  const today = new Date().toISOString().slice(0, 10);
  const expired = exemptions.filter((e) => e.expires < today);
  if (expired.length > 0) {
    throw new Error(`豁免已过期：${expired.map((e) => `${e.rule} ${e.target}（${e.ticket}）`).join('；')}`);
  }
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  const blocking = results.violations
    .filter((v) => BLOCKING.has(v.impact ?? ''))
    .map((v) => ({
      ...v,
      nodes: v.nodes.filter((node) => {
        const target = node.target.join(' ');
        return !exemptions.some((e) => e.rule === v.id && target.includes(e.target));
      }),
    }))
    .filter((v) => v.nodes.length > 0);
  const report = {
    url: page.url(),
    blocking: blocking.map((v) => ({
      id: v.id, impact: v.impact, help: v.help,
      nodes: v.nodes.map((n) => ({ target: n.target, html: n.html })),
    })),
    all: results.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.length })),
  };
  writeFileSync(join('a11y-report', `${name}.json`), JSON.stringify(report, null, 2));
  const summary = blocking.map((v) => `${v.id}(${v.nodes.length})`).join(', ');
  expect(blocking, `阻断级可访问性违规：${summary}`).toEqual([]);
}
```

测试统一用 `npx playwright test tests/a11y --reporter=list` 运行，通过时每个场景写出一份 `a11y-report/<name>.json`，完整运行输出见第 8.2 节。

> 边界：豁免按“规则 + 选择器片段”匹配，不能写成 `.banner` 这种过宽的后缀，否则同规则下新出现的违规会被一起吞掉。豁免文件本身要有 CODEOWNERS 或至少评审约定，禁止开发者单方面新增无工单豁免。

## 四、axe 之外：键盘、焦点、语义与读屏边界

### 4.1 键盘导航与焦点可见性

axe 不按 Tab 键，也不判断焦点环是否可见。用真实键盘事件走关键路径，再用计算样式确认焦点指示没有被 `outline: none` 抹掉。

```ts
// tests/a11y/keyboard.spec.ts
import { test, expect } from '@playwright/test';

test('键盘焦点环清晰可见', async ({ page }) => {
  await page.goto('/admin/orders');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  const style = await page.evaluate(() => {
    const s = getComputedStyle(document.activeElement as HTMLElement);
    return { outlineStyle: s.outlineStyle, outlineWidth: parseFloat(s.outlineWidth) };
  });
  expect(style.outlineStyle).not.toBe('none');
  expect(style.outlineWidth).toBeGreaterThanOrEqual(2);
});

test('筛选弹窗困住焦点，Esc 关闭后归还焦点', async ({ page }) => {
  await page.goto('/admin/orders');
  const trigger = page.getByRole('button', { name: '更多筛选' });
  await trigger.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: '更多筛选' });
  await expect(dialog.getByRole('textbox', { name: '订单号' })).toBeFocused();
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press('Tab');
    expect(await dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
});
```

对应的弹窗实现（`src/components/AppDialog.tsx`）要点：根节点用 `role="dialog"`、`aria-modal="true"`、`aria-labelledby` 指向标题；打开时记录 `document.activeElement` 并聚焦首个可操作控件；`keydown` 监听 Tab 与 Shift+Tab，在首尾元素之间循环并 `preventDefault()`；Esc 调用 `onClose`；清理函数把焦点还给触发元素。焦点选择器用 `button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])`，并过滤 `disabled` 元素。

### 4.2 语义结构与标题层级

axe 能查出页面没有 `main`、`h1` 缺失或标题跳级的一部分情况，但“导航名称是否正确”“页面唯一 `h1` 是不是正文标题”要自己断言。

```ts
// tests/a11y/structure.spec.ts
import { test, expect } from '@playwright/test';

test('订单页具备唯一 h1、主区域与命名导航', async ({ page }) => {
  await page.goto('/admin/orders');
  await expect(page.locator('h1')).toHaveCount(1);
  await expect(page.getByRole('main')).toBeVisible();
  await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible();
  const levels = await page.locator('h1, h2, h3, h4').evaluateAll((els) => els.map((el) => Number(el.tagName.slice(1))));
  levels.slice(1).forEach((level, i) => expect(level - levels[i], `索引 ${i + 1} 处标题跳级`).toBeLessThanOrEqual(1));
});
```

### 4.3 表单标签、必填与错误提示

可访问的表单不是“有 placeholder 就行”。每个控件要有可见 `<label>` 且 `for`/`id` 关联；必填用原生 `required` 或 `aria-required`；校验失败时输入框标 `aria-invalid="true"`，通过 `aria-describedby` 把错误文本关联到输入框，并让错误区域用 `role="alert"` 即时播报。

```tsx
// src/pages/admin/OrderNoField.tsx
type Props = { value: string; error?: string; onChange: (value: string) => void };

export function OrderNoField({ value, error, onChange }: Props) {
  const id = 'order-no';
  const errorId = `${id}-error`;
  return (
    <div className="field">
      <label htmlFor={id}>订单号</label>
      <input id={id} value={value} required
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        onChange={(e) => onChange(e.target.value)} />
      {error && <p id={errorId} role="alert" className="field-error">{error}</p>}
    </div>
  );
}
```

```ts
// tests/a11y/form.spec.ts
import { test, expect } from '@playwright/test';

test('订单号校验失败时错误可被读屏关联', async ({ page }) => {
  await page.goto('/admin/orders');
  await page.getByRole('button', { name: '查询' }).click();
  const input = page.getByRole('textbox', { name: '订单号' });
  await expect(input).toHaveAttribute('aria-invalid', 'true');
  await expect(input).toHaveAccessibleDescription('请输入 6 到 12 位订单号');
  await expect(page.getByRole('alert')).toHaveText('请输入 6 到 12 位订单号');
});
```

### 4.4 颜色对比度：axe 的盲区与 token 校验

axe 的 `color-contrast` 只能计算它能拿到确定背景色的文本。渐变背景、背景图、伪元素叠加、禁用态控件和半透明层，axe 会返回 `incomplete` 而不是 `violation`，这些项必须在报告里单独看。

```json
// design-tokens.json
{
  "contrastPairs": {
    "text-primary-on-surface": { "fg": "#1f2937", "bg": "#ffffff", "min": 4.5 }, "text-muted-on-surface": { "fg": "#64748b", "bg": "#ffffff", "min": 4.5 },
    "danger-on-surface": { "fg": "#b91c1c", "bg": "#ffffff", "min": 4.5 }, "placeholder-on-surface": { "fg": "#94a3b8", "bg": "#ffffff", "min": 4.5 }
  }
}
```

```js
// scripts/check-contrast.mjs
import { readFileSync } from 'node:fs';

const luminance = (hex) => {
  const [r, g, b] = hex.replace('#', '').match(/.{2}/g)
    .map((h) => parseInt(h, 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (fg, bg) => {
  const [hi, lo] = [luminance(fg), luminance(bg)].sort((a, b) => b - a);
  return (hi + 0.05) / (lo + 0.05);
};
const { contrastPairs } = JSON.parse(readFileSync('design-tokens.json', 'utf8'));
let failed = 0;
for (const [name, pair] of Object.entries(contrastPairs)) {
  const ratio = contrast(pair.fg, pair.bg);
  const pass = ratio >= pair.min;
  if (!pass) failed += 1;
  console.log(`${pass ? 'PASS' : 'FAIL'} ${name} ${ratio.toFixed(2)}:1 (min ${pair.min})`);
}
process.exit(failed ? 1 : 0);
```

```bash
# 终端：项目根目录
node scripts/check-contrast.mjs
```

预期输出（示例中 placeholder 未达标）：

```text
PASS text-primary-on-surface 14.64:1 (min 4.5)
PASS text-muted-on-surface 4.77:1 (min 4.5)
PASS danger-on-surface 6.47:1 (min 4.5)
FAIL placeholder-on-surface 2.56:1 (min 4.5)
```

> 边界：对比度校验只覆盖设计 token 的纯色组合，不能证明页面实际渲染满足要求；`placeholder`、禁用态、图表线条和大字号（3:1 门槛）要单独约定，并配合 axe 页面扫描与人工复核。

### 4.5 读屏边界与 `ariaSnapshot`

Playwright 无法启动 NVDA 或 VoiceOver 去判断“读出来是否听得懂”。能做的是用 `toMatchAriaSnapshot` 锁定关键组件的无障碍树快照，防止角色、名称、层级在重构中悄悄变化；真正的播报体验按清单人工走查：只用键盘完成新建订单、提交错误表单、关闭弹窗三个任务，记录读屏是否念出标签、错误和焦点变化。

```ts
// tests/a11y/aria.spec.ts
import { test, expect } from '@playwright/test';

test('筛选弹窗的 ARIA 结构保持稳定', async ({ page }) => {
  await page.goto('/admin/orders');
  await page.getByRole('button', { name: '更多筛选' }).click();
  const tree = '- dialog "更多筛选":\n  - heading "更多筛选" [level=2]\n  - textbox "订单号"';
  await expect(page.getByRole('dialog', { name: '更多筛选' })).toMatchAriaSnapshot(tree);
});
```

## 五、把可访问性接进 CI 门禁

### 5.1 门禁分层

| 触发 | 扫描内容 | 阻断条件 | 产出 |
|---|---|---|---|
| PR | 受影响页面与全部 a11y 测试 + token 对比度 | `critical`/`serious` 节点 > 0、豁免过期、token 失败 | 报告 JSON、job summary |
| main 合并后 | 同 PR 全量 | 同上 | 报告归档 |
| nightly | 全量 + `best-practice` + `moderate` 汇总 | `moderate` 新增即开 issue，不阻断 | 趋势记录、issue |

### 5.2 汇总报告写入 Job Summary

```js
// scripts/a11y-summary.mjs
import { appendFileSync, existsSync, readdirSync, readFileSync } from 'node:fs';

const dir = 'a11y-report';
const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.json')).sort() : [];
const rows = files.map((file) => {
  const data = JSON.parse(readFileSync(`${dir}/${file}`, 'utf8'));
  const blocking = data.blocking.reduce((sum, v) => sum + v.nodes.length, 0);
  const rules = data.blocking.map((v) => `${v.id}×${v.nodes.length}`).join(', ') || '-';
  const nonBlocking = data.all
    .filter((v) => v.impact === 'moderate' || v.impact === 'minor')
    .reduce((sum, v) => sum + v.nodes, 0);
  return `| ${file.replace(/\.json$/, '')} | ${blocking} | ${nonBlocking} | ${rules} |`;
});
const md = ['## 可访问性扫描摘要', '', '| 场景 | 阻断节点 | 非阻断节点 | 阻断规则 |', '|---|---:|---:|---|', ...rows, ''].join('\n');
appendFileSync(process.env.GITHUB_STEP_SUMMARY ?? 'a11y-summary.md', `${md}\n`);
console.log(md);
```

```bash
# 终端：项目根目录
node scripts/a11y-summary.mjs
```

预期输出是 Markdown 表格（`| 场景 | 阻断节点 | 非阻断节点 | 阻断规则 |`），完整示例见第 8.2 节的运行结果；有阻断节点时表中会列出 `规则id×节点数`。

### 5.3 GitHub Actions 门禁片段

```yaml
# .github/workflows/a11y-visual.yml
name: a11y-visual
on:
  pull_request:
    paths:
      - 'src/**'
      - 'tests/**'
      - 'a11y-exemptions.json'
      - 'design-tokens.json'
      - 'playwright.config.ts'
      - '.github/workflows/a11y-visual.yml'

permissions:
  contents: read

concurrency:
  group: a11y-visual-${{ github.ref }}
  cancel-in-progress: true

jobs:
  a11y-visual:
    runs-on: ubuntu-24.04
    timeout-minutes: 20
    container:
      image: mcr.microsoft.com/playwright:v1.56.0-noble
    steps:
      - uses: actions/checkout@v5
      - uses: actions/setup-node@v5
        with: { node-version: 22, cache: npm }
      - run: npm ci
      - name: 对比度与 Playwright 门禁
        run: |
          node scripts/check-contrast.mjs
          npx playwright test tests/a11y tests/visual
      - name: 汇总并上传报告
        if: always()
        run: node scripts/a11y-summary.mjs
      - if: always()
        uses: actions/upload-artifact@v4
        with:
          name: a11y-visual-report
          path: |
            a11y-report/
            playwright-report/
            test-results/
          retention-days: 7
```

> 边界：`paths` 过滤能省掉文档类改动的运行，但被跳过时该检查不会出现在 PR 上；如果它是分支保护的必需检查，必须配一个同名兜底 job（或在 `paths` 里确保所有可能影响结果的路径都被覆盖），否则 PR 会一直等待。容器镜像 tag 必须与 `@playwright/test` 版本一致，升级时一起改。

## 六、视觉回归：原理、稳定化与基线审批

### 6.1 截图对比原理

Playwright 对同一选择器（默认整页）分别截取基线图与当前图，逐像素比较颜色差异；差异超过 `threshold` 的像素算不同像素，再判断不同像素数是否超过 `maxDiffPixels` 或不同像素占比是否超过 `maxDiffPixelRatio`。

| 参数 | 默认 | 含义 | 调大时的风险 |
|---|---|---|---|
| `threshold` | 0.2 | 单像素颜色差异容忍度（0–1，YIQ 色彩距离） | 小面积颜色变化被忽略 |
| `maxDiffPixels` | 未设置 | 允许的不同像素绝对数量 | 小控件变化漏过 |
| `maxDiffPixelRatio` | 未设置 | 允许的不同像素占整图比例 | 大页面里局部缺失被总量稀释 |
| `animations` | `allow` | `disabled` 时停止 CSS 动画与过渡 | 不设会随动画阶段抖动 |
| `caret` | `hide` | 隐藏输入光标 | 输入框聚焦态抖动 |
| `mask` | — | 对比前用纯色盖住动态区域 | 遮太多会漏掉真实回归 |

全局配置里设置温和默认值，组件测试用 `maxDiffPixels: 0` 或极小值收紧，页面级测试按面积给 `maxDiffPixelRatio: 0.01` 左右。

### 6.2 固定数据、时间、随机数与字体

视觉测试失败的头号原因不是 UI 变了，而是页面里的动态内容每次都不同。稳定化按以下顺序做：

1. 测试数据走固定 fixture：`?fixture=stable` 或专用测试租户，订单数量、金额、分页、空态都有确定值；
2. 时间固定：进入页面前调用 `page.clock.setFixedTime(new Date('2026-03-01T09:00:00+08:00'))`，只冻结 `Date`，不影响页面定时器；
3. 随机与唯一值固定：服务端不返回随机头像色，ID 用可预测序列；实在无法固定的用 `mask`；
4. 等字体与图片就绪：`await page.evaluate(() => document.fonts.ready.then(() => undefined))`，图片加 `loading="eager"` 或断言 `img.complete`；
5. 媒体特性固定：`emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' })`，配置 `locale: 'zh-CN'`、`timezoneId: 'Asia/Shanghai'`、`deviceScaleFactor: 1`。

```ts
// tests/visual/admin-orders.spec.ts
import { test, expect } from '@playwright/test';

test.describe('订单管理视觉基线', () => {
  test.beforeEach(async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-03-01T09:00:00+08:00'));
    await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' });
    await page.goto('/admin/orders?fixture=stable');
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await expect(page.getByRole('heading', { name: '订单管理' })).toBeVisible();
  });

  for (const [width, height] of [[1440, 900], [1366, 768]]) {
    test(`列表页 ${width} 宽`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await expect(page).toHaveScreenshot(`orders-list-${width}.png`, {
        fullPage: true,
        mask: [page.getByTestId('current-time')],
        maxDiffPixelRatio: 0.005,
      });
    });
  }

  test('空状态面板', async ({ page }) => {
    await page.goto('/admin/orders?fixture=empty');
    const panel = page.getByTestId('orders-empty');
    await expect(panel).toBeVisible();
    await expect(panel).toHaveScreenshot('orders-empty-panel.png', { maxDiffPixels: 0, animations: 'disabled' });
  });
});
```

```ts
// playwright.config.ts（关键配置）
import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  fullyParallel: true,
  retries: process.env.CI ? 1 : 0,
  timeout: 30_000,
  expect: {
    timeout: 5_000,
    toHaveScreenshot: { threshold: 0.2, maxDiffPixelRatio: 0.01, animations: 'disabled', caret: 'hide' },
  },
  reporter: process.env.CI ? [['html', { open: 'never' }], ['github']] : [['list'], ['html', { open: 'never' }]],
  snapshotPathTemplate: '{testDir}/__screenshots__/{testFilePath}/{arg}{ext}',
  use: {
    ...devices['Desktop Chrome'],
    baseURL: process.env.BASE_URL ?? 'http://127.0.0.1:4173',
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    colorScheme: 'light',
    deviceScaleFactor: 1,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: 'npm run preview -- --port 4173 --strictPort',
    url: 'http://127.0.0.1:4173',
    reuseExistingServer: !process.env.CI,
  },
});
```

> 边界：`snapshotPathTemplate` 不包含 `{platform}` 时，同一张基线必须在所有执行环境渲染一致。做法是只在 CI 同款容器镜像里生成基线，本地也通过同一镜像运行视觉测试；不要用 macOS 生成的基线与 Linux CI 对比，字体栅格化、抗锯齿和默认字体包不同，必然产生假差异。

### 6.3 基线的生成、审阅与更新流程

![基线的生成、审阅与更新流程](./assets/02-axe与Playwright可访问性和视觉回归测试/03-基线的生成-审阅与更新流程.svg)

基线更新规则：

- 只有“预期改动”才更新，PR 描述里附上 `old` / `new` / `diff` 或说明变更范围；
- 更新基线与功能代码放同一个 PR，审阅者必须查看截图 diff；
- 一次 PR 中基线文件变更超过约定数量（例如 10 张）时，要求拆 PR 或附设计稿链接；
- 基线文件（`__screenshots__/`）进 Git，二进制文件增长明显时定期清理废弃场景，不要把 `test-results/` 提交进去。

```bash
# 终端：项目根目录，通过容器镜像生成与 CI 一致的基线
docker run --rm --ipc=host -v "$PWD":/work -w /work \
  mcr.microsoft.com/playwright:v1.56.0-noble \
  npm run test:visual:update
```

预期输出末尾为 `3 passed (2.1s)`，三张 PNG 出现在 `tests/__screenshots__/` 下，等待提交审阅。

### 6.4 跨平台字体、渲染差异与阈值选择

| 差异来源 | 典型表现 | 处理 |
|---|---|---|
| 操作系统字体不同 | 文本整体错位 1–3 像素，差异像素成片 | 固定容器镜像并安装相同字体包 |
| 字体未加载完 | 首次出现 fallback 字体截图 | 等待 `document.fonts.ready`，必要时 `page.waitForLoadState('networkidle')` |
| 设备像素比不同 | 高分屏 2x 截图尺寸翻倍 | 配置固定 `deviceScaleFactor: 1` |
| 滚动条出现 | 右侧多出 15px 栏，整页偏移 | 固定视口与测试数据，或 `scrollbar` 样式稳定 |
| 抗锯齿与 GPU | 圆角、阴影边缘零星差异 | 合理 `threshold: 0.2`，不要用“1 像素都不许差”惩罚性阈值 |
| 时间/随机数据 | 每次不同区域 | `clock.setFixedTime`、固定 fixture、`mask` |

> 边界：把 `maxDiffPixelRatio` 调到 5% 以上等于放弃门禁；用 `mask` 盖住半屏等于只测了外壳。每个放宽都需要在测试注释里写原因和到期复核时间。

## 七、常见故障排查

先看失败产物里的 `expected` / `actual` / `diff` 三张图和 `error-context`，再判断是产品问题、测试数据问题还是渲染环境问题。

| 现象 | 常见原因 | 第一条检查 |
|---|---|---|
| axe 明明有违规却没让测试失败 | 只断言了 `violations.length` 未按严重级别过滤，或异常被 try/catch 吞掉 | 查看 `a11y-report/*.json` 的 `blocking` 与 `all` 字段 |
| `color-contrast` 报违规但看着颜色够深 | 渐变/背景图/半透明叠层导致 axe 取错背景，或字体加粗字号达到大文本门槛 | 读出 `node.any[].data` 的 `fgColor`/`bgColor`/`fontSize`，人工用对比度公式复算 |
| 弹窗里的问题一个都没扫出来 | 扫描时弹窗未打开，或弹窗挂在 `aria-hidden` 容器下 | 扫描前先断言 `dialog` 可见，再调用 `analyze()` |
| 豁免后同规则新问题也消失了 | `target` 写得太宽（如只写 `.banner`） | 把 `target` 收紧到完整选择器并加测试固定命中范围 |
| 豁免过期但 CI 还是绿 | 过期检查写在 helper 里但该用例没走 helper，或日期用了本地时区 | `grep -rn "AxeBuilder" tests/` 确认所有扫描都经过 `expectNoBlockingA11y` |
| 截图在本地通过、CI 必然失败 | 本地 macOS 基线 + CI Linux 渲染；字体或滚动条不同 | 用 `mcr.microsoft.com/playwright:vX.Y.Z-noble` 在同镜像里跑，检查基线生成环境 |
| 基线图里出现了错误页面或骨架屏 | 截图前只等了 `networkidle`，没等关键元素可见；基线被“顺手更新”污染 | `git log -- tests/__screenshots__/` 查最近改动，测试前置断言标题或表格行可见 |
| 时间或随机数字导致隔次失败 | 未冻结 `Date`，或 fixture 数据每次请求都变 | 在 `goto` 前 `page.clock.setFixedTime`，检查接口返回是否固定 |
| 视口/设备差异导致整页错位 | 测试内改了视口但基线按旧视口生成；多个项目共用同一文件名 | 同名截图放进函数参数或不同 `{projectName}`，重跑确认实际 viewport |
| 动画或光标导致零星差异 | 未关动画、`caret` 可见、过渡未结束 | 全局 `animations: 'disabled'`、`caret: 'hide'`，断言动画结束元素 |
| 遮罩没盖住动态区域 | `mask` 传了定位器但元素在 iframe/canvas 里，或定位器匹配了 0 个节点 | 先 `await expect(maskLocator).toBeVisible()`，canvas 内容改用固定数据 |
| 差异图一片红但肉眼几乎看不出 | 阈值过严或子像素抗锯齿 | 调 `threshold` 到 0.2，确认不是 `deviceScaleFactor` 不一致 |

定位产物用 `npx playwright show-report playwright-report` 打开 HTML 报告，`find test-results -name "*-diff.png"` 直接找差异图；复跑时不要加 `--update-snapshots`。

> 边界：不要用 `--update-snapshots` “让 CI 变绿”；也不要用 `--retries` 掩盖视觉抖动。重试只适合已定位的外部依赖抖动，并且重试后通过的用例要记录为 flaky 进入治理。

## 八、最佳实践案例

![axe与Playwright可访问性和视觉回归测试案例执行流程](./assets/02-axe与Playwright可访问性和视觉回归测试/04-案例执行流程.svg)

### 8.1 案例背景

一个 3 人维护的订单管理后台（React + TypeScript + Vite，6 个页面），上线半年后做了首次无障碍审计：axe 扫出 2 个 `critical`、18 个 `serious` 节点，键盘用户打不开“更多筛选”弹窗，空表单提交后错误提示只变红不播报。视觉方面没有任何截图测试，线上先后出现两次回归：1366 宽下“导出”按钮被挤出屏幕、空状态图标缺失；另有一次发版后表格行高变化导致后端字段看不清，靠用户反馈才发现。

目标：PR 阶段阻断 `critical`/`serious` 可访问性违规；为订单列表 1440/1366 宽和空状态建立视觉基线；所有视觉测试与 CI 使用同一容器镜像；新增门禁总耗时不超过 4 分钟；不引入商业平台。

### 8.2 案例实操

目录在第二节和第六节的基础上补齐：`tests/a11y/` 放 `smoke`、`structure`、`keyboard`、`form`、`aria`、`orders` 六个 spec，`tests/support/a11y.ts` 放统一扫描 helper，`tests/__screenshots__/` 存基线，`.github/workflows/a11y-visual.yml` 为第 5.3 节的门禁。

第一步，修代码而不是加豁免。表单错误关联用第 4.3 节的 `OrderNoField`；弹窗焦点管理按第 4.1 节要点实现 `AppDialog`；把设计 token 里的 `placeholder` 从 `#94a3b8` 改为 `#64748b`（与 `text-muted` 同值，实测 4.77:1）。旧横幅渐变背景难以自动判定，按第 3.4 节格式在 `a11y-exemptions.json` 登记一条豁免：`rule` 为 `color-contrast`，`target` 为 `header .legacy-banner .banner-subtitle`，工单 `A11Y-142`，负责人 `design-system`，`expires` 为 `2027-01-31`，原因写明“品牌升级后替换为纯色背景”。

第二步，确认 token 对比度全部通过：

```bash
# 终端：项目根目录
node scripts/check-contrast.mjs
```

预期输出四行 `PASS`：`text-primary-on-surface 14.64:1`、`text-muted-on-surface 4.77:1`、`danger-on-surface 6.47:1`、`placeholder-on-surface 4.77:1`（均满足 min 4.5）。

第三步，运行全量可访问性测试并生成摘要：

```bash
# 终端：项目根目录
npx playwright test tests/a11y --reporter=list
node scripts/a11y-summary.mjs
```

预期输出（修复后）：

```text
Running 12 tests using 4 workers
  ✓  1 [chromium] › tests/a11y/aria.spec.ts › 筛选弹窗的 ARIA 结构保持稳定 (1.4s)
  ✓  2 [chromium] › tests/a11y/form.spec.ts › 订单号校验失败时错误可被读屏关联 (1.2s)
  ✓  4 [chromium] › tests/a11y/keyboard.spec.ts › 筛选弹窗困住焦点，Esc 关闭后归还焦点 (1.9s)
  12 passed (11.7s)

| 场景 | 阻断节点 | 非阻断节点 | 阻断规则 |
|---|---:|---:|---|
| orders-create-dialog | 0 | 1 | - |
| orders-list | 0 | 2 | - |
| orders-validation-error | 0 | 1 | - |
| smoke | 0 | 0 | - |
```

第四步，用容器镜像生成视觉基线并提交审阅：

```bash
# 终端：项目根目录
docker run --rm --ipc=host -v "$PWD":/work -w /work \
  mcr.microsoft.com/playwright:v1.56.0-noble \
  npm run test:visual:update
git status --short tests/__screenshots__
```

预期输出：`3 passed (2.4s)`，`git status` 列出三张新增 PNG：`orders-list-1440.png`、`orders-list-1366.png`、`orders-empty-panel.png`。

第五步，PR 流水线使用第 5.3 节的 `.github/workflows/a11y-visual.yml`，由 `pull_request` 触发，先跑 token 对比度，再跑 `tests/a11y` 与 `tests/visual`，无论成败都汇总报告并上传 `a11y-report/`、`playwright-report/`、`test-results/`。评审规则写进团队约定：涉及 `__screenshots__/` 的 PR 必须附差异说明并由另一人查看报告；修改 `a11y-exemptions.json` 必须带工单号。

第六步，视觉门禁第一次真实拦截：某次样式调整让表格行高从 40px 变成 34px，PR 中 `orders-list-1440.png` 对比失败并生成 diff 图；开发者查看 diff 后确认是误改的全局 `line-height`，修复后重新通过。失败时的输出形态：

```text
✘ 1 [chromium] › tests/visual/admin-orders.spec.ts › 订单管理视觉基线 › 列表页 1440 宽 (1.8s)
  1) Error: expect(page).toHaveScreenshot(expected)
    31250 pixels (ratio 0.012 of all image pixels) are different.
    Snapshot: orders-list-1440.png
    See the diff in the Playwright report: playwright-report/index.html
```

### 8.3 案例结果

| 指标 | 改造前 | 改造后 |
|---|---|---|
| axe `critical` + `serious` 阻断节点 | 20（2 critical + 18 serious） | 0 |
| axe `moderate` + `minor` 节点 | 31 | 9（已建 issue，夜间跟踪） |
| 豁免条目 | 0（问题积压） | 1（带到期日与负责人） |
| 键盘弹窗路径 | 打不开、焦点逃逸 | 自动化用例覆盖，焦点循环与归还通过 |
| 视觉基线 | 0 | 3 张（1440、1366、空状态面板） |
| 门禁新增耗时 | — | 约 3 分 10 秒（含浏览器容器与报告上传） |
| 上线后 UI 回归 | 半年 2 次 | 首月拦截 4 次（2 次真实回归、2 次预期改版更新基线） |

复盘三个教训：

- 第一次在 macOS 生成基线，CI 全部失败，差异集中在字体边缘；改用统一 Playwright 容器镜像生成后差异消失，**基线必须由与 CI 相同的渲染环境产出**；
- 订单列表页的时间列导致每天首次运行失败，`page.clock.setFixedTime` 在 `goto` 之前调用后解决，**冻结时间要早于页面首次渲染**；
- 一条“临时”豁免两周后没人记得，CI 没有过期检查；加入 `expires` 校验后，到期当天流水线直接报错并推动清理，**豁免没有到期日就等于删除门禁**。

边界仍在：读屏实际体验（NVDA/VoiceOver 播报顺序、错误提示是否听得懂）不在这套自动化里，团队把它放进每月一次的人工走查清单；视觉基线只覆盖订单列表与空状态两个高价值场景，不追求全站截图。
