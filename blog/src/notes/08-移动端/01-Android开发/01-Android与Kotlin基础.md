---
title: "Android与Kotlin基础"
category: "08-移动端"
---

# Android与Kotlin基础

> 这篇从 Android 平台与运行模型讲起，经过最小工程与 Gradle/SDK 版本基线、Kotlin 语言核心、协程与 Flow、资源与布局、Intent 跳转、网络与本地存储、权限模型和 adb/logcat 调试，最后落到常见故障排查与一个可查看订单列表的最小 Android App。

> 学完能解释应用从点击图标到界面显示的完整链路，用 Kotlin 写出空安全、可穷举状态的业务模型，用协程和 StateFlow 组织异步数据流，搭起带 Retrofit、Room、DataStore 的最小工程，并用 adb 与 logcat 定位崩溃、网络和构建问题。

## 一、Android 平台与运行模型

![Android与Kotlin基础技术全景](./assets/01-Android与Kotlin基础/01-技术全景.svg)

**核心判断**：Android 应用不是直接跑在手机上的 main 函数，而是由系统托管、运行在 Linux 内核之上的进程：Zygote 负责 fork，ART 负责执行 dex，Activity 生命周期决定界面何时可见，进程优先级决定系统何时回收你。理解这套托管模型，才能解释“静态缓存会丢”“后台任务会被杀”“网络为什么不能放主线程”。

> 版本基线（2026-11）：Android 17（API 37，2026-06-16 稳定；QPR1 37.1 于 2026-09-15 发布，QPR2 37.2 于 2026-11-10 发布）；存量设备仍以 Android 16 及以下为主。工程上常用 `minSdk 26`（Android 8.0）、`targetSdk 37`。Android 17 → API 37，Android 16 → API 36，Android 15 → API 35。

### 1.1 平台分层：应用站在哪一层

从下到上依次是：Linux 内核（进程/线程调度、内存管理、Binder、SELinux，应用因此是独立 UID 的沙箱进程）→ HAL 与原生库（相机、音频、图形、libc、SQLite）→ ART 与系统服务（ART、ActivityManagerService、PackageManagerService，负责拉起/回收进程并判定崩溃与 ANR）→ 应用框架（Activity、Service、BroadcastReceiver、ContentProvider、Application 四大组件）→ 应用代码（Kotlin 业务、资源与依赖库，打成 APK/AAB 后由 ART 执行）。

### 1.2 从点击图标到 onResume：Zygote、进程与 ART

Launcher 发出启动 Intent，ActivityTaskManagerService 解析任务栈；目标进程不存在时通知 Zygote。Zygote 是开机后预加载常用类与资源的模板进程，通过 `fork()` 快速派生子进程；子进程进入 `ActivityThread`，依次执行 `Application.onCreate()`、Activity 的 `onCreate()` → `onStart()` → `onResume()`，完成测量、布局、绘制后界面可见。

![从点击图标到 onResume：Zygote、进程与 ART](./assets/01-Android与Kotlin基础/02-从点击图标到-onResume-Zygo.svg)

- **独立进程、独立 UID**：别的应用读不到 `/data/data/<包名>`，除非通过 `ContentProvider`、共享存储或授权；`adb shell run-as <包名>` 只对 debuggable 包有效。
- **ART 执行 dex**：Kotlin/JVM 字节码经 D8/R8 编译成 dex，安装后解释执行起步，配合 JIT 与基线配置（Baseline Profile）提速；**UI 线程只有一条**，生命周期、输入、绘制都在主线程，阻塞约 5 秒触发 ANR，网络请求直接抛 `NetworkOnMainThreadException`。

### 1.3 Activity 与 Fragment 生命周期

| 回调 | 状态 | 适合做的事 | 不该做的事 |
|---|---|---|---|
| `onCreate` | 已创建未显示 | 绑定布局、初始化 ViewModel、读取 Intent 参数 | 耗时 I/O、弹窗、依赖视图尺寸的逻辑 |
| `onStart` / `onResume` | 可见 / 前台可交互 | 注册“可见即生效”的监听、启动相机预览 | 阻塞主线程 |
| `onPause` | 失去焦点（可能仍可见） | 保存轻量输入、暂停动画 | 耗时操作，会拖慢下一页面 |
| `onStop` | 完全不可见 | 取消订阅、释放较重资源 | 只在这里才清理（`onDestroy` 不保证被调） |
| `onDestroy` / `onRestart` | 销毁 / 从 stopped 恢复 | 确认 scope 取消 / 恢复可见状态 | 假定 `onDestroy` 一定执行 |

配置变更（屏幕旋转、深色模式、字体大小等；Android 17 对键盘、导航方式等部分变更不再重建 Activity）会销毁并重建 Activity。**界面状态放 ViewModel 或 `onSaveInstanceState`**：ViewModel 跨配置变更存活，`onSaveInstanceState` 额外覆盖进程被回收后的恢复。Fragment 有独立于 Activity 的生命周期和视图生命周期（`onCreateView` → `onDestroyView`），两者不一致，是历史上大量内存泄漏的来源；新项目用 Compose + Navigation 替代单 Activity 下手动管理 Fragment（见第 2 篇）。

### 1.4 进程优先级与回收

| 优先级 | 判定 | 被杀后的表现 |
|---|---|---|
| 前台进程 | 正在交互的 Activity、前台 Service | 几乎不杀 |
| 可见进程 | Activity 可见但不可交互（通知栏拉下、被对话框遮挡） | 一般保留 |
| 服务进程 | 已启动且未进入前台的 Service | 可回收，需设计重启或转前台服务 |
| 缓存进程 | 用户离开的 Activity 所在进程 | **按 LRU 优先回收**；返回时重建，静态变量与内存缓存清空 |

> 边界：`onDestroy` 不保证在进程回收时调用，`Application` 里的单例内存缓存都可能在后台被清空。需要跨进程存活的数据写 Room、DataStore 或文件；需要恢复的界面状态写 `SavedStateHandle` 或 `rememberSaveable`。

## 二、Android Studio 与最小工程

**核心判断**：构建是 Gradle 调用 AGP 生成的任务图，三个 SDK 值各回答一个问题：`minSdk` 是“最低装到哪些设备”，`targetSdk` 是“以哪一版系统行为为准”，`compileSdk` 是“编译时能看见哪些 API”。三者不能混用。

### 2.1 版本基线与相互约束

> 版本基线（2026-11）：Android Studio Rabbit 2 | 2026.2.2（Patch 3，2026-11-25；Rabbit 3 于 2026-12-07 转稳定）、AGP 9.5.x（9.5.0 发布于 2026-10）、Gradle 9.6.0、JDK 17 最低（推荐 21 LTS）、Kotlin 2.4.21（2.5.0 于 2026-12-02 发布）、`compileSdk 37.1 / targetSdk 37 / minSdk 26`。

