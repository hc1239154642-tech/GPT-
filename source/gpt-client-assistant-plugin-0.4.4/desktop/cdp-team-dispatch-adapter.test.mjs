import test from "node:test";
import assert from "node:assert/strict";
import { createCdpTeamDispatchAdapter, dispatchToCurrentSession } from "./cdp-team-dispatch-adapter.mjs";

const target = { type: "page", url: "https://chatgpt.com/c/old-session-12345678" };
const appTarget = { type: "page", url: "app://-/index.html" };
const dispatch = {
  dispatchId: "dispatch-0001",
  roleId: "researcher",
  roleName: "研究员",
  sourceSessionId: "old-session-12345678",
  task: "查证指定材料中的关键数据并给出来源。"
};

function createMockAdapter({
  targetValue = target,
  knownIds = ["old-session-12345678"],
  beforeIds = ["old-session-12345678"],
  afterIds = [...beforeIds, "new-session-87654321"],
  createResult = null,
  prepareResult = { prepared: true },
  sendResult = { clicked: true },
  verificationResult = null,
  throwOn = null
} = {}) {
  const calls = [];
  const adapter = createCdpTeamDispatchAdapter({
    getActiveTarget: () => targetValue,
    getKnownSessionIds: () => knownIds,
    wait: async () => {},
    evaluateTarget: async (_target, expression) => {
      calls.push(expression);
      if (throwOn === "create" && expression.includes('kind: "team-dispatch-create"')) throw new Error("create timeout");
      if (expression.includes('kind: "team-dispatch-create"')) {
        return createResult || { kind: "team-dispatch-create", clicked: true, beforeSessionIds: beforeIds };
      }
      if (expression.includes('kind: "team-dispatch-session-read"')) {
        return { kind: "team-dispatch-session-read", allowed: true, visible: true, url: "https://chatgpt.com/c/new-session-87654321", sessionIds: afterIds };
      }
      if (expression.includes('kind: "team-dispatch-prepare"')) return { kind: "team-dispatch-prepare", ...prepareResult };
      if (expression.includes('kind: "team-dispatch-send"')) return { kind: "team-dispatch-send", ...sendResult };
      if (expression.includes('kind: "team-dispatch-verify"')) {
        return {
          kind: "team-dispatch-verify",
          sessionId: verificationResult?.sessionId ?? "new-session-87654321",
          containsMarker: verificationResult?.containsMarker ?? true
        };
      }
      throw new Error(`Unexpected expression: ${expression.slice(0, 100)}`);
    }
  });
  return { adapter, calls };
}

test("a route-based role dispatch creates one new chat, sends through the official control, then verifies the user marker", async () => {
  const { adapter, calls } = createMockAdapter();
  const result = await adapter.dispatchRole(dispatch);

  assert.equal(result.status, "delivered");
  assert.equal(result.sessionId, "new-session-87654321");
  assert.match(result.marker, /^GCA-TEAM-researcher-/);
  assert.equal(result.sessionCreated, true);
  assert.equal(result.definitelyNotDelivered, false);
  assert.equal(calls.length, 5);
  assert.match(calls[0], /data-above-composer-conversation-id/);
  assert.match(calls.at(-1), /data-message-author-role="user"/);
  assert.match(calls.at(-1), new RegExp(result.marker));
  assert.doesNotMatch(calls.at(-1), /data-message-author-role="assistant"/);
});

test("a role dispatch without a source session ID stops before touching the host page", async () => {
  const { adapter, calls } = createMockAdapter();
  const result = await adapter.dispatchRole({ ...dispatch, sourceSessionId: "" });

  assert.equal(result.status, "failed");
  assert.equal(result.definitelyNotCreated, true);
  assert.match(result.evidence, /统一来源会话编号/);
  assert.equal(calls.length, 0);
});

test("role dispatch accepts the explicitly observed UI target when no task target is selected", async () => {
  const { adapter } = createMockAdapter({ targetValue: null });
  const result = await adapter.dispatchRole({ ...dispatch, target });
  assert.equal(result.status, "delivered");
  assert.equal(result.sessionId, "new-session-87654321");
});

test("an app://- role dispatch accepts a new DOM session ID without a URL route", async () => {
  const beforeIds = ["old-session-12345678", "older-session-87654321"];
  const newSessionId = "new-session-44445555";
  const calls = [];
  const adapter = createCdpTeamDispatchAdapter({
    getActiveTarget: () => appTarget,
    getKnownSessionIds: () => beforeIds,
    wait: async () => {},
    evaluateTarget: async (_target, expression) => {
      calls.push(expression);
      if (expression.includes('kind: "team-dispatch-create"')) {
        assert.match(expression, /data-above-composer-conversation-id/);
        return { clicked: true, beforeSessionIds: beforeIds };
      }
      if (expression.includes('kind: "team-dispatch-session-read"')) {
        return { allowed: true, visible: true, url: appTarget.url, sessionIds: [...beforeIds, newSessionId] };
      }
      if (expression.includes('kind: "team-dispatch-prepare"')) return { prepared: true };
      if (expression.includes('kind: "team-dispatch-send"')) return { clicked: true };
      if (expression.includes('kind: "team-dispatch-verify"')) return { sessionId: newSessionId, containsMarker: true };
      throw new Error("unexpected expression");
    }
  });

  const result = await adapter.dispatchRole({ ...dispatch, dispatchId: "dispatch-app-01" });
  assert.equal(result.status, "delivered");
  assert.equal(result.sessionId, newSessionId);
  assert.ok(calls.some((expression) => expression.includes("data-above-composer-conversation-id")));
});

