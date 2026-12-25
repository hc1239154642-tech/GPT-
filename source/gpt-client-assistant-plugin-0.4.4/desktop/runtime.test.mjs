import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import {
  AssistantRuntime,
  INSPECTION_INTERVAL_MS,
  INVALID_RETRIES_BEFORE_HANDOFF,
  MAX_HANDOFF_DELIVERY_ATTEMPTS,
  MAX_TASK_HISTORY,
  MONITOR_DURATION_MS,
  TEAM_ROLES
} from "./runtime.mjs";

const FIXED_START = Date.UTC(2026, 0, 10, 12, 0, 0);
const TEST_SELECTED_SESSION_ID = "session-12345678";
const TEST_OPEN_SESSION_IDS = [
  TEST_SELECTED_SESSION_ID,
  "session-observed-by-host",
  "session-identified-by-host",
  "prior-client-session",
  "current-session",
  "session-1",
  "session-3"
];

async function createHarness(t, start = FIXED_START, options = {}) {
  const { skipSessionListObservation = false, ...runtimeOptions } = options;
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "gca-runtime-test-"));
  const clock = { value: start };
  const createRuntime = (runtimeOptions = {}) => {
    const instance = new AssistantRuntime({
      dataDir,
      now: () => clock.value,
      ...runtimeOptions
    });
    const dispatch = instance.dispatch.bind(instance);
    instance.dispatch = async (action) => {
      if (["task.start", "monitor.start"].includes(action?.type) && typeof action.selectedSessionId === "string") {
        await instance.recordHostObservation({ openSessionIds: TEST_OPEN_SESSION_IDS }, { source: "test-visible-session-list" });
      }
      return dispatch(action);
    };
    return instance;
  };
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const runtime = createRuntime(runtimeOptions);
  await runtime.initialize();
  if (!skipSessionListObservation) {
    await runtime.recordHostObservation({ openSessionIds: TEST_OPEN_SESSION_IDS }, { source: "test-visible-session-list" });
  }
  return { dataDir, clock, createRuntime, runtime };
}

test("initial state labels client data unavailable and local controls as local-only", async (t) => {
  const { runtime } = await createHarness(t, FIXED_START, { skipSessionListObservation: true });
  const state = await runtime.snapshot();

  assert.equal(state.task.status, "idle");
  assert.equal(state.task.inspectionIntervalMs, INSPECTION_INTERVAL_MS);
  assert.equal(state.task.durationMs, MONITOR_DURATION_MS);
  assert.equal(state.host.model.status, "unavailable");
  assert.equal(state.host.permissions.status, "unavailable");
  assert.equal(state.host.metrics.tokensPerSecond.status, "unavailable");
  assert.equal(state.host.metrics.cacheHitRate.status, "unavailable");
  assert.equal(state.memory.contextRetention.status, "unavailable");
  assert.deepEqual(state.controls.puaEnabled, {
    value: false,
    status: "local-only",
    source: "local-runtime",
    observedAt: new Date(FIXED_START).toISOString()
  });
  assert.equal(state.controls.complexity.value, "T3");
  assert.equal(state.controls.puaModule.value, "core");
  assert.equal(state.team.roles.length, 5);

  const observed = await runtime.recordHostObservation({ connection: true }, { source: "cdp-visible-ui" });
  assert.equal(observed.host.model.status, "unavailable");
  assert.equal(observed.host.model.source, null);
  assert.equal(observed.host.model.observedAt, new Date(FIXED_START).toISOString());
});


test("feature switches persist, block disabled actions, and safely pause active inspection", async (t) => {
  const { runtime, createRuntime } = await createHarness(t);
  const initial = await runtime.snapshot();
  assert.equal(initial.controls.featuresEnabled.value, true);
  for (const feature of ["monitor", "team", "handoff", "memory", "pua"]) {
    assert.equal(initial.controls.features[feature].value, true);
  }

  await runtime.dispatch({
    type: "task.start",
    objective: "验证功能关闭后停止巡检",
    selectedSessionId: TEST_SELECTED_SESSION_ID
  });
  const disabled = await runtime.dispatch({ type: "controls.set-features-enabled", enabled: false });
  assert.equal(disabled.controls.featuresEnabled.value, false);
  assert.equal(disabled.task.status, "paused");
  assert.equal(disabled.task.nextInspectionAt, null);
  await assert.rejects(runtime.dispatch({ type: "monitor.start" }), /monitor feature is disabled/);
  await assert.rejects(runtime.dispatch({ type: "task.set-objective", objective: "should be blocked" }), /monitor feature is disabled/);
  await assert.rejects(runtime.dispatch({ type: "task.set-progress", completedItems: [], pendingItems: [] }), /monitor feature is disabled/);
  await assert.rejects(runtime.dispatch({ type: "task.complete", confirmedBy: "test" }), /monitor feature is disabled/);
  await assert.rejects(runtime.dispatch({ type: "retry.record", outcome: "progress" }), /monitor feature is disabled/);
  await assert.rejects(runtime.dispatch({ type: "handoff.generate" }), /handoff feature is disabled/);

  await runtime.dispatch({ type: "controls.set-features-enabled", enabled: true });
  assert.equal((await runtime.snapshot()).task.status, "paused", "reenabling does not silently resume a stopped task");
  await runtime.dispatch({ type: "monitor.start" });
  assert.equal((await runtime.snapshot()).task.status, "running");

  await runtime.dispatch({ type: "controls.set-feature", feature: "monitor", enabled: false });
  assert.equal((await runtime.snapshot()).task.status, "paused");
  await assert.rejects(runtime.dispatch({ type: "monitor.start" }), /monitor feature is disabled/);
  await runtime.dispatch({ type: "controls.set-feature", feature: "monitor", enabled: true });
  await runtime.dispatch({ type: "monitor.start" });
  assert.equal((await runtime.snapshot()).task.status, "running");

  await runtime.dispatch({ type: "controls.set-feature", feature: "memory", enabled: false });
  await assert.rejects(runtime.dispatch({ type: "context.memory.save", memory: {} }), /memory feature is disabled/);
  await assert.rejects(runtime.dispatch({ type: "controls.set-feature", feature: "unknown", enabled: false }), /unsupported feature name/);

  const restored = createRuntime();
  await restored.initialize();
  const persisted = await restored.snapshot();
  assert.equal(persisted.controls.featuresEnabled.value, true);
  assert.equal(persisted.controls.features.monitor.value, true);
  assert.equal(persisted.controls.features.memory.value, false);
});

test("PUA module selection is persisted locally and rejects unknown modules", async (t) => {
  const { runtime } = await createHarness(t, FIXED_START, { skipSessionListObservation: true });
  const changed = await runtime.dispatch({ type: "controls.set-pua-module", module: "debugging" });
  assert.equal(changed.controls.puaModule.value, "debugging");
  assert.equal(changed.controls.puaModule.status, "local-only");
  const again = await runtime.dispatch({ type: "controls.set-pua-module", module: "again" });
  assert.equal(again.controls.puaModule.value, "again");
  await assert.rejects(
    runtime.dispatch({ type: "controls.set-pua-module", module: "remote-admin" }),
    /unsupported PUA module/
  );
});

test("an explicit unavailable session-list observation clears the previous target list", async (t) => {
  const { runtime } = await createHarness(t);
  const before = await runtime.snapshot();
  assert.deepEqual(before.host.openSessionIds.value, TEST_OPEN_SESSION_IDS);
  await runtime.dispatch({
    type: "team.save",
    enabled: true,
    roles: TEAM_ROLES.map((role, index) => ({ id: role.id, enabled: true, sessionId: `session-${index + 1}` }))
  });

  const disconnected = await runtime.recordHostObservation({
    connection: null,
    sessionId: null,
    openSessionIds: null,
    error: "CDP endpoint unavailable"
  }, { source: "loopback-cdp" });
  assert.equal(disconnected.host.openSessionIds.status, "unavailable");
  assert.equal(disconnected.host.openSessionIds.value, null);
  assert.equal(disconnected.team.roles[0].availability.status, "unavailable");
  assert.equal(disconnected.team.roles[0].availability.source, "loopback-cdp");
});

test("new tasks archive terminal task and handoff records, while active tasks cannot be replaced", async (t) => {
  const { runtime } = await createHarness(t);
  await runtime.dispatch({ type: "task.start", objective: "已结束任务需要归档保留" , selectedSessionId: TEST_SELECTED_SESSION_ID});
  await runtime.dispatch({ type: "handoff.generate" });
  await runtime.dispatch({ type: "task.complete", confirmedBy: "user" });
  const previous = await runtime.snapshot();

  await runtime.dispatch({ type: "task.start", objective: "启动新的独立任务" , selectedSessionId: TEST_SELECTED_SESSION_ID});
  const current = await runtime.snapshot();
  assert.equal(current.task.objective, "启动新的独立任务");
  assert.equal(current.task.status, "running");
  assert.equal(current.taskHistory.length, 1);
  assert.equal(current.taskHistory[0].task.taskId, previous.task.taskId);
  assert.equal(current.taskHistory[0].task.status, "completed");
  assert.equal(current.taskHistory[0].handoff.status, previous.handoff.status);
  assert.equal(current.handoff.status, "idle");
  await assert.rejects(
    runtime.dispatch({ type: "task.start", objective: "不能覆盖运行任务" , selectedSessionId: TEST_SELECTED_SESSION_ID}),
    /running or paused/
  );
  await runtime.dispatch({ type: "monitor.pause" });
  await assert.rejects(
    runtime.dispatch({ type: "task.start", objective: "不能覆盖暂停任务" , selectedSessionId: TEST_SELECTED_SESSION_ID}),
    /running or paused/
  );
});

test("monitor start cannot overwrite an objective after a new task has started", async (t) => {
  const { runtime } = await createHarness(t);
  await runtime.dispatch({ type: "task.start", objective: "当前任务目标必须保持稳定" , selectedSessionId: TEST_SELECTED_SESSION_ID});
  await assert.rejects(
    runtime.dispatch({ type: "monitor.start", objective: "过时请求试图覆盖新任务" }),
    /cannot replace an existing task objective/
  );
  assert.equal((await runtime.snapshot()).task.objective, "当前任务目标必须保持稳定");
});

test("new task history stays bounded and legacy state without history remains readable", async (t) => {
  const { dataDir, createRuntime, runtime } = await createHarness(t);
  await runtime.dispatch({ type: "task.start", objective: "task 0" , selectedSessionId: TEST_SELECTED_SESSION_ID});
  for (let index = 0; index < MAX_TASK_HISTORY + 2; index += 1) {
    await runtime.dispatch({ type: "task.complete", confirmedBy: "user" });
    await runtime.dispatch({
      type: "task.start",
      objective: `task ${index + 1}`,
      selectedSessionId: TEST_SELECTED_SESSION_ID,
    });
  }
  const state = await runtime.snapshot();
  assert.equal(state.taskHistory.length, MAX_TASK_HISTORY);
  assert.equal(state.taskHistory[0].task.objective, "task 2");
  assert.equal(state.taskHistory.at(-1).task.objective, `task ${MAX_TASK_HISTORY + 1}`);

  const stored = JSON.parse(await readFile(path.join(dataDir, "runtime-state.json"), "utf8"));
  delete stored.taskHistory;
  await writeFile(path.join(dataDir, "runtime-state.json"), JSON.stringify(stored));
  const legacyRuntime = createRuntime();
  const legacySnapshot = await legacyRuntime.snapshot();
  assert.deepEqual(legacySnapshot.taskHistory, []);
});

test("parallel new-task starts serialize and only one archives the prior task", async (t) => {
  const { createRuntime, runtime } = await createHarness(t);
  await runtime.dispatch({ type: "task.start", objective: "需要被正确归档的上一任务" , selectedSessionId: TEST_SELECTED_SESSION_ID});
  await runtime.dispatch({ type: "task.complete", confirmedBy: "user" });
  const contenders = [createRuntime(), createRuntime()];
  const results = await Promise.allSettled(contenders.map((contender, index) => contender.dispatch({
    type: "task.start",
    objective: `并发竞争的新任务 ${index + 1}`,
    selectedSessionId: TEST_SELECTED_SESSION_ID,
  })));
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(results.filter((result) => result.status === "rejected").length, 1);
  const state = await runtime.snapshot();
  assert.equal(state.taskHistory.length, 1);
  assert.match(state.task.objective, /^并发竞争的新任务/);
});

