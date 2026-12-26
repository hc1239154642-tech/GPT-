import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createMemoryRecord } from "./context-engine.mjs";
import { FEATURE_IDS, isFeatureIdEnabled as isFeatureEnabled } from "./feature-gates.mjs";

export const INSPECTION_INTERVAL_MS = 5 * 60 * 1000;
export const MONITOR_DURATION_MS = 1200 * 60 * 1000;
export const RETRY_ADAPTER_TIMEOUT_MS = 30_000;
export const INVALID_RETRIES_BEFORE_HANDOFF = 3;
export const MAX_HANDOFF_DELIVERY_ATTEMPTS = 3;
export const MAX_TASK_HISTORY = 20;
export const TEAM_ROLES = Object.freeze([
  { id: "planner", label: "规划" },
  { id: "researcher", label: "研究" },
  { id: "implementer", label: "实施" },
  { id: "reviewer", label: "复审" },
  { id: "tester", label: "测试" }
]);

const STATE_FILE = "runtime-state.json";
const LOCK_DIRECTORY = "runtime-state.lock";
const CLEANUP_LOCK_FILE = "runtime-state-cleanup.lock";
const LOCK_STALE_AFTER_MS = 30_000;
const LOCK_WAIT_MS = 30_000;
const MAX_TEAM_RECORDS = 30;
const MAX_OBSERVATIONS = 100;
const COMPLEXITY_LEVELS = new Map([
  ["T1", "T1"], ["T2", "T2"], ["T3", "T3"],
  ["simple", "T1"], ["moderate", "T2"], ["complex", "T3"]
]);
const FEATURE_NAMES = new Set(FEATURE_IDS);
function assertFeatureEnabled(state, feature) {
  const globalSetting = state?.controls?.featuresEnabled;
  const globalEnabled = globalSetting?.value ?? globalSetting;
  const featureSetting = state?.controls?.features?.[feature];
  const featureEnabled = featureSetting?.value ?? featureSetting;
  if (globalEnabled === false || featureEnabled === false) {
    throw new Error(`${feature} feature is disabled`);
  }
}

const FEATURE_ACTIONS = {
  "task.start": "monitor",
  "task.set-objective": "monitor",
  "task.set-valid-report": "monitor",
  "task.set-progress": "monitor",
  "task.complete": "monitor",
  "monitor.start": "monitor",
  "monitor.resume": "monitor",
  "retry.record": "monitor",
  "retry.submit": "monitor",
  "handoff.generate": "handoff",
  "handoff.retry": "handoff",
  "context.memory.save": "memory",
  "context.memory.archive": "memory",
  "context.memory.supersede": "memory"
};

function unavailable(source = null, observedAt = null) {
  return { value: null, status: "unavailable", source, observedAt };
}

function localValue(value, observedAt) {
  return { value, status: "local-only", source: "local-runtime", observedAt };
}

function timestamp(value) {
  return value === null || typeof value === "undefined" ? null : new Date(value).toISOString();
}

function getDefaultDataDirectory() {
  if (process.env.GCA_DATA_DIR) return path.resolve(process.env.GCA_DATA_DIR);
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  return path.join(localAppData, "GPTClientAssistant", "data");
}

function makeInitialState(now) {
  return {
    schemaVersion: 1,
    taskHistory: [],
    contextMemories: [],
    clockHighWaterMs: now,
    task: {
      objective: "",
      taskId: null,
      selectedSessionId: null,
      progress: {
        status: "unavailable",
        source: null,
        observedAt: null,
        completedItems: [],
        pendingItems: [],
        evidence: null
      },
      dynamicReportHistory: [],
      dynamicReport: {
        taskId: null,
        generatedAt: null,
        objective: "",
        selectedSessionId: null,
        status: "idle",
        lastInspection: { status: "unavailable", source: null, observedAt: null, detail: null },
        successfulInspections: 0,
        missedInspections: 0,
        completedItems: [],
        pendingItems: [],
        progress: { status: "unavailable", source: null, evidence: null, observedAt: null },
        retryAttempts: [],
        retryReasons: [],
        handoff: { status: "idle", reportDelivered: false, deliveryStatus: "unavailable", replyStatus: "unavailable" },
        nextAction: "等待任务目标"
      },
      validReport: {
        status: "unavailable",
        content: null,
        source: null,
        observedAt: null,
        evidence: null
      },
      status: "idle",
      startedAt: null,
      deadlineAt: null,
      nextInspectionAt: null,
      inspectionIntervalMs: INSPECTION_INTERVAL_MS,
      durationMs: MONITOR_DURATION_MS,
      inspectionCount: 0,
      successfulInspections: 0,
      missedInspections: 0,
      lastInspection: { status: "unavailable", source: null, observedAt: null, detail: null },
      retryCount: 0,
      consecutiveInvalidRetries: 0,
      retryReasons: [],
      lastInterruptionKey: null,
      retryExecution: {
        status: "idle",
        attemptCount: 0,
        cycleId: 0,
        submittedRetryCount: 0,
        completedRetryCount: 0,
        continuationLimit: INVALID_RETRIES_BEFORE_HANDOFF,
        awaitingOutcomeAttemptId: null,
        attemptId: null,
        retryNumber: null,
        ownerPid: null,
        startedAt: null,
        completedAt: null,
        source: null,
        evidence: null,
        definitelyNotSubmitted: false,
        error: null,
        attempts: []
      },
      stopReason: null,
      stoppedAt: null
    },
    host: {
      connection: unavailable(),
      sessionId: unavailable(),
      openSessionIds: unavailable(),
      clientStatus: unavailable(),
      generation: unavailable(),
      model: unavailable(),
      reasoning: unavailable(),
      permissions: unavailable(),
      metrics: {
        rounds: unavailable(),
        steps: unavailable(),
        tokensPerSecond: unavailable(),
        tokenUsage: unavailable(),
        cacheHitRate: unavailable(),
        contextUsage: unavailable()
      },
      localTelemetry: {
        threadId: unavailable(),
        confidence: unavailable(),
        source: unavailable(),
        detail: unavailable(),
        metrics: {
          rounds: unavailable(),
          steps: unavailable(),
          tokensPerSecond: unavailable(),
          tokenUsage: unavailable(),
          cacheHitRate: unavailable(),
          contextUsage: unavailable()
        }
      },
      appServer: {
        connection: unavailable(),
        commandSource: unavailable(),
        version: unavailable(),
        authMode: unavailable(),
        providerConfig: unavailable(),
        planType: unavailable(),
        rateLimits: unavailable(),
        usage: unavailable(),
        threads: unavailable(),
        loadedThreadIds: unavailable(),
        selectedThread: unavailable(),
        lastEventAt: unavailable(),
        errors: unavailable()
      },
      taskStatus: unavailable(),
      observations: []
    },
    controls: {
      puaEnabled: localValue(false, timestamp(now)),
      puaModule: localValue("core", timestamp(now)),
      complexity: localValue("T3", timestamp(now)),
      parameters: unavailable(),
      featuresEnabled: localValue(true, timestamp(now)),
      features: Object.fromEntries([...FEATURE_NAMES].map((feature) => [feature, localValue(true, timestamp(now))]))
    },
    memory: {
      taskMemory: unavailable(),
      handoffMemory: unavailable(),
      contextRetention: unavailable()
    },
    team: {
      enabled: localValue(false, timestamp(now)),
      currentSessionId: unavailable(),
      roles: TEAM_ROLES.map((role) => ({
        ...role,
        sessionId: { value: null, status: "local-only", source: "local-runtime", observedAt: timestamp(now) },
        enabled: localValue(false, timestamp(now)),
        availability: unavailable(),
        dispatch: newTeamRoleDispatch()
      })),
      totalRecords: 0,
      agentCount: unavailable(),
      records: []
    },
    handoff: {
      status: "idle",
      report: { status: "unavailable", content: null, source: null, createdAt: null, verified: false },
      replyStatus: unavailable(),
      creation: unavailable(),
      creationAttemptCount: 0,
      creationAttemptId: null,
      creationAttemptOwnerPid: null,
      delivery: unavailable(),
      deliveryAttemptCount: 0,
      deliveryAttemptId: null,
      deliveryAttemptOwnerPid: null,
      deliveryAttemptStartedAt: null,
      deliveryManualReviewRequired: false,
      oldSessionId: null,
      newSessionId: null,
      reportDelivered: false,
      evidence: []
    }
  };
}

function archiveTask(state, now, reviewAcknowledgement = null) {
  const hasPriorTask = Boolean(
    state.task.taskId
    || state.task.startedAt
    || state.task.objective?.trim()
    || state.task.status !== "idle"
    || state.handoff.status !== "idle"
  );
  if (!hasPriorTask) return;
  const archive = {
    archivedAt: timestamp(now),
    task: clone(state.task),
    handoff: clone(state.handoff)
  };
  if (reviewAcknowledgement) archive.reviewAcknowledgement = clone(reviewAcknowledgement);
  state.taskHistory.push(archive);
  state.taskHistory = state.taskHistory.slice(-MAX_TASK_HISTORY);
}

function assertCanStartTask(state, action) {
  if (["running", "paused"].includes(state.task.status)) {
    throw new Error("A new task cannot start while another task is running or paused");
  }
  if (state.task.retryExecution?.status === "pending") {
    throw new Error("A new task cannot start while a retry submission is pending or unverified");
  }
  if (state.task.retryExecution?.awaitingOutcomeAttemptId
      || state.task.retryExecution?.submittedRetryCount > state.task.retryExecution?.completedRetryCount) {
    throw new Error("A new task cannot start while a submitted retry still awaits its result");
  }
  const handoffStatus = state.handoff.status;
  if (["creation-pending", "delivery-pending"].includes(handoffStatus)) {
    throw new Error("A new task cannot start while a handoff operation is pending or unverified");
  }
  const uncertainRetry = state.task.retryExecution?.status === "submission-unverified";
  const uncertainHandoff = [
    "creation-unverified",
    "created-undelivered",
    "delivery-unverified",
    "delivery-manual-review"
  ].includes(handoffStatus)
    || (handoffStatus === "failed" && state.handoff.creation?.definitelyNotCreated !== true)
    || (handoffStatus === "delivery-failed" && state.handoff.delivery?.definitelyNotDelivered !== true);
  if (uncertainHandoff) {
    const evidence = typeof action.reviewEvidence === "string" ? action.reviewEvidence.trim() : "";
    if (action.acknowledgeUnresolvedOperations === true && evidence.length >= 8) return makeReviewAcknowledgement(evidence);
    throw new Error("A handoff result needs manual client review before starting a new task. Provide the review evidence to archive it explicitly.");
  }
  if (uncertainRetry) {
    const evidence = typeof action.reviewEvidence === "string" ? action.reviewEvidence.trim() : "";
    if (action.acknowledgeUnresolvedOperations === true && evidence.length >= 8) return makeReviewAcknowledgement(evidence);
    throw new Error("A retry submission is unverified. Review the client state and provide evidence to archive it before starting a new task.");
  }
  return null;
}

function makeReviewAcknowledgement(evidence) {
  return {
    source: "user-provided-operation-review",
    evidence: evidence.slice(0, 1000)
  };
}

function clone(value) {
  return structuredClone(value);
}

function normalizeNow(now) {
  const value = now instanceof Date ? now.getTime() : Number(now);
  if (!Number.isFinite(value)) throw new TypeError("now must return a valid Date or finite millisecond value");
  return value;
}

function recordTeamEvent(state, type, detail, at) {
  const record = {
    id: randomUUID(),
    type,
    detail,
    source: "local-runtime",
    createdAt: timestamp(at)
  };
  state.team.totalRecords += 1;
  state.team.records.push(record);
  if (state.team.records.length > MAX_TEAM_RECORDS) {
    state.team.records.splice(0, state.team.records.length - MAX_TEAM_RECORDS);
  }
}

function newTeamRoleDispatch() {
  return {
    status: "idle",
    mode: null,
    dispatchId: null,
    taskId: null,
    reportSignature: null,
    marker: null,
    sourceSessionId: null,
    sessionId: null,
    source: null,
    evidence: null,
    startedAt: null,
    completedAt: null,
    definitelyNotCreated: false,
    definitelyNotDelivered: false,
    executionStatus: "idle",
    threadId: null,
    turnId: null,
    resultFile: null,
    resultSummary: null,
    executionError: null,
    executionStartedAt: null,
    executionCompletedAt: null
  };
}

function refreshDeadline(state, now) {
  const effectiveNow = Math.max(now, state.clockHighWaterMs ?? now);
  state.clockHighWaterMs = effectiveNow;
  if (state.task.status !== "running" && state.task.status !== "paused") return;
  if (effectiveNow < Date.parse(state.task.deadlineAt)) return;
  state.task.status = "expired";
  state.task.stopReason = "timeout";
  state.task.stoppedAt = timestamp(effectiveNow);
  state.task.nextInspectionAt = null;
  state.task.consecutiveInvalidRetries = 0;
  state.task.retryReasons = [];
  if (state.task.retryExecution.awaitingOutcomeAttemptId) {
    const expiredAttemptId = state.task.retryExecution.awaitingOutcomeAttemptId;
    state.task.retryExecution = {
      ...state.task.retryExecution,
      status: "task-expired",
      completedRetryCount: state.task.retryExecution.submittedRetryCount,
      awaitingOutcomeAttemptId: null,
      attempts: state.task.retryExecution.attempts.map((attempt) => attempt.attemptId === expiredAttemptId
        ? { ...attempt, outcomeRecorded: true, outcome: "task-expired", outcomeSource: "local-runtime-scheduler", outcomeEvidence: "巡检硬截止到达，未再等待重试结果" }
        : attempt)
    };
  }
}

function advanceNextInspection(state, now) {
  const currentNextAt = Date.parse(state.task.nextInspectionAt);
  const deadlineAt = Date.parse(state.task.deadlineAt);
  const dueCount = Math.max(1, Math.floor(Math.max(0, now - currentNextAt) / INSPECTION_INTERVAL_MS) + 1);
  const nextAt = currentNextAt + dueCount * INSPECTION_INTERVAL_MS;
  state.task.nextInspectionAt = nextAt < deadlineAt ? timestamp(nextAt) : null;
  return dueCount;
}

