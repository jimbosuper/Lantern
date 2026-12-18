---
title: "Flutter与Dart"
category: "08-移动端"
---

# Flutter与Dart

> 这篇从 Flutter 的编译与渲染模型（Dart VM/AOT、Impeller/Skia、Widget/Element/RenderObject 三棵树）讲起，经过环境与最小工程、Dart 语言、Widget 与布局、Riverpod 状态管理、go_router 路由、Dio 与本地存储、MethodChannel 平台通道，最后落到构建签名发布、性能排障和一个双端巡检 App 的落地案例。

> 学完能独立创建并运行 Flutter 3.50 双端工程，用 Dart 3.14 写出空安全、异步清晰、重计算不卡 UI 的代码，用 Riverpod 与 go_router 组织状态和路由，完成 Android/iOS 签名发布，并按现象定位卡顿、白屏、构建失败与包体过大。

## 一、Flutter 的编译与渲染模型

![Flutter与Dart技术全景](./assets/01-Flutter与Dart/01-技术全景.svg)

**核心判断**：Flutter 不依赖平台原生控件，而是自己把 Dart 代码编译成本地指令、由 Impeller 直接向 GPU 提交绘制；你写的 Widget 只是一份不可变配置，运行时真正的工作对象是 Element 与 RenderObject 三棵树。理解这一点，卡顿、白屏和“为什么重建没生效”才有统一的解释。

> 版本基线（2026-11）：Flutter 3.50.x（3.50.0 于 2026-11-11 发布）配套 Dart 3.14.x；iOS 端 Impeller 是唯一渲染引擎，Android API 29+ 默认启用 Impeller、低版本回退 Skia。新工程默认 AGP 9.3.1、Gradle 9.5.0、Kotlin 2.4.20、Java 17、compileSdk/targetSdk 36、minSdk 24；iOS 侧配套 Xcode 27 / iOS 27 SDK，新工程逐步使用 Swift Package Manager 取代 CocoaPods。

### 1.1 Dart VM、AOT 与构建产物

Flutter 在移动端有三种编译模式：debug 用 Dart VM 的 JIT 执行内核快照，支持热重载；profile 与 release 用 AOT 把 Dart 预编译成 ARM64 机器码，启动快且没有 JIT 预热。Android release 的 Dart 代码最终是 `libapp.so`，iOS 是 `App.framework` 中的 AOT 产物，它们和 Flutter 资源一起打进 APK/AAB 或 IPA。

| 模式 | Dart 执行方式 | 渲染引擎 | 典型用途 | 注意 |
|---|---|---|---|---|
| debug | JIT（Dart VM） | Impeller（Android 低版本 Skia） | 开发、热重载、断点 | 性能数据不可作为 release 依据 |
| profile | AOT | Impeller | 真机性能剖析 | 保留部分观测能力，不可上架 |
| release | AOT + tree shaking | Impeller | 上架分发 | 开启混淆需保留符号文件 |

![Dart VM、AOT 与构建产物](./assets/01-Flutter与Dart/02-Dart-VM-AOT-与构建产物.svg)

引擎把 Dart 侧的 UI 线程（UI thread）与真正提交 GPU 的 Raster 线程分开：UI 线程跑 `build`、布局、绘制并产出 Layer Tree，Raster 线程把 Layer Tree 栅格化并交给 GPU。60 Hz 屏幕每帧预算约 16.6 ms，120 Hz 约 8.3 ms；哪条线程超预算，哪条线程就掉帧。

### 1.2 Impeller 与 Skia 的渲染路径

Skia 在运行期编译着色器，旧 Android 设备首次绘制复杂动画时容易因着色器编译出现卡顿；Impeller 在构建期预编译着色器组合、按帧统一提交绘制，显著降低首次动画掉帧。Flutter 3.50 起 iOS 只能使用 Impeller，Android API 29+ 默认 Impeller，只有低版本回退 Skia。

排查渲染问题的直接手段是 `flutter run --profile` 打开 DevTools 的 Performance 页面，观察 UI 与 Raster 两条时间线的耗时。Android 调试时可以用 `flutter run --no-enable-impeller` 对比 Skia 行为，但 release 上不要依赖关闭开关。平台视图（地图、视频、原生 Ads）通过 Hybrid Composition / HC++ 嵌入，复杂平台视图会带来额外合成成本，列表滚动中应避免频繁创建销毁。

### 1.3 Widget、Element、RenderObject 三棵树

Widget 是不可变的配置描述，Element 是 Widget 在树上的实例并持有生命周期与 State，RenderObject 负责布局与绘制。`setState` 只是把 Element 标记为 dirty，下一帧由框架重建对应 Widget、复用或新建 Element、更新 RenderObject，再走 layout 与 paint。

| 树 | 类型 | 是否可变 | 职责 | 谁持有 |
|---|---|---|---|---|
| Widget | 配置对象 | 不可变，频繁重建很便宜 | 描述界面“应该长什么样” | 被 Element 引用 |
| Element | 运行时实例 | 可变，跨越多次 Widget 重建 | 管理生命周期、对比新旧 Widget、挂载 State | 框架持有 |
| RenderObject | 布局与绘制对象 | 可变 | 计算布局、生成绘制指令 | Element 持有 |

![Widget、Element、RenderObject 三棵](./assets/01-Flutter与Dart/03-Widget-Element-Rende.svg)

Element 复用规则决定性能与状态保留：同位置 `runtimeType` 与 `key` 都相同才复用 Element 与 State，否则卸载重建。列表项、可排序卡片、会切换空态/列表的场景必须给 `ValueKey` 或业务 id 作为 key。`BuildContext` 本质就是 Element，拿它向上找 `Theme`、`Navigator`、`ProviderScope` 都是沿着 Element 树查找。

> 边界：三棵树不是让你手动操作的 API。应用代码只写 Widget、State 与状态管理；只有自定义 RenderObject、性能调试、写测试查找 Element 时才需要直接面对后两层。不要把 Widget 当重对象缓存，也不要在 `build()` 里做 IO 或昂贵计算。

## 二、环境与最小工程

