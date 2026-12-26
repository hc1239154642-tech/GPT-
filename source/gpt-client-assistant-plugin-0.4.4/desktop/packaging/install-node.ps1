[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$InstallRoot,
    [string]$ArchiveSourcePath
)
$ErrorActionPreference = 'Stop'
$previousProgressPreference = $ProgressPreference
$ProgressPreference = 'SilentlyContinue'
. (Join-Path $PSScriptRoot 'node-runtime-transaction.ps1')

$version = '26.15.1'
$archiveName = "node-v$version-win-x64.zip"
$publishedSha256 = 'd2547f11d5f9b9d227c73ae32ce7c47ea9acfdf1fe77421268909c5e0c37de1e'
$releaseUri = "https://nodejs.org/dist/v$version"
$installRootFull = [IO.Path]::GetFullPath($InstallRoot).TrimEnd('\')
$runtimeRoot = [IO.Path]::GetFullPath((Join-Path $installRootFull 'runtime'))
$targetDirectory = Join-Path $runtimeRoot "node-v$version-win-x64"
$targetNode = Join-Path $targetDirectory 'node.exe'

function Assert-ChildPath([string]$Parent, [string]$Child) {
    $parentFull = [IO.Path]::GetFullPath($Parent).TrimEnd('\') + '\'
    $childFull = [IO.Path]::GetFullPath($Child)
    if (-not $childFull.StartsWith($parentFull, [StringComparison]::OrdinalIgnoreCase)) {
        throw "拒绝在运行时目录之外写入文件：$childFull"
    }
}

Assert-ChildPath -Parent $installRootFull -Child $runtimeRoot
New-Item -ItemType Directory -Path $runtimeRoot -Force | Out-Null
if (Test-Path -LiteralPath $targetNode -PathType Leaf) {
    try {
        $existingVersion = (& $targetNode --version 2>$null | Select-Object -First 1)
        if ($existingVersion -eq "v$version" -and (Test-Path -LiteralPath (Join-Path $targetDirectory 'LICENSE') -PathType Leaf)) {
            Write-Host "已存在经过版本核对的 Node.js $existingVersion portable runtime。"
            Write-Output $targetNode
            return
        }
    } catch {}
}

$stageDirectory = Join-Path $runtimeRoot ('.node-download-' + [Guid]::NewGuid().ToString('N'))
$payloadDirectory = Join-Path $stageDirectory 'payload'
$archivePath = Join-Path $stageDirectory $archiveName
Assert-ChildPath -Parent $runtimeRoot -Child $stageDirectory
New-Item -ItemType Directory -Path $payloadDirectory -Force | Out-Null
$previousSecurityProtocol = [Net.ServicePointManager]::SecurityProtocol
$backupDirectory = $null
$targetMoved = $false
$targetCreatedDuringInstall = $false
$targetCommitted = $false

try {
    if ($ArchiveSourcePath) {
        $sourceArchiveFull = [IO.Path]::GetFullPath($ArchiveSourcePath)
        if (-not (Test-Path -LiteralPath $sourceArchiveFull -PathType Leaf)) {
            throw "指定的 Node.js portable ZIP 不存在：$sourceArchiveFull"
        }
        Copy-Item -LiteralPath $sourceArchiveFull -Destination $archivePath
        Write-Host '使用调用方提供的 Node.js portable ZIP，并继续执行固定 SHA256 与内容核验。'
    } else {
        [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
        $checksumResponse = Invoke-WebRequest -Uri "$releaseUri/SHASUMS256.txt" -UseBasicParsing -TimeoutSec 60
        $checksumPattern = '^([A-Fa-f0-9]{64})\s+\*?' + [regex]::Escape($archiveName) + '$'
        $checksumRecord = @($checksumResponse.Content -split "`r?`n" | Where-Object { $_ -match $checksumPattern } | Select-Object -First 1)
        if ($checksumRecord.Count -ne 1) { throw '官方 SHA256 清单中找不到固定版本的 Windows x64 ZIP 条目。' }
        $manifestSha256 = [regex]::Match($checksumRecord[0], $checksumPattern).Groups[1].Value.ToLowerInvariant()
        if ($manifestSha256 -ne $publishedSha256) { throw '官方 SHA256 清单与安装器固定校验值不一致。' }

        Invoke-WebRequest -Uri "$releaseUri/$archiveName" -OutFile $archivePath -UseBasicParsing -TimeoutSec 600
    }
    $downloadSha256 = (Get-FileHash -LiteralPath $archivePath -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($downloadSha256 -ne $publishedSha256) { throw "Node.js ZIP SHA256 校验失败：$downloadSha256" }

    Add-Type -AssemblyName System.IO.Compression
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $archive = [IO.Compression.ZipFile]::OpenRead($archivePath)
    try {
        $archivePrefix = "node-v$version-win-x64/"
        $nodeEntry = $archive.GetEntry($archivePrefix + 'node.exe')
        $licenseEntry = $archive.GetEntry($archivePrefix + 'LICENSE')
        if (-not $licenseEntry) { $licenseEntry = $archive.GetEntry($archivePrefix + 'LICENSE.txt') }
        if (-not $nodeEntry -or -not $licenseEntry) { throw '固定版本 ZIP 缺少 node.exe 或官方 LICENSE 文件。' }
        foreach ($entry in @($nodeEntry, $licenseEntry)) {
            $entryName = if ($entry -eq $nodeEntry) { 'node.exe' } else { 'LICENSE' }
            $destination = Join-Path $payloadDirectory $entryName
            $inputStream = $entry.Open()
            $outputStream = [IO.File]::Open($destination, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
            try { $inputStream.CopyTo($outputStream) }
            finally { $outputStream.Dispose(); $inputStream.Dispose() }
        }
    } finally { $archive.Dispose() }

    $stagedNode = Join-Path $payloadDirectory 'node.exe'
$stagedVersionOutput = & $stagedNode --version 2>$null
$stagedExitCode = $LASTEXITCODE
$stagedVersion = [string](@($stagedVersionOutput)[0]).Trim()
if ($stagedExitCode -ne 0 -or $stagedVersion -ne "v$version") { throw "下载文件中 node.exe 版本核验失败：版本=$stagedVersion，退出代码=$stagedExitCode" }
    if ((Get-Item -LiteralPath (Join-Path $payloadDirectory 'LICENSE')).Length -le 0) { throw '官方 LICENSE 文件为空。' }

    if (Test-Path -LiteralPath $targetDirectory) {
        $backupDirectory = Join-Path $runtimeRoot ('.node-previous-' + [Guid]::NewGuid().ToString('N'))
        Assert-ChildPath -Parent $runtimeRoot -Child $backupDirectory
        Move-Item -LiteralPath $targetDirectory -Destination $backupDirectory
        $targetMoved = $true
    }
    Move-Item -LiteralPath $payloadDirectory -Destination $targetDirectory
$targetCreatedDuringInstall = $true
$installedVersionOutput = & $targetNode --version 2>$null
$installedExitCode = $LASTEXITCODE
$installedVersion = [string](@($installedVersionOutput)[0]).Trim()
if ($installedExitCode -ne 0 -or $installedVersion -ne "v$version") { throw "安装后 Node.js 版本核验失败：版本=$installedVersion，退出代码=$installedExitCode" }
    $targetCommitted = $true
    if ($targetMoved -and (Test-Path -LiteralPath $backupDirectory)) {
        try {
            Assert-ChildPath -Parent $runtimeRoot -Child $backupDirectory
            Remove-Item -LiteralPath $backupDirectory -Recurse -Force
        } catch { Write-Warning "新版本已验证，旧 runtime 备份暂未清理：$backupDirectory" }
    }
    Write-Host "Node.js $installedVersion 已从官方 ZIP 下载、校验并安装。"
    Write-Host "归档 SHA256：$downloadSha256"
    Write-Output $targetNode
} catch {
    $installError = $_.Exception.Message
    Restore-GcaNodeRuntimeAfterFailure `
        -RuntimeRoot $runtimeRoot `
        -TargetDirectory $targetDirectory `
        -BackupDirectory $backupDirectory `
        -TargetMoved $targetMoved `
        -TargetCreatedDuringInstall $targetCreatedDuringInstall `
        -TargetCommitted $targetCommitted `
        -InstallError $installError
    throw
} finally {
    [Net.ServicePointManager]::SecurityProtocol = $previousSecurityProtocol
    $ProgressPreference = $previousProgressPreference
    if (Test-Path -LiteralPath $stageDirectory) {
        try {
            Assert-ChildPath -Parent $runtimeRoot -Child $stageDirectory
            Remove-Item -LiteralPath $stageDirectory -Recurse -Force
        } catch { Write-Warning "暂时无法清理下载暂存目录：$stageDirectory" }
    }
}
