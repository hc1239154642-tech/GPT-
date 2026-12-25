import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { createCdpEvaluationError, safeErrorSummary, sanitizedErrorCode } from "./cdp-error-diagnostics.mjs";
import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import path from "node:path";
import os from "node:os";
import { AssistantRuntime } from "./runtime.mjs";
import { createCodexAppServerClient, shouldAttemptAppServerConnection } from "./codex-app-server.mjs";
import { isFeatureEnabled } from "./feature-gates.mjs";
import { readProviderManagerState, saveProviderProfile, activateProviderProfile, probeProviderModels } from "./codex-provider-manager.mjs";
import { createCodexTeamOrchestrator } from "./codex-team-orchestrator.mjs";
import { createCdpHandoffAdapter } from "./cdp-handoff-adapter.mjs";
import { createCdpRetryAdapter } from "./cdp-retry-adapter.mjs";
import { createCommandFeedbackExpression } from "./command-feedback.mjs";
import { filterLoopbackRendererTargets, isAllowedRendererWebSocket } from "./cdp-endpoint.mjs";
import { createHostSnapshot, extractSessionId, findVisibleObservedSession, isSupportedClientTarget, readHostStatusSnapshot, readOnlyPageExpression, resolveAppServerThreadId, visibleObservedSessionIds } from "./host-adapter.mjs";
import { installToolbar } from "./injector.mjs";
import { FEATURE_REGISTRY } from "./feature-gates.mjs";
import { buildPuaPrompt } from "./pua-engine.mjs";
import { createCodexLocalTelemetry } from "./codex-local-telemetry.mjs";
import { createCdpTeamDispatchAdapter, dispatchToCurrentSession } from "./cdp-team-dispatch-adapter.mjs";
import { buildSharedSessionTeamPrompt, buildTeamRolePrompt } from "./team-dispatch-prompts.mjs";
import { dispatchIndependentTeamRoles, sharedBriefingRoleOutcome } from "./team-dispatch-workflow.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.GCA_CDP_PORT || 9222);
const LOOP_MS = 1800;
const OBSERVATION_INTERVAL_MS = 10000;
const ACTION_QUEUE_LIMIT = 100;
const ACTION_ID_LIMIT = 500;
const ACTION_TIMEOUT_MS = 9000;
const HEALTH_PATH = path.join(
  process.env.GCA_DATA_DIR || path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "GPTClientAssistant", "data"),
  "health.json"
);
const ACTIONS = JSON.parse(await readFile(path.join(HERE, "actions.json"), "utf8"));

const stateExpression = (state) => `(${installToolbar.toString()})(${JSON.stringify(ACTIONS)},${JSON.stringify(state)},${buildPuaPrompt.toString()},${JSON.stringify(FEATURE_REGISTRY)})`;
const readOnlyExpression = readOnlyPageExpression();
const queueExpression = `(() => {
  if (!Array.isArray(window.__gcaCommandQueue)) return [];
  const items = window.__gcaCommandQueue.splice(0, ${ACTION_QUEUE_LIMIT});
  return items;
})()`;

