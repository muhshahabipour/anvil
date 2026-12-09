// The agent loop: ask the model, run the tools it calls, feed results back, until it answers without tools.
import type {
  ApprovalDecision, ApprovalPolicy, FileChange, Item, ModelInfo, ReasoningEffort, SandboxMode, ServerParams,
  ThreadSummary, TokenUsage, UserInput,
} from "@anvil/protocol";
import { readFile } from "node:fs/promises";
import { extname, resolve } from "node:path";
import { z } from "zod";
import { COMPACT_AT, compactedHistory, isContextOverflow, summarize } from "./compact.ts";
import { expandCommand, systemPrompt } from "./context.ts";
import { sandboxHelper, sandboxTemp, type Policy, type SessionRules } from "./policy.ts";
import type { JournalEntry } from "./tools/patch.ts";
import { newId, type Store } from "./store.ts";
import type { Emit, Msg, Part, Provider, ToolCall, ToolSpec, Usage } from "./types.ts";

export type ApprovalRequest =
  | { method: "approval/exec"; params: ServerParams<"approval/exec"> }
  | { method: "approval/mcp"; params: ServerParams<"approval/mcp"> }
  | { method: "approval/patch"; params: ServerParams<"approval/patch"> };

export type ToolContext = {
  cwd: string;
  threadId: string;
  turnId: string;
  signal: AbortSignal;
  policy: Policy;
  session: SessionRules;
  started(item: Item): void;
  completed(item: Item): void;
  delta(itemId: string, stream: "stdout" | "stderr" | "text", text: string): void;
  approveExec(itemId: string, command: string[], cwd: string, reason?: string): Promise<ApprovalDecision>;
  approvePatch(itemId: string, changes: FileChange[], reason?: string): Promise<ApprovalDecision>;
  approveMcp(itemId: string, server: string, tool: string, args: unknown): Promise<ApprovalDecision>;
  /** Record what a write changed, so the turn can be undone. */
  journal(entries: JournalEntry[]): void;
};
/** What the model sees from a tool. Images are attached as a user message after the tool results. */
export type ToolOutput = { output: string; images?: Part[] };
export type Tool<A extends z.ZodType = z.ZodType> = {
  name: string;
  description: string;
  args: A;
  /** A ready JSON Schema for the model (MCP tools bring their own); otherwise it is generated from `args`. */
  parameters?: Record<string, unknown>;
  /** Throwing reports the error to the model, unless the turn was interrupted. */
  run(args: z.output<A>, ctx: ToolContext): Promise<string | ToolOutput>;
};

/** Typed tool definition: `args` in run() are inferred from the zod schema. */
export const defineTool = <A extends z.ZodType>(t: Tool<A>): Tool => t as unknown as Tool;

/** Thrown when the user picks "abort" in an approval: ends the turn as interrupted. */
export class TurnAborted extends Error {}
/** Ends a "/compact" turn after compacting, without asking the model anything else. */
class CompactOnly extends Error {}

export function toolSpec(t: Tool): ToolSpec {
  if (t.parameters) return { name: t.name, description: t.description, parameters: t.parameters };
  const { $schema: _, ...parameters } = z.toJSONSchema(t.args) as Record<string, unknown>;
  return { name: t.name, description: t.description, parameters };
}

export class Thread {
  summary: ThreadSummary;
  items: Item[];
  messages: Msg[];
  usage: TokenUsage;
  rules: SessionRules = { commandPrefixes: [], paths: new Set() };
  private constructor(summary: ThreadSummary, items: Item[], messages: Msg[], usage?: TokenUsage) {
    this.summary = summary;
    this.items = items;
    this.messages = messages;
    this.usage = usage ?? { input: 0, cachedInput: 0, output: 0, reasoning: 0 };
  }

  static create(store: Store, o: { cwd: string; model: string; id?: string; worktree?: ThreadSummary["worktree"] }): Thread {
    const now = new Date().toISOString();
    const summary: ThreadSummary = { id: o.id ?? newId("th"), title: "", cwd: o.cwd, model: o.model, createdAt: now, updatedAt: now,
      archived: false, ...(o.worktree ? { worktree: o.worktree } : {}) };
    store.append(summary.id, { t: "thread", thread: summary });
    return new Thread(summary, [], []);
  }

