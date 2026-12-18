---
title: "ReactNative与Expo"
category: "08-移动端"
---

# ReactNative与Expo

> 这篇从 React Native 与 Expo 的定位和运行时架构讲起，经过 Expo SDK 58 工程搭建、TypeScript 组件与列表、Expo Router 导航与深链、状态存储与网络、Expo Modules 原生能力、EAS Build/EAS Update 构建发布，最后落到性能排障和一个门店盘点 App 的完整交付。

> 学完能独立搭建并交付一个 React Native + Expo 应用：解释 New Architecture 下 JS 线程与 UI 线程的工作方式，写出带类型导航、离线缓存和权限处理的核心页面，用 EAS 构建签名安装包并通过 EAS Update 灰度与回滚。

## 一、React Native 与 Expo 的定位与边界

![ReactNative与Expo技术全景](./assets/02-ReactNative与Expo/01-技术全景.svg)

**核心判断**：React Native 提供“用 React 写原生视图”的运行时与渲染器，Expo 提供围绕它的工程规范、原生模块库、文件路由和云端构建更新链路。新项目默认用 Expo 起手；只有当原生能力确实无法通过 Config Plugin、Expo Modules 或成熟社区模块解决时，才需要自己长期维护 `ios/` 与 `android/` 目录。

> 版本基线（2026-11）：Expo SDK 58（2026-10-15 发布，内置 React Native 0.88、React 19.3、Expo Router 58、Expo Modules 2.0 beta），TypeScript 5.9+，Node.js 22 LTS（22.13+），Xcode 26.4+（iOS 27 SDK，最低运行 iOS 16.4），Android 7+（API 24+）。React Native 0.82 起 New Architecture 是唯一架构，Legacy Bridge 开关已移除。

### 1.1 React Native 与 Expo 的职责分工

| 维度 | React Native | Expo |
|---|---|---|
| 角色 | 渲染器 + 原生运行时 + 核心组件 | 官方工具链、SDK 包集合与云服务 |
| 提供什么 | `View`/`Text`/`FlatList`、原生模块机制、Metro | `expo-router`、`expo-camera` 等模块、Config Plugin、EAS |
| 原生能力 | 自行写 TurboModule 或用社区库 | 官方模块优先，缺失时用 Expo Modules API 写本地模块 |
| 工程形态 | 裸露的 `ios/`、`android/` 工程 | CNG（Continuous Native Generation）：配置生成原生工程 |
| 构建分发 | Xcode/Gradle 本机构建 | EAS Build 云构建、EAS Submit 提交商店、EAS Update OTA |

| 工程形态 | 使用场景 | 注意事项 |
|---|---|---|
| Expo Go | 学习、纯 JS 页面快速预览 | 只能用内置模块，不能加载自定义原生模块，不能作为验收环境 |
| Development Build | 日常开发、带自定义原生模块调试 | 原生依赖变化后必须重装，JS 改动走 Metro 热更新 |
| Prebuild（CNG）/ Bare | 改原生配置、写 Config Plugin 或已有大量原生代码 | 不手改生成目录，改 `app.json` 或插件；Bare 需自管原生工程 |

> 边界：Development Build 是“带原生壳的调试包”，EAS Build 的产物是安装到设备或上架的二进制，EAS Update 只替换 JS Bundle 与静态资源，不能改原生代码和权限。Expo Go 只适合跑示例和纯 JS 页面；凡是引入自定义原生模块、修改权限文案、使用 EAS Update channel、测试生产启动性能，都必须用 Development Build 或正式安装包验证。

### 1.2 JavaScript 线程、UI 线程与架构演进

| 执行位置 | 运行内容 | 阻塞后的表现 |
|---|---|---|
| JS 线程（Hermes） | React 组件渲染、状态更新、业务逻辑、JS 驱动的动画 | 点击无响应、倒计时卡顿、列表掉帧 |
| UI 线程（原生主线程） | 原生 View 创建挂载、手势、原生动画 | 整个界面冻结、系统无响应 |
| 原生能力模块 | 相机、定位、文件、SQLite 等 | 回调延迟或失败，需查原生日志 |

旧架构（Bridge）用异步、批量、JSON 序列化的消息队列连接 JS 与原生，高频调用会把 Bridge 压满。新架构用四块替换它：**JSI**（C++ 接口，JS 直接持有并调用原生 HostObject，不再 JSON 序列化）、**Fabric**（C++ 渲染器，Shadow Tree 与 Yoga 布局在 C++ 侧完成，支持同步布局测量与并发渲染）、**TurboModules**（按需加载、Codegen 生成类型安全绑定）、**Hermes**（默认 JS 引擎，启动快、内存低）。

![JavaScript 线程、UI 线程与架构演进](./assets/02-ReactNative与Expo/02-JavaScript-线程-UI-线程与.svg)

- 新架构下用 `requireNativeModule` 或模块自带 Hook，不要假设 Bridge 存在；也不要把重计算留在 JS 线程——一次 `JSON.parse` 几 MB、同步跑复杂循环同样阻塞渲染，列表滚动与手势动画尽量交给原生（`useNativeDriver: true` 或 Reanimated worklet）。

> 边界：New Architecture 已是唯一架构，旧的“关闭 New Architecture 绕过兼容问题”方案已经失效；遇到只支持旧架构的第三方库，正确做法是找替代库或自己写 Expo Module，而不是回退架构。Expo Modules 2.0 在 SDK 58 处于 beta，业务项目仍按稳定文档的模块定义方式编写。

## 二、环境与最小 Expo 工程

### 2.1 工具链与版本基线

| 工具 | 基线版本 | 用途 |
|---|---|---|
| Node.js | 22 LTS（22.13+） | Metro、Expo CLI（SDK 58 内置）、EAS CLI |
| EAS CLI | `>= 16.0.0`（以 npm 最新稳定版为准） | 云构建、提交、OTA |
| Xcode | 26.4+（iOS 27 SDK） | 本地 iOS 模拟器与构建 |
| Android Studio | 最新稳定版 + JDK 17/21 | Android 模拟器与本地构建 |
| 真机 | 一台 iPhone、一台 Android | 扫码、相机、性能与权限必须真机验证 |

