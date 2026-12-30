import { open, stat } from "node:fs/promises";
import path from "node:path";
import os from "node:os";

const TAIL_READ_BYTES = 4 * 1024 * 1024;
const STATE_REFRESH_MS = 5000;
const MAX_ITEM_DURATION_MS = 600_000;
const MODEL_ITEM_TYPES = new Set(["Reasoning", "AgentMessage"]);
const REDACTED_JSON_FIELDS = new Set([
  "raw_content", "summary_text", "last_agent_message", "content", "text",
  "first_user_message", "preview", "title", "message", "reasoning"
]);

function safeNumber(value) {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value;
  if (typeof value === "string" && /^\d+$/.test(value)) {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) ? parsed : null;
  }
  return null;
}

function metric(value, source, observedAt, extra = {}) {
  return {
    value: Number.isFinite(value) ? value : null,
    status: Number.isFinite(value) ? "observed" : "unavailable",
    source: Number.isFinite(value) ? source : null,
    observedAt: Number.isFinite(value) ? observedAt : null,
    ...extra
  };
}

function newThreadState() {
  return {
    sessionMetaId: null,
    isCodexDesktopRoot: false,
    hasParentThread: false,
    totalTokens: null,
    inputTokens: null,
    cachedInputTokens: null,
    outputTokens: null,
    contextUsedTokens: null,
    contextWindowTokens: null,
    currentTurnId: null,
    turnBaselineOutput: null,
    turnOutputFromUsage: 0,
    responseOutputBySignature: new Map(),
    intervals: [],
    turnComplete: false,
    currentTps: null,
    lastCompletedTps: null,
    sawTaskStart: false
  };
}

function readInteger(object, key) {
  return object && typeof object === "object" ? safeNumber(object[key]) : null;
}

function unionDuration(intervals) {
  if (!intervals.length) return 0;
  const ordered = intervals.slice().sort((left, right) => left[0] - right[0]);
  let total = 0;
  let start = ordered[0][0];
  let end = ordered[0][1];
  for (const [nextStart, nextEnd] of ordered.slice(1)) {
    if (nextStart <= end) end = Math.max(end, nextEnd);
    else {
      total += end - start;
      start = nextStart;
      end = nextEnd;
    }
  }
  return total + end - start;
}

function parsedTotalOutput(state, cumulativeOutput) {
  if (state.turnBaselineOutput !== null && cumulativeOutput !== null) {
    return Math.max(0, cumulativeOutput - state.turnBaselineOutput);
  }
  const responses = [...state.responseOutputBySignature.values()].reduce((sum, value) => sum + value, 0);
  return Math.max(state.turnOutputFromUsage, responses);
}

function refreshTps(state, cumulativeOutput) {
  const output = parsedTotalOutput(state, cumulativeOutput);
  const elapsed = unionDuration(state.intervals);
  if (!state.sawTaskStart || elapsed < 500 || output <= 0) {
    state.currentTps = null;
    return;
  }
  const value = output * 1000 / elapsed;
  state.currentTps = Number.isFinite(value) && value > 0 && value <= 100_000 ? value : null;
  if (state.turnComplete) state.lastCompletedTps = state.currentTps;
}

function updateUsage(state, usage) {
  if (!usage || typeof usage !== "object") return;
  const total = readInteger(usage, "total_tokens");
  const input = readInteger(usage, "input_tokens");
  const cached = readInteger(usage, "cached_input_tokens");
  const output = readInteger(usage, "output_tokens");
  if (total !== null) state.totalTokens = total;
  if (input !== null) state.inputTokens = input;
  if (cached !== null) state.cachedInputTokens = cached;
  if (output !== null) state.outputTokens = output;
}

