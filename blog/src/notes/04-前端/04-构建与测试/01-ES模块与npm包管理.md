---
title: "ES模块与npm包管理"
category: "04-前端"
---

# ES模块与npm包管理

> 从 ESM、CJS、UMD 三种模块规范讲到 npm 与 pnpm 的依赖树、锁文件与 workspace，再到依赖版本、peer 依赖、包发布与语义化版本。
>
> 学完能判断一份代码该用哪种模块格式、一个依赖该放进哪一类、一个内部工具包怎么拆出来并稳定发布。

## 一、模块规范

JavaScript 在语言层面长期没有模块系统。CJS 由 Node 补上，AMD 由 RequireJS 补上，ESM 到 ES2015 才进入标准。新代码默认写 ESM，但读旧代码、发 npm 包、配构建工具时，三种规范都会遇到。

### 1.1 三种规范的边界

ESM 的结构是静态的：`import` 与 `export` 只能出现在模块顶层，导入哪些名字、导出哪些名字在解析阶段就确定。CJS 的 `require` 是普通函数调用，可以写在条件分支里，模块路径可以是运行时拼出来的字符串。UMD 不是新规范，是一段包装代码，按运行环境依次尝试 CJS、AMD、全局变量。

```js
// counter.mjs
export let count = 0
export function increment() {
  count += 1
}
```

```js
// main.mjs
import { count, increment } from './counter.mjs'
increment()
console.log(count)
```

```text
1
```

ESM 导出的是绑定，不是值的快照。`increment` 修改了模块内部的 `count`，导入方读到的 `count` 跟着变。

CJS 的导出是对象属性，`require` 返回同一个对象；模块内部变量与导出属性是两份存储，修改内部变量不会自动回写：

```js
// counter.cjs
let count = 0
exports.count = count
exports.increment = () => {
  count += 1
}
```

```js
// main.cjs
const counter = require('./counter.cjs')
counter.increment()
console.log(counter.count)
```

```text
0
```

`counter.count` 在 `require` 返回时就是 0，后续自增只改了闭包里的局部变量，没有回写到 `exports` 对象上。这个差别决定了迁移时的写法：依赖导出值实时变化的代码，迁到 CJS 需要改成取值函数或 getter。

| 维度 | ESM | CJS | UMD |
|---|---|---|---|
| 标准来源 | ECMAScript 2015 | Node.js 模块规范 | 社区约定，非正式标准 |
| 语法 | `import` / `export` | `require` / `module.exports` | 包装函数判断环境 |
| 解析时机 | 解析阶段静态确定 | 执行到 `require` 时 | 加载时判断 |
| 导出绑定 | 活绑定 | 对象属性，内部变量变化不回写 | 取决于包装实现 |
| 浏览器直接运行 | 支持，需 `type="module"` | 不支持 | 支持，挂到全局变量 |
| Tree shaking | 可做 | 难做 | 难做 |
| 循环依赖 | 先链接后求值，行为可预期 | 返回未完成对象 | 同 CJS |
| 典型场景 | 新项目、库的现代入口 | Node 旧代码、部分工具链 | CDN 直引、老浏览器 |

ESM 的加载分四步：解析入口、递归解析静态导入、链接绑定、求值。CJS 是执行到 `require` 才去读文件，读到的模块先包进一个函数再执行，执行结果放进缓存。

```mermaid
flowchart LR
  A["ESM 入口"] --> B["解析 import 声明"]
  B --> C["构建完整模块图"]
  C --> D["链接 建立绑定"]
  D --> E["自底向上求值"]
  F["CJS 执行 require"] --> G["读取文件 包装为函数"]
  G --> H["执行并写入缓存"]
  H --> F
  classDef blue fill:#eff6ff,stroke:#93c5fd,color:#1e3a8a;
  classDef green fill:#ecfdf5,stroke:#86efac,color:#166534;
  classDef amber fill:#fffbeb,stroke:#fcd34d,color:#92400e;
  classDef gray fill:#f8fafc,stroke:#cbd5e1,color:#334155;
  class A,F amber;
  class B,C,D,E green;
  class G,H blue;
```