```bash
# 终端：检查工具链（命令目录：任意）
node -v && npx expo --version && eas --version
# 预期输出（示例，小版本随发布变化）：v22.14.0 / 58.0.4 / eas-cli/16.28.0 darwin-arm64 node-v22.14.0
```

### 2.2 创建最小工程

`create-expo-app` 的 default 模板已包含 TypeScript、Expo Router 和基础目录，不需要从零手写路由与打包配置：

```bash
# 终端：创建并启动工程（命令目录：~/workdir）
npx create-expo-app@latest stocktake --template default
cd stocktake && npx expo start
# 预期输出（节选，示例）：Starting project at /Users/dev/stocktake
# Metro waiting on exp://192.168.1.20:8081；Press a │ open Android；Press i │ open iOS simulator
```

核心依赖基线如下（默认目录含 `app/{_layout.tsx,index.tsx}`、`assets/`、`app.json` 等；`expo install` 会按 SDK 58 挑选兼容版本）：

```jsonc
// stocktake/package.json（节选）
{
  "main": "expo-router/entry",
  "scripts": { "start": "expo start", "lint": "expo lint", "typecheck": "tsc --noEmit" },
  "dependencies": {
    "expo": "~58.0.4", "expo-router": "~58.0.0", "react": "19.3.0", "react-native": "0.88.1",
    "react-native-safe-area-context": "~5.6.0", "react-native-screens": "~4.16.0"
  },
  "devDependencies": { "@types/react": "~19.3.0", "typescript": "~5.9.2" }
}
```


`app.json` 是 CNG 的输入：应用标识、权限文案、插件、Scheme 都写在这里，修改后由 prebuild 生成原生工程：

```jsonc
// stocktake/app.json
{
  "expo": {
    "name": "门店盘点", "slug": "stocktake", "version": "1.0.0", "scheme": "stocktake", "orientation": "portrait",
    "ios": { "bundleIdentifier": "com.example.stocktake", "supportsTablet": false },
    "android": { "package": "com.example.stocktake" },
    "plugins": ["expo-router", "expo-secure-store"], "experiments": { "typedRoutes": true }
  }
}
```

### 2.3 最小可运行页面

`app/_layout.tsx` 定义根导航栈，`app/index.tsx` 是默认路由：

```tsx
// stocktake/app/_layout.tsx
import { Stack } from 'expo-router';
export default function RootLayout() {
  return (
    <Stack screenOptions={{ headerBackTitle: '返回' }}>
      <Stack.Screen name="index" options={{ title: '待盘点任务' }} />
    </Stack>
  );
}
```

```tsx
// stocktake/app/index.tsx
import { Pressable, Text, View } from 'react-native';

const tasks = [
  { id: 'T-20261117-01', storeName: '徐汇一店', pending: 12 },
  { id: 'T-20261117-02', storeName: '静安二店', pending: 5 },
];

export default function HomeScreen() {
  return (
    <View style={{ flex: 1, padding: 16, gap: 12 }}>
      <Text style={{ fontSize: 20, fontWeight: '700' }}>今日 {tasks.length} 个待盘任务</Text>
      {tasks.map((t) => <Text key={t.id}>{t.storeName} · 待盘 {t.pending} 项</Text>)}
      <Pressable onPress={() => console.log('scan')}><Text>开始扫码</Text></Pressable>
    </View>
  );
}
```

保存后 Metro 热更新；同时跑依赖与配置体检：

```bash
# 终端：工程体检（命令目录：stocktake/）
npx expo-doctor && npx tsc --noEmit
```

预期输出（`tsc --noEmit` 无输出且退出码为 0 表示类型检查通过）：

```text
✔ Check Expo config for common issues
✔ Check package.json for common issues
17/17 checks passed. No issues detected!
```

## 三、TypeScript 组件、样式与列表

### 3.1 组件与类型约定

React Native 组件就是普通 React 函数组件，只是渲染原生组件而不是 DOM。约定三条：props 用 `type` 显式声明、回调参数写清类型、列表项组件用 `memo` 包一层并保证 props 引用稳定。

```tsx
// stocktake/src/components/PalletCard.tsx
import { memo } from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';

export type PalletCardProps = {
  id: string; code: string; zone: string; expected: number; counted: number;
  onPress: (id: string) => void;
};

function PalletCardBase({ id, code, zone, expected, counted, onPress }: PalletCardProps) {
  const done = counted >= expected;
  return (
    <Pressable style={styles.card} onPress={() => onPress(id)} accessibilityRole="button">
      <Text style={styles.code}>{code} · {done ? '已盘完' : `${counted}/${expected}`}</Text>
      <Text style={styles.zone}>库区 {zone}</Text>
    </Pressable>
  );
}
export const PalletCard = memo(PalletCardBase);
const styles = StyleSheet.create({
  card: { padding: 14, borderRadius: 12, backgroundColor: '#fff', gap: 6 },
  code: { fontSize: 16, fontWeight: '700' }, zone: { fontSize: 13, color: '#64748b' },
});
```

### 3.2 样式与布局要点

React Native 用 Yoga 实现的 Flexbox 子集，单位是无单位的逻辑像素（dp/pt），不是 CSS px；默认 `flexDirection: 'column'`，与 Web 的 `row` 相反。安全区用 `react-native-safe-area-context` 的 `SafeAreaView` 或 `useSafeAreaInsets`，响应式宽度用 `useWindowDimensions`，跨端差异用 `Platform.select`。

