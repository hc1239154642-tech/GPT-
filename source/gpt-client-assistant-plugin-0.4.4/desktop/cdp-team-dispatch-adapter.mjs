import { randomUUID } from "node:crypto";
import { extractSessionId, isSupportedClientTarget } from "./host-adapter.mjs";
import { createAllowedLocationExpression } from "./handoff-dom.mjs";

function json(value) {
  return JSON.stringify(value);
}

function currentSessionIdExpression() {
  return `(() => {
    const route = location.pathname.match(/\\/(?:c|chat|conversation|thread|sessions?)\\/([a-z\\d_-]{8,})\\b/i)
      || location.pathname.match(/\\/(?:codex\\/)?(?:task|session)\\/([a-z\\d_-]{8,})\\b/i);
    const queryId = new URL(location.href).searchParams.get("conversation_id")
      || new URL(location.href).searchParams.get("session_id");
    const ids = Array.from(document.querySelectorAll("[data-above-composer-conversation-id]"))
      .map((element) => element.getAttribute("data-above-composer-conversation-id") || "")
      .filter((id, index, values) => /^[a-z\\d_-]{8,}$/i.test(id) && values.indexOf(id) === index);
    const routeId = route?.[1] || queryId;
    if (routeId && /^[a-z\\d_-]{8,}$/i.test(routeId)) ids.unshift(routeId);
    return [...new Set(ids)];
  })()`;
}

function createSessionExpression(target, expectedSourceSessionId) {
  const allowedLocation = createAllowedLocationExpression(target);
  const readIds = currentSessionIdExpression();
  return `(() => {
    const visible = (element) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    if (!(${allowedLocation}) || document.visibilityState !== "visible") {
      return { kind: "team-dispatch-create", clicked: false, definitelyNotCreated: true, evidence: "目标客户端页面不可见或来源已变化" };
    }
    const editor = Array.from(document.querySelectorAll('[contenteditable="true"], textarea, [role="textbox"]'))
      .find((element) => visible(element) && !element.closest("#gpt-client-assistant-toolbar-root"));
    if (!editor) return { kind: "team-dispatch-create", clicked: false, definitelyNotCreated: true, evidence: "Composer 不可用" };
    const draft = editor instanceof HTMLInputElement || editor instanceof HTMLTextAreaElement ? editor.value : editor.innerText;
    if (String(draft || "").trim()) {
      return { kind: "team-dispatch-create", clicked: false, definitelyNotCreated: true, evidence: "Composer 存在草稿，已停止创建" };
    }
    const buttons = Array.from(document.querySelectorAll("button, [role=button]")).filter(visible);
    const create = buttons.find((button) => {
      const label = [button.getAttribute("aria-label"), button.getAttribute("title"), button.getAttribute("data-testid"), button.innerText]
        .filter(Boolean).join(" ").toLowerCase();
      return /new chat|new conversation|start new|新聊天|新对话|新建聊天|新建对话|开启新对话/.test(label);
    });
    if (!create || create.disabled || create.getAttribute("aria-disabled") === "true") {
      return { kind: "team-dispatch-create", clicked: false, definitelyNotCreated: true, evidence: "未找到可用的新建聊天按钮" };
    }
    const beforeSessionIds = ${readIds};
    if (!beforeSessionIds.includes(${json(expectedSourceSessionId)})) {
      return { kind: "team-dispatch-create", clicked: false, definitelyNotCreated: true, evidence: "统一来源会话编号未在当前可见页面回读中核验" };
    }
    create.click();
    return { kind: "team-dispatch-create", clicked: true, beforeSessionIds };
  })()`;
}

function readSessionIdsExpression(target) {
  const allowedLocation = createAllowedLocationExpression(target);
  const readIds = currentSessionIdExpression();
  return `(() => ({
    kind: "team-dispatch-session-read",
    allowed: ${allowedLocation},
    visible: document.visibilityState === "visible",
    url: location.href,
    sessionIds: ${readIds}
  }))()`;
}

