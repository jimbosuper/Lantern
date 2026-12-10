---
title: "Core Web Vitals与性能优化"
category: "04-前端"
---

# Core Web Vitals与性能优化

> 从 LCP、INP、CLS 三个核心指标的定义与阈值讲到实验室测量与现场采集的分工，再到加载链路上的资源、字体、图片、分包，以及运行时的高频任务、渲染与内存。
>
> 学完能读懂一份性能报告，判断指标恶化落在加载还是交互，并把优化收益量化为可对照的数字。

## 一、指标：LCP、INP、CLS 的定义与阈值

性能不能靠感觉判断。Core Web Vitals 把用户体感拆成三个可测量的量：加载是否够快、交互是否跟手、页面是否跳动。三个指标都取第 75 百分位，衡量的是多数用户的真实体验，不是实验室里的最好成绩。

### 1.1 三个指标测什么

| 指标 | 全称 | 测的时刻 | 计分对象 |
|---|---|---|---|
| LCP | Largest Contentful Paint | 加载阶段 | 视口内最大的内容块完成绘制的时刻 |
| INP | Interaction to Next Paint | 整个访问周期 | 交互到下一次绘制之间的延迟 |
| CLS | Cumulative Layout Shift | 整个访问周期 | 非预期布局偏移的累计分数 |

LCP 的计分元素有四类：`<img>`、SVG 的 `<image>`、`<video>` 的封面、带文字或背景图的块级元素。一个页面可能有多次候选，浏览器取最大的一次，之后不再更新，除非出现更大的元素。

INP 记录每一次点击、按键、触摸的延迟，从输入事件开始到下一帧绘制完成。一次访问里取最慢的一次，忽略离群值后作为代表。它取代了只看首次输入的 FID，因为卡顿往往出现在第三次、第十次操作。

CLS 只统计没有用户预期的偏移。点击展开面板、滚动后出现的吸顶条，属于预期内，不计分。图片没有尺寸、字体替换导致行高变化、广告位后插入，是三个主要来源。

单次偏移的分数由两部分相乘：受影响区域占视口的比例，与元素移动距离占视口的比例。

```js
const impact = 0.5
const distance = 0.12
console.log(`CLS ${(impact * distance).toFixed(3)}`)
```

预期输出：

```text
CLS 0.060
```

```mermaid
flowchart LR
  N["导航开始"] --> T["TTFB 首字节"]
  T --> F["FCP 首次内容绘制"]
  F --> L["LCP 最大内容绘制"]
  L --> I["INP 访问期内最慢交互"]
  I --> C["CLS 访问期内累计偏移"]
  C --> E["离开页面"]
  classDef blue fill:#eff6ff,stroke:#93c5fd,color:#1e3a8a;
  classDef green fill:#ecfdf5,stroke:#86efac,color:#166534;
  classDef amber fill:#fffbeb,stroke:#fcd34d,color:#92400e;
  classDef gray fill:#f8fafc,stroke:#cbd5e1,color:#334155;
  class T blue;
  class F,L green;
  class I,C amber;
  class N,E gray;
```

### 1.2 阈值与分级

| 指标 | 良好 | 需要改进 | 差 |
|---|---|---|---|
| LCP | ≤ 2.5s | 2.5s ~ 4.0s | > 4.0s |
| INP | ≤ 200ms | 200ms ~ 500ms | > 500ms |
| CLS | ≤ 0.1 | 0.1 ~ 0.25 | > 0.25 |

阈值按 p75 判定。一个页面如果 75% 的访问达到良好，整体判为良好。平均值会被长尾摊薄：多数访问 1.2 秒、三成访问 9 秒，平均值落在 3.5 秒，判定为「需要改进」，p75 则是 9 秒，判定为「差」。

两个辅助指标常一起看：

