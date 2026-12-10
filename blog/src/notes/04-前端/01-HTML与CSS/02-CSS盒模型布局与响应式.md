---
title: "CSS盒模型、布局与响应式"
category: "04-前端"
---

# CSS盒模型、布局与响应式

> 从盒模型的四层结构、选择器权重与层叠规则，讲到 Flex 与 Grid 的选型，再到媒体查询与容器查询。
>
> 学完能把一份设计稿拆成可维护的布局代码，并在 1440、1024、768 三档宽度下都不出现横向滚动。

## 一、盒模型

浏览器把每个元素渲染成一个矩形盒子。盒子的尺寸怎么算、外边距怎么合并，决定了后面所有布局的基准。这一章先把这个基准钉死。

### 1.1 四层结构

一个元素从内到外有四层：content、padding、border、margin。

```css
.card {
  width: 320px;
  padding: 16px;
  border: 1px solid #e5e7eb;
  margin: 12px;
}
```

| 层 | 属于谁 | 会不会撑大元素 | 常见用途 |
|---|---|---|---|
| content | 内容区 | 是，`width` 默认指它 | 文字、图片 |
| padding | 内边距 | 是，计入背景 | 内容与边框的呼吸空间 |
| border | 边框 | 是 | 分隔、状态标识 |
| margin | 外边距 | 否，透明且不占背景 | 元素之间的间隔 |

四层的包含关系：

```mermaid
flowchart LR
  M["margin 外边距"] --> B["border 边框"]
  B --> P["padding 内边距"]
  P --> C["content 内容区"]
  C --> W["width 320px"]
  C --> H["height 由内容决定"]
  classDef blue fill:#eff6ff,stroke:#93c5fd,color:#1e3a8a;
  classDef green fill:#ecfdf5,stroke:#86efac,color:#166534;
  classDef gray fill:#f8fafc,stroke:#cbd5e1,color:#334155;
  class C,W,H blue;
  class P,B green;
  class M gray;
```

默认 `width` 只作用于 content 区。上面这个盒子在页面上的实际占位宽度是 `320 + 16*2 + 1*2 = 354px`，再加上左右各 12px 的外边距，横向共占 378px。设计师标注的 320 往往指视觉总宽，按默认盒模型写会整体偏大。

### 1.2 box-sizing

两个取值在同一组属性下给出不同结果，差别在 `width` 管到哪一层。

```css
/* 默认：width 只算内容区 */
.content-box {
  box-sizing: content-box;
  width: 320px;
  padding: 16px;
  border: 1px solid;
}

/* 常用：width 含 padding 与 border */
.border-box {
  box-sizing: border-box;
  width: 320px;
  padding: 16px;
  border: 1px solid;
}
```

```text
content-box  占位宽度 354px  内容区宽度 320px
border-box   占位宽度 320px  内容区宽度 286px
```

| 取值 | `width` 的含义 | 改 padding 后的效果 |
|---|---|---|
| `content-box` | 只含 content | 盒子变宽，可能撑破容器 |
| `border-box` | content + padding + border | 盒子不变宽，内容区被压缩 |

工程上的做法是全局统一：

```css
*,
*::before,
*::after {
  box-sizing: border-box;
}
```

统一成 `border-box` 之后，`width: 100%` 加 padding 不会溢出父容器。多数 CSS 重置都把这条放在开头。

边界：`border-box` 不改变 margin。`width: 100%` 配 `margin: 0 16px` 依然会溢出，需要改用 padding 或 `calc(100% - 32px)`。

### 1.3 外边距合并

垂直方向上相邻的两个外边距会合并成一个，取其中较大的值。这是块级格式化上下文（BFC）的规则，不是 bug。

```css
.a { margin-bottom: 24px; }
.b { margin-top: 16px; }
```

```text
.a 与 .b 之间的间距   24px，不是 40px
```

合并发生在三种关系上：相邻兄弟之间取较大值；父元素与第一个子元素之间，父元素没有 border、padding 且不是 BFC 时，子元素的外边距跑到父元素外面；空元素自身的上下外边距合并成一条。浮动元素之间不合并，行内块之间不合并，创建了 BFC 的父子之间也不合并。

