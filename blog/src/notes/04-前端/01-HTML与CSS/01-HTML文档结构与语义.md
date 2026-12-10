---
title: "HTML文档结构与语义"
category: "04-前端"
---

# HTML文档结构与语义

> 从文档骨架、地标元素、内容分区讲到表单与可访问性，说明一份 HTML 该怎么写、为什么这样写。
>
> 学完能写出结构清晰、读屏可用、搜索引擎能读懂的页面。

## 一、文档结构

HTML 文档是一棵树。浏览器收到字节流后，经过解码、分词、建树，得到 DOM，再进入样式计算与布局。结构写错，后面所有环节都会跟着错。


### 1.1 四层骨架

一份文档只有四层是必须的：doctype、html、head、body。

```html
<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>订单详情 - 示例系统</title>
    <meta name="description" content="查看订单状态、商品明细与退款记录">
    <link rel="stylesheet" href="/assets/app.css">
  </head>
  <body>
    <div id="app"></div>
    <script type="module" src="/assets/app.js"></script>
  </body>
</html>
```

| 部分 | 作用 | 写错的后果 |
|---|---|---|
| `<!doctype html>` | 触发标准模式 | 缺少时进入怪异模式，盒模型与行高按旧规则算 |
| `<html lang>` | 声明语言 | 读屏按错误语言发音，翻译工具不触发 |
| `<meta charset>` | 声明编码 | 中文乱码；必须在前 1024 字节内 |
| `<meta viewport>` | 移动端视口 | 手机上按 980px 布局再缩放，字小到看不清 |
| `<title>` | 页面标题 | 标签页、搜索结果、收藏夹都显示它 |

`lang` 的值用 `language-REGION`：`zh-CN`、`en-US`。写成 `zh-cn` 或 `zh_CN` 不规范，部分读屏不识别。

### 1.2 head 里还有什么

```html
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>订单详情</title>
  <meta name="description" content="查看订单状态、商品明细与退款记录">
  <link rel="stylesheet" href="/assets/app.css">
</head>
```

| 标签 | 用途 | 什么时候用 |
|---|---|---|
| `description` | 搜索摘要 | 每个页面都写，80~120 字 |
| `preload` | 提前加载关键资源 | 字体、首屏图、关键脚本 |

`preload` 不是越多越好。每个 `preload` 都占带宽与优先级，加载了没用到的资源，反而拖慢首屏。

### 1.3 脚本的加载时机

```html
<!-- 阻塞解析：下载并执行完才继续解析 -->
<script src="/a.js"></script>

<!-- 并行下载，解析完 DOM 后按顺序执行 -->
<script defer src="/b.js"></script>

<!-- 并行下载，下载完立刻执行，可能打断解析 -->
<script async src="/c.js"></script>

<!-- 模块脚本默认 defer -->
<script type="module" src="/d.js"></script>
```

```mermaid
flowchart LR
  P["解析 HTML"] --> D["遇到 script"]
  D -->|"普通脚本"| S1["停止解析 下载并执行"]
  S1 --> P
  D -->|"defer"| S2["继续解析 并行下载"]
  S2 --> P
  P --> E["DOMContentLoaded"]
  E --> S3["按顺序执行 defer"]
  D -->|"async"| S4["继续解析 并行下载"]
  S4 -->|"下载完成"| S5["立即执行 可能打断解析"]
  classDef blue fill:#eff6ff,stroke:#93c5fd,color:#1e3a8a;
  classDef green fill:#ecfdf5,stroke:#86efac,color:#166534;
  classDef amber fill:#fffbeb,stroke:#fcd34d,color:#92400e;
  classDef gray fill:#f8fafc,stroke:#cbd5e1,color:#334155;
  class P,D amber;
  class S2,S3 green;
  class S1,S5 gray;
  class E blue;
```

结论只有三条：

- 有依赖顺序的脚本用 `defer`，它保证按文档顺序执行，且在 DOM 解析完之后；
- 独立统计、埋点脚本用 `async`，它不保证顺序，也不该依赖 DOM；
- 模块脚本（`type="module"`）默认就是 `defer`，不需要再写。

### 1.4 最小可用模板

```html
<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>页面标题</title>
  <meta name="description" content="说明这个页面的用途">
  <link rel="stylesheet" href="/assets/app.css">
</head>
<body>
  <header>站点级导航</header>
  <main id="main">页面主体</main>
  <footer>版权与链接</footer>
  <script type="module" src="/assets/app.js"></script>
</body>
</html>
```