test("a failed new-task commit preserves the previous task and archive on disk", async (t) => {
  let shouldFail = false;
  const { createRuntime, runtime } = await createHarness(t, FIXED_START, {
    beforeCommit: ({ state }) => {
      if (shouldFail && state.task.objective === "new task that fails to commit") {
        throw new Error("injected task-start commit failure");
      }
    }
  });
  await runtime.dispatch({ type: "task.start", objective: "previous committed task" , selectedSessionId: TEST_SELECTED_SESSION_ID});
  await runtime.dispatch({ type: "task.complete", confirmedBy: "user" });
  const previous = await runtime.snapshot();
  shouldFail = true;
  await assert.rejects(
    runtime.dispatch({ type: "task.start", objective: "new task that fails to commit" , selectedSessionId: TEST_SELECTED_SESSION_ID}),
    /injected task-start commit failure/
  );
  const persisted = await createRuntime().snapshot();
  assert.equal(persisted.task.taskId, previous.task.taskId);
  assert.equal(persisted.task.objective, "previous committed task");
  assert.equal(persisted.taskHistory.length, 0);
});

test("retry claim cannot cross a task-generation change between snapshot and claim", async (t) => {
  const { createRuntime, runtime } = await createHarness(t);
  await runtime.dispatch({ type: "task.start", objective: "旧任务存在未解决阻碍" , selectedSessionId: TEST_SELECTED_SESSION_ID});
  await runtime.recordHostObservation({
    connection: true,
    sessionId: "session-12345678",
    taskStatus: "idle"
  }, { source: "test-cdp" });
  await runtime.dispatch({
    type: "retry.record",
    validProgress: false,
    reason: "旧任务的检查结果显示当前阻碍仍然存在",
    source: "user-provided-evidence"
  });
  const controller = createRuntime();
  let adapterCalls = 0;
  const retryRuntime = createRuntime({
    retryAdapter: {
      async submitRetry() {
        adapterCalls += 1;
        return { status: "submitted", source: "test-host", evidence: "the client verified a submission" };
      }
    }
  });
  const originalSnapshot = retryRuntime.snapshot.bind(retryRuntime);
  let interleaved = false;
  retryRuntime.snapshot = async () => {
    const snapshot = await originalSnapshot();
    if (!interleaved) {
      interleaved = true;
      await controller.dispatch({ type: "task.complete", confirmedBy: "user" });
      await controller.dispatch({ type: "task.start", objective: "新任务不能收到旧任务续发" , selectedSessionId: TEST_SELECTED_SESSION_ID});
    }
    return snapshot;
  };

  const result = await retryRuntime.attemptRetry();
  assert.equal(result.task.objective, "新任务不能收到旧任务续发");
  assert.equal(result.task.retryExecution.attemptCount, 0);
  assert.equal(adapterCalls, 0);
});

test("handoff creation claim cannot cross a task-generation change between snapshot and claim", async (t) => {
  const { createRuntime, runtime } = await createHarness(t);
  await runtime.dispatch({ type: "task.start", objective: "旧任务需要交接现有进度" , selectedSessionId: TEST_SELECTED_SESSION_ID});
  for (let index = 0; index < INVALID_RETRIES_BEFORE_HANDOFF; index += 1) {
    await runtime.dispatch({
      type: "retry.record",
      validProgress: false,
      reason: `旧任务第 ${index + 1} 次续发后仍未完成目标`,
      source: "user-provided-evidence"
    });
  }
  assert.equal((await runtime.snapshot()).handoff.status, "attempt-unavailable");

  const controller = createRuntime();
  let createCalls = 0;
  const handoffRuntime = createRuntime({
    handoffAdapter: {
      async createSession() {
        createCalls += 1;
        return { status: "failed", definitelyNotCreated: true, source: "test-host", evidence: "客户端未创建新会话" };
      },
      async deliverReport() {
        return { status: "failed", definitelyNotDelivered: true, source: "test-host", evidence: "客户端未发送报告" };
      }
    }
  });
  const originalSnapshot = handoffRuntime.snapshot.bind(handoffRuntime);
  let interleaved = false;
  handoffRuntime.snapshot = async () => {
    const snapshot = await originalSnapshot();
    if (!interleaved) {
      interleaved = true;
      await controller.dispatch({ type: "task.complete", confirmedBy: "user" });
      await controller.dispatch({ type: "task.start", objective: "新任务不能执行旧交接报告" , selectedSessionId: TEST_SELECTED_SESSION_ID});
    }
    return snapshot;
  };

  const result = await handoffRuntime.attemptHandoff();
  assert.equal(result.task.objective, "新任务不能执行旧交接报告");
  assert.equal(result.handoff.status, "idle");
  assert.equal(createCalls, 0);
});

test("new task start refuses pending retry and unresolved handoff side effects", async (t) => {
  const retryHarness = await createHarness(t, FIXED_START, {
    retryAdapterTimeoutMs: 20,
    retryAdapter: { submitRetry: () => new Promise(() => {}) }
  });
  await retryHarness.runtime.dispatch({ type: "task.start", objective: "续发待确认任务" , selectedSessionId: TEST_SELECTED_SESSION_ID});
  await retryHarness.runtime.dispatch({
    type: "retry.record",
    validProgress: false,
    reason: "有证据确认刚才的续发结果仍然无效",
    source: "user-provided-evidence"
  });
  const retryState = await retryHarness.runtime.snapshot();
  assert.equal(retryState.task.retryExecution.status, "submission-unverified");
  await retryHarness.runtime.dispatch({ type: "task.complete", confirmedBy: "user" });
  await assert.rejects(
    retryHarness.runtime.dispatch({ type: "task.start", objective: "不能覆盖未确认续发" , selectedSessionId: TEST_SELECTED_SESSION_ID}),
    /Review the client state and provide evidence/
  );
  const reviewedRetry = await retryHarness.runtime.dispatch({
    type: "task.start",
    objective: "复核后明确归档不确定续发",
    selectedSessionId: TEST_SELECTED_SESSION_ID,
    acknowledgeUnresolvedOperations: true,
    reviewEvidence: "已查看客户端当前会话，续发最终回执无法取得"
  });
  assert.equal(reviewedRetry.taskHistory.at(-1).task.retryExecution.status, "submission-unverified");
  assert.equal(reviewedRetry.taskHistory.at(-1).reviewAcknowledgement.source, "user-provided-operation-review");

  const handoffHarness = await createHarness(t, FIXED_START, {
    handoffAdapterTimeoutMs: 20,
    handoffAdapter: {
      createSession: () => new Promise(() => {}),
      deliverReport: async () => ({ status: "failed", definitelyNotDelivered: true, source: "test-host", evidence: "发送没有发生" })
    }
  });
  await handoffHarness.runtime.dispatch({ type: "task.start", objective: "新会话待确认任务" , selectedSessionId: TEST_SELECTED_SESSION_ID});
  for (let index = 0; index < INVALID_RETRIES_BEFORE_HANDOFF; index += 1) {
    await handoffHarness.runtime.dispatch({
      type: "retry.record",
      validProgress: false,
      reason: `第 ${index + 1} 次重试已检查，仍没有有效结果`,
      source: "user-provided-evidence"
    });
  }
  const handoffState = await handoffHarness.runtime.snapshot();
  assert.equal(handoffState.handoff.status, "creation-unverified");
  await handoffHarness.runtime.dispatch({ type: "task.complete", confirmedBy: "user" });
  await assert.rejects(
    handoffHarness.runtime.dispatch({ type: "task.start", objective: "不能覆盖未确认会话创建" , selectedSessionId: TEST_SELECTED_SESSION_ID}),
    /Provide the review evidence/
  );
  const reviewedHandoff = await handoffHarness.runtime.dispatch({
    type: "task.start",
    objective: "复核后明确归档不确定会话创建",
    selectedSessionId: TEST_SELECTED_SESSION_ID,
    acknowledgeUnresolvedOperations: true,
    reviewEvidence: "已查看客户端会话列表，无法确认创建结果且允许保留为不确定"
  });
  assert.equal(reviewedHandoff.taskHistory.at(-1).handoff.status, "creation-unverified");
  assert.equal(reviewedHandoff.taskHistory.at(-1).reviewAcknowledgement.source, "user-provided-operation-review");
});

test("new task start also waits for an outcome from a submitted retry", async (t) => {
  const { runtime } = await createHarness(t, FIXED_START, {
    retryAdapter: {
      async submitRetry({ attemptId }) {
        return {
          status: "submitted",
          source: "test-cdp-user-message",
          evidence: `the client verified retry ${attemptId}`
        };
      }
    }
  });
  await runtime.dispatch({ type: "task.start", objective: "等待已提交续发的结果" , selectedSessionId: TEST_SELECTED_SESSION_ID});
  await runtime.recordHostObservation({
    connection: true,
    sessionId: "session-12345678",
    taskStatus: "idle"
  }, { source: "test-cdp" });
  await runtime.dispatch({
    type: "retry.record",
    validProgress: false,
    reason: "证据表明续发仍未解决任务中的阻碍",
    source: "user-provided-evidence"
  });
  const awaiting = await runtime.snapshot();
  assert.ok(awaiting.task.retryExecution.awaitingOutcomeAttemptId);
  await assert.rejects(
    runtime.dispatch({ type: "task.start", objective: "不能覆盖仍在运行的任务" , selectedSessionId: TEST_SELECTED_SESSION_ID}),
    /running or paused/
  );
  await runtime.dispatch({ type: "task.complete", confirmedBy: "user" });
  const next = await runtime.dispatch({ type: "task.start", objective: "已归档用户完成确认后的新任务" , selectedSessionId: TEST_SELECTED_SESSION_ID});
  assert.equal(next.taskHistory.at(-1).task.retryExecution.attempts[0].outcome, "task-completed");
});

test("progress requires substantive evidence and at least one completed or pending item", async (t) => {
  const { runtime } = await createHarness(t);
  await assert.rejects(
    runtime.dispatch({
      type: "task.set-progress",
      completedItems: [],
      pendingItems: [],
      evidence: "",
      source: "user-provided-progress"
    }),
    /Progress evidence must contain 8 to 1000 characters/
  );
  await assert.rejects(
    runtime.dispatch({
      type: "task.set-progress",
      completedItems: [],
      pendingItems: [],
      evidence: "已有足够长度的依据",
      source: "user-provided-progress"
    }),
    /at least one completed or pending item/
  );
  const recorded = await runtime.dispatch({
    type: "task.set-progress",
    completedItems: ["完成一个经核验的步骤"],
    pendingItems: [],
    evidence: "  依据来自已读回的客户端状态  ",
    source: " user-provided-progress "
  });
  assert.equal(recorded.task.progress.status, "user-provided");
  assert.equal(recorded.task.progress.evidence, "依据来自已读回的客户端状态");
  assert.equal(recorded.task.progress.source, "user-provided-progress");
});

test("a valid retry result with evidence closes the matching submitted retry cycle", async (t) => {
  const { runtime } = await createHarness(t, FIXED_START, {
    retryAdapter: {
      async submitRetry({ attemptId }) {
        return {
          status: "submitted",
          source: "test-cdp-user-message",
          evidence: `the client verified retry ${attemptId}`
        };
      }
    }
  });
  await runtime.dispatch({ type: "task.start", objective: "验证续发回执与进展记录字段一致" , selectedSessionId: TEST_SELECTED_SESSION_ID});
  await runtime.recordHostObservation({
    connection: true,
    sessionId: "session-12345678",
    taskStatus: "idle"
  }, { source: "test-cdp" });
  await runtime.dispatch({
    type: "retry.record",
    validProgress: false,
    reason: "有证据确认上次续发没有带来有效进展",
    source: "user-provided-evidence"
  });
  const awaiting = await runtime.snapshot();
  const attemptId = awaiting.task.retryExecution.awaitingOutcomeAttemptId;
  assert.ok(attemptId);

  const completed = await runtime.dispatch({
    type: "retry.record",
    validProgress: true,
    evidence: "用户核验当前任务已有明确有效进展并可继续完成",
    source: "user-provided-evidence",
    attemptId
  });
  assert.equal(completed.task.retryExecution.status, "idle");
  assert.equal(completed.task.retryExecution.cycleId, 1);
  assert.equal(completed.task.retryExecution.awaitingOutcomeAttemptId, null);
  assert.equal(completed.task.retryExecution.attempts[0].outcome, "valid-progress");
});

