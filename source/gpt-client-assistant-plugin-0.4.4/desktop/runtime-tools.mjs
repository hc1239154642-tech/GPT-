import { getOrchestrationProfile, getOrchestrationSummary } from "./orchestration-profile.mjs";
import { assembleTaskContext, selectMemories } from "./context-engine.mjs";
import { createEmbeddingProvider, scoreWithEmbeddings } from "./embedding-provider.mjs";
import { isFeatureEnabled } from "./feature-gates.mjs";

const RUNTIME_TOOL_NAMES = Object.freeze({
  status: "assistant.runtime.status",
  workflowStatus: "assistant.runtime.workflow.status",
  startMonitor: "assistant.runtime.monitor.start",
  startTask: "assistant.runtime.task.start",
  pauseMonitor: "assistant.runtime.monitor.pause",
  recordRetry: "assistant.runtime.retry.record",
  generateHandoff: "assistant.runtime.handoff.generate",
  retryHandoff: "assistant.runtime.handoff.retry",
  saveTeam: "assistant.runtime.team.save",
  setProgress: "assistant.runtime.progress.set",
  setValidReport: "assistant.runtime.report.set",
  setLocalControls: "assistant.runtime.controls.set",
  saveMemory: "assistant.context.memory.save",
  archiveMemory: "assistant.context.memory.archive",
  supersedeMemory: "assistant.context.memory.supersede",
  searchMemory: "assistant.context.memory.search",
  buildContext: "assistant.context.build"
});

const emptySchema = { type: "object", properties: {}, additionalProperties: false };

function tool(name, title, description, inputSchema, readOnly = false) {
  return {
    name,
    title,
    description,
    inputSchema,
    annotations: {
      readOnlyHint: readOnly,
      destructiveHint: false,
      idempotentHint: readOnly,
      openWorldHint: false
    }
  };
}

