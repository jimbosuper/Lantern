---
title: "iOS与Swift基础"
category: "08-移动端"
---

# iOS与Swift基础

> 这篇从 iOS 的 Darwin/XNU 内核、应用沙盒、进程生命周期与主线程 Run Loop 讲起，经过 Xcode 最小工程、Swift 类型系统、ARC 内存管理、Swift Concurrency、UIKit 与 SwiftUI 的思维差异、断点与 Instruments 调试，最后落到一个可测试的专注计时 App。

> 学完能解释一个 iOS App 从启动到挂起的运行路径，写出类型清晰、并发安全、没有明显循环引用的 Swift 代码，独立创建并运行 Xcode 工程，并用断点、Console 与 Instruments 定位常见的崩溃、卡顿和内存问题。

## 一、iOS 平台与运行模型

![iOS与Swift基础技术全景](./assets/01-iOS与Swift基础/01-技术全景.svg)

**核心判断**：iOS App 不是“自带操作系统的程序”，而是运行在 Darwin/XNU 上的沙盒进程：系统决定它何时启动、何时挂起、何时被终止；开发者能控制的是主线程是否顺畅、资源占用是否合理、状态是否及时保存。理解这层约束，生命周期、并发与内存规则才有统一解释。

> 版本基线（2026-11）：iOS 27.x / iPadOS 27.x、Xcode 27.x、Swift 6.x（Swift 6 语言模式与严格并发检查）、macOS 26.x 或更新（以 Xcode 27 官方最低要求为准）的构建机；本套笔记最低部署目标取 iOS 18.0，以便使用 Observation、SwiftData 等现代 API。小版本以 App Store 当前稳定版为准，升级 Xcode 后先看 Release Notes 的弃用项。

### 1.1 从硬件到 App：Darwin、XNU 与框架栈

iOS 内核属于 Darwin，核心是 XNU：Mach 提供任务、线程、虚拟内存与 IPC，BSD 提供进程模型、文件系统、网络栈和 POSIX 接口。App 不直接操作硬件，而是通过系统框架和服务访问网络、定位、相机、钥匙串等能力。

![从硬件到 App：Darwin、XNU 与框架栈](./assets/01-iOS与Swift基础/02-从硬件到-App-Darwin-XNU.svg)

- **进程隔离**：每个 App 有独立地址空间，崩溃通常只影响自身；但系统在内存压力下可终止后台进程（Jetsam），不会给出可靠的“即将被杀”通知。
- **代码签名**：安装前系统校验签名与 entitlements；调试、企业分发、App Store 分发的授权不同，真机调试失败多数先查这一层。
- **系统框架动态链接**：UIKit、SwiftUI 随系统提供；系统升级会改变行为与性能特征，既要测最低部署目标，也要测最新系统。

### 1.2 应用沙盒与文件布局

沙盒用容器目录和 entitlements 限制 App 能读写的文件、可访问的硬件与跨 App 能力。常见位置必须分清：

| 路径 | 用途 | 备份与注意点 |
|---|---|---|
| `App.app/`（Bundle 容器） | 可执行文件、资源、`Info.plist`、签名 | 只读，写入会失败；不能存运行数据 |
| `Documents/` | 用户创建或需长期保留的文档 | 会被备份，开启文件共享后可见 |
| `Library/Application Support/` | App 自己的持久数据、数据库、配置 | 会被备份；可下载重建的数据应排除备份 |
| `Library/Preferences/` | `UserDefaults` 的 plist | 只放小体积偏好，不放令牌、缓存或大数据 |
| `Library/Caches/` | 可重新下载的缓存 | 不备份，系统可能在低存储时清理；代码必须容忍“读不到” |
| `tmp/` | 临时文件 | 不保证何时清理；不能存跨启动必须存在的数据 |
| Keychain | 密码、令牌、密钥 | 加密存储；卸载后可能残留，应显式清理；不是通用数据库 |

主 App 与 Widget、Extension 共享数据时使用 App Group 容器（需要 entitlement，共享文件与 `UserDefaults` 仍要处理并发写入）。沙盒不是“数据安全”的同义词：越狱设备、备份、用户分享、分享扩展都可能把数据带出沙盒。敏感数据放 Keychain 并在服务端鉴权；需要加密等级时设置合适的 `FileProtectionType`（后台也要访问的文件不能选“首次解锁前完全不可读”）。

> 边界：沙盒限制的是“能访问哪些数据”，不是“服务端是否信任这些数据”。客户端存储的任何内容都可能被篡改，权限和业务校验必须在服务端再做一遍；`UserDefaults` 也不是数据库。

### 1.3 进程生命周期与状态迁移

App 从图标点击到退出的宏观状态如下。“终止”随时可能发生，尤其在后台或内存紧张时。

![进程生命周期与状态迁移](./assets/01-iOS与Swift基础/03-进程生命周期与状态迁移.svg)

UIKit 路线由 `UIApplicationDelegate`、`UISceneDelegate`、`UIViewController` 分担职责；SwiftUI 路线用 `App`、`Scene`、`View` 和 `scenePhase` 环境值观察前后台。无论哪条路线，都要守住四条规则：

- 用户每次修改完成后就保存，不要等 `applicationWillTerminate` 或 `deinit`；切到后台不等于退出，强制终止时回调不保证执行。
- 进入后台后 App 很快会被挂起，`Task.sleep`、`Timer`、网络请求都不会像前台那样推进；后台执行要申请专门任务或 `BGTaskScheduler`，且有系统预算。
- 从后台返回时，时间、位置、登录态、其他设备的数据都可能已变化，关键页面要在激活时重新读取或校准。
- SwiftUI 用 `@Environment(\.scenePhase)` 响应变化，在非 `.active` 时暂停计时、保存草稿或停止相机预览。

### 1.4 主线程与 Run Loop

主线程进入 `UIApplicationMain`（或 SwiftUI 的 `@main`）后运行主 Run Loop，等待并分发触摸事件、主队列任务、Timer、通知和渲染提交；没事可做时休眠，有事件时唤醒。UI 布局与绘制、UIKit/SwiftUI 的状态刷新都必须在主线程完成。

- 主队列串行：前一个任务不让出主线程，后面的 UI 刷新和事件处理全部排队。同步网络、同步文件 IO、大 JSON 解码、图像缩放、长循环都会直接掉帧或卡死。
- 帧预算：60Hz 每帧约 16.7ms，120Hz ProMotion 每帧约 8.3ms；渲染、布局和业务代码共享同一帧预算。
- Run Loop 模式：列表滚动等 tracking 模式下，加在 `.default` 模式的 `Timer` 会暂停；要滚动时继续触发应加入 `.common`，或改用 `Task` 驱动状态。
- Watchdog 会杀掉启动或响应超时的进程，典型崩溃是 `0x8badf00d`；主线程上任何“等一会儿”的同步等待都是高危代码。