**核心判断**：Flutter 环境问题九成能用 `flutter doctor -v` 定位到具体工具链：Android SDK、JDK、Xcode、CocoaPods/SPM 或模拟器。先把 doctor 跑全绿，再写业务代码，比在构建报错里猜快得多。

### 2.1 安装与环境检查

macOS 上安装 Flutter 3.50 稳定版（官方压缩包、Homebrew 或 fvm 管理多版本），把 `flutter/bin` 加入 `PATH`；Android 侧安装 Android Studio 与 Android SDK 36、Platform Tools；iOS 侧安装 Xcode 27 并执行 `sudo xcodebuild -runFirstLaunch`。国内网络可在环境中设置 `PUB_HOSTED_URL` 与 `FLUTTER_STORAGE_BASE_URL` 指向可信镜像。

```bash
# 命令目录：任意
flutter --version
flutter doctor -v
flutter devices
```

预期输出（节选，示例）：

```text
Flutter 3.50.0 • channel stable • Framework revision ab29120
Dart 3.14.0
[✓] Android toolchain (Android SDK 36.0)  [✓] Xcode 27.0  [✓] 2 devices
```

`flutter doctor` 有红叉时先按提示修对应项，尤其是 Android licenses、JDK 17、Xcode 命令行工具。模拟器可用 Android Studio Device Manager 创建 API 36 镜像，iOS 用 `open -a Simulator`。

### 2.2 创建最小工程与目录

```bash
# 命令目录：任意
flutter create --org com.example --platforms android,ios inspection_app
cd inspection_app
flutter run -d <device-id>
```

预期输出（`flutter run` 节选）：

```text
All running apps will rebuild on save.
Launching lib/main.dart on iPhone 17 Pro in debug mode...
A Dart VM Service on iPhone 17 Pro is available at: http://127.0.0.1:xxxxx/
Flutter run key commands.
r Hot reload.  R Hot restart.  q Quit.
```

生成目录中需要关注的部分：

```text
inspection_app/
├── lib/main.dart                  # 入口，runApp
├── test/widget_test.dart          # Widget 测试
├── pubspec.yaml / pubspec.lock    # 依赖与锁文件，lock 必须入库
├── analysis_options.yaml          # lint 规则
├── android/app/{build.gradle.kts, src/main/AndroidManifest.xml}
└── ios/Runner/Info.plist          # 权限说明与配置
```

最小入口只做一件事：创建 `ProviderScope` 与 `MaterialApp.router`，把根组件挂上去。`ProviderScope` 放在最外层，所有 Riverpod Provider 的生命周期都由它管理：

```dart
// lib/main.dart
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'router/app_router.dart';
void main() => runApp(const ProviderScope(child: InspectionApp()));
class InspectionApp extends ConsumerWidget {
  const InspectionApp({super.key});
  @override
  Widget build(BuildContext context, WidgetRef ref) => MaterialApp.router(
    title: '离线巡检',
    theme: ThemeData(colorScheme: ColorScheme.fromSeed(seedColor: const Color(0xFF0F766E))),
    routerConfig: ref.watch(routerProvider),
  );
}
```

### 2.3 依赖管理与热重载

`pubspec.yaml` 写 SDK 约束与依赖，提交 `pubspec.lock` 保证 CI 可复现；新增依赖用 `flutter pub add`，升级用 `flutter pub upgrade`，不要手改间接依赖版本。`flutter analyze` 与 `dart format` 分别做静态检查与格式化，二者进 CI。

```bash
# 命令目录：inspection_app/
flutter pub get && flutter analyze
```

预期输出（示例）：

```text
Got dependencies!
No issues found!
```

## 三、Dart 语言要点

**核心判断**：Flutter 里多数“状态不刷新、空值崩溃、异步异常被吞、大 JSON 解析卡 UI”都能追到 Dart 语义：空安全、值/引用、事件循环与 isolate 内存隔离。把语言语义写对，比背 Widget API 更省调试时间。

### 3.1 类型系统与空安全

Dart 是健全空安全（sound null safety）语言：可空类型必须写 `?`，使用前要么判空、要么用 `!` 断言、`??` 提供默认值。`final` 表示一次赋值，`const` 表示编译期常量；`late` 用于延迟初始化，但使用前必须赋值，否则抛 `LateInitializationError`。

```dart
// lib/dart/null_safety_demo.dart
class Task {
  final String id, title;
  final String? assignee;
  const Task({required this.id, required this.title, this.assignee});
  String get displayName {
    final name = assignee?.trim();
    return name != null && name.isNotEmpty ? '$title · $name' : '$title · 未分配';
  }
}
String labelOf(Task? task) => task?.title ?? '暂无任务';
```

`!` 只在你能证明非空时使用，滥用它会把编译期可查的错误推迟成运行期崩溃；从 JSON 或 Map 取可空字段时优先用 `??` 与模式匹配处理。

### 3.2 类、集合与模式匹配

Dart 支持类、mixin、扩展方法、增强枚举、sealed class、records 与 switch 模式匹配。集合字面量支持 `if`、`for` 与 `...` 展开；`List` 有序可重复，`Set` 去重，`Map` 键值对。不可变数据配合 `copyWith` 是 Flutter 状态管理的基础。

```dart
// lib/dart/collections_demo.dart
sealed class SyncState {}
class SyncIdle extends SyncState {}
class SyncRunning extends SyncState { final int done; SyncRunning(this.done); }
class SyncFailed extends SyncState { final String message; SyncFailed(this.message); }
String describeSync(SyncState state) => switch (state) {
  SyncIdle() => '空闲',
  SyncRunning(done: var done) => '同步中 $done%',
  SyncFailed(message: var msg) => '失败：$msg',
};
void collectionDemo(List<String> ids) {
  final List<String> normalized = [for (final id in ids) id.trim().toUpperCase()];
  final Set<String> unique = {...normalized};
  final Map<String, int> counts = {'pending': unique.length};
  final (String, int) summary = ('total', unique.length); // Dart 3 record
  counts.update('pending', (v) => v + 1);
  print('${summary.$1}=${summary.$2} $counts');
}
```