| 现象 | 原因 | 正确做法 |
|---|---|---|
| 子元素 `flex: 1` 不生效 | 父容器没有确定高度或 `ScrollView` 未撑开 | 根容器 `flex: 1`，逐层检查父级高度 |
| 文字样式不生效 | 样式写在包住文字的 `View` 上 | 文本样式放到 `Text` 上 |
| 写 `px`/`rem` 没效果 | RN 不接受 CSS 单位 | 直接写数字；细线用 `StyleSheet.hairlineWidth` |
| 圆角+背景色溢出 | Android 子视图背景盖住圆角 | 容器加 `overflow: 'hidden'` |
| 状态栏遮挡内容 | 直接贴边布局 | 用 `SafeAreaView` 或 `useSafeAreaInsets` 留白 |
| 阴影两端不一致 | iOS 用 `shadow*`，Android 用 `elevation` | 简单阴影用平台条件或 `boxShadow`（New Architecture 支持） |

> 边界：样式表只写静态样式，动态值用数组拼接 `[styles.a, { width }]`，不要在 `render` 里反复 `StyleSheet.create`；不要依赖 Web 的 CSS 选择器、媒体查询或 `position: fixed`。

### 3.3 FlatList / SectionList 与性能要点

短列表（几十条以内）可用 `.map()`；超过一屏半必须用 `FlatList` 或 `SectionList`，它们只渲染可视区域附近的行。`ScrollView` 里直接 `map` 长列表会一次性创建全部原生视图，内存和首屏时间都会失控。

```tsx
// stocktake/src/components/PalletList.tsx（节选核心配置）
import { useCallback } from 'react';
import { FlatList, RefreshControl, type ListRenderItem } from 'react-native';
import { PalletCard } from './PalletCard';

export type Pallet = { id: string; code: string; zone: string; expected: number; counted: number };
const ROW_HEIGHT = 86;

export function PalletList({ data, refreshing, onRefresh, onOpen }: {
  data: Pallet[]; refreshing: boolean; onRefresh: () => void; onOpen: (id: string) => void;
}) {
  const renderItem: ListRenderItem<Pallet> = useCallback(
    ({ item }) => <PalletCard id={item.id} code={item.code} zone={item.zone}
      expected={item.expected} counted={item.counted} onPress={onOpen} />, [onOpen],
  );
  const getItemLayout = (_: ArrayLike<Pallet> | null | undefined, index: number) =>
    ({ length: ROW_HEIGHT, offset: ROW_HEIGHT * index, index });
  return (
    <FlatList data={data} keyExtractor={(item) => item.id} renderItem={renderItem}
      getItemLayout={getItemLayout} // 固定行高时启用，滚动定位无需异步测量
      initialNumToRender={10} windowSize={7} removeClippedSubviews
      ListEmptyComponent={<Text>暂无待盘托盘</Text>}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />} />
  );
}
```

`SectionList` 适合按库区、日期分组，使用 `sections: { title, data }[]`；注意 `stickySectionHeadersEnabled` 各平台默认值不同，分组数据量大时同样要分页并固定行高。

| 性能要点 | 做法 | 原因 |
|---|---|---|
| 行组件重渲染 | `memo` + 回调 `useCallback` | 父组件状态变化时避免整表重绘 |
| key 不稳定 | 用业务 `id` 做 `keyExtractor`，不用下标 | 下标变化导致行复用错位与闪烁 |
| 滚动白屏/跳位 | 固定行高时提供 `getItemLayout` | 列表无需异步测量就能定位 |
| 图片内存大 | `expo-image` 按显示尺寸请求缩略图，设 `recyclingKey` | 原图解码与缓存拖垮低端机 |
| 首屏渲染过久 | 每页 20–50 条，`onEndReached` 增量加载 | 避免一次传 1000 条到 JS 与原生树 |
| 滚动回调太重 | 不在 `onScroll` 里 `setState`，动画用原生驱动；不把同方向 `FlatList` 放进 `ScrollView` | 减少 JS 渲染，避免虚拟化失效 |

> 边界：`removeClippedSubviews` 在 Android 上有已知副作用（嵌套布局或动画行可能消失），出现行缺失先关掉复测；列表性能不要靠感觉，用 React Native DevTools 的 Profiler 与真机帧率面板验证。

## 四、导航：Expo Router 与深链

### 4.1 文件路由与布局

Expo Router 用 `app/` 目录结构生成路由，底层仍是 React Navigation。约定：`_layout.tsx` 定义布局，`index.tsx` 是目录默认页，`[id].tsx` 是动态参数，`(tabs)` 这种括号目录是分组（不计入 URL）。

```text
stocktake/app/
├── _layout.tsx              # 根 Stack
├── index.tsx                # / 待盘任务
├── pallet/[id].tsx          # /pallet/P-1001 托盘明细
├── scan.tsx                 # /scan 扫码（presentation: modal）
└── (tabs)/_layout.tsx + tasks.tsx + mine.tsx
```

```tsx
// stocktake/app/pallet/[id].tsx
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Text, View } from 'react-native';

export default function PalletDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  if (!id) return <Text>缺少托盘编号</Text>;
  return (
    <View style={{ flex: 1, padding: 16, gap: 12 }}>
      <Text style={{ fontSize: 20, fontWeight: '700' }}>托盘 {id}</Text>
      <Text onPress={() => router.back()}>返回列表</Text>
    </View>
  );
}
```

跳转时用对象形式传参，typedRoutes 会校验路径与参数：`router.push({ pathname: '/pallet/[id]', params: { id: 'P-1001' } })` 入栈，`router.replace('/scan')` 替换当前页（返回时不回到旧页），`router.back()` 返回上一页。

### 4.2 路由 API 与常见坑

| API / 场景 | 用途 | 注意事项 |
|---|---|---|
| `useLocalSearchParams` | 取当前页面参数 | 优先使用，避免全局更新引起其他页面重渲染 |
| `useGlobalSearchParams` | 取全局路由参数 | 变化频繁会导致重渲染，少用 |
| `router.push` / `replace` | 入栈 / 替换当前页 | 登录后跳主页、提交后跳结果页用 `replace` |
| `useFocusEffect` | 页面重新获得焦点时刷新数据 | 回调包 `useCallback`，清理函数里取消请求 |
| `Link` | 声明式跳转 | 适合列表项与按钮，参数用 `href` 对象 |

