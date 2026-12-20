// anvil                      interactive session in the terminal (cli.ts; needs a TTY)
// anvil exec "prompt"        run one turn headless (text to stdout, or --json events as JSONL)
// anvil providers test NAME  the settings screen's "Test connection", from the terminal
// anvil providers models NAME
import {
  AppServer, McpManager, createProvider, defaultTools, loadConfig, paths, resolveModel, resolveSecret, runTurn, Store, testProvider, Thread,
  type ApprovalRequest, type Emit,
} from "@anvil/core";
import { ApprovalPolicy, SandboxMode, type ApprovalDecision } from "@anvil/protocol";
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { lineSplitter } from "@anvil/protocol";
import { parseArgs } from "node:util";

const HELP = `usage:
  anvil [options] [prompt...]          interactive session (prompt: the first message)
  anvil exec [options] <prompt...>     one turn, no questions (prompt "-" or none: read stdin)
  anvil providers test <name> [-m model]
  anvil providers models <name>
  anvil app-server                     JSON-RPC 2.0 over stdio, for the desktop app and VS Code

options:
  -m, --model <id>       model to use        -p, --profile <name>  profile from config.toml
      --provider <name>  provider to use     -C, --cd <dir>        working directory
      --resume <id>      continue a thread       --json            print protocol events as JSONL
  -s, --sandbox <mode>   read-only | workspace-write | full-access
  -a, --ask-for-approval <policy>  untrusted | on-request | never
                         (approvals are asked on the terminal; without one, anything needing approval is denied)
      --config <path>    config file (default: ${paths().config})`;

const { values: o, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    model: { type: "string", short: "m" }, profile: { type: "string", short: "p" }, provider: { type: "string" },
    cd: { type: "string", short: "C" }, resume: { type: "string" }, json: { type: "boolean" },
    config: { type: "string" }, help: { type: "boolean", short: "h" },
    sandbox: { type: "string", short: "s" }, "ask-for-approval": { type: "string", short: "a" },
  },
});

export const VERSION = "0.1.10";
export type CliOptions = typeof o;
/** The interactive UI (tui.ts). Passed in by cli.ts only, so the app-server bundle in the hosts stays without it. */
export type Interactive = (o: CliOptions, prompt: string) => Promise<number>;
const COMMANDS = new Set(["exec", "providers", "app-server"]);

export async function main(interactive?: Interactive): Promise<number> {
  const [cmd, ...rest] = positionals;
  if (o.help) return console.log(HELP), 0;
  if (interactive && !COMMANDS.has(cmd ?? "")) {
    if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error("the interactive session needs a terminal; use anvil exec");
    return interactive(o, positionals.join(" "));
  }
  if (!cmd) return console.log(HELP), 2;

  if (cmd === "app-server") {
    // stdout carries protocol messages only; anything else goes to stderr.
    const server = new AppServer((s) => process.stdout.write(s), {
      configPath: o.config ?? paths().config, dataDir: paths().data, version: VERSION,
    });
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", lineSplitter((l) => server.handleLine(l)));
    await new Promise((done) => process.stdin.on("end", done));
    await server.shutdown();
    return 0;
  }

  const cfg = await loadConfig(o.config ?? paths().config);

  if (cmd === "providers") {
    const [sub, name] = rest;
    const sel = resolveModel(cfg, { provider: name, model: o.model });
    const provider = createProvider(sel.provider, resolveSecret(sel.provider.apiKeyRef));
    if (sub === "models") return console.log((await provider.listModels()).join("\n")), 0;
    if (sub === "test") {
      const r = await testProvider(provider, sel.model, sel.info);
      console.log(JSON.stringify({ provider: sel.providerName, model: sel.model, ...r }, null, 2));
      return r.ok ? 0 : 1;
    }
    throw new Error(`unknown providers subcommand "${sub ?? ""}"`);
  }
  if (cmd !== "exec") throw new Error(`unknown command "${cmd}"`);

  let prompt = rest.join(" ");
  if ((!prompt || prompt === "-") && !process.stdin.isTTY) prompt = (await process.stdin.toArray()).join("");
  if (!prompt.trim()) throw new Error("empty prompt");

  const store = new Store(paths().data);
  const resumed = o.resume ? Thread.resume(store, o.resume) : undefined;
  const sel = resolveModel(cfg, { profile: o.profile, provider: o.provider, model: o.model ?? resumed?.summary.model });
  const provider = createProvider(sel.provider, resolveSecret(sel.provider.apiKeyRef));
  const thread = resumed ?? Thread.create(store, { cwd: resolve(o.cd ?? process.cwd()), model: sel.model });

  const ac = new AbortController();
  process.once("SIGINT", () => ac.abort());
  const mcp = new McpManager(cfg.mcpServers, (l) => process.stderr.write(`\x1b[2m${l}\x1b[0m\n`));
  const result = await runTurn(thread, [{ type: "text", text: prompt }], {
    store, provider, model: sel.model, info: sel.info, reasoningEffort: sel.reasoningEffort,
    tools: [...defaultTools(sel.info, cfg.webSearch, paths().data), ...(await mcp.tools())],
    home: paths().data,
    policy: {
      sandboxMode: o.sandbox ? SandboxMode.parse(o.sandbox) : sel.sandboxMode,
      approvalPolicy: o["ask-for-approval"] ? ApprovalPolicy.parse(o["ask-for-approval"]) : sel.approvalPolicy,
    },
    approve: terminalApproval(),
    emit: o.json ? (m, params) => process.stdout.write(JSON.stringify({ method: m, params }) + "\n") : humanOutput(),
    signal: ac.signal,
  });
  await mcp.close();
  if (!o.json) process.stderr.write(`\n[thread ${thread.summary.id} · ${result.status}] resume with --resume ${thread.summary.id}\n`);
  return result.status === "completed" ? 0 : result.status === "interrupted" ? 130 : 1;
}

