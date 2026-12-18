---
title: "C++数据库访问"
category: "05-后端"
---

# C++数据库访问

> 这篇从 C++ 访问关系数据库的客户端选型讲起，经过 libmysqlclient、libpq、SQLite3 的最小示例，连接/语句/结果集的 RAII 封装，线程安全连接池，预处理与结果映射，事务模板与隔离级别，错误码与超时，最后落到订单扣减的完整案例。
>
> 学完能写出连接可复用、事务可回滚、参数不拼接、断线可恢复的 C++ 数据访问层，并能从 errno / SQLSTATE 和池指标判断问题出在连接、锁还是慢查询。

## 一、选型与调用模型

![C++数据库访问技术全景](./assets/05-Cpp数据库访问/01-技术全景.svg)

核心判断：数据库客户端只提供连接、预处理、结果集和错误码；线程安全、连接池、事务边界、重试、超时都要在服务层自己补。

### 1.1 客户端对照

| 客户端 | 接口 | 目标库 | 引入方式 | 适用 |
|---|---|---|---|---|
| libmysqlclient | C API：`MYSQL*`、`MYSQL_STMT*` | MySQL | `mysqlclient.pc` | 依赖最轻、直接控制协议 |
| MySQL Connector/C++ | C++：JDBC 风格 `sql::Connection` | MySQL | 独立库，底层依赖 libmysqlclient | 习惯 JDBC、想要异常与 ResultSet |
| libpq | C API：`PGconn*`、`PGresult*` | PostgreSQL | `libpq.pc` | 需要单行模式、异步、流水线 |
| libpqxx | C++：`pqxx::connection`、`pqxx::work` | PostgreSQL | `libpqxx.pc` | 想要 RAII、事务对象、类型化异常 |
| SQLite3 | C API：`sqlite3*`、`sqlite3_stmt*` | 进程内 | `-lsqlite3` | 嵌入式、本地工具、边缘 |

### 1.2 MySQL：Connector/C++ 还是 libmysqlclient

- libmysqlclient：C API，`MYSQL` / `MYSQL_STMT` / `MYSQL_RES` 三个句柄，错误取 `mysql_errno()` / `mysql_error()` / `mysql_sqlstate()`，预处理走 `mysql_stmt_*`；文档和案例最多，依赖最轻。同一进程只链一套客户端库，两套不同版本的 libmysqlclient 混链会出现难查的内存破坏。
- Connector/C++：JDBC 风格的 `sql::Connection / PreparedStatement / ResultSet`，抛 `sql::SQLException`（带 `getErrorCode()`、`getSQLState()`、`getGeneratedKeys()`），底层仍是 libmysqlclient，部署多几个动态库（vcpkg 端口 `mysql-connector-cpp`）；另有 X DevAPI（`mysqlx`，面向文档存储，不是 SQL 首选）。需要 JDBC 风格和 vcpkg 统一管理时选它，否则直接用 libmysqlclient。

### 1.3 PostgreSQL：libpq 还是 libpqxx

- libpq：`PQconnectdb(conninfo)` 建连；`PQexecParams` 用 `$1..$n` 绑定参数（每次重新解析），复用时 `PQprepare` + `PQexecPrepared`；`PQresultStatus` 判成功，`PQresultErrorField(res, PG_DIAG_SQLSTATE)` 取 SQLSTATE，`PQerrorMessage(conn)` 取可读信息。大结果集用 `PQsetSingleRowMode()` 逐行取，高并发 IO 用 `PQsendQuery`/`PQgetResult` 或 libpq 14+ 的 pipeline 模式。
- libpqxx：`pqxx::connection` 管连接，`pqxx::work` 是事务对象（析构时未 `commit()` 自动回滚），`row["qty"].as<int>()` 转换类型，`pqxx::params` 绑定参数；`pqxx::sql_error::sqlstate()` 取状态码，`pqxx::serialization_failure`、`pqxx::deadlock_detected`、`pqxx::unique_violation` 可按类型捕获。不带连接池，用自建池或 PgBouncer。同步服务选它省 RAII，要异步或完全控制协议选 libpq。

### 1.4 直连还是连接池

SQLite3 是进程内库，没有握手和网络，连接池对它没有意义（边界见 2.4）；MySQL/PostgreSQL 是独立服务，情况相反。一次 `mysql_real_connect` 包含 TCP、认证往返（`caching_sha2_password` 常要额外一次 RSA 或 TLS 往返）和会话初始化，成本是毫秒级；每条物理连接还占数据库内存和 `max_connections` 名额。直连只适合 CLI、一次性脚本、单线程测试；服务端必须走连接池：复用握手、把并发限制在预算内、借不到时快速失败而不是拖垮数据库。

![直连还是连接池](./assets/05-Cpp数据库访问/02-直连还是连接池.svg)

池大小按数据库能承受的并发算，不按应用线程数算：起点 `CPU 核数 * 2 + 有效磁盘数`（SSD 取 `核数 * 2 + 1`），8 核实例配 8–16 条；所有实例的池上限之和不超过数据库 `max_connections` 的 80%。

> 版本基线（2026-11）：C++20、CMake 3.31+；MySQL 8.4 LTS + libmysqlclient 8.4 / Connector/C++ 9.x；PostgreSQL 17/18 + libpq 17/18 + libpqxx 7.10+；SQLite 3.50+。MySQL 8.0.34 起自动重连默认关闭、`MYSQL_OPT_RECONNECT` 弃用，重连交给连接池。

> 边界：客户端库都不保证连接线程安全。`MYSQL*`、`PGconn*`、`sqlite3*` 同一时刻只能被一个线程使用；池里借出的 `Lease` 也不要跨线程传递，否则一个线程的事务会被另一个线程的语句打断。

## 二、最小可运行示例

### 2.1 环境与依赖

- Ubuntu：`sudo apt install default-libmysqlclient-dev libpq-dev libsqlite3-dev pkg-config`（或 MySQL 官方源的 `libmysqlclient-dev`）；验证：`pkg-config --modversion mysqlclient libpq`、`sqlite3 --version`。
- macOS：`brew install mysql-client pkg-config libpq`，系统自带 sqlite3；brew 的 MySQL 客户端是 keg-only，需 `export PKG_CONFIG_PATH="$(brew --prefix mysql-client)/lib/pkgconfig:$PKG_CONFIG_PATH"`。
- vcpkg：`vcpkg install libmysqlclient libpqxx sqlite3`；CMake 用 `CMAKE_TOOLCHAIN_FILE` 接入，用法见工程化篇。

### 2.2 MySQL 最小流程

调用链是 `mysql_init` → `mysql_options`（建连/读写超时、字符集）→ `mysql_real_connect` → `mysql_query` → `mysql_store_result` → `mysql_fetch_row` → `mysql_free_result` → `mysql_close`；完整可运行版本见 8.2。两个坑：`mysql_store_result` 在空结果集和出错时都返回 `nullptr`，要再看 `mysql_errno` 区分；`mysql_query` 走文本协议，只适合无参数的固定 SQL，带参数一律用第三章的预处理。

