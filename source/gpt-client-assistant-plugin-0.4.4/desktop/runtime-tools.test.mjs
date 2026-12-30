import test from "node:test";
import assert from "node:assert/strict";
import { callRuntimeTool, RUNTIME_TOOL_NAMES } from "./runtime-tools.mjs";

function fakeRuntime({ globalEnabled = true, memoryEnabled = true } = {}) {
  const state = {
    controls: {
      featuresEnabled: { value: globalEnabled },
      features: { memory: { value: memoryEnabled } }
    },
    task: { taskId: "task-current", objective: "current objective" },
    contextMemories: []
  };
  return {
    state,
    async snapshot() { return state; },
    async dispatch() { throw new Error("unexpected dispatch"); }
  };
}

test("MCP memory search obeys global and per-feature disable switches", async () => {
  for (const runtime of [fakeRuntime({ memoryEnabled: false }), fakeRuntime({ globalEnabled: false })]) {
    const result = await callRuntimeTool(RUNTIME_TOOL_NAMES.searchMemory, { query: "current" }, runtime);
    assert.equal(result.isError, true);
    assert.match(result.structuredContent.message, /memory feature is disabled/);
  }
});

test("MCP context assembly obeys global and per-feature disable switches", async () => {
  for (const runtime of [fakeRuntime({ memoryEnabled: false }), fakeRuntime({ globalEnabled: false })]) {
    const result = await callRuntimeTool(RUNTIME_TOOL_NAMES.buildContext, { taskId: "task-current" }, runtime);
    assert.equal(result.isError, true);
    assert.match(result.structuredContent.message, /memory feature is disabled/);
  }
});

test("MCP memory search and context assembly remain available when enabled", async () => {
  const runtime = fakeRuntime();
  const search = await callRuntimeTool(RUNTIME_TOOL_NAMES.searchMemory, { query: "current" }, runtime);
  const build = await callRuntimeTool(RUNTIME_TOOL_NAMES.buildContext, { taskId: "task-current" }, runtime);
  assert.equal(search.isError, false);
  assert.equal(build.isError, false);
});