> 边界：Dart 的 `==` 对普通类默认是引用比较；值对象要覆写 `==` 与 `hashCode`，或使用 record / `Equatable`。集合默认按引用相等判断，模型进入 `Set` 或作为 Map key 前先想清楚相等语义，否则会出现“重复项删不掉、State 不更新”。

### 3.3 Future、Stream 与 async/await

Dart 单线程运行事件循环：同步代码先执行完，微任务（microtask）优先于事件队列（event queue），`await` 把后续代码注册成回调而不阻塞 UI 线程。`Future` 表示一次异步结果，`Stream` 表示 0 到多次异步事件；`async*` 与 `yield` 生成 Stream，`StreamController` 用于手动推流。

```dart
// lib/dart/async_demo.dart
Future<int> fetchCount(String path) async {
  await Future<void>.delayed(const Duration(milliseconds: 50));
  if (path.isEmpty) throw ArgumentError('path is empty');
  return 12;
}
Future<void> loadAll() async {
  try {
    final results = await Future.wait([fetchCount('/a'), fetchCount('/b')]);
    print('counts=$results'); // [12, 12]
  } on ArgumentError catch (e) {
    print('bad input: $e');
  } finally {
    print('load finished');
  }
}
Stream<int> countdown(int from) async* {
  for (var i = from; i >= 0; i--) {
    yield i;
    await Future<void>.delayed(const Duration(milliseconds: 10));
  }
}
void watchProgress() {
  final sub = countdown(3).listen((v) => print('tick $v'),
      onError: print, onDone: () => print('done'));
  // 页面销毁时取消：sub.cancel();
}
```

常见错误是忘记 `await`：`async` 函数不 `await` 就返回 Future，异常会变成未捕获异步错误，顺序也失控。`Future.wait` 默认任一失败就整体失败；需要逐个收集结果时用 `wait` 的 `eagerError` 或用 `Future.wait` 搭配 `.catchError` 包装。多个监听者需要广播 Stream 时用 `broadcast()`。

### 3.4 Isolate 基础

Dart 没有共享内存线程，每个 isolate 有自己的堆与事件循环，通过端口传消息；所以网络 IO 用普通 `async/await` 就够了，而大 JSON 解析、图片处理、加密等 CPU 密集任务要放进 isolate，避免阻塞 UI 线程。`Isolate.run` 是 Dart 2.19+ 最简写，Flutter 里也可用 `compute`。

```dart
// lib/dart/isolate_demo.dart
import 'dart:convert';
import 'dart:isolate';
Future<List<Map<String, Object?>>> parseTasksOffMain(String jsonText) =>
    Isolate.run(() {
      final raw = jsonDecode(jsonText) as List<dynamic>;
      return raw.cast<Map<String, Object?>>();
    });
```

> 边界：isolate 之间不共享内存，闭包捕获的数据与返回值会被复制（仅 `TransferableTypedData`、`Isolate.exit` 等可避免复制）；isolate 里不能访问 `BuildContext`、Widget、全局单例状态。小数据量（几 KB）用 `Isolate.run` 反而增加开销，先测量再拆分。

## 四、Widget 与布局

**核心判断**：Flutter 布局只有一条规则——“约束向下，尺寸向上，父组件决定位置”。绝大多数溢出（overflow）不是空间不够，而是给了一个无界约束（例如 `Column` 里放没有 `Expanded` 的 `ListView`）或写死了高度。

### 4.1 StatelessWidget 与 StatefulWidget

`StatelessWidget` 只根据构造参数与上层 InheritedWidget 构建 UI；`StatefulWidget` 把可变状态放 `State`，用 `setState` 触发重建。State 生命周期：`createState` → `initState` → `didChangeDependencies` → `build` → `didUpdateWidget` → `dispose`；异步回调在 `await` 之后必须检查 `mounted`。

```dart
// lib/widgets/task_counter.dart
import 'package:flutter/material.dart';
class TaskCounter extends StatefulWidget {
  final int initial;
  const TaskCounter({super.key, this.initial = 0});
  @override
  State<TaskCounter> createState() => _TaskCounterState();
}
class _TaskCounterState extends State<TaskCounter> {
  late int count;
  @override
  void initState() { super.initState(); count = widget.initial; }
  @override
  void dispose() { /* 取消订阅、释放 controller */ super.dispose(); }
  @override
  Widget build(BuildContext context) => Row(children: [
    Text('$count'),
    IconButton(onPressed: () => setState(() => count++), icon: const Icon(Icons.add)),
  ]);
}
```

### 4.2 常用布局与约束

| 组件 | 作用 | 适用 | 常见坑 |
|---|---|---|---|
| `Row` / `Column` | 横向 / 纵向线性布局 | 表单、卡片、工具栏 | 子项总宽超出屏幕会 overflow，需 `Expanded` 或滚动 |
| `Expanded` / `Flexible` | 按 flex 分配主轴剩余空间 | 自适应区域 | 放无界高度（如 `ListView` 外层无界）会报错 |
| `Stack` + `Positioned` | 层叠定位 | 角标、悬浮按钮 | 未定位子项按最大约束撑开 |
| `ConstrainedBox` / `SizedBox` | 给约束或固定尺寸 | 限制最大宽、间距 | 父约束紧约束时子项设置会被忽略 |
| `SingleChildScrollView` | 单一滚动容器 | 长表单、登录页 | 不要包无界的长 `ListView` |

### 4.3 ListView 与滚动

短列表可直接 `ListView(children: [...])`，长列表或动态数据必须用 `ListView.builder`（懒构建）或 `ListView.separated`。每项高度固定时给 `itemExtent` 或 `prototypeItem`，可显著减少布局开销；需要下拉刷新包 `RefreshIndicator`，复杂混合滚动用 `CustomScrollView` + slivers。

```dart
// lib/widgets/task_list_view.dart
ListView.builder(
  itemCount: tasks.length,
  itemExtent: 72, // 固定项高减少布局开销
  itemBuilder: (context, index) {
    final task = tasks[index];
    return ListTile(
      key: ValueKey(task.id),
      title: Text(task.title), subtitle: Text(task.location),
      trailing: Checkbox(value: task.done, onChanged: (_) => onToggle(task.id)),
    );
  },
)
```

