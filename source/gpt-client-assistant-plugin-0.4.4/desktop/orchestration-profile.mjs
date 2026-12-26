const PROFILE = Object.freeze({
  id: "codex-product-workflow",
  version: 1,
  source: "local-product-profile",
  description: "提供团队角色、阶段验收建议、会话巡检和交接回执的本地状态摘要。角色与阶段配置不自动分派执行，也不拦截阶段转换。",
  roles: Object.freeze([
    { id: "planner", label: "规划", responsibility: "拆解目标、定义阶段和验收条件" },
    { id: "researcher", label: "研究", responsibility: "收集来源、确认宿主能力和依赖" },
    { id: "implementer", label: "实施", responsibility: "执行代码、配置和可回滚变更" },
    { id: "reviewer", label: "复审", responsibility: "交叉检查接口、来源和失败边界" },
    { id: "tester", label: "测试", responsibility: "运行回归、故障注入和交付前验收" }
  ]),
  stages: Object.freeze([
    { id: "plan", label: "规划", requiredRole: "planner", gate: "目标和验收条件已记录" },
    { id: "research", label: "研究", requiredRole: "researcher", gate: "来源和宿主能力已核对" },
    { id: "implement", label: "实施", requiredRole: "implementer", gate: "变更已写入并可回滚" },
    { id: "review", label: "复审", requiredRole: "reviewer", gate: "接口、来源和失败路径已交叉检查" },
    { id: "verify", label: "验收", requiredRole: "tester", gate: "自动化回归和必要故障注入已通过" }
  ]),
  policies: Object.freeze({
    inspection: "selected-session-only",
    handoff: "new-session-report-then-reply-observation",
    evidence: "source-and-observed-at-required",
    historyLimit: 20,
    retryLimit: 3
  })
});

export function getOrchestrationProfile() {
  return structuredClone(PROFILE);
}

export function getOrchestrationSummary(state = {}) {
  const task = state.task || {};
  const history = Array.isArray(state.taskHistory) ? state.taskHistory : [];
  const roles = Array.isArray(state.team?.roles) ? state.team.roles : [];
  const completedRoles = roles.filter((role) => role?.enabled?.value === true).map((role) => role.id);
  return {
    profileId: PROFILE.id,
    profileVersion: PROFILE.version,
    currentTask: {
      taskId: task.taskId || null,
      objective: task.objective || "",
      status: task.status || "idle",
      selectedSessionId: task.selectedSessionId || null,
      inspectionCount: Number(task.inspectionCount || 0),
      missedInspections: Number(task.missedInspections || 0)
    },
    currentStage: task.workflowStage || "plan",
    enabledRoles: completedRoles,
    retainedTaskHistory: history.length,
    handoff: {
      status: state.handoff?.status || "idle",
      reportDelivered: state.handoff?.reportDelivered === true,
      replyStatus: state.handoff?.replyStatus?.value || "unavailable"
    },
    policies: { ...PROFILE.policies }
  };
}
