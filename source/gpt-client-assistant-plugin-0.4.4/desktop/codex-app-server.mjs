import { spawn as nodeSpawn } from "node:child_process";
import { existsSync, readdirSync, realpathSync } from "node:fs";
import { EventEmitter } from "node:events";
import { createInterface } from "node:readline";
import path from "node:path";

const DEFAULT_REQUEST_TIMEOUT_MS = 12_000;
const DEFAULT_TURN_TIMEOUT_MS = 30 * 60 * 1000;
const SERVICE_NAME = "gpt-client-assistant";

export function shouldAttemptAppServerConnection({ force = false, lastAttemptAt = 0, now = Date.now(), cooldownMs = 30_000 } = {}) {
  if (force) return true;
  return now - lastAttemptAt >= cooldownMs;
}

function cleanError(error) {
  const message = error instanceof Error ? error.message : String(error || "Unknown error");
  return message.replace(/(?:https?|wss?):\/\/[^\s"'`]+/gi, "[endpoint]")
    .replace(/\b[A-Z]:\\[^\s"'`]+/gi, "[path]")
    .replace(/[\r\n\t]+/g, " ").slice(0, 240);
}

function asRecord(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function validAbsolutePath(value) {
  return typeof value === "string" && value.trim().length > 0
    && (value.startsWith("/") || /^[a-z]:[\\/]/i.test(value) || value.startsWith("\\\\"));
}

export function safeServerRequestResponse(message) {
  if (!message || !Object.hasOwn(message, "id") || typeof message.method !== "string") {
    throw new TypeError("A server-initiated JSON-RPC request is required");
  }
  const id = message.id;
  switch (message.method) {
    case "item/commandExecution/requestApproval":
    case "item/fileChange/requestApproval":
      return { id, result: { decision: "decline" }, disposition: "declined" };
    case "item/permissions/requestApproval":
      return { id, result: { permissions: [] }, disposition: "declined" };
    case "mcpServer/elicitation/request":
      return { id, result: { action: "decline", content: null }, disposition: "declined" };
    default:
      return {
        id,
        error: {
          code: -32000,
          message: `Client does not support interactive server request: ${message.method}`
        },
        disposition: "unsupported"
      };
  }
}

function normalizeCommand(value) {
  if (typeof value !== "string") return null;
  const command = value.trim().replace(/^"(.*)"$/, "$1");
  return command || null;
}

function resolveRealPath(candidate, realpath) {
  try { return realpath(candidate); } catch (_) { return candidate; }
}

export function resolveCodexCommand({
  env = process.env,
  platform = process.platform,
  exists = existsSync,
  readDir = readdirSync,
  realpath = (candidate) => realpathSync.native(candidate)
} = {}) {
  const windows = platform === "win32";
  const shellFor = (command) => windows && /\.(?:cmd|bat)$/i.test(command);
  const override = normalizeCommand(env.GCA_CODEX_COMMAND);
  if (override) return { command: override, source: "GCA_CODEX_COMMAND", shell: shellFor(override) };
  const desktopOverride = normalizeCommand(env.CODEX_CLI_PATH);
  if (desktopOverride) return { command: desktopOverride, source: "CODEX_CLI_PATH", shell: shellFor(desktopOverride) };

  const pathApi = windows ? path.win32 : path.posix;
  const candidates = [];
  if (windows) {
    if (typeof env.LOCALAPPDATA === "string" && env.LOCALAPPDATA.trim()) {
      candidates.push({
        command: pathApi.join(env.LOCALAPPDATA, "Programs", "OpenAI", "Codex", "bin", "codex.exe"),
        source: "standalone-install"
      });

      // The Windows Desktop app may relocate its bundled CLI into a
      // versioned per-user runtime directory instead of the standalone path.
      const runtimeBin = pathApi.join(env.LOCALAPPDATA, "OpenAI", "Codex", "bin");
      candidates.push({ command: pathApi.join(runtimeBin, "codex.exe"), source: "desktop-runtime-cache" });
      try {
        const runtimeDirectories = readDir(runtimeBin, { withFileTypes: true })
          .filter((entry) => entry && typeof entry.isDirectory === "function" && entry.isDirectory())
          .map((entry) => entry.name)
          .filter((name) => typeof name === "string" && name && !name.startsWith("."))
          .sort((left, right) => right.localeCompare(left, undefined, { numeric: true }));
        for (const directory of runtimeDirectories) {
          candidates.push({
            command: pathApi.join(runtimeBin, directory, "codex.exe"),
            source: "desktop-runtime-cache"
          });
        }
      } catch (_) {
        // Runtime cache is optional; continue with CODEX_HOME and PATH.
      }
    }
    const codexHome = normalizeCommand(env.CODEX_HOME)
      || (typeof env.USERPROFILE === "string" && env.USERPROFILE.trim()
        ? pathApi.join(env.USERPROFILE, ".codex")
        : null);
    if (codexHome) {
      candidates.push({
        command: pathApi.join(codexHome, "packages", "standalone", "current", "bin", "codex.exe"),
        source: "CODEX_HOME-standalone"
      });
    }
  }

  const pathValue = typeof env.PATH === "string" ? env.PATH : "";
  const pathEntries = pathValue.split(windows ? ";" : ":").map((entry) => entry.trim().replace(/^"(.*)"$/, "$1")).filter(Boolean);
  for (const directory of pathEntries) {
    if (windows) {
      candidates.push({ command: pathApi.join(directory, "codex.exe"), source: "PATH" });
      candidates.push({ command: pathApi.join(directory, "codex.cmd"), source: "PATH" });
      candidates.push({ command: pathApi.join(directory, "codex.bat"), source: "PATH" });
    } else {
      candidates.push({ command: pathApi.join(directory, "codex"), source: "PATH" });
    }
  }

  for (const candidate of candidates) {
    try {
      if (!exists(candidate.command)) continue;
      const command = resolveRealPath(candidate.command, realpath);
      return { command, source: candidate.source, shell: shellFor(command) };
    } catch (_) {}
  }
  return { command: null, source: "CLI_NOT_FOUND", shell: false };
}

export class CodexAppServerClient extends EventEmitter {
  constructor({
    command = null,
    args = ["app-server"],
    resolveCommand = resolveCodexCommand,
    spawnProcess = nodeSpawn,
    requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
    turnTimeoutMs = DEFAULT_TURN_TIMEOUT_MS,
    now = Date.now
  } = {}) {
    super();
    const resolved = command
      ? { command, source: "constructor-option", shell: process.platform === "win32" && /\.(?:cmd|bat)$/i.test(command) }
      : resolveCommand();
    this.command = resolved.command;
    this.commandSource = resolved.source;
    this.shell = resolved.shell;
    this.args = [...args];
    this.spawnProcess = spawnProcess;
    this.requestTimeoutMs = requestTimeoutMs;
    this.turnTimeoutMs = turnTimeoutMs;
    this.now = now;
    this.child = null;
    this.stdoutReader = null;
    this.stderrReader = null;
    this.nextRequestId = 1;
    this.pending = new Map();
    this.turnBuffers = new Map();
    this.threadTokenUsage = new Map();
    this.threadStatuses = new Map();
    this.connected = false;
    this.closed = false;
    this.serverInfo = null;
    this.lastNotificationAt = null;
    this.lastError = null;
    this.connectPromise = null;
  }

  async connect() {
    if (this.connected) return this.health();
    if (this.connectPromise) return this.connectPromise;
    if (this.closed) throw new Error("Codex App Server client is closed");

    this.connectPromise = this.#connectInternal();
    try {
      return await this.connectPromise;
    } finally {
      this.connectPromise = null;
    }
  }

  async #connectInternal() {
    if (!this.command) {
      const error = new Error("Codex CLI 未安装或未配置；CDP 页面工具栏仍可独立运行。");
      error.code = "CLI_NOT_FOUND";
      throw error;
    }
    const child = this.spawnProcess(this.command, this.args, {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      shell: this.shell,
      env: process.env
    });
    if (!child?.stdin || !child?.stdout) throw new Error("Codex App Server process did not expose stdio pipes");
    this.child = child;
    this.stdoutReader = createInterface({ input: child.stdout, crlfDelay: Infinity });
    this.stderrReader = createInterface({ input: child.stderr || process.stderr, crlfDelay: Infinity });
    this.stdoutReader.on("line", (line) => {
      if (this.child === child) this.#handleLine(line);
    });
    this.stderrReader.on("line", (line) => {
      if (this.child === child) this.emit("stderr", cleanError(line));
    });
    child.once("error", (error) => {
      if (this.child === child) this.#failConnection(error);
    });
    child.once("exit", (code, signal) => {
      if (this.child !== child) return;
      this.child = null;
      this.connected = false;
      this.lastError = code === 0 ? null : `Codex App Server exited (${code ?? signal ?? "unknown"})`;
      const exitError = new Error(this.lastError || "Codex App Server exited");
      exitError.code = "APP_SERVER_DISCONNECTED";
      this.#rejectPending(exitError);
      this.emit("disconnected", { code, signal, observedAt: new Date(this.now()).toISOString() });
    });

    try {
      const response = await this.request("initialize", {
        clientInfo: {
          name: "gpt_client_assistant",
          title: "GPT Client Assistant",
          version: "0.4.4"
        },
        capabilities: {}
      }, { allowBeforeReady: true });
      this.serverInfo = asRecord(response.serverInfo);
      this.#send({ method: "initialized", params: {} });
      this.connected = true;
      this.lastError = null;
      this.emit("connected", this.health());
      return this.health();
    } catch (error) {
      this.lastError = cleanError(error);
      await this.stop();
      throw error;
    }
  }

  #handleLine(line) {
    if (!line || !line.trim()) return;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      this.emit("protocolError", { code: "INVALID_JSON_LINE" });
      return;
    }

    if (Object.hasOwn(message, "id") && !message.method) {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.pending.delete(message.id);
      if (message.error) {
        const error = new Error(message.error.message || `Codex App Server request failed (${message.error.code ?? "unknown"})`);
        error.code = message.error.code;
        error.data = message.error.data;
        pending.reject(error);
      } else {
        pending.resolve(message.result ?? {});
      }
      return;
    }

    if (Object.hasOwn(message, "id") && typeof message.method === "string") {
      // Never grant host permissions implicitly. Use the method-specific
      // response shape; unsupported interactive requests fail closed.
      const response = safeServerRequestResponse(message);
      const { disposition, ...wireResponse } = response;
      this.#send(wireResponse);
      this.emit(disposition === "declined" ? "serverRequestDeclined" : "serverRequestUnsupported", {
        method: message.method,
        observedAt: new Date(this.now()).toISOString()
      });
      return;
    }

    if (typeof message.method === "string") {
      const params = asRecord(message.params);
      this.lastNotificationAt = new Date(this.now()).toISOString();
      this.#recordTurnNotification(message.method, params);
      this.emit("notification", { method: message.method, params, observedAt: this.lastNotificationAt });
      this.emit(message.method, params);
    }
  }

  #recordTurnNotification(method, params) {
    const threadId = typeof params.threadId === "string" ? params.threadId : null;
    if (threadId && method === "thread/tokenUsage/updated") {
      this.threadTokenUsage.set(threadId, asRecord(params.tokenUsage || params));
    }
    if (threadId && method === "thread/status/changed") {
      const status = params.status;
      this.threadStatuses.set(threadId, typeof status === "string" ? { type: status } : asRecord(status || params));
    }
    const turnId = typeof params.turnId === "string"
      ? params.turnId
      : typeof params.turn?.id === "string" ? params.turn.id : null;
    if (!threadId || !turnId) return;
    const key = `${threadId}:${turnId}`;
    let buffer = this.turnBuffers.get(key);
    if (!buffer) {
      buffer = { threadId, turnId, messages: new Map(), deltas: new Map(), completed: null };
      this.turnBuffers.set(key, buffer);
    }

    if (method === "item/completed" || method === "item/started") {
      const item = asRecord(params.item);
      if (item.type === "agentMessage" && method === "item/completed") {
        const itemText = typeof item.text === "string"
          ? item.text
          : Array.isArray(item.content)
            ? item.content.filter((part) => part?.type === "text" && typeof part.text === "string").map((part) => part.text).join("\n")
            : "";
        if (itemText) buffer.messages.set(item.id || `message-${buffer.messages.size}`, itemText);
      }
    }
    if (method === "item/agentMessage/delta") {
      const itemId = typeof params.itemId === "string" ? params.itemId : "stream";
      const delta = typeof params.delta === "string" ? params.delta : "";
      buffer.deltas.set(itemId, `${buffer.deltas.get(itemId) || ""}${delta}`);
    }
    if (method === "turn/completed") buffer.completed = asRecord(params.turn);
    // Retain only recent turn buffers for bounded memory use.
    while (this.turnBuffers.size > 200) this.turnBuffers.delete(this.turnBuffers.keys().next().value);
  }

  #send(message) {
    if (!this.child?.stdin || this.child.stdin.destroyed || this.child.stdin.writableEnded) {
      throw new Error("Codex App Server stdin is not writable");
    }
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  request(method, params = {}, { timeoutMs = this.requestTimeoutMs, allowBeforeReady = false } = {}) {
    if ((!this.connected && !allowBeforeReady) || !this.child) {
      return Promise.reject(new Error("Codex App Server is not connected"));
    }
    const id = this.nextRequestId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        const error = new Error(`Codex App Server request timed out: ${method}`);
        error.code = "APP_SERVER_REQUEST_TIMEOUT";
        reject(error);
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer, method });
      try {
        this.#send({ method, id, params });
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  async #readThreadList() {
    try {
      return await this.request("thread/list", {
        limit: 50,
        sortKey: "updated_at",
        sourceKinds: ["cli", "vscode", "appServer", "subAgent", "subAgentReview", "subAgentCompact", "subAgentThreadSpawn", "subAgentOther", "exec", "unknown"]
      });
    } catch (error) {
      // Older installations may not recognize the sourceKinds filter.
      if (error?.code === -32602 || /invalid params|unknown field|unknown variant/i.test(error?.message || "")) {
        return this.request("thread/list", { limit: 50, sortKey: "updated_at" });
      }
      throw error;
    }
  }

  async readSnapshot({ selectedThreadId = null } = {}) {
    if (!this.connected) throw new Error("Codex App Server is not connected");
    const methods = [
      ["account", () => this.request("account/read", {})],
      ["rateLimits", () => this.request("account/rateLimits/read", {})],
      ["usage", () => this.request("account/usage/read", {})],
      ["threads", () => this.#readThreadList()],
      ["loadedThreads", () => this.request("thread/loaded/list", {})]
    ];
    const results = await Promise.allSettled(methods.map(([, read]) => read()));
    const snapshot = {
      connection: "connected",
      commandSource: this.commandSource,
      version: this.serverInfo?.version || null,
      account: null,
      rateLimits: null,
      usage: null,
      threads: [],
      loadedThreadIds: [],
      selectedThread: null,
      lastEventAt: this.lastNotificationAt,
      observedAt: new Date(this.now()).toISOString(),
      errors: {}
    };
    results.forEach((result, index) => {
      const [key] = methods[index];
      if (result.status === "fulfilled") {
        const value = asRecord(result.value);
        if (key === "account") snapshot.account = value.account || value;
        if (key === "rateLimits") {
          if (value.rateLimitsByLimitId && typeof value.rateLimitsByLimitId === "object") snapshot.rateLimits = value.rateLimitsByLimitId;
          else if (value.rateLimits && typeof value.rateLimits === "object") {
            const single = value.rateLimits;
            snapshot.rateLimits = single.limitId ? { [single.limitId]: single } : single;
          } else snapshot.rateLimits = value;
        }
        if (key === "usage") snapshot.usage = value.summary ? value : value.usage || value;
        if (key === "threads") {
          snapshot.threads = (Array.isArray(value.data) ? value.data : []).map((thread) => ({
            id: typeof thread.id === "string" ? thread.id : null,
            sessionId: typeof thread.sessionId === "string" ? thread.sessionId : null,
            name: typeof thread.name === "string" ? thread.name.slice(0, 120) : null,
            modelProvider: typeof thread.modelProvider === "string" ? thread.modelProvider : null,
            model: typeof thread.model === "string" ? thread.model : null,
            reasoningEffort: typeof thread.reasoningEffort === "string" ? thread.reasoningEffort : null,
            status: this.threadStatuses.get(thread.id) || (typeof thread.status === "string" ? { type: thread.status } : thread.status && typeof thread.status === "object" ? thread.status : null),
            tokenUsage: this.threadTokenUsage.get(thread.id) || null,
            updatedAt: Number.isFinite(thread.updatedAt) ? thread.updatedAt : null
          })).filter((thread) => thread.id);
        }
        if (key === "loadedThreads") snapshot.loadedThreadIds = Array.isArray(value.data)
          ? value.data.map((item) => typeof item === "string" ? item : typeof item?.id === "string" ? item.id : null).filter(Boolean)
          : [];
      } else {
        snapshot.errors[key] = cleanError(result.reason);
      }
    });
    if (selectedThreadId && typeof selectedThreadId === "string") {
      const exactThread = snapshot.threads.find((thread) => thread.id === selectedThreadId) || null;
      if (exactThread) {
        snapshot.selectedThread = exactThread;
      } else {
        const sessionMatches = snapshot.threads.filter((thread) => thread.sessionId === selectedThreadId);
        const loadedMatches = sessionMatches.filter((thread) => snapshot.loadedThreadIds.includes(thread.id));
        if (loadedMatches.length === 1) snapshot.selectedThread = loadedMatches[0];
        else if (sessionMatches.length === 1) snapshot.selectedThread = sessionMatches[0];
        else if (sessionMatches.length > 1) snapshot.errors.selectedThreadAssociation = "Ambiguous session ID maps to multiple threads; foreground association withheld.";
      }
      if (snapshot.selectedThread && !snapshot.loadedThreadIds.includes(snapshot.selectedThread.id)) {
        try {
          const resumed = asRecord(await this.request("thread/resume", {
            threadId: snapshot.selectedThread.id,
            excludeTurns: true
          }));
          const resumedThread = asRecord(resumed.thread);
          snapshot.selectedThread = {
            ...snapshot.selectedThread,
            ...(typeof resumedThread.name === "string" ? { name: resumedThread.name.slice(0, 120) } : {}),
            ...(typeof resumedThread.model === "string" ? { model: resumedThread.model } : {}),
            ...(typeof resumedThread.reasoningEffort === "string" ? { reasoningEffort: resumedThread.reasoningEffort } : {}),
            ...(resumedThread.status ? { status: asRecord(resumedThread.status) } : {})
          };
          snapshot.loadedThreadIds = [...new Set([...snapshot.loadedThreadIds, snapshot.selectedThread.id])];
        } catch (error) {
          snapshot.errors.selectedThreadResume = cleanError(error);
        }
      }
    }
    return snapshot;
  }

  async readThread(threadId) {
    const id = String(threadId || "").trim();
    if (!id) throw new TypeError("A Codex thread ID is required");
    const response = await this.request("thread/read", { threadId: id });
    return response?.thread && typeof response.thread === "object" ? response.thread : null;
  }

  async listThreadTurns(threadId, { limit = 50, maxPages = 5, itemsView = "summary" } = {}) {
    const id = String(threadId || "").trim();
    if (!id) throw new TypeError("A Codex thread ID is required");
    const pageLimit = Number.isInteger(limit) ? Math.max(1, Math.min(100, limit)) : 50;
    const pageCountLimit = Number.isInteger(maxPages) ? Math.max(1, Math.min(20, maxPages)) : 5;
    const view = ["notLoaded", "summary", "full"].includes(itemsView) ? itemsView : "summary";
    const data = [];
    let cursor = null;
    let pages = 0;
    do {
      const params = {
        threadId: id,
        limit: pageLimit,
        sortDirection: "desc",
        itemsView: view,
        ...(cursor ? { cursor } : {})
      };
      const response = await this.request("thread/turns/list", params);
      if (Array.isArray(response?.data)) data.push(...response.data);
      cursor = typeof response?.nextCursor === "string" && response.nextCursor ? response.nextCursor : null;
      pages += 1;
    } while (cursor && pages < pageCountLimit);
    return { data, nextCursor: cursor, complete: cursor === null, pages };
  }

  async startRoleTurn({ roleId, prompt, cwd, writableRoots = [cwd], model = null, timeoutMs = this.turnTimeoutMs } = {}) {
    if (!this.connected) throw new Error("Codex App Server is not connected");
    if (typeof roleId !== "string" || !/^[a-z\d_-]{2,40}$/i.test(roleId)) throw new TypeError("A valid team role ID is required");
    if (typeof prompt !== "string" || prompt.trim().length < 8 || prompt.length > 40_000) throw new TypeError("A role prompt between 8 and 40000 characters is required");
    if (!validAbsolutePath(cwd)) throw new TypeError("An absolute existing working directory is required for Codex App Server team execution");
    if (!Array.isArray(writableRoots) || writableRoots.length === 0 || writableRoots.some((root) => !validAbsolutePath(root))) {
      throw new TypeError("At least one absolute writable root is required for Codex App Server team execution");
    }

    const threadParams = {
      cwd,
      approvalPolicy: "never",
      sandbox: "workspace-write",
      serviceName: SERVICE_NAME
    };
    if (typeof model === "string" && model.trim()) threadParams.model = model.trim();
    let threadResult;
    try {
      threadResult = await this.request("thread/start", threadParams);
    } catch (error) {
      // A timed-out/disconnected start request may have been accepted by the
      // host even though its response was lost. Never advertise it as safe to retry.
      if (error?.code === "APP_SERVER_REQUEST_TIMEOUT") error.creationUnverified = true;
      throw error;
    }
    const thread = asRecord(threadResult.thread);
    if (typeof thread.id !== "string" || thread.id.length < 8) {
      const error = new Error("Codex App Server did not return a valid role thread ID");
      error.creationUnverified = true;
      throw error;
    }

    let startResult;
    try {
      startResult = await this.request("turn/start", {
        threadId: thread.id,
        input: [{ type: "text", text: prompt }],
        cwd,
        approvalPolicy: "never",
        sandboxPolicy: {
          type: "workspaceWrite",
          writableRoots: [...new Set(writableRoots.map((root) => path.resolve(root.trim())))],
          networkAccess: false
        },
        ...(threadParams.model ? { model: threadParams.model } : {}),
        summary: "concise"
      });
    } catch (error) {
      error.threadCreated = true;
      error.threadId = thread.id;
      error.sessionId = thread.sessionId || thread.id;
      throw error;
    }
    const turn = asRecord(startResult.turn);
    if (typeof turn.id !== "string" || turn.id.length < 4) {
      const error = new Error("Codex App Server did not return a valid role turn ID");
      error.threadCreated = true;
      error.threadId = thread.id;
      error.sessionId = thread.sessionId || thread.id;
      throw error;
    }
    const run = {
      roleId,
      threadId: thread.id,
      sessionId: thread.sessionId || thread.id,
      turnId: turn.id,
      status: turn.status || "inProgress",
      startedAt: new Date(this.now()).toISOString(),
      waitForCompletion: () => this.waitForTurn(thread.id, turn.id, { timeoutMs })
    };
    return run;
  }

  waitForTurn(threadId, turnId, { timeoutMs = this.turnTimeoutMs } = {}) {
    const key = `${threadId}:${turnId}`;
    const existing = this.turnBuffers.get(key);
    if (existing?.completed) return Promise.resolve(this.#summarizeTurn(existing));
    return new Promise((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        clearTimeout(timer);
        this.off("notification", onNotification);
        this.off("disconnected", onDisconnected);
        this.off("connectionError", onConnectionError);
      };
      const finish = (error, value) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (error) reject(error); else resolve(value);
      };
      const onDisconnected = (event) => {
        const error = new Error("Codex App Server disconnected before the turn completion was observed");
        error.code = "APP_SERVER_DISCONNECTED";
        error.details = event || null;
        finish(error);
      };
      const onConnectionError = (event) => {
        const error = new Error("Codex App Server connection failed before the turn completion was observed");
        error.code = "APP_SERVER_DISCONNECTED";
        error.details = event || null;
        finish(error);
      };
      const onNotification = ({ method, params }) => {
        const notifiedThreadId = params?.threadId;
        const notifiedTurnId = params?.turnId || params?.turn?.id;
        if (notifiedThreadId !== threadId || notifiedTurnId !== turnId) return;
        if (method === "turn/completed") {
          const buffer = this.turnBuffers.get(key) || { threadId, turnId, messages: new Map(), deltas: new Map(), completed: params.turn };
          finish(null, this.#summarizeTurn(buffer));
        }
      };
      const timer = setTimeout(() => {
        const error = new Error(`Codex team role timed out: ${roleIdSafe(threadId)}`);
        error.code = "APP_SERVER_TURN_TIMEOUT";
        finish(error);
      }, timeoutMs);
      this.on("notification", onNotification);
      this.once("disconnected", onDisconnected);
      this.once("connectionError", onConnectionError);
      if (!this.connected) onDisconnected({ reason: "already-disconnected" });
      const afterSubscribe = this.turnBuffers.get(key);
      if (afterSubscribe?.completed) finish(null, this.#summarizeTurn(afterSubscribe));
    });
  }

  #summarizeTurn(buffer) {
    const completed = asRecord(buffer.completed);
    const messages = buffer.messages.size
      ? [...buffer.messages.values()]
      : [...buffer.deltas.values()];
    return {
      threadId: buffer.threadId,
      turnId: buffer.turnId,
      status: completed.status || "unknown",
      messages,
      resultText: messages.join("\n\n").trim(),
      error: completed.error ? cleanError(completed.error.message || JSON.stringify(completed.error)) : null,
      completedAt: new Date(this.now()).toISOString()
    };
  }

  health() {
    return {
      connected: this.connected,
      commandSource: this.commandSource,
      version: this.serverInfo?.version || null,
      lastEventAt: this.lastNotificationAt,
      lastError: this.lastError
    };
  }

  #failConnection(error) {
    this.connected = false;
    this.lastError = cleanError(error);
    const connectionError = new Error(this.lastError || "Codex App Server connection failed");
    connectionError.code = "APP_SERVER_DISCONNECTED";
    this.#rejectPending(connectionError);
    this.emit("connectionError", { error: this.lastError, observedAt: new Date(this.now()).toISOString() });
  }

  #rejectPending(error) {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(error);
      this.pending.delete(id);
    }
  }

  async stop() {
    const child = this.child;
    this.child = null;
    this.connected = false;
    this.serverInfo = null;
    this.#rejectPending(Object.assign(new Error("Codex App Server client stopped"), { code: "APP_SERVER_STOPPED" }));
    this.stdoutReader?.close();
    this.stderrReader?.close();
    this.stdoutReader = null;
    this.stderrReader = null;
    if (!child) return;
    try { child.stdin.end(); } catch {}
    if (child.exitCode === null && !child.killed) {
      const timer = setTimeout(() => {
        try { child.kill(); } catch {}
      }, 1200);
      timer.unref?.();
    }
    this.emit("disconnected", { reason: "client-stopped", observedAt: new Date(this.now()).toISOString() });
  }

  async close() {
    this.closed = true;
    await this.stop();
  }
}

function roleIdSafe(threadId) {
  return typeof threadId === "string" ? threadId.slice(0, 32) : "unknown";
}

export function createCodexAppServerClient(options = {}) {
  return new CodexAppServerClient(options);
}
