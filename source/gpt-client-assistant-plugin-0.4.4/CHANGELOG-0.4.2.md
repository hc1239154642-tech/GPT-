# 0.4.2 大型批次整改记录

## 核心变更

- 新增 Codex App Server JSON-RPC stdio 客户端，读取账号、额度、累计用量、线程列表、加载线程和线程/轮次事件。
- 移除依赖路由 ID 的 Slash 状态探测，不再向 Composer 注入状态命令或留下斜杠。
- 将账号累计 Token、线程 Token、最近本地会话 Token 和上下文占用分开，清除断线后的过期实时指标。
- 新增 App Server 独立线程团队执行器，包含真实 thread/turn 身份、完成通知、角色报告、阶段门控、受限写入目录及失败记录。
- 规划/研究并行，实施后置，复审/测试在实施完成后并行。
- 角色执行身份不再依赖人工输入前台会话 ID；团队页删除旧绑定字段，缩减为角色开关和执行证据。
- 修正线程创建成功但本地回调失败时误报“未创建”的风险；断线后角色执行状态降为未核验。
- 明确 ChatGPT 页面观察和 Codex App Server 执行的身份边界。

## 仍需目标机器验收

- `codex app-server` 的实际可执行路径、CLI 登录状态和本机账号 API 返回形状。
- 真实账号额度/累计 Token/线程通知是否可读，以及桌面 App 当前线程是否能与页面路由关联。
- 真实五角色批次的模型执行、工作区沙箱写入限制、终端权限和产物完整性。
- Windows 安装、启动、升级、回滚和真实桌面视觉验收。

0.4.2 不声称以上实机事项已在当前 Linux 构建环境完成。

## 0.4.3 work-in-progress — PUA module upgrade

- Replaced the one-line PUA prompt preference with a modular, local-only execution protocol.
- Added selectable core, debugging, evidence, again, done-check, P7, P9, P10, and bounded-loop modules.
- Added local runtime persistence and whitelist validation for the selected module.
- Added explicit guardrails: no telemetry, no permission escalation, no coercive user-directed language, no unbounded retries, and no unverifiable completion claims.
- Preserved the existing PUA enabled/disabled setting; PUA remains disabled by default.

- Added Codex provider diagnostics for user-level config, redacted Base URL, model, Responses wire protocol, environment-key presence and usage endpoint configuration. Secret values are never read or displayed.
- Documented the CLI default-profile boundary and the need for real relay compatibility testing.
- Simplified the launcher to four primary entries (overview/team/tasks/settings) and collapsed low-frequency controls into a compact secondary group.
- Added shared theme tokens and explicit system/light/dark theme selection.


## 0.4.4 集中批次增量｜统一功能注册表

- 新增唯一功能注册表，集中定义功能 ID、分类、定位、实际效果、入口和命令契约。
- 工具栏功能勾选项由注册表生成；运行时功能 ID 校验与命令门禁复用同一来源，消除 UI/运行时名单重复维护。
- 功能开关展示具体效果说明；仅注册已有真实执行路径的功能，不把规划能力伪装成已实现开关。
- PUA 功能执行门禁与本地提示词注入开关继续保持独立。
- 新增注册表完整性、唯一 ID、命令映射和运行时门禁一致性回归。
