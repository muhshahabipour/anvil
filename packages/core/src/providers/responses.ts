// wire_api = "responses": OpenAI Responses API (stateless: store=false, full history every request).
import type { ProviderConfig } from "@anvil/protocol";
import type { ModelRequest, Msg, Provider, StreamEvent, ToolCall } from "../types.ts";
import { ProviderError, getJson, post, sse, trimBase } from "./http.ts";

export function responsesProvider(cfg: ProviderConfig, apiKey?: string): Provider {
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
        store: false,
        instructions: req.system,
        input: toInput(req.messages),
        ...(req.tools.length > 0 ? { tools: req.tools.map((t) => ({ type: "function", ...t })) } : {}),
        ...(req.reasoningEffort ? { reasoning: { effort: req.reasoningEffort, summary: "auto" } } : {}),
        ...(req.maxOutputTokens ? { max_output_tokens: req.maxOutputTokens } : {}),
      };
      const res = await post(`${base}/responses`, headers, body, req.signal,
        { maxRetries: cfg.maxRetries, onRetry: req.onRetry });
      const calls: ToolCall[] = [];
      let reason: "stop" | "length" | "other" = "other";
      for await (const { data } of sse(res, cfg.streamIdleTimeoutMs)) {
        const e = JSON.parse(data);
        switch (e.type) {
          case "response.output_text.delta":
            yield { type: "text", delta: e.delta };
            break;
          case "response.reasoning_summary_text.delta":
          case "response.reasoning_text.delta":
            yield { type: "reasoning", delta: e.delta };
            break;
          case "response.output_item.done":
            if (e.item?.type === "function_call") calls.push({ id: e.item.call_id, name: e.item.name, args: e.item.arguments ?? "" });
            break;
          case "response.completed":
          case "response.incomplete": {
            const u = e.response?.usage;
            if (u) yield { type: "usage", usage: {
              input: u.input_tokens ?? 0,
              cachedInput: u.input_tokens_details?.cached_tokens ?? 0,
              output: u.output_tokens ?? 0,
              reasoning: u.output_tokens_details?.reasoning_tokens ?? 0,
            } };
            reason = e.type === "response.completed" ? "stop" : "length";
            break;
          }
          case "response.failed":
            throw new ProviderError(e.response?.error?.message ?? "response failed");
          case "error":
            throw new ProviderError(e.message ?? e.error?.message ?? "stream error");
        }
      }
      for (const call of calls) yield { type: "tool_call", call };
      yield { type: "done", reason: calls.length ? "tool_calls" : reason };
    },
  };
}

function toInput(messages: Msg[]): unknown[] {
  const out: unknown[] = [];
  for (const m of messages) {
    if (m.role === "user") {
      out.push({ role: "user", content: m.content.map((p) => p.type === "text"
        ? { type: "input_text", text: p.text }
        : { type: "input_image", image_url: `data:${p.mime};base64,${p.data}` }) });
    } else if (m.role === "assistant") {
      if (m.text) out.push({ role: "assistant", content: [{ type: "output_text", text: m.text }] });
      for (const c of m.toolCalls) out.push({ type: "function_call", call_id: c.id, name: c.name, arguments: c.args });
    } else {
      out.push({ type: "function_call_output", call_id: m.callId, output: m.output });
    }
  }
  return out;
}
