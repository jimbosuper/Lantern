---
title: "Vite构建与打包"
category: "04-前端"
---

# Vite构建与打包

> 从开发期的原生 ESM 与依赖预构建讲到生产期的 Rollup 打包、分包、资源哈希与插件钩子。
>
> 学完能配出一个可长期维护的 Vite 工程，判断首屏体积该从哪里下手，以及构建产物为什么这样切分。

## 一、Vite 的定位

Vite 把开发与生产拆成两条链路。开发期不打包：浏览器原生请求模块，Vite 在中间按需转换并返回。生产期交给打包器：Rollup 负责模块图、摇树与 chunk 切分，`rolldown-vite` 提供 Rust 实现的可选替换。

### 1.1 开发期：按需编译

传统打包器在 dev 启动时先构建整张依赖图，模块越多冷启动越慢；改一个文件，重新构建受影响的 bundle。Vite 直接利用浏览器对 `<script type="module">` 的支持，入口 HTML 只声明一个模块，浏览器请求到哪个模块，Vite 才转换哪个。

```html
<!-- index.html -->
<div id="app"></div>
<script type="module" src="/src/main.ts"></script>
```

```text
浏览器请求 /src/main.ts
Vite 用 esbuild 转成 JS 返回
浏览器解析到 import './App.vue'，再发请求
Vite 编译 SFC，返回结果
```

冷启动时间与首个请求链上的模块数相关，不与项目总模块数相关。改动一个文件时，失效范围从整个 bundle 缩小到该模块及其 HMR 边界。

边界在于请求数量。没有打包，一个页面可能产生上百个模块请求，HTTP/2 能复用连接，但每个请求仍有服务端转换与浏览器调度开销。依赖预构建就是为了把大量小模块压缩成少量文件。

### 1.2 生产期：打包器

| 阶段 | 工具 | 做什么 |
|---|---|---|
| 开发 | esbuild | 转译 TS/JSX，按需转换源码 |
| 开发 | 浏览器 ESM | 加载模块、执行 HMR 更新 |
| 生产 | Rollup（默认） | 构建模块图、摇树、chunk 切分 |
| 生产 | esbuild | 压缩 JS 与 CSS |
| 可选 | rolldown-vite | 用 Rust 打包器替换 Rollup |

| 工具 | 启动方式 | 生产打包 | 生态 |
|---|---|---|---|
| webpack | 先构建整图 | 自带 | 插件最广，配置最重 |
| Vite | 按需转换 | Rollup | 兼容 Rollup 插件 |
| Rspack | 先构建整图，Rust 加速 | 自带 | 兼容 webpack 插件 |
| rolldown-vite | 同 Vite | Rolldown | 复用 Vite 插件，部分钩子有差异 |

```bash
pnpm create vite demo-admin --template vue-ts
cd demo-admin && pnpm install && pnpm dev
```

```text
VITE v7.1.3  ready in 412 ms

➜  Local:   http://localhost:5173/
➜  Network: use --host to expose
➜  press h + enter to show help
```

```mermaid
flowchart LR
  H["index.html"] --> M["浏览器请求入口模块"]
  M --> T["Vite 按需转换"]
  T --> B["浏览器执行 ESM"]
  B --> W["文件变更 WebSocket 通知"]
  W --> T
  H2["index.html 构建入口"] --> R["Rollup 模块图"]
  R --> S["摇树与 chunk 切分"]
  S --> O["dist 静态资源"]
  classDef blue fill:#eff6ff,stroke:#93c5fd,color:#1e3a8a;
  classDef green fill:#ecfdf5,stroke:#86efac,color:#166534;
  classDef amber fill:#fffbeb,stroke:#fcd34d,color:#92400e;
  classDef gray fill:#f8fafc,stroke:#cbd5e1,color:#334155;
  class H,H2 amber;
  class M,T,B green;
  class R,S,O blue;
  class W gray;
```

两条链路共用同一份源码与同一套插件配置，但模块解析、CSS 处理、静态资源规则在两端要保持一致，否则会出现开发正常、构建报错的情况。

