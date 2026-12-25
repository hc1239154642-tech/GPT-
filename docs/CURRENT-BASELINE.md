# 当前开发基线与证据

> 本文件是 2026-12-25 当前权威快照。每次新会话必须重新核对 Git HEAD、PR、Manifest 和 Actions；SHA 与测试数字只对本次提交有效。产品源码始终从冻结的 Batch 2 展开基线继续修改，原始 ZIP 未修改。

## 仓库与同一基线

| 项目 | 当前值 |
|---|---|
| 仓库 | `hc1239154642-tech/GPT-` |
| 默认分支 | `main`（未修改） |
| Batch 2 来源提交 | `5df2177cbdbcea3cb195ac33c8af64c585de6aa9` |
| 产品源码基线 Commit | `b32cf0666eb8c53a4bacf12f0e0dffd633916eec` |
| 当前已验证产品源码/包提交 | `d6de15eb44decd6b0a6e012542566f68b37ac60f` |
| 开发分支 | `work/gca-0.4.4-source-extract` |
| PR | [#1](https://github.com/hc1239154642-tech/GPT-/pull/1) |
| PR base | `baseline/gca-0.4.4-batch2` |
| PR 状态 | OPEN / Draft，未合并 |

原始 Batch 2 ZIP 保留不变；展开源码位于 `source/gpt-client-assistant-plugin-0.4.4/`。本轮所有产品改动都在同一开发分支、同一产品源码基线上完成，没有重置、替换或混用旧版本源码。

## 最新自动化证据

- Workflow：GPT Client Assistant 0.4.4 regression
- Run：[#100 / 51728241725](https://github.com/hc1239154642-tech/GPT-/actions/runs/51728241725)
- checkout HEAD：`cfaa6566d150ef11719c12c17ffcd4394b37a9ab`
- Run #100 Linux 与 Windows 两个 Job 均 SUCCESS。

| 检查 | 结果 |
|---|---|
| Linux 源码 Manifest | PASS |
| Linux Node 全量回归 | 300 tests：299 PASS、0 FAIL、1 Windows 专项 SKIP |
| Windows 源码 Manifest | PASS |
| Windows Node 全量回归 | 300 tests：300 PASS、0 FAIL、0 SKIP |
| Windows PowerShell / BAT / MCP launcher / runtime rollback | PASS |
| Windows ZIP 构建及 95 个归档条目读取校验 | PASS |

Windows 专项覆盖 10 个 PowerShell 脚本、5 个 BAT 入口、Node runtime 安装前保留与安装后回滚、PATH 隔离下 MCP stdio 启动器、官方 Node.js v26.15.1 下载清单与 SHA-256、EXE 旁置 BAT 的中文/空格路径启动。

## 当前制品身份

- Artifact：`gpt-client-assistant-plugin-0.4.4-fixed`
- [下载最新 0.4.4 TEST-ONLY 包](https://github.com/hc1239154642-tech/GPT-/actions/runs/51728241725/artifacts/17825084256)
- Artifact ID：`17825084256`
- ZIP 条目：95
- ZIP 大小：320,909 bytes
- ZIP SHA-256：`381E9580CABA3888CE20E2FB7485081C87F11E0AF43DC0D41E077720C125EAF3`
- GitHub Artifact digest：`sha256:6bae42feb3611696f9007cca50c0f967011f4d866c11334859f55e0a16f16ed9`
- 创建时间：2026-12-25 04:59 UTC；预计过期：2027-01-08 04:59 UTC。

ZIP 文件 SHA-256 与 GitHub 上传 Artifact digest 是不同层级的摘要，不可互换。

## 本轮修复

- 001–006：功能总开关与单项开关进入真实运行时门禁；状态栏字段持久化；来源、范围、观察时间展示；浮动面板位置和视口边界；“更多工具与本地偏好”真实打开；主要操作入口集中并响应式换行；累计记录默认折叠。
- Codex App Server：CLI 启动器发现、既有 thread/turn 只读读取、历史分页、持久化批次核验；核验不自动重派。
- 账号用量：识别 `account/read` 的 `apiKey` 认证类型；API-key-only 不支持 `account/usage/read` 时明确显示不可读取原因，不以本机线程统计替代。
- 恢复身份：批次核验同时校验 threadId 和 turnId；thread/read 身份不匹配时拒绝核销为完成，标记 `unverified`。
- 面板刷新：心跳更新不重建未变化的状态面板 DOM，保留展开状态和滚动位置；拖动期间不触发自动回位；刷新 fallback 使用确定性值，避免心跳造成抖动。

## 仍未关闭的真实宿主门禁

GitHub CI 使用自动化测试和模拟 App Server，不能代替用户目标机器。以下仍为 NOT_RUN / 待实机验证：

1. 用户实际 Windows Codex Desktop 版本、Profile、CDP 连接和面板交互。
2. 第三方 API 中转站 Base URL/API Key 的 CLI 认证继承，以及真实 Responses、SSE、Tools、Structured Outputs 兼容性。
3. 目标机 Codex CLI 安装路径、登录状态、App Server 启动、重连与账号数据读取。
4. 真实账号额度、累计 Token、线程通知及字段来源/新鲜度；API-key-only 模式下账号累计 Token 按接口限制显示不可读取。
5. 五角色真实独立线程创建、turn 执行、完成回执、结果文件读取和权限沙箱。
6. 代理中断/重启后读取既有 thread/turn，由用户决定后续操作；不得自动重复派发不确定任务。
7. 目标机安装、升级、回滚、恢复官方客户端和真实 UI 验收。

**结论：当前源码 Manifest、Linux/Windows 自动化回归与 Windows 打包均通过；目标机器真实宿主验收仍未关闭。版本继续保持 TEST-ONLY / Draft，不标记 Stable。**
