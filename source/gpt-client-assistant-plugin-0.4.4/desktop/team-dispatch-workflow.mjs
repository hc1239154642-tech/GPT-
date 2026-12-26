export async function dispatchIndependentTeamRoles({
  roles,
  batchId,
  sourceSessionId,
  dispatchRole,
  finishRole
} = {}) {
  if (!Array.isArray(roles) || typeof batchId !== "string" || typeof sourceSessionId !== "string"
      || typeof dispatchRole !== "function" || typeof finishRole !== "function") {
    throw new TypeError("Independent team dispatch requires roles, batch ID, source session, and callbacks");
  }

  const results = [];
  for (let index = 0; index < roles.length; index += 1) {
    const role = roles[index];
    let result;
    try {
      result = await dispatchRole(role, `${batchId}:${role.id}`, sourceSessionId);
    } catch (error) {
      result = {
        status: "unverified",
        sessionId: null,
        source: "loopback-cdp-team-dispatch",
        evidence: "派发过程异常，宿主操作结果无法确认"
      };
    }

    results.push(await finishRole(role, result));
    const operationIsDefinite = result?.status === "delivered"
      || (result?.status === "failed" && result.definitelyNotCreated === true);
    if (operationIsDefinite) continue;

    for (const undispatchedRole of roles.slice(index + 1)) {
      results.push(await finishRole(undispatchedRole, {
        status: "failed",
        sessionId: null,
        source: "loopback-cdp-team-dispatch",
        evidence: "上一角色派发结果无法确认，后续角色未开始派发",
        definitelyNotCreated: true,
        definitelyNotDelivered: true
      }));
    }
    break;
  }

  return results;
}

export function sharedBriefingRoleOutcome(result) {
  if (result?.status !== "delivered") return result;
  return {
    ...result,
    status: "unverified",
    sessionId: null,
    evidence: "同会话共享简报已回读，无法从宿主确认各角色已分别执行"
  };
}
