---
title: "C++序列化与RPC"
category: "05-后端"
---

# C++序列化与RPC

> 这篇从 C++ 服务的三种数据交换方式讲起，经过 nlohmann/json 的解析、序列化与异常边界，Protobuf 的 proto3 契约、字段编号与兼容规则、`protoc` 生成与 CMake 接入，gRPC C++ 同步一元调用、deadline、状态码、元数据、连接复用与重试边界，最后落到订单查询服务的完整案例。
>
> 学完能在 C++ 服务里安全解析与生成 JSON，定义向后兼容的 proto3 契约，写出带超时、trace id、受限重试和日志的一元调用，并按现象定位 JSON 解析异常、字段编号冲突、`DEADLINE_EXCEEDED`、`UNAVAILABLE` 和连接泄漏。

## 一、序列化选型与整体边界

![C++序列化与RPC技术全景](./assets/04-Cpp序列化与RPC/01-技术全景.svg)

C++ 标准库没有序列化和 RPC，全部依赖第三方库。选型先看数据要跨过哪条边界：跨浏览器、需要人眼可读的边界用 JSON；服务之间、契约稳定、追求紧凑和代码生成的边界用 Protobuf + gRPC。

![一、序列化选型与整体边界](./assets/04-Cpp序列化与RPC/02-一-序列化选型与整体边界.svg)

### 1.1 三种方式的定位

**核心判断**：对外边界用 JSON，因为自描述、可调试、跨语言门槛低；内部服务边界用 Protobuf + gRPC，因为契约能生成代码、字段按编号兼容、传输紧凑。分界线放在网关：网关做 JSON 与 Protobuf 互转和错误码映射，内部只传强类型消息。

| 维度 | JSON（nlohmann/json） | Protobuf（proto3） | gRPC C++（一元同步） |
|---|---|---|---|
| 契约 | 无 schema 或另写 OpenAPI，弱约束 | `.proto` 强类型，生成代码 | `.proto` 的 service，生成 Stub/Service |
| 编码与场景 | 文本、字段名随行，对外 API、配置、日志 | 二进制、只编编号，内部契约、快照 | HTTP/2 上的 protobuf，内部服务间 RPC |
| 兼容 | 忽略未知字段、默认值、只加可选 | 编号不复用、`reserved`、默认值 | 同 protobuf，加状态码与超时 |
| 风险 | 异常、类型错、大整数丢精度 | 改编号或类型、误判默认值 | deadline 缺失、连接不复用、重试放大 |

- 对外接口只给 JSON，gRPC 留在内网；同一份数据内部只保留一种主表示；先定失败形态（异常/`nullopt` vs 状态码），在网关显式映射，不把异常文本透传成 500。

### 1.2 版本基线与工具链

> 版本基线（2026-11）：

语言与构建沿用前两篇：C++20、CMake 3.31+；macOS 依赖 `brew install grpc protobuf nlohmann-json cmake ninja`，其他平台走 vcpkg 清单，`protoc --version` 应为 `libprotoc 29.3`。

| 组件 | 版本 | 说明 |
|---|---|---|
| nlohmann/json | 3.12.x | 单头文件 `nlohmann/json.hpp` |
| Protobuf | 5.29+（protoc 29+） | 与 gRPC 1.70 配套，示例按 29.3 |
| gRPC C++ | 1.70+ | 同步 API 稳定；回调/异步 API 变化多 |

> 边界：`protoc` 是生成器，`libprotobuf` 是运行库，`grpc_cpp_plugin` 是 gRPC 插件，三者必须配套。系统 `protoc` 配 vcpkg 的库，是后面链接错误和 `gencode` 版本崩溃的根源。

## 二、JSON：nlohmann/json 的解析与序列化

nlohmann/json 用 `json` 一个类型表示所有值：对象是 `std::map`、数组是 `std::vector`、数字是 `int64_t`/`uint64_t`/`double`。写起来像动态语言，错误全部在运行期暴露，多数访问在失败时抛异常。

### 2.1 引入、解析与输出

```cpp
// json_basic.cpp
#include <iostream>
#include <nlohmann/json.hpp>
using json = nlohmann::json;

int main() {
    json order = {{"order_id", "ORD-1001"}, {"total_cents", 129900}, {"paid", true}};
    order["items"] = json::array();
    order["items"].push_back({{"sku", "A-1"}, {"qty", 2}});
    std::string text = order.dump();        // 紧凑输出：{"items":[{"qty":2,"sku":"A-1"}],...}
    json parsed = json::parse(text);        // 从字符串解析
    std::cout << parsed["items"][0]["sku"].get<std::string>() << ' '
              << parsed["total_cents"].get<long long>() << '\n';   // A-1 129900
}
```

`json` 用 `std::map` 存对象，`dump()` 的键按字典序输出（`items`、`order_id`、`paid`、`total_cents`），与插入顺序无关。金额用「分」的整数而非浮点；需要保留插入顺序用 `nlohmann::ordered_json`，它是数组式存储、按键查找线性扫描，大对象明显变慢；`dump(2)` 的缩进只适合人看，不打进日志。

### 2.2 异常边界：parse 与访问异常

`json::parse` 默认对语法错误抛 `json::parse_error`（`json::exception` 的子类），`what()` 带行号、列号与最后读到的片段。调用方必须在边界捕获，异常穿过 gRPC handler 或线程入口会直接 `std::terminate`。

```cpp
// json_parse_error.cpp
#include <iostream>
#include <nlohmann/json.hpp>
#include <optional>
#include <string_view>
using json = nlohmann::json;

std::optional<json> try_parse(std::string_view body) {
    try { return json::parse(body); }                 // 语法错误抛 parse_error
    catch (const json::parse_error& e) { std::cerr << e.what() << '\n'; return std::nullopt; }
}

int main() {
    auto bad = try_parse(R"({"order_id": "ORD-1001",})");   // 尾随逗号不合法
    // 不想用异常：第三个参数传 false，失败返回 discarded 值，不抛也没有诊断
    json d = json::parse(R"({"order_id": )", nullptr, false);
    std::cout << std::boolalpha << bad.has_value() << ' ' << d.is_discarded() << '\n';   // false true
}
```

运行后 `e.what()` 形如 `[json.exception.parse_error.101] parse error at line 1, column 25: syntax error while parsing object key - unexpected '}'; expected string literal`（列号随库版本可能差 1），程序最后一行输出 `false true`。

| 异常 | 典型触发 | 处理 |
|---|---|---|
| `parse_error`（101 等） | 尾随逗号、注释、单引号、未转义换行、截断的 body | 入口捕获，记录 `what()` 与 body 前 200 字节，返回 400 或跳过坏记录 |
| `type_error`（302/304/306） | 键存在但类型不符，或对非对象调用 `value` | 先 `is_string()`/`is_number_integer()`/`is_object()` 判型 |
| `out_of_range`（403） | `at("k")` 键不存在 | 先 `contains`，或用 `value()` 给默认值 |
| `type_error`（316 / NaN，dump） | 字符串含非法 UTF-8，或含 NaN/Inf | 入口校验编码；`error_handler_t::replace`；序列化前 `std::isfinite` 检查 |

> 边界：`json::parse(s, nullptr, false)` 只适合「非法就整条丢弃」，诊断全丢；服务端解析外部请求应捕获 `parse_error` 记日志，否则线上只看到 400，查不到坏在哪一列。默认不接受注释和尾随逗号，不要为了省事打开宽松选项收外部输入。库对输入没有大小和嵌套深度上限：嵌套解析走堆栈不会爆调用栈，但内存随输入增长，`dump(2)` 对深嵌套按深度倍增输出，入口先限制 body 大小与合理的嵌套层数。

