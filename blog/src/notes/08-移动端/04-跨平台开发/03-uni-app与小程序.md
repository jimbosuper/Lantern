---
title: "uni-app与小程序"
category: "08-移动端"
---

# uni-app与小程序

> 这篇从 uni-app 与微信/支付宝/抖音小程序的定位和运行机制讲起，经过 Vue 3 + Vite 工程搭建、setup 与生命周期、pages.json 路由与分包、平台 API 与条件编译、三端构建上传审核，最后落到包体与 setData 优化、驳回原因排障和一个可发布的门店盘点小程序案例。

> 学完能用 uni-app（Vue 3 + Vite）开发并发布到微信、支付宝、抖音小程序的同一套代码：按平台条件编译登录、支付、位置与分享，把主包控制在 2MB 内，并能定位编译、预览、审核与线上故障。

## 一、uni-app 与小程序定位与边界

![uni-app与小程序技术全景](./assets/03-uni-app与小程序/01-技术全景.svg)

**核心判断**：uni-app 是“Vue 3 语法 + 多端编译器 + 平台 API 适配层”，小程序是各平台自有的宿主运行环境；跨端复用的是页面结构、组件与业务逻辑，不是 100% 的平台能力。登录、支付、分享、定位、隐私授权和包体规则必须逐端适配与真机验证。

> 版本基线（2026-11）：uni-app Vue 3 + Vite 编译线（HBuilderX 5.38.2026113003 为 2026-11-30 正式版，5.39 于 2026-12 发布）、Vue 3.5+、Vite 5.x、Node.js 22 LTS、HBuilderX 5.3x；微信开发者工具 2.02.x（稳定版 2.02.2612010）、微信基础库 3.18.x（3.18.2 为主流）、支付宝小程序基础库 2.10+、抖音小程序基础库 3.x。微信主包与单分包各 2MB、总包 30MB（服务商代开发 ≤20MB）。

### 1.1 三端小程序与 uni-app 的分工

| 维度 | 微信小程序 | 支付宝小程序 | 抖音小程序 | uni-app |
|---|---|---|---|---|
| 宿主机 | 微信客户端 | 支付宝客户端 | 抖音客户端 | 源码 + 编译器，不改宿主 |
| 原生开发 | WXML/WXSS/JS | AXML/ACSS/JS | TTML/TTSS/JS | Vue 3 SFC（`.vue`） |
| 包体限制 | 主包 2MB / 单分包 2MB / 总包 30MB | 主包 4MB / 单分包 4MB / 总包 20MB | 主包 4MB / 单分包 4MB / 总包 16MB | 按目标平台分别校验 |
| 基础库 | 3.18.x | 2.10+ | 3.x | 由各端开发者工具选择 |
| 适合 | 社交/零售/工具 | 支付/政务/本地生活 | 内容/营销/电商 | 同业务多端复用 |
| 成本 | 单端最低 | 单端独立开发 | 单端独立开发 | 一套代码 + 平台差异适配 |

| 场景 | 选型建议 |
|---|---|
| 只做微信单端、追新渲染引擎（Skyline）或原生新 API | 原生小程序 + TypeScript 更直接，uni-app 新能力适配通常滞后 |
| 同时上微信 + 支付宝 + 抖音，页面/表单/列表为主 | uni-app（Vue 3 + Vite）收益最大，一套页面与业务逻辑三端复用 |
| 已有原生 App，要小程序 + 插件能力 | 可用 uni-app，但复杂原生能力需 UTS/原生插件，不属于本文范围 |

![三端小程序与 uni-app 的分工](./assets/03-uni-app与小程序/02-三端小程序与-uni-app-的分工.svg)

> 边界：uni-app 不承诺“一套代码零改动上三端”。支付、登录、分享、隐私授权、包体规则和审核政策是平台级的，编译通过不等于三端可用；本文只讲 uni-app（Vue 3 + Vite）编译到小程序，uni-app x（UTS/UVue）是另一条技术线，不混用结论。

### 1.2 小程序的运行机制：双线程与 setData

小程序不是浏览器：逻辑层（JSCore/V8）与视图层（WebView 或 Skyline）分属两个线程，逻辑层不能直接操作 DOM；页面数据通过 `setData` 从逻辑层序列化后发到视图层渲染。uni-app 的 Vue 运行时跑在逻辑层，响应式数据变化后由框架做 diff 再调用 `setData`。

三条直接推论：

- 不要把与模板无关的大对象、原始接口响应放进响应式状态，否则每次变化都要序列化传输；
- `setData` 要少而小：分页、只更新变化的字段、避免在 `onPageScroll` 或高频输入里 `setData` 整表；
- 逻辑层没有 `window`/`document`，节点尺寸与滚动位置用 `uni.createSelectorQuery()` 查询，不能套用 Web DOM 写法。

## 二、环境与最小工程

### 2.1 工具链与版本基线

| 工具 | 作用 | 说明 |
|---|---|---|
| Node.js 22 LTS | CLI 编译与依赖安装 | Vue 3/Vite 版要求 Node 18+/20+，统一 22 LTS |
| HBuilderX 5.3x | 可视化创建/运行/发行 | 可视化项目的编译器内置在 IDE，产物在 `unpackage/dist/` |
| 微信开发者工具 2.02.x | 微信小程序预览、上传 | 稳定版 2.02.2612010（2026-12），基础库选 3.18.x |
| 支付宝小程序开发者工具 | 支付宝小程序预览、上传 | 最新稳定版 |
| 抖音开发者工具 | 抖音小程序预览、上传 | 最新稳定版 |
| 真机 | 三端各一台测试机 | 登录、支付、定位、扫码必须在真机与体验版验证 |

推荐 CLI 工程：编译器版本锁在 `package.json`，可接 CI，也能用任意 IDE 编辑。

```bash
# 终端：创建 Vue 3 + Vite + TS 工程并编译到微信小程序（命令目录：~/workdir）
npx degit dcloudio/uni-preset-vue#vite-ts stocktake-mp
cd stocktake-mp && npm install
npm run dev:mp-weixin
```

预期输出（示例）：