模块图在求值前已经完整，所以 ESM 的循环依赖能提前发现缺失的导出；CJS 的循环依赖只能拿到当时已执行的部分，属性可能是 `undefined`。

### 1.2 语法与静态分析

两种规范的日常写法一一对应，迁移时按表替换即可。

| 需求 | ESM | CJS |
|---|---|---|
| 默认导出 | `export default fn` | `module.exports = fn` |
| 具名导出 | `export const a = 1` | `exports.a = 1` |
| 默认导入 | `import fn from './m.js'` | `const fn = require('./m.js')` |
| 具名导入 | `import { a } from './m.js'` | `const { a } = require('./m.js')` |
| 整体导入 | `import * as ns from './m.js'` | `const ns = require('./m.js')` |
| 转导出 | `export { a } from './m.js'` | `Object.assign(exports, require('./m.js'))` |
| 动态加载 | `await import('./m.js')` | `require('./m.js')` |
| 当前文件路径 | `import.meta.url` | `__filename` |

静态结构带来两个直接收益。构建工具不需要执行代码就能画出模块图，未被引用的导出可以在打包时删掉；导入名写错在构建阶段就报错，不会拖到运行时。CJS 的 `require` 可以出现在任意分支，导出是对象属性，打包器只能保守地保留整块代码。

动态 `import()` 是 ESM 里唯一保留运行时能力的入口，返回 Promise，适合路由级拆分与条件加载：

```js
async function loadExporter(format) {
  if (format === 'xlsx') {
    const mod = await import('./export-xlsx.js')
    return mod.exportOrders
  }
  const mod = await import('./export-csv.js')
  return mod.exportOrders
}

const exportOrders = await loadExporter('xlsx')
console.log(typeof exportOrders)
```

```text
function
```

`import()` 的路径同样可以做静态分析，构建工具会把它拆成独立 chunk；变量拼接的路径无法预知，打包器只能保留原样或报警告。需要完全动态的路径时，用 `import.meta.glob` 这类工具函数在构建期生成映射。

`import.meta` 是 ESM 的元信息对象，Node 与 Vite 都提供扩展字段：

```js
console.log(import.meta.url)
console.log(import.meta.dirname)
console.log(import.meta.env?.MODE)
```

```text
file:///repo/packages/order-core/src/index.js
/repo/packages/order-core/src
development
```

`import.meta.dirname` 从 Node 20.11 起可用，更早的版本要用 `fileURLToPath(import.meta.url)` 再取目录。

### 1.3 互操作与迁移故障

两套规范长期共存，互操作规则是迁移时的主要故障源。

| 场景 | 行为 | 处理方式 |
|---|---|---|
| ESM 导入 CJS | 默认导入指向 `module.exports` | 具名导入依赖静态分析，复杂导出先取默认再解构 |
| CJS 加载 ESM | 旧版 Node 报 `ERR_REQUIRE_ESM` | 升级 Node，或改成 `await import()` |
| 扩展名与目录 | ESM 不做补全，不读目录索引 | 路径写全，如 `./format.js` |
| `__dirname` | ESM 中不存在 | 用 `import.meta.dirname` 或 `fileURLToPath` |
| 顶层 `this` | ESM 中为 `undefined` | 不依赖 `this` 指向模块对象 |
| 裸模块说明符 | 浏览器不识别 `import 'vue'` | 交给构建工具解析，或配置 import map |
| JSON 导入 | ESM 需导入断言或 `with` 语法 | 读文件后 `JSON.parse`，或由构建工具转换 |

较新的 Node 版本允许 `require()` 加载不带顶层 await 的 ESM，条件不满足时抛 `ERR_REQUIRE_ASYNC_MODULE`。库作者不能假定使用者已经升级，双格式产物仍然是兼容性最稳的做法。

模块格式由最近的 `package.json` 的 `type` 字段决定：

```json
{
  "name": "@demo/order-core",
  "type": "module"
}
```

```text
index.js   按 ESM 解析
index.cjs  按 CJS 解析
index.mjs  按 ESM 解析
```

