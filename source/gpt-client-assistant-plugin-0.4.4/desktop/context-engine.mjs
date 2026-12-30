import { createHash, randomUUID } from "node:crypto";

export const CONTEXT_ENGINE_VERSION = "0.1.0";
export const MEMORY_KINDS = Object.freeze(["semantic", "episodic", "procedural"]);
export const MEMORY_TRUST = Object.freeze(["user-provided", "observed", "derived", "untrusted"]);
export const DEFAULT_RETENTION_MS = Object.freeze({
  semantic: 365 * 24 * 60 * 60 * 1000,
  episodic: 90 * 24 * 60 * 60 * 1000,
  procedural: 180 * 24 * 60 * 60 * 1000
});

const SECRET_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{16,}\b/,
  /(?:^|[^A-Za-z0-9])(?:[A-Za-z0-9_]*(?:API[_-]?KEY|ACCESS[_-]?TOKEN|REFRESH[_-]?TOKEN|PASSWORD|PASSWD|SECRET))\s*[:=]\s*[^\s,;]{8,}/i,
  /\bBearer\s+[A-Za-z0-9._~+\/-]{16,}/i,
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/
];
const WORD_PATTERN = /[\p{L}\p{N}_-]{2,}/gu;

function text(value, field, maxLength = 12_000) {
  if (typeof value !== "string") throw new TypeError(`${field} must be a string`);
  const normalized = value.trim();
  if (!normalized || normalized.length > maxLength) throw new TypeError(`${field} must contain 1-${maxLength} characters`);
  return normalized;
}

function safeTimestamp(value, fallback) {
  const number = value === undefined || value === null ? fallback : Number(value);
  if (!Number.isFinite(number) || number < 0) throw new TypeError("timestamp must be a non-negative finite number");
  return number;
}

function tokenize(value) {
  return (String(value || "").toLocaleLowerCase().match(WORD_PATTERN) || []).filter((token) => token.length > 1);
}

function stableHash(value) {
  return createHash("sha256").update(value).digest("hex");
}

export function assertNoSecrets(value) {
  const candidate = String(value || "");
  if (SECRET_PATTERNS.some((pattern) => pattern.test(candidate))) {
    throw new Error("Memory write refused: content appears to contain a credential or private key");
  }
  return candidate;
}

export function createMemoryRecord(input, { now = Date.now(), retentionMs = DEFAULT_RETENTION_MS } = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new TypeError("memory input must be an object");
  const kind = MEMORY_KINDS.includes(input.kind) ? input.kind : null;
  if (!kind) throw new TypeError(`kind must be one of: ${MEMORY_KINDS.join(", ")}`);
  const trust = input.trust === undefined ? "untrusted" : input.trust;
  if (!MEMORY_TRUST.includes(trust)) throw new TypeError(`trust must be one of: ${MEMORY_TRUST.join(", ")}`);
  const content = assertNoSecrets(text(input.content, "content"));
  const source = text(input.source || trust, "source", 256);
  const createdAt = safeTimestamp(input.createdAt, now);
  const updatedAt = safeTimestamp(input.updatedAt, createdAt);
  const configuredRetention = Number(retentionMs[kind]);
  const expiresAt = input.expiresAt === null
    ? null
    : safeTimestamp(input.expiresAt, createdAt + (Number.isFinite(configuredRetention) && configuredRetention > 0 ? configuredRetention : DEFAULT_RETENTION_MS[kind]));
  const scope = input.scope === "project" ? "project" : "global";
  const projectId = typeof input.projectId === "string" && input.projectId.trim() ? input.projectId.trim().slice(0, 256) : null;
  if (scope === "project" && !projectId) throw new TypeError("projectId is required for project-scoped memory");
  const tags = [...new Set((Array.isArray(input.tags) ? input.tags : []).map((tag) => text(String(tag), "tag", 64).toLocaleLowerCase()))].slice(0, 24);
  return {
    id: typeof input.id === "string" && input.id.trim() ? input.id.trim() : randomUUID(),
    version: Number.isInteger(input.version) && input.version > 0 ? input.version : 1,
    supersedesId: typeof input.supersedesId === "string" && input.supersedesId.trim() ? input.supersedesId.trim() : null,
    supersededBy: null,
    kind,
    content,
    contentHash: stableHash(content),
    source,
    sourceRef: typeof input.sourceRef === "string" ? input.sourceRef.slice(0, 512) : null,
    trust,
    confidence: clamp(input.confidence, 0, 1, trust === "observed" || trust === "user-provided" ? 1 : 0.5),
    importance: clamp(input.importance, 0, 1, 0.5),
    scope,
    projectId,
    tags,
    createdAt,
    updatedAt,
    expiresAt,
    status: input.status === "archived" ? "archived" : "active"
  };
}