test("an existing Composer draft prevents new-chat creation", async () => {
  const { adapter, calls } = createMockAdapter({
    createResult: { kind: "team-dispatch-create", clicked: false, definitelyNotCreated: true, evidence: "Composer 存在草稿" }
  });
  const result = await adapter.dispatchRole({ ...dispatch, dispatchId: "dispatch-draft" });
  assert.equal(result.status, "failed");
  assert.equal(result.definitelyNotCreated, true);
  assert.equal(calls.length, 1);
});

test("a definite pre-create rejection permits a safe retry with the same dispatch ID", async () => {
  let createRejected = true;
  let createCount = 0;
  const adapter = createCdpTeamDispatchAdapter({
    getActiveTarget: () => target,
    getKnownSessionIds: () => ["old-session-12345678"],
    wait: async () => {},
    evaluateTarget: async (_target, expression) => {
      if (expression.includes('kind: "team-dispatch-create"')) {
        createCount += 1;
        if (createRejected) {
          createRejected = false;
          return { clicked: false, definitelyNotCreated: true, evidence: "Composer 存在草稿" };
        }
        return { clicked: true, beforeSessionIds: ["old-session-12345678"] };
      }
      if (expression.includes('kind: "team-dispatch-session-read"')) {
        return { allowed: true, visible: true, url: target.url, sessionIds: ["old-session-12345678", "new-session-87654321"] };
      }
      if (expression.includes('kind: "team-dispatch-prepare"')) return { prepared: true };
      if (expression.includes('kind: "team-dispatch-send"')) return { clicked: true };
      if (expression.includes('kind: "team-dispatch-verify"')) return { sessionId: "new-session-87654321", containsMarker: true };
      return { cleared: true };
    }
  });
  const first = await adapter.dispatchRole({ ...dispatch, dispatchId: "dispatch-safe-retry" });
  const second = await adapter.dispatchRole({ ...dispatch, dispatchId: "dispatch-safe-retry" });
  assert.equal(first.status, "failed");
  assert.equal(first.definitelyNotCreated, true);
  assert.equal(second.status, "delivered");
  assert.equal(createCount, 2);
});

test("a clicked new-chat action without one new ID remains unverified", async () => {
  const beforeIds = ["old-session-12345678"];
  const { adapter, calls } = createMockAdapter({ beforeIds, afterIds: beforeIds });
  const result = await adapter.dispatchRole({ ...dispatch, dispatchId: "dispatch-no-id" });
  assert.equal(result.status, "unverified");
  assert.equal(result.definitelyNotCreated, false);
  assert.equal(result.sessionId, null);
  assert.equal(calls.length, 21);
});

test("a confirmed session with an unavailable Send control is a definite delivery failure", async () => {
  const { adapter } = createMockAdapter({ sendResult: { clicked: false, evidence: "官方发送控件不可用" } });
  const result = await adapter.dispatchRole({ ...dispatch, dispatchId: "dispatch-no-send" });
  assert.equal(result.status, "failed");
  assert.equal(result.sessionId, "new-session-87654321");
  assert.equal(result.sessionCreated, true);
  assert.equal(result.definitelyNotCreated, false);
  assert.equal(result.definitelyNotDelivered, true);
});

test("an unverified send receipt cannot be retried with the same dispatch ID", async () => {
  const { adapter, calls } = createMockAdapter({ verificationResult: { containsMarker: false } });
  const first = await adapter.dispatchRole({ ...dispatch, dispatchId: "dispatch-unverified" });
  const callCount = calls.length;
  const second = await adapter.dispatchRole({ ...dispatch, dispatchId: "dispatch-unverified" });
  assert.equal(first.status, "unverified");
  assert.equal(second.status, "unverified");
  assert.equal(second.repeatedDispatchId, true);
  assert.equal(calls.length, callCount);
});

test("concurrent calls with one dispatch ID share a single new-chat attempt", async () => {
  const { adapter, calls } = createMockAdapter();
  const [first, second] = await Promise.all([
    adapter.dispatchRole({ ...dispatch, dispatchId: "dispatch-parallel" }),
    adapter.dispatchRole({ ...dispatch, dispatchId: "dispatch-parallel" })
  ]);
  assert.equal(first.status, "delivered");
  assert.equal(second.status, "delivered");
  assert.equal(calls.filter((expression) => expression.includes('kind: "team-dispatch-create"')).length, 1);
});

