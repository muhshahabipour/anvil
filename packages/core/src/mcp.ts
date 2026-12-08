// MCP client: connects the servers in config.toml and exposes their tools to the agent as mcp__<server>__<tool>.
import type { Config } from "@anvil/protocol";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { z } from "zod";
import { defineTool, TurnAborted, type Tool } from "./agent.ts";
import { resolveSecret } from "./config.ts";
import { newId } from "./store.ts";
import type { Part } from "./types.ts";

type McpTool = { name: string; description?: string; inputSchema: Record<string, unknown>; annotations?: { readOnlyHint?: boolean } };
type Server = {
  name: string;
  status: "starting" | "ready" | "failed" | "needs_login";
  error?: string;
  client?: Client;
  tools: McpTool[];
};

const CONNECT_MS = 30_000;
const CALL_MS = 120_000;

/** OpenAI-style tool names allow [a-zA-Z0-9_-]{1,64}. */
export const mcpToolName = (server: string, tool: string) =>
  `mcp__${server}__${tool}`.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64);

export class McpManager {
  private readonly servers = new Map<string, Server>();
  private readonly ready: Promise<void>;
  private readonly log: (line: string) => void;

  constructor(cfg: Config["mcpServers"], log: (line: string) => void = () => {}) {
    this.log = log;
    this.ready = Promise.all(Object.entries(cfg).map(([name, c]) => this.connect(name, c))).then(() => {});
  }

  private async connect(name: string, c: Config["mcpServers"][string]) {
    const s: Server = { name, status: "starting", tools: [] };
    this.servers.set(name, s);
    try {
      const transport = "command" in c
        ? new StdioClientTransport({
          command: c.command,
          args: c.args,
          // The SDK passes only a safe default environment; add the server's secrets on top.
          env: { ...getDefaultEnvironment(), ...Object.fromEntries(Object.entries(c.envRef).map(([k, ref]) => [k, resolveSecret(ref) ?? ""])) },
          stderr: "pipe",
        })
        : new StreamableHTTPClientTransport(new URL(c.url), {
          requestInit: c.bearerTokenRef ? { headers: { authorization: `Bearer ${resolveSecret(c.bearerTokenRef)}` } } : {},
        });
      if (transport instanceof StdioClientTransport) transport.stderr?.on("data", (d) => this.log(`[mcp ${name}] ${String(d).trimEnd()}`));
      const client = new Client({ name: "anvil", version: "0.1.0" });
      await withTimeout(client.connect(transport), CONNECT_MS, `connecting to ${name}`);
      const tools: McpTool[] = [];
      let cursor: string | undefined;
      do {
        const page = await client.listTools(cursor ? { cursor } : {}, { timeout: CONNECT_MS });
        tools.push(...(page.tools as McpTool[]));
        cursor = page.nextCursor;
      } while (cursor);
      Object.assign(s, { client, tools, status: "ready" });
    } catch (e) {
      const msg = (e as Error).message;
      // shortcut: OAuth sign-in for remote servers is not implemented; bearer_token_ref covers token-based servers.
      Object.assign(s, { status: /401|unauthori[sz]ed/i.test(msg) ? "needs_login" : "failed", error: msg });
      this.log(`[mcp ${name}] ${msg}`);
    }
  }

  async list() {
    await this.ready;
    return [...this.servers.values()].map((s) => ({
      name: s.name, status: s.status, tools: s.tools.map((t) => t.name), ...(s.error ? { error: s.error } : {}),
    }));
  }

  /** Agent tools for every ready server. Read-only tools (per the server's own hint) skip approval. */
  async tools(): Promise<Tool[]> {
    await this.ready;
    return [...this.servers.values()].filter((s) => s.status === "ready").flatMap((s) => s.tools.map((t) => this.tool(s, t)));
  }

  private tool(s: Server, t: McpTool): Tool {
    const { $schema: _, ...schema } = t.inputSchema;
    return defineTool({
      name: mcpToolName(s.name, t.name),
      description: `[MCP ${s.name}] ${t.description ?? t.name}`.slice(0, 1024),
      parameters: { type: "object", properties: {}, ...schema },
      args: z.record(z.string(), z.unknown()),
      run: async (args, ctx) => {
        const id = newId("it");
        const p = ctx.policy;
        const ask = p.approvalPolicy === "untrusted" || (p.approvalPolicy !== "never" && p.sandboxMode !== "full-access" && !t.annotations?.readOnlyHint);
        ctx.started({ id, type: "mcpToolCall", server: s.name, tool: t.name, arguments: args, status: "running" });
        const done = (status: "completed" | "failed", result?: unknown) =>
          ctx.completed({ id, type: "mcpToolCall", server: s.name, tool: t.name, arguments: args, status, ...(result !== undefined ? { result } : {}) });
        if (ask && !ctx.session.paths.has(`mcp:${s.name}/${t.name}`)) {
          const d = await ctx.approveMcp(id, s.name, t.name, args);
          if (d === "abort") {
            done("failed", "aborted");
            throw new TurnAborted("aborted at approval");
          }
          if (d === "deny") {
            done("failed", "declined");
            return "The user declined this tool call.";
          }
          if (d === "approve_for_session") ctx.session.paths.add(`mcp:${s.name}/${t.name}`);
        }
        try {
          const r = await s.client!.callTool({ name: t.name, arguments: args }, undefined, { timeout: CALL_MS, signal: ctx.signal });
          const content = (r.content ?? []) as { type: string; text?: string; data?: string; mimeType?: string }[];
          const text = content.filter((c) => c.type === "text").map((c) => c.text).join("\n")
            || (r.structuredContent ? JSON.stringify(r.structuredContent) : "(no text output)");
          const images: Part[] = content.filter((c) => c.type === "image" && c.data && c.mimeType)
            .map((c) => ({ type: "image", mime: c.mimeType!, data: c.data! }));
          done(r.isError ? "failed" : "completed", text.slice(0, 20_000));
          return { output: (r.isError ? "error: " : "") + text.slice(0, 30_000), images };
        } catch (e) {
          done("failed", (e as Error).message);
          throw e;
        }
      },
    });
  }

  async close() {
    await this.ready.catch(() => {});
    await Promise.all([...this.servers.values()].map((s) => s.client?.close().catch(() => {})));
  }
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let t: NodeJS.Timeout;
  return Promise.race([p, new Promise<never>((_, reject) => (t = setTimeout(() => reject(new Error(`timed out ${what}`)), ms)))])
    .finally(() => clearTimeout(t));
}
