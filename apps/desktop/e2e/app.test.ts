// End-to-end: the real Electron app, first-run settings, a thread with an approval, against the fake provider.
// Run with `pnpm --filter @anvil/desktop e2e` (builds first). Screenshots go to $E2E_SHOTS or the temp dir.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron } from "playwright-core";
import { startFakeProvider } from "@anvil/fake-provider";

const APP = join(import.meta.dirname, "..");
const SHOTS = process.env.E2E_SHOTS ?? join(tmpdir(), "anvil-e2e-shots");

/** Wide windows show Changes as a side panel; narrow ones as a tab. */
async function openChanges(page: import("playwright-core").Page) {
  const tab = page.getByRole("tab", { name: /Changes/ });
  if (await tab.count()) await tab.click();
}

test("first run -> settings -> thread with approval -> changes", { timeout: 120_000 }, async (t) => {
  mkdirSync(SHOTS, { recursive: true });
  const fp = await startFakeProvider({ apiKey: "sk-e2e", script: [
    { reasoning: "I'll create the file, then check node.", toolCalls: [{ name: "update_plan", arguments: { plan: [
      { step: "Create hello.txt", status: "in_progress" }, { step: "Check node works", status: "pending" }] } }] },
    { toolCalls: [{ name: "apply_patch", arguments: { patch: "*** Begin Patch\n*** Add File: hello.txt\n+Hello from Anvil\n+second line\n*** End Patch" } }] },
    { toolCalls: [{ name: "shell", arguments: { command: "node -p 6*7", justification: "Confirm Node.js runs in this project" } }] },
    { text: "Created **hello.txt** and checked Node:\n\n- `node -p 6*7` printed `42`\n- the file has two lines" },
    { toolCalls: [{ name: "ping", arguments: { value: "pong" } }] }, // Settings -> Test connection
  ] });
  t.after(() => fp.close());
  const home = mkdtempSync(join(tmpdir(), "anvil-e2e-home-"));
  const ws = mkdtempSync(join(tmpdir(), "anvil-e2e-ws-"));

  const app = await _electron.launch({
    executablePath: createRequire(import.meta.url)("electron") as unknown as string,
    args: [APP],
    env: { ...process.env, ANVIL_HOME: home } as Record<string, string>,
  });
  t.after(() => app.close());
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [folder] })) as typeof dialog.showOpenDialog;
  }, ws);
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1240, height: 820 });

  // First run lands on Settings.
  await page.getByRole("heading", { name: "Model provider", exact: true }).waitFor();
  await page.getByPlaceholder("mygateway").fill("fake");
  await page.getByPlaceholder("My Gateway").fill("Fake gateway");
  await page.getByPlaceholder("https://llm.example.com/v1").fill(fp.url);
  await page.locator('input[type="password"]').fill("sk-e2e");
  await page.getByPlaceholder("model id").fill("fake-model");
  await page.getByPlaceholder("128000").fill("128000");
  await page.screenshot({ path: join(SHOTS, "1-settings.png") });
  await page.getByRole("button", { name: "Save" }).click();

  // Saving a key restarts the core and reloads the window.
  await page.getByRole("heading", { name: "Start a thread" }).waitFor({ timeout: 20_000 });
  const secrets = readFileSync(join(home, "secrets.json"), "utf8");
  assert.ok(!secrets.includes("sk-e2e"), "the key is stored encrypted");
  assert.match(readFileSync(join(home, "config.toml"), "utf8"), /api_key_ref = "app:fake"/);

  await page.getByRole("button", { name: "Open folder…" }).click();
  const box = page.getByRole("textbox", { name: "Message" });
  await box.fill("Create hello.txt with a greeting, then check that node works.");
  await box.press("Enter");

  await page.getByRole("heading", { name: "Run this command?" }).waitFor({ timeout: 20_000 });
  await page.screenshot({ path: join(SHOTS, "2-approval.png") });
  await page.getByRole("button", { name: "Allow", exact: true }).click();

  await page.getByText("the file has two lines").waitFor({ timeout: 20_000 });
  await page.getByRole("button", { name: "Stop" }).waitFor({ state: "detached" });
  await page.screenshot({ path: join(SHOTS, "3-done.png") });
  assert.equal(readFileSync(join(ws, "hello.txt"), "utf8"), "Hello from Anvil\nsecond line\n");
  await page.getByText("exit 0").waitFor();

  await openChanges(page);
  await page.getByRole("complementary", { name: "Changes" }).locator("[data-path]", { hasText: "hello.txt" }).waitFor();
  await page.screenshot({ path: join(SHOTS, "4-changes.png") });

  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Test connection" }).click();
  await page.getByText(/Connected in \d+ ms/).waitFor({ timeout: 20_000 });
  await page.screenshot({ path: join(SHOTS, "5-test-connection.png") });

  // Restart: history survives.
  await page.reload();
  await page.getByRole("button", { name: /Create hello.txt/ }).click();
  await page.getByText("the file has two lines").waitFor();
  assert.ok(existsSync(join(home, "sessions")));
});

