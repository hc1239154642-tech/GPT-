import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { createCodexAppServerClient, resolveCodexCommand, safeServerRequestResponse, shouldAttemptAppServerConnection } from "./codex-app-server.mjs";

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

test("App Server server requests use method-specific safe refusal payloads", () => {
  assert.deepEqual(safeServerRequestResponse({ id: 11, method: "item/commandExecution/requestApproval" }), {
    id: 11, result: { decision: "decline" }, disposition: "declined"
  });
  assert.deepEqual(safeServerRequestResponse({ id: 12, method: "item/fileChange/requestApproval" }), {
    id: 12, result: { decision: "decline" }, disposition: "declined"
  });
  assert.deepEqual(safeServerRequestResponse({ id: 13, method: "item/permissions/requestApproval" }), {
    id: 13, result: { permissions: [] }, disposition: "declined"
  });
  assert.deepEqual(safeServerRequestResponse({ id: 14, method: "mcpServer/elicitation/request" }), {
    id: 14, result: { action: "decline", content: null }, disposition: "declined"
  });
  const unsupported = safeServerRequestResponse({ id: 15, method: "tool/requestUserInput" });
  assert.equal(unsupported.id, 15);
  assert.equal(unsupported.disposition, "unsupported");
  assert.equal(unsupported.error.code, -32000);
  assert.throws(() => safeServerRequestResponse({ method: "item/fileChange/requestApproval" }), /server-initiated JSON-RPC request/);
});

test("forced App Server refresh bypasses the reconnect cooldown", () => {
  assert.equal(shouldAttemptAppServerConnection({ lastAttemptAt: 10_000, now: 20_000 }), false);
  assert.equal(shouldAttemptAppServerConnection({ lastAttemptAt: 10_000, now: 40_000 }), true);
  assert.equal(shouldAttemptAppServerConnection({ force: true, lastAttemptAt: 19_999, now: 20_000 }), true);
  assert.equal(shouldAttemptAppServerConnection({ lastAttemptAt: 0, now: 30_000, cooldownMs: 30_000 }), true);
});

test("Codex CLI resolution honours GCA and Desktop overrides before discovery", () => {
  const explicit = resolveCodexCommand({
    env: {
      GCA_CODEX_COMMAND: '"C:\\Tools\\codex.exe"',
      CODEX_CLI_PATH: "C:\\Desktop\\codex.exe",
      LOCALAPPDATA: "C:\\Users\\tester\\AppData\\Local"
    },
    platform: "win32",
    exists: () => true,
    realpath: (value) => value
  });
  assert.deepEqual(explicit, {
    command: "C:\\Tools\\codex.exe",
    source: "GCA_CODEX_COMMAND",
    shell: false
  });

  const desktop = resolveCodexCommand({
    env: { CODEX_CLI_PATH: "C:\\Desktop\\codex.exe", PATH: "" },
    platform: "win32",
    exists: () => false,
    realpath: (value) => value
  });
  assert.equal(desktop.command, "C:\\Desktop\\codex.exe");
  assert.equal(desktop.source, "CODEX_CLI_PATH");
});

test("Codex CLI resolution discovers the Windows standalone install and CODEX_HOME fallback", () => {
  const localAppData = "C:\\Users\\tester\\AppData\\Local";
  const standalone = path.win32.join(localAppData, "Programs", "OpenAI", "Codex", "bin", "codex.exe");
  const resolved = resolveCodexCommand({
    env: { LOCALAPPDATA: localAppData, USERPROFILE: "C:\\Users\\tester", PATH: "" },
    platform: "win32",
    exists: (candidate) => candidate === standalone,
    realpath: (candidate) => candidate
  });
  assert.equal(resolved.command, standalone);
  assert.equal(resolved.source, "standalone-install");

  const codexHome = "D:\\CodexHome";
  const homeCandidate = path.win32.join(codexHome, "packages", "standalone", "current", "bin", "codex.exe");
  const homeResolved = resolveCodexCommand({
    env: { CODEX_HOME: codexHome, PATH: "" },
    platform: "win32",
    exists: (candidate) => candidate === homeCandidate,
    realpath: (candidate) => candidate
  });
  assert.equal(homeResolved.command, homeCandidate);
  assert.equal(homeResolved.source, "CODEX_HOME-standalone");
});

