---
title: "Java基本语法"
category: "05-后端"
---

# Java基本语法

> 本篇介绍 Java 的版本环境、程序运行机制、数据类型、运算符、控制流、方法与数组、字符串与常用语法规范，覆盖从第一个程序到可维护命令行计算工具的完整流程。
>
> 学习后能独立安装并验证 JDK 21 环境，读懂并编写基础 Java 程序，正确处理类型转换、判空、金额计算与字符串拼接，并按清单排查常见编译与运行错误。

## 一、概述

Java 是面向对象的编程语言，代码先编译为字节码（`.class`），再由 Java 虚拟机（JVM）解释或即时编译执行。它适合构建长期维护、跨平台、多团队协作的后端服务。

### 1.1 Java 技术全景

![Java 技术全景](./assets/01-Java基本语法/01-Java技术全景.svg)

技术全景分为学习路径、运行底座、工程交付与数据访问四块：

| 颜色 | 范围 | 包含内容 | 本篇位置 |
|---|---|---|---|
| 绿色 | 语言核心 | 语法、面向对象、集合、异常、IO、并发 | 本篇与同目录后续笔记 |
| 蓝色 | 运行底座 | JDK、JRE、JVM、字节码、类加载、GC | 本篇 1.2 与 4.1 |
| 橙色 | 工程交付 | Maven、单元测试、Spring、持久层、微服务 | 后续工程化与框架笔记 |
| 灰色 | 范围外 | Android、Kotlin、Scala、JVM 调优深度专题 | 不在基础语法范围 |

### 1.2 Java 是什么

Java 是静态类型、面向对象、运行在 JVM 上的通用编程语言。

它解决的是**跨平台部署与长期维护的成本问题**：源码一次编译成字节码，同一份字节码可以在不同操作系统的 JVM 上运行；强类型和明确的访问控制让大型项目更易协作。

![JDK JRE JVM 关系](./assets/01-Java基本语法/02-JDK-JRE-JVM关系.svg)

| 概念 | 作用 | 容易混淆的点 |
|---|---|---|
| JDK | 开发工具包，包含 `javac`、`java`、`jshell`、`jlink` 等工具 | 开发必须安装 JDK，不是 JRE |
| JRE | Java 运行时环境，包含 JVM 与标准类库 | JDK 9 之后不再单独发布 JRE 安装包，由 JDK 模块提供 |
| JVM | 执行字节码的虚拟机，负责类加载、内存管理、JIT、GC | JVM 是进程，不是语言本身 |
| 字节码 `.class` | 编译后的中间格式，与平台无关 | 不是二进制机器码，也不是源码 |

JDK = JRE + 开发工具、JRE = JVM + 标准类库

> 边界：本篇只讲语言层与基础运行机制。Maven 依赖管理、Spring Boot、JVM 调优、垃圾回收器参数是独立主题，分别由工程化、框架与 JVM 笔记覆盖。

### 1.3 核心概念

- **源文件**：`.java` 文件，文件名必须与 `public` 类名一致；
- **类 Class**：Java 程序的基本组织单位，一个文件可以有一个 public 类；
- **方法 Method**：代码执行单元，包含参数、返回类型与语句体；
- **变量 Variable**：有名称和类型的存储位置；
- **基本类型 Primitive**：8 种直接存值的类型；
- **引用类型 Reference**：指向堆上对象的引用，包括类、数组、接口与枚举；
- **包 Package**：命名空间与目录结构，用 `package` 声明。

### 1.4 与相近语言的边界

| 对象 | 差异 | 何时选择 |
|---|---|---|
| Java | 静态类型、JVM、生态成熟、企业后端主流 | 交易、权限、后台、微服务 |
| Kotlin | 与 JVM 互操作，语法更简洁 | Android 或新 JVM 项目 |
| Go | 编译为单二进制，并发模型轻量 | 云原生工具、高并发服务 |
| C++ | 手动内存管理、更接近硬件 | 性能敏感、游戏、系统底层 |
| Python | 动态类型，开发快，运行慢 | 脚本、数据分析、AI 应用 |

## 二、环境配置

