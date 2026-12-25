# GPT 客户端助手 0.4.2 产品化核验记录

## 1. 核验基线与范围

- 本轮唯一源码基线：用户上传的 `gpt-client-assistant-plugin-0.4.1-multi-agent-workflow-final.zip`。
- 基线包未包含 Git 元数据和 `AGENTS.md`。本轮在解压工作副本上修改；没有创建 Git commit，也没有声称已同步远程仓库。
- 产品版本更新为 `0.4.2`。本轮重点是 GPT/Codex 状态来源重建、真实 App Server 线程团队执行、断线与不确定回执隔离、界面和安装诊断口径统一。
- 产品包含 Windows BAT/EXE 安装入口，但本轮运行环境为 Linux；没有执行 Windows PowerShell 安装/卸载脚本，也没有连接真实 Windows Codex CLI。

## 2. 本轮多轮整改记录

### 第一轮：核心协议与执行器

- 新增 `desktop/codex-app-server.mjs`：启动本机 `codex app-server`，以 stdio JSONL/JSON-RPC 连接；执行初始化握手、请求编号和超时管理、通知接收、账号/额度/Token/线程快照、真实 thread/turn 身份与执行结果收集。
- 新增 `desktop/codex-team-orchestrator.mjs`：规划与研究并行，前置结果完成后启动实施，实施完成后并行复审与测试；为角色建立独立线程和轮次，保存 Markdown 角色报告。
- 新增 `tests/fixtures/fake-codex-app-server.mjs`，用于在无 Codex CLI 的环境模拟协议回执。

### 第二轮：生产链路接入

- 将 App Server 生命周期接入 `desktop/toolbar-agent.mjs`，并通过 `desktop/runtime.mjs` 的共享状态向工具条与 MCP 暴露带来源、状态和时间戳的快照。
- 修正 Token 指标口径：账号累计 Token 只接受 App Server 账号 usage；线程 token 通知独立保存；不再将上下文已用量冒充累计 Token。
- 状态采集不再向 Composer 插入 `/` 命令读取状态，避免留下斜杠或修改用户草稿。
- 工具条收敛为实时状态、团队任务、连接与诊断三个主入口；移除旧团队模式中无法获得实际执行回执的共享简报派单入口和人工角色会话绑定控件。
- 团队角色的“已启动”必须具有宿主返回的 threadId/turnId；“已完成”必须具有 `turn/completed` 终态事件。

### 第三轮：交叉审查与故障注入

- App Server 连接断开时清除账号实时数值；正在执行的团队角色变为“未核验”，不再维持过期运行状态。
- 当前会话匹配仅接受新鲜 CDP 观测和可见会话集合；当 `app://` 页面没有 URL 会话 ID 时，允许用该页面 DOM 实际观测到的会话 ID 匹配 App Server 线程，并在匹配成功时用 `thread/resume` 建立读取订阅，不发送新轮次。
- 启动请求超时、创建线程后轮次启动回执丢失、执行中断线和轮次超时均按“未核验”处理，不冒充确定失败，也不允许自动重复派发。
- 已收到真实轮次完成回执的角色，即使本地状态回写失败也保留“已完成”，单独记录追踪告警。
- 角色报告归档失败会阻止下游依赖阶段，但不会篡改宿主已完成的事实。
- 首阶段全部角色均无法启动或无法核验时，后续角色统一记为阶段阻止，不能留下空白状态。
- 规划/研究/复审/测试角色只允许向本批次报告目录写入；实施角色仅允许写入用户明确指定的项目目录和本批次目录。团队沙箱关闭网络访问，宿主审批请求默认拒绝而不是自动授权。

### 收束轮：版本、文档和安装诊断

- 统一 `server.mjs`、`plugin.json`、安装诊断和测试预期为 0.4.2。
- 更新 README、架构说明、桌面说明、Windows 安装说明与 SKILL 能力边界。
- 新增 `CHANGELOG-0.4.2.md`，重写本核验记录，明确区分模拟协议测试和 Windows 实机验收。

## 3. 自动化回归结果

本轮最终执行：

```bash
find . -name '*.mjs' -not -path './node_modules/*' -print0 | xargs -0 -n1 node --check
node --test tests/*.test.mjs desktop/*.test.mjs
```

结果：

- `.mjs` 语法检查：全部通过。
- Node 测试总数：211。
- 通过：210。
- 失败：0。
- 跳过：1（Windows MCP batch launcher 测试，测试环境不是 Windows）。
- 新增 App Server/团队执行专项测试：14 项通过，包含真实 thread/turn 身份回执的模拟、并行角色执行、阶段门控、启动超时、断线后未核验、状态回写失败保护和失败角色隔离。

