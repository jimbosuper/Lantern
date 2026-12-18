---
title: "Android Jetpack Compose与工程化"
category: "08-移动端"
---

# Android Jetpack Compose与工程化

> 这篇从声明式 UI 与 View 体系的差异讲起，经过最小 Compose 工程与版本基线、Composable 与 Modifier、Material3 主题、状态与重组、ViewModel 与 StateFlow、Navigation Compose、Repository 数据层、测试基础、多模块与版本目录、Build Variant、签名、AAB/R8 与 CI 构建，最后落到性能排障与一个多页面订单/巡检 App 的完整案例。

> 学完能用 Compose 搭出可重组、可测试的多页面应用，把状态、导航和数据层按单向数据流拆开，并用 Gradle 版本目录、多模块、Flavor、签名、R8 和 CI 稳定产出可追溯的 AAB/APK。

## 一、Jetpack Compose 与 View 体系

![Android Jetpack Compose与工程化技术全景](./assets/02-Android%20Jetpack%20Compose与工程化/01-技术全景.svg)

**核心判断**：Compose 用“状态 → UI 的函数映射 + 重组”替代“View 树 + 命令式修改”。它不是把 XML 换成 Kotlin 写法，而是换了一套模型：界面是状态的函数，状态变了只需重新执行读取了该状态的函数，框架负责比较与更新。

> 版本基线（2026-11）：Android Studio Rabbit 2 | 2026.2.2（Patch 3，2026-11-25；Rabbit 3 于 2026-12-07 转稳定）、AGP 9.5.x、Gradle 9.6.0、JDK 17 最低（推荐 21 LTS）、Kotlin 2.4.21、Compose BOM `2026.11.01`（Compose 1.13、Material3 1.5.0，要求 Kotlin 2.2+ 与 `compileSdk 37.1`）、`compileSdk 37.1 / targetSdk 37 / minSdk 26`。AGP 9 内置 Kotlin，Compose 模块只需额外应用 `org.jetbrains.kotlin.plugin.compose`（版本与 Kotlin 一致）。BOM `2026.12.00` 与 Kotlin 2.5.0 已于 2026-12 发布，基线仍固定在 2026-11 的稳定组合。

### 1.1 View 体系与 Compose 的差异

| 维度 | View 体系（XML + View/ViewBinding） | Jetpack Compose |
|---|---|---|
| 界面描述 | XML 布局树 + Activity/Fragment 命令式修改 View | `@Composable` 函数按状态生成节点树 |
| 状态更新 | `textView.text = ...`、`adapter.submitList` | 修改 State，读取它的函数自动重组 |
| 列表 | `RecyclerView` + `Adapter` + `ViewHolder` + DiffUtil | `LazyColumn` + `items(key)`，复用由框架管理 |
| 布局与样式 | XML 属性、主题、style | Kotlin 代码 + `Modifier` 链 + `MaterialTheme` |
| 测试 | Espresso / UIAutomator | Compose UI Test（`onNodeWithText` 等，语义树驱动） |
| 增量迁移 | — | `AndroidView` 包裹 WebView/地图，老页面可继续用 View |

### 1.2 Compose 运行模型：组合、重组、布局与绘制

Compose 一帧分三个阶段：**组合（Composition）** 执行 `@Composable` 生成节点树；**布局（Layout）** 测量与摆放；**绘制（Draw）** 提交到图形层上屏。运行时维护快照状态（snapshot state），当 `State` 写入新值时，只有读取过它的重组作用域被标记失效，下一帧重新执行该函数并按位置比较新旧节点。

![Compose 运行模型：组合、重组、布局与绘制](./assets/02-Android%20Jetpack%20Compose与工程化/02-Compose-运行模型-组合-重组-布.svg)

Kotlin 2.x 的 Compose 编译器默认启用强跳过（strong skipping）：参数为不稳定类型时按实例引用比较，减少无谓重组，但**引用变了仍会重组**，所以不要把大列表每次重建出新实例再传下去（见第四章）。Compose 1.13 还把 `FlexBox`、`Grid` 等布局组件转为稳定，Material3 1.5.0 的 Expressive 组件大部分转为稳定。

### 1.3 互操作与边界

地图、WebView、相机预览等仍用 View 实现，通过 `AndroidView(factory = { ... })` 嵌入 Compose（反向用 `ComposeView`）。新页面优先 Compose，老页面按页面迁移，不要在一个页面里同时维护两套状态；Android Studio Rabbit 3 提供 “AI > Migrate to Compose” 的 XML 迁移工具，但结果仍需人工审查与回归。Compose 1.13 周期官方把 Compose 版 `ConstraintLayout`/`MotionLayout` 列入弃用方向，新布局优先用 `Column`/`Row`/`Box`、`LazyColumn` 与稳定的 `FlexBox`/`Grid`。

> 边界：Compose 不是“性能自动更好”。把网络请求、大列表排序、字符串拼接放进 `@Composable` 函数体，或把不稳定对象作为参数反复传入，都会比重组前更慢。Compile 期与运行期规则见第九、十章。

## 二、最小 Compose 工程与版本基线

**核心判断**：Compose 工程的核心是“版本对齐”：AGP、Kotlin、Compose 编译器插件、Compose BOM、`compileSdk` 五者互相约束，任何一条链升级错了都表现为 Sync 失败或运行期崩溃。用 Version Catalog（`gradle/libs.versions.toml`）把版本集中到一处，是后续多模块的前提。

### 2.1 版本矩阵（2026-11）

| 基线项 | 版本 | 约束与说明 |
|---|---|---|
| Studio / AGP / Gradle | Rabbit 2 2026.2.2 Patch 3 / 9.5.x / 9.6.0 | AGP 9.5 默认 Gradle 9.6.0、JDK 17、Build Tools 36.0.0，最高 API 37 |
| Kotlin 与 Compose 编译器 | 2.4.21 | `org.jetbrains.kotlin.plugin.compose` 版本必须等于 Kotlin；AGP 9 不再应用 `kotlin-android` |
| Compose BOM | `2026.11.01` | Compose 1.13.0、Material3 1.5.0、material-icons 1.7.8；要求 Kotlin 2.2+ 与 `compileSdk 37.1` |
| SDK | compileSdk 37.1 / targetSdk 37 / minSdk 26 | `minorApiLevel = 1` 需要 AGP 9.3.1+ 与 Studio Quail 4+；依赖版本集中在 `libs.versions.toml`（见 2.2 节，含 Room 2.8.5、DataStore 1.3.0、Retrofit 3.0.0、OkHttp 5.5.1、Navigation 2.10.2、KSP 2.3.15 等） |

### 2.2 工程结构、版本目录与最小构建

```text
fieldops/{settings.gradle.kts, build.gradle.kts, gradle.properties}   # 根配置
├── gradle/{libs.versions.toml, wrapper/gradle-wrapper.properties}    # 版本目录；gradle-9.6.0-bin.zip
└── app/{build.gradle.kts, src/main/{AndroidManifest.xml, java/com/example/fieldops/, res/values/}}
```

`settings.gradle.kts` 声明 `pluginManagement` 与 `dependencyResolutionManagement` 仓库（`google()`、`mavenCentral()`）、`rootProject.name = "fieldops"`、`include(":app")`（多模块见 8.1 节）；根 `build.gradle.kts` 只用 `alias(libs.plugins.android.application / android.library / kotlin.compose / kotlin.serialization / ksp) apply false` 声明插件，不写具体版本。`gradle.properties` 至少配置 `org.gradle.jvmargs=-Xmx3g -Dfile.encoding=UTF-8`、`org.gradle.caching=true`、`org.gradle.configuration-cache=true`、`android.useAndroidX=true`。

