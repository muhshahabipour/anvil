// anvil app-server: the protocol endpoint both the desktop app and the VS Code extension talk to over stdio.
import {
  ErrorCode, PROTOCOL_VERSION, ProtocolError, coreSide, decode, encodeError, encodeNotification, encodeRequest,
  encodeResult, parseServerResult, type ApprovalDecision, type ClientMethod, type Config, type FileChange,
  type Params, type Result,
} from "@anvil/protocol";
import { existsSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { runTurn, Thread, type ApprovalRequest } from "./agent.ts";
import { loadConfig, resolveModel, resolveSecret, stringifyConfig } from "./config.ts";
import { findSkills } from "./context.ts";
import { commitMessage, commitThread, createPr, revertFile, undoTurn } from "./git.ts";
import { McpManager } from "./mcp.ts";
import { createProvider, testProvider } from "./providers/index.ts";
import { newId, Store } from "./store.ts";
import { defaultTools } from "./tools/index.ts";
import { applyWorktree, createWorktree } from "./worktree.ts";
import type { Emit } from "./types.ts";

type Overrides = Partial<Pick<Params<"thread/start">, "profile" | "model" | "reasoningEffort" | "sandboxMode" | "approvalPolicy">>;
type Live = { thread: Thread; overrides: Overrides; running?: { turnId: string; ac: AbortController } };
type Handlers = { [M in ClientMethod]?: (p: Params<M>) => Promise<Result<M>> };

const MAX_ATTACHMENT = 10_000_000;
const IMAGE_MIME: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };

export class AppServer {
  private cfg: Config | null = null;
  private mcp: McpManager | undefined; // started with the first config load, restarted when config changes
  private cfgError: string | undefined;
  private readonly live = new Map<string, Live>();
  private readonly pending = new Map<string, (result: unknown) => void>();
  private nextId = 1;
  private readonly store: Store;
  private readonly write: (s: string) => void;
  private readonly opts: { configPath: string; dataDir: string; version: string };

  constructor(write: (s: string) => void, opts: { configPath: string; dataDir: string; version: string }) {
    this.write = write;
    this.opts = opts;
    this.store = new Store(opts.dataDir);
  }

  handleLine(line: string) {
    let m;
    try {
      m = decode(line, coreSide);
    } catch (e) {
      if (e instanceof ProtocolError) this.write(encodeError(e));
      return;
    }
    if (m.kind === "response" || m.kind === "error") {
      const done = this.pending.get(String(m.id));
      this.pending.delete(String(m.id));
      done?.(m.kind === "response" ? m.result : undefined);
      return;
    }
    if (m.kind !== "request") return;
    const { id, method, params } = m;
    const h = (this.handlers as Record<string, ((p: unknown) => Promise<unknown>) | undefined>)[method];
    if (!h) {
      this.write(encodeError(new ProtocolError(ErrorCode.MethodNotFound, `${method} is not available yet`, id)));
      return;
    }
    h(params).then(
      (r) => this.write(encodeResult(id, r)),
      (e: Error) => this.write(encodeError(new ProtocolError(
        e instanceof ProtocolError ? e.code : ErrorCode.InternalError, e.message, id))),
    );
  }

  /** Stop every running turn and MCP server, e.g. when the client goes away. */
  async shutdown() {
    for (const l of this.live.values()) l.running?.ac.abort();
    await this.mcp?.close();
  }

  private mcpFor(cfg: Config): McpManager {
    this.mcp ??= new McpManager(cfg.mcpServers, (l) => process.stderr.write(l + "\n"));
    return this.mcp;
  }

  private emit: Emit = (method, params) => this.write(encodeNotification(method, params));

  private approve = (req: ApprovalRequest): Promise<ApprovalDecision> => new Promise((done) => {
    const id = `s${this.nextId++}`;
    const signal = this.live.get(req.params.threadId)?.running?.ac.signal;
    const finish = (d: ApprovalDecision) => {
      this.pending.delete(id);
      signal?.removeEventListener("abort", onAbort);
      done(d);
    };
    const onAbort = () => finish("abort"); // interrupt while the question is open
    signal?.addEventListener("abort", onAbort, { once: true });
    this.pending.set(id, (r) => {
      try {
        finish(parseServerResult(req.method, r).decision);
      } catch {
        finish("deny"); // a malformed or error answer never approves
      }
    });
    this.write(encodeRequest(id, req.method, req.params));
  });

