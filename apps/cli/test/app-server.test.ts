import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lineSplitter } from "@anvil/protocol";
import { startFakeProvider } from "@anvil/fake-provider";

const MAIN = join(import.meta.dirname, "../src/main.ts");

/** A bare JSON-RPC client over the server's stdio, auto-answering approvals with `decide`. */
function connect(env: NodeJS.ProcessEnv, decide: (method: string, params: any) => string) {
  const child = spawn(process.execPath, [MAIN, "app-server"], { env, stdio: ["pipe", "pipe", "inherit"] });
  const waiting = new Map<number, { ok: (r: any) => void; fail: (e: Error) => void }>();
  const notes: { method: string; params: any }[] = [];
  const watchers: (() => void)[] = [];
  let id = 0;
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", lineSplitter((line) => {
    const m = JSON.parse(line);
    if ("method" in m && "id" in m) {
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { decision: decide(m.method, m.params) } }) + "\n");
    } else if ("method" in m) {
      notes.push(m);
      watchers.forEach((w) => w());
    } else {
      const w = waiting.get(m.id);
      waiting.delete(m.id);
      if (m.error) w?.fail(Object.assign(new Error(m.error.message), { code: m.error.code }));
      else w?.ok(m.result);
    }
  }));
  return {
    notes,
    req: (method: string, params: object = {}) => new Promise<any>((ok, fail) => {
      waiting.set(++id, { ok, fail });
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    }),
    until: (pred: (n: { method: string; params: any }) => boolean) => new Promise<void>((done) => {
      const check = () => notes.some(pred) && done();
      watchers.push(check);
      check();
    }),
    close: () => child.stdin.end(),
  };
}

test("app-server: first run, settings, a turn with an approval, history and diffs", async (t) => {
  const fp = await startFakeProvider({ apiKey: "sk-app", script: [
    { toolCalls: [{ name: "apply_patch", arguments: { patch: "*** Begin Patch\n*** Add File: a.txt\n+hi\n*** End Patch" } }] },
    { toolCalls: [{ name: "shell", arguments: { command: "node -p 40+2" } }] },
    { text: "All done." },
    { toolCalls: [{ name: "ping", arguments: { value: "pong" } }] },
  ] });
  t.after(() => fp.close());
  const home = mkdtempSync(join(tmpdir(), "anvil-srv-"));
  const ws = mkdtempSync(join(tmpdir(), "anvil-srv-ws-"));
  const asked: string[] = [];
  const c = connect({ ...process.env, ANVIL_HOME: home, ANVIL_APP_SECRETS: JSON.stringify({ fake: "sk-app" }) },
    (method) => (asked.push(method), "approve"));
  t.after(() => c.close());

  assert.equal((await c.req("initialize", { clientName: "test", clientVersion: "0", protocolVersion: 1 })).protocolVersion, 1);
  const first = await c.req("config/read");
  assert.equal(first.config, null, "first run has no config");
  await assert.rejects(c.req("thread/start", { cwd: ws }), /No provider is configured/);

  const config = { modelProvider: "fake", model: "fake-model",
    providers: { fake: { name: "Fake", baseUrl: fp.url, wireApi: "chat", apiKeyRef: "app:fake" } } };
  await c.req("config/write", { config });
  const toml = readFileSync(join(home, "config.toml"), "utf8");
  assert.match(toml, /model_provider = "fake"/);
  assert.match(toml, /api_key_ref = "app:fake"/);
  assert.equal((await c.req("config/read")).config.providers.fake.baseUrl, fp.url, "written TOML reads back");

  const { thread } = await c.req("thread/start", { cwd: ws });
  const { turnId } = await c.req("turn/start", { threadId: thread.id, input: [{ type: "text", text: "go" }] });
  await assert.rejects(c.req("turn/start", { threadId: thread.id, input: [{ type: "text", text: "again" }] }), /already running/);
  await c.until((n) => n.method === "turn/completed" && n.params.turnId === turnId);

  assert.equal(c.notes.find((n) => n.method === "turn/completed")?.params.status, "completed");
  assert.deepEqual(asked, ["approval/exec"], "only the unknown command needed approval");
  assert.equal(readFileSync(join(ws, "a.txt"), "utf8"), "hi\n");
  assert.ok(c.notes.some((n) => n.method === "item/delta" && /42/.test(n.params.delta)));

  const resumed = await c.req("thread/resume", { threadId: thread.id });
  assert.equal(resumed.items.at(-1).text, "All done.");
  assert.equal((await c.req("thread/list")).threads[0].title, "go");
  assert.equal((await c.req("diff/get", { threadId: thread.id })).changes[0].path, "a.txt");
  assert.equal((await c.req("provider/test", { provider: "fake" })).tools, true);

  await assert.rejects(c.req("thread/fork", { threadId: thread.id }), (e: any) => e.code === -32601, "unimplemented methods say so");
  await assert.rejects(c.req("git/commit", { threadId: thread.id }), /not a git repository/);
  await assert.rejects(c.req("thread/start", { cwd: join(ws, "nope") }), /not a folder/);
  assert.ok(existsSync(join(home, "sessions")));
});

