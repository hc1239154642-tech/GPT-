import test from 'node:test';
import assert from 'node:assert/strict';
import { createEmbeddingProvider, cosineSimilarity, scoreWithEmbeddings } from './embedding-provider.mjs';

function fakeFetch(vectors) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    const body = JSON.parse(options.body);
    return { ok: true, status: 200, async json() { return { data: body.input.map((_, index) => ({ index, embedding: vectors[body.input[index]] || vectors.default })) }; } };
  };
  return { fetchImpl, calls };
}

test('embedding provider sends OpenAI-compatible batch request and returns validated vectors', async () => {
  const vectors = { query: [1,0,0,0,0,0,0,0], doc: [0.9,0.1,0,0,0,0,0,0] };
  const fake = fakeFetch(vectors);
  const provider = createEmbeddingProvider({ baseUrl: 'https://embed.example/v1/', apiKey: 'test-token', model: 'embed-test', fetchImpl: fake.fetchImpl });
  const result = await provider.embed(['query', 'doc']);
  assert.equal(fake.calls.length, 1);
  assert.equal(fake.calls[0].url, 'https://embed.example/v1/embeddings');
  assert.equal(fake.calls[0].options.headers.authorization, 'Bearer test-token');
  assert.deepEqual(result[0], vectors.query);
  assert.equal(cosineSimilarity(result[0], result[1]) > 0.99, true);
});

test('embedding cache avoids repeated provider calls for the same text and model', async () => {
  const fake = fakeFetch({ query: [1,0,0,0,0,0,0,0], doc: [0,1,0,0,0,0,0,0] });
  const provider = createEmbeddingProvider({ baseUrl: 'https://cache.example/v1', model: 'cache-test', fetchImpl: fake.fetchImpl });
  await provider.embed(['query', 'doc']);
  await provider.embed(['query', 'doc']);
  assert.equal(fake.calls.length, 1);
});

test('provider response with missing vectors is rejected', async () => {
  const provider = createEmbeddingProvider({ baseUrl: 'https://bad.example/v1', model: 'bad-test', fetchImpl: async () => ({ ok: true, status: 200, async json() { return { data: [] }; } }) });
  await assert.rejects(() => provider.embed(['missing vector']), /unexpected data count/);
});

test('embedding similarity integrates with memory vector scoring', async () => {
  const vectors = { query: [1,0,0,0,0,0,0,0], 'relevant doc': [1,0,0,0,0,0,0,0], 'unrelated doc': [0,1,0,0,0,0,0,0] };
  const fake = fakeFetch(vectors);
  const provider = createEmbeddingProvider({ baseUrl: 'https://score.example/v1', model: 'score-test', fetchImpl: fake.fetchImpl });
  const result = await scoreWithEmbeddings(provider, 'query', [{ id: 'a', content: 'relevant doc' }, { id: 'b', content: 'unrelated doc' }]);
  assert.ok(result.scores.a > result.scores.b);
  assert.equal(result.indexedRecords, 2);
});

test('embedding provider remains explicitly unavailable without configuration', async () => {
  const provider = createEmbeddingProvider({ baseUrl: '', model: '' });
  assert.equal(provider.configured, false);
  await assert.rejects(() => provider.embed(['query']), /not configured/);
});

test('vector scoring covers records in multiple bounded batches rather than truncating after 100', async () => {
  const vectors = { query: [1,0,0,0,0,0,0,0], default: [1,0,0,0,0,0,0,0] };
  const fake = fakeFetch(vectors);
  const provider = createEmbeddingProvider({ baseUrl: 'https://batch.example/v1', model: 'batch-test', fetchImpl: fake.fetchImpl });
  const records = Array.from({ length: 205 }, (_, index) => ({ id: `m-${index}`, content: `memory ${index}` }));
  const result = await scoreWithEmbeddings(provider, 'query', records, { batchSize: 100 });
  assert.equal(result.indexedRecords, 205);
  assert.equal(Object.keys(result.scores).length, 205);
  assert.equal(fake.calls.length, 3);
});