| 指标 | 良好阈值 | 说明 |
|---|---|---|
| TTFB | ≤ 800ms | 服务端与网络的第一字节，决定后续所有环节的起点 |
| FCP | ≤ 1.8s | 首次出现文字或图片，用户感知到「页面来了」 |

TTFB 高，LCP 几乎不可能好。TTFB 正常而 LCP 差，问题在前端资源或渲染阻塞。

### 1.3 指标与用户行为的对应

三个指标对应三类抱怨。「打开慢」多半是 LCP，「点了没反应」是 INP，「页面乱跳、点错按钮」是 CLS。订单后台的操作密度高，INP 与 CLS 的影响往往超过 LCP。

按 p75 归因时先看分布。某项指标 p75 是 2.8 秒，再看 p90 是 7.2 秒，说明存在一小批极慢的访问，可能是弱网、大客户的大数据量、或某个低频页面里的重组件。

| 现象 | 优先看的指标 | 常见位置 |
|---|---|---|
| 首屏白屏久 | LCP、FCP | 关键资源、字体、服务端渲染 |
| 点击筛选无响应 | INP | 长任务、同步计算、大列表重渲染 |
| 表单按钮位置跳动 | CLS | 图片尺寸、字体替换、异步插入的提示条 |
| 打开即卡 | TBT、长任务 | 首屏脚本执行、水合 |
| 滚动掉帧 | 帧率、绘制耗时 | 布局抖动、图层过多 |

### 1.4 常见归因

| 指标 | 主要归因 | 次要归因 |
|---|---|---|
| LCP | 首图未预加载、服务端响应慢、渲染阻塞的 CSS 与 JS | 字体延迟、客户端渲染 |
| INP | 单次任务超过 200ms、事件回调里的同步计算 | 大 DOM 重排、第三方脚本 |
| CLS | 图片与视频无尺寸、字体替换、动态插入内容 | 动画用布局属性 |

归因要靠证据，不靠猜测。Performance 面板里找到最长的任务，看调用栈落在哪个函数；Lighthouse 的 opportunities 给出可量化的节省估算；RUM 的归因字段指出哪类页面、哪个地区、哪种设备最差。

### 1.5 边界

指标有覆盖不到的地方。LCP 只衡量加载，不衡量加载完之后的操作；INP 采样交互，低频操作可能被忽略；CLS 不统计用户主动触发的偏移。动画流畅度、内存占用、长时间停留后的退化，都不在三个指标内，需要帧率、堆内存、长任务数补充。

指标也不能跨页面直接比较。列表页与详情页的 LCP 元素不同，报表页有图表库，比较时要按模板分组。

## 二、测量：Lighthouse、DevTools、RUM

测量分两类。实验室测量在固定设备、固定网络下跑一次，可复现、可归因，但不代表真实用户；现场测量收集真实访问，代表性强，但受环境影响、难以复现。两者配合：现场发现问题，实验室定位原因。

### 2.1 两种数据的差别

| 维度 | 实验室 | 现场 |
|---|---|---|
| 代表工具 | Lighthouse、WebPageTest | web-vitals、CrUX |
| 环境 | 固定设备与限速 | 真实设备、网络、地区 |
| 样本 | 单次或多次平均 | 全量或采样访问 |
| 指标 | 可拿到 TBT、Speed Index | 只有 LCP、INP、CLS、TTFB 等 |
| 用途 | 定位原因、验证改动 | 判断影响面、设定目标 |
| 局限 | 与真实体验有偏差 | 无法直接看到调用栈 |

TBT 只在实验室有。它是主线程被长任务阻塞的时间总和，与 INP 强相关，常用来在本地预估交互性能。

两类数据构成一个闭环：现场发现问题，实验室复现并定位，改完回到现场验证。

