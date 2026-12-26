[CmdletBinding()]
param(
    [int]$Port = 9222,
    [string]$DataRoot
)
. (Join-Path $PSScriptRoot 'common.ps1')
$paths = Get-GcaPaths
if ($DataRoot) {
    $paths.Data = [IO.Path]::GetFullPath($DataRoot)
    $paths.Config = Join-Path (Split-Path -Parent $paths.Data) 'config.json'
}
$env:GCA_DATA_DIR = $paths.Data
$items = [System.Collections.Generic.List[object]]::new()
function Add-Diagnostic([string]$Name, [string]$Status, [string]$Detail, [string]$Source) {
    $items.Add([pscustomobject]@{ name = $Name; status = $Status; detail = $Detail; source = $Source; observedAt = [DateTime]::UtcNow.ToString('o') })
}

$bundledNode = Join-Path $paths.ProgramRoot 'runtime\node-v26.15.1-win-x64\node.exe'
$node = Get-GcaNode -BundledPath $bundledNode
if ($node) { Add-Diagnostic 'Node.js' 'available' "$($node.Version) at $($node.Path) ($($node.Source))" 'local process probe' }
else { Add-Diagnostic 'Node.js' 'unavailable' '未检测到受支持的 Node.js。桌面工具条需要 Node.js 22.13+。' 'local process probe' }

try {
    $client = Get-GcaChatGPTApp
    if ($client) { Add-Diagnostic 'ChatGPT MSIX' 'available' "$($client.Package.PackageFullName); AUMID $($client.Aumid)" 'Get-AppxPackage/Get-AppxPackageManifest' }
    else { Add-Diagnostic 'ChatGPT MSIX' 'unavailable' '未检测到当前 Windows 用户的 OpenAI.Codex 包。' 'Get-AppxPackage' }
} catch { Add-Diagnostic 'ChatGPT MSIX' 'error' $_.Exception.Message 'Get-AppxPackageManifest' }

$endpoint = "http://127.0.0.1:$Port/json/version"
try {
    $cdp = Invoke-RestMethod -Uri $endpoint -TimeoutSec 2
    Add-Diagnostic 'CDP loopback' 'available' "$endpoint responded as $($cdp.Browser)" '127.0.0.1 HTTP response'
} catch {
    Add-Diagnostic 'CDP loopback' 'unavailable' "$endpoint 未返回有效调试端点。启动脚本不会执行工具栏注入。" '127.0.0.1 HTTP probe'
}

$agentPath = Join-Path $paths.App 'desktop\toolbar-agent.mjs'
$agentProcesses = @(Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue | Where-Object {
    $_.CommandLine -and $_.CommandLine -match [regex]::Escape([IO.Path]::GetFullPath($agentPath))
})
if ($agentProcesses.Count) { Add-Diagnostic '工具条代理' 'running' "检测到 $($agentProcesses.Count) 个已安装代理进程。" 'Win32_Process.CommandLine' }
else { Add-Diagnostic '工具条代理' 'stopped' '没有检测到已安装的桌面工具条代理进程。' 'Win32_Process.CommandLine' }

$configStatus = 'missing'
if (Test-Path -LiteralPath $paths.Config -PathType Leaf) {
    try {
        $null = Get-Content -LiteralPath $paths.Config -Raw | ConvertFrom-Json
        $configStatus = 'valid'
    } catch { $configStatus = 'invalid' }
}
Add-Diagnostic '助手配置' $configStatus $paths.Config 'local config file parse'
if (Test-Path -LiteralPath $paths.Data -PathType Container) { Add-Diagnostic '助手数据目录' 'available' $paths.Data 'local filesystem' }
else { Add-Diagnostic '助手数据目录' 'missing' $paths.Data 'local filesystem' }