### 2.3 缺失字段、null 与类型错误

| 写法 | 键缺失 | 键存在但类型不符 | 键值为 `null` |
|---|---|---|---|
| `j["k"]`（非 const） | **插入** `null` 并返回引用 | 返回引用，`get` 时才报错 | 返回 `null` 引用 |
| `j.at("k")` | 抛 `out_of_range.403` | 返回引用，`get` 时抛 `type_error` | 返回 `null` 引用 |
| `j.value("k", def)` | 返回 `def` | 抛 `type_error.302` | 抛 `type_error.302` |
| `j.contains("k")` + 判型 | `false` | `true`，需自己判型 | `true`，`is_null()` 为 `true` |

```cpp
// json_access.cpp
#include <iostream>
#include <nlohmann/json.hpp>
using json = nlohmann::json;

int main() {
    json j = json::parse(R"({"order_id":"ORD-1001","total":"1299.00","coupon":null})");
    try { (void)j.value("total", 0LL); }          // 默认值是 long long，字符串转不了
    catch (const json::type_error& e) { std::cout << "value: " << e.what() << '\n'; }
    try { (void)j.value("coupon", std::string("NONE")); }   // null 不是缺失
    catch (const json::type_error& e) { std::cout << "null: " << e.what() << '\n'; }
}
```

预期输出：

```text
value: [json.exception.type_error.302] type must be number, but is string
null: [json.exception.type_error.302] type must be string, but is null
```

读取字段的顺序固定：`find`/`contains` → 判 `is_null`（当缺失）→ 判 `is_xxx` → `get<T>()`。项目里封装成 `require_string`、`require_int64`、`optional_string`，类型不符抛带字段名的异常，由上层决定「整条请求失败」还是「单条记录跳过」。

> 边界：`value("k", 0)` 的返回类型由默认值推导，字段存 `uint64` 大值时默认值写 `0`（`int`）会被截断成 `-1`，应写 `j.value<std::uint64_t>("k", 0)`。只读逻辑里别用非 const 的 `operator[]`：`if (j["k"] == 0)` 会把对象改大，再 `contains("k")` 就是 `true` 了。

### 2.4 数字精度与大整数

不带小数点且在 64 位整数范围内的字面量存成 `int64_t`/`uint64_t`，精确；带小数点、指数或超出 64 位范围的存成 `double`，超过 2^53 后不保证精确。

```cpp
// json_number.cpp
#include <cstdint>
#include <iostream>
#include <nlohmann/json.hpp>
using json = nlohmann::json;

int main() {
    // 2^53 + 1：double 存不下，但按整数解析时是 int64，值不丢
    json j = json::parse(R"({"snowflake_id": 9007199254740993, "amount": 19.99})");
    std::cout << std::boolalpha << j["snowflake_id"].is_number_integer() << ' '
              << j["snowflake_id"].get<std::int64_t>() << ' ' << j.dump() << '\n';
    // 超出 64 位整数范围：退化成 double，下方 dump 末尾数字已丢失精度（逐版本显示可能略有差异）
    json big = json::parse(R"({"snowflake_id": 123456789012345678901234567890})");
    std::cout << big["snowflake_id"].dump() << '\n';
}
```

上方程序输出 `true 9007199254740993 {"amount":19.99,"snowflake_id":9007199254740993}` 与 `1.2345678901234568e+29`：int64 范围里的整数精确，超出后静默变 `double`。C++ 端解析精确不代表链路安全：同一段 JSON 被 JavaScript 或任何用 `double` 读 JSON 的消费者拿到，`9007199254740993` 会变成 `9007199254740992`，回传就永久错了。约定：订单号、用户 ID、雪花 ID 一律用 JSON 字符串传输；金额用最小货币单位的整数（分），字段名带 `_cents`；接收数字字段先 `is_number_integer()` 再 `get<std::int64_t>()`。`1E1000` 这类溢出 `double` 的字面量解析时抛 `out_of_range.406`，极大整数不报错而是静默变 `double`，只能靠字符串契约兜底。

### 2.5 嵌套结构：from_json / to_json

不要在业务代码里一层层 `j["a"]["b"][0]`。在结构体所在命名空间提供 `from_json`（写出方向对应 `to_json`），就能用 `j.get<Order>()` 读入、`json j = order` 写出，嵌套数组会递归调用元素的转换函数。下面只写读取方向，`to_json` 完全对称（<span v-pre>`j = {{"key", value}}`</span>，`std::optional` 为空时省略该键）。

```cpp
// json_struct.cpp
#include <iostream>
#include <nlohmann/json.hpp>
#include <optional>
#include <vector>
using json = nlohmann::json;

struct OrderItem { std::string sku; int quantity{}; long long unit_price_cents{}; };
struct Order {
    std::string order_id, currency{"CNY"};
    std::vector<OrderItem> items;
    std::optional<std::string> coupon;          // 缺失或 null 都是 nullopt
};
void from_json(const json& j, OrderItem& it) {
    it.sku = j.at("sku").get<std::string>();
    it.quantity = j.at("quantity").get<int>();
    it.unit_price_cents = j.at("unit_price_cents").get<long long>();
}
void from_json(const json& j, Order& o) {
    o.order_id = j.at("order_id").get<std::string>();           // 必填：缺了抛异常
    o.currency = j.value("currency", std::string("CNY"));       // 可选：缺失用默认值
    o.items = j.value("items", std::vector<OrderItem>{});       // 可选：缺失 -> 空数组
    if (j.contains("coupon") && j["coupon"].is_string()) o.coupon = j["coupon"].get<std::string>();
}
int main() {
    json j = json::parse(R"({"order_id":"ORD-1001","items":[{"sku":"SKU-A1",)"
                         R"("quantity":2,"unit_price_cents":49900}],"coupon":null,"schema_version":3})");
    Order o = j.get<Order>();                   // 未知字段 schema_version 被忽略
    std::cout << o.order_id << ' ' << o.currency << ' ' << o.items.size()
              << ' ' << (o.coupon ? *o.coupon : "-") << '\n';   // ORD-1001 CNY 1 -
}
```

必填字段用 `at()` 加 `get<T>()`，缺了就抛让上层拒绝这条记录；可选字段用 `find`/`value` + 判型 + 默认值。注意 `value()` 只对「键不存在」返回默认值，键存在但值为 `null` 或类型不符照样抛 `type_error`——这正是把 `null` 当缺失处理的原因。

### 2.6 版本兼容规则

| 变更 | 老读取方遇到时 | 规则 |
|---|---|---|
| 新增可选字段 | 忽略 | 允许；读取方给默认值，不假设新字段一定到达 |
| 新增语义上的必填字段 | 缺失导致业务失败 | 禁止直接加；先加可选，双端升级后再收紧 |
| 删除字段 | 读不到，走默认值 | 先停写，读取代码多留一个发布周期 |
| 字段改名 | 按旧名读不到 | 视为删除 + 新增；解析层同时接受新旧名，写端只写新名 |
| 类型变化（数字 ↔ 字符串）、枚举新增取值 | 抛 `type_error` 或整条丢弃 | 类型禁止改，新增字段迁移；字符串枚举 + `default` 分支保留未知值 |

兼容是双向的：老读新靠「忽略未知字段 + 默认值」，新读旧靠「可选字段 + 宽容枚举 + 入口限制大小与分页」。测试至少准备三份样本：旧版 JSON、当前 JSON、带未知字段和缺失可选字段的 JSON，都要解析成同一个结构体。

