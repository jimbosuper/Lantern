---
title: "TypeScript类型系统与工程实践"
category: "04-前端"
---

# TypeScript类型系统与工程实践

> 从原始类型、联合收窄、泛型讲到 tsconfig 与构建集成，说明类型在编译期能拦住什么、拦不住什么。
>
> 学完能给订单、退款这类有状态流转的业务建出一套编译期可检查的类型，并把类型检查接进流水线。

## 一、类型基础

TypeScript 的类型只存在于编译期。`tsc` 把类型标注擦除，产出普通 JavaScript，运行时拿不到任何类型信息，也不会因为类型不对而抛错。这条前提决定了后面所有判断：类型能拦住写错的代码，拦不住跑错的数据。

### 1.1 类型擦除

```ts
// 输入：order.ts
interface Order {
  id: string
  amount: number
}

export function sumAmount(orders: Order[]): number {
  return orders.reduce((total, order) => total + order.amount, 0)
}
```

```js
// 输出：order.js（target: ES2022，declaration: false）
export function sumAmount(orders) {
    return orders.reduce((total, order) => total + order.amount, 0);
}
```

`interface` 整段消失，参数与返回值的标注消失，其余代码逐字保留。所以类型不是运行时护栏，它是一份在提交前跑完的检查报告。

这份报告的价值取决于检查有多严。`strict: false` 时，`null` 可以赋给任何类型，函数参数可以隐式 `any`，报告里大段留白，读起来像是通过了，实际只是没查。

### 1.2 原始类型与字面量

```ts
const orderId: string = 'ORD-1001'
const amount: number = 1280
const paid: boolean = true
const createdAt: Date = new Date('2026-03-01T10:24:00+08:00')
const remark: string | null = null
```

| 类型 | 取值 | 常见误用 |
|---|---|---|
| `string` | 任意文本 | 用 `String` 包装类型，行为不同 |
| `number` | 整数与浮点同一类型 | 金额用浮点直接累加 |
| `boolean` | `true` / `false` | 用 `0` / `1` 代替 |
| `null` / `undefined` | 空值 | 两者混用，判断漏一个 |
| `bigint` | 超过 2^53 的整数 | 与 `number` 直接运算报错 |

金额在类型层面就是 `number`，编译器不知道单位是元还是分。这类业务约束要靠命名和运行时校验补：`amountInCents: number` 比 `amount: number` 少一半事故。类型系统管形状，管不了单位。

字面量类型把取值范围收窄到一个具体值：

```ts
type OrderStatus = 'pending' | 'paid' | 'shipped' | 'completed' | 'closed'

const status: OrderStatus = 'paid'
const wrong: OrderStatus = 'refunding'
```

```text
error TS2322: Type '"refunding"' is not assignable to type 'OrderStatus'.
```

从数组反推联合类型是常见写法。`as const` 让数组元素保留字面量，否则会被推断成 `string[]`：

```ts
const statusList = ['pending', 'paid', 'shipped', 'completed', 'closed'] as const
type OrderStatus = (typeof statusList)[number]
// 'pending' | 'paid' | 'shipped' | 'completed' | 'closed'
```

`(typeof statusList)[number]` 读作「取这个元组所有下标位置的值类型，求联合」。新增状态时改数组一处，类型、下拉选项、校验规则都跟着变。

### 1.3 对象、数组与元组

```ts
interface Order {
  readonly id: string
  amount: number
  remark?: string
  items: OrderItem[]
}

interface OrderItem {
  skuId: string
  qty: number
  price: number
}

const order: Order = {
  id: 'ORD-1001',
  amount: 1280,
  items: [{ skuId: 'SKU-77', qty: 2, price: 640 }],
}
```

`readonly` 只约束编译期赋值，运行时的对象照样可改。`remark?: string` 展开后是 `string | undefined`，读取时要处理空值。

`interface` 与 `type` 在对象类型上差别很小，选一个当默认，另一个留给确实需要它的场景：

| 维度 | `interface` | `type` |
|---|---|---|
| 声明合并 | 同名自动合并 | 同名报错 |
| 联合、交叉、映射 | 不支持直接写 | 支持 |
| 报错可读性 | 名字稳定，展开清晰 | 别名深了会显示成结构 |
| 适合 | 对外暴露的对象形状 | 联合、工具类型、函数类型 |

元组表达定长、定位置的组合，标签只起文档作用，编译后消失：