异步请求在 `useFocusEffect` 的清理函数里取消，或标记 `cancelled`。需要未保存返回拦截时用 React Navigation 的 `usePreventRemove` / `beforeRemove`，不要依赖 `BackHandler`（iOS 不生效）。

### 4.3 深链与 Universal Links

`app.json` 的 `scheme` 定义自定义 URL Scheme，`stocktake://pallet/P-1001` 会被 Expo Router 解析为 `/pallet/[id]` 并传入 `id=P-1001`。正式分享与营销链接应使用 Universal Links（iOS，配置 `ios.associatedDomains` 与服务器 `/.well-known/apple-app-site-association`）与 App Links（Android，配置 `intentFilters` 与 `android.assetlinks.json`，域名必须 HTTPS 且可公开访问）；路由页面先鉴权再展示，深链可以绕过首页直达内页，未登录时重定向登录页并带 `redirect` 参数，参数必须校验格式后再请求接口。

```bash
# 终端：模拟器验证自定义 Scheme（命令目录：stocktake/）
npx uri-scheme open "stocktake://pallet/P-1001" --ios
npx uri-scheme open "stocktake://pallet/P-1001" --android
```

预期表现：已安装应用的模拟器被唤起，直接进入“托盘明细”页，页面显示 `托盘 P-1001`。

> 边界：深链里不要传 token、金额等敏感参数；Universal Links 必须重新构建安装包并在真机测试，Expo Go 只能验证自定义 Scheme。

## 五、状态、存储与网络

### 5.1 状态选型：Zustand 与 Redux Toolkit

| 维度 | Zustand | Redux Toolkit（RTK） |
|---|---|---|
| 心智负担与样板 | 小，一个 `create` 就是 store | 中，slice/store/configureStore，样板较多 |
| 调试与中间件 | DevTools 需接入 | DevTools 完善、可回放，中间件生态成熟 |
| 适合场景 | 中小型应用、表单草稿、离线队列、UI 状态 | 大型团队、复杂跨模块状态、严格审计 |
| 服务端缓存 | 建议配合 TanStack Query | 可用 RTK Query |

原则：**服务端数据交给查询缓存（TanStack Query 或 RTK Query），全局 store 只放跨页面共享的客户端状态**。把每个接口响应都塞进全局 store，会让缓存失效、加载态和刷新逻辑散落在组件里。

```ts
// stocktake/src/stores/countStore.ts
import { create } from 'zustand';

type CountState = { drafts: Record<string, number>; setDraft: (id: string, qty: number) => void; reset: () => void };

export const useCountStore = create<CountState>((set) => ({
  drafts: {},
  setDraft: (id, qty) => set((s) => ({ drafts: { ...s.drafts, [id]: qty } })),
  reset: () => set({ drafts: {} }),
}));
// 订阅时按字段选择：const total = useCountStore((s) => Object.values(s.drafts).reduce((a, b) => a + b, 0));
```

> 边界：Zustand 不是“不需要状态设计”。派生数据用 selector 计算，不要在 store 里同时存原始列表和多个可推导的统计值；团队已有 RTK 规范时继续用 RTK，不要为了潮流重写。

### 5.2 本地存储：AsyncStorage 与 SecureStore

| 存储 | 底层 | 适合放什么 | 不适合 |
|---|---|---|---|
| AsyncStorage | Android 文件/SQLite、iOS 文件系统 | 非敏感业务缓存、表单草稿、离线队列、配置 | Token、密码、身份证号等敏感信息 |
| expo-secure-store | iOS Keychain、Android Keystore 加密 | 登录 Token、刷新 Token、短小密钥 | 大对象、列表、图片 |
| expo-sqlite | SQLite 数据库 | 大批量离线数据、复杂查询、增量同步队列 | 几 KB 的简单键值 |

```ts
// stocktake/src/lib/storage.ts
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';

const QUEUE_KEY = 'stocktake:queue:v1';
const TOKEN_KEY = 'stocktake:access_token';

export async function readJson<T>(key: string, fallback: T): Promise<T> {
  const raw = await AsyncStorage.getItem(key);
  if (!raw) return fallback;
  try { return JSON.parse(raw) as T; } catch { await AsyncStorage.removeItem(key); return fallback; }
}
export const saveQueue = <T,>(q: T[]) => AsyncStorage.setItem(QUEUE_KEY, JSON.stringify(q));
export const loadQueue = <T,>() => readJson<T[]>(QUEUE_KEY, []);
export const saveToken = (token: string) => SecureStore.setItemAsync(TOKEN_KEY, token);
export const getToken = () => SecureStore.getItemAsync(TOKEN_KEY);
export const clearSession = () => AsyncStorage.removeItem(QUEUE_KEY).then(() => SecureStore.deleteItemAsync(TOKEN_KEY));
```

> 边界：SecureStore 单个值有大小限制（不同平台约 2KB 左右），超长 Token 或证书应拆分存储或改用加密数据库；AsyncStorage 不加密，不可存敏感信息；退出登录必须清理本地缓存与队列，避免下一位用户看到上一位用户的数据。

### 5.3 网络：fetch 与 axios 的统一封装

React Native 内置 `fetch`，没有浏览器同源限制；`axios` 的优势在拦截器、上传进度、取消增强。两者选一种并统一封装即可，不要在项目里混用多套。无论哪种，都要处理超时、HTTP 业务错误、网络不可用、401 未登录。