test("a transport timeout during new-chat click is unverified instead of safe to retry", async () => {
  const { adapter } = createMockAdapter({ throwOn: "create" });
  const result = await adapter.dispatchRole({ ...dispatch, dispatchId: "dispatch-timeout" });
  assert.equal(result.status, "unverified");
  assert.equal(result.definitelyNotCreated, false);
  assert.equal(result.definitelyNotDelivered, true);
});

test("generated browser expressions parse as JavaScript", async () => {
  const { adapter, calls } = createMockAdapter({
    prepareResult: { prepared: false, evidence: "stop after prepare" }
  });
  await adapter.dispatchRole({ ...dispatch, dispatchId: "dispatch-parse" });
  for (const expression of calls) assert.doesNotThrow(() => new Function(`return ${expression}`));
});

function createCurrentSessionDispatch({ inspection, send, verify, throwOnSend = false } = {}) {
  const calls = [];
  const evaluateTarget = async (_target, expression) => {
    calls.push(expression);
    if (expression.includes('kind: "team-dispatch-current-inspect"')) {
      return inspection || { matched: true, sessionId: "selected-session-44445555", composerEmpty: true, markerExists: false };
    }
    if (expression.includes('kind: "team-dispatch-prepare"')) return { prepared: true };
    if (expression.includes('kind: "team-dispatch-send"')) {
      if (throwOnSend) throw new Error("send timed out");
      return send || { clicked: true };
    }
    if (expression.includes('kind: "team-dispatch-verify"')) {
      return verify || { sessionId: "selected-session-44445555", containsMarker: true };
    }
    if (expression.includes("cleared: false")) return { cleared: true };
    throw new Error(`Unexpected expression: ${expression.slice(0, 100)}`);
  };
  return { evaluateTarget, calls };
}

test("dispatchToCurrentSession sends through the official UI and verifies the selected route session", async () => {
  const { evaluateTarget, calls } = createCurrentSessionDispatch();
  const result = await dispatchToCurrentSession({
    target,
    sessionId: "selected-session-44445555",
    prompt: "Review the current task and report evidence-backed next steps.",
    marker: "GCA-TEAM-current-session-1234",
    evaluateTarget
  });
  assert.equal(result.status, "delivered");
  assert.equal(result.sessionId, "selected-session-44445555");
  assert.equal(calls.length, 4);
  assert.match(calls[0], /data-above-composer-conversation-id/);
  assert.match(calls[2], /已点击官方发送控件/);
  assert.match(calls[3], /data-message-author-role="user"/);
});

test("dispatchToCurrentSession refuses a different live session before touching the Composer", async () => {
  const { evaluateTarget, calls } = createCurrentSessionDispatch({ inspection: { matched: false, evidence: "会话编号不匹配" } });
  const result = await dispatchToCurrentSession({
    target: appTarget,
    sessionId: "selected-session-44445555",
    prompt: "Review the current task and report evidence-backed next steps.",
    marker: "GCA-TEAM-current-session-1234",
    evaluateTarget
  });
  assert.equal(result.status, "failed");
  assert.equal(result.definitelyNotDelivered, true);
  assert.equal(calls.length, 1);
});

test("dispatchToCurrentSession refuses an existing Composer draft", async () => {
  const { evaluateTarget, calls } = createCurrentSessionDispatch({ inspection: { matched: true, composerEmpty: false, markerExists: false } });
  const result = await dispatchToCurrentSession({
    target,
    sessionId: "selected-session-44445555",
    prompt: "Review the current task and report evidence-backed next steps.",
    marker: "GCA-TEAM-current-session-1234",
    evaluateTarget
  });
  assert.equal(result.status, "failed");
  assert.equal(result.definitelyNotDelivered, true);
  assert.equal(calls.length, 1);
});

test("dispatchToCurrentSession treats an ambiguous official send as unverified", async () => {
  const { evaluateTarget, calls } = createCurrentSessionDispatch({ throwOnSend: true });
  const result = await dispatchToCurrentSession({
    target,
    sessionId: "selected-session-44445555",
    prompt: "Review the current task and report evidence-backed next steps.",
    marker: "GCA-TEAM-current-session-1234",
    evaluateTarget
  });
  assert.equal(result.status, "unverified");
  assert.equal(result.definitelyNotDelivered, false);
  assert.equal(calls.filter((expression) => expression.includes('kind: "team-dispatch-send"')).length, 1);
});

test("dispatchToCurrentSession recognizes an existing matching marker without sending again", async () => {
  const { evaluateTarget, calls } = createCurrentSessionDispatch({
    inspection: { matched: true, composerEmpty: true, markerExists: true }
  });
  const result = await dispatchToCurrentSession({
    target,
    sessionId: "selected-session-44445555",
    prompt: "Review the current task and report evidence-backed next steps.",
    marker: "GCA-TEAM-current-session-1234",
    evaluateTarget
  });
  assert.equal(result.status, "delivered");
  assert.match(result.evidence, /无需重复发送/);
  assert.equal(calls.length, 1);
});