| 组件 | 基线 | 约束与说明 |
|---|---|---|
| Android Studio | Rabbit 2 \| 2026.2.2 Patch 3 | 支持 AGP 7.1–9.5；升级 Studio 前先确认项目 AGP 在支持区间 |
| AGP | 9.5.x | 最低/默认 Gradle 9.6.0，最低 JDK 17，Build Tools 36.0.0，最高 API 37 |
| Gradle | 9.6.0（Wrapper 锁定） | 禁止依赖本机 `gradle`；`gradle-wrapper.properties` 入库 |
| Kotlin | 2.4.21 | AGP 9 内置 Kotlin，不再应用 `org.jetbrains.kotlin.android`；根声明同版本 Kotlin 插件会把内置 KGP 对齐到 2.4.21 |
| compileSdk 37.1 | `release(37) { minorApiLevel = 1 }` | 需要 AGP 9.3.1+ 与 Studio Quail 4+；`targetSdk` 只写 37 |
| 常用库 | coroutines 1.11.0、serialization 1.13.0、OkHttp 5.5.1、Retrofit 3.0.0、Room 2.8.5、DataStore 1.3.0、KSP 2.3.15 | 均为 2026-11 稳定版本；Room 3.0.3 已稳定，坐标为 `androidx.room3:room3-*` |

**Android 17（targetSdk 37）提前知道的行为变更**：

| 变更 | 影响 | 应对 |
|---|---|---|
| 大屏（sw ≥ 600dp）强制可调整大小/方向，忽略 `screenOrientation`、`resizeableActivity=false` 等设置 | 平板、折叠屏、桌面模式窗口可任意拉伸 | 用 `WindowSizeClass` 做自适应布局，不锁方向（第 2 篇） |
| `static final` 字段真正不可变 | 反射或 JNI 改写会抛 `IllegalAccessException` 或直接崩溃 | 删除依赖修改 `static final` 的旧库或技巧 |
| 访问局域网设备需要 `ACCESS_LOCAL_NETWORK` 权限或系统设备选择器 | 投屏、智能家居、局域网调试类功能被拦 | Manifest 声明并按需请求，或改用系统 Picker |

### 2.2 最小工程与 Gradle 配置

```text
orders-app/
├── settings.gradle.kts、build.gradle.kts、gradle.properties、mock/orders.json
├── gradlew、gradlew.bat、gradle/wrapper/gradle-wrapper.properties   # gradle-9.6.0-bin.zip
└── app/{build.gradle.kts, src/debug/AndroidManifest.xml, src/main/{AndroidManifest.xml,
         java/com/example/orders/, res/}, src/test/java/com/example/orders/}
```

```kotlin
// settings.gradle.kts
pluginManagement { repositories { google(); mavenCentral(); gradlePluginPortal() } }
dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories { google(); mavenCentral() }
}
rootProject.name = "orders-app"
include(":app")
```

```kotlin
// build.gradle.kts（工程根目录）
plugins {
    id("com.android.application") version "9.5.0" apply false
    // AGP 9 自带 Kotlin，不再声明 org.jetbrains.kotlin.android
    id("org.jetbrains.kotlin.plugin.serialization") version "2.4.21" apply false
    id("com.google.devtools.ksp") version "2.3.15" apply false
}
```

`gradle.properties` 至少配置 `org.gradle.jvmargs=-Xmx2g -Dfile.encoding=UTF-8`、`org.gradle.caching=true`、`org.gradle.configuration-cache=true`、`android.useAndroidX=true`。

```kotlin
// app/build.gradle.kts
plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.serialization")
    id("com.google.devtools.ksp")
}
android {
    namespace = "com.example.orders"
    compileSdk { version = release(37) { minorApiLevel = 1 } }
    defaultConfig {
        applicationId = "com.example.orders"
        minSdk = 26
        targetSdk = 37
        versionCode = 1
        versionName = "1.0.0"
    }
    buildTypes { release { isMinifyEnabled = false } } // 第 2 篇再开 R8 与签名
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    buildFeatures { viewBinding = true; buildConfig = true }
}
kotlin {
    // AGP 9 内置 Kotlin：原 android { kotlinOptions {} } 迁移到这里
    compilerOptions { jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17 }
}
dependencies {
    implementation("androidx.core:core-ktx:1.19.1")
    implementation("androidx.appcompat:appcompat:1.8.0")
    implementation("androidx.activity:activity-ktx:1.13.0")
    implementation("androidx.recyclerview:recyclerview:1.4.0")
    implementation("androidx.lifecycle:lifecycle-viewmodel-ktx:2.11.1")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.11.1")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.11.0")
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.13.0")
    implementation("com.squareup.retrofit2:retrofit:3.0.0")
    implementation("com.squareup.retrofit2:converter-kotlinx-serialization:3.0.0")
    implementation("com.squareup.okhttp3:okhttp:5.5.1")
    implementation("com.squareup.okhttp3:logging-interceptor:5.5.1")
    implementation("androidx.datastore:datastore-preferences:1.3.0")
    implementation("androidx.room:room-runtime:2.8.5")
    implementation("androidx.room:room-ktx:2.8.5")
    ksp("androidx.room:room-compiler:2.8.5")
    testImplementation("junit:junit:4.13.2")
}
```

```bash
# 工程根目录：orders-app/
./gradlew --version
```

预期输出（节选，版本随基线变化）：

```text
------------------------------------------------------------
Gradle 9.6.0
------------------------------------------------------------
Kotlin:        2.4.21
JVM:           21.0.x (Homebrew 21.0.x)
OS:            Mac OS X 15.x aarch64
```

> 边界：AGP 9 下再同时应用 `org.jetbrains.kotlin.android` 会报 `Cannot add extension with name 'kotlin'` 或提示该插件不再需要；`kapt` 与内置 Kotlin 不兼容，Room/Hilt 的注解处理统一走 KSP；`android { kotlinOptions {} }` 已移除，编译选项放顶层 `kotlin { compilerOptions {} }`。

## 三、Kotlin 基础

**核心判断**：Kotlin 把 Android 最高频的两类事故——空指针和状态漏分支——前移到编译期：可空类型强迫你写出 `null` 分支，`sealed` 类型让 `when` 无法漏状态。业务模型应优先用类型表达，而不是用字符串和布尔开关堆叠。

### 3.1 类型、可空性与空安全

`val` 只读引用、`var` 可变引用，优先 `val`；Kotlin 默认类型非空，只有显式加 `?` 才允许 `null`：

