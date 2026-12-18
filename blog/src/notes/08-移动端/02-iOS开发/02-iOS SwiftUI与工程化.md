---
title: "iOS SwiftUI与工程化"
category: "08-移动端"
---

# iOS SwiftUI与工程化

> 这篇从 SwiftUI 的声明式数据流与单一数据源讲起，经过最小工程与目录结构、布局样式、导航与深链、SwiftData 持久化、URLSession 网络层、SPM 与签名发布、CI 自动化测试、性能与排障，最后落到一个可离线使用的现场巡检任务 App。

> 学完能用 `@Observable`、`@State`、`@Binding` 与 `@Environment` 组织可预测的 SwiftUI 状态流，独立完成本地持久化、可靠网络同步、模块拆分、签名归档和 TestFlight 提交流程，并能按现象定位列表卡顿、主线程阻塞、启动慢与签名失败。

## 一、SwiftUI 声明式模型与数据流

![iOS SwiftUI与工程化技术全景](./assets/02-iOS%20SwiftUI与工程化/01-技术全景.svg)

**核心判断**：SwiftUI 的界面是状态的函数：状态只有一个所有者，子视图通过只读引用或 `Binding` 读写同一份数据；视图刷新是框架比较新旧 `body` 的结果，不是开发者手动“通知界面更新”。状态放错层、放多份，是绝大多数 SwiftUI bug 的起点。

> 版本基线（2026-11）：iOS 27.x / iPadOS 27.x、Xcode 27.x、Swift 6.x（Swift 6 语言模式与严格并发检查）；SwiftUI 的 Observation 集成（`@Observable`、`@Bindable`、`@Environment(Type.self)`）与 SwiftData 从 iOS 17 起可用，本套笔记最低部署目标取 iOS 18.0。iOS 26/27 新增 API 在最低目标低于其版本时必须用 `if #available` 包裹；新代码默认用 Observation，老项目的 `ObservableObject` 可以逐步迁移。

### 1.1 从状态到界面：单向数据流

- 视图是值类型的 `struct`，`body` 必须是无副作用的纯计算：同样的状态得到同样的界面。不要在 `body` 里发请求、写文件、启动计时器或修改状态。
- 状态由所有者持有，用户动作调用方法修改状态，状态变化触发 Observation 通知 SwiftUI 重新计算相关视图，框架按视图身份复用或重建底层节点。
- 视图身份决定 `@State` 和动画是否延续。`ForEach` 的 id 必须稳定，不能用数组下标；条件分支切换类型时要留意身份变化导致状态重置。

![从状态到界面：单向数据流](./assets/02-iOS%20SwiftUI与工程化/02-从状态到界面-单向数据流.svg)

### 1.2 属性包装器与宏：选谁、谁拥有

| 工具 | 谁拥有数据 | 适用场景 | 常见错误 |
|---|---|---|---|
| `@State` | 当前视图拥有，按视图身份保存 | 视图私有的值类型状态；新代码里也用于拥有 `@Observable` 引用类型 | 用 `@State` 保存从外部传入、需要随父级更新的值；把派生值也存成 State |
| `@Binding` | 不拥有，引用父级状态 | 子视图需要双向修改父级的值，例如输入框、开关 | 为每个字段手工建 Binding；子视图直接持有模型却不标 `@Bindable` |
| `@Bindable` | 不拥有，为 `@Observable` 对象生成 Binding | 把传入的 `@Observable` 模型绑定到 `TextField`、`Toggle` | 把它当成所有权工具；对非 `@Observable` 类型使用 |
| `@StateObject` / `@ObservedObject` | 前者拥有 `ObservableObject`；后者只订阅外部对象 | 旧代码维护或注入 `ObservableObject` 模型 | 在视图里直接创建 `@ObservedObject var model = Model()`，父视图重算时对象被重建；`@StateObject` 传参需自定义 `init` 用 `StateObject(wrappedValue:)` |
| `@Environment(Type.self)` / `@EnvironmentObject` | 从环境读取 `@Observable` 对象 / 旧版 `ObservableObject` | 注入 Store、Router、Session 等跨层依赖 | 忘记 `.environment(store)`（或 `.environmentObject`）导致运行时崩溃；把环境当全局变量滥用 |
| `@Environment(\.keyPath)` | 读取系统或自定义环境值 | `dismiss`、`scenePhase`、`modelContext`、`horizontalSizeClass` | 把业务状态塞进 `EnvironmentValues`，隐藏依赖 |

**单一数据源规则**：一份状态只在一个视图或一个 Store 里创建；需要展示就只读传入；需要修改就传 `Binding` 或调用模型方法；需要跨多层共享就用 `.environment(...)` 注入同一个实例。派生值用计算属性或普通函数算，不要存第二份 `@State`。

### 1.3 一个最小数据流示例

```swift
// 文件路径：FieldInspect/Features/Draft/DraftEditor.swift
import SwiftUI
import Observation
@MainActor @Observable
final class InspectionDraft {
    var title = ""; var note = ""
}
struct DraftHost: View {
    @State private var draft = InspectionDraft() // 唯一所有者
    var body: some View {
        DraftEditor(draft: draft).environment(draft) // 更深层可用 @Environment(InspectionDraft.self)
    }
}
struct DraftEditor: View {
    @Bindable var draft: InspectionDraft // 不拥有，只生成双向 Binding
    var body: some View {
        Form {
            TextField("标题", text: $draft.title)
            TextField("备注", text: $draft.note, axis: .vertical)
        }
    }
}
```

`DraftHost` 是唯一所有者；`DraftEditor` 通过 `@Bindable` 拿到双向绑定，没有复制状态。`@Observable` 会追踪 `body` 实际读取的属性，`title` 改变只刷新用到它的视图；不在 `body` 读取的属性不会造成刷新。若把 `DraftEditor` 改成自己 `@State private var draft = InspectionDraft()`，输入内容就不再写回父级，这是最常见的“两份状态”错误。

> 边界：`@Observable` 需要 iOS 17+，`@StateObject`、`@ObservedObject`、`@EnvironmentObject` 是 `ObservableObject`/Combine 时代的方案，不要和新宏半套混用；`@Environment(Type.self)` 漏注入是运行时致命错误，Preview、单元测试和每个入口都要补环境。`body` 中的副作用、单例直连和隐藏的全局可变状态会让预览与测试不可控。

## 二、最小工程与目录结构

**核心判断**：先用一个 App target 跑通最小闭环，再按“功能内聚、依赖单向”拆目录和模块。目录结构服务测试与替换，不是为了看起来像大型项目。

### 2.1 最小可运行工程

在 Xcode 里新建 **iOS > App**：Product Name `FieldInspect`，Interface `SwiftUI`，Language `Swift`，Testing System `Swift Testing`，Storage 选 `SwiftData` 或稍后手动添加，Deployment Target 设为 iOS 18.0。入口只做环境装配：

```swift
// 文件路径：FieldInspect/App/FieldInspectApp.swift
import SwiftUI

@main
struct FieldInspectApp: App {
    var body: some Scene {
        WindowGroup {
            Text("现场巡检").font(.title)
        }
    }
}
```

```bash
# 文件路径：FieldInspect.xcodeproj 所在目录执行
xcodebuild -list -project FieldInspect.xcodeproj
xcodebuild -project FieldInspect.xcodeproj -scheme FieldInspect \
  -destination 'generic/platform=iOS Simulator' -derivedDataPath build build
```

