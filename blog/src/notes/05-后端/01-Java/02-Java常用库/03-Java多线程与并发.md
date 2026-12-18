---
title: "Java多线程与并发"
category: "05-后端"
---

# Java多线程与并发

> 本篇介绍 Java 线程生命周期、锁与内存可见性、线程池、并发工具与异步编排，覆盖从基础线程到生产级并发任务的完整流程。
>
> 学习后能独立编写线程安全的并发代码，合理配置线程池，使用锁、原子类和并发集合，并排查死锁、线程泄漏与数据竞争问题。

## 一、概述

多线程让程序同时处理多个任务，提升 CPU 与 IO 利用率；同时也带来共享状态竞争、死锁、内存可见性和线程泄漏等问题。

![Java 并发技术全景](./assets/03-Java多线程与并发/01-并发技术全景.svg)

| 范围 | 内容 | 本篇位置 |
|---|---|---|
| 线程基础 | 创建线程、生命周期、中断与守护线程 | 3～4.1 |
| 并发安全 | `synchronized`、`Lock`、`volatile`、原子类、JMM | 4.2～4.3 |
| 线程协作与池化 | 线程池、`Future`/`CompletableFuture`、并发工具 | 4.4～4.5 |
| 工程实践 | 命名、异常处理、关闭、死锁排查、指标监控 | 第 5 章 |

核心判断：**优先用高阶并发工具（线程池、并发集合、CompletableFuture）与不可变对象，避免直接共享可变状态和随意 `new Thread`。**

### 1.2 核心概念

| 概念 | 说明 |
|---|---|
| 线程 Thread | JVM 调度的执行单元，共享进程堆内存 |
| 可见性 | 一个线程的修改何时能被另一个线程看到 |
| 原子性 | 操作是否不可分割，是否会被并发打断 |
| 有序性 | 编译器和 CPU 是否可能重排指令 |
| 锁 | 互斥访问共享资源，建立 happens-before 关系 |
| 线程池 | 复用线程、限制并发数、统一管理队列与拒绝策略 |
| 虚拟线程 | JDK 21 轻量线程，适合高并发阻塞式 IO |

> 边界：本篇聚焦 Java 标准库并发；分布式锁、消息队列、数据库并发控制属于中间件/架构笔记。

## 二、环境配置

JDK 21 即可，无需依赖：

```bash
javac -version
java -version
```

## 三、快速开始

```java
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;

public class ConcurrencyQuickStart {
    public static void main(String[] args) throws Exception {
        ExecutorService pool = Executors.newFixedThreadPool(2);   // 演示用；生产推荐 ThreadPoolExecutor 显式配置

        Future<Integer> future = pool.submit(() -> {
            Thread.sleep(100);                                     // 模拟耗时任务
            return 40 + 2;
        });

        System.out.println(future.get());                          // 阻塞等待结果：42
        pool.shutdown();                                           // 停止接收新任务并等待已提交任务完成
    }
}
```

## 四、核心知识

### 4.1 线程生命周期与创建方式

```java
Thread worker = new Thread(() -> {
    System.out.println("运行在 " + Thread.currentThread().getName());
}, "order-worker-1");                                          // 给线程起业务名称，便于排障
worker.setUncaughtExceptionHandler((t, ex) ->                  // 捕获线程未检查异常
        System.err.println(t.getName() + " 异常：" + ex));
worker.start();                                                 // 启动线程；不要调用 run() 当作启动
```

状态：`NEW → RUNNABLE → BLOCKED/WAITING/TIMED_WAITING → TERMINATED`。

- 继承 `Thread` 或实现 `Runnable`/`Callable`，任务代码与线程启动分离时优先实现接口或 lambda；
- 调用 `interrupt()` 设置中断标志，阻塞操作（`sleep`、`wait`、`join`）会抛 `InterruptedException`；
- 捕获 `InterruptedException` 后应恢复中断状态 `Thread.currentThread().interrupt()` 或向上抛出；
- 生产代码禁止无界创建 `new Thread` 和 `Executors.newCachedThreadPool()`，应使用显式配置的线程池。

### 4.2 锁与内存可见性

![锁与并发安全机制](./assets/03-Java多线程与并发/03-锁与内存可见性.svg)