自动化结果证明本地模拟协议、运行时和团队控制流符合测试契约；不证明目标 Windows 机器的实际 Codex CLI 登录、账号权限和 App Server 版本兼容。

## 4. 交付能力与数据口径

| 能力 | 0.4.2 行为 | 来源/证据 |
|---|---|---|
| 账号身份/套餐 | 有 App Server 回执时展示；接口错误时显示不可读取 | `account/read` |
| 额度窗口 | 展示使用百分比、窗口时长及重置时间 | `account/rateLimits/read` |
| 账号累计 Token | 仅使用账号累计 usage 字段 | `account/usage/read` |
| 最近线程 | 展示 App Server 可读线程；不等同当前前台会话 | `thread/list` |
| 已加载线程 | 单独展示，不能当成全部前台会话 | `thread/loaded/list` |
| 线程状态与 Token | 以线程级通知更新 | `thread/status/changed`、`thread/tokenUsage/updated` |
| 当前桌面线程关联 | 只有 CDP 可见会话身份与 App Server thread/session 身份匹配才关联 | 双来源匹配 |
| 团队角色启动 | 必须保存真实 threadId/turnId | `thread/start`、`turn/start` |
| 团队角色完成 | 必须收到轮次终态事件 | `turn/completed` |
| 角色结果 | 独立 Markdown 报告，批次目录隔离 | 本地报告文件 + 线程/轮次身份 |
| 断线恢复 | 显示未核验，不自动重派可能已执行的任务 | App Server 断线事件与持久运行时 |

## 5. 未完成项及真实宿主边界

以下事项明确未标记为 PASS：

1. **真实 Windows Codex CLI 连接**：本轮构建环境没有 `codex` CLI，也没有 Windows MSIX 桌面宿主，未能验证用户机器上的登录态、实际 App Server 版本和账户 API 权限。
2. **当前前台会话自动关联**：目标桌面页面可能是 `app://-/index.html`，若页面没有可验证会话 ID，就不能断言 App Server 列出的某个线程是当前前台会话。产品会明确显示未关联。
3. **ChatGPT 网页后台团队调度**：本产品团队执行使用 Codex App Server 管理的独立线程；这不等于 ChatGPT 网页会话的子 Agent 接口。网页模式不显示为已接通团队执行。
4. **进程重启后的团队自动续跑**：thread/turn ID、角色状态和报告会持久化，但当前批次阶段控制器是内存态；代理进程重启后不会自动恢复或重复提交。用户需要核对既有线程和结果后再决定下一步。
5. **Windows 安装生命周期**：当前环境没有 PowerShell，因此未执行 `desktop/packaging/test-packaging.ps1`、BAT 安装、升级、卸载和 MSIX 恢复实机测试。交付包包含原安装入口与本轮更新的诊断脚本，但不能把这些目标机项目写成已通过。
6. **指标范围**：App Server 不返回的 TPS、缓存命中率、上下文总窗口容量等仍保持不可读取，不用推测值补齐。

## 6. 首次启用步骤

1. 在目标 Windows 机器安装并登录 Codex CLI，确认终端中可运行 `codex app-server`。
2. 若命令不在助手进程 PATH 中，设置 `GCA_CODEX_COMMAND` 指向 CLI 可执行文件后再启动助手。
3. 安装并启动 0.4.2，运行 `配置与诊断.bat`，检查 App Server 连接、CDP 和共享运行时状态。
4. 先打开实时状态，确认账号/额度/线程字段带有来源和更新时间；如未连接，先根据诊断原因修复，不要把“不可读取”当作额度为零。
5. 首次团队试运行只启用 planner/researcher，并指定独立输出目录；核实两个真实 threadId、turnId 和 Markdown 结果后，再扩大角色范围。
6. 首次启用 implementer 时必须明确指定项目工作目录，并确认目标文件已纳入备份或版本控制。复审/测试会在实施角色真实完成后再启动。

## 7. 官方协议依据

Codex App Server 官方文档说明其为富客户端集成接口，使用 stdio JSONL 上的 JSON-RPC，初始化后创建 thread/turn 并接收流式事件；同时列出 `account/rateLimits/read`、`account/usage/read` 等账号接口，以及 workspace-write sandbox 的可写根目录配置：

- https://learn.chatgpt.com/docs/app-server

协议版本随本机 Codex CLI 更新，因此首次在目标 Windows 机器启用时，仍需用其实际 CLI 版本完成兼容性核验。