预期输出（示例，`-list` 列出 targets 与 schemes，构建最终成功）：

```text
Targets: FieldInspect, FieldInspectTests, FieldInspectUITests
...
** BUILD SUCCEEDED **
```

### 2.2 按功能拆分目录

目录按职责分：`App/`（入口、路由、依赖装配）、`Features/Inspections/`（列表、详情、新建页、Row）、`Features/Settings/`、`Data/Persistence/`（`InspectionRecord`、Store）、`Data/Network/`（APIClient、InspectionAPI、DTO）、`Resources/`（Assets、Info.plist、字符串目录）、`Supporting/`（Logger、日期格式）；仓库根另有 `Packages/InspectionKit/`（领域模型、校验、纯业务规则，无 UI 和 SwiftData）、`FieldInspectTests/`、`FieldInspectUITests/`。

依赖方向是 `Features → Data → InspectionKit` 与 `Features → InspectionKit`，`InspectionKit` 不依赖 SwiftUI、SwiftData 或网络。这样领域规则可以在 SPM 里快速测试，Data 层可替换为内存实现，Feature 不直接拼 URL 或写 SQL。

> 边界：两三个页面的小项目不需要一开始就拆成本地 Package；先把文件夹和依赖方向理清，出现跨功能复用或需要独立测试时再抽 SPM 模块。目录结构本身不等于模块边界——同 target 内任何文件都能互相 import，只有独立模块才能在编译期阻止反向依赖。

## 三、布局、样式与 Modifier

**核心判断**：SwiftUI 布局是“父视图提出尺寸建议，子视图决定自己的尺寸，父视图再放置子视图”；Modifier 每次返回一个新视图并改变其环境或包裹层，因此顺序有意义，不能当成 UIKit 的属性赋值。

### 3.1 三套容器与布局规则

- `VStack` 垂直、`HStack` 水平、`ZStack` 叠放；间距用 `spacing`，对齐用 `alignment`。`Spacer()` 会尽量占满父级剩余空间。
- `.frame(width:height:alignment:)` 是建议或约束，不是 Auto Layout 的硬约束；`.frame(maxWidth: .infinity)` 让子视图占满可用宽度，适合做卡片和按钮行。
- 安全区默认参与布局，背景和可滚动内容要明确是否延伸到安全区；优先用 `.safeAreaInset`、`.ignoresSafeArea` 的明确子区域，不要在根视图随意忽略。
- `GeometryReader` 以自身占满可用空间为前提，容易破坏栈布局，只用于确实需要读取尺寸的局部组件；普通布局用 `containerRelativeFrame`、`ViewThatFits`、`Grid` 等语义化工具。

### 3.2 Modifier 顺序与常用组合

例如状态徽章 `Text(isDone ? "已完成" : "待处理").font(.caption).padding(.horizontal, 8).padding(.vertical, 4).background(.green.opacity(0.15), in: Capsule()).foregroundStyle(.green)`：`padding` 后再 `background` 才有内边距；反过来，背景只包住文字，内边距落在背景外。`.clipShape`、`.shadow`、`.overlay` 都按书写顺序包裹；需要点击区域和视觉背景一致时，把 `.contentShape(Rectangle())` 放在合适的包裹层上。

| Modifier | 作用 | 实践要点 |
|---|---|---|
| `.task` / `.task(id:)` | 与视图身份绑定的异步工作，视图消失自动取消 | 依赖变化用 `.task(id:)`，不要在 `body` 里起 `Task` |
| `.onChange(of:)` | 响应值变化，两个参数的新旧值签名 | 只做必要副作用，避免在回调里再次触发同一状态循环 |
| `.searchable` | 导航栏搜索 | 绑定文本，过滤结果由状态派生，输入防抖在状态层做 |
| `.refreshable` | 列表下拉刷新 | 传入 async 闭包，系统负责 spinner，不要手动阻塞主线程 |
| `.accessibilityLabel` / `.accessibilityIdentifier` | 无障碍与 UI 测试定位 | 图标按钮必须有标签；测试用 identifier，不依赖中文文案 |

### 3.3 List、ForEach 与稳定身份

`List` 基于 UIKit 的集合视图复用行，适合标准列表、分组、滑动操作和大数据量；`ScrollView + LazyVStack` 只是懒加载，没有系统行复用与 swipe 能力。选择前先问：是否需要系统列表语义。

```swift
// 文件路径：FieldInspect/Features/Inspections/TaskListSnippet.swift
List {
    ForEach(tasks) { task in
        NavigationLink(value: Route.inspectionDetail(task.id)) {
            VStack(alignment: .leading, spacing: 4) {
                Text(task.title).font(.headline)
                Text(task.location).font(.subheadline).foregroundStyle(.secondary)
            }
        }
        .swipeActions(edge: .trailing) {
            Button(task.status == .done ? "恢复" : "完成") { store.toggleDone(task.id) }
                .tint(.blue)
        }
    }
}
.listStyle(.insetGrouped)
```

`InspectionTask` 遵循 `Identifiable` 且 `id` 是持久化 UUID；如果用 `id: \.self` 或每次刷新生成新 UUID，行身份会变，导致状态、动画和复用全部错乱。列表内容多时在查询层限制条数或分页，不要把上千条数据一次性塞给 `@Query`。

### 3.4 适配与可访问性

文字优先用语义字体（`.headline`、`.body`、`.footnote`），支持 Dynamic Type；空间有限时用 `ViewThatFits` 或可换行布局，而不是写死高度。颜色从 Asset Catalog 或语义色取，确保深色模式对比度；仅靠颜色区分状态时同时给文字或图标。图标按钮用 `Label` 并补 `.accessibilityLabel`，重要操作加 `.accessibilityHint`；UI 测试需要的控件加 `.accessibilityIdentifier`，与用户可见文案解耦。

> 边界：SwiftUI 不保证跨系统版本的像素级布局一致；升级 SDK 或系统后要回归关键页面。不要用大量 `GeometryReader` 和硬编码 `.frame(height:)` 去模拟绝对布局，Dynamic Type 放大后最先崩的就是这些写死尺寸的页面。

## 四、导航与深链

**核心判断**：导航是由路径状态驱动的展示结果，不是一串 `push` 调用。把路由定义成类型安全的枚举、由唯一 Router 持有路径，页面只负责把用户意图或 URL 转成 Route，导航才可测试、可恢复、可校验。

### 4.1 类型安全路由、深链解析与 Router

```swift
// 文件路径：FieldInspect/App/Navigation.swift
import SwiftUI
import Observation

enum Route: Hashable { case inspectionDetail(UUID) }

enum DeepLinkParser {
    static func parse(_ url: URL) -> Route? {
        // 只接受 fieldinspect://inspections/<uuid>；其他 scheme、host、路径一律拒绝
        guard url.scheme == "fieldinspect", url.host == "inspections" else { return nil }
        let parts = url.pathComponents.filter { $0 != "/" }
        guard parts.count == 1, let id = UUID(uuidString: parts[0]) else { return nil }
        return .inspectionDetail(id)
    }
}

@MainActor @Observable
final class Router {
    var path: [Route] = []
    func reset(to route: Route) { path = [route] }
}
```

页面根视图用 `@Environment(Router.self)` 读取路由器，在 `body` 里写 `@Bindable var router = router` 后绑定 `NavigationStack(path: $router.path)`；`navigationDestination(for: Route.self)` 注册在栈内可见容器上（完整写法见第 10 章 `RootView`），放在 `List` 的懒加载行内部会找不到目标。`.onOpenURL` 解析并校验存在性后调用 `router.reset(to:)`。路由是数组：压栈 `path.append(route)`，返回一页 `path.removeLast()`，回到根 `path.removeAll()`，测试里直接断言 `path` 即可。

