---
title: "DOM编程与事件模型"
category: "04-前端"
---

# DOM编程与事件模型

> 从 DOM 树的节点类型、遍历与插入，到选择器查询、批量渲染，再到事件流的三个阶段与事件委托，说明脚本操作页面的完整链路。
>
> 学完能写出查询精准、渲染成批、一个监听器覆盖全部动态行的列表代码。

## 一、DOM 树与节点

浏览器把 HTML 字节流解码、分词、建树，得到一棵由节点组成的文档树。脚本对页面的每一处修改，都是对这棵树做增删改；树变化之后，样式计算、布局、绘制依次重跑。节点的类型与关系，是后面所有操作的前提。

### 1.1 节点类型

树上不只有标签。标签之间的换行与缩进是文本节点，注释是注释节点，整棵树挂在一个文档节点下面。`nodeType` 是区分它们的第一字段。

| nodeType | 常量 | 典型来源 | 常见用途 |
|---|---|---|---|
| 1 | `ELEMENT_NODE` | `<tr>`、`<td>`、`<button>` | 改属性、改样式、挂事件 |
| 3 | `TEXT_NODE` | 标签之间的文字与空白 | 读写纯文本 |
| 8 | `COMMENT_NODE` | `<!-- 备注 -->` | 极少由脚本操作 |
| 9 | `DOCUMENT_NODE` | `document` | 查询与创建的入口 |
| 11 | `DOCUMENT_FRAGMENT_NODE` | `document.createDocumentFragment()` | 批量插入的临时容器 |

```html
<ul id="orders">
  <li data-id="1001">订单 1001</li>
</ul>
```

```js
const ul = document.querySelector('#orders')
console.log(ul.nodeType)             // 1
console.log(ul.childNodes.length)    // 3
console.log(ul.children.length)      // 1
console.log(ul.firstChild.nodeType)  // 3
```

```text
1
3
1
3
```

`childNodes` 是 3，因为 `<ul>` 与 `<li>` 之间的换行、缩进各算一个文本节点；`children` 只数元素，所以是 1。按 `childNodes` 的下标取子元素，遇到格式化过的 HTML 就会错位。

### 1.2 树上的遍历

节点之间的关系只有三种：父子、兄弟、祖先。遍历 API 按「含文本」与「只含元素」分成两套。

| 属性 | 返回 | 是否含文本节点 |
|---|---|---|
| `parentNode` / `parentElement` | 父节点 | 前者可能是 `document` |
| `childNodes` | `NodeList` | 含文本与注释 |
| `children` | `HTMLCollection` | 只含元素 |
| `firstElementChild` / `lastElementChild` | 元素 | 只含元素 |
| `nextElementSibling` / `previousElementSibling` | 元素 | 只含元素 |
| `closest(sel)` | 最近的祖先元素 | 含自身 |

```js
const rows = document.querySelectorAll('#orders tbody tr')
const ids = []
for (const row of rows) {
  ids.push(row.dataset.id)
}
console.log(ids.join(','))
```

```text
1001,1002,1003
```

`rows` 是 `NodeList`，可以直接 `for...of`。`dataset.id` 读的是 `data-id` 属性，命名转换规则是连字符转驼峰：`data-order-status` 对应 `dataset.orderStatus`。

### 1.3 创建与插入

创建元素只有一条正路：`createElement` 建节点，设好属性与内容，再挂到树上。插入位置有四个，由 `insertAdjacentHTML` 的方位词命名。

| 方法 | 插入位置 | 返回值 |
|---|---|---|
| `parent.append(node)` | 父节点末尾 | `undefined` |
| `parent.prepend(node)` | 父节点开头 | `undefined` |
| `ref.before(node)` | 参照节点之前 | `undefined` |
| `ref.after(node)` | 参照节点之后 | `undefined` |
| `parent.insertBefore(node, ref)` | 参照节点之前 | 被插入的节点 |
| `el.insertAdjacentHTML(pos, html)` | 四个方位之一 | `undefined` |
| `node.replaceWith(newNode)` | 替换自身 | `undefined` |

