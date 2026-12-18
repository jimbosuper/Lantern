---
title: "HarmonyOS与ArkTS与ArkUI"
category: "08-移动端"
---

# HarmonyOS与ArkTS与ArkUI

> 这篇从 HarmonyOS NEXT 的应用模型与边界讲起，经过 DevEco Studio 环境与最小工程、ArkTS 语言与状态管理、ArkUI 声明式布局与 Navigation 路由、网络与本地存储、权限、构建签名与分发，最后落到排障现场手册和一个离线巡检 App 的完整实现。

> 学完能独立创建并运行 HarmonyOS Stage 模型工程，用 ArkTS 与 ArkUI 写出状态驱动的多页面应用，完成本地 RDB 持久化、联网同步、权限申请、debug/release 构建签名，并按现象定位 hdc、hilog、布局、生命周期与签名问题。

## 一、HarmonyOS NEXT 的应用模型与边界

![HarmonyOS与ArkTS与ArkUI技术全景](./assets/01-HarmonyOS与ArkTS与ArkUI/01-技术全景.svg)

**核心判断**：HarmonyOS NEXT 只保留 Stage 模型，应用的基本单位是“App Pack 里的若干 HAP 模块”，每个 HAP 通过 UIAbility 承载界面；进程、窗口、页面三层生命周期各自独立，把状态放错层（例如把持久化数据塞进页面、把窗口操作放进 onCreate）是后续大多数问题的来源。

> 版本基线（2026-11）：HarmonyOS SDK 26.0.0 Release（API 26，对应 HarmonyOS 7，2026-08-29 发布）、DevEco Studio 26.0.0 Release（26.0.0.851 补丁，2026-09-23）、ArkTS 与 ArkUI 声明式范式、Stage 模型；新工程 `targetSdkVersion` 用 `26.0.0(26)`，`compatibleSdkVersion` 建议 `6.0.0(20)` 起步（覆盖 HarmonyOS 6.0 及以上在网设备）。API 版本号从 26 起采用语义化版本格式，旧的 `5.0.x(12)` 写法只出现在存量工程。

### 1.1 Stage 模型：应用、模块与组件

HarmonyOS NEXT 不再支持 FA 模型，也不兼容 Android 应用。一个应用在设备上表现为一个 App Pack，安装时拆成多个 HAP（Harmony Ability Package）；entry HAP 是入口，同一设备类型只能有一个；feature HAP 承载可选或按需下载的功能。公共代码打成 HAR（编译期静态库）或 HSP（运行期动态共享库）。

| 概念 | 形态 | 作用 | 关键约束 |
|---|---|---|---|
| App Pack | `.app` 文件 | 上架和分发的整体，含 HAP 与 `pack.info` | 不能直接作为日常调试安装包 |
| HAP | `.hap` 文件 | 安装到设备的最小单元，分 entry / feature | 每个 HAP 独立打包资源与代码 |
| HAR | `.har` 文件 | 编译期静态共享库，代码被打进引用它的 HAP | 不依赖页面上下文，适合模型与仓储接口 |
| HSP | `.hsp` 文件 | 运行期动态共享包，同一应用多 HAP 共享一份 | 需随 App Pack 分发，不能单独给第三方 |
| UIAbility | 组件 | 承载页面的入口，管理窗口生命周期 | 一个 HAP 可声明多个 UIAbility |

![Stage 模型：应用、模块与组件](./assets/01-HarmonyOS与ArkTS与ArkUI/02-Stage-模型-应用-模块与组件.svg)

### 1.2 UIAbility、窗口与进程生命周期

UIAbility 是 Stage 模型里唯一能被系统拉起的应用组件，生命周期回调来自 `@kit.AbilityKit` 的 `UIAbility` 基类；窗口由 `WindowStage` 管理，`onWindowStageCreate` 里调用 `loadContent` 把 ArkUI 页面加载到主窗口。

![UIAbility、窗口与进程生命周期](./assets/01-HarmonyOS与ArkTS与ArkUI/03-UIAbility-窗口与进程生命周期.svg)

| 层级 | 回调或概念 | 典型职责 | 不应该做的事 |
|---|---|---|---|
| 进程 | 按需创建，可由多个 UIAbility 共享 | 存放应用级单例与 Context | 静态变量长期持有页面或窗口 |
| UIAbility | `onCreate` | 解析 `Want`、初始化应用级对象 | 弹窗、加载页面、做耗时 IO |
| UIAbility | `onWindowStageCreate` / `Destroy` | 设置窗口、`loadContent`、注册窗口事件 | 启动长耗时同步任务阻塞首帧 |
| UIAbility | `onForeground` / `onBackground` | 恢复或暂停刷新、上报埋点 | 在后台做不可靠长任务 |
| 页面 | `aboutToAppear` / `aboutToDisappear` | 加载数据、注册与释放监听 | 假设页面消失等于进程退出 |
| 页面 | `onPageShow` / `onPageHide` / `onBackPress` | 可见刷新、返回拦截 | 把“可见”当成“只创建一次” |

`module.json5` 可用 `process` 字段让 UIAbility 运行在独立进程，默认多 Ability 共享进程；`launchType` 有 `singleton`（默认）、`multiton`、`specified`，从通知或卡片重复拉起时应结合 `launchType` 与 `Want` 参数处理。

> 边界：`onCreate` 执行时窗口还不存在，依赖 `WindowStage` 或 `UIContext` 的调用会失败；`onWindowStageCreate` 里 `loadContent` 失败只打印错误不会崩溃，表现为白屏，必须显式处理错误码。

### 1.3 模块配置：app.json5 与 module.json5

应用级配置在 `AppScope/app.json5`（包名、版本、图标、标签），模块级配置在 `<module>/src/main/module.json5`（模块类型、Ability、页面 profile、权限）。`versionCode` 用于上架判断升级，必须单调递增；`pages` 指向 `resources/base/profile/main_pages.json`，新增页面未登记会导致找不到页面。

```json5
// AppScope/app.json5
{
  "app": {
    "bundleName": "com.example.inspection", "vendor": "example",
    "versionCode": 1000000, "versionName": "1.0.0",
    "icon": "$media:app_icon", "label": "$string:app_name"
  }
}
```

