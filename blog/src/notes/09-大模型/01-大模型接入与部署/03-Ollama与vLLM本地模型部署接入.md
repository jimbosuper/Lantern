---
title: "Ollama与vLLM本地模型部署接入"
category: "09-大模型"
---

# Ollama与vLLM本地模型部署接入

> 这篇从本地部署的定位与边界讲起，经过硬件检查与最小验证、Ollama 的 Modelfile 与 REST API、vLLM 的启动参数与显存管理、客户端统一接入、模型格式与显存估算、安全与运维，最后落到排障现场手册和一个在内网 GPU 服务器上部署 vLLM 的完整案例。
>
> 学完能在开发机用 Ollama 拉模型、调参数并走 OpenAI 兼容接口，在内网 GPU 服务器上用 vLLM 起一个带鉴权、可观测、可回滚的多并发服务，并用同一套客户端代码在两者之间切换。

## 一、定位与边界：什么时候把模型搬到本地

![Ollama与vLLM本地模型部署接入技术全景](./assets/03-Ollama与vLLM本地模型部署接入/01-技术全景.svg)

本地部署的核心判断：省下的是“数据交出去”的合规风险和按 token 计费的边际成本，换来的是自己扛 GPU 显存、并发排队、版本升级和 7×24 运维。Ollama 解决“能不能在一台机器上几分钟跑起来”，vLLM 解决“多张卡上高吞吐、可观测、可运营地服务多并发”。

### 1.1 四类本地化驱动与硬前提

| 驱动因素 | 典型场景 | 本地部署的收益 | 硬前提与代价 |
|---|---|---|---|
| 数据不出域 | 内网知识库、合同/工单/病历/代码问答 | 数据、提示词、补全结果都在自己机房 | 模型许可审计、GPU 采购、安全加固 |
| 内网或无外网 | 工厂、政务、金融隔离区 | 断网可用，不受供应商下线影响 | 镜像与模型包离线导入，更新周期变长 |
| 成本 | 日均 token 量大且稳定的抽取、分类、摘要 | 边际成本固定为折旧与电费，可预测 | 利用率低时比云端更贵，需要容量规划 |
| 低延迟与稳定性 | 要求稳定 P95、无限流、固定模型版本 | 可按业务调调度与批处理 | 排队、显存不足、OOM 都要自己处理 |
| 私有或定制模型 | 行业微调模型、合规禁用的开源模型 | 权重完全可控，可配 LoRA 或多模型 | 评测、回滚、监控体系都得自建 |

> 边界：本地部署不是“省钱”的同义词。用量小、波峰大、需要前沿通用能力或快速试错的场景，云端 API 的按量弹性更划算；本地部署只在至少占一条上述约束、且有人能长期维护 GPU 服务时成立。

### 1.2 Ollama 与 vLLM 的分工

| 维度 | Ollama | vLLM |
|---|---|---|
| 定位 | 开发机、单用户、轻量内网工具、离线演示 | 生产多用户推理服务、批量任务、GPU 集群 |
| 推理引擎 | llama.cpp，Apple Silicon 上支持的架构默认走 MLX | PagedAttention + continuous batching，CUDA/ROCm 内核 |
| 模型格式 | GGUF（Modelfile 打包），可从 GGUF 导入 | Hugging Face safetensors，原生支持 AWQ/GPTQ/FP8 权重 |
| 并发模型 | 每模型固定并行槽位，超出排队；非 MLX 引擎默认 1 槽 | 连续批处理，按 token 调度，支持 prefix caching |
| 多卡能力 | 以单机单卡为主，没有生产级 TP/PP 编排 | tensor / pipeline / data parallel，单机多卡到多机多卡 |
| 可观测与鉴权 | 基础日志、`/api/ps`，无内置指标与鉴权 | `/metrics`、`/health`、请求与 KV 指标；仅共享密钥 `--api-key` |
| 结论 | 开发与演示主力，不作为共享生产服务 | 内网生产服务主力，小规模验证可先用 Ollama 过渡 |

### 1.3 与云端 API 的取舍

| 维度 | 云端 API | 本地 Ollama | 本地 vLLM |
|---|---|---|---|
| 能力上限 | 最强模型随取随用 | 本机可跑的 1B–70B 量化模型 | 机房 GPU 能装下的开源模型 |
| 成本结构 | 按 token，波动大，用量越大越贵 | 开发机零增量成本 | GPU 折旧 + 电力 + 运维人力 |
| 弹性 | 分钟级扩容，受供应商配额限制 | 无弹性，排队即变慢 | 副本数受 GPU 数量限制 |
| 数据边界 | 数据出域，需签合规协议 | 本机可控 | 内网可控，可审计 |
| 延迟 | 受公网和供应商负载影响 | 单并发低，并发后排队 | 可压测、可调优，P95 可预期 |

实用规则：**开发和个人工具用 Ollama，内网共享与生产用 vLLM，敏感或有峰值的业务保留云端 API 作为降级路径**。三条路径都走 OpenAI 兼容接口，客户端只改 `base_url`、`api_key`、`model` 三个值。

### 1.4 版本基线

> 版本基线（2026-11）：Ollama 0.40.x（0.40.20，2026-11-28）；vLLM 0.34.0（2026-11-16）；NVIDIA CUDA 13.x（Toolkit 13.5，2026-11-04），vLLM 0.34.0 的 wheel 走 CUDA 13.0 构建；AMD ROCm 10.x（ROCm 10.2，2026-11-18），vLLM 0.34.0 的 wheel 走 ROCm 10.0 构建；OpenAI 兼容接口按 OpenAI API `v1` 契约子集对齐。

| 组件 | 2026-11 稳定基线 | 说明 |
|---|---|---|
| Ollama | 0.40.x（0.40.20） | 0.40 起 Apple Silicon 上支持的架构默认走 MLX；0.40.17 起 `OLLAMA_NUM_PARALLEL` 默认 0（自动）；0.40.14 起 OpenAI 兼容接口未传采样参数时沿用模型自带默认值 |
| vLLM | 0.34.0 | CUDA 13.0 / ROCm 10.0 wheel；extensible KV cache 默认开启，`gpu_memory_utilization` 未设时按 1.0 解析；0.35.0 已在 12 月发布，不在本篇基线 |
| NVIDIA 驱动与 CUDA | 驱动 580.x+；CUDA 13.5 | CUDA 13.0 起最低驱动为 580 系列；驱动决定宿主机能跑多新的运行时，容器只带运行时用户态 |
| AMD ROCm | 10.2（vLLM wheel 为 10.0） | 以 Instinct MI300/MI350 系列为主，消费级 Radeon 支持范围有限 |
| OpenAI 兼容接口 | `/v1/chat/completions`、`/v1/completions`、`/v1/embeddings`、`/v1/models`，非状态化 `/v1/responses` | 两家都是子集实现，`tools`、`response_format`、`logprobs` 等字段支持程度不同 |
| 客户端 | OpenAI Python SDK 3.x、`langchain-openai` 1.x、Spring AI 1.1.x | 只依赖 `base_url` 与 `api_key` |

![版本基线](./assets/03-Ollama与vLLM本地模型部署接入/02-版本基线.svg)
> 边界：OpenAI 兼容不等于行为一致。Ollama 的 `model` 是本地模型名（如 `qwen3:8b`），vLLM 是启动时的 `--served-model-name`；同一个 prompt 在两边的默认 `temperature`、上下文上限、工具调用解析都可能不同，上线前用同一组用例各跑一遍。

## 二、环境与最小验证

这一章只做两件事：确认硬件和驱动可用，让 Ollama 与 vLLM 各跑通一次 `/v1/chat/completions`。

### 2.1 硬件、显存与驱动检查
```bash
# 宿主机执行：NVIDIA GPU、显存、驱动与计算能力
nvidia-smi --query-gpu=index,name,memory.total,memory.used,driver_version,compute_cap --format=csv
# 预期（示例）：
# index, name, memory.total [MiB], memory.used [MiB], driver_version, compute_cap
# 0, NVIDIA L40S, 46068 MiB, 2 MiB, 580.95.05, 8.9
# 1, NVIDIA L40S, 46068 MiB, 2 MiB, 580.95.05, 8.9
# AMD ROCm 机器：rocm-smi --showproductname --showmeminfo vram | head -20；ls -l /dev/kfd /dev/dri/renderD*
# CPU-only 机器：lscpu | grep -E '^(Model name|CPU\(s\))'；free -h | head -2；df -h /data
```
- `memory.used` 要接近 0 才能拿来起服务；显存被桌面、训练或别的推理进程占用时，vLLM 启动阶段就会失败。
- `compute_cap` 决定量化内核：Turing 7.5，Ampere 8.0，Ada 8.9，Hopper 9.0，Blackwell 10.0；FP8 权重与 FP8 KV cache 在 Ada/Hopper 及以上才完整支持。`nvidia-smi` 右上角 `CUDA Version` 是驱动支持的最高运行时版本，CUDA 13.x 需要 580 系列及以上驱动。
- CPU-only 可行性：8B 的 Q4 模型要 6–8 GB 空闲内存，32B 的 Q4 要 24 GB 以上，模型文件还要在磁盘留一份；能跑，但只适合单人开发（原因见 6.3 节）。

### 2.2 Docker 使用 GPU 的前提

NVIDIA 卡在宿主机装好驱动与 NVIDIA Container Toolkit，容器只带运行时用户态：
```bash
# 宿主机执行：安装容器工具链并验证容器能看到 GPU
sudo nvidia-ctk runtime configure --runtime=docker && sudo systemctl restart docker
docker info | grep -i '^Runtimes'     # 预期：Runtimes: nvidia runc
docker run --rm --gpus all nvidia/cuda:13.0.0-base-ubuntu24.04 nvidia-smi | head -5
# 预期（示例，镜像 tag 以 NVIDIA 官方仓库为准）：NVIDIA-SMI 580.95.05 / Driver Version: 580.95.05 / CUDA Version: 13.5
# AMD ROCm 机器改用：--device=/dev/kfd --device=/dev/dri --group-add video --security-opt seccomp=unconfined --cap-add=SYS_PTRACE
```
> 边界：`docker run -p 8000:8000` 会监听 `0.0.0.0` 并绕过宿主机 ufw 的部分规则，等于把没有鉴权的模型服务暴露给整个网络。GPU 服务一律写 `-p 127.0.0.1:8000:8000`，或不映射端口用 host 网络并让服务只监听回环。多卡 vLLM 必须加 `--ipc=host` 或足够大的 `--shm-size`，否则启动时报共享内存不足。

