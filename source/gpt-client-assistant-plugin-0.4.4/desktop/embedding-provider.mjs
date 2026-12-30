import { createHash } from "node:crypto";

const SHARED_CACHES = new Map();

function normalizeEndpoint(baseUrl) {
  const parsed = new URL(baseUrl);
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new TypeError('Embedding base URL must use HTTP or HTTPS');
  if (parsed.username || parsed.password) throw new TypeError('Embedding base URL must not contain embedded credentials');
  const clean = parsed.toString().replace(/\/+$/, '');
  return clean.endsWith('/embeddings') ? clean : `${clean}/embeddings`;
}

function validateVector(vector, label) {
  if (!Array.isArray(vector) || vector.length < 8 || vector.length > 8192) throw new Error(`${label} embedding has an invalid dimension`);
  const result = vector.map(Number);
  if (result.some((value) => !Number.isFinite(value))) throw new Error(`${label} embedding contains non-finite values`);
  const norm = Math.sqrt(result.reduce((sum, value) => sum + value * value, 0));
  if (!Number.isFinite(norm) || norm === 0) throw new Error(`${label} embedding has zero magnitude`);
  return result;
}

export function cosineSimilarity(left, right) {
  if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length || !left.length) return 0;
  let dot = 0, leftNorm = 0, rightNorm = 0;
  for (let index = 0; index < left.length; index += 1) {
    const a = Number(left[index]), b = Number(right[index]);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
    dot += a * b; leftNorm += a * a; rightNorm += b * b;
  }
  if (!leftNorm || !rightNorm) return 0;
  return Math.max(0, Math.min(1, (dot / Math.sqrt(leftNorm * rightNorm) + 1) / 2));
}

export function createEmbeddingProvider({
  baseUrl = process.env.GCA_EMBEDDING_BASE_URL,
  apiKey = process.env.GCA_EMBEDDING_API_KEY,
  model = process.env.GCA_EMBEDDING_MODEL,
  fetchImpl = globalThis.fetch,
  timeoutMs = 15_000
} = {}) {
  const configured = Boolean(baseUrl && model && typeof fetchImpl === 'function');
  if (!configured) return Object.freeze({ configured: false, model: null, async embed() { throw new Error('Embedding provider is not configured; set GCA_EMBEDDING_BASE_URL and GCA_EMBEDDING_MODEL'); } });
  const endpoint = normalizeEndpoint(baseUrl);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 120_000) throw new TypeError('Embedding timeout must be between 100 and 120000 ms');
  const credentialFingerprint = createHash('sha256').update(String(apiKey || '')).digest('hex');
  const fingerprint = createHash('sha256').update(`${endpoint}\0${model}\0${credentialFingerprint}`).digest('hex').slice(0, 16);
  if (!SHARED_CACHES.has(fingerprint)) SHARED_CACHES.set(fingerprint, new Map());
  const cache = SHARED_CACHES.get(fingerprint);
  return Object.freeze({
    configured: true,
    model,
    fingerprint,
    async embed(inputs) {
      if (!Array.isArray(inputs) || inputs.length < 1 || inputs.length > 101) throw new TypeError('Embedding input batch must contain 1-101 strings');
      const normalized = inputs.map((value) => {
        if (typeof value !== 'string' || !value.trim() || value.length > 12_000) throw new TypeError('Embedding inputs must be non-empty strings up to 12000 characters');
        return value.trim();
      });
      const keys = normalized.map((value) => createHash('sha256').update(value).digest('hex'));
      const missing = [...new Set(keys.filter((key) => !cache.has(key)))];
      if (missing.length) {
        const byKey = new Map(keys.map((key, index) => [key, normalized[index]]));
        const texts = missing.map((key) => byKey.get(key));
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        let response;
        try {
          response = await fetchImpl(endpoint, {
            method: 'POST',
            headers: { 'content-type': 'application/json', ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) },
            body: JSON.stringify({ model, input: texts, encoding_format: 'float' }),
            signal: controller.signal
          });
        } finally { clearTimeout(timer); }
        if (!response?.ok) throw new Error(`Embedding provider returned HTTP ${response?.status ?? 'unknown'}`);
        const payload = await response.json();
        if (!Array.isArray(payload?.data) || payload.data.length !== texts.length) throw new Error('Embedding provider returned an unexpected data count');
        const vectors = new Array(texts.length);
        for (const item of payload.data) {
          if (!Number.isInteger(item?.index) || item.index < 0 || item.index >= texts.length || vectors[item.index]) throw new Error('Embedding provider returned invalid or duplicate indices');
          vectors[item.index] = validateVector(item.embedding, 'Provider');
        }
        if (vectors.some((item) => !item)) throw new Error('Embedding provider omitted one or more vectors');
        const dimension = vectors[0].length;
        if (vectors.some((item) => item.length !== dimension)) throw new Error('Embedding provider returned inconsistent vector dimensions');
        vectors.forEach((vector, index) => cache.set(missing[index], vector));
        while (cache.size > 2000) cache.delete(cache.keys().next().value);
      }
      return keys.map((key) => [...cache.get(key)]);
    }
  });
}

export async function scoreWithEmbeddings(provider, query, records, { maxRecords = 500, batchSize = 100 } = {}) {
  if (!provider?.configured) return { configured: false, scores: {}, model: null };
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 100) throw new TypeError('Embedding batch size must be between 1 and 100');
  const eligible = records.filter((record) => record && typeof record.content === 'string').slice(0, maxRecords);
  if (!eligible.length) return { configured: true, scores: {}, model: provider.model, indexedRecords: 0 };
  const scores = {};
  let queryVector = null;
  for (let offset = 0; offset < eligible.length; offset += batchSize) {
    const batch = eligible.slice(offset, offset + batchSize);
    const vectors = await provider.embed([query, ...batch.map((record) => `${record.content}\n${(record.tags || []).join(' ')}`)]);
    if (!queryVector) queryVector = vectors[0];
    batch.forEach((record, index) => { scores[record.id] = cosineSimilarity(queryVector, vectors[index + 1]); });
  }
  return { configured: true, scores, model: provider.model, indexedRecords: eligible.length };
}