```java
public class Counter {
    private int count;                                          // 共享可变状态
    private final Object lock = new Object();

    public synchronized void increment() {                      // synchronized 保证互斥与可见性
        count++;
    }

    public int get() {
        synchronized (lock) {                                   // 读写都需要同一把锁
            return count;
        }
    }
}
```

| 机制 | 作用 | 适用 | 注意 |
|---|---|---|---|
| `synchronized` | 互斥 + 可见性 | 简单临界区 | 锁对象唯一、避免锁字符串/包装类 |
| `ReentrantLock` | 可中断、超时、公平锁、多条件 | 复杂锁控制 | 必须在 finally 中 `unlock()` |
| `volatile` | 保证可见性与禁止重排 | 状态标志 | 不保证复合操作原子性 |
| `AtomicInteger` 等 | 原子更新 | 计数、状态位 | 高竞争下用 `LongAdder` |
| 不可变对象 | 无需加锁 | 配置、结果对象 | 字段 `final`、集合不可变 |
| `ConcurrentHashMap` | 线程安全 Map | 并发缓存/索引 | 复合操作使用 `computeIfAbsent` |

`ReentrantLock` 示例：

```java
import java.util.concurrent.locks.ReentrantLock;

public class SafeCounter {
    private final ReentrantLock lock = new ReentrantLock();
    private int count;

    public void increment() {
        lock.lock();
        try {
            count++;
        } finally {
            lock.unlock();                                      // 必须在 finally 释放
        }
    }
}
```

### 4.3 JMM、原子类与并发集合

- `volatile` 解决可见性，但 `count++` 是读-改-写三步，仍会丢更新；
- `AtomicInteger.incrementAndGet()` 基于 CAS 实现原子更新；
- 高并发计数用 `LongAdder` 分段累加，读时汇总；
- `ConcurrentHashMap` 的 `putIfAbsent`、`computeIfAbsent`、`merge` 是原子复合操作；
- 不要在 `ConcurrentHashMap.computeIfAbsent` 的映射函数里修改同一个 Map，可能死锁或递归。

### 4.4 线程池

![线程池执行流程](./assets/03-Java多线程与并发/02-线程池执行流程.svg)

```java
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.ThreadFactory;
import java.util.concurrent.atomic.AtomicInteger;

ThreadFactory factory = new ThreadFactory() {
    private final AtomicInteger seq = new AtomicInteger(1);
    @Override
    public Thread newThread(Runnable r) {
        Thread t = new Thread(r, "order-worker-" + seq.getAndIncrement());
        t.setDaemon(false);                                    // 核心业务线程不设守护线程
        return t;
    }
};

ThreadPoolExecutor pool = new ThreadPoolExecutor(
        8,                                                     // corePoolSize
        16,                                                    // maximumPoolSize
        60, TimeUnit.SECONDS,                                  // 空闲线程存活时间
        new ArrayBlockingQueue<>(500),                         // 有界队列，防止任务无限堆积
        factory,
        new ThreadPoolExecutor.AbortPolicy()                   // 队列满时快速失败，交给调用方处理
);
```

执行流程：

1. 线程数 < 核心线程数：创建新线程执行；
2. 核心线程满：任务进入队列；
3. 队列满且线程数 < 最大线程数：创建非核心线程；
4. 达到最大线程数且队列满：执行拒绝策略。

参数选择：

- CPU 密集型：核心线程数约为 CPU 核数或核数 + 1；
- IO 密集型：根据耗时与并发量评估，通常高于 CPU 核数；
- 必须使用有界队列，并对满载设置拒绝策略、降级或告警；
- 关闭线程池：`shutdown()` 不再接收新任务；必要时 `awaitTermination`；`shutdownNow()` 尝试中断执行中任务；
- 使用 `ThreadPoolExecutor` 监控 `getActiveCount`、`getQueue().size()`、完成任务数。

### 4.5 异步编排与同步工具

```java
import java.util.concurrent.CompletableFuture;

CompletableFuture<String> userFuture = CompletableFuture.supplyAsync(
        () -> "user-1", pool);                                  // 指定业务线程池
CompletableFuture<String> orderFuture = CompletableFuture.supplyAsync(
        () -> "order-1", pool);

CompletableFuture<String> combined = userFuture
        .thenCombine(orderFuture, (user, order) -> user + ":" + order)  // 并行后合并结果
        .exceptionally(ex -> "fallback");                       // 处理异常，提供降级结果

System.out.println(combined.get());
```