/** Ask y/a/n/q on the terminal. Needs an interactive stdin; otherwise every request is denied. */
function terminalApproval(): (req: ApprovalRequest) => Promise<ApprovalDecision> {
  return async (req) => {
    const what = req.method === "approval/exec" ? `run: ${req.params.command.at(-1)}\n   in: ${req.params.cwd}`
      : req.method === "approval/mcp" ? `call ${req.params.server}/${req.params.tool} with ${JSON.stringify(req.params.arguments)}`
        : `apply patch:\n${req.params.changes.map((c) => c.unifiedDiff).join("\n")}`;
    process.stderr.write(`\n\x1b[33m? Anvil wants to ${what}\x1b[0m${req.params.reason ? `\n   why: ${req.params.reason}` : ""}\n`);
    if (!process.stdin.isTTY) {
      process.stderr.write("  denied (no terminal to ask on; use -a never or -s full-access to decide up front)\n");
      return "deny";
    }
    const rl = createInterface({ input: process.stdin, output: process.stderr });
    try {
      const a = (await rl.question("  [y]es / [a]lways this session / [n]o / [q]uit turn: ")).trim().toLowerCase();
      return a === "y" ? "approve" : a === "a" ? "approve_for_session" : a === "q" ? "abort" : "deny";
    } finally {
      rl.close();
    }
  };
}

/** Answer text to stdout (pipeable), everything else to stderr. */
function humanOutput(): Emit {
  const reasoningItems = new Set<string>();
  return (method, p) => {
    if (method === "item/started") {
      const { item } = p as { item: { id: string; type: string; command?: string[]; status?: string } };
      if (item.type === "reasoning") reasoningItems.add(item.id);
      if (item.type === "commandExecution" && item.status === "running") process.stderr.write(`\n\x1b[36m$ ${item.command?.at(-1)}\x1b[0m\n`);
    } else if (method === "item/delta") {
      const d = p as { itemId: string; delta: string; stream: string };
      if (reasoningItems.has(d.itemId) || d.stream !== "text") process.stderr.write(`\x1b[2m${d.delta}\x1b[0m`);
      else process.stdout.write(d.delta);
    } else if (method === "item/completed") {
      const { item } = p as { item: { id: string; type: string; status?: string; exitCode?: number;
        changes?: { path: string; kind: string }[]; steps?: { step: string; status: string }[] } };
      if (reasoningItems.delete(item.id)) process.stderr.write("\n");
      if (item.type === "commandExecution") process.stderr.write(`\x1b[2m[${item.status}${item.exitCode !== undefined ? `, exit ${item.exitCode}` : ""}]\x1b[0m\n`);
      if (item.type === "fileChange") for (const c of item.changes ?? []) process.stderr.write(`  ${item.status} ${c.kind} ${c.path}\n`);
      if (item.type === "plan") for (const s of item.steps ?? []) process.stderr.write(`  ${s.status === "completed" ? "[x]" : s.status === "in_progress" ? "[>]" : "[ ]"} ${s.step}\n`);
    } else if (method === "error") {
      process.stderr.write(`\n! ${(p as { message: string }).message}\n`);
    }
  };
}

export function run(p: Promise<number>) {
  p.then((code) => { process.exitCode = code; }, (e: Error) => {
    process.stderr.write(`anvil: ${e.message}\n`);
    process.exitCode = 2;
  });
}