```json5
// entry/src/main/module.json5
{
  "module": {
    "name": "entry", "type": "entry", "mainElement": "EntryAbility",
    "deviceTypes": ["phone", "tablet"], "pages": "$profile:main_pages",
    "abilities": [{ "name": "EntryAbility", "exported": true,
      "srcEntry": "./ets/entryability/EntryAbility.ets",
      "icon": "$media:app_icon", "label": "$string:EntryAbility_label",
      "skills": [{ "entities": ["entity.system.home"], "actions": ["action.system.home"] }] }],
    "requestPermissions": [{ "name": "ohos.permission.INTERNET" }]
  }
}
```

## 二、DevEco Studio 环境与最小工程

**核心判断**：HarmonyOS 环境的核心是三件套版本对齐：DevEco Studio、HarmonyOS SDK、hvigor/ohpm 工具链。版本错位会出现“工程打不开”“依赖解析失败”“签名配置不识别”这类看似代码问题的环境故障。

### 2.1 安装 DevEco Studio 与 SDK

在 macOS 或 Windows 安装 DevEco Studio 26.0.0 Release，首次启动按向导下载 HarmonyOS SDK 26.0.0、Node.js、ohpm、hvigor 与模拟器镜像。不要手工混用不同版本 SDK 目录；内网通过 SDK Manager 配代理。终端找不到 `ohpm`、`hvigorw` 时，把 DevEco 安装目录的 `tools/ohpm/bin`、`tools/hvigor/bin` 与 SDK 的 `toolchains` 加入 `PATH`，或在 IDE 内置 Terminal 执行。

```bash
# 命令目录：任意，DevEco 自带工具链需在 PATH 中
ohpm -v
hvigorw -v
hdc -v
```

预期输出（示例，版本随补丁变化）：

```text
5.3.0
hvigor 6.0.5
Ver: 3.1.1
```

### 2.2 模拟器与真机调试

| 方式 | 准备步骤 | 适合场景 | 注意事项 |
|---|---|---|---|
| 本地模拟器 | Device Manager 创建 Phone 镜像并启动 | 日常 UI 开发、无真机 | NFC、真实定位等硬件能力不可用 |
| 真机调试 | 设备开启开发者模式与 USB 调试并信任电脑 | 联调、性能、权限、签名 | 首次安装需在设备确认调试证书 |

```bash
# 命令目录：任意
hdc list targets
```

预期输出（示例，第一行模拟器、第二行真机序列号）：

```text
127.0.0.1:5555
4AB0K19528004321
```

`hdc list targets` 为空时先换数据线或执行 `hdc kill -r`，不要先怀疑应用代码。

### 2.3 创建最小工程与目录结构

在 DevEco Studio 选择 `File > New > Create Project > Empty Ability`，Bundle name 填 `com.example.inspection`，Compile SDK 选 `26.0.0(26)`，Compatible SDK 选 `6.0.0(20)`，Model 选 `Stage`。生成的核心目录：

```text
inspection/
├── AppScope/app.json5
├── build-profile.json5                     # 产品、SDK、签名配置
├── oh-package.json5 / hvigorfile.ts        # 工程依赖与构建脚本
└── entry/
    ├── oh-package.json5                    # 模块依赖
    └── src/main/
        ├── module.json5                    # 模块、Ability、权限
        ├── ets/entryability/EntryAbility.ets
        ├── ets/pages/Index.ets
        └── resources/base/profile/main_pages.json
```

根目录 `build-profile.json5` 决定编译 SDK、目标 SDK 与签名：

```json5
// build-profile.json5（关键字段）
{
  "app": {
    "signingConfigs": [],
    "products": [{ "name": "default", "signingConfig": "default",
      "compatibleSdkVersion": "6.0.0(20)", "targetSdkVersion": "26.0.0(26)",
      "runtimeOS": "HarmonyOS" }],
    "buildModeSet": [{ "name": "debug" }, { "name": "release" }] },
  "modules": [{ "name": "entry", "srcPath": "./entry",
    "targets": [{ "name": "default", "applyToProducts": ["default"] }] }]
}
```

最小入口 `EntryAbility.ets`：

```ts
// entry/src/main/ets/entryability/EntryAbility.ets
import { AbilityConstant, UIAbility, Want } from '@kit.AbilityKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { window } from '@kit.ArkUI';

const DOMAIN = 0x0001, TAG = 'InspectionApp';

export default class EntryAbility extends UIAbility {
  onCreate(want: Want, launchParam: AbilityConstant.LaunchParam): void {
    hilog.info(DOMAIN, TAG, '%{public}s', `onCreate launchReason=${launchParam.launchReason}`);
  }
  onWindowStageCreate(windowStage: window.WindowStage): void {
    windowStage.loadContent('pages/Index', (err) => {
      if (err.code) {
        hilog.error(DOMAIN, TAG, 'loadContent failed: %{public}d %{public}s', err.code, err.message);
        return;
      }
      hilog.info(DOMAIN, TAG, '%{public}s', 'loadContent succeeded');
    });
  }
  onForeground(): void { hilog.info(DOMAIN, TAG, '%{public}s', 'onForeground'); }
}
```

最小页面 `Index.ets` 只需一个 `@Entry @ComponentV2 struct`，在 `build()` 里放 `Text` 和 `Button`，点击时修改 `@Local message` 触发刷新即可。

### 2.4 运行与 hdc 常用命令

DevEco 点击 Run 会在后台执行 hvigor 构建、签名并调用 hdc 安装启动。命令行等价操作：

```bash
# 命令目录：inspection/
hvigorw assembleHap --mode module -p product=default -p buildMode=debug --no-daemon
hdc install -r entry/build/default/outputs/default/entry-default-signed.hap
hdc shell aa start -a EntryAbility -b com.example.inspection
hdc shell hilog -T InspectionApp
```

预期输出（节选）：

```text
> hvigor BUILD SUCCESSFUL in 14 s 206 ms
install bundle successfully.
start ability successfully.
08-29 10:12:31.204  4312  4312 I A00001/InspectionApp: loadContent succeeded
```

