---
title: "JavaScript异步与网络请求"
category: "04-前端"
---

# JavaScript异步与网络请求

> 从事件循环的任务调度、Promise 的状态与组合，到 async/await 的串行并行、fetch 的超时重试与并发控制，说明异步代码从「能跑」到「可预期」的路径。
>
> 学完能写出时序确定、失败可降级、切换页面不漏请求的前端数据层。

## 一、事件循环

JavaScript 只有一个调用栈，同一时刻只执行一段代码。异步任务能「同时」推进，靠的是事件循环在栈空之后从队列里取下一个任务。所有关于 setTimeout 不准、Promise 先于定时器、页面卡顿的问题，都要回到这套调度规则上找原因。

### 1.1 调用栈与任务队列

调用栈执行同步代码。遇到定时器、网络回调、用户事件，浏览器把回调登记到任务队列，等栈清空再取。一次取任务、执行、清空微任务、渲染，构成一轮循环。

```mermaid
flowchart TD
  S["调用栈为空"] --> M{"微任务队列有任务"}
  M -->|"有"| M1["取出并执行一个微任务"]
  M1 --> M
  M -->|"无"| R{"需要渲染"}
  R -->|"是"| R1["样式 布局 绘制"]
  R -->|"否"| T
  R1 --> T{"宏任务队列有任务"}
  T -->|"有"| T1["取出一个宏任务执行"]
  T1 --> S
  T -->|"无"| W["等待新任务"]
  W --> S
  classDef blue fill:#eff6ff,stroke:#93c5fd,color:#1e3a8a;
  classDef green fill:#ecfdf5,stroke:#86efac,color:#166534;
  classDef amber fill:#fffbeb,stroke:#fcd34d,color:#92400e;
  classDef gray fill:#f8fafc,stroke:#cbd5e1,color:#334155;
  class S,W gray;
  class M,M1 green;
  class R,R1,T,T1 amber;
```

关键顺序：每执行完一个宏任务，微任务队列必须清空，清空过程中新产生的微任务也在同一轮处理完；之后才轮到渲染和下一个宏任务。

### 1.2 宏任务与微任务

| 类别 | 来源 | 执行时机 | 单轮数量 |
|---|---|---|---|
| 宏任务 | `setTimeout`、`setInterval`、`MessageChannel`、I/O、用户事件 | 每轮取一个 | 1 个 |
| 微任务 | `Promise.then`、`await` 后续、`queueMicrotask`、`MutationObserver` | 宏任务结束后全部清空 | 直到队列为空 |
| 渲染 | 样式计算、布局、绘制 | 微任务清空后，按帧率决定 | 每帧最多一次 |

`setTimeout(fn, 0)` 不是立即执行，只是把回调放进宏任务队列；最小延迟受浏览器限制，嵌套多层后会被钳制到 4ms 以上。

### 1.3 一次循环的顺序

```js
console.log('A')
setTimeout(() => console.log('B'), 0)
Promise.resolve().then(() => console.log('C'))
queueMicrotask(() => console.log('D'))
console.log('E')
```

```text
A
E
C
D
B
```

同步代码先跑完，输出 `A`、`E`；随后清空微任务，按入队顺序输出 `C`、`D`；最后取宏任务，输出 `B`。

`async` 函数里的 `await` 也是微任务切分点：

```js
async function task() {
  console.log('1 task 开始')
  await null
  console.log('2 await 之后')
}
console.log('0 同步')
task()
console.log('3 同步结束')
```

```text
0 同步
1 task 开始
3 同步结束
2 await 之后
```

`await null` 之后的代码被包进微任务，所以 `3 同步结束` 先于 `2 await 之后`。`await` 一个非 Promise 值也会暂停一次，不会同步穿透。

### 1.4 长任务与渲染时机

一个宏任务执行 200ms，期间样式、布局、输入响应全部停摆。事件循环不会打断正在执行的函数，只能等它返回。

```js
function block(ms) {
  const end = performance.now() + ms
  while (performance.now() < end) {}
}

document.querySelector('#filter').addEventListener('click', () => {
  block(200)
  console.log('筛选完成')
})
```

```text
筛选完成
```

