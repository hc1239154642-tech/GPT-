import test from "node:test";
import assert from "node:assert/strict";
import { dispatchIndependentTeamRoles, sharedBriefingRoleOutcome } from "./team-dispatch-workflow.mjs";

const roles = [
  { id: "planner", label: "规划" },
  { id: "researcher", label: "研究" },
  { id: "implementer", label: "实施" }
];

test("independent role dispatch passes the shared source session to every role", async () => {
  const dispatched = [];
  const finished = [];
  const sourceSessionId = "source-session-12345678";
  const results = await dispatchIndependentTeamRoles({
    roles,
    batchId: "batch-12345678",
    sourceSessionId,
    dispatchRole: async (role, dispatchId, sourceId) => {
      dispatched.push({ roleId: role.id, dispatchId, sourceId });
      return { status: "delivered", sessionId: `new-session-${role.id}-12345678` };
    },
    finishRole: async (role, result) => {
      finished.push({ roleId: role.id, result });
      return { team: { roles: [{ id: role.id, dispatch: result }] } };
    }
  });

  assert.deepEqual(dispatched, roles.map((role) => ({
    roleId: role.id,
    dispatchId: `batch-12345678:${role.id}`,
    sourceId: sourceSessionId
  })));
  assert.equal(finished.length, roles.length);
  assert.equal(results.length, roles.length);
});

test("an ambiguous role result ends later roles without leaving them pending", async () => {
  const attempted = [];
  const finished = [];
  const results = await dispatchIndependentTeamRoles({
    roles,
    batchId: "batch-12345678",
    sourceSessionId: "source-session-12345678",
    dispatchRole: async (role) => {
      attempted.push(role.id);
      if (role.id === "researcher") return { status: "unverified", evidence: "派发回执暂时无法核验" };
      return { status: "delivered", sessionId: "new-session-12345678" };
    },
    finishRole: async (role, result) => {
      finished.push({ roleId: role.id, result });
      return { roleId: role.id, status: result.status };
    }
  });

  assert.deepEqual(attempted, ["planner", "researcher"]);
  assert.deepEqual(results.map((item) => item.status), ["delivered", "unverified", "failed"]);
  assert.equal(finished.at(-1).roleId, "implementer");
  assert.equal(finished.at(-1).result.definitelyNotCreated, true);
  assert.match(finished.at(-1).result.evidence, /未开始派发/);
});

test("a thrown dispatch operation is recorded as unverified and closes later roles", async () => {
  const attempted = [];
  const finished = [];
  await dispatchIndependentTeamRoles({
    roles,
    batchId: "batch-12345678",
    sourceSessionId: "source-session-12345678",
    dispatchRole: async (role) => {
      attempted.push(role.id);
      throw new Error("transport closed");
    },
    finishRole: async (role, result) => {
      finished.push({ roleId: role.id, result });
      return result;
    }
  });

  assert.deepEqual(attempted, ["planner"]);
  assert.equal(finished[0].result.status, "unverified");
  assert.equal(finished[1].result.status, "failed");
  assert.equal(finished[2].result.status, "failed");
  assert.ok(finished.slice(1).every(({ result }) => result.definitelyNotCreated === true));
});

test("a created session with an unconfirmed message stops later role dispatch", async () => {
  const attempted = [];
  const finished = [];
  await dispatchIndependentTeamRoles({
    roles,
    batchId: "batch-12345678",
    sourceSessionId: "source-session-12345678",
    dispatchRole: async (role) => {
      attempted.push(role.id);
      if (role.id === "researcher") {
        return {
          status: "failed",
          sessionId: "created-session-12345678",
          definitelyNotCreated: false,
          definitelyNotDelivered: true,
          evidence: "会话创建后未能完成消息送达"
        };
      }
      return { status: "delivered", sessionId: `new-session-${role.id}-12345678` };
    },
    finishRole: async (role, result) => {
      finished.push({ roleId: role.id, result });
      return { roleId: role.id, status: result.status };
    }
  });

  assert.deepEqual(attempted, ["planner", "researcher"]);
  assert.equal(finished[1].result.status, "failed");
  assert.equal(finished[2].result.status, "failed");
  assert.equal(finished[2].result.definitelyNotCreated, true);
});

test("a shared briefing receipt does not claim that each role executed", () => {
  const roleOutcome = sharedBriefingRoleOutcome({
    status: "delivered",
    sessionId: "shared-session-12345678",
    source: "loopback-cdp-team-dispatch-user-message-dom",
    evidence: "同会话中的共享简报用户消息已回读"
  });

  assert.equal(roleOutcome.status, "unverified");
  assert.equal(roleOutcome.sessionId, null);
  assert.match(roleOutcome.evidence, /共享简报已回读/);
  assert.match(roleOutcome.evidence, /无法从宿主确认各角色已分别执行/);
  assert.equal(sharedBriefingRoleOutcome({ status: "failed" }).status, "failed");
});
