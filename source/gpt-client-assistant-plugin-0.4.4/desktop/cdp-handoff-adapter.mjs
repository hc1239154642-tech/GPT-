import { createHandoffMarker } from "./handoff-executor.mjs";
import {
  createAllowedLocationExpression,
  createHandoffReplyStatusExpression,
  createVerifyReportExpression
} from "./handoff-dom.mjs";
import { extractSessionId, isSupportedClientTarget } from "./host-adapter.mjs";

function quoted(value) {
  return JSON.stringify(value);
}

function newChatExpression(target, previousSessionId, deadlineAt) {
  const allowedLocation = createAllowedLocationExpression(target);
  const deadlineTimestamp = Date.parse(deadlineAt);
  return `(() => {
    const visible = (element) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    const getId = () => {
      const path = location.pathname;
      const match = path.match(/\\/(?:c|chat|conversation|thread|sessions?)\\/([a-z\\d_-]{8,})\\b/i)
        || path.match(/\\/(?:codex\\/)?(?:task|session)\\/([a-z\\d_-]{8,})\\b/i);
      return match ? match[1] : new URL(location.href).searchParams.get("conversation_id") || new URL(location.href).searchParams.get("session_id");
    };
    const stopRequested = Array.isArray(window.__gcaCommandQueue) && window.__gcaCommandQueue.some((command) =>
      command?.type === "task.complete" || command?.type === "monitor.pause" || (command?.type === "retry.record" && command?.outcome === "progress")
    );
    if (stopRequested) return { clicked: false, definitelyNotCreated: true, evidence: "用户已请求完成、暂停或登记进展" };
    if (!(${allowedLocation})) return { clicked: false, definitelyNotCreated: true, evidence: "client-origin-changed" };
    if (${Number.isFinite(deadlineTimestamp) ? `Date.now() >= ${deadlineTimestamp}` : "false"}) return { clicked: false, definitelyNotCreated: true, evidence: "handoff-deadline-reached" };
    if (getId() !== ${quoted(previousSessionId)}) return { clicked: false, definitelyNotCreated: true, evidence: "current-session-mismatch" };
    const editor = Array.from(document.querySelectorAll('[contenteditable="true"], textarea, [role="textbox"]')).find(visible);
    if (!editor) return { clicked: false, definitelyNotCreated: true, evidence: "composer-unavailable" };
    const draft = editor instanceof HTMLInputElement || editor instanceof HTMLTextAreaElement ? editor.value : editor.innerText;
    if (String(draft || "").trim()) return { clicked: false, definitelyNotCreated: true, evidence: "existing-user-draft" };
    const buttons = Array.from(document.querySelectorAll('button, [role="button"]')).filter(visible);
    const create = buttons.find((button) => {
      const label = [button.getAttribute("aria-label"), button.getAttribute("title"), button.getAttribute("data-testid"), button.innerText].filter(Boolean).join(" ").toLowerCase();
      return /new chat|new conversation|start new|新聊天|新对话|新建聊天|新建对话|开启新对话/.test(label);
    });
    if (!create || create.disabled || create.getAttribute("aria-disabled") === "true") return { clicked: false, definitelyNotCreated: true, evidence: "new-chat-control-unavailable" };
    create.click();
    return { clicked: true };
  })()`;
}