### 2.1 版本基线

> 版本基线（2026-12）：JDK 21 LTS 为主要开发版本；语言特性与标准库以 JDK 21 为准；构建项目使用 Maven 3.9+ 或 Gradle 8+；本机示例基于 macOS/Linux 命令行，Ubuntu 24.04 与 Windows WSL2 同样适用。

选择 JDK 发行版时优先考虑：

- 支持周期与安全更新频率；
- 是否包含开发工具（`javac`、`jshell`、`jlink`）；
- 与现有项目的字节码版本兼容；
- 团队统一版本，避免有人用 JDK 17、有人用 JDK 21。

### 2.2 安装与验证

```bash
# 1) 查看系统是否已有 Java，不要把旧版本误当成目标版本
java -version

# 2) macOS 使用 Homebrew 安装 Temurin 21
brew install --cask temurin@21

# 3) Ubuntu 使用官方软件包源（以实际镜像为准）安装 OpenJDK 21
# sudo apt-get update
# sudo apt-get install -y openjdk-21-jdk

# 4) 验证 javac 与 java 都来自 JDK
javac -version
java -version

# 5) 配置 JAVA_HOME 与 PATH（Linux）
echo 'export JAVA_HOME=/usr/lib/jvm/java-21-openjdk-amd64' >> /etc/profile
echo 'export PATH=$JAVA_HOME/bin:$PATH' >> /etc/profile
source /etc/profile
```

输出示例：

```text
openjdk version "21.0.5" 2026-01-20 LTS
OpenJDK Runtime Environment Temurin-21.0.5+11 (build 21.0.5+11-LTS)
OpenJDK 64-Bit Server VM Temurin-21.0.5+11 (build 21.0.5+11-LTS, mixed mode)

javac 21.0.5
```

> 注意：只输出了 `javac` 版本但 `java` 版本不同，通常说明 `PATH` 指向混用了多个 JDK。用 `which java` 与 `which javac` 确认路径。

常见问题：

| 现象 | 原因 | 处理 |
|---|---|---|
| `command not found: javac` | 只安装了 JRE 或 PATH 未包含 JDK bin | 安装 JDK，检查 `JAVA_HOME` |
| `version 21.0.x does not support class file version` | 运行 JDK 版本低于编译版本 | 统一 JDK 版本，或使用 `--release` 指定目标 |
| `Error: JAVA_HOME is not defined correctly` | 构建工具读取了错误环境变量 | 修正 `JAVA_HOME` 并重开终端 |

## 三、快速开始

### 3.1 单文件运行

Java 11+ 支持直接运行单文件源码，适合验证环境：

```java
// Hello.java
public class Hello {
    public static void main(String[] args) {   // 标准入口，不依赖预览特性
        System.out.println("Hello, Java 21");
    }
}
```

```bash
# JDK 21 单文件源码模式：编译与运行一步完成
java Hello.java

# 输出
# Hello, Java 21
```

### 3.2 标准编译与运行

正式项目使用 `javac` 编译为字节码再运行：

```java
// Hello.java
public class Hello {
    public static void main(String[] args) {   // 程序入口：public static void main(String[])
        System.out.println("Hello, Java 21");  // 打印一行到标准输出
    }
}
```

```bash
# 编译：生成 Hello.class 字节码
javac Hello.java

# 运行：JVM 加载 Hello 类并执行 main 方法；不要写 Hello.class
java Hello

# 输出
# Hello, Java 21
```

### 3.3 编译与运行机制

![编译与运行流程](./assets/01-Java基本语法/03-编译与运行流程.svg)

- `javac` 只做编译与部分静态检查，把源码转成字节码；
- `java` 启动 JVM，经类加载器加载 `.class`，校验后解释执行，热点代码由 JIT 编译成本地代码；
- 同一份 `.class` 可在不同操作系统的 JVM 上运行，但不同 JDK 版本支持的 class 文件版本不同；
- 常见运行错误如 `NoClassDefFoundError`、`ClassNotFoundException` 多数是类路径或类名写错。

## 四、核心知识

### 4.1 数据类型与内存模型