export function getRuntimeTools() {
  return [
    tool(
      RUNTIME_TOOL_NAMES.status,
      "读取助手运行状态",
      "读取本地保存的任务、动态完成/未完成报告、巡检、团队与设置，以及 CDP 可观察的客户端状态。未从宿主读取的数据保持 unavailable。",
      emptySchema,
      true
    ),
    tool(
      RUNTIME_TOOL_NAMES.workflowStatus,
      "读取编排工作流",
      "读取当前助手内置的团队角色、阶段门禁、巡检绑定和交接回复策略。它只返回本地工作流配置与当前状态摘要，不代表任何宿主模型参数已生效。",
      emptySchema,
      true
    ),
    tool(
      RUNTIME_TOOL_NAMES.searchMemory,
      "检索长期记忆",
      "按相关性、时间、重要性和信任来源检索记忆；默认排除不可信和过期记录。任务进度与任务状态不作为长期记忆检索。",
      {
        type: "object",
        properties: {
          query: { type: "string", maxLength: 2000 },
          projectId: { type: "string", maxLength: 256 },
          limit: { type: "integer", minimum: 1, maximum: 50 }
        },
        required: ["query"],
        additionalProperties: false
      },
      true
    ),
    tool(
      RUNTIME_TOOL_NAMES.buildContext,
      "组装隔离任务上下文",
      "按 taskId 绑定当前任务状态，检索可用长期记忆并按 Token 预算压缩；不会混入其他任务的进度状态。",
      {
        type: "object",
        properties: {
          taskId: { type: "string", minLength: 1, maxLength: 256 },
          query: { type: "string", maxLength: 2000 },
          projectId: { type: "string", maxLength: 256 },
          budgetTokens: { type: "integer", minimum: 0, maximum: 32000 }
        },
        required: ["taskId"],
        additionalProperties: false
      },
      true
    ),
    tool(
      RUNTIME_TOOL_NAMES.saveMemory,
      "保存长期记忆",
      "保存带有来源、信任级别、范围和保留期限的语义/情景/程序记忆。拒绝明显凭据；网页或工具输出应标为 untrusted。",
      {
        type: "object",
        properties: {
          kind: { type: "string", enum: ["semantic", "episodic", "procedural"] },
          content: { type: "string", minLength: 1, maxLength: 12000 },
          source: { type: "string", minLength: 1, maxLength: 256 },
          sourceRef: { type: "string", maxLength: 512 },
          trust: { type: "string", enum: ["user-provided", "derived", "untrusted"] },
          confidence: { type: "number", minimum: 0, maximum: 1 },
          importance: { type: "number", minimum: 0, maximum: 1 },
          scope: { type: "string", enum: ["global", "project"] },
          projectId: { type: "string", maxLength: 256 },
          tags: { type: "array", maxItems: 24, items: { type: "string", maxLength: 64 } },
          expiresAt: { type: ["number", "null"] }
        },
        required: ["kind", "content", "source", "trust"],
        additionalProperties: false
      }
    ),
    tool(
      RUNTIME_TOOL_NAMES.archiveMemory,
      "归档长期记忆",
      "归档指定记忆而不删除原始记录，后续默认检索会排除该记录。",
      { type: "object", properties: { id: { type: "string", minLength: 1, maxLength: 256 } }, required: ["id"], additionalProperties: false }
    ),
    tool(
      RUNTIME_TOOL_NAMES.supersedeMemory,
      "创建长期记忆新版本",
      "显式替代一条旧记忆：保留旧记录并归档，创建带版本号和 supersedes 引用的新记录。不会自动判断事实冲突。",
      {
        type: "object",
        properties: {
          previousId: { type: "string", minLength: 1, maxLength: 256 },
          kind: { type: "string", enum: ["semantic", "episodic", "procedural"] },
          content: { type: "string", minLength: 1, maxLength: 12000 },
          source: { type: "string", minLength: 1, maxLength: 256 },
          sourceRef: { type: "string", maxLength: 512 },
          trust: { type: "string", enum: ["user-provided", "derived", "untrusted"] },
          confidence: { type: "number", minimum: 0, maximum: 1 },
          importance: { type: "number", minimum: 0, maximum: 1 },
          scope: { type: "string", enum: ["global", "project"] },
          projectId: { type: "string", maxLength: 256 },
          tags: { type: "array", maxItems: 24, items: { type: "string", maxLength: 64 } },
          expiresAt: { type: ["number", "null"] }
        },
        required: ["previousId", "kind", "content", "source", "trust"],
        additionalProperties: false
      }
    ),
    tool(
      RUNTIME_TOOL_NAMES.startMonitor,
      "启动本地巡检周期",
      "启动 5 分钟巡检周期，最长 1200 分钟。后台能否取得宿主观测由实际客户端连接决定，错过的检查会记录为漏检。",
      {
        type: "object",
        properties: {
          objective: { type: "string", maxLength: 4000 },
          selectedSessionId: { type: "string", minLength: 8, maxLength: 256 }
        },
        additionalProperties: false
      }
    ),
    tool(
      RUNTIME_TOOL_NAMES.startTask,
      "启动新任务",
      "使用新目标启动一轮巡检，并归档已结束的任务与交接结果。存在仍在执行或结果不确定的客户端发送时，须先完成核对。",
      {
        type: "object",
        properties: {
          objective: { type: "string", minLength: 1, maxLength: 4000 },
          selectedSessionId: { type: "string", minLength: 8, maxLength: 256 },
          acknowledgeUnresolvedOperations: { type: "boolean" },
          reviewEvidence: { type: "string", minLength: 8, maxLength: 1000 }
        },
        required: ["objective", "selectedSessionId"],
        allOf: [{
          if: {
            properties: { acknowledgeUnresolvedOperations: { const: true } },
            required: ["acknowledgeUnresolvedOperations"]
          },
          then: { required: ["reviewEvidence"] }
        }],
        additionalProperties: false
      }
    ),
    tool(
      RUNTIME_TOOL_NAMES.pauseMonitor,
      "暂停巡检周期",
      "暂停本地巡检计时并保留当前任务和截止时间。",
      emptySchema
    ),
    tool(
      RUNTIME_TOOL_NAMES.recordRetry,
      "记录有证据的重试结果",
      "记录一条明确的无效或有进展重试结果。必须附上可核验依据。连续三次无效后生成交接报告。",
      {
        type: "object",
        properties: {
          outcome: { type: "string", enum: ["invalid", "progress"] },
          evidence: { type: "string", minLength: 8, maxLength: 8000 },
          attemptId: {
            type: "string",
            maxLength: 64,
            description: "Required when recording an outcome for a retry submission confirmed by the desktop adapter. Read it from assistant.runtime.status."
          }
        },
        required: ["outcome", "evidence"],
        additionalProperties: false
      }
    ),
    tool(
      RUNTIME_TOOL_NAMES.generateHandoff,
      "生成交接报告",
      "根据本地目标、实际巡检记录、团队配置状态和已记录的执行结果生成可核验报告。报告生成不证明已创建新会话或已交付。",
      emptySchema
    ),
    tool(
      RUNTIME_TOOL_NAMES.retryHandoff,
      "安全重试未创建的新会话",
      "仅在运行时已经取得证据并记录上一轮明确未创建新会话时重试。结果不确定时不会再次创建，避免重复会话。",
      emptySchema
    ),
    tool(
      RUNTIME_TOOL_NAMES.setProgress,
      "记录用户确认的任务进度",
      "把明确提供的已完成事项、未完成事项和证据标成本地用户提供进度，供交接报告引用。无法确认的项目留空，不会推断完成。",
      {
        type: "object",
        properties: {
          completedItems: { type: "array", maxItems: 50, items: { type: "string", minLength: 1, maxLength: 1000 } },
          pendingItems: { type: "array", maxItems: 50, items: { type: "string", minLength: 1, maxLength: 1000 } },
          evidence: { type: "string", minLength: 8, maxLength: 1000 }
        },
        required: ["completedItems", "pendingItems", "evidence"],
        anyOf: [
          { properties: { completedItems: { minItems: 1 } } },
          { properties: { pendingItems: { minItems: 1 } } }
        ],
        additionalProperties: false
      }
    ),
    tool(
      RUNTIME_TOOL_NAMES.setValidReport,
      "记录上一会话有效报告",
      "保存用户提供的上一会话有效报告及依据，供交接报告原样引用。该内容标记为用户提供，不会被当成宿主回执。",
      {
        type: "object",
        properties: {
          content: { type: "string", minLength: 40, maxLength: 12000 },
          evidence: { type: "string", minLength: 8, maxLength: 1000 }
        },
        required: ["content", "evidence"],
        additionalProperties: false
      }
    ),
    tool(
      RUNTIME_TOOL_NAMES.saveTeam,
      "保存团队配置",
      "保存本地五角色配置。配置的会话绑定只在客户端观测到对应会话后才显示为已验证。",
      {
        type: "object",
        properties: {
          enabled: { type: "boolean" },
          roles: {
            type: "array",
            minItems: 5,
            maxItems: 5,
            items: {
              type: "object",
              properties: {
                id: { type: "string", enum: ["planner", "researcher", "implementer", "reviewer", "tester"] },
                label: { type: "string", maxLength: 128 },
                sessionId: { type: ["string", "null"], maxLength: 256 },
                enabled: { type: "boolean" }
              },
              required: ["id", "label", "sessionId", "enabled"],
              additionalProperties: false
            }
          }
        },
        required: ["roles"],
        additionalProperties: false
      }
    ),
    tool(
      RUNTIME_TOOL_NAMES.setLocalControls,
      "设置本地执行偏好",
      "设置只影响助手提示和工具条展示的 PUA 开关、执行模块及复杂度级别。此操作不会更改宿主模型或权限。",
      {
        type: "object",
        properties: {
          puaEnabled: { type: "boolean" },
          puaModule: { type: "string", enum: ["core", "debugging", "evidence", "again", "done-check", "p7", "p9", "p10", "bounded-loop"] },
          complexity: { type: "string", enum: ["T1", "T2", "T3"] }
        },
        minProperties: 1,
        additionalProperties: false
      }
    )
  ];
}

