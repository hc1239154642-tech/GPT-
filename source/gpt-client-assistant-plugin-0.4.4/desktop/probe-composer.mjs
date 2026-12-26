import { createHostSnapshot, isSupportedClientTarget, readOnlyPageExpression } from "./host-adapter.mjs";
import { filterLoopbackRendererTargets, isAllowedRendererWebSocket } from "./cdp-endpoint.mjs";

const port = Number(process.env.GCA_CDP_PORT || 9222);
const endpoint = `http://127.0.0.1:${port}/json/list`;

function evaluateTarget(target, expression) {
  if (!isAllowedRendererWebSocket(target?.webSocketDebuggerUrl, port)) {
    return Promise.reject(new Error("Renderer CDP WebSocket must use the configured IPv4 loopback endpoint"));
  }
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(target.webSocketDebuggerUrl);
    let settled = false;
    const timer = setTimeout(() => finish(new Error("CDP evaluation timed out")), 6500);

    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { socket.close(); } catch {}
      if (error) reject(error); else resolve(value);
    };

    socket.addEventListener("open", () => {
      socket.send(JSON.stringify({
        id: 1,
        method: "Runtime.evaluate",
        params: { expression, returnByValue: true, awaitPromise: true, userGesture: false }
      }));
    }, { once: true });
    socket.addEventListener("message", (event) => {
      let message;
      try { message = JSON.parse(event.data); } catch { return; }
      if (message.id !== 1) return;
      if (message.error) return finish(new Error(message.error.message || "CDP error"));
      if (message.result?.exceptionDetails) return finish(new Error("Client metadata inspection failed"));
      finish(null, message.result?.result?.value ?? null);
    });
    socket.addEventListener("error", () => finish(new Error("Renderer CDP connection failed")), { once: true });
    socket.addEventListener("close", () => {
      if (!settled) finish(new Error("Renderer CDP connection closed"));
    }, { once: true });
  });
}

let targets;
try {
  const response = await fetch(endpoint, { signal: AbortSignal.timeout(2000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  targets = await response.json();
} catch (error) {
  process.stderr.write(`No loopback CDP endpoint was available at ${endpoint}: ${error.message}\n`);
  process.exitCode = 2;
  process.exit();
}

const supportedPages = filterLoopbackRendererTargets(targets, port).filter(isSupportedClientTarget);
if (!supportedPages.length) {
  process.stdout.write(`${JSON.stringify({ cdpConnected: true, supportedPageCount: 0, composerAvailable: false, telemetry: "unavailable" }, null, 2)}\n`);
  process.exitCode = 2;
} else {
  const results = [];
  for (const target of supportedPages) {
    try {
      const page = await evaluateTarget(target, readOnlyPageExpression());
      const host = createHostSnapshot(target, page);
      results.push({
        origin: new URL(target.url).origin,
        visible: page?.visible === true,
        focused: page?.focused === true,
        composerAvailable: page?.composerAvailable === true,
        visibleControlCount: Array.isArray(page?.controls) ? page.controls.length : null,
        generation: host.generation || "unavailable",
        sessionIdStatus: host.sessionId ? "observed" : "unavailable",
        model: "unavailable",
        permissions: "unavailable",
        metrics: "unavailable"
      });
    } catch {
      results.push({ origin: new URL(target.url).origin, composerAvailable: false, metadataStatus: "unavailable" });
    }
  }
  process.stdout.write(`${JSON.stringify({ cdpConnected: true, supportedPageCount: results.length, pages: results }, null, 2)}\n`);
  if (!results.some((result) => result.visible && result.composerAvailable)) process.exitCode = 2;
}