### 1.3 与打包器的差别

Vite 不是更快的 webpack。webpack 的模型是入口 → 全量模块图 → bundle，dev 与 prod 走同一条管线；Vite 的模型是 dev 按需、prod 打包，两套管线。这个差别解释了几类常见现象：

- dev 下 `import` 的模块路径必须真实存在，`require` 那种运行时拼接没有对应能力；
- dev 下 CSS 通过 JS 注入，prod 下被抽成独立文件，选择器顺序可能不同；
- dev 下环境变量在转换时替换，prod 下同样替换，但常量折叠程度不同；
- dev 首次访问某个路由会触发该路由依赖的预构建，表现为一次短暂停顿。

边界：Vite 的 dev 不做完整类型检查与 ESLint，类型错误不会阻塞页面。类型检查交给 `vue-tsc --noEmit` 或 `tsc --noEmit`，放在 CI 与提交钩子里。

## 二、开发服务器

开发服务器承担三件事：把依赖预构建成 ESM、把变更推给浏览器、把接口请求转到后端。

### 2.1 依赖预构建

node_modules 里的包大量是 CJS 或 UMD，浏览器不能直接执行；有些包把内部模块拆成几百个文件，逐个请求代价高。预构建做两件事：格式转换与模块合并。

| 触发条件 | 行为 | 缓存位置 |
|---|---|---|
| 首次启动 | 扫描入口依赖并构建 | `node_modules/.vite/deps` |
| 锁文件变化 | 重新构建全部依赖 | 同上 |
| 配置变化 | 按新配置重建 | 同上 |
| 新增依赖 | 发现后增量构建 | 同上 |
| `optimizeDeps.include` | 强制纳入预构建 | 同上 |
| `optimizeDeps.exclude` | 跳过预构建 | 不缓存 |

```ts
// vite.config.ts
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  plugins: [vue()],
  optimizeDeps: {
    include: ['lodash-es', 'echarts/core'],
    exclude: ['@demo/order-core']
  }
})
```

```text
VITE v7.1.3  ready in 486 ms

➜  Local:   http://localhost:5173/
✓ Optimized dependencies changed. Reloading.
```

`include` 用于源码里动态拼接、扫描不到的依赖；`exclude` 用于本身已是 ESM 且希望保留原模块结构的包，常见于 workspace 内部包，跳过预构建才能让 HMR 追踪到源码。

预构建缓存以配置与锁文件的哈希为键，缓存失效时整批重建。CI 或容器里可以把 `node_modules/.vite` 挂到持久卷，减少重复构建。

### 2.2 HMR

HMR 通过 WebSocket 推送变更，浏览器按模块边界替换实现，不刷新页面。边界由 `import.meta.hot.accept` 声明：模块接受自身更新，或接受某些依赖的更新。

```ts
// src/components/OrderTable.ts
import { renderTable } from './render'

renderTable()

if (import.meta.hot) {
  import.meta.hot.accept((nextModule) => {
    nextModule?.renderTable()
  })
}
```

```text
[vite] hot updated: /src/components/OrderTable.ts
```

| API | 作用 |
|---|---|
| `hot.accept()` | 接受自身更新 |
| `hot.accept(deps, cb)` | 接受指定依赖的更新 |
| `hot.dispose(cb)` | 模块被替换前清理副作用 |
| `hot.prune(cb)` | 模块不再被引用时清理 |
| `hot.invalidate()` | 向上冒泡，触发父模块更新 |
| `hot.data` | 在同一次热更新链路中传递数据 |
| `hot.on(event, cb)` | 监听自定义事件 |

```mermaid
flowchart TD
  F["文件变更"] --> M["模块图定位变更模块"]
  M -->|"自身 accept"| U["替换模块 保留页面状态"]
  M -->|"无 accept"| P["向父模块冒泡"]
  P -->|"父模块 accept"| U
  P -->|"到达入口仍无边界"| R["整页刷新"]
  U --> C["执行 dispose 清理旧副作用"]
  classDef green fill:#ecfdf5,stroke:#86efac,color:#166534;
  classDef amber fill:#fffbeb,stroke:#fcd34d,color:#92400e;
  classDef gray fill:#f8fafc,stroke:#cbd5e1,color:#334155;
  class F amber;
  class M,P,C gray;
  class U,R green;
```

