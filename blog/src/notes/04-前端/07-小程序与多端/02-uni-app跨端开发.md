---
title: "uni-app跨端开发"
category: "04-前端"
---

# uni-app跨端开发

> 一套 Vue 代码编译到 H5、微信小程序与 App，讲清编译模型、项目结构、条件编译、跨端组件与 API、三端打包发布。
>
> 学完能判断哪些功能可以共用、哪些必须分端实现，并把一个订单管理后台稳定发到三端。

## 一、uni-app 的定位

uni-app 是 DCloud 维护的跨端框架。源码是一套 Vue 单文件组件，产物是 H5 页面、小程序包、App 安装包。跨端能力来自两处：编译期把模板、样式、脚本翻译成各端能执行的形式；运行时提供统一的组件与 API，抹平平台差异。

它不是一个运行在所有平台上的虚拟机。每个目标平台都有自己的编译器与产物，这一点决定了后续所有的取舍。

### 1.1 编译期翻译

同一份 `index.vue`，编译到微信小程序得到 WXML、WXSS、JS、JSON 四类文件；编译到 H5 得到 HTML、CSS、JS；编译到 App 得到运行在原生渲染层上的 JS 包。

```mermaid
flowchart LR
  S["src 目录 Vue 单文件组件"] --> C["uni-app 编译器"]
  C -->|"MP-WEIXIN"| M["WXML + WXSS + JS + JSON"]
  C -->|"H5"| H["HTML + CSS + JS"]
  C -->|"APP-PLUS"| A["原生渲染层 + JS 逻辑层"]
  M --> R1["微信开发者工具"]
  H --> R2["浏览器"]
  A --> R3["iOS / Android 安装包"]
  classDef blue fill:#eff6ff,stroke:#93c5fd,color:#1e3a8a;
  classDef green fill:#ecfdf5,stroke:#86efac,color:#166534;
  classDef amber fill:#fffbeb,stroke:#fcd34d,color:#92400e;
  classDef gray fill:#f8fafc,stroke:#cbd5e1,color:#334155;
  class S amber;
  class C blue;
  class M,H,A green;
  class R1,R2,R3 gray;
```

| 源码 | mp-weixin 产物 | H5 产物 | app-plus 产物 |
|---|---|---|---|
| `template` | `.wxml` 模板 | 渲染函数生成 DOM | 原生视图描述 |
| `style` | `.wxss` | CSS 文件 | CSS，经原生渲染 |
| `script` | 逻辑层 `.js` | 打包后的 `.js` | 逻辑层 `.js` |
| `pages.json` | `app.json` | 前端路由表 | 页面配置 |
| `rpx` | 原样保留 | 按视口换算 | 按屏宽换算 |
| 第三方 DOM 库 | 不可用 | 可用 | 不可用 |

```vue
<template>
  <view class="card">
    <text class="title">{{ order.no }}</text>
    <text class="amount">{{ format(order.amount) }}</text>
  </view>
</template>

<script setup>
import { format } from '@/utils/money'

const props = defineProps({
  order: { type: Object, required: true }
})
</script>

<style scoped>
.card { padding: 24rpx; background: #fff; }
.title { font-size: 28rpx; color: #111827; }
</style>
```

```text
dist/build/mp-weixin/
├── app.js
├── app.json
├── app.wxss
├── project.config.json
└── pages/order/list.wxml
    pages/order/list.js
    pages/order/list.wxss

dist/build/h5/
├── index.html
└── assets/index-8f2c1a.js
    assets/index-3d9b07.css
```

模板里的 `view` 与 `text` 在小程序端就是原生组件，在 H5 端编译成 `uni-view`、`uni-text` 自定义元素。样式作用域由编译器注入属性选择器，`scoped` 在三端都生效。

### 1.2 与其它跨端方案的差别

