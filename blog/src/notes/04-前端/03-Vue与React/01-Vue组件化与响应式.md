---
title: "Vue组件化与响应式"
category: "04-前端"
---

# Vue组件化与响应式

> 从模板编译、虚拟 DOM 讲到组件通信、响应式依赖追踪与组合式 API，说明 Vue 3 的一次渲染从哪来、数据变化怎么传导到 DOM。
>
> 学完能把一个千行订单页拆成可复用的组件与组合函数，并让筛选、分页、请求取消各自独立。

## 一、Vue 的定位与运行时

Vue 的核心只有两件事：把模板编译成渲染函数，把数据变化传导到视图。前者在构建时完成，后者在运行时靠响应式系统完成。框架的「渐进」体现在接入方式上：一个 `createApp` 挂到一个 DOM 节点即可，不需要路由、状态管理、构建工具也能跑。

### 1.1 包的分工

```ts
// 运行时三件套
import { createApp, ref, computed, watch, h } from 'vue'

// 只有编译期才用到的部分，构建时被替换
import { compile } from '@vue/compiler-dom'
```

| 包 | 职责 | 是否进生产产物 |
|---|---|---|
| `@vue/reactivity` | `ref`、`reactive`、`effect`、依赖收集 | 是 |
| `@vue/runtime-core` | 组件实例、生命周期、虚拟 DOM diff | 是 |
| `@vue/runtime-dom` | DOM 平台实现、`createApp`、patch | 是 |
| `@vue/compiler-dom` | 模板转渲染函数 | 否，构建时执行 |
| `@vue/compiler-sfc` | 解析 `.vue` 单文件组件 | 否，构建时执行 |

`vue` 这个包是入口，按构建目标把上面几个拼起来。浏览器直接引 CDN 时拿到的是完整版（含编译器），用 Vite 构建时默认是运行时版，模板已经在构建阶段编译完。

### 1.2 模板到渲染函数

```vue
<script setup lang="ts">
import { ref } from 'vue'

const order = ref({ id: 'ORD-1001', amount: 1280 })
</script>

<template>
  <div class="order">
    <h1>{{ order.id }}</h1>
    <p>{{ order.amount }}</p>
  </div>
</template>
```

编译产物（`@vue/compiler-sfc`，开发模式、setup 未内联的形态，保留节点名称）：

```js
import { toDisplayString as _toDisplayString, createElementVNode as _createElementVNode, openBlock as _openBlock, createElementBlock as _createElementBlock } from "vue"

const _hoisted_1 = { class: "order" }

export function render(_ctx, _cache) {
  return (_openBlock(), _createElementBlock("div", _hoisted_1, [
    _createElementVNode("h1", null, _toDisplayString(_ctx.order.id), 1 /* TEXT */),
    _createElementVNode("p", null, _toDisplayString(_ctx.order.amount), 1 /* TEXT */)
  ]))
}
```

```text
渲染结果：<div class="order"><h1>ORD-1001</h1><p>1280</p></div>
```

三处信息值得读：静态的 `class` 被提升成模块级常量 `_hoisted_1`，每次渲染复用同一对象；两处文本节点带 `1 /* TEXT */` 标记，patch 时只比较 `children`；`_openBlock` 与 `_createElementBlock` 把这一段包成一个 block，diff 时只遍历动态节点。

### 1.3 虚拟 DOM 与 patchFlag

Vue 3 的 diff 不是逐层全量比较。编译期把「哪里会变」写进 vnode 的 `patchFlag`，运行时按标记走捷径。

| patchFlag | 值 | 含义 |
|---|---|---|
| `TEXT` | 1 | 只有文本子节点会变 |
| `CLASS` | 2 | 只有 `class` 会变 |
| `STYLE` | 4 | 只有 `style` 会变 |
| `PROPS` | 8 | 部分 props 会变，需比对 |
| `FULL_PROPS` | 16 | props 键可能增减 |
| `NEED_PATCH` | 512 | 需要走完整 patch（如 `ref`） |
| `KEYED_FRAGMENT` | 128 | 带 key 的列表片段 |
| `UNKEYED_FRAGMENT` | 256 | 无 key 的列表片段 |