```js
const tbody = document.querySelector('#orders tbody')
const tr = document.createElement('tr')
tr.dataset.id = '1004'
tr.innerHTML = '<td>1004</td><td>示例商贸</td><td>待发货</td>'
tbody.append(tr)
console.log(tbody.children.length)
```

```text
4
```

`append` 与 `appendChild` 的差别在参数：前者接受多个节点与字符串，后者只接受一个节点并返回它。新代码用 `append` 更省事。

### 1.4 删除、移动与克隆

`append` 一个已经在树上的节点，效果是移动，不是复制。原位置会自动摘除，节点引用保持不变。

```js
const archived = document.querySelector('#archived tbody')
const row = document.querySelector('#orders tbody tr[data-id="1003"]')
archived.append(row)
console.log(document.querySelectorAll('#orders tbody tr[data-id="1003"]').length)
console.log(row.closest('table').id)
```

```text
0
archived
```

删除用 `remove()`，不需要先找父节点。克隆用 `cloneNode(true)`，深拷贝子节点；`cloneNode(false)` 只复制元素本身。

```js
const first = document.querySelector('#orders tbody tr')
const copy = first.cloneNode(true)
copy.dataset.id = '1005'
document.querySelector('#orders tbody').append(copy)
console.log(document.querySelectorAll('#orders tbody tr').length)
```

```text
4
```

这棵树的形状决定了操作范围：

```mermaid
flowchart TD
  D["document"] --> H["html"]
  H --> HEAD["head"]
  H --> B["body"]
  B --> T["table#orders"]
  T --> TH["thead"]
  T --> TB["tbody#orders-body"]
  TB --> R1["tr data-id=1001"]
  TB --> R2["tr data-id=1002"]
  R1 --> C1["td 复选框"]
  R1 --> C2["td 订单号"]
  R1 --> C3["td 操作按钮"]
  C3 --> BTN["button data-action=refund"]
  classDef blue fill:#eff6ff,stroke:#93c5fd,color:#1e3a8a;
  classDef green fill:#ecfdf5,stroke:#86efac,color:#166534;
  classDef amber fill:#fffbeb,stroke:#fcd34d,color:#92400e;
  classDef gray fill:#f8fafc,stroke:#cbd5e1,color:#334155;
  class D,T amber;
  class TB,R1,R2 green;
  class C1,C2,C3,BTN blue;
  class TH,H,B,HEAD gray;
```

边界：`cloneNode(true)` 复制属性与子节点，不复制用 `addEventListener` 挂上的监听器，也不复制输入框里当前的输入值。用 `innerHTML` 重写容器，容器内原有的节点引用全部失效，挂在旧节点上的监听器一并消失。表单控件的当前值要用 `value` 属性单独同步。

## 二、选择与操作

选择器的写法与 CSS 完全一致，区别只在返回值：`querySelector` 给第一个匹配的元素或 `null`，`querySelectorAll` 给全部匹配的静态集合。选择写得准，后面的读写就少一半。

### 2.1 静态集合与实时集合

`getElementsByClassName` 系列返回的是实时集合，DOM 一变，集合长度跟着变；`querySelectorAll` 返回的是静态快照，取到那一刻的内容就固定了。

| API | 返回类型 | 是否实时 | 能否 `forEach` |
|---|---|---|---|
| `getElementById` | `Element` 或 `null` | 不适用 | 不适用 |
| `getElementsByClassName` | `HTMLCollection` | 实时 | 否 |
| `getElementsByTagName` | `HTMLCollection` | 实时 | 否 |
| `querySelector` | `Element` 或 `null` | 不适用 | 不适用 |
| `querySelectorAll` | `NodeList` | 静态 | 是 |

