---
title: "Python并发与异步"
category: "05-后端"
---

# Python并发与异步

> 本篇介绍线程、进程与 asyncio 的选择，覆盖 GIL、线程池、进程池、事件循环、超时与任务取消。
>
> 学习后能独立根据 IO/CPU 场景选择并发模型，编写不阻塞事件循环的异步代码，并排查任务泄漏、超时与混乱并发问题。

## 一、概述

Python 并发有线程、进程与协程三种主要方式：线程适合 IO 等待但受 GIL 限制；多进程适合 CPU 计算；asyncio 单线程事件循环适合大量网络 IO 并发。

![Python 并发模型全景](./assets/01-Python并发与异步/01-并发全景.svg)

| 模型 | 适用 | 优点 | 代价 |
|---|---|---|---|
| 线程 `threading` | IO 等待、阻塞库 | 共享内存、改造成本低 | GIL、锁竞争、线程切换 |
| 线程池 `ThreadPoolExecutor` | 批量 IO/调用阻塞 API | 控制并发数、复用线程 | 需处理异常与关闭 |
| 进程 `multiprocessing` | CPU 密集计算 | 绕开 GIL 并行计算 | 进程开销、数据序列化 |
| `asyncio` | 高并发网络 IO | 单线程高并发、低开销 | 全链路异步、阻塞调用会卡住循环 |

核心判断：**IO 密集优先 asyncio 或线程池；CPU 密集用进程池；不要在 asyncio 事件循环中执行同步阻塞操作。**

### 1.2 核心概念

| 概念 | 说明 |
|---|---|
| GIL | 全局解释器锁，同一进程同一时刻只有一个线程执行字节码 |
| 协程 Coroutine | `async def` 定义，可被 `await` 挂起 |
| 事件循环 | 调度协程与 IO 回调，asyncio 的运行核心 |
| Task | 被事件循环调度的协程包装 |
| TaskGroup | Python 3.11+ 结构化并发，自动等待与取消 |
| 线程安全 | 共享可变状态需锁或改用消息传递 |

## 二、环境配置

Python 3.12+ 标准库即可。可选依赖：

```bash
pip install aiohttp httpx           # 异步 HTTP 客户端示例
```

## 三、快速开始

```python
import asyncio

async def fetch_order(order_id: str) -> str:
    await asyncio.sleep(0.1)                   # 模拟异步 IO，不阻塞事件循环
    return f"order:{order_id}"

async def main() -> None:
    results = await asyncio.gather(*(fetch_order(str(i)) for i in range(3)))
    print(results)

if __name__ == "__main__":
    asyncio.run(main())                        # 启动事件循环
```

输出示例：

```text
['order:0', 'order:1', 'order:2']
```

## 四、核心知识

### 4.1 线程与线程池

```python
from concurrent.futures import ThreadPoolExecutor, as_completed

def fetch_price(sku_id: str) -> tuple[str, int]:
    # 假设调用阻塞 HTTP SDK，例如 requests
    return sku_id, 19900

with ThreadPoolExecutor(max_workers=8, thread_name_prefix="price") as pool:
    futures = [pool.submit(fetch_price, f"SKU-{i}") for i in range(10)]
    for future in as_completed(futures):
        sku, price = future.result()           # 取结果，异常会在此抛出
        print(sku, price)
```

- 线程适合调用没有异步版本的阻塞库（`requests`、JDBC 类似驱动）；
- 使用线程池控制并发数，禁止无限创建线程；
- 共享可变状态使用锁或尽量改为不共享；
- `future.result()` 要捕获异常，否则工作线程异常静默丢失；
- `with` 退出时等待任务完成，避免程序退出前线程泄漏。

### 4.2 进程池与 GIL

```python
from concurrent.futures import ProcessPoolExecutor

def cpu_task(n: int) -> int:
    return sum(i * i for i in range(n))

if __name__ == "__main__":                     # Windows/macOS 多进程必须放在主模块保护下
    with ProcessPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(cpu_task, [100_000, 200_000]))
    print(results)
```

- CPU 密集任务（图像处理、压缩、大量计算）使用多进程；
- 传递给进程的参数与返回值需要可序列化（pickle）；
- 进程启动成本高，避免为小任务频繁创建；
- 共享状态优先通过队列/返回值传递，不依赖全局变量。

### 4.3 asyncio 事件循环与任务

![asyncio 事件循环](./assets/01-Python并发与异步/02-事件循环.svg)

