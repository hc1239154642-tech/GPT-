import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { readProviderManagerState, saveProviderProfile, activateProviderProfile, probeProviderModels } from "./codex-provider-manager.mjs";
test("provider history persists local metadata and switches Codex config", async () => {
 const homeDir = await mkdtemp(path.join(os.tmpdir(), "gca-provider-")); const env = { CODEX_HOME: homeDir, RELAY_A_KEY: "secret-never-store" }; const config = path.join(homeDir, "config.toml");
 try {
  await writeFile(config, 'model = "gpt-old"\nmodel_provider = "relayA"\n[model_providers.relayA]\nname = "Relay A"\nbase_url = "https://a.example/v1"\nenv_key = "RELAY_A_KEY"\nwire_api = "responses"\n');
  await saveProviderProfile({ providerId: "relayB", name: "Relay B", baseUrl: "https://b.example/v1", envKeyName: "RELAY_B_KEY", wireApi: "responses", model: "gpt-new" }, { env });
  const state = await readProviderManagerState({ env }); assert.equal(state.activeProviderId, "relayA"); assert.deepEqual(state.profiles.map(x => x.providerId).sort(), ["openai", "relayA", "relayB"]);
  await activateProviderProfile("relayB", { env }); const updated = await readFile(config, "utf8"); assert.match(updated, /model_provider = "relayB"/); assert.match(updated, /model = "gpt-new"/);
  assert.doesNotMatch(await readFile(path.join(homeDir, "gca-provider-profiles.json"), "utf8"), /secret-never-store/);
 } finally { await rm(homeDir, { recursive: true, force: true }); }
});
test("model discovery distinguishes missing key, unsupported endpoint and listed models", async () => {
 const profile = { providerId: "relay", name: "Relay", baseUrl: "https://relay.example/v1", envKeyName: "RELAY_KEY", wireApi: "responses" };
 assert.equal((await probeProviderModels({ profile, env: {} })).status, "auth-required");
 assert.equal((await probeProviderModels({ profile, env: { RELAY_KEY: "secret" }, fetchImpl: async () => ({ ok: false, status: 404 }) })).status, "unsupported");
 const listed = await probeProviderModels({ profile, env: { RELAY_KEY: "secret" }, fetchImpl: async () => ({ ok: true, json: async () => ({ data: [{ id: "gpt-a" }, { id: "gpt-b" }] }) }) });
 assert.deepEqual(listed.models, ["gpt-a", "gpt-b"]); assert.equal(listed.callableVerified, false);
});
test("provider profile validation rejects unsafe IDs and credential URLs", async () => {
 await assert.rejects(saveProviderProfile({ providerId: "bad id", baseUrl: "https://example.com/v1" }), /INVALID_PROVIDER_ID/);
 await assert.rejects(saveProviderProfile({ providerId: "relay", baseUrl: "https://user:pass@example.com/v1" }), /INVALID_PROVIDER_PROFILE/);
});