### 2.3 Ollama 安装与最小闭环
```bash
# 宿主机执行：安装、拉取并运行第一个模型
curl -fsSL https://ollama.com/install.sh | sh
ollama --version                 # 预期：ollama version is 0.40.20
systemctl is-active ollama       # 预期：active
ollama pull qwen3:8b             # 预期：pulling manifest ... 100% ... success
ollama run qwen3:8b "用一句话解释什么是 continuous batching"
# 预期（示例）：Continuous batching 是把多个请求的动态批次拼在一起同时推理，以提高 GPU 利用率。
```
再验证 OpenAI 兼容接口。Ollama 的 OpenAI 兼容路径是 `http://<host>:11434/v1`，`api_key` 传任意非空字符串即可，服务端不校验：
```bash
# 宿主机执行：Ollama 的 OpenAI 兼容接口
curl -s http://127.0.0.1:11434/v1/chat/completions -H "Content-Type: application/json" \
  -d '{"model":"qwen3:8b","messages":[{"role":"user","content":"只回答四个字：本地部署成功"}],"temperature":0,"max_tokens":32}' \
  | python3 -m json.tool
# 预期响应（示例，非思考输出）：
# {"id":"chatcmpl-927","object":"chat.completion","model":"qwen3:8b",
#  "choices":[{"index":0,"message":{"role":"assistant","content":"本地部署成功"},"finish_reason":"stop"}],
#  "usage":{"prompt_tokens":24,"completion_tokens":5,"total_tokens":29}}
```
> 边界：Qwen3 这类混合思考模型默认可能先输出思考内容。Ollama 原生接口加 `"think": false` 关闭；OpenAI 兼容接口按模型支持的 `reasoning_effort` 或 `reasoning` 字段控制，取值用 `ollama show <模型>` 查。要可复现就显式传 `temperature`，0.40.14 起不传会使用模型自带默认值。

### 2.4 vLLM 最小启动与验证

生产用固定版本的官方容器镜像；不能装 Docker 的机器用独立虚拟环境：
```bash
# 宿主机执行：启动最小模型并从日志确认就绪
docker pull vllm/vllm-openai:v0.34.0
docker run -d --name vllm-smoke --gpus all --ipc=host -p 127.0.0.1:8000:8000 \
  vllm/vllm-openai:v0.34.0 --model Qwen/Qwen3-0.6B --served-model-name qwen3-0.6b --max-model-len 8192
docker logs -f vllm-smoke | grep -E 'KV cache|concurrency|Uvicorn'
# 预期（示例，首次运行会先从 Hugging Face 下载权重）：
# INFO ... Model loading took 1.15 GiB memory and 2.34 seconds
# INFO ... Available KV cache memory: 39.21 GiB
# INFO ... GPU KV cache size: 432,688 tokens
# INFO ... Maximum concurrency for 8,192 tokens per request: 52.82x
# INFO:     Uvicorn running on http://0.0.0.0:8000 (Press CTRL+C to quit)
# 不用 Docker 时：建 venv 后 uv pip install "vllm==0.34.0" --extra-index-url https://wheels.vllm.ai/0.34.0/cu130 --extra-index-url https://download.pytorch.org/whl/cu130 --index-strategy unsafe-best-match
# 再用 /opt/vllm/bin/vllm --version 验证（预期 0.34.0）；/health、/v1/models 与最小对话如下
curl -fsS http://127.0.0.1:8000/health -o /dev/null -w 'health=%{http_code}\n'    # 预期：health=200
curl -s http://127.0.0.1:8000/v1/models | python3 -m json.tool | head -8
# 预期：{"object":"list","data":[{"id":"qwen3-0.6b","object":"model","owned_by":"vllm","max_model_len":8192}]}
curl -s http://127.0.0.1:8000/v1/chat/completions -H "Content-Type: application/json" \
  -d '{"model":"qwen3-0.6b","messages":[{"role":"user","content":"只回答两个字：通了"}],"temperature":0,"max_tokens":16}' \
  | python3 -m json.tool
# 预期：{"id":"chatcmpl-...","model":"qwen3-0.6b","choices":[{"index":0,"message":{"role":"assistant","content":"通了"},"finish_reason":"stop"}],"usage":{"prompt_tokens":14,"completion_tokens":2,"total_tokens":16}}
```
> 边界：`qwen3-0.6b` 只是冒烟用的玩具模型，验证完立刻 `docker rm -f vllm-smoke`。`/health` 返回 200 只说明引擎就绪，不代表显存够跑生产模型；生产模型的第一道门槛是启动日志里 `Maximum concurrency` 那一行，低于目标并发就先调参，不要等上线才发现。

## 三、Ollama：单机开发与轻量部署

Ollama 把“下载模型、套模板、起 HTTP 服务”压缩成三条命令；边界同样清楚：面向单机与低并发，没有生产级鉴权、限流和指标。

### 3.1 模型命令与存储目录
```bash
# 宿主机执行：日常模型管理
ollama list                       # 已下载模型与大小
ollama pull deepseek-r1:8b        # 再拉一个推理模型做对比
ollama show qwen3:8b              # 架构、参数量、量化、上下文长度、能力标签
ollama ps                         # 当前加载的模型、显存占比与卸载倒计时
ollama stop qwen3:8b              # 立即卸载，释放显存
# 预期（示例）：ollama show qwen3:8b → architecture qwen3，parameters 8.2B，context length 40960，quantization Q4_K_M
# Capabilities：completion、tools、thinking
# 预期（示例）：ollama ps
# NAME        ID             SIZE     PROCESSOR   CONTEXT   UNTIL
# qwen3:8b    8f3c2e1a9b7d   5.2 GB   100% GPU    8192      4 minutes from now
```
模型存储目录由 `OLLAMA_MODELS` 决定：Linux 官方安装脚本以 `ollama` 用户运行 systemd 服务，默认 `/usr/share/ollama/.ollama/models`；手动以当前用户启动时是 `~/.ollama/models`；容器内是 `/root/.ollama/models`。
```text
/usr/share/ollama/.ollama/models
├── blobs/        # 按 sha256 命名的权重、模板、参数文件，多个模型可共享同一 blob
└── manifests/    # 模型名与 tag 到 blob 摘要的索引，如 registry.ollama.ai/library/qwen3/8b
```
迁移到数据盘时先停服务，改 `OLLAMA_MODELS` 后把 `blobs/` 和 `manifests/` 整体拷过去并保持 `ollama:ollama` 属主。模型文件名不带可读模型名，不要手工挑 blob 拷贝；离线导入优先用 6.4 节的办法。

### 3.2 Modelfile 与系统提示词、参数

Modelfile 是从基础模型派生固定配置的标准方式：系统提示词、上下文长度、采样参数都固化成一个带版本 tag 的模型。
```text
# deploy/ollama/Modelfile
FROM qwen3:8b
SYSTEM """
你是内网知识助手。只依据 <context> 中的资料回答；资料里没有的内容直接回答“资料中没有相关内容”。
回答不超过 200 字，步骤类问题用编号列表。
"""
PARAMETER num_ctx 8192        # 上下文窗口；Ollama 默认偏小，按业务显式设定
PARAMETER temperature 0.2     # 抽取/问答用低温，创意写作 0.7+
PARAMETER top_p 0.9
PARAMETER num_predict 512     # 单次最大输出 token，和超时一起兜住长尾
```

| 参数 | 作用 | 常用取值与影响 |
|---|---|---|
| `num_ctx` | 上下文窗口 token 数 | 4096–32768；越大 KV cache 占用越高，显存线性增长 |
| `temperature` / `top_p` | 采样随机性与核采样 | 问答 0–0.3，创意 0.7+；两者一起决定输出稳定性 |
| `num_predict` | 单次最大输出 token | 设为业务上限（如 512），防止长输出拖慢队列 |
| `repeat_penalty` / `num_gpu` | 重复惩罚 / 卸载到 GPU 的层数 | penalty 1.0–1.1；显存不足时 Ollama 会自动部分 offload 到 CPU |

```bash
# 宿主机执行：从 Modelfile 构建带版本号的模型并验证
ollama create kb-assistant:v1 -f deploy/ollama/Modelfile    # 预期末尾：success
ollama run kb-assistant:v1 "报销流程分几步？"
ollama show kb-assistant:v1 --modelfile | head -20          # 检查参数与 SYSTEM 是否写入
```
> 边界：Modelfile 里的 `PARAMETER` 是默认值，请求里的 `options` 可以覆盖它，不要把可被调用方覆盖的参数当安全控制。用本地 GGUF 时写 `FROM ./models/Qwen3-8B-Q4_K_M.gguf`，不要额外写 `TEMPLATE` 覆盖模型自带模板，模板与 tokenizer 不匹配会导致输出乱码或答非所问。

### 3.3 常用 REST API：chat、generate、embed、tags