  static resume(store: Store, id: string): Thread {
    const l = store.load(id);
    return new Thread(l.thread, l.items, l.messages, l.usage);
  }
}

export type TurnDeps = {
  store: Store;
  provider: Provider;
  model: string;
  info?: z.infer<typeof ModelInfo>;
  reasoningEffort?: z.infer<typeof ReasoningEffort>;
  tools: Tool[];
  emit: Emit;
  signal: AbortSignal;
  policy?: { approvalPolicy: z.infer<typeof ApprovalPolicy>; sandboxMode: z.infer<typeof SandboxMode> };
  /** Ask the user. Without it every "ask" is answered "deny". */
  approve?: (req: ApprovalRequest) => Promise<ApprovalDecision>;
  maxSteps?: number;
  /** The app's data folder: global AGENTS.md and skills live there. */
  home?: string;
  /** Lets a server hand the id to the client before the turn starts. */
  turnId?: string;
};

export type TurnResult = { turnId: string; status: "completed" | "interrupted" | "failed"; error?: string };

export async function runTurn(thread: Thread, input: UserInput[], deps: TurnDeps): Promise<TurnResult> {
  const { store, emit, signal } = deps;
  const threadId = thread.summary.id;
  const cwd = thread.summary.cwd;
  const turnId = deps.turnId ?? newId("tu");
  const tools = new Map(deps.tools.map((t) => [t.name, t]));
  const specs = deps.tools.map(toolSpec);

  const started = (item: Item) => emit("item/started", { threadId, turnId, item });
  const completed = (item: Item) => {
    const i = thread.items.findIndex((x) => x.id === item.id);
    if (i >= 0) thread.items[i] = item; // re-completing an item (an updated plan) replaces it
    else thread.items.push(item);
    store.append(threadId, { t: "item", turnId, item });
    emit("item/completed", { threadId, turnId, item });
  };
  const addMsg = (msg: Msg) => {
    thread.messages.push(msg);
    store.append(threadId, { t: "msg", msg });
  };

  async function callModel(): Promise<Extract<Msg, { role: "assistant" }>> {
    let text = "";
    let reasoning = "";
    let textItem: string | undefined;
    let reasonItem: string | undefined;
    const calls: ToolCall[] = [];
    try {
      for await (const ev of deps.provider.stream({
        model: deps.model,
        system,
        messages: thread.messages,
        tools: specs,
        reasoningEffort: deps.info?.supportsReasoning ? deps.reasoningEffort : undefined,
        maxOutputTokens: deps.info?.maxOutputTokens,
        signal,
        onRetry: (e, attempt, ms) => emit("error", { threadId,
          message: `${e.message} (retry ${attempt} in ${(ms / 1000).toFixed(1)}s)`, retrying: true }),
      })) {
        if (ev.type === "text") {
          if (!textItem) started({ id: (textItem = newId("it")), type: "agentMessage", text: "" });
          text += ev.delta;
          emit("item/delta", { threadId, turnId, itemId: textItem, stream: "text", delta: ev.delta });
        } else if (ev.type === "reasoning") {
          if (!reasonItem) started({ id: (reasonItem = newId("it")), type: "reasoning", text: "" });
          reasoning += ev.delta;
          emit("item/delta", { threadId, turnId, itemId: reasonItem, stream: "text", delta: ev.delta });
        } else if (ev.type === "tool_call") {
          calls.push(ev.call);
        } else if (ev.type === "usage") {
          addUsage(ev.usage);
        }
      }
    } finally {
      // Close what was shown, even on interrupt, so the timeline never has a dangling "in progress" item.
      if (reasonItem) completed({ id: reasonItem, type: "reasoning", text: reasoning });
      if (textItem) completed({ id: textItem, type: "agentMessage", text });
    }
    return { role: "assistant", text, ...(reasoning ? { reasoning } : {}), toolCalls: calls };
  }

  function addUsage(u: Usage) {
    const t = thread.usage;
    thread.usage = {
      input: t.input + u.input, cachedInput: t.cachedInput + u.cachedInput,
      output: t.output + u.output, reasoning: t.reasoning + u.reasoning,
      contextUsed: u.input + u.output,
      ...(deps.info?.contextWindow ? { contextWindow: deps.info.contextWindow } : {}),
    };
    store.append(threadId, { t: "usage", usage: thread.usage });
    emit("thread/tokenUsage", { threadId, usage: thread.usage });
  }

  const policy: Policy = {
    approvalPolicy: deps.policy?.approvalPolicy ?? "on-request",
    sandboxMode: deps.policy?.sandboxMode ?? "workspace-write",
    writableRoots: [cwd, sandboxTemp()],
    osSandbox: !!sandboxHelper(),
  };
  const ask = (req: ApprovalRequest) => (deps.approve ? deps.approve(req) : Promise.resolve<ApprovalDecision>("deny"));
  const ctx: ToolContext = {
    cwd, threadId, turnId, signal, policy, session: thread.rules, started, completed,
    delta: (itemId, stream, delta) => emit("item/delta", { threadId, turnId, itemId, stream, delta }),
    approveExec: (itemId, command, dir, reason) =>
      ask({ method: "approval/exec", params: { threadId, turnId, itemId, command, cwd: dir, ...(reason ? { reason } : {}) } }),
    approvePatch: (itemId, changes, reason) =>
      ask({ method: "approval/patch", params: { threadId, turnId, itemId, changes, ...(reason ? { reason } : {}) } }),
    approveMcp: (itemId, server, tool, args) =>
      ask({ method: "approval/mcp", params: { threadId, turnId, itemId, server, tool, arguments: args } }),
    journal: (entries) => store.append(threadId, { t: "undo", turnId, entries }),
  };
  const system = systemPrompt(cwd, deps.home);

  /** Replace the model-facing history with a summary. The timeline keeps everything; only what the model sees shrinks. */
  async function compact(auto: boolean, currentRequest: string | undefined) {
    const summary = await summarize(deps.provider, deps.model, thread.messages, signal);
    thread.messages = compactedHistory(summary, auto ? currentRequest : undefined);
    store.append(threadId, { t: "compact", messages: thread.messages });
    thread.usage = { ...thread.usage, contextUsed: 0 };
    const item: Item = { id: newId("it"), type: "contextCompaction", summary, auto };
    started(item);
    completed(item);
  }

  async function runTool(call: ToolCall): Promise<ToolOutput> {
    const r = await runToolText(call);
    return typeof r === "string" ? { output: r } : r;
  }

  async function runToolText(call: ToolCall): Promise<string | ToolOutput> {
    const tool = tools.get(call.name);
    if (!tool) return `error: unknown tool "${call.name}". Available tools: ${[...tools.keys()].join(", ") || "none"}`;
    let raw: unknown;
    try {
      raw = JSON.parse(call.args || "{}");
    } catch {
      return `error: arguments for ${call.name} are not valid JSON: ${call.args.slice(0, 300)}`;
    }
    const args = tool.args.safeParse(raw);
    if (!args.success) return `error: invalid arguments for ${call.name}:\n${z.prettifyError(args.error)}`;
    try {
      return await tool.run(args.data, ctx);
    } catch (e) {
      if (signal.aborted || e instanceof TurnAborted) throw e;
      return `error: ${(e as Error).message}`;
    }
  }

  let result: TurnResult = { turnId, status: "completed" };
  try {
    const user: Item = { id: newId("it"), type: "userMessage", input };
    started(user);
    completed(user);
    if (!thread.summary.title) {
      const first = input.find((i) => i.type === "text");
      thread.summary.title = (first?.type === "text" ? first.text : "Untitled").replace(/\s+/g, " ").trim().slice(0, 80);
      store.append(threadId, { t: "thread", thread: thread.summary }); // lists show the title while the first turn runs
    }
    // Slash commands (e.g. /init) are shown as typed but sent to the model expanded.
    addMsg({ role: "user", content: await toParts(input.map((i) => (i.type === "text" ? { ...i, text: expandCommand(i.text) } : i)), cwd) });

    const request = input.filter((i) => i.type === "text").map((i) => i.text).join("\n");
    if (request.trim() === "/compact") {
      await compact(false, undefined);
      throw new CompactOnly();
    }
    for (let step = 0, retried = false; ; step++) {
      if (step >= (deps.maxSteps ?? 100)) throw new Error(`stopped after ${step} model calls in one turn`);
      const window = deps.info?.contextWindow;
      if (window && (thread.usage.contextUsed ?? 0) > window * COMPACT_AT && thread.messages.length > 2) await compact(true, request);
      let reply: Extract<Msg, { role: "assistant" }>;
      try {
        reply = await callModel();
      } catch (e) {
        // The request did not fit: compact once and try again.
        if (retried || signal.aborted || !isContextOverflow(e) || thread.messages.length <= 2) throw e;
        retried = true;
        await compact(true, request);
        continue;
      }
      addMsg(reply);
      if (!reply.toolCalls.length) break;
      const images: Part[] = [];
      for (const call of reply.toolCalls) {
        signal.throwIfAborted();
        const r = await runTool(call);
        addMsg({ role: "tool", callId: call.id, name: call.name, output: r.output });
        images.push(...(r.images ?? []));
      }
      if (images.length) addMsg({ role: "user", content: images });
    }
  } catch (e) {
    if (e instanceof CompactOnly) {
      result = { turnId, status: "completed" };
    } else result = signal.aborted || e instanceof TurnAborted
      ? { turnId, status: "interrupted" }
      : { turnId, status: "failed", error: (e as Error).message };
    if (result.error) emit("error", { threadId, message: result.error, retrying: false });
    if (!(e instanceof CompactOnly)) answerDanglingCalls(thread, addMsg, result.status);
  }

  thread.summary.updatedAt = new Date().toISOString();
  store.append(threadId, { t: "thread", thread: thread.summary });
  store.append(threadId, { t: "turn", ...result });
  emit("turn/completed", { threadId, ...result });
  return result;
}

