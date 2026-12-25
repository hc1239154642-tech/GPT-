import test from "node:test";
import assert from "node:assert/strict";
import { createCdpHandoffAdapter } from "./cdp-handoff-adapter.mjs";
import { createHandoffMarker } from "./handoff-executor.mjs";

const target = { type: "page", url: "https://chatgpt.com/c/old-session-12345678" };
const newUrl = "https://chatgpt.com/c/new-session-87654321";
const report = "GPT 客户端助手本地诊断交接报告\n已完成源码审查，未完成客户端 GUI 验收。下一步核验桌面 UI 的实际位置与新会话交付回执。";
const previousSessionId = "old-session-12345678";
const nextSessionId = "new-session-87654321";
const taskId = "task-0001";

function createAdapter({ activeChecks = [true], currentTarget = target, routeUrl = newUrl, knownSessions = [previousSessionId], sendAccepted = true, existingMarker = false } = {}) {
  let activeIndex = 0;
  const calls = [];
  const adapter = createCdpHandoffAdapter({
    getActiveTarget: () => currentTarget,
    getKnownSessionIds: () => knownSessions,
    readState: async () => ({ handoff: { oldSessionId: previousSessionId } }),
    isTaskActive: async (expectedTaskId) => expectedTaskId === taskId
      && activeChecks[Math.min(activeIndex++, activeChecks.length - 1)],
    wait: async () => {},
    evaluateTarget: async (_target, expression) => {
      if (expression.includes("current-session-mismatch")) {
        calls.push("new-chat");
        return { clicked: true };
      }
      if (expression.includes("url: location.href")) {
        calls.push("route-read");
        return { url: routeUrl };
      }
      if (expression.includes("report-marker-read-back-from-composer")) {
        calls.push("prepare");
        assert.match(expression, /chatgpt\.com/);
        if (existingMarker && expression.includes("handoff-marker-already-present-in-current-session")) {
          return { prepared: true, alreadyDelivered: true, evidence: "handoff-marker-already-present-in-current-session" };
        }
        return { prepared: true, evidence: "report-marker-read-back-from-composer" };
      }
      if (expression.includes("official-send-control-clicked")) {
        calls.push("send");
        assert.match(expression, /Composer 内容已变化/);
        assert.match(expression, /new-session-87654321/);
        return sendAccepted
          ? { clicked: true, evidence: "official-send-control-clicked" }
          : { clicked: false, evidence: "Composer 内容已变化，报告未发送" };
      }
      if (expression.includes("data-message-author-role")) {
        calls.push("verify");
        return { sessionId: nextSessionId, containsMarker: true };
      }
      throw new Error(`Unexpected UI expression: ${expression.slice(0, 80)}`);
    }
  });
  return { adapter, calls };
}

test("production CDP adapter completes new chat, report send and user-message verification in order", async () => {
  const { adapter, calls } = createAdapter({ activeChecks: [true, true, true, true] });
  const created = await adapter.createSession({ taskId, report, previousSessionId, attemptId: "attempt-1", deadlineAt: new Date(Date.now() + 60_000).toISOString() });
  assert.equal(created.status, "created");
  assert.equal(created.sessionId, nextSessionId);
  assert.deepEqual(calls, ["new-chat", "route-read"]);

  const delivered = await adapter.deliverReport({ taskId, report, sessionId: nextSessionId, deadlineAt: new Date(Date.now() + 60_000).toISOString() });
  assert.equal(delivered.status, "delivered");
  assert.match(delivered.source, /user-message-dom/);
  assert.deepEqual(calls, ["new-chat", "route-read", "prepare", "send", "verify"]);
});

test("production CDP adapter checks completion/deadline before sending after report preparation", async () => {
  const { adapter, calls } = createAdapter({ activeChecks: [true, true, true, false] });
  const created = await adapter.createSession({ taskId, report, previousSessionId, attemptId: "attempt-2", deadlineAt: new Date(Date.now() + 60_000).toISOString() });
  assert.equal(created.status, "created");
  assert.equal(created.sessionId, nextSessionId);
  const delivered = await adapter.deliverReport({ taskId, report, sessionId: nextSessionId, deadlineAt: new Date(Date.now() + 60_000).toISOString() });
  assert.equal(delivered.status, "failed");
  assert.deepEqual(calls, ["new-chat", "route-read", "prepare"]);
  assert.equal(calls.includes("send"), false);
});