## 三、Protobuf：契约、生成与 CMake 接入

Protobuf 的兼容性来自一条硬规则：**字段编号才是线上的字段标识，名字只存在于源码里**。编号和类型一旦发布就冻结，所有演进规则都是这条规则的推论。

### 3.1 proto3 消息定义与字段编号

`proto/order/v1/order.proto`（全文，3.4 生成、第四章示例与第七章案例共用）：

```proto
syntax = "proto3";
package order.v1;
service OrderService {
  rpc GetOrder(GetOrderRequest) returns (GetOrderReply);
}

message GetOrderRequest {
  string order_id = 1;
}
message OrderItem {
  string sku = 1;
  int32 quantity = 2;
  int64 unit_price_cents = 3;
}
message GetOrderReply {
  string order_id = 1;
  string user_id = 2;
  string status = 3;
  repeated OrderItem items = 4;
  int64 total_cents = 5;
  string currency = 6;
  reserved 7;                       // 7 号字段 legacy_channel 已下线：编号和名字一起保留
  reserved "legacy_channel";
  optional string coupon_code = 8;  // 显式 presence：has_coupon_code()
  int64 created_at_ms = 9;          // 后加字段：老客户端忽略，新客户端默认 0
}
```

编号与类型规则：

- 编号 1–15 的 tag 占 1 字节，留给最常用字段；16–2047 占 2 字节；19000–19999 保留，不能使用；上限 2^29−1，不能为 0。
- 标量默认值：数值 0、`bool` false、`string`/`bytes` `""`、枚举第一个值（必须以 `XXX_UNSPECIFIED = 0` 开头）、`repeated` 为空；子消息未设置时 `has_xxx()` 为 false。
- 负数用 `sint32`/`sint64`（zigzag 编码，`int32` 写负数固定占 10 字节）；`fixed32/64` 是定长 4/8 字节，`sfixed` 为有符号版；`repeated T` 生成 `add_xxx()`、`xxx_size()`、`xxx(i)`。

### 3.2 兼容规则：编号、类型与 reserved

| 改动 | 是否兼容 | 正确做法 |
|---|---|---|
| 新增字段（用新编号） | 兼容 | 老端忽略未知字段，新端读到默认值 |
| 删除字段 | 两步走 | 先 `reserved` 编号与名字；旧端发来的该字段被新端丢弃 |
| 复用已删除的编号（或修改字段编号） | **破坏** | 旧数据或老客户端会被解析成新字段的垃圾值，禁止；只能新增字段替代 |
| `int32` ↔ `int64`、`uint32` ↔ `uint64`、`bool` | 兼容 | 都是 varint；扩宽可以，超范围会被截断 |
| `string` ↔ `bytes` | 兼容 | 都是 length-delimited；转 `string` 前必须是合法 UTF-8 |
| `fixed32` ↔ `sfixed32`、`fixed64` ↔ `sfixed64` | 兼容 | 都是定长，位模式相同，符号解释不同 |
| `sint32` ↔ `int32`、`int32` ↔ `fixed32` | **破坏** | zigzag 与补码、varint 与定长互不兼容 |
| 改字段名 | 二进制兼容，JSON 破坏 | 二进制按编号；gRPC JSON 映射与 `json_name` 按名字 |
| 枚举新增取值 | 二进制兼容 | proto3 开放枚举保留未知值，业务必须有 `default` 分支 |

> 边界：`reserved` 只解决「编号不再被误用」，不解决「旧客户端还在发已删除字段」。删除字段先停写、保留忽略，等下游全部升级且旧数据过期后再删解析代码。老客户端发来的未知字段服务端默认丢弃，不会报错。

### 3.3 默认值与 presence 语义

proto3 的标量、枚举、`repeated` 没有「未设置」状态：没传就是 0、`""`、`false`、空列表，编码在线上可能完全不出现。解析端无法区分「对端没传」和「对端传了 0」。

```cpp
// proto_defaults.cpp（节选，依赖生成的 order.pb.h）
order::v1::GetOrderReply reply;   // 新消息：所有字段都是默认值
std::cout << std::boolalpha << reply.order_id().empty() << ' ' << reply.total_cents()
          << ' ' << reply.items_size() << ' ' << reply.has_coupon_code() << '\n';  // true 0 0 false
reply.set_coupon_code("");        // 显式设为空串
std::cout << reply.has_coupon_code() << '\n';   // true：与未设置可区分
```

- 普通标量没有 presence：`set_total_cents(0)` 与没传编码相同，需要区分就加 `optional`（生成 `has_xxx()`/`clear_xxx()`）或让 0 成为合法业务值；子消息字段天然有 presence（`has_address()`），`oneof` 用 `xxx_case()` 判断，`repeated`/`map` 只能看 `size()==0`。`optional` 只用在「0 或空串有业务含义」的字段，例如优惠码、折扣金额。

### 3.4 protoc 生成 C++ 代码

```bash
mkdir -p gen
protoc -I proto --cpp_out=gen --grpc_out=gen --plugin=protoc-gen-grpc="$(which grpc_cpp_plugin)" proto/order/v1/order.proto
find gen -type f | sort     # 输出 gen/order/v1/ 下 order.pb.{h,cc} 与 order.grpc.pb.{h,cc} 四个文件
```

`order.pb.h/.cc` 是消息类：`GetOrderRequest`、`GetOrderReply`、`OrderItem`，以及 `set_order_id`、`items_size()`、`add_items()`、`SerializeAsString`。`order.grpc.pb.h/.cc` 是服务代码：服务端基类 `order::v1::OrderService::Service`、客户端桩 `order::v1::OrderService::NewStub(channel)`。生成文件不手改、不进仓库，改 `.proto` 后重新生成；`.grpc.pb.h` 已包含 `.pb.h`，业务代码只 include `"order/v1/order.grpc.pb.h"`。

> 边界：`--grpc_out` 必须带 `--plugin=protoc-gen-grpc=<路径>`，否则报 `protoc-gen-grpc: program not found or is not executable`。`protoc` 与 `grpc_cpp_plugin` 版本不配套时，可能生成失败或生成的代码调用不存在的运行库接口，工具链必须整体同版本。

### 3.5 CMake 接入

vcpkg 清单 `vcpkg.json`：`{"name": "order-service", "version": "1.0.0", "dependencies": ["grpc", "protobuf"]}`。

`CMakeLists.txt`（完整文件，`src/` 下的源码在第七章补上）：

```cmake
cmake_minimum_required(VERSION 3.31)
project(order_service CXX)
set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
find_package(Protobuf REQUIRED)      # Module 模式：变量 Protobuf_PROTOC_EXECUTABLE
find_package(gRPC CONFIG REQUIRED)   # Config 模式：目标 gRPC::grpc++、gRPC::grpc_cpp_plugin
set(GEN ${CMAKE_CURRENT_BINARY_DIR}/gen)
set(PROTO ${CMAKE_CURRENT_SOURCE_DIR}/proto/order/v1/order.proto)

# proto -> C++：proto 改动时自动重新生成，生成物不进仓库
add_custom_command(
  OUTPUT ${GEN}/order/v1/order.pb.cc ${GEN}/order/v1/order.pb.h
         ${GEN}/order/v1/order.grpc.pb.cc ${GEN}/order/v1/order.grpc.pb.h
  COMMAND ${CMAKE_COMMAND} -E make_directory ${GEN}
  COMMAND ${Protobuf_PROTOC_EXECUTABLE} -I ${CMAKE_CURRENT_SOURCE_DIR}/proto
          --cpp_out=${GEN} --grpc_out=${GEN}
          --plugin=protoc-gen-grpc=$<TARGET_FILE:gRPC::grpc_cpp_plugin> ${PROTO}
  DEPENDS ${PROTO} VERBATIM)

# 生成代码装进静态库；PUBLIC 把 include 路径和 protobuf/gRPC 依赖传给使用方
add_library(order_proto STATIC ${GEN}/order/v1/order.pb.cc ${GEN}/order/v1/order.grpc.pb.cc)
target_include_directories(order_proto PUBLIC ${GEN})
target_link_libraries(order_proto PUBLIC protobuf::libprotobuf gRPC::grpc++)
add_executable(order_server src/server.cpp)
target_link_libraries(order_server PRIVATE order_proto)
add_executable(order_client src/client.cpp)
target_link_libraries(order_client PRIVATE order_proto)
```

