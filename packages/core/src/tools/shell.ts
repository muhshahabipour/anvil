// shell: run one command line (PowerShell on Windows, bash elsewhere), streaming output, with timeout and tree kill.
import { spawn, spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { z } from "zod";
import { TurnAborted, defineTool, type Tool } from "../agent.ts";
import { decideExec, sandboxHelper, sandboxTemp, sessionRule } from "../policy.ts";
import { newId } from "../store.ts";

const MODEL_OUTPUT_CHARS = 30_000; // ~8-10k tokens, the spec's default cap
const ITEM_OUTPUT_CHARS = 200_000;

let windowsShell: string | undefined;
export function shellArgv(cmd: string): string[] {
  if (process.platform !== "win32") return ["bash", "-c", cmd];
  windowsShell ??= spawnSync("pwsh", ["-NoProfile", "-Command", "exit 0"], { windowsHide: true }).status === 0 ? "pwsh" : "powershell.exe";
  // UTF-8 output instead of the console's OEM code page, so non-ASCII text survives.
  return [windowsShell, "-NoProfile", "-NonInteractive", "-Command", `[Console]::OutputEncoding=[Text.Encoding]::UTF8; ${cmd}`];
}

export type ProcResult = { exitCode: number | null; output: string; timedOut: boolean; ms: number };

/**
 * The process tree is killed with taskkill /T (Windows) or a process group (elsewhere). Sandboxed commands also
 * sit in the helper's Job Object, which kills whatever they started once the helper ends.
 */
export function runProcess(argv: string[], cwd: string, timeoutMs: number, signal: AbortSignal,
  onData: (stream: "stdout" | "stderr", text: string) => void, env: Record<string, string> = {}): Promise<ProcResult> {
  return new Promise((done) => {
    const t0 = performance.now();
    let output = "";
    let timedOut = false;
    let settled = false;
    const child = spawn(argv[0]!, argv.slice(1), {
      cwd,
      env: { ...process.env, PAGER: "cat", GIT_PAGER: "cat", GIT_TERMINAL_PROMPT: "0", ...env },
      detached: process.platform !== "win32",
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const kill = () => {
      if (!child.pid || child.exitCode !== null) return;
      if (process.platform === "win32") spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
      else try { process.kill(-child.pid, "SIGKILL"); } catch { /* already gone */ }
    };
    const timer = setTimeout(() => ((timedOut = true), kill()), timeoutMs);
    signal.addEventListener("abort", kill, { once: true });
    const finish = (exitCode: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", kill);
      done({ exitCode, output, timedOut, ms: performance.now() - t0 });
    };
    for (const [s, name] of [[child.stdout, "stdout"], [child.stderr, "stderr"]] as const) {
      s.setEncoding("utf8");
      s.on("data", (d: string) => {
        if (output.length < ITEM_OUTPUT_CHARS * 2) output += d;
        onData(name, d);
      });
    }
    child.on("error", (e) => {
      output += `${e.message}\n`;
      finish(null);
    });
    child.on("close", (code) => finish(code));
  });
}

/** Keep the start and the end: errors usually sit at the end, the command's context at the start. */
export function truncateMiddle(s: string, max: number): string {
  if (s.length <= max) return s;
  const half = Math.floor(max / 2);
  return `${s.slice(0, half)}\n[... ${s.length - max} characters omitted ...]\n${s.slice(-half)}`;
}

/** The helper's argv for one command: write access to `roots` only (none = read-only), TEMP pointed at a writable folder. */
export function sandboxed(helper: string, roots: string[], argv: string[]): string[] {
  return [helper, ...roots.flatMap((r) => ["--root", r]), "--", ...argv];
}

export const shellTool = defineTool({
  name: "shell",
  description: `Run a command line in ${process.platform === "win32" ? "PowerShell" : "bash"} and return its exit code and output. `
    + "Use it to search (rg), build, test and inspect git. Do not use it to edit files: use apply_patch. "
    + "Commands may run in a sandbox that can write only inside the workspace (none in read-only mode); "
    + "if one fails because the sandbox blocked it, run it again with escalate: true and a justification.",
  args: z.object({
    command: z.string().min(1).describe("The command line to run."),
    workdir: z.string().optional().describe("Directory to run in, relative to the working directory. Default: the working directory."),
    timeout_ms: z.number().int().min(1000).max(600_000).optional().describe("Kill the command after this long. Default 120000."),
    justification: z.string().optional().describe("One sentence shown to the user if approval is needed: why this command."),
    escalate: z.boolean().optional().describe("Run outside the sandbox. Needs the user's approval; only after the sandbox blocked the command."),
  }),
  async run(a, ctx) {
    const cwd = resolve(ctx.cwd, a.workdir ?? ".");
    const argv = shellArgv(a.command);
    const id = newId("it");
    const declined = (why: string) => {
      ctx.started({ id, type: "commandExecution", command: argv, cwd, status: "declined", output: "" });
      ctx.completed({ id, type: "commandExecution", command: argv, cwd, status: "declined", output: "" });
      return why;
    };

    const p = ctx.policy;
    const escalate = !!a.escalate && !!p.osSandbox && p.sandboxMode !== "full-access";
    const verdict = decideExec(a.command, p, ctx.session, escalate);
    if (verdict === "deny") {
      return declined(escalate
        ? "Not run: running outside the sandbox needs approval, but approval_policy is \"never\". Find another way or tell the user."
        : "Not run: this command needs approval, but approval_policy is \"never\" and no sandbox is available. Find another way or tell the user.");
    }
    if (verdict === "ask") {
      const why = escalate ? `Outside the sandbox: ${a.justification ?? "the sandbox blocked this command."}` : a.justification;
      const d = await ctx.approveExec(id, argv, cwd, why);
      if (d === "abort") throw new TurnAborted("aborted at approval");
      if (d === "deny") return declined("The user declined to run this command.");
      if (d === "approve_for_session") ctx.session.commandPrefixes.push(sessionRule(a.command, escalate));
    }

    const helper = p.osSandbox && p.sandboxMode !== "full-access" && !escalate ? sandboxHelper() : undefined;
    const tmp = helper ? sandboxTemp() : undefined;
    const run = helper ? sandboxed(helper, p.sandboxMode === "workspace-write" ? p.writableRoots : [], argv) : argv;
    ctx.started({ id, type: "commandExecution", command: argv, cwd, status: "running", output: "" });
    const r = await runProcess(run, cwd, a.timeout_ms ?? 120_000, ctx.signal, (s, t) => ctx.delta(id, s, t),
      tmp ? { TEMP: tmp, TMP: tmp } : {});
    ctx.completed({
      id, type: "commandExecution", command: argv, cwd,
      status: r.exitCode === 0 ? "completed" : "failed",
      ...(r.exitCode !== null ? { exitCode: r.exitCode } : {}),
      output: truncateMiddle(r.output, ITEM_OUTPUT_CHARS),
    });
    ctx.signal.throwIfAborted();
    return [
      `Exit code: ${r.exitCode ?? "none"}${r.timedOut ? ` (killed after ${(a.timeout_ms ?? 120_000) / 1000}s timeout)` : ""}`,
      `Wall time: ${(r.ms / 1000).toFixed(1)}s`,
      "Output:",
      truncateMiddle(r.output, MODEL_OUTPUT_CHARS),
    ].join("\n");
  },
});