Vue 与 React 插件在组件层自动注册边界，组件更新不丢状态。手写模块没有边界时，更新会一路冒泡到入口，退化为整页刷新。

边界：HMR 只替换模块，不重置应用状态。模块级缓存、定时器、事件监听需要在 `dispose` 里清理，否则多次热更新后越积越多。生产构建会移除 `import.meta.hot` 分支，这段代码不影响产物。

### 2.3 代理

前后端分离时，开发期接口走同源代理，避免 CORS 与 cookie 域问题。

```ts
export default defineConfig({
  server: {
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8080',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api/, '')
      },
      '/upload': {
        target: 'http://127.0.0.1:9000',
        changeOrigin: true
      }
    }
  }
})
```

```text
浏览器  GET /api/orders?page=1
代理    GET http://127.0.0.1:8080/orders?page=1
响应    200  application/json
```

| 选项 | 作用 | 默认值 |
|---|---|---|
| `target` | 后端地址 | 无，必填 |
| `changeOrigin` | 改写 Host 头为目标域名 | `false` |
| `rewrite` | 改写请求路径 | 无 |
| `secure` | 校验 HTTPS 证书 | `true` |
| `ws` | 代理 WebSocket | `false` |
| `headers` | 附加请求头 | 无 |

`changeOrigin` 在目标服务按 Host 做虚拟主机或鉴权时需要开启；`secure: false` 只用于自签证书的内网环境。代理只存在于 dev server，生产环境由网关承担同样职责，两边的路径重写规则要保持一致。

### 2.4 环境变量与模式

```ini
# .env
VITE_APP_TITLE=订单管理后台

# .env.development
VITE_API_BASE=/api

# .env.production
VITE_API_BASE=https://api.example.com
```

```ts
console.log(import.meta.env.VITE_API_BASE)
console.log(import.meta.env.MODE)
console.log(import.meta.env.PROD)
```

```text
/api
development
false
```

只有 `VITE_` 前缀的变量会注入客户端代码，其余变量只在 `vite.config.ts` 里通过 `loadEnv` 读取。前缀是安全边界：服务端密钥写在 `.env` 里不会被带进浏览器，但也不该把密钥放在前端仓库。

`.env.local` 优先级高于 `.env`，通常加入 `.gitignore`。模式由 `--mode` 指定，`vite build --mode staging` 会加载 `.env.staging`，产物中的 `import.meta.env.MODE` 为 `staging`。

## 三、构建与产物

`vite build` 以 `index.html` 为入口，产出可直接部署的静态文件。产物的结构、体积、缓存策略都在这一步决定。

### 3.1 入口与输出

```ts
export default defineConfig({
  base: '/admin/',
  build: {
    outDir: 'dist',
    assetsDir: 'assets',
    sourcemap: false,
    target: 'es2020',
    rollupOptions: {
      input: {
        main: 'index.html',
        print: 'print.html'
      }
    }
  }
})
```

```text
dist/
├── index.html
├── print.html
└── assets/
    ├── main-B7nQ1vTd.js
    ├── print-Ck2m9xLs.js
    └── index-D3f8aQ1w.css
```

| 配置 | 作用 | 注意点 |
|---|---|---|
| `base` | 部署路径前缀 | 子目录部署必须设置，否则资源 404 |
| `outDir` | 输出目录 | 在项目根之外时需开启 `emptyOutDir` |
| `assetsDir` | 资源子目录 | 相对于 `outDir` |
| `target` | 产物语法目标 | 降得越低，polyfill 与体积成本越高 |
| `sourcemap` | 是否生成 sourcemap | 生产开启会暴露源码结构 |
| `rollupOptions.input` | 多入口 | 每个 HTML 都是独立入口 |

多页应用每个 HTML 一个入口，共享的依赖由 Rollup 自动提取为公共 chunk。单页应用只需要 `index.html`，其余页面靠路由拆分。