- `find_package(Protobuf)` 走 Module 模式时用变量 `Protobuf_PROTOC_EXECUTABLE`；改用 `find_package(Protobuf CONFIG REQUIRED)` 时 protoc 是可执行目标 `protobuf::protoc`。两种模式不要交叉引用变量与目标。
- `--plugin=protoc-gen-grpc=$<TARGET_FILE:gRPC::grpc_cpp_plugin>` 直接用导入的可执行目标，跨平台不用手拼 `.exe`。`order_proto` 的 `PUBLIC` 不能省：`order_server`/`order_client` 只链 `order_proto`，靠传递依赖拿到 `gRPC::grpc++` 与生成头文件目录。

## 四、gRPC C++：同步一元调用

同步 API 用起来像本地函数：客户端阻塞在 `stub->GetOrder(&ctx, req, &reply)`，服务端在 `OrderService::Service` 的虚函数里填 `reply`、返回 `grpc::Status`。元信息挂在每次调用自己的 `ClientContext` 或 `ServerContext` 上。

### 4.1 服务端与客户端最小闭环

服务端 `server_min.cpp` 与客户端 `client_min.cpp` 复用 3.1 的 proto 与 3.5 的生成库，各加一个可执行目标即可运行：

```cpp
// server_min.cpp
#include <grpcpp/grpcpp.h>
#include <iostream>
#include "order/v1/order.grpc.pb.h"

class OrderService final : public order::v1::OrderService::Service {
    grpc::Status GetOrder(grpc::ServerContext*, const order::v1::GetOrderRequest* req,
                          order::v1::GetOrderReply* reply) override {
        if (req->order_id() != "ORD-1001") return {grpc::StatusCode::NOT_FOUND, "order not found"};
        reply->set_order_id("ORD-1001"); reply->set_total_cents(129900);
        return grpc::Status::OK;
    }
};
int main() {
    OrderService service;
    int port = 0;
    grpc::ServerBuilder builder;
    builder.AddListeningPort("0.0.0.0:50051", grpc::InsecureServerCredentials(), &port);
    builder.RegisterService(&service);          // 不注册就返回 UNIMPLEMENTED
    auto server = builder.BuildAndStart();
    if (!server || port == 0) return 1;
    std::cout << "listening on " << port << '\n';
    server->Wait();                             // 阻塞到 Shutdown
}
```

```cpp
// client_min.cpp
#include <chrono>
#include <grpcpp/grpcpp.h>
#include <iostream>
#include "order/v1/order.grpc.pb.h"

int main() {
    auto channel = grpc::CreateChannel("127.0.0.1:50051", grpc::InsecureChannelCredentials());
    auto stub = order::v1::OrderService::NewStub(channel);
    grpc::ClientContext ctx;                    // 每次调用一个，不能复用
    ctx.set_deadline(std::chrono::system_clock::now() + std::chrono::milliseconds(300));
    ctx.AddMetadata("x-trace-id", "tr-0001");
    order::v1::GetOrderRequest req; req.set_order_id("ORD-1001");
    order::v1::GetOrderReply reply;
    grpc::Status st = stub->GetOrder(&ctx, req, &reply);
    if (!st.ok()) { std::cerr << st.error_code() << ' ' << st.error_message() << '\n'; return 1; }
    std::cout << reply.order_id() << " total=" << reply.total_cents() << '\n';   // ORD-1001 total=129900
}
```

`grpc::CreateChannel` 是惰性的，创建时不连接，第一次调用才解析与建连；默认 fail-fast，channel 未就绪时调用立即返回 `UNAVAILABLE`，不会等到 deadline。

### 4.2 deadline、状态码与错误处理

deadline 是客户端的硬上限，到点后 gRPC 取消调用，客户端得到 `DEADLINE_EXCEEDED`，服务端 `ServerContext::IsCancelled()` 变为 true。同步服务端默认一个调用占一个线程，handler 里若是一整段 `sleep_for` 或没有超时的下游调用，取消后它仍会占着线程跑完，所以服务端必须分段检查取消。

```cpp
grpc::ClientContext ctx;                    // 客户端：每次尝试一个 deadline
ctx.set_deadline(std::chrono::system_clock::now() + std::chrono::milliseconds(250));
// 服务端（ServerContext* ctx_server）：分段工作并检查取消；deadline 到点或客户端取消后 IsCancelled() 为 true
for (int i = 0; i < 25; ++i) {
    if (ctx_server->IsCancelled()) return {grpc::StatusCode::CANCELLED, "cancelled by client"};
    std::this_thread::sleep_for(std::chrono::milliseconds(20));
}
```

deadline 按调用链递减：网关 1 秒、订单服务 250 毫秒、订单服务调库存服务 150 毫秒。下游必须小于上游，否则上游先超时返回，下游还在做无用功。`ServerContext` 不暴露剩余时间，服务端按自己的预算给下游设 deadline，并在入口和耗时步骤前后查 `IsCancelled()`。

| 状态码 | 服务端什么时候返回 | 客户端默认动作 |
|---|---|---|
| `INVALID_ARGUMENT` | 参数缺失、格式非法，与系统状态无关 | 不重试，调用方修参数 |
| `NOT_FOUND` / `ALREADY_EXISTS` | 资源不存在 / 唯一键冲突 | 不重试；映射为 404 或业务冲突 |
| `PERMISSION_DENIED` / `UNAUTHENTICATED` | 无权限 / 未认证 | 不重试 |
| `FAILED_PRECONDITION` / `ABORTED` | 当前状态不允许 / 并发冲突 | 不自动重试，业务决定是否重读再提交 |
| `RESOURCE_EXHAUSTED` | 限流、配额用尽、消息超过大小上限 | 不立即重试，退避或降级 |
| `DEADLINE_EXCEEDED` | 调用方 deadline 到点 | 默认不重试，预算已消耗 |
| `UNAVAILABLE` | 服务暂时不可用、连接失败、重启中 | 幂等调用可按策略重试 |
| `UNIMPLEMENTED` / `INTERNAL` / `UNKNOWN` / `DATA_LOSS` | 方法没注册、服务端 bug、未包装的异常、数据损坏 | 不重试，按部署或 bug 处理并告警 |

服务端返回错误用 `grpc::Status(code, message)`，`message` 是给人看的简短英文，不塞堆栈、SQL 或内部主机名；需要机器可读的细节时，把 `google.rpc.BadRequest` 或自定义 proto 序列化后放进第三个参数 `details`，客户端用 `st.error_details()` 反序列化。客户端按 `st.error_code()` 分流，不要比较 `error_message()` 文本——措辞随 gRPC 版本和平台会变（例如 `Deadline Exceeded`）。可能抛异常的 handler 逻辑（JSON 解析、下游封装）要自己 `try/catch` 转成 `INTERNAL`，异常穿过 handler 只会得到 `UNKNOWN` 甚至让进程崩溃。