function prepareReportExpression(target, expectedSessionId, reportText, marker, deadlineAt) {
  const allowedLocation = createAllowedLocationExpression(target);
  const deadlineTimestamp = Date.parse(deadlineAt);
  return `(() => {
    const visible = (element) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    const idMatch = location.pathname.match(/\\/(?:c|chat|conversation|thread|sessions?)\\/([a-z\\d_-]{8,})\\b/i)
      || location.pathname.match(/\\/(?:codex\\/)?(?:task|session)\\/([a-z\\d_-]{8,})\\b/i);
    const currentId = idMatch ? idMatch[1] : new URL(location.href).searchParams.get("conversation_id") || new URL(location.href).searchParams.get("session_id");
    const editor = Array.from(document.querySelectorAll('[contenteditable="true"], textarea, [role="textbox"]')).find(visible);
    const stopRequested = Array.isArray(window.__gcaCommandQueue) && window.__gcaCommandQueue.some((command) =>
      command?.type === "task.complete" || command?.type === "monitor.pause" || (command?.type === "retry.record" && command?.outcome === "progress")
    );
    if (stopRequested) return { prepared: false, evidence: "用户已请求完成、暂停或登记进展" };
    if (!(${allowedLocation})) return { prepared: false, evidence: "client-origin-changed" };
    if (${Number.isFinite(deadlineTimestamp) ? `Date.now() >= ${deadlineTimestamp}` : "false"}) return { prepared: false, evidence: "handoff-deadline-reached" };
    if (!editor || currentId !== ${quoted(expectedSessionId)}) return { prepared: false, evidence: "handoff-session-route-mismatch" };
    const currentText = editor instanceof HTMLInputElement || editor instanceof HTMLTextAreaElement ? editor.value : editor.innerText;
    if (String(currentText || "").includes(${quoted(marker)})) return { prepared: true, alreadyDelivered: true, evidence: "handoff-marker-already-present-in-current-session" };
    if (String(currentText || "").trim()) return { prepared: false, evidence: "composer-has-user-draft" };
    const text = ${quoted(reportText)};
    editor.focus();
    let inserted = false;
    if (editor instanceof HTMLInputElement || editor instanceof HTMLTextAreaElement) {
      const prototype = editor instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
      if (setter) setter.call(editor, text); else editor.value = text;
      editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
      editor.dispatchEvent(new Event("change", { bubbles: true }));
      inserted = editor.value.includes(${quoted(marker)});
    } else {
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(editor);
      range.collapse(false);
      selection.removeAllRanges();
      selection.addRange(range);
      inserted = document.execCommand("insertText", false, text);
      editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
      inserted = inserted && editor.innerText.includes(${quoted(marker)});
    }
    return inserted ? { prepared: true, evidence: "report-marker-read-back-from-composer" } : { prepared: false, evidence: "report-marker-not-present-after-insert" };
  })()`;
}

function sendReportExpression(target, expectedSessionId, expectedText, deadlineAt) {
  const allowedLocation = createAllowedLocationExpression(target);
  const deadlineTimestamp = Date.parse(deadlineAt);
  return `(() => {
    const visible = (element) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    if (!(${allowedLocation})) return { clicked: false, evidence: "client-origin-changed" };
    const stopRequested = Array.isArray(window.__gcaCommandQueue) && window.__gcaCommandQueue.some((command) =>
      command?.type === "task.complete" || command?.type === "monitor.pause" || (command?.type === "retry.record" && command?.outcome === "progress")
    );
    if (stopRequested) return { clicked: false, evidence: "用户已请求完成、暂停或登记进展" };
    if (${Number.isFinite(deadlineTimestamp) ? `Date.now() >= ${deadlineTimestamp}` : "false"}) return { clicked: false, evidence: "handoff-deadline-reached" };
    const route = location.pathname.match(/\\/(?:c|chat|conversation|thread|sessions?)\\/([a-z\\d_-]{8,})\\b/i)
      || location.pathname.match(/\\/(?:codex\\/)?(?:task|session)\\/([a-z\\d_-]{8,})\\b/i);
    const currentSessionId = route?.[1] || new URL(location.href).searchParams.get("conversation_id") || new URL(location.href).searchParams.get("session_id");
    if (currentSessionId !== ${quoted(expectedSessionId)}) return { clicked: false, evidence: "handoff-session-route-mismatch" };
    const buttons = Array.from(document.querySelectorAll('button, [role="button"]')).filter(visible);
    const editor = Array.from(document.querySelectorAll('[contenteditable="true"], textarea, [role="textbox"]')).find(visible);
    const composerText = editor instanceof HTMLInputElement || editor instanceof HTMLTextAreaElement ? editor.value : editor?.innerText;
    if (!editor || composerText !== ${quoted(expectedText)}) return { clicked: false, evidence: "Composer 内容已变化，报告未发送" };
    const send = buttons.find((button) => {
      const label = [button.getAttribute("aria-label"), button.getAttribute("title"), button.getAttribute("data-testid"), button.innerText].filter(Boolean).join(" ").toLowerCase();
      return /^(send|发送|提交)(\\b|\\s|$)/.test(label.trim()) && !button.disabled && button.getAttribute("aria-disabled") !== "true";
    });
    if (!send) return { clicked: false, evidence: "send-control-unavailable" };
    send.click();
    return { clicked: true, evidence: "official-send-control-clicked" };
  })()`;
}

