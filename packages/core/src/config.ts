// config.toml (snake_case, as users write it) -> validated Config (camelCase, as the protocol defines it).
import { Config, type ProviderConfig } from "@anvil/protocol";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { parse, stringify } from "smol-toml";
import { z } from "zod";

export function paths(env: NodeJS.ProcessEnv = process.env) {
  if (env.ANVIL_HOME) return { config: join(env.ANVIL_HOME, "config.toml"), data: env.ANVIL_HOME };
  if (process.platform === "win32" && env.APPDATA && env.LOCALAPPDATA) {
    return { config: join(env.APPDATA, "Anvil", "config.toml"), data: join(env.LOCALAPPDATA, "Anvil") };
  }
  const home = join(homedir(), ".anvil");
  return { config: join(home, "config.toml"), data: home };
}

// Only known field names are renamed: user-chosen keys (provider names, header names, env vars) stay as written.
const RENAME: Record<string, string> = {
  model_provider: "modelProvider", reasoning_effort: "reasoningEffort", approval_policy: "approvalPolicy",
  sandbox_mode: "sandboxMode", model_providers: "providers", mcp_servers: "mcpServers", base_url: "baseUrl",
  wire_api: "wireApi", api_key_ref: "apiKeyRef", http_headers: "headers", request_max_retries: "maxRetries",
  stream_idle_timeout_ms: "streamIdleTimeoutMs", tool_shim: "toolShim", context_window: "contextWindow",
  max_output_tokens: "maxOutputTokens", supports_tools: "supportsTools", supports_images: "supportsImages",
  supports_reasoning: "supportsReasoning", env_ref: "envRef", bearer_token_ref: "bearerTokenRef", web_search: "webSearch",
};
// Maps whose keys are user data: their keys are never renamed.
const USER_KEYED = new Set(["providers", "models", "profiles", "mcpServers", "headers", "envRef"]);

const UNRENAME = Object.fromEntries(Object.entries(RENAME).map(([k, v]) => [v, k]));

function rename(v: unknown, keepKeys = false, map = RENAME, userKeyed = USER_KEYED): unknown {
  if (Array.isArray(v)) return v.map((x) => rename(x, false, map, userKeyed));
  if (v && typeof v === "object" && !(v instanceof Date)) {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => {
      const key = keepKeys ? k : map[k] ?? k;
      return [key, keepKeys ? rename(x, false, map, userKeyed) : rename(x, userKeyed.has(key), map, userKeyed)];
    }));
  }
  return v;
}

/** Back to snake_case TOML. shortcut: comments in a hand-edited file are not preserved when the app saves settings. */
export function stringifyConfig(cfg: Config): string {
  const userKeyed = new Set([...USER_KEYED].map((k) => UNRENAME[k] ?? k));
  return stringify(rename(Config.parse(cfg), false, UNRENAME, userKeyed) as Record<string, unknown>) + "\n";
}

export function parseConfig(toml: string): Config {
  let raw: unknown;
  try {
    raw = parse(toml);
  } catch (e) {
    throw new Error(`config.toml is not valid TOML: ${(e as Error).message}`);
  }
  const r = Config.safeParse(rename(raw));
  if (!r.success) throw new Error(`config.toml is invalid:\n${z.prettifyError(r.error)}`);
  return r.data;
}

export async function loadConfig(path = paths().config): Promise<Config> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch {
    throw new Error(`no config at ${path}. Create it with at least model_provider, model and one [model_providers.<name>] (see README).`);
  }
  return parseConfig(text);
}

/** Pick provider + model: explicit overrides, then the profile, then top-level config. */
export function resolveModel(cfg: Config, o: { profile?: string; provider?: string; model?: string } = {}) {
  const profile = o.profile ? cfg.profiles[o.profile] : undefined;
  if (o.profile && !profile) throw new Error(`unknown profile "${o.profile}"`);
  const providerName = o.provider ?? profile?.modelProvider ?? cfg.modelProvider;
  const provider: ProviderConfig | undefined = cfg.providers[providerName];
  if (!provider) throw new Error(`unknown provider "${providerName}"`);
  const model = o.model ?? profile?.model ?? cfg.model;
  return {
    providerName, provider, model,
    info: provider.models[model],
    reasoningEffort: profile?.reasoningEffort ?? cfg.reasoningEffort,
    approvalPolicy: profile?.approvalPolicy ?? cfg.approvalPolicy,
    sandboxMode: profile?.sandboxMode ?? cfg.sandboxMode,
  };
}

/** Resolve an api_key_ref. Keys never live in config.toml itself. */
export function resolveSecret(ref: string | undefined, env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (!ref) return undefined; // local servers (Ollama etc.) need no key
  const i = ref.indexOf(":");
  const scheme = ref.slice(0, i);
  const name = ref.slice(i + 1);
  if (scheme === "env") {
    const v = env[name];
    if (!v) throw new Error(`api key ${ref}: environment variable ${name} is not set`);
    return v;
  }
  if (scheme === "app") {
    // The desktop app decrypts its DPAPI-protected keys and hands them to the core process at spawn.
    let keys: Record<string, string> = {};
    try {
      keys = JSON.parse(env.ANVIL_APP_SECRETS ?? "{}");
    } catch { /* treated as no keys */ }
    const v = keys[name];
    if (!v) throw new Error(`api key ${ref}: no key saved for "${name}". Enter it in Settings.`);
    return v;
  }
  throw new Error(`api key ${ref}: unsupported scheme "${scheme}". Use env:VARIABLE_NAME or app:NAME.`);
}