```text
DONE  Build complete. Watching for changes...
```

随后打开微信开发者工具，导入目录 `stocktake-mp/dist/dev/mp-weixin`（生产构建对应 `dist/build/mp-weixin`）。升级编译器依赖用 `npx @dcloudio/uvm@latest`，所有 `@dcloudio/*` 包保持同一版本线。

### 2.2 工程目录与关键配置

```text
stocktake-mp/
├── src/
│   ├── pages/{index/index.vue,mine/index.vue,login/index.vue}
│   ├── packages/{scan/pages/index/index.vue,report/pages/index/index.vue}
│   ├── api/{request.ts,tasks.ts}
│   ├── components/TaskCard/TaskCard.vue
│   ├── stores/session.ts
│   ├── utils/platform.ts
│   ├── App.vue
│   ├── main.ts
│   ├── manifest.json
│   ├── pages.json
│   └── static/
├── package.json
├── tsconfig.json
└── vite.config.ts
```

`package.json` 的三端脚本（依赖版本由模板与 `@dcloudio/uvm` 锁定，`@dcloudio/*` 不要混用版本）：

```jsonc
// stocktake-mp/package.json（节选）
{
  "scripts": {
    "dev:mp-weixin": "uni -p mp-weixin",
    "build:mp-weixin": "uni build -p mp-weixin",
    "dev:mp-alipay": "uni -p mp-alipay",
    "build:mp-alipay": "uni build -p mp-alipay",
    "dev:mp-toutiao": "uni -p mp-toutiao",
    "build:mp-toutiao": "uni build -p mp-toutiao"
  }
}
```

`src/manifest.json` 放平台 AppID、权限声明与小程序特有配置；`pages.json` 放页面、分包与 tabBar（下一节展开）：

```jsonc
// stocktake-mp/src/manifest.json
{
  "name": "门店盘点",
  "appid": "__UNI__STOCKTAKE",
  "versionName": "1.0.0",
  "versionCode": "100",
  "mp-weixin": {
    "appid": "wx0000000000000000",
    "setting": { "urlCheck": true, "es6": true, "minified": true },
    "usingComponents": true,
    "lazyCodeLoading": "requiredComponents",
    "permission": {
      "scope.userLocation": { "desc": "用于校验盘点是否在门店范围内" }
    },
    "requiredPrivateInfos": ["getLocation"]
  },
  "mp-alipay": { "appid": "2021000000000000" },
  "mp-toutiao": { "appid": "tt0000000000000000" }
}
```

`src/main.ts` 用 `createSSRApp` 导出 `createApp`（Vue 3 的 uni-app 固定写法），并注册 Pinia：

```ts
// stocktake-mp/src/main.ts
import { createSSRApp } from 'vue';
import { createPinia } from 'pinia';
import App from './App.vue';

export function createApp() {
  const app = createSSRApp(App);
  app.use(createPinia());
  return { app };
}
```

```vue
<!-- stocktake-mp/src/App.vue -->
<script setup lang="ts">
import { onLaunch } from '@dcloudio/uni-app';
onLaunch(() => console.log('stocktake launch'));
</script>
```

> 边界：`manifest.json` 的 `urlCheck: false` 只用于本地开发绕过域名校验；生产必须在各平台后台配置 HTTPS 合法域名，并在 `setting` 中保持 `urlCheck: true`。填写真实 AppID 前先用测试号验证编译与预览。

### 2.3 最小页面与预览验证

最小页面可以是 `pages/index/index.vue` 里一个 `<view><text>门店盘点</text></view>`；完整页面见 3.1。构建一次并检查产物：

```bash
# 终端：生产构建并查看微信产物（命令目录：stocktake-mp/）
npm run build:mp-weixin
ls dist/build/mp-weixin
```

预期输出（节选）：

```text
DONE  Build complete. The dist/build/mp-weixin directory is ready to be deployed.
app.js  app.json  app.wxss  common  pages  project.config.json  static
```

在微信开发者工具中看到“门店盘点”页面且编译器无报错，Env 就绪。

## 三、Vue 3 语法在 uni-app 的落地

### 3.1 setup 与生命周期差异

页面统一用 `<script setup lang="ts">`；页面级生命周期从 `@dcloudio/uni-app` 引入，不是 Vue 的 `onMounted`。`onLoad` 只执行一次并接收路由参数，列表刷新放 `onShow`（返回页面、切 Tab 都会触发）。

```vue
<!-- stocktake-mp/src/pages/index/index.vue -->
<script setup lang="ts">
import { ref } from 'vue';
import { onLoad, onShow, onPullDownRefresh } from '@dcloudio/uni-app';
import { fetchTasks, type Task } from '@/api/tasks';

const tasks = ref<Task[]>([]);
const loading = ref(false);

async function load() {
  loading.value = true;
  try {
    tasks.value = await fetchTasks();
  } finally {
    loading.value = false;
    uni.stopPullDownRefresh();
  }
}
onLoad((query) => console.log('from', query?.from)); // 只触发一次，读页面参数
onShow(() => { void load(); }); // 每次页面可见都刷新
onPullDownRefresh(() => { void load(); });
</script>

<template>
  <view class="page">
    <view v-if="loading" class="tip">加载中…</view>
    <view v-for="task in tasks" :key="task.id" class="card">
      <text class="name">{{ task.storeName }}</text>
      <text class="meta">待盘 {{ task.pending }} 项</text>
    </view>
  </view>
</template>

<style scoped>
.page { padding: 24rpx; background: #f8fafc; min-height: 100vh; }
.card { padding: 28rpx; margin-bottom: 20rpx; border-radius: 20rpx; background: #fff; }
.name { font-size: 32rpx; font-weight: 600; }
.meta { font-size: 26rpx; color: #64748b; }
</style>
```