test("expired tasks archive an already submitted retry outcome so the next task can start", async (t) => {
  const { clock, runtime } = await createHarness(t, FIXED_START, {
    retryAdapter: {
      async submitRetry({ attemptId }) {
        return { status: "submitted", source: "test-cdp-user-message", evidence: `verified retry ${attemptId}` };
      }
    }
  });
  await runtime.dispatch({ type: "task.start", objective: "硬截止前提交续发并等待结果" , selectedSessionId: TEST_SELECTED_SESSION_ID});
  await runtime.recordHostObservation({ connection: true, sessionId: "session-12345678", taskStatus: "idle" }, { source: "test-cdp" });
  await runtime.dispatch({
    type: "retry.record",
    validProgress: false,
    reason: "证据表明第一次续发没有带来有效进展",
    source: "user-provided-evidence"
  });
  assert.ok((await runtime.snapshot()).task.retryExecution.awaitingOutcomeAttemptId);
  clock.value += MONITOR_DURATION_MS;
  await runtime.recordHostObservation({ openSessionIds: TEST_OPEN_SESSION_IDS }, { source: "test-visible-session-list" });
  const next = await runtime.dispatch({ type: "task.start", objective: "硬截止后的新任务" , selectedSessionId: TEST_SELECTED_SESSION_ID});
  assert.equal(next.task.status, "running");
  assert.equal(next.taskHistory.at(-1).task.status, "expired");
  assert.equal(next.taskHistory.at(-1).task.retryExecution.attempts[0].outcome, "task-expired");
});

test("a retry claim becomes a no-op if progress advances the retry cycle after its snapshot", async (t) => {
  const { createRuntime, runtime } = await createHarness(t);
  await runtime.dispatch({ type: "task.start", objective: "验证进展后旧自动续发不再运行" , selectedSessionId: TEST_SELECTED_SESSION_ID});
  await runtime.recordHostObservation({ connection: true, sessionId: "session-12345678", taskStatus: "idle" }, { source: "test-cdp" });
  await runtime.dispatch({
    type: "retry.record",
    validProgress: false,
    reason: "初次核验的结果没有提供有效进展",
    source: "user-provided-evidence"
  });
  const controller = createRuntime();
  let adapterCalls = 0;
  const retryRuntime = createRuntime({
    retryAdapter: {
      async submitRetry() {
        adapterCalls += 1;
        return { status: "submitted", source: "test-cdp-user-message", evidence: "verified client message" };
      }
    }
  });
  const originalSnapshot = retryRuntime.snapshot.bind(retryRuntime);
  let interleaved = false;
  retryRuntime.snapshot = async () => {
    const snapshot = await originalSnapshot();
    if (!interleaved) {
      interleaved = true;
      await controller.dispatch({
        type: "retry.record",
        validProgress: true,
        evidence: "用户核验已有实际进展，可以按当前状态继续",
        source: "user-provided-evidence"
      });
    }
    return snapshot;
  };
  const result = await retryRuntime.attemptRetry();
  assert.equal(result.task.retryExecution.cycleId, 1);
  assert.equal(result.task.retryExecution.attemptCount, 0);
  assert.equal(adapterCalls, 0);
});

test("monitor start, pause, resume, and independent process readback preserve the deadline", async (t) => {
  const { clock, createRuntime, runtime } = await createHarness(t);
  const started = await runtime.dispatch({
    type: "monitor.start",
    objective: "原子保存巡检目标",
    selectedSessionId: TEST_SELECTED_SESSION_ID,
  });

  assert.equal(started.task.status, "running");
  assert.equal(started.task.objective, "原子保存巡检目标");
  assert.equal(Date.parse(started.task.deadlineAt), FIXED_START + MONITOR_DURATION_MS);
  assert.equal(Date.parse(started.task.nextInspectionAt), FIXED_START + INSPECTION_INTERVAL_MS);

  clock.value += 2 * 60 * 1000;
  const paused = await runtime.dispatch({ type: "monitor.pause" });
  assert.equal(paused.task.status, "paused");
  assert.equal(paused.task.remainingMs, MONITOR_DURATION_MS - 2 * 60 * 1000);

  clock.value += 3 * 60 * 1000;
  const resumed = await createRuntime().dispatch({ type: "monitor.resume" });
  assert.equal(resumed.task.status, "running");
  assert.equal(Date.parse(resumed.task.deadlineAt), FIXED_START + MONITOR_DURATION_MS);
  assert.equal(Date.parse(resumed.task.nextInspectionAt), clock.value + INSPECTION_INTERVAL_MS);

  const moduleUrl = new URL("./runtime.mjs", import.meta.url).href;
  const script = `import { AssistantRuntime } from ${JSON.stringify(moduleUrl)}; const runtime = new AssistantRuntime({ now: () => ${clock.value} }); const state = await runtime.snapshot(); console.log(JSON.stringify({ status: state.task.status, deadlineAt: state.task.deadlineAt, nextInspectionAt: state.task.nextInspectionAt }));`;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    encoding: "utf8",
    env: { ...process.env, GCA_DATA_DIR: createRuntime().dataDir }
  });
  assert.equal(child.status, 0, child.stderr);
  const childState = JSON.parse(child.stdout.trim());
  assert.equal(childState.status, "running");
  assert.equal(childState.deadlineAt, resumed.task.deadlineAt);
  assert.equal(childState.nextInspectionAt, resumed.task.nextInspectionAt);
});

test("missed five-minute checks are recorded as missed rather than successful observations", async (t) => {
  const { clock, runtime } = await createHarness(t);
  await runtime.dispatch({ type: "monitor.start", selectedSessionId: TEST_SELECTED_SESSION_ID });
  await assert.rejects(runtime.dispatch({ type: "inspection.missed", reason: "too early" }), /not due yet/);

  clock.value += 20 * 60 * 1000;
  const missed = await runtime.dispatch({ type: "inspection.missed", reason: "CDP was offline" });
  assert.equal(missed.task.inspectionCount, 4);
  assert.equal(missed.task.missedInspections, 4);
  assert.equal(missed.task.successfulInspections, 0);
  assert.equal(missed.task.lastInspection.status, "missed");
  assert.equal(Date.parse(missed.task.nextInspectionAt), FIXED_START + 25 * 60 * 1000);

  clock.value += 5 * 60 * 1000;
  const observed = await runtime.recordHostObservation({
    connection: true,
    sessionId: TEST_SELECTED_SESSION_ID,
    taskStatus: "running"
  }, {
    source: "cdp-visible-ui",
    inspection: true
  });
  assert.equal(observed.task.inspectionCount, 5);
  assert.equal(observed.task.successfulInspections, 1);
  assert.equal(observed.task.missedInspections, 4);
  assert.equal(observed.task.lastInspection.status, "observed");
});

test("the 1200-minute deadline stops monitoring, and clock rollback cannot extend it", async (t) => {
  const { clock, runtime } = await createHarness(t);
  await runtime.dispatch({ type: "monitor.start", selectedSessionId: TEST_SELECTED_SESSION_ID });

  clock.value += MONITOR_DURATION_MS - 1;
  const beforeDeadline = await runtime.snapshot();
  assert.equal(beforeDeadline.task.status, "running");
  assert.equal(beforeDeadline.task.remainingMs, 1);

  clock.value += 1;
  const expired = await runtime.snapshot();
  assert.equal(expired.task.status, "expired");
  assert.equal(expired.task.stopReason, "timeout");
  assert.equal(expired.task.remainingMs, 0);
  assert.equal(expired.task.nextInspectionAt, null);

  clock.value = FIXED_START + 60_000;
  const afterRollback = await runtime.snapshot();
  assert.equal(afterRollback.task.status, "expired");
  assert.equal(afterRollback.task.remainingMs, 0);
  await assert.rejects(
    runtime.dispatch({ type: "monitor.start" }),
    /cannot start/
  );
});

test("clock rollback before deadline does not move the inspection schedule backwards", async (t) => {
  const { clock, runtime } = await createHarness(t);
  await runtime.dispatch({ type: "monitor.start", selectedSessionId: TEST_SELECTED_SESSION_ID });
  clock.value += INSPECTION_INTERVAL_MS;
  const missed = await runtime.dispatch({ type: "inspection.missed", reason: "CDP disconnected" });
  const scheduledAt = missed.task.nextInspectionAt;

  clock.value -= INSPECTION_INTERVAL_MS * 2;
  const snapshot = await runtime.snapshot();
  assert.equal(snapshot.task.status, "running");
  assert.equal(snapshot.task.nextInspectionAt, scheduledAt);
  assert.equal(snapshot.task.nextInspectionInMs, INSPECTION_INTERVAL_MS);
});

test("clock high-water mark survives process restart after an offline wall-clock rollback", async (t) => {
  const { clock, createRuntime, runtime } = await createHarness(t);
  await runtime.dispatch({ type: "monitor.start", selectedSessionId: TEST_SELECTED_SESSION_ID });
  clock.value += 19 * 60 * 60 * 1000;
  const longOffline = await runtime.snapshot();
  assert.equal(longOffline.task.remainingMs, MONITOR_DURATION_MS - 19 * 60 * 60 * 1000);

  const afterRestart = new AssistantRuntime({
    dataDir: createRuntime().dataDir,
    now: () => FIXED_START + 60_000
  });
  const restored = await afterRestart.snapshot();
  assert.equal(restored.task.status, "running");
  assert.equal(restored.task.remainingMs, MONITOR_DURATION_MS - 19 * 60 * 60 * 1000);
  assert.equal(restored.task.nextInspectionInMs, 0);
});

test("inspection requires host session and task evidence before it can count as successful", async (t) => {
  const { clock, runtime } = await createHarness(t);
  await runtime.dispatch({ type: "monitor.start", selectedSessionId: TEST_SELECTED_SESSION_ID });
  clock.value += INSPECTION_INTERVAL_MS;

  const incomplete = await runtime.recordHostObservation({ connection: true }, {
    source: "cdp-visible-ui",
    inspection: true
  });
  assert.equal(incomplete.task.lastInspection.status, "missed");
  assert.equal(incomplete.task.successfulInspections, 0);

  clock.value += INSPECTION_INTERVAL_MS;
  const evidenced = await runtime.recordHostObservation({
    connection: true,
    sessionId: TEST_SELECTED_SESSION_ID,
    taskStatus: "running"
  }, { source: "cdp-visible-ui", inspection: true });
  assert.equal(evidenced.task.lastInspection.status, "observed");
  assert.equal(evidenced.task.successfulInspections, 1);
  assert.equal(evidenced.host.metrics.tokenUsage.status, "unavailable");
});

test("inspection interruption records evidence and permits one same-session continuation", async (t) => {
  const submissions = [];
  const { clock, runtime } = await createHarness(t, FIXED_START, {
    retryAdapter: {
      async submitRetry(payload) {
        submissions.push(payload);
        return { status: "submitted", source: "test-cdp", evidence: "官方发送控件回读了唯一续发标记" };
      }
    }
  });
  await runtime.dispatch({ type: "task.start", objective: "持续执行并在中断后自动恢复当前会话", selectedSessionId: TEST_SELECTED_SESSION_ID });
  await runtime.recordHostObservation({
    connection: true,
    sessionId: TEST_SELECTED_SESSION_ID,
    openSessionIds: TEST_OPEN_SESSION_IDS,
    generation: "running",
    taskStatus: "running"
  }, { source: "test-cdp" });
  clock.value += INSPECTION_INTERVAL_MS;
  const inspected = await runtime.recordHostObservation({
    connection: true,
    sessionId: TEST_SELECTED_SESSION_ID,
    openSessionIds: TEST_OPEN_SESSION_IDS,
    generation: "idle",
    taskStatus: "idle"
  }, { source: "test-cdp", inspection: true });
  const detected = await runtime.recordDetectedInterruption({
    taskId: inspected.task.taskId,
    sessionId: TEST_SELECTED_SESSION_ID,
    source: "test-cdp-interruption",
    evidence: "前次巡检回读生成中，当前巡检生成已停止且目标会话仍可见",
    previousGeneration: "running",
    generation: "idle",
    observedAt: inspected.task.lastInspection.observedAt,
    preflight: {
      targetVisible: true,
      sessionMatches: true,
      taskActive: true,
      generationStopped: true,
      composerEmpty: true,
      sendAvailable: true
    }
  });
  assert.equal(detected.task.retryReasons.at(-1).kind, "inspection-interruption");
  assert.equal(detected.task.retryExecution.status, "idle");
  const submitted = await runtime.attemptRetry();
  assert.equal(submissions.length, 1);
  assert.equal(submissions[0].previousSessionId, TEST_SELECTED_SESSION_ID);
  assert.equal(submitted.task.retryExecution.status, "submitted");
  const duplicate = await runtime.recordDetectedInterruption({
    taskId: inspected.task.taskId,
    sessionId: TEST_SELECTED_SESSION_ID,
    source: "test-cdp-interruption",
    evidence: "重复巡检不得再次登记同一中断",
    previousGeneration: "running",
    generation: "idle",
    observedAt: inspected.task.lastInspection.observedAt,
    preflight: { targetVisible: true, sessionMatches: true, taskActive: true, generationStopped: true, composerEmpty: true, sendAvailable: true }
  });
  assert.equal(duplicate.task.retryReasons.length, 1);
  assert.equal(duplicate.task.retryExecution.awaitingOutcomeAttemptId, submitted.task.retryExecution.attemptId);
});