```toml
# gradle/libs.versions.toml
[versions]
agp = "9.5.0"
kotlin = "2.4.21"
ksp = "2.3.15"
composeBom = "2026.11.01"
activityCompose = "1.13.0"
lifecycle = "2.11.1"
navigationCompose = "2.10.2"
room = "2.8.5"
datastore = "1.3.0"
coroutines = "1.11.0"
serializationJson = "1.13.0"
retrofit = "3.0.0"
okhttp = "5.5.1"
junit = "4.13.2"
androidxTestExtJunit = "1.3.0"
turbine = "1.2.1"

[libraries]
androidx-activity-compose = { module = "androidx.activity:activity-compose", version.ref = "activityCompose" }
androidx-lifecycle-viewmodel-compose = { module = "androidx.lifecycle:lifecycle-viewmodel-compose", version.ref = "lifecycle" }
androidx-lifecycle-runtime-compose = { module = "androidx.lifecycle:lifecycle-runtime-compose", version.ref = "lifecycle" }
androidx-navigation-compose = { module = "androidx.navigation:navigation-compose", version.ref = "navigationCompose" }
androidx-compose-bom = { module = "androidx.compose:compose-bom", version.ref = "composeBom" }
androidx-compose-ui = { module = "androidx.compose.ui:ui" }
androidx-compose-ui-tooling = { module = "androidx.compose.ui:ui-tooling" }
androidx-compose-ui-tooling-preview = { module = "androidx.compose.ui:ui-tooling-preview" }
androidx-compose-ui-test-junit4 = { module = "androidx.compose.ui:ui-test-junit4" }
androidx-compose-ui-test-manifest = { module = "androidx.compose.ui:ui-test-manifest" }
androidx-compose-material3 = { module = "androidx.compose.material3:material3" }
androidx-compose-material-icons-core = { module = "androidx.compose.material:material-icons-core" }
androidx-room-runtime = { module = "androidx.room:room-runtime", version.ref = "room" }
androidx-room-ktx = { module = "androidx.room:room-ktx", version.ref = "room" }
androidx-room-compiler = { module = "androidx.room:room-compiler", version.ref = "room" }
androidx-datastore-preferences = { module = "androidx.datastore:datastore-preferences", version.ref = "datastore" }
kotlinx-coroutines-android = { module = "org.jetbrains.kotlinx:kotlinx-coroutines-android", version.ref = "coroutines" }
kotlinx-coroutines-test = { module = "org.jetbrains.kotlinx:kotlinx-coroutines-test", version.ref = "coroutines" }
kotlinx-serialization-json = { module = "org.jetbrains.kotlinx:kotlinx-serialization-json", version.ref = "serializationJson" }
retrofit = { module = "com.squareup.retrofit2:retrofit", version.ref = "retrofit" }
retrofit-kotlinx-serialization = { module = "com.squareup.retrofit2:converter-kotlinx-serialization", version.ref = "retrofit" }
okhttp = { module = "com.squareup.okhttp3:okhttp", version.ref = "okhttp" }
junit = { module = "junit:junit", version.ref = "junit" }
androidx-test-ext-junit = { module = "androidx.test.ext:junit", version.ref = "androidxTestExtJunit" }
turbine = { module = "app.cash.turbine:turbine", version.ref = "turbine" }

[plugins]
android-application = { id = "com.android.application", version.ref = "agp" }
android-library = { id = "com.android.library", version.ref = "agp" }
kotlin-compose = { id = "org.jetbrains.kotlin.plugin.compose", version.ref = "kotlin" }
kotlin-serialization = { id = "org.jetbrains.kotlin.plugin.serialization", version.ref = "kotlin" }
ksp = { id = "com.google.devtools.ksp", version.ref = "ksp" }
```

```kotlin
// app/build.gradle.kts（最小 Compose 工程；Flavor、签名、R8 在第八章叠加）
plugins { alias(libs.plugins.android.application); alias(libs.plugins.kotlin.compose) }
android {
    namespace = "com.example.fieldops"
    compileSdk { version = release(37) { minorApiLevel = 1 } }
    defaultConfig {
        applicationId = "com.example.fieldops"; minSdk = 26; targetSdk = 37
        versionCode = 1; versionName = "1.0.0"
    }
    buildTypes { release { isMinifyEnabled = false } }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    buildFeatures { compose = true; buildConfig = true }
}
kotlin { compilerOptions { jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17 } }
dependencies {
    implementation(platform(libs.androidx.compose.bom)); androidTestImplementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.lifecycle.viewmodel.compose); implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(libs.androidx.compose.ui); implementation(libs.androidx.compose.material3)
    implementation(libs.androidx.compose.material.icons.core); implementation(libs.androidx.compose.ui.tooling.preview)
    debugImplementation(libs.androidx.compose.ui.tooling)
    androidTestImplementation(libs.androidx.compose.ui.test.junit4); debugImplementation(libs.androidx.compose.ui.test.manifest)
}
```

```bash
# 工程根目录：fieldops/
./gradlew --version && ./gradlew :app:assembleDebug
```

预期输出（节选，示例）：`Gradle 9.6.0`、`Kotlin: 2.4.21`、`JVM: 21.0.x`，任务 `:app:compileDebugKotlin` 与 `:app:assembleDebug` 执行后以 `BUILD SUCCESSFUL in 38s` 结束。

### 2.3 最小入口：ComponentActivity、setContent 与 Preview

```kotlin
// app/src/main/java/com/example/fieldops/MainActivity.kt
class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge(); setContent { FieldOpsTheme { FieldOpsApp() } }
    }
}
```

> 边界：AGP 9 下不要再添加 `org.jetbrains.kotlin.android`，否则报 `Cannot add extension with name 'kotlin'`；Compose 模块必须应用 `kotlin.compose` 插件，否则 `@Composable` 函数编译报 “Composable invocations can only happen from the context of a @Composable function” 或插件缺失错误。BOM 只管理 Compose 库版本，不自动引入依赖，每个 Compose 库仍需单独声明。

## 三、Compose 基础：Composable、Modifier、布局与 Material3

**核心判断**：Composable 是“接收不可变参数、返回 UI”的函数；Modifier 是“修饰当前元素的链”，顺序决定尺寸、点击区与绘制结果；布局用 `Column`/`Row`/`Box`/`LazyColumn` 组合，而不是套 XML。

### 3.1 @Composable 约定与 Preview

- 函数名用大驼峰、返回 `Unit`；`modifier: Modifier = Modifier` 放第一个可选参数，便于调用方定制。Composable 可在 `if/for` 中调用，但不能在普通回调里直接调用，回调中启动挂起任务用 `rememberCoroutineScope()`。
- `@Preview` 函数私有、无参数，只用于 Android Studio 预览与截图测试，不参与正式运行。

```kotlin
// app/src/main/java/com/example/fieldops/ui/OrderStatusBadge.kt
@Composable
fun OrderStatusBadge(label: String, modifier: Modifier = Modifier) {
    Surface(modifier, shape = MaterialTheme.shapes.small, color = MaterialTheme.colorScheme.primaryContainer) {
        Text(label, style = MaterialTheme.typography.labelMedium, modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp))
    }
}
@Preview(showBackground = true) @Composable
private fun Preview() { FieldOpsTheme { OrderStatusBadge("待巡检") } }
```

### 3.2 Modifier：顺序就是语义

```kotlin
// 先 size 后 padding：外框 120dp，内容内缩 16dp，点击区 120dp
Text("A", Modifier.size(120.dp).padding(16.dp).background(Color.LightGray).clickable { })
// 先 padding 后 size：先向外占 16dp，再要求内容 120dp，点击区包含 padding
Text("B", Modifier.padding(16.dp).size(120.dp).background(Color.LightGray).clickable { })
```