| 方案 | 语法 | 编译目标 | 适合的场景 |
|---|---|---|---|
| uni-app | Vue | H5、小程序、App、鸿蒙 | 已有 Vue 团队，重小程序与 App |
| Taro | React / Vue | H5、小程序、React Native | 已有 React 团队，需 RN 生态 |
| 原生小程序 | WXML | 微信等单一平台 | 只做一个平台，追求平台新特性 |
| Flutter | Dart | iOS、Android、Web | 强交互、重动画，团队接受新语言 |
| 响应式 Web | HTML/CSS/JS | 浏览器 | 只需浏览器访问，不做小程序 |

选择依据是团队已有技术栈与必须覆盖的端，不是框架的功能列表。uni-app 的优势在 Vue 语法与小程序生态的贴合度，弱势在 App 端的原生能力仍要靠原生插件补齐。

### 1.3 运行时的共同子集

三端能同时用的能力是交集，不是并集。DOM 与 BOM 只在 H5 存在，小程序没有 `document`，App 的 Vue 页面也没有。业务代码要按交集写。

| 能力 | H5 | 微信小程序 | App |
|---|---|---|---|
| `document` / `window` | 有 | 无 | 无 |
| `localStorage` | 有 | 无，用 `uni.setStorageSync` | 无，用 `uni.setStorageSync` |
| `fetch` / `XMLHttpRequest` | 有 | 无，用 `uni.request` | 无，用 `uni.request` |
| CSS `position: fixed` | 有 | 有，受原生组件层级影响 | 有 |
| 相机、扫码 | 受浏览器限制 | 有 | 有 |
| 原生插件 | 无 | 无 | 有 |

```js
// utils/env.js
export const isH5 = typeof window !== 'undefined' && typeof document !== 'undefined'

export function queryDomHeight(selector) {
  if (!isH5) return 0
  const el = document.querySelector(selector)
  return el ? Math.round(el.getBoundingClientRect().height) : 0
}
```

```text
H5 端        queryDomHeight('.order-card') → 128
微信小程序端  queryDomHeight('.order-card') → 0
App 端       queryDomHeight('.order-card') → 0
```

边界：判断平台用 `process.env.UNI_PLATFORM` 或条件编译，不要用 UA 猜。UA 在小程序 webview、App 内置浏览器、桌面浏览器之间会互相冒充，判断结果不稳定。

## 二、项目结构

uni-app 项目有两种创建方式：HBuilderX 可视化创建，或 CLI 创建。CLI 项目的结构与 Vite 项目一致，多出 `pages.json`、`manifest.json`、`uni.scss` 三个约定文件。

### 2.1 目录职责

| 路径 | 职责 | 是否必需 |
|---|---|---|
| `pages.json` | 页面路由、窗口样式、tabBar、分包 | 必需 |
| `manifest.json` | 应用标识、各端打包配置、权限 | 必需 |
| `App.vue` | 应用级生命周期与全局样式 | 必需 |
| `main.js` | 创建应用实例 | 必需 |
| `pages/` | 页面，一个页面一个目录 | 必需 |
| `components/` | 组件，`easycom` 自动注册 | 可选 |
| `static/` | 不参与编译的静态资源 | 可选 |
| `uni_modules/` | 插件市场安装的模块 | 可选 |
| `uni.scss` | 全局 SCSS 变量 | 可选 |

`static` 目录里的文件按原路径拷贝到产物，不走构建管线。图片放这里，不要在 `assets` 里放不需要压缩处理的大图。

### 2.2 pages.json 与路由

页面必须在 `pages.json` 注册，未注册的 `.vue` 文件不会被编译进包。