常用命令：`hdc uninstall com.example.inspection` 卸载并清空沙箱；`hdc shell aa force-stop com.example.inspection` 强杀验证冷启动；`hdc shell bm dump -n com.example.inspection` 查看版本与权限；`hdc file recv <设备路径> .` 拉取沙箱文件。

> 边界：`hdc install` 拒绝安装 release 签名的正式包（提示签名校验失败）；验证 release 行为要在调试设备上用调试签名构建，或走 AppGallery 测试渠道，不要把“hdc 装不上 release HAP”当成打包坏了。

## 三、ArkTS 语言要点

**核心判断**：ArkTS 是 TypeScript 的静态受限子集，设计目标是编译期确定类型与对象布局、运行期可预测。写 ArkTS 要接受三条规则：不允许动态类型逃逸、对象必须声明类型、状态只有被观察系统追踪到的修改才会触发 UI 刷新。

### 3.1 强类型约束与 TypeScript 的差异

| 规则 | TypeScript 允许 | ArkTS 要求 | 原因 |
|---|---|---|---|
| 动态类型 | `any` / `unknown` 兜底 | 明确类型或使用 `Object` / 联合类型 | 避免运行期类型猜测 |
| 变量声明 | `var` | 只用 `let` / `const` | 消除变量提升与作用域歧义 |
| 结构化类型 | 形状相同即可赋值 | 必须显式 `implements` 或继承 | 对象布局编译期确定 |
| 无类型对象字面量 | `const x = { a: 1 }` | 先声明 class / interface 再赋值 | 禁止匿名对象类型 |
| 索引签名 | `obj[key]` 任意访问 | 用 `Map<string, T>` 或 `Record<string, T>` | 访问路径可静态检查 |
| 动态删除 | `delete obj.x` | 用 `Map.delete` 或重建对象 | 对象形状不可变 |

泛型类示例：`export class Result<T> { readonly value: T | null; readonly error: string; }` 搭配静态工厂方法使用。不要用 `any` 绕过检查；`JSON.parse` 出来的是普通对象，要显式映射成类实例，否则丢失方法且状态观察不生效。

### 3.2 类、接口、泛型与装饰器

ArkTS 支持 class、interface、extends、implements、泛型、枚举、async/await，不支持参数属性简写与声明合并。接口需要显式实现，适合定义仓储与模型契约：

装饰器分两类：UI 结构与状态装饰器（`@Entry`、`@ComponentV2`、`@Local`、`@Param`、`@Event`、`@Builder`、`@ObservedV2`、`@Trace`、`@Monitor`、`@Computed`）由 ArkUI 编译器识别并转换；系统能力装饰器来自 `@ohos` 模块。不存在任意用户自定义运行时装饰器；把 V1 的 `@State` 写进 `@ComponentV2` 必须当阻断问题处理，编译器可能只给警告。

### 3.3 状态管理：V1 装饰器与 V2 方案

状态管理决定“谁改数据、谁观察数据、改动如何同步”。V1 与 V2 两套装饰器不能在同一个自定义组件里混用；新项目（API 20 及以上）统一用 V2，存量组件按页面逐步迁移。

| V1 装饰器 | 同步方向 | 说明 |
|---|---|---|
| `@State` | 组件内 | 私有状态，嵌套对象只有第一层可观察 |
| `@Prop` | 父 → 子，单向 | 子组件本地可改，不同步回父组件 |
| `@Link` | 父子双向 | 共享同一份数据源 |
| `@Provide` / `@Consume` | 跨层级双向 | 祖先提供、后代消费，按变量名或别名匹配 |
| `@Observed` / `@ObjectLink` | 对象引用 | 观察类属性变化 |
| `@Watch` | 监听回调 | 不能替代数据来源设计 |

| V2 装饰器 | 归属 | 作用 | 关键规则 |
|---|---|---|---|
| `@ComponentV2` | 组件 | V2 组件声明 | 内部只用 V2 装饰器 |
| `@Local` | 组件内部 | 私有状态 | 必须在本地初始化，不能从父组件传入 |
| `@Param` | 父子 | 接收父组件输入 | 变量本身只读；对象内部 `@Trace` 属性可改并回写数据源 |
| `@Once` | 父子 | 只接收一次初始值 | 与 `@Param` 搭配，之后允许本地改写 |
| `@Event` | 父子 | 子组件回调父组件 | 替代 V1 `@Link` 的双向写法 |
| `@Provider` / `@Consumer` | 跨层级 | 跨层注入与读取 | 按名称匹配，可配合 `@Scope` |
| `@ObservedV2` / `@Trace` | 类 | 深度观察类属性 | 只有 `@Trace` 标记的属性变化会通知 UI |
| `@Monitor` / `@Computed` | 类或组件 | 监听变化 / 缓存派生值 | 依赖不变时不重复计算 |

```ts
// core/src/main/ets/model/InspectionTask.ets
export enum TaskStatus {
  PENDING = 'PENDING',
  DONE = 'DONE'
}

@ObservedV2
export class InspectionTask {
  id: string;
  @Trace title: string;
  @Trace location: string;
  @Trace status: TaskStatus;
  @Trace synced: boolean;

  constructor(id: string, title: string, location: string,
              status: TaskStatus = TaskStatus.PENDING, synced: boolean = false) {
    this.id = id; this.title = title; this.location = location;
    this.status = status; this.synced = synced;
  }
}
```

> 边界：`@Local` 里放普通类，修改类属性不会刷新 UI；必须给类加 `@ObservedV2`、给要观察的属性加 `@Trace`，或每次修改后整体替换引用。`@Param` 装饰的变量本身不能再赋值，想让子组件本地可变用 `@Param @Once`。

## 四、ArkUI 声明式 UI

**核心判断**：ArkUI 的 UI 是状态的函数，`build()` 只描述“当前状态长什么样”，不直接改控件。理解布局约束与刷新边界后，“界面不更新”和“布局错乱”都能定位到具体一层。

### 4.1 组件、自定义组件与 build 结构

内置组件包括 `Column`、`Row`、`Stack`、`Text`、`Button`、`List`、`Navigation` 等；自定义组件是 `struct` + `@ComponentV2`；页面根组件加 `@Entry`；可复用 UI 片段用 `@Builder`；通用样式用 `@Styles`；属性扩展用 `@Extend`。`if/else`、`ForEach` 只能写在 `build()` 或 `@Builder` 中，不能写到普通方法里拼 UI 树。

