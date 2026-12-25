import test from "node:test";
import assert from "node:assert/strict";
import {
  createHostSnapshot,
  createStatusCommandExpression,
  extractSessionId,
  findVisibleObservedSession,
  isSupportedClientTarget,
  parseHostMetadata,
  parseClientStatusPanel,
  readOnlyPageExpression,
  readHostStatusSnapshot,
  visibleObservedSessionIds
} from "./host-adapter.mjs";

test("host metadata parser reads only labelled model, permission, round and step values", () => {
  assert.deepEqual(parseHostMetadata(`当前模型：gpt-6.2-sol
权限：workspace
轮次：3
步骤：7`), {
    model: "gpt-6.2-sol",
    reasoning: null,
    permissions: "workspace",
    rounds: 3,
    steps: 7
  });
});

test("host metadata parser accepts stable visible selector values", () => {
  assert.deepEqual(parseHostMetadata(null, {
    model: "gpt-6.2-sol",
    reasoning: "high",
    permissions: "workspace",
    rounds: "3",
    steps: "7"
  }), {
    model: "gpt-6.2-sol",
    reasoning: "high",
    permissions: "workspace",
    rounds: 3,
    steps: 7
  });
});

test("host metadata parser falls back to labelled text for missing selector values", () => {
  assert.deepEqual(parseHostMetadata("模型：gpt-6.2-sol\n步骤：9", {
    model: null,
    reasoning: "ultra",
    permissions: null,
    rounds: null,
    steps: null
  }), {
    model: "gpt-6.2-sol",
    reasoning: "ultra",
    permissions: null,
    rounds: null,
    steps: 9
  });
});

test("Codex status panel text is parsed into context and quota fields", () => {
  const parsed = parseClientStatusPanel(`状态
会话/聊天：01a2a09c-de1e-72a1-91b1-7da59299f222
背景信息：剩余 18%（已使用 391,431/共 475K）
额度：不可用`);
  assert.deepEqual(parsed, {
    sessionId: "01a2a09c-de1e-72a1-91b1-7da59299f222",
    contextRemainingPercentage: 18,
    contextUsedTokens: 391431,
    contextTotalTokens: 475000,
    quotaStatus: "不可用"
  });
});

test("Codex status panel retains context usage when the quota row is absent", () => {
  const parsed = parseClientStatusPanel(`状态
会话/聊天：01a2a09c-de1e-72a1-91b1-7da59299f222
背景信息：剩余 18%（已使用 391,431/共 475K）`);
  assert.deepEqual(parsed, {
    sessionId: "01a2a09c-de1e-72a1-91b1-7da59299f222",
    contextRemainingPercentage: 18,
    contextUsedTokens: 391431,
    contextTotalTokens: 475000,
    quotaStatus: null
  });
});

test("only supported ChatGPT client target origins are eligible", () => {
  assert.equal(isSupportedClientTarget({ type: "page", url: "https://chatgpt.com/c/abc12345" }), true);
  assert.equal(isSupportedClientTarget({ type: "page", url: "https://chat.openai.com/" }), true);
  assert.equal(isSupportedClientTarget({ type: "page", url: "app://codex-frame/" }), true);
  assert.equal(isSupportedClientTarget({ type: "page", url: "app://-/index.html" }), true);
  assert.equal(isSupportedClientTarget({ type: "page", url: "app://-evil/index.html" }), false);
  assert.equal(isSupportedClientTarget({ type: "page", url: "https://example.com/" }), false);
  assert.equal(isSupportedClientTarget({ type: "worker", url: "https://chatgpt.com/" }), false);
  assert.equal(isSupportedClientTarget({ type: "page", url: "not a url" }), false);
});

test("session identifiers are extracted only from recognized routes or query keys", () => {
  assert.equal(extractSessionId("https://chatgpt.com/c/01234567-89ab-cdef"), "01234567-89ab-cdef");
  assert.equal(extractSessionId("app://codex-frame/session/task_12345678"), "task_12345678");
  assert.equal(extractSessionId("https://chatgpt.com/?session_id=01234567"), "01234567");
  assert.equal(extractSessionId("https://chatgpt.com/"), null);
  assert.equal(extractSessionId("https://chatgpt.com/c/short"), null);
});