```ts
// stocktake/src/api/client.ts
import { getToken, clearSession } from '../lib/storage';

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); this.name = 'ApiError'; }
}

const BASE_URL = process.env.EXPO_PUBLIC_API_URL ?? 'https://api.example.com';
type RequestOptions = Omit<RequestInit, 'body'> & { body?: unknown };

export async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const token = await getToken();
    const response = await fetch(`${BASE_URL}${path}`, {
      method: options.method ?? 'GET', signal: controller.signal,
      headers: {
        Accept: 'application/json',
        ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}), ...options.headers,
      },
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
    if (response.status === 401) { await clearSession(); throw new ApiError(401, 'UNAUTHORIZED', '登录已失效'); }
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      throw new ApiError(response.status, body.code ?? 'HTTP_ERROR', body.message ?? `请求失败（${response.status}）`);
    }
    return response.status === 204 ? (undefined as T) : ((await response.json()) as T);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (error instanceof Error && error.name === 'AbortError') throw new ApiError(0, 'TIMEOUT', '请求超时');
    throw new ApiError(0, 'NETWORK_ERROR', '网络不可用，已保留本地记录');
  } finally { clearTimeout(timer); }
}
```

业务接口按领域封装，例如 `fetchPallets(page)` 请求 `/api/v1/pallets?page=…&size=30`，`submitCount(body)` 以 POST 提交 `{ palletId, quantity, clientId }`；提交类接口带幂等键 `clientId`，断网重试不重复写入。页面侧配合 TanStack Query（`useQuery` / `useMutation`）或自写 loading/error 状态；离线提交失败时把 `clientId` 与 payload 写进 AsyncStorage 队列，用 `expo-network` 监听恢复在线或下次 `onShow` 按顺序重放。错误提示区分“可重试”（超时、断网）与“不可重试”（401、403、422），后者不要自动重试。

> 边界：`process.env.EXPO_PUBLIC_*` 在打包时被内联进 JS Bundle，所有用户都能看到，不能放服务端密钥；密钥放 EAS 环境变量只对构建脚本可见，不会进入客户端。客户端永远不要直连数据库或持有第三方 AppSecret。

## 六、原生模块与 Expo Modules

### 6.1 优先用官方模块与 Config Plugin

先按顺序排查：官方 `expo-*` 模块 → 社区模块 → Config Plugin（只改配置，不写运行时代码）→ 自写 Expo Module。

| 需求 | 方案 | 安装或配置 |
|---|---|---|
| 扫码/拍照 | `expo-camera` | `npx expo install expo-camera` |
| 定位与权限 | `expo-location` | `npx expo install expo-location` + 权限文案 |
| 安全存储 | `expo-secure-store` | 已内置插件 |
| 图片缓存与列表 | `expo-image` | `npx expo install expo-image` |
| 离线数据库 / 网络监听 | `expo-sqlite` / `expo-network` | `npx expo install expo-sqlite expo-network` |
| 打印/蓝牙/专有 SDK | 社区模块或自写 Expo Module | 先确认支持 New Architecture 与 SDK 58 |

权限必须在 `app.json` 的插件参数里写清理由，iOS 审核会核对文案与实际用途：

```jsonc
// stocktake/app.json（插件与权限片段）
{
  "expo": {
    "plugins": [
      "expo-router", "expo-secure-store",
      ["expo-camera", { "cameraPermission": "用于扫描托盘条码，完成门店盘点", "barcodeScannerEnabled": true }],
      ["expo-location", { "locationWhenInUsePermission": "用于记录盘点门店位置，校验是否在店内" }]
    ]
  }
}
```

扫码页用 `CameraView` 与权限 Hook，未授权时不渲染相机，并用 `locked` 防止一次扫码多次跳转：

```tsx
// stocktake/app/scan.tsx（核心逻辑）
import { CameraView, useCameraPermissions } from 'expo-camera';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';

export default function ScanScreen() {
  const [permission, requestPermission] = useCameraPermissions();
  const [locked, setLocked] = useState(false);
  const router = useRouter();
  if (!permission?.granted) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 16 }}>
        <Text>需要相机权限才能扫描托盘条码</Text>
        <Pressable onPress={requestPermission}><Text style={{ color: '#2563eb' }}>授权相机</Text></Pressable>
      </View>
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: '#000' }}>
      <CameraView style={{ flex: 1 }} facing="back"
        barcodeScannerSettings={{ barcodeTypes: ['qr', 'ean13', 'code128'] }}
        onBarcodeScanned={locked ? undefined : ({ data }) => {
          setLocked(true);
          router.replace({ pathname: '/pallet/[id]', params: { id: data } });
        }} />
      <Text style={{ position: 'absolute', bottom: 80, alignSelf: 'center', color: '#fff' }}>将托盘条码放入取景框</Text>
    </View>
  );
}
```

### 6.2 用 Expo Modules API 写本地原生模块

官方模块覆盖不到时，用 Expo Modules API 创建本地模块。以“读取原生层构建号”为例：

```bash
# 终端：生成模块骨架（命令目录：stocktake/）
npx create-expo-module@latest app-info --local
```

生成目录 `modules/app-info/` 含 `expo-module.config.json`、`index.ts`、`ios/AppInfoModule.swift` 与 `android/.../AppInfoModule.kt`：

```swift
// stocktake/modules/app-info/ios/AppInfoModule.swift
import ExpoModulesCore
public class AppInfoModule: Module {
  public func definition() -> ModuleDefinition {
    Name("AppInfo")
    Function("getBuildNumber") { () -> String in
      Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "0"
    }
  }
}
```

Android 侧在 `AppInfoModule.kt` 用同样的 `Name("AppInfo")` 与 `Function("getBuildNumber")` 返回 `versionCode.toString()`；TS 侧统一通过 `requireNativeModule` 拿强类型接口：

```ts
// stocktake/modules/app-info/index.ts
import { requireNativeModule } from 'expo-modules-core';

type AppInfoNativeModule = { getBuildNumber(): string };
export default requireNativeModule<AppInfoNativeModule>('AppInfo');
```