```ts
// entry/src/main/ets/components/StatusTag.ets
import { TaskStatus } from '@inspection/core';
@ComponentV2
export struct StatusTag {
  @Param status: TaskStatus = TaskStatus.PENDING;
  @Param synced: boolean = false;
  build() {
    Row({ space: 6 }) {
      Text(this.status === TaskStatus.DONE ? '已完成' : '待巡检').fontSize(12)
        .fontColor(this.status === TaskStatus.DONE ? '#166534' : '#92400e')
        .backgroundColor(this.status === TaskStatus.DONE ? '#ecfdf5' : '#fffbeb')
        .padding({ left: 8, right: 8, top: 2, bottom: 2 }).borderRadius(10)
      if (!this.synced) {
        Text('待同步').fontSize(12).fontColor('#334155').backgroundColor('#f1f5f9')
          .padding({ left: 6, right: 6, top: 2, bottom: 2 }).borderRadius(10)
      }
    }
  }
}
```

### 4.2 布局体系与常用组件

ArkUI 布局是“约束向下、尺寸向上”的单遍流程：父容器给子组件约束，子组件决定尺寸，父容器再摆放位置。默认尺寸单位 `vp`，字体单位 `fp`，随屏幕密度与字体缩放变化。

| 容器或属性 | 能力 | 适用 | 常见坑 |
|---|---|---|---|
| `Column` / `Row` | 纵向 / 横向线性排列 | 表单、卡片、工具栏 | 主轴溢出不会换行，需外层 `Scroll` 或 `Flex` |
| `Stack` | 层叠与对齐 | 角标、遮罩、悬浮按钮 | 子组件默认按最大尺寸撑开 |
| `Grid` / `GridItem` | 网格与跨行跨列 | 宫格入口、卡片墙 | 需给列数或行数约束 |
| `Scroll` | 单一滚动容器 | 长表单 | 内部 `Column` 高度不能设 100% |
| `List` | 可回收列表 | 任务列表、消息列表 | 大列表用 `LazyForEach`，不要用 `ForEach` 全量渲染 |
| `.layoutWeight(1)` | 主轴剩余空间权重 | 自适应填满 | 与固定 `width('100%')` 冲突时行为异常 |

### 4.3 List 与 Navigation

`List` 的合法子项是 `ListItem`；数据量超过一屏用 `LazyForEach` 搭配 `IDataSource`，小规模列表用 `ForEach`。`ForEach` 的第三个参数 keyGenerator 决定复用边界，key 必须含会改变 UI 的业务字段，否则会出现“数据变了但列表项没刷新”。

`Navigation` 是 API 12 之后推荐的页面路由容器：根容器持有 `NavPathStack`，`NavDestination` 是路由目标页，`.navDestination(builder)` 按路由名映射页面，支持分栏、路由栈、转场与系统返回，比旧 `@ohos.router` 更容易做多端适配。

```ts
// entry/src/main/ets/pages/RouterDemo.ets
@Entry
@ComponentV2
struct RouterDemo {
  private stack: NavPathStack = new NavPathStack();
  @Builder
  pageMap(name: string, param: Object) {
    if (name === 'Detail') {
      NavDestination() { Text(`设备 ${param as string}`) }.title('详情')
    }
  }
  build() {
    Navigation(this.stack) {
      List() {
        ForEach(['D-001', 'D-002'], (id: string) => {
          ListItem() { Text(id).padding(16) }.onClick(() => {
            this.stack.pushPathByName('Detail', id);
          })
        }, (id: string) => id)
      }.width('100%').height('100%')
    }.navDestination(this.pageMap).title('巡检点')
  }
}
```

### 4.4 状态驱动刷新链路

事件修改被观察的状态 → 状态管理通知依赖该状态的组件 → 组件重新执行 `build()` 生成新描述 → 与旧描述做差异比较 → 只更新变化节点。排查刷新问题按“状态有没有被观察、组件有没有读该状态、key 是否变化”三步走。

![状态驱动刷新链路](./assets/01-HarmonyOS与ArkTS与ArkUI/04-状态驱动刷新链路.svg)

> 边界：`build()` 里禁止发网络请求、写文件、修改状态，否则形成“刷新 → 副作用 → 再刷新”的循环或启动卡顿；布局溢出优先查约束（父容器高度、`Scroll` 是否套对），不要靠调小字号掩盖。

## 五、页面路由与数据流

**核心判断**：路由只负责“到了哪个页面、带了什么参数”，业务数据通过仓储与视图模型流动。页面之间传 id 不传大对象，页面从视图模型读状态，这样返回、重建、分屏与深链进入的行为才一致。

### 5.1 Navigation 路由与参数

| 方法 | 行为 | 适用 |
|---|---|---|
| `pushPathByName(name, param)` | 入栈新页面 | 进入详情、二级页 |
| `pop()` / `popToName(name)` | 返回上一页 / 回到指定页 | 保存成功返回列表 |
| `clear()` / `getParamByName(name)` | 清空路由栈 / 取路由参数 | 退出登录、目标页读取参数 |

旧 `@ohos.router` 的 `router.pushUrl` 仍可用于存量页面，但不支持 Navigation 的分栏与组件级转场，新工程一律用 `Navigation`。深链进入时系统把 URI 传给 UIAbility 的 `onCreate` / `onNewWant`，入口解析并校验参数后再入栈。

### 5.2 单向数据流与状态提升

![单向数据流与状态提升](./assets/01-HarmonyOS与ArkTS与ArkUI/05-单向数据流与状态提升.svg)

落地规则：页面只做展示与交互，不拼 SQL、不发 http；ViewModel 是 `@ObservedV2` 类，暴露只读派生属性与异步命令方法；Repository 负责“先读本地、再尝试同步”，统一翻译异常；Context 只在初始化仓储时传入，单例不长期持有 Ability 实例。

## 六、网络、本地存储与权限

**核心判断**：端侧数据层默认应是离线优先：本地存储是事实来源，网络用于同步；权限只在真正使用功能时申请，并在 `module.json5` 与运行期申请两处都到位。

### 6.1 网络请求：http 与 rcp