```vue
<template>
  <div :class="theme">
    <span>{{ label }}</span>
  </div>
</template>
```

编译后 `div` 的 patchFlag 是 `2 /* CLASS */`，`span` 是 `1 /* TEXT */`。diff 到 `div` 时只比 `class`，不必遍历 props；到 `span` 时只比文本。

整条链路的形状：

```mermaid
flowchart LR
  A["SFC 模板"] --> B["parse 生成 AST"]
  B --> C["transform 静态提升 标记 patchFlag"]
  C --> D["codegen 渲染函数"]
  D --> E["运行时创建 vnode"]
  E --> F["patch 按标记比对"]
  F --> G["真实 DOM"]
  H["响应式数据变更"] --> I["触发渲染 effect"]
  I --> E
  classDef blue fill:#eff6ff,stroke:#93c5fd,color:#1e3a8a;
  classDef green fill:#ecfdf5,stroke:#86efac,color:#166534;
  classDef amber fill:#fffbeb,stroke:#fcd34d,color:#92400e;
  classDef gray fill:#f8fafc,stroke:#cbd5e1,color:#334155;
  class A,D amber;
  class B,C gray;
  class E,F green;
  class G,H,I blue;
```

### 1.4 Vapor 模式

Vapor 是另一条编译路径：模板直接编译成创建与更新 DOM 的指令，不再创建 vnode，也没有 diff。

```ts
// Vue 3.6 起提供的 Vapor 入口
import { createVaporApp } from 'vue/vapor'
import App from './App.vue'

createVaporApp(App).mount('#app')
```

区别在更新粒度：vDOM 模式下，一个变量变化触发整个组件重新执行 `render`，再靠 diff 找最小改动；Vapor 模式下，编译器为每个动态绑定生成独立更新函数，变量变化直接改对应节点。两种组件可互相嵌套，跨模式传响应式数据要靠桥接层；依赖 `$el`、vnode 内部结构、`render` 钩子的库在 Vapor 下不成立，迁移收益集中在列表与表单密集型页面。

## 二、模板与渲染

模板是受限的 DSL。它只接受表达式，不支持语句；能力边界由编译器划定，换来的是可静态分析与可编译优化。

### 2.1 插值与表达式

```vue
<template>
  <p>{{ order.amount / 100 }} 元</p>
  <p>{{ order.remark ?? '无备注' }}</p>
  <p>{{ formatAmount(order.amount) }}</p>
</template>
```

<span v-pre>`{{ }}`</span> 里可以写三目、可选链、空值合并、函数调用，不能写 `if`、`for`、赋值语句。

复杂运算放 `computed`，模板里只做取值：

```ts
const amountText = computed(() => (order.value.amount / 100).toFixed(2))
```

模板里的函数调用每次渲染都会执行一次。列表里放 `formatAmount(order.amount)`，50 行就是 50 次调用；放进 `computed` 或提前算好字段，只算一次。

### 2.2 指令

```vue
<button :disabled="loading" @click.prevent="submit">提交</button>
<input v-model.trim="filters.keyword" @keyup.enter="search" @keyup.esc="reset">

<form @submit.prevent="save">
  <input :type="inputType" :[attrName]="value">
</form>
```

| 指令 | 简写 | 作用 |
|---|---|---|
| `v-bind` | `:` | 绑定属性或 props |
| `v-on` | `@` | 绑定事件 |
| `v-model` | 无 | 双向绑定表单值 |
| `v-if` / `v-else-if` / `v-else` | 无 | 条件渲染，销毁重建 |
| `v-show` | 无 | 条件显示，只切 `display` |
| `v-for` | 无 | 列表渲染 |
| `v-slot` | `#` | 具名插槽 |
| `v-html` | 无 | 插入 HTML，有 XSS 风险 |
| `v-once` | 无 | 只渲染一次，跳过后续更新 |
| `v-memo` | 无 | 依赖不变时跳过子树更新 |