### 2.3 PostgreSQL 最小示例

```cpp
// pg_min.cpp
#include <libpq-fe.h>
#include <iostream>
#include <memory>

int main() {
    std::unique_ptr<PGconn, decltype(&PQfinish)> conn(
        PQconnectdb("host=127.0.0.1 port=5432 dbname=orders user=app connect_timeout=3"), &PQfinish);
    if (PQstatus(conn.get()) != CONNECTION_OK) { std::cerr << PQerrorMessage(conn.get()); return 1; }
    const char* params[1] = {"SKU-1"};
    std::unique_ptr<PGresult, decltype(&PQclear)> res(
        PQexecParams(conn.get(), "SELECT qty FROM stock WHERE sku = $1", 1, nullptr, params, nullptr, nullptr, 0),
        &PQclear);
    if (PQresultStatus(res.get()) != PGRES_TUPLES_OK) {
        const char* state = PQresultErrorField(res.get(), PG_DIAG_SQLSTATE);
        std::cerr << "query: " << (state ? state : "?????") << ' ' << PQerrorMessage(conn.get());
        return 1;
    }
    if (PQntuples(res.get()) == 0) { std::cout << "not found\n"; return 0; }
    std::cout << "qty=" << (PQgetisnull(res.get(), 0, 0) ? "NULL" : PQgetvalue(res.get(), 0, 0)) << '\n';
}
```

编译运行：`g++ -std=c++20 -Wall -Wextra pg_min.cpp $(pkg-config --cflags --libs libpq) -o pg_min`，`PGPASSWORD=apppass ./pg_min` 在 `stock` 表上输出 `qty=10`。libpq 的 `PQgetvalue` 永远返回文本，`PQgetisnull` 判断 NULL，数字用 `std::stoll` / `std::from_chars` 转换；密码走 `PGPASSWORD` 或 `~/.pgpass`，不写进 conninfo 明文。

### 2.4 SQLite 最小示例与嵌入式差异

```cpp
// sqlite_min.cpp — 链接：-lsqlite3
#include <sqlite3.h>
#include <iostream>

int main() {
    sqlite3* db = nullptr;
    sqlite3_open_v2(":memory:", &db, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE, nullptr);
    sqlite3_busy_timeout(db, 3000);   // 等锁最多 3 秒，超时返回 SQLITE_BUSY
    sqlite3_exec(db, "CREATE TABLE stock(sku TEXT PRIMARY KEY, qty INTEGER NOT NULL CHECK(qty >= 0));"
                     "INSERT INTO stock VALUES('SKU-1', 10);", nullptr, nullptr, nullptr);
    sqlite3_stmt* s = nullptr;
    sqlite3_prepare_v2(db, "UPDATE stock SET qty = qty - ?1 WHERE sku = ?2 AND qty >= ?1", -1, &s, nullptr);
    sqlite3_bind_int(s, 1, 3);        // ?1 出现两次，绑定一次即可
    sqlite3_bind_text(s, 2, "SKU-1", -1, SQLITE_TRANSIENT);   // SQLITE_TRANSIENT：让 SQLite 复制一份字符串
    const int rc = sqlite3_step(s);
    std::cout << (rc == SQLITE_DONE ? "DONE" : sqlite3_errstr(rc))
              << " changed=" << sqlite3_changes(db) << '\n';
    sqlite3_finalize(s);              // 先 finalize 语句，再关连接
    sqlite3_close(db);
}
```

编译运行：`g++ -std=c++20 -Wall -Wextra sqlite_min.cpp -lsqlite3 -o sqlite_min && ./sqlite_min`，预期输出 `DONE changed=1`。RAII 映射与 MySQL 同构：`sqlite3_open_v2` 对应 `mysql_init`，`sqlite3_prepare_v2` 对应 `mysql_stmt_init + prepare`，`sqlite3_finalize` 对应 `mysql_stmt_close`。

| 维度 | MySQL / PostgreSQL | SQLite |
|---|---|---|
| 并发 | 多连接并发读写，MVCC + 行锁 | 同一时刻一个写者；WAL 下读写可并行 |
| 锁等待 | `innodb_lock_wait_timeout` / `lock_timeout` | `sqlite3_busy_timeout`，超时返回 `SQLITE_BUSY` |
| 占位符 | `?`（MySQL）/ `$1`（PG） | `?`、`?1`、`:name`，同一编号可复用 |
| 类型与主键 | 强类型；`AUTO_INCREMENT` / `GENERATED ... AS IDENTITY` | 动态类型 + 列亲和性；`INTEGER PRIMARY KEY` 即 rowid |
| 错误 | errno + SQLSTATE | 返回码 + `sqlite3_extended_errcode` / `sqlite3_errmsg` |
| 事务与池 | 连接池必需；`START TRANSACTION` / `BEGIN` | 不需要池，每线程一个连接；写事务用 `BEGIN IMMEDIATE` 先拿写锁，避免升级时 `SQLITE_BUSY` |

> 边界：SQLite 的外键约束默认关闭，每个连接都要执行 `PRAGMA foreign_keys=ON`；WAL 用 `PRAGMA journal_mode=WAL` 设置且持久化。不要把 SQLite 文件放在 NFS/SMB 上多机共享，文件锁不可靠会导致库损坏。

## 三、RAII 封装：连接、语句、结果集

### 3.1 db.hpp 之一：错误、参数与连接

要管的句柄：libmysqlclient 是 `MYSQL*` → `MYSQL_STMT*` → `MYSQL_RES*`，对应 `mysql_close` / `mysql_stmt_close` / `mysql_free_result`；libpq 是 `PGconn*` 与 `PGresult*`，对应 `PQfinish` / `PQclear`；SQLite3 是 `sqlite3*` 与 `sqlite3_stmt*`，对应 `sqlite3_close_v2` / `sqlite3_finalize`。规则只有一条：构造成功即拥有资源，析构释放；析构不抛异常；禁拷贝，按值移动（`Lease`、`Params`）或由 `unique_ptr` 持有（`Connection`）。`mysql_stmt_close` 会连带释放未取完的结果集；`mysql_stmt_result_metadata` 返回的 `MYSQL_RES*` 必须单独释放，用 `unique_ptr` 加函数指针删除器。`DbError` 同时保留 errno、SQLSTATE 和 SQL 模板，`retryable()` 把可重试的并发冲突和不可重试的错误分开。`Params` 是变体数组，花括号列表里 `int` 因禁止窄化落到 `int64_t`、`const char*` 落到 `string`、`nullptr` 落到 `monostate`（绑定为 `MYSQL_TYPE_NULL`）。`Connection` 构造时设好字符集、连接/读写超时和会话级参数；失败先 `mysql_close` 再抛，析构只负责关闭。