`@kit.NetworkKit` 的 `http` 是经典 HTTP 客户端，`@kit.RemoteCommunicationKit` 的 `rcp` 支持会话复用、拦截器与更完整的请求配置。两者都需要在 `module.json5` 声明 `ohos.permission.INTERNET`。

| 维度 | http | rcp |
|---|---|---|
| 包名 | `@kit.NetworkKit` | `@kit.RemoteCommunicationKit` |
| 会话复用 | 每次 `createHttp()` 独立 | `createSession()` 复用连接与默认配置 |
| 拦截器 | 不支持 | 支持请求/响应拦截 |
| 适用 | 少量简单请求、存量代码 | 新项目、统一鉴权与超时策略 |

```ts
// entry/src/main/ets/data/TaskApi.ets
import { http } from '@kit.NetworkKit';
import { InspectionTask, TaskStatus } from '@inspection/core';

interface TaskDto { id: string; title: string; location: string; status: string; }

export class TaskApi {
  private readonly baseUrl: string;
  constructor(baseUrl: string) { this.baseUrl = baseUrl; }

  async pull(token: string): Promise<InspectionTask[]> {
    const client = http.createHttp();
    try {
      const resp = await client.request(`${this.baseUrl}/api/tasks`, {
        method: http.RequestMethod.GET,
        header: { 'Authorization': `Bearer ${token}` },
        expectDataType: http.HttpDataType.STRING,
        connectTimeout: 5000, readTimeout: 5000
      });
      if (resp.responseCode !== 200) { throw new Error(`HTTP ${resp.responseCode}`); }
      const rows = JSON.parse(resp.result as string) as TaskDto[];
      return rows.map((r: TaskDto) => new InspectionTask(
        r.id, r.title, r.location, r.status as TaskStatus, true));
    } finally { client.destroy(); }
  }
}
```

`rcp` 写法更短，返回体用 `response.toString()` 取出：

```ts
// entry/src/main/ets/data/RcpDemo.ets
import { rcp } from '@kit.RemoteCommunicationKit';

export async function pullWithRcp(baseUrl: string, token: string): Promise<string> {
  const session = rcp.createSession();
  try {
    const resp = await session.get(`${baseUrl}/api/tasks`,
      { headers: { 'Authorization': `Bearer ${token}` } });
    if (resp.statusCode !== 200) { throw new Error(`HTTP ${resp.statusCode}`); }
    return resp.toString();
  } finally { session.close(); }
}
```

网络异常要区分“连不上/超时”与“服务端返回非 200”：前者可离线重试，后者展示业务错误。请求必须设置超时，并在 `finally` 中 `destroy()` / `close()`，否则高频刷新会耗尽句柄。

### 6.2 本地存储：Preferences、RDB 与文件

| 方案 | 包名 | 数据模型 | 适用 | 不适合 |
|---|---|---|---|---|
| Preferences | `@kit.ArkData` | Key-Value 轻量 | Token、开关、上次同步时间 | 大量记录、复杂查询 |
| RDB | `@kit.ArkData` | SQLite 风格关系库 | 任务列表、巡检记录、离线队列 | 大文件、图片 |
| 文件存储 | `@kit.CoreFileKit` | 字节流或文本 | 图片、附件、导出包 | 条件查询 |

Preferences 读写示例：

```ts
// entry/src/main/ets/data/SettingsStore.ets
import { preferences } from '@kit.ArkData';
import { common } from '@kit.AbilityKit';

export class SettingsStore {
  private pref: preferences.Preferences | null = null;
  async init(context: common.Context): Promise<void> {
    this.pref = await preferences.getPreferences(context, { name: 'settings' });
  }
  async setToken(token: string): Promise<void> {
    if (this.pref === null) { throw new Error('SettingsStore not initialized'); }
    await this.pref.put('token', token); await this.pref.flush();
  }
  async getToken(): Promise<string> {
    return this.pref === null ? '' : (await this.pref.get('token', '')) as string;
  }
}
```

RDB 用 `relationalStore`，核心对象是 `RdbStore` 与 `ResultSet`：建表用 `executeSql`，写入用 `insert` + `ValuesBucket`，查询用 `querySql`，结果集用完必须 `close()`。批量写入用事务包裹，状态存字符串枚举，布尔存 `0/1`：

```ts
// entry/src/main/ets/data/TaskDatabase.ets（核心片段）
import { relationalStore } from '@kit.ArkData';
import { common } from '@kit.AbilityKit';

const config: relationalStore.StoreConfig = {
  name: 'inspection.db', securityLevel: relationalStore.SecurityLevel.S1
};
async function open(context: common.Context): Promise<relationalStore.RdbStore> {
  const store = await relationalStore.getRdbStore(context, config);
  await store.executeSql(`CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY,
    title TEXT NOT NULL, status TEXT NOT NULL, synced INTEGER NOT NULL DEFAULT 0)`);
  return store;
}
// 查询：await store.querySql('SELECT * FROM tasks', [])，循环 rs.goToNextRow()，finally 中 rs.close()
// 写入：await store.insert('tasks', bucket, ConflictResolution.ON_CONFLICT_REPLACE)
// 事务：store.beginTransaction() -> 多次 insert -> store.commit()，异常时 store.rollBack()
```

### 6.3 权限模型与运行时申请

权限按授权方式分三类：`normal` 普通权限安装时自动授予（如网络访问）；`system_grant` 系统授权，安装时授予但需声明；`user_grant` 用户授权，必须声明理由与使用场景，并在运行期向用户弹窗申请。敏感权限（精确定位、通讯录、相机）可能需要申请 ACL 受限权限，需在 AGC 提交材料。

```json5
// entry/src/main/module.json5（权限声明节选）
{
  "module": {
    "requestPermissions": [
      { "name": "ohos.permission.INTERNET" },
      { "name": "ohos.permission.LOCATION", "reason": "$string:location_reason",
        "usedScene": { "abilities": ["EntryAbility"], "when": "inuse" } }
    ]
  }
}
```

`user_grant` 权限在功能入口申请，不要在启动时一次性弹全部权限：