export function createCdpHandoffAdapter({
  getActiveTarget,
  getTargetForSession = (sessionId) => {
    const target = getActiveTarget?.();
    return target && extractSessionId(target.url) === sessionId ? target : null;
  },
  getKnownSessionIds = () => [],
  readState,
  evaluateTarget,
  isTaskActive,
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
}) {
  if (typeof getActiveTarget !== "function" || typeof getKnownSessionIds !== "function" || typeof readState !== "function" || typeof evaluateTarget !== "function" || typeof isTaskActive !== "function") {
    throw new TypeError("CDP handoff adapter requires target, state, evaluation, and task-gate callbacks");
  }

  return {
    async observeReplyStatus({ taskId, sessionId, report, signal }) {
      const unavailable = (evidence) => ({
        value: "unavailable",
        status: "unavailable",
        source: "loopback-cdp-reply-dom",
        observedAt: new Date().toISOString(),
        evidence
      });
      if (signal?.aborted || typeof taskId !== "string" || !taskId
          || typeof sessionId !== "string" || !sessionId
          || typeof report !== "string" || !report.trim()) {
        return unavailable("缺少可核验的任务、会话或交接报告标识");
      }

      let state;
      try {
        state = await readState();
      } catch {
        return unavailable("当前持久运行状态不可读取");
      }
      const handoffReport = typeof state?.handoff?.report === "string"
        ? state.handoff.report
        : state?.handoff?.report?.content;
      if (state?.task?.taskId !== taskId
          || state?.handoff?.status !== "delivered"
          || state?.handoff?.newSessionId !== sessionId
          || typeof handoffReport !== "string"
          || handoffReport.trim() !== report.trim()) {
        return unavailable("任务或交接报告已切换，停止读取旧会话回复");
      }

      const target = getTargetForSession(sessionId);
      if (!target || !isSupportedClientTarget(target) || extractSessionId(target.url) !== sessionId) {
        return unavailable("新交接会话当前没有可用的支持页面");
      }
      const marker = createHandoffMarker(report, state.handoff.oldSessionId);
      try {
        const observation = await evaluateTarget(
          target,
          createHandoffReplyStatusExpression(target, sessionId, marker),
          false,
          signal
        );
        if (observation?.sessionId !== sessionId
            || !["unavailable", "awaiting", "responding", "responded"].includes(observation?.value)
            || !["observed", "unavailable"].includes(observation?.status)) {
          return unavailable("客户端没有返回可核验的交接回复状态");
        }
        return {
          value: observation.value,
          status: observation.status,
          source: observation.source || "loopback-cdp-reply-dom",
          observedAt: observation.observedAt || new Date().toISOString(),
          evidence: String(observation.evidence || "").slice(0, 1000)
        };
      } catch {
        return unavailable("新交接会话的回复状态读取失败");
      }
    },

    async createSession({ taskId, previousSessionId, deadlineAt, signal }) {
      if (typeof taskId !== "string" || taskId.length === 0) {
        return { status: "failed", definitelyNotCreated: true, source: "loopback-cdp-ui", evidence: "没有可验证的任务标识，已停止新建会话" };
      }
      const target = getTargetForSession(previousSessionId) || getActiveTarget();
      if (!target) return { status: "failed", definitelyNotCreated: true, source: "loopback-cdp-ui", evidence: "没有可用的客户端页面目标" };
      if (typeof previousSessionId !== "string" || !previousSessionId) {
        return { status: "failed", definitelyNotCreated: true, source: "loopback-cdp-ui", evidence: "当前旧会话 ID 无法从客户端地址核验" };
      }
      if (signal?.aborted || !(await isTaskActive(taskId))) {
        return { status: "failed", definitelyNotCreated: true, source: "loopback-cdp-ui", evidence: "任务完成或 1200 分钟截止阻止新建会话" };
      }

      const clicked = await evaluateTarget(target, newChatExpression(target, previousSessionId, deadlineAt), true, signal);
      if (!clicked?.clicked) {
        return { status: "failed", definitelyNotCreated: clicked?.definitelyNotCreated === true, source: "loopback-cdp-ui", evidence: clicked?.evidence || "客户端未确认新建会话控件" };
      }

      let routeChanged = false;
      let newSessionId = null;
      const knownSessionIds = new Set(getKnownSessionIds());
      for (let attempt = 0; attempt < 16; attempt += 1) {
        await wait(500);
        if (signal?.aborted || !(await isTaskActive(taskId))) {
          return { status: "created", sessionId: null, source: "loopback-cdp-ui", evidence: "已点击新对话入口，但任务切换期间无法核验新会话路由" };
        }
        try {
          const current = await evaluateTarget(target, `(() => ({ url: location.href }))()`, true, signal);
          const currentId = extractSessionId(current?.url);
          if (current?.url && current.url !== target.url && currentId && knownSessionIds.has(currentId)) {
            return { status: "failed", definitelyNotCreated: true, source: "loopback-cdp-ui", evidence: "路由切换到了已存在的会话，未将报告发往该会话" };
          }
          if (current?.url && current.url !== target.url && currentId && currentId !== previousSessionId && !knownSessionIds.has(currentId)) {
            newSessionId = currentId;
            routeChanged = true;
            break;
          }
        } catch {}
      }
      if (!routeChanged) {
        return { status: "created", sessionId: null, source: "loopback-cdp-ui", evidence: "已点击新对话入口但新会话路由无法核验" };
      }
      return {
        status: "created",
        sessionId: newSessionId,
        source: "loopback-cdp-ui",
        evidence: "点击新对话后从客户端地址栏读取到新的会话路由 ID"
      };
    },

    async deliverReport({ taskId, sessionId, report, deadlineAt, signal }) {
      if (typeof taskId !== "string" || taskId.length === 0 || signal?.aborted || !(await isTaskActive(taskId))) {
        return { status: "failed", definitelyNotDelivered: true, source: "loopback-cdp-user-message-dom", evidence: "任务已切换、完成或到达 1200 分钟截止，报告未投递" };
      }
      const target = getTargetForSession(sessionId) || getActiveTarget();
      if (!target) return { status: "failed", source: "loopback-cdp-user-message-dom", evidence: "交付确认时没有可用的客户端页面" };
      if (Number.isFinite(Date.parse(deadlineAt)) && Date.now() >= Date.parse(deadlineAt)) {
        return { status: "failed", source: "loopback-cdp-user-message-dom", evidence: "当前时间已到巡检硬截止" };
      }
      const state = await readState();
      const marker = createHandoffMarker(report, state.handoff.oldSessionId);
      let sendClicked = false;
      try {
        const prepared = await evaluateTarget(target, prepareReportExpression(target, sessionId, `${report.trim()}\n\n${marker}`, marker, deadlineAt), true, signal);
        if (!prepared?.prepared) {
          return { status: "failed", source: "loopback-cdp-user-message-dom", evidence: prepared?.evidence || "新会话输入框未回读到完整报告标记" };
        }
        if (prepared.alreadyDelivered === true) {
          const priorDelivery = await evaluateTarget(target, createVerifyReportExpression(target, marker, report), true, signal);
          if (priorDelivery?.sessionId === sessionId && priorDelivery?.containsMarker === true) {
            return {
              status: "delivered",
              source: "loopback-cdp-user-message-dom",
              evidence: "唯一交接标记和报告正文已存在于新会话用户消息中，没有重复发送"
            };
          }
          return {
            status: "unverified",
            source: "loopback-cdp-user-message-dom",
            evidence: "Composer 中已有交接标记但消息回执无法核验，未重复发送"
          };
        }
        if (signal?.aborted || !(await isTaskActive(taskId)) || (Number.isFinite(Date.parse(deadlineAt)) && Date.now() >= Date.parse(deadlineAt))) {
          return { status: "failed", definitelyNotDelivered: true, source: "loopback-cdp-user-message-dom", evidence: "任务切换、完成或巡检硬截止发生在官方发送前" };
        }
        const expectedText = `${report.trim()}\n\n${marker}`;
        const sent = await evaluateTarget(target, sendReportExpression(target, sessionId, expectedText, deadlineAt), true, signal);
        if (!sent?.clicked) {
          return { status: "failed", definitelyNotDelivered: true, source: "loopback-cdp-user-message-dom", evidence: sent?.evidence || "官方发送控件无法确认" };
        }
        sendClicked = true;

        let observation = null;
        for (let attempt = 0; attempt < 20; attempt += 1) {
          if (attempt > 0) await wait(500);
          try {
            observation = await evaluateTarget(target, createVerifyReportExpression(target, marker, report), true, signal);
            if (observation?.sessionId === sessionId && observation?.containsMarker === true) break;
          } catch {}
        }
        if (observation?.sessionId === sessionId && observation?.containsMarker === true) {
          return {
            status: "delivered",
            source: "loopback-cdp-user-message-dom",
            evidence: "新会话 ID 匹配，且标记及交接报告正文回读自可见用户消息节点"
          };
        }
        return { status: "unverified", source: "loopback-cdp-user-message-dom", evidence: "已点击官方发送控件，但新会话中的可见用户消息节点未回读到完整交接报告" };
      } catch {
        return sendClicked
          ? { status: "unverified", source: "loopback-cdp-user-message-dom", evidence: "已点击发送控件，客户端用户消息回执读取失败" }
          : { status: "failed", definitelyNotDelivered: true, source: "loopback-cdp-user-message-dom", evidence: "发送操作未触发，客户端状态读取失败" };
      }
    }
  };
}
