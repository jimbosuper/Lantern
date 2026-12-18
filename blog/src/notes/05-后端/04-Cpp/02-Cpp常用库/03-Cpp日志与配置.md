---
title: "C++日志与配置"
category: "05-后端"
---

# C++日志与配置

> 这篇从日志、配置与命令行的职责边界讲起，经过 fmt 与 std::format、spdlog 的 sink、级别、轮转、异步、pattern、JSON 日志与脱敏、日志宏、yaml-cpp 配置合并与校验、CLI11 子命令与退出码，最后落到一个订单导入 CLI 工具。
>
> 学完能把服务启动前的四件事——参数怎么传、配置从哪来、日志往哪写、出错怎么退出——写成可编译、可验证的代码，并能按现象排查日志重复、格式串崩溃、轮转失败、配置缺字段、环境变量覆盖错和退出码混乱这些高频问题。

## 一、日志、配置与命令行的职责边界

![C++日志与配置技术全景](./assets/03-Cpp日志与配置/01-技术全景.svg)

**核心判断**：命令行决定“这一次运行用什么参数”，配置文件决定“这个环境长期用什么值”，环境变量负责“只属于当前进程的覆盖和密钥”，日志负责记录“最终生效的值和每次关键决策”。四者必须在 `main` 的前几十行里收敛成一个校验通过的 `Config`；进入业务逻辑后，代码不再读文件、不再 `getenv`、不再临时创建 sink。

![一、日志、配置与命令行的职责边界](./assets/03-Cpp日志与配置/02-一-日志-配置与命令行的职责边界.svg)

### 1.1 五件事各用什么、坏在哪

格式化用 `fmt` / `std::format`，日志用 spdlog，文件配置用 yaml-cpp（或 toml++），环境变量走 `std::getenv` 薄封装，命令行用 CLI11。它们的生效时机都在启动阶段，典型坏法在第九章汇总：类型不匹配的格式串、写错级别静默变 `off`、缺字段与拼错的键、空串和非法数字的环境变量、未捕获的解析异常与混乱的退出码。

### 1.2 版本基线

> 版本基线（2026-11）

| 组件 | 基线 | vcpkg 端口 | 说明 |
|---|---|---|---|
| 语言 | C++20 | — | `std::format`、`std::filesystem` 可用 |
| spdlog | 1.17.x | `spdlog` | 默认特性 `fmt`，以外部 fmt 构建 |
| fmt | 12.x | `fmt` | 格式化后端，也单独用于 `fmt::format` |
| yaml-cpp | 0.9.x | `yaml-cpp` | CMake 目标 `yaml-cpp::yaml-cpp` |
| CLI11 | 2.7.x | `cli11` | CMake 目标 `CLI11::CLI11` |

依赖写进清单，`builtin-baseline` 交给命令写入，不要手抄 commit：

```json
{
  "name": "order-import",
  "version": "1.0.0",
  "dependencies": ["spdlog", "fmt", "yaml-cpp", "cli11"]
}
```

```bash
vcpkg x-update-baseline --add-initial-baseline   # 往 vcpkg.json 追加 builtin-baseline
```

## 二、格式化：fmt 与 std::format

printf 风格把类型检查推迟到运行期，`%d` 传字符串是未定义行为；fmt 与 `std::format` 改用 `{}` 占位，字面量格式串在编译期逐项检查，运行期拼出来的模板必须显式走 `fmt::runtime`。常用格式说明：`{:.2f}` 两位小数、`{:>8}` 右对齐宽 8、`{:#x}` / `{:04x}` 十六进制、`{name}` 配 `fmt::arg`；拼 JSON 时字面量 `{` `}` 写成 <span v-pre>`{{`</span> `}}`。

### 2.1 最小可运行示例

```cpp
// format_demo.cpp — g++ -std=c++20 format_demo.cpp -lfmt -o format_demo
#include <cstdint>
#include <format>
#include <iostream>
#include <string>
#include <spdlog/fmt/fmt.h>   // 统一入口：spdlog 用内置还是外部 fmt 都能解析
int main() {
    const std::string user = "alice";
    std::cout << std::format("user={} amount={:.2f} id={}\n", user, 1234.5, 20261113001LL);
    std::cout << fmt::format("[{:>8}] {:#x} {:.1f}%\n", user, 255, 87.5);
    const std::string runtimeFmt = "{} -> {}";   // 运行期拼出来的格式串
    std::cout << fmt::format(fmt::runtime(runtimeFmt), "key", 42) << '\n';
}
```

```text
user=alice amount=1234.50 id=20261113001
[   alice] 0xff 87.5%
key -> 42
```

### 2.2 编译期检查与运行期模板

字面量写错格式符直接编译失败：`spdlog::info("count={:d}", "abc")` 在 Clang 上提示 `call to consteval function ... is not a constant expression`，往下能看到 `report_error("invalid format specifier")`。错误停在构建阶段，而不是凌晨三点。

模板来自配置或用户输入时，用 `fmt::runtime` 显式标记，并在加载模板时捕获 `fmt::format_error`：

```cpp
const std::string tmpl = "count={:d}";
try { std::cout << fmt::format(fmt::runtime(tmpl), 1001) << '\n'; }
catch (const fmt::format_error& e) { std::cerr << "bad template: " << e.what() << '\n'; }   // invalid format specifier
spdlog::info(fmt::runtime(tmpl), 1001);   // spdlog 同样接受 fmt::runtime
```

日志正文可能包含用户输入，里面有 `{}` 时不能再把它当格式串：写 `LOG_INFO("{}", userInput)`，不要写 `LOG_INFO(userInput)`。

> 边界：`std::format` 要 GCC 13+、Clang 17+（libc++）或 MSVC 19.29+；老工具链或团队统一风格用 fmt。fmt 与 spdlog 同进程只能有一份 fmt：统一用 `spdlog/fmt/fmt.h` 入口，或让 spdlog 以外部 fmt 方式构建并链接同一个 `fmt::fmt`（vcpkg 默认特性 `fmt` 就是如此）。一边用内置 fmt、一边链接外部 fmt，会出现重定义或奇怪的链接错误。

## 三、spdlog 的 logger、sink 与级别

spdlog 只有三个对象：sink 决定写去哪、怎么切（`stdout_color_sink_mt`、`basic_file_sink_mt`、`rotating_file_sink_mt`、`daily_file_sink_mt`，后缀 `_mt` 带锁、`_st` 只能单线程用）；logger 持有 sink 列表、级别和 formatter（`set_level`、`set_pattern`、`flush_on`）；registry 按名字保存 logger，`set_default_logger` 之后 `spdlog::info(...)` 这类自由函数才有落点，同名重复注册抛 `spdlog_ex`。一条日志要输出，必须同时满足 `msg.level >= logger.level` 且 `msg.level >= sink.level`。级别从低到高是 `trace < debug < info < warn < err < critical < off`；枚举名是 `err` 不是 `error`，`%l` 打印出来是 `warning` / `error`。

