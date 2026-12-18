---
title: "Java异常与IO"
category: "05-后端"
---

# Java异常与IO

> 本篇介绍 Java 异常体系、受检/非受检异常、try-with-resources 文件读写、缓冲流与字符编码，覆盖异常处理规范与 IO 资源释放。
>
> 学习后能独立设计清晰的异常边界，安全读写文本与二进制文件，避免资源泄漏、乱码和吞异常问题。

## 一、概述

异常是 Java 在运行时报告错误的机制；IO 是与文件、网络、标准输入输出交互的标准库。两者共同决定程序遇到外部世界问题时能否正确恢复。

![Java 异常与 IO 全景](./assets/02-Java异常与IO/01-异常与IO全景.svg)

| 概念 | 说明 | 关键点 |
|---|---|---|
| `Throwable` | 所有可抛出的基类 | `Error` 不可处理，`Exception` 可处理 |
| 受检异常 | 编译期强制处理 | `IOException`、`SQLException` |
| 非受检异常 | 运行时异常 | `NullPointerException`、`IllegalArgumentException` |
| `try-with-resources` | 自动关闭资源 | 资源实现 `AutoCloseable` |
| 字节流 | 读写原始字节 | `InputStream`/`OutputStream` |
| 字符流 | 按字符编码读写文本 | `Reader`/`Writer` |

核心判断：**异常要么处理并给出可行动信息，要么向上抛出；IO 资源必须用 try-with-resources 自动关闭。**

## 二、环境配置

JDK 21，无需第三方依赖：

```bash
javac -version
java -version
```

## 三、快速开始

### 3.1 异常处理最小示例

```java
public class ExceptionQuickStart {
    public static void main(String[] args) {
        try {
            int result = divide(10, 0);
            System.out.println(result);
        } catch (ArithmeticException ex) {              // 捕获具体异常
            System.out.println("计算失败：" + ex.getMessage());
        }
    }

    static int divide(int a, int b) {
        if (b == 0) {
            throw new IllegalArgumentException("除数不能为 0");  // 参数错误抛非受检异常
        }
        return a / b;
    }
}
```

### 3.2 读写文本文件

```java
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

public class FileQuickStart {
    public static void main(String[] args) throws IOException {
        Path path = Path.of("orders.txt");             // 使用 Path 表示文件路径

        Files.writeString(path, "ORD-1,19900\nORD-2,5900\n", StandardCharsets.UTF_8);

        List<String> lines = Files.readAllLines(path, StandardCharsets.UTF_8);
        for (String line : lines) {
            System.out.println(line);
        }
    }
}
```

输出示例：

```text
ORD-1,19900
ORD-2,5900
```

## 四、核心知识

### 4.1 异常体系与选择

![异常处理流程](./assets/02-Java异常与IO/02-异常处理流程.svg)

```java
import java.io.IOException;

public class OrderService {
    public Order loadOrder(String orderId) {
        if (orderId == null || orderId.isBlank()) {
            throw new IllegalArgumentException("orderId must not be blank");  // 参数非法
        }
        try {
            return readFromRepository(orderId);
        } catch (IOException ex) {
            throw new IllegalStateException("加载订单失败：" + orderId, ex);   // 保留原因链
        }
    }

    private Order readFromRepository(String orderId) throws IOException {
        // 模拟外部存储读取，IO 异常为受检异常，必须在签名中声明或处理
        throw new IOException("storage unavailable");
    }
}
```

异常转换规则：

- 参数校验失败用 `IllegalArgumentException`；
- 状态不满足用 `IllegalStateException`；
- 业务规则失败可自定义非受检异常，带错误码与上下文；
- 包装异常时保留 `cause`，不要只传 `ex.getMessage()` 丢堆栈；
- 不吞异常：`catch (Exception e) {}` 会让问题静默；
- 不捕获 `Error`（如 `OutOfMemoryError`）继续执行。

### 4.2 try-catch-finally 与 try-with-resources

```java
import java.io.BufferedReader;
import java.io.FileReader;
import java.io.IOException;

public class ReadFile {
    public static void main(String[] args) {
        // 推荐：try-with-resources 自动按逆序关闭资源，即使发生异常也会关闭
        try (BufferedReader reader = new BufferedReader(new FileReader("orders.txt"))) {
            String line;
            while ((line = reader.readLine()) != null) {
                System.out.println(line);
            }
        } catch (IOException ex) {
            System.err.println("读取文件失败：" + ex.getMessage());
        }
    }
}
```

- `finally` 用于清理，不在 finally 中 `return` 或抛异常，会覆盖原异常；
- 多个资源用分号分隔，关闭顺序与声明相反；
- 自定义资源实现 `AutoCloseable` 才能用于 try-with-resources；
- 不要把大文件一次性 `readAllLines` 读入内存，按行流式处理。

### 4.3 字节流、字符流与编码

| 流 | 单位 | 用途 |
|---|---|---|
| `InputStream` / `OutputStream` | 字节 | 图片、压缩包、二进制协议 |
| `Reader` / `Writer` | 字符 | 文本文件、配置 |
| `Buffered*` | 缓冲 | 减少系统调用，提升吞吐 |
| `Files` / `Path` | NIO.2 | 简洁现代 API，优先使用 |