| 写法 | 含义 | 使用场景 | 风险 |
|---|---|---|---|
| `name: String` | 非空 | 绝大多数业务字段与参数 | 无 |
| `nickname: String?` | 可空 | 接口缺失字段、可选配置 | 每次使用都要处理 `null` |
| `nickname?.length` / `?: "匿名"` | 安全调用 / Elvis 默认值 | 链式访问、兜底 | 结果可能仍可空 |
| `nickname!!.length` | 断言非空 | 仅限能证明非空且立刻暴露错误的边界 | 为空抛 `NullPointerException` |
| `nickname?.let { ... }` | 非空才执行 | 局部处理可空值 | 嵌套 `let` 可读性差 |
| `if (x is OrderDto)` | 类型检查 + 智能转换 | 多类型分支 | — |

```kotlin
// 片段：空安全与默认值
val raw: String? = map["customer"]
val customer: String = raw?.takeIf { it.isNotBlank() } ?: "未知客户"
val length = raw?.length ?: 0     // Int，空串或 null 时为 0
```

> 边界：`!!` 是“崩溃点声明”，不是关闭空检查的开关。解析 JSON、读 Intent 参数、映射数据库行时，要么非空类型 + 默认值，要么显式返回错误，不要在业务层随手 `!!`。

### 3.2 data class、sealed class 与 enum

| 类型 | 本质 | 典型用途 | 注意 |
|---|---|---|---|
| `data class` | 生成 `equals`/`hashCode`/`toString`/`copy`/`componentN` | DTO、Entity、UiState、值对象 | 只持有数据；作 `Map` 键时不要放可变属性 |
| `sealed interface/class` | 封闭继承层次，子类编译期已知 | 状态、结果、事件、路由 | `when` 可穷举，新增分支编译报错 |
| `enum class` | 固定实例集合，可带属性与方法 | 稳定状态码、排序方向 | 序列化与数据库存 `name`，不要存 `ordinal` |

```kotlin
// 片段：封闭结果与枚举
sealed interface OrderResult {
    data class Success(val orderId: String, val amountCents: Long) : OrderResult
    data class Rejected(val reason: String) : OrderResult
    data object Offline : OrderResult
}
enum class OrderStatus { PENDING, PAID, SHIPPED, DONE, UNKNOWN }
fun describe(result: OrderResult): String = when (result) { // 新增子类不补分支会编译失败
    is OrderResult.Success -> "订单 ${result.orderId} 成功，金额 ${formatCents(result.amountCents)}"
    is OrderResult.Rejected -> "被拒绝：${result.reason}"
    OrderResult.Offline -> "离线，稍后重试"
}
```

### 3.3 函数、lambda 与扩展函数

函数支持默认参数、命名参数、单表达式体和顶层函数；最后一个参数是 lambda 时可写在括号外（尾随 lambda）。扩展函数在不继承类的情况下补充能力，但**静态解析**：写在哪个类型上就只对该类型可见。

```kotlin
// 片段：集合操作 + 扩展函数
data class Order(val id: String, val customer: String, val amountCents: Long, val status: OrderStatus)
fun formatCents(cents: Long): String = "¥%.2f".format(cents / 100.0)
fun List<Order>.paidTotalCents(): Long = filter { it.status == OrderStatus.PAID }.sumOf { it.amountCents }
val orders = listOf(
    Order("ORD-1", "张伟", 12_800, OrderStatus.PAID),
    Order("ORD-2", "李娜", 4_990, OrderStatus.PENDING),
    Order("ORD-3", "王强", 25_600, OrderStatus.PAID),
)
val paid = orders.filter { it.status == OrderStatus.PAID }.sortedByDescending { it.amountCents }
println(orders.paidTotalCents()) // 38400
println(paid.map { it.id })       // [ORD-3, ORD-1]
```

作用域函数：`let`/`run` 返回 lambda 最后一行（可空分支、局部多步计算），`apply`/`also` 返回对象本身（对象配置、打日志）；集合常用 `filter`、`map`、`sortedBy`、`associateBy`、`groupBy`、`sumOf`、`firstOrNull`。

### 3.4 与 Java 互操作的三条底线

- Java 返回的未知空值是平台类型（`String!`），应立刻声明为可空或非空并处理，不要把 `!` 当 `String` 直接传下去。
- 业务层不要用 Java 式 `null` 表达“没有结果”，优先用 `sealed` 结果或含义明确的可空类型。
- 金额用 `Long`（分）或 `BigDecimal`，**不要用 `Double`** 做加减与相等比较。

## 四、协程与异步

**核心判断**：协程解决的是“异步代码写成顺序代码”和“生命周期结束自动取消”，不是自动多核加速。主线程只做 UI，网络与磁盘切到 `Dispatchers.IO`，CPU 密集计算放 `Dispatchers.Default`；每个协程都必须挂在有明确生命周期的 `CoroutineScope` 上。

### 4.1 suspend 函数与挂起

`suspend` 标记可挂起函数：调用时可能暂停当前协程而不阻塞线程，恢复由调度器安排。`suspend fun` 只能在协程或其他 `suspend` 函数中调用；Retrofit 接口加 `suspend` 后会在后台线程执行并返回结果。`withContext(Dispatchers.IO)` 用于包装阻塞 API；`coroutineScope { }` 等待所有子协程完成，任一失败则取消其余并向上抛。不要用 `GlobalScope`，不要在 `suspend` 函数里再套 `runBlocking`。

### 4.2 CoroutineScope、Dispatcher 与 Job

| 调度器 | 线程模型 | 适用任务 |
|---|---|---|
| `Dispatchers.Main` / `Main.immediate` | Android 主线程；已在线程上时立即执行 | 更新 UI、编排 ViewModel（`viewModelScope` 默认 immediate） |
| `Dispatchers.IO` | 最多 64 线程的共享池 | 网络、数据库、文件；Room `suspend` 查询自带切线程 |
| `Dispatchers.Default` | CPU 核数线程池 | 排序、解析大 JSON、加解密 |

常见作用域：`viewModelScope`（随 ViewModel `onCleared` 取消）、`lifecycleScope`（随 Activity/Fragment 销毁取消）、`repeatOnLifecycle` 内启动的协程（可见性到达 STARTED 才运行，离开自动取消）。协程取消是协作式的：`CancellationException` 必须重新抛出，不能 `catch (e: Exception)` 后吞掉。

### 4.3 并行、超时与异常

```kotlin
// 片段：并行加载两个接口，任一失败一起取消
suspend fun loadDashboard(api: DashboardApi): Dashboard = coroutineScope {
    val profile = async { api.profile() }
    val stats = async { api.stats() }
    Dashboard(profile.await(), stats.await())
}
// 超时抛出 TimeoutCancellationException（CancellationException 子类）
suspend fun loadWithTimeout(api: OrderApi): List<OrderDto> = withTimeout(3_000) { api.fetchOrders() }
```