`type` 缺省时 `.js` 按 CJS 解析。把整个包改成 `"type": "module"` 会让所有 `.js` 变成 ESM，原有 `require` 调用与 `__dirname` 立刻失效。迁移时先改后缀，再改 `type`，两步分开提交。

### 1.4 UMD 与产物形态

UMD 用一段立即执行函数探测环境，把同一个工厂函数的返回值送到三个出口：

```js
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory()
  } else if (typeof define === 'function' && define.amd) {
    define(factory)
  } else {
    root.OrderUtils = factory()
  }
})(typeof self !== 'undefined' ? self : this, function () {
  return {
    formatAmount: (value) => value.toFixed(2)
  }
})
```

```text
Node:    require('./order-utils.js').formatAmount(12.5)  =>  "12.50"
AMD:     define 回调收到同一对象
浏览器:  window.OrderUtils.formatAmount(12.5)            =>  "12.50"
```

UMD 的适用面正在收窄。现代浏览器都支持 `<script type="module">`，构建工具也默认输出 ESM，UMD 主要留给两类场景：需要 `<script>` 直接引入且不经过构建的老页面，以及仍然用 AMD 加载器的存量系统。

同时提供 ESM 与 CJS 两个入口会带来双包危险：同一个库被两种格式各加载一次，模块级单例、缓存、`instanceof` 判断全部失效。React 生态里常见的 hooks 报错就来自这里。规避方式有三种：只发 ESM 并要求使用方升级；在 `exports` 里让两种条件指向同一份实现；把有状态的部分收敛到宿主应用注入。

## 二、npm 与 pnpm

包管理器解决三件事：把依赖装到能解析的位置、把解析结果固定下来、把多个包放进同一个仓库协作。三件事分别对应 `node_modules` 布局、锁文件、workspace。

### 2.1 依赖树与 node_modules

npm 从 3.0 起采用扁平化布局：所有能提升的依赖都放在项目根 `node_modules`，版本冲突时才在依赖自己的目录下嵌套一份。扁平化让重复包变少，也带来幽灵依赖——代码能 `import` 一个没有写进 `package.json` 的包，因为它是别人的依赖被提升上来的。换一个包管理器或调整依赖顺序，这类导入就断。

pnpm 不做扁平复制。每个包版本在全局 store 里只存一份，`node_modules/.pnpm` 下按版本建目录，项目 `node_modules` 里放的是指向这些目录的符号链接，包的依赖通过 `.pnpm` 内部的链接解析。

```mermaid
flowchart TD
  S["全局 store 内容寻址"] --> P[".pnpm/vue@3.5.13"]
  S --> Q[".pnpm/lodash-es@4.17.21"]
  S --> R[".pnpm/dayjs@1.11.13"]
  P --> N1["node_modules/vue 符号链接"]
  Q --> N2["node_modules/lodash-es 符号链接"]
  R --> N3["node_modules/dayjs 符号链接"]
  A["apps/web"] --> N1
  A --> N2
  A --> N3
  classDef blue fill:#eff6ff,stroke:#93c5fd,color:#1e3a8a;
  classDef green fill:#ecfdf5,stroke:#86efac,color:#166534;
  classDef amber fill:#fffbeb,stroke:#fcd34d,color:#92400e;
  class S amber;
  class P,Q,R green;
  class N1,N2,N3,A blue;
```

符号链接的隔离让未声明的依赖无法被解析，幽灵依赖在 pnpm 下直接报错。代价是部分老工具不跟随符号链接，需要 `node-linker=hoisted` 退回扁平布局。

| 维度 | npm | pnpm | Yarn Berry |
|---|---|---|---|
| `node_modules` 布局 | 扁平 + 冲突嵌套 | 符号链接 + 内容寻址 store | PnP 或 node_modules 模式 |
| 磁盘占用 | 每个项目各存一份 | 跨项目共享，硬链接复用 | 取决于模式 |
| 幽灵依赖 | 存在 | 默认拦截 | PnP 下不存在 |
| 安装速度 | 中等 | 较快，缓存命中后接近秒级 | 中等 |
| workspace | 支持 | 支持，过滤语法更完整 | 支持 |
| 锁文件 | `package-lock.json` | `pnpm-lock.yaml` | `yarn.lock` |
| 严格程度 | 宽松 | 严格 | 最严格 |