```mermaid
flowchart TD
  R["RUM 现场数据"] -->|"p75 超标"| A["按模板与设备归因"]
  A --> L["Lighthouse 实验室复现"]
  L --> F["定位长任务与阻塞资源"]
  F --> O["实施改动"]
  O --> V["RUM 观察一周"]
  V --> R
  classDef blue fill:#eff6ff,stroke:#93c5fd,color:#1e3a8a;
  classDef green fill:#ecfdf5,stroke:#86efac,color:#166534;
  classDef amber fill:#fffbeb,stroke:#fcd34d,color:#92400e;
  classDef gray fill:#f8fafc,stroke:#cbd5e1,color:#334155;
  class R,V blue;
  class A,L,F amber;
  class O green;
```

### 2.2 Lighthouse

```bash
npx lighthouse https://admin.example.com/orders \
  --preset=desktop \
  --only-categories=performance \
  --output=json \
  --output-path=./lh.json \
  --chrome-flags="--headless"
```

预期输出摘要：

```text
Performance                    68
  First Contentful Paint      2.2 s
  Largest Contentful Paint    3.6 s
  Total Blocking Time         820 ms
  Cumulative Layout Shift     0.18
  Speed Index                 3.2 s
```

移动端预设会把 CPU 降速 4 倍、网络限到慢速 4G，分数通常比桌面低 20~30 分。对比改动前后必须用同一预设，否则数字没有意义。

Lighthouse 的 opportunities 给出估算收益，例如「Preload 最大的内容元素，预计节省 1.2s」。估算值偏乐观，用作排序依据，不用作验收标准。

### 2.3 DevTools

Performance 面板录制一段完整加载，看四样东西：

- 主线程火焰图里最宽的黄色块，对应脚本执行；
- 紫色块，对应样式计算与布局；
- 绿色块，对应绘制；
- 顶部的 LCP 标记与 CLS 标记。

Performance Insights 面板把结论直接列出：哪些长任务阻塞了渲染、哪个元素是 LCP、哪次偏移贡献最大。归因到具体节点比看火焰图快。

Network 面板看瀑布图：首字节时间、资源排队、关键请求链长度。首屏的 LCP 图片如果排在第 12 个请求之后，优化方向就是提高优先级或减少前面的阻塞。

```text
排队        0.0 ms
连接        86 ms
等待 TTFB   412 ms
下载        38 ms
```

这组数字说明网络与服务端都不慢，若 LCP 仍然差，问题在资源发现太晚或渲染被脚本阻塞。

### 2.4 RUM 采集

真实用户监控在页面里埋一段代码，把指标回传。`web-vitals` 库处理了各浏览器的差异与指标口径。

```js
import { onLCP, onINP, onCLS, onTTFB } from 'web-vitals'

function report(metric) {
  const body = JSON.stringify({
    name: metric.name,
    value: Math.round(metric.value),
    rating: metric.rating,
    id: metric.id,
    page: location.pathname,
  })
  navigator.sendBeacon('/api/rum', body)
}

onLCP(report)
onINP(report)
onCLS(report)
onTTFB(report)
```

一次页面访问后，上报的内容形如：

```text
{"name":"TTFB","value":412,"rating":"good","id":"v4-1","page":"/orders"}
{"name":"LCP","value":1840,"rating":"good","id":"v4-2","page":"/orders"}
{"name":"INP","value":132,"rating":"good","id":"v4-3","page":"/orders"}
{"name":"CLS","value":0.04,"rating":"good","id":"v4-4","page":"/orders"}
```

`sendBeacon` 在页面卸载时仍能发出，不会被取消。用 `fetch` 加 `keepalive: true` 也可以，但体积限制更严。上报要在页面隐藏时补一次，`visibilitychange` 触发时读当前值。

采样率按流量定。日活一万以内可以全量，十万以上按 10%~20% 采样，仍能算出稳定的 p75。

### 2.5 聚合方式

服务端按天、按页面模板、按设备类型分组，算 p75。分组太粗会掩盖问题，太细样本不足。常用维度是页面模板、网络类型、地区、浏览器内核。