Ollama 原生接口在 `:11434`，比 OpenAI 兼容层多出 `think`、`keep_alive`、`options` 等字段，适合本机管理、RAG 向量化和调试；已有 OpenAI 代码走 `/v1`。
```bash
# 宿主机执行：Ollama 原生 REST API（chat / generate / embed / tags / ps）
# 1) chat：对话，options 覆盖 Modelfile 参数
curl -s http://127.0.0.1:11434/api/chat -d '{"model":"kb-assistant:v1","messages":[{"role":"user","content":"用一句话说明 RAG 的召回阶段"}],"stream":false,"think":false,"options":{"temperature":0.2,"num_ctx":8192,"num_predict":128}}' | python3 -m json.tool
# 2) generate：单轮原始补全，不套对话模板
curl -s http://127.0.0.1:11434/api/generate -d '{"model":"qwen3:8b","prompt":"用一句话解释什么是 KV cache","stream":false,"think":false}' | python3 -m json.tool
# 3) embed：批量向量化，RAG 入库用（input 可以是字符串或数组）
curl -s http://127.0.0.1:11434/api/embed -d '{"model":"bge-m3","input":["报销流程是什么","差旅住宿标准"]}' | python3 -c "import json,sys; d=json.load(sys.stdin); print(len(d['embeddings']), len(d['embeddings'][0]))"
# 4) tags / ps：模型清单与当前加载状态
curl -s http://127.0.0.1:11434/api/tags | python3 -c "import json,sys; print([m['name'] for m in json.load(sys.stdin)['models']])"
curl -s http://127.0.0.1:11434/api/ps   | python3 -c "import json,sys; print([(m['name'], m['size_vram']) for m in json.load(sys.stdin)['models']])"
# 预期（示例，截取关键字段）：
# /api/chat → {"model":"kb-assistant:v1","message":{"role":"assistant","content":"召回阶段负责从知识库中找出与问题最相关的若干片段。"},"done_reason":"stop","prompt_eval_count":28,"eval_count":22}
# /api/generate → {"model":"qwen3:8b","response":"KV cache 是推理时缓存历史 token 的 Key/Value，避免每生成一个 token 都重算注意力。","done":true,...}
# /api/embed → 2 1024；/api/tags → ['qwen3:8b', 'deepseek-r1:8b', 'kb-assistant:v1', 'bge-m3']
# /api/ps → [('kb-assistant:v1', 5591234560)]   # size_vram 单位字节，全部在显存/统一内存
```
其他接口按需用：`GET /api/version` 查服务版本，`POST /api/show` 看模型元数据与模板来源，`POST /api/embeddings` 是旧的单条向量接口（新代码统一用 `/api/embed`）。`/api/chat` 与 `/api/generate` 默认流式，脚本里要 JSON 结果时显式传 `"stream": false`。

### 3.4 监听、并发、模型加载与卸载

监听地址与并发参数都是**服务进程**的环境变量，shell 里 `export` 对 systemd 服务不生效，必须写进 systemd override 或容器环境变量：
```ini
# /etc/systemd/system/ollama.service.d/override.conf
[Service]
Environment="OLLAMA_HOST=127.0.0.1:11434"        # 0.0.0.0 表示所有网卡，等于无鉴权暴露给整个网络
Environment="OLLAMA_MODELS=/data/ollama/models"
Environment="OLLAMA_KEEP_ALIVE=30m"              # 默认 5m；-1 常驻
Environment="OLLAMA_NUM_PARALLEL=2"              # 每槽位都会复制一份上下文 KV
Environment="OLLAMA_MAX_LOADED_MODELS=1"
Environment="OLLAMA_CONTEXT_LENGTH=8192"
```

```bash
# 宿主机执行：使配置生效并确认
sudo systemctl daemon-reload && sudo systemctl restart ollama
ss -lntp | grep 11434          # 预期：127.0.0.1:11434，而不是 0.0.0.0:11434
sudo journalctl -u ollama -n 40 --no-pager | grep 'server config'   # 核对 OLLAMA_* 实际取值
```

| 环境变量 | 0.40.x 默认值 | 作用 | 调大后的代价 |
|---|---|---|---|
| `OLLAMA_HOST` | `127.0.0.1:11434`（容器内 `0.0.0.0:11434`） | 监听地址与端口 | 暴露面扩大，必须配防火墙或反代 |
| `OLLAMA_KEEP_ALIVE` | `5m` | 空闲多久卸载模型 | 越长显存越长期被占，越短冷启动越多 |
| `OLLAMA_CONTEXT_LENGTH` | `0`（自动，可能降到 4096） | 未指定 `num_ctx` 时的默认上下文 | 显存线性增长 |
| `OLLAMA_NUM_PARALLEL` | `0`（自动；非 MLX 引擎 1） | 每模型并行请求槽位 | KV 成倍占用，单流速度下降 |
| `OLLAMA_MAX_LOADED_MODELS` | `0`（自动，3×GPU 数或 3） | 同时驻留的模型数 | 多模型争抢显存，反复换入换出 |
| `OLLAMA_MAX_QUEUE` | `512` | 忙时排队长度 | 队列满后直接返回 503，长队列掩盖过载 |

并发显存粗算：`模型显存 ≈ 权重 + OLLAMA_NUM_PARALLEL × num_ctx × 每 token KV`。以 `qwen3:8b` 为例，36 层 × 8 个 KV 头 × 128 维 × 2（K/V）× 2 字节 ≈ 144 KiB/token，8192 上下文约 1.13 GiB/槽位；两个槽位 2.26 GiB，再加约 5.2 GB 权重，12 GB 卡可放下，24 GB 卡可放宽到 4 槽。槽位之外的请求排队，超过 `OLLAMA_MAX_QUEUE` 返回 503。
```bash
# 宿主机执行：keep_alive 用法（-1 预加载常驻、10m 改空闲时间、0 本次回答后立即卸载）
curl -s http://127.0.0.1:11434/api/generate -d '{"model":"qwen3:8b","keep_alive":-1}'
curl -s http://127.0.0.1:11434/api/generate -d '{"model":"qwen3:8b","keep_alive":0}'
```
请求级 `keep_alive` 优先于全局 `OLLAMA_KEEP_ALIVE`；`ollama stop <模型>` 立即卸载。显存紧张的开发机设 `OLLAMA_MAX_LOADED_MODELS=1`，避免两个模型互相挤出显存。

> 边界：Ollama 的并发是“固定槽位 + 排队”，几个请求同时生成时每个请求的速度都会下降，P95 随并发上升很快；它不是多用户生产服务。共享测试环境超过 2–4 个并发、或需要鉴权和监控时，直接切 vLLM。

## 四、vLLM：生产高吞吐推理服务

vLLM 的核心是 PagedAttention 管理 KV cache 与 continuous batching 连续拼批：请求按 token 进入调度，长请求不再阻塞短请求，显存按块分配而不是按最大长度预占。生产上要理解四组旋钮：显存与 KV、上下文长度、并发序列数、并行与量化。

### 4.1 安装、容器镜像与启动参数

镜像用固定 tag，上生产前改写到公司私有仓库并记录 digest；`latest` 会让回滚不可控：
```bash
# 部署机执行：拉取并改打私有仓库 tag（build 前在联网机器完成）
docker pull vllm/vllm-openai:v0.34.0
docker tag  vllm/vllm-openai:v0.34.0 harbor.internal/ai/vllm-openai:v0.34.0 && docker push harbor.internal/ai/vllm-openai:v0.34.0
docker inspect --format '{{index .RepoDigests 0}}' harbor.internal/ai/vllm-openai:v0.34.0   # 预期：harbor.internal/...@sha256:...
```
镜像入口就是 `vllm serve`，命令行参数直接跟在镜像后面。ROCm 机器选 release 页面列出的 ROCm 镜像（`vllm/vllm-openai-rocm:<tag>` 或 `rocm/vllm:<tag>`，以当次 release 为准），启动参数按 2.2 节传 `/dev/kfd` 与 `/dev/dri`。一条生产向的启动命令拆开看：
```bash
# deploy/scripts/start-vllm.sh（参数含义见 4.3–4.5 节）
export VLLM_API_KEY="$(cat /run/secrets/vllm_api_key)"   # vLLM 读取该环境变量作为 Bearer 校验值
export HF_HUB_OFFLINE=1                                  # 内网只读本地模型目录，禁止联网探测
vllm serve /models/Qwen3-32B-FP8 \
  --served-model-name qwen3-32b-fp8-r1 --host 127.0.0.1 --port 8000 \
  --tensor-parallel-size 2 --max-model-len 32768 --max-num-seqs 64 --kv-cache-dtype fp8
```

| 参数 | 作用 | 建议 |
|---|---|---|
| `--served-model-name` | 对外模型 ID | 带版本后缀，如 `qwen3-32b-fp8-r1`，客户端只认它 |
| `--tokenizer` | 指定 tokenizer 路径或名称 | 默认与模型目录一致；只有目录缺 tokenizer 或需单独覆盖时才设 |
| `--revision` | Hugging Face 仓库 commit | 在线拉取时固定到具体 commit；本地目录启动不需要 |
| `--trust-remote-code` | 允许执行模型仓库自带 Python 代码 | 仅对需要自定义建模代码的模型开启，固定 revision 并审过代码 |
| `--api-key` / `VLLM_API_KEY` | 共享密钥鉴权 | 至少开这一层，并放在反代后面；请求日志默认关闭，不要加 `--enable-log-requests`（见 7.3 节） |

### 4.2 OpenAI 兼容接口与请求示例