```ts
type Range = [from: number, to: number]
const range: Range = [0, 50]
type ApiResult = [ok: boolean, data: Order | null]
```

### 1.4 any、unknown、never

| 类型 | 含义 | 能赋值给谁 | 谁能赋值给它 |
|---|---|---|---|
| `any` | 关闭检查 | 任意类型 | 任意类型 |
| `unknown` | 未知，使用前必须收窄 | 只能给 `any` / `unknown` | 任意类型 |
| `never` | 不可能存在的值 | 任意类型 | 没有任何值 |
| `void` | 无返回值 | `any` / `unknown` | `undefined` |

```ts
let a: any = 1
a.foo.bar.baz        // 编译通过，运行时崩

let b: unknown = 1
b.foo                // 编译报错
```

```text
error TS18046: 'b' is of type 'unknown'.
```

`unknown` 是 `any` 的安全替代。外部数据（接口响应、`JSON.parse`、`postMessage`）落到 `unknown`，用之前必须写判断，判断写漏了编译器会提醒。`any` 则一路放行，错误推迟到用户那里。

`never` 用于两处：不可能返回的函数，以及穷尽检查。

```ts
type OrderStatus = 'pending' | 'paid' | 'closed'

function label(status: OrderStatus): string {
  switch (status) {
    case 'pending':
      return '待支付'
    case 'paid':
      return '已支付'
    case 'closed':
      return '已关闭'
    default:
      throw new Error(`未处理的状态: ${String(status)}`)
  }
}
```

在 `default` 里，`status` 已经被收窄成 `never`。新增一个状态而漏了分支，`String(status)` 那行会报「`never` 不能传给 `string`」之外的错误——实际是 `status` 不再是 `never`，函数签名对不上。这类报错就是穷尽检查的落点。

`any` 的传染性要单独提。一个 `any` 参与运算，结果还是 `any`；它流进函数参数，整个调用链失去检查。项目里出现 `any`，通常不是一开始就想放弃检查，而是某个第三方库没类型，一路 `as any` 补下来。

### 1.5 断言与边界

```ts
const input = document.querySelector('#amount') as HTMLInputElement
const parsed = JSON.parse(raw) as Order
```

`as` 不产生任何运行时动作，它只是告诉编译器「按这个类型理解」。类型与实际不符时，错误在运行时才出现。

```ts
// 断言跨度过大，编译器会拦
const n = 'abc' as unknown as number
```

```text
error TS2352: Conversion of type 'string' to type 'number' may be a mistake because neither type sufficiently overlaps with the other. If this was intentional, convert the expression to 'unknown' first.
```

`as unknown as X` 能绕过这条提示，也是项目里最危险的一行。它把「可能错」变成「一定错但没人知道」。

非空断言 `!` 同理：`document.querySelector('#chart')!` 让编译通过，元素不存在时运行时照样抛 `TypeError`。返回值带 `| null` 是有原因的，空值分支本来就该写。

## 二、联合与收窄

联合类型表示「几种之一」，收窄是编译器跟着控制流把宽类型缩到窄类型。这两件事合起来，才让「状态机」在类型层面可表达。

### 2.1 typeof 收窄

```ts
function format(value: string | number | Date): string {
  if (typeof value === 'string') {
    return value.trim()
  }
  if (typeof value === 'number') {
    return value.toFixed(2)
  }
  return value.toISOString()
}
```

| 判断 | 收窄到 |
|---|---|
| `typeof x === 'string'` | `string` |
| `typeof x === 'number'` | `number` |
| `typeof x === 'boolean'` | `boolean` |
| `typeof x === 'function'` | `Function` |
| `typeof x === 'object'` | `object` 或 `null`，需要再判空 |
| `Array.isArray(x)` | `T[]` |
| `x instanceof Date` | `Date` |

`typeof null === 'object'` 是语言遗留问题，联合里含 `null` 时必须先排掉，否则后面的属性访问会漏。

### 2.2 in 与判别联合

`in` 按属性是否存在收窄：

```ts
type RefundPayload = { reason: string; amount: number }
type ClosePayload = { operatorId: string; note?: string }

function handle(payload: RefundPayload | ClosePayload) {
  if ('reason' in payload) {
    return payload.amount        // 收窄到 RefundPayload
  }
  return payload.operatorId      // 收窄到 ClosePayload
}
```

更稳的写法是给每个分支加一个公共字段当标签，这叫判别联合：

