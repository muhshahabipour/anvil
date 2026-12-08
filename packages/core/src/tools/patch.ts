// apply_patch: parse the "*** Begin Patch" format, apply every hunk in memory, and only then touch the disk.
import type { FileChange } from "@anvil/protocol";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

export const PATCH_FORMAT = `Edit files with a patch in this exact format:
*** Begin Patch
*** Add File: path/new.ts
+every line of the new file, each starting with +
*** Update File: path/existing.ts
*** Move to: path/renamed.ts        (optional)
@@ a line near the change, e.g. a function signature   (optional anchor)
 unchanged context line (starts with a space)
-line to remove
+line to add
*** End of File                     (optional: the hunk is at the end of the file)
*** Delete File: path/old.ts
*** End Patch
Give about 3 lines of context around each change; context must match the file. Paths are relative to the working directory.`;

type Line = { op: " " | "-" | "+"; text: string };
type Hunk = { anchor?: string; lines: Line[]; eof: boolean };
export type PatchOp =
  | { type: "add"; path: string; lines: string[] }
  | { type: "delete"; path: string }
  | { type: "update"; path: string; moveTo?: string; hunks: Hunk[] };

export function parsePatch(text: string): PatchOp[] {
  const all = text.split(/\r?\n/);
  const start = all.findIndex((l) => l.trim() === "*** Begin Patch");
  const end = all.findLastIndex((l) => l.trim() === "*** End Patch");
  if (start < 0 || end <= start) throw new Error('patch must start with "*** Begin Patch" and end with "*** End Patch"');
  const lines = all.slice(start + 1, end);
  const ops: PatchOp[] = [];
  const header = (l: string, h: string) => (l.startsWith(h) ? l.slice(h.length).trim() : undefined);
  const isHeader = (l: string) => /^\*\*\* (Add|Delete|Update) File:/.test(l);

  for (let i = 0; i < lines.length; ) {
    const l = lines[i]!;
    const where = `patch line ${start + i + 2}`;
    let p: string | undefined;
    if ((p = header(l, "*** Add File:")) !== undefined) {
      const body: string[] = [];
      for (i++; i < lines.length && !isHeader(lines[i]!); i++) {
        if (!lines[i]!.startsWith("+")) throw new Error(`${where}: every line of an added file must start with "+"`);
        body.push(lines[i]!.slice(1));
      }
      ops.push({ type: "add", path: need(p, where), lines: body });
    } else if ((p = header(l, "*** Delete File:")) !== undefined) {
      ops.push({ type: "delete", path: need(p, where) });
      i++;
    } else if ((p = header(l, "*** Update File:")) !== undefined) {
      const op: Extract<PatchOp, { type: "update" }> = { type: "update", path: need(p, where), hunks: [] };
      i++;
      const mv = lines[i] !== undefined ? header(lines[i]!, "*** Move to:") : undefined;
      if (mv !== undefined) (op.moveTo = need(mv, where)), i++;
      let hunk: Hunk | undefined;
      for (; i < lines.length && !isHeader(lines[i]!); i++) {
        const h = lines[i]!;
        if (h.startsWith("@@")) {
          op.hunks.push((hunk = { anchor: h.slice(2).trim() || undefined, lines: [], eof: false }));
        } else if (h.trim() === "*** End of File") {
          if (hunk) hunk.eof = true;
        } else {
          if (!hunk) op.hunks.push((hunk = { lines: [], eof: false }));
          const op1 = h === "" ? " " : h[0]; // models often drop the space of an empty context line
          if (op1 !== " " && op1 !== "-" && op1 !== "+") throw new Error(`patch line ${start + i + 2}: hunk lines must start with " ", "-" or "+"`);
          hunk.lines.push({ op: op1, text: h === "" ? "" : h.slice(1) });
        }
      }
      if (!op.hunks.some((h) => h.lines.length) && !op.moveTo) throw new Error(`${where}: "Update File: ${op.path}" has no changes`);
      ops.push(op);
    } else if (l.trim() === "") {
      i++;
    } else {
      throw new Error(`${where}: expected "*** Add File:", "*** Update File:" or "*** Delete File:", got "${l.slice(0, 80)}"`);
    }
  }
  if (!ops.length) throw new Error("patch is empty");
  return ops;
}

const need = (p: string, where: string) => {
  if (!p) throw new Error(`${where}: missing path`);
  return p;
};

/** One file's state around a patch, kept so the change can be undone (null = the file did not exist / was deleted). */
export type JournalEntry = { abs: string; before: string | null; after: string | null };
/** A planned change: final content (null = delete) for each absolute path, plus diffs for review. */
export type Planned = { writes: { abs: string; content: string | null }[]; changes: FileChange[]; files: string[]; journal: JournalEntry[] };