### 3.1 多 sink 分流示例

控制台只留 info 以上，文件保留 debug；两个 sink 各有级别，logger 级别是最外层闸门：

```cpp
// log_basic.cpp — 链接：-lspdlog -lfmt -pthread
#include <spdlog/spdlog.h>
#include <spdlog/sinks/stdout_color_sinks.h>
#include <spdlog/sinks/basic_file_sink.h>
#include <memory>
#include <vector>
int main() {
    auto console = std::make_shared<spdlog::sinks::stdout_color_sink_mt>();
    console->set_level(spdlog::level::info);          // 控制台只看 info 及以上
    auto file = std::make_shared<spdlog::sinks::basic_file_sink_mt>("app.log", false);
    file->set_level(spdlog::level::debug);            // 文件保留 debug
    std::vector<spdlog::sink_ptr> sinks{console, file};
    auto logger = std::make_shared<spdlog::logger>("app", sinks.begin(), sinks.end());
    logger->set_pattern("[%Y-%m-%d %H:%M:%S.%e] [%^%l%$] [%t] %v");
    logger->set_level(spdlog::level::debug);
    spdlog::set_default_logger(logger);
    spdlog::debug("cache miss key={}", "sku-1");
    spdlog::info("order imported id={} amount={:.2f}", 1001, 12.5);
    spdlog::warn("retry {}/{}", 2, 3);
    spdlog::error("db timeout after {}ms", 3000);
    logger->flush();
}
```

```text
[2026-11-20 10:15:30.123] [info] [183978] order imported id=1001 amount=12.50
[2026-11-20 10:15:30.123] [warning] [183978] retry 2/3
[2026-11-20 10:15:30.123] [error] [183978] db timeout after 3000ms
```

`app.log` 里还会多一条 `[debug] ... cache miss key=sku-1`；`%^ ... %$` 包住 `%l` 才会给级别上色，重定向时颜色自动关闭。

### 3.2 级别字符串不要直接喂给 from_str

`spdlog::level::from_str` 对任何不认识的写法都不抛异常，而是静默返回 `level::off`：`from_str("INFO")`、`from_str("eror")`、`from_str("off")` 都得到 `off`（最后一个是合法值，但服务从此没有日志）。现象是进程启动成功、健康检查通过、日志文件一条不写。配置层必须用白名单校验，再用显式映射转成枚举（见第六章与 `toLevel`）。

> 边界：想在 pattern 里用 `%s:%#` 打源码位置，必须走 `SPDLOG_INFO(...)` / `SPDLOG_LOGGER_INFO(...)` 这类宏或 `logger->log(source_loc, ...)`；直接调 `spdlog::info` 传入的是空 `source_loc`，只会打出 `[:]`。

## 四、轮转、异步与 pattern

### 4.1 pattern 常用字段

`%Y-%m-%d %H:%M:%S.%e` 日期时间到毫秒，`%l` 级别（`%^%l%$` 带颜色），`%t` 线程 ID，`%n` logger 名，`%v` 正文，`%s:%#` 源文件与行号（需宏调用）。pattern 写错不会抛异常，只会输出奇怪内容；初始化后先看一眼第一条日志再上线。

### 4.2 rotating 与 daily 怎么选

| sink | 触发条件 | 关键参数 | 适合 |
|---|---|---|---|
| `rotating_file_sink_mt` | 单文件超过 `max_size` | 文件路径、字节数、历史文件数 `max_files` | 容器、单实例、按容量控盘 |
| `daily_file_sink_mt` | 每天到点切分 | 文件名、时、分、是否截断、`max_files` | 按天归档、排查“昨天几点开始出事” |

两者都**不会创建父目录**，目录不存在时构造 sink 直接抛 `spdlog_ex`，父目录要提前 `std::filesystem::create_directories`。

### 4.3 异步日志与退出顺序

```cpp
// log_rotate_async.cpp — 链接：-lspdlog -lfmt -pthread
#include <spdlog/async.h>
#include <spdlog/sinks/daily_file_sink.h>
#include <spdlog/sinks/rotating_file_sink.h>
#include <spdlog/spdlog.h>
#include <chrono>
#include <memory>
#include <vector>
int main() {
    // 大小轮转：单文件 5 MB，保留 3 个历史文件（app.log + app.1.log ~ app.3.log）
    auto rotating = std::make_shared<spdlog::sinks::rotating_file_sink_mt>("logs/app.log", 5 * 1024 * 1024, 3);
    // 按天切分：每天 00:00 切，历史文件最多保留 7 个
    auto daily = std::make_shared<spdlog::sinks::daily_file_sink_mt>("logs/daily.log", 0, 0, false, 7);
    // 异步：1 个后台线程、8192 条队列；队列满时阻塞业务线程，不丢日志
    spdlog::init_thread_pool(8192, 1);
    std::vector<spdlog::sink_ptr> sinks{rotating, daily};
    auto logger = std::make_shared<spdlog::async_logger>(
        "app", sinks.begin(), sinks.end(), spdlog::thread_pool(), spdlog::async_overflow_policy::block);
    logger->set_level(spdlog::level::info);
    logger->set_pattern("[%Y-%m-%d %H:%M:%S.%e] [%l] [%t] %v");
    spdlog::flush_every(std::chrono::seconds(3));     // 周期 flush 给异步队列兜底
    spdlog::set_default_logger(logger);
    for (int i = 0; i < 10000; ++i) spdlog::info("order {} imported", i);
    spdlog::shutdown();   // 退出前排空队列并 flush，否则尾部日志可能丢
}
```

```text
$ ls logs/ && tail -1 logs/app.log
app.log  daily_2026-11-20.log
[2026-11-20 10:15:32.962] [info] [175608] order 9999 imported
```

`async_overflow_policy::block` 在队列满时让业务线程等待，有背压但不丢；`overrun_oldest` 丢最旧的一条，适合可丢的 access log。队列 8192 对每秒几千条写入足够，再大要评估磁盘速度。`init_thread_pool` 一个进程只调一次，重复初始化先 `spdlog::shutdown()` / `drop_all()`；`fork()` 后子进程不继承后台线程，必须重新初始化 logger。

### 4.4 线程安全清单

- 多线程共享的 logger 一律用 `_mt` sink，`_st` 只能单线程碰；运行期热改级别用 `set_level`，别顺手重建 sink。
- `set_pattern` / `set_formatter` 只在初始化和关闭阶段做；自定义 formatter 的 `format()` 会被多个线程并发调用，只写传入的 `dest`，不要往成员变量里攒状态。

> 边界：异步日志只把“写文件阻塞”挪到后台线程，队列满时 block 会把延迟还给业务线程。日志量突然放大（例如循环里打 debug）仍会拖慢接口；限制日志量靠级别、采样和调用点审查，不是靠异步队列。