test("worktree thread with an MCP tool approval, apply to repo, MCP status in settings", { timeout: 120_000 }, async (t) => {
  const { execFileSync } = await import("node:child_process");
  const { writeFileSync } = await import("node:fs");
  const repo = mkdtempSync(join(tmpdir(), "anvil-e2e-repo-"));
  const g = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: repo });
  g("init", "-q");
  g("config", "core.autocrlf", "false"); // deterministic line endings (Windows runners default to true)
  writeFileSync(join(repo, "README.md"), "# demo\n");
  g("add", "-A");
  g("commit", "-qm", "init");

  const fp = await startFakeProvider({ script: [
    { toolCalls: [{ name: "mcp__calc__write_note", arguments: { text: "remember the milk" } }] },
    { toolCalls: [{ name: "apply_patch", arguments: { patch: "*** Begin Patch\n*** Update File: README.md\n # demo\n+\n+Built in a worktree.\n*** End Patch" } }] },
    { text: "Saved a note and updated **README.md** on the worktree branch." },
  ] });
  t.after(() => fp.close());
  const home = mkdtempSync(join(tmpdir(), "anvil-e2e-home-"));
  const fixture = join(import.meta.dirname, "../../../packages/core/test/fixtures/mcp-server.ts");
  writeFileSync(join(home, "config.toml"), `model_provider = "f"\nmodel = "fake-model"\n[model_providers.f]\nname = "Fake"\nbase_url = "${fp.url}"\nwire_api = "chat"\n` +
    `[mcp_servers.calc]\ncommand = ${JSON.stringify(process.execPath)}\nargs = [${JSON.stringify(fixture)}]\n`);

  const app = await _electron.launch({
    executablePath: createRequire(import.meta.url)("electron") as unknown as string,
    args: [APP], env: { ...process.env, ANVIL_HOME: home } as Record<string, string>,
  });
  t.after(() => app.close());
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [folder] })) as typeof dialog.showOpenDialog;
  }, repo);
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1240, height: 820 });

  await page.getByText("Work in a separate git worktree").click();
  await page.getByRole("button", { name: "Open folder…" }).click();
  await page.getByText(/^anvil\/th_/).first().waitFor();
  const box = page.getByRole("textbox", { name: "Message" });
  await box.fill("Save a note, then document the worktree in the README.");
  await box.press("Enter");

  await page.getByRole("heading", { name: "Use calc · write_note?" }).waitFor({ timeout: 20_000 });
  await page.screenshot({ path: join(SHOTS, "6-mcp-approval.png") });
  await page.getByRole("button", { name: "Allow", exact: true }).click();
  await page.getByText("on the worktree branch").waitFor({ timeout: 20_000 });
  assert.equal(readFileSync(join(repo, "README.md"), "utf8"), "# demo\n", "repo untouched before apply");

  await page.getByRole("button", { name: "Apply to repo" }).click();
  await page.getByText("Applied 1 file").waitFor();
  assert.equal(readFileSync(join(repo, "README.md"), "utf8"), "# demo\n\nBuilt in a worktree.\n");
  await page.screenshot({ path: join(SHOTS, "7-worktree-applied.png") });

  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("dialog", { name: "Settings" }).getByRole("button", { name: "MCP servers" }).click();
  await page.getByText("2 tools").waitFor({ timeout: 20_000 });
  await page.screenshot({ path: join(SHOTS, "8-mcp-settings.png") });
});

