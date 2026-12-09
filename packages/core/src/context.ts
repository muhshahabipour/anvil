// What the model knows before the conversation: environment, AGENTS.md instructions, and which skills exist.
// Re-read every turn, so edits to AGENTS.md or a new skill apply on the next message.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

const MAX_INSTRUCTIONS = 32 * 1024; // bytes across all AGENTS.md files; deeper (more specific) files win the budget

/** The repository root (a folder holding .git, file or directory), or undefined outside git. */
export function repoRoot(cwd: string): string | undefined {
  for (let d = cwd; ; d = dirname(d)) {
    if (existsSync(join(d, ".git"))) return d;
    if (dirname(d) === d) return undefined;
  }
}

/** Global AGENTS.md, then one per folder from the repo root down to cwd. */
export function instructionFiles(cwd: string, home?: string): string[] {
  const root = repoRoot(cwd) ?? cwd;
  const chain: string[] = [];
  for (let d = cwd; ; d = dirname(d)) {
    chain.unshift(d);
    if (d === root || dirname(d) === d) break;
  }
  return [...(home ? [join(home, "AGENTS.md")] : []), ...chain.map((d) => join(d, "AGENTS.md"))].filter((f) => existsSync(f) && statSync(f).isFile());
}

function readInstructions(cwd: string, home?: string): string {
  const parts = instructionFiles(cwd, home).map((f) => ({ f, text: readFileSync(f, "utf8").trim() })).filter((p) => p.text);
  let budget = MAX_INSTRUCTIONS;
  const kept: string[] = [];
  for (const p of parts.reverse()) {
    const text = p.text.length > budget ? p.text.slice(0, budget) + "\n[truncated]" : p.text;
    budget -= text.length;
    kept.unshift(`<instructions source="${p.f}">\n${text}\n</instructions>`);
    if (budget <= 0) break;
  }
  return kept.join("\n\n");
}

export type Skill = { name: string; description: string; path: string };

/** Skills: folders with a SKILL.md. Global ones, then the repo's .anvil/skills and .claude/skills (same format). */
export function findSkills(cwd: string, home?: string): Skill[] {
  const root = repoRoot(cwd) ?? cwd;
  const dirs = [...(home ? [join(home, "skills")] : []), join(root, ".anvil", "skills"), join(root, ".claude", "skills")];
  const byName = new Map<string, Skill>();
  for (const dir of dirs) {
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      continue;
    }
    for (const e of entries) {
      const path = join(dir, e, "SKILL.md");
      if (!existsSync(path)) continue;
      const meta = frontmatter(readFileSync(path, "utf8"));
      const name = (meta.name || e).trim();
      if (meta.description) byName.set(name, { name, description: meta.description.trim(), path }); // later dirs override
    }
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** The `key: value` lines between leading --- fences. Quoted values are unquoted; nothing else is interpreted. */
export function frontmatter(md: string): Record<string, string> {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(md);
  if (!m) return {};
  const out: Record<string, string> = {};
  for (const line of m[1]!.split(/\r?\n/)) {
    const kv = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
    if (kv) out[kv[1]!] = kv[2]!.replace(/^(["'])(.*)\1$/, "$2");
  }
  return out;
}

export function systemPrompt(cwd: string, home?: string): string {
  const skills = findSkills(cwd, home);
  const instructions = readInstructions(cwd, home);
  return [
    "You are Anvil, a coding agent working in the user's project.",
    `Working directory: ${cwd}`,
    `Platform: ${process.platform === "win32" ? "Windows; shell commands run in PowerShell" : `${process.platform}; shell commands run in bash`}`,
    `Date: ${new Date().toDateString()}`,
    "Inspect before you change: read files and search (rg) instead of guessing their contents.",
    "Change files only with apply_patch, never with shell redirection or editors.",
    "For multi-step work keep a short plan with update_plan.",
    "If a command or patch is declined, do not retry it the same way; adapt or ask the user.",
    "When done, reply with a brief summary of what changed and how you verified it.",
    "Replies are rendered as GitHub-flavoured markdown. Refer to files as inline code with a path relative to the working "
      + "directory and, when it helps, a line: `src/app.ts:42`. The user can click these to open the file. Link web pages with [text](url).",
    ...(instructions ? ["", "Project instructions from AGENTS.md files follow. More deeply nested files take precedence.", instructions] : []),
    ...(skills.length ? ["", "Skills: when a task matches one, read its SKILL.md with read_file first and follow it.",
      ...skills.map((s) => `- ${s.name}: ${s.description} (${s.path})`)] : []),
  ].join("\n");
}

const INIT = `Create or update AGENTS.md at the root of this project for future coding agents.
Explore first (list_dir, read_file, package manifests, CI config, existing docs). Then write a concise file covering:
what the project is, how it is laid out, the exact commands to install, build, test and lint,
code conventions that are not obvious from the code, and anything an agent must not do.
Keep it under 150 lines. If AGENTS.md exists, improve it rather than replace it.`;

const review = (target?: string) => `Review ${target ? `the changes on ${target} compared with the branch it forked from (use \`git merge-base\`)` : "the uncommitted changes in this repository (staged, unstaged and untracked)"}.
Read the diff with git, and open the surrounding code where you need context. Do not modify any files.
Report findings ordered by severity. For each: file:line, what is wrong, a concrete failure scenario, and the fix.
Focus on correctness, security, data loss and missing tests; skip style nits. If you find nothing important, say so plainly.`;

/** Slash commands typed as the whole message. Returns the text to send instead. */
export function expandCommand(text: string): string {
  const t = text.trim();
  if (t === "/init") return INIT;
  const r = /^\/review(?:\s+(\S+))?$/.exec(t);
  return r ? review(r[1]) : text;
}
