const UNAVAILABLE = Object.freeze({ value: null, status: "unavailable", source: null, observedAt: null });

const CLIENT_HTTPS_HOSTS = new Set(["chatgpt.com", "chat.openai.com"]);
// The current Windows Codex MSIX exposes its renderer as app://-/index.html
// when launched with the loopback CDP switch. Keep the allow-list exact so
// arbitrary app:// pages are never treated as a supported client target.
const CLIENT_APP_TARGETS = new Set(["app://codex-frame", "codex-frame://codex-frame", "app://-"]);

export function isSupportedClientTarget(target) {
  if (!target || target.type !== "page" || typeof target.url !== "string") return false;
  let url;
  try {
    url = new URL(target.url);
  } catch {
    return false;
  }

  if (url.protocol === "https:") return CLIENT_HTTPS_HOSTS.has(url.hostname.toLowerCase());
  return CLIENT_APP_TARGETS.has(`${url.protocol}//${url.host}`.toLowerCase());
}

export function extractSessionId(urlValue) {
  if (typeof urlValue !== "string") return null;
  let url;
  try {
    url = new URL(urlValue);
  } catch {
    return null;
  }

  const routePatterns = [
    /\/(?:c|chat|conversation|thread|sessions?)\/([a-z\d_-]{8,})\b/i,
    /\/(?:codex\/)?(?:task|session)\/([a-z\d_-]{8,})\b/i
  ];
  for (const pattern of routePatterns) {
    const match = url.pathname.match(pattern);
    if (match) return match[1];
  }

  for (const key of ["conversation_id", "session_id"]) {
    const value = url.searchParams.get(key);
    if (value && /^[a-z\d_-]{8,}$/i.test(value)) return value;
  }
  return null;
}

export function resolveAppServerThreadId(routeUrl, hostState, { now = Date.now(), maxAgeMs = 30_000 } = {}) {
  const source = "loopback-cdp-ui-observation";
  const connection = hostState?.connection;
  const openSessions = hostState?.openSessionIds;
  if (connection?.status !== "observed" || connection.value !== true || connection.source !== source) return null;
  if (openSessions?.status !== "observed" || openSessions.source !== source || !Array.isArray(openSessions.value)) return null;
  const observedAt = Date.parse(connection.observedAt || "");
  if (!Number.isFinite(observedAt) || now - observedAt < -5_000 || now - observedAt > maxAgeMs) return null;

  const routeSessionId = extractSessionId(routeUrl);
  if (routeSessionId) return openSessions.value.includes(routeSessionId) ? routeSessionId : null;
  const session = hostState?.sessionId;
  if (session?.status !== "observed" || session.source !== source
      || typeof session.value !== "string" || !/^[a-z\d_-]{8,}$/i.test(session.value)) return null;
  return openSessions.value.includes(session.value) ? session.value : null;
}

