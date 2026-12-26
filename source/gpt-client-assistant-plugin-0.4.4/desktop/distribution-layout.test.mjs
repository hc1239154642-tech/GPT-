import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
const sourceRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const build = await readFile(join(sourceRoot, 'desktop', 'packaging', 'build-distribution.ps1'), 'utf8');
const rootLaunchers = ['一键安装.bat', '启动助手.bat', '配置与诊断.bat', '恢复官方客户端.bat', '卸载.bat'];
test('user-facing BAT launchers exist only at distribution root, never in source desktop/packaging', async () => {
  assert.ok(build.includes("'desktop\\packaging\\' + $name"));
  assert.ok(build.includes('Remove-Item -LiteralPath $nestedLauncher -Force'));
  assert.ok(build.includes('Duplicate user-facing BAT launcher remains'));
  assert.ok(build.includes('SOURCE-MANIFEST.sha256'));
  assert.ok(build.includes('Get-FileHash -LiteralPath $manifestFile -Algorithm SHA256'));
  assert.ok(build.includes('duplicateManifestEntry'));
  for (const name of rootLaunchers) {
    assert.ok(build.includes(name));
    await assert.rejects(access(join(sourceRoot, 'desktop', 'packaging', name)));
  }
});
test('distribution preserves the internal MCP stdio launcher', () => {
  assert.ok(build.includes('Copy-Item -LiteralPath $_.FullName -Destination $outputRoot -Recurse -Force'));
  assert.ok(!rootLaunchers.includes('mcp-server.bat'));
});