test("changes panel: revert a hunk and commit from the UI", { timeout: 120_000 }, async (t) => {
  const { execFileSync } = await import("node:child_process");
  const { writeFileSync } = await import("node:fs");
  const repo = mkdtempSync(join(tmpdir(), "anvil-e2e-git-"));
  const g = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: repo, encoding: "utf8" });
  g("init", "-q", "-b", "main");
  g("config", "core.autocrlf", "false"); // deterministic line endings (Windows runners default to true)
  writeFileSync(join(repo, "app.ts"), Array.from({ length: 12 }, (_, i) => `const v${i + 1} = ${i + 1};`).join("\n") + "\n");
  g("add", "-A");
  g("commit", "-qm", "init");
  g("config", "user.name", "t");
  g("config", "user.email", "t@t");

  const fp = await startFakeProvider({ script: [
    { toolCalls: [{ name: "apply_patch", arguments: { patch: "*** Begin Patch\n*** Update File: app.ts\n const v1 = 1;\n-const v2 = 2;\n+const v2 = 20;\n const v3 = 3;\n@@\n const v10 = 10;\n-const v11 = 11;\n+const v11 = 110;\n const v12 = 12;\n*** End Patch" } }] },
    { text: "Scaled v2 and v11 by ten." },
  ] });
  t.after(() => fp.close());
  const home = mkdtempSync(join(tmpdir(), "anvil-e2e-home-"));
  writeFileSync(join(home, "config.toml"), `model_provider = "f"\nmodel = "fake-model"\n[model_providers.f]\nname = "Fake"\nbase_url = "${fp.url}"\nwire_api = "chat"\n`);
  const app = await _electron.launch({
    executablePath: createRequire(import.meta.url)("electron") as unknown as string,
    args: [APP], env: { ...process.env, ANVIL_HOME: home } as Record<string, string>,
  });
  t.after(() => app.close());
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [folder] })) as typeof dialog.showOpenDialog;
  }, repo);
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1240, height: 820 });

  await page.getByRole("button", { name: "Open folder…" }).click();
  const box = page.getByRole("textbox", { name: "Message" });
  await box.fill("Scale v2 and v11 by ten.");
  await box.press("Enter");
  await page.getByText("Scaled v2 and v11").waitFor({ timeout: 20_000 });

  await openChanges(page);
  await page.getByRole("button", { name: "Revert hunk 2 of app.ts" }).click();
  await page.getByText("Reverted hunk 2 of app.ts").waitFor();
  const code = readFileSync(join(repo, "app.ts"), "utf8");
  assert.ok(code.includes("v2 = 20;") && code.includes("v11 = 11;"), "only the second hunk was reverted");

  await page.getByRole("textbox", { name: "Commit message" }).fill("Scale v2");
  await page.getByRole("button", { name: "Commit", exact: true }).click();
  await page.getByText(/^Committed [0-9a-f]{7}$/).waitFor({ timeout: 20_000 });
  assert.equal(g("log", "-1", "--format=%s"), "Scale v2\n");
  await page.screenshot({ path: join(SHOTS, "9-changes-commit.png") });
});