let stopped = false;
let lastObservationAt = 0;
let lastHealthHash = "";
let lastHealthWriteAt = 0;
let lastErrorCode = null;
let lastTickErrorPhase = null;
let lastTickErrorSummary = null;
let tickHasRecoverableError = false;
let lastInjectionStatus = "unavailable";
let cdpConnected = false;
let supportedTargetCount = 0;
let activeTarget = null;
let knownSessionIds = [];
let observedTargetBySessionId = new Map();
let lastReplyObservationAt = 0;
let currentTickPhase = "startup";
let runtime;
const isTaskActive = async (expectedTaskId) => {
  const state = await runtime.snapshot();
  return typeof expectedTaskId === "string"
    && state.task.taskId === expectedTaskId
    && state.task.status === "running"
    && state.task.remainingMs > 0;
};
const handoffAdapter = createCdpHandoffAdapter({
  getActiveTarget: () => activeTarget,
  getTargetForSession: (sessionId) => observedTargetBySessionId.get(sessionId) || null,
  getKnownSessionIds: () => knownSessionIds,
  readState: () => runtime.snapshot(),
  evaluateTarget,
  wait,
  isTaskActive
});
const retryAdapter = createCdpRetryAdapter({
  getActiveTarget: () => activeTarget,
  evaluateTarget,
  wait,
  isTaskActive
});
const teamDispatchAdapter = createCdpTeamDispatchAdapter({
  getActiveTarget: () => activeTarget,
  evaluateTarget,
  getKnownSessionIds: () => knownSessionIds,
  wait
});
runtime = new AssistantRuntime({ handoffAdapter, retryAdapter });
await runtime.initialize();
const localTelemetry = createCodexLocalTelemetry();
const appServerClient = createCodexAppServerClient();
let lastAppServerConnectAttemptAt = 0;
let lastAppServerSnapshotAt = 0;
let lastAppServerFailure = null;
let featuresWereEnabled = true;
appServerClient.on("disconnected", (event) => {
  runtime.recordAppServerSnapshot({
    connection: "disconnected",
    commandSource: appServerClient.health().commandSource || null,
    errors: { connection: event?.code === 0 ? "PROCESS_EXITED" : "PROCESS_DISCONNECTED" }
  }).catch(() => {});
});
appServerClient.on("connectionError", () => {
  runtime.recordAppServerSnapshot({ connection: "disconnected", commandSource: appServerClient.health().commandSource || null, errors: { connection: "CONNECTION_ERROR" } }).catch(() => {});
});
const teamOrchestrator = createCodexTeamOrchestrator({
  appServer: appServerClient,
  onRoleStarted: async ({ batchId, roleId, run }) => {
    await runtime.finishTeamRoleDispatch({
      roleId, dispatchId: `${batchId}:${roleId}`, taskId: batchId, status: "delivered",
      sessionId: run.sessionId || run.threadId, threadId: run.threadId, turnId: run.turnId,
      executionStatus: "running", source: "codex-app-server",
      evidence: `App Server 已创建独立线程 ${run.threadId}，并接受轮次 ${run.turnId}；此回执证明任务已启动，不代表已完成。`
    });
  },
  onRoleCompleted: async ({ batchId, roleId, run, result, resultFile }) => {
    await runtime.updateTeamRoleExecution({
      roleId, dispatchId: `${batchId}:${roleId}`, taskId: batchId, executionStatus: "completed",
      threadId: run.threadId, turnId: run.turnId, resultFile,
      resultSummary: result.resultText || "宿主已返回 turn/completed；未观察到最终 agentMessage。"
    });
  },
  onRoleUnverified: async ({ batchId, roleId, run, error, errorObject }) => {
    if (run) {
      await runtime.updateTeamRoleExecution({
        roleId, dispatchId: `${batchId}:${roleId}`, taskId: batchId, executionStatus: "unverified",
        threadId: run.threadId, turnId: run.turnId, error
      });
      return;
    }
    const threadId = errorObject?.threadId || null;
    await runtime.finishTeamRoleDispatch({
      roleId, dispatchId: `${batchId}:${roleId}`, taskId: batchId, status: "unverified",
      sessionId: null, threadId, turnId: errorObject?.turnId || null, executionStatus: "unverified",
      source: "codex-app-server", evidence: threadId
        ? `已创建线程 ${threadId}，但轮次启动或完成回执未核验：${error}`
        : `请求结果不明确，无法确认宿主是否创建线程：${error}`,
      definitelyNotCreated: false
    });
  },
  onRoleFailed: async ({ batchId, roleId, run, error, errorObject }) => {
    if (run) {
      await runtime.updateTeamRoleExecution({
        roleId, dispatchId: `${batchId}:${roleId}`, taskId: batchId, executionStatus: "failed",
        threadId: run.threadId, turnId: run.turnId, error
      });
      return;
    }
    const threadCreated = errorObject?.threadCreated === true;
    await runtime.finishTeamRoleDispatch({
      roleId, dispatchId: `${batchId}:${roleId}`, taskId: batchId,
      status: threadCreated ? "unverified" : "failed",
      sessionId: threadCreated ? (errorObject.sessionId || errorObject.threadId) : null,
      threadId: errorObject?.threadId || null, executionStatus: "failed",
      source: "codex-app-server", evidence: threadCreated
        ? `已创建线程 ${errorObject.threadId}，但 turn/start 未获确认：${error}`
        : `未能创建角色线程，启动请求失败：${error}`,
      definitelyNotCreated: !threadCreated
    });
  },
  onRoleBlocked: async ({ batchId, roleId, reason }) => {
    await runtime.finishTeamRoleDispatch({
      roleId, dispatchId: `${batchId}:${roleId}`, taskId: batchId, status: "failed",
      executionStatus: "blocked", source: "codex-app-server-team-gate",
      evidence: reason, definitelyNotCreated: true
    });
  },
  onBatchCompleted: async (batch) => {
    await runtime.dispatch({ type: "team.record", event: `app-server-batch-${batch.status}`, detail: {
      batchId: batch.batchId, roles: batch.roles, roleResults: batch.roleResults, error: batch.error,
      batchDirectory: batch.batchDirectory, checkpointPath: batch.checkpointPath,
      status: batch.status, createdAt: batch.createdAt, completedAt: batch.completedAt,
      summary: Object.entries(batch.roleResults || {}).map(([roleId, result]) => `${roleId}: ${result.status}`).join("；")
    } });
  }
});
let lastLocalTelemetrySignature = null;
const processedCommandIds = new Set();

const log = (...parts) => console.error("[gpt-client-assistant-toolbar]", ...parts);

async function getTargets() {
  const response = await fetch(`http://127.0.0.1:${PORT}/json/list`, { signal: AbortSignal.timeout(2000) });
  if (!response.ok) throw new Error(`CDP endpoint returned HTTP ${response.status}`);
  const targets = await response.json();
  return Array.isArray(targets) ? targets : [];
}

function evaluateTarget(target, expression, userGesture = false, signal = null) {
  if (!isAllowedRendererWebSocket(target?.webSocketDebuggerUrl, PORT)) {
    return Promise.reject(new Error("Renderer CDP WebSocket must use the configured IPv4 loopback endpoint"));
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const socket = new WebSocket(target.webSocketDebuggerUrl);
    const timer = setTimeout(() => finish(new Error("CDP evaluation timed out")), ACTION_TIMEOUT_MS);

    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      try { socket.close(); } catch {}
      if (error) reject(error); else resolve(value);
    };
    const onAbort = () => finish(new Error("CDP evaluation aborted"));
    if (signal?.aborted) return finish(new Error("CDP evaluation aborted"));
    signal?.addEventListener("abort", onAbort, { once: true });

    socket.addEventListener("open", () => {
      socket.send(JSON.stringify({
        id: 1,
        method: "Runtime.evaluate",
        params: { expression, returnByValue: true, awaitPromise: true, userGesture }
      }));
    }, { once: true });

    socket.addEventListener("message", (event) => {
      let message;
      try { message = JSON.parse(event.data); } catch { return; }
      if (message.id !== 1) return;
      if (message.error) return finish(new Error(message.error.message || "CDP error"));
      if (message.result?.exceptionDetails) {
        return finish(createCdpEvaluationError(message.result.exceptionDetails));
      }
      finish(null, message.result?.result?.value ?? null);
    });
    socket.addEventListener("error", () => finish(new Error("Unable to connect to renderer CDP WebSocket")), { once: true });
    socket.addEventListener("close", () => {
      if (!settled) finish(new Error("Renderer CDP WebSocket closed before response"));
    }, { once: true });
  });
}