这个模板里没有一处可以省。省掉 `viewport`，移动端就是缩小版桌面；省掉 `lang`，读屏用英文发音读中文；省掉 `main`，跳转链接没有落点。

## 二、语义化标签

语义化不是「不用 div」，是「让标签表达它装的是什么」。浏览器、读屏、搜索引擎、后续维护的人都靠这个理解页面。

### 2.1 地标元素

页面级区域用五个地标标签：

```html
<body>
  <header>
    <nav aria-label="主导航">...</nav>
  </header>

  <main>
    <h1>订单详情</h1>
    <section aria-labelledby="items-title">
      <h2 id="items-title">商品明细</h2>
    </section>
    <aside aria-label="相关操作">...</aside>
  </main>

  <footer>...</footer>
</body>
```

| 标签 | 含义 | 一页几个 |
|---|---|---|
| `header` | 页头或区块头 | 页面级 1 个，区块内可多个 |
| `nav` | 导航 | 1~2 个，多个时用 `aria-label` 区分 |
| `main` | 主体内容 | 1 个，多了读屏无法定位 |
| `aside` | 附属内容 | 0~2 个 |
| `footer` | 页脚或区块脚 | 页面级 1 个 |

`main` 只能有一个。它的价值是给读屏和「跳到主内容」链接一个落点。没有它，键盘用户每次都要从导航逐条 Tab 过去。

地标之间的包含关系：

```mermaid
flowchart TD
  B["body"] --> H["header 页头"]
  B --> M["main 主体"]
  B --> F["footer 页脚"]
  H --> N["nav 主导航"]
  M --> H1["h1 订单详情"]
  M --> S1["section 基本信息"]
  M --> S2["section 商品明细"]
  M --> S3["section 退款"]
  M --> A["aside 相关操作"]
  F --> L["版权与链接"]
  classDef blue fill:#eff6ff,stroke:#93c5fd,color:#1e3a8a;
  classDef green fill:#ecfdf5,stroke:#86efac,color:#166534;
  classDef amber fill:#fffbeb,stroke:#fcd34d,color:#92400e;
  classDef gray fill:#f8fafc,stroke:#cbd5e1,color:#334155;
  class B,M amber;
  class H,F blue;
  class N,S1,S2,S3,A green;
  class H1,L gray;
```

读屏的地标导航按这棵树跳转，`main` 是「跳到主内容」的落点，`section` 的标题是区块内的二级导航。

### 2.2 article 与 section

这两个容易混。

```html
<!-- article：独立成篇，拿出去也能单独理解 -->
<article>
  <h2>退款政策更新</h2>
  <p>自 2026 年 1 月起，退款审核时限调整为 3 个工作日。</p>
</article>

<!-- section：同一主题下的一个分区，离开上下文不完整 -->
<section aria-labelledby="refund-title">
  <h2 id="refund-title">退款记录</h2>
  <table>...</table>
</section>
```

判断标准：把这块内容单独拿到另一个页面，读者能不能看懂。能，用 `article`；不能，用 `section`。

两者都应当有标题。没有标题的 `section` 在文档大纲里是一个无名节点，读屏无法播报。

### 2.3 标题层级

标题是文档的目录，不是字号工具。

```html
<h1>订单详情</h1>
  <h2>基本信息</h2>
  <h2>商品明细</h2>
    <h3>优惠分摊</h3>
  <h2>退款记录</h2>
```

规则：

- 一页一个 `h1`，与 `title` 语义一致；
- 不跳级，`h2` 下面直接 `h4` 会让读屏的标题导航断档；
- 字号用 CSS 控制，不要为了「看起来小一点」把 `h2` 写成 `h4`。

### 2.4 什么时候用 div

`div` 没有语义，只做布局容器。以下情况用它没问题：

```html
<!-- 纯布局：栅格、 flex 容器 -->
<div class="grid">
  <div class="col">...</div>
</div>

<!-- 需要 JS 挂载点 -->
<div id="chart"></div>
```

不该用它的时候：

```html
<!-- 错：按钮用 div -->
<div class="btn" onclick="submit()">提交</div>

<!-- 对：按钮用 button -->
<button type="submit">提交</button>
```

`div` 加 `onclick` 不能键盘触发，读屏不会播报「按钮」，表单也不会随回车提交。原生 `button` 自带这些行为。

### 2.5 语义化的实际收益

