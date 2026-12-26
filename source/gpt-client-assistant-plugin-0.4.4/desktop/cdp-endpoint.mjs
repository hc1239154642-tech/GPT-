export function isAllowedRendererWebSocket(endpoint, expectedPort) {
  const port = Number(expectedPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535 || typeof endpoint !== "string") return false;

  let url;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }

  const endpointPort = url.port ? Number(url.port) : 80;
  return url.protocol === "ws:"
    && url.hostname === "127.0.0.1"
    && endpointPort === port
    && url.username === ""
    && url.password === ""
    && url.pathname.startsWith("/devtools/page/")
    && url.pathname.length > "/devtools/page/".length
    && url.search === ""
    && url.hash === "";
}

export function filterLoopbackRendererTargets(targets, expectedPort) {
  if (!Array.isArray(targets)) return [];
  return targets.filter((target) => target?.type === "page"
    && isAllowedRendererWebSocket(target.webSocketDebuggerUrl, expectedPort));
}