test("dynamic report preserves progress provenance, inspection counts, retry evidence, and next action", async (t) => {
  const { runtime } = await createHarness(t, FIXED_START, {
    retryAdapter: {
      async submitRetry() {
        return { status: "submitted", source: "test-cdp", evidence: "续发正文和用户消息回执已回读" };
      }
    }
  });
  await runtime.dispatch({ type: "task.start", objective: "生成可持续更新的开发动态报告", selectedSessionId: TEST_SELECTED_SESSION_ID });
  await runtime.dispatch({
    type: "task.set-progress",
    completedItems: ["完成状态机接入"],
    pendingItems: ["完成真实客户端验收"],
    evidence: "本地回归已验证状态机和持久化行为",
    source: "test-runner"
  });
  const state = await runtime.dispatch({
    type: "retry.record",
    validProgress: false,
    reason: "客户端仍未返回可核验的完成结果",
    source: "host-observation"
  });
  const report = state.task.dynamicReport;
  assert.equal(report.taskId, state.task.taskId);
  assert.equal(report.objective, "生成可持续更新的开发动态报告");
  assert.equal(report.completedItems[0].item, "完成状态机接入");
  assert.equal(report.completedItems[0].source, "test-runner");
  assert.equal(report.pendingItems[0].item, "完成真实客户端验收");
  assert.equal(report.retryReasons.at(-1).source, "host-observation");
  assert.ok(report.generatedAt);
  assert.equal(report.nextAction, "等待当前会话续发结果回执");
  assert.ok(report.revision >= 3);
  assert.equal(report.source, "local-runtime");
  assert.equal(report.historyCount, state.task.dynamicReportHistory.length);
  assert.equal(report.revision, report.historyCount + 1);
  const latestHistory = state.task.dynamicReportHistory.at(-1);
  assert.equal(latestHistory.revision, report.revision - 1);
  assert.equal(latestHistory.snapshot.revision, latestHistory.revision);
  assert.equal(latestHistory.snapshot.status, "running");
  assert.ok(latestHistory.generatedAt);
  const historyCount = state.task.dynamicReportHistory.length;
  const readOnlySnapshot = await runtime.snapshot();
  assert.equal(readOnlySnapshot.task.dynamicReportHistory.length, historyCount, "read-only snapshots do not create report versions");
});

test("three evidence-backed ineffective retries generate a local report without claiming delivery", async (t) => {
  const { runtime } = await createHarness(t);
  await runtime.dispatch({ type: "task.start", objective: "完成插件交接与巡检验证" , selectedSessionId: TEST_SELECTED_SESSION_ID});

  for (let index = 1; index <= INVALID_RETRIES_BEFORE_HANDOFF; index += 1) {
    const state = await runtime.dispatch({
      type: "retry.record",
      validProgress: false,
      reason: `第 ${index} 次重试没有产生可核验进展`,
      source: "host-ui-observation"
    });
    if (index < INVALID_RETRIES_BEFORE_HANDOFF) assert.equal(state.handoff.status, "idle");
  }

  const state = await runtime.snapshot();
  assert.equal(state.handoff.status, "attempt-unavailable");
  assert.equal(state.handoff.report.status, "ready");
  assert.equal(state.handoff.report.verified, true);
  assert.match(state.handoff.report.content, /完成插件交接与巡检验证/);
  assert.match(state.handoff.report.content, /第 3 次重试/);
  assert.equal(state.handoff.creation.status, "unavailable");
  assert.equal(state.handoff.delivery.status, "unavailable");
  assert.equal(state.handoff.reportDelivered, false);
  assert.equal(state.handoff.newSessionId, null);
  assert.equal(state.task.consecutiveInvalidRetries, 0);
  assert.equal(state.task.retryReasons.length, 3);
});

test("three submitted continuations each receive one invalid outcome before handoff", async (t) => {
  const submitted = [];
  const retryAdapter = {
    async submitRetry(payload) {
      submitted.push(payload);
      return {
        status: "submitted",
        source: "cdp-chatgpt-composer",
        evidence: `continuation text was read back for ${payload.attemptId}`
      };
    }
  };
  const { runtime } = await createHarness(t, FIXED_START, { retryAdapter });
  await runtime.dispatch({ type: "task.start", objective: "完成客户端状态读取和工具条集成" , selectedSessionId: TEST_SELECTED_SESSION_ID});
  await runtime.recordHostObservation({ sessionId: "prior-client-session" }, { source: "cdp-target-inspection" });
  await runtime.dispatch({
    type: "task.set-progress",
    completedItems: ["建立本地状态层"],
    pendingItems: ["连接真实客户端续发"],
    source: "independent-test-runner",
    evidence: "runtime suite confirms the state layer"
  });

  const initialFailure = await runtime.dispatch({
    type: "retry.record",
    validProgress: false,
    reason: "初次执行没有交付可运行的客户端集成",
    source: "host-observed"
  });
  assert.equal(initialFailure.task.retryExecution.status, "submitted");
  assert.equal(initialFailure.task.retryExecution.retryNumber, 1);

  const firstContinuationFailure = await runtime.dispatch({
    type: "retry.record",
    validProgress: false,
    attemptId: initialFailure.task.retryExecution.attemptId,
    reason: "续发 #1 后仍未完成客户端集成",
    source: "host-observed"
  });
  assert.equal(firstContinuationFailure.task.retryExecution.status, "submitted");
  assert.equal(firstContinuationFailure.task.retryExecution.retryNumber, 2);
  await assert.rejects(runtime.dispatch({
    type: "retry.record",
    validProgress: false,
    attemptId: initialFailure.task.retryExecution.attemptId,
    reason: "重复的第一条续发结果不能再计数",
    source: "host-observed"
  }), /already counted|current submitted retry attempt/);

  const secondContinuationFailure = await runtime.dispatch({
    type: "retry.record",
    validProgress: false,
    attemptId: firstContinuationFailure.task.retryExecution.attemptId,
    reason: "续发 #2 后仍未获得客户端结果",
    source: "host-observed"
  });
  assert.equal(secondContinuationFailure.task.retryExecution.status, "submitted");
  assert.equal(secondContinuationFailure.task.retryExecution.retryNumber, 3);

  const thirdContinuationFailure = await runtime.dispatch({
    type: "retry.record",
    validProgress: false,
    attemptId: secondContinuationFailure.task.retryExecution.attemptId,
    reason: "续发 #3 后仍未收到真实交付回执",
    source: "host-observed"
  });

  assert.equal(submitted.length, 3);
  assert.deepEqual(submitted[1].completedItems, ["建立本地状态层"]);
  assert.deepEqual(submitted[1].pendingItems, ["连接真实客户端续发"]);
  assert.equal(submitted[0].retryNumber, 1);
  assert.equal(submitted[1].retryNumber, 2);
  assert.equal(submitted[2].retryNumber, 3);
  assert.equal(submitted[1].previousSessionId, "prior-client-session");
  assert.equal(thirdContinuationFailure.task.consecutiveInvalidRetries, 0);
  assert.equal(thirdContinuationFailure.task.retryExecution.attemptCount, 3);
  assert.equal(thirdContinuationFailure.task.retryExecution.completedRetryCount, 3);
  assert.equal(thirdContinuationFailure.handoff.report.status, "ready");
  assert.equal(thirdContinuationFailure.handoff.status, "attempt-unavailable");
  assert.equal(thirdContinuationFailure.task.retryExecution.attempts.filter((attempt) => attempt.status === "submitted").length, 3);
  assert.equal(submitted.length, 3);
});

test("confirmed progress starts a new retry cycle while preserving attempt history", async (t) => {
  const submitted = [];
  const { runtime } = await createHarness(t, FIXED_START, {
    retryAdapter: {
      async submitRetry(payload) {
        submitted.push(payload);
        return {
          status: "submitted",
          source: "cdp-chatgpt-composer",
          evidence: `retry ${payload.retryNumber} text was read back`
        };
      }
    }
  });
  await runtime.dispatch({ type: "task.start", objective: "有效进展后重启下一轮续发" , selectedSessionId: TEST_SELECTED_SESSION_ID});
  const firstCycle = await runtime.dispatch({
    type: "retry.record",
    validProgress: false,
    reason: "第一周期初次执行没有产生有效进展",
    source: "host-observed"
  });
  assert.equal(firstCycle.task.retryExecution.retryNumber, 1);
  assert.equal(firstCycle.task.retryExecution.submittedRetryCount, 1);

  const progress = await runtime.dispatch({
    type: "retry.record",
    validProgress: true,
    attemptId: firstCycle.task.retryExecution.attemptId,
    source: "host-observed",
    evidence: "the host returned the requested completed work item"
  });
  assert.equal(progress.task.retryExecution.cycleId, 1);
  assert.equal(progress.task.retryExecution.submittedRetryCount, 0);
  assert.equal(progress.task.retryExecution.completedRetryCount, 0);
  assert.equal(progress.task.retryExecution.attempts.length, 1);
  assert.equal(progress.task.retryExecution.attempts[0].status, "submitted");

  const secondCycle = await runtime.dispatch({
    type: "retry.record",
    validProgress: false,
    reason: "第二周期再次没有产生有效进展",
    source: "host-observed"
  });
  assert.equal(secondCycle.task.retryExecution.cycleId, 1);
  assert.equal(secondCycle.task.retryExecution.retryNumber, 1);
  assert.equal(secondCycle.task.retryExecution.attemptCount, 2);
  assert.equal(secondCycle.task.retryExecution.submittedRetryCount, 1);
  assert.equal(secondCycle.task.retryExecution.attempts.length, 2);
  assert.equal(submitted.length, 2);
  assert.deepEqual(submitted.map((attempt) => attempt.retryNumber), [1, 1]);
});

test("valid progress requires external evidence and cannot clear a pending submission claim", async (t) => {
  let finishSubmission;
  let announceSubmission;
  const submissionStarted = new Promise((resolve) => { announceSubmission = resolve; });
  const { runtime } = await createHarness(t, FIXED_START, {
    retryAdapter: {
      async submitRetry() {
        announceSubmission();
        return new Promise((resolve) => { finishSubmission = resolve; });
      }
    }
  });
  await runtime.dispatch({ type: "task.start", objective: "仅根据外部回执记录有效进展" , selectedSessionId: TEST_SELECTED_SESSION_ID});
  await assert.rejects(runtime.dispatch({ type: "retry.record", validProgress: true }), /requires a user or host evidence/);
  const submission = runtime.dispatch({
    type: "retry.record",
    validProgress: false,
    reason: "客户端目前没有提供有效执行结果",
    source: "host-observed"
  });
  await submissionStarted;
  const pending = await runtime.snapshot();
  assert.equal(pending.task.retryExecution.status, "pending");

  await assert.rejects(runtime.dispatch({
    type: "retry.record",
    validProgress: true,
    attemptId: pending.task.retryExecution.attemptId,
    source: "host-observed",
    evidence: "the client displayed a completion receipt"
  }), /pending or unverified/);
  const stillPending = await runtime.snapshot();
  assert.equal(stillPending.task.retryExecution.attemptId, pending.task.retryExecution.attemptId);
  assert.equal(stillPending.task.retryExecution.status, "pending");

  finishSubmission({
    status: "submitted",
    source: "desktop-cdp-adapter",
    evidence: "the continuation was read back from the composer"
  });
  const submitted = await submission;
  const completed = await runtime.dispatch({
    type: "retry.record",
    validProgress: true,
    attemptId: submitted.task.retryExecution.attemptId,
    source: "host-observed",
    evidence: "the completed item was visible in the host progress response"
  });
  assert.equal(completed.task.retryExecution.cycleId, 1);
  assert.equal(completed.task.retryExecution.attempts[0].outcome, "valid-progress");
  assert.equal(completed.task.retryExecution.attempts[0].outcomeRecorded, true);
});

