import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const desktopDir = dirname(fileURLToPath(import.meta.url));
const common = await readFile(join(desktopDir, 'packaging', 'common.ps1'), 'utf8');
const launcher = await readFile(join(desktopDir, 'launch-with-toolbar.ps1'), 'utf8');
const restore = await readFile(join(desktopDir, 'packaging', 'restore.ps1'), 'utf8');

test('MSIX activation manager is created explicitly in CLSCTX_LOCAL_SERVER', () => {
  assert.ok(common.includes('CoCreateInstance('));
  assert.ok(common.includes('CLSCTX_LOCAL_SERVER = 0x4'));
  assert.ok(common.includes('CoCreateInstance(ref classId, IntPtr.Zero, CLSCTX_LOCAL_SERVER'));
  assert.ok(common.includes('arguments ?? String.Empty'));
  assert.ok(!common.includes('Activator.CreateInstance'));
  assert.ok(!common.includes('Type.GetTypeFromCLSID'));
});

test('ChatGPT AUMID comes from the package family and selected manifest Application Id', () => {
  assert.ok(common.includes("Aumid = $package.PackageFamilyName + '!' + $app.GetAttribute('Id')"));
  assert.ok(common.includes('ExecutablePath = $executablePath'));
  assert.ok(common.includes('拒绝猜测第一个应用入口'));
});

test('Shell fallback uses registered AppsFolder identity and does not bypass package permissions', () => {
  assert.ok(common.includes('shell:AppsFolder\\$Aumid'));
  assert.ok(common.includes('ArgumentsForwarded = $false'));
  const all = common + launcher + restore;
  assert.doesNotMatch(all, /takeown\.exe|icacls\.exe|Set-Acl|runas\.exe|Start-Process\s+-FilePath\s+\$exe/i);
});

test('toolbar launcher shares activation code and only falls back when ChatGPT is not running', () => {
  assert.ok(launcher.includes("packaging\\common.ps1"));
  assert.ok(launcher.includes('Invoke-GcaChatGPTActivation -Aumid $aumid -Arguments $arguments'));
  assert.ok(launcher.includes('Write-GcaChatGPTActivationDiagnostics'));
  assert.ok(launcher.includes('Invoke-GcaChatGPTShellActivation -Aumid $aumid'));
  assert.ok(launcher.includes('alreadyRunningAfterFailure.Count -eq 0'));
  assert.ok(launcher.includes('--remote-debugging-address=127.0.0.1'));
  assert.ok(launcher.includes('没有注入脚本') || launcher.includes('没有执行注入'));
});

test('official-client restore shares COM activation and has the same safe fallback', () => {
  assert.ok(restore.includes("Invoke-GcaChatGPTActivation -Aumid $client.Aumid -Arguments ''"));
  assert.ok(restore.includes('Write-GcaChatGPTActivationDiagnostics'));
  assert.ok(restore.includes('Invoke-GcaChatGPTShellActivation -Aumid $client.Aumid'));
});

test('Windows packaging regression compiles the COM interop definition without launching the app', async () => {
  const packagingTest = await readFile(join(desktopDir, 'packaging', 'test-packaging.ps1'), 'utf8');
  assert.ok(common.includes('function Initialize-GcaChatGPTActivationInterop'));
  assert.ok(packagingTest.includes('Initialize-GcaChatGPTActivationInterop'));
});
