import { test } from "node:test";
import assert from "node:assert/strict";
import { applyHunks, parsePatch, planPatch } from "@anvil/core/patch";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAfter } from "../src/diff.ts";

// Build real FileChanges the way the core does, from a patch against a real file.
function change(original: string, patch: string) {
  const d = mkdtempSync(join(tmpdir(), "anvil-vsdiff-"));
  writeFileSync(join(d, "f.ts"), original);
  const plan = planPatch(parsePatch(`*** Begin Patch\n${patch}\n*** End Patch`), d);
  return { change: plan.changes[0]!, after: plan.writes.find((w) => w.content !== null)?.content ?? "" };
}

const ORIGINAL = "import x from 'x';\n\nexport function f() {\n  return 1;\n}\n\nexport function g() {\n  return 2;\n}\n";

test("pending modify: before is the disk, after is the proposal", () => {
  const { change: c, after } = change(ORIGINAL, "*** Update File: f.ts\n@@ export function g() {\n-  return 2;\n+  return 3;");
  assert.deepEqual(beforeAfter(c, ORIGINAL, false), { before: ORIGINAL, after });
});

test("applied modify: before is rebuilt by running the diff backwards", () => {
  const { change: c, after } = change(ORIGINAL, "*** Update File: f.ts\n export function f() {\n-  return 1;\n+  return 10;\n+  // two\n }");
  assert.deepEqual(beforeAfter(c, after, true), { before: ORIGINAL, after });
});

test("adds and deletes", () => {
  const add = change(ORIGINAL, "*** Add File: new.ts\n+a\n+b").change;
  assert.deepEqual(beforeAfter(add, undefined, false), { before: "", after: "a\nb\n" });
  const del = change(ORIGINAL, "*** Delete File: f.ts").change;
  assert.deepEqual(beforeAfter(del, undefined, true), { before: ORIGINAL, after: "" });
});

test("a file edited since the change is reported, not guessed", () => {
  const { change: c } = change(ORIGINAL, "*** Update File: f.ts\n-  return 1;\n+  return 10;");
  assert.throws(() => beforeAfter(c, "something else entirely\n", true), /could not find/);
  assert.ok(applyHunks); // the same applier the core uses
});
