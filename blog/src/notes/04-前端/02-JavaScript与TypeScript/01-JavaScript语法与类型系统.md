---
title: "JavaScript语法与类型系统"
category: "04-前端"
---

# JavaScript语法与类型系统

> 从七种原始类型、类型转换与判等，讲到词法作用域、闭包与 this，再到原型链、class 与 ESM 模块。
>
> 学完能解释一段代码为什么得出这个值，并把散落的业务计算收进可测试的模块。

## 一、类型与值

JavaScript 的值分两类：原始类型与对象。两类的存储方式、比较方式、复制方式都不同，混用是大量线上问题的来源。

### 1.1 七种原始类型

原始类型有七种，值本身不可变，赋值时复制整个值。

```js
typeof 'A-1001'        // 'string'
typeof 1280.5          // 'number'
typeof true            // 'boolean'
typeof undefined       // 'undefined'
typeof null            // 'object'
typeof Symbol('id')    // 'symbol'
typeof 10n             // 'bigint'
```

```text
string    number    boolean    undefined    null    symbol    bigint
```

| 类型 | 字面量示例 | `typeof` 结果 | 边界 |
|---|---|---|---|
| string | `'订单'`、`` `#${id}` `` | `'string'` | UTF-16 编码，`length` 按码元计 |
| number | `1280.5`、`0x10`、`NaN` | `'number'` | IEEE 754 双精度，整数安全范围 ±2^53-1 |
| boolean | `true`、`false` | `'boolean'` | 只有两个字面量 |
| undefined | `undefined` | `'undefined'` | 未赋值、缺参数、缺属性都得到它 |
| null | `null` | `'object'` | 历史遗留，判断要用 `=== null` |
| symbol | `Symbol('id')` | `'symbol'` | 每次调用都产生新值，可作对象键 |
| bigint | `10n`、`BigInt('10')` | `'bigint'` | 不能与 number 直接混算 |

`typeof null` 返回 `'object'` 是 1995 年实现留下的结果，规范为了兼容一直保留。判断 null 用 `value === null`，判断对象用 `value !== null && typeof value === 'object'`。

原始类型没有属性，访问 `'abc'.length` 时引擎临时装箱成 String 对象，取完即丢。这个机制让字符串看起来像对象，但 `'abc'.foo = 1` 不会留下任何东西，随后读取 `'abc'.foo` 得到 undefined。

### 1.2 对象与引用

对象是属性的集合，变量里存的是引用。赋值复制的是引用，不是对象本身。

```js
const a = { total: 100 }
const b = a
b.total = 200
console.log(a.total) // 200
```

原始类型赋值复制值本身，改一处不影响另一处。对象、数组、函数赋值复制引用地址，两个变量指向同一块内存，改一处另一处同步可见。浅拷贝 `{ ...obj }` 只复制第一层，嵌套对象仍共享；深拷贝 `structuredClone` 复制整棵结构，互不影响。

深拷贝的边界：`structuredClone` 不支持函数、`Symbol`、DOM 节点，遇到会抛 `DataCloneError`。带函数的配置对象只能用库或手写递归。

```js
const order = { id: 'A-1001', amount: 1280, tags: ['加急'] }
const copy = structuredClone(order)
copy.tags.push('退款')
console.log(order.tags.length) // 1
console.log(copy.tags.length)  // 2
```

`Object.freeze` 只冻结第一层，嵌套对象仍可改。需要整棵不可变时逐层冻结，或改用不可变数据结构。

### 1.3 类型转换

转换分显式与隐式。显式用 `Number()`、`String()`、`Boolean()`，隐式发生在运算符两侧类型不一致时。

```js
Number('')          // 0
Number(' 12 ')      // 12
Number('12px')      // NaN
Number(null)        // 0
Number(undefined)   // NaN
String(null)        // 'null'
Boolean('0')        // true
Boolean('')         // false
```

转换结果有几条容易记错的：空串转数字是 0，转布尔是 false；`'0'` 转数字是 0，转布尔是 true；`null` 转数字是 0，`undefined` 转数字是 NaN；空数组转数字是 0、转字符串是空串，`[1]` 转数字是 1；普通对象转数字是 NaN，转字符串是 `'[object Object]'`。