### 1.5 Cocoa Touch 与 SwiftUI 两条路线

Cocoa Touch 是 iOS 的 UIKit 等传统框架体系，采用命令式、事件驱动的对象模型；SwiftUI 是声明式框架，用状态计算界面并由框架做差量更新。

| 维度 | UIKit（Cocoa Touch） | SwiftUI |
|---|---|---|
| 视图单元 | `UIView`、`UIViewController` 等引用类型对象 | 遵循 `View` 的 `struct`，由框架比较并复用底层节点 |
| 构建方式 | frame、Auto Layout、`UIStackView`、Storyboard 或纯代码 | `VStack`、`HStack`、`ZStack`、`List`、Modifier 组合 |
| 状态与事件 | 改属性后手动同步 label、table、约束；target-action/delegate | 声明状态，`body` 重新计算；Button action、`Binding`、`onChange`、`.task` |
| 导航与生命周期 | `UINavigationController`；`viewDidLoad`、`viewWillAppear` 等明确回调 | `NavigationStack`、`sheet`；视图身份、`onAppear`、`.task`，`body` 会多次执行 |

两条路线可以互操作：UIKit 用 `UIHostingController` 承载 SwiftUI 视图，SwiftUI 用 `UIViewRepresentable`、`UIViewControllerRepresentable` 包装 UIKit 视图和控制器。新项目默认 SwiftUI，不等于不需要懂 UIKit：很多系统能力仍以 UIKit 接口提供，崩溃和性能工具也按 UIKit/QuartzCore 机制工作。混用时先定屏幕所有权，别让 SwiftUI 页面和包装的 UIKit 控件各自维护同一份状态。

## 二、Xcode 环境与最小工程

**核心判断**：工程的第一目标是可复现：同一份代码、同一个 Xcode 主版本，在开发机和 CI 上得到同样的构建与测试结果。先跑通“新建、构建、运行、测试”的最小闭环，再谈架构。

### 2.1 版本、工具链与模拟器

| 组件 | 2026-11 基线 | 说明 |
|---|---|---|
| Xcode | 27.x | 从 Mac App Store 或 Apple Developer 下载；CI 固定主版本 |
| Swift | 6.x | 使用 Swift 6 语言模式与严格并发检查，不靠关闭检查绕过错误 |
| iOS SDK | 27.x | 新 API 要判断最低部署目标，必要时用 `if #available` |
| 构建机 macOS | 26.x 或更新 | 以 Xcode 27 官方系统要求为准 |
| 模拟器 | iOS 27.x，另留一个旧版本 | 不能替代真机的性能、内存压力与传感器测试 |

```bash
# 文件路径：终端在任意目录执行；若 xcode-select -p 指向 CommandLineTools，用 sudo xcode-select -s 切换完整 Xcode
xcode-select -p
xcodebuild -version
```

预期输出（示例，build 号随本机变化；Swift 版本以 `swift --version` 实测为准，模拟器设备用 `xcrun simctl list devices available` 查看）：

```text
/Applications/Xcode.app/Contents/Developer
Xcode 27.0
Build version 27A100
```

### 2.2 创建 FocusTimer 最小工程

在 Xcode 中选择 **File > New > Project > iOS > App**，Product Name 填 `FocusTimer`、Organization Identifier 填 `com.example`，Interface 选 `SwiftUI`，Language 选 `Swift`，Testing System 选 `Swift Testing`，Storage 选 `None`；保存到 `ios/FocusTimer/` 并把 Deployment Target 设为 iOS 18.0。目录包含 `FocusTimer.xcodeproj`、`FocusTimer/`（入口、视图、资源）、`FocusTimerTests/`（测试）。把入口文件改成最小可运行版本：

```swift
// 文件路径：FocusTimer/FocusTimerApp.swift
import SwiftUI
@main struct FocusTimerApp: App {
    var body: some Scene { WindowGroup { ContentView() } }
}

// 文件路径：FocusTimer/ContentView.swift
import SwiftUI
struct ContentView: View {
    @State private var count = 0
    var body: some View {
        VStack(spacing: 16) {
            Text("专注计时").font(.title.bold())
            Text("已完成 \(count) 次").monospacedDigit()
            Button("开始一次专注") { count += 1 }.buttonStyle(.borderedProminent)
        }.padding()
    }
}
```

### 2.3 构建、安装与运行

```bash
# 文件路径：FocusTimer.xcodeproj 所在目录执行
xcodebuild -project FocusTimer.xcodeproj -scheme FocusTimer \
  -destination 'generic/platform=iOS Simulator' -derivedDataPath build build
```

预期输出末尾为 `** BUILD SUCCEEDED **`。随后在模拟器里安装并启动：

```bash
# 文件路径：FocusTimer.xcodeproj 所在目录执行；设备名换成 simctl 列表中的可用设备
xcrun simctl boot "iPhone 17"
open -a Simulator
xcrun simctl install booted build/Build/Products/Debug-iphonesimulator/FocusTimer.app
xcrun simctl launch booted com.example.FocusTimer
```

预期输出 `com.example.FocusTimer: 48217`（PID 每次不同）。模拟器出现“专注计时”页面，点击按钮计数从 0 变 1。Canvas 预览运行在独立进程中，环境缺失或模型容器初始化失败可能先在预览暴露，也可能与真机不同；以构建、安装、启动和测试命令的结果为准。

> 边界：`generic/platform=iOS Simulator` 只用于编译验证，不能产出可提交 App Store 的归档；真机运行还需要签名团队与设备信任。`project.pbxproj` 由 Xcode 维护，多人同时改工程设置容易冲突，后续应把版本号、Bundle ID 等可变项迁到 xcconfig 与 SPM。

## 三、Swift 类型系统

**核心判断**：类型系统的价值是把“非法状态”提前变成编译错误。默认用值类型（`struct`、`enum`），需要共享可变身份、继承或引用语义时才用 `class`；用枚举的关联值表达互斥状态，用协议约束能力，而不是把所有字段都设成可选。

### 3.1 值类型与引用类型

| 维度 | `struct` / `enum`（值类型） | `class`（引用类型） |
|---|---|---|
| 赋值与相等 | 复制语义，`Array` 等写时复制；`Equatable` 通常比较全部字段 | 复制引用；`===` 判断同一实例，`==` 需自定义语义 |
| 继承与身份 | 不支持继承；无对象身份，适合状态快照与 DTO | 支持继承；适合共享可变状态、资源与服务 |
| 并发传递 | 字段都满足 `Sendable` 时可安全跨隔离域传递 | 除非不可变或自行同步，否则不能随意跨 actor |