### 3.2 分包

默认策略是按动态导入切分，加上 Rollup 的公共依赖提取。业务代码里最常见的问题是入口 chunk 过大，以及所有第三方库被塞进同一个 vendor。

```ts
export default defineConfig({
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          vue: ['vue', 'vue-router', 'pinia'],
          echarts: ['echarts'],
          editor: ['@wangeditor/editor']
        }
      }
    }
  }
})
```

```text
dist/assets/vue-C3x9kQ2a.js       118.42 kB │ gzip:  45.71 kB
dist/assets/echarts-Dk2m8sL1.js   402.18 kB │ gzip: 138.60 kB
dist/assets/editor-B8pQ4nR2.js    286.55 kB │ gzip:  92.14 kB
dist/assets/index-B7nQ1vTd.js      86.35 kB │ gzip:  31.02 kB
```

| 策略 | 做法 | 适用 |
|---|---|---|
| 路由级拆分 | 路由组件用 `import()` | 页面多的后台 |
| 依赖分组 | `manualChunks` 按库分组 | 大依赖稳定、变更少 |
| 按需引入 | 只导入用到的子模块 | ECharts、UI 库 |
| 动态功能 | 导出、打印等低频功能延迟加载 | 首屏不需要的能力 |
| 公共提取 | 多入口共享依赖自动抽公共 chunk | 多页应用 |

分组的目标是让同一 chunk 内的模块变更频率一致。`vue` 全家桶升级频率低，单独成组后可以长期命中缓存；业务代码每次发版都变，放在入口 chunk 里。把不相关的库塞进同一个 vendor，任何一个小升级都会让整块缓存失效。

边界：分组过细会产生大量小请求，HTTP/1.1 下反而更慢；分组过多也会让 Rollup 生成更多跨 chunk 引用。以 gzip 后 50 至 200 KB 为一段比较稳妥。

### 3.3 资源处理

```ts
import logoUrl from './logo.png'
import rawSql from './query.sql?raw'
import workerUrl from './worker.ts?worker&url'

console.log(logoUrl)
console.log(rawSql.length)
console.log(workerUrl)
```

```text
/assets/logo-D1f8kL2p.png
184
/assets/worker-C9m2xQ7r.js
```

| 资源类型 | 处理方式 | 引用写法 |
|---|---|---|
| 小于 4 KB 的图片 | 转 base64 内联 | `import url from './icon.png'` |
| 大图片与字体 | 复制到 `assets`，文件名带哈希 | 同上 |
| 文本文件 | 作为字符串导入 | `import text from './a.txt?raw'` |
| URL 引用 | 返回资源 URL 不内联 | `import url from './a.png?url'` |
| Web Worker | 单独打包 | `new Worker(new URL('./w.ts', import.meta.url))` |
| `public` 目录 | 原样复制，不参与哈希 | `/favicon.ico` |

`assetsInlineLimit` 控制内联阈值，默认 4096 字节。内联减少请求，但会增大 JS 与 CSS 体积且无法单独缓存，图标多时把阈值调低更合适。`public` 目录的文件不经过构建，路径按 `base` 拼接，适合 `robots.txt`、`favicon.ico` 这类固定文件名资源。

### 3.4 哈希与缓存

```text
index.html                     Cache-Control: no-cache
assets/index-B7nQ1vTd.js       Cache-Control: public, max-age=31536000, immutable
assets/vue-C3x9kQ2a.js         Cache-Control: public, max-age=31536000, immutable
```

| 文件 | 哈希依据 | 缓存策略 |
|---|---|---|
| 入口 HTML | 不哈希 | 每次协商，保证拿到新入口 |
| JS 与 CSS chunk | 内容哈希 | 长缓存，内容变则文件名变 |
| 图片与字体 | 内容哈希 | 长缓存 |
| `public` 资源 | 无哈希 | 短缓存或协商 |

内容哈希存在连锁反应：入口 chunk 引用了 vendor 的文件名，vendor 变化会导致入口 chunk 内容变化，入口哈希跟着变。把稳定的库拆出去，可以把这个连锁限制在较小的范围。

