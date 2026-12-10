// The interactive session: finished items scroll up into the terminal's history (Ink's <Static>), the running turn,
// an approval question, the composer and a status line stay at the bottom. Node runs this file without a build
// step, and type stripping does not do JSX, hence createElement.
import type { ApprovalDecision, Item, ThreadSummary, TokenUsage, UserInput } from "@anvil/protocol";
import { Box, Static, Text, render, useApp, useInput, useStdout } from "ink";
import { createElement as h, useEffect, useRef, useState, type ReactNode } from "react";
import { readdirSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { Client, type Approval, type Note } from "./client.ts";
import { VERSION, type CliOptions } from "./commands.ts";
import { copyText } from "./clipboard.ts";
import { codeBlocks, detectStyle, diff, painter, renderItem, shownCommand, type Style } from "./render.ts";

export const MODES = {
  "read-only": { sandboxMode: "read-only", approvalPolicy: "on-request", hint: "reads freely, asks before edits and commands" },
  auto: { sandboxMode: "workspace-write", approvalPolicy: "on-request", hint: "edits the project, asks before unknown commands" },
  full: { sandboxMode: "full-access", approvalPolicy: "never", hint: "runs anything without asking, no sandbox" },
} as const;
export type Mode = keyof typeof MODES;

export const SLASH = {
  "/help": "this list",
  "/new": "start a new conversation",
  "/resume": "list recent conversations; /resume <id> opens one",
  "/model": "show the model; /model <id> switches",
  "/mode": "read-only | auto | full",
  "/copy": "copy the last reply; /copy code copies its last code block",
  "/diff": "everything this conversation changed",
  "/undo": "put back the files the last turn changed",
  "/review": "review uncommitted changes (/review <branch>)",
  "/init": "write an AGENTS.md for this project",
  "/compact": "summarize the conversation to free context",
  "/status": "model, mode, folder, context used",
  "/quit": "exit",
} as const;
// Sent to the model as text; the server expands them.
const SERVER_SIDE = new Set(["/review", "/init", "/compact"]);

/** "fix @src/a.ts please" -> the text plus a file input per @path (as the desktop composer does). */
export function toInput(text: string): UserInput[] {
  const files: UserInput[] = [...text.matchAll(/(?:^|\s)@([^\s]+)/g)].map((m) => ({ type: "file", path: m[1]! }));
  return [{ type: "text", text }, ...files];
}

/** Completes the word at the end of `text`: an @path from `cwd`, or a slash command. Returns the new text and the choices. */
export function complete(text: string, cwd: string): { text: string; choices: string[] } {
  if (/^\/\S*$/.test(text)) {
    const choices = Object.keys(SLASH).filter((c) => c.startsWith(text));
    return { text: choices.length === 1 ? choices[0]! + " " : commonPrefix(choices, text), choices };
  }
  const m = /(?:^|\s)@([^\s]*)$/.exec(text);
  if (!m) return { text, choices: [] };
  const typed = m[1]!;
  const dir = typed.endsWith("/") ? typed : dirname(typed) === "." && !typed.startsWith("./") ? "" : dirname(typed) + "/";
  const base = typed.endsWith("/") ? "" : basename(typed);
  let entries: { name: string; dir: boolean }[] = [];
  try {
    entries = readdirSync(resolve(cwd, dir || "."), { withFileTypes: true })
      .filter((e) => e.name.startsWith(base) && (base.startsWith(".") || !e.name.startsWith(".")) && e.name !== "node_modules")
      .map((e) => ({ name: e.name, dir: e.isDirectory() }));
  } catch { /* not a folder: nothing to offer */ }
  const choices = entries.map((e) => dir + e.name + (e.dir ? "/" : "")).sort();
  const head = text.slice(0, text.length - typed.length);
  return { text: head + (choices.length === 1 ? choices[0]! : commonPrefix(choices, typed)), choices };
}
const commonPrefix = (xs: string[], fallback: string) =>
  xs.length ? xs.reduce((a, b) => { let i = 0; while (i < a.length && a[i] === b[i]) i++; return a.slice(0, i); }) : fallback;

type Line = { key: string; text: string };
const tilde = (path: string) => (process.env.HOME && path.startsWith(process.env.HOME) ? "~" + path.slice(process.env.HOME.length) : path);
type Ask = { req: Approval; answer: (d: ApprovalDecision) => void };

function approvalText(a: Approval, p: ReturnType<typeof painter>): string {
  if (a.method === "approval/exec") {
    return `${p.bold("Run this command?")}\n  ${p.bold("$ " + shownCommand(a.params.command))}\n  ${p.gray("in " + tilde(a.params.cwd))}`
      + (a.params.reason ? `\n  ${p.gray("why: " + a.params.reason)}` : "");
  }
  if (a.method === "approval/mcp") {
    return `${p.bold(`Call ${a.params.server}.${a.params.tool}?`)}\n  ${p.gray(JSON.stringify(a.params.arguments).slice(0, 300))}`;
  }
  return `${p.bold("Apply these changes?")}${a.params.reason ? `  ${p.gray(a.params.reason)}` : ""}\n`
    + a.params.changes.map((c) => `  ${p.bold(c.path)}\n` + diff(c.unifiedDiff, p, 30).split("\n").map((l) => "  " + l).join("\n")).join("\n");
}

export type AppProps = { client: Client; opts: CliOptions; prompt: string; style?: Style; onFail?: (message: string) => void; onThread?: (id: string) => void; copy?: typeof copyText };

export function App({ client, opts, prompt, style = detectStyle(), onThread, onFail, copy = copyText }: AppProps): ReactNode {
  const { exit } = useApp();
  const { stdout } = useStdout();
  const width = Math.max(40, (stdout.columns || 80) - 2);
  const p = painter(style);

  const [lines, setLines] = useState<Line[]>([]);
  const [live, setLive] = useState<Item[]>([]);
  const [thread, setThread] = useState<ThreadSummary>();
  // Like the composer line: key handlers read these from refs, since a key can arrive before the render that shows them.
  const [turnId, setTurnState] = useState<string>();
  const turnRef = useRef<string>(undefined);
  const setTurnId = (id?: string) => { turnRef.current = id; setTurnState(id); };
  const [usage, setUsage] = useState<TokenUsage>();
  const [ask, setAskState] = useState<Ask>();
  const askRef = useRef<Ask>(undefined);
  const setAsk = (a?: Ask) => { askRef.current = a; setAskState(a); };
  const [input, setInputState] = useState("");
  // Keys can arrive faster than renders (a paste then Enter): handlers read the line from here, not from the render.
  const line = useRef("");
  const setInput = (next: string | ((s: string) => string)) => {
    line.current = typeof next === "function" ? next(line.current) : next;
    setInputState(line.current);
  };
  const [hint, setHint] = useState("");
  const [mode, setMode] = useState<Mode>(opts.sandbox === "full-access" ? "full" : opts.sandbox === "read-only" ? "read-only" : "auto");
  const [model, setModel] = useState(opts.model);
  const [tick, setTick] = useState(0);
  const history = useRef<string[]>([]);
  const historyAt = useRef(-1);
  const threadRef = useRef<ThreadSummary>(undefined);
  const quitArmed = useRef(false);
  const lastReply = useRef("");
  threadRef.current = thread;

  const cwd = thread?.cwd ?? resolve(opts.cd ?? process.cwd());
  const md = { cwd, width, style };
  const print = (text: string) => setLines((l) => [...l, { key: `${l.length}`, text }]);
  const note = (text: string) => print(p.gray(text));

  // Protocol events: running items live at the bottom; finished ones are printed once.
  useEffect(() => {
    client.onNote = (n: Note) => {
      const t = threadRef.current;
      if (!t || ("threadId" in n.params && n.params.threadId && n.params.threadId !== t.id)) return;
      switch (n.method) {
        case "item/started":
          setLive((l) => [...l.filter((i) => i.id !== n.params.item.id), n.params.item]);
          break;
        case "item/delta": {
          const d = n.params;
          setLive((l) => l.map((i) => i.id !== d.itemId ? i
            : i.type === "agentMessage" || i.type === "reasoning" ? { ...i, text: i.text + d.delta }
              : i.type === "commandExecution" ? { ...i, output: i.output + d.delta } : i));
          break;
        }
        case "item/completed": {
          const item = n.params.item;
          if (item.type === "agentMessage" && item.text) lastReply.current = item.text;
          setLive((l) => l.filter((i) => i.id !== item.id));
          const text = renderItem(item, md);
          if (text) print(text);
          break;
        }
        case "turn/completed":
          setTurnId(undefined);
          setLive([]);
          if (n.params.status === "interrupted") note("■ stopped");
          if (n.params.status === "failed") print(p.red(`✘ ${n.params.error ?? "the turn failed"}`));
          break;
        case "thread/tokenUsage":
          setUsage(n.params.usage);
          break;
        case "error":
          print(n.params.retrying ? p.yellow(`… ${n.params.message} (retrying)`) : p.red(`✘ ${n.params.message}`));
          break;
      }
    };
    client.onApproval = (req) => new Promise((answer) => setAsk({ req, answer }));
  });

  // A spinner frame while a turn runs.
  useEffect(() => {
    if (!turnId) return;
    const t = setInterval(() => setTick((n) => n + 1), 120);
    return () => clearInterval(t);
  }, [turnId]);

  async function open(t: ThreadSummary, items: Item[] = []) {
    setThread(t);
    threadRef.current = t;
    onThread?.(t.id);
    setUsage(undefined);
    lastReply.current = "";
    for (const i of items) {
      if (i.type === "agentMessage" && i.text) lastReply.current = i.text;
      const text = renderItem(i, md);
      if (text) print(text);
    }
  }

  async function newThread() {
    const { thread: t } = await client.request("thread/start", { cwd, model, profile: opts.profile });
    await open(t);
    return t;
  }

  async function send(text: string) {
    const t = threadRef.current ?? await newThread();
    const input = toInput(text);
    const turnId = turnRef.current;
    if (turnId) {
      // Typed while the agent works: steer the running turn.
      await client.request("turn/steer", { threadId: t.id, turnId, input });
      print(renderItem({ id: "", type: "userMessage", input }, md));
      return;
    }
    const m = MODES[mode];
    const r = await client.request("turn/start", { threadId: t.id, input, model, sandboxMode: m.sandboxMode, approvalPolicy: m.approvalPolicy });
    setTurnId(r.turnId);
  }

  async function command(text: string): Promise<boolean> {
    const [cmd, ...args] = text.trim().split(/\s+/);
    const arg = args.join(" ");
    if (!cmd || SERVER_SIDE.has(cmd) || !cmd.startsWith("/") || cmd.includes("/", 1)) return false;
    const t = threadRef.current;
    switch (cmd) {
      case "/help":
        print([p.bold("Commands"), ...Object.entries(SLASH).map(([c, d]) => `  ${p.cyan(c.padEnd(9))} ${d}`),
          "", p.bold("Keys"), `  ${p.cyan("@path")}     attach a file (Tab completes)`, `  ${p.cyan("Esc")}       stop the agent`,
          `  ${p.cyan("Ctrl+C")}    stop, or clear the line, or exit`, `  ${p.cyan("Alt+Enter")} new line   ${p.cyan("↑ ↓")} earlier messages`].join("\n"));
        return true;
      case "/quit": case "/exit":
        exit();
        return true;
      case "/new":
        await newThread();
        note(`— new conversation in ${cwd} —`);
        return true;
      case "/resume": {
        if (arg) {
          const r = await client.request("thread/resume", { threadId: arg });
          note(`— resumed ${r.thread.title || r.thread.id} —`);
          await open(r.thread, r.items);
          return true;
        }
        const { threads } = await client.request("thread/list", { limit: 10 });
        print(threads.length ? [p.bold("Recent conversations"), ...threads.map((x) =>
          `  ${p.cyan(x.id)}  ${x.title || p.gray("(untitled)")}  ${p.gray(x.cwd)}`), p.gray("  /resume <id> to open one")].join("\n")
          : p.gray("No conversations yet."));
        return true;
      }
      case "/model":
        if (arg) setModel(arg), note(`model: ${arg} (from the next message)`);
        else note(`model: ${model ?? t?.model ?? "from config.toml"}`);
        return true;
      case "/mode":
        if (arg in MODES) setMode(arg as Mode), note(`mode: ${arg} — ${MODES[arg as Mode].hint}`);
        else print(Object.entries(MODES).map(([k, v]) => `  ${k === mode ? p.green("●") : " "} ${p.cyan(k.padEnd(9))} ${v.hint}`).join("\n"));
        return true;
      case "/status":
        print([`  model    ${model ?? t?.model ?? "from config.toml"}`, `  mode     ${mode}`, `  folder   ${cwd}`,
          `  thread   ${t?.id ?? "(none yet)"}`, `  context  ${ctx(usage) ?? "—"}`].join("\n"));
        return true;
      case "/copy": {
        const code = arg === "code";
        if (arg && !code) return print(p.yellow("Usage: /copy  or  /copy code")), true;
        const text = code ? codeBlocks(lastReply.current).at(-1) : lastReply.current;
        if (!text) return note(code && lastReply.current ? "The last reply has no code block." : "Nothing to copy yet."), true;
        const how = await copy(text);
        note(how ? `Copied ${code ? "the code block" : "the reply"} (${text.split("\n").length} ${text.includes("\n") ? "lines" : "line"}${how === "terminal" ? ", through the terminal" : ""})`
          : "Could not reach the clipboard here. Select the text with the mouse instead.");
        return true;
      }
      case "/diff": {
        if (!t) return note("Nothing changed yet."), true;
        const { changes } = await client.request("diff/get", { threadId: t.id });
        print(changes.length ? changes.map((c) => `${p.bold(c.path)}\n${diff(c.unifiedDiff, p, 400)}`).join("\n\n") : p.gray("Nothing changed yet."));
        return true;
      }
      case "/undo": {
        if (!t) return note("Nothing to undo."), true;
        const r = await client.request("turn/undo", { threadId: t.id });
        note(`Put back ${r.restored.length} file(s)${r.skipped.length ? `; changed since, left alone: ${r.skipped.join(", ")}` : ""}`);
        return true;
      }
      default:
        print(p.yellow(`Unknown command ${cmd}. /help lists them.`));
        return true;
    }
  }

  async function submit(text: string) {
    if (!text.trim()) return;
    history.current.unshift(text);
    historyAt.current = -1;
    setInput("");
    setHint("");
    try {
      if (!(await command(text))) {
        await send(text);
      }
    } catch (e) {
      print(p.red(`✘ ${(e as Error).message}`));
    }
  }

  // Start: open or resume the thread, then send the prompt from the command line.
  useEffect(() => {
    void (async () => {
      try {
        await client.start(VERSION);
        const { config, error, path } = await client.request("config/read", {});
        if (!config) throw new Error(error ?? `no settings yet: set up a provider in the desktop app, or write ${path}`);
        print(`${p.bold("Anvil")} ${p.gray(`v${VERSION}`)}  ${p.gray("/help for commands · @path attaches a file · Esc stops")}`);
        if (opts.resume) {
          const r = await client.request("thread/resume", { threadId: opts.resume });
          await open(r.thread, r.items);
        } else await newThread();
        if (prompt.trim()) await submit(prompt);
      } catch (e) {
        onFail?.((e as Error).message); // printed after Ink is gone: a line printed here is lost by the exit
        exit();
      }
    })();
  }, []);

  useInput((ch, key) => {
    quitArmed.current = quitArmed.current && key.ctrl && ch === "c";
    const ask = askRef.current;
    const turnId = turnRef.current;
    if (ask) {
      const d: ApprovalDecision | undefined = ch === "y" || key.return ? "approve" : ch === "a" ? "approve_for_session"
        : ch === "n" ? "deny" : ch === "q" || key.escape || (key.ctrl && ch === "c") ? "abort" : undefined;
      if (!d) return;
      ask.answer(d);
      setAsk(undefined);
      note(d === "approve" ? "  ✔ approved" : d === "approve_for_session" ? "  ✔ approved for this session" : d === "deny" ? "  ✘ declined" : "  ■ stopped");
      return;
    }
    const t = threadRef.current;
    if (key.escape || (key.ctrl && ch === "c")) {
      if (turnId && t) return void client.request("turn/interrupt", { threadId: t.id, turnId }).catch(() => {});
      if (key.escape) return;
      if (line.current) return setInput("");
      if (quitArmed.current) return exit();
      quitArmed.current = true;
      return setHint("Press Ctrl+C again to exit");
    }
    if (key.ctrl && ch === "d" && !line.current) return exit();
    if (key.return) {
      if (key.meta) return setInput((s) => s + "\n");
      return void submit(line.current);
    }
    if (key.backspace || key.delete) return setInput((s) => s.slice(0, -1));
    if (key.tab) {
      const r = complete(line.current, cwd);
      setInput(r.text);
      return setHint(r.choices.length > 1 ? r.choices.slice(0, 12).join("  ") + (r.choices.length > 12 ? "  …" : "") : "");
    }
    if (key.upArrow || key.downArrow) {
      const at = Math.max(-1, Math.min(history.current.length - 1, historyAt.current + (key.upArrow ? 1 : -1)));
      historyAt.current = at;
      return setInput(at < 0 ? "" : history.current[at]!);
    }
    if (key.ctrl && ch === "u") return setInput("");
    if (ch && !key.ctrl && !key.meta) {
      setHint("");
      setInput((s) => s + ch.replace(/\r\n?/g, "\n"));
    }
  });

  const spinner = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏"[tick % 10];
  const status = [model ?? thread?.model, mode, tilde(cwd), ctx(usage)].filter(Boolean).join(" · ");
  return h(Box, { flexDirection: "column" },
    h(Static, { items: lines, children: (l: unknown) => h(Box, { key: (l as Line).key, paddingBottom: 1 }, h(Text, null, (l as Line).text)) }),
    ...live.map((i) => h(Box, { key: i.id, paddingBottom: 1 }, h(Text, null, renderItem(i, { ...md, live: true })))),
    ask ? h(Box, { flexDirection: "column", borderStyle: "round", borderColor: "yellow", paddingX: 1 },
      h(Text, null, approvalText(ask.req, p)),
      h(Text, null, `\n${p.green("[y]")} yes  ${p.green("[a]")} yes, and don't ask again this session  ${p.red("[n]")} no  ${p.gray("[q] stop")}`)) : null,
    turnId && !ask ? h(Text, null, p.cyan(`${spinner} working`) + p.gray("  Esc to stop · type to steer")) : null,
    h(Box, { borderStyle: "round", borderColor: ask ? "gray" : "cyan", paddingX: 1 },
      h(Text, null, (input ? input : p.gray(turnId ? "Add to the request…" : "Ask for a change. @path attaches a file, /help for commands")) + (ask ? "" : "\x1b[7m \x1b[27m"))),
    h(Text, null, p.gray(` ${hint || status}`)),
  );
}

const ctx = (u?: TokenUsage) => u?.contextUsed && u.contextWindow ? `${Math.round((u.contextUsed / u.contextWindow) * 100)}% context` : undefined;

/** `anvil` with no subcommand. */
export async function interactive(opts: CliOptions, prompt: string): Promise<number> {
  const client = new Client(opts.config);
  let thread: string | undefined;
  let failed: string | undefined;
  const app = render(h(App, { client, opts, prompt, onFail: (m) => { failed = m; }, onThread: (id) => { thread = id; } }), { exitOnCtrlC: false });
  await app.waitUntilExit();
  await client.shutdown();
  if (failed) return process.stderr.write(`anvil: ${failed}\n`), 2;
  if (thread) process.stderr.write(`\x1b[2mresume with: anvil --resume ${thread}\x1b[0m\n`);
  return 0;
}