```jsonc
{
  "pages": [
    { "path": "pages/login/index", "style": { "navigationBarTitleText": "登录" } },
    { "path": "pages/workbench/index", "style": { "navigationBarTitleText": "工作台" } }
  ],
  "subPackages": [
    {
      "root": "subpkg-order",
      "pages": [
        { "path": "list/index", "style": { "navigationBarTitleText": "订单列表" } },
        { "path": "detail/index", "style": { "navigationBarTitleText": "订单详情" } }
      ]
    }
  ],
  "preloadRule": {
    "pages/workbench/index": { "network": "all", "packages": ["subpkg-order"] }
  },
  "tabBar": {
    "color": "#6b7280",
    "selectedColor": "#2563eb",
    "list": [
      { "pagePath": "pages/workbench/index", "text": "工作台" },
      { "pagePath": "pages/mine/index", "text": "我的" }
    ]
  },
  "globalStyle": {
    "navigationBarBackgroundColor": "#ffffff",
    "navigationBarTextStyle": "black"
  }
}
```

编译到微信小程序后，`pages.json` 转成 `app.json`：

```json
{
  "pages": ["pages/login/index", "pages/workbench/index"],
  "subPackages": [
    { "root": "subpkg-order", "pages": ["list/index", "detail/index"] }
  ],
  "preloadRule": {
    "pages/workbench/index": { "network": "all", "packages": ["subpkg-order"] }
  },
  "window": {
    "navigationBarBackgroundColor": "#ffffff",
    "navigationBarTextStyle": "black"
  }
}
```

`pages` 数组的第一项是启动页。`tabBar` 里的 `pagePath` 必须在 `pages` 中，且不能放在分包里。`preloadRule` 让进入工作台时预下载订单分包，点进列表时不再等下载。

### 2.3 条件编译

条件编译是 uni-app 处理平台差异的主要手段，写在注释里，由编译器在构建时裁剪。语法上分四种载体。

| 载体 | 写法 | 作用范围 |
|---|---|---|
| JS | `// #ifdef H5` … `// #endif` | 语句块 |
| 模板 | `<!-- #ifdef MP-WEIXIN -->` … `<!-- #endif -->` | 节点 |
| 样式 | `/* #ifdef H5 */` … `/* #endif */` | 规则 |
| 配置文件 | `// #ifdef H5` … `// #endif` | `pages.json`、`manifest.json` |

`#ifdef` 表示「仅在这些平台编译」，`#ifndef` 表示「除这些平台外编译」。多个平台用 `||` 连接，取反用前缀 `!`。

| 标识 | 平台 |
|---|---|
| `H5` | 浏览器 |
| `MP` | 所有小程序 |
| `MP-WEIXIN` | 微信小程序 |
| `MP-ALIPAY` | 支付宝小程序 |
| `MP-TOUTIAO` | 抖音小程序 |
| `MP-BAIDU` | 百度小程序 |
| `MP-KUAISHOU` | 快手小程序 |
| `APP-PLUS` | App，含 iOS 与 Android |
| `APP-ANDROID` / `APP-IOS` | 单平台 |
| `APP-HARMONY` | 鸿蒙 |

```js
// utils/share.js
export function shareOrder(order) {
  // #ifdef H5
  navigator.clipboard.writeText(`${location.origin}/orders/${order.id}`)
  return 'link'
  // #endif

  // #ifdef MP-WEIXIN
  return 'miniprogram'
  // #endif

  // #ifdef APP-PLUS
  plus.share.sendWithSystem({ type: 'text', content: order.no })
  return 'system'
  // #endif
}
```

```text
构建 mp-weixin 后的 utils/share.js
export function shareOrder(order) {
  return 'miniprogram'
}

构建 h5 后的 utils/share.js
export function shareOrder(order) {
  navigator.clipboard.writeText(`${location.origin}/orders/${order.id}`)
  return 'link'
}
```

样式里的条件编译用于处理只有某端需要的兼容写法：

```css
/* #ifdef MP-WEIXIN */
.card { padding-bottom: calc(24rpx + env(safe-area-inset-bottom)); }
/* #endif */

/* #ifdef H5 */
.card { max-width: 960px; margin: 0 auto; }
/* #endif */
```

边界：条件编译按平台裁剪，裁剪后的代码不再参与类型检查与单元测试。分端逻辑越多，未被测试覆盖的分支越多。控制单文件里的条件编译块数量，超过五处就拆成 `share.h5.js`、`share.mp.js` 之类的平台文件，用 `index.js` 统一导出。