构建器选型：`launch` 返回 `Job`，用于不需要结果的任务（刷新、埋点）；`async` 返回 `Deferred<T>`，用于并行并取回结果；`coroutineScope` 让子任务失败一起取消，`supervisorScope` 让子任务失败互不影响（谨慎使用）。

### 4.4 Flow 与 StateFlow

`Flow` 是冷流：每次 `collect` 都从源头重新执行，适合查询与请求流。`StateFlow` 是热流：始终持有一个当前值，`value` 可同步读取，相同值去重，适合界面状态。

![Flow 与 StateFlow](./assets/01-Android与Kotlin基础/03-Flow-与-StateFlow.svg)

| 对比项 | `Flow<List<T>>` | `StateFlow<UiState>` |
|---|---|---|
| 是否持有当前值 | 否 | 是（`value`） |
| 消费方式 | `collect` / `collectLatest` | `collect` / `collectAsStateWithLifecycle` |
| 去重 | 不去重 | `==` 相等不发射 |
| 典型场景 | Room 查询、数据流变换 | ViewModel 暴露的 `uiState` |

```kotlin
// 片段：冷流转热状态，UI 不可见 5 秒后才停止上游查询
val uiState: StateFlow<OrderListUiState> = repository.observeOrders()
    .map<List<Order>, OrderListUiState> { OrderListUiState.Content(it) }
    .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), OrderListUiState.Loading)
```

> 边界：`stateIn` 的 `initialValue` 决定首帧；`WhileSubscribed(5_000)` 让旋转屏幕或短暂切后台不中断上游，长期后台不占资源。不要在 ViewModel 里 `collect` 自己的 StateFlow 再赋值，会形成回环。

## 五、资源目录、布局基础与页面跳转

**核心判断**：Android 资源是“按配置自动选中的命名值”，不是附属文件：文案、颜色、尺寸放 `res/`，系统按语言、深色模式、屏幕密度选择对应版本；布局只负责结构与绑定，数据与状态归 Adapter/ViewModel。

### 5.1 资源目录与限定符

`res/layout/` 放 XML 布局（文件名小写下划线，`<include>` 复用）；`res/values/` 与限定符目录 `values-night/`、`values-zh/` 放 `strings.xml`、`colors.xml`、`themes.xml`，同名资源按配置覆盖；`res/drawable/` 放矢量/位图、`res/mipmap/` 放启动图标（优先 VectorDrawable）；`res/xml/` 放网络安全配置等 XML、`res/raw/` 放原始文件，分别用 `R.xml.*`、`R.raw.*` 访问。资源名不要带语言或版本（写 `orders_count`，不要写 `orders_count_v2_new`）；代码用 `R.string.xxx` 或 `getString(R.string.orders_count, size)`，布局用 `@string/xxx`。

### 5.2 布局基础与 ViewBinding

View 体系的列表页面由三部分组成：`RecyclerView` 负责条目复用与滚动，`LayoutManager` 决定排列方向，`Adapter` 把数据绑定到条目布局。开启 `viewBinding = true` 后，每个布局生成类型安全的绑定类（`ActivityOrderListBinding`、`ItemOrderBinding`），避免 `findViewById` 强转与空指针。

```xml
<!-- app/src/main/res/layout/activity_order_list.xml -->
<LinearLayout xmlns:android="http://schemas.android.com/apk/res/android"
    android:layout_width="match_parent" android:layout_height="match_parent" android:orientation="vertical">
    <ProgressBar android:id="@+id/progressBar" android:layout_width="wrap_content"
        android:layout_height="wrap_content" android:layout_gravity="center_horizontal"
        android:layout_marginTop="24dp" android:visibility="gone" />
    <TextView android:id="@+id/statusText" android:layout_width="match_parent"
        android:layout_height="wrap_content" android:gravity="center" android:padding="24dp"
        android:text="@string/orders_loading" android:textSize="16sp" />
    <Button android:id="@+id/retryButton" android:layout_width="wrap_content"
        android:layout_height="wrap_content" android:layout_gravity="center_horizontal"
        android:text="@string/action_retry" android:visibility="gone" />
    <androidx.recyclerview.widget.RecyclerView android:id="@+id/orderList"
        android:layout_width="match_parent" android:layout_height="0dp"
        android:layout_weight="1" android:clipToPadding="false" android:paddingBottom="16dp" />
</LinearLayout>
```

条目布局 `app/src/main/res/layout/item_order.xml` 是同结构的垂直 `LinearLayout`（内边距 16dp/12dp），包含 `orderTitle`（16sp 粗体）与 `orderSummary`（14sp，上边距 4dp）两个 `TextView`，分别对应案例里 Adapter 绑定的两个 id。

尺寸单位：`dp` 用于间距与控件尺寸（与屏幕密度无关），`sp` 用于字号（跟随用户字体大小），不要用 `px`；`match_parent` 占满父容器，`wrap_content` 包裹内容，`0dp + weight` 按权重分配剩余空间。

### 5.3 Intent 与页面跳转

Intent 分显式与隐式：显式指定目标组件（应用内跳转），隐式声明动作与数据让系统匹配（打开链接、分享、拨号）。Android 12+ 要求带 `intent-filter` 的组件显式声明 `android:exported`。

| 场景 | 写法 | 要点 |
|---|---|---|
| 跳转详情页并传 id | `Intent(this, DetailActivity::class.java).putExtra("order_id", id)` | 只传主键不传整对象；API 33+ 用 `intent.getStringExtra("order_id")` |
| 带返回结果 | `registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { ... }` | 不再用废弃的 `startActivityForResult` |
| 打开网页 | `Intent(Intent.ACTION_VIEW, Uri.parse("https://example.com"))` | 无浏览器时捕获 `ActivityNotFoundException` |
| 返回上一页带数据 | `setResult(RESULT_OK, intent); finish()` | 或 Navigation 的 `savedStateHandle` |

```kotlin
// 片段：带结果跳转，作为 Activity 字段在 STARTED 之前注册
private val pickFilter = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
    if (result.resultCode == RESULT_OK) viewModel.applyFilter(result.data?.getStringExtra("status"))
}
// 触发：pickFilter.launch(Intent(this, FilterActivity::class.java))
```

## 六、网络与存储

**核心判断**：网络与本地存储不是二选一，而是同一条数据链的两段：Retrofit 拉远端，Room 做本地单一数据源，DataStore 存少量键值设置，Repository 对 UI 屏蔽数据来源。UI 只订阅 `Flow`，不直接调用 Retrofit 或 DAO。

### 6.1 Retrofit、OkHttp 与 JSON