| 生命周期 | 触发时机 | 注意事项 |
|---|---|---|
| `setup` | 组件实例创建前 | 不访问 DOM；页面参数在 `onLoad` 取 |
| `onLoad(query)` | 页面加载一次 | 接收路由参数，做一次性初始化 |
| `onShow` | 每次页面可见（返回、切 Tab） | 刷新列表、重算状态放这里 |
| `onReady` | 首次渲染完成 | 需要查询节点尺寸时使用 |
| `onHide` / `onUnload` | 切后台 / 页面销毁 | 清理定时器与 `uni.$off` |
| `onPullDownRefresh` / `onReachBottom` | 下拉刷新 / 触底 | 需在 `pages.json` 开启 `enablePullDownRefresh` |
| `onShareAppMessage` | 用户触发分享 | 返回 `{ title, path }`，平台支持度见第五节 |
| `onMounted` | 组件挂载完成 | 组件级逻辑可用；页面参数不要在 `onMounted` 里取 |

### 3.2 模板、组件与样式差异

模板只能用小程序组件（`view`、`text`、`image`、`button`、`scroll-view` 等），不是 HTML 标签；样式用 `rpx`（750 设计稿宽度自适应），支持 `scoped`、`flex`、`class`/`style` 绑定；不能使用 `window`、`document`、CSS 选择器里的标签通配与复杂伪类，三端默认样式也有差异。

```vue
<!-- stocktake-mp/src/components/TaskCard/TaskCard.vue（easycom 自动引入） -->
<script setup lang="ts">
defineProps<{ id: string; storeName: string; pending: number }>();
const emit = defineEmits<{ (e: 'open', id: string): void }>();
</script>
<template>
  <view class="card" @tap="emit('open', id)">
    <text class="name">{{ storeName }}</text>
    <text class="meta">待盘 {{ pending }} 项</text>
  </view>
</template>
<style scoped>
.card { padding: 28rpx; margin-bottom: 20rpx; border-radius: 20rpx; background: #fff; }
.name { font-size: 32rpx; font-weight: 600; }
.meta { font-size: 26rpx; color: #64748b; }
</style>
```

- easycom 约定：`components/组件名/组件名.vue` 无需 import 即可在页面模板使用；被分包页面独占的大组件放在分包目录内，避免进主包；
- 列表渲染用 `v-for` + 业务 `:key`，不要用 index；`v-if` 与 `v-for` 不要写在同一节点上；
- 原生按钮能力（如微信 `open-type="share"`）需要用条件编译区分平台，不能假设三端按钮属性一致；
- 复杂动画优先 CSS transition/animation，少用 JS 逐帧改样式（每次都要 `setData`）。

### 3.3 状态与页面通信

中小项目用 Pinia 管理跨页面状态（登录态、用户信息、待同步队列），组件内状态用 `ref`/`computed` 即可：

```ts
// stocktake-mp/src/stores/session.ts
import { defineStore } from 'pinia';
import { ref } from 'vue';

export const useSessionStore = defineStore('session', () => {
  const token = ref<string>(uni.getStorageSync('token') ?? '');
  const userName = ref('');
  function setToken(value: string) {
    token.value = value;
    uni.setStorageSync('token', value);
  }
  function logout() {
    token.value = '';
    userName.value = '';
    uni.removeStorageSync('token');
  }
  return { token, userName, setToken, logout };
});
```

| 方式 | 适用 | 注意 |
|---|---|---|
| 路由 query | 传 id、页码等简单参数 | 用 `encodeURIComponent` 编码，`onLoad` 中解码；不要传 token |
| Pinia | 跨页面共享登录态、草稿、列表筛选 | 页面刷新后内存状态丢失，关键的持久化到 storage |
| `uni.$emit` / `uni.$on` | 事件通知（如提交成功刷新上一页） | 在 `onUnload` 里 `uni.$off` 清理，避免重复监听 |
| `uni.setStorageSync` | 轻量持久化（token、门店 id） | 同步 API 会阻塞逻辑层，大对象不要同步读写 |

> 边界：小程序本地存储是按小程序维度隔离的，不是安全存储；不要存密码、支付密钥等敏感凭证，token 应设置短有效期并支持服务端失效。`uni.setStorageSync` 单次只存小数据，离线列表用分页缓存或云数据库/服务端同步。

## 四、页面、路由与组件

### 4.1 pages.json 结构与分包

`pages.json` 是小程序的“路由表 + 全局外观配置”，编译后生成各端的 `app.json`。首页必须是 `pages` 第一项；tabBar 页面必须放主包且 2–5 个；分包用 `subPackages` 声明，`root` 与页面 `path` 拼接成完整路径。

```jsonc
// stocktake-mp/src/pages.json
{
  "pages": [
    { "path": "pages/index/index", "style": { "navigationBarTitleText": "待盘任务", "enablePullDownRefresh": true } },
    { "path": "pages/mine/index", "style": { "navigationBarTitleText": "我的" } },
    { "path": "pages/login/index", "style": { "navigationBarTitleText": "登录" } }
  ],
  "subPackages": [
    { "root": "packages/scan", "pages": [{ "path": "index/index", "style": { "navigationBarTitleText": "扫码盘点" } }] },
    { "root": "packages/report", "pages": [{ "path": "index/index", "style": { "navigationBarTitleText": "盘点报告" } }] }
  ],
  "preloadRule": {
    "pages/index/index": { "network": "all", "packages": ["packages/scan"] }
  },
  "tabBar": {
    "color": "#64748b",
    "selectedColor": "#2563eb",
    "list": [
      { "pagePath": "pages/index/index", "text": "任务" },
      { "pagePath": "pages/mine/index", "text": "我的" }
    ]
  },
  "globalStyle": {
    "navigationBarTitleText": "门店盘点",
    "navigationBarBackgroundColor": "#ffffff",
    "backgroundColor": "#f8fafc"
  }
}
```

分包规则：进入分包页面时客户端才下载对应分包；`preloadRule` 可在首页阶段预下载高频分包（如扫码页），减少首次进入等待；`tabBar` 页不能放分包；Vue 3 + Vite 下公共依赖容易集中打进主包 `common/vendor.js`，分包划分后仍需用产物体积工具确认归属，不能只看源码目录。

### 4.2 路由跳转与传参