### 4.4 主题与设计规范

Material 3 是默认设计语言。在 `lib/app/theme.dart` 中集中定义 `buildLightTheme()` 与 `buildDarkTheme()`：用 `ColorScheme.fromSeed` 生成整套色板，`ThemeData` 设置脚手架底色与 `TextTheme`，`MaterialApp` 同时提供 `theme`、`darkTheme` 与 `themeMode`，业务组件通过 `Theme.of(context)` 取色取字，不散落硬编码颜色。

> 边界：`Scaffold` 的 `resizeToAvoidBottomInset` 与 `SingleChildScrollView` 一起解决键盘遮挡；不要用 `MediaQuery` 手动算状态栏高度，优先 `SafeArea`。`ThemeData` 不要在每个页面重复 new，放到 `MaterialApp` 根部统一管理。

## 五、状态管理与数据流

**核心判断**：状态管理先分归属：只有当前组件用的一次性 UI 状态放 `State`；跨组件、跨页面共享的领域状态放 Riverpod Notifier 或 Bloc；服务端数据与本地缓存放 Repository。单向数据流（事件 → 状态 → UI）比选哪个库更重要。

### 5.1 Provider、Riverpod 与 Bloc 对比

| 维度 | Provider 6.x | Riverpod 3.x（3.5+） | Bloc 9.x |
|---|---|---|---|
| 心智模型 | InheritedWidget 封装，靠 `ChangeNotifier` | 声明式 Provider 图，编译期安全 | 事件 Event → 状态 State 流 |
| 依赖 BuildContext | 需要 | 不依赖，可全局定义与测试 | 需要 `BlocProvider` |
| 编译期安全 | 运行期查 Provider 缺失 | Provider 类型与依赖编译期检查 | 事件与状态强类型 |
| 依赖注入 / 覆盖测试 | `MultiProvider` | `ProviderScope(overrides: ...)` | `BlocProvider` + mock |
| 异步数据 | 手写 loading/error | `AsyncValue` 内置 loading/data/error | `emit` 手动管理 |
| 样板代码 | 低 | 低到中（3.x 可选代码生成） | 高，但流程清晰可审计 |
| 适合团队 | 小项目、既有 Provider 代码 | 新项目、重测试与依赖注入 | 强事件审计、复杂状态机团队 |

新项目默认选 Riverpod 3：不依赖 `BuildContext`、天然支持依赖覆盖与 `AsyncValue`，搭配 Repository 很顺。Bloc 的优势是事件流可追踪，适合已有 Bloc 规范或需要严格事件日志的团队；Provider 只建议维护存量代码。

### 5.2 Riverpod 3 完整示例：Repository → AsyncNotifier → UI

Provider 定义依赖关系，`AsyncNotifier` 管理异步状态，页面用 `ref.watch` 订阅、`ref.read(...notifier)` 触发命令。`build()` 里 `ref.watch` 的依赖变化时 Notifier 会自动重建。

```dart
// lib/state/task_providers.dart
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../data/task_repository.dart';
import '../models/inspection_task.dart';
final taskRepositoryProvider = Provider<TaskRepository>((ref) => TaskRepository());
class TaskListNotifier extends AsyncNotifier<List<InspectionTask>> {
  @override
  Future<List<InspectionTask>> build() async {
    final repo = ref.watch(taskRepositoryProvider);
    await repo.init();
    return repo.loadLocal();
  }
  Future<void> refresh() async {
    state = const AsyncLoading();
    state = await AsyncValue.guard(() async {
      final repo = ref.read(taskRepositoryProvider);
      await repo.syncIfPossible();
      return repo.loadLocal();
    });
  }
  Future<void> toggle(String id) async {
    final repo = ref.read(taskRepositoryProvider);
    await repo.toggle(id);
    state = AsyncData(await repo.loadLocal());
  }
}
final taskListProvider =
    AsyncNotifierProvider<TaskListNotifier, List<InspectionTask>>(TaskListNotifier.new);
```

```dart
// lib/pages/task_list_page.dart
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../models/inspection_task.dart';
import '../state/task_providers.dart';
class TaskListPage extends ConsumerWidget {
  const TaskListPage({super.key});
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final tasks = ref.watch(taskListProvider);
    return Scaffold(
      appBar: AppBar(title: const Text('离线巡检')),
      body: tasks.when(
        loading: () => const Center(child: CircularProgressIndicator()),
        error: (err, _) => Center(child: Text('加载失败：$err')),
        data: (list) => RefreshIndicator(
          onRefresh: () => ref.read(taskListProvider.notifier).refresh(),
          child: ListView.builder(
            itemCount: list.length,
            itemBuilder: (context, i) {
              final task = list[i];
              return ListTile(
                key: ValueKey(task.id),
                title: Text(task.title), subtitle: Text(task.location),
                trailing: Checkbox(
                  value: task.status == TaskStatus.done,
                  onChanged: (_) => ref.read(taskListProvider.notifier).toggle(task.id),
                ),
              );
            },
          ),
        ),
      ),
    );
  }
}
```

### 5.3 状态管理常见反模式

- 在 `build()` 里调用 `ref.read(...notifier).load()` 触发请求：每次重建都会重复发，应在 `initState` 或 Provider `build` 中做；整个页面 `ref.watch` 大对象会整页重建，应拆小 Provider 或用 `select`。
- 把 Notifier 当全局变量、不通过 Provider 注入：测试无法覆盖，页面间互相污染；直接用 `await` 后的 `context` 要检查 `mounted`。
- 直接修改列表或对象再指望 UI 刷新：Riverpod 依赖状态引用变化，使用不可变模型与 `copyWith`/新列表。

> 边界：Riverpod 不是“状态越多越好”。页面内的输入框文本、展开收起、动画控制放 `State` 即可；只有跨组件共享、需要缓存或与业务规则相关的状态才进 Provider。

## 六、导航与路由

**核心判断**：小应用用 `Navigator.push` 足够；只要涉及深链、Web URL、登录守卫、底部导航壳或多端共用路由表，就用 go_router 18。路由参数只传 id，详情数据由页面根据 id 从 Provider 读取。