```mermaid
flowchart TD
  E["index.html"] --> A["入口 chunk index-hash.js"]
  A --> V["vendor chunk vue-hash.js"]
  A --> R["路由 chunk OrderList-hash.js"]
  A --> C["样式 index-hash.css"]
  V --> L["第三方库代码"]
  R --> P["页面组件代码"]
  C --> S["CSS 与字体引用"]
  classDef blue fill:#eff6ff,stroke:#93c5fd,color:#1e3a8a;
  classDef green fill:#ecfdf5,stroke:#86efac,color:#166534;
  classDef amber fill:#fffbeb,stroke:#fcd34d,color:#92400e;
  class E amber;
  class A blue;
  class V,R,C,L,P,S green;
```

HTML 不缓存，所以每次部署都能拿到新的入口文件名；入口文件名变了，旧的 chunk 自然不再被引用，CDN 上可以长期保留。回滚时把 HTML 换回旧版本即可，旧 chunk 仍在缓存里。

## 四、插件与优化

插件是 Vite 的扩展点，开发与构建共用一套接口；优化则围绕首屏只加载需要的代码展开。

### 4.1 插件形态与钩子

插件是一个带 `name` 的对象，可选 `enforce` 与 `apply`，钩子分两类：Rollup 兼容钩子与 Vite 专有钩子。

```ts
import type { Plugin } from 'vite'

export function htmlVersion(version: string): Plugin {
  return {
    name: 'html-version',
    apply: 'build',
    transformIndexHtml(html) {
      return html.replace('%APP_VERSION%', version)
    }
  }
}
```

```text
dist/index.html
<meta name="app-version" content="1.4.0">
```

| 钩子 | 阶段 | 典型用途 |
|---|---|---|
| `config` | 读取配置前 | 合并或改写配置 |
| `configResolved` | 配置确定后 | 读取最终配置做初始化 |
| `configureServer` | dev server 创建后 | 添加中间件 |
| `transformIndexHtml` | HTML 处理时 | 注入标签、替换占位符 |
| `transform` | 每个模块转换时 | 编译自定义语法 |
| `resolveId` 与 `load` | 模块解析与读取 | 虚拟模块、别名 |
| `generateBundle` | 产物生成时 | 改写 chunk、生成附加文件 |
| `closeBundle` | 构建结束 | 清理、上传、通知 |

`enforce: 'pre'` 让插件排在 Vite 核心插件之前，`'post'` 排在之后；`apply: 'serve'` 或 `'build'` 限定只在一条链路生效。插件顺序决定转换结果，多个插件处理同一类文件时要显式声明顺序。

边界：Vite 插件在 dev 与 build 两条链路都会被调用，但 `configureServer` 只在 dev 存在。插件里访问 `config.command` 区分当前命令，避免在构建时报 server 不存在。

### 4.2 按需加载

```ts
// src/router/index.ts
const routes = [
  {
    path: '/orders',
    component: () => import('../views/OrderList.vue')
  },
  {
    path: '/orders/:id',
    component: () => import('../views/OrderDetail.vue')
  },
  {
    path: '/reports',
    component: () => import('../views/ReportCenter.vue')
  }
]
```

```text
dist/assets/OrderList-C2m8xQ1a.js      24.18 kB │ gzip:  8.42 kB
dist/assets/OrderDetail-D8k2pL9s.js    31.06 kB │ gzip: 10.73 kB
dist/assets/ReportCenter-F4n7qR3t.js   96.42 kB │ gzip: 28.15 kB
```

| 手段 | 减少的内容 | 代价 |
|---|---|---|
| 路由懒加载 | 首屏不加载未访问页面 | 首次进入页面多一次请求 |
| 组件级懒加载 | 弹窗、编辑器等重组件 | 交互时短暂等待 |
| 依赖按需引入 | 未使用的组件与图表类型 | 需要改导入写法 |
| 预加载提示 | 不减少总量，提前请求 | 占用带宽，需控制范围 |
| 条件 polyfill | 老浏览器才加载兼容代码 | 构建配置更复杂 |