这 200ms 内点击第二次按钮不会触发，滚动也停住。把大循环拆成小段，用 `setTimeout` 或 `requestAnimationFrame` 让出主线程，是唯一的办法。

| 让出方式 | 时机 | 适用 |
|---|---|---|
| `setTimeout(fn, 0)` | 下一个宏任务 | 分片计算，优先级低 |
| `requestAnimationFrame(fn)` | 下一帧渲染前 | 与动画、滚动同步 |
| `queueMicrotask(fn)` | 当前宏任务末尾 | 不渲染，只延后执行 |
| `scheduler.postTask` | 按优先级调度 | 需要区分用户可见与后台任务 |

边界：微任务清空前不会渲染。在微任务里递归排队，页面会一直不绘制，表现为整页假死。

## 二、Promise 与 async/await

Promise 是对「未来会有一个结果」的建模。它把回调从参数里拿出来，变成可以链式组合的值，错误也能沿链传播。`async` 与 `await` 是 Promise 的语法层封装：函数体按同步写法书写，暂停点编译成 `then` 的注册，返回值仍然是 Promise。这一章先看状态与组合，再看语法与调度。

### 2.1 Promise 状态与链式调用

| 状态 | 含义 | 可否再变 |
|---|---|---|
| `pending` | 进行中 | 可以变为另两种之一 |
| `fulfilled` | 成功，带一个值 | 不可再变 |
| `rejected` | 失败，带一个原因 | 不可再变 |

状态只能从 `pending` 迁移一次，之后锁定。`then` 注册的回调永远在当前同步代码结束后异步执行，即使 Promise 已经完成。

```js
const p = Promise.resolve(1)
p.then(v => console.log('then', v))
console.log('同步结束')
```

```text
同步结束
then 1
```

`then` 返回一个新的 Promise，值与它的回调返回值绑定：返回普通值时，新 Promise 以该值兑现；返回 Promise 时，新 Promise 跟随它的状态。

```mermaid
flowchart LR
  P0["Promise pending"] -->|"resolve 1001"| P1["fulfilled"]
  P1 --> T1["then 返回 order"]
  T1 --> P2["新 Promise fulfilled"]
  P2 --> T2["then 返回 items.length"]
  T2 --> P3["新 Promise fulfilled 3"]
  P3 --> T3["then 打印"]
  classDef blue fill:#eff6ff,stroke:#93c5fd,color:#1e3a8a;
  classDef green fill:#ecfdf5,stroke:#86efac,color:#166534;
  classDef gray fill:#f8fafc,stroke:#cbd5e1,color:#334155;
  class P0,P1 blue;
  class P2,P3,T1,T2,T3 green;
```

```js
fetch('/api/orders/1001')
  .then(res => {
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return res.json()
  })
  .then(order => order.items.length)
  .then(n => console.log('明细行数', n))
  .catch(err => console.error('加载失败', err.message))
  .finally(() => console.log('请求结束'))
```

```text
明细行数 3
请求结束
```

链上的每一步都返回新 Promise，`p === p.then()` 恒为 `false`。忘记 `return` 是链式调用最常见的断点：回调返回 `undefined`，下一个 `then` 收到的就是 `undefined`。

`then` 回调里抛出的异常、返回的 rejected Promise，都会让链跳到最近的 `catch`。中间的 `then` 被跳过。

```js
Promise.reject(new Error('库存不足'))
  .then(() => console.log('不会执行'))
  .catch(e => {
    console.log('捕获', e.message)
    return '已降级'
  })
  .then(v => console.log('继续', v))
```

```text
捕获 库存不足
继续 已降级
```

`catch` 返回普通值时，链恢复为 fulfilled 状态，后面的 `then` 照常执行。错误被吞掉还是继续抛出，取决于 `catch` 里是否 `throw`。

没有 `catch` 的 rejected Promise 会触发 `unhandledrejection`，在浏览器控制台留下未处理拒绝的提示；Node.js 进程默认直接退出。

### 2.2 组合器 all/allSettled/race/any

多个请求并行时，用组合器统一处理结果。

