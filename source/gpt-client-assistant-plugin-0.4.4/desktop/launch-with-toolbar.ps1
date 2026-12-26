[CmdletBinding()]
param(
    [int]$Port = 9222,
    [switch]$NoRestart,
    [string]$NodePath
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'packaging\common.ps1')


function Resolve-NodeExecutable([string]$ExplicitPath) {
    $candidates = @()
    if ($ExplicitPath) { $candidates += $ExplicitPath }
    $command = Get-Command 'node.exe' -ErrorAction SilentlyContinue
    if ($command) { $candidates += $command.Source }
    $command = Get-Command 'node' -ErrorAction SilentlyContinue
    if ($command) { $candidates += $command.Source }
    $knownPaths = @(
        (Join-Path $env:ProgramFiles 'nodejs\node.exe'),
        (Join-Path $env:LOCALAPPDATA 'Programs\nodejs\node.exe'),
        (Join-Path $env:APPDATA 'nvm\node.exe'),
        (Join-Path $env:LOCALAPPDATA 'Volta\bin\node.exe'),
        (Join-Path $env:ProgramData 'chocolatey\bin\node.exe'),
        (Join-Path $env:USERPROFILE 'scoop\apps\nodejs\current\node.exe')
    )
    if ($env:NVM_SYMLINK) { $knownPaths += (Join-Path $env:NVM_SYMLINK 'node.exe') }
    if ($env:NVM_HOME) { $knownPaths += (Join-Path $env:NVM_HOME 'node.exe') }
    $candidates += $knownPaths
    foreach ($candidate in ($candidates | Where-Object { $_ } | Select-Object -Unique)) {
        if (-not (Test-Path -LiteralPath $candidate -PathType Leaf)) { continue }
        try {
            $versionText = (& $candidate --version 2>$null | Select-Object -First 1)
            if ($versionText -match '^v?(\d+)\.(\d+)\.') {
                $major = [int]$Matches[1]
                $minor = [int]$Matches[2]
                if ($major -gt 22 -or ($major -eq 22 -and $minor -ge 13)) {
                    Write-Host "Node.js：$versionText（$candidate）"
                    return (Get-Item -LiteralPath $candidate).FullName
                }
            }
        } catch {}
    }
    throw '未找到可用的 Node.js 22.13+。请安装 Node.js LTS，重新打开 PowerShell；或用 -NodePath 指定 node.exe 完整路径。可先运行：where.exe node'
}

$nodeExecutable = Resolve-NodeExecutable $NodePath
$client = Get-GcaChatGPTApp
if (-not $client) { throw '未找到当前用户已注册的 OpenAI.Codex MSIX 包。' }
$package = $client.Package
$aumid = $client.Aumid
$exe = $client.ExecutablePath
Write-Host "MSIX：$($package.PackageFullName)"
Write-Host "AUMID：$aumid"
if (Test-Path -LiteralPath $exe) { Write-Host "包内入口已核实：$exe" }
else { Write-Warning "未找到预期入口 $exe；改用清单中的应用身份激活。" }

$existing = Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue
if ($existing) { throw "端口 $Port 已被占用。请检查占用者，或使用 -Port 指定其他端口。没有关闭 ChatGPT。" }

if (-not $NoRestart) {
    $running = Get-Process -Name 'ChatGPT' -ErrorAction SilentlyContinue
    if ($running) {
        Write-Host '即将关闭现有 ChatGPT 进程。请先保存所有未发送草稿。'
        $confirm = Read-Host '输入 RESTART 继续'
        if ($confirm -ne 'RESTART') { Write-Host '已取消，未关闭客户端。'; exit 0 }
        $running | Stop-Process -Force -ErrorAction Stop
        Start-Sleep -Seconds 3
    }
}

$arguments = "--remote-debugging-port=$Port --remote-debugging-address=127.0.0.1"
Write-Host "通过 Windows MSIX 应用激活接口启动 ChatGPT：$($package.Version)"
Write-Host "请求 CDP 仅监听 127.0.0.1:$Port。"
$activationMode = 'IApplicationActivationManager / CLSCTX_LOCAL_SERVER'
$shellFallback = $null
$activationErrorHResult = $null
$activationResult = $null
try {
    $activationResult = Invoke-GcaChatGPTActivation -Aumid $aumid -Arguments $arguments
    $nativeActivationHResult = Get-GcaActivationFailureHResult $activationResult
    if ($nativeActivationHResult -lt 0) {
        throw [System.Runtime.InteropServices.COMException]::new("MSIX activation failed at $($activationResult.Stage): $(Format-GcaHResult $nativeActivationHResult)", $nativeActivationHResult)
    }
    $activatedProcessId = $activationResult.ProcessId
    Write-Host "Windows MSIX 应用激活已返回，进程 ID：$activatedProcessId"
} catch {
    $activationFailure = $_
    $activationErrorHResult = if ($activationResult) { Format-GcaHResult (Get-GcaActivationFailureHResult $activationResult) } else { Format-GcaHResult ([int]$activationFailure.Exception.HResult) }
    Write-GcaChatGPTActivationDiagnostics -Client $client -Aumid $aumid -ExecutablePath $exe -ErrorRecord $activationFailure -ActivationResult $activationResult
    $alreadyRunningAfterFailure = @(Get-Process -Name 'ChatGPT' -ErrorAction SilentlyContinue)
    if ($alreadyRunningAfterFailure.Count -eq 0) {
        try {
            $shellFallback = Invoke-GcaChatGPTShellActivation -Aumid $aumid
            $activationMode = 'Windows Shell AppsFolder fallback (no command-line arguments)'
            Write-Warning "COM 激活失败后，已通过 Windows Shell 请求启动官方 MSIX。Explorer PID=$($shellFallback.LauncherProcessId)；Shell 回退不转发 CDP 参数。"
        } catch {
            throw "Windows MSIX COM 激活失败（$activationErrorHResult）：$($activationFailure.Exception.Message)。Windows Shell AppsFolder 回退也失败：$($_.Exception.Message)。没有修改 WindowsApps 权限，也没有直接启动包内 EXE。"
        }
    } else {
        Write-Warning 'COM 激活返回错误，但检测到 ChatGPT 进程；为避免重复启动，没有再次请求 Shell 激活。'
    }
}

$ready = $false
for ($i = 0; $i -lt 45; $i++) {
    Start-Sleep -Seconds 1
    try {
        $version = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/json/version" -TimeoutSec 2
        if ($version.Browser) { $ready = $true; break }
    } catch {}
}
if (-not $ready) {
    if ($shellFallback) {
        Write-Warning 'Windows Shell 已请求启动官方 MSIX，但 AppsFolder 回退不转发 CDP 启动参数；客户端可能已打开，工具条未启动，且没有执行注入。'
        Write-Host "COM 激活 HRESULT：$activationErrorHResult；回退方式：$($shellFallback.Method)；回退目标：$($shellFallback.Target)"
    } else {
        Write-Warning "MSIX 激活路径（$activationMode）未建立 CDP 端点。该客户端可能忽略/拒绝启动参数，或此构建禁用了远程调试。没有注入脚本。"
    }
    Write-Host '请提供本窗口完整输出及 AppModel-Runtime/TWinUI 事件；未获得 CDP 前不会执行 renderer 注入。'
    exit 2
}

Write-Host "CDP 已就绪：$($version.Browser)"
$agent = Join-Path $PSScriptRoot 'toolbar-agent.mjs'
& $nodeExecutable $agent
