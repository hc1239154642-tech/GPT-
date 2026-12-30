Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Get-GcaPaths {
    $localAppData = [Environment]::GetFolderPath('LocalApplicationData')
    if (-not $localAppData -or -not [IO.Path]::IsPathRooted($localAppData)) { throw '无法解析当前用户的 LocalAppData 绝对路径。' }
    $programRoot = Join-Path $localAppData 'Programs\GPTClientAssistant'
    $programApp = Join-Path $programRoot 'app'
    $dataRoot = Join-Path $localAppData 'GPTClientAssistant'
    return [pscustomobject]@{
        ProgramRoot = $programRoot
        App = $programApp
        Data = Join-Path $dataRoot 'data'
        Config = Join-Path $dataRoot 'config.json'
        DesktopShortcut = Join-Path ([Environment]::GetFolderPath('Desktop')) 'GPT 客户端助手.lnk'
        StartMenu = Join-Path ([Environment]::GetFolderPath('Programs')) 'GPT 客户端助手'
    }
}

# node:sqlite with DatabaseSync readOnly requires Node.js v22.13.0 or newer.
function Get-GcaSupportedNodeVersion([string]$VersionText) {
    if ($VersionText -notmatch '^v?(\d+)\.(\d+)\.(\d+)$') { return $null }
    $major = [int]$Matches[1]
    $minor = [int]$Matches[2]
    if ($major -lt 22 -or ($major -eq 22 -and $minor -lt 13)) { return $null }
    return [pscustomobject]@{
        Version = "v$major.$minor.$([int]$Matches[3])"
        Major = $major
        Minor = $minor
    }
}

function Get-GcaNode([string]$BundledPath) {
    $candidates = [System.Collections.Generic.List[string]]::new()
    foreach ($name in @('node.exe', 'node')) {
        $command = Get-Command $name -ErrorAction SilentlyContinue
        if ($command -and $command.Source) { $candidates.Add($command.Source) }
    }
    foreach ($candidate in @(
        (Join-Path $env:ProgramFiles 'nodejs\node.exe'),
        (Join-Path $env:LOCALAPPDATA 'Programs\nodejs\node.exe'),
        (Join-Path $env:LOCALAPPDATA 'Volta\bin\node.exe'),
        (Join-Path $env:APPDATA 'nvm\node.exe'),
        (Join-Path $env:ProgramData 'chocolatey\bin\node.exe'),
        (Join-Path $env:USERPROFILE 'scoop\apps\nodejs\current\node.exe')
    )) {
        if ($candidate) { $candidates.Add($candidate) }
    }
    foreach ($linkRoot in @($env:NVM_SYMLINK, $env:NVM_HOME)) {
        if ($linkRoot) { $candidates.Add((Join-Path $linkRoot 'node.exe')) }
    }
    foreach ($candidate in ($candidates | Select-Object -Unique)) {
        if (-not (Test-Path -LiteralPath $candidate -PathType Leaf)) { continue }
        try {
            $versionText = (& $candidate --version 2>$null | Select-Object -First 1)
            $version = Get-GcaSupportedNodeVersion $versionText
            if ($version) {
                return [pscustomobject]@{
                    Path = (Get-Item -LiteralPath $candidate).FullName
                    Version = $version.Version
                    Major = $version.Major
                    Minor = $version.Minor
                    Source = 'system installation'
                }
            }
        } catch {}
    }
    if ($BundledPath -and (Test-Path -LiteralPath $BundledPath -PathType Leaf)) {
        try {
            $versionText = (& $BundledPath --version 2>$null | Select-Object -First 1)
            $version = Get-GcaSupportedNodeVersion $versionText
            if ($version) {
                return [pscustomobject]@{
                    Path = (Get-Item -LiteralPath $BundledPath).FullName
                    Version = $version.Version
                    Major = $version.Major
                    Minor = $version.Minor
                    Source = 'bundled portable runtime'
                }
            }
        } catch {}
    }
    return $null
}