vLLM 暴露 `/v1/chat/completions`、`/v1/completions`、`/v1/embeddings`、`/v1/models` 及模型支持时的 `/v1/responses`；另有 `/tokenize`、`/detokenize` 做 token 计数，`/health` 与 `/metrics` 做运维。请求头带 `Authorization: Bearer <VLLM_API_KEY>`。
```bash
# 宿主机执行：鉴权、模型列表、非流式与流式调用
export VLLM_BASE="http://127.0.0.1:8000/v1"
curl -fsS http://127.0.0.1:8000/health -o /dev/null -w 'health=%{http_code}\n'   # 预期：health=200
curl -s "$VLLM_BASE/models" -H "Authorization: Bearer $VLLM_API_KEY" | python3 -m json.tool | head -8
curl -s "$VLLM_BASE/chat/completions" -H "Authorization: Bearer $VLLM_API_KEY" -H "Content-Type: application/json" \
  -d '{"model":"qwen3-32b-fp8-r1","messages":[{"role":"system","content":"回答不超过 50 字。"},{"role":"user","content":"为什么生产环境要固定模型版本？"}],"temperature":0.2,"max_tokens":128,"stream":false}' \
  | python3 -m json.tool
# 流式：-N 关闭 curl 缓冲，逐行打印 SSE 帧，结尾是 data: [DONE]
curl -N -s "$VLLM_BASE/chat/completions" -H "Authorization: Bearer $VLLM_API_KEY" -H "Content-Type: application/json" \
  -d '{"model":"qwen3-32b-fp8-r1","messages":[{"role":"user","content":"数到五"}],"stream":true}' | head -n 5
```
预期输出（示例）：
```text
health=200
{"object": "list", "data": [{"id": "qwen3-32b-fp8-r1", "object": "model", "owned_by": "vllm", "max_model_len": 32768}]}
{"id": "chatcmpl-8f2c1a...", "object": "chat.completion", "model": "qwen3-32b-fp8-r1",
 "choices": [{"index": 0, "message": {"role": "assistant", "content": "固定模型版本，评测结果、提示词和线上表现才能一一对应。"}, "finish_reason": "stop"}],
 "usage": {"prompt_tokens": 34, "completion_tokens": 26, "total_tokens": 60}}
data: {"id":"chatcmpl-...","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"content":"1"},"finish_reason":null}]}
data: [DONE]
```
- 不传 `Authorization` 返回 401；模型名写成 `Qwen/Qwen3-32B-FP8` 而不是 `qwen3-32b-fp8-r1` 返回 404，错误体里会列出可用模型名；发请求前可用 `/tokenize` 估算 prompt 长度。
- 流式失败时不一定以 `[DONE]` 结束，可能在中间插入一条 `data: {"error": ...}`，客户端要按帧解析错误对象，不能只看 `[DONE]`。

### 4.3 并行参数：tensor-parallel-size 与 pipeline-parallel-size

| 参数 | 切分对象 | 通信特征 | 什么时候用 |
|---|---|---|---|
| `--tensor-parallel-size N` | 每层的注意力头与权重矩阵 | 每层 all-reduce，对带宽敏感 | 单机多卡首选，权重或 KV 单卡放不下时加 TP；总卡数要能被 TP 整除 |
| `--pipeline-parallel-size N` | 按层切成 N 段 | 只在段边界传激活值，带宽要求低 | 跨机或 NVLink 缺失且 TP 不划算时；有流水线气泡，TTFT 变高 |
| `--data-parallel-size N` | 复制 N 份模型 | 无需卡间通信 | 单模型能装下、要线性扩吞吐时，副本间做负载均衡 |

TP 把每层权重和 KV 按头切到各卡，每层都做 all-reduce，适合单机 NVLink/PCIe 内的多卡；PP 把层切成若干段，只在段边界传激活值，适合跨机或 NVLink 缺失，代价是流水线气泡拉高 TTFT。单机 2 卡跑 32B 用 `--tensor-parallel-size 2`；总卡数 = TP × PP（配合 DP 时再乘 DP）。TP 的硬约束是注意力头和 KV 头能被 TP 整除，例如 8 个 KV 头的模型 TP 最多开到 8，超过后会走 KV 头复制，收益递减。

### 4.4 显存与 KV cache：gpu_memory_utilization、max_model_len、max_num_seqs

vLLM 启动时按顺序花显存：加载权重 → profiling 估算激活 → 捕获 CUDA Graph → 剩余显存全部切成 KV cache 块。KV 池决定“同时能装多少 token”，序列超过池容量就排队，池里块不够时请求会被抢占甚至中止。

| 参数 | 管什么 | 0.34.0 的行为与调法 | 风险 |
|---|---|---|---|
| `--gpu-memory-utilization` | 单实例允许占用的显存比例 | extensible KV cache（CUDA/ROCm 默认）开启时未设置按 1.0 解析，KV 按预热后实测空闲显存定容；**独占卡建议不设**，同卡还有别的进程时再设 0.85–0.92 | 在 0.34 上照抄旧文档设 0.90 会把总占用封顶，反而少掉几 GiB KV 池；同卡进程在 vLLM 启动后才分配显存时，extensible 模式看不到，仍会 OOM |
| `--kv-cache-memory-bytes` | 每卡 KV 池字节数 | 显式定容，如 `26G`；设置后忽略 `gpu_memory_utilization` | 设大了启动失败，设小了并发容量不足 |
| `--max-model-len` | 单请求 prompt + 输出总上限 | 不设则取模型 `config.json` 上下文上限；`auto` 自动选能放下的最大值；后缀 `16K`=16384、`16k`=16000 | 模型标称 40K/128K 时直接按上限起，KV 需求翻倍，最常见的启动失败原因 |
| `--max-num-seqs` | 每个调度步最多并行序列数 | 小卡默认偏大，32–64 是常见起点；降低可减激活与 CUDA Graph 开销；`--max-num-batched-tokens` 控制每步 token 数，默认按卡型自动 | 设太小限制吞吐，设太大挤占 KV 与激活显存 |
| `--kv-cache-dtype fp8` | KV cache 存储精度 | FP8 后 KV 占用约为 BF16 的一半 | 精度损失轻微但存在；需 Ada/Hopper 及以上内核支持 |

启动日志会直接给出容量结论，把这几行抄进发版记录（示例值对应本章 9.2 节案例）：
```text
INFO ... Model loading took 15.82 GiB memory and 41.37 seconds
INFO ... Available KV cache memory: 26.41 GiB
INFO ... GPU KV cache size: 432,688 tokens；Maximum concurrency for 32,768 tokens per request: 13.20x
```
读法：32B FP8 权重每卡约 16 GiB，KV 用 FP8 后每 token 每卡 64 KiB（`2 × 32 层 × 8 KV 头 × 128 维 × 1 字节`），26.41 GiB 池约等于 43 万 token；按最坏情况每个请求占满 32K 上下文能同时装 13.2 个，真实业务平均 2K token 时同一池可装 200 多个请求的上下文，所以**容量按真实输入输出长度压测**。若启动报 `To serve at least one request with the model's max seq len (40960) ... larger than the available KV cache memory`，日志会给出当前显存能放下的最大长度，把 `--max-model-len` 调到该值以下或写 `auto`；权重本身放不下时只能换量化精度或加卡。

> 边界：`gpu_memory_utilization` 是单实例上限，不是“留点缓冲更安全”的保险丝。独占卡且使用 0.34 默认 extensible KV 时留空；多实例共享一张卡时，各实例显式比例之和还要给驱动与上下文留余量，且每个实例单独压测。

### 4.5 量化边界：AWQ、GPTQ、FP8

| 方案 | 权重位宽 | 每 1B 参数显存 | 硬件与内核 | 适用与边界 |
|---|---|---|---|---|
| BF16 / FP16 | 16 bit | 约 2 GB | 所有现代 GPU | 精度基线，显存够就优先用 |
| FP8（W8A8） | 8 bit | 约 1 GB | Ada 8.9、Hopper 9.0、Blackwell 10.0 | 精度损失小，原厂 FP8 权重直接可用；Ampere 不支持 FP8；INT8 W8A8 需 Ampere+ 且要预量化权重 |
| AWQ（W4A16） | 4 bit | 约 0.55–0.6 GB | Turing 可跑，Ampere/Ada/Hopper 内核最全 | 显存紧、吞吐优先的常见选择；激活仍为 FP16，量化不减 KV 与激活显存 |
| GPTQ（W4A16） | 4 bit | 约 0.55–0.6 GB | 依赖 group size 与内核 | 老量化模型多为该格式，选有 vLLM 官方支持标识的 checkpoint |
| GGUF（Q4_K_M 等） | 约 4–4.8 bit | 约 0.55–0.7 GB | llama.cpp 原生，vLLM 支持有限 | 留给 Ollama，不要在 vLLM 生产里用 GGUF |

三条边界：量化的收益只在**权重**上，KV cache 与激活不自动减半，长上下文要配合 `--kv-cache-dtype fp8` 和 `--max-model-len`；量化 checkpoint 必须与 vLLM 版本、GPU 架构匹配，启动日志里量化后端命中对应内核才算正常，退回慢路径会显著掉吞吐；换量化版本会改变输出分布，必须用评测集对比精度后再上线。vLLM 不会在启动时在线量化 AWQ/GPTQ，权重本身要是量化格式（FP8 在线量化需另用 `llm-compressor` 等工具生成）。

### 4.6 健康检查与 Prometheus 指标
```bash
# 监控机或宿主机执行：健康检查与关键指标
curl -fsS http://127.0.0.1:8000/health -o /dev/null -w '%{http_code}\n'        # 预期：200
curl -s http://127.0.0.1:8000/metrics | grep -E '^vllm:(num_requests_running|num_requests_waiting|kv_cache_usage_perc)'
# 预期（示例）：
# vllm:num_requests_running{model_name="qwen3-32b-fp8-r1"} 3.0
# vllm:num_requests_waiting{model_name="qwen3-32b-fp8-r1"} 0.0
# vllm:kv_cache_usage_perc{model_name="qwen3-32b-fp8-r1"} 0.18
```
生产最常用的指标族：`vllm:num_requests_running`（正在生成）、`vllm:num_requests_waiting`（排队）、`vllm:kv_cache_usage_perc`（KV 池占用率）、`vllm:time_to_first_token_seconds`、`vllm:time_per_output_token_seconds`、`vllm:e2e_request_latency_seconds` 三组直方图、`vllm:request_success_total`（成功计数）、`vllm:prompt_tokens_total` 与 `vllm:generation_tokens_total`（吞吐）、`vllm:num_preemptions_total`（KV 不足导致抢占）。指标名随版本增删，以当前版本 `/metrics` 实际输出为准再写告警表达式。

`/health` 只说明进程和引擎就绪；判活建议组合“`/health` 返回 200 + 一次最小 chat 成功 + `num_requests_waiting` 未持续增长”。`/metrics` 不走业务反代对外暴露，只允许监控网段抓取。