function safeTargetLabel(target) {
  if (typeof target?.url !== "string") return "unknown-target";
  if (target.url.startsWith("app://-/")) return "app://-";
  try {
    return new URL(target.url).origin;
  } catch {
    return "unknown-target";
  }
}

async function writeHealth() {
  const now = Date.now();
  const health = {
    agentRunning: !stopped,
    cdpConnected,
    supportedTargetCount,
    lastInjectionStatus,
    lastErrorCode,
    appServerConnected: appServerClient.health().connected,
    appServerCommandSource: appServerClient.health().commandSource || null,
    appServerVersion: appServerClient.health().version,
    appServerLastEventAt: appServerClient.health().lastEventAt,
    appServerLastError: appServerClient.health().lastError || null,
    appServerError: lastAppServerFailure,
    lastTickErrorPhase,
    lastTickErrorSummary,
    checkedAt: new Date().toISOString()
  };
  const digest = createHash("sha256").update(JSON.stringify({
    agentRunning: health.agentRunning,
    cdpConnected: health.cdpConnected,
    supportedTargetCount: health.supportedTargetCount,
    lastInjectionStatus: health.lastInjectionStatus,
    lastErrorCode: health.lastErrorCode,
    appServerConnected: health.appServerConnected,
    appServerCommandSource: health.appServerCommandSource,
    appServerVersion: health.appServerVersion,
    appServerLastEventAt: health.appServerLastEventAt,
    appServerLastError: health.appServerLastError,
    appServerError: health.appServerError,
    lastTickErrorPhase: health.lastTickErrorPhase,
    lastTickErrorSummary: health.lastTickErrorSummary
  })).digest("hex");
  if (digest === lastHealthHash && now - lastHealthWriteAt < 5000) return;
  lastHealthHash = digest;
  await mkdir(path.dirname(HEALTH_PATH), { recursive: true });
  const temporary = `${HEALTH_PATH}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(health, null, 2)}\n`, { encoding: "utf8", mode: 0o600, flag: "wx" });
    await rename(temporary, HEALTH_PATH);
    lastHealthWriteAt = now;
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}

function buildInjectionExpression(state) {
  return stateExpression(state);
}

async function injectAndRead(target, state) {
  let injected;
  try {
    injected = await evaluateTarget(target, buildInjectionExpression(state));
  } catch (error) {
    const failure = new Error(error instanceof Error ? error.message : String(error || "Renderer injection failed"));
    failure.name = error?.name || "Error";
    failure.code = error?.code;
    failure.gcaPhase = "renderer-toolbar-inject";
    throw failure;
  }
  let pageObservation;
  try {
    pageObservation = await evaluateTarget(target, readOnlyExpression);
  } catch (error) {
    const failure = new Error(error instanceof Error ? error.message : String(error || "Renderer observation failed"));
    failure.name = error?.name || "Error";
    failure.code = error?.code;
    failure.gcaPhase = "renderer-read-only-observation";
    throw failure;
  }
  return { target, injected, pageObservation };
}

function normalizeCommand(command) {
  if (!command || typeof command !== "object" || typeof command.type !== "string") return null;
  const commandId = typeof command.commandId === "string" ? command.commandId : null;
  if (commandId && processedCommandIds.has(commandId)) return null;
  if (commandId) {
    processedCommandIds.add(commandId);
    while (processedCommandIds.size > ACTION_ID_LIMIT) processedCommandIds.delete(processedCommandIds.values().next().value);
  }
  return command;
}

async function publishCommandResult(target, command, succeeded, errorCode = null) {
  if (!target || typeof command.commandId !== "string") return;
  const feedback = succeeded
    ? "操作已保存。宿主状态仍按实际读取结果显示。"
    : `操作未执行，错误代码 ${errorCode || "RUNTIME_ERROR"}。可从状态或诊断面板查看当前数据。`;
  const expression = createCommandFeedbackExpression(feedback);
  await evaluateTarget(target, expression).catch(() => {});
}

async function refreshAppServerSnapshot({ force = false, target = activeTarget } = {}) {
  const now = Date.now();
  if (!appServerClient.health().connected) {
    if (!shouldAttemptAppServerConnection({ force, lastAttemptAt: lastAppServerConnectAttemptAt, now })) return null;
    lastAppServerConnectAttemptAt = now;
    try {
      await appServerClient.connect();
      lastAppServerFailure = null;
    } catch (error) {
      lastAppServerFailure = safeErrorSummary(error);
      const providerConfig = await readProviderManagerState().catch(() => null);
      await runtime.recordAppServerSnapshot({
        connection: "disconnected", commandSource: appServerClient.health().commandSource || null, version: null, account: null, rateLimits: null,
        usage: null, threads: [], loadedThreadIds: [], selectedThread: null, providerConfig,
        lastEventAt: null, observedAt: new Date().toISOString(),
        errors: { connection: sanitizedErrorCode(error) }
      }).catch(() => {});
      return null;
    }
  }
  if (!appServerClient.health().connected) return null;
  if (!force && now - lastAppServerSnapshotAt < 15000) return null;
  lastAppServerSnapshotAt = now;
  try {
    const currentRuntimeState = await runtime.snapshot();
    const selectedThreadId = resolveAppServerThreadId(target?.url || "", currentRuntimeState.host);
    const snapshot = await appServerClient.readSnapshot({ selectedThreadId });
    snapshot.providerConfig = await readProviderManagerState().catch(() => null);
    await runtime.recordAppServerSnapshot(snapshot);
    lastAppServerFailure = null;
    return snapshot;
  } catch (error) {
    lastAppServerFailure = safeErrorSummary(error);
    log("Codex App Server 状态快照读取失败。", sanitizedErrorCode(error), lastAppServerFailure);
    return null;
  }
}

