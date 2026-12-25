import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { AssistantRuntime } from "./runtime.mjs";
import { callRuntimeTool, getRuntimeTools, RUNTIME_TOOL_NAMES } from "./runtime-tools.mjs";

async function withRuntime(run) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "gca-context-runtime-"));
  const runtime = new AssistantRuntime({ dataDir, now: () => Date.parse("2026-12-24T12:00:00Z") });
  try {
    await runtime.initialize();
    await run(runtime, dataDir);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
}

test("runtime persists provenance-aware memories separately from task progress", async () => {
  await withRuntime(async (runtime, dataDir) => {
    await runtime.dispatch({ type: "context.memory.save", memory: {
      kind: "semantic", content: "Use evidence-backed release verification", source: "user instruction", trust: "user-provided", importance: 0.9
    } });
    const snapshot = await runtime.snapshot();
    assert.equal(snapshot.contextMemories.length, 1);
    assert.equal(snapshot.task.taskId, null);
    assert.equal(snapshot.contextMemories[0].source, "user instruction");
    const persisted = JSON.parse(await readFile(path.join(dataDir, "runtime-state.json"), "utf8"));
    assert.equal(persisted.contextMemories[0].kind, "semantic");
  });
});

test("MCP save action writes a provenance-labelled memory through the shared runtime", async () => {
  await withRuntime(async (runtime) => {
    const result = await callRuntimeTool(RUNTIME_TOOL_NAMES.saveMemory, {
      kind: "semantic", content: "Provider profile must be verified", source: "user request", trust: "user-provided", importance: 0.8
    }, runtime);
    assert.equal(result.isError, false);
    assert.equal(result.structuredContent.state.contextMemories[0].trust, "user-provided");
  });
});

test("MCP memory writes cannot self-assert host-observed provenance", async () => {
  await withRuntime(async (runtime) => {
    await assert.rejects(() => runtime.dispatch({ type: "context.memory.save", memory: {
      kind: "semantic", content: "Claimed host observation", source: "claimed host", trust: "observed"
    } }), /trusted host-observation adapter/);
  });
});

test("memory save deduplicates identical content within the same scope", async () => {
  await withRuntime(async (runtime) => {
    const memory = { kind: "procedural", content: "Run node --test for regression", source: "test guide" };
    await runtime.dispatch({ type: "context.memory.save", memory });
    await runtime.dispatch({ type: "context.memory.save", memory });
    assert.equal((await runtime.snapshot()).contextMemories.length, 1);
  });
});

test("memory archive preserves the record but removes it from default retrieval", async () => {
  await withRuntime(async (runtime) => {
    await runtime.dispatch({ type: "context.memory.save", memory: { kind: "episodic", content: "Previous test run was incomplete", source: "test run" } });
    const id = (await runtime.snapshot()).contextMemories[0].id;
    await runtime.dispatch({ type: "context.memory.archive", id });
    const result = await callRuntimeTool(RUNTIME_TOOL_NAMES.searchMemory, { query: "test run" }, runtime);
    assert.equal(result.structuredContent.state.records.length, 0);
    assert.equal((await runtime.snapshot()).contextMemories[0].status, "archived");
  });
});

test("MCP memory tools expose read-only search and task-context assembly plus bounded writes", () => {
  const tools = getRuntimeTools();
  const search = tools.find((item) => item.name === RUNTIME_TOOL_NAMES.searchMemory);
  const build = tools.find((item) => item.name === RUNTIME_TOOL_NAMES.buildContext);
  const save = tools.find((item) => item.name === RUNTIME_TOOL_NAMES.saveMemory);
  assert.equal(search.annotations.readOnlyHint, true);
  assert.equal(build.annotations.readOnlyHint, true);
  assert.equal(save.inputSchema.properties.kind.enum.length, 3);
  assert.equal(save.inputSchema.properties.trust.enum.includes("untrusted"), true);
  assert.ok(tools.some((item) => item.name === RUNTIME_TOOL_NAMES.supersedeMemory));
});

test("context build never leaks task state from a different task identifier", async () => {
  await withRuntime(async (runtime) => {
    const result = await callRuntimeTool(RUNTIME_TOOL_NAMES.buildContext, { taskId: "not-the-active-task", budgetTokens: 100 }, runtime);
    assert.equal(result.structuredContent.state.isolation.taskStateIncluded, false);
    assert.equal(result.structuredContent.state.isolation.foreignTaskStateIncluded, false);
  });
});

test("context build includes matching task state only after a real current-session observation", async () => {
  await withRuntime(async (runtime) => {
    const sessionId = "session-current-123";
    await runtime.recordHostObservation({ openSessionIds: [sessionId] }, { source: "test-host" });
    const started = await runtime.dispatch({ type: "task.start", objective: "Verify current task context", selectedSessionId: sessionId });
    const result = await callRuntimeTool(RUNTIME_TOOL_NAMES.buildContext, { taskId: started.task.taskId, budgetTokens: 1000 }, runtime);
    assert.equal(result.structuredContent.state.isolation.taskStateIncluded, true);
    assert.ok(result.structuredContent.state.sections.some((section) => section.id === "active-task"));
  });
});