function countDueInspections(state, now) {
  if (!state.task.nextInspectionAt) return 0;
  const nextAt = Date.parse(state.task.nextInspectionAt);
  if (!Number.isFinite(nextAt) || now < nextAt) return 0;
  const deadlineAt = Date.parse(state.task.deadlineAt);
  const dueBeforeDeadline = Math.max(0, Math.ceil((deadlineAt - nextAt) / INSPECTION_INTERVAL_MS));
  const dueByNow = Math.floor((now - nextAt) / INSPECTION_INTERVAL_MS) + 1;
  return Math.min(dueByNow, dueBeforeDeadline);
}

function publicSnapshot(state, now) {
  const result = clone(state);
  const deadlineAt = result.task.deadlineAt ? Date.parse(result.task.deadlineAt) : null;
  const nextInspectionAt = result.task.nextInspectionAt ? Date.parse(result.task.nextInspectionAt) : null;
  result.task.remainingMs = deadlineAt === null || ["completed", "expired"].includes(result.task.status)
    ? 0
    : Math.max(0, deadlineAt - now);
  result.task.nextInspectionInMs = result.task.status === "running" && nextInspectionAt !== null
    ? Math.max(0, nextInspectionAt - now)
    : null;
  return result;
}

function dynamicNextAction(state) {
  if (state.task.status === "completed") return "任务已完成，等待归档";
  if (state.task.status === "expired") return "巡检已到期，需人工确认后再交接";
  if (state.handoff?.status === "delivered") {
    return state.handoff.replyStatus?.value === "responded" ? "交接会话已回复，等待人工核验" : "等待交接会话中的助手回复";
  }
  if (state.handoff?.report?.status === "ready") return "交接报告已生成，等待新会话创建和送达核验";
  if (state.task.retryExecution?.awaitingOutcomeAttemptId) return "等待当前会话续发结果回执";
  if (["pending", "submission-unverified"].includes(state.task.retryExecution?.status)) return "当前续发结果未确认，需人工核对后再继续";
  if (state.task.lastInspection?.status === "missed") return "核验选定会话是否仍可见并恢复任务";
  if (state.task.status === "running") return "等待下一次计划巡检";
  return "等待任务目标";
}

function progressEvidenceItems(items, progress) {
  return (Array.isArray(items) ? items : []).map((item) => ({
    item,
    source: progress?.source || null,
    evidence: progress?.evidence || null,
    observedAt: progress?.observedAt || null
  }));
}

function refreshDynamicReport(state, now) {
  const task = state.task;
  const progress = task.progress || {};
  const previousReport = task.dynamicReport;
  const history = Array.isArray(task.dynamicReportHistory) ? task.dynamicReportHistory : [];
  if (previousReport?.generatedAt) {
    history.push({
      revision: Number.isInteger(previousReport.revision) ? previousReport.revision : Math.max(0, history.length),
      generatedAt: previousReport.generatedAt,
      status: previousReport.status || "unknown",
      source: previousReport.source || "local-runtime",
      snapshot: clone(previousReport)
    });
  }
  task.dynamicReportHistory = history.slice(-30);
  task.dynamicReport = {
    revision: (Number.isInteger(previousReport?.revision) ? previousReport.revision : 0) + 1,
    previousGeneratedAt: previousReport?.generatedAt || null,
    source: "local-runtime",
    historyCount: task.dynamicReportHistory.length,
    taskId: task.taskId || null,
    generatedAt: timestamp(now),
    objective: task.objective || "",
    selectedSessionId: task.selectedSessionId || null,
    status: task.status || "idle",
    lastInspection: clone(task.lastInspection || { status: "unavailable", source: null, observedAt: null, detail: null }),
    successfulInspections: Number(task.successfulInspections || 0),
    missedInspections: Number(task.missedInspections || 0),
    completedItems: progressEvidenceItems(progress.completedItems, progress),
    pendingItems: progressEvidenceItems(progress.pendingItems, progress),
    progress: {
      status: progress.status || "unavailable",
      source: progress.source || null,
      evidence: progress.evidence || null,
      observedAt: progress.observedAt || null
    },
    retryAttempts: clone(task.retryExecution?.attempts || []),
    retryReasons: clone(task.retryReasons || []),
    handoff: {
      status: state.handoff?.status || "idle",
      reportDelivered: state.handoff?.reportDelivered === true,
      deliveryStatus: state.handoff?.delivery?.status || "unavailable",
      replyStatus: state.handoff?.replyStatus?.value || "unavailable"
    },
    nextAction: dynamicNextAction(state)
  };
}

function createReport(state, now) {
  if (["creation-pending", "creation-unverified", "failed", "created-undelivered", "delivered"].includes(state.handoff.status)) return;
  const objective = state.task.objective.trim();
  const reasons = state.task.retryReasons.filter((record) => record.reason.trim());
  if (objective.length < 8 || reasons.length < INVALID_RETRIES_BEFORE_HANDOFF) {
    state.handoff = {
      ...state.handoff,
      status: "report-unavailable",
      report: {
        status: "unavailable",
        content: null,
        source: null,
        createdAt: timestamp(now),
        verified: false,
        reason: "需要明确任务目标和三次有内容的失败记录才能生成交接报告。"
      },
      creation: unavailable(),
      delivery: unavailable(),
      oldSessionId: state.host.sessionId.value,
      newSessionId: null,
      reportDelivered: false,
      evidence: []
    };
    return;
  }

  const observation = state.host.observations.at(-1);
  const hostStatus = observation
    ? `${observation.taskStatus.value}（来源：${observation.source}，采集于 ${observation.observedAt}）`
    : "不可读取，尚无宿主观测记录";
  const progressSource = state.task.progress.status === "unavailable"
    ? "不可读取"
    : `${state.task.progress.status}，来源：${state.task.progress.source}，记录于 ${state.task.progress.observedAt}`;
  const completedItems = state.task.progress.completedItems.length
    ? state.task.progress.completedItems.map((item) => `- ${item}`).join("\n")
    : "- 没有已记录的完成项，无法确认任务进度";
  const pendingItems = state.task.progress.pendingItems.length
    ? state.task.progress.pendingItems.map((item) => `- ${item}`).join("\n")
    : "- 没有已记录的待办项，新会话需先核验当前任务状态";
  const validReport = state.task.validReport?.status === "user-provided" && state.task.validReport.content
    ? [
        `来源：${state.task.validReport.source}，记录于 ${state.task.validReport.observedAt}`,
        state.task.validReport.content
      ].join("\n")
    : "不可读取：没有记录上一会话的有效报告";
  const content = [
    "GPT 客户端助手本地诊断交接报告",
    `任务目标：${objective}`,
    "上一会话有效报告：",
    validReport,
    `进度记录状态：${progressSource}`,
    "已完成事项：",
    completedItems,
    "未完成事项：",
    pendingItems,
    `最近宿主状态：${hostStatus}`,
    "连续无效重试记录：",
    ...reasons.map((record, index) => `${index + 1}. ${record.reason}（来源：${record.source}，记录于 ${record.recordedAt}）`),
    "下一步：在报告保存时，新会话创建与投递尚未核验。后续交接状态另行记录创建尝试、会话 ID 和报告投递证据。",
    "交接限制：本报告只证明本机可用记录已汇总。它不证明客户端已创建新会话或收到报告。"
  ].join("\n");
  state.handoff = {
    ...state.handoff,
    status: "report-ready",
    replyStatus: unavailable(),
    report: {
      status: "ready",
      content,
      source: "local-runtime-records",
      verificationScope: "local-records-only",
      hostExecutionVerified: false,
      createdAt: timestamp(now),
      verified: true
    },
    creation: unavailable(),
    delivery: unavailable(),
    oldSessionId: state.host.sessionId.value,
    newSessionId: null,
    reportDelivered: false,
    evidence: []
  };
}

function setObservable(target, value, source, observedAt) {
  target.value = value ?? null;
  target.status = value === null || typeof value === "undefined" ? "unavailable" : "observed";
  target.source = target.status === "observed" ? source : null;
  target.observedAt = timestamp(observedAt);
}

function normalizedProgressItems(items, field) {
  if (!Array.isArray(items) || items.length > 50) {
    throw new TypeError(`${field} must be an array with no more than 50 items`);
  }
  return items.map((item) => {
    if (typeof item !== "string" || item.trim().length === 0 || item.length > 1000) {
      throw new TypeError(`${field} items must be non-empty strings no longer than 1000 characters`);
    }
    return item.trim();
  });
}

function setTaskProgress(state, { completedItems, pendingItems, evidence, source }, now) {
  const normalizedSource = typeof source === "string" ? source.trim() : "";
  if (!normalizedSource || normalizedSource === "local-runtime") {
    throw new TypeError("Progress requires a user or host evidence source");
  }
  const normalizedEvidence = typeof evidence === "string" ? evidence.trim() : "";
  if (normalizedEvidence.length < 8 || normalizedEvidence.length > 1000) {
    throw new Error("Progress evidence must contain 8 to 1000 characters");
  }
  const completed = normalizedProgressItems(completedItems, "completedItems");
  const pending = normalizedProgressItems(pendingItems, "pendingItems");
  if (completed.length === 0 && pending.length === 0) {
    throw new Error("Progress must include at least one completed or pending item");
  }
  state.task.progress = {
    status: normalizedSource === "user-confirmed" || normalizedSource.startsWith("user-provided") ? "user-provided" : "observed",
    source: normalizedSource,
    observedAt: timestamp(now),
    completedItems: completed,
    pendingItems: pending,
    evidence: normalizedEvidence
  };
}

export class AssistantRuntime {
  constructor({ dataDir = getDefaultDataDirectory(), now = () => Date.now(), beforeCommit = null, handoffAdapter = null, retryAdapter = null, retryAdapterTimeoutMs = RETRY_ADAPTER_TIMEOUT_MS, handoffAdapterTimeoutMs = RETRY_ADAPTER_TIMEOUT_MS } = {}) {
    if (typeof now !== "function") throw new TypeError("now must be a function");
    if (beforeCommit !== null && typeof beforeCommit !== "function") {
      throw new TypeError("beforeCommit must be a function when provided");
    }
    if (!Number.isInteger(retryAdapterTimeoutMs) || retryAdapterTimeoutMs <= 0) {
      throw new TypeError("retryAdapterTimeoutMs must be a positive integer");
    }
    if (!Number.isInteger(handoffAdapterTimeoutMs) || handoffAdapterTimeoutMs <= 0) {
      throw new TypeError("handoffAdapterTimeoutMs must be a positive integer");
    }
    this.dataDir = path.resolve(dataDir);
    this.statePath = path.join(this.dataDir, STATE_FILE);
    this.lockPath = path.join(this.dataDir, LOCK_DIRECTORY);
    this.cleanupLockPath = path.join(this.dataDir, CLEANUP_LOCK_FILE);
    this.now = now;
    this.beforeCommit = beforeCommit;
    this.handoffAdapter = handoffAdapter;
    this.retryAdapter = retryAdapter;
    this.retryAdapterTimeoutMs = retryAdapterTimeoutMs;
    this.handoffAdapterTimeoutMs = handoffAdapterTimeoutMs;
    this.clockHighWaterMs = null;
  }

