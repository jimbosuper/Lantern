---
title: "移动Web与H5适配"
category: "08-移动端"
---

# 移动Web与H5适配

> 这篇从移动 Web 与 WebView 的能力边界和调试环境讲起，经过 viewport 与响应式布局、安全区与高清屏、触控与滚动、软键盘与输入法、性能优化、微信与 App WebView 接入，最后落到排障现场手册和一个把桌面管理页适配为移动端 H5 的完整案例。

> 学完能给移动端页面配好 viewport、安全区与响应式布局，处理刘海屏、1px 细线、软键盘、滚动穿透与中文输入法，按 LCP/CLS/INP 优化并用 Lighthouse 验证，还能在微信内置浏览器和 App WebView 中完成 JSSDK 分享、桥接与缓存治理。

## 一、移动 Web 的能力边界与调试环境

![移动Web与H5适配技术全景](./assets/04-移动Web与H5适配/01-技术全景.svg)

**核心判断**：移动端 H5 的问题大多不是“CSS 写错了”，而是页面跑在一个能力、尺寸和交互方式都与桌面不同的容器里。适配的第一步是确认目标容器（系统浏览器、App WebView、微信内置浏览器）的内核、视口行为与桥接能力，再决定哪些效果可以依赖、哪些必须降级。

> 版本基线（2026-11）：Chrome/Edge 155、Safari 27（iOS 27）、Firefox 148，Android System WebView 与 Chrome 同版本；微信内置浏览器为 XWeb 内核（Chromium 15x）；Vite 8.x、TypeScript 5.9+、Sass 1.9x；Chrome DevTools 155、Lighthouse 13.x、vConsole 3.15+、Eruda 3.x。最低支持基线为 Chromium 120 / Safari 16.4，更低内核只给升级提示。

### 1.1 三种承载容器与能力边界

| 容器 | 内核与更新 | 典型限制 | 适配要点 |
|---|---|---|---|
| 系统浏览器 Chrome / Safari | 跟随系统或商店，最新 | 无原生桥；地址栏改变可视高度 | 作为能力上限与降级基线；用 `dvh`/`svh` 布局 |
| App WebView（System WebView / WKWebView） | 跟随系统 WebView | 文件选择、下载、相机、支付依赖原生；调试默认关闭；进程回收丢状态 | 桥接先探测再调用并设超时；关键状态放服务端或 URL |
| 微信内置浏览器（XWeb） | 随微信版本，通常慢于系统 | 分享、选图、定位、支付依赖 JSSDK 与公众号配置；缓存更激进；签名受 URL 影响 | 页面可独立运行；JSSDK 做存在性判断；入口 `no-cache` |

![三种承载容器与能力边界](./assets/04-移动Web与H5适配/02-三种承载容器与能力边界.svg)

> 边界：H5 能调用什么由宿主容器授权决定。微信里定位要公众号配置与用户授权，App WebView 里支付要原生 SDK；页面必须有无桥接时的降级路径，不能把核心流程只做成桥接版本。

### 1.2 调试环境：DevTools 设备模拟、真机与远程调试

设备模拟器负责断点布局与网络限速，真机负责软键盘、安全区、惯性滚动、JSSDK 和真实性能。模拟器固定基线：iPhone 14 Pro（393×852，DPR 3）与 Pixel 7（412×915，DPR 2.625），Slow 4G、4× CPU slowdown、Disable cache；模拟器 DPR 不影响 `env(safe-area-inset-*)` 的真实取值，安全区必须用真机或带刘海模拟的 iOS 模拟器确认。

| 手段 | 能发现 | 发现不了 | 入口 |
|---|---|---|---|
| Chrome DevTools 设备模拟 | 断点布局、DPR 细线、媒体查询、网络与 CPU 限速 | 真实软键盘、iOS 橡皮筋、微信 JSSDK | `Cmd+Shift+M` |
| Android 真机远程调试 | 真机渲染、WebView、软键盘、触摸 | 微信内 JSSDK 环境 | `adb` + `chrome://inspect` |
| iOS Safari Web Inspector | WKWebView、视口、安全区、键盘 | 微信内 JSSDK 环境 | iPhone 设置 → Safari → 高级 → 网页检查器 |
| 页面内调试面板 | 微信内日志、网络、Storage | 原生层与内核性能 | vConsole / Eruda，仅测试环境 |

Android WebView 要被 `chrome://inspect` 看到，宿主必须在 debug 构建调用 `WebView.setWebContentsDebuggingEnabled(true)`，release 保持关闭。真机联调本地服务用 `adb reverse`：

```bash
# 目录：项目根目录
adb devices -l
adb reverse tcp:5173 tcp:5173 && adb reverse --list
```

预期输出（示例，序列号与型号随机器变化）：

```text
R5CT10ABCDE  device product:dm1qxxx model:SM_S911B device:dm1q transport_id:1
host-17 tcp:5173 tcp:5173
```

### 1.3 页面内调试：vConsole 与 Eruda

页面内面板是微信和 App WebView 里唯一能看日志、网络和 Storage 的手段，但只能进测试包：它会暴露接口地址、Token 与页面结构。vConsole 与 Eruda 二选一，后者更重，同时引入会互相遮挡并放大包体。

```ts
// 文件：web/src/utils/debugPanel.ts
export async function setupDebugPanel() {
  // 构建期环境变量 + 运行期 URL 参数双重开关，缺一不启用
  const on = import.meta.env.VITE_DEBUG_PANEL === 'true' && new URLSearchParams(location.search).get('debug') === '1';
  if (!on) return;
  const { default: VConsole } = await import('vconsole');
  new VConsole({ theme: 'light', maxLogNumber: 500 });
}
```

验证线上构建没有残留面板代码，`npm run build` 后执行 `grep -ril "vconsole\|eruda" dist/assets || echo "prod bundle clean"`，预期输出 `prod bundle clean`。

> 边界：调试面板不是性能分析工具，它会注入大量 DOM 与日志，测得的 LCP 与帧率不可信；线上排障靠错误监控与日志上报，不能偷偷打开调试面板。

## 二、viewport、响应式布局与字体缩放

**核心判断**：移动端布局的起点是“可伸缩的视口 + 移动优先的断点 + 可随用户设置缩放的字号”，而不是把桌面 1200px 稿子按比例缩到 375px。固定像素宽度、`user-scalable=no` 和整页 `vw` 缩放会在横屏、分屏、折叠屏和大字号上同时出问题。

### 2.1 viewport meta 与三类视口

浏览器里有三个视口：布局视口（CSS 布局的基准宽度）、视觉视口（真正可见的区域，缩放与软键盘会改变它）、理想视口（按设备宽度排版）。`width=device-width` 把布局视口对齐到理想视口；不写时移动浏览器按约 980px 布局，页面整体缩得很小。

```html
<!-- 文件：web/index.html -->
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content" />
<meta name="format-detection" content="telephone=no, email=no" />
```

| 属性 | 作用 | 注意点 |
|---|---|---|
| `width=device-width` + `initial-scale=1` | 布局视口等于设备宽度，初始不缩放 | 不写按约 980px 排版，整页缩小 |
| `viewport-fit=cover` | 内容延伸到刘海与圆角区域 | 不写则 `env(safe-area-inset-*)` 恒为 0 |
| `interactive-widget=resizes-content` | 软键盘弹出时缩小布局视口 | Chrome Android 108+ 生效，默认 `resizes-visual` |
| `maximum-scale` / `user-scalable=no` | 禁止双指缩放 | 不推荐，破坏可访问性；iOS 10 起 Safari 忽略 |

### 2.2 移动优先的响应式布局与字体缩放

基础样式服务 360–430px 手机，再用 `min-width` 媒体查询为平板（768px）和桌面（1024px）追加规则。组件级适配用容器查询 `@container`，让卡片按自身宽度变形而不是按整个视口猜；320px 窄屏用 `min(100%, …)` 防止 Grid 撑破。字号用 `rem` 作上下限、`vw` 作中间值的 `clamp()`，根元素不写死 `16px`，保留用户调大字号的权利；输入控件字号必须 ≥ 16px，否则 iOS Safari 聚焦时会放大整个页面。

