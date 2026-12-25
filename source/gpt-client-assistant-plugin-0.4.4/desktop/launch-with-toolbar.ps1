[CmdletBinding()]
param(
    [int]$Port = 9222,
    [switch]$NoRestart,
    [string]$NodePath
)
$ErrorActionPreference = 'Stop'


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

function Get-ChatGPTPackage {
    $packages = @(Get-AppxPackage -Name 'OpenAI.Codex' -ErrorAction Stop)
    if (-not $packages) { throw '未找到 OpenAI.Codex MSIX 包。请确认当前 Windows 用户已安装 ChatGPT。' }
    return ($packages | Sort-Object Version -Descending | Select-Object -First 1)
}

function Get-ChatGPTAumid($package) {
    $manifest = Get-AppxPackageManifest -Package $package.PackageFullName
    $apps = @($manifest.SelectNodes("//*[local-name()='Application']"))
    $app = $apps | Where-Object {
        $_.GetAttribute('Executable') -match 'ChatGPT\.exe$' -or $_.GetAttribute('Id') -match 'ChatGPT'
    } | Select-Object -First 1
    if (-not $app) { $app = $apps | Select-Object -First 1 }
    if (-not $app) { throw '无法从 MSIX 清单中找到可激活的 Application Id。' }
    return ($package.PackageFamilyName + '!' + $app.GetAttribute('Id'))
}

function Invoke-PackagedAppActivation([string]$Aumid, [string]$Arguments) {
    if (-not ('ChatGPTActivationManager' -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
[ComImport, Guid("2e941141-7f97-4756-ba1d-9decde894a3d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IApplicationActivationManager {
    [PreserveSig] int ActivateApplication([MarshalAs(UnmanagedType.LPWStr)] string appUserModelId,
        [MarshalAs(UnmanagedType.LPWStr)] string arguments, int options, out uint processId);
}
public static class ChatGPTActivationManager {
    public static uint Activate(string appUserModelId, string arguments) {
        Type t = Type.GetTypeFromCLSID(new Guid("45BA127D-10A8-46EA-8AB7-56EA9078943C"), true);
        object o = Activator.CreateInstance(t);
        try {
            uint pid;
            int hr = ((IApplicationActivationManager)o).ActivateApplication(appUserModelId, arguments, 0, out pid);
            Marshal.ThrowExceptionForHR(hr);
            return pid;
        } finally { if (o != null) Marshal.ReleaseComObject(o); }
    }
}
'@
    }
    return [ChatGPTActivationManager]::Activate($Aumid, $Arguments)
}

$nodeExecutable = Resolve-NodeExecutable $NodePath
$package = Get-ChatGPTPackage
$aumid = Get-ChatGPTAumid $package
$exe = Join-Path $package.InstallLocation 'app\ChatGPT.exe'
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
try {
    $activatedProcessId = Invoke-PackagedAppActivation -Aumid $aumid -Arguments $arguments
    Write-Host "Windows 应用激活已返回，进程 ID：$activatedProcessId"
} catch {
    throw "Windows MSIX 应用激活失败：$($_.Exception.Message)。未尝试绕过 WindowsApps 权限。"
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
    Write-Warning 'MSIX 激活成功，但 CDP 端点未就绪。该客户端可能忽略/拒绝启动参数，或此构建禁用了远程调试。没有注入脚本。'
    Write-Host '请提供本窗口完整输出；下一步应检查启动参数传递和可用的受支持扩展/UI Automation 路线。'
    exit 2
}

Write-Host "CDP 已就绪：$($version.Browser)"
$agent = Join-Path $PSScriptRoot 'toolbar-agent.mjs'
& $nodeExecutable $agent