```cpp
// db.hpp — MySQL 8.4 + libmysqlclient 的 RAII 封装与连接池，C++20（第一段带 include，后三段直接接在后面）
#pragma once
#include <mysql/mysql.h>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <cstdlib>
#include <deque>
#include <iostream>
#include <memory>
#include <mutex>
#include <optional>
#include <stdexcept>
#include <string>
#include <thread>
#include <type_traits>
#include <utility>
#include <variant>
#include <vector>

class DbError : public std::runtime_error {
public:
    DbError(std::string msg, unsigned code, std::string state, std::string sql = {})
        : std::runtime_error(std::move(msg)), code_(code), state_(std::move(state)), sql_(std::move(sql)) {}
    unsigned code() const noexcept { return code_; }
    const std::string& sqlstate() const noexcept { return state_; }
    const std::string& sql() const noexcept { return sql_; }
    bool retryable() const noexcept {   // 死锁、锁等待超时、序列化失败：重试整个事务
        return state_ == "40001" || state_ == "40P01" || state_ == "55P03" || code_ == 1213 || code_ == 1205;
    }
private:
    unsigned code_;
    std::string state_, sql_;
};
static bool is_disconnect(unsigned code) noexcept { return code == 2006 || code == 2013 || code == 2055; }

// 只有这五种参数类型；花括号列表里 int 因禁止窄化落到 int64_t，const char* 落到 string，nullptr 落到 monostate
using Param = std::variant<std::monostate, std::int64_t, std::uint64_t, double, std::string>;
using Params = std::vector<Param>;

struct DbConfig {
    std::string host = "127.0.0.1", user, password, database;
    unsigned port = 3306, connect_timeout = 3, read_timeout = 5, write_timeout = 5;
    unsigned long max_execution_time_ms = 2000;   // 会话级 SELECT 上限（毫秒）
};
struct ExecResult { std::uint64_t affected_rows = 0, insert_id = 0; };
class ResultSet;

class Connection {
public:
    explicit Connection(const DbConfig& cfg) : raw_(mysql_init(nullptr)), born_(Clock::now()) {
        if (!raw_) throw DbError("mysql_init failed", 0, "");
        mysql_options(raw_, MYSQL_OPT_CONNECT_TIMEOUT, &cfg.connect_timeout);
        mysql_options(raw_, MYSQL_OPT_READ_TIMEOUT, &cfg.read_timeout);
        mysql_options(raw_, MYSQL_OPT_WRITE_TIMEOUT, &cfg.write_timeout);
        mysql_options(raw_, MYSQL_SET_CHARSET_NAME, "utf8mb4");
        if (!mysql_real_connect(raw_, cfg.host.c_str(), cfg.user.c_str(), cfg.password.c_str(),
                                cfg.database.c_str(), cfg.port, nullptr, 0)) {
            DbError err(std::string("connect failed: ") + mysql_error(raw_), mysql_errno(raw_), mysql_sqlstate(raw_));
            mysql_close(raw_);          // 构造函数抛异常时析构不会执行，必须在这里自己关
            raw_ = nullptr;
            throw err;
        }
        exec("SET SESSION max_execution_time = " + std::to_string(cfg.max_execution_time_ms));
        exec("SET SESSION innodb_lock_wait_timeout = 3");
    }
    ~Connection() { if (raw_) mysql_close(raw_); }
    Connection(const Connection&) = delete;
    Connection& operator=(const Connection&) = delete;
    // 文本协议：DDL、SET、事务控制；禁止把用户输入拼进 sql
    void exec(const std::string& sql) { if (mysql_real_query(raw_, sql.data(), sql.size()) != 0) throwLast("query", sql); }
    ExecResult execute(const std::string& sql, const Params& params = {});
    ResultSet query(const std::string& sql, const Params& params = {});
    bool ping() noexcept { if (mysql_ping(raw_) != 0) { broken_ = true; return false; } return true; }
    MYSQL* raw() const noexcept { return raw_; }
    bool broken() const noexcept { return broken_; }
    void markBroken() noexcept { broken_ = true; }
    std::chrono::steady_clock::time_point born_at() const noexcept { return born_; }
private:
    using Clock = std::chrono::steady_clock;
    [[noreturn]] void throwLast(const char* what, const std::string& sql) {
        const unsigned code = mysql_errno(raw_);
        std::string msg = std::string(what) + " failed: " + mysql_error(raw_), state = mysql_sqlstate(raw_);
        if (is_disconnect(code)) broken_ = true;
        throw DbError(std::move(msg), code, std::move(state), sql);
    }
    MYSQL* raw_ = nullptr;
    Clock::time_point born_;
    bool broken_ = false;
};
```

> 边界：构造函数抛异常时析构不会执行，连接失败分支必须自己 `mysql_close`。不要打开 `MYSQL_OPT_RECONNECT`：它可能在事务中途悄悄重连，客户端以为还在原事务里，实际已换了会话，锁和未提交数据全部丢失。

### 3.2 db.hpp 之二：结果集与语句

`Stmt` 构造时 prepare，失败先取错误再 `mysql_stmt_close` 再抛；`bind()` 保存参数，`executeUpdate()` 返回受影响行数与 `insert_id`，`executeQuery()` 把每列按文本取回，NULL 记为 `nullopt`。`ResultSet::as<T>()` 做显式转换，`index("sku")` 按列名取索引，SELECT 列顺序变化不会让字段错位。