function prepareMessageExpression(target, sessionId, messageText) {
  const allowedLocation = createAllowedLocationExpression(target);
  const expectedSessionId = json(sessionId);
  const expectedText = json(messageText);
  const readIds = currentSessionIdExpression();
  return `(() => {
    const visible = (element) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    if (!(${allowedLocation}) || document.visibilityState !== "visible") {
      return { kind: "team-dispatch-prepare", prepared: false, evidence: "页面不可见或来源已变化" };
    }
    if (!(${readIds}).includes(${expectedSessionId})) {
      return { kind: "team-dispatch-prepare", prepared: false, evidence: "新会话编号与当前页面不匹配" };
    }
    const editor = Array.from(document.querySelectorAll('[contenteditable="true"], textarea, [role="textbox"]'))
      .find((element) => visible(element) && !element.closest("#gpt-client-assistant-toolbar-root"));
    if (!editor) return { kind: "team-dispatch-prepare", prepared: false, evidence: "新会话 Composer 不可用" };
    const currentText = editor instanceof HTMLInputElement || editor instanceof HTMLTextAreaElement ? editor.value : editor.innerText;
    if (String(currentText || "").trim()) {
      return { kind: "team-dispatch-prepare", prepared: false, evidence: "新会话 Composer 已有内容" };
    }
    const text = ${expectedText};
    editor.focus();
    let inserted = false;
    if (editor instanceof HTMLInputElement || editor instanceof HTMLTextAreaElement) {
      const prototype = editor instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
      if (setter) setter.call(editor, text); else editor.value = text;
      editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
      editor.dispatchEvent(new Event("change", { bubbles: true }));
      inserted = editor.value === text;
    } else {
      inserted = document.execCommand("insertText", false, text);
      editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
      inserted = inserted && editor.innerText === text;
    }
    return inserted
      ? { kind: "team-dispatch-prepare", prepared: true, evidence: "唯一任务标记已从 Composer 回读" }
      : { kind: "team-dispatch-prepare", prepared: false, evidence: "Composer 未回读到完整任务标记" };
  })()`;
}

function sendMessageExpression(target, sessionId, expectedText) {
  const allowedLocation = createAllowedLocationExpression(target);
  const readIds = currentSessionIdExpression();
  return `(() => {
    const visible = (element) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    if (!(${allowedLocation}) || document.visibilityState !== "visible" || !(${readIds}).includes(${json(sessionId)})) {
      return { kind: "team-dispatch-send", clicked: false, evidence: "新会话不可见或编号已变化" };
    }
    const editor = Array.from(document.querySelectorAll('[contenteditable="true"], textarea, [role="textbox"]'))
      .find((element) => visible(element) && !element.closest("#gpt-client-assistant-toolbar-root"));
    const currentText = editor instanceof HTMLInputElement || editor instanceof HTMLTextAreaElement ? editor.value : editor?.innerText;
    if (!editor || currentText !== ${json(expectedText)}) {
      return { kind: "team-dispatch-send", clicked: false, evidence: "Composer 内容已变化" };
    }
    const send = Array.from(document.querySelectorAll("button, [role=button]"))
      .filter(visible)
      .find((button) => {
        const label = [button.getAttribute("aria-label"), button.getAttribute("title"), button.getAttribute("data-testid"), button.innerText]
          .filter(Boolean).join(" ").toLowerCase().trim();
        return /^(send|发送|提交)(\\b|\\s|$)/.test(label)
          && !button.disabled
          && button.getAttribute("aria-disabled") !== "true";
      });
    if (!send) return { kind: "team-dispatch-send", clicked: false, evidence: "官方发送控件不可用" };
    send.click();
    return { kind: "team-dispatch-send", clicked: true, evidence: "已点击官方发送控件" };
  })()`;
}

function verifyUserMessageExpression(target, sessionId, marker) {
  const allowedLocation = createAllowedLocationExpression(target);
  const readIds = currentSessionIdExpression();
  return `(() => {
    if (!(${allowedLocation}) || document.visibilityState !== "visible") {
      return { kind: "team-dispatch-verify", sessionId: null, containsMarker: false };
    }
    const sessionIds = ${readIds};
    if (!sessionIds.includes(${json(sessionId)})) {
      return { kind: "team-dispatch-verify", sessionId: null, containsMarker: false };
    }
    const visible = (element) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    const editor = Array.from(document.querySelectorAll('[contenteditable="true"], textarea, [role="textbox"]'))
      .find((element) => visible(element) && !element.closest("#gpt-client-assistant-toolbar-root"));
    const messages = Array.from(document.querySelectorAll('[data-message-author-role="user"]'))
      .filter((element) => visible(element) && (!editor || !element.contains(editor)));
    const containsMarker = messages.some((element) => String(element.innerText || "").includes(${json(marker)}));
    return { kind: "team-dispatch-verify", sessionId: ${json(sessionId)}, containsMarker };
  })()`;
}

