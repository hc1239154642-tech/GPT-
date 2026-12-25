import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const PROVIDER_FIELDS = new Set(["name", "base_url", "env_key", "wire_api", "usage_url"]);

function stripTomlComment(line) {
  let quote = null;
  let escaped = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (escaped) { escaped = false; continue; }
    if (quote === '"' && char === "\\") { escaped = true; continue; }
    if ((char === '"' || char === "'") && (!quote || quote === char)) { quote = quote ? null : char; continue; }
    if (char === "#" && !quote) return line.slice(0, index);
  }
  return line;
}

function parseTomlString(value) {
  const trimmed = value.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try { return JSON.parse(trimmed); } catch { return null; }
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'")) return trimmed.slice(1, -1);
  return null;
}

export function parseCodexProviderConfig(text) {
  if (typeof text !== "string") throw new TypeError("Codex config text must be a string");
  const root = {};
  const providers = new Map();
  let section = "root";
  for (const rawLine of text.split(/\r?\n/)) {
    const line = stripTomlComment(rawLine).trim();
    if (!line) continue;
    const sectionMatch = line.match(/^\[\s*model_providers\.(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_-]+))\s*\]$/);
    if (sectionMatch) {
      section = `provider:${sectionMatch[1] || sectionMatch[2] || sectionMatch[3]}`;
      if (!providers.has(section.slice("provider:".length))) providers.set(section.slice("provider:".length), {});
      continue;
    }
    if (line.startsWith("[")) { section = "other"; continue; }
    const assignment = line.match(/^([A-Za-z0-9_-]+)\s*=\s*(.+)$/);
    if (!assignment) continue;
    const [, key, rawValue] = assignment;
    const value = parseTomlString(rawValue);
    if (value === null) continue;
    if (section === "root" && ["model_provider", "model", "openai_base_url"].includes(key)) root[key] = value;
    else if (section.startsWith("provider:") && PROVIDER_FIELDS.has(key)) {
      providers.get(section.slice("provider:".length))[key] = value;
    }
  }
  return { root, providers };
}

function safeBaseUrl(raw) {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const url = new URL(raw);
    if (!(["https:", "http:"].includes(url.protocol))) return null;
    return `${url.origin}${url.pathname.replace(/\/$/, "")}`;
  } catch { return null; }
}

/** Read provider metadata only. Never read, return, or log credential values. */
export async function readCodexProviderConfig({
  env = process.env,
  homeDir = os.homedir(),
  readFileImpl = readFile
} = {}) {
  const codexHome = typeof env.CODEX_HOME === "string" && env.CODEX_HOME.trim() ? env.CODEX_HOME.trim() : null;
  const configPath = path.join(codexHome || path.join(homeDir, ".codex"), "config.toml");
  let contents;
  try { contents = await readFileImpl(configPath, "utf8"); }
  catch (error) {
    return {
      status: "unavailable", source: "codex-config", configLocation: codexHome ? "CODEX_HOME/config.toml" : "~/.codex/config.toml",
      providerId: null, providerName: null, model: null, baseUrl: null, wireApi: null,
      envKeyName: null, envKeyPresent: null, usageUrlConfigured: false,
      errorCode: error?.code === "ENOENT" ? "CONFIG_NOT_FOUND" : "CONFIG_UNREADABLE"
    };
  }
  try {
    const parsed = parseCodexProviderConfig(contents);
    const providerId = parsed.root.model_provider || "openai";
    const provider = parsed.providers.get(providerId) || {};
    const envKeyName = provider.env_key || (providerId === "openai" ? "OPENAI_API_KEY" : null);
    const envKeyPresent = envKeyName ? typeof env[envKeyName] === "string" && env[envKeyName].length > 0 : null;
    const rawBaseUrl = provider.base_url || (providerId === "openai" ? parsed.root.openai_base_url || env.OPENAI_BASE_URL : null) || null;
    const baseUrl = safeBaseUrl(rawBaseUrl);
    const wireApi = provider.wire_api || "responses";
    const status = wireApi === "responses" ? "configured" : "unsupported-wire-api";
    return {
      status, source: "codex-config", configLocation: codexHome ? "CODEX_HOME/config.toml" : "~/.codex/config.toml",
      providerId, providerName: provider.name || providerId, model: parsed.root.model || null,
      baseUrl, baseUrlSource: provider.base_url || parsed.root.openai_base_url ? "config.toml" : env.OPENAI_BASE_URL ? "OPENAI_BASE_URL" : null,
      wireApi, envKeyName, envKeyPresent,
      authStatus: envKeyPresent === true ? "environment-key-present" : envKeyName ? "environment-key-not-present" : "credential-source-unconfirmed",
      profileContext: "Codex CLI default profile; assistant does not pass --profile",
      usageUrlConfigured: typeof provider.usage_url === "string" && provider.usage_url.length > 0,
      protocolNote: wireApi === "responses" ? "Codex 当前配置协议为 Responses；仍需验证中转站实际端点和工具/流式能力。" : "当前 Codex 不支持该 wire_api 配置。",
      profileWarning: "若 Codex 桌面端使用了非默认 Profile，需确认其设置已写入此 CODEX_HOME/config.toml；助手启动 App Server 时不会传递桌面端当前 Profile。"
    };
  } catch {
    return {
      status: "unavailable", source: "codex-config", configLocation: codexHome ? "CODEX_HOME/config.toml" : "~/.codex/config.toml",
      providerId: null, providerName: null, model: null, baseUrl: null, wireApi: null,
      envKeyName: null, envKeyPresent: null, usageUrlConfigured: false, errorCode: "CONFIG_PARSE_ERROR"
    };
  }
}
