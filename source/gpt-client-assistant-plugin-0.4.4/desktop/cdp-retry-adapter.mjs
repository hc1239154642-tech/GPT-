import { createHandoffMarker } from "./handoff-executor.mjs";
import { createAllowedLocationExpression, createVerifyReportExpression } from "./handoff-dom.mjs";
import { extractSessionId } from "./host-adapter.mjs";

function quote(value) {
  return JSON.stringify(value);
}

export function createRetryPrompt({ objective, completedItems, pendingItems, retryNumber, previousSessionId }) {
  const completed = Array.isArray(completedItems) && completedItems.length
    ? completedItems.map((item) => `- ${item}`).join("\n")
    : "不可读取。请先核验当前工作区或任务状态。";
  const pending = Array.isArray(pendingItems) && pendingItems.length
    ? pendingItems.map((item) => `- ${item}`).join("\n")
    : "未记录。请核验后再继续。";
  return [
    "请继续执行当前任务，并在完成后报告可核验的结果。",
    `任务目标：${objective || "不可读取，请先核验"}`,
    "已记录完成事项：",
    completed,
    "已记录未完成事项：",
    pending,
    `当前这是第 ${retryNumber} 次自动续发重试。请先检查当前会话和前序工作，避免重复有效成果。`,
    `当前会话标识：${previousSessionId || "不可读取"}`
  ].join("\n");
}

function prepareExpression(target, sessionId, content, marker, deadlineAt) {
  const allowedLocation = createAllowedLocationExpression(target);
  const deadline = Date.parse(deadlineAt);
  return `(() => {
    const visible = (element) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    const match = location.pathname.match(/\\/(?:c|chat|conversation|thread|sessions?)\\/([a-z\\d_-]{8,})\\b/i)
      || location.pathname.match(/\\/(?:codex\\/)?(?:task|session)\\/([a-z\\d_-]{8,})\\b/i);
    const currentId = match?.[1] || new URL(location.href).searchParams.get("conversation_id") || new URL(location.href).searchParams.get("session_id");
    const stopRequested = Array.isArray(window.__gcaCommandQueue) && window.__gcaCommandQueue.some((command) =>
      command?.type === "task.complete" || command?.type === "monitor.pause" || (command?.type === "retry.record" && command?.outcome === "progress")
    );
    if (stopRequested) return { prepared: false, definitelyNotSubmitted: true, evidence: "用户已请求完成、暂停或登记进展" };
    if (!(${allowedLocation}) || currentId !== ${quote(sessionId)}) return { prepared: false, definitelyNotSubmitted: true, evidence: "会话路由或客户端来源不匹配" };
    if (${Number.isFinite(deadline) ? `Date.now() >= ${deadline}` : "false"}) return { prepared: false, definitelyNotSubmitted: true, evidence: "巡检硬截止已到" };
    const editor = Array.from(document.querySelectorAll('[contenteditable="true"], textarea, [role="textbox"]')).find(visible);
    if (!editor) return { prepared: false, definitelyNotSubmitted: true, evidence: "Composer 不可用" };
    const currentText = editor instanceof HTMLInputElement || editor instanceof HTMLTextAreaElement ? editor.value : editor.innerText;
    if (String(currentText || "").trim()) return { prepared: false, definitelyNotSubmitted: true, evidence: "Composer 含有用户草稿，未覆盖草稿" };
    const controls = Array.from(document.querySelectorAll('button, [role="button"]')).filter(visible);
    const stopVisible = controls.some((button) => {
      const label = [button.getAttribute("aria-label"), button.getAttribute("title"), button.getAttribute("data-testid"), button.innerText].filter(Boolean).join(" ").toLowerCase();
      return /stop (generat|respond)|停止生成|停止响应/.test(label);
    });
    if (stopVisible) return { prepared: false, definitelyNotSubmitted: true, evidence: "客户端仍处于生成状态，未并发发送重试" };
    const text = ${quote(content)};
    editor.focus();
    if (editor instanceof HTMLInputElement || editor instanceof HTMLTextAreaElement) {
      const prototype = editor instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
      if (setter) setter.call(editor, text); else editor.value = text;
      editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
      editor.dispatchEvent(new Event("change", { bubbles: true }));
      return { prepared: editor.value.includes(${quote(marker)}), evidence: "重试正文已回读" };
    }
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    selection.removeAllRanges();
    selection.addRange(range);
    const inserted = document.execCommand("insertText", false, text);
    editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
    return { prepared: Boolean(inserted && editor.innerText.includes(${quote(marker)})), evidence: "重试正文已回读" };
  })()`;
}