```ts
type OrderEvent =
  | { type: 'created'; orderId: string; amount: number }
  | { type: 'paid'; orderId: string; paidAmount: number }
  | { type: 'shipped'; orderId: string; trackingNo: string }
  | { type: 'refunded'; orderId: string; reason: string; amount: number }

function describe(event: OrderEvent): string {
  switch (event.type) {
    case 'created':
      return `创建订单 ${event.orderId}，金额 ${event.amount}`
    case 'paid':
      return `支付 ${event.paidAmount}`
    case 'shipped':
      return `发货 ${event.trackingNo}`
    case 'refunded':
      return `退款 ${event.amount}，原因 ${event.reason}`
  }
}
```

`type` 字段在四个分支里各是字面量，`switch` 一进去，`event` 就缩到对应分支，能访问的字段也只有那一支的。`created` 分支里写 `event.trackingNo` 直接报错。

`in` 与判别联合的区别：前者依赖属性名是否唯一，后者依赖一个显式的标签字段。属性名改一次，`in` 判断静默失效；标签字段漏改，编译器在 `switch` 里报错。判别联合更适合跨文件、跨版本演进的事件模型。

### 2.3 类型守卫

判断逻辑变复杂后，抽成函数并标注谓词：

```ts
function isPaidEvent(event: OrderEvent): event is Extract<OrderEvent, { type: 'paid' }> {
  return event.type === 'paid'
}

function handle(event: OrderEvent) {
  if (isPaidEvent(event)) {
    console.log(event.paidAmount)   // 收窄成功
  }
}
```

谓词 `x is T` 只是对编译器的承诺，函数体写错它不会拦。返回 `true` 但类型不对，收窄后一样出运行时问题。

断言函数用于「不满足就抛」的场景：

```ts
function assertOrderStatus(value: unknown): asserts value is OrderStatus {
  if (!statusList.includes(value as OrderStatus)) {
    throw new TypeError(`非法订单状态: ${String(value)}`)
  }
}
assertOrderStatus(input)   // 通过后 input 已是 OrderStatus
```

| 写法 | 作用 | 编译器是否验证函数体 |
|---|---|---|
| `typeof` / `in` / `instanceof` | 内建收窄 | 是 |
| `x is T` 谓词 | 自定义收窄 | 否 |
| `asserts x is T` | 不满足则抛，通过后收窄 | 否 |
| `satisfies` | 校验同时保留字面量类型 | 是 |

### 2.4 收窄失效的三种情况

```ts
function logStatus(order: Order) {
  if (order.status === 'paid') {
    setTimeout(() => {
      console.log(order.status)   // 仍是 OrderStatus，不是 'paid'
    })
  }
}
```

参数是可变的，回调执行时间不确定，编译器在闭包里重置收窄。修法是把值取到 `const`：

```ts
if (order.status === 'paid') {
  const paidStatus = order.status   // 类型是 'paid'
  setTimeout(() => console.log(paidStatus))
}
```

另外两种情况：

- 变量在 `if` 块内被重新赋值，收窄作废；
- 用索引访问数组元素，`noUncheckedIndexedAccess` 关闭时不会带 `undefined`。

```ts
const first = orders[0]        // Order（未开启严格索引检查）
first.amount                   // orders 为空时运行时抛错
```

开启 `noUncheckedIndexedAccess` 后，`orders[0]` 的类型变成 `Order | undefined`，这段代码必须处理空数组。代价是所有索引访问都要多一次判断，收益是这类空数组崩溃在编译期暴露。

## 三、泛型

泛型的用途是把「输入类型」和「输出类型」的关系写下来，让一份实现服务多种输入，同时保留类型关联。

### 3.1 函数泛型

```ts
function first<T>(list: T[]): T | undefined {
  return list[0]
}

const orderId = first(['ORD-1001', 'ORD-1002'])   // string | undefined
const amount = first([1280, 960])                  // number | undefined
```

没有泛型时，这个函数要么返回 `any`，要么写两个重载。泛型让实参把 `T` 推断出来，返回类型跟着确定；推断失败时显式标注 `first<string>([])`。

### 3.2 约束 extends

```ts
function pluck<T, K extends keyof T>(items: T[], key: K): Array<T[K]> {
  return items.map((item) => item[key])
}

const ids = pluck([{ id: 'ORD-1001' }, { id: 'ORD-1002' }], 'id')
// string[]
const bad = pluck([{ id: 'ORD-1001' }], 'amount')
```