```js
const live = document.getElementsByClassName('row')
const snapshot = document.querySelectorAll('.row')
const tbody = document.querySelector('#orders tbody')

const extra = document.createElement('tr')
extra.className = 'row'
tbody.append(extra)

console.log(live.length)      // 5
console.log(snapshot.length)  // 4
```

```text
5
4
```

在循环里一边遍历实时集合一边增删节点，长度会变，循环条件随之漂移。需要遍历时先转成数组：`[...live]` 或 `Array.from(live)`。

### 2.2 matches 与 closest

`matches(sel)` 判断单个元素是否匹配；`closest(sel)` 从自身向上找最近的匹配祖先。两个方法都不返回集合，适合在事件处理里定位「点到了哪一行」。

```js
const cell = document.querySelector('#orders tbody tr td:nth-child(2)')
console.log(cell.matches('td'))        // true
console.log(cell.closest('tr').dataset.id) // 1001
console.log(cell.closest('table').id)  // orders
```

`closest` 会包含自身，所以 `td.closest('td')` 返回它自己。找不到时返回 `null`，调用前要判空，否则读 `.dataset` 会抛错。

### 2.3 批量读取与批量修改

一次查询、一次筛选、一次写入，是批量操作的固定顺序。把「读」和「写」分开，浏览器只需要在最后统一算一次布局。

```js
const rows = [...document.querySelectorAll('#orders tbody tr')]
const unpaid = rows.filter(r => r.dataset.status === 'unpaid')
unpaid.forEach(r => r.classList.add('is-unpaid'))
console.log(unpaid.length, unpaid.map(r => r.dataset.id).join('|'))
```

```text
2
1002|1004
```

`NodeList` 的 `forEach` 只给值和下标，不给数组方法；先展开成数组，才有 `filter`、`map`、`reduce`。

### 2.4 innerHTML 与 DocumentFragment

`innerHTML` 一次解析整段 HTML，写起来短，代价是重新解析、重建节点，且拼进的字符串里如果带用户数据，就会变成注入口。

```js
// 数据来自接口，先转义再拼
const safe = (s) => String(s).replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]))
row.innerHTML = `<td>${safe(order.customerName)}</td>`
```

| 方式 | 解析开销 | XSS 风险 | 保留原有节点 | 适用场景 |
|---|---|---|---|---|
| `textContent` | 无 | 无 | 是 | 纯文本 |
| `innerHTML` | 有，整段重解析 | 有，需转义 | 否，全部重建 | 一次性渲染静态模板 |
| `createElement` + `append` | 无 | 无 | 是 | 逐行构建、需要留引用 |
| `DocumentFragment` | 无 | 无 | 是 | 批量插入几十上百个节点 |

`DocumentFragment` 是一个不在页面上的轻量容器。节点先挂进它，最后整个挂进文档，只触发一次插入。

```js
const frag = document.createDocumentFragment()
for (let i = 0; i < 200; i++) {
  const tr = document.createElement('tr')
  tr.dataset.id = String(2000 + i)
  tr.innerHTML = `<td>${2000 + i}</td><td>示例客户</td>`
  frag.append(tr)
}
document.querySelector('#orders tbody').append(frag)
console.log(document.querySelectorAll('#orders tbody tr').length)
```

```text
200
```

`frag` 被插入后自身变空，子节点全部转移到 `tbody`。这也是它只能使用一次的原因。

### 2.5 读写分离

浏览器对样式与布局的读取（`offsetHeight`、`getBoundingClientRect`、`getComputedStyle`）会强制把待处理的修改立刻结算，这个过程叫强制同步布局。在循环里读一次写一次，每一轮都触发一次完整布局。

| 读操作（会触发结算） | 写操作（只标脏） |
|---|---|
| `offsetWidth` / `offsetHeight` | `style.width` / `style.height` |
| `getBoundingClientRect()` | `classList.add` / `remove` |
| `getComputedStyle(el)` | `setAttribute` |
| `scrollWidth` / `scrollHeight` | `textContent` |

