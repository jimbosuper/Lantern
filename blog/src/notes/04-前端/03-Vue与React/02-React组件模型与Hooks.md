---
title: "React组件模型与Hooks"
category: "04-前端"
---

# React组件模型与Hooks

> React 把界面描述成状态的函数，用协调算法把描述落到 DOM。这篇从渲染模型、JSX、状态与 Hooks 讲到组件通信，最后落到订单详情页的数据加载与编辑，说明状态放在哪、副作用何时执行、重渲染由什么触发。
>
> 学完能把一个页面拆成组件树，判断状态该放在哪一层，并用 Hooks 控制副作用与重渲染。

## 一、React 的定位

React 的核心命题是 UI = f(state)。给定同一份状态，组件函数返回同一棵元素树；状态变化，函数重新执行，React 把新旧两棵树的差异落到 DOM。

这个模型把「怎么改」换成了「是什么」。开发者维护状态，运行时维护状态与界面之间的一致性。组件是函数，输入是 props 与 state，输出是元素树。

### 1.1 声明式渲染

命令式代码自己找节点、改文本、记录上一次的值，三处同步漏掉一处，界面就与数据分叉。

```jsx
// 命令式：手动同步三个位置
function markPaid(order) {
  const badge = document.querySelector(`#order-${order.id} .status`)
  badge.textContent = '已支付'
  badge.className = 'badge badge-green'
  document.querySelector(`#order-${order.id} .pay-btn`).disabled = true
}
```

```jsx
// 声明式：状态推导输出
function OrderRow({ order }) {
  const paid = order.status === 'paid'
  return (
    <tr id={`order-${order.id}`}>
      <td>{order.no}</td>
      <td>
        <span className={paid ? 'badge badge-green' : 'badge'}>
          {paid ? '已支付' : '待支付'}
        </span>
      </td>
      <td>
        <button disabled={paid}>收款</button>
      </td>
    </tr>
  )
}
```

两段代码处理同一个场景，差异在责任划分。

| 维度 | 命令式 | 声明式 |
|---|---|---|
| 关注点 | 每一步怎么改 | 最终长什么样 |
| 状态副本 | 散落在 DOM 与变量里 | 单一来源 |
| 出错来源 | 漏改某一处 | 状态建模错误 |
| 调试方式 | 断点跟 DOM 操作 | 打印状态与元素树 |
| 复用 | 逻辑与节点绑定 | 函数可组合 |

声明式不消灭命令式。焦点、滚动位置、Canvas 绘制仍然要直接操作 DOM，用 ref 承接。区别在于这类操作被收敛到少数几个出口，而不是散落在业务逻辑里。

### 1.2 协调

每次渲染产出一棵新的元素树。React 拿它与上一棵比较，得到最小变更集，这个过程叫协调（reconciliation）。

| 变化 | React 的处理 |
|---|---|
| 元素类型不同 | 卸载整棵子树，重建 |
| 类型相同 | 保留 DOM 节点，只更新变化的属性 |
| 列表项 | 按 key 匹配，key 相同则复用 |
| 文本节点 | 直接改 nodeValue |
| 组件返回值从 null 变为元素 | 挂载 |

一次更新的完整路径：

```mermaid
flowchart LR
  A["setState 调用"] --> B["调度 按优先级入队"]
  B --> C["render 阶段 执行组件函数"]
  C --> D["reconcile 新旧元素树比对"]
  D --> E["commit 阶段 写 DOM"]
  E --> F["浏览器绘制"]
  E --> G["执行 effect"]
  classDef blue fill:#eff6ff,stroke:#93c5fd,color:#1e3a8a;
  classDef green fill:#ecfdf5,stroke:#86efac,color:#166534;
  classDef amber fill:#fffbeb,stroke:#fcd34d,color:#92400e;
  classDef gray fill:#f8fafc,stroke:#cbd5e1,color:#334155;
  class A,B amber;
  class C,D blue;
  class E green;
  class F,G gray;
