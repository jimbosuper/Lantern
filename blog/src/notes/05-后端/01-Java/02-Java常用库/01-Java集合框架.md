---
title: "Java集合框架"
category: "05-后端"
---

# Java集合框架

> 本篇介绍 List、Set、Map、Queue 的接口体系、底层数据结构、遍历与并发注意事项，覆盖集合选型、HashMap 机制与常见错误排查。
>
> 学习后能根据业务场景选择合适集合，写出安全高效的集合代码，并处理并发修改、排序、去重与 Map 统计等生产问题。

## 一、概述

Java 集合框架提供统一接口保存和操作对象集合：`Collection` 派生出 `List`、`Set`、`Queue`，`Map` 独立保存键值映射。

![Java 集合框架全景](./assets/01-Java集合框架/01-集合体系全景.svg)

| 接口 | 特点 | 常用实现 | 适用 |
|---|---|---|---|
| `List` | 有序、可重复、下标访问 | `ArrayList`、`LinkedList` | 列表、分页结果、日志 |
| `Set` | 不重复 | `HashSet`、`LinkedHashSet`、`TreeSet` | 去重、标签集合 |
| `Map` | 键唯一映射到值 | `HashMap`、`LinkedHashMap`、`TreeMap` | 字典、计数、索引 |
| `Queue` / `Deque` | 队列/双端队列 | `ArrayDeque`、`PriorityQueue` | 排队、栈、任务调度 |

核心判断：**默认选 `ArrayList`、`HashMap`、`ArrayDeque`；需要顺序或排序时再选 `LinkedHashSet`、`TreeMap`；不要凭印象用 `LinkedList`。**

## 二、环境配置

JDK 21 即可，无需第三方库：

```bash
javac -version
java -version
```

## 三、快速开始

```java
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

public class CollectionQuickStart {
    public static void main(String[] args) {
        List<String> names = new ArrayList<>();          // 接口类型引用，方便替换实现
        names.add("张三");
        names.add("李四");
        names.add("张三");
        System.out.println(names);                       // [张三, 李四, 张三]

        Map<String, Integer> counts = new HashMap<>();   // 统计每个名字出现次数
        for (String name : names) {
            counts.merge(name, 1, Integer::sum);         // 推荐：merge 简化计数
        }
        System.out.println(counts);                      // {张三=2, 李四=1}

        names.removeIf("张三"::equals);                  // 遍历中删除使用 removeIf
        System.out.println(names);                       // [李四]
    }
}
```

输出示例：

```text
[张三, 李四, 张三]
{张三=2, 李四=1}
[李四]
```

## 四、核心知识

### 4.1 List：ArrayList vs LinkedList

| 维度 | ArrayList | LinkedList |
|---|---|---|
| 底层结构 | 动态数组 | 双向链表 |
| 随机访问 | O(1) | O(n) |
| 尾部添加 | 均摊 O(1) | O(1) |
| 中间插入/删除 | O(n) 复制移动 | O(n) 寻址 + O(1) 改链 |
| 内存 | 连续数组，缓存友好 | 每个节点额外前后指针 |
| 默认选择 | 是 | 仅特殊双端队列场景 |

```java
import java.util.ArrayList;
import java.util.List;

List<Long> ids = new ArrayList<>(100);       // 已知容量时预设初始容量，减少扩容
ids.add(1001L);
ids.add(0, 1000L);                           // 头部插入会移动后续元素，频繁操作应避免
List<Long> snapshot = List.copyOf(ids);      // 返回不可变副本，安全暴露给外部
```

- 普通列表用 `ArrayList`；
- 栈/双端队列用 `ArrayDeque`，不要用 `Stack`，也不要用 `LinkedList` 当栈；
- 返回给外部的列表使用 `List.copyOf` 或 `Collections.unmodifiableList`；
- 遍历中删除元素使用 `removeIf` 或迭代器 `Iterator.remove()`，否则抛 `ConcurrentModificationException`。

### 4.2 Set：去重与顺序

```java
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.TreeSet;

Set<String> unordered = new HashSet<>();      // 去重，无顺序，查询 O(1)
Set<String> ordered = new LinkedHashSet<>();  // 保持插入顺序
Set<String> sorted = new TreeSet<>();         // 按自然顺序或 Comparator 排序，查询 O(log n)
```

- `HashSet` 依赖元素的 `hashCode` 与 `equals`，业务对象必须正确重写；
- 保持稳定输出顺序时用 `LinkedHashSet`；
- 需要按字段排序时用 `TreeSet`，或使用 `stream().sorted().toList()`；
- 集合元素放入后不要修改参与 `hashCode` 的字段。

### 4.3 Map：选型与常用操作

| 实现 | 顺序 | 性能 | 注意事项 |
|---|---|---|---|
| `HashMap` | 无 | 平均 O(1) | 允许一个 null key；线程不安全 |
| `LinkedHashMap` | 插入顺序或访问顺序 | O(1) | 可实现 LRU 缓存 |
| `TreeMap` | 按 key 排序 | O(log n) | key 必须可比较 |
| `ConcurrentHashMap` | 无 | 高并发 | 不允许 null key/value |

```java
import java.util.HashMap;
import java.util.Map;

Map<String, Long> stock = new HashMap<>();
stock.put("SKU-1", 100L);

long available = stock.getOrDefault("SKU-2", 0L);  // 不存在返回默认值
stock.putIfAbsent("SKU-2", 0L);                      // 不存在才放入
stock.computeIfAbsent("SKU-3", k -> 0L);            // 不存在时计算并放入
stock.merge("SKU-1", -10L, Long::sum);               // 存在则合并，不存在则放入
```