  private async config(): Promise<Config> {
    if (this.cfg) return this.cfg;
    try {
      this.cfg = await loadConfig(this.opts.configPath);
      this.cfgError = undefined;
      return this.cfg;
    } catch (e) {
      this.cfgError = (e as Error).message;
      throw new Error(existsSync(this.opts.configPath) ? this.cfgError : "No provider is configured yet. Open Settings to add one.");
    }
  }

  private liveThread(threadId: string): Live {
    let l = this.live.get(threadId);
    if (!l) this.live.set(threadId, (l = { thread: Thread.resume(this.store, threadId), overrides: {} }));
    return l;
  }

  private handlers: Handlers = {
    initialize: async () => ({ serverVersion: this.opts.version, protocolVersion: PROTOCOL_VERSION, configPath: this.opts.configPath }),

    "config/read": async () => {
      this.cfg = null; // always re-read: the user may have edited the file by hand
      const config = await this.config().catch(() => null);
      const broken = !config && this.cfgError && existsSync(this.opts.configPath);
      return { config, path: this.opts.configPath, ...(broken ? { error: this.cfgError } : {}) };
    },

    "config/write": async ({ config }) => {
      await mkdir(dirname(this.opts.configPath), { recursive: true });
      await writeFile(this.opts.configPath, stringifyConfig(config));
      this.cfg = config;
      void this.mcp?.close();
      this.mcp = undefined;
      return {};
    },

    "provider/test": async ({ provider }) => {
      const cfg = await this.config();
      // A non-default provider is tested with its first configured model, if it lists any.
      const model = provider === cfg.modelProvider ? cfg.model : Object.keys(cfg.providers[provider]?.models ?? {})[0];
      const sel = resolveModel(cfg, { provider, model });
      return testProvider(createProvider(sel.provider, resolveSecret(sel.provider.apiKeyRef)), sel.model, sel.info);
    },

    "provider/listModels": async ({ provider }) => {
      const sel = resolveModel(await this.config(), { provider });
      return { models: await createProvider(sel.provider, resolveSecret(sel.provider.apiKeyRef)).listModels(AbortSignal.timeout(30_000)) };
    },

    "thread/start": async (p) => {
      const { cwd: given, worktree: isolate, ...overrides } = p;
      const id = newId("th");
      const cwd = given ? resolve(given) : join(this.opts.dataDir, "chats", id); // no project: a private empty folder
      if (!given) await mkdir(cwd, { recursive: true });
      if (!existsSync(cwd) || !statSync(cwd).isDirectory()) throw new Error(`not a folder: ${cwd}`);
      const sel = resolveModel(await this.config(), overrides);
      const wt = given && isolate ? await createWorktree(cwd, this.opts.dataDir, id) : undefined;
      const thread = Thread.create(this.store, { id, cwd: wt?.cwd ?? cwd, model: sel.model,
        ...(wt ? { worktree: { branch: wt.branch, repoRoot: wt.repoRoot, base: wt.base } } : {}) });
      this.live.set(thread.summary.id, { thread, overrides });
      return { thread: thread.summary };
    },

    "thread/resume": async ({ threadId }) => {
      const l = this.liveThread(threadId);
      return { thread: l.thread.summary, items: l.thread.items };
    },

    "thread/list": async (p) => ({ threads: this.store.list(p) }),

    "attachment/save": async ({ name, data }) => {
      const buf = Buffer.from(data, "base64");
      if (!buf.length || buf.length > MAX_ATTACHMENT) throw new Error(`attachments must be 1 byte to ${MAX_ATTACHMENT / 1e6} MB`);
      const file = basename(name).replace(/[^\p{L}\p{N}._ -]/gu, "_").slice(0, 120) || "file";
      const kind = IMAGE_MIME[extname(file).toLowerCase()] ? "image" : "file";
      if (kind === "file" && buf.subarray(0, 8192).includes(0)) throw new Error(`${file} is not a text file; attach an image (png, jpg, gif, webp) or a text file`);
      const path = join(this.opts.dataDir, "uploads", randomBytes(6).toString("hex"), file);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, buf);
      return { path, kind };
    },

    "attachment/read": async ({ path }) => {
      const mime = IMAGE_MIME[extname(path).toLowerCase()];
      const rel = relative(join(this.opts.dataDir, "uploads"), resolve(path));
      if (!mime || rel.startsWith("..") || resolve(rel) === rel) throw new Error("not an attachment");
      return { dataUrl: `data:${mime};base64,${(await readFile(resolve(path))).toString("base64")}` };
    },