要点：新增或修改原生模块后必须重新生成并安装 Development Build / 生产包（`npx expo prebuild --clean` 后 `npx expo run:ios` 或 EAS Build），Metro 热更新不包含原生二进制；Swift/Kotlin 只在原生构建时编译；能用 Config Plugin 改配置就不写模块。

> 边界：`requireNativeModule` 在模块不存在时会抛异常。Expo Go 里没有你自写的本地模块，必须用 Development Build 验证；发布 OTA 前确认目标二进制已包含对应原生模块，否则用户更新 JS 后会直接崩溃。

## 七、EAS Build 与 EAS Update

### 7.1 项目关联与构建配置

先关联 Expo 账号与 EAS 项目（在 `stocktake/` 执行 `eas login && eas init`），再写 `eas.json`；证书和签名默认由 EAS 托管，私钥不要提交到仓库。

```jsonc
// stocktake/eas.json
{
  "cli": { "version": ">= 16.0.0", "appVersionSource": "remote" },
  "build": {
    "development": { "developmentClient": true, "distribution": "internal", "channel": "development" },
    "preview": { "distribution": "internal", "channel": "preview", "android": { "buildType": "apk" } },
    "production": { "autoIncrement": true, "channel": "production" }
  },
  "submit": { "production": {} }
}
```


| profile | 产物 | 用途 | 签名与分发 |
|---|---|---|---|
| development | Development Build（含 dev client） | 本地调试、加载 Metro | 内部分发，开发证书 |
| preview | APK（Android）+ 内测 IPA（iOS） | 测试验收、真机性能测试 | internal distribution，登记设备 UDID |
| production | AAB（Android）+ 正式 IPA（iOS） | 上架 App Store / 应用商店 | 生产证书与描述文件，EAS 托管或自有凭据 |

签名凭据通过 `eas credentials` 管理；iOS 需要 Apple Developer 账号、Bundle ID、Distribution Certificate 与 Provisioning Profile，Android 需要 Keystore 且 `package` 一致。`ios.bundleIdentifier` 与 `android.package` 一旦上架不要再改。

### 7.2 构建命令与预期输出

```bash
# 终端：构建 Android 内测 APK（命令目录：stocktake/）
eas build --platform android --profile preview
```

预期输出（节选，示例，构建 URL 与哈希随项目变化）：

```text
✔ Logged in as dev@example.com
✔ Linked project to @acme/stocktake
✔ Uploaded 48 files (2.1 MB)
Build in progress...
✔ Build finished
https://expo.dev/accounts/acme/projects/stocktake/builds/6f3c2a1b-...
```

查看最近构建用 `eas build:list --platform android --limit 5 --non-interactive`；本机复现云构建用 `eas build --local --platform android --profile preview`。iOS 正式包用 `eas build --platform ios --profile production`，双端用 `--platform all`；提交商店用 `eas submit --platform ios --latest`，提交前仍需在 App Store Connect 补齐隐私清单、截图与出口合规。

### 7.3 EAS Update、灰度与回滚边界

EAS Update 让已安装的二进制在下次启动或手动检查时拉取新的 JS Bundle 与资源。启用步骤：安装 `expo-updates`，运行 `eas update:configure` 写入 `updates.url` 与 `runtimeVersion`，再按 `channel` 发布。

```bash
# 终端：初始化更新配置（命令目录：stocktake/）
npx expo install expo-updates && eas update:configure
```

`eas update:configure` 会在 `app.json` 中加入（示例，projectId 由 EAS 生成，默认 `runtimeVersion` 策略为 `appVersion`）：

```jsonc
// stocktake/app.json（更新相关片段）
{
  "expo": {
    "updates": {
      "url": "https://u.expo.dev/00000000-0000-0000-0000-000000000000",
      "enabled": true, "checkAutomatically": "ON_LOAD", "fallbackToCacheTimeout": 3000
    },
    "runtimeVersion": { "policy": "appVersion" }
  }
}
```


发布、查看与回滚（`eas update:rollback` 是交互式命令，可选回到之前发布的更新或回到安装包内置版本）：

```bash
# 终端：发布到 preview 分支并查看（命令目录：stocktake/）
eas update --branch preview --message "fix: 盘点数量校验"
eas update:list --branch preview --limit 5
eas update:rollback
```

预期输出（示例）：

```text
✔ Published update
Update group: 1f4c9d2e-8a7b-4c6d-9e0f-2b3c4d5e6f70
Branch: preview
Runtime version: 1.0.0
Android: 1 update, iOS: 1 update
```

| 维度 | EAS Build（二进制） | EAS Update（OTA） |
|---|---|---|
| 能改什么 | 原生代码、SDK、权限、图标、启动页、插件 | JS/TS 代码、样式、图片等 JS 侧资源 |
| 生效方式 | 用户重新安装/商店更新 | 已安装应用重启或检查更新后拉取 |
| 兼容约束 | 对应 `runtimeVersion` 的二进制 | 更新必须与二进制 `runtimeVersion` 匹配 |
| 回滚 | 重新分发上一版本二进制 | `eas update:rollback`，用户下次启动生效 |
| 审核 | 需要应用商店审核 | 通常无需商店审核，受商店 OTA 条款约束 |

灰度用 `eas update --branch production --rollout-percentage 10` 先给 10% 流量，观察崩溃率与业务指标后再扩大；小团队也可以用 channel/branch 隔离：preview 给内测、production 给线上，不往 production 发未经真机验证的更新。

> 边界：OTA 不能加原生模块、不能改权限和 Info.plist/Manifest、不能升级 SDK。新增 `expo-camera` 或自写模块后必须重新发版并提升 `appVersion`（`runtimeVersion` 随之变化），否则老版本二进制收到新 JS 会因找不到原生模块而崩溃。回滚只对下次启动检查更新的用户生效，无法瞬间召回已拉取坏更新的用户；涉及登录协议、数据结构的更新要向后兼容服务端。

## 八、常见故障排查

### 8.1 现象速查表