```css
/* 文件：web/src/styles/layout.css */
*, *::before, *::after { box-sizing: border-box; } /* 统一盒模型；下面两行关闭 iOS 横屏文本自动放大并设基础字体 */
html { -webkit-text-size-adjust: 100%; text-size-adjust: 100%; }
body { margin: 0; font: 400 var(--fs-body, 1rem) / 1.5 system-ui, -apple-system, "PingFang SC", sans-serif; }
:root { --fs-xs: clamp(0.75rem, 0.7rem + 0.25vw, 0.875rem); --fs-body: clamp(0.9375rem, 0.9rem + 0.25vw, 1rem); --fs-title: clamp(1.125rem, 1rem + 1vw, 1.5rem); }
input, select, textarea { font-size: max(16px, 1rem); }
.page { width: min(100% - 24px, 720px); margin-inline: auto; padding-block: 12px calc(72px + env(safe-area-inset-bottom, 0px)); }
.card-grid { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(min(100%, 280px), 1fr)); }
.ticket-card { container-type: inline-size; padding: 12px 14px; border-radius: 12px; background: #fff; }
@container (min-width: 420px) { .ticket-card__meta { display: grid; grid-template-columns: 1fr 1fr auto; align-items: center; gap: 8px; } }
@media (min-width: 768px) { .page { width: min(100% - 48px, 960px); padding-block: 20px 32px; } }
.ticket-no { font-variant-numeric: tabular-nums; overflow-wrap: anywhere; } /* 长工单号不撑破卡片 */
```

正文建议 15–17px、行高 1.5–1.6；按钮用 `min-height`、内边距和 `rem`，允许换行；不要为“还原设计稿”把正文压到 12px 以下或把触控目标压到 44px 以下。

### 2.3 视口单位：vw、vh、dvh、svh、lvh

移动浏览器的地址栏和工具栏会随滚动收起或展开。`vh` 对应工具栏隐藏时的大视口，所以 `100vh` 常常比当前可见区域高，固定底栏被顶出屏幕；`dvh` 随工具栏实时变化，`svh` 始终按工具栏可见的最小视口计算。

| 单位 | 基准 | 滚动时变化 | 适用场景 | 注意 |
|---|---|---|---|---|
| `vw` / `%` | 视口/父容器宽度 | 否 | 流式宽度 | 全宽用 `100%`，不用 `100vw`（滚动条溢出） |
| `vh` | 大视口高度 | 否 | 仅作旧内核回退 | 单独使用底部会被工具栏遮住 |
| `svh` | 最小视口高度 | 否 | 首屏 Hero、启动页 | 滚动时布局稳定 |
| `dvh` | 当前动态高度 | 是 | 应用壳、弹层最大高度 | 滚动时高度变化可能触发重排 |

```css
/* 文件：web/src/styles/viewport.css */
.hero { min-height: 100vh; min-height: 100svh; } /* 回退 + 稳定首屏 */
.app-shell { height: 100vh; height: 100dvh; display: flex; flex-direction: column; overflow: hidden; }
.app-shell__main { flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; } /* min-height: 0 才能内部滚动 */
```

> 边界：`dvh` 在滚动中反复变化，页面里同时有 `dvh` 高度、监听 resize 的图表和固定元素时容易抖动；首屏静态布局用 `svh`，只有需要贴住当前可视区的应用壳、聊天页才用 `dvh`。

## 三、安全区、刘海屏与高清屏

**核心判断**：屏幕形态适配只做两件事——让内容避开物理遮挡（刘海、圆角、挖孔、Home 指示条），让设计稿的 1px 细线在高分屏上仍是 1 个物理像素。前者靠 `viewport-fit=cover` 加 `env(safe-area-inset-*)`，后者靠 DPR 判断与缩放。

### 3.1 安全区变量与固定底栏

四个环境变量由浏览器按屏幕形态与方向计算，只有在 viewport 声明 `viewport-fit=cover` 时才可能非零。竖屏通常用 top 与 bottom，横屏时刘海跑到左侧或右侧，left/right 才非零。

```css
/* 文件：web/src/styles/safe-area.css */
:root { --safe-top: env(safe-area-inset-top, 0px); --safe-right: env(safe-area-inset-right, 0px); --safe-bottom: env(safe-area-inset-bottom, 0px); --safe-left: env(safe-area-inset-left, 0px); --tabbar-height: 56px; }
.app-header { position: sticky; top: 0; padding-top: var(--safe-top); background: #fff; }
.app-main { padding: 0 max(12px, var(--safe-right)) calc(var(--tabbar-height) + var(--safe-bottom) + 12px) max(12px, var(--safe-left)); }
.tabbar-fixed { position: fixed; left: 0; right: 0; bottom: 0; box-sizing: border-box; height: calc(var(--tabbar-height) + var(--safe-bottom)); padding: 0 var(--safe-right) var(--safe-bottom) var(--safe-left); background: #fff; }
```

| 形态（示例） | 竖屏 top | 竖屏 bottom | 横屏 left/right | 说明 |
|---|---|---|---|---|
| iPhone SE（Home 键） | 0 | 0 | 0 | 普通矩形屏 |
| iPhone 14–16（灵动岛/刘海） | 47–59px | 34px | 47–59px | Home 指示条 + 圆角 |
| Android 挖孔 + 手势导航 | 24–40dp | 16–24dp | 0–32dp | ROM 差异大，以真机 computed 值为准 |
| Android 三键导航 | 24–40dp | 0 | 0–32dp | 底部由系统导航栏占位 |

真机 Safari Web Inspector 里读 `getComputedStyle(document.documentElement).getPropertyValue('--safe-bottom')`，iPhone 带 Home 指示条的竖屏预期为 `34px`，无 Home 指示条为 `0px`。

> 边界：`env()` 的回退参数只在变量不存在时生效，不会修复“忘了写 `viewport-fit=cover`”。软键盘弹出时 Home 指示条被键盘替代，安全区与键盘高度直接相加会多出空白，应取两者 `max()`（见 5.1）。

### 3.2 devicePixelRatio 与 1px 边框

`devicePixelRatio`（DPR）是物理像素与 CSS 像素的比值。设计稿按物理像素画 1px 细线，代码里写 `border-bottom: 1px solid` 在 DPR=2 时占 2 个物理像素、DPR=3 时占 3 个，看起来又粗又糊。常见 DPR 为 1/2/3（部分 Android 为 1.5/2.625/3.5），缩放系数取 `1 / DPR`。

| 方案 | 写法 | 优点 | 缺点 | 适用 |
|---|---|---|---|---|
| 半像素 | `border-width: 0.5px` | 简单 | Android 常四舍五入回 1px，DPR=3 仍偏粗 | iOS 专属样式 |
| 伪元素 + `scale` | 1px 伪元素按 DPR 缩放 | 各端一致，支持单边 | 需要 `position: relative` | 首选通用方案 |
| `border-image` | 九宫格图或渐变切边框 | 支持圆角与渐变 | 切片与自适应要调，维护成本高 | 卡片四边描边 |
| `box-shadow` | `inset 0 -0.5px 0 #e5e7eb` | 不改布局 | 有模糊感，四边难控 | 临时补丁 |

```scss
// 文件：web/src/styles/hairline.scss
@mixin hairline($position: bottom, $color: #e2e8f0) {
  position: relative;
  &::after {
    content: ""; position: absolute; pointer-events: none; background: $color;
    #{$position}: 0; left: 0; right: 0; height: 1px;
    transform: scaleY(0.5); transform-origin: if($position == bottom, 0 100%, 0 0);
    @media (-webkit-min-device-pixel-ratio: 3), (min-resolution: 3dppx) { transform: scaleY(0.3333); }
  }
}
.ticket-item { @include hairline(bottom, #e2e8f0); padding: 12px 0; }
```

在 DPR=3 的模拟器里选中元素，Computed 面板应看到 `::after` 的布局高度 `1px` 与缩放后的 transform；控制台读取 `getComputedStyle(el, '::after')` 的 `height` 与 `transform`，预期输出 `1px | matrix(1, 0, 0, 0.33333, 0, 0)`，放大截图是单像素灰线。

