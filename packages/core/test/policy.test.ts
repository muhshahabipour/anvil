import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decideExec, decidePatch, insideRoots, isKnownSafe, prefixRule, sessionRule, type Policy, type SessionRules } from "../src/index.ts";

const rules = (): SessionRules => ({ commandPrefixes: [], paths: new Set() });
const pol = (approvalPolicy: Policy["approvalPolicy"], sandboxMode: Policy["sandboxMode"], roots = ["/w"]): Policy =>
  ({ approvalPolicy, sandboxMode, writableRoots: roots });

test("known-safe commands are read-only and unchained", () => {
  for (const c of ["ls -la", "git status", "git diff HEAD~1", "rg TODO src", "Get-ChildItem -Recurse", "cat package.json"]) assert.ok(isKnownSafe(c), c);
  for (const c of ["rm -rf x", "git push", "git diff --output=x", "ls; rm x", "cat a > b", "echo $(whoami)", "rg --pre sh x",
    "find . -delete", "npm test", "ls | Remove-Item", "cat a\nrm b"]) assert.ok(!isKnownSafe(c), c);
});

test("exec decisions across policies without an OS sandbox", () => {
  assert.equal(decideExec("git status", pol("on-request", "workspace-write"), rules()), "run");
  assert.equal(decideExec("npm test", pol("on-request", "workspace-write"), rules()), "ask");
  assert.equal(decideExec("npm test", pol("never", "workspace-write"), rules()), "deny");
  assert.equal(decideExec("npm test", pol("on-request", "full-access"), rules()), "run");
  assert.equal(decideExec("npm test", pol("untrusted", "full-access"), rules()), "ask");
});

test("session prefixes allow repeats but never a chained command", () => {
  const s = rules();
  s.commandPrefixes.push(prefixRule("npm test -- --watch"));
  assert.deepEqual(s.commandPrefixes, ["npm test"]);
  assert.equal(decideExec("npm test -- other", pol("on-request", "read-only"), s), "run");
  assert.equal(decideExec("npm test && rm -rf .", pol("on-request", "read-only"), s), "ask");
  assert.equal(decideExec("npm install", pol("on-request", "read-only"), s), "ask");
  assert.equal(prefixRule("node -e 1"), "node");
});

test("patch decisions: inside roots run, outside ask, read-only asks", () => {
  assert.equal(decidePatch(["/w/a.ts"], pol("on-request", "workspace-write"), rules()), "run");
  assert.equal(decidePatch(["/w/a.ts", "/etc/hosts"], pol("on-request", "workspace-write"), rules()), "ask");
  assert.equal(decidePatch(["/etc/hosts"], pol("never", "workspace-write"), rules()), "deny");
  assert.equal(decidePatch(["/w/a.ts"], pol("on-request", "read-only"), rules()), "ask");
  const s = rules();
  s.paths.add("/w/a.ts");
  assert.equal(decidePatch(["/w/a.ts"], pol("untrusted", "read-only"), s), "run");
});

test("symlinks out of the workspace count as outside", { skip: process.platform === "win32" && "symlinks need admin on Windows" }, () => {
  const base = mkdtempSync(join(tmpdir(), "anvil-pol-"));
  const ws = join(base, "ws");
  const outside = join(base, "outside");
  mkdirSync(ws);
  mkdirSync(outside);
  symlinkSync(outside, join(ws, "link"));
  assert.ok(insideRoots(join(ws, "src/new/file.ts"), [ws]), "not-yet-existing paths inside are fine");
  assert.ok(!insideRoots(join(ws, "link/file.ts"), [ws]), "escape through a symlink is caught");
  assert.ok(!insideRoots(join(ws, "../outside/x"), [ws]));
});

test("with the OS sandbox, commands run unasked; escalation always asks", () => {
  const sb = (approvalPolicy: Policy["approvalPolicy"], sandboxMode: Policy["sandboxMode"]): Policy => ({ ...pol(approvalPolicy, sandboxMode), osSandbox: true });
  assert.equal(decideExec("npm test", sb("on-request", "workspace-write"), rules()), "run");
  assert.equal(decideExec("npm test", sb("never", "read-only"), rules()), "run");
  assert.equal(decideExec("npm test", sb("untrusted", "workspace-write"), rules()), "ask");
  assert.equal(decideExec("git status", sb("on-request", "workspace-write"), rules(), true), "ask");
  assert.equal(decideExec("npm i -g x", sb("never", "workspace-write"), rules(), true), "deny");
  assert.equal(decideExec("npm i -g x", sb("on-request", "full-access"), rules(), true), "run");

  // An escalated approval covers escalated repeats only, and a sandboxed approval never covers escalation.
  const s = rules();
  s.commandPrefixes.push(sessionRule("npm i -g x", true), sessionRule("npm test", false));
  assert.deepEqual(s.commandPrefixes, ["!npm i", "npm test"]);
  assert.equal(decideExec("npm i -g y", sb("on-request", "workspace-write"), s, true), "run");
  assert.equal(decideExec("npm test", sb("on-request", "workspace-write"), s, true), "ask");
  assert.equal(decideExec("npm i -g y", sb("untrusted", "workspace-write"), s), "ask");
});
