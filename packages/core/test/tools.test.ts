import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProviderConfig, type ApprovalDecision } from "@anvil/protocol";
import { startFakeProvider, type Step } from "@anvil/fake-provider";
import { createProvider, defaultTools, runProcess, runTurn, shellArgv, Store, Thread, type ApprovalRequest, type TurnDeps } from "../src/index.ts";

async function agent(t: import("node:test").TestContext, script: Step[], answers: ApprovalDecision[] = [],
  policy: NonNullable<TurnDeps["policy"]> = { approvalPolicy: "on-request", sandboxMode: "workspace-write" }) {
  const fp = await startFakeProvider({ script });
  t.after(() => fp.close());
  const ws = mkdtempSync(join(tmpdir(), "anvil-ws-"));
  const store = new Store(mkdtempSync(join(tmpdir(), "anvil-home-")));
  const thread = Thread.create(store, { cwd: ws, model: "m" });
  const asked: ApprovalRequest[] = [];
  const events: [string, any][] = [];
  const run = (text: string) => runTurn(thread, [{ type: "text", text }], {
    store, model: "m", tools: defaultTools(), policy, signal: new AbortController().signal,
    provider: createProvider(ProviderConfig.parse({ name: "f", baseUrl: fp.url, wireApi: "chat" })),
    emit: (m, p) => { events.push([m, p]); },
    approve: async (req) => (asked.push(req), answers.shift() ?? "deny"),
  });
  const toolOutputs = () => thread.messages.flatMap((m) => (m.role === "tool" ? [m.output] : []));
  return { ws, thread, asked, events, run, toolOutputs, fp };
}

const call = (name: string, args: Record<string, unknown>): Step => ({ toolCalls: [{ name, arguments: args }] });

test("the model writes a file with apply_patch, reads it back with a safe command, and plans", async (t) => {
  const a = await agent(t, [
    call("update_plan", { plan: [{ step: "write hello", status: "in_progress" }] }),
    call("apply_patch", { patch: "*** Begin Patch\n*** Add File: hello.txt\n+hello world\n*** End Patch" }),
    call("shell", { command: "cat hello.txt" }),
    { text: "Done." },
  ]);
  const r = await a.run("make hello.txt");
  assert.equal(r.status, "completed", r.error);
  assert.equal(readFileSync(join(a.ws, "hello.txt"), "utf8"), "hello world\n");
  assert.equal(a.asked.length, 0, "workspace patch + known-safe read need no approval");
  assert.match(a.toolOutputs()[2]!, /Exit code: 0[\s\S]*hello world/);
  assert.deepEqual(a.thread.items.map((i) => i.type), ["userMessage", "plan", "fileChange", "commandExecution", "agentMessage"]);
  assert.ok(a.events.some(([m, p]) => m === "item/delta" && p.stream === "stdout" && /hello world/.test(p.delta)));
});

test("unknown commands ask; deny is reported; approve_for_session covers the prefix", async (t) => {
  const a = await agent(t, [
    call("shell", { command: "node -p 1", justification: "check node" }),
    call("shell", { command: "node -p 2" }),
    call("shell", { command: "node -p 3" }),
    { text: "ok" },
  ], ["deny", "approve_for_session"]);
  await a.run("go");
  assert.equal(a.asked.length, 2, "third call reuses the session rule");
  assert.equal(a.asked[0]?.method, "approval/exec");
  assert.equal(a.asked[0]?.params.reason, "check node");
  const out = a.toolOutputs();
  assert.match(out[0]!, /declined/);
  assert.match(out[1]!, /Exit code: 0[\s\S]*2/);
  assert.match(out[2]!, /Exit code: 0[\s\S]*3/);
});

test("patches outside the workspace ask; never-policy denies without asking", async (t) => {
  // tmpdir() is itself a writable root, so the target must be outside both it and the workspace.
  const target = process.platform === "win32" ? "C:\\anvil-test-outside\\x.txt" : "/anvil-test-outside/x.txt";
  const patch = `*** Begin Patch\n*** Add File: ${target}\n+x\n*** End Patch`;
  const a = await agent(t, [call("apply_patch", { patch }), { text: "ok" }], ["deny"]);
  await a.run("go");
  assert.equal(a.asked[0]?.method, "approval/patch");
  assert.equal(existsSync(target), false);
  assert.match(a.toolOutputs()[0]!, /declined/);

  const b = await agent(t, [call("apply_patch", { patch }), { text: "ok" }], [], { approvalPolicy: "never", sandboxMode: "workspace-write" });
  await b.run("go");
  assert.equal(b.asked.length, 0);
  assert.match(b.toolOutputs()[0]!, /outside the writable roots/);
});

test("abort at approval ends the turn as interrupted with a valid history", async (t) => {
  const a = await agent(t, [call("shell", { command: "npm publish" }), { text: "next turn works" }], ["abort"]);
  assert.equal((await a.run("go")).status, "interrupted");
  assert.equal(a.thread.messages.at(-1)?.role, "tool");
  assert.equal((await a.run("again")).status, "completed");
});

test("patch errors go back to the model instead of failing the turn", async (t) => {
  const a = await agent(t, [
    call("apply_patch", { patch: "*** Begin Patch\n*** Update File: nope.txt\n-a\n+b\n*** End Patch" }),
    { text: "I'll create it instead." },
  ]);
  assert.equal((await a.run("go")).status, "completed");
  assert.match(a.toolOutputs()[0]!, /error: file not found: nope.txt/);
});

test("runProcess: timeout kills the whole tree, output streams, exit codes", async () => {
  const cwd = tmpdir();
  const never = new AbortController().signal;
  const chunks: string[] = [];
  const ok = await runProcess(shellArgv(process.platform === "win32"
    ? "Write-Output out; [Console]::Error.WriteLine('err'); exit 3" // PowerShell has no 1>&2
    : "echo out; echo err 1>&2; exit 3"), cwd, 10_000, never, (_s, d) => chunks.push(d));
  assert.equal(ok.exitCode, 3);
  assert.match(ok.output, /out/);
  assert.match(chunks.join(""), /err/);

  const t0 = Date.now();
  const slow = await runProcess(shellArgv(process.platform === "win32" ? "Start-Sleep 30" : "sleep 30 & sleep 30; wait"), cwd, 1000, never, () => {});
  assert.ok(slow.timedOut);
  assert.ok(Date.now() - t0 < 5000, "killed promptly");

  const ac = new AbortController();
  const p = runProcess(shellArgv(process.platform === "win32" ? "Start-Sleep 30" : "sleep 30"), cwd, 60_000, ac.signal, () => {});
  setTimeout(() => ac.abort(), 200);
  assert.notEqual((await p).exitCode, 0);

  const missing = await runProcess(["definitely-not-a-real-binary-xyz"], cwd, 5000, never, () => {});
  assert.equal(missing.exitCode, null);
  assert.match(missing.output, /ENOENT/);
});

test("update_plan updates one plan card per turn instead of adding new ones", async (t) => {
  const a = await agent(t, [
    call("update_plan", { plan: [{ step: "one", status: "in_progress" }, { step: "two", status: "pending" }] }),
    call("update_plan", { plan: [{ step: "one", status: "completed" }, { step: "two", status: "completed" }] }),
    { text: "done" },
  ]);
  await a.run("go");
  const plans = a.thread.items.filter((i) => i.type === "plan");
  assert.equal(plans.length, 1);
  assert.deepEqual(plans[0]?.type === "plan" && plans[0].steps.map((s) => s.status), ["completed", "completed"]);
});