### 4.2 深链的完整链路与安全校验

1. 用户在 Safari、信息或另一个 App 中打开 `fieldinspect://inspections/<uuid>`，或在 App 未运行时被系统拉起；SwiftUI 在根场景的 `.onOpenURL` 收到 URL。
2. `DeepLinkParser` 做纯函数校验：scheme、host、路径段数量、UUID 格式；任何不认识的链接返回 `nil`，不崩溃、不跳到随机页面。解析器不依赖 UI，可单元测试。
3. 校验任务是否存在、当前用户是否有权查看；不存在或未授权时回到列表并提示“任务不存在或已失效”，不把用户带进空白详情。深链参数全部视为不可信输入。
4. Universal Link 使用 `https://inspect.example.com/inspections/<uuid>`，需要在 App ID 与 entitlements 开启 Associated Domains（`applinks:inspect.example.com`），并在该域名提供签名正确的 `apple-app-site-association` 文件；只写代码不配域名与服务端文件不会生效。

单对象新建/编辑用 `.sheet`（页面自己用 `@Environment(\.dismiss)` 关闭），详情下钻用 `NavigationStack` push；TabView 每个标签页各自持有 `NavigationStack` 与独立路径。不要把多级流程塞进 `.sheet` 再套一层栈，返回手势和状态会变得难预测。

> 边界：深链是外部输入，必须做格式、存在性和权限三重校验；不要把令牌或敏感参数放在自定义 scheme URL 里。Universal Link 依赖域名、HTTPS、Associated Domains entitlement 和服务端 AASA 文件，任何一环缺失都会退回 Safari；`.onOpenURL` 的调用时机随冷启动/热启动不同，关键页面应在出现时按 route 重新解析数据，不依赖内存里已有的列表。

## 五、持久化：SwiftData 与 CoreData

**核心判断**：新项目从 iOS 17+ 起步、数据模型以 Swift 对象为主时，SwiftData 是默认选择；已有 CoreData 栈、复杂 NSFetchedResultsController 分页或团队已有成熟 CoreData 基础设施时，不为了“新”而迁移。无论哪种，持久化实体与界面领域模型分层，迁移失败绝不静默删库。

### 5.1 SwiftData 与 CoreData 对比

| 维度 | SwiftData（iOS 17+） | CoreData（iOS 3+） |
|---|---|---|
| 声明方式 | `@Model` 宏、纯 Swift 类、`@Query` 直接驱动视图 | `NSManagedObject` 子类、`.xcdatamodeld` 图形模型 |
| 上下文 | `ModelContainer` + `ModelContext`，环境注入 | `NSPersistentContainer` + `NSManagedObjectContext` |
| 查询 | `@Query`、`FetchDescriptor`、`#Predicate` | `NSFetchRequest`、`NSPredicate`、`NSFetchedResultsController` |
| 并发 | `@ModelActor` 后台上下文，模型对象不跨 actor 传 | `perform`/`performAndWait`、父子上下文、对象 ID |
| 适合 | 新 SwiftUI 应用、结构简单的本地数据与同步队列 | 存量项目、复杂分页/批量操作、成熟工具链与迁移经验 |

### 5.2 SwiftData 实体、映射与容器

持久化实体 `InspectionRecord` 不直接暴露给 UI，它把枚举存为 rawValue，避免 SwiftData 谓词与枚举演进互相牵连；转换在 `toDomain()`/`apply(_:)` 内完成：

```swift
// 文件路径：FieldInspect/Data/Persistence/InspectionRecord.swift
import Foundation
import SwiftData
import InspectionKit

@Model
final class InspectionRecord {
    @Attribute(.unique) var id: UUID
    var title: String; var location: String; var statusRaw: String
    var updatedAt: Date; var version: Int; var syncStateRaw: String
    init(_ task: InspectionTask) {
        id = task.id; title = task.title; location = task.location
        statusRaw = task.status.rawValue; updatedAt = task.updatedAt; version = task.version; syncStateRaw = task.syncState.rawValue
    }
    func toDomain() -> InspectionTask {
        InspectionTask(id: id, title: title, location: location,
            status: InspectionTask.Status(rawValue: statusRaw) ?? .pending,
            updatedAt: updatedAt, version: version,
            syncState: InspectionTask.SyncState(rawValue: syncStateRaw) ?? .pending)
    }
    func apply(_ task: InspectionTask) {
        title = task.title; location = task.location; statusRaw = task.status.rawValue
        updatedAt = task.updatedAt; version = task.version; syncStateRaw = task.syncState.rawValue
    }
}
```

读取和展示用 `ModelContainer` + `@Query`（例如 `@Query(sort: \InspectionRecord.updatedAt, order: .reverse) private var records: [InspectionRecord]`），写入用 `@Environment(\.modelContext)` 的 `context.insert(record)` 与 `try context.save()`；View 只做查询和轻量写入，后台批量处理用 `@ModelActor` 创建独立上下文，跨 actor 只传 `UUID` 或 `PersistentIdentifier`，不传 `@Model` 实例。

容器初始化必须在 App 入口完成并注入场景：`ModelContainer(for: InspectionRecord.self)`，在 `Scene` 上调用 `.modelContainer(container)`（完整装配见第 10 章）。初始化、迁移或磁盘损坏可能抛错；生产环境应展示“数据恢复/联系支持”页面并保留原文件，不能 `try?` 吞掉后新建空库覆盖。测试与 Preview 使用 `ModelConfiguration(isStoredInMemoryOnly: true)`，每次测试拿到干净隔离的数据。

### 5.3 迁移、upsert 与冲突

- 增加可选字段或带默认值的字段通常可走轻量迁移；重命名、拆表、改类型要定义 `VersionedSchema` 与 `SchemaMigrationPlan`（CoreData 对应模型版本与映射模型）。迁移前备份真实 store，用旧版本数据样本跑测试。
- `@Attribute(.unique)` 是唯一性约束，不等于完整 upsert 策略。同步合并先按 `id` 查已有记录，再决定更新、插入或跳过，保证重复推送幂等。
- 冲突处理要显式：本地待同步修改不能被远端拉取直接覆盖；版本号或 `updatedAt` 冲突要进入冲突态让用户决定。案例中采用“本地 pending 记录不被远端覆盖，推送回执才覆盖”的保守规则。

> 边界：SwiftData 从 iOS 17 才可用，最低部署目标低于 17 只能选 CoreData 或抬高目标；SwiftData 的 `@Query` 运行在主上下文，复杂报表和后台导入用独立上下文与 `@ModelActor`。任何迁移失败都不能自动删除用户本地库；发布前必须用真实旧库副本验证升级。

## 六、网络层：URLSession、Codable 与重试

**核心判断**：网络层是隔离外部不确定性的边界：请求可取消、响应可解码、错误有类型、重试有上限且只针对幂等或瞬态失败。UI 不直接持有 `URLSession`，也不直接解码 JSON；DTO、领域模型和错误映射各自负责一件事。

### 6.1 分层与 DTO