test("retry without a desktop adapter stays unavailable and can be picked up later", async (t) => {
  const { runtime, createRuntime } = await createHarness(t);
  await runtime.dispatch({ type: "task.start", objective: "验证桌面进程可接手未发送的续发任务" , selectedSessionId: TEST_SELECTED_SESSION_ID});
  const unavailable = await runtime.dispatch({
    type: "retry.record",
    validProgress: false,
    reason: "本次客户端操作没有返回进展",
    source: "host-observed"
  });
  assert.equal(unavailable.task.retryExecution.status, "attempt-unavailable");
  assert.equal(unavailable.task.retryExecution.attemptCount, 0);

  const desktopRuntime = createRuntime({
    retryAdapter: {
      async submitRetry({ attemptId }) {
        return {
          status: "submitted",
          source: "desktop-cdp-adapter",
          evidence: `desktop composer confirmed attempt ${attemptId}`
        };
      }
    }
  });
  const pickedUp = await desktopRuntime.attemptRetry();
  assert.equal(pickedUp.task.retryExecution.status, "submitted");
  assert.equal(pickedUp.task.retryExecution.attemptCount, 1);
});

test("parallel desktop processes share one persisted retry submission claim", async (t) => {
  const { createRuntime, runtime } = await createHarness(t);
  await runtime.dispatch({ type: "task.start", objective: "跨进程只续发一条客户端消息" , selectedSessionId: TEST_SELECTED_SESSION_ID});
  await runtime.dispatch({
    type: "retry.record",
    validProgress: false,
    reason: "客户端没有完成任务或提供有效进度",
    source: "host-observed"
  });

  let releaseSubmission;
  let announceSubmission;
  const started = new Promise((resolve) => { announceSubmission = resolve; });
  let callCount = 0;
  const retryAdapter = {
    async submitRetry() {
      callCount += 1;
      announceSubmission();
      return new Promise((resolve) => { releaseSubmission = resolve; });
    }
  };
  const firstRuntime = createRuntime({ retryAdapter });
  const secondRuntime = createRuntime({ retryAdapter });
  const firstSubmission = firstRuntime.attemptRetry();
  await started;
  const duplicate = await secondRuntime.attemptRetry();
  assert.equal(duplicate.task.retryExecution.status, "pending");
  assert.equal(callCount, 1);

  releaseSubmission({
    status: "submitted",
    source: "desktop-cdp-adapter",
    evidence: "the continuation text was read back in the composer"
  });
  const complete = await firstSubmission;
  assert.equal(complete.task.retryExecution.status, "submitted");
  assert.equal(callCount, 1);
});

test("ambiguous retry results are not resent even when the next observation remains ineffective", async (t) => {
  let callCount = 0;
  const retryAdapter = {
    async submitRetry() {
      callCount += 1;
      throw new Error("connection closed after the composer action");
    }
  };
  const { runtime } = await createHarness(t, FIXED_START, { retryAdapter });
  await runtime.dispatch({ type: "task.start", objective: "避免在客户端消息发送结果不明时重复提交" , selectedSessionId: TEST_SELECTED_SESSION_ID});
  const first = await runtime.dispatch({
    type: "retry.record",
    validProgress: false,
    reason: "当前操作仍未产生可核验进展",
    source: "host-observed"
  });
  assert.equal(first.task.retryExecution.status, "submission-unverified");
  await assert.rejects(runtime.dispatch({ type: "retry.submit" }), /definitely not submitted/);
  await assert.rejects(runtime.dispatch({
    type: "retry.record",
    validProgress: false,
    reason: "后一轮也没有可核验的进度变化",
    source: "host-observed"
  }), /pending or unverified/);
  assert.equal(callCount, 1);
});

test("a hanging retry adapter times out to unverified and cannot be resent", async (t) => {
  let callCount = 0;
  let receivedSignal;
  const retryAdapter = {
    async submitRetry({ signal }) {
      callCount += 1;
      receivedSignal = signal;
      return new Promise(() => {});
    }
  };
  const { runtime } = await createHarness(t, FIXED_START, {
    retryAdapter,
    retryAdapterTimeoutMs: 20
  });
  await runtime.dispatch({ type: "task.start", objective: "避免无限等待客户端的续发结果" , selectedSessionId: TEST_SELECTED_SESSION_ID});
  const state = await runtime.dispatch({
    type: "retry.record",
    validProgress: false,
    reason: "客户端仍未显示有效的任务进展",
    source: "host-observed"
  });
  assert.equal(state.task.retryExecution.status, "submission-unverified");
  assert.equal(receivedSignal.aborted, true);
  await assert.rejects(runtime.dispatch({ type: "retry.submit" }), /definitely not submitted/);
  assert.equal(callCount, 1);
});

test("an explicit retry is allowed after the adapter proves no message was submitted", async (t) => {
  let callCount = 0;
  const retryAdapter = {
    async submitRetry({ attemptId }) {
      callCount += 1;
      if (callCount === 1) {
        return {
          status: "failed",
          definitelyNotSubmitted: true,
          source: "desktop-cdp-adapter",
          evidence: "the composer remained empty and no send action occurred"
        };
      }
      return {
        status: "submitted",
        source: "desktop-cdp-adapter",
        evidence: `continuation read back after explicit retry ${attemptId}`
      };
    }
  };
  const { runtime } = await createHarness(t, FIXED_START, { retryAdapter });
  await runtime.dispatch({ type: "task.start", objective: "仅在确认未提交后才允许显式重试" , selectedSessionId: TEST_SELECTED_SESSION_ID});
  const failed = await runtime.dispatch({
    type: "retry.record",
    validProgress: false,
    reason: "客户端没有返回有效执行进度",
    source: "host-observed"
  });
  assert.equal(failed.task.retryExecution.status, "failed");
  assert.equal(failed.task.retryExecution.definitelyNotSubmitted, true);
  const submitted = await runtime.dispatch({ type: "retry.submit" });
  assert.equal(submitted.task.retryExecution.status, "submitted");
  assert.equal(submitted.task.retryExecution.attemptCount, 2);
  assert.equal(callCount, 2);
});

test("completion and the hard deadline gate retry submissions before and after the adapter call", async (t) => {
  const beforeHarness = await createHarness(t);
  t.after(() => rm(beforeHarness.dataDir, { recursive: true, force: true }));
  await beforeHarness.runtime.dispatch({ type: "task.start", objective: "验证过期前不能发送继续消息" , selectedSessionId: TEST_SELECTED_SESSION_ID});
  await beforeHarness.runtime.dispatch({
    type: "retry.record",
    validProgress: false,
    reason: "客户端返回失败但桌面适配器尚不可用",
    source: "host-observed"
  });
  beforeHarness.clock.value += MONITOR_DURATION_MS;
  let beforeCallCount = 0;
  const expiredRuntime = beforeHarness.createRuntime({
    retryAdapter: { async submitRetry() { beforeCallCount += 1; return { status: "submitted" }; } }
  });
  const expired = await expiredRuntime.attemptRetry();
  assert.equal(expired.task.status, "expired");
  assert.equal(beforeCallCount, 0);

  const afterHarness = await createHarness(t);
  t.after(() => rm(afterHarness.dataDir, { recursive: true, force: true }));
  await afterHarness.runtime.dispatch({ type: "task.start", objective: "验证适配器等待期间完成任务会停止续发" , selectedSessionId: TEST_SELECTED_SESSION_ID});
  await afterHarness.runtime.dispatch({
    type: "retry.record",
    validProgress: false,
    reason: "客户端没有完成请求的工作项",
    source: "host-observed"
  });
  let releaseSubmission;
  let announceSubmission;
  const started = new Promise((resolve) => { announceSubmission = resolve; });
  const retryAdapter = {
    async submitRetry() {
      announceSubmission();
      return new Promise((resolve) => { releaseSubmission = resolve; });
    }
  };
  const activeRuntime = afterHarness.createRuntime({ retryAdapter });
  const pending = activeRuntime.attemptRetry();
  await started;
  await afterHarness.runtime.dispatch({ type: "task.complete", confirmedBy: "user" });
  releaseSubmission({
    status: "submitted",
    source: "desktop-cdp-adapter",
    evidence: "the client reports that a continuation was submitted"
  });
  const stopped = await pending;
  assert.equal(stopped.task.status, "completed");
  assert.equal(stopped.task.retryExecution.status, "submitted-after-stop");

  const deadlineHarness = await createHarness(t);
  t.after(() => rm(deadlineHarness.dataDir, { recursive: true, force: true }));
  await deadlineHarness.runtime.dispatch({ type: "task.start", objective: "验证提交回执迟于硬截止时不会记为正常续发" , selectedSessionId: TEST_SELECTED_SESSION_ID});
  await deadlineHarness.runtime.dispatch({
    type: "retry.record",
    validProgress: false,
    reason: "客户端没有报告有效任务进度",
    source: "host-observed"
  });
  let releaseAtDeadline;
  let announceDeadlineSubmission;
  const deadlineStarted = new Promise((resolve) => { announceDeadlineSubmission = resolve; });
  const deadlineAdapter = {
    async submitRetry() {
      announceDeadlineSubmission();
      return new Promise((resolve) => { releaseAtDeadline = resolve; });
    }
  };
  const deadlineRuntime = deadlineHarness.createRuntime({ retryAdapter: deadlineAdapter });
  const inFlight = deadlineRuntime.attemptRetry();
  await deadlineStarted;
  deadlineHarness.clock.value += MONITOR_DURATION_MS;
  releaseAtDeadline({
    status: "submitted",
    source: "desktop-cdp-adapter",
    evidence: "the adapter returned after the inspection deadline"
  });
  const afterDeadline = await inFlight;
  assert.equal(afterDeadline.task.status, "expired");
  assert.equal(afterDeadline.task.retryExecution.status, "submitted-after-stop");
});

test("missing retry evidence cannot advance the retry count or produce a report", async (t) => {
  const { runtime } = await createHarness(t);
  await runtime.dispatch({ type: "task.start", objective: "修复助手运行和交接流程" , selectedSessionId: TEST_SELECTED_SESSION_ID});

  await assert.rejects(runtime.dispatch({ type: "retry.record", validProgress: false, reason: "failure" }), /evidence source/);
  const state = await runtime.snapshot();
  assert.equal(state.task.retryCount, 0);
  assert.equal(state.task.consecutiveInvalidRetries, 0);
  assert.equal(state.handoff.report.status, "unavailable");
});

test("ambiguous report delivery is not repeated and cannot be recorded through actions", async (t) => {
  const order = [];
  const adapter = {
    async createSession() {
      order.push("create");
      return {
        status: "created",
        sessionId: "new-session",
        source: "cdp-host-adapter",
        evidence: "the host adapter returned a newly opened session ID"
      };
    },
    async deliverReport({ sessionId, report }) {
      order.push(`deliver:${sessionId}:${report.length}`);
      if (order.filter((entry) => entry.startsWith("deliver:")).length === 1) {
        return { status: "failed", source: "cdp-host-adapter", evidence: "the first composer insertion was rejected" };
      }
      return {
        status: "delivered",
        source: "cdp-host-adapter",
        evidence: "the report was read back from the new session composer"
      };
    }
  };
  const { runtime } = await createHarness(t, FIXED_START, { handoffAdapter: adapter });
  await runtime.dispatch({ type: "task.start", objective: "将未完成任务交接到新的客户端会话" , selectedSessionId: TEST_SELECTED_SESSION_ID});
  for (let index = 1; index <= INVALID_RETRIES_BEFORE_HANDOFF; index += 1) {
    await runtime.dispatch({
      type: "retry.record",
      validProgress: false,
      reason: `重试 ${index} 未产生有效进展`,
      source: "host-ui-observation"
    });
  }

  await assert.rejects(runtime.dispatch({
    type: "handoff.record-attempt",
    outcome: "delivered",
    newSessionId: "new-session"
  }), /installed host adapter/);
  const staged = await runtime.snapshot();
  assert.equal(staged.handoff.status, "delivery-unverified");
  assert.equal(staged.handoff.creation.value, true);
  assert.equal(staged.handoff.reportDelivered, false);
  assert.equal(staged.handoff.delivery.value, null);

  const stillUnverified = await runtime.attemptHandoff();
  assert.equal(stillUnverified.handoff.status, "delivery-unverified");
  assert.equal(stillUnverified.handoff.newSessionId, "new-session");
  assert.equal(stillUnverified.handoff.reportDelivered, false);
  assert.deepEqual(order, ["create", `deliver:new-session:${staged.handoff.report.content.length}`]);
});