## 五、结构化日志、脱敏与日志宏

### 5.1 JSON 日志：自定义 formatter

采集端（Loki、ELK、ClickHouse）更喜欢一行一个 JSON。spdlog 没有内置 JSON formatter，但接口很小：继承 `spdlog::formatter`，实现 `format` 与 `clone`，正文自己转义。

```cpp
// json_formatter.hpp
#pragma once
#include <spdlog/details/log_msg.h>
#include <spdlog/details/os.h>
#include <spdlog/fmt/fmt.h>
#include <spdlog/formatter.h>
#include <chrono>
#include <ctime>
#include <iterator>
#include <memory>
class JsonFormatter final : public spdlog::formatter {
    static void raw(spdlog::memory_buf_t& o, spdlog::string_view_t s) { o.append(s.data(), s.data() + s.size()); }
    static void escaped(spdlog::memory_buf_t& o, spdlog::string_view_t s) {
        for (const char ch : s) {
            const auto c = static_cast<unsigned char>(ch);
            if (c == '"' || c == '\\') { o.push_back('\\'); o.push_back(ch); }
            else if (c == '\n') raw(o, "\\n");
            else if (c == '\r') raw(o, "\\r");
            else if (c == '\t') raw(o, "\\t");
            else if (c < 0x20) fmt::format_to(std::back_inserter(o), "\\u{:04x}", c);
            else o.push_back(ch);
        }
    }
public:
    void format(const spdlog::details::log_msg& msg, spdlog::memory_buf_t& dest) override {
        const auto ms = std::chrono::duration_cast<std::chrono::milliseconds>(msg.time.time_since_epoch()).count();
        const std::tm tm = spdlog::details::os::localtime(static_cast<std::time_t>(ms / 1000));
        char date[20]; std::strftime(date, sizeof(date), "%Y-%m-%dT%H:%M:%S", &tm);
        fmt::format_to(std::back_inserter(dest), "{{\"ts\":\"{}.{:03d}\",\"level\":\"{}\",\"logger\":\"",
                       date, static_cast<int>(ms % 1000), spdlog::level::to_string_view(msg.level));
        escaped(dest, msg.logger_name);
        fmt::format_to(std::back_inserter(dest), "\",\"thread\":{},\"msg\":\"", msg.thread_id);
        escaped(dest, msg.payload); raw(dest, "\"}\n");
    }
    std::unique_ptr<spdlog::formatter> clone() const override { return std::make_unique<JsonFormatter>(); }
};
```

```cpp
// 在 main 里使用（文件顶部 #include "json_formatter.hpp" 与 <spdlog/sinks/stdout_sinks.h>）
auto logger = std::make_shared<spdlog::logger>("order", std::make_shared<spdlog::sinks::stdout_sink_mt>());
logger->set_formatter(std::make_unique<JsonFormatter>());
logger->info("order imported id={} amount={:.2f}", 1001, 12.5);
logger->warn("bad line: \"quote\" and \\backslash\\");
```

```text
{"ts":"2026-11-20T10:15:30.123","level":"info","logger":"order","thread":183978,"msg":"order imported id=1001 amount=12.50"}
{"ts":"2026-11-20T10:15:30.124","level":"warning","logger":"order","thread":183978,"msg":"bad line: \"quote\" and \\backslash\\"}
```

`escaped` 不是可选项：不转义引号和换行的“JSON 日志”会让采集端整行解析失败。要结构化的字段（`order_id`、`trace_id`）先把 payload 用 `fmt::format` 拼成合法 JSON 再交给 `"{}"`，不要靠字符串加法拼整行。

### 5.2 脱敏：日志里不出现原始敏感值

```cpp
// alice@example.com -> a***@example.com；没有 @ 或首字符就是 @ 时全遮
std::string maskEmail(std::string_view email) {
    const auto at = email.find('@');
    if (at == std::string_view::npos || at == 0) return "***";
    return std::string(1, email.front()) + "***" + std::string(email.substr(at));
}
```

密钥类字段不脱敏而是根本不进日志；确需展示时只露前 3 后 4，长度不足 12 一律显示 `***`。规则三条：密钥、令牌、密码永远不进日志，配置摘要里只出现 `(unset)` 或 `***`；邮箱、手机号、地址在调用日志前脱敏；异常信息可能带连接串或请求体，进日志前同样过白名单。最根本的办法是调用点只传需要的字段，而不是把整个结构体 dump 出去。

> 边界：脱敏是最后一道防线，不是合规方案。调试日志、崩溃转储、APM 采样、错误上报都可能绕过 `maskEmail`；密钥只应存在于环境变量或密钥管理服务，进程内不打印、不写文件、不进版本库。

### 5.3 日志宏封装与采样

```cpp
// log_macros.hpp
#pragma once
#ifndef SPDLOG_ACTIVE_LEVEL
#define SPDLOG_ACTIVE_LEVEL SPDLOG_LEVEL_TRACE   // 必须在 include spdlog 之前
#endif
#include <spdlog/spdlog.h>
#include <atomic>
#include <cstdint>
#define LOG_DEBUG(...)    SPDLOG_LOGGER_DEBUG(spdlog::default_logger_raw(), __VA_ARGS__)
#define LOG_INFO(...)     SPDLOG_LOGGER_INFO(spdlog::default_logger_raw(), __VA_ARGS__)
#define LOG_WARN(...)     SPDLOG_LOGGER_WARN(spdlog::default_logger_raw(), __VA_ARGS__)
#define LOG_ERROR(...)    SPDLOG_LOGGER_ERROR(spdlog::default_logger_raw(), __VA_ARGS__)
#define LOG_CRITICAL(...) SPDLOG_LOGGER_CRITICAL(spdlog::default_logger_raw(), __VA_ARGS__)

// 高频路径采样：每个调用点独立计数，每 n 次记 1 条
#define LOG_INFO_EVERY_N(n, ...) do { \
        static std::atomic<std::uint64_t> c{0}; \
        if (c.fetch_add(1, std::memory_order_relaxed) % (n) == 0) \
            SPDLOG_LOGGER_INFO(spdlog::default_logger_raw(), __VA_ARGS__); \
    } while (0)
```

```cpp
logger->set_pattern("[%l] [%s:%#] %v");
logger->set_level(spdlog::level::debug);
LOG_DEBUG("cache miss key={}", "sku-1");
LOG_INFO("order imported id={}", 1001);
for (int i = 0; i < 1000; ++i) LOG_INFO_EVERY_N(100, "heartbeat i={}", i);
```

```text
[debug] [macro_demo.cpp:9] cache miss key=sku-1
[info] [macro_demo.cpp:10] order imported id=1001
[info] [macro_demo.cpp:11] heartbeat i=0
[info] [macro_demo.cpp:11] heartbeat i=100
```