async function readHostStatus(target, command) {
  if (!target || !isSupportedClientTarget(target)) {
    throw new Error("No supported Codex page is available for a host status read");
  }
  // Status reads are strictly read-only. First persist the fresh page/session
  // identity, then query App Server so its thread list can be correlated safely.
  const hostSnapshot = await readHostStatusSnapshot({
    target,
    readPage: (currentTarget) => evaluateTarget(currentTarget, readOnlyExpression),
    recordObservation: (snapshot, options) => runtime.recordHostObservation(snapshot, options),
    refreshAppServer: (options) => refreshAppServerSnapshot(options),
    openSessionIds: knownSessionIds
  });
  const refreshedState = await runtime.snapshot();
  await evaluateTarget(target, buildInjectionExpression(refreshedState)).catch(() => null);
  await publishCommandResult(target, command, true);
  return hostSnapshot;
}

async function dispatchTeamCommand(command) {
  const state = await runtime.snapshot();
  if (state.team?.enabled?.value !== true) throw new Error("请先启用团队协作");
  if (!appServerClient.health().connected) {
    await refreshAppServerSnapshot({ force: true });
  }
  if (!appServerClient.health().connected) {
    if (appServerClient.health().commandSource === "CLI_NOT_FOUND") {
      throw new Error("未检测到 Codex CLI，团队独立线程功能暂不可用；CDP 页面工具栏和本地功能不受影响。请安装并登录 Codex CLI，或在本地配置 GCA_CODEX_COMMAND / CODEX_CLI_PATH。");
    }
    throw new Error("Codex App Server 未连接；请检查 Codex CLI 安装、登录状态及 app-server 启动情况。");
  }
  const roleIds = Array.isArray(command.roleIds) ? [...new Set(command.roleIds.filter((roleId) => typeof roleId === "string"))] : [];
  const enabledRoles = state.team.roles.filter((role) => role.enabled?.value === true && roleIds.includes(role.id));
  if (!enabledRoles.length) throw new Error("请先启用至少一个团队角色");
  const dynamicReport = state.task.dynamicReport || null;
  const reportSignature = createHash("sha256").update(JSON.stringify(dynamicReport)).digest("hex");
  const objective = typeof command.objective === "string" ? command.objective.trim() : "";
  if (objective.length < 8 || objective.length > 4000) throw new Error("请填写 8 到 4000 字的团队统一任务目标");
  const outputDirectory = typeof command.outputDirectory === "string" ? command.outputDirectory.trim() : "";
  if (!outputDirectory || outputDirectory.length > 1000 || !path.isAbsolute(outputDirectory)) throw new Error("请填写绝对路径的团队统一输出目录");
  const workingDirectory = typeof command.workingDirectory === "string" ? command.workingDirectory.trim() : "";
  if (enabledRoles.some((role) => role.id === "implementer") && (!workingDirectory || !path.isAbsolute(workingDirectory))) {
    throw new Error("启用实施角色时，必须填写绝对路径的项目工作目录");
  }
  const resolvedWorkingDirectory = workingDirectory || outputDirectory;
  const [workingInfo] = await Promise.all([stat(resolvedWorkingDirectory)]);
  if (!workingInfo.isDirectory()) throw new Error("项目工作目录不是有效文件夹");
  const batchId = `team-${randomUUID()}`;
  const materialsAndPaths = Array.isArray(command.materialsAndPaths)
    ? command.materialsAndPaths.filter((item) => typeof item === "string").slice(0, 80)
    : String(command.materialsAndPaths || "").split(/\r?\n/).map((item) => item.trim()).filter(Boolean).slice(0, 80);
  await runtime.claimTeamDispatchBatch({
    batchId,
    mode: "app-server",
    roleIds: enabledRoles.map((role) => role.id),
    objective,
    outputDirectory,
    reportSignature,
    sourceSessionId: null,
    markers: {}
  });
  let batch;
  try {
    batch = await teamOrchestrator.startBatch({
      batchId,
      roles: enabledRoles.map((role) => role.id),
      objective,
      outputDirectory,
      workingDirectory: resolvedWorkingDirectory,
      materialsAndPaths,
      dynamicReport
    });
  } catch (error) {
    for (const role of enabledRoles) {
      await runtime.finishTeamRoleDispatch({
        roleId: role.id, dispatchId: `${batchId}:${role.id}`, taskId: batchId, status: "failed",
        executionStatus: "failed", source: "codex-app-server", evidence: `团队批次启动前置检查失败：${safeErrorSummary(error)}`,
        definitelyNotCreated: true
      }).catch(() => {});
    }
    throw error;
  }
  await runtime.dispatch({ type: "team.record", event: "app-server-team-batch-created", detail: {
    batchId, mode: "app-server", roles: enabledRoles.map((role) => role.id),
    workingDirectory: resolvedWorkingDirectory, batchDirectory: batch.batchDirectory,
    checkpointPath: batch.checkpointPath, status: batch.status, createdAt: batch.createdAt
  } });
  if (["failed", "unverified"].includes(batch.status)) {
    throw new Error(batch.status === "unverified"
      ? "团队批次已记录，但首阶段启动回执无法核验；请先检查 Codex 线程列表与角色记录，不要直接重复派发。"
      : "团队批次已记录，但首阶段没有角色成功启动；请查看各角色失败回执，不要直接重复派发。");
  }
  return { batchId, mode: "app-server", status: batch.status, roles: batch.roles, batchDirectory: batch.batchDirectory };
}