```text
error TS2345: Argument of type '"amount"' is not assignable to parameter of type '"id"'.
```

`K extends keyof T` 把键限制在 `T` 的属性名内。`T[K]` 是索引访问类型，取某个键对应的值类型。两者配合，返回值类型精确到元素。

约束的三种常见形态：

| 写法 | 含义 | 场景 |
|---|---|---|
| `T extends object` | 排除原始类型 | 只接受对象参数 |
| `K extends keyof T` | 键限定在 T 的属性内 | 取值、改值、映射 |
| `T extends { id: string }` | 结构约束 | 需要主键的通用逻辑 |
| `T extends string` | 收窄到字符串 | 拼接、模板字面量 |
| `T = {}` | 默认类型参数 | 调用时省略仍能推断 |

约束写太宽失去意义，写太窄调用方处处要断言。判断标准是：函数体里用到的字段，才写进约束。

### 3.3 默认类型参数

```ts
interface Page<T, M = { total: number; page: number; size: number }> {
  items: T[]
  meta: M
}

const page: Page<Order> = { items: [], meta: { total: 0, page: 1, size: 50 } }
```

默认参数让常用形态少写一层，需要自定义 `meta` 时再传第二个参数。顺序上，被推断的类型放前，默认值放后。

### 3.4 工具类型

| 工具类型 | 作用 | 订单场景 |
|---|---|---|
| `Partial<T>` | 全部变可选 | 局部更新入参 |
| `Required<T>` | 全部变必填 | 校验后的完整对象 |
| `Readonly<T>` | 全部变只读 | 暴露给视图层 |
| `Pick<T, K>` | 取部分键 | 列表行数据 |
| `Omit<T, K>` | 去部分键 | 列表去掉明细字段 |
| `Record<K, V>` | 键值映射 | 状态到文案的字典 |
| `Exclude<T, U>` | 联合中排除 | 排除已关闭状态 |
| `Extract<T, U>` | 联合中保留 | 只取可退款事件 |
| `NonNullable<T>` | 去掉 null 与 undefined | 校验后的入参 |
| `ReturnType<F>` | 函数返回类型 | 复用请求函数类型 |
| `Awaited<T>` | 解包 Promise | 异步返回值 |

组合使用是常态：

```ts
type OrderRow = Pick<Order, 'id' | 'amount' | 'status'>

type OrderPatch = Partial<Pick<Order, 'amount' | 'remark'>>

const statusText: Record<OrderStatus, string> = {
  pending: '待支付', paid: '已支付', shipped: '已发货',
  completed: '已完成', closed: '已关闭',
}
```

`Record<OrderStatus, string>` 要求键全覆盖，新增状态时这个对象立刻报错，这是它比 `{ [key: string]: string }` 有价值的地方。

`satisfies` 补上另一个缺口：既校验完整性，又保留字面量类型。

```ts
const statusText = {
  pending: '待支付',
  paid: '已支付',
  shipped: '已发货',
  completed: '已完成',
  closed: '已关闭',
} satisfies Record<OrderStatus, string>

type Text = (typeof statusText)['paid']   // '已支付'，不是 string
```

### 3.5 泛型请求封装

```ts
async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init)
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} ${res.statusText}`)
  }
  return (await res.json()) as T
}

const order = await request<Order>('/api/orders/1001')
const page = await request<Page<Order>>('/api/orders?page=1&size=50')
```

这里的 `as T` 是必要的妥协：`res.json()` 返回 `any`，没有任何运行时信息能推出 `T`。泛型只保证调用处拿到声明的类型，不保证响应真的长这样。要补上这层保证，得引入运行时校验：

```ts
import { z } from 'zod'

const OrderSchema = z.object({
  id: z.string(),
  amount: z.number().nonnegative(),
  status: z.enum(['pending', 'paid', 'shipped', 'completed', 'closed']),
})

type Order = z.infer<typeof OrderSchema>