test("production CDP adapter refuses any action when the active target disappears", async () => {
  const { adapter, calls } = createAdapter({ currentTarget: null });
  const result = await adapter.createSession({ taskId, report, previousSessionId, attemptId: "attempt-3", deadlineAt: new Date(Date.now() + 60_000).toISOString() });
  assert.equal(result.status, "failed");
  assert.equal(result.definitelyNotCreated, true);
  assert.deepEqual(calls, []);
});

test("production CDP adapter does not mistake an already known third session for the new conversation", async () => {
  const thirdSessionId = "existing-third-session";
  const thirdSessionUrl = `https://chatgpt.com/c/${thirdSessionId}`;
  const { adapter, calls } = createAdapter({ routeUrl: thirdSessionUrl, knownSessions: [previousSessionId, thirdSessionId] });
  const created = await adapter.createSession({ taskId, report, previousSessionId, attemptId: "attempt-4", deadlineAt: new Date(Date.now() + 60_000).toISOString() });
  assert.equal(created.status, "failed");
  assert.equal(created.definitelyNotCreated, true);
  assert.deepEqual(calls, ["new-chat", "route-read"]);
});

test("production CDP adapter refuses to send if the composer changed after report preparation", async () => {
  const { adapter, calls } = createAdapter({ activeChecks: [true, true, true], sendAccepted: false });
  const created = await adapter.createSession({ taskId, report, previousSessionId, attemptId: "attempt-edit", deadlineAt: new Date(Date.now() + 60_000).toISOString() });
  const delivered = await adapter.deliverReport({ taskId, report, sessionId: nextSessionId, deadlineAt: new Date(Date.now() + 60_000).toISOString() });
  assert.equal(created.sessionId, nextSessionId);
  assert.equal(delivered.status, "failed");
  assert.equal(delivered.evidence, "Composer 内容已变化，报告未发送");
  assert.deepEqual(calls, ["new-chat", "route-read", "prepare", "send"]);
});

test("production CDP adapter detects an existing handoff marker and does not send twice", async () => {
  const { adapter, calls } = createAdapter({ activeChecks: [true, true], existingMarker: true });
  const created = await adapter.createSession({ taskId, report, previousSessionId, attemptId: "attempt-existing", deadlineAt: new Date(Date.now() + 60_000).toISOString() });
  const delivery = await adapter.deliverReport({ taskId, report, sessionId: nextSessionId, deadlineAt: new Date(Date.now() + 60_000).toISOString() });
  assert.equal(created.sessionId, nextSessionId);
  assert.equal(delivery.status, "delivered");
  assert.ok(calls.includes("verify"));
  assert.equal(calls.includes("send"), false);
});

test("handoff creation and delivery target the old and new session routes explicitly", async () => {
  const newTarget = { type: "page", url: newUrl };
  const evaluatedTargets = [];
  const calls = [];
  const adapter = createCdpHandoffAdapter({
    getActiveTarget: () => ({ type: "page", url: "https://chatgpt.com/c/unrelated-session-11111111" }),
    getTargetForSession: (sessionId) => sessionId === previousSessionId ? target : sessionId === nextSessionId ? newTarget : null,
    getKnownSessionIds: () => [previousSessionId],
    readState: async () => ({ handoff: { oldSessionId: previousSessionId } }),
    isTaskActive: async (expectedTaskId) => expectedTaskId === taskId,
    wait: async () => {},
    evaluateTarget: async (evaluatedTarget, expression) => {
      evaluatedTargets.push(evaluatedTarget);
      if (expression.includes("current-session-mismatch")) {
        calls.push("create");
        return { clicked: true };
      }
      if (expression.includes("url: location.href")) return { url: newUrl };
      if (expression.includes("report-marker-read-back-from-composer")) {
        calls.push("prepare");
        return { prepared: true };
      }
      if (expression.includes("official-send-control-clicked")) {
        calls.push("send");
        return { clicked: true };
      }
      if (expression.includes("data-message-author-role")) {
        calls.push("verify");
        return { sessionId: nextSessionId, containsMarker: true };
      }
      throw new Error(`Unexpected handoff expression: ${expression.slice(0, 80)}`);
    }
  });

  const created = await adapter.createSession({
    taskId,
    report,
    previousSessionId,
    deadlineAt: new Date(Date.now() + 60_000).toISOString()
  });
  assert.equal(created.sessionId, nextSessionId);
  const delivered = await adapter.deliverReport({
    taskId,
    report,
    sessionId: nextSessionId,
    deadlineAt: new Date(Date.now() + 60_000).toISOString()
  });
  assert.equal(delivered.status, "delivered");
  assert.deepEqual(calls, ["create", "prepare", "send", "verify"]);
  assert.equal(evaluatedTargets[0], target);
  assert.equal(evaluatedTargets.at(-1), newTarget);
});

