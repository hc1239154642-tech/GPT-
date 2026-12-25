# 当前开发基线与证据

> 本文件是 2026-12-25 当前权威快照。每次新会话必须重新核对 Git HEAD、PR、Manifest 和 Actions；SHA 与测试数字只对本次提交有效。产品源码仍基于冻结的 Batch 2 展开快照，原始 ZIP 未修改。

## 仓库与同一基线

| 项目 | 当前值 |
|---|---|
| 仓库 | `hc1239154642-tech/GPT-` |
| 默认分支 | `main`（未修改） |
| Batch 2 来源提交 | `5df2177cbdbcea3cb195ac33c8af64c585de6aa9` |
| 产品源码基线 Commit | `b32cf0666eb8c53a4bacf12f0e0dffd633916eec` |
| 开发分支 | `work/gca-0.4.4-source-extract` |
| 当前产品/仓库 HEAD | `3b4769c53c44f420af04df06e5e78af9d528772e` |
| PR | [#1](https://github.com/hc1239154642-tech/GPT-/pull/1) |
| PR base | `baseline/gca-0.4.4-batch2` |
| PR 状态 | OPEN / Draft，未合并 |

原始 Batch 2 ZIP 保留不变；展开源码位于 `source/gpt-client-assistant-plugin-0.4.4/`。本轮修改始终在同一开发分支、同一产品源码基线上进行，没有重置或替换基线。

## 最新自动化证据

- Workflow：GPT Client Assistant 0.4.4 regression
- Run：[#87 / 51727114190](https://github.com/hc1239154642-tech/GPT-/actions/runs/51727114190)
- checkout HEAD：`3b4769c53c44f420af04df06e5e78af9d528772e`
- Linux 与 Windows 两个 Job 均 SUCCESS。

| 检查 | 结果 |
|---|---|
| Linux 源码 Manifest | PASS |
| Linux Node 全量回归 | 299 tests：298 PASS、0 FAIL、1 Windows 专项 SKIP |
| Windows 源码 Manifest | PASS |
| Windows Node 全量回归 | 299 tests：299 PASS、0 FAIL、0 SKIP |
| Windows PowerShell / BAT / MCP launcher / runtime rollback | PASS |
| Windows ZIP 构建及 95 个归档条目读取校验 | PASS |

Windows 专项覆盖 10 个 PowerShell 脚本、5 个 BAT 入口、Node runtime 安装前保留与安装后回滚、PATH 隔离下 MCP stdio 启动器、官方 Node.js v26.15.1 下载清单与 SHA-256、EXE 旁置 BAT 的中文/空格路径启动。

## 当前制品身份

- Artifact：`gpt-client-assistant-plugin-0.4.4-fixed`
- [下载最新 0.4.4 TEST-ONLY 包](https://github.com/hc1239154642-tech/GPT-/actions/runs/51727114190/artifacts/17825671469)
- Artifact ID：`17825671469`
- ZIP 条目：95
- ZIP SHA-256：`17BFB9F55E6DA24C43EB8FA9CBC841F21CE3EA8137FEB8AE13D1C2E827649282`
- GitHub Artifact digest：`sha256:51acd2a9ad73efcda5f237f1c355d370d482ca27334968feba282a7e5d108ffa`
- 创建时间：2026-12-25 04:49 UTC；预计过期：2027-01-08 04:49 UTC。

ZIP 文件 SHA-256 与 GitHub 上传 Artifact digest 是不同层级的摘要，不可互换。

## 本轮新增修复

- App Server 从 `account/read` 识别 `apiKey` 认证类型；账号累计 Token 不可读取时，明确说明 API-key-only 限制，不以本机线程统计替代。
- 团队批次恢复核验同时核对 threadId 和 turnId；即使 turnId 匹配，只要 thread/read 返回的 threadId 不一致，也标记 `unverified`。
- 对应兼容性说明、来源证据和回归测试已更新。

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