test("replies: markdown, file links that open in an editor, web links, copy", { timeout: 120_000 }, async (t) => {
  const { writeFileSync } = await import("node:fs");
  const ws = mkdtempSync(join(tmpdir(), "anvil-e2e-md-"));
  mkdirSync(join(ws, "src"));
  writeFileSync(join(ws, "src", "retry.ts"), "// retry\n\nexport const MAX = 3;\n");
  const reply = [
    "## Retry policy",
    "",
    "It lives in `src/retry.ts:3`; see [the docs](https://example.com/retries). Also `src/gone.ts`, *gone*.",
    "",
    "| Attempt | Delay |",
    "|---|---|",
    "| 1 | 1 s |",
    "| 2 | 4 s |",
    "",
    "1. first",
    "2. second",
    "",
    "> capped at 20 s",
    "",
    "```ts",
    "export const MAX = 3; // attempts",
    "```",
  ].join("\n");
  const fp = await startFakeProvider({ script: [{ text: reply }] });
  t.after(() => fp.close());
  const home = mkdtempSync(join(tmpdir(), "anvil-e2e-home-"));
  writeFileSync(join(home, "config.toml"), `model_provider = "f"\nmodel = "fake-model"\n[model_providers.f]\nname = "Fake"\nbase_url = "${fp.url}"\nwire_api = "chat"\n`);

  const app = await _electron.launch({
    executablePath: createRequire(import.meta.url)("electron") as unknown as string,
    args: [APP], env: { ...process.env, ANVIL_HOME: home } as Record<string, string>,
  });
  t.after(() => app.close());
  // Record what would leave the app instead of opening real windows.
  await app.evaluate(({ dialog, shell }, folder) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [folder] })) as typeof dialog.showOpenDialog;
    const opened: string[] = ((globalThis as { opened?: string[] }).opened = []);
    shell.openExternal = async (url: string) => void opened.push(url);
    shell.showItemInFolder = (p: string) => void opened.push(`reveal:${p}`);
  }, ws);
  const opened = () => app.evaluate(() => (globalThis as unknown as { opened: string[] }).opened);
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1240, height: 820 });

  await page.getByRole("button", { name: "Open folder…" }).click();
  const box = page.getByRole("textbox", { name: "Message", exact: true });

  // The composer is one slim row that grows taller with the text; the model and Send stay at its right.
  const bar = box.locator("xpath=ancestor::div[contains(@class,'rounded-3xl')][1]");
  const slim = (await bar.boundingBox())!;
  assert.ok(slim.height < 60, `slim when empty (${slim.height}px)`);
  const model = (await page.getByTitle("Model").boundingBox())!;
  assert.ok(model.x > (await box.boundingBox())!.x + 100, "the model is on the right");
  await box.fill(Array.from({ length: 6 }, (_, i) => `line ${i + 1} of a longer request`).join("\n"));
  const grown = (await bar.boundingBox())!;
  assert.ok(grown.height > slim.height + 60, `grows with the text (${slim.height} -> ${grown.height}px)`);
  const send = (await page.getByRole("button", { name: "Send" }).boundingBox())!;
  assert.ok(send.y + send.height <= grown.y + grown.height && send.x + send.width <= grown.x + grown.width, "Send stays inside the bar");
  await page.screenshot({ path: join(SHOTS, "12-composer-long.png") });
  await box.fill("");
  assert.equal(Math.round((await bar.boundingBox())!.height), Math.round(slim.height), "shrinks back");

  await box.fill("Where is the retry policy?");
  await box.press("Enter");
  // The reply streams in; its copy button appears once it is complete.
  await page.getByRole("button", { name: "Copy reply" }).waitFor({ state: "attached", timeout: 20_000 });

  await page.screenshot({ path: join(SHOTS, "10-reply.png") });
  assert.equal(await page.getByRole("cell", { name: "4 s" }).count(), 1, "table rendered");
  assert.equal(await page.locator("ol li").filter({ hasText: "second" }).count(), 1, "ordered list rendered");
  assert.ok(await page.locator(".hljs-keyword").count() > 0, "code highlighted");
  await page.emulateMedia({ colorScheme: "dark" });
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(SHOTS, "11-reply-dark.png") });
  await page.emulateMedia({ colorScheme: "light" });

  // A file path opens in VS Code at the line when it is installed, otherwise it is shown in its folder.
  await page.getByRole("link", { name: "src/retry.ts:3" }).click();
  await page.waitForTimeout(300);
  const file = (await opened()).at(-1) ?? "";
  assert.ok(/^vscode:\/\/file\/.*retry\.ts:3$/.test(file) || file === `reveal:${join(ws, "src", "retry.ts")}`, file);

  const gone = page.getByRole("link", { name: "src/gone.ts" });
  await gone.click();
  await page.waitForFunction(() => [...document.querySelectorAll("a")].some((a) => a.title.startsWith("Not found:")));

  await page.getByRole("link", { name: "the docs" }).click();
  await page.waitForTimeout(300);
  assert.equal((await opened()).at(-1), "https://example.com/retries");

  // The button is always there, not only under the pointer (the mouse is elsewhere now).
  const copy = page.getByRole("button", { name: "Copy reply" });
  assert.equal(await copy.evaluate((el) => getComputedStyle(el.parentElement!).opacity), "1");
  await copy.click();
  await page.getByRole("button", { name: "Copied" }).waitFor();
  // Windows hands clipboard text back with \r\n line ends.
  assert.equal((await app.evaluate(({ clipboard }) => clipboard.readText())).replace(/\r\n/g, "\n"), reply);
});

