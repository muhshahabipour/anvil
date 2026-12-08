// Shared data shapes that cross the client <-> core boundary.
import { z } from "zod";

export const SandboxMode = z.enum(["read-only", "workspace-write", "full-access"]);
export const ApprovalPolicy = z.enum(["untrusted", "on-request", "never"]);
export const ReasoningEffort = z.enum(["low", "medium", "high"]);
export const WireApi = z.enum(["chat", "responses", "anthropic"]);

export const ModelInfo = z.object({
  contextWindow: z.number().int().positive().optional(),
  maxOutputTokens: z.number().int().positive().optional(),
  supportsTools: z.boolean().default(true),
  supportsImages: z.boolean().default(false),
  supportsReasoning: z.boolean().default(false),
});

export const ProviderConfig = z.object({
  name: z.string().min(1),
  baseUrl: z.url(),
  wireApi: WireApi,
  // A reference to where the key lives ("env:VAR", or "app:<name>" for keys the desktop app stores with DPAPI), never the key itself.
  apiKeyRef: z.string().optional(),
  headers: z.record(z.string(), z.string()).default({}),
  maxRetries: z.number().int().min(0).max(10).default(4),
  streamIdleTimeoutMs: z.number().int().positive().default(300_000),
  toolShim: z.boolean().default(false),
  models: z.record(z.string(), ModelInfo).default({}),
});

export const McpServerConfig = z.union([
  z.object({
    command: z.string().min(1),
    args: z.array(z.string()).default([]),
    envRef: z.record(z.string(), z.string()).default({}),
  }),
  z.object({ url: z.url(), bearerTokenRef: z.string().optional() }),
]);

export const Profile = z.object({
  modelProvider: z.string().optional(),
  model: z.string().optional(),
  reasoningEffort: ReasoningEffort.optional(),
  approvalPolicy: ApprovalPolicy.optional(),
  sandboxMode: SandboxMode.optional(),
});

export const Config = z.object({
  modelProvider: z.string().min(1),
  model: z.string().min(1),
  reasoningEffort: ReasoningEffort.default("medium"),
  approvalPolicy: ApprovalPolicy.default("on-request"),
  sandboxMode: SandboxMode.default("workspace-write"),
  providers: z.record(z.string(), ProviderConfig),
  profiles: z.record(z.string(), Profile).default({}),
  mcpServers: z.record(z.string(), McpServerConfig).default({}),
  /** Enables the web_search tool. searxng needs `url`; brave and tavily need `apiKeyRef`. */
  webSearch: z.object({
    provider: z.enum(["brave", "tavily", "searxng"]),
    apiKeyRef: z.string().optional(),
    url: z.url().optional(),
  }).optional(),
}).refine((c) => c.modelProvider in c.providers, {
  message: "modelProvider must name an entry in providers",
  path: ["modelProvider"],
});

export const UserInput = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), text: z.string() }),
  z.object({ type: z.literal("file"), path: z.string().min(1) }),
  z.object({ type: z.literal("image"), path: z.string().min(1) }),
]);

export const ThreadSummary = z.object({
  id: z.string(),
  title: z.string(),
  cwd: z.string(),
  model: z.string(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  archived: z.boolean(),
  // Set when the thread works in its own git worktree instead of the folder the user picked.
  worktree: z.object({ branch: z.string(), repoRoot: z.string(), base: z.string() }).optional(),
});

export const TokenUsage = z.object({
  input: z.number().int().nonnegative(),
  cachedInput: z.number().int().nonnegative(),
  output: z.number().int().nonnegative(),
  reasoning: z.number().int().nonnegative(),
  // Tokens in the latest request (input + output): how full the context window is now.
  contextUsed: z.number().int().nonnegative().optional(),
  contextWindow: z.number().int().positive().optional(),
});

export const FileChange = z.object({
  path: z.string(),
  kind: z.enum(["add", "modify", "delete", "rename"]),
  movePath: z.string().optional(),
  unifiedDiff: z.string(),
});

export const PlanStep = z.object({
  step: z.string(),
  status: z.enum(["pending", "in_progress", "completed"]),
});

const itemBase = { id: z.string() };

// Everything that appears in a thread's timeline.
export const Item = z.discriminatedUnion("type", [
  z.object({ ...itemBase, type: z.literal("userMessage"), input: z.array(UserInput) }),
  z.object({ ...itemBase, type: z.literal("agentMessage"), text: z.string() }),
  z.object({ ...itemBase, type: z.literal("reasoning"), text: z.string() }),
  z.object({ ...itemBase, type: z.literal("plan"), steps: z.array(PlanStep) }),
  z.object({
    ...itemBase,
    type: z.literal("commandExecution"),
    command: z.array(z.string()).min(1),
    cwd: z.string(),
    status: z.enum(["running", "completed", "failed", "declined"]),
    exitCode: z.number().int().optional(),
    output: z.string().default(""),
  }),
  z.object({
    ...itemBase,
    type: z.literal("fileChange"),
    changes: z.array(FileChange),
    status: z.enum(["pending", "applied", "failed", "declined"]),
  }),
  z.object({
    ...itemBase,
    type: z.literal("mcpToolCall"),
    server: z.string(),
    tool: z.string(),
    arguments: z.unknown(),
    status: z.enum(["running", "completed", "failed"]),
    result: z.unknown().optional(),
  }),
  z.object({ ...itemBase, type: z.literal("webSearch"), query: z.string() }),
  // The history before this point was replaced by `summary` to fit the model's context window.
  z.object({ ...itemBase, type: z.literal("contextCompaction"), summary: z.string(), auto: z.boolean() }),
]);

export const ApprovalDecision = z.enum(["approve", "approve_for_session", "deny", "abort"]);

export type SandboxMode = z.infer<typeof SandboxMode>;
export type ApprovalPolicy = z.infer<typeof ApprovalPolicy>;
export type ProviderConfig = z.infer<typeof ProviderConfig>;
export type Config = z.infer<typeof Config>;
export type UserInput = z.infer<typeof UserInput>;
export type ThreadSummary = z.infer<typeof ThreadSummary>;
export type TokenUsage = z.infer<typeof TokenUsage>;
export type FileChange = z.infer<typeof FileChange>;
export type Item = z.infer<typeof Item>;
export type ApprovalDecision = z.infer<typeof ApprovalDecision>;
