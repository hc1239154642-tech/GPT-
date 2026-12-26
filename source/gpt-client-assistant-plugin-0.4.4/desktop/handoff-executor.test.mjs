import test from "node:test";
import assert from "node:assert/strict";
import { attemptClientHandoff } from "./handoff-executor.mjs";

const target = { type: "page", url: "https://chatgpt.com/c/old-session-12345678" };
const report = "任务目标：核验安装包。已完成：源码基线和本地回归已检查。未完成：宿主界面尚未验收。下一步：在独立测试客户端进行验收。";

function callbacks(overrides = {}) {
  return {
    evaluateNewChat: async () => ({ clicked: true, routeChanged: true, sessionId: null }),
    prepareReport: async () => ({ prepared: true }),
    sendReport: async () => ({ clicked: true }),
    verifyReport: async () => ({ sessionId: "new-session-87654321", containsMarker: true }),
    wait: async () => {},
    ...overrides
  };
}

test("handoff reports delivered only after a new session and report marker are both observed", async () => {
  const result = await attemptClientHandoff({ target, report, previousSessionId: "old-session-12345678", ...callbacks() });
  assert.equal(result.status, "delivered");
  assert.equal(result.reportDelivered, true);
  assert.equal(result.newSessionId, "new-session-87654321");
});

test("handoff does not send when the official new-chat navigation is not confirmed", async () => {
  let prepared = false;
  const result = await attemptClientHandoff({
    target,
    report,
    previousSessionId: "old-session-12345678",
    ...callbacks({
      evaluateNewChat: async () => ({ clicked: true, routeChanged: false, sessionId: "old-session-12345678" }),
      prepareReport: async () => { prepared = true; return { prepared: true }; }
    })
  });
  assert.equal(result.status, "failed");
  assert.equal(result.reportDelivered, false);
  assert.equal(prepared, false);
});

test("an existing draft in a new composer cannot be overwritten or reported delivered", async () => {
  let sent = false;
  const result = await attemptClientHandoff({
    target,
    report,
    previousSessionId: "old-session-12345678",
    ...callbacks({
      prepareReport: async () => ({ prepared: false, evidence: "composer-has-user-draft" }),
      sendReport: async () => { sent = true; return { clicked: true }; }
    })
  });
  assert.equal(result.status, "failed");
  assert.equal(sent, false);
  assert.equal(result.reportDelivered, false);
});

test("unknown session identity, mismatched session and missing host callbacks fail closed", async () => {
  const noSessionTarget = { type: "page", url: "https://chatgpt.com/" };
  const noSession = await attemptClientHandoff({ target: noSessionTarget, report, ...callbacks() });
  assert.equal(noSession.evidence, "old-session-id-unavailable");

  const mismatch = await attemptClientHandoff({
    target,
    report,
    previousSessionId: "different-session-12345678",
    ...callbacks()
  });
  assert.equal(mismatch.evidence, "current-session-mismatch");

  const incomplete = await attemptClientHandoff({ target, report, previousSessionId: "old-session-12345678" });
  assert.equal(incomplete.evidence, "host-ui-adapter-incomplete");
});

test("sending without complete host confirmation is marked unverified and not delivered", async () => {
  const result = await attemptClientHandoff({
    target,
    report,
    previousSessionId: "old-session-12345678",
    ...callbacks({ verifyReport: async () => ({ sessionId: null, containsMarker: true }) })
  });
  assert.equal(result.status, "unverified");
  assert.equal(result.reportDelivered, false);
  assert.equal(result.newSessionId, null);
});