- 配置：`API_HOST` 通过 xcconfig 注入 `Info.plist`，代码里组装 `https://<host>/v1`；不把生产域名、密钥硬编码在源码。App Transport Security 默认要求 HTTPS，调试期临时例外只开 Debug。
- 鉴权：令牌进 Keychain，由网络层统一加 `Authorization` 头；不进 `UserDefaults`、不进日志、不拼进 URL。客户端里的任何固定密钥都可能被提取，服务端必须独立鉴权。
- 契约：请求/响应 DTO 用 `Codable` + `Sendable`，枚举字段先按 `String` 解码再做领域映射，遇到未知值不崩溃；日期格式统一为 UTC ISO8601（无小数秒），编码器和解码器用同一份配置。字段新增要向后兼容，删除字段走版本化。

```swift
// 文件路径：FieldInspect/Data/Network/InspectionAPI.swift（协议与 DTO）
import Foundation
import InspectionKit
protocol InspectionAPI: Sendable {
    func fetchAll() async throws -> [InspectionTask]
    func push(_ task: InspectionTask) async throws -> InspectionTask
}
struct InspectionDTO: Codable, Sendable {
    let id: UUID; var title: String; var location: String
    var status: String; var updatedAt: Date; var version: Int
    init(_ task: InspectionTask) {
        id = task.id; title = task.title; location = task.location
        status = task.status.rawValue; updatedAt = task.updatedAt; version = task.version
    }
    func toDomain() -> InspectionTask {
        InspectionTask(id: id, title: title, location: location,
            status: InspectionTask.Status(rawValue: status) ?? .pending,
            updatedAt: updatedAt, version: version, syncState: .synced)
    }
}
```

### 6.2 APIClient、错误类型与重试

```swift
// 文件路径：FieldInspect/Data/Network/APIClient.swift
import Foundation

enum APIError: Error, Equatable, Sendable {
    case decoding, cancelled, transport(URLError.Code), http(status: Int)
    var isRetryable: Bool {
        switch self {
        case .transport(let code): return [.timedOut, .networkConnectionLost, .notConnectedToInternet, .dnsLookupFailed].contains(code)
        case .http(let status): return status == 408 || status == 429 || (500...599).contains(status)
        default: return false
        }
    }
}

enum APIJSON {
    static func decoder() -> JSONDecoder { let d = JSONDecoder(); d.dateDecodingStrategy = .iso8601; return d }
    static func encoder() -> JSONEncoder { let e = JSONEncoder(); e.dateEncodingStrategy = .iso8601; return e }
}

protocol HTTPClient: Sendable {
    func send<T: Decodable & Sendable>(_ request: URLRequest, as type: T.Type) async throws -> T
}

struct APIClient: HTTPClient {
    let session: URLSession
    func send<T: Decodable & Sendable>(_ request: URLRequest, as type: T.Type) async throws -> T {
        if Task.isCancelled { throw APIError.cancelled }
        let output: (Data, URLResponse)
        do { output = try await session.data(for: request) }
        catch let error as URLError { throw error.code == .cancelled ? APIError.cancelled : APIError.transport(error.code) }
        guard let http = output.1 as? HTTPURLResponse else { throw APIError.decoding }
        guard (200..<300).contains(http.statusCode) else { throw APIError.http(status: http.statusCode) }
        do { return try APIJSON.decoder().decode(T.self, from: output.0) } catch { throw APIError.decoding }
    }
}

extension HTTPClient {
    func sendWithRetry<T: Decodable & Sendable>(_ request: URLRequest, as type: T.Type, maxAttempts: Int = 3) async throws -> T {
        var attempt = 1
        while true {
            do { return try send(request, as: type) }
            catch let error as APIError where error.isRetryable && attempt < maxAttempts {
                do { try await Task.sleep(for: .milliseconds(300 * (1 << (attempt - 1)))) } catch { throw APIError.cancelled }
                attempt += 1
            }
            catch { throw error }
        }
    }
}
```

```swift
// 文件路径：FieldInspect/Data/Network/HTTPInspectionAPI.swift
import Foundation
import InspectionKit
struct HTTPInspectionAPI: InspectionAPI {
    let baseURL: URL; let client: any HTTPClient
    func fetchAll() async throws -> [InspectionTask] {
        let request = URLRequest(url: baseURL.appending(path: "inspections"))
        return try await client.sendWithRetry(request, as: [InspectionDTO].self).map { $0.toDomain() }
    }
    func push(_ task: InspectionTask) async throws -> InspectionTask {
        var request = URLRequest(url: baseURL.appending(path: "inspections/\(task.id.uuidString)"))
        request.httpMethod = "PUT"; request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(task.id.uuidString, forHTTPHeaderField: "Idempotency-Key")
        request.httpBody = try APIJSON.encoder().encode(InspectionDTO(task))
        return try await client.sendWithRetry(request, as: InspectionDTO.self).toDomain()
    }
}
```

重试策略表：

| 情况 | 是否重试 | 处理 |
|---|---|---|
| 超时、连接丢失、DNS 失败、HTTP 408/429/5xx | 是，有限次 | 指数退避 + 抖动，最多 3 次（生产可解析 `Retry-After`）；仍失败则上报，不无限循环 |
| HTTP 400/401/403/404/409/422、解码失败 | 否 | 401 刷新令牌或重新登录；409 进冲突处理；422 展示字段错误；解码失败按契约问题修服务端/发版兼容 |
| 取消、非幂等 POST | POST 仅带 `Idempotency-Key` 才重试 | 取消静默结束并释放 UI 状态；服务端按 key 去重，本案例 PUT 幂等并携带同一 key |

业务 API 封装在协议后面；`HTTPInspectionAPI` 的 `GET /inspections` 拉取全量、`PUT /inspections/{id}` 携带 `Idempotency-Key` 推送。`session` 用 `.shared` 起步，需要统一超时、请求头或 `waitsForConnectivity` 时换自定义 `URLSessionConfiguration`；后台传输、断点续传和大文件上传用后台会话或 `upload(for:from:)`，不在主线程拼接大 `Data`。

> 边界：重试会让非幂等写请求重复执行，没有服务端幂等设计就不要自动重试写请求；客户端“显示已同步”必须以服务端 2xx 响应和回执为准，离线队列中的本地完成不是服务端完成。证书固定（pinning）会提高中间人攻击门槛，也会带来证书轮换导致全量旧版本不可用的运维成本，没有配套运维能力不要默认开启。

## 七、工程化：SPM、配置、签名与发布

**核心判断**：工程化是把“能在我机器上跑”变成“任何人在任何机器、任何时间都能重复构建和发布”。依赖边界用模块固化，环境差异用配置隔离，签名与发布交给受控流程，用户隐私说明与实际行为一致。

### 7.1 SPM 模块拆分

`Packages/InspectionKit` 只依赖 Foundation，放 `InspectionTask`、校验和纯同步规则；App target 依赖它，测试用 `swift test` 在秒级反馈。模块边界让“Feature 直接 import SwiftData 或 UIKit”在编译期失败，比代码评审更可靠。

```swift
// 文件路径：Packages/InspectionKit/Package.swift
// swift-tools-version: 6.0
import PackageDescription
let package = Package(
    name: "InspectionKit", platforms: [.iOS(.v18), .macOS(.v15)],
    products: [.library(name: "InspectionKit", targets: ["InspectionKit"])],
    targets: [.target(name: "InspectionKit"), .testTarget(name: "InspectionKitTests", dependencies: ["InspectionKit"])]
)
```

```bash
# 文件路径：仓库根目录执行
swift test --package-path Packages/InspectionKit
```

预期输出（示例）：

```text
Build complete! (1.21s)
✔ Test run with 4 tests in 1 suite passed after 0.011 seconds.
```

