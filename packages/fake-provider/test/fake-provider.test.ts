import { test } from "node:test";
import assert from "node:assert/strict";
import { startFakeProvider } from "../src/index.ts";

/** Minimal SSE reader: what a chat adapter will do, kept here only to check the stream shape. */
async function readStream(res: Response) {
  const events: any[] = [];
  for (const block of (await res.text()).split("\n\n")) {
    const data = block.replace(/^data: /, "").trim();
    if (data && data !== "[DONE]") events.push(JSON.parse(data));
  }
  let text = "";
  const args: string[] = [];
  let finish: string | undefined;
  for (const e of events) {
    const ch = e.choices[0];
    if (!ch) continue;
    text += ch.delta.content ?? "";
    for (const t of ch.delta.tool_calls ?? []) args[t.index] = (args[t.index] ?? "") + (t.function?.arguments ?? "");
    finish = ch.finish_reason ?? finish;
  }
  return { events, text, args, finish, usage: events.at(-1)?.usage };
}

const post = (url: string, body: object, key = "k") =>
  fetch(`${url}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
  });

test("streams scripted text, then tool calls split across chunks, then errors", async (t) => {
  const fp = await startFakeProvider({
    apiKey: "k",
    script: [
      { text: "Running the tests now.", usage: { prompt: 10, completion: 5 } },
      { toolCalls: [{ name: "shell", arguments: { command: ["npm", "test"] } }] },
      { status: 429 },
    ],
  });
  t.after(() => fp.close());

  const a = await readStream(await post(fp.url, { model: "m", stream: true, stream_options: { include_usage: true }, messages: [] }));
  assert.equal(a.text, "Running the tests now.");
  assert.ok(a.events.length > 4, "text should arrive as several deltas");
  assert.equal(a.finish, "stop");
  assert.equal(a.usage.total_tokens, 15);

  const b = await readStream(await post(fp.url, { model: "m", stream: true, messages: [] }));
  assert.equal(b.finish, "tool_calls");
  assert.deepEqual(JSON.parse(b.args[0]!), { command: ["npm", "test"] });

  assert.equal((await post(fp.url, { stream: true })).status, 429);
  assert.equal((await post(fp.url, { stream: true })).status, 500, "exhausted script is loud");
  assert.equal(fp.requests.length, 4);
});

test("auth, models list and non-streaming replies", async (t) => {
  const fp = await startFakeProvider({ apiKey: "k", models: ["a", "b"], script: [{ text: "hi" }] });
  t.after(() => fp.close());

  assert.equal((await post(fp.url, {}, "wrong")).status, 401);
  const models = await (await fetch(`${fp.url}/models`, { headers: { authorization: "Bearer k" } })).json();
  assert.deepEqual(models.data.map((m: { id: string }) => m.id), ["a", "b"]);
  const r = await (await post(fp.url, { messages: [] })).json();
  assert.equal(r.choices[0].message.content, "hi");
});
