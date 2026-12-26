# 验收标准与验证证据

## 验收状态定义

| 状态 | 含义 |
|---|---|
| PASS | 指定环境、指定 Commit 的测试和证据满足该项验收 |
| FAIL | 已运行且出现可复现失败 |
| BLOCKED | 有明确环境、权限或外部依赖阻断 |
| NOT_RUN | 本轮没有执行，不能推定通过 |
| UNVERIFIED | 有持久化记录，但当前无法确认宿主实时状态 |
| N/A | 明确不适用于该环境，并记录理由 |

## 当前批次功能验收范围

| ID | 功能目标 | 自动化验证重点 |
|---|---|---|
| 001 | 总开关/单项开关真正关闭功能 | 后台动作门禁、资源清理、重新启用路径 |
| 002 | 状态数据真实且有来源 | source/scope/observedAt、不可读字段、账号与线程 Token 分离 |
| 003 | 状态栏字段开关可用 | 勾选、组合启用、重渲染、重启持久化 |
| 004 | 面板锚点不遮挡状态栏 | 视口边界、缩放/尺寸变化、位置持久化与恢复 |
| 005 | 更多工具与本地偏好可打开 | 打开、关闭、重开、状态保持和错误暴露 |
| 006 | 工具入口同一行且自适应 | 响应式换行、窄屏溢出、折叠配置与累计记录 |
| 007 | Codex App Server 线程/轮次核验 | 真实身份、分页历史、状态核验、禁止不确定重派 |
| 008 | 上下文记忆与混合检索 | 来源/信任、BM25/向量降级、taskId 隔离 |
| 009 | 工具执行副作用安全 | attemptId、pending/unknown、超时不重复提交 |
| 010 | Windows 安装与恢复 | 安装、Node 运行时、诊断、恢复官方客户端、卸载 |
| 011 | 团队角色安全边界 | workspace-write、writableRoots、networkAccess=false、审批不自动授权 |
| 012 | 文档/制品身份一致 | Commit、Manifest、Actions、ZIP SHA-256、Artifact digest |

## 可重复自动化命令

源码目录：`source/gpt-client-assistant-plugin-0.4.4`

```bash
node --test tests/*.test.mjs desktop/*.test.mjs
```

Windows PowerShell：

```powershell
.\desktop\packaging\test-packaging.ps1
```

CI 还会校验 `SOURCE-MANIFEST.sha256`，在 Windows Runner 上恢复 Git 中的精确字节后再验证，并生成 ZIP。任何源码或受 Manifest 管理的文档修改后，都必须更新清单并重跑 CI。

## 当前已取得的 CI 证据

当前精确结果、Commit、Run ID、ZIP SHA-256 和 Artifact digest 统一维护在 [CURRENT-BASELINE.md](CURRENT-BASELINE.md)。本次快照：Linux 296 项（295 PASS、0 FAIL、1 Windows 专项 SKIP）；Windows 296 项（296 PASS、0 FAIL、0 SKIP）；Windows 打包/回滚与 ZIP 归档读取校验 PASS。

## 仍需真实目标机器验收

CI 中的 App Server 是测试夹具，不能证明真实账号/CLI/中转站。以下必须在用户目标机器执行：

- Codex Desktop 实际版本、Profile、CDP 注入和工具条布局；
- Codex CLI 安装/登录、App Server 启动、重连和实际认证继承；
- 用户 API 中转站 Base URL/API Key 的 Responses、SSE、Tools 等实际协议兼容；
- 账号额度/累计 Token 与线程通知真实可读性；
- 五角色独立线程真实创建、轮次执行、完成回执、产物写入和失败隔离；
- 断线/代理重启后的历史 thread/turn 核验与人工恢复；
- 安装升级、恢复官方客户端、卸载及真实交互体验。

这些事项在取得目标机原始回执前保持 NOT_RUN/BLOCKED，不得以 CI PASS 替代。
