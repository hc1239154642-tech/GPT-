import test from "node:test";
import assert from "node:assert/strict";
import { parseCodexProviderConfig, readCodexProviderConfig } from "./codex-provider-config.mjs";

const config = `
model = "gpt-6.3-astra"
model_provider = "relay"
[model_providers.relay]
name = "Private Relay"
base_url = "https://relay.example/v1?token=SHOULD_NOT_LEAK"
env_key = "RELAY_API_KEY"
wire_api = "responses"
usage_url = "https://relay.example/v1/usage/me"
http_headers = { Authorization = "secret-value" }
`;

test("Codex provider parser reads only allowlisted non-secret provider fields", () => {
  const parsed = parseCodexProviderConfig(config);
  assert.equal(parsed.root.model_provider, "relay");
  assert.equal(parsed.root.model, "gpt-6.3-astra");
  assert.equal(parsed.providers.get("relay").env_key, "RELAY_API_KEY");
  assert.equal(Object.hasOwn(parsed.providers.get("relay"), "http_headers"), false);
});

test("provider diagnostics redact URL query and never return API key values", async () => {
  const result = await readCodexProviderConfig({
    env: { CODEX_HOME: "C:/Users/test/.codex", RELAY_API_KEY: "super-secret-value" },
    readFileImpl: async () => config
  });
  assert.equal(result.status, "configured");
  assert.equal(result.providerId, "relay");
  assert.equal(result.providerName, "Private Relay");
  assert.equal(result.model, "gpt-6.3-astra");
  assert.equal(result.baseUrl, "https://relay.example/v1");
  assert.equal(result.wireApi, "responses");
  assert.equal(result.envKeyName, "RELAY_API_KEY");
  assert.equal(result.envKeyPresent, true);
  assert.equal(result.usageUrlConfigured, true);
  assert.match(result.profileContext, /default profile/);
  assert.match(result.profileWarning, /不会传递桌面端当前 Profile/);
  assert.doesNotMatch(JSON.stringify(result), /super-secret-value|SHOULD_NOT_LEAK|secret-value/);
});

test("provider diagnostics distinguish missing env key without claiming authentication failure", async () => {
  const result = await readCodexProviderConfig({ env: { CODEX_HOME: "C:/codex" }, readFileImpl: async () => config });
  assert.equal(result.authStatus, "environment-key-not-present");
  assert.equal(result.envKeyPresent, false);
});

test("provider diagnostics mark unsupported wire API and unavailable config", async () => {
  const unsupported = await readCodexProviderConfig({
    env: {}, readFileImpl: async () => 'model_provider = "relay"\n[model_providers.relay]\nwire_api = "chat"\n'
  });
  assert.equal(unsupported.status, "unsupported-wire-api");
  const unavailable = await readCodexProviderConfig({ env: {}, readFileImpl: async () => { const error = new Error(); error.code = "ENOENT"; throw error; } });
  assert.equal(unavailable.status, "unavailable");
  assert.equal(unavailable.errorCode, "CONFIG_NOT_FOUND");
});

test("default OpenAI provider reads openai_base_url without exposing query parameters", async () => {
  const result = await readCodexProviderConfig({
    env: {}, readFileImpl: async () => 'model = "gpt-6.3-astra"\nopenai_base_url = "https://api.relay.example/v1?key=hidden"\n'
  });
  assert.equal(result.providerId, "openai");
  assert.equal(result.baseUrl, "https://api.relay.example/v1");
  assert.equal(result.baseUrlSource, "config.toml");
  assert.doesNotMatch(JSON.stringify(result), /hidden/);
});