```cpp
class ResultSet {
public:
    std::size_t index(const std::string& name) const {
        for (std::size_t i = 0; i < columns_.size(); ++i) if (columns_[i] == name) return i;
        throw DbError("no such column: " + name, 0, "NO_COLUMN");
    }
    std::size_t size() const noexcept { return rows_.size(); }
    bool empty() const noexcept { return rows_.empty(); }
    bool is_null(std::size_t r, std::size_t c) const { return !rows_.at(r).at(c).has_value(); }
    template <class T> T as(std::size_t r, std::size_t c) const {
        const auto& v = rows_.at(r).at(c);
        if (!v) throw DbError("unexpected NULL at column " + std::to_string(c), 0, "NULL_VALUE");
        if constexpr (std::is_same_v<T, std::string>) return *v;
        else if constexpr (std::is_integral_v<T>) return static_cast<T>(std::stoll(*v));
        else if constexpr (std::is_floating_point_v<T>) return static_cast<T>(std::stod(*v));
        else static_assert(!sizeof(T), "unsupported type");
    }
private:
    friend class Stmt;
    std::vector<std::string> columns_;
    std::vector<std::vector<std::optional<std::string>>> rows_;
};

class Stmt {
public:
    Stmt(Connection& conn, std::string sql) : conn_(conn), sql_(std::move(sql)) {
        stmt_ = mysql_stmt_init(conn_.raw());
        if (!stmt_) throw DbError("mysql_stmt_init failed", 0, "");
        if (mysql_stmt_prepare(stmt_, sql_.data(), sql_.size()) != 0) {
            DbError err = makeError("prepare");
            mysql_stmt_close(stmt_);
            throw err;
        }
    }
    ~Stmt() { if (stmt_) mysql_stmt_close(stmt_); }
    Stmt(const Stmt&) = delete;
    Stmt& operator=(const Stmt&) = delete;
    Stmt& bind(Params params) { params_ = std::move(params); return *this; }

    ExecResult executeUpdate() {
        run();
        return {static_cast<std::uint64_t>(mysql_stmt_affected_rows(stmt_)),
                static_cast<std::uint64_t>(mysql_stmt_insert_id(stmt_))};
    }
    ResultSet executeQuery() {
        std::unique_ptr<MYSQL_RES, decltype(&mysql_free_result)> meta(   // prepare 后即可取元数据
            mysql_stmt_result_metadata(stmt_), &mysql_free_result);
        if (!meta) throw DbError("query() requires a SELECT", 0, "NOT_SELECT", sql_);
        run();
        const unsigned n = mysql_num_fields(meta.get());
        MYSQL_FIELD* fields = mysql_fetch_fields(meta.get());
        constexpr std::size_t kMaxCell = 4096;                // 单列文本上限，超出报错而不是静默截断
        std::vector<std::vector<char>> buffers(n, std::vector<char>(kMaxCell));
        std::unique_ptr<bool[]> is_null(new bool[n]{});       // 不能用 vector<bool>：取不到 bool*
        std::unique_ptr<unsigned long[]> lengths(new unsigned long[n]{});
        std::vector<MYSQL_BIND> binds(n);
        for (unsigned i = 0; i < n; ++i) {
            MYSQL_BIND& b = binds[i] = MYSQL_BIND{};
            b.buffer_type = MYSQL_TYPE_STRING;                // 结果统一按文本取回，再在 as<T>() 转换
            b.buffer = buffers[i].data(); b.buffer_length = static_cast<unsigned long>(buffers[i].size());
            b.length = &lengths[i]; b.is_null = &is_null[i];
        }
        if (mysql_stmt_bind_result(stmt_, binds.data()) != 0) throw makeError("bind_result");
        if (mysql_stmt_store_result(stmt_) != 0) throw makeError("store_result");
        ResultSet rs;
        for (unsigned i = 0; i < n; ++i) rs.columns_.emplace_back(fields[i].name, fields[i].name_length);
        for (;;) {
            const int rc = mysql_stmt_fetch(stmt_);
            if (rc == MYSQL_NO_DATA) break;
            if (rc == 1) throw makeError("fetch");
            if (rc == MYSQL_DATA_TRUNCATED) throw DbError("column exceeds 4096 bytes", 0, "TRUNCATED", sql_);
            std::vector<std::optional<std::string>> row;
            row.reserve(n);
            for (unsigned i = 0; i < n; ++i)
                row.emplace_back(is_null[i] ? std::nullopt : std::optional<std::string>(std::string(buffers[i].data(), lengths[i])));
            rs.rows_.push_back(std::move(row));
        }
        return rs;
    }
private:
    void run() {
        std::vector<MYSQL_BIND> binds(params_.size());
        std::vector<unsigned long> lengths(params_.size(), 0);
        for (std::size_t i = 0; i < params_.size(); ++i) {
            MYSQL_BIND& b = binds[i] = MYSQL_BIND{};
            if (std::holds_alternative<std::monostate>(params_[i])) b.buffer_type = MYSQL_TYPE_NULL;
            else if (const auto* p = std::get_if<std::int64_t>(&params_[i])) {
                b.buffer_type = MYSQL_TYPE_LONGLONG; b.buffer = const_cast<std::int64_t*>(p); b.is_unsigned = false;
            } else if (const auto* p = std::get_if<std::uint64_t>(&params_[i])) {
                b.buffer_type = MYSQL_TYPE_LONGLONG; b.buffer = const_cast<std::uint64_t*>(p); b.is_unsigned = true;
            } else if (const auto* p = std::get_if<double>(&params_[i])) {
                b.buffer_type = MYSQL_TYPE_DOUBLE; b.buffer = const_cast<double*>(p);
            } else {
                const auto& s = std::get<std::string>(params_[i]);
                lengths[i] = static_cast<unsigned long>(s.size());
                b.buffer_type = MYSQL_TYPE_STRING; b.buffer = const_cast<char*>(s.data());
                b.buffer_length = static_cast<unsigned long>(s.size()); b.length = &lengths[i];
            }
        }
        if (!params_.empty() && mysql_stmt_bind_param(stmt_, binds.data()) != 0) throw makeError("bind_param");
        if (mysql_stmt_execute(stmt_) != 0) throw makeError("execute");
    }
    DbError makeError(const char* what) const {
        const unsigned code = mysql_stmt_errno(stmt_);
        const char* state = mysql_stmt_sqlstate(stmt_);
        std::string msg = std::string(what) + " failed: " + mysql_stmt_error(stmt_);
        if (is_disconnect(code)) conn_.markBroken();
        return DbError(std::move(msg), code, state ? state : "", sql_);
    }
    Connection& conn_;
    std::string sql_;
    MYSQL_STMT* stmt_ = nullptr;
    Params params_;
};

ExecResult Connection::execute(const std::string& sql, const Params& params) {
    Stmt stmt(*this, sql); stmt.bind(params); return stmt.executeUpdate();
}
ResultSet Connection::query(const std::string& sql, const Params& params) {
    Stmt stmt(*this, sql); stmt.bind(params); return stmt.executeQuery();
}
```

> 边界：单列文本上限 4096 字节，被截断时直接抛 `TRUNCATED`，不会静默丢数据；长文本列单独查询或分页。`mysql_stmt_store_result` 把整个结果集拉到客户端，大结果集必须分页（`WHERE id > ? ORDER BY id LIMIT ?`）。

## 四、连接池

### 4.1 状态与配置

池用一把互斥锁和一个条件变量管理空闲队列 `idle_`、在用 `in_use_`、已创建未销毁 `total_`。不变量：`total_ == idle_.size() + in_use_ + 正在创建数 ≤ max_connections`；只有空闲队列为空且 `total_ == max_connections` 时才进入等待。

| 参数 | 作用 | 建议起点 |
|---|---|---|
| `max_connections` | 物理连接上限 | 8–16，按数据库预算分配 |
| `acquire_timeout` | 借连接最长等待 | 3s，小于上游请求超时 |
| `max_lifetime` | 连接最长寿命 | 30min，小于 `wait_timeout` 与代理 idle timeout |
| 健康检查 | 借出前 `ping()` | 每次借出多 1 次 RTT；高 QPS 时改为空闲超过 N 秒才 ping |

### 4.2 db.hpp 之三：连接池实现

`acquire()` 四步：取空闲连接（锁外 `ping`，失败就销毁并返还名额）→ 未到上限就锁外新建 → 否则 `wait_until(deadline)` → 超时抛 `POOL_TIMEOUT`。`release()` 在 `Lease` 析构时调用：broken 或超过 `max_lifetime` 的连接销毁并释放名额，否则放回队尾并 `notify_one`。`mysql_close` 和建连都在锁外执行，锁只保护队列和计数。