function clamp(value, min, max, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
}

function bm25Score(queryTokens, documentTokens, averageLength) {
  if (!queryTokens.length || !documentTokens.length) return 0;
  const frequencies = new Map();
  for (const token of documentTokens) frequencies.set(token, (frequencies.get(token) || 0) + 1);
  const uniqueQuery = [...new Set(queryTokens)];
  let score = 0;
  for (const token of uniqueQuery) {
    const frequency = frequencies.get(token) || 0;
    if (!frequency) continue;
    const idf = Math.log(1 + (1 + 0.5) / (frequency + 0.5));
    const lengthNorm = frequency * 2.2 / (frequency + 1.2 * (0.25 + 0.75 * documentTokens.length / Math.max(1, averageLength)));
    score += idf * lengthNorm;
  }
  return score / Math.max(1, uniqueQuery.length);
}

export function selectMemories(memories, {
  query = "",
  now = Date.now(),
  limit = 8,
  projectId = null,
  includeUntrusted = false,
  vectorScores = null
} = {}) {
  if (!Array.isArray(memories)) throw new TypeError("memories must be an array");
  const safeLimit = Math.max(0, Math.min(50, Math.floor(Number(limit) || 0)));
  const queryTokens = tokenize(query);
  const candidates = memories.filter((item) => item && item.status !== "archived"
    && (item.expiresAt === null || item.expiresAt === undefined || Number(item.expiresAt) > now)
    && (includeUntrusted || item.trust !== "untrusted")
    && (item.scope !== "project" || (projectId && item.projectId === projectId)));
  const tokenized = candidates.map((item) => tokenize(`${item.content} ${(item.tags || []).join(" ")}`));
  const averageLength = tokenized.reduce((sum, list) => sum + list.length, 0) / Math.max(1, tokenized.length);
  const scored = candidates.map((item, index) => {
    const lexical = bm25Score(queryTokens, tokenized[index], averageLength);
    const vector = clamp(vectorScores?.[item.id], 0, 1, 0);
    const lexicalSignal = lexical / (lexical + 0.5);
    const relevance = lexicalSignal * 0.85 + vector * 0.15;
    const ageMs = Math.max(0, now - Number(item.updatedAt || item.createdAt || now));
    const recency = Math.exp(-ageMs / (30 * 24 * 60 * 60 * 1000));
    const trustWeight = item.trust === "observed" ? 1 : item.trust === "user-provided" ? 0.95 : item.trust === "derived" ? 0.65 : 0.2;
    const confidence = clamp(item.confidence, 0, 1, 0.5);
    const score = relevance * 0.5 + clamp(item.importance, 0, 1, 0.5) * 0.2 + recency * 0.1 + trustWeight * 0.1 + confidence * 0.1;
    return { item, score, relevance, lexicalScore: lexical, vectorScore: vector, recencyScore: recency };
  });
  return scored.sort((a, b) => b.score - a.score || Number(b.item.updatedAt || 0) - Number(a.item.updatedAt || 0))
    .slice(0, safeLimit);
}

export function estimateTokens(value) {
  const input = String(value || "");
  const cjk = (input.match(/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/g) || []).length;
  const other = input.length - cjk;
  return cjk + Math.ceil(other / 4);
}

function compactText(value, budgetChars) {
  const normalized = String(value || "").replace(/\s+/g, " ").trim();
  if (normalized.length <= budgetChars) return normalized;
  if (budgetChars <= 0) return "";
  const sentences = normalized.match(/[^。！？.!?]+[。！？.!?]?/g) || [normalized];
  const selected = [];
  let used = 0;
  for (const sentence of sentences) {
    const part = sentence.trim();
    if (!part) continue;
    if (used + part.length + 1 > budgetChars) continue;
    selected.push(part);
    used += part.length + 1;
  }
  if (selected.length) return selected.join(" ");
  return `${normalized.slice(0, Math.max(0, budgetChars - 1))}…`;
}

