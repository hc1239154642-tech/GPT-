import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { createCodexAppServerClient } from "./codex-app-server.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(HERE, "..", "tests", "fixtures", "fake-codex-app-server.mjs");

async function withClient(run) {
  const client = createCodexAppServerClient({
    command: process.execPath,
    args: [FIXTURE],
    requestTimeoutMs: 2000,
    turnTimeoutMs: 2000
  });
  try {
    await client.connect();
    await run(client);
  } finally {
    await client.close();
  }
}

test("Codex App Server initializes a JSON-RPC stdio connection", async () => {
  await withClient(async (client) => {
    assert.equal(client.health().connected, true);
    assert.equal(client.health().version, "test-1");
  });
});

test("status snapshot separates account usage, rate limits, loaded threads and thread identity", async () => {
  await withClient(async (client) => {
    const snapshot = await client.readSnapshot({ selectedThreadId: "thr_existing_12345678" });
    assert.equal(snapshot.connection, "connected");
    assert.equal(snapshot.account.authMode, "chatgpt");
    assert.equal(snapshot.usage.summary.lifetimeTokens, 1_234_567);
    assert.equal(snapshot.rateLimits.codex.primary.usedPercent, 37);
    assert.deepEqual(snapshot.loadedThreadIds, ["thr_existing_12345678"]);
    assert.equal(snapshot.selectedThread.id, "thr_existing_12345678");
    assert.equal(snapshot.selectedThread.name, "Resumed thread");
    assert.equal(snapshot.selectedThread.model, "gpt-6.1-sol");
    assert.equal(snapshot.selectedThread.reasoningEffort, "high");
    assert.equal(snapshot.threads[0].preview, undefined);
  });
});

test("team role turn returns actual thread and turn identities plus completion evidence", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "gca-app-server-"));
  try {
    await withClient(async (client) => {
      const run = await client.startRoleTurn({
        roleId: "planner",
        prompt: "Produce an implementation plan with evidence and risks.",
        cwd: directory
      });
      assert.match(run.threadId, /^thr_new_/);
      assert.match(run.turnId, /^turn_/);
      const result = await run.waitForCompletion();
      assert.equal(result.status, "completed");
      assert.match(result.resultText, /Completed role/);
      assert.equal(result.error, null);
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("independent team role turns can be started and completed concurrently", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "gca-app-server-"));
  try {
    await withClient(async (client) => {
      const runs = await Promise.all(["planner", "researcher"].map((roleId) => client.startRoleTurn({
        roleId,
        prompt: `Return the ${roleId} report and verification evidence.`,
        cwd: directory
      })));
      assert.equal(new Set(runs.map((run) => run.threadId)).size, 2);
      const results = await Promise.all(runs.map((run) => run.waitForCompletion()));
      assert.deepEqual(results.map((result) => result.status), ["completed", "completed"]);
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});


test("a dropped App Server connection rejects active turn waits as unverified", async (t) => {
  const client = createCodexAppServerClient({
    command: process.execPath, args: [FIXTURE], requestTimeoutMs: 2000, turnTimeoutMs: 10_000
  });
  await client.connect();
  t.after(async () => client.close().catch(() => {}));
  const directory = await mkdtemp(path.join(os.tmpdir(), "gca-app-server-disconnect-"));
  t.after(async () => rm(directory, { recursive: true, force: true }));
  const run = await client.startRoleTurn({
    roleId: "planner",
    prompt: "fixture-hold-open: remain active until the test disconnects the transport.",
    cwd: directory
  });
  const waiting = run.waitForCompletion();
  client.child.kill("SIGTERM");
  await assert.rejects(waiting, (error) => error.code === "APP_SERVER_DISCONNECTED");
});


test("a thread-start timeout is explicitly marked ambiguous rather than safe to retry", async () => {
  const client = createCodexAppServerClient({
    command: process.execPath, args: [FIXTURE], requestTimeoutMs: 2000, turnTimeoutMs: 2000
  });
  try {
    await client.connect();
    client.requestTimeoutMs = 35;
    const directory = await mkdtemp(path.join(os.tmpdir(), "gca-thread-start-timeout-"));
    try {
      await assert.rejects(client.startRoleTurn({
        roleId: "planner", prompt: "Start a role and preserve timeout uncertainty.", cwd: directory
      }), (error) => error.code === "APP_SERVER_REQUEST_TIMEOUT" && error.creationUnverified === true);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  } finally {
    await client.close();
  }
});


test("ambiguous session-tree IDs do not select an arbitrary foreground thread", async () => {
  await withClient(async (client) => {
    const snapshot = await client.readSnapshot({ selectedThreadId: "root_session_12345678" });
    assert.equal(snapshot.selectedThread, null);
    assert.match(snapshot.errors.selectedThreadAssociation, /Ambiguous session ID/);
  });
});