| 收益 | 具体表现 |
|---|---|
| 读屏可用 | 地标跳转、标题导航、表单标签 |
| 键盘可用 | 原生控件自带焦点与回车行为 |
| SEO | 标题层级、`main`、结构化数据 |
| 可维护 | 看标签就知道区域用途，不依赖 class 名 |
| 样式基线 | 浏览器给 `button`、`input` 默认行为，少写重置 |

边界：语义化不等于 SEO。搜索引擎还看内容质量、外链、加载速度。语义化只是让抓取和理解更容易。

### 2.6 列表与表格

列表和表格是两类有明确语义的容器，用错会让读屏播报成一片散装文字。

```html
<!-- 无序：顺序不重要 -->
<ul>
  <li>待支付</li>
  <li>已支付</li>
  <li>已发货</li>
</ul>

<!-- 有序：顺序是信息 -->
<ol>
  <li>提交退款申请</li>
  <li>客服审核</li>
  <li>原路退回</li>
</ol>

<!-- 定义列表：术语与解释 -->
<dl>
  <dt>下单时间</dt>
  <dd>2026-03-01 10:24</dd>
  <dt>订单状态</dt>
  <dd>已支付</dd>
</dl>
```

| 标签 | 语义 | 读屏播报 |
|---|---|---|
| `ul` | 无序列表 | 「列表，3 项」 |
| `ol` | 有序列表 | 「列表，3 项，第 1 项」 |
| `dl` | 术语-定义 | 「术语 下单时间，定义 2026-03-01」 |

表格用于二维数据，不用于布局：

```html
<table>
  <caption>共 3 件商品，合计 ¥1,280.00</caption>
  <thead>
    <tr>
      <th scope="col">商品</th>
      <th scope="col">数量</th>
      <th scope="col">金额</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <th scope="row">示例商品 A</th>
      <td>1</td>
      <td>¥680.00</td>
    </tr>
  </tbody>
</table>
```

`caption` 是表格的标题，读屏进入表格时会先念它。`scope="col"` 与 `scope="row"` 让读屏知道每个单元格属于哪一行、哪一列。没有 `scope`，读屏只能按顺序念数字，用户不知道「680」是金额还是数量。

边界：表格不要嵌套表格，也不要用表格做页面布局。布局用 Grid 或 Flex，表格只装数据。

## 三、表单与控件

表单是前端容易出可访问性问题的区域，也是原生能力最强的地方。多数问题不是「做不到」，是「用了 div 重写」。

### 3.1 form 的三个属性

```html
<form action="/orders/1001/refund" method="post" enctype="multipart/form-data">
  ...
</form>
```

| 属性 | 取值 | 作用 |
|---|---|---|
| `action` | URL | 提交地址 |
| `method` | `get` / `post` | 提交方式；有敏感数据或改数据用 post |
| `enctype` | `application/x-www-form-urlencoded` / `multipart/form-data` | 有文件上传时必须用后者 |

单页应用里通常阻止默认提交，用 `fetch` 发送。但 `action` 与 `method` 仍要写对：JS 失败时，表单还能降级提交。


### 3.2 input 类型

| 类型 | 用途 | 带来的原生行为 |
|---|---|---|
| `text` | 单行文本 | 无 |
| `email` | 邮箱 | 移动端邮箱键盘、格式校验 |
| `tel` | 电话 | 数字键盘 |
| `number` | 数字 | 步进器、`min`/`max`/`step` |
| `date` | 日期 | 日期选择器 |
| `password` | 密码 | 掩码、密码管理器识别 |
| `search` | 搜索 | 清除按钮 |
| `file` | 文件 | 文件选择、`accept` 过滤 |
| `checkbox` | 多选 | 原生勾选与键盘 |
| `radio` | 单选 | 同 `name` 互斥 |
| `hidden` | 隐藏字段 | 随表单提交 |

用 `type="email"` 比 `type="text"` 多出三件事：移动端键盘、浏览器格式校验、密码管理器识别。成本为零。

### 3.3 label 的两种写法

```html
<!-- 显式关联：for 指向 id -->
<label for="refund-amount">退款金额</label>
<input id="refund-amount" name="amount" type="number" min="0" step="0.01">

<!-- 隐式包裹：input 放在 label 内 -->
<label>
  退款金额
  <input name="amount" type="number" min="0" step="0.01">
</label>
```

两种都可以。显式关联更适合布局分离的场景；隐式包裹少写一个 id。无论哪种，`input` 必须有可访问名称，否则读屏只念「编辑框」。

占位符不是标签：

