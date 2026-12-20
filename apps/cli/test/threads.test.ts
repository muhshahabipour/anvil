import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "../src/client.ts";

test("threads: rename, archive and restore, delete (a no-project chat loses its folder, a project keeps its files)", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "anvil-threads-"));
  const project = mkdtempSync(join(tmpdir(), "anvil-proj-"));
  writeFileSync(join(project, "keep.txt"), "mine");
  writeFileSync(join(home, "config.toml"), 'model_provider = "f"\nmodel = "m"\n[model_providers.f]\nname = "F"\nbase_url = "http://127.0.0.1:1"\nwire_api = "chat"\n');
  const c = new Client(join(home, "config.toml"), home);
  t.after(() => c.shutdown());
  await c.start("test");

  const chat = (await c.request("thread/start", {})).thread; // no project
  const proj = (await c.request("thread/start", { cwd: project })).thread;
  assert.ok(existsSync(chat.cwd));

  await c.request("thread/rename", { threadId: chat.id, title: "  My chat  " });
  assert.equal((await c.request("thread/list", {})).threads.find((x) => x.id === chat.id)?.title, "My chat");
  await assert.rejects(() => c.request("thread/rename", { threadId: chat.id, title: "   " }));

  await c.request("thread/archive", { threadId: proj.id, archived: true });
  assert.ok(!(await c.request("thread/list", {})).threads.some((x) => x.id === proj.id));
  assert.ok((await c.request("thread/list", { archived: true })).threads.some((x) => x.id === proj.id));
  await c.request("thread/archive", { threadId: proj.id, archived: false });

  await c.request("thread/delete", { threadId: chat.id });
  await c.request("thread/delete", { threadId: proj.id });
  const left = (await c.request("thread/list", {})).threads.map((x) => x.id);
  assert.ok(!left.includes(chat.id) && !left.includes(proj.id));
  assert.ok(!existsSync(chat.cwd), "the chat's private folder is gone");
  assert.ok(existsSync(join(project, "keep.txt")), "a project's files are never touched");
  await assert.rejects(() => c.request("thread/resume", { threadId: chat.id }));
});

test("attachments: saved under the data folder, text and images only, read back only from there", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "anvil-att-"));
  writeFileSync(join(home, "config.toml"), 'model_provider = "f"\nmodel = "m"\n[model_providers.f]\nname = "F"\nbase_url = "http://127.0.0.1:1"\nwire_api = "chat"\n');
  const c = new Client(join(home, "config.toml"), home);
  t.after(() => c.shutdown());
  await c.start("test");
  const b64 = (b: Buffer | string) => Buffer.from(b).toString("base64");
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

  const img = await c.request("attachment/save", { name: "../../evil/shot.png", data: b64(png) });
  assert.equal(img.kind, "image");
  assert.ok(img.path.startsWith(join(home, "uploads")), "the name cannot climb out of the folder");
  assert.match((await c.request("attachment/read", { path: img.path })).dataUrl, /^data:image\/png;base64,/);

  const txt = await c.request("attachment/save", { name: "notes.txt", data: b64("hello") });
  assert.equal(txt.kind, "file");
  assert.equal(readFileSync(txt.path, "utf8"), "hello");

  await assert.rejects(() => c.request("attachment/save", { name: "x.bin", data: b64(Buffer.from([1, 0, 2])) }), /not a text file/);
  const outside = join(home, "config.toml");
  await assert.rejects(() => c.request("attachment/read", { path: outside }), /not an attachment/);
  writeFileSync(join(home, "secret.png"), png);
  await assert.rejects(() => c.request("attachment/read", { path: join(home, "uploads", "..", "secret.png") }), /not an attachment/);
});