### 2.4 平台差异的三个集中点

差异集中在三处。

- 页面栈：小程序最多 10 层，超出后 `navigateTo` 静默失败，深层页面改用 `redirectTo` 或 `reLaunch`。
- 导航栏：小程序原生导航栏不能完全自定义，H5 端由前端渲染，统一用 `navigationStyle: custom` 自绘。
- 生命周期：小程序有 `onShow`、`onHide`，H5 只有组件生命周期，统一从 `@dcloudio/uni-app` 导入页面钩子。

页面栈深度是硬限制。订单列表 → 详情 → 客户 → 客户订单 → 详情，五步就接近上限。B 端系统层级深，进入第三层后改用 `redirectTo`，返回时用自定义的面包屑，比依赖页面栈稳定。

## 三、组件与 API

uni-app 的内置组件是一层抽象：名字统一，实现分端。`view` 在小程序是原生 `view`，在 H5 是 `uni-view` 元素，在 App 是原生视图。写业务时只用这一层。

### 3.1 内置组件

| uni-app | HTML 对应 | 说明 |
|---|---|---|
| `view` | `div` | 块级容器，默认 `display: block` |
| `text` | `span` | 行内文本，只有它能被长按选中 |
| `image` | `img` | 必须给宽高，默认 320×240 |
| `scroll-view` | 无 | 可滚动区域，需显式设置高度 |
| `swiper` | 无 | 轮播容器 |
| `button` | `button` | 自带 `open-type`，可触发授权、分享 |
| `input` | `input` | 事件是 `@input`，值取 `e.detail.value` |
| `textarea` | `textarea` | 小程序端是原生组件，层级最高 |
| `picker` | `select` | 弹出选择器，不是下拉框 |
| `navigator` | `a` | 声明式跳转 |

```vue
<template>
  <scroll-view scroll-y class="list" @scrolltolower="loadMore">
    <view v-for="item in orders" :key="item.id" class="row" @click="open(item)">
      <text class="no">{{ item.no }}</text>
      <text class="status">{{ item.statusText }}</text>
    </view>
  </scroll-view>
</template>

<script setup>
import { ref } from 'vue'

const orders = ref([])

function loadMore() {
  // 触底加载下一页
}

function open(item) {
  uni.navigateTo({ url: `/subpkg-order/detail/index?id=${item.id}` })
}
</script>

<style scoped>
.list { height: calc(100vh - 88rpx); }
.row { display: flex; justify-content: space-between; padding: 24rpx; }
</style>
```

`scroll-view` 必须有确定高度，否则不滚动。`100vh` 在小程序端等于视口高度，导航栏与 tabBar 由原生绘制，不占这个高度，计算时不需要再减。

### 3.2 单位与样式

`rpx` 是小程序引入的响应式单位：750rpx 等于屏幕宽度。设计稿按 750 宽出图时，量到的像素直接写 `rpx`。

```css
.card {
  width: 690rpx;
  padding: 24rpx;
  border-radius: 16rpx;
  font-size: 28rpx;
}
```

```text
换算关系（1rpx = 屏宽 / 750）
iPhone SE   375pt 屏宽   690rpx = 345px    28rpx = 14px
iPhone 15   393pt 屏宽   690rpx = 361.6px  28rpx = 14.7px
iPad        768pt 屏宽   690rpx = 706.6px  28rpx = 28.7px
```

H5 端的 `rpx` 有一个换算上限，默认按 960px 视口封顶，平板与桌面上不会无限放大。宽屏布局用 `px` 与百分比，`rpx` 只用于移动端尺寸。

小程序端还有两条样式限制：不支持 `*` 选择器，不支持后代选择器以外的复杂组合中的部分形式。类名保持扁平，避免三层以上嵌套。

### 3.3 生命周期

