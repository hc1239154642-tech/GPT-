[CmdletBinding()]
param()
. (Join-Path $PSScriptRoot 'common.ps1')
$paths = Get-GcaPaths
$agentPaths = @(
    (Join-Path $paths.App 'desktop\toolbar-agent.mjs'),
    (Join-Path $PSScriptRoot '..\toolbar-agent.mjs')
)
$client = Get-GcaChatGPTApp
if (-not $client) { throw '未找到 OpenAI.Codex 包。ChatGPT 及工具条代理均未关闭。' }
$chatGPTProcesses = @(Get-Process -Name 'ChatGPT' -ErrorAction SilentlyContinue)
Write-Host '恢复操作会关闭当前 ChatGPT 进程，并通过 Windows MSIX 应用激活接口无调试参数重新打开。'
Write-Host '请保存所有未发送草稿。该操作不修改 WindowsApps 文件，也不删除会话。'
if ($chatGPTProcesses.Count) { Write-Host "检测到 $($chatGPTProcesses.Count) 个 ChatGPT 进程。" }
$confirmation = Read-Host '输入 RESTORE 继续'
if ($confirmation -ne 'RESTORE') { Write-Host '已取消，ChatGPT 未关闭。'; exit 0 }

$agentCount = Stop-GcaToolbarAgent $agentPaths
if ($chatGPTProcesses.Count) {
    Get-Process -Name 'ChatGPT' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction Stop
    Start-Sleep -Seconds 2
}
$processId = Invoke-GcaChatGPTActivation -Aumid $client.Aumid -Arguments ''
Write-Host "已停止 $agentCount 个匹配安装路径的工具条代理进程。"
Write-Host "已通过官方 MSIX 应用身份重新激活 ChatGPT，Windows 返回进程 ID：$processId。"
Write-Host '重新激活回执不证明客户端绘制状态或会话恢复情况。'