function observeRecord(state, record) {
  if (!record || typeof record !== "object") return;
  if (record.type === "session_meta") {
    const payload = record.payload;
    if (!payload || typeof payload !== "object") return;
    state.sessionMetaId = typeof payload.id === "string" ? payload.id : null;
    state.isCodexDesktopRoot = payload.originator === "Codex Desktop";
    state.hasParentThread = Boolean(payload.parent_thread_id || payload.attached_thread_parent_id || payload.parentThreadId);
    return;
  }

  if (record.type === "token_usage_record") {
    const payload = record.payload;
    if (!payload || typeof payload !== "object") return;
    const turnId = typeof payload.turn_id === "string" ? payload.turn_id : null;
    if (state.sawTaskStart && state.currentTurnId && turnId && turnId !== state.currentTurnId) return;
    if (turnId && turnId !== state.currentTurnId) {
      state.currentTurnId = turnId;
      state.turnComplete = false;
      state.intervals = [];
      state.turnOutputFromUsage = 0;
      state.responseOutputBySignature.clear();
      state.turnBaselineOutput = state.outputTokens;
      state.sawTaskStart = false;
      state.currentTps = null;
    }
    updateUsage(state, payload.thread_token_usage);
    if (payload.usage && typeof payload.usage === "object") {
      state.contextUsedTokens = readInteger(payload.usage, "total_tokens")
        ?? readInteger(payload.usage, "input_tokens");
    }
    if (payload.turn_token_usage && payload.thread_token_usage) {
      const turnOutput = readInteger(payload.turn_token_usage, "output_tokens");
      const threadOutput = readInteger(payload.thread_token_usage, "output_tokens");
      if (turnOutput !== null && threadOutput !== null && turnOutput !== threadOutput) {
        state.turnOutputFromUsage = Math.max(state.turnOutputFromUsage, turnOutput);
      }
    }
    const usage = payload.usage;
    const responseOutput = readInteger(usage, "output_tokens");
    if (responseOutput !== null && responseOutput > 0) {
      const signature = [
        readInteger(usage, "input_tokens") ?? 0,
        readInteger(usage, "cached_input_tokens") ?? 0,
        responseOutput,
        readInteger(usage, "total_tokens") ?? 0
      ].join(":");
      state.responseOutputBySignature.set(signature, responseOutput);
    }
    refreshTps(state, readInteger(payload.thread_token_usage, "output_tokens"));
    return;
  }

  if (record.type !== "event_msg") return;
  const payload = record.payload;
  if (!payload || typeof payload !== "object") return;
  if (payload.type !== "task_started"
      && state.sawTaskStart
      && state.currentTurnId
      && typeof payload.turn_id === "string"
      && payload.turn_id !== state.currentTurnId) return;
  if (payload.type === "task_started") {
    state.lastCompletedTps = null;
    state.currentTurnId = typeof payload.turn_id === "string" ? payload.turn_id : null;
    state.turnBaselineOutput = state.outputTokens;
    state.turnOutputFromUsage = 0;
    state.responseOutputBySignature.clear();
    state.intervals = [];
    state.turnComplete = false;
    state.sawTaskStart = true;
    state.currentTps = null;
    const contextWindow = readInteger(payload, "model_context_window");
    if (contextWindow !== null && contextWindow > 0) state.contextWindowTokens = contextWindow;
    return;
  }
  if (payload.type === "task_complete") {
    state.turnComplete = true;
    refreshTps(state, null);
    return;
  }
  if (payload.type === "token_count") {
    const info = payload.info;
    if (!info || typeof info !== "object") return;
    updateUsage(state, info.total_token_usage);
    const window = readInteger(info, "model_context_window");
    if (window !== null && window > 0) state.contextWindowTokens = window;
    const last = info.last_token_usage;
    if (last && typeof last === "object") {
      state.contextUsedTokens = readInteger(last, "total_tokens") ?? readInteger(last, "input_tokens");
      const output = readInteger(last, "output_tokens");
      if (output !== null && output > 0) {
        const signature = [readInteger(last, "input_tokens") ?? 0, readInteger(last, "cached_input_tokens") ?? 0, output, readInteger(last, "total_tokens") ?? 0].join(":");
        state.responseOutputBySignature.set(signature, output);
      }
    }
    refreshTps(state, null);
    return;
  }
  if (payload.type !== "item_completed") return;
  const itemType = payload.item && typeof payload.item === "object" ? payload.item.type : null;
  if (!MODEL_ITEM_TYPES.has(itemType)) return;
  const start = readInteger(payload, "started_at_ms");
  const end = readInteger(payload, "completed_at_ms");
  if (start === null || end === null || end <= start || end - start > MAX_ITEM_DURATION_MS) return;
  state.intervals.push([start, end]);
  refreshTps(state, null);
}