修饰符改变默认行为：`.prevent` 阻止提交与跳转，`.stop` 阻止冒泡，`.self` 限定目标自身，`.once` 只触发一次，`.lazy` 改为 `change` 时同步，`.number` 转数字，`.trim` 去首尾空格。

### 2.3 条件渲染

```vue
<div v-if="order.status === 'paid'">已支付</div>
<div v-else-if="order.status === 'shipped'">已发货</div>
<div v-else>其他状态</div>

<div v-show="panelOpen">筛选面板</div>
```

| 维度 | `v-if` | `v-show` |
|---|---|---|
| 渲染方式 | 条件为假时不渲染 | 始终渲染，切 `display` |
| 切换成本 | 销毁与重建组件 | 改一个样式属性 |
| 首次成本 | 假值时为零 | 总是渲染一次 |
| 适用 | 低频切换、权限区块 | 高频切换、折叠面板 |
| 生命周期 | 切换触发 `mounted` / `unmounted` | 不触发 |

`v-if` 与 `v-for` 写在同一个元素上会出问题。Vue 3 中 `v-if` 优先级更高，判断时 `v-for` 的变量还不存在：

```vue
<!-- 错：order 未定义 -->
<li v-for="order in orders" v-if="order.status === 'paid'">{{ order.id }}</li>
```

```text
[Vue warn]: Property "order" was accessed during render but is not defined on instance.
TypeError: Cannot read properties of undefined (reading 'status')
```

正确做法是用 `computed` 先过滤，再渲染：

```ts
const paidOrders = computed(() => orders.value.filter((o) => o.status === 'paid'))
```

### 2.4 列表与 key

```vue
<tr v-for="order in orders" :key="order.id">
  <td>{{ order.id }}</td>
  <td>{{ order.customerName }}</td>
</tr>
```

`key` 是 diff 时判断「这是不是同一个节点」的依据。没有 key 时按位置复用；用索引当 key 时，位置变了 key 没变，节点被复用但数据换了人。

```vue
<!-- 索引作 key：插入后错位 -->
<li v-for="(order, index) in orders" :key="index">
  {{ order.id }}
  <input v-model="order.remark">
</li>
```

```text
操作：在列表头部插入 ORD-1000
索引 key：第 1 行输入框保留原内容，绑定的 order 已换成 ORD-1000
改成 :key="order.id"：输入框随原订单下移，内容与订单对应
```

| key 取值 | 复用行为 | 风险 |
|---|---|---|
| 稳定业务 id | 按 id 匹配，节点随数据移动 | 无 |
| 数组索引 | 按位置复用 | 插入、删除、排序后状态错位 |
| `Math.random()` | 每次都新建 | 全量重渲染，输入框失焦 |
| 不写 key | 按位置复用 | 与索引 key 同类问题 |

`v-for` 与 `v-if` 的组合还有一个成本问题：在父层用 `v-if` 包住整个列表，比在每一项上判断更省。

## 三、组件与 props

组件是 Vue 的复用单位。一个组件对外只有三个口子：props 进、emit 出、slot 填。

### 3.1 props 与单向数据流

```vue
<!-- OrderRow.vue -->
<script setup lang="ts">
import type { Order } from '@/domain/order'

interface Props {
  order: Order
  dense?: boolean
}

const props = withDefaults(defineProps<Props>(), { dense: false })
</script>

<template>
  <tr :class="{ 'row--dense': props.dense }">
    <td>{{ props.order.id }}</td>
    <td>{{ props.order.amount }}</td>
  </tr>
</template>
```

`defineProps` 的类型参数在编译后被提取成运行时声明，`withDefaults` 补默认值。`props` 是只读的，子组件直接改会得到警告：

```ts
props.order.amount = 0
```

```text
[Vue warn]: Set operation on key "amount" failed: target is readonly.
```

