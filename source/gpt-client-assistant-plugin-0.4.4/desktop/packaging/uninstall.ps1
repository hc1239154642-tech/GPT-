[CmdletBinding()]
param()
. (Join-Path $PSScriptRoot 'common.ps1')
$paths = Get-GcaPaths
Write-Host '卸载只清理 GPT 客户端助手程序、快捷方式、本地配置和助手状态数据。'
Write-Host '不会删除 ChatGPT 会话，不修改或卸载官方 ChatGPT MSIX。'
Write-Host "程序目录：$($paths.ProgramRoot)"
Write-Host "配置：$($paths.Config)"
Write-Host "数据：$($paths.Data)"
Write-Host '输入 UNINSTALL 执行。'
$confirmation = Read-Host
if ($confirmation -ne 'UNINSTALL') { Write-Host '已取消，文件未删除。'; exit 0 }

$agentPaths = @(
    (Join-Path $paths.App 'desktop\toolbar-agent.mjs'),
    (Join-Path $PSScriptRoot '..\toolbar-agent.mjs')
)
$agentCount = Stop-GcaToolbarAgent $agentPaths
foreach ($shortcut in @($paths.DesktopShortcut, (Join-Path $paths.StartMenu '启动助手.lnk'), (Join-Path $paths.StartMenu '配置与诊断.lnk'), (Join-Path $paths.StartMenu '恢复官方客户端.lnk'), (Join-Path $paths.StartMenu '卸载.lnk'))) {
    if (Test-Path -LiteralPath $shortcut) { Remove-Item -LiteralPath $shortcut -Force }
}
if (Test-Path -LiteralPath $paths.StartMenu) {
    $remaining = @(Get-ChildItem -LiteralPath $paths.StartMenu -Force)
    if (-not $remaining.Count) { Remove-Item -LiteralPath $paths.StartMenu -Force }
}
if (Test-Path -LiteralPath $paths.ProgramRoot) { Remove-Item -LiteralPath $paths.ProgramRoot -Recurse -Force }
$dataRoot = Split-Path -Parent $paths.Data
if (Test-Path -LiteralPath $dataRoot) { Remove-Item -LiteralPath $dataRoot -Recurse -Force }
Write-Host "助手已卸载，已停止 $agentCount 个匹配安装路径的 Node 工具条代理。用户会话未触及。"