| 方法 | 成功条件 | 失败条件 | 返回值 |
|---|---|---|---|
| `Promise.all` | 全部兑现 | 任一拒绝，立即拒绝 | 结果数组，顺序与输入一致 |
| `Promise.allSettled` | 永不拒绝 | 无 | `{status, value}` 或 `{status, reason}` 数组 |
| `Promise.race` | 第一个敲定 | 第一个敲定 | 第一个结果或原因 |
| `Promise.any` | 任一兑现 | 全部拒绝 | 第一个兑现值，全败抛 `AggregateError` |

```js
const tasks = [
  Promise.resolve('订单'),
  Promise.reject(new Error('库存服务超时')),
  Promise.resolve('客户'),
]
const settled = await Promise.allSettled(tasks)
settled.forEach(s => console.log(s.status, s.status === 'fulfilled' ? s.value : s.reason.message))
```

```text
fulfilled 订单
rejected 库存服务超时
fulfilled 客户
```

首屏多个区块互相独立时用 `allSettled`，一个区块失败不影响其余；有强依赖、缺一个就不能渲染时用 `all`，让失败尽早暴露。

边界：`Promise.race` 常用于超时，但先完成的是拒绝还是兑现取决于输入顺序；输入数组为空时 `race` 永远 pending，`any` 直接抛 `AggregateError`。

### 2.3 async/await 语法与错误传播

`async` 函数总是返回 Promise。返回普通值会被包成 fulfilled，抛出异常会被包成 rejected。

```js
async function getOrder(id) {
  return { id, status: 'paid' }
}
console.log(getOrder(1) instanceof Promise)
getOrder(1).then(o => console.log(o.status))
```

```text
true
paid
```

`await` 后面可以跟任何值。跟 Promise 时等待敲定并取出值；跟普通值时包一层 `Promise.resolve`，同样暂停一次微任务。

```js
async function read() {
  const a = await 1
  const b = await Promise.resolve(2)
  console.log(a + b)
}
read()
```

```text
3
```

`await` 一个 rejected Promise 会在当前行抛出异常，用 `try/catch` 捕获，等价于 `then` 链末尾的 `catch`。

```js
async function loadOrder(id) {
  try {
    const res = await fetch(`/api/orders/${id}`)
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return await res.json()
  } catch (err) {
    console.error('订单加载失败', err.message)
    return null
  }
}
```

`catch` 里返回 `null`，调用方拿到的是 fulfilled 的 `null`，不是异常。是否把错误继续抛给上层，由调用方决定：页面级区块可以降级，提交类操作必须让错误冒到按钮上。

`try/catch` 只包住 `await` 所在的那一行。把 `try` 写在循环外面，第一次失败就会终止整个循环。

### 2.4 串行与并行

没有依赖关系的请求并行发，有依赖关系的按顺序发。串行执行三段 120ms 的请求约 360ms，并行约 120ms。

```js
const sleep = (ms) => new Promise(r => setTimeout(r, ms))
async function load(id) {
  await sleep(120)
  return { id }
}

// 串行
async function main() {
  const serial = []
  for (const id of [1, 2, 3]) serial.push(await load(id))

  // 并行
  const parallel = await Promise.all([1, 2, 3].map(load))
  console.log(serial.length, parallel.length)
}
main()
```

```text
3 3
```

| 写法 | 总耗时 | 失败影响 | 适用 |
|---|---|---|---|
| `for...of` + `await` | 各请求之和 | 首个失败即中断 | 后一步依赖前一步结果 |
| `Promise.all(map)` | 最慢的一个 | 任一失败整体失败 | 互不依赖，缺一不可 |
| `Promise.allSettled(map)` | 最慢的一个 | 单个失败不影响其余 | 区块独立渲染 |
| 受限并发 | 分批之和 | 按批处理 | 请求数超过浏览器连接上限 |

### 2.5 循环中的 await

`forEach` 的回调是普通函数，`await` 只暂停回调自身，`forEach` 不会等它。循环体是 `async` 函数时，`forEach` 立即返回。

```js
async function run() {
  const ids = [1, 2, 3]
  ids.forEach(async (id) => {
    await load(id)
    console.log('完成', id)
  })
  console.log('循环结束')
}
run()
```

```text
循环结束
完成 1
完成 2
完成 3
```

需要按顺序等，用 `for...of`；需要并行等，用 `Promise.all(ids.map(...))`。`map` 返回 Promise 数组，`forEach` 返回 `undefined`，这是两者在异步场景下的根本差别。