test("handoff adapter rejects a stale task generation before new-session navigation", async () => {
  const { adapter, calls } = createAdapter();
  const result = await adapter.createSession({
    taskId: "old-task-generation",
    report,
    previousSessionId,
    attemptId: "old-attempt",
    deadlineAt: new Date(Date.now() + 60_000).toISOString()
  });
  assert.equal(result.status, "failed");
  assert.equal(result.definitelyNotCreated, true);
  assert.deepEqual(calls, []);
});

test("handoff adapter blocks delivery when task changes after report preparation", async () => {
  let active = true;
  const calls = [];
  const adapter = createCdpHandoffAdapter({
    getActiveTarget: () => target,
    getKnownSessionIds: () => [previousSessionId],
    readState: async () => ({ handoff: { oldSessionId: previousSessionId } }),
    isTaskActive: async (expectedTaskId) => expectedTaskId === taskId && active,
    wait: async () => {},
    evaluateTarget: async (_target, expression) => {
      if (expression.includes("report-marker-read-back-from-composer")) {
        calls.push("prepare");
        active = false;
        return { prepared: true, evidence: "report-marker-read-back-from-composer" };
      }
      calls.push("send");
      return { clicked: true };
    }
  });
  const result = await adapter.deliverReport({
    taskId,
    report,
    sessionId: nextSessionId,
    deadlineAt: new Date(Date.now() + 60_000).toISOString()
  });
  assert.equal(result.status, "failed");
  assert.equal(result.definitelyNotDelivered, true);
  assert.deepEqual(calls, ["prepare"]);
});

test("handoff reply observation requires the delivered report and exact task generation", async () => {
  let evaluated = false;
  const adapter = createCdpHandoffAdapter({
    getActiveTarget: () => ({ type: "page", url: `https://chatgpt.com/c/${nextSessionId}` }),
    getKnownSessionIds: () => [previousSessionId, nextSessionId],
    readState: async () => ({
      task: { taskId },
      handoff: { status: "delivered", newSessionId: nextSessionId, oldSessionId: previousSessionId, report: { content: report } }
    }),
    isTaskActive: async () => true,
    evaluateTarget: async (_target, expression) => {
      evaluated = true;
      assert.ok(expression.includes(createHandoffMarker(report, previousSessionId)));
      return {
        sessionId: nextSessionId,
        value: "responded",
        status: "observed",
        source: "loopback-cdp-reply-dom",
        observedAt: new Date().toISOString(),
        evidence: "交接报告之后已出现助手回复，且发送控件处于空闲状态"
      };
    }
  });
  const result = await adapter.observeReplyStatus({ taskId, sessionId: nextSessionId, report });
  assert.equal(result.value, "responded");
  assert.equal(result.status, "observed");
  assert.equal(evaluated, true);
});

test("handoff reply observation does not inspect another task, session, or handoff status", async () => {
  let evaluated = false;
  const adapter = createCdpHandoffAdapter({
    getActiveTarget: () => ({ type: "page", url: `https://chatgpt.com/c/${nextSessionId}` }),
    readState: async () => ({
      task: { taskId: "different-task" },
      handoff: { status: "created-undelivered", newSessionId: nextSessionId, oldSessionId: previousSessionId, report: { content: report } }
    }),
    isTaskActive: async () => true,
    evaluateTarget: async () => { evaluated = true; return null; }
  });
  const result = await adapter.observeReplyStatus({ taskId, sessionId: nextSessionId, report });
  assert.equal(result.value, "unavailable");
  assert.equal(result.status, "unavailable");
  assert.equal(evaluated, false);
});

test("handoff reply observation refuses a session-specific target that points elsewhere", async () => {
  let evaluated = false;
  const adapter = createCdpHandoffAdapter({
    getActiveTarget: () => target,
    getTargetForSession: () => target,
    readState: async () => ({
      task: { taskId },
      handoff: { status: "delivered", newSessionId: nextSessionId, oldSessionId: previousSessionId, report: { content: report } }
    }),
    isTaskActive: async () => true,
    evaluateTarget: async () => { evaluated = true; return null; }
  });
  const result = await adapter.observeReplyStatus({ taskId, sessionId: nextSessionId, report });
  assert.equal(result.value, "unavailable");
  assert.equal(result.status, "unavailable");
  assert.equal(evaluated, false);
});