```

渲染次数可以用一行日志观察：

```jsx
function Counter() {
  const [count, setCount] = useState(0)
  console.log('render', count)
  return <button onClick={() => setCount(count + 1)}>计数 {count}</button>
}
```

预期输出（点击三次）：

```text
render 0
render 1
render 2
render 3
```

每次点击都完整执行一次组件函数。函数体里的局部变量在每次渲染中都是新的，闭包捕获的是当次渲染的快照，这一点决定了后面对 Hooks 的理解方式。

### 1.3 Fiber

Fiber 是 React 16 引入的工作单元模型。每个组件实例对应一个 Fiber 节点，节点之间用 child、sibling、return 三个指针连成树，遍历可以暂停与恢复。

| 字段 | 作用 |
|---|---|
| `type` | 元素类型或组件函数 |
| `key` | 列表匹配标识 |
| `memoizedState` | 该节点的 state 与 Hook 链表 |
| `memoizedProps` / `pendingProps` | 上一次与本次的 props |
| `flags` | 副作用标记，如插入、更新、删除 |
| `lanes` | 本次更新的优先级 |
| `child` / `sibling` / `return` | 树结构指针 |

有了可中断的遍历，React 才能按优先级安排工作。点击、输入这类离散事件必须立刻响应，滚动、请求回包可以延后或合并。

- 离散事件：点击、键盘输入、拖拽，同步处理；
- 连续事件：滚动、鼠标移动，可合并到下一帧；
- 默认优先级：数据请求回包、定时器；
- 过渡更新：`startTransition` 包裹的更新，可被打断、可被丢弃；
- 空闲优先级：预渲染、离线缓存构建。

边界：协调不保证子组件不执行。父组件重渲染，未用 `memo` 包裹的子组件会跟着执行。React 没有 Vue 那样的细粒度依赖追踪，优化靠 `memo`、`useMemo` 与状态下沉。

### 1.4 渲染与提交

一次更新分两个阶段，两个阶段的约束完全不同。

| 阶段 | 做什么 | 可中断 | 可重复 |
|---|---|---|---|
| render | 执行组件函数、比对元素树 | 是 | 是 |
| commit | 写 DOM、执行 layout effect | 否 | 否 |
| passive effect | 执行 useEffect | 否 | 视依赖而定 |

由此得出两条纪律：render 阶段只做纯计算，不发请求、不改全局变量；副作用放到 effect 里，提交之后执行。

开发环境下 StrictMode 会故意重复执行 render 与 effect 一次，用来暴露不纯的代码。

```jsx
<StrictMode>
  <App />