function cleanupPreparedDraftExpression(target, sessionId, expectedText) {
  const allowedLocation = createAllowedLocationExpression(target);
  const readIds = currentSessionIdExpression();
  return `(() => {
    if (!(${allowedLocation}) || !(${readIds}).includes(${json(sessionId)})) return { cleared: false };
    const editor = Array.from(document.querySelectorAll('[contenteditable="true"], textarea, [role="textbox"]'))
      .find((element) => {
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden"
          && !element.closest("#gpt-client-assistant-toolbar-root");
      });
    if (!editor) return { cleared: false };
    const currentText = editor instanceof HTMLInputElement || editor instanceof HTMLTextAreaElement ? editor.value : editor.innerText;
    if (currentText !== ${json(expectedText)}) return { cleared: false };
    editor.focus();
    if (editor instanceof HTMLInputElement || editor instanceof HTMLTextAreaElement) {
      const prototype = editor instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
      if (setter) setter.call(editor, ""); else editor.value = "";
      editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "deleteContentBackward", data: null }));
      editor.dispatchEvent(new Event("change", { bubbles: true }));
      return { cleared: editor.value === "" };
    }
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(editor);
    selection.removeAllRanges();
    selection.addRange(range);
    const cleared = document.execCommand("delete");
    return { cleared: Boolean(cleared && !String(editor.innerText || "").trim()) };
  })()`;
}

function inspectCurrentSessionExpression(target, sessionId, marker) {
  const allowedLocation = createAllowedLocationExpression(target);
  const readIds = currentSessionIdExpression();
  return `(() => {
    const visible = (element) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    if (!(${allowedLocation}) || document.visibilityState !== "visible") {
      return { kind: "team-dispatch-current-inspect", matched: false, evidence: "目标客户端页面不可见或来源已变化" };
    }
    const sessionIds = ${readIds};
    if (!sessionIds.includes(${json(sessionId)})) {
      return { kind: "team-dispatch-current-inspect", matched: false, evidence: "所选会话编号与当前页面不匹配" };
    }
    const editor = Array.from(document.querySelectorAll('[contenteditable="true"], textarea, [role="textbox"]'))
      .find((element) => visible(element) && !element.closest("#gpt-client-assistant-toolbar-root"));
    if (!editor) return { kind: "team-dispatch-current-inspect", matched: false, evidence: "所选会话 Composer 不可用" };
    const currentText = editor instanceof HTMLInputElement || editor instanceof HTMLTextAreaElement ? editor.value : editor.innerText;
    const messages = Array.from(document.querySelectorAll('[data-message-author-role="user"]'))
      .filter((element) => visible(element) && !element.contains(editor));
    const markerExists = messages.some((element) => String(element.innerText || "").includes(${json(marker)}));
    return {
      kind: "team-dispatch-current-inspect",
      matched: true,
      sessionId: ${json(sessionId)},
      composerEmpty: !String(currentText || "").trim(),
      markerExists
    };
  })()`;
}