test("older runtime state migrates missing context memory collection without changing task data", async () => {
  await withRuntime(async (runtime, dataDir) => {
    const statePath = path.join(dataDir, "runtime-state.json");
    const state = JSON.parse(await readFile(statePath, "utf8"));
    delete state.contextMemories;
    await (await import("node:fs/promises")).writeFile(statePath, JSON.stringify(state), "utf8");
    const reopened = new AssistantRuntime({ dataDir, now: () => Date.parse("2026-12-24T12:00:00Z") });
    await reopened.initialize();
    const migrated = await reopened.snapshot();
    assert.deepEqual(migrated.contextMemories, []);
    assert.equal(migrated.task.taskId, null);
  });
});


test("memory capacity refuses a new record rather than silently deleting an older record", async () => {
  await withRuntime(async (runtime) => {
    const state = await runtime.snapshot();
    state.contextMemories = Array.from({ length: 500 }, (_, index) => ({
      id: `memory-${index}`, kind: "semantic", content: `Record ${index}`, contentHash: `hash-${index}`,
      source: "test", trust: "user-provided", scope: "global", projectId: null, createdAt: 1, updatedAt: 1,
      expiresAt: null, status: "active", tags: [], confidence: 1, importance: 0.5
    }));
    const statePath = path.join(runtime.dataDir, "runtime-state.json");
    await (await import("node:fs/promises")).writeFile(statePath, JSON.stringify(state), "utf8");
    await assert.rejects(() => runtime.dispatch({ type: "context.memory.save", memory: {
      kind: "semantic", content: "The 501st memory", source: "test", trust: "user-provided"
    } }), /capacity reached/);
    assert.equal((await runtime.snapshot()).contextMemories.length, 500);
    assert.equal((await runtime.snapshot()).contextMemories[0].id, "memory-0");
  });
});


test("memory supersession preserves the old version and creates an explicit version chain", async () => {
  await withRuntime(async (runtime) => {
    await runtime.dispatch({ type: "context.memory.save", memory: {
      kind: "semantic", content: "The release branch is 0.4.3", source: "user statement", trust: "user-provided"
    } });
    const previousId = (await runtime.snapshot()).contextMemories[0].id;
    await runtime.dispatch({ type: "context.memory.supersede", previousId, memory: {
      kind: "semantic", content: "The release branch is 0.4.4", source: "user correction", trust: "user-provided"
    } });
    const memories = (await runtime.snapshot()).contextMemories;
    const previous = memories.find((item) => item.id === previousId);
    const current = memories.find((item) => item.supersedesId === previousId);
    assert.equal(previous.status, "archived");
    assert.equal(previous.supersededBy, current.id);
    assert.equal(current.version, 2);
    assert.equal(current.status, "active");
  });
});

test("memory supersession rejects cross-project or cross-kind replacement", async () => {
  await withRuntime(async (runtime) => {
    await runtime.dispatch({ type: "context.memory.save", memory: {
      kind: "semantic", content: "Project A context", source: "user", trust: "user-provided", scope: "project", projectId: "project-a"
    } });
    const previousId = (await runtime.snapshot()).contextMemories[0].id;
    await assert.rejects(() => runtime.dispatch({ type: "context.memory.supersede", previousId, memory: {
      kind: "procedural", content: "Different kind and project", source: "user", trust: "user-provided", scope: "project", projectId: "project-b"
    } }), /same kind and scope/);
    assert.equal((await runtime.snapshot()).contextMemories[0].status, "active");
  });
});


test("concurrent memory writes are serialized without losing distinct records", async () => {
  await withRuntime(async (runtime) => {
    await Promise.all(Array.from({ length: 20 }, (_, index) => runtime.dispatch({
      type: "context.memory.save",
      memory: { kind: "episodic", content: `Concurrent memory record ${index}`, source: "parallel test", trust: "user-provided" }
    })));
    const records = (await runtime.snapshot()).contextMemories;
    assert.equal(records.length, 20);
    assert.equal(new Set(records.map((item) => item.contentHash)).size, 20);
  });
});

