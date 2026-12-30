# GPT 客户端助手 0.4.4 架构

## 设计原则

0.4.4 继承 0.4.3 对“客户端页面观察”和“Codex 后台线程执行”明确分离的架构边界，并在此基础上新增上下文工程层。页面 DOM 不是运行状态数据库，最近本地会话不是前台会话，一条团队简报也不是多个角色的执行回执。

## 统一功能注册与执行门禁

`desktop/feature-gates.mjs` 是当前可执行功能的唯一注册表。每个注册项必须同时声明稳定 ID、名称、类别、定位、实际效果、用户入口和命令契约；工具栏开关由该注册表生成，运行时的功能 ID 校验和命令门禁也复用同一注册表，避免 UI、持久化和执行端各自维护一份功能名单。

当前注册并可独立启停的功能仅包括：

| ID | 定位 | 可达到的效果 | 执行入口 |
|---|---|---|---|
| monitor | 巡检与任务管理 | 启停巡检、管理任务进度、记录重试与完成证据 | 任务面板 |
| team | 团队协作 | 通过 App Server 派发五角色独立线程、核验阶段与回执 | 团队面板 |
| handoff | 交接与恢复 | 生成交接记录、观察回执、执行受约束重试 | 交接工具 |
| memory | 记忆与上下文 | 保存/检索/归档任务记忆并组装上下文 | 记忆面板 |
| pua | PUA 执行策略 | 控制 PUA 命令门禁；另由独立本地开关控制提示词注入 | PUA 参数 |

全局开关与单项开关只控制执行门禁，不删除配置和历史数据。关闭功能后，安全停止、状态读取和设置修改仍可用；已运行任务按各模块安全策略处理，不会因重新启用而自动重派。PUA 的功能门禁与“本地 PUA 提示词注入”是两个独立开关。未注册的规划能力不得伪装成可执行功能，也不会生成空的启用项。

## 0.4.4 上下文工程

`desktop/context-engine.mjs` 提供 Write / Select / Compress / Isolate 四项基础能力。长期记忆单独保存在 `contextMemories`，不与当前 `task` 或 `taskHistory` 混用；MCP 可按来源和信任级别写入、检索、归档，并按 taskId 组装预算化上下文。默认不检索 untrusted 内容。当前 BM25 为默认检索，向量评分仅预留可选输入接口，尚未接入 Embedding 模型或向量数据库。Token 估算为中英混合文本启发式估算，不是模型 tokenizer。

## 组件关系

```text
Windows 工具条 / MCP / 本地运行时
                  │
          统一状态与事件存储
                  │
       ┌──────────┴──────────┐
       │                     │
  CDP 页面观察器       Codex App Server 客户端
       │                     │
  页面路由/Composer     JSON-RPC / stdio
  可见状态/安全 UI      account / rateLimits / usage
                        thread / turn / notifications
                              │
                       团队编排器
                              │
       规划+研究 → 实施 → 复审+测试 → 角色报告
```

## 状态采集

`desktop/codex-app-server.mjs` 管理 `codex app-server` 子进程与 JSON-RPC 请求：

- 初始化与断线处理；请求编号、超时、错误归一化。
- 读取账号认证与套餐、额度窗口、累计 Token、线程列表、已加载线程。
- 接收线程状态、Token 用量、轮次和消息通知。
- 对选定线程只在身份可匹配时调用 `thread/resume` 建立读取订阅，再附加模型、推理档位和用量信息；不发送新轮次。
- 不自动批准宿主主动发起的权限请求；默认拒绝并记录诊断事件。

`desktop/host-adapter.mjs` 与 `desktop/toolbar-agent.mjs` 的 CDP 路径只读取可见页面元数据。它不注入 Slash 命令读取状态、不读取会话正文，也不把 `app://-/index.html` 推导成会话 ID。

`desktop/runtime.mjs` 提供统一持久状态。每个可观察字段使用 `value/status/source/observedAt`。App Server 连接断开会清空实时字段；正在运行的团队角色改为 `unverified`；本地 SQLite/JSONL 遥测单独放在 `localTelemetry`，不覆盖账号 Token 或前台身份。

## 团队调度

团队批次在输出目录写入原子 `batch-state.json` 检查点，记录角色 thread/turn 身份与阶段结果。重启后运行中的持久化状态按 `unverified` 处理，必须先核对宿主状态，不自动重新派发。

`desktop/codex-team-orchestrator.mjs` 使用独立 Codex 线程执行五个角色：

1. planner 与 researcher 并行；
2. 两者完成后，implementer 执行；
3. implementer 完成后，reviewer 与 tester 并行。

执行状态由 App Server thread/turn 标识及通知驱动。`turn/start` 回执只证明轮次已受理；`turn/completed` 才是轮次终态。角色报告按批次写入输出目录。规划/研究/复审/测试角色只能写批次目录；实施角色仅在用户明确指定的项目工作目录和批次目录内可写。沙箱网络访问关闭，宿主审批请求不自动批准。

任一依赖角色启动失败或执行非成功，后续依赖阶段进入 blocked。已完成角色的报告保留。由于本批次不实现断线后自动恢复轮次，不会在重连后自动重新派发可能已经运行的任务。

## 会话身份边界

- ChatGPT/Codex 页面 CDP 身份与 Codex App Server thread/session 身份是不同来源，不能假定恒等。
- 当前页面可从 URL 路由或 DOM 元数据读到会话 ID；只有在新鲜 CDP 观测、可见会话集合和 App Server thread/session ID 三者一致时才关联。
- 若页面没有可核验 ID、会话 ID 映射到多个 thread，或观测已过期，App Server 线程列表只代表账户可读线程，不代表当前前台窗口。
- 团队任务本身创建的线程身份由 App Server 直接回执，因此可以跟踪这些托管角色的执行，而无需假定来源会话。

## 关键文件

| 文件 | 职责 |
|---|---|
| `desktop/codex-app-server.mjs` | App Server 子进程、RPC、快照和轮次事件 |
| `desktop/codex-team-orchestrator.mjs` | 分阶段独立线程团队工作流 |
| `desktop/runtime.mjs` | 状态、来源、事件、持久化及迁移 |
| `desktop/toolbar-agent.mjs` | Windows CDP、App Server、MCP/工具条命令桥接 |
| `desktop/host-adapter.mjs` | 页面可见状态与字段映射 |
| `desktop/injector.mjs` | 工具条与三个主入口 UI |
| `desktop/packaging/` | Windows 安装、启动、恢复、诊断与卸载 |

## 测试层次

- JSON-RPC 假服务：接口形状、超时、事件及并发控制。
- 运行时：来源、持久化、断线清理、角色身份和结果记录。
- 团队编排器：阶段门控、并发、失败保留、回调异常和工作目录边界。
- UI：状态口径、数据来源展示、旧角色绑定入口移除、团队执行证据展示。
- Windows 实机：须在实际 Codex CLI/桌面宿主环境验证；本地模拟不能替代。
