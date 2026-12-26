const ROLE_PROMPTS = Object.freeze({
  planner: {
    label: "规划",
    responsibility: "把共享目标拆解为可并行推进的工作项，说明依赖关系、优先级和验收条件。识别需要其它角色补充的输入。",
    artifact: "planner.md",
    deliverables: ["分阶段实施计划", "工作项与依赖清单", "可核验的验收标准", "需要其它角色协作的事项"]
  },
  researcher: {
    label: "研究",
    responsibility: "围绕共享目标和资料开展核查，区分来源事实、推断与缺口。优先使用可追溯的原始资料，并把结论交给规划和实施角色。",
    artifact: "researcher.md",
    deliverables: ["来源与证据清单", "关键事实和结论", "未解决的问题与资料缺口", "可供实施采用的参数或约束"]
  },
  implementer: {
    label: "实施",
    responsibility: "根据共享目标、资料和当前动态报告完成分配的实现工作。遵守既有项目结构，记录变更位置、使用方式和尚未完成项。",
    artifact: "implementer.md",
    deliverables: ["已完成的实现或文件变更", "变更文件路径", "运行或使用说明", "未完成事项及原因"]
  },
  reviewer: {
    label: "复审",
    responsibility: "独立检查共享目标、资料和实施结果，核对正确性、边界条件、来源依据和回归风险。优先报告能定位的问题及其影响。",
    artifact: "reviewer.md",
    deliverables: ["按严重程度排序的发现", "问题对应的文件或位置", "通过的检查项", "尚需修正或人工核实的事项"]
  },
  tester: {
    label: "测试",
    responsibility: "依据共享目标和验收条件验证现有实现，运行相关测试并检查关键输入和失败路径。报告实际执行结果，不把计划中的测试写成已通过。",
    artifact: "tester.md",
    deliverables: ["执行的测试命令或步骤", "通过、失败或未运行的测试结果", "复现步骤和失败证据", "建议补充的回归覆盖"]
  }
});

function normalizeText(value, fallback) {
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

function normalizeMaterials(value) {
  if (Array.isArray(value)) {
    return value.map((item) => normalizeText(item, "")).filter(Boolean);
  }
  const text = normalizeText(value, "");
  return text ? text.split(/\r?\n/).map((item) => item.trim()).filter(Boolean) : [];
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stableValue(value[key])]));
}

function formatDynamicReport(report) {
  if (typeof report === "string") return normalizeText(report, "不可读取");
  if (!report || typeof report !== "object") return "不可读取";
  return JSON.stringify(stableValue(report), null, 2);
}

function normalizeBatchId(value, dynamicReport) {
  const candidate = typeof value === "string" && value.trim()
    ? value.trim()
    : typeof dynamicReport?.taskId === "string" ? dynamicReport.taskId.trim() : "";
  return /^[a-z\d_-]{8,}$/i.test(candidate) ? candidate : "batch-id-unavailable";
}

function joinOutputPath(outputDirectory, batchId, fileName) {
  const directory = normalizeText(outputDirectory, "未提供").replace(/[\\/]+$/, "");
  return `${directory}/${batchId}/${fileName}`;
}

function sharedContext({ batchId, objective, originalSessionId, outputDirectory, materialsAndPaths, dynamicReport }) {
  const materials = normalizeMaterials(materialsAndPaths);
  const materialsText = materials.length
    ? materials.map((item) => `- ${item}`).join("\n")
    : "- 未提供";
  const normalizedBatchId = normalizeBatchId(batchId, dynamicReport);
  return {
    batchId: normalizedBatchId,
    text: [
      "## 共享任务上下文",
      `派发批次编号：${normalizedBatchId}`,
      `当前任务目标：${normalizeText(objective, "未提供")}`,
      `原会话编号：${normalizeText(originalSessionId, "不可读取")}`,
      `统一资料/文件路径：\n${materialsText}`,
      `统一输出目录：${normalizeText(outputDirectory, "未提供")}`,
      `统一动态报告路径：${joinOutputPath(outputDirectory, normalizedBatchId, "dynamic-report.md")}`,
      `当前动态报告快照：\n${formatDynamicReport(dynamicReport)}`
    ].join("\n\n")
  };
}