async function verifyLatestTeamBatch() {
  const state = await runtime.snapshot();
  const records = Array.isArray(state.team?.records) ? state.team.records : [];
  const latest = [...records].reverse().find((record) =>
    typeof record?.detail?.batchDirectory === "string" && record.detail.batchDirectory
  );
  if (!latest) throw new Error("TEAM_BATCH_CHECKPOINT_NOT_FOUND: 没有可核验的团队批次记录");
  if (!appServerClient.health().connected) await appServerClient.connect();
  const verified = await teamOrchestrator.verifyBatchCheckpoint(latest.detail.batchDirectory);
  const roleSummary = Object.entries(verified.roleResults || {})
    .map(([roleId, result]) => `${roleId}: ${result.status}`)
    .join("；") || "暂无角色轮次";
  const summary = `宿主核验结果：${roleSummary}。 ${verified.recoveryGuidance || ""}`.trim();
  await runtime.dispatch({
    type: "team.record",
    event: "app-server-batch-verified",
    detail: {
      batchId: verified.batchId || latest.detail.batchId || null,
      batchDirectory: latest.detail.batchDirectory,
      checkpointPath: verified.checkpointPath || latest.detail.checkpointPath || null,
      status: verified.status,
      roleResults: verified.roleResults,
      verifiedAt: verified.verifiedAt,
      recoveryRequired: verified.recoveryRequired,
      summary
    }
  });
  return verified;
}

function actionForCommand(command) {
  switch (command.type) {
    case "monitor.start": return { type: "monitor.start" };
    case "monitor.pause": return { type: "monitor.pause" };
    case "task.set-objective": return { type: "task.set-objective", objective: String(command.objective || "").slice(0, 8000) };
    case "task.start": return {
      type: "task.start",
      objective: String(command.objective || "").slice(0, 4000),
      selectedSessionId: String(command.selectedSessionId || ""),
      ...(typeof command.acknowledgeUnresolvedOperations === "boolean"
        ? { acknowledgeUnresolvedOperations: command.acknowledgeUnresolvedOperations }
        : {}),
      ...(typeof command.reviewEvidence === "string" ? { reviewEvidence: command.reviewEvidence.slice(0, 1000) } : {})
    };
    case "task.select-session": return { type: "task.select-session", selectedSessionId: String(command.selectedSessionId || "") };
    case "task.set-progress":
      return {
        type: "task.set-progress",
        completedItems: command.completedItems,
        pendingItems: command.pendingItems,
        evidence: String(command.evidence || "").slice(0, 1000),
        source: "user-provided-progress"
      };
    case "task.set-valid-report":
      return {
        type: "task.set-valid-report",
        content: String(command.content || "").slice(0, 12000),
        evidence: String(command.evidence || "").slice(0, 1000),
        source: "user-provided-report"
      };
    case "task.complete": return { type: "task.complete", confirmedBy: command.confirmedBy };
    case "team.set-enabled": return { type: "team.set-enabled", enabled: command.enabled };
    case "team.save": return { type: "team.save", roles: command.roles };
    case "controls.set-pua": return { type: "controls.set-pua", enabled: command.enabled };
    case "controls.set-pua-module": return { type: "controls.set-pua-module", module: command.module };
    case "controls.set-complexity": return { type: "controls.set-complexity", value: command.complexity };
    case "retry.record":
      if (command.outcome === "invalid") {
        return { type: "retry.record", validProgress: false, evidence: String(command.evidence || ""), source: "toolbar-user-evidence", ...(command.attemptId ? { attemptId: command.attemptId } : {}) };
      }
      if (command.outcome === "progress") {
        return { type: "retry.record", validProgress: true, evidence: String(command.evidence || ""), source: "toolbar-user-evidence", ...(command.attemptId ? { attemptId: command.attemptId } : {}) };
      }
      return null;
    case "handoff.generate": return { type: "handoff.generate" };
    case "handoff.retry": return { type: "handoff.retry" };
    case "retry.submit": return { type: "retry.submit" };
    default: return null;
  }
}