```ts
// entry/src/main/ets/common/PermissionHelper.ets
import { abilityAccessCtrl, common, Permissions } from '@kit.AbilityKit';

export async function ensureLocation(context: common.UIAbilityContext): Promise<boolean> {
  const manager = abilityAccessCtrl.createAtManager();
  const permissions: Permissions[] = ['ohos.permission.LOCATION'];
  try {
    const result = await manager.requestPermissionsFromUser(context, permissions);
    return result.authResults.every((code: number) => code === 0);
  } catch (err) { console.error(`request failed: ${(err as Error).message}`); return false; }
}
```

> 边界：`reason` 与 `usedScene` 必须填写且文案真实，否则上架审核会被驳回；用户拒绝权限后不要反复弹窗，应引导到设置页；`deviceTypes` 覆盖哪些设备，就要声明对应能力，不能省略权限声明指望动态申请绕过。

## 七、构建、签名与分发

**核心判断**：debug 包解决“装到测试设备上”，release 包解决“上架和分发给用户”。两者不是同一个构建模式，签名材料、混淆与资源压缩、`buildMode` 都在构建阶段决定，不能靠改后缀名把 debug 包当 release 包交付。

### 7.1 构建产物：HAP 与 App Pack

| 产物 | 生成命令 | 路径（示例） | 用途 |
|---|---|---|---|
| debug HAP | `hvigorw assembleHap --mode module -p product=default -p buildMode=debug` | `entry/build/default/outputs/default/entry-default-signed.hap` | 真机调试、hdc 安装 |
| release HAP | 同上，`-p buildMode=release` | 同上 | 验证 release 行为 |
| App Pack | `hvigorw assembleApp --mode project -p product=default -p buildMode=release` | `build/outputs/default/inspection-default-signed.app` | 上传 AppGallery Connect |

```bash
# 命令目录：inspection/
hvigorw clean --no-daemon
hvigorw assembleApp --mode project -p product=default -p buildMode=release --no-daemon
```

预期输出（节选）：

```text
> hvigor Finished :entry:default@CompileArkTS... after 21 s 118 ms
> hvigor Finished :entry:default@PackageApp... after 1 s 406 ms
> hvigor BUILD SUCCESSFUL in 26 s 405 ms
```

产物 `.app` 解压后应含 `pack.info` 与各模块 HAP；`ohpm` 依赖解析失败时先检查 `oh-package-lock.json5` 与各模块 `oh-package.json5` 是否对齐，必要时执行 `ohpm install`。

### 7.2 签名配置

调试签名在 DevEco 的 `File > Project Structure > Signing Configs` 勾选 `Automatically generate signature`，IDE 通过华为账号生成调试证书与 profile 并写入 `build-profile.json5`。发布签名要手动准备四件材料：

| 材料 | 扩展名 | 来源 | 用途 |
|---|---|---|---|
| 密钥库 | `.p12` | DevEco 或 keytool 生成 | 保存私钥与证书 |
| 证书请求 | `.csr` | 由 `.p12` 导出 | 在 AGC 申请证书 |
| 发布证书 | `.cer` | AGC 证书管理 | 标识开发者身份 |
| 发布 Profile | `.p7b` | AGC Profile 管理 | 绑定包名、证书与权限 |

```json5
// build-profile.json5（签名配置节选，products 的 signingConfig 指向上面的 name）
{
  "app": {
    "signingConfigs": [{ "name": "release", "type": "HarmonyOS", "material": {
      "certpath": "signing/release.cer", "storeFile": "signing/release.p12",
      "storePassword": "REPLACED_IN_LOCAL_CONFIG", "keyAlias": "release",
      "keyPassword": "REPLACED_IN_LOCAL_CONFIG", "profile": "signing/release.p7b",
      "signAlg": "SHA256withECDSA" } }]
  }
}
```

密钥库密码不要提交到 Git，放 CI 密钥管理或本地未入库文件。

### 7.3 上架与分发流程

1. 在 AppGallery Connect 创建应用（包名与 `bundleName` 一致），补齐隐私政策与权限说明，申请发布证书与 Profile 并绑定受限权限；
2. 用发布配置构建 App Pack（`.app`）上传 AGC，填写版本说明、截图与合规信息后提交审核；
3. 通过后全量或分阶段发布；灰度期间观察崩溃与差评，异常时暂停发布或回滚上一版本。

> 边界：`.app` 是提交给 AGC 的分发形态，不能直接拖到设备安装；hdc 只接受调试签名 HAP。上架被拒常见原因不是代码，而是权限声明与隐私政策不一致、缺少权限使用理由、收集了未声明的设备信息，或使用未备案的第三方 SDK。

## 八、常见故障排查

**核心判断**：HarmonyOS 排障按“设备是否在线 → 包是否装上 → Ability 是否拉起 → 窗口是否加载 → 页面状态与布局”分段定位，每一段都有对应的 hdc 命令或日志证据，不要跳步猜代码。

### 8.1 现象速查表

| 现象 | 最可能原因 | 第一条检查 |
|---|---|---|
| `hdc list targets` 为空 | 数据线仅充电、未开 USB 调试、hdc 服务异常 | `hdc kill -r` 后重新插拔并看设备授权弹窗 |
| `hdc install` 报签名校验失败 | 安装的是 release 签名 HAP，或签名与 profile 不匹配 | 检查 `build-profile.json5` 的 signingConfig 与产物路径 |
| 安装报权限授予失败 | 声明了需 ACL 的受限权限但未申请 | `hdc shell bm dump -n 包名` 查权限，核对 Profile |
| 点击运行后白屏 | `loadContent` 路径错、页面未登记 `main_pages`、首帧 build 抛异常 | `hdc shell hilog -T InspectionApp` 看 loadContent 与异常栈 |
| 启动即闪退 | `onCreate` / `aboutToAppear` 空指针、Context 未初始化 | hilog 搜 `JSERROR` 与崩溃堆栈 |
| 状态改了 UI 不刷新 | 修改普通类未加 `@Trace`，或 V1/V2 装饰器混用 | 查对象是否 `@ObservedV2`、属性是否 `@Trace`、组件是否 `@ComponentV2` |
| 列表滑动卡顿 | 长列表用 `ForEach` 全量渲染、item 布局过重 | 换 `LazyForEach`，简化 item 层级与图片尺寸 |
| 布局溢出或底部按钮被遮 | 固定高度、未用 `Scroll`、安全区未避让 | 用 ArkUI Inspector 查约束与溢出告警，外层套 `Scroll` |
| 网络请求失败 | 未声明 `INTERNET` 权限、超时太短、地址或证书错 | `hdc shell bm dump -n 包名` 查权限，hilog 看错误码 |
| RDB 查询不到数据 | `init` 未完成就查询、事务未提交、结果集未遍历 | hilog 确认初始化顺序，检查 `ResultSet` 遍历与 `commit` |

