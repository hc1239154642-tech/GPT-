[CmdletBinding()]
param(
    [string]$NodeArchivePath,
    [Parameter(Mandatory = $true)]
    [string]$DistributionRoot
)
$ErrorActionPreference = 'Stop'
$packageRoot = $PSScriptRoot
$distributionRootFull = [IO.Path]::GetFullPath($DistributionRoot)
if (-not (Test-Path -LiteralPath $distributionRootFull -PathType Container)) { throw "已构建的单层分发目录不存在：$distributionRootFull" }
$temporaryRoot = Join-Path ([IO.Path]::GetTempPath()) ('GPT Client Assistant Packaging Test ' + [Guid]::NewGuid().ToString('N'))
$temporaryRootFull = [IO.Path]::GetFullPath($temporaryRoot)
$temporaryBase = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\') + '\'
if (-not $temporaryRootFull.StartsWith($temporaryBase, [StringComparison]::OrdinalIgnoreCase)) {
    throw "Refusing to create test directory outside the current user's temp directory: $temporaryRootFull"
}
New-Item -ItemType Directory -Path $temporaryRootFull -Force | Out-Null

try {
    $requiredEntries = @('GPT客户端助手.exe')
    foreach ($entry in $requiredEntries) {
        if (-not (Test-Path -LiteralPath (Join-Path $packageRoot $entry) -PathType Leaf)) {
            throw "缺少安装器内部组件：$entry"
        }
    }
    $rootLaunchers = @('一键安装.bat', '启动助手.bat', '配置与诊断.bat', '恢复官方客户端.bat', '卸载.bat')
    foreach ($entry in $rootLaunchers) {
        if (-not (Test-Path -LiteralPath (Join-Path $distributionRootFull $entry) -PathType Leaf)) {
            throw "分发 ZIP 根目录缺少唯一用户入口：$entry"
        }
        if (Test-Path -LiteralPath (Join-Path $packageRoot $entry) -PathType Leaf) {
            throw "源码目录仍有重复 BAT 入口：desktop/packaging/$entry"
        }
    }
    $launcherTargets = @{
        '一键安装.bat' = 'desktop\\packaging\\install.ps1'
        '启动助手.bat' = 'desktop\\packaging\\start.ps1'
        '配置与诊断.bat' = 'desktop\\packaging\\diagnose.ps1'
        '恢复官方客户端.bat' = 'desktop\\packaging\\restore.ps1'
        '卸载.bat' = 'desktop\\packaging\\uninstall.ps1'
    }
    foreach ($entry in $rootLaunchers) {
        $entryPath = Join-Path $distributionRootFull $entry
        $contents = Get-Content -LiteralPath $entryPath -Raw
        if ($contents -notmatch '%~dp0' -or $contents -notmatch 'powershell\\.exe' -or
            $contents -notmatch [regex]::Escape($launcherTargets[$entry])) {
            throw "根目录 BAT 未通过相对路径和目标脚本核验：$entry"
        }
        $batBytes = [IO.File]::ReadAllBytes($entryPath)
        if (@($batBytes | Where-Object { $_ -gt 127 }).Count) {
            throw "根目录 BAT 含非 ASCII 字节：$entry"
        }
    }
    $transactionScriptPath = Join-Path $packageRoot 'node-runtime-transaction.ps1'
    $transactionScriptBytes = [IO.File]::ReadAllBytes($transactionScriptPath)
    if ($transactionScriptBytes.Length -lt 3 -or $transactionScriptBytes[0] -ne 0xEF -or $transactionScriptBytes[1] -ne 0xBB -or $transactionScriptBytes[2] -ne 0xBF) {
        throw 'node-runtime-transaction.ps1 must be UTF-8 with BOM for Windows PowerShell 5.1 dot-sourcing.'
    }
    $mcpLauncherPath = Join-Path $packageRoot 'mcp-server.bat'
    if (-not (Test-Path -LiteralPath $mcpLauncherPath -PathType Leaf)) { throw 'MCP stdio 启动器 mcp-server.bat 缺失。' }
    $mcpLauncherText = Get-Content -LiteralPath $mcpLauncherPath -Raw
    foreach ($requiredText in @('GCA_DATA_DIR', 'node-v26.15.1-win-x64', '\server.mjs', 'GCA_NODE_MAJOR% LSS 20')) {
        if (-not $mcpLauncherText.Contains($requiredText)) { throw "MCP stdio 启动器缺少运行环境检查：$requiredText" }
    }
    foreach ($requiredPath in @('NVM_SYMLINK', 'NVM_HOME', 'ProgramFiles', 'LOCALAPPDATA', 'APPDATA', 'ProgramData', 'scoop')) {
        if (-not $mcpLauncherText.Contains($requiredPath)) { throw "MCP stdio 启动器漏查 Node 路径：$requiredPath" }
    }
    if ($mcpLauncherText -notmatch 'if not defined GCA_DATA_DIR') {
        throw 'MCP stdio 启动器必须保留宿主显式提供的数据目录。'
    }
    if (@([IO.File]::ReadAllBytes($mcpLauncherPath) | Where-Object { $_ -gt 127 }).Count) {
        throw 'MCP stdio 启动器必须使用 ASCII 字节，避免代码页问题。'
    }
    $mcpConfig = Get-Content -LiteralPath (Join-Path $packageRoot '..\..\mcp.json') -Raw | ConvertFrom-Json
    $mcpServer = $mcpConfig.mcpServers.'gpt-client-assistant'
    if ($mcpServer.command -ne 'cmd.exe' -or $mcpServer.args[-1] -ne 'desktop\packaging\mcp-server.bat') {
        throw 'MCP 配置没有调用带便携 Node 查找能力的 Windows stdio 启动器。'
    }

    $nvmNode = Get-Command 'node.exe' -ErrorAction Stop
    $mcpInput = Join-Path $temporaryRootFull 'mcp initialize request.jsonl'
    $mcpOutput = Join-Path $temporaryRootFull 'mcp initialize response.jsonl'
    Set-Content -LiteralPath $mcpInput -Value '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25"}}' -Encoding ASCII
    $oldPath = $env:PATH
    $oldNvmSymlink = $env:NVM_SYMLINK
    $oldNvmHome = $env:NVM_HOME
    $oldDataDirectory = $env:GCA_DATA_DIR
    try {
        $env:PATH = Join-Path $env:WINDIR 'System32'
        $env:NVM_SYMLINK = Split-Path -Parent $nvmNode.Source
        Remove-Item Env:NVM_HOME -ErrorAction SilentlyContinue
        $env:GCA_DATA_DIR = Join-Path $temporaryRootFull 'NVM-only custom data'
        $commandLine = '"' + $mcpLauncherPath + '" < "' + $mcpInput + '" > "' + $mcpOutput + '"'
        & $env:ComSpec /d /c $commandLine
        if ($LASTEXITCODE -ne 0) { throw "MCP launcher exited with $LASTEXITCODE when Node only existed in NVM_SYMLINK." }
        $mcpResponse = Get-Content -LiteralPath $mcpOutput -Raw | ConvertFrom-Json
        if ($mcpResponse.result.serverInfo.version -ne '0.4.4') { throw 'NVM_SYMLINK-only MCP launch returned the wrong server version.' }
        if (-not (Test-Path -LiteralPath (Join-Path $env:GCA_DATA_DIR 'runtime-state.json'))) {
            throw 'MCP launcher did not preserve an externally supplied GCA_DATA_DIR.'
        }
    } finally {
        $env:PATH = $oldPath
        if ($null -eq $oldNvmSymlink) { Remove-Item Env:NVM_SYMLINK -ErrorAction SilentlyContinue } else { $env:NVM_SYMLINK = $oldNvmSymlink }
        if ($null -eq $oldNvmHome) { Remove-Item Env:NVM_HOME -ErrorAction SilentlyContinue } else { $env:NVM_HOME = $oldNvmHome }
        if ($null -eq $oldDataDirectory) { Remove-Item Env:GCA_DATA_DIR -ErrorAction SilentlyContinue } else { $env:GCA_DATA_DIR = $oldDataDirectory }
    }

    $scriptFiles = @(Get-ChildItem -LiteralPath $packageRoot -Filter '*.ps1' -File)
    foreach ($scriptFile in $scriptFiles) {
        $tokens = $null
        $errors = $null
        [System.Management.Automation.Language.Parser]::ParseFile($scriptFile.FullName, [ref]$tokens, [ref]$errors) | Out-Null
        if ($errors.Count) { throw "PowerShell 语法检查失败（$($scriptFile.Name)）：$($errors[0].Message)" }
    }

    foreach ($entry in $rootLaunchers) {
        $entryPath = Join-Path $distributionRootFull $entry
        $contents = Get-Content -LiteralPath $entryPath -Raw
        if ($contents -notmatch '%~dp0' -or $contents -notmatch 'powershell\.exe') {
            throw "BAT 入口未使用相对路径调用 PowerShell：$entry"
        }
        $batBytes = [IO.File]::ReadAllBytes($entryPath)
        if (@($batBytes | Where-Object { $_ -gt 127 }).Count) { throw "BAT 文件包含非 ASCII 字节，可能受系统代码页影响：$entry" }
    }

    $installerText = Get-Content -LiteralPath (Join-Path $packageRoot 'install-node.ps1') -Raw
    foreach ($requiredText in @(
        'node-v$version-win-x64.zip',
        'd2547f11d5f9b9d227c73ae32ce7c47ea9acfdf1fe77421268909c5e0c37de1e',
        '$releaseUri/SHASUMS256.txt',
        '[IO.Compression.ZipFile]::OpenRead'
    )) {
        if (-not $installerText.Contains($requiredText)) { throw "Portable Node installer is missing a required check: $requiredText" }
    }
    $transactionPath = Join-Path $packageRoot 'node-runtime-transaction.ps1'
    if (-not (Test-Path -LiteralPath $transactionPath -PathType Leaf)) { throw 'Node.js runtime rollback helper is missing.' }
    if (-not $installerText.Contains("node-runtime-transaction.ps1")) { throw 'Node.js runtime installer does not load its rollback helper.' }
    . $transactionPath
    $rollbackRoot = Join-Path $temporaryRootFull 'Node runtime rollback cases'
    $runtimeTestRoot = Join-Path $rollbackRoot 'runtime'
    $targetTestDirectory = Join-Path $runtimeTestRoot 'node-v26.15.1-win-x64'
    $backupTestDirectory = Join-Path $runtimeTestRoot '.node-previous-test'
    New-Item -ItemType Directory -Path $targetTestDirectory, $backupTestDirectory -Force | Out-Null
    Set-Content -LiteralPath (Join-Path $targetTestDirectory 'version.txt') -Value 'new-runtime' -Encoding ASCII
    Set-Content -LiteralPath (Join-Path $backupTestDirectory 'version.txt') -Value 'previous-runtime' -Encoding ASCII
    Restore-GcaNodeRuntimeAfterFailure -RuntimeRoot $runtimeTestRoot -TargetDirectory $targetTestDirectory -BackupDirectory $backupTestDirectory -TargetMoved $true -TargetCreatedDuringInstall $true -TargetCommitted $false -InstallError 'injected post-install verification failure'
    $restoredVersion = Get-Content -LiteralPath (Join-Path $targetTestDirectory 'version.txt') -Raw
    $failedDirectories = @(Get-ChildItem -LiteralPath $runtimeTestRoot -Directory -Filter '.node-failed-*' -ErrorAction SilentlyContinue)
    if ($restoredVersion.Trim() -ne 'previous-runtime' -or $failedDirectories.Count) {
        throw 'Post-install rollback did not restore the previous runtime and remove the failed directory.'
    }
    Restore-GcaNodeRuntimeAfterFailure -RuntimeRoot $runtimeTestRoot -TargetDirectory $targetTestDirectory -TargetMoved $false -TargetCreatedDuringInstall $false -TargetCommitted $false -InstallError 'injected pre-commit download failure'
    if (-not (Test-Path -LiteralPath (Join-Path $targetTestDirectory 'version.txt') -PathType Leaf)) {
        throw 'A failure before moving the old runtime deleted the existing runtime.'
    }
    $newOnlyDirectory = Join-Path $runtimeTestRoot 'node-new-only'
    New-Item -ItemType Directory -Path $newOnlyDirectory -Force | Out-Null
    Set-Content -LiteralPath (Join-Path $newOnlyDirectory 'version.txt') -Value 'invalid-new-runtime' -Encoding ASCII
    Restore-GcaNodeRuntimeAfterFailure -RuntimeRoot $runtimeTestRoot -TargetDirectory $newOnlyDirectory -TargetMoved $false -TargetCreatedDuringInstall $true -TargetCommitted $false -InstallError 'injected verification failure without a previous runtime'
    if (Test-Path -LiteralPath $newOnlyDirectory) { throw 'An uncommitted new runtime was left in the target directory.' }

    $distributionScript = Get-Content -LiteralPath (Join-Path $packageRoot 'build-distribution.ps1') -Raw
    if (-not $distributionScript.Contains('Duplicate user-facing BAT launcher remains') -or
        -not $distributionScript.Contains('SOURCE-MANIFEST.sha256') -or
        -not $distributionScript.Contains('Get-FileHash -LiteralPath $manifestFile -Algorithm SHA256')) {
        throw 'Single-layer distribution must keep user-facing BAT launchers only at ZIP root.'
    }
    $launchText = Get-Content -LiteralPath (Join-Path $packageRoot '..\launch-with-toolbar.ps1') -Raw
    if ($launchText -notmatch '--remote-debugging-address=127\.0\.0\.1') {
        throw '桌面启动脚本没有将 CDP 地址限制为本机 loopback。'
    }
    if ($launchText.IndexOf('$existing = Get-NetTCPConnection', [StringComparison]::Ordinal) -gt $launchText.IndexOf('Stop-Process -Force', [StringComparison]::Ordinal)) {
        throw '启动脚本必须在确认重启前检查 CDP 端口冲突。'
    }
    $restoreText = Get-Content -LiteralPath (Join-Path $packageRoot 'restore.ps1') -Raw
    if ($restoreText.IndexOf('$client = Get-GcaChatGPTApp', [StringComparison]::Ordinal) -gt $restoreText.IndexOf('Stop-GcaToolbarAgent', [StringComparison]::Ordinal)) {
        throw '恢复脚本必须在关闭客户端或停止代理前确认 MSIX 可激活。'
    }
    $commonPath = Join-Path $packageRoot 'common.ps1'
    $commonText = Get-Content -LiteralPath $commonPath -Raw
    if (-not $commonText.Contains('有 $($remaining.Count) 个匹配的工具条代理进程仍在运行')) {
        throw '停止代理必须检查实际进程退出状态，不能返回仅匹配的进程数。'
    }
    if (-not $commonText.Contains('$major -eq 22 -and $minor -lt 13')) {
        throw '桌面代理 Node.js 版本门槛必须覆盖 node:sqlite 的受支持版本。'
    }
    . $commonPath
    Initialize-GcaChatGPTActivationInterop
    if (-not $commonText.Contains('public sealed class GcaActivationResult') -or
        -not $commonText.Contains('result.ActivationHResult = manager.ActivateApplication') -or
        $commonText.Contains('Marshal.ThrowExceptionForHR')) {
        throw 'MSIX activation must preserve the native HRESULT instead of reporting a managed wrapper HRESULT.'
    }
    Write-Host 'MSIX activation COM interop compile and native HRESULT contract: PASS'
    if ($null -ne (Get-GcaSupportedNodeVersion 'v22.12.0')) {
        throw 'Node.js 22.12 必须被识别为不支持桌面遥测。'
    }
    $supportedNode = Get-GcaSupportedNodeVersion 'v22.13.0'
    if ($null -eq $supportedNode -or $supportedNode.Major -ne 22 -or $supportedNode.Minor -ne 13) {
        throw 'Node.js 22.13 必须被识别为支持桌面遥测。'
    }
    $futureNode = Get-GcaSupportedNodeVersion 'v26.15.1'
    if ($null -eq $futureNode -or $futureNode.Major -ne 26) {
        throw 'Node.js v26.15.1 必须被识别为支持桌面遥测。'
    }

    $portableRoot = Join-Path $temporaryRootFull 'Node portable install path'
    $powershellPath = Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $installerArguments = @(
        '-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass',
        '-File', (Join-Path $packageRoot 'install-node.ps1'),
        '-InstallRoot', $portableRoot
    )
    if ($NodeArchivePath) {
        $archivePathFull = [IO.Path]::GetFullPath($NodeArchivePath)
        if (-not (Test-Path -LiteralPath $archivePathFull -PathType Leaf)) {
            throw "指定的 Node.js portable ZIP 不存在：$archivePathFull"
        }
        $installerArguments += @('-ArchiveSourcePath', $archivePathFull)
    }
    & $powershellPath @installerArguments | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "Portable Node install script failed with $LASTEXITCODE." }
    $portableNodePath = Join-Path $portableRoot 'runtime\node-v26.15.1-win-x64\node.exe'
    $portableLicensePath = Join-Path (Split-Path -Parent $portableNodePath) 'LICENSE'
    if (-not (Test-Path -LiteralPath $portableNodePath -PathType Leaf) -or -not (Test-Path -LiteralPath $portableLicensePath -PathType Leaf)) {
        throw 'Portable Node installation did not produce node.exe and LICENSE.'
    }
    $portableVersion = & $portableNodePath --version
    if ($LASTEXITCODE -ne 0 -or $portableVersion -ne 'v26.15.1') { throw "Portable Node runtime version verification failed: $portableVersion" }
    $portableFiles = @(Get-ChildItem -LiteralPath (Split-Path -Parent $portableNodePath) -File)
    if ($portableFiles.Count -ne 2) { throw "Portable Node runtime contains unexpected files: $($portableFiles.Count)" }

    $dataRoot = Join-Path $temporaryRootFull 'diagnostics\data'
    $diagnosePath = Join-Path $packageRoot 'diagnose.ps1'
    & powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File $diagnosePath -Port 0 -DataRoot $dataRoot | Out-Null
    $missingHealthExit = $LASTEXITCODE
    $diagnosticPath = Join-Path $dataRoot 'diagnostic-last.json'
    if (-not (Test-Path -LiteralPath $diagnosticPath -PathType Leaf)) { throw '诊断未生成 JSON 结果文件。' }
    function Get-DiagnosticByName($Items, [string]$Name) {
        return @($Items | Where-Object { $_.name -eq $Name } | Select-Object -First 1)[0]
    }
    $initialDiagnostics = @(ConvertFrom-Json -InputObject (Get-Content -LiteralPath $diagnosticPath -Raw -Encoding UTF8))
    $missingHealth = Get-DiagnosticByName $initialDiagnostics '工具条注入状态'
    if ($null -eq $missingHealth -or $missingHealth.status -ne 'unavailable' -or $missingHealthExit -ne 2) {
        throw '缺少工具条健康文件时，诊断不得推断工具条状态。'
    }
    foreach ($name in @('当前模型','推理档位','权限状态','账号累计 Token','Codex App Server 可读线程数')) {
        $entry = Get-DiagnosticByName $initialDiagnostics $name
        if ($null -eq $entry -or $entry.status -ne 'unavailable') {
            throw "没有宿主数据源时，$name 必须为 unavailable。"
        }
    }
    $webBackend = Get-DiagnosticByName $initialDiagnostics 'ChatGPT 网页后台线程调度'
    if ($null -eq $webBackend -or $webBackend.status -ne 'unsupported') {
        throw '不得将 Codex App Server 描述为 ChatGPT 网页后台线程调度接口。'
    }

    $health = [ordered]@{
        agentRunning = $true
        cdpConnected = $true
        supportedTargetCount = 2
        lastInjectionStatus = 'installed'
        lastErrorCode = $null
        checkedAt = [DateTime]::UtcNow.ToString('o')
    }
    $health | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $dataRoot 'health.json') -Encoding UTF8
    & powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File $diagnosePath -Port 0 -DataRoot $dataRoot | Out-Null
    $healthExit = $LASTEXITCODE
    $refreshedDiagnostics = ConvertFrom-Json -InputObject (Get-Content -LiteralPath $diagnosticPath -Raw -Encoding UTF8)
    $observedHealth = Get-DiagnosticByName $refreshedDiagnostics '工具条注入状态'
    if ($observedHealth.status -ne 'available' -or $observedHealth.detail -notmatch 'installed') {
        throw '诊断没有回读工具栏代理写入的 health.json 字段。'
    }
    if ($healthExit -ne 2) { throw '宿主无可用指标时诊断应保留非零“未完成”退出状态。' }

    $health.cdpConnected = $false
    $health | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $dataRoot 'health.json') -Encoding UTF8
    & powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File $diagnosePath -Port 0 -DataRoot $dataRoot | Out-Null
    $disconnectedExit = $LASTEXITCODE
    $disconnectedDiagnostics = ConvertFrom-Json -InputObject (Get-Content -LiteralPath $diagnosticPath -Raw -Encoding UTF8)
    $disconnectedHealth = Get-DiagnosticByName $disconnectedDiagnostics '工具条注入状态'
    if ($disconnectedHealth.status -ne 'disconnected' -or $disconnectedExit -ne 2) {
        throw 'CDP 已断开时，诊断不能把新鲜健康记录标成工具条可用。'
    }
    $health.cdpConnected = $true

    $health.checkedAt = [DateTime]::UtcNow.AddSeconds(-30).ToString('o')
    $health | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $dataRoot 'health.json') -Encoding UTF8
    & powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File $diagnosePath -Port 0 -DataRoot $dataRoot | Out-Null
    $staleExit = $LASTEXITCODE
    $staleDiagnostics = ConvertFrom-Json -InputObject (Get-Content -LiteralPath $diagnosticPath -Raw -Encoding UTF8)
    $staleHealth = Get-DiagnosticByName $staleDiagnostics '工具条注入状态'
    if ($staleHealth.status -ne 'stale' -or $staleExit -ne 2) { throw '过期工具条健康记录应显示 stale 并返回诊断未完成。' }

    $launcherTestRoot = Join-Path $temporaryRootFull 'EXE launcher path with 空格'
    New-Item -ItemType Directory -Path $launcherTestRoot -Force | Out-Null
    $exePath = Join-Path $launcherTestRoot 'GPT客户端助手.exe'
    Copy-Item -LiteralPath (Join-Path $packageRoot 'GPT客户端助手.exe') -Destination $exePath
    $markerPath = Join-Path $temporaryRootFull 'launcher-marker.txt'
    $batchContents = "@echo off`r`necho started>`"$markerPath`"`r`n"
    [IO.File]::WriteAllText((Join-Path $launcherTestRoot '启动助手.bat'), $batchContents, [Text.Encoding]::ASCII)
    & $exePath
    if ($LASTEXITCODE -ne 0) { throw "EXE 返回非零退出码：$LASTEXITCODE" }
    $markerDeadline = [DateTime]::UtcNow.AddSeconds(8)
    while (-not (Test-Path -LiteralPath $markerPath) -and [DateTime]::UtcNow -lt $markerDeadline) {
        Start-Sleep -Milliseconds 100
    }
    if (-not (Test-Path -LiteralPath $markerPath)) { throw 'EXE 未从包含空格和中文的目录启动旁置 BAT 文件。' }

    Write-Host "PowerShell 语法检查：$($scriptFiles.Count) 个脚本 PASS"
    Write-Host 'Node.js runtime rollback: pre-commit preservation and post-install recovery PASS'
    Write-Host 'BAT 相对路径检查：5 个入口 PASS'
    Write-Host 'MCP stdio 启动器：PATH 隔离下 NVM_SYMLINK 解析与外部数据目录映射 PASS'
    if ($NodeArchivePath) {
        Write-Host 'Node.js v26.15.1 supplied ZIP、固定 SHA-256、版本和最小解压核验：PASS'
    } else {
        Write-Host 'Node.js v26.15.1 官方清单、官方 ZIP、SHA-256、解压回读：PASS'
    }
    Write-Host "CDP 健康文件缺失时：$($missingHealth.status)"
    Write-Host "CDP 健康文件存在时：$($observedHealth.status)"
    Write-Host 'CDP 连接状态为 false 时：disconnected'
    Write-Host "CDP 健康文件过期时：$($staleHealth.status)"
    Write-Host '模型/权限/遥测数据源缺失时：均显示 unavailable'
    Write-Host 'EXE 旁置 BAT 启动（中文/空格路径）：PASS'
} finally {
    if (Test-Path -LiteralPath $temporaryRootFull) {
        $actualPath = [IO.Path]::GetFullPath($temporaryRootFull)
        if (-not $actualPath.StartsWith($temporaryBase, [StringComparison]::OrdinalIgnoreCase)) {
            throw "Refusing to clean test path outside temporary directory: $actualPath"
        }
        Remove-Item -LiteralPath $actualPath -Recurse -Force
    }
}
