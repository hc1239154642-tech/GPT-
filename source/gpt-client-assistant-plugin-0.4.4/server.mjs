import { createInterface } from "node:readline";
import { AssistantRuntime } from "./desktop/runtime.mjs";
import { callRuntimeTool, getRuntimeTools } from "./desktop/runtime-tools.mjs";

const SERVER_NAME = "gpt-client-assistant";
const SERVER_VERSION = "0.4.4";
const SEARCH_TOOL = "assistant.mentions.search";
const runtime = new AssistantRuntime();
await runtime.initialize();

const mentionItems = [
  {
    uri: "gpt-client-assistant://actions/monitor",
    name: "session-monitor",
    title: "巡检当前会话",
    description: "调用 $gpt-client-assistant 每 5 分钟检查一次，最长 1200 分钟。记录真实检查结果和漏检。只在宿主明确标记任务完成后停止。"
  },
  {
    uri: "gpt-client-assistant://actions/handoff",
    name: "handoff-valid-report",
    title: "失败后交接有效报告",
    description: "调用 $gpt-client-assistant。连续 3 次重试无效后，把最近一份可核验的有效报告交给新会话继续执行。没有有效报告时不要编造或提交空报告。"
  },
  {
    uri: "gpt-client-assistant://actions/status",
    name: "verify-live-status",
    title: "核验宿主实时状态",
    description: "调用 $gpt-client-assistant。只报告 Codex 宿主接口实际返回的会话状态和实时指标。不可用的数据标记为未接入，不填入样例值。"
  },
  {
    uri: "gpt-client-assistant://actions/team",
    name: "review-team-sessions",
    title: "检查团队会话配置",
    description: "调用 $gpt-client-assistant 检查五条团队会话配置。只报告宿主能验证的 ID、连接状态和协作状态，不把本地保存的 ID 当成已连接会话。"
  },
  {
    uri: "gpt-client-assistant://actions/model-controls",
    name: "check-model-controls",
    title: "核验模型参数和权限",
    description: "调用 $gpt-client-assistant 检查当前宿主是否提供模型参数和权限控制。只有修改后从宿主读回确认，才报告设置已生效。"
  }
];

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });

function writeMessage(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function sendResult(id, result) {
  writeMessage({ jsonrpc: "2.0", id, result });
}

function sendError(id, code, message) {
  writeMessage({ jsonrpc: "2.0", id, error: { code, message } });
}

function getMentionItems(query) {
  const normalizedQuery = typeof query === "string" ? query.trim().toLocaleLowerCase("zh-CN") : "";
  const searchableText = (item) => `${item.title} ${item.name} ${item.description}`.toLocaleLowerCase("zh-CN");
  const matches = normalizedQuery
    ? mentionItems.filter((item) => searchableText(item).includes(normalizedQuery))
    : mentionItems;

  return matches.map((item) => ({
    type: "resource_link",
    ...item,
    mimeType: "text/plain"
  }));
}

function getTools() {
  return [
    {
      name: SEARCH_TOOL,
      title: "搜索 GPT 客户端助手操作",
      description: "为 Codex composer 的 @ 提及选择器查找巡检、交接和状态核验操作。",
      inputSchema: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "用户在 composer 的 @ 提及选择器中输入的搜索文字。"
          }
        },
        required: ["query"]
      },
      outputSchema: {
        type: "object",
        properties: {
          items: {
            type: "array",
            items: { type: "object" }
          }
        },
        required: ["items"]
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false
      }
    }
  ].concat(getRuntimeTools());
}

function getExtensions() {
  return {
    "openai/mentions": {
      searchTool: SEARCH_TOOL,
      searchHint: "会话操作"
    }
  };
}

async function handleMessage(message) {
  if (!message || message.jsonrpc !== "2.0" || typeof message.method !== "string") return;
  const { id, method, params = {} } = message;

  if (method === "notifications/initialized" || method.startsWith("notifications/")) return;
  if (method === "ping") {
    sendResult(id, {});
    return;
  }
  if (method === "initialize") {
    const requestedVersion = typeof params.protocolVersion === "string" ? params.protocolVersion : "2025-11-25";
    const protocolVersion = requestedVersion === "2026-07-28" ? requestedVersion : "2025-11-25";
    sendResult(id, {
      protocolVersion,
      serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
      capabilities: { tools: {}, extensions: getExtensions() }
    });
    return;
  }
  if (method === "server/discover") {
    sendResult(id, {
      resultType: "complete",
      supportedVersions: ["2026-07-28", "2025-11-25"],
      _meta: { "io.modelcontextprotocol/serverInfo": { name: SERVER_NAME, version: SERVER_VERSION } },
      capabilities: { tools: {}, extensions: getExtensions() }
    });
    return;
  }
  if (method === "tools/list") {
    sendResult(id, { tools: getTools() });
    return;
  }
  if (method === "tools/call") {
    if (params.name !== SEARCH_TOOL) {
      const result = await callRuntimeTool(params.name, params.arguments || {}, runtime);
      if (result.structuredContent?.message === "Unknown runtime tool") {
        sendError(id, -32602, "Unknown tool name");
      } else {
        sendResult(id, result);
      }
      return;
    }
    const query = params.arguments?.query;
    if (typeof query !== "string") {
      sendError(id, -32602, "The query argument must be a string");
      return;
    }
    const items = getMentionItems(query);
    sendResult(id, {
      content: [],
      structuredContent: { items },
      isError: false
    });
    return;
  }
  if (method === "resources/read") {
    const item = mentionItems.find((candidate) => candidate.uri === params.uri);
    if (!item) {
      sendError(id, -32602, "Unknown GPT client assistant resource");
      return;
    }
    sendResult(id, {
      contents: [{ uri: item.uri, mimeType: "text/plain", text: `${item.title}\n\n${item.description}` }]
    });
    return;
  }
  if (typeof id !== "undefined") sendError(id, -32601, "Method not found");
}

lines.on("line", (line) => {
  if (!line.trim()) return;
  try {
    void handleMessage(JSON.parse(line)).catch((error) => {
      writeMessage({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32603, message: error instanceof Error ? error.message : "Runtime request failed" }
      });
    });
  } catch (error) {
    writeMessage({
      jsonrpc: "2.0",
      id: null,
      error: { code: -32700, message: error instanceof Error ? error.message : "Invalid JSON-RPC message" }
    });
  }
});