function wait(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function applyCommand(rawCommand, target) {
  const command = normalizeCommand(rawCommand);
  if (!command) return;
  if (command.type.startsWith("provider.")) {
    try {
      const state = await readProviderManagerState();
      let result = null;
      if (command.type === "provider.save") {
        result = await saveProviderProfile(command.profile || {});
      } else if (command.type === "provider.save-current") {
        const active = state.profiles.find(item => item.active);
        if (!active) throw new Error("ACTIVE_PROVIDER_NOT_FOUND");
        result = await saveProviderProfile(active);
      } else if (command.type === "provider.activate") {
        result = await activateProviderProfile(String(command.providerId || ""));
      } else if (command.type === "provider.models") {
        const active = state.profiles.find(item => item.active);
        if (!active) throw new Error("ACTIVE_PROVIDER_NOT_FOUND");
        result = await probeProviderModels({ profile: active });
      } else throw new Error("UNKNOWN_PROVIDER_COMMAND");
      const refreshed = await readProviderManagerState();
      await runtime.recordProviderConfig({ ...refreshed, modelDiscovery: command.type === "provider.models" ? result : null });
      await publishCommandResult(target, command, true);
    } catch (error) {
      const code = sanitizedErrorCode(error); lastErrorCode = code;
      log("Provider 配置操作未完成。", code);
      await publishCommandResult(target, command, false, code);
    }
    return;
  }
  if (command.type === "host.read-status") {
    try {
      await readHostStatus(target, command);
    } catch (error) {
      const errorCode = sanitizedErrorCode(error);
      lastErrorCode = errorCode;
      log("宿主状态读取未完成。", errorCode);
      await publishCommandResult(target, command, false, errorCode);
    }
    return;
  }
  if (command.type === "team.dispatch") {
    try {
      const featureState = await runtime.snapshot();
      if (!isFeatureEnabled(featureState, command.type)) throw new Error("The team feature is disabled in local settings");
      await dispatchTeamCommand(command);
      await publishCommandResult(target, command, true);
    } catch (error) {
      const errorCode = sanitizedErrorCode(error);
      lastErrorCode = errorCode;
      log("团队角色派发未完成。", errorCode, safeErrorSummary(error));
      await publishCommandResult(target, command, false, errorCode);
    }
    return;
  }
  if (command.type === "team.batch.verify") {
    try {
      const featureState = await runtime.snapshot();
      if (!isFeatureEnabled(featureState, command.type)) throw new Error("The team feature is disabled in local settings");
      await verifyLatestTeamBatch();
      await publishCommandResult(target, command, true);
    } catch (error) {
      const errorCode = sanitizedErrorCode(error);
      lastErrorCode = errorCode;
      log("团队批次核验未完成。", errorCode, safeErrorSummary(error));
      await publishCommandResult(target, command, false, errorCode);
    }
    return;
  }
  const featureState = await runtime.snapshot();
  if (!isFeatureEnabled(featureState, command.type)) {
    const errorCode = "FEATURE_DISABLED";
    lastErrorCode = errorCode;
    await publishCommandResult(target, command, false, errorCode);
    return;
  }
  const action = actionForCommand(command);
  if (!action) {
    log("忽略无法识别的本地控制请求。", command.type);
    return;
  }

  try {
    const result = await runtime.dispatch(action);
    await publishCommandResult(target, command, true);
    if (command.type === "handoff.generate" && result.handoff?.report?.status === "ready") {
      await runtime.attemptHandoff();
    }
  } catch (error) {
    log("本地控制请求未执行。", command.type, sanitizedErrorCode(error));
    lastErrorCode = sanitizedErrorCode(error);
    await publishCommandResult(target, command, false, lastErrorCode);
  }
}

async function attemptAutomaticHandoff(target, state) {
  if (!target || !["report-ready", "attempt-unavailable", "created-undelivered"].includes(state.handoff?.status)
      || state.handoff?.report?.status !== "ready") return;
  const result = await runtime.attemptHandoff();
  if (result.handoff?.status === "delivered") log("客户端已核验新会话 ID 和交接报告用户消息回执。");
  else if (["failed", "creation-unverified", "attempt-unavailable"].includes(result.handoff?.status)) {
    log("交接状态没有达到新会话与报告交付的双重核验。", result.handoff.status);
  }
}

async function attemptAutomaticRetry(target, state) {
  const execution = state.task?.retryExecution;
  if (!target || execution?.status !== "attempt-unavailable") return;
  if (state.task?.consecutiveInvalidRetries < 1 || state.task?.consecutiveInvalidRetries >= 3) return;
  const result = await runtime.attemptRetry();
  if (result.task.retryExecution.status === "submitted") log("客户端已回读重试消息的用户消息回执。", result.task.retryExecution.retryNumber);
  else if (["failed", "submission-unverified", "stopped"].includes(result.task.retryExecution.status)) {
    log("重试消息未获得可继续自动提交的确定状态。", result.task.retryExecution.status);
  }
}

function hasVisibleSendControl(pageObservation) {
  return Array.isArray(pageObservation?.controls) && pageObservation.controls.some((control) => {
    const label = `${control.label || ""} ${control.title || ""} ${control.testId || ""} ${control.text || ""}`.toLowerCase();
    return !control.disabled && /^(send|发送|提交)(\b|\s|$)/.test(label.trim());
  });
}

async function attemptDetectedInterruption(target, previousState, observedState, selectedSession, hostSnapshot) {
  if (!target || !selectedSession || !previousState?.task || !observedState?.task) return observedState;
  if (previousState.task.status !== "running"
      || observedState.task.status !== "running"
      || previousState.task.taskId !== observedState.task.taskId
      || previousState.task.selectedSessionId !== observedState.task.selectedSessionId
      || previousState.host?.generation?.value !== "running"
      || observedState.host?.generation?.value !== "idle") return observedState;

  const sessionId = observedState.task.selectedSessionId;
  const pageObservation = selectedSession.pageObservation;
  const preflight = {
    targetVisible: pageObservation?.visible === true,
    sessionMatches: extractSessionId(target.url) === sessionId,
    taskActive: observedState.task.status === "running" && observedState.task.remainingMs > 0,
    generationStopped: hostSnapshot?.generation === "idle",
    composerEmpty: pageObservation?.composerEmpty === true,
    sendAvailable: hasVisibleSendControl(pageObservation)
  };
  const interruption = await runtime.recordDetectedInterruption({
    taskId: observedState.task.taskId,
    sessionId,
    source: "loopback-cdp-ui-observation",
    evidence: "计划巡检观察到选定会话仍可见，任务仍在运行，但生成已停止。已核验当前页面路由、输入框为空和官方发送控件可用。",
    previousGeneration: previousState.host.generation.value,
    generation: hostSnapshot.generation,
    observedAt: new Date().toISOString(),
    preflight
  });
  if (interruption.task?.retryCount > previousState.task.retryCount
      && interruption.handoff?.report?.status !== "ready") {
    const result = await runtime.attemptRetry();
    if (result.task.retryExecution.status === "submitted") {
      log("计划巡检检测到会话中断，已在原会话提交继续命令并核验用户消息回执。", result.task.retryExecution.retryNumber);
    } else if (["failed", "submission-unverified", "stopped"].includes(result.task.retryExecution.status)) {
      log("计划巡检触发的继续命令未获得可重复提交的确定状态。", result.task.retryExecution.status);
    }
    return result;
  }
  return interruption;
}

async function tick() {
  tickHasRecoverableError = false;
  const featureState = await runtime.snapshot();
  const featuresEnabled = featureState.controls?.featuresEnabled?.value !== false
    && featureState.controls?.featuresEnabled !== false;
  if (featuresEnabled) {
    featuresWereEnabled = true;
    currentTickPhase = "local-telemetry";
    try {
      const selectedTelemetryThreadId = featureState.host?.sessionId?.value
        || featureState.task?.selectedSessionId
        || null;
      const telemetrySnapshot = await localTelemetry.snapshot({ selectedThreadId: selectedTelemetryThreadId });
      const telemetrySignature = JSON.stringify({
        threadId: telemetrySnapshot.threadId,
        confidence: telemetrySnapshot.confidence,
        source: telemetrySnapshot.source,
        detail: telemetrySnapshot.detail,
        metrics: telemetrySnapshot.metrics
      });
      if (telemetrySignature !== lastLocalTelemetrySignature) {
        await runtime.recordLocalTelemetry(telemetrySnapshot);
        lastLocalTelemetrySignature = telemetrySignature;
      }
    } catch (error) {
      log("本机只读遥测采集不可用。", "phase=local-telemetry", sanitizedErrorCode(error), safeErrorSummary(error));
    }
    currentTickPhase = "codex-app-server-observation";
    try {
      await refreshAppServerSnapshot();
    } catch (error) {
      lastAppServerFailure = safeErrorSummary(error);
      log("Codex App Server 状态采集异常。", sanitizedErrorCode(error));
    }
  } else {
    currentTickPhase = "features-disabled-cleanup";
    if (featuresWereEnabled) {
      localTelemetry.close();
      lastLocalTelemetrySignature = null;
      await appServerClient.stop().catch(() => {});
      await runtime.recordLocalTelemetry({
        threadId: null,
        confidence: null,
        source: "local-feature-disabled",
        detail: "本地功能总开关关闭，已停止遥测采集。",
        metrics: { rounds: null, steps: null, tokensPerSecond: null, tokenUsage: null, cacheHitRate: null, contextUsage: null }
      }).catch(() => {});
      await runtime.recordAppServerSnapshot({ connection: "disconnected", errors: { connection: "FEATURES_DISABLED" } }).catch(() => {});
      lastAppServerConnectAttemptAt = 0;
      lastAppServerSnapshotAt = 0;
    }
    featuresWereEnabled = false;
  }
  let targets;
  currentTickPhase = "cdp-target-enumeration";
  try {
    targets = await getTargets();
    cdpConnected = true;
    lastErrorCode = null;
  } catch (error) {
    cdpConnected = false;
    supportedTargetCount = 0;
    activeTarget = null;
    lastErrorCode = sanitizedErrorCode(error);
    log("CDP 目标读取失败。", "phase=cdp-target-enumeration", lastErrorCode, safeErrorSummary(error));
    if (featuresEnabled && Date.now() - lastObservationAt >= OBSERVATION_INTERVAL_MS) {
      const state = await runtime.snapshot();
      const inspectionDue = state.task.status === "running" && Date.now() >= Date.parse(state.task.nextInspectionAt || "");
      await runtime.recordHostObservation({ connection: null, sessionId: null, openSessionIds: null, error: "CDP endpoint unavailable" }, {
        source: "loopback-cdp",
        inspection: inspectionDue
      }).catch((recordError) => log("无法记录宿主巡检结果。", sanitizedErrorCode(recordError)));
      lastObservationAt = Date.now();
    }
    lastInjectionStatus = "unavailable";
    return;
  }

  const eligibleTargets = filterLoopbackRendererTargets(targets, PORT).filter(isSupportedClientTarget);
  supportedTargetCount = eligibleTargets.length;
  knownSessionIds = [];
  lastInjectionStatus = "unavailable";
  const currentState = await runtime.snapshot();
  const observedTargets = [];
  let injectionFailed = false;

  for (const target of eligibleTargets) {
    let targetPhase = "renderer-inject-and-read";
    try {
      const item = await injectAndRead(target, currentState);
      observedTargets.push(item);
      if (item.injected?.installed) lastInjectionStatus = "installed";
      else lastInjectionStatus = item.injected?.reason || "unavailable";
    } catch (error) {
      const failurePhase = typeof error?.gcaPhase === "string" ? error.gcaPhase : targetPhase;
      lastErrorCode = sanitizedErrorCode(error);
      lastTickErrorPhase = failurePhase;
      lastTickErrorSummary = safeErrorSummary(error);
      tickHasRecoverableError = true;
      log("页面观测失败。", `phase=${failurePhase}`, `target=${safeTargetLabel(target)}`, lastErrorCode, lastTickErrorSummary);
      injectionFailed = true;
    }
  }
  // A team dispatch may be queued on this same page. Populate the verified
  // IDs from this tick before draining its command queue, or a valid source
  // session would be checked against an empty list after the reset above.
  knownSessionIds = visibleObservedSessionIds(observedTargets);
  for (const item of observedTargets) {
    const target = item.target;
    let targetPhase = "renderer-command-queue-read";
    try {
      const commands = await evaluateTarget(target, queueExpression);
      if (Array.isArray(commands)) {
        targetPhase = "renderer-command-dispatch";
        for (const command of commands) await applyCommand(command, target);
      }
    } catch (error) {
      lastErrorCode = sanitizedErrorCode(error);
      lastTickErrorPhase = targetPhase;
      lastTickErrorSummary = safeErrorSummary(error);
      tickHasRecoverableError = true;
      log("页面命令处理失败。", `phase=${targetPhase}`, `target=${safeTargetLabel(target)}`, lastErrorCode, lastTickErrorSummary);
      injectionFailed = true;
    }
  }
  if (observedTargets.some((item) => item.injected?.installed)) lastInjectionStatus = "installed";
  else if (injectionFailed) lastInjectionStatus = "failed";
  const state = await runtime.snapshot();
  const openSessionIds = visibleObservedSessionIds(observedTargets);
  const selected = findVisibleObservedSession(observedTargets, state.task.selectedSessionId);
  activeTarget = selected?.target || null;
  const now = Date.now();
  const inspectionDue = state.task.status === "running" && Number.isFinite(Date.parse(state.task.nextInspectionAt || ""))
    && now >= Date.parse(state.task.nextInspectionAt);
  currentTickPhase = "host-observation-and-state-write";
  if (featuresEnabled && (now - lastObservationAt >= OBSERVATION_INTERVAL_MS || inspectionDue)) {
    const selectedSession = findVisibleObservedSession(observedTargets, state.task.selectedSessionId);
    const observedHost = selectedSession || observedTargets.find((item) =>
      isSupportedClientTarget(item?.target)
      && item?.pageObservation?.visible === true
      && item?.pageObservation?.composerAvailable === true
      && item?.pageObservation?.url === item?.target?.url
    );
    const observedHostPage = selectedSession
      ? { ...selectedSession.pageObservation, sessionId: state.task.selectedSessionId }
      : observedHost?.pageObservation;
    const hostSnapshot = observedHost
      ? createHostSnapshot(observedHost.target, observedHostPage, new Date().toISOString(), openSessionIds)
      : createHostSnapshot(null, null, new Date().toISOString(), openSessionIds);
    const previousState = state;
    const observed = await runtime.recordHostObservation(hostSnapshot, {
      source: "loopback-cdp-ui-observation",
      inspection: inspectionDue
    });
    lastObservationAt = now;
    if (inspectionDue && observed.task.lastInspection?.status === "missed") {
      log("巡检因客户端宿主观测不可用而记为漏检。", observed.task.lastInspection.detail);
    }
    if (featuresEnabled && inspectionDue && selectedSession) {
      await attemptDetectedInterruption(selectedSession.target, previousState, observed, selectedSession, hostSnapshot)
        .catch((error) => log("无法记录计划巡检检测到的会话中断。", sanitizedErrorCode(error)));
    }
  }

  const latest = await runtime.snapshot();
  observedTargetBySessionId = new Map(openSessionIds.map((sessionId) => [
    sessionId,
    findVisibleObservedSession(observedTargets, sessionId).target
  ]));
  const replyPending = latest.handoff?.status === "delivered"
    && ["awaiting", "responding"].includes(latest.handoff?.replyStatus?.value);
  currentTickPhase = "handoff-reply-observation";
  if (featuresEnabled && replyPending && typeof handoffAdapter.observeReplyStatus === "function"
      && Date.now() - lastReplyObservationAt >= OBSERVATION_INTERVAL_MS) {
    lastReplyObservationAt = Date.now();
    const observation = await handoffAdapter.observeReplyStatus({
      taskId: latest.task.taskId,
      sessionId: latest.handoff.newSessionId,
      report: latest.handoff.report.content
    }).catch((error) => ({
      value: "unavailable",
      status: "unavailable",
      source: "loopback-cdp-reply-dom",
      evidence: `交接回复检查失败：${sanitizedErrorCode(error)}`
    }));
    await runtime.recordHandoffReplyObservation({
      taskId: latest.task.taskId,
      sessionId: latest.handoff.newSessionId,
      report: latest.handoff.report.content,
      observation
    }).catch((error) => log("无法保存交接回复状态。", sanitizedErrorCode(error)));
  }
  currentTickPhase = "automatic-retry-and-handoff";
  if (featuresEnabled) {
    await attemptAutomaticRetry(activeTarget, latest);
    await attemptAutomaticHandoff(activeTarget, latest);
  }
  currentTickPhase = "complete";
}

process.on("SIGINT", () => { stopped = true; });
process.on("SIGTERM", () => { stopped = true; });

log(`启动，CDP 仅访问 127.0.0.1:${PORT}。未读取会话正文，未接入的宿主字段将显示不可读取。`);
try {
  while (!stopped) {
    await tick().then(() => {
      if (!tickHasRecoverableError) {
        lastTickErrorPhase = null;
        lastTickErrorSummary = null;
      }
    }).catch((error) => {
      lastErrorCode = sanitizedErrorCode(error);
      lastTickErrorPhase = currentTickPhase;
      lastTickErrorSummary = safeErrorSummary(error);
      log("工具栏代理循环出错。", `phase=${currentTickPhase}`, lastErrorCode, lastTickErrorSummary);
    });
    await writeHealth().catch((error) => log("无法写入去敏诊断状态。", sanitizedErrorCode(error)));
    await wait(LOOP_MS);
  }
} finally {
  stopped = true;
  localTelemetry.close();
  await appServerClient.close().catch(() => {});
  await writeHealth().catch(() => {});
  log("代理已停止，没有修改官方客户端文件。请重新以官方方式启动客户端。 ");
}

