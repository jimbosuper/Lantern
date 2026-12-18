---
title: "FastAPI流式响应与SSE"
category: "05-后端"
---

# FastAPI流式响应与SSE

> 这篇从流式返回与 SSE 的适用边界讲起，经过最小 FastAPI 流式接口、SSE 报文格式、浏览器接收、断连与心跳、真实大模型接入、项目测试，最后落到一个可运行的流式聊天服务和上线检查。
>
> 学完能独立写出带事件格式、断连检测、心跳、错误事件和测试的 FastAPI SSE 接口，并能定位代理缓冲、超时、连接数等常见问题。

## 一、流式返回与 SSE 的适用边界

### 1.1 一次性返回与流式返回

普通 JSON 接口等整段内容生成完才返回。模型生成 500 字可能要 10–20 秒，这段时间浏览器收不到任何输出。

```python
@app.post("/chat")
async def chat(q: str):
    text = await llm(q)          # 等模型把整段话生成完
    return {"text": text}
```

流式返回把生成过程拆成多次写入：模型每产出一个 token，服务端就通过 `StreamingResponse` 往前端推一段，首字延迟从十几秒降到几百毫秒。

```python
@app.post("/chat/stream")
async def chat_stream(q: str):
    async def events():
        async for token in llm_stream(q):
            yield f"data: {token}\n\n"

    return StreamingResponse(events(), media_type="text/event-stream")
```

核心判断：大模型输出通常持续数秒，流式返回把首字延迟从十几秒降到几百毫秒，是聊天类接口的默认交互方式。

### 1.2 SSE、轮询与 WebSocket

| 方案 | 延迟 | 复杂度 | 适用 |
|---|---|---|---|
| 轮询 | 一个轮询周期 | 低 | 进度查询、非实时 |
| WebSocket | 低 | 高，要处理双向协议、心跳、重连 | 双向实时，如协作、游戏 |
| SSE | 低 | 低，基于 HTTP，浏览器原生支持 | 服务端单向持续输出，如聊天、日志 |

聊天只需要服务端往前端推，客户端不需要在同一连接上回话，SSE 足够。SSE 是纯文本协议，响应头为 `Content-Type: text/event-stream`，浏览器自带 `EventSource` 和断线重连。

> 边界：SSE 是服务端到客户端的单向通道；需要双向实时交互用 WebSocket，客户端上传消息另开 POST 接口。

## 二、安装与最小可运行

### 2.1 安装

```bash
uv init stream-chat
cd stream-chat
uv add "fastapi>=0.115" "uvicorn[standard]>=0.32"
uv add --dev pytest httpx
```

### 2.2 最小应用

`app.py`：

```python
import asyncio
import json

from fastapi import FastAPI, Request
from fastapi.responses import StreamingResponse

app = FastAPI()


async def fake_llm(prompt: str):
    text = f"你问的是：{prompt}。这是一个流式回答的示例。"
    for ch in text:
        await asyncio.sleep(0.05)       # 模拟模型逐 token 输出
        yield ch


@app.get("/chat/stream")
async def chat_stream(request: Request, q: str = "你好"):
    async def events():
        try:
            async for ch in fake_llm(q):
                if await request.is_disconnected():
                    break
                payload = json.dumps({"delta": ch}, ensure_ascii=False)
                yield f"data: {payload}\n\n"
            yield "data: [DONE]\n\n"
        except Exception as e:
            payload = json.dumps({"message": str(e)}, ensure_ascii=False)
            yield f"event: error\ndata: {payload}\n\n"

    return StreamingResponse(
        events(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )
```

启动并验证：

```bash
uv run uvicorn app:app --reload
```

另开终端用 `curl -N` 看原始报文，`-N` 表示关闭客户端缓冲：

```bash
curl -N "http://127.0.0.1:8000/chat/stream?q=你好"
```

预期输出（逐段出现）：

```text
data: {"delta": "你"}

data: {"delta": "问"}

data: {"delta": "的"}

...

data: [DONE]
```

如果所有内容一次性出现，先检查三件事：客户端有没有加 `-N`、中间有没有代理缓冲、服务端有没有写空行。

这里有两个关键点：

- `events()` 是异步生成器，`StreamingResponse` 一边迭代一边把结果写进响应体；
- 生成器结束，连接就关闭。HTTP 没有内置结束标记，`[DONE]` 是服务端和客户端约定的最后一条消息，客户端看到它要主动 `close()`。

### 2.3 版本基线