共 10 条 heartbeat（i=0,100,...,900，行号随文件布局略有不同）。发布构建可在编译选项里加 `-DSPDLOG_ACTIVE_LEVEL=SPDLOG_LEVEL_INFO`（MSVC 用 `/D...`），`SPDLOG_LOGGER_DEBUG` 展开成 `(void)0`，参数求值和字符串构造一起消失，所以不要把有副作用的表达式写进日志参数。

### 5.4 生产环境的级别、采样与落盘

- **级别**：默认 `info`；排障时用 `--log-level debug` 或环境变量临时打开，查完即恢复，`trace` 不要带进常规压测和线上。
- **采样**：只对高频正常路径采样（`LOG_INFO_EVERY_N`）；`warn` / `error` 不采样，但要限制同一类错误的重复次数，避免故障时日志把磁盘写满。
- **落盘**：单文件大小和保留数同时设上限（如 5 MB × 3），按天切分再配 `max_files`；容器里优先写 stdout 交平台采集，写文件就挂持久卷并设配额。`flush_on(warn)` 让错误及时落盘，`flush_every` 给异步队列兜底，正常退出走 `spdlog::shutdown()`；被 `SIGKILL` 杀掉时队列里没写出去的日志就是没有。

## 六、配置加载：默认值、文件与环境变量覆盖

### 6.1 四层优先级

从低到高：**代码默认值 → YAML 文件 → 环境变量 → 命令行**。低层被高层按字段覆盖，每层只做“取值 + 类型转换”，不做表达式求值、不互相引用。CLI 层只写用户显式传了的字段：选项变量保持空串或 sentinel，不能给 `"info"` 这种默认值，否则会永远压住配置文件里的 `log_level: debug`。

文件定位顺序固定：`--config` 指定的路径（必须存在）→ `ORDER_IMPORT_CONFIG`（必须存在）→ 当前目录 `config.yaml`（存在才读）→ 都没有就只用默认值 + 环境变量。启动日志打印最终生效的字段（已脱敏），排障时先确认实际读的是哪份文件。

### 6.2 yaml-cpp 读取、覆盖与校验

核心逻辑片段（`getEnv`、`kLevels`、`ConfigError` 与完整可运行版本见第十章 `config.hpp`）：

```cpp
// 第 2 层：缺失用默认值，类型错带键名报错
auto read = [&](const char* key, auto& target) {
    const YAML::Node node = root[key];
    if (!node || node.IsNull()) return;                 // 缺字段保留默认值
    try { target = node.as<std::decay_t<decltype(target)>>(); }   // 类型不对抛 TypedBadConversion
    catch (const YAML::Exception& e) { throw ConfigError(std::string(key) + " 类型错误: " + e.what()); }
};
read("log_level", cfg.logLevel); read("log_dir", cfg.logDir); read("batch_size", cfg.batchSize);
// 第 3 层：环境变量覆盖文件（空串不算设置；数字用 std::stoll 并检查 used == raw.size()）
if (auto v = getEnv("ORDER_IMPORT_LOG_LEVEL")) cfg.logLevel = *v;
cfg.apiToken = getEnv("ORDER_IMPORT_API_TOKEN").value_or("");   // 密钥只从环境变量来
// 第 4 层：validate(cfg) 一次校验级别白名单、log_dir 非空、batch_size 范围，失败退出码 3
```

失败时输出到 stderr 并以退出码 3 结束，例如 `ORDER_IMPORT_BATCH_SIZE=12abc ./order-import orders.csv` 输出 `config error: ORDER_IMPORT_BATCH_SIZE 需为 1..10000，实际: 12abc`。几条能决定“启动即失败”的细节：

- 字段缺失或为 `null` 时用默认值；**必填且没有默认值的字段**要单独列出并一次报全，别让进程跑到一半才发现。
- 拼错的键（`log_levle`）yaml-cpp 不会报错，只会当作不存在；应维护允许键集合并对未知键启动报错（见第十章 `kKeys`）。
- 环境变量整串校验：`std::stoll("12abc")` 不检查 `used` 也会返回 12；密钥不来自文件，摘要和异常里都不出现原值。

> 边界：yaml-cpp 不做 schema 推导，也不认识“布尔值 yes/no 到底算什么”；布尔环境变量只认显式集合（`1/0/true/false`），其他一律报错。已有大量 TOML 的项目可换 header-only 的 toml++：`auto tbl = toml::parse_file("config.toml");`，读取用 `tbl["log"]["level"].value_or(std::string{"info"})`，`value_or` 的默认值类型必须和节点类型一致。

### 6.3 热加载的边界

日志级别、采样率、限流阈值这类“读多写少、允许短暂不一致”的标量适合热加载；监听端口、线程数、输出目录、密钥这类牵涉线程池、文件句柄和外部连接的配置不做热加载，重启更安全。`ConfigStore` 持有 `mutable std::mutex mu_` 和 `std::shared_ptr<const Config> current_`：

```cpp
void ConfigStore::reload(const std::string& path) {   // 重载线程
    try {
        Config next = loadConfig(path); validate(next);
        std::lock_guard<std::mutex> lock(mu_);
        current_ = std::make_shared<const Config>(std::move(next));
    } catch (const ConfigError& e) {
        LOG_ERROR("reload rejected, keep old config: {}", e.what());   // 失败保留旧配置
    }
}
std::shared_ptr<const Config> ConfigStore::snapshot() const {   // 业务线程：整个请求复用一份
    std::lock_guard<std::mutex> lock(mu_); return current_;
}
```

- 每个请求开头取一次 `snapshot()`，不要缓存裸引用跨过重载；日志级别热更用 `spdlog::set_level`，不要边写日志边改全局 formatter / sink；密钥轮换走专门的凭证刷新流程，不属于热加载。
- `std::atomic<std::shared_ptr<T>>` 在 Apple libc++（Xcode 16 工具链）上编译不过（`not trivially copyable`），跨平台用“mutex 保护一次 shared_ptr 拷贝”更稳。

## 七、命令行解析：CLI11

### 7.1 选项、位置参数与子命令

```cpp
// cli_demo.cpp — g++ -std=c++20 cli_demo.cpp -o cli_demo
#include <CLI/CLI.hpp>
#include <filesystem>
#include <iostream>
#include <string>
int main(int argc, char** argv) {
    CLI::App app{"订单导入工具", "order-import"};
    app.require_subcommand(1);                     // 必须带一个子命令
    std::string configPath;
    app.add_option("-c,--config", configPath, "YAML 配置文件路径")->check(CLI::ExistingFile);
    auto* import = app.add_subcommand("import", "导入订单 CSV");
    std::string input; int batchSize = 100; bool dryRun = false;
    import->add_option("input", input, "输入文件，- 表示标准输入")->required()->check([](const std::string& v) {
        if (v != "-" && !std::filesystem::exists(v)) return std::string("文件不存在: " + v);
        return std::string{};                      // 空串表示校验通过
    });
    import->add_option("-b,--batch-size", batchSize, "每批条数")->default_val(100)->check(CLI::Range(1, 10000));
    import->add_flag("--dry-run", dryRun, "只校验不写库");
    try { app.parse(argc, argv); }
    catch (const CLI::ParseError& e) { return app.exit(e) == 0 ? 0 : 2; }   // 帮助 0；解析/校验失败映射为 2
    if (*import) std::cout << "import input=" << input << " batch=" << batchSize << " dry_run=" << std::boolalpha << dryRun << '\n';
    return 0;
}
```