function Get-GcaChatGPTApp {
    $packages = @(Get-AppxPackage -Name 'OpenAI.Codex' -ErrorAction SilentlyContinue)
    if (-not $packages) { return $null }
    $package = $packages | Sort-Object Version -Descending | Select-Object -First 1
    $manifest = Get-AppxPackageManifest -Package $package.PackageFullName
    $apps = @($manifest.SelectNodes("//*[local-name()='Application']"))
    $app = $apps | Where-Object { $_.GetAttribute('Executable') -match '(^|[\\/])ChatGPT\.exe$' } | Select-Object -First 1
    if (-not $app) {
        $app = $apps | Where-Object { $_.GetAttribute('Id') -match 'ChatGPT' } | Select-Object -First 1
    }
    if (-not $app -and $apps.Count -eq 1) { $app = $apps[0] }
    if (-not $app -or -not $app.GetAttribute('Id')) {
        throw '无法唯一确定 MSIX 中 ChatGPT 的 Application Id；拒绝猜测第一个应用入口。'
    }
    $executable = $app.GetAttribute('Executable')
    $executablePath = $null
    if ($executable) {
        $relativeExecutable = $executable -replace '/', '\'
        $executablePath = Join-Path $package.InstallLocation $relativeExecutable
    }
    $manifestFiles = [System.Collections.Generic.List[object]]::new()
    foreach ($node in @($app.SelectNodes(".//*"))) {
        foreach ($attribute in @($node.Attributes)) {
            if ($attribute.Name -notmatch '(Logo|Image)$' -or -not $attribute.Value -or $attribute.Value -match '^ms-resource:') { continue }
            $relativePath = $attribute.Value -replace '/', '\'
            if ([IO.Path]::IsPathRooted($relativePath)) { continue }
            $resolvedPath = Join-Path $package.InstallLocation $relativePath
            $manifestFiles.Add([pscustomobject]@{ Attribute = $attribute.Name; Path = $resolvedPath; Exists = (Test-Path -LiteralPath $resolvedPath -PathType Leaf) })
        }
    }
    $dependencyInfo = foreach ($dependencyNode in @($manifest.SelectNodes("//*[local-name()='PackageDependency']"))) {
        $dependencyName = $dependencyNode.GetAttribute('Name')
        $minimumVersion = $dependencyNode.GetAttribute('MinVersion')
        if (-not $dependencyName) { continue }
        $installed = @(Get-AppxPackage -Name $dependencyName -ErrorAction SilentlyContinue)
        $compatible = @($installed | Where-Object {
            if (-not $minimumVersion) { return $true }
            try { return ([version]$_.Version -ge [version]$minimumVersion) } catch { return $false }
        })
        [pscustomobject]@{
            Name = $dependencyName
            MinVersion = $minimumVersion
            InstalledVersions = @($installed | ForEach-Object { [string]$_.Version })
            Compatible = ($compatible.Count -gt 0)
        }
    }
    return [pscustomobject]@{
        Package = $package
        ApplicationId = $app.GetAttribute('Id')
        Executable = $executable
        ExecutablePath = $executablePath
        Aumid = $package.PackageFamilyName + '!' + $app.GetAttribute('Id')
        PackageStatus = [string]$package.Status
        ManifestFiles = @($manifestFiles)
        Dependencies = @($dependencyInfo)
    }
}