    "thread/rename": async ({ threadId, title }) => {
      const l = this.liveThread(threadId);
      l.thread.summary.title = title;
      this.store.append(threadId, { t: "thread", thread: l.thread.summary });
      return {};
    },

    "thread/delete": async ({ threadId }) => {
      const l = this.liveThread(threadId);
      l.running?.ac.abort();
      this.live.delete(threadId);
      const chats = join(this.opts.dataDir, "chats");
      const { cwd } = l.thread.summary;
      if (dirname(cwd) === chats) await rm(cwd, { recursive: true, force: true }); // only a no-project chat's own folder
      this.store.remove(threadId);
      return {};
    },

    "thread/archive": async ({ threadId, archived }) => {
      const l = this.liveThread(threadId);
      l.thread.summary.archived = archived;
      this.store.append(threadId, { t: "thread", thread: l.thread.summary });
      return {};
    },

    "turn/start": async ({ threadId, input, ...turnOverrides }) => {
      const l = this.liveThread(threadId);
      if (l.running) throw new Error("a turn is already running in this thread; interrupt it first");
      const o = { ...l.overrides, ...stripUndefined(turnOverrides) };
      const sel = resolveModel(await this.config(), { ...o, model: o.model ?? l.thread.summary.model });
      const provider = createProvider(sel.provider, resolveSecret(sel.provider.apiKeyRef)); // fails here, before the turn, on a missing key
      const mcpTools = await this.mcpFor(await this.config()).tools();
      const running = { turnId: newId("tu"), ac: new AbortController() };
      l.running = running;
      void runTurn(l.thread, input, {
        store: this.store, provider, model: sel.model, info: sel.info, turnId: running.turnId,
        reasoningEffort: o.reasoningEffort ?? sel.reasoningEffort,
        policy: { sandboxMode: o.sandboxMode ?? sel.sandboxMode, approvalPolicy: o.approvalPolicy ?? sel.approvalPolicy },
        tools: [...defaultTools(sel.info, (await this.config()).webSearch, this.opts.dataDir), ...mcpTools], home: this.opts.dataDir, emit: this.emit, approve: this.approve, signal: running.ac.signal,
      }).finally(() => {
        if (l.running === running) l.running = undefined;
      });
      return { turnId: running.turnId };
    },

    "turn/interrupt": async ({ threadId, turnId }) => {
      const r = this.live.get(threadId)?.running;
      if (r?.turnId === turnId) r.ac.abort();
      return {};
    },

    "worktree/apply": async ({ threadId }) => {
      const t = this.liveThread(threadId).thread.summary;
      if (!t.worktree) throw new Error("this thread does not use a worktree");
      return applyWorktree(t.cwd, t.worktree.repoRoot, t.worktree.base);
    },

    "turn/undo": async ({ threadId, turnId }) => {
      const l = this.liveThread(threadId);
      if (l.running) throw new Error("wait for the running turn to finish");
      return undoTurn(this.store, l.thread, turnId);
    },

    "diff/revert": async ({ threadId, path, hunk }) => {
      const l = this.liveThread(threadId);
      if (l.running) throw new Error("wait for the running turn to finish");
      await revertFile(this.store, l.thread, path, hunk);
      return {};
    },

    "git/commit": async ({ threadId, message }) => {
      const l = this.liveThread(threadId);
      const sel = resolveModel(await this.config(), { ...l.overrides, model: l.overrides.model ?? l.thread.summary.model });
      const writeMessage = (diff: string) => commitMessage(createProvider(sel.provider, resolveSecret(sel.provider.apiKeyRef)), sel.model, diff);
      return commitThread(l.thread, message, writeMessage);
    },

    "git/pr": async ({ threadId, title, body, draft }) =>
      createPr(this.liveThread(threadId).thread, { ...(title ? { title } : {}), ...(body ? { body } : {}), draft }),

    "skills/list": async ({ cwd }) => ({ skills: findSkills(resolve(cwd ?? this.opts.dataDir), this.opts.dataDir) }),

    "mcp/list": async () => ({ servers: await this.mcpFor(await this.config()).list() }),

    "diff/get": async ({ threadId }) => {
      const changes: FileChange[] = this.liveThread(threadId).thread.items
        .flatMap((i) => (i.type === "fileChange" && i.status === "applied" ? i.changes : []));
      return { changes };
    },
  };
}

const stripUndefined = <T extends object>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