| 现象 | 常见原因 | 第一条检查 |
|---|---|---|
| 启动后长期白屏 | Splash 未隐藏、异步初始化未结束、JS 异常 | `npx expo start --no-dev --minify` 复现并看 Metro/设备日志 |
| 开发正常、正式包白屏 | 环境变量缺失、静态资源路径错误、生产分支异常 | 看 EAS 构建日志与 `adb logcat *:E \| grep ReactNativeJS` |
| 列表滚动卡顿 | 未虚拟化、行组件重渲染、图片过大、JS 线程繁忙 | React Native DevTools Profiler 看提交次数与帧率 |
| `eas build` 失败 | 原生依赖冲突、证书/Profile 不匹配、Bundle ID 不一致 | 打开构建日志定位第一个 `error:`，再跑 `expo-doctor` |
| Gradle duplicate class | 两个原生库带不同版本的同一依赖 | `./gradlew :app:dependencies` 查版本树并移除重复包 |
| iOS `pod install` 失败 | 模块不兼容 SDK 58 或 Pod 缓存脏 | `npx expo prebuild --clean` 后重试，查模块版本支持 |
| Metro `Unable to resolve module` | 缓存脏、大小写不一致、路径别名错误 | `npx expo start -c`，核对文件名大小写与 `tsconfig` |
| 自定义原生模块报 undefined | 用 Expo Go 打开或未重建安装包 | 确认装的是包含该模块的 Development Build，重新 prebuild |
| OTA 后闪退 | 更新含原生改动、`runtimeVersion` 不匹配 | `eas update:list` 核对 runtimeVersion，`eas update:rollback` |
| 真机扫码/定位无反应 | 权限文案缺失或拒绝后未处理 | 查 `app.json` 插件文案、系统设置与权限 Hook |

### 8.2 启动白屏与列表卡顿

白屏分三类：没有挂载 React 根节点（JS 异常或入口错误）、挂载了但首屏数据未就绪（Splash 没结束）、原生层失败（签名、权限、原生模块缺失）。启动准备正确写法是在 `app/_layout.tsx` 模块顶层调用 `SplashScreen.preventAutoHideAsync()`，字体或鉴权初始化完成后再 `hideAsync()`；ready 之前返回 `null` 保持 Splash 显示，不要返回空白 `View`。

```bash
# 终端：生产模式复现白屏并抓日志（命令目录：stocktake/）
npx expo start --no-dev --minify
adb logcat -d *:E | grep -E "ReactNativeJS|AndroidRuntime" | tail -n 40
```

第一条证据是设备或 Metro 日志里的第一个 JS 异常，不要去样式或导航配置里盲改。生产包没有红屏，必须接日志或崩溃平台（Sentry/Bugly）才能看到堆栈。

列表卡顿先在真机确认是 JS 线程掉帧还是 UI 线程掉帧：前者常见于每次滚动更新 state、大 JSON 处理、同步存储；后者常见于原生视图过多、阴影圆角叠加、大图缩放。优化顺序：先减少渲染量（分页、`memo`、`getItemLayout`），再减少 JS 工作量（`InteractionManager.runAfterInteractions` 延迟非首屏任务、重计算拆片或下沉原生），最后才考虑并发特性与动画库。图片统一走 `expo-image` 并让 CDN 输出缩略图；Android 可用 `adb shell dumpsys gfxinfo com.example.stocktake framestats` 粗测帧时间。

### 8.3 构建失败与原生依赖冲突

构建失败先看日志里第一个 `error:`，再看依赖版本。本地诊断三连：

```bash
# 终端：依赖与配置诊断（命令目录：stocktake/）
npx expo-doctor && npx expo install --check && npx expo prebuild --clean
```

预期输出（正常时）：`17/17 checks passed. No issues detected!` 与 `Dependencies are up to date.`

原生依赖冲突两个典型场景：Android `duplicate class` 多是同时安装两个扫码库，或旧版 `react-native-camera` 与 `expo-camera` 都打入同一 `com.google.zxing` 类或不同版本 `androidx.camera`，卸载重复旧库后用 `./gradlew :app:dependencies --configuration releaseRuntimeClasspath` 查版本树，再用 `expo-build-properties` 对齐版本；iOS `duplicate symbols` 或 `module not found` 多是社区模块不支持 New Architecture 或 SDK 58，先 `npx expo prebuild --clean` 再 `npx expo-doctor`，仍失败就查模块是否声明支持 SDK 58，不支持则替换，不要手改生成目录里的 Podfile（下次 prebuild 会覆盖）。

### 8.4 排障顺序

![排障顺序](./assets/02-ReactNative与Expo/03-排障顺序.svg)


## 九、最佳实践案例：门店盘点 App

![ReactNative与Expo案例执行流程](./assets/02-ReactNative与Expo/04-案例执行流程.svg)

### 9.1 案例背景

连锁便利店有 120 家门店，盘点员使用公司配发的 Android PDA 和少量 iPhone，在货架与仓库间扫码盘点。现场条件是：地下仓库网络时断时续、盘点数量需要先暂存再提交、重复提交会导致库存差异、相机与定位权限必须合规说明、线上小问题要当天修复。团队 4 人，前端熟悉 React 与 TypeScript，没有原生工程师。目标是在 3 周内交付 iOS/Android 双端可安装版本，支持离线暂存、幂等提交、EAS 内测分发与 OTA 修复。约束：Expo SDK 58 + TypeScript + Expo Router；原生模块只用官方 `expo-camera`、`expo-secure-store`、`expo-network`；预览版走 EAS Update `preview`，正式版走 `production`。

### 9.2 案例实操

**第一步：定目录结构。**

```text
stocktake/
├── app/{_layout.tsx,index.tsx,scan.tsx,pallet/[id].tsx}
├── src/{api/{client.ts,pallets.ts},components/{PalletCard.tsx,PalletList.tsx},lib/{storage.ts,queue.ts},stores/countStore.ts}
├── modules/app-info/ + app.json + eas.json + package.json
```