- 不要在 `CompletableFuture` 默认 `ForkJoinPool.commonPool()` 中执行阻塞 IO；应显式传入业务线程池；
- `CountDownLatch`：等待多个任务全部完成；`CyclicBarrier`：多线程在屏障点同步后继续；
- `Semaphore`：限制同时访问资源的许可数；
- `BlockingQueue`：生产者-消费者队列，使用 `put/take` 阻塞或 `offer/poll` 带超时。

## 五、生产实践

### 5.1 常见问题排查

| 现象 | 原因 | 首查 | 处理 |
|---|---|---|---|
| CPU 100% 空转 | 死循环、忙等待、频繁 GC | `jstack`/`top -H` | 使用阻塞等待或有界重试 |
| 程序卡死 | 死锁、线程池满、阻塞队列满 | `jcmd`/`jstack` 看线程状态 | 固定锁顺序、超时、有界队列 |
| 计数偏少 | `++` 非原子操作 | 并发测试 | 加锁或 `AtomicInteger`/`LongAdder` |
| 修改对其他线程不可见 | 未加锁、未使用 `volatile` | 代码审阅 | 锁或 `volatile` + 原子操作 |
| 线程数量持续增长 | 缓存线程池无界创建 | 线程监控 | 显式核心/最大线程与有界队列 |
| 任务异常静默丢失 | `submit` 返回的 `Future` 未取结果、未设置 handler | 日志与代码 | 统一异常处理与监控 |
| 关闭应用卡住 | 非守护线程未结束、线程池未关闭 | 线程列表 | `shutdown` + 超时 + 中断处理 |

### 5.2 并发检查清单

- [ ] 优先使用不可变对象、并发集合与高阶工具；
- [ ] 所有线程池显式配置核心/最大线程、有界队列、命名和拒绝策略；
- [ ] 线程池与 Executor 在应用关闭时正确关闭；
- [ ] 锁对象固定且不在锁内执行远程调用、IO 或长时间操作；
- [ ] `await`/`get` 设置超时，避免无限等待；
- [ ] 异常有统一处理与监控指标；
- [ ] 高并发计数使用原子类或 `LongAdder`；
- [ ] 不依赖 `synchronized` 锁字符串常量、Integer 等共享对象。

## 六、最佳实践案例：并行聚合订单详情

### 6.1 背景与目标

订单详情页需要同时查询用户信息、订单详情与物流信息，串行调用耗时约 900ms。要求并行执行三个查询、设置超时、异常降级，并使用业务线程池避免污染公共线程池。

### 6.2 实现

![并行聚合订单详情流程](./assets/03-Java多线程与并发/04-案例并行聚合.svg)

```java
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.TimeUnit;

public class OrderDetailService {
    private final ExecutorService pool = java.util.concurrent.Executors.newFixedThreadPool(8); // 示例：生产改为 ThreadPoolExecutor 显式配置

    public String loadDetail(String orderId) throws Exception {
        CompletableFuture<String> user = CompletableFuture.supplyAsync(
                () -> "user-张三", pool);
        CompletableFuture<String> order = CompletableFuture.supplyAsync(
                () -> "order-" + orderId, pool);
        CompletableFuture<String> logistics = CompletableFuture.supplyAsync(
                () -> "logistics-shipped", pool);

        return CompletableFuture.allOf(user, order, logistics)
                .thenApply(v -> user.join() + " | " + order.join() + " | " + logistics.join())
                .exceptionally(ex -> "降级详情：" + ex.getMessage())
                .orTimeout(2, TimeUnit.SECONDS)                 // 超时控制，防止接口无限等待
                .get();
    }
}
```

### 6.3 结果与复盘

- 串行 900ms 的三个独立查询并行后耗时接近最慢单次查询；
- 使用专用线程池隔离影响，避免与其他服务争抢公共线程；
- 超时、异常降级保证接口有返回；
- 生产应补充线程池关闭、监控指标与更完整的结果对象。

**结论**：并发编程的核心不是“多开线程”，而是控制共享状态、隔离执行资源、管理背压与超时。掌握线程池、锁与异步编排，并把监控与关闭做完，才是生产可用的并发代码。