test("app-server: interrupt while an approval is open ends the turn", async (t) => {
  const fp = await startFakeProvider({ script: [{ toolCalls: [{ name: "shell", arguments: { command: "npm publish" } }] }] });
  t.after(() => fp.close());
  const home = mkdtempSync(join(tmpdir(), "anvil-srv-"));
  let c!: ReturnType<typeof connect>;
  let threadId = "";
  let turnId = "";
  c = connect({ ...process.env, ANVIL_HOME: home }, () => {
    void c.req("turn/interrupt", { threadId, turnId }); // never answers; interrupts instead
    return "never-a-valid-decision";
  });
  t.after(() => c.close());
  await c.req("config/write", { config: { modelProvider: "f", model: "m", providers: { f: { name: "F", baseUrl: fp.url, wireApi: "chat" } } } });
  threadId = (await c.req("thread/start", { cwd: home })).thread.id;
  turnId = (await c.req("turn/start", { threadId, input: [{ type: "text", text: "x" }] })).turnId;
  await c.until((n) => n.method === "turn/completed");
  const status = c.notes.find((n) => n.method === "turn/completed")?.params.status;
  assert.ok(status === "interrupted", `got ${status}`);
});

test("app-server: worktree thread, apply back, MCP and skills over the protocol", async (t) => {
  const { execFileSync } = await import("node:child_process");
  const { mkdirSync } = await import("node:fs");
  const fp = await startFakeProvider({ script: [
    { toolCalls: [{ name: "apply_patch", arguments: { patch: "*** Begin Patch\n*** Add File: feature.txt\n+from the worktree\n*** End Patch" } }] },
    { text: "Added feature.txt." },
  ] });
  t.after(() => fp.close());
  const home = mkdtempSync(join(tmpdir(), "anvil-srv-"));
  const repo = mkdtempSync(join(tmpdir(), "anvil-srv-repo-"));
  const g = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: repo });
  g("init", "-q");
  g("config", "core.autocrlf", "false"); // deterministic line endings (Windows runners default to true)
  g("commit", "-q", "--allow-empty", "-m", "init");
  mkdirSync(join(repo, ".anvil", "skills", "deploy"), { recursive: true });
  const { writeFileSync } = await import("node:fs");
  writeFileSync(join(repo, ".anvil", "skills", "deploy", "SKILL.md"), "---\nname: deploy\ndescription: ship it\n---\n");

  const c = connect({ ...process.env, ANVIL_HOME: home }, () => "approve");
  t.after(() => c.close());
  const fixture = join(import.meta.dirname, "../../../packages/core/test/fixtures/mcp-server.ts");
  await c.req("config/write", { config: { modelProvider: "f", model: "m",
    providers: { f: { name: "F", baseUrl: fp.url, wireApi: "chat" } },
    mcpServers: { calc: { command: process.execPath, args: [fixture] } } } });

  assert.deepEqual((await c.req("mcp/list")).servers.map((s: any) => [s.name, s.status, s.tools.length]), [["calc", "ready", 2]]);
  assert.deepEqual((await c.req("skills/list", { cwd: repo })).skills.map((s: any) => s.name), ["deploy"]);

  const { thread } = await c.req("thread/start", { cwd: repo, worktree: true });
  assert.match(thread.worktree.branch, /^anvil\/th_/);
  assert.notEqual(thread.cwd, repo);
  await c.req("turn/start", { threadId: thread.id, input: [{ type: "text", text: "add a feature file" }] });
  await c.until((n) => n.method === "turn/completed");
  assert.equal(readFileSync(join(thread.cwd, "feature.txt"), "utf8"), "from the worktree\n");
  assert.ok(!existsSync(join(repo, "feature.txt")), "the repo is untouched until applied");

  assert.deepEqual(await c.req("worktree/apply", { threadId: thread.id }), { files: ["feature.txt"], conflicts: [] });
  assert.equal(readFileSync(join(repo, "feature.txt"), "utf8"), "from the worktree\n");
});

