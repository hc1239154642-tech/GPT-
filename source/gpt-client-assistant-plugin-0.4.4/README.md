# GPT 客户端助手 0.4.4（开发中）

0.4.4 在 0.4.3 基础上继续继承 0.4.2 的核心链路约束：**状态数据必须有真实来源；团队任务必须有真实线程、轮次和完成回执。** 本版本在此基础上增加长期记忆、混合检索、上下文预算和任务隔离能力；不把本地最近会话、页面空闲状态或一条共享简报包装成实时状态或多角色执行。

## 重要的能力边界

本产品包含两个不同的宿主适配器，不能混为一谈：

| 适配器 | 面向宿主 | 能力 | 不承诺的事项 |
|---|---|---|---|
| CDP 页面适配器 | ChatGPT/Codex 桌面页面与受支持网页 | 只读页面可见状态、Composer 与路由元数据；按现有安全门禁执行 UI 续发/交接 | 不读取会话正文；页面空闲不等于任务完成；不凭空获得账号额度、完整 Token 或后台子 Agent 状态 |
| Codex App Server 适配器 | 本机 Codex CLI | 账号信息、额度窗口、累计 Token、线程列表、线程状态/Token 通知、独立线程与轮次执行 | 不自动关联当前桌面前台窗口；不代表 ChatGPT 网页会话；不能保证恢复桌面中已经打开但未被接口标识的会话 |