function cleanupExpression(target, sessionId, content) {
  const allowedLocation = createAllowedLocationExpression(target);
  return `(() => {
    if (!(${allowedLocation})) return false;
    const match = location.pathname.match(/\\/(?:c|chat|conversation|thread|sessions?)\\/([a-z\\d_-]{8,})\\b/i);
    const currentId = match?.[1] || new URL(location.href).searchParams.get("conversation_id") || new URL(location.href).searchParams.get("session_id");
    if (currentId !== ${quote(sessionId)}) return false;
    const editor = Array.from(document.querySelectorAll('[contenteditable="true"], textarea, [role="textbox"]')).find((element) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    });
    if (!editor) return false;
    const text = editor instanceof HTMLInputElement || editor instanceof HTMLTextAreaElement ? editor.value : editor.innerText;
    if (text !== ${quote(content)}) return false;
    if (editor instanceof HTMLInputElement || editor instanceof HTMLTextAreaElement) {
      const prototype = editor instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
      if (setter) setter.call(editor, ""); else editor.value = "";
      editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" }));
    } else {
      editor.replaceChildren();
      editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" }));
    }
    return true;
  })()`;
}

function submitExpression(target, sessionId, marker, reportText, deadlineAt) {
  const allowedLocation = createAllowedLocationExpression(target);
  const deadline = Date.parse(deadlineAt);
  return `(() => {
    if (!(${allowedLocation})) return { submitted: false, definitelyNotSubmitted: true, evidence: "客户端来源变化" };
    const stopRequested = Array.isArray(window.__gcaCommandQueue) && window.__gcaCommandQueue.some((command) =>
      command?.type === "task.complete" || command?.type === "monitor.pause" || (command?.type === "retry.record" && command?.outcome === "progress")
    );
    if (stopRequested) return { submitted: false, definitelyNotSubmitted: true, evidence: "用户已请求完成、暂停或登记进展" };
    if (${Number.isFinite(deadline) ? `Date.now() >= ${deadline}` : "false"}) return { submitted: false, definitelyNotSubmitted: true, evidence: "巡检硬截止已到" };
    const match = location.pathname.match(/\\/(?:c|chat|conversation|thread|sessions?)\\/([a-z\\d_-]{8,})\\b/i)
      || location.pathname.match(/\\/(?:codex\\/)?(?:task|session)\\/([a-z\\d_-]{8,})\\b/i);
    const currentId = match?.[1] || new URL(location.href).searchParams.get("conversation_id") || new URL(location.href).searchParams.get("session_id");
    if (currentId !== ${quote(sessionId)}) return { submitted: false, definitelyNotSubmitted: true, evidence: "会话路由已变化" };
    const controls = Array.from(document.querySelectorAll('button, [role="button"]'));
    const send = controls.find((button) => {
      const rect = button.getBoundingClientRect();
      const style = getComputedStyle(button);
      const label = [button.getAttribute("aria-label"), button.getAttribute("title"), button.getAttribute("data-testid"), button.innerText].filter(Boolean).join(" ").toLowerCase();
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden"
        && /^(send|发送|提交)(\\b|\\s|$)/.test(label.trim())
        && !button.disabled && button.getAttribute("aria-disabled") !== "true";
    });
    const editor = Array.from(document.querySelectorAll('[contenteditable="true"], textarea, [role="textbox"]')).find((element) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    });
    const text = editor instanceof HTMLInputElement || editor instanceof HTMLTextAreaElement ? editor.value : editor?.innerText;
    if (!editor || text !== ${quote(reportText)} || !String(text || "").includes(${quote(marker)})) return { submitted: false, definitelyNotSubmitted: true, evidence: "Composer 内容已变化或重试唯一标记不匹配" };
    if (!send) return { submitted: false, definitelyNotSubmitted: true, evidence: "官方发送控件不可用" };
    send.click();
    return { submitted: true, evidence: "已点击当前会话官方发送控件" };
  })()`;
}

