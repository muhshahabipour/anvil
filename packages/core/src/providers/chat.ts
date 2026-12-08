// wire_api = "chat": OpenAI Chat Completions, also spoken by Ollama, vLLM, LM Studio, OpenRouter, DeepSeek, Groq...
import type { ProviderConfig } from "@anvil/protocol";
import type { ModelRequest, Msg, Provider, StreamEvent, ToolCall } from "../types.ts";
import { ProviderError, getJson, post, sse, trimBase } from "./http.ts";

export function chatProvider(cfg: ProviderConfig, apiKey?: string): Provider {
  const base = trimBase(cfg.baseUrl);
  const headers = { ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}), ...cfg.headers };
  return {
    async listModels(signal) {
      return ((await getJson(`${base}/models`, headers, signal)).data ?? []).map((m: { id: string }) => m.id);
    },
    async *stream(req: ModelRequest): AsyncGenerator<StreamEvent> {
      const body = {
        model: req.model,
        stream: true,
        stream_options: { include_usage: true },
        messages: toChat(req.system, req.messages),
        ...(req.tools.length > 0 ? { tools: req.tools.map((t) => ({ type: "function", function: t })) } : {}),
        ...(req.reasoningEffort ? { reasoning_effort: req.reasoningEffort } : {}),
        ...(req.maxOutputTokens ? { max_tokens: req.maxOutputTokens } : {}),
      };
      const res = await post(`${base}/chat/completions`, headers, body, req.signal,
        { maxRetries: cfg.maxRetries, onRetry: req.onRetry });
      const calls: ToolCall[] = [];
      let reason: "stop" | "length" | "other" = "other";
      for await (const { data } of sse(res, cfg.streamIdleTimeoutMs)) {
        if (data === "[DONE]") break;
        const c = JSON.parse(data);
        if (c.error) throw new ProviderError(c.error.message ?? JSON.stringify(c.error));
        if (c.usage) {
          yield { type: "usage", usage: {
            input: c.usage.prompt_tokens ?? 0,
            cachedInput: c.usage.prompt_tokens_details?.cached_tokens ?? 0,
            output: c.usage.completion_tokens ?? 0,
            reasoning: c.usage.completion_tokens_details?.reasoning_tokens ?? 0,
          } };
        }
        const ch = c.choices?.[0];
        if (!ch) continue;
        const d = ch.delta ?? {};
        // DeepSeek/vLLM use reasoning_content, OpenRouter/Ollama use reasoning.
        const r = d.reasoning_content ?? d.reasoning;
        if (typeof r === "string" && r) yield { type: "reasoning", delta: r };
        if (d.content) yield { type: "text", delta: d.content };
        for (const t of d.tool_calls ?? []) {
          const cur = (calls[t.index ?? 0] ??= { id: "", name: "", args: "" });
          if (t.id) cur.id = t.id;
          if (t.function?.name) cur.name ||= t.function.name;
          if (t.function?.arguments) cur.args += t.function.arguments;
        }
        if (ch.finish_reason) reason = ch.finish_reason === "stop" ? "stop" : ch.finish_reason === "length" ? "length" : "other";
      }
      const done = calls.filter(Boolean);
      for (const [i, call] of done.entries()) yield { type: "tool_call", call: { ...call, id: call.id || `call_${Date.now()}_${i}` } };
      yield { type: "done", reason: done.length ? "tool_calls" : reason };
    },
  };
}

function toChat(system: string, messages: Msg[]): unknown[] {
  const out: unknown[] = [{ role: "system", content: system }];
  for (const m of messages) {
    if (m.role === "user") {
      const textOnly = m.content.every((p) => p.type === "text");
      out.push({ role: "user", content: textOnly
        ? m.content.map((p) => (p.type === "text" ? p.text : "")).join("\n\n")
        : m.content.map((p) => p.type === "text"
          ? { type: "text", text: p.text }
          : { type: "image_url", image_url: { url: `data:${p.mime};base64,${p.data}` } }) });
    } else if (m.role === "assistant") {
      out.push({
        role: "assistant",
        content: m.text || null,
        ...(m.toolCalls.length > 0 ? { tool_calls: m.toolCalls.map((c) => ({
          id: c.id, type: "function", function: { name: c.name, arguments: c.args } })) } : {}),
      });
    } else {
      out.push({ role: "tool", tool_call_id: m.callId, content: m.output });
    }
  }
  return out;
}
