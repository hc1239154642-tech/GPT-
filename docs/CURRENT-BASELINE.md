# 当前开发基线与证据

> 快照：2026-12-25。每次继续开发必须重新读取分支、PR、HEAD、Manifest 与 Actions；本文件是本轮收据，不替代实时核验。

## 仓库与统一基线

| 项目 | 本轮核验 |
|---|---|
| 仓库 | `hc1239154642-tech/GPT-` |
| 冻结来源提交 | `5df2177cbdbcea3cb195ac33c8af64c585de6aa9` |
| 原始 Batch 2 ZIP | 保留不变 |
| 产品源码基线 | `b32cf0666eb8c53a4bacf12f0e0dffd633916eec` |
| 开发分支 HEAD | `8743249c7855df40e34dc5f1fb55d8cc8c986a52` |
| PR | [#1](https://github.com/hc1239154642-tech/GPT-/pull/1)，OPEN / Draft / 未合并 |
| PR base | `baseline/gca-0.4.4-batch2` |
| PR head branch | `work/gca-0.4.4-source-extract` |

原始归档未改写，全部源码修复和测试在同一冻结源码基线上累计提交。不得将旧 HEAD、旧 ZIP 或旧 CI 结果混作当前证据。

## 当前 CI 收据

- Workflow：GPT Client Assistant 0.4.4 regression
- Run [#90 / 51727569445](https://github.com/hc1239154642-tech/GPT-/actions/runs/51727569445)
- checkout：`8743249c7855df40e34dc5f1fb55d8cc8c986a52`
- Linux Job：SUCCESS；源码 Manifest PASS；299 tests：298 PASS、0 FAIL、1 Windows 专项 SKIP。
- Windows Job：SUCCESS；源码 Manifest PASS；299 tests：299 PASS、0 FAIL、0 SKIP。
- Windows PowerShell 语法检查：10 个脚本 PASS。
- Node.js runtime rollback：安装前保留与安装后恢复 PASS。
- BAT 相对路径检查：5 个入口 PASS。
- MCP stdio 启动器：PATH 隔离下 NVM_SYMLINK 解析与外部数据目录映射 PASS。
- Node.js v26.15.1 官方清单、官方 ZIP、SHA-256、解压回读 PASS。
- EXE 旁置 BAT 启动（中文/空格路径）PASS。
- Windows ZIP 构建与归档读取校验 PASS；95 entries。
- 产品 ZIP SHA-256：`4AEEC70C9D2A48A901DA99ECE3C165FF12658CEFF9677323A2C5AFAB62DC55F5`。
- Artifact digest：`sha256:70b219935a9ae142c77742494193e1d85d029aa152903b9ec86f5797190b6d21`。
- [下载本轮 0.4.4 TEST-ONLY 制品](https://github.com/hc1239154642-tech/GPT-/actions/runs/51727569445/artifacts/17825917807)。

Artifact 为外层 Actions 下载包；外层包含一个产品 ZIP。Artifact digest 为外层上传制品摘要，产品 ZIP SHA-256 为内层文件哈希，两者不可混用。Run #90 下载回读验证：外层 1 项、内层 95 项，两个 ZIP CRC 完整性检查通过。

## 本轮新增修复

- 从 App Server account snapshot 识别 `account.type=apiKey`，归一化为 `authMode=apikey`。
- 账号累计 Token 仍保持不可读取，不以本地线程计数填充；在 API Key-only 模式下显示明确原因：App Server 的 `account/usage/read` 账号累计用量接口不支持仅 API Key 登录。
- 账号累计用量缺失时保留接口来源与最近观测时间；未知认证类型不推断为 API Key。
- 新增运行时和 UI 回归测试，确保认证类型识别、来源说明和不可读取状态一致。

## 未关闭的真实宿主验收

CI 运行在 GitHub 托管环境并使用模拟 App Server，不能替代用户目标机验收。以下仍为 NOT_RUN / 待用户 Windows 主机：

1. 实际 Codex Desktop 版本/Profile、CDP 注入与面板视觉/交互。
2. 第三方 API 中转站 Base URL/API Key 在 Codex CLI/App Server 的真实认证继承与 Responses/SSE/Tools 兼容。
3. 真实账号用量权限和认证模式；API Key-only 不支持的账号累计用量需如实显示。
4. 五角色真实独立线程、turn/completed 回执、产物与权限沙箱。
5. 代理重启后既有 thread/turn 核验及人工恢复。
6. 用户目标机安装、升级、恢复官方客户端、卸载和回退。

**结论：当前同一源码基线的 Linux/Windows CI、299 项回归、Windows 安装回滚与 TEST-ONLY 包构建均通过；真实宿主验收尚未完成。PR 保持 Draft，不标记 Stable。**