阻止合并的常用手段：

```css
/* 让父元素成为 BFC：overflow 不为 visible，或 display: flow-root */
.panel {
  display: flow-root;
}

/* 或者给父元素加 padding / border */
.panel-bordered {
  padding-top: 1px;
}
```

`display: flow-root` 是专门为建立 BFC 设计的取值，没有 `overflow: hidden` 裁剪内容的副作用。需要父元素包住浮动子元素、或阻止外边距外溢时，用它。

### 1.4 包含块与百分比

百分比宽度相对包含块的内容区计算，百分比高度相对包含块的高度计算。包含块的高度是 `auto` 时，百分比高度退化为 `auto`。

```html
<div class="viewport">
  <div class="half">宽度 50%</div>
</div>
```

```css
.viewport { width: 1200px; }
.half { width: 50%; height: 50%; }
```

```text
.half 宽度   600px，相对父元素内容区
.half 高度   auto，父元素高度为 auto，百分比无法解析
```

| 属性 | 百分比的基准 |
|---|---|
| `width` | 包含块的内容区宽度 |
| `height` | 包含块的内容区高度，`auto` 时失效 |
| `padding` / `margin` 横向 | 包含块的内容区宽度 |
| `padding` / `margin` 纵向 | 包含块的内容区宽度，不是高度 |
| `top` / `left` | 包含块的 padding box |
| `font-size` | 父元素的计算字号 |

纵向 padding 用宽度作基准，这一条常被用来做固定比例的占位盒：

```css
.ratio-16-9 {
  position: relative;
  padding-top: 56.25%; /* 9 / 16 */
  background: #f1f5f9;
}
```

`aspect-ratio` 出现后，这种写法可以退场：

```css
.ratio-16-9 {
  aspect-ratio: 16 / 9;
  background: #f1f5f9;
}
```

## 二、选择器与层叠

样式不生效，多数情况出在权重与层叠，而不是属性写错。这一章把判定顺序理清。

### 2.1 选择器与权重

权重是四元组 `(inline, id, class, type)`，比较时从左往右逐位比，不进位。

```css
/* (0,0,1,0) */
.nav-item { color: #334155; }

/* (0,0,1,1) 比上面高 */
li.nav-item { color: #0f172a; }

/* (0,1,1,0) 更高 */
#main-nav .nav-item { color: #1d4ed8; }
```

| 选择器 | 权重 | 说明 |
|---|---|---|
| 行内 `style` | (1,0,0,0) | 高于任何选择器 |
| `#id` | (0,1,0,0) | 一页内应唯一 |
| `.class`、`[attr]`、`:hover` | (0,0,1,0) | 主力 |
| `标签`、`::before` | (0,0,0,1) | 兜底 |
| `*`、`>`、`+` | (0,0,0,0) | 不贡献权重 |
| `:not()`、`:is()` | 取参数中最高者 | 参数参与计算 |
| `:where()` | (0,0,0,0) | 参数不参与计算 |

`10 个 class` 的权重是 `(0,0,10,0)`，仍然低于一个 id 的 `(0,1,0,0)`。权重不是十进制数字，`0,0,10,0` 不会被进位成 `0,1,0,0`。

`:where()` 在写可覆盖的基础样式时有用：

```css
/* 权重为 0，业务样式一行就能覆盖 */
:where(.prose) h2 {
  margin-block: 1.5em 0.5em;
}
```

边界：`!important` 会跳出正常层叠，把权重比较变成「谁更 important」。它能用，但每加一个都要在代码评审里说明理由，否则半年后没人敢删。

### 2.2 层叠与继承

同一个属性有多个声明时，按顺序判定：