test("MCP memory search invokes configured Embeddings API and reports hybrid retrieval", async () => {
  await withRuntime(async (runtime) => {
    const previous = { base: process.env.GCA_EMBEDDING_BASE_URL, key: process.env.GCA_EMBEDDING_API_KEY, model: process.env.GCA_EMBEDDING_MODEL, fetch: globalThis.fetch };
    const requests = [];
    process.env.GCA_EMBEDDING_BASE_URL = "https://runtime-embedding.example/v1";
    process.env.GCA_EMBEDDING_API_KEY = "test-only-secret";
    process.env.GCA_EMBEDDING_MODEL = "runtime-test-model";
    globalThis.fetch = async (url, options) => {
      requests.push({ url, options });
      const body = JSON.parse(options.body);
      return { ok: true, status: 200, async json() { return { data: body.input.map((input, index) => ({ index, embedding: /alpha/i.test(input) ? [1,0,0,0,0,0,0,0] : [0,1,0,0,0,0,0,0] })) }; } };
    };
    try {
      await runtime.dispatch({ type: "context.memory.save", memory: { kind: "semantic", content: "alpha release workflow", source: "test", trust: "user-provided" } });
      await runtime.dispatch({ type: "context.memory.save", memory: { kind: "semantic", content: "unrelated garden notes", source: "test", trust: "user-provided" } });
      const result = await callRuntimeTool(RUNTIME_TOOL_NAMES.searchMemory, { query: "alpha", limit: 5 }, runtime);
      assert.equal(result.structuredContent.state.retrieval.mode, "hybrid-bm25-vector");
      assert.equal(result.structuredContent.state.retrieval.embeddedRecords, 2);
      assert.equal(requests.length, 1);
      assert.equal(requests[0].url, "https://runtime-embedding.example/v1/embeddings");
      assert.ok(!JSON.stringify(result).includes("test-only-secret"));
    } finally {
      if (previous.base === undefined) delete process.env.GCA_EMBEDDING_BASE_URL; else process.env.GCA_EMBEDDING_BASE_URL = previous.base;
      if (previous.key === undefined) delete process.env.GCA_EMBEDDING_API_KEY; else process.env.GCA_EMBEDDING_API_KEY = previous.key;
      if (previous.model === undefined) delete process.env.GCA_EMBEDDING_MODEL; else process.env.GCA_EMBEDDING_MODEL = previous.model;
      globalThis.fetch = previous.fetch;
    }
  });
});

test("MCP memory search falls back to BM25 and reports provider failure without false vector success", async () => {
  await withRuntime(async (runtime) => {
    const previous = { base: process.env.GCA_EMBEDDING_BASE_URL, key: process.env.GCA_EMBEDDING_API_KEY, model: process.env.GCA_EMBEDDING_MODEL, fetch: globalThis.fetch };
    process.env.GCA_EMBEDDING_BASE_URL = "https://runtime-error.example/v1";
    process.env.GCA_EMBEDDING_MODEL = "runtime-error-model";
    globalThis.fetch = async () => ({ ok: false, status: 503, async json() { return {}; } });
    try {
      await runtime.dispatch({ type: "context.memory.save", memory: { kind: "semantic", content: "alpha release workflow", source: "test", trust: "user-provided" } });
      const result = await callRuntimeTool(RUNTIME_TOOL_NAMES.searchMemory, { query: "alpha" }, runtime);
      assert.equal(result.structuredContent.state.retrieval.mode, "bm25-fallback");
      assert.match(result.structuredContent.state.retrieval.vectorError, /HTTP 503/);
    } finally {
      if (previous.base === undefined) delete process.env.GCA_EMBEDDING_BASE_URL; else process.env.GCA_EMBEDDING_BASE_URL = previous.base;
      if (previous.key === undefined) delete process.env.GCA_EMBEDDING_API_KEY; else process.env.GCA_EMBEDDING_API_KEY = previous.key;
      if (previous.model === undefined) delete process.env.GCA_EMBEDDING_MODEL; else process.env.GCA_EMBEDDING_MODEL = previous.model;
      globalThis.fetch = previous.fetch;
    }
  });
});

test("MCP task-context assembly uses the same configured hybrid vector retrieval path", async () => {
  await withRuntime(async (runtime) => {
    const previous = { base: process.env.GCA_EMBEDDING_BASE_URL, key: process.env.GCA_EMBEDDING_API_KEY, model: process.env.GCA_EMBEDDING_MODEL, fetch: globalThis.fetch };
    process.env.GCA_EMBEDDING_BASE_URL = "https://runtime-context-embedding.example/v1";
    process.env.GCA_EMBEDDING_MODEL = "runtime-context-test-model";
    globalThis.fetch = async (_url, options) => {
      const body = JSON.parse(options.body);
      return { ok: true, status: 200, async json() { return { data: body.input.map((input, index) => ({ index, embedding: /deployment/i.test(input) ? [1,0,0,0,0,0,0,0] : [0,1,0,0,0,0,0,0] })) }; } };
    };
    try {
      await runtime.dispatch({ type: "context.memory.save", memory: { kind: "semantic", content: "Deployment requires a signed release manifest", source: "test", trust: "user-provided" } });
      const result = await callRuntimeTool(RUNTIME_TOOL_NAMES.buildContext, { taskId: "task-context-vector", query: "deployment", budgetTokens: 500 }, runtime);
      assert.equal(result.structuredContent.state.retrieval.mode, "hybrid-bm25-vector");
      assert.equal(result.structuredContent.state.retrieval.embeddedRecords, 1);
      assert.ok(result.structuredContent.state.selectedMemoryIds.length === 1);
    } finally {
      if (previous.base === undefined) delete process.env.GCA_EMBEDDING_BASE_URL; else process.env.GCA_EMBEDDING_BASE_URL = previous.base;
      if (previous.key === undefined) delete process.env.GCA_EMBEDDING_API_KEY; else process.env.GCA_EMBEDDING_API_KEY = previous.key;
      if (previous.model === undefined) delete process.env.GCA_EMBEDDING_MODEL; else process.env.GCA_EMBEDDING_MODEL = previous.model;
      globalThis.fetch = previous.fetch;
    }
  });
});
