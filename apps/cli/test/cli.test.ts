import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { startFakeProvider } from "@anvil/fake-provider";

const MAIN = join(import.meta.dirname, "../src/main.ts");

async function cli(t: import("node:test").TestContext, script: Parameters<typeof startFakeProvider>[0]["script"], args: string[]) {
  const fp = await startFakeProvider({ apiKey: "sk-test", script });
  t.after(() => fp.close());
  const home = mkdtempSync(join(tmpdir(), "anvil-cli-"));
  writeFileSync(join(home, "config.toml"), `model_provider = "fake"
model = "fake-model"
[model_providers.fake]
name = "Fake"
base_url = "${fp.url}"
wire_api = "chat"
api_key_ref = "env:FAKE_KEY"
`);
  const env = { ...process.env, ANVIL_HOME: home, FAKE_KEY: "sk-test" };
  try {
    const r = await promisify(execFile)(process.execPath, [MAIN, ...args], { env, cwd: home });
    return { ...r, code: 0, fp };
  } catch (e: any) {
    return { stdout: e.stdout as string, stderr: e.stderr as string, code: e.code as number, fp };
  }
}

test("exec prints the answer to stdout and the thread id to stderr", async (t) => {
  const r = await cli(t, [{ text: "Hello from the fake model." }], ["exec", "say", "hello"]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout, "Hello from the fake model.");
  assert.match(r.stderr, /thread th_\w+ · completed/);
});

test("exec --json emits protocol notifications", async (t) => {
  const r = await cli(t, [{ text: "hi" }], ["exec", "--json", "hello"]);
  const events = r.stdout.trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(events.at(-1).method, "turn/completed");
  assert.equal(events.at(-1).params.status, "completed");
  assert.ok(events.some((e) => e.method === "item/delta" && e.params.delta === "hi"));
});

test("provider failures exit non-zero with a readable message", async (t) => {
  const r = await cli(t, [{ status: 400, message: "model not found" }], ["exec", "hi"]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /HTTP 400: model not found/);
});

test("providers test reports tool support", async (t) => {
  const r = await cli(t, [{ toolCalls: [{ name: "ping", arguments: { value: "pong" } }] }], ["providers", "test", "fake"]);
  assert.equal(r.code, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.ok, true);
  assert.equal(out.tools, true);
});