> 边界：`ctx.set_wait_for_ready(true)` 会让调用在 channel 未就绪时排队等到 deadline，而不是快速失败；只用于启动探活或必须成功的后台任务，不要给用户请求打开。

### 4.3 元数据与 trace 字段

元数据是挂在调用上的 HTTP/2 头，适合放 trace id、租户、令牌、路由标签，不放业务数据。键名用小写字母、数字和 `-_.`，`grpc-` 前缀保留给协议，二进制值键名以 `-bin` 结尾。

```cpp
ctx.AddMetadata("x-trace-id", "tr-7f31");                      // 客户端发送
const auto& md = context->client_metadata();                   // 服务端读取
auto it = md.find("x-trace-id");
const std::string trace = it == md.end() ? "-" : std::string(it->second.data(), it->second.size());
context->AddInitialMetadata("x-server", "order-01");           // 随响应头返回
context->AddTrailingMetadata("x-order-source", "seed");        // 随 trailer 返回
```

同步调用返回后，客户端用 `ctx.GetServerInitialMetadata()` 与 `ctx.GetServerTrailingMetadata()` 读取服务端返回的两组元数据。元数据往返有大小限制，不要把列表数据塞进 metadata；`ClientContext` 只能在发起调用的线程使用，不能跨线程共享，每次重试都要新建一个。

### 4.4 异步与流式的适用边界

同步 API 一个调用占一个线程，适合并发几百以内、逻辑以 CPU 或简单下游查询为主的服务。超出这个范围再考虑另外两套接口：

| 场景 | 接口 | 要点 |
|---|---|---|
| 并发几千连接、大部分时间等下游 | 回调 API（`CallbackServerContext` / `ClientUnaryReactor`） | 少量线程跑大量调用，handler 返回 reactor，完成时回调 `OnDone`；不能写阻塞代码 |
| 服务端返回大列表 | 服务端流（`ServerWriter<T>` / `ClientReader<T>`） | 一次请求多次 `Write`；客户端循环 `Read` 直到 `false`，最后 `Finish()` 取状态 |
| 客户端上传批量数据 | 客户端流（`ClientWriter<T>` / `ServerReader<T>`） | 多次 `Write` 后 `WritesDone()`，服务端 `Read` 到 `false` 后 `Finish()` 返回汇总 |
| 双向实时同步 | 双向流（`ClientReaderWriter<T>`） | 读写方向要分离处理，复杂性最高，优先用简单模式替代 |

> 边界：服务端流在 handler 里对 `ServerWriter<T>` 循环 `Write`，返回 `false` 或 `ctx->IsCancelled()` 就停；单条消息默认接收上限是 4 MB，超过直接 `RESOURCE_EXHAUSTED`，列表接口超限时改分页或流式，不要只把 `SetMaxReceiveMessageSize` 调到几百 MB；流式接口的 deadline 要覆盖整个传输过程，不能按单条消息估。

## 五、连接复用、重试边界与版本升级

### 5.1 Channel 与 Stub 复用

`grpc::Channel` 线程安全，内部维护名称解析、TCP/HTTP2 连接、重连和负载均衡；`Stub` 只是 channel 加方法描述的轻量包装，从同一个 channel 反复建 Stub 不会新建连接。正确做法是进程启动时建一次 channel，每个服务建一个 Stub 长期复用。

```cpp
class OrderClient {
public:
    explicit OrderClient(const std::string& target) {
        grpc::ChannelArguments args;
        args.SetInt("grpc.keepalive_time_ms", 120000);           // 空闲 2 分钟发 PING
        args.SetInt("grpc.keepalive_timeout_ms", 20000);         // PING 20 秒无响应判死
        args.SetInt("grpc.keepalive_permit_without_calls", 1);
        args.SetMaxReceiveMessageSize(8 << 20);                  // 单条响应上限 8 MB
        channel_ = grpc::CreateCustomChannel(target, grpc::InsecureChannelCredentials(), args);
        stub_ = order::v1::OrderService::NewStub(channel_);      // 生产把 creds 换成 SslCredentials
    }
    order::v1::OrderService::Stub& stub() { return *stub_; }
private:
    std::shared_ptr<grpc::Channel> channel_;
    std::unique_ptr<order::v1::OrderService::Stub> stub_;
};
```

每请求新建 channel 的代价：每次重新 TCP（以及 TLS）握手、socket 与文件描述符持续增长、关闭方留下大量 `TIME_WAIT`、延迟多一个 RTT 以上，压测时 fd 数随 QPS 线性上涨直到 `Too many open files`。

> 边界：channel 与 stub 要在 `main` 的作用域内构造和析构，不要放进比 gRPC 运行时活得更久的全局对象；退出阶段静态对象析构顺序不可控，channel 析构时可能访问已销毁的运行时。长连接还会被 NAT 或四层负载均衡静默断开，keepalive 时间要小于中间设备的空闲超时，客户端与服务端参数要匹配。

### 5.2 重试边界与退避

**核心判断**：重试只对「幂等 + 可重试状态码 + 总预算内还有剩余」的调用开放，三个条件缺一不可。

| 调用类型 | 是否幂等 | 默认策略 | 说明 |
|---|---|---|---|
| 查询（`GetOrder`、`ListOrders`） | 是 | 重试 `UNAVAILABLE`，最多 2–3 次 | 每次独立短 deadline，外层有总预算 |
| 写操作（创建订单、扣款） | 否 | 不重试 | 请求可能已到达服务端，重试产生重复订单 |
| 带幂等键的写操作 | 是（业务保证） | 可重试 `UNAVAILABLE` | 请求带唯一 `request_id`，服务端按它去重 |
| 返回 `DEADLINE_EXCEEDED` 或 `INVALID_ARGUMENT` / `NOT_FOUND` / `PERMISSION_DENIED` | — | 不重试 | 前者预算已耗尽，后者重试不改变结果，只放大日志和负载 |

即使状态码是 `UNAVAILABLE`，也不代表「服务端一定没处理」：可能服务端处理完但响应前连接断了。所以写操作能否重试只取决于业务幂等，不取决于状态码。重试节奏用指数退避加随机抖动（例如 50ms、100ms、200ms，抖动 ±20%），避免下游恢复瞬间被成倍的重试流量再次打垮。每次尝试的可用时间是 `min(单次 deadline, 总预算剩余)`，总预算耗尽就不再发起新尝试。

gRPC Core 本身支持通过 service config 声明重试策略，但 C++ 侧配置式接口偏底层，重试次数、总预算和 attempt 日志都不如应用层封装直观。用一层薄封装做重试，把 `attempt` 写进日志，排障时能直接看出重试有没有生效；不要同时开启两层重试，次数会相乘。

### 5.3 调用日志与 trace id

一条调用链要能串起来，靠的是同一个 trace id 在客户端每条重试日志、metadata、服务端日志里都出现：

- 入口（网关或客户端最外层）生成 trace id，上游已传 `x-trace-id` 或 W3C `traceparent` 时沿用；客户端把它放进 metadata，每个 attempt 的日志带 `trace_id`、`method`、`attempt`、`code`、`latency_ms`。
- 服务端从 `client_metadata()` 取 `x-trace-id` 写进该请求每条日志，缺失时记 `-` 不补造；日志只记录标识和结果，不打印完整请求体与响应体（体积大，且可能含手机号、地址等敏感字段）。

```text
level=info svc=order-client method=/order.v1.OrderService/GetOrder trace_id=tr-7f32 order_id=ORD-RETRY attempt=2 code=UNAVAILABLE latency_ms=1
```