| Modifier | 作用 | 常见坑 |
|---|---|---|
| `fillMaxSize` / `fillMaxWidth(fraction)` / `size` / `height` | 尺寸约束 | 在 `LazyColumn` 子项里写 `fillMaxHeight()` 会占满可视高度 |
| `padding` / `offset` | 内边距 / 偏移绘制 | `offset` 不改变布局占位，可能被裁剪；先 `background` 后 `clip` 背景不会被裁 |
| `clickable` / `combinedClickable` | 点击与无障碍语义 | 放在 `padding` 之后点击区不含内边距 |
| `weight` / `verticalScroll` | 按比例分配剩余空间 / 滚动 | `weight` 只能用于 `Row`/`Column` 直接子项；同方向嵌套滚动抛 `IllegalStateException` |

### 3.3 布局与 LazyColumn

```kotlin
// 片段：Scaffold + Column/Row/Box
Scaffold(topBar = { TopAppBar(title = { Text("订单") }) }) { padding ->
    Column(Modifier.fillMaxSize().padding(padding).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Row(Modifier.fillMaxWidth(), Arrangement.SpaceBetween) { Text("今日巡检", style = MaterialTheme.typography.titleLarge); OrderStatusBadge("4 单") }
        Box(Modifier.fillMaxWidth().height(8.dp).background(MaterialTheme.colorScheme.surfaceVariant))
    }
}
```

```kotlin
// 片段：LazyColumn 列表，key 保证增删与滚动位置正确
LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
    items(items = orders, key = { it.id }, contentType = { "order" }) { order ->
        OrderRow(order = order, onClick = { onOrderClick(order.id) })
    }
}
```

`LazyColumn` 只组合可见项，适合长列表；`items` 的 `key` 必须稳定且唯一（用业务 id，不要用下标），否则删除条目后状态错位、动画异常。条目内部不要嵌套同方向可滚动容器；列表头部用 `item { }`，分组用 `stickyHeader`。

### 3.4 Material3 主题与深色模式

Material3 1.5.0（2026-11）把大部分 Expressive 组件（`ButtonGroup`、`SplitButton`、`WavyProgressIndicator` 等）转为稳定，Material2 不再积极维护。主题只写一处：`MaterialTheme(colorScheme, typography, shapes)`。

```kotlin
// app/src/main/java/com/example/fieldops/ui/theme/Theme.kt
private val LightColors = lightColorScheme(primary = Color(0xFF1B5E20), secondary = Color(0xFF4C662B))
private val DarkColors = darkColorScheme(primary = Color(0xFF9BD48C), secondary = Color(0xFFB5CC94))
@Composable
fun FieldOpsTheme(darkTheme: Boolean = isSystemInDarkTheme(), dynamicColor: Boolean = true, content: @Composable () -> Unit) {
    val context = LocalContext.current
    val colorScheme = when {
        dynamicColor && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S -> if (darkTheme) dynamicDarkColorScheme(context) else dynamicLightColorScheme(context)
        darkTheme -> DarkColors
        else -> LightColors
    }
    MaterialTheme(colorScheme = colorScheme, typography = Typography(), content = content)
}
```

`dynamicColor` 只在 Android 12+ 生效（取用户壁纸色），品牌色要求严格时可关闭；`Scaffold` 的 `paddingValues` 必须被页面根内容消费，否则内容会被状态栏/TopAppBar 遮挡（Android 15+ 默认 edge-to-edge）。

## 四、状态与重组

**核心判断**：Compose 里“状态变了 UI 不更新”几乎只有三类原因：状态不是 Compose State、读状态的位置不在重组作用域内、对象每次都是新实例导致重组无法跳过或过度重组。状态归属遵循单向数据流：状态向下流、事件向上抛，业务状态归 ViewModel，纯 UI 状态可留在组合内。

### 4.1 remember、mutableStateOf 与派生状态

```kotlin
// 片段：三种常见状态持有方式
var query by rememberSaveable { mutableStateOf("") }                  // 跨配置变更与进程重建
val isSearching by remember { derivedStateOf { query.isNotBlank() } }  // 由 query 派生，不重复存
val visibleOrders = remember(orders, query) {                         // 仅当输入变化才重算
    orders.filter { query.isBlank() || it.customer.contains(query, ignoreCase = true) }
}
```

选型：`remember` 离开组合即丢，适合展开、焦点等临时状态；`rememberSaveable` 跨配置变更与进程重建恢复（可放入 Bundle 的类型），适合搜索词、筛选条件、当前 Tab；`derivedStateOf` 由其他 State 派生；`mutableStateListOf`/`mutableStateMapOf` 用于需要被观察的可变集合。

### 4.2 State Hoisting（状态提升）

把状态从组件内部提到调用方，组件变成无状态、可预览、可测试的纯函数：

```kotlin
// 无状态：只接收状态与事件；调用方持有 query（也可以提升到 ViewModel）
@Composable
fun OrderFilterBar(query: String, onQueryChange: (String) -> Unit, modifier: Modifier = Modifier) {
    OutlinedTextField(value = query, onValueChange = onQueryChange, modifier = modifier.fillMaxWidth(),
        label = { Text("搜索客户") }, singleLine = true)
}
// 调用方：var query by rememberSaveable { mutableStateOf("") }; OrderFilterBar(query, { query = it })
```

判断标准：这个状态还有别人要读吗？需要跨页面或跨配置存活吗？只要有一个“是”，就提升到共同父级或 ViewModel；只影响自身外观的 `expanded` 之类留在组件内即可。

### 4.3 重组规则与稳定性

| 现象 | 原因 | 处理 |
|---|---|---|
| State 改了界面不动 | 用了普通 `var`，或 State 在非重组处被读走 | 用 `mutableStateOf`/`StateFlow` + `collectAsStateWithLifecycle` |
| 每次输入整页重组 | 状态读在页面顶层 Composable，列表整段跟着重组 | 把状态读取下沉到最小作用域，或传 lambda `() -> String` 延迟读取 |
| 列表每次刷新都全量重组 | 传 `List<T>` 且每次 `filter/map` 生成新实例；不稳定类型 | `remember` 缓存结果、用不可变集合或 `kotlinx.collections.immutable` |
| `remember` 的值旋转后丢失 | 用了 `remember` 而非 `rememberSaveable`/ViewModel | 需要恢复的放 `rememberSaveable` 或 ViewModel |
| 无限重组或卡死 | 在组合函数体里直接写 State、启动协程、改 ViewModel | 写操作放事件回调或 `LaunchedEffect` |
| 组合外读 State 不触发更新 | 在 `onClick` 中缓存了旧值 | 在 lambda 内重新读取 State 或用 `rememberUpdatedState` |

### 4.4 ViewModel + StateFlow + collectAsStateWithLifecycle

```kotlin
// feature/orders/src/main/java/com/example/orders/OrdersViewModel.kt
data class OrdersUiState(val orders: List<Order> = emptyList(), val query: String = "",
                         val isLoading: Boolean = true, val error: String? = null)

class OrdersViewModel(private val repository: OrderRepository) : ViewModel() {
    private val query = MutableStateFlow(""); private val loading = MutableStateFlow(true)
    private val error = MutableStateFlow<String?>(null)
    val uiState: StateFlow<OrdersUiState> = combine(repository.observeOrders(), query, loading, error) { orders, q, isLoading, message ->
        OrdersUiState(orders.filter { q.isBlank() || it.customer.contains(q, true) }, q, isLoading, message)
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), OrdersUiState())
    init { refresh() }
    fun onQueryChange(value: String) { query.value = value }
    fun refresh() { viewModelScope.launch {
        loading.value = true; error.value = null
        repository.refresh().onFailure { error.value = it.toUserMessage() }
        loading.value = false
    } }
}
// toUserMessage() 把异常映射为文案；消费端：val uiState by viewModel.uiState.collectAsStateWithLifecycle()（只在 STARTED 以上收集）
```