function safeParseJsonLine(line, state) {
  if (!line || line.length > 2_000_000) return;
  try {
    observeRecord(state, JSON.parse(redactTextFields(line)));
  } catch {
    // Partial or malformed rollout records are ignored without logging their contents.
  }
}

function consumeRolloutText(text, state, pendingText) {
  const combined = `${pendingText}${text}`;
  const lastNewline = combined.lastIndexOf("\n");
  const completeText = lastNewline >= 0 ? combined.slice(0, lastNewline) : "";
  const trailingText = lastNewline >= 0 ? combined.slice(lastNewline + 1) : combined;
  if (completeText) {
    for (const line of completeText.split(/\r?\n/)) safeParseJsonLine(line, state);
  }
  if (!trailingText.trim()) return "";
  try {
    JSON.parse(trailingText);
    safeParseJsonLine(trailingText, state);
    return "";
  } catch {
    return trailingText.length <= 2_000_000 ? trailingText : "";
  }
}

function redactTextFields(jsonText) {
  let output = "";
  let index = 0;
  while (index < jsonText.length) {
    if (jsonText[index] !== '"') {
      output += jsonText[index++];
      continue;
    }

    const stringEnd = findStringEnd(jsonText, index);
    if (stringEnd < 0) return jsonText;
    const token = jsonText.slice(index, stringEnd + 1);
    let decoded = null;
    try { decoded = JSON.parse(token); } catch { return jsonText; }
    let afterString = stringEnd + 1;
    while (/\s/.test(jsonText[afterString] || "")) afterString += 1;
    if (typeof decoded === "string" && REDACTED_JSON_FIELDS.has(decoded) && jsonText[afterString] === ":") {
      output += token + jsonText.slice(stringEnd + 1, afterString + 1) + "null";
      index = afterString + 1;
      while (/\s/.test(jsonText[index] || "")) index += 1;
      index = skipJsonValue(jsonText, index);
      continue;
    }

    output += token;
    index = stringEnd + 1;
  }
  return output;
}

function findStringEnd(value, start) {
  for (let index = start + 1; index < value.length; index += 1) {
    if (value[index] === "\\") {
      index += 1;
      continue;
    }
    if (value[index] === '"') return index;
  }
  return -1;
}

function skipJsonValue(value, start) {
  if (start >= value.length) return start;
  const first = value[start];
  if (first === '"') {
    const end = findStringEnd(value, start);
    return end < 0 ? value.length : end + 1;
  }
  if (first !== "{" && first !== "[") {
    let end = start;
    while (end < value.length && !/[\s,}\]]/.test(value[end])) end += 1;
    return end;
  }

  const stack = [first === "{" ? "}" : "]"];
  for (let index = start + 1; index < value.length; index += 1) {
    const character = value[index];
    if (character === '"') {
      const end = findStringEnd(value, index);
      if (end < 0) return value.length;
      index = end;
      continue;
    }
    if (character === "{") stack.push("}");
    else if (character === "[") stack.push("]");
    else if (character === stack.at(-1)) {
      stack.pop();
      if (!stack.length) return index + 1;
    }
  }
  return value.length;
}