function fitTextToTokenBudget(value, budgetTokens) {
  const normalized = String(value || "").replace(/\s+/g, " ").trim();
  if (!normalized || budgetTokens <= 0) return "";
  let low = 1;
  let high = normalized.length;
  let best = "";
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const candidate = compactText(normalized, middle);
    if (estimateTokens(candidate) <= budgetTokens) {
      best = candidate;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return best;
}

export function compressContext(sections, { budgetTokens = 4_000 } = {}) {
  if (!Array.isArray(sections)) throw new TypeError("sections must be an array");
  const budget = Math.max(0, Math.floor(Number(budgetTokens) || 0));
  const ranked = sections.map((section, index) => ({
    id: String(section.id || `section-${index + 1}`),
    text: String(section.text || ""),
    priority: clamp(section.priority, 0, 1, 0.5),
    sourceRefs: Array.isArray(section.sourceRefs) ? section.sourceRefs.filter((ref) => typeof ref === "string").slice(0, 30) : [],
    originalTokens: estimateTokens(section.text || "")
  })).sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));
  let remaining = budget;
  const output = [];
  for (const section of ranked) {
    if (remaining <= 0) break;
    const content = fitTextToTokenBudget(section.text, remaining);
    if (!content) continue;
    const tokens = estimateTokens(content);
    if (tokens > remaining) continue;
    output.push({ id: section.id, text: content, sourceRefs: section.sourceRefs, originalTokens: section.originalTokens, includedTokens: tokens, compressed: tokens < section.originalTokens });
    remaining = Math.max(0, remaining - tokens);
  }
  return {
    budgetTokens: budget,
    estimatedTokens: output.reduce((sum, item) => sum + item.includedTokens, 0),
    sections: output,
    omittedSectionIds: ranked.filter((item) => !output.some((included) => included.id === item.id)).map((item) => item.id)
  };
}

export function assembleTaskContext({ taskId, taskState = null, memories = [], query = "", projectId = null, budgetTokens = 4_000, now = Date.now(), includeUntrusted = false, vectorScores = null } = {}) {
  if (typeof taskId !== "string" || !taskId.trim()) throw new TypeError("taskId is required to isolate task context");
  const selected = selectMemories(memories, { query, now, limit: 50, projectId, includeUntrusted, vectorScores });
  const sections = [];
  if (taskState && taskState.taskId === taskId) {
    sections.push({ id: "active-task", text: JSON.stringify(taskState), priority: 1, sourceRefs: [`task:${taskId}`] });
  }
  for (const record of selected) {
    sections.push({
      id: `memory:${record.item.id}`,
      text: `[${record.item.kind}; trust=${record.item.trust}; source=${record.item.source}] ${record.item.content}`,
      priority: 0.45 + record.score * 0.5,
      sourceRefs: [record.item.sourceRef || `memory:${record.item.id}`]
    });
  }
  const packed = compressContext(sections, { budgetTokens });
  return {
    taskId,
    generatedAt: now,
    isolation: { taskStateIncluded: sections.some((section) => section.id === "active-task"), foreignTaskStateIncluded: false },
    selectedMemoryIds: selected.map((item) => item.item.id),
    ...packed
  };
}


export function evaluateRetrieval(cases, retrieve, { k = 5 } = {}) {
  if (!Array.isArray(cases)) throw new TypeError("evaluation cases must be an array");
  if (typeof retrieve !== "function") throw new TypeError("retrieve must be a function");
  const cutoff = Math.max(1, Math.min(100, Math.floor(Number(k) || 1)));
  const perQuery = cases.map((item) => {
    const expected = [...new Set((item.relevantIds || []).map(String))];
    if (!expected.length) throw new TypeError("each evaluation case requires relevantIds");
    const ranked = [...new Set(retrieve(String(item.query || "")).map((entry) => String(entry?.item?.id ?? entry?.id ?? entry)))].slice(0, cutoff);
    const relevantSet = new Set(expected);
    const hits = ranked.filter((id) => relevantSet.has(id));
    const firstRank = ranked.findIndex((id) => relevantSet.has(id));
    const dcg = ranked.reduce((sum, id, index) => sum + (relevantSet.has(id) ? 1 / Math.log2(index + 2) : 0), 0);
    const idealHits = Math.min(expected.length, cutoff);
    const idcg = Array.from({ length: idealHits }, (_, index) => 1 / Math.log2(index + 2)).reduce((sum, value) => sum + value, 0);
    return {
      query: item.query,
      recallAtK: hits.length / expected.length,
      precisionAtK: hits.length / cutoff,
      reciprocalRank: firstRank < 0 ? 0 : 1 / (firstRank + 1),
      ndcgAtK: idcg > 0 ? dcg / idcg : 0,
      rankedIds: ranked,
      relevantIds: expected
    };
  });
  const average = (key) => perQuery.length
    ? perQuery.reduce((sum, item) => sum + item[key], 0) / perQuery.length
    : 0;
  return {
    queryCount: perQuery.length,
    k: cutoff,
    metrics: {
      recallAtK: average("recallAtK"),
      precisionAtK: average("precisionAtK"),
      mrr: average("reciprocalRank"),
      ndcgAtK: average("ndcgAtK")
    },
    perQuery
  };
}