test("a delivery retry is allowed only when the adapter proves no report was sent", async (t) => {
  let deliveryCount = 0;
  const adapter = {
    async createSession() {
      return {
        status: "created",
        sessionId: "delivery-retry-session",
        source: "cdp-host-adapter",
        evidence: "a newly opened session target was observed"
      };
    },
    async deliverReport() {
      deliveryCount += 1;
      if (deliveryCount === 1) {
        return {
          status: "failed",
          definitelyNotDelivered: true,
          source: "cdp-host-adapter",
          evidence: "the composer remained empty and send was never activated"
        };
      }
      return {
        status: "delivered",
        source: "cdp-host-adapter",
        evidence: "the report text was read back in the same new session"
      };
    }
  };
  const { runtime } = await createHarness(t, FIXED_START, { handoffAdapter: adapter });
  await runtime.dispatch({ type: "task.start", objective: "在确认报告未投递时安全重试同一会话" , selectedSessionId: TEST_SELECTED_SESSION_ID});
  for (let index = 1; index <= INVALID_RETRIES_BEFORE_HANDOFF; index += 1) {
    await runtime.dispatch({
      type: "retry.record",
      validProgress: false,
      reason: `第 ${index} 次客户端结果没有有效进展`,
      source: "host-ui-observation"
    });
  }
  const failed = await runtime.snapshot();
  assert.equal(failed.handoff.status, "delivery-failed");
  assert.equal(failed.handoff.delivery.definitelyNotDelivered, true);
  assert.equal(failed.handoff.reportDelivered, false);

  const delivered = await runtime.attemptHandoff();
  assert.equal(delivered.handoff.status, "delivered");
  assert.equal(delivered.handoff.newSessionId, "delivery-retry-session");
  assert.equal(delivered.handoff.reportDelivered, true);
  assert.equal(deliveryCount, 2);
});

test("definitely undelivered reports stop after three same-session delivery attempts", async (t) => {
  let createCount = 0;
  let deliveryCount = 0;
  const adapter = {
    async createSession() {
      createCount += 1;
      return {
        status: "created",
        sessionId: "delivery-manual-review-session",
        source: "cdp-host-adapter",
        evidence: "the same new session ID was returned"
      };
    },
    async deliverReport() {
      deliveryCount += 1;
      return {
        status: "failed",
        definitelyNotDelivered: true,
        source: "cdp-host-adapter",
        evidence: `attempt ${deliveryCount} confirmed no message was sent`
      };
    }
  };
  const { runtime } = await createHarness(t, FIXED_START, { handoffAdapter: adapter });
  await runtime.dispatch({ type: "task.start", objective: "限制同会话报告投递自动重试次数" , selectedSessionId: TEST_SELECTED_SESSION_ID});
  for (let index = 1; index <= INVALID_RETRIES_BEFORE_HANDOFF; index += 1) {
    await runtime.dispatch({
      type: "retry.record",
      validProgress: false,
      reason: `第 ${index} 个续发周期没有返回有效进度`,
      source: "host-ui-observation"
    });
  }

  for (let index = 1; index < MAX_HANDOFF_DELIVERY_ATTEMPTS - 1; index += 1) {
    const state = await runtime.attemptHandoff();
    assert.equal(state.handoff.status, "delivery-failed");
    assert.equal(state.handoff.reportDelivered, false);
  }
  const terminal = await runtime.attemptHandoff();
  assert.equal(terminal.handoff.status, "delivery-manual-review");
  assert.equal(terminal.handoff.deliveryManualReviewRequired, true);
  assert.equal(terminal.handoff.deliveryAttemptCount, MAX_HANDOFF_DELIVERY_ATTEMPTS);
  assert.equal(terminal.handoff.reportDelivered, false);

  const stillTerminal = await runtime.attemptHandoff();
  assert.equal(stillTerminal.handoff.status, "delivery-manual-review");
  assert.equal(deliveryCount, MAX_HANDOFF_DELIVERY_ATTEMPTS);
  assert.equal(createCount, 1);
});

test("a hanging report delivery times out as unverified and is never repeated", async (t) => {
  let deliveryCount = 0;
  let receivedSignal;
  const adapter = {
    async createSession() {
      return {
        status: "created",
        sessionId: "hanging-delivery-session",
        source: "cdp-host-adapter",
        evidence: "a new host session was returned"
      };
    },
    async deliverReport({ signal }) {
      deliveryCount += 1;
      receivedSignal = signal;
      return new Promise(() => {});
    }
  };
  const { runtime } = await createHarness(t, FIXED_START, {
    handoffAdapter: adapter,
    handoffAdapterTimeoutMs: 20
  });
  await runtime.dispatch({ type: "task.start", objective: "避免报告投递在客户端永久等待" , selectedSessionId: TEST_SELECTED_SESSION_ID});
  for (let index = 1; index <= INVALID_RETRIES_BEFORE_HANDOFF; index += 1) {
    await runtime.dispatch({
      type: "retry.record",
      validProgress: false,
      reason: `第 ${index} 轮未得到可验证的任务进展`,
      source: "host-ui-observation"
    });
  }
  const unverified = await runtime.snapshot();
  assert.equal(unverified.handoff.status, "delivery-unverified");
  assert.equal(unverified.handoff.reportDelivered, false);
  assert.equal(receivedSignal.aborted, true);
  const repeated = await runtime.attemptHandoff();
  assert.equal(repeated.handoff.status, "delivery-unverified");
  assert.equal(deliveryCount, 1);
});

test("an ambiguous session-creation failure cannot trigger a duplicate automatic session", async (t) => {
  let createCount = 0;
  const adapter = {
    async createSession() {
      createCount += 1;
      throw new Error("the client closed before returning its session ID");
    },
    async deliverReport() {
      assert.fail("delivery must not run without a confirmed session ID");
    }
  };
  const { runtime } = await createHarness(t, FIXED_START, { handoffAdapter: adapter });
  await runtime.dispatch({ type: "task.start", objective: "发生错误后只允许创建一次交接会话" , selectedSessionId: TEST_SELECTED_SESSION_ID});
  for (let index = 1; index <= INVALID_RETRIES_BEFORE_HANDOFF; index += 1) {
    await runtime.dispatch({
      type: "retry.record",
      validProgress: false,
      reason: `第 ${index} 次未完成任务步骤`,
      source: "host-ui-observation"
    });
  }
  const uncertain = await runtime.snapshot();
  assert.equal(uncertain.handoff.status, "creation-unverified");
  assert.equal(uncertain.handoff.creationAttemptCount, 1);
  await runtime.attemptHandoff();
  assert.equal(createCount, 1);
});

test("the hard deadline between session creation and delivery stops the handoff", async (t) => {
  const { clock, runtime } = await createHarness(t);
  let deliveryCount = 0;
  const adapter = {
    async createSession() {
      clock.value = FIXED_START + MONITOR_DURATION_MS;
      return {
        status: "created",
        sessionId: "new-session-at-deadline",
        source: "cdp-host-adapter",
        evidence: "the host returned the new session ID before the deadline check"
      };
    },
    async deliverReport() {
      deliveryCount += 1;
      return {
        status: "delivered",
        source: "cdp-host-adapter",
        evidence: "this call should never be made after the deadline"
      };
    }
  };
  const hostRuntime = new AssistantRuntime({ dataDir: runtime.dataDir, now: () => clock.value, handoffAdapter: adapter });
  await runtime.dispatch({ type: "task.start", objective: "在巡检期限内创建并投递交接报告" , selectedSessionId: TEST_SELECTED_SESSION_ID});
  for (let index = 1; index <= INVALID_RETRIES_BEFORE_HANDOFF; index += 1) {
    await runtime.dispatch({
      type: "retry.record",
      validProgress: false,
      reason: `第 ${index} 次仍没有有效任务进展`,
      source: "host-ui-observation"
    });
  }

  const state = await hostRuntime.attemptHandoff();
  assert.equal(state.task.status, "expired");
  assert.equal(state.handoff.status, "stopped");
  assert.equal(state.handoff.reportDelivered, false);
  assert.equal(state.handoff.creation.value, true);
  assert.equal(deliveryCount, 0);
});

test("a verified handoff delivery remains delivered if the user completes during its receipt", async (t) => {
  const { createRuntime, runtime } = await createHarness(t);
  await runtime.dispatch({ type: "task.start", objective: "交接已核验的报告并保留送达状态" , selectedSessionId: TEST_SELECTED_SESSION_ID});
  for (let index = 0; index < INVALID_RETRIES_BEFORE_HANDOFF; index += 1) {
    await runtime.dispatch({
      type: "retry.record",
      validProgress: false,
      reason: `已核验第 ${index + 1} 次续发仍无有效结果`,
      source: "user-provided-evidence"
    });
  }
  const reportState = await runtime.snapshot();
  assert.equal(reportState.handoff.status, "attempt-unavailable");
  const controller = createRuntime();
  const adapterRuntime = createRuntime({
    handoffAdapter: {
      async createSession() {
        return {
          status: "created",
          sessionId: "new-session-12345678",
          source: "test-cdp-host",
          evidence: "the client returned a distinct new session ID"
        };
      },
      async deliverReport() {
        await controller.dispatch({ type: "task.complete", confirmedBy: "user" });
        return {
          status: "delivered",
          source: "test-cdp-user-message",
          evidence: "the complete report marker is visible in the user message"
        };
      }
    }
  });
  const delivered = await adapterRuntime.attemptHandoff();
  assert.equal(delivered.task.status, "completed");
  assert.equal(delivered.handoff.status, "delivered");
  assert.equal(delivered.handoff.reportDelivered, true);
  const next = await controller.dispatch({ type: "task.start", objective: "交接完成后继续新的任务" , selectedSessionId: TEST_SELECTED_SESSION_ID});
  assert.equal(next.task.status, "running");
  assert.equal(next.taskHistory.at(-1).handoff.status, "delivered");
});

test("parallel handoff calls share one persisted creation claim", async (t) => {
  const { clock, createRuntime, runtime } = await createHarness(t);
  await runtime.dispatch({ type: "task.start", objective: "并发时只创建一个新对话并投递报告" , selectedSessionId: TEST_SELECTED_SESSION_ID});
  for (let index = 1; index <= INVALID_RETRIES_BEFORE_HANDOFF; index += 1) {
    await runtime.dispatch({
      type: "retry.record",
      validProgress: false,
      reason: `第 ${index} 次仍无法完成任务`,
      source: "host-ui-observation"
    });
  }

  let finishCreation;
  let creationStarted;
  const started = new Promise((resolve) => { creationStarted = resolve; });
  let createCount = 0;
  const adapter = {
    async createSession() {
      createCount += 1;
      creationStarted();
      return new Promise((resolve) => { finishCreation = resolve; });
    },
    async deliverReport() {
      return {
        status: "delivered",
        source: "cdp-host-adapter",
        evidence: "the report was read back in the host composer"
      };
    }
  };
  const firstRuntime = createRuntime({ handoffAdapter: adapter });
  const secondRuntime = createRuntime({ handoffAdapter: adapter });
  const firstAttempt = firstRuntime.attemptHandoff();
  await started;
  const concurrentAttempt = await secondRuntime.attemptHandoff();
  assert.equal(concurrentAttempt.handoff.status, "creation-pending");
  assert.equal(createCount, 1);

  finishCreation({
    status: "created",
    sessionId: "single-new-session",
    source: "cdp-host-adapter",
    evidence: "the host returned the single new session ID"
  });
  const completed = await firstAttempt;
  assert.equal(completed.handoff.status, "delivered");
  assert.equal(createCount, 1);
  assert.ok(clock.value < Date.parse(completed.task.deadlineAt));
});

test("a missing objective blocks handoff creation while preserving evidence for later repair", async (t) => {
  const { runtime } = await createHarness(t);
  await runtime.dispatch({ type: "monitor.start", selectedSessionId: TEST_SELECTED_SESSION_ID });
  for (let index = 0; index < INVALID_RETRIES_BEFORE_HANDOFF; index += 1) {
    await runtime.dispatch({
      type: "retry.record",
      validProgress: false,
      reason: `仍然没有进展，失败 ${index + 1}`,
      source: "host-ui-observation"
    });
  }
  const blocked = await runtime.snapshot();
  assert.equal(blocked.handoff.report.status, "unavailable");
  assert.equal(blocked.task.retryReasons.length, INVALID_RETRIES_BEFORE_HANDOFF);

  await runtime.dispatch({ type: "task.set-objective", objective: "继续完成剩余客户端工具条工作" });
  const repaired = await runtime.createHandoffReport();
  assert.equal(repaired.handoff.report.status, "ready");
});

test("an explicit completion signal stops inspection and retry state", async (t) => {
  const { runtime } = await createHarness(t);
  await runtime.dispatch({ type: "task.start", objective: "完成一项需要持续监视的任务" , selectedSessionId: TEST_SELECTED_SESSION_ID});
  await assert.rejects(runtime.dispatch({ type: "task.complete" }), /explicit user confirmation/);

  const active = await runtime.recordHostObservation({
    connection: true,
    taskStatus: "completed"
  }, { source: "cdp-visible-ui" });
  assert.equal(active.task.status, "running");

  const completed = await runtime.recordHostObservation({
    connection: true,
    taskStatus: "completed",
    taskCompleted: true,
    completionEvidence: "UI 中检测到任务完成标记"
  }, { source: "cdp-visible-ui" });
  assert.equal(completed.task.status, "completed");
  assert.equal(completed.task.stopReason, "host-completion-marker");
  assert.equal(completed.task.nextInspectionAt, null);
  await assert.rejects(runtime.dispatch({ type: "retry.record", validProgress: true }), /active task/);
});