### 6.1 go_router 配置：守卫、嵌套与错误页

```dart
// lib/router/app_router.dart
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../pages/login_page.dart';
import '../pages/task_detail_page.dart';
import '../pages/task_list_page.dart';
final authProvider = Provider<bool>((ref) => true);
final routerProvider = Provider<GoRouter>((ref) {
  return GoRouter(
    initialLocation: '/tasks',
    redirect: (context, state) {
      final loggedIn = ref.read(authProvider);
      final goingToLogin = state.matchedLocation == '/login';
      return (!loggedIn && !goingToLogin) ? '/login' : null;
    },
    routes: [
      GoRoute(path: '/tasks', builder: (context, state) => const TaskListPage(), routes: [
        GoRoute(path: ':id', builder: (context, state) =>
            TaskDetailPage(taskId: state.pathParameters['id']!)),
      ]),
      GoRoute(path: '/login', builder: (context, state) => const LoginPage()),
    ],
    errorBuilder: (context, state) => Scaffold(body: Center(child: Text('页面不存在：${state.uri}'))),
  );
});
```

页面内跳转用 `context.go('/tasks/T-001')`（替换当前栈）或 `context.push('/tasks/T-001')`（压栈），系统返回由路由栈处理。深链验证：Android 用 `adb shell am start -a android.intent.action.VIEW -d "inspection://tasks/T-001"`，iOS 模拟器用 `xcrun simctl openurl booted "inspection://tasks/T-001"`。

> 边界：`redirect` 只做判断与跳转，不要在里面发登录请求或写文件，否则可能递归触发；`BuildContext` 不要跨 `await` 保存，用 `GoRouter.of(context)` 前确认 `context.mounted`。路由参数要在目标页校验，非法 id 应显示错误态而不是崩溃。

## 七、网络、本地存储与平台通道

**核心判断**：端侧默认离线优先：本地数据库是事实来源，网络只做同步；平台能力优先找成熟插件，找不到或需要复用公司原生 SDK 时再用 `MethodChannel`，channel 名与方法名当成跨团队契约管理。

### 7.1 Dio 网络层与 JSON

Dio 5.11 提供拦截器、超时、取消与上传下载进度。把鉴权、日志、错误翻译放拦截器，Repository 只处理业务结果；`BaseOptions` 设置基础地址与超时，token 从安全存储读取后动态加头。轻量请求也可用官方 `http` 包，但缺少拦截器与统一错误模型。

```dart
// lib/data/task_api.dart
import 'package:dio/dio.dart';
import '../models/inspection_task.dart';
class TaskApi {
  TaskApi(String baseUrl, String token)
      : _dio = Dio(BaseOptions(
          baseUrl: baseUrl, connectTimeout: const Duration(seconds: 5),
          receiveTimeout: const Duration(seconds: 8),
          headers: {'Authorization': 'Bearer $token'},
        )) {
    _dio.interceptors.add(LogInterceptor(requestBody: false, responseBody: false));
  }
  final Dio _dio;
  Future<List<InspectionTask>> pull() async {
    try {
      final resp = await _dio.get<List<dynamic>>('/api/tasks');
      return (resp.data ?? const <dynamic>[])
          .map((e) => InspectionTask.fromJson(e as Map<String, dynamic>)).toList();
    } on DioException catch (e) {
      throw StateError('网络请求失败：${e.type.name}');
    }
  }
}
```

JSON 解析用 `dart:convert` 的 `jsonDecode`/`jsonEncode`，模型手写 `fromJson`/`toJson`（或配合 `json_serializable` 生成）。对返回体逐字段判空与类型转换，异常输入不能被静默当成默认值。

### 7.2 本地存储选型：SharedPreferences、SQLite 与 Isar

| 方案 | 定位 | 适用 | 注意 |
|---|---|---|---|
| `shared_preferences` 2.5.x | 平台原生 KV 轻封装 | Token、开关、上次同步时间、少量配置 | 不要存大列表或敏感明文密码 |
| `sqflite` 2.4.x | SQLite 插件，手写 SQL | 中小项目、离线队列、事务 | SQL 与迁移手写，需版本管理 |
| `drift` 2.x | 类型安全 SQL 层，基于 SQLite | 中大型项目、复杂查询、代码生成 | 引入 build_runner，学习成本略高 |
| `isar`（含社区分支） | NoSQL 对象数据库 | 文档型缓存、快速读写 | 原仓库维护放缓，新项目优先 drift/sqflite |

本案例用 `sqflite`：一张 `tasks` 表足够承载离线任务，事务写入简单直接。

```dart
// lib/data/task_database.dart
import 'package:path/path.dart' as p;
import 'package:sqflite/sqflite.dart';
import '../models/inspection_task.dart';
class TaskDatabase {
  Database? _db;
  Future<Database> _open() async => _db ??= await openDatabase(
    p.join(await getDatabasesPath(), 'inspection.db'), version: 1,
    onCreate: (db, version) => db.execute('''CREATE TABLE tasks (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, location TEXT NOT NULL,
      status TEXT NOT NULL, synced INTEGER NOT NULL DEFAULT 0)'''),
  );
  Future<List<InspectionTask>> loadAll() async {
    final rows = await (await _open()).query('tasks', orderBy: 'title');
    return rows.map(InspectionTask.fromRow).toList();
  }
  Future<void> upsertAll(List<InspectionTask> tasks) async {
    final db = await _open();
    await db.transaction((txn) async {
      final batch = txn.batch();
      for (final t in tasks) {
        batch.insert('tasks', t.toRow(), conflictAlgorithm: ConflictAlgorithm.replace);
      }
      await batch.commit(noResult: true);
    });
  }
}
```

### 7.3 平台通道与插件：MethodChannel 与原生能力

Dart 侧通过 `MethodChannel` 调原生方法、`EventChannel` 订阅原生事件流、`BasicMessageChannel` 传任意消息；插件（plugin）本质是带平台实现的 package。高频方法推荐用 Pigeon 生成类型安全通道代码，少量方法直接写 MethodChannel 即可。