**第二步：实现幂等离线队列。** 每次提交生成 `clientId`（可用 `expo-crypto` 的 `randomUUID`），联网失败进队列，恢复后串行重放，服务端按 `clientId` 幂等。

```ts
// stocktake/src/lib/queue.ts
import { loadQueue, saveQueue } from './storage';
import { submitCount, type SubmitCountBody } from '../api/pallets';

export type QueuedCount = SubmitCountBody & { createdAt: string; retries: number };

export async function enqueueCount(payload: SubmitCountBody): Promise<void> {
  const queue = await loadQueue<QueuedCount>();
  if (queue.some((item) => item.clientId === payload.clientId)) return; // 防重复入队
  await saveQueue([...queue, { ...payload, createdAt: new Date().toISOString(), retries: 0 }]);
}

export async function flushQueue(): Promise<{ synced: number; pending: number }> {
  const queue = await loadQueue<QueuedCount>();
  const remaining: QueuedCount[] = [];
  let synced = 0;
  for (const item of queue) {
    try {
      await submitCount({ palletId: item.palletId, quantity: item.quantity, clientId: item.clientId });
      synced += 1;
    } catch (error) {
      if (error instanceof Error && !/超时|网络/.test(error.message)) console.warn('业务校验失败，需人工处理', item.clientId);
      remaining.push({ ...item, retries: item.retries + 1 }); // 不静默丢弃，等待重试或人工处理
    }
  }
  await saveQueue(remaining);
  return { synced, pending: remaining.length };
}
```

**第三步：列表页接入分页、离线队列与页面刷新。**

```tsx
// stocktake/app/index.tsx（节选：队列同步、刷新与入口）
import { useCallback, useState } from 'react';
import { useFocusEffect, useRouter } from 'expo-router';
import { Pressable, Text, View } from 'react-native';
import { fetchPallets, type PalletDto } from '../src/api/pallets';
import { PalletList } from '../src/components/PalletList';
import { flushQueue } from '../src/lib/queue';

export default function HomeScreen() {
  const router = useRouter();
  const [data, setData] = useState<PalletDto[]>([]);
  const [pending, setPending] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const sync = useCallback(async () => {
    try {
      setPending((await flushQueue()).pending);
      setData(await fetchPallets(1));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : '加载失败');
    }
  }, []);
  useFocusEffect(useCallback(() => { void sync(); }, [sync]));
  const onOpen = useCallback((id: string) => router.push({ pathname: '/pallet/[id]', params: { id } }), [router]);

  return (
    <View style={{ flex: 1, padding: 16, gap: 8 }}>
      {pending > 0 && <Text>有 {pending} 条盘点记录待同步</Text>}
      {error && <Pressable onPress={sync}><Text>{error}（点此重试）</Text></Pressable>}
      <PalletList data={data} refreshing={false} onRefresh={sync} onOpen={onOpen} />
      <Pressable onPress={() => router.push('/scan')}><Text>扫码</Text></Pressable>
    </View>
  );
}
```

**第四步：提交前检查、构建并验收。**

```bash
# 终端：检查并发起构建与更新（命令目录：stocktake/）
npm run lint && npx tsc --noEmit && npx expo-doctor
eas build --platform android --profile preview
eas build --platform ios --profile preview
eas update --branch preview --message "feat: 门店盘点首版"
```

预期输出（节选，示例）：

```text
✔ No ESLint warnings or errors
17/17 checks passed. No issues detected!
✔ Build finished: https://expo.dev/accounts/acme/projects/stocktake/builds/...
✔ Published update: Branch preview, Runtime version 1.0.0
```

真机验收清单：

| 验收项 | 操作 | 预期结果 |
|---|---|---|
| 首次授权 | 进入扫码页先拒绝再授权 | 未授权显示说明与按钮，授权后正常取景 |
| 连续扫码 | 同一托盘条码在取景框停留 2 秒 | 只跳转一次明细页 |
| 断网提交 | 开飞行模式提交盘点数量 | 提示已暂存，列表页显示待同步条数 |
| 恢复同步 | 关飞行模式回到列表页 | 队列清空，服务端只生成一条记录 |
| 失败重试 | 服务端返回 422 后重试 | 不自动无限重试，记录可人工处理 |
| OTA 回滚 | 发预览更新后执行 `eas update:rollback` | 重启后回到上一版本 JS |

### 9.3 案例结果

三周后按期交付：Android 内测 APK 与 iOS 内测包通过 EAS Build 产出，首次云构建约 9 分钟（依赖缓存命中后约 4 分钟）；扫码页在低端 Android PDA 上相机预览稳定，托盘列表 200 条分页加载、固定行高后滚动无明显掉帧；冷启动在中端 Android 上约 1.6 秒（含 Splash 与首屏请求）。断网提交 30 条记录后恢复网络，全部按幂等键同步成功，服务端无重复记录；一次文案错误通过 `eas update --branch production` 5 分钟内触达约 80% 在线用户，随后用 `eas update:rollback` 完成回滚演练。

复盘三个失败模式：

- 第一版列表用 `ScrollView + map` 渲染 300 条托盘，低端机滚动掉帧严重且内存上涨；改为 `FlatList` + `getItemLayout` + `memo` 行组件后恢复流畅，结论是长列表必须从第一天就虚拟化；
- 第一次构建 iOS 内测包失败，日志显示两个不同版本的扫码原生库冲突；卸载未使用的社区扫码库、只保留 `expo-camera` 并运行 `expo prebuild --clean` 后通过，结论是引入原生依赖前先跑 `expo-doctor` 并确认支持 SDK 58 与 New Architecture；
- 曾在未提升版本号的情况下把新增原生模块的 JS 通过 OTA 推到旧二进制，导致启动崩溃；回滚并提升 `appVersion`、重新发版后恢复，结论是任何原生改动都必须走 EAS Build 重新发版，OTA 只承载与当前 `runtimeVersion` 兼容的 JS 与资源。