function roleOutputRules(roleId, outputPath) {
  const lines = [
    "## 产物所有权与协作边界",
    `本角色唯一负责的报告文件：${outputPath}`,
    "所有角色必须共享本批次的目标、来源会话、资料路径和动态报告快照。正式工作前先读取统一输出目录中已有的角色报告和文件变更，并核对其批次编号。",
    "每个角色只新建或更新自己的报告文件，不得覆盖其它角色的报告。统一动态报告由主会话统筹者维护，角色会话不得直接编辑。",
    "独立会话模式按单页 UI 能力串行提交角色任务消息，消息送达回执完成后可在各自会话中并行执行。消息送达不代表助手已启动、完成或通过检查。"
  ];

  if (roleId === "implementer") {
    lines.push("只有实施角色可以修改项目源码和实现文件。先读取已存在的规划、研究报告及用户给定项目范围；输入缺失或文件归属冲突时，停止写入并在本角色报告中记录阻断原因。分配给实施角色的源码范围之外不得修改。");
  } else {
    lines.push("本角色不得修改项目源码或实施文件，只能更新自己的角色报告。");
  }

  if (roleId === "reviewer" || roleId === "tester") {
    lines.push("如果本批次实施产物尚未出现或实施状态未核验，只能记录实施前基线复审/基线测试及未完成依赖。不得把实施前结果表述为最终复审通过或最终测试通过。");
  }

  return lines.join("\n");
}

export function buildTeamRolePrompt({
  roleId,
  batchId,
  objective,
  originalSessionId,
  outputDirectory,
  materialsAndPaths = [],
  dynamicReport = null
} = {}) {
  const role = ROLE_PROMPTS[roleId];
  if (!role) throw new TypeError(`Unknown team role: ${String(roleId)}`);
  const context = sharedContext({ batchId, objective, originalSessionId, outputDirectory, materialsAndPaths, dynamicReport });
  const outputPath = joinOutputPath(outputDirectory, context.batchId, role.artifact);
  const deliverables = role.deliverables.map((item) => `- ${item}`).join("\n");

  return `${context.text}\n\n${roleOutputRules(roleId, outputPath)}\n\n## 角色职责\n${role.label}：${role.responsibility}\n\n## 交付内容\n${deliverables}\n\n请基于以上共享上下文独立推进本角色工作，并在当前会话中返回可核验结果。没有证据的结论和未执行的检查需明确标注。`;
}

export function buildSharedSessionTeamPrompt({
  roleIds = [],
  batchId,
  objective,
  originalSessionId,
  outputDirectory,
  materialsAndPaths = [],
  dynamicReport = null
} = {}) {
  const selected = roleIds.map((roleId) => ROLE_PROMPTS[roleId]).filter(Boolean);
  if (!selected.length || selected.length !== roleIds.length) throw new TypeError("At least one supported team role is required");
  const context = sharedContext({ batchId, objective, originalSessionId, outputDirectory, materialsAndPaths, dynamicReport });
  const rolePlan = selected.map((role) => `### ${role.label}\n职责：${role.responsibility}\n交付：\n${role.deliverables.map((item) => `- ${item}`).join("\n")}`).join("\n\n");
  const roleFiles = selected.map((role) => `${role.label}：${joinOutputPath(outputDirectory, context.batchId, role.artifact)}`).join("\n");
  const sourceOwnership = selected.some((role) => role.id === "implementer")
    ? "只有实施角色可以修改项目源码和实现文件；其它角色只能维护各自报告。"
    : "本批次没有启用实施角色，所有角色只维护各自报告，不修改项目源码。";
  return `${context.text}\n\n## 同一会话中的并发子智能体协作\n如果当前宿主提供可确认的子智能体派单能力，请为每个已启用角色分别启动一个子智能体，并让无依赖角色并行工作。只有获得宿主对子智能体逐角色启动的回执后，才可报告其已启动；如果能力或回执不可用，明确报告未核验，不得把本条协作简报视为多个子智能体已运行。\n\n所有角色读取同一目标、来源会话、资料路径、输出目录和本批次动态报告快照。先核对统一目录已有内容及变更，再遵守角色文件所有权：\n${roleFiles}\n\n${sourceOwnership} 统一动态报告仅由主会话统筹者更新。发现文件冲突、缺失依赖或不同角色要修改同一文件时，暂停冲突写入并汇报，不得覆盖已验证成果。规划和研究等无依赖工作可并行。实施开始前核验可用计划和证据。复审和测试如在实施产物完成前运行，只能记录基线结果和未完成依赖，不能报告最终通过。\n\n${rolePlan}\n\n角色任务应基于当前会话共享上下文完成。返回统一进度、每角色启动/完成回执、文件路径、实际证据、冲突和待办事项。缺少宿主回执时保留不可核验状态。没有证据的结论和未执行的检查必须明确标注。`;
}
