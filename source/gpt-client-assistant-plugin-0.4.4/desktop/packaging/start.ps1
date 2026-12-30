[CmdletBinding()]
param()
. (Join-Path $PSScriptRoot 'common.ps1')
$paths = Get-GcaPaths
$applicationRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$agentScript = Join-Path $applicationRoot 'desktop\launch-with-toolbar.ps1'
if (-not (Test-Path -LiteralPath $agentScript -PathType Leaf)) {
    throw "找不到桌面工具条启动脚本：$agentScript。请核对安装包文件是否完整。"
}
New-Item -ItemType Directory -Path $paths.Data -Force | Out-Null
$env:GCA_DATA_DIR = $paths.Data
$bundledNodeCandidates = @(
    (Join-Path $applicationRoot 'runtime\node-v26.15.1-win-x64\node.exe'),
    (Join-Path $paths.ProgramRoot 'runtime\node-v26.15.1-win-x64\node.exe')
)
$bundledNode = $bundledNodeCandidates | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
$node = Get-GcaNode -BundledPath $bundledNode
if (-not $node) {
    $nodePath = & (Join-Path $PSScriptRoot 'install-node.ps1') -InstallRoot $paths.ProgramRoot
    if ($LASTEXITCODE -ne 0 -or -not $nodePath) { throw '无法取得可用的 Node.js 22.13+ portable runtime。' }
    $node = Get-GcaNode -BundledPath $nodePath
}
if (-not $node) { throw '没有可用的 Node.js 22.13+。' }
& $agentScript -NodePath $node.Path
exit $LASTEXITCODE