function Initialize-GcaChatGPTActivationInterop {
    if (-not ('GcaApplicationActivationManager' -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
[ComImport, Guid("2e941141-7f97-4756-ba1d-9decde894a3d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IGcaApplicationActivationManager {
    [PreserveSig] int ActivateApplication([MarshalAs(UnmanagedType.LPWStr)] string appUserModelId,
        [MarshalAs(UnmanagedType.LPWStr)] string arguments, int options, out uint processId);
}
public sealed class GcaActivationResult {
    public int CoCreateHResult { get; set; }
    public int ActivationHResult { get; set; }
    public uint ProcessId { get; set; }
    public string Stage { get; set; }
}
public static class GcaApplicationActivationManager {
    private const uint CLSCTX_LOCAL_SERVER = 0x4;
    [DllImport("ole32.dll", ExactSpelling = true)]
    private static extern int CoCreateInstance(ref Guid classId, IntPtr outer, uint context,
        ref Guid interfaceId, [MarshalAs(UnmanagedType.Interface)] out IGcaApplicationActivationManager manager);
    public static GcaActivationResult Activate(string appUserModelId, string arguments) {
        GcaActivationResult result = new GcaActivationResult();
        Guid classId = new Guid("45BA127D-10A8-46EA-8AB7-56EA9078943C");
        Guid interfaceId = new Guid("2e941141-7f97-4756-ba1d-9decde894a3d");
        IGcaApplicationActivationManager manager = null;
        result.Stage = "CoCreateInstance";
        result.CoCreateHResult = CoCreateInstance(ref classId, IntPtr.Zero, CLSCTX_LOCAL_SERVER, ref interfaceId, out manager);
        if (result.CoCreateHResult < 0) return result;
        try {
            uint processId;
            result.Stage = "ActivateApplication";
            result.ActivationHResult = manager.ActivateApplication(appUserModelId, arguments ?? String.Empty, 0, out processId);
            result.ProcessId = processId;
            return result;
        } finally {
            if (manager != null && Marshal.IsComObject(manager)) Marshal.ReleaseComObject(manager);
        }
    }
}
'@
    }
}

function Invoke-GcaChatGPTActivation([string]$Aumid, [string]$Arguments) {
    Initialize-GcaChatGPTActivationInterop
    return [GcaApplicationActivationManager]::Activate($Aumid, $Arguments)
}
function Get-GcaActivationFailureHResult($ActivationResult) {
    if ($null -eq $ActivationResult) { return 0 }
    if ([int]$ActivationResult.CoCreateHResult -lt 0) { return [int]$ActivationResult.CoCreateHResult }
    if ([int]$ActivationResult.ActivationHResult -lt 0) { return [int]$ActivationResult.ActivationHResult }
    return 0
}
function Format-GcaHResult([int]$HResult) {
    $bytes = [BitConverter]::GetBytes($HResult)
    return '0x' + [BitConverter]::ToUInt32($bytes, 0).ToString('X8')
}

function Invoke-GcaChatGPTShellActivation([string]$Aumid) {
    if (-not $Aumid) { throw 'Shell AppsFolder fallback requires a verified AUMID.' }
    $explorerPath = Join-Path $env:WINDIR 'explorer.exe'
    if (-not (Test-Path -LiteralPath $explorerPath -PathType Leaf)) {
        throw "Windows Shell launcher was not found: $explorerPath"
    }
    $target = "shell:AppsFolder\$Aumid"
    $launcher = Start-Process -FilePath $explorerPath -ArgumentList $target -PassThru -ErrorAction Stop
    return [pscustomobject]@{
        Method = 'Windows Shell AppsFolder'
        Target = $target
        LauncherProcessId = $launcher.Id
        ArgumentsForwarded = $false
    }
}

function Write-GcaChatGPTActivationDiagnostics($Client, [string]$Aumid, [string]$ExecutablePath, $ErrorRecord, $ActivationResult) {
    $nativeHResult = Get-GcaActivationFailureHResult $ActivationResult
    if ($null -ne $ActivationResult) {
        Write-Warning "IApplicationActivationManager 原生结果：Stage=$($ActivationResult.Stage)；CoCreateInstance=$(Format-GcaHResult ([int]$ActivationResult.CoCreateHResult))；ActivateApplication=$(Format-GcaHResult ([int]$ActivationResult.ActivationHResult))；PID=$($ActivationResult.ProcessId)"
    } else {
        Write-Warning 'IApplicationActivationManager 未返回结构化 HRESULT；失败发生在 COM 初始化或调用包装阶段。'
    }
    $exception = if ($ErrorRecord) { $ErrorRecord.Exception } else { $null }
    while ($null -ne $exception) {
        $exceptionHResult = 'UNKNOWN'
        try { $exceptionHResult = Format-GcaHResult ([int]$exception.HResult) } catch {}
        $message = (($exception.Message -replace '\s+', ' ').Trim())
        if ($message.Length -gt 500) { $message = $message.Substring(0, 500) + '…' }
        Write-Warning "Activation exception：Type=$($exception.GetType().FullName)；HRESULT=$exceptionHResult；Message=$message"
        $exception = $exception.InnerException
    }
    if ($nativeHResult -lt 0) { Write-Warning "IApplicationActivationManager 失败：原生 HRESULT=$(Format-GcaHResult $nativeHResult)；AUMID=$Aumid" }
    else { Write-Warning "IApplicationActivationManager 调用未提供失败 HRESULT；AUMID=$Aumid" }
    $Package = if ($Client.Package) { $Client.Package } else { $Client }
    if ($Package) {
        Write-Host "MSIX PackageFullName：$($Package.PackageFullName)"
        Write-Host "MSIX InstallLocation：$($Package.InstallLocation)"
        Write-Host "MSIX PackageStatus：$($Client.PackageStatus)"
        foreach ($manifestFile in @($Client.ManifestFiles)) {
            $state = if ($manifestFile.Exists) { '存在' } else { '缺失' }
            Write-Host "Manifest resource [$($manifestFile.Attribute)]：$state；$($manifestFile.Path)"
        }
        foreach ($dependency in @($Client.Dependencies)) {
            $state = if ($dependency.Compatible) { '已安装且版本兼容' } elseif ($dependency.InstalledVersions.Count) { '已安装但版本不满足' } else { '当前用户未注册' }
            Write-Warning "MSIX dependency：$($dependency.Name)；MinVersion=$($dependency.MinVersion)；Installed=$($dependency.InstalledVersions -join ',')；$state"
        }
    }
    if ($ExecutablePath) {
        Write-Host "Manifest executable：$ExecutablePath；存在=$(Test-Path -LiteralPath $ExecutablePath -PathType Leaf)"
    }
    if (Get-Command Get-StartApps -ErrorAction SilentlyContinue) {
        try {
            $startEntries = @(Get-StartApps | Where-Object { $_.AppID -eq $Aumid })
            if ($startEntries.Count) {
                foreach ($entry in $startEntries) { Write-Host "Start Apps identity：$($entry.Name) => $($entry.AppID)" }
            } else {
                Write-Warning 'Get-StartApps 中没有找到完全匹配的 AUMID；仍保留 Manifest 身份，不猜测其他入口。'
            }
        } catch { Write-Warning "Get-StartApps 查询失败：$($_.Exception.Message)" }
    }
    foreach ($logName in @(
        'Microsoft-Windows-AppModel-Runtime/Admin',
        'Microsoft-Windows-TWinUI/Operational',
        'Microsoft-Windows-AppXDeploymentServer/Operational',
        'Microsoft-Windows-AppxPackaging/Operational'
    )) {
        try {
            $events = @(Get-WinEvent -FilterHashtable @{ LogName = $logName; StartTime = (Get-Date).AddMinutes(-20) } -MaxEvents 80 -ErrorAction Stop |
                Where-Object {
                    $_.Message -and (
                        $_.Message.Contains([string]$Package.PackageFullName) -or
                        $_.Message.Contains([string]$Package.PackageFamilyName) -or
                        $_.Message.Contains([string]$Package.Name)
                    )
                } |
                Select-Object -First 8)
            foreach ($event in $events) {
                $message = (($event.Message -replace '\s+', ' ').Trim())
                if ($message.Length -gt 900) { $message = $message.Substring(0, 900) + '…' }
                Write-Warning "Activation event [$logName] ID=$($event.Id) Time=$($event.TimeCreated.ToString('o')) Message=$message"
            }
            if (-not $events.Count) { Write-Host "Activation event [$logName]：最近 15 分钟未找到匹配该 PackageFullName 的事件。" }
        } catch {}
    }
}

function Stop-GcaToolbarAgent([string[]]$AgentPaths) {
    $escapedPaths = @($AgentPaths | Where-Object { $_ } | ForEach-Object { [regex]::Escape([IO.Path]::GetFullPath($_)) } | Select-Object -Unique)
    if (-not $escapedPaths.Count) { return 0 }
    $matches = @(Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue | Where-Object {
        if (-not $_.CommandLine) { return $false }
        foreach ($escapedPath in $escapedPaths) {
            if ($_.CommandLine -match $escapedPath) { return $true }
        }
        return $false
    })
    foreach ($process in $matches) {
        Stop-Process -Id $process.ProcessId -Force -ErrorAction SilentlyContinue
    }
    Start-Sleep -Milliseconds 200
    $remaining = @(Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue | Where-Object {
        if (-not $_.CommandLine) { return $false }
        foreach ($escapedPath in $escapedPaths) {
            if ($_.CommandLine -match $escapedPath) { return $true }
        }
        return $false
    })
    if ($remaining.Count) {
        throw "有 $($remaining.Count) 个匹配的工具条代理进程仍在运行。"
    }
    return $matches.Count
}

function New-GcaShortcut([string]$Path, [string]$Target, [string]$Arguments, [string]$WorkingDirectory) {
    $shell = New-Object -ComObject WScript.Shell
    $shortcut = $shell.CreateShortcut($Path)
    $shortcut.TargetPath = $Target
    $shortcut.Arguments = $Arguments
    $shortcut.WorkingDirectory = $WorkingDirectory
    $shortcut.Description = 'GPT 客户端助手'
    $shortcut.Save()
}
