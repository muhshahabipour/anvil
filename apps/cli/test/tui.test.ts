import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createElement } from "react";
import { render } from "ink-testing-library";
import { startFakeProvider } from "@anvil/fake-provider";
import { Client } from "../src/client.ts";
import { copyText } from "../src/clipboard.ts";
import { codeBlocks, markdown, renderItem, visible } from "../src/render.ts";
import { App, complete, toInput } from "../src/tui.ts";

const plain = { color: false, links: false };

test("markdown: tables, lists, links and file paths for the terminal", () => {
  const out = markdown("See `src/a.ts:3` and [docs](https://x.dev).\n\n| A | B |\n|---|--:|\n| 1 | 22 |\n\n1. one\n2. two", { cwd: "/w", width: 80, style: plain });
  assert.match(out, /See src\/a\.ts:3 and docs \(https:\/\/x\.dev\)\./);
  assert.match(out, /A {3}B\n─ {2}──\n1 {2}22/); // B is right-aligned
  assert.match(out, /1\. one\n2\. two/);
  // With hyperlinks, a file path points at the file (with its line) and a web link at its URL.
  const linked = markdown("`src/a.ts:3` [docs](https://x.dev)", { cwd: "/w", width: 80, style: { color: true, links: true } });
  assert.ok(linked.includes(`\x1b]8;;${pathToFileURL(resolve("/w", "src/a.ts")).href}#L3\x1b\\src/a.ts:3`));
  assert.ok(linked.includes("\x1b]8;;https://x.dev\x1b\\docs"));
  assert.equal(visible(linked), "src/a.ts:3 docs".length);
});

test("renderItem: commands, edits and plans", () => {
  const o = { width: 80, style: plain };
  assert.match(renderItem({ id: "1", type: "commandExecution", command: ["bash", "-lc", "npm test"], cwd: "/w", status: "failed", exitCode: 1, output: "boom\n" }, o),
    /^\$ npm test {2}✘ exit 1\n {2}boom$/);
  const edit = renderItem({ id: "2", type: "fileChange", status: "applied",
    changes: [{ path: "a.ts", kind: "modify", unifiedDiff: "--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-old\n+new\n" }] }, o);
  assert.match(edit, /^Edited a\.ts \+1 -1\n {2}@@ -1 \+1 @@\n {2}-old\n {2}\+new$/);
});

test("composer: @path attaches files; Tab completes paths and commands", () => {
  assert.deepEqual(toInput("fix @src/a.ts now"), [{ type: "text", text: "fix @src/a.ts now" }, { type: "file", path: "src/a.ts" }]);
  const dir = mkdtempSync(join(tmpdir(), "anvil-complete-"));
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src", "app.ts"), "");
  writeFileSync(join(dir, "src", "api.ts"), "");
  assert.deepEqual(complete("look at @sr", dir), { text: "look at @src/", choices: ["src/"] });
  assert.deepEqual(complete("@src/a", dir), { text: "@src/ap", choices: ["src/api.ts", "src/app.ts"] });
  assert.equal(complete("/di", dir).text, "/diff ");
});

test("copy: code blocks come out as the model wrote them; over ssh the terminal clipboard is used", async () => {
  assert.deepEqual(codeBlocks("a\n\n```ts\nlet x = 1;\n```\n\ntext\n\n```\nsecond\n```"), ["let x = 1;", "second"]);
  const was = process.env.SSH_TTY;
  process.env.SSH_TTY = "/dev/pts/0"; // no local clipboard tool is tried over ssh
  try {
    let sent = "";
    assert.equal(await copyText("héllo\nworld", (s) => ((sent = s), true)), "terminal");
    assert.equal(sent, `\x1b]52;c;${Buffer.from("héllo\nworld").toString("base64")}\x07`);
    assert.equal(await copyText("x", () => false), undefined);
    assert.equal(await copyText("y".repeat(70_001), () => true), undefined);
  } finally {
    if (was === undefined) delete process.env.SSH_TTY; else process.env.SSH_TTY = was;
  }
});

async function until(what: string, ok: () => boolean, screen: () => string, ms = 10_000) {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}. The screen:\n${screen()}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

test("interactive session: a turn with an approval, a reply, slash commands", async (t) => {
  const fp = await startFakeProvider({ apiKey: "sk-test", script: [
    { toolCalls: [{ name: "shell", arguments: { command: "npm publish" } }] },
    { text: "Not published. The version is in `package.json:3`.\n\n| step | result |\n|---|---|\n| publish | declined |" },
  ] });
  t.after(() => fp.close());
  const home = mkdtempSync(join(tmpdir(), "anvil-tui-"));
  writeFileSync(join(home, "config.toml"), `model_provider = "fake"\nmodel = "fake-model"\n[model_providers.fake]\nname = "Fake"\nbase_url = "${fp.url}"\nwire_api = "chat"\napi_key_ref = "env:FAKE_KEY"\n`);
  process.env.FAKE_KEY = "sk-test";
  const client = new Client(join(home, "config.toml"), join(home, "data"));
  const opts = { cd: home } as Parameters<typeof App>[0]["opts"];
  const copied: string[] = [];
  const copy = async (text: string) => (copied.push(text), "clipboard" as const);
  const ui = render(createElement(App, { client, opts, prompt: "publish it", style: plain, copy }));
  t.after(async () => { ui.unmount(); await client.shutdown(); });
  const screen = () => ui.lastFrame() ?? "";

  await until("the approval", () => screen().includes("Run this command?"), screen);
  assert.match(screen(), /\$ npm publish/);
  ui.stdin.write("n");
  await until("the reply", () => screen().includes("Not published."), screen);
  await until("the turn to end", () => !screen().includes("working"), screen);
  assert.equal(screen().match(/› publish it/g)?.length, 1);
  assert.match(screen(), /✘ declined/);
  assert.match(screen(), /step {5}result\n.*\npublish {2}declined/);

  ui.stdin.write("/copy");
  ui.stdin.write("\r");
  await until("/copy", () => copied.length === 1, screen);
  assert.match(copied[0]!, /^Not published\. The version is in `package\.json:3`\.\n\n\| step \| result \|/); // the markdown, not the rendered table
  await until("the copy note", () => screen().includes("Copied the reply"), screen);
  ui.stdin.write("/copy code");
  ui.stdin.write("\r");
  await until("no code block", () => screen().includes("The last reply has no code block."), screen);
  assert.equal(copied.length, 1);

  ui.stdin.write("/mode full");
  ui.stdin.write("\r");
  await until("the mode change", () => screen().includes("mode: full"), screen);
  ui.stdin.write("/diff");
  ui.stdin.write("\r");
  await until("/diff", () => screen().includes("Nothing changed yet."), screen);
  ui.stdin.write("/nope");
  ui.stdin.write("\r");
  await until("unknown command", () => screen().includes("Unknown command /nope"), screen);
});

test("no settings: the reason is reported to the caller instead of vanishing with the screen", async (t) => {
  const before = process.env.ANVIL_HOME;
  const home = process.env.ANVIL_HOME = mkdtempSync(join(tmpdir(), "anvil-noconfig-"));
  t.after(() => { if (before === undefined) delete process.env.ANVIL_HOME; else process.env.ANVIL_HOME = before; });
  const client = new Client(join(home, "config.toml"));
  t.after(() => client.shutdown());
  const reason = await new Promise<string>((done) => {
    const app = render(createElement(App, { client, opts: {} as never, prompt: "", onFail: done }));
    t.after(() => app.unmount());
  });
  assert.match(reason, /config/);
});