`+` 是唯一既做加法又做拼接的运算符。任一侧是字符串，结果就是字符串；两侧都不是字符串，按数值相加。

```js
1 + '2'      // '12'
1 + 2 + '3'  // '33'
'1' + 2 + 3  // '123'
[] + {}      // '[object Object]'
```

对象转原始值走 `Symbol.toPrimitive`，没有就走 `valueOf` 再走 `toString`。`[]` 的 `valueOf` 返回自身，`toString` 返回空串，所以 `[] + {}` 等价于 `'' + '[object Object]'`。

边界：表单值、URL 参数、`localStorage` 读出来全是字符串。`'0'` 转布尔是 true，做开关判断前先显式转换，不要依赖隐式规则。

### 1.4 判等

`==` 会先做类型转换再比较，`===` 不做转换，`Object.is` 在 `===` 基础上修正两个特例。

```js
NaN === NaN            // false
Object.is(NaN, NaN)    // true
0 === -0               // true
Object.is(0, -0)       // false
'1' == 1               // true
null == undefined      // true
null == 0              // false
```

| 写法 | 结果 | 说明 |
|---|---|---|
| `NaN === NaN` | false | NaN 与任何值都不相等 |
| `Object.is(NaN, NaN)` | true | 同值判断 |
| `0 === -0` | true | 正负零相等 |
| `Object.is(0, -0)` | false | 同值判断区分正负零 |
| `'1' == 1` | true | 字符串转数字 |
| `null == undefined` | true | 规范特例，仅此一对 |
| `null == 0` | false | null 不转数字 |
| `[] == false` | true | 两侧都转成 0 |
| `{} == {}` | false | 引用不同 |

工程约定是统一用 `===`，需要判断 NaN 用 `Number.isNaN`，需要区分正负零用 `Object.is`。`==` 只在一种场景保留：`value == null` 同时覆盖 `null` 与 `undefined`。

```js
function normalizeAmount(value) {
  if (value == null) return 0
  const n = Number(value)
  return Number.isFinite(n) ? n : 0
}
```

`Number.isFinite` 不转换类型，`isFinite('12')` 会先转成 12 再返回 true。校验入口用前者。

## 二、作用域与函数

作用域决定一个变量在哪段代码里可见。JavaScript 用词法作用域，看代码写在哪，不看在哪调用。

### 2.1 词法作用域与提升

```js
var a = 1
let b = 2

function outer() {
  console.log(a) // 1
  console.log(b) // 2
}
```

函数在定义时就记住了外层的作用域链，与调用位置无关。提升是另一回事：声明在代码执行前先被处理。

```js
console.log(a) // undefined
var a = 1

console.log(b) // ReferenceError: Cannot access 'b' before initialization
let b = 2

f() // 'ok'，函数声明整体提升
function f() { console.log('ok') }
```

| 声明 | 提升行为 | 初始化时机 | 重复声明 |
|---|---|---|---|
| `var` | 提升到函数或全局顶部 | 声明处赋 undefined | 允许 |
| `let` | 提升但不初始化，进入暂时性死区 | 声明语句执行时 | 同作用域报错 |
| `const` | 同 `let` | 声明语句执行时，必须赋值 | 同作用域报错 |
| `function` | 整体提升，含函数体 | 进入作用域即可调用 | 后声明覆盖前者 |
| `class` | 提升但不初始化 | 声明语句执行时 | 同作用域报错 |

`let` 与 `const` 的「提升但不初始化」表现为暂时性死区（TDZ）。从作用域开始到声明语句之间访问，抛 `ReferenceError`，而不是得到 undefined。这个设计让「先用后声明」从静默错误变成显式报错。

块级作用域的范围是花括号：

```js
{
  let blockScoped = 1
}
console.log(typeof blockScoped) // 'undefined'，不是 'number'
```

`typeof` 对未声明的变量返回 `'undefined'` 而不报错，对 TDZ 中的变量仍然抛错。两者不能混为一谈。

```js
console.log(typeof notDeclared) // 'undefined'
console.log(typeof tdz)         // ReferenceError
let tdz = 1
```