多服务、跨进程的完整链路追踪交给 OpenTelemetry：C++ 侧接入 OpenTelemetry SDK 与 gRPC 的 tracing 插件，由它创建 span 和注入上下文，业务日志继续带同一个 trace id。

### 5.4 版本升级注意事项

| 升级项 | 必须同步的动作 | 常见坑 |
|---|---|---|
| `protoc` / `libprotobuf` | 用同一套工具链重新生成全部 `.pb.cc`，运行库与生成代码同版本 | 运行时 gencode 版本不匹配错误或直接 abort |
| gRPC C++ | 与 protobuf 版本成对升级（gRPC 对 protobuf 有版本区间），优先由 vcpkg 一次升完 | 系统 `protoc` 生成、链 vcpkg 的库，链接期符号冲突或运行期崩溃 |
| `.proto` 契约 | 先加字段并让所有读端上线，再由写端写新字段；删除相反：先停写、`reserved`、等旧数据过期 | 复用编号、改类型、读写两端同时发布导致旧客户端只读到默认值 |
| nlohmann/json | 固定版本（vcpkg 清单或锁文件），升级后跑 JSON 样例与单测 | 数值输出格式、异常行为细节变化 |
| 生成的代码 | 不提交生成物、不手改；CI 每次从 `.proto` 重新生成 | 仓库里旧生成物与新 proto 不一致，本地能编、CI 编出旧行为 |

升级顺序的经验法则：契约变更总是「先读后写、先加后删」，运行库变更总是「生成器和库一起换」，任何一项升级都要能在 CI 里从干净目录完整构建一次。

## 六、常见故障排查

先看现象落在哪一层：JSON 解析失败看异常类型与 `what()`；protobuf 看生成物与编号；gRPC 先看状态码，再看连接与 deadline。

| 现象 | 常见原因 | 定位与处理 |
|---|---|---|
| JSON 抛 `parse_error.101` | 尾随逗号、注释、单引号、未转义换行、截断的响应 | 看 `e.what()` 的行列与 `last read`；打印原始 body 前 200 字节；入口捕获并返回 400 |
| JSON 抛 `type_error.302` / `304` / `306` | 字段是 `null`、字符串或浮点，代码直接 `get<int>` / `get<string>` | `contains` + `is_null` + 判型；`null` 当缺失；坏记录按条隔离，不拖垮整批 |
| JSON 大整数末位变了 | 雪花 ID 以 number 传输，被 JS 或其他 `double` 消费者读走 | 抓包看原始 body；ID 改字符串；C++ 侧先确认 `is_number_integer()`；金额用分 |
| JSON 占满内存或极慢 | 未限制 body 大小、嵌套过深、对大对象 `dump(2)`、用 `ordered_json` 存大对象 | 入口限制大小与嵌套深度；日志用紧凑 `dump()`；不受信任输入解析成 `json` |
| protoc 报 `Field number 3 has already been used` | 同一消息里编号重复，或撞上 `reserved` 区间 | 换一个从未用过的新编号；`reserved` 的编号不能再用 |
| 上线后字段读出脏值或旧字段突然为空 | 复用了已删除字段的编号，或改了字段类型 | 对比历史 proto 的 `reserved`；用 `protoc --descriptor_set_out` 导出 descriptor 做版本 diff |
| 启动即崩，提示 gencode 与运行库版本不匹配 | `protoc` 与链接的 `libprotobuf` 不是同一版本 | 统一工具链（同一个 vcpkg 工具链文件），重新生成全部 `.pb.cc` 并全量重编 |
| 链接错误 `undefined reference to google::protobuf::...` 或 `grpc::...` | 生成 `.cc` 没进 target；只链了 `protobuf::libprotobuf` 没链 `gRPC::grpc++`；系统库与 vcpkg 混用 | 看链接命令行；`order_proto` 用 `PUBLIC` 传递依赖；首次配置传 `CMAKE_TOOLCHAIN_FILE` |
| 客户端 `DEADLINE_EXCEEDED`（服务端日志可能是 `CANCELLED`） | 下游慢、deadline 太短、服务端同步阻塞（整段 sleep、锁、下游无超时或线程被占满） | 客户端日志看 latency 与 attempt；服务端查 `IsCancelled()`、线程数与分段耗时；deadline 逐层递减；客户端超时后服务端随后感知取消并记 `CANCELLED` 是正常现象 |
| 客户端 `UNAVAILABLE` | 服务未启动、端口错、连接被 NAT/LB 空闲断开、keepalive 不匹配、服务重启中 | `nc -vz host port`、`ss -lntp`；看 channel 状态；配置匹配的 keepalive；只对幂等调用重试 |
| 客户端 `UNIMPLEMENTED` / `RESOURCE_EXHAUSTED` | 方法没注册、proto 没重新生成 / 单条消息超过默认 4 MB 上限 | `RegisterService` 与重新生成并全量部署；`grpcurl list` 看方法；消息改分页或流式，确需放大时两端同调 `SetMaxReceiveMessageSize` |
| fd 持续上涨、`Too many open files`，或线程数随并发暴涨不回落 | 每请求 `CreateChannel` / `NewStub`；channel 未析构；同步服务端一请求一线程且 handler 卡在下游 | `lsof -p <pid> \| wc -l`、`ss -tanp \| grep 50051 \| wc -l`、`top -H`；复用 channel 与 stub 并在 `main` 作用域析构；所有下游调用设 deadline；高并发换回调 API |

```bash
ss -lntp | grep 50051                  # Linux：服务是否在听；macOS 用 lsof -nP -iTCP:50051 -sTCP:LISTEN
ss -tanp | grep 50051 | wc -l          # 连接数；进程句柄数用 lsof -p "$(pgrep order_server)" | wc -l
grpcurl -plaintext 127.0.0.1:50051 list   # 服务端启用反射插件后，不用 proto 也能调试
grpcurl -plaintext -d '{"order_id":"ORD-1001"}' 127.0.0.1:50051 order.v1.OrderService/GetOrder
```

> 边界：`grpcurl` 依赖服务端注册反射插件（`grpc::reflection::InitProtoReflectionServerBuilderPlugin()` 并链接 `gRPC::grpc++_reflection`）。没有反射时用 `-proto proto/order/v1/order.proto` 指定契约文件，仍可调试；生产环境可以关闭反射减少暴露面。

## 七、最佳实践案例

![C++序列化与RPC案例执行流程](./assets/04-Cpp序列化与RPC/03-案例执行流程.svg)

### 7.1 案例背景

订单服务用 C++ 提供 `OrderService.GetOrder` 给上游网关查询订单详情，种子订单在进程内构造。上一版服务每请求新建 channel、所有错误都返回 `UNKNOWN`、handler 里整段 `sleep_for` 等下游；一次慢订单导致同步线程被占满，重试逻辑又把超时订单放大了三倍。

目标：客户端每次尝试 250ms deadline、只对 `UNAVAILABLE` 重试、最多 3 次、总预算 1 秒、退避 50ms/100ms；每次调用带 trace id 并记录状态码；错误按 4.2 的状态码语义返回。约束：C++20、gRPC 1.70+、Protobuf 5.29+、CMake 3.31+，依赖走 vcpkg，不引入服务网格和额外框架。

### 7.2 案例实操

第一步，搭出工程骨架。`proto/order/v1/order.proto` 用 3.1 的完整文件，`CMakeLists.txt` 与 `vcpkg.json` 用 3.5 的完整文件，源码为 `src/status_names.h`、`src/server.cpp`、`src/client.cpp`。先写两端共用的状态码名字表：

