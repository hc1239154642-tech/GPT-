import { createHash } from "node:crypto";
import { extractSessionId, isSupportedClientTarget } from "./host-adapter.mjs";

const MAX_REPORT_LENGTH = 20000;
const VERIFY_ATTEMPTS = 20;
const VERIFY_INTERVAL_MS = 500;

function outcome(status, fields = {}) {
  return {
    status,
    reportDelivered: false,
    oldSessionId: null,
    newSessionId: null,
    evidence: status,
    ...fields
  };
}

export function createHandoffMarker(report, oldSessionId) {
  const digest = createHash("sha256").update(`${oldSessionId}\n${report}`).digest("hex").slice(0, 16);
  return `GCA-HANDOFF-${digest}`;
}

export async function attemptClientHandoff({
  target,
  previousSessionId,
  report,
  evaluateNewChat,
  prepareReport,
  sendReport,
  verifyReport,
  wait = (duration) => new Promise((resolve) => setTimeout(resolve, duration))
}) {
  if (!isSupportedClientTarget(target)) return outcome("unavailable", { evidence: "unsupported-client-target" });
  if (typeof report !== "string" || report.trim().length < 40) {
    return outcome("failed", { evidence: "report-not-substantive" });
  }
  if (report.length > MAX_REPORT_LENGTH - 40) return outcome("failed", { evidence: "report-too-large" });
  if (typeof evaluateNewChat !== "function" || typeof prepareReport !== "function" ||
      typeof sendReport !== "function" || typeof verifyReport !== "function") {
    return outcome("unavailable", { evidence: "host-ui-adapter-incomplete" });
  }

  const targetSessionId = extractSessionId(target.url);
  if (previousSessionId && targetSessionId && previousSessionId !== targetSessionId) {
    return outcome("failed", { evidence: "current-session-mismatch" });
  }
  const oldSessionId = previousSessionId || targetSessionId;
  if (!oldSessionId) return outcome("unavailable", { evidence: "old-session-id-unavailable" });

  const marker = createHandoffMarker(report, oldSessionId);
  const reportText = `${report.trim()}\n\n${marker}`;
  let newChat;
  try {
    newChat = await evaluateNewChat(target, oldSessionId);
  } catch {
    return outcome("failed", { oldSessionId, evidence: "new-chat-ui-check-failed" });
  }
  if (!newChat?.clicked) return outcome("unavailable", { oldSessionId, evidence: "new-chat-control-unavailable" });
  if (!newChat.routeChanged || newChat.sessionId === oldSessionId) {
    return outcome("failed", { oldSessionId, evidence: "new-chat-route-not-confirmed" });
  }

  let prepared;
  try {
    prepared = await prepareReport(target, reportText, marker);
  } catch {
    return outcome("failed", { oldSessionId, evidence: "report-composer-check-failed" });
  }
  if (!prepared?.prepared) {
    return outcome("failed", { oldSessionId, evidence: prepared?.evidence || "report-not-inserted" });
  }

  let sent;
  try {
    sent = await sendReport(target);
  } catch {
    return outcome("unverified", { oldSessionId, evidence: "send-control-result-unknown" });
  }
  if (!sent?.clicked) {
    return outcome("failed", { oldSessionId, evidence: sent?.evidence || "send-control-unavailable" });
  }

  let observedNewSessionId = null;
  for (let attempt = 0; attempt < VERIFY_ATTEMPTS; attempt += 1) {
    if (attempt > 0) await wait(VERIFY_INTERVAL_MS);
    let confirmation;
    try {
      confirmation = await verifyReport(target, marker);
    } catch {
      continue;
    }

    const newSessionId = typeof confirmation?.sessionId === "string" ? confirmation.sessionId : null;
    if (newSessionId && newSessionId !== oldSessionId) observedNewSessionId = newSessionId;
    if (confirmation?.containsMarker === true && observedNewSessionId) {
      return outcome("delivered", {
        oldSessionId,
        newSessionId: observedNewSessionId,
        reportDelivered: true,
        evidence: "new-session-id-and-user-message-marker-observed"
      });
    }
  }

  if (observedNewSessionId) {
    return outcome("created-undelivered", {
      oldSessionId,
      newSessionId: observedNewSessionId,
      evidence: "new-session-id-observed-without-report-marker"
    });
  }
  return outcome("unverified", {
    oldSessionId,
    evidence: "send-attempted-without-new-session-and-report-confirmation"
  });
}
