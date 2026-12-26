function json(value) {
  return JSON.stringify(value);
}

export function createAllowedLocationExpression(target) {
  const approved = new URL(target.url);
  return `location.protocol === ${json(approved.protocol)} && location.hostname.toLowerCase() === ${json(approved.hostname.toLowerCase())} && location.port === ${json(approved.port)}`;
}

export function createVerifyReportExpression(target, marker, expectedText) {
  const allowedLocation = createAllowedLocationExpression(target);
  const expectedReport = String(expectedText || "").replace(/\s+/g, " ").trim();
  return `(() => {
    if (!(${allowedLocation})) return { sessionId: null, containsMarker: false };
    const idMatch = location.pathname.match(/\\/(?:c|chat|conversation|thread|sessions?)\\/([a-z\\d_-]{8,})\\b/i)
      || location.pathname.match(/\\/(?:codex\\/)?(?:task|session)\\/([a-z\\d_-]{8,})\\b/i);
    const sessionId = idMatch ? idMatch[1] : new URL(location.href).searchParams.get("conversation_id") || new URL(location.href).searchParams.get("session_id");
    const isVisible = (element) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    const editor = Array.from(document.querySelectorAll('[contenteditable="true"], textarea, [role="textbox"]')).find(isVisible);
    const userMessages = Array.from(document.querySelectorAll('[data-message-author-role="user"]'))
      .filter((element) => isVisible(element) && (!editor || !element.contains(editor)));
    const normalize = (text) => String(text || "").replace(/\\s+/g, " ").trim();
    const containsMarker = userMessages.some((element) => {
      const text = normalize(element.innerText);
      return text.includes(${json(marker)}) && text.includes(${json(expectedReport)});
    });
    return { sessionId, containsMarker: Boolean(sessionId && containsMarker) };
  })()`;
}

export function createHandoffReplyStatusExpression(target, sessionId, marker) {
  const allowedLocation = createAllowedLocationExpression(target);
  const requestedSessionId = String(sessionId || "");
  return `(() => {
    const unavailable = (evidence, currentSessionId = null) => ({
      sessionId: currentSessionId,
      value: "unavailable",
      status: "unavailable",
      source: "loopback-cdp-reply-dom",
      observedAt: new Date().toISOString(),
      evidence
    });
    if (!(${allowedLocation})) return unavailable("客户端来源已变化");
    if (document.visibilityState !== "visible") return unavailable("交接会话当前不可见");
    const idMatch = location.pathname.match(/\\/(?:c|chat|conversation|thread|sessions?)\\/([a-z\\d_-]{8,})\\b/i)
      || location.pathname.match(/\\/(?:codex\\/)?(?:task|session)\\/([a-z\\d_-]{8,})\\b/i);
    const currentSessionId = idMatch ? idMatch[1] : new URL(location.href).searchParams.get("conversation_id") || new URL(location.href).searchParams.get("session_id");
    if (currentSessionId !== ${json(requestedSessionId)}) return unavailable("交接会话路由不匹配", currentSessionId || null);
    const isVisible = (element) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    const editor = Array.from(document.querySelectorAll('[contenteditable="true"], textarea, [role="textbox"]')).find(isVisible);
    const messages = Array.from(document.querySelectorAll('[data-message-author-role="user"], [data-message-author-role="assistant"]'))
      .filter((element) => isVisible(element) && (!editor || !element.contains(editor)));
    const markerIndex = messages.findIndex((element) =>
      element.getAttribute("data-message-author-role") === "user" && String(element.innerText || "").includes(${json(marker)})
    );
    if (markerIndex < 0) return unavailable("新会话中的交接报告用户消息标记不可见", currentSessionId);
    const assistantReplies = messages.slice(markerIndex + 1)
      .filter((element) => element.getAttribute("data-message-author-role") === "assistant");
    const buttons = Array.from(document.querySelectorAll("button, [role=button]"))
      .filter(isVisible)
      .map((element) => ({
        label: [element.getAttribute("aria-label"), element.getAttribute("title"), element.getAttribute("data-testid"), element.innerText]
          .filter(Boolean).join(" ").toLowerCase(),
        disabled: Boolean(element.disabled || element.getAttribute("aria-disabled") === "true")
      }));
    const stopVisible = buttons.some((button) => /stop (generat|respond)|停止生成|停止响应/.test(button.label));
    const sendAvailable = buttons.some((button) => !button.disabled && /^(send|发送|提交)(\\b|\\s|$)/.test(button.label.trim()));
    const assistantBusy = assistantReplies.some((element) =>
      element.getAttribute("aria-busy") === "true" || Boolean(element.querySelector('[aria-busy="true"]'))
    );
    let value = "unavailable";
    let evidence = "无法从可见生成控件判断回复状态";
    if (stopVisible || assistantBusy) {
      value = "responding";
      evidence = "交接报告之后的助手回复正在生成";
    } else if (assistantReplies.length > 0 && sendAvailable) {
      value = "responded";
      evidence = "交接报告之后已出现助手回复，且发送控件处于空闲状态";
    } else if (assistantReplies.length === 0 && sendAvailable) {
      value = "awaiting";
      evidence = "交接报告已送达，尚未观察到后续助手回复";
    }
    return {
      sessionId: currentSessionId,
      value,
      status: value === "unavailable" ? "unavailable" : "observed",
      source: "loopback-cdp-reply-dom",
      observedAt: new Date().toISOString(),
      evidence
    };
  })()`;
}