async function readBoundedTail(filePath) {
  let handle;
  try {
    handle = await open(filePath, "r");
    const file = await handle.stat();
    const start = Math.max(0, file.size - TAIL_READ_BYTES);
    const length = file.size - start;
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, start);
    let text = buffer.toString("utf8");
    if (start > 0) {
      const newline = text.indexOf("\n");
      text = newline < 0 ? "" : text.slice(newline + 1);
    }
    return { text, size: file.size };
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => {});
  }
}

async function readHeadIdentity(filePath) {
  let handle;
  try {
    handle = await open(filePath, "r");
    const buffer = Buffer.alloc(64 * 1024);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const newline = buffer.subarray(0, bytesRead).indexOf(10);
    const line = buffer.subarray(0, newline < 0 ? bytesRead : newline).toString("utf8").trim();
    let record;
    try { record = JSON.parse(line); } catch { return null; }
    if (record?.type !== "session_meta" || record?.payload?.originator !== "Codex Desktop"
        || record?.payload?.parent_thread_id || record?.payload?.attached_thread_parent_id || record?.payload?.parentThreadId) return null;
    return typeof record.payload.id === "string" ? record.payload.id : null;
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => {});
  }
}

function safeRolloutPath(rolloutPath, sessionsRoot) {
  if (typeof rolloutPath !== "string" || !rolloutPath.trim()) return null;
  const normalizeWindowsExtendedPath = (value) => process.platform === "win32" && value.startsWith("\\\\?\\")
    ? value.slice(4)
    : value;
  const fullPath = path.resolve(normalizeWindowsExtendedPath(rolloutPath));
  const root = path.resolve(normalizeWindowsExtendedPath(sessionsRoot));
  return fullPath.toLowerCase().startsWith(`${root.toLowerCase()}${path.sep}`) ? fullPath : null;
}

export function buildThreadSelectionQuery(columns, { selectedThreadId = null } = {}) {
  const available = new Set(Array.isArray(columns) ? columns : []);
  if (!available.has("id")) return null;
  const exactThreadId = typeof selectedThreadId === "string" && selectedThreadId.trim()
    ? selectedThreadId.trim()
    : null;
  const select = [
    "id",
    available.has("rollout_path") ? "rollout_path" : "NULL AS rollout_path",
    available.has("tokens_used") ? "tokens_used" : "NULL AS tokens_used"
  ];
  const filters = [];
  if (exactThreadId) filters.push("id = ?");
  if (available.has("archived")) filters.push("(archived = 0 OR archived IS NULL)");
  if (available.has("attached_thread_parent_id")) {
    filters.push("(attached_thread_parent_id IS NULL OR attached_thread_parent_id = '')");
  }
  const recencyColumn = ["recency_at_ms", "updated_at_ms", "updated_at"].find((name) => available.has(name));
  const order = recencyColumn ? ` ORDER BY ${recencyColumn} DESC` : " ORDER BY rowid DESC";
  const where = filters.length ? ` WHERE ${filters.join(" AND ")}` : "";
  return `SELECT ${select.join(", ")} FROM threads${where}${order} LIMIT ${exactThreadId ? 1 : 200}`;
}

export function parseCodexUsageLines(lines, { threadId = null } = {}) {
  const state = newThreadState();
  for (const line of lines) safeParseJsonLine(line, state);
  const threadMatched = !threadId || !state.sessionMetaId || state.sessionMetaId === threadId;
  if (!state.isCodexDesktopRoot || state.hasParentThread || !threadMatched) return null;
  return summarize(state, "test-rollout", "test", Date.now());
}

function selectedThreadRequestMatches(thread, requestedThreadId) {
  return typeof requestedThreadId === "string" && requestedThreadId.length > 0
    && thread?.id === requestedThreadId;
}

