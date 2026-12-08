// Undo, revert, commit and pull requests for a thread's changes.
import { existsSync, readFileSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import type { Thread } from "./agent.ts";
import type { Store } from "./store.ts";
import { applyHunks, hunksFromUnified } from "./tools/patch.ts";
import type { Provider } from "./types.ts";
import { git } from "./worktree.ts";

const read = (abs: string) => (existsSync(abs) ? readFileSync(abs, "utf8") : null);
async function put(abs: string, content: string | null) {
  if (content === null) await rm(abs, { force: true });
  else {
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, content);
  }
}

/** Tell the model what the user did behind its back, so its next steps start from the real files. */
function note(store: Store, thread: Thread, text: string) {
  const msg = { role: "user" as const, content: [{ type: "text" as const, text: `[Note from the app: ${text}]` }] };
  thread.messages.push(msg);
  store.append(thread.summary.id, { t: "msg", msg });
}

/**
 * Put back every file a turn changed with apply_patch. A file that changed again since (by a later turn, a command
 * or the user) is skipped and reported rather than overwritten.
 */
export async function undoTurn(store: Store, thread: Thread, turnId?: string) {
  const journal = store.load(thread.summary.id).journal.filter((j) => !j.undone);
  const target = turnId ?? journal.at(-1)?.turnId;
  const records = journal.filter((j) => j.turnId === target);
  if (!target || !records.length) throw new Error("there are no file changes to undo");
  const byFile = new Map<string, { before: string | null; after: string | null }>();
  for (const e of records.flatMap((r) => r.entries)) {
    const prev = byFile.get(e.abs);
    byFile.set(e.abs, { before: prev ? prev.before : e.before, after: e.after });
  }
  const restored: string[] = [];
  const skipped: string[] = [];
  const rel = (abs: string) => relative(thread.summary.cwd, abs).split("\\").join("/");
  for (const [abs, { before, after }] of byFile) {
    if (read(abs) !== after) skipped.push(rel(abs));
    else {
      await put(abs, before);
      restored.push(rel(abs));
    }
  }
  store.append(thread.summary.id, { t: "undone", turnId: target });
  if (restored.length) note(store, thread, `the user undid your changes to ${restored.join(", ")}; those files are back to how they were before that turn`);
  return { turnId: target, restored, skipped };
}

/** Revert one file to before this thread touched it, or reverse just one hunk of the latest change to it. */
export async function revertFile(store: Store, thread: Thread, path: string, hunk?: number) {
  const abs = resolve(thread.summary.cwd, path);
  if (hunk !== undefined) {
    const change = thread.items.flatMap((i) => (i.type === "fileChange" && i.status === "applied" ? i.changes : []))
      .filter((c) => (c.movePath ?? c.path) === path).at(-1);
    if (!change) throw new Error(`this thread has no change to ${path}`);
    const h = hunksFromUnified(change.unifiedDiff, true)[hunk];
    if (!h) throw new Error(`change to ${path} has no hunk ${hunk}`);
    const current = read(abs);
    if (current === null) throw new Error(`${path} no longer exists`);
    await put(abs, applyHunks(current, [h], path).content);
  } else {
    const entries = store.load(thread.summary.id).journal.filter((j) => !j.undone).flatMap((j) => j.entries).filter((e) => e.abs === abs);
    if (!entries.length) throw new Error(`this thread has no recorded change to ${path}`);
    if (read(abs) !== entries.at(-1)!.after) throw new Error(`${path} changed after the agent edited it; revert single hunks instead`);
    await put(abs, entries[0]!.before);
  }
  note(store, thread, `the user reverted ${hunk === undefined ? "your changes to" : "part of your change to"} ${path}`);
}

/** The files this thread changed, relative to its folder (renames count both names). */
export function changedFiles(thread: Thread): string[] {
  return [...new Set(thread.items.flatMap((i) => (i.type === "fileChange" && i.status === "applied"
    ? i.changes.flatMap((c) => [c.path, ...(c.movePath ? [c.movePath] : [])]) : [])))];
}

/** Commit only this thread's files, never the user's unrelated work in progress. */
export async function commitThread(thread: Thread, message: string | undefined, writeMessage?: (diff: string) => Promise<string>) {
  const cwd = thread.summary.cwd;
  const candidates = changedFiles(thread);
  const dirty = candidates.length
    ? (await git(["status", "--porcelain", "--", ...candidates], cwd)).split("\n").filter(Boolean)
    : [];
  if (!dirty.length) throw new Error("this thread has no uncommitted changes");
  await git(["add", "-A", "--", ...candidates], cwd);
  let msg = message?.trim();
  if (!msg) {
    const diff = await git(["diff", "--cached", "--", ...candidates], cwd);
    msg = (await writeMessage?.(diff.slice(0, 20_000)).catch(() => undefined))?.trim() || `Update ${candidates.join(", ")}`;
  }
  await git(["commit", "-m", msg, "--", ...candidates], cwd);
  const sha = (await git(["rev-parse", "HEAD"], cwd)).trim();
  return { sha, message: msg, files: candidates };
}

/** Ask the model for a commit message. Plain text, conventional first line. */
export async function commitMessage(provider: Provider, model: string, diff: string): Promise<string> {
  let out = "";
  for await (const ev of provider.stream({
    model,
    system: "Write a git commit message for the diff. First line: imperative summary, at most 72 characters. " +
      "Then, only if useful, a blank line and short wrapped body lines. Output the message only, no code fences.",
    messages: [{ role: "user", content: [{ type: "text", text: diff }] }],
    tools: [],
    maxOutputTokens: 400,
    signal: AbortSignal.timeout(60_000),
  })) {
    if (ev.type === "text") out += ev.delta;
  }
  return out.replace(/^```\w*\n?|```$/g, "").trim();
}

/**
 * Push the current branch and open a PR with the GitHub CLI. Refuses the default branch: PRs come from a
 * thread's own branch (a worktree thread has one).
 */
export async function createPr(thread: Thread, o: { title?: string; body?: string; draft: boolean }) {
  const cwd = thread.summary.cwd;
  const branch = (await git(["rev-parse", "--abbrev-ref", "HEAD"], cwd)).trim();
  const def = (await git(["symbolic-ref", "--short", "refs/remotes/origin/HEAD"], cwd).catch(() => "")).trim().replace(/^origin\//, "");
  if (branch === "HEAD" || branch === def || ["main", "master"].includes(branch)) {
    throw new Error(`"${branch}" is not a feature branch. Start the thread with "Work in a separate git worktree" to get one.`);
  }
  await git(["push", "-u", "origin", branch], cwd);
  const lastAnswer = thread.items.filter((i) => i.type === "agentMessage").at(-1);
  const title = o.title ?? (thread.summary.title || branch);
  const body = o.body ?? [lastAnswer?.type === "agentMessage" ? lastAnswer.text : "", "", "Files:", ...changedFiles(thread).map((f) => `- ${f}`)].join("\n").trim();
  const { execFile } = await import("node:child_process");
  return new Promise<{ url: string }>((done, fail) => {
    execFile("gh", ["pr", "create", "--head", branch, "--title", title, "--body", body, ...(o.draft ? ["--draft"] : [])],
      { cwd, windowsHide: true }, (err, stdout, stderr) => {
        if ((err as NodeJS.ErrnoException | null)?.code === "ENOENT") fail(new Error("GitHub CLI (gh) is not installed. Install it and run `gh auth login`."));
        else if (err) fail(new Error(stderr.trim() || err.message));
        else done({ url: stdout.trim().split("\n").at(-1)! });
      });
  });
}
