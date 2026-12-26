# GPT 客户端助手 Windows 安装包

双击 `一键安装.bat` 可安装到 `%LOCALAPPDATA%\Programs\GPTClientAssistant\app`，并创建桌面和开始菜单快捷方式。安装过程会检测当前用户的 Node.js 和 OpenAI.Codex MSIX，不会关闭正在运行的 ChatGPT。

`启动助手.bat` 与 `GPT客户端助手.exe` 使用 `desktop\launch-with-toolbar.ps1` 启动 CDP 工具条代理；MSIX 激活统一复用 `desktop\packaging\common.ps1` 中的 `IApplicationActivationManager`，显式通过 `CLSCTX_LOCAL_SERVER` 创建 COM 激活管理器。若 COM 激活失败，会分别输出 CoCreateInstance 与 ActivateApplication 的原生 HRESULT、异常链、包状态、Manifest 图标/启动资源存在性、包依赖版本、精确 AUMID 和匹配该 PackageFullName/FamilyName/Name 的 AppModel-Runtime、TWinUI、AppXDeploymentServer 和 AppxPackaging 事件；只有没有现存 ChatGPT 进程时才尝试 Windows Shell `shell:AppsFolder\<AUMID>` 安全回退。Shell 回退不保证转发 CDP 参数，未检测到本机 CDP 时不会注入工具条。桌面代理需要 Node.js 22.13+，以提供内置 `node:sqlite` 和 `DatabaseSync` 的只读打开选项。团队模式和 Codex 账号/线程状态还需要独立安装并登录 Codex CLI，且 `codex app-server` 能从助手进程的 PATH 启动；CLI 不由助手安装器代装。若 CLI 不在 PATH，可设置 `GCA_CODEX_COMMAND` 为可执行文件路径。安装器仅复用受支持版本，较旧的系统版本会回退到捆绑运行时；没有可用版本时，它从 `https://nodejs.org/dist/v26.15.1/node-v26.15.1-win-x64.zip` 下载固定版官方 LTS portable ZIP，先对照官方 `SHASUMS256.txt`，再核对归档 SHA-256 `d2547f11d5f9b9d227c73ae32ce7c47ea9acfdf1fe77421268909c5e0c37de1e`，只解出 `node.exe` 和官方 `LICENSE` 到 user-local runtime。该 ZIP 官方长度为 41,382,715 字节。下载和校验失败时安装脚本会返回错误并保留清晰诊断。EXE 是启动入口，不替代桌面工具条进程。

MCP stdio 入口通过 `mcp-server.bat` 解析 Node.js 路径，MCP 服务自身支持 Node.js 20+。用户无需把 Node 手动加入 PATH。

`配置与诊断.bat` 检查 Node.js、MSIX 应用身份、本机 CDP 端点、代理进程、Codex App Server 连接、共享运行时状态和数据目录，并把 JSON 结果写入 `%LOCALAPPDATA%\GPTClientAssistant\data\diagnostic-last.json`。宿主没有提供的模型、权限、轮次、速度、Token、缓存和上下文字段会显示为不可读取。Codex App Server 的账号/线程信息不等同于 ChatGPT 网页前台会话；未关联的前台会话不会被推断。诊断退出代码 2 表示仍有缺少或不可读取的项目。

`恢复官方客户端.bat` 先要求输入 `RESTORE`，再停止与本安装路径匹配的工具条代理、关闭 ChatGPT 进程，并通过 MSIX 应用身份重新激活客户端且不附加 CDP 参数。请先保存未发送草稿。进程激活成功只证明 Windows 接受了激活请求，不证明会话或界面状态已恢复。

`卸载.bat` 要求输入 `UNINSTALL`，停止本安装路径对应的工具条代理，移除安装程序、桌面和开始菜单快捷方式，以及 `%LOCALAPPDATA%\GPTClientAssistant` 下的配置和助手数据。它不删除 ChatGPT 会话或改动官方 MSIX。运行中的 ChatGPT 不会因卸载而自动关闭。

BAT 文件通过 PowerShell 脚本完成操作，无需用户手动输入 PowerShell 命令。EXE 由 `Launcher.cs` 和 `build-launcher.ps1` 构建。Windows Apps 启动复用 `desktop\launch-with-toolbar.ps1` 中使用的 MSIX/AUMID 激活方式。

桌面工具条与实际 ChatGPT 版本的兼容性仍以本机 CDP 响应和 GUI 验收为准。启动脚本在没有 CDP 响应时不会执行注入。

## 单层分发包结构

新版 TEST-ONLY 分发包下载后解压一次即可使用：ZIP 根目录直接提供“一键安装.bat”“启动助手.bat”“配置与诊断.bat”“恢复官方客户端.bat”“卸载.bat”和安装说明；完整程序源码与资源位于同一根目录下的 desktop、assets、skills 等目录。五个用户入口 BAT 只放在 ZIP 根目录；desktop/packaging 内不再保留同名副本，避免用户误点。内部 MCP stdio 启动器 mcp-server.bat 保留在 desktop/packaging 中。根目录启动器会调用 desktop/packaging 中的正式 PowerShell 脚本。分发包禁止再包含任何 ZIP 文件，CI 会检查根目录入口、嵌套 ZIP 数量、归档 CRC 和 SHA-256。GitHub Actions artifact 本身就是最终单层 ZIP，不再上传“ZIP 文件套 ZIP 文件”。