export function createCdpRetryAdapter({ getActiveTarget, evaluateTarget, isTaskActive, wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }) {
  if (typeof getActiveTarget !== "function" || typeof evaluateTarget !== "function" || typeof isTaskActive !== "function") {
    throw new TypeError("CDP retry adapter requires a target, evaluation, and task-gate callback");
  }

  return {
    async submitRetry({ attemptId, taskId, objective, completedItems, pendingItems, previousSessionId, retryNumber, deadlineAt, signal }) {
      const target = getActiveTarget();
      if (typeof taskId !== "string" || taskId.length === 0) {
        return { status: "failed", definitelyNotSubmitted: true, source: "loopback-cdp-ui", evidence: "没有可验证的任务标识，续发已停止" };
      }
      if (!target || !previousSessionId) {
        return { status: "failed", definitelyNotSubmitted: true, source: "loopback-cdp-ui", evidence: "没有可验证的活动会话或会话标识" };
      }
      if (extractSessionId(target.url) !== previousSessionId) {
        return { status: "failed", definitelyNotSubmitted: true, source: "loopback-cdp-ui", evidence: "当前页面与任务原会话不匹配" };
      }
      if (!(await isTaskActive(taskId))) {
        return { status: "failed", definitelyNotSubmitted: true, source: "loopback-cdp-ui", evidence: "任务已完成或巡检硬截止已到" };
      }
      if (signal?.aborted) {
        return { status: "failed", definitelyNotSubmitted: true, source: "loopback-cdp-ui", evidence: "重试在发送前被取消" };
      }

      const content = createRetryPrompt({ objective, completedItems, pendingItems, retryNumber, previousSessionId });
      const marker = createHandoffMarker(`${attemptId}\n${content}`, previousSessionId);
      const reportText = `${content}\n\n${marker}`;
      const prepared = await evaluateTarget(target, prepareExpression(target, previousSessionId, reportText, marker, deadlineAt), true, signal);
      if (!prepared?.prepared) {
        if (prepared?.definitelyNotSubmitted === true && !signal?.aborted) {
          await evaluateTarget(target, cleanupExpression(target, previousSessionId, reportText), true, signal).catch(() => {});
        }
        return { status: "failed", definitelyNotSubmitted: prepared?.definitelyNotSubmitted === true, source: "loopback-cdp-ui", evidence: prepared?.evidence || "重试正文未回读" };
      }
      if (signal?.aborted || !(await isTaskActive(taskId)) || (Number.isFinite(Date.parse(deadlineAt)) && Date.now() >= Date.parse(deadlineAt))) {
        if (!signal?.aborted) await evaluateTarget(target, cleanupExpression(target, previousSessionId, reportText), true, signal).catch(() => {});
        return { status: "failed", definitelyNotSubmitted: true, source: "loopback-cdp-ui", evidence: "任务完成或截止在官方发送前发生，重试未提交" };
      }

      const submitted = await evaluateTarget(target, submitExpression(target, previousSessionId, marker, reportText, deadlineAt), true, signal);
      if (!submitted?.submitted) {
        if (submitted?.definitelyNotSubmitted === true && !signal?.aborted) {
          await evaluateTarget(target, cleanupExpression(target, previousSessionId, reportText), true, signal).catch(() => {});
        }
        return { status: "failed", definitelyNotSubmitted: submitted?.definitelyNotSubmitted === true, source: "loopback-cdp-ui", evidence: submitted?.evidence || "官方发送控件没有确认提交" };
      }

      for (let attempt = 0; attempt < 20; attempt += 1) {
        if (attempt > 0) await wait(500);
        try {
          const confirmation = await evaluateTarget(target, createVerifyReportExpression(target, marker, reportText), true, signal);
          if (confirmation?.sessionId === previousSessionId && confirmation?.containsMarker === true) {
            return { status: "submitted", source: "loopback-cdp-user-message-dom", evidence: "当前会话用户消息节点已回读完整重试内容及唯一标记" };
          }
        } catch {}
      }
      return { status: "failed", definitelyNotSubmitted: false, source: "loopback-cdp-user-message-dom", evidence: "官方发送已点击，但未能核验新用户消息，结果不确定" };
    }
  };
}