> 边界：伪元素细线要求宿主 `position: relative` 且不是 `display: inline`；`tr` 上定位伪元素不稳定，应放在 `td` 或块级容器。`transform` 只影响绘制不占布局，和设计稿标注不是同一套计量，评审时对齐“视觉 1 物理像素”。

### 3.3 横竖屏、折叠屏与窄高屏

横屏不只是变宽：左右出现安全区、可用垂直空间变少；折叠屏展开时宽度从 375px 跳到 700px+，分屏时窗口连续变化。做法：横屏用 `@media (orientation: landscape) and (max-height: 480px)` 压缩头图并把左右 `padding` 设为 `max(16px, env(safe-area-inset-left/right))`；折叠屏与平板用 `max-width` 限制行长、多列交给 Grid；窄屏按 320px 验证；触控设备只在 `@media (hover: hover) and (pointer: fine)` 下启用悬停样式，不监听 `resize` 做重逻辑。

## 四、触控、手势与滚动

**核心判断**：移动端的“点击”不是鼠标点击的等价物，它要经过触摸、移动阈值、合成 `click` 和手势竞争。滚动卡顿、点击不灵、弹层穿透，根因通常在事件监听方式（是否 passive）、手势归属（浏览器还是页面）和滚动容器（body 还是内部容器）三件事上。

### 4.1 触摸事件、Pointer Events 与点击延迟

`touchstart → touchmove → touchend` 是触摸事件；`pointerdown/pointermove/pointerup` 把触摸、鼠标、触控笔统一成一套接口，带 `pointerType` 与 `isPrimary`。浏览器在 `touchend` 后若未发生滚动或取消，会合成一次 `click`。早期浏览器在 `click` 前等约 300ms 判断是否双指缩放；写了 `width=device-width` 的现代浏览器已取消这段延迟，残留的“点不动”多来自错误的 `preventDefault`、`touch-action` 或重复监听：普通按钮只绑 `click`，手势用 Pointer Events，不同时绑两套；触屏上的 `:hover` 会粘住，悬停样式必须包在 `@media (hover: hover) and (pointer: fine)` 里。

```css
/* 文件：web/src/styles/touch.css */
button, a, [role="button"] {
  min-height: 44px; min-width: 44px;   /* 触控目标不小于 44×44 CSS px */
  touch-action: manipulation;          /* 去掉双击缩放竞争，保留双指缩放 */
  -webkit-tap-highlight-color: transparent; cursor: pointer;
}
.swipe-card { touch-action: pan-y; user-select: none; -webkit-user-select: none; } /* 纵向仍由浏览器滚动 */
.ticket-row:active { background: #e2e8f0; } /* 按压即时反馈，替代会粘住的 :hover */
```

### 4.2 手势封装：滑动与方向判定

手势用 Pointer Events 实现：只跟踪主指针，记录起点、时间与指针 ID，`pointerup` 时按位移与时长判方向，`pointercancel` 立即放弃。阈值建议 48px、时长上限 600ms，小于阈值留给浏览器当点击；滑动元素配 `touch-action: pan-y`，纵向滚动仍归浏览器。组件在 `useEffect` 里对卡片 `ref` 调用下面函数并返回清理函数。长按菜单与 `contextmenu`、iOS 文本选择冲突，不推荐在列表中自定义长按；滑动删除必须同时提供可见按钮作为等价入口。

```ts
// 文件：web/src/utils/gesture.ts
export type SwipeDirection = 'left' | 'right' | 'up' | 'down';

export function bindSwipe(el: HTMLElement, onSwipe: (dir: SwipeDirection) => void, { threshold = 48, timeout = 600 } = {}) {
  let pointerId = -1, startX = 0, startY = 0, startAt = 0;
  const onDown = (e: PointerEvent) => {
    if (e.isPrimary) { pointerId = e.pointerId; startX = e.clientX; startY = e.clientY; startAt = e.timeStamp; }
  };
  const onUp = (e: PointerEvent) => {
    if (e.pointerId !== pointerId) return;
    pointerId = -1;
    const dx = e.clientX - startX, dy = e.clientY - startY;
    if (e.timeStamp - startAt > timeout || Math.max(Math.abs(dx), Math.abs(dy)) < threshold) return;
    onSwipe(Math.abs(dx) > Math.abs(dy) ? (dx < 0 ? 'left' : 'right') : dy < 0 ? 'up' : 'down');
  };
  const onCancel = () => { pointerId = -1; };
  el.addEventListener('pointerdown', onDown); el.addEventListener('pointerup', onUp); el.addEventListener('pointercancel', onCancel);
  return () => { // 组件卸载时成对移除，避免监听泄漏
    el.removeEventListener('pointerdown', onDown); el.removeEventListener('pointerup', onUp); el.removeEventListener('pointercancel', onCancel);
  };
}
```

### 4.3 滚动、惯性、passive 与滚动穿透

移动端滚动优先交给浏览器：页面主体滚动，固定头底栏用 `sticky`/`fixed`，弹层内部单独滚动。内部滚动容器设 `overscroll-behavior: contain` 阻断滚动链；Android Chrome 上 `overscroll-behavior-y: contain` 还能关掉下拉刷新，iOS Safari 的原生下拉刷新无法用 CSS 关闭。`-webkit-overflow-scrolling: touch` 在现代 iOS 已是默认，无需再写。

Chrome 把 `window`、`document`、`body` 上的 `touchstart`/`touchmove` 监听默认设为 passive，让浏览器不必等 JS 就能开始滚动；在里面调用 `preventDefault()` 会报 `[Intervention] Unable to preventDefault inside passive event listener invocation.`。只读的滚动统计显式写 `{ passive: true }` 并用 rAF 节流，列表曝光与触底加载用 `IntersectionObserver`，只有跟手拖拽抽屉这类必须阻止滚动的元素才用 `{ passive: false }`；不要在滚动回调里读 `scrollHeight` 等触发布局计算的属性。

弹层打开时锁住 body 滚动是防穿透最稳的做法：给 body 设 `position: fixed` 并把 `top` 设为当前 `scrollY` 的负值，关闭时恢复样式并滚回原位置；只写 `overflow: hidden` 在 iOS Safari 上锁不住。

```ts
// 文件：web/src/utils/scrollLock.ts
let lockCount = 0, savedScrollY = 0;
const scrollbarWidth = () => window.innerWidth - document.documentElement.clientWidth;

export function lockBodyScroll() {
  if (lockCount++ > 0) return; // 支持多层弹层嵌套
  savedScrollY = window.scrollY;
  Object.assign(document.body.style, {
    position: 'fixed', top: `-${savedScrollY}px`, left: '0', right: '0', width: '100%',
    paddingRight: scrollbarWidth() > 0 ? `${scrollbarWidth()}px` : '',
  });
}
export function unlockBodyScroll() {
  if (lockCount === 0 || --lockCount > 0) return;
  Object.assign(document.body.style, { position: '', top: '', left: '', right: '', width: '', paddingRight: '' });
  window.scrollTo(0, savedScrollY);
}
```

弹层打开前页面滚到 480px，打开后在控制台读取 `getComputedStyle(document.body).position`、`document.body.style.top` 与 `window.scrollY`，预期输出 `fixed | -480px | 0`；关闭后 `window.scrollY` 回到 480。

> 边界：`position: fixed` 锁 body 会影响 `position: sticky` 元素并让页面视觉跳动，只在弹层打开期间使用，关闭必须恢复并写回滚动位置。

## 五、软键盘、表单输入与输入法

**核心判断**：软键盘是移动端最不统一的系统浮层：iOS Safari 缩小 visual viewport 而不改布局视口，Android Chrome 默认只缩 visual viewport（`resizes-visual`），声明 `interactive-widget=resizes-content` 才缩布局视口。表单要同时处理键盘高度、输入法组合态（composition）和自动填充，不能假设每次 `keyup` 都是最终输入。

### 5.1 软键盘顶起与 visualViewport

