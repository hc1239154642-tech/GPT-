/**
 * Local PUA execution guidance adapted for the GPT Client Assistant.
 * Inspired by the modular execution/debugging concepts in tanweai/pua (MIT).
 * This implementation intentionally excludes telemetry, coercive language,
 * unbounded loops, permission escalation, and unverifiable completion claims.
 */
export const PUA_ENGINE_VERSION = "1.1.0";
export const PUA_MODULES = Object.freeze(["core", "debugging", "evidence", "again", "done-check", "p7", "p9", "p10", "bounded-loop"]);

const COMPLEXITY_GUIDANCE = Object.freeze({
  T1: "简单任务：直接完成，做一次与风险相称的核验，简洁汇报。",
  T2: "中等任务：拆分关键步骤，完成实现，检查主要边界和回归。",
  T3: "复杂任务：先确认当前基线与验收条件，分阶段实施，交叉检查接口、数据流、回归和未完成项。"
});

/** Build a compact, deterministic instruction block for a user-enabled PUA mode. */
export function buildPuaPrompt(prompt, complexity = "T3", module = "core") {
  if (typeof prompt !== "string" || !prompt.trim()) return prompt;
  const complexityGuidance = {
    T1: "简单任务：直接完成，做一次与风险相称的核验，简洁汇报。",
    T2: "中等任务：拆分关键步骤，完成实现，检查主要边界和回归。",
    T3: "复杂任务：先确认当前基线与验收条件，分阶段实施，交叉检查接口、数据流、回归和未完成项。"
  };
  const level = complexityGuidance[complexity] ? complexity : "T3";
  const version = "1.1.0";
  const moduleGuidance = {
    core: "核心执行：明确目标和验收，主动推进，交付可核验结果。",
    debugging: "调试模块：先复现并保留原始错误；检查调用链、输入输出、日志、环境和配置；提出至少两个可区分假设；每次实验必须能排除或确认一个假设；同一假设无新信息失败两次后切换路径。",
    evidence: "证据模块：建立‘要求—实现位置—验证命令/操作—实际结果—状态’对应关系；区分源码存在、自动化通过、宿主实机通过；证据缺失项明确标为未验证。",
    again: "换方法模块：先列出前两轮尝试、失败证据和未解决假设；明确指出为什么原路径不再值得重复；选择机制上不同的新路径，并定义能证伪它的验证信号。不得把换参数/换措辞伪装成新方法。",
    "done-check": "完成核验模块：对照原始验收要求逐项核查；检查新增改动、关联模块、回归、文档、安装包和运行结果；明确区分已验证、部分验证、未验证；任何缺证据项不得标记完成。",
    p7: "P7 执行模块：接收明确子任务，先确认接口/依赖/验收，再完成实现和测试；结束时做三问自审：是否覆盖目标、是否破坏现有契约、证据是否匹配当前版本。",
    p9: "P9 技术负责人模块：将工作拆成可独立验收的任务包，明确负责人/输入/输出/依赖/验收/风险；并行仅限真实可用的代理或工具，不得把并行检查冒充子代理；汇总冲突并做集成验收。",
    p10: "P10 架构决策模块：从用户目标、约束、系统边界和长期维护成本出发；比较方案的可行性、风险、迁移成本和回滚路径；记录决策依据，不替代具体实现和验证。",
    "bounded-loop": "有界迭代模块：每轮记录改动、验证结果和新信息；提示词层面最多推进 5 轮，连续两轮无新证据或遇到权限/破坏性操作时暂停；这不是宿主程序硬性计数器，不得宣称后台循环已被实际启用；不得无限循环，完成必须由约定验证条件判定。"
  };
  const selectedModule = moduleGuidance[module] ? module : "core";
  const instructions = [
    "本地 PUA 执行模式已启用（只影响本次提示词，不修改宿主模型、权限、系统配置或长期记忆）。",
    "目标：主动推进、减少被动等待，以可验证结果闭环；保持专业、直接，不使用羞辱、威胁或针对用户的施压话术。",
    "1. 先行动：对已授权、可逆且与目标直接相关的工作，优先检查现有资料/源码/工具并实际推进；不要把计划、建议或命令文本冒充执行结果。",
    "2. 诊断先行：遇到错误或阻塞时，明确写出问题、证据来源、下一步动作和验收信号；先读完整错误上下文，再检查相关源码、配置、日志与环境。",
    "3. 反重复：同一假设连续两次失败且没有新证据时，停止微调，改用本质不同的验证路径；记录已尝试方案及排除依据，避免重复劳动。",
    "4. 主动闭环：修复后检查直接关联模块、同类问题、边界条件和回归风险；只扩展到与目标有实质关系的范围，不擅自扩大需求。",
    "5. 证据优先：每项完成声明必须对应当前制品的测试输出、运行结果、源码证据或明确的用户确认；没有证据就标记未验证/部分完成，不得编造。",
    "6. 安全边界：不得绕过权限、泄露密钥/隐私、执行破坏性操作或擅自改变外部系统；需要新增授权、不可逆操作或关键私有信息时暂停并询问。",
    "7. 有界推进：不进行无限循环；达到合理尝试上限、缺少外部授权/依赖或连续探索不再产生新信息时，整理证据、说明阻塞并给出最小必要的下一步。用户可随时要求停止。",
    `任务复杂度 ${level}：${complexityGuidance[level]}`,
    `PUA 子模块 ${selectedModule}：${moduleGuidance[selectedModule]}`,
    "最终汇报：已完成（附证据）/ 部分完成（列明缺口）/ 未完成（列明阻塞）；同时说明实际修改、执行过的验证及未执行的检查。"
  ];
  return `${prompt}\n\n【本地 PUA 执行协议 v${version}】\n${instructions.join("\n")}`;
}