```mermaid
flowchart TD
  A["收集所有匹配的声明"] --> B{"来源与 important"}
  B -->|"用户代理 normal"| C1["最低"]
  B -->|"作者 normal"| C2["其次"]
  B -->|"作者 important"| C3["再次"]
  B -->|"用户 important"| C4["最高"]
  C1 --> D{"同来源比权重"}
  C2 --> D
  C3 --> D
  C4 --> D
  D -->|"权重相同"| E["后出现的胜出"]
  D -->|"权重不同"| F["高者胜出"]
  E --> G["计算值"]
  F --> G
  classDef blue fill:#eff6ff,stroke:#93c5fd,color:#1e3a8a;
  classDef green fill:#ecfdf5,stroke:#86efac,color:#166534;
  classDef amber fill:#fffbeb,stroke:#fcd34d,color:#92400e;
  classDef gray fill:#f8fafc,stroke:#cbd5e1,color:#334155;
  class A,D blue;
  class C2,C3 amber;
  class E,F,G green;
  class B,C1,C4 gray;
```

继承是另一条线，与权重无关。可继承的属性沿 DOM 树向下传，子元素没有声明时取父元素的计算值。文字外观类属性基本都继承：`color`、`font-*`、`line-height`、`letter-spacing`、`list-style`、`border-collapse`。盒子与布局类属性不继承：`margin`、`padding`、`border`、`display`、`position`、`flex`、`grid`、`background-*`。判断方法很直接，属性描述的是文字外观就继承，描述的是盒子本身就不继承。

`inherit` 强制继承，`initial` 回到规范初始值，`unset` 对可继承属性等同 `inherit`、对不可继承属性等同 `initial`，`revert` 回到浏览器默认样式。四者的差别只体现在「这个属性本来是否继承」上。

```css
.reset-color {
  color: unset;   /* color 可继承，等同 inherit */
  border: unset;  /* border 不可继承，等同 initial */
}
```

### 2.3 层叠上下文

`z-index` 只在同一个层叠上下文内比较。不同上下文之间的层级由各自上下文的根决定，子元素的 `z-index` 再大也跳不出父级。

| 触发条件 | 说明 |
|---|---|
| 根元素 `html` | 文档根上下文 |
| `position` 为 `relative` / `absolute` / `fixed` / `sticky` 且 `z-index` 不为 `auto` | 最常见的来源 |
| `opacity` 小于 1 | 动画淡入淡出时容易踩到 |
| `transform`、`filter`、`backdrop-filter`、`perspective` 不为 `none` | 弹层被「困住」的常见原因 |
| `will-change` 指定上述属性 | 提前创建 |
| `isolation: isolate` | 显式创建，不改变其他表现 |
| Flex / Grid 子项且 `z-index` 不为 `auto` | 即使 `position: static` 也生效 |
| `contain: paint` / `content` | 性能优化带来的副作用 |

```css
.modal {
  position: fixed;
  z-index: 1000;
}

/* 父级有 transform，modal 的 1000 只在父级内部有效 */
.animated-parent {
  transform: translateZ(0);
}
```

```text
.modal 与页面其他 fixed 元素比较时，先比 .animated-parent 的层级
父级层级低于其他模块时，.modal 会被压在下面
```

排查方法：在开发者工具里逐级看父元素是否带 `transform`、`opacity`、`filter`。发现链路后，把弹层用 `createPortal` 挂到 `body`，或去掉父级的 `transform`。

### 2.4 BEM 与原子化

命名方案解决的是「改了 A 会不会碰坏 B」。

```css
/* BEM：块、元素、修饰符 */
.order-card { }
.order-card__title { }
.order-card__amount { }
.order-card--refunded { border-color: #fca5a5; }
```

命名方案的取舍集中在三点：作用域、复用、可读性。BEM 用 `.block__element--modifier` 表达结构，作用域清晰、全局检索方便，代价是类名长、模板冗长。CSS Modules 在编译期生成哈希类名，天然隔离，跨组件复用要显式 `:global`。原子化把一个类对应一条声明，体积稳定、改样式不碰 CSS 文件，代价是模板可读性差、需要约定类名顺序。CSS-in-JS 把样式写在组件内，与状态同源，代价是运行时开销与 SSR 处理。

原子化的实际写法：