test("host snapshots retain unavailable telemetry and only derive visible generation state", () => {
  const observedAt = "2026-12-21T12:00:00.000Z";
  const target = { type: "page", url: "https://chatgpt.com/c/01234567" };
  const snapshot = createHostSnapshot(target, {
    url: target.url,
    visible: true,
    composerAvailable: true,
    controls: [{ label: "Stop generating", text: "", disabled: false }]
  }, observedAt);

  assert.equal(snapshot.connection, true);
  assert.equal(snapshot.sessionId, "01234567");
  assert.equal(snapshot.generation, "running");
  assert.equal(snapshot.model, null);
  assert.equal(snapshot.permissions, null);
  assert.equal(snapshot.metrics.tokenUsage, null);
  assert.equal(snapshot.metrics.contextUsage, null);
});

test("host snapshots retain status-panel context usage only for the matching session", () => {
  const target = { type: "page", url: "https://chatgpt.com/c/01a2a09c-de1e-72a1-91b1-7da59299f222" };
  const statusPanelText = "状态\n会话/聊天：01a2a09c-de1e-72a1-91b1-7da59299f222\n背景信息：剩余 18%（已使用 391,431/共 475K）\n额度：不可用";
  const snapshot = createHostSnapshot(target, {
    url: target.url, visible: true, composerAvailable: true, controls: [], statusPanelText
  });
  assert.equal(snapshot.metrics.tokenUsage, null, "context tokens must not be exposed as cumulative token usage");
  assert.equal(snapshot.metrics.contextUsage, 82);
  assert.equal(snapshot.clientStatus.contextTotalTokens, 475000);
  const mismatch = createHostSnapshot(target, {
    url: target.url, visible: true, composerAvailable: true,
    statusPanelText: statusPanelText.replace("01a2a09c-de1e-72a1-91b1-7da59299f222", "other-session-12345678")
  });
  assert.equal(mismatch.metrics.tokenUsage, null);
  assert.equal(mismatch.metrics.contextUsage, null);
});

test("app targets can identify a status-panel session and read labelled host metadata", () => {
  const target = { type: "page", url: "app://-/index.html" };
  const statusPanelText = `状态
会话/聊天：01a2a09c-de1e-72a1-91b1-7da59299f222
背景信息：剩余 18%（已使用 391,431/共 475K）
额度：不可用`;
  const snapshot = createHostSnapshot(target, {
    url: target.url,
    visible: true,
    composerAvailable: true,
    controls: [],
    statusPanelText,
    hostMetadataText: ["模型：gpt-6.2-sol", "权限：workspace", "轮次：3", "步骤：7"],
    hostMetadata: { model: "gpt-6.2-sol", reasoning: "high", permissions: "workspace", rounds: "3", steps: "7" }
  });
  assert.equal(snapshot.sessionId, "01a2a09c-de1e-72a1-91b1-7da59299f222");
  assert.equal(snapshot.model, "gpt-6.2-sol");
  assert.equal(snapshot.reasoning, "high");
  assert.equal(snapshot.permissions, "workspace");
  assert.equal(snapshot.metrics.rounds, 3);
  assert.equal(snapshot.metrics.steps, 7);
});

test("app targets expose current-page conversation IDs for session selection without guessing one active ID", () => {
  const target = { type: "page", url: "app://-/index.html" };
  const ids = ["01a2a59c-f843-7602-a0c7-b793c77a8703", "01a2a663-0b70-7393-9f86-8e4407914e0c"];
  const pageObservation = {
    url: target.url,
    visible: true,
    composerAvailable: true,
    controls: [],
    sessionIds: ids
  };
  const snapshot = createHostSnapshot(target, pageObservation);
  assert.equal(snapshot.sessionId, null);
  assert.deepEqual(snapshot.openSessionIds, ids);
  assert.deepEqual(visibleObservedSessionIds([{ target, pageObservation }]), ids);
  assert.equal(findVisibleObservedSession([{ target, pageObservation }], ids[1]).pageObservation, pageObservation);
  const selectedSnapshot = createHostSnapshot(target, { ...pageObservation, sessionId: ids[1] });
  assert.equal(selectedSnapshot.sessionId, ids[1]);
});