### 2.2 锁文件

`package.json` 写的是版本范围，锁文件记录的是实际解析结果：每个包的精确版本、下载地址、完整性哈希、依赖关系。没有锁文件，同一份代码在不同机器上装出的依赖树可能不同。

```bash
pnpm install --frozen-lockfile
```

```text
Lockfile is up to date, resolution step is skipped
Already up to date
Done in 486ms
```

`--frozen-lockfile` 在锁文件与 `package.json` 不一致时直接失败，不会顺手改写锁文件。CI 必须带这个参数，否则构建机可能装出一棵与开发机不同的树。

| 文件 | 工具 | 关键内容 | CI 安装命令 |
|---|---|---|---|
| `package-lock.json` | npm | `lockfileVersion`、`packages`、`integrity` | `npm ci` |
| `pnpm-lock.yaml` | pnpm | `lockfileVersion`、`importers`、`snapshots` | `pnpm install --frozen-lockfile` |
| `yarn.lock` | Yarn | 解析条目与校验和 | `yarn install --immutable` |

```bash
npm ci
```

```text
added 214 packages, and audited 215 packages in 4s
```

`npm ci` 会先删掉 `node_modules` 再按锁文件安装，行为可复现，代价是比增量安装慢。锁文件要提交进版本库，合并冲突时不能手改，正确做法是取一方的 `package.json` 重新安装生成。

### 2.3 workspace

多包仓库用 workspace 把若干子包放进同一个安装上下文，依赖可以互相引用而不经过 registry。

```yaml
# pnpm-workspace.yaml
packages:
  - "apps/*"
  - "packages/*"
```

```json
{
  "name": "@demo/web",
  "private": true,
  "dependencies": {
    "@demo/order-core": "workspace:*",
    "vue": "^3.5.13"
  }
}
```

`workspace:*` 在安装时链接到本地目录，发布时由 pnpm 替换成实际版本号。子包之间改代码立即生效，不需要先发版再升级。

```bash
pnpm --filter @demo/web build
```

```text
> @demo/web@1.0.0 build /repo/apps/web
> vite build

vite v7.1.3 building for production...
✓ 412 modules transformed.
✓ built in 8.42s
```

| 命令 | 作用 |
|---|---|
| `pnpm -r build` | 在所有子包中按拓扑顺序执行 `build` |
| `pnpm --filter @demo/web dev` | 只在指定包中执行 |
| `pnpm --filter "./packages/*" test` | 按目录通配选择子包 |
| `pnpm add -w -D typescript` | 把依赖加到仓库根 |
| `pnpm --filter @demo/web add @demo/order-core` | 在指定包中添加内部依赖 |
| `pnpm -r --parallel lint` | 并行执行，不保证顺序 |

`-r` 默认按依赖拓扑排序，被依赖的包先构建。`--parallel` 放弃顺序换取速度，只适合彼此独立的检查任务。

### 2.4 安装配置

pnpm 的几个配置决定布局与解析行为，写在仓库根 `.npmrc` 里随项目生效：

```ini
# .npmrc
node-linker=isolated
strict-peer-dependencies=true
auto-install-peers=true
```

```text
node-linker=isolated        默认值，符号链接布局
node-linker=hoisted         退回扁平布局，兼容不跟随链接的工具
strict-peer-dependencies    缺少 peer 依赖时安装失败
auto-install-peers          自动安装缺失的 peer 依赖
shamefully-hoist=true       把依赖提升到根，兼容性优先
```

`shamefully-hoist` 能解决一批“找不到包”的报错，也把幽灵依赖重新放回来。启用它等于放弃 pnpm 的隔离收益，只在迁移期临时使用，并在依赖补齐后关闭。

## 三、依赖管理

依赖管理的核心判断有三个：版本范围写多宽、依赖放进哪个字段、冲突与漏洞怎么处理。

### 3.1 版本范围