</StrictMode>
```

预期输出（开发环境，挂载时）：

```text
render
render
effect mount
effect cleanup
effect mount
```

生产构建不重复。看到两次不代表缺陷，看到 cleanup 缺失才是问题。重复执行的前提是副作用可清理，订阅、定时器、请求都要在清理函数里撤销。

## 二、JSX 与渲染

JSX 不是模板语言，是函数调用的语法糖。编译器把它转成对 `jsx()` 的调用，运行时产出一个描述界面的普通对象。

### 2.1 JSX 是函数调用

```jsx
const el = <button className="primary" disabled>提交</button>
```

编译后（React 17 之后的新转换，自动引入 jsx 运行时）：

```js
import { jsx as _jsx } from 'react/jsx-runtime'
const el = _jsx('button', { className: 'primary', disabled: true, children: '提交' })
```

```js
console.log(el)
```

预期输出：

```text
{
  type: 'button',
  key: null,
  props: { className: 'primary', disabled: true, children: '提交' }
}
```

元素是不可变描述，不是 DOM 节点。创建元素只是对象分配，成本很低；真正花时间的是组件函数执行与 DOM 提交。这个区分解释了两件事：为什么可以在条件分支里随意创建元素，为什么元素对象不能直接修改。

JSX 与 HTML 的表面差异集中在一张表里。

| HTML | JSX | 原因 |
|---|---|---|
| `class` | `className` | class 是 JS 保留字 |
| `for` | `htmlFor` | 同上 |
| `onclick="fn()"` | `onClick={fn}` | 传函数而不是字符串 |
| `style="color:red"` | <span v-pre>`style={{ color: 'red' }}`</span> | 对象，驼峰属性 |
| 单标签可省略闭合 | 必须闭合 | JSX 是表达式 |
| `<!-- -->` | `{/* */}` | 表达式内注释 |

### 2.2 条件渲染

三种写法各有适用场景，选择依据是「不渲染时返回什么」。

```jsx
function RefundHint({ order }) {
  if (!order) return null

  return (
    <div>
      {order.refundable ? <RefundForm /> : <p>该订单不可退款</p>}
      {order.remark && <p className="remark">{order.remark}</p>}
      {order.items.length > 0 && <ItemList items={order.items} />}
    </div>
  )
}
```

| 写法 | 适用 | 陷阱 |
|---|---|---|
| 提前 return | 整个组件不渲染 | 后面的 Hook 不能有条件执行 |
| 三元 | 二选一 | 嵌套超过两层难读 |
| `&&` | 有值才渲染 | 左侧为 0 时会渲染出 0 |
| 显式比较 | 数值、字符串 | 无 |

`{count && <List />}` 在 count 为 0 时渲染出字符 0。原因是 JS 的 `&&` 返回左操作数，而 React 会把数字渲染成文本。写成 `{count > 0 && <List />}` 消除这个分支。

边界：条件渲染只能包住 JSX，不能包住 Hook。`if (loading) { const [x, setX] = useState() }` 会让 Hook 调用顺序错位，运行时报错。

### 2.3 列表与 key

列表用 map 生成，每项给一个 key。

```jsx
function OrderTable({ orders }) {
  return (
    <table>
      <tbody>
        {orders.map(order => (
          <OrderRow key={order.id} order={order} />
        ))}
      </tbody>
    </table>
  )
}
```

key 只在兄弟之间唯一即可，不需要全局唯一。key 不会作为 prop 传给组件，组件内读不到 `props.key`，需要 id 时显式再传一个属性。

```mermaid
flowchart LR
  A["旧列表 key 1001 1002 1003"] --> C["协调"]
  B["新列表 key 1002 1003 1004"] --> C
  C --> D["复用 1002 1003 的 DOM 与状态"]
  C --> E["卸载 1001"]
  C --> F["新建 1004"]
  classDef blue fill:#eff6ff,stroke:#93c5fd,color:#1e3a8a;
  classDef green fill:#ecfdf5,stroke:#86efac,color:#166534;
  classDef gray fill:#f8fafc,stroke:#cbd5e1,color:#334155;
  class A,B blue;
  class C gray;
  class D green;
  class E,F gray;
```

用下标做 key 的问题在列表重排时暴露：

```jsx
// 错：下标做 key，删除第一行后，第二行的输入框状态留在第一行
{orders.map((o, i) => <Row key={i} order={o} />)}

