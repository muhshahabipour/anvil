// End-to-end in real VS Code: the extension loads, the webview runs the shared UI, the open editor's file is
// attached as context, a patch lands, and "Open diff" opens VS Code's own diff editor.
// Run with `pnpm --filter anvil-vscode e2e`. Downloads VS Code once into .vscode-test/.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { downloadAndUnzipVSCode } from "@vscode/test-electron";
import { _electron, type Frame, type Page } from "playwright-core";
import { startFakeProvider } from "@anvil/fake-provider";

const EXT = join(import.meta.dirname, "..");
const SHOTS = process.env.E2E_SHOTS ?? join(tmpdir(), "anvil-e2e-shots");

async function webviewFrame(page: Page): Promise<Frame> {
  for (let i = 0; i < 100; i++) {
    for (const f of page.frames()) {
      if (await f.locator("#root > *").count().catch(() => 0)) return f;
    }
    await page.waitForTimeout(200);
  }
  throw new Error("Anvil webview did not appear");
}

test("VS Code: context from the editor, patch, native diff", { timeout: 300_000 }, async (t) => {
  mkdirSync(SHOTS, { recursive: true });
  const ws = mkdtempSync(join(tmpdir(), "anvil-vs-ws-"));
  mkdirSync(join(ws, "src"));
  writeFileSync(join(ws, "src", "app.ts"), "export function greet(name: string) {\n  return 'Hi ' + name;\n}\n");
  writeFileSync(join(ws, "src", "util.ts"), "// helpers\nexport const shout = (s: string) => s.toUpperCase();\n");

  const fp = await startFakeProvider({ apiKey: "sk-vs", script: [
    { toolCalls: [{ name: "apply_patch", arguments: { patch:
      "*** Begin Patch\n*** Update File: src/app.ts\n export function greet(name: string) {\n-  return 'Hi ' + name;\n+  return `Hello, ${name}!`;\n }\n*** End Patch" } }] },
    { text: "Switched `greet` to a template literal with a friendlier greeting. A helper is in `src/util.ts:2`." },
  ] });
  t.after(() => fp.close());
  const home = mkdtempSync(join(tmpdir(), "anvil-vs-home-"));
  writeFileSync(join(home, "config.toml"), `model_provider = "fake"\nmodel = "fake-model"\n[model_providers.fake]\nname = "Fake"\nbase_url = "${fp.url}"\nwire_api = "chat"\napi_key_ref = "env:FAKE_KEY"\n`);

  const code = await downloadAndUnzipVSCode({ version: "stable", cachePath: join(EXT, ".vscode-test") });
  const profile = mkdtempSync(join(tmpdir(), "anvil-vs-profile-"));
  // A clean window: no Copilot chat in the secondary side bar, so screenshots show the editor and Anvil only.
  mkdirSync(join(profile, "data", "User"), { recursive: true });
  writeFileSync(join(profile, "data", "User", "settings.json"), JSON.stringify({
    "workbench.secondarySideBar.defaultVisibility": "hidden", "chat.disableAIFeatures": true,
    "workbench.startupEditor": "none", "window.commandCenter": false,
  }));
  const app = await _electron.launch({
    executablePath: code,
    args: [`--extensionDevelopmentPath=${EXT}`, `--user-data-dir=${join(profile, "data")}`, `--extensions-dir=${join(profile, "ext")}`,
      "--disable-workspace-trust", "--skip-welcome", "--skip-release-notes", "--disable-telemetry", "--new-window",
      ws, join(ws, "src", "app.ts")],
    env: { ...process.env, ANVIL_HOME: home, FAKE_KEY: "sk-vs" } as Record<string, string>,
  });
  t.after(() => app.close());
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1400, height: 860 });
  await page.locator(".monaco-workbench").waitFor({ timeout: 60_000 });

  // src/app.ts opens from the command line; focusing it makes the extension push it as context.
  await page.locator(".tab", { hasText: "app.ts" }).first().waitFor({ timeout: 30_000 });
  await page.locator(".monaco-editor .view-lines").first().click();

  await page.keyboard.press("F1");
  await page.keyboard.type("Anvil: Open Agent");
  await page.waitForTimeout(500);
  await page.keyboard.press("Enter");
  const wv = await webviewFrame(page);

  await wv.getByRole("button", { name: "Open folder…" }).click(); // one workspace folder: no picker
  await wv.locator("[data-context]", { hasText: "src/app.ts" }).waitFor({ timeout: 10_000 });
  await page.screenshot({ path: join(SHOTS, "vs-1-context.png") });

  const box = wv.getByRole("textbox", { name: "Message" });
  await box.fill("Make the greeting friendlier.");
  await box.press("Enter");
  await wv.getByText("friendlier greeting").waitFor({ timeout: 20_000 });
  assert.match(readFileSync(join(ws, "src", "app.ts"), "utf8"), /Hello, \$\{name\}!/);
  assert.match(JSON.stringify(fp.requests[0]), /return 'Hi ' \+ name/, "the open file was attached to the request");
  await page.screenshot({ path: join(SHOTS, "vs-2-done.png") });

  await wv.getByRole("button", { name: "Open diff" }).first().click();
  await page.locator(".tab", { hasText: "Anvil: applied" }).waitFor({ timeout: 10_000 });
  await page.waitForTimeout(800);
  await page.screenshot({ path: join(SHOTS, "vs-3-native-diff.png") });

  // A file the reply names opens in the editor.
  await wv.getByRole("link", { name: "src/util.ts:2" }).click();
  await page.locator(".tab", { hasText: "util.ts" }).waitFor({ timeout: 10_000 });
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(SHOTS, "vs-4-file-link.png") });
});
