[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$dotnet = Get-Command 'dotnet.exe' -ErrorAction SilentlyContinue
if (-not $dotnet) { throw '构建 EXE 需要 .NET SDK 的 Roslyn 编译器。安装包附带的 EXE 可直接运行。' }
$sdkRoot = Join-Path $env:ProgramFiles 'dotnet\sdk'
$compiler = Get-ChildItem -LiteralPath $sdkRoot -Directory -ErrorAction SilentlyContinue |
    Sort-Object { [version]$_.Name } -Descending |
    ForEach-Object { Join-Path $_.FullName 'Roslyn\bincore\csc.dll' } |
    Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } |
    Select-Object -First 1
if (-not $compiler) { throw "在 $sdkRoot 下未找到 Roslyn C# 编译器。" }
$framework = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319'
if (-not (Test-Path -LiteralPath (Join-Path $framework 'mscorlib.dll') -PathType Leaf)) {
    $framework = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319'
}
if (-not (Test-Path -LiteralPath (Join-Path $framework 'mscorlib.dll') -PathType Leaf)) { throw '未找到 .NET Framework 4 引用程序集。' }
$source = Join-Path $PSScriptRoot 'Launcher.cs'
$output = Join-Path $PSScriptRoot 'GPT客户端助手.exe'
$arguments = @(
    '/nologo',
    '/noconfig',
    '/nostdlib',
    '/target:exe',
    '/optimize+',
    '/deterministic+',
    "/reference:$framework\mscorlib.dll",
    "/reference:$framework\System.dll",
    "/reference:$framework\System.Core.dll",
    "/out:$output",
    $source
)
& $dotnet.Source $compiler @arguments
if ($LASTEXITCODE -ne 0) { throw "EXE 编译失败，退出代码 $LASTEXITCODE。" }
if (-not (Test-Path -LiteralPath $output -PathType Leaf)) { throw '编译器未生成预期 EXE。' }
Get-Item -LiteralPath $output | Select-Object FullName, Length, LastWriteTime
Write-Host "EXE SHA-256：$((Get-FileHash -LiteralPath $output -Algorithm SHA256).Hash)"