```cpp
struct PoolConfig {
    DbConfig db;
    std::size_t max_connections = 8;
    std::chrono::milliseconds acquire_timeout{3000};
    std::chrono::seconds max_lifetime{1800};   // 短于 wait_timeout，避免借到服务端已关闭的连接
};
struct PoolStats { std::size_t total = 0, idle = 0, in_use = 0; std::uint64_t created = 0; };

class ConnectionPool {
    using Clock = std::chrono::steady_clock;
    struct Idle { std::unique_ptr<Connection> conn; Clock::time_point since; };
public:
    class Lease {
    public:
        Lease(ConnectionPool* pool, std::unique_ptr<Connection> conn) : pool_(pool), conn_(std::move(conn)) {}
        ~Lease() { if (pool_) pool_->release(std::move(conn_)); }
        Lease(Lease&& o) noexcept : pool_(std::exchange(o.pool_, nullptr)), conn_(std::move(o.conn_)) {}
        Lease(const Lease&) = delete;
        Lease& operator=(const Lease&) = delete;
        Connection& operator*() const noexcept { return *conn_; }
        Connection* operator->() const noexcept { return conn_.get(); }
    private:
        ConnectionPool* pool_;
        std::unique_ptr<Connection> conn_;
    };

    explicit ConnectionPool(PoolConfig cfg) : cfg_(std::move(cfg)) {}

    Lease acquire() {
        const auto deadline = Clock::now() + cfg_.acquire_timeout;
        std::unique_lock lk(mu_);
        for (;;) {
            if (stopping_) throw DbError("pool stopped", 0, "POOL_STOPPED");
            if (!idle_.empty()) {                     // 1) 取空闲连接，在锁外 ping
                Idle entry = std::move(idle_.front());
                idle_.pop_front();
                ++in_use_;
                lk.unlock();
                if (entry.conn->ping()) return Lease(this, std::move(entry.conn));
                entry.conn.reset();                   // 2) ping 失败：销毁连接，返还名额后重试
                lk.lock(); --in_use_; --total_; cv_.notify_one();
                continue;
            }
            if (total_ < cfg_.max_connections) {     // 3) 未到上限：锁外新建
                ++total_; ++in_use_;
                lk.unlock();
                try {
                    auto conn = std::make_unique<Connection>(cfg_.db);
                    lk.lock(); ++created_;
                    return Lease(this, std::move(conn));
                } catch (...) { lk.lock(); --total_; --in_use_; cv_.notify_one(); throw; }
            }
            ++waiters_;                               // 4) 池已满：限时等待归还
            const bool timed_out = cv_.wait_until(lk, deadline) == std::cv_status::timeout;
            --waiters_;
            if (timed_out) throw DbError("acquire timeout after " + std::to_string(cfg_.acquire_timeout.count()) + " ms",
                                         0, "POOL_TIMEOUT");
        }
    }

    PoolStats stats() const {
        std::lock_guard lk(mu_);
        return {total_, idle_.size(), in_use_, created_};
    }

    ~ConnectionPool() {
        std::deque<Idle> to_close;
        { std::lock_guard lk(mu_); stopping_ = true; to_close.swap(idle_); }
        cv_.notify_all();   // 唤醒等待者，让它们看到 stopping_ 后退出；to_close 在锁外析构
    }
private:
    void release(std::unique_ptr<Connection> conn) noexcept {
        bool keep = conn && !conn->broken() && Clock::now() - conn->born_at() <= cfg_.max_lifetime;
        std::unique_ptr<Connection> to_close;
        {
            std::lock_guard lk(mu_);
            --in_use_;
            if (keep && !stopping_) {
                idle_.push_back(Idle{std::move(conn), Clock::now()});
                cv_.notify_one();
                return;
            }
            --total_;
            to_close = std::move(conn);
            cv_.notify_one();   // 释放名额，唤醒等待者新建连接
        }                       // to_close 在此析构（锁外 mysql_close）
    }
    PoolConfig cfg_;
    mutable std::mutex mu_;
    std::condition_variable cv_;
    std::deque<Idle> idle_;
    std::size_t total_ = 0, in_use_ = 0, waiters_ = 0;
    std::uint64_t created_ = 0;
    bool stopping_ = false;
};
```

> 边界：`ConnectionPool` 必须比所有 `Lease` 活得久（放 `main` 作用域或服务成员最后析构）；`Lease` 析构要访问池指针，池先销毁就是释放后使用。析构池时若还有未归还的 `Lease`，计数不会归零，这是使用错误，池本身修不了。

## 五、预处理、参数绑定与结果映射

### 5.1 防 SQL 注入

```cpp
conn.exec("SELECT id FROM users WHERE name = '" + name + "'");   // 错误：name = "' OR '1'='1" 就查出全表
auto rs = conn.query("SELECT id, sku FROM stock WHERE sku = ?", {sku});   // 正确：结构固定，值走占位符
```

占位符只保护「值」。表名、列名、`ORDER BY` 字段和方向不能用占位符：`ORDER BY ` 后只能拼接白名单表里查出来的列名，查不到就抛 `std::invalid_argument`，`LIMIT` 的值可以照常走 `?`。`exec()` 是文本协议，只允许接收代码里写死的 SQL（DDL、`SET`、事务控制），不要把任何请求参数传给它。

### 5.2 参数绑定与结果映射

| C++ 值（`Param`） | `MYSQL_BIND.buffer_type` | 说明 |
|---|---|---|
| `int64_t` | `MYSQL_TYPE_LONGLONG`，`is_unsigned=false` | 负数安全 |
| `uint64_t` | `MYSQL_TYPE_LONGLONG`，`is_unsigned=true` | 无符号主键 |
| `double` | `MYSQL_TYPE_DOUBLE` | 金额不要用浮点，用 `DECIMAL` 字符串或整数分 |
| `std::string` | `MYSQL_TYPE_STRING` | 必须给 `buffer_length` 和 `length`，字符串可含 `\0` |
| `std::monostate` | `MYSQL_TYPE_NULL` | `nullptr` 或 `Params{}` 里的空位 |

查询结果映射到结构体：先 `rs.index("列名")` 取列索引，再按行号用 `rs.as<T>(r, c)` 显式转换，逐行 `push_back` 成结构体；8.2 的 `listOrders` 是完整写法（`OrderRow{id, sku, qty, status}`），SELECT 列顺序变化只要列名不变就不会错位。可空列先用 `is_null(r, c)` 判断再取，NULL 直接 `as<T>` 会抛 `NULL_VALUE`。

两个语义差异：MySQL 的 `affected_rows` 默认返回「实际改变的行数」，传 `CLIENT_FOUND_ROWS` 才返回「匹配行数」，所以条件更新要保证命中时值一定变化（`qty = qty - ?` 满足）；自增主键从同一个 `Stmt` 的 `mysql_stmt_insert_id()` 取，不要另开语句执行 `SELECT LAST_INSERT_ID()`，池环境下可能落到别的连接。