| 写法 | 允许范围 | 适用场景 |
|---|---|---|
| `1.2.3` | 只允许 1.2.3 | 对版本极度敏感的基础库 |
| `^1.2.3` | `>=1.2.3 <2.0.0` | 常规业务依赖 |
| `~1.2.3` | `>=1.2.3 <1.3.0` | 只接受补丁更新 |
| `>=1.2.3 <2` | 显式区间 | 需要固定上界时 |
| `*` | 任意版本 | 几乎不用，解析结果不可控 |
| `1.2.3-beta.1` | 精确预发布版本 | 试用未正式发布的修复 |

```json
{
  "dependencies": {
    "vue": "^3.5.13",
    "echarts": "~5.6.0",
    "dayjs": "1.11.13"
  }
}
```

`^` 允许次版本升级，语义化版本承诺次版本只加功能不破坏兼容；`~` 只允许补丁升级，适合主版本内改动频繁、次版本曾出现破坏性变更的包。精确版本把升级责任完全交给人，安全更新需要手动跟进。

0.x 版本的 `^` 行为不同：`^0.2.3` 等价于 `>=0.2.3 <0.3.0`。0.x 阶段没有稳定 API，次版本号变化视为破坏性变更，这个收紧是合理的。

锁文件保证范围解析结果稳定。范围写得宽不会让线上今天跑 1.2、明天跑 1.9，只有主动执行升级命令才会改变锁文件。

### 3.2 依赖类型

| 字段 | 安装时机 | 典型内容 | 放错的后果 |
|---|---|---|---|
| `dependencies` | 生产与开发都装 | 运行时真正调用的包 | 放进 dev 会在生产安装时缺失 |
| `devDependencies` | 仅开发与构建 | 构建工具、测试框架、类型包 | 放进生产依赖会增大安装体积 |
| `peerDependencies` | 由使用方提供 | 插件对宿主的要求 | 缺失时报错或行为异常 |
| `optionalDependencies` | 允许失败 | 平台相关二进制、可选增强 | 误用会掩盖真实安装错误 |
| `bundledDependencies` | 随包一起打包 | 需要内置的私有依赖 | 体积变大，更新困难 |

判断标准只有一条：这段代码在生产运行时会不会被执行。构建期用到的 `vite`、`typescript`、`vitest` 属于 dev；被业务代码 `import` 的 `vue`、`dayjs` 属于生产依赖。

插件类包声明 `peerDependencies`，表达“需要宿主提供这个版本的库”，而不是自己再装一份：

```json
{
  "name": "@demo/chart-plugin",
  "peerDependencies": {
    "echarts": "^5.0.0"
  },
  "peerDependenciesMeta": {
    "echarts": {
      "optional": true
    }
  }
}
```

peer 依赖由使用方安装，插件与宿主共用同一份实例，避免两份 echarts 各持一个内部状态。npm 7 起会自动安装 peer；pnpm 自动安装缺失的 peer，版本不匹配时告警，`strict-peer-dependencies=true` 让缺失或不匹配直接失败。

### 3.3 覆盖与去重

依赖树里出现同一包的多个版本时，靠字段强制统一：

```json
{
  "pnpm": {
    "overrides": {
      "lodash@<4.17.21": "4.17.21",
      "minimist": "1.2.8"
    }
  }
}
```

```text
pnpm why lodash
@demo/web@1.0.0
└─ @demo/order-core@1.4.0
   └─ lodash@4.17.21
```

`overrides` 改的是整棵树里匹配到的版本，用来修安全漏洞或压掉重复版本。npm 用顶层 `overrides`，Yarn 用 `resolutions`，语义相近。

覆盖的风险在于跨大版本强制替换。某个包按 3.x 的 API 写，被覆盖到 4.x 后编译通过、运行时才崩。覆盖范围尽量用版本条件收窄，并在升级后及时删掉临时条目。

### 3.4 安全与供应链

依赖是外部代码，安装即执行。`postinstall` 脚本、被劫持的维护者账号、抢注的相似包名，都是真实存在的入口。