// 对：业务 id 做 key
{orders.map(o => <Row key={o.id} order={o} />)}
```

| key 来源 | 稳定性 | 适用 |
|---|---|---|
| 数据库 id | 高 | 默认选择 |
| 业务单号 | 高 | 无自增 id 时 |
| 下标 | 低 | 静态列表、不重排、无内部状态 |
| 随机数 | 无 | 永远不用，每次都重建 |
| 组合值 | 中 | 复合主键，如 `type-id` 拼接 |

key 相同但元素类型不同时，React 仍然会重建。key 只回答「同一位置是不是同一个东西」，不回答数据是否正确。

### 2.4 事件处理

React 事件用驼峰命名，值是函数。事件对象是合成事件，React 17 起统一挂在根容器上代理，而不是逐个元素绑定。

```jsx
function RefundForm({ orderId }) {
  const [amount, setAmount] = useState('')

  function handleSubmit(e) {
    e.preventDefault()
    if (!amount) return
    submitRefund(orderId, Number(amount))
  }

  return (
    <form onSubmit={handleSubmit}>
      <input value={amount} onChange={e => setAmount(e.target.value)} />
      <button type="submit">提交退款</button>
    </form>
  )
}
```

合成事件与原生事件的区别只有几处：命名是驼峰，值是函数而不是字符串，事件池在 React 17 之后移除，异步回调里可以直接读取事件对象。`onChange` 在 React 里对应原生 `input` 事件，每次输入都触发，不是原生 `change` 的失焦触发。

## 三、状态与 Hooks

Hooks 让函数组件拥有状态与副作用。规则只有一条：只在顶层调用，不在条件、循环、嵌套函数里调用。

### 3.1 useState 与渲染快照

每次渲染中的 state 是一个常量快照。setState 不改变当前这次渲染里的变量，它只排队一次新渲染。

```jsx
function Counter() {
  const [count, setCount] = useState(0)

  function handleClick() {
    setCount(count + 1)
    setCount(count + 1)
  }

  return <button onClick={handleClick}>计数 {count}</button>
}
```

预期输出（点击一次）：

```text
计数 1
```

两次调用读到的都是本次渲染的 count，值为 0，所以结果仍是 1。要基于上一次值累加，用更新函数：

```jsx
function handleClick() {
  setCount(c => c + 1)
  setCount(c => c + 1)
}
```

预期输出（点击一次）：

```text
计数 2
```

| 写法 | 读取的值 | 连续调用 | 适用 |
|---|---|---|---|
| `setCount(count + 1)` | 本次渲染的快照 | 后一次覆盖前一次 | 不依赖旧值 |
| `setCount(c => c + 1)` | 队列中的最新值 | 依次累加 | 依赖旧值 |

React 18 起自动批处理覆盖事件回调、Promise、setTimeout。一次交互里的多次 setState 合并为一次渲染，中间不会出现半更新状态。

边界：state 只在重新渲染后可见。`setCount(1); console.log(count)` 打印的仍是旧值。需要在更新后读值，用 effect 或在更新函数里计算。

### 3.2 useEffect

effect 在提交之后执行，依赖数组决定是否重新执行。取数、订阅、手动改 DOM 都放在这里。

```jsx
function OrderDetail({ orderId }) {
  const [order, setOrder] = useState(null)

  useEffect(() => {
    const controller = new AbortController()

    fetch(`/api/orders/${orderId}`, { signal: controller.signal })
      .then(res => res.json())
      .then(setOrder)
      .catch(err => {
        if (err.name !== 'AbortError') console.error(err)
      })

    return () => controller.abort()
  }, [orderId])

  if (!order) return <p>加载中</p>
  return <h1>订单 {order.no}</h1>
}
```

预期输出（orderId 从 1001 切到 1002）：

```text
effect: fetch /api/orders/1001
cleanup: abort /api/orders/1001
effect: fetch /api/orders/1002
```

| 依赖 | 执行时机 | 典型用途 |
|---|---|---|
| 不写 | 每次渲染后 | 几乎不用，容易死循环 |
| `[]` | 挂载后一次 | 一次性初始化、全局订阅 |
| `[a, b]` | 挂载后 + a 或 b 变化后 | 按参数取数、订阅某个 id |

清理函数在依赖变化前与卸载时执行。取消请求、清除定时器、解绑监听都放在这里，否则旧请求返回会覆盖新数据。

effect 里不能直接写 async 函数，返回值必须是清理函数。写成 `useEffect(async () => {...})` 会返回 Promise，React 无法调用。正确写法是在内部定义 async 函数并调用。

```jsx
useEffect(() => {
  let cancelled = false

  async function load() {
    const data = await fetchOrder(orderId)
    if (!cancelled) setOrder(data)
  }

  load()
  return () => { cancelled = true }
}, [orderId])
```

边界：effect 的依赖是引用比较。每次渲染新建的对象、数组、函数都会让 effect 重新执行，需要稳定引用时用 `useMemo` 或把值提到组件外。

### 3.3 useRef

ref 是一个带 current 属性的可变盒子，修改它不触发渲染。两类用途：拿 DOM 节点、存跨渲染的值。

```jsx
function SearchBox({ onSearch }) {
  const inputRef = useRef(null)
  const timerRef = useRef(null)

  function handleChange(e) {
    clearTimeout(timerRef.current)
    timerRef.current = setTimeout(() => onSearch(e.target.value), 300)
  }

  return (
    <>
      <input ref={inputRef} onChange={handleChange} placeholder="搜索订单号" />
      <button onClick={() => inputRef.current.focus()}>聚焦</button>
    </>
  )
}
```

预期行为：

```text
输入 3 个字符，300ms 内只触发一次 onSearch
点击「聚焦」，光标回到输入框
```

| 项 | useRef | useState |
|---|---|---|
| 修改是否触发渲染 | 否 | 是 |
| 渲染中能否读写 | 读可以，写应避免 | 正常 |
| 值的生命周期 | 整个组件生命周期 | 每次渲染一个快照 |
| 典型用途 | DOM、定时器、上一次值 | 界面数据 |

不要在 render 阶段写 `ref.current`。并发渲染下 render 可能被丢弃，写进去的值会与最终提交不一致。写入放在事件回调或 effect 里。

### 3.4 useMemo 与 useCallback

这两个 Hook 缓存计算结果与函数引用，用于切断不必要的重算与重渲染。

```jsx
function OrderList({ orders, keyword, onSelect }) {
  const visible = useMemo(
    () => orders.filter(o => o.no.includes(keyword)),
    [orders, keyword]
  )

  const handleSelect = useCallback(id => onSelect(id), [onSelect])

  return <List items={visible} onSelect={handleSelect} />
}
```

预期输出（父组件因无关状态重渲染 5 次，orders 与 keyword 未变）：

```text
filter 执行 1 次
List 重渲染 0 次
```

这段输出的前提是 `List` 由 `memo` 包裹，且 `onSelect` 的引用稳定。缓存不是免费的。每次渲染都要比对依赖，缓存本身占内存。依赖里有对象字面量、内联函数时，缓存每次失效，收益为零。

| 手段 | 缓存对象 | 何时有效 |
|---|---|---|
| `React.memo` | 组件渲染结果 | props 浅比较相等 |
| `useMemo` | 计算值 | 依赖引用不变 |
| `useCallback` | 函数引用 | 依赖引用不变 |

边界：不要给每个函数都套 `useCallback`。只有传给 `memo` 组件、作为其他 Hook 依赖、或作为 Context value 的一部分时才需要稳定引用。

### 3.5 Hooks 的调用顺序

React 用链表按调用顺序保存每个 Hook 的状态。第 n 次渲染的第 n 个 Hook 对应链表第 n 个节点。

```jsx
// 错：条件调用，第二次渲染顺序错位
function Bad({ flag }) {
  if (flag) {
    const [a, setA] = useState(0)
  }
  const [b, setB] = useState('')
  return <span>{b}</span>
}
```

预期输出（flag 从 false 变为 true 后）：

```text
Rendered more hooks than during the previous render.
```

| 规则 | 违反后果 |
|---|---|
| 只在顶层调用 | 顺序错位，状态串到别的 Hook |
| 只在函数组件或自定义 Hook 中调用 | 报错：Invalid hook call |
| 依赖数组写全 | 闭包读到旧值，界面不更新 |
| 自定义 Hook 以 use 开头 | lint 不检查，规则容易漏 |

依赖数组的完整性靠 `eslint-plugin-react-hooks` 保证，不靠记忆。规则报错时补依赖，不要用注释关闭。

渲染、提交、effect 的先后顺序固定：

```mermaid
flowchart TD
  R["render 阶段 执行组件函数"] --> C["commit 阶段 写 DOM"]
  C --> L["useLayoutEffect 同步执行"]
  L --> P["浏览器绘制"]
  P --> E["useEffect 异步执行"]
  E --> N["下一次更新"]
  N --> R
  classDef blue fill:#eff6ff,stroke:#93c5fd,color:#1e3a8a;
  classDef green fill:#ecfdf5,stroke:#86efac,color:#166534;
  classDef amber fill:#fffbeb,stroke:#fcd34d,color:#92400e;
  classDef gray fill:#f8fafc,stroke:#cbd5e1,color:#334155;
  class R,C amber;
  class L blue;
  class P gray;
  class E green;
  class N gray;