应用、页面、组件三层各有自己的生命周期。业务代码最常打交道的是页面层。

```mermaid
flowchart TD
  N1["onLoad 接收路由参数"] --> N2["onShow 页面显示"]
  N2 --> N3["onReady 首次渲染完成"]
  N3 --> N4["onHide 页面隐藏"]
  N4 --> N2
  N4 --> N5["onUnload 页面销毁"]
  N5 --> N6["组件 onUnmounted"]
  classDef blue fill:#eff6ff,stroke:#93c5fd,color:#1e3a8a;
  classDef green fill:#ecfdf5,stroke:#86efac,color:#166534;
  classDef amber fill:#fffbeb,stroke:#fcd34d,color:#92400e;
  classDef gray fill:#f8fafc,stroke:#cbd5e1,color:#334155;
  class N1 amber;
  class N2,N3 green;
  class N4,N5 gray;
  class N6 blue;
```

| 层级 | 钩子 | 触发时机 |
|---|---|---|
| 应用 | `onLaunch` | 冷启动，全局只一次 |
| 应用 | `onShow` / `onHide` | 前台 / 后台切换 |
| 页面 | `onLoad` | 页面加载，带路由参数 |
| 页面 | `onShow` | 每次显示，含从下级返回 |
| 页面 | `onReady` | 首次渲染完成，可操作节点 |
| 页面 | `onHide` / `onUnload` | 隐藏 / 销毁 |
| 组件 | `mounted` / `unmounted` | Vue 组件生命周期 |

Vue 3 组合式写法从 `@dcloudio/uni-app` 导入页面钩子：

```vue
<script setup>
import { ref } from 'vue'
import { onLoad, onShow, onReady } from '@dcloudio/uni-app'

const orderId = ref('')
const detail = ref(null)

onLoad((query) => {
  orderId.value = query.id
  console.log('onLoad', query.id)
})

onShow(() => {
  console.log('onShow', orderId.value)
})

onReady(() => {
  console.log('onReady')
})
</script>
```

```text
首次进入 /subpkg-order/detail/index?id=1001
onLoad 1001
onShow 1001
onReady

从详情返回列表再进入
onLoad 1001
onShow 1001
onReady
```

`onLoad` 只执行一次，`onShow` 每次显示都执行。列表页的数据刷新放 `onShow`，详情页的参数解析放 `onLoad`。把请求写在 `onLoad` 里，从编辑页返回时数据不会更新。

### 3.4 跨端 API

`uni.` 开头的 API 覆盖网络、存储、媒体、位置、登录、支付。签名统一，回调风格，不传 `success` 时返回 Promise。

```js
// utils/request.js
const BASE_URL = 'https://api.example.com'

export function request(options) {
  return new Promise((resolve, reject) => {
    uni.request({
      url: BASE_URL + options.url,
      method: options.method || 'GET',
      data: options.data,
      header: {
        'content-type': 'application/json',
        authorization: `Bearer ${uni.getStorageSync('token') || ''}`
      },
      timeout: 8000,
      success: (res) => {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          resolve(res.data)
          return
        }
        if (res.statusCode === 401) {
          uni.reLaunch({ url: '/pages/login/index' })
        }
        reject(new Error(`HTTP ${res.statusCode}`))
      },
      fail: (err) => reject(new Error(err.errMsg))
    })
  })
}
```

```text
调用 request({ url: '/api/orders/1001' })
响应 200  {"code":0,"data":{"no":"SO-2026-1001","status":"PAID"}}
返回值     {"code":0,"data":{"no":"SO-2026-1001","status":"PAID"}}

响应 401  请求被拦截，先 reLaunch 到登录页，再抛出 HTTP 401
```

常用 API 在三端的实现不同，签名一致：