test("in-app update: shows a new version, downloads it, offers a restart", { timeout: 60_000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), "anvil-e2e-home-"));
  const app = await _electron.launch({
    executablePath: createRequire(import.meta.url)("electron") as unknown as string,
    args: [APP],
    env: { ...process.env, ANVIL_HOME: home, ANVIL_FAKE_UPDATE: "9.9.9" } as Record<string, string>,
  });
  t.after(() => app.close());
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1240, height: 820 });
  const dialog = page.getByRole("heading", { name: "Model provider", exact: true });
  await dialog.waitFor();
  await page.keyboard.press("Escape"); // first run opens Settings; close it to reach the sidebar
  await dialog.waitFor({ state: "hidden" });
  const card = page.getByRole("status", { name: "Update" });
  await card.getByText("Version 9.9.9 is available.").waitFor();
  await page.screenshot({ path: join(SHOTS, "13-update.png") });
  await card.getByRole("button", { name: "Update" }).click();
  await card.getByRole("button", { name: "Restart to update" }).waitFor();
  await card.getByRole("button", { name: "Restart to update" }).click();
  assert.equal(await app.evaluate(() => (globalThis as { installed?: boolean }).installed), true);
});

test("no project: chat without a folder, skills listed in Settings", { timeout: 60_000 }, async (t) => {
  const { writeFileSync } = await import("node:fs");
  const fp = await startFakeProvider({ script: [{ text: "Hello from a chat." }] });
  t.after(() => fp.close());
  const home = mkdtempSync(join(tmpdir(), "anvil-e2e-home-"));
  writeFileSync(join(home, "config.toml"), `model_provider = "f"\nmodel = "fake-model"\n[model_providers.f]\nname = "Fake"\nbase_url = "${fp.url}"\nwire_api = "chat"\n`);
  mkdirSync(join(home, "skills", "release-notes"), { recursive: true });
  writeFileSync(join(home, "skills", "release-notes", "SKILL.md"), "---\nname: release-notes\ndescription: Write release notes from a list of changes\n---\nBe brief.\n");
  const app = await _electron.launch({
    executablePath: createRequire(import.meta.url)("electron") as unknown as string,
    args: [APP], env: { ...process.env, ANVIL_HOME: home } as Record<string, string>,
  });
  t.after(() => app.close());
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1240, height: 820 });

  await page.getByRole("button", { name: "Chat without a project" }).click();
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("hi");
  await page.getByRole("button", { name: "Send" }).click();
  await page.getByText("Hello from a chat.").waitFor();
  await page.getByText("No project").first().waitFor();
  await page.getByRole("button", { name: "Chats", exact: true }).waitFor();
  await page.screenshot({ path: join(SHOTS, "14-chat-no-project.png") });

  // The + on a project row starts another thread in that same place, without asking for a folder.
  await page.getByRole("button", { name: "New thread in Chats" }).click();
  await page.getByRole("heading", { name: "New thread" }).waitFor();
  await page.getByText("Hello from a chat.").waitFor({ state: "detached" });
  await page.getByRole("button", { name: "Chats", exact: true }).waitFor();

  // Rename, archive, restore and delete from the thread row.
  const row = page.getByRole("button", { name: /^hi( now| \d+[mhd])?$/ });
  await row.hover();
  await page.getByRole("button", { name: "Rename hi" }).click();
  await page.getByRole("textbox", { name: "Thread name" }).fill("Renamed chat");
  await page.getByRole("textbox", { name: "Thread name" }).press("Enter");
  await page.getByRole("button", { name: /^Renamed chat( now| \d+[mhd])?$/ }).hover();
  await page.getByRole("button", { name: "Archive Renamed chat" }).click();
  await page.getByRole("button", { name: /^Archived \(1\)/ }).click();
  await page.getByRole("button", { name: /^Renamed chat( now| \d+[mhd])?$/ }).hover();
  await page.getByRole("button", { name: "Restore Renamed chat" }).click();
  await page.getByRole("button", { name: /^Archived \(/ }).waitFor({ state: "detached" }); // it left the archive before we aim at it again
  await page.getByRole("button", { name: /^Renamed chat( now| \d+[mhd])?$/ }).hover();
  await page.getByRole("button", { name: "Delete Renamed chat" }).click();
  await page.getByRole("group", { name: "Delete thread?" }).getByRole("button", { name: "Delete", exact: true }).click();
  await page.getByRole("button", { name: /^Renamed chat( now| \d+[mhd])?$/ }).waitFor({ state: "detached" });

  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Skills" }).click();
  await page.getByText("Write release notes from a list of changes").waitFor();
  await page.screenshot({ path: join(SHOTS, "15-skills.png") });
});

