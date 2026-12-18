---
title: "CSS盒模型、布局与响应式"
category: "04-前端"
---

# CSS盒模型、布局与响应式

> 本篇介绍 CSS 盒模型、Flex 与 Grid 布局、定位与响应式断点方法，给出可复用的布局代码与排查方式。
>
> 学习后能独立实现常见页面布局，解决溢出、对齐与多端适配问题，并用清单验收。

## 一、概述

![CSS盒模型、布局与响应式技术全景](./assets/02-CSS盒模型、布局与响应式/01-技术全景.svg)

CSS 布局解决元素尺寸、排列与响应式变化。理解盒模型与布局上下文后，大多数“样式不生效”都能按规则定位。

### 1.1 CSS 基础模型

![CSS 基础模型](./assets/02-CSS盒模型、布局与响应式/02-CSS-基础模型.svg)

核心判断：**能用常规流、Flex、Grid 解决，就不要用绝对定位和负 margin 硬拼。**

### 1.2 盒模型

```css
*,
*::before,
*::after {
  box-sizing: border-box;          /* width 包含 padding 与 border，计算更直观 */
}

.box {
  width: 300px;                    /* 含边框与内边距的总宽度 */
  padding: 16px;
  border: 1px solid #cbd5e1;
  margin: 16px;                    /* 外边距不参与元素自身尺寸 */
}
```

| 属性 | 作用 | 注意 |
|---|---|---|
| `content-box` | width 只含内容 | 默认值，padding 会撑大 |
| `border-box` | width 含内边距与边框 | 推荐全局设置 |
| `margin` 塌陷 | 相邻垂直 margin 合并 | 用 Flex/Grid gap 避免 |
| `overflow` | 内容超出处理 | hidden 可能裁切焦点与下拉 |

## 二、环境配置

浏览器即可运行；本地可使用 Vite 创建页面或静态 HTML。调试重点使用 DevTools 的 Elements/Computed 面板查看盒模型与最终样式。

## 三、快速开始：居中与卡片布局

```html
<section class="page">
  <article class="card">
    <h2>订单概览</h2>
    <p>今日新增 12 笔订单</p>
  </article>
</section>
```

```css
.page {
  min-height: 100vh;               /* 占满视口高度 */
  display: grid;                   /* Grid 网格布局 */
  place-items: center;             /* 水平垂直居中 */
  padding: 16px;
}

.card {
  width: min(480px, 100%);         /* 最大 480，窄屏自适应 */
  padding: 24px;
  border-radius: 12px;
  background: #ffffff;
  box-shadow: 0 8px 24px rgb(15 23 42 / 0.08);
}
```

## 四、核心知识

### 4.1 Flex 一维布局

```css
.toolbar {
  display: flex;
  align-items: center;             /* 交叉轴居中 */
  justify-content: space-between;  /* 主轴两端对齐 */
  gap: 12px;                       /* 子项间距，避免 margin 堆叠 */
  flex-wrap: wrap;                 /* 窄屏允许换行 */
}

.toolbar .title {
  flex: 1 1 auto;                  /* 占据剩余空间 */
  min-width: 0;                    /* 允许文本省略，防止撑破布局 */
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
```

常见规则：

- `flex: 1` 等价于 `1 1 0%`，用于等分剩余空间；
- 子项文本溢出时给容器 `min-width: 0`；
- 对齐用 `align-items` 与 `justify-content`，不要用固定 margin 凑。

### 4.2 Grid 二维布局

```css
.cards {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: 24px;                       /* 行列统一间距 */
}

.layout {
  display: grid;
  grid-template-columns: 240px minmax(0, 1fr);  /* 侧栏 + 自适应主区 */
  grid-template-areas:
    "header header"
    "sidebar main";
  min-height: 100vh;
}

.layout__header { grid-area: header; }
.layout__sidebar { grid-area: sidebar; }
.layout__main { grid-area: main; min-width: 0; }
```

### 4.3 定位与层级

| 定位 | 相对谁 | 场景 | 注意 |
|---|---|---|---|
| `relative` | 自身原位置 | 作为绝对定位参照 | 不用于微调位置 |
| `absolute` | 最近定位祖先 | 弹层角标、关闭按钮 | 父级需定位与裁剪考虑 |
| `fixed` | 视口 | 顶部栏、移动端吸底 | 注意安全区 |
| `sticky` | 滚动容器 | 表头、锚点导航 | 依赖滚动容器与阈值 |

层叠上下文由 `position + z-index`、`transform`、`opacity` 等触发，避免 `z-index: 9999` 堆叠，统一分层令牌。

### 4.4 响应式与容器查询

```css
.layout {
  grid-template-columns: 1fr;      /* 移动单列 */
}

@media (min-width: 768px) {
  .layout {
    grid-template-columns: 240px minmax(0, 1fr);  /* 平板与桌面双列 */
  }
}

@container card (min-width: 420px) {
  .card__body {
    display: grid;                 /* 根据容器宽度而非视口调整 */
    grid-template-columns: 1fr 1fr;
  }
}
```

- 移动优先使用 `min-width`；
- 断点按内容需要设置；
- 固定尺寸元素检查 320px 窄屏；
- 使用 `clamp()` 与 `minmax()` 减少断点。

## 五、工程实践

### 5.1 常见问题排查

| 现象 | 原因 | 解决 |
|---|---|---|
| 宽度超出屏幕 | padding/border 撑大或子项不可收缩 | `border-box`、`min-width:0`、`max-width:100%` |
| Flex 子项不滚动 | 缺少高度约束与 overflow | 设置 `min-height:0` + `overflow:auto` |
| sticky 不生效 | 祖先 overflow hidden 或高度异常 | 检查滚动容器 |
| 文字溢出 | 未断行或未省略 | `overflow-wrap:anywhere` 或 ellipsis |
| 移动端横向滚动 | 固定宽度或定位越界 | 逐元素检查宽度与 transform |
| z-index 失效 | 层叠上下文限制 | 统一层级并检查祖先上下文 |

### 5.2 上线检查清单

- [ ] 全局 `box-sizing: border-box`；
- [ ] 布局优先 Flex/Grid，无多余绝对定位；
- [ ] 320px–1440px 无横向滚动；
- [ ] 长文本、长数字不撑破容器；
- [ ] 按钮触控区域≥44px；
- [ ] 定位元素有明确层叠层级；
- [ ] 图片与媒体设置 `max-width: 100%`。

## 六、完整案例：后台布局从 float 迁移到 Grid

![CSS盒模型、布局与响应式案例执行流程](./assets/02-CSS盒模型、布局与响应式/03-案例执行流程.svg)

**背景**：旧布局使用 float 和固定宽度，侧边栏折叠时主区错位，移动端横向滚动。

**迁移步骤**：

1. 页面改为 Grid 两列布局与 grid-template-areas；
2. 侧栏宽度用变量控制，折叠时切换列模板；
3. 卡片列表改为 auto-fit + minmax；
4. 文本容器增加 `min-width:0` 与溢出规则；
5. 弹窗改用 fixed + 统一 z-index 令牌；
6. 在 320/768/1440 三档验证无溢出且对齐正常。

**结论**：布局问题先从盒模型与布局上下文查找；使用 Flex/Grid 与统一间距、层级规则，可显著减少样式冲突和适配问题。