> 边界：vLLM 默认不记录请求体与输出文本（`--enable-log-requests` 默认 False，DEBUG 才带 prompt），生产保持关闭；为排障临时打开后，排障结束立即关掉并清理日志。`/health` 不会因队列过长返回失败，队列问题只能看 `num_requests_waiting` 和 TTFT 告警。

## 五、客户端接入：一套代码切换本地与云端

接入层只依赖三个环境变量：`LLM_BASE_URL`、`LLM_API_KEY`、`LLM_MODEL`。开发机指向 Ollama，内网生产指向 vLLM 或网关，业务代码不改。

### 5.1 OpenAI SDK：流式、超时与重试
```python
# app/stream_chat.py
import os
from openai import OpenAI

client = OpenAI(
    # Python SDK 的 base_url 要带 /v1：Ollama 用 http://127.0.0.1:11434/v1，vLLM 用 https://llm.internal.example.com/v1
    base_url=os.environ["LLM_BASE_URL"],
    api_key=os.environ.get("LLM_API_KEY", "local-placeholder"),  # Ollama 不校验但 SDK 要求非空；vLLM/网关填真实值
    timeout=120.0,   # 流式下限制连接与两次读取间的等待，持续出 token 不会触发读超时
    max_retries=2,   # 仅对连接失败/408/429/5xx 生效；首个 token 之后不会自动重试
)
stream = client.chat.completions.create(
    model=os.environ["LLM_MODEL"],   # Ollama: kb-assistant:v1   vLLM: qwen3-32b-fp8-r1
    messages=[{"role": "system", "content": "你是内网知识助手，只依据给定资料回答。"},
              {"role": "user", "content": "用三点说明为什么要固定模型版本。"}],
    temperature=0.2, max_tokens=512, stream=True,   # 显式传采样参数与输出上限，不依赖服务端默认值
    stream_options={"include_usage": True},         # 末帧带 usage，便于统计输入/输出 token
)
usage = None
for chunk in stream:
    usage = chunk.usage or usage
    if chunk.choices and chunk.choices[0].delta.content:
        print(chunk.choices[0].delta.content, end="", flush=True)
print(f"\n[usage] prompt={usage.prompt_tokens} completion={usage.completion_tokens}")
# 预期输出（示例）：三点“固定模型版本”的理由 + [usage] prompt=52 completion=68
```
### 5.2 LangChain 接入
```python
# app/langchain_chat.py
import os
from langchain_openai import ChatOpenAI
from langchain_core.messages import HumanMessage, SystemMessage

llm = ChatOpenAI(
    base_url=os.environ["LLM_BASE_URL"],               # 同样带 /v1
    api_key=os.environ.get("LLM_API_KEY", "local-placeholder"),
    model=os.environ["LLM_MODEL"], temperature=0.2, max_tokens=512,
    timeout=120, max_retries=2, streaming=True,
)
for chunk in llm.stream([SystemMessage("回答简洁，只列要点。"), HumanMessage("列出三条 vLLM 排障要点。")]):
    print(chunk.content, end="", flush=True)
# 预期输出（示例）：三条要点（KV 容量、/v1 与模型名、num_requests_waiting 与 TTFT）
```
### 5.3 Spring AI 接入

Spring AI 的 OpenAI starter 既能直连 Ollama 的 `/v1`，也能连 vLLM；要使用 Ollama 原生能力（`think`、`keep_alive`）时改用专用 starter `spring-ai-starter-model-ollama`，配置换成 `spring.ai.ollama.base-url` 与 `spring.ai.ollama.chat.options.model`。
```yaml
# src/main/resources/application.yml
spring:
  ai:
    openai:
      # 关键差异：Spring AI 的 base-url 填服务根地址，不带 /v1，由框架拼 /v1/chat/completions
      base-url: ${LLM_ROOT_URL:http://127.0.0.1:11434}
      api-key: ${LLM_API_KEY:local-placeholder}
      chat:
        options:
          model: ${LLM_MODEL:kb-assistant:v1}   # 生产改为 qwen3-32b-fp8-r1
          temperature: 0.2
          max-tokens: 512
```

```java
// src/main/java/com/example/llm/ChatController.java（流式透传片段）
@GetMapping(value = "/api/chat/stream", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
Flux<String> chat(@RequestParam String q) {
    return chatClient.prompt().user(q).stream().content()
            .timeout(Duration.ofSeconds(120));   // 总时长兜底；客户端断开时取消上游请求
}
```
> 边界：OpenAI Python SDK、LangChain 的 `base_url` 带 `/v1`，Spring AI 的 `spring.ai.openai.base-url` 不带 `/v1`。两者混用最常见的症状是 404；先在服务器上用 curl 验证完整的 `.../v1/chat/completions` 可通，再决定各框架填到哪一层。

### 5.4 API Key 占位与鉴权边界

| 部署形态 | 客户端 `api_key` | 服务端是否校验 | 必须补的控制 |
|---|---|---|---|
| 本机 Ollama | 任意非空字符串，如 `local-placeholder` | 不校验 | 只监听 `127.0.0.1`，不映射公网端口 |
| 内网共享 Ollama | 任意非空字符串 | 不校验 | 防火墙 + 反代鉴权；没有 RBAC，不建议多人共享 |
| 直连 vLLM | `VLLM_API_KEY` 的值 | 校验 `Authorization: Bearer` | 共享密钥无用户级权限与配额，只放内网或回环，前置网关 |
| 网关后的 vLLM（推荐） | 网关签发的应用/用户 Token | 网关校验并审计、限流 | 网关到 vLLM 用另一把内部 key；TLS 终止在网关 |

API Key 不进前端、不进 Git、不进日志，放环境变量或密钥管理服务。Ollama 的 `api_key` 只是让 OpenAI SDK 不报“缺少 key”，不是安全控制；vLLM 的 `--api-key` 只解决“谁能调用”，不解决按用户计量、吊销和审计。

### 5.5 超时预算、并发控制与压测

超时按链路从外到内递减配置：客户端连接 3–5s、网关 `proxy_read_timeout` 300s、业务总超时（如 180s）、`max_tokens` 限制单请求最长生成时间。重试只对 429/5xx/连接错误做，指数退避加抖动、最多 2 次；400/401/403/404 重试不会成功，还会放大故障；流式一旦收到首个 token，中途失败只能记录并提示重试，不能把半截内容当完整答案。

并发控制两条线：客户端按服务容量设信号量或连接池上限（如 32），多出的请求快速失败或走降级队列，而不是全压给 vLLM 把 TTFT 拖到几十秒；容量本身用 vLLM 自带压测工具测，固定输入输出长度和请求速率，看分位数而不是只看平均值：
```bash
# 压测机执行：open-loop 固定 4 req/s，最多 32 并发，200 个请求
OPENAI_API_KEY="$VLLM_API_KEY" vllm bench serve --backend openai-chat \
  --base-url http://10.20.30.15:8000/v1 --model qwen3-32b-fp8-r1 \
  --dataset-name random --random-input-len 1024 --random-output-len 256 \
  --num-prompts 200 --request-rate 4 --max-concurrency 32 \
  --percentile-metrics ttft,tpot,itl,e2el --metric-percentiles 50,95,99
# 预期输出（示例，完整解读见第九章）：
# Successful requests: 200；Request throughput (req/s): 3.61；Output token throughput (tok/s): 923.70
# Mean TTFT (ms): 385.20 / P95 TTFT (ms): 1260.40；Mean TPOT (ms): 21.30 / P95 TPOT (ms): 31.80
```
> 边界：`vllm bench serve` 默认只统计成功响应，客户端超时被中断的请求不会都体现在分位数里，要同时看 `Successful requests` 是否等于 `--num-prompts`、服务端 `vllm:request_success_total` 与 5xx 计数。压测别打到生产入口反代上，用内网直连或独立的压测网关。

## 六、模型格式、显存估算与离线分发

### 6.1 GGUF 与 safetensors 的格式边界

| 格式 | 组成 | 主要使用者 | 量化方式 | 边界 |
|---|---|---|---|---|
| GGUF | 单文件或分片，含元数据、tokenizer、张量 | Ollama、llama.cpp、LM Studio | 文件内置 Q4_K_M、Q5_K_M、Q8_0、F16 | CPU 与 Apple Silicon 友好；vLLM 支持有限，不作为生产格式；系统提示词靠 Modelfile |
| safetensors | 分片权重 `model-00001-of-0000N.safetensors` + `config.json` + tokenizer 文件 + `generation_config.json` | vLLM、Transformers、SGLang | 原厂 FP8、AWQ/GPTQ checkpoint 本身也是 safetensors | GPU 推理生产格式，不执行 pickle；`trust_remote_code` 仍需谨慎 |
| MLX | Apple MLX 权重与配置 | Ollama 0.40 在 Apple Silicon 上的默认运行时（支持的架构） | MLX 量化 | 只在 Mac 本地开发出现，不进 GPU 服务器 |

选型结论：**Ollama 用 GGUF，vLLM 用 safetensors**。同一个模型的两个格式版本评估分可能不同，对比时固定同一个格式与量化等级。

### 6.2 参数量、量化与显存粗算
```text
权重显存 ≈ 参数量(B) × 每参数字节数
  BF16/FP16 = 2.0    FP8/INT8 = 1.0    AWQ/GPTQ/Q4_K_M ≈ 0.55–0.65（含 scale/zero，按 0.6 估）
KV cache/token = 2(K/V) × 层数 × KV头数 × head_dim × KV字节数（BF16 为 2，FP8 为 1）
总显存 ≈ 权重 + KV池 + 激活/CUDA Graph/框架开销（约 1–3 GB，视 batch）+ 余量；全模型 KV 按 TP 均摊到各卡
```
从 `config.json` 读真实参数算 KV，不要背规格表：
```bash
# 宿主机执行：读取层数、KV 头数、head_dim
python3 -c "import json; c=json.load(open('/models/Qwen3-32B/config.json')); print(c['num_hidden_layers'], c['num_key_value_heads'], c.get('head_dim', c['hidden_size']//c['num_attention_heads']))"
# 预期：64 8 128
```