export function readOnlyPageExpression() {
  return String.raw`(async () => {
    const isVisible = (element) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    const isConversationElement = (element) => element.closest(
      "[data-message-author-role], [data-response-update-turn], [data-turn-activity-window], [data-turn-summary-slot], [class*='MarkdownRoot'], [class*='rich-text-'], [class*='bg-user-message'], [class*='bubble-']"
    );
    const controls = Array.from(document.querySelectorAll("button, [role=button]"))
      .filter(isVisible)
      .slice(0, 300)
      .map((element) => ({
        label: element.getAttribute("aria-label") || "",
        title: element.getAttribute("title") || "",
        testId: element.getAttribute("data-testid") || "",
        text: (element.innerText || "").trim().slice(0, 80),
        disabled: Boolean(element.disabled || element.getAttribute("aria-disabled") === "true")
      }));
    const composer = Array.from(document.querySelectorAll('[contenteditable="true"], textarea, [role="textbox"]'))
      .find((element) => isVisible(element) && !element.closest("#gpt-client-assistant-toolbar-root"));
    const composerAvailable = Boolean(composer);
    const composerEmpty = composer
      ? String(composer.value ?? composer.innerText ?? composer.textContent ?? "").trim().length === 0
      : false;
    const agentCountMatch = Array.from(document.querySelectorAll("body *"))
      .filter((element) => isVisible(element)
        && !element.closest("#gpt-client-assistant-toolbar-root")
        && !isConversationElement(element)
        && !element.querySelector("body *"))
      .map((element) => String(element.innerText || element.textContent || "").replace(/\s+/g, " ").trim())
      .map((text) => text.match(/^团队\s+(\d+)$/))
      .find(Boolean);
    const agentCount = agentCountMatch ? Number(agentCountMatch[1]) : null;
    const statusText = Array.from(document.querySelectorAll("body *"))
      .filter((element) => isVisible(element)
        && !element.closest("#gpt-client-assistant-toolbar-root")
        && !isConversationElement(element)
        && !element.querySelector("[data-message-author-role], [data-response-update-turn], [data-turn-activity-window]"))
      .map((element) => String(element.innerText || "").trim())
      .filter((text) => text.length > 0 && text.length <= 700
        && /(?:会话\s*\/\s*聊天|聊天\s*ID|chat\s*id)/i.test(text)
        && /(?:背景信息|上下文用量|context\s*(?:window|usage))/i.test(text))
      .sort((left, right) => left.length - right.length)[0] || null;
    const hostMetadataText = Array.from(document.querySelectorAll("body *"))
      .filter((element) => isVisible(element)
        && element.children.length === 0
        && !element.closest("#gpt-client-assistant-toolbar-root")
        && !isConversationElement(element)
        && !element.closest('[data-testid*="message"], [data-testid*="conversation"]'))
      .map((element) => String(element.innerText || element.textContent || "").replace(/\s+/g, " ").trim())
      .filter((text) => text.length > 0 && text.length <= 160
        && /(?:模型|model|权限|permission|access|轮次|rounds?|turns?|步骤|steps?)/i.test(text))
      .slice(0, 32);
    const isHostMetadataElement = (element) => element
      && isVisible(element)
      && !element.closest("#gpt-client-assistant-toolbar-root")
      && !isConversationElement(element);
    const readMetadataValue = (selector, preferText = false) => {
      const element = Array.from(document.querySelectorAll(selector)).find(isHostMetadataElement);
      if (!element) return null;
      const textValue = String(element.innerText || element.textContent || "").replace(/\s+/g, " ").trim();
      const value = preferText
        ? textValue || element.getAttribute("data-value") || element.getAttribute("aria-label")
        : element.getAttribute("data-model-selection-label")
        || element.getAttribute("data-reasoning-effort")
        || element.getAttribute("data-value")
        || textValue
        || element.getAttribute("aria-label")
        || "";
      const normalized = String(value).replace(/\s+/g, " ").trim();
      return normalized.length > 0 && normalized.length <= 160 ? normalized : null;
    };
    const hostMetadata = {
      model: readMetadataValue("[data-model-selection-label]"),
      reasoning: readMetadataValue("[data-reasoning-effort]"),
      permissions: readMetadataValue('button[data-composer-navigation-target="permissions"]', true),
      rounds: readMetadataValue("[data-rounds], [data-turns]"),
      steps: readMetadataValue("[data-steps]")
    };
    const controlText = controls.map((control) => [control.label || "", control.title || "", control.text || ""].join(" ")).join(" ");
    const modelMatch = controlText.match(/\b(?:gpt[- ]?)?\d+\.\d+[-\s]*(?:sol|astra|terra|luna)\b/i);
    const reasoningMatch = controlText.match(/\b(?:none|minimal|low|medium|high|xhigh|ultra)\b/i);
    const permissionControl = controls.find((control) => /权限|permission|access|只读|受限|完全访问|restricted|read.?only/i.test([control.label || "", control.title || "", control.text || ""].join(" ")));
    if (!hostMetadata.model && modelMatch) hostMetadata.model = modelMatch[0].replace(/\s+/g, " ").trim();
    if (!hostMetadata.reasoning && reasoningMatch) hostMetadata.reasoning = reasoningMatch[0];
    if (!hostMetadata.permissions && permissionControl) {
      hostMetadata.permissions = String(permissionControl.text || permissionControl.label || permissionControl.title || "").replace(/\s+/g, " ").trim() || null;
    }
    const conversationIds = Array.from(document.querySelectorAll("[data-above-composer-conversation-id]"))
      .map((element) => element.getAttribute("data-above-composer-conversation-id") || "")
      .filter((value, index, values) => /^[a-z\d_-]{8,}$/i.test(value) && values.indexOf(value) === index);
    return {
      url: location.href,
      visible: document.visibilityState === "visible",
      focused: document.hasFocus(),
      composerAvailable,
      composerEmpty,
      controls,
      statusPanelText: statusText,
      hostMetadataText,
      hostMetadata,
      sessionIds: conversationIds,
      sessionId: conversationIds.length === 1 ? conversationIds[0] : null,
      agentCount
    };
  })()`;
}