```js
// 反例：每轮读一次高度，写一次样式
for (const row of rows) {
  row.style.height = row.offsetHeight + 4 + 'px'
}

// 正例：先读完，再统一写
const heights = rows.map(r => r.offsetHeight)
rows.forEach((r, i) => { r.style.height = heights[i] + 4 + 'px' })
```

两段代码的结果一致，第二段只在写入结束后算一次布局。200 行的列表里，反例的布局次数是 200 次，正例是 1 次。

边界：`DocumentFragment` 减少的是插入次数，不减少解析与创建的开销；上千行的大列表还需要分页或虚拟滚动，DOM 节点总数本身就是成本。

## 三、事件流

浏览器里的一次点击，不是一个元素收到通知，而是一条从根到目标、再从目标回到根的路径。理解这条路径，才能决定监听器挂在哪一层、什么时候拦截。

### 3.1 三个阶段

事件从 `window` 出发向下传递，到达目标元素，再向上回到 `window`。三个阶段依次是捕获、目标、冒泡。

```mermaid
flowchart LR
  W["window"] --> DOC["document"]
  DOC --> TB["tbody 捕获"]
  TB --> TD["td 目标"]
  TD --> TB2["tbody 冒泡"]
  TB2 --> DOC2["document 冒泡"]
  DOC2 --> W2["window 冒泡"]
  classDef blue fill:#eff6ff,stroke:#93c5fd,color:#1e3a8a;
  classDef green fill:#ecfdf5,stroke:#86efac,color:#166534;
  classDef amber fill:#fffbeb,stroke:#fcd34d,color:#92400e;
  classDef gray fill:#f8fafc,stroke:#cbd5e1,color:#334155;
  class W,DOC,W2,DOC2 gray;
  class TB,TB2 blue;
  class TD amber;
```

```html
<div id="outer"><button id="inner">提交退款</button></div>
```

```js
const outer = document.querySelector('#outer')
const inner = document.querySelector('#inner')

outer.addEventListener('click', () => console.log('outer 捕获'), true)
outer.addEventListener('click', () => console.log('outer 冒泡'))
inner.addEventListener('click', () => console.log('inner 目标'))
```

```text
outer 捕获
inner 目标
outer 冒泡
```

`addEventListener` 的第三个参数是 `true` 或 `{ capture: true }` 时，监听器在捕获阶段触发，执行顺序在目标之前。目标元素上的监听器不分捕获与冒泡，按注册顺序执行。

### 3.2 监听器选项

第三个参数写成对象，能控制监听器的生命周期与行为。

| 选项 | 默认 | 作用 |
|---|---|---|
| `capture` | `false` | 在捕获阶段触发 |
| `once` | `false` | 触发一次后自动移除 |
| `passive` | `false` | 承诺不调用 `preventDefault`，滚动不被阻塞 |
| `signal` | 无 | 绑定 `AbortSignal`，`abort()` 时统一移除 |

```js
const ac = new AbortController()
const opts = { signal: ac.signal }

document.addEventListener('keydown', onKey, opts)
document.addEventListener('click', onClick, opts)
ac.abort()   // 一次移除上面两个
```

`signal` 适合组件销毁时批量清理。逐个 `removeEventListener` 要求函数引用与 `capture` 完全一致，匿名函数无法移除；用 `AbortController` 不必保存引用。

### 3.3 默认行为与传播

两个概念常常混在一起：默认行为是浏览器对事件的固有反应，传播是事件在树上的传递。

| 方法 | 阻止的对象 | 结果 |
|---|---|---|
| `preventDefault()` | 浏览器的默认动作 | 链接不跳转、表单不提交、复选框不勾选 |
| `stopPropagation()` | 事件继续向上冒泡 | 祖先的监听器收不到 |
| `stopImmediatePropagation()` | 同级后续监听器与向上冒泡 | 当前元素上的其他监听器也不执行 |

