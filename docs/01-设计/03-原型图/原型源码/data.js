/**
 * 假数据：全部来自真实站点（10 方向 / 63 章 / 219 篇），不 fetch。
 * 构建时由 build.py 内联进 index.html 的同一个 <script>。
 */
window.DB = {
  site: {
    name: "JimBo的米奇妙妙屋",
    tagline: "从指令到上线，从笔记到交付，你所知的一切",
    footer: "CC BY-NC-SA 4.0 ｜Copyright © 2026 JimBo",
  },

  nav: [
    { text: "首页", route: "#/" },
    { text: "全栈笔记", route: "#/notes/" },
    { text: "全栈项目", route: "#/projects/" },
    { text: "Agent工作流", route: "#/workflow/" },
    { text: "优质资源", route: "#/resources/" },
    { text: "学习方法", route: "#/methods/" },
  ],

  directions: [
    { name: "00-计算机基础", desc: "数据结构、组成原理、操作系统、网络、软件工程。", pages: 34, chapters: [
      { name: "01-数据结构", notes: ["01-绪论", "02-线性表", "03-栈、队列、数组", "04-字符串", "05-树与二叉树", "06-图", "07-查找", "08-排序"] },
      { name: "02-计算机组成原理", notes: ["01-概述", "02-数据表示和计算", "03-存储系统", "04-指令系统", "05-中央处理器", "06-总线与输入输出系统"] },
      { name: "03-操作系统", notes: ["01-操作系统概述", "02-进程管理", "03-内存管理", "04-文件管理", "05-IO管理"] },
      { name: "04-计算机网络", notes: ["01-计算机网络体系结构", "02-物理层", "03-数据链路层", "04-网络层", "05-传输层", "06-应用层"] },
      { name: "05-软件工程", notes: ["01-软件工程图典", "02-可行性分析", "03-立项评审", "04-需求分析", "05-系统设计", "06-系统实现", "07-系统测试", "08-系统部署与维护", "09-项目管理"] },
    ] },
    { name: "01-产品", desc: "需求与验收、规划与增长、商业化与 B 端、AI 产品。", pages: 9, chapters: [
      { name: "01-需求与验收", notes: ["01-需求分析与优先级", "02-PRD与原型验收"] },
      { name: "02-规划与增长", notes: ["01-项目规划与敏捷", "02-指标体系与数据分析", "03-上线与增长"] },
      { name: "03-商业化与B端", notes: ["01-商业模式与计费", "02-产品类型与交付形态", "03-B端与SaaS产品设计"] },
      { name: "04-AI产品", notes: ["01-AI产品设计与评测"] },
    ] },
    { name: "02-设计", desc: "视觉与规范、交互与设计系统、多端可用性、Figma 交付。", pages: 8, chapters: [
      { name: "01-视觉与规范", notes: ["01-视觉基础与设计原则", "02-后台界面规范"] },
      { name: "02-交互与设计系统", notes: ["01-交互与页面结构", "02-设计系统与DesignToken"] },
      { name: "03-多端与可用性", notes: ["01-多端适配", "02-可用性与可访问性"] },
      { name: "04-交付与资产", notes: ["01-Figma与设计交付", "02-动效与资产"] },
    ] },
    { name: "03-架构", desc: "架构决策与 ADR、领域边界、分布式一致性、容量与容灾。", pages: 14, chapters: [
      { name: "01-架构决策", notes: ["01-架构认知与质量属性", "02-架构风格与选型", "03-架构决策与ADR", "04-应用安全架构"] },
      { name: "02-领域与边界", notes: ["01-业务架构与领域建模", "02-服务拆分与数据归属"] },
      { name: "03-分布式与一致性", notes: ["01-分布式基础与一致性", "02-分布式事务与最终一致性", "03-服务通信与消息"] },
      { name: "04-容量与高可用", notes: ["01-容量估算与压测", "02-缓存与数据扩展", "03-存储选型与分库分表", "04-高可用与容灾"] },
      { name: "05-演进与治理", notes: ["01-演进与治理"] },
    ] },
    { name: "04-前端", desc: "HTML/CSS/TS、Vue3、React19、工程化、测试、性能与安全。", pages: 25, chapters: [
      { name: "01-语言基础", notes: ["01-HTML5与语义化", "02-CSS3布局与层叠", "03-JavaScript核心与异步", "04-DOM事件与浏览器API", "05-TypeScript类型标注"] },
      { name: "02-Vue3生态", notes: ["01-Vue3组件与组合式API", "02-VueRouter路由与权限", "03-Pinia状态管理", "04-Vue3组件库与设计体系", "05-Nuxt4全栈与Nitro", "06-Vue3管理端项目实战"] },
      { name: "03-React生态", notes: ["01-React19组件与Hooks", "02-React状态管理与数据请求", "03-Nextjs16全栈与RSC"] },
      { name: "04-数据与表单", notes: ["01-数据请求与缓存", "02-表单与校验"] },
      { name: "05-样式工程", notes: ["01-CSS工程化与Tailwind"] },
      { name: "06-构建与规范", notes: ["01-Vite构建与部署", "02-包管理与依赖供应链", "03-代码规范与提交约束"] },
      { name: "07-测试", notes: ["01-Vitest单元与组件测试", "02-Playwright端到端测试"] },
      { name: "08-浏览器与性能", notes: ["01-浏览器渲染与事件循环", "02-性能优化与CoreWebVitals", "03-前端安全与可访问性"] },
    ] },
    { name: "05-后端", desc: "Java、Python、Go、C++、Rust，加数据库、中间件与 API。", pages: 74, chapters: [
      { name: "01-Java", groups: [{ name: "01-Java语法", notes: ["01-Java基本语法", "02-Java面向对象", "03-Java反射与注解"] }, { name: "02-Java常用库", notes: ["01-Java集合框架", "02-Java异常与IO", "03-Java多线程与并发"] }, { name: "03-Java工程化", notes: ["01-Maven项目构建"] }, { name: "04-Java数据库", notes: ["01-MyBatis-Plus数据访问"] }, { name: "05-Java常用框架", notes: ["01-HTTP协议与REST", "02-SpringBoot应用框架", "03-SpringMVC请求处理", "04-SpringSecurity安全认证", "05-SpringIoC与AOP原理", "06-SpringBoot常用组件"] }, { name: "06-Java微服务", notes: ["01-Nacos注册与配置", "02-OpenFeign服务调用", "03-Gateway服务网关", "04-Sentinel限流熔断", "05-Seata分布式事务", "06-OAuth2与JWT认证授权"] }] },
      { name: "02-Python", groups: [{ name: "01-Python语法", notes: ["01-Python基本语法", "02-Python面向对象", "03-Python类型注解"] }, { name: "02-Python常用库", notes: ["01-Python并发与异步"] }, { name: "03-Python工程化", notes: ["01-Python工程化与测试"] }, { name: "04-Python数据库", notes: ["01-SQLAlchemy数据访问", "02-Alembic数据库迁移"] }, { name: "05-Python常用框架", notes: ["01-FastAPI应用框架", "02-FastAPI认证与授权", "03-Python常用组件"] }] },
      { name: "03-Go", groups: [{ name: "01-Go语法", notes: ["01-Go基本语法", "02-Go复合类型与接口", "03-Go错误处理与IO"] }, { name: "02-Go常用库", notes: ["01-Go集合与标准库", "02-Go并发模型", "03-Go常用组件"] }, { name: "03-Go工程化", notes: ["01-Go模块与项目构建"] }, { name: "04-Go数据库", notes: ["01-Go数据库访问"] }, { name: "05-Go常用框架", notes: ["01-GoWeb框架与路由", "02-Go请求处理与校验", "03-Go认证与授权"] }, { name: "06-Go微服务", notes: ["01-gRPC远程调用", "02-Go服务治理"] }] },
      { name: "04-Cpp", groups: [{ name: "01-Cpp语法", notes: ["01-Cpp基本语法", "02-Cpp面向对象与内存模型"] }, { name: "02-Cpp常用库", notes: ["01-CppSTL与泛型", "02-Cpp并发与性能"] }, { name: "03-Cpp工程化", notes: ["01-CMake构建系统", "02-Cpp依赖管理与测试"] }] },
      { name: "05-Rust", groups: [{ name: "01-Rust语法", notes: ["01-Rust基本语法", "02-Rust所有权与借用", "03-Rust特征与错误处理"] }, { name: "02-Rust常用库", notes: ["01-Rust集合与智能指针", "02-Rust并发模型", "03-Rust异步编程与tokio"] }, { name: "03-Rust工程化", notes: ["01-Cargo依赖与工程化", "02-RustFFI与PyO3"] }, { name: "04-Rust常用框架", notes: ["01-RustWeb服务与Axum"] }] },
      { name: "06-数据库", notes: ["01-SQL基础与查询优化", "02-MySQL关系数据库", "03-PostgreSQL关系数据库", "04-MongoDB文档数据库", "05-SQLite嵌入式数据库"] },
      { name: "07-中间件", notes: ["01-Redis缓存", "02-RabbitMQ消息队列", "03-Kafka消息队列", "04-Elasticsearch搜索引擎", "05-MinIO对象存储", "06-XXL-Job任务调度"] },
      { name: "08-Web与API", notes: ["01-OpenAPI与接口契约", "02-WebSocket与SSE", "03-文件与对象存储"] },
      { name: "09-安全", notes: ["01-认证与授权", "02-输入校验与注入"] },
    ] },
    { name: "06-测试", desc: "策略与用例、单元与集成、接口与 E2E、性能与安全、CI 治理。", pages: 10, chapters: [
      { name: "01-测试基础", notes: ["01-测试策略与用例设计", "02-测试数据与覆盖率"] },
      { name: "02-单元与集成", notes: ["01-JUnit5与Mockito", "02-Testcontainers与契约测试"] },
      { name: "03-接口测试", notes: ["01-API测试与RestAssured"] },
      { name: "04-端到端与UI", notes: ["01-Playwright端到端", "02-可访问性与视觉回归"] },
      { name: "05-性能测试", notes: ["01-k6与JMeter性能测试"] },
      { name: "06-安全测试", notes: ["01-安全测试与依赖扫描"] },
      { name: "07-CI与治理", notes: ["01-CI流水线与测试治理"] },
    ] },
    { name: "07-运维", desc: "Linux、Docker 与 K8s、Nginx、CI/CD、可观测性、故障复盘。", pages: 18, chapters: [
      { name: "01-Linux与系统", notes: ["01-Linux系统与命令", "02-Linux性能与网络排错", "03-Shell脚本与自动化"] },
      { name: "02-容器与编排", notes: ["01-Docker容器引擎", "02-containerd容器运行时", "03-Kubernetes集群与核心对象", "04-Kubernetes网络存储与调度", "05-Helm与Kustomize"] },
      { name: "03-Web入口", notes: ["01-Nginx反向代理与负载均衡"] },
      { name: "04-版本控制", notes: ["01-Git版本控制"] },
      { name: "05-CI与交付", notes: ["01-持续集成流水线", "02-GitOps与渐进式发布"] },
      { name: "06-可观测性", notes: ["01-Prometheus指标监控", "02-Grafana可视化看板", "03-Loki日志聚合", "04-OpenTelemetry链路追踪"] },
      { name: "07-安全与应急", notes: ["01-容器安全与供应链", "02-SRE故障应急与复盘"] },
    ] },
    { name: "08-移动端", desc: "Android、iOS、鸿蒙、Flutter、RN、uni-app、H5 与集成。", pages: 12, chapters: [
      { name: "01-Android", notes: ["01-Android与Kotlin基础", "02-Android Jetpack Compose与工程化"] },
      { name: "02-iOS", notes: ["01-iOS与Swift基础", "02-iOS SwiftUI与工程化"] },
      { name: "03-HarmonyOS", notes: ["01-HarmonyOS与ArkTS与ArkUI"] },
      { name: "04-跨平台", notes: ["01-Flutter与Dart", "02-ReactNative与Expo", "03-uni-app与小程序"] },
      { name: "05-移动Web", notes: ["01-移动Web与H5适配"] },
      { name: "06-工程与测试", notes: ["01-移动端工程化与发布", "02-移动端测试与性能"] },
      { name: "07-集成", notes: ["01-移动端与后端集成"] },
    ] },
    { name: "09-大模型", desc: "模型接入、Prompt 与结构化、RAG、Agent、Spring AI、AI 安全。", pages: 15, chapters: [
      { name: "01-模型接入", notes: ["01-大模型基础与API"] },
      { name: "02-Prompt与结构化", notes: ["01-Prompt工程", "02-上下文工程", "03-结构化输出", "04-FunctionCalling与MCP"] },
      { name: "03-RAG", notes: ["01-Embedding与向量库", "02-RAG基础", "03-RAG优化与评估"] },
      { name: "04-Agent", notes: ["01-Agent基础", "02-Agent工作流与LangGraph", "03-智能体架构模式", "04-AI应用追踪与评估"] },
      { name: "05-Java集成", notes: ["01-SpringAI应用开发"] },
      { name: "06-AI安全", notes: ["01-AI安全"] },
      { name: "07-AI工程", notes: ["01-AI应用工程"] },
    ] },
  ],

  workflow: [
    { n: 0, title: "00-内容导读", where: "读完就懂", what: "装什么、怎么让 AI 装、装完怎么用" },
    { n: 1, title: "01-全局AGENTS模板", where: "~/.config/opencode/AGENTS.md", what: "行为底线、任务分级、四道门" },
    { n: 2, title: "02-subagent模板", where: "拆成 7 个文件进 agents/", what: "七个角色的系统提示词" },
    { n: 3, title: "03-skill与mcp模板", where: "按表装配", what: "每角色用哪个 skill、连哪个 MCP" },
    { n: 4, title: "04-项目AGENTS模板", where: "每个项目复制成 AGENTS.md", what: "项目特有的事实与命令" },
    { n: 5, title: "05-docs文档模板", where: "不装，查用", what: "docs/ 下每份文档写哪几节" },
    { n: 6, title: "06-项目目录模板", where: "不装，查用", what: "目录怎么建、怎么裁剪" },
  ],

  projects: [
    { name: "01-Lantern 全栈博客", state: "已上线", desc: "个人全栈知识库站点：219 篇笔记 + 7 份工作流文档，纯静态发布", route: "#/projects/01-Lantern全栈博客/" },
  ],
  projectPlaceholders: ["02-Janus 中转站", "03-Trove 知识库", "04-Haven 基层医疗"],

  resources: [
    { name: "开源项目", take: "能读源码学结构的中小型项目", skip: "只堆 star 不写文档的" },
    { name: "代码规范", take: "官方风格指南、Lint 规则集、提交约定", skip: "一家之言当成通例的" },
    { name: "学习文档", take: "官方手册、权威教材、有习题的课程", skip: "二手转述、过期的教程站" },
    { name: "实用网站", take: "能替代手工步骤的在线工具与查询站", skip: "噱头型站点、收费墙后面才有内容的" },
  ],

  methods: [
    { n: "01", name: "学习金字塔", q: "被动听和主动讲，留存量差多少" },
    { n: "02", name: "布鲁姆认知层级", q: "记住、理解、应用、分析、评价、创造，六层怎么往上走" },
    { n: "03", name: "费曼学习法", q: "讲不明白的地方，就是没懂的边界" },
    { n: "04", name: "西蒙学习法", q: "六个月内能不能学会一个领域" },
    { n: "05", name: "学习区理论", q: "太难与太易都不长本事，难度该落在哪" },
    { n: "06", name: "目标学习法", q: "先定输出目标，再倒推学什么" },
    { n: "07", name: "SQ3R 阅读法", q: "读一篇长文怎么不白读" },
    { n: "08", name: "刻意练习", q: "有反馈的重复，和无反馈的重复差在哪" },
  ],
};