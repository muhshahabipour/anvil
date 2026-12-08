import type { ModelInfo, ProviderConfig } from "@anvil/protocol";
import type { z } from "zod";
import type { Provider } from "../types.ts";
import { anthropicProvider } from "./anthropic.ts";
import { chatProvider } from "./chat.ts";
import { responsesProvider } from "./responses.ts";

export { ProviderError } from "./http.ts";

export function createProvider(cfg: ProviderConfig, apiKey?: string): Provider {
  // shortcut: tool_shim (tools described in the prompt for models without function calling) is not built yet.
  if (cfg.toolShim) throw new Error(`provider "${cfg.name}": tool_shim is not supported yet; use a model with native function calling`);
  switch (cfg.wireApi) {
    case "chat": return chatProvider(cfg, apiKey);
    case "responses": return responsesProvider(cfg, apiKey);
    case "anthropic": return anthropicProvider(cfg, apiKey);
  }
}

/** What the settings screen's "Test connection" button reports. */
export async function testProvider(provider: Provider, model: string, info?: z.infer<typeof ModelInfo>) {
  const t0 = performance.now();
  let firstEventMs: number | undefined;
  let events = 0;
  let tools = false;
  try {
    for await (const ev of provider.stream({
      model,
      system: "You are a connectivity test.",
      messages: [{ role: "user", content: [{ type: "text", text: 'Call the "ping" tool with value "pong". Do not answer with text.' }] }],
      tools: [{ name: "ping", description: "Connectivity check.",
        parameters: { type: "object", properties: { value: { type: "string" } }, required: ["value"] } }],
      maxOutputTokens: 256,
      signal: AbortSignal.timeout(60_000),
    })) {
      firstEventMs ??= performance.now() - t0;
      events++;
      if (ev.type === "tool_call" && ev.call.name === "ping") tools = true;
    }
    return { ok: true, latencyMs: Math.round(firstEventMs ?? performance.now() - t0), streaming: events > 0, tools,
      images: info?.supportsImages ?? false };
  } catch (e) {
    return { ok: false, latencyMs: Math.round(performance.now() - t0), streaming: false, tools: false, images: false,
      error: (e as Error).message };
  }
}
