import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProviderConfig } from "@anvil/protocol";
import { startFakeProvider, type Step } from "@anvil/fake-provider";
import { createProvider, runTurn, Store, Thread } from "../src/index.ts";

async function setup(t: import("node:test").TestContext, script: Step[], contextWindow?: number) {
  const fp = await startFakeProvider({ script });
  t.after(() => fp.close());
  const store = new Store(mkdtempSync(join(tmpdir(), "anvil-c-")));
  const thread = Thread.create(store, { cwd: tmpdir(), model: "m" });
  const turn = (text: string) => runTurn(thread, [{ type: "text", text }], {
    store, model: "m", tools: [], signal: new AbortController().signal, emit: () => {},
    provider: createProvider(ProviderConfig.parse({ name: "f", baseUrl: fp.url, wireApi: "chat", maxRetries: 0 })),
    ...(contextWindow ? { info: { contextWindow, supportsTools: true, supportsImages: false, supportsReasoning: false } } : {}),
  });
  return { fp, store, thread, turn };
}

test("/compact replaces the model's history with a summary; the timeline keeps everything; resume sees the summary", async (t) => {
  const { fp, store, thread, turn } = await setup(t, [
    { text: "First answer." },
    { text: "Goal: build X. Files: a.ts done. Open: write tests." }, // the summary
    { text: "Continuing from the summary." },
  ]);
  await turn("build X");
  assert.equal((await turn("/compact")).status, "completed");
  assert.equal(fp.requests.length, 2, "/compact makes exactly one (summary) request");
  assert.match(JSON.stringify(fp.requests[1]), /USER: build X[\s\S]*ASSISTANT: First answer/);
  assert.equal(thread.messages.length, 1);
  assert.match(JSON.stringify(thread.messages[0]), /Goal: build X/);
  const item = thread.items.find((i) => i.type === "contextCompaction");
  assert.deepEqual(item && { auto: item.type === "contextCompaction" && item.auto }, { auto: false });

  await turn("now the tests");
  const sent = JSON.stringify(fp.requests[2]);
  assert.match(sent, /Goal: build X/);
  assert.doesNotMatch(sent, /First answer/, "old messages are gone from what the model sees");
  assert.deepEqual(Thread.resume(store, thread.summary.id).messages, thread.messages);
});

test("a context-length error compacts once and retries the same request", async (t) => {
  const { fp, thread, turn } = await setup(t, [
    { text: "Early answer." },
    { status: 400, message: "This model's maximum context length is 8192 tokens. Please reduce the length of the messages." },
    { text: "Summary: earlier work on the parser." },
    { text: "Done after compaction." },
  ]);
  await turn("start");
  const r = await turn("next step");
  assert.equal(r.status, "completed", r.error);
  assert.equal(thread.items.at(-1)?.type === "agentMessage" && thread.items.at(-1)?.type, "agentMessage");
  assert.match(JSON.stringify(fp.requests[3]), /Summary: earlier work[\s\S]*The request you are working on now:[\s\S]*next step/);
  assert.ok(thread.items.some((i) => i.type === "contextCompaction" && i.auto));
});

test("near a known context window, the loop compacts before the next request", async (t) => {
  const { fp, thread, turn } = await setup(t, [
    { text: "Big answer.", usage: { prompt: 900, completion: 50 } },
    { text: "Summary of the big answer." },
    { text: "Small again." },
  ], 1000);
  await turn("first");
  await turn("second");
  assert.equal(fp.requests.length, 3);
  assert.match(JSON.stringify(fp.requests[2]), /Summary of the big answer[\s\S]*second/);
  assert.ok(thread.items.some((i) => i.type === "contextCompaction"));
});