```swift
// 文件路径：SwiftTypes/ValueVsReference.swift
struct Point { var x: Int; var y: Int }
final class Counter { var value = 0 }
var p1 = Point(x: 0, y: 0); var p2 = p1      // 复制，互不影响
p2.x = 10
let c1 = Counter(); let c2 = c1              // 共享同一个实例
c2.value = 10
print(p1.x, c1.value) // 0 10
```

写时复制不是“永不复制”：数组共享存储直到某一方修改时才复制。大数组传参不必为了性能立刻改成 `class`，先看实际拷贝是否出现在性能采样里。

### 3.2 Optional：把“可能没有”写进类型

`Optional<Wrapped>` 本质上是 `enum`，有 `.some(Wrapped)` 和 `.none` 两个分支，`T?` 是语法糖。Optional 强迫调用方处理缺失，不要用 `!` 把它变回“运行时希望有”。

示例：`struct Profile { let nickname: String?; let city: String? }`；函数里写 `guard let city = profile.city, !city.isEmpty else { return "未填写城市" }`，后续即可把 `city` 当非可选使用；`profile.nickname.map { "@\($0)" } ?? "匿名"` 在缺失时回退默认值。`if let` 适合局部作用域，`??` 提供默认值，`?.` 做可选链，`map` 只在有值时转换，`flatMap` 用于结果本身仍是 Optional 的转换。`try?` 会把错误吞成 `nil`，需要区分“没有数据”和“读取失败”时不要使用。

### 3.3 枚举与关联值：表达互斥状态

倒计时不可能同时“空闲”和“运行中”；用 `Bool`、`isRunning`、`remaining` 拼状态迟早出现非法组合。枚举的关联值把状态与只在该状态有意义的载荷绑定：

```swift
// 文件路径：SwiftTypes/TimerState.swift
enum TimerState: Equatable {
    case idle, finished
    case running(remaining: Int)
    case paused(remaining: Int)
    var remainingSeconds: Int {
        switch self {
        case .idle: return 25 * 60
        case .running(let value), .paused(let value): return value
        case .finished: return 0
        }
    }
}
```

`switch` 必须穷尽所有分支，新增状态时编译器会强制处理每一处。带关联值的枚举适合内存中的状态机；要持久化或传输时，另定义 `RawRepresentable` 枚举或 Codable 表示，不要把存储格式直接绑死在 UI 状态上。

### 3.4 协议、扩展与存在类型

协议描述“能做什么”，扩展提供共享实现和便捷方法。优先面向协议组合能力，不要为了复用几行代码建立深继承树。

```swift
// 文件路径：SwiftTypes/SessionStoring.swift
import Foundation
struct FocusSession: Identifiable, Codable, Equatable, Sendable {
    let id: UUID; let finishedAt: Date; let minutes: Int
}
protocol SessionStoring {
    func loadSessions() throws -> [FocusSession]
    func save(_ sessions: [FocusSession]) throws
}
extension SessionStoring {
    func sessionCount() throws -> Int { try loadSessions().count }
}
// 具体实现可以是 final class InMemorySessionStore，或封装文件/数据库的 Store
```

- `some SessionStoring` 表示某个具体类型，保留静态类型和优化；`any SessionStoring` 是存在类型，可存进数组或在运行时替换实现，但有装箱和动态分派成本。
- 协议扩展里的方法若没有在协议主体中声明，通过 `any` 调用走扩展的静态版本，不会动态分派到具体类型的同名方法；需要多态覆盖的方法必须写进协议要求，需要在 delegate 中被弱引用的协议则继承 `AnyObject`。

### 3.5 泛型：让算法与具体类型解耦

泛型把类型作为参数，由编译器检查约束并生成特化代码。只在确实需要对任意满足约束的类型工作时引入泛型，不要为了显得通用而增加类型体操。

例如 `func decode<T: Decodable>(_ type: T.Type, from data: Data) throws -> T` 中，`T: Decodable` 是约束，调用方决定解码成 `[FocusSession]` 还是 `Profile`；复杂约束用 `where` 子句，协议里的泛型用关联类型（`associatedtype`）。泛型适合集合、编解码、缓存和依赖注入；业务模型之间的差异用协议和具体类型往往更清楚。

### 3.6 错误处理：让失败路径进入类型

Swift 的错误是遵循 `Error` 的值，用 `throws` 标记可能失败的函数，调用方用 `try` 并 `do/catch` 处理。边界层应把底层的 `URLError`、`DecodingError`、文件错误统一映射成领域错误，UI 层不必理解每种系统错误的细节。

```swift
// 文件路径：SwiftTypes/ErrorHandlingDemo.swift
import Foundation
enum LoadError: Error, Equatable, Sendable { case fileNotFound, corrupted }
func loadSessions(from url: URL) throws(LoadError) -> [FocusSession] {
    guard FileManager.default.fileExists(atPath: url.path) else { throw .fileNotFound }
    do {
        let data = try Data(contentsOf: url)
        return try JSONDecoder().decode([FocusSession].self, from: data)
    } catch { throw .corrupted }
}
func describeLoad(at url: URL) -> String {
    do { return "已加载 \(try loadSessions(from: url).count) 条记录" }
    catch { // Swift 6 typed throws：error 精确为 LoadError
        switch error {
        case .fileNotFound: return "没有历史记录"
        case .corrupted: return "记录文件损坏，已跳过加载"
        }
    }
}
```

- `defer` 在当前作用域退出时执行，适合恢复状态、释放锁；不要依赖它做必须成功的持久化。`Result<Success, Failure>` 适合把结果存进状态或传给不支持 `throws` 的回调。
- `try!`、`as!` 只用于类型系统或前置校验已保证不可能失败的不变量；对来自网络、磁盘、用户输入的数据一律不用。`fatalError` 只用于开发期暴露不可恢复的配置错误。

### 3.7 闭包、逃逸与捕获

闭包捕获外部变量时会保留对变量的引用，直到闭包释放。传给异步 API 并在函数返回后才执行的闭包必须标记 `@escaping`；会被并发执行的闭包还需要满足 `@Sendable`。

```swift
// 文件路径：SwiftTypes/ClosureDemo.swift
func makeCounter() -> () -> Int {
    var value = 0
    return { value += 1; return value } // 多次调用共享同一份 value
}
let next = makeCounter()
print(next(), next()) // 1 2
func perform(_ work: @escaping () -> Void) { work() }
perform { print("done") } // 尾随闭包
```

