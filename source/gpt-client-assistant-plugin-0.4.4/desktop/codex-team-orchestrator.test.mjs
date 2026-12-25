import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createCodexAppServerClient } from "./codex-app-server.mjs";
import { createCodexTeamOrchestrator, readTeamBatchCheckpoint } from "./codex-team-orchestrator.mjs";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(HERE, "..", "tests", "fixtures", "fake-codex-app-server.mjs");

async function setup(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), "gca-team-orchestrator-"));
  const outputDirectory = path.join(root, "output");
  const workingDirectory = path.join(root, "project");
  const { mkdir } = await import("node:fs/promises");
  await mkdir(outputDirectory);
  await mkdir(workingDirectory);
  const appServer = createCodexAppServerClient({ command: process.execPath, args: [FIXTURE], requestTimeoutMs: 2000, turnTimeoutMs: 3000 });
  await appServer.connect();
  t.after(async () => {
    await appServer.close();
    await rm(root, { recursive: true, force: true });
  });
  return { root, outputDirectory, workingDirectory, appServer };
}

test("team workflow gates planner/research, implementer, then independent review/test stages", async (t) => {
  const paths = await setup(t);
  const events = [];
  const orchestrator = createCodexTeamOrchestrator({
    appServer: paths.appServer,
    onRoleStarted: async ({ roleId, run }) => events.push(["started", roleId, run.threadId]),
    onRoleCompleted: async ({ roleId, resultFile }) => events.push(["completed", roleId, resultFile]),
    onRoleFailed: async ({ roleId }) => events.push(["failed", roleId]),
    onRoleBlocked: async ({ roleId }) => events.push(["blocked", roleId])
  });
  const initial = await orchestrator.startBatch({
    batchId: "team-batch-0000001",
    roles: ["planner", "researcher", "implementer", "reviewer", "tester"],
    objective: "Implement and validate a focused product improvement.",
    outputDirectory: paths.outputDirectory,
    workingDirectory: paths.workingDirectory,
    materialsAndPaths: [paths.workingDirectory]
  });
  assert.equal(initial.status, "running");
  assert.equal(initial.roles.length, 5);
  const completed = await orchestrator.waitForBatch("team-batch-0000001");
  assert.equal(completed.status, "completed");
  assert.equal(completed.checkpointStatus, "saved");
  const completedCheckpoint = await readTeamBatchCheckpoint(completed.batchDirectory);
  assert.equal(completedCheckpoint.status, "completed");
  assert.equal(completedCheckpoint.recoveryRequired, false);
  for (const roleId of completed.roles) {
    assert.equal(completed.roleResults[roleId].status, "completed");
    assert.ok(completed.roleResults[roleId].threadId);
    assert.ok(completed.roleResults[roleId].turnId);
    assert.ok(completed.roleResults[roleId].resultFile);
    assert.match(await readFile(completed.roleResults[roleId].resultFile, "utf8"), /Completed role/);
  }
  const plannerDone = events.findIndex((event) => event[0] === "completed" && event[1] === "planner");
  const implementerStart = events.findIndex((event) => event[0] === "started" && event[1] === "implementer");
  const implementerDone = events.findIndex((event) => event[0] === "completed" && event[1] === "implementer");
  const reviewerStart = events.findIndex((event) => event[0] === "started" && event[1] === "reviewer");
  assert.ok(plannerDone >= 0 && implementerStart > plannerDone);
  assert.ok(implementerDone > implementerStart && reviewerStart > implementerDone);
});

test("a failed prerequisite blocks dependent stages but preserves completed independent role results", async (t) => {
  const paths = await setup(t);
  const started = [];
  const blocked = [];
  const appServer = {
    async startRoleTurn({ roleId }) {
      if (roleId === "researcher") throw new Error("simulated role launch failure");
      return {
        threadId: `thread_${roleId}_00000000`, sessionId: `thread_${roleId}_00000000`, turnId: `turn_${roleId}`,
        startedAt: new Date().toISOString(),
        async waitForCompletion() {
          return { status: "completed", resultText: `${roleId} completed.`, error: null, completedAt: new Date().toISOString() };
        }
      };
    }
  };
  const orchestrator = createCodexTeamOrchestrator({
    appServer,
    onRoleStarted: async ({ roleId }) => started.push(roleId),
    onRoleBlocked: async ({ roleId }) => blocked.push(roleId)
  });
  await orchestrator.startBatch({
    batchId: "team-batch-0000002",
    roles: ["planner", "researcher", "implementer", "reviewer"],
    objective: "Test team stage isolation with an intentional startup failure.",
    outputDirectory: paths.outputDirectory,
    workingDirectory: paths.workingDirectory
  });
  const result = await orchestrator.waitForBatch("team-batch-0000002");
  assert.equal(result.status, "failed");
  assert.deepEqual(started, ["planner"]);
  assert.equal(result.roleResults.planner.status, "completed");
  assert.equal(result.roleResults.researcher.status, "failed");
  assert.deepEqual(blocked.sort(), ["implementer", "reviewer"]);
  assert.equal(result.roleResults.implementer.status, "blocked");
});