底部输入框被键盘遮住的根因是：布局仍按 `100dvh` 排版，键盘只改变了 `visualViewport.height`。聊天/评论输入条监听 `visualViewport` 把键盘高度写成 CSS 变量；普通表单聚焦时把输入框滚到可视区中部并设置 `scroll-padding-bottom`；Android 声明了 `resizes-content` 时布局视口本身被压缩，`100dvh` 自动适配，不再叠加键盘高度。

```ts
// 文件：web/src/utils/keyboard.ts
export function trackKeyboardInset() {
  const vv = window.visualViewport;
  if (!vv) return () => {};
  const update = () => {
    // iOS：innerHeight 不变、vv.height 变小；Android(resizes-content)：两者一起变小，差值接近 0
    const inset = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
    document.documentElement.style.setProperty('--keyboard-inset', `${Math.round(inset)}px`);
    document.documentElement.dataset.keyboard = inset > 80 ? 'open' : 'closed';
  };
  vv.addEventListener('resize', update); vv.addEventListener('scroll', update); update();
  return () => { vv.removeEventListener('resize', update); vv.removeEventListener('scroll', update); };
}
```

```css
/* 文件：web/src/styles/keyboard.css */
.composer {
  position: sticky; bottom: 0; display: flex; gap: 8px; padding: 8px 12px; background: #fff; border-top: 1px solid #e2e8f0;
  padding-bottom: calc(8px + max(var(--keyboard-inset, 0px), env(safe-area-inset-bottom, 0px))); /* 取较大值，不能相加 */
}
```

真机聚焦输入框后读取 `--keyboard-inset`：iOS 上等于键盘高度（示例 `336px`）；Android 声明 `resizes-content` 后为 `0px` 且布局高度同步变小。

### 5.2 表单输入、输入法组合态与校验

输入类型由三个属性配合决定：`type` 决定语义与校验，`inputmode` 决定键盘，`autocomplete` 决定自动填充与密码管理器行为。`type="number"` 对金额和编号并不友好（丢前导零、滚轮误改、部分 Android 键盘没有小数点），这类字段用 `type="text"` 加 `inputmode` 更可控。

| 字段 | 推荐写法 | 说明 |
|---|---|---|
| 手机号 | `type="tel" inputmode="tel" autocomplete="tel"` | 电话键盘 + 系统填充 |
| 短信验证码 | `type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="6"` | iOS/Android 可自动填充验证码 |
| 金额 | `type="text" inputmode="decimal"` + 两位小数校验 | 避免 `number` 的前导零与科学计数法 |
| 搜索框 | `type="search" enterkeyhint="search"` | 回车键显示“搜索” |
| 登录/密码 | `autocomplete="username"` / `current-password` | 触发密码管理器 |
| 工单号 | `autocapitalize="off" spellcheck="false"` | 关闭自动大写与拼写检查 |

中文输入法下，输入拼音会连续触发 `input`，但文本框里是拼音字母；按回车选词时 `keydown` 的 `isComposing` 为 `true`（部分环境 `keyCode === 229`）。如果每个 `input` 都发请求，或把选词回车当提交，就会出现“拼音也搜”“回车提前提交”。

```tsx
// 文件：web/src/components/TicketSearch.tsx（节选）
import { useRef, useState } from 'react';

export function TicketSearch({ onSearch }: { onSearch: (keyword: string) => void }) {
  const [value, setValue] = useState(''); const composingRef = useRef(false);
  return (
    <form role="search" onSubmit={(e) => {
      e.preventDefault();
      if (composingRef.current || !value.trim()) return;
      onSearch(value.trim()); // 只在提交时发请求，组合态期间不触发
    }}>
      <input type="search" inputMode="search" enterKeyHint="search" autoComplete="off" placeholder="输入工单号或关键词"
        value={value} onChange={(e) => setValue(e.target.value)}
        onCompositionStart={() => { composingRef.current = true; }}
        onCompositionEnd={(e) => { composingRef.current = false; setValue(e.currentTarget.value); }}
        onKeyDown={(e) => { // 选词回车不提交；Safari 与 Chrome 判断字段略有差异，两个都看
          if (e.key === 'Enter' && (composingRef.current || e.nativeEvent.isComposing)) e.preventDefault();
        }} />
      <button type="submit" aria-label="查询工单">查询</button>
    </form>
  );
}
```

真机验收搜索框：输入 `gongdan` 时网络面板不出现 `/api/tickets`；选词成“工单”后回车，只出现一次 `GET /api/tickets?keyword=%E5%B7%A5%E5%8D%95`。若做“输入停止即搜索”，防抖必须跳过组合态，在 `compositionend` 后再计时。校验放在提交时与失焦后，错误提示紧贴字段并用 `aria-describedby` 关联；不阻止粘贴，不用 `alert()` 做校验反馈（部分 WebView 会阻塞渲染）。

### 5.3 弹层与滚动穿透

弹层要同时做到：背景不可滚动、背景不可聚焦、内部滚动不传到 body、关闭后焦点与滚动位置恢复。`inert` 把背景移出焦点顺序与辅助技术树，配合 4.3 的 `scrollLock` 与 `overscroll-behavior: contain` 覆盖触控与键盘两类输入。

```tsx
// 文件：web/src/components/BottomSheet.tsx（节选：锁滚动与恢复）
useEffect(() => {
  if (!open) return;
  const app = document.getElementById('app'), previousFocus = document.activeElement as HTMLElement | null;
  app?.setAttribute('inert', ''); lockBodyScroll(); panelRef.current?.focus();
  const onKeyDown = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
  window.addEventListener('keydown', onKeyDown);
  return () => { // 关闭或卸载时全部还原，保证 unlockBodyScroll 一定执行
    app?.removeAttribute('inert'); unlockBodyScroll(); window.removeEventListener('keydown', onKeyDown); previousFocus?.focus();
  };
}, [open, onClose]);
// 渲染：<div className="sheet-mask" onClick={onClose}><div ref={panelRef} className="sheet-panel" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} onClick={(e) => e.stopPropagation()}>{children}</div></div>
```

```css
/* 文件：web/src/styles/sheet.css */
.sheet-mask { position: fixed; inset: 0; z-index: 1000; display: flex; align-items: flex-end; background: rgba(15, 23, 42, 0.45); }
.sheet-panel { width: 100%; max-height: 80vh; max-height: 80dvh; overflow-y: auto; overscroll-behavior: contain; background: #fff; border-radius: 16px 16px 0 0; outline: none; padding: 16px 16px calc(16px + env(safe-area-inset-bottom, 0px)); }
```

> 边界：`inert` 在 Chromium 102+、Safari 15.5+ 可用，低于最低基线时要回退为 `aria-hidden` + Tab 键拦截。关闭回调必须保证执行 `unlockBodyScroll`，一次异常就会让整页永久锁死；React StrictMode 下 effect 执行两次，引用计数锁保证不会错乱。

## 六、移动端性能：首屏、图片、字体与核心指标

**核心判断**：移动端性能瓶颈按出现频率通常是：网络 RTT 与图片体积 > 主线程长任务 > 字体与第三方脚本 > 框架本身。优化先守住 LCP、CLS、INP 三个 Core Web Vitals，再谈构建拆包；在 4 倍 CPU 降速和 Slow 4G 下测不出来的优化，不算移动端优化。

### 6.1 指标口径：LCP、CLS、INP

Core Web Vitals 取真实用户的第 75 百分位（p75）：LCP 衡量最大内容绘制，CLS 衡量布局偏移，INP 衡量交互到下一帧绘制的延迟。Lighthouse 用模拟网络与 CPU 预测，不能替代字段数据；TBT 是 INP 的实验室代理，不等于 INP。页面里用 `web-vitals` 的 `onLCP`/`onINP`/`onCLS`/`onTTFB` 采集，通过 `navigator.sendBeacon('/api/perf/web-vitals', …)` 上报，才能看到真实机型与网络下的 p75。