### 4.5 副作用：LaunchedEffect、DisposableEffect 与 snapshotFlow

| API | 何时执行 | 典型用途 |
|---|---|---|
| `LaunchedEffect(key)` | 进入组合或 key 变化时启动协程，离开/换 key 自动取消 | 进入页面加载数据、按 key 重新请求 |
| `rememberCoroutineScope()` | 手动在事件回调里启动协程 | 点击按钮后 `scope.launch { ... }` |
| `DisposableEffect(key)` | 进入时执行 `onDispose` 管理 | 注册/注销监听器、生命周期观察 |
| `produceState` / `snapshotFlow` / `SideEffect` | 把异步结果包成 State / 把 State 读取转成 Flow / 每次重组成功后执行 | 回调转状态 / 监听 `LazyListState` 做埋点或分页 / 同步状态给非 Compose 对象 |

![副作用：LaunchedEffect、DisposableE](./assets/02-Android%20Jetpack%20Compose与工程化/03-副作用-LaunchedEffect-D.svg)

> 边界：`LaunchedEffect(Unit)` 只执行一次，闭包里捕获的旧状态不会自动更新，需要读最新值时用 `rememberUpdatedState` 或把值作为 key；一次性事件（导航、Toast）不要塞进持久 `UiState`，否则旋转屏幕会重复触发。副作用里不要直接弹 Toast 或跳转而不绑定生命周期。

## 五、Navigation Compose

**核心判断**：Compose 导航是“路由即状态、返回栈由 `NavController` 管理”。使用类型安全路由（Kotlin Serialization）替代字符串拼接：路由是 `@Serializable` 的对象或数据类，参数由编译器校验；页面只传主键，不传大对象。

> 版本基线（2026-11）：Navigation Compose 2.10.2（2026-09-23 稳定）。Navigation 3（`androidx.navigation3`）1.2.x 已稳定（1.0.0 于 2025-11-19 发布，1.2.0 于 2026-09-23 发布，1.2.2 于 2026-11-18 发布），返回栈是应用自己持有的 `SnapshotStateList`；新项目可评估，本篇主线采用 Navigation Compose，因为其 `NavHost`/`composable<T>`/深链模型与存量项目一致。

### 5.1 路由定义、NavHost 与参数

```kotlin
// app/src/main/java/com/example/fieldops/navigation/Routes.kt
@Serializable data object OrderListRoute
@Serializable data class OrderDetailRoute(val orderId: String)
@Serializable data class InspectionRoute(val orderId: String, val draftId: String? = null)
@Serializable data object SettingsRoute
```

```kotlin
// app/src/main/java/com/example/fieldops/navigation/FieldOpsNavHost.kt（片段）
@Composable
fun FieldOpsNavHost(navController: NavHostController, modifier: Modifier = Modifier) {
    NavHost(navController, startDestination = OrderListRoute, modifier = modifier) {
        composable<OrderListRoute> { OrderRoute(onOrderClick = { id -> navController.navigate(OrderDetailRoute(id)) }) }
        composable<OrderDetailRoute> { entry ->
            val route: OrderDetailRoute = entry.toRoute()
            OrderDetailRouteScreen(orderId = route.orderId,
                onStartInspection = { navController.navigate(InspectionRoute(route.orderId)) }, onBack = navController::popBackStack)
        }
        composable<InspectionRoute>(deepLinks = listOf(navDeepLink<InspectionRoute>(basePath = "https://fieldops.example.com/inspection"))) { entry ->
            val route: InspectionRoute = entry.toRoute()
            InspectionRouteScreen(orderId = route.orderId, draftId = route.draftId,
                onDone = { navController.popBackStack(OrderListRoute, inclusive = false) })
        }
        composable<SettingsRoute> { SettingsRouteScreen() }
    }
}
```

类型安全路由支持基础类型、可空、带默认值与 `List`，**可选参数必须有默认值**；路由只传主键，不传整个对象或 Bitmap，页面通过 Repository 取数据。ViewModel 中通过 `savedStateHandle.toRoute<InspectionRoute>()` 读取 `orderId`、`draftId` 等参数（Factory 用 `createSavedStateHandle()` 创建 `SavedStateHandle` 传入）。

> 边界：大屏（平板/折叠屏/桌面模式）请用自适应布局与 `NavHost` 的 `Modifier` 控制内容区，不要假设屏幕总是竖屏手机；targetSdk 37 在大屏上会忽略方向锁定。

### 5.2 深链（Deep Link）

`composable<InspectionRoute>` 已声明 `deepLinks = listOf(navDeepLink<InspectionRoute>(basePath = "https://fieldops.example.com/inspection"))`，Manifest 的 `MainActivity` 再声明 HTTPS intent-filter：

```xml
<!-- app/src/main/AndroidManifest.xml：MainActivity 内声明，autoVerify 让系统校验域名归属 -->
<intent-filter android:autoVerify="true">
    <action android:name="android.intent.action.VIEW" />
    <category android:name="android.intent.category.DEFAULT" />
    <category android:name="android.intent.category.BROWSABLE" />
    <data android:scheme="https" android:host="fieldops.example.com" android:pathPrefix="/inspection" />
</intent-filter>
```

```bash
# 模拟外部点击（模拟器/真机已连接），再查看 App Links 验证状态
adb shell am start -W -a android.intent.action.VIEW -d "https://fieldops.example.com/inspection?orderId=ORD-1002&draftId=D-9"
adb shell pm get-app-links com.example.fieldops
```

预期输出（示例）：

```text
Starting: Intent { act=android.intent.action.VIEW dat=https://fieldops.example.com/inspection?orderId=ORD-1002 ... }
Status: ok / LaunchState: COLD / TotalTime: 612
Domain: fieldops.example.com / Status: verified
```

上线前需在 `https://fieldops.example.com/.well-known/assetlinks.json` 发布与签名证书指纹一致的 Digital Asset Links，否则只能走浏览器确认；自定义 scheme（如 `fieldops://inspection/...`）不走 `autoVerify`，且需防止被其他应用抢占。

### 5.3 底部导航、返回结果与 Navigation 3

- 底部导航：`Scaffold(bottomBar = { NavigationBar { ... } })`，选中态由 `currentBackStackEntryAsState()` 的 destination 是否 `hasRoute<T>()` 判断；切换 top-level 目的地用 `navigate(route) { popUpTo(graph.findStartDestination().id) { saveState = true }; launchSingleTop = true; restoreState = true }`（10.2 节有完整写法）。返回结果通过 `previousBackStackEntry?.savedStateHandle?.set("refresh", true)` 回传，上一页读取并消费。
- Navigation 3：返回栈是应用自己持有的 `SnapshotStateList<NavKey>`，用 `NavDisplay(backStack, onBack, entryProvider)` 渲染；1.2 提供 Result API（`ResultEventBus`）。适合想完全掌控返回栈与过渡动效的新项目，迁移成本在返回栈持久化、深链与适配层。

## 六、数据层接入

**核心判断**：UI 只认 `UiState`，ViewModel 只调 `Repository`，Repository 负责合并网络与本地并暴露 `Flow`。Room 是本地单一数据源，Retrofit 负责刷新，DataStore 存草稿与偏好；换后端或加缓存时页面代码不动。

### 6.1 接口与离线优先实现