### 2.2 闭包

闭包是函数与其词法环境的组合。函数被返回、被传递之后，仍然能访问定义时所在作用域的变量。

```js
function createCounter() {
  let count = 0
  return {
    inc() { return ++count },
    value() { return count }
  }
}

const c = createCounter()
c.inc()
c.inc()
console.log(c.value()) // 2
```

`count` 不在任何全局对象上，外部无法直接改写，只能通过 `inc` 与 `value` 操作。这是模块私有状态的基础写法。

闭包保存的是变量本身，不是取值那一刻的快照：

```js
const fns = []
for (var i = 0; i < 3; i++) {
  fns.push(() => i)
}
console.log(fns.map(fn => fn())) // [3, 3, 3]
```

`var` 只有一个 `i`，三个函数共享它，循环结束时 `i` 是 3。改成 `let`，每次迭代产生新的绑定：

```js
const fns = []
for (let i = 0; i < 3; i++) {
  fns.push(() => i)
}
console.log(fns.map(fn => fn())) // [0, 1, 2]
```

闭包与内存：被闭包引用的变量不会被回收。长时间存活的回调持有大对象时，内存会持续增长。

```js
function attach(order) {
  const snapshot = new Array(1e5).fill(order.id)
  return () => snapshot.length
}
```

`snapshot` 在返回的函数被丢弃前一直存在。只需要 `order.id` 时，先取出字符串再返回函数，不要闭包整个大对象。

### 2.3 this 绑定

`this` 的值由调用方式决定，与定义位置无关（箭头函数除外）。优先级从低到高：默认绑定、隐式绑定、显式绑定、new 绑定。

```js
function show() {
  console.log(this?.label)
}

const obj = { label: '订单', show }

show()              // undefined，严格模式下 this 是 undefined
obj.show()          // '订单'，隐式绑定
show.call({ label: '退款' })  // '退款'，显式绑定
new show()          // undefined，this 是新对象，没有 label
```

| 绑定方式 | 写法 | `this` 指向 |
|---|---|---|
| 默认 | `fn()` | 严格模式 undefined，非严格模式全局对象 |
| 隐式 | `obj.fn()` | `obj`，只看调用点最后一个点 |
| 显式 | `fn.call(o)` / `apply` / `bind` | 传入的对象 |
| new | `new Fn()` | 新创建的实例 |
| 箭头函数 | `() => this.x` | 定义时外层的 this，无法改变 |

隐式绑定容易丢失：

```js
const order = {
  id: 'A-1001',
  print() { console.log(this?.id) }
}

const print = order.print
print() // undefined

setTimeout(order.print, 0) // undefined
```

方法被单独取出后，调用点是 `print()`，隐式绑定消失。修复方式有三种：`order.print.bind(order)`、在类字段里写成箭头函数、在回调里写成 `() => order.print()`。

```js
const bound = order.print.bind(order)
bound() // 'A-1001'
```

`bind` 返回新函数，`this` 固定且不能再被 `call` 覆盖。需要保留参数时用 `bind(null, arg)` 做偏函数。

### 2.4 箭头函数

箭头函数没有自己的 `this`、`arguments`、`super`、`new.target`，也不能作构造函数。

```js
const counter = {
  count: 0,
  start() {
    setInterval(() => {
      this.count++
    }, 1000)
  }
}
```

`start` 里的箭头函数捕获的是 `start` 的 `this`，也就是 `counter`。换成 `function () {}`，回调里的 `this` 在严格模式下是 undefined，`this.count++` 直接抛错。

| 能力 | 普通函数 | 箭头函数 |
|---|---|---|
| 自己的 `this` | 有 | 无，取外层 |
| `arguments` | 有 | 无，用剩余参数 |
| `new` 调用 | 可以 | 抛 TypeError |
| `prototype` 属性 | 有 | 无 |
| 方法简写 | 适合 | 不适合，`this` 不对 |
| 回调 | 需要 bind 或暂存 this | 直接写 |