| 组件 | 基线 | 说明 |
|---|---|---|
| Python | 3.12+ | 与 FastAPI 0.115 兼容 |
| FastAPI | 0.115+ | 使用 `StreamingResponse` |
| Uvicorn | 0.32+ | 支持 ASGI 长连接 |
| 浏览器 | 原生 `EventSource` | 不需要额外依赖 |
| pytest / httpx | 8.x / 0.28+ | 流式接口测试 |

> 边界：`StreamingResponse` 的 `media_type` 必须是 `text/event-stream`，并且客户端断开后停止写入，否则后台任务和连接会泄漏。

## 三、SSE 报文格式与连接生命周期

### 3.1 报文格式

SSE 由一条长连接和固定格式的文本消息组成。一条消息由若干行组成，**以空行结束**：

```text
data: 第一段
data: 第二段

data: [DONE]

```

| 字段 | 作用 |
|---|---|
| `data:` | 消息内容，可以写多行，客户端会拼成一条 |
| `event:` | 事件名，不写就是默认的 `message` |
| `id:` | 事件 ID，断线重连时浏览器会带上 `Last-Event-ID` |
| `retry:` | 断线后多久重连，毫秒 |
| 空行 | 一条消息结束，必须有 |

响应头必须是：

```text
Content-Type: text/event-stream
Cache-Control: no-cache
```

**最常见的错误是忘了最后那个空行。** 没有空行，客户端会一直等，直到缓冲区满或者连接断开。

### 3.2 连接生命周期

客户端发起普通 GET 请求，服务端返回 `200` 和 `Content-Type: text/event-stream`，然后不关闭连接。之后服务端每写一条事件，客户端就触发一次 `message` 回调。

这条连接是单向的：服务端能往下写，客户端不能往上写。客户端要发消息，另开普通 POST 接口。

连接断开后，浏览器默认会自动重连。服务端可以用 `retry:` 控制重连间隔，用 `id:` 给每条事件编号；重连时浏览器带上 `Last-Event-ID`，服务端据此补发断线期间的消息。不需要续传时，这两个字段都可以不写。

![连接生命周期](./assets/04-FastAPI流式响应与SSE/02-连接生命周期.svg)

## 四、浏览器接收与断连处理

### 4.1 EventSource

```html
<div id="out"></div>
<script>
  const es = new EventSource("/chat/stream?q=你好");

  es.onmessage = (event) => {
    if (event.data === "[DONE]") {
      es.close();
      return;
    }
    const { delta } = JSON.parse(event.data);
    document.querySelector("#out").textContent += delta;
  };

  es.onerror = () => {
    es.close();
  };
</script>
```

`EventSource` 有两个限制：

1. 只能发 GET，不能带自定义请求头；
2. 不能直接发 POST 请求体。

需要 POST 或要带 `Authorization` 时，改用 `fetch` 读流。

### 4.2 fetch 读流

```javascript
const resp = await fetch("/chat/stream", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ q: "你好" }),
});

const reader = resp.body.getReader();
const decoder = new TextDecoder();
let buffer = "";

while (true) {
  const { done, value } = await reader.read();
  if (done) break;

  buffer += decoder.decode(value, { stream: true });
  const parts = buffer.split("\n\n");
  buffer = parts.pop();                 // 最后一段可能不完整，留到下一轮

  for (const part of parts) {
    const line = part.split("\n").find((l) => l.startsWith("data: "));
    if (!line) continue;
    const data = line.slice(6);
    if (data === "[DONE]") return;
    document.querySelector("#out").textContent += JSON.parse(data).delta;
  }
}
```

TCP 不保证一次 `read()` 就是一个完整事件，必须自己按 `\n\n` 切，不能假设一次读到的就是一条消息。

### 4.3 断连检测与心跳

`await request.is_disconnected()` 在每次写之前检查。断开就 `break`，让生成器结束，上游的异步迭代器也会被关闭。

```python
async for ch in llm_stream(q):
    if await request.is_disconnected():
        break
    yield f"data: {ch}\n\n"
```

有的代理会掐掉长时间没有数据的连接。模型思考阶段可能 30 秒没有输出，这时要发注释心跳：

```python
yield ": ping\n\n"
```

以冒号开头的行是注释，客户端会忽略，但代理看到有数据就不会断。一般 15–30 秒发一次；心跳间隔要小于代理的读超时。

### 4.4 流中错误与重连

响应头一旦发出，HTTP 状态码不能改。流到一半出错，只能在事件流里通知客户端：

```python
except Exception as e:
    yield f"event: error\ndata: {json.dumps({'message': str(e)})}\n\n"
```

```javascript
es.addEventListener("error", (event) => {
  console.error("流式回答失败", event.data);
  es.close();
});
```

不要在生成器里直接 `raise`，那只会让连接断开，客户端看不到原因。