```kotlin
// core/data/src/main/java/com/example/data/OrderRepository.kt
interface OrderRepository {
    fun observeOrders(): Flow<List<Order>>
    suspend fun refresh(): Result<Int>
    suspend fun startInspection(orderId: String): Result<Unit>
}
suspend fun <T> resultOf(block: suspend () -> T): Result<T> = try {
    Result.success(block())
} catch (e: CancellationException) { throw e }      // 不吞协程取消
catch (e: Exception) { Result.failure(e) }

class OfflineFirstOrderRepository(
    private val api: OrderApi, private val dao: OrderDao, private val draftStore: InspectionDraftStore,
) : OrderRepository {
    override fun observeOrders(): Flow<List<Order>> = dao.observeAll().map { rows -> rows.map { it.toDomain() } }
    override suspend fun refresh(): Result<Int> =
        resultOf { api.fetchOrders().also { dao.replaceAll(it.map(OrderDto::toEntity)) }.size }
    override suspend fun startInspection(orderId: String): Result<Unit> = resultOf {
        api.startInspection(orderId); dao.markInspecting(orderId); draftStore.clear(orderId)
    }
}
```

| 主题 | 结论 |
|---|---|
| 单一数据源 | 页面观察 Room 的 `Flow`；网络刷新只负责写库，UI 自动收到新列表 |
| 错误与线程 | Repository 返回 `Result<T>`，ViewModel 映射为 `error: String?`，原始异常留日志；Room/Retrofit 的 `suspend` 自带后台线程，CPU 重活显式 `withContext(Dispatchers.Default)` |
| 草稿与偏好 | DataStore Preferences 存巡检草稿 JSON 与主题设置，键按 `draft_<orderId>` 隔离，提交成功后清理 |
| 依赖注入 | 手工 `AppContainer`（本篇采用）与 Hilt 对比见下表 |

依赖注入：本篇用**手工 `AppContainer` + 构造器注入 + `viewModelFactory`**，小到中型应用构建快、少注解、易替换 Fake；多模块、页面与作用域多的大团队可换 Hilt（`com.google.dagger:hilt-android:2.60.1` + `hilt-compiler` 走 KSP 2.3.15，AGP 9 下不能再用 kapt），代价是 KSP 与插件带来的编译耗时。

> 边界：`runCatching` 会连 `CancellationException` 一起捕获，写在 `suspend` 链路里必须重抛；上面的 `resultOf` 就是为此存在。Repository 不要依赖 Android `Context` 之外的 UI 类型，Room、Retrofit、DataStore 实例都从 AppContainer 注入，测试时替换为内存 Fake。

## 七、测试基础

**核心判断**：Compose 测试测“用户看到什么、点了之后状态怎么变”，不测内部实现；ViewModel/Repository 逻辑用 JVM 单元测试（毫秒级），Compose 用 UI Test 覆盖关键交互与无障碍语义，二者比例约 7:2，剩余留给真机 E2E。

### 7.1 单元测试：ViewModel 与 Flow

```kotlin
// feature/orders/src/test/java/com/example/orders/OrdersViewModelTest.kt
// MainDispatcherRule 继承 TestWatcher：starting 调 Dispatchers.setMain(dispatcher)，finished 调 resetMain()
class OrdersViewModelTest {
    private val dispatcher = StandardTestDispatcher()
    @get:Rule val mainRule = MainDispatcherRule(dispatcher)
    private val repository = FakeOrderRepository()          // 内存实现，不发网络不碰 Room
    private val viewModel by lazy { OrdersViewModel(repository) }

    @Test fun `query filters orders`() = runTest(dispatcher) {
        repository.emit(listOf(order("ORD-1001", "张伟"), order("ORD-1002", "李娜")))
        viewModel.uiState.test {                           // Turbine 订阅，触发 WhileSubscribed 上游
            viewModel.onQueryChange("张")
            advanceUntilIdle()
            assertEquals(listOf("ORD-1001"), expectMostRecentItem().orders.map { it.id })
            cancelAndIgnoreRemainingEvents()
        }
    }
}
```

要点：`StandardTestDispatcher` + `MainDispatcherRule` 接管主线程调度，`advanceUntilIdle()` 推进协程；`StateFlow` 用 Turbine `.test { }` 显式订阅，避免“没收集所以不发射”的假失败；Repository 用 Fake 而非 MockK，断言真实数据变换。

### 7.2 Compose UI 测试

```kotlin
// feature/orders/src/androidTest/java/com/example/orders/OrderListScreenTest.kt
@RunWith(AndroidJUnit4::class)
class OrderListScreenTest {
    @get:Rule val composeRule = createComposeRule()
    @Test fun showsOrders_andListTag() {
        composeRule.setContent { FieldOpsTheme { OrderListScreen(OrdersUiState(listOf(order("ORD-1001", "张伟")), isLoading = false), {}, {}, {}) } }
        composeRule.onNodeWithText("ORD-1001").assertIsDisplayed()
        composeRule.onNodeWithText("张伟", substring = true).assertIsDisplayed()
        composeRule.onNodeWithTag("order_list").assertIsDisplayed()
    }
}
```

```bash
# 单元测试（JVM，无需设备）；UI 测试需要已连接的模拟器/真机
./gradlew :feature:orders:testDevDebugUnitTest
./gradlew :app:connectedDevDebugAndroidTest
```

预期输出（示例）：`OrdersViewModelTest > query filters orders PASSED`、`BUILD SUCCESSFUL in 26s`；UI 测试输出 `Starting 1 tests on Pixel 8 - 17`、`Finished 1 tests on Pixel 8 - 17`、`BUILD SUCCESSFUL in 1m 12s`。

> 边界：Compose UI 测试默认在真机/模拟器运行（`androidTest`），也可用 Robolectric 在 JVM 上跑，但快照与硬件渲染行为仍有差异；给关键节点加 `Modifier.testTag("order_list")` 比按长文案查找稳定。断言用语义（文本、contentDescription、testTag），不要按内部实现坐标点击。

## 八、工程化：多模块、Variant、签名、产物与 CI

**核心判断**：Android 工程化解决的是“同一份代码稳定产出多个可追溯产物”：模块边界决定编译速度与团队并行度，Version Catalog 保证版本唯一，Build Variant 隔离环境，签名与 R8 保证产物可上架、崩溃可还原，CI 保证每次构建可复现且密钥不落地。

### 8.1 多模块拆分与依赖方向

| 模块 | 职责与依赖规则 |
|---|---|
| `:app` | 壳工程：`MainActivity`、`NavHost`、主题入口、`AppContainer`、flavor 配置；只依赖 feature 与 core，不写业务逻辑 |
| `:feature:orders`、`:feature:inspection` | 页面、ViewModel、路由定义、功能资源；只依赖 core，**feature 之间不互相依赖**，跨 feature 跳转由 `:app` 的 NavHost 组装 |
| `:core:designsystem` | `FieldOpsTheme`、通用组件、图标；只依赖 Compose 与资源 |
| `:core:data` / `:core:database` / `:core:network` | Repository、Room、Retrofit；依赖 `:core:model`，不依赖任何 feature |
| `:core:model` | 纯 Kotlin 模型与 `OrderStatus`，不依赖 Android 框架，可被 JVM 单测直接引用 |

`settings.gradle.kts` 中以 `include(":app", ":core:model", ":core:data", ":core:designsystem", ":feature:orders", ":feature:inspection")` 注册模块；模块多了以后把公共 `android {}`/`kotlin {}` 配置抽成 `build-logic/convention` 约定插件（included build），feature 只声明 `id("fieldops.android.feature")` 与自身依赖。

### 8.2 Build Type、Product Flavor 与 Build Variant

维度 `env` 组合 `debug`/`release` 两个 buildType，得到 `devDebug`、`devRelease`、`stagingDebug`、`stagingRelease`、`prodDebug`、`prodRelease` 六个 Variant；日常用 `devDebug`，QA 用 `stagingRelease`，上架只用 `prodRelease`。

