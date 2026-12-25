const ALWAYS_ALLOWED = new Set([
  "host.read-status",
  "task.select-session",
  "team.save",
  "team.set-enabled"
]);

/**
 * The single source of truth for user-controllable product features.
 * Only capabilities with a real command path are registered here; planned
 * features must not appear as enabled switches until an executor exists.
 */
export const FEATURE_REGISTRY = Object.freeze([
  Object.freeze({
    id: "monitor",
    label: "巡检与任务管理",
    category: "任务管理",
    purpose: "管理任务生命周期、巡检、进度、重试与完成证据。",
    effect: "启用后可启动/暂停巡检、更新任务进度并记录重试证据。",
    entry: "任务面板",
    exactCommands: Object.freeze(["monitor.start", "monitor.resume", "monitor.pause", "monitor.stop"]),
    commandPrefixes: Object.freeze(["monitor.", "task.", "retry."])
  }),
  Object.freeze({
    id: "team",
    label: "团队协作",
    category: "协作执行",
    purpose: "通过 Codex App Server 为规划、研究、实施、复审和测试角色分配独立线程。",
    effect: "启用后允许团队批次派发、阶段核验和角色执行；关闭会阻止新的团队执行。",
    entry: "团队面板",
    exactCommands: Object.freeze(["team.dispatch", "team.batch.verify"]),
    commandPrefixes: Object.freeze(["team."])
  }),
  Object.freeze({
    id: "handoff",
    label: "交接与恢复",
    category: "任务管理",
    purpose: "生成交接记录、观察交接回执并执行受约束的恢复重试。",
    effect: "启用后可生成/重试交接；关闭后保留历史记录但阻止交接执行。",
    entry: "交接工具",
    exactCommands: Object.freeze(["handoff.generate", "handoff.retry"]),
    commandPrefixes: Object.freeze(["handoff."])
  }),
  Object.freeze({
    id: "memory",
    label: "记忆与上下文",
    category: "知识管理",
    purpose: "保存、检索、归档任务记忆，并组装有来源的任务上下文。",
    effect: "启用后允许记忆读写与上下文构建；关闭后不删除既有记忆。",
    entry: "记忆面板",
    exactCommands: Object.freeze(["context.build", "assistant.context.build"]),
    commandPrefixes: Object.freeze(["context.memory.", "assistant.context.memory."])
  }),
  Object.freeze({
    id: "pua",
    label: "PUA 执行策略",
    category: "执行策略",
    purpose: "选择本地执行提示策略，包括证据闭环、深度调试、换方法重试和有界迭代。",
    effect: "功能开关控制 PUA 命令门禁；独立的本地 PUA 开关控制提示词注入。",
    entry: "PUA 参数",
    exactCommands: Object.freeze(["pua.apply"]),
    commandPrefixes: Object.freeze(["pua."])
  })
]);

export const FEATURE_IDS = Object.freeze(FEATURE_REGISTRY.map((feature) => feature.id));
const FEATURE_BY_ID = new Map(FEATURE_REGISTRY.map((feature) => [feature.id, feature]));

export function getFeatureDefinition(featureId) {
  return FEATURE_BY_ID.get(typeof featureId === "string" ? featureId.trim() : "") || null;
}

export function featureForCommand(commandType) {
  const type = typeof commandType === "string" ? commandType.trim() : "";
  if (!type) return null;
  if (ALWAYS_ALLOWED.has(type) || type.startsWith("controls.") || type.startsWith("host.")) return null;
  if (type === "monitor.pause" || type === "monitor.stop") return null;
  for (const feature of FEATURE_REGISTRY) {
    if (feature.exactCommands.includes(type) || feature.commandPrefixes.some((prefix) => type.startsWith(prefix))) {
      return feature.id;
    }
  }
  return null;
}

export function isFeatureIdEnabled(state, featureId) {
  if (!getFeatureDefinition(featureId)) return true;
  const controls = state?.controls || {};
  const globalEnabled = controls.featuresEnabled?.value ?? controls.featuresEnabled;
  const setting = controls.features?.[featureId];
  const enabled = setting?.value ?? setting;
  return globalEnabled !== false && enabled !== false;
}

export function isFeatureEnabled(state, commandType) {
  const feature = featureForCommand(commandType);
  return feature ? isFeatureIdEnabled(state, feature) : true;
}