闭包捕获 `self` 时容易形成强引用环：`self` 持有闭包属性、闭包又强引用 `self`。在逃逸闭包里使用 `[weak self]`，并在入口 `guard let self else { return }`；只有能证明 `self` 的生命周期必然覆盖闭包时才用 `[unowned self]`。

> 边界：值类型不等于自动线程安全；`struct` 包含可变引用对象时仍可能共享可变状态。`Sendable` 是编译期对字段的检查，不会替你加锁；`try?` 会丢掉错误身份；typed throws 不是公共 API 的默认选择，错误集合需要演进时用未类型化 `throws` 更灵活。

## 四、ARC 与内存管理

**核心判断**：ARC 在编译期插入 `retain`/`release`，自动管理引用计数，但不会打破强引用环。内存问题的核心不是“忘记释放”，而是“谁拥有谁”没画清：闭包、delegate、Timer 和 Task 是最常见的环来源。

### 4.1 强引用、weak 与 unowned

| 引用方式 | 增加计数 | 对象释放后 | 适用关系 |
|---|---|---|---|
| 强引用（默认） | 是 | 不会自动变 nil | 拥有关系：父持有子、属性持有资源 |
| `weak` | 否 | 自动置 nil，必须是 Optional | 反向引用：delegate、子指向父，避免环 |
| `unowned` | 否 | 不置 nil，访问已释放实例会崩溃 | 生命周期被严格保证不短于当前对象的引用，少用 |

```swift
// 文件路径：Memory/CounterModel.swift
final class CounterModel {
    var count = 0
    var onIncrement: (() -> Void)?
    init() {
        onIncrement = { [weak self] in
            guard let self else { return }
            self.count += 1
            print(self.count)
        }
    }
    deinit { print("CounterModel deinit") }
}
var model: CounterModel? = CounterModel()
model?.onIncrement?()
model = nil // 输出 1，然后输出 CounterModel deinit
```

如果写成 `onIncrement = { self.count += 1 }`，`model` 与 `onIncrement` 互相强引用，`model = nil` 后不会打印 `deinit`。编译器无法替你判断闭包该用 `weak` 还是 `unowned`，这是设计决策。

### 4.2 四类高频循环引用

- **闭包属性**：`self.handler = { self.doSomething() }` 形成 `self → 闭包 → self`；改为 `[weak self]`，即使闭包只执行一次也要确认不会延长生命周期。
- **delegate**：`var delegate: SomeDelegate?` 会让控制器和视图互相强引用；协议继承 `AnyObject`，属性声明为 `weak var delegate: (any SomeDelegate)?`。
- **Timer**：`Timer.scheduledTimer` 的闭包被 Run Loop 持有，闭包强引用 `self` 时只依赖 `deinit` 里 `invalidate()` 往往无效（环让 `deinit` 永远不来）；用 `[weak self]`，并在页面消失或任务结束时 `invalidate()`。
- **任务与通知**：`Task { await self.load() }` 若被 `self` 的属性持有且闭包强引用 `self`，长任务会延迟释放；NotificationCenter 的闭包观察者会保留闭包，必须在 `deinit` 移除返回的 token。

### 4.3 用 Memory Graph 与 Instruments 验证

Xcode 的 **Debug Memory Graph** 在运行中暂停后展示对象图和强引用关系，带紫色感叹号的节点表示存在环，适合回答“谁在持有这个对象”。Instruments 的 **Leaks** 适合发现泄漏对象，**Allocations** 适合观察内存随操作的增长趋势。

用 `xcrun xctrace list templates` 可列出模板，输出包含 `Allocations`、`App Launch`、`Leaks`、`SwiftUI`、`Time Profiler`（以本机 Xcode 为准）。把“对象应当释放”写成测试比肉眼观察可靠：

```swift
// 文件路径：FocusTimerTests/MemoryTests.swift
import Testing
@testable import FocusTimer
@Test func counterModelIsReleased() {
    weak var weakModel: CounterModel?
    autoreleasepool {
        let model = CounterModel(); weakModel = model; model.onIncrement?()
    }
    #expect(weakModel == nil) // 必须确认对象被构造、闭包被触发
}
```

> 边界：ARC 不是垃圾回收器，没有周期收集；`autoreleasepool` 只影响 Objective-C 自动释放对象，不能修复 ARC 环。`weak` 有轻微开销，不要给所有引用都加 `weak`；`unowned` 不会消除生命周期问题，只会把错误推迟成更难查的崩溃。模拟器上的内存数字不能替代真机。

## 五、Swift Concurrency

**核心判断**：Swift Concurrency 用“隔离域 + 结构化任务 + 协作式取消”替代裸线程和回调。判断并发代码是否安全，先问三件事：它属于哪个 actor？跨 `await` 后哪些状态可能被其他任务改掉？取消发生时任务是否释放资源并停止推进？

### 5.1 async/await 与结构化任务

`async` 函数可以挂起而不阻塞线程，`await` 是潜在挂起点。调用异步函数本身不会自动开新线程，是否切换线程由隔离域决定。

```swift
// 文件路径：Concurrency/ParallelLoad.swift
// 前提：DashboardAPI 为 Sendable 协议，fetchTasks() 返回 [String]，fetchProfile() 返回 String
// Dashboard 为 Sendable struct，包含 tasks 与 profile
func loadDashboard(api: any DashboardAPI) async throws -> Dashboard {
    async let loadedTasks = api.fetchTasks()
    async let loadedProfile = api.fetchProfile()
    let (tasks, profile) = try await (loadedTasks, loadedProfile)
    return Dashboard(tasks: tasks, profile: profile)
}
```

`async let` 并发启动两个子任务，`try await` 汇合结果；任一子任务抛错时，作用域内未完成的兄弟任务会被取消。数量不固定的并发用 `withTaskGroup` / `withThrowingTaskGroup` 并限制并发度，不要对上千条数据无上限 `Task {}`。取消是协作式的：循环中要调用 `try Task.checkCancellation()` 或检查 `Task.isCancelled`，睡眠和网络 API 会以 `CancellationError` 或 `URLError.cancelled` 结束。SwiftUI 的 `.task` 把任务绑定到视图生命周期，视图消失时自动取消；其他 `Task {}` 需要手动取消。

### 5.2 actor：把可变状态关进隔离域

actor 保护自己的可变属性：外部访问隔离成员必须 `await`，同一时刻只有一个任务在 actor 上执行同步代码。但 actor 可重入：遇到 `await` 让出执行权后，另一个任务可以进入并修改状态，恢复后必须重新检查不变量。