单向数据流的意义在于数据来源唯一。子组件要改，就发事件让父组件改；父组件改完，新的 props 再流下来。这条链路短，排查时只看一个方向。

### 3.2 emit 与 v-model

```vue
<script setup lang="ts">
const emit = defineEmits<{
  select: [id: string]
  'update:status': [status: OrderStatus]
}>()

function onSelect(id: string) {
  emit('select', id)
}
</script>

<template>
  <button @click="onSelect(props.order.id)">查看</button>
</template>
```

`defineEmits` 的元组写法（Vue 3.3 起）把事件名与参数类型绑定，`emit('select')` 少传参数会报错。

组件上的 `v-model` 是 `modelValue` 加 `update:modelValue` 的语法糖。需要多个双向绑定时用带参数的 `v-model`：

```vue
<!-- 子组件 -->
<script setup lang="ts">
const status = defineModel<OrderStatus>('status', { required: true })
</script>

<template>
  <select v-model="status">
    <option value="pending">待支付</option>
    <option value="paid">已支付</option>
  </select>
</template>
```

```vue
<!-- 父组件 -->
<OrderStatusSelect v-model:status="order.status" />
```

`defineModel` 内部就是 `props.status` 加 `emit('update:status')`。子组件里直接给 `status` 赋值，父组件的数据跟着变，中间那层事件不用手写。

### 3.3 插槽

```vue
<!-- OrderCard.vue -->
<template>
  <section class="card">
    <header>
      <slot name="title">{{ order.id }}</slot>
    </header>
    <slot :order="order" :disabled="!canRefund" />
  </section>
</template>
```

```vue
<!-- 使用方 -->
<OrderCard :order="order">
  <template #title>订单 {{ order.id }}</template>
  <template #default="{ disabled }">
    <button :disabled="disabled">申请退款</button>
  </template>
</OrderCard>
```

默认插槽的 <span v-pre>`{{ }}`</span> 写在组件标签内，会被当成默认插槽内容；具名插槽用 `#name`。作用域插槽把子组件的数据暴露给父组件的模板，`{ disabled }` 是解构写法。

插槽内容在父组件的作用域里编译，这一点决定了它能访问父组件的数据，不能访问子组件的内部状态，除非子组件通过 `slot` 显式传出来。

### 3.4 provide 与 inject

跨层级传数据时，逐层写 props 会在中间组件产生大量「只转发不使用」的参数。

```ts
// src/keys.ts
import type { InjectionKey } from 'vue'

export interface TenantContext {
  tenantId: string
  canRefund: boolean
}

export const tenantKey: InjectionKey<TenantContext> = Symbol('tenant')
```

```ts
// 祖先组件
provide(tenantKey, { tenantId: 'T-88', canRefund: true })

// 任意后代
const tenant = inject(tenantKey)
if (!tenant) throw new Error('缺少 TenantContext')
```

`InjectionKey<T>` 让 `inject` 返回 `TenantContext | undefined`，不判空就报错。用 `Symbol` 当 key 避免字符串冲突。

| 方式 | 方向 | 层级 | 响应式 | 追踪难度 |
|---|---|---|---|---|
| props | 父到子 | 直接子级 | 是 | 低 |
| emit | 子到父 | 直接父级 | 是 | 低 |
| `v-model` | 双向 | 直接父子 | 是 | 低 |
| 插槽 | 子到父的模板 | 直接父子 | 是 | 中 |
| provide / inject | 祖先到后代 | 任意深度 | 传入 `ref` 才是 | 高 |
| Pinia | 任意 | 全局 | 是 | 中 |

provide 传入普通对象时不是响应式的。要在后代里跟着变，传 `ref` 或 `reactive`：

```ts
const tenant = reactive<TenantContext>({ tenantId: 'T-88', canRefund: true })
provide(tenantKey, tenant)
```

## 四、响应式与组合式 API