```html
<div class="flex items-center gap-3 rounded-lg border border-slate-200 p-4">
  <span class="text-sm text-slate-500">订单金额</span>
  <span class="text-lg font-semibold tabular-nums">¥12,800.00</span>
</div>
```

边界：BEM 的层级不超过两层。`.block__element__element` 说明组件该拆了。原子化在团队超过五人时要配 `prettier-plugin-tailwindcss` 一类工具统一类名顺序，否则同一段结构会写出三种顺序。

## 三、布局

Flex 管一维，Grid 管二维。选错的代价是大量 hack。

### 3.1 Flex 主轴与交叉轴

`display: flex` 之后，容器产生一条主轴和一条交叉轴。`flex-direction` 决定主轴方向，另一条就是交叉轴。

```css
.toolbar {
  display: flex;
  flex-direction: row-reverse;
  justify-content: space-between; /* 主轴 */
  align-items: center;            /* 交叉轴 */
  gap: 12px;
}
```

| 属性 | 作用于 | 常用值 |
|---|---|---|
| `flex-direction` | 主轴方向 | `row`、`column`、`row-reverse`、`column-reverse` |
| `justify-content` | 主轴对齐 | `flex-start`、`center`、`space-between`、`space-around` |
| `align-items` | 交叉轴对齐（单行） | `stretch`、`center`、`flex-start`、`baseline` |
| `align-content` | 交叉轴对齐（多行） | `flex-start`、`space-between`、`stretch` |
| `flex-wrap` | 是否换行 | `nowrap`、`wrap` |
| `gap` | 子项间距 | 长度值 |

轴向示意：

```mermaid
flowchart LR
  R["flex-direction: row"] --> R1["子项 1"] --> R2["子项 2"] --> R3["子项 3"]
  C["flex-direction: column"] --> C1["子项 1"] --> C2["子项 2"] --> C3["子项 3"]
  R --> M["主轴水平 交叉轴垂直"]
  C --> N["主轴垂直 交叉轴水平"]
  classDef blue fill:#eff6ff,stroke:#93c5fd,color:#1e3a8a;
  classDef green fill:#ecfdf5,stroke:#86efac,color:#166534;
  classDef amber fill:#fffbeb,stroke:#fcd34d,color:#92400e;
  classDef gray fill:#f8fafc,stroke:#cbd5e1,color:#334155;
  class R,C blue;
  class R1,R2,R3,C1,C2,C3 green;
  class M,N amber;
```

`justify-content` 沿主轴分配剩余空间，`align-items` 沿交叉轴对齐单行子项。`flex-wrap: wrap` 之后出现多行，行与行之间的分布交给 `align-content`。

### 3.2 增长与收缩

子项能不能变宽、变窄，由 `flex-grow`、`flex-shrink`、`flex-basis` 三个值决定。工程代码里通常写简写。

```css
.sidebar { flex: 0 0 240px; } /* 不增不缩，固定 240px */
.main    { flex: 1 1 0; }     /* 占满剩余 */
.tag     { flex: 0 1 auto; }  /* 默认，可缩不增 */
```

`flex` 是 `flex-grow flex-shrink flex-basis` 的简写。`flex: 1` 展开为 `1 1 0%`，等分剩余空间并忽略内容宽度；`flex: auto` 展开为 `1 1 auto`，先按内容宽度再分配剩余；`flex: none` 展开为 `0 0 auto`，尺寸由内容决定、不参与伸缩；默认值是 `0 1 auto`，可缩不增。

收缩时容易出问题的地方是 `min-width`。Flex 子项的 `min-width` 默认是 `auto`，内容比容器宽时，子项不肯缩到内容宽度以下，于是溢出。

```css
.title {
  flex: 1 1 0;
  min-width: 0; /* 允许缩到 0，配合 text-overflow 生效 */
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
```

`min-width: 0` 是长文本截断的前置条件。少了它，`text-overflow: ellipsis` 不会生效，因为盒子没有被压窄。

### 3.3 Grid 行列与区域

Grid 先在容器上切格子，再把子项放进去。

