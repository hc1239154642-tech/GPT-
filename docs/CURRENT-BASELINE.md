# 当前开发基线与证据

> 本文件记录 2026-12-25 本轮产品代码的最后一次完整验证。新会话仍须重新核对 Git HEAD、PR、Manifest 与 Actions。产品源码以冻结 Batch 2 展开基线为唯一来源，原始 ZIP 保持不变。

## 仓库与同一源码基线

| 项目 | 当前值 |
|---|---|
| 仓库 | `hc1239154642-tech/GPT-` |
| 默认分支 | `main`（未修改） |
| Batch 2 来源提交 | `5df2177cbdbcea3cb195ac33c8af64c585de6aa9` |
| 产品源码原始基线 | `b32cf0666eb8c53a4bacf12f0e0dffd633916eec` |
| 最后一次产品代码/测试提交 | `eb280d18004bf273f13941a3079ee11a4523c576` |
| 开发分支 | `work/gca-0.4.4-source-extract` |
| PR | [#1](https://github.com/hc1239154642-tech/GPT-/pull/1) |
| PR base | `baseline/gca-0.4.4-batch2` |
| PR 状态 | OPEN / Draft，未合并 |

产品源码位于 `source/gpt-client-assistant-plugin-0.4.4/`。根目录文档后续更新不改变产品源码子树；原始 Batch 2 ZIP、基线 Manifest 和历史失败证据均保留。

## 最新完整自动化证据

- Workflow：GPT Client Assistant 0.4.4 regression
- Run：[#123 / 51740150036](https://github.com/hc1239154642-tech/GPT-/actions/runs/51740150036)
- checkout HEAD：`eb280d18004bf273f13941a3079ee11a4523c576`
- Linux 与 Windows 两个 Job 均 SUCCESS。

| 检查 | 结果 |
|---|---|
| Linux 源码 Manifest | PASS |
| Linux Node 全量回归 | 304 tests：303 PASS、0 FAIL、1 Windows 专项 SKIP |
| Windows 源码 Manifest | PASS |
| Windows Node 全量回归 | 304 tests：304 PASS、0 FAIL、0 SKIP |
| Windows PowerShell / BAT / MCP launcher / runtime rollback | PASS |
| Windows ZIP 构建及 95 个归档条目读取校验 | PASS |

Windows 专项覆盖 10 个 PowerShell 脚本、5 个 BAT 入口、Node runtime 安装前保留与安装后回滚、PATH 隔离下 MCP stdio 启动器、官方 Node.js v26.15.1 下载清单与 SHA-256、EXE 旁置 BAT 的中文/空格路径启动。

## 当前 TEST-ONLY 制品

- Artifact：`gpt-client-assistant-plugin-0.4.4-fixed`
- [下载最新 0.4.4 TEST-ONLY 包](https://github.com/hc1239154642-tech/GPT-/actions/runs/51740150036/artifacts/17831275147)
- Artifact ID：`17831275147`
- 产品 ZIP 条目：95
- 产品 ZIP SHA-256：`4AA956ECBB48590DBB9A56385E78D7E8AE7CC636FB8520607983A8C6125FB64D`
- GitHub Artifact 上传包大小：326,657 bytes
- GitHub Artifact digest：`sha256:5baeb5aafde2480c94211bd8029a31d25749de5ae7bc24c56ac3c4281ce9b49b`
- 创建时间：2026-12-25 06:32 UTC；预计过期：2027-01-08 06:32 UTC。

产品 ZIP SHA-256 与 GitHub 上传 Artifact digest 是不同层级的摘要，不可互换。

## 本轮面板稳定性修复

- UI 版本升级为 `0.4.4-context-ui-2`，安装新版时替换旧面板实例。
- 删除 `focusout` 无条件触发的延迟重绘；焦点移动不再触发面板重建。
- 后台状态变化不再替换当前打开的面板 DOM；展开行、输入状态和滚动位置不会被心跳刷新打断。
- 剩余时间、轮次和步骤在现有 DOM 节点中更新；其他快照数据变化显示刷新提示，由用户显式刷新或切换视图时更新。
- 同一面板入口再次点击改为刷新，不再把内容区折叠为空。
- 更多工具与状态视图共享一个浮动窗口锚点；切换内容、Composer 位置变化和后台心跳不再让窗口跳位。
- 新任务启动回执确认与面板渲染解耦，避免稳定面板策略阻断草稿清理。
- 新增回归覆盖：展开状态与节点身份、滚动位置、实时计数更新、显式刷新、同视图重复点击、工具视图后台更新、内容切换位置稳定及旧 UI 版本替换。

## 统一功能注册表增量

- `desktop/feature-gates.mjs` 成为当前可执行功能的唯一注册表；稳定 ID、类别、定位、实际效果、入口和命令契约由同一处定义。
- 工具栏单项勾选项由注册表动态生成，界面显示功能类别、名称和具体效果；功能 ID 校验、运行时门禁和命令映射复用注册表，不再分别维护功能名单。
- 当前可独立启停的五项真实能力：巡检与任务管理、团队协作、交接与恢复、记忆与上下文、PUA 执行策略。每项显示实际效果说明。
- PUA 命令门禁与本地 PUA 提示词注入开关保持独立；关闭功能不删除历史数据，重新开启不自动重派不确定任务。
- 未形成执行闭环的向量数据库、语义重排序、自动调度和后台 Agent 规划项不伪装成可用开关。

## 既有功能范围

- 001–006：功能总开关与单项门禁、状态栏字段持久化及数据来源、更多工具面板、响应式操作入口、累计记录折叠、浮动面板拖动与边界约束。
- Codex App Server：CLI 启动器发现、既有 thread/turn 只读读取、历史分页、持久化批次核验；核验不自动重派。
- 账号用量：识别 `account/read` 的 `apiKey` 认证类型；API-key-only 不支持 `account/usage/read` 时明确显示不可读取原因，不以本机线程统计替代。
- 恢复身份：批次核验同时校验 threadId 和 turnId；thread/read 身份不匹配时标记 `unverified`，不核销为完成。

## 仍未关闭的真实宿主门禁

GitHub CI 使用自动化测试和模拟 App Server，不能代替目标机器验收。以下仍为 NOT_RUN / 待实机验证：

1. 用户实际 Windows Codex Desktop 版本、Profile、CDP 连接和面板交互。
2. 第三方 API 中转站 Base URL/API Key 的 CLI 认证继承，以及真实 Responses、SSE、Tools、Structured Outputs 兼容性。
3. 目标机 Codex CLI 安装路径、登录状态、App Server 启动、重连与账号数据读取。
4. 真实账号额度、累计 Token、线程通知及字段来源/新鲜度；API-key-only 模式下账号累计 Token 按接口限制显示不可读取。
5. 五角色真实独立线程创建、turn 执行、完成回执、结果文件读取和权限沙箱。
6. 代理中断/重启后读取既有 thread/turn，由用户决定后续操作；不得自动重复派发不确定任务。
7. 目标机安装、升级、回滚、恢复官方客户端和真实 UI 验收。

**结论：Run #123 对应源码 Manifest、Linux/Windows 自动化回归、Windows 安装回滚和 95 项打包均通过；真实宿主验收仍未关闭。版本保持 TEST-ONLY / Draft，不标记 Stable。**
