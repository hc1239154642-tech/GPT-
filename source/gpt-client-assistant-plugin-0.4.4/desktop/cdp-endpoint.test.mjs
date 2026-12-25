import test from "node:test";
import assert from "node:assert/strict";
import { filterLoopbackRendererTargets, isAllowedRendererWebSocket } from "./cdp-endpoint.mjs";

test("renderer WebSocket targets must use the configured IPv4 loopback CDP endpoint", () => {
  assert.equal(isAllowedRendererWebSocket("ws://127.0.0.1:9222/devtools/page/renderer-id", 9222), true);
  assert.equal(isAllowedRendererWebSocket("ws://127.0.0.1/devtools/page/renderer-id", 80), true);
  assert.equal(isAllowedRendererWebSocket("wss://127.0.0.1:9222/devtools/page/renderer-id", 9222), false);
  assert.equal(isAllowedRendererWebSocket("ws://localhost:9222/devtools/page/renderer-id", 9222), false);
  assert.equal(isAllowedRendererWebSocket("ws://192.168.1.8:9222/devtools/page/renderer-id", 9222), false);
  assert.equal(isAllowedRendererWebSocket("ws://127.0.0.1:9223/devtools/page/renderer-id", 9222), false);
  assert.equal(isAllowedRendererWebSocket("ws://user@127.0.0.1:9222/devtools/page/renderer-id", 9222), false);
  assert.equal(isAllowedRendererWebSocket("ws://127.0.0.1:9222/devtools/browser/browser-id", 9222), false);
  assert.equal(isAllowedRendererWebSocket("not a URL", 9222), false);
});

test("probe and toolbar target selection share the loopback-only renderer filter", () => {
  const targets = [
    { type: "page", id: "safe", webSocketDebuggerUrl: "ws://127.0.0.1:9222/devtools/page/safe" },
    { type: "page", id: "remote", webSocketDebuggerUrl: "ws://192.168.1.2:9222/devtools/page/remote" },
    { type: "page", id: "wrong-port", webSocketDebuggerUrl: "ws://127.0.0.1:9223/devtools/page/wrong-port" },
    { type: "browser", id: "browser", webSocketDebuggerUrl: "ws://127.0.0.1:9222/devtools/browser/browser" }
  ];
  assert.deepEqual(filterLoopbackRendererTargets(targets, 9222).map((target) => target.id), ["safe"]);
});