```css
.dashboard {
  display: grid;
  grid-template-columns: 240px minmax(0, 1fr);
  grid-template-rows: 56px 1fr;
  grid-template-areas:
    "sidebar header"
    "sidebar main";
  gap: 16px;
  min-height: 100dvh;
}

.dashboard > .sidebar { grid-area: sidebar; }
.dashboard > .header  { grid-area: header; }
.dashboard > .main    { grid-area: main; }
```

| 属性 | 作用 | 常用写法 |
|---|---|---|
| `grid-template-columns` | 列轨道 | `repeat(3, 1fr)`、`minmax(0, 1fr)` |
| `grid-template-rows` | 行轨道 | `auto 1fr` |
| `grid-template-areas` | 命名区域 | 字符串矩阵 |
| `grid-auto-flow` | 自动放置方向 | `row`、`column`、`dense` |
| `gap` | 行列间距 | `16px` 或 `16px 24px` |
| `grid-column` / `grid-row` | 子项跨格 | `1 / -1`、`span 2` |

响应式列数用 `auto-fit` 配 `minmax`：

```css
.card-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: 16px;
}
```

```text
容器宽 1200px  列数 4  每列约 288px
容器宽 800px   列数 3  每列约 256px
容器宽 520px   列数 2  每列约 252px
```

`auto-fit` 会折叠空轨道，`auto-fill` 保留空轨道。卡片数量少时，`auto-fit` 让卡片撑满，`auto-fill` 留出空位。

### 3.4 选型

| 场景 | 选择 | 理由 |
|---|---|---|
| 工具栏、按钮组、标签行 | Flex | 一维排列，主轴对齐足够 |
| 侧边栏 + 主内容 | Grid 或 Flex | 两列固定比例，Grid 的 `areas` 更直观 |
| 卡片瀑布、仪表盘 | Grid | 行列同时受控 |
| 垂直居中的单行内容 | Flex | `align-items: center` 一行解决 |
| 表格单元格内的对齐 | Flex | 单元格内容是一维排列 |
| 未知列数的自适应卡片 | Grid `auto-fit` | 无需写断点 |

判断方法：子项只需要沿一个方向排列，用 Flex；子项需要同时对齐行和列，用 Grid。两者可以嵌套，外层 Grid 切区域，内层 Flex 排内容。

边界：Grid 的 `1fr` 在内容超长时会被撑开，因为 `fr` 的最小值是 `auto`。写成 `minmax(0, 1fr)` 才能让内容截断生效。

## 四、响应式

响应式不是「加几个断点」，是让布局在任意宽度下都成立。

### 4.1 媒体查询

媒体查询按视口宽度切换规则，写法分移动优先与桌面优先两条路线。

```css
/* 移动优先：基础样式面向窄屏 */
.order-table {
  display: block;
}

@media (min-width: 768px) {
  .order-table {
    display: table;
  }
}

@media (min-width: 1024px) {
  .order-table__optional {
    display: table-cell;
  }
}
```

| 写法 | 含义 | 适用 |
|---|---|---|
| `min-width` | 大于等于该宽度生效 | 移动优先，向上叠加 |
| `max-width` | 小于等于该宽度生效 | 桌面优先，向下覆盖 |
| `(min-width: 768px) and (max-width: 1023px)` | 区间 | 少量特例 |
| `(hover: hover)` | 有悬停能力 | 区分触屏与鼠标 |
| `(prefers-reduced-motion)` | 用户偏好减少动效 | 无障碍 |
| `(prefers-color-scheme: dark)` | 系统深色 | 主题适配 |

`min-width` 与 `max-width` 的边界都是闭区间。移动优先只写 `min-width`，值取断点本身，如 768px、1024px；需要区间时，`min-width: 768px` 与 `max-width: 767.98px` 配对，避免 767.5px 这类小数宽度落在两条查询之间。

### 4.2 容器查询

媒体查询看视口，容器查询看父容器。同一个卡片组件放进侧栏和主区，宽度不同，样式也该不同。

```css
.card-wrap {
  container-type: inline-size;
  container-name: card;
}

@container card (min-width: 420px) {
  .card {
    display: grid;
    grid-template-columns: 96px 1fr;
    gap: 16px;
  }
}

@container card (max-width: 419px) {
  .card {
    display: flex;
    flex-direction: column;
  }
}
```

