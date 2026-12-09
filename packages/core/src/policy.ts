// Approval engine: decides run / ask / deny for each command and patch, from sandbox mode + approval policy.
import type { ApprovalPolicy, SandboxMode } from "@anvil/protocol";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative } from "node:path";

/** osSandbox: shell commands run through the Windows sandbox helper, so read-only / workspace-write are enforced. */
export type Policy = { approvalPolicy: ApprovalPolicy; sandboxMode: SandboxMode; writableRoots: string[]; osSandbox?: boolean };
/** What the user approved "for this session": command prefixes and file paths. In memory only. */
export type SessionRules = { commandPrefixes: string[]; paths: Set<string> };
export type Verdict = "run" | "ask" | "deny";

/**
 * The Windows sandbox helper (packages/sandbox-win), found through ANVIL_SANDBOX_HELPER, which the hosts set.
 * shortcut: Windows only; on macOS and Linux, and without the helper, commands not known to be read-only
 * are asked about instead (or denied when approval_policy = "never"). Add Seatbelt / Landlock to cover them.
 */
export function sandboxHelper(): string | undefined {
  const h = process.env.ANVIL_SANDBOX_HELPER;
  return process.platform === "win32" && h && existsSync(h) ? h : undefined;
}

/** Writable temp folder for sandboxed commands (their TEMP/TMP): a folder of its own, not all of %TEMP%. */
export function sandboxTemp(): string {
  const dir = join(tmpdir(), "anvil-sandbox");
  mkdirSync(dir, { recursive: true });
  return dir;
}

// Anything that chains, redirects, substitutes or expands makes a command "unknown".
const OPERATORS = /[;&|<>`$(){}\r\n]/;
const SAFE = new Set([
  "ls", "dir", "cat", "type", "head", "tail", "wc", "pwd", "echo", "rg", "grep", "findstr", "where", "which", "tree",
  "get-childitem", "gci", "get-content", "gc", "get-location", "select-string", "sls", "test-path", "get-item", "resolve-path",
]);
const SAFE_GIT = new Set(["status", "diff", "log", "show", "rev-parse", "ls-files", "blame", "grep"]);
// Flags that make otherwise read-only tools write files or run programs.
const UNSAFE_ARG = /^(--output.*|--pre.*|--ext-diff|-exec.*|-delete|-ok|-fprint.*|-o)$/i;

export function isKnownSafe(cmd: string): boolean {
  if (OPERATORS.test(cmd)) return false;
  const [first = "", ...args] = cmd.trim().split(/\s+/);
  if (args.some((a) => UNSAFE_ARG.test(a))) return false;
  const w = first.toLowerCase().replace(/\.exe$/, "");
  return w === "git" ? SAFE_GIT.has(args[0] ?? "") : SAFE.has(w);
}

/** "npm test --watch" -> "npm test"; "node -e ..." -> "node". What approve_for_session remembers. */
export function prefixRule(cmd: string): string {
  const [a = "", b] = cmd.trim().split(/\s+/);
  return b && !b.startsWith("-") ? `${a} ${b}` : a;
}

/** Session rule for an approved command; escalated (outside the sandbox) approvals are kept apart with a "!". */
export const sessionRule = (cmd: string, escalate: boolean) => (escalate ? "!" : "") + prefixRule(cmd);

/** `escalate`: the model asked to run outside the sandbox, which always needs approval (or full access). */
export function decideExec(cmd: string, p: Policy, s: SessionRules, escalate = false): Verdict {
  const c = cmd.trim();
  const approved = s.commandPrefixes.filter((pre) => pre.startsWith("!") === escalate).map((pre) => pre.replace(/^!/, ""));
  if (!OPERATORS.test(c) && approved.some((pre) => c === pre || c.startsWith(pre + " "))) return "run";
  if (p.sandboxMode === "full-access" && p.approvalPolicy !== "untrusted") return "run";
  const safe = isKnownSafe(c);
  if (p.approvalPolicy === "untrusted") return safe && !escalate ? "run" : "ask";
  if (p.osSandbox && !escalate) return "run"; // the sandbox enforces read-only / workspace-write
  if (safe && !escalate) return "run";
  return p.approvalPolicy === "never" ? "deny" : "ask";
}

/** `files` are absolute paths the patch would create, change, move or delete. */
export function decidePatch(files: string[], p: Policy, s: SessionRules): Verdict {
  if (files.every((f) => s.paths.has(f))) return "run";
  if (p.approvalPolicy === "untrusted") return "ask";
  if (p.sandboxMode === "full-access") return "run";
  if (p.sandboxMode === "workspace-write" && files.every((f) => insideRoots(f, p.writableRoots))) return "run";
  return p.approvalPolicy === "never" ? "deny" : "ask";
}

/** True if `file` (after following symlinks/junctions of whatever part exists) is inside one of `roots`. */
export function insideRoots(file: string, roots: string[]): boolean {
  const fold = (s: string) => (process.platform === "win32" ? s.toLowerCase() : s); // NTFS is case-insensitive
  const real = fold(realOfNearestExisting(file));
  return roots.some((root) => {
    const rel = relative(fold(realOfNearestExisting(root)), real);
    return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
  });
}

function realOfNearestExisting(p: string): string {
  const rest: string[] = [];
  let cur = p;
  for (;;) {
    try {
      return join(realpathSync.native(cur), ...rest.reverse());
    } catch {
      const up = dirname(cur);
      if (up === cur) return p;
      rest.push(basename(cur));
      cur = up;
    }
  }
}