```js
document.querySelector('#refund-form').addEventListener('submit', (e) => {
  e.preventDefault()
  console.log('默认提交已拦截', e.defaultPrevented)
})
```

```text
默认提交已拦截 true
```

`stopPropagation` 只阻断传播，不阻断默认行为；`preventDefault` 只阻断默认行为，事件照样冒泡。两者互相独立，可以同时调用。

### 3.4 事件对象

事件对象里最常读的是目标与当前位置。`target` 是事件真正发生的元素，`currentTarget` 是当前执行监听器的元素。

| 属性 | 含义 | 委托中的用法 |
|---|---|---|
| `target` | 触发事件的元素 | 向上找行、找按钮 |
| `currentTarget` | 正在执行监听器的元素 | 通常是容器 |
| `defaultPrevented` | 是否已阻止默认行为 | 判断上游是否处理过 |
| `detail` | `CustomEvent` 携带的数据 | 自定义事件传参 |
| `key` | 键盘事件的按键名 | `Enter`、`Escape` |
| `shiftKey` / `ctrlKey` / `metaKey` | 修饰键状态 | 范围选择、多选 |

```js
document.querySelector('#orders').addEventListener('click', (e) => {
  console.log(e.target.tagName, e.currentTarget.id)
})
```

点击表格里的按钮，输出是 `BUTTON orders`。`target` 是按钮，`currentTarget` 是挂监听器的表格。

### 3.5 passive 与滚动

触摸与滚轮事件默认会等监听器执行完再决定是否滚动。监听器里如果调用了 `preventDefault`，滚动就被取消；浏览器无法预判，只能等。

```js
window.addEventListener('touchmove', onMove, { passive: true })
window.addEventListener('wheel', onWheel, { passive: true })
```

声明 `passive: true` 后，浏览器立刻开始滚动，不等监听器。代价是这类监听器里的 `preventDefault()` 无效，控制台给出警告。列表页的滚动监控适合用 `passive`，需要自己实现下拉刷新、阻止页面滚动的场景则不能声明。

边界：`scroll` 事件不冒泡，只在滚动元素自身上触发；`scrollend` 的兼容性弱于 `scroll`。滚动相关的逻辑挂在具体容器上，不要指望委托到 `document`。

## 四、事件委托

给每个按钮单独挂监听器，在静态页面里没问题；行是接口渲染出来的，每刷新一次就要重挂一遍，行数上千时监听器数量按行数乘以按钮数增长。事件委托把监听器收到共同的祖先上，用冒泡和目标判定解决这个问题。

### 4.1 原理

点击发生在最内层的元素上，事件沿祖先链向上冒泡。祖先上的一个监听器能收到所有后代的事件，再用 `closest` 判断来源，分发到对应的处理逻辑。

```mermaid
flowchart TD
  C["click 落在 button"] --> B["button 冒泡"]
  B --> TR["tr 冒泡"]
  TR --> TB["tbody 监听器 命中"]
  TB --> A{"closest data-action"}
  A -->|"refund"| R["打开退款弹窗"]
  A -->|"detail"| D["跳转订单详情"]
  A -->|"无匹配"| X["忽略"]
  classDef blue fill:#eff6ff,stroke:#93c5fd,color:#1e3a8a;
  classDef green fill:#ecfdf5,stroke:#86efac,color:#166534;
  classDef amber fill:#fffbeb,stroke:#fcd34d,color:#92400e;
  classDef gray fill:#f8fafc,stroke:#cbd5e1,color:#334155;
  class C,B,TR gray;
  class TB green;
  class A,R,D amber;
  class X gray;
```

### 4.2 表格行的委托

把动作写在 `data-action` 上，把行标识写在 `data-id` 上，一个监听器覆盖全部行，包括之后动态插入的行。

```html
<tbody id="orders-body">
  <tr data-id="1001">
    <td><input type="checkbox" data-role="pick"></td>
    <td>1001</td>
    <td><button data-action="refund">退款</button></td>
  </tr>
</tbody>
```