```java
import java.io.BufferedInputStream;
import java.io.FileInputStream;
import java.io.IOException;

public class CopyBytes {
    public static void main(String[] args) throws IOException {
        try (BufferedInputStream in = new BufferedInputStream(new FileInputStream("input.bin"))) {
            byte[] buffer = new byte[8192];            // 固定缓冲区循环读写
            int read;
            while ((read = in.read(buffer)) != -1) {
                // 写入目标流或处理字节
            }
        }
    }
}
```

编码规则：

- 读写文本显式指定 `StandardCharsets.UTF_8`，不要依赖系统默认编码；
- 不同平台默认编码可能不同，导致乱码与数据损坏；
- 文本文件用字符流或 `Files.readString/writeString`，二进制文件用字节流；
- 关闭流会同时关闭其包装的底层流。

### 4.4 序列化与结构化文件

- JSON 推荐 Jackson/Gson，CSV 处理注意逗号、换行与引号转义；
- 文本格式解析失败要报告行号与原因，不要静默跳过；
- `ObjectInputStream` 反序列化不可信数据有安全风险，禁止用于外部输入；
- 大文件导出使用流式写入 + 临时文件 + 原子替换，避免部分写入覆盖正式文件。

## 五、生产实践

### 5.1 资源释放与异常边界

- 所有文件、网络连接、数据库资源用 try-with-resources 或框架管理；
- 日志打印异常使用 `log.error("msg", ex)` 保留堆栈，不只打印 `ex.getMessage()`；
- 对外接口统一异常处理：业务异常返回明确错误码，未知异常记录日志并返回通用提示；
- 不要在生产日志打印密码、Token、完整身份证号等敏感信息；
- 批量任务中单条失败是否中断需明确策略，并记录失败明细。

### 5.2 常见问题排查

| 现象 | 常见原因 | 首查 | 处理 |
|---|---|---|---|
| `FileNotFoundException` | 路径错误、权限不足、目录不存在 | 检查绝对路径与权限 | 使用 `Path.of` 并校验 |
| `MalformedInputException` | 用错字符编码 | 文件实际编码 | 显式指定 UTF-8 |
| 文件句柄泄漏 | 流未关闭 | 资源创建位置 | try-with-resources |
| `UnsupportedOperationException` | 对不可变集合修改 | 对象来源 | 创建可变副本 |
| 异常堆栈丢失 | catch 后重新 throw 新异常没带 cause | catch 代码 | `new X("msg", ex)` |
| 大文件 OOM | `readAllBytes`/`readAllLines` | 文件大小 | 流式逐行处理 |
| 中文乱码 | 平台默认编码不一致 | 编码参数 | 全程显式 UTF-8 |

## 六、最佳实践案例：订单文本文件解析

### 6.1 背景与目标

读取 `orders.txt`（每行 `订单号,金额分,状态`），解析为订单列表并统计有效订单金额；要求单个坏行不影响其他行，错误输出行号与原因，并安全写入汇总文件。

### 6.2 实现

![订单文件解析流程](./assets/02-Java异常与IO/03-案例解析流程.svg)

```java
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

public class OrderFileParser {
    public record Order(String orderId, long amountCents, String status) {}

    public static void main(String[] args) throws IOException {
        Path input = Path.of("orders.txt");
        Path output = Path.of("summary.txt");

        List<Order> validOrders = new ArrayList<>();
        List<String> errors = new ArrayList<>();

        List<String> lines = Files.readAllLines(input, StandardCharsets.UTF_8);
        for (int i = 0; i < lines.size(); i++) {
            String line = lines.get(i).trim();
            if (line.isEmpty()) continue;              // 跳过空行
            String[] parts = line.split(",", -1);       // 保留空字段便于定位
            try {
                if (parts.length != 3) {
                    throw new IllegalArgumentException("字段数量应为 3");
                }
                long amount = Long.parseLong(parts[1].trim());  // 金额必须是长整数
                validOrders.add(new Order(parts[0].trim(), amount, parts[2].trim()));
            } catch (RuntimeException ex) {
                errors.add("第 " + (i + 1) + " 行解析失败：" + ex.getMessage()); // 记录行号
            }
        }

        long total = validOrders.stream()
                .filter(o -> "PAID".equals(o.status()))    // 只汇总已支付订单
                .mapToLong(Order::amountCents)
                .sum();
        Files.writeString(output, "有效订单数=" + validOrders.size()
                + ", 已支付金额分=" + total + ", 错误数=" + errors.size() + "\n",
                StandardCharsets.UTF_8);
        errors.forEach(System.out::println);
        System.out.println("汇总已写入 " + output.toAbsolutePath());
    }
}
```

### 6.3 结果与复盘

- 逐行解析并捕获单行异常，坏行进入错误列表，不影响其他订单；
- 金额使用 `long`，失败原因包含行号，便于人工修复；
- 读写显式 UTF-8，避免跨平台乱码；
- 生产环境大文件应改为 `Files.lines()` 流式读取，避免一次性加载内存。

**结论**：异常处理的核心是边界清晰、信息完整、原因链不丢；IO 的核心是显式编码、自动关闭资源与正确的流式策略。把两者结合到真实解析任务中，代码才既可靠又可维护。