```kotlin
// app/build.gradle.kts：在 2.2 最小版基础上追加（signingConfigs 见 8.3）
android {
    flavorDimensions += "env"
    productFlavors {
        create("dev") { dimension = "env"; applicationIdSuffix = ".dev"; buildConfigField("String", "API_BASE_URL", "\"http://10.0.2.2:8080/\"") }
        create("staging") { dimension = "env"; applicationIdSuffix = ".staging"; buildConfigField("String", "API_BASE_URL", "\"https://staging-api.example.com/\"") }
        create("prod") { dimension = "env"; buildConfigField("String", "API_BASE_URL", "\"https://api.example.com/\"") }
    }
}
```

| Variant | 用途与标识 | 构建命令 |
|---|---|---|
| `devDebug` | 本地开发；`http://10.0.2.2:8080/`，包名 `.dev`，允许明文（debug manifest） | `./gradlew :app:installDevDebug` |
| `stagingRelease` | QA 回归、预发验证；`https://staging-api.example.com/`，包名 `.staging`，开启 R8 与签名 | `./gradlew :app:assembleStagingRelease` |
| `prodRelease` | 上架 Google Play；`https://api.example.com/`，正式包名，开启 R8 与签名 | `./gradlew :app:bundleProdRelease` |

`API_BASE_URL` 在代码里通过 `BuildConfig.API_BASE_URL` 读取，禁止在源码里硬编码环境地址；切环境只改 flavor，不修改代码。

### 8.3 签名：keystore 不进仓库

用 `keytool -genkeypair -v -keystore ~/keystores/fieldops-release.jks -alias fieldops -keyalg RSA -keysize 2048 -validity 10000` 生成上传密钥（只做一次，keystore 放仓库外），预期输出包含 `Generating 2,048 bit RSA key pair and self-signed certificate (SHA384withRSA) with a validity of 10,000 days`。

```kotlin
// app/build.gradle.kts：从环境变量读取签名；缺失时跳过 release 签名，不阻断本地 debug 构建
val releaseKeystore = System.getenv("RELEASE_KEYSTORE_PATH")
android {
    signingConfigs {
        if (releaseKeystore != null) create("release") {
            storeFile = file(releaseKeystore); storePassword = System.getenv("RELEASE_STORE_PASSWORD")
            keyAlias = System.getenv("RELEASE_KEY_ALIAS"); keyPassword = System.getenv("RELEASE_KEY_PASSWORD")
        }
    }
    buildTypes { release {
        isMinifyEnabled = true; isShrinkResources = true
        proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
        signingConfig = signingConfigs.findByName("release")
    } }
}
```

> 边界：keystore、密码、`key.properties` 一律不提交（写进 `.gitignore`），本地放 `~/.gradle/gradle.properties`，CI 用 Secrets 注入环境变量并在构建后删除临时文件。丢失上传密钥意味着无法更新已上架应用，除非启用 Play App Signing 的上传密钥轮换；签名证书指纹要与深链 `assetlinks.json` 保持一致。

### 8.4 AAB、APK、R8 与 mapping

```bash
./gradlew :app:bundleProdRelease        # 上架 Google Play 用 AAB
./gradlew :app:assembleProdRelease      # 内部测试/侧载用 APK
ls -lh app/build/outputs/bundle/prodRelease/app-prod-release.aab app/build/outputs/mapping/prodRelease/mapping.txt
```

预期输出（示例，体积随代码变化）：`-rw-r--r-- ... 9.8M app-prod-release.aab`、`-rw-r--r-- ... 3.1M mapping.txt`。`.aab` 用于 Google Play（按设备配置拆 APK，版本由 `versionCode` 决定），`.apk` 用于内部测试与侧载，`mapping.txt` 用于 R8 崩溃还原，三者与 `versionName + versionCode` 一起按版本归档；还原堆栈用 `$ANDROID_HOME/cmdline-tools/latest/bin/retrace app/build/outputs/mapping/prodRelease/mapping.txt crash.txt`。

```proguard
# app/proguard-rules.pro：Retrofit/OkHttp/kotlinx.serialization/Room 自带 consumer rules；被反射访问的领域类、JS bridge、JNI 回调仍须显式保留
-keep class com.example.fieldops.domain.** { *; }
-keepattributes Signature, *Annotation*, InnerClasses, EnclosingMethod
```

> 边界：R8 只在 `release` 开启，排障优先用 `stagingRelease` 或带 mapping 的 `prodRelease`；开启混淆后必须回归序列化、反射、深链与导航，`ClassNotFoundException` 或 `SerializationException` 多数是漏了 `-keep` 或库规则被覆盖。禁止只留 AAB 丢 mapping。

### 8.5 CI 构建：PR 快检、主分支出包

```yaml
# .github/workflows/android-ci.yml
name: android-ci
on:
  pull_request:
  push: { branches: [main] }
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-java@v4
        with: { distribution: temurin, java-version: '21' }
      - uses: gradle/actions/setup-gradle@v4
      - name: Unit tests and lint
        run: ./gradlew :feature:orders:testDevDebugUnitTest :app:lintDevDebug
      - name: Bundle prod release
        if: github.event_name == 'push'
        env:
          RELEASE_KEYSTORE_PATH: ${{ runner.temp }}/release.jks
          RELEASE_STORE_PASSWORD: ${{ secrets.RELEASE_STORE_PASSWORD }}
          RELEASE_KEY_ALIAS: ${{ secrets.RELEASE_KEY_ALIAS }}
          RELEASE_KEY_PASSWORD: ${{ secrets.RELEASE_KEY_PASSWORD }}
        run: |
          echo "${{ secrets.RELEASE_KEYSTORE_BASE64 }}" | base64 --decode > "$RELEASE_KEYSTORE_PATH"
          ./gradlew :app:bundleProdRelease
```

PR 只跑单测与 lint（目标 5–8 分钟反馈），`push` 到 main 才解码密钥并产出 AAB，随后用 `actions/upload-artifact@v4` 把 `app/build/outputs/bundle/prodRelease/*.aab` 与 `mapping.txt` 归档；`secrets` 只通过环境变量进入 Gradle，不打印、不写入仓库。

## 九、性能与排障现场手册

**核心判断**：Compose 卡顿先看“是否重组过多、是否在组合里做重活、是否主线程 I/O”，再看不稳定参数；构建失败先读**第一个**错误（往往不是最后一条）；发布崩溃先找 mapping 还原。工具顺序：Compose compiler reports → Layout Inspector recomposition counts → Profiler/Perfetto → logcat。

### 9.1 重组过多与卡顿

| 现象 | 常见原因 | 第一条检查 |
|---|---|---|
| 滑动掉帧、输入卡顿 | 组合函数体里做排序/格式化/字符串拼接；每次重组重建大列表 | compiler reports 看 `restartable/skippable`，计算挪进 `remember(keys)` 或 ViewModel |
| 输入一个字整页重组 | 状态读在页面顶层，页面直接读 `uiState.query` | Layout Inspector 打开 recomposition counts，把读取下沉到输入框组件 |
| 列表刷新全量闪烁 | 传不稳定 `List`、无 `key`、每次生成新对象 | `items(key = { it.id })`；`remember` 结果；必要时用 `kotlinx.collections.immutable` 的 `ImmutableList` |
| 帧时间抖动但代码很轻 | 主线程 I/O、JSON 解析、数据库访问 | StrictMode + Profiler；重活切 `Dispatchers.Default`/`IO` |
| 启动慢 | Application 里同步初始化 Room/Retrofit/日志 | 延迟初始化到首次使用；用 Baseline Profile 与 Macrobenchmark 验证 |