test("app-server: revert a hunk, undo turns, commit only the thread's files, web search, /review", async (t) => {
  const { execFileSync } = await import("node:child_process");
  const { writeFileSync } = await import("node:fs");
  const { createServer } = await import("node:http");
  const lines = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`);
  const repo = mkdtempSync(join(tmpdir(), "anvil-srv-git-"));
  const g = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: repo, encoding: "utf8" });
  g("init", "-q", "-b", "main");
  g("config", "core.autocrlf", "false"); // deterministic line endings (Windows runners default to true)
  writeFileSync(join(repo, "a.txt"), lines.join("\n") + "\n");
  g("add", "-A");
  g("commit", "-qm", "init");
  g("config", "user.name", "t");
  g("config", "user.email", "t@t");
  writeFileSync(join(repo, "mine.txt"), "the user's unrelated work\n");

  // A SearXNG-shaped search endpoint.
  const search = createServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ results: [{ title: "Anvil docs", url: "https://example.com/anvil", content: "How Anvil works" }] }));
  });
  await new Promise<void>((r) => search.listen(0, "127.0.0.1", r));
  t.after(() => search.close());
  const searchUrl = `http://127.0.0.1:${(search.address() as { port: number }).port}`;

  const patchA = "*** Begin Patch\n*** Update File: a.txt\n line 1\n-line 2\n+LINE 2\n line 3\n@@\n line 10\n-line 11\n+LINE 11\n line 12\n*** Add File: b.txt\n+new\n*** End Patch";
  const fp = await startFakeProvider({ script: [
    { toolCalls: [{ name: "apply_patch", arguments: { patch: patchA } }] }, { text: "A done" },
    { toolCalls: [{ name: "apply_patch", arguments: { patch: "*** Begin Patch\n*** Update File: b.txt\n-new\n+newer\n*** End Patch" } }] }, { text: "B done" },
    { text: "Uppercase lines in a.txt and add b.txt" }, // the commit message the model writes
    { toolCalls: [{ name: "web_search", arguments: { query: "anvil agent" } }] }, { text: "found it" },
    { text: "No issues found." }, // /review
  ] });
  t.after(() => fp.close());
  const home = mkdtempSync(join(tmpdir(), "anvil-srv-"));
  const c = connect({ ...process.env, ANVIL_HOME: home }, () => "approve");
  t.after(() => c.close());
  await c.req("config/write", { config: { modelProvider: "f", model: "m", providers: { f: { name: "F", baseUrl: fp.url, wireApi: "chat" } },
    webSearch: { provider: "searxng", url: searchUrl } } });
  const { thread } = await c.req("thread/start", { cwd: repo });
  const turn = async (text: string) => {
    const done = c.notes.filter((n) => n.method === "turn/completed").length;
    await c.req("turn/start", { threadId: thread.id, input: [{ type: "text", text }] });
    await c.until(() => c.notes.filter((n) => n.method === "turn/completed").length > done);
  };
  const read = (f: string) => readFileSync(join(repo, f), "utf8");

  await turn("edit");
  assert.match(read("a.txt"), /LINE 2[\s\S]*LINE 11/);
  await c.req("diff/revert", { threadId: thread.id, path: "a.txt", hunk: 1 });
  assert.match(read("a.txt"), /LINE 2[\s\S]*\nline 11\n/, "only the second hunk was reverted");

  await turn("edit b");
  assert.equal(read("b.txt"), "newer\n");
  const undoB = await c.req("turn/undo", { threadId: thread.id });
  assert.deepEqual([undoB.restored, undoB.skipped], [["b.txt"], []]);
  assert.equal(read("b.txt"), "new\n", "the latest turn's edit is undone");

  // Turn A is next. a.txt was changed since (the hunk revert) and b.txt is edited by the user: both are left alone.
  writeFileSync(join(repo, "b.txt"), "the user's edit\n");
  const undoA = await c.req("turn/undo", { threadId: thread.id });
  assert.deepEqual([undoA.restored, undoA.skipped.sort()], [[], ["a.txt", "b.txt"]]);
  assert.equal(read("b.txt"), "the user's edit\n");
  await assert.rejects(c.req("turn/undo", { threadId: thread.id }), /no file changes to undo/);

  const commit = await c.req("git/commit", { threadId: thread.id });
  assert.equal(commit.message, "Uppercase lines in a.txt and add b.txt");
  assert.deepEqual(commit.files.sort(), ["a.txt", "b.txt"]);
  assert.equal(g("log", "-1", "--format=%s"), "Uppercase lines in a.txt and add b.txt\n");
  assert.equal(g("status", "--porcelain"), "?? mine.txt\n", "the user's own file stays out of the commit");
  await assert.rejects(c.req("git/commit", { threadId: thread.id }), /no uncommitted changes/);

  await turn("search the web");
  assert.equal(c.notes.filter((n) => n.method === "item/completed" && n.params.item.type === "webSearch").length, 1);
  assert.match(JSON.stringify(fp.requests.at(-1)), /untrusted web content[\s\S]*Anvil docs[\s\S]*example.com\/anvil/);

  await assert.rejects(c.req("git/pr", { threadId: thread.id }), /"main" is not a feature branch/);

  await turn("/review");
  assert.match(JSON.stringify(fp.requests.at(-1)), /Review the uncommitted changes/);
  const resumed = await c.req("thread/resume", { threadId: thread.id });
  assert.equal(resumed.items.filter((i: any) => i.type === "userMessage").at(-1).input[0].text, "/review", "shown as typed");
});

test("app-server: a new thread's title is listed while its first turn is still running", async (t) => {
  const fp = await startFakeProvider({ script: [{ toolCalls: [{ name: "shell", arguments: { command: "npm publish" } }] }] });
  t.after(() => fp.close());
  const home = mkdtempSync(join(tmpdir(), "anvil-srv-"));
  let c!: ReturnType<typeof connect>;
  let listed = "";
  c = connect({ ...process.env, ANVIL_HOME: home }, () => {
    void c.req("thread/list").then((r) => (listed = r.threads[0]?.title ?? ""));
    return "deny";
  });
  t.after(() => c.close());
  await c.req("config/write", { config: { modelProvider: "f", model: "m", providers: { f: { name: "F", baseUrl: fp.url, wireApi: "chat" } } } });
  const { thread } = await c.req("thread/start", { cwd: home });
  await c.req("turn/start", { threadId: thread.id, input: [{ type: "text", text: "publish the package" }] });
  await c.until((n) => n.method === "turn/completed");
  assert.equal(listed, "publish the package", "the title was visible mid-turn (when the approval was asked)");
});