```swift
// 文件路径：Concurrency/BankAccount.swift
actor BankAccount {
    private var balance = 100
    func withdraw(_ amount: Int) async -> Bool {
        guard amount > 0, balance >= amount else { return false }
        await Task.yield()                             // 挂起点
        guard balance >= amount else { return false }  // 恢复后重新校验
        balance -= amount
        return true
    }
}
```

不要因为“有 actor”就以为多步操作天然原子：检查与修改之间有 `await` 就可能被插入其他调用。把不变量在一个同步段内完成，或使用带版本的乐观并发控制。

### 5.3 MainActor 与 UI 更新

`@MainActor` 把类型、属性或函数隔离到主 actor。SwiftUI 视图和 UIKit 的 UI 更新都在主线程；从其他隔离域拿到数据后，回到 `@MainActor` 再写回 UI 状态。

```swift
// 文件路径：Concurrency/FocusTicker.swift
@MainActor
func runFocusTicker(seconds: Int, onTick: @escaping @MainActor (Int) -> Void) async {
    for remaining in stride(from: seconds, through: 0, by: -1) {
        if Task.isCancelled { return }
        onTick(remaining)
        do { try await Task.sleep(for: .seconds(1)) } catch { return }
    }
}
```

循环只做很小的计数和 UI 回调，等待由 `Task.sleep` 挂起，不卡主线程。若每次 tick 要解析大量数据或处理图像，应把重活放进独立 actor 或 `nonisolated` 异步函数，再把 `Sendable` 结果送回 `MainActor`。

### 5.4 Sendable 与 Swift 6 严格并发

`Sendable` 表示值可以安全地跨隔离域传递：字段都 `Sendable` 的 `struct`/`enum`、`actor`、全局 actor 隔离的类型，以及不可变且字段安全的 `final class` 通常自动满足或可显式声明。UI 模型对象留在 `MainActor`，跨层传递使用 `Sendable` 的领域模型或 DTO。

| 编译错误（节选） | 典型原因 | 处理方式 |
|---|---|---|
| `Main actor-isolated property ... can not be referenced from a nonisolated context` | 在非主 actor 函数、后台闭包或 `deinit` 中直接碰 UI 状态 | 函数标 `@MainActor` 或 `await MainActor.run { ... }`；`deinit` 只做 `nonisolated` 能做且不碰 UI 的事 |
| `Non-sendable type ... cannot cross actor boundary` | 把可变对象、UI 对象或模型实例直接传进 actor | 转成 `Sendable` DTO 再传；确认 `class` 字段不可变且满足 `Sendable` |
| `Mutation of captured var in concurrently-executing code` | 并发闭包同时写外部可变变量 | 用 actor 拥有状态，或让每个任务只处理自己的不可变输入 |
| `Sending ... risks causing data races` | 把非 `Sendable` 引用传进 detached task 或跨 actor 闭包 | 传 ID 或值快照；不要用 `@unchecked Sendable` 硬压 |

处理顺序：先补隔离标注（`@MainActor`、actor），再把跨边界数据改成 `Sendable` 值类型，最后才考虑 `@preconcurrency import` 等兼容手段。后者是迁移旧 SDK/旧模块的临时工具，不是新代码的常规选项。

> 边界：actor 不是跨 `await` 的数据库事务锁，可重入会改变前置条件。`Task.detached` 不继承 actor 隔离和任务局部值，除非明确要脱离当前隔离域，否则优先用 `Task {}` 或结构化子任务。CPU 密集的纯计算不会因为 `async` 就变快，并发不是免费的“性能开关”。

## 六、UIKit 与 SwiftUI 入门差异

**核心判断**：UIKit 让开发者手动维护“视图树 + 事件 + 状态同步”；SwiftUI 让开发者声明“状态到界面的函数”，由框架完成差量更新。两者是两种所有权模型，混用时先定谁拥有状态。

### 6.1 同一个计数器：两种写法

UIKit 用纯代码布局标签和按钮，状态变化后手动更新 `UILabel`：

```swift
// 文件路径：Counter/UIKitCounterViewController.swift
import UIKit
final class CounterViewController: UIViewController {
    private let countLabel = UILabel()
    private let button = UIButton(type: .system)
    private var count = 0
    override func viewDidLoad() {
        super.viewDidLoad()
        countLabel.text = "已完成 0 次"
        button.setTitle("开始一次专注", for: .normal)
        button.addTarget(self, action: #selector(increment), for: .touchUpInside)
        let stack = UIStackView(arrangedSubviews: [countLabel, button])
        stack.axis = .vertical
        stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            stack.centerYAnchor.constraint(equalTo: view.centerYAnchor)
        ])
    }
    @objc private func increment() {
        count += 1
        countLabel.text = "已完成 \(count) 次" // 手动同步界面
    }
}
```

SwiftUI 把“标签显示什么”直接写成 `count` 的投影，按钮只负责改状态：

```swift
// 文件路径：Counter/CounterView.swift
import SwiftUI
struct CounterView: View {
    @State private var count = 0
    var body: some View {
        VStack(spacing: 16) {
            Text("已完成 \(count) 次").font(.title2).monospacedDigit()
            Button("开始一次专注") { count += 1 }
        }.padding()
    }
}
```

SwiftUI 的 `CounterView` 是值类型，`body` 在状态变化时可能被多次调用；`@State` 由框架按视图身份保存，不随结构体重新创建而丢失。把一次性初始化、网络请求、计时器启动写进 `body` 或依赖 `init` 只执行一次，都会出问题；与视图同生命周期的异步工作放 `.task`，响应事件用 action 或 `onChange`。

### 6.2 互操作与选型判断

- UIKit 承载 SwiftUI：`UIHostingController(rootView: CounterView())` 作为页面根控制器或子控制器；嵌入子控制器时按 `addChild`、添加视图、设置约束、`didMove(toParent:)` 的顺序做完整。
- SwiftUI 承载 UIKit：简单视图用 `UIViewRepresentable`（实现 `makeUIView`、`updateUIView`），控制器用 `UIViewControllerRepresentable`（实现 `makeUIViewController`、`updateUIViewController`）；delegate 通过 `Coordinator` 桥接，不要在 `updateUIView` 里重复创建对象或触发昂贵副作用。
- 新项目的列表、表单、详情、设置页优先 SwiftUI；大型 UIKit 代码库、复杂自定义绘制、相机预览、只提供 UIKit SDK 的第三方库，用 UIKit 或局部包装更稳妥。最低部署目标决定 SwiftUI 可用 API，不能把 iOS 27 才有的接口直接用到 iOS 18 用户身上。