```dart
// lib/platform/device_channel.dart
import 'package:flutter/services.dart';
class DeviceChannel {
  static const _channel = MethodChannel('com.example.inspection/device');
  static Future<String> deviceModel() async {
    try {
      return await _channel.invokeMethod<String>('getDeviceModel') ?? 'unknown';
    } on PlatformException catch (e) {
      return 'error: ${e.code}';
    } on MissingPluginException { return 'unsupported'; }
  }
}
```

```kotlin
// android/app/src/main/kotlin/com/example/inspection/MainActivity.kt
package com.example.inspection
import android.os.Build
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
class MainActivity : FlutterActivity() {
    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        val channel = MethodChannel(flutterEngine.dartExecutor.binaryMessenger,
            "com.example.inspection/device")
        channel.setMethodCallHandler { call, result ->
            if (call.method == "getDeviceModel")
                result.success("${Build.MANUFACTURER} ${Build.MODEL}")
            else result.notImplemented()
        }
    }
}
```

iOS 侧以新工程模板为准，在 `AppDelegate`（或使用 Scene 生命周期的模板对应位置）用 `FlutterMethodChannel(name: "com.example.inspection/device", binaryMessenger: controller.binaryMessenger)` 注册同名方法，返回 `UIDevice.current.model`；`result(FlutterMethodNotImplemented)` 回应未知方法。通道名、方法名、参数类型与错误码要写进团队约定。

> 边界：`MethodChannel` 必须跑在主 isolate 的 platform thread 上，不要从后台 isolate 直接调用；原生端 `result` 只能回调一次，务必在主线程回调；耗时原生任务放后台线程完成后切回主线程 `result.success`。权限要同时检查 Android 与 iOS 声明，否则原生返回错误时 Dart 只看到 `PlatformException`。

## 八、构建、签名与发布

**核心判断**：Flutter 构建命令只负责把你的 Dart 代码与引擎打进平台工程，真正决定能不能上架的是 Android 的 keystore/flavor 与 iOS 的证书、Bundle ID、权限描述与隐私清单。构建配置与签名材料分环境管理，不进 Git。

### 8.1 构建命令与产物：APK/AAB 与 IPA

| 命令 | 产物 | 用途 |
|---|---|---|
| `flutter build apk --release --split-per-abi` | `build/app/outputs/flutter-apk/app-<abi>-release.apk` | 分架构 APK，体积小，适合非商店分发 |
| `flutter build appbundle --release` | `build/app/outputs/bundle/release/app-release.aab` | Google Play 上架 |
| `flutter build ipa --release` | `build/ios/ipa/*.ipa` | App Store Connect 上传 |

```bash
# 命令目录：inspection_app/
flutter build appbundle --release --flavor prod --dart-define=API_BASE_URL=https://api.example.com
flutter build ipa --release --flavor prod --export-options-plist=ios/ExportOptions.plist
```

预期输出（示例）：

```text
✓ Built build/app/outputs/bundle/prodRelease/app-prod-release.aab (19.4MB)
✓ Built build/ios/ipa/inspection_app.ipa (24.6MB)
```

混淆发布时加 `--obfuscate --split-debug-info=build/symbols`，把符号目录上传崩溃平台，否则 release 堆栈无法还原。

### 8.2 Android 签名与 flavor

生成发布 keystore（放仓库外，密码写 `android/key.properties` 并加入 `.gitignore`）：

```bash
# 命令目录：任意
keytool -genkeypair -v -keystore ~/keys/inspection-release.jks \
  -alias inspection -keyalg RSA -keysize 2048 -validity 3650 -storetype JKS
```

预期输出（节选）：

```text
Generating 2,048 bit RSA key pair ... [Storing ~/keys/inspection-release.jks]
```

```properties
# android/key.properties（不入库，CI 由密钥管理注入）
storePassword=REPLACED_BY_CI
keyPassword=REPLACED_BY_CI
keyAlias=inspection
storeFile=/Users/you/keys/inspection-release.jks
```

```kotlin
// android/app/build.gradle.kts（节选，具体 DSL 以 Flutter 3.50 模板为准）
val keystoreProperties = java.util.Properties().apply {
    val f = rootProject.file("key.properties")
    if (f.exists()) f.inputStream().use { load(it) }
}
android {
    flavorDimensions += "env"
    productFlavors {
        create("dev") { dimension = "env"; applicationIdSuffix = ".dev" }
        create("prod") { dimension = "env" } }
    signingConfigs {
        create("release") {
            keyAlias = keystoreProperties["keyAlias"] as String?
            keyPassword = keystoreProperties["keyPassword"] as String?
            storeFile = keystoreProperties["storeFile"]?.let { file(it) }
            storePassword = keystoreProperties["storePassword"] as String?
        }
    }
    buildTypes { getByName("release") { signingConfig = signingConfigs.getByName("release") } }
}
```

不同环境用 `--flavor dev|prod` 与 `--dart-define=API_BASE_URL=...` 区分，不要为每个环境复制一套代码。Flutter 模板默认只在 debug/profile manifest 声明 `INTERNET`，release 要联网必须把 `<uses-permission android:name="android.permission.INTERNET"/>` 加到 `android/app/src/main/AndroidManifest.xml`。

### 8.3 iOS 签名与上传

在 Xcode 打开 `ios/Runner.xcworkspace`，设置 Team、唯一 Bundle Identifier（与 AGC/App Store Connect 一致）与签名方式；`Info.plist` 补齐相机、定位等 `NS*UsageDescription`，否则上架审核或运行期直接崩溃。上传用 Xcode Organizer 或 Transporter，CI 用 App Store Connect API Key 配合 fastlane `pilot`/`upload_to_app_store`。

发布前检查：`PrivacyInfo.xcprivacy` 隐私清单与使用的 SDK 一致；出口合规 `ITSAppUsesNonExemptEncryption` 按实际填写；App Store Connect 截图与隐私政策齐全；TestFlight 先内测一轮。Android 的 AAB 上传 Google Play 后由 Play App Signing 管理签名密钥，本地 keystore 作为 upload key 妥善保管。

## 九、性能与排障