| API | 行为 | 适用场景 | 限制 |
|---|---|---|---|
| `uni.navigateTo` | 保留当前页，入栈新页 | 列表进详情、进分包页 | 页面栈最多 10 层，不能跳 tabBar 页 |
| `uni.redirectTo` | 关闭当前页再跳 | 登录后回首页、表单提交后 | 不能跳 tabBar 页 |
| `uni.switchTab` | 切换 tabBar 页并关闭其他页 | 底部导航切换 | URL 不能带参数 |
| `uni.reLaunch` | 关闭所有页面后打开 | 登录失效重登、退出登录 | 频繁调用会闪烁 |
| `uni.navigateBack` | 返回上一页或指定层数 | 取消、保存完成 | 栈底无法返回 |

传参示例：`uni.navigateTo({ url: '/packages/scan/pages/index/index?taskId=' + encodeURIComponent(id) })`，目标页在 `onLoad((query) => { const taskId = decodeURIComponent(query.taskId ?? ''); })` 中读取并校验。对象参数只传 id，完整数据放 Pinia 或通过接口重新拉取。小程序没有全局路由守卫：登录校验放在 `App.vue` 的 `onLaunch`（恢复 token）和页面 `onShow`（`session.token` 为空时 `uni.reLaunch('/pages/login/index')`），支付、提交等关键动作前再校验一次。

### 4.3 组件与分包边界

- 全局复用组件放 `src/components/`（easycom），只被某个分包使用的页面组件放 `packages/<分包>/components/`，避免打进主包；
- 页面内大列表拆成行组件，配合 `v-for` key；组件 props 用 TypeScript 类型声明，事件用 `defineEmits`，不直接修改 props；
- 静态图片按使用方存放：主包用 `src/static/`，分包独占图片放分包目录；超过 100KB 的图优先放 CDN，不要 base64 内联；
- 跨页面通信统一走 Pinia 或 `uni.$emit`，不要依赖 `getCurrentPages()` 直接改上一页实例。

## 五、平台 API 与条件编译

### 5.1 条件编译语法与平台符号

条件编译在**编译期**裁剪代码，不进入其他平台产物；运行时 `if` 会把所有平台分支都打进去。支持在 JS/TS、模板、样式与 `pages.json` 中使用注释语法：

| 平台 | 符号 | 登录提供方 | 支付提供方 |
|---|---|---|---|
| 微信小程序 | `MP-WEIXIN` | `weixin` | `wxpay` |
| 支付宝小程序 | `MP-ALIPAY` | `alipay` | `alipay` |
| 抖音小程序 | `MP-TOUTIAO` | `toutiao` | `toutiao` |
| H5 / App | `H5` / `APP-PLUS` | 自有实现 | 自有实现 |

```ts
// stocktake-mp/src/utils/platform.ts（条件编译语法示意）：仅微信与支付宝保留，其余平台编译时移除
// #ifdef MP-WEIXIN || MP-ALIPAY
console.log('wechat or alipay');
// #endif
// #ifndef H5
console.log('all mini programs');
// #endif
```

模板中写 `<!-- #ifdef MP-WEIXIN --> ... <!-- #endif -->`，样式中写 `/* #ifdef MP-WEIXIN */ ... /* #endif */`。不要把平台判断集中写成一个巨型 `if`，按能力拆成 `utils/platform.ts` 里的小函数，页面只调统一函数。

### 5.2 登录：code 换 token

三端登录都是“客户端拿一次性凭证 → 服务端用 AppID/Secret 换取 openid/用户标识 → 返回业务 token”。AppSecret 只能放服务端；客户端 code 一次性、短有效期，失败需重新调用 `uni.login`。

```ts
// stocktake-mp/src/utils/platform.ts
export async function getLoginCode(): Promise<string> {
  let code = '';
  // #ifdef MP-WEIXIN
  const wxRes = await uni.login({ provider: 'weixin' });
  code = wxRes.code ?? '';
  // #endif
  // #ifdef MP-ALIPAY
  const aliRes = await uni.login({ provider: 'alipay' });
  code = (aliRes as unknown as { authCode?: string }).authCode ?? aliRes.code ?? '';
  // #endif
  // #ifdef MP-TOUTIAO
  const dyRes = await uni.login({ provider: 'toutiao' });
  code = dyRes.code ?? '';
  // #endif
  if (!code) throw new Error('未获取到登录凭证');
  return code;
}
```

| 平台 | 客户端调用 | 服务端换取 | 常见坑 |
|---|---|---|---|
| 微信 | `uni.login({ provider: 'weixin' })` 取 `code` | `jscode2session`（AppID + Secret）得 openid/session_key | AppID 与小程序后台不一致；code 被重复使用 |
| 支付宝 | `uni.login({ provider: 'alipay' })` 取 `authCode`（部分版本字段为 `code`） | 支付宝开放平台换取用户标识与 token | 只取 `code` 导致空值（见案例复盘） |
| 抖音 | `uni.login({ provider: 'toutiao' })` 取 `code` | 抖音开放平台换取 openid/session | 平台标识写错成 `douyin`；未开通登录能力 |

微信 `getUserProfile` 已不再返回真实昵称头像，头像昵称改用 `open-type="chooseAvatar"` 与昵称输入组件；收集头像、手机号、位置等需先完成平台隐私指引配置与授权，不能默认弹窗即视为同意。

### 5.3 支付、位置、分享与权限

**支付**：客户端只负责“唤起收银台”，订单创建、签名、金额校验、回调验签与订单状态查询都在服务端。三端参数不同且不可混用：

- 微信：服务端下单并签名后返回 `timeStamp`、`nonceStr`、`package`、`signType`、`paySign`，客户端 `uni.requestPayment({ provider: 'wxpay', ...params })`；
- 支付宝：服务端返回交易号或签名订单串，客户端用 `provider: 'alipay'` 调 `uni.requestPayment`（参数名以平台文档与当前 `@dcloudio` 版本为准）；
- 抖音：服务端按抖音支付创建订单并签名，客户端用 `provider: 'toutiao'` 调用。

支付成功/失败回调都不可信：`success` 后必须请求服务端“查询订单状态”；`fail` 中区分用户取消与真实失败，取消不提示报错。生产环境关闭沙箱，先在体验版走完 0.01 元或沙箱订单全流程再提审。

