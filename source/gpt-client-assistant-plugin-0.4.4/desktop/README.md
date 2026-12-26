# Windows 桌面工具条 0.4.4

桌面代理包含两个独立适配器：CDP 负责受支持页面的只读观察和受约束 UI 操作；Codex App Server 负责 Codex CLI 的账号/线程状态读取以及独立线程团队执行。两者的会话身份不能互相推断。

## 启动与安装

产品化安装包入口见 `packaging/README.zh-CN.md`。源码目录也可在 Windows PowerShell 中运行：

```powershell
.\launch-with-toolbar.ps1
```

脚本检查 Node.js、`OpenAI.Codex` MSIX、应用身份和 CDP 端口。若客户端已经运行，脚本会先要求确认是否关闭进程。请先保存草稿。桌面代理的 CDP 仅绑定 `127.0.0.1`。

Codex App Server 需要本机已安装并登录 Codex CLI，且 `codex app-server` 可从代理的 PATH 启动。若 CLI 不在 PATH 中，可设置 `GCA_CODEX_COMMAND` 为可执行程序路径。助手安装器不会安装 CLI 或保存其认证信息。

## 主界面

工具条保留三个主入口：

1. **实时状态**：页面可见状态、App Server 连接、账号额度、账号累计 Token、线程列表、线程模型/推理档位/状态和用量回执。
2. **团队任务**：启用规划、研究、实施、复审、测试角色，设置目标、输出目录和项目目录，启动真实独立线程批次。
3. **连接与诊断**：CDP、App Server、Node、MCP、本地代理和字段新鲜度。

角色卡片不再要求逐角色绑定前台会话 ID。卡片只显示线程派发结果、执行状态、真实 thread/turn ID 与报告位置。

## 团队线程工作流

规划和研究并行；二者都完成后启动实施；实施完成后启动复审和测试。所有阶段由真实 App Server 轮次完成回执门控。planner/researcher/reviewer/tester 只能写入批次输出目录。implementer 需要显式指定项目工作目录，并且只能写入项目工作目录和批次目录。每个角色使用独立 Codex 线程。网络访问关闭；宿主权限请求不会自动批准。

App Server 断线后，运行中角色标记未核验。代理重启不会自动重发可能已经执行的任务。已有 thread/turn 身份与报告保存在运行时或批次目录；需要重新连接与人工核对后再决定后续操作。

## 状态口径

- 账号累计 Token 与线程用量分开；本机最近 JSONL 会话也独立展示。
- 额度使用率不是上下文占用率。
- 前台线程仅在新鲜 CDP 观测到的 URL/DOM 会话 ID 与 App Server thread ID/sessionId 唯一匹配时显示已关联。`app://-/index.html` 没有 URL 路由 ID 时会尝试使用页面 DOM 会话 ID；若没有 ID 或映射歧义，显示未关联。
- 当前页面不能返回模型、权限、上下文或生成指标时，显示不可读取，不使用估计值。
- CDP 页面空闲不是任务完成证据。

## 验证

源码全量回归：

```bash
node --test tests/*.test.mjs desktop/*.test.mjs
```

Windows 打包回归：

```powershell
.\packaging\test-packaging.ps1
```

真实 App Server 登录、账号授权、目标 Windows 版本以及当前桌面前台线程关联仍需在目标机器验收。模拟 App Server 测试不能替代实机确认。