test("handoff reports preserve progress only with explicit user or host evidence", async (t) => {
  const { runtime } = await createHarness(t);
  await runtime.dispatch({ type: "task.start", objective: "整理阶段工作并交接剩余任务" , selectedSessionId: TEST_SELECTED_SESSION_ID});
  for (let index = 1; index <= INVALID_RETRIES_BEFORE_HANDOFF; index += 1) {
    await runtime.dispatch({
      type: "retry.record",
      validProgress: false,
      reason: `重试 ${index} 仍未完成任务工作`,
      source: "host-ui-observation"
    });
  }
  const unavailableProgress = await runtime.createHandoffReport();
  assert.match(unavailableProgress.handoff.report.content, /进度记录状态：不可读取/);
  assert.match(unavailableProgress.handoff.report.content, /无法确认任务进度/);

  await runtime.dispatch({
    type: "task.set-progress",
    completedItems: ["验证本地状态读回"],
    pendingItems: ["接入宿主会话创建接口"],
    evidence: "CLI test run 12 passed",
    source: "test-runner"
  });
  const evidenceProgress = await runtime.createHandoffReport();
  assert.match(evidenceProgress.handoff.report.content, /- 验证本地状态读回/);
  assert.match(evidenceProgress.handoff.report.content, /- 接入宿主会话创建接口/);
  assert.match(evidenceProgress.handoff.report.content, /observed，来源：test-runner/);
});

test("a prior valid report persists across runtime instances and is copied into a new handoff", async (t) => {
  const { runtime, createRuntime } = await createHarness(t);
  const previousReport = "上一会话有效报告：已完成源码审查和接口核对。发现 CDP 真实 GUI 未验证，下一步应进行工具条和交接回执验收。";
  await runtime.dispatch({
    type: "task.set-valid-report",
    content: previousReport,
    evidence: "用户提供上一会话的有效完成报告",
    source: "user-provided-report"
  });
  const restartedRuntime = createRuntime();
  await restartedRuntime.initialize();
  await restartedRuntime.dispatch({ type: "monitor.start", selectedSessionId: TEST_SELECTED_SESSION_ID });
  await restartedRuntime.dispatch({ type: "task.set-objective", objective: "继续验证客户端集成" });
  await restartedRuntime.dispatch({ type: "retry.record", validProgress: false, reason: "仍未能从客户端获取完整运行遥测证据", source: "host-observed" });
  await restartedRuntime.dispatch({ type: "retry.record", validProgress: false, reason: "工具条运行状态仍未得到独立宿主确认", source: "host-observed" });
  const state = await restartedRuntime.dispatch({ type: "retry.record", validProgress: false, reason: "客户端交接按钮实际送达结果尚未得到复核", source: "host-observed" });
  assert.equal(state.task.validReport.status, "user-provided");
  assert.equal(state.handoff.report.status, "ready");
  assert.ok(state.handoff.report.content.includes(previousReport));
  assert.match(state.handoff.report.content, /来源：user-provided-report/);
  assert.match(state.handoff.report.content, /未完成事项/);
});

test("a prior report requires substantive content and evidence", async (t) => {
  const { runtime } = await createHarness(t);
  await assert.rejects(
    runtime.dispatch({
      type: "task.set-valid-report",
      content: "空报告",
      evidence: "short",
      source: "user-provided-report"
    }),
    /40 to 12000 characters/
  );
  const state = await runtime.snapshot();
  assert.equal(state.task.validReport.status, "unavailable");
  assert.equal(state.task.validReport.content, null);
});

test("safe handoff retry is allowed only after a definite no-create result", async (t) => {
  let createCalls = 0;
  const adapter = {
    async createSession() {
      createCalls += 1;
      return createCalls === 1
        ? { status: "failed", definitelyNotCreated: true, source: "mock-host", evidence: "客户端按钮不存在，确认没有创建会话" }
        : { status: "created", sessionId: "new-session-12345678", source: "mock-host", evidence: "宿主回读新会话标识" };
    },
    async deliverReport() {
      return { status: "delivered", source: "mock-host", evidence: "宿主回读交接报告消息" };
    }
  };
  const { runtime } = await createHarness(t, FIXED_START, { handoffAdapter: adapter });
  await runtime.dispatch({ type: "monitor.start", selectedSessionId: TEST_SELECTED_SESSION_ID });
  await runtime.dispatch({ type: "task.set-objective", objective: "验证失败后的安全交接重试" });
  for (const reason of ["第一次重试无进展的外部证据", "第二次重试无进展的外部证据", "第三次重试无进展的外部证据"]) {
    await runtime.dispatch({ type: "retry.record", validProgress: false, reason, source: "host-observed" });
  }
  const failed = await runtime.snapshot();
  assert.equal(failed.handoff.status, "failed");
  assert.equal(failed.handoff.creation.definitelyNotCreated, true);

  const delivered = await runtime.dispatch({ type: "handoff.retry" });
  assert.equal(createCalls, 2);
  assert.equal(delivered.handoff.status, "delivered");
});

test("ambiguous creation failure cannot be reset into a duplicate session", async (t) => {
  const adapter = {
    async createSession() {
      return { status: "created", sessionId: null, source: "mock-host", evidence: "发送后会话结果无法核验" };
    },
    async deliverReport() {
      throw new Error("delivery must not run without session ID");
    }
  };
  const { runtime } = await createHarness(t, FIXED_START, { handoffAdapter: adapter });
  await runtime.dispatch({ type: "monitor.start", selectedSessionId: TEST_SELECTED_SESSION_ID });
  await runtime.dispatch({ type: "task.set-objective", objective: "避免重复创建不确定的交接会话" });
  for (const reason of ["第一次无效重试结果证据", "第二次无效重试结果证据", "第三次无效重试结果证据"]) {
    await runtime.dispatch({ type: "retry.record", validProgress: false, reason, source: "host-observed" });
  }
  const state = await runtime.snapshot();
  assert.equal(state.handoff.status, "creation-unverified");
  assert.notEqual(state.handoff.creation.definitelyNotCreated, true);
  await assert.rejects(runtime.dispatch({ type: "handoff.retry" }), /definitely did not create/);
});

test("team configuration is local, session availability requires host observation, and records cap at 30", async (t) => {
  const { runtime } = await createHarness(t);
  const roles = TEAM_ROLES.map((role, index) => ({
    id: role.id,
    enabled: index < 3,
    sessionId: `session-${index + 1}`
  }));
  const saved = await runtime.dispatch({ type: "team.save", enabled: true, roles });
  assert.equal(saved.team.enabled.value, true);
  assert.equal(saved.team.enabled.status, "local-only");
  assert.equal(saved.team.roles[0].sessionId.value, "session-1");
  assert.equal(saved.team.roles[0].sessionId.status, "local-only");
  assert.equal(saved.team.roles[0].availability.status, "unavailable");
  assert.equal(saved.team.currentSessionId.status, "unavailable");

  const observed = await runtime.recordHostObservation({
    connection: true,
    sessionId: "current-session",
    openSessionIds: ["session-1", "session-3"]
  }, { source: "cdp-target-list" });
  assert.equal(observed.team.currentSessionId.value, "current-session");
  assert.equal(observed.team.currentSessionId.status, "observed");
  assert.equal(observed.team.roles[0].availability.value, true);
  assert.equal(observed.team.roles[0].availability.status, "observed");
  assert.equal(observed.team.roles[1].availability.value, false);

  await assert.rejects(runtime.dispatch({
    type: "team.save",
    roles: TEAM_ROLES.map((role) => ({ id: role.id, enabled: false, sessionId: { invalid: true } }))
  }), /must be a string or null/);

  for (let index = 0; index < 35; index += 1) {
    await runtime.dispatch({ type: "team.record", event: "member-check", detail: { index } });
  }
  const final = await runtime.snapshot();
  assert.equal(final.team.totalRecords, 36);
  assert.equal(final.team.records.length, 30);
  assert.equal(final.team.records.at(-1).detail.index, 34);
});

test("team feature gates reject direct batch and role dispatch claims", async (t) => {
  const { runtime } = await createHarness(t);
  await runtime.recordHostObservation(
    { connection: true, sessionId: TEST_SELECTED_SESSION_ID, openSessionIds: [TEST_SELECTED_SESSION_ID] },
    { source: "cdp-target-list" }
  );
  await runtime.dispatch({ type: "team.save", enabled: true, roles: TEAM_ROLES.map((role) => ({
    id: role.id, enabled: role.id === "planner", sessionId: null
  })) });
  const started = await runtime.dispatch({
    type: "task.start", objective: "验证团队功能关闭后不能派发", selectedSessionId: TEST_SELECTED_SESSION_ID
  });
  const reportSignature = createHash("sha256").update(JSON.stringify(started.task.dynamicReport)).digest("hex");
  await runtime.dispatch({ type: "controls.set-feature", feature: "team", enabled: false });
  await assert.rejects(runtime.claimTeamDispatchBatch({
    batchId: "team-disabled-batch-12345678", mode: "app-server", roleIds: ["planner"],
    objective: "验证关闭后拒绝直接派发", outputDirectory: "F:/project/team-output",
    reportSignature, sourceSessionId: null
  }), /team feature is disabled/);
  await assert.rejects(runtime.claimTeamRoleDispatch({
    roleId: "planner", dispatchId: "team-disabled-role-12345678", taskId: started.task.taskId,
    reportSignature
  }), /team feature is disabled/);
  const afterFeatureDisabled = await runtime.snapshot();
  assert.equal(afterFeatureDisabled.team.roles.find((role) => role.id === "planner").dispatch.status, "idle");

  await runtime.dispatch({ type: "controls.set-feature", feature: "team", enabled: true });
  await runtime.dispatch({ type: "controls.set-features-enabled", enabled: false });
  await assert.rejects(runtime.claimTeamDispatchBatch({
    batchId: "team-global-disabled-12345678", mode: "app-server", roleIds: ["planner"],
    objective: "验证总开关关闭后拒绝直接派发", outputDirectory: "F:/project/team-output",
    reportSignature, sourceSessionId: null
  }), /team feature is disabled/);
});

test("team dispatch claims a shared dynamic report and records same-session role delivery", async (t) => {
  const { runtime } = await createHarness(t);
  await runtime.recordHostObservation({ connection: true, sessionId: "current-session", openSessionIds: ["current-session"] }, { source: "cdp-target-list" });
  await runtime.dispatch({ type: "team.save", enabled: true, roles: TEAM_ROLES.map((role) => ({ id: role.id, enabled: ["planner", "tester"].includes(role.id), sessionId: "current-session" })) });
  const started = await runtime.dispatch({ type: "task.start", objective: "统一推进并验证共享报告", selectedSessionId: "current-session" });
  const reportSignature = createHash("sha256").update(JSON.stringify(started.task.dynamicReport)).digest("hex");
  const claimed = await runtime.claimTeamDispatchBatch({
    batchId: "batch-same-session-12345678",
    mode: "same-session",
    roleIds: ["planner", "tester"],
    objective: "统一推进并验证共享报告",
    outputDirectory: "F:/project/outputs",
    reportSignature,
    sourceSessionId: "current-session",
    markers: { planner: "GCA-TEAM-planner-12345678", tester: "GCA-TEAM-tester-12345678" }
  });
  assert.equal(claimed.team.roles.find((role) => role.id === "planner").dispatch.mode, "same-session");
  assert.equal(claimed.team.roles.find((role) => role.id === "planner").dispatch.outputDirectory, "F:/project/outputs");
  const finished = await runtime.finishTeamRoleDispatch({
    roleId: "planner",
    dispatchId: "batch-same-session-12345678:planner",
    taskId: "batch-same-session-12345678",
    status: "delivered",
    sessionId: "current-session",
    source: "loopback-cdp-team-dispatch-user-message-dom",
    evidence: "统一动态报告已在同一会话用户消息回读"
  });
  assert.equal(finished.team.roles.find((role) => role.id === "planner").dispatch.status, "delivered");
});