边界：`for...of` 里的 `await` 让整个函数保持挂起，捕获阶段与错误堆栈都完整；并行写法里每个 Promise 的错误需要单独 `catch`，否则 `all` 只给出第一个。

## 三、fetch 与请求封装

`fetch` 只负责发请求与拿响应，超时、重试、错误分类、取消都要自己加。直接在每个页面里写 `fetch`，错误处理会各写一套。

### 3.1 fetch 的失败判定

`fetch` 只在网络层失败时拒绝：断网、DNS 失败、CORS 拦截。服务端返回 404 或 500，Promise 仍然是 fulfilled。

```js
const res = await fetch('/api/orders/999')
console.log(res.status, res.ok)
```

```text
404 false
```

| 情况 | Promise 状态 | 判定方式 |
|---|---|---|
| 断网、DNS 失败 | rejected，`TypeError` | `catch` |
| 跨域被拦截 | rejected，`TypeError` | `catch` |
| 4xx | fulfilled | `res.ok === false` |
| 5xx | fulfilled | `res.ok === false` |
| 204 无内容 | fulfilled | `res.status === 204`，不调 `json()` |
| 响应体不是 JSON | fulfilled | `res.json()` 抛 `SyntaxError` |

`res.ok` 覆盖 200~299，业务错误码通常放在响应体里，需要再判断一层。

### 3.2 超时与取消

`AbortController` 是取消请求的标准手段，`AbortSignal.timeout(ms)` 是超时的简写。两者可以合并：外部取消与超时任一触发，请求都中止。

```js
class ApiError extends Error {
  constructor(message, { status, code, requestId, retryable } = {}) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.requestId = requestId
    this.retryable = retryable ?? (status >= 500 || status === 429)
  }
}

async function getJSON(url, { timeout = 8000, signal } = {}) {
  const timeoutSignal = AbortSignal.timeout(timeout)
  const merged = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal
  const res = await fetch(url, {
    signal: merged,
    headers: { Accept: 'application/json' },
  })
  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    throw new ApiError(body.message || `HTTP ${res.status}`, {
      status: res.status,
      code: body.code,
      requestId: res.headers.get('x-request-id'),
    })
  }
  return res.status === 204 ? null : res.json()
}
```

`AbortSignal.timeout` 与 `AbortSignal.any` 需要较新的浏览器；旧环境用 `AbortController` 加 `setTimeout(() => ac.abort(), ms)` 手动拼。

取消后 `fetch` 以 `DOMException` 拒绝，`name` 为 `AbortError`。业务代码通常把它当作正常流程忽略，不弹错误提示。

```js
try {
  const ac = new AbortController()
  await getJSON('/api/orders/1001', { signal: ac.signal })
} catch (err) {
  if (err.name === 'AbortError') return
  throw err
}
```

### 3.3 重试

重试只对「可能自愈」的失败有效：网络抖动、502/503/504、429 限流。参数错误、权限不足、资源不存在重试多少次都一样。

| 状态 | 是否重试 | 说明 |
|---|---|---|
| 网络错误 | 是 | 抖动与短暂断网 |
| 408 / 429 | 是 | 超时与限流，按 `Retry-After` 退避 |
| 500 / 502 / 503 / 504 | 是 | 服务端临时故障 |
| 400 / 422 | 否 | 请求本身有问题 |
| 401 / 403 | 否 | 需要重新登录或授权 |
| 404 / 409 | 否 | 资源不存在或状态冲突 |

```js
const canRetry = (err) =>
  err.name !== 'AbortError' &&
  (err instanceof ApiError ? err.retryable : err.name === 'TypeError')

async function withRetry(fn, { retries = 2, base = 300 } = {}) {
  for (let i = 0; ; i++) {
    try {
      return await fn()
    } catch (err) {
      if (i >= retries || !canRetry(err)) throw err
      const delay = base * Math.pow(2, i) + Math.random() * 100
      await new Promise(r => setTimeout(r, delay))
    }
  }
}
```

退避用指数加抖动，避免大量客户端在同一时刻重试把服务端再次压垮。非幂等的 POST 默认不重试，确需重试时由服务端支持幂等键。

### 3.4 统一错误对象