```

需要读取布局尺寸再同步修改样式时用 `useLayoutEffect`，它在绘制前执行；取数、订阅用 `useEffect`，它不阻塞绘制。

## 四、组件通信

组件之间的数据流有两个方向：数据向下通过 props，事件向上通过回调。跨层级时用 Context，跨页面时用 URL 或状态库。

### 4.1 props 与回调

```jsx
function OrderPage() {
  const [selected, setSelected] = useState(null)

  return (
    <OrderTable
      orders={orders}
      selectedId={selected}
      onSelect={setSelected}
    />
  )
}

function OrderTable({ orders, selectedId, onSelect }) {
  return (
    <tbody>
      {orders.map(o => (
        <tr
          key={o.id}
          className={o.id === selectedId ? 'active' : ''}
          onClick={() => onSelect(o.id)}
        >
          <td>{o.no}</td>
        </tr>
      ))}
    </tbody>
  )
}
```

点击一行，`OrderPage` 的 `selected` 更新，被点行加上 `active` 类。props 是只读的。子组件不能直接改 props，只能调用父组件传下来的回调。这个约束保证数据流向单一，出问题时沿着树向上找状态来源即可。

### 4.2 状态提升

两个兄弟组件需要共享同一份数据时，把状态提到最近的公共父级。

```jsx
function OrderWorkspace() {
  const [filters, setFilters] = useState({ status: 'all', keyword: '' })

  return (
    <>
      <OrderFilter value={filters} onChange={setFilters} />
      <OrderList filters={filters} />
    </>
  )
}
```

判断状态放在哪，按三条规则：

- 只被一个组件使用，放在该组件内部；
- 被兄弟组件使用，提到公共父级；
- 被多个页面使用，放进 Context 或 URL 查询参数。

### 4.3 Context

跨多层传值用 Context，跳过中间层。主题、当前用户、权限集合是典型场景。

```jsx
const PermissionContext = createContext(null)