![数据类型与内存模型](./assets/01-Java基本语法/04-数据类型与内存模型.svg)

Java 有 8 种基本类型：

| 类型 | 大小 | 取值范围 | 默认值 | 典型用途 |
|---|---|---|---|---|
| `byte` | 1 字节 | -128 ~ 127 | 0 | 二进制流、文件读写 |
| `short` | 2 字节 | -32768 ~ 32767 | 0 | 很少使用 |
| `int` | 4 字节 | -2^31 ~ 2^31-1 | 0 | 一般整数、编号、数量 |
| `long` | 8 字节 | -2^63 ~ 2^63-1 | 0L | 时间戳、大整数 |
| `float` | 4 字节 | 约 7 位有效数字 | 0.0f | 非精确浮点，少用 |
| `double` | 8 字节 | 约 15 位有效数字 | 0.0d | 科学计算、图形 |
| `char` | 2 字节 | 0 ~ 65535 | `\u0000` | 单个 UTF-16 字符 |
| `boolean` | 1 字节 | `true` / `false` | `false` | 条件与开关 |

```java
public class DataTypes {
    public static void main(String[] args) {
        int count = 42;                         // 整数字面量默认是 int
        long millis = 1_700_000_000_000L;       // long 必须加 L 后缀，数字间使用_可以增强可读性，不改变数值
        double ratio = 0.85;                    // 浮点默认 double；金额不要用 double
        char grade = 'A';                       // 单引号表示 char
        boolean enabled = true;                 // 只有 true/false 两个字面量
        var orderId = "ORD-1001";               // 局部变量类型推断，编译时确定 String

        System.out.println(count);
        System.out.println(millis);
        System.out.println(ratio);
        System.out.println(grade);
        System.out.println(enabled);
        System.out.println(orderId);
    }
}
```

内存规则：

- 局部变量基本类型的值存放在栈帧中，方法结束自动释放；
- 对象与数组在堆上分配，变量保存引用地址；
- 自动装箱把 `int` 转成 `Integer` 对象，在频繁循环中可能产生额外对象和 GC 压力；
- `Integer` 默认缓存 -128 ~ 127，`Integer.valueOf(100) == Integer.valueOf(100)` 可能为 true，比较数值必须用 `.equals()` 或先拆箱。

### 4.2 变量、常量与作用域

```java
public class VariableDemo {
    private static final String CURRENCY = "CNY";    // 常量：static final，命名全大写

    public static void main(String[] args) {
        int quantity = 2;
        {
            int quantity = 3;                        // 不允许：内层重复声明同名局部变量会编译错误
        }
        final double taxRate = 0.06;                 // final 局部变量赋值后不可修改
        var total = 199 * quantity;                  // var 只能是局部变量，右侧必须有明确类型

        System.out.println(CURRENCY + " " + total);  // 输出 CNY 398
    }
}
```

规则：

- 变量先声明后使用，局部变量不会自动初始化；
- 变量名使用小驼峰 `orderAmount`，类名大驼峰 `OrderService`，常量全大写下划线；
- 避免用 `var` 接收 `null` 或复杂链式调用导致可读性下降；
- 作用域越小越好，不把一个方法内的变量提到类级别共享。

### 4.3 运算符与类型转换

```java
public class OperatorDemo {
    public static void main(String[] args) {
        int a = 7;
        int b = 2;

        System.out.println(a / b);               // 整数除法，结果是 3，不是 3.5
        System.out.println(a % b);               // 取余，结果是 1
        System.out.println((double) a / b);      // 强制转换任一操作数后得到 3.5

        int big = 2_000_000_000;
        int overflow = big + big;                // 整数溢出，不会抛异常，结果变成负数
        System.out.println(overflow);            // -294967296

        long safe = (long) big + big;            // 先转 long 再相加，结果 4000000000
        System.out.println(safe);

        int value = 10;
        value += 5;                              // 复合赋值，等价于 value = value + 5
        value++;                                 // 自增 1
        System.out.println(value);               // 16
    }
}
```

重点：