边界：对象方法、原型方法、需要 `arguments` 的函数，用普通函数；回调、数组处理、需要固定外层 `this` 的场景，用箭头函数。类字段写成箭头函数可以让方法在解构后仍保留 `this`，代价是每个实例都持有一份函数副本。

## 三、对象与原型

JavaScript 的继承靠原型链，class 只是这套机制的语法糖。

### 3.1 原型链

每个对象有一个内部链接 `[[Prototype]]`，指向另一个对象或 null。读取属性时沿着这条链向上找，找到即停。

```js
const base = { currency: 'CNY' }
const order = Object.create(base)
order.id = 'A-1001'

console.log(order.id)        // 'A-1001'，自有属性
console.log(order.currency)  // 'CNY'，来自原型
console.log(Object.getPrototypeOf(order) === base) // true
```

```mermaid
flowchart LR
  I["order 实例"] --> B["base 原型对象"]
  B --> O["Object.prototype"]
  O --> N["null"]
  I --> P1["id = A-1001 自有"]
  B --> P2["currency = CNY"]
  O --> P3["hasOwnProperty 等方法"]
  classDef blue fill:#eff6ff,stroke:#93c5fd,color:#1e3a8a;
  classDef green fill:#ecfdf5,stroke:#86efac,color:#166534;
  classDef amber fill:#fffbeb,stroke:#fcd34d,color:#92400e;
  classDef gray fill:#f8fafc,stroke:#cbd5e1,color:#334155;
  class I,B,O blue;
  class P1,P2,P3 green;
  class N gray;
```

| 操作 | 查找范围 | 典型用途 |
|---|---|---|
| `obj.key` | 自身 + 原型链 | 读属性 |
| `Object.hasOwn(obj, 'key')` | 仅自身 | 判断自有属性 |
| `'key' in obj` | 自身 + 原型链 | 判断可访问性 |
| `Object.keys(obj)` | 仅自身可枚举 | 遍历 |
| `for...in` | 自身 + 原型链可枚举 | 遍历，需配 `hasOwn` |
| `Object.getPrototypeOf(obj)` | 返回原型 | 检查链路 |

`in` 会把原型上的属性算进来，`Object.hasOwn` 不会。遍历业务对象时用后者，避免把 `toString` 一类原型方法当成数据。

`instanceof` 检查构造函数的 `prototype` 是否在对象的原型链上：

```js
class Order {}
const o = new Order()
console.log(o instanceof Order)        // true
console.log(o instanceof Object)       // true
console.log(Object.create(null) instanceof Object) // false
```

`Object.create(null)` 创建的对象没有原型，适合做字典。代价是它没有 `hasOwnProperty`、`toString`，调用前要用 `Object.hasOwn` 或先判断方法是否存在。

### 3.2 class 与继承

```js
class Order {
  #status = 'pending'
  static count = 0

  constructor(id, amount) {
    this.id = id
    this.amount = amount
    Order.count++
  }

  get paid() {
    return this.#status === 'paid'
  }

  pay() {
    this.#status = 'paid'
    return this
  }
}

const o = new Order('A-1001', 1280)
o.pay()
console.log(o.paid, Order.count) // true 1
```

| 成员 | 挂在哪 | 访问方式 |
|---|---|---|
| 实例字段 | 每个实例 | `this.field` |
| `#private` 字段 | 每个实例，类外不可见 | 仅类内 `this.#field` |
| 原型方法 | `Order.prototype` | 实例共享 |
| `get` / `set` | 原型上的访问器 | 像属性一样读写 |
| `static` | 构造函数本身 | `Order.count` |

class 的 `extends` 建立两条链：实例的原型链指向父类原型，子类构造函数的原型链指向父类构造函数。

```js
class RefundOrder extends Order {
  constructor(id, amount, reason) {
    super(id, amount)
    this.reason = reason
  }

  pay() {
    throw new Error('退款单不可支付')
  }
}

const r = new RefundOrder('A-1002', 320, '质量问题')
console.log(r instanceof RefundOrder, r instanceof Order) // true true
```

`super()` 必须在访问 `this` 之前调用。子类没有写构造函数时，引擎自动补一个 `constructor(...args) { super(...args) }`。