const order = OrderSchema.parse(await request<unknown>('/api/orders/1001'))
```

`z.infer` 从校验规则反推类型，类型与校验只有一份定义。这一步把「编译期形状」和「运行时数据」接上了，代价是每个接口都要写一遍 schema。

### 3.6 泛型的边界

- 类型参数超过三个，调用方基本靠猜，该拆函数了；
- 泛型只出现在返回值、不出现在参数上，推断无从下手，等于强制显式标注；
- 为了少写一个字段而套三层条件类型，维护成本高于收益；
- 泛型不改变运行时行为，`request<T>` 对任何 `T` 都发同一个请求。

## 四、工程配置

类型检查跑在哪里、跑多严、和生产构建什么关系，由 `tsconfig.json` 和构建脚本决定。

### 4.1 tsconfig 关键项

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "lib": ["ES2022", "DOM", "DOM.Iterable"],
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "exactOptionalPropertyTypes": true,
    "verbatimModuleSyntax": true,
    "skipLibCheck": true,
    "noEmit": true,
    "baseUrl": ".",
    "paths": { "@/*": ["./src/*"] }
  },
  "include": ["src"]
}
```

| 选项 | 作用 | 建议 |
|---|---|---|
| `target` | 输出语法版本 | 跟浏览器基线一致，ES2022 |
| `lib` | 内置类型库 | 按运行环境选，含 DOM 才有 `document` 类型 |
| `module` / `moduleResolution` | 模块语法与解析 | 打包器项目用 `ESNext` + `Bundler` |
| `noEmit` | 只检查不产出 | 构建交给 Vite，置 `true` |
| `paths` | 路径别名 | 与打包器 `resolve.alias` 保持一致 |
| `skipLibCheck` | 跳过 `.d.ts` 内部检查 | 开启，换取速度，不跳过自己的代码 |
| `isolatedModules` | 每个文件可单独转译 | 打包器场景必须开 |
| `verbatimModuleSyntax` | 强制 `import type` | 开启，避免运行时残留导入 |

`paths` 与打包器别名不一致是高频故障：编辑器能跳转、`tsc` 能过，构建时报「找不到模块」。两边写同一份映射，或者用打包器插件从 `tsconfig` 读别名。

### 4.2 strict 家族

`strict: true` 是一组开关的合集，逐项理解才知道哪些错误被拦住了。

| 子选项 | 拦住的错误 | 典型报错 |
|---|---|---|
| `strictNullChecks` | 空值赋给非空类型 | `Type 'null' is not assignable to type 'string'` |
| `noImplicitAny` | 隐式 `any` 参数 | `Parameter 'x' implicitly has an 'any' type` |
| `strictFunctionTypes` | 函数参数双变 | 回调参数类型不兼容 |
| `strictPropertyInitialization` | 类字段未初始化 | `Property 'x' has no initializer` |
| `strictBindCallApply` | `bind` / `call` 参数错误 | 参数列表不匹配 |
| `useUnknownInCatchVariables` | `catch` 变量当 `any` 用 | `'e' is of type 'unknown'` |

`useUnknownInCatchVariables` 改动面最大。老代码里 `catch (e) { e.message }` 遍地都是，开启后全部报错，正确写法是 `const message = e instanceof Error ? e.message : String(e)`。`throw` 可以抛任何值，不一定是 `Error`，这层判断本来就该有。

这段改动看着啰嗦，但它对上了现实：`throw` 可以抛任何值，不一定是 `Error`。

### 4.3 声明文件

`.d.ts` 只描述类型，不含实现。来源有三类：

| 来源 | 位置 | 维护方 |
|---|---|---|
| 内置库 | `node_modules/typescript/lib/lib.*.d.ts` | TypeScript 官方 |
| 社区类型包 | `node_modules/@types/*` | DefinitelyTyped |
| 包自带 | `package.json` 的 `types` 字段 | 包作者 |
| 项目自写 | `src/types/*.d.ts` | 自己 |

给全局对象补类型：

```ts
// src/types/global.d.ts
export {}

declare global {
  interface Window {
    __ORDER_APP__: { version: string; env: 'dev' | 'prod' }
  }
}
```

`export {}` 让文件成为模块，`declare global` 才能扩展全局。少了这行，整个文件被当成全局脚本，`declare global` 反而报错。

给无类型的包补声明用 `declare module 'legacy-chart' { ... }`，文件放 `src/types/`，`include` 要覆盖到。本地声明与包版本绑定，包升级后接口变了它不会跟着变，`skipLibCheck` 也不会提示，这类包要列一份清单，升级时逐个核对。

### 4.4 与构建工具集成

打包器用 esbuild 或 SWC 转译，只删类型、不做检查。类型错误不会让 `vite build` 失败，这是最常见的漏洞。