```js
const body = document.querySelector('#orders-body')

body.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-action]')
  if (!btn || !body.contains(btn)) return
  const id = btn.closest('tr').dataset.id
  console.log(btn.dataset.action, id)
})
```

```text
refund 1001
```

`body.contains(btn)` 是一道保险：`closest` 会向上越过 `tbody` 继续找，如果外层还有一个带 `data-action` 的元素，判定就会串到不该处理的地方。

### 4.3 不冒泡的事件

委托依赖冒泡，不冒泡的事件不能直接委托。

| 事件 | 是否冒泡 | 委托替代方案 |
|---|---|---|
| `click` / `input` / `change` | 是 | 直接委托 |
| `focus` / `blur` | 否 | 改用 `focusin` / `focusout` |
| `mouseenter` / `mouseleave` | 否 | 改用 `mouseover` / `mouseout`，或逐个绑定 |
| `scroll` | 否 | 挂在滚动容器本身，或用捕获阶段 |
| `load` / `error` | 否 | 用捕获阶段 `true`，资源事件在捕获时可收到 |
| `submit` | 是 | 委托到 `form` 的祖先 |

```js
// focus 不冒泡，用 focusin 代替
body.addEventListener('focusin', (e) => {
  const row = e.target.closest('tr')
  if (row) row.classList.add('is-editing')
})
```

### 4.4 自定义事件

组件之间需要解耦时，用 `CustomEvent` 在 DOM 上报事件，数据放在 `detail` 里。

```js
const body = document.querySelector('#orders-body')

body.addEventListener('orders:change', (e) => {
  console.log('已选', e.detail.count, '单')
})

body.dispatchEvent(new CustomEvent('orders:change', {
  bubbles: true,
  detail: { count: 2 },
}))
```

```text
已选 2 单
```

`bubbles: true` 让事件能冒泡到外层容器，`composed: true` 才能穿过 Shadow DOM 边界。事件名带命名空间前缀，避免与原生事件重名。

### 4.5 代价与边界

委托不是无成本。每次点击都要在祖先链上做一次 `closest` 判定，判定逻辑集中在同一个函数里，错了会影响所有行。

| 维度 | 逐项绑定 | 事件委托 |
|---|---|---|
| 监听器数量 | 行数 × 按钮数 | 容器数 |
| 动态行 | 每次渲染后重挂 | 自动覆盖 |
| 内存 | 高，节点删除后需手动解绑 | 低 |
| 判定成本 | 无 | 每次事件一次 `closest` |
| 调试 | 直接定位到按钮 | 需要看 `target` 与 `data-*` |
| 风险 | 漏解绑导致泄漏 | 上游 `stopPropagation` 会让委托失效 |

边界：后代元素调用 `stopPropagation` 会截断冒泡，委托收不到事件；这类组件改用捕获阶段监听，或在组件内部主动派发自定义事件。`<a>`、`<button>` 的原生行为与委托无冲突，`preventDefault` 可以在委托里统一处理。

## 五、案例实践

### 5.1 案例背景

一个 B 端订单管理 SaaS，付费客户 620 家，客单价 3.87 万元/年（示例）。订单列表页每页 200 行，每行有复选框与 6 个操作按钮，另有全选、批量退款、批量导出三个工具栏动作。

旧实现给每个按钮单独挂监听器，一行 7 个，一页 1400 个；行由接口渲染，每次翻页、筛选都要重新绑定。全选只改了当前可见复选框，没有半选状态；批量退款逐单发请求，200 单就是 200 次。

目标：动态行可用、选中态三态正确、批量动作一次提交、监听器数量与行数无关。

### 5.2 案例实操

第一步，把动作写进结构。

