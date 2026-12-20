/**
 * 假数据：全部来自真实站点（10 方向 / 51 章 / 240 篇），不 fetch。
 * 构建时由 build.py 内联进 index.html 的同一个 <script>。
 */
window.DB = {
  "site": {
    "name": "JimBo的米奇妙妙屋",
    "tagline": "从指令到上线，从笔记到交付，你所知的一切",
    "footer": "CC BY-NC-SA 4.0 ｜Copyright © 2026 JimBo"
  },
  "nav": [
    {
      "text": "首页",
      "route": "#/"
    },
    {
      "text": "全栈笔记",
      "route": "#/notes/"
    },
    {
      "text": "全栈项目",
      "route": "#/projects/"
    },
    {
      "text": "Agent工作流",
      "route": "#/workflow/"
    },
    {
      "text": "优质资源",
      "route": "#/resources/"
    },
    {
      "text": "学习方法",
      "route": "#/methods/"
    }
  ],
  "directions": [
    {
      "name": "00-计算机基础",
      "desc": "数据结构、组成原理、操作系统、网络、软件工程。",
      "pages": 34,
      "chapters": [
        {
          "name": "01-数据结构",
          "notes": [
            "01-绪论",
            "02-线性表",
            "03-栈、队列、数组",
            "04-字符串",
            "05-树与二叉树",
            "06-图",
            "07-查找",
            "08-排序"
          ]
        },
        {
          "name": "02-计算机组成原理",
          "notes": [
            "01-概述",
            "02-数据表示和计算",
            "03-存储系统",
            "04-指令系统",
            "05-中央处理器",
            "06-总线与输入输出系统"
          ]
        },
        {
          "name": "03-操作系统",
          "notes": [
            "01-操作系统概述",
            "02-进程管理",
            "03-内存管理",
            "04-文件管理",
            "05-IO管理"
          ]
        },
        {
          "name": "04-计算机网络",
          "notes": [
            "01-计算机网络体系结构",
            "02-物理层",
            "03-数据链路层",
            "04-网络层",
            "05-传输层",
            "06-应用层"
          ]
        },
        {
          "name": "05-软件工程",
          "notes": [
            "01-软件工程图典",
            "02-可行性分析",
            "03-立项评审",
            "04-需求分析",
            "05-系统设计",
            "06-系统实现",
            "07-系统测试",
            "08-系统部署与维护",
            "09-项目管理"
          ]
        }
      ]
    },
    {
      "name": "01-设计",
      "desc": "设计判断与结构、交互与内容、视觉与设计系统、质量与交付。",
      "pages": 15,
      "chapters": [
        {
          "name": "01-设计判断与结构",
          "notes": [
            "01-设计任务书与协作边界",
            "02-信息架构与导航设计",
            "03-任务流程与状态矩阵",
            "04-多端与响应式设计规则"
          ]
        },
        {
          "name": "02-交互与内容",
          "notes": [
            "01-表单校验与错误恢复",
            "02-内容与微文案规范",
            "03-反馈加载与动效规范"
          ]
        },
        {
          "name": "03-视觉与设计系统",
          "notes": [
            "01-视觉层级与布局规范",
            "02-设计令牌与主题发布",
            "03-组件契约与设计系统",
            "04-设计系统治理与生命周期"
          ]
        },
        {
          "name": "04-质量与交付",
          "notes": [
            "01-可访问性设计与验收",
            "02-可用性测试与设计评审",
            "03-设计交付与设计QA",
            "04-设计度量与实验闭环"
          ]
        }
      ]
    },
    {
      "name": "02-产品",
      "desc": "产品判断、发现与验证、规划与交付、增长与 AI。",
      "pages": 14,
      "chapters": [
        {
          "name": "01-产品判断",
          "notes": [
            "01-产品模型与跨角色协作",
            "02-用户问题与场景洞察",
            "03-商业模式与可行性评估",
            "04-产品指标与度量"
          ]
        },
        {
          "name": "02-发现与验证",
          "notes": [
            "01-用户研究与证据分级",
            "02-机会方案树与假设验证",
            "03-原型与实验设计"
          ]
        },
        {
          "name": "03-规划与交付",
          "notes": [
            "01-需求分析与范围定义",
            "02-需求优先级与路线图",
            "03-PRD与验收标准",
            "04-版本切分与研发协作",
            "05-上线反馈与复盘"
          ]
        },
        {
          "name": "04-增长与AI",
          "notes": [
            "01-增长留存与商业化基础",
            "02-AI功能定义与评估"
          ]
        }
      ]
    },
    {
      "name": "03-架构",
      "desc": "架构判断、结构与边界、可靠性与安全、演进与治理。",
      "pages": 18,
      "chapters": [
        {
          "name": "01-架构判断",
          "notes": [
            "01-架构任务书与视图规范",
            "02-质量属性场景与NFR",
            "03-架构风格与方案选型",
            "04-ADR与架构决策评审"
          ]
        },
        {
          "name": "02-结构与边界",
          "notes": [
            "01-领域建模与上下文映射",
            "02-模块化与服务拆分",
            "03-数据归属与一致性设计",
            "04-API与契约设计"
          ]
        },
        {
          "name": "03-可靠性与安全",
          "notes": [
            "01-异步消息与事件架构",
            "02-缓存与读路径架构",
            "03-容量性能与成本估算",
            "04-高可用容灾与降级",
            "05-安全与隐私架构",
            "06-可观测性设计"
          ]
        },
        {
          "name": "04-演进与治理",
          "notes": [
            "01-演进式架构与迁移",
            "02-技术债与重构",
            "03-团队边界与架构治理",
            "04-AI应用架构与数据流"
          ]
        }
      ]
    },
    {
      "name": "04-前端",
      "desc": "HTML/CSS、JS/TS、Vue 与 React、构建与测试、浏览器与网络、性能与安全、小程序与多端。",
      "pages": 18,
      "chapters": [
        {
          "name": "01-HTML与CSS",
          "notes": [
            "01-HTML文档结构与语义",
            "02-CSS盒模型、布局与响应式"
          ]
        },
        {
          "name": "02-JavaScript与TypeScript",
          "notes": [
            "01-JavaScript语法与类型系统",
            "02-DOM编程与事件模型",
            "03-JavaScript异步与网络请求",
            "04-TypeScript类型系统与工程实践"
          ]
        },
        {
          "name": "03-Vue与React",
          "notes": [
            "01-Vue组件化与响应式",
            "02-React组件模型与Hooks",
            "03-服务端渲染与元框架"
          ]
        },
        {
          "name": "04-构建与测试",
          "notes": [
            "01-ES模块与npm包管理",
            "02-Vite构建与打包",
            "03-代码规范与自动化测试"
          ]
        },
        {
          "name": "05-浏览器与网络",
          "notes": [
            "01-HTTP协议与浏览器网络",
            "02-浏览器渲染与缓存机制"
          ]
        },
        {
          "name": "06-性能与安全",
          "notes": [
            "01-CoreWebVitals与性能优化",
            "02-Web安全与可访问性"
          ]
        },
        {
          "name": "07-小程序与多端",
          "notes": [
            "01-微信小程序开发与发布",
            "02-uni-app跨端开发"
          ]
        }
      ]
    },
    {
      "name": "05-后端",
      "desc": "Java、Python、Go、C++、Rust，加数据库与中间件。",
      "pages": 76,
      "chapters": [
        {
          "name": "01-Java",
          "groups": [
            {
              "name": "01-Java语法",
              "notes": [
                "01-Java基本语法",
                "02-Java面向对象",
                "03-Java反射与注解"
              ]
            },
            {
              "name": "02-Java常用库",
              "notes": [
                "01-Java集合框架",
                "02-Java异常与IO",
                "03-Java多线程与并发"
              ]
            },
            {
              "name": "03-Java工程化",
              "notes": [
                "01-Maven项目构建"
              ]
            },
            {
              "name": "04-Java数据库",
              "notes": [
                "01-JDBC与数据库连接池",
                "02-MyBatis映射与动态SQL",
                "03-MyBatis-Plus数据访问"
              ]
            },
            {
              "name": "05-Java常用框架",
              "notes": [
                "01-HTTP协议与REST",
                "02-SpringBoot应用框架",
                "03-SpringMVC请求处理",
                "04-SpringSecurity安全认证",
                "05-SpringIoC与AOP原理",
                "06-SpringBoot常用组件"
              ]
            },
            {
              "name": "06-Java微服务",
              "notes": [
                "01-Nacos注册与配置",
                "02-OpenFeign服务调用",
                "03-Gateway服务网关",
                "04-Sentinel限流熔断",
                "05-Seata分布式事务",
                "06-OAuth2与JWT认证授权"
              ]
            }
          ]
        },
        {
          "name": "02-Python",
          "groups": [
            {
              "name": "01-Python语法",
              "notes": [
                "01-Python基本语法",
                "02-Python面向对象",
                "03-Python类型注解"
              ]
            },
            {
              "name": "02-Python常用库",
              "notes": [
                "01-Python并发与异步"
              ]
            },
            {
              "name": "03-Python工程化",
              "notes": [
                "01-Python工程化与测试"
              ]
            },
            {
              "name": "04-Python数据库",
              "notes": [
                "01-SQLAlchemy数据访问",
                "02-Alembic数据库迁移"
              ]
            },
            {
              "name": "05-Python常用框架",
              "notes": [
                "01-FastAPI应用框架",
                "02-FastAPI认证与授权",
                "03-Python常用组件",
                "04-FastAPI流式响应与SSE"
              ]
            }
          ]
        },
        {
          "name": "03-Golang",
          "groups": [
            {
              "name": "01-Golang语法",
              "notes": [
                "01-Golang基本语法",
                "02-Golang复合类型与接口",
                "03-Golang错误处理与IO"
              ]
            },
            {
              "name": "02-Golang常用库",
              "notes": [
                "01-Golang集合与标准库",
                "02-Golang并发模型",
                "03-Golang常用组件"
              ]
            },
            {
              "name": "03-Golang工程化",
              "notes": [
                "01-Golang模块与项目构建"
              ]
            },
            {
              "name": "04-Golang数据库",
              "notes": [
                "01-Golang数据库访问"
              ]
            },
            {
              "name": "05-Golang常用框架",
              "notes": [
                "01-Golang Web框架与路由",
                "02-Golang请求处理与校验",
                "03-Golang认证与授权"
              ]
            },
            {
              "name": "06-Golang微服务",
              "notes": [
                "01-gRPC远程调用",
                "02-Golang服务治理"
              ]
            }
          ]
        },
        {
          "name": "04-Cpp",
          "groups": [
            {
              "name": "01-Cpp语法",
              "notes": [
                "01-Cpp基本语法",
                "02-Cpp面向对象与内存模型"
              ]
            },
            {
              "name": "02-Cpp常用库",
              "notes": [
                "01-Cpp STL与泛型",
                "02-Cpp并发与性能",
                "03-Cpp日志与配置",
                "04-Cpp序列化与RPC",
                "05-Cpp数据库访问"
              ]
            },
            {
              "name": "03-Cpp工程化",
              "notes": [
                "01-CMake构建系统",
                "02-Cpp依赖管理与测试"
              ]
            }
          ]
        },
        {
          "name": "05-Rust",
          "groups": [
            {
              "name": "01-Rust语法",
              "notes": [
                "01-Rust基本语法",
                "02-Rust所有权与借用",
                "03-Rust特征与错误处理"
              ]
            },
            {
              "name": "02-Rust常用库",
              "notes": [
                "01-Rust集合与智能指针",
                "02-Rust并发模型",
                "03-Rust异步编程与tokio",
                "04-Rust HTTP客户端与CLI"
              ]
            },
            {
              "name": "03-Rust工程化",
              "notes": [
                "01-Cargo依赖与工程化",
                "02-RustFFI与PyO3"
              ]
            },
            {
              "name": "04-Rust常用框架",
              "notes": [
                "01-Rust Web服务与Axum"
              ]
            }
          ]
        },
        {
          "name": "06-数据库",
          "notes": [
            "01-数据库设计与建模",
            "02-MySQL关系数据库",
            "03-PostgreSQL关系数据库",
            "04-MongoDB文档数据库",
            "05-SQLite嵌入式数据库"
          ]
        },
        {
          "name": "07-中间件",
          "notes": [
            "01-Redis缓存",
            "02-RabbitMQ消息队列",
            "03-Kafka消息队列",
            "04-Elasticsearch搜索引擎",
            "05-MinIO对象存储",
            "06-XXL-Job任务调度"
          ]
        }
      ]
    },
    {
      "name": "06-测试",
      "desc": "测试用例设计、单元与集成、接口与契约、端到端与回归、性能与安全。",
      "pages": 12,
      "chapters": [
        {
          "name": "01-测试用例设计",
          "notes": [
            "01-测试策略与用例设计",
            "02-测试数据与覆盖率"
          ]
        },
        {
          "name": "02-单元与集成测试",
          "notes": [
            "01-JUnit5与Mockito单元测试",
            "02-Testcontainers与WireMock集成测试"
          ]
        },
        {
          "name": "03-接口与契约测试",
          "notes": [
            "01-RestAssured接口自动化测试",
            "02-Pact消费者驱动契约测试"
          ]
        },
        {
          "name": "04-端到端与回归测试",
          "notes": [
            "01-Playwright端到端测试",
            "02-axe与Playwright可访问性和视觉回归测试",
            "03-回归测试与发布验证",
            "04-GitHub Actions测试流水线与治理"
          ]
        },
        {
          "name": "05-性能与安全测试",
          "notes": [
            "01-k6与JMeter性能测试",
            "02-ZAP与依赖扫描安全测试"
          ]
        }
      ]
    },
    {
      "name": "07-运维",
      "desc": "Linux、容器与编排、自动化交付、可观测性、云服务。",
      "pages": 25,
      "chapters": [
        {
          "name": "01-Linux系统",
          "notes": [
            "01-Linux操作系统",
            "02-Linux核心命令",
            "03-Shell脚本与自动化",
            "04-Nginx反向代理与负载均衡"
          ]
        },
        {
          "name": "02-容器与编排",
          "notes": [
            "01-Docker容器引擎",
            "02-containerd容器运行时",
            "03-Kubernetes集群与核心对象",
            "04-Kubernetes网络存储与调度",
            "05-Helm与Kustomize模板管理",
            "06-Trivy、cosign与Harbor容器供应链安全"
          ]
        },
        {
          "name": "03-自动化交付",
          "notes": [
            "01-Git版本控制",
            "02-GitHub Actions持续集成流水线",
            "03-GitLab CI持续集成流水线",
            "04-Jenkins持续集成流水线",
            "05-Ansible配置管理与批量运维",
            "06-Argo CD与GitOps渐进式发布"
          ]
        },
        {
          "name": "04-可观测性",
          "notes": [
            "01-Prometheus指标监控",
            "02-Loki日志聚合",
            "03-OpenTelemetry链路追踪",
            "04-Grafana可视化看板"
          ]
        },
        {
          "name": "05-云服务",
          "notes": [
            "01-ECS与VPC云服务器网络",
            "02-OSS与RDS云存储数据库",
            "03-RAM与KMS云权限密钥管理",
            "04-CloudMonitor云监控与成本优化",
            "05-Terraform云资源基础设施即代码"
          ]
        }
      ]
    },
    {
      "name": "08-移动端",
      "desc": "Android、iOS、HarmonyOS、跨平台开发、移动端工程与交付。",
      "pages": 12,
      "chapters": [
        {
          "name": "01-Android开发",
          "notes": [
            "01-Android与Kotlin基础",
            "02-Android Jetpack Compose与工程化"
          ]
        },
        {
          "name": "02-iOS开发",
          "notes": [
            "01-iOS与Swift基础",
            "02-iOS SwiftUI与工程化"
          ]
        },
        {
          "name": "03-HarmonyOS开发",
          "notes": [
            "01-HarmonyOS与ArkTS与ArkUI"
          ]
        },
        {
          "name": "04-跨平台开发",
          "notes": [
            "01-Flutter与Dart",
            "02-ReactNative与Expo",
            "03-uni-app与小程序",
            "04-移动Web与H5适配"
          ]
        },
        {
          "name": "05-移动端工程与交付",
          "notes": [
            "01-移动端工程化与发布",
            "02-移动端测试与性能",
            "03-移动端与后端集成"
          ]
        }
      ]
    },
    {
      "name": "09-大模型",
      "desc": "大模型接入、Prompt 与上下文、RAG、Agent、AI 应用工程与安全。",
      "pages": 16,
      "chapters": [
        {
          "name": "01-大模型接入与部署",
          "notes": [
            "01-OpenAI兼容API接入与流式调用",
            "02-Spring AI应用开发",
            "03-Ollama与vLLM本地模型部署接入"
          ]
        },
        {
          "name": "02-Prompt与上下文工程",
          "notes": [
            "01-Prompt提示词工程",
            "02-LLM上下文窗口与上下文工程",
            "03-JSON Schema结构化输出",
            "04-Function Calling与MCP工具调用"
          ]
        },
        {
          "name": "03-RAG检索增强",
          "notes": [
            "01-Embedding与向量库检索",
            "02-RAG检索增强生成",
            "03-RAG检索优化与评估"
          ]
        },
        {
          "name": "04-Agent智能体",
          "notes": [
            "01-Agent原理与工具调用循环",
            "02-LangGraph智能体工作流",
            "03-多智能体架构模式"
          ]
        },
        {
          "name": "05-AI应用工程与安全",
          "notes": [
            "01-LLM网关与AI应用工程",
            "02-Langfuse与OpenTelemetry追踪评估",
            "03-AI安全与提示注入防护"
          ]
        }
      ]
    }
  ],
  "workflow": [
    {
      "n": 0,
      "title": "00-内容导读",
      "where": "读完就懂",
      "what": "装什么、怎么让 AI 装、装完怎么用"
    },
    {
      "n": 1,
      "title": "01-全局AGENTS模板",
      "where": "~/.config/opencode/AGENTS.md",
      "what": "行为底线、任务分级、四道门"
    },
    {
      "n": 2,
      "title": "02-subagent模版",
      "where": "拆成 7 个文件进 agents/",
      "what": "七个角色的系统提示词"
    },
    {
      "n": 3,
      "title": "03-skill与mcp模板",
      "where": "按表装配",
      "what": "每角色用哪个 skill、连哪个 MCP"
    },
    {
      "n": 4,
      "title": "04-项目AGENTS模板",
      "where": "每个项目复制成 AGENTS.md",
      "what": "项目特有的事实与命令"
    },
    {
      "n": 5,
      "title": "05-docs文档模板",
      "where": "不装，查用",
      "what": "docs/ 下每份文档写哪几节"
    },
    {
      "n": 6,
      "title": "06-项目目录模板",
      "where": "不装，查用",
      "what": "目录怎么建、怎么裁剪"
    }
  ],
  "projects": [
    {
      "name": "01-Lantern全栈博客",
      "state": "已上线",
      "desc": "个人全栈知识库站点：240 篇笔记 + 7 份工作流文档，纯静态发布",
      "route": "#/projects/01-Lantern全栈博客/"
    }
  ],
  "projectPlaceholders": [
    "02-Janus 中转站",
    "03-Trove 知识库",
    "04-Haven 基层医疗"
  ],
  "resources": [
    {
      "name": "开源项目",
      "take": "能读源码学结构的中小型项目",
      "skip": "只堆 star 不写文档的"
    },
    {
      "name": "代码规范",
      "take": "官方风格指南、Lint 规则集、提交约定",
      "skip": "一家之言当成通例的"
    },
    {
      "name": "学习文档",
      "take": "官方手册、权威教材、有习题的课程",
      "skip": "二手转述、过期的教程站"
    },
    {
      "name": "实用网站",
      "take": "能替代手工步骤的在线工具与查询站",
      "skip": "噱头型站点、收费墙后面才有内容的"
    }
  ],
  "methods": [
    {
      "n": "01",
      "name": "学习金字塔",
      "q": "被动听和主动讲，留存量差多少"
    },
    {
      "n": "02",
      "name": "布鲁姆认知层级",
      "q": "记住、理解、应用、分析、评价、创造，六层怎么往上走"
    },
    {
      "n": "03",
      "name": "费曼学习法",
      "q": "讲不明白的地方，就是没懂的边界"
    },
    {
      "n": "04",
      "name": "西蒙学习法",
      "q": "六个月内能不能学会一个领域"
    },
    {
      "n": "05",
      "name": "学习区理论",
      "q": "太难与太易都不长本事，难度该落在哪"
    },
    {
      "n": "06",
      "name": "目标学习法",
      "q": "先定输出目标，再倒推学什么"
    },
    {
      "n": "07",
      "name": "SQ3R 阅读法",
      "q": "读一篇长文怎么不白读"
    },
    {
      "n": "08",
      "name": "刻意练习",
      "q": "有反馈的重复，和无反馈的重复差在哪"
    }
  ]
};