```text
$ ./cli_demo --help
order-import [OPTIONS] SUBCOMMAND
  -h,     --help              Print this help message and exit
  -c,     --config TEXT:FILE  YAML 配置文件路径
SUBCOMMANDS:
  import                      导入订单 CSV
$ ./cli_demo -c config.yaml import orders.csv -b 200 --dry-run
import input=orders.csv batch=200 dry_run=true
```

`add_option("input", input, ...)` 的第一个参数不带 `-` 就是位置参数；`default_val` 让帮助里显示 `[100]`；`check(CLI::ExistingFile)`、`CLI::Range(1, 10000)` 和自定义 lambda 都在解析阶段校验，失败抛 `CLI::ValidationError`。子命令用 `if (*import)` 或 `app.got_subcommand(import)` 判断是否被选中，多个子命令用 `add_subcommand` 依次添加。

### 7.2 校验失败与退出码

| 命令 | stderr 摘要 | 退出码 |
|---|---|---|
| `./cli_demo --help` | 无（帮助写 stdout） | 0 |
| `./cli_demo` | `A subcommand is required` | 2（CLI11 原始 `RequiredError` 106） |
| `./cli_demo import` | `input is required` | 2（106） |
| `./cli_demo import orders.csv --batch-size 0` | `--batch-size: Value 0 not in range [1 - 10000]` | 2（105） |
| `./cli_demo import missing.csv` | `input: 文件不存在: missing.csv` | 2（105） |
| `./cli_demo import orders.csv --nope` | `import: The following argument was not expected: --nope` | 2（109） |

`CLI11_PARSE(app, argc, argv)` 等价于 `try { app.parse(...); } catch (const CLI::ParseError& e) { return app.exit(e); }`，但 `app.exit(e)` 返回 CLI11 自己的枚举值（`CLI::ExitCodes`，失败在 100 以上），直接交给 shell 会把“参数错”和“业务失败”混在一起。手动捕获后统一映射：0 成功、1 业务失败、2 用法/校验错误、3 配置或初始化错误，脚本和 CI 才能按退出码决定重试还是告警。

> 边界：顶层选项写在子命令前面（`order-import --config c.yaml import f.csv`）；CLI 的默认值只应放在真想要默认值的选项上，需要区分“用户没传”和“用户传了空串”的覆盖项，用空串或 `get_option(...)->count() > 0` 判断。

## 八、依赖与 CMake 接入

vcpkg 清单模式下 `vcpkg.json`（见 1.2）声明依赖，CMake 通过工具链文件接入：

```bash
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release -DCMAKE_TOOLCHAIN_FILE="$VCPKG_ROOT/scripts/buildsystems/vcpkg.cmake"
cmake --build build -j 8 && ./build/order-import --help
```

四个依赖各自 `find_package(<Pkg> CONFIG REQUIRED)`，然后一句 `target_link_libraries(order-import PRIVATE spdlog::spdlog fmt::fmt yaml-cpp::yaml-cpp CLI11::CLI11)`（完整 CMakeLists 见第十章）。

| 依赖 | CMake 目标 | 头文件 | 链接方式 |
|---|---|---|---|
| spdlog | `spdlog::spdlog` | `<spdlog/spdlog.h>` | vcpkg 默认带外部 fmt |
| fmt | `fmt::fmt` | `<fmt/format.h>` 或 `<spdlog/fmt/fmt.h>` | 与 spdlog 共用同一份 |
| yaml-cpp | `yaml-cpp::yaml-cpp` | `<yaml-cpp/yaml.h>` | 需编译的库；旧目标 `yaml-cpp` 已弃用 |
| CLI11 | `CLI11::CLI11` | `<CLI/CLI.hpp>` | header-only，导入目标 |

配置阶段 vcpkg 把依赖装到 `build/vcpkg_installed/`，`CMAKE_TOOLCHAIN_FILE` 只在首次配置生效，换路径要删缓存或新建目录。业务代码直接调 `fmt::format` 就显式链接 `fmt::fmt`；写 `yaml-cpp` 而不是 `yaml-cpp::yaml-cpp` 会收到弃用警告；Windows 动态三元组下记得拷贝 `$<TARGET_RUNTIME_DLLS:order-import>`。

> 边界：vcpkg 的 spdlog 默认特性 `fmt` 会删掉内置 `spdlog/fmt/bundled` 并改写 `tweakme.h` 打开 `SPDLOG_FMT_EXTERNAL`。自己编译 spdlog 时同样要保证 `SPDLOG_FMT_EXTERNAL` 与所链接的 fmt 一致，否则一个进程里出现两个 fmt 命名空间的符号。

## 九、常见故障排查

### 9.1 日志类

| 现象 | 根因 | 排查与修复 |
|---|---|---|
| 日志重复：同一输出里每条出现两遍 | 同一 sink 被加入两次；两个模块各自创建 console logger 并 `set_default_logger`；header-only spdlog 在多个动态库各有一份 registry，同名 logger 初始化两次 | 全文搜索 `set_default_logger`、sink 构造点，一个进程只初始化一次；动态库场景由主程序创建 logger 传下去，或用编译版 spdlog。先确认“控制台一条 + 文件一条”不算重复 |
| 启动后日志一条不出 | 级别拼成 `INFO`、`Warning`、`eror` 或带尾随空格，`from_str` 静默返回 `off`；logger/sink 级别被设成 `off` | 配置层白名单校验 + 显式映射；启动第一条 info 打印最终 level；`grep -n level config.yaml` |
| 格式串崩溃或编译不过 | printf 风格 `%d` 传字符串是 UB；运行期模板没包 `fmt::runtime` 编译失败；包了之后格式符非法抛 `fmt::format_error`，未捕获直接 `std::terminate`；日志正文含 `{}` 被当占位符 | 字面量格式串交给编译期检查；运行期模板加载时试格式化一次并捕获；用户内容统一 `LOG_INFO("{}", text)` |
| 轮转失败或磁盘写满 | 日志目录不存在，sink 构造抛 `spdlog_ex`；与系统 logrotate 同时操作同一文件，进程仍写已删除 inode；`max_size` 写成 5 KB 疯狂轮转；`max_files=0` 不清理历史 | 启动时 `create_directories`；`ls -li logs/` 看 inode 是否变化，`lsof -p <pid> \| grep log` 看打开的 fd；文件交给 spdlog 自己切，必须叠加 logrotate 时用 `copytruncate` |
| 退出后最后几条日志丢失 | 异步 logger 没调 `spdlog::shutdown()` / `flush()`；用了 `overrun_oldest` 队列满丢最旧；`fork()` 后子进程沿用父进程的 thread_pool | 退出路径统一 shutdown；关键日志队列满用 `block`；fork 后重新初始化 logger；`SIGKILL` 无法补救，关键审计日志同步写或单独落库 |