响应式系统的目标只有一个：数据变了，用到它的地方自动重算。Vue 3 用 `Proxy` 拦截对象读写，用 `effect` 记录「谁读了什么」。组合式 API 决定这些状态写在哪、怎么按功能聚在一起复用。

### 4.1 ref 与 reactive

```ts
const count = ref(0)
count.value++

const filters = reactive({ status: 'all', page: 1, size: 50 })
filters.page++

const orders = shallowRef<Order[]>([])
orders.value = list
```

| 维度 | `ref` | `reactive` | `shallowRef` |
|---|---|---|---|
| 适用值 | 任意类型 | 仅对象与数组 | 任意类型 |
| 访问方式 | `.value` | 直接属性 | `.value` |
| 深层响应 | 是 | 是 | 否，只监听整体替换 |
| 解构 | 不涉及 | 丢失响应 | 不涉及 |
| 整体替换 | 任意 | 丢失响应 | 正常 |
| 典型场景 | 基本类型、单值 | 表单、多字段状态 | 大列表、第三方实例 |

`ref` 对对象也会做深层响应，内部用 `reactive` 包装。选型的判断标准是「这个值会不会整体替换」：会，用 `ref`；只改字段，用 `reactive`。

### 4.2 computed 与 watch

```ts
const status = ref<OrderStatus | 'all'>('all')

const filtered = computed(() =>
  orders.value.filter((o) => status.value === 'all' || o.status === status.value),
)

const amountTotal = computed(() =>
  filtered.value.reduce((sum, o) => sum + o.amount, 0),
)
```

`computed` 有缓存：依赖不变时多次读取只算一次。上面两个 computed 串起来，`orders` 或 `status` 变一次，`filtered` 重算一次，`amountTotal` 跟着重算一次；模板里读十次 `amountTotal` 也只算一次。

`computed` 的 getter 里不放副作用。赋值请求、改 store、写日志都会在重算时重复执行，而重算时机由依赖决定，不受控制。

可写 computed 用于「读一个值、写回另一个值」：`computed({ get: () => String(filters.page), set: (v) => { filters.page = Math.max(1, Number(v) || 1) } })`。

副作用交给 `watch` 与 `watchEffect`：前者显式给出依赖，默认不执行，返回停止函数；后者自动收集依赖，建立时立即执行一次。三者分工见下表。

```ts
watch(() => filters.page, (page, prev) => {
  load(page)
})

watch([() => filters.status, () => filters.keyword], () => {
  filters.page = 1
})

watchEffect(() => {
  document.title = `订单 - ${statusText.value}`
})
```

| 维度 | `computed` | `watch` | `watchEffect` |
|---|---|---|---|
| 返回值 | 有，缓存 | 无 | 无 |
| 依赖来源 | 自动收集 | 显式指定 | 自动收集 |
| 首次执行 | 读取时 | 默认不执行 | 立即执行 |
| 适用 | 派生数据 | 副作用、异步请求 | 依赖简单的副作用 |
| 可停止 | 不涉及 | 返回 stop 函数 | 返回 stop 函数 |

`watch` 的三个选项：

```ts
watch(() => filters, reload, { deep: true, immediate: true, flush: 'post' })
```

`deep` 监听对象内部变化，代价是遍历整棵对象；`immediate` 让回调在建立监听时先跑一次；`flush: 'post'` 把回调推迟到 DOM 更新后。

异步请求要处理「上一次还没回来」的情况，`onCleanup` 是入口：

```ts
watch(() => filters.keyword, async (keyword, _, onCleanup) => {
  const controller = new AbortController()
  onCleanup(() => controller.abort())

  const res = await fetch(`/api/orders?keyword=${encodeURIComponent(keyword)}`, {
    signal: controller.signal,
  })
  orders.value = await res.json()
})
```

### 4.3 依赖追踪

```ts
const orders = ref<Order[]>([])
const total = computed(() => orders.value.length)
```