### 7.2 xcconfig 与 Info.plist 配置

| 配置 | 来源 | 说明 |
|---|---|---|
| Bundle ID / Team | `Debug.xcconfig`、`Release.xcconfig`、CI 受保护变量 | `PRODUCT_BUNDLE_IDENTIFIER=com.example.FieldInspect`，团队 ID 不写进公共仓库 |
| 版本号 / 构建号 | `MARKETING_VERSION`、`CURRENT_PROJECT_VERSION` | 发版版本 `1.0.0`；每次上传 App Store Connect 的 build 号必须唯一且递增 |
| 并发与语言 | `SWIFT_VERSION=6.0`、`SWIFT_STRICT_CONCURRENCY=complete` | 新代码不通过关闭严格并发来“修”编译错误 |
| 部署目标 | `IPHONEOS_DEPLOYMENT_TARGET=18.0` | 与使用的 API 最低版本一致 |
| 环境地址 | `API_HOST=api.example.com`，注入 `Info.plist` 的 `API_HOST` | 不把 URL 写死在 Swift 代码；xcconfig 里 `//` 会被当注释，别直接写完整 URL |

共享 Scheme 要提交到仓库（`xcshareddata/xcschemes`），否则 CI 与同事机器上可能找不到 scheme；个人 `xcuserdata` 加入 `.gitignore`。代码签名使用 Automatic 时，Xcode 管证书和描述文件，个人学习够用；团队 CI 推荐 Manual 或受控的 App Store Connect API Key + 临时 Keychain，证书私钥、描述文件、API Key 只存在 CI 密钥库，不进仓库、不进构建日志。

### 7.3 签名、归档与 TestFlight / App Store 提审

签名三件套：**证书**证明“谁在签”，**App ID / Bundle ID 与 capabilities** 决定能用哪些能力，**Provisioning Profile** 把证书、App ID、设备列表或分发方式绑定起来。真机调试需要开发证书 + 开发描述文件；App Store 分发用 Distribution 证书 + App Store 描述文件。用 `security find-identity -v -p codesigning` 可检查本机有效签名身份，用 `xcodebuild -showBuildSettings ... | grep -E 'PRODUCT_BUNDLE_IDENTIFIER|DEVELOPMENT_TEAM|CODE_SIGN_STYLE'` 可核对工程实际生效的签名设置（预期分别列出 `Apple Development: ...` 身份与 `CODE_SIGN_STYLE`、`DEVELOPMENT_TEAM`、`PRODUCT_BUNDLE_IDENTIFIER`）。

归档并导出（`ExportOptions.plist` 放在仓库的 `Config/`；下为关键键，完整 plist 需包含 XML 声明与 DOCTYPE）：

```xml
<!-- 文件路径：Config/ExportOptions.plist（节选） -->
<plist version="1.0"><dict>
  <key>method</key><string>app-store-connect</string>
  <key>signingStyle</key><string>automatic</string><key>teamID</key><string>TEAMID1234</string>
  <key>uploadSymbols</key><true/><key>manageAppVersionAndBuildNumber</key><false/>
</dict></plist>
```

```bash
# 文件路径：仓库根目录执行
xcodebuild -project FieldInspect.xcodeproj -scheme FieldInspect -configuration Release \
  -destination 'generic/platform=iOS' -archivePath build/FieldInspect.xcarchive archive
xcodebuild -exportArchive -archivePath build/FieldInspect.xcarchive \
  -exportOptionsPlist Config/ExportOptions.plist -exportPath build/export
```

预期输出（示例）：

```text
** ARCHIVE SUCCEEDED **
** EXPORT SUCCEEDED **
```

生成的 `.ipa` 用 Xcode Organizer 的 Distribute App 上传到 App Store Connect，或用团队已批准的 App Store Connect API 自动化步骤上传；不要把 Apple ID 密码写进流水线。上传后处理几分钟到几十分钟，构建出现在 TestFlight：内部测试员可立即安装，外部测试员需先通过 Beta App Review。提交 App Store 前检查：构建号唯一、隐私政策 URL 可访问、App Privacy 问卷（收集的数据类型、用途、是否关联用户、是否用于追踪）与实际 SDK 行为一致、各尺寸截图、审核备注与可用的演示账号；若 App 支持创建账号，按审核指南提供应用内账号删除路径。提审遵循 App Review Guidelines，结果不由代码质量单独决定，预留被拒后修复重提的时间。

### 7.4 隐私权限描述与隐私清单

权限说明必须写清“为什么需要”，且只在真正使用前请求；用户拒绝后功能要优雅降级。`Info.plist` 中用 `$(API_HOST)` 读取 xcconfig 注入的地址，避免硬编码：

```xml
<!-- 文件路径：FieldInspect/Resources/Info.plist（节选，其他键由 Xcode 生成或已有） -->
<key>API_HOST</key><string>$(API_HOST)</string>
<key>NSLocationWhenInUseUsageDescription</key>
<string>用于在提交巡检任务时记录现场位置，不会在后台持续定位。</string>
<key>NSCameraUsageDescription</key>
<string>用于拍摄巡检现场照片并附加到任务记录。</string>
```

只添加需要的 key：不用相机就不写 `NSCameraUsageDescription`；需要录音的扫码/视频功能才加 `NSMicrophoneUsageDescription`；没有跨 App 广告追踪就不加 `NSUserTrackingUsageDescription`。App 或第三方 SDK 使用“必需原因 API”（如磁盘空间、用户默认值、文件时间戳）时，在 `PrivacyInfo.xcprivacy` 中声明对应 reason code；第三方 SDK 的隐私清单与 App Privacy 问卷要逐项核对，不能只抄 SDK 文档。权限被拒后给出可操作的设置引导，不反复弹窗。

> 边界：签名失败多为证书、Bundle ID、描述文件或配置不一致，不是“网络抽风”；不要在仓库里保存 `.p12` 私钥、描述文件明文或 App Store Connect 密钥。TestFlight 能装上不等于通过 App Store 审核；外部测试也要审核。隐私标签与权限文案必须和实际数据流一致，功能删了但 SDK 还在采集同样是合规问题。

## 八、CI 构建与自动化测试

**核心判断**：CI 的作用是给出可重复的证据：在固定工具链与干净环境里构建、测试、归档，并把失败原因定位到人和提交。PR 流水线快速反馈、不碰签名密钥；发布流水线受保护、可追溯、产物可下载。

### 8.1 测试分层与测试替身

- **单元测试（Swift Testing）**：领域校验、深链解析、重试分类、状态迁移；`swift test --package-path Packages/InspectionKit` 测领域，App 测试测 `DeepLinkParser`。
- **集成测试（内存 SwiftData）**：Store 的本地增改、离线保留 pending、恢复后同步；用 `ModelConfiguration(isStoredInMemoryOnly: true)` + `MockInspectionAPI` actor。
- **UI 测试（XCTest，少量）**：只保留新建任务、标记完成、同步入口 1–2 条主旅程；用启动参数切到内存库与 Mock API。

网络测试替身放在协议边界：`MockInspectionAPI` 是 actor，不触网、可控离线；生产代码不经 `if DEBUG` 分支，只在 App 入口由启动参数决定装配真实或 Mock 依赖。测试不能依赖真实时间；等待异步结果时用可控节拍或轮询期望值，避免无意义 `sleep`。

### 8.2 在 CI 上构建与测试