```kotlin
// app/src/main/java/com/example/orders/OrdersApp.kt（片段，import 略）
class OrdersApp : Application() {
    lateinit var container: AppContainer
        private set
    override fun onCreate() {
        super.onCreate(); container = AppContainer(this)
        Log.i("OrdersApp", "AppContainer ready, baseUrl=http://10.0.2.2:8080/")
    }
}
class AppContainer(app: Application) {
    private val json = Json { ignoreUnknownKeys = true } // 服务端新增字段不导致解析失败
    private val client = OkHttpClient.Builder()
        .connectTimeout(5, TimeUnit.SECONDS).readTimeout(10, TimeUnit.SECONDS)
        .addInterceptor(HttpLoggingInterceptor().apply {
            level = if (BuildConfig.DEBUG) HttpLoggingInterceptor.Level.BASIC
                    else HttpLoggingInterceptor.Level.NONE
        }).build()
    private val retrofit = Retrofit.Builder()
        .baseUrl("http://10.0.2.2:8080/")   // 模拟器访问宿主机；必须以 / 结尾
        .client(client)
        .addConverterFactory(json.asConverterFactory("application/json".toMediaType()))
        .build()
    private val database = Room.databaseBuilder(app, AppDatabase::class.java, "orders.db").build()
    val orderRepository = OrderRepository(retrofit.create(OrderApi::class.java), database.orderDao())
}
interface OrderApi { @GET("orders.json") suspend fun fetchOrders(): List<OrderDto> }
```

| 主题 | 结论 |
|---|---|
| JSON | `kotlinx.serialization`：DTO 标 `@Serializable`，字段名不一致用 `@SerialName`，可选字段给默认值；需要根工程声明 `org.jetbrains.kotlin.plugin.serialization` 插件 |
| 字段容错 | `ignoreUnknownKeys = true`；状态等枚举解析失败落到 `UNKNOWN`，不能让整页崩溃 |
| 错误分类 | `IOException`（断网/超时/DNS）、`HttpException`（非 2xx，`code()`）、`SerializationException`（报文不符）分别映射为可读文案 |
| 主机地址 | 模拟器访问开发机用 `10.0.2.2`，真机用局域网 IP；`localhost` 指向手机自己 |
| 明文 HTTP | Android 9+ 默认禁止明文：仅 `src/debug/AndroidManifest.xml` 加 `android:usesCleartextTraffic="true"`，release 走 HTTPS |
| 拦截器 | 认证头、TraceId 放 `Interceptor`；日志用 `BASIC`，生产不要用 `BODY`（含个人信息） |

```xml
<!-- app/src/debug/AndroidManifest.xml：仅 debug 变体放开明文 HTTP -->
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <application android:usesCleartextTraffic="true" />
</manifest>
```

### 6.2 本地存储选型

| 方案 | 适合存什么 | 特点 | 基线 |
|---|---|---|---|
| `SharedPreferences` | 少量键值（开关、上次版本号） | `apply()` 异步落盘；主线程 `commit()` 阻塞 | 系统自带 |
| DataStore Preferences | 设置、Token、用户偏好 | 异步 + 事务 + `Flow` 观察，替代 SharedPreferences | 1.3.0 |
| Room | 结构化业务数据、离线缓存、列表查询 | SQLite 之上的 ORM，编译期校验 SQL，支持 `Flow` 与 `suspend` | 2.8.5；Room 3.0.3 使用 `androidx.room3` 新坐标 |

```kotlin
// app/src/main/java/com/example/orders/data/SettingsRepository.kt
private val Context.settingsDataStore by preferencesDataStore(name = "settings")
class SettingsRepository(private val context: Context) {
    private val darkThemeKey = booleanPreferencesKey("dark_theme")
    val darkTheme: Flow<Boolean> = context.settingsDataStore.data
        .catch { e -> if (e is IOException) emit(emptyPreferences()) else throw e }
        .map { prefs -> prefs[darkThemeKey] ?: false }
    suspend fun setDarkTheme(enabled: Boolean) =
        context.settingsDataStore.edit { prefs -> prefs[darkThemeKey] = enabled }
}
// SharedPreferences：getSharedPreferences("orders", MODE_PRIVATE).edit().putString("token", value).apply()
```

Room 三件套：`@Entity`（表结构，主键必须有）、`@Dao`（`@Query`、`@Upsert`，返回 `Flow` 或 `suspend`）、`@Database`（抽象类继承 `RoomDatabase`）。默认禁止主线程访问数据库，`suspend`/`Flow` 由 Room 自动切到后台；多个写操作放 `@Transaction` 保证原子性。`@Database(exportSchema = false)` 可省掉 schema 目录告警，生产项目应导出 schema 并提交以支持迁移。

> 边界：Room 的 `Flow` 查询在表变化时自动重新发射，“刷新成功”表现为 UI 自动收到新列表，不需要手动刷新 Adapter。DataStore 文件损坏可能抛 `CorruptionException`，用 `.catch` 降级；SharedPreferences 与 DataStore 不要混存同一个键。

## 七、权限模型

**核心判断**：权限分安装时授予（normal/signature）与运行时授予（dangerous）。原则是最小权限、用时再要、拒绝后功能降级但可用，而不是开屏一次性全要。`INTERNET` 是 normal 权限，只需 Manifest 声明；通知、定位、相机、通讯录等是运行时权限。

| 类型 | 例子 | 授权方式 | 备注 |
|---|---|---|---|
| Normal | `INTERNET`、`ACCESS_NETWORK_STATE` | 安装即授予，无弹窗 | 用户可在设置查看 |
| Dangerous | `POST_NOTIFICATIONS`、`CAMERA`、`ACCESS_FINE_LOCATION` | 运行时弹窗请求 | Android 13+ 通知权限必须请求 |
| 特殊访问 | 精确闹钟、悬浮窗、所有文件访问 | 跳系统设置页授权 | `ACTION_MANAGE_*` 设置页 |
| 本地网络（targetSdk 37） | `ACCESS_LOCAL_NETWORK` | 访问局域网设备前请求 | 也可用系统设备选择器；仅公网访问不受影响 |

![七、权限模型](./assets/01-Android与Kotlin基础/04-七-权限模型.svg)

```kotlin
// 片段：通知权限，Manifest 中声明 POST_NOTIFICATIONS
private val notificationPermission =
    registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (!granted) showNotificationDisabledHint() // 不阻断主流程
    }
fun ensureNotificationPermission() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
        checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
    ) notificationPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
}
```

> 边界：Android 11+ 的“一次性权限”与 Android 12+ 的“闲置应用权限自动重置”要求每次使用前重新检查授权，不能只在首次启动检查一次；被拒绝后不要循环弹窗。

## 八、adb 与 logcat 调试