`computed` 第一次求值时执行 getter，getter 里读了 `orders.value`，`ref` 的 getter 把当前 effect 记进自己的依赖集合。之后 `orders.value = [...]` 触发 setter，通知集合里的 effect 重跑，`total` 标记为脏，下次读取时重新计算。

```mermaid
flowchart TD
  A["渲染 effect 执行"] --> B["读取 ref.value"]
  B --> C["track 当前 effect 入 dep"]
  D["写入 ref.value"] --> E["trigger 遍历 dep"]
  E --> F{"effect 是否在调度队列"}
  F -->|"否"| G["加入微任务队列"]
  F -->|"是"| H["跳过重复入队"]
  G --> I["computed 标记 dirty"]
  I --> J["下次读取重算 getter"]
  J --> K["渲染函数重新执行"]
  classDef blue fill:#eff6ff,stroke:#93c5fd,color:#1e3a8a;
  classDef green fill:#ecfdf5,stroke:#86efac,color:#166534;
  classDef amber fill:#fffbeb,stroke:#fcd34d,color:#92400e;
  classDef gray fill:#f8fafc,stroke:#cbd5e1,color:#334155;
  class A,K amber;
  class C,I gray;
  class E,G green;
  class B,D blue;
```

`reactive` 走同一套逻辑，区别只在拦截点是 `Proxy` 的 `get` / `set`，key 是属性名。数组的 `push`、`splice` 会被拦截成多次 `set`，这也是修改大数组时渲染次数多的原因。

### 4.4 响应式丢失

三种写法会让数据「看起来是响应式，实际不是」：

```ts
// 1. 解构 reactive
const state = reactive({ page: 1, size: 50 })
const { page } = state        // page 是普通 number，视图不更新

// 2. 整体替换 reactive 变量
let filters = reactive({ status: 'all' })
filters = { status: 'paid' }  // 变量指向新对象，模板仍持有旧代理

// 3. 展开成普通对象
const copy = { ...state }     // 新对象，与代理无关
```

对应的修法：

```ts
const { page } = toRefs(state)          // 保留响应
const filters = ref({ status: 'all' })  // 整体替换用 ref
filters.value = { status: 'paid' }      // 通过 .value 替换
```

| 场景 | 症状 | 修法 |
|---|---|---|
| 解构 `reactive` | 改了不更新，页面无反应 | `toRefs` 或直接用 `state.page` |
| 整体替换 `reactive` | 后续修改全部失效 | 改 `ref` 或 `Object.assign` |
| 第三方实例塞进 `reactive` | 实例方法失效、性能骤降 | `shallowRef` 或 `markRaw` |
| 大列表逐项代理 | 首次渲染卡顿 | `shallowRef` 加整体替换 |

`shallowRef` 只管 `.value` 的替换，不代理内部字段。表格数据这类「整体换一批」的场景，用它比 `ref` 快一个量级；代价是改单行数据必须换整个数组。

### 4.5 setup 的执行时机

组合式 API 解决的是「同一个功能的代码被拆散在 `data`、`computed`、`methods`、`mounted` 里」的问题。它把同一件事的代码放在一起，并且能抽成函数复用。入口是组件里的 `setup`。

```vue
<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { fetchOrder } from '@/api/order'

const props = defineProps<{ orderId: string }>()
const order = ref<Order | null>(null)
const loading = ref(true)

onMounted(async () => {
  order.value = await fetchOrder(props.orderId)
  loading.value = false
})
</script>
```

`<script setup>` 被编译成组件的 `setup` 函数，在 `beforeCreate` 之前执行，此时组件实例尚未完成初始化，`this` 不可用。顶层声明的变量、函数、导入的组件都自动暴露给模板，不需要 `return`。

一个组件只执行一次 `setup`。`props` 在 `setup` 里可读，此时已解析完成；DOM 尚未挂载，要操作 DOM 得等 `onMounted`。

### 4.6 组合函数