  #validateSelectedSession(state, value, now) {
    const sessionId = typeof value === "string" ? value.trim() : "";
    if (!sessionId) throw new TypeError("selectedSessionId is required");
    const openSessions = state.host.openSessionIds;
    const observedAt = Date.parse(openSessions?.observedAt || "");
    const age = now - observedAt;
    if (openSessions?.status !== "observed"
        || typeof openSessions.source !== "string"
        || !openSessions.source
        || !Number.isFinite(observedAt)
        || age < -2000
        || age > 30_000) {
      throw new Error("Refresh the visible open client sessions before selecting an inspection target");
    }
    if (!Array.isArray(openSessions.value) || !openSessions.value.includes(sessionId)) {
      throw new Error("selectedSessionId must match a currently observed visible client session");
    }
    return sessionId;
  }

  async initialize() {
    return this.#mutate((state) => ({ initialized: true, state }), true);
  }

  async snapshot() {
    return this.#mutate((state) => ({ state }), false);
  }

  async dispatch(action) {
    if (!action || typeof action.type !== "string") throw new TypeError("action.type is required");
    const requiredFeature = FEATURE_ACTIONS[action.type];
    if (requiredFeature && !isFeatureEnabled(await this.snapshot(), requiredFeature)) {
      throw new Error(`The ${requiredFeature} feature is disabled in local settings`);
    }
    if (action.type === "handoff.record-attempt") {
      throw new Error("Handoff success can only be recorded by attemptHandoff using an installed host adapter");
    }
    if (action.type === "retry.record-attempt") {
      throw new Error("Retry submission results can only be recorded by attemptRetry using an installed retry adapter");
    }
    if (action.type === "retry.submit") return this.attemptRetry({ explicitRetry: true });
    const result = await this.#mutate((state, now) => {
      refreshDeadline(state, now);
      switch (action.type) {
        case "context.memory.save": {
          if (action.memory?.trust === "observed") {
            throw new Error("Observed memories can only be written by a trusted host-observation adapter");
          }
          const record = createMemoryRecord(action.memory, { now });
          if (!Array.isArray(state.contextMemories)) state.contextMemories = [];
          const duplicateIndex = state.contextMemories.findIndex((item) => item.contentHash === record.contentHash && item.scope === record.scope && item.projectId === record.projectId);
          if (duplicateIndex >= 0) {
            const prior = state.contextMemories[duplicateIndex];
            state.contextMemories[duplicateIndex] = { ...prior, ...record, id: prior.id, createdAt: prior.createdAt, updatedAt: now };
          } else {
            if (state.contextMemories.length >= 500) {
              throw new Error("Long-term memory capacity reached; archive or export existing records before adding more");
            }
            state.contextMemories.push(record);
          }
          break;
        }
        case "context.memory.archive": {
          if (!Array.isArray(state.contextMemories)) state.contextMemories = [];
          const memory = state.contextMemories.find((item) => item.id === action.id);
          if (!memory) throw new Error("Memory record was not found");
          memory.status = "archived";
          memory.updatedAt = now;
          break;
        }
        case "context.memory.supersede": {
          if (!Array.isArray(state.contextMemories)) state.contextMemories = [];
          const previous = state.contextMemories.find((item) => item.id === action.previousId);
          if (!previous || previous.status === "archived") throw new Error("An active prior memory record is required for supersession");
          if (state.contextMemories.length >= 500) throw new Error("Long-term memory capacity reached; archive or export existing records before adding more");
          const record = createMemoryRecord(action.memory, { now });
          if (record.trust === "observed") throw new Error("Observed memories can only be written by a trusted host-observation adapter");
          if (record.contentHash === previous.contentHash) throw new Error("A memory cannot supersede itself with identical content");
          if (record.kind !== previous.kind || record.scope !== previous.scope || record.projectId !== previous.projectId) {
            throw new Error("A superseding memory must keep the same kind and scope");
          }
          record.version = Number(previous.version || 1) + 1;
          record.supersedesId = previous.id;
          previous.status = "archived";
          previous.supersededBy = record.id;
          previous.updatedAt = now;
          state.contextMemories.push(record);
          break;
        }
        case "task.set-objective": {
          const objective = String(action.objective || "").trim();
          state.task.objective = objective;
          break;
        }
        case "task.set-progress": {
          setTaskProgress(state, action, now);
          break;
        }
        case "task.set-valid-report": {
          const content = String(action.content || "").trim();
          const evidence = String(action.evidence || "").trim();
          const source = String(action.source || "").trim();
          if (content.length < 40 || content.length > 12000) {
            throw new Error("A prior valid report must contain 40 to 12000 characters");
          }
          if (evidence.length < 8 || !source || source === "local-runtime") {
            throw new Error("A prior valid report requires a user or host evidence source");
          }
          state.task.validReport = {
            status: source.startsWith("user-provided") || source === "user-confirmed" ? "user-provided" : "observed",
            content,
            source,
            observedAt: timestamp(now),
            evidence
          };
          break;
        }
        case "task.start": {
          if (typeof action.objective !== "string") throw new TypeError("objective must be a string");
          const objective = action.objective.trim();
          if (!objective) throw new TypeError("objective must not be empty");
          if (objective.length > 4000) throw new RangeError("objective must contain at most 4000 characters");
          const selectedSessionId = this.#validateSelectedSession(state, action.selectedSessionId, now);
          if (Object.hasOwn(action, "acknowledgeUnresolvedOperations")
              && typeof action.acknowledgeUnresolvedOperations !== "boolean") {
            throw new TypeError("acknowledgeUnresolvedOperations must be a boolean when provided");
          }
          const reviewAcknowledgement = assertCanStartTask(state, action);
          archiveTask(state, now, reviewAcknowledgement);
          state.task = {
            ...makeInitialState(now).task,
            taskId: randomUUID(),
            objective,
            selectedSessionId,
            startedAt: timestamp(now),
            deadlineAt: timestamp(now + MONITOR_DURATION_MS),
            nextInspectionAt: timestamp(now + INSPECTION_INTERVAL_MS),
            status: "running"
          };
          state.handoff = makeInitialState(now).handoff;
          break;
        }
        case "task.select-session": {
          if (!state.task.taskId || !["running", "paused"].includes(state.task.status)) {
            throw new Error("A session can only be selected for an active task");
          }
          state.task.selectedSessionId = this.#validateSelectedSession(state, action.selectedSessionId, now);
          break;
        }
        case "monitor.start": {
          let requestedObjective = null;
          if (Object.hasOwn(action, "objective")) {
            if (typeof action.objective !== "string") {
              throw new TypeError("objective must be a string when provided");
            }
            requestedObjective = action.objective.trim();
            if (requestedObjective.length > 4000) throw new RangeError("objective must contain at most 4000 characters");
          }
          if (requestedObjective && state.task.status !== "idle" && requestedObjective !== state.task.objective) {
            throw new Error("monitor.start cannot replace an existing task objective; use task.start after the current task ends");
          }
          // A terminal task must fail on its lifecycle state before trying to
          // validate a possibly stale page-session observation.
          if (!["idle", "paused", "running"].includes(state.task.status)) {
            throw new Error(`Monitoring cannot start while task status is ${state.task.status}`);
          }
          if (Object.hasOwn(action, "selectedSessionId")) {
            state.task.selectedSessionId = this.#validateSelectedSession(state, action.selectedSessionId, now);
          }
          if (state.task.status === "idle") {
            if (!state.task.selectedSessionId) {
              throw new Error("Select a currently open client session when starting a new monitored task");
            }
            this.#validateSelectedSession(state, state.task.selectedSessionId, now);
            if (requestedObjective) state.task.objective = requestedObjective;
            state.task.taskId ||= randomUUID();
            state.task.startedAt = timestamp(now);
            state.task.deadlineAt = timestamp(now + MONITOR_DURATION_MS);
            state.task.nextInspectionAt = timestamp(now + INSPECTION_INTERVAL_MS);
            state.task.status = "running";
            state.task.stopReason = null;
          } else if (state.task.status === "paused") {
            if (!state.task.selectedSessionId) throw new Error("The paused task has no selected client session");
            this.#validateSelectedSession(state, state.task.selectedSessionId, now);
            state.task.status = "running";
            state.task.nextInspectionAt = timestamp(now + INSPECTION_INTERVAL_MS);
          }
          break;
        }
        case "monitor.pause": {
          if (state.task.status === "running") state.task.status = "paused";
          break;
        }
        case "monitor.resume": {
          if (state.task.status !== "paused") throw new Error("Only a paused inspection cycle can resume");
          state.task.status = "running";
          state.task.nextInspectionAt = timestamp(now + INSPECTION_INTERVAL_MS);
          break;
        }
        case "inspection.missed": {
          if (state.task.status !== "running") throw new Error("A missed inspection requires active monitoring");
          const missedCount = countDueInspections(state, Math.max(now, state.clockHighWaterMs));
          if (missedCount === 0) throw new Error("The next scheduled inspection is not due yet");
          state.task.inspectionCount += missedCount;
          state.task.missedInspections += missedCount;
          state.task.lastInspection = {
            status: "missed",
            source: "local-runtime-scheduler",
            observedAt: timestamp(now),
            detail: String(action.reason || "宿主巡检回执不可用"),
            missedCount
          };
          advanceNextInspection(state, Math.max(now, state.clockHighWaterMs));
          break;
        }
        case "task.complete": {
          if (action.confirmedBy !== "user") {
            throw new Error("Task completion requires explicit user confirmation or a host completion observation");
          }
          if (!["running", "paused"].includes(state.task.status)) {
            throw new Error("Only an active task can be marked completed");
          }
          if (action.progress !== undefined) {
            setTaskProgress(state, {
              ...action.progress,
              source: "user-confirmed"
            }, now);
          }
          state.task.status = "completed";
          state.task.stopReason = "user-confirmed-completion";
          state.task.stoppedAt = timestamp(now);
          state.task.nextInspectionAt = null;
          state.task.consecutiveInvalidRetries = 0;
          state.task.retryReasons = [];
          state.task.retryCount = 0;
          if (state.task.retryExecution.awaitingOutcomeAttemptId) {
            const completedAttemptId = state.task.retryExecution.awaitingOutcomeAttemptId;
            state.task.retryExecution = {
              ...state.task.retryExecution,
              status: "task-completed",
              completedRetryCount: state.task.retryExecution.submittedRetryCount,
              awaitingOutcomeAttemptId: null,
              attempts: state.task.retryExecution.attempts.map((attempt) => attempt.attemptId === completedAttemptId
                ? { ...attempt, outcomeRecorded: true, outcome: "task-completed", outcomeSource: "user-confirmed", outcomeEvidence: "用户明确确认任务完成" }
                : attempt)
            };
          }
          break;
        }
        case "controls.set-pua": {
          if (typeof action.enabled !== "boolean") throw new TypeError("enabled must be a boolean");
          state.controls.puaEnabled = localValue(action.enabled, timestamp(now));
          break;
        }
        case "controls.set-features-enabled": {
          if (typeof action.enabled !== "boolean") throw new TypeError("enabled must be a boolean");
          state.controls.featuresEnabled = localValue(action.enabled, timestamp(now));
          if (!action.enabled && state.task.status === "running") {
            state.task.status = "paused";
            state.task.nextInspectionAt = null;
            state.task.stopReason = "features-disabled";
          }
          break;
        }
        case "controls.set-feature": {
          if (!FEATURE_NAMES.has(action.feature)) throw new TypeError("unsupported feature name");
          if (typeof action.enabled !== "boolean") throw new TypeError("enabled must be a boolean");
          if (!state.controls.features || typeof state.controls.features !== "object") state.controls.features = {};
          state.controls.features[action.feature] = localValue(action.enabled, timestamp(now));
          if (action.feature === "monitor" && !action.enabled && state.task.status === "running") {
            state.task.status = "paused";
            state.task.nextInspectionAt = null;
            state.task.stopReason = "monitor-feature-disabled";
          }
          break;
        }
        case "controls.set-pua-module": {
          const allowed = new Set(["core", "debugging", "evidence", "again", "done-check", "p7", "p9", "p10", "bounded-loop"]);
          if (!allowed.has(action.module)) throw new TypeError("unsupported PUA module");
          state.controls.puaModule = localValue(action.module, timestamp(now));
          break;
        }
        case "controls.set-complexity": {
          const value = COMPLEXITY_LEVELS.get(action.value);
          if (!value) throw new TypeError("complexity must be T1, T2, or T3");
          state.controls.complexity = localValue(value, timestamp(now));
          break;
        }
        case "controls.set": {
          if (Object.hasOwn(action, "puaEnabled")) {
            if (typeof action.puaEnabled !== "boolean") throw new TypeError("puaEnabled must be a boolean");
            state.controls.puaEnabled = localValue(action.puaEnabled, timestamp(now));
          }
          if (Object.hasOwn(action, "complexity")) {
            const complexity = COMPLEXITY_LEVELS.get(action.complexity);
            if (!complexity) throw new TypeError("complexity must be T1, T2, or T3");
            state.controls.complexity = localValue(complexity, timestamp(now));
          }
          if (Object.hasOwn(action, "puaModule")) {
            const allowed = new Set(["core", "debugging", "evidence", "again", "done-check", "p7", "p9", "p10", "bounded-loop"]);
            if (!allowed.has(action.puaModule)) throw new TypeError("unsupported PUA module");
            state.controls.puaModule = localValue(action.puaModule, timestamp(now));
          }
          if (!Object.hasOwn(action, "puaEnabled") && !Object.hasOwn(action, "complexity") && !Object.hasOwn(action, "puaModule")) {
            throw new TypeError("controls.set requires puaEnabled, complexity, or puaModule");
          }
          break;
        }
        case "controls.set-parameters": {
          if (!action.value || typeof action.value !== "object" || Array.isArray(action.value)) {
            throw new TypeError("parameters must be an object");
          }
          state.controls.parameters = {
            value: clone(action.value), status: "local-only", source: "local-runtime", observedAt: timestamp(now)
          };
          break;
        }
        case "team.set-enabled": {
          if (typeof action.enabled !== "boolean") throw new TypeError("enabled must be a boolean");
          state.team.enabled = localValue(action.enabled, timestamp(now));
          recordTeamEvent(state, "team-enabled-changed", { enabled: action.enabled }, now);
          break;
        }
        case "team.save": {
          this.#applyTeamConfig(state, action, now);
          recordTeamEvent(state, "team-configuration-saved", {
            enabled: state.team.enabled.value,
            roles: state.team.roles.map((role) => ({ id: role.id, sessionId: role.sessionId.value, enabled: role.enabled.value }))
          }, now);
          break;
        }
        case "team.record": {
          recordTeamEvent(state, String(action.event || "team-event"), clone(action.detail ?? {}), now);
          break;
        }
        case "retry.record": {
          if (!["running", "paused"].includes(state.task.status)) {
            throw new Error("Retry outcomes can only be recorded for an active task");
          }
          if (typeof action.validProgress !== "boolean") {
            throw new TypeError("validProgress must explicitly report whether the retry made progress");
          }
          const retryEvidence = String(action.evidence ?? action.reason ?? "").trim();
          if (action.validProgress === true) {
            const retryExecution = state.task.retryExecution;
            if (retryExecution.status === "pending" || retryExecution.status === "submission-unverified") {
              throw new Error("Progress cannot be recorded while a client retry submission is pending or unverified");
            }
            const progressSource = String(action.source || "").trim();
            const progressEvidence = retryEvidence;
            if (!progressSource || progressSource === "local-runtime" || progressEvidence.length < 8) {
              throw new Error("Valid progress requires a user or host evidence source and substantive evidence");
            }
            const activeAttemptId = state.task.retryExecution.awaitingOutcomeAttemptId;
            if (activeAttemptId && !action.attemptId) {
              throw new Error("A valid result must identify the submitted retry attempt it completes");
            }
            if (action.attemptId && action.attemptId !== activeAttemptId) {
              throw new Error("The progress result does not match the current submitted retry attempt");
            }
            if (activeAttemptId) {
              const activeAttempt = retryExecution.attempts.find((attempt) => attempt.attemptId === activeAttemptId);
              if (!activeAttempt || activeAttempt.status !== "submitted" || activeAttempt.outcomeRecorded) {
                throw new Error("The valid progress result does not match an outstanding submitted retry");
              }
              activeAttempt.outcomeRecorded = true;
              activeAttempt.outcome = "valid-progress";
              activeAttempt.outcomeSource = progressSource;
              activeAttempt.outcomeEvidence = progressEvidence;
            }
            state.task.retryCount += 1;
            state.task.consecutiveInvalidRetries = 0;
            state.task.retryReasons = [];
            state.task.retryExecution = {
              ...state.task.retryExecution,
              status: "idle",
              cycleId: state.task.retryExecution.cycleId + 1,
              submittedRetryCount: 0,
              completedRetryCount: 0,
              awaitingOutcomeAttemptId: null,
              attemptId: null,
              retryNumber: null,
              ownerPid: null,
              taskId: state.task.taskId,
              startedAt: null,
              completedAt: null,
              source: null,
              evidence: null,
              definitelyNotSubmitted: false,
              error: null
            };
          } else {
            const reason = retryEvidence;
            const evidenceSource = String(action.source || "").trim();
            if (reason.length < 8 || !evidenceSource || evidenceSource === "local-runtime") {
              throw new Error("An ineffective retry requires a substantive reason and an external evidence source");
            }
            const retryExecution = state.task.retryExecution;
            if (retryExecution.status === "pending" || retryExecution.status === "submission-unverified") {
              throw new Error("An ineffective outcome cannot be counted while a client retry submission is pending or unverified");
            }
            const activeAttempt = retryExecution.attempts.find((attempt) =>
              attempt.attemptId === retryExecution.awaitingOutcomeAttemptId);
            if (retryExecution.submittedRetryCount > 0 && !action.attemptId) {
              throw new Error("A retry result must identify the submitted retry attempt it completes");
            }
            const attemptId = action.attemptId ?? retryExecution.awaitingOutcomeAttemptId;
            if (retryExecution.awaitingOutcomeAttemptId) {
              if (attemptId !== retryExecution.awaitingOutcomeAttemptId || !activeAttempt) {
                throw new Error("The ineffective result must match the current submitted retry attempt");
              }
              if (activeAttempt.outcomeRecorded) {
                throw new Error("The ineffective result for this retry attempt was already counted");
              }
              if (activeAttempt.status !== "submitted") {
                throw new Error("Only a host-confirmed submitted retry can receive an execution result");
              }
              activeAttempt.outcomeRecorded = true;
              activeAttempt.outcome = "ineffective";
              activeAttempt.outcomeSource = evidenceSource;
              activeAttempt.outcomeEvidence = reason;
              state.task.retryExecution.completedRetryCount += 1;
              state.task.retryExecution.awaitingOutcomeAttemptId = null;
              state.task.retryExecution.status = "outcome-recorded";
            } else if (action.attemptId) {
              throw new Error("No submitted retry is awaiting the supplied attempt ID");
            }
            state.task.retryCount += 1;
            state.task.consecutiveInvalidRetries += 1;
            state.task.retryReasons.push({ reason, source: evidenceSource, recordedAt: timestamp(now) });
            state.task.retryReasons = state.task.retryReasons.slice(-INVALID_RETRIES_BEFORE_HANDOFF);
          }
          const hasRetryAdapter = typeof this.retryAdapter?.submitRetry === "function";
          const handoffThresholdMet = hasRetryAdapter
            ? state.task.retryExecution.completedRetryCount >= INVALID_RETRIES_BEFORE_HANDOFF
            : state.task.consecutiveInvalidRetries >= INVALID_RETRIES_BEFORE_HANDOFF;
          if (!action.validProgress && handoffThresholdMet
              && state.handoff.status === "idle") {
            createReport(state, now);
            if (state.handoff.report.status === "ready") {
              state.task.consecutiveInvalidRetries = 0;
            }
          }
          break;
        }
        case "handoff.generate": {
          createReport(state, now);
          break;
        }
        case "handoff.retry": {
          if (state.handoff.status !== "failed" || state.handoff.creation.definitelyNotCreated !== true) {
            throw new Error("A handoff retry requires evidence that the previous new-session attempt definitely did not create a session");
          }
          state.handoff.status = "report-ready";
          state.handoff.creationAttemptCount = 0;
          state.handoff.creationAttemptId = null;
          state.handoff.creationAttemptOwnerPid = null;
          state.handoff.creation = unavailable();
          state.handoff.delivery = unavailable();
          state.handoff.evidence.push({ status: "retry-reset", source: "local-runtime", attemptedAt: timestamp(now), detail: "上一轮有证据确认未创建会话，允许安全重试。" });
          break;
        }
        default:
          throw new Error(`Unknown runtime action: ${action.type}`);
      }
      return { state };
    }, true);
    if (action.type === "retry.record" && action.validProgress === false
        && result.handoff.report.status !== "ready"
        && result.task.consecutiveInvalidRetries > 0
        && result.task.retryExecution.completedRetryCount < INVALID_RETRIES_BEFORE_HANDOFF
        && result.task.retryExecution.submittedRetryCount < INVALID_RETRIES_BEFORE_HANDOFF) {
      return this.attemptRetry();
    }
    if (["retry.record", "handoff.retry"].includes(action.type) && result.handoff.report.status === "ready") {
      return this.attemptHandoff();
    }
    return result;
  }

  async recordHostObservation(snapshot, { source, inspection = false } = {}) {
    if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
      throw new TypeError("A host snapshot object is required");
    }
    if (typeof source !== "string" || source.trim().length === 0 || source === "local-runtime") {
      throw new TypeError("A non-local source must identify the host observation provider");
    }
    return this.#mutate((state, now) => {
      refreshDeadline(state, now);
      const observedAt = now;
      setObservable(state.host.connection, snapshot.connection ?? null, source, observedAt);
      setObservable(state.host.sessionId, snapshot.sessionId ?? null, source, observedAt);
      // The session list comes from an explicit page-target enumeration. Other
      // host snapshots often contain only connection, route, or task fields and
      // must not erase the most recent visible-session observation.
      if (Object.hasOwn(snapshot, "openSessionIds")) {
        setObservable(state.host.openSessionIds,
          Array.isArray(snapshot.openSessionIds)
            ? [...new Set(snapshot.openSessionIds.filter((id) => typeof id === "string" && id.length > 0))]
            : null,
          source,
          observedAt);
      }
      if (Object.hasOwn(snapshot, "clientStatus")) {
        setObservable(state.host.clientStatus, snapshot.clientStatus ?? null, source, observedAt);
      }
      setObservable(state.team.currentSessionId, snapshot.sessionId ?? null, source, observedAt);
      if (Object.hasOwn(snapshot, "agentCount")) {
        setObservable(state.team.agentCount, Number.isFinite(snapshot.agentCount) ? Math.max(0, Math.floor(snapshot.agentCount)) : null, source, observedAt);
      }
      setObservable(state.host.generation, snapshot.generation ?? null, source, observedAt);
      setObservable(state.host.model, snapshot.model ?? null, source, observedAt);
      setObservable(state.host.reasoning, snapshot.reasoning ?? null, source, observedAt);
      setObservable(state.host.permissions, snapshot.permissions ?? null, source, observedAt);
      setObservable(state.host.taskStatus, snapshot.taskStatus ?? null, source, observedAt);
      const metricFields = ["rounds", "steps", "tokensPerSecond", "tokenUsage", "cacheHitRate", "contextUsage"];
      for (const field of metricFields) {
        setObservable(state.host.metrics[field], snapshot.metrics?.[field] ?? null, source, observedAt);
      }
      if (Array.isArray(snapshot.openSessionIds)) {
        const observedIds = new Set(snapshot.openSessionIds.filter((id) => typeof id === "string"));
        for (const role of state.team.roles) {
          const boundSessionId = role.sessionId.value;
          role.availability = boundSessionId
            ? { value: observedIds.has(boundSessionId), status: "observed", source, observedAt: timestamp(observedAt) }
            : unavailable();
        }
      } else if (Object.hasOwn(snapshot, "openSessionIds")) {
        for (const role of state.team.roles) {
          role.availability = role.sessionId.value
            ? unavailable(source, timestamp(observedAt))
            : unavailable();
        }
      }
      // Keep role availability tied to the last explicit session enumeration.
      for (const field of ["taskMemory", "handoffMemory", "contextRetention"]) {
        setObservable(state.memory[field], snapshot.memory?.[field] ?? null, source, observedAt);
      }
      const observation = {
        taskStatus: clone(state.host.taskStatus),
        sessionId: clone(state.host.sessionId),
        source,
        observedAt: timestamp(observedAt),
        error: snapshot.error ? String(snapshot.error).slice(0, 500) : null
      };
      state.host.observations.push(observation);
      if (state.host.observations.length > MAX_OBSERVATIONS) {
        state.host.observations.splice(0, state.host.observations.length - MAX_OBSERVATIONS);
      }
      if (inspection && state.task.status === "running") {
        const dueCount = countDueInspections(state, now);
        if (dueCount === 0) throw new Error("The next scheduled inspection is not due yet");
        const observedConnected = state.host.connection.status === "observed" && state.host.connection.value === true;
        const identifiesSession = state.task.selectedSessionId
          && state.host.sessionId.status === "observed"
          && state.host.sessionId.value === state.task.selectedSessionId;
        const hasTaskStatus = state.host.taskStatus.status === "observed"
          && ["running", "idle", "stopped", "completed"].includes(String(state.host.taskStatus.value));
        const successful = observedConnected && identifiesSession && hasTaskStatus && !snapshot.error;
        state.task.inspectionCount += dueCount;
        if (successful) {
          state.task.successfulInspections += 1;
          state.task.missedInspections += dueCount - 1;
        } else {
          state.task.missedInspections += dueCount;
        }
        state.task.lastInspection = {
          status: successful ? "observed" : "missed",
          source,
          observedAt: timestamp(observedAt),
          detail: successful
            ? "宿主快照已记录"
            : String(snapshot.error || "宿主连接或巡检回执不可用"),
          handledCount: dueCount
        };
        advanceNextInspection(state, now);
      }
      if (["running", "paused"].includes(state.task.status)
          && snapshot.taskCompleted === true
          && String(snapshot.completionEvidence || "").trim().length >= 8) {
        if (Array.isArray(snapshot.completedItems) && Array.isArray(snapshot.pendingItems)
            && (snapshot.completedItems.length > 0 || snapshot.pendingItems.length > 0)) {
          setTaskProgress(state, {
            completedItems: snapshot.completedItems,
            pendingItems: snapshot.pendingItems,
            evidence: snapshot.completionEvidence,
            source
          }, observedAt);
        }
        state.task.status = "completed";
        state.task.stopReason = "host-completion-marker";
        state.task.stoppedAt = timestamp(observedAt);
        state.task.nextInspectionAt = null;
        state.task.consecutiveInvalidRetries = 0;
        state.task.retryReasons = [];
      }
      return { state };
    }, true);
  }

  async claimTeamDispatchBatch({ batchId, mode, roleIds, objective, outputDirectory, reportSignature, sourceSessionId = null, markers = {} } = {}) {
    if (typeof batchId !== "string" || !batchId.trim()) throw new TypeError("A team dispatch batch ID is required");
    if (!["separate-sessions", "same-session", "app-server"].includes(mode)) throw new TypeError("Unknown team dispatch mode");
    if (!Array.isArray(roleIds) || roleIds.length === 0
        || roleIds.some((roleId) => typeof roleId !== "string" || !TEAM_ROLES.some((role) => role.id === roleId))
        || new Set(roleIds).size !== roleIds.length) {
      throw new TypeError("A unique list of supported team role IDs is required");
    }
    if (typeof reportSignature !== "string" || !/^[a-f0-9]{64}$/i.test(reportSignature)) {
      throw new TypeError("A SHA-256 dynamic report signature is required");
    }
    if (mode !== "app-server" && (typeof sourceSessionId !== "string" || !/^[a-z\d_-]{8,}$/i.test(sourceSessionId))) {
      throw new TypeError("A verified source session ID is required for CDP dispatch modes");
    }
    if (mode === "app-server" && sourceSessionId !== null && sourceSessionId !== undefined
        && (typeof sourceSessionId !== "string" || !/^[a-z\d_-]{8,}$/i.test(sourceSessionId))) {
      throw new TypeError("An optional App Server source thread ID must be valid when supplied");
    }
    if (typeof objective !== "string" || objective.trim().length < 8 || objective.trim().length > 4000) {
      throw new TypeError("A shared team objective between 8 and 4000 characters is required");
    }
    if (typeof outputDirectory !== "string" || !outputDirectory.trim() || outputDirectory.trim().length > 1000) {
      throw new TypeError("A shared team output directory is required");
    }
    return this.#mutate((state, now) => {
      assertFeatureEnabled(state, "team");
      if (state.team.enabled.value !== true) throw new Error("Team collaboration is not enabled");
      const currentSignature = createHash("sha256").update(JSON.stringify(state.task.dynamicReport ?? null)).digest("hex");
      if (currentSignature !== reportSignature) throw new Error("The shared dynamic report changed before role dispatch claimed it");
      const roles = roleIds.map((roleId) => state.team.roles.find((item) => item.id === roleId));
      if (roles.some((role) => !role || role.enabled.value !== true)) throw new Error("Every dispatched role must be enabled");
      if (roles.some((role) => ["pending", "unverified"].includes(role.dispatch?.status))) {
        throw new Error("A selected role has a pending or unverified dispatch that needs review");
      }
      if (roles.some((role) => role.dispatch?.status === "delivered" && role.dispatch.reportSignature === reportSignature)) {
        throw new Error("A selected role already received this exact dynamic report");
      }
      for (const role of roles) {
        const dispatchId = `${batchId}:${role.id}`;
        role.dispatch = {
          status: "pending",
          mode,
          dispatchId,
          taskId: batchId,
          objective: objective.trim(),
          outputDirectory: outputDirectory.trim(),
          reportSignature,
          marker: typeof markers[role.id] === "string" ? markers[role.id] : null,
          sourceSessionId,
          sessionId: null,
          source: "local-runtime-team-dispatch",
          evidence: null,
          startedAt: timestamp(now),
          completedAt: null,
          definitelyNotCreated: false,
          definitelyNotDelivered: false
        };
      }
      recordTeamEvent(state, "team-dispatch-started", {
        batchId,
        mode,
        roleIds,
        reportSignature,
        sourceSessionId
      }, now);
      return { state };
    }, true);
  }

  async claimTeamRoleDispatch({ roleId, dispatchId, taskId, reportSignature, sourceSessionId = null } = {}) {
    if (typeof roleId !== "string" || !TEAM_ROLES.some((role) => role.id === roleId)) {
      throw new TypeError("A supported team role ID is required");
    }
    if (typeof dispatchId !== "string" || !dispatchId.trim()) throw new TypeError("A dispatch ID is required");
    if (typeof taskId !== "string" || !taskId.trim()) throw new TypeError("An active task ID is required");
    if (typeof reportSignature !== "string" || !/^[a-f0-9]{64}$/i.test(reportSignature)) {
      throw new TypeError("A SHA-256 dynamic report signature is required");
    }
    return this.#mutate((state, now) => {
      assertFeatureEnabled(state, "team");
      if (state.task.taskId !== taskId || state.task.dynamicReport?.taskId !== taskId) {
        throw new Error("The dynamic report changed before the role dispatch could start");
      }
      if (state.team.enabled.value !== true) throw new Error("Team collaboration is not enabled");
      const role = state.team.roles.find((item) => item.id === roleId);
      if (!role || role.enabled.value !== true) throw new Error("The selected team role is not enabled");
      const previous = role.dispatch || { status: "idle", taskId: null };
      if (previous.status === "pending" || previous.status === "unverified") {
        throw new Error("This role already has a pending or unverified session dispatch");
      }
      if (previous.status === "delivered" && previous.taskId === taskId) {
        throw new Error("This role already received the dynamic report for the current task");
      }
      const startedAt = timestamp(now);
      role.dispatch = {
        status: "pending",
        dispatchId,
        taskId,
        reportSignature,
        sourceSessionId: typeof sourceSessionId === "string" && sourceSessionId.trim() ? sourceSessionId.trim() : null,
        sessionId: null,
        source: "local-runtime-role-dispatch",
        evidence: null,
        startedAt,
        completedAt: null,
        definitelyNotCreated: false
      };
      recordTeamEvent(state, "role-dispatch-started", { roleId, dispatchId, taskId, reportSignature, sourceSessionId: role.dispatch.sourceSessionId }, now);
      return { state };
    }, true);
  }

  async finishTeamRoleDispatch({ roleId, dispatchId, taskId, status, sessionId = null, threadId = null, turnId = null, executionStatus = "idle", resultFile = null, resultSummary = null, source, evidence, definitelyNotCreated = false, definitelyNotDelivered = false } = {}) {
    if (typeof roleId !== "string" || !TEAM_ROLES.some((role) => role.id === roleId)) {
      throw new TypeError("A supported team role ID is required");
    }
    if (typeof dispatchId !== "string" || !dispatchId.trim() || typeof taskId !== "string" || !taskId.trim()) {
      throw new TypeError("A dispatch ID and task ID are required");
    }
    if (!["delivered", "failed", "unverified"].includes(status)) throw new TypeError("Unknown role dispatch status");
    if (typeof source !== "string" || !source.trim() || source === "local-runtime") {
      throw new TypeError("A host dispatch source is required");
    }
    if (typeof evidence !== "string" || evidence.trim().length < 8) throw new Error("Role dispatch evidence must be at least 8 characters");
    if (status === "delivered" && (typeof sessionId !== "string" || !/^[a-z\d_-]{8,}$/i.test(sessionId))) {
      throw new Error("A delivered role dispatch requires a verified session ID");
    }
    return this.#mutate((state, now) => {
      const role = state.team.roles.find((item) => item.id === roleId);
      if (!role || role.dispatch?.dispatchId !== dispatchId || role.dispatch.taskId !== taskId || role.dispatch.status !== "pending") {
        return { state };
      }
      if (status === "failed" && definitelyNotCreated !== true
          && !(role.dispatch.mode === "same-session" && definitelyNotDelivered === true)) {
        throw new Error("A failed role dispatch is retryable only when no new session or message was created");
      }
      const completedAt = timestamp(now);
      role.dispatch = {
        ...role.dispatch,
        status,
        sessionId: status === "delivered" ? sessionId : null,
        source,
        evidence: evidence.trim().slice(0, 1000),
        completedAt,
        definitelyNotCreated: status === "failed" && definitelyNotCreated === true,
        definitelyNotDelivered: status === "failed" && definitelyNotDelivered === true,
        executionStatus: ["idle", "running", "completed", "failed", "interrupted", "blocked", "unverified"].includes(executionStatus) ? executionStatus : "unverified",
        threadId: typeof threadId === "string" && threadId.trim() ? threadId.trim().slice(0, 256) : null,
        turnId: typeof turnId === "string" && turnId.trim() ? turnId.trim().slice(0, 256) : null,
        resultFile: typeof resultFile === "string" && resultFile.trim() ? resultFile.trim().slice(0, 1000) : null,
        resultSummary: typeof resultSummary === "string" && resultSummary.trim() ? resultSummary.trim().slice(0, 2000) : null,
        executionError: null,
        executionStartedAt: executionStatus === "running" ? timestamp(now) : null,
        executionCompletedAt: executionStatus === "completed" ? timestamp(now) : null
      };
      if (status === "delivered") {
        role.sessionId = localValue(sessionId, now);
        role.availability = unavailable();
      }
      recordTeamEvent(state, `role-dispatch-${status}`, {
        roleId,
        dispatchId,
        taskId,
        sessionId: role.dispatch.sessionId,
        source,
        evidence: role.dispatch.evidence
      }, now);
      return { state };
    }, true);
  }

  async updateTeamRoleExecution({ roleId, dispatchId, taskId, executionStatus, threadId = null, turnId = null, resultFile = null, resultSummary = null, error = null } = {}) {
    const allowed = new Set(["running", "completed", "failed", "interrupted", "blocked", "unverified"]);
    if (typeof roleId !== "string" || !TEAM_ROLES.some((role) => role.id === roleId)) throw new TypeError("A supported team role ID is required");
    if (typeof dispatchId !== "string" || !dispatchId.trim() || typeof taskId !== "string" || !taskId.trim()) throw new TypeError("A dispatch ID and task ID are required");
    if (!allowed.has(executionStatus)) throw new TypeError("Unknown team execution status");
    return this.#mutate((state, now) => {
      const role = state.team.roles.find((item) => item.id === roleId);
      if (!role || role.dispatch?.dispatchId !== dispatchId || role.dispatch.taskId !== taskId
          || !["delivered", "pending", "unverified"].includes(role.dispatch.status)) return { state };
      role.dispatch.executionStatus = executionStatus;
      if (typeof threadId === "string" && threadId.trim()) role.dispatch.threadId = threadId.trim().slice(0, 256);
      if (typeof turnId === "string" && turnId.trim()) role.dispatch.turnId = turnId.trim().slice(0, 256);
      if (role.dispatch.status === "pending" && role.dispatch.threadId && role.dispatch.turnId) {
        role.dispatch.status = "delivered";
        role.dispatch.sessionId = role.dispatch.threadId;
        role.dispatch.source = "codex-app-server-reconciled";
        role.dispatch.evidence = "已从角色执行回执补全 App Server thread/turn 身份；角色轮次已被宿主接受。";
        role.dispatch.completedAt = timestamp(now);
        role.sessionId = localValue(role.dispatch.sessionId, now);
      }
      if (typeof resultFile === "string" && resultFile.trim()) role.dispatch.resultFile = resultFile.trim().slice(0, 1000);
      if (typeof resultSummary === "string" && resultSummary.trim()) role.dispatch.resultSummary = resultSummary.trim().slice(0, 2000);
      if (typeof error === "string" && error.trim()) role.dispatch.executionError = error.trim().slice(0, 1000);
      if (executionStatus === "running" && !role.dispatch.executionStartedAt) role.dispatch.executionStartedAt = timestamp(now);
      if (["completed", "failed", "interrupted", "blocked"].includes(executionStatus)) role.dispatch.executionCompletedAt = timestamp(now);
      recordTeamEvent(state, `role-execution-${executionStatus}`, {
        roleId,
        dispatchId,
        taskId,
        threadId: role.dispatch.threadId,
        turnId: role.dispatch.turnId,
        resultFile: role.dispatch.resultFile,
        error: role.dispatch.executionError
      }, now);
      return { state };
    }, true);
  }

  async recordAppServerSnapshot(snapshot) {
    if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) throw new TypeError("An App Server snapshot object is required");
    const connected = snapshot.connection === "connected";
    const account = snapshot.account && typeof snapshot.account === "object" ? snapshot.account : {};
    const usage = snapshot.usage && typeof snapshot.usage === "object" ? snapshot.usage : {};
    const usageSummary = usage.summary && typeof usage.summary === "object" ? usage.summary : {};
    const rawLifetimeTokens = usageSummary.lifetimeTokens;
    const lifetimeTokens = typeof rawLifetimeTokens === "number" || (typeof rawLifetimeTokens === "string" && /^\d+$/.test(rawLifetimeTokens))
      ? Number(rawLifetimeTokens)
      : null;
    const validLifetimeTokens = Number.isSafeInteger(lifetimeTokens) && lifetimeTokens >= 0 ? lifetimeTokens : null;
    const source = "codex-app-server";
    return this.#mutate((state, now) => {
      const observedAt = timestamp(now);
      const appServer = state.host.appServer;
      const previousConnection = appServer.connection?.value === true;
      setObservable(appServer.connection, connected ? true : null, source, observedAt);
      setObservable(appServer.commandSource, typeof snapshot.commandSource === "string" ? snapshot.commandSource : null, source, observedAt);
      setObservable(appServer.version, connected && typeof snapshot.version === "string" ? snapshot.version : null, source, observedAt);
      const authMode = typeof account.authMode === "string"
        ? account.authMode
        : account.type === "apiKey" ? "apikey" : null;
      setObservable(appServer.authMode, connected ? authMode : null, source, observedAt);
      if (snapshot.providerConfig && typeof snapshot.providerConfig === "object" && !Array.isArray(snapshot.providerConfig)) {
        setObservable(appServer.providerConfig, snapshot.providerConfig, "codex-config", observedAt);
      }
      setObservable(appServer.planType, connected && typeof account.planType === "string" ? account.planType : null, source, observedAt);
      setObservable(appServer.rateLimits, connected && snapshot.rateLimits && typeof snapshot.rateLimits === "object" ? snapshot.rateLimits : null, source, observedAt);
      setObservable(appServer.usage, connected && snapshot.usage && typeof snapshot.usage === "object" ? snapshot.usage : null, source, observedAt);
      setObservable(appServer.threads, connected && Array.isArray(snapshot.threads) ? snapshot.threads : null, source, observedAt);
      setObservable(appServer.loadedThreadIds, connected && Array.isArray(snapshot.loadedThreadIds) ? snapshot.loadedThreadIds : null, source, observedAt);
      const selectedThread = connected && snapshot.selectedThread && typeof snapshot.selectedThread === "object" ? snapshot.selectedThread : null;
      setObservable(appServer.selectedThread, selectedThread, source, observedAt);
      if (selectedThread && typeof selectedThread.model === "string" && selectedThread.model.trim()) {
        setObservable(state.host.model, selectedThread.model.trim(), source, observedAt);
      } else if (!connected && state.host.model?.source === source) {
        setObservable(state.host.model, null, source, observedAt);
      }
      if (selectedThread && typeof selectedThread.reasoningEffort === "string" && selectedThread.reasoningEffort.trim()) {
        setObservable(state.host.reasoning, selectedThread.reasoningEffort.trim(), source, observedAt);
      } else if (!connected && state.host.reasoning?.source === source) {
        setObservable(state.host.reasoning, null, source, observedAt);
      }
      setObservable(appServer.lastEventAt, connected && typeof snapshot.lastEventAt === "string" ? snapshot.lastEventAt : null, source, observedAt);
      setObservable(appServer.errors, snapshot.errors && typeof snapshot.errors === "object" ? snapshot.errors : null, source, observedAt);
      setObservable(state.host.metrics.tokenUsage, connected ? validLifetimeTokens : null, source, observedAt);
      if (connected && Array.isArray(snapshot.loadedThreadIds)) {
        const loaded = new Set(snapshot.loadedThreadIds);
        for (const role of state.team.roles) {
          const threadId = role.dispatch?.threadId;
          if (threadId) role.availability = {
            value: loaded.has(threadId),
            status: "observed",
            source,
            observedAt
          };
        }
      } else if (!connected) {
        for (const role of state.team.roles) {
          if (role.dispatch?.threadId) {
            role.availability = unavailable(source, observedAt);
            if (role.dispatch.executionStatus === "running") {
              role.dispatch.executionStatus = "unverified";
              role.dispatch.executionError = "Codex App Server 连接中断；当前线程执行状态尚未重新核验。";
            }
          }
        }
      }
      if (previousConnection !== connected) {
        recordTeamEvent(state, connected ? "codex-app-server-connected" : "codex-app-server-disconnected", {
          version: connected ? snapshot.version || null : null,
          errors: connected ? snapshot.errors || {} : snapshot.errors || {}
        }, now);
      }
      return { persist: true };
    }, true);
  }

  async recordProviderConfig(config) {
    if (!config || typeof config !== "object" || Array.isArray(config)) throw new TypeError("A Provider configuration snapshot is required");
    return this.#mutate((state, now) => {
      setObservable(state.host.appServer.providerConfig, config, "codex-provider-manager", timestamp(now));
      return { persist: true };
    }, true);
  }
  async recordLocalTelemetry(snapshot) {
    if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
      throw new TypeError("A local telemetry snapshot object is required");
    }
    const source = typeof snapshot.source === "string" ? snapshot.source : "unavailable";
    return this.#mutate((state, now) => {
      const observedAt = Number.isFinite(snapshot.observedAt) ? snapshot.observedAt : now;
      const telemetry = state.host.localTelemetry;
      setObservable(telemetry.threadId, snapshot.threadId ?? null, source, observedAt);
      setObservable(telemetry.confidence, snapshot.confidence ?? null, source, observedAt);
      setObservable(telemetry.source, snapshot.source ?? null, source, observedAt);
      setObservable(telemetry.detail, snapshot.detail ?? null, source, observedAt);
      for (const field of ["rounds", "steps", "tokensPerSecond", "tokenUsage", "cacheHitRate", "contextUsage"]) {
        setObservable(telemetry.metrics[field], snapshot.metrics?.[field] ?? null, source, observedAt);
      }
      return { persist: true };
    });
  }

  async recordHandoffReplyObservation({ taskId, sessionId, report, observation }) {
    if (typeof taskId !== "string" || !taskId || typeof sessionId !== "string" || !sessionId) {
      throw new TypeError("taskId and sessionId are required for a handoff reply observation");
    }
    if (!observation || typeof observation !== "object" || Array.isArray(observation)) {
      throw new TypeError("A handoff reply observation object is required");
    }
    const allowedValues = new Set(["unavailable", "awaiting", "responding", "responded"]);
    if (!allowedValues.has(observation.value)) throw new TypeError("Unknown handoff reply status");
    return this.#mutate((state, now) => {
      if (state.task.taskId !== taskId
          || state.handoff.status !== "delivered"
          || state.handoff.newSessionId !== sessionId
          || state.handoff.report?.status !== "ready"
          || state.handoff.report.content !== report) return { state };
      const source = typeof observation.source === "string" ? observation.source.trim() : "";
      const evidence = typeof observation.evidence === "string" ? observation.evidence.trim() : "";
      if (observation.value !== "unavailable" && (!source || source === "local-runtime" || evidence.length < 8)) {
        throw new Error("A readable handoff reply status requires host evidence and a non-local source");
      }
      state.handoff.replyStatus = observation.value === "unavailable"
        ? { value: "unavailable", status: "unavailable", source: source || null, observedAt: timestamp(now), evidence: evidence || null }
        : { value: observation.value, status: "observed", source, observedAt: timestamp(now), evidence };
      return { state };
    }, true);
  }

  async recordDetectedInterruption({ taskId, sessionId, source, evidence, previousGeneration, generation = "idle", observedAt = null, preflight = {} } = {}) {
    if (typeof taskId !== "string" || !taskId.trim()) throw new TypeError("taskId is required");
    if (typeof sessionId !== "string" || !sessionId.trim()) throw new TypeError("sessionId is required");
    if (typeof source !== "string" || !source.trim() || source === "local-runtime") {
      throw new TypeError("A non-local interruption source is required");
    }
    if (typeof evidence !== "string" || evidence.trim().length < 8) {
      throw new TypeError("Interruption evidence must contain at least 8 characters");
    }
    if (previousGeneration !== "running" || !["idle", "stopped", "completed"].includes(generation)) {
      return this.snapshot();
    }
    const preflightKeys = ["targetVisible", "sessionMatches", "taskActive", "generationStopped", "composerEmpty", "sendAvailable"];
    if (preflightKeys.some((key) => preflight[key] !== true)) return this.snapshot();
    return this.#mutate((state, now) => {
      if (state.task.taskId !== taskId
          || state.task.status !== "running"
          || state.task.selectedSessionId !== sessionId
          || !Number.isFinite(Date.parse(state.task.deadlineAt))
          || now >= Date.parse(state.task.deadlineAt)
          || state.host.connection.status !== "observed"
          || state.host.connection.value !== true
          || state.host.sessionId.value !== sessionId
          || !Array.isArray(state.host.openSessionIds.value)
          || !state.host.openSessionIds.value.includes(sessionId)
          || state.host.generation.value !== generation) return { state };
      if (state.task.retryExecution?.awaitingOutcomeAttemptId
          || ["pending", "submission-unverified"].includes(state.task.retryExecution?.status)
          || state.task.consecutiveInvalidRetries >= INVALID_RETRIES_BEFORE_HANDOFF) return { state };
      const key = `${taskId}:${sessionId}:${observedAt || timestamp(now)}`;
      if (state.task.lastInterruptionKey === key) return { state };
      state.task.lastInterruptionKey = key;
      state.task.retryCount += 1;
      state.task.consecutiveInvalidRetries += 1;
      state.task.retryReasons.push({
        reason: evidence.trim().slice(0, 1000),
        source: source.trim(),
        recordedAt: timestamp(now),
        kind: "inspection-interruption",
        taskId,
        sessionId,
        observedAt: observedAt || timestamp(now)
      });
      state.task.retryReasons = state.task.retryReasons.slice(-INVALID_RETRIES_BEFORE_HANDOFF);
      return { state };
    }, true);
  }

  async createHandoffReport() {
    return this.dispatch({ type: "handoff.generate" });
  }

  async attemptRetry({ explicitRetry = false } = {}) {
    if (typeof explicitRetry !== "boolean") throw new TypeError("explicitRetry must be a boolean");
    let state = await this.snapshot();
    if (!isFeatureEnabled(state, "monitor")) {
      if (explicitRetry) throw new Error("The monitor feature is disabled in local settings");
      return this.#setRetryExecutionUnavailable("本地巡检功能已关闭，未发送继续消息。", "stopped");
    }
    if (!["running", "paused"].includes(state.task.status) || state.task.remainingMs <= 0) {
      return this.#setRetryExecutionUnavailable("任务已完成、暂停失效或超时，未发送继续消息。", "stopped");
    }
    const retryNumber = state.task.consecutiveInvalidRetries;
    const execution = state.task.retryExecution;
    const availableRetryNumber = execution.submittedRetryCount + 1;
    if (retryNumber < 1 || availableRetryNumber > INVALID_RETRIES_BEFORE_HANDOFF) {
      if (explicitRetry) throw new Error(`Continuation messages are limited to ${INVALID_RETRIES_BEFORE_HANDOFF} per retry cycle`);
      return state;
    }

    const current = execution;
    if (current.status === "pending") {
      if (explicitRetry) {
        throw new Error("An explicit retry requires adapter evidence that the previous message was definitely not submitted");
      }
      const pendingDurationMs = state.clockHighWaterMs - Date.parse(current.startedAt);
      if (pendingDurationMs >= this.retryAdapterTimeoutMs) {
        return this.#finishRetrySubmission({
          attemptId: current.attemptId,
          taskId: current.taskId,
          status: "submission-unverified",
          error: "客户端续发适配器超过等待时限，消息是否发送无法确认。"
        });
      }
      if (this.#isProcessAlive(current.ownerPid)) return state;
      return this.#finishRetrySubmission({
        attemptId: current.attemptId,
        taskId: state.task.taskId,
        status: "submission-unverified",
        error: "上次客户端续发进程已退出，消息是否发送无法确认。"
      });
    }
    if (explicitRetry && (current.status !== "failed" || current.definitelyNotSubmitted !== true)) {
      throw new Error("An explicit retry requires adapter evidence that the previous message was definitely not submitted");
    }
    if (current.status === "submission-unverified" || current.status === "submitted-after-stop") return state;
    if (!explicitRetry && current.status === "failed") return state;
    if (!explicitRetry && current.status === "submitted" && current.cycleId === execution.cycleId) return state;

    const adapter = this.retryAdapter;
    if (!adapter || typeof adapter.submitRetry !== "function") {
      return this.#setRetryExecutionUnavailable("当前没有客户端续发适配器，保留给桌面进程接续。", "attempt-unavailable", retryNumber);
    }

    const attemptId = randomUUID();
    const expectedTaskId = state.task.taskId;
    const expectedCycleId = execution.cycleId;
    const expectedInvalidRetryCount = retryNumber;
    const expectedSubmittedRetryCount = execution.submittedRetryCount;
    state = await this.#mutate((currentState, now) => {
      if (currentState.task.taskId !== expectedTaskId
          || !["running", "paused"].includes(currentState.task.status)
          || now >= Date.parse(currentState.task.deadlineAt)
          || currentState.task.consecutiveInvalidRetries !== expectedInvalidRetryCount) {
        return { state: currentState };
      }
      const previous = currentState.task.retryExecution;
      if (previous.cycleId !== expectedCycleId || previous.submittedRetryCount !== expectedSubmittedRetryCount) {
        return { state: currentState };
      }
      if (previous.status === "pending"
          || previous.status === "submission-unverified"
          || previous.status === "submitted-after-stop") {
        return { state: currentState };
      }
      if (explicitRetry && (previous.status !== "failed" || previous.definitelyNotSubmitted !== true)) {
        throw new Error("An explicit retry requires adapter evidence that the previous message was definitely not submitted");
      }
      if (!explicitRetry && previous.status === "failed") return { state: currentState };
      if (!explicitRetry && previous.status === "submitted" && previous.cycleId === currentState.task.retryExecution.cycleId) {
        return { state: currentState };
      }
      currentState.task.retryExecution = {
        status: "pending",
        attemptCount: previous.attemptCount + 1,
        cycleId: previous.cycleId,
        submittedRetryCount: previous.submittedRetryCount,
        completedRetryCount: previous.completedRetryCount,
        continuationLimit: previous.continuationLimit,
        awaitingOutcomeAttemptId: null,
        attemptId,
        retryNumber: previous.submittedRetryCount + 1,
        cycleId: currentState.task.retryExecution.cycleId,
        submittedRetryCount: previous.submittedRetryCount,
        ownerPid: process.pid,
        taskId: currentState.task.taskId,
        startedAt: timestamp(now),
        completedAt: null,
        source: null,
        evidence: null,
        definitelyNotSubmitted: false,
        error: null,
        attempts: [
          ...previous.attempts,
          {
            attemptId,
            retryNumber: previous.submittedRetryCount + 1,
            cycleId: currentState.task.retryExecution.cycleId,
            taskId: currentState.task.taskId,
            status: "pending",
            startedAt: timestamp(now),
            completedAt: null,
            source: null,
            evidence: null,
            outcomeRecorded: false,
            outcome: null,
            outcomeSource: null,
            outcomeEvidence: null,
            definitelyNotSubmitted: false,
            error: null
          }
        ].slice(-20)
      };
      return { state: currentState };
    }, true);
    if (state.task.retryExecution.attemptId !== attemptId
        || state.task.retryExecution.status !== "pending") return state;
    if (!["running", "paused"].includes(state.task.status) || state.task.remainingMs <= 0) {
      return this.#finishRetrySubmission({
        attemptId,
        taskId: state.task.taskId,
        status: "stopped",
        error: "任务在提交客户端续发前完成或超时。"
      });
    }

    let outcome;
    const abortController = new AbortController();
    let timeoutHandle;
    try {
      outcome = await Promise.race([
        adapter.submitRetry({
          attemptId,
          taskId: state.task.taskId,
          retryNumber: state.task.retryExecution.retryNumber,
          objective: state.task.objective,
          completedItems: [...state.task.progress.completedItems],
          pendingItems: [...state.task.progress.pendingItems],
          previousSessionId: state.host.sessionId.value,
          deadlineAt: state.task.deadlineAt,
          signal: abortController.signal
        }),
        new Promise((_, reject) => {
          timeoutHandle = setTimeout(() => {
            abortController.abort();
            reject(new Error("client retry adapter timed out"));
          }, this.retryAdapterTimeoutMs);
        })
      ]);
    } catch (error) {
      return this.#finishRetrySubmission({
        attemptId,
        taskId: state.task.taskId,
        status: "submission-unverified",
        error: `客户端续发调用结果无法确认：${String(error.message || error).slice(0, 300)}`
      });
    } finally {
      clearTimeout(timeoutHandle);
    }

    if (outcome?.status === "failed"
        && outcome.definitelyNotSubmitted === true
        && typeof outcome.source === "string"
        && outcome.source.trim().length > 0
        && outcome.source !== "local-runtime"
        && typeof outcome.evidence === "string"
        && outcome.evidence.trim().length >= 8) {
      return this.#finishRetrySubmission({
        attemptId,
        taskId: state.task.taskId,
        status: "failed",
        definitelyNotSubmitted: true,
        source: outcome.source,
        evidence: outcome.evidence
      });
    }
    if (outcome?.status === "submitted"
        && typeof outcome.source === "string"
        && outcome.source.trim().length > 0
        && outcome.source !== "local-runtime"
        && typeof outcome.evidence === "string"
        && outcome.evidence.trim().length >= 8) {
      const submitted = await this.#finishRetrySubmission({
        attemptId,
        taskId: state.task.taskId,
        status: "submitted",
        source: outcome.source,
        evidence: outcome.evidence
      });
      return submitted;
    }
    if (outcome?.status === "failed"
        && typeof outcome.source === "string"
        && outcome.source.trim().length > 0
        && outcome.source !== "local-runtime"
        && typeof outcome.evidence === "string"
        && outcome.evidence.trim().length >= 8
        && outcome.definitelyNotSubmitted === false) {
      return this.#finishRetrySubmission({
        attemptId,
        taskId: state.task.taskId,
        status: "submission-unverified",
        source: outcome.source,
        evidence: outcome.evidence,
        error: "客户端适配器未能证明消息一定未发送。"
      });
    }
    return this.#finishRetrySubmission({
      attemptId,
      taskId: state.task.taskId,
      status: "submission-unverified",
      error: "客户端适配器未返回可核验的提交结果。"
    });
  }

  async #setRetryExecutionUnavailable(reason, status, retryNumber = null) {
    return this.#mutate((state, now) => {
      const previous = state.task.retryExecution;
      state.task.retryExecution = {
        ...previous,
        status,
        retryNumber,
        attemptId: null,
        ownerPid: null,
        startedAt: null,
        completedAt: timestamp(now),
        source: null,
        evidence: null,
        definitelyNotSubmitted: false,
        error: reason
      };
      return { state };
    }, true);
  }

  async #finishRetrySubmission(outcome) {
    return this.#mutate((state, now) => {
      const execution = state.task.retryExecution;
      if (execution.attemptId !== outcome.attemptId || execution.taskId !== outcome.taskId) return { state };
      if (execution.status !== "pending") return { state };
      let status = outcome.status;
      const taskStopped = !["running", "paused"].includes(state.task.status)
        || now >= Date.parse(state.task.deadlineAt);
      if (taskStopped && status === "submitted") status = "submitted-after-stop";
      else if (taskStopped && status !== "failed") status = "stopped";
      const completedAt = timestamp(now);
      const nextExecution = {
        ...execution,
        status,
        submittedRetryCount: status === "submitted"
          ? execution.submittedRetryCount + 1
          : execution.submittedRetryCount,
        awaitingOutcomeAttemptId: status === "submitted"
          ? outcome.attemptId
          : execution.awaitingOutcomeAttemptId,
        ownerPid: null,
        completedAt,
        source: outcome.source ?? null,
        evidence: outcome.evidence ?? null,
        definitelyNotSubmitted: outcome.definitelyNotSubmitted === true,
        error: outcome.error ?? (taskStopped ? "任务完成或时限到达，未安排后续自动重试。" : null),
        attempts: execution.attempts.map((attempt) => attempt.attemptId === outcome.attemptId
          ? {
              ...attempt,
              status,
              completedAt,
              source: outcome.source ?? null,
              evidence: outcome.evidence ?? null,
              outcomeRecorded: false,
              outcome: null,
              outcomeSource: null,
              outcomeEvidence: null,
              definitelyNotSubmitted: outcome.definitelyNotSubmitted === true,
              error: outcome.error ?? null
            }
          : attempt)
      };
      state.task.retryExecution = nextExecution;
      return { state };
    }, true);
  }

  async attemptHandoff() {
    let state = await this.snapshot();
    if (!isFeatureEnabled(state, "handoff")) return state;
    if (!["report-ready", "attempt-unavailable", "creation-pending", "creation-unverified", "failed", "created-undelivered", "delivery-pending", "delivery-unverified", "delivery-failed", "delivery-manual-review"].includes(state.handoff.status)) {
      throw new Error("A ready handoff report is required before attempting a host handoff");
    }
    if (state.handoff.status === "creation-pending") {
      const startedAt = Date.parse(state.handoff.creation?.observedAt || "");
      const pendingDurationMs = state.clockHighWaterMs - startedAt;
      if (Number.isFinite(startedAt) && pendingDurationMs >= this.handoffAdapterTimeoutMs) {
        return this.#recordHandoffAttempt({
          outcome: "unavailable",
          attemptId: state.handoff.creationAttemptId,
          reason: "会话创建等待超时，宿主操作结果无法确认，需先人工核对客户端。"
        });
      }
      if (this.#isProcessAlive(state.handoff.creationAttemptOwnerPid)) return state;
      return this.#recordHandoffAttempt({
        outcome: "unavailable",
        attemptId: state.handoff.creationAttemptId,
        reason: "上次会话创建调用进程已退出，结果无法核验，需人工检查客户端。"
      });
    }
    if (["creation-unverified", "failed", "delivery-unverified", "delivery-manual-review", "stopped"].includes(state.handoff.status)) return state;
    if (state.handoff.status === "delivery-pending") {
      const deliveryPendingMs = state.clockHighWaterMs - Date.parse(state.handoff.deliveryAttemptStartedAt);
      if (deliveryPendingMs >= this.handoffAdapterTimeoutMs) {
        return this.#recordDeliveryFailure({
          attemptId: state.handoff.deliveryAttemptId,
          outcome: "unverified",
          reason: "报告投递回执等待超时，消息是否送达无法确认。"
        });
      }
      if (this.#isProcessAlive(state.handoff.deliveryAttemptOwnerPid)) return state;
      return this.#recordDeliveryFailure({
        attemptId: state.handoff.deliveryAttemptId,
        outcome: "unverified",
        reason: "上次报告投递进程已退出，消息是否送达无法确认。"
      });
    }
    if (["completed", "expired"].includes(state.task.status)) {
      return this.#stopHandoff("任务完成或巡检时限到达，已停止会话创建和报告投递。");
    }
    const adapter = this.handoffAdapter;
    if (!adapter || typeof adapter.createSession !== "function" || typeof adapter.deliverReport !== "function") {
      return this.#recordHandoffAttempt({
        outcome: "unavailable",
        reason: "当前没有可用的宿主新建会话和投递报告适配器。"
      });
    }

    let sessionId = state.handoff.newSessionId;
    if (!["created-undelivered", "delivery-failed"].includes(state.handoff.status)) {
      if (state.handoff.creationAttemptCount > 0) return state;
      const requestedCreationAttemptId = randomUUID();
      const expectedTaskId = state.task.taskId;
      const expectedHandoffStatus = state.handoff.status;
      const expectedReportCreatedAt = state.handoff.report.createdAt;
      const expectedReportContent = state.handoff.report.content;
      state = await this.#mutate((current) => {
        if (current.task.taskId !== expectedTaskId
            || current.handoff.status !== expectedHandoffStatus
            || current.handoff.creationAttemptCount > 0
            || current.handoff.report?.status !== "ready"
            || current.handoff.report?.createdAt !== expectedReportCreatedAt
            || current.handoff.report?.content !== expectedReportContent) return { state: current };
        current.handoff.creationAttemptCount += 1;
        current.handoff.status = "creation-pending";
        current.handoff.creationAttemptId = requestedCreationAttemptId;
        current.handoff.creationAttemptOwnerPid = process.pid;
        current.handoff.creation = {
          value: null,
          status: "unavailable",
          source: null,
          observedAt: timestamp(normalizeNow(this.now())),
          reason: "正在通过宿主适配器尝试创建新会话。"
        };
        return { state: current };
      }, true);
      if (state.handoff.status !== "creation-pending"
          || state.handoff.creationAttemptId !== requestedCreationAttemptId) return state;
      if (["completed", "expired"].includes(state.task.status)) {
        return this.#stopHandoff("任务完成或巡检时限到达，已停止新会话创建。");
      }
      const attemptId = state.handoff.creationAttemptId;
      let creation;
      try {
        const abortController = new AbortController();
        let timeoutHandle;
        try {
          creation = await Promise.race([
            adapter.createSession({
              taskId: state.task.taskId,
              report: state.handoff.report.content,
              previousSessionId: state.handoff.oldSessionId,
              attemptId,
              signal: abortController.signal
            }),
            new Promise((_, reject) => {
              timeoutHandle = setTimeout(() => {
                abortController.abort();
                reject(new Error("client handoff creation adapter timed out"));
              }, this.handoffAdapterTimeoutMs);
            })
          ]);
        } finally {
          clearTimeout(timeoutHandle);
        }
      } catch (error) {
        return this.#recordHandoffAttempt({
          outcome: "unavailable",
          attemptId,
          reason: `宿主新建会话调用失败：${String(error.message || error).slice(0, 300)}`
        });
      }
      if (creation?.status === "failed") {
        return this.#recordHandoffAttempt({
          outcome: "failed",
          attemptId,
          source: creation.source,
          evidence: creation.evidence,
          definitelyNotCreated: creation.definitelyNotCreated === true
        });
      }
      if (creation?.status !== "created"
          || typeof creation.sessionId !== "string"
          || creation.sessionId.trim().length === 0
          || typeof creation.source !== "string"
          || creation.source.trim().length === 0
          || typeof creation.evidence !== "string"
          || creation.evidence.trim().length < 8) {
        return this.#recordHandoffAttempt({
          outcome: "unavailable",
          attemptId,
          reason: "宿主适配器未返回可核验的新会话创建结果。"
        });
      }
      sessionId = creation.sessionId;
      state = await this.#recordHandoffAttempt({
        outcome: "created",
        attemptId,
        newSessionId: sessionId,
        source: creation.source,
        evidence: creation.evidence
      });
      if (state.handoff.status !== "created-undelivered") return state;
    }
    if (["completed", "expired"].includes(state.task.status)) {
      return this.#stopHandoff("新会话创建期间任务完成或时限到达，已停止报告投递。");
    }

    if (state.handoff.status === "delivery-failed" && state.handoff.delivery.definitelyNotDelivered !== true) {
      return this.#recordDeliveryFailure({
        attemptId: state.handoff.deliveryAttemptId,
        outcome: "unverified",
        reason: "之前的投递失败没有证明消息肯定未送达。"
      });
    }

    const requestedDeliveryAttemptId = randomUUID();
    const expectedTaskId = state.task.taskId;
    const expectedReportCreatedAt = state.handoff.report.createdAt;
    const expectedReportContent = state.handoff.report.content;
    const expectedSessionId = state.handoff.newSessionId;
    const expectedHandoffStatus = state.handoff.status;
    const deliveryClaim = await this.#mutate((current, now) => {
      if (current.task.taskId !== expectedTaskId
          || current.handoff.status !== expectedHandoffStatus
          || current.handoff.report?.status !== "ready"
          || current.handoff.report?.createdAt !== expectedReportCreatedAt
          || current.handoff.report?.content !== expectedReportContent
          || current.handoff.newSessionId !== expectedSessionId
          || !["created-undelivered", "delivery-failed"].includes(current.handoff.status)) return { state: current };
      if (current.handoff.status === "delivery-failed" && current.handoff.delivery.definitelyNotDelivered !== true) {
        return { state: current };
      }
      current.handoff.deliveryAttemptCount += 1;
      current.handoff.deliveryAttemptId = requestedDeliveryAttemptId;
      current.handoff.deliveryAttemptOwnerPid = process.pid;
      current.handoff.deliveryAttemptStartedAt = timestamp(now);
      current.handoff.status = "delivery-pending";
      current.handoff.delivery = {
        value: null,
        status: "unavailable",
        source: null,
        observedAt: timestamp(now),
        reason: "正在通过宿主适配器投递报告。",
        attemptId: current.handoff.deliveryAttemptId
      };
      return { state: current };
    }, true);
    if (deliveryClaim.handoff.status !== "delivery-pending"
        || deliveryClaim.handoff.deliveryAttemptId !== requestedDeliveryAttemptId) return deliveryClaim;
    const deliveryAttemptId = deliveryClaim.handoff.deliveryAttemptId;
    state = deliveryClaim;
    if (["completed", "expired"].includes(state.task.status)) {
      return this.#recordDeliveryFailure({
        attemptId: deliveryAttemptId,
        outcome: "unverified",
        reason: "任务完成或时限到达，未发送报告。"
      });
    }

    let delivery;
    const abortController = new AbortController();
    let timeoutHandle;
    try {
      delivery = await Promise.race([
        adapter.deliverReport({
          taskId: state.task.taskId,
          sessionId,
          report: state.handoff.report.content,
          deadlineAt: state.task.deadlineAt,
          attemptId: deliveryAttemptId,
          signal: abortController.signal
        }),
        new Promise((_, reject) => {
          timeoutHandle = setTimeout(() => {
            abortController.abort();
            reject(new Error("handoff delivery adapter timed out"));
          }, this.handoffAdapterTimeoutMs);
        })
      ]);
    } catch (error) {
      return this.#recordDeliveryFailure({
        attemptId: deliveryAttemptId,
        outcome: "unverified",
        reason: `宿主报告投递调用失败：${String(error.message || error).slice(0, 300)}`
      });
    } finally {
      clearTimeout(timeoutHandle);
    }
    if (delivery?.status === "failed"
        && delivery.definitelyNotDelivered === true
        && typeof delivery.source === "string"
        && delivery.source.trim().length > 0
        && delivery.source !== "local-runtime"
        && typeof delivery.evidence === "string"
        && delivery.evidence.trim().length >= 8) {
      return this.#recordDeliveryFailure({
        attemptId: deliveryAttemptId,
        outcome: "failed-not-delivered",
        definitelyNotDelivered: true,
        source: delivery.source,
        evidence: delivery.evidence
      });
    }
    if (delivery?.status !== "delivered"
        || typeof delivery.source !== "string"
        || delivery.source.trim().length === 0
        || delivery.source === "local-runtime"
        || typeof delivery.evidence !== "string"
        || delivery.evidence.trim().length < 8) {
      return this.#recordDeliveryFailure({
        attemptId: deliveryAttemptId,
        outcome: "unverified",
        source: delivery?.source,
        evidence: delivery?.evidence,
        reason: "宿主适配器未返回可核验的投递结果。"
      });
    }
    return this.#recordHandoffAttempt({
      outcome: "delivered",
      attemptId: deliveryAttemptId,
      newSessionId: sessionId,
      reportDelivered: true,
      source: delivery.source,
      evidence: delivery.evidence
    });
  }

  async #recordHandoffAttempt(action) {
    return this.#mutate((state, now) => {
      if (action.outcome === "delivered") {
        if (action.attemptId !== state.handoff.deliveryAttemptId) {
          throw new Error("The delivery attempt no longer owns the persisted delivery claim");
        }
        if (state.handoff.status !== "delivery-pending") return { state };
      } else if (action.attemptId && action.attemptId !== state.handoff.creationAttemptId) {
        throw new Error("The handoff attempt no longer owns the persisted creation claim");
      }
      this.#applyHandoffAttempt(state, action, now);
      return { state };
    }, true);
  }

  async #recordDeliveryFailure(action) {
    return this.#mutate((state, now) => {
      if (action.attemptId !== state.handoff.deliveryAttemptId) {
        throw new Error("The delivery result no longer owns the persisted delivery claim");
      }
      if (state.handoff.status !== "delivery-pending") return { state };
      const source = String(action.source || "").trim();
      const evidence = String(action.evidence || "").trim();
      if (action.outcome === "failed-not-delivered"
          && action.definitelyNotDelivered === true
          && source && source !== "local-runtime" && evidence.length >= 8) {
        state.handoff.status = state.handoff.deliveryAttemptCount >= MAX_HANDOFF_DELIVERY_ATTEMPTS
          ? "delivery-manual-review"
          : "delivery-failed";
        state.handoff.deliveryManualReviewRequired = state.handoff.status === "delivery-manual-review";
        state.handoff.delivery = {
          value: false,
          status: "observed",
          source,
          observedAt: timestamp(now),
          definitelyNotDelivered: true,
          attemptId: action.attemptId
        };
        state.handoff.evidence.push({ status: "observed", source, attemptedAt: timestamp(now), detail: evidence });
      } else {
        state.handoff.status = "delivery-unverified";
        state.handoff.deliveryManualReviewRequired = true;
        state.handoff.delivery = {
          value: null,
          status: "unavailable",
          source: null,
          observedAt: timestamp(now),
          reason: String(action.reason || "宿主报告投递结果不可读取"),
          lastAttemptSource: source || null,
          lastAttemptEvidence: evidence || null,
          attemptId: action.attemptId
        };
        state.handoff.evidence.push({ status: "unavailable", source: "local-runtime", attemptedAt: timestamp(now), detail: String(action.reason || "") });
      }
      state.handoff.deliveryAttemptOwnerPid = null;
      state.handoff.reportDelivered = false;
      return { state };
    }, true);
  }

  async #stopHandoff(reason) {
    return this.#mutate((state, now) => {
      state.handoff.status = "stopped";
      state.handoff.reportDelivered = false;
      state.handoff.delivery = {
        value: null,
        status: "unavailable",
        source: null,
        observedAt: timestamp(now),
        reason
      };
      state.handoff.evidence.push({
        status: "stopped",
        source: "local-runtime",
        attemptedAt: timestamp(now),
        detail: reason
      });
      return { state };
    }, true);
  }

  #isProcessAlive(processId) {
    if (!Number.isInteger(processId) || processId <= 0) return false;
    try {
      process.kill(processId, 0);
      return true;
    } catch (error) {
      return error.code !== "ESRCH";
    }
  }

  #applyTeamConfig(state, action, now) {
    if (action.enabled !== undefined) {
      if (typeof action.enabled !== "boolean") throw new TypeError("team enabled must be a boolean");
      state.team.enabled = localValue(action.enabled, timestamp(now));
    }
    if (action.currentSessionId !== undefined) {
      throw new Error("Current session ID can only be read from the host, not written as team configuration");
    }
    if (action.roles === undefined) return;
    if (!Array.isArray(action.roles)) throw new TypeError("roles must be an array");
    if (action.roles.length !== TEAM_ROLES.length) throw new Error("Team configuration must include all five roles");
    const allowedRoleIds = new Set(TEAM_ROLES.map((role) => role.id));
    const providedRoleIds = action.roles.map((role) => role?.id);
    if (providedRoleIds.some((id) => !allowedRoleIds.has(id)) || new Set(providedRoleIds).size !== providedRoleIds.length) {
      throw new Error("Team roles must use five unique supported role IDs");
    }
    const supplied = new Map(action.roles.map((role) => [role.id, role]));
    state.team.roles = TEAM_ROLES.map((definition) => {
      const role = supplied.get(definition.id);
      const previous = state.team.roles.find((item) => item.id === definition.id);
      if (!role) return previous;
      if (role.sessionId !== null && typeof role.sessionId !== "undefined" && typeof role.sessionId !== "string") {
        throw new TypeError(`Role ${definition.id} session ID must be a string or null`);
      }
      const sessionId = role.sessionId === null || typeof role.sessionId === "undefined"
        ? null
        : String(role.sessionId).trim();
      if (typeof role.enabled !== "boolean") throw new TypeError(`Role ${definition.id} enabled must be a boolean`);
      if (sessionId && sessionId.length > 500) throw new Error("A team session binding is too long");
      return {
        ...definition,
        sessionId: localValue(sessionId, timestamp(now)),
        enabled: localValue(role.enabled, timestamp(now)),
        availability: unavailable()
      };
    });
  }

  #applyHandoffAttempt(state, action, now) {
    const outcome = action.outcome;
    const source = String(action.source || "").trim();
    const evidenceText = String(action.evidence || "").trim();
    if (outcome === "unavailable") {
      if (!["report-ready", "attempt-unavailable", "creation-pending", "failed", "created-undelivered"].includes(state.handoff.status)) {
        throw new Error("A handoff capability check can only follow a ready report");
      }
      if (state.handoff.status !== "created-undelivered") {
        state.handoff.status = state.handoff.status === "creation-pending"
          ? "creation-unverified"
          : "attempt-unavailable";
        state.handoff.creation = {
          value: null,
          status: "unavailable",
          source: null,
          observedAt: timestamp(now),
          reason: String(action.reason || "宿主会话创建能力不可用")
        };
        state.handoff.newSessionId = null;
      }
      state.handoff.delivery = {
        value: null,
        status: "unavailable",
        source: null,
        observedAt: timestamp(now),
        reason: "宿主报告提交能力不可用"
      };
      state.handoff.reportDelivered = false;
      state.handoff.evidence.push({ status: "unavailable", source: "local-runtime", attemptedAt: timestamp(now), detail: String(action.reason || "") });
      return;
    }
    if (!["created", "delivered", "failed"].includes(outcome)) {
      throw new TypeError("handoff outcome must be unavailable, created, delivered, or failed");
    }
    if (!source || source === "local-runtime" || evidenceText.length < 8) {
      throw new Error("A handoff attempt requires host evidence and a non-local evidence source");
    }
    if (outcome === "failed") {
      if (!["creation-pending", "report-ready", "attempt-unavailable", "failed"].includes(state.handoff.status)) {
        throw new Error("A failed create attempt cannot replace an observed handoff result");
      }
      state.handoff.status = "failed";
      state.handoff.creation = {
        value: false,
        status: "observed",
        source,
        observedAt: timestamp(now),
        definitelyNotCreated: action.definitelyNotCreated === true
      };
      state.handoff.delivery = unavailable();
      state.handoff.reportDelivered = false;
      state.handoff.newSessionId = null;
    } else {
      const newSessionId = String(action.newSessionId || "").trim();
      if (!newSessionId) throw new Error("A created handoff requires the host-confirmed new session ID");
      if (outcome === "delivered" && action.reportDelivered !== true) {
        throw new Error("A delivered handoff requires host-confirmed report delivery");
      }
      if (outcome === "created" && !["creation-pending", "report-ready", "attempt-unavailable", "failed"].includes(state.handoff.status)) {
        throw new Error("The new session can be created only once for a handoff report");
      }
      if (outcome === "delivered"
          && (state.handoff.status !== "delivery-pending"
            || state.handoff.deliveryAttemptId !== action.attemptId
            || state.handoff.newSessionId !== newSessionId)) {
        throw new Error("Delivery evidence must refer to the same host-confirmed new session");
      }
      state.handoff.newSessionId = newSessionId;
      state.handoff.creation = { value: true, status: "observed", source, observedAt: timestamp(now) };
      const delivered = outcome === "delivered" && action.reportDelivered === true;
      state.handoff.delivery = delivered
        ? { value: true, status: "observed", source, observedAt: timestamp(now), attemptId: action.attemptId }
        : unavailable();
      state.handoff.deliveryAttemptOwnerPid = null;
      state.handoff.reportDelivered = delivered;
      state.handoff.status = delivered ? "delivered" : "created-undelivered";
      state.handoff.replyStatus = delivered
        ? {
            value: "awaiting",
            status: "observed",
            source,
            observedAt: timestamp(now),
            evidence: "报告用户消息已核验，等待新会话中的助手回复状态。"
          }
        : unavailable();
    }
    state.handoff.evidence.push({ status: "observed", source, attemptedAt: timestamp(now), detail: evidenceText });
  }

  async #mutate(mutator, persist) {
    await mkdir(this.dataDir, { recursive: true });
    const release = await this.#acquireLock();
    try {
      const actualNow = normalizeNow(this.now());
      let state;
      let stateMigrated = false;
      try {
        const text = await readFile(this.statePath, "utf8");
        state = JSON.parse(text);
      if (state.schemaVersion !== 1) throw new Error(`Unsupported runtime state schema ${state.schemaVersion}`);
        if (!Array.isArray(state.taskHistory)) state.taskHistory = [];
        else state.taskHistory = state.taskHistory.slice(-MAX_TASK_HISTORY);
        if (!Array.isArray(state.contextMemories)) {
          state.contextMemories = [];
          stateMigrated = true;
        }
        // Older schema-version-1 state files predate several observable fields
        // added by the desktop adapter. Normalize them before current host
        // observations call setObservable or publish a snapshot.
        for (const [container, key] of [
          [state.host, "openSessionIds"],
          [state.host, "clientStatus"],
          [state.team, "agentCount"],
          [state.handoff, "replyStatus"]
        ]) {
          if (container && (!container[key] || typeof container[key] !== "object" || Array.isArray(container[key]))) {
            container[key] = unavailable();
            stateMigrated = true;
          }
        }
        const defaultControls = makeInitialState(actualNow).controls;
        if (!state.controls || typeof state.controls !== "object" || Array.isArray(state.controls)) {
          state.controls = defaultControls;
          stateMigrated = true;
        } else if (!state.controls.puaModule || typeof state.controls.puaModule !== "object" || Array.isArray(state.controls.puaModule)
          || !["core", "debugging", "evidence", "again", "done-check", "p7", "p9", "p10", "bounded-loop"].includes(state.controls.puaModule.value)) {
          state.controls.puaModule = defaultControls.puaModule;
          stateMigrated = true;
        }
        const defaultAppServer = makeInitialState(actualNow).host.appServer;
        if (!state.host.appServer || typeof state.host.appServer !== "object" || Array.isArray(state.host.appServer)) {
          state.host.appServer = defaultAppServer;
          stateMigrated = true;
        } else {
          for (const key of Object.keys(defaultAppServer)) {
            if (!state.host.appServer[key] || typeof state.host.appServer[key] !== "object" || Array.isArray(state.host.appServer[key])) {
              state.host.appServer[key] = defaultAppServer[key];
              stateMigrated = true;
            }
          }
        }
        if (!state.host.localTelemetry || typeof state.host.localTelemetry !== "object" || Array.isArray(state.host.localTelemetry)) {
          state.host.localTelemetry = makeInitialState(actualNow).host.localTelemetry;
          stateMigrated = true;
        } else {
          const defaultTelemetry = makeInitialState(actualNow).host.localTelemetry;
          for (const key of ["threadId", "confidence", "source", "detail"]) {
            if (!state.host.localTelemetry[key] || typeof state.host.localTelemetry[key] !== "object") {
              state.host.localTelemetry[key] = defaultTelemetry[key];
              stateMigrated = true;
            }
          }
          if (!state.host.localTelemetry.metrics || typeof state.host.localTelemetry.metrics !== "object") {
            state.host.localTelemetry.metrics = defaultTelemetry.metrics;
            stateMigrated = true;
          } else {
            for (const key of ["rounds", "steps", "tokensPerSecond", "tokenUsage", "cacheHitRate", "contextUsage"]) {
              if (!state.host.localTelemetry.metrics[key] || typeof state.host.localTelemetry.metrics[key] !== "object") {
                state.host.localTelemetry.metrics[key] = defaultTelemetry.metrics[key];
                stateMigrated = true;
              }
            }
          }
        }
        if (state.task && !Array.isArray(state.task.dynamicReportHistory)) {
          state.task.dynamicReportHistory = [];
          stateMigrated = true;
        }
        if (state.task && !Object.hasOwn(state.task, "selectedSessionId")) {
          state.task.selectedSessionId = null;
          stateMigrated = true;
        }
        if (state.task && !Object.hasOwn(state.task, "lastInterruptionKey")) {
          state.task.lastInterruptionKey = null;
          stateMigrated = true;
        }
        if (state.team && Array.isArray(state.team.roles)) {
          for (const role of state.team.roles) {
            const defaultDispatch = newTeamRoleDispatch();
            if (!role.dispatch || typeof role.dispatch !== "object" || Array.isArray(role.dispatch)) {
              role.dispatch = defaultDispatch;
              stateMigrated = true;
            } else {
              for (const key of Object.keys(defaultDispatch)) {
                if (!Object.hasOwn(role.dispatch, key)) {
                  role.dispatch[key] = defaultDispatch[key];
                  stateMigrated = true;
                }
              }
            }
            if (!role.dispatch || typeof role.dispatch !== "object" || Array.isArray(role.dispatch)) {
              role.dispatch = newTeamRoleDispatch();
              stateMigrated = true;
            } else {
              const defaults = newTeamRoleDispatch();
              for (const [key, value] of Object.entries(defaults)) {
                if (!Object.hasOwn(role.dispatch, key)) {
                  role.dispatch[key] = value;
                  stateMigrated = true;
                }
              }
            }
          }
        }
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
        state = makeInitialState(actualNow);
      }
      const now = Math.max(actualNow, state.clockHighWaterMs ?? actualNow, this.clockHighWaterMs ?? actualNow);
      this.clockHighWaterMs = now;
      const priorClockHighWaterMs = state.clockHighWaterMs ?? now;
      const priorTaskStatus = state.task.status;
      refreshDeadline(state, now);
      const result = mutator(state, now);
      if (result && typeof result.then === "function") throw new TypeError("Runtime mutations must be synchronous");
      const shouldRefreshDynamicReport = persist || result?.persist === true
        || priorTaskStatus !== state.task.status
        || !state.task.dynamicReport;
      if (shouldRefreshDynamicReport) refreshDynamicReport(state, now);
      if (persist || stateMigrated || priorTaskStatus !== state.task.status || result?.persist === true
          || state.clockHighWaterMs > priorClockHighWaterMs) {
        await this.#writeAtomically(state);
      }
      return publicSnapshot(result?.state ?? state, now);
    } finally {
      await release();
    }
  }

  async #writeAtomically(state) {
    const temporaryPath = `${this.statePath}.${process.pid}.${randomUUID()}.tmp`;
    let handle;
    try {
      handle = await open(temporaryPath, "wx", 0o600);
      await handle.writeFile(`${JSON.stringify(state, null, 2)}\n`, "utf8");
      await handle.sync();
      await handle.close();
      handle = null;
      if (this.beforeCommit) await this.beforeCommit({ state: clone(state), temporaryPath, targetPath: this.statePath });
      await rename(temporaryPath, this.statePath);
    } catch (error) {
      if (handle) await handle.close().catch(() => {});
      await rm(temporaryPath, { force: true }).catch(() => {});
      throw error;
    }
  }

  async #acquireLock() {
    const started = Date.now();
    while (Date.now() - started < LOCK_WAIT_MS) {
      let createdLock = false;
      try {
        await mkdir(this.lockPath);
        createdLock = true;
        const lockInfo = await open(path.join(this.lockPath, "owner"), "wx");
        await lockInfo.writeFile(`${process.pid}\n${Date.now()}\n`, "utf8");
        await lockInfo.close();
        return async () => rm(this.lockPath, { recursive: true, force: true });
      } catch (error) {
        if (createdLock && error.code !== "EEXIST") {
          await rm(this.lockPath, { recursive: true, force: true }).catch(() => {});
          throw error;
        }
        if (error.code !== "EEXIST" && error.code !== "EPERM") throw error;
        if (await this.#recoverStaleLock()) continue;
        await new Promise((resolve) => setTimeout(resolve, 25 + Math.floor(Math.random() * 35)));
      }
    }
    throw new Error("Timed out waiting for the runtime state lock");
  }

  async #recoverStaleLock() {
    let cleanupHandle;
    try {
      cleanupHandle = await open(this.cleanupLockPath, "wx");
      await cleanupHandle.writeFile(`${process.pid}\n${Date.now()}\n`, "utf8");
    } catch (error) {
      if (error.code === "EEXIST" || error.code === "EPERM") {
        try {
          const cleanupStat = await stat(this.cleanupLockPath);
          let cleanupOwner;
          try {
            cleanupOwner = Number.parseInt((await readFile(this.cleanupLockPath, "utf8")).split(/\r?\n/, 1)[0], 10);
          } catch (ownerError) {
            if (ownerError.code === "EPERM") return false;
            if (ownerError.code !== "ENOENT") throw ownerError;
          }
          let ownerAlive = false;
          if (Number.isInteger(cleanupOwner) && cleanupOwner > 0) {
            try {
              process.kill(cleanupOwner, 0);
              ownerAlive = true;
            } catch (processError) {
              ownerAlive = processError.code !== "ESRCH";
            }
          }
          const ownerMissingTooLong = !Number.isInteger(cleanupOwner)
            && Date.now() - cleanupStat.mtimeMs > LOCK_STALE_AFTER_MS;
          if ((Number.isInteger(cleanupOwner) && !ownerAlive) || ownerMissingTooLong) {
            await rm(this.cleanupLockPath, { force: true });
            return true;
          }
          return false;
        } catch (statError) {
          if (statError.code === "ENOENT" || statError.code === "EPERM") return false;
          throw statError;
        }
      }
      throw error;
    }

    try {
      let lockStat;
      try {
        lockStat = await stat(this.lockPath);
      } catch (error) {
        if (error.code === "ENOENT") return true;
        if (error.code === "EPERM") return false;
        throw error;
      }

      let ownerProcessId = null;
      try {
        ownerProcessId = Number.parseInt(
          (await readFile(path.join(this.lockPath, "owner"), "utf8")).split(/\r?\n/, 1)[0],
          10
        );
      } catch (error) {
        if (error.code === "EPERM") {
          try {
            await stat(this.lockPath);
            return false;
          } catch (statError) {
            if (statError.code === "ENOENT") return true;
            if (statError.code === "EPERM") return false;
            throw statError;
          }
        }
        if (error.code !== "ENOENT") throw error;
      }

      if (Number.isInteger(ownerProcessId) && ownerProcessId > 0) {
        try {
          process.kill(ownerProcessId, 0);
          return false;
        } catch (error) {
          if (error.code !== "ESRCH") return false;
        }
      } else if (Date.now() - lockStat.mtimeMs <= LOCK_STALE_AFTER_MS) {
        return false;
      }

      const stalePath = `${this.lockPath}.stale-${randomUUID()}`;
      try {
        await rename(this.lockPath, stalePath);
      } catch (error) {
        if (error.code === "ENOENT") return true;
        throw error;
      }
      await rm(stalePath, { recursive: true, force: true });
      return true;
    } finally {
      await cleanupHandle.close();
      await rm(this.cleanupLockPath, { force: true });
    }
  }
}