test("Codex CLI resolution discovers the versioned Windows Desktop runtime cache", () => {
  const localAppData = "C:\\Users\\tester\\AppData\\Local";
  const runtimeBin = path.win32.join(localAppData, "OpenAI", "Codex", "bin");
  const cached = path.win32.join(runtimeBin, "7537f22ba194f7c1", "codex.exe");
  const resolved = resolveCodexCommand({
    env: { LOCALAPPDATA: localAppData, PATH: "" },
    platform: "win32",
    exists: (candidate) => candidate === cached,
    readDir: (directory) => {
      assert.equal(directory, runtimeBin);
      return [
        { name: "7537f22ba194f7c1", isDirectory: () => true },
        { name: "not-a-directory", isDirectory: () => false }
      ];
    },
    realpath: (candidate) => candidate
  });
  assert.deepEqual(resolved, {
    command: cached,
    source: "desktop-runtime-cache",
    shell: false
  });
});

test("Codex CLI resolution tolerates an unreadable Desktop runtime cache and continues discovery", () => {
  const fallback = resolveCodexCommand({
    env: { LOCALAPPDATA: "C:\\Users\\tester\\AppData\\Local", PATH: "" },
    platform: "win32",
    exists: () => false,
    readDir: () => { throw new Error("access denied"); }
  });
  assert.deepEqual(fallback, { command: null, source: "CLI_NOT_FOUND", shell: false });
});

test("Codex CLI resolution supports PATH command shims and a truthful fallback", () => {
  const shim = path.win32.join("C:\\Tools", "codex.cmd");
  const resolved = resolveCodexCommand({
    env: { PATH: "C:\\Tools" },
    platform: "win32",
    exists: (candidate) => candidate === shim,
    realpath: (candidate) => candidate
  });
  assert.equal(resolved.command, shim);
  assert.equal(resolved.source, "PATH");
  assert.equal(resolved.shell, true);

  const fallback = resolveCodexCommand({ env: { PATH: "" }, platform: "win32", exists: () => false });
  assert.deepEqual(fallback, { command: null, source: "CLI_NOT_FOUND", shell: false });
});

test("stopping the App Server is restartable while close remains permanent", async () => {
  const client = createCodexAppServerClient({
    command: process.execPath, args: [FIXTURE], requestTimeoutMs: 2000, turnTimeoutMs: 2000
  });
  try {
    await client.connect();
    const firstChild = client.child;
    await client.stop();
    assert.equal(client.health().connected, false);
    assert.equal(client.closed, false);
    assert.equal(client.child, null);
    await client.connect();
    assert.equal(client.health().connected, true);
    assert.notEqual(client.child, firstChild);
  } finally {
    await client.close();
  }
  assert.equal(client.closed, true);
  await assert.rejects(client.connect(), /client is closed/);
});

test("failed App Server initialization cleans up its child and permits a later retry", async () => {
  const client = createCodexAppServerClient({
    command: process.execPath,
    args: ["-e", "process.stdin.resume()"],
    requestTimeoutMs: 35,
    turnTimeoutMs: 2000
  });
  try {
    await assert.rejects(client.connect(), (error) => error.code === "APP_SERVER_REQUEST_TIMEOUT");
    assert.equal(client.child, null);
    assert.equal(client.health().connected, false);
    client.args = [FIXTURE];
    client.requestTimeoutMs = 2000;
    await client.connect();
    assert.equal(client.health().connected, true);
    assert.equal(client.health().version, "test-1");
  } finally {
    await client.close();
  }
});

test("Codex App Server initializes a JSON-RPC stdio connection", async () => {
  await withClient(async (client) => {
    assert.equal(client.health().connected, true);
    assert.equal(client.health().version, "test-1");
    assert.equal(client.health().commandSource, "constructor-option");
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

test("stored thread and turn history can be verified without resuming or mutating the thread", async () => {
  await withClient(async (client) => {
    const thread = await client.readThread("thr_existing_12345678");
    assert.equal(thread.id, "thr_existing_12345678");
    assert.equal(thread.status.type, "active");
    const turns = await client.listThreadTurns("thr_existing_12345678", { limit: 1, maxPages: 3 });
    assert.deepEqual(turns.data.map((turn) => turn.id), ["turn_latest", "turn_older"]);
    assert.deepEqual(turns.data.map((turn) => turn.status), ["completed", "interrupted"]);
    assert.equal(turns.pages, 2);
    assert.equal(turns.complete, true);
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


test("missing Codex CLI is reported without attempting to spawn a phantom command", async () => {
  let spawnCalls = 0;
  const client = createCodexAppServerClient({
    resolveCommand: () => ({ command: null, source: "CLI_NOT_FOUND", shell: false }),
    spawnProcess: () => { spawnCalls += 1; throw new Error("must not spawn"); }
  });
  try {
    await assert.rejects(client.connect(), (error) => error.code === "CLI_NOT_FOUND");
    assert.equal(spawnCalls, 0);
    assert.equal(client.health().connected, false);
    assert.equal(client.health().commandSource, "CLI_NOT_FOUND");
  } finally {
    await client.close();
  }
});