Vite 会为动态导入自动注入 `modulepreload`，在入口解析后提前请求首屏可能用到的 chunk。`build.modulePreload.polyfill` 默认开启，为不支持 `modulepreload` 的浏览器补一段轻量实现。

边界：懒加载的粒度不是越细越好。一个 5 KB 的组件单独拆 chunk，多一次请求的收益为负；按路由与重依赖两层拆分，通常能覆盖大部分收益。

### 4.3 体积分析

```bash
pnpm add -D rollup-plugin-visualizer
```

```ts
import { visualizer } from 'rollup-plugin-visualizer'

export default defineConfig({
  plugins: [
    visualizer({
      filename: 'dist/stats.html',
      gzipSize: true,
      brotliSize: true,
      template: 'treemap'
    })
  ]
})
```

```text
dist/stats.html   2.4 MB
```

| 工具 | 输出 | 用途 |
|---|---|---|
| `rollup-plugin-visualizer` | 交互式 treemap | 定位大模块与重复依赖 |
| `vite build --debug` | 解析与插件日志 | 排查配置与插件顺序 |
| `build.reportCompressedSize` | gzip 体积 | 快速看压缩后大小 |
| `source-map-explorer` | 基于 sourcemap 的归属 | 分析已上线产物 |
| `vite-bundle-visualizer` | 浏览器打开的 treemap | 不装插件快速看体积 |

分析顺序：先看总体 gzip 体积，再按 chunk 排序找最大块，最后在 treemap 里定位具体模块。常见的大块来源是图表库、富文本编辑器、日期库、国际化语言包、未按需引入的 UI 组件。

边界：treemap 反映的是构建产物，不等于运行时实际加载。配合 Network 面板确认哪些 chunk 在首屏被请求，避免优化了不在关键路径上的代码。

### 4.4 构建性能

构建时间由模块数、插件转换、压缩、sourcemap 四部分构成。Vite 的构建没有 dev 那样的按需优势，仍然要遍历整张图。

- 缩小 `build.target` 的范围，避免为老语法做额外降级；
- 关闭生产 sourcemap，或改成 `hidden` 仅供错误监控上传；
- 用 `build.minify: 'esbuild'`，比 terser 快一个量级，体积略大；
- 把重型转换（图片压缩、字体子集化）放进独立脚本，不挂在每次构建上；
- CI 中缓存 `node_modules/.vite` 与包管理器 store，减少安装与预构建时间。

```bash
pnpm build --profile
```

```text
vite v7.1.3 building for production...
✓ 1286 modules transformed.
dist/assets/index-B7nQ1vTd.js   86.35 kB │ gzip: 31.02 kB
✓ built in 41.28s
```

`--profile` 启动 Node.js 内置的性能分析，构建结束后生成 CPU profile，用 Chrome DevTools 打开可定位耗时热点；常规构建日志里的 `built in` 给出总耗时。构建时间超过一分钟时，先看插件列表里是否有全量扫描文件系统的钩子。

## 五、案例实践

### 5.1 案例背景

同一个 B 端订单管理 SaaS，620 家付费客户，客单价 3.87 万元/年（示例）。管理后台是 Vue 3 单页应用，86 个路由，依赖 Element Plus、ECharts、xlsx 与富文本编辑器。

改造前只有一个入口 chunk，首屏 JS 2.4 MB，gzip 后 780 KB；构建耗时 92 秒；4G 模拟环境下 LCP 4.2 秒。目标是首屏 JS 降到 250 KB 以内，构建时间减半，LCP 进入 2 秒。

### 5.2 案例实操

第一步，建立基线。

```bash
pnpm build
```

```text
dist/assets/index-9kL2mQ8x.js   2,412.66 kB │ gzip: 780.42 kB
dist/assets/index-3fP8sT1w.css    318.24 kB │ gzip:  46.18 kB
✓ built in 92.14s
```

