// A scripted model server speaking all three wire APIs the core supports, so tests never spend API money:
//   POST /v1/chat/completions (OpenAI Chat), POST /v1/responses (OpenAI Responses), POST /v1/messages (Anthropic).
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";

export type ToolCall = { name: string; arguments: Record<string, unknown> };
/** One scripted reply. `status` replies with an HTTP error instead (e.g. 429 to test retries). */
export type Step =
  | {
      text?: string;
      reasoning?: string;
      toolCalls?: ToolCall[];
      usage?: { prompt: number; completion: number };
      delayMs?: number; // pause between stream chunks, to test interrupts and idle timeouts
    }
  | { status: number; message?: string };

export type FakeProvider = {
  url: string; // base url, ends in /v1
  requests: unknown[]; // every model request body received, in order
  close(): Promise<void>;
};

type Reply = Exclude<Step, { status: number }>;
type Call = { id: string; name: string; args: string };
type Send = (obj: object, event?: string) => Promise<void>;

export async function startFakeProvider(opts: { script: Step[]; models?: string[]; apiKey?: string }): Promise<FakeProvider> {
  const script = [...opts.script];
  const requests: unknown[] = [];
  const models = opts.models ?? ["fake-model"];

  const server = createServer(async (req, res) => {
    const key = req.headers["x-api-key"] ?? req.headers.authorization?.replace(/^Bearer /, "");
    if (opts.apiKey && key !== opts.apiKey) return json(res, 401, { error: { message: "invalid api key" } });
    if (req.method === "GET" && req.url === "/v1/models") {
      return json(res, 200, { object: "list", data: models.map((id) => ({ id, object: "model" })) });
    }
    const wire = ({ "/v1/chat/completions": "chat", "/v1/responses": "responses", "/v1/messages": "anthropic" } as const)[req.url ?? ""];
    if (req.method !== "POST" || !wire) return json(res, 404, { error: { message: "not found" } });

    let body: { model?: string; stream?: boolean; stream_options?: { include_usage?: boolean } };
    try {
      body = JSON.parse(await readBody(req));
    } catch {
      return json(res, 400, { error: { message: "invalid JSON body" } });
    }
    requests.push(body);
    const step = script.shift();
    if (!step) return json(res, 500, { error: { message: "fake provider: script exhausted" } });
    if ("status" in step) return json(res, step.status, { error: { message: step.message ?? `scripted ${step.status}` } });

    const n = requests.length;
    const model = body.model ?? models[0]!;
    const calls: Call[] = (step.toolCalls ?? []).map((c, i) => ({ id: `call_${n}_${i}`, name: c.name, args: JSON.stringify(c.arguments) }));
    if (!body.stream) {
      if (wire !== "chat") return json(res, 400, { error: { message: "fake provider: only streaming is emulated here" } });
      return json(res, 200, chatNonStream(step, calls, model, n));
    }

    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    const send: Send = async (obj, event) => {
      if (res.destroyed) return;
      res.write(`${event ? `event: ${event}\n` : ""}data: ${JSON.stringify(obj)}\n\n`);
      if (step.delayMs) await sleep(step.delayMs);
    };
    if (wire === "chat") await streamChat(send, step, calls, model, n, !!body.stream_options?.include_usage);
    else if (wire === "responses") await streamResponses(send, step, calls, model, n);
    else await streamAnthropic(send, step, calls, model, n);
    if (wire === "chat" && !res.destroyed) res.write("data: [DONE]\n\n");
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/v1`,
    requests,
    close: () => new Promise((resolve, reject) => {
      server.closeAllConnections();
      server.close((e) => (e ? reject(e) : resolve()));
    }),
  };
}

// Real providers split tool arguments across chunks; so do we, to exercise each client's accumulator.
const halves = (s: string): [string, string] => [s.slice(0, Math.ceil(s.length / 2)), s.slice(Math.ceil(s.length / 2))];

async function streamChat(send: Send, step: Reply, calls: Call[], model: string, n: number, includeUsage: boolean) {
  const chunk = (delta: object, finish: string | null = null) =>
    send({ id: `cmpl_${n}`, object: "chat.completion.chunk", model, choices: [{ index: 0, delta, finish_reason: finish }] });
  await chunk({ role: "assistant" });
  for (const p of pieces(step.reasoning)) await chunk({ reasoning_content: p });
  for (const p of pieces(step.text)) await chunk({ content: p });
  for (const [i, c] of calls.entries()) {
    const [a, b] = halves(c.args);
    await chunk({ tool_calls: [{ index: i, id: c.id, type: "function", function: { name: c.name, arguments: a } }] });
    await chunk({ tool_calls: [{ index: i, function: { arguments: b } }] });
  }
  await chunk({}, calls.length ? "tool_calls" : "stop");
  if (step.usage && includeUsage) {
    const u = step.usage;
    await send({ id: `cmpl_${n}`, object: "chat.completion.chunk", model, choices: [],
      usage: { prompt_tokens: u.prompt, completion_tokens: u.completion, total_tokens: u.prompt + u.completion } });
  }
}

async function streamResponses(send: Send, step: Reply, calls: Call[], model: string, n: number) {
  const ev = (type: string, rest: object = {}) => send({ type, ...rest }, type);
  await ev("response.created", { response: { id: `resp_${n}`, model, status: "in_progress" } });
  for (const p of pieces(step.reasoning)) await ev("response.reasoning_summary_text.delta", { delta: p });
  for (const p of pieces(step.text)) await ev("response.output_text.delta", { delta: p });
  for (const c of calls) {
    for (const h of halves(c.args)) await ev("response.function_call_arguments.delta", { delta: h });
    await ev("response.output_item.done", { item: { type: "function_call", call_id: c.id, name: c.name, arguments: c.args } });
  }
  const u = step.usage ?? { prompt: 0, completion: 0 };
  await ev("response.completed", { response: { id: `resp_${n}`, model, status: "completed", usage: {
    input_tokens: u.prompt, output_tokens: u.completion, total_tokens: u.prompt + u.completion,
    input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 },
  } } });
}

async function streamAnthropic(send: Send, step: Reply, calls: Call[], model: string, n: number) {
  const ev = (type: string, rest: object = {}) => send({ type, ...rest }, type);
  const u = step.usage ?? { prompt: 0, completion: 0 };
  await ev("message_start", { message: { id: `msg_${n}`, model, role: "assistant", content: [], usage: { input_tokens: u.prompt, output_tokens: 0 } } });
  let index = 0;
  if (step.reasoning) {
    await ev("content_block_start", { index, content_block: { type: "thinking", thinking: "" } });
    for (const p of pieces(step.reasoning)) await ev("content_block_delta", { index, delta: { type: "thinking_delta", thinking: p } });
    await ev("content_block_stop", { index: index++ });
  }
  if (step.text) {
    await ev("content_block_start", { index, content_block: { type: "text", text: "" } });
    for (const p of pieces(step.text)) await ev("content_block_delta", { index, delta: { type: "text_delta", text: p } });
    await ev("content_block_stop", { index: index++ });
  }
  for (const c of calls) {
    await ev("content_block_start", { index, content_block: { type: "tool_use", id: c.id, name: c.name, input: {} } });
    for (const h of halves(c.args)) await ev("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: h } });
    await ev("content_block_stop", { index: index++ });
  }
  await ev("message_delta", { delta: { stop_reason: calls.length ? "tool_use" : "end_turn" }, usage: { output_tokens: u.completion } });
  await ev("message_stop");
}

function chatNonStream(step: Reply, calls: Call[], model: string, n: number) {
  return {
    id: `cmpl_${n}`, object: "chat.completion", model,
    choices: [{ index: 0, finish_reason: calls.length ? "tool_calls" : "stop", message: {
      role: "assistant", content: step.text ?? null,
      ...(step.reasoning ? { reasoning_content: step.reasoning } : {}),
      ...(calls.length > 0 ? { tool_calls: calls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: c.args } })) } : {}),
    } }],
    ...(step.usage ? { usage: { prompt_tokens: step.usage.prompt, completion_tokens: step.usage.completion,
      total_tokens: step.usage.prompt + step.usage.completion } } : {}),
  };
}

/** Split text into word-sized pieces, keeping whitespace, so clients see many deltas. */
function pieces(text?: string): string[] {
  return text ? text.match(/\S+\s*|\s+/g) ?? [] : [];
}

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<string> {
  let s = "";
  for await (const c of req) s += c;
  return s;
}