| 模型 | 精度 | 权重显存 | 每 token KV（整模型） | 32K 单序列 KV | 典型卡与备注 |
|---|---|---|---|---|---|
| 8B | BF16 | 约 16 GB | 144 KiB（FP8 72 KiB） | 约 4.5 GiB | 24 GB 可起，注意 KV 挤占并发 |
| 8B | AWQ/GPTQ W4 | 约 5 GB | 同上 | 约 4.5 GiB | 16 GB 开发可用；Ollama `qwen3:8b` Q4 约 5.2 GB |
| 32B | BF16 | 约 64 GB | 256 KiB（FP8 128 KiB） | 约 8 GiB | 2×80 GB；单卡 80 GB 可起但 KV 少 |
| 32B | FP8 | 约 32 GB | 同上 | 约 8 GiB（FP8 KV 4 GiB） | 2×48 GB、TP=2；第九章案例 |
| 32B | AWQ W4 | 约 19 GB | 同上 | 约 8 GiB（FP8 KV 4 GiB） | 单卡 48 GB 可起，并发看 KV 池 |
| 70B | AWQ W4 | 约 40 GB | 按 `config.json` 实算 | 视 GQA 配置 | 1×80 GB 紧张，建议 2×80 GB 或 TP=4×48 GB |

结构化估算要按模型架构修正：分组查询注意力（GQA）把 KV 头从 64 降到 8，KV cache 直接省 8 倍；DeepSeek 系列使用 MLA 把 KV 压缩成低秩潜向量，KV 远小于同规模 GQA 模型；MoE 模型权重显存按总参数量算，算力按每 token 激活的参数量估。拿不准时以 vLLM 启动日志实测的 `GPU KV cache size` 与 `Maximum concurrency` 为准。

### 6.3 CPU 推理的边界

单流解码每生成一个 token 都要把全部权重从内存读一遍，CPU 推理的瓶颈是内存带宽而不是算力。DDR5 双通道理论带宽约 90 GB/s，有效约 60–70 GB/s，一个 5 GB 的 8B Q4 模型单流上限约十几 token/s，实测通常 5–10 token/s；GPU 的 HBM 带宽是几 TB/s，还能靠连续批处理把带宽摊给几十个请求。CPU-only 适合 CI 冒烟、0.5B–1.7B 小模型、断网单机助手；不适合多用户共享，vLLM 的 CPU 后端也只用于特定场景，不替代 GPU 生产部署。

### 6.4 下载源、私有仓库与离线导入

内网隔离环境的标准流程：**外网构建机按 commit 下载 → 生成 sha256 清单 → 介质摆渡 → 内网校验落盘 → 离线启动**。下载前确认目标盘剩余空间不少于权重体积的 1.5 倍（下载缓存、解包与滚动升级各占一份）。
```bash
# 外网构建机执行：下载模型并固定 revision（模型 ID 以 Hugging Face 页面为准）
python3 -m pip install -U "huggingface_hub[cli]"
hf download Qwen/Qwen3-32B-FP8 --revision <commit-sha> --local-dir /data/models/Qwen3-32B-FP8
# 无法直连 Hugging Face 时，改用公司许可的镜像端点（export HF_ENDPOINT=https://hf-mirror.example.com），或从 ModelScope 下载同名模型：
# modelscope download --model Qwen/Qwen3-32B-FP8 --local_dir /data/models/Qwen3-32B-FP8
cd /data/models && tar -cf qwen3-32b-fp8.tar Qwen3-32B-FP8
sha256sum qwen3-32b-fp8.tar > qwen3-32b-fp8.tar.sha256 && cat qwen3-32b-fp8.tar.sha256   # 预期：<64 位十六进制>  qwen3-32b-fp8.tar

# 内网 GPU 服务器执行：校验、解包、离线启动
sha256sum -c qwen3-32b-fp8.tar.sha256        # 预期：qwen3-32b-fp8.tar: OK
tar -xf qwen3-32b-fp8.tar -C /data/models/
ls /data/models/Qwen3-32B-FP8 | head -5      # 预期含 config.json、tokenizer.json、model-00001-of-0000N.safetensors
export HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1
vllm serve /data/models/Qwen3-32B-FP8 --served-model-name qwen3-32b-fp8-r1 --max-model-len 32768
```
- **镜像**：外网或构建区 `docker pull` 固定 tag → `docker save` 打包或推 Harbor → 内网 `docker load` 或直接拉私有仓库；生产引用 digest 而不是 tag；镜像用 cosign 签名，部署前验签。
- **模型仓库**：多台 GPU 服务器共享模型时，把模型目录放内网 MinIO/NFS 并保留 `.sha256` 清单，vLLM 只读挂载 `/data/models:/models:ro`。
- **Ollama 离线**：外网机器 `ollama pull` 后停服务，把 `OLLAMA_MODELS` 目录下的 `blobs/` 与 `manifests/` 整体拷到内网同路径；或只带 GGUF 文件，用 `FROM ./xxx.gguf` 的 Modelfile 执行 `ollama create`。
- **许可证**：Qwen、DeepSeek、Llama 等各有自己的模型许可与商用条款，镜像与权重进内网前由合规确认，不要把“开源权重”当成无条件可商用。

> 边界：固定 `--revision` 和 sha256 只保证拿到的是同一份文件，不保证与模型卡描述一致；上线前用内网评测集跑一次精度与安全基线，把分数写进发版清单。

## 七、安全与运维

### 7.1 不裸奔：监听地址、端口与网络隔离

Ollama 没有鉴权，vLLM 只有共享密钥，两者都常被配成监听 `0.0.0.0`。第一道防线永远是网络：
```bash
# GPU 服务器执行：确认只有回环或内网地址在监听
ss -lntp | grep -E ':(8000|11434)\b'    # 预期：127.0.0.1:8000、127.0.0.1:11434，不能是 0.0.0.0 或公网 IP
sudo ufw status verbose                  # 预期：8000/11434 没有 Anywhere 放行规则
```
- vLLM `--host 127.0.0.1`，同机 Nginx 反代到 `127.0.0.1:8000`；多机部署时监听内网网卡地址，安全组只放行网关与监控网段。
- 容器端口写 `-p 127.0.0.1:8000:8000`；不要只靠 ufw 拦 `-p 8000:8000`，Docker 的转发规则会绕过部分主机防火墙策略。
- 服务器不绑公网 IP，运维走堡垒机或 VPN；模型权重目录与 `/metrics` 只对内部网段可见。开发机把 Ollama 给同组访问时用 `OLLAMA_HOST=<内网IP>:11434` 加防火墙白名单，仍只作过渡。

### 7.2 反向代理：TLS、鉴权、限流与 SSE

vLLM 前置 Nginx 负责 TLS 终止、Token 鉴权、限流，以及流式响应必须的关缓冲：
```nginx
# /etc/nginx/conf.d/llm.conf
limit_req_zone $binary_remote_addr zone=llm_ip:10m rate=5r/s;
server {
    listen 443 ssl;
    server_name llm.internal.example.com;
    ssl_certificate     /etc/nginx/tls/llm.crt;       # 内部 CA 签发，定期轮换
    ssl_certificate_key /etc/nginx/tls/llm.key;
    ssl_protocols TLSv1.2 TLSv1.3;
    # 鉴权子请求：内部鉴权服务校验 Bearer/JWT 与租户配额，200 放行，401/403 拒绝
    location = /_auth {
        internal;
        proxy_pass http://127.0.0.1:9000/auth;
        proxy_pass_request_body off;
        proxy_set_header Content-Length "";
        proxy_set_header X-Original-URI $request_uri;
    }
    location /v1/ {
        auth_request /_auth;
        limit_req zone=llm_ip burst=10 nodelay;
        proxy_pass http://127.0.0.1:8000;             # vLLM 只监听回环，外部只能经过这里
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header Connection "";
        proxy_buffering off;                           # SSE 必须关缓冲，否则整段攒完才下发
        proxy_cache off;
        proxy_read_timeout 300s;                        # 覆盖排队与长输出
    }
}
```

```bash
# 宿主机执行：校验配置并重载；无 Token 访问预期返回 401
sudo nginx -t && sudo systemctl reload nginx
curl -s -o /dev/null -w '%{http_code}\n' https://llm.internal.example.com/v1/models
```
鉴权服务可换成已有 API 网关或 OIDC 代理，只要返回 200/401/403 即可；网关到 vLLM 用另一把内部 `VLLM_API_KEY`，用户 Token 不直接传给 vLLM。限流按应用或用户维度在鉴权服务里做细（RPM/TPM/日配额），Nginx 的 `limit_req` 是兜底。

### 7.3 日志脱敏、版本固定与回滚

- **日志脱敏**：vLLM 默认不记录请求与输出，保持 `--enable-log-requests` 关闭；Nginx 访问日志只记状态码、耗时、字节数，不记请求体；应用日志记 `request_id`、模型名、输入/输出 token 数、TTFT、状态码与错误类型，不记 `messages` 原文；OpenTelemetry span 属性同样不放 prompt 和用户输入。
- **模型版本固定**：在线下载固定 `--revision <commit>`，本地目录记录 sha256 清单；对外模型名带版本后缀 `qwen3-32b-fp8-r1`；镜像用 `v0.34.0` 或 digest，不用 `latest`。
- **发版清单**：每次上线记录镜像 digest、模型 sha256、启动参数全文、KV 日志三行、评测集通过率、压测 P95，放在仓库 `releases/` 下，回滚时按清单复现。
- **蓝绿切换与回滚**：新版本在 8001 端口起独立实例 → `/health` + 最小 chat + 评测集 + 压测通过 → 改 Nginx 的 `proxy_pass` 到 8001 并 reload → 旧实例保留 24–48 小时再停；回滚就是把 `proxy_pass` 改回 8000 并 reload。Ollama 侧保留上一个自定义模型 tag（如 `kb-assistant:v1`），`ollama rm` 只在切换稳定后执行。

