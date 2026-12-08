// wire_api = "anthropic": Anthropic Messages API (and gateways that mirror it).
// shortcut: extended thinking is not requested (it needs signed thinking blocks replayed across tool calls); add when a user needs it.
import type { ProviderConfig } from "@anvil/protocol";
import type { ModelRequest, Msg, Provider, StreamEvent, ToolCall } from "../types.ts";
import { ProviderError, getJson, post, sse, trimBase } from "./http.ts";

const DEFAULT_MAX_TOKENS = 8192; // Messages API requires max_tokens; override per model with max_output_tokens.

export function anthropicProvider(cfg: ProviderConfig, apiKey?: string): Provider {
  const base = trimBase(cfg.baseUrl);
  const headers = { ...(apiKey ? { "x-api-key": apiKey } : {}), "anthropic-version": "2023-06-01", ...cfg.headers };
  return {
    async listModels(signal) {
      return ((await getJson(`${base}/models`, headers, signal)).data ?? []).map((m: { id: string }) => m.id);
    },
    async *stream(req: ModelRequest): AsyncGenerator<StreamEvent> {
      const body = {
        model: req.model,
        stream: true,
        max_tokens: req.maxOutputTokens ?? DEFAULT_MAX_TOKENS,
        system: req.system,
        messages: toMessages(req.messages),
        ...(req.tools.length > 0 ? { tools: req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters })) } : {}),
      };
      const res = await post(`${base}/messages`, headers, body, req.signal,
        { maxRetries: cfg.maxRetries, onRetry: req.onRetry });
      const blocks = new Map<number, ToolCall>();
      const calls: ToolCall[] = [];
      const usage = { input: 0, cachedInput: 0, output: 0, reasoning: 0 };
      let reason: "stop" | "length" | "other" = "other";
      for await (const { data } of sse(res, cfg.streamIdleTimeoutMs)) {
        const e = JSON.parse(data);
        switch (e.type) {
          case "message_start": {
            const u = e.message?.usage ?? {};
            // Anthropic's input_tokens excludes cache reads/writes; normalize to "everything sent".
            usage.input = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
            usage.cachedInput = u.cache_read_input_tokens ?? 0;
            break;
          }
          case "content_block_start":
            if (e.content_block?.type === "tool_use") blocks.set(e.index, { id: e.content_block.id, name: e.content_block.name, args: "" });
            break;
          case "content_block_delta":
            if (e.delta?.type === "text_delta") yield { type: "text", delta: e.delta.text };
            else if (e.delta?.type === "thinking_delta") yield { type: "reasoning", delta: e.delta.thinking };
            else if (e.delta?.type === "input_json_delta") {
              const b = blocks.get(e.index);
              if (b) b.args += e.delta.partial_json;
            }
            break;
          case "content_block_stop": {
            const b = blocks.get(e.index);
            if (b) calls.push({ ...b, args: b.args || "{}" });
            break;
          }
          case "message_delta":
            if (e.usage?.output_tokens != null) usage.output = e.usage.output_tokens;
            if (e.delta?.stop_reason) reason = e.delta.stop_reason === "end_turn" ? "stop" : e.delta.stop_reason === "max_tokens" ? "length" : "other";
            break;
          case "error":
            throw new ProviderError(e.error?.message ?? "stream error");
        }
      }
      yield { type: "usage", usage };
      for (const call of calls) yield { type: "tool_call", call };
      yield { type: "done", reason: calls.length ? "tool_calls" : reason };
    },
  };
}

type Turn = { role: "user" | "assistant"; content: unknown[] };

/** Anthropic needs strictly alternating roles, with tool results inside user turns. */
function toMessages(messages: Msg[]): Turn[] {
  const out: Turn[] = [];
  const push = (role: Turn["role"], blocks: unknown[]) => {
    if (!blocks.length) return;
    const last = out.at(-1);
    if (last?.role === role) last.content.push(...blocks);
    else out.push({ role, content: blocks });
  };
  for (const m of messages) {
    if (m.role === "user") {
      push("user", m.content.map((p) => p.type === "text"
        ? { type: "text", text: p.text }
        : { type: "image", source: { type: "base64", media_type: p.mime, data: p.data } }));
    } else if (m.role === "assistant") {
      push("assistant", [
        ...(m.text ? [{ type: "text", text: m.text }] : []),
        ...m.toolCalls.map((c) => ({ type: "tool_use", id: c.id, name: c.name, input: parseObject(c.args) })),
      ]);
    } else {
      push("user", [{ type: "tool_result", tool_use_id: m.callId, content: m.output }]);
    }
  }
  return out;
}

function parseObject(s: string): object {
  try {
    const v = JSON.parse(s);
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return {}; // the loop already told the model its arguments were invalid
  }
}