export async function dispatchToCurrentSession({ target, sessionId, prompt, marker = null, evaluateTarget, signal } = {}) {
  const dispatchMarker = typeof marker === "string" ? marker.trim().slice(0, 160) : "";
  const failed = (evidence) => ({
    status: "failed",
    sessionId: typeof sessionId === "string" ? sessionId : null,
    marker: dispatchMarker,
    sessionCreated: false,
    definitelyNotCreated: false,
    definitelyNotDelivered: true,
    source: "loopback-cdp-team-dispatch-user-message-dom",
    evidence
  });
  if (!target || !isSupportedClientTarget(target)) return failed("当前目标不是受支持的 Codex 页面");
  if (typeof evaluateTarget !== "function") return failed("缺少当前页面的 CDP 读取入口");
  if (typeof sessionId !== "string" || !/^[a-z\d_-]{8,}$/i.test(sessionId)) return failed("所选会话编号无效");
  if (!/^GCA-TEAM-[a-z\d_-]{8,}$/i.test(dispatchMarker)) return failed("需要提供可持久化的唯一派发标记");
  const safePrompt = typeof prompt === "string" ? prompt.trim().slice(0, 8000) : "";
  if (safePrompt.length < 8) return failed("任务提示至少需要 8 个字符");
  if (signal?.aborted) return failed("派发在读取当前会话前已取消");

  const messageText = `${safePrompt}\n\n${dispatchMarker}`;
  let sendAttempted = false;
  try {
    const inspection = await evaluateTarget(target, inspectCurrentSessionExpression(target, sessionId, dispatchMarker), true, signal);
    if (!inspection?.matched) return failed(inspection?.evidence || "未能核验所选会话");
    if (inspection.markerExists) {
      return {
        status: "delivered", sessionId, marker: dispatchMarker, sessionCreated: false,
        definitelyNotCreated: false, definitelyNotDelivered: false,
        source: "loopback-cdp-team-dispatch-user-message-dom",
        evidence: "当前会话已存在相同派发标记，无需重复发送"
      };
    }
    if (!inspection.composerEmpty) return failed("当前会话 Composer 存在草稿，已停止派发");

    const prepared = await evaluateTarget(target, prepareMessageExpression(target, sessionId, messageText), true, signal);
    if (!prepared?.prepared) {
      await evaluateTarget(target, cleanupPreparedDraftExpression(target, sessionId, messageText), true, signal).catch(() => null);
      return failed(prepared?.evidence || "当前会话 Composer 未确认任务内容");
    }
    if (signal?.aborted) {
      await evaluateTarget(target, cleanupPreparedDraftExpression(target, sessionId, messageText), true, signal).catch(() => null);
      return failed("发送前派发已取消，已尝试清除本次写入的草稿");
    }

    sendAttempted = true;
    const sent = await evaluateTarget(target, sendMessageExpression(target, sessionId, messageText), true, signal);
    if (!sent?.clicked) {
      await evaluateTarget(target, cleanupPreparedDraftExpression(target, sessionId, messageText), true, signal).catch(() => null);
      return failed(sent?.evidence || "官方发送控件未确认，已尝试清除本次写入的草稿");
    }

    for (let attempt = 0; attempt < 20; attempt += 1) {
      if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 400));
      if (signal?.aborted) break;
      try {
        const verification = await evaluateTarget(target, verifyUserMessageExpression(target, sessionId, dispatchMarker), true, signal);
        if (verification?.sessionId === sessionId && verification.containsMarker === true) {
          return {
            status: "delivered", sessionId, marker: dispatchMarker, sessionCreated: false,
            definitelyNotCreated: false, definitelyNotDelivered: false,
            source: "loopback-cdp-team-dispatch-user-message-dom",
            evidence: "所选会话编号匹配，唯一任务标记已从可见用户消息节点回读"
          };
        }
      } catch {}
    }
    return {
      status: "unverified", sessionId, marker: dispatchMarker, sessionCreated: false,
      definitelyNotCreated: false, definitelyNotDelivered: false,
      source: "loopback-cdp-team-dispatch-user-message-dom",
      evidence: "已点击官方发送控件，但未在所选会话的可见用户消息中核验派发标记"
    };
  } catch (error) {
    if (sendAttempted) {
      return {
        status: "unverified", sessionId, marker: dispatchMarker, sessionCreated: false,
        definitelyNotCreated: false, definitelyNotDelivered: false,
        source: "loopback-cdp-team-dispatch-user-message-dom",
        evidence: `发送结果无法确认：${String(error?.message || error).slice(0, 240)}`
      };
    }
    return failed(`派发前核验或准备失败：${String(error?.message || error).slice(0, 240)}`);
  }
}

