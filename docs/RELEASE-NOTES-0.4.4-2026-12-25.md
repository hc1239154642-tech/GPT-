# GPT 客户端助手 0.4.4 — 2026-12-25 开发候选说明

<sup>状态：Draft / TEST-ONLY；不是正式稳定发行</sup>

## 本轮范围

本轮围绕 001–006 界面与功能控制整改，并继续补强 Codex App Server 团队执行闭环：

- 总开关和单项功能开关进入真实运行时门禁，不再仅隐藏 UI；关闭后停止对应功能，配置入口仍可重新启用。
- 状态栏字段开关、来源/范围/观察时间展示和持久化回归；账号累计 Token 不使用本机线程数据冒充。
- 修复“更多工具与本地偏好”面板入口；主要操作入口集中并支持响应式换行。
- 累计记录默认折叠；浮动面板独立保存位置、标题栏拖动和边界约束。
- Codex CLI 启动器发现覆盖显式环境变量、Windows 独立安装位置、CODEX_HOME 和 PATH。
- App Server 增加既有 thread/turn 只读读取、轮次历史分页和持久化批次核验；核验不会自动重新派发角色。
- MCP 记忆检索/上下文组装执行 memory 功能门禁；团队角色权限测试验证不自动审批、限定写入目录和关闭网络。

## 自动化回归

当前权威结果见仓库 [CURRENT-BASELINE.md](../../docs/CURRENT-BASELINE.md)：

- Linux：296 tests，295 PASS、0 FAIL、1 Windows 专项 SKIP。
- Windows：296 tests，296 PASS、0 FAIL、0 SKIP。
- Linux/Windows 源码 Manifest 校验：PASS。
- Windows PowerShell 打包/安装回滚：PASS。
- ZIP 生成及 95 个条目完整读取：PASS。

## 制品

- GitHub Actions Run：[#76](https://github.com/hc1239154642-tech/GPT-/actions/runs/51722847948)
- Artifact：`gpt-client-assistant-plugin-0.4.4-fixed`
- ZIP SHA-256：`4E5B8DE6839473616042387DEE6D3D03D41DEEE6C584C82FECE351AFE4A5939B`
- Artifact digest：`sha256:ec31558cf146dcd3739a9d1a893c15a065df143d7f9cc78b754cd2e6dc39e60b`

## 未完成的发布门禁

- 真实 Windows Codex Desktop/CDP UI 验收。
- 目标机 Codex CLI 登录、App Server 启动和断线重连。
- 第三方 API 中转站 Base URL/API Key 的实际认证继承与 Responses/SSE/Tools 兼容。
- 真实账号级用量、线程回执和五角色模型执行。
- 真实代理重启后的线程核验、人工恢复与完整安装回退流程。

CI 使用模拟 App Server 测试夹具；CI 全绿只证明对应自动化范围。以上实机事项没有回执前，0.4.4 保持 TEST-ONLY / Draft，不标记 Stable。