function parseLabeledValue(lines, labels) {
  const labelPattern = labels.join("|");
  const expression = new RegExp(`(?:^|[|｜\\s])(?:${labelPattern})\\s*[:：=-]?\\s*(.+)$`, "i");
  for (const line of lines) {
    const match = line.match(expression);
    if (match && match[1] && match[1].trim()) return match[1].trim();
  }
  return null;
}

export function parseHostMetadata(text, metadata = null) {
  const parseCount = (value) => {
    const match = typeof value === "string" || typeof value === "number" ? String(value).match(/\d+/) : null;
    if (!match) return null;
    const number = Number(match[0]);
    return Number.isSafeInteger(number) && number >= 0 ? number : null;
  };
  const empty = {
    model: null,
    reasoning: null,
    permissions: null,
    rounds: null,
    steps: null
  };
  if (typeof text !== "string" || text.length > 4000) {
    if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return empty;
    return {
      model: typeof metadata.model === "string" && metadata.model.trim() ? metadata.model.trim() : null,
      reasoning: typeof metadata.reasoning === "string" && metadata.reasoning.trim() ? metadata.reasoning.trim() : null,
      permissions: typeof metadata.permissions === "string" && metadata.permissions.trim() ? metadata.permissions.trim() : null,
      rounds: parseCount(metadata.rounds),
      steps: parseCount(metadata.steps)
    };
  }
  const lines = text.replace(/\u00a0/g, " ")
    .split(/[\r\n]+/)
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .filter(Boolean);
  const model = parseLabeledValue(lines, ["当前模型", "模型", "model"]);
  const permissions = parseLabeledValue(lines, ["当前权限", "权限", "permission", "permissions", "access"]);
  const roundValue = parseLabeledValue(lines, ["当前轮次", "轮次", "rounds?", "turns?"]);
  const stepValue = parseLabeledValue(lines, ["当前步骤", "步骤", "steps?"]);
  const parsed = {
    model,
    reasoning: parseLabeledValue(lines, ["推理档位", "reasoning", "effort"]),
    permissions,
    rounds: parseCount(roundValue),
    steps: parseCount(stepValue)
  };
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return parsed;
  return {
    model: typeof metadata.model === "string" && metadata.model.trim() ? metadata.model.trim() : parsed.model,
    reasoning: typeof metadata.reasoning === "string" && metadata.reasoning.trim() ? metadata.reasoning.trim() : parsed.reasoning,
    permissions: typeof metadata.permissions === "string" && metadata.permissions.trim() ? metadata.permissions.trim() : parsed.permissions,
    rounds: parseCount(metadata.rounds) ?? parsed.rounds,
    steps: parseCount(metadata.steps) ?? parsed.steps
  };
}

export function parseClientStatusPanel(text) {
  if (typeof text !== "string" || text.length > 700) return null;
  const normalized = text.replace(/\u00a0/g, " ").replace(/[ \t]+/g, " ").trim();
  if (!/(?:会话\s*\/\s*聊天|聊天\s*ID|chat\s*id)/i.test(normalized)
      || !/(?:背景信息|上下文用量|context\s*(?:window|usage))/i.test(normalized)) return null;
  const sessionMatch = normalized.match(/(?:会话\s*\/\s*聊天|聊天\s*ID|chat\s*id)\s*[:：]?\s*([a-z\d_-]{8,})/i);
  const contextMatch = normalized.match(/剩余\s*([\d.]+)\s*%[\s\S]{0,160}?已使用\s*([\d,]+)\s*\/\s*共\s*([\d,.]+)\s*([kmb])?/i);
  const quotaMatch = normalized.match(/(?:额度|速率限制|quota|rate\s*limit)\s*[:：]?\s*([^\r\n]+)/i);
  if (!sessionMatch || !contextMatch) return null;
  const remainingPercentage = Number(contextMatch[1]);
  const usedTokens = Number(contextMatch[2].replaceAll(",", ""));
  const totalNumber = Number(contextMatch[3].replaceAll(",", ""));
  const multiplier = ({ k: 1_000, m: 1_000_000, b: 1_000_000_000 })[String(contextMatch[4] || "").toLowerCase()] || 1;
  const totalTokens = Math.round(totalNumber * multiplier);
  if (!Number.isFinite(remainingPercentage) || remainingPercentage < 0 || remainingPercentage > 100
      || !Number.isFinite(usedTokens) || usedTokens < 0
      || !Number.isFinite(totalTokens) || totalTokens <= 0 || usedTokens > totalTokens) return null;
  return {
    sessionId: sessionMatch[1],
    contextRemainingPercentage: remainingPercentage,
    contextUsedTokens: usedTokens,
    contextTotalTokens: totalTokens,
    quotaStatus: quotaMatch ? quotaMatch[1].trim().slice(0, 160) : null
  };
}

