import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { ProviderConfig } from "@anvil/protocol";
import { startFakeProvider, type Step } from "@anvil/fake-provider";
import { createProvider, runTurn, Store, Thread, type Tool } from "../src/index.ts";

const WIRES = ["chat", "responses", "anthropic"] as const;

async function setup(t: import("node:test").TestContext, script: Step[], wireApi: (typeof WIRES)[number] = "chat") {
  const fp = await startFakeProvider({ apiKey: "k", script });
  t.after(() => fp.close());
  const home = mkdtempSync(join(tmpdir(), "anvil-"));
  const store = new Store(home);
  const provider = createProvider(ProviderConfig.parse({ name: "fake", baseUrl: fp.url, wireApi, maxRetries: 2 }), "k");
  const events: [string, any][] = [];
  const thread = Thread.create(store, { cwd: home, model: "fake-model" });
  const deps = (tools: Tool[] = [], signal = new AbortController().signal) => ({
    store, provider, model: "fake-model", tools, signal,
    emit: (m: string, p: unknown) => { events.push([m, p]); },
  });
  return { fp, store, thread, events, deps };
}

const echo: Tool = {
  name: "echo",
  description: "Echo text back",
  args: z.object({ text: z.string() }),
  run: async (a: { text: string }) => `echo:${a.text}`,
};

for (const wire of WIRES) {
  test(`tool loop, usage and resume over wire_api=${wire}`, async (t) => {
    const { fp, store, thread, events, deps } = await setup(t, [
      { reasoning: "Need the echo tool.", toolCalls: [{ name: "echo", arguments: { text: "hi" } }], usage: { prompt: 20, completion: 5 } },
      { text: "Echoed: hi", usage: { prompt: 30, completion: 4 } },
    ], wire);

    const r = await runTurn(thread, [{ type: "text", text: "say hi via echo" }], deps([echo]));
    assert.equal(r.status, "completed", r.error);

    assert.deepEqual(thread.items.map((i) => i.type), ["userMessage", "reasoning", "agentMessage"]);
    assert.deepEqual(thread.items.at(-1), { ...thread.items.at(-1), type: "agentMessage", text: "Echoed: hi" });
    assert.equal((thread.items[1] as { text: string }).text, "Need the echo tool.");

    assert.equal(fp.requests.length, 2);
    assert.match(JSON.stringify(fp.requests[0]), /"echo"/, "tool spec is sent");
    assert.match(JSON.stringify(fp.requests[1]), /echo:hi/, "tool result reaches the model");

    const usage = events.filter(([m]) => m === "thread/tokenUsage").at(-1)?.[1].usage;
    assert.equal(usage.input, 50);
    assert.equal(usage.output, 9);
    assert.equal(usage.contextUsed, 34);

    assert.equal(events.at(-1)?.[0], "turn/completed");
    const again = Thread.resume(store, thread.summary.id);
    assert.deepEqual(again.items, thread.items);
    assert.deepEqual(again.messages, thread.messages);
    assert.equal(again.summary.title, "say hi via echo");
    assert.deepEqual(store.list().map((s) => s.id), [thread.summary.id]);
  });
}

test("bad tool calls are reported to the model, not fatal", async (t) => {
  const { fp, thread, deps } = await setup(t, [
    { toolCalls: [{ name: "nope", arguments: {} }, { name: "echo", arguments: { wrong: 1 } }] },
    { text: "ok" },
  ]);
  const r = await runTurn(thread, [{ type: "text", text: "go" }], deps([echo]));
  assert.equal(r.status, "completed");
  const second = JSON.stringify(fp.requests[1]);
  assert.match(second, /unknown tool \\"nope\\"/);
  assert.match(second, /invalid arguments for echo/);
});

test("429 is retried and surfaced as a retrying error event", async (t) => {
  const { fp, thread, events, deps } = await setup(t, [{ status: 429 }, { text: "fine" }]);
  const r = await runTurn(thread, [{ type: "text", text: "hi" }], deps());
  assert.equal(r.status, "completed");
  assert.equal(fp.requests.length, 2);
  assert.ok(events.some(([m, p]) => m === "error" && p.retrying));
});

test("auth errors fail the turn without retrying", async (t) => {
  const { fp, thread, deps } = await setup(t, [{ status: 401, message: "bad key" }]);
  const r = await runTurn(thread, [{ type: "text", text: "hi" }], deps());
  assert.equal(r.status, "failed");
  assert.match(r.error ?? "", /401.*bad key/);
  assert.equal(fp.requests.length, 1);
});

test("interrupt mid-stream keeps partial text; interrupt mid-tool leaves a valid history", async (t) => {
  const { thread, events, deps } = await setup(t, [
    { text: "one two three four five six seven eight", delayMs: 30 },
    { toolCalls: [{ name: "wait", arguments: {} }] },
    { text: "after" },
  ]);

  const ac1 = new AbortController();
  const p1 = runTurn(thread, [{ type: "text", text: "count" }], deps([], ac1.signal));
  while (!events.some(([m]) => m === "item/delta")) await new Promise((r) => setTimeout(r, 5));
  ac1.abort();
  assert.equal((await p1).status, "interrupted");
  const partial = thread.items.at(-1) as { type: string; text: string };
  assert.equal(partial.type, "agentMessage");
  assert.ok(partial.text.length > 0 && partial.text.length < 39, "partial text is kept");

  const ac2 = new AbortController();
  const wait: Tool = { name: "wait", description: "waits", args: z.object({}),
    run: (_a, ctx) => new Promise((_r, reject) => ctx.signal.addEventListener("abort", () => reject(new Error("aborted")))) };
  const p2 = runTurn(thread, [{ type: "text", text: "wait" }], deps([wait], ac2.signal));
  setTimeout(() => ac2.abort(), 50);
  assert.equal((await p2).status, "interrupted");
  const last = thread.messages.at(-1);
  assert.equal(last?.role, "tool", "the dangling tool call got an answer");

  const r3 = await runTurn(thread, [{ type: "text", text: "go on" }], deps([wait]));
  assert.equal(r3.status, "completed");
});