| 手段 | 命令或配置 | 拦截的问题 |
|---|---|---|
| 漏洞扫描 | `pnpm audit --prod` | 已知 CVE |
| 锁文件固定 | CI 使用 frozen 安装 | 构建期依赖被替换 |
| 禁用安装脚本 | `ignore-scripts=true` | 恶意 `postinstall` |
| 发布来源证明 | `npm publish --provenance` | 包与源码仓库对不上 |
| 账号双因素 | registry 强制 2FA | 维护者账号被盗 |
| 作用域隔离 | `@demo:registry=...` | 内部包误发到公共源 |
| 依赖数量控制 | 评审新增依赖 | 供应链面扩大 |

```bash
pnpm audit --prod
```

```text
No known vulnerabilities found
```

审计只能发现已收录的漏洞，零告警不等于安全。新增依赖时确认包名拼写、周下载量、维护活跃度、是否有安装脚本，比事后扫描更有效。

`ignore-scripts=true` 会让依赖的构建脚本一并失效，原生模块可能装不上。折中做法是保留脚本但在 CI 中限制权限，或用 `pnpm.onlyBuiltDependencies` 只允许白名单内的包执行脚本。

## 四、发布

发布一个包要回答四个问题：包里放哪些文件、入口怎么暴露、版本怎么递增、产物面向哪种运行环境。

### 4.1 包结构与字段

| 字段 | 作用 | 常见错误 |
|---|---|---|
| `name` | 包名，可带作用域 | 与已有包重名，发布被拒 |
| `version` | 当前版本 | 手工改错位，与 tag 不一致 |
| `type` | `.js` 的解析格式 | 迁移时一次改完，`require` 全断 |
| `main` | CJS 入口，兼容旧工具 | 指向不存在的文件 |
| `module` | ESM 入口，非标准字段 | 被部分工具忽略，仍需 `exports` |
| `types` | 类型声明入口 | 与 `exports` 中的类型路径不一致 |
| `exports` | 条件导出表 | 条件顺序写反，类型解析失败 |
| `files` | 发布白名单 | 漏写 `dist`，包是空的 |
| `sideEffects` | 标记无副作用模块 | 误标导致 CSS 被摇掉 |
| `engines` | 运行环境要求 | 写得太宽，老 Node 装上即崩 |

`files` 是白名单，列出的目录与文件才会进入 tarball。`README`、`LICENSE`、`package.json` 始终包含。用 `npm pack --dry-run` 在发布前核对内容：

```bash
npm pack --dry-run
```

```text
npm notice Tarball Contents
npm notice 1.2kB LICENSE
npm notice 18.4kB dist/index.js
npm notice 19.9kB dist/index.cjs
npm notice 6.1kB dist/index.d.ts
npm notice 1.1kB package.json
npm notice 2.4kB README.md
npm notice Tarball Details
npm notice name: @demo/order-core
npm notice version: 1.4.0
npm notice total files: 6
npm notice package size: 14.6 kB
npm notice unpacked size: 49.1 kB
```

sourcemap 是否随包发布取决于使用场景。库默认不带 sourcemap，体积小；需要调试源码时再通过独立方式提供。

### 4.2 exports 与条件导出

`exports` 取代 `main` 成为唯一入口声明，同时承担封装职责：没有列出的子路径，使用者无法导入。

```json
{
  "name": "@demo/order-core",
  "version": "1.4.0",
  "type": "module",
  "main": "./dist/index.cjs",
  "module": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "exports": {
    ".": {
      "types": "./dist/index.d.ts",
      "import": "./dist/index.js",
      "require": "./dist/index.cjs"
    },
    "./permission": {
      "types": "./dist/permission.d.ts",
      "import": "./dist/permission.js",
      "require": "./dist/permission.cjs"
    },
    "./package.json": "./package.json"
  },
  "sideEffects": false,
  "files": [
    "dist"
  ]
}
```

| 条件 | 命中场景 | 顺序要求 |
|---|---|---|
| `types` | TypeScript 解析类型 | 必须放在最前 |
| `import` | ESM `import` 或 `import()` | 在 `require` 之前 |
| `require` | CJS `require` | 在 `import` 之后 |
| `node` | Node 环境 | 环境条件放在格式条件之后 |
| `browser` | 浏览器构建 | 由打包工具传入 |
| `development` | 开发模式 | 需要与 `production` 成对出现 |
| `default` | 兜底 | 必须放在最后 |