### 7.4 监控指标与告警

| 层 | 指标 | 来源 | 告警阈值与动作（示例） |
|---|---|---|---|
| 延迟 | TTFT P95/P99、TPOT、端到端延迟 | vLLM `/metrics` 直方图 | TTFT P95 超过 SLO 2 倍持续 5 分钟 → 查排队与 KV |
| 队列 | `vllm:num_requests_waiting` | `/metrics` | 持续 > 0 超过 2 分钟 → 到容量上限，扩副本或限流 |
| 吞吐 | `vllm:request_success_total`、token 计数 | `/metrics` | 成功率 < 99.5% 或吞吐突降 → 查错误与抢占 |
| 显存 | `vllm:kv_cache_usage_perc`、`num_preemptions_total` | `/metrics` | KV 占用 > 0.85 持续 5 分钟或出现抢占 → 降 `max-model-len`/加卡 |
| GPU 与进程 | 利用率、显存、温度、ECC、Xid；重启次数、OOMKilled | DCGM Exporter（:9400）/ `nvidia-smi` / Docker | 0.34 extensible KV 占满显存属正常形态；告警看 OOM、Xid、温度降频与同卡其他进程，看 `docker inspect` 与 `dmesg` |
| Ollama | 反代日志 P95/5xx、`ollama ps` | Nginx 日志、命令巡检 | 单模型并发 > 4 或 P95 超 SLO → 迁 vLLM |

```yaml
# prometheus/prometheus.yml（片段）
scrape_configs:
  - job_name: vllm
    metrics_path: /metrics
    scrape_interval: 15s
    static_configs:
      - targets: ["10.20.30.15:8000"]    # 只允许监控网段访问，不经业务反代暴露；DCGM 同理抓 :9400
```
> 边界：告警只能发现“已经慢了或快挂了”，发现不了“答得不对”。模型或量化版本变更必须走评测集回归；GPU 的 Xid、ECC 增长、OOM 记录要接入值班通知，不要只依赖应用层 5xx。

## 八、排障现场手册

这章按现象给出最可能原因和第一条命令，救火时直接查表，再按 8.2 的顺序缩小范围。

### 8.1 现象速查表

| 现象 | 最可能原因 | 第一条检查 |
|---|---|---|
| 启动报 `larger than the available KV cache memory` 或 `No available memory for the cache blocks` | `max-model-len` 超过剩余显存能容纳的上下文 | 看启动日志给出的最大可容纳长度；`nvidia-smi` 看剩余显存；降 `--max-model-len` 或写 `auto` |
| 启动或运行中 `CUDA out of memory` | 权重放不下；KV/并发打满；同卡有别的进程 | `nvidia-smi --query-gpu=memory.total,memory.used --format=csv`；`curl -s /metrics \| grep -E 'waiting\|kv_cache_usage_perc'` |
| 权重加载阶段报模型需要 X GiB 但只有 Y GiB | 单卡显存小于权重体积 | `nvidia-smi`；换 AWQ/FP8 或加 `--tensor-parallel-size` |
| 启动报 `Address already in use` | 旧实例未退出或端口被占 | `ss -lntp \| grep -E ':(8000\|11434)'`；`docker ps --filter name=vllm` |
| 模型下载超时、401/403、校验失败 | 网络不通、gated 模型未登录、磁盘满、镜像不可信 | `df -h /data`；`hf auth whoami`；`hf download ... --revision ...` 看原始报错 |
| 报 `CUDA driver version is insufficient for CUDA runtime version` 或 `no kernel image is available` | 宿主驱动低于 CUDA 13 要求（580+），或 GPU 架构不支持该内核（如 Ampere 跑 FP8） | `nvidia-smi` 看驱动与 `CUDA Version`；对照镜像构建的 CUDA 版本，升驱动或换兼容镜像/量化格式 |
| 容器里 `No CUDA GPUs are available`、vLLM 走 CPU | 容器未挂 GPU，或未装 NVIDIA Container Toolkit | `docker run --rm --gpus all nvidia/cuda:13.0.0-base-ubuntu24.04 nvidia-smi`；`docker info \| grep -i runtime` |
| OpenAI 客户端返回 404 | `base_url` 少了或多了一层 `/v1`（Spring AI 相反），或模型名不在列表里 | `curl -s $BASE_URL/v1/models -H "Authorization: Bearer $KEY"`；核对 `--served-model-name` |
| 返回 401/403 | Key 未带、值不一致、反代鉴权拒绝 | `curl -i` 看响应体与 `WWW-Authenticate`；对齐 `VLLM_API_KEY`、客户端 key 与网关 Token |
| 返回 400 Bad Request | 请求字段不被支持（`tools`/`response_format` 等）、`max_tokens` 超上下文、messages 格式错 | 读 `error.message` 原文；去掉高级字段用最小请求复测 |
| 并发升高后超时、P95 飙升 | 请求在排队、KV 打满、`max-num-seqs` 太小、客户端或网关超时太短 | `curl -s /metrics \| grep num_requests_waiting`；`vllm bench serve` 复现；查 Nginx `proxy_read_timeout` |
| 输出乱码、重复、答非所问或被截断 | 截断看 `finish_reason=length`；乱码多为 tokenizer/聊天模板不匹配或上下文被截断 | `curl -s ... \| python3 -m json.tool` 看 `finish_reason`；核对 `--tokenizer` 与模型同源；Ollama 查 `num_ctx` 是否过小 |
| Ollama 回答很慢，`ollama ps` 显示 CPU 占比高 | 显存不足自动 offload 到 CPU，或驱动未识别 GPU | `ollama ps` 看 PROCESSOR 列；`journalctl -u ollama \| grep -iE 'gpu\|vram\|library'` |
| 流式响应卡住或一次性才返回 | 反代开了缓冲或超时截断，客户端未用流式 | `curl -N -s ... -d '{...,"stream":true}' \| head` 看是否逐帧；Nginx `proxy_buffering off` |
| Ollama 返回 503 | 并发槽位与队列满（`OLLAMA_MAX_QUEUE`） | `ollama ps`；`journalctl -u ollama -n 50`；降并发或按显存重算 `OLLAMA_NUM_PARALLEL` |

### 8.2 排障顺序
![排障顺序](./assets/03-Ollama与vLLM本地模型部署接入/03-排障顺序.svg)
### 8.3 典型故障与处理

启动时 KV 不足：读启动日志的估算值，把 `--max-model-len` 调到日志给出的估算长度以下或写 `auto`；仍紧张再降 `--max-num-seqs`、加 `--kv-cache-dtype fp8`，最后才考虑加卡。不要先调高 `--gpu-memory-utilization`，0.34 默认已按空闲显存定容。
```bash
# 宿主机执行：看启动估算
docker logs vllm-qwen3-32b 2>&1 | grep -E 'KV cache|max seq len|concurrency' | tail -6
# 预期（示例）：ValueError: To serve at least one request with the model's max seq len (40960) ...
#               ... is larger than the available KV cache memory ... estimated maximum model length is 28672

# 故意传超大 max_tokens 观察 400 错误体（404 通常是模型名不在 /v1/models 里）
curl -i -s http://127.0.0.1:8000/v1/chat/completions -H "Authorization: Bearer $VLLM_API_KEY" -H "Content-Type: application/json" \
  -d '{"model":"qwen3-32b-fp8-r1","messages":[{"role":"user","content":"hi"}],"max_tokens":999999}' | head -12
# 预期（示例）：HTTP/1.1 400 Bad Request
# {"error":{"message":"max_tokens is too large: 999999. This model's maximum context length is 32768 tokens ..."}}
```
400 的错误体写明哪个字段越界或不支持；404 的错误体通常是 `The model 'xxx' does not exist`，对照 `/v1/models` 返回的 `id`；401 先看请求有没有带 `Authorization: Bearer`，再看反代是否把鉴权头吞掉。

容器看不到 GPU：按层查——宿主机 `nvidia-smi -L` 能看到卡；`docker info | grep -i '^Runtimes'` 含 `nvidia`；`docker run --rm --gpus all nvidia/cuda:13.0.0-base-ubuntu24.04 nvidia-smi -L` 在容器里能看到卡；<span v-pre>`docker inspect vllm-qwen3-32b --format '{{json .HostConfig.DeviceRequests}}'`</span> 确认实例挂了卡。三层依次成立才有“容器里的 GPU”；`--gpus all` 缺失或装了 toolkit 没跑 `nvidia-ctk runtime configure` 时，vLLM 会退到 CPU 或直接报没有可用 GPU。ROCm 容器检查 `/dev/kfd`、`/dev/dri` 与 `--group-add video` 是否传全。

> 边界：OOM 和并发超时本质是容量问题，不是靠调大超时能修好的 bug。先把启动日志、`/metrics`、`nvidia-smi` 三份证据拿齐，再决定调参数、加副本还是换量化模型；三次调整仍不达标就停下汇报容量缺口。

## 九、最佳实践案例：内网 GPU 服务器部署 vLLM

![Ollama与vLLM本地模型部署接入案例执行流程](./assets/03-Ollama与vLLM本地模型部署接入/04-案例执行流程.svg)

### 9.1 案例背景

某制造企业的内部知识库与工单摘要需求：研发和客服共约 300 人使用，工作时段峰值约 30 个并发会话，单请求输入 1–4K token、输出 200–500 token。数据不能出内网，模型许可证已由合规审核。SLO：TTFT P95 ≤ 2s，单用户输出速度 ≥ 25 tok/s（TPOT ≤ 40ms），5xx 比例为 0。

现有硬件：一台内网 GPU 服务器，2× NVIDIA L40S 48 GB（PCIe，无 NVLink）、512 GB 内存、Ubuntu 24.04、驱动 580.x。选定 Qwen3-32B 的 FP8 版本，部署在 vLLM 0.34.0 容器中，前置 Nginx 做 TLS 与鉴权；研发本地开发统一用 Ollama 0.40.x 的 `qwen3:8b` 和同一份 Modelfile。