function App() {
  const [perm] = useState({ canRefund: true, canEdit: false })

  return (
    <PermissionContext.Provider value={perm}>
      <OrderDetail />
    </PermissionContext.Provider>
  )
}

function RefundButton() {
  const perm = useContext(PermissionContext)
  if (!perm.canRefund) return null
  return <button>发起退款</button>
}
```

边界：Provider 的 value 每次渲染新建对象时，所有消费者都会重渲染。用 `useMemo` 稳定引用，或按领域拆成多个 Context，让权限变化不影响主题消费者。

### 4.4 组合

用 children 与插槽式 props 替代层层透传，是比 Context 更轻的方案。

```jsx
function Card({ header, footer, children }) {
  return (
    <section className="card">
      <header>{header}</header>
      <div className="card-body">{children}</div>
      <footer>{footer}</footer>
    </section>
  )
}

function OrderCard({ order }) {
  return (
    <Card header={<h2>{order.no}</h2>} footer={<OrderActions order={order} />}>
      <OrderSummary order={order} />
    </Card>
  )
}
```

组件只负责布局与样式，内容由调用方传入。这样 `Card` 不需要知道订单结构，订单相关逻辑留在 `OrderCard` 里。

## 五、案例实践

### 5.1 案例背景

B 端订单管理 SaaS，620 家付费客户，客单价 3.87 万元/年（示例）。订单详情页要展示 42 个字段、3 个接口的数据，支持行内编辑与退款。

旧实现是一个 900 行的类组件，挂载时串行发 3 个请求，任一失败整页白屏；编辑任意字段都触发全页重渲染，输入延迟明显。

目标：首屏并行取数、编辑只重渲染受影响的区域、离开页面时取消在途请求。

### 5.2 案例实操

第一步，拆数据层与视图层，把取数逻辑收进自定义 Hook。

```jsx
// useOrderDetail.js
export function useOrderDetail(orderId) {
  const [state, setState] = useState({ status: 'loading', order: null, error: null })

  useEffect(() => {
    const controller = new AbortController()
    setState({ status: 'loading', order: null, error: null })

    Promise.all([
      fetchJSON(`/api/orders/${orderId}`, controller.signal),
      fetchJSON(`/api/orders/${orderId}/items`, controller.signal),
      fetchJSON(`/api/orders/${orderId}/refunds`, controller.signal),
    ])
      .then(([order, items, refunds]) =>
        setState({ status: 'ready', order: { ...order, items, refunds }, error: null })
      )
      .catch(err => {
        if (err.name !== 'AbortError') {
          setState({ status: 'error', order: null, error: err })
        }
      })

    return () => controller.abort()
  }, [orderId])

  return state
}
```

预期输出（进入订单 1001）：

```text
GET /api/orders/1001          200  86ms
GET /api/orders/1001/items    200  94ms
GET /api/orders/1001/refunds  200  71ms
总耗时 94ms（三个请求并行）
```

第二步，区分服务端状态与界面状态。

- 服务端数据：订单、明细、退款记录，由 `useOrderDetail` 持有，只读；
- 表单草稿：备注、收货人、金额，放在编辑组件内部，保存成功才回写；
- 界面开关：抽屉、弹窗、Tab，放在最近的公共父级；
- 权限集合：可退款、可编辑，放在 Context，一次取数全局复用。

编辑区用受控组件，草稿与已保存值分开，保存按钮在无改动时禁用。

```jsx
function RemarkEditor({ orderId, value, onSaved }) {
  const [draft, setDraft] = useState(value)
  const [saving, setSaving] = useState(false)

  async function save() {
    setSaving(true)
    const next = await fetchJSON(`/api/orders/${orderId}/remark`, {
      method: 'PUT',
      body: JSON.stringify({ remark: draft }),
    })
    setSaving(false)
    onSaved(next.remark)
  }

  return (
    <div>
      <textarea value={draft} onChange={e => setDraft(e.target.value)} />
      <button disabled={saving || draft === value} onClick={save}>
        {saving ? '保存中' : '保存'}
      </button>
    </div>
  )
}
```

预期行为：

```text
草稿未改动时按钮禁用
保存期间按钮文案变为「保存中」且不可点击
保存成功后按钮回到禁用态
```

第三步，控制重渲染范围，把大区块用 `memo` 截断。

```jsx
const ItemsTable = memo(function ItemsTable({ items }) {
  return <table className="items">...</table>
})

const RefundPanel = memo(function RefundPanel({ refunds, orderId }) {
  return <section className="refunds">...</section>
})
```

`memo` 只做浅比较，props 里出现新对象时仍会重渲染，所以列表数据在上一步已经保证引用稳定。预期效果：

```text
输入备注：只有 RemarkEditor 与父级容器渲染
切换 Tab：只有对应面板渲染
```

### 5.3 案例结果

```text
首屏请求          串行 3 次 312ms → 并行 3 次 94ms
首次可交互        2.4s → 1.1s
备注输入帧耗时    48ms → 9ms
页面组件文件      1 个 900 行 → 6 个 80~180 行
在途请求取消      无 → 切换订单时 abort
上线后前端报错率  0.42% → 0.11%（示例）
```