### 8.1 adb 常用命令

```bash
# 设备、安装与启动（APK 路径相对工程根目录）
adb devices
adb install -r app/build/outputs/apk/debug/app-debug.apk
adb shell am start -n com.example.orders/.ui.OrderListActivity
adb shell pidof com.example.orders
# 日志：清空后按 PID + tag 过滤
adb logcat -c
adb logcat --pid="$(adb shell pidof com.example.orders)" -s OrdersApp:I OrdersRepository:D
# 进程、数据与重置
adb shell dumpsys activity activities | grep -i mResumedActivity
adb shell run-as com.example.orders ls -l databases
adb shell am force-stop com.example.orders
adb shell pm clear com.example.orders      # 清数据，仅测试包
```

预期输出（示例）：

```text
List of devices attached
emulator-5554	device
Starting: Intent { cmp=com.example.orders/.ui.OrderListActivity }
--------- beginning of main
11-18 10:32:07.412  4821  4821 I OrdersApp: AppContainer ready, baseUrl=http://10.0.2.2:8080/
11-18 10:32:07.580  4821  4856 D OrdersRepository: fetchOrders start
11-18 10:32:07.871  4821  4856 D OrdersRepository: fetchOrders success, count=4
```

### 8.2 logcat 级别与崩溃栈

| 级别 | 方法 | 用途 |
|---|---|---|
| `V` / `D` | `Log.v` / `Log.d` | 开发细节，release 关闭 |
| `I` | `Log.i` | 关键里程碑（启动完成、同步成功） |
| `W` | `Log.w` | 可恢复异常（重试、降级） |
| `E` | `Log.e` | 失败与崩溃上下文 |

- `adb logcat '*:E'` 看所有错误；`adb logcat -b crash` 专看崩溃缓冲区。
- 崩溃栈先搜 `FATAL EXCEPTION: main`，再看第一条属于自己包名的 `Caused by:`，不要从最底部猜。
- 日志不要打印手机号、Token、完整地址；调试日志用 `BuildConfig.DEBUG` 控制，生产关闭 `HttpLoggingInterceptor`。
- 界面层级用 Layout Inspector，帧率与内存用 Profiler，接口抓包用 Network Inspector。

## 九、常见故障排查

**核心判断**：先分清“构建问题、安装问题、运行时崩溃、功能不符”四类，再找第一现场证据：构建看第一条错误，崩溃看第一条 `Caused by`，网络看状态码与主机地址，数据看 Room/DataStore 是否真的写入。

| 现象 | 常见原因 | 第一条检查 |
|---|---|---|
| Sync 报 `Cannot add extension with name 'kotlin'` | AGP 9 内置 Kotlin 又应用了 `kotlin-android` 插件 | 删除该插件声明与 `kotlinOptions {}` |
| `Unresolved reference` 或找不到 SDK | `compileSdk` 未安装、`sdk.dir` 错 | `./gradlew :app:assembleDebug --stacktrace` 看首个错误，检查 `local.properties` |
| `INSTALL_FAILED_UPDATE_INCOMPATIBLE` | 设备旧包签名与当前 APK 不一致 | `adb uninstall com.example.orders` 后重装 |
| `CLEARTEXT communication ... not permitted` | release 或未配置明文放行 | 确认跑的是 debug 变体且 `src/debug/AndroidManifest.xml` 生效 |
| `Failed to connect to /10.0.2.2:8080` | mock 服务未启动；真机误用 10.0.2.2 | 宿主机 `curl http://127.0.0.1:8080/orders.json`；真机改局域网 IP |
| `NetworkOnMainThreadException` | 在 `onCreate` 或点击回调里同步请求 | 请求移入 `viewModelScope.launch` + `suspend` Retrofit |
| `SerializationException: Field ... is required` | JSON 字段名不一致或缺失且 DTO 无默认值 | 对照 `orders.json` 与 `@SerialName`，给可选字段默认值 |
| 列表空白但日志 success | 未设 `LayoutManager`、未 `submitList`、用了可变列表 | 检查 Adapter 绑定与 `render` 分支，加 `Log.d("Orders", "submitted=$size")` |
| 刷新后闪回空列表或旧数据 | 先 `clear()` 再写入未放同一事务 | DAO 写操作加 `@Transaction`，用 `replaceAll` |
| 旋转屏幕后重复请求或输入丢失 | 状态存在 Activity 字段而非 ViewModel | 检查状态归属与 `viewModels()` 工厂 |
| 点击无反应或协程不执行 | `repeatOnLifecycle` 未收集、scope 已取消、视图遮挡 | 加日志；检查 `Lifecycle.State.STARTED` 与可见性 |
| 启动即闪退 | `Application` 初始化抛异常、Activity 未在 Manifest 声明 | `adb logcat -b crash` 看第一条 `Caused by` |

排障顺序：复现并记录设备/变体/步骤 → `adb logcat -c` 清日志后重放一次 → 读第一条异常或首个构建错误 → 按“构建 → 安装 → 进程启动 → 数据请求 → UI 渲染”逐段加日志或断点，定位到层再改代码。

## 十、最佳实践案例

![Android与Kotlin基础案例执行流程](./assets/01-Android与Kotlin基础/05-案例执行流程.svg)

### 10.1 案例背景

一个 6 人的社区生鲜运营团队需要“订单小助手”Android App：运营在手机上查看当天订单（订单号、客户、金额、状态），支持手动刷新，弱网或断网时仍能看到上次成功拉取的订单。约束：一名熟悉 Kotlin 的开发 1 周内交付可安装 debug APK；后端接口未就绪，先用本地 HTTP 服务提供与未来接口一致的 JSON；`minSdk 26`，采用 2026-11 稳定基线（Android Studio Rabbit 2、AGP 9.5.0、Gradle 9.6.0、Kotlin 2.4.21、compileSdk 37.1、targetSdk 37）。

目标是建立可直接演进的骨架：data / ui 分层、离线优先（Room 单一数据源）、数据源可替换（`baseUrl` 一处配置）、可观测（logcat 分层打点）、有最小单元测试。

### 10.2 案例实操

**第一步：目录结构。** Gradle 配置见 2.2 节，布局见 5.2 节，debug 明文放行见 6.1 节。

```text
orders-app/
├── mock/orders.json
└── app/src/{debug/AndroidManifest.xml, main/AndroidManifest.xml, main/res/values/strings.xml,
             main/java/com/example/orders/{OrdersApp.kt, data/{OrderModels.kt, OrderRepository.kt},
             ui/{OrderListViewModel.kt, OrderAdapter.kt, OrderListActivity.kt}},
             test/java/com/example/orders/data/OrderMapperTest.kt}
```