`EventSource` 默认会在断线后自动重连。如果回答已经生成一半，重连后不想从头开始，用 `id:` 给每条事件编号：

```text
id: 42
data: {"delta": "你"}

```

浏览器重连时带上 `Last-Event-ID: 42`，服务端从 43 继续发。没有续传需求时不要自增 ID，省得增加状态。

### 4.5 鉴权与安全

SSE 是普通 HTTP，认证方式与普通接口相同：

- 不要把长期 token 放在 URL 查询参数里，日志和浏览器历史都会留下；
- `EventSource` 不能带自定义头，跨域时用 Cookie + `withCredentials`，或者改用 `fetch` 读流；
- 流式接口同样要做鉴权和限流，否则一个连接可以一直占着不放。

## 五、接入真实大模型

![FastAPI流式响应与SSE技术全景](./assets/04-FastAPI流式响应与SSE/01-技术全景.svg)

### 5.1 OpenAI 兼容流式接口

把 `fake_llm` 换成模型流式接口：

```python
from openai import AsyncOpenAI

client = AsyncOpenAI()   # 从环境变量 OPENAI_API_KEY 读 key


async def llm_stream(prompt: str):
    stream = await client.chat.completions.create(
        model="gpt-4o-mini",
        messages=[{"role": "user", "content": prompt}],
        stream=True,
    )
    async for chunk in stream:
        delta = chunk.choices[0].delta.content
        if delta:
            yield delta
```

接口里只改一行：

```python
async for ch in llm_stream(q):
```

注意三件事：

1. 不要 `await` 整段结果；流式接口返回异步迭代器，不是最终的 `str`；
2. 空 delta 要跳过，有些 chunk 只带角色或结束标记；
3. 客户端断开时要取消上游，否则模型还在生成，连接已经没人要了。

### 5.2 为什么每条消息包一层 JSON

直接把模型输出原文写进 `data:` 也能跑，但有两个问题：

- 模型输出里可能有换行，换行会破坏 SSE 的“一行一个字段”格式；
- 以后要加 `finish_reason`、`usage`、`message_id` 字段时，纯文本没地方放。

用 JSON 包一层，换行会被转义成 `\n`，字段也能随时加。代价是每条消息多几个字节，可以忽略。

> 边界：流式接口不要持有长事务或数据库 Session；需要查的数据应先在流开始前查完，避免长连接占着连接池。

## 六、项目结构与测试

### 6.1 目录结构

单文件 `app.py` 适合验证，真实项目拆成应用和测试：

```text
stream-chat/
├── app/
│   ├── __init__.py
│   ├── main.py
│   └── llm.py
└── tests/
    └── test_stream.py
```

启动命令改为：

```bash
uv run uvicorn app.main:app --reload
```

### 6.2 TestClient 测试

`tests/test_stream.py`：

```python
from fastapi.testclient import TestClient
from app.main import app


def test_stream_returns_done():
    with TestClient(app) as client:
        with client.stream("GET", "/chat/stream?q=你好") as resp:
            assert resp.status_code == 200
            assert resp.headers["content-type"].startswith("text/event-stream")
            body = "".join(resp.iter_text())

    assert "data: [DONE]" in body
```

运行：

```bash
pytest -q
```

预期输出：

```text
1 passed
```

测试至少覆盖三件事：状态码 200、响应头是 `text/event-stream`、流内有 `[DONE]` 结束标记；需要验证 JSON 事件格式时，再从 `body` 里按空行拆分断言 `data:` 行。

## 七、常见故障与上线检查

### 7.1 Nginx 缓冲与 gzip

Nginx 默认会缓冲上游响应，等缓冲区满或连接结束才发给客户端。流式接口必须关闭：

```nginx
location /chat/stream {
    proxy_pass http://app;
    proxy_buffering off;
    proxy_cache off;
    proxy_read_timeout 3600s;
    gzip off;
}
```

应用侧同时返回 `X-Accel-Buffering: no`，让 Nginx 对这个响应不做缓冲。`text/event-stream` 不要开 gzip，压缩需要攒数据，会把流式变成批量。

### 7.2 超时、CORS 与连接数

- 模型生成可能几分钟，Nginx 的 `proxy_read_timeout`、网关超时、负载均衡空闲超时都要调大；只在应用侧调没用；
- 前后端分离时，SSE 也受 CORS 限制；`EventSource` 不能带自定义头，跨域用 `withCredentials` 并配置 `Access-Control-Allow-Origin`，不能写 `*`；
- 一条 SSE 占一个连接，几千人在线就是几千条长连接；确认反向代理、Uvicorn 连接上限和文件描述符上限。