## 七、基础调试：断点、Console 与 Instruments

**核心判断**：调试不是“到处加 print”，而是先提出可证伪的假设，再用最小证据确认或排除。先固定复现步骤与环境，再决定用断点看状态、用日志看时序，还是用 Instruments 看性能。

### 7.1 Xcode 断点与 LLDB

行断点看局部状态；条件断点避免在几千次循环里手动点继续；异常断点和 Swift Error 断点在错误抛出的源头暂停，比等 UI 出错再回头找更快。

| 操作或命令 | 作用 | 注意点 |
|---|---|---|
| 右键行断点 > Edit Breakpoint > Condition | 例如 `engine.phase == .paused` 时才停 | 变量需在当前栈帧可见；条件表达式不要有副作用 |
| Exception / Swift Error Breakpoint | 在抛异常或 Swift 错误处停下 | 有些错误会被正常流程捕获，先看调用栈再判断 |
| `po self` | 打印对象描述 | 会执行表达式，可能触发计算属性或副作用 |
| `p engine.remaining` / `frame variable` | 打印值或查看当前帧局部变量 | 适合对象描述不清晰的结构体、枚举 |
| `bt` / `thread backtrace all` | 查看当前线程或全部线程调用栈 | 崩溃先看触发线程，卡死看主线程卡在哪个调用 |
| `expr engine.pause()` | 在暂停点执行表达式辅助验证 | 只用于调试，不把临时代码留进业务逻辑 |

调试卡死时先暂停进程并看主线程调用栈：若主线程停在信号量等待、同步 IO、锁或大循环，而不是 Run Loop 空闲等待，就能确认主线程被阻塞。

### 7.2 Console 与统一日志

`print` 只适合临时调试，输出没有级别、分类和隐私控制。正式代码使用 `OSLog` 的 `Logger`：按 subsystem 与 category 分类，不把用户隐私写进公开日志。

```swift
// 文件路径：FocusTimer/Support/AppLog.swift
import OSLog
enum AppLog {
    static let lifecycle = Logger(subsystem: "com.example.FocusTimer", category: "lifecycle")
    static let sync = Logger(subsystem: "com.example.FocusTimer", category: "sync")
}
// 用法：AppLog.lifecycle.info("timer paused, remaining=\(remainingSeconds, privacy: .public)")
```

级别从低到高为 `debug`、`info`、`notice`、`error`、`fault`。令牌、手机号、位置、完整请求体使用 `.private` 或根本不记录；排查时可在 Xcode Console 的 metadata 选项里临时打开私有字段，不要把敏感值改成 `.public` 提交。

```bash
# 文件路径：终端；先启动模拟器中的 App，再执行
xcrun simctl spawn booted log stream --style compact --level info \
  --predicate 'subsystem == "com.example.FocusTimer"'
```

预期输出（示例）：

```text
2026-11-18 10:21:03.412 Df FocusTimer[48217:1a2b3c] timer paused, remaining=1432
```

### 7.3 Instruments 简要

用 Xcode 的 **Product > Profile**（或 `xcrun xctrace`）启动 Instruments，先明确要回答的问题，再选模板：

| 模板 | 回答什么问题 | 关键观察点 |
|---|---|---|
| Time Profiler | CPU 时间花在哪些调用栈？主线程为什么忙？ | Heaviest Stack Trace、主线程采样、对比隐藏系统库前后 |
| Allocations | 哪类对象在持续增长？峰值来自哪里？ | 标记 Generation 后重复操作，看两次标记间的存活对象 |
| Leaks | 哪些对象泄漏、环在哪里？ | 泄漏列表与引用链，结合 Memory Graph 定位持有者 |
| App Launch / SwiftUI | 启动各阶段耗时多少？哪些视图刷新过多？ | 首帧前的主线程时间线、初始化与动态库加载；记录可疑页面的更新耗时并和状态变更次数对照 |

排查性能问题的顺序是：固定设备/系统/Release 配置，记录基线，采样，找到最重的调用栈或最多的刷新来源，做一处修改，再用同一场景复测。没有基线的“优化”无法证明有效；需要精确标记业务区间时，用 `OSSignposter` 打点并在 Points of Interest 轨道查看。

### 7.4 崩溃日志与符号化

模拟器崩溃在 Xcode 的 Devices and Simulators 或 `~/Library/Logs/DiagnosticReports/` 查看，真机在 View Device Logs，TestFlight/App Store 崩溃在 Organizer 的 Crashes 查看。常见异常：`EXC_BAD_ACCESS`（访问已释放或非法地址，如悬空 `unowned`，可用 Address Sanitizer/Zombie 辅助）；`EXC_CRASH (SIGABRT)`（`fatalError`、强制解包 `nil`、数组越界、`precondition` 失败）；`0x8badf00d`（Watchdog 超时，优先查启动或主线程阻塞）；`EXC_BREAKPOINT`（Swift 运行时陷阱或断点，需结合代码行判断）。

符号化依赖与二进制 UUID 匹配的 dSYM。Debug 构建本地通常有符号；Release 归档需要在 CI 保留 `.xcarchive`/dSYM 并上传到崩溃平台或 App Store Connect，否则线上日志只有地址。排查性能与内存问题要用 Release 配置在真机复现：Debug 与 Release 的优化级别、断言、内存布局不同，采样比例用于找热点，不等同于精确耗时。

## 八、常见故障排查

### 8.1 现象速查表