```ts
// src/composables/useOrderList.ts
export interface QueryParams {
  keyword: string
  status: string
  page: number
  size: number
}

export function useOrderList(params: Ref<QueryParams>) {
  const orders = ref<Order[]>([])
  const total = ref(0)
  const loading = ref(false)
  let controller: AbortController | null = null

  async function load() {
    controller?.abort()
    controller = new AbortController()
    loading.value = true
    const q = new URLSearchParams({
      keyword: params.value.keyword, status: params.value.status,
      page: String(params.value.page), size: String(params.value.size),
    })
    const res = await fetch(`/api/orders?${q}`, { signal: controller.signal })
    const data = await res.json()
    orders.value = data.items
    total.value = data.total
    loading.value = false
  }

  watch(params, load, { deep: true, immediate: true })
  onScopeDispose(() => controller?.abort())

  return { orders, total, loading, reload: load }
}
```

这个函数把取数、取消、加载态收在一起。组件里只剩一行调用：

```ts
const { orders, total, loading, reload } = useOrderList(query)
```

`onScopeDispose` 在当前效果作用域销毁时执行，组件卸载或 `effectScope.stop()` 都会触发，适合放取消请求、清定时器、断连接。

组合函数的约定：`use` 开头命名；入参传 `ref` 或 getter，不在参数里解构；返回值给 `ref` 对象，调用方可安全解构；清理放 `onScopeDispose`；取数这类副作用不写在函数体顶层。

### 4.7 生命周期

| 选项式 | 组合式 | 时机 |
|---|---|---|
| `beforeCreate` / `created` | `setup` 内直接写 | 实例创建前后 |
| `beforeMount` | `onBeforeMount` | 挂载前 |
| `mounted` | `onMounted` | DOM 挂载后 |
| `beforeUpdate` | `onBeforeUpdate` | 数据变更、DOM 更新前 |
| `updated` | `onUpdated` | DOM 更新后 |
| `beforeUnmount` | `onBeforeUnmount` | 卸载前 |
| `unmounted` | `onUnmounted` | 卸载后 |
| `activated` | `onActivated` | `keep-alive` 内激活 |
| `deactivated` | `onDeactivated` | `keep-alive` 内失活 |
| `errorCaptured` | `onErrorCaptured` | 捕获后代错误 |

```ts
onMounted(() => console.log('mounted'))
onUpdated(() => console.log('updated'))
onUnmounted(() => console.log('unmounted'))
```

```text
首次渲染：mounted
修改 props：updated
路由离开：unmounted
```

## 五、案例实践

### 5.1 案例背景

一个 B 端订单管理 SaaS，620 家付费客户，客单价 3.87 万元/年（示例）。订单列表页是使用频率最高的页面，日活 480 人，单租户平均 12 万条订单（示例），页面有 8 个筛选条件、每页 50 条、支持导出。

旧版是一个 1240 行的单文件组件：8 个筛选项各自 `watch` 一次并直接发请求，输入「ORD-1001」会发出 8 次请求；请求之间没有取消，慢的那次后到，覆盖新结果；表格用索引作 `key`，跨页切换后勾选状态错位；筛选、表格、分页的逻辑全在 `mounted` 与 `methods` 里交织。

目标：组件按职责拆开，请求收进一个组合函数，筛选与分页状态单向流动。

### 5.2 案例实操

第一步，按职责拆三个组件，用 props 与 emit 连接。

```vue
<!-- OrderListView.vue -->
<script setup lang="ts">
import { reactive, ref, computed } from 'vue'
import OrderFilter from './OrderFilter.vue'
import OrderTable from './OrderTable.vue'
import OrderPagination from './OrderPagination.vue'
import { useOrderList } from '@/composables/useOrderList'

const filters = reactive({ keyword: '', status: 'all', page: 1, size: 50 })
const query = computed(() => ({ ...filters }))
const { orders, total, loading } = useOrderList(query)
const selectedId = ref('')
function onSelect(id: string) { selectedId.value = id }
</script>

<template>
  <OrderFilter v-model:filters="filters" @search="filters.page = 1" />
  <OrderTable :orders="orders" :loading="loading" @select="onSelect" />
  <OrderPagination
    :page="filters.page"
    :size="filters.size"
    :total="total"
    @update:page="(p) => (filters.page = p)"
  />
</template>
```