**定位与权限**：`scope.userLocation` 需在 `manifest.json` 的 `permission` 写用途说明，微信还需在 `requiredPrivateInfos` 声明 `getLocation` 并在后台隐私指引勾选；被拒绝后引导去 `uni.openSetting`：

```ts
// stocktake-mp/src/utils/permission.ts
export async function getStoreLocation() {
  const setting = await uni.getSetting();
  if (setting.authSetting['scope.userLocation'] === false) {
    const modal = await uni.showModal({ title: '需要定位权限', content: '用于校验盘点是否在门店范围内' });
    if (!modal.confirm) throw new Error('用户拒绝定位权限');
    await uni.openSetting();
  }
  const loc = await uni.getLocation({ type: 'gcj02' });
  return { latitude: loc.latitude, longitude: loc.longitude };
}
```

**分享**：微信页面定义 `onShareAppMessage(() => ({ title: '门店盘点任务', path: '/pages/index/index' }))`，模板分享按钮加 `open-type="share"`（条件编译仅微信加该属性）；朋友圈分享用 `onShareTimeline`。支付宝与抖音的分享入口和能力不同，封装到 `utils/platform.ts` 并按端条件编译，不要假设同一套按钮属性通用。审核禁止“分享得奖励/必须分享才能用”等诱导分享。

**常见权限与配置清单**：

| 能力 | 客户端声明/调用 | 平台后台配置 |
|---|---|---|
| 相机扫码 | `uni.scanCode`（调起宿主扫码） | 隐私指引勾选用相机；小程序类目允许 |
| 定位 | `uni.getLocation` + `scope.userLocation` | 微信 `requiredPrivateInfos: ["getLocation"]` + 隐私指引 |
| 相册/图片 | `uni.chooseImage` | 隐私指引勾选相册/摄像头 |
| 手机号/头像昵称 | 平台专用按钮/组件 | 微信认证与隐私指引；用户主动授权 |

> 边界：权限声明必须与实际调用的 API 一致，“申请了不用”或“用了不声明”都是常见驳回点。开发阶段可以在开发者工具勾选“不校验合法域名”，但体验版与审核环境以线上配置为准，必须提前把 `request`/`uploadFile`/`downloadFile` 的 HTTPS 域名加入各平台白名单。

### 5.4 请求封装与错误处理

`uni.request` 三端通用，但没有 axios 式拦截器，统一封装 `api/request.ts`：拼 baseURL、带 token、8 秒超时、统一解包 `{ code, message, data }`、401 清理登录态并回登录页、区分网络错误与业务错误。

```ts
// stocktake-mp/src/api/request.ts
const BASE_URL = 'https://api.example.com';

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); this.name = 'ApiError'; }
}

export function request<T>(path: string, options: { method?: 'GET' | 'POST'; data?: Record<string, unknown> } = {}): Promise<T> {
  return new Promise((resolve, reject) => {
    const token = uni.getStorageSync('token') as string | undefined;
    uni.request({
      url: `${BASE_URL}${path}`,
      method: options.method ?? 'GET',
      data: options.data,
      timeout: 8000,
      header: token ? { Authorization: `Bearer ${token}` } : {},
      success: (res) => {
        const body = res.data as { code?: string; message?: string; data?: T };
        if (res.statusCode === 401) {
          uni.removeStorageSync('token');
          uni.reLaunch({ url: '/pages/login/index' });
          reject(new ApiError(401, 'UNAUTHORIZED', '登录已失效，请重新登录'));
          return;
        }
        if (res.statusCode >= 200 && res.statusCode < 300 && (body.code === undefined || body.code === 'OK')) {
          resolve((body.data ?? body) as T);
          return;
        }
        reject(new ApiError(res.statusCode, body.code ?? 'HTTP_ERROR', body.message ?? `请求失败（${res.statusCode}）`));
      },
      fail: (err) => reject(new ApiError(0, 'NETWORK_ERROR', err.errMsg || '网络异常，请稍后重试')),
    });
  });
}
```

页面里用 `try/catch` 统一提示：可重试错误（超时、断网）保留输入并允许点重试，业务错误（422、库存不足等）展示服务端文案，401 交给封装层跳登录。不要在每个页面各自拼 URL 与 `uni.request`。

## 六、多端发布

### 6.1 构建命令与产物

| 平台 | 开发命令（监听） | 生产命令 | 产物目录 | 打开工具 |
|---|---|---|---|---|
| 微信小程序 | `npm run dev:mp-weixin` | `npm run build:mp-weixin` | `dist/build/mp-weixin` | 微信开发者工具 |
| 支付宝小程序 | `npm run dev:mp-alipay` | `npm run build:mp-alipay` | `dist/build/mp-alipay` | 支付宝小程序开发者工具 |
| 抖音小程序 | `npm run dev:mp-toutiao` | `npm run build:mp-toutiao` | `dist/build/mp-toutiao` | 抖音开发者工具 |

HBuilderX 可视化项目的产物在 `unpackage/dist/dev|build/mp-*`；CLI 项目在 `dist/dev|build/mp-*`。生产构建会压缩代码并去掉没有开启的条件平台分支，提交审核前必须用 build 产物，不要上传 dev 产物。

```bash
# 终端：三端生产构建（命令目录：stocktake-mp/）
npm run build:mp-weixin
npm run build:mp-alipay
npm run build:mp-toutiao
```

预期输出（示例）：

```text
DONE  Build complete. The dist/build/mp-weixin directory is ready to be deployed.
DONE  Build complete. The dist/build/mp-alipay directory is ready to be deployed.
DONE  Build complete. The dist/build/mp-toutiao directory is ready to be deployed.
```

微信 CI 上传可用 `miniprogram-ci`，上传密钥下载后放 CI 密钥变量或受控文件，不进仓库：

```bash
# 终端：CI 上传微信体验版（命令目录：stocktake-mp/）
npx miniprogram-ci upload --pp ./dist/build/mp-weixin --pkp "$WX_PRIVATE_KEY" \
  --appid wx0000000000000000 --uv 1.0.0 -r 1
```