条件按书写顺序匹配，第一个命中的生效。`types` 放到 `import` 后面，TypeScript 会先命中 JS 文件，类型退化为 `any` 或直接报找不到声明。`default` 放在中间会让后面所有条件失效。

`exports` 一旦存在，`main` 只对不识别 `exports` 的旧工具生效。子路径没有列全，使用者从 `@demo/order-core/dist/xxx` 深导入会报 `ERR_PACKAGE_PATH_NOT_EXPORTED`，这是有意的封装，不是故障。

### 4.3 语义化版本与发布

| 变更类型 | 递增位 | 例子 |
|---|---|---|
| 修 bug，不改 API | patch | 1.4.0 → 1.4.1 |
| 新增向后兼容的功能 | minor | 1.4.1 → 1.5.0 |
| 破坏性变更 | major | 1.5.0 → 2.0.0 |
| 预发布 | 加后缀 | 2.0.0-beta.1 |
| 0.x 阶段 | minor 视为破坏 | 0.3.1 → 0.4.0 |

```mermaid
flowchart LR
  A["提交改动"] --> B["changeset 记录变更级别"]
  B --> C["version 更新版本与 CHANGELOG"]
  C --> D["构建 ESM CJS d.ts"]
  D --> E["npm pack 检查内容"]
  E --> F["发布到 registry"]
  F --> G["打 git tag 与 dist-tag"]
  classDef blue fill:#eff6ff,stroke:#93c5fd,color:#1e3a8a;
  classDef green fill:#ecfdf5,stroke:#86efac,color:#166534;
  classDef amber fill:#fffbeb,stroke:#fcd34d,color:#92400e;
  class A amber;
  class B,C,D,E green;
  class F,G blue;
```

```bash
npm publish --access public --provenance
```

```text
npm notice Publishing to https://registry.npmjs.org/ with tag latest and public access
+ @demo/order-core@1.4.0
```

`--access public` 用于作用域包，缺省会按私有发布并可能计费。`--provenance` 在支持 OIDC 的 CI 中生成来源证明，registry 页面能看到构建来源与提交哈希。

预发布版本用 dist-tag 与正式版隔离：

```bash
npm publish --tag next
npm dist-tag add @demo/order-core@1.4.0 latest
```

```text
+ @demo/order-core@1.5.0-beta.1 (next)
latest: 1.4.0
```

`latest` 是默认安装命中的 tag，`next` 供尝鲜。把预发布版本发成 `latest`，所有执行 `pnpm add` 的项目都会装到 beta。

废弃旧版本用 `npm deprecate`，包仍然可安装，只是安装时提示；`npm unpublish` 有 72 小时窗口与严格限制，已发布版本不应删除。

### 4.4 产物与类型声明

库的产物要考虑使用方的构建工具，而不是自己的开发环境。

- 目标语法：面向现代浏览器与 Node 18+ 时用 ES2020，需要兼容旧环境时降级到 ES2017，并说明 polyfill 责任在使用方；
- 双格式：`import` 与 `require` 两个入口指向上游同一份源码，避免逻辑分叉；
- 类型声明：`d.ts` 与 JS 入口同目录，由 `exports.types` 精确指向；
- 副作用标记：纯函数库设 `sideEffects: false`；含 CSS 导入或全局注册的包必须列出有副作用的文件，否则打包器会把整段导入删掉；
- sourcemap：库默认不带，保留构建产物的 `sourcesContent` 会泄露源码，是否公开按许可证与商业策略决定。

```json
{
  "sideEffects": [
    "./dist/styles.css"
  ]
}
```

`sideEffects` 写成数组时，只有列出的文件被视为有副作用，其余模块可被安全摇树。写成 `false` 表示整个包无副作用，CSS 导入会被删除，样式在页面上消失。

## 五、案例实践

### 5.1 案例背景

一个 B 端订单管理 SaaS，620 家付费客户，客单价 3.87 万元/年（示例），业务覆盖订单、退款、库存、客户、权限。前端有三个应用：管理后台、商家端、移动 H5。