$healthPath = Join-Path $paths.Data 'health.json'
if (Test-Path -LiteralPath $healthPath -PathType Leaf) {
    try {
        $health = Get-Content -LiteralPath $healthPath -Raw | ConvertFrom-Json
        $requiredHealthFields = @('agentRunning','cdpConnected','supportedTargetCount','lastInjectionStatus','lastErrorCode','checkedAt')
        $missingHealthFields = @($requiredHealthFields | Where-Object { $health.PSObject.Properties.Name -notcontains $_ })
        if ($missingHealthFields.Count) { throw "状态文件缺少字段：$($missingHealthFields -join ', ')" }
        if ($health.agentRunning -isnot [bool] -or $health.cdpConnected -isnot [bool]) { throw 'agentRunning 和 cdpConnected 必须为布尔值。' }
        if ($health.supportedTargetCount -isnot [ValueType] -or $health.supportedTargetCount -is [bool] -or [long]$health.supportedTargetCount -lt 0) { throw 'supportedTargetCount 必须为零或正整数。' }
        if ($health.supportedTargetCount -is [double] -or $health.supportedTargetCount -is [decimal]) { throw 'supportedTargetCount 不能是浮点数。' }
        if ($health.lastInjectionStatus -isnot [string]) { throw 'lastInjectionStatus 必须为字符串。' }
        if ($null -ne $health.lastErrorCode -and $health.lastErrorCode -isnot [string]) { throw 'lastErrorCode 必须为字符串或 null。' }
        if ($health.checkedAt -isnot [string]) { throw 'checkedAt 必须为 ISO 8601 字符串。' }
        $checkedAt = [DateTimeOffset]::MinValue
        if (-not [DateTimeOffset]::TryParse($health.checkedAt, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::AssumeUniversal, [ref]$checkedAt)) {
            throw 'checkedAt 不是有效 ISO 8601 时间。'
        }
        $ageSeconds = ([DateTimeOffset]::UtcNow - $checkedAt.ToUniversalTime()).TotalSeconds
        if ($ageSeconds -lt -5) { throw '健康记录时间晚于当前时间过多，检查系统时钟。' }
        $healthStatus = if ($ageSeconds -gt 10) { 'stale' }
            elseif (-not $health.agentRunning) { 'stopped' }
            elseif (-not $health.cdpConnected) { 'disconnected' }
            elseif ([long]$health.supportedTargetCount -le 0) { 'no-supported-page' }
            elseif ($health.lastInjectionStatus -ne 'installed') { 'not-injected' }
            else { 'available' }
        $healthDetail = "代理运行=$($health.agentRunning); CDP连接=$($health.cdpConnected); 支持页面数=$($health.supportedTargetCount); 最近注入=$($health.lastInjectionStatus); 最近错误=$($health.lastErrorCode); 检查时间=$($health.checkedAt); 数据年龄秒=$([math]::Round([math]::Max(0, $ageSeconds), 2))"
        Add-Diagnostic '工具条注入状态' $healthStatus $healthDetail 'local toolbar-agent health.json'
        if ($health.PSObject.Properties.Name -contains 'appServerConnected') {
            if ($health.appServerConnected -eq $true) {
                $appDetail = "App Server 已连接；版本=$($health.appServerVersion); 最近事件=$($health.appServerLastEventAt)"
                Add-Diagnostic 'Codex App Server' 'available' $appDetail 'local toolbar-agent health.json'
            } else {
                $appDetail = if ($health.appServerError) { $health.appServerError } else { '本机 Codex App Server 尚未连接；请检查 Codex CLI 安装、PATH 与登录状态。' }
                Add-Diagnostic 'Codex App Server' 'unavailable' $appDetail 'local toolbar-agent health.json'
            }
        }
    } catch {
        Add-Diagnostic '工具条注入状态' 'invalid' $_.Exception.Message 'local toolbar-agent health.json'
    }
} else {
    Add-Diagnostic '工具条注入状态' 'unavailable' '没有去敏化的工具条代理健康记录，不能推断工具条已注入。' 'local toolbar-agent health.json'
}

$runtimeStatePath = Join-Path $paths.Data 'runtime-state.json'
$runtimeState = $null
if (Test-Path -LiteralPath $runtimeStatePath -PathType Leaf) {
    try { $runtimeState = Get-Content -LiteralPath $runtimeStatePath -Raw | ConvertFrom-Json } catch { $runtimeState = $null }
}
function Add-RuntimeDatum([string]$Name, $Datum, [string]$Fallback) {
    if ($Datum -and $Datum.status -eq 'observed' -and $null -ne $Datum.value) {
        Add-Diagnostic $Name 'available' ([string]$Datum.value) ([string]$Datum.source)
    } else {
        Add-Diagnostic $Name 'unavailable' $Fallback 'runtime-state.json / host observation'
    }
}
if ($runtimeState) {
    Add-RuntimeDatum '当前模型' $runtimeState.host.model '页面或已关联线程未返回当前模型。'
    Add-RuntimeDatum '推理档位' $runtimeState.host.reasoning '页面或已关联线程未返回推理档位。'
    Add-RuntimeDatum '权限状态' $runtimeState.host.permissions '宿主未提供可核验权限回执。'
    Add-RuntimeDatum '账号累计 Token' $runtimeState.host.metrics.tokenUsage 'Codex App Server 尚未返回账号累计 Token。'
    $threadsDatum = $runtimeState.host.appServer.threads
    if ($threadsDatum -and $threadsDatum.status -eq 'observed' -and $null -ne $threadsDatum.value) {
        $threadCount = @($threadsDatum.value).Count
        Add-Diagnostic 'Codex App Server 可读线程数' 'available' ([string]$threadCount) 'codex-app-server thread/list'
    } else {
        Add-Diagnostic 'Codex App Server 可读线程数' 'unavailable' '线程列表尚未读取。' 'codex-app-server thread/list'
    }
} else {
    foreach ($name in @('当前模型','推理档位','权限状态','账号累计 Token','Codex App Server 可读线程数')) {
        Add-Diagnostic $name 'unavailable' '尚无可读取的共享运行时状态。' 'runtime-state.json'
    }
}
Add-Diagnostic 'ChatGPT 网页后台线程调度' 'unsupported' 'Codex App Server 只管理 Codex CLI 线程，不等同于 ChatGPT 网页团队接口。' 'host capability boundary' 

New-Item -ItemType Directory -Path $paths.Data -Force | Out-Null
$reportPath = Join-Path $paths.Data 'diagnostic-last.json'
ConvertTo-Json -InputObject @($items) -Depth 5 | Set-Content -LiteralPath $reportPath -Encoding UTF8
$items | Format-Table -AutoSize
Write-Host "诊断记录：$reportPath"
if (@($items | Where-Object { $_.status -in @('unavailable','unsupported','error','missing','invalid','stale','stopped','disconnected','no-supported-page','not-injected') }).Count) { exit 2 }
exit 0