| API | H5 | 微信小程序 | App |
|---|---|---|---|
| `uni.login` | 不支持，走账号密码 | `wx.login` 取 code | 微信 / Apple 登录 |
| `uni.scanCode` | 需 HTTPS 与摄像头权限 | 原生扫码 | 原生扫码 |
| `uni.chooseImage` | 文件选择框 | 相册 / 相机 | 相册 / 相机 |
| `uni.setStorageSync` | localStorage | 小程序 Storage | 原生存储 |
| `uni.getSystemInfoSync` | 浏览器信息 | 基础库信息 | 设备信息 |

`uni.getSystemInfoSync` 已拆分为 `getDeviceInfo`、`getWindowInfo`、`getAppBaseInfo`。新代码用拆分后的接口，读取屏幕宽度与状态栏高度：

```js
const { windowWidth, windowHeight, statusBarHeight } = uni.getWindowInfo()
const { platform } = uni.getDeviceInfo()

console.log(windowWidth, windowHeight, statusBarHeight, platform)
```

```text
微信小程序 iPhone 15
393 759 54 ios

H5 桌面 Chrome
1440 812 0 mac
```

边界：H5 端的 `statusBarHeight` 恒为 0，自绘导航栏时要用 `padding-top: env(safe-area-inset-top)` 兜底。小程序与 App 的状态栏高度由系统给，直接加在导航栏高度上。

## 四、打包与发布

同一份源码，三端的构建命令、产物形态、发布通道都不同。构建配置写在 `manifest.json` 与 `vite.config.js` 里，发布流程在各平台的控制台完成。

```mermaid
flowchart TD
  B["npm run build:mp-weixin"] --> P["Vite 构建"]
  P --> D["条件编译裁剪其它平台代码"]
  D --> O["dist/build/mp-weixin"]
  O --> U["微信开发者工具 上传"]
  U --> V["微信后台 提交审核"]
  V --> W["审核通过 发布"]
  classDef blue fill:#eff6ff,stroke:#93c5fd,color:#1e3a8a;
  classDef green fill:#ecfdf5,stroke:#86efac,color:#166534;
  classDef amber fill:#fffbeb,stroke:#fcd34d,color:#92400e;
  classDef gray fill:#f8fafc,stroke:#cbd5e1,color:#334155;
  class B amber;
  class P,D blue;
  class O,U,V,W green;
```

### 4.1 三端差异

| 项 | H5 | 微信小程序 | App |
|---|---|---|---|
| 构建命令 | `build:h5` | `build:mp-weixin` | `build:app` |
| 产物 | 静态文件 | 小程序包 | 原生工程 + JS 包 |
| 体积限制 | 无硬限制 | 主包 2MB，总包 20MB | 安装包 100MB 以内 |
| 发布通道 | 自有服务器 / CDN | 微信后台审核 | 应用商店审核 |
| 更新方式 | 刷新即生效 | 重新提交审核 | wgt 热更新或整包 |
| 环境变量 | `.env` 文件 | `.env` 文件 | `.env` 文件 |

CLI 项目的构建与开发命令：

```bash
npx degit dcloudio/uni-preset-vue#vite my-app
cd my-app
pnpm install

pnpm dev:h5
pnpm dev:mp-weixin
pnpm build:h5
pnpm build:mp-weixin
```

```text
VITE v5.4.11  ready in 412 ms

➜  Local:   http://localhost:5173/
➜  Network: use --host to expose

构建输出
dist/build/mp-weixin  主包 1.42 MB
dist/build/h5         总大小 1.86 MB，gzip 后 512 KB
```

`manifest.json` 里按端写配置，条件编译同样适用：

```jsonc
{
  "name": "订单管理",
  "appid": "__UNI__A1B2C3",
  "vueVersion": "3",
  "h5": {
    "router": { "mode": "history", "base": "/admin/" },
    "title": "订单管理"
  },
  "mp-weixin": {
    "appid": "wx0000000000000000",
    "setting": { "urlCheck": false, "es6": true, "minified": true },
    "usingComponents": true
  },
  "app-plus": {
    "distribute": {
      "android": { "permissions": ["<uses-permission android:name=\"android.permission.CAMERA\"/>"] },
      "ios": { "privacyDescription": { "NSCameraUsageDescription": "扫码录入订单" } }
    }
  }
}
```

