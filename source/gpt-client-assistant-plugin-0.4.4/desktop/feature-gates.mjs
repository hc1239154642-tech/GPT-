const ALWAYS_ALLOWED = new Set([
  "host.read-status",
  "task.select-session",
  "team.save",
  "team.set-enabled"
]);

export function featureForCommand(commandType) {
  const type = typeof commandType === "string" ? commandType.trim() : "";
  if (!type) return null;
  if (ALWAYS_ALLOWED.has(type) || type.startsWith("controls.") || type.startsWith("host.")) return null;
  if (type === "monitor.pause" || type === "monitor.stop") return null;
  if (type === "team.dispatch" || type === "team.batch.verify" || type.startsWith("team.")) return "team";
  if (type.startsWith("monitor.") || type.startsWith("task.") || type.startsWith("retry.")) return "monitor";
  if (type.startsWith("handoff.")) return "handoff";
  if (type.startsWith("context.memory.") || type.startsWith("assistant.context.memory.") || type === "context.build" || type === "assistant.context.build") return "memory";
  if (type.startsWith("pua.")) return "pua";
  return null;
}

export function isFeatureEnabled(state, commandType) {
  const feature = featureForCommand(commandType);
  if (!feature) return true;
  const controls = state?.controls || {};
  const globalEnabled = controls.featuresEnabled?.value ?? controls.featuresEnabled;
  const setting = controls.features?.[feature];
  const enabled = setting?.value ?? setting;
  return globalEnabled !== false && enabled !== false;
}