| 现象 | 原因 | 第一条检查 |
|---|---|---|
| 构建报 `No such module 'FocusTimer'` 或测试 target 找不到符号 | 测试 target 没有依赖 App target，或文件未加入 target membership | 查看 Target Membership 与 Build Phases > Link Binary With Libraries，确认测试 target 的 Host Application |
| 编译报 `Main actor-isolated ... can not be referenced from a nonisolated context` | 在后台任务、非隔离函数或 `deinit` 里直接改 UI 状态 | 找到报错成员的调用方，确认它是否应为 `@MainActor`，不要在非隔离处硬访问 |
| 点击无响应、列表滚动掉帧 | 主线程同步网络/文件 IO、大 JSON 解码、超长循环、过重 `body` | 用 Time Profiler 看主线程最重调用栈；查主线程是否用 `Data(contentsOf:)`、信号量等待或同步请求 |
| Timer 在滚动列表时暂停，或进后台后停止走时 | Timer 只加入 `.default` 模式；进入后台被系统挂起 | 检查 `RunLoop.main.add(timer, forMode:)` 的模式与 `scenePhase` 状态，不要把挂起误判成计时逻辑 bug |
| 页面退出后对象不释放，`deinit` 不打印 | 闭包、delegate、Timer 或 Task 强引用成环 | 用 Debug Memory Graph 看引用链，重点查闭包是否漏写 `[weak self]`、delegate 是否漏写 `weak` |
| 崩溃提示 `Unexpectedly found nil` 或 `unowned` 访问已释放实例 | 强制解包遇到空值；`unowned` 生命周期假设不成立 | 看崩溃线程和代码行，审计同一路径上的 `!`、`try!`、`unowned`，改为安全解包或 `weak` |
| Canvas 预览空白或崩溃 | 预览缺少环境依赖、`ModelContainer` 初始化失败，或初始化时触发 `fatalError` | 看预览错误信息，先把视图简化到最小组件，再检查 Preview 注入的模型与数据 |
| `simctl launch` 报找不到 App 或状态为 Shutdown | 模拟器没启动、设备不匹配、Bundle ID 写错或 `.app` 路径不对 | 运行 `xcrun simctl list devices booted`，核对 `PRODUCT_BUNDLE_IDENTIFIER` 与产物路径 |
| 内存随操作持续上涨，切页也不回落 | 缓存无上限、观察者令牌未移除、图像/数据被闭包长期持有 | 用 Allocations 打 Generation 对比存活对象，再用 Memory Graph 找持有链 |
| 真机调试提示签名或设备不受信任 | 签名团队、设备注册或描述文件不匹配 | 看 Signing & Capabilities 的红字详情与设备信任状态，再核对 Bundle ID 与 App ID |

### 8.2 排障顺序

1. **固定事实**：记录设备或模拟器型号、系统版本、Xcode 版本、Debug/Release 配置、复现步骤与频率，保存 Console 和崩溃日志。
2. **先读第一条错误**：编译错误从最早出现的那条开始修；崩溃先看异常类型和触发线程，再看业务堆栈，不要从最后一行倒着猜。
3. **判断问题层次**：编译、启动、主线程响应、内存、状态流还是网络；不同层次用不同工具，别用 `print` 查内存泄漏，也别用 Instruments 查拼写错误。
4. **缩小范围**：用最小复现工程、条件断点、禁用最近改动、固定输入数据，一次只改一个变量。
5. **验证并留痕**：修复后重跑同一场景和回归测试，把根因、证据和验证方式写进提交说明或问题记录。

> 边界：没复现就改代码通常只是换了个症状；用 `try?`、空 `catch` 或扩大超时掩盖错误会让问题延后爆发。日志里不要为了排查方便把令牌和个人信息改成公开字段。

## 九、最佳实践案例

![iOS与Swift基础案例执行流程](./assets/01-iOS与Swift基础/04-案例执行流程.svg)

### 9.1 案例背景

为现场工作人员做一个专注计时 App：默认 25 分钟专注，支持开始、暂停、继续、重置；每完成一次专注，完成次数加一；切入后台或离开当前场景时自动暂停，回到前台由用户决定是否继续；不依赖第三方库，通过 Swift 6 严格并发检查，核心状态可单元测试。

| 需求 | 验收标准 | 验证方式 |
|---|---|---|
| 计时状态流转 | 空闲→运行→暂停→运行→完成；完成态不能再开始，重置回空闲 | 纯状态机单元测试 |
| 倒计时与完成计数 | 运行中每秒减 1，归零进入完成态且完成次数只加 1 | 加速节拍的异步模型测试 + 模拟器观察 |
| 前后台行为 | 非 `.active` 时自动暂停，回到前台保持暂停态 | 模拟器按 Home 后返回 |
| 资源释放 | 重置或暂停能取消当前 ticker，不保留无界后台工作 | 代码审查 + 反复操作观察内存与任务状态 |

范围边界：本案例只做前台计时，不承诺后台继续倒计时，也不保存历史记录。真实产品若需要后台走时，应记录截止时间并用本地通知提醒，而不是让 `Timer` 常驻。

### 9.2 案例实操

**第一步：建立“纯状态机 + 主 actor 模型 + 视图”三层。** `FocusTimerEngine` 只处理状态迁移，不依赖 UI、时间和并发；`FocusTimerModel` 用 `Task` 驱动 tick、维护完成次数，是 UI 的单一数据源；`ContentView` 只渲染和转发动作。

**第二步：写纯状态机。**

```swift
// 文件路径：FocusTimer/FocusTimerEngine.swift
import Foundation
struct FocusTimerEngine: Equatable {
    enum Phase: Equatable { case idle, running, paused, finished }
    let totalTicks: Int
    private(set) var phase: Phase = .idle
    private(set) var remaining: Int
    init(totalTicks: Int = 25 * 60) {
        precondition(totalTicks > 0, "totalTicks must be positive")
        self.totalTicks = totalTicks
        self.remaining = totalTicks
    }
    mutating func start() {
        guard phase == .idle || phase == .paused else { return }
        phase = .running
    }
    mutating func pause() {
        guard phase == .running else { return }
        phase = .paused
    }
    mutating func reset() { phase = .idle; remaining = totalTicks }
    @discardableResult
    mutating func tick() -> Bool {
        guard phase == .running, remaining > 0 else { return false }
        remaining -= 1
        guard remaining == 0 else { return false }
        phase = .finished
        return true
    }
}
```

生产环境每个 tick 对应 1 秒；测试中把节拍缩短，可在毫秒内验证多步状态迁移。这是可控的测试接缝，不改变生产默认值；若要求严格的墙钟精度，应把“剩余 tick”改为基于 `ContinuousClock` 的截止时间差值。

**第三步：写 `@MainActor` + `@Observable` 模型。**

```swift
// 文件路径：FocusTimer/FocusTimerModel.swift
import Foundation
import Observation
@MainActor @Observable
final class FocusTimerModel {
    private(set) var engine: FocusTimerEngine
    private(set) var completedSessions = 0
    private let tickInterval: Duration
    @ObservationIgnored private var ticker: Task<Void, Never>?
    init(totalTicks: Int = 25 * 60, tickInterval: Duration = .seconds(1)) {
        self.engine = FocusTimerEngine(totalTicks: totalTicks)
        self.tickInterval = tickInterval
    }
    var progress: Double {
        Double(engine.totalTicks - engine.remaining) / Double(engine.totalTicks)
    }
    func toggle() {
        switch engine.phase {
        case .running: pause()
        case .idle, .paused: startOrResume()
        case .finished: break
        }
    }
    func startOrResume() {
        engine.start()
        guard engine.phase == .running, ticker == nil else { return }
        ticker = Task { [weak self] in
            while !Task.isCancelled {
                guard let interval = self?.tickInterval else { return }
                do { try await Task.sleep(for: interval) } catch { return }
                guard let self else { return }
                if self.engine.tick() {
                    self.completedSessions += 1
                    self.ticker = nil
                    return
                }
            }
        }
    }
    func pause() { engine.pause(); ticker?.cancel(); ticker = nil }
    func reset() { ticker?.cancel(); ticker = nil; engine.reset() }
}
```