- 整数除法会截断小数，算比例时先转 `double`/`BigDecimal`；
- 整数运算溢出不会报错，金额与库存累计优先用 `long` 或精确类型；
- `&&` 与 `||` 有短路特性，`&`、`|` 会计算两边，条件判断默认用短路运算符；
- `==` 比较基本类型的值或引用地址，比较字符串内容必须用 `.equals()`；
- 浮点金额存在精度误差，生产使用 `BigDecimal`。

### 4.4 条件与分支

```java
public class BranchDemo {
    public static void main(String[] args) {
        int score = 86;

        if (score >= 90) {
            System.out.println("A");
        } else if (score >= 80) {
            System.out.println("B");
        } else {
            System.out.println("C");
        }

        String level = switch (score / 10) {        // switch 表达式，必须有返回值
            case 10, 9 -> "A";                      // 多个常量用逗号分隔
            case 8 -> "B";
            case 7 -> "C";
            default -> "D";                         // 表达式必须穷尽所有可能
        };
        System.out.println(level);

        String status = "PAID";
        switch (status) {                           // 传统 switch 语句
            case "PAID" -> System.out.println("已支付");
            case "CANCELLED" -> System.out.println("已取消");
            default -> System.out.println("未知状态");
        }
    }
}
```

建议：

- `switch` 优先用箭头 `->` 语法，避免忘写 `break` 导致贯穿；
- 分支条件按“先异常、后正常”或“先高频、后低频”排序；
- 不在条件里执行有副作用的方法；
- 状态判断多且未来会扩展时，考虑枚举与策略模式，而不是无限增长 `if`。

### 4.5 循环

```java
public class LoopDemo {
    public static void main(String[] args) {
        int sum = 0;

        for (int i = 1; i <= 100; i++) {        // 已知次数使用 for
            sum += i;
        }
        System.out.println(sum);                // 5050

        int[] scores = {78, 92, 85};
        for (int score : scores) {              // 增强 for：遍历数组或集合
            System.out.println(score);
        }

        int retries = 0;
        while (retries < 3) {                   // 条件为先的判断循环
            retries++;
        }
        System.out.println("retry = " + retries);

        int count = 0;
        do {
            count++;
        } while (count < 1);                    // do-while 至少执行一次
        System.out.println("count = " + count);
    }
}
```

注意：

- 不要在增强 for 循环中修改集合结构，会抛 `ConcurrentModificationException`；
- `break` 跳出当前循环，`continue` 进入下一次迭代；嵌套循环可用标签跳出外层；
- 循环内避免重复创建相同对象或执行不变计算；
- 处理大量数据时注意流式 API 与普通循环的性能差异需按场景评估。

### 4.6 方法与参数传递

```java
public class MethodDemo {
    public static void main(String[] args) {
        int amount = 100;
        changeValue(amount);                    // 传递基本类型副本，方法内修改不影响原变量
        System.out.println(amount);             // 100

        int[] numbers = {1, 2, 3};
        changeArray(numbers);                   // 传递引用副本，方法内修改数组元素会影响原数组
        System.out.println(numbers[0]);         // 100

        System.out.println(add(1, 2));          // 方法可重载：按参数类型和数量选择
        System.out.println(add(1, 2, 3));
    }

    static void changeValue(int x) {
        x = 999;                                // 只修改副本
    }

    static void changeArray(int[] arr) {
        arr[0] = 100;                           // 通过引用修改堆上的数组
    }

    static int add(int a, int b) {
        return a + b;
    }

    static int add(int a, int b, int c) {
        return a + b + c;
    }
}
```

规则：

- Java 参数传递只有值传递：基本类型传值副本，对象传引用副本；
- 方法只做一件事，返回明确结果，避免用可变参数对象隐式返回多个值；
- 重载看参数列表，不能只靠返回类型区分；
- 可变参数放在参数列表最后，且一个方法只能有一个。

### 4.7 数组

