// Context compaction: when a conversation nears the model's context window, replace its history with a summary.
import type { Msg, Provider } from "./types.ts";

/** Compact when the last request used this share of the context window. */
export const COMPACT_AT = 0.8;
const TOOL_OUTPUT_CAP = 2000; // per tool result, in the copy sent to the summarizer only

/** Errors providers return when the request does not fit (OpenAI, Anthropic, vLLM, Ollama wording). */
export const isContextOverflow = (e: unknown) =>
  /context[ _-]?(length|window)|maximum context|too many tokens|prompt is too long|reduce the length/i.test((e as Error)?.message ?? "");

const SYSTEM = `You compress a coding agent's conversation so the agent can continue without it.
Write a dense summary with these sections, omitting empty ones:
Goal: what the user wants overall.
Decisions: choices made and constraints the user stated.
Files: every file created, changed or inspected that still matters, with one line on its state.
Done: what is finished and verified (commands run, test results).
Open: what is in progress or remains, and the next concrete step.
Be specific (paths, names, numbers). No preamble.`;

/** Plain-text transcript for the summarizer: tool calls and long outputs shortened so the request itself fits. */
function transcript(messages: Msg[]): string {
  return messages.map((m) => {
    if (m.role === "user") return `USER: ${m.content.map((p) => (p.type === "text" ? p.text : "[image]")).join("\n")}`;
    if (m.role === "assistant") {
      return [`ASSISTANT: ${m.text}`, ...m.toolCalls.map((c) => `TOOL CALL ${c.name}: ${c.args.slice(0, 1500)}`)].join("\n");
    }
    const out = m.output.length > TOOL_OUTPUT_CAP ? `${m.output.slice(0, TOOL_OUTPUT_CAP / 2)}\n[...]\n${m.output.slice(-TOOL_OUTPUT_CAP / 2)}` : m.output;
    return `TOOL RESULT ${m.name}: ${out}`;
  }).join("\n\n");
}

export async function summarize(provider: Provider, model: string, messages: Msg[], signal: AbortSignal): Promise<string> {
  let out = "";
  for await (const ev of provider.stream({
    model,
    system: SYSTEM,
    messages: [{ role: "user", content: [{ type: "text", text: `Summarize this conversation:\n\n${transcript(messages)}` }] }],
    tools: [],
    maxOutputTokens: 2000,
    signal,
  })) {
    if (ev.type === "text") out += ev.delta;
  }
  if (!out.trim()) throw new Error("compaction failed: the model returned an empty summary");
  return out.trim();
}

/** The history that replaces everything: the summary, then the request still being worked on (if any). */
export function compactedHistory(summary: string, currentRequest?: string): Msg[] {
  const text = `[Earlier conversation was compacted to save context. Summary:]\n\n${summary}` +
    (currentRequest ? `\n\n[The request you are working on now:]\n${currentRequest}` : "");
  return [{ role: "user", content: [{ type: "text", text }] }];
}