export function createCdpTeamDispatchAdapter({
  getActiveTarget,
  evaluateTarget,
  getKnownSessionIds = () => [],
  wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds))
} = {}) {
  if (typeof getActiveTarget !== "function" || typeof evaluateTarget !== "function" || typeof getKnownSessionIds !== "function") {
    throw new TypeError("CDP team dispatch adapter requires target, evaluation, and known-session callbacks");
  }

  const inFlight = new Map();
  const completed = new Map();

  const dispatchRole = async ({ dispatchId, roleId, roleName, task, sourceSessionId, target: requestedTarget = null, signal } = {}) => {
    const key = typeof dispatchId === "string" ? dispatchId.trim() : "";
    const safeRoleId = typeof roleId === "string" ? roleId.trim().slice(0, 80) : "";
    const safeRoleName = typeof roleName === "string" ? roleName.trim().slice(0, 80) : "";
    const safeTask = typeof task === "string" ? task.trim().slice(0, 8000) : "";
    const safeSourceSessionId = typeof sourceSessionId === "string" ? sourceSessionId.trim() : "";
    const failed = (evidence) => ({
      status: "failed",
      dispatchId: key || null,
      roleId: safeRoleId || null,
      sessionCreated: false,
      definitelyNotCreated: true,
      definitelyNotDelivered: true,
      source: "loopback-cdp-team-dispatch",
      evidence
    });
    if (!key || !safeRoleId || !safeRoleName || safeTask.length < 8 || !/^[a-z\d_-]{8,}$/i.test(safeSourceSessionId)) {
      return failed("派发标识、角色、统一来源会话编号和至少 8 个字符的任务内容均为必填项");
    }
    if (completed.has(key)) return { ...completed.get(key), repeatedDispatchId: true };
    if (inFlight.has(key)) return inFlight.get(key);
    if (inFlight.size > 0) return failed("另一个角色会话派发正在进行，请等待它完成或核对结果后再继续");

    const promise = (async () => {
      await Promise.resolve();
      let target;
      try {
        target = requestedTarget || getActiveTarget();
      } catch {
        return failed("当前客户端页面目标不可读取");
      }
      if (!target || !isSupportedClientTarget(target)) return failed("当前没有受支持且可用的 Codex 页面");
      if (signal?.aborted) return failed("派发在创建会话前已取消");

      let knownSessionIds;
      try {
        knownSessionIds = new Set(getKnownSessionIds().filter((id) => typeof id === "string"));
      } catch {
        return failed("当前已知会话列表不可读取");
      }

      const roleMarker = `GCA-TEAM-${safeRoleId.replace(/[^a-z\d_-]/gi, "-")}-${randomUUID()}`;
      const messageText = `你将以“${safeRoleName}”角色参与团队协作。\n\n任务目标：\n${safeTask}\n\n完成后请在本会话说明进展、证据和待处理事项。\n\n${roleMarker}`;
      let created = false;
      let sessionId = null;
      let createAttempted = false;
      let sendAttempted = false;
      let sendClicked = false;

      try {
        createAttempted = true;
        const creation = await evaluateTarget(target, createSessionExpression(target, safeSourceSessionId), true, signal);
        if (!creation?.clicked) return failed(creation?.evidence || "官方新建聊天入口未点击");
        const before = Array.isArray(creation.beforeSessionIds) ? creation.beforeSessionIds : [];
        const known = new Set([...knownSessionIds, ...before]);
        let candidateIds = [];
        for (let attempt = 0; attempt < 20; attempt += 1) {
          if (attempt > 0) await wait(400);
          if (signal?.aborted) break;
          const current = await evaluateTarget(target, readSessionIdsExpression(target), true, signal);
          if (!current?.allowed || !current.visible || current.url === undefined) continue;
          const currentIds = Array.isArray(current.sessionIds) ? current.sessionIds : [];
          candidateIds = [...new Set(currentIds.filter((id) => typeof id === "string" && !known.has(id)))];
          if (candidateIds.length === 1) {
            sessionId = candidateIds[0];
            created = true;
            break;
          }
          if (candidateIds.length > 1) break;
        }
        if (!created) {
          return {
            status: "unverified",
            dispatchId: key,
            roleId: safeRoleId,
            roleName: safeRoleName,
            sessionId: candidateIds.length === 1 ? candidateIds[0] : null,
            sessionCreated: false,
            definitelyNotCreated: false,
            definitelyNotDelivered: true,
            source: "loopback-cdp-team-dispatch",
            evidence: signal?.aborted
              ? "已点击新建聊天，取消发生在会话编号核验前"
              : candidateIds.length > 1
                ? "新建后出现多个候选编号，无法确认唯一会话"
                : "已点击新建聊天，但没有从页面编号差异核验新会话"
          };
        }

        if (signal?.aborted) {
          return {
            status: "unverified", dispatchId: key, roleId: safeRoleId, roleName: safeRoleName,
            sessionId, sessionCreated: true, definitelyNotCreated: false, definitelyNotDelivered: true,
            source: "loopback-cdp-team-dispatch", evidence: "新会话已核验，发送前派发已取消"
          };
        }

        const prepared = await evaluateTarget(target, prepareMessageExpression(target, sessionId, messageText), true, signal);
        if (!prepared?.prepared) {
          return {
            status: "failed", dispatchId: key, roleId: safeRoleId, roleName: safeRoleName,
            sessionId, sessionCreated: true, definitelyNotCreated: false, definitelyNotDelivered: true,
            source: "loopback-cdp-team-dispatch", evidence: prepared?.evidence || "新会话输入框未确认任务内容"
          };
        }

        if (signal?.aborted) {
          await evaluateTarget(target, cleanupPreparedDraftExpression(target, sessionId, messageText), true, signal).catch(() => null);
          return {
            status: "failed", dispatchId: key, roleId: safeRoleId, roleName: safeRoleName,
            sessionId, sessionCreated: true, definitelyNotCreated: false, definitelyNotDelivered: true,
            source: "loopback-cdp-team-dispatch", evidence: "发送前派发已取消，已尝试清除本次写入的草稿"
          };
        }

        sendAttempted = true;
        const sent = await evaluateTarget(target, sendMessageExpression(target, sessionId, messageText), true, signal);
        if (!sent?.clicked) {
          await evaluateTarget(target, cleanupPreparedDraftExpression(target, sessionId, messageText), true, signal).catch(() => null);
          return {
            status: "failed", dispatchId: key, roleId: safeRoleId, roleName: safeRoleName,
            sessionId, sessionCreated: true, definitelyNotCreated: false, definitelyNotDelivered: true,
            source: "loopback-cdp-team-dispatch", evidence: sent?.evidence || "官方发送控件未确认，已尝试清除本次写入的草稿"
          };
        }
        sendClicked = true;

        let verification = null;
        for (let attempt = 0; attempt < 20; attempt += 1) {
          if (attempt > 0) await wait(400);
          try {
            verification = await evaluateTarget(target, verifyUserMessageExpression(target, sessionId, roleMarker), true, signal);
            if (verification?.sessionId === sessionId && verification?.containsMarker === true) {
              const result = {
                status: "delivered", dispatchId: key, roleId: safeRoleId, roleName: safeRoleName,
                sessionId, marker: roleMarker, sessionCreated: true, definitelyNotCreated: false,
                definitelyNotDelivered: false, source: "loopback-cdp-team-dispatch-user-message-dom",
                evidence: "新会话编号匹配，唯一任务标记已从可见用户消息节点回读"
              };
              return result;
            }
          } catch {}
        }
        return {
          status: "unverified", dispatchId: key, roleId: safeRoleId, roleName: safeRoleName,
          sessionId, marker: roleMarker, sessionCreated: true, definitelyNotCreated: false,
          definitelyNotDelivered: false, source: "loopback-cdp-team-dispatch-user-message-dom",
          evidence: signal?.aborted
            ? "已点击官方发送控件，取消发生在用户消息回执核验前"
            : "已点击官方发送控件，但未从该会话可见用户消息核验唯一任务标记"
        };
      } catch (error) {
        if (sendClicked || sendAttempted || created || createAttempted) {
          return {
            status: "unverified", dispatchId: key, roleId: safeRoleId, roleName: safeRoleName,
            sessionId, sessionCreated: created, definitelyNotCreated: false,
            definitelyNotDelivered: !sendAttempted, source: "loopback-cdp-team-dispatch",
            evidence: `官方 UI 操作结果无法确认：${String(error?.message || error).slice(0, 240)}`
          };
        }
        return failed(`官方新建聊天操作失败：${String(error?.message || error).slice(0, 240)}`);
      }
    })();

    inFlight.set(key, promise);
    let result;
    try {
      result = await promise;
    } catch (error) {
      result = failed(`角色会话派发流程异常：${String(error?.message || error).slice(0, 240)}`);
    } finally {
      inFlight.delete(key);
    }
    if (!(result.status === "failed" && result.definitelyNotCreated === true)) {
      completed.set(key, result);
      while (completed.size > 128) completed.delete(completed.keys().next().value);
    }
    return result;
  };

  return { dispatchRole };
}
