# 当前开发基线与证据

> 快照：2026-12-25。每次继续开发必须重新读取分支、PR、HEAD、Manifest 与 Actions；本文件是本轮收据，不替代实时核验。

## 仓库与统一基线

| 项目 | 本轮核验 |
|---|---|
| 仓库 | `hc1239154642-tech/GPT-` |
| 冻结来源提交 | `5df2177cbdbcea3cb195ac33c8af64c585de6aa9` |
| 原始 Batch 2 ZIP | 保留不变 |
| 产品源码基线 | `b32cf0666eb8c53a4bacf12f0e0dffd633916eec` |
| 当前 PR HEAD | `21e5855ada5c944755e7018143f973a194b4e355` |
| PR | [#1](https://github.com/hc1239154642-tech/GPT-/pull/1)，OPEN / Draft / 未合并 |
| PR base | `baseline/gca-0.4.4-batch2` |
| PR head branch | `work/gca-0.4.4-source-extract` |

原始归档未改写，全部产品修复和回归测试都在同一冻结源码基线上累计提交。最近一次产品源码提交为 `9e2713f5d32d82225be4932f44d3363edaeacddb`，其后为 UI 回归、文档与清单同步提交；没有重置或替换产品源码基线。

## 当前 CI 收据

- Workflow：GPT Client Assistant 0.4.4 regression
- Run [#101 / 51728265387](https://github.com/hc1239154642-tech/GPT-/actions/runs/51728265387)
- checkout：`21e5855ada5c944755e7018143f973a194b4e355`
- Linux Job：SUCCESS；源码 Manifest PASS；300 tests：299 PASS、0 FAIL、1 Windows 专项 SKIP。
- Windows Job：SUCCESS；源码 Manifest PASS；300 tests：300 PASS、0 FAIL、0 SKIP。
- Windows PowerShell 语法检查：10 个脚本 PASS。
- Node.js runtime rollback：安装前保留与安装后恢复 PASS。
- BAT 相对路径检查：5 个入口 PASS。
- MCP stdio 启动器：PATH 隔离下 NVM_SYMLINK 解析与外部数据目录映射 PASS。
- Node.js v26.15.1 官方清单、官方 ZIP、SHA-256、解压回读 PASS。
- EXE 旁置 BAT 启动（中文/空格路径）PASS。
- Windows ZIP 构建与归档读取校验 PASS；95 entries。
- 产品 ZIP SHA-256：`C1463340F5E54818CB4A26EDCAF98818541F8F04C8045CD6DC03221475F83DA1`。
- Artifact digest：`sha256:e6a6a00e4adda3c93891e1dc9ad7b8ccf7630caf507c77b4a70cf7eee392c6ae`。
- [下载 Run #101 TEST-ONLY 制品](https://github.com/hc1239154642-tech/GPT-/actions/runs/51728265387/artifacts/17825824509)。

已下载并回读 Run #101 Artifact：外层 ZIP 1 项、内层产品 ZIP 95 项；两层 CRC 检查均通过。外层 Artifact digest 与内层产品 ZIP SHA-256 是不同层级摘要，不可互换。

## 本轮修复

- 001–006：功能总开关与单项开关进入真实运行时门禁；状态栏字段持久化；来源、范围、观察时间展示；浮动面板位置和视口边界；“更多工具与本地偏好”真实打开；主要操作入口集中并响应式换行；累计记录默认折叠。
- 面板刷新：心跳更新不重建未变化的状态面板 DOM，保留展开状态和滚动位置；拖动期间不触发自动回位；稳定的序列化 fallback 避免刷新抖动。
- Codex App Server：CLI 启动器发现、既有 thread/turn 只读读取、历史分页、持久化批次核验；核验不自动重派。
- 账号用量：识别 `account/read` 的 `apiKey` 认证类型；API-key-only 不支持 `account/usage/read` 时明确显示不可读取原因，不以本机线程统计替代。
- 恢复身份：批次核验同时校验 threadId 和 turnId；thread/read 身份不匹配时拒绝核销为完成，标记 `unverified`。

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
