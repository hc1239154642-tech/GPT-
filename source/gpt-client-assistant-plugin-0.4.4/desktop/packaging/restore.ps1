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
Write-Host "已停止 $agentCount 个匹配安装路径的工具条代理进程。"
$activationResult = $null
try {
    $activationResult = Invoke-GcaChatGPTActivation -Aumid $client.Aumid -Arguments ''
    $nativeActivationHResult = Get-GcaActivationFailureHResult $activationResult
    if ($nativeActivationHResult -lt 0) {
        throw [System.Runtime.InteropServices.COMException]::new("MSIX activation failed at $($activationResult.Stage): $(Format-GcaHResult $nativeActivationHResult)", $nativeActivationHResult)
    }
    $processId = $activationResult.ProcessId
    Write-Host "已通过官方 MSIX 应用身份重新激活 ChatGPT，Windows 返回进程 ID：$processId。"
} catch {
    $activationFailure = $_
    Write-GcaChatGPTActivationDiagnostics -Client $client -Aumid $client.Aumid -ExecutablePath $client.ExecutablePath -ErrorRecord $activationFailure -ActivationResult $activationResult
    try {
        $shellFallback = Invoke-GcaChatGPTShellActivation -Aumid $client.Aumid
        Write-Warning "COM 激活失败；已通过 Windows Shell 请求重新打开官方 MSIX。Explorer PID=$($shellFallback.LauncherProcessId)。"
    } catch {
        throw "官方 MSIX COM 激活与 Shell AppsFolder 回退均失败：$($_.Exception.Message)。没有修改 WindowsApps 权限，也没有直接启动包内 EXE。"
    }
}
Write-Host '重新激活回执不证明客户端绘制状态或会话恢复情况。'
