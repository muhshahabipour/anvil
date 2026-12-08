// The core's internal, provider-neutral conversation format. Adapters translate it to each wire API.
import type { Notification, NotificationMethod, ReasoningEffort } from "@anvil/protocol";
import type { z } from "zod";

export type Part = { type: "text"; text: string } | { type: "image"; mime: string; data: string /* base64 */ };
export type ToolCall = { id: string; name: string; args: string /* raw JSON from the model */ };

export type Msg =
  | { role: "user"; content: Part[] }
  | { role: "assistant"; text: string; reasoning?: string; toolCalls: ToolCall[] }
  | { role: "tool"; callId: string; name: string; output: string };

export type ToolSpec = { name: string; description: string; parameters: Record<string, unknown> };
export type Usage = { input: number; cachedInput: number; output: number; reasoning: number };

export type StreamEvent =
  | { type: "text"; delta: string }
  | { type: "reasoning"; delta: string }
  | { type: "tool_call"; call: ToolCall }
  | { type: "usage"; usage: Usage }
  | { type: "done"; reason: "stop" | "tool_calls" | "length" | "other" };

export type ModelRequest = {
  model: string;
  system: string;
  messages: Msg[];
  tools: ToolSpec[];
  reasoningEffort?: z.infer<typeof ReasoningEffort>;
  maxOutputTokens?: number;
  signal?: AbortSignal;
  onRetry?: (error: Error, attempt: number, delayMs: number) => void;
};

export interface Provider {
  stream(req: ModelRequest): AsyncIterable<StreamEvent>;
  listModels(signal?: AbortSignal): Promise<string[]>;
}

export type Emit = <M extends NotificationMethod>(method: M, params: Notification<M>) => void;