```text
父容器宽 520px   卡片横排，图左文右
父容器宽 360px   卡片纵排，图上文下
```

媒体查询的判定依据是视口宽度，组件要复用就得知道自己在哪个断点被渲染，断点与位置强耦合。容器查询的判定依据是最近的容器宽度，组件自适配、与放置位置无关，代价是必须给容器声明 `container-type`。容器查询在 2023 年起主流浏览器齐备，新项目可以直接用；需要兼容较旧的嵌入式 WebView 时，先用媒体查询兜底。

`container-type: inline-size` 会让容器在行内方向形成包含块，绝对定位子元素的百分比宽度改按容器算。给已有布局加容器查询时，先确认内部没有依赖视口的绝对定位。

### 4.3 单位

| 单位 | 基准 | 适用 |
|---|---|---|
| `px` | 绝对像素 | 边框、细线、固定图标 |
| `rem` | 根元素字号 | 字号、间距、整体缩放 |
| `em` | 当前元素字号 | 组件内相对间距 |
| `%` | 包含块 | 宽度、栅格 |
| `vw` / `vh` | 视口宽高 | 全屏区块、背景 |
| `dvh` | 动态视口高度 | 移动端地址栏收放 |
| `ch` | 字符 `0` 的宽度 | 文本行宽控制 |

```css
:root {
  font-size: 16px;
}

.article {
  max-width: 68ch;
  font-size: 1rem;
  line-height: 1.75;
  padding-inline: clamp(16px, 4vw, 48px);
}
```

```text
视口 1440px   padding-inline 48px
视口 768px    padding-inline 30.7px
视口 375px    padding-inline 16px
```

`clamp(最小值, 首选值, 最大值)` 把流式缩放限制在区间内。用 `vw` 直接写字号会在窄屏过小、宽屏过大，`clamp` 是更稳的写法。

移动端的 `100vh` 包含地址栏高度，页面底部会被裁掉。改用 `100dvh`，或在支持度不足时用 `100vh` 加 `@supports (height: 100dvh)` 覆盖。

### 4.4 移动优先与断点

移动优先的含义是：基础样式写给最窄的屏幕，再用 `min-width` 逐级增强。这样默认路径简单，窄屏不需要重置一堆宽屏样式。

| 断点 | 目标设备 | 布局变化 |
|---|---|---|
| 默认 | 手机竖屏，320~767 | 单列，表格转卡片 |
| 768px | 平板竖屏 | 两列，侧栏抽屉化 |
| 1024px | 平板横屏、小笔记本 | 侧栏常驻，表格显示主要列 |
| 1280px | 桌面 | 表格全列，工具栏单行 |
| 1536px | 大屏 | 内容区限宽，两侧留白 |

断点由内容决定，不由设备决定。把浏览器窗口从宽拖到窄，找到布局开始别扭的宽度，那就是断点。设备型号每年在变，内容宽度不变。

```css
/* 反例：桌面优先，窄屏要逐条覆盖 */
.panel { display: grid; grid-template-columns: 240px 1fr; }

@media (max-width: 767px) {
  .panel { display: block; }
  .panel > aside { display: none; }
}
```

```css
/* 正例：移动优先，宽屏只做增强 */
.panel { display: block; }

@media (min-width: 768px) {
  .panel {
    display: grid;
    grid-template-columns: 240px minmax(0, 1fr);
  }
}
```

边界：断点数量控制在 4 个以内。断点越多，每加一个组件要验证的组合越多。超过 4 个时，先检查是不是该用 `auto-fit` 或容器查询替代。

## 五、案例实践

### 5.1 案例背景

B 端订单管理 SaaS，620 家付费客户，客单价 3.87 万元/年（示例）。订单列表是使用频次最高的页面，单页最多 50 行，每行 9 个字段：订单号、客户、金额、状态、支付方式、下单时间、发货时间、负责人、操作。