| 指标 | 含义 | 良好 | 需改进 | 差 | 常见诱因 |
|---|---|---|---|---|---|
| LCP | 视口内最大图片或文本块渲染时间 | ≤ 2.5s | 2.5–4.0s | > 4.0s | 首屏大图未压缩、懒加载了 LCP 图、字体阻塞、服务端慢 |
| CLS | 生命周期内布局偏移累计分数 | ≤ 0.1 | 0.1–0.25 | > 0.25 | 图片无尺寸占位、字体切换、异步插条 |
| INP | 交互延迟（输入 + 处理 + 呈现） | ≤ 200ms | 200–500ms | > 500ms | 输入回调重计算、大列表同步渲染、第三方脚本 |
| TTFB / FCP | 首字节 / 首次内容绘制 | ≤ 0.8s / ≤ 1.8s | 0.8–1.8s / 1.8–3.0s | 更高 | 无 CDN、无缓存、慢查询、渲染阻塞资源 |

### 6.2 图片：格式、响应式与懒加载

首屏体积的大头通常是图片。格式按 AVIF → WebP → JPEG/PNG 用 `<picture>` 降级；尺寸按 `srcset` + `sizes` 提供多档宽度，避免 1600px 原图塞进 393px 屏幕；首屏 LCP 图片绝不懒加载，要 `fetchpriority="high"`，首屏之外一律 `loading="lazy"`；所有图片写死 `width`/`height` 或 `aspect-ratio` 为 CLS 占位。反例：给首屏 Hero 加 `loading="lazy"` 把 LCP 推迟到滚动监听之后；`sizes="100vw"` 用在半宽卡片上导致下载 2 倍大的图；图片无占位，加载完把文字顶下去让 CLS 爆表。

```html
<!-- 文件：web/src/pages/TicketDetail.html：首屏 LCP 主图 + 首屏外懒加载图 -->
<picture>
  <source type="image/avif" srcset="/img/hero-640.avif 640w, /img/hero-960.avif 960w" sizes="100vw" />
  <source type="image/webp" srcset="/img/hero-640.webp 640w, /img/hero-960.webp 960w" sizes="100vw" />
  <img src="/img/hero-640.jpg" width="960" height="480" alt="工单现场照片" fetchpriority="high" decoding="async" />
</picture>
<img src="/img/evidence-01.webp" width="640" height="360" loading="lazy" decoding="async" alt="现场照片 1" />
```

```bash
# 目录：web/public/img，原图 hero.jpg 1600×800，412KB
cwebp -q 78 -resize 960 0 hero.jpg -o hero-960.webp && avifenc --min 30 --max 50 -s 6 hero.jpg hero-960.avif
ls -lh hero.jpg hero-960.webp hero-960.avif
```

预期输出（示例，体积取决于原图内容）：

```text
-rw-r--r--  1 dev  staff   412K hero.jpg
-rw-r--r--  1 dev  staff    38K hero-960.webp
-rw-r--r--  1 dev  staff    29K hero-960.avif
```

### 6.3 字体子集化与加载

中文品牌字体动辄 5–15MB，整包加载会同时拖垮 LCP 与流量。优先用系统字体栈；必须用品牌字体时按页面实际字符做子集化，只预加载首屏需要的子集，设置 `font-display: swap`，并用回退字体的 `ascent-override`、`descent-override` 调整行高以减少字体切换的 CLS。

```bash
# 目录：web/scripts，源字体为 6.8MB 思源黑体 OTF；chars.txt 收集静态文案与常用标点（约 900 字）
pipx run fonttools subset ../../assets/fonts/SourceHanSansSC-Regular.otf --text-file=chars.txt \
  --unicodes=U+0020-007E,U+3000-303F,U+FF00-FFEF --flavor=woff2 --output-file=../../public/fonts/shs-regular-subset.woff2
ls -lh ../../public/fonts/shs-regular-subset.woff2
```

预期输出（示例，原字体 6.8M，子集 128K）：

```text
-rw-r--r--  1 dev  staff   128K ../../public/fonts/shs-regular-subset.woff2
```

字体在 `web/src/styles/fonts.css` 中声明：`@font-face` 定义 `TicketSans` 并设置 `font-display: swap`（先用回退字体渲染，不阻塞首屏），再用同名族的 `TicketSans Fallback`（`src: local("PingFang SC"), local("Noto Sans SC")`，`ascent-override: 88%; descent-override: 12%; line-gap-override: 0%`）对齐回退字体行高。

> 边界：子集只覆盖收集到的字符，工单正文、用户昵称等动态文本不在子集里会回退到系统字体；正文区域直接用系统字体，或把子集拆成“常用字 + 动态补充字”。不要对正文中文字体做首屏预加载，128KB 预加载会和 LCP 图片抢带宽。

### 6.4 JS 拆分、长任务与 INP

移动端 CPU 比桌面慢 3–5 倍，桌面上 200ms 的长任务在手机上可能变成 800ms 卡顿。预算从紧：首屏路由 JS 不超过 170KB（gzip 后），CSS 不超过 50KB（gzip 后），第三方脚本全部异步延迟。构建上 `base: '/h5/'`、`build.target` 对齐最低基线、`manualChunks` 把 vendor 与按需的图表拆开、`sourcemap: 'hidden'` 只供错误监控上传；交互上把长列表过滤、大表格渲染分片，在片与片之间让出主线程；超过 100 行的列表再配虚拟滚动或分页，离屏模块用 `content-visibility: auto` 跳过渲染。

```ts
// 文件：web/src/utils/schedule.ts
// Chromium 129+ 原生 scheduler.yield 优先；不支持时退回 setTimeout(0)
const yieldToMain = () => typeof (globalThis as any).scheduler?.yield === 'function'
  ? (globalThis as any).scheduler.yield() : new Promise<void>((r) => setTimeout(r, 0));

export async function filterTickets(rows: Ticket[], keyword: string, render: (rows: Ticket[]) => void) {
  const matched: Ticket[] = []; // 每 200 条让出一次主线程，避免单次长任务超过 200ms
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].title.includes(keyword) || rows[i].id.includes(keyword)) matched.push(rows[i]);
    if (i > 0 && i % 200 === 0) await yieldToMain();
  }
  render(matched);
}
```

### 6.5 Lighthouse 与性能门禁

Lighthouse 用移动端模拟（Moto G Power 级 CPU 4× 降速、Slow 4G）给出实验室分数，适合版本回归，不是真实用户体验的唯一证据。CI 用 `@lhci/cli` 跑 3 次取中位数并断言：Performance ≥ 85、LCP ≤ 2.5s、CLS ≤ 0.1、TBT ≤ 200ms（`lighthouserc.json` 的 `assert.assertions` 用 `categories:performance` 与 `largest-contentful-paint` 等条目配置）；构建产物检查首屏 JS ≤ 170KB（gzip）、CSS ≤ 50KB（gzip）、首屏图片 ≤ 300KB，字段 p75 由 6.1 的 `web-vitals` 监控补齐。先 `npm run build && npx vite preview --port 4173 &`，再执行：

```bash
# 目录：web/（先构建并启动预览）
npx @lhci/cli autorun --collect.url=http://localhost:4173/h5/tickets --collect.numberOfRuns=3
```

预期输出（全部断言通过时）：

```text
LHCI  Running Lighthouse 3 time(s) on http://localhost:4173/h5/tickets
LHCI  All result assertions passed
```

> 边界：Lighthouse 分数受机器负载、Chrome 版本与冷启动影响，单次下降 1–3 分没有意义，看指标与预算是否越线；模拟慢 4G 测出的 INP 并不可靠，低端机字段数据才算数。Lighthouse 100 分也不代表微信分享可用或软键盘不遮挡，功能仍要真机验收。

## 七、微信内置浏览器与 App WebView

**核心判断**：微信内置浏览器和 App WebView 不是“另一个浏览器”，而是带业务桥接和缓存策略的受限运行时。页面本身要能在标准浏览器正常降级，桥接能力必须做存在性判断与超时；签名、域名白名单和缓存版本号是最常见的三类事故源。

### 7.1 环境识别与 JSSDK 签名流程