```json
{
  "scripts": {
    "dev": "vite",
    "typecheck": "vue-tsc --noEmit",
    "build": "vue-tsc --noEmit && vite build",
    "test": "vitest run"
  }
}
```

```text
$ npm run build

> vue-tsc --noEmit && vite build

src/domain/order.ts:42:18 - error TS2345: Argument of type '"refunding"' is not assignable to parameter of type 'OrderStatus'.

Found 1 error in src/domain/order.ts:42
```

整条链路的分工：

```mermaid
flowchart LR
  A["src/*.ts"] --> B["tsc 或 vue-tsc"]
  A --> C["esbuild 转译"]
  B -->|"类型错误"| D["构建失败"]
  B -->|"通过"| E["无产物 noEmit"]
  C --> F["ESM 代码"]
  F --> G["Rollup 打包"]
  G --> H["dist 产物"]
  E --> I["CI 门禁"]
  H --> J["部署"]
  classDef blue fill:#eff6ff,stroke:#93c5fd,color:#1e3a8a;
  classDef green fill:#ecfdf5,stroke:#86efac,color:#166534;
  classDef amber fill:#fffbeb,stroke:#fcd34d,color:#92400e;
  classDef gray fill:#f8fafc,stroke:#cbd5e1,color:#334155;
  class A amber;
  class B,E gray;
  class C,G green;
  class D,I blue;
  class H,J blue;
```

CI 里单独跑 `typecheck` 有三个好处：失败信息独立、可以并行、本地 `vite dev` 不受影响。`vue-tsc` 与 `tsc` 的差别只在 `.vue` 文件，纯 TS 项目用 `tsc` 更快。

### 4.5 配置的边界

- `skipLibCheck: true` 会跳过所有 `.d.ts` 内部检查，第三方类型冲突不再报错，同时自己的声明写错也难发现；
- `paths` 只影响类型解析，运行时解析交给打包器，两边必须一致；
- `include` 漏掉目录，那里的文件完全不被检查，`vue-tsc` 对 `.vue` 的覆盖依赖这条；
- 类型覆盖率不是 100% 就等于安全，`as` 与 `any` 会让覆盖率数字失真，需要配合 lint 规则限制。

## 五、案例实践

### 5.1 案例背景

一个 B 端订单管理 SaaS，620 家付费客户，客单价 3.87 万元/年（示例）。业务含订单、退款、库存、客户、权限五个模块，订单侧有 5 个状态，退款走申请与审批两个事件，状态与事件的组合共 12 条合法流转。

旧代码用 `string` 表示状态，17 处 `switch` 各自硬编码字符串常量，判空与非法流转靠 `if` 兜底。上一次上线新增「部分退款」状态，改了 13 处，漏了 4 处，其中一处漏在金额回写，导致 26 笔订单的 `paidAmount` 与实际不符（示例）。

目标：状态与流转用类型表达，漏判在编译期报错；接口数据在运行时校验一次；类型检查进 CI 门禁。

### 5.2 案例实操

第一步，把散落的字符串收成一个联合类型，文案字典用 `satisfies` 校验覆盖。

```ts
// src/domain/order-status.ts
export const orderStatusList = ['pending', 'paid', 'shipped', 'completed', 'closed'] as const

export type OrderStatus = (typeof orderStatusList)[number]

export const orderStatusText = {
  pending: '待支付', paid: '已支付', shipped: '已发货',
  completed: '已完成', closed: '已关闭',
} satisfies Record<OrderStatus, string>
```

第二步，用判别联合把事件与结果写清楚，允许的事件集合收进 `allowed` 表。