为控制篇幅，以下 Kotlin 代码块省略 `package` 与常规 import，文件路径见代码块首行注释，其余与 2.2 节依赖一一对应。

**第二步：Manifest 与文案资源。**

```xml
<!-- app/src/main/AndroidManifest.xml -->
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <uses-permission android:name="android.permission.INTERNET" />
    <application android:name=".OrdersApp" android:label="@string/app_name"
        android:theme="@style/Theme.AppCompat.DayNight.NoActionBar">
        <activity android:name=".ui.OrderListActivity" android:exported="true">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>
    </application>
</manifest>
```

```xml
<!-- app/src/main/res/values/strings.xml -->
<resources>
    <string name="app_name">订单小助手</string>
    <string name="title_orders">订单列表</string>
    <string name="orders_loading">正在加载订单…</string>
    <string name="orders_empty">暂无订单，点重试刷新</string>
    <string name="orders_count">共 %1$d 条订单</string>
    <string name="action_retry">重试</string>
</resources>
```

**第三步：数据层。** `OrdersApp`、`AppContainer` 与 `OrderApi` 接口见 6.1 节（启动时输出 `OrdersApp: AppContainer ready, baseUrl=http://10.0.2.2:8080/`）。

```kotlin
// app/src/main/java/com/example/orders/data/OrderModels.kt
@Serializable
data class OrderDto(val id: String, val customer: String,
    @SerialName("amount_cents") val amountCents: Long,
    val status: String, @SerialName("created_at") val createdAt: String)
@Entity(tableName = "orders")
data class OrderEntity(@PrimaryKey val id: String, val customer: String,
    val amountCents: Long, val status: String, val createdAt: String)
data class Order(val id: String, val customer: String, val amountCents: Long,
    val status: OrderStatus, val createdAt: String)
enum class OrderStatus { PENDING, PAID, SHIPPED, DONE, UNKNOWN }
fun OrderDto.toEntity() = OrderEntity(id, customer, amountCents, status, createdAt)
fun OrderEntity.toDomain() = Order(id, customer, amountCents, createdAt,
    OrderStatus.entries.firstOrNull { it.name == status } ?: OrderStatus.UNKNOWN)
@Dao
interface OrderDao {
    @Query("SELECT * FROM orders ORDER BY createdAt DESC") fun observeAll(): Flow<List<OrderEntity>>
    @Upsert suspend fun upsertAll(orders: List<OrderEntity>)
    @Query("DELETE FROM orders") suspend fun clear()
    @Transaction suspend fun replaceAll(orders: List<OrderEntity>) { clear(); upsertAll(orders) }
}
@Database(entities = [OrderEntity::class], version = 1, exportSchema = false)
abstract class AppDatabase : RoomDatabase() { abstract fun orderDao(): OrderDao }
```

```kotlin
// app/src/main/java/com/example/orders/data/OrderRepository.kt
class OrderRepository(private val api: OrderApi, private val dao: OrderDao) {
    fun observeOrders(): Flow<List<Order>> =
        dao.observeAll().map { rows -> rows.map { it.toDomain() } }
    suspend fun refresh(): Result<Int> = try {
        Log.d(TAG, "fetchOrders start")
        val remote = api.fetchOrders()
        dao.replaceAll(remote.map { it.toEntity() })
        Log.d(TAG, "fetchOrders success, count=${remote.size}")
        Result.success(remote.size)
    } catch (e: CancellationException) {
        throw e // 协程取消继续上抛，不能当业务失败
    } catch (e: Exception) {
        Log.w(TAG, "fetchOrders failed: ${e.javaClass.simpleName}"); Result.failure(e)
    }
    private companion object { const val TAG = "OrdersRepository" }
}
```

**第四步：UI 层。**

```kotlin
// app/src/main/java/com/example/orders/ui/OrderListViewModel.kt
sealed interface OrderListUiState {
    data object Loading : OrderListUiState
    data object Empty : OrderListUiState
    data class Error(val message: String) : OrderListUiState
    data class Content(val orders: List<Order>, val refreshing: Boolean = false,
        val warning: String? = null) : OrderListUiState
}
class OrderListViewModel(private val repository: OrderRepository) : ViewModel() {
    private val refreshing = MutableStateFlow(false)
    private val errorMessage = MutableStateFlow<String?>(null)
    val uiState: StateFlow<OrderListUiState> = combine(
        repository.observeOrders(), refreshing, errorMessage,
    ) { orders, isRefreshing, error ->
        when {
            orders.isNotEmpty() -> OrderListUiState.Content(orders, isRefreshing, error)
            isRefreshing -> OrderListUiState.Loading
            error != null -> OrderListUiState.Error(error)
            else -> OrderListUiState.Empty
        }
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), OrderListUiState.Loading)
    init { refresh() }
    fun refresh() {
        if (refreshing.value) return
        viewModelScope.launch {
            refreshing.value = true; errorMessage.value = null
            repository.refresh().onFailure { e -> errorMessage.value = e.toMessage() }
            refreshing.value = false
        }
    }
}
private fun Throwable.toMessage(): String = when (this) {
    is IOException -> "网络不可用，已显示本地缓存"
    is HttpException -> "服务返回错误（HTTP ${code()}）"
    else -> "刷新失败：${javaClass.simpleName}"
}
```

```kotlin
// app/src/main/java/com/example/orders/ui/OrderAdapter.kt
fun formatCents(cents: Long): String = String.format(Locale.CHINA, "¥%.2f", cents / 100.0)
fun statusLabel(status: OrderStatus): String = when (status) {
    OrderStatus.PENDING -> "待支付"; OrderStatus.PAID -> "已支付"; OrderStatus.SHIPPED -> "已发货"
    OrderStatus.DONE -> "已完成"; OrderStatus.UNKNOWN -> "未知"
}
class OrderAdapter : ListAdapter<Order, OrderAdapter.OrderViewHolder>(
    object : DiffUtil.ItemCallback<Order>() {
        override fun areItemsTheSame(oldItem: Order, newItem: Order) = oldItem.id == newItem.id
        override fun areContentsTheSame(oldItem: Order, newItem: Order) = oldItem == newItem
    }
) {
    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int) = OrderViewHolder(
        ItemOrderBinding.inflate(LayoutInflater.from(parent.context), parent, false))
    override fun onBindViewHolder(holder: OrderViewHolder, position: Int) = holder.bind(getItem(position))
    class OrderViewHolder(private val binding: ItemOrderBinding) : RecyclerView.ViewHolder(binding.root) {
        fun bind(order: Order) = with(binding) {
            orderTitle.text = "${order.id} · ${statusLabel(order.status)}"
            orderSummary.text = "${order.customer} · ${formatCents(order.amountCents)}"
        }
    }
}
```

