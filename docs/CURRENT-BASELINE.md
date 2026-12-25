# 当前开发基线与证据

> 本文件记录 2026-12-25 本次核验快照。每次开发会话必须重新读取 GitHub 分支、PR、Commit、文件树、Manifest 和最新 Actions；不得把本文件中的 SHA 永久当作未来基线。产品源码基线为 b32；其后的提交只修改仓库根目录 README、AGENTS.md 和 docs/，不改变产品源码子树。Run #81 已在 PR head 092 上重新执行完整 CI。

## 仓库与分支

| 项目 | 本次核验值 |
|---|---|
| 仓库 | `hc1239154642-tech/GPT-` |
| 默认分支 | `main` |
| 本次核验的 main HEAD | `146b7e2db34eb8df8857ffe16bc9cc204881a824` |
| 冻结的 Batch 2 来源提交 | `5df2177cbdbcea3cb195ac33c8af64c585de6aa9` |
| 开发分支 | `work/gca-0.4.4-source-extract` |
| 产品源码基线 Commit | `b32cf0666eb8c53a4bacf12f0e0dffd633916eec` |
| 本次核验的 PR head | `09285290d364900bdcf17b6a6a8ab456c3534098` |
| PR | [#1](https://github.com/hc1239154642-tech/GPT-/pull/1) |
| PR 状态 | OPEN / Draft，未合并 |
| PR base | `baseline/gca-0.4.4-batch2` |
| PR head | `work/gca-0.4.4-source-extract` |

main 保持原样；原始 ZIP 保留在仓库。解压后的源码在开发分支 `source/gpt-client-assistant-plugin-0.4.4/` 下。PR 是针对冻结的 Batch 2 基线，不是直接向 main 合并。

## 当前产品源码与仓库文档 CI

- Workflow：`GPT Client Assistant 0.4.4 regression`
- Run：[#81 / 51725397909](https://github.com/hc1239154642-tech/GPT-/actions/runs/51725397909)
- 触发：push
- checkout HEAD：`09285290d364900bdcf17b6a6a8ab456c3534098`
- 总结：Linux 与 Windows 两个 Job 均 SUCCESS。

| 检查 | 结果 |
|---|---|
| Linux 源码 Manifest | PASS |
| Linux Node 全量回归 | 296 tests：295 PASS、0 FAIL、1 SKIP |
| Windows 源码 Manifest | PASS |
| Windows Node 全量回归 | 296 tests：296 PASS、0 FAIL、0 SKIP |
| Windows PowerShell 打包/安装回滚 | PASS |
| Windows ZIP 构建与归档读取校验 | PASS |

Linux 唯一跳过项是 Windows 专项测试；Windows 运行完整 296 项，无跳过。测试使用仓库中的自动化测试与模拟 App Server，不是用户目标机器的真实 Codex 账号/模型执行。

## 制品身份

- Artifact 名称：`gpt-client-assistant-plugin-0.4.4-fixed`
- [GitHub Actions 制品](https://github.com/hc1239154642-tech/GPT-/actions/runs/51725397909/artifacts/17823844732)
- Artifact ID：`17823844732`
- ZIP 条目：95
- ZIP SHA-256：`2CD0E8982630295640574728165AD4A06E60320D1ACDD4E9644D5E892B283157`
- Artifact digest：`sha256:ce029dd29b734af02f609e66f1fc2a9ad06d84acaca3246e9d9e62c11c4d3f9b`
- 创建时间：2026-12-25 04:35 UTC
- 预计过期：2027-01-08 04:35 UTC

ZIP SHA-256 是工作流构建文件的哈希；Artifact digest 是 GitHub 上传制品的摘要，两者用途不同，不应互换。

## 未关闭的真实宿主门禁

以下事项没有被上述 CI 代替，当前仍为 NOT_RUN / 待目标机器验证：

1. 用户实际 Windows 机器上的 Codex Desktop 版本、Profile、CDP 连接和工具条 UI。
2. 用户第三方 API 中转站 Base URL/API Key 在 Codex CLI 中的实际认证继承与 Responses/SSE/Tools 等协议兼容。
3. 目标机器 Codex CLI 安装路径、登录状态、App Server 启动和重连。
4. 真实账号额度、累计 Token、线程通知及字段来源/新鲜度。
5. 五角色真实独立线程创建、turn 执行、完成回执、角色报告读取和权限沙箱。
6. 桌面代理中断/重启后，读取已有 thread/turn 并由用户决定下一步；不得自动重复派发不确定任务。
7. 目标机安装、升级、恢复官方客户端、卸载与真实面板交互验收。

**当前结论：源码与 GitHub CI/Windows 打包自动化通过；目标机器真实宿主验收尚未关闭。版本继续保持 TEST-ONLY / Draft。**