### 9.2 配置与命令行类

| 现象 | 根因 | 排查与修复 |
|---|---|---|
| 配置缺字段，运行到一半才崩 | 以为缺失字段会报错，实际 `YAML::BadConversion` 未捕获，或空字符串在业务里当下标；只校验了部分字段 | 读 YAML 前先判 `!node \|\| node.IsNull()`；默认值兜底，必填项启动时一次列全；`validate` 放在创建 logger 和业务对象之前 |
| 环境变量覆盖错或不生效 | 空串被当成覆盖值；`stoi("12abc")` 得到 12；布尔只认 `true`；优先级写反；`--log-level` 默认值压住配置文件；systemd 下工作目录不是项目目录，没读到 `config.yaml` | 空串视为未设置；整串校验；单测覆盖“文件值 + 环境变量覆盖 + CLI 覆盖”矩阵；启动日志打印实际读取路径与最终值 |
| 命令行参数解析失败 | 选项写在子命令后面（顶层选项不认）；`-b -1` 被当成新选项；解析异常未捕获 | 选项放子命令前或用 `-b=-1`；`try/catch (const CLI::ParseError&)` 后调 `app.exit(e)`；失败命令与 stderr 原文写进排障手册 |
| 退出码不对，重试脚本误判 | 所有错误都 return 1；`-h` 走异常分支返回非 0；直接返回 CLI11 的 100+ 原始码 | 统一约定 0/1/2/3 并写进 `--help`；`app.exit(e) == 0 ? 0 : 2`；监控只把约定外的码当异常 |

## 十、最佳实践案例

![C++日志与配置案例执行流程](./assets/03-Cpp日志与配置/03-案例执行流程.svg)

### 10.1 案例背景

运营小组每天要把渠道发来的订单 CSV 导进内部系统。旧脚本把日志级别和日志目录写死在代码里，换环境就得改代码重编译；日志只有 `std::cout`，没有时间和级别，还会把用户邮箱原样打出来；参数写错要么崩溃要么静默返回 0。目标：写一个 `order-import` CLI 工具，日志级别、日志目录、批大小可由 YAML、环境变量和命令行配置；启动时完成类型校验和 fail-fast；日志异步落盘并轮转，debug 日志里的邮箱脱敏；退出码约定 `0` 成功、`1` 业务失败（打不开文件或无有效行）、`2` 命令行用法错误、`3` 配置或日志初始化失败。

### 10.2 案例实操

小工具用 header-only 的 `config.hpp`、`log.hpp` 减少样板，`vcpkg.json` 用 1.2 节那份，另有 `CMakeLists.txt`、`config.yaml`、`orders.csv`、`src/main.cpp`。

**CMakeLists.txt**：

```cmake
cmake_minimum_required(VERSION 3.28)
project(order_import LANGUAGES CXX)
set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
find_package(spdlog CONFIG REQUIRED)
find_package(fmt CONFIG REQUIRED)
find_package(yaml-cpp CONFIG REQUIRED)
find_package(CLI11 CONFIG REQUIRED)
add_executable(order-import src/main.cpp)
target_link_libraries(order-import PRIVATE spdlog::spdlog fmt::fmt yaml-cpp::yaml-cpp CLI11::CLI11)
target_compile_options(order-import PRIVATE -Wall -Wextra -Wpedantic)  # MSVC 改 /W4
```

**src/config.hpp**：

```cpp
#pragma once
#include <yaml-cpp/yaml.h>
#include <cstdlib>
#include <filesystem>
#include <optional>
#include <set>
#include <stdexcept>
#include <string>
#include <type_traits>
namespace order {
struct Config {
    std::string logLevel{"info"}, logDir{"logs"};
    int batchSize{100};
    std::string apiToken;   // 只从环境变量读取，不写进配置文件
};
struct ConfigError : std::runtime_error { using std::runtime_error::runtime_error; };

inline std::optional<std::string> getEnv(const char* name) {   // 空串不算覆盖
    const char* raw = std::getenv(name);
    return (raw == nullptr || *raw == '\0') ? std::nullopt : std::optional<std::string>(raw);
}
// 优先级：默认值 < YAML 文件 < 环境变量；命令行覆盖由 main 追加
inline Config loadConfig(const std::optional<std::string>& cliPath) {
    Config cfg;   // 第 1 层：代码默认值
    std::optional<std::string> file = cliPath ? cliPath : getEnv("ORDER_IMPORT_CONFIG");
    if (!file && std::filesystem::exists("config.yaml")) file = "config.yaml";
    if (file) {   // 第 2 层：文件覆盖默认值
        if (!std::filesystem::exists(*file)) throw ConfigError("配置文件不存在: " + *file);
        YAML::Node root;
        try { root = YAML::LoadFile(*file); } catch (const YAML::Exception& e) { throw ConfigError("解析 " + *file + " 失败: " + e.what()); }
        if (!root.IsMap()) throw ConfigError("顶层必须是映射: " + *file);
        static const std::set<std::string> kKeys{"log_level", "log_dir", "batch_size"};
        for (const auto& item : root) {
            const std::string key = item.first.as<std::string>();
            if (!kKeys.contains(key)) throw ConfigError("未知配置项 '" + key + "' (" + *file + ")");
        }
        auto read = [&](const char* key, auto& target) {
            const YAML::Node node = root[key];
            if (!node || node.IsNull()) return;   // 缺字段保留默认值
            try { target = node.as<std::decay_t<decltype(target)>>(); }
            catch (const YAML::Exception& e) { throw ConfigError(std::string(key) + " 类型错误: " + e.what()); }
        };
        read("log_level", cfg.logLevel); read("log_dir", cfg.logDir); read("batch_size", cfg.batchSize);
    }
    // 第 3 层：环境变量覆盖文件
    if (auto v = getEnv("ORDER_IMPORT_LOG_LEVEL")) cfg.logLevel = *v;
    if (auto v = getEnv("ORDER_IMPORT_LOG_DIR")) cfg.logDir = *v;
    if (auto v = getEnv("ORDER_IMPORT_BATCH_SIZE")) {
        std::size_t used = 0; long long n = 0;
        try { n = std::stoll(*v, &used); } catch (const std::exception&) { throw ConfigError("ORDER_IMPORT_BATCH_SIZE 不是整数: " + *v); }
        if (used != v->size() || n < 1 || n > 10000) throw ConfigError("ORDER_IMPORT_BATCH_SIZE 需为 1..10000，实际: " + *v);
        cfg.batchSize = static_cast<int>(n);
    }
    cfg.apiToken = getEnv("ORDER_IMPORT_API_TOKEN").value_or("");
    return cfg;
}

inline void validate(const Config& cfg) {
    static const std::set<std::string> kLevels{"trace", "debug", "info", "warn", "error", "critical", "off"};
    if (!kLevels.contains(cfg.logLevel)) throw ConfigError("log_level='" + cfg.logLevel + "' 非法，可选 trace/debug/info/warn/error/critical/off");
    if (cfg.logDir.empty()) throw ConfigError("log_dir 不能为空");
    if (cfg.batchSize < 1 || cfg.batchSize > 10000) throw ConfigError("batch_size 超出 1..10000");
}
} // namespace order
```