export function createStatusCommandExpression(target) {
  const approved = new URL(target.url);
  const approvedProtocol = JSON.stringify(approved.protocol);
  const approvedHostname = JSON.stringify(approved.hostname.toLowerCase());
  const approvedPort = JSON.stringify(approved.port);
  const expectedSessionId = extractSessionId(target.url);
  const expectedSessionGuard = expectedSessionId
    ? `if (!sessionId || sessionId !== ${JSON.stringify(expectedSessionId)}) return { opened: false, evidence: "status-command-session-mismatch" };`
    : "";
  return `(async () => {
    const locationIsAllowed = location.protocol === ${approvedProtocol}
      && location.hostname.toLowerCase() === ${approvedHostname}
      && location.port === ${approvedPort};
    if (!locationIsAllowed) return { opened: false, evidence: "status-command-route-mismatch" };
    const routeMatch = location.pathname.match(/\\/(?:c|chat|conversation|thread|sessions?)\\/([a-z\\d_-]{8,})\\b/i)
      || location.pathname.match(/\\/(?:codex\\/)?(?:task|session)\\/([a-z\\d_-]{8,})\\b/i);
    const sessionId = routeMatch?.[1]
      || new URL(location.href).searchParams.get("conversation_id")
      || new URL(location.href).searchParams.get("session_id");
    ${expectedSessionGuard}
    const isVisible = (element) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    const editor = Array.from(document.querySelectorAll('[contenteditable="true"], textarea, [role="textbox"]'))
      .find((element) => isVisible(element) && !element.closest("#gpt-client-assistant-toolbar-root"));
    if (!editor) return { opened: false, evidence: "status-command-composer-unavailable" };
    const draft = String(editor.value ?? editor.innerText ?? editor.textContent ?? "").trim();
    if (draft) return { opened: false, evidence: "status-command-refused-existing-composer-draft" };
    editor.focus();
    const inserted = document.execCommand("insertText", false, "/");
    if (!inserted) return { opened: false, evidence: "status-command-slash-insertion-unavailable" };
    const statusOption = () => Array.from(document.querySelectorAll("body *"))
      .filter((element) => isVisible(element)
        && !element.closest("#gpt-client-assistant-toolbar-root")
        && !element.closest("[data-message-author-role]")
        && !element.querySelector("button,[role=option],[role=menuitem]"))
      .map((element) => ({ element, text: String(element.innerText || "").replace(/\\s+/g, " ").trim() }))
      .filter(({ text }) => text.length <= 220
        && /状态|status/i.test(text)
        && /聊天\\s*ID|会话\\s*\\/\\s*聊天/i.test(text)
        && /上下文用量|context\\s*usage/i.test(text)
        && /速率限制|rate\\s*limit/i.test(text))
      .sort((left, right) => left.text.length - right.text.length)[0]?.element || null;
    let option = null;
    for (let attempt = 0; attempt < 12; attempt += 1) {
      option = statusOption();
      if (option) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    if (!option) return { opened: false, evidence: "status-command-menu-item-unavailable-slash-left-in-composer" };
    option.click();
    return { opened: true, sessionId, evidence: "client-local-status-command-selected-without-sending-a-prompt" };
  })()`;
}

