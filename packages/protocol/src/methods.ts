// The method tables: the single source of truth for what clients and core may say to each other.
import { z } from "zod";
import {
  ApprovalDecision, ApprovalPolicy, Config, FileChange, Item, ReasoningEffort,
  SandboxMode, ThreadSummary, TokenUsage, UserInput,
} from "./model.ts";

export const PROTOCOL_VERSION = 1;

const empty = z.object({});
const threadId = z.string().min(1);
const turnId = z.string().min(1);

/** Client -> core requests. */
export const clientRequests = {
  "initialize": {
    params: z.object({
      clientName: z.string(),
      clientVersion: z.string(),
      protocolVersion: z.literal(PROTOCOL_VERSION),
    }),
    result: z.object({ serverVersion: z.string(), protocolVersion: z.number(), configPath: z.string() }),
  },
  // config is null on first run (no config.toml yet) or when the file is invalid (then error says why).
  "config/read": { params: empty, result: z.object({ config: Config.nullable(), path: z.string(), error: z.string().optional() }) },
  "config/write": { params: z.object({ config: Config }), result: empty },
  "provider/test": {
    params: z.object({ provider: z.string() }),
    result: z.object({
      ok: z.boolean(),
      latencyMs: z.number().nonnegative(),
      streaming: z.boolean(),
      tools: z.boolean(),
      images: z.boolean(),
      error: z.string().optional(),
    }),
  },
  "provider/listModels": {
    params: z.object({ provider: z.string() }),
    result: z.object({ models: z.array(z.string()) }),
  },
  "thread/start": {
    params: z.object({
      /** Omit for a chat without a project: the thread gets its own empty folder in the app's data. */
      cwd: z.string().min(1).optional(),
      profile: z.string().optional(),
      model: z.string().optional(),
      reasoningEffort: ReasoningEffort.optional(),
      sandboxMode: SandboxMode.optional(),
      approvalPolicy: ApprovalPolicy.optional(),
      /** Work in a new git worktree (own branch) so parallel threads never touch each other's files. */
      worktree: z.boolean().default(false),
    }),
    result: z.object({ thread: ThreadSummary }),
  },
  /** Bring a worktree thread's changes (committed or not) into the original repo's working tree. */
  "worktree/apply": {
    params: z.object({ threadId }),
    result: z.object({ files: z.array(z.string()), conflicts: z.array(z.string()) }),
  },
  "thread/resume": {
    params: z.object({ threadId }),
    result: z.object({ thread: ThreadSummary, items: z.array(Item) }),
  },
  "thread/fork": {
    params: z.object({ threadId, fromItemId: z.string().optional() }),
    result: z.object({ thread: ThreadSummary }),
  },
  "thread/list": {
    params: z.object({
      cursor: z.string().optional(),
      limit: z.number().int().min(1).max(200).default(50),
      query: z.string().optional(),
      archived: z.boolean().default(false),
    }),
    result: z.object({ threads: z.array(ThreadSummary), nextCursor: z.string().optional() }),
  },
  "thread/archive": { params: z.object({ threadId, archived: z.boolean().default(true) }), result: empty },
  /** A file the user attached in the composer (bytes as base64): kept under the data folder, returned as a path to send as input. */
  "attachment/save": { params: z.object({ name: z.string().min(1).max(255), data: z.string().min(1) }), result: z.object({ path: z.string(), kind: z.enum(["image", "file"]) }) },
  /** A saved image as a data: URL, for the thumbnail in the thread. Only files under the attachments folder. */
  "attachment/read": { params: z.object({ path: z.string().min(1) }), result: z.object({ dataUrl: z.string() }) },
  "thread/rename": { params: z.object({ threadId, title: z.string().trim().min(1).max(200) }), result: empty },
  /** Removes the thread's history for good (not the project's files; a chat without a project loses its private folder too). */
  "thread/delete": { params: z.object({ threadId }), result: empty },
  "turn/start": {
    params: z.object({
      threadId,
      input: z.array(UserInput).min(1),
      // Per-turn overrides, e.g. the composer's mode and model pickers.
      model: z.string().optional(),
      reasoningEffort: ReasoningEffort.optional(),
      sandboxMode: SandboxMode.optional(),
      approvalPolicy: ApprovalPolicy.optional(),
    }),
    result: z.object({ turnId }),
  },
  "turn/steer": { params: z.object({ threadId, turnId, input: z.array(UserInput).min(1) }), result: empty },
  "turn/interrupt": { params: z.object({ threadId, turnId }), result: empty },
  /** Put back the files a turn changed with apply_patch (the latest such turn if turnId is omitted). */
  "turn/undo": {
    params: z.object({ threadId, turnId: turnId.optional() }),
    result: z.object({ turnId: z.string(), restored: z.array(z.string()), skipped: z.array(z.string()) }),
  },
  "diff/get": { params: z.object({ threadId }), result: z.object({ changes: z.array(FileChange) }) },
  /** Undo the thread's change to one file, or one hunk of it (index into that change's unified diff). */
  "diff/revert": {
    params: z.object({ threadId, path: z.string().min(1), hunk: z.number().int().nonnegative().optional() }),
    result: empty,
  },
  /** Commit only the files this thread changed. Without a message the model writes one. */
  "git/commit": {
    params: z.object({ threadId, message: z.string().optional() }),
    result: z.object({ sha: z.string(), message: z.string(), files: z.array(z.string()) }),
  },
  /** Push the thread's branch and open a pull request with the GitHub CLI. */
  "git/pr": {
    params: z.object({ threadId, title: z.string().optional(), body: z.string().optional(), draft: z.boolean().default(true) }),
    result: z.object({ url: z.string() }),
  },
  "mcp/list": {
    params: empty,
    result: z.object({
      servers: z.array(z.object({
        name: z.string(),
        status: z.enum(["starting", "ready", "failed", "needs_login"]),
        tools: z.array(z.string()),
        error: z.string().optional(),
      })),
    }),
  },
  "mcp/login": { params: z.object({ server: z.string() }), result: z.object({ authUrl: z.url().optional() }) },
  "skills/list": {
    params: z.object({ cwd: z.string().min(1).optional() }),
    result: z.object({
      skills: z.array(z.object({ name: z.string(), description: z.string(), path: z.string() })),
    }),
  },
} as const;

