import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyHunks, commit, parsePatch, planPatch } from "../src/index.ts";

const P = (body: string) => `*** Begin Patch\n${body}\n*** End Patch`;
const dir = () => mkdtempSync(join(tmpdir(), "anvil-patch-"));

test("update with context, two hunks, line numbers in the diff", () => {
  const src = ["a", "b", "c", "d", "e", "f", "g", "h"].join("\n") + "\n";
  const [op] = parsePatch(P(`*** Update File: x.txt\n@@\n a\n-b\n+B\n c\n@@\n g\n-h\n+H\n+I`));
  assert.equal(op?.type, "update");
  const r = applyHunks(src, (op as { hunks: any[] }).hunks, "x.txt");
  assert.equal(r.content, "a\nB\nc\nd\ne\nf\ng\nH\nI\n");
  assert.match(r.diff, /@@ -1,3 \+1,3 @@/);
  assert.match(r.diff, /@@ -7,2 \+7,3 @@/);
});

test("keeps CRLF, BOM and a missing final newline", () => {
  const [op] = parsePatch(P("*** Update File: x\n-two\n+TWO"));
  const hunks = (op as { hunks: any[] }).hunks;
  assert.equal(applyHunks("﻿one\r\ntwo\r\nthree\r\n", hunks, "x").content, "﻿one\r\nTWO\r\nthree\r\n");
  assert.equal(applyHunks("one\ntwo", hunks, "x").content, "one\nTWO");
});

test("forgiving matches: trailing spaces, indentation, smart quotes; anchors and end of file", () => {
  const src = "function f() {\n  return 'x';   \n}\nfunction g() {\n  return 'x';\n}\n";
  const [op] = parsePatch(P("*** Update File: f.js\n@@ function g() {\n-return ‘x’;\n+  return 'y';\n*** End of File"));
  const out = applyHunks(src, (op as { hunks: any[] }).hunks, "f.js").content;
  assert.equal(out, "function f() {\n  return 'x';   \n}\nfunction g() {\n  return 'y';\n}\n", "anchor picks g, not f");
  const [eof] = parsePatch(P("*** Update File: f.js\n+// end\n*** End of File"));
  assert.match(applyHunks(src, (eof as { hunks: any[] }).hunks, "f.js").content, /\}\n\/\/ end\n$/);
});

test("add, delete, move, and two updates to one file in one patch", async () => {
  const d = dir();
  writeFileSync(join(d, "old.txt"), "keep\nx\n");
  writeFileSync(join(d, "gone.txt"), "bye\n");
  const plan = planPatch(parsePatch(P([
    "*** Add File: src/new.ts", "+export const n = 1;",
    "*** Delete File: gone.txt",
    "*** Update File: old.txt", "-x", "+y",
    "*** Update File: old.txt", "*** Move to: moved.txt", " keep", "-y", "+z",
  ].join("\n"))), d);
  assert.deepEqual(plan.changes.map((c) => c.kind), ["add", "delete", "modify", "rename"]);
  await commit(plan);
  assert.equal(readFileSync(join(d, "src/new.ts"), "utf8"), "export const n = 1;\n");
  assert.equal(existsSync(join(d, "gone.txt")), false);
  assert.equal(existsSync(join(d, "old.txt")), false);
  assert.equal(readFileSync(join(d, "moved.txt"), "utf8"), "keep\nz\n");
});

test("a failing hunk changes nothing on disk", () => {
  const d = dir();
  writeFileSync(join(d, "a.txt"), "1\n");
  assert.throws(() => planPatch(parsePatch(P("*** Add File: b.txt\n+b\n*** Update File: a.txt\n-nope\n+x")), d), /could not find/);
  assert.equal(existsSync(join(d, "b.txt")), false);
});

test("malformed patches explain the problem", () => {
  assert.throws(() => parsePatch("*** Update File: x\n-a"), /Begin Patch/);
  assert.throws(() => parsePatch(P("*** Add File: x\nno plus")), /must start with "\+"/);
  assert.throws(() => parsePatch(P("*** Frobnicate: x")), /expected/);
  assert.throws(() => planPatch(parsePatch(P("*** Update File: missing.txt\n-a\n+b")), dir()), /file not found/);
});