### 7.3 常见故障排查

| 现象 | 原因 | 处理 |
|---|---|---|
| 客户端什么都收不到 | 少了结尾空行 | 每条消息以 `\n\n` 结束 |
| 一次性收到全部 | 代理缓冲 / gzip | 关 `proxy_buffering`、关 gzip |
| 首字还是很慢 | 上游没有流式，或先 `await` 了完整结果 | 确认 `stream=True`，不要先聚合 |
| 几十秒后断开 | 代理读超时 | 调大 `proxy_read_timeout`，加心跳 |
| 浏览器报 CORS | `EventSource` 跨域 | 配置允许的来源，不要用 `*` |
| 流到一半数据库报错 | 在 `yield` 期间复用了 Session | 先查完数据，再开流；流里不要持有长事务 |
| 客户端关了服务端还在跑 | 没检查断开 | `request.is_disconnected()` + 取消上游 |

### 7.4 上线检查清单

- [ ] 响应头是 `text/event-stream`，不是 `application/json`
- [ ] 每条消息以空行结束
- [ ] 上游是流式，没有先 `await` 完整结果
- [ ] 客户端断开时停止生成
- [ ] 长时间无输出时有心跳
- [ ] 流中出错用 `event: error` 通知，不是直接断连
- [ ] Nginx 关了 `proxy_buffering` 和 gzip
- [ ] 代理和网关的超时大于最长生成时间
- [ ] 跨域配置允许真实来源
- [ ] 数据库 Session 不在流的生命周期里长期持有

> 边界：上线前确认 Nginx 的 `proxy_buffering off`、关闭 gzip 和 `proxy_read_timeout` 大于最长生成时间，三者缺一都可能让客户端看不到逐字输出或中途被断开。

## 八、最佳实践案例

![FastAPI流式响应与SSE案例执行流程](./assets/04-FastAPI流式响应与SSE/03-案例执行流程.svg)

### 8.1 案例背景

一个内部聊天工具需要把 LLM 输出逐字推给浏览器：首字响应要快；网络断开时服务端停止生成；流中异常以事件形式返回；上线后经过 Nginx 不出现整段缓冲；CI 用自动化测试确认流式接口没有退化成一次性 JSON。

约束：Python 3.12、FastAPI 0.115+、Uvicorn 0.32+，不需要 WebSocket 的双向能力。

### 8.2 案例实操

项目结构：

```text
stream-chat/
├── app/
│   ├── __init__.py
│   ├── main.py
│   └── llm.py
└── tests/
    └── test_stream.py
```

`app/llm.py`：

```python
import asyncio


async def fake_llm(prompt: str):
    text = f"你问的是：{prompt}。这是一个流式回答的示例。"
    for ch in text:
        await asyncio.sleep(0.05)       # 模拟模型逐 token 输出
        yield ch
```

`app/main.py`：

```python
import json

from fastapi import FastAPI, Request
from fastapi.responses import StreamingResponse

from app.llm import fake_llm

app = FastAPI()


@app.get("/chat/stream")
async def chat_stream(request: Request, q: str = "你好"):
    async def events():
        try:
            async for ch in fake_llm(q):
                if await request.is_disconnected():
                    break
                payload = json.dumps({"delta": ch}, ensure_ascii=False)
                yield f"data: {payload}\n\n"
            yield "data: [DONE]\n\n"
        except Exception as e:
            payload = json.dumps({"message": str(e)}, ensure_ascii=False)
            yield f"event: error\ndata: {payload}\n\n"

    return StreamingResponse(
        events(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )
```

`tests/test_stream.py`：

```python
from fastapi.testclient import TestClient
from app.main import app


def test_stream_returns_done():
    with TestClient(app) as client:
        with client.stream("GET", "/chat/stream?q=你好") as resp:
            assert resp.status_code == 200
            assert resp.headers["content-type"].startswith("text/event-stream")
            body = "".join(resp.iter_text())

    assert "data: [DONE]" in body
```

启动、请求和测试：

```bash
uv run uvicorn app.main:app --reload
curl -N "http://127.0.0.1:8000/chat/stream?q=你好"
pytest -q
```

### 8.3 案例结果

`curl -N` 在约 2 秒内逐段收到事件：

```text
data: {"delta": "你"}

data: {"delta": "问"}

data: {"delta": "的"}

...

data: {"delta": "。"}

data: [DONE]
```

`pytest -q` 输出 `1 passed`。上线时按第七节确认 Nginx 关闭缓冲、关闭 gzip、代理读超时大于最长生成时间，并将心跳间隔设置为小于代理超时。