**src/log.hpp**：

```cpp
#pragma once
#ifndef SPDLOG_ACTIVE_LEVEL
#define SPDLOG_ACTIVE_LEVEL SPDLOG_LEVEL_TRACE   // 必须在 include spdlog 之前
#endif
#include <spdlog/async.h>
#include <spdlog/sinks/rotating_file_sink.h>
#include <spdlog/sinks/stdout_color_sinks.h>
#include <spdlog/spdlog.h>
#include <chrono>
#include <filesystem>
#include <string_view>
#include <utility>
#include <vector>
namespace order::log {
inline spdlog::level::level_enum toLevel(const std::string& s) {
    // 不用 spdlog::level::from_str：它对拼错或大小写不对的级别静默返回 off
    static const std::pair<std::string_view, spdlog::level::level_enum> kMap[] = {
        {"trace", spdlog::level::trace}, {"debug", spdlog::level::debug}, {"info", spdlog::level::info},
        {"warn", spdlog::level::warn}, {"error", spdlog::level::err}, {"critical", spdlog::level::critical}};
    for (const auto& [name, level] : kMap) if (s == name) return level;
    return spdlog::level::off;
}
// 控制台 + 轮转文件的异步 logger；目录建不了或文件打不开时抛异常
inline std::shared_ptr<spdlog::logger> init(const std::string& logDir, const std::string& level) {
    std::filesystem::create_directories(logDir);
    const auto filePath = (std::filesystem::path(logDir) / "order-import.log").string();
    spdlog::init_thread_pool(8192, 1);
    std::vector<spdlog::sink_ptr> sinks{
        std::make_shared<spdlog::sinks::stdout_color_sink_mt>(),
        std::make_shared<spdlog::sinks::rotating_file_sink_mt>(filePath, 5 * 1024 * 1024, 3),
    };
    auto logger = std::make_shared<spdlog::async_logger>(
        "order-import", sinks.begin(), sinks.end(), spdlog::thread_pool(), spdlog::async_overflow_policy::block);
    logger->set_level(toLevel(level));
    logger->set_pattern("[%Y-%m-%d %H:%M:%S.%e] [%l] [%t] %v");
    logger->flush_on(spdlog::level::warn);
    spdlog::flush_every(std::chrono::seconds(3)); spdlog::set_default_logger(logger);
    return logger;
}
inline std::string maskEmail(std::string_view email) {
    const auto at = email.find('@');
    if (at == std::string_view::npos || at == 0) return "***";
    return std::string(1, email.front()) + "***" + std::string(email.substr(at));
}
} // namespace order::log

#define LOG_DEBUG(...) SPDLOG_LOGGER_DEBUG(spdlog::default_logger_raw(), __VA_ARGS__)
#define LOG_INFO(...)  SPDLOG_LOGGER_INFO(spdlog::default_logger_raw(), __VA_ARGS__)
#define LOG_WARN(...)  SPDLOG_LOGGER_WARN(spdlog::default_logger_raw(), __VA_ARGS__)
#define LOG_ERROR(...) SPDLOG_LOGGER_ERROR(spdlog::default_logger_raw(), __VA_ARGS__)
```

**src/main.cpp**：

```cpp
#include "config.hpp"
#include "log.hpp"
#include <CLI/CLI.hpp>
#include <spdlog/fmt/fmt.h>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <optional>
#include <sstream>
namespace {
int runImport(const order::Config& cfg, const std::string& input) {
    std::ifstream file;
    std::istream* in = &std::cin;
    if (input != "-") {
        file.open(input);
        if (!file) { LOG_ERROR("cannot open input {}", input); return 1; }
        in = &file;
    }
    std::filesystem::create_directories("out");
    std::ofstream out("out/orders_clean.csv");
    if (!out) { LOG_ERROR("cannot write out/orders_clean.csv"); return 1; }
    long long seen = 0, valid = 0, skipped = 0;
    double total = 0.0;
    std::string line;
    while (std::getline(*in, line)) {
        ++seen;
        if (line.empty() || line.rfind("id,", 0) == 0) continue;   // 空行和表头
        std::istringstream row(line);
        std::string id, email, amountText;
        if (!std::getline(row, id, ',') || !std::getline(row, email, ',') || !std::getline(row, amountText)) {
            ++skipped; LOG_WARN("line {} invalid format", seen); continue;
        }
        double amount = 0.0;
        try {
            std::size_t used = 0;
            amount = std::stod(amountText, &used);
            if (used != amountText.size() || amount < 0) throw std::invalid_argument("amount");
        } catch (const std::exception&) {
            ++skipped; LOG_WARN("line {} invalid amount '{}'", seen, amountText); continue;
        }
        ++valid; total += amount;
        LOG_DEBUG("order id={} email={} amount={:.2f}", id, order::log::maskEmail(email), amount);
        out << id << ',' << email << ',' << fmt::format("{:.2f}", amount) << '\n';
        if (valid % cfg.batchSize == 0) LOG_INFO("progress valid={} skipped={}", valid, skipped);
    }
    LOG_INFO("summary seen={} valid={} skipped={} total={:.2f}", seen, valid, skipped, total);
    std::cout << fmt::format("valid={} skipped={} total={:.2f}\n", valid, skipped, total);
    return valid == 0 ? 1 : 0;
}
} // namespace
int main(int argc, char** argv) {
    CLI::App app{"订单导入工具：校验 CSV 并写出干净数据", "order-import"};
    std::string configPath, cliLevel, cliLogDir, input;
    int cliBatch = 0;
    app.add_option("input", input, "输入文件，- 表示标准输入")->required();
    app.add_option("-c,--config", configPath, "YAML 配置（默认 ORDER_IMPORT_CONFIG 或 ./config.yaml）");
    app.add_option("--log-level", cliLevel, "覆盖日志级别");
    app.add_option("--log-dir", cliLogDir, "覆盖日志目录");
    app.add_option("-b,--batch-size", cliBatch, "每批条数（覆盖配置）")->check(CLI::Range(1, 10000));
    try { app.parse(argc, argv); }
    catch (const CLI::ParseError& e) { return app.exit(e) == 0 ? 0 : 2; }   // 0=帮助，2=用法或校验错误
    order::Config cfg;
    try {
        cfg = order::loadConfig(configPath.empty() ? std::nullopt : std::optional<std::string>(configPath));
        if (!cliLevel.empty()) cfg.logLevel = cliLevel;   // 第 4 层：命令行优先级最高
        if (!cliLogDir.empty()) cfg.logDir = cliLogDir;
        if (app.get_option("--batch-size")->count() > 0) cfg.batchSize = cliBatch;
        order::validate(cfg);
        order::log::init(cfg.logDir, cfg.logLevel);   // 配置通过才初始化日志：fail-fast
    } catch (const order::ConfigError& e) {
        std::cerr << "config error: " << e.what() << '\n';
        return 3;
    } catch (const std::exception& e) {
        std::cerr << "logger init failed: " << e.what() << '\n';
        return 3;
    }
    LOG_INFO("start config: log_level={} log_dir={} batch_size={} api_token={}",   // 只打白名单字段并脱敏
             cfg.logLevel, cfg.logDir, cfg.batchSize, cfg.apiToken.empty() ? "(unset)" : "***");
    const int rc = runImport(cfg, input);
    LOG_INFO("exit code={}", rc);
    spdlog::shutdown();
    return rc;
}
```