```js
function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b)
  const idx = Math.ceil((p / 100) * sorted.length) - 1
  return sorted[Math.max(0, idx)]
}

const lcp = [820, 1120, 1680, 2240, 3120, 4400, 6800]
console.log(`p50 ${percentile(lcp, 50)} p75 ${percentile(lcp, 75)} p90 ${percentile(lcp, 90)}`)
```

预期输出：

```text
p50 2240 p75 4400 p90 6800
```

这组数据里 p50 已经超过 2.5 秒，说明慢是普遍现象，不是长尾。先修共性问题，再看长尾。

### 2.6 边界

现场数据有延迟。CrUX 按 28 天滚动窗口统计，改动上线后要等两到四周才能在报表里看全。验证改动优先用自有 RUM 的实时数据，再等 CrUX 确认。

实验室数据与现场数据经常对不上。实验室用干净缓存、固定机型，现场有旧设备、弱网、扩展插件。差距超过一倍时，先查设备分布与网络类型，不要直接怀疑测量工具。

指标采集本身有成本。每个页面都加载 `web-vitals` 并回传，会增加几 KB 与一次请求。把它打进主包、用 `requestIdleCallback` 延后初始化，影响可以压到可忽略。

## 三、加载优化：资源、字体、图片、分包

加载优化围绕一条主线：让首屏需要的资源尽早被发现、尽早下载、尽早执行，其余资源推迟。LCP 是这条主线的结果指标。

### 3.1 关键请求链

浏览器解析 HTML 时按顺序发现资源。CSS 阻塞渲染，同步脚本阻塞解析，两者叠加形成关键请求链。链越长，LCP 越晚。

```html
<head>
  <link rel="preconnect" href="https://cdn.example.com">
  <link rel="preload" as="image" href="/img/hero-800.avif" fetchpriority="high">
  <link rel="preload" as="font" href="/fonts/inter-latin.woff2" type="font/woff2" crossorigin>
  <link rel="stylesheet" href="/assets/app.4b81aa.css">
  <script type="module" src="/assets/app.9f2c71.js"></script>
</head>
```

`preconnect` 提前完成 DNS、TCP、TLS，对跨域 CDN 有效。`preload` 把资源提前到高优先级队列，只对确实会用到的资源写，写多了会挤占带宽。

### 3.2 资源优先级

| 资源 | 声明方式 | 优先级 | 说明 |
|---|---|---|---|
| LCP 图片 | `fetchpriority="high"` | 最高 | 首屏唯一的大图 |
| 首屏字体 | `preload` + `crossorigin` | 高 | 缺 `crossorigin` 会重复下载 |
| 首屏 CSS | `<link rel="stylesheet">` | 高 | 阻塞渲染，必须最早 |
| 首屏 JS | `type="module"` | 中 | 默认 defer |
| 非首屏图片 | `loading="lazy"` | 低 | 进入视口才加载 |
| 图表库 | 动态 `import()` | 按需 | 不进首屏包 |

`fetchpriority` 会影响浏览器对同一类资源的排序。给 LCP 图片加 `high`，把轮播图里非首屏的几张加 `low`，首图下载能提前 300~600ms。

```html
<img src="/img/hero-800.avif" fetchpriority="high" width="800" height="450" alt="订单看板">
<img src="/img/hero-2.avif" loading="lazy" fetchpriority="low" width="800" height="450" alt="订单看板第二屏">
```

### 3.3 字体

字体是 LCP 与 CLS 的共同来源。字体文件通常几百 KB，下载期间文字要么不显示（FOIT），要么用后备字体先显示再替换（FOUT）。替换时行高变化，触发 CLS。

| 策略 | 效果 | 代价 |
|---|---|---|
| `font-display: swap` | 立即用后备字体显示 | 替换时有跳动 |
| `font-display: optional` | 慢网下不替换 | 首访可能用不上自定义字体 |
| 子集化 | 体积降到几十 KB | 需要构建时切分 |
| `preload` | 提前下载 | 占一个高优先级位置 |
| `size-adjust` 后备字体 | 替换时行高一致 | 需要校准度量 |