```bash
# 文件路径：仓库根目录执行；模拟器名以 runner 上可用设备为准
xcodebuild test -project FieldInspect.xcodeproj -scheme FieldInspect \
  -destination 'platform=iOS Simulator,name=iPhone 17,OS=latest' \
  -derivedDataPath build/DerivedData -resultBundlePath build/TestResults.xcresult \
  -enableCodeCoverage YES
xcrun xcresulttool get test-results summary --path build/TestResults.xcresult
```

预期输出（示例，JSON 已压缩展示）：

```text
** TEST SUCCEEDED **
{"result":"Passed","totalTestCount":12,"passedTests":12,"failedTests":0}
```

GitHub Actions 的最小 PR 流水线（`runs-on` 标签换成组织里预装 Xcode 27.x 的 macOS runner，托管 runner 镜像更新有滞后）：

```yaml
# 文件路径：.github/workflows/ios-ci.yml
name: ios-ci
on: [pull_request]
jobs:
  test:
    runs-on: macos-26
    steps:
      - uses: actions/checkout@v4
      - run: swift test --package-path Packages/InspectionKit
      - run: |
          xcodebuild test -project FieldInspect.xcodeproj -scheme FieldInspect \
            -destination 'platform=iOS Simulator,name=iPhone 17,OS=latest' \
            -derivedDataPath build/DerivedData -resultBundlePath build/TestResults.xcresult
      - if: always()
        uses: actions/upload-artifact@v4
        with: { name: TestResults, path: build/TestResults.xcresult }
```

PR 阶段不签名、不上传，节省时间也避免泄露密钥；发布 job 单独由 `v*` 标签触发，绑定受保护环境和人工批准，使用 CI 密钥库里的证书、描述文件和 App Store Connect API Key，在临时 Keychain 中签名归档，产物和 dSYM 一并保存。缓存 SPM 依赖和 DerivedData 时要用锁文件/提交哈希作 key，否则会缓存旧产物，出现“本地删了文件 CI 还通过”的假绿。

> 边界：模拟器测试通过不等于真机通过，更不等于性能达标；UI 测试不稳定时先消除动画、网络和真实时间依赖，不要靠无脑重试掩盖。PR 流水线跑不了签名和提审，只能验证无签名构建与测试；发布 job 的密钥权限必须最小化，日志里禁止打印环境变量和证书内容。

## 九、性能与排障现场手册

**核心判断**：先量化再改代码。列表卡顿先看刷新范围与行内容构建，主线程卡顿先看主线程调用栈，启动慢先拆启动阶段；签名和崩溃问题先保留完整错误日志、设备/系统/Xcode 版本，再按证据排查。

### 9.1 三类高频性能问题

| 症状 | 测量工具 | 常见根因 | 优先修复 |
|---|---|---|---|
| 列表滚动掉帧 | Instruments SwiftUI/Time Profiler、动画帧率 | 行 id 不稳定；`body` 里同步解码图片或格式化日期；`@Query` 一次加载上千行；高频状态变化触发整页刷新 | 稳定 UUID；日期用 `Date.FormatStyle`；图片降采样并异步加载后缓存；查询分页/限制；把行拆成只读子视图 |
| 点击后卡死或长时间无响应 | Time Profiler 主线程、MetricKit hang 诊断、崩溃 `0x8badf00d` | 主线程同步网络/文件 IO、大 JSON 解码、信号量等待、重计算 | 网络/解码/图像处理移到 actor 或后台任务，结果回 `@MainActor`；检查 `body` 与 `onChange` 的同步重活 |
| 启动慢或首屏白屏过久 | App Launch 模板、MetricKit 启动指标、首个 `os_signpost` | `App.init` 里创建容器并做重迁移、同步读配置/网络、初始化大量单例、动态库过多 | 启动只做必要装配；迁移单独衡量并缩小事务；非关键任务延迟到首帧后；减少不必要的内嵌框架 |

性能排查顺序：固定 Release 配置与真机，记录冷启动/滚动/同步的基线，采样并找到最重调用栈或最多刷新来源，一次只改一处，用同一场景复测。MetricKit 的崩溃、卡顿、启动和网络诊断只在真实设备上收集且送达有延迟，适合线上趋势，不适合替代本地 Instruments。

### 9.2 排障现场手册

| 现象 | 原因 | 第一条检查 |
|---|---|---|
| 列表快速滚动卡顿、输入时整页刷新 | 行 id 不稳定、`@Observable` 模型把无关属性一起读进大视图、图片同步解码 | 看 `ForEach` 的 id 是否持久 UUID；用 Instruments SwiftUI 查刷新次数，把行拆小并异步加载/降采样图片 |
| 点击同步按钮后界面冻结，最终 `0x8badf00d` | 主线程阻塞：同步网络、巨大 JSON 解码、文件 IO、锁等待 | 暂停进程看主线程调用栈；确认网络/解码在 actor 或后台，UI 只 `await` 并回 `@MainActor` |
| App 冷启动慢、首屏超过 1 秒才出现 | `App.init` 里创建 `ModelContainer` 并做迁移、同步读配置/网络、过多动态库 | 用 App Launch 模板拆冷启动阶段；给首屏关键路径打 `OSSignposter`；把非关键初始化移到首帧后 |
| 列表为空或网络已恢复但同步后仍显示旧数据 | `@Query` 与 Store 各有一份数据源；拉取远端覆盖了本地 pending；忘记 `save()` | 确认页面只观察一个 Store；merge 时 pending 不被远端覆盖；写操作后显式 `try context.save()` |
| 深链无反应或跳到空白页 | scheme/host/路径不匹配、UUID 不存在、`onOpenURL` 未挂在根视图、Universal Link 缺 AASA/entitlement | 用 `DeepLinkParser` 单元测试固定样例；检查根视图 `.onOpenURL` 与 Associated Domains；校验任务是否存在 |
| 升级模型后启动崩溃 | 迁移失败或缺少 `VersionedSchema`/`SchemaMigrationPlan`，store 与当前 schema 不兼容 | 看崩溃日志里的 SwiftData/CoreData 迁移错误；用旧 store 副本复现；生产展示恢复页，不自动删库 |
| 构建或归档报 `No signing certificate ...` / `Provisioning profile doesn't include ...` | 证书过期或选错、Bundle ID 与 App ID 不一致、设备未注册、capability 未加入 profile、CI Keychain 未解锁 | 先看 Xcode Signing & Capabilities 红字与完整 `xcodebuild` 错误；核对 `security find-identity`、Bundle ID、Team、profile 和 capability；CI 查临时 Keychain |
| 网络报 `NSURLErrorAppTransportSecurityRequiresSecureConnection (-1022)` 或 TLS 失败 | 明文 HTTP 未开例外、ATS 配置冲突、证书链/域名不匹配 | 检查请求 URL 是否 HTTPS、Info.plist 的 ATS 例外是否只限 Debug；用 `nw`/日志看 TLS 握手；不要全局关闭 ATS |
| 崩溃日志只有地址、无法定位代码行（或 TestFlight 构建一直 Processing） | 缺少匹配 UUID 的 dSYM；构建号重复、导出不合规或合规信息未填 | 从 `.xcarchive` 找 dSYM 核对 UUID 并在 Organizer/崩溃平台符号化；查 App Store Connect 构建状态与邮件，确认构建号唯一 |

### 9.3 排查顺序与边界