```html
<!-- 错：placeholder 当标签，输入后提示消失 -->
<input placeholder="退款金额">

<!-- 对：label 常驻 -->
<label for="amount">退款金额</label>
<input id="amount" placeholder="0.00">
```

### 3.4 分组与说明

```html
<fieldset>
  <legend>退款原因</legend>

  <label><input type="radio" name="reason" value="quality"> 质量问题</label>
  <label><input type="radio" name="reason" value="wrong"> 发错货</label>
  <label><input type="radio" name="reason" value="other"> 其他</label>
</fieldset>
```

`fieldset` 把一组控件框在一起，`legend` 给这组一个名字。读屏进入这一组时会先念「退款原因」，用户知道自己在选什么。

`aria-describedby` 用来关联说明文字：

```html
<label for="amount">退款金额</label>
<input id="amount" aria-describedby="amount-help" type="number">
<p id="amount-help">最多可退 ¥128.00，含运费。</p>
```

### 3.5 原生校验

```html
<form>
  <label for="email">邮箱</label>
  <input id="email" name="email" type="email" required autocomplete="email">

  <label for="amount">金额</label>
  <input id="amount" name="amount" type="number" min="0.01" max="128" step="0.01" required>

  <button type="submit">提交</button>
</form>
```

| 属性 | 作用 | 触发时机 |
|---|---|---|
| `required` | 必填 | 提交时 |
| `min` / `max` | 数值范围 | 提交时 |
| `pattern` | 正则 | 提交时 |
| `minlength` / `maxlength` | 长度 | 输入时限制 |
| `autocomplete` | 自动填充 | 浏览器识别字段 |

原生校验的提示文案由浏览器决定，样式不可控。需要统一文案时用 `setCustomValidity`，同时监听 `invalid` 与 `input` 两个事件：前者设置提示，后者清空，否则用户改对了还一直报错。

边界：原生校验只是第一道。它可被绕过，服务端必须再校验一次。前端校验的价值是即时反馈，不是安全。

## 四、可访问性

可访问性不是额外功能，是「键盘能用、读屏能懂、焦点看得见」。多数问题来自三个地方：用 div 重写控件、焦点丢失、ARIA 写错。

### 4.1 键盘可达

| 操作 | 期望行为 |
|---|---|
| Tab | 按 DOM 顺序移动焦点 |
| Shift + Tab | 反向移动 |
| Enter | 触发按钮、提交表单 |
| Space | 勾选复选框、按下按钮 |
| Esc | 关闭对话框、取消编辑 |
| 方向键 | 在单选组、菜单、标签页内移动 |

原生控件自带这些行为。自定义控件必须补齐：

```html
<!-- 自定义开关：需要 role、tabindex、键盘事件、aria-checked -->
<button
  type="button"
  role="switch"
  aria-checked="false"
  id="notify-switch">
  开启通知
</button>

<script>
  const el = document.querySelector('#notify-switch')
  el.addEventListener('click', () => {
    const next = el.getAttribute('aria-checked') !== 'true'
    el.setAttribute('aria-checked', String(next))
  })
</script>
```

用 `button` 做载体，Enter 与 Space 原生可用；再补 `role="switch"` 与 `aria-checked`，读屏才知道这是一个开关，以及当前是开还是关。

### 4.2 tabindex 的三个值

```html
<div tabindex="0">可聚焦，按 DOM 顺序</div>
<div tabindex="-1">可被 JS 聚焦，不进入 Tab 顺序</div>
<div tabindex="3">按数字顺序，慎用</div>
```

- `0`：加入自然 Tab 顺序，位置由 DOM 决定；
- `-1`：只能通过 `element.focus()` 聚焦，适合对话框、跳转落点；
- 正数：强制改变顺序，几乎总是造成混乱，不要用。

### 4.3 焦点管理

对话框打开时，焦点要进去；关闭时，要回到触发按钮。

```js
function openDialog(dialog, trigger) {
  dialog.showModal()
  dialog.querySelector('button').focus()
  dialog.addEventListener('close', () => trigger.focus(), { once: true })
}
```

`<dialog>` 元素原生处理焦点陷阱与 Esc 关闭。用 div 自建对话框，这些都要自己写，且很容易漏。

### 4.4 ARIA 的三条规则

| 规则 | 含义 |
|---|---|
| 能用原生元素就用原生 | `button` 优于 `div role="button"` |
| 不要改变原生语义 | `button role="heading"` 会让读屏混乱 |
| 所有 ARIA 属性都要有值且随状态更新 | `aria-expanded="false"` 打开后要改成 `true` |