```java
import java.util.Arrays;

public class ArrayDemo {
    public static void main(String[] args) {
        int[] ids = new int[3];                    // 动态初始化，默认值为 0
        ids[0] = 101;
        ids[1] = 102;
        ids[2] = 103;

        String[] names = {"张三", "李四", "王五"};   // 静态初始化

        System.out.println(ids.length);            // 数组长度通过 length 属性获取
        System.out.println(Arrays.toString(ids));  // [101, 102, 103]

        int[][] matrix = {{1, 2}, {3, 4}};         // 二维数组
        System.out.println(matrix[1][0]);          // 3

        int[] copy = Arrays.copyOf(ids, 5);        // 复制并扩容，末尾补 0
        System.out.println(Arrays.toString(copy)); // [101, 102, 103, 0, 0]
        Arrays.sort(names);                        // 原地排序
        System.out.println(Arrays.toString(names));
    }
}
```

注意：

- 访问越界抛 `ArrayIndexOutOfBoundsException`；
- 数组长度不可变，扩容用 `Arrays.copyOf` 或集合；
- 对象数组默认元素为 `null`，使用前判空；
- 生产代码优先 `List`，只有性能敏感或固定长度场景用数组。

### 4.8 字符串

![字符串不可变与字符串池](./assets/01-Java基本语法/05-字符串与不可变性.svg)

```java
public class StringDemo {
    public static void main(String[] args) {
        String s1 = "order";                    // 字面量进入字符串常量池
        String s2 = "order";
        String s3 = new String("order");        // 在堆上新建对象

        System.out.println(s1 == s2);           // true，指向常量池同一对象
        System.out.println(s1 == s3);           // false，引用地址不同
        System.out.println(s1.equals(s3));      // true，比较字符内容
        System.out.println(s1.equalsIgnoreCase("ORDER")); // true

        String padded = "  ORD-1001  ";
        System.out.println(padded.trim());      // "ORD-1001"，去除两端空白
        System.out.println(padded.strip());     // JDK 11+ 支持 Unicode 空白清理
        System.out.println("".isBlank());       // true，空字符串或纯空白
        System.out.println("a,b,c".split(",").length); // 3

        // 循环拼接必须用 StringBuilder，避免产生大量中间 String 对象
        StringBuilder builder = new StringBuilder();
        for (int i = 0; i < 3; i++) {
            builder.append("item-").append(i).append(";");
        }
        System.out.println(builder.toString()); // item-0;item-1;item-2;
    }
}
```

规则：

- 字符串不可变，每次拼接、截取、替换都会返回新对象；
- 比较内容始终用 `.equals()`，常量放前面可避免空指针：`"PAID".equals(status)`；
- 循环内拼接用 `StringBuilder`，多线程场景用 `StringBuffer`；
- 用户输入传递前使用 `trim()`，密码等敏感值注意不要打印日志；
- JDK 15+ 可用文本块 `"""` 提升多行字符串可读性。

```java
String sql = """
        SELECT id, status
        FROM orders
        WHERE customer_id = ?
        """;
```

### 4.9 枚举与记录类型

```java
public enum OrderStatus {                         // 枚举类型安全，避免字符串魔法值
    PENDING, PAID, CANCELLED
}

public record OrderSummary(String orderId, long amountCents) {
    public OrderSummary {                         // 紧凑构造器：校验不变量
        if (amountCents < 0) {
            throw new IllegalArgumentException("amountCents must be >= 0");
        }
    }
}
```

- 状态、类型等有限集合使用枚举，避免到处写 `"PAID"`、`"1"`；
- 只需承载不可变数据时使用 `record`，自动生成构造器、`equals`、`hashCode`、`toString`；
- `enum` 可以带字段和构造器，用于状态码与展示文案映射；
- DTO 与领域对象不要为了省代码混用可变字段。

### 4.10 基础输入输出

```java
import java.util.Scanner;

public class InputDemo {
    public static void main(String[] args) {
        Scanner scanner = new Scanner(System.in);   // 标准输入读取
        System.out.print("请输入订单金额（分）：");
        if (!scanner.hasNextLong()) {               // 先检查输入类型，避免抛异常
            System.out.println("金额必须是整数");
            return;
        }
        long amount = scanner.nextLong();
        System.out.printf("金额：%.2f 元%n", amount / 100.0); // printf 格式化，%n 为平台换行
        scanner.close();
    }
}
```

