import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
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