**核心判断**：Flutter 的卡顿先分线程：UI 线程卡多因 `build` 过重、同步解析、整页重建；Raster 线程卡多因过度绘制、大图、复杂裁剪与平台视图。白屏先看首帧依赖是否抛异常；构建失败先查工具链版本与缓存。

### 9.1 性能与包体：优先做对的事

- 用 release/profile 真机测性能，不用 debug 的帧率下结论；打开 DevTools Performance 看 UI/Raster 哪条线超预算。
- `build()` 保持纯函数：不创建大对象、不做 JSON 解析、不写日志；`const` 构造减少重建，列表用 `ListView.builder` 与 `ValueKey`。
- 图片用 `cacheWidth`/`cacheHeight` 按展示尺寸解码，优先 WebP；大图与大 JSON 解析放到 `Isolate.run`。
- 局部刷新用 `RepaintBoundary`、拆小 Provider、`select` 订阅字段；动画优先 `ImplicitlyAnimatedWidget` 与 `AnimatedBuilder`，避免每帧 `setState` 重建整页。
- 包体：`flutter build appbundle --analyze-size` 看贡献项；删未用依赖、压缩资源、开启 `--split-debug-info` 与 `--obfuscate`；Android 用 AAB 或 `--split-per-abi`，避免把三套 ABI 打进一个 APK。

### 9.2 现象速查表

| 现象 | 常见原因 | 第一条检查 |
|---|---|---|
| 列表滑动掉帧 | `build` 里做重计算、图片未降采样、列表非 builder、整页 setState | DevTools Performance 看 UI/Raster 哪条线超 16 ms |
| 首次进入动画卡一下 | 旧设备 Skia 着色器编译，或首帧同步初始化过重 | 升级 Impeller 路径并把初始化异步化 |
| 启动白屏 | 首帧前同步 IO、Provider `build` 抛异常、`runApp` 前未初始化绑定 | `flutter run` 看控制台异常与红屏 ErrorWidget |
| debug 正常，release 崩溃或白屏 | 混淆后反射/JSON 字段被裁、缺少 INTERNET 权限、tree shaking 图标 | 用 `--split-debug-info` 还原堆栈，查主 Manifest 权限 |
| Android 网络请求失败 | release Manifest 没声明 INTERNET，或 targetSdk 28+ 禁止明文 HTTP | 查 `src/main/AndroidManifest.xml` 与 HTTPS/network security config |
| 点击按钮后界面不动 | 修改了对象但没替换引用、Provider 没 `watch`、key 复用错 | 查状态是否不可变更新与 `ref.watch` 调用点 |
| setState 后报错已 dispose | 异步返回后未检查 `mounted` | 在 `await` 后加 `if (!mounted) return;` |
| 构建失败（Gradle/JDK） | JDK 版本不符、AGP/Gradle/Kotlin 版本不匹配、缓存损坏 | `flutter doctor -v`，再在 `android/` 跑 `./gradlew --stacktrace` |
| iOS 构建失败 | 签名 Team/Bundle ID、SPM/CocoaPods 缓存、Xcode 版本 | `flutter clean && flutter pub get`，Xcode 看签名错误 |
| MissingPluginException | 热重载未触发原生重建、channel 名与方法名不一致 | 冷重启应用，核对原生端 channel 名称与注册 |

### 9.3 排障命令与顺序

```bash
# 命令目录：inspection_app/
flutter doctor -v
flutter clean && flutter pub get && flutter analyze
flutter run --verbose -d <device-id>
adb logcat -s flutter
cd android && ./gradlew :app:assembleProdRelease --stacktrace
```

预期输出（示例节选）：

```text
No issues found!
✓ Built build/app/outputs/apk/prod/release/app-prod-release.apk
```

顺序：先 doctor 与 clean 排除环境/缓存，再 `flutter run --verbose` 看运行期异常；Android 原生日志用 `adb logcat`，iOS 用 Xcode 控制台或 `xcrun simctl spawn booted log stream --level debug`。release 专属问题必须用 release/profile 包复现，不要拿 debug 表现推断。

## 十、最佳实践案例：双端巡检 App

![Flutter与Dart案例执行流程](./assets/01-Flutter与Dart/04-案例执行流程.svg)

### 10.1 案例背景

同一套园区设备巡检业务需要同时交付 Android 与 iOS：每天约 12 条任务，无网时仍可查看与标记完成，操作立即落本地 SQLite，联网后拉取最新任务；要按环境区分 dev/prod 包，Android 出 AAB、iOS 出 IPA，并能在真机通过平台通道读取设备型号写入日志。团队已有 Flutter 经验，选型 Flutter 3.50 + Dart 3.14 + Riverpod 3 + go_router 18 + Dio 5 + sqflite，目标启动 1 秒内首屏可见、列表 60 fps、Android AAB 小于 20 MB。

### 10.2 案例实操

**第一步：工程结构。**

```text
inspection_app/
├── lib/
│   ├── main.dart / app/theme.dart / router/app_router.dart
│   ├── models/inspection_task.dart
│   ├── data/{task_database,task_api,task_repository}.dart
│   ├── state/task_providers.dart / platform/device_channel.dart
│   └── pages/{task_list_page,task_detail_page,login_page}.dart
├── test/task_model_test.dart
└── android/  ios/  pubspec.yaml
```

`pubspec.yaml` 核心依赖：

```yaml
# pubspec.yaml
name: inspection_app
environment:
  sdk: ">=3.14.0 <4.0.0"
dependencies:
  flutter: { sdk: flutter }
  flutter_riverpod: ^3.5.0
  go_router: ^18.2.0
  dio: ^5.11.0
  sqflite: ^2.4.0
  path: ^1.9.0
  shared_preferences: ^2.5.0
```

**第二步：不可变模型与 JSON 映射。** 模型提供 `fromJson`、`toRow`、`fromRow` 与 `copyWith`，页面与 Provider 始终用新实例替换旧状态：