预期输出（示例）：`upload success`（版本 1.0.0，机器人 1）。上传后在微信公众平台“版本管理”把开发版设为体验版，邀请体验成员验证，再提交审核。

### 6.2 上传审核流程

![上传审核流程](./assets/03-uni-app与小程序/03-上传审核流程.svg)

| 平台 | 上传入口 | 审核与发布 | 提交前必备 |
|---|---|---|---|
| 微信 | 开发者工具“上传”或 `miniprogram-ci` | 公众平台版本管理 → 提交审核 → 发布（可灰度） | 小程序备案、类目资质、隐私保护指引、合法域名 |
| 支付宝 | 支付宝小程序开发者工具“上传” | 支付宝开放平台 → 版本管理 → 提交审核 → 上架 | 类目与资质、隐私协议、商户号（涉及支付时） |
| 抖音 | 抖音开发者工具“上传” | 抖音开放平台 → 版本管理 → 提交审核 → 发布 | 主体与类目资质、隐私协议、支付能力开通 |

提审前统一检查：

- **主体与类目**：营业执照、服务类目与实际功能匹配（企业内部盘点工具通常选工具/办公类，按平台类目要求提交说明）；
- **域名白名单**：三端后台分别配置 `request`、`uploadFile`、`downloadFile` 合法域名，HTTPS 且已备案，不能是 localhost/IP；
- **隐私合规**：更新平台后台《用户隐私保护指引》，勾选位置、相机、相册等实际收集项；首次使用相关能力前完成隐私授权；
- **可体验性**：审核员能走通主流程；需要登录时提供测试账号或在审核备注写明，不要出现登录后空白页；
- **内容与版本**：无测试占位数据、“测试/demo”文案、虚假按钮、诱导分享；版本说明写清改动范围。

### 6.3 平台差异清单

| 能力 | 微信 | 支付宝 | 抖音 |
|---|---|---|---|
| 登录字段 | `code` | `authCode`（部分版本 `code`） | `code` |
| 支付 | `provider: 'wxpay'`，需商户号绑定 | `provider: 'alipay'`，交易号/签名串 | `provider: 'toutiao'`，需开通支付 |
| 分享 | `open-type="share"` + `onShareAppMessage`/`onShareTimeline` | 自有分享 API，条件编译 | 自有分享 API，条件编译 |
| 定位 | `scope.userLocation` + `requiredPrivateInfos` | 后台权限与隐私协议 | 权限申请与隐私声明 |
| 包体 | 2MB / 2MB / 30MB | 4MB / 4MB / 20MB | 4MB / 4MB / 16MB |

> 边界：平台规则会调整，包体上限、类目资质与隐私接口以各平台最新公告为准。任何“某端能跑”的结论都要用对应端的体验版真机验证，不能拿微信的结果推断支付宝或抖音。

## 七、性能与包体限制

### 7.1 包体红线与分包策略

| 平台 | 主包上限 | 单个分包上限 | 总包上限 | 备注 |
|---|---|---|---|---|
| 微信小程序 | 2MB | 2MB | 30MB | 服务商代开发 ≤20MB；tabBar 页必须在主包 |
| 支付宝小程序 | 4MB | 4MB | 20MB | 以平台最新文档为准 |
| 抖音小程序 | 4MB | 4MB | 16MB | 以平台最新文档为准 |

主包瘦身顺序：

1. **先划分包**：主包只留 tabBar 页、登录页、首屏公共组件与请求封装；盘点扫描、报告、设置、历史详情等非首屏页面全部进分包，按业务拆而不是按文件类型拆；
2. **再砍静态资源**：大图、字体、视频、示例 JSON 移到 CDN 或删除；`static/` 里的图片压缩到显示尺寸的 2 倍以内，图标优先 iconfont 或 CDN；base64 会让体积增加约 1/3，只用于极小的占位图；
3. **再查依赖**：按需引入工具库（`dayjs` 只引插件，`lodash-es` 只引函数），避免整包引入 UI 库；查看 `dist/build/mp-weixin/common/vendor.js` 与各分包体积，Vue 3 + Vite 下公共依赖可能集中在主包 vendor，仅分包使用的库要确认有没有被打进主包；
4. **开启按需注入与预下载**：`manifest.json` 设 `"lazyCodeLoading": "requiredComponents"`；首页 `preloadRule` 预下载扫码等高频分包，但不滥用预下载挤占启动带宽。

```bash
# 终端：检查产物体积与超大文件（命令目录：stocktake-mp/）
du -sh dist/build/mp-weixin
du -sh dist/build/mp-weixin/* | sort -h
find dist/build/mp-weixin -type f -size +100k -exec ls -lh {} \;
```

预期输出（示例，主包必须小于 2MB）：

```text
1.3M    dist/build/mp-weixin
420K    dist/build/mp-weixin/packages/report
180K    dist/build/mp-weixin/packages/scan
480K    dist/build/mp-weixin/common/vendor.js
```

### 7.2 setData 与渲染优化

| 现象 | 原因 | 做法 |
|---|---|---|
| 长列表滚动卡顿 | 一次 `setData` 整个大数组 | 每页 20–30 条 + `onReachBottom` 追加；行组件拆分 |
| 输入/滚动掉帧 | 高频事件里更新响应式状态 | 输入防抖；滚动动画用 CSS，不在 `onPageScroll` 改列表 |
| 单次传输慢或告警 | 大对象进入响应式数据、单次 `setData` 过大 | 只把模板用到的字段放进 `ref`/`reactive`；接口原始数据不整体挂载 |
| 图片闪烁与流量大 | 直接加载原图、无固定宽高 | CDN 缩略图 + `image` 固定宽高 + `lazy-load` |
| 首屏白屏久 | 启动时同步读缓存、串行请求多 | 先渲染缓存数据或骨架，再异步刷新；并行请求 |
| 切 Tab 反复请求 | `onShow` 无条件拉全量 | 记录上次刷新时间，短时间复用缓存，关键操作后强制刷新 |

