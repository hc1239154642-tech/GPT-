[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
Write-Host '此操作会关闭 ChatGPT。请先保存所有未发送草稿。'
$confirm = Read-Host '输入 RESTORE 以关闭调试代理并正常重启客户端'
if ($confirm -ne 'RESTORE') { Write-Host '已取消。'; exit 0 }

Get-CimInstance Win32_Process |
    Where-Object { $_.Name -eq 'node.exe' -and $_.CommandLine -match 'toolbar-agent\.mjs' } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Get-Process -Name 'ChatGPT' -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep -Seconds 2
$package = Get-AppxPackage -Name 'OpenAI.Codex' | Sort-Object Version -Descending | Select-Object -First 1
if (-not $package) { throw '未找到 OpenAI.Codex 包；调试代理已停止，但未能自动重启客户端。' }
$manifest = Get-AppxPackageManifest -Package $package.PackageFullName
$apps = @($manifest.SelectNodes("//*[local-name()='Application']"))
$app = $apps | Where-Object { $_.GetAttribute('Executable') -match 'ChatGPT\.exe$' -or $_.GetAttribute('Id') -match 'ChatGPT' } | Select-Object -First 1
if (-not $app) { $app = $apps | Select-Object -First 1 }
if (-not $app) { throw '无法从 MSIX 清单中找到应用身份。' }
$aumid = $package.PackageFamilyName + '!' + $app.GetAttribute('Id')
if (-not ('ChatGPTActivationManager' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
[ComImport, Guid("2e941141-7f97-4756-ba1d-9decde894a3d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IApplicationActivationManager { [PreserveSig] int ActivateApplication([MarshalAs(UnmanagedType.LPWStr)] string appUserModelId, [MarshalAs(UnmanagedType.LPWStr)] string arguments, int options, out uint processId); }
public static class ChatGPTActivationManager {
 public static uint Activate(string id, string args) { Type t=Type.GetTypeFromCLSID(new Guid("45BA127D-10A8-46EA-8AB7-56EA9078943C"),true); object o=Activator.CreateInstance(t); try { uint pid; int hr=((IApplicationActivationManager)o).ActivateApplication(id,args,0,out pid); Marshal.ThrowExceptionForHR(hr); return pid; } finally { if(o!=null) Marshal.ReleaseComObject(o); } }
}
'@
}
$activatedProcessId = [ChatGPTActivationManager]::Activate($aumid, '')
Write-Host "已通过 Windows 应用激活接口正常重启 ChatGPT，进程 ID：$activatedProcessId（未附加 CDP 参数）。"