```text
首屏请求 JS 文件数     1
首屏 JS（gzip）        780 KB
最大 chunk（gzip）     780 KB
构建耗时               92 s
LCP（4G 模拟）         4.2 s
```

第二步，改构建配置。

```ts
// vite.config.ts
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { visualizer } from 'rollup-plugin-visualizer'

export default defineConfig({
  plugins: [
    vue(),
    visualizer({ filename: 'dist/stats.html', gzipSize: true })
  ],
  build: {
    target: 'es2020',
    sourcemap: false,
    chunkSizeWarningLimit: 300,
    rollupOptions: {
      output: {
        manualChunks: {
          vue: ['vue', 'vue-router', 'pinia'],
          element: ['element-plus'],
          echarts: ['echarts/core', 'echarts/charts', 'echarts/components'],
          editor: ['@wangeditor/editor', '@wangeditor/editor-for-vue']
        }
      }
    }
  }
})
```

```text
dist/assets/vue-C3x9kQ2a.js        118.42 kB │ gzip:  45.71 kB
dist/assets/element-H7m2sL4d.js    264.18 kB │ gzip:  82.36 kB
dist/assets/echarts-Dk2m8sL1.js    402.18 kB │ gzip: 138.60 kB
dist/assets/editor-B8pQ4nR2.js     286.55 kB │ gzip:  92.14 kB
dist/assets/index-B7nQ1vTd.js      186.35 kB │ gzip:  61.02 kB
```

分包只解决缓存，不减少首屏总量。入口仍然引用全部分组时，浏览器照样下载。第三步把不在首屏路径上的能力改成动态导入。

```ts
// src/router/index.ts
const routes = [
  { path: '/orders', component: () => import('../views/OrderList.vue') },
  { path: '/orders/:id', component: () => import('../views/OrderDetail.vue') },
  { path: '/reports', component: () => import('../views/ReportCenter.vue') },
  { path: '/settings', component: () => import('../views/Settings.vue') }
]
```

```ts
// src/views/OrderList.vue
async function exportOrders() {
  const { exportToXlsx } = await import('../utils/export-xlsx')
  await exportToXlsx(orders.value)
}
```

```ts
// src/components/ReportChart.vue
import * as echarts from 'echarts/core'
import { LineChart } from 'echarts/charts'
import { GridComponent, TooltipComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'

echarts.use([LineChart, GridComponent, TooltipComponent, CanvasRenderer])
```

```text
dist/assets/export-xlsx-A9k3mQ2s.js   142.36 kB │ gzip: 48.72 kB
dist/assets/ReportCenter-F4n7qR3t.js   96.42 kB │ gzip: 28.15 kB
dist/assets/index-B7nQ1vTd.js         214.08 kB │ gzip: 69.34 kB
```

第三步，验证。

```bash
pnpm build && pnpm preview
```

```text
vite v7.1.3 building for production...
✓ 1286 modules transformed.
dist/index.html                            1.24 kB │ gzip:  0.62 kB
dist/assets/index-B7nQ1vTd.js            214.08 kB │ gzip: 69.34 kB
dist/assets/vue-C3x9kQ2a.js              118.42 kB │ gzip: 45.71 kB
dist/assets/element-H7m2sL4d.js          132.18 kB │ gzip: 42.36 kB
dist/assets/OrderList-C2m8xQ1a.js         24.18 kB │ gzip:  8.42 kB
dist/assets/OrderDetail-D8k2pL9s.js       31.06 kB │ gzip: 10.73 kB
✓ built in 41.28s
```

Element Plus 同时改成按需注册，首屏只保留按钮、表格、分页等基础组件，`element` 分组从 264 KB 降到 132 KB。ECharts 与编辑器只在报表页与内容编辑页加载。

### 5.3 案例结果

```text
首屏 JS（gzip）        780 KB → 214 KB
首屏 JS 请求数         1 → 4
最大 chunk（gzip）     780 KB → 138 KB
构建耗时               92 s → 41 s
构建告警               3 条 → 0 条
LCP（4G 模拟）         4.2 s → 1.8 s
二次访问（缓存命中）   1.9 s → 0.6 s
```