export function planPatch(ops: PatchOp[], cwd: string): Planned {
  const writes: Planned["writes"] = [];
  const changes: FileChange[] = [];
  // Later ops on the same file see earlier ops' results, not the stale disk copy.
  const pending = new Map<string, string | null>();
  const read = (abs: string, shown: string) => {
    const c = pending.has(abs) ? pending.get(abs) : readDisk(abs, shown);
    if (c == null) throw new Error(`file not found: ${shown}`);
    return c;
  };
  const originals = new Map<string, string | null>();
  const write = (abs: string, content: string | null) => {
    if (!originals.has(abs)) originals.set(abs, existsSync(abs) ? readFileSync(abs, "utf8") : null);
    writes.push({ abs, content });
    pending.set(abs, content);
  };
  for (const op of ops) {
    const abs = resolve(cwd, op.path);
    if (op.type === "add") {
      const content = op.lines.length ? op.lines.join("\n") + "\n" : "";
      write(abs, content);
      changes.push({ path: op.path, kind: "add", unifiedDiff:
        `--- /dev/null\n+++ b/${op.path}\n@@ -0,0 +1,${op.lines.length} @@\n${op.lines.map((x) => `+${x}\n`).join("")}` });
    } else if (op.type === "delete") {
      const old = read(abs, op.path).split(/\r?\n/);
      if (old.at(-1) === "") old.pop();
      write(abs, null);
      changes.push({ path: op.path, kind: "delete", unifiedDiff:
        `--- a/${op.path}\n+++ /dev/null\n@@ -1,${old.length} +0,0 @@\n${old.map((x) => `-${x}\n`).join("")}` });
    } else {
      const { content, diff } = applyHunks(read(abs, op.path), op.hunks, op.path);
      const target = op.moveTo ?? op.path;
      const dest = resolve(cwd, target);
      if (op.moveTo && dest !== abs) write(abs, null);
      write(dest, content);
      changes.push({ path: op.path, kind: op.moveTo ? "rename" : "modify",
        ...(op.moveTo ? { movePath: op.moveTo } : {}), unifiedDiff: `--- a/${op.path}\n+++ b/${target}\n${diff}` });
    }
  }
  return { writes, changes, files: [...new Set(writes.map((w) => w.abs))],
    journal: [...originals].map(([abs, before]) => ({ abs, before, after: pending.get(abs) ?? null })) };
}

export async function commit(p: Planned) {
  for (const w of p.writes) {
    if (w.content === null) await rm(w.abs, { force: true });
    else {
      await mkdir(dirname(w.abs), { recursive: true });
      await writeFile(w.abs, w.content);
    }
  }
}

function readDisk(abs: string, shown: string): string {
  if (!existsSync(abs)) throw new Error(`file not found: ${shown}`);
  return readFileSync(abs, "utf8");
}

// Tried in order, so an exact match always wins over a forgiving one.
const NORMALIZERS: ((s: string) => string)[] = [
  (s) => s,
  (s) => s.trimEnd(),
  (s) => s.trim(),
  (s) => s.trim().replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[‐-―]/g, "-").replace(/\s+/g, " "),
];

function find(lines: string[], seq: string[], from: number, eof: boolean): number {
  for (const n of NORMALIZERS) {
    const want = seq.map(n);
    const matchAt = (i: number) => want.every((w, k) => n(lines[i + k]!) === w);
    if (eof && lines.length - seq.length >= from && matchAt(lines.length - seq.length)) return lines.length - seq.length;
    for (let i = from; i <= lines.length - seq.length; i++) if (matchAt(i)) return i;
  }
  return -1;
}

export function applyHunks(original: string, hunks: Hunk[], shown: string): { content: string; diff: string } {
  const bom = original.startsWith("﻿");
  const body = bom ? original.slice(1) : original;
  const eol = body.includes("\r\n") ? "\r\n" : "\n";
  const trailing = body.endsWith("\n") || body === "";
  const lines = body.split(/\r?\n/);
  if (trailing) lines.pop();

  let pos = 0;
  let delta = 0;
  let diff = "";
  for (const h of hunks) {
    if (!h.lines.length) continue;
    if (h.anchor) {
      const a = find(lines, [h.anchor], pos, false);
      if (a < 0) throw new Error(`${shown}: anchor "@@ ${h.anchor}" not found`);
      pos = a + 1;
    }
    const old = h.lines.filter((l) => l.op !== "+").map((l) => l.text);
    const neu = h.lines.filter((l) => l.op !== "-").map((l) => l.text);
    const at = old.length ? find(lines, old, pos, h.eof) : h.eof ? lines.length : pos;
    if (at < 0) {
      throw new Error(`${shown}: could not find these lines (re-read the file and retry):\n${old.slice(0, 6).join("\n")}`);
    }
    lines.splice(at, old.length, ...neu);
    diff += `@@ -${at - delta + 1},${old.length} +${at + 1},${neu.length} @@\n${h.lines.map((l) => `${l.op}${l.text}\n`).join("")}`;
    delta += neu.length - old.length;
    pos = at + neu.length;
  }
  const content = (bom ? "﻿" : "") + lines.join(eol) + (lines.length && trailing ? eol : "");
  return { content, diff };
}

/** Hunks of a unified diff (as produced above), optionally reversed, in the shape applyHunks takes. */
export function hunksFromUnified(diff: string, reverse = false): Hunk[] {
  const hunks: Hunk[] = [];
  let cur: Hunk | undefined;
  for (const l of diff.split("\n")) {
    if (l.startsWith("--- ") || l.startsWith("+++ ")) continue;
    if (l.startsWith("@@")) {
      hunks.push((cur = { lines: [], eof: false }));
      continue;
    }
    if (!cur || !l) continue;
    const op = reverse ? ({ "+": "-", "-": "+" } as Record<string, string>)[l[0]!] ?? l[0] : l[0];
    if (op === " " || op === "+" || op === "-") cur.lines.push({ op, text: l.slice(1) });
  }
  return hunks;
}