test("API-key-only App Server authentication is identified without fabricating account usage", async (t) => {
  const { runtime } = await createHarness(t);
  const state = await runtime.recordAppServerSnapshot({
    connection: "connected",
    account: { type: "apiKey" },
    usage: null,
    errors: { usage: "account usage is unavailable for API-key-only authentication" }
  });
  assert.equal(state.host.appServer.authMode.value, "apikey");
  assert.equal(state.host.appServer.authMode.source, "codex-app-server");
  assert.equal(state.host.metrics.tokenUsage.value, null);
  assert.equal(state.host.metrics.tokenUsage.status, "unavailable");
});

test("Codex App Server snapshots persist provenance and clear stale account metrics on disconnect", async (t) => {
  const { runtime } = await createHarness(t);
  const connected = await runtime.recordAppServerSnapshot({
    connection: "connected",
    commandSource: "CODEX_CLI_PATH",
    version: "test-server-1",
    account: { authMode: "chatgpt", planType: "pro" },
    providerConfig: { status: "configured", providerId: "relay", providerName: "Private Relay", baseUrl: "https://relay.example/v1", wireApi: "responses", envKeyName: "RELAY_API_KEY", envKeyPresent: true },
    rateLimits: { codex: { primary: { usedPercent: 37, windowDurationMins: 300 } } },
    usage: { summary: { lifetimeTokens: 123456 } },
    threads: [{ id: "thread_test_12345678", model: "gpt-test", reasoningEffort: "high", status: { type: "idle" } }],
    loadedThreadIds: ["thread_test_12345678"],
    selectedThread: { id: "thread_test_12345678", model: "gpt-test", reasoningEffort: "high" },
    lastEventAt: "2026-01-10T12:00:00.000Z",
    errors: {}
  });
  assert.equal(connected.host.appServer.connection.value, true);
  assert.equal(connected.host.appServer.commandSource.value, "CODEX_CLI_PATH");
  assert.equal(connected.host.appServer.version.value, "test-server-1");
  assert.equal(connected.host.appServer.authMode.value, "chatgpt");
  assert.equal(connected.host.appServer.planType.value, "pro");
  assert.equal(connected.host.appServer.providerConfig.value.providerId, "relay");
  assert.equal(connected.host.appServer.providerConfig.source, "codex-config");
  assert.equal(connected.host.metrics.tokenUsage.value, 123456);
  assert.equal(connected.host.metrics.tokenUsage.source, "codex-app-server");
  assert.deepEqual(connected.host.appServer.loadedThreadIds.value, ["thread_test_12345678"]);
  assert.equal(connected.host.model.value, "gpt-test");
  assert.equal(connected.host.reasoning.value, "high");

  const disconnected = await runtime.recordAppServerSnapshot({
    connection: "disconnected", commandSource: "standalone-install", errors: { connection: "ECONNREFUSED" }
  });
  assert.equal(disconnected.host.appServer.connection.status, "unavailable");
  assert.equal(disconnected.host.appServer.commandSource.value, "standalone-install");
  assert.equal(disconnected.host.metrics.tokenUsage.value, null);
  assert.equal(disconnected.host.metrics.tokenUsage.status, "unavailable");
  assert.equal(disconnected.host.appServer.threads.value, null);
  assert.equal(disconnected.host.appServer.providerConfig.value.providerId, "relay", "static provider configuration remains available while App Server is disconnected");
  assert.equal(disconnected.host.model.status, "unavailable");
  assert.equal(disconnected.host.reasoning.status, "unavailable");
});

test("App Server team dispatch records thread, turn, execution state and result provenance", async (t) => {
  const { runtime } = await createHarness(t);
  await runtime.dispatch({ type: "team.save", enabled: true, roles: TEAM_ROLES.map((role) => ({
    id: role.id, enabled: role.id === "planner", sessionId: null
  })) });
  const initial = await runtime.snapshot();
  const reportSignature = createHash("sha256").update(JSON.stringify(initial.task.dynamicReport ?? null)).digest("hex");
  const claimed = await runtime.claimTeamDispatchBatch({
    batchId: "team-app-server-0000001", mode: "app-server", roleIds: ["planner"],
    objective: "Run the planner role through a real Codex thread.",
    outputDirectory: "F:/project/team-output", reportSignature, sourceSessionId: null
  });
  const pending = claimed.team.roles.find((role) => role.id === "planner").dispatch;
  assert.equal(pending.mode, "app-server");
  assert.equal(pending.sourceSessionId, null);
  const delivered = await runtime.finishTeamRoleDispatch({
    roleId: "planner", dispatchId: "team-app-server-0000001:planner", taskId: "team-app-server-0000001",
    status: "delivered", sessionId: "thread_planner_12345678", threadId: "thread_planner_12345678",
    turnId: "turn_planner_1234", executionStatus: "running", source: "codex-app-server",
    evidence: "App Server returned thread and accepted turn identifiers."
  });
  assert.equal(delivered.team.roles.find((role) => role.id === "planner").dispatch.executionStatus, "running");
  const disconnected = await runtime.recordAppServerSnapshot({ connection: "disconnected", errors: { connection: "PROCESS_DISCONNECTED" } });
  assert.equal(disconnected.team.roles.find((role) => role.id === "planner").dispatch.executionStatus, "unverified");
  assert.equal(disconnected.host.appServer.errors.value.connection, "PROCESS_DISCONNECTED");
  const completed = await runtime.updateTeamRoleExecution({
    roleId: "planner", dispatchId: "team-app-server-0000001:planner", taskId: "team-app-server-0000001",
    executionStatus: "completed", resultFile: "F:/project/team-output/team-app-server-0000001/planner.md",
    resultSummary: "Plan completed with dependencies and risks."
  });
  const dispatch = completed.team.roles.find((role) => role.id === "planner").dispatch;
  assert.equal(dispatch.executionStatus, "completed");
  assert.equal(dispatch.threadId, "thread_planner_12345678");
  assert.equal(dispatch.turnId, "turn_planner_1234");
  assert.match(dispatch.resultFile, /planner\.md$/);
  assert.match(dispatch.resultSummary, /dependencies/);
});

test("parallel state writers do not lose team records", async (t) => {
  const { createRuntime, runtime } = await createHarness(t);
  const staleLock = path.join(runtime.dataDir, "runtime-state.lock");
  await mkdir(staleLock);
  await writeFile(path.join(staleLock, "owner"), "2147483647\n0\n", "utf8");
  const writers = Array.from({ length: 20 }, () => createRuntime());
  await Promise.all(writers.map((writer, index) => writer.dispatch({
    type: "team.record",
    event: "concurrent-record",
    detail: { index }
  })));
  const state = await runtime.snapshot();
  assert.equal(state.team.totalRecords, 20);
  assert.equal(state.team.records.length, 20);
});

test("abandoned stale-lock cleanup records can be recovered after their owner exits", async (t) => {
  const { runtime } = await createHarness(t);
  const cleanupLockPath = path.join(runtime.dataDir, "runtime-state-cleanup.lock");
  const mainLockPath = path.join(runtime.dataDir, "runtime-state.lock");
  await mkdir(mainLockPath);
  await writeFile(path.join(mainLockPath, "owner"), "2147483647\n0\n", "utf8");
  await writeFile(cleanupLockPath, "2147483647\n0\n", "utf8");
  const recovered = await runtime.snapshot();
  assert.equal(recovered.task.status, "idle");
  assert.equal(recovered.schemaVersion, 1);
});

test("a failed atomic commit leaves the previous state readable", async (t) => {
  const { createRuntime, runtime } = await createHarness(t);
  await runtime.dispatch({ type: "team.record", event: "before-failure", detail: { stable: true } });
  const failingRuntime = createRuntime({ beforeCommit: () => { throw new Error("injected commit failure"); } });

  await assert.rejects(
    failingRuntime.dispatch({ type: "team.record", event: "after-failure", detail: { stable: false } }),
    /injected commit failure/
  );
  const state = await runtime.snapshot();
  assert.equal(state.team.totalRecords, 1);
  assert.equal(state.team.records.at(-1).type, "before-failure");
});

test("team agent count remains unavailable until an explicit host observation and then updates", async (t) => {
  const { runtime } = await createHarness(t);
  const initial = await runtime.snapshot();
  assert.equal(initial.team.agentCount.status, "unavailable");
  const observed = await runtime.recordHostObservation({ agentCount: 139 }, { source: "test-agent-count" });
  assert.equal(observed.team.agentCount.value, 139);
  assert.equal(observed.team.agentCount.status, "observed");
  assert.equal(observed.team.agentCount.source, "test-agent-count");
  const updated = await runtime.recordHostObservation({ agentCount: 4 }, { source: "test-agent-count" });
  assert.equal(updated.team.agentCount.value, 4);
});

test("local telemetry remains separate from verified host session and displays fallback provenance", async (t) => {
  const { runtime } = await createHarness(t);
  const verified = await runtime.recordHostObservation({
    sessionId: "session-verified-123",
    metrics: { tokenUsage: 900, rounds: null, steps: null, tokensPerSecond: null, cacheHitRate: null, contextUsage: null }
  }, { source: "test-cdp" });
  const local = await runtime.recordLocalTelemetry({
    threadId: "recent-db-thread-456",
    confidence: "recent-thread-unconfirmed",
    source: "rollout-jsonl",
    detail: "SQLite 最近会话回退",
    metrics: { tokenUsage: 1250, tokensPerSecond: 42.5, cacheHitRate: 88, contextUsage: 30 }
  });
  assert.equal(local.host.sessionId.value, "session-verified-123");
  assert.equal(local.host.metrics.tokenUsage.value, 900);
  assert.equal(local.host.localTelemetry.threadId.value, "recent-db-thread-456");
  assert.equal(local.host.localTelemetry.confidence.value, "recent-thread-unconfirmed");
  assert.equal(local.host.localTelemetry.metrics.tokenUsage.value, 1250);
  assert.equal(local.host.localTelemetry.metrics.tokensPerSecond.value, 42.5);
});

test("legacy runtime state migrates new host observables before null or numeric host observations", async (t) => {
  const { dataDir, createRuntime, runtime } = await createHarness(t);
  const legacyState = JSON.parse(await readFile(path.join(dataDir, "runtime-state.json"), "utf8"));
  delete legacyState.task.selectedSessionId;
  delete legacyState.task.lastInterruptionKey;
  delete legacyState.host.openSessionIds;
  delete legacyState.host.clientStatus;
  delete legacyState.team.agentCount;
  delete legacyState.handoff.replyStatus;
  delete legacyState.controls.puaModule;
  await writeFile(path.join(dataDir, "runtime-state.json"), `${JSON.stringify(legacyState, null, 2)}\n`, "utf8");

  const migratedRuntime = createRuntime();
  const migrated = await migratedRuntime.snapshot();
  assert.equal(migrated.task.selectedSessionId, null);
  assert.equal(migrated.task.lastInterruptionKey, null);
  assert.deepEqual(migrated.team.agentCount, {
    value: null,
    status: "unavailable",
    source: null,
    observedAt: null
  });
  assert.equal(migrated.host.openSessionIds.status, "unavailable");
  assert.equal(migrated.host.clientStatus.status, "unavailable");
  assert.equal(migrated.handoff.replyStatus.status, "unavailable");
  assert.equal(migrated.controls.puaModule.value, "core");
  assert.equal(migrated.controls.puaModule.status, "local-only");
  const persistedState = JSON.parse(await readFile(path.join(dataDir, "runtime-state.json"), "utf8"));
  assert.equal(persistedState.team.agentCount.status, "unavailable");
  assert.equal(persistedState.host.openSessionIds.status, "unavailable");
  assert.equal(persistedState.host.clientStatus.status, "unavailable");
  assert.equal(persistedState.handoff.replyStatus.status, "unavailable");
  assert.equal(persistedState.controls.puaModule.value, "core");

  const currentHostShape = {
    connection: true,
    sessionId: null,
    openSessionIds: [],
    clientStatus: null,
    generation: null,
    taskStatus: null,
    model: null,
    reasoning: null,
    permissions: null,
    agentCount: null,
    metrics: { rounds: null, steps: null, tokensPerSecond: null, tokenUsage: null, cacheHitRate: null, contextUsage: null }
  };
  const unavailableCount = await migratedRuntime.recordHostObservation(currentHostShape, { source: "test-agent-count" });
  assert.equal(unavailableCount.team.agentCount.value, null);
  assert.equal(unavailableCount.team.agentCount.status, "unavailable");
  assert.equal(unavailableCount.team.agentCount.source, null);

  const observedCount = await migratedRuntime.recordHostObservation({ ...currentHostShape, agentCount: 139 }, { source: "test-agent-count" });
  assert.equal(observedCount.team.agentCount.value, 139);
  assert.equal(observedCount.team.agentCount.status, "observed");
  assert.equal(observedCount.team.agentCount.source, "test-agent-count");
});