### 8.2 排障顺序与命令

![排障顺序与命令](./assets/01-HarmonyOS与ArkTS与ArkUI/06-排障顺序与命令.svg)

```bash
# 命令目录：inspection/
hdc shell aa start -a EntryAbility -b com.example.inspection
hdc shell ps -ef | grep com.example.inspection
hdc shell hilog -T InspectionApp
hdc shell hilog -b D
hdc shell bm dump -n com.example.inspection | head -n 40
```

预期输出（示例）：

```text
start ability successfully.
20001  4312  1 0 0 0 com.example.inspection
08-29 10:15:02.411  4312  4312 E A00001/InspectionApp: loadContent failed: 100001 pages/Index not found
08-29 10:15:02.418  4312  4312 E A00001/InspectionApp: TypeError: Cannot read property title of undefined
```

### 8.3 典型故障与修复

**白屏但无崩溃**：先看 `EntryAbility` 的 `loadContent` 日志，确认 `pages/Index` 与 `main_pages.json` 路径一致；再确认 `onWindowStageCreate` 只调用一次 `loadContent`。加载成功但内容为空时，检查根容器是否设置 `.width('100%')`、`.height('100%')`，以及 `if` 分支是否把内容隐藏。

**状态修改 UI 不动**：按三步查对象是否 `@ObservedV2`、属性是否 `@Trace`、组件是否 `@ComponentV2`。V1 与 V2 混用常只有编译警告，运行期表现为部分属性失效；整体替换数组（`this.tasks = [...this.tasks]`）可作兜底，长期方案仍是让模型可观察。

**启动慢或首帧卡顿**：把 RDB 查询、JSON 解析、网络请求从 `aboutToAppear` 拆成异步任务并显示加载态；`onCreate` 只做轻量初始化；首屏先用缓存渲染再后台同步。用日志记录 `aboutToAppear` 到首帧的时间，不凭感觉优化。

**签名问题反复出现**：确认包名、证书、Profile 绑定一致；换电脑重新自动签名或导入同一套 `.p12` / `.cer` / `.p7b`；CI 用临时配置覆盖 `signingConfigs`，不提交密码。

## 九、最佳实践案例：离线巡检 App

![HarmonyOS与ArkTS与ArkUI案例执行流程](./assets/01-HarmonyOS与ArkTS与ArkUI/07-案例执行流程.svg)

### 9.1 案例背景

园区设备巡检团队需要一款弱网与无网可用的 HarmonyOS 应用：每天约 12 条巡检任务，现场标记完成后立即落本地数据库，强杀重启数据仍在；有网时自动拉取最新任务；覆盖 HarmonyOS 6.0+（API 20+），用 HarmonyOS 7（API 26）构建。团队 3 人，采用一个 HAP + 一个 HAR 的结构，DevEco 与命令行都可构建，并用 hdc 在真机验收。

### 9.2 案例实操

**第一步：模块与目录结构。** entry 的 `oh-package.json5` 中添加 `"@inspection/core": "file:../core"` 引用 HAR。

```text
inspection/
├── AppScope/app.json5 / build-profile.json5 / oh-package.json5
├── core/src/main/ets/model/InspectionTask.ets     # HAR：模型与契约
└── entry/src/main/
    ├── module.json5
    ├── ets/{entryability/EntryAbility,common/Logger,components/StatusTag}.ets
    ├── ets/data/{TaskDatabase,SettingsStore,TaskApi}.ets
    ├── ets/{repository/TaskRepository,viewmodel/TaskListViewModel}.ets
    └── ets/pages/Index.ets
```

**第二步：模型与日志。** 模型复用 3.3 节的 `InspectionTask.ets`；`Logger.ets` 把 `hilog` 封装成 `info/warn/error(message)`，统一使用 `DOMAIN = 0x0001` 与 `TAG = 'InspectionApp'`，便于用 `hdc shell hilog -T InspectionApp` 过滤。

**第三步：离线优先的数据库与仓储。** `TaskDatabase` 按 6.2 节片段实现 `init/loadAll/saveAll`：建表、遍历 `ResultSet` 映射为 `InspectionTask`、事务内批量 `insert`。`TaskRepository` 负责种子数据、离线读取与同步判定，`SettingsStore` 与 `TaskApi` 复用 6.1、6.2 节代码。

```ts
// entry/src/main/ets/repository/TaskRepository.ets
import { common } from '@kit.AbilityKit';
import { InspectionTask } from '@inspection/core';
import { TaskDatabase } from '../data/TaskDatabase';
import { SettingsStore } from '../data/SettingsStore';
import { TaskApi } from '../data/TaskApi';
import { Logger } from '../common/Logger';

export class TaskRepository {
  private static readonly instance: TaskRepository = new TaskRepository();
  private db: TaskDatabase = new TaskDatabase();
  private settings: SettingsStore = new SettingsStore();
  private api: TaskApi = new TaskApi('https://api.example.com');
  private initialized: boolean = false;
  static getInstance(): TaskRepository { return TaskRepository.instance; }

  async initialize(context: common.Context): Promise<void> {
    if (this.initialized) { return; }
    await this.db.init(context);
    await this.settings.init(context);
    if ((await this.db.loadAll()).length === 0) {
      await this.db.saveAll([
        new InspectionTask('T-001', '1 号配电柜巡检', 'A 区分拣车间'),
        new InspectionTask('T-002', '空压机压力检查', '动力站')
      ]);
    }
    this.initialized = true;
    Logger.info('repository initialized');
  }
  async loadLocal(): Promise<InspectionTask[]> { return this.db.loadAll(); }
  async save(task: InspectionTask): Promise<void> { await this.db.saveAll([task]); }
  async syncIfPossible(): Promise<boolean> {
    try {
      const token = await this.settings.getToken();
      if (token.length === 0) { return false; }
      const remote = await this.api.pull(token);
      await this.db.saveAll(remote);
      return true;
    } catch (err) {
      Logger.warn(`sync skipped: ${(err as Error).message}`);
      return false;
    }
  }
}
```