/** Every provider rejects a history where a tool call has no result, so give unanswered calls one. */
function answerDanglingCalls(thread: Thread, addMsg: (m: Msg) => void, status: string) {
  const i = thread.messages.findLastIndex((m) => m.role === "assistant");
  const last = thread.messages[i];
  if (last?.role !== "assistant") return;
  const answered = new Set(thread.messages.slice(i + 1).flatMap((m) => (m.role === "tool" ? [m.callId] : [])));
  for (const c of last.toolCalls) {
    if (!answered.has(c.id)) addMsg({ role: "tool", callId: c.id, name: c.name, output: `error: not run, turn ${status}` });
  }
}

const IMAGE_TYPES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };
const MAX_FILE_BYTES = 256 * 1024;

async function toParts(input: UserInput[], cwd: string): Promise<Part[]> {
  return Promise.all(input.map(async (i): Promise<Part> => {
    if (i.type === "text") return { type: "text", text: i.text };
    const path = resolve(cwd, i.path);
    const buf = await readFile(path).catch(() => { throw new Error(`cannot read ${i.path}`); });
    if (i.type === "image") {
      const mime = IMAGE_TYPES[extname(path).toLowerCase()];
      if (!mime) throw new Error(`unsupported image type: ${i.path} (png, jpg, gif, webp)`);
      return { type: "image", mime, data: buf.toString("base64") };
    }
    const cut = buf.length > MAX_FILE_BYTES;
    const body = buf.subarray(0, MAX_FILE_BYTES).toString("utf8");
    return { type: "text", text: `<file path="${i.path}"${cut ? ` truncated="first ${MAX_FILE_BYTES} bytes"` : ""}>\n${body}\n</file>` };
  }));
}