```css
@font-face {
  font-family: "Inter";
  src: url("/fonts/inter-latin.woff2") format("woff2");
  font-display: swap;
  unicode-range: U+0000-00FF;
}

@font-face {
  font-family: "Inter Fallback";
  src: local("Helvetica Neue"), local("Arial");
  size-adjust: 107%;
  ascent-override: 90%;
  descent-override: 22%;
}

body {
  font-family: "Inter", "Inter Fallback", system-ui, sans-serif;
}
```

`size-adjust` 把后备字体的字面大小调到与自定义字体接近，替换瞬间的行高变化被压到最小。校准方法是对比两种字体下同一段文字的宽度，取比值。

中文站的字体策略不同。一套中文字体动辄 5~10MB，全量加载不现实。常用做法是按 `unicode-range` 切成多个子集，首屏只加载常用字集，或者直接用系统字体栈。

### 3.4 图片

| 格式 | 体积 | 兼容 | 适用 |
|---|---|---|---|
| AVIF | 最小，比 JPEG 小 40%~60% | 现代浏览器 | 照片、封面 |
| WebP | 比 JPEG 小 25%~35% | 广泛 | 通用降级 |
| JPEG | 基准 | 全部 | 兜底 |
| PNG | 大 | 全部 | 需要透明或无损 |
| SVG | 极小 | 全部 | 图标、矢量图 |

```html
<img
  src="/img/order-cover-800.avif"
  srcset="/img/order-cover-400.avif 400w,
          /img/order-cover-800.avif 800w,
          /img/order-cover-1200.avif 1200w"
  sizes="(max-width: 768px) 100vw, 320px"
  width="320"
  height="180"
  alt="订单附件预览"
  loading="lazy"
  decoding="async">
```

`width` 与 `height` 让浏览器在图片下载前就按比例预留空间，这是 CLS 最直接的修复。`srcset` 与 `sizes` 让浏览器按视口与像素比选合适尺寸，避免在手机上下一张 1200px 的图。

LCP 图片不能加 `loading="lazy"`，否则会推迟到布局完成之后才请求。首屏之外统一 `lazy`，首屏大图用 `fetchpriority="high"`。

### 3.5 分包

首屏只需要当前路由的代码。把路由、图表库、富文本编辑器、导出模块拆开，首屏包体可以降一个数量级。

```mermaid
flowchart TD
  E["entry 12KB"] --> V["vendor 186KB"]
  E --> R["router 8KB"]
  R -->|"直接加载"| O["orders 42KB"]
  R -->|"点击图表"| C["charts 128KB"]
  R -->|"点击编辑"| X["editor 96KB"]
  R -->|"点击导出"| D["export 64KB"]
  classDef blue fill:#eff6ff,stroke:#93c5fd,color:#1e3a8a;
  classDef green fill:#ecfdf5,stroke:#86efac,color:#166534;
  classDef gray fill:#f8fafc,stroke:#cbd5e1,color:#334155;
  class E,R blue;
  class O,V green;
  class C,X,D gray;
```

```js
const openChart = async () => {
  const { renderRevenueChart } = await import('./charts/revenue.js')
  renderRevenueChart(document.querySelector('#chart'), data)
}

button.addEventListener('click', openChart, { once: true })
```

预期结果：首屏 JS 从 1.42MB 降到 386KB，图表库的 128KB 只在点击后加载，Network 面板里出现独立的 chunk 请求。

分包也有边界。拆得太碎会产生大量小请求，HTTP/2 下虽然可以并行，但每个请求都有头部与调度成本。经验值是单 chunk 不小于 20KB，路由级拆分优先于组件级拆分。

### 3.6 边界