三个应用各自实现了一份订单金额计算、状态流转判断、权限校验，合计约 2,400 行重复代码。规则调整时三处分别改，出现过金额口径不一致与退款状态判断分叉。目标是把这部分抽成内部包 `@demo/order-core`，在 workspace 内共享，按语义化版本发布到私有 registry。

### 5.2 案例实操

第一步，搭 workspace 骨架。

```yaml
# pnpm-workspace.yaml
packages:
  - "apps/*"
  - "packages/*"
```

```text
repo/
├── apps/
│   ├── admin/
│   ├── merchant/
│   └── h5/
├── packages/
│   └── order-core/
├── pnpm-workspace.yaml
└── package.json
```

三个应用保留原有构建配置，只把重复代码移出。`packages/order-core` 初始化为独立包，源码按职责拆成三个入口文件。

```text
packages/order-core/src/
├── index.ts        金额计算与订单聚合
├── permission.ts   角色与权限判断
└── types.ts        共享类型
```

第二步，定义入口与产物。

```json
{
  "name": "@demo/order-core",
  "version": "1.4.0",
  "type": "module",
  "files": [
    "dist"
  ],
  "main": "./dist/index.cjs",
  "module": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "exports": {
    ".": {
      "types": "./dist/index.d.ts",
      "import": "./dist/index.js",
      "require": "./dist/index.cjs"
    },
    "./permission": {
      "types": "./dist/permission.d.ts",
      "import": "./dist/permission.js",
      "require": "./dist/permission.cjs"
    }
  },
  "sideEffects": false,
  "peerDependencies": {
    "dayjs": "^1.11.0"
  },
  "scripts": {
    "build": "tsup src/index.ts src/permission.ts --format esm,cjs --dts --clean",
    "test": "vitest run"
  }
}
```

```bash
pnpm --filter @demo/order-core build
```

```text
CLI Building entry: src/index.ts, src/permission.ts
CLI Using tsconfig: tsconfig.json
CLI tsup v8.3.5
CLI Target: es2020
ESM dist/index.js       18.42 KB
ESM dist/permission.js   3.16 KB
ESM Build success in 214ms
CJS dist/index.cjs      19.87 KB
CJS dist/permission.cjs  3.41 KB
CJS Build success in 198ms
DTS Build success in 1842ms
```

`dayjs` 放进 peer 依赖，三个应用共用自己安装的那一份，时区插件与 locale 配置不会出现两份实例。`sideEffects: false` 允许摇树，包内没有 CSS 与全局注册。

第三步，接入与发布。

```ts
// apps/admin/src/views/OrderDetail.vue
import { calcOrderAmount } from '@demo/order-core'
import { hasPermission } from '@demo/order-core/permission'

const amount = calcOrderAmount({
  items: order.items,
  discount: order.discount,
  shipping: order.shipping
})

const canRefund = hasPermission(user.roles, 'order:refund')
```

```text
amount      1280.00
canRefund   true
```

三个应用先以 `workspace:*` 接入，跑通后再由 CI 发布：

```bash
pnpm changeset
pnpm changeset version
pnpm --filter @demo/order-core build
pnpm --filter @demo/order-core publish --access restricted
```

```text
🦋  Which packages would you like to include? @demo/order-core
🦋  Which packages should have a major bump? (none)
🦋  Which packages should have a minor bump? @demo/order-core
🦋  Summary: 增加退款金额上限校验
```

发布后在三个应用里把 `workspace:*` 换成 `^1.4.0`，验证 registry 安装路径可用。私有 registry 按作用域配置，避免误发公共源：

```ini
# .npmrc
@demo:registry=https://npm.example.internal/
```

### 5.3 案例结果

```text
重复实现代码           2,400 行 → 0
金额计算口径差异       3 处 → 0
三个应用包体积增量     各 42 KB，gzip 后 14 KB
单元测试               0 → 96 个用例，覆盖金额与权限
单次构建耗时           3.4 s
发布节奏               每两周手工同步 → 每周按 changeset 发布
生产环境金额相关缺陷   季度 7 起 → 0 起
```