```python
import asyncio

async def worker(name: str, seconds: float) -> str:
    try:
        await asyncio.sleep(seconds)
        return f"{name} done"
    except asyncio.CancelledError:
        print(f"{name} cancelled")
        raise                                  # 取消异常应继续抛出

async def main() -> None:
    async with asyncio.timeout(1.0):          # 全局超时，超时取消内部任务
        try:
            results = await asyncio.gather(
                worker("a", 0.2),
                worker("b", 2.0),
                return_exceptions=True,       # 单个异常不取消全部
            )
            print(results)
        except TimeoutError:
            print("timeout")

asyncio.run(main())
```

- `async def` 函数调用返回协程对象，必须 `await` 或包装为 `Task` 才会运行；
- 不要调用 `time.sleep()`、同步 HTTP、同步数据库驱动阻塞事件循环；使用异步库或 `await asyncio.to_thread(blocking_func)`；
- `asyncio.gather` 默认一个异常可能影响其他任务，明确 `return_exceptions`；
- Python 3.11+ 使用 `TaskGroup` 管理一组任务，失败时自动取消同组任务；
- 为所有外部调用设置超时，避免任务永久挂起。

### 4.4 同步原语与队列

```python
import asyncio

async def producer(queue: asyncio.Queue[str]) -> None:
    for i in range(3):
        await queue.put(f"item-{i}")
    await queue.put(None)                       # 结束标记

async def consumer(queue: asyncio.Queue[str]) -> None:
    while True:
        item = await queue.get()
        try:
            if item is None:
                break
            print("processed", item)
        finally:
            queue.task_done()                   # 与 queue.join 配对

async def main() -> None:
    queue: asyncio.Queue[str] = asyncio.Queue(maxsize=10)
    await asyncio.gather(producer(queue), consumer(queue))

asyncio.run(main())
```

- `asyncio.Queue(maxsize=N)` 提供背压，避免无限堆积；
- `asyncio.Lock` 保护异步共享状态，`asyncio.Semaphore` 限制并发请求数；
- 线程与 asyncio 混用时使用 `loop.run_in_executor` / `asyncio.to_thread` 承接阻塞调用。

## 五、生产实践

### 5.1 常见问题排查

| 现象 | 原因 | 首查 | 处理 |
|---|---|---|---|
| 异步接口整体很慢 | 在协程中调用同步阻塞函数 | `asyncio` debug 模式 | 改异步库或 `to_thread` |
| 线程数暴涨 | 每请求新建线程 | 线程监控 | 使用有界线程池 |
| CPU 密集反而变慢 | 多线程受 GIL 限制 | 性能分析 | 改 `ProcessPoolExecutor` |
| 任务取消后未清理 | 未处理 `CancelledError`/finally | 任务日志 | finally 释放资源，重新抛出取消 |
| `Queue.join` 卡住 | 忘记 `task_done()` | 队列逻辑 | 每个 get 后配对 task_done |
| 程序退出卡住 | 线程池/任务未关闭 | 退出日志 | 使用上下文管理与取消 |

### 5.2 检查清单

- [ ] 根据 IO/CPU 选择线程/进程/asyncio；
- [ ] 线程池/信号量有并发上限；
- [ ] 事件循环中无同步阻塞调用；
- [ ] 所有网络与外部调用有超时；
- [ ] 异常不被静默吞掉；
- [ ] 任务与线程池在退出时正确关闭；
- [ ] 共享状态最小化并有同步保护。

## 六、最佳实践案例：并发调用三个下游接口

![并发调用下游接口案例](./assets/01-Python并发与异步/03-案例并发调用.svg)

```python
import asyncio
import httpx

async def get_json(client: httpx.AsyncClient, url: str) -> dict:
    resp = await client.get(url, timeout=2.0)   # 单请求超时
    resp.raise_for_status()
    return resp.json()

async def aggregate(base_url: str) -> dict[str, dict]:
    async with httpx.AsyncClient() as client:
        async with asyncio.timeout(3.0):        # 总超时预算
            user, order, logistics = await asyncio.gather(
                get_json(client, f"{base_url}/user"),
                get_json(client, f"{base_url}/order"),
                get_json(client, f"{base_url}/logistics"),
            )
    return {"user": user, "order": order, "logistics": logistics}
```

**结论**：并发模型的选择要基于任务性质，asyncio 的关键是保持事件循环不被阻塞并处处有超时。把并发数、超时、取消与异常处理设计清楚，才能获得稳定性能提升。