## 五、生产实践

### 5.1 编码规范

| 项目 | 规范 |
|---|---|
| 类名 | 大驼峰 `OrderService` |
| 方法与变量 | 小驼峰 `calculateTotal` |
| 常量 | 全大写 `MAX_RETRY_COUNT` |
| 包名 | 全小写反域名 `com.example.order` |
| 缩进 | 4 个空格，不使用 Tab |
| 行宽 | 建议 100–120 字符，过长拆分 |
| 花括号 | `if`、`for` 必须使用花括号 |
| 魔法值 | 用常量或枚举替代 `"PAID"`、`30` |

### 5.2 金额与精度

```java
import java.math.BigDecimal;
import java.math.RoundingMode;

BigDecimal price = new BigDecimal("19.90");     // 字符串构造，避免 double 二进制误差
BigDecimal quantity = BigDecimal.valueOf(3);    // 整数用 valueOf
BigDecimal total = price.multiply(quantity).setScale(2, RoundingMode.HALF_UP);
System.out.println(total);                      // 59.70
```

- 金额用 `BigDecimal` 或整数分（`long amountCents`），禁止 `double`/`float`；
- `BigDecimal` 比较用 `compareTo`，不用 `equals`（scale 不同会不相等）；
- 除法必须指定精度与舍入模式，否则可能抛 `ArithmeticException`；
- 数据库存 `DECIMAL` 或整数分，接口传输字符串或整数分并写明单位。

### 5.3 空值、异常与日志

```java
public static String normalizeStatus(String status) {
    if (status == null || status.isBlank()) {   // 判空 + 空白判断，避免 NPE
        throw new IllegalArgumentException("status must not be blank");
    }
    return status.trim().toUpperCase();
}
```

- 外部输入一律先校验再使用，不信任前端或脚本传入的数据；
- 异常消息写清业务对象与错误原因，不吞异常、不打印敏感信息；
- `System.out` 只用于教学与命令行脚本，生产服务使用 SLF4J 日志框架；
- 集合返回空集合而不是 `null`，减少调用方判空负担。

### 5.4 常见问题排查

| 现象 | 常见原因 | 首查 | 处理 |
|---|---|---|---|
| `cannot find symbol` | 拼写错误、缺 import、方法未定义 | 看编译器行号 | 修正名称或导入 |
| `class X is public, should be declared in a file named X.java` | 文件名与 public 类名不一致 | 文件名 | 一致化 |
| `NumberFormatException` | 字符串转数字格式不对 | 输入值 | 校验后再解析 |
| `NullPointerException` | 调用了 null 对象的方法或字段 | 异常堆栈 | 判空、Optional 或返回非空 |
| `ArrayIndexOutOfBoundsException` | 下标越界 | 数组长度与循环边界 | 边界检查 |
| `UnsupportedClassVersionError` | 运行 JDK 低于编译版本 | `java -version` | 统一版本或 `--release` |
| 金额出现 0.30000000000000004 | 使用 double 计算金额 | 类型 | 改 BigDecimal 或整数分 |
| 字符串比较结果错误 | 使用 `==` | 比较写法 | 用 `.equals()` |

## 六、最佳实践案例：订单金额计算命令行工具

### 6.1 背景与目标

实现一个命令行工具，输入订单金额、会员等级与是否促销，输出应付金额与折扣明细。项目用于演示 Java 基本语法、输入校验、控制流、方法拆分、字符串格式化与测试。

约束：

- 金额使用整数分，禁止浮点；
- 外部输入必须校验，错误信息清晰；
- 折扣规则集中维护，避免魔法数散落；
- 项目结构符合标准 Maven/普通 Java 项目。

### 6.2 项目目录

```text
order-calculator/
├── src/
│   └── main/
│       └── java/
│           └── com/example/order/
│               ├── OrderCalculator.java      # 核心计算逻辑
│               └── Main.java                 # 命令行入口与输入输出
└── README.md
```

### 6.3 代码实现

![订单折扣计算流程](./assets/01-Java基本语法/06-案例折扣计算流程.svg)