test("built-in browser: the agent opens a page in the app's own browser window", { timeout: 90_000 }, async (t) => {
  const { writeFileSync } = await import("node:fs");
  const { createServer } = await import("node:http");
  const site = createServer((_q, r) => r.setHeader("content-type", "text/html").end("<title>Demo site</title><h1>Hello from the site</h1>"));
  await new Promise<void>((ok) => site.listen(0, "127.0.0.1", ok));
  t.after(() => site.close());
  const url = `http://127.0.0.1:${(site.address() as { port: number }).port}/`;
  const fp = await startFakeProvider({ script: [
    { toolCalls: [{ name: "browser", arguments: { action: "open", url } }] },
    { toolCalls: [{ name: "browser", arguments: { action: "snapshot" } }] },
    { text: "The page says hello." },
  ] });
  t.after(() => fp.close());
  const home = mkdtempSync(join(tmpdir(), "anvil-e2e-home-"));
  const ws = mkdtempSync(join(tmpdir(), "anvil-e2e-ws-"));
  writeFileSync(join(home, "config.toml"), `model_provider = "f"\nmodel = "fake-model"\n[model_providers.f]\nname = "Fake"\nbase_url = "${fp.url}"\nwire_api = "chat"\n`);
  const app = await _electron.launch({
    executablePath: createRequire(import.meta.url)("electron") as unknown as string,
    args: [APP], env: { ...process.env, ANVIL_HOME: home } as Record<string, string>,
  });
  t.after(() => app.close());
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [folder] })) as typeof dialog.showOpenDialog;
  }, ws);
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1240, height: 820 });
  await page.getByRole("button", { name: "Open folder…" }).click();
  const box = page.getByRole("textbox", { name: "Message", exact: true });
  await box.fill("Open the demo site and tell me what it says.");
  await box.press("Enter");
  await page.getByRole("heading", { name: /Use browser · open\?/ }).waitFor({ timeout: 20_000 });
  await page.getByRole("button", { name: "Allow", exact: true }).click();
  await page.getByText("The page says hello.").waitFor({ timeout: 30_000 });
  const win = app.windows().find((w) => w !== page)!;
  await win.getByRole("heading", { name: "Hello from the site" }).waitFor();
  assert.equal(await win.title(), "Demo site");
  await page.screenshot({ path: join(SHOTS, "16-browser-used.png") });
});