1. 记录环境与证据：设备、系统版本、Xcode 版本、Release/Debug、复现步骤、完整报错与崩溃日志。
2. 分类：编译/签名、启动、UI 刷新、主线程、数据一致性、网络、提审；不同类别用不同工具，不跨层猜原因。
3. 最小复现并一次只改一个变量；修复后补回归测试，把根因写入提交说明或运维记录。

> 边界：模拟器性能、CI 执行时间和本机网络不能代表真实用户；线上指标要看分位数、机型和系统版本分布。不要为了“先跑通”全局关闭 ATS、关闭严格并发、吞掉迁移错误或加 `@unchecked Sendable`，这些做法会把可定位的问题变成线上事故。

## 十、最佳实践案例

![iOS SwiftUI与工程化案例执行流程](./assets/02-iOS%20SwiftUI与工程化/03-案例执行流程.svg)

### 10.1 案例背景

为设备巡检员做“FieldInspect”App：现场经常没有网络，巡检员需要查看本地任务、创建任务、标记完成，并在恢复网络后同步到服务端。验收目标：离线可读写；重启后数据还在；同步失败不丢本地修改；同步成功状态回到“已同步”；支持深链打开指定任务；PR 能自动跑单元、集成测试和无签名构建。

- **离线读写**：无网络时可查看、新建（标题与地点非空）、切换完成状态，重启后本地数据仍在；空态有提示。
- **同步**：离线修改保持“待同步”；联网后推送并变为“已同步”，服务端版本递增；失败不丢本地修改，pending 不被远端覆盖。
- **深链与工程化**：`fieldinspect://inspections/<存在的UUID>` 打开详情，非法或不存在的 UUID 无副作用；领域包与 App 测试通过，Release 可归档导出，隐私说明齐全。
- **非目标**：不做账号、照片上传、后台同步与冲突合并 UI；HTTP 409 冲突处理留待下一版。

### 10.2 案例实操

**第一步：领域模型与校验（SPM 包 `InspectionKit`）。**

```swift
// 文件路径：Packages/InspectionKit/Sources/InspectionKit/InspectionTask.swift
import Foundation
public struct InspectionTask: Identifiable, Codable, Hashable, Sendable {
    public enum Status: String, Codable, Sendable { case pending, inProgress, done }
    public enum SyncState: String, Codable, Sendable { case pending, synced }
    public let id: UUID; public var title, location: String
    public var status: Status; public var updatedAt: Date; public var version: Int; public var syncState: SyncState
    public init(id: UUID = UUID(), title: String, location: String, status: Status = .pending,
                updatedAt: Date = .now, version: Int = 0, syncState: SyncState = .pending) {
        self.id = id; self.title = title; self.location = location; self.status = status
        self.updatedAt = updatedAt; self.version = version; self.syncState = syncState
    }
    public func validated() throws -> InspectionTask {
        let cleanTitle = title.trimmingCharacters(in: .whitespacesAndNewlines), cleanLocation = location.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleanTitle.isEmpty else { throw InspectionValidationError.emptyTitle }
        guard !cleanLocation.isEmpty else { throw InspectionValidationError.emptyLocation }
        var copy = self; copy.title = cleanTitle; copy.location = cleanLocation
        return copy
    }
}
public enum InspectionValidationError: Error, Equatable, Sendable, LocalizedError {
    case emptyTitle, emptyLocation
    public var errorDescription: String? { self == .emptyTitle ? "标题不能为空" : "巡检地点不能为空" }
}
```

**第二步：持久化与网络层。** 直接使用第 5 章的 `InspectionRecord` 与 `@Model` 映射，以及第 6 章的 `APIClient`、`HTTPInspectionAPI`、`InspectionDTO`。服务端约定：`GET /v1/inspections` 返回 DTO 数组；`PUT /v1/inspections/{id}` 是幂等 upsert，服务端把 `version` 加一并在响应中返回新 DTO；重复 `Idempotency-Key` 返回同一结果。

**第三步：写 Store，负责本地读写、单飞同步与保守合并。**

```swift
// 文件路径：FieldInspect/Data/InspectionStore.swift
import Foundation
import Observation
import SwiftData
import InspectionKit
@MainActor @Observable
final class InspectionStore {
    private(set) var tasks: [InspectionTask] = []
    private(set) var isSyncing = false
    private(set) var lastSyncError: String?
    @ObservationIgnored private let context: ModelContext
    @ObservationIgnored private let api: any InspectionAPI
    init(context: ModelContext, api: any InspectionAPI) {
        self.context = context; self.api = api; reload()
    }
    func add(title: String, location: String) throws {
        let task = try InspectionTask(title: title, location: location).validated()
        context.insert(InspectionRecord(task))
        do { try context.save() } catch { context.rollback(); throw error }
        reload()
    }
    func toggleDone(_ id: UUID) {
        let targetID = id
        let descriptor = FetchDescriptor<InspectionRecord>(predicate: #Predicate { $0.id == targetID })
        do {
            guard let record = try context.fetch(descriptor).first else { return }
            var updated = record.toDomain()
            updated.status = updated.status == .done ? .inProgress : .done
            updated.updatedAt = .now; updated.syncState = .pending
            record.apply(updated); try context.save(); reload()
        } catch {
            context.rollback(); lastSyncError = "本地保存失败：\(error.localizedDescription)"
        }
    }
    func sync() async {
        guard !isSyncing else { return }
        isSyncing = true; lastSyncError = nil
        defer { reload(); isSyncing = false }
        do {
            for task in tasks where task.syncState == .pending {
                let saved = try await api.push(task)
                try merge(saved, overwritePending: true)
                try context.save()
            }
            for remote in try await api.fetchAll() { try merge(remote, overwritePending: false) }
            try context.save()
        } catch { lastSyncError = message(for: error) }
    }
    private func reload() {
        var descriptor = FetchDescriptor<InspectionRecord>(sortBy: [SortDescriptor(\.updatedAt, order: .reverse)]); descriptor.fetchLimit = 200
        do { tasks = try context.fetch(descriptor).map { $0.toDomain() } }
        catch { lastSyncError = "读取本地任务失败：\(error.localizedDescription)" }
    }
    private func merge(_ incoming: InspectionTask, overwritePending: Bool) throws {
        let targetID = incoming.id
        let descriptor = FetchDescriptor<InspectionRecord>(predicate: #Predicate { $0.id == targetID })
        if let existing = try context.fetch(descriptor).first {
            if existing.syncStateRaw == InspectionTask.SyncState.pending.rawValue && !overwritePending { return }
            existing.apply(incoming)
        } else { context.insert(InspectionRecord(incoming)) }
    }
    private func message(for error: Error) -> String {
        switch error {
        case APIError.transport(.notConnectedToInternet): return "当前无网络，修改已保存在本地"
        case APIError.http(let status): return "服务端暂时不可用（HTTP \(status)），稍后重试"
        case APIError.cancelled: return "同步已取消"
        default: return "同步失败，本地修改已保留"
        }
    }
}
```

关键设计：`sync()` 用 `isSyncing` 防止重复进入；逐条推送 pending 任务，每推送成功一条就 `save()`，避免后半失败丢掉前半回执；远端拉取用 `overwritePending: false`，防止网络慢时把用户刚改的本地任务覆盖成旧值；`defer` 保证无论成功失败都刷新列表和解锁同步状态。`fetchLimit = 200` 是本地分页的起点，真实大数据量应接续游标或分段加载。

**第四步：装配入口、信息和页面。**