`config.yaml` 与 `orders.csv`：

```yaml
log_level: info
log_dir: logs
batch_size: 2
```

```csv
id,email,amount
1001,alice@example.com,12.50
1002,bob@example.com,-3
1003,carol@example.com,99.90
broken-line
1004,dave@example.com,7.25
1005,erin@example.com,abc
1006,frank@example.com,30.00
```

按 8.1 配置并构建后运行 `./build/order-import orders.csv`（离线验证可用 `clang++ -std=c++20 -DSPDLOG_FMT_EXTERNAL -Isrc src/main.cpp -lspdlog -lfmt -lyaml-cpp -o order-import`）：

```text
[2026-11-20 10:15:30.123] [info] [183978] start config: log_level=info log_dir=logs batch_size=2 api_token=(unset)
[2026-11-20 10:15:30.123] [warning] [183978] line 3 invalid amount '-3'
[2026-11-20 10:15:30.123] [info] [183978] progress valid=2 skipped=1
[2026-11-20 10:15:30.123] [warning] [183978] line 5 invalid format
[2026-11-20 10:15:30.123] [warning] [183978] line 7 invalid amount 'abc'
[2026-11-20 10:15:30.123] [info] [183978] progress valid=4 skipped=3
[2026-11-20 10:15:30.123] [info] [183978] summary seen=8 valid=4 skipped=3 total=149.65
[2026-11-20 10:15:30.123] [info] [183978] exit code=0
valid=4 skipped=3 total=149.65
```

`out/orders_clean.csv` 只剩 4 条合法订单（`1001,alice@example.com,12.50`、`1003,carol@example.com,99.90`、`1004,dave@example.com,7.25`、`1006,frank@example.com,30.00`），`logs/order-import.log` 留下同样的日志，超过 5 MB 自动轮转。

环境变量覆盖文件：`ORDER_IMPORT_LOG_LEVEL=debug ./build/order-import orders.csv` 会多出 4 条 debug，邮箱已脱敏（节选）：

```text
[2026-11-20 10:16:02.201] [info] [184001] start config: log_level=debug log_dir=logs batch_size=2 api_token=(unset)
[2026-11-20 10:16:02.201] [debug] [184001] order id=1001 email=a***@example.com amount=12.50
[2026-11-20 10:16:02.201] [debug] [184001] order id=1003 email=c***@example.com amount=99.90
```

错误与退出码验证：

```text
$ ORDER_IMPORT_LOG_LEVEL=warning ./build/order-import orders.csv; echo "exit=$?"
config error: log_level='warning' 非法，可选 trace/debug/info/warn/error/critical/off
exit=3
$ ./build/order-import orders.csv --batch-size 0; echo "exit=$?"
--batch-size: Value 0 not in range [1 - 10000]
Run with --help for more information.
exit=2
```

### 10.3 案例结果

一次运行把 8 行输入中的 4 条合法订单写入 `out/orders_clean.csv`，`total=149.65`（12.50 + 99.90 + 7.25 + 30.00），非法行按物理行号定位到第 3、5、7 行；`logs/order-import.log` 与终端日志一致，单文件上限 5 MB、保留 3 个历史文件；`ORDER_IMPORT_LOG_LEVEL=debug` 后日志多出脱敏后的订单明细（`a***@example.com`）；设置 `ORDER_IMPORT_API_TOKEN` 后摘要里只出现 `api_token=***`；退出码按 0/1/2/3 区分成功、业务失败、用法错误、配置错误。汇总行 `valid=...` 与日志同写 stdout，重定向到文件时先后顺序可能交错，脚本应读退出码而不是解析日志行。

失败模式与复盘：

- 第一版直接用 `spdlog::level::from_str(cfg.logLevel)`，还配了 `catch`；但它不抛异常，对 `INFO`、`eror` 这类写法静默返回 `off`。配置写成 `INFO` 后服务正常启动、日志文件为空，查了很久。改成白名单校验 + 显式 `toLevel` 映射后，写错级别启动即返回 3。
- 第一版直接构造 `rotating_logger_mt("logs/app.log", ...)`，部署机上没有 `logs/` 目录，构造抛 `spdlog_ex` 未被捕获，进程 abort（134）。加 `create_directories` 并把初始化放进 `try/catch` 后，失败时输出 `logger init failed` 并返回 3。
- 异步 logger 最初没在退出前调 `spdlog::shutdown()`，压测两万行时每次最后几百行没落盘；加上 `shutdown()` 并保留 `flush_every(3s)` 后，文件行数每次一致。
- 第一版给 `--log-level` 设了默认值 `"info"`，命令行默认值永远覆盖 `config.yaml` 里的 `log_level: debug`；改成“空串表示未指定”，并用 `get_option("--batch-size")->count() > 0` 判断用户是否显式传了批大小。
- 批大小最初用 `std::stoi` 且没检查 `used`，`ORDER_IMPORT_BATCH_SIZE=12abc` 被当成 12；改为 `stoll` + `used == v->size()` 整串校验后 `12abc` 启动即报错。热加载最初想用 `std::atomic<std::shared_ptr<const Config>>`，Apple libc++ 编译不过（`not trivially copyable`），改用 6.3 的 mutex 快照。
- 日志里最初直接打印完整邮箱和配置结构体，测试环境日志被安全扫描标出个人信息；改成 `maskEmail` + 白名单字段后只出现 `a***@example.com` 与 `***`。