微信内置浏览器 UA 含 `MicroMessenger`，企业微信含 `wxwork`，小程序 `<web-view>` 还含 `miniProgram`。JSSDK 签名链路：服务端用公众号 `access_token` 换 `jsapi_ticket`（有效期 7200 秒，必须全局缓存），再对 `jsapi_ticket`、`noncestr`、`timestamp`、当前页面 URL 按字典序拼接后 SHA-1 得到 `signature`；前端把公众号后台配置的 `appId`、时间戳、随机串、签名与接口列表传给 `wx.config`，成功后 `wx.ready` 里才能调用分享等接口。

![环境识别与 JSSDK 签名流程](./assets/04-移动Web与H5适配/03-环境识别与-JSSDK-签名流程.svg)

服务端签名函数只需四行，关键是拼接顺序与 URL 必须原样；用固定输入对照实现是否写错：

```ts
// 文件：server/src/wechat/jssdk.ts
import crypto from 'node:crypto';
export function signJsSdk(ticket: string, nonceStr: string, timestamp: number, url: string) {
  // 参数按字段名字典序拼接；url 是去掉 #hash 后的完整 URL（含查询串）
  const raw = `jsapi_ticket=${ticket}&noncestr=${nonceStr}&timestamp=${timestamp}&url=${url}`;
  return crypto.createHash('sha1').update(raw, 'utf8').digest('hex');
}
```

```bash
# 目录：server/
node -e "const c=require('node:crypto');const raw='jsapi_ticket=sM4AOVdWfPE4DxkXGEs8VMCPM1l7u1J9m4e2c8bX0a&noncestr=Wm3WZYTPz0wzccnW&timestamp=1730000000&url=https://m.example.com/h5/tickets';console.log(c.createHash('sha1').update(raw,'utf8').digest('hex'))"
```

预期输出 `cc3ad20108f6470f98ac52aefe6dffca54c5d10d`。

前端只在微信内加载 SDK，按平台选择签名 URL。SPA 用 history 路由，Android 微信路由切换后要按新 URL 重新签名，iOS 微信校验进入页面时的首个 URL，因此入口 URL 要在模块加载时保存：

```ts
// 文件：web/src/wechat/share.ts
declare global { interface Window { wx?: any } }
const entryUrl = location.href.split('#')[0];
let sdkPromise: Promise<void> | null = null;
export const isWeChat = () => /MicroMessenger/i.test(navigator.userAgent);

function loadWxSdk() {
  if (window.wx) return Promise.resolve();
  sdkPromise ??= new Promise<void>((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://res.wx.qq.com/open/js/jweixin-1.6.0.js';
    s.onload = () => resolve();
    s.onerror = () => { sdkPromise = null; reject(new Error('wx sdk load failed')); };
    document.head.appendChild(s);
  });
  return sdkPromise;
}

export async function setupShare(page: { title: string; desc: string; link: string; imgUrl: string }) {
  if (!isWeChat()) return; // 标准浏览器与 App WebView 直接跳过
  await loadWxSdk();
  // iOS 微信使用进入页面时的首个 URL；Android 微信使用当前 URL
  const url = /iPhone|iPad|iPod/i.test(navigator.userAgent) ? entryUrl : location.href.split('#')[0];
  const res = await fetch(`/api/wechat/jssdk?url=${encodeURIComponent(url)}`).then((r) => {
    if (!r.ok) throw new Error(`jssdk sign http ${r.status}`);
    return r.json() as Promise<{ appId: string; timestamp: number; nonceStr: string; signature: string }>;
  });
  const wx = window.wx;
  wx.config({ debug: false, appId: res.appId, timestamp: res.timestamp, nonceStr: res.nonceStr,
    signature: res.signature, jsApiList: ['updateAppMessageShareData', 'updateTimelineShareData'] });
  wx.ready(() => { wx.updateAppMessageShareData({ ...page, success: () => console.info('[wx] share ready') });
    wx.updateTimelineShareData({ title: page.title, link: page.link, imgUrl: page.imgUrl }); });
  wx.error((err: { errMsg: string }) => console.error('[wx] config failed', err.errMsg));
}
```

成功时控制台输出 `[wx] share ready`；`debug` 只在测试环境临时打开，在页面弹窗看 `errMsg`：

| 报错/现象 | 根因 | 第一条检查 |
|---|---|---|
| `config:invalid signature` | 签名 URL 与当前页不一致（带 `#`、二次编码、SPA 未重签、iOS 用了切换后 URL） | `debug: true` 打印前端 `url`，与服务端参与签名的 `raw` 对比 |
| `config:invalid url domain` | 当前域名未配为公众号 JS 接口安全域名 | 公众号后台 → 设置与开发 → 公众号设置 → 功能设置 |
| `permission denied` | 接口未在 `jsApiList` 声明或公众号无权限 | 对比 `jsApiList` 与接口文档，确认认证状态 |
| 分享卡片无图或标题不变 | 未在 `wx.ready` 调用、`imgUrl` 非 https、仍用已废弃的 `onMenuShareTimeline` | 换新接口，图片用 https 公网地址 |
| 获取 `jsapi_ticket` 失败 | `access_token` 被别处刷新顶掉，或服务器 IP 不在白名单 | 统一由一处服务刷新并缓存 `access_token` 与 `ticket` |

### 7.2 App WebView、分享、网页授权与支付的职责边界

分享、授权、支付的共同点是：决定结果的是服务端与公众号配置，前端只负责发起。网页授权分静默的 `snsapi_base`（只拿 `openid`）与需用户同意的 `snsapi_userinfo`（拿昵称头像）；`code` 5 分钟内有效且只能用一次，`state` 必须校验以防 CSRF。前端拿到 `code` 后交给后端换 `openid` 与业务会话，`appsecret` 和 `access_token` 绝不放前端。

| 能力 | 服务端职责 | 前端职责 | 注意 |
|---|---|---|---|
| 自定义分享 | 提供 JSSDK 签名 | `wx.ready` 后注册分享数据 | 链接用 https，图片公网可访问 |
| 网页授权登录 | 用 `code` 换 `openid`、校验 `state`、建会话 | 生成并校验 `state` | `code` 一次性、5 分钟有效 |
| JSSDK 支付 | 统一下单拿 `prepay_id`、签名、处理支付回调 | 用服务端参数调起 `wx.chooseWXPay` | 结果以服务端回调为准，前端只做提示 |

App WebView 的桥接遵循同样原则：先探测 `window.AppBridge.invoke`（Android）或 `window.webkit.messageHandlers.app.postMessage`（iOS）是否存在，调用带超时与 `callbackId`，浏览器环境直接降级到 H5 实现；Android 只暴露必要且带注解的方法，iOS 回调用完立即删除避免泄漏。常见坑：`<input type="file">` 无反应（Android 未实现 `onShowFileChooser`）、下载链接无反应（原生未监听下载）、登录返回丢状态（页面被新开或进程回收）、返回键直接退出（原生未拦截 `goBack()`）、支付完成页面不刷新（前端应主动查询订单到终态）。

> 边界：`debug: true` 只用于测试环境，线上必须关闭。`addJavascriptInterface` 注入的对象对所有页面脚本可见，绝不能把 token、文件路径或任意反射调用放进去，桥接接口按最小权限白名单实现。

### 7.3 缓存与更新策略

WebView 与微信的缓存比桌面更积极：入口 HTML 缓存太久会停在旧版本，不缓存又拖慢首屏。稳妥策略是入口 HTML 与版本清单每次协商缓存，带 hash 的静态资源永久缓存；前端在切回前台时检查 `version.json`，发现新版本提示刷新或重载。版本号由 Vite `define` 从 `package.json` 注入 `__APP_VERSION__`，与构建生成的 `version.json` 同源。

```nginx
# 文件：deploy/nginx.conf（H5 站点片段）
location = /h5/index.html { add_header Cache-Control "no-cache, must-revalidate"; }
location = /h5/version.json { add_header Cache-Control "no-cache, must-revalidate"; }
location /h5/assets/ {
    add_header Cache-Control "public, max-age=31536000, immutable"; # 文件名含内容 hash
    try_files $uri =404;
}
```