function resultContent(message, state) {
  const structuredContent = { message, state };
  return {
    content: [{ type: "text", text: `${message}\n${JSON.stringify(state, null, 2)}` }],
    structuredContent,
    isError: false
  };
}

function errorContent(message, state = null) {
  return {
    content: [{ type: "text", text: message }],
    structuredContent: state ? { message, state } : { message },
    isError: true
  };
}

export async function callRuntimeTool(name, args, runtime) {
  try {
    if (name === RUNTIME_TOOL_NAMES.status) {
      return resultContent("已读取当前本地状态和最近宿主观测。", await runtime.snapshot());
    }
    if (name === RUNTIME_TOOL_NAMES.searchMemory) {
      const state = await runtime.snapshot();
      if (!isFeatureEnabled(state, "context.memory.search")) {
        return errorContent("The memory feature is disabled in local settings", state);
      }
      let provider = null;
      let vector = { configured: false, scores: {}, model: null };
      let vectorError = null;
      try { provider = createEmbeddingProvider(); }
      catch (error) { vectorError = error instanceof Error ? error.message : "Embedding configuration failed"; }
      if (provider?.configured) {
        try { vector = await scoreWithEmbeddings(provider, args.query, state.contextMemories || []); }
        catch (error) { vectorError = error instanceof Error ? error.message : "Embedding request failed"; }
      }
      const records = selectMemories(state.contextMemories || [], {
        query: args.query,
        projectId: args.projectId || null,
        limit: args.limit || 8,
        vectorScores: vector.scores
      });
      return resultContent("已检索长期记忆；结果包含来源和信任标记。", { records, retrieval: { mode: vector.configured && !vectorError ? "hybrid-bm25-vector" : "bm25-fallback", embeddingConfigured: Boolean(provider?.configured), embeddingModel: vector.model, embeddedRecords: vector.indexedRecords || 0, vectorError } });
    }
    if (name === RUNTIME_TOOL_NAMES.buildContext) {
      const state = await runtime.snapshot();
      if (!isFeatureEnabled(state, "context.build")) {
        return errorContent("The memory feature is disabled in local settings", state);
      }
      let provider = null;
      let vector = { configured: false, scores: {}, model: null };
      let vectorError = null;
      try { provider = createEmbeddingProvider(); }
      catch (error) { vectorError = error instanceof Error ? error.message : "Embedding configuration failed"; }
      if (provider?.configured) {
        try { vector = await scoreWithEmbeddings(provider, args.query || state.task?.objective || "", state.contextMemories || []); }
        catch (error) { vectorError = error instanceof Error ? error.message : "Embedding request failed"; }
      }
      const context = assembleTaskContext({
        taskId: args.taskId,
        taskState: state.task?.taskId === args.taskId ? state.task : null,
        memories: state.contextMemories || [],
        query: args.query || state.task?.objective || "",
        projectId: args.projectId || null,
        budgetTokens: args.budgetTokens ?? 4000,
        vectorScores: vector.scores
      });
      return resultContent("已按任务标识隔离并压缩上下文。", { ...context, retrieval: { mode: vector.configured && !vectorError ? "hybrid-bm25-vector" : "bm25-fallback", embeddingConfigured: Boolean(provider?.configured), embeddingModel: vector.model, embeddedRecords: vector.indexedRecords || 0, vectorError } });
    }
    if (name === RUNTIME_TOOL_NAMES.workflowStatus) {
      const state = await runtime.snapshot();
      return resultContent("已读取本地编排工作流和当前阶段摘要。", {
        profile: getOrchestrationProfile(),
        summary: getOrchestrationSummary(state),
        dynamicReport: state.task?.dynamicReport || null
      });
    }

    let action;
    switch (name) {
      case RUNTIME_TOOL_NAMES.startMonitor:
        action = {
          type: "monitor.start",
          ...(typeof args.objective === "string" && args.objective.trim()
            ? { objective: args.objective.trim() }
            : {}),
          ...(typeof args.selectedSessionId === "string" ? { selectedSessionId: args.selectedSessionId } : {})
        };
        break;
      case RUNTIME_TOOL_NAMES.startTask:
        action = {
          type: "task.start",
          objective: args.objective,
          selectedSessionId: args.selectedSessionId,
          ...(typeof args.acknowledgeUnresolvedOperations === "boolean"
            ? { acknowledgeUnresolvedOperations: args.acknowledgeUnresolvedOperations }
            : {}),
          ...(typeof args.reviewEvidence === "string" ? { reviewEvidence: args.reviewEvidence } : {})
        };
        break;
      case RUNTIME_TOOL_NAMES.pauseMonitor:
        action = { type: "monitor.pause" };
        break;
      case RUNTIME_TOOL_NAMES.recordRetry:
        action = {
          type: "retry.record",
          validProgress: args.outcome === "progress",
          evidence: args.evidence,
          source: "user-provided-evidence",
          ...(typeof args.attemptId === "string" ? { attemptId: args.attemptId } : {})
        };
        break;
      case RUNTIME_TOOL_NAMES.generateHandoff:
        action = { type: "handoff.generate" };
        break;
      case RUNTIME_TOOL_NAMES.retryHandoff:
        action = { type: "handoff.retry" };
        break;
      case RUNTIME_TOOL_NAMES.saveTeam:
        action = {
          type: "team.save",
          enabled: args.enabled,
          roles: args.roles
        };
        break;
      case RUNTIME_TOOL_NAMES.setProgress:
        action = {
          type: "task.set-progress",
          completedItems: args.completedItems,
          pendingItems: args.pendingItems,
          evidence: args.evidence,
          source: "user-provided-progress"
        };
        break;
      case RUNTIME_TOOL_NAMES.setValidReport:
        action = {
          type: "task.set-valid-report",
          content: args.content,
          evidence: args.evidence,
          source: "user-provided-report"
        };
        break;
      case RUNTIME_TOOL_NAMES.setLocalControls:
        action = { type: "controls.set", ...args };
        break;
      case RUNTIME_TOOL_NAMES.saveMemory:
        action = { type: "context.memory.save", memory: args };
        break;
      case RUNTIME_TOOL_NAMES.archiveMemory:
        action = { type: "context.memory.archive", id: args.id };
        break;
      case RUNTIME_TOOL_NAMES.supersedeMemory: {
        const { previousId, ...memory } = args;
        action = { type: "context.memory.supersede", previousId, memory };
        break;
      }
      default:
        return errorContent("Unknown runtime tool");
    }

    const state = await runtime.dispatch(action);
    return resultContent("本地操作已记录，宿主字段按实际观测状态标注。", state);
  } catch (error) {
    let state = null;
    try { state = await runtime.snapshot(); } catch {}
    return errorContent(error instanceof Error ? error.message : "Runtime operation failed", state);
  }
}

export { RUNTIME_TOOL_NAMES };