常见对照：

| 组件 | 原生方案 | 需要 ARIA 时 |
|---|---|---|
| 按钮 | `<button>` | 无 |
| 开关 | `<input type="checkbox">` | `role="switch"` + `aria-checked` |
| 标签页 | 无 | `role="tablist"` / `tab` / `tabpanel` |
| 对话框 | `<dialog>` | `aria-modal` + `aria-labelledby` |
| 折叠面板 | `<details>` | `aria-expanded` + `aria-controls` |
| 进度 | `<progress>` | `role="progressbar"` + `aria-valuenow` |

边界：ARIA 写错比不写更糟。读屏会按错误的角色播报，用户得到的信息是错的。拿不准时，先用原生元素。

### 4.5 对比度与焦点可见

```css
/* 焦点环：不要直接 outline: none */
:focus-visible {
  outline: 2px solid #2563eb;
  outline-offset: 2px;
}

/* 文字对比度：正文 4.5:1，大字 3:1 */
.text-muted {
  color: #4b5563; /* 对白底约 7:1 */
}
```

`outline: none` 是最常见的可访问性错误。键盘用户失去位置感，等于不能操作。要美化焦点，用 `:focus-visible` 改样式，不要删掉。

## 五、案例实践

### 5.1 案例背景

一个 B 端订单管理 SaaS，订单详情页有 42 个字段、4 个分组、一个退款表单。旧版全部用 `div` 加 class 拼成，读屏无法定位，键盘要 Tab 四十多次才能到退款按钮。

目标：结构清晰、读屏可跳转、键盘可达、SEO 能读到关键信息。

### 5.2 案例实操

第一步，定结构。

```html
<body>
  <header>
    <nav aria-label="主导航">...</nav>
  </header>

  <main id="main">
    <h1>订单 #1001</h1>

    <section aria-labelledby="basic-title">
      <h2 id="basic-title">基本信息</h2>
      <dl>
        <dt>下单时间</dt><dd>2026-03-01 10:24</dd>
        <dt>订单状态</dt><dd>已支付</dd>
        <dt>客户</dt><dd>示例商贸有限公司</dd>
      </dl>
    </section>

    <section aria-labelledby="items-title">
      <h2 id="items-title">商品明细</h2>
      <table>
        <caption>共 3 件商品，合计 ¥1,280.00</caption>
        <thead>
          <tr><th scope="col">商品</th><th scope="col">数量</th><th scope="col">金额</th></tr>
        </thead>
        <tbody>...</tbody>
      </table>
    </section>

    <section aria-labelledby="refund-title">
      <h2 id="refund-title">退款</h2>
      <form action="/orders/1001/refund" method="post">
        <fieldset>
          <legend>退款原因</legend>
          <label><input type="radio" name="reason" value="quality"> 质量问题</label>
          <label><input type="radio" name="reason" value="wrong"> 发错货</label>
          <label><input type="radio" name="reason" value="other"> 其他</label>
        </fieldset>

        <label for="amount">退款金额</label>
        <input id="amount" name="amount" type="number" min="0.01" max="128" step="0.01" required aria-describedby="amount-help">
        <p id="amount-help">最多可退 ¥128.00，含运费。</p>

        <button type="submit">提交退款</button>
      </form>
    </section>
  </main>

  <footer>...</footer>
</body>
```

第二步，改三个地方。

| 改动 | 之前 | 之后 |
|---|---|---|
| 区域定位 | 全部 `div` | `header` / `main` / `section` + 标题 |
| 字段展示 | `div` 套 `span` | `dl` / `dt` / `dd`，读屏按「术语-定义」播报 |
| 退款表单 | `div` 加点击事件 | `form` + `fieldset` + `label` + 原生校验 |

第三步，验证。

```text
键盘      只用 Tab、Enter、Space 走完「打开退款、选原因、填金额、提交」
读屏      VoiceOver 与 NVDA 各走一遍，确认地标与标题能跳转
对比度    抽查正文、按钮、状态标签
移动端    真机确认数字键盘与日期选择器
```

### 5.3 案例结果

```text
键盘 Tab 次数      42 次 → 9 次（地标跳转 + 原生控件）
读屏可跳转区域     0 → 5 个地标 + 4 个标题
移动端输入         数字键盘未触发 → type=number 触发
表单校验           提交后统一报错 → 失焦即提示
```
