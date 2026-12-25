import test from "node:test";
import assert from "node:assert/strict";
import {
  createAllowedLocationExpression,
  createHandoffReplyStatusExpression,
  createVerifyReportExpression
} from "./handoff-dom.mjs";

const target = { type: "page", url: "https://chatgpt.com/c/old-session-12345678" };
const marker = "GCA-HANDOFF-0123456789abcdef";
const report = "GPT 客户端助手本地诊断交接报告 已完成源码审查，未完成客户端 GUI 验收。";
const nextSessionId = "new-session-87654321";

function visibleElement(text) {
  return {
    innerText: text,
    disabled: false,
    getAttribute: () => null,
    getBoundingClientRect: () => ({ width: 400, height: 40 }),
    contains: () => false,
    querySelector: () => null
  };
}

function evaluateVerification({ url, composerText, userMessages }) {
  const location = new URL(url);
  const composer = visibleElement(composerText);
  const document = {
    querySelectorAll(selector) {
      if (selector.includes("contenteditable") || selector.includes("textarea")) return [composer];
      if (selector.includes("data-message-author-role")) return userMessages;
      return [];
    }
  };
  const getComputedStyle = () => ({ display: "block", visibility: "visible" });
  const expression = createVerifyReportExpression(target, marker, report);
  return new Function("location", "document", "getComputedStyle", "URL", `return ${expression}`)(
    location, document, getComputedStyle, URL
  );
}

test("delivery verification only accepts the marker inside a user message outside the composer", () => {
  const newSessionUrl = "https://chatgpt.com/c/new-session-87654321";
  const composerOnly = evaluateVerification({ url: newSessionUrl, composerText: marker, userMessages: [] });
  assert.equal(composerOnly.sessionId, "new-session-87654321");
  assert.equal(composerOnly.containsMarker, false);

  const userMessage = evaluateVerification({
    url: newSessionUrl,
    composerText: "",
    userMessages: [visibleElement(`${report} ${marker}`)]
  });
  assert.equal(userMessage.sessionId, "new-session-87654321");
  assert.equal(userMessage.containsMarker, true);

  const markerOnly = evaluateVerification({
    url: newSessionUrl,
    composerText: "",
    userMessages: [visibleElement(`仅有标记 ${marker}`)]
  });
  assert.equal(markerOnly.containsMarker, false);
});

test("delivery verification rejects an origin that changed after opening a new chat", () => {
  const result = evaluateVerification({
    url: "https://example.com/c/new-session-87654321",
    composerText: "",
    userMessages: [visibleElement(marker)]
  });
  assert.deepEqual(result, { sessionId: null, containsMarker: false });
});

test("handoff origin guard includes scheme, host, and port", () => {
  const expression = createAllowedLocationExpression({ type: "page", url: "https://chatgpt.com:443/c/example12345678" });
  assert.match(expression, /location\.protocol/);
  assert.match(expression, /location\.hostname/);
  assert.match(expression, /location\.port/);
});

function roleMessage(role, text = "", { busy = false, hideText = false } = {}) {
  const attributes = new Map([["data-message-author-role", role]]);
  if (busy) attributes.set("aria-busy", "true");
  const element = {
    getAttribute: (name) => attributes.get(name) || null,
    getBoundingClientRect: () => ({ width: 400, height: 40 }),
    contains: () => false,
    querySelector: (selector) => selector.includes("aria-busy") && busy ? {} : null
  };
  if (hideText) {
    Object.defineProperty(element, "innerText", { get() { throw new Error("assistant reply body must not be read"); } });
  } else {
    element.innerText = text;
  }
  return element;
}

function evaluateReplyStatus({
  url = "https://chatgpt.com/c/new-session-87654321",
  visible = true,
  messages = [roleMessage("user", `${report} ${marker}`)],
  buttons = [visibleElement("Send")]
} = {}) {
  const location = new URL(url);
  const composer = visibleElement("");
  const document = {
    visibilityState: visible ? "visible" : "hidden",
    querySelectorAll(selector) {
      if (selector.includes("contenteditable") || selector.includes("textarea")) return [composer];
      if (selector.includes("data-message-author-role")) return messages;
      if (selector.includes("button")) return buttons;
      return [];
    }
  };
  const getComputedStyle = () => ({ display: "block", visibility: "visible" });
  const expression = createHandoffReplyStatusExpression({ type: "page", url: target.url }, nextSessionId, marker);
  return new Function("location", "document", "getComputedStyle", "URL", `return ${expression}`)(
    location, document, getComputedStyle, URL
  );
}

test("handoff reply status distinguishes awaiting, responding, and responded without reading assistant text", () => {
  const awaiting = evaluateReplyStatus();
  assert.equal(awaiting.value, "awaiting");
  assert.equal(awaiting.status, "observed");
  assert.match(awaiting.evidence, /尚未观察到/);

  const responding = evaluateReplyStatus({
    messages: [roleMessage("user", `${report} ${marker}`), roleMessage("assistant", "", { busy: true, hideText: true })],
    buttons: [visibleElement("Stop generating")]
  });
  assert.equal(responding.value, "responding");
  assert.equal(responding.status, "observed");

  const responded = evaluateReplyStatus({
    messages: [roleMessage("user", `${report} ${marker}`), roleMessage("assistant", "", { hideText: true })]
  });
  assert.equal(responded.value, "responded");
  assert.equal(responded.status, "observed");
});

test("handoff reply status ignores assistant messages that precede the report marker", () => {
  const result = evaluateReplyStatus({
    messages: [
      roleMessage("assistant", "", { hideText: true }),
      roleMessage("user", `${report} ${marker}`)
    ]
  });
  assert.equal(result.value, "awaiting");
});

test("handoff reply status is unavailable for hidden pages, route changes, and missing report markers", () => {
  const hidden = evaluateReplyStatus({ visible: false });
  assert.equal(hidden.value, "unavailable");
  assert.equal(hidden.status, "unavailable");

  const routeChanged = evaluateReplyStatus({ url: "https://chatgpt.com/c/other-session-12345678" });
  assert.equal(routeChanged.value, "unavailable");
  assert.equal(routeChanged.status, "unavailable");

  const markerMissing = evaluateReplyStatus({ messages: [roleMessage("user", report)] });
  assert.equal(markerMissing.value, "unavailable");
  assert.equal(markerMissing.status, "unavailable");
});