### 4.4 HashMap 底层机制

![HashMap 结构示意](./assets/01-Java集合框架/02-HashMap结构.svg)

- 数组 + 链表/红黑树：哈希冲突少时为链表，链表长度超过阈值且数组容量足够时转红黑树；
- `put` 流程：计算 key 的 `hashCode` 扩散 → 定位桶 → 比较 hash 与 equals → 插入或覆盖；
- 默认初始容量 16，负载因子 0.75，元素数量超过阈值触发扩容；
- key 的 `equals` 与 `hashCode` 必须基于同一组字段；
- 非线程安全：多线程写可能丢数据或结构破坏，并发使用 `ConcurrentHashMap`。

### 4.5 遍历与 Stream

```java
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;

List<String> names = List.of("张三", "李四", "王五");
List<String> filtered = names.stream()
        .filter(n -> n.length() == 2)             // 过滤
        .map(String::toUpperCase)                 // 转换
        .collect(Collectors.toList());            // 收集为 List
System.out.println(filtered);                    // [李四, 王五]

Map<Integer, List<String>> byLength = names.stream()
        .collect(Collectors.groupingBy(String::length)); // 分组
System.out.println(byLength);                    // {2=[张三, 李四, 王五]}

names.forEach(System.out::println);              // 遍历，不要在 forEach 中修改原集合
```

### 4.6 排序与比较

```java
import java.util.Comparator;
import java.util.List;

record Order(String id, long amountCents) {}

List<Order> orders = List.of(
        new Order("ORD-2", 5000),
        new Order("ORD-1", 8000)
);
List<Order> sorted = orders.stream()
        .sorted(Comparator.comparingLong(Order::amountCents)
                .reversed()
                .thenComparing(Order::id))       // 多字段排序：金额降序、ID 升序
        .toList();                               // JDK 16+ 返回不可变列表
System.out.println(sorted);
```

## 五、生产实践

### 5.1 常见问题排查

| 现象 | 常见原因 | 首查 | 处理 |
|---|---|---|---|
| `ConcurrentModificationException` | 遍历中直接集合增删 | 异常堆栈 | 使用迭代器 `remove` 或 `removeIf` |
| `HashSet` 判断重复失败 | 只重写 equals 未重写 hashCode | 元素类 | 同时重写，字段保持不可变 |
| 用 list 的 contains 去重大量数据很慢 | O(n²) 查询 | 数据量 | 改用 `HashSet` |
| Map 计数代码绕 | 手动 get/put 和判空 | 统计逻辑 | 使用 `merge` |
| 多线程下数据丢失 | 使用 `HashMap`/`ArrayList` | 并发测试 | 用 `ConcurrentHashMap`/并发集合或加锁 |
| 集合返回后被外部修改 | 直接返回内部引用 | getter | `List.copyOf` 返回不可变副本 |
| `TreeMap` 抛 `ClassCastException` | key 未实现 Comparable 且无 Comparator | key 类型 | 传 Comparator 或使用可比较字段 |
| `Arrays.asList` 添加元素抛异常 | 固定长度视图 | API 返回类型 | 用 `new ArrayList<>(Arrays.asList(...))` |

### 5.2 选型速查

```text
普通列表 → ArrayList
频繁头部插入/删除 → ArrayDeque 或重新评估数据结构
去重 → HashSet / LinkedHashSet（需顺序）
键值统计 → HashMap + merge / computeIfAbsent
排序映射 → TreeMap 或 stream sorted
多线程共享 → ConcurrentHashMap / CopyOnWriteArrayList / 并发队列
LRU → LinkedHashMap（accessOrder=true）或成熟缓存库
```

## 六、最佳实践案例：订单按状态分组统计

### 6.1 背景与目标

订单列表需要按状态统计数量、按金额排序输出，并按客户去重。要求代码清晰、避免多重循环，并处理空列表。

### 6.2 实现

![订单集合处理流程](./assets/01-Java集合框架/03-案例统计流程.svg)

```java
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;

public class OrderStats {
    public record Order(String orderId, String status, long amountCents) {}

    public static void main(String[] args) {
        List<Order> orders = List.of(
                new Order("ORD-1", "PAID", 19900),
                new Order("ORD-2", "PENDING", 5990),
                new Order("ORD-3", "PAID", 8800)
        );

        Map<String, Long> countByStatus = orders.stream()      // 按状态分组计数
                .collect(Collectors.groupingBy(Order::status, Collectors.counting()));
        System.out.println(countByStatus);                   // {PAID=2, PENDING=1}

        List<Order> topOrders = orders.stream()              // 金额降序、订单号升序
                .sorted(Comparator.comparingLong(Order::amountCents).reversed()
                        .thenComparing(Order::orderId))
                .limit(2)
                .toList();
        System.out.println(topOrders);
    }
}
```

### 6.3 结果与复盘

```text
{PAID=2, PENDING=1}
[Order[orderId=ORD-1, status=PAID, amountCents=19900], Order[orderId=ORD-3, status=PAID, amountCents=8800]]
```

- 计数使用 `groupingBy + counting`，避免手工维护 Map 状态；
- 排序使用组合比较器，稳定且可读；
- 返回列表使用 `toList()` 不可变副本，避免调用方修改；
- 列表为空时流式操作自然返回空 Map/空列表，无需特殊分支。

**结论**：集合框架的关键是选对结构、理解底层复杂度与相等性契约，并在遍历、排序和并发场景下遵守安全写法。掌握这些规则后，大多数业务数据操作都能用少量清晰代码完成。
