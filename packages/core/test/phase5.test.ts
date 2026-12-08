import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProviderConfig, type ApprovalDecision } from "@anvil/protocol";
import { startFakeProvider, type Step } from "@anvil/fake-provider";
import {
  applyWorktree, createProvider, createWorktree, expandCommand, findSkills, instructionFiles, McpManager, mcpToolName,
  runTurn, Store, systemPrompt, Thread, type ApprovalRequest,
} from "../src/index.ts";

const tmp = (p: string) => mkdtempSync(join(tmpdir(), p));

test("AGENTS.md: global, then repo root down to cwd; deeper files listed last", () => {
  const home = tmp("anvil-h-");
  const repo = tmp("anvil-r-");
  mkdirSync(join(repo, ".git"));
  mkdirSync(join(repo, "pkg", "api"), { recursive: true });
  writeFileSync(join(home, "AGENTS.md"), "Global: answer briefly.");
  writeFileSync(join(repo, "AGENTS.md"), "Root: use pnpm.");
  writeFileSync(join(repo, "pkg", "api", "AGENTS.md"), "API: run `pnpm test:api`.");
  const cwd = join(repo, "pkg", "api");
  assert.deepEqual(instructionFiles(cwd, home), [join(home, "AGENTS.md"), join(repo, "AGENTS.md"), join(cwd, "AGENTS.md")]);
  const prompt = systemPrompt(cwd, home);
  assert.ok(prompt.indexOf("Global") < prompt.indexOf("Root") && prompt.indexOf("Root") < prompt.indexOf("API"));
  assert.ok(!systemPrompt(tmp("anvil-x-")).includes("<instructions"), "no AGENTS.md, no instructions block");
});

test("skills: frontmatter name/description, repo overrides global, both .anvil and .claude folders", () => {
  const home = tmp("anvil-h-");
  const repo = tmp("anvil-r-");
  mkdirSync(join(repo, ".git"));
  const skill = (dir: string, name: string, desc: string) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: "${desc}"\n---\n# ${name}\nSteps…`);
  };
  skill(join(home, "skills", "release"), "release", "global release steps");
  skill(join(repo, ".anvil", "skills", "release"), "release", "this repo's release steps");
  skill(join(repo, ".claude", "skills", "migrations"), "migrations", "write DB migrations");
  mkdirSync(join(repo, ".anvil", "skills", "broken"), { recursive: true });
  writeFileSync(join(repo, ".anvil", "skills", "broken", "SKILL.md"), "no frontmatter");
  const s = findSkills(repo, home);
  assert.deepEqual(s.map((x) => [x.name, x.description]), [["migrations", "write DB migrations"], ["release", "this repo's release steps"]]);
  assert.match(systemPrompt(repo, home), /- release: this repo's release steps \(/);
  assert.match(expandCommand(" /init "), /AGENTS\.md/);
  assert.equal(expandCommand("/init please"), "/init please");
});

