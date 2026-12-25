# GPT Client Assistant 0.4.4 Batch Build Metadata

- Build scope: context engineering, live Embeddings API adapter, hybrid retrieval, context safety tests, retrieval evaluation, durable team-batch checkpoints and side-effect execution safeguards.
- Source baseline: local 0.4.3 product snapshot; no `.git` metadata was present, so remote branch/HEAD cannot be asserted.
- Embeddings adapter: OpenAI-compatible `POST /embeddings`; configured by environment variables; no bundled model or vector database.
- Vector coverage: up to 500 memories, batches of at most 100 memories plus query; in-process cache up to 2000 vectors; cache is rebuilt after restart.
- Automated regression: 270 tests, 269 passed, 0 failed, 1 Windows-only skipped.
- JavaScript syntax checks and JSON manifest/fixture parsing passed.
- Windows PowerShell packaging and Codex Desktop / third-party Provider live tests were not run in this Linux environment.
- This is an intermediate development batch, not a final production release.