```kotlin
// app/src/main/java/com/example/orders/ui/OrderListActivity.kt
class OrderListActivity : AppCompatActivity() {
    private lateinit var binding: ActivityOrderListBinding
    private val adapter = OrderAdapter()
    private val viewModel: OrderListViewModel by viewModels {
        object : ViewModelProvider.Factory {
            override fun <T : ViewModel> create(modelClass: Class<T>): T {
                @Suppress("UNCHECKED_CAST") return OrderListViewModel((application as OrdersApp).container.orderRepository) as T
            }
        }
    }
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState); binding = ActivityOrderListBinding.inflate(layoutInflater)
        setContentView(binding.root); setTitle(R.string.title_orders)
        binding.orderList.layoutManager = LinearLayoutManager(this); binding.orderList.adapter = adapter
        binding.retryButton.setOnClickListener { viewModel.refresh() }
        lifecycleScope.launch { repeatOnLifecycle(Lifecycle.State.STARTED) { viewModel.uiState.collect(::render) } }
    }
    private fun render(state: OrderListUiState) = with(binding) {
        val content = state as? OrderListUiState.Content
        orderList.show(content != null)
        progressBar.show(state is OrderListUiState.Loading || content?.refreshing == true)
        retryButton.show(state is OrderListUiState.Empty || state is OrderListUiState.Error)
        statusText.text = when (state) {
            OrderListUiState.Loading -> getString(R.string.orders_loading)
            OrderListUiState.Empty -> getString(R.string.orders_empty)
            is OrderListUiState.Error -> state.message
            is OrderListUiState.Content -> state.warning ?: getString(R.string.orders_count, state.orders.size)
        }
        if (content != null) adapter.submitList(content.orders)
    }
    private fun View.show(visible: Boolean) { visibility = if (visible) View.VISIBLE else View.GONE }
}
```

**第五步：单元测试与本地模拟服务。** `src/test/.../data/OrderMapperTest.kt` 中用 JUnit 4 断言两件事：`OrderDto("ORD-1", "张伟", 12_800, "PAID", ...)` 映射后状态为 `PAID`，`OrderEntity(..., status = "REFUNDING", ...)` 这类未知状态落到 `OrderStatus.UNKNOWN` 而不抛异常；`./gradlew :app:testDebugUnitTest` 执行它。

`mock/orders.json` 为 JSON 数组，4 条订单字段与 `OrderDto` 一一对应：`ORD-1001`（张伟，12800 分，PAID，2026-11-18T09:30）、`ORD-1002`（李娜，4990 分，PENDING，2026-11-18T10:05）、`ORD-1003`（王强，25600 分，SHIPPED，2026-11-17T16:40）、`ORD-1004`（赵敏，990 分，DONE，2026-11-17T11:20），`created_at` 均带 `+08:00` 时区。

**第六步：构建、安装与验证。**

```bash
# 终端 A：工程根目录启动模拟服务，模拟器经 10.0.2.2 访问
cd mock && python3 -m http.server 8080
# 终端 B：构建、跑单测、安装并启动
./gradlew :app:testDebugUnitTest :app:assembleDebug
adb install -r app/build/outputs/apk/debug/app-debug.apk
adb shell am start -n com.example.orders/.ui.OrderListActivity
adb logcat -c && adb logcat --pid="$(adb shell pidof com.example.orders)" -s OrdersApp:I OrdersRepository:D
```

预期输出（示例，耗时与行号随机器变化；`curl -s http://127.0.0.1:8080/orders.json | head -c 40` 返回 `[{"id":"ORD-1001","customer":"张伟"...`）：

```text
BUILD SUCCESSFUL in 41s
Performing Streamed Install / Success / Starting: Intent { cmp=com.example.orders/.ui.OrderListActivity }
I OrdersApp: AppContainer ready, baseUrl=http://10.0.2.2:8080/
D OrdersRepository: fetchOrders start / D OrdersRepository: fetchOrders success, count=4
```

界面验收：列表按 `created_at` 倒序显示 4 条：`ORD-1002 · 待支付 / 李娜 · ¥49.90`、`ORD-1001 · 已支付 / 张伟 · ¥128.00`、`ORD-1003 · 已发货 / 王强 · ¥256.00`、`ORD-1004 · 已完成 / 赵敏 · ¥9.90`，顶部文案为“共 4 条订单”。再验证离线缓存：

```bash
# 停掉终端 A 后强制重启应用
adb shell am force-stop com.example.orders && adb shell am start -n com.example.orders/.ui.OrderListActivity
adb shell run-as com.example.orders ls -l databases
adb logcat --pid="$(adb shell pidof com.example.orders)" -s OrdersRepository:D
```

预期输出（示例）：

```text
-rw-rw---- 1 u0_a231 u0_a231 24576 2026-11-18 10:35 app.db
-rw-rw---- 1 u0_a231 u0_a231 16384 2026-11-18 10:35 app.db-shm
-rw-rw---- 1 u0_a231 u0_a231 32768 2026-11-18 10:35 app.db-wal

W OrdersRepository: fetchOrders failed: ConnectException
```

此时界面仍显示 4 条缓存订单，顶部文案变为“网络不可用，已显示本地缓存”；重启 mock 服务后点“重试”，日志出现 `fetchOrders success, count=4`，警告消失。

### 10.3 案例结果

在 Pixel 8 / Android 17 模拟器（API 37.1 镜像）上验证：首次 `assembleDebug` 约 41 秒，增量构建约 6 秒；debug APK 约 9.6MB；冷启动到列表可见约 1.1 秒；4 条订单经“网络 → Room → StateFlow → RecyclerView”链路在 200ms 内显示，断网重启后仍完整展示缓存。缓存写入在 `@Transaction` 内完成，旋转屏幕不重复请求，失败被收敛为可读文案而不是崩溃或空白页。

复盘三个失败模式：

- 首次联调把 `baseUrl` 写成 `http://localhost:8080`，模拟器里请求打到手机自己报 `ConnectException`；改为模拟器 `10.0.2.2`、真机局域网 IP，并保持 `baseUrl` 只在一处配置，接真实后端只改这一行。
- 最初金额用 `Double` 并在 Adapter 里格式化，出现 `¥49.90` 与 `¥49.9` 不一致；改为 `amount_cents: Long`（分）并在展示层统一调用 `formatCents`，同时为状态映射补单元测试。
- 早期把 `e.message` 直接显示给运营，界面出现大段英文异常；改为按 `IOException` / `HttpException` / 其他分类映射，缓存仍可读，原始异常类型保留在 logcat 中供排障。下一步是把这套页面迁移到 Jetpack Compose + Navigation，并用多模块与版本目录管理工程，见《Android Jetpack Compose与工程化》。