H5 的 `base` 必须与部署路径一致。部署在 `/admin/` 下而 `base` 留空，静态资源会 404，页面白屏。

### 4.2 小程序的体积与分包

主包 2MB 是硬限制，超过后无法上传。主包只放启动页、登录页、tabBar 页与公共组件，业务页进分包。

| 包 | 内容 | 体积（示例） |
|---|---|---|
| 主包 | 登录、工作台、公共组件、请求封装 | 1.42 MB |
| `subpkg-order` | 订单列表、详情、退款申请 | 680 KB |
| `subpkg-inventory` | 库存查询、盘点 | 420 KB |
| 合计 | | 2.52 MB |

分包配置写在 `pages.json` 的 `subPackages` 里，`preloadRule` 控制预下载时机。分包之间的公共依赖要提到主包，否则会被重复打包进每个分包。

### 4.3 App 的打包与热更新

App 端有两种打包方式：HBuilderX 云打包，或使用离线 SDK 在本地出包。云打包使用 DCloud 的证书托管，本地打包需要自己配置 Xcode 与 Android Studio。

```js
// 检查并安装 wgt 热更新包
function checkUpdate() {
  uni.request({
    url: 'https://api.example.com/app/version',
    data: { platform: uni.getDeviceInfo().platform, version: plus.runtime.version },
    success: (res) => {
      const { url, version } = res.data
      if (version === plus.runtime.version) return
      uni.downloadFile({
        url,
        success: (file) => {
          plus.runtime.install(file.tempFilePath, { force: false }, () => {
            plus.runtime.restart()
          })
        }
      })
    }
  })
}
```

```text
当前版本 2.3.0，服务端返回 2.3.1
下载 wgt 12.4 MB → 安装 → 重启
plus.runtime.version  2.3.0 → 2.3.1
```

边界：wgt 只能更新 JS 与资源，不能新增原生插件、不能改权限声明。涉及原生能力的版本必须走整包更新与应用商店审核。iOS 端的热更新条款由 App Store 审核指南约束，业务代码的动态下发要留在允许范围内。

## 五、案例实践

### 5.1 案例背景

一个 B 端订单管理 SaaS，620 家付费客户，客单价 3.87 万元/年（示例）。业务覆盖订单、退款、库存、客户、权限五个模块。已有 Vue 3 + Vite 的 H5 后台，桌面端使用。

客户提出三个新场景：客户老板在手机上查看订单与营收；客服在微信里直接打开小程序处理退款；仓库人员用 App 扫码出入库。团队六人，Vue 技术栈，没有原生开发能力。

目标是用一套代码覆盖三端，共用业务逻辑，只对扫码、分享、导航栏做分端处理。

### 5.2 案例实操

第一步，定结构。

主包只留登录与工作台，业务按模块拆分包。请求封装、金额格式化、权限判断放 `utils` 与 `stores`，三端共用。

```jsonc
{
  "pages": [
    { "path": "pages/login/index", "style": { "navigationStyle": "custom" } },
    { "path": "pages/workbench/index", "style": { "navigationBarTitleText": "工作台" } }
  ],
  "subPackages": [
    { "root": "subpkg-order", "pages": [
      { "path": "list/index", "style": { "navigationBarTitleText": "订单" } },
      { "path": "detail/index", "style": { "navigationBarTitleText": "订单详情" } }
    ]},
    { "root": "subpkg-refund", "pages": [
      { "path": "apply/index", "style": { "navigationBarTitleText": "退款申请" } }
    ]},
    { "root": "subpkg-inventory", "pages": [
      { "path": "scan/index", "style": { "navigationBarTitleText": "扫码出入库" } }
    ]}
  ]
}
```

第二步，抽跨端层。