预加载与优先级调整都在争抢同一条带宽。给首图 `high`，就会让首屏 CSS 或字体晚一点。优先级排序要基于实测的瀑布图，不能凭感觉全设成高。

分包对缓存友好，对首次访问不一定更快。拆成 5 个 chunk 意味着 5 次往返，在弱网下可能比 1 个大包更慢。判断依据是首屏实际用到的代码比例，超过 70% 时不必拆。

## 四、运行时优化：长任务、渲染、内存

加载完成后，性能问题转移到主线程。一次任务超过 50ms 就算长任务，期间输入无法被处理。INP 差，几乎都能归到长任务上。

### 4.1 长任务

```js
new PerformanceObserver((list) => {
  for (const entry of list.getEntries()) {
    console.log(`${entry.name} ${Math.round(entry.duration)}ms`)
  }
}).observe({ type: 'longtask', buffered: true })
```

打开订单列表后的预期输出：

```text
self 264ms
self 186ms
self 92ms
```

最长的 264ms 来自首屏一次性渲染 500 行表格。用户在 200ms 内的点击会被排在这个任务之后，表现为「点了没反应」。

| 治理手段 | 做法 | 效果 |
|---|---|---|
| 分片 | 把大循环切成 50 条一批，批间让出主线程 | 单任务降到 20~40ms |
| 虚拟列表 | 只渲染可视区 | DOM 数量降一个数量级 |
| Web Worker | 计算移到工作线程 | 主线程零占用 |
| 延后 | 非关键任务放到空闲时段 | 首屏让出带宽与 CPU |
| 缓存 | 重复计算存结果 | 二次操作接近零成本 |

### 4.2 任务拆分

`await` 一个宏任务可以让出主线程，让浏览器先处理输入与渲染。

```js
async function renderRows(rows, mount) {
  const CHUNK = 50
  const frag = document.createDocumentFragment()

  for (let i = 0; i < rows.length; i += CHUNK) {
    rows.slice(i, i + CHUNK).forEach((row) => frag.append(rowNode(row)))
    mount.append(frag)
    await scheduler.yield()
  }
}
```

预期结果：单次长任务 264ms 拆成 10 个 20~38ms 的任务，总时长 290ms，INP 从 380ms 降到 140ms。

`scheduler.yield()` 在 Chrome 129 之后可用，它把让出的任务排到队列前面，比 `setTimeout(fn, 0)` 更快恢复。兼容写法：

```js
const yieldToMain = () =>
  'scheduler' in globalThis && scheduler.yield
    ? scheduler.yield()
    : new Promise((resolve) => setTimeout(resolve, 0))
```

纯计算类的任务更适合 Worker。把 CSV 解析、金额汇总、大批量校验放到 Worker，主线程只负责收结果。

```js
const worker = new Worker('/workers/summary.js', { type: 'module' })
worker.postMessage({ orders })
worker.onmessage = (event) => {
  renderSummary(event.data)
}
```

预期结果：6 万条订单的汇总从主线程 820ms 降到 Worker 内 760ms，主线程占用接近 0，页面在计算期间仍可滚动。

### 4.3 渲染与 DOM

DOM 节点数量直接影响样式计算、布局与内存。一个 500 行的表格，每行 12 个单元格加 3 个按钮，就是 7,500 个节点，加上嵌套容器超过 18,000 个。

控制手段：

- 虚拟列表，只保留可视区加缓冲区；
- `content-visibility: auto` 让屏幕外区域跳过渲染；
- 固定行高，避免逐行测量；
- 批量写入，先读后写，避免布局抖动；
- 减少图层，不给每一行加 `will-change`。

```css
.order-row {
  content-visibility: auto;
  contain-intrinsic-size: auto 56px;
  contain: layout paint style;
}
```

预期结果：500 行列表的首次布局从 148ms 降到 22ms，滚动时单帧布局稳定在 1ms 以内。