test("manual host read records fresh page identity before asking App Server to associate a thread", async () => {
  const order = [];
  const target = { type: "page", url: "app://-/index.html" };
  const snapshot = await readHostStatusSnapshot({
    target,
    readPage: async (receivedTarget) => {
      order.push("page");
      assert.equal(receivedTarget, target);
      return {
        url: target.url,
        visible: true,
        composerAvailable: true,
        sessionId: "conversation_12345678",
        sessionIds: ["conversation_12345678"],
        controls: []
      };
    },
    recordObservation: async (value, options) => {
      order.push("record");
      assert.equal(value.sessionId, "conversation_12345678");
      assert.equal(options.source, "manual-loopback-cdp-read");
    },
    refreshAppServer: async (options) => {
      order.push("app-server");
      assert.equal(options.force, true);
      assert.equal(options.target, target);
    },
    openSessionIds: ["conversation_12345678"]
  });
  assert.deepEqual(order, ["page", "record", "app-server"]);
  assert.equal(snapshot.sessionId, "conversation_12345678");
});

test("status command expression selects the client-local status menu item without sending a prompt", () => {
  const expression = createStatusCommandExpression({ type: "page", url: "https://chatgpt.com/c/01a2a09c-de1e-72a1-91b1-7da59299f222" });
  assert.match(expression, /execCommand\("insertText", false, "\/"\)/);
  assert.match(expression, /client-local-status-command-selected-without-sending-a-prompt/);
  assert.doesNotMatch(expression, /KeyboardEvent\("Enter"|\.submit\(/);
});

test("status command can be requested on the app target without a URL session route", () => {
  const expression = createStatusCommandExpression({ type: "page", url: "app://-/index.html" });
  assert.match(expression, /execCommand\("insertText", false, "\/"\)/);
  assert.doesNotMatch(expression, /status-command-session-mismatch/);
});

test("read-only observation expression does not read conversation body text", () => {
  const expression = readOnlyPageExpression();
  assert.match(expression, /querySelectorAll\("button, \[role=button\]"\)/);
  assert.match(expression, /composerEmpty/);
  assert.doesNotMatch(expression, /&& \/\(\?:额度\|速率限制\|quota/);
  assert.doesNotMatch(expression, /document\.body|innerText\s*\|\|\s*document|article/);
});

test("hidden or stale pages cannot produce an active host snapshot", () => {
  const target = { type: "page", url: "https://chatgpt.com/c/01234567" };
  const hidden = createHostSnapshot(target, {
    url: target.url,
    visible: false,
    composerAvailable: true,
    controls: [{ label: "Stop generating", disabled: false }]
  });
  assert.equal(hidden.connection, null);
  assert.equal(hidden.sessionId, null);
  assert.equal(hidden.generation, null);
  assert.equal(hidden.taskStatus, null);

  const staleRoute = createHostSnapshot(target, {
    url: "https://chatgpt.com/c/87654321",
    visible: true,
    composerAvailable: true,
    controls: [{ label: "Send", disabled: false }]
  });
  assert.equal(staleRoute.connection, null);
  assert.equal(staleRoute.sessionId, null);
  assert.equal(staleRoute.generation, null);
});

test("open CDP page route IDs are exposed as the observed session list for team binding status", () => {
  const target = { type: "page", url: "https://chatgpt.com/c/01234567" };
  const snapshot = createHostSnapshot(
    target,
    { url: target.url, visible: true, composerAvailable: true, controls: [] },
    "2026-12-21T12:00:00.000Z",
    ["01234567", "01234567", "another-session-87654321"]
  );
  assert.deepEqual(snapshot.openSessionIds, ["01234567", "another-session-87654321"]);
});

test("only visible supported pages with a matching route and usable composer are selectable inspection sessions", () => {
  const target = (sessionId, host = "chatgpt.com") => ({
    type: "page",
    url: `https://${host}/c/${sessionId}`
  });
  const observedTargets = [
    {
      target: target("visible-12345678"),
      pageObservation: { visible: true, composerAvailable: true, url: "https://chatgpt.com/c/visible-12345678" }
    },
    {
      target: target("hidden-12345678"),
      pageObservation: { visible: false, composerAvailable: true, url: "https://chatgpt.com/c/hidden-12345678" }
    },
    {
      target: target("no-composer-12345678"),
      pageObservation: { visible: true, composerAvailable: false, url: "https://chatgpt.com/c/no-composer-12345678" }
    },
    {
      target: target("stale-route-12345678"),
      pageObservation: { visible: true, composerAvailable: true, url: "https://chatgpt.com/c/other-route-12345678" }
    },
    {
      target: target("unsupported-12345678", "example.com"),
      pageObservation: { visible: true, composerAvailable: true, url: "https://example.com/c/unsupported-12345678" }
    }
  ];
  assert.deepEqual(visibleObservedSessionIds(observedTargets), ["visible-12345678"]);
  assert.equal(findVisibleObservedSession(observedTargets, "visible-12345678"), observedTargets[0]);
  assert.equal(findVisibleObservedSession(observedTargets, "hidden-12345678"), null);
  assert.equal(findVisibleObservedSession(observedTargets, "no-composer-12345678"), null);
  assert.equal(findVisibleObservedSession(observedTargets, "other-route-12345678"), null);
});


test("App Server thread association can use an observed DOM session ID on app:// without guessing", async () => {
  const { resolveAppServerThreadId } = await import("./host-adapter.mjs");
  const hostState = {
    connection: { value: true, status: "observed", source: "loopback-cdp-ui-observation", observedAt: new Date().toISOString() },
    sessionId: { value: "conversation_12345678", status: "observed", source: "loopback-cdp-ui-observation" },
    openSessionIds: { value: ["conversation_12345678"], status: "observed", source: "loopback-cdp-ui-observation" }
  };
  assert.equal(resolveAppServerThreadId("app://-/index.html", hostState), "conversation_12345678");
  assert.equal(resolveAppServerThreadId("https://chatgpt.com/c/not-open_12345678", hostState), null);
  assert.equal(resolveAppServerThreadId("app://-/index.html", hostState, { now: Date.now() + 60_000 }), null);
  assert.equal(resolveAppServerThreadId("app://-/index.html", {
    ...hostState,
    openSessionIds: { ...hostState.openSessionIds, value: [] }
  }), null);
  assert.equal(resolveAppServerThreadId("app://-/index.html", {
    ...hostState,
    connection: { value: false, status: "unavailable", source: "loopback-cdp-ui-observation" }
  }), null);
});


test("host snapshots safely ignore null and malformed controls", () => {
  const target = { type: "page", url: "https://chatgpt.com/c/01234567" };
  const snapshot = createHostSnapshot(target, {
    url: target.url, visible: true, composerAvailable: true,
    controls: [null, "Send", 7, { label: "Send", text: "", disabled: false }, { text: null }]
  });
  assert.equal(snapshot.connection, true);
  assert.equal(snapshot.generation, "idle");
});

test("host snapshots tolerate null and non-object page observations", () => {
  for (const observation of [null, undefined, "bad", 7, []]) {
    const snapshot = createHostSnapshot({ type: "page", url: "https://chatgpt.com/" }, observation);
    assert.equal(snapshot.connection, null);
    assert.equal(snapshot.sessionId, null);
    assert.equal(snapshot.generation, null);
    assert.deepEqual(snapshot.openSessionIds, []);
    assert.equal(snapshot.metrics.tokenUsage, null);
  }
});

test("host snapshots ignore malformed observation fields without leaking invalid values", () => {
  const target = { type: "page", url: "https://chatgpt.com/" };
  const snapshot = createHostSnapshot(target, {
    url: target.url, visible: true, composerAvailable: true,
    hostMetadataText: [null, 4, "模型：gpt-6.2-sol"],
    statusPanelText: null, hostMetadata: null, agentCount: "4"
  });
  assert.equal(snapshot.connection, true);
  assert.equal(snapshot.model, "gpt-6.2-sol");
  assert.equal(snapshot.agentCount, null);
});