class 与函数声明的提升不同：class 有 TDZ，声明前使用抛 `ReferenceError`。

```js
new Order() // ReferenceError: Cannot access 'Order' before initialization
class Order {}
```

边界：class 的方法不可枚举，`Object.keys(Order.prototype)` 返回空数组；用函数写原型方法时可枚举。做序列化时不要指望 `JSON.stringify` 带出方法。

### 3.3 属性描述符

每个属性有四个描述符：`value`、`writable`、`enumerable`、`configurable`。用对象字面量定义时，四个都是 true；用 `Object.defineProperty` 定义时，没写的默认 false。

```js
const order = {}
Object.defineProperty(order, 'id', { value: 'A-1001' })

console.log(order.id)           // 'A-1001'
console.log(Object.keys(order)) // []，enumerable 为 false
console.log(Object.getOwnPropertyDescriptor(order, 'id'))
// { value: 'A-1001', writable: false, enumerable: false, configurable: false }

order.id = 'A-9999' // TypeError: Cannot assign to read only property
delete order.id     // TypeError: Cannot delete property
```

两行都会抛错，属性的值保持不变。非严格模式下不抛错，但赋值与删除同样不生效。

| 描述符 | 默认值（defineProperty） | 作用 |
|---|---|---|
| `value` | undefined | 属性值 |
| `writable` | false | 可否用赋值改写 |
| `enumerable` | false | 是否出现在 `for...in`、`Object.keys` |
| `configurable` | false | 可否删除、可否改描述符 |
| `get` / `set` | undefined | 访问器，与 value 互斥 |

访问器写法：

```js
const account = {
  _balance: 0,
  get balance() { return this._balance },
  set balance(v) {
    if (v < 0) throw new RangeError('余额不能为负')
    this._balance = v
  }
}
```

`Object.preventExtensions` 禁止新增属性，已有属性可改可删；`Object.seal` 在此之上禁止删除，属性值仍可改；`Object.freeze` 连值也禁止改。三者都只作用于自身属性，不递归。

边界：严格模式下改冻结属性抛 `TypeError`，非严格模式静默失败。模块代码默认是严格模式，所以冻结后的赋值会直接报错，而不是悄悄不生效。

### 3.4 复制与不可变更新

业务代码里的对象更新有两条路线：原地改，或复制出新对象。

```js
// 原地改：引用不变，依赖它的组件拿不到变化信号
order.status = 'paid'

// 复制：产生新引用，便于比较
const next = { ...order, status: 'paid' }
```

浅拷贝只复制第一层。嵌套结构要逐层展开：

```js
const next = {
  ...order,
  customer: { ...order.customer, level: 'vip' },
  items: order.items.map(item =>
    item.id === targetId ? { ...item, qty: 2 } : item
  )
}
```

`structuredClone` 适合一次性深拷贝，遇到循环引用也能处理：复制结果是一棵新结构，内部的自引用指向新的根，不再指向原对象。

边界：展开运算符只复制自有可枚举属性，不复制原型与描述符。需要保留 getter、原型时，用 `Object.create(Object.getPrototypeOf(obj), Object.getOwnPropertyDescriptors(obj))`。

## 四、模块

模块解决命名冲突与依赖管理。ESM 与 CJS 的差别不只是语法，加载时机、绑定方式、静态分析能力都不同。

### 4.1 ESM 与 CJS

```js
// ESM：导出
export const CURRENCY = 'CNY'
export function toCents(yuan) {
  return Math.round(yuan * 100)
}
export default class OrderTotal {}

// ESM：导入
import OrderTotal, { toCents, CURRENCY } from './money.js'
```

```js
// CJS：导出
const CURRENCY = 'CNY'
function toCents(yuan) {
  return Math.round(yuan * 100)
}
module.exports = { CURRENCY, toCents }

// CJS：导入
const { toCents } = require('./money')
```

| 维度 | ESM | CJS |
|---|---|---|
| 语法 | `import` / `export` | `require` / `module.exports` |
| 加载时机 | 静态解析，导入提升 | 运行时同步执行 |
| 绑定方式 | 活绑定，导出变化能同步 | 值拷贝，导出后改原变量不同步 |
| 顶层 `this` | undefined | `module.exports` |
| 严格模式 | 默认开启 | 默认关闭 |
| 顶层 await | 支持 | 不支持 |
| 循环依赖 | 绑定提升，访问未初始化抛错 | 返回未完成的 exports 对象 |