### 4.4 内存

内存泄漏的表现是页面开久了变慢、切路由后不释放、堆内存单调上升。B 端后台单页停留时间长，泄漏的累积效应明显。

| 来源 | 表现 | 处理 |
|---|---|---|
| 未移除的事件监听 | 组件销毁后仍响应 | 销毁时 `removeEventListener` 或使用 `AbortController` |
| 未清理的定时器 | 回调持续执行并持有引用 | `clearInterval`，或在销毁钩子里统一清 |
| 无限增长的缓存 | Map 越来越大 | 设上限，用 LRU 淘汰 |
| 脱离文档的 DOM | 节点被闭包引用 | 解除引用，不要长期持有节点 |
| 全局数组堆积 | 日志、埋点队列只进不出 | 定长队列或定期清空 |
| 闭包持有大对象 | 堆里保留整份响应 | 只保留需要的字段 |

```js
const cache = new Map()
const MAX = 200

function remember(order) {
  if (cache.size >= MAX) {
    const oldest = cache.keys().next().value
    cache.delete(oldest)
  }
  cache.set(order.id, order)
}
```

不加 `MAX` 的版本，连续浏览 40 分钟后堆内存从 84MB 涨到 612MB，标签页开始卡顿。加上上限后稳定在 120MB 左右。

定位方法用三次快照：操作前拍一次，操作若干次后拍一次，再操作若干次后拍第三次。对比第二与第三次的增量，按构造函数排序，增长最多的就是泄漏源。

```js
console.log(`${(performance.memory.usedJSHeapSize / 1024 / 1024).toFixed(1)}MB`)
```

预期输出（Chrome，需开启精确内存信息）：

```text
84.2MB
96.8MB
```

两次采样的差值应趋于稳定。持续上升说明有对象没被回收。

### 4.5 边界

不是所有长任务都要拆。一次性初始化、页面关闭前的清理，拆开反而增加总时长。判断标准是这段任务是否落在用户可能交互的时间窗内。

Worker 不能访问 DOM，通信靠结构化克隆，传大对象本身有成本。数据超过几十 MB 时，用 `Transferable` 转移 `ArrayBuffer`，或者改成服务端计算。

内存优化不要过早做。先确认堆内存曲线确实单调上升，再拍快照定位。凭感觉加缓存上限、加 `WeakMap`，往往只是把问题藏起来。

## 五、案例实践

### 5.1 案例背景

一个 B 端订单管理 SaaS，620 家付费客户，客单价 3.87 万元/年（示例）。订单后台首页是登录后的落地页，包含一条租户欢迎横幅、四个指标卡、一张近 30 天成交趋势图、一个待处理订单表格（默认 20 行）、一个消息通知面板。

客户成功团队反馈：新客户培训时打开首页要等四五秒，销售演示经常在加载中冷场。移动端 4G 下更差。

用 Lighthouse 移动端预设跑基线，并用 RUM 采集一周现场数据：

```text
Lighthouse  Performance 47
  FCP       2.6 s
  LCP       4.2 s
  TBT       1,240 ms
  CLS       0.24

RUM p75
  LCP       4.6 s
  INP       380 ms
  CLS       0.31
```

首屏 JS 1.42MB，首屏请求 47 个，主线程有 12 个长任务。目标：现场 p75 的 LCP 降到 2.0 秒以内，INP 降到 200ms 以内，CLS 降到 0.1 以内。

### 5.2 案例实操

第一步，定位。

用 Performance 面板录制一次冷启动，按阶段拆分 4.2 秒的构成：

| 阶段 | 耗时 | 占比 |
|---|---|---|
| TTFB | 1.1s | 26% |
| HTML 下载与解析 | 0.3s | 7% |
| CSS 与字体阻塞 | 0.7s | 17% |
| 首屏 JS 下载与执行 | 1.6s | 38% |
| 租户配置接口与横幅图请求 | 0.5s | 12% |