把 HTTP 状态、业务码、请求 ID 收进一个 `ApiError`，页面只判断 `code` 与 `status`，不再解析字符串。

```js
try {
  await getJSON('/api/orders/1001/refund', { signal })
} catch (err) {
  if (err instanceof ApiError && err.status === 409) {
    console.log('订单状态已变化', err.requestId)
  }
}
```

`requestId` 来自响应头，是排查线上问题的唯一凭据。错误对象里保留它，前端报错与后端日志才能对上。

边界：`fetch` 无法获取上传进度，需要进度时用 `XMLHttpRequest`；`fetch` 默认不带 Cookie，跨域请求要显式设置 `credentials: 'include'`，服务端同时返回 `Access-Control-Allow-Credentials`。

## 四、并发与竞态

用户操作比请求返回快。输入框每敲一个字符发一次请求，返回顺序与发出顺序不一致，页面就会显示旧结果。并发控制解决两件事：结果只认最后一次，同时在途的请求数量有上限。

### 4.1 竞态的产生

```js
let keyword = ''
input.addEventListener('input', async (e) => {
  keyword = e.target.value
  const list = await getJSON(`/api/orders?q=${encodeURIComponent(keyword)}`)
  render(list)
})
```

输入 `1001` 的过程中发出四次请求，若 `100` 的结果最后返回，列表显示的是 `100` 的数据，输入框里却是 `1001`。

### 4.2 最后一次请求生效

两种做法：给每次请求编号，回来时比对；或者取消上一次请求。

```js
let seq = 0
async function search(q, signal) {
  const mine = ++seq
  const list = await getJSON(`/api/orders?q=${encodeURIComponent(q)}`, { signal })
  if (mine !== seq) return
  render(list)
}

let ac = null
input.addEventListener('input', (e) => {
  ac?.abort()
  ac = new AbortController()
  search(e.target.value, ac.signal).catch(err => {
    if (err.name !== 'AbortError') console.error(err)
  })
})
```

| 方案 | 带宽 | 服务端压力 | 实现成本 | 适用 |
|---|---|---|---|---|
| 序号比对 | 不省，请求照发 | 高 | 低 | 请求很轻、无法取消 |
| `AbortController` | 省，在途请求被中止 | 低 | 中 | 搜索、切换标签页 |
| 防抖 + 取消 | 省，且减少请求数 | 最低 | 中 | 输入联想 |

### 4.3 并发上限

浏览器对同域 HTTP/1.1 连接数有上限，一次发几十个请求会排队；服务端也可能限流。用固定数量的 worker 消费任务队列，把并发压在 4~6 个。

```js
async function pool(tasks, limit = 4) {
  const results = new Array(tasks.length)
  let cursor = 0
  async function worker() {
    while (cursor < tasks.length) {
      const i = cursor++
      results[i] = await tasks[i]()
    }
  }
  const size = Math.min(limit, tasks.length)
  await Promise.all(Array.from({ length: size }, worker))
  return results
}

const ids = Array.from({ length: 12 }, (_, i) => i + 1)
const list = await pool(ids.map(id => () => getJSON(`/api/orders/${id}`)), 4)
console.log(list.length)
```

```text
12
```

`cursor++` 在同一事件循环内是同步的，多个 worker 不会拿到同一个下标。结果按任务下标写回，顺序与输入一致，与完成顺序无关。

### 4.4 边界

取消只影响客户端：请求已经到达服务端时，服务端仍会执行完。写操作取消后状态可能已经改变，页面需要重新拉取确认。

`AbortError` 必须与真实错误分开处理，否则每次切换页面都会弹一次「网络异常」。重试逻辑里遇到 `AbortError` 应立即退出，不能重发。

批量接口优先：12 个订单详情可以用一个 `ids=1,2,...` 的批量接口替代 12 次请求，并发控制只是退路。

## 五、案例实践

### 5.1 案例背景

一个 B 端订单管理 SaaS，付费客户 620 家，客单价 3.87 万元/年（示例）。订单详情页首屏要展示五块数据：订单主信息、商品明细、客户信息、退款记录、审批流。

旧实现按顺序 `await` 五个接口，任一失败整页空白；切到别的标签页再切回来，旧请求仍在跑，返回后覆盖新页面的数据；弱网下没有超时，转圈超过 30 秒。