```ts
// src/domain/order.ts
import type { OrderStatus } from './order-status'

export interface Order {
  readonly id: string
  status: OrderStatus
  amount: number
  paidAmount: number
  refundedAmount: number
}

export type OrderEvent =
  | { type: 'pay'; amount: number }
  | { type: 'ship'; trackingNo: string }
  | { type: 'complete' }
  | { type: 'refund.apply'; reason: string; amount: number }
  | { type: 'refund.approve'; operatorId: string; amount: number }

export type TransitionResult =
  | { ok: true; order: Order }
  | { ok: false; code: 'INVALID_TRANSITION' | 'AMOUNT_MISMATCH'; message: string }

const allowed: Record<OrderStatus, OrderEvent['type'][]> = {
  pending: ['pay'],
  paid: ['ship', 'refund.apply', 'refund.approve'],
  shipped: ['complete', 'refund.apply', 'refund.approve'],
  completed: ['refund.apply', 'refund.approve'],
  closed: [],
}

function fail(code: 'INVALID_TRANSITION' | 'AMOUNT_MISMATCH', message: string): TransitionResult {
  return { ok: false, code, message }
}

export function applyEvent(order: Order, event: OrderEvent): TransitionResult {
  if (!allowed[order.status].includes(event.type)) {
    return fail('INVALID_TRANSITION', `${order.status} 状态不接受 ${event.type}`)
  }

  switch (event.type) {
    case 'pay':
      if (event.amount !== order.amount) {
        return fail('AMOUNT_MISMATCH', '支付金额与订单金额不一致')
      }
      return { ok: true, order: { ...order, status: 'paid', paidAmount: event.amount } }

    case 'ship':
      return { ok: true, order: { ...order, status: 'shipped' } }

    case 'complete':
      return { ok: true, order: { ...order, status: 'completed' } }

    case 'refund.apply':
      if (event.amount > order.paidAmount - order.refundedAmount) {
        return fail('AMOUNT_MISMATCH', '退款金额超过可退余额')
      }
      return { ok: true, order }

    case 'refund.approve': {
      const refundedAmount = order.refundedAmount + event.amount
      const status: OrderStatus = refundedAmount >= order.paidAmount ? 'closed' : order.status
      return { ok: true, order: { ...order, refundedAmount, status } }
    }
  }
}
```

`allowed` 表的类型是 `Record<OrderStatus, OrderEvent['type'][]>`，新增状态时这张表少一个键就报错；`switch` 少一个分支，函数缺少返回值，同样报错。

第三步，接口数据在边界处校验，类型检查进 CI。

```ts
// src/api/order.ts
import { z } from 'zod'
import { orderStatusList } from '@/domain/order-status'
import type { Order } from '@/domain/order'

const OrderSchema = z.object({
  id: z.string(),
  status: z.enum(orderStatusList),
  amount: z.number().int().nonnegative(),
  paidAmount: z.number().int().nonnegative(),
  refundedAmount: z.number().int().nonnegative(),
})

export async function fetchOrder(id: string): Promise<Order> {
  const res = await fetch(`/api/orders/${id}`)
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const raw: unknown = await res.json()
  return OrderSchema.parse(raw)
}
```

`z.enum(orderStatusList)` 与联合类型共用同一个数组，新增状态只改一处。解析失败时 `ZodError` 带字段路径，比 `as Order` 之后在页面上看到 `undefined` 好定位。

```json
{
  "scripts": {
    "typecheck": "vue-tsc --noEmit && tsc -p tsconfig.node.json --noEmit",
    "build": "npm run typecheck && vite build"
  }
}
```

状态迁移的完整形状：

```mermaid
stateDiagram-v2
  state "N1 待支付" as N1
  state "N2 已支付" as N2
  state "N3 已发货" as N3
  state "N4 已完成" as N4
  state "N5 已关闭" as N5
  [*] --> N1
  N1 --> N2: "支付成功"
  N1 --> N5: "超时关闭"
  N2 --> N3: "发货"
  N2 --> N5: "整单退款"
  N3 --> N4: "确认收货"
  N3 --> N5: "拒收退款"
  N4 --> N5: "售后退款"
  N5 --> [*]
```

改动集中在五个文件：

| 改动 | 之前 | 之后 |
|---|---|---|
| 状态定义 | 17 处字符串字面量 | 1 个 `as const` 数组 + 联合类型 |
| 状态文案 | 3 份重复字典 | 1 份 `satisfies Record<OrderStatus, string>` |
| 流转判断 | 各页面 `if` 兜底 | `applyEvent` 统一返回判别联合 |
| 接口数据 | `as Order` 直接断言 | `zod` 解析后返回 |
| 检查时机 | 运行时看日志 | 编译期 + CI 门禁 |

### 5.3 案例结果

```text
状态字面量散落点        17 处 → 1 处
新增状态需改动文件      13 个 → 4 个
漏改分支的发现方式      上线后对账 → 编译期报错
退款相关线上缺陷        5 起/季度 → 0 起/季度（示例）
类型覆盖率              61% → 97%（type-coverage）
类型检查耗时            6.2s（增量）／38s（全量）（示例）
构建总耗时              42s → 52s（新增 vue-tsc --noEmit）
接口字段不匹配          平均 3.4 天被发现 → 请求发出即失败（示例）
```