LCP 元素是页头的租户横幅图。图片地址来自租户配置接口，接口要等入口脚本执行完才发出，图片最后才被发现，绘制落在 4.2 秒。CLS 来自三个地方：指标卡数字字体替换、表格骨架屏高度与实际行高不一致、通知面板异步插入。

INP 差的交互集中在「切换时间范围」：点击后同步重算 30 天数据并重绘图表，大客户数据量下单次最长 420ms。

第二步，改加载。

路由级分包，图表库与导出模块改成动态导入；首屏只保留指标卡与订单表格的代码。页头横幅从「脚本渲染、接口取地址」改成服务端按租户直接输出的 `<img>`，并在 head 里预加载。

```js
const range = document.querySelector('#range')

range.addEventListener('change', async () => {
  const { renderTrend } = await import('./charts/trend.js')
  const data = await fetchTrend(range.value)
  renderTrend(document.querySelector('#trend'), data)
})
```

预期结果：首屏 JS 1.42MB → 386KB，首屏请求 47 → 21，Network 面板里 `trend.[hash].js` 只在切换时间范围后出现。

字体改为子集化加 `swap`，并给后备字体校准 `size-adjust`：

```css
@font-face {
  font-family: "Inter";
  src: url("/fonts/inter-latin.woff2") format("woff2");
  font-display: swap;
  unicode-range: U+0000-00FF;
}

@font-face {
  font-family: "Inter Fallback";
  src: local("Helvetica Neue"), local("Arial");
  size-adjust: 106%;
}

.num {
  font-family: "Inter", "Inter Fallback", system-ui, sans-serif;
  font-variant-numeric: tabular-nums;
}
```

趋势图与指标卡的背景图改 AVIF，补 `width`、`height`，LCP 的横幅图加 `fetchpriority`：

```html
<link rel="preload" as="image" href="/img/tenant-banner-800.avif" fetchpriority="high">

<img src="/img/tenant-banner-800.avif"
     srcset="/img/tenant-banner-400.avif 400w, /img/tenant-banner-800.avif 800w"
     sizes="(max-width: 768px) 100vw, 960px"
     width="960" height="200"
     fetchpriority="high"
     alt="租户欢迎横幅">
```

骨架屏按真实行高固定尺寸，通知面板预留高度：

```css
.skeleton-row { height: 56px; }
.notice-panel { min-height: 240px; }
```

第三步，改运行时。

切换时间范围的计算移入 Worker，主线程只接收结果并更新 DOM。表格加虚拟滚动，指标卡的数字滚动动画从 `top` 改为 `transform`。

```js
const worker = new Worker('/workers/trend.js', { type: 'module' })

range.addEventListener('change', () => {
  worker.postMessage({ days: Number(range.value) })
})

worker.onmessage = ({ data }) => {
  paintTrend(data.points)
  paintCards(data.summary)
}
```

首屏的四个请求按依赖排序：指标摘要与待处理订单并行发出，趋势图数据等图表 chunk 下载完再请求，通知面板延后到 `requestIdleCallback`。

```js
requestIdleCallback(() => loadNotices(), { timeout: 2000 })
```

预期结果：首屏主线程长任务 12 个 → 2 个，最长任务 264ms → 58ms，TBT 1,240ms → 210ms。

### 5.3 案例结果

```text
LCP                    4.2s → 1.8s（现场 p75 4.6s → 1.9s）
FCP                    2.6s → 1.1s
TTFB                   1.1s → 0.4s
INP                    380ms → 140ms
CLS                    0.24 → 0.04
TBT                    1,240ms → 210ms
首屏 JS                1.42MB → 386KB
首屏请求数             47 → 21
长任务数               12 → 2
最长任务               264ms → 58ms
Lighthouse Performance 47 → 91
切换时间范围耗时       420ms → 96ms
```