test("implementer requires an explicit project directory", async (t) => {
  const paths = await setup(t);
  const orchestrator = createCodexTeamOrchestrator({ appServer: paths.appServer });
  await assert.rejects(orchestrator.startBatch({
    batchId: "team-batch-0000003",
    roles: ["implementer"],
    objective: "Update a project in a controlled workspace.",
    outputDirectory: paths.outputDirectory
  }), /explicit absolute project working directory/);
});


test("a start-tracking callback failure does not misclassify a real thread as not created", async (t) => {
  const paths = await setup(t);
  let waited = false;
  let failureCallbacks = 0;
  const appServer = {
    async startRoleTurn({ roleId }) {
      return {
        threadId: `thread_${roleId}_12345678`, sessionId: `thread_${roleId}_12345678`, turnId: "turn_123456",
        startedAt: new Date().toISOString(),
        async waitForCompletion() {
          waited = true;
          return { status: "completed", resultText: "A completed report.", error: null, completedAt: new Date().toISOString() };
        }
      };
    }
  };
  const orchestrator = createCodexTeamOrchestrator({
    appServer,
    onRoleStarted: async () => { throw new Error("injected persistence callback failure"); },
    onRoleFailed: async () => { failureCallbacks += 1; }
  });
  const started = await orchestrator.startBatch({
    batchId: "team-batch-0000004", roles: ["planner"],
    objective: "Confirm callback failures do not undo a host-accepted role turn.",
    outputDirectory: paths.outputDirectory, workingDirectory: paths.workingDirectory
  });
  assert.equal(started.status, "running");
  const completed = await orchestrator.waitForBatch("team-batch-0000004");
  assert.equal(completed.status, "completed");
  assert.equal(completed.roleResults.planner.status, "completed");
  assert.equal(waited, true);
  assert.equal(failureCallbacks, 0);
});

test("an ambiguous thread-start timeout remains unverified and blocks dependent roles", async (t) => {
  const paths = await setup(t);
  const unverified = [];
  const failed = [];
  const started = [];
  const appServer = {
    async startRoleTurn({ roleId }) {
      if (roleId === "planner") {
        const error = new Error("start response timed out");
        error.code = "APP_SERVER_REQUEST_TIMEOUT";
        error.creationUnverified = true;
        throw error;
      }
      return {
        threadId: `thread_${roleId}_12345678`, sessionId: `thread_${roleId}_12345678`, turnId: "turn_123456",
        async waitForCompletion() { return { status: "completed", resultText: "done", error: null, completedAt: new Date().toISOString() }; }
      };
    }
  };
  const orchestrator = createCodexTeamOrchestrator({
    appServer,
    onRoleStarted: async ({ roleId }) => started.push(roleId),
    onRoleUnverified: async ({ roleId }) => unverified.push(roleId),
    onRoleFailed: async ({ roleId }) => failed.push(roleId)
  });
  await orchestrator.startBatch({
    batchId: "team-batch-0000005", roles: ["planner", "implementer"],
    objective: "Keep ambiguous role creation from being treated as safely retryable.",
    outputDirectory: paths.outputDirectory, workingDirectory: paths.workingDirectory
  });
  const result = await orchestrator.waitForBatch("team-batch-0000005");
  assert.equal(result.status, "unverified");
  assert.equal(result.roleResults.planner.status, "unverified");
  assert.deepEqual(unverified, ["planner"]);
  assert.deepEqual(failed, []);
  assert.deepEqual(started, []);
  assert.equal(result.roleResults.implementer.status, "blocked");
});

test("a completed host turn stays completed when local completion tracking fails", async (t) => {
  const paths = await setup(t);
  const orchestrator = createCodexTeamOrchestrator({
    appServer: {
      async startRoleTurn({ roleId }) {
        return {
          threadId: `thread_${roleId}_87654321`, sessionId: `thread_${roleId}_87654321`, turnId: "turn_654321",
          async waitForCompletion() {
            return { status: "completed", resultText: "Role completed with host evidence.", error: null, completedAt: new Date().toISOString() };
          }
        };
      }
    },
    onRoleCompleted: async () => { throw new Error("injected runtime persistence failure"); }
  });
  await orchestrator.startBatch({
    batchId: "team-batch-0000006", roles: ["planner"],
    objective: "Preserve a completed host execution when state persistence is unavailable.",
    outputDirectory: paths.outputDirectory, workingDirectory: paths.workingDirectory
  });
  const result = await orchestrator.waitForBatch("team-batch-0000006");
  assert.equal(result.status, "completed");
  assert.equal(result.roleResults.planner.status, "completed");
  assert.match(result.roleResults.planner.trackingWarning, /persistence failure/);
  assert.ok(result.roleResults.planner.resultFile);
});

