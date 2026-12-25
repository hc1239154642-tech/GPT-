import { createInterface } from "node:readline";

let nextThread = 1;
function send(message) { process.stdout.write(`${JSON.stringify(message)}\n`); }
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
lines.on("line", (line) => {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  const { id, method, params = {} } = message;
  if (method === "initialized") return;
  if (method === "initialize") return send({ id, result: { serverInfo: { name: "fake-codex", version: "test-1" } } });
  if (method === "account/read") return send({ id, result: { account: { authMode: "chatgpt", planType: "pro" } } });
  if (method === "account/rateLimits/read") return send({ id, result: { rateLimits: { limitId: "codex", primary: { usedPercent: 37, windowDurationMins: 300, resetsAt: 1_900_000_000 } } } });
  if (method === "account/usage/read") return send({ id, result: { summary: { lifetimeTokens: 1_234_567 }, dailyUsageBuckets: [] } });
  if (method === "thread/list") return send({ id, result: { data: [
    { id: "thr_existing_12345678", sessionId: "thr_existing_12345678", status: { type: "active" }, modelProvider: "openai", updatedAt: 1_900_000_000 },
    { id: "thr_fork_123456789", sessionId: "root_session_12345678", status: { type: "idle" }, modelProvider: "openai", updatedAt: 1_899_000_000 },
    { id: "thr_fork_987654321", sessionId: "root_session_12345678", status: { type: "idle" }, modelProvider: "openai", updatedAt: 1_898_000_000 }
  ] } });
  if (method === "thread/read") return send({ id, result: { thread: { id: params.threadId, status: { type: "active", activeFlags: [] }, ephemeral: false } } });
  if (method === "thread/turns/list") {
    if (params.cursor === "older-turns") {
      return send({ id, result: { data: [{ id: "turn_older", status: "interrupted", items: [] }], nextCursor: null, backwardsCursor: null } });
    }
    return send({ id, result: { data: [{ id: "turn_latest", status: "completed", items: [] }], nextCursor: "older-turns", backwardsCursor: null } });
  }
  if (method === "thread/loaded/list") return send({ id, result: { data: [] } });
  if (method === "thread/resume") return send({ id, result: { thread: { id: params.threadId, name: "Resumed thread", model: "gpt-6.1-sol", reasoningEffort: "high" } } });
  if (method === "thread/start") {
    if (params.approvalPolicy !== "never" || params.sandbox !== "workspace-write") {
      return send({ id, error: { code: -32602, message: "Team thread must use non-interactive workspace-write policy" } });
    }
    if (String(params.cwd || "").includes("thread-start-timeout")) return;
    const threadId = `thr_new_${String(nextThread++).padStart(12, "0")}`;
    send({ id, result: { thread: { id: threadId, sessionId: threadId } } });
    return;
  }
  if (method === "turn/start") {
    if (params.approvalPolicy !== "never" || params.sandboxPolicy?.type !== "workspaceWrite"
      || params.sandboxPolicy?.networkAccess !== false
      || !Array.isArray(params.sandboxPolicy?.writableRoots)
      || params.sandboxPolicy.writableRoots.length === 0) {
      return send({ id, error: { code: -32602, message: "Team turn must disable network access and constrain writable roots" } });
    }
    const turnId = `turn_${params.threadId.slice(-4)}`;
    send({ id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
    if (!String(params.input?.[0]?.text || "").includes("fixture-hold-open")) {
      setTimeout(() => {
        send({ method: "turn/started", params: { threadId: params.threadId, turn: { id: turnId, status: "inProgress" } } });
        send({ method: "item/completed", params: { threadId: params.threadId, turnId, item: { id: "agent-1", type: "agentMessage", text: `Completed role in ${params.cwd}` } } });
        send({ method: "thread/tokenUsage/updated", params: { threadId: params.threadId, tokenUsage: { total: 42 } } });
        send({ method: "turn/completed", params: { threadId: params.threadId, turn: { id: turnId, status: "completed" } } });
      }, 15);
    }
    return;
  }
  send({ id, error: { code: -32601, message: `Unknown method ${method}` } });
});