| 组件 | 职责 | 入 | 出 |
|---|---|---|---|
| `OrderFilter` | 8 个筛选控件、重置 | `filters` | `update:filters`、`search` |
| `OrderTable` | 表格渲染、行选择、空态 | `orders`、`loading` | `select` |
| `OrderPagination` | 页码、每页条数、总数 | `page`、`size`、`total` | `update:page`、`update:size` |

第二步，在组合函数上补防抖与页码重置，取消逻辑沿用 4.6 的版本。

```ts
// src/composables/useOrderList.ts（替换 4.6 里的 watch）
let timer: ReturnType<typeof setTimeout> | null = null

function schedule() {
  if (timer) clearTimeout(timer)
  timer = setTimeout(reload, 300)
}

watch(() => ({ ...params.value }), schedule, { deep: true, immediate: true })
watch(() => params.value.keyword, () => { params.value.page = 1 })
onScopeDispose(() => { if (timer) clearTimeout(timer) })
```

```text
输入 ORD-1，停顿 300ms 后发出：
GET /api/orders?keyword=ORD-1&status=all&page=1&size=50   200  86ms
输入 ORD-10，旧请求未返回时：
GET /api/orders?keyword=ORD-10&status=all&page=1&size=50  200  74ms
被取消的请求：net::ERR_ABORTED
```

第三步，修渲染层的三个问题。

```vue
<!-- 稳定 key：换页后勾选状态跟着订单走 -->
<tr v-for="order in orders" :key="order.id" @click="emit('select', order.id)">

<!-- 折叠面板用 v-show：每天切换上百次 -->
<div v-show="filterOpen" class="filter-panel">...</div>
```

```ts
// 大列表只监听整体替换
const orders = shallowRef<Order[]>([])
orders.value = data.items
```

状态流动的形状：

```mermaid
flowchart LR
  A["OrderFilter 输入"] --> B["filters 响应式对象"]
  B --> C["watch 防抖 300ms"]
  C --> D["abort 上一次请求"]
  D --> E["GET /api/orders"]
  E --> F["orders 与 total"]
  F --> G["OrderTable 渲染 50 行"]
  B --> H["OrderPagination 页码"]
  H --> E
  classDef blue fill:#eff6ff,stroke:#93c5fd,color:#1e3a8a;
  classDef green fill:#ecfdf5,stroke:#86efac,color:#166534;
  classDef amber fill:#fffbeb,stroke:#fcd34d,color:#92400e;
  classDef gray fill:#f8fafc,stroke:#cbd5e1,color:#334155;
  class A,B amber;
  class C,D gray;
  class E green;
  class F,G,H blue;
```

| 改动 | 之前 | 之后 |
|---|---|---|
| 组件划分 | 1 个 1240 行 SFC | 4 个组件，最大 310 行 |
| 请求触发 | 8 个 `watch` 各自发请求 | 1 个组合函数，防抖 300ms |
| 竞态处理 | 无，慢请求覆盖新结果 | `AbortController` 取消旧请求 |
| 列表 key | 数组索引 | `order.id` |
| 折叠面板 | `v-if` 反复销毁 | `v-show` |
| 大列表 | 深层 `ref` | `shallowRef` 整体替换 |

### 5.3 案例结果

```text
每次筛选请求数        8 次 → 1 次（防抖 300ms）
筛选到列表更新        620ms → 180ms（示例）
请求竞态导致错行      每周 6 次 → 0 次（示例）
换页后勾选错位        每次都出现 → 0 次
表格滚动帧率          38fps → 59fps（稳定 key，每页 50 行）（示例）
单文件最大行数        1240 行 → 310 行
组合函数测试用例      0 → 14 个（Vitest，覆盖取数与取消）
```