```cpp
// src/status_names.h
#pragma once
#include <utility>
#include <grpcpp/grpcpp.h>
inline const char* code_name(grpc::StatusCode c) {
    static const std::pair<grpc::StatusCode, const char*> kNames[] = {
        {grpc::StatusCode::OK, "OK"}, {grpc::StatusCode::CANCELLED, "CANCELLED"},
        {grpc::StatusCode::INVALID_ARGUMENT, "INVALID_ARGUMENT"},
        {grpc::StatusCode::DEADLINE_EXCEEDED, "DEADLINE_EXCEEDED"},
        {grpc::StatusCode::NOT_FOUND, "NOT_FOUND"}, {grpc::StatusCode::UNAVAILABLE, "UNAVAILABLE"}};
    for (const auto& [code, name] : kNames) if (code == c) return name;
    return "OTHER";
}
```

第二步，服务端 `src/server.cpp`。种子数据在 `seed_orders()` 里构造；`ORD-RETRY` 前两次返回 `UNAVAILABLE` 模拟下游抖动，`ORD-SLOW` 分段睡眠并检查取消模拟慢查询：

```cpp
// src/server.cpp
#include <atomic>
#include <chrono>
#include <iostream>
#include <memory>
#include <string>
#include <thread>
#include <unordered_map>
#include <utility>
#include <vector>
#include <grpcpp/grpcpp.h>
#include "order/v1/order.grpc.pb.h"
#include "status_names.h"
using order::v1::GetOrderReply;
using order::v1::GetOrderRequest;

std::vector<GetOrderReply> seed_orders() {
    std::vector<GetOrderReply> v(2);
    auto& a = v[0];
    a.set_order_id("ORD-1001"); a.set_user_id("U-2048"); a.set_status("PAID");
    a.set_currency("CNY"); a.set_total_cents(129900);
    auto* i1 = a.add_items(); i1->set_sku("SKU-A1"); i1->set_quantity(2); i1->set_unit_price_cents(49900);
    auto* i2 = a.add_items(); i2->set_sku("SKU-B7"); i2->set_quantity(1); i2->set_unit_price_cents(30100);
    a.set_coupon_code("NEW20"); a.set_created_at_ms(1794816000000);   // optional：显式 presence
    auto& b = v[1];
    b.set_order_id("ORD-RETRY"); b.set_user_id("U-3072"); b.set_status("PAID");
    b.set_currency("CNY"); b.set_total_cents(49900);
    auto* i3 = b.add_items(); i3->set_sku("SKU-C3"); i3->set_quantity(1); i3->set_unit_price_cents(49900);
    b.set_created_at_ms(1794819600000);   // 不设 coupon_code：has_coupon_code() 为 false
    return v;   // ORD-SLOW 不在种子里：它在慢查询循环里就因取消返回，走不到查表
}

class OrderServiceImpl final : public order::v1::OrderService::Service {
public:
    OrderServiceImpl() {
        for (auto& o : seed_orders()) {          // 启动后只读，查询无需加锁
            const std::string id = o.order_id();
            orders_.emplace(id, std::move(o));
        }
    }
    grpc::Status GetOrder(grpc::ServerContext* ctx, const GetOrderRequest* req,
                          GetOrderReply* reply) override {
        const auto& md = ctx->client_metadata();
        auto it = md.find("x-trace-id");
        const std::string trace = it == md.end() ? "-" : std::string(it->second.data(), it->second.size());
        const std::string& id = req->order_id();
        auto done = [&](grpc::StatusCode code, const std::string& msg) {   // 统一记日志并返回状态
            std::cout << "[server] trace=" << trace << " order=" << (id.empty() ? "<empty>" : id)
                      << " code=" << code_name(code);
            if (code != grpc::StatusCode::OK) std::cout << " msg=\"" << msg << '"';
            std::cout << '\n';
            return grpc::Status(code, msg);
        };
        if (id.empty()) return done(grpc::StatusCode::INVALID_ARGUMENT, "order_id is required");
        // 模拟下游抖动：ORD-RETRY 前两次返回 UNAVAILABLE，第三次成功
        if (id == "ORD-RETRY" && retry_attempts_.fetch_add(1) + 1 < 3)
            return done(grpc::StatusCode::UNAVAILABLE, "backend unavailable");
        // 模拟慢查询：分段睡眠并检查取消，deadline 到点后尽快退出线程
        for (int i = 0; id == "ORD-SLOW" && i < 25; ++i) {
            if (ctx->IsCancelled()) return done(grpc::StatusCode::CANCELLED, "cancelled by client");
            std::this_thread::sleep_for(std::chrono::milliseconds(20));
        }
        auto found = orders_.find(id);
        if (found == orders_.end()) return done(grpc::StatusCode::NOT_FOUND, "order " + id + " not found");
        *reply = found->second;                      // 只读快照整条拷贝（含 presence）
        return done(grpc::StatusCode::OK, "");
    }
private:
    std::unordered_map<std::string, GetOrderReply> orders_;
    std::atomic<int> retry_attempts_{0};
};

int main() {
    OrderServiceImpl service;
    int port = 0;
    grpc::ServerBuilder builder;
    builder.AddListeningPort("0.0.0.0:50051", grpc::InsecureServerCredentials(), &port);
    builder.RegisterService(&service);
    std::unique_ptr<grpc::Server> server = builder.BuildAndStart();
    if (!server || port == 0) return 1;
    std::cout << "[server] listening on 0.0.0.0:" << port << '\n';
    server->Wait();
}
```

第三步，客户端 `src/client.cpp`。Channel 与 Stub 进程级复用；`query()` 只对 `UNAVAILABLE` 重试，每次尝试用剩余总预算与单次 deadline 的较小值，并带同一个 trace id：

```cpp
// src/client.cpp
#include <algorithm>
#include <chrono>
#include <iostream>
#include <string>
#include <thread>
#include <grpcpp/grpcpp.h>
#include "order/v1/order.grpc.pb.h"
#include "status_names.h"
using order::v1::GetOrderReply;
using order::v1::GetOrderRequest;

struct RetryPolicy {
    int max_attempts = 3;
    std::chrono::milliseconds per_attempt_deadline{250}, total_budget{1000}, base_backoff{50};
};

// 只对幂等查询重试，且只重试 UNAVAILABLE；业务错误与 DEADLINE_EXCEEDED 立即返回
void query(order::v1::OrderService::Stub& stub, const std::string& order_id,
           const std::string& trace_id, const RetryPolicy& policy) {
    const auto start = std::chrono::steady_clock::now();
    for (int attempt = 1; attempt <= policy.max_attempts; ++attempt) {
        const auto elapsed = std::chrono::duration_cast<std::chrono::milliseconds>(
            std::chrono::steady_clock::now() - start);
        if (elapsed >= policy.total_budget) break;       // 总预算耗尽，不再发起新尝试
        const auto budget = std::min(policy.per_attempt_deadline, policy.total_budget - elapsed);
        grpc::ClientContext ctx;                         // 每次尝试一个，不能复用
        ctx.set_deadline(std::chrono::system_clock::now() + budget);
        ctx.AddMetadata("x-trace-id", trace_id);
        GetOrderRequest req; req.set_order_id(order_id);
        GetOrderReply reply;
        grpc::Status st = stub.GetOrder(&ctx, req, &reply);
        std::cout << "[client] trace=" << trace_id << " order="
                  << (order_id.empty() ? "<empty>" : order_id) << " attempt=" << attempt
                  << " code=" << code_name(st.error_code());
        if (st.ok()) {
            std::cout << " items=" << reply.items_size() << " total=" << reply.total_cents()
                      << ' ' << reply.currency();
            if (reply.has_coupon_code()) std::cout << " coupon=" << reply.coupon_code();
        } else {
            std::cout << " msg=\"" << st.error_message() << '"';
        }
        std::cout << '\n';
        if (st.ok() || st.error_code() != grpc::StatusCode::UNAVAILABLE || attempt == policy.max_attempts) return;
        std::this_thread::sleep_for(policy.base_backoff * (1 << (attempt - 1)));   // 50ms, 100ms
    }
}

int main() {
    // Channel 与 Stub 进程级复用：线程安全，内部维护连接与重连（参数见 5.1）
    auto channel = grpc::CreateChannel("127.0.0.1:50051", grpc::InsecureChannelCredentials());
    auto stub = order::v1::OrderService::NewStub(channel);
    const RetryPolicy policy;
    int seq = 0;
    for (const std::string& id : {"ORD-1001", "ORD-RETRY", "ORD-404", "ORD-SLOW", ""})
        query(*stub, id, "tr-7f3" + std::to_string(++seq), policy);
}
```

