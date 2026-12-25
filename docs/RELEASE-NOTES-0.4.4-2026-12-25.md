# GPT 客户端助手 0.4.4 — 2026-12-25 开发候选说明

<sup>状态：Draft / TEST-ONLY；不是正式稳定发行</sup>

## 本轮范围

- 总开关和单项功能开关进入真实运行时门禁；关闭后停止对应功能，配置入口仍可重新启用。
- 状态栏字段开关、来源/范围/观察时间展示和持久化回归；账号累计 Token 不使用本机线程数据冒充。
- “更多工具与本地偏好”真实打开；主要操作入口集中并支持响应式换行。
- 累计记录默认折叠；浮动面板独立保存位置、标题栏拖动和边界约束。
- 修复后台心跳反复重建面板导致的闪烁/折叠重置；未变化的面板 DOM 不重建，数据更新时保留展开状态和滚动位置；拖动期间不覆盖用户实时坐标。
- Codex CLI 启动器发现覆盖显式环境变量、Windows 独立安装位置、CODEX_HOME 和 PATH。
- App Server 增加既有 thread/turn 只读读取、轮次历史分页和持久化批次核验；核验不会自动重新派发角色，并校验 threadId/turnId 身份。
- API-key-only 认证识别；账号累计 Token 不可读取时说明 `account/usage/read` 限制，不以本地线程统计冒充。
- MCP 记忆检索/上下文组装执行 memory 功能门禁；团队角色权限测试验证不自动审批、限定写入目录和关闭网络。

## 最新自动化回归

- Run [#101](https://github.com/hc1239154642-tech/GPT-/actions/runs/51728265387)，checkout `21e5855ada5c944755e7018143f973a194b4e355`。
- Linux：300 tests，299 PASS、0 FAIL、1 Windows 专项 SKIP；Manifest PASS。
- Windows：300 tests，300 PASS、0 FAIL、0 SKIP；Manifest PASS。
- Windows PowerShell/BAT/MCP launcher/runtime rollback：PASS。
- ZIP：95 entries，SHA-256 `C1463340F5E54818CB4A26EDCAF98818541F8F04C8045CD6DC03221475F83DA1`；Artifact digest `sha256:e6a6a00e4adda3c93891e1dc9ad7b8ccf7630caf507c77b4a70cf7eee392c6ae`。
- [下载最新 TEST-ONLY 包](https://github.com/hc1239154642-tech/GPT-/actions/runs/51728265387/artifacts/17825824509)。

## 未完成的发布门禁

真实 Windows Codex Desktop/CDP UI、目标机 Codex CLI 登录与 App Server 启动/重连、第三方 API 中转认证继承、真实账号用量、五角色独立线程/turn 回执、代理重启后人工恢复、目标机安装升级和完整回滚仍待实机执行。CI 使用模拟 App Server，不代表真实宿主验收。

**结论：源码和自动化打包回归通过，真实宿主验收未完成；保持 Draft / TEST-ONLY，不标记 Stable。**
