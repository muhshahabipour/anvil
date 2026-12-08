import { test } from "node:test";
import assert from "node:assert/strict";
import { parseConfig, resolveModel, resolveSecret } from "../src/index.ts";

// The example from docs/design.html, as a user would write it.
const TOML = `
model_provider = "mygateway"
model = "qwen3-coder-480b"
approval_policy = "on-request"

[model_providers.mygateway]
name = "My Gateway"
base_url = "https://llm.example.com/v1"
wire_api = "chat"
api_key_ref = "env:MYGATEWAY_KEY"
http_headers = { "X-Team" = "backend", "x_custom_header" = "1" }
request_max_retries = 4

[model_providers.mygateway.models."qwen3-coder-480b"]
context_window = 262144
supports_tools = true

[model_providers.ollama]
name = "Ollama"
base_url = "http://localhost:11434/v1"
wire_api = "chat"

[profiles.local]
model_provider = "ollama"
model = "qwen2.5-coder:32b"

[mcp_servers.github]
command = "npx"
args = ["-y", "@modelcontextprotocol/server-github"]
env_ref = { GITHUB_TOKEN = "env:GH" }
`;

test("snake_case TOML maps onto the protocol config; user keys stay untouched", () => {
  const c = parseConfig(TOML);
  const gw = c.providers.mygateway!;
  assert.equal(gw.baseUrl, "https://llm.example.com/v1");
  assert.deepEqual(gw.headers, { "X-Team": "backend", x_custom_header: "1" });
  assert.equal(gw.models["qwen3-coder-480b"]?.contextWindow, 262144);
  assert.deepEqual(c.mcpServers.github, { command: "npx", args: ["-y", "@modelcontextprotocol/server-github"], envRef: { GITHUB_TOKEN: "env:GH" } });
  assert.equal(c.sandboxMode, "workspace-write");
});

test("profiles and overrides pick provider and model", () => {
  const c = parseConfig(TOML);
  assert.equal(resolveModel(c).info?.contextWindow, 262144);
  const local = resolveModel(c, { profile: "local" });
  assert.equal(local.providerName, "ollama");
  assert.equal(local.model, "qwen2.5-coder:32b");
  assert.equal(resolveModel(c, { profile: "local", model: "x" }).model, "x");
  assert.throws(() => resolveModel(c, { profile: "nope" }), /unknown profile/);
});

test("bad config explains itself", () => {
  assert.throws(() => parseConfig("model = ["), /not valid TOML/);
  assert.throws(() => parseConfig('model_provider = "x"\nmodel = "m"\n[model_providers.y]\nname="y"\nbase_url="https://a.b"\nwire_api="chat"'),
    /modelProvider must name an entry/);
});

test("secrets resolve from env refs only", () => {
  assert.equal(resolveSecret(undefined), undefined);
  assert.equal(resolveSecret("env:K", { K: "secret" }), "secret");
  assert.throws(() => resolveSecret("env:K", {}), /not set/);
  assert.throws(() => resolveSecret("credman:anvil/x", {}), /unsupported scheme/);
});