> 边界：`MYSQL_BIND` 的指针必须在 `mysql_stmt_execute()` 返回前有效；`Stmt::run()` 让指针指向 `params_` 内部，执行期间不要修改 `params_`，单线程顺序调用自然满足。

## 六、事务与隔离级别

### 6.1 事务边界

MySQL 默认 `autocommit=1`；`START TRANSACTION` 之后的语句在同一个连接上组成事务，直到 `COMMIT` 或 `ROLLBACK`。事务只认连接：连接 A 上的事务，连接 B 看不到未提交的数据，更回滚不了。事务里只放数据库操作，HTTP 调用、发消息、写文件放到提交之后，否则行锁和连接会被外部 IO 拉长。MySQL 的 `START TRANSACTION` 等事务控制语句和 DDL、`LOCK TABLES` 等管理语句不支持预处理协议（报 1295），事务边界统一走文本协议 `exec()`；DDL 还会触发隐式提交，不要混进事务。

### 6.2 db.hpp 之四：事务模板与冲突重试

`withTransaction` 负责 `START TRANSACTION` → 执行闭包 → `COMMIT`；闭包抛任何异常都 `ROLLBACK` 后原样重抛；支持返回值和 `void` 两种闭包。`retryOnConflict` 只重试 `retryable()` 为真的错误（40001、40P01、55P03、1213、1205），最多 3 次线性退避。重试必须包住整个「借连接 + 开事务 + 提交」，因为死锁时 InnoDB 回滚的是整个事务。

```cpp
template <class F>
auto withTransaction(Connection& conn, F&& fn) -> decltype(fn(conn)) {
    conn.exec("START TRANSACTION");   // 事务控制语句不支持预处理协议，走文本协议
    try {
        if constexpr (std::is_void_v<decltype(fn(conn))>) { fn(conn); conn.exec("COMMIT"); }
        else { auto result = fn(conn); conn.exec("COMMIT"); return result; }
    } catch (...) {
        try { conn.exec("ROLLBACK"); }
        catch (const std::exception& e) { std::cerr << "[tx] rollback failed: " << e.what() << '\n'; }
        throw;
    }
}

template <class F>
auto retryOnConflict(F&& fn, int max_attempts = 3) -> decltype(fn()) {
    for (int attempt = 1;; ++attempt) {
        try { return fn(); }
        catch (const DbError& e) {
            if (!e.retryable() || attempt >= max_attempts) throw;
            std::this_thread::sleep_for(std::chrono::milliseconds(20 * attempt));
        }
    }
}
```

> 边界：`COMMIT` 阶段网络中断时结果不确定：可能已提交，也可能没有，客户端无法区分。这类错误不可盲目重试扣款，要靠业务幂等键（订单号唯一索引）或对账查询确认。`retryOnConflict` 的闭包内不能有短信、扣款等外部副作用，除非它们也幂等。

### 6.3 隔离级别

| 隔离级别 | 脏读 | 不可重复读 | 幻读 / 写偏斜 | 谁默认用它 |
|---|---|---|---|---|
| READ UNCOMMITTED | 可能 | 可能 | 可能 | 很少用；PG 视为 READ COMMITTED |
| READ COMMITTED | 否 | 可能 | 可能 | PostgreSQL、Oracle 默认 |
| REPEATABLE READ | 否 | 否 | 快照读避免幻读，当前读靠间隙锁；PG 的 RR 不防写偏斜 | MySQL/InnoDB 默认 |
| SERIALIZABLE | 否 | 否 | 否；PG 用 SSI，冲突报 40001 | 对账、强一致场景 |

查看与设置：MySQL `SELECT @@transaction_isolation;`、`SET SESSION TRANSACTION ISOLATION LEVEL READ COMMITTED;`；PostgreSQL `SHOW transaction_isolation;`、`SET SESSION CHARACTERISTICS AS TRANSACTION ISOLATION LEVEL READ COMMITTED;` 或 `BEGIN ISOLATION LEVEL SERIALIZABLE;`。多数业务用默认级别，正确性靠唯一索引、条件更新和 `SELECT ... FOR UPDATE` 保证，而不是把隔离级别调到最高。

## 七、错误处理、超时、日志与排查

### 7.1 错误码与 SQLSTATE 映射

| 类别 | MySQL errno（SQLSTATE） | PostgreSQL SQLSTATE | 处理 |
|---|---|---|---|
| 唯一约束冲突 | 1062（23000） | 23505 unique_violation | 不重试，转成领域错误（重复下单） |
| 外键 / CHECK 约束 | 1452（23000）/ 3819 | 23503 / 23514 | 不重试，校验输入 |
| 死锁 / 序列化失败 | 1213（40001） | 40P01 deadlock_detected / 40001 serialization_failure | 重试整个事务 |
| 锁等待超时 | 1205（HY000） | 55P03 lock_not_available | 退避后重试 |
| 连接断开 | 2006 / 2013 / 2055（客户端错误码） | 08006 / 08003 | 销毁连接；只有幂等操作才重试一次 |
| 认证失败 | 1045（28000） | 28P01 / 28000 | 不重试，检查账号配置 |
| SQL 错误（语法 / 表 / 列） | 1064（42000）/ 1146（42S02）/ 1054（42S22） | 42601 / 42P01 / 42703 | 不重试，修复 SQL 或补迁移 |
| 超时 / 被取消 | 3024（HY000）/ 1317（70100） | 57014 query_canceled | 记录慢查询，不自动重试 |

仓储层把驱动错误翻译成领域错误（`InsufficientStock`、`DuplicateOrder`），原始 errno/SQLSTATE 只写日志和指标；业务层只捕获领域错误，不要把 SQLSTATE 透传到 API。

### 7.2 超时分层

| 层 | libmysqlclient | libpq / PostgreSQL | SQLite |
|---|---|---|---|
| 建连 | `MYSQL_OPT_CONNECT_TIMEOUT`（秒） | conninfo `connect_timeout`（秒） | 无 |
| 网络读写 | `MYSQL_OPT_READ_TIMEOUT` / `WRITE_TIMEOUT`（秒） | `tcp_user_timeout`（毫秒） | 无 |
| 语句执行 | `SET SESSION max_execution_time = 2000`（仅 SELECT，毫秒） | `SET statement_timeout = '2s'` | `sqlite3_progress_handler` 自行中断 |
| 锁等待 | `SET SESSION innodb_lock_wait_timeout = 3`（秒） | `SET lock_timeout = '1s'` | `sqlite3_busy_timeout`（毫秒） |
| 事务空闲 | 靠池 `max_lifetime` 小于 `wait_timeout` | `idle_in_transaction_session_timeout` | 无，靠短事务 |

超时从外到内递减：请求超时 3s → 池 `acquire_timeout` 2.5s → 语句 2s → 锁等待 1s。反过来会出现上游已超时返回、后台事务还占着行锁和连接继续跑。

