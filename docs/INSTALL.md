# Windows 安装指南

## 安装前准备

- Windows 10/11 目标机器。
- 本地助手安装器会检测或安装其所需 Node.js 运行环境；助手安装器不负责安装 Codex CLI。
- 若需要团队模式和 Codex App Server 状态，目标机器还必须已安装并登录 Codex CLI，且 `codex app-server` 能在助手进程环境中启动。
- 第三方 API 中转用户应先确认 Base URL 与 API Key 在 Codex CLI 当前 Profile 中有效。不要把 API Key 粘贴进 issue、截图或诊断日志。

## 安装步骤

1. 从 [当前基线](CURRENT-BASELINE.md) 所列 GitHub Actions Artifact 下载对应测试 ZIP。
2. 下载后在 PowerShell 或命令提示符中校验 SHA-256；值必须与该次构建记录一致：
   ```powershell
   Get-FileHash .\gpt-client-assistant-plugin-0.4.4-fixed.zip -Algorithm SHA256
   ```
3. 解压到本地固定目录。
4. 双击 `desktop\packaging\一键安装.bat`。
5. 按提示完成安装；安装器会创建开始菜单和桌面入口。
6. 使用 `配置与诊断.bat` 检查 Node、MSIX、CDP、本地代理、App Server 与数据目录状态。
7. 双击 `启动助手.bat` 或 `GPT客户端助手.exe` 启动工具条。

## 重要说明

- 安装器负责助手程序与 Node 运行环境，不负责替用户安装、登录或修改 Codex CLI Provider。
- 若 Codex CLI 不在 PATH，可在受支持环境中通过 `GCA_CODEX_COMMAND` 指定 CLI 可执行文件；实际采用的启动器来源应在诊断信息中可见。
- CDP 页面观察与 Codex App Server 是不同通道。CDP 已连接不表示 App Server 已连接；App Server 已连接也不表示已关联当前桌面前台会话。
- 状态显示“不可读取”时先检查来源和诊断原因，不要手工填入示例值。
- 本包是 TEST-ONLY 开发候选，安装前应保留旧版安装包和用户数据备份。

## 恢复与卸载

- `恢复官方客户端.bat`：按提示停止助手代理并恢复官方客户端启动方式；先保存未发送草稿。
- `卸载.bat`：按提示移除助手程序及其本地数据。卸载前先备份需要保留的任务记录和配置。
- 安装、恢复、卸载和回滚均以脚本提示及诊断输出为准；不要在助手仍运行时手动删除安装目录。