export function createHostSnapshot(target, pageObservation, observedAt = new Date().toISOString(), openSessionIds = []) {
  const observation = pageObservation && typeof pageObservation === "object" && !Array.isArray(pageObservation)
    ? pageObservation
    : {};
  const connected = Boolean(
    isSupportedClientTarget(target) &&
    observation.visible === true &&
    typeof observation.url === "string" &&
    observation.url === target.url &&
    observation.composerAvailable === true
  );
  const controls = Array.isArray(observation.controls)
    ? observation.controls.filter((control) => control && typeof control === "object" && !Array.isArray(control))
    : [];
  const controlText = (control) => [control.label, control.title, control.testId, control.text]
    .map((value) => typeof value === "string" ? value : "")
    .join(" ");
  const labels = controls.map((control) => controlText(control).toLowerCase());
  const stopVisible = labels.some((label) => /stop (generat|respond)|停止生成|停止响应/.test(label));
  const sendAvailable = controls.some((control) => {
    const label = controlText(control).toLowerCase();
    return control.disabled !== true && /^(send|发送|提交)(\b|\s|$)/.test(label.trim());
  });
  const generation = connected ? (stopVisible ? "running" : sendAvailable ? "idle" : null) : null;

  const routeSessionId = connected ? extractSessionId(target.url) : null;
  const parsedClientStatus = connected ? parseClientStatusPanel(observation.statusPanelText) : null;
  const pageSessionId = connected && typeof observation.sessionId === "string"
    && /^[a-z\d_-]{8,}$/i.test(observation.sessionId)
    ? observation.sessionId
    : null;
  const sessionId = routeSessionId || pageSessionId || parsedClientStatus?.sessionId || null;
  const pageSessionIds = connected && Array.isArray(observation.sessionIds)
    ? observation.sessionIds.filter((id, index, ids) => typeof id === "string"
      && /^[a-z\d_-]{8,}$/i.test(id)
      && ids.indexOf(id) === index)
    : [];
  const clientStatus = parsedClientStatus
    && (!routeSessionId || parsedClientStatus.sessionId === routeSessionId)
    ? parsedClientStatus
    : null;
  const metadataLines = Array.isArray(observation.hostMetadataText)
    ? observation.hostMetadataText
    : [observation.hostMetadataText];
  const hostMetadata = parseHostMetadata([
    ...metadataLines,
    observation.statusPanelText
  ].filter((value) => typeof value === "string" && value).join("\n"), observation.hostMetadata);

  return {
    connection: connected ? true : null,
    sessionId,
    openSessionIds: Array.isArray(openSessionIds)
      ? [...new Set([...openSessionIds, ...pageSessionIds].filter((id) => typeof id === "string" && /^[a-z\d_-]{8,}$/i.test(id)))]
      : pageSessionIds,
    generation,
    taskStatus: generation,
    model: hostMetadata.model,
    reasoning: hostMetadata.reasoning,
    permissions: hostMetadata.permissions,
    agentCount: connected && Number.isInteger(observation.agentCount) ? observation.agentCount : null,
    clientStatus,
    metrics: {
      rounds: hostMetadata.rounds,
      steps: hostMetadata.steps,
      tokensPerSecond: null,
      tokenUsage: null,
      cacheHitRate: null,
      contextUsage: clientStatus ? Math.max(0, 100 - clientStatus.contextRemainingPercentage) : null
    }
  };
}

export async function readHostStatusSnapshot({
  target,
  readPage,
  recordObservation,
  refreshAppServer,
  observedAt = new Date().toISOString(),
  openSessionIds = []
} = {}) {
  if (typeof readPage !== "function" || typeof recordObservation !== "function" || typeof refreshAppServer !== "function") {
    throw new TypeError("Host status read requires page, observation and App Server callbacks");
  }
  const pageObservation = await readPage(target);
  const snapshot = createHostSnapshot(target, pageObservation, observedAt, openSessionIds);
  await recordObservation(snapshot, { source: "manual-loopback-cdp-read" });
  // Record the fresh page identity first. App Server can then associate its
  // thread/list result with this exact visible session instead of stale state.
  await refreshAppServer({ force: true, target });
  return snapshot;
}

export function findVisibleObservedSession(items, sessionId) {
  if (typeof sessionId !== "string" || !sessionId) return null;
  return (Array.isArray(items) ? items : []).find((item) => {
    const target = item?.target;
    const observation = item?.pageObservation;
    return isSupportedClientTarget(target)
      && observation?.visible === true
      && observation?.composerAvailable === true
      && observation?.url === target.url
      && (extractSessionId(target.url) === sessionId
        || observation.sessionId === sessionId
        || observation.sessionIds?.includes(sessionId));
  }) || null;
}

export function visibleObservedSessionIds(items) {
  const sessionIds = [];
  const seen = new Set();
  for (const item of Array.isArray(items) ? items : []) {
    const target = item?.target;
    const observation = item?.pageObservation;
    if (!isSupportedClientTarget(target)
        || observation?.visible !== true
        || observation?.composerAvailable !== true
        || observation?.url !== target.url) continue;
    const observedIds = [extractSessionId(target.url), observation.sessionId,
      ...(Array.isArray(observation.sessionIds) ? observation.sessionIds : [])]
      .filter((sessionId) => typeof sessionId === "string" && /^[a-z\d_-]{8,}$/i.test(sessionId));
    for (const sessionId of observedIds) {
      if (seen.has(sessionId)) continue;
      seen.add(sessionId);
      sessionIds.push(sessionId);
    }
  }
  return sessionIds;
}