function summarize(state, source, confidence, observedAt, stateDbTokens = null) {
  const totalTokens = state.totalTokens ?? safeNumber(stateDbTokens);
  const cacheHitRate = state.inputTokens > 0 && state.cachedInputTokens !== null && state.cachedInputTokens <= state.inputTokens
    ? state.cachedInputTokens * 100 / state.inputTokens
    : null;
  const contextUsage = state.contextUsedTokens !== null && state.contextWindowTokens > 0
    ? Math.min(100, state.contextUsedTokens * 100 / state.contextWindowTokens)
    : null;
  const tps = state.turnComplete ? state.lastCompletedTps : state.currentTps;
  const metricsSource = source === "state-db-recent" && state.totalTokens === null ? source : "rollout-jsonl";
  return {
    threadId: state.sessionMetaId,
    confidence,
    source: metricsSource,
    observedAt,
    metrics: {
      rounds: null,
      steps: null,
      tokensPerSecond: tps,
      tokenUsage: totalTokens,
      cacheHitRate,
      contextUsage
    }
  };
}

export function createCodexLocalTelemetry({
  home = process.env.CODEX_HOME || path.join(os.homedir(), ".codex"),
  stateDatabasePath = path.join(home, "state_5.sqlite"),
  sessionsRoot = path.join(home, "sessions"),
  now = Date.now
} = {}) {
  let database;
  let databaseRetryAt = 0;
  let stateCheckedAt = Number.NEGATIVE_INFINITY;
  let lastSelectionRequestId = null;
  let lastDetail = "LOCAL_TELEMETRY_NOT_INITIALIZED";
  let selectedThread = null;
  let rolloutPath = null;
  let rolloutSize = 0;
  let rolloutMtimeMs = 0;
  let headSessionId = null;
  let pendingRolloutText = "";
  let threadState = newThreadState();

  const refreshDatabaseSelection = async (selectedThreadId = null, force = false) => {
    const requestedThreadId = typeof selectedThreadId === "string" && selectedThreadId.trim()
      ? selectedThreadId.trim()
      : null;
    if (!force && requestedThreadId === lastSelectionRequestId && now() - stateCheckedAt < STATE_REFRESH_MS) return;
    stateCheckedAt = now();
    lastSelectionRequestId = requestedThreadId;
    try {
      if (!database) {
        if (now() < databaseRetryAt) return;
        const sqlite = await import("node:sqlite");
        database = new sqlite.DatabaseSync(stateDatabasePath, { readOnly: true });
      }
      if (!database) return;
      const columns = database.prepare("PRAGMA table_info(threads)").all().map((column) => column.name);
      const query = buildThreadSelectionQuery(columns, { selectedThreadId: requestedThreadId });
      if (!query) {
        selectedThread = null;
        rolloutPath = null;
        lastDetail = "THREADS_TABLE_SCHEMA_UNSUPPORTED";
        return;
      }
      const records = requestedThreadId
        ? database.prepare(query).all(requestedThreadId)
        : database.prepare(query).all();
      let record = null;
      for (const candidate of records) {
        const candidatePath = safeRolloutPath(candidate.rollout_path, sessionsRoot);
        if (!candidatePath) {
          record = candidate;
          break;
        }
        const identity = await readHeadIdentity(candidatePath);
        if (identity === candidate.id) {
          record = candidate;
          break;
        }
      }
      if (!record || typeof record.id !== "string") {
        selectedThread = null;
        rolloutPath = null;
        headSessionId = null;
        threadState = newThreadState();
        lastDetail = requestedThreadId
          ? "SELECTED_THREAD_NOT_FOUND"
          : records.length ? "NO_MATCHING_DESKTOP_ROOT_ROLLOUT" : "NO_LOCAL_THREADS";
        return;
      }
      const nextPath = safeRolloutPath(record.rollout_path, sessionsRoot);
      const changed = record.id !== selectedThread?.id || nextPath !== rolloutPath;
      selectedThread = { id: record.id, tokensUsed: safeNumber(record.tokens_used) };
      lastDetail = nextPath ? "ROLLOUT_PENDING_READ" : "ROLLOUT_PATH_UNAVAILABLE";
      if (changed) {
        rolloutPath = nextPath;
        rolloutSize = 0;
        rolloutMtimeMs = 0;
        headSessionId = null;
        pendingRolloutText = "";
        threadState = newThreadState();
      }
    } catch {
      database?.close();
      database = null;
      databaseRetryAt = now() + 30_000;
      selectedThread = null;
      rolloutPath = null;
      headSessionId = null;
      threadState = newThreadState();
      lastDetail = "LOCAL_STATE_DATABASE_UNAVAILABLE";
    }
  };

  const refreshRollout = async () => {
    if (!selectedThread || !rolloutPath) return false;
    try {
      const file = await stat(rolloutPath);
      if (!file.isFile()) return false;
      if (!headSessionId || file.size < rolloutSize || (file.size === rolloutSize && file.mtimeMs !== rolloutMtimeMs)) {
        const identity = await readHeadIdentity(rolloutPath);
        if (!identity || identity !== selectedThread.id) return false;
        headSessionId = identity;
        pendingRolloutText = "";
        threadState = newThreadState();
        threadState.sessionMetaId = identity;
        threadState.isCodexDesktopRoot = true;
        const tail = await readBoundedTail(rolloutPath);
        if (!tail) return false;
        pendingRolloutText = consumeRolloutText(tail.text, threadState, pendingRolloutText);
        rolloutSize = tail.size;
        rolloutMtimeMs = file.mtimeMs;
        return true;
      }
      if (file.size <= rolloutSize) return true;
      const handle = await open(rolloutPath, "r");
      try {
        const length = file.size - rolloutSize;
        if (length > TAIL_READ_BYTES) {
          rolloutSize = 0;
          rolloutMtimeMs = 0;
          headSessionId = null;
          pendingRolloutText = "";
          return false;
        }
        const buffer = Buffer.alloc(length);
        await handle.read(buffer, 0, length, rolloutSize);
        const text = buffer.toString("utf8");
        pendingRolloutText = consumeRolloutText(text, threadState, pendingRolloutText);
        rolloutSize = file.size;
        rolloutMtimeMs = file.mtimeMs;
      } finally {
        await handle.close().catch(() => {});
      }
      return true;
    } catch {
      return false;
    }
  };

  return {
    async snapshot({ selectedThreadId = null } = {}) {
      await refreshDatabaseSelection(selectedThreadId);
      if (!selectedThread) return {
        threadId: typeof selectedThreadId === "string" && selectedThreadId.trim() ? selectedThreadId.trim() : null,
        confidence: "unavailable",
        source: "unavailable",
        observedAt: now(),
        detail: lastDetail,
        metrics: { rounds: null, steps: null, tokensPerSecond: null, tokenUsage: null, cacheHitRate: null, contextUsage: null }
      };
      const rolloutRead = await refreshRollout();
      if (rolloutRead && headSessionId === selectedThread.id && threadState.isCodexDesktopRoot) {
        const confidence = selectedThreadRequestMatches(selectedThread, lastSelectionRequestId)
          ? "selected-thread-matched"
          : "recent-thread-unconfirmed";
        const result = summarize(threadState, "state-db-recent", confidence, now(), selectedThread.tokensUsed);
        result.detail = null;
        return result;
      }
      lastDetail = rolloutPath ? "ROLLOUT_FILE_UNREADABLE_OR_IDENTITY_MISMATCH" : "ROLLOUT_PATH_UNAVAILABLE";
      return {
        threadId: selectedThread.id,
        confidence: "recent-thread-unconfirmed",
        source: "state-db-recent",
        observedAt: now(),
        detail: lastDetail,
        metrics: { rounds: null, steps: null, tokensPerSecond: null, tokenUsage: selectedThread.tokensUsed, cacheHitRate: null, contextUsage: null }
      };
    },
    close() {
      database?.close();
      database = null;
    }
  };
}
