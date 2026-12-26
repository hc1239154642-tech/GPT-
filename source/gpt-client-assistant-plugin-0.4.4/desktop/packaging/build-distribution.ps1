[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$OutputDirectory,
    [Parameter(Mandatory = $true)]
    [string]$ArchivePath
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem

$sourceRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$outputRoot = [IO.Path]::GetFullPath($OutputDirectory)
$archiveFullPath = [IO.Path]::GetFullPath($ArchivePath)
if ($outputRoot.StartsWith($sourceRoot.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)) {
    throw 'Distribution output must be outside the source tree.'
}
if (Test-Path -LiteralPath $outputRoot) { Remove-Item -LiteralPath $outputRoot -Recurse -Force }
New-Item -ItemType Directory -Path $outputRoot -Force | Out-Null

Get-ChildItem -LiteralPath $sourceRoot -Force | ForEach-Object {
    Copy-Item -LiteralPath $_.FullName -Destination $outputRoot -Recurse -Force
}

$launchers = [ordered]@{
    '一键安装.bat' = 'desktop\packaging\install.ps1'
    '启动助手.bat' = 'desktop\packaging\start.ps1'
    '配置与诊断.bat' = 'desktop\packaging\diagnose.ps1'
    '恢复官方客户端.bat' = 'desktop\packaging\restore.ps1'
    '卸载.bat' = 'desktop\packaging\uninstall.ps1'
}
foreach ($name in $launchers.Keys) {
    $nestedLauncher = Join-Path $outputRoot ('desktop\packaging\' + $name)
    if (Test-Path -LiteralPath $nestedLauncher -PathType Leaf) {
        Remove-Item -LiteralPath $nestedLauncher -Force
    }
}
$distributionManifest = Join-Path $outputRoot 'SOURCE-MANIFEST.sha256'
if (-not (Test-Path -LiteralPath $distributionManifest -PathType Leaf)) {
    throw 'Distribution source manifest is missing.'
}
$duplicateManifestEntry = '^\s*[0-9a-fA-F]{64}\s+\./desktop/packaging/(一键安装|启动助手|配置与诊断|恢复官方客户端|卸载)\.bat
    $target = $launchers[$name]
    $body = '@echo off' + [Environment]::NewLine + 'setlocal' + [Environment]::NewLine + 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0' + $target + '"' + [Environment]::NewLine + 'exit /b %ERRORLEVEL%' + [Environment]::NewLine
    [IO.File]::WriteAllText((Join-Path $outputRoot $name), $body, [Text.Encoding]::ASCII)
}
Copy-Item -LiteralPath (Join-Path $sourceRoot 'desktop\packaging\README.zh-CN.md') -Destination (Join-Path $outputRoot 'README-安装说明.md') -Force

$requiredRootEntries = @(
    '一键安装.bat', '启动助手.bat', '配置与诊断.bat',
    '恢复官方客户端.bat', '卸载.bat', 'README-安装说明.md',
    'plugin.json', 'mcp.json', 'server.mjs', 'desktop', 'assets', 'skills'
)
foreach ($entry in $requiredRootEntries) {
    $path = Join-Path $outputRoot $entry
    if (-not (Test-Path -LiteralPath $path)) { throw "Distribution root is missing required entry: $entry" }
}
$manifestEntryCount = 0
foreach ($line in [IO.File]::ReadAllLines($distributionManifest)) {
    if (-not $line.Trim()) { continue }
    $parts = $line -split 's+', 2
    if ($parts.Count -ne 2) { throw "Invalid distribution manifest line: $line" }
    $relativePath = $parts[1].Trim()
    if ($relativePath.StartsWith('./')) { $relativePath = $relativePath.Substring(2) }
    $relativePath = $relativePath.Replace('/', '\')
    $manifestFile = Join-Path $outputRoot $relativePath
    if (-not (Test-Path -LiteralPath $manifestFile -PathType Leaf)) {
        throw "Distribution manifest points to a missing file: $relativePath"
    }
    $actualHash = (Get-FileHash -LiteralPath $manifestFile -Algorithm SHA256).Hash
    if ($actualHash -ine $parts[0]) {
        throw "Distribution manifest hash mismatch: $relativePath ($actualHash != $($parts[0]))"
    }
    $manifestEntryCount++
}
if ($manifestEntryCount -lt 1) { throw 'Distribution source manifest has no entries.' }
foreach ($name in $launchers.Keys) {
    $text = Get-Content -LiteralPath (Join-Path $outputRoot $name) -Raw
    if ($text -notmatch [regex]::Escape($launchers[$name])) {
        throw "Root launcher does not target the packaged installer: $name"
    }
    $nestedLauncher = Join-Path $outputRoot ('desktop\packaging\' + $name)
    if (Test-Path -LiteralPath $nestedLauncher -PathType Leaf) {
        throw "Duplicate user-facing BAT launcher remains under desktop/packaging: $name"
    }
}
$nestedArchives = @(Get-ChildItem -LiteralPath $outputRoot -Recurse -File -Filter '*.zip')
if ($nestedArchives.Count -gt 0) {
    throw "Nested ZIP payloads are forbidden: $($nestedArchives.FullName -join ', ')"
}

if (Test-Path -LiteralPath $archiveFullPath) { Remove-Item -LiteralPath $archiveFullPath -Force }
[IO.Compression.ZipFile]::CreateFromDirectory(
    $outputRoot, $archiveFullPath, [IO.Compression.CompressionLevel]::Optimal, $false
)
$archive = [IO.Compression.ZipFile]::OpenRead($archiveFullPath)
try {
    $entries = @($archive.Entries)
    $rootNames = @($entries | ForEach-Object { $_.FullName.TrimEnd('/').Split('/')[0] } | Sort-Object -Unique)
    foreach ($entry in $requiredRootEntries) {
        if ($entry -notin $rootNames) { throw "ZIP root does not contain required entry: $entry" }
    }
    if (@($entries | Where-Object { $_.FullName -match '(^|/)[^/]+\.zip$' }).Count -gt 0) {
        throw 'ZIP contains a nested ZIP payload.'
    }
    foreach ($entry in $entries) {
        if ($entry.FullName.EndsWith('/')) { continue }
        $stream = $entry.Open()
        try {
            $buffer = New-Object byte[] 8192
            while ($stream.Read($buffer, 0, $buffer.Length) -gt 0) { }
        } finally {
            $stream.Dispose()
        }
    }
} finally {
    $archive.Dispose()
}
$hash = (Get-FileHash -LiteralPath $archiveFullPath -Algorithm SHA256).Hash
Write-Host "DISTRIBUTION_ROOT_ENTRIES=$($requiredRootEntries -join ';')"
Write-Host "DISTRIBUTION_FILE_COUNT=$(@(Get-ChildItem -LiteralPath $outputRoot -Recurse -File).Count)"
Write-Host "DISTRIBUTION_ZIP_ENTRIES=$($entries.Count)"
Write-Host "DISTRIBUTION_ZIP_SHA256=$hash"
Write-Host 'DISTRIBUTION_LAYOUT=single-layer; root launchers and resources are direct entries; nested ZIPs=0'

$manifestLines = @([IO.File]::ReadAllLines($distributionManifest) | Where-Object { $_ -notmatch $duplicateManifestEntry })
[IO.File]::WriteAllLines($distributionManifest, [string[]]$manifestLines, [Text.UTF8Encoding]::new($false))
foreach ($name in $launchers.Keys) {
    $target = $launchers[$name]
    $body = '@echo off' + [Environment]::NewLine + 'setlocal' + [Environment]::NewLine + 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0' + $target + '"' + [Environment]::NewLine + 'exit /b %ERRORLEVEL%' + [Environment]::NewLine
    [IO.File]::WriteAllText((Join-Path $outputRoot $name), $body, [Text.Encoding]::ASCII)
}
Copy-Item -LiteralPath (Join-Path $sourceRoot 'desktop\packaging\README.zh-CN.md') -Destination (Join-Path $outputRoot 'README-安装说明.md') -Force

$requiredRootEntries = @(
    '一键安装.bat', '启动助手.bat', '配置与诊断.bat',
    '恢复官方客户端.bat', '卸载.bat', 'README-安装说明.md',
    'plugin.json', 'mcp.json', 'server.mjs', 'desktop', 'assets', 'skills'
)
foreach ($entry in $requiredRootEntries) {
    $path = Join-Path $outputRoot $entry
    if (-not (Test-Path -LiteralPath $path)) { throw "Distribution root is missing required entry: $entry" }
}
foreach ($name in $launchers.Keys) {
    $text = Get-Content -LiteralPath (Join-Path $outputRoot $name) -Raw
    if ($text -notmatch [regex]::Escape($launchers[$name])) {
        throw "Root launcher does not target the packaged installer: $name"
    }
    $nestedLauncher = Join-Path $outputRoot ('desktop\packaging\' + $name)
    if (Test-Path -LiteralPath $nestedLauncher -PathType Leaf) {
        throw "Duplicate user-facing BAT launcher remains under desktop/packaging: $name"
    }
}
$nestedArchives = @(Get-ChildItem -LiteralPath $outputRoot -Recurse -File -Filter '*.zip')
if ($nestedArchives.Count -gt 0) {
    throw "Nested ZIP payloads are forbidden: $($nestedArchives.FullName -join ', ')"
}

if (Test-Path -LiteralPath $archiveFullPath) { Remove-Item -LiteralPath $archiveFullPath -Force }
[IO.Compression.ZipFile]::CreateFromDirectory(
    $outputRoot, $archiveFullPath, [IO.Compression.CompressionLevel]::Optimal, $false
)
$archive = [IO.Compression.ZipFile]::OpenRead($archiveFullPath)
try {
    $entries = @($archive.Entries)
    $rootNames = @($entries | ForEach-Object { $_.FullName.TrimEnd('/').Split('/')[0] } | Sort-Object -Unique)
    foreach ($entry in $requiredRootEntries) {
        if ($entry -notin $rootNames) { throw "ZIP root does not contain required entry: $entry" }
    }
    if (@($entries | Where-Object { $_.FullName -match '(^|/)[^/]+\.zip$' }).Count -gt 0) {
        throw 'ZIP contains a nested ZIP payload.'
    }
    foreach ($entry in $entries) {
        if ($entry.FullName.EndsWith('/')) { continue }
        $stream = $entry.Open()
        try {
            $buffer = New-Object byte[] 8192
            while ($stream.Read($buffer, 0, $buffer.Length) -gt 0) { }
        } finally {
            $stream.Dispose()
        }
    }
} finally {
    $archive.Dispose()
}
$hash = (Get-FileHash -LiteralPath $archiveFullPath -Algorithm SHA256).Hash
Write-Host "DISTRIBUTION_ROOT_ENTRIES=$($requiredRootEntries -join ';')"
Write-Host "DISTRIBUTION_FILE_COUNT=$(@(Get-ChildItem -LiteralPath $outputRoot -Recurse -File).Count)"
Write-Host "DISTRIBUTION_ZIP_ENTRIES=$($entries.Count)"
Write-Host "DISTRIBUTION_ZIP_SHA256=$hash"
Write-Host 'DISTRIBUTION_LAYOUT=single-layer; root launchers and resources are direct entries; nested ZIPs=0'