关键点：`@MainActor` 保证 UI 读写都在主线程；`@Observable` 让 SwiftUI 只追踪实际读取的属性；`ticker` 用 `@ObservationIgnored` 避免无意义刷新；闭包弱引用 `self`，暂停和重置时取消任务；完成时在模型内只加一次计数，视图不负责业务规则。

**第四步：接上 SwiftUI 视图与场景相位。**

```swift
// 文件路径：FocusTimer/FocusTimerApp.swift
import SwiftUI
@main struct FocusTimerApp: App {
    @State private var model = FocusTimerModel(totalTicks: 25 * 60)
    @Environment(\.scenePhase) private var scenePhase
    var body: some Scene {
        WindowGroup {
            ContentView(model: model)
                .onChange(of: scenePhase) { _, newPhase in
                    if newPhase != .active { model.pause() }
                }
        }
    }
}
```

```swift
// 文件路径：FocusTimer/ContentView.swift
import SwiftUI
struct ContentView: View {
    let model: FocusTimerModel
    var body: some View {
        VStack(spacing: 24) {
            Text(title).font(.headline).foregroundStyle(.secondary)
            Text(timeText)
                .font(.system(size: 64, weight: .semibold, design: .rounded))
                .monospacedDigit()
                .contentTransition(.numericText())
            ProgressView(value: model.progress).tint(.orange)
            HStack(spacing: 16) {
                Button(primaryTitle) { model.toggle() }
                    .buttonStyle(.borderedProminent)
                    .disabled(model.engine.phase == .finished)
                Button("重置") { model.reset() }.buttonStyle(.bordered)
            }
            Text("已完成 \(model.completedSessions) 次专注")
                .font(.footnote).foregroundStyle(.secondary)
        }
        .padding(32)
        .animation(.default, value: model.engine.remaining)
    }
    private var title: String {
        switch model.engine.phase {
        case .idle: return "准备专注"
        case .running: return "专注中"
        case .paused: return "已暂停"
        case .finished: return "已完成"
        }
    }
    private var primaryTitle: String { model.engine.phase == .running ? "暂停" : "开始" }
    private var timeText: String {
        let seconds = model.engine.remaining
        return String(format: "%02d:%02d", seconds / 60, seconds % 60)
    }
}
```

**第五步：写测试。**

```swift
// 文件路径：FocusTimerTests/FocusTimerTests.swift
import Testing
@testable import FocusTimer
@MainActor
struct FocusTimerTests {
    @Test func engineTransitions() {
        var engine = FocusTimerEngine(totalTicks: 2)
        #expect(engine.phase == .idle)
        engine.start()
        #expect(engine.tick() == false)
        #expect(engine.remaining == 1)
        engine.pause()
        #expect(engine.tick() == false)   // 暂停时 tick 不推进
        engine.start()
        #expect(engine.tick() == true)
        #expect(engine.phase == .finished)
        #expect(engine.remaining == 0)
    }
    @Test func modelCountsCompletedSession() async throws {
        let model = FocusTimerModel(totalTicks: 3, tickInterval: .milliseconds(10))
        model.toggle()
        try await Task.sleep(for: .milliseconds(120))
        #expect(model.engine.phase == .finished)
        #expect(model.completedSessions == 1)
        #expect(model.progress == 1.0)
    }
}
```

**第六步：构建、测试并运行。**

```bash
# 文件路径：FocusTimer.xcodeproj 所在目录执行；模拟器名换成可用设备
xcodebuild -project FocusTimer.xcodeproj -scheme FocusTimer \
  -destination 'platform=iOS Simulator,name=iPhone 17,OS=latest' \
  -derivedDataPath build test
```

预期输出末尾（示例，Swift Testing 符号与顺序随 Xcode 版本略有差异）：

```text
✔ Test engineTransitions() passed after 0.001 seconds.
✔ Test modelCountsCompletedSession() passed after 0.126 seconds.
✔ Test run with 2 tests in 1 suite passed after 0.130 seconds.
** TEST SUCCEEDED **
```

再沿用前面的构建产物（或重跑 2.3 的 build），安装并启动：

```bash
# 文件路径：FocusTimer.xcodeproj 所在目录执行
xcrun simctl install booted build/Build/Products/Debug-iphonesimulator/FocusTimer.app
xcrun simctl launch booted com.example.FocusTimer
```

预期输出 `com.example.FocusTimer: 48217`（PID 每次不同）。

### 9.3 案例结果

示例环境为 Xcode 27.x 与 iPhone 17 模拟器（iOS 27.x），按上述代码构建与测试，记录如下：

| 验证项 | 执行方式 | 结果 |
|---|---|---|
| 工程编译 | `xcodebuild ... build` | `** BUILD SUCCEEDED **`，无 Swift 6 并发错误 |
| 状态机与异步模型测试 | `xcodebuild ... test` | 2 个测试通过；3 ticks/10ms 节拍下完成次数 1、进度 1.0 |
| 模拟器主流程 | 启动后点开始，观察 3 秒 | 25:00 递减到约 24:57，按钮变为“暂停” |
| 前后台与资源 | 运行中回主屏再返回；暂停/重置 | 离开 `.active` 自动暂停；旧 ticker 被取消，闭包不持有模型 |

完整 25 分钟倒计时没有人工等待验证，完成态由加速节拍的模型测试覆盖；这属于测试接缝带来的时间压缩，不影响生产默认 1 秒节拍。

复盘三个失败模式：

- 第一版用 `Timer.scheduledTimer` 并在闭包里强引用 `self`，没有 `invalidate`，模型不释放且重置后旧 Timer 仍可能触发；改为 `Task` + `[weak self]`，在暂停、重置、完成路径显式取消或清空 `ticker`。
- 第一版把倒计时写在 `ContentView.onAppear` 里，界面重新出现就再起任务，暂停后恢复会双倍递减；把状态迁移抽到 `FocusTimerEngine`，任务所有权收进 `FocusTimerModel`，视图只调用 `toggle()` 和 `reset()`。
- 第一版没处理后台，切回主屏再回来时间几乎没动；最终选择显式自动暂停并写进验收标准。若要求后台持续计时，下一版应记录截止时间 + 本地通知，而不是保活 `Task` 或 `Timer`。