ESM 的活绑定：

```js
// counter.js
export let count = 0
export function inc() { count++ }

// main.js
import { count, inc } from './counter.js'
inc()
console.log(count) // 1
```

CJS 里同样的写法拿到的是 0，因为 `require` 时把值复制进了局部变量。

```js
// counter.cjs
let count = 0
module.exports = { count, inc() { count++ } }

// main.cjs
const { count, inc } = require('./counter.cjs')
inc()
console.log(count) // 0
```

ESM 的导入必须在顶层，不能写在 `if` 里。需要条件加载时用动态导入：

```js
const { exportOrders } = await import('./export.js')
```

动态导入返回 Promise，`export.js` 被单独打成一个 chunk，首屏不加载。

### 4.2 循环依赖

两个模块互相导入时，执行顺序决定谁先拿到未完成的对象。

```mermaid
flowchart TD
  A["order.js 开始执行"] --> B["import refund.js"]
  B --> C["refund.js 开始执行"]
  C --> D["import order.js 取绑定"]
  D --> E["order.js 尚未完成 绑定存在但未初始化"]
  E --> F["refund.js 顶层访问该绑定"]
  F --> G["ReferenceError 或 undefined"]
  C --> H["refund.js 导出完成"]
  H --> I["order.js 继续执行"]
  classDef blue fill:#eff6ff,stroke:#93c5fd,color:#1e3a8a;
  classDef green fill:#ecfdf5,stroke:#86efac,color:#166534;
  classDef amber fill:#fffbeb,stroke:#fcd34d,color:#92400e;
  classDef gray fill:#f8fafc,stroke:#cbd5e1,color:#334155;
  class A,C blue;
  class E,G amber;
  class H,I green;
  class B,D,F gray;
```

```js
// order.js
import { refundTotal } from './refund.js'
export const orderTotal = 1280
export function total() {
  return orderTotal - refundTotal()
}

// refund.js
import { orderTotal } from './order.js'
export function refundTotal() {
  return orderTotal * 0.1
}
```

这段代码在 ESM 下能跑，因为 `refundTotal` 只在函数体里访问 `orderTotal`，调用时 `order.js` 已执行完。把访问提到顶层就崩：

```js
// refund.js
import { orderTotal } from './order.js'
export const refund = orderTotal * 0.1 // ReferenceError
```

CJS 下同样位置得到 `undefined`，不报错，后续算出 `NaN`。这种错误更难查，因为不抛出。

排查手段：用依赖图工具看环，或把共享部分抽到第三个模块。抽出的模块只能被依赖，不能反向依赖业务模块。

### 4.3 tree shaking

tree shaking 依赖 ESM 的静态结构：导入导出在顶层、名字是字面量，打包器才能判断哪些导出没被用到。

```js
// utils.js
export function toCents(yuan) { return Math.round(yuan * 100) }
export function formatDate(d) { return d.toISOString().slice(0, 10) }
export function debugDump(obj) { console.log(JSON.stringify(obj)) }

// main.js
import { toCents } from './utils.js'
console.log(toCents(12.8))
```

```text
产物体积   三个函数全量 4.2KB   tree shaking 后 1.1KB
debugDump   保留              移除
formatDate  保留              移除
```

| 条件 | 说明 |
|---|---|
| 使用 ESM | CJS 的 `module.exports` 无法静态分析 |
| 顶层导入导出 | 动态拼出的名字无法判断 |
| 无副作用 | 模块顶层不写 `window.x = 1`、不注册全局监听 |
| 声明 `sideEffects` | `package.json` 标 `false`，或列出有副作用的文件 |
| 生产模式 | 开发模式保留调试代码与完整模块 |

`sideEffects: false` 是告诉打包器「这个包的模块被导入但没有被使用，可以整块删掉」。声明错了会删掉必要的样式导入：