**第四步：视图模型与页面。** ViewModel 聚合加载、同步状态与切换命令，页面只读状态并触发命令：

```ts
// entry/src/main/ets/viewmodel/TaskListViewModel.ets
import { common } from '@kit.AbilityKit';
import { InspectionTask, TaskStatus } from '@inspection/core';
import { TaskRepository } from '../repository/TaskRepository';
import { Logger } from '../common/Logger';

@ObservedV2
export class TaskListViewModel {
  @Trace tasks: InspectionTask[] = [];
  @Trace loading: boolean = false;
  @Trace errorMessage: string = '';
  @Trace online: boolean = false;
  private repository: TaskRepository = TaskRepository.getInstance();

  get todoCount(): number {
    return this.tasks.filter((t: InspectionTask) => t.status !== TaskStatus.DONE).length;
  }
  async load(context: common.UIAbilityContext): Promise<void> {
    this.loading = true;
    try {
      await this.repository.initialize(context);
      this.tasks = await this.repository.loadLocal();
      this.online = await this.repository.syncIfPossible();
      this.tasks = await this.repository.loadLocal();
    } catch (err) {
      this.errorMessage = `加载失败：${(err as Error).message}`;
      Logger.error(this.errorMessage);
    } finally { this.loading = false; }
  }
  async toggle(id: string): Promise<void> {
    const task = this.tasks.find((t: InspectionTask) => t.id === id);
    if (task === undefined) { return; }
    task.status = task.status === TaskStatus.DONE ? TaskStatus.PENDING : TaskStatus.DONE;
    task.synced = false;
    await this.repository.save(task);
    this.tasks = [...this.tasks];
    Logger.info(`task toggled id=${id} status=${task.status}`);
  }
}
```

```ts
// entry/src/main/ets/pages/Index.ets
import { common } from '@kit.AbilityKit';
import { InspectionTask, TaskStatus } from '@inspection/core';
import { TaskListViewModel } from '../viewmodel/TaskListViewModel';
import { StatusTag } from '../components/StatusTag';

@Entry
@ComponentV2
struct Index {
  @Local viewModel: TaskListViewModel = new TaskListViewModel();
  aboutToAppear(): void {
    this.viewModel.load(getContext(this) as common.UIAbilityContext);
  }
  build() {
    Navigation() {
      Column() {
        Text(`待巡检 ${this.viewModel.todoCount} · 在线 ${this.viewModel.online}`).fontSize(14).width('100%').padding(16)
        if (this.viewModel.loading) {
          LoadingProgress().width(48).height(48)
        } else {
          List({ space: 12 }) {
            ForEach(this.viewModel.tasks, (task: InspectionTask) => {
              ListItem() {
                Column({ space: 8 }) {
                  Row() {
                    Text(task.title).fontSize(17).fontWeight(FontWeight.Medium)
                    Blank()
                    StatusTag({ status: task.status, synced: task.synced })
                  }.width('100%')
                  Text(task.location).fontSize(14).fontColor('#475569')
                  Button(task.status === TaskStatus.DONE ? '撤回完成' : '标记完成')
                    .height(36).onClick(() => { this.viewModel.toggle(task.id); })
                }.width('100%').padding(16).backgroundColor('#ffffff').borderRadius(12)
              }
            }, (task: InspectionTask) => `${task.id}-${task.status}-${task.synced}`)
          }.layoutWeight(1).width('100%').padding({ left: 16, right: 16, bottom: 16 })
        }
      }.width('100%').height('100%').backgroundColor('#f8fafc')
    }.title('离线巡检').titleMode(NavigationTitleMode.Mini)
  }
}
```

**第五步：构建、安装与验证。**

```bash
# 命令目录：inspection/
hvigorw assembleHap --mode module -p product=default -p buildMode=debug --no-daemon
hdc install -r entry/build/default/outputs/default/entry-default-signed.hap
hdc shell aa start -a EntryAbility -b com.example.inspection
hdc shell hilog -T InspectionApp
```

预期输出（示例）：

```text
> hvigor BUILD SUCCESSFUL in 15 s 912 ms
install bundle successfully.
start ability successfully.
08-29 10:12:30.412  4312  4380 I A00001/InspectionApp: repository initialized
08-29 10:12:30.418  4312  4380 I A00001/InspectionApp: sync skipped: no token, offline mode
```

点击“标记完成”应看到 `task toggled id=T-001 status=DONE`；执行 `hdc shell aa force-stop com.example.inspection` 后重新启动，日志再次输出 `repository initialized`，列表里 `T-001` 仍为已完成并带“待同步”标签，证明状态已落 RDB。

### 9.3 案例结果

| 指标 | 结果 | 说明 |
|---|---|---|
| 首次启动到列表可见 | 约 420 ms | 3 条种子任务，RDB 初始化异步完成 |
| 离线切换任务状态 | 约 8 ms 可见刷新 | `@Trace` 局部刷新，无整页重建 |
| 强杀进程后数据保留 | 3/3 条保留 | RDB 落盘，重启读取一致 |
| debug HAP 体积 / 增量构建 | 约 2.6 MB / 约 16 s | 仅 entry + core，hvigor 增量编译 |

复盘三个失败模式：

- 任务模型最初是普通 class，`status` 改了列表不刷新，只在强杀重开后看到变化——改为 `@ObservedV2` + `@Trace` 后修复；“能持久化”不等于“能驱动 UI”。
- 最初在 `onCreate` 里读取 RDB 并同步网络，首屏白屏接近 3 秒——初始化移到 ViewModel 异步 `load()`，首帧先显示加载态，启动降到 420 ms。
- 首次真机安装提示签名失败，原因是拿了 `buildMode=debug` 的未签名 HAP——确认安装 `entry-default-signed.hap` 并配好自动签名后解决；CI 上则用发布签名配置单独构建 `.app`。