Codex App Server 需要本机已经安装并登录 Codex CLI，且 `codex app-server` 可以从助手进程的 PATH 启动。可以通过环境变量 `GCA_CODEX_COMMAND` 指定 CLI 可执行文件路径。产品不会静默安装 CLI，也不会代替用户登录。App Server 的协议以官方 [Codex App Server 文档](https://learn.chatgpt.com/docs/app-server) 为准。

如果 App Server 未安装、未登录、连接失败或接口未返回某项数据，界面必须显示“不可读取”并保留诊断原因；不得用 SQLite 最近会话或静态示例值代替当前前台状态。


## 独立功能开关与功能定位

“更多工具”中的功能开关由统一注册表驱动，当前五项均连接真实命令路径：巡检与任务管理、团队协作、交接与恢复、记忆与上下文、PUA 执行策略。每项均显示用途和关闭/启用后的实际效果；全局开关用于统一门控，单项开关不会删除其本地配置和历史数据。

功能注册表只列出当前已有执行器的能力。向量数据库、语义重排序、自动化调度、跨会话后台 Agent 等尚未形成完整执行闭环的规划项，不会以可点击但无实际效果的开关展示。详细命令映射和功能契约见 desktop/feature-gates.mjs 与 ARCHITECTURE.md。

## PUA 本地执行模块

0.4.3 原版本已将一级导航收敛为“概览、团队、任务、设置”四项；巡检、交接、模型/权限、记忆、参数和 PUA 等低频入口收纳在“更多工具与本地偏好”折叠区，避免工具条常驻按钮过多。设置页统一提供系统/浅色/深色主题及外观参数。

0.4.3 原版本将原来只有一个布尔开关和单句提示的 PUA 扩展为可选模块。PUA 默认关闭；开启后可在“更多工具与本地偏好”中选择核心执行、深度调试、证据闭环、换方法重试、完成核验、P7 执行、P9 协调、P10 架构或有界迭代。模块选择和开关仅保存在本地运行状态，并只影响助手插入的提示词。

本模块参考 [tanweai/pua](https://github.com/tanweai/pua) 的 Codex Skill、调试方法、证据闭环和角色分层思路，按本产品运行边界独立重新实现。上游仓库 API 未提供明确 license 元数据，故未复制其源码、长篇话术或运行时 Hook。与上游某些无限循环/强压指令不同，本产品不使用羞辱性话术，不绕过权限，不联网回传，不进行无限重试；有界迭代最多 5 轮，未满足验收必须如实报告。详见 `desktop/PUA-MODULES.md`。

## Windows 安装与启动

解压后双击 `desktop\packaging\一键安装.bat`。安装器把程序放到 `%LOCALAPPDATA%\Programs\GPTClientAssistant\app`，创建开始菜单快捷方式和桌面 EXE 入口。

- `一键安装.bat`：安装产品文件、快捷方式和 Node 运行环境。
- `启动助手.bat` 或 `GPT客户端助手.exe`：启动本地桌面代理和工具条。
- `配置与诊断.bat`：检查安装、Node、MSIX、CDP、代理和工具条状态。
- `恢复官方客户端.bat`：停止助手代理并以不带 CDP 参数的方式激活官方客户端。
- `卸载.bat`：按确认步骤移除助手文件和自身数据；不删除官方客户端会话。

产品的 Windows 安装器负责助手及其 Node 运行时，不负责安装 Codex CLI。团队模式使用 Codex App Server，因此需要单独确认 CLI 已登录并可在终端执行 `codex app-server`。

## 主导航与面板组织

### 1. 实时状态

显示 CDP 页面实际回读的客户端状态，并显示 App Server 的连接、版本、认证模式、套餐、账号额度、累计 Token、最近线程、线程模型/推理档位/状态与线程用量回执。

核心指标口径：

- **账号累计 Token**：仅在 `account/usage/read` 返回有效累计值时显示。
- **额度使用率**：来自 `account/rateLimits/read`，和上下文窗口占用不是同一个指标。
- **线程 Token 用量**：来自 `thread/tokenUsage/updated` 通知，按线程保存原始回执，不擅自转换成“账号累计”。
- **上下文占用、TPS、缓存命中率**：仅在已接入来源返回了相应数据时显示；最近会话 JSONL 遥测只作为独立的本机参考，不冒充前台线程。
- **前台线程关联**：使用 CDP 当前可见页面的 URL 路由 ID 或页面 DOM 实际观测到的会话 ID，与 App Server 的 thread ID/sessionId 匹配；必须同时通过新鲜页面观测和可见会话列表核验。若一个 sessionId 映射到多个 thread 且无法唯一确定，则显示未关联。当前页面为 `app://-/index.html` 且没有可核验会话 ID 时，明确显示未关联。

状态服务会处理断线、超时和重连。连接断开后清除实时数值；团队线程正在运行但失去连接时降为“未核验”，不会继续显示为实时运行。

### 2. 团队任务

团队页只保留五个角色的启用开关和真实执行回执，不再要求给角色手动绑定前台会话 ID。团队任务由 Codex App Server 为角色创建独立线程并发送实际轮次：

```text
规划 + 研究（并行）
        ↓ 两者均完成
实施（独立线程，可写项目目录）
        ↓ 完成
复审 + 测试（并行，只读项目）
        ↓ 完成
批次结束，归档角色报告
```

团队执行规则：

- 规划、研究、复审和测试角色只能写入批次产物目录；只有实施角色可以写入明确指定的项目工作目录及批次报告目录。
- 每个角色必须有真实 `threadId`、`turnId` 和 `turn/completed` 回执，不能以按钮点击或消息发送成功替代完成状态。
- 每个成功角色会在输出目录下生成独立 Markdown 报告；批次记录会保存角色状态、线程身份、轮次身份和报告位置。
- 前置阶段未全部成功时，后续依赖阶段被门控阻止；已完成角色的报告仍保留。失败不会被显示为成功，也不会自动重复提交不确定的角色任务。
- App Server 断线期间，运行中的角色降为未核验；不会自动重新派发，以防重复执行。

团队模式只支持 Codex App Server 托管的独立线程。ChatGPT 网页会话、没有 App Server 的桌面会话以及旧版同一会话共享简报模式不会被包装成真正的团队执行。

### 3. 连接与诊断

用于查看 CDP、App Server、Node、MCP、代理和状态新鲜度。模型/权限详情同时显示 Codex Provider ID、Base URL、模型、Responses 协议配置、API Key 环境变量是否存在和用量端点配置状态；不会读取或显示密钥值。Provider 配置读取不等于第三方中转站真实协议验收，完整边界见 `CODEX-PROVIDER-COMPATIBILITY.md`。

## MCP 功能

MCP 提供本地持久化运行状态、巡检、重试证据、进度报告、交接记录、团队配置和工作流信息。MCP 的状态读取不会凭空读取当前 App Server 进程的实时状态；实时快照由桌面代理采集并写入共享运行时。MCP 返回的数据必须保留 `source`、`status` 和 `observedAt` 等来源信息。

## 数据位置与安全边界

- 默认运行数据：`%LOCALAPPDATA%\GPTClientAssistant\data`。
- 配置和任务报告保存在助手自己的目录中，不写入 ChatGPT 会话存储。
- CDP 仅绑定 `127.0.0.1`，只访问受支持的客户端页面目标。
- App Server 通过本地子进程 stdio JSON-RPC 通信，不把登录令牌写入产品日志。
- 团队任务采用 `workspace-write` 沙箱策略并设置角色级可写目录；网络访问关闭。模型或工具仍可能要求审批时，助手不会自动批准权限请求。

## 已知限制

1. App Server 的账号/线程数据是 Codex CLI 可访问的数据，不等于 ChatGPT 网页的完整账号或前台状态。
2. 没有 URL/页面回执时，无法证明 App Server 线程就是当前桌面窗口会话；不能据此显示“当前前台模型”。
3. 桌面代理进程退出后，当前版本不会自动续接内存中的团队阶段控制器。已保存的 thread/turn ID、角色回执和 Markdown 报告会保留；重启后仍需重新连接核验，不能安全确认的执行状态显示为未核验，且不会自动重复派发。
4. Codex CLI 的 App Server 协议随版本演进，目标机器上的真实兼容性必须按随包诊断与核验流程确认。
5. ChatGPT 网页当前不支持本产品所用的 Codex App Server 团队调度接口。

## 验证

在源码根目录运行：

```bash
node --test tests/*.test.mjs desktop/*.test.mjs
```

Windows 打包脚本的专项回归：

```powershell
.\desktop\packaging\test-packaging.ps1
```

本地模拟 App Server 测试验证 JSON-RPC、账号/额度快照、线程身份、并发轮次、完成通知、阶段门控和故障隔离。模拟测试不等于真实 Windows Codex CLI 实机验收。详细证据与尚待实机确认的项目见 `PRODUCT-VERIFICATION.md`。

## 0.4.4 上下文工程与执行闭环（阶段批次）

新增独立长期记忆集合与上下文组装能力：语义/情景/程序记忆、来源与信任标记、保留期限、BM25 + OpenAI-compatible Embeddings 混合检索、预算压缩、任务 ID 隔离。Embedding 服务通过 `GCA_EMBEDDING_BASE_URL`、`GCA_EMBEDDING_API_KEY`、`GCA_EMBEDDING_MODEL` 配置；不配置时明确退化为 BM25。向量只在当前进程内缓存，最多缓存 2000 条文本向量；运行时会按最多 100 条/批处理最多 500 条记忆，不会静默声称覆盖更多。记忆与当前任务状态分开保存；任务状态只有在 taskId 精确匹配时才会加入上下文。

MCP 新增 `assistant.context.memory.save`、`assistant.context.memory.search`、`assistant.context.memory.archive`、`assistant.context.memory.supersede` 和 `assistant.context.build`。团队批次另会写入 `batch-state.json` 检查点；进程中断后只标记未核验，不自动重新派发。保存记忆必须显式提供来源与信任级别；外部内容应标记为 `untrusted`，默认不会进入检索上下文。

本版本不捆绑 Embedding 模型或向量数据库；真实向量检索需要用户配置兼容 Embeddings API，服务不可用时回退 BM25 并返回错误状态。Token 预算仍为字符长度近似，不是模型专用 tokenizer。工具执行遵循 pending/submitted/failed/submission-unverified 等状态；超时或结果不确定时禁止自动重复副作用操作，只有适配器提供“确定未提交”的外部证据后才允许显式重试。详见 `CONTEXT-ENGINEERING-0.4.4.md` 和 `CONTEXT-QUALITY-SECURITY-TOOL-EXECUTION-0.4.4.md`。