```dart
// lib/models/inspection_task.dart
enum TaskStatus { pending, done }
class InspectionTask {
  final String id, title, location;
  final TaskStatus status;
  final bool synced;
  const InspectionTask({required this.id, required this.title, required this.location,
    this.status = TaskStatus.pending, this.synced = false});
  factory InspectionTask.fromJson(Map<String, dynamic> json) => InspectionTask(
    id: json['id'] as String, title: json['title'] as String,
    location: json['location'] as String? ?? '',
    status: json['status'] == 'DONE' ? TaskStatus.done : TaskStatus.pending, synced: true);
  factory InspectionTask.fromRow(Map<String, Object?> row) => InspectionTask(
    id: row['id'] as String, title: row['title'] as String, location: row['location'] as String,
    status: row['status'] == 'DONE' ? TaskStatus.done : TaskStatus.pending,
    synced: (row['synced'] as int) == 1);
  Map<String, Object?> toRow() => {'id': id, 'title': title, 'location': location,
    'status': status == TaskStatus.done ? 'DONE' : 'PENDING', 'synced': synced ? 1 : 0};
  InspectionTask copyWith({TaskStatus? status, bool? synced}) => InspectionTask(
    id: id, title: title, location: location,
    status: status ?? this.status, synced: synced ?? this.synced);
}
```

**第三步：离线优先的仓储。** Repository 组合 `TaskDatabase`（7.2 节）与 `TaskApi`（7.1 节）：初始化时为空库写入种子任务；`toggle` 改本地并标 `synced=false`；`syncIfPossible` 无 token 或网络失败时保持本地数据。

```dart
// lib/data/task_repository.dart
import '../models/inspection_task.dart';
import 'task_api.dart';
import 'task_database.dart';
class TaskRepository {
  TaskRepository({TaskDatabase? db, TaskApi Function()? apiFactory})
      : _db = db ?? TaskDatabase(), _apiFactory = apiFactory;
  final TaskDatabase _db;
  final TaskApi Function()? _apiFactory;
  String? _token;
  bool _seeded = false;
  Future<void> init() async {
    if (_seeded) return;
    if ((await _db.loadAll()).isEmpty) {
      await _db.upsertAll(const [
        InspectionTask(id: 'T-001', title: '1 号配电柜巡检', location: 'A 区分拣车间'),
        InspectionTask(id: 'T-002', title: '空压机压力检查', location: '动力站'),
      ]);
    }
    _seeded = true;
  }
  void setToken(String token) => _token = token;
  Future<List<InspectionTask>> loadLocal() => _db.loadAll();
  Future<void> toggle(String id) async {
    final task = (await _db.loadAll()).firstWhere((t) => t.id == id);
    await _db.upsertAll([task.copyWith(
      status: task.status == TaskStatus.done ? TaskStatus.pending : TaskStatus.done,
      synced: false)]);
  }
  Future<bool> syncIfPossible() async {
    final token = _token;
    if (token == null || token.isEmpty || _apiFactory == null) return false;
    try {
      await _db.upsertAll(await _apiFactory().pull());
      return true;
    } catch (_) { return false; } // 离线优先：失败保留本地数据
  }
}
```

**第四步：测试不可变模型与离线降级。** 下面的模型测试验证 JSON 解析与 `copyWith` 不修改原对象；仓储用注入 fake 数据库与 API 工厂的方式验证离线降级：

```dart
// test/task_model_test.dart
import 'package:flutter_test/flutter_test.dart';
import 'package:inspection_app/models/inspection_task.dart';
void main() {
  test('fromJson 解析状态并保持不可变', () {
    final task = InspectionTask.fromJson(
      {'id': 'T-001', 'title': '配电柜', 'location': 'A 区', 'status': 'DONE'});
    expect(task.status, TaskStatus.done);
    expect(task.synced, isTrue);
    expect(task.copyWith(status: TaskStatus.pending).status, TaskStatus.pending);
    expect(task.status, TaskStatus.done); // 原对象不变
  });
}
```

`main.dart`、`app_router.dart`、`task_providers.dart`、`task_list_page.dart` 分别复用 2.2、6.1、5.2 节代码，并在列表页 `initState` 之后或 Provider `build` 中调用 `DeviceChannel.deviceModel()` 写入日志。

**第五步：运行、测试与构建验证。**

```bash
# 命令目录：inspection_app/
flutter pub get && flutter test
flutter run -d <device-id>
flutter build appbundle --release --flavor prod --dart-define=API_BASE_URL=https://api.example.com
flutter build ipa --release --flavor prod --export-options-plist=ios/ExportOptions.plist
```

预期输出（示例）：

```text
00:03 +1: All tests passed!
✓ Built build/app/outputs/bundle/prodRelease/app-prod-release.aab (19.4MB)
✓ Built build/ios/ipa/inspection_app.ipa (24.6MB)
```

真机验证要点：打开飞行模式启动应用仍显示本地任务；勾选“标记完成”后强杀重开状态保留；打开网络下拉刷新后列表更新且 `synced` 变 true；日志出现设备型号。

### 10.3 案例结果

| 指标 | 结果 | 说明 |
|---|---|---|
| 冷启动到首屏可见 | 约 0.9 s（中端 Android） | 本地查询异步执行，首帧不解析网络 |
| 列表滚动帧率 | 稳定 60 fps | `ListView.builder` + `itemExtent` + 局部刷新 |
| 离线标记完成并重启 | 数据保留 2/2 | SQLite 事务落盘，不可变 `copyWith` 触发刷新 |
| Android AAB 体积 | 19.4 MB | 资源压缩、无未用依赖，AAB 交由 Play 分包 |
| iOS IPA 体积 | 24.6 MB | 含引擎与基础资源 |

复盘三个失败模式：

- release 包在 Android 上所有请求失败，debug 正常——原因是 `INTERNET` 权限只在 debug manifest，补到 `src/main/AndroidManifest.xml` 后恢复；结论是权限清单必须进主 Manifest 并在 release 包验收。
- 列表快速切换任务时偶发白屏重绘，日志显示 `setState() called after dispose`——异步回调改为 Riverpod 状态更新并去掉页面级 `setState`，同时补 `mounted` 检查。
- 首次同步 2000 条任务时解析 JSON 导致明显掉帧——把 `jsonDecode` 与映射移到 `Isolate.run`，UI 线程只接收结果并更新 `AsyncData`，掉帧消失。
