function Restore-GcaNodeRuntimeAfterFailure {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)]
        [string]$RuntimeRoot,
        [Parameter(Mandatory = $true)]
        [string]$TargetDirectory,
        [string]$BackupDirectory,
        [bool]$TargetMoved,
        [bool]$TargetCreatedDuringInstall,
        [bool]$TargetCommitted,
        [string]$InstallError
    )

    if ($TargetCommitted) { return }
    $runtimeRootFull = [IO.Path]::GetFullPath($RuntimeRoot).TrimEnd('\')
    $runtimePrefix = $runtimeRootFull + '\'
    $targetFull = [IO.Path]::GetFullPath($TargetDirectory)
    if (-not $targetFull.StartsWith($runtimePrefix, [StringComparison]::OrdinalIgnoreCase)) {
        throw "拒绝在 runtime 目录之外回滚安装：$targetFull"
    }
    $backupFull = $null
    if ($BackupDirectory) {
        $backupFull = [IO.Path]::GetFullPath($BackupDirectory)
        if (-not $backupFull.StartsWith($runtimePrefix, [StringComparison]::OrdinalIgnoreCase)) {
            throw "拒绝从 runtime 目录之外恢复备份：$backupFull"
        }
    }

    if ($TargetMoved -and $BackupDirectory -and (Test-Path -LiteralPath $backupFull)) {
        $failedDirectory = $null
        if (Test-Path -LiteralPath $targetFull) {
            $failedDirectory = Join-Path $runtimeRootFull ('.node-failed-' + [Guid]::NewGuid().ToString('N'))
            if (-not $failedDirectory.StartsWith($runtimePrefix, [StringComparison]::OrdinalIgnoreCase)) {
                throw "拒绝在 runtime 目录之外保存失败版本：$failedDirectory"
            }
            Move-Item -LiteralPath $targetFull -Destination $failedDirectory
        }

        try {
            Move-Item -LiteralPath $backupFull -Destination $targetFull
        } catch {
            throw "Node.js 安装失败，且无法恢复旧 runtime。原安装错误：$InstallError。旧 runtime 备份：$backupFull。新 runtime 暂存：$failedDirectory。恢复错误：$($_.Exception.Message)"
        }

        if ($failedDirectory -and (Test-Path -LiteralPath $failedDirectory)) {
            try { Remove-Item -LiteralPath $failedDirectory -Recurse -Force }
            catch { Write-Warning "旧 runtime 已恢复，但失败版本暂留在：$failedDirectory" }
        }
        return
    }

    if ($TargetMoved) {
        throw "Node.js 安装失败，旧 runtime 备份不存在，无法安全回滚。原安装错误：$InstallError。目标目录：$targetFull。备份目录：$backupFull"
    }

    if ($TargetCreatedDuringInstall -and (Test-Path -LiteralPath $targetFull)) {
        Remove-Item -LiteralPath $targetFull -Recurse -Force
    }
}
