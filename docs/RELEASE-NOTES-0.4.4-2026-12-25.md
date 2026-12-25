# GPT 客户端助手 0.4.4 — 2026-12-25 开发候选说明

<sup>状态：Draft / TEST-ONLY；不是正式稳定发行</sup>

## 本轮源码修复

- 功能总开关与单项开关进入实际运行时门禁；关闭后停止对应功能，不只是隐藏 UI。
- 状态栏指标按来源、范围、观察时间呈现；不可读取字段不填充样例值。
- 修复“更多工具与本地偏好”真实面板入口；常用操作集中为响应式操作行。
- 累计记录默认折叠；浮动面板位置持久化、拖动与视口边界约束。
- App Server 团队执行增加既有 thread/turn 只读核验、历史分页、批次检查点与不自动重派策略。
- API Key-only 认证识别：App Server `account.type=apiKey` 归一化为 `authMode=apikey`；账号累计 Token 保持不可读取，并解释 `account/usage/read` 不支持仅 API Key 登录。
- MCP memory 检索/上下文组装受真实功能开关保护；团队角色权限测试限制审批、写入目录和网络。

## 当前权威 CI

- HEAD：`3b4769c53c44f420af04df06e5e78af9d528772e`
- Run [#87 / 51727114190](https://github.com/hc1239154642-tech/GPT-/actions/runs/51727114190)
- Linux：299 tests，298 PASS、0 FAIL、1 Windows 专项 SKIP；Manifest PASS。
- Windows：299 tests，299 PASS、0 FAIL、0 SKIP；Manifest PASS。
- Windows PowerShell 语法检查 10 项 PASS；安装回滚、BAT 路径、MCP 启动器、Node.js 官方运行时校验均 PASS。
- Windows 构建产品 ZIP：95 entries；SHA-256 `17BFB9F55E6DA24C43EB8FA9CBC841F21CE3EA8137FEB8AE13D1C2E827649282`。
- Artifact digest：`sha256:51acd2a9ad73efcda5f237f1c355d370d482ca27334968feba282a7e5d108ffa`。
- [下载 TEST-ONLY 制品](https://github.com/hc1239154642-tech/GPT-/actions/runs/51727114190/artifacts/17825671469)。

## 尚未完成的真实宿主门禁

真实 Windows Codex Desktop/CDP、第三方中转站 Base URL/API Key 的 Codex CLI/App Server 认证继承、真实账号用量、五角色独立线程和 turn 回执、断线后人工恢复、用户目标机安装/升级/回滚仍待实机执行。GitHub CI 使用模拟 App Server，不代表真实宿主验收。

**结论：源码和自动化打包回归通过，真实宿主验收未完成；保持 Draft / TEST-ONLY，不标记 Stable。**
