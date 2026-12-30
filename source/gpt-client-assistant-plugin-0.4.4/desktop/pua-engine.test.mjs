import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { buildPuaPrompt, PUA_ENGINE_VERSION } from "./pua-engine.mjs";

test("PUA prompt preserves task and adds actionable evidence-based workflow", () => {
  const result = buildPuaPrompt("修复上传失败", "T2");
  assert.match(result, /^修复上传失败/);
  assert.match(result, /诊断先行/);
  assert.match(result, /本质不同的验证路径/);
  assert.match(result, /证据优先/);
  assert.match(result, /T2/);
  assert.match(result, /PUA 子模块 core/);
  assert.match(result, new RegExp(PUA_ENGINE_VERSION.replaceAll(".", "\\.")));
});

test("PUA prompt rejects unbounded retries and unsafe permission changes", () => {
  const result = buildPuaPrompt("task");
  assert.match(result, /不得绕过权限/);
  assert.match(result, /不进行无限循环/);
  assert.match(result, /用户可随时要求停止/);
  assert.doesNotMatch(result, /禁止说.*无法解决/);
});

test("PUA modules provide distinct role and workflow guidance", () => {
  assert.match(buildPuaPrompt("task", "T3", "debugging"), /提出至少两个可区分假设/);
  assert.match(buildPuaPrompt("task", "T3", "evidence"), /要求—实现位置—验证命令/);
  assert.match(buildPuaPrompt("task", "T3", "again"), /为什么原路径不再值得重复/);
  assert.match(buildPuaPrompt("task", "T3", "done-check"), /对照原始验收要求逐项核查/);
  assert.match(buildPuaPrompt("task", "T3", "p7"), /三问自审/);
  assert.match(buildPuaPrompt("task", "T3", "p9"), /输入\/输出\/依赖\/验收/);
  assert.match(buildPuaPrompt("task", "T3", "p10"), /迁移成本和回滚路径/);
  assert.match(buildPuaPrompt("task", "T3", "bounded-loop"), /提示词层面最多推进 5 轮/);
});

test("PUA prompt falls back to safe complexity defaults", () => {
  const result = buildPuaPrompt("task", "unexpected");
  assert.match(result, /任务复杂度 T3/);
});

test("empty prompt is returned unchanged", () => {
  assert.equal(buildPuaPrompt("", "T1"), "");
  assert.equal(buildPuaPrompt(null, "T1"), null);
});

test("serialized browser prompt builder is self-contained", () => {
  const browserBuilder = vm.runInNewContext(`(${buildPuaPrompt.toString()})`);
  const result = browserBuilder("serialized task", "T1", "evidence");
  assert.match(result, /serialized task/);
  assert.match(result, /PUA 子模块 evidence/);
  assert.match(result, /执行协议 v1\.1\.0/);
});