test("MCP: tools from a real stdio server; read-only runs, writes ask; failed servers are reported", async (t) => {
  const fixture = join(import.meta.dirname, "fixtures", "mcp-server.ts");
  process.env.ANVIL_TEST_SECRET = "s3cret"; // servers start connecting as soon as the manager exists
  const mcp = new McpManager({
    calc: { command: process.execPath, args: [fixture], envRef: { CALC_SECRET: "env:ANVIL_TEST_SECRET" } },
    broken: { command: "definitely-not-a-binary-xyz", args: [], envRef: {} },
  });
  t.after(() => mcp.close());

  const list = await mcp.list();
  assert.deepEqual(list.find((s) => s.name === "calc"), { name: "calc", status: "ready", tools: ["add", "write_note"] });
  assert.equal(list.find((s) => s.name === "broken")?.status, "failed");

  const fp = await startFakeProvider({ script: [
    { toolCalls: [{ name: mcpToolName("calc", "add"), arguments: { a: 2, b: 40 } }] },
    { toolCalls: [{ name: mcpToolName("calc", "write_note"), arguments: { text: "hi" } }] },
    { text: "done" },
  ] satisfies Step[] });
  t.after(() => fp.close());
  const store = new Store(tmp("anvil-h-"));
  const thread = Thread.create(store, { cwd: tmp("anvil-w-"), model: "m" });
  const asked: ApprovalRequest[] = [];
  const r = await runTurn(thread, [{ type: "text", text: "go" }], {
    store, model: "m", tools: await mcp.tools(), signal: new AbortController().signal, emit: () => {},
    provider: createProvider(ProviderConfig.parse({ name: "f", baseUrl: fp.url, wireApi: "chat" })),
    approve: async (req) => (asked.push(req), "approve" as ApprovalDecision),
  });
  assert.equal(r.status, "completed", r.error);
  const outputs = thread.messages.flatMap((m) => (m.role === "tool" ? [m.output] : []));
  assert.deepEqual(outputs, ["42", "stored note #1 (secret=s3cret)"]);
  assert.deepEqual(asked.map((a) => a.method === "approval/mcp" && a.params.tool), ["write_note"], "only the non-read-only tool asked");
  assert.match(JSON.stringify(fp.requests[0]), /"mcp__calc__add"[\s\S]*"properties"/, "the server's own JSON schema is sent");
  assert.deepEqual(thread.items.filter((i) => i.type === "mcpToolCall").map((i) => i.type === "mcpToolCall" && i.status), ["completed", "completed"]);
});

function repo() {
  const dir = tmp("anvil-git-");
  const g = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: dir, encoding: "utf8" });
  g("init", "-q", "-b", "main");
  g("config", "core.autocrlf", "false"); // deterministic line endings (Windows runners default to true)
  mkdirSync(join(dir, "pkg"));
  writeFileSync(join(dir, "pkg", "a.txt"), "one\ntwo\nthree\n");
  g("add", "-A");
  g("commit", "-qm", "init");
  return { dir, g };
}

test("worktrees: isolated checkout in the same subfolder; changes apply back to the repo", async () => {
  const { dir, g } = repo();
  const home = tmp("anvil-h-");
  const wt = await createWorktree(join(dir, "pkg"), home, "th_test_1");
  assert.equal(wt.cwd, join(home, "worktrees", "th_test_1", "pkg"));
  assert.equal(wt.branch, "anvil/th_test_1");
  writeFileSync(join(wt.cwd, "a.txt"), "one\nTWO\nthree\n");
  writeFileSync(join(wt.cwd, "new.txt"), "fresh\n");
  assert.equal(readFileSync(join(dir, "pkg", "a.txt"), "utf8"), "one\ntwo\nthree\n", "the original is untouched until applied");

  const r = await applyWorktree(wt.cwd, wt.repoRoot, wt.base);
  assert.deepEqual(r, { files: ["pkg/a.txt", "pkg/new.txt"], conflicts: [] });
  assert.equal(readFileSync(join(dir, "pkg", "a.txt"), "utf8"), "one\nTWO\nthree\n");
  assert.equal(readFileSync(join(dir, "pkg", "new.txt"), "utf8"), "fresh\n");
  assert.match(g("status", "--short"), /pkg\/new.txt/);
});

test("worktrees: a conflicting edit in the repo is reported, not overwritten", async () => {
  const { dir, g } = repo();
  const wt = await createWorktree(dir, tmp("anvil-h-"), "th_test_2");
  writeFileSync(join(wt.cwd, "pkg", "a.txt"), "one\nFROM AGENT\nthree\n");
  writeFileSync(join(dir, "pkg", "a.txt"), "one\nFROM USER\nthree\n");
  g("add", "-A");
  const r = await applyWorktree(wt.cwd, wt.repoRoot, wt.base);
  assert.deepEqual(r.conflicts, ["pkg/a.txt"]);
  assert.match(readFileSync(join(dir, "pkg", "a.txt"), "utf8"), /<<<<<<<[\s\S]*FROM USER[\s\S]*FROM AGENT/);
  await assert.rejects(createWorktree(tmp("anvil-nogit-"), tmp("anvil-h-"), "th_x"), /not inside a git repository/);
});
