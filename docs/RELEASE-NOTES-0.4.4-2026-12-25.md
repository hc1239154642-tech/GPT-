# GPT 客户端助手 0.4.4 — 2026-12-25 开发候选说明

<sup>状态：Draft / TEST-ONLY；不是正式稳定发行</sup>

## 本轮范围

本轮围绕 001–006 界面与功能控制整改，并继续补强 Codex App Server 团队执行闭环：

- 总开关和单项功能开关进入真实运行时门禁；关闭后停止对应功能，配置入口仍可重新启用。
- 状态栏字段开关、来源/范围/观察时间展示和持久化回归；账号累计 Token 不使用本机线程数据冒充。
- 修复“更多工具与本地偏好”面板入口；主要操作入口集中并支持响应式换行。
- 累计记录默认折叠；浮动面板独立保存位置、标题栏拖动和边界约束。
- 修复状态面板在后台心跳下反复重建导致闪烁、折叠区复位的问题；无实质数据变化不重建内容，数据更新时保留展开状态和滚动位置；拖动期间不覆盖用户实时坐标。
- 心跳刷新不重建未变化的状态面板 DOM，保留展开区和滚动位置；拖动期间不会自动回位。
- Codex CLI 启动器发现覆盖显式环境变量、Windows 独立安装位置、CODEX_HOME 和 PATH。
- App Server 增加既有 thread/turn 只读读取、轮次历史分页和持久化批次核验；核验不会自动重新派发角色。
- 批次核验增加 threadId 与 turnId 双重身份核对，thread/read 身份不匹配时拒绝核销为完成。
- App Server 账号累计 Token 按认证能力显示；API-key-only 认证不支持 account/usage/read 时明确说明原因。
- MCP 记忆检索/上下文组装执行 memory 功能门禁；团队角色权限测试验证不自动审批、限定写入目录和关闭网络。

## 自动化回归

权威结果见仓库 [CURRENT-BASELINE.md](../../docs/CURRENT-BASELINE.md)：

- Linux：300 tests，299 PASS、0 FAIL、1 Windows 专项 SKIP。
- Windows：300 tests，300 PASS、0 FAIL、0 SKIP。
- Linux/Windows 源码 Manifest 校验：PASS。
- Windows PowerShell/BAT/MCP launcher/runtime rollback：PASS。
- ZIP 生成及 95 个条目完整读取：PASS。

## 最新制品

- GitHub Actions Run：[#98](https://github.com/hc1239154642-tech/GPT-/actions/runs/51728050599)
- Artifact：`gpt-client-assistant-plugin-0.4.4-fixed`
- [下载最新 TEST-ONLY 包](https://github.com/hc1239154642-tech/GPT-/actions/runs/51728050599/artifacts/17824999103)
- ZIP SHA-256：`5945DF2830112C3B7C6C55CCDE90D759313738265061B148BD1087F39BEBABC8`
- Artifact digest：`sha256:b4d1bc51c8040d472aaf10196e79fc3acc36c50052b4268b524b663dc4084451`

## 未完成的发布门禁

- 真实 Windows Codex Desktop/CDP UI 验收。
- 目标机 Codex CLI 登录、App Server 启动和断线重连。
- 第三方 API 中转站 Base URL/API Key 的实际认证继承与 Responses/SSE/Tools 兼容。
- 真实账号级用量、线程回执和五角色模型执行。
- 真实代理重启后的线程核验、人工恢复与完整安装回退流程。

CI 使用模拟 App Server 测试夹具；CI 全绿只证明对应自动化范围。API-key-only 登录不能读取 App Server 的账号累计 Token 汇总，界面会显示不可读取原因，不以线程累计替代。以上实机事项没有回执前，0.4.4 保持 TEST-ONLY / Draft，不标记 Stable。