> 边界：不要用“给 `setData` 加 setTimeout”掩盖问题；先量后改，用微信开发者工具的 Performance 面板看 `setData` 次数、单次大小与脚本耗时，再决定拆组件、分页还是减字段。

## 八、排障现场手册：驳回与平台差异

### 8.1 审核驳回速查表

| 驳回现象/原因 | 常见原因 | 第一条检查 |
|---|---|---|
| 类目不符或缺少资质 | 所选类目与实际功能不一致，如支付/医疗/教育等需专项资质 | 对照开放平台类目要求与营业执照经营范围修改类目或补资质 |
| 隐私政策/权限不合规 | 后台《用户隐私保护指引》未配置，或用了定位/相册未声明 | 核对指引勾选项与 `requiredPrivateInfos`、实际调用 API 是否一致 |
| 功能无法体验/页面空白 | 审核环境域名未加白名单、必须登录但未给测试账号 | 用体验版关闭开发者工具“不校验域名”复测，并在审核备注给测试账号 |
| 诱导分享/强制登录 | “分享解锁功能”“必须授权才能浏览” | 检查分享文案与登录拦截逻辑，改为可跳过或说明用途 |
| 支付/虚拟支付被拒 | 未开通对应支付能力、类目不允许或虚拟商品违反平台规则 | 检查商户号绑定、支付类目与商品类型，按平台规则调整 |
| 测试数据/内容不符 | 页面出现“测试”“demo”、占位商品、空按钮 | 全局搜索测试文案与假数据，版本说明写清真实功能 |

### 8.2 现象速查表（编译与运行）

| 现象 | 常见原因 | 第一条检查 |
|---|---|---|
| 上传提示主包超过 2MB | 大图/大依赖在主包，或分包公共依赖回流主包 | `du -sh dist/build/mp-weixin/*` 看主包占用 |
| 分包页面跳转失败 | 路径少写 `packages/<root>` 前缀或未注册 subPackages | 检查编译产物 `app.json` 的 `subPackages` 与跳转 URL |
| 编译通过但真机白屏 | 入口 `main.ts` 未导出 `createApp`、首屏异常 | 看开发者工具 Console 第一个报错与 `app.json` 页面路径 |
| 开发者工具正常、真机异常 | 基础库版本不同、条件编译分支写错或域名未配置 | 真机开 vConsole，核对基础库版本与编译产物是否含目标分支 |
| 登录报 `invalid code` 或空 code | AppID 不匹配、code 重复使用、支付宝取错字段 | 核对 AppID/Secret，打印服务端换取结果与客户端原始返回 |
| 支付调起失败 | 签名错误、参数大小写错、订单状态不对、商户号未绑定 | 先用服务端日志核对预支付参数，再查客户端 `fail` 的 `errMsg` |
| 定位失败或精度异常 | 未声明权限、用户拒绝未引导、坐标系用错 | `uni.getSetting` 看授权状态；位置统一用 `gcj02` 并声明用途 |
| 请求失败“域名不合法” | 后台白名单未配、域名非 HTTPS/未备案、带端口 | 打开开发者工具 Network 看请求域名，逐端后台核对白名单 |
| 样式三端不一致 | 标签选择器/通配符、默认按钮样式差异、rpx 换算 | 全部改用 class 选择器，关键页面三端真机对比截图 |
| 页面卡顿并出现 setData 告警 | 响应式数据过大、高频更新列表 | Performance 面板看 setData 体积与次数，分页并精简字段 |

### 8.3 排障顺序

1. 先判断问题在**哪一层**：编译错误看终端/开发者工具构建日志；白屏看 Console 第一行异常；运行时差异先确认是哪个平台、哪个基础库版本。
2. 再判断是**代码问题还是配置问题**：本地能复现就查条件编译与路径；只有体验版/审核环境复现，优先查后台域名白名单、隐私协议、类目权限和测试账号。
3. 最后判断是**平台限制还是实现问题**：包体超限、支付未开通、分享能力缺失属于平台规则；用条件编译明确降级提示，并记录到三端差异清单，而不是让一端带病上线。

## 九、最佳实践案例：可发布的门店盘点小程序

![uni-app与小程序案例执行流程](./assets/03-uni-app与小程序/04-案例执行流程.svg)

### 9.1 案例背景

连锁便利店 120 家门店的店长需要在手机端完成每日盘点：扫描托盘/商品条码、录入实盘数量、提交盘点结果、查看盘点差异报告。首期要求同时上线微信与支付宝小程序，二期加抖音小程序；只有一个前端（熟悉 Vue 3）和一个后端，排期两周。约束：使用 uni-app Vue 3 + Vite + TypeScript，登录与支付依赖各平台开放能力，主包必须控制在 2MB 内，报告与扫码页拆分包，所有端共用一套接口。

### 9.2 案例实操

**第一步：搭工程与分包骨架。** 目录采用 2.2 的结构，`manifest.json` 配置三端 AppID、定位权限声明与 `lazyCodeLoading`，最终 `pages.json` 如下：

```jsonc
// stocktake-mp/src/pages.json（案例最终版）
{
  "pages": [
    { "path": "pages/index/index", "style": { "navigationBarTitleText": "待盘任务", "enablePullDownRefresh": true } },
    { "path": "pages/mine/index", "style": { "navigationBarTitleText": "我的" } },
    { "path": "pages/login/index", "style": { "navigationBarTitleText": "登录" } }
  ],
  "subPackages": [
    { "root": "packages/scan", "pages": [{ "path": "index/index", "style": { "navigationBarTitleText": "扫码盘点" } }] },
    { "root": "packages/report", "pages": [{ "path": "index/index", "style": { "navigationBarTitleText": "盘点报告" } }] }
  ],
  "preloadRule": { "pages/index/index": { "network": "all", "packages": ["packages/scan"] } },
  "tabBar": {
    "color": "#64748b", "selectedColor": "#2563eb",
    "list": [
      { "pagePath": "pages/index/index", "text": "任务" },
      { "pagePath": "pages/mine/index", "text": "我的" }
    ]
  },
  "globalStyle": { "navigationBarTitleText": "门店盘点", "backgroundColor": "#f8fafc" }
}
```