```ts
// 文件：web/src/utils/versionCheck.ts（节选）
declare const __APP_VERSION__: string;
let reloading = false;
export async function checkForUpdate() {
  if (reloading || document.visibilityState !== 'visible') return;
  try {
    const res = await fetch(`/h5/version.json?t=${Date.now()}`, { cache: 'no-store' });
    const { version } = (await res.json()) as { version: string };
    if (version !== __APP_VERSION__) { reloading = true; location.reload(); } // 切回前台时重载到最新入口
  } catch { /* 弱网或离线时静默跳过 */ }
}
document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && void checkForUpdate());
```

用 `curl -sI https://m.example.com/h5/index.html | grep -i "^cache-control"` 与同样方式查带 hash 的 `/h5/assets/index-8e1d7c3a.js`，预期输出分别为 `Cache-Control: no-cache, must-revalidate` 与 `Cache-Control: public, max-age=31536000, immutable`。

常见缓存问题：发版后仍是旧页面（入口被强缓存，改 `no-cache` 并刷新 CDN）；分享卡片一直是旧标题（分享数据只注册一次，路由变化后重签）；公共 JSSDK 脚本升级不生效（固定 URL 被长缓存，地址加版本或 hash）；微信内清缓存才正常（XWeb 缓存未过期，根因仍是入口策略）。

> 边界：`location.reload()` 只适合只读页面。用户正在填工单时直接刷新会丢输入，应改成顶部提示条“发现新版本，点击刷新”。Service Worker 在微信内置浏览器里支持不完整，不要把离线可用作为微信 H5 的硬需求。

## 八、排障现场手册

这一章按“现象 → 原因 → 第一条检查”组织，救火时直接查表；只在真机出现的问题，先在对应容器里确认，再到 DevTools 找根因。

### 8.1 现象速查表

| 现象 | 常见原因 | 第一条检查 |
|---|---|---|
| iOS 聚焦输入框后整页放大 | 输入框字号 < 16px，或 `user-scalable=no` 被忽略 | 看输入框 computed `font-size`，改 `max(16px, 1rem)` |
| 底部按钮被 Home 指示条盖住 | 缺 `viewport-fit=cover` 或未加 `env(safe-area-inset-bottom)` | 控制台读 `--safe-bottom` 与底栏 `padding-bottom` |
| Android 上 1px 细线偏粗 | 未按 DPR 缩放 | 看 `::after` 的 `height` 与 `transform`，确认 DPR |
| 按钮点击延迟或不触发 | 同时绑 `touchstart` 与 `click`；`touchmove` 里 `preventDefault` 吞掉点击 | Event Listeners 看监听与 passive，Console 有无 passive 警告 |
| 弹层打开后背景跟着滚 | 只设 body `overflow: hidden`，iOS 不生效；弹层未阻断滚动链 | body 是否 `position: fixed`，弹层是否 `overscroll-behavior: contain` |
| 弹层关闭后页面跳回顶部 | 锁滚动时未记录并恢复 `scrollY` | 关闭后 `window.scrollY` 是否为 0，`unlockBodyScroll` 是否执行 |
| 列表滚动卡顿掉帧 | 滚动回调读布局；非 passive 监听；长列表未虚拟化 | Performance 录制找超过 50ms 的 Long Task |
| 键盘遮住输入框 | 布局用 `100vh` 不随键盘变化，未读 `visualViewport` | 聚焦后对比 `innerHeight`、`visualViewport.height` 与 `--keyboard-inset` |
| 中文输入每敲一个拼音就发请求 | 未区分输入法组合态 | 是否监听 `compositionstart/end`，`Enter` 是否判断 `isComposing` |
| 微信分享无图或标题不对 | 签名 URL 带 `#`、域名未配、SPA 未重签、未在 `wx.ready` 调用 | 开 `debug: true` 看 `errMsg`，对比前端 URL 与服务端签名原文 |
| 微信里发版后看不到新页面 | `index.html` 强缓存或公共脚本长缓存 | `curl -I` 看 `Cache-Control` 与资源文件名是否带 hash |

### 8.2 排障顺序

1. 先定容器：只在微信或只在 App WebView 出现，优先查 JSSDK/JSBridge、UA 分支和宿主缓存；全容器都有，按浏览器问题排查。
2. 再定类型：布局（溢出、遮挡、高度）、事件（点击、手势、输入）、输入（键盘、输入法）还是资源（缓存、404、白屏）；类型不同，第一条检查不同。
3. 真机复现并做最小复现页：布局问题模拟器可定位，键盘、安全区、滚动链必须真机。
4. 用证据再改：computed style、事件监听列表、网络面板、Performance 录制、`wx.config` 错误信息确认根因，改完在目标容器和最低支持内核各验一次。

### 8.3 典型故障处理

**JSSDK 签名失败**：开 `debug` 拿前端实际发送的 `url`，在服务端复算签名对比。常见原因是 URL 带 `#`、被二次编码、iOS 用了路由切换后的 URL、或 `jsapi_ticket` 被别处刷新的 `access_token` 顶掉。用 7.1 的 `node -e` 命令确认算法，再查公众号 JS 安全域名与 IP 白名单；签名通过后分享仍不对，检查是否在 `wx.ready` 内调用以及图片是否 https。

**iOS 输入框聚焦放大**：这是字号问题，不是 viewport 问题。检查所有 `input`、`select`、`textarea` 的计算字号是否都 ≥ 16px，密码框、验证码框、`type="date"` 容易遗漏；改完在真机逐个点一遍，确认页面不再缩放且双指缩放仍可用。

**键盘遮住底部输入条**：真机聚焦后同时打印 `innerHeight`、`visualViewport.height`、`visualViewport.offsetTop` 与 `--keyboard-inset`。iPhone 竖屏键盘弹出时预期输出形如 `{"innerHeight":852,"vvHeight":516,"vvOffsetTop":0,"keyboardInset":"336px"}`；iOS 上变量应等于键盘高度，Android 声明 `resizes-content` 时 `innerHeight` 跟着变小、变量接近 0，输入条应贴住 `100dvh` 底部；仍遮挡就检查 `meta` 是否被框架模板覆盖。发版后旧页面不更新时，用 `curl -I` 确认入口 `Cache-Control` 与资源 hash，再查 CDN 是否缓存旧入口、发布流程是否刷新了 `/h5/index.html` 与 `/h5/version.json`（详见 7.3）。

## 九、最佳实践案例

![移动Web与H5适配案例执行流程](./assets/04-移动Web与H5适配/04-案例执行流程.svg)

### 9.1 案例背景

“智汇工单”是设备维保团队的内部系统，原页面按 1280px 桌面设计：固定侧栏、9 列宽表格、搜索边输入边请求、筛选居中弹窗、详情页 6MB 现场照片。现场工程师要在微信工作台和公司 App 的 WebView 里查工单、接单、上传现场照片；桌面页在手机上表格横向溢出、聚焦输入框放大、每敲一个拼音就刷新列表、底部按钮被 Home 指示条挡住。团队用 React 19 + Vite 8 + TypeScript 同一套代码适配两端：桌面保留表格，宽度小于 768px 时把同一张 `<table>` 用 CSS 重排为卡片，不新开项目。验收目标：360px 无横向滚动；Lighthouse 移动端 Performance ≥ 90、LCP ≤ 2.5s、CLS ≤ 0.1；中文输入不提前提交、不逐字请求；弹层打开背景不可滚；微信分享正确；底栏适配安全区。

### 9.2 案例实操

**第一步：入口与样式。** `web/index.html` 的 `<head>` 加入 2.1 节的 viewport meta（含 `viewport-fit=cover` 与 `interactive-widget=resizes-content`）及 `format-detection`。同一张表格在窄屏重排为卡片（纯 CSS，不复制 DOM）：