/** Core -> client requests: the core blocks until the user decides. */
export const serverRequests = {
  "approval/exec": {
    params: z.object({
      threadId, turnId, itemId: z.string(),
      command: z.array(z.string()).min(1),
      cwd: z.string(),
      reason: z.string().optional(),
    }),
    result: z.object({ decision: ApprovalDecision }),
  },
  "approval/mcp": {
    params: z.object({
      threadId, turnId, itemId: z.string(),
      server: z.string(),
      tool: z.string(),
      arguments: z.unknown(),
      reason: z.string().optional(),
    }),
    result: z.object({ decision: ApprovalDecision }),
  },
  "approval/patch": {
    params: z.object({
      threadId, turnId, itemId: z.string(),
      changes: z.array(FileChange).min(1),
      reason: z.string().optional(),
    }),
    result: z.object({ decision: ApprovalDecision }),
  },
} as const;

/** Core -> client notifications (no reply). */
export const serverNotifications = {
  "item/started": z.object({ threadId, turnId, item: Item }),
  "item/delta": z.object({
    threadId, turnId, itemId: z.string(),
    stream: z.enum(["text", "stdout", "stderr"]),
    delta: z.string(),
  }),
  "item/completed": z.object({ threadId, turnId, item: Item }),
  "turn/completed": z.object({
    threadId, turnId,
    status: z.enum(["completed", "interrupted", "failed"]),
    error: z.string().optional(),
  }),
  "thread/tokenUsage": z.object({ threadId, usage: TokenUsage }),
  "error": z.object({ threadId: z.string().optional(), message: z.string(), retrying: z.boolean() }),
} as const;

export type ClientMethod = keyof typeof clientRequests;
export type ServerMethod = keyof typeof serverRequests;
export type NotificationMethod = keyof typeof serverNotifications;

/** What a sender writes (defaults may be omitted). */
export type ParamsIn<M extends ClientMethod> = z.input<(typeof clientRequests)[M]["params"]>;
/** What a receiver gets after validation (defaults filled in). */
export type Params<M extends ClientMethod> = z.output<(typeof clientRequests)[M]["params"]>;
export type Result<M extends ClientMethod> = z.output<(typeof clientRequests)[M]["result"]>;
export type ServerParams<M extends ServerMethod> = z.output<(typeof serverRequests)[M]["params"]>;
export type ServerResult<M extends ServerMethod> = z.output<(typeof serverRequests)[M]["result"]>;
export type Notification<M extends NotificationMethod> = z.output<(typeof serverNotifications)[M]>;