**第二步：接口与登录态。** `api/request.ts` 与 `utils/platform.ts` 复用 5.4 与 5.2；业务接口集中在 `api/tasks.ts`：

```ts
// stocktake-mp/src/api/tasks.ts
import { request } from './request';

export type Task = { id: string; storeName: string; pending: number };
export const fetchTasks = () => request<Task[]>('/api/v1/tasks');
export const submitCount = (body: { taskId: string; quantity: number; clientId: string }) =>
  request<{ id: string }>('/api/v1/counts', { method: 'POST', data: body });
```

登录页用 `getLoginCode()` 取各端凭证，把 `platform` 一起提交给后端换取业务 token，并存入 Pinia 与本地缓存：

```vue
<!-- stocktake-mp/src/pages/login/index.vue -->
<script setup lang="ts">
import { ref } from 'vue';
import { getLoginCode } from '@/utils/platform';
import { request } from '@/api/request';
import { useSessionStore } from '@/stores/session';

const loading = ref(false);
const session = useSessionStore();

async function login() {
  loading.value = true;
  try {
    const code = await getLoginCode();
    const res = await request<{ token: string }>('/api/v1/auth/login', {
      method: 'POST',
      data: { code, platform: process.env.UNI_PLATFORM },
    });
    session.setToken(res.token);
    uni.reLaunch({ url: '/pages/index/index' });
  } catch (e) {
    uni.showToast({ title: e instanceof Error ? e.message : '登录失败', icon: 'none' });
  } finally {
    loading.value = false;
  }
}
</script>
<template>
  <view class="login">
    <text class="title">门店盘点</text>
    <button type="primary" :loading="loading" @tap="login">一键登录</button>
  </view>
</template>
```

**第三步：分包内的扫码盘点页。** 扫码页在 `packages/scan`，提交带幂等键 `clientId`，服务端按它去重：

```vue
<!-- stocktake-mp/src/packages/scan/pages/index/index.vue -->
<script setup lang="ts">
import { ref } from 'vue';
import { submitCount } from '@/api/tasks';

const scanning = ref(false);
const lastCode = ref('');

async function scanAndSubmit() {
  if (scanning.value) return;
  scanning.value = true;
  try {
    const res = await uni.scanCode({ scanType: ['barCode', 'qrCode'] });
    lastCode.value = res.result;
    await submitCount({
      taskId: res.result,
      quantity: 1,
      clientId: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    });
    uni.showToast({ title: '已提交', icon: 'success' });
  } catch (e) {
    uni.showToast({ title: e instanceof Error ? e.message : '扫码失败', icon: 'none' });
  } finally {
    scanning.value = false;
  }
}
</script>
<template>
  <view class="scan">
    <button type="primary" :loading="scanning" @tap="scanAndSubmit">扫码盘点</button>
    <text v-if="lastCode">上次条码：{{ lastCode }}</text>
  </view>
</template>
```

**第四步：三端构建、产物校验与上传。** 微信开发者工具导入 `dist/dev/mp-weixin` 预览，首页显示待盘任务，Console 输出 `stocktake launch`；生产构建与分包校验命令：

```bash
# 终端：三端构建并检查分包产物（命令目录：stocktake-mp/）
npm run build:mp-weixin && npm run build:mp-alipay && npm run build:mp-toutiao
du -sh dist/build/mp-weixin dist/build/mp-weixin/packages/*
node -e "const a=require('./dist/build/mp-weixin/app.json'); console.log(a.pages, a.subPackages.map(s=>s.root))"
```

预期输出（示例）：

```text
DONE  Build complete. The dist/build/mp-weixin directory is ready to be deployed.
DONE  Build complete. The dist/build/mp-alipay directory is ready to be deployed.
DONE  Build complete. The dist/build/mp-toutiao directory is ready to be deployed.
1.3M    dist/build/mp-weixin
420K    dist/build/mp-weixin/packages/report
180K    dist/build/mp-weixin/packages/scan
[ 'pages/index/index', 'pages/mine/index', 'pages/login/index' ]
[ 'packages/scan', 'packages/report' ]
```

三端体验版验收清单：

| 验收项 | 微信 | 支付宝 | 抖音 |
|---|---|---|---|
| 首次登录 | code 换 token 成功 | authCode 换 token 成功 | code 换 token 成功 |
| 扫码提交 | 分包加载后扫码成功 | 分包加载后扫码成功 | 分包加载后扫码成功 |
| 定位校验 | 弹权限说明并返回 gcj02 坐标 | 授权后返回坐标 | 授权后返回坐标 |
| 主包体积 | 1.3MB（<2MB） | 1.8MB（<4MB） | 1.7MB（<4MB） |
| 隐私与域名 | 审核前配置隐私指引与合法域名 | 同左 | 同左 |

### 9.3 案例结果

三端在两周内上线：微信主包 1.3MB、总包 1.9MB（扫码 180KB、报告 420KB），支付宝构建主包 1.8MB、抖音 1.7MB，均低于各端限制；首页冷启动约 1.2 秒，报告页分包首次打开因 `preloadRule` 预下载控制在 300ms 内；微信与抖音首版一次过审，支付宝一次驳回后整改通过；上线后提交盘点记录按 `clientId` 幂等，未出现重复提交。

复盘三个失败模式：

- 支付宝首版登录报“未获取到登录凭证”，原因是支付宝 `uni.login` 返回字段是 `authCode` 而非 `code`；在 `platform.ts` 里兼容 `authCode ?? code` 并补齐三端登录验收后解决，结论是登录、支付等平台差异必须逐端真机验证；
- 首次微信提审被驳回，原因是页面使用了定位校验但后台《用户隐私保护指引》未勾选位置且 `requiredPrivateInfos` 漏配；补齐声明与用途说明后过审，结论是权限“用到的都声明、声明的都用到”；
- 报告页最初放主包且内嵌 6 张原图，主包达到 2.1MB 无法上传；把报告页拆入 `packages/report`、图片改 CDN 缩略图后主包降到 1.3MB，结论是包体预算要在开发初期用构建产物持续检查，而不是等上传报错再处理。
