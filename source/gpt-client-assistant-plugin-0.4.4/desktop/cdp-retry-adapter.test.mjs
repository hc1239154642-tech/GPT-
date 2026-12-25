import test from "node:test";
import assert from "node:assert/strict";
import { createCdpRetryAdapter } from "./cdp-retry-adapter.mjs";

const target = { type: "page", url: "https://chatgpt.com/c/session-12345678" };
const sessionId = "session-12345678";
const taskId = "task-0001";

function createAdapter({ activeChecks = [true, true], responseText = "重试报告正文" } = {}) {
  const calls = [];
  let activeIndex = 0;
  const adapter = createCdpRetryAdapter({
    getActiveTarget: () => target,
    isTaskActive: async (expectedTaskId) => expectedTaskId === taskId
      && activeChecks[Math.min(activeIndex++, activeChecks.length - 1)],
    wait: async () => {},
    evaluateTarget: async (_target, expression) => {
      if (expression.includes("Composer 含有用户草稿")) {
        calls.push("prepare");
        return { prepared: true, evidence: "重试正文已回读" };
      }
      if (expression.includes("if (text !==")) {
        calls.push("cleanup");
        return false;
      }
      if (expression.includes("官方发送控件不可用")) {
        calls.push("send");
        return { submitted: true, evidence: "已点击当前会话官方发送控件" };
      }
      if (expression.includes("data-message-author-role")) {
        calls.push("verify");
        return { sessionId, containsMarker: responseText === "重试报告正文" };
      }
      throw new Error(`Unexpected retry expression: ${expression.slice(0, 80)}`);
    }
  });
  return { adapter, calls };
}

const task = {
  attemptId: "retry-attempt-1",
  taskId,
  retryNumber: 2,
  objective: "完成当前任务并核验实际结果",
  completedItems: ["安装包哈希已核验"],
  pendingItems: ["客户端 GUI 验收"],
  previousSessionId: sessionId,
  deadlineAt: new Date(Date.now() + 60_000).toISOString()
};

test("production retry adapter prepares and sends in the same observed client session", async () => {
  const { adapter, calls } = createAdapter();
  const result = await adapter.submitRetry(task);
  assert.equal(result.status, "submitted");
  assert.equal(result.source, "loopback-cdp-user-message-dom");
  assert.deepEqual(calls, ["prepare", "send", "verify"]);
});

test("deadline or completion before send prevents the official send click", async () => {
  const { adapter, calls } = createAdapter({ activeChecks: [true, false] });
  const result = await adapter.submitRetry(task);
  assert.equal(result.status, "failed");
  assert.equal(result.definitelyNotSubmitted, true);
  assert.deepEqual(calls, ["prepare", "cleanup"]);
});

test("an existing composer draft blocks the retry without being overwritten", async () => {
  const calls = [];
  const adapter = createCdpRetryAdapter({
    getActiveTarget: () => target,
    isTaskActive: async () => true,
    evaluateTarget: async (_target, expression) => {
      if (expression.includes("if (text !==")) {
        calls.push("cleanup");
        return false;
      }
      calls.push("prepare");
      return { prepared: false, definitelyNotSubmitted: true, evidence: "Composer 含有用户草稿，未覆盖草稿" };
    },
    wait: async () => {}
  });
  const result = await adapter.submitRetry(task);
  assert.equal(result.status, "failed");
  assert.equal(result.definitelyNotSubmitted, true);
  assert.deepEqual(calls, ["prepare", "cleanup"]);
});

test("a send click without a visible user-message receipt remains unverified", async () => {
  const { adapter, calls } = createAdapter({ responseText: "标记不可读取" });
  const result = await adapter.submitRetry(task);
  assert.equal(result.status, "failed");
  assert.equal(result.definitelyNotSubmitted, false);
  assert.deepEqual(calls.slice(0, 2), ["prepare", "send"]);
  assert.equal(calls.filter((call) => call === "verify").length, 20);
});

test("retry adapter refuses a stale task generation before touching the Composer", async () => {
  const calls = [];
  const { adapter } = createAdapter();
  const result = await adapter.submitRetry({ ...task, taskId: "old-task-generation" });
  assert.equal(result.status, "failed");
  assert.equal(result.definitelyNotSubmitted, true);
  assert.deepEqual(calls, []);
});

test("retry adapter rechecks task generation after preparation before sending", async () => {
  let active = true;
  const calls = [];
  const adapter = createCdpRetryAdapter({
    getActiveTarget: () => target,
    isTaskActive: async (expectedTaskId) => expectedTaskId === taskId && active,
    wait: async () => {},
    evaluateTarget: async (_target, expression) => {
      if (expression.includes("Composer 含有用户草稿")) {
        calls.push("prepare");
        active = false;
        return { prepared: true, evidence: "重试正文已回读" };
      }
      if (expression.includes("if (text !==")) {
        calls.push("cleanup");
        return true;
      }
      calls.push("send");
      return { submitted: true };
    }
  });
  const result = await adapter.submitRetry(task);
  assert.equal(result.status, "failed");
  assert.equal(result.definitelyNotSubmitted, true);
  assert.deepEqual(calls, ["prepare", "cleanup"]);
});