在模块 `build.gradle.kts` 配置 `composeCompiler { reportsDestination = layout.buildDirectory.dir("compose_compiler"); metricsDestination = layout.buildDirectory.dir("compose_compiler") }`，执行 `./gradlew :feature:orders:compileDevDebugKotlin` 后，`feature/orders/build/compose_compiler/` 生成 `*-composables.txt`、`*-classes.txt` 等报告，重点看 `restartable`、`skippable` 与不稳定参数标记；优化后用 `stagingRelease`/`prodRelease` 与基准测试验证，不以 debug 包帧率下结论。

### 9.2 排障现场手册

| 现象 | 常见原因 | 第一条检查 |
|---|---|---|
| 状态变了界面不刷新 | 改的是普通变量；State 在组合外被读走 | 是否 `mutableStateOf`/`StateFlow` + `collectAsStateWithLifecycle` |
| 无限重组、CPU 占满 | 在组合函数体里直接写 State 或调用 `refresh()` | 搜 `= viewModel.` 与 `LaunchedEffect` 的 key |
| 旋转后筛选/输入丢失 | 用了 `remember`，或状态在 Composable 局部 | 改 `rememberSaveable` 或提升到 ViewModel |
| `@Composable` 调用编译报错 | 模块没应用 `kotlin.compose` 插件，或函数漏标 `@Composable` | 检查 `plugins {}` 与函数签名 |
| Sync 报 `Cannot add extension with name 'kotlin'` | AGP 9 内置 Kotlin 又应用了 `kotlin-android` | 删除该插件与 `kotlinOptions` |
| `Cannot create an instance of class ...ViewModel` | 没有无参构造且未提供 Factory | 提供 `viewModelFactory { initializer { ... } }` 或改用 Hilt |
| 页面跳转崩溃：destination not found | 路由未注册、漏 `@Serializable`、序列化插件未应用 | 检查 `composable<T>` 与插件；`adb logcat -s Navigation:*` |
| 深链打开无效或落在首页 | Manifest intent-filter 缺失、host/path 不匹配、未验证 App Link | `adb shell am start -W -a VIEW -d <url>`；`pm get-app-links` |
| `IllegalStateException: Vertically scrollable component was measured with an infinity...` | 同方向滚动容器嵌套（LazyColumn 套 verticalScroll） | 去掉嵌套滚动，改用 `item {}` 头部 |
| AAB 上传 Play 被拒（targetSdk/签名） | targetSdk 低于要求、上传证书不一致 | 核对 Play 要求（2026 当前 API 36+，2027-08 起 API 37）与 `apksigner` 指纹 |
| 混淆后崩溃 `ClassNotFoundException`/serializer 缺失 | R8 移除反射类或序列化规则缺失 | `retrace mapping.txt` 还原；补 `-keep` 并回归 |
| `INSTALL_FAILED_UPDATE_INCOMPATIBLE` | dev 与 prod 的 `applicationId` 或签名不同 | 卸载旧包或统一签名，确认 flavor 选择正确 |

```bash
./gradlew :app:bundleProdRelease --stacktrace          # 构建失败找第一个错误
apksigner verify --print-certs app/build/outputs/apk/prod/release/app-prod-release.apk
adb shell am start -W -a android.intent.action.VIEW -d "https://fieldops.example.com/inspection?orderId=ORD-1002"
```

预期输出（示例）：

```text
Signer #1 certificate SHA-256 digest: 3f9c...c21a
Starting: Intent { act=android.intent.action.VIEW dat=https://fieldops.example.com/inspection?orderId=ORD-1002 }
Status: ok / LaunchState: WARM / TotalTime: 318
```

> 边界：`apksigner` 与 `retrace` 位于 Android SDK `build-tools`/`cmdline-tools`，CI 上需显式安装对应版本；`adb logcat` 与崩溃平台只能辅助定位，发布前仍要用 `prodRelease` 做冒烟；不要在 `prodRelease` 打开 `HttpLoggingInterceptor.Level.BODY` 或打印 PII。

## 十、最佳实践案例

![Android Jetpack Compose与工程化案例执行流程](./assets/02-Android%20Jetpack%20Compose与工程化/04-案例执行流程.svg)

### 10.1 案例背景

某能源运维公司 12 人的巡检团队需要一个多页面“巡检助手”App：首页展示待巡检订单列表（搜索、按钮刷新），点击进入订单详情，再从详情“开始巡检”进入巡检表单；表单草稿自动保存到本地，提交成功后订单状态变为“已巡检”，列表自动刷新；设置页可切换深色主题。要求 dev 与 prod 两个环境、模块化便于 3 个小组并行、CI 产出 AAB 与 mapping、深链从企业微信消息直达巡检页。基线采用 2.1 节的 2026-11 稳定组合，依赖声明见 2.2 节 `libs.versions.toml`。

### 10.2 案例实操

**第一步：工程结构与模块构建。** 目录见 8.1 节模块表。`core:data` 的 `build.gradle.kts` 用 `android.library` + `kotlin.serialization` + `ksp` 插件，依赖 `:core:model`、`room-runtime/room-ktx`（`ksp room-compiler`）、`datastore-preferences`、`retrofit`、`retrofit-kotlinx-serialization`、`kotlinx-serialization-json`、`coroutines-android`；`feature:orders` 的构建脚本如下，`feature:inspection` 替换 `namespace` 即可：

```kotlin
// feature/orders/build.gradle.kts
plugins { alias(libs.plugins.android.library); alias(libs.plugins.kotlin.compose); alias(libs.plugins.kotlin.serialization) }
android {
    namespace = "com.example.orders"
    compileSdk { version = release(37) { minorApiLevel = 1 } }
    defaultConfig { minSdk = 26; testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner" }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    buildFeatures { compose = true }
}
kotlin { compilerOptions { jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17 } }
dependencies {
    implementation(project(":core:model")); implementation(project(":core:designsystem")); implementation(project(":core:data"))
    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.lifecycle.viewmodel.compose); implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(libs.androidx.compose.ui); implementation(libs.androidx.compose.material3)
    testImplementation(libs.junit); testImplementation(libs.kotlinx.coroutines.test); testImplementation(libs.turbine)
    androidTestImplementation(platform(libs.androidx.compose.bom))
    androidTestImplementation(libs.androidx.compose.ui.test.junit4); androidTestImplementation(libs.androidx.test.ext.junit)
}
```

`:app` 的 `build.gradle.kts` 是 2.2 最小版加上 `navigation-compose`、8.2 的 flavor 与 8.3 的签名/R8；`app/src/main/AndroidManifest.xml` 的 `MainActivity` 加 5.2 的深链 `intent-filter android:autoVerify="true"`。

**第二步：路由、底部导航与深链。**

