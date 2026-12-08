// Rebuild "before" and "after" file contents from a change's unified diff, for VS Code's side-by-side diff editor.
// Reuses the core's patch applier, run forwards (proposed patch) or backwards (already applied).
import { applyHunks, hunksFromUnified } from "@anvil/core/patch";
import type { FileChange } from "@anvil/protocol";

const addedLines = (diff: string, sign: "+" | "-") =>
  diff.split("\n").filter((l) => l.startsWith(sign) && !l.startsWith(sign.repeat(3) + " ")).map((l) => l.slice(1));

/**
 * `current` is what is on disk now (at the new path for renames), or undefined if the file does not exist.
 * Throws if the file has changed since, so the hunks no longer fit.
 */
export function beforeAfter(change: FileChange, current: string | undefined, applied: boolean): { before: string; after: string } {
  const text = (lines: string[]) => (lines.length ? lines.join("\n") + "\n" : "");
  switch (change.kind) {
    case "add":
      return { before: "", after: applied ? current ?? "" : text(addedLines(change.unifiedDiff, "+")) };
    case "delete":
      return { before: applied ? text(addedLines(change.unifiedDiff, "-")) : current ?? "", after: "" };
    default: {
      if (current === undefined) throw new Error(`${change.movePath ?? change.path} no longer exists`);
      const other = applyHunks(current, hunksFromUnified(change.unifiedDiff, applied), change.path).content;
      return applied ? { before: other, after: current } : { before: current, after: other };
    }
  }
}