### 7.3 日志与慢查询

- 应用侧用 `steady_clock` 包住每次 `execute` / `query`，记录耗时、SQL 模板（保留 `?`，不打印绑定值）、`affected_rows` 或行数；超过阈值（如 100ms）打 WARN，阈值要低于语句超时。
- 禁止打印密码、连接串、绑定参数原文（可能是手机号、证件号）；需要时在受控环境临时开脱敏调试日志。
- MySQL：`slow_query_log=ON`、`long_query_time=0.2`，`performance_schema.events_statements_summary_by_digest` 找总耗时最高的 SQL，`EXPLAIN` 看执行计划，`SHOW PROCESSLIST` 看当前连接。
- PostgreSQL：`log_min_duration_statement = 200ms`，`pg_stat_statements` 聚合，`pg_stat_activity` 查 `state = 'idle in transaction'`，`EXPLAIN (ANALYZE, BUFFERS)` 看实际行数与缓存命中。

### 7.4 常见故障排查

| 现象 | 常见原因 | 第一条检查 |
|---|---|---|
| `acquire timeout ... POOL_TIMEOUT` | 池太小、连接泄漏、慢查询或长事务占着连接 | 看池 `in_use` 是否只增不减；`SHOW PROCESSLIST` / `pg_stat_activity` |
| prepare 报 1295 `This command is not supported in the prepared statement protocol yet` | 用预处理执行了 `START TRANSACTION` 等不支持预处理的语句 | 事务控制和 DDL 改走 `exec()` |
| 库存扣成负数或超卖 | 先 SELECT 再 UPDATE 的竞态 | 改成 `UPDATE ... WHERE qty >= ?` 并检查 `affected_rows == 1` |
| 库存没扣但订单写入了 | 两条 SQL 不在同一连接，或没开事务 | 确认 `withTransaction` 传入同一个 `Connection` |
| `Commands out of sync; you can't run this command now` | 上一个结果集没取完或没释放又发新查询 | 结果集 RAII，`Stmt` 析构前取完 |
| 偶发 2013 `Lost connection during query` / 2006 `server has gone away` | 被 `wait_timeout`、代理 idle timeout 或网络设备断开；SQL 超过 `max_allowed_packet` | 池 `max_lifetime` 小于中间层 idle；核对 `wait_timeout`；不要开自动重连 |
| 压测报 1040 `Too many connections` | 实例数 × 池上限超过 `max_connections`，或每次查询都新建连接 | 所有实例池上限之和 ≤ `max_connections` 的 80%；池是进程内单例 |
| 大量 `idle in transaction` | 事务里做 RPC、写文件或等待输入 | 事务只包数据库操作；PG 设 `idle_in_transaction_session_timeout` |
| 中文乱码、emoji 写失败 | 连接或表/列字符集不是 utf8mb4 | 连接设 `MYSQL_SET_CHARSET_NAME=utf8mb4`；`SHOW CREATE TABLE` |
| 查询慢、CPU 高 | 缺索引、隐式类型转换、深分页 `LIMIT 100000, 20` | `EXPLAIN` 看 `type`、`rows`；深分页改游标 `WHERE id > ? ORDER BY id LIMIT 20` |

## 八、最佳实践案例：订单扣减

![C++数据库访问案例执行流程](./assets/05-Cpp数据库访问/03-案例执行流程.svg)

### 8.1 案例背景

订单服务直连 MySQL 8.4，不引入 ORM。旧实现有三个问题：每条 SQL 都 `mysql_real_connect` 新建连接，压测 50 并发十分钟后数据库报 `Too many connections`；扣库存先 `SELECT qty` 再 `UPDATE`，两笔并发把库存扣成 -1；异常路径忘记 `mysql_free_result` 和 `mysql_close`，句柄缓慢泄漏。目标：连接池复用连接并限流；条件更新扣库存，库存不足整笔回滚；任何路径不泄漏句柄；12 个线程抢 10 件库存，成功数必须恰好为 10。约束：C++20、libmysqlclient、自增主键、密码只从 `DB_PASSWORD` 读取。

### 8.2 案例实操

第一步，起一个本地 MySQL 8.4（口令只用于本机演示），等就绪后导入 `schema.sql`：

```bash
docker run -d --name notes-mysql -p 3306:3306 -e MYSQL_ROOT_PASSWORD=rootpass \
  -e MYSQL_DATABASE=orders -e MYSQL_USER=app -e MYSQL_PASSWORD=apppass mysql:8.4
```

```sql
DROP TABLE IF EXISTS orders;
DROP TABLE IF EXISTS stock;
CREATE TABLE stock (
    sku VARCHAR(32) NOT NULL PRIMARY KEY,
    qty INT         NOT NULL,
    CONSTRAINT chk_stock_qty CHECK (qty >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE orders (
    id     BIGINT      NOT NULL AUTO_INCREMENT PRIMARY KEY,
    sku    VARCHAR(32) NOT NULL,
    qty    INT         NOT NULL,
    status VARCHAR(16) NOT NULL,
    KEY idx_orders_status_id (status, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
INSERT INTO stock(sku, qty) VALUES ('SKU-1', 10);
```

```bash
docker exec -i notes-mysql mysql -uroot -prootpass orders < schema.sql
```

`CHECK (qty >= 0)` 是最后一道防线（MySQL 8.0.16+ 真正强制执行）；`idx_orders_status_id (status, id)` 覆盖按状态查询并排序。

第二步，`CMakeLists.txt`：

```cmake
cmake_minimum_required(VERSION 3.31)
project(order_demo LANGUAGES CXX)
set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
find_package(PkgConfig REQUIRED)
find_package(Threads REQUIRED)
pkg_check_modules(MYSQLCLIENT REQUIRED IMPORTED_TARGET mysqlclient)
add_executable(order_demo order_demo.cpp)
target_compile_options(order_demo PRIVATE -Wall -Wextra -Wpedantic)
target_link_libraries(order_demo PRIVATE PkgConfig::MYSQLCLIENT Threads::Threads)
```

第三步，源文件两个：`db.hpp` 是 3.1、3.2、4.2、6.2 四段代码按顺序拼成的完整头文件；`order_demo.cpp` 是下面的完整主程序。