```kotlin
// app/src/main/java/com/example/fieldops/navigation/FieldOpsApp.kt
@Composable
fun FieldOpsApp(container: AppContainer, navController: NavHostController = rememberNavController()) {
    val backStack by navController.currentBackStackEntryAsState()
    Scaffold(bottomBar = {
        NavigationBar {
            NavigationBarItem(backStack?.destination?.hasRoute<OrderListRoute>() == true, onClick = {
                navController.navigate(OrderListRoute) {
                    popUpTo(navController.graph.findStartDestination().id) { saveState = true }
                    launchSingleTop = true; restoreState = true
                }
            }, icon = { Icon(Icons.Default.List, null) }, label = { Text("订单") })
            NavigationBarItem(backStack?.destination?.hasRoute<SettingsRoute>() == true,
                onClick = { navController.navigate(SettingsRoute) { launchSingleTop = true } },
                icon = { Icon(Icons.Default.Settings, null) }, label = { Text("设置") })
        }
    }) { padding ->
        NavHost(navController, startDestination = OrderListRoute, modifier = Modifier.padding(padding)) {
            composable<OrderListRoute> {
                OrdersRoute(viewModel(factory = container.ordersFactory()), onOrderClick = { navController.navigate(OrderDetailRoute(it)) })
            }
            composable<OrderDetailRoute> { entry ->
                val route: OrderDetailRoute = entry.toRoute()
                OrderDetailRouteScreen(viewModel(factory = container.detailFactory(route.orderId)),
                    onStartInspection = { navController.navigate(InspectionRoute(route.orderId)) }, onBack = navController::popBackStack)
            }
            composable<InspectionRoute>(deepLinks = listOf(navDeepLink<InspectionRoute>(basePath = "https://fieldops.example.com/inspection"))) { entry ->
                val route: InspectionRoute = entry.toRoute()
                InspectionRouteScreen(viewModel(factory = container.inspectionFactory(route.orderId)),
                    onSubmitted = { navController.popBackStack(OrderListRoute, inclusive = false) }, onBack = navController::popBackStack)
            }
            composable<SettingsRoute> { SettingsRouteScreen(container.settingsRepository) }
        }
    }
}
```

**第三步：列表页与详情页（状态提升 + LazyColumn）。** `OrdersViewModel` 见 4.4 节；`OrderDetailScreen` 接收 `OrderDetailUiState`，展示订单信息并暴露“开始巡检”按钮。

```kotlin
// feature/orders/src/main/java/com/example/orders/OrderListScreen.kt
@Composable
fun OrdersRoute(viewModel: OrdersViewModel, onOrderClick: (String) -> Unit) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    OrderListScreen(uiState, viewModel::onQueryChange, viewModel::refresh, onOrderClick)
}
@Composable
fun OrderListScreen(state: OrdersUiState, onQueryChange: (String) -> Unit, onRefresh: () -> Unit, onOrderClick: (String) -> Unit) {
    Column(Modifier.fillMaxSize()) {
        OrderFilterBar(state.query, onQueryChange, Modifier.padding(16.dp))
        state.error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        if (state.isLoading && state.orders.isEmpty()) LinearProgressIndicator(Modifier.fillMaxWidth())
        LazyColumn(Modifier.fillMaxSize().testTag("order_list"), contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp)) {
            item(key = "refresh") { OutlinedButton(onClick = onRefresh) { Text("刷新订单") } }
            items(state.orders, key = { it.id }) { order -> OrderRow(order) { onOrderClick(order.id) } }
            if (!state.isLoading && state.orders.isEmpty()) item(key = "empty") { Text("没有匹配的订单") }
        }
    }
}
```

`OrderRow` 在 `core:designsystem` 中用 `Card(onClick = onClick)` 展示 `order.id`、`order.customer`、`formatCents(order.amountCents)` 与 `OrderStatusBadge(statusLabel(order.status))`。

**第四步：巡检表单草稿（DataStore）与提交。**

```kotlin
// feature/inspection/src/main/java/com/example/inspection/InspectionViewModel.kt（关键片段）
class InspectionViewModel(private val orderId: String, private val repository: InspectionRepository,
                          private val draftStore: InspectionDraftStore) : ViewModel() {
    private val _form = MutableStateFlow(InspectionForm()); val form = _form.asStateFlow()
    private val _submitting = MutableStateFlow(false); val submitting = _submitting.asStateFlow()
    init { viewModelScope.launch { draftStore.load(orderId)?.let { _form.value = it } } }  // 恢复草稿
    fun update(transform: (InspectionForm) -> InspectionForm) {
        _form.update(transform); viewModelScope.launch { draftStore.save(orderId, _form.value) }  // 自动保存草稿
    }
    fun submit() { if (_submitting.value) return; viewModelScope.launch {
        _submitting.value = true
        repository.submitInspection(orderId, _form.value).onFailure { /* 提示错误并保留草稿 */ }
        _submitting.value = false
    } }
}
```

`InspectionDraftStore` 用 DataStore Preferences 以 `stringPreferencesKey("draft_$orderId")` 存 `Json.encodeToString(form)`，`load` 捕获 `SerializationException` 返回 `null`，文件损坏用 `.catch` 降级；提交成功后由 Repository 调 `draftStore.clear(orderId)`。表单界面 `InspectionScreen` 是无状态组件，`OutlinedTextField` 的值与回调全部来自参数，便于 UI 测试。

**第五步：测试与构建验证。** 单测覆盖 `OrdersViewModelTest`（7.1 节）与 `InspectionViewModelTest`（Fake Repository + 内存 DraftStore，断言 `update` 保存草稿、`submit` 成功后清理草稿）；UI 测试覆盖 `OrderListScreenTest`（7.2 节）与巡检表单输入后 `onUpdate` 收到新值。

```bash
# 单测 + lint；安装 dev 包、启动、验证深链；注入 RELEASE_* 后出 prod 包
./gradlew :feature:orders:testDevDebugUnitTest :feature:inspection:testDevDebugUnitTest :app:lintDevDebug
./gradlew :app:installDevDebug && adb shell am start -W -n com.example.fieldops.dev/com.example.fieldops.MainActivity
adb shell am start -W -a android.intent.action.VIEW -d "https://fieldops.example.com/inspection?orderId=ORD-1002&draftId=D-9"
./gradlew :app:bundleProdRelease
```

预期输出（示例）：

```text
BUILD SUCCESSFUL in 1m 04s
Installing APK 'app-dev-debug.apk' on 'Pixel 8 - 17' / Installed on 1 device.
Status: ok / LaunchState: COLD / TotalTime: 842
Starting: Intent { act=android.intent.action.VIEW dat=https://fieldops.example.com/inspection?orderId=ORD-1002&draftId=D-9 ... }
Status: ok / LaunchState: WARM / TotalTime: 356
BUILD SUCCESSFUL in 2m 18s
```

### 10.3 案例结果

在 Pixel 8 / Android 17（API 37.1）模拟器上验证：devDebug 增量构建约 9 秒，clean 后 `bundleProdRelease` 约 2 分 18 秒；AAB 约 9.8MB，R8 后 APK 约 7.6MB；200 条订单滚动稳定，输入搜索词时 compiler report 显示列表项 `skippable`，Layout Inspector 中只有输入框与列表内容重组；巡检表单杀进程重进后草稿仍在，提交成功后返回列表状态由“待巡检”变为“已巡检”；深链冷启动 842ms、热启动 356ms 直达巡检页；CI 在 PR 上 6 分钟给出单测与 lint 结果，主分支合并后自动归档 AAB 与 `mapping.txt`。

复盘三个失败模式：

- 第一版把过滤写在页面顶层且每次重组重新 `filter`，输入一个字整页重组、长列表掉帧；改为在 ViewModel 的 `combine` 里过滤，配合 `items(key = { it.id })` 与 `remember` 后，输入时只有输入框与列表内容更新。
- 首次开启 `isMinifyEnabled = true` 后 `stagingRelease` 进详情页崩 `SerializationException: Serializer for class 'InspectionForm' is not found`，原因是草稿表单走了自定义反射序列化路径；用 `retrace` 还原堆栈后统一走 `Json.encodeToString` 静态序列化器并补回归测试，R8 规则只保留领域包与反射入口，不再大面积 `-keep`。
- 一次发版把深链 `assetlinks.json` 的证书指纹留成调试证书，正式包点击企业微信链接只能停在浏览器确认页；修复流程是把 `apksigner verify --print-certs` 的 SHA-256 指纹纳入发布检查单，与 Play App Signing 证书指纹核对，并把 `pm get-app-links` 写入冒烟脚本。