第四步，构建并运行：

```bash
cmake -S . -B build -G Ninja \
  -DCMAKE_TOOLCHAIN_FILE="$VCPKG_ROOT/scripts/buildsystems/vcpkg.cmake" \
  -DCMAKE_BUILD_TYPE=Release
cmake --build build
./build/order_server      # 终端一
./build/order_client      # 终端二
```

服务端预期输出（首行启动时打印，其余随请求追加）：

```text
[server] listening on 0.0.0.0:50051
[server] trace=tr-7f31 order=ORD-1001 code=OK
[server] trace=tr-7f32 order=ORD-RETRY code=UNAVAILABLE msg="backend unavailable"
[server] trace=tr-7f32 order=ORD-RETRY code=UNAVAILABLE msg="backend unavailable"
[server] trace=tr-7f32 order=ORD-RETRY code=OK
[server] trace=tr-7f33 order=ORD-404 code=NOT_FOUND msg="order ORD-404 not found"
[server] trace=tr-7f35 order=<empty> code=INVALID_ARGUMENT msg="order_id is required"
[server] trace=tr-7f34 order=ORD-SLOW code=CANCELLED msg="cancelled by client"
```

客户端预期输出（`DEADLINE_EXCEEDED` 的 `msg` 文本随版本略有差异，判断逻辑只看 `error_code()`）：

```text
[client] trace=tr-7f31 order=ORD-1001 attempt=1 code=OK items=2 total=129900 CNY coupon=NEW20
[client] trace=tr-7f32 order=ORD-RETRY attempt=1 code=UNAVAILABLE msg="backend unavailable"
[client] trace=tr-7f32 order=ORD-RETRY attempt=2 code=UNAVAILABLE msg="backend unavailable"
[client] trace=tr-7f32 order=ORD-RETRY attempt=3 code=OK items=1 total=49900 CNY
[client] trace=tr-7f33 order=ORD-404 attempt=1 code=NOT_FOUND msg="order ORD-404 not found"
[client] trace=tr-7f34 order=ORD-SLOW attempt=1 code=DEADLINE_EXCEEDED msg="Deadline Exceeded"
[client] trace=tr-7f35 order=<empty> attempt=1 code=INVALID_ARGUMENT msg="order_id is required"
```

第五步，验证错误与重试。服务端日志里 `ORD-SLOW` 的 `CANCELLED` 出现在客户端返回 `DEADLINE_EXCEEDED` 之后约 10–20 毫秒，通常排在 `tr-7f35` 的 `INVALID_ARGUMENT` 之后（两个请求各占一个服务端线程，慢查询线程在下一个 20ms 分片检查时才记日志），属于预期现象。停掉 `order_server` 再跑客户端：所有查询的每次尝试都快速返回 `UNAVAILABLE`（`msg` 形如 `failed to connect to all addresses; ... Connection refused`，平台相关的 `last error` 细节会不同），各自尝试 3 次、退避约 50ms 与 100ms 后停止，不会无限重试。服务端运行时还可用 `grpcurl -proto proto/order/v1/order.proto -plaintext -d '{"order_id":"ORD-1001"}' 127.0.0.1:50051 order.v1.OrderService/GetOrder` 直接验证同一接口：它按 proto3 JSON 映射输出，字段名转小驼峰，`int64` 输出为字符串（`"129900"`），又是 2.4 节大整数规则的一个例子。另注意 `ORD-RETRY` 的计数器在服务端进程内累计，重跑客户端前先重启服务端，否则第二次运行时它会第 1 次就成功。

### 7.3 案例结果

| 查询 | 客户端结果 | 尝试次数 | 说明 |
|---|---|---|---|
| `ORD-1001` | `OK`，items=2，total=129900 CNY，coupon=`NEW20` | 1 | 只有显式 `set_coupon_code` 的订单才带出优惠码 |
| `ORD-RETRY` | `OK`，items=1，total=49900 CNY | 3 | 前两次 `UNAVAILABLE`，退避 50ms/100ms 后第 3 次成功 |
| `ORD-404` | `NOT_FOUND` | 1 | 业务错误不重试 |
| `ORD-SLOW` | `DEADLINE_EXCEEDED` | 1 | 单次 deadline 250ms 到点；服务端约 260ms 内感知取消并记 `CANCELLED` |
| 空 `order_id` | `INVALID_ARGUMENT` | 1 | 参数校验失败，不重试 |

服务端未启动时，所有查询的每次尝试都快速返回 `UNAVAILABLE`，各自尝试 3 次、约 150ms 退避后停止；不会无限重试。
失败模式与复盘：

- 旧实现对 `ORD-SLOW` 是一整段 `sleep_for(500ms)`，客户端 250ms 超时后服务端线程仍在睡，20 个慢订单就能占满同步线程；改成 20ms 分片 + `IsCancelled()` 后，取消后最多多睡 20ms 就退出。
- 旧版重试对所有非 `OK` 生效，`ORD-404` 被查 3 次，`ORD-SLOW` 重试 3 次总耗时超过 900ms，反而拖过网关 500ms 超时；现在只重试 `UNAVAILABLE`，单次 deadline 与总预算取较小值。
- 旧客户端每请求 `CreateChannel` + `NewStub`，300 并发压测时 fd 随请求数持续上涨；改为 `main` 内创建一次 channel 和 stub，整轮查询结束进程打开的 socket 数保持常数。
- proto 草稿把下线的 `legacy_channel` 的 7 号直接给了 `coupon_code`，灰度期间旧客户端发来的 7 号字符串被新服务端解析成优惠码；最终恢复 `reserved 7` 与 `reserved "legacy_channel"`，`coupon_code` 改用 8 号并加上 `optional`，靠 `has_coupon_code()` 区分「没传」与「传了空串」。
- 该服务不需要 JSON：种子数据直接是 proto 消息，边界处的 JSON 转换由网关负责，内部只传强类型消息——这正是 1.1 节的核心判断。

核对方式：示例输出在 1.2 的版本基线下按代码路径推导；`UNAVAILABLE`/`DEADLINE_EXCEEDED` 的 `msg` 文本随 gRPC 版本与平台可能略有差异，状态码、尝试次数与字段值以 `error_code()` 和响应字段为准；耗时描述（约 10–20ms、约 150ms）是逻辑推导的量级，实际随机器变化。本机没有 protoc 与 gRPC 开发库，示例代码尚未在当前环境编译运行，复现时按 7.2 第四步的命令在装有 1.2 工具链的环境中构建并逐行对照。