旧版用固定宽度写死：容器 1280px，表格 9 列固定像素，窗口窄于 1280px 就出现横向滚动，运营在 1366 笔记本上要左右拖才能看到「操作」列。移动端打开是缩小版桌面，字号 9px。

目标：1440、1024、768 三档都不出现横向滚动；768 以下表格转卡片；筛选区在窄屏收进抽屉。

### 5.2 案例实操

第一步，定骨架。侧栏与主区用 Grid，主区内部纵向 Flex。

```css
.layout {
  display: grid;
  grid-template-columns: 240px minmax(0, 1fr);
  min-height: 100dvh;
}

.layout__main {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.layout__content {
  flex: 1 1 auto;
  padding: 16px;
  overflow-x: hidden;
}
```

第二步，写三档布局。

```css
/* 默认：768 以下，卡片列表 */
.order-table { display: block; font-size: 14px; }
.order-table thead { display: none; }
.order-table tr {
  display: grid;
  grid-template-columns: 1fr auto;
  gap: 8px 16px;
  padding: 12px 16px;
  border-bottom: 1px solid #e5e7eb;
}
.order-table td { display: block; padding: 0; }
.order-table .col-secondary { display: none; }
.order-table .col-optional { display: none; }
.order-filters { display: none; }
.order-drawer { display: block; }

/* 768 起：两列，侧栏收起为图标条 */
@media (min-width: 768px) {
  .layout { grid-template-columns: 64px minmax(0, 1fr); }
  .order-table { display: table; width: 100%; table-layout: fixed; }
  .order-table thead { display: table-header-group; }
  .order-table tr { display: table-row; }
  .order-table td { display: table-cell; }
  .order-filters { display: flex; flex-wrap: wrap; gap: 8px; }
  .order-drawer { display: none; }
}

/* 1024 起：侧栏常驻，显示主要列 */
@media (min-width: 1024px) {
  .layout { grid-template-columns: 200px minmax(0, 1fr); }
  .order-table .col-secondary { display: table-cell; }
}

/* 1280 起：全列，工具栏单行 */
@media (min-width: 1280px) {
  .layout { grid-template-columns: 240px minmax(0, 1fr); }
  .order-table .col-optional { display: table-cell; }
  .order-filters { flex-wrap: nowrap; }
}
```

第三步，控住列宽与文本。

```css
.order-table {
  table-layout: fixed;
}

.order-table th,
.order-table td {
  padding: 10px 12px;
  text-align: left;
  vertical-align: middle;
}

.order-table .col-id       { width: 200px; }
.order-table .col-amount   { width: 110px; }
.order-table .col-status   { width: 88px; }
.order-table .col-pay      { width: 88px; }
.order-table .col-created  { width: 150px; }
.order-table .col-shipped  { width: 130px; }
.order-table .col-owner    { width: 96px; }
.order-table .col-actions  { width: 72px; }

.order-table .col-amount {
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.order-table .cell-ellipsis {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
```

```text
订单号     200px 固定
客户       1fr   余量分配
金额       110px 右对齐
状态       88px
支付方式   88px
下单时间   150px
发货时间   130px
负责人     96px
操作       72px
```

`table-layout: fixed` 让列宽由第一行的 `width` 决定，不再由内容撑开。长客户名走 `text-overflow: ellipsis`，行高保持稳定。

三档的差异：

| 档位 | 侧栏 | 表格形态 | 显示列数 | 筛选区 |
|---|---|---|---|---|
| 1440 | 240px 常驻 | 表格 | 9 | 单行 |
| 1024 | 200px 常驻 | 表格 | 7 | 换行 |
| 768 | 64px 图标条 | 表格 | 5 | 换行 |
| 375 | 隐藏 | 卡片 | 5 | 抽屉 |

### 5.3 案例结果

```text
横向滚动        1366 宽出现   三档均为 0
表格列数        9 列固定      9 / 7 / 5 按档递减
移动端字号      9px           14px
首屏 CLS        0.18          0.02
订单行渲染      50 行 42ms    50 行 38ms
样式文件大小    86KB          74KB
断点数量        0             3
```
