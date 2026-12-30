[CmdletBinding()]
param()
. (Join-Path $PSScriptRoot 'common.ps1')

$paths = Get-GcaPaths
$sourceRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$targetRoot = [IO.Path]::GetFullPath($paths.App)
$manifestPath = Join-Path $sourceRoot 'plugin.json'
if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) { throw "找不到插件清单：$manifestPath" }
$productVersion = (Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json).version
if (-not $productVersion) { throw '插件清单中没有产品版本。' }
New-Item -ItemType Directory -Path $paths.ProgramRoot -Force | Out-Null

if (-not [string]::Equals($sourceRoot.TrimEnd('\'), $targetRoot.TrimEnd('\'), [StringComparison]::OrdinalIgnoreCase)) {
    New-Item -ItemType Directory -Path $targetRoot -Force | Out-Null
    foreach ($entry in Get-ChildItem -LiteralPath $sourceRoot -Force) {
        Copy-Item -LiteralPath $entry.FullName -Destination $targetRoot -Recurse -Force
    }
}

New-Item -ItemType Directory -Path $paths.Data -Force | Out-Null
if (-not (Test-Path -LiteralPath $paths.Config)) {
    $config = [ordered]@{
        schemaVersion = 1
        productVersion = $productVersion
        installedAt = [DateTime]::UtcNow.ToString('o')
        dataDirectory = $paths.Data
        team = [ordered]@{ enabled = $false; roles = @() }
        controls = [ordered]@{ puaEnabled = $false; puaModule = @{ value = 'core'; status = 'local-only'; source = 'local-runtime'; observedAt = $null }; complexity = @{ value = 'T3'; status = 'local-only'; source = 'local-runtime'; observedAt = $null }; parameters = @{} }
    }
    $config | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $paths.Config -Encoding UTF8
}

$env:GCA_DATA_DIR = $paths.Data
$launchBat = Join-Path $paths.App 'desktop\packaging\启动助手.bat'
$diagnoseBat = Join-Path $paths.App 'desktop\packaging\配置与诊断.bat'
$restoreBat = Join-Path $paths.App 'desktop\packaging\恢复官方客户端.bat'
$uninstallBat = Join-Path $paths.App 'desktop\packaging\卸载.bat'
$exe = Join-Path $paths.App 'desktop\packaging\GPT客户端助手.exe'
New-Item -ItemType Directory -Path $paths.StartMenu -Force | Out-Null
New-GcaShortcut -Path (Join-Path $paths.StartMenu '启动助手.lnk') -Target $launchBat -Arguments '' -WorkingDirectory (Split-Path -Parent $launchBat)
New-GcaShortcut -Path (Join-Path $paths.StartMenu '配置与诊断.lnk') -Target $diagnoseBat -Arguments '' -WorkingDirectory (Split-Path -Parent $diagnoseBat)
New-GcaShortcut -Path (Join-Path $paths.StartMenu '恢复官方客户端.lnk') -Target $restoreBat -Arguments '' -WorkingDirectory (Split-Path -Parent $restoreBat)
New-GcaShortcut -Path (Join-Path $paths.StartMenu '卸载.lnk') -Target $uninstallBat -Arguments '' -WorkingDirectory (Split-Path -Parent $uninstallBat)
if (Test-Path -LiteralPath $exe) {
    New-GcaShortcut -Path $paths.DesktopShortcut -Target $exe -Arguments '' -WorkingDirectory (Split-Path -Parent $exe)
}

$bundledNode = Join-Path $paths.ProgramRoot 'runtime\node-v26.15.1-win-x64\node.exe'
$node = Get-GcaNode -BundledPath $bundledNode
$nodeReady = $null -ne $node
if (-not $nodeReady) {
    try {
        Write-Host '未检测到 Node.js 22.13+，正在下载并校验官方 Node.js LTS portable ZIP。'
        $nodePath = & (Join-Path $PSScriptRoot 'install-node.ps1') -InstallRoot $paths.ProgramRoot
        if ($LASTEXITCODE -ne 0 -or -not $nodePath) { throw 'Node.js portable 安装脚本未返回可执行文件路径。' }
        $node = Get-GcaNode -BundledPath $nodePath
        $nodeReady = $null -ne $node
    } catch { Write-Warning "自动安装 Node.js 未完成：$($_.Exception.Message)" }
}
$client = Get-GcaChatGPTApp
Write-Host 'GPT 客户端助手文件已安装。'
Write-Host "程序目录：$($paths.App)"
Write-Host "配置文件：$($paths.Config)"
Write-Host "助手数据：$($paths.Data)"
if ($nodeReady) { Write-Host "Node.js 检查通过：$($node.Version)（$($node.Source)）" } else { Write-Warning 'Node.js 22.13+ 未就绪。安装文件仍在，配置与诊断.bat 会显示失败原因。' }
if ($client) { Write-Host "ChatGPT MSIX 已检测：$($client.Package.Version)" } else { Write-Warning '未检测到当前 Windows 用户的 OpenAI.Codex MSIX。' }
Write-Host '安装没有关闭或修改正在运行的 ChatGPT。'
if (-not $nodeReady) { exit 2 }