```json
{
  "sideEffects": ["*.css", "./src/polyfill.js"]
}
```

边界：tree shaking 只删除未被引用的导出，不删除被引用函数内部的死代码。函数内部的无用分支交给压缩器的 DCE 处理，两者不是一回事。

## 五、案例实践

### 5.1 案例背景

B 端订单管理 SaaS，620 家付费客户，客单价 3.87 万元/年（示例）。订单金额计算散落在列表页、详情页、导出脚本三处：列表页按行求和，详情页重算优惠，导出脚本再算一遍税。

三处口径不一致，同一张订单在三个地方出现分位差异，最大差 0.03 元（示例）。财务对账时按导出结果为准，客服按详情页答复客户，两边数字对不上。

目标：把金额计算收进一个模块，统一以「分」为整数运算，三处调用同一份实现，并让导出脚本能只打包计算部分。

### 5.2 案例实操

第一步，拆模块。按职责分五个文件，依赖方向单向。

```text
src/order/
  money.js        分与元的转换、四舍五入
  discount.js     优惠券与满减分摊
  tax.js          税率计算
  total.js        汇总行小计、优惠、税、应付
  index.js        对外入口，只导出必要符号
```

| 模块 | 职责 | 导出 |
|---|---|---|
| `money.js` | 元转分、分转元、按分取整 | `toCents`、`fromCents`、`roundCents` |
| `discount.js` | 优惠金额按行分摊，余数给最后一行 | `allocateDiscount` |
| `tax.js` | 按不含税金额与税率算税 | `calcTax` |
| `total.js` | 汇总订单，返回结构化结果 | `calcOrderTotal` |
| `index.js` | 对外入口 | `calcOrderTotal`、`fromCents` |

第二步，把浮点运算换成整数分。

```js
// money.js
export const toCents = yuan =>
  Math.round(Number((Number(yuan) * 100).toFixed(6)))
export const fromCents = cents => cents / 100
export const roundCents = n => Math.round(n)
```

```js
// 反例：直接用元做浮点加法
0.1 + 0.2                     // 0.30000000000000004
1.005 * 100                   // 100.49999999999999

// 正例：转成分再算
toCents(0.1) + toCents(0.2)   // 30
toCents(1.005)                // 101
```

```text
0.1 + 0.2          0.30000000000000004
30 / 100           0.3
1.005 * 100        100.49999999999999
Math.round(1.005*100)  100
toCents(1.005)     101
```

`Math.round(1.005 * 100)` 得到 100，因为乘积实际是 100.49999999999999。先乘 100、保留 6 位小数、再取整，可以绕开这类二进制误差。更稳的边界是接口直接返回整数分，前端不做元转分。

第三步，汇总与导出。

```js
// total.js
import { toCents, roundCents } from './money.js'
import { allocateDiscount } from './discount.js'
import { calcTax } from './tax.js'

export function calcOrderTotal(order) {
  const lines = order.items.map(item => ({
    id: item.id,
    subtotal: roundCents(toCents(item.price) * item.qty)
  }))

  const subtotal = lines.reduce((sum, l) => sum + l.subtotal, 0)
  const discount = allocateDiscount(subtotal, order.coupon, lines)
  const taxable = subtotal - discount.total
  const tax = calcTax(taxable, order.taxRate)

  return {
    subtotal,
    discount: discount.total,
    tax,
    payable: taxable + tax,
    lines: discount.lines
  }
}
```

```js
// index.js
export { calcOrderTotal } from './total.js'
export { fromCents } from './money.js'
```

```js
// 调用方
import { calcOrderTotal, fromCents } from '@/order'

const result = calcOrderTotal(order)
console.log(fromCents(result.payable)) // 1280
```

对外入口只导出两个符号，内部模块不被页面直接引用，换实现时改一处。

### 5.3 案例结果

```text
金额口径        3 处各自实现      1 处统一实现
金额表示        浮点元            整数分
分位差异        最大 0.03 元      0 元
计算 1000 行    3.1ms             1.4ms
单测用例        12 例             46 例
模块数          1 个工具文件      5 个模块
首屏 JS         92KB              74KB
循环依赖        2 处              0 处
```