```java
// src/main/java/com/example/order/OrderCalculator.java
package com.example.order;

import java.math.BigDecimal;
import java.math.RoundingMode;

public class OrderCalculator {
    public enum MemberLevel { NORMAL, SILVER, GOLD }  // 会员等级枚举

    public record PriceBreakdown(
            long originalCents,
            int discountPercent,
            long payableCents
    ) {}                                              // 不可变结果对象

    public PriceBreakdown calculate(long originalCents, MemberLevel level, boolean promotion) {
        if (originalCents < 0) {
            throw new IllegalArgumentException("订单金额不能为负数");
        }

        int discount = switch (level) {                  // 基础会员折扣
            case NORMAL -> 0;
            case SILVER -> 5;
            case GOLD -> 10;
        };

        if (promotion) {                                 // 促销叠加 8 折
            discount += 20;
        }

        int bounded = Math.min(discount, 50);            // 折扣上限 50%
        long payable = BigDecimal.valueOf(originalCents)
                .multiply(BigDecimal.valueOf(100 - bounded))
                .divide(BigDecimal.valueOf(100), 0, RoundingMode.HALF_UP)
                .longValueExact();
        return new PriceBreakdown(originalCents, bounded, payable);
    }
}
```

```java
// src/main/java/com/example/order/Main.java
package com.example.order;

import java.util.Scanner;

public class Main {
    public static void main(String[] args) {
        Scanner scanner = new Scanner(System.in);
        System.out.print("请输入订单金额（分）：");
        if (!scanner.hasNextLong()) {
            System.out.println("金额必须是整数（单位：分）");
            return;
        }
        long amount = scanner.nextLong();

        System.out.print("请输入会员等级（NORMAL/SILVER/GOLD）：");
        String levelInput = scanner.next().trim().toUpperCase();
        OrderCalculator.MemberLevel level;
        try {
            level = OrderCalculator.MemberLevel.valueOf(levelInput);
        } catch (IllegalArgumentException ex) {
            System.out.println("未知会员等级：" + levelInput);
            return;
        }

        System.out.print("是否促销（y/n）：");
        boolean promotion = "y".equalsIgnoreCase(scanner.next().trim());

        OrderCalculator calc = new OrderCalculator();
        try {
            OrderCalculator.PriceBreakdown result = calc.calculate(amount, level, promotion);
            System.out.printf("原价：%d 分，折扣：%d%%，应付：%d 分%n",
                    result.originalCents(), result.discountPercent(), result.payableCents());
        } catch (IllegalArgumentException ex) {
            System.out.println("计算失败：" + ex.getMessage());  // 业务校验失败转成可读提示
        }
    }
}
```

### 6.4 运行与验证

```bash
# 编译两个类到 out 目录
javac -d out src/main/java/com/example/order/OrderCalculator.java \
  src/main/java/com/example/order/Main.java

# 运行入口类
java -cp out com.example.order.Main
```

交互示例：

```text
请输入订单金额（分）：19900
请输入会员等级（NORMAL/SILVER/GOLD）：SILVER
是否促销（y/n）：y
原价：19900 分，折扣：25%，应付：14925 分
```

边界验证：

| 输入 | 预期结果 |
|---|---|
| 金额空字符串 | 提示金额必须是整数 |
| 金额 `-1` | 抛出“订单金额不能为负数”并终止 |
| 会员等级 `vip` | 提示未知会员等级 |
| 促销输入 `Y` | 不区分大小写，按促销计算 |
| 原价金额超过 `long` 范围 | `hasNextLong` 为 false，提示输入错误 |

### 6.5 结果与复盘

- 金额全程使用整数分，避免浮点误差；
- 枚举替代字符串状态，非法等级在入口被拦截；
- `record` 让返回结果不可变且自带 `toString`/`equals`；
- 核心计算与输入输出分离，便于后续写单元测试。

**结论**：Java 基本语法不仅要会写 `if`、`for`、类与字符串，更要在日常代码里落实类型选择、边界校验、精度处理、命名与异常规范。把语法变成可运行、可验证、可维护的命令行工具，才算真正掌握。