```html
<table id="orders">
  <thead>
    <tr>
      <th><input id="pick-all" type="checkbox" aria-label="全选本页"></th>
      <th>订单号</th><th>客户</th><th>金额</th><th>状态</th><th>操作</th>
    </tr>
  </thead>
  <tbody id="orders-body">
    <tr data-id="1001" data-status="paid">
      <td><input type="checkbox" data-role="pick" aria-label="选择订单 1001"></td>
      <td>1001</td><td>示例商贸</td><td>¥1,280.00</td><td>已支付</td>
      <td>
        <button data-action="refund">退款</button>
        <button data-action="detail">详情</button>
      </td>
    </tr>
  </tbody>
</table>

<div class="toolbar">
  <span id="picked-count">已选 0 单</span>
  <button id="bulk-refund" disabled>批量退款</button>
</div>
```

第二步，一个容器挂两个监听器，状态由一个函数统一计算。

```js
const body = document.querySelector('#orders-body')
const pickAll = document.querySelector('#pick-all')
const countEl = document.querySelector('#picked-count')
const bulkBtn = document.querySelector('#bulk-refund')

const rows = () => [...body.querySelectorAll('tr')]
const boxes = () => [...body.querySelectorAll('[data-role="pick"]')]
const picked = () => rows().filter(tr => tr.querySelector('[data-role="pick"]').checked)

function syncState() {
  const total = rows().length
  const n = picked().length
  countEl.textContent = `已选 ${n} 单`
  bulkBtn.disabled = n === 0
  pickAll.checked = n > 0 && n === total
  pickAll.indeterminate = n > 0 && n < total
}

let lastIndex = -1

body.addEventListener('click', (e) => {
  const box = e.target.closest('[data-role="pick"]')
  if (box) {
    const all = boxes()
    const index = all.indexOf(box)
    if (e.shiftKey && lastIndex >= 0) {
      const [a, b] = [lastIndex, index].sort((x, y) => x - y)
      for (let i = a; i <= b; i++) all[i].checked = box.checked
    }
    lastIndex = index
    syncState()
    return
  }

  const btn = e.target.closest('[data-action]')
  if (!btn) return
  const id = btn.closest('tr').dataset.id
  if (btn.dataset.action === 'refund') {
    body.dispatchEvent(new CustomEvent('orders:refund', {
      bubbles: true,
      detail: { ids: [id] },
    }))
  }
})

pickAll.addEventListener('change', () => {
  const on = pickAll.checked
  boxes().forEach(b => { b.checked = on })
  lastIndex = -1
  syncState()
})

bulkBtn.addEventListener('click', () => {
  const ids = picked().map(tr => tr.dataset.id)
  body.dispatchEvent(new CustomEvent('orders:refund', {
    bubbles: true,
    detail: { ids },
  }))
  console.log('提交批量退款', ids.length, '单')
})

document.addEventListener('orders:refund', (e) => {
  console.log('收到退款请求', e.detail.ids.join(','))
})
```

选中 3 行后点击批量退款：

```text
已选 3 单
提交批量退款 3 单
收到退款请求 1001,1002,1005
```

`lastIndex` 只记录上一次点击的复选框位置，Shift 点击时按区间批量置位。`indeterminate` 是复选框的原生半选状态，只能由脚本设置，HTML 属性里没有对应写法。

第三步，按四条路径验证。

```text
结构     200 行 × 7 个按钮，DOM 里只挂 4 个监听器（body click、pick-all change、bulk click、document orders:refund）
三态     0 选中 / 部分选中 / 全选，三态与计数同步
范围     Shift + 点击，一次选中 12 行
动态行   接口追加 20 行后直接可点，无需重挂
```

### 5.3 案例结果

```text
监听器数量        1400 个 → 4 个
全选三态          未实现 → 全选 / 半选 / 未选 与计数同步
范围选择          无 → Shift 点击一次选中 12 行
批量退款请求      逐单 200 次 → 1 次，payload 携带 200 个订单号
勾选到计数刷新    46ms → 3ms
动态行            新行需重新绑定 → 委托自动覆盖
键盘进入操作区    Tab 7 次 → 2 次
（示例数据）
```
