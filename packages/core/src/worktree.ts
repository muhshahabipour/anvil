// Git worktrees: each isolated thread gets its own checkout on its own branch, so parallel threads never collide.
import { execFile } from "node:child_process";
import { join, resolve } from "node:path";

export type Worktree = { path: string; cwd: string; branch: string; repoRoot: string; base: string };

export function git(args: string[], cwd: string, input?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile("git", args, { cwd, maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) =>
      err ? reject(Object.assign(new Error(stderr.trim() || err.message), { stdout })) : resolve(stdout));
    if (input !== undefined) child.stdin!.end(input);
  });
}

/**
 * New worktree under <home>/worktrees/<threadId> on branch anvil/<threadId>, from the repo's current commit.
 * Uncommitted changes in the original folder are not carried over: the thread starts from HEAD.
 */
export async function createWorktree(cwd: string, home: string, threadId: string): Promise<Worktree> {
  const repoRoot = (await git(["rev-parse", "--show-toplevel"], cwd).catch(() => {
    throw new Error(`${cwd} is not inside a git repository, so it cannot use a worktree`);
  })).trim();
  const base = (await git(["rev-parse", "HEAD"], repoRoot).catch(() => {
    throw new Error("the repository has no commits yet; commit once before using a worktree");
  })).trim();
  const branch = `anvil/${threadId}`;
  const path = join(home, "worktrees", threadId);
  // Keep the user's position inside the repo (e.g. a package folder of a monorepo); git reports it symlink-safe.
  const prefix = (await git(["rev-parse", "--show-prefix"], cwd)).trim();
  await git(["worktree", "add", "-b", branch, path, base], repoRoot);
  return { path, cwd: resolve(path, prefix), branch, repoRoot, base }; // resolve drops the prefix's trailing slash
}

/**
 * Apply everything the thread changed in its worktree (commits and uncommitted edits, new files included)
 * to the original repo's working tree, three-way so the user's own edits there merge rather than block.
 */
export async function applyWorktree(worktreeCwd: string, repoRoot: string, base: string) {
  const top = (await git(["rev-parse", "--show-toplevel"], worktreeCwd)).trim();
  await git(["add", "-A"], top);
  const patch = await git(["diff", "--cached", "--binary", base], top);
  const files = (await git(["diff", "--cached", "--name-only", base], top)).split("\n").filter(Boolean);
  if (!patch.trim()) return { files: [], conflicts: [] };
  try {
    await git(["apply", "--3way", "--whitespace=nowarn", "-"], repoRoot, patch);
    return { files, conflicts: [] };
  } catch (e) {
    // --3way leaves conflict markers and reports the paths it could not merge cleanly.
    const conflicts = (await git(["diff", "--name-only", "--diff-filter=U"], repoRoot).catch(() => "")).split("\n").filter(Boolean);
    if (conflicts.length) return { files, conflicts };
    throw new Error(`could not apply the worktree's changes: ${(e as Error).message}`);
  }
}