### 9.2 案例实操

第一步，确认硬件与显存空闲：
```bash
# GPU 服务器执行
nvidia-smi --query-gpu=index,name,memory.total,memory.used,driver_version,compute_cap --format=csv
# 预期（示例）：两张 L40S 各 46068 MiB、已用 2 MiB、驱动 580.95.05、compute_cap 8.9
docker info | grep -i '^Runtimes'        # 预期：Runtimes: nvidia runc
```
第二步，在外网构建机按 commit 下载 `Qwen/Qwen3-32B-FP8`，打包并计算 sha256，摆渡到内网 `/data/models/` 后按 6.4 节校验解包；把 `vllm/vllm-openai:v0.34.0` 推到私有仓库 `harbor.internal/ai/vllm-openai:v0.34.0`。

第三步，写 Compose 与密钥文件：
```yaml
# deploy/compose.yml
services:
  vllm:
    image: harbor.internal/ai/vllm-openai:v0.34.0    # 固定 tag，发版清单另记 digest
    container_name: vllm-qwen3-32b
    restart: unless-stopped
    command:
      - --model=/models/Qwen3-32B-FP8
      - --served-model-name=qwen3-32b-fp8-r1
      - --host=0.0.0.0
      - --port=8000
      - --tensor-parallel-size=2
      - --max-model-len=32768
      - --max-num-seqs=64
      - --kv-cache-dtype=fp8       # 独占卡不设 --gpu-memory-utilization：0.34 默认按实测空闲显存定容
    env_file: [.env]               # VLLM_API_KEY=...，不入 Git，权限 600
    ports: ["127.0.0.1:8000:8000"] # 只绑回环，外部只能经 Nginx
    ipc: host                      # TP=2 依赖共享内存
    gpus: all
    volumes: ["/data/models:/models:ro"]
    healthcheck:
      test: ["CMD-SHELL", "python3 -c \"import urllib.request as u; u.urlopen('http://127.0.0.1:8000/health', timeout=3)\""]
      interval: 15s
      timeout: 5s
      retries: 5
      start_period: 300s           # 32B 权重加载与编译需要数分钟
```
第四步，启动并从日志确认 KV 容量：
```bash
# GPU 服务器执行
docker compose -f deploy/compose.yml up -d
docker logs -f vllm-qwen3-32b 2>&1 | grep -E 'Model loading|KV cache|concurrency|Uvicorn' | head -12
# 预期（示例）：
# INFO ... Model loading took 15.82 GiB memory and 41.37 seconds
# INFO ... Available KV cache memory: 26.41 GiB；GPU KV cache size: 432,688 tokens
# INFO ... Maximum concurrency for 32,768 tokens per request: 13.20x
# INFO:     Uvicorn running on http://0.0.0.0:8000 (Press CTRL+C to quit)
```
第五步，配好 7.2 节的 Nginx 与鉴权服务并重载 `nginx`，走网关验证 `curl` 与 Python 流式：
```bash
# 运维机执行：经网关的最小调用（LLM_GATEWAY_TOKEN 由鉴权服务签发）
curl -s https://llm.internal.example.com/v1/models -H "Authorization: Bearer $LLM_GATEWAY_TOKEN" | python3 -m json.tool | head -10
# 预期：data[0].id == "qwen3-32b-fp8-r1"，data[0].max_model_len == 32768
export LLM_BASE_URL=https://llm.internal.example.com/v1 LLM_API_KEY="$LLM_GATEWAY_TOKEN" LLM_MODEL=qwen3-32b-fp8-r1
python app/stream_chat.py          # 5.1 节脚本，预期流式输出三点理由并打印 [usage]
```
第六步，用同一套客户端在开发机切到 Ollama 验证开发环境：
```bash
# 开发机执行（macOS 或 Linux 工作站）
ollama pull qwen3:8b && ollama create kb-assistant:v1 -f deploy/ollama/Modelfile
export LLM_BASE_URL=http://127.0.0.1:11434/v1 LLM_API_KEY=local-placeholder LLM_MODEL=kb-assistant:v1
python app/stream_chat.py          # 业务代码零改动，只换三个环境变量
```
第七步，压测找容量上限。先在目标速率 4 req/s 下测一轮，再翻倍到 8 req/s 确认拐点：
```bash
# 压测机执行（与 GPU 服务器同内网，直连 8000 端口；命令同 5.5 节）
OPENAI_API_KEY="$VLLM_API_KEY" vllm bench serve --backend openai-chat \
  --base-url http://10.20.30.15:8000/v1 --model qwen3-32b-fp8-r1 \
  --dataset-name random --random-input-len 1024 --random-output-len 256 \
  --num-prompts 200 --request-rate 4 --max-concurrency 32 \
  --percentile-metrics ttft,tpot,itl,e2el --metric-percentiles 50,95,99
# 第二轮把 --request-rate 改为 8、--num-prompts 改为 400 再跑
# 压测期间在 GPU 服务器并行采样（观察排队、KV 占用与显存）：
# watch -n 2 "curl -s http://127.0.0.1:8000/metrics | grep -E '^vllm:(num_requests_running|num_requests_waiting|kv_cache_usage_perc)'"
```
预期压测结果（示例数据）：

| 指标 | 4 req/s 轮次 | 8 req/s 轮次 |
|---|---|---|
| 成功请求 / 发送请求 | 200 / 200 | 400 / 400 |
| 压测时长 | 55.42 s | 86.50 s |
| 请求吞吐 | 3.61 req/s | 4.62 req/s（请求速率被容量压住） |
| 输出 token 吞吐 | 923.70 tok/s | 1,483.60 tok/s |
| TTFT 均值 / P95 / P99 | 385 ms / 1,260 ms / 1,892 ms | 1,840 ms / 4,920 ms / 7,360 ms |
| TPOT 均值 / P95 | 21.3 ms / 31.8 ms | 26.9 ms / 47.5 ms |
| `num_requests_waiting` 峰值 | 0 | 29 |
| `kv_cache_usage_perc` 峰值 | 0.58 | 0.79 |

从两轮结果读出三件事：4 req/s 下 P95 TTFT 1.26s、单用户约 47 tok/s，满足 SLO；8 req/s 请求开始排队，TTFT P95 4.9s 超出 SLO，单副本周转上限约 4 req/s（约 1,000 输出 tok/s）；30 个并发用户平均思考间隔 20–30s 时到达率约 1–1.5 req/s，峰值 4 req/s 内仍有约 3 倍余量，当前单副本够用，超出时优先加第二副本（DP）而不是继续堆 `max-num-seqs`。

### 9.3 案例结果

上线两周后的结果（示例数据）：

| 维度 | Ollama 开发机（`qwen3:8b` Q4） | vLLM 生产（`Qwen3-32B-FP8`，TP=2） |
|---|---|---|
| 典型吞吐 | 单请求约 25–35 tok/s，1–2 并发可用 | 30 并发内 P95 TTFT 1.26s，输出吞吐约 920 tok/s（4 req/s） |
| 显存占用 | 约 5.2 GB 统一内存（单模型） | 每卡约 44.9 GiB / 46,068 MiB 可用：权重 15.82 GiB + KV 池 26.41 GiB + 激活/CUDA Graph 约 2.7 GiB（extensible KV 默认用满空闲显存） |
| KV 容量 | 约 1.1 GiB/槽位（8K 上下文） | 432,688 token，支持 13.2 个满 32K 上下文或约 200 个平均 2K 上下文 |
| 运维能力 | 无鉴权、无指标、手动启停 | 固定镜像与模型版本、Nginx TLS+鉴权、`/metrics` 告警、蓝绿回滚 |
| 适用边界 | 研发本地开发、提示词调试、离线演示 | 全组共享知识库与工单摘要，按 4 req/s 设网关限流 |

失败复盘（示例环境中的踩坑记录）：

- **直接起 BF16 32B + 默认上下文失败**：权重约 64 GiB 已占满两张 48 GB 卡，KV 池不够装下默认的 40,960 上下文，启动报 `larger than the available KV cache memory`。改为 FP8 权重、`--max-model-len 32768`、`--kv-cache-dtype fp8` 后通过。教训：`max-model-len` 按业务最大上下文设，不要沿用模型标称值。
- **照抄旧文档设 `--gpu-memory-utilization 0.90`**：在 0.34 上把总占用封顶到 43.2 GiB，KV 池比默认少约 6 GiB；去掉该参数后回到 26.41 GiB，KV 容量提升约三成。教训：0.34 独占卡留空，共享卡才显式设。
- **Nginx 未关 `proxy_buffering`**：直连压测 TTFT 正常，走网关后流式像“整段返回”，首屏要 6–8 秒。加 `proxy_buffering off` 与 `proxy_cache off` 后恢复。教训：SSE 链路上的每一层代理都要检查缓冲。
- **客户端超时 30s、网关默认 60s**：长输出请求偶发 504，客户端当成模型故障重试，把队列压得更长。改为 `max_tokens=800`、客户端读超时 120s、网关 300s，并对超时返回固定降级文案，5xx 归零。
- **模型名与版本未固定**：早期用目录名当模型名，重新下载权重后输出风格变化无法追溯。改为 `qwen3-32b-fp8-r1` + sha256 清单 + 8001 端口蓝绿切换，回滚从重新拉权重变成一次 Nginx reload。
- **把 Ollama 给全组共用**：默认并发槽位下 10 多人同时提问，请求排队超过 20 秒；调大 `OLLAMA_NUM_PARALLEL` 后显存又吃紧，单流速度明显下降。最终把 Ollama 收回开发机，共享入口统一走 vLLM。
- **同卡跑别的进程导致运行中 OOM**：vLLM 启动时显存充足，后来另一进程在卡上申请显存，vLLM 扩展 KV 时被 OOM 杀。复盘后 GPU 服务器专机专用，并用 DCGM 显存与进程告警兜底。