```css
/* 文件：web/src/styles/tickets.css */
.page { width: 100%; max-width: 1120px; margin-inline: auto; padding: 12px 12px calc(76px + env(safe-area-inset-bottom, 0px)); }
.tickets { width: 100%; border-collapse: collapse; background: #fff; } /* 桌面保留表格，窄屏重排见下方媒体查询 */
.btn { min-height: 44px; padding: 0 16px; border: 0; border-radius: 8px; background: #0f766e; color: #fff; font-size: 1rem; touch-action: manipulation; cursor: pointer; }
@media (max-width: 767px) {
  .tickets thead { display: none; }
  .tickets, .tickets tbody, .tickets tr, .tickets td { display: block; width: 100%; }
  .tickets tr { margin-bottom: 12px; padding: 8px 14px; border-radius: 12px; box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08); }
  .tickets td { display: flex; justify-content: space-between; gap: 12px; padding: 6px 0; border: 0; overflow-wrap: anywhere; }
  .tickets td::before { content: attr(data-label); flex: none; color: #64748b; } /* 列名变字段名，保留表头语义 */
  .tickets td[data-label="操作"]::before { display: none; } .tickets td[data-label="操作"] .btn { width: 100%; }
}
@media (min-width: 768px) { .page { padding: 20px 24px 32px; } .tickets th, .tickets td { padding: 10px 12px; text-align: left; border-bottom: 1px solid #e2e8f0; } }
```

```tsx
// 文件：web/src/components/TicketTable.tsx（节选）
export function TicketTable({ rows, onAccept }: { rows: Ticket[]; onAccept: (id: string) => void }) {
  return (
    <table className="tickets" data-testid="tickets">
      <thead><tr><th>工单号</th><th>标题</th><th>设备</th><th>状态</th><th>操作</th></tr></thead>
      <tbody>{rows.map((row) => (
        <tr key={row.id}><td data-label="工单号" className="ticket-no">{row.id}</td><td data-label="标题">{row.title}</td>
          <td data-label="设备">{row.device}</td><td data-label="状态">{row.statusLabel}</td>
          <td data-label="操作"><button className="btn" type="button" onClick={() => onAccept(row.id)}>接单</button></td></tr>
      ))}</tbody>
    </table>
  );
}
```

**第二步：搜索框处理组合态与防抖。** 在 5.2 节 `TicketSearch` 的基础上加 300ms 防抖：`composingRef.current` 为真时不启动定时器，`compositionstart` 里 `clearTimeout`，`compositionend` 里 `setValue` 触发一次 300ms 后的 `onPreview` 预览过滤；`onSubmit` 先取消定时器再 `onSearch` 提交一次，回车提交同样判断 `isComposing`。

**第三步：全局接入键盘变量、弹层锁滚动与微信分享。** 筛选弹层复用 5.3 节 `BottomSheet`（内部调用 4.3 节 `scrollLock`），底部操作条用 3.1 节 `.tabbar-fixed`，输入条用 5.1 节 `.composer`。

```ts
// 文件：web/src/main.tsx（节选）
trackKeyboardInset(); // 全局写入 --keyboard-inset
void setupDebugPanel(); // 仅 VITE_DEBUG_PANEL=true 且 URL 带 ?debug=1 时加载
// 详情路由挂载后注册微信分享；SPA 路由切换后需重新调用
void setupShare({ title: '智汇工单 · WO-202611-0042', desc: '空压机压力异常，待接单',
  link: 'https://m.example.com/h5/tickets/WO-202611-0042?v=1.4.2', imgUrl: 'https://m.example.com/h5/img/share-ticket.png' });
```

**第四步：构建、Lighthouse 对比与移动端自动化回归。**

```bash
# 目录：web/
npm ci && npm run build
```

预期输出（示例）：

```text
vite v8.0.0 building for production...
✓ 42 modules transformed.
dist/index.html                   0.62 kB │ gzip:  0.38 kB
dist/assets/index-4f9c2a1b.css   18.40 kB │ gzip:  4.62 kB
dist/assets/index-8e1d7c3a.js   168.20 kB │ gzip: 54.10 kB
✓ built in 4.12s
```

```bash
# 目录：web/，启动预览并跑改造后（after）的 Lighthouse 移动端审计
npx vite preview --port 4173 &
npx lighthouse http://localhost:4173/h5/tickets --form-factor=mobile \
  --only-categories=performance,accessibility,best-practices \
  --output=json --output-path=reports/lh-after.json --chrome-flags="--headless=new" --quiet
node -e "const r=require('./reports/lh-after.json'); const c=r.categories; console.log('Performance', Math.round(c.performance.score*100), '| Accessibility', Math.round(c.accessibility.score*100), '| Best Practices', Math.round(c['best-practices'].score*100)); for (const k of ['largest-contentful-paint','cumulative-layout-shift','first-contentful-paint','total-blocking-time']) console.log(k.padEnd(26), r.audits[k].displayValue);"
```

预期输出（示例，Lighthouse 13.x 移动端模拟）：

```text
Performance 93 | Accessibility 96 | Best Practices 100
largest-contentful-paint   2.1 s
cumulative-layout-shift    0.012
first-contentful-paint     1.2 s
total-blocking-time        140 ms
```

改造前（桌面表格直出）与改造后（同一台 CI 机器、`--form-factor=mobile`、Slow 4G + 4× CPU）：

| 指标 | 改造前 | 改造后 | 变化 |
|---|---|---|---|
| Performance 分数 | 52 | 93 | +41 |
| LCP / CLS | 5.4s / 0.310 | 2.1s / 0.012 | −3.3s / −0.298 |
| FCP / TBT | 2.8s / 780ms | 1.2s / 140ms | −1.6s / −640ms |
| 首屏 JS（gzip） | 128KB（全量表格 + 图表） | 54KB（路由拆分，图表按需） | −74KB |
| 首屏传输量 | 7.8MB（6MB 原图 + 全量资源） | 412KB（WebP + 字体子集） | −94.7% |
| 360px 横向溢出 | 620px | 0px | 消除 |

Playwright 回归用 Pixel 5 设备描述、viewport 改为 360×780，用例检查 `document.documentElement.scrollWidth - window.innerWidth <= 0`，以及打开筛选弹层后 `getComputedStyle(document.body).position === 'fixed'`、按 Escape 后 `window.scrollY` 回到 480：

```bash
# 目录：web/
npx playwright test tests/mobile.spec.ts --project="Mobile Chrome"
```

预期输出（示例）：

```text
Running 2 tests using 1 worker
  ✓  1 360px 无横向溢出 (1.2s)
  ✓  2 弹层打开锁背景滚动，关闭恢复位置 (1.1s)
  2 passed (2.6s)
```

微信真机验收要点：转发详情页卡片标题、描述、缩略图正确且 `debug` 无 `invalid signature`；输入 `kongyaji` 选词成“空压机”前不触发 `onPreview`，回车后只发一次 `GET /api/tickets?keyword=空压机`；聚焦评论框输入条贴在键盘上方且 Home 指示条无多余空白；发版后从后台切回能看到新版本或出现刷新提示。

### 9.3 案例结果

改造在 2 周内完成，桌面与移动端共用一套表格组件与接口层。Lighthouse 移动端 Performance 从 52 提升到 93，LCP 5.4s → 2.1s，CLS 0.31 → 0.012，TBT 780ms → 140ms；首屏 JS（gzip）128KB → 54KB，首屏传输量 7.8MB → 412KB；360px 横向溢出为 0，底部主操作按钮高 48px 且不再被安全区遮挡。上线两周，现场工程师移动端提交工单占比从 18% 升到 61%，“搜索乱跳/按钮点不中/提交丢内容”类反馈从每周 9 条降到 1 条，字段 INP p75 为 120ms、CLS p75 为 0.02。

复盘三个失败模式：

- 第一版底栏用 `position: fixed; bottom: 0` 加 `height: 100vh`，在 iOS 微信里被工具栏和 Home 指示条双重遮挡；改为 `100dvh` 应用壳加 `env(safe-area-inset-bottom)` 后解决。结论：安全区与视口单位要一起在真机验。
- 第二版弹层只给 body 设 `overflow: hidden`，Android 微信正常，iOS 上背景仍能拖动；换成 `position: fixed` 锁 body 并在关闭时恢复 `scrollY`，弹层内部加 `overscroll-behavior: contain`。
- 分享最初直接把带 `#` 的 `location.href` 发给后端签名，Android 偶发失败、iOS 路由切换后必失败；改为去 `#`、iOS 用入口 URL、Android 用当前 URL，并在路由切换后重签，测试环境打开 `debug` 核对 `errMsg` 后才稳定。