H5 后台的组件库依赖 DOM，不能直接复用。列表、表单、弹层改用内置组件与 `uni-ui`，业务逻辑以组合函数的形式抽出，页面只做渲染。

```js
// composables/useOrderList.js
import { ref } from 'vue'
import { request } from '@/utils/request'

export function useOrderList() {
  const list = ref([])
  const total = ref(0)
  const loading = ref(false)
  let page = 1

  async function load(reset = false) {
    if (reset) { page = 1; list.value = [] }
    loading.value = true
    try {
      const res = await request({
        url: '/api/orders',
        data: { page, size: 20, status: 'PAID' }
      })
      list.value = list.value.concat(res.data.items)
      total.value = res.data.total
      page += 1
    } finally {
      loading.value = false
    }
  }

  return { list, total, loading, load }
}
```

```text
首次 load()         list 20 条，total 386，page 2
触底 load()         list 40 条，total 386，page 3
切换筛选 load(true) list 20 条，page 2
```

分端能力用条件编译集中到三个文件，页面里只调用统一函数：

```js
// utils/platform.js
export function scanOrderCode() {
  // #ifdef APP-PLUS
  return new Promise((resolve, reject) => {
    uni.scanCode({ scanType: ['barCode'], success: (r) => resolve(r.result), fail: reject })
  })
  // #endif

  // #ifndef APP-PLUS
  return Promise.reject(new Error('当前端不支持扫码'))
  // #endif
}

export function shareOrder(order) {
  // #ifdef MP-WEIXIN
  return { type: 'miniprogram', path: `/subpkg-order/detail/index?id=${order.id}` }
  // #endif
  // #ifdef H5
  return { type: 'link', url: `${location.origin}/admin/orders/${order.id}` }
  // #endif
}
```

第三步，适配与发布。

| 项 | 改动前 | 改动后 |
|---|---|---|
| 布局单位 | `px` 固定宽 | `rpx` + 百分比 |
| 导航栏 | 桌面侧边栏 | 移动端底部 tabBar + 自绘顶栏 |
| 表格 | `el-table` 12 列 | 卡片列表，主信息 3 项 + 详情页展开 |
| 弹层 | `el-dialog` | 全屏页面跳转 |
| 扫码 | 无 | App 端 `uni.scanCode`，其它端隐藏入口 |
| 登录 | 账号密码 | 小程序走 `uni.login`，App 走微信授权 |

自绘导航栏按状态栏高度撑开，三端一致：

```vue
<template>
  <view class="navbar" :style="{ paddingTop: statusBarHeight + 'px' }">
    <text class="title">{{ title }}</text>
  </view>
</template>

<script setup>
import { ref } from 'vue'
const statusBarHeight = ref(uni.getWindowInfo().statusBarHeight || 0)
defineProps({ title: { type: String, default: '' } })
</script>

<style scoped>
.navbar { height: 88rpx; display: flex; align-items: center; justify-content: center; }
.title { font-size: 32rpx; font-weight: 600; }
</style>
```

三端分别构建并验证：

```bash
pnpm build:h5
pnpm build:mp-weixin
pnpm build:app
```

```text
H5          首屏 LCP 1.6s，包体 gzip 512 KB
mp-weixin   主包 1.42 MB，订单分包 680 KB，冷启动 1.1s
app         安装包 38.6 MB，扫码识别 0.4s，首屏 1.3s
```

### 5.3 案例结果

```text
代码共用率            82%（业务逻辑与页面结构）
三端页面数            34 个，分端文件 6 个
主包体积              2.1 MB → 1.42 MB
小程序冷启动          1.9s → 1.1s
H5 首屏 LCP          4.2s → 1.6s
订单列表滚动帧率      38fps → 57fps
退款平均处理时长      6.4 分钟 → 2.1 分钟
移动端订单查询占比    12% → 47%
上线客户数            620 家，客单价 3.87 万元/年（示例）
三端发布周期          14 天 → 3 天
条件编译块            47 处 → 9 处
```