目标：有依赖的串行、无依赖的并行、单块失败局部降级、离开页面即取消。

### 5.2 案例实操

第一步，拆依赖。五块数据里，客户信息要用主单返回的 `customerId`，审批流要用主单的金额判断档位，其余三块只依赖订单 ID。

| 数据块 | 接口 | 依赖 | 失败后的展示 |
|---|---|---|---|
| 订单主信息 | `GET /orders/:id` | 无 | 整页错误页 |
| 商品明细 | `GET /orders/:id/items` | 订单 ID | 空表格 + 重试按钮 |
| 客户信息 | `GET /customers/:customerId` | 主单的 `customerId` | 客户栏显示「加载失败」 |
| 退款记录 | `GET /orders/:id/refunds` | 订单 ID | 空列表 |
| 审批流 | `GET /orders/:id/approval` | 主单的金额 | 折叠，不阻塞首屏 |

请求分成两段：主单先发，拿到结果后其余四块并行。

```mermaid
flowchart LR
  S["进入订单详情"] --> O["GET /orders/1001"]
  O --> I["GET /orders/1001/items"]
  O --> C["GET /customers/C-88"]
  O --> R["GET /orders/1001/refunds"]
  O --> A["GET /orders/1001/approval"]
  I --> V["渲染 明细区块"]
  C --> V2["渲染 客户区块"]
  R --> V3["渲染 退款区块"]
  A --> V4["渲染 审批区块"]
  classDef blue fill:#eff6ff,stroke:#93c5fd,color:#1e3a8a;
  classDef green fill:#ecfdf5,stroke:#86efac,color:#166534;
  classDef amber fill:#fffbeb,stroke:#fcd34d,color:#92400e;
  classDef gray fill:#f8fafc,stroke:#cbd5e1,color:#334155;
  class S gray;
  class O amber;
  class I,C,R,A blue;
  class V,V2,V3,V4 green;
```

第二步，落地为结果提取、聚合、挂载三层。

```js
const pick = (result, fallback) =>
  result.status === 'fulfilled' ? result.value : fallback

async function loadOrderPage(id, { signal } = {}) {
  const order = await getJSON(`/api/orders/${id}`, { signal })

  const settled = await Promise.allSettled([
    getJSON(`/api/orders/${id}/items`, { signal }),
    getJSON(`/api/customers/${order.customerId}`, { signal }),
    getJSON(`/api/orders/${id}/refunds`, { signal }),
    getJSON(`/api/orders/${id}/approval`, { signal }),
  ])

  return {
    order,
    items: pick(settled[0], []),
    customer: pick(settled[1], null),
    refunds: pick(settled[2], []),
    approval: pick(settled[3], null),
    failed: settled.filter(s => s.status === 'rejected').length,
  }
}

let pageAc = null

async function mountOrderPage(id) {
  pageAc?.abort()
  pageAc = new AbortController()
  const { signal } = pageAc
  const data = await loadOrderPage(id, { signal })
  if (signal.aborted) return data.failed
  renderPage(data)
  return data.failed
}

window.addEventListener('beforeunload', () => pageAc?.abort())
```

主单用 `await`，失败直接抛出，由页面显示错误页；其余四块用 `allSettled`，失败的位置给默认值，`failed` 计数决定是否显示「部分加载失败」。

第三步，按四条路径验证。

```text
时序     主单返回时间戳早于四个子请求的发出时间
降级     断开退款接口，页面其余四块正常渲染，退款区块显示重试
取消     切换客户再切回原订单，旧请求状态为 canceled，无旧数据覆盖
超时     代理延迟 10s，8s 时请求中止并提示，不进入无限转圈
```

### 5.3 案例结果

```text
五个请求总耗时      串行 1240ms → 两段式并行 420ms
首屏可交互          2.1s → 1.3s
失败表现            任一失败整页空白 → 单块降级，其余正常
切换标签页          6 次切换触发 18 次请求 → 取消后 6 次
弱网超时            无上限，转圈 30s 以上 → 8s 中断并可重试
首屏并发峰值        5 个同时发出 → 主单先行，其余 4 个并行
错误提示            五个区块各弹一次 → 汇总为 1 条，可定位到区块
（示例数据）
```