test("attachments: pick an image and a text file, preview them, send, see the image in the thread", { timeout: 60_000 }, async (t) => {
  const { writeFileSync } = await import("node:fs");
  const fp = await startFakeProvider({ script: [{ text: "I see them." }] });
  t.after(() => fp.close());
  const home = mkdtempSync(join(tmpdir(), "anvil-e2e-home-"));
  writeFileSync(join(home, "config.toml"), `model_provider = "f"\nmodel = "fake-model"\n[model_providers.f]\nname = "Fake"\nbase_url = "${fp.url}"\nwire_api = "chat"\n`);
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
  const app = await _electron.launch({
    executablePath: createRequire(import.meta.url)("electron") as unknown as string,
    args: [APP], env: { ...process.env, ANVIL_HOME: home } as Record<string, string>,
  });
  t.after(() => app.close());
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1240, height: 820 });

  await page.getByRole("button", { name: "Chat without a project" }).click();
  await page.getByRole("button", { name: "Attach files" }).waitFor();
  const input = page.locator('input[type="file"]');
  await input.setInputFiles([
    { name: "shot.png", mimeType: "image/png", buffer: png },
    { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("remember the milk\n") },
  ]);
  await page.getByRole("img", { name: "shot.png" }).waitFor(); // the preview
  await page.getByText("notes.txt").waitFor();
  await page.screenshot({ path: join(SHOTS, "15-attachments.png") });

  // A binary that is not an image is refused with a reason, and nothing is added.
  await input.setInputFiles([{ name: "tool.bin", mimeType: "application/octet-stream", buffer: Buffer.from([1, 0, 2, 0]) }]);
  await page.getByRole("alert").getByText(/not a text file/).waitFor();
  await page.getByRole("button", { name: "Remove notes.txt" }).click();

  // Send with the image only: the text is optional, the thread shows the picture.
  await page.getByRole("button", { name: "Send" }).click();
  await page.getByText("I see them.").waitFor();
  await page.getByRole("img", { name: "shot.png" }).waitFor();
  await page.getByRole("button", { name: "Remove shot.png" }).waitFor({ state: "detached" }); // the composer was cleared
});

test("closing the window quits the app (the hidden browser window must not keep it alive)", { timeout: 60_000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), "anvil-e2e-home-"));
  const app = await _electron.launch({
    executablePath: createRequire(import.meta.url)("electron") as unknown as string,
    args: [APP], env: { ...process.env, ANVIL_HOME: home } as Record<string, string>,
  });
  const proc = app.process(); // taken now: once the app quits, Playwright's own handle is gone
  t.after(() => void proc.kill());
  const page = await app.firstWindow();
  await page.getByRole("heading", { name: "Model provider", exact: true }).waitFor();
  await page.waitForTimeout(2500); // let the built-in browser window exist
  const exited = new Promise<void>((ok) => (proc.exitCode !== null ? ok() : proc.once("exit", () => ok())));
  page.close().catch(() => {}); // the app quits mid-call, which Playwright reports as an error
  await Promise.race([exited, new Promise((_, no) => setTimeout(() => no(new Error("the app is still running after its window closed")), 10_000))]);
});