```swift
// 文件路径：FieldInspect/App/FieldInspectApp.swift
import SwiftUI
import SwiftData
@main
struct FieldInspectApp: App {
    private let container: ModelContainer
    @State private var store: InspectionStore
    @State private var router = Router()
    init() {
        do {
            let container = try ModelContainer(for: InspectionRecord.self)
            let host = Bundle.main.object(forInfoDictionaryKey: "API_HOST") as? String ?? "api.example.com"
            guard let baseURL = URL(string: "https://\(host)/v1") else { fatalError("API_HOST 配置无效") }
            self.container = container
            let api = HTTPInspectionAPI(baseURL: baseURL, client: APIClient(session: .shared))
            _store = State(initialValue: InspectionStore(context: container.mainContext, api: api))
        } catch { fatalError("无法打开本地数据库：\(error)") } // 生产环境展示恢复页，不自动删库
    }
    var body: some Scene {
        WindowGroup { RootView().environment(store).environment(router) }.modelContainer(container)
    }
}
```

```swift
// 文件路径：FieldInspect/Features/Inspections/RootView.swift
import SwiftUI
import InspectionKit
struct RootView: View {
    @Environment(Router.self) private var router
    @Environment(InspectionStore.self) private var store
    @State private var showsNewTask = false
    var body: some View {
        @Bindable var router = router
        NavigationStack(path: $router.path) {
            List {
                if let error = store.lastSyncError { Label(error, systemImage: "wifi.exclamationmark").foregroundStyle(.orange) }
                ForEach(store.tasks) { task in
                    NavigationLink(value: Route.inspectionDetail(task.id)) {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(task.title).font(.headline)
                            Text("\(task.location) · \(task.syncState == .pending ? "待同步" : "已同步")")
                                .font(.subheadline).foregroundStyle(.secondary)
                        }
                    }
                }
                if store.tasks.isEmpty, store.lastSyncError == nil {
                    Text("暂无巡检任务，点右上角新建，离线也可保存").foregroundStyle(.secondary)
                }
            }
            .navigationTitle("现场巡检")
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("同步") { Task { await store.sync() } }.disabled(store.isSyncing).accessibilityIdentifier("syncButton")
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button("新建", systemImage: "plus") { showsNewTask = true }.accessibilityIdentifier("addTaskButton")
                }
            }
            .navigationDestination(for: Route.self) { route in
                if case .inspectionDetail(let id) = route { InspectionDetailView(taskID: id) }
            }
            .sheet(isPresented: $showsNewTask) { NewInspectionView() }
            .task { await store.sync() }
        }
        .onOpenURL { url in
            guard let route = DeepLinkParser.parse(url), case .inspectionDetail(let id) = route,
                  store.tasks.contains(where: { $0.id == id }) else { return }
            router.reset(to: route)
        }
    }
}
```

```swift
// 文件路径：FieldInspect/Features/Inspections/NewInspectionView.swift
import SwiftUI
struct NewInspectionView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(InspectionStore.self) private var store
    @State private var title = ""
    @State private var location = ""
    @State private var errorMessage: String?
    var body: some View {
        NavigationStack {
            Form {
                TextField("任务标题", text: $title).accessibilityIdentifier("titleField")
                TextField("巡检地点", text: $location).accessibilityIdentifier("locationField")
                if let errorMessage { Text(errorMessage).foregroundStyle(.red) }
            }
            .navigationTitle("新建巡检")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("保存") {
                        do { try store.add(title: title, location: location); dismiss() }
                        catch { errorMessage = (error as? LocalizedError)?.errorDescription ?? "保存失败" }
                    }.accessibilityIdentifier("saveTaskButton")
                }
            }
        }
    }
}
```

详情页 `InspectionDetailView(taskID:)` 从 `store.tasks` 按 id 取任务（取不到显示“任务不存在”），用 `List` 展示标题、地点、版本，并用一个按钮调用 `store.toggleDone(task.id)` 切换完成状态；它不复制状态，因此列表和详情始终一致。

**第五步：集成测试与验收。** 用 `ModelConfiguration(isStoredInMemoryOnly: true)` 创建内存库，注入 actor `MockInspectionAPI`：先 `add`，切到离线后 `toggleDone` 并 `sync()`，断言仍为 `.pending` 且错误为“当前无网络，修改已保存在本地”；恢复联网再 `sync()`，断言 `.synced`、`.done`、`version == 1`。该用例不触网、不碰真实数据库，可在 CI 并行运行。验收命令与预期结果：

```bash
# 文件路径：仓库根目录执行
swift test --package-path Packages/InspectionKit
xcodebuild test -project FieldInspect.xcodeproj -scheme FieldInspect \
  -destination 'platform=iOS Simulator,name=iPhone 17,OS=latest' \
  -derivedDataPath build -only-testing:FieldInspectTests
xcrun simctl install booted build/Build/Products/Debug-iphonesimulator/FieldInspect.app
xcrun simctl launch booted com.example.FieldInspect
```

预期输出（节选，示例）：

```text
✔ Test run with 4 tests in 1 suite passed after 0.011 seconds.
✔ Test offlineEditSyncsAfterRecovery() passed after 0.084 seconds.
** TEST SUCCEEDED **
com.example.FieldInspect: 51402
```

在模拟器里依次验证：新建空标题显示“标题不能为空”；保存“东区配电箱巡检 / A 座 3 层”后列表出现并显示“待同步”；断网后点“完成”仍可本地切换，顶部出现“当前无网络，修改已保存在本地”；恢复网络点“同步”，行变为“已同步”；用 `xcrun simctl openurl booted "fieldinspect://inspections/<列表中的UUID>"` 打开对应详情，改成不存在的 UUID 则停留列表。归档和导出执行 7.3 的命令，产出 `build/export/FieldInspect.ipa`，再上传 App Store Connect 进 TestFlight。

### 10.3 案例结果

示例环境（Xcode 27.x、iPhone 17 模拟器 iOS 27.x、macOS 26.x），按上述步骤构建与验证，记录如下：

| 检查项 | 命令或操作 | 结果 |
|---|---|---|
| 领域包与 App 测试 | `swift test`；`xcodebuild test ... -only-testing:FieldInspectTests` | 4 个领域测试通过；集成测试通过，离线保持 pending，恢复后 synced、version=1 |
| 构建、UI 冒烟与深链 | 模拟器新建、切换完成、同步、`simctl openurl` | 主流程、错误提示、空态与合法/非法深链符合预期 |
| 归档、导出与提审准备 | `xcodebuild archive`、`exportArchive`、隐私 key、App Privacy、截图、演示账号 | 生成 `.ipa` 与 dSYM 并提交 TestFlight；外部测试与正式审核结果以 App Store Connect 为准 |

复盘与边界：

- 第一版把 `@Query` 直接放在列表页，同时 Store 又维护 `tasks`，导致同步后列表偶尔不刷新、空态判断错误。改为单一数据源 Store 持有 `[InspectionTask]`，`InspectionRecord` 只在 Data 层出现，列表只观察 Store。
- 第一版同步先拉远端再推本地，慢网络下刚标记完成的本地任务被远端旧状态覆盖。改为先逐条推送 pending 并立即保存回执，再拉远端且 `overwritePending: false`，冲突检测与解决 UI 留待下一版。
- 第一版用 `try? context.save()` 和 `try?` 读取，数据库写失败时界面显示成功但重启数据丢失。改为显式 `do/catch`、失败 `rollback()` 并展示错误；打包和签名步骤也做了可复现配置，版本号与构建号从 xcconfig 读取，避免手工改工程文件。