test("an interrupted connection leaves role execution unverified instead of failed", async (t) => {
  const paths = await setup(t);
  const unverified = [];
  const orchestrator = createCodexTeamOrchestrator({
    appServer: {
      async startRoleTurn({ roleId }) {
        return {
          threadId: `thread_${roleId}_99999999`, sessionId: `thread_${roleId}_99999999`, turnId: "turn_999999",
          async waitForCompletion() {
            const error = new Error("App Server disconnected");
            error.code = "APP_SERVER_DISCONNECTED";
            throw error;
          }
        };
      }
    },
    onRoleUnverified: async ({ roleId }) => unverified.push(roleId)
  });
  await orchestrator.startBatch({
    batchId: "team-batch-0000007", roles: ["planner", "implementer"],
    objective: "Do not mark an active host turn failed when the event stream disconnects.",
    outputDirectory: paths.outputDirectory, workingDirectory: paths.workingDirectory
  });
  const result = await orchestrator.waitForBatch("team-batch-0000007");
  assert.equal(result.status, "unverified");
  assert.equal(result.roleResults.planner.status, "unverified");
  assert.deepEqual(unverified, ["planner"]);
  assert.equal(result.roleResults.implementer.status, "blocked");
});


test("interrupted team batch checkpoint becomes unverified and exposes existing thread/turn IDs without redispatch", async (t) => {
  const paths = await setup(t);
  let complete;
  let startCount = 0;
  const appServer = {
    async startRoleTurn({ roleId }) {
      startCount += 1;
      return {
        threadId: `thread_${roleId}_checkpoint`,
        sessionId: `thread_${roleId}_checkpoint`,
        turnId: "turn_checkpoint_123",
        startedAt: new Date().toISOString(),
        waitForCompletion: () => new Promise((resolve) => { complete = resolve; })
      };
    }
  };
  const orchestrator = createCodexTeamOrchestrator({ appServer });
  const started = await orchestrator.startBatch({
    batchId: "team-batch-checkpoint-01",
    roles: ["planner"],
    objective: "Persist a safe checkpoint for an interrupted long-running role.",
    outputDirectory: paths.outputDirectory,
    workingDirectory: paths.workingDirectory
  });
  const interrupted = await readTeamBatchCheckpoint(started.batchDirectory);
  assert.equal(interrupted.persistedStatus, "running");
  assert.equal(interrupted.status, "unverified");
  assert.equal(interrupted.recoveryRequired, true);
  assert.equal(interrupted.roleResults.planner.threadId, "thread_planner_checkpoint");
  assert.equal(interrupted.roleResults.planner.turnId, "turn_checkpoint_123");
  assert.match(interrupted.recoveryGuidance, /不得自动重新派发/);
  assert.equal(startCount, 1);
  complete({ status: "completed", resultText: "Recovered test role result.", error: null, completedAt: new Date().toISOString() });
  const completed = await orchestrator.waitForBatch(started.batchId);
  assert.equal(completed.status, "completed");
  assert.equal(startCount, 1);
});

test("invalid team batch checkpoint is rejected", async (t) => {
  const paths = await setup(t);
  const batchDirectory = path.join(paths.outputDirectory, "invalid-checkpoint");
  const { mkdir, writeFile } = await import("node:fs/promises");
  await mkdir(batchDirectory);
  await writeFile(path.join(batchDirectory, "batch-state.json"), JSON.stringify({ schemaVersion: 99 }), "utf8");
  await assert.rejects(() => readTeamBatchCheckpoint(batchDirectory), /invalid team batch checkpoint/);
});

test("parallel role starts are serialized into one checkpoint without losing either thread identity", async (t) => {
  const paths = await setup(t);
  const completions = new Map();
  const appServer = {
    async startRoleTurn({ roleId }) {
      return {
        threadId: `thread_${roleId}_parallel_checkpoint`,
        sessionId: `thread_${roleId}_parallel_checkpoint`,
        turnId: `turn_${roleId}_parallel`,
        startedAt: new Date().toISOString(),
        waitForCompletion: () => new Promise((resolve) => completions.set(roleId, resolve))
      };
    }
  };
  const orchestrator = createCodexTeamOrchestrator({ appServer });
  const started = await orchestrator.startBatch({
    batchId: "team-batch-parallel-01",
    roles: ["planner", "researcher"],
    objective: "Persist parallel planner and researcher thread identities safely.",
    outputDirectory: paths.outputDirectory,
    workingDirectory: paths.workingDirectory
  });
  const checkpoint = await readTeamBatchCheckpoint(started.batchDirectory);
  assert.deepEqual(Object.keys(checkpoint.roleResults).sort(), ["planner", "researcher"]);
  assert.ok(checkpoint.roleResults.planner.threadId);
  assert.ok(checkpoint.roleResults.researcher.threadId);
  for (const [roleId, resolve] of completions) {
    resolve({ status: "completed", resultText: `${roleId} done`, error: null, completedAt: new Date().toISOString() });
  }
  assert.equal((await orchestrator.waitForBatch(started.batchId)).status, "completed");
});
