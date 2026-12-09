import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findBrowser, browserTool } from "../src/tools/browser.ts";

test("browser: open, snapshot, fill, click, screenshot, with approvals", { skip: !findBrowser() && "no Chrome/Edge installed", timeout: 60_000 }, async (t) => {
  const srv = createServer((_q, r) => r.setHeader("content-type", "text/html").end(
    `<title>Demo</title><h1>Hello page</h1><input placeholder="name"><button onclick="document.title='Hi '+document.querySelector('input').value">Greet</button>`));
  await new Promise<void>((ok) => srv.listen(0, "127.0.0.1", ok));
  t.after(() => srv.close());
  const url = `http://127.0.0.1:${(srv.address() as { port: number }).port}/`;
  const tool = browserTool(mkdtempSync(join(tmpdir(), "anvil-br-")))!;
  const asked: string[] = [];
  const ctx = { session: { paths: new Set<string>() }, started() {}, completed() {},
    approveMcp: async (_i: string, _s: string, tool: string) => (asked.push(tool), "deny" as const) } as never;
  const run = (a: object) => tool.run(tool.args.parse(a), ctx);
  t.after(() => void run({ action: "close" })); // never leave Chrome running, even when an assertion fails

  assert.match(String(await run({ action: "open", url })), /declined/); // nothing opens without approval
  await assert.rejects(() => run({ action: "open", url: "file:///etc/passwd" }), /http and https/);

  (ctx as any).approveMcp = async (_i: string, _s: string, tool: string) => (asked.push(tool), "approve_for_session" as const);
  await run({ action: "open", url });
  const snap = String(await run({ action: "snapshot" }));
  assert.match(snap, /Hello page/);
  assert.match(snap, /\[1\] input/);
  assert.match(snap, /\[2\] button\(submit\) Greet/);
  await run({ action: "fill", ref: 1, text: "Ada" });
  await run({ action: "click", ref: 2 });
  assert.match(String(await run({ action: "snapshot" })), /^Page[^]*Hi Ada/);
  const shot = (await run({ action: "screenshot" })) as { images: { data: string }[] };
  assert.ok(shot.images[0]!.data.length > 1000);
  await run({ action: "close" });
});
