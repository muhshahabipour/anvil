// Runs the real Windows sandbox helper (packages/sandbox-win). Skipped unless ANVIL_SANDBOX_TEST_HELPER points at a built one.
// A variable of its own: ANVIL_SANDBOX_HELPER for the whole run would sandbox every other test's commands, and they
// test the approval flow. node --test runs each file in its own process, so setting it here stays in this file.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runProcess, sandboxHelper, sandboxed, shellArgv } from "../src/index.ts";

if (process.env.ANVIL_SANDBOX_TEST_HELPER) process.env.ANVIL_SANDBOX_HELPER = process.env.ANVIL_SANDBOX_TEST_HELPER;
const helper = sandboxHelper();
const skip = helper ? false : "needs Windows and ANVIL_SANDBOX_TEST_HELPER";
const run = (roots: string[], cmd: string, cwd: string) =>
  runProcess(sandboxed(helper!, roots, shellArgv(cmd)), cwd, 120_000, new AbortController().signal, () => {});

test("workspace-write: writes inside the root, not outside; reads anywhere", { skip }, async () => {
  const root = mkdtempSync(join(tmpdir(), "anvil-sbx-root-"));
  const outside = mkdtempSync(join(tmpdir(), "anvil-sbx-out-"));
  try {
    const r = await run([root], [
      `Set-Content -LiteralPath '${join(root, "in.txt")}' -Value inside`,
      `New-Item -ItemType Directory '${join(root, "sub")}' | Out-Null; Set-Content '${join(root, "sub", "deep.txt")}' x`,
      `try { Set-Content -LiteralPath '${join(outside, "out.txt")}' -Value outside -ErrorAction Stop } catch { 'BLOCKED' }`,
      `Get-Content -LiteralPath '${join(root, "in.txt")}'`,
      "exit 7",
    ].join("; "), root);
    assert.equal(r.exitCode, 7, r.output);
    assert.equal(readFileSync(join(root, "in.txt"), "utf8").trim(), "inside");
    assert.ok(existsSync(join(root, "sub", "deep.txt")), r.output);
    assert.ok(!existsSync(join(outside, "out.txt")), "wrote outside the root");
    assert.match(r.output, /BLOCKED/);
    assert.match(r.output, /inside/);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("read-only: no writes at all", { skip }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "anvil-sbx-ro-"));
  try {
    const r = await run([], `try { Set-Content -LiteralPath '${join(dir, "x.txt")}' -Value x -ErrorAction Stop } catch { 'BLOCKED' }`, dir);
    assert.equal(r.exitCode, 0, r.output);
    assert.match(r.output, /BLOCKED/);
    assert.ok(!existsSync(join(dir, "x.txt")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the job ends whatever the command left running", { skip }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "anvil-sbx-job-"));
  try {
    const marker = join(dir, "alive.txt");
    // A detached child keeps writing; once the helper exits, the job must have killed it.
    await run([dir], `Start-Process -WindowStyle Hidden pwsh -ArgumentList '-NoProfile','-Command','while ($true) { Add-Content -LiteralPath ''${marker}'' x; Start-Sleep -Milliseconds 200 }'; Start-Sleep 2`, dir);
    const size = readFileSync(marker, "utf8").length;
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(readFileSync(marker, "utf8").length, size, "the background process outlived the command");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("helper errors are reported, not swallowed", { skip }, async () => {
  const r = await runProcess([helper!, "--", "no-such-program-anvil"], tmpdir(), 30_000, new AbortController().signal, () => {});
  assert.equal(r.exitCode, 125);
  assert.match(r.output, /anvil-sandbox: .*not found/);
});