```cpp
// order_demo.cpp — 订单扣减：条件更新 + 事务 + 连接池 + 冲突重试（与 db.hpp 一起编译）
#include "db.hpp"

struct InsufficientStock : std::runtime_error {
    explicit InsufficientStock(const std::string& sku) : std::runtime_error("insufficient stock: " + sku) {}
};
struct OrderRow { std::int64_t id; std::string sku; int qty; std::string status; };

std::string env_or(const char* key, const char* fallback) {
    const char* v = std::getenv(key);
    return v && *v ? v : fallback;
}

std::uint64_t placeOrder(ConnectionPool& pool, const std::string& sku, int qty) {
    return retryOnConflict([&]() -> std::uint64_t {
        auto conn = pool.acquire();
        return withTransaction(*conn, [&](Connection& tx) -> std::uint64_t {
            // 条件更新：库存不足时 affected_rows == 0，没有“先查后改”的竞态窗口
            const auto updated = tx.execute("UPDATE stock SET qty = qty - ? WHERE sku = ? AND qty >= ?", {qty, sku, qty});
            if (updated.affected_rows != 1) throw InsufficientStock(sku);   // 抛异常触发回滚
            return tx.execute("INSERT INTO orders(sku, qty, status) VALUES (?, ?, 'CREATED')", {sku, qty}).insert_id;
        });
    });
}

int stockOf(ConnectionPool& pool, const std::string& sku) {
    auto conn = pool.acquire();
    auto rs = conn->query("SELECT qty FROM stock WHERE sku = ?", {sku});
    return rs.empty() ? -1 : rs.as<int>(0, 0);
}

std::vector<OrderRow> listOrders(ConnectionPool& pool, const std::string& status) {
    auto conn = pool.acquire();
    auto rs = conn->query("SELECT id, sku, qty, status FROM orders WHERE status = ? ORDER BY id", {status});
    const auto id = rs.index("id"), sku = rs.index("sku"), qty = rs.index("qty"), st = rs.index("status");
    std::vector<OrderRow> out;
    for (std::size_t r = 0; r < rs.size(); ++r)
        out.push_back({rs.as<std::int64_t>(r, id), rs.as<std::string>(r, sku),
                       rs.as<int>(r, qty), rs.as<std::string>(r, st)});
    return out;
}

int main() {
    try {
        // 密码只从环境变量读，不落仓库
        DbConfig db{.host = env_or("DB_HOST", "127.0.0.1"), .user = env_or("DB_USER", "app"),
                    .password = env_or("DB_PASSWORD", ""), .database = env_or("DB_NAME", "orders")};
        db.port = static_cast<unsigned>(std::stoul(env_or("DB_PORT", "3306")));
        if (db.password.empty()) { std::cerr << "DB_PASSWORD is required\n"; return 2; }
        PoolConfig cfg{.db = db, .max_connections = 6, .acquire_timeout = std::chrono::milliseconds(3000)};
        ConnectionPool pool(cfg);

        const auto id = placeOrder(pool, "SKU-1", 3);
        std::cout << "order placed id=" << id << " stock=" << stockOf(pool, "SKU-1") << '\n';
        try { placeOrder(pool, "SKU-1", 99); }
        catch (const InsufficientStock& e) { std::cout << "rollback: " << e.what() << '\n'; }
        std::cout << "after rollback: stock=" << stockOf(pool, "SKU-1")
                  << " orders=" << listOrders(pool, "CREATED").size() << '\n';
        for (const auto& o : listOrders(pool, "CREATED"))
            std::cout << "  #" << o.id << ' ' << o.sku << " qty=" << o.qty << ' ' << o.status << '\n';

        {   // 并发压测前把库存重置为 10
            auto conn = pool.acquire();
            conn->execute("UPDATE stock SET qty = 10 WHERE sku = ?", {"SKU-1"});
        }
        std::atomic<int> ok{0}, rejected{0}, errors{0};
        std::vector<std::thread> workers;   // 12 个线程各买 1 件，库存 10 → 只能成功 10 笔
        for (int i = 0; i < 12; ++i) {
            workers.emplace_back([&] {
                try { placeOrder(pool, "SKU-1", 1); ++ok; }
                catch (const InsufficientStock&) { ++rejected; }
                catch (const std::exception& e) { ++errors; std::cerr << "unexpected: " << e.what() << '\n'; }
            });
        }
        for (auto& t : workers) t.join();
        std::cout << "stress: ok=" << ok << " rejected=" << rejected << " errors=" << errors << '\n';
        std::cout << "after stress: stock=" << stockOf(pool, "SKU-1")
                  << " orders=" << listOrders(pool, "CREATED").size() << '\n';
        const auto st = pool.stats();
        std::cout << "pool: total=" << st.total << " idle=" << st.idle << " in_use=" << st.in_use << " created=" << st.created << '\n';
    } catch (const std::exception& e) {
        std::cerr << "fatal: " << e.what() << '\n';
        return 1;
    }
}
```

第四步，构建并运行：

```bash
export PKG_CONFIG_PATH="$(brew --prefix mysql-client)/lib/pkgconfig:$PKG_CONFIG_PATH"   # macOS 需要
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release && cmake --build build -j
DB_PASSWORD=apppass ./build/order_demo
```

预期输出（`id` 和 `created` 随并发重叠变化，其余行是确定值；重跑前重新导入 `schema.sql`）：

```text
order placed id=1 stock=7
rollback: insufficient stock: SKU-1
after rollback: stock=7 orders=1
  #1 SKU-1 qty=3 CREATED
stress: ok=10 rejected=2 errors=0
after stress: stock=0 orders=11
pool: total=6 idle=6 in_use=0 created=6
```

### 8.3 案例结果

| 指标 | 旧实现 | 改造后 |
|---|---|---|
| 50 并发 10 分钟 | 新建约 3 万条连接，`Too many connections` | 池内不超过 6 条，连接数稳定 |
| 并发扣减 10 件库存 | 出现 -1 超卖，库存不足时订单仍写入 | 12 线程成功 10、拒绝 2、库存 0、整笔回滚 |
| 异常路径句柄 / 死锁 | 每次失败泄漏 1 个结果集；死锁直接抛给用户 | RAII 归还，泄漏 0；识别 1213/1205 重试最多 3 次 |

失败模式与复盘：

- 第一版用 `mysql_query` 拼接 `sku`，测试输入 `' OR '1'='1` 把库存全扣了；改参数绑定后消失。同批修复：`Stmt` 预处理 `START TRANSACTION` 报 1295，事务控制和 DDL 全部改走 `mysql_real_query`。
- 第一版返回 `mysql_insert_id(conn)`，池环境下偶发拿到上一次插入的 id；改为 `mysql_stmt_insert_id(stmt)` 并随 `ExecResult` 返回。
- 第一版 `acquire` 在持锁时 `mysql_close` 过期连接，慢网络下所有借还都被卡住；改为弹出后在锁外销毁，锁只保护队列和计数。`ping` 失败丢弃连接后忘了退回 `total_`，6 个名额很快耗光、全部超时；补上 `--total_` 并 `notify_one`。
- 第一版 `release` 不看 `broken()`，断线连接被反复借出，业务连续报 2006；现在 2006/2013/2055 会把连接标坏，归还时直接销毁。
- 第一版把 `retryOnConflict` 放在 `withTransaction` 里面，死锁后在同一事务对象上重试导致 `COMMIT` 报错；重试必须包住整个「借连接 + 开事务 + 提交」。

生产落地还要加：带 trace id 的慢查询日志、游标分页替代一次性结果集、池指标（`total`、`idle`、`in_use`、等待时长）上报，以及接近 `max_connections` 的连接预算告警。
